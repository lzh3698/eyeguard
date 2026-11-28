import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { access, mkdir, mkdtemp, open, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const projectDir = path.join(root, 'examples', 'godot-real');
const cliPath = path.join(root, 'dist', 'cli', 'index.js');
const godotExe = process.env.GODOT_EXE
  ? path.resolve(process.env.GODOT_EXE)
  : path.join(root, '.tools', 'godot', 'Godot_v4.7.2-stable_win64_console.exe');
const browser = process.env.EYEGUARD_BROWSER === 'chromium' ? 'chromium' : 'msedge';
const startedAt = new Date().toISOString();
const checks = [];
const cases = [];
let currentCase = '';

function expect(condition, label, detail = '') {
  const result = { case: currentCase, label, ok: Boolean(condition), detail };
  checks.push(result);
  if (!condition) throw new Error(`${label}${detail ? `：${detail}` : ''}`);
  return result;
}

async function testCase(name, run) {
  currentCase = name;
  const checkOffset = checks.length;
  const start = Date.now();
  try {
    const detail = await run();
    const record = {
      name,
      status: 'passed',
      duration_ms: Date.now() - start,
      detail,
      assertions: checks.slice(checkOffset),
    };
    cases.push(record);
    console.log(`通过 ${name}${detail ? `：${detail}` : ''}`);
    return record;
  } catch (error) {
    const record = {
      name,
      status: 'failed',
      duration_ms: Date.now() - start,
      error: error instanceof Error ? error.message : String(error),
      assertions: checks.slice(checkOffset),
    };
    cases.push(record);
    console.error(`失败 ${name}：${record.error}`);
    return record;
  }
}

async function exists(file) {
  try {
    await access(file);
    return true;
  } catch {
    return false;
  }
}

async function runProcess(command, args, options = {}) {
  try {
    const result = await execFileAsync(command, args, {
      cwd: root,
      windowsHide: true,
      timeout: options.timeout ?? 180000,
      maxBuffer: 20 * 1024 * 1024,
      env: process.env,
    });
    return { code: 0, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
  } catch (error) {
    return {
      code: typeof error.code === 'number' ? error.code : 1,
      stdout: error.stdout ?? '',
      stderr: error.stderr ?? '',
      error: error.message,
    };
  }
}

function tail(value, length = 2000) {
  const text = String(value ?? '').trim();
  return text.length > length ? text.slice(-length) : text;
}

async function sha256File(file) {
  const hash = createHash('sha256');
  await new Promise((resolve, reject) => {
    const stream = createReadStream(file);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', resolve);
    stream.on('error', reject);
  });
  return hash.digest('hex');
}

async function fileHeader(file, length = 4) {
  const handle = await open(file, 'r');
  try {
    const buffer = Buffer.alloc(length);
    await handle.read(buffer, 0, length, 0);
    return buffer;
  } finally {
    await handle.close();
  }
}

function yamlString(value) {
  return `'${String(value).replaceAll("'", "''")}'`;
}

function configYaml(options) {
  const {
    project,
    type,
    baseUrl,
    startCommand,
    engine,
    sceneName,
    actions,
    sceneChecks,
    probeChecks,
  } = options;
  return `project: ${project}
type: ${type}
base_url: ${baseUrl}
${startCommand ? `start_command: ${yamlString(startCommand)}\n` : ''}ready_wait_ms: 15000
browser: ${browser}
headless: true
viewport:
  width: 960
  height: 640
baseline:
  dir: .eyeguard/baselines
  require_approval: false
  drift_alert_runs: 3
diff:
  pixel_threshold: 0.001
  pixelmatch_threshold: 0.1
  ignore_regions: []
capture:
  console_errors: true
  network_failures: true
  ignore_network_patterns: []
  full_page: false
  stabilize: true
  timeout_ms: 60000
engine:
  kind: godot
${engine.probeEndpoint ? `  probe_endpoint: ${engine.probeEndpoint}\n` : '  probe_expr: "window.__EYEGUARD_PROBE__"\n'}  probe_timeout_ms: 15000
game:
  dimension: 2d
  probe_checks:
${probeChecks.map((expr) => `    - ${JSON.stringify(expr)}`).join('\n')}
gate:
  allow_unknown: false
  require_all_checks_compiled: true
  coverage: {}
vision:
  enabled: false
  providers: []
scenes:
  - name: ${sceneName}
    actions:
${actions.map((action) => `      - ${action}`).join('\n')}
    checks:
${sceneChecks.map((check) => `      - type: ${check.type}\n        expr: ${JSON.stringify(check.expr)}\n        description: ${JSON.stringify(check.description)}`).join('\n')}
`;
}

async function writeConfig(directory, name, yaml) {
  await mkdir(directory, { recursive: true });
  const file = path.join(directory, name);
  await writeFile(file, yaml, 'utf8');
  return file;
}

async function listRunIds(configDir) {
  const runsDir = path.join(configDir, '.eyeguard', 'runs');
  return new Set((await readdir(runsDir).catch(() => [])).filter((name) => name !== 'baselines'));
}

async function runEyeGuard(configPath, project) {
  const configDir = path.dirname(configPath);
  const before = await listRunIds(configDir);
  const processResult = await runProcess(process.execPath, [cliPath, 'run', project, '--config', configPath], {
    timeout: 240000,
  });
  const after = await listRunIds(configDir);
  const created = [...after].filter((name) => !before.has(name));
  expect(created.length === 1, 'EyeGuard 只生成一个运行目录', `新增 ${created.length} 个；${tail(processResult.stderr || processResult.stdout)}`);
  const runDir = path.join(configDir, '.eyeguard', 'runs', created[0]);
  const result = JSON.parse(await readFile(path.join(runDir, 'result.json'), 'utf8'));
  return { processResult, runId: created[0], runDir, result };
}

async function readProbe(runDir, sceneName, probeName) {
  return JSON.parse(await readFile(path.join(runDir, 'scenes', sceneName, 'probes', `${probeName}.json`), 'utf8'));
}

function verifyProbe(probe, source) {
  expect(probe.source === source, `${source} 探针来源正确`, probe.source);
  expect(probe.engine.bridge_status === 'verified', 'Godot 桥标记已验证', probe.engine.bridge_status);
  expect(probe.engine.contract === 'eyeguard.probe-bridge/1', '桥契约版本正确', probe.engine.contract);
  expect(probe.engine.bridge_engine === 'godot', '桥引擎归属正确', probe.engine.bridge_engine);
  expect(probe.snapshot.eyeguard_bridge.engine === 'godot', '快照桥引擎为 Godot');
  expect(probe.snapshot.scene.dimension === '2d', '快照维度为 2D');
  expect(probe.snapshot.player.col === 1 && probe.snapshot.player.row === 1, '玩家坐标来自真实场景');
  expect(probe.snapshot.player.visible === true, '玩家可见');
  expect(probe.snapshot.tiles.cols === 6 && probe.snapshot.tiles.rows === 4, '瓦片尺寸来自真实场景');
  expect(probe.snapshot.tiles.walkable.length === 4 && probe.snapshot.tiles.walkable[1][2] === false, '障碍格数据来自真实场景');
}

function verifyChecks(result) {
  const scene = result.scenes[0];
  expect(scene.checks.length >= 2, '场景包含探针与页面检查', String(scene.checks.length));
  expect(scene.checks.every((check) => check.status === 'pass'), '全部确定性检查通过', JSON.stringify(scene.checks));
  expect(scene.actions.every((action) => action.ok), '全部场景动作成功', JSON.stringify(scene.actions));
  expect(scene.error === undefined, '场景没有执行错误', scene.error ?? '');
}

function isPortOpen(port) {
  return new Promise((resolve) => {
    const socket = net.connect({ host: '127.0.0.1', port });
    socket.setTimeout(1000);
    socket.once('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.once('timeout', () => {
      socket.destroy();
      resolve(false);
    });
    socket.once('error', () => resolve(false));
  });
}

async function waitForPortClosed(port, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!(await isPortOpen(port))) return true;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  return !(await isPortOpen(port));
}

