import { spawn, spawnSync } from 'node:child_process';
import { access, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveFfmpeg } from '../dist/record/ffmpeg.js';

const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const cli = path.join(root, 'dist', 'cli', 'index.js');
const mockServer = path.join(root, 'scripts', 'mock-vision-server.mjs');
const tempDir = path.join(root, '.tmp', 'acceptance-video-evidence');
const sitePort = 5223;
const mockPort = 5199;
const mockBase = `http://127.0.0.1:${mockPort}`;
let ffmpegPath = 'ffmpeg';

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

async function isPng(target) {
  try {
    const buffer = await readFile(target);
    return buffer.length > 8
      && buffer[0] === 0x89 && buffer[1] === 0x50
      && buffer[2] === 0x4e && buffer[3] === 0x47;
  } catch {
    return false;
  }
}

async function isWebm(target) {
  try {
    const buffer = await readFile(target);
    return buffer.length > 4
      && buffer[0] === 0x1a && buffer[1] === 0x45
      && buffer[2] === 0xdf && buffer[3] === 0xa3;
  } catch {
    return false;
  }
}

function probeVideoDuration(target) {
  const proc = spawnSync(ffmpegPath, ['-hide_banner', '-i', target], {
    encoding: 'utf8',
    timeout: 30000,
    windowsHide: true,
  });
  const text = `${proc.stderr ?? ''}\n${proc.stdout ?? ''}`;
  const match = text.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/);
  if (!match) return null;
  return Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]);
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

async function waitForMock() {
  for (let index = 0; index < 60; index += 1) {
    try {
      const response = await fetch(`${mockBase}/health`);
      if (response.ok) return;
    } catch {
      // 继续等待
    }
    await sleep(200);
  }
  throw new Error('mock 视觉服务未就绪');
}

async function startMock() {
  mockProcess = spawn(process.execPath, [mockServer], {
    cwd: root,
    env: { ...process.env, MOCK_VISION_PORT: String(mockPort) },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  mockProcess.stdout.on('data', (chunk) => process.stdout.write(`[mock] ${chunk}`));
  mockProcess.stderr.on('data', (chunk) => process.stderr.write(`[mock] ${chunk}`));
  await waitForMock();
}

async function stopMock() {
  if (!mockProcess) return;
  mockProcess.kill();
  mockProcess = null;
  await sleep(500);
}

async function control(a, b) {
  const response = await fetch(`${mockBase}/control`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ a, b }),
  });
  if (!response.ok) throw new Error(`mock control 失败：${response.status}`);
}

async function lastRequest() {
  const response = await fetch(`${mockBase}/last`);
  const body = await response.json();
  return body.last;
}

function sceneYaml(name, targetUrl, withTimeline) {
  const actions = [
    `      - goto: ${targetUrl}`,
    '      - wait_ms: 500',
  ];
  // CI 上 record.video 与 screencast 抢 CPU：实测 1280×720 录屏时出帧会成簇并夹 300ms 级停顿，
  // 若停顿接近闪烁周期（3Hz≈333ms）会整段跨过信号造成混叠，检测器只能归为抖动候选再被运动过滤
  // 吞掉（2026-12-05 CI：anomalies=0 frames=120 fps=30.5）。本套件验证“异常→片段映射”，
  // 不承担检测灵敏度（校准/录制套件负责 ≥3Hz）；锚点定为 1.2Hz：CI screencast 实测可低至
  // 14.5fps 且出帧带长停顿，1.2Hz 在 500ms 停顿重采样下仍可判周期（2026-12-05 仿真
  // uniform/stall9/burst16/stall15 四形态 × 20 种子全部检出），门限同步降到 1Hz。
  if (withTimeline) actions.push('      - timeline: { duration_ms: 4000 }');
  actions.push('      - screenshot: final');
  return `  - name: ${name}
    actions:
${actions.join('\n')}
    checks:
      - type: deterministic
        expr: "document.title.includes('网页')"
        description: "通用网页已渲染"
      - type: deterministic
        text: "无控制台 error"
      - type: vision
        text: "主按钮完整可见，没有重叠或缺块"
`;
}

