import { spawn, spawnSync } from 'node:child_process';
import { access, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

import { EXPECTED_MCP_TOOLS } from './lib/mcp-tools.mjs';
const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const cli = path.join(root, 'dist', 'cli', 'index.js');
const mockServer = path.join(root, 'scripts', 'mock-explorer-server.mjs');
const tempDir = path.join(root, '.tmp', 'acceptance-p2d');
const sitePort = 5173;
const siteUrl = `http://127.0.0.1:${sitePort}`;
const explorerPort = 5183;
const explorerUrl = `http://127.0.0.1:${explorerPort}`;
const mockPort = 5202;
const mockBase = `http://127.0.0.1:${mockPort}`;
const visionMockPort = 5199;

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

async function isWebm(target) {
  try {
    const buffer = await readFile(target);
    return buffer.length > 4
      && buffer[0] === 0x1a && buffer[1] === 0x45 && buffer[2] === 0xdf && buffer[3] === 0xa3;
  } catch {
    return false;
  }
}

function demoConfigYaml(options = {}) {
  const {
    project,
    pagePath = '/',
    initialWait = 500,
    frames = null,
    framesBare = false,
    postWait = 100,
    recordVideo = false,
    keyframes = 3,
    ffmpegPath = null,
    withTemporal = true,
    frameCount = 8,
    intervalMs = 150,
    threshold = 0.45,
  } = options;
  const framesBlock = frames
    ? `      - frames:\n          count: ${frames.count}\n          interval_ms: ${frames.intervalMs}\n`
    : framesBare
      ? '      - frames: {}\n'
      : '';
  const temporalBlock = withTemporal
    ? `temporal:\n  frame_count: ${frameCount}\n  interval_ms: ${intervalMs}\n  change_threshold: ${threshold}\n`
    : '';
  const ffmpegBlock = ffmpegPath ? `  ffmpeg_path: ${ffmpegPath}\n` : '';
  return `project: ${project}
type: web
base_url: ${siteUrl}
start_command: node ../../examples/demo-site/server.mjs
ready_wait_ms: 20000
browser: msedge
headless: true
viewport:
  width: 1280
  height: 720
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
  timeout_ms: 30000
record:
  video: ${recordVideo}
  keyframes: ${keyframes}
${ffmpegBlock}${temporalBlock}gate:
  allow_unknown: false
  require_all_checks_compiled: true
  coverage: {}
vision:
  enabled: false
  providers: []
scenes:
  - name: home
    actions:
      - goto: ${pagePath}
      - wait_ms: ${initialWait}
${framesBlock}      - wait_ms: ${postWait}
      - screenshot: shot
    checks:
      - type: deterministic
        expr: "document.body !== null"
        description: "页面已渲染"
      - type: deterministic
        text: "无控制台 error"
      - type: deterministic
        text: "无资源 404"
`;
}

function explorerConfigYaml() {
  return `project: acceptance-p2d-explore
type: web
base_url: ${explorerUrl}
start_command: node ../../examples/explorer-site/server.mjs
ready_wait_ms: 60000
browser: msedge
headless: true
viewport:
  width: 1280
  height: 720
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
  timeout_ms: 45000
record:
  video: false
  keyframes: 2
temporal:
  frame_count: 4
  interval_ms: 250
  change_threshold: 0.45
gate:
  allow_unknown: false
  require_all_checks_compiled: true
  coverage: {}
explorer:
  enabled: true
  goal: 探索购物流程，发现死按钮与布局问题
  strategy: state-machine
  allow_combinations: false
  record_video: true
  settle_ms: 300
  max_elements: 40
  verify_repro: true
  budget:
    max_steps: 12
    max_minutes: 5
    max_tokens: 100000
  provider:
    name: explorer-mock
    kind: openai-compatible
    model: mock-explorer
    base_url: ${mockBase}
    timeout_ms: 30000
    max_tokens: 800
    temperature: 0
scenes: []
`;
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

async function isPortOpen(port) {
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

async function listRunDirs() {
  const runsDir = path.join(tempDir, '.eyeguard', 'runs');
  if (!(await exists(runsDir))) return [];
  const entries = await readdir(runsDir, { withFileTypes: true });
  return entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name);
}

async function loadRun(name) {
  const runDir = path.join(tempDir, '.eyeguard', 'runs', name);
  const result = JSON.parse(await readFile(path.join(runDir, 'result.json'), 'utf8'));
  return { runDir, result };
}

async function runScene(label, options, timeout = 180000) {
  const config = await writeConfig(`${label}.yaml`, demoConfigYaml(options));
  const before = new Set(await listRunDirs());
  const proc = runCli(['run', options.project, '--config', config], timeout);
  const after = await listRunDirs();
  const created = after.filter((name) => !before.has(name));
  if (created.length !== 1) {
    record(`${label} 运行目录`, false, `新增 ${created.length} 个目录；stderr=${tail(proc.stderr)}`);
    return null;
  }
  const loaded = await loadRun(created[0]);
  const run = { ...loaded, config, proc, output: `${proc.stdout ?? ''}\n${proc.stderr ?? ''}` };
  if ((run.result.scenes ?? []).length === 0) {
    record(`${label} 场景结果`, false,
      `result.json 无 scenes；verdict=${run.result.verdict}；${tail(run.output)}`);
    return null;
  }
  return run;
}

async function runExplore(label, configPath) {
  const before = new Set(await listRunDirs());
  const proc = runCli(['explore', 'acceptance-p2d-explore', '--config', configPath], 600000);
  const after = await listRunDirs();
  const created = after.filter((name) => !before.has(name));
  if (created.length !== 1) {
    record(`${label} 运行目录`, false, `新增 ${created.length} 个目录；stderr=${tail(proc.stderr)}`);
    return null;
  }
  const loaded = await loadRun(created[0]);
  return { ...loaded, proc, output: `${proc.stdout ?? ''}\n${proc.stderr ?? ''}` };
}

function sceneOf(run) {
  return run?.result.scenes?.[0];
}

function recordBasics(label, run, expected) {
  if (!run) return false;
  record(`${label} 退出码`, run.proc.status === expected.exit, `实际 ${run.proc.status}`);
  record(`${label} 总结论`, run.result.verdict === expected.verdict, run.result.verdict);
  record(`${label} schema`, run.result.schemaVersion === 'eyeguard.p2-adapters/10', String(run.result.schemaVersion));
  return true;
}

async function rawVideoDirs() {
  const found = [];
  for (const name of await listRunDirs()) {
    if (await exists(path.join(tempDir, '.eyeguard', 'runs', name, 'videos'))) found.push(name);
  }
  return found;
}

async function scenarioDefaultOff() {
  const run = await runScene('default-off', { project: 'p2d-off' });
  if (!recordBasics('default-off', run, { exit: 0, verdict: 'pass' })) return;
  const { result, runDir, output } = run;
  const scene = sceneOf(run);
  record('default-off 无录屏结果', scene.recording === undefined, JSON.stringify(scene.recording ?? null));
  record('default-off 无帧间结果', scene.temporal === undefined, JSON.stringify(scene.temporal ?? null));
  record('default-off artifacts 无视频', result.artifacts.videos === undefined);
  record('default-off 摘要为零', result.summary.recordedScenes === 0
    && result.summary.keyframes === 0
    && result.summary.temporalAnomalies === 0
    && result.summary.temporalHighAnomalies === 0, JSON.stringify({
    recordedScenes: result.summary.recordedScenes,
    keyframes: result.summary.keyframes,
    temporalAnomalies: result.summary.temporalAnomalies,
  }));
  record('default-off 无 videos 目录', !(await exists(path.join(runDir, 'videos'))));
  record('default-off 控制台无录屏摘要', !output.includes('录屏：') && !output.includes('帧间：'));
  const md = await readFile(path.join(runDir, 'report.md'), 'utf8');
  record('default-off 报告无录屏章节', !md.includes('### 录屏与帧间检查'));
}

async function scenarioSceneVideo() {
  const run = await runScene('scene-video', {
    project: 'p2d-video',
    recordVideo: true,
    keyframes: 3,
  });
  if (!recordBasics('scene-video', run, { exit: 0, verdict: 'pass' })) return;
  const { result, runDir, output } = run;
  const scene = sceneOf(run);
  const recording = scene.recording;
  record('scene-video 录屏成功', recording?.status === 'recorded', String(recording?.status));
  record('scene-video 录屏路径', recording?.video === 'scenes/home/video.webm', String(recording?.video));
  const videoFile = path.join(runDir, recording?.video ?? 'missing');
  record('scene-video WebM 落盘', await exists(videoFile)
    && (await fileSize(videoFile)) > 1000
    && await isWebm(videoFile), `${await fileSize(videoFile)} 字节`);
  const keyframes = recording?.keyframes ?? [];
  let keyframeOk = keyframes.length === 3;
  for (const item of keyframes) {
    if (!(await exists(path.join(runDir, item))) || (await fileSize(path.join(runDir, item))) === 0) keyframeOk = false;
  }
  record('scene-video 关键帧 3 张', keyframeOk, keyframes.join(','));
  record('scene-video 摘要统计', result.summary.recordedScenes === 1 && result.summary.keyframes === 3,
    `${result.summary.recordedScenes}/${result.summary.keyframes}`);
  record('scene-video 产物清单', Array.isArray(result.artifacts.videos)
    && result.artifacts.videos.length === 1
    && result.artifacts.videos[0] === 'scenes/home/video.webm', JSON.stringify(result.artifacts.videos));
  record('scene-video 清理原始录像目录', !(await exists(path.join(runDir, 'videos'))));
  record('scene-video 控制台摘要', output.includes('录屏：1 段')
    && output.includes('关键帧 3 张'), tail(output, 300));
  const md = await readFile(path.join(runDir, 'report.md'), 'utf8');
  const html = await readFile(path.join(runDir, 'report.html'), 'utf8');
  record('scene-video Markdown 章节', md.includes('### 录屏与帧间检查')
    && md.includes('scenes/home/video.webm'));
  record('scene-video HTML 章节', html.includes('录屏与帧间检查')
    && html.includes('class="recording-video"')
    && html.includes('关键帧 1'));
}

async function scenarioTemporalFlash() {
  const run = await runScene('temporal-flash', {
    project: 'p2d-flash',
    pagePath: '/temporal.html?flash_start=800&flash_ms=200&flash_repeat_ms=400',
    initialWait: 600,
    frames: { count: 6, intervalMs: 250 },
    postWait: 100,
    recordVideo: true,
    keyframes: 2,
  });
  if (!recordBasics('temporal-flash', run, { exit: 1, verdict: 'needs_review' })) return;
  const { result, runDir, output } = run;
  const scene = sceneOf(run);
  const temporal = scene.temporal;
  record('temporal-flash 场景需复核', scene.verdict === 'needs_review', scene.verdict);
  record('temporal-flash 检查状态', temporal?.status === 'checked', String(temporal?.status));
  record('temporal-flash 采样帧数', temporal?.frames === 6
    && temporal?.samples.length === 1
    && temporal.samples[0].frames.length === 6, `${temporal?.frames}/${temporal?.samples.length}`);
  const kinds = new Set((temporal?.anomalies ?? []).map((item) => item.kind));
  record('temporal-flash 抓到闪白', kinds.has('flash_white'), [...kinds].join(','));
  record('temporal-flash 抓到突变', kinds.has('sudden_change'), [...kinds].join(','));
  record('temporal-flash 高严重度异常', (temporal?.anomalies ?? []).some((item) => item.severity === 'high'),
    String(temporal?.anomalies.filter((item) => item.severity === 'high').length));
  record('temporal-flash 只进需复核', result.verdict === 'needs_review' && scene.verdict !== 'blocked');
  record('temporal-flash 摘要计数', result.summary.temporalAnomalies === temporal?.anomalies.length
    && result.summary.temporalHighAnomalies >= 1, `${result.summary.temporalAnomalies}/${result.summary.temporalHighAnomalies}`);
  record('temporal-flash 不占风险预算', result.risk.passed === true, JSON.stringify(result.risk.reasons));
  record('temporal-flash 录屏仍然成功', scene.recording?.status === 'recorded'
    && await isWebm(path.join(runDir, scene.recording?.video ?? 'missing')));
  const frames = temporal?.samples[0]?.frames ?? [];
  let framesOk = frames.length === 6;
  for (const frame of frames) {
    if (!(await exists(path.join(runDir, frame.image)))) framesOk = false;
  }
  record('temporal-flash 帧图片落盘', framesOk);
  const artifact = path.join(runDir, temporal?.artifact ?? 'missing');
  record('temporal-flash 帧间产物', temporal?.artifact === 'scenes/home/temporal.json'
    && await exists(artifact), String(temporal?.artifact));
  if (await exists(artifact)) {
    const data = JSON.parse(await readFile(artifact, 'utf8'));
    record('temporal-flash 产物结构', data.schema_version === 'eyeguard.temporal/1',
      String(data.schema_version));
    record('temporal-flash 产物内容', data.status === 'checked'
      && data.samples?.length === 1
      && data.samples[0]?.frames?.length === 6
      && data.threshold === 0.45, `${data.status}/${data.samples?.length}`);
  }
  record('temporal-flash 控制台摘要', output.includes('帧间：异常')
    && output.includes('最高只进需复核'), tail(output, 300));
  const md = await readFile(path.join(runDir, 'report.md'), 'utf8');
  const html = await readFile(path.join(runDir, 'report.html'), 'utf8');
  record('temporal-flash Markdown 帧间', md.includes('### 录屏与帧间检查')
    && md.includes('闪白') && md.includes('帧间数据'));
  record('temporal-flash HTML 帧间', html.includes('temporal-anomalies')
    && html.includes('帧序列（6 帧）')
    && html.includes('temporal.json'));
}

async function scenarioTemporalStatic() {
  const run = await runScene('temporal-static', {
    project: 'p2d-static',
    initialWait: 400,
    frames: { count: 4, intervalMs: 150 },
    postWait: 100,
  });
  if (!recordBasics('temporal-static', run, { exit: 0, verdict: 'pass' })) return;
  const { result, runDir, output } = run;
  const scene = sceneOf(run);
  record('temporal-static 无录屏结果', scene.recording === undefined);
  record('temporal-static 检查状态', scene.temporal?.status === 'checked', String(scene.temporal?.status));
  record('temporal-static 静态页零异常', scene.temporal?.frames === 4
    && scene.temporal?.anomalies.length === 0, `${scene.temporal?.frames}/${scene.temporal?.anomalies.length}`);
  record('temporal-static 摘要为零', result.summary.temporalAnomalies === 0
    && result.summary.temporalHighAnomalies === 0);
  record('temporal-static 结论通过', scene.verdict === 'pass');
  record('temporal-static 控制台摘要', output.includes('帧间：异常 0 项'), tail(output, 200));
  const md = await readFile(path.join(runDir, 'report.md'), 'utf8');
  record('temporal-static Markdown 零异常', md.includes('### 录屏与帧间检查')
    && md.includes('未发现帧间异常'));
}

async function scenarioTemporalDefaults() {
  const run = await runScene('temporal-defaults', {
    project: 'p2d-defaults',
    pagePath: '/temporal.html?flash_start=999999',
    initialWait: 500,
    framesBare: true,
    withTemporal: false,
    postWait: 100,
  });
  if (!recordBasics('temporal-defaults', run, { exit: 0, verdict: 'pass' })) return;
  const scene = sceneOf(run);
  const temporal = scene.temporal;
  const frames = temporal?.samples?.[0]?.frames ?? [];
  const span = frames.length >= 2 ? frames[frames.length - 1].timestampMs - frames[0].timestampMs : 0;
  record('temporal-defaults 默认帧数 8', temporal?.frames === 8, String(temporal?.frames));
  record('temporal-defaults 默认间隔约 150ms', frames.length === 8 && span >= 900 && span <= 3000,
    `frames=${frames.length} span=${span}`);
  record('temporal-defaults 静态页零异常', (temporal?.anomalies ?? []).length === 0,
    String(temporal?.anomalies?.length));
  record('temporal-defaults 结论通过', scene.verdict === 'pass', scene.verdict);
}

async function scenarioTemporalDim() {
  const run = await runScene('temporal-dim', {
    project: 'p2d-dim',
    pagePath: '/temporal.html?bug=dim&flash_start=1500',
    initialWait: 600,
    framesBare: true,
    withTemporal: false,
    postWait: 100,
  });
  if (!recordBasics('temporal-dim', run, { exit: 1, verdict: 'needs_review' })) return;
  const { result } = run;
  const scene = sceneOf(run);
  const temporal = scene.temporal;
  const anomalies = temporal?.anomalies ?? [];
  const changes = anomalies.filter((item) => item.kind === 'sudden_change');
  record('temporal-dim 抓到整屏突变', changes.length >= 1, anomalies.map((item) => item.kind).join(','));
  record('temporal-dim 变化比例接近整屏', changes.some((item) => (item.ratio ?? 0) >= 0.9),
    JSON.stringify(changes.map((item) => item.ratio)));
  record('temporal-dim 高严重度', changes.some((item) => item.severity === 'high'),
    JSON.stringify(changes.map((item) => item.severity)));
  record('temporal-dim 默认帧数 8', temporal?.frames === 8, String(temporal?.frames));
  record('temporal-dim 只进需复核', result.verdict === 'needs_review' && scene.verdict !== 'blocked');
  record('temporal-dim 摘要计数', result.summary.temporalAnomalies === anomalies.length
    && result.summary.temporalHighAnomalies >= 1, `${result.summary.temporalAnomalies}/${result.summary.temporalHighAnomalies}`);
}

async function scenarioTemporalLocal() {
  const run = await runScene('temporal-local', {
    project: 'p2d-local',
    pagePath: '/temporal.html?bug=local&flash_start=1500',
    initialWait: 600,
    framesBare: true,
    withTemporal: false,
    postWait: 100,
  });
  if (!recordBasics('temporal-local', run, { exit: 1, verdict: 'needs_review' })) return;
  const { result } = run;
  const scene = sceneOf(run);
  const temporal = scene.temporal;
  const anomalies = temporal?.anomalies ?? [];
  const locals = anomalies.filter((item) => item.kind === 'local_change');
  record('temporal-local 抓到局部突变', locals.length >= 1, anomalies.map((item) => item.kind).join(','));
  record('temporal-local 命中左上分区', locals.some((item) => item.region?.col === 0 && item.region?.row === 0),
    JSON.stringify(locals.map((item) => item.region)));
  record('temporal-local 分区变化占比高', locals.some((item) => (item.ratio ?? 0) >= 0.9),
    JSON.stringify(locals.map((item) => item.ratio)));
  record('temporal-local 中严重度', locals.every((item) => item.severity === 'medium'),
    JSON.stringify(locals.map((item) => item.severity)));
  record('temporal-local 不误报整屏突变', !anomalies.some((item) => item.kind === 'sudden_change'),
    anomalies.map((item) => item.kind).join(','));
  record('temporal-local 默认帧数 8', temporal?.frames === 8, String(temporal?.frames));
  record('temporal-local 只进需复核', result.verdict === 'needs_review' && scene.verdict !== 'blocked');
  record('temporal-local 无高严重度', result.summary.temporalHighAnomalies === 0,
    String(result.summary.temporalHighAnomalies));
}

async function scenarioFfmpegMissing() {
  const run = await runScene('ffmpeg-missing', {
    project: 'p2d-noffmpeg',
    recordVideo: true,
    keyframes: 3,
    ffmpegPath: 'C:/__eyeguard_missing__/ffmpeg.exe',
  });
  if (!recordBasics('ffmpeg-missing', run, { exit: 1, verdict: 'needs_review' })) return;
  const { result, runDir, output } = run;
  const scene = sceneOf(run);
  record('ffmpeg-missing 录屏降级', scene.recording?.status === 'error', String(scene.recording?.status));
  record('ffmpeg-missing 原因可读', String(scene.recording?.reason).includes('record.ffmpeg_path'),
    String(scene.recording?.reason));
  record('ffmpeg-missing 无视频产物', scene.recording?.video === undefined
    && result.artifacts.videos === undefined);
  record('ffmpeg-missing 无关键帧', (scene.recording?.keyframes ?? []).length === 0
    && result.summary.keyframes === 0);
  record('ffmpeg-missing 不阻断', scene.verdict === 'needs_review' && result.verdict === 'needs_review');
  record('ffmpeg-missing 进度提示', output.includes('录屏不可用'), tail(output, 300));
  record('ffmpeg-missing 报告仍生成', await exists(path.join(runDir, 'report.html')));
  const md = await readFile(path.join(runDir, 'report.md'), 'utf8');
  record('ffmpeg-missing Markdown 说明', md.includes('录屏失败')
    && md.includes('record.ffmpeg_path'));
}

async function scenarioConfigErrors() {
  const base = demoConfigYaml({ project: 'p2d-invalid', recordVideo: false });
  const cases = [
    {
      name: 'keyframes-range',
      yaml: base.replace('  keyframes: 3', '  keyframes: -1'),
      expect: 'record.keyframes 必须是 0~12 之间的整数',
    },
    {
      name: 'frame-count-range',
      yaml: base.replace('  frame_count: 8', '  frame_count: 1'),
      expect: 'temporal.frame_count 必须是 2~10 之间的整数',
    },
    {
      name: 'interval-range',
      yaml: base.replace('  interval_ms: 150', '  interval_ms: 10'),
      expect: 'temporal.interval_ms 必须是 50~5000 之间的整数',
    },
    {
      name: 'threshold-range',
      yaml: base.replace('  change_threshold: 0.45', '  change_threshold: 2'),
      expect: 'temporal.change_threshold 必须是 0.01~1 的比例',
    },
    {
      name: 'frames-count-range',
      yaml: demoConfigYaml({
        project: 'p2d-invalid',
        frames: { count: 1, intervalMs: 250 },
      }),
      expect: 'scenes.actions[2].frames.count 必须是 2~10 之间的整数',
    },
    {
      name: 'frames-interval-range',
      yaml: demoConfigYaml({
        project: 'p2d-invalid',
        frames: { count: 4, intervalMs: 10 },
      }),
      expect: 'scenes.actions[2].frames.interval_ms 必须是 50~5000 之间的整数',
    },
  ];
  for (const item of cases) {
    const file = path.join(tempDir, `invalid-${item.name}.yaml`);
    await writeFile(file, item.yaml, 'utf8');
    const proc = runCli(['list', '--config', file], 60000);
    record(`配置拒绝 ${item.name}`, proc.status === 2 && String(proc.stderr).includes(item.expect),
      tail(proc.stderr, 200));
  }
}

async function scenarioExplorerVideo() {
  await control('happy');
  const config = await writeConfig('explore-video.yaml', explorerConfigYaml());
  const run = await runExplore('explore-video', config);
  if (!run) return;
  const { result, runDir, proc, output } = run;
  record('explore-video 退出码', proc.status === 0, `实际 ${proc.status}`);
  record('explore-video 总结论', result.verdict === 'pass', result.verdict);
  record('explore-video 探索完成', result.explore?.status === 'explored', String(result.explore?.status));
  const recording = result.explore?.recording;
  record('explore-video 录屏成功', recording?.status === 'recorded', String(recording?.status));
  record('explore-video 录屏路径', recording?.video === 'explore/video.webm', String(recording?.video));
  const videoFile = path.join(runDir, recording?.video ?? 'missing');
  record('explore-video WebM 落盘', await exists(videoFile)
    && (await fileSize(videoFile)) > 1000
    && await isWebm(videoFile), `${await fileSize(videoFile)} 字节`);
  const keyframes = recording?.keyframes ?? [];
  let keyframeOk = keyframes.length === 2;
  for (const item of keyframes) {
    if (!(await exists(path.join(runDir, item))) || (await fileSize(path.join(runDir, item))) === 0) keyframeOk = false;
  }
  record('explore-video 关键帧 2 张', keyframeOk, keyframes.join(','));
  record('explore-video 摘要关键帧', result.summary.keyframes === 2, String(result.summary.keyframes));
  record('explore-video 产物清单', Array.isArray(result.artifacts.videos)
    && result.artifacts.videos.length === 1
    && result.artifacts.videos[0] === 'explore/video.webm', JSON.stringify(result.artifacts.videos));
  record('explore-video 清理原始录像目录', !(await exists(path.join(runDir, 'videos'))));
  record('explore-video 录屏不降级', !result.explore.reasons.some((reason) => reason.includes('录屏')),
    result.explore.reasons.join('；'));
  record('explore-video 控制台摘要', output.includes('录屏：1 段'), tail(output, 300));
  const md = await readFile(path.join(runDir, 'report.md'), 'utf8');
  const html = await readFile(path.join(runDir, 'report.html'), 'utf8');
  record('explore-video Markdown 录屏', md.includes('探索录屏：`explore/video.webm`'));
  record('explore-video HTML 录屏', html.includes('探索录屏')
    && html.includes('explore/video.webm'));
}

async function scenarioExplorerBugVideo() {
  await control('dead');
  const config = await writeConfig(
    'explore-bug-video.yaml',
    explorerConfigYaml().replace('verify_repro: true', 'verify_repro: false'),
  );
  const run = await runExplore('explore-bug-video', config);
  if (!run) return;
  const { result, runDir, proc } = run;
  record('explore-bug-video 退出码', proc.status === 1, `实际 ${proc.status}`);
  const explore = result.explore;
  const bug = explore?.bugs?.[0];
  record('explore-bug-video 生成工单', Boolean(bug) && (explore?.bugs?.length ?? 0) >= 1,
    String(explore?.bugs?.length));
  record('explore-bug-video 工单带时间锚点', typeof bug?.videoTimeMs === 'number'
    && bug.videoTimeMs >= 0, String(bug?.videoTimeMs));
  record('explore-bug-video 工单带片段', typeof bug?.videoClip === 'string'
    && bug.videoClip.includes('explore/evidence/'), String(bug?.videoClip));
  const clipAbs = path.join(runDir, bug?.videoClip ?? 'missing');
  record('explore-bug-video 片段 WebM 落盘', await exists(clipAbs)
    && (await fileSize(clipAbs)) > 1000 && await isWebm(clipAbs), `${await fileSize(clipAbs)} 字节`);
  const evidence = explore?.videoEvidence;
  record('explore-bug-video 证据汇总', (evidence?.clips ?? []).length >= 1
    && evidence.clips.every((clip) => clip.bugIds.includes(bug?.id)), JSON.stringify(evidence?.clips ?? []));
  let clipsJson = null;
  try {
    clipsJson = JSON.parse(await readFile(path.join(runDir, evidence?.artifact ?? 'missing'), 'utf8'));
  } catch {
    clipsJson = null;
  }
  record('explore-bug-video 证据 JSON schema', clipsJson?.schema_version === 'eyguard.explore-evidence/1',
    String(clipsJson?.schema_version));
  record('explore-bug-video 证据 JSON 锚点', (clipsJson?.anchors ?? []).some((item) => item.bug_id === bug?.id),
    JSON.stringify(clipsJson?.anchors ?? []));
  const bugJson = JSON.parse(await readFile(path.join(runDir, bug?.artifact ?? 'missing'), 'utf8'));
  record('explore-bug-video 工单 JSON 带片段', bugJson.evidence?.video_clip === bug?.videoClip
    && bugJson.evidence?.video_time_ms === bug?.videoTimeMs,
  JSON.stringify(bugJson.evidence ?? null));
  record('explore-bug-video 产物登记', (result.artifacts?.videoClips ?? []).includes(bug?.videoClip)
    && (result.artifacts?.videoEvidenceJson ?? []).includes(evidence?.artifact),
  JSON.stringify({ clips: result.artifacts?.videoClips, json: result.artifacts?.videoEvidenceJson }));
  const md = await readFile(path.join(runDir, 'report.md'), 'utf8');
  const html = await readFile(path.join(runDir, 'report.html'), 'utf8');
  record('explore-bug-video Markdown 片段', md.includes('[片段]') && md.includes(bug?.videoClip ?? 'missing'));
  record('explore-bug-video HTML 片段', html.includes('视频片段') && html.includes(bug?.videoClip ?? 'missing'));
}

async function scenarioMcp() {
  const config = await writeConfig('mcp.yaml', demoConfigYaml({
    project: 'p2d-mcp',
    pagePath: '/temporal.html?flash_start=800&flash_ms=200&flash_repeat_ms=400',
    initialWait: 600,
    frames: { count: 5, intervalMs: 250 },
    postWait: 100,
    recordVideo: true,
    keyframes: 2,
    frameCount: 5,
    intervalMs: 250,
  }));
  const before = new Set(await listRunDirs());
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [cli, 'mcp', '--config', config],
    cwd: root,
    env: { ...process.env },
    stderr: 'pipe',
  });
  const client = new Client({ name: 'eyeguard-acceptance-p2d', version: '1.0.0' });
  try {
    await Promise.race([
      client.connect(transport),
      sleep(30000).then(() => { throw new Error('MCP 连接超时'); }),
    ]);
    const tools = await client.listTools();
    const names = tools.tools.map((tool) => tool.name).sort();
    record('MCP 工具清单', names.join(',') === EXPECTED_MCP_TOOLS.join(','),
      names.join(','));

    const runCheck = async () => {
      const response = await client.callTool(
        { name: 'run_check', arguments: { scene: 'home' } },
        undefined,
        { timeout: 600000 },
      );
      return JSON.parse(response.content?.[0]?.text ?? '{}');
    };
    let payload = await runCheck();
    if (payload.verdict === 'blocked'
      && (payload.reasons ?? []).some((reason) => String(reason).includes('ERR_ABORTED'))) {
      console.log('MCP run_check 首次导航被浏览器中止（ERR_ABORTED），重试一次');
      payload = await runCheck();
    }
    record('MCP run_check 结论', payload.verdict === 'needs_review', String(payload.verdict));
    record('MCP 录屏摘要', payload.recording?.scenes_recorded === 1
      && payload.recording?.keyframes === 2
      && payload.recording?.errors === 0, JSON.stringify(payload.recording));
    const sceneVideo = payload.recording?.scene_videos?.[0];
    record('MCP 录屏路径', typeof sceneVideo?.video === 'string'
      && path.isAbsolute(sceneVideo.video)
      && await exists(sceneVideo.video), String(sceneVideo?.video));
    record('MCP 帧间摘要', payload.temporal?.scenes_checked === 1
      && payload.temporal?.anomalies >= 1
      && payload.temporal?.high_anomalies >= 1, JSON.stringify({
      checked: payload.temporal?.scenes_checked,
      anomalies: payload.temporal?.anomalies,
      high: payload.temporal?.high_anomalies,
    }));
    record('MCP 帧间明细', payload.temporal?.details?.[0]?.status === 'checked'
      && payload.temporal.details[0].frames === 5
      && payload.temporal.details[0].anomalies.some((item) => item.kind === 'flash_white'));
    const temporalArtifact = payload.temporal?.details?.[0]?.artifact;
    record('MCP 帧间产物路径', typeof temporalArtifact === 'string'
      && path.isAbsolute(temporalArtifact)
      && await exists(temporalArtifact), String(temporalArtifact));
    record('MCP 视频产物路径', Array.isArray(payload.artifacts?.videos)
      && payload.artifacts.videos.length === 1
      && await exists(payload.artifacts.videos[0]), JSON.stringify(payload.artifacts?.videos));

    const reportResponse = await client.callTool({
      name: 'get_report',
      arguments: { run_id: payload.run_id },
    });
    const reportPayload = JSON.parse(reportResponse.content?.[0]?.text ?? '{}');
    record('MCP get_report 含帧间', reportPayload.temporal?.anomalies === payload.temporal?.anomalies
      && reportPayload.recording?.scenes_recorded === 1, JSON.stringify(reportPayload.temporal));

    const projects = await client.callTool({ name: 'list_projects', arguments: {} });
    const project = JSON.parse(projects.content?.[0]?.text ?? '{}').projects?.[0] ?? {};
    record('MCP list_projects 含录屏配置', project.record_video === true
      && project.record_keyframes === 2, JSON.stringify({
      record_video: project.record_video,
      record_keyframes: project.record_keyframes,
    }));
    record('MCP list_projects 含帧间配置', project.temporal?.frame_count === 5
      && project.temporal?.interval_ms === 250
      && project.temporal?.change_threshold === 0.45, JSON.stringify(project.temporal));

    const after = await listRunDirs();
    record('MCP run_check 产生运行', after.filter((name) => !before.has(name)).length === 1);
  } finally {
    await client.close().catch(() => undefined);
    await sleep(800);
  }
}

