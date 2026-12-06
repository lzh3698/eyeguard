import { spawnSync } from 'node:child_process';
import { access, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { detectTimeline, detectTimelineDetailed } from '../dist/temporal/flicker.js';
import { evaluateSceneVerdict } from '../dist/verdict/engine.js';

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

const CHROMA_DIRECTIONS = {
  // 等亮度红↔绿：R/G 按 299/587 反比互换时亮度不变，色度几乎只落在 Cr 轴
  'red-green': { ux: 0.0002, uy: 1 },
  // 等亮度蓝↔黄：黄(R=G=a) 与蓝(B≈7.77a) 亮度相等，色度主要落在 Cb 轴
  'blue-yellow': { ux: 0.987, uy: -0.16 },
};

function buildChromaFlickerRecords({ seed, fps, durationMs, noiseSigma, ampP2P, freqHz, phase, blocks, ux, uy }) {
  const frames = Math.round((durationMs / 1000) * fps);
  const dt = 1000 / fps;
  const rng = mulberry32(seed);
  const records = [];
  for (let frame = 0; frame < frames; frame += 1) {
    const t = frame * dt;
    const luma = [];
    const cb = [];
    const cr = [];
    const swing = (ampP2P / 2) * Math.sin((2 * Math.PI * freqHz * t) / 1000 + phase);
    for (let index = 0; index < COLS * ROWS; index += 1) {
      luma.push(Math.round((120 + gaussian(rng) * noiseSigma) * 100) / 100);
      const active = blocks.has(index);
      const cbValue = 128 + (active ? swing * ux : 0) + gaussian(rng) * noiseSigma;
      const crValue = 128 + (active ? swing * uy : 0) + gaussian(rng) * noiseSigma;
      cb.push(Math.round(cbValue * 100) / 100);
      cr.push(Math.round(crValue * 100) / 100);
    }
    records.push({ t, blocks: luma, chroma: { cb, cr } });
  }
  return records;
}

function buildChromaNormalRecords({ seed, fps, durationMs, noiseSigma, mode }) {
  const frames = Math.round((durationMs / 1000) * fps);
  const dt = 1000 / fps;
  const rng = mulberry32(seed);
  const records = [];
  for (let frame = 0; frame < frames; frame += 1) {
    const t = frame * dt;
    const luma = [];
    const cb = [];
    const cr = [];
    for (let index = 0; index < COLS * ROWS; index += 1) {
      const col = index % COLS;
      const row = Math.floor(index / COLS);
      let cbValue = 128;
      let crValue = 128;
      if (mode === 'gradient' || mode === 'gradient-noise') {
        cbValue += (col - COLS / 2) * 4 + (row - ROWS / 2) * 2;
        crValue += (col - COLS / 2) * -3 + (row - ROWS / 2) * 5;
      } else if (mode === 'cloud' || mode === 'cloud-noise') {
        cbValue += 20 * Math.sin((2 * Math.PI * 0.5 * t) / 1000 + col * 0.3);
        crValue += 20 * Math.cos((2 * Math.PI * 0.5 * t) / 1000 + row * 0.4);
      } else if (mode === 'warm-ramp') {
        crValue += 20 * (frame / frames);
      }
      luma.push(Math.round((120 + gaussian(rng) * noiseSigma) * 100) / 100);
      cb.push(Math.round((cbValue + gaussian(rng) * noiseSigma) * 100) / 100);
      cr.push(Math.round((crValue + gaussian(rng) * noiseSigma) * 100) / 100);
    }
    records.push({ t, blocks: luma, chroma: { cb, cr } });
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

function round2(value) {
  return Math.round(value * 100) / 100;
}

function buildSubBlockFlickerRecords({ seed, fps, durationMs, noiseSigma, amplitudeP2P, freqHz, phase, block }) {
  // 小块只占块内 1/4 面积：块均值仅分到 swing/4（<4 静默），子块极值承担全幅摆动
  const frames = Math.round((durationMs / 1000) * fps);
  const dt = 1000 / fps;
  const rng = mulberry32(seed);
  const records = [];
  for (let frame = 0; frame < frames; frame += 1) {
    const t = frame * dt;
    const swing = amplitudeP2P * (0.5 + 0.5 * Math.sin((2 * Math.PI * freqHz * t) / 1000 + phase));
    const blocks = [];
    const min = [];
    const max = [];
    for (let index = 0; index < COLS * ROWS; index += 1) {
      const active = index === block;
      const mean = 120 + (active ? swing / 4 : 0) + gaussian(rng) * noiseSigma;
      const subA = 120 + gaussian(rng) * noiseSigma;
      const subB = 120 + (active ? swing : 0) + gaussian(rng) * noiseSigma;
      blocks.push(round2(mean));
      min.push(round2(Math.min(subA, subB)));
      max.push(round2(Math.max(subA, subB)));
    }
    records.push({ t, blocks, sub: { min, max } });
  }
  return records;
}

function attachSubNoise(records, seed, noiseSigma) {
  const rng = mulberry32(seed);
  return records.map((record) => ({
    ...record,
    sub: {
      min: record.blocks.map((value) => round2(value - 6 + gaussian(rng) * noiseSigma)),
      max: record.blocks.map((value) => round2(value + 6 + gaussian(rng) * noiseSigma)),
    },
  }));
}

// 1D 复刻搬运方块（W96、步进 64px/帧）在 10×6 网格上的覆盖度序列：
// 块均值与子块极值取自同一几何覆盖，和真实页面采样同构
function buildSubMoverRecords({ seed, frames, noiseSigma, moverW, row }) {
  const rng = mulberry32(seed);
  const blockW = 1280 / COLS;
  const subW = blockW / 2;
  const step = 64;
  const delta = 60;
  const overlap = (a0, a1, b0, b1) => Math.max(0, Math.min(a1, b1) - Math.max(a0, b0));
  const records = [];
  for (let frame = 0; frame < frames; frame += 1) {
    const t = (frame / 60) * 1000;
    const x = ((frame * step) % (1280 + moverW)) - moverW;
    const blocks = [];
    const min = [];
    const max = [];
    for (let r = 0; r < ROWS; r += 1) {
      for (let c = 0; c < COLS; c += 1) {
        let value = 120 + gaussian(rng) * noiseSigma;
        let subMin = value;
        let subMax = value;
        if (r === row) {
          const bx0 = c * blockW;
          const cover = overlap(x, x + moverW, bx0, bx0 + blockW) / blockW;
          value += delta * cover;
          const c1 = overlap(x, x + moverW, bx0, bx0 + subW) / subW;
          const c2 = overlap(x, x + moverW, bx0 + subW, bx0 + blockW) / subW;
          subMin = 120 + delta * Math.min(c1, c2) + gaussian(rng) * noiseSigma;
          subMax = 120 + delta * Math.max(c1, c2) + gaussian(rng) * noiseSigma;
        }
        blocks.push(round2(value));
        min.push(round2(subMin));
        max.push(round2(subMax));
      }
    }
    records.push({ t, blocks, sub: { min, max } });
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
          // P5-6 参考：峰峰4 边界样本在自适应门限下的检出（声明线维持"不承诺"的判据）
          adaptiveDetected: amplitudeP2P === 4
            ? detectInjected(runDetector(records, 120, { adaptiveThreshold: true }), 'flicker', blocks)
            : undefined,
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
        suppressed: defaultRun.suppressed,
        suppressionDetails: defaultRun.suppressions.length,
        escalated: defaultRun.suppressions.filter((item) => item.escalate).length,
        reasons: [...new Set(defaultRun.suppressions.map((item) => item.reason))],
      });
    }
  }
  const chromaFlickerCases = [];
  const chromaFreqList = [3, 8, 20];
  const chromaAmpList = [6, 12, 20];
  const chromaNoiseList = [0, 1, 2];
  const chromaDirections = ['red-green', 'blue-yellow'];
  let chromaIndex = 0;
  for (const direction of chromaDirections) {
    for (const freqHz of chromaFreqList) {
      for (const amplitudeP2P of chromaAmpList) {
        for (const noiseSigma of chromaNoiseList) {
          const patternName = patternNames[chromaIndex % patternNames.length];
          const seed = 6000 + chromaIndex * 19;
          chromaIndex += 1;
          const blocks = patterns[patternName];
          const records = buildChromaFlickerRecords({
            seed,
            fps: 120,
            durationMs: 3000,
            noiseSigma,
            ampP2P: amplitudeP2P,
            freqHz,
            phase: mulberry32(seed)() * Math.PI * 2,
            blocks,
            ...CHROMA_DIRECTIONS[direction],
          });
          const anomalies = runDetector(records, 120, { channels: 'luma_chroma' });
          chromaFlickerCases.push({
            direction,
            freqHz,
            amplitudeP2P,
            noiseSigma,
            pattern: patternName,
            detected: detectInjected(anomalies, 'color_flicker', blocks),
            lumaDetected: detectInjected(anomalies, 'flicker', blocks),
          });
        }
      }
    }
  }
  const chromaNormalCases = [];
  const chromaNormalSpecs = [
    { mode: 'gradient', noiseSigma: 0 },
    { mode: 'gradient-noise', noiseSigma: 2 },
    { mode: 'cloud', noiseSigma: 0 },
    { mode: 'cloud-noise', noiseSigma: 2 },
    { mode: 'warm-ramp', noiseSigma: 1 },
    { mode: 'noise', noiseSigma: 2 },
  ];
  chromaNormalSpecs.forEach((spec, index) => {
    const records = buildChromaNormalRecords({
      seed: 7000 + index * 41,
      fps: 60,
      durationMs: 2000,
      noiseSigma: spec.noiseSigma,
      mode: spec.mode,
    });
    const anomalies = runDetector(records, 60, { channels: 'luma_chroma' });
    chromaNormalCases.push({
      mode: spec.mode,
      noiseSigma: spec.noiseSigma,
      anomalies: anomalies.map((item) => item.kind),
      falsePositive: anomalies.some((item) => item.kind === 'color_flicker'),
    });
  });
  // P5-6 自适应阈值对照组（自适应开启）：噪声零误报 / 既有检出不损失 / 强噪声抖动抑制
  const adaptiveNoiseCases = [];
  const adaptiveNoiseSpecs = [
    { kind: 'static', noiseSigma: 2 },
    { kind: 'static', noiseSigma: 3 },
    { kind: 'ramp', noiseSigma: 2 },
    { kind: 'ramp', noiseSigma: 3 },
    { kind: 'slow', noiseSigma: 2 },
    { kind: 'slow', noiseSigma: 3 },
  ];
  adaptiveNoiseSpecs.forEach((spec, index) => {
    for (let trial = 0; trial < 2; trial += 1) {
      const records = buildRecords({
        seed: 8000 + index * 37 + trial * 101,
        fps: 60,
        durationMs: 2000,
        noiseSigma: spec.noiseSigma,
        waveform: null,
        normal: spec.kind,
      });
      const fixedRun = runDetectorDetailed(records, 60);
      const adaptiveRun = runDetectorDetailed(records, 60, { adaptiveThreshold: true });
      adaptiveNoiseCases.push({
        kind: spec.kind,
        noiseSigma: spec.noiseSigma,
        trial,
        fixedFalsePositive: fixedRun.anomalies.length > 0,
        adaptiveFalsePositive: adaptiveRun.anomalies.length > 0,
        fixed: fixedRun.adaptive,
        adaptive: adaptiveRun.adaptive,
      });
    }
  });
  const adaptiveSignalCases = [];
  for (let index = 0; index < 6; index += 1) {
    const amplitudeP2P = [6, 8, 12][index % 3];
    const noiseSigma = [2, 3][Math.floor(index / 3)];
    const patternName = patternNames[index % patternNames.length];
    const freqHz = [3, 8, 20][(index + 1) % 3];
    const seed = 8100 + index * 29;
    const blocks = patterns[patternName];
    const records = buildRecords({
      seed,
      fps: 120,
      durationMs: 3000,
      noiseSigma,
      waveform: { type: 'flicker', blocks, amplitudeP2P, freqHz, phase: mulberry32(seed)() * Math.PI * 2 },
    });
    adaptiveSignalCases.push({
      amplitudeP2P,
      noiseSigma,
      freqHz,
      pattern: patternName,
      fixedDetected: detectInjected(runDetector(records, 120), 'flicker', blocks),
      adaptiveDetected: detectInjected(runDetector(records, 120, { adaptiveThreshold: true }), 'flicker', blocks),
    });
  }
  const adaptiveSuppressionCases = [];
  for (const noiseSigma of [4, 5, 6]) {
    const records = buildRecords({
      seed: 8300 + noiseSigma * 37,
      fps: 60,
      durationMs: 2000,
      noiseSigma,
      waveform: null,
      normal: 'static',
    });
    adaptiveSuppressionCases.push({
      noiseSigma,
      fixedAlerts: runDetector(records, 60, { motionFilter: false }).length,
      adaptiveAlerts: runDetector(records, 60, { motionFilter: false, adaptiveThreshold: true }).length,
    });
  }
  // P5-3 亚块灵敏度：块均值静默（<4）的小块闪烁由子块极值通路检出；噪声与运动零新增。
  // 1/4 面积泄漏使块均值 = 子块极值/4，故确定性渲染（无采样噪声）下静默窗口约为子块 8~15；
  // 幅度取 11~13 并让均值保持 ≤3.25，叠加噪声后窗口会收窄，见 README 非覆盖说明
  const subFlickerCases = [];
  const subAmpList = [11, 12, 13];
  const subFreqList = [3, 5, 8, 12, 20];
  subFreqList.forEach((freqHz, freqIndex) => {
    subAmpList.forEach((amplitudeP2P, ampIndex) => {
      const seed = 8400 + freqIndex * 131 + ampIndex * 29;
      const noiseSigma = 0;
      const block = 33;
      const records = buildSubBlockFlickerRecords({
        seed,
        fps: 60,
        durationMs: 2500,
        noiseSigma,
        amplitudeP2P,
        freqHz,
        phase: mulberry32(seed)() * Math.PI * 2,
        block,
      });
      const off = runDetector(records, 60);
      const on = runDetector(records, 60, { subBlock: true });
      subFlickerCases.push({
        freqHz,
        amplitudeP2P,
        noiseSigma,
        offAlerts: off.length,
        detected: on.some((item) => item.kind === 'flicker'
          && item.description.includes('子块极值')
          && item.region
          && item.region.row * COLS + item.region.col === block),
        meanAlerts: on.filter((item) => item.kind === 'flicker' && !item.description.includes('子块极值')).length,
      });
    });
  });
  const subNoiseCases = [];
  const subNoiseSpecs = [
    { kind: 'static', noiseSigma: 2 },
    { kind: 'static', noiseSigma: 3 },
    { kind: 'ramp', noiseSigma: 2 },
    { kind: 'ramp', noiseSigma: 3 },
    { kind: 'slow', noiseSigma: 2 },
    { kind: 'slow', noiseSigma: 3 },
  ];
  subNoiseSpecs.forEach((spec, index) => {
    const seed = 8600 + index * 53;
    const base = buildRecords({
      seed,
      fps: 60,
      durationMs: 2000,
      noiseSigma: spec.noiseSigma,
      waveform: null,
      normal: spec.kind,
    });
    const records = attachSubNoise(base, seed + 1, spec.noiseSigma);
    const off = runDetector(records, 60);
    const on = runDetector(records, 60, { subBlock: true });
    subNoiseCases.push({
      kind: spec.kind,
      noiseSigma: spec.noiseSigma,
      subAlerts: on.filter((item) => item.description.includes('子块极值')).length,
      totalOff: off.length,
      totalOn: on.length,
    });
  });
  const subMotionCases = [];
  for (const seed of [11, 12, 13]) {
    const records = buildSubMoverRecords({ seed, frames: 150, noiseSigma: 0.5, moverW: 96, row: 3 });
    const off = runDetectorDetailed(records, 60);
    const on = runDetectorDetailed(records, 60, { subBlock: true });
    subMotionCases.push({
      seed,
      offAlerts: off.anomalies.length,
      alerts: on.anomalies.length,
      suppressed: on.suppressed,
      suppressionDetails: on.suppressions.length,
      escalated: on.suppressions.filter((item) => item.escalate).length,
      reasons: [...new Set(on.suppressions.map((item) => item.reason))],
    });
  }
  // L1-2：在运动方块旁构造单帧真实脉冲，验证被抑制候选的升级判据
  const suppressionDefectCases = [];
  for (const [label, pulseAmplitude] of [['weak', 40], ['strong', 80]]) {
    const records = buildSubMoverRecords({ seed: 21, frames: 150, noiseSigma: 0.5, moverW: 96, row: 3 });
    records[30].blocks[2 * COLS + 4] = round2(records[30].blocks[2 * COLS + 4] + pulseAmplitude);
    const result = runDetectorDetailed(records, 60);
    const escalatedCandidates = result.suppressions.filter((item) => item.escalate);
    suppressionDefectCases.push({
      label,
      pulseAmplitude,
      alerts: result.anomalies.length,
      suppressed: result.suppressed,
      suppressionDetails: result.suppressions.length,
      escalated: escalatedCandidates.length,
      target: escalatedCandidates.find((item) => item.col === 4 && item.row === 2),
    });
  }
  const subGuardCases = [];
  ['single', 'block2x2', 'single'].forEach((patternName, index) => {
    const seed = 8700 + index * 17;
    const blocks = patterns[patternName];
    const records = buildRecords({
      seed,
      fps: 120,
      durationMs: 3000,
      noiseSigma: 1,
      waveform: { type: 'flicker', blocks, amplitudeP2P: 12, freqHz: [8, 12, 20][index], phase: mulberry32(seed)() * Math.PI * 2 },
    });
    const on = runDetector(records, 120, { subBlock: true });
    subGuardCases.push({
      pattern: patternName,
      meanDetected: on.some((item) => item.kind === 'flicker'
        && !item.description.includes('子块极值')
        && item.region
        && blocks.has(item.region.row * COLS + item.region.col)),
      subAlerts: on.filter((item) => item.description.includes('子块极值')).length,
    });
  });
  return {
    flickerCases, jitterCases, stutterCases, normalCases,
    driftLocalCases, driftReferenceCases, driftGlobalCases,
    chromaFlickerCases, chromaNormalCases,
    adaptiveNoiseCases, adaptiveSignalCases, adaptiveSuppressionCases,
    subFlickerCases, subNoiseCases, subMotionCases, subGuardCases,
    suppressionDefectCases,
  };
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
    chromaFlickerCases, chromaNormalCases,
    adaptiveNoiseCases, adaptiveSignalCases, adaptiveSuppressionCases,
    subFlickerCases, subNoiseCases, subMotionCases, subGuardCases,
    suppressionDefectCases,
  } = calibrationDataset();
  const flickerClaim = flickerCases.filter((item) => item.amplitudeP2P >= 6 && item.noiseSigma <= 2);
  const flickerAmp8 = flickerCases.filter((item) => item.amplitudeP2P >= 8);
  const flickerAmp4 = flickerCases.filter((item) => item.amplitudeP2P === 4);
  const jitterClaim = jitterCases.filter((item) => item.noiseSigma <= 1);
  const jitterHighAmpNoise = jitterCases.filter((item) => item.amplitudeP2P >= 15);
  const chromaClaim = chromaFlickerCases.filter((item) => item.amplitudeP2P >= 6 && item.noiseSigma <= 2);

  const summary = {
    schema_version: 'eyguard.calibration/1',
    thresholds: THRESHOLDS,
    grid: { cols: COLS, rows: ROWS },
    totals: {
      samples: flickerCases.length + jitterCases.length + stutterCases.length + normalCases.length
        + driftLocalCases.length + driftReferenceCases.length + driftGlobalCases.length
        + chromaFlickerCases.length + chromaNormalCases.length
        + adaptiveNoiseCases.length + adaptiveSignalCases.length + adaptiveSuppressionCases.length
        + subFlickerCases.length + subNoiseCases.length + subMotionCases.length + subGuardCases.length,
      flickerCases: flickerCases.length,
      jitterCases: jitterCases.length,
      stutterCases: stutterCases.length,
      normalCases: normalCases.length,
      driftLocalCases: driftLocalCases.length,
      driftReferenceCases: driftReferenceCases.length,
      driftGlobalCases: driftGlobalCases.length,
      chromaFlickerCases: chromaFlickerCases.length,
      chromaNormalCases: chromaNormalCases.length,
      adaptiveNoiseCases: adaptiveNoiseCases.length,
      adaptiveSignalCases: adaptiveSignalCases.length,
      adaptiveSuppressionCases: adaptiveSuppressionCases.length,
      subFlickerCases: subFlickerCases.length,
      subNoiseCases: subNoiseCases.length,
      subMotionCases: subMotionCases.length,
      subGuardCases: subGuardCases.length,
    },
    rates: {
      flickerAmpGe6: rate(flickerClaim),
      flickerAmpGe8: rate(flickerAmp8),
      flickerAmp4: rate(flickerAmp4),
      jitter: rate(jitterClaim),
      stutter: rate(stutterCases),
      normalFalsePositive: rate(normalCases, 'falsePositive'),
      driftLocal: rate(driftLocalCases),
      driftGlobalDefaultSuppressed: rate(driftGlobalCases, 'defaultSuppressed'),
      driftGlobalScopeAll: rate(driftGlobalCases, 'scopeAllDetected'),
      chromaAmpGe6: rate(chromaClaim),
      chromaAmp6: rate(chromaFlickerCases.filter((item) => item.amplitudeP2P === 6)),
      chromaNormalFalsePositive: rate(chromaNormalCases, 'falsePositive'),
      adaptiveNoiseFalsePositive: rate(adaptiveNoiseCases, 'adaptiveFalsePositive'),
      adaptiveSignalRetention: rate(adaptiveSignalCases, 'adaptiveDetected'),
      subFlicker: rate(subFlickerCases),
    },
    flickerCases,
    jitterCases,
    stutterCases,
    normalCases,
    driftLocalCases,
    driftReferenceCases,
    driftGlobalCases,
    chromaFlickerCases,
    chromaNormalCases,
    adaptiveNoiseCases,
    adaptiveSignalCases,
    adaptiveSuppressionCases,
    subFlickerCases,
    subNoiseCases,
    subMotionCases,
    subGuardCases,
  };
  await mkdir(tempDir, { recursive: true });
  await writeFile(path.join(tempDir, 'calibration.json'), JSON.stringify(summary, null, 2), 'utf8');

  const artifact = JSON.parse(await readFile(path.join(tempDir, 'calibration.json'), 'utf8'));
  record('校准产物落盘', artifact.schema_version === 'eyguard.calibration/1', String(artifact.schema_version));
  record('合成样本口径',
    artifact.totals.samples === 105 + 9 + 3 + 11 + 18 + 2 + 6 + 54 + 6 + 12 + 6 + 3 + 15 + 6 + 3 + 3,
    `用例 ${artifact.totals.samples}（flicker ${artifact.totals.flickerCases} / jitter ${artifact.totals.jitterCases} / stutter ${artifact.totals.stutterCases} / 正常 ${artifact.totals.normalCases} / 漂移局部 ${artifact.totals.driftLocalCases} / 漂移参考 ${artifact.totals.driftReferenceCases} / 漂移全局 ${artifact.totals.driftGlobalCases} / 色闪 ${artifact.totals.chromaFlickerCases} / 正常彩色 ${artifact.totals.chromaNormalCases} / 自适应噪声 ${artifact.totals.adaptiveNoiseCases} / 自适应信号 ${artifact.totals.adaptiveSignalCases} / 自适应抑制 ${artifact.totals.adaptiveSuppressionCases} / 亚块闪烁 ${artifact.totals.subFlickerCases} / 亚块噪声 ${artifact.totals.subNoiseCases} / 亚块运动 ${artifact.totals.subMotionCases} / 亚块守卫 ${artifact.totals.subGuardCases}）`);

  record('闪烁检出率（峰峰≥6 且 σ≤2）', rate(flickerClaim) >= 0.95, formatRate(flickerClaim));
  record('闪烁检出率（峰峰≥8）', rate(flickerAmp8) >= 0.95, formatRate(flickerAmp8));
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

  // P5-1 采样器改为 Y/Cb/Cr 单次读取后，亮度通道既有数字必须逐项不变（84/84、63/63、14/21、0/11）
  record('亮度通道数字不漂移',
    flickerClaim.filter((item) => item.detected).length === 84
    && flickerAmp8.filter((item) => item.detected).length === 63
    && flickerAmp4.filter((item) => item.detected).length === 14
    && normalCases.filter((item) => item.falsePositive).length === 0
    && stutterCases.filter((item) => item.detected).length === 3,
    `峰峰≥6 ${flickerClaim.filter((item) => item.detected).length}/84、峰峰≥8 ${flickerAmp8.filter((item) => item.detected).length}/63、峰峰4 ${flickerAmp4.filter((item) => item.detected).length}/21、正常误报 ${normalCases.filter((item) => item.falsePositive).length}/11、卡顿 ${stutterCases.filter((item) => item.detected).length}/3`);

  // P5-6 自适应阈值：噪声零误报、既有检出不损失、强噪声抖动抑制，effective 门限可解释
  const adaptiveNoiseFp = adaptiveNoiseCases.filter((item) => item.adaptiveFalsePositive).length;
  record('自适应阈值噪声零误报（σ2/σ3）', adaptiveNoiseFp === 0,
    `${adaptiveNoiseFp}/${adaptiveNoiseCases.length}（固定门限 ${adaptiveNoiseCases.filter((item) => item.fixedFalsePositive).length}/${adaptiveNoiseCases.length}）`);
  const adaptiveSignalLost = adaptiveSignalCases.filter((item) => item.fixedDetected && !item.adaptiveDetected);
  record('自适应阈值不损失既有检出（峰峰≥6 于 σ2/σ3）', adaptiveSignalLost.length === 0,
    adaptiveSignalCases.map((item) => `峰${item.amplitudeP2P}/σ${item.noiseSigma}/${item.pattern}:${item.adaptiveDetected ? '检出' : '未检出'}`).join(' '));
  record('自适应阈值强噪声抖动抑制（motion_filter=false）',
    adaptiveSuppressionCases.every((item) => item.fixedAlerts > 0 && item.adaptiveAlerts < item.fixedAlerts),
    adaptiveSuppressionCases.map((item) => `σ${item.noiseSigma}: ${item.fixedAlerts}→${item.adaptiveAlerts}`).join('；'));
  const adaptiveNoiseSample = adaptiveNoiseCases.find((item) => item.noiseSigma === 3);
  record('自适应 effective 门限生效与可解释',
    Boolean(adaptiveNoiseSample)
    && adaptiveNoiseSample.adaptive.enabled === true
    && adaptiveNoiseSample.adaptive.noiseFloor >= 2.2
    && adaptiveNoiseSample.adaptive.noiseFloor <= 3.8
    && adaptiveNoiseSample.adaptive.effectiveMinAmplitude >= 6.6
    && adaptiveNoiseSample.adaptive.effectiveMinAmplitude <= 11.4
    && adaptiveNoiseSample.adaptive.effectiveJitterStd === adaptiveNoiseSample.adaptive.effectiveMinAmplitude
    && adaptiveNoiseSample.fixed.enabled === false
    && adaptiveNoiseSample.fixed.effectiveMinAmplitude === THRESHOLDS.flickerMinAmplitude
    && adaptiveNoiseSample.fixed.effectiveJitterStd === THRESHOLDS.jitterStd,
    adaptiveNoiseSample
      ? `σ3 noiseFloor=${adaptiveNoiseSample.adaptive.noiseFloor}、有效幅度/抖动 ${adaptiveNoiseSample.adaptive.effectiveMinAmplitude}/${adaptiveNoiseSample.adaptive.effectiveJitterStd}；关闭时 ${adaptiveNoiseSample.fixed.effectiveMinAmplitude}/${adaptiveNoiseSample.fixed.effectiveJitterStd}`
      : '缺少 σ3 噪声样本');
  record('峰峰4 自适应参考（声明线维持不承诺）', true,
    `自适应关闭 ${flickerAmp4.filter((item) => item.detected).length}/21；开启 ${flickerAmp4.filter((item) => item.adaptiveDetected).length}/21`);

  // P5-3 亚块灵敏度：块均值静默的小块闪烁由子块极值通路检出，噪声/运动零新增，默认关闭不变
  record('亚块闪烁检出率（子块极值≥11，块均值<4）', rate(subFlickerCases) >= 0.9, formatRate(subFlickerCases));
  record('亚块默认关闭不新增告警', subFlickerCases.every((item) => item.offAlerts === 0),
    subFlickerCases.map((item) => `峰${item.amplitudeP2P}/${item.freqHz}Hz:${item.offAlerts}`).join(' '));
  const subNoiseFp = subNoiseCases.filter((item) => item.subAlerts > 0).length;
  record('亚块噪声零误报（σ2/σ3）', subNoiseFp === 0,
    `${subNoiseFp}/${subNoiseCases.length}（${subNoiseCases.map((item) => `${item.kind}/σ${item.noiseSigma}`).join(' ')}）`);
  record('亚块开关不改变既有块均值告警',
    subNoiseCases.every((item) => item.totalOn === item.totalOff)
    && subGuardCases.every((item) => item.meanDetected && item.subAlerts === 0),
    subGuardCases.map((item) => `${item.pattern}:${item.meanDetected ? '检出' : '未检出'}/sub${item.subAlerts}`).join(' '));
  record('亚块与运动过滤共存（mover 型）',
    subMotionCases.every((item) => item.offAlerts === 0 && item.alerts === 0 && item.suppressed >= 1),
    subMotionCases.map((item) => `seed${item.seed}: ${item.alerts}告警/${item.suppressed}过滤`).join('；'));

  // L1-2 抑制升级：每次抑制都要有明细和原因；合法运动/全局慢变不升级；显著高于同因典型的候选升级
  record('抑制明细与计数一致（mover）',
    subMotionCases.every((item) => item.suppressionDetails === item.suppressed
      && item.reasons.length > 0 && item.reasons.every((reason) => reason === 'motion_propagation')),
    subMotionCases.map((item) => `seed${item.seed}: ${item.suppressionDetails}/${item.suppressed} ${item.reasons.join(',')}`).join('；'));
  record('合法运动不触发抑制升级',
    subMotionCases.every((item) => item.escalated === 0),
    subMotionCases.map((item) => `seed${item.seed}: 升级${item.escalated}`).join('；'));
  record('抑制明细与计数一致（全局慢变）',
    driftGlobalCases.every((item) => item.suppressionDetails === item.suppressed
      && item.reasons.includes('global_drift') && item.escalated === 0),
    driftGlobalCases.map((item) => `${item.ratePerSec}/s σ${item.noiseSigma}: ${item.suppressionDetails}项 ${item.reasons.join(',')} 升级${item.escalated}`).join('；'));
  const weakPulse = suppressionDefectCases.find((item) => item.label === 'weak');
  const strongPulse = suppressionDefectCases.find((item) => item.label === 'strong');
  record('抑制升级：显著高于同因典型的脉冲升级',
    strongPulse.alerts === 0
    && strongPulse.suppressionDetails === strongPulse.suppressed
    && strongPulse.escalated === 1
    && strongPulse.target?.reason === 'motion_propagation'
    && String(strongPulse.target?.detail ?? '').includes('倍'),
    JSON.stringify(strongPulse.target ?? null));
  record('抑制升级：幅度接近典型的脉冲不误升级',
    weakPulse.alerts === 0 && weakPulse.escalated === 0
    && weakPulse.suppressionDetails === weakPulse.suppressed,
    JSON.stringify({ escalated: weakPulse.escalated, target: weakPulse.target ?? null }));

  const verdictInput = (suppression) => ({
    checks: [],
    capture: { consoleErrors: [], pageErrors: [], networkFailures: [] },
    diff: { status: 'not_applicable' },
    baseline: { status: 'not_applicable' },
    gate: { allowUnknown: false, requireAllChecksCompiled: true },
    consoleErrorsEnabled: true,
    networkFailuresEnabled: true,
    visualTimeline: { status: 'checked', anomalies: [], suppression },
  });
  const escalatedVerdict = evaluateSceneVerdict(verdictInput({
    total: 11,
    escalated: 1,
    byReason: { motion_propagation: 11 },
    candidates: [{
      kind: 'jitter', col: 4, row: 2, frameStart: 30, frameEnd: 31,
      amplitude: 83.2, reason: 'motion_propagation', escalate: true,
      detail: '运动传播抑制；幅度为同因候选中位 42.7 的 1.9 倍',
    }],
  }));
  const quietVerdict = evaluateSceneVerdict(verdictInput({
    total: 10, escalated: 0, byReason: { motion_propagation: 10 }, candidates: [],
  }));
  record('抑制升级进入场景结论',
    escalatedVerdict.verdict === 'needs_review'
    && escalatedVerdict.reasons.some((reason) => reason.includes('视觉时序抑制升级')),
    JSON.stringify(escalatedVerdict));
  record('无抑制升级不改变场景结论', quietVerdict.verdict === 'pass', JSON.stringify(quietVerdict));

  record('色闪检出率（色差峰峰≥6 且 σ≤2）', rate(chromaClaim) >= 0.9, formatRate(chromaClaim));
  record('色闪分幅度检出率', true,
    [6, 12, 20].map((amp) => `峰峰${amp}: ${formatRate(chromaFlickerCases.filter((item) => item.amplitudeP2P === amp))}`).join('；'));
  record('色闪分方向检出率', true,
    Object.keys(CHROMA_DIRECTIONS).map((direction) => `${direction}: ${formatRate(chromaFlickerCases.filter((item) => item.direction === direction))}`).join('；'));
  record('色闪频率与亮度通道正交', true,
    `亮度 flicker 误报 ${chromaFlickerCases.filter((item) => item.lumaDetected).length}/${chromaFlickerCases.length}`);
  record('正常彩色样本误报率', rate(chromaNormalCases, 'falsePositive') <= 0.05,
    `${chromaNormalCases.filter((item) => item.falsePositive).length}/${chromaNormalCases.length}（${(rate(chromaNormalCases, 'falsePositive') * 100).toFixed(1)}%，${chromaNormalCases.map((item) => `${item.mode}${item.falsePositive ? `→${item.anomalies.join(',')}` : ''}`).join(' ')}）`);

  // L1 采样守卫：不足必须给出原因，覆盖不全必须显式注记；正常路径检测数字不受影响
  const threeFrame = runDetectorDetailed(
    buildRecords({ seed: 9101, fps: 60, durationMs: 50, noiseSigma: 0 }),
    60,
    { mode: 'screencast' },
  );
  const oneFrame = runDetectorDetailed(
    buildRecords({ seed: 9102, fps: 1, durationMs: 500, noiseSigma: 0 }),
    1,
    { mode: 'screencast' },
  );
  const lowFps = runDetectorDetailed(
    buildRecords({ seed: 9103, fps: 14.5, durationMs: 1000, noiseSigma: 0 }),
    14.5,
    { flickerMaxHz: 12 },
  );
  const defaultBand = runDetectorDetailed(
    buildRecords({ seed: 9104, fps: 60, durationMs: 2000, noiseSigma: 0 }),
    60,
  );
  const noisyAdaptive = runDetectorDetailed(
    buildRecords({ seed: 9105, fps: 60, durationMs: 3000, noiseSigma: 6 }),
    60,
    { adaptiveThreshold: true },
  );
  record('采样守卫：帧数不足不静默', threeFrame.sampling.sufficient === false
    && String(threeFrame.sampling.reason ?? '').includes('帧数不足'),
  JSON.stringify(threeFrame.sampling));
  record('采样守卫：静态单帧不静默', oneFrame.sampling.sufficient === false
    && String(oneFrame.sampling.reason ?? '').includes('静态页'),
  JSON.stringify(oneFrame.sampling));
  record('采样守卫：低帧率覆盖注记', lowFps.sampling.sufficient === true
    && lowFps.sampling.complete === false
    && lowFps.sampling.coveredMaxHz < 12
    && String(lowFps.sampling.coverageNote ?? '').includes('12'),
  JSON.stringify(lowFps.sampling));
  record('采样守卫：默认 60fps 声明覆盖注记', defaultBand.sampling.sufficient === true
    && defaultBand.sampling.complete === false
    && String(defaultBand.sampling.coverageNote ?? '').includes('50'),
  JSON.stringify(defaultBand.sampling));
  record('采样守卫：噪声底抬高门限不静默', noisyAdaptive.sampling.sufficient === false
    && String(noisyAdaptive.sampling.reason ?? '').includes('噪声底'),
  JSON.stringify({ sampling: noisyAdaptive.sampling, adaptive: noisyAdaptive.adaptive }));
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
  # CI 虚拟化 runner 的 screencast 出帧带突发与长停顿（实测均帧率 17.1~25.9fps，
  # 2026-12-04 一度低至 14.3fps：2.5s 仅 37 帧）。6Hz 周期 167ms，长停顿跨过
  # 一整个周期后线性插值失效，FFT 功率占比跌破 0.3 被误分 jitter 并遭运动过滤
  #（CI 症状：0 条 flicker、suppressed=10）。3Hz 为检测器支持的最低频，周期 333ms，
  # 在上述帧率下 ≥4 样本/周期；场景时长由 2.5s 加长到 4s（约 12 个周期），
  # 突发停顿只污染其中 1~2 个周期，功率占比余量更大，作为端到端锚点
  - name: flicker-3hz
    actions:
      - goto: /?bug=flicker&hz=3
      - wait_ms: 500
      - timeline: { duration_ms: 4000 }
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
  const flicker = (result.scenes ?? []).find((scene) => scene.name === 'flicker-3hz');
  const normal = (result.scenes ?? []).find((scene) => scene.name === 'normal');
  const flickerAnomalies = (flicker?.visualTimeline?.anomalies ?? []).filter((item) => item.kind === 'flicker');
  record('端到端闪烁检出', flickerAnomalies.length >= 1
    && flickerAnomalies.every((item) => (item.frequencyHz ?? 0) >= 2 && (item.frequencyHz ?? 0) <= 4),
  `${JSON.stringify(flickerAnomalies.map((item) => item.frequencyHz))} frames=${flicker?.visualTimeline?.frames} fps=${flicker?.visualTimeline?.fps} suppressed=${flicker?.visualTimeline?.suppressed}`);
  record('端到端正常页零误报', (normal?.visualTimeline?.anomalies ?? []).length === 0
    && normal?.visualTimeline?.status === 'unknown', String(normal?.verdict));
  record('端到端正常页采样不足需复核', normal?.verdict === 'needs_review'
    && (normal?.reasons ?? []).some((reason) => reason.includes('视觉时序采样不足')),
  `${normal?.verdict}/${tail(normal?.visualTimeline?.reason ?? '', 120)}`);
  const timelineArtifact = JSON.parse(await readFile(
    path.join(tempDir, '.eyeguard', 'runs', created[0], 'scenes', 'flicker-3hz', 'timeline.json'),
    'utf8',
  ));
  const adaptiveRun = (timelineArtifact.runs ?? [])[0];
  record('端到端 timeline 产物记录自适应门限',
    timelineArtifact.thresholds?.adaptive_threshold === false
    && adaptiveRun?.adaptive?.enabled === false
    && adaptiveRun?.adaptive?.effectiveMinAmplitude === 4
    && adaptiveRun?.adaptive?.effectiveJitterStd === 4,
    JSON.stringify({ adaptive_threshold: timelineArtifact.thresholds?.adaptive_threshold, run: adaptiveRun?.adaptive ?? null }));
  record('端到端 timeline 产物记录亚块门限',
    timelineArtifact.thresholds?.sub_block === false
    && timelineArtifact.thresholds?.sub_block_min_amplitude === 8,
    JSON.stringify({
      sub_block: timelineArtifact.thresholds?.sub_block,
      sub_block_min_amplitude: timelineArtifact.thresholds?.sub_block_min_amplitude,
    }));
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
