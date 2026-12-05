import { spawn, spawnSync } from 'node:child_process';
import { access, cp, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { PACKAGE_VERSION } from './lib/package-version.mjs';
const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const cli = path.join(root, 'dist', 'cli', 'index.js');
const mockServer = path.join(root, 'scripts', 'mock-explorer-server.mjs');
const tempDir = path.join(root, '.tmp', 'acceptance-p2i');
const mockPort = 5209;
const mockBase = `http://127.0.0.1:${mockPort}`;

const checks = [];
let failed = 0;
let mockProcess = null;

function record(name, ok, detail = '') {
  checks.push({ name, ok, detail });
  if (!ok) failed += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function runCli(args, timeout = 300000) {
  return spawnSync(process.execPath, [cli, ...args], {
    cwd: root,
    encoding: 'utf8',
    timeout,
    windowsHide: true,
  });
}

function tail(text, limit = 600) {
  const value = String(text ?? '').trim();
  return value.length <= limit ? value : value.slice(-limit);
}

async function exists(target) {
  try {
    await access(target);
    return true;
  } catch {
    return false;
  }
}

async function fileSize(target) {
  try {
    return (await stat(target)).size;
  } catch {
    return 0;
  }
}

async function readJson(target) {
  return JSON.parse(await readFile(target, 'utf8'));
}

async function readHead(target, count) {
  try {
    return (await readFile(target)).subarray(0, count);
  } catch {
    return Buffer.alloc(0);
  }
}

function isPortOpen(port) {
  return new Promise((resolve) => {
    const socket = net.connect({ host: '127.0.0.1', port });
    socket.setTimeout(1200);
    socket.on('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.on('timeout', () => {
      socket.destroy();
      resolve(false);
    });
    socket.on('error', () => resolve(false));
  });
}

function windowCount(pattern) {
  const script = `$c=(Get-Process powershell -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowTitle -match '${pattern}' } | Measure-Object).Count; Write-Output $c`;
  const probe = spawnSync('powershell', ['-NoProfile', '-Command', script], {
    encoding: 'utf8',
    timeout: 60000,
    windowsHide: true,
  });
  return Number(String(probe.stdout ?? '').trim());
}

function recorderProcessCount() {
  const script = "$c=(Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'powershell.exe' -and $_.ProcessId -ne $PID -and $_.CommandLine -match 'desktop-recorder.ps1' } | Measure-Object).Count; Write-Output $c";
  const probe = spawnSync('powershell', ['-NoProfile', '-Command', script], {
    encoding: 'utf8',
    timeout: 60000,
    windowsHide: true,
  });
  return Number(String(probe.stdout ?? '').trim());
}

async function writeConfig(name, yaml) {
  await mkdir(tempDir, { recursive: true });
  const file = path.join(tempDir, name);
  await writeFile(file, yaml, 'utf8');
  return file;
}

async function control(mode) {
  const response = await fetch(`${mockBase}/control`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ mode }),
  });
  if (!response.ok) throw new Error(`mock control 失败：${response.status}`);
}

async function waitForMock() {
  for (let i = 0; i < 100; i += 1) {
    try {
      const response = await fetch(`${mockBase}/health`);
      if (response.ok) return;
    } catch {
      // 继续等待
    }
    await sleep(200);
  }
  throw new Error('mock 决策服务未就绪');
}

async function startMock() {
  if (await isPortOpen(mockPort)) {
    throw new Error(`端口 ${mockPort} 已被占用，无法启动 mock 决策服务`);
  }
  mockProcess = spawn(process.execPath, [mockServer], {
    cwd: root,
    env: { ...process.env, MOCK_EXPLORER_PORT: String(mockPort) },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  mockProcess.stdout.on('data', (chunk) => process.stdout.write(`[mock] ${chunk}`));
  mockProcess.stderr.on('data', (chunk) => process.stderr.write(`[mock] ${chunk}`));
  await waitForMock();
}

async function stopMock() {
  if (!mockProcess) return;
  const pid = mockProcess.pid;
  mockProcess.kill();
  mockProcess = null;
  await sleep(500);
  if (pid && await isPortOpen(mockPort)) {
    spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true });
    await sleep(300);
  }
}

async function listRunDirs() {
  const runsDir = path.join(tempDir, '.eyeguard', 'runs');
  if (!(await exists(runsDir))) return [];
  const entries = await readdir(runsDir, { withFileTypes: true });
  return entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name);
}

