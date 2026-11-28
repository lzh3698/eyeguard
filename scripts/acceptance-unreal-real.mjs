import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { access, mkdir, mkdtemp, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const projectDir = path.join(root, 'examples', 'unreal-real');
const projectFile = path.join(projectDir, 'EyeGuardUnrealReal.uproject');
const cliPath = path.join(root, 'dist', 'cli', 'index.js');
const explicitEditor = process.env.UNREAL_EDITOR_CMD ? path.resolve(process.env.UNREAL_EDITOR_CMD) : '';
const explicitRoot = process.env.UNREAL_ENGINE_ROOT ? path.resolve(process.env.UNREAL_ENGINE_ROOT) : '';
const engineCandidates = explicitRoot
  ? [explicitRoot]
  : [
      path.join(root, '.tools', 'unreal', 'engine'),
      'C:\\Program Files\\Epic Games\\UE_5.6',
      'D:\\Epic Games\\UE_5.6',
      'E:\\Epic Games\\UE_5.6',
      'F:\\Epic Games\\UE_5.6',
    ];
const startedAt = new Date().toISOString();
const cases = [];
const checks = [];
let currentCase = '';

class BlockedError extends Error {}

function expect(condition, label, detail = '') {
  const record = { case: currentCase, label, ok: Boolean(condition), detail };
  checks.push(record);
  if (!condition) throw new Error(`${label}${detail ? `：${detail}` : ''}`);
  return record;
}

async function testCase(name, run) {
  currentCase = name;
  const offset = checks.length;
  const start = Date.now();
  try {
    const detail = await run();
    const record = {
      name,
      status: 'passed',
      duration_ms: Date.now() - start,
      detail,
      assertions: checks.slice(offset),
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
      assertions: checks.slice(offset),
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

async function runProcess(command, args, timeout = 600000) {
  try {
    const result = await execFileAsync(command, args, {
      cwd: root,
      windowsHide: true,
      timeout,
      maxBuffer: 32 * 1024 * 1024,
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

function tail(value, length = 4000) {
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

async function writeConfig(directory, yaml) {
  await mkdir(directory, { recursive: true });
  const file = path.join(directory, 'eyeguard.yaml');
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
  const processResult = await runProcess(process.execPath, [cliPath, 'run', project, '--config', configPath], 240000);
  const after = await listRunIds(configDir);
  const created = [...after].filter((name) => !before.has(name));
  expect(created.length === 1, 'EyeGuard 只生成一个运行目录', tail(processResult.stderr || processResult.stdout));
  const runDir = path.join(configDir, '.eyeguard', 'runs', created[0]);
  const result = JSON.parse(await readFile(path.join(runDir, 'result.json'), 'utf8'));
  return { processResult, runId: created[0], runDir, result };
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

await mkdir(path.join(root, '.tmp'), { recursive: true });
const workDir = await mkdtemp(path.join(root, '.tmp', 'unreal-real-acceptance-'));
const evidence = {
  schema_version: 'eyeguard.unreal-real-acceptance/1',
  started_at: startedAt,
  work_dir: workDir,
  project_file: projectFile,
  engine_candidates: engineCandidates,
  explicit_unreal_editor_cmd: explicitEditor || null,
  cases,
};
let engineRoot = '';
let editorCmd = '';
let buildEvidence = {};
let runtimeEvidence = {};

if (process.platform !== 'win32') {
  console.error('此实证脚本仅接受 Windows x86_64 官方 Unreal Editor，不会跨平台伪装构建结果。');
  process.exit(2);
}

await testCase('Unreal 真实工程与 EyeGuard 插件结构', async () => {
  const project = JSON.parse(await readFile(projectFile, 'utf8'));
  const plugin = JSON.parse(await readFile(path.join(projectDir, 'Plugins', 'EyeGuardProbe', 'EyeGuardProbe.uplugin'), 'utf8'));
  const probeSource = await readFile(path.join(projectDir, 'Plugins', 'EyeGuardProbe', 'Source', 'EyeGuardProbe', 'Private', 'EyeGuardProbeComponent.cpp'), 'utf8');
  const characterSource = await readFile(path.join(projectDir, 'Source', 'EyeGuardUnrealReal', 'EyeGuardUnrealRealCharacter.cpp'), 'utf8');
  const gameModeSource = await readFile(path.join(projectDir, 'Source', 'EyeGuardUnrealReal', 'EyeGuardUnrealRealGameMode.cpp'), 'utf8');
  const httpConfig = await readFile(path.join(projectDir, 'Config', 'DefaultHttpServer.ini'), 'utf8');
  const engineConfig = await readFile(path.join(projectDir, 'Config', 'DefaultEngine.ini'), 'utf8');
  expect(project.EngineAssociation === '5.6', '工程明确绑定官方 Unreal 5.6');
  expect(project.Modules?.some((item) => item.Name === 'EyeGuardUnrealReal' && item.Type === 'Runtime'), '真实项目包含运行时游戏模块');
  expect(project.Plugins?.some((item) => item.Name === 'EyeGuardProbe' && item.Enabled === true), '真实项目启用 EyeGuard 插件');
  expect(plugin.Modules?.some((item) => item.Name === 'EyeGuardProbe' && item.Type === 'Runtime'), 'EyeGuardProbe 是真实运行时插件模块');
  expect(probeSource.includes('eyeguard.probe-bridge/1') && probeSource.includes('TEXT("unreal")'), 'UE 探针实现统一桥契约与引擎归属');
  expect(probeSource.includes('FHttpServerModule') && probeSource.includes('FHttpPath(TEXT("/probe"))'), 'UE 探针实现真实 HTTPServer GET /probe 路由');
  expect(httpConfig.includes('127.0.0.1') && httpConfig.includes('5203'), 'UE HTTP 监听显式限制回环端口 5203');
  expect(characterSource.includes('UEyeGuardProbeComponent') && characterSource.includes('SetActorLocation(FVector(0.0f, 0.0f, 100.0f))'), '真实 Pawn 挂载探针并设置确定性坐标');
  expect(gameModeSource.includes('AEyeGuardUnrealRealCharacter::StaticClass()') && gameModeSource.includes('60.0'), '真实 GameMode 使用探针 Pawn 并设置自动退出');
  expect(engineConfig.includes('GlobalDefaultGameMode=/Script/EyeGuardUnrealReal.EyeGuardUnrealRealGameMode'), '项目默认 GameMode 指向真实 C++ 类');
  expect(await exists(path.join(projectDir, 'Source', 'EyeGuardUnrealReal', 'EyeGuardUnrealReal.Target.cs')), '存在真实游戏 Target 构建文件');
  expect(await exists(path.join(projectDir, 'Source', 'EyeGuardUnrealReal', 'EyeGuardUnrealRealEditor.Target.cs')), '存在真实编辑器 Target 构建文件');
  return 'UE 5.6 .uproject、游戏模块、插件模块、Pawn、GameMode 与回环 HTTP 配置齐全；尚未声称已编译';
});

await testCase('官方 Unreal Engine 5.6 与 UnrealBuildTool 可用性', async () => {
  if (explicitEditor) {
    expect(await exists(explicitEditor), 'UNREAL_EDITOR_CMD 指向真实官方编辑器', explicitEditor);
    editorCmd = explicitEditor;
    engineRoot = path.resolve(path.dirname(explicitEditor), '..', '..', '..');
  } else {
    for (const candidate of engineCandidates) {
      const candidateEditor = path.join(candidate, 'Engine', 'Binaries', 'Win64', 'UnrealEditor-Cmd.exe');
      if (await exists(candidateEditor)) {
        engineRoot = candidate;
        editorCmd = candidateEditor;
        break;
      }
    }
    if (!editorCmd) {
      throw new BlockedError('本机没有官方 Unreal Editor、UnrealBuildTool、Epic Launcher 或已授权引擎缓存；不下载第三方镜像，不用源码文本检查冒充 UE 编译');
    }
  }
  const editor = path.join(engineRoot, 'Engine', 'Binaries', 'Win64', 'UnrealEditor-Cmd.exe');
  const buildTool = path.join(engineRoot, 'Engine', 'Binaries', 'Win64', 'UnrealBuildTool.dll');
  expect(await exists(editor), '找到官方 UnrealEditor-Cmd.exe', editor);
  expect(await exists(buildTool), '找到官方 UnrealBuildTool.dll', buildTool);
  expect(editorCmd === editor, '实际构建命令来自官方引擎目录', editorCmd);
  return `${engineRoot}；UnrealBuildTool.dll 存在`;
});

if (editorCmd) {
  await testCase('Unreal BuildCookRun 真实 Win64 编译与打包', async () => {
    const archiveDir = path.join(workDir, 'archive');
    await mkdir(archiveDir, { recursive: true });
    const log = path.join(workDir, 'unreal-build.log');
    const result = await runProcess(editorCmd, [
      projectFile,
      '-run=BuildCookRun',
      '-platform=Win64',
      '-clientconfig=Development',
      '-build',
      '-cook',
      '-stage',
      '-package',
      '-archive',
      `-archivedirectory=${archiveDir}`,
      `-abslog=${log}`,
      '-unattended',
      '-nopause',
      '-nullrhi',
      '-stdout',
      '-utf8output',
    ], 900000);
    const text = await readFile(log, 'utf8').catch(() => `${result.stdout}\n${result.stderr}`);
    expect(result.code === 0, '官方 UnrealEditor-Cmd BuildCookRun 退出码为 0', tail(result.stderr || result.stdout || text));
    expect(!/BUILD FAILED|UnrealBuildTool failed|Commandlet failed/i.test(text), 'Unreal 日志没有构建或 Commandlet 失败标志', tail(text));
    expect(text.includes('BUILD SUCCESSFUL') || text.includes('BUILD SUCCESSFUL:'), 'Unreal 日志确认 BUILD SUCCESSFUL', tail(text));
    const packagedCandidates = [
      path.join(archiveDir, 'WindowsNoEditor', 'EyeGuardUnrealReal.exe'),
      path.join(archiveDir, 'Windows', 'EyeGuardUnrealReal.exe'),
      path.join(projectDir, 'Binaries', 'Win64', 'EyeGuardUnrealReal.exe'),
    ];
    let executable = '';
    for (const candidate of packagedCandidates) {
      if (await exists(candidate)) {
        executable = candidate;
        break;
      }
    }
    expect(executable, 'BuildCookRun 生成真实 Unreal Windows 玩家', packagedCandidates.join('；'));
    const size = (await stat(executable)).size;
    expect(size > 5 * 1024 * 1024, 'Unreal 玩家包含真实运行时', `${size} bytes`);
    buildEvidence = {
      log,
      archive_dir: archiveDir,
      executable,
      size,
      sha256: await sha256File(executable),
      exit_code: result.code,
    };
    return `${executable}；${size} bytes；sha256=${buildEvidence.sha256}`;
  });

  if (cases.at(-1)?.status === 'passed') {
    await testCase('Unreal Windows 原生端点与 EyeGuard 探针联调', async () => {
      expect(!(await isPortOpen(5203)), '5203 端口未被其他项目占用');
      const executable = buildEvidence.executable.replaceAll('\\', '/');
      const configPath = await writeConfig(path.join(workDir, 'runtime'), `project: eyeguard-unreal-native-real
type: game3d
base_url: http://127.0.0.1:5203/probe
start_command: ${yamlString(`"${executable}" -ResX=960 -ResY=640 -Windowed`)}
ready_wait_ms: 20000
browser: msedge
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
  kind: unreal
  probe_endpoint: http://127.0.0.1:5203/probe
  probe_timeout_ms: 15000
game:
  dimension: 3d
  probe_checks:
    - 'eyeguard_bridge.contract === "eyeguard.probe-bridge/1" && eyeguard_bridge.engine === "unreal" && scene.dimension === "3d" && scene.name.length > 0 && player.visible === true && player.x === 0 && player.y === 0 && player.z === 100 && camera.valid === true && camera.visible === true && render.frames > 0 && render.width > 0 && render.height > 0'
gate:
  allow_unknown: false
  require_all_checks_compiled: true
  coverage: {}
vision:
  enabled: false
  providers: []
scenes:
  - name: native-release
    actions:
      - wait_ms: 800
      - probe: native-final
    checks:
      - type: probe
        expr: 'scene.dimension === "3d" && player.visible === true && player.z === 100 && camera.valid === true && camera.visible === true && render.frames > 0'
        description: 'Unreal Windows Release 返回真实 3D 快照'
`);
      const run = await runEyeGuard(configPath, 'eyeguard-unreal-native-real');
      const scene = run.result.scenes[0];
      const probe = JSON.parse(await readFile(path.join(run.runDir, 'scenes', 'native-release', 'probes', 'native-final.json'), 'utf8'));
      expect(run.processResult.code === 0, 'EyeGuard CLI 退出码为 0', tail(run.processResult.stderr || run.processResult.stdout));
      expect(scene.actions.every((item) => item.ok), 'Unreal 场景动作全部成功', JSON.stringify(scene.actions));
      expect(scene.checks.length > 0 && scene.checks.every((item) => item.status === 'pass'), 'Unreal 确定性检查全部通过', JSON.stringify(scene.checks));
      expect(probe.source === 'endpoint', 'Unreal 探针来源为真实 HTTP 端点', probe.source);
      expect(probe.engine.bridge_status === 'verified', 'Unreal 桥标记已验证', probe.engine.bridge_status);
      expect(probe.engine.contract === 'eyeguard.probe-bridge/1' && probe.engine.bridge_engine === 'unreal', 'Unreal 桥契约与引擎归属正确', JSON.stringify(probe.engine));
      expect(probe.snapshot.eyeguard_bridge.engine === 'unreal', '快照桥引擎为 Unreal');
      expect(probe.snapshot.scene.name.length > 0 && probe.snapshot.scene.dimension === '3d', '快照来自真实 UE 场景', JSON.stringify(probe.snapshot.scene));
      expect(probe.snapshot.player.visible === true, '真实 Unreal Pawn 可见');
      expect(probe.snapshot.player.x === 0 && probe.snapshot.player.y === 0 && probe.snapshot.player.z === 100, '玩家坐标来自真实 Pawn', JSON.stringify(probe.snapshot.player));
      expect(probe.snapshot.camera.valid === true && probe.snapshot.camera.visible === true, '真实 Unreal 相机有效且可见');
      expect(probe.snapshot.camera.fov > 0, 'Unreal 相机报告真实 FOV', String(probe.snapshot.camera.fov));
      expect(probe.snapshot.render.frames > 0, 'Unreal 渲染帧计数已推进', String(probe.snapshot.render.frames));
      expect(probe.snapshot.render.width > 0 && probe.snapshot.render.height > 0, 'Unreal 报告真实视口尺寸', JSON.stringify(probe.snapshot.render));
      expect(scene.verdict === 'needs_review' && scene.diff.status === 'no_screenshot', '原生端点运行保持无截图需复核边界');
      const log = await readFile(path.join(run.runDir, 'logs', 'start-command.log'), 'utf8');
      expect(log.includes('EYEGUARD_UNREAL_RUNNING') && log.includes('EyeGuard probe listening'), '启动日志来自真实 Unreal 玩家与探针', tail(log));
      expect(await waitForPortClosed(5203), 'EyeGuard 已清理自身 Unreal 玩家与端口');
      runtimeEvidence = {
        run_id: run.runId,
        run_dir: run.runDir,
        verdict: run.result.verdict,
        probe_artifact: path.join(run.runDir, 'scenes', 'native-release', 'probes', 'native-final.json'),
        bridge: probe.engine,
        snapshot: probe.snapshot,
      };
      return `${run.runId}；原生端点桥 verified；门禁 ${run.result.verdict}（无截图）`;
    });
  }
}

evidence.finished_at = new Date().toISOString();
evidence.engine_root = engineRoot || null;
evidence.editor_cmd = editorCmd || null;
evidence.build = buildEvidence;
evidence.runtime = runtimeEvidence;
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
    ? 'blocked_missing_official_engine'
    : 'passed';
const evidencePath = path.join(workDir, 'verification.json');
await writeFile(evidencePath, `${JSON.stringify(evidence, null, 2)}\n`, 'utf8');
console.log(`不重复用例 ${evidence.summary.passed_cases}/${evidence.summary.unique_cases} 通过，${evidence.summary.blocked_cases} 阻塞；断言 ${evidence.summary.passed_assertions}/${evidence.summary.assertions}`);
console.log(`总状态：${evidence.overall_status}`);
console.log(`证据：${evidencePath}`);
if (evidence.overall_status === 'failed') process.exitCode = 1;
if (evidence.overall_status !== 'passed') process.exitCode = 2;
