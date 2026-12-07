import { spawnSync } from 'node:child_process';
import { access, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const cli = path.join(root, 'dist', 'cli', 'index.js');
const tempDir = path.join(root, '.tmp', 'acceptance-game-visual');
const sitePort = 5222;

const checks = [];
let failed = 0;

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

function baseConfigYaml(project) {
  return `project: ${project}
type: game3d
base_url: http://127.0.0.1:${sitePort}
start_command: node ../../examples/game-visual-site/server.mjs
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
temporal:
  timeline:
    mode: raf
    fps: 60
    duration_ms: 2000
    block_cols: 10
    block_rows: 6
    selector: canvas
    channels: luma_chroma
    flicker_min_hz: 3
    flicker_max_hz: 50
    flicker_min_amplitude: 4
    flicker_min_cycles: 2
    jitter_std: 4
engine:
  kind: custom
  probe_timeout_ms: 2000
game:
  dimension: 3d
  probe_checks: []
gate:
  allow_unknown: false
  require_all_checks_compiled: true
  coverage: {}
vision:
  enabled: false
  providers: []
critic:
  enabled: false
scenes:
  - name: normal
    actions:
      - goto: /
      - wait_ms: 500
      - timeline: { duration_ms: 2000 }
      - screenshot: final
    checks:
      - type: deterministic
        expr: "document.title.includes('视觉')"
        description: "视觉演示页已渲染"
      - type: deterministic
        text: "无控制台 error"
      - type: deterministic
        text: "无资源 404"
  - name: flicker-8hz
    actions:
      - goto: /?bug=flicker
      - wait_ms: 500
      - timeline: { duration_ms: 2000 }
      - screenshot: final
    checks:
      - type: deterministic
        expr: "document.title.includes('视觉')"
        description: "视觉演示页已渲染"
      - type: deterministic
        text: "无控制台 error"
      - type: deterministic
        text: "无资源 404"
  - name: shadow-single-frame
    actions:
      - goto: /?bug=shadow
      - wait_ms: 500
      - timeline: { duration_ms: 2500 }
      - screenshot: final
    checks:
      - type: deterministic
        expr: "document.title.includes('视觉')"
        description: "视觉演示页已渲染"
      - type: deterministic
        text: "无控制台 error"
      - type: deterministic
        text: "无资源 404"
  - name: flicker-step-120
    actions:
      - goto: /?bug=flicker
      - wait_ms: 500
      - timeline: { duration_ms: 2000, fps: 120, mode: step }
      - screenshot: final
    checks:
      - type: deterministic
        expr: "document.title.includes('视觉')"
        description: "视觉演示页已渲染"
      - type: deterministic
        text: "无控制台 error"
      - type: deterministic
        text: "无资源 404"
  - name: flicker-step-240-12hz
    actions:
      - goto: /?bug=flicker&hz=12
      - wait_ms: 500
      - timeline: { duration_ms: 2000, fps: 240, mode: step }
      - screenshot: final
    checks:
      - type: deterministic
        expr: "document.title.includes('视觉')"
        description: "视觉演示页已渲染"
      - type: deterministic
        text: "无控制台 error"
      - type: deterministic
        text: "无资源 404"
  - name: normal-step-240
    actions:
      - goto: /
      - wait_ms: 500
      - timeline: { duration_ms: 2000, fps: 240, mode: step }
      - screenshot: final
    checks:
      - type: deterministic
        expr: "document.title.includes('视觉')"
        description: "视觉演示页已渲染"
      - type: deterministic
        text: "无控制台 error"
      - type: deterministic
        text: "无资源 404"
  - name: no-timeline
    actions:
      - goto: /
      - wait_ms: 300
      - screenshot: final
    checks:
      - type: deterministic
        expr: "document.title.includes('视觉')"
        description: "视觉演示页已渲染"
      - type: deterministic
        text: "无控制台 error"
      - type: deterministic
        text: "无资源 404"
  - name: drift-local
    actions:
      - goto: /?bug=drift_local
      - wait_ms: 500
      - timeline: { duration_ms: 2500 }
      - screenshot: final
    checks:
      - type: deterministic
        expr: "document.title.includes('视觉')"
        description: "视觉演示页已渲染"
      - type: deterministic
        text: "无控制台 error"
      - type: deterministic
        text: "无资源 404"
  - name: color-flicker
    actions:
      - goto: /?bug=chroma
      - wait_ms: 500
      - timeline: { duration_ms: 2000 }
      - screenshot: final
    checks:
      - type: deterministic
        expr: "document.title.includes('视觉')"
        description: "视觉演示页已渲染"
      - type: deterministic
        text: "无控制台 error"
      - type: deterministic
        text: "无资源 404"
`;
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

async function runProject(label, project, yaml) {
  const config = path.join(tempDir, `${label}.yaml`);
  await writeFile(config, yaml, 'utf8');
  const before = new Set(await listRunDirs());
  const proc = runCli(['run', project, '--config', config], 300000);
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

async function scenarioFullRun() {
  const run = await runProject('game-visual', 'acceptance-game-visual', baseConfigYaml('acceptance-game-visual'));
  if (!run) return;
  const { result, runDir, proc, output } = run;

  record('运行退出码', proc.status === 1, `实际 ${proc.status}；${tail(proc.stderr, 200)}`);
  record('总结论需复核', result.verdict === 'needs_review', String(result.verdict));
  record('场景数 9', (result.scenes ?? []).length === 9, String((result.scenes ?? []).length));

  const normal = sceneByName(result, 'normal');
  record('normal 通过', normal?.verdict === 'pass', String(normal?.verdict));
  record('normal 时序状态', normal?.visualTimeline?.status === 'checked', String(normal?.visualTimeline?.status));
  record('normal 采样帧数', (normal?.visualTimeline?.frames ?? 0) >= 90, String(normal?.visualTimeline?.frames));
  record('normal 采样覆盖声明可见', normal?.visualTimeline?.coverage?.complete === false
    && (normal?.visualTimeline?.coverage?.partialRuns ?? 0) === 1
    && (normal?.visualTimeline?.coverage?.coveredMaxHz ?? 0) > 0
    && String(normal?.visualTimeline?.summary ?? '').includes('声明上限'),
  JSON.stringify(normal?.visualTimeline?.coverage ?? null));
  record('normal 模式与网格', normal?.visualTimeline?.mode === 'raf'
    && normal?.visualTimeline?.fps === 60
    && normal?.visualTimeline?.blocks?.cols === 10
    && normal?.visualTimeline?.blocks?.rows === 6, JSON.stringify({
    mode: normal?.visualTimeline?.mode,
    fps: normal?.visualTimeline?.fps,
    blocks: normal?.visualTimeline?.blocks,
  }));
  const normalAnomalies = normal?.visualTimeline?.anomalies ?? [];
  record('normal 无闪烁/抖动', normalAnomalies.filter((item) => item.kind !== 'stutter').length === 0,
    JSON.stringify(normalAnomalies.map((item) => item.kind)));
  record('normal 结论不涉时序', !(normal?.reasons ?? []).some((reason) => reason.includes('视觉时序')),
    tail((normal?.reasons ?? []).join('；'), 200));

  const flicker = sceneByName(result, 'flicker-8hz');
  const flickerTimeline = flicker?.visualTimeline;
  const flickerAnomalies = (flickerTimeline?.anomalies ?? []).filter((item) => item.kind === 'flicker');
  record('flicker 场景需复核', flicker?.verdict === 'needs_review', String(flicker?.verdict));
  record('flicker 抓到周期性闪烁', flickerAnomalies.length >= 1, String(flickerAnomalies.length));
  record('flicker 频率约 8Hz', flickerAnomalies.length > 0
    && flickerAnomalies.every((item) => (item.frequencyHz ?? 0) >= 7 && (item.frequencyHz ?? 0) <= 9),
  JSON.stringify(flickerAnomalies.map((item) => item.frequencyHz)));
  record('flicker 高严重度', flickerAnomalies.some((item) => item.severity === 'high'),
    JSON.stringify(flickerAnomalies.map((item) => item.severity)));
  record('flicker 区域在顶部', flickerAnomalies.length > 0
    && flickerAnomalies.every((item) => (item.region?.row ?? 9) <= 1),
  JSON.stringify(flickerAnomalies.map((item) => item.region)));
  record('flicker 幅度超过阈值', flickerAnomalies.length > 0
    && flickerAnomalies.every((item) => (item.amplitude ?? 0) >= 8),
  JSON.stringify(flickerAnomalies.map((item) => item.amplitude)));
  record('flicker 结论原因', (flicker?.reasons ?? []).some((reason) => reason.includes('视觉时序异常')),
    tail((flicker?.reasons ?? []).join('；'), 200));

  const shadow = sceneByName(result, 'shadow-single-frame');
  const shadowAnomalies = (shadow?.visualTimeline?.anomalies ?? []).filter((item) => item.kind === 'jitter');
  record('shadow 场景需复核', shadow?.verdict === 'needs_review', String(shadow?.verdict));
  record('shadow 抓到单帧阴影', shadowAnomalies.length >= 1, String(shadowAnomalies.length));
  record('shadow 命中区域 (7,3)', shadowAnomalies.some((item) => item.region?.col === 7 && item.region?.row === 3),
    JSON.stringify(shadowAnomalies.map((item) => item.region)));
  record('shadow 高严重度', shadowAnomalies.some((item) => item.severity === 'high'),
    JSON.stringify(shadowAnomalies.map((item) => item.severity)));
  record('shadow 判定为非周期抖动', shadowAnomalies.some((item) => item.description.includes('非周期性')),
    tail(shadowAnomalies.map((item) => item.description).join('；'), 200));
  record('shadow 幅度足够大', shadowAnomalies.some((item) => (item.amplitude ?? 0) >= 10),
    JSON.stringify(shadowAnomalies.map((item) => item.amplitude)));

  const step = sceneByName(result, 'flicker-step-120');
  const stepTimeline = step?.visualTimeline;
  const stepAnomalies = (stepTimeline?.anomalies ?? []).filter((item) => item.kind === 'flicker');
  record('step 场景需复核', step?.verdict === 'needs_review', String(step?.verdict));
  record('step 模式与帧率', stepTimeline?.mode === 'step' && stepTimeline?.fps === 120,
    `${stepTimeline?.mode}/${stepTimeline?.fps}`);
  record('step 采样帧数', (stepTimeline?.frames ?? 0) >= 220, String(stepTimeline?.frames));
  record('step 抓到周期性闪烁', stepAnomalies.length >= 1, String(stepAnomalies.length));
  record('step 频率约 8Hz', stepAnomalies.length > 0
    && stepAnomalies.every((item) => (item.frequencyHz ?? 0) >= 7 && (item.frequencyHz ?? 0) <= 9),
  JSON.stringify(stepAnomalies.map((item) => item.frequencyHz)));

  // OPT-P3-3 / OPT-L4-6：step 虚拟时间 240fps 的 12Hz 高频锚点，与 screencast 低频锚点分开断言
  const high = sceneByName(result, 'flicker-step-240-12hz');
  const highTimeline = high?.visualTimeline;
  const highAnomalies = (highTimeline?.anomalies ?? []).filter((item) => item.kind === 'flicker');
  record('高频 step 场景需复核', high?.verdict === 'needs_review', String(high?.verdict));
  record('高频 step 模式与帧率', highTimeline?.mode === 'step' && highTimeline?.fps === 240,
    `${highTimeline?.mode}/${highTimeline?.fps}`);
  record('高频 step 采样帧数', (highTimeline?.frames ?? 0) >= 470, String(highTimeline?.frames));
  record('高频 step 采样完整覆盖 12Hz', highTimeline?.coverage?.complete === true
    && (highTimeline?.coverage?.insufficientRuns ?? 0) === 0,
  JSON.stringify(highTimeline?.coverage ?? null));
  record('高频 step 抓到 12Hz 闪烁', highAnomalies.length >= 1, String(highAnomalies.length));
  record('高频 step 频率约 12Hz', highAnomalies.length > 0
    && highAnomalies.every((item) => (item.frequencyHz ?? 0) >= 11 && (item.frequencyHz ?? 0) <= 13),
  JSON.stringify(highAnomalies.map((item) => item.frequencyHz)));
  record('高频 step 区域在顶部', highAnomalies.length > 0
    && highAnomalies.every((item) => (item.region?.row ?? 9) <= 1),
  JSON.stringify(highAnomalies.map((item) => item.region)));

  // 同一高频通道的正常页：零误报，避免「为了检出高频而放宽门限」的静默回归
  const normalStep = sceneByName(result, 'normal-step-240');
  const normalStepTimeline = normalStep?.visualTimeline;
  const normalStepAnomalies = normalStepTimeline?.anomalies ?? [];
  record('高频 step 正常页通过', normalStep?.verdict === 'pass', String(normalStep?.verdict));
  record('高频 step 正常页无异常', normalStepAnomalies.length === 0,
    JSON.stringify(normalStepAnomalies.map((item) => item.kind)));
  record('高频 step 正常页采样完整', normalStepTimeline?.coverage?.complete === true
    && (normalStepTimeline?.coverage?.insufficientRuns ?? 0) === 0,
  JSON.stringify(normalStepTimeline?.coverage ?? null));

  const drift = sceneByName(result, 'drift-local');
  const driftTimeline = drift?.visualTimeline;
  const driftAnomalies = (driftTimeline?.anomalies ?? []).filter((item) => item.kind === 'drift');
  record('drift 场景需复核', drift?.verdict === 'needs_review', String(drift?.verdict));
  record('drift 抓到缓慢漂移', driftAnomalies.length >= 1, String(driftAnomalies.length));
  record('drift 命中台灯区域 (6,3)', driftAnomalies.some((item) => item.region?.col === 6 && item.region?.row === 3),
    JSON.stringify(driftAnomalies.map((item) => item.region)));
  record('drift 幅度超过阈值', driftAnomalies.some((item) => (item.amplitude ?? 0) >= 20),
    JSON.stringify(driftAnomalies.map((item) => item.amplitude)));
  record('drift 描述含缓慢漂移', driftAnomalies.some((item) => String(item.description).includes('缓慢亮度漂移')),
    tail(JSON.stringify(driftAnomalies.map((item) => item.description)), 200));
  record('drift 结论原因', (drift?.reasons ?? []).some((reason) => reason.includes('视觉时序异常')),
    tail((drift?.reasons ?? []).join('；'), 200));

  const chroma = sceneByName(result, 'color-flicker');
  const chromaTimeline = chroma?.visualTimeline;
  const chromaAnomalies = (chromaTimeline?.anomalies ?? []).filter((item) => item.kind === 'color_flicker');
  record('color-flicker 场景需复核', chroma?.verdict === 'needs_review', String(chroma?.verdict));
  record('color-flicker 抓到色度闪烁', chromaAnomalies.length >= 1, String(chromaAnomalies.length));
  record('color-flicker 命中台灯区域 (6,3）', chromaAnomalies.some((item) => item.region?.col === 6 && item.region?.row === 3),
    JSON.stringify(chromaAnomalies.map((item) => item.region)));
  record('color-flicker 频率约 8Hz', chromaAnomalies.length > 0
    && chromaAnomalies.every((item) => (item.frequencyHz ?? 0) >= 7 && (item.frequencyHz ?? 0) <= 9),
  JSON.stringify(chromaAnomalies.map((item) => item.frequencyHz)));
  record('color-flicker 幅度超过阈值', chromaAnomalies.length > 0
    && chromaAnomalies.every((item) => (item.amplitude ?? 0) >= 40),
  JSON.stringify(chromaAnomalies.map((item) => item.amplitude)));
  record('color-flicker 高严重度', chromaAnomalies.some((item) => item.severity === 'high'),
    JSON.stringify(chromaAnomalies.map((item) => item.severity)));
  record('color-flicker 描述含色度闪烁', chromaAnomalies.some((item) => String(item.description).includes('周期性色度闪烁')),
    tail(JSON.stringify(chromaAnomalies.map((item) => item.description)), 200));
  record('color-flicker 亮度通道不误报', ((chromaTimeline?.anomalies ?? []).filter((item) => item.kind === 'flicker')).length === 0,
    JSON.stringify((chromaTimeline?.anomalies ?? []).map((item) => item.kind)));
  record('color-flicker 结论原因', (chroma?.reasons ?? []).some((reason) => reason.includes('视觉时序异常')),
    tail((chroma?.reasons ?? []).join('；'), 200));
  const otherChromaHits = (result.scenes ?? []).filter((scene) => scene.name !== 'color-flicker')
    .flatMap((scene) => (scene.visualTimeline?.anomalies ?? []).filter((item) => item.kind === 'color_flicker'));
  record('其它场景无色闪误报', otherChromaHits.length === 0,
    JSON.stringify(otherChromaHits.map((item) => item.region)));

  const noTimeline = sceneByName(result, 'no-timeline');
  record('no-timeline 无时序字段', noTimeline?.visualTimeline === undefined, JSON.stringify(noTimeline?.visualTimeline ?? null));
  record('no-timeline 通过', noTimeline?.verdict === 'pass', String(noTimeline?.verdict));

  record('时序异常只进需复核', result.verdict === 'needs_review'
    && result.risk?.passed === true
    && (result.scenes ?? []).every((scene) => scene.verdict !== 'blocked'),
  `verdict=${result.verdict} risk=${result.risk?.passed}`);

  const withTimeline = (result.scenes ?? []).filter((scene) => scene.visualTimeline);
  record('时序场景计数', withTimeline.length === 8, String(withTimeline.length));
  record('控制台时序摘要', output.includes('视觉时序：异常') && output.includes('最高只进需复核'),
    tail(output, 300));

  const normalTimelinePath = normal?.visualTimeline?.artifact;
  record('timeline 产物路径', normalTimelinePath === 'scenes/normal/timeline.json', String(normalTimelinePath));
  const artifact = JSON.parse(await readFile(path.join(runDir, normalTimelinePath ?? 'missing'), 'utf8'));
  record('timeline 产物 schema', artifact.schema_version === 'eyeguard.timeline/1', String(artifact.schema_version));
  record('timeline 产物网格与阈值', artifact.blocks?.cols === 10
    && artifact.blocks?.rows === 6
    && artifact.thresholds?.flicker_min_hz === 3
    && artifact.thresholds?.jitter_std === 4
    && artifact.thresholds?.drift_min_delta === 10
    && artifact.thresholds?.drift_min_r2 === 0.6
    && artifact.thresholds?.drift_scope === 'local'
    && artifact.thresholds?.channels === 'luma_chroma', JSON.stringify(artifact.thresholds ?? null));
  record('timeline 产物运行段', Array.isArray(artifact.runs)
    && artifact.runs.length === 1
    && artifact.runs[0].mode === 'raf'
    && artifact.runs[0].fps === 60, JSON.stringify(artifact.runs?.map((item) => `${item.mode}/${item.fps}`)));

  const flickerArtifact = JSON.parse(
    await readFile(path.join(runDir, flicker?.visualTimeline?.artifact ?? 'missing'), 'utf8'),
  );
  record('timeline 产物异常落盘', (flickerArtifact.runs?.[0]?.anomalies ?? []).some((item) => item.kind === 'flicker'),
    String(flickerArtifact.runs?.[0]?.anomalies?.length));

  const md = await readFile(path.join(runDir, 'report.md'), 'utf8');
  const html = await readFile(path.join(runDir, 'report.html'), 'utf8');
  record('Markdown 时序小节', md.includes('视觉时序') && md.includes('scenes/normal/timeline.json'),
    '');
  record('HTML 时序小节', html.includes('视觉时序') && html.includes('timeline.json'), '');
}

function replayConfigYaml(project) {
  return `project: ${project}
type: game3d
base_url: http://127.0.0.1:${sitePort}
start_command: node ../../examples/game-visual-site/server.mjs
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
temporal:
  timeline:
    mode: raf
    fps: 60
    duration_ms: 2000
    block_cols: 10
    block_rows: 6
    selector: canvas
    flicker_min_hz: 3
    flicker_max_hz: 50
    flicker_min_amplitude: 4
    flicker_min_cycles: 2
    jitter_std: 4
engine:
  kind: custom
  probe_timeout_ms: 2000
game:
  dimension: 3d
  probe_checks: []
gate:
  allow_unknown: false
  require_all_checks_compiled: true
  coverage: {}
vision:
  enabled: false
  providers: []
critic:
  enabled: false
scenes:
  - name: replay-normal
    actions:
      - goto: /
      - wait_ms: 500
      - replay_consistency: { runs: 2, frames: 120 }
      - screenshot: final
    checks:
      - type: deterministic
        expr: "document.title.includes('视觉')"
        description: "视觉演示页已渲染"
      - type: deterministic
        text: "无控制台 error"
  - name: replay-shadow
    actions:
      - goto: /?bug=shadow
      - wait_ms: 500
      - replay_consistency: { runs: 2, frames: 120 }
      - screenshot: final
    checks:
      - type: deterministic
        expr: "document.title.includes('视觉')"
        description: "视觉演示页已渲染"
      - type: deterministic
        text: "无控制台 error"
  - name: replay-race
    actions:
      - goto: /?bug=race
      - wait_ms: 500
      - replay_consistency: { runs: 3, frames: 120 }
      - screenshot: final
    checks:
      - type: deterministic
        expr: "document.title.includes('视觉')"
        description: "视觉演示页已渲染"
      - type: deterministic
        text: "无控制台 error"
`;
}

async function scenarioReplayRun() {
  const run = await runProject(
    'game-visual-replay',
    'acceptance-game-visual-replay',
    replayConfigYaml('acceptance-game-visual-replay'),
  );
  if (!run) return;
  const { result, runDir, proc, output } = run;

  record('重放运行退出码', proc.status === 1, `实际 ${proc.status}；${tail(proc.stderr, 200)}`);
  record('重放场景数 3', (result.scenes ?? []).length === 3, String((result.scenes ?? []).length));
  record('重放总结论需复核', result.verdict === 'needs_review', String(result.verdict));
  record('重放异常只进需复核', result.risk?.passed === true
    && (result.scenes ?? []).every((scene) => scene.verdict !== 'blocked'),
  `verdict=${result.verdict} risk=${result.risk?.passed}`);

  const normal = sceneByName(result, 'replay-normal');
  const normalReplay = normal?.replayConsistency;
  record('replay-normal 通过', normal?.verdict === 'pass', String(normal?.verdict));
  record('replay-normal 状态', normalReplay?.status === 'checked', String(normalReplay?.status));
  record('replay-normal runs', (normalReplay?.runs ?? []).length === 2
    && (normalReplay?.runs ?? []).every((item) => item.frames === 120 && !item.error),
  JSON.stringify((normalReplay?.runs ?? []).map((item) => `${item.index}/${item.frames}/${item.error ?? ''}`)));
  record('replay-normal 种子与帧率', normalReplay?.seed === 42 && normalReplay?.fps === 60,
    `${normalReplay?.seed}/${normalReplay?.fps}`);
  record('replay-normal comparisons', (normalReplay?.comparisons ?? []).length === 1
    && normalReplay?.comparisons?.[0]?.mismatchedFrames === 0,
  JSON.stringify(normalReplay?.comparisons?.map((item) => `${item.run}/${item.mismatchedFrames}`)));
  record('replay-normal 无异常', (normalReplay?.anomalies ?? []).length === 0,
    String(normalReplay?.anomalies?.length));
  record('replay-normal 种子入 URL', (normalReplay?.runs ?? []).every((item) => item.url.includes('eyeguard_seed=42')),
    tail((normalReplay?.runs ?? []).map((item) => item.url).join('；'), 200));
  record('replay 产物路径', normalReplay?.artifact === 'scenes/replay-normal/replay.json',
    String(normalReplay?.artifact));

  const artifact = JSON.parse(
    await readFile(path.join(runDir, normalReplay?.artifact ?? 'missing'), 'utf8'),
  );
  record('replay 产物 schema', artifact.schema_version === 'eyguard.replay/1', String(artifact.schema_version));
  record('replay 产物网格与阈值', artifact.blocks?.cols === 10
    && artifact.blocks?.rows === 6
    && artifact.thresholds?.block_tolerance === 2
    && artifact.thresholds?.mismatch_ratio === 0.02, JSON.stringify(artifact.thresholds ?? null));
  record('replay 产物 runs', artifact.seed === 42 && artifact.fps === 60 && artifact.frames === 120
    && (artifact.runs ?? []).length === 2,
  JSON.stringify({ seed: artifact.seed, fps: artifact.fps, frames: artifact.frames, runs: artifact.runs?.length }));
  record('replay 产物 comparisons', (artifact.comparisons ?? []).length === 1
    && artifact.comparisons?.[0]?.mismatchedFrames === 0,
  String(artifact.comparisons?.length));

  const shadow = sceneByName(result, 'replay-shadow');
  const shadowReplay = shadow?.replayConsistency;
  record('replay-shadow 通过', shadow?.verdict === 'pass', String(shadow?.verdict));
  record('replay-shadow 确定性缺陷可复现', shadowReplay?.status === 'checked'
    && (shadowReplay?.comparisons ?? []).length === 1
    && shadowReplay?.comparisons?.[0]?.mismatchedFrames === 0,
  JSON.stringify(shadowReplay?.comparisons?.map((item) => item.mismatchedFrames)));
  record('replay-shadow 无异常', (shadowReplay?.anomalies ?? []).length === 0,
    String(shadowReplay?.anomalies?.length));

  const race = sceneByName(result, 'replay-race');
  const raceReplay = race?.replayConsistency;
  const raceAnomalies = raceReplay?.anomalies ?? [];
  const raceMismatched = (raceReplay?.comparisons ?? []).reduce((sum, item) => sum + item.mismatchedFrames, 0);
  record('replay-race 需复核', race?.verdict === 'needs_review', String(race?.verdict));
  record('replay-race 状态', raceReplay?.status === 'checked', String(raceReplay?.status));
  record('replay-race 三次重放', (raceReplay?.runs ?? []).length === 3
    && (raceReplay?.runs ?? []).every((item) => item.frames === 120),
  JSON.stringify((raceReplay?.runs ?? []).map((item) => `${item.index}/${item.frames}`)));
  record('replay-race 两组比对', (raceReplay?.comparisons ?? []).length === 2
    && raceReplay?.comparisons?.every((item) => item.mismatchedFrames > 0),
  JSON.stringify(raceReplay?.comparisons?.map((item) => item.mismatchedFrames)));
  record('replay-race 检出不一致帧', raceMismatched >= 60, String(raceMismatched));
  record('replay-race 异常种类', raceAnomalies.length > 0
    && raceAnomalies.every((item) => item.kind === 'replay_mismatch'),
  JSON.stringify(raceAnomalies.map((item) => item.kind).slice(0, 5)));
  record('replay-race 含高严重度', raceAnomalies.some((item) => item.severity === 'high'),
    JSON.stringify(raceAnomalies.map((item) => item.severity).slice(0, 8)));
  record('replay-race 异常描述', raceAnomalies.every((item) => item.description.includes('与第 1 次重放不一致')),
    tail(raceAnomalies[0]?.description ?? '', 200));
  record('replay-race 差异块与振幅', raceAnomalies.some((item) => (item.amplitude ?? 0) > 2
    && item.region?.col !== undefined && item.region?.row !== undefined),
  JSON.stringify(raceAnomalies.slice(0, 3).map((item) => ({ a: item.amplitude, r: item.region }))));
  record('replay-race 结论原因', (race?.reasons ?? []).some((reason) => reason.includes('重放一致性异常')),
    tail((race?.reasons ?? []).join('；'), 200));

  const raceArtifact = JSON.parse(
    await readFile(path.join(runDir, raceReplay?.artifact ?? 'missing'), 'utf8'),
  );
  record('replay-race 产物比对数据', (raceArtifact.comparisons ?? []).length === 2
    && raceArtifact.comparisons?.some((item) => (item.mismatches ?? []).length > 0 && item.maxRatio > 0.02),
  JSON.stringify(raceArtifact.comparisons?.map((item) => ({ n: item.mismatchedFrames, r: item.maxRatio }))));

  record('控制台重放摘要', output.includes('重放一致性：不一致') && output.includes('最高只进需复核'),
    tail(output, 300));

  const md = await readFile(path.join(runDir, 'report.md'), 'utf8');
  const html = await readFile(path.join(runDir, 'report.html'), 'utf8');
  record('Markdown 重放小节', md.includes('重放一致性') && md.includes('重放数据')
    && md.includes('scenes/replay-normal/replay.json'), '');
  record('HTML 重放小节', html.includes('重放一致性') && html.includes('replay.json'), '');
}

function motionFilterConfigYaml(project) {
  return `project: ${project}
type: game3d
base_url: http://127.0.0.1:${sitePort}
start_command: node ../../examples/game-visual-site/server.mjs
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
temporal:
  timeline:
    mode: raf
    fps: 60
    duration_ms: 2000
    block_cols: 10
    block_rows: 6
    selector: canvas
    flicker_min_hz: 3
    flicker_max_hz: 50
    flicker_min_amplitude: 4
    flicker_min_cycles: 2
    jitter_std: 4
    motion_filter: true
engine:
  kind: custom
  probe_timeout_ms: 2000
game:
  dimension: 3d
  probe_checks: []
gate:
  allow_unknown: false
  require_all_checks_compiled: true
  coverage: {}
vision:
  enabled: false
  providers: []
critic:
  enabled: false
scenes:
  - name: mf-normal
    actions:
      - goto: /
      - wait_ms: 500
      - timeline: { duration_ms: 2000 }
      - screenshot: final
    checks:
      - type: deterministic
        expr: "document.title.includes('视觉')"
        description: "视觉演示页已渲染"
      - type: deterministic
        text: "无控制台 error"
  - name: mf-drift
    actions:
      - goto: /?bug=drift
      - wait_ms: 500
      - timeline: { duration_ms: 2500 }
      - screenshot: final
    checks:
      - type: deterministic
        expr: "document.title.includes('视觉')"
        description: "视觉演示页已渲染"
      - type: deterministic
        text: "无控制台 error"
  - name: mf-mover
    actions:
      - goto: /?bug=mover
      - wait_ms: 500
      - timeline: { duration_ms: 2500 }
      - screenshot: final
    checks:
      - type: deterministic
        expr: "document.title.includes('视觉')"
        description: "视觉演示页已渲染"
      - type: deterministic
        text: "无控制台 error"
`;
}

async function scenarioMotionFilter() {
  const run = await runProject(
    'game-visual-motion-filter',
    'acceptance-game-visual-motion-filter',
    motionFilterConfigYaml('acceptance-game-visual-motion-filter'),
  );
  if (!run) return;
  const { result, runDir, proc } = run;

  record('运动过滤运行退出码', proc.status === 0, `实际 ${proc.status}；${tail(proc.stderr, 200)}`);
  record('运动过滤总结论通过', result.verdict === 'pass', String(result.verdict));
  record('运动过滤场景数 3', (result.scenes ?? []).length === 3, String((result.scenes ?? []).length));

  const normal = sceneByName(result, 'mf-normal');
  record('mf-normal 通过零误报', normal?.verdict === 'pass'
    && (normal?.visualTimeline?.anomalies ?? []).length === 0, String(normal?.verdict));

  for (const [sceneName, label] of [['mf-drift', '全局慢漂移'], ['mf-mover', '运动方块']]) {
    const scene = sceneByName(result, sceneName);
    const timeline = scene?.visualTimeline;
    record(`${label} 场景通过`, scene?.verdict === 'pass', String(scene?.verdict));
    record(`${label} 无时序异常`, (timeline?.anomalies ?? []).length === 0,
      JSON.stringify((timeline?.anomalies ?? []).map((item) => item.kind)));
    record(`${label} 过滤候选计数`, (timeline?.suppressed ?? 0) >= 1, String(timeline?.suppressed));
    record(`${label} 摘要含过滤说明`, String(timeline?.summary ?? '').includes('已过滤'),
      tail(timeline?.summary ?? '', 200));
    const artifact = JSON.parse(
      await readFile(path.join(runDir, timeline?.artifact ?? 'missing'), 'utf8'),
    );
    record(`${label} 产物 motion_filter`, artifact.thresholds?.motion_filter === true,
      String(artifact.thresholds?.motion_filter));
    record(`${label} 产物 suppressed`, (artifact.runs ?? []).some((item) => (item.suppressed ?? 0) >= 1),
      JSON.stringify((artifact.runs ?? []).map((item) => item.suppressed ?? 0)));
    record(`${label} 抑制明细与计数一致`, timeline?.suppression?.total === timeline?.suppressed
      && (timeline?.suppression?.candidates ?? []).length === timeline?.suppressed,
    JSON.stringify({ suppressed: timeline?.suppressed, total: timeline?.suppression?.total, candidates: (timeline?.suppression?.candidates ?? []).length }));
    record(`${label} 无抑制升级`, (timeline?.suppression?.escalated ?? 0) === 0,
      String(timeline?.suppression?.escalated));
    const expectedReason = sceneName === 'mf-mover' ? 'motion_propagation' : 'global_drift';
    record(`${label} 抑制原因可见`, (timeline?.suppression?.byReason?.[expectedReason] ?? 0) >= 1,
      JSON.stringify(timeline?.suppression?.byReason ?? null));
    record(`${label} 双跑审计可见`,
      (timeline?.suppression?.audit?.motionFilterOff?.anomalies ?? -1) >= (timeline?.anomalies ?? []).length
      && (timeline?.suppression?.audit?.extraCandidates ?? -1) >= 0,
      JSON.stringify(timeline?.suppression?.audit ?? null));
    record(`${label} 产物 suppression 可见`,
      artifact.suppression?.total === timeline?.suppressed
      && (artifact.suppression?.candidates ?? []).length === timeline?.suppressed
      && (artifact.suppression?.audit?.motionFilterOff?.anomalies ?? -1) >= 0,
      JSON.stringify({ total: artifact.suppression?.total, candidates: (artifact.suppression?.candidates ?? []).length }));
  }

  const md = await readFile(path.join(runDir, 'report.md'), 'utf8');
  record('Markdown 含过滤说明', md.includes('已过滤'), '');
  const out = `${proc.stdout ?? ''}\n${proc.stderr ?? ''}`;
  record('运动过滤无时序告警', out.includes('视觉时序：异常 0 项'), tail(out, 200));
}

function subBlockConfigYaml(project) {
  return `project: ${project}
type: game3d
base_url: http://127.0.0.1:${sitePort}
start_command: node ../../examples/game-visual-site/server.mjs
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
temporal:
  timeline:
    mode: raf
    fps: 60
    duration_ms: 2000
    block_cols: 10
    block_rows: 6
    selector: canvas
    flicker_min_hz: 3
    flicker_max_hz: 50
    flicker_min_amplitude: 4
    flicker_min_cycles: 2
    jitter_std: 4
    motion_filter: true
    sub_block: true
    sub_block_min_amplitude: 8
engine:
  kind: custom
  probe_timeout_ms: 2000
game:
  dimension: 3d
  probe_checks: []
gate:
  allow_unknown: false
  require_all_checks_compiled: true
  coverage: {}
vision:
  enabled: false
  providers: []
critic:
  enabled: false
scenes:
  - name: sb-normal
    actions:
      - goto: /
      - wait_ms: 500
      - timeline: { duration_ms: 2000 }
      - screenshot: final
    checks:
      - type: deterministic
        expr: "document.title.includes('视觉')"
        description: "视觉演示页已渲染"
      - type: deterministic
        text: "无控制台 error"
  - name: sb-mover
    actions:
      - goto: /?bug=mover
      - wait_ms: 500
      - timeline: { duration_ms: 2500 }
      - screenshot: final
    checks:
      - type: deterministic
        expr: "document.title.includes('视觉')"
        description: "视觉演示页已渲染"
      - type: deterministic
        text: "无控制台 error"
  - name: sb-subflicker
    actions:
      - goto: /?bug=subflicker
      - wait_ms: 500
      - timeline: { duration_ms: 2500 }
      - screenshot: final
    checks:
      - type: deterministic
        expr: "document.title.includes('视觉')"
        description: "视觉演示页已渲染"
      - type: deterministic
        text: "无控制台 error"
`;
}

async function scenarioSubBlock() {
  const run = await runProject(
    'game-visual-sub-block',
    'acceptance-game-visual-sub-block',
    subBlockConfigYaml('acceptance-game-visual-sub-block'),
  );
  if (!run) return;
  const { result, runDir, proc } = run;

  record('亚块运行退出码', proc.status === 1, `实际 ${proc.status}；${tail(proc.stderr, 200)}`);
  record('亚块总结论需复核', result.verdict === 'needs_review', String(result.verdict));
  record('亚块场景数 3', (result.scenes ?? []).length === 3, String((result.scenes ?? []).length));

  const normal = sceneByName(result, 'sb-normal');
  record('sb-normal 通过零误报', normal?.verdict === 'pass'
    && (normal?.visualTimeline?.anomalies ?? []).length === 0, String(normal?.verdict));

  const mover = sceneByName(result, 'sb-mover');
  record('sb-mover 通过零误报', mover?.verdict === 'pass'
    && (mover?.visualTimeline?.anomalies ?? []).length === 0, String(mover?.verdict));
  record('sb-mover 过滤候选计数', (mover?.visualTimeline?.suppressed ?? 0) >= 1,
    String(mover?.visualTimeline?.suppressed));
  record('sb-mover 抑制明细不升级', (mover?.visualTimeline?.suppression?.total ?? 0) === (mover?.visualTimeline?.suppressed ?? -1)
    && (mover?.visualTimeline?.suppression?.candidates ?? []).length === (mover?.visualTimeline?.suppressed ?? -1)
    && (mover?.visualTimeline?.suppression?.escalated ?? -1) === 0
    && (mover?.visualTimeline?.suppression?.audit?.motionFilterOff?.anomalies ?? -1) >= 0,
  JSON.stringify({
    suppressed: mover?.visualTimeline?.suppressed,
    escalated: mover?.visualTimeline?.suppression?.escalated,
    audit: mover?.visualTimeline?.suppression?.audit ?? null,
  }));

  const sub = sceneByName(result, 'sb-subflicker');
  const anomalies = sub?.visualTimeline?.anomalies ?? [];
  const subFlickers = anomalies.filter((item) => item.kind === 'flicker'
    && String(item.description ?? '').includes('子块极值'));
  const meanFlickers = anomalies.filter((item) => item.kind === 'flicker'
    && !String(item.description ?? '').includes('子块极值'));
  record('sb-subflicker 子块极值检出', subFlickers.length >= 1
    && subFlickers.some((item) => item.region?.col === 8 && item.region?.row === 4),
  JSON.stringify(subFlickers.map((item) => ({ region: item.region, frequencyHz: item.frequencyHz, amplitude: item.amplitude }))));
  record('sb-subflicker 块均值通道保持静默', meanFlickers.length === 0,
    JSON.stringify(meanFlickers.map((item) => item.description)));

  const artifact = JSON.parse(
    await readFile(path.join(runDir, sub?.visualTimeline?.artifact ?? 'missing'), 'utf8'),
  );
  record('亚块产物记录门限', artifact.thresholds?.sub_block === true
    && artifact.thresholds?.sub_block_min_amplitude === 8,
  JSON.stringify({ sub_block: artifact.thresholds?.sub_block, sub_block_min_amplitude: artifact.thresholds?.sub_block_min_amplitude }));
}

function roiConfigYaml(project) {
  return `project: ${project}
type: game3d
base_url: http://127.0.0.1:${sitePort}
start_command: node ../../examples/game-visual-site/server.mjs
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
temporal:
  timeline:
    mode: raf
    fps: 60
    duration_ms: 2000
    block_cols: 10
    block_rows: 6
    selector: canvas
    # 只采样画布下半部分（y≥0.3）。注入的 8Hz 闪烁只改天花板（顶部 90px，约 y<0.225），
    # 因此该 ROI 必须零告警；同时产物 region 必须如实记录，避免「配置了但没生效」静默。
    region: { x: 0, y: 0.3, w: 1, h: 0.7 }
    channels: luma
    flicker_min_hz: 3
    flicker_max_hz: 50
    flicker_min_amplitude: 4
    flicker_min_cycles: 2
    jitter_std: 4
engine:
  kind: custom
  probe_timeout_ms: 2000
game:
  dimension: 3d
  probe_checks: []
gate:
  allow_unknown: false
  require_all_checks_compiled: true
  coverage: {}
vision:
  enabled: false
  providers: []
critic:
  enabled: false
scenes:
  - name: roi-flicker-outside
    actions:
      - goto: /?bug=flicker
      - wait_ms: 500
      - timeline: { duration_ms: 2000 }
      - screenshot: final
    checks:
      - type: deterministic
        expr: "document.title.includes('视觉')"
        description: "视觉演示页已渲染"
      - type: deterministic
        text: "无控制台 error"
  - name: roi-normal
    actions:
      - goto: /
      - wait_ms: 500
      - timeline: { duration_ms: 2000 }
      - screenshot: final
    checks:
      - type: deterministic
        expr: "document.title.includes('视觉')"
        description: "视觉演示页已渲染"
      - type: deterministic
        text: "无控制台 error"
`;
}

async function scenarioRoi() {
  const run = await runProject(
    'game-visual-roi',
    'acceptance-game-visual-roi',
    roiConfigYaml('acceptance-game-visual-roi'),
  );
  if (!run) return;
  const { result, runDir, proc } = run;

  record('ROI 运行通过', proc.status === 0, `实际 ${proc.status}；${tail(proc.stderr, 200)}`);
  record('ROI 总结论通过', result.verdict === 'pass', String(result.verdict));
  record('ROI 场景数 2', (result.scenes ?? []).length === 2, String((result.scenes ?? []).length));

  for (const name of ['roi-flicker-outside', 'roi-normal']) {
    const scene = sceneByName(result, name);
    const timeline = scene?.visualTimeline;
    record(`${name} 通过零误报`, scene?.verdict === 'pass'
      && (timeline?.anomalies ?? []).length === 0,
    `verdict=${scene?.verdict} anomalies=${JSON.stringify((timeline?.anomalies ?? []).map((item) => item.kind))}`);
    record(`${name} ROI 已生效并可见`, timeline?.status === 'checked'
      && timeline?.region?.x === 0 && timeline?.region?.y === 0.3
      && timeline?.region?.w === 1 && timeline?.region?.h === 0.7,
    JSON.stringify(timeline?.region ?? null));
    record(`${name} 块网格与 ROI 独立`, timeline?.blocks?.cols === 10 && timeline?.blocks?.rows === 6,
      JSON.stringify(timeline?.blocks ?? null));
  }

  const flicker = sceneByName(result, 'roi-flicker-outside');
  const artifact = JSON.parse(
    await readFile(path.join(runDir, flicker?.visualTimeline?.artifact ?? 'missing'), 'utf8'),
  );
  record('ROI 产物记录区域', artifact.region?.x === 0 && artifact.region?.y === 0.3
    && artifact.region?.w === 1 && artifact.region?.h === 0.7,
  JSON.stringify(artifact.region ?? null));
  record('ROI 排除顶部后无闪烁', (artifact.runs ?? []).every((item) => (item.anomalies ?? []).length === 0),
    JSON.stringify((artifact.runs ?? []).map((item) => (item.anomalies ?? []).length)));
}

function scriptedConfigYaml(project) {
  return `project: ${project}
type: game3d
base_url: http://127.0.0.1:${sitePort}
start_command: node ../../examples/game-visual-site/server.mjs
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
temporal:
  timeline:
    mode: raf
    fps: 60
    duration_ms: 2000
    block_cols: 10
    block_rows: 6
    selector: canvas
    flicker_min_hz: 3
    flicker_max_hz: 50
    flicker_min_amplitude: 4
    flicker_min_cycles: 2
    jitter_std: 4
    motion_filter: true
engine:
  kind: custom
  probe_expr: "window.__EYEGUARD_PROBE__"
  probe_timeout_ms: 2000
game:
  dimension: 3d
  probe_checks: []
gate:
  allow_unknown: false
  require_all_checks_compiled: true
  coverage: {}
vision:
  enabled: false
  providers: []
critic:
  enabled: false
scenes:
  - name: scripted-ok
    actions:
      - goto: /?bug=script
      - wait_ms: 500
      - scripted_check:
          frames: 180
          fps: 60
          expectations:
            - { kind: block_change, col: 7, row: 3, from: 60, to: 120, delta: -15 }
            - { kind: probe, at: 30, path: shadow.active, equals: 0 }
            - { kind: probe, at: 90, path: shadow.active, equals: 1 }
            - { kind: probe, at: 150, path: shadow.active, equals: 0 }
      - screenshot: final
    checks:
      - type: deterministic
        expr: "document.title.includes('视觉')"
        description: "视觉演示页已渲染"
      - type: deterministic
        text: "无控制台 error"
  - name: scripted-wrong-window
    actions:
      - goto: /?bug=script
      - wait_ms: 500
      - scripted_check:
          frames: 180
          fps: 60
          expectations:
            - { kind: block_change, col: 7, row: 3, from: 140, to: 170, delta: -15 }
            - { kind: block_change, col: 1, row: 1, from: 60, to: 120, delta: -15 }
            - { kind: probe, at: 90, path: shadow.active, equals: 0 }
      - screenshot: final
    checks:
      - type: deterministic
        expr: "document.title.includes('视觉')"
        description: "视觉演示页已渲染"
      - type: deterministic
        text: "无控制台 error"
  - name: scripted-extra-motion
    actions:
      - goto: /?bug=script
      - wait_ms: 500
      - scripted_check:
          frames: 180
          fps: 60
          expectations:
            - { kind: block_change, col: 7, row: 3, from: 60, to: 70, delta: -15 }
      - screenshot: final
    checks:
      - type: deterministic
        expr: "document.title.includes('视觉')"
        description: "视觉演示页已渲染"
      - type: deterministic
        text: "无控制台 error"
`;
}

async function scenarioScriptedRun() {
  const run = await runProject(
    'game-visual-scripted',
    'acceptance-game-visual-scripted',
    scriptedConfigYaml('acceptance-game-visual-scripted'),
  );
  if (!run) return;
  const { result, runDir, proc, output } = run;

  record('剧本运行退出码', proc.status === 1, `实际 ${proc.status}；${tail(proc.stderr, 200)}`);
  record('剧本场景数 3', (result.scenes ?? []).length === 3, String((result.scenes ?? []).length));
  record('剧本总结论需复核', result.verdict === 'needs_review', String(result.verdict));
  record('剧本异常只进需复核', result.risk?.passed === true
    && (result.scenes ?? []).every((scene) => scene.verdict !== 'blocked'),
  `verdict=${result.verdict} risk=${result.risk?.passed}`);

  const ok = sceneByName(result, 'scripted-ok');
  const okScripted = ok?.scriptedCheck;
  record('scripted-ok 通过', ok?.verdict === 'pass', String(ok?.verdict));
  record('scripted-ok 状态', okScripted?.status === 'checked', String(okScripted?.status));
  record('scripted-ok 帧与网格', okScripted?.frames === 180
    && okScripted?.fps === 60
    && okScripted?.blocks?.cols === 10
    && okScripted?.blocks?.rows === 6, JSON.stringify({
    frames: okScripted?.frames,
    fps: okScripted?.fps,
    blocks: okScripted?.blocks,
  }));
  record('scripted-ok 四项全过', (okScripted?.expectations ?? []).length === 4
    && (okScripted?.expectations ?? []).every((item) => item.status === 'pass')
    && okScripted?.passed === 4
    && okScripted?.failed === 0
    && okScripted?.errored === 0,
  JSON.stringify((okScripted?.expectations ?? []).map((item) => item.status)));
  record('scripted-ok 无异常', (okScripted?.anomalies ?? []).length === 0,
    String(okScripted?.anomalies?.length));
  record('scripted-ok 摘要', String(okScripted?.summary ?? '').includes('全部符合预期'),
    tail(okScripted?.summary ?? '', 200));
  record('剧本产物路径', okScripted?.artifact === 'scenes/scripted-ok/scripted.json',
    String(okScripted?.artifact));

  const okArtifact = JSON.parse(
    await readFile(path.join(runDir, okScripted?.artifact ?? 'missing'), 'utf8'),
  );
  record('剧本产物 schema', okArtifact.schema_version === 'eyguard.scripted/1',
    String(okArtifact.schema_version));
  record('剧本产物计数', okArtifact.passed === 4 && okArtifact.failed === 0 && okArtifact.errored === 0
    && (okArtifact.expectations ?? []).length === 4,
  JSON.stringify({ p: okArtifact.passed, f: okArtifact.failed, e: okArtifact.errored }));
  const okBlock = (okArtifact.expectations ?? []).find((item) => item.kind === 'block_change');
  record('剧本产物块证据', okBlock?.status === 'pass'
    && okBlock?.block?.col === 7
    && okBlock?.block?.row === 3
    && (okBlock?.block?.peakDeviation ?? 0) >= 15,
  JSON.stringify(okBlock?.block ?? null));
  const okProbes = (okArtifact.expectations ?? []).filter((item) => item.kind === 'probe');
  record('剧本产物探针证据', okProbes.length === 3
    && okProbes.map((item) => item.probe?.observed).join(',') === '0,1,0',
  JSON.stringify(okProbes.map((item) => item.probe?.observed)));

  const wrong = sceneByName(result, 'scripted-wrong-window');
  const wrongScripted = wrong?.scriptedCheck;
  const wrongAnomalies = wrongScripted?.anomalies ?? [];
  const wrongKinds = wrongAnomalies.map((item) => item.kind);
  record('scripted-wrong-window 需复核', wrong?.verdict === 'needs_review', String(wrong?.verdict));
  record('scripted-wrong-window 状态', wrongScripted?.status === 'checked', String(wrongScripted?.status));
  record('scripted-wrong-window 三项不符', wrongScripted?.failed === 3
    && wrongScripted?.errored === 0, `${wrongScripted?.failed}/${wrongScripted?.errored}`);
  record('scripted-wrong-window 异常组合', wrongKinds.filter((kind) => kind === 'script_missing').length === 2
    && wrongKinds.filter((kind) => kind === 'script_unexpected').length === 1
    && wrongKinds.filter((kind) => kind === 'script_mismatch').length === 1,
  JSON.stringify(wrongKinds));
  record('scripted-missing 描述', wrongAnomalies.some((item) => item.kind === 'script_missing'
    && item.description.includes('剧本期望未出现')), tail(wrongAnomalies.map((item) => item.description).join('；'), 300));
  record('scripted-missing 纯缺失无窗口外', wrongAnomalies.some((item) => item.kind === 'script_missing'
    && item.region?.col === 1 && item.region?.row === 1)
    && !wrongAnomalies.some((item) => item.kind === 'script_unexpected' && item.region?.col === 1),
  JSON.stringify(wrongAnomalies.map((item) => `${item.kind}:${item.region?.col},${item.region?.row}`)));
  record('scripted-unexpected 描述', wrongAnomalies.some((item) => item.kind === 'script_unexpected'
    && item.description.includes('剧本窗口外出现变化')
    && (item.frameIndex ?? 0) >= 60 && (item.frameIndex ?? 0) <= 120),
  tail(wrongAnomalies.map((item) => `${item.kind}@${item.frameIndex}`).join('；'), 300));
  record('scripted-mismatch 探针', wrongAnomalies.some((item) => item.kind === 'script_mismatch'
    && item.frameIndex === 90
    && item.description.includes('实测 1')), tail(wrongAnomalies.map((item) => item.description).join('；'), 300));
  record('scripted-wrong-window 结论原因', (wrong?.reasons ?? []).some((reason) => reason.includes('剧本断言异常')),
    tail((wrong?.reasons ?? []).join('；'), 200));

  const wrongArtifact = JSON.parse(
    await readFile(path.join(runDir, wrongScripted?.artifact ?? 'missing'), 'utf8'),
  );
  const wrongBlock7 = (wrongArtifact.expectations ?? []).find((item) => item.kind === 'block_change'
    && item.block?.col === 7);
  const wrongBlock1 = (wrongArtifact.expectations ?? []).find((item) => item.kind === 'block_change'
    && item.block?.col === 1);
  record('剧本产物块外证据', wrongBlock7?.status === 'fail'
    && wrongBlock7?.block?.outsideFrame >= 60
    && wrongBlock7?.block?.outsideFrame <= 120,
  JSON.stringify(wrongBlock7?.block ?? null));
  record('剧本产物纯缺失证据', wrongBlock1?.status === 'fail'
    && wrongBlock1?.block?.outsideFrame === undefined,
  JSON.stringify(wrongBlock1?.block ?? null));

  const extra = sceneByName(result, 'scripted-extra-motion');
  const extraScripted = extra?.scriptedCheck;
  const extraAnomalies = extraScripted?.anomalies ?? [];
  record('scripted-extra-motion 需复核', extra?.verdict === 'needs_review', String(extra?.verdict));
  record('scripted-extra-motion 只判窗口外', extraAnomalies.length === 1
    && extraAnomalies[0]?.kind === 'script_unexpected'
    && (extraAnomalies[0]?.frameIndex ?? 0) >= 71
    && (extraAnomalies[0]?.frameIndex ?? 0) <= 120,
  JSON.stringify(extraAnomalies.map((item) => `${item.kind}@${item.frameIndex}`)));
  record('scripted-extra-motion 窗口内已出现', (extraScripted?.expectations ?? [])
    .some((item) => item.kind === 'block_change' && (item.block?.peakDeviation ?? 0) >= 15
      && (item.block?.outsideFrame ?? 0) >= 71),
  JSON.stringify((extraScripted?.expectations ?? []).map((item) => ({
    peak: item.block?.peakDeviation ?? null,
    outside: item.block?.outsideFrame ?? null,
  }))));

  record('控制台剧本摘要', output.includes('剧本断言：不符 4 项（高 5）· 最高只进需复核'),
    tail(output, 400));

  const md = await readFile(path.join(runDir, 'report.md'), 'utf8');
  const html = await readFile(path.join(runDir, 'report.html'), 'utf8');
  record('Markdown 剧本小节', md.includes('剧本断言') && md.includes('剧本数据')
    && md.includes('scenes/scripted-ok/scripted.json'), '');
  record('HTML 剧本小节', html.includes('剧本断言') && html.includes('scripted.json'), '');
}

function scriptedErrorYaml(project, action) {
  return `project: ${project}
type: game3d
base_url: http://127.0.0.1:${sitePort}
start_command: node ../../examples/game-visual-site/server.mjs
ready_wait_ms: 1000
browser: msedge
headless: true
viewport: { width: 1280, height: 720 }
baseline: { dir: .eyeguard/baselines, require_approval: false, drift_alert_runs: 3 }
diff: { pixel_threshold: 0.001, pixelmatch_threshold: 0.1, ignore_regions: [] }
capture: { console_errors: true, network_failures: true, ignore_network_patterns: [], full_page: false, stabilize: true, timeout_ms: 30000 }
temporal:
  timeline: { mode: raf, fps: 60, duration_ms: 2000, block_cols: 10, block_rows: 6, selector: canvas, flicker_min_hz: 3, flicker_max_hz: 50, flicker_min_amplitude: 4, flicker_min_cycles: 2, jitter_std: 4 }
engine: { kind: custom, probe_timeout_ms: 2000 }
game: { dimension: 3d, probe_checks: [] }
gate: { allow_unknown: false, require_all_checks_compiled: true, coverage: {} }
vision: { enabled: false, providers: [] }
critic: { enabled: false }
scenes:
  - name: scripted-invalid
    actions:
      - goto: /
      - wait_ms: 100
      - scripted_check: ${action}
    checks:
      - type: deterministic
        text: "无控制台 error"
`;
}

async function scenarioScriptedConfigErrors() {
  const cases = [
    {
      name: 'frames',
      action: '{ frames: 1, expectations: [{ kind: probe, at: 1, path: "a", equals: 0 }] }',
      expect: 'scenes.actions[2].scripted_check.frames 必须是 2~600 之间的整数',
    },
    {
      name: 'fps',
      action: '{ fps: 10, expectations: [{ kind: probe, at: 1, path: "a", equals: 0 }] }',
      expect: 'scenes.actions[2].scripted_check.fps 必须是 24~240 之间的整数',
    },
    {
      name: 'expectations-empty',
      action: '{ expectations: [] }',
      expect: 'scenes.actions[2].scripted_check.expectations 必须是 1~16 项的数组',
    },
    {
      name: 'kind',
      action: '{ expectations: [{ kind: pixel }] }',
      expect: 'scenes.actions[2].scripted_check.expectations[0].kind 仅支持 block_change 或 probe',
    },
    {
      name: 'from',
      action: '{ expectations: [{ kind: block_change, col: 1, row: 1, from: 1, to: 10, delta: -10 }] }',
      expect: 'scenes.actions[2].scripted_check.expectations[0].from 必须是 2~180 之间的整数',
    },
    {
      name: 'to',
      action: '{ expectations: [{ kind: block_change, col: 1, row: 1, from: 100, to: 50, delta: -10 }] }',
      expect: 'scenes.actions[2].scripted_check.expectations[0].to 必须是 100~180 之间的整数',
    },
    {
      name: 'delta-zero',
      action: '{ expectations: [{ kind: block_change, col: 1, row: 1, from: 10, to: 20, delta: 0 }] }',
      expect: 'scenes.actions[2].scripted_check.expectations[0].delta 必须是非零数字',
    },
    {
      name: 'delta-range',
      action: '{ expectations: [{ kind: block_change, col: 1, row: 1, from: 10, to: 20, delta: 300 }] }',
      expect: 'scenes.actions[2].scripted_check.expectations[0].delta 必须是非零数字',
    },
    {
      name: 'probe-at',
      action: '{ expectations: [{ kind: probe, at: 0, path: "a.b", equals: 1 }] }',
      expect: 'scenes.actions[2].scripted_check.expectations[0].at 必须是 1~180 之间的整数',
    },
    {
      name: 'probe-path',
      action: '{ expectations: [{ kind: probe, at: 10, path: "bad path", equals: 1 }] }',
      expect: 'scenes.actions[2].scripted_check.expectations[0].path 必须是点分字段路径',
    },
    {
      name: 'probe-equals',
      action: '{ expectations: [{ kind: probe, at: 10, path: "a.b", equals: "x" }] }',
      expect: 'scenes.actions[2].scripted_check.expectations[0].equals 必须是数字',
    },
    {
      name: 'probe-tolerance',
      action: '{ expectations: [{ kind: probe, at: 10, path: "a.b", equals: 1, tolerance: -1 }] }',
      expect: 'scenes.actions[2].scripted_check.expectations[0].tolerance 必须是非负数字',
    },
  ];
  for (const item of cases) {
    const file = path.join(tempDir, `invalid-scripted-${item.name}.yaml`);
    await writeFile(file, scriptedErrorYaml('acceptance-game-visual-scripted-invalid', item.action), 'utf8');
    const proc = runCli(['list', '--config', file], 60000);
    record(`配置拒绝 scripted-${item.name}`, proc.status === 2 && String(proc.stderr).includes(item.expect),
      tail(proc.stderr, 200));
  }
}

function replayErrorYaml(project, action) {
  return `project: ${project}
type: game3d
base_url: http://127.0.0.1:${sitePort}
start_command: node ../../examples/game-visual-site/server.mjs
ready_wait_ms: 1000
browser: msedge
headless: true
viewport: { width: 1280, height: 720 }
baseline: { dir: .eyeguard/baselines, require_approval: false, drift_alert_runs: 3 }
diff: { pixel_threshold: 0.001, pixelmatch_threshold: 0.1, ignore_regions: [] }
capture: { console_errors: true, network_failures: true, ignore_network_patterns: [], full_page: false, stabilize: true, timeout_ms: 30000 }
temporal:
  timeline: { mode: raf, fps: 60, duration_ms: 2000, block_cols: 10, block_rows: 6, selector: canvas, flicker_min_hz: 3, flicker_max_hz: 50, flicker_min_amplitude: 4, flicker_min_cycles: 2, jitter_std: 4 }
engine: { kind: custom, probe_timeout_ms: 2000 }
game: { dimension: 3d, probe_checks: [] }
gate: { allow_unknown: false, require_all_checks_compiled: true, coverage: {} }
vision: { enabled: false, providers: [] }
critic: { enabled: false }
scenes:
  - name: replay-invalid
    actions:
      - goto: /
      - wait_ms: 100
      - replay_consistency: ${action}
    checks:
      - type: deterministic
        text: "无控制台 error"
`;
}

async function scenarioReplayConfigErrors() {
  const cases = [
    { name: 'runs', action: '{ runs: 1 }', expect: 'scenes.actions[2].replay_consistency.runs 必须是 2~4 之间的整数' },
    { name: 'frames', action: '{ frames: 1000 }', expect: 'scenes.actions[2].replay_consistency.frames 必须是 2~600 之间的整数' },
    { name: 'fps', action: '{ fps: 10 }', expect: 'scenes.actions[2].replay_consistency.fps 必须是 24~240 之间的整数' },
    { name: 'seed', action: '{ seed: -1 }', expect: 'scenes.actions[2].replay_consistency.seed 必须是 0~2147483647 之间的整数' },
    { name: 'block-tolerance', action: '{ block_tolerance: 100 }', expect: 'scenes.actions[2].replay_consistency.block_tolerance 必须是 0~64 之间的数字' },
    { name: 'mismatch-ratio', action: '{ mismatch_ratio: 0 }', expect: 'scenes.actions[2].replay_consistency.mismatch_ratio 必须是 0.001~1 之间的数字' },
  ];
  for (const item of cases) {
    const file = path.join(tempDir, `invalid-replay-${item.name}.yaml`);
    await writeFile(file, replayErrorYaml('acceptance-game-visual-replay-invalid', item.action), 'utf8');
    const proc = runCli(['list', '--config', file], 60000);
    record(`配置拒绝 replay-${item.name}`, proc.status === 2 && String(proc.stderr).includes(item.expect),
      tail(proc.stderr, 200));
  }
}

async function scenarioConfigErrors() {
  const base = baseConfigYaml('acceptance-game-visual-invalid');
  const cases = [
    {
      name: 'timeline-mode',
      yaml: base.replace('      - timeline: { duration_ms: 2000, fps: 120, mode: step }',
        '      - timeline: { duration_ms: 2000, fps: 120, mode: fast }'),
      expect: 'scenes.actions[2].timeline.mode 仅支持 raf、step 或 screencast',
    },
    {
      name: 'timeline-fps',
      yaml: base.replace('      - timeline: { duration_ms: 2000, fps: 120, mode: step }',
        '      - timeline: { duration_ms: 2000, fps: 10 }'),
      expect: 'scenes.actions[2].timeline.fps 必须是 24~240 之间的整数',
    },
    {
      name: 'timeline-duration',
      yaml: base.replace('      - timeline: { duration_ms: 2000 }',
        '      - timeline: { duration_ms: 100 }'),
      expect: 'scenes.actions[2].timeline.duration_ms 必须是 200~120000 之间的整数',
    },
    {
      name: 'timeline-region',
      yaml: base.replace('    block_rows: 6', '    block_rows: 6\n    region: { x: 0, y: 0, w: 1.5, h: 1 }'),
      expect: 'temporal.timeline.region 必须是 0~1 的归一化区域且不越界',
    },
    {
      name: 'timeline-frequency',
      yaml: base.replace('    flicker_max_hz: 50', '    flicker_max_hz: 2'),
      expect: 'temporal.timeline 频率范围无效',
    },
    {
      name: 'timeline-config-fps',
      yaml: base.replace('    fps: 60', '    fps: 10'),
      expect: 'temporal.timeline.fps 必须是 24~240 之间的整数',
    },
    {
      name: 'timeline-config-mode',
      yaml: base.replace('    mode: raf', '    mode: fast'),
      expect: 'temporal.timeline.mode 只支持 raf、step 或 screencast',
    },
    {
      name: 'timeline-motion-filter',
      yaml: base.replace('    jitter_std: 4', '    jitter_std: 4\n    motion_filter: "abc"'),
      expect: 'temporal.timeline.motion_filter 必须是 true 或 false',
    },
    {
      name: 'timeline-drift-min-delta',
      yaml: base.replace('    jitter_std: 4', '    jitter_std: 4\n    drift_min_delta: 0'),
      expect: 'temporal.timeline.drift_min_delta 必须是 0~255 之间的正数',
    },
    {
      name: 'timeline-drift-min-r2',
      yaml: base.replace('    jitter_std: 4', '    jitter_std: 4\n    drift_min_r2: 1.5'),
      expect: 'temporal.timeline.drift_min_r2 必须在 0~1 之间',
    },
    {
      name: 'timeline-drift-scope',
      yaml: base.replace('    jitter_std: 4', '    jitter_std: 4\n    drift_scope: global'),
      expect: 'temporal.timeline.drift_scope 只支持 local 或 all',
    },
    {
      name: 'timeline-sub-block',
      yaml: base.replace('    jitter_std: 4', '    jitter_std: 4\n    sub_block: "abc"'),
      expect: 'temporal.timeline.sub_block 必须是 true 或 false',
    },
    {
      name: 'timeline-sub-block-amplitude',
      yaml: base.replace('    jitter_std: 4', '    jitter_std: 4\n    sub_block_min_amplitude: 0'),
      expect: 'temporal.timeline.sub_block_min_amplitude 必须是 0~255 之间的正数',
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

async function scenarioCleanup() {
  record('演示站点已停止', (await isPortOpen(sitePort)) === false);
}

async function main() {
  await rm(tempDir, { recursive: true, force: true });
  await mkdir(tempDir, { recursive: true });
  if (await isPortOpen(sitePort)) {
    throw new Error(`端口 ${sitePort} 已被占用；请先停止相关服务再跑验收`);
  }

  await scenarioFullRun();
  await scenarioReplayRun();
  await scenarioMotionFilter();
  await scenarioSubBlock();
  await scenarioRoi();
  await scenarioScriptedRun();
  await scenarioConfigErrors();
  await scenarioReplayConfigErrors();
  await scenarioScriptedConfigErrors();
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
  process.exitCode = 2;
});