async function startWebServer(directory) {
  const mime = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.wasm': 'application/wasm',
    '.pck': 'application/octet-stream',
    '.png': 'image/png',
    '.svg': 'image/svg+xml',
    '.json': 'application/json',
  };
  const server = createServer(async (request, response) => {
    try {
      const pathname = decodeURIComponent(new URL(request.url ?? '/', 'http://127.0.0.1').pathname);
      const relative = pathname.replace(/^\/+/, '') || 'index.html';
      const file = path.resolve(directory, relative);
      if (file !== directory && !file.startsWith(`${directory}${path.sep}`)) {
        response.writeHead(403).end('Forbidden');
        return;
      }
      const body = await readFile(file);
      response.writeHead(200, {
        'Content-Type': mime[path.extname(file)] ?? 'application/octet-stream',
        'Cache-Control': 'no-store',
      });
      response.end(body);
    } catch {
      response.writeHead(404).end('Not Found');
    }
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  return {
    url: `http://127.0.0.1:${address.port}/index.html`,
    close: async () => {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

await mkdir(path.join(root, '.tmp'), { recursive: true });
const workDir = await mkdtemp(path.join(root, '.tmp', 'godot-real-acceptance-'));
const evidence = {
  schema_version: 'eyeguard.godot-real-acceptance/1',
  started_at: startedAt,
  godot_exe: godotExe,
  browser,
  work_dir: workDir,
  cases,
};
let godotVersion = '';

if (process.platform !== 'win32') {
  console.error('此实证脚本针对 Windows x86_64；不会把其他平台结果冒充 Windows 构建通过。');
  process.exit(2);
}
if (!(await exists(godotExe))) {
  console.error(`未找到真实 Godot 可执行文件：${godotExe}。请设置 GODOT_EXE；本脚本不会模拟引擎。`);
  process.exit(2);
}
if (!(await exists(cliPath))) {
  console.error(`未找到 EyeGuard 构建产物：${cliPath}。请先执行 npm run build。`);
  process.exit(2);
}

await testCase('官方 Godot 引擎与导出模板', async () => {
  const versionResult = await runProcess(godotExe, ['--version']);
  godotVersion = versionResult.stdout.trim();
  expect(versionResult.code === 0, 'Godot 版本命令成功', tail(versionResult.stderr));
  expect(/^\d+\.\d+\.\d+\.stable\.official\.[0-9a-f]+$/.test(godotVersion), '使用官方 stable 构建', godotVersion);
  const release = godotVersion.split('.official.')[0];
  const templatesDir = path.join(process.env.APPDATA ?? '', 'Godot', 'export_templates', release);
  const files = await readdir(templatesDir).catch(() => []);
  expect(files.includes('web_nothreads_release.zip') && files.includes('web_nothreads_debug.zip'), 'Web 无线程 release/debug 导出模板已安装', templatesDir);
  expect(files.some((name) => name.startsWith('windows_release')), 'Windows release 导出模板已安装', files.join(','));
  return `${godotVersion}；模板 ${templatesDir}`;
});

await testCase('真实 Godot 工程导入与脚本编译', async () => {
  const result = await runProcess(godotExe, ['--headless', '--path', projectDir, '--editor', '--quit'], {
    timeout: 180000,
  });
  const output = `${result.stdout}\n${result.stderr}`;
  expect(result.code === 0, 'Godot 编辑器导入退出码为 0', tail(output));
  expect(!/SCRIPT ERROR|Parse Error|Failed to load script/i.test(output), 'GDScript 没有解析或加载错误', tail(output));
  return 'Autoload 桥与 2D 主场景由 Godot 4.7.2 实际导入';
});

const windowsExe = path.join(projectDir, 'build', 'windows', 'eyeguard-godot-real.exe');
const webDir = path.join(projectDir, 'build', 'web');
let windowsSha256 = '';

await testCase('Windows Release 可执行文件导出', async () => {
  await mkdir(path.dirname(windowsExe), { recursive: true });
  const result = await runProcess(godotExe, [
    '--headless', '--path', projectDir, '--export-release', 'Windows Desktop', windowsExe,
  ], { timeout: 300000 });
  const output = `${result.stdout}\n${result.stderr}`;
  expect(result.code === 0, 'Windows Release 导出成功', tail(output));
  expect(await exists(windowsExe), '生成 Windows 可执行文件', windowsExe);
  const binary = await stat(windowsExe);
  expect(binary.size > 30 * 1024 * 1024, '可执行文件包含真实引擎与 PCK', `${binary.size} bytes`);
  windowsSha256 = await sha256File(windowsExe);
  return `${binary.size} bytes；sha256=${windowsSha256}`;
});

const nativeProbeCheck = 'eyeguard_bridge.contract === "eyeguard.probe-bridge/1" && eyeguard_bridge.engine === "godot" && scene.dimension === "2d" && player.col === 1 && player.row === 1 && tiles.walkable[1][1] === true && tiles.walkable[1][2] === false';
const nativeConfigPath = path.join(workDir, 'native', 'eyeguard.yaml');
let nativeEvidence = {};

await testCase('原生 Release 端点与 EyeGuard 探针联调', async () => {
  expect(!(await isPortOpen(5203)), '5203 端口未被其他项目占用');
  const command = `"${windowsExe.replaceAll('\\', '/')}" --display-driver windows --rendering-driver opengl3 --audio-driver Dummy`;
  const yaml = configYaml({
    project: 'eyeguard-godot-native-real',
    type: 'game2d',
    baseUrl: 'http://127.0.0.1:5203/probe',
    startCommand: command,
    engine: { probeEndpoint: 'http://127.0.0.1:5203/probe' },
    sceneName: 'native-release',
    actions: ['wait_ms: 300', 'probe: native-final'],
    sceneChecks: [{
      type: 'probe',
      expr: 'player.visible === true && tiles.cols === 6 && tiles.rows === 4',
      description: '原生 Godot Release 返回真实 2D 快照',
    }],
    probeChecks: [nativeProbeCheck],
  });
  const configPath = await writeConfig(path.dirname(nativeConfigPath), path.basename(nativeConfigPath), yaml);
  const run = await runEyeGuard(configPath, 'eyeguard-godot-native-real');
  const scene = run.result.scenes[0];
  const probe = await readProbe(run.runDir, 'native-release', 'native-final');
  verifyChecks(run.result);
  verifyProbe(probe, 'endpoint');
  expect(scene.probes?.[0]?.engine?.bridge === 'verified', '运行摘要记录桥已验证');
  // 原生 game2d 没有浏览器截图，因此门禁应需复核，但不能伪装成完整视觉通过。
  expect(scene.verdict === 'needs_review' && scene.diff.status === 'no_screenshot', '原生端点运行保持无截图需复核边界');
  expect(scene.reasons.some((reason) => reason.includes('没有截图')), '需复核原因明确为缺少截图');
  const log = await readFile(path.join(run.runDir, 'logs', 'start-command.log'), 'utf8');
  expect(log.includes('EYEGUARD_GODOT_READY'), '启动日志来自真实 Godot 主场景', tail(log));
  expect(await waitForPortClosed(5203), 'EyeGuard 已清理自身 Godot 进程与端口');
  nativeEvidence = {
    run_id: run.runId,
    run_dir: run.runDir,
    verdict: run.result.verdict,
    probe_artifact: path.join(run.runDir, 'scenes', 'native-release', 'probes', 'native-final.json'),
    bridge: probe.engine,
    windows_sha256: windowsSha256,
  };
  return `${run.runId}；HTTP 端点桥 verified；门禁 ${run.result.verdict}（无截图）`;
});

let webEvidence = {};

await testCase('Web Release 工程导出', async () => {
  await mkdir(webDir, { recursive: true });
  const result = await runProcess(godotExe, [
    '--headless', '--path', projectDir, '--export-release', 'Web', path.join(webDir, 'index.html'),
  ], { timeout: 300000 });
  const output = `${result.stdout}\n${result.stderr}`;
  expect(result.code === 0, 'Web Release 导出成功', tail(output));
  for (const name of ['index.html', 'index.js', 'index.wasm', 'index.pck']) {
    expect(await exists(path.join(webDir, name)), `生成 Web 产物 ${name}`);
  }
  const wasm = await fileHeader(path.join(webDir, 'index.wasm'));
  expect(wasm.equals(Buffer.from([0x00, 0x61, 0x73, 0x6d])), 'WebAssembly 文件头有效');
  const sizes = {};
  for (const name of ['index.html', 'index.js', 'index.wasm', 'index.pck']) {
    sizes[name] = (await stat(path.join(webDir, name))).size;
  }
  expect(sizes['index.wasm'] > 20 * 1024 * 1024, 'WebAssembly 包含真实 Godot 运行时', `${sizes['index.wasm']} bytes`);
  return JSON.stringify(sizes);
});

await testCase('Web 真实画面与 EyeGuard 完整门禁', async () => {
  const server = await startWebServer(webDir);
  try {
    const configPath = await writeConfig(path.join(workDir, 'web'), 'eyeguard.yaml', configYaml({
      project: 'eyeguard-godot-web-real',
      type: 'game2d',
      baseUrl: server.url,
      engine: {},
      sceneName: 'web-canvas',
      actions: ['goto: /index.html', 'wait_ms: 8000', 'probe: web-final', 'screenshot: web-final'],
      sceneChecks: [
        {
          type: 'deterministic',
          expr: 'document.querySelector("canvas") !== null && document.querySelector("canvas").width === 960 && document.querySelector("canvas").height === 640',
          description: '真实 Godot Web Canvas 已按项目分辨率渲染',
        },
        {
          type: 'probe',
          expr: 'player.visible === true && tiles.cols === 6 && tiles.rows === 4',
          description: 'Godot Web 页面探针返回真实 2D 快照',
        },
      ],
      probeChecks: [nativeProbeCheck],
    }));
    const run = await runEyeGuard(configPath, 'eyeguard-godot-web-real');
    const scene = run.result.scenes[0];
    const probe = await readProbe(run.runDir, 'web-canvas', 'web-final');
    verifyChecks(run.result);
    verifyProbe(probe, 'page');
    expect(run.processResult.code === 0, 'EyeGuard CLI 退出码为 0', tail(run.processResult.stderr || run.processResult.stdout));
    expect(run.result.verdict === 'pass', 'Web 真实画面门禁通过', JSON.stringify(scene.reasons));
    expect(scene.diff.status === 'compared' && scene.diff.ratio === 0, '截图与自动批准基线零差异');
    expect(scene.baseline.status === 'approved', '真实画面基线已自动批准');
    expect(scene.screenshots.length === 1 && Boolean(scene.currentImage), '真实 Canvas 截图已落盘');
    expect(scene.capture.consoleErrors.length === 0, '浏览器控制台无错误', JSON.stringify(scene.capture.consoleErrors));
    expect(scene.capture.pageErrors.length === 0, '浏览器页面无异常', JSON.stringify(scene.capture.pageErrors));
    expect(scene.capture.networkFailures.length === 0, 'Web 资源无加载失败', JSON.stringify(scene.capture.networkFailures));
    webEvidence = {
      run_id: run.runId,
      run_dir: run.runDir,
      verdict: run.result.verdict,
      probe_artifact: path.join(run.runDir, 'scenes', 'web-canvas', 'probes', 'web-final.json'),
      screenshot: path.join(run.runDir, scene.currentImage),
      bridge: probe.engine,
      diff_ratio: scene.diff.ratio,
    };
    return `${run.runId}；页面桥 verified；截图零差异；门禁 pass`;
  } finally {
    await server.close();
  }
});

evidence.finished_at = new Date().toISOString();
evidence.godot_version = godotVersion;
evidence.native = nativeEvidence;
evidence.web = webEvidence;
evidence.summary = {
  unique_cases: cases.length,
  passed_cases: cases.filter((item) => item.status === 'passed').length,
  failed_cases: cases.filter((item) => item.status === 'failed').length,
  assertions: checks.length,
  passed_assertions: checks.filter((item) => item.ok).length,
  failed_assertions: checks.filter((item) => !item.ok).length,
};
const evidencePath = path.join(workDir, 'verification.json');
await writeFile(evidencePath, `${JSON.stringify(evidence, null, 2)}\n`, 'utf8');
console.log(`不重复用例 ${evidence.summary.passed_cases}/${evidence.summary.unique_cases}；断言 ${evidence.summary.passed_assertions}/${evidence.summary.assertions}`);
console.log(`证据：${evidencePath}`);
if (evidence.summary.failed_cases > 0 || evidence.summary.failed_assertions > 0) process.exitCode = 1;