function configYaml(project, scenes) {
  return `project: ${project}
type: web
base_url: http://127.0.0.1:${sitePort}
start_command: node ../../examples/screencast-site/server.mjs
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
  video: true
  keyframes: 2
temporal:
  vlm_advisory: true
  timeline:
    mode: screencast
    duration_ms: 2500
    block_cols: 10
    block_rows: 6
    channels: luma_chroma
    flicker_min_hz: 1
    flicker_max_hz: 50
    flicker_min_amplitude: 4
    flicker_min_cycles: 2
    jitter_std: 4
gate:
  allow_unknown: false
  require_all_checks_compiled: true
  coverage: {}
vision:
  enabled: true
  only_on_diff: false
  require_agreement: true
  cache:
    enabled: false
    dir: .eyeguard/cache/vision
  providers:
    - name: provider-a
      kind: openai-compatible
      model: mock-a
      base_url: ${mockBase}/a
      timeout_ms: 10000
      max_tokens: 800
      temperature: 0
      pricing:
        input_per_million: 1
        output_per_million: 2
    - name: provider-b
      kind: openai-compatible
      model: mock-b
      base_url: ${mockBase}/b
      timeout_ms: 10000
      max_tokens: 800
      temperature: 0
      pricing:
        input_per_million: 1
        output_per_million: 2
critic:
  enabled: false
scenes:
${scenes}`;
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

async function runProject(label, scenes, timeout = 300000) {
  const config = path.join(tempDir, `${label}.yaml`);
  await writeFile(config, configYaml('acceptance-video-evidence', scenes), 'utf8');
  const before = new Set(await listRunDirs());
  const proc = runCli(['run', 'acceptance-video-evidence', '--config', config], timeout);
  const after = await listRunDirs();
  const created = after.filter((name) => !before.has(name));
  if (created.length !== 1) {
    record(`${label} 运行目录`, false, `新增 ${created.length} 个目录；stderr=${tail(proc.stderr)}`);
    return null;
  }
  const loaded = await loadRun(created[0]);
  return { ...loaded, config, proc, output: `${proc.stdout ?? ''}\n${proc.stderr ?? ''}` };
}

function sceneByName(result, name) {
  return (result.scenes ?? []).find((scene) => scene.name === name);
}

async function scenarioQuiet() {
  await control('pass', 'pass');
  const run = await runProject(
    'quiet',
    sceneYaml('quiet', '/', false),
    240000,
  );
  if (!run) return;
  const { result, runDir, proc } = run;
  const scene = sceneByName(result, 'quiet');
  record('安静场景退出码 0', proc.status === 0, `实际 ${proc.status}；${tail(proc.stderr, 300)}`);
  record('安静场景通过', scene?.verdict === 'pass', String(scene?.verdict));
  record('安静场景录屏成功', scene?.recording?.status === 'recorded',
    String(scene?.recording?.status));
  record('安静场景无视频证据', scene?.videoEvidence === undefined,
    JSON.stringify(scene?.videoEvidence ?? null));
  record('安静场景时序模型观察跳过', scene?.temporalVlmAdvisory?.status === 'skipped'
    && String(scene?.temporalVlmAdvisory?.reason ?? '').includes('未生成视频证据拼图'),
  JSON.stringify(scene?.temporalVlmAdvisory ?? null));
  record('安静场景无补丁产物索引', result.artifacts?.videoClips === undefined,
    JSON.stringify(result.artifacts?.videoClips ?? null));
  const last = await lastRequest();
  record('安静场景视觉只发 1 张图', last?.images === 1, String(last?.images));
  record('安静场景提示词不含拼图', typeof last?.prompt === 'string'
    && !last.prompt.includes('多帧拼图') && !last.prompt.includes('图像证据'), tail(last?.prompt, 200));
  const videoAbs = path.join(runDir, scene?.recording?.video ?? 'missing');
  record('安静场景录屏产物存在', await isWebm(videoAbs), scene?.recording?.video ?? 'missing');
}

async function scenarioFlicker() {
  await control('pass', 'pass');
  // 1.2Hz 锚点：CI screencast 实测可低至 14.5fps 且出帧带长停顿，
  // 2Hz 在停顿重采样下周期占比会跌破门限并退化为 jitter 候选；1.2Hz 半周期 > 500ms 停顿仍可判周期
  const run = await runProject(
    'flicker',
    sceneYaml('flicker', '/?bug=flicker&hz=1.2', true),
    300000,
  );
  if (!run) return;
  const { result, runDir, proc, output } = run;
  const scene = sceneByName(result, 'flicker');
  const timeline = scene?.visualTimeline;
  const anomalies = timeline?.anomalies ?? [];
  record('闪烁场景退出码 1', proc.status === 1, `实际 ${proc.status}；${tail(proc.stderr, 300)}`);
  record('闪烁场景需复核', scene?.verdict === 'needs_review', String(scene?.verdict));
  record('闪烁场景抓到时序异常', anomalies.length >= 1,
    `anomalies=${anomalies.length} frames=${timeline?.frames} fps=${timeline?.fps} suppressed=${timeline?.suppressed ?? 0}`);
  record('闪烁场景录屏成功', scene?.recording?.status === 'recorded',
    String(scene?.recording?.status));

  const evidence = scene?.videoEvidence;
  record('视频证据已生成', Array.isArray(evidence?.clips) && evidence.clips.length >= 1,
    `clips=${evidence?.clips?.length ?? 0} warning=${evidence?.warning ?? ''}`);
  if (!evidence || evidence.clips.length === 0) {
    return;
  }
  const clip = evidence.clips[0];
  const clipAbs = path.join(runDir, clip.video);
  record('片段路径为场景相对路径', clip.video === `scenes/flicker/evidence/${clip.id}.webm`,
    clip.video);
  record('片段产物存在且为 WebM', await isWebm(clipAbs), clip.video);
  record('片段来源为时序段', clip.source === 'timeline', String(clip.source));
  record('片段帧号与帧率有效', clip.frameIndex >= 1 && clip.fps > 0,
    `frame=${clip.frameIndex} fps=${clip.fps}`);
  record('片段时长不超过 ±2s 窗口', clip.durationMs > 1000 && clip.durationMs <= 4000,
    String(clip.durationMs));
  record('片段起点不早于视频开头', clip.startMs >= 0, String(clip.startMs));
  const anchor = clip.anomalies[0];
  record('异常时间落在片段窗口内', anchor !== undefined
    && anchor.atMs >= clip.startMs
    && anchor.atMs <= clip.startMs + clip.durationMs,
  JSON.stringify(clip.anomalies));
  record('异常种类与检测器一致', clip.anomalies.every((item) => item.kind === 'flicker'),
    JSON.stringify(clip.anomalies.map((item) => item.kind)));

  const clipDuration = probeVideoDuration(clipAbs);
  record('片段 ffprobe 时长与声明一致', clipDuration !== null
    && Math.abs(clipDuration * 1000 - clip.durationMs) <= 1500,
  `probe=${clipDuration}s declared=${(clip.durationMs / 1000).toFixed(3)}s`);

  const timelinePath = path.join(runDir, timeline?.artifact ?? 'missing');
  const timelineArtifact = JSON.parse(await readFile(timelinePath, 'utf8'));
  const run0 = timelineArtifact.runs?.[0];
  record('时序产物记录起始偏移', typeof run0?.startOffsetMs === 'number' && run0.startOffsetMs > 0,
    String(run0?.startOffsetMs));
  record('时序产物偏移计算出的时间落在片段内', typeof run0?.startOffsetMs === 'number'
    && run0.startOffsetMs + ((clip.frameIndex - 1) / clip.fps) * 1000 >= clip.startMs
    && run0.startOffsetMs + ((clip.frameIndex - 1) / clip.fps) * 1000 <= clip.startMs + clip.durationMs,
  `offset=${run0?.startOffsetMs} fps=${clip.fps}`);

  record('拼图产物路径正确', evidence.contactSheet === 'scenes/flicker/evidence/contact-sheet.png',
    String(evidence.contactSheet));
  record('拼图产物存在且为 PNG', await isPng(path.join(runDir, evidence.contactSheet ?? 'missing')),
    String(evidence.contactSheet));
  record('拼图帧数 1~6', evidence.sheetFrames.length >= 1 && evidence.sheetFrames.length <= 6,
    String(evidence.sheetFrames.length));
  record('拼图帧号连续且可回溯时序段', evidence.sheetFrames.every((frame, index) => (
    frame.tile === index + 1 && frame.source === 'timeline' && frame.timelineRun >= 1
    && frame.frameIndex >= 1 && frame.atMs >= 0
  )), JSON.stringify(evidence.sheetFrames));

  const clipsPath = path.join(runDir, evidence.artifact ?? 'missing');
  const clipsArtifact = JSON.parse(await readFile(clipsPath, 'utf8'));
  record('clips 产物 schema', clipsArtifact.schema_version === 'eyguard.video-evidence/1',
    String(clipsArtifact.schema_version));
  record('clips 产物指向原录屏', clipsArtifact.source === 'scenes/flicker/video.webm',
    String(clipsArtifact.source));
  record('clips 产物片段数量一致', clipsArtifact.clips?.length === evidence.clips.length,
    `${clipsArtifact.clips?.length} vs ${evidence.clips.length}`);
  record('clips 产物拼图帧一致', clipsArtifact.sheet_frames?.length === evidence.sheetFrames.length,
    `${clipsArtifact.sheet_frames?.length} vs ${evidence.sheetFrames.length}`);

  record('视觉交叉验证已评估', scene?.vision?.status === 'evaluated', String(scene?.vision?.status));
  record('双模型均返回', (scene?.vision?.outputs ?? []).length === 2,
    String((scene?.vision?.outputs ?? []).length));
  record('双模型一致通过', (scene?.vision?.votes ?? []).length > 0
    && scene.vision.votes.every((vote) => vote.verdict === 'pass'),
  JSON.stringify((scene?.vision?.votes ?? []).map((vote) => vote.verdict)));
  const last = await lastRequest();
  record('拼图场景视觉收到 2 张图', last?.images === 2, String(last?.images));
  record('提示词含图像证据说明', typeof last?.prompt === 'string'
    && last.prompt.includes('图像证据：共 2 张')
    && last.prompt.includes('第 1 张为当前最终截图')
    && last.prompt.includes('异常时刻多帧拼图'), tail(last?.prompt, 300));
  record('提示词含拼图帧号映射', typeof last?.prompt === 'string'
    && /第 1 格=时序段 \d+ 第 \d+ 帧/.test(last.prompt), tail(last?.prompt, 300));

  const advisory = scene?.temporalVlmAdvisory;
  record('时序模型观察已评估', advisory?.status === 'evaluated', JSON.stringify(advisory ?? null));
  record('时序观察双模型均返回', (advisory?.providers ?? []).filter((item) => item.status === 'ok').length === 2,
    JSON.stringify(advisory?.providers ?? null));
  record('时序观察带摘要与问题', (advisory?.providers ?? []).every((item) => item.status === 'ok'
    && typeof item.summary === 'string' && item.summary.length > 0
    && Array.isArray(item.issues) && item.issues.length > 0),
  JSON.stringify(advisory?.providers ?? null));
  record('时序观察不改判定与投票', scene?.verdict === 'needs_review'
    && (scene?.vision?.votes ?? []).length > 0
    && scene.vision.votes.every((vote) => vote.verdict === 'pass'),
  `verdict=${scene?.verdict} votes=${JSON.stringify((scene?.vision?.votes ?? []).map((vote) => vote.verdict))}`);
  const advisoryArtifact = JSON.parse(await readFile(
    path.join(runDir, advisory?.artifact ?? 'missing'),
    'utf8',
  ));
  record('时序观察产物 schema', advisoryArtifact.schema_version === 'eyguard.temporal-vlm-advisory/1',
    String(advisoryArtifact.schema_version));
  record('时序观察产物声明不改判定', typeof advisoryArtifact.note === 'string'
    && advisoryArtifact.note.includes('不参与通过/失败判定')
    && advisoryArtifact.providers?.length === 2,
  JSON.stringify({ note: advisoryArtifact.note, providers: advisoryArtifact.providers?.length }));

  record('产物索引含片段', (result.artifacts?.videoClips ?? []).includes(clip.video),
    JSON.stringify(result.artifacts?.videoClips ?? null));
  record('产物索引含拼图', (result.artifacts?.videoContactSheets ?? []).includes(evidence.contactSheet ?? ''),
    JSON.stringify(result.artifacts?.videoContactSheets ?? null));
  record('产物索引含证据 JSON', (result.artifacts?.videoEvidenceJson ?? []).includes(evidence.artifact ?? ''),
    JSON.stringify(result.artifacts?.videoEvidenceJson ?? null));

  const md = await readFile(path.join(runDir, 'report.md'), 'utf8');
  const html = await readFile(path.join(runDir, 'report.html'), 'utf8');
  record('Markdown 含视频证据小节', md.includes('视频证据：') && md.includes('多帧拼图'), '');
  record('Markdown 含片段路径与帧号映射', md.includes(clip.video)
    && md.includes(`时序段 ${clip.timelineRun} 第 ${clip.frameIndex} 帧`), '');
  record('HTML 含片段与拼图', html.includes(clip.video)
    && html.includes('contact-sheet.png')
    && html.includes('video-evidence-sheet'), '');
  record('Markdown 含时序模型观察声明', md.includes('时序模型观察')
    && md.includes('不参与通过/失败判定')
    && md.includes('横幅区域存在周期性明暗变化'), tail(md.split('\n').filter((line) => line.includes('时序模型观察')).join('\n'), 300));
  record('HTML 含时序模型观察', html.includes('temporal-vlm-advisory')
    && html.includes('横幅区域存在周期性明暗变化'), '');
  record('控制台摘要未把时序异常算作通过', output.includes('视觉时序：异常'),
    tail(output, 300));
}

async function scenarioCleanup() {
  record('演示站点已停止', (await isPortOpen(sitePort)) === false);
}

async function main() {
  await rm(tempDir, { recursive: true, force: true });
  await mkdir(tempDir, { recursive: true });
  const resolution = await resolveFfmpeg();
  if (!resolution.path) {
    throw new Error(`找不到 ffmpeg，无法验证片段时长：${resolution.reason ?? '未知原因'}`);
  }
  ffmpegPath = resolution.path;
  console.log(`使用 ffmpeg：${ffmpegPath}（${resolution.source}）`);
  if (await isPortOpen(sitePort)) {
    throw new Error(`端口 ${sitePort} 已被占用；请先停止相关服务再跑验收`);
  }
  if (await isPortOpen(mockPort)) {
    throw new Error(`端口 ${mockPort} 已被占用；请先停止 mock 视觉服务再跑验收`);
  }

  try {
    await startMock();
    await scenarioQuiet();
    await scenarioFlicker();
  } finally {
    await stopMock();
  }
  await sleep(500);
  await scenarioCleanup();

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