async function runConfig(command, project, configPath, timeout = 300000) {
  const before = new Set(await listRunDirs());
  const proc = runCli([command, project, '--config', configPath], timeout);
  const after = await listRunDirs();
  const created = after.filter((name) => !before.has(name));
  if (created.length !== 1) {
    record(`${project} 运行目录`, false, `新增 ${created.length} 个目录；stderr=${tail(proc.stderr)}`);
    return null;
  }
  const runDir = path.join(tempDir, '.eyeguard', 'runs', created[0]);
  const result = await readJson(path.join(runDir, 'result.json'));
  return { proc, runDir, result };
}

function sceneConfig(project, sceneName, options = {}) {
  const desktopLines = options.desktop
    ? `  desktop:\n    interval_ms: ${options.desktop.intervalMs}\n`
    : '';
  const recordLines = `record:
  video: true
  keyframes: 3
${desktopLines}${options.ffmpegPath ? `  ffmpeg_path: "${options.ffmpegPath.replace(/\\/g, '/')}"\n` : ''}`;
  const actions = options.light
    ? `      - wait_ms: 300
      - screenshot: saved
`
    : `      - fill:
          selector: nameBox
          value: 火眼录屏验收
      - click: saveButton
      - wait_ms: 900
      - screenshot: saved
`;
  const checks = options.light
    ? `      - type: deterministic
        expr: "controlExists('saveButton') && control('saveButton').enabled"
        description: "保存按钮存在且启用"
      - type: deterministic
        expr: "noCrash()"
        description: "进程存活且响应"
`
    : `      - type: deterministic
        expr: "controlExists('saveButton') && control('saveButton').enabled"
        description: "保存按钮存在且启用"
      - type: deterministic
        expr: "noCrash()"
        description: "进程存活且响应"
      - type: deterministic
        expr: "logText.includes('已保存') && !logHasError()"
        description: "保存日志写入且无错误"
`;
  return `project: ${project}
type: desktop
start_command: powershell -NoProfile -ExecutionPolicy Bypass -File app.ps1
ready_wait_ms: 2500
baseline:
  dir: .eyeguard/baselines
  require_approval: false
  drift_alert_runs: 3
diff:
  pixel_threshold: 0.005
  pixelmatch_threshold: 0.1
  ignore_regions: []
desktop:
  window_title: 火眼桌面验收演示
  process_name: powershell
  logs: [demo.log]
  timeout_ms: 10000
gate:
  allow_unknown: false
  require_all_checks_compiled: true
  coverage: {}
${recordLines}
scenes:
  - name: ${sceneName}
    actions:
${actions}    checks:
${checks}`;
}

function explorerConfig(project) {
  return `project: ${project}
type: desktop
start_command: powershell -NoProfile -ExecutionPolicy Bypass -File explore-app.ps1
ready_wait_ms: 2500
baseline:
  dir: .eyeguard/baselines
  require_approval: false
  drift_alert_runs: 3
diff:
  pixel_threshold: 0.005
  pixelmatch_threshold: 0.1
  ignore_regions: []
desktop:
  window_title: 火眼桌面探索演示
  process_name: powershell
  logs: [explore-demo.log]
  timeout_ms: 10000
gate:
  allow_unknown: false
  require_all_checks_compiled: true
  coverage: {}
record:
  desktop:
    interval_ms: 50
scenes: []
explorer:
  enabled: true
  goal: 探索桌面应用主要功能，发现死控件、交互异常与界面缺陷
  record_video: true
  settle_ms: 300
  max_elements: 40
  budget:
    max_steps: 8
    max_minutes: 5
    max_tokens: 60000
  provider:
    name: mock-desktop-planner
    kind: openai-compatible
    model: mock-desktop-explorer
    base_url: ${mockBase}/v1
    timeout_ms: 15000
    max_tokens: 1200
    temperature: 0
`;
}

async function scenarioRegistry(scenePath, explorerPath, badIntervalPath) {
  const version = runCli(['--version'], 30000);
  record('CLI 版本', String(version.stdout).trim() === PACKAGE_VERSION, String(version.stdout).trim());

  const adapters = runCli(['adapters'], 60000);
  const text = `${adapters.stdout ?? ''}\n${adapters.stderr ?? ''}`;
  record('适配器声明桌面录屏能力', text.includes('桌面场景与桌面探索录屏')
    && text.includes('结束后合成 WebM、抽取关键帧')
    && !text.includes('桌面探索录屏在后续阶段提供'), tail(text, 400));
  record('适配器声明桌面录屏限制', text.includes('约 15 fps')
    && text.includes('record.desktop.interval_ms')
    && text.includes('窗口被遮挡、最小化或移到屏幕外'), tail(text, 400));

  for (const [label, file] of [['桌面场景录屏配置', scenePath], ['桌面探索录屏配置', explorerPath]]) {
    const proc = runCli(['list', '--config', file], 60000);
    record(`${label}可加载`, proc.status === 0, tail(proc.stderr, 200));
  }
  const bad = runCli(['list', '--config', badIntervalPath], 60000);
  record('录屏间隔越界被拒绝', bad.status === 2
    && String(bad.stderr).includes('record.desktop.interval_ms'), tail(bad.stderr, 300));
}

