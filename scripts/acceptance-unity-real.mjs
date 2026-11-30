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
const projectDir = path.join(root, 'examples', 'unity-real');
const cliPath = path.join(root, 'dist', 'cli', 'index.js');
const unityData = path.join(root, '.tools', 'unity', 'editor', 'Editor', 'Data');
const unityExe = process.env.UNITY_EXE
  ? path.resolve(process.env.UNITY_EXE)
  : path.join(root, '.tools', 'unity', 'editor', 'Editor', 'Unity.exe');
const browser = process.env.EYEGUARD_BROWSER === 'chromium' ? 'chromium' : 'msedge';
const startedAt = new Date().toISOString();
const checks = [];
const cases = [];
let currentCase = '';

class BlockedError extends Error {}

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
    const blocked = error instanceof BlockedError;
    const record = {
      name,
      status: blocked ? 'blocked' : 'failed',
      duration_ms: Date.now() - start,
      error: error instanceof Error ? error.message : String(error),
      assertions: checks.slice(checkOffset),
    };
    cases.push(record);
    console.error(`${blocked ? '阻塞' : '失败'} ${name}：${record.error}`);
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
      env: options.env ?? process.env,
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

async function dllContains(file, values) {
  const data = await readFile(file);
  return Object.fromEntries(values.map((value) => [value, data.includes(Buffer.from(value))]));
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
  kind: unity
${engine.probeEndpoint ? `  probe_endpoint: ${engine.probeEndpoint}\n` : '  probe_expr: "window.__EYEGUARD_PROBE__"\n'}  probe_timeout_ms: 15000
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

function verifyChecks(result) {
  const scene = result.scenes[0];
  expect(scene.checks.length >= 1, '场景包含确定性检查', String(scene.checks.length));
  expect(scene.checks.every((check) => check.status === 'pass'), '全部确定性检查通过', JSON.stringify(scene.checks));
  expect(scene.actions.every((action) => action.ok), '全部场景动作成功', JSON.stringify(scene.actions));
  expect(scene.error === undefined, '场景没有执行错误', scene.error ?? '');
}

function verifyUnityProbe(probe, source) {
  expect(probe.source === source, 'Unity 探针来源正确', probe.source);
  expect(probe.engine.bridge_status === 'verified', 'Unity 桥标记已验证', probe.engine.bridge_status);
  expect(probe.engine.contract === 'eyeguard.probe-bridge/1', '桥契约版本正确', probe.engine.contract);
  expect(probe.engine.bridge_engine === 'unity', '桥引擎归属正确', probe.engine.bridge_engine);
  expect(probe.snapshot.eyeguard_bridge.engine === 'unity', '快照桥引擎为 Unity');
  expect(probe.snapshot.scene.name === 'EyeGuardReal', '快照来自真实 Unity 场景', probe.snapshot.scene.name);
  expect(probe.snapshot.scene.dimension === '3d', '快照维度为 3D');
  expect(probe.snapshot.player.visible === true, '真实 Unity 玩家可见');
  expect(probe.snapshot.player.x === 0 && probe.snapshot.player.y === 1 && probe.snapshot.player.z === 0, '玩家坐标来自真实 Unity 场景', JSON.stringify(probe.snapshot.player));
  expect(probe.snapshot.camera.valid === true && probe.snapshot.camera.visible === true, '真实 Unity 主相机有效且可见');
  expect(probe.snapshot.camera.z === -6, '主相机坐标来自真实 Unity 场景', String(probe.snapshot.camera.z));
  expect(probe.snapshot.render.frames > 0, 'Unity 渲染帧计数已推进', String(probe.snapshot.render.frames));
  expect(probe.snapshot.render.width > 0 && probe.snapshot.render.height > 0, 'Unity 报告真实屏幕尺寸', JSON.stringify(probe.snapshot.render));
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
    '.data': 'application/octet-stream',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.svg': 'image/svg+xml',
    '.json': 'application/json',
    '.css': 'text/css; charset=utf-8',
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

async function compileUnityTarget(workDir, name, options) {
  const outputDir = path.join(workDir, 'compiled', name);
  await mkdir(outputDir, { recursive: true });
  const output = path.join(outputDir, options.outputName);
  const mono = path.join(unityData, 'MonoBleedingEdge', 'bin', 'mono.exe');
  const csc = path.join(unityData, 'MonoBleedingEdge', 'lib', 'mono', '4.5', 'csc.exe');
  const netstandard = path.join(unityData, 'NetStandard', 'ref', '2.1.0', 'netstandard.dll');
  const references = new Map();
  references.set('netstandard', netstandard);
  if (options.editor) references.set('UnityEngine', path.join(unityData, 'Managed', 'UnityEngine.dll'));
  for (const directory of options.referenceDirs) {
    const files = await readdir(directory);
    for (const file of files) {
      if (/^UnityEngine.*\.dll$/i.test(file)) {
        references.set(file, path.join(directory, file));
      }
    }
  }
  if (options.editor) {
    references.set('UnityEditor.CoreModule', path.join(unityData, 'Managed', 'UnityEngine', 'UnityEditor.CoreModule.dll'));
  }
  const referenceFiles = [...references.values()];
  const monoPath = [
    path.join(unityData, 'Tools', 'ScriptUpdater'),
    path.join(unityData, 'Managed'),
    path.join(unityData, 'Managed', 'UnityEngine'),
    path.join(unityData, 'MonoBleedingEdge', 'lib', 'mono', '4.5', 'Facades'),
  ].join(path.delimiter);
  const args = [
    csc,
    '-noconfig',
    '-nologo',
    '-target:library',
    '-langversion:9.0',
    `-out:${output}`,
    `-define:${options.defines}`,
    '-nostdlib+',
    ...referenceFiles.map((file) => `-reference:${file}`),
    ...options.sources,
  ];
  const result = await runProcess(mono, args, {
    env: { ...process.env, MONO_PATH: monoPath },
    timeout: 180000,
  });
  const compilerLog = path.join(workDir, `${name}-compiler.log`);
  await writeFile(compilerLog, `${result.stdout}\n${result.stderr}\n`, 'utf8');
  expect(result.code === 0, `${name} 官方 C# 编译退出码为 0`, tail(result.stderr || result.stdout));
  expect(!/error CS\d+/.test(`${result.stdout}\n${result.stderr}`), `${name} 没有 C# 编译错误`, tail(result.stderr || result.stdout));
  expect(await exists(output), `${name} 生成真实 .NET 程序集`, output);
  const binary = await readFile(output);
  expect(binary.subarray(0, 2).equals(Buffer.from([0x4d, 0x5a])), `${name} 程序集文件头有效`);
  expect(binary.length > 5 * 1024, `${name} 程序集包含真实探针代码`, `${binary.length} bytes`);
  const markers = await dllContains(output, options.markers);
  for (const [marker, present] of Object.entries(markers)) {
    expect(present === options.expectedMarkers[marker], `${name} 条件编译标记 ${marker} 符合预期`, String(present));
  }
  return {
    assembly: output,
    size: binary.length,
    sha256: await sha256File(output),
    compiler_log: compilerLog,
    reference_count: referenceFiles.length,
    defines: options.defines,
    markers,
  };
}

async function withWebGlPreprocessorModuleType(action) {
  const buildTools = path.join(unityData, 'PlaybackEngines', 'WebGLSupport', 'BuildTools');
  const packagePath = path.join(buildTools, 'package.json');
  const original = await readFile(packagePath, 'utf8');
  const metadata = JSON.parse(original);
  if (metadata.type === 'commonjs') return action();
  await writeFile(packagePath, `${JSON.stringify({ ...metadata, type: 'commonjs' }, null, 2)}\n`, 'utf8');
  try {
    return await action();
  } finally {
    await writeFile(packagePath, original, 'utf8');
  }
}

async function attemptEditorBuild(workDir, target) {
  const method = target === 'windows' ? 'EyeGuard.EyeGuardRealBuild.BuildWindows' : 'EyeGuard.EyeGuardRealBuild.BuildWebGL';
  const log = path.join(workDir, `unity-${target}-build.log`);
  const run = () => runProcess(unityExe, [
    '-batchmode',
    '-nographics',
    '-projectPath', projectDir,
    '-executeMethod', method,
    '-logFile', log,
  ], { timeout: 300000 });
  const result = target === 'webgl' ? await withWebGlPreprocessorModuleType(run) : await run();
  const text = await readFile(log, 'utf8').catch(() => '');
  const versionLine = text.split(/\r?\n/).find((line) => line.includes('Version is')) ?? '';
  const licenseError = text.split(/\r?\n/).find((line) => line.includes('No valid Unity Editor license found')) ?? '';
  if (licenseError) {
    throw new BlockedError(`Unity 官方编辑器没有有效许可证，无法生成或运行 ${target} 玩家；编译器级验证不冒充玩家验证`);
  }
  expect(result.code === 0, `Unity ${target} 官方编辑器构建退出码为 0`, tail(result.stderr || result.stdout || text));
  expect(text.includes('EYEGUARD_UNITY_BUILD_OK'), `Unity ${target} 构建日志确认成功`, tail(text));
  return { exit_code: result.code, log, version_line: versionLine };
}

await mkdir(path.join(root, '.tmp'), { recursive: true });
const workDir = await mkdtemp(path.join(root, '.tmp', 'unity-real-acceptance-'));
const evidence = {
  schema_version: 'eyeguard.unity-real-acceptance/1',
  started_at: startedAt,
  unity_exe: unityExe,
  browser,
  work_dir: workDir,
  cases,
};
let unityVersion = '';
let compileEvidence = {};
let editorBuildEvidence = {};
let nativeEvidence = {};
let webglEvidence = {};
let licenseBlocked = false;

if (process.platform !== 'win32') {
  console.error('此实证脚本针对 Windows x86_64；不会把其他平台结果冒充 Windows 构建通过。');
  process.exit(2);
}
if (!(await exists(unityExe))) {
  console.error(`未找到真实 Unity 编辑器：${unityExe}。请设置 UNITY_EXE；本脚本不会模拟引擎。`);
  process.exit(2);
}
if (!(await exists(cliPath))) {
  console.error(`未找到 EyeGuard 构建产物：${cliPath}。请先执行 npm run build。`);
  process.exit(2);
}

await testCase('官方 Unity 编辑器与真实工程接入', async () => {
  const versionResult = await runProcess(unityExe, ['-version']);
  unityVersion = versionResult.stdout.trim();
  const projectVersion = await readFile(path.join(projectDir, 'ProjectSettings', 'ProjectVersion.txt'), 'utf8');
  const probeSource = await readFile(path.join(projectDir, 'Assets', 'Scripts', 'EyeGuardProbe.cs'), 'utf8');
  const jslibSource = await readFile(path.join(projectDir, 'Assets', 'Plugins', 'WebGL', 'EyeGuardProbe.jslib'), 'utf8');
  const editorSource = await readFile(path.join(projectDir, 'Assets', 'Editor', 'EyeGuardRealBuild.cs'), 'utf8');
  expect(versionResult.code === 0 && unityVersion === '2022.3.62f3c1', '使用官方 Unity 2022.3.62f3c1', unityVersion);
  expect(projectVersion.includes('m_EditorVersionWithRevision: 2022.3.62f3c1 (1623fc0bbb97)'), '工程修订号与官方编辑器日志一致');
  expect(await exists(path.join(unityData, 'PlaybackEngines', 'WebGLSupport')), '官方 WebGL 构建模块已安装');
  expect(await exists(path.join(unityData, 'PlaybackEngines', 'windowsstandalonesupport')), '官方 Windows Standalone 构建模块已安装');
  expect(probeSource.includes('eyeguard.probe-bridge/1') && probeSource.includes('engine = "unity"'), 'C# 探针包含统一契约与 Unity 归属');
  expect(probeSource.includes('TcpListener') && probeSource.includes('DllImport("__Internal")'), 'C# 探针同时包含原生端点与 WebGL 桥分支');
  expect(jslibSource.includes('window.__EYEGUARD_PROBE__'), 'WebGL jslib 安装页面探针');
  expect(editorSource.includes('BuildTarget.StandaloneWindows64') && editorSource.includes('AssetDatabase.CreateAsset'), '编辑器构建脚本使用有效 Windows API 并持久化材质');
  return `${unityVersion}； revision 1623fc0bbb97；原生与 WebGL 模块齐全`;
});

const runtimeSources = [
  path.join(projectDir, 'Assets', 'Scripts', 'EyeGuardProbe.cs'),
  path.join(projectDir, 'Assets', 'Scripts', 'EyeGuardAutoQuit.cs'),
];

await testCase('Unity Windows 原生条件编译', async () => {
  const result = await compileUnityTarget(workDir, 'native', {
    outputName: 'Assembly-CSharp.dll',
    defines: 'UNITY_2022_3,UNITY_STANDALONE_WIN',
    referenceDirs: [path.join(unityData, 'PlaybackEngines', 'windowsstandalonesupport', 'Variations', 'win64_player_nondevelopment_mono', 'Data', 'Managed')],
    sources: runtimeSources,
    markers: ['StartHttp', 'TcpListener', 'EyeGuardBridgePush'],
    expectedMarkers: { StartHttp: true, TcpListener: true, EyeGuardBridgePush: false },
  });
  compileEvidence.native = result;
  return `${result.size} bytes；原生 HTTP 分支已编译`;
});

await testCase('Unity WebGL 条件编译', async () => {
  const result = await compileUnityTarget(workDir, 'webgl', {
    outputName: 'Assembly-CSharp.dll',
    defines: 'UNITY_2022_3,UNITY_WEBGL',
    referenceDirs: [path.join(unityData, 'PlaybackEngines', 'WebGLSupport', 'Variations', 'nondevelopment', 'Data', 'Managed')],
    sources: runtimeSources,
    markers: ['StartHttp', 'TcpListener', 'EyeGuardBridgePush'],
    expectedMarkers: { StartHttp: false, TcpListener: false, EyeGuardBridgePush: true },
  });
  compileEvidence.webgl = result;
  return `${result.size} bytes；WebGL DllImport 分支已编译`;
});

await testCase('Unity 编辑器构建脚本编译', async () => {
  const result = await compileUnityTarget(workDir, 'editor', {
    outputName: 'Assembly-CSharp-Editor.dll',
    defines: 'UNITY_2022_3,UNITY_EDITOR,UNITY_STANDALONE_WIN',
    referenceDirs: [path.join(unityData, 'Managed', 'UnityEngine')],
    editor: true,
    sources: [
      ...runtimeSources,
      path.join(projectDir, 'Assets', 'Editor', 'EyeGuardRealBuild.cs'),
    ],
    markers: ['BuildWindows', 'BuildWebGL', 'CreateMaterial'],
    expectedMarkers: { BuildWindows: true, BuildWebGL: true, CreateMaterial: true },
  });
  compileEvidence.editor = result;
  return `${result.size} bytes；UnityEditor BuildPipeline API 编译通过`;
});

await testCase('Unity Windows 官方玩家构建', async () => {
  try {
    editorBuildEvidence.windows = await attemptEditorBuild(workDir, 'windows');
    const output = path.join(projectDir, 'build', 'windows', 'EyeGuardUnityReal.exe');
    const runtime = path.join(projectDir, 'build', 'windows', 'UnityPlayer.dll');
    const assembly = path.join(projectDir, 'build', 'windows', 'EyeGuardUnityReal_Data', 'Managed', 'Assembly-CSharp.dll');
    expect(await exists(output), '生成真实 Unity Windows 玩家', output);
    expect(await exists(runtime) && (await stat(runtime)).size > 1024 * 1024, 'Windows 玩家旁包含真实 Unity 运行时', runtime);
    expect(await exists(assembly) && (await stat(assembly)).size > 1024, 'Windows 玩家包含真实场景程序集', assembly);
    return `${output}；UnityPlayer.dll ${(await stat(runtime)).size} bytes`;
  } catch (error) {
    if (error instanceof BlockedError) licenseBlocked = true;
    throw error;
  }
});

if (!licenseBlocked) {
  const probeCheck = 'eyeguard_bridge.contract === "eyeguard.probe-bridge/1" && eyeguard_bridge.engine === "unity" && scene.name === "EyeGuardReal" && scene.dimension === "3d" && player.visible === true && player.x === 0 && player.y === 1 && player.z === 0 && camera.valid === true && camera.visible === true && camera.z === -6 && render.frames > 0 && render.width > 0 && render.height > 0';
  const windowsExe = path.join(projectDir, 'build', 'windows', 'EyeGuardUnityReal.exe');

  await testCase('Unity Windows 原生端点与 EyeGuard 探针联调', async () => {
    expect(!(await isPortOpen(5203)), '5203 端口未被其他项目占用');
    const playerLog = path.join(workDir, 'unity-native-player.log');
    const command = `"${windowsExe.replaceAll('\\', '/')}" -logFile "${playerLog.replaceAll('\\', '/')}" -screen-fullscreen 0 -screen-width 960 -screen-height 640`;
    const configPath = await writeConfig(path.join(workDir, 'native'), 'eyeguard.yaml', configYaml({
      project: 'eyeguard-unity-native-real',
      type: 'game3d',
      baseUrl: 'http://127.0.0.1:5203/probe',
      startCommand: command,
      engine: { probeEndpoint: 'http://127.0.0.1:5203/probe' },
      sceneName: 'native-release',
      actions: ['wait_ms: 500', 'probe: native-final'],
      sceneChecks: [{
        type: 'probe',
        expr: 'player.visible === true && camera.valid === true && camera.visible === true && render.frames > 0',
        description: 'Unity Windows Release 返回真实 3D 快照',
      }],
      probeChecks: [probeCheck],
    }));
    const run = await runEyeGuard(configPath, 'eyeguard-unity-native-real');
    const scene = run.result.scenes[0];
    const probe = await readProbe(run.runDir, 'native-release', 'native-final');
    verifyChecks(run.result);
    verifyUnityProbe(probe, 'endpoint');
    expect(scene.probes?.[0]?.engine?.bridge === 'verified', '运行摘要记录 Unity 桥已验证');
    expect(scene.verdict === 'needs_review' && scene.diff.status === 'no_screenshot', '原生端点运行保持无截图需复核边界');
    const log = await readFile(playerLog, 'utf8').catch(() => '');
    expect(log.includes(`Initialize engine version: ${unityVersion}`) && log.includes('EyeGuard probe listening'), '启动日志来自真实 Unity 玩家探针', tail(log));
    expect(await waitForPortClosed(5203), 'EyeGuard 已清理自身 Unity 玩家与端口');
    nativeEvidence = {
      run_id: run.runId,
      run_dir: run.runDir,
      player_log: playerLog,
      verdict: run.result.verdict,
      probe_artifact: path.join(run.runDir, 'scenes', 'native-release', 'probes', 'native-final.json'),
      bridge: probe.engine,
      snapshot: probe.snapshot,
    };
    return `${run.runId}；原生端点桥 verified；门禁 ${run.result.verdict}（无截图）`;
  });

  const webDir = path.join(projectDir, 'build', 'web');

  await testCase('Unity WebGL 官方玩家构建', async () => {
    editorBuildEvidence.webgl = await attemptEditorBuild(workDir, 'webgl');
    expect(await exists(path.join(webDir, 'index.html')), '生成 Unity WebGL 入口 index.html');
    for (const name of ['web.wasm', 'web.data', 'web.framework.js', 'web.loader.js']) {
      expect(await exists(path.join(webDir, 'Build', name)), `生成 Unity WebGL 产物 ${name}`);
    }
    const wasm = await readFile(path.join(webDir, 'Build', 'web.wasm'));
    expect(wasm.subarray(0, 4).equals(Buffer.from([0x00, 0x61, 0x73, 0x6d])), 'Unity WebAssembly 文件头有效');
    expect(wasm.length > 1024 * 1024, 'Unity WebAssembly 包含真实运行时', `${wasm.length} bytes`);
    return `web.wasm ${wasm.length} bytes；sha256=${await sha256File(path.join(webDir, 'Build', 'web.wasm'))}`;
  });

  await testCase('Unity WebGL 真实画面与 EyeGuard 完整门禁', async () => {
    const server = await startWebServer(webDir);
    const serverPort = server.port;
    let summary = '';
    try {
      const configPath = await writeConfig(path.join(workDir, 'web'), 'eyeguard.yaml', configYaml({
        project: 'eyeguard-unity-web-real',
        type: 'game3d',
        baseUrl: server.url,
        engine: {},
        sceneName: 'web-release',
        actions: ['goto: /index.html', 'wait_ms: 10000', 'probe: web-final', 'screenshot: web-final'],
        sceneChecks: [
          {
            type: 'deterministic',
            expr: 'document.querySelector("canvas") !== null && document.querySelector("canvas").width > 0 && document.querySelector("canvas").height > 0',
            description: '真实 Unity WebGL Canvas 已创建',
          },
          {
            type: 'deterministic',
            expr: 'typeof window.__EYEGUARD_PROBE__ === "function" && typeof window.__EYEGUARD_PROBE_STATE__ === "object"',
            description: 'Unity WebGL jslib 已安装真实页面探针',
          },
          {
            type: 'probe',
            expr: 'scene.name === "EyeGuardReal" && player.visible === true && camera.valid === true && camera.visible === true && render.frames > 0',
            description: 'Unity WebGL 页面探针返回真实 3D 快照',
          },
        ],
        probeChecks: [probeCheck],
      }));
      const run = await runEyeGuard(configPath, 'eyeguard-unity-web-real');
      const scene = run.result.scenes[0];
      const probe = await readProbe(run.runDir, 'web-release', 'web-final');
      verifyChecks(run.result);
      verifyUnityProbe(probe, 'page');
      expect(run.processResult.code === 0, 'EyeGuard CLI 退出码为 0', tail(run.processResult.stderr || run.processResult.stdout));
      expect(run.result.verdict === 'pass', 'Unity WebGL 真实画面门禁通过', JSON.stringify(scene.reasons));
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
      webglEvidence = {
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
      summary = `${run.runId}；页面桥 verified；截图 ${pixels.sampled_colors} 色；门禁 pass`;
    } finally {
      await server.close();
    }
    expect(await waitForPortClosed(serverPort), 'Unity 验收临时 Web 服务端口已关闭', String(serverPort));
    return summary;
  });
}

evidence.finished_at = new Date().toISOString();
evidence.unity_version = unityVersion;
evidence.compile = compileEvidence;
evidence.editor_build = editorBuildEvidence;
evidence.native = nativeEvidence;
evidence.webgl = webglEvidence;
evidence.summary = {
  unique_cases: cases.length,
  passed_cases: cases.filter((item) => item.status === 'passed').length,
  failed_cases: cases.filter((item) => item.status === 'failed').length,
  blocked_cases: cases.filter((item) => item.status === 'blocked').length,
  assertions: checks.length,
  passed_assertions: checks.filter((item) => item.ok).length,
  failed_assertions: checks.filter((item) => !item.ok).length,
};
evidence.overall_status = evidence.summary.failed_cases > 0
  ? 'failed'
  : evidence.summary.blocked_cases > 0
    ? 'blocked_license'
    : 'passed';
const evidencePath = path.join(workDir, 'verification.json');
await writeFile(evidencePath, `${JSON.stringify(evidence, null, 2)}\n`, 'utf8');
console.log(`不重复用例 ${evidence.summary.passed_cases}/${evidence.summary.unique_cases} 通过，${evidence.summary.blocked_cases} 阻塞；断言 ${evidence.summary.passed_assertions}/${evidence.summary.assertions}`);
console.log(`总状态：${evidence.overall_status}`);
console.log(`证据：${evidencePath}`);
if (evidence.overall_status === 'failed') process.exitCode = 1;
if (evidence.overall_status === 'blocked_license') process.exitCode = 2;