async function scenarioCleanup() {
  record('演示站点已停止', (await isPortOpen(sitePort)) === false);
  record('探索站点已停止', (await isPortOpen(explorerPort)) === false);
  record('mock 决策服务已停止', (await isPortOpen(mockPort)) === false);
  record('视觉 mock 端口未残留', (await isPortOpen(visionMockPort)) === false);
  record('原始录像目录全部清理', (await rawVideoDirs()).length === 0, (await rawVideoDirs()).join(','));
}

async function main() {
  await rm(tempDir, { recursive: true, force: true });
  await mkdir(tempDir, { recursive: true });
  for (const port of [sitePort, explorerPort, mockPort]) {
    if (await isPortOpen(port)) {
      throw new Error(`端口 ${port} 已被占用；请先停止相关服务再跑验收`);
    }
  }
  await startMock();

  try {
    await scenarioDefaultOff();
    await scenarioSceneVideo();
    await scenarioTemporalFlash();
    await scenarioTemporalStatic();
    await scenarioTemporalDefaults();
    await scenarioTemporalDim();
    await scenarioTemporalLocal();
    await scenarioFfmpegMissing();
    await scenarioConfigErrors();
    await scenarioExplorerVideo();
    await scenarioExplorerBugVideo();
    await scenarioMcp();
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