async function decodeVideo(ffmpegPath, target) {
  const output = path.join(tempDir, 'decode-check.webm');
  await rm(output, { force: true });
  return new Promise((resolve) => {
    const child = spawn(ffmpegPath, [
      '-v', 'error', '-y', '-i', target,
      '-c:v', 'libvpx-vp9', '-crf', '50', '-deadline', 'realtime', '-cpu-used', '8', '-an',
      output,
    ], {
      stdio: ['ignore', 'ignore', 'pipe'],
      windowsHide: true,
    });
    let stderr = '';
    child.stderr?.on('data', (chunk) => {
      if (stderr.length < 2000) stderr += chunk.toString();
    });
    child.on('error', (error) => resolve({ ok: false, detail: error.message }));
    child.on('close', async (code) => {
      const size = await fileSize(output);
      resolve({
        ok: code === 0 && size > 0,
        detail: code === 0 && size > 0 ? `${size} 字节` : tail(stderr || `退出码 ${code}`, 400),
      });
    });
  });
}

async function verifyVideo(label, runDir, relative) {
  if (typeof relative !== 'string' || relative === '') {
    record(`${label} 视频路径`, false, String(relative));
    return;
  }
  const target = path.join(runDir, relative);
  const size = await fileSize(target);
  record(`${label} 视频路径`, relative.endsWith('video.webm'), relative);
  record(`${label} 视频存在`, size > 2000, `${size} 字节`);
  const head = await readHead(target, 4);
  record(`${label} WebM 头`, head.length === 4
    && head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3, head.toString('hex'));
  const ffmpeg = await resolveFfmpegFromDist();
  if (!ffmpeg) {
    record(`${label} 视频可解码`, false, '找不到 ffmpeg');
    return;
  }
  const decoded = await decodeVideo(ffmpeg, target);
  record(`${label} 视频可解码`, decoded.ok, decoded.detail);
}

async function verifyKeyframes(label, runDir, runDirRelative) {
  const keyframes = runDirRelative ?? [];
  record(`${label} 关键帧数量`, keyframes.length === 3, String(keyframes.length));
  let valid = keyframes.length > 0;
  const details = [];
  for (const relative of keyframes) {
    const target = path.join(runDir, relative);
    const size = await fileSize(target);
    const head = await readHead(target, 2);
    const jpeg = head.length === 2 && head[0] === 0xff && head[1] === 0xd8;
    details.push(`${relative}:${size}/${jpeg ? 'jpeg' : 'bad'}`);
    if (size < 1000 || !jpeg) valid = false;
  }
  record(`${label} 关键帧文件`, valid, details.join(', '));
}

let resolvedFfmpeg;
async function resolveFfmpegFromDist() {
  if (resolvedFfmpeg !== undefined) return resolvedFfmpeg;
  const module = await import(pathToFileURL(path.join(root, 'dist', 'record', 'ffmpeg.js')).href);
  const resolution = await module.resolveFfmpeg();
  resolvedFfmpeg = resolution.path ?? null;
  return resolvedFfmpeg;
}

async function probeVideoDuration(ffmpegPath, target) {
  const proc = spawnSync(ffmpegPath, ['-hide_banner', '-i', target], {
    encoding: 'utf8',
    timeout: 30000,
    windowsHide: true,
  });
  const text = `${proc.stderr ?? ''}`;
  const match = text.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/);
  if (!match) return null;
  return Math.round((Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3])) * 1000);
}

async function verifyRecordingPacing(label, runDir, relative, meta, expectedInterval) {
  record(`${label} 录屏间隔为配置值`, meta?.interval_ms === expectedInterval,
    JSON.stringify({ interval_ms: meta?.interval_ms, expected: expectedInterval }));
  const captureMs = Number(meta?.duration_ms ?? 0);
  const frames = Number(meta?.frames ?? 0);
  const effFps = captureMs > 0 ? frames / (captureMs / 1000) : 0;
  // Effective rate is machine/load dependent by design; only assert the recorder
  // kept producing frames and let interval_ms/duration checks prove the pacing.
  record(`${label} 录屏持续出帧`, frames >= 10 && captureMs > 0 && effFps >= 2,
    `frames=${frames} duration=${captureMs}ms eff=${effFps.toFixed(1)}fps`);
  const ffmpeg = await resolveFfmpegFromDist();
  if (!ffmpeg || typeof relative !== 'string' || relative === '') {
    record(`${label} 视频时长与实测一致`, false, ffmpeg ? `视频路径 ${relative}` : '找不到 ffmpeg');
    return;
  }
  const videoMs = await probeVideoDuration(ffmpeg, path.join(runDir, relative));
  record(`${label} 视频时长与实测一致`, videoMs !== null && captureMs > 0
    && Math.abs(videoMs - captureMs) <= 2000,
  `video=${videoMs}ms capture=${captureMs}ms`);
}

