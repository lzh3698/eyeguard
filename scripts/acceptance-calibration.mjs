import { spawnSync } from 'node:child_process';
import { access, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { detectTimeline, detectTimelineDetailed } from '../dist/temporal/flicker.js';

const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const cli = path.join(root, 'dist', 'cli', 'index.js');
const tempDir = path.join(root, '.tmp', 'acceptance-calibration');
const sitePort = 5223;

const COLS = 10;
const ROWS = 6;
const THRESHOLDS = {
  flickerMinHz: 3,
  flickerMaxHz: 50,
  flickerMinAmplitude: 4,
  flickerMinCycles: 2,
  jitterStd: 4,
  driftMinDelta: 10,
  driftMinRsquared: 0.6,
  driftScope: 'local',
};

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

function mulberry32(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function gaussian(rng) {
  const u = Math.max(rng(), 1e-9);
  const v = rng();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

function buildRecords({ seed, fps, durationMs, noiseSigma, waveform, normal }) {
  const frames = Math.round((durationMs / 1000) * fps);
  const dt = 1000 / fps;
  const rng = mulberry32(seed);
  const records = [];
  for (let frame = 0; frame < frames; frame += 1) {
    const t = frame * dt;
    const blocks = [];
    for (let index = 0; index < COLS * ROWS; index += 1) {
      let value = 120;
      if (normal === 'ramp') value += 20 * (frame / frames);
      if (normal === 'slow') value += 10 * Math.sin((2 * Math.PI * 0.5 * t) / 1000);
      if (waveform && waveform.blocks.has(index)) {
        if (waveform.type === 'flicker') {
          value += (waveform.amplitudeP2P / 2) * Math.sin((2 * Math.PI * waveform.freqHz * t) / 1000 + waveform.phase);
        } else if (waveform.type === 'pulse' && frame === waveform.atFrame) {
          value += waveform.amplitudeP2P;
        } else if (waveform.type === 'drift') {
          value += waveform.ratePerSec * (t / 1000);
        }
      }
      value += gaussian(rng) * noiseSigma;
      blocks.push(Math.round(value * 100) / 100);
    }
    records.push({ t, blocks });
  }
  return records;
}

function buildStutterRecords({ seed, fps, durationMs, ratio, gapMs }) {
  const frames = Math.round((durationMs / 1000) * fps);
  const dt = 1000 / fps;
  const rng = mulberry32(seed);
  const records = [];
  let t = 0;
  for (let frame = 0; frame < frames; frame += 1) {
    if (frame > 0) t += rng() < ratio ? gapMs : dt;
    const blocks = [];
    for (let index = 0; index < COLS * ROWS; index += 1) blocks.push(120);
    records.push({ t, blocks });
  }
  return records;
}

function runDetector(records, fps, overrides = {}) {
  return detectTimeline({
    records,
    cols: COLS,
    rows: ROWS,
    mode: 'raf',
    expectedFps: fps,
    ...THRESHOLDS,
    ...overrides,
  });
}

function runDetectorDetailed(records, fps, overrides = {}) {
  return detectTimelineDetailed({
    records,
    cols: COLS,
    rows: ROWS,
    mode: 'raf',
    expectedFps: fps,
    ...THRESHOLDS,
    ...overrides,
  });
}

function detectInjectedDrift(anomalies, injectedBlocks) {
  return anomalies.some((item) => item.kind === 'drift'
    && item.region
    && injectedBlocks.has(item.region.row * COLS + item.region.col));
}

function detectInjected(anomalies, kind, injectedBlocks) {
  return anomalies.some((item) => item.kind === kind
    && item.region
    && injectedBlocks.has(item.region.row * COLS + item.region.col));
}

const patterns = {
  single: new Set([33]),
  block2x2: new Set([22, 23, 32, 33]),
  row: new Set(Array.from({ length: COLS }, (_, col) => 10 + col)),
};
const patternNames = ['single', 'block2x2', 'row'];

function calibrationDataset() {
  const flickerCases = [];
  const freqList = [3, 5, 8, 12, 20, 30, 45];
  const ampList = [4, 6, 8, 12, 20];
  const noiseList = [0, 1, 2];
  let caseIndex = 0;
  for (const freqHz of freqList) {
    for (const amplitudeP2P of ampList) {
      for (const noiseSigma of noiseList) {
        const patternName = patternNames[caseIndex % patternNames.length];
        const seed = 1000 + caseIndex * 17;
        caseIndex += 1;
        const blocks = patterns[patternName];
        const records = buildRecords({
          seed,
          fps: 120,
          durationMs: 3000,
          noiseSigma,
          waveform: { type: 'flicker', blocks, amplitudeP2P, freqHz, phase: mulberry32(seed)() * Math.PI * 2 },
        });
        const anomalies = runDetector(records, 120);
        flickerCases.push({
          freqHz,
          amplitudeP2P,
          noiseSigma,
          pattern: patternName,
          detected: detectInjected(anomalies, 'flicker', blocks),
        });
      }
    }
  }
  const jitterCases = [];
  let pulseIndex = 0;
  for (const amplitudeP2P of [8, 15, 30]) {
    for (const noiseSigma of [0, 1, 2]) {
      const seed = 2000 + pulseIndex * 23;
      pulseIndex += 1;
      const rng = mulberry32(seed);
      const atFrame = 30 + Math.floor(rng() * 60);
      const blocks = new Set([33]);
      const records = buildRecords({
        seed,
        fps: 60,
        durationMs: 2000,
        noiseSigma,
        waveform: { type: 'pulse', blocks, amplitudeP2P, atFrame },
      });
      const anomalies = runDetector(records, 60);
      jitterCases.push({ amplitudeP2P, noiseSigma, atFrame, detected: detectInjected(anomalies, 'jitter', blocks) });
    }
  }
  const stutterCases = [];
  const stutterParams = [
    { ratio: 0.08, gapMs: 50 },
    { ratio: 0.1, gapMs: 60 },
    { ratio: 0.15, gapMs: 80 },
  ];
  stutterParams.forEach((params, index) => {
    const records = buildStutterRecords({ seed: 3000 + index * 31, fps: 60, durationMs: 3000, ...params });
    const anomalies = runDetector(records, 60);
    stutterCases.push({ ...params, detected: anomalies.some((item) => item.kind === 'stutter') });
  });
  const normalCases = [];
  const normalSpecs = [
    { kind: 'static', noiseSigma: 0 },
    { kind: 'static', noiseSigma: 1 },
    { kind: 'static', noiseSigma: 2 },
    { kind: 'ramp', noiseSigma: 0 },
    { kind: 'ramp', noiseSigma: 1 },
    { kind: 'ramp', noiseSigma: 2 },
    { kind: 'slow', noiseSigma: 0 },
    { kind: 'slow', noiseSigma: 1 },
    { kind: 'slow', noiseSigma: 2 },
    { kind: 'noise', noiseSigma: 1 },
    { kind: 'noise', noiseSigma: 2 },
  ];
  normalSpecs.forEach((spec, index) => {
    const records = buildRecords({
      seed: 4000 + index * 37,
      fps: 60,
      durationMs: 2000,
      noiseSigma: spec.noiseSigma,
      waveform: null,
      normal: spec.kind,
    });
    const anomalies = runDetector(records, 60);
    normalCases.push({
      kind: spec.kind,
      noiseSigma: spec.noiseSigma,
      anomalies: anomalies.map((item) => item.kind),
      falsePositive: anomalies.length > 0,
    });
  });

  const driftPatterns = {
    single: patterns.single,
    block2x2: patterns.block2x2,
    row: patterns.row,
    all: new Set(Array.from({ length: COLS * ROWS }, (_, index) => index)),
  };
  const driftLocalCases = [];
  const driftReferenceCases = [];
  const driftGlobalCases = [];
  let driftSeed = 5000;
  const buildDrift = (blocks, ratePerSec, noiseSigma) => buildRecords({
    seed: driftSeed,
    fps: 60,
    durationMs: 2000,
    noiseSigma,
    waveform: { type: 'drift', blocks, ratePerSec },
  });
  for (const patternName of ['single', 'block2x2', 'row']) {
    for (const ratePerSec of [12, 20, 40]) {
      for (const noiseSigma of [0, 2]) {
        driftSeed += 17;
        const blocks = driftPatterns[patternName];
        const anomalies = runDetector(buildDrift(blocks, ratePerSec, noiseSigma), 60);
        driftLocalCases.push({
          pattern: patternName,
          ratePerSec,
          noiseSigma,
          detected: detectInjectedDrift(anomalies, blocks),
        });
      }
    }
  }
  for (const noiseSigma of [0, 2]) {
    driftSeed += 17;
    const blocks = driftPatterns.single;
    const anomalies = runDetector(buildDrift(blocks, 8, noiseSigma), 60);
    driftReferenceCases.push({ ratePerSec: 8, noiseSigma, detected: detectInjectedDrift(anomalies, blocks) });
  }
  for (const ratePerSec of [12, 20, 40]) {
    for (const noiseSigma of [0, 2]) {
      driftSeed += 17;
      const blocks = driftPatterns.all;
      const records = buildDrift(blocks, ratePerSec, noiseSigma);
      const defaultRun = runDetectorDetailed(records, 60);
      const scopeAllRun = runDetector(records, 60, { driftScope: 'all' });
      driftGlobalCases.push({
        ratePerSec,
        noiseSigma,
        defaultSuppressed: defaultRun.anomalies.filter((item) => item.kind === 'drift').length === 0
          && defaultRun.suppressed >= 1,
        scopeAllDetected: detectInjectedDrift(scopeAllRun, blocks),
      });
    }
  }
  return { flickerCases, jitterCases, stutterCases, normalCases, driftLocalCases, driftReferenceCases, driftGlobalCases };
}

function rate(list, field = 'detected') {
  if (list.length === 0) return 0;
  return list.filter((item) => item[field]).length / list.length;
}

function formatRate(list) {
  const passed = list.filter((item) => item.detected).length;
  return `${passed}/${list.length}（${(rate(list) * 100).toFixed(1)}%）`;
}

async function scenarioCalibration() {
  const {
    flickerCases, jitterCases, stutterCases, normalCases,
    driftLocalCases, driftReferenceCases, driftGlobalCases,
  } = calibrationDataset();
  const flickerClaim = flickerCases.filter((item) => item.amplitudeP2P >= 6 && item.noiseSigma <= 2);
  const jitterClaim = jitterCases.filter((item) => item.noiseSigma <= 1);
  const jitterHighAmpNoise = jitterCases.filter((item) => item.amplitudeP2P >= 15);

  const summary = {
    schema_version: 'eyguard.calibration/1',
    thresholds: THRESHOLDS,
    grid: { cols: COLS, rows: ROWS },
    totals: {
      samples: flickerCases.length + jitterCases.length + stutterCases.length + normalCases.length
        + driftLocalCases.length + driftReferenceCases.length + driftGlobalCases.length,
      flickerCases: flickerCases.length,
      jitterCases: jitterCases.length,
      stutterCases: stutterCases.length,
      normalCases: normalCases.length,
      driftLocalCases: driftLocalCases.length,
      driftReferenceCases: driftReferenceCases.length,
      driftGlobalCases: driftGlobalCases.length,
    },
    rates: {
      flickerAmpGe6: rate(flickerClaim),
      flickerAmpGe8: rate(flickerCases.filter((item) => item.amplitudeP2P >= 8)),
      flickerAmp4: rate(flickerCases.filter((item) => item.amplitudeP2P === 4)),
      jitter: rate(jitterClaim),
      stutter: rate(stutterCases),
      normalFalsePositive: rate(normalCases, 'falsePositive'),
      driftLocal: rate(driftLocalCases),
      driftGlobalDefaultSuppressed: rate(driftGlobalCases, 'defaultSuppressed'),
      driftGlobalScopeAll: rate(driftGlobalCases, 'scopeAllDetected'),
    },
    flickerCases,
    jitterCases,
    stutterCases,
    normalCases,
    driftLocalCases,
    driftReferenceCases,
    driftGlobalCases,
  };
  await mkdir(tempDir, { recursive: true });
  await writeFile(path.join(tempDir, 'calibration.json'), JSON.stringify(summary, null, 2), 'utf8');

  const artifact = JSON.parse(await readFile(path.join(tempDir, 'calibration.json'), 'utf8'));
  record('校准产物落盘', artifact.schema_version === 'eyguard.calibration/1', String(artifact.schema_version));
  record('合成样本口径',
    artifact.totals.samples === 105 + 9 + 3 + 11 + 18 + 2 + 6,
    `用例 ${artifact.totals.samples}（flicker ${artifact.totals.flickerCases} / jitter ${artifact.totals.jitterCases} / stutter ${artifact.totals.stutterCases} / 正常 ${artifact.totals.normalCases} / 漂移局部 ${artifact.totals.driftLocalCases} / 漂移参考 ${artifact.totals.driftReferenceCases} / 漂移全局 ${artifact.totals.driftGlobalCases}）`);

  record('闪烁检出率（峰峰≥6 且 σ≤2）', rate(flickerClaim) >= 0.95, formatRate(flickerClaim));
  record('闪烁检出率（峰峰≥8）', rate(flickerCases.filter((item) => item.amplitudeP2P >= 8)) >= 0.95,
    formatRate(flickerCases.filter((item) => item.amplitudeP2P >= 8)));
  record('闪烁分幅度检出率', true,
    [4, 6, 8, 12, 20].map((amp) => `峰峰${amp}: ${formatRate(flickerCases.filter((item) => item.amplitudeP2P === amp))}`).join('；'));
  record('单帧抖动检出率', rate(jitterClaim) >= 0.9, formatRate(jitterClaim));
  record('单帧抖动参考（幅度≥15 含 σ2）', true, formatRate(jitterHighAmpNoise));
  record('卡顿检出率', rate(stutterCases) >= 0.9, formatRate(stutterCases));
  record('正常样本误报率', rate(normalCases, 'falsePositive') <= 0.05,
    `${normalCases.filter((item) => item.falsePositive).length}/${normalCases.length}（${(rate(normalCases, 'falsePositive') * 100).toFixed(1)}%）`);
  record('正常样本覆盖', normalCases.length >= 10
    && normalCases.every((item) => item.noiseSigma <= 2), normalCases.map((item) => `${item.kind}/σ${item.noiseSigma}`).join(' '));
  record('局部漂移检出率（≥12/秒）', rate(driftLocalCases) >= 0.9, formatRate(driftLocalCases));
  record('漂移分速率参考', true, [8, 12, 20, 40].map((ratePerSec) => {
    const cases = [...driftLocalCases, ...driftReferenceCases].filter((item) => item.ratePerSec === ratePerSec);
    return `${ratePerSec}/秒: ${formatRate(cases)}`;
  }).join('；'));
  record('全局漂移默认抑制', rate(driftGlobalCases, 'defaultSuppressed') >= 0.95,
    `${driftGlobalCases.filter((item) => item.defaultSuppressed).length}/${driftGlobalCases.length}`);
  record('全局漂移 drift_scope=all 检出率', rate(driftGlobalCases, 'scopeAllDetected') >= 0.9,
    formatRate(driftGlobalCases.map((item) => ({ detected: item.scopeAllDetected }))));
}

function anchorConfigYaml(project) {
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
temporal:
  timeline:
    mode: screencast
    duration_ms: 2500
    block_cols: 10
    block_rows: 6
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
        expr: "document.title.includes('网页')"
        description: "通用网页已渲染"
      - type: deterministic
        text: "无控制台 error"
      - type: deterministic
        text: "无资源 404"
  - name: flicker-6hz
    actions:
      - goto: /?bug=flicker&hz=6
      - wait_ms: 500
      - timeline: { duration_ms: 2500 }
      - screenshot: final
    checks:
      - type: deterministic
        expr: "document.title.includes('网页')"
        description: "通用网页已渲染"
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

async function scenarioEndToEndAnchor() {
  const project = 'acceptance-calibration';
  const config = path.join(tempDir, 'anchor.yaml');
  await writeFile(config, anchorConfigYaml(project), 'utf8');
  const before = new Set(await listRunDirs());
  const proc = runCli(['run', project, '--config', config], 300000);
  const after = await listRunDirs();
  const created = after.filter((name) => !before.has(name));
  if (created.length !== 1) {
    record('端到端锚点运行目录', false, `新增 ${created.length} 个目录；stderr=${tail(proc.stderr)}`);
    return;
  }
  const result = JSON.parse(await readFile(path.join(tempDir, '.eyeguard', 'runs', created[0], 'result.json'), 'utf8'));
  const flicker = (result.scenes ?? []).find((scene) => scene.name === 'flicker-6hz');
  const normal = (result.scenes ?? []).find((scene) => scene.name === 'normal');
  const flickerAnomalies = (flicker?.visualTimeline?.anomalies ?? []).filter((item) => item.kind === 'flicker');
  record('端到端闪烁检出', flickerAnomalies.length >= 1
    && flickerAnomalies.every((item) => (item.frequencyHz ?? 0) >= 5 && (item.frequencyHz ?? 0) <= 7),
  `${JSON.stringify(flickerAnomalies.map((item) => item.frequencyHz))} frames=${flicker?.visualTimeline?.frames} fps=${flicker?.visualTimeline?.fps} suppressed=${flicker?.visualTimeline?.suppressed}`);
  record('端到端正常页零误报', normal?.verdict === 'pass'
    && (normal?.visualTimeline?.anomalies ?? []).length === 0, String(normal?.verdict));
  record('端到端结论', proc.status === 1 && result.verdict === 'needs_review',
    `status=${proc.status} verdict=${result.verdict}`);
}

async function main() {
  await rm(tempDir, { recursive: true, force: true });
  await mkdir(tempDir, { recursive: true });
  if (await isPortOpen(sitePort)) {
    throw new Error(`端口 ${sitePort} 已被占用；请先停止相关服务再跑验收`);
  }

  await scenarioCalibration();
  await scenarioEndToEndAnchor();
  await sleep(500);
  record('演示站点已停止', (await isPortOpen(sitePort)) === false);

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
