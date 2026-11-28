import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { access, mkdir, mkdtemp, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { PNG } from 'pngjs';

const execFileAsync = promisify(execFile);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const projectDir = path.join(root, 'examples', 'cocos-real');
const cliPath = path.join(root, 'dist', 'cli', 'index.js');
const cocosExe = process.env.COCOS_CREATOR_EXE
  ? path.resolve(process.env.COCOS_CREATOR_EXE)
  : path.join(root, '.tools', 'cocos', 'creator-3.8.8', 'CocosCreator.exe');
const browser = process.env.EYEGUARD_BROWSER === 'chromium' ? 'chromium' : 'msedge';
const sceneUuid = '7c3e7fab-7b1e-4865-ba84-3cf81b48b9fb';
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

function yamlString(value) {
  return `'${String(value).replaceAll("'", "''")}'`;
}

function configYaml(options) {
  const {
    project,
    baseUrl,
    sceneName,
    actions,
    sceneChecks,
    probeChecks,
  } = options;
  return `project: ${project}
type: game3d
base_url: ${baseUrl}
ready_wait_ms: 15000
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
  kind: cocos
  probe_expr: "window.__EYEGUARD_PROBE__"
  probe_timeout_ms: 15000
game:
  dimension: 3d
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

function verifyProbe(probe) {
  expect(probe.source === 'page', '页面探针来源正确', probe.source);
  expect(probe.engine.bridge_status === 'verified', 'Cocos 桥标记已验证', probe.engine.bridge_status);
  expect(probe.engine.contract === 'eyeguard.probe-bridge/1', '桥契约版本正确', probe.engine.contract);
  expect(probe.engine.bridge_engine === 'cocos', '桥引擎归属正确', probe.engine.bridge_engine);
  expect(probe.snapshot.eyeguard_bridge.engine === 'cocos', '快照桥引擎为 Cocos');
  expect(probe.snapshot.scene.name === 'cocos-real', '快照来自指定 Cocos 工程场景', probe.snapshot.scene.name);
  expect(probe.snapshot.scene.dimension === '3d', '快照维度为 3D');
  expect(probe.snapshot.scene.active === true, 'Cocos 场景处于活动状态');
  expect(probe.snapshot.scene.children >= 5, '快照包含模板场景真实节点', String(probe.snapshot.scene.children));
  expect(probe.snapshot.player.visible === true, '真实玩家节点可见');
  expect([probe.snapshot.player.x, probe.snapshot.player.y, probe.snapshot.player.z].every(Number.isFinite), '玩家坐标为真实有限数值');
  expect(probe.snapshot.camera.valid === true && probe.snapshot.camera.visible === true, '真实主相机有效且可见');
  expect(probe.snapshot.camera.z > 0, '主相机位置来自 3D 场景', String(probe.snapshot.camera.z));
  expect(probe.snapshot.render.frames > 0, 'Cocos 渲染帧计数已推进', String(probe.snapshot.render.frames));
  expect(probe.snapshot.render.width > 0 && probe.snapshot.render.height > 0, 'Cocos 报告真实可见尺寸', JSON.stringify(probe.snapshot.render));
}

function verifyChecks(result) {
  const scene = result.scenes[0];
  expect(scene.checks.length >= 2, '场景包含探针与页面检查', String(scene.checks.length));
  expect(scene.checks.every((check) => check.status === 'pass'), '全部确定性检查通过', JSON.stringify(scene.checks));
  expect(scene.actions.every((action) => action.ok), '全部场景动作成功', JSON.stringify(scene.actions));
  expect(scene.error === undefined, '场景没有执行错误', scene.error ?? '');
}

async function screenshotPixels(file) {
  const image = PNG.sync.read(await readFile(file));
  const colors = new Map();
  let samples = 0;
  let dominant = 0;
  for (let index = 0; index < image.data.length; index += 16) {
    const key = (image.data[index] << 24)
      | (image.data[index + 1] << 16)
      | (image.data[index + 2] << 8)
      | image.data[index + 3];
    const next = (colors.get(key) ?? 0) + 1;
    colors.set(key, next);
    dominant = Math.max(dominant, next);
    samples += 1;
  }
  return {
    width: image.width,
    height: image.height,
    sampled_colors: colors.size,
    sampled_pixels: samples,
    dominant_ratio: dominant / samples,
    non_dominant_ratio: 1 - dominant / samples,
  };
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
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.svg': 'image/svg+xml',
    '.json': 'application/json',
    '.css': 'text/css; charset=utf-8',
    '.mp3': 'audio/mpeg',
    '.ogg': 'audio/ogg',
    '.wav': 'audio/wav',
    '.bin': 'application/octet-stream',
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
    port: address.port,
    close: async () => {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

await mkdir(path.join(root, '.tmp'), { recursive: true });
const workDir = await mkdtemp(path.join(root, '.tmp', 'cocos-real-acceptance-'));
const evidence = {
  schema_version: 'eyeguard.cocos-real-acceptance/1',
  started_at: startedAt,
  cocos_creator_exe: cocosExe,
  browser,
  work_dir: workDir,
  cases,
};
let cocosVersion = '';
let buildEvidence = {};
let runtimeEvidence = {};

if (process.platform !== 'win32') {
  console.error('此实证脚本针对 Windows x86_64；不会把其他平台结果冒充 Windows 构建通过。');
  process.exit(2);
}
if (!(await exists(cocosExe))) {
  console.error(`未找到真实 Cocos Creator 可执行文件：${cocosExe}。请设置 COCOS_CREATOR_EXE；本脚本不会模拟引擎。`);
  process.exit(2);
}
if (!(await exists(cliPath))) {
  console.error(`未找到 EyeGuard 构建产物：${cliPath}。请先执行 npm run build。`);
  process.exit(2);
}

await testCase('官方 Cocos Creator 与探针源码接入', async () => {
  const projectPackage = JSON.parse(await readFile(path.join(projectDir, 'package.json'), 'utf8'));
  const pluginMeta = JSON.parse(await readFile(path.join(projectDir, 'assets', 'eyeguard-probe-plugin.js.meta'), 'utf8'));
  const bridgeSource = await readFile(path.join(root, 'bridges', 'cocos', 'eyeguard-probe.js'), 'utf8');
  const projectBridge = await readFile(path.join(projectDir, 'assets', 'scripts', 'eyeguard-probe.ts'), 'utf8');
  const pluginSource = await readFile(path.join(projectDir, 'assets', 'eyeguard-probe-plugin.js'), 'utf8');
  const scene = JSON.parse(await readFile(path.join(projectDir, 'assets', 'scene', 'main.scene'), 'utf8'));
  cocosVersion = projectPackage.version;
  expect(projectPackage.name === 'eyeguard-cocos-real', '真实工程包名正确', projectPackage.name);
  expect(cocosVersion === '3.8.8', '工程版本为 Cocos Creator 3.8.8', cocosVersion);
  expect(scene.some((item) => item._id === sceneUuid && item.__type__ === 'cc.Scene'), '真实主场景 UUID 存在', sceneUuid);
  expect(pluginMeta.userData?.isPlugin === true && pluginMeta.userData?.loadPluginInWeb === true, '编辑器导入的插件元数据允许 Web 加载');
  expect(projectBridge === bridgeSource, 'Cocos 工程 TypeScript 桥与发布桥源码一致');
  expect(bridgeSource.includes("const CONTRACT = 'eyeguard.probe-bridge/1'") && bridgeSource.includes("engine: 'cocos'"), 'Cocos 桥源码包含统一契约与引擎归属');
  expect(pluginSource.includes('__EYEGUARD_COCOS_PROBE_HANDLE__') && pluginSource.includes('director_after_scene_launch'), '真实插件包含场景启动后的探针安装逻辑');
  return `${cocosVersion}；scene=${sceneUuid}；TypeScript 与 Web 插件均已接入`;
});

const webDir = path.join(projectDir, 'build', 'web-release');
const buildLog = path.join(workDir, 'cocos-build.log');

await testCase('官方 Cocos Creator Web Release 编译', async () => {
  const result = await runProcess(cocosExe, [
    '--project', projectDir.replaceAll('\\', '/'),
    '--build', [
      'platform=web-desktop',
      'debug=false',
      'buildPath=build',
      'outputName=web-release',
      `startScene=${sceneUuid}`,
      `logDest=${buildLog.replaceAll('\\', '/')}`,
    ].join(';'),
  ], { timeout: 360000 });
  const log = await readFile(buildLog, 'utf8').catch(() => '');
  expect(result.code === 36, 'Cocos 官方构建成功退出码为 36', `实际 ${result.code}；${tail(result.stderr || result.stdout || log)}`);
  expect(log.includes('Build with Cocos Creator 3.8.8'), '构建日志确认官方 Cocos Creator 3.8.8', tail(log));
  expect(log.includes('Build project script in') && log.includes('√'), '真实工程脚本编译成功', tail(log));
  expect(log.includes('Build engine in') && log.includes('√'), 'Cocos Web 引擎编译或官方缓存复用成功', tail(log));
  expect(/build Task \(web(?:-release)?\) Finished/.test(log), 'Web 构建任务完成', tail(log));
  const required = [
    'index.html',
    'application.js',
    path.join('assets', 'main', 'index.js'),
    path.join('assets', 'main', 'config.json'),
    path.join('src', 'assets', 'eyeguard-probe-plugin.js'),
    path.join('cocos-js', 'cc.js'),
  ];
  for (const name of required) {
    expect(await exists(path.join(webDir, name)), `生成 Release 产物 ${name}`);
  }
  const builtPlugin = await readFile(path.join(webDir, 'src', 'assets', 'eyeguard-probe-plugin.js'), 'utf8');
  const mainBundle = await readFile(path.join(webDir, 'assets', 'main', 'index.js'), 'utf8');
  expect(builtPlugin.includes('eyeguard.probe-bridge/1') && builtPlugin.includes('__EYEGUARD_PROBE__'), 'Release 产物包含 Cocos 探针契约与安装入口');
  expect(mainBundle.includes('eyeguard.probe-bridge/1'), 'Release 主资源包包含探针桥实现');
  const applicationSource = await readFile(path.join(webDir, 'application.js'), 'utf8');
  const cocosJsDir = path.join(webDir, 'cocos-js');
  const engineCandidates = await Promise.all((await readdir(cocosJsDir))
    .filter((name) => name.endsWith('.js'))
    .map(async (name) => ({ name, size: (await stat(path.join(cocosJsDir, name))).size })));
  const engineChunk = engineCandidates.sort((left, right) => right.size - left.size)[0];
  expect(applicationSource.includes('debugMode: false'), 'Release 启动器关闭 Cocos 调试模式');
  expect(engineChunk?.size > 1024 * 1024, 'Cocos Web 引擎主分包包含真实运行时', JSON.stringify(engineChunk));
  const sizes = {};
  const hashes = {};
  for (const name of required) {
    const file = path.join(webDir, name);
    sizes[name] = (await stat(file)).size;
    hashes[name] = await sha256File(file);
  }
  const engineRelative = path.join('cocos-js', engineChunk.name);
  sizes[engineRelative] = engineChunk.size;
  hashes[engineRelative] = await sha256File(path.join(webDir, engineRelative));
  const bundleConfig = JSON.parse(await readFile(path.join(webDir, 'assets', 'main', 'config.json'), 'utf8'));
  const nativeDir = path.join(webDir, 'assets', 'main', 'native');
  const nativeFiles = await readdir(nativeDir, { recursive: true }).catch(() => []);
  const nativeAssets = await Promise.all(nativeFiles.map(async (name) => ({
    name,
    size: (await stat(path.join(nativeDir, name))).size,
  })));
  const nativeBytes = nativeAssets.reduce((total, item) => total + item.size, 0);
  expect(bundleConfig.debug === false, 'Cocos 资源包配置为 Release 模式', String(bundleConfig.debug));
  expect(bundleConfig.scenes?.['db://assets/scene/main.scene'] !== undefined, 'Release 资源包包含真实主场景索引');
  expect(bundleConfig.uuids?.length >= 40, 'Release 主包包含模板场景完整资源清单', String(bundleConfig.uuids?.length));
  expect(nativeAssets.length >= 20 && nativeBytes > 1024 * 1024, 'Release 主包包含真实网格与贴图资源', `${nativeAssets.length} files；${nativeBytes} bytes`);
  expect(sizes[path.join('assets', 'main', 'index.js')] > 1024, '主资源包入口存在', `${sizes[path.join('assets', 'main', 'index.js')]} bytes`);
  buildEvidence = {
    exit_code: result.code,
    log: buildLog,
    nonfatal_worker_cleanup_message: log.includes('signal:SIGTERM in task build-script'),
    output_dir: webDir,
    bundle: {
      debug: bundleConfig.debug,
      scene: 'db://assets/scene/main.scene',
      uuid_count: bundleConfig.uuids.length,
      native_asset_count: nativeAssets.length,
      native_asset_bytes: nativeBytes,
    },
    sizes,
    sha256: hashes,
  };
  return `退出码 ${result.code}；Cocos 引擎分包 ${engineChunk.size} bytes；探针已进入 Release 包`;
});

await testCase('Cocos Web 真实画面与 EyeGuard 完整门禁', async () => {
  const server = await startWebServer(webDir);
  let serverPort = server.port;
  try {
    const probeCheck = 'eyeguard_bridge.contract === "eyeguard.probe-bridge/1" && eyeguard_bridge.engine === "cocos" && scene.name === "cocos-real" && scene.dimension === "3d" && scene.active === true && player.visible === true && camera.valid === true && camera.visible === true && render.frames > 0 && render.width > 0 && render.height > 0';
    const configPath = await writeConfig(path.join(workDir, 'web'), 'eyeguard.yaml', configYaml({
      project: 'eyeguard-cocos-web-real',
      baseUrl: server.url,
      sceneName: 'web-release',
      actions: ['goto: /index.html', 'wait_ms: 8000', 'probe: web-final', 'screenshot: web-final'],
      sceneChecks: [
        {
          type: 'deterministic',
          expr: 'document.querySelector("canvas") !== null && document.querySelector("canvas").width > 0 && document.querySelector("canvas").height > 0 && document.querySelector("canvas").clientWidth > 0 && document.querySelector("canvas").clientHeight > 0',
          description: '真实 Cocos Web Canvas 已创建并具有有效显示尺寸',
        },
        {
          type: 'deterministic',
          expr: 'typeof window.__EYEGUARD_COCOS_PROBE_HANDLE__ === "object" && typeof window.__EYEGUARD_COCOS_PROBE_HANDLE__.snapshot === "function"',
          description: 'Cocos 场景启动后已安装真实探针句柄',
        },
        {
          type: 'probe',
          expr: 'scene.active === true && scene.dimension === "3d" && player.visible === true && camera.valid === true && camera.visible === true && render.frames > 0 && render.width > 0 && render.height > 0',
          description: 'Cocos Web 页面探针返回真实 3D 场景快照',
        },
      ],
      probeChecks: [probeCheck],
    }));
    const run = await runEyeGuard(configPath, 'eyeguard-cocos-web-real');
    const scene = run.result.scenes[0];
    const probe = await readProbe(run.runDir, 'web-release', 'web-final');
    verifyChecks(run.result);
    verifyProbe(probe);
    expect(run.processResult.code === 0, 'EyeGuard CLI 退出码为 0', tail(run.processResult.stderr || run.processResult.stdout));
    expect(run.result.verdict === 'pass', 'Web 真实画面门禁通过', JSON.stringify(scene.reasons));
    expect(scene.diff.status === 'compared' && scene.diff.ratio === 0, '截图与自动批准基线零差异');
    expect(scene.baseline.status === 'approved', '真实画面基线已自动批准');
    expect(scene.screenshots.length === 1 && Boolean(scene.currentImage), '真实 Canvas 截图已落盘');
    const screenshot = path.join(run.runDir, scene.currentImage);
    const pixels = await screenshotPixels(screenshot);
    expect(pixels.width === 960 && pixels.height === 640, '截图尺寸与验收视口一致', JSON.stringify(pixels));
    expect(pixels.sampled_colors >= 32, '截图包含真实渲染颜色层次而非纯色空画布', JSON.stringify(pixels));
    expect(pixels.non_dominant_ratio > 0.01, '截图包含可见场景内容而非单一背景', JSON.stringify(pixels));
    expect(scene.capture.consoleErrors.length === 0, '浏览器控制台无错误', JSON.stringify(scene.capture.consoleErrors));
    expect(scene.capture.pageErrors.length === 0, '浏览器页面无异常', JSON.stringify(scene.capture.pageErrors));
    expect(scene.capture.networkFailures.length === 0, 'Web 资源无加载失败', JSON.stringify(scene.capture.networkFailures));
    runtimeEvidence = {
      run_id: run.runId,
      run_dir: run.runDir,
      verdict: run.result.verdict,
      probe_artifact: path.join(run.runDir, 'scenes', 'web-release', 'probes', 'web-final.json'),
      screenshot,
      screenshot_pixels: pixels,
      bridge: probe.engine,
      diff_ratio: scene.diff.ratio,
      snapshot: probe.snapshot,
    };
    return `${run.runId}；页面桥 verified；截图 ${pixels.sampled_colors} 色；门禁 pass`;
  } finally {
    serverPort = server.port;
    await server.close();
  }
  expect(await waitForPortClosed(serverPort), 'Cocos 验收临时 Web 服务端口已关闭', String(serverPort));
});

evidence.finished_at = new Date().toISOString();
evidence.cocos_creator_version = cocosVersion;
evidence.build = buildEvidence;
evidence.runtime = runtimeEvidence;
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