async function scenarioSceneRecording(configPath) {
  const run = await runConfig('run', 'p2i-scene', configPath);
  if (!run) return;
  const { proc, runDir, result } = run;
  record('桌面场景录屏退出码', proc.status === 0, `实际 ${proc.status}`);
  record('桌面场景录屏总结论', result.verdict === 'pass', String(result.verdict));
  record('桌面场景录屏 schema', result.schemaVersion === 'eyeguard.p2-adapters/10',
    String(result.schemaVersion));

  const scene = result.scenes?.[0];
  const recording = scene?.recording;
  record('桌面场景录屏状态', scene?.verdict === 'pass'
    && recording?.status === 'recorded'
    && !recording?.warning, JSON.stringify({
    verdict: scene?.verdict, status: recording?.status, warning: recording?.warning,
  }));
  await verifyVideo('桌面场景', runDir, recording?.video);
  await verifyKeyframes('桌面场景', runDir, recording?.keyframes);

  const sceneDir = path.join(runDir, 'scenes', '录屏保存流程');
  record('场景原始帧已清理', !(await exists(path.join(sceneDir, 'record-frames'))));
  record('场景录屏信号文件已清理', !(await exists(path.join(sceneDir, 'record.stop')))
    && !(await exists(path.join(sceneDir, 'record.ready'))));
  const meta = await readJson(path.join(sceneDir, 'record-meta.json')).catch(() => null);
  record('场景录屏元数据', meta?.ok === true && meta.frames > 0 && meta.width > 0 && meta.height > 0,
    JSON.stringify(meta));
  await verifyRecordingPacing('桌面场景', runDir, recording?.video, meta, 66);

  const markdown = await readFile(path.join(runDir, 'report.md'), 'utf8').catch(() => '');
  record('场景报告含录屏与关键帧', markdown.includes('scenes/录屏保存流程/video.webm')
    && markdown.includes('keyframes/key-01.jpg'), tail(markdown, 300));
  const summary = result.summary ?? {};
  record('场景录屏摘要计数', summary.recordedScenes === 1 && summary.keyframes === 3,
    JSON.stringify({ recordedScenes: summary.recordedScenes, keyframes: summary.keyframes }));
}

async function scenarioMissingFfmpeg(configPath, missingPath) {
  await rm(path.join(tempDir, '.eyeguard', 'baselines'), { recursive: true, force: true });
  let run = await runConfig('run', 'p2i-noffmpeg', configPath);
  if (run && String(run.result.scenes?.[0]?.error ?? '').includes('桌面助手执行超时')) {
    console.log('桌面助手偶发超时，清理基线后重试一次降级场景');
    await rm(path.join(tempDir, '.eyeguard', 'baselines'), { recursive: true, force: true });
    await sleep(2000);
    run = await runConfig('run', 'p2i-noffmpeg', configPath);
  }
  if (!run) return;
  const { proc, runDir, result } = run;
  record('缺少 ffmpeg 退出码', proc.status === 1, `实际 ${proc.status}`);
  record('缺少 ffmpeg 结论', result.verdict === 'needs_review', String(result.verdict));
  const scene = result.scenes?.[0];
  const recording = scene?.recording;
  record('缺少 ffmpeg 录屏降级', recording?.status === 'error'
    && String(recording.reason).includes('record.ffmpeg_path')
    && String(recording.reason).includes('不存在或不可执行'), JSON.stringify(recording));
  record('缺少 ffmpeg 场景仍执行', (scene?.checks ?? []).length === 2
    && scene.checks.every((check) => check.status === 'pass'),
  (scene?.checks ?? []).map((check) => `${check.description}:${check.status}`).join(' | '));
  record('缺少 ffmpeg 无视频文件', !(await exists(path.join(
    runDir, 'scenes', '录屏降级', 'video.webm',
  ))) && missingPath.length > 0);
}

async function scenarioExplorerRecording(configPath) {
  await control('desktop');
  const run = await runConfig('explore', 'p2i-explore', configPath);
  if (!run) return;
  const { proc, runDir, result } = run;
  record('桌面探索录屏退出码', proc.status === 1, `实际 ${proc.status}`);
  record('桌面探索录屏结论', result.verdict === 'needs_review', String(result.verdict));
  record('桌面探索录屏 schema', result.schemaVersion === 'eyeguard.p2-adapters/10',
    String(result.schemaVersion));

  const explore = result.explore;
  const recording = explore?.recording;
  record('桌面探索录屏状态', explore?.status === 'explored'
    && explore.steps.length === 4
    && recording?.status === 'recorded'
    && !recording?.warning, JSON.stringify({
    status: explore?.status, steps: explore?.steps?.length,
    recording: recording?.status, warning: recording?.warning,
  }));
  record('桌面探索录屏不降级', !(explore?.reasons ?? []).some((reason) => String(reason).includes('录屏失败')),
    (explore?.reasons ?? []).join('；'));
  record('桌面探索录屏路径', recording?.video === 'explore/recording/video.webm',
    String(recording?.video));
  await verifyVideo('桌面探索', runDir, recording?.video);
  await verifyKeyframes('桌面探索', runDir, recording?.keyframes);
  const exploreMeta = await readJson(path.join(
    runDir, 'explore', 'recording', 'record-meta.json',
  )).catch(() => null);
  await verifyRecordingPacing('桌面探索', runDir, recording?.video, exploreMeta, 50);
  record('探索原始帧已清理', !(await exists(path.join(runDir, 'explore', 'recording', 'record-frames'))));

  const markdown = await readFile(path.join(runDir, 'report.md'), 'utf8').catch(() => '');
  record('探索报告含录屏', markdown.includes('explore/recording/video.webm'),
    tail(markdown, 300));
  const summary = result.summary ?? {};
  record('探索录屏摘要计数', summary.recordedScenes === 0 && summary.keyframes === 3,
    JSON.stringify({ recordedScenes: summary.recordedScenes, keyframes: summary.keyframes }));
}

async function scenarioCleanup() {
  record('mock 决策服务已停止', (await isPortOpen(mockPort)) === false);
  record('桌面录屏进程已退出', recorderProcessCount() === 0, String(recorderProcessCount()));
  record('桌面演示窗口已关闭', windowCount('火眼桌面验收演示') === 0
    && windowCount('火眼桌面探索演示') === 0,
  `${windowCount('火眼桌面验收演示')}/${windowCount('火眼桌面探索演示')}`);
}

async function main() {
  await rm(tempDir, { recursive: true, force: true });
  await mkdir(tempDir, { recursive: true });
  await cp(path.join(root, 'examples', 'desktop-demo', 'app.ps1'), path.join(tempDir, 'app.ps1'));
  await cp(path.join(root, 'examples', 'desktop-demo', 'explore-app.ps1'),
    path.join(tempDir, 'explore-app.ps1'));

  const scenePath = await writeConfig('scene-record.yaml', sceneConfig('p2i-scene', '录屏保存流程'));
  const missingFfmpeg = path.join(tempDir, 'missing-ffmpeg.exe');
  const noFfmpegPath = await writeConfig('scene-no-ffmpeg.yaml', sceneConfig(
    'p2i-noffmpeg', '录屏降级', { ffmpegPath: missingFfmpeg, light: true },
  ));
  const explorerPath = await writeConfig('explore-record.yaml', explorerConfig('p2i-explore'));
  const badIntervalPath = await writeConfig('scene-bad-interval.yaml', sceneConfig(
    'p2i-bad-interval', '间隔越界', { desktop: { intervalMs: 5 } },
  ));

  if (await isPortOpen(mockPort)) {
    throw new Error(`端口 ${mockPort} 已被占用；请先停止相关服务再跑验收`);
  }

  try {
    await scenarioRegistry(scenePath, explorerPath, badIntervalPath);
    await scenarioSceneRecording(scenePath);
    await scenarioMissingFfmpeg(noFfmpegPath, missingFfmpeg);
    await startMock();
    await scenarioExplorerRecording(explorerPath);
    await stopMock();
    await scenarioCleanup();
  } finally {
    await stopMock();
  }

  console.log('');
  console.log(`验收结果：${checks.length - failed}/${checks.length} 通过`);
  if (failed > 0) {
    console.log('失败项：');
    for (const check of checks.filter((item) => !item.ok)) {
      console.log(`- ${check.name}${check.detail ? `：${check.detail}` : ''}`);
    }
    process.exitCode = 1;
  }
}

main().catch(async (error) => {
  console.error(`验收中断：${error.stack ?? error.message}`);
  await stopMock();
  process.exitCode = 2;
});
