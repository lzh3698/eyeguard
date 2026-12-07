import test from 'node:test';
import assert from 'node:assert/strict';

import { detectTimeline, detectTimelineDetailed, evaluateTimelineSampling } from '../src/temporal/flicker.js';

function sineRecords(fps: number, seconds: number, hz: number, amplitude: number) {
  const count = Math.round(fps * seconds);
  return Array.from({ length: count }, (_, index) => {
    const t = (index * 1000) / fps;
    return { t, blocks: [100 + amplitude * Math.sin((2 * Math.PI * hz * t) / 1000)] };
  });
}

const baseDetectInput = {
  cols: 1,
  rows: 1,
  mode: 'raf' as const,
  expectedFps: 60,
  flickerMinHz: 8,
  flickerMaxHz: 12,
  flickerMinAmplitude: 8,
  flickerMinCycles: 3,
  jitterStd: 4,
  motionFilter: false,
};

test('evaluateTimelineSampling：帧数不足、静态 screencast 与时长不足给出原因', () => {
  const sparse = evaluateTimelineSampling({
    records: [{ t: 0, blocks: [0] }, { t: 16, blocks: [0] }, { t: 32, blocks: [0] }],
    mode: 'raf',
    expectedFps: 60,
    flickerMinHz: 8,
    flickerMaxHz: 12,
    flickerMinCycles: 3,
  });
  assert.equal(sparse.sufficient, false);
  assert.match(sparse.reason ?? '', /采样帧数不足/);

  const single = evaluateTimelineSampling({
    records: [{ t: 0, blocks: [0] }],
    mode: 'screencast',
    expectedFps: 60,
    flickerMinHz: 8,
    flickerMaxHz: 12,
    flickerMinCycles: 3,
  });
  assert.equal(single.sufficient, false);
  assert.match(single.reason ?? '', /静态页仅 1 帧/);

  const short = evaluateTimelineSampling({
    records: Array.from({ length: 20 }, (_, index) => ({ t: index * 10, blocks: [0] })),
    mode: 'raf',
    expectedFps: 100,
    flickerMinHz: 8,
    flickerMaxHz: 12,
    flickerMinCycles: 3,
  });
  assert.equal(short.sufficient, false);
  assert.match(short.reason ?? '', /时长 .* 不足以覆盖/);
});

test('evaluateTimelineSampling：60fps 完整覆盖 8~12Hz', () => {
  const info = evaluateTimelineSampling({
    records: sineRecords(60, 2, 10, 20),
    mode: 'raf',
    expectedFps: 60,
    flickerMinHz: 8,
    flickerMaxHz: 12,
    flickerMinCycles: 3,
  });
  assert.equal(info.sufficient, true);
  assert.equal(info.complete, true);
  assert.equal(info.reason, undefined);
  assert.equal(info.coverageNote, undefined);
  assert.ok(info.effectiveFps >= 59);
});

test('evaluateTimelineSampling：低帧率只覆盖部分频带时给出注记', () => {
  const info = evaluateTimelineSampling({
    records: sineRecords(24, 2, 10, 20),
    mode: 'raf',
    expectedFps: 60,
    flickerMinHz: 8,
    flickerMaxHz: 12,
    flickerMinCycles: 3,
  });
  assert.equal(info.sufficient, true);
  assert.equal(info.complete, false);
  assert.match(info.coverageNote ?? '', /仅覆盖/);
});

test('detectTimelineDetailed：10Hz 块闪烁被检出', () => {
  const output = detectTimelineDetailed({
    ...baseDetectInput,
    records: sineRecords(120, 2, 10, 20),
  });
  assert.ok(output.anomalies.some((item) => item.kind === 'flicker'));
  assert.equal(output.sampling.sufficient, true);
  const anomaly = output.anomalies.find((item) => item.kind === 'flicker');
  assert.ok((anomaly?.amplitude ?? 0) >= 8);
  assert.ok((anomaly?.frequencyHz ?? 0) > 7 && (anomaly?.frequencyHz ?? 0) < 13);
});

test('detectTimelineDetailed：采样不足时不输出闪烁结论', () => {
  const output = detectTimelineDetailed({
    ...baseDetectInput,
    records: sineRecords(60, 0.05, 10, 40),
  });
  assert.equal(output.sampling.sufficient, false);
  assert.equal(output.anomalies.length, 0);
});

test('detectTimelineDetailed：线性漂移被单独标记', () => {
  const records = Array.from({ length: 120 }, (_, index) => ({
    t: (index * 1000) / 60,
    blocks: [index * 1.5],
  }));
  const output = detectTimelineDetailed({
    ...baseDetectInput,
    flickerMinAmplitude: 500,
    records,
    driftMinDelta: 20,
    driftMinRsquared: 0.9,
    driftScope: 'all',
  });
  assert.ok(output.anomalies.some((item) => item.kind === 'drift'));
});

test('detectTimeline 与 detectTimelineDetailed 的异常清单一致', () => {
  const records = sineRecords(120, 2, 10, 20);
  const detailed = detectTimelineDetailed({ ...baseDetectInput, records });
  const plain = detectTimeline({ ...baseDetectInput, records });
  assert.deepEqual(plain, detailed.anomalies);
});

test('detectTimelineDetailed：色度通道周期性闪烁单独标记', () => {
  const fps = 120;
  const count = fps * 2;
  const records = Array.from({ length: count }, (_, index) => {
    const t = (index * 1000) / fps;
    const wave = 20 * Math.sin((2 * Math.PI * 10 * t) / 1000);
    return { t, blocks: [100], chroma: { cb: [128 + wave], cr: [128] } };
  });
  const output = detectTimelineDetailed({
    ...baseDetectInput,
    channels: 'luma_chroma',
    records,
  });
  assert.ok(output.anomalies.some((item) => item.kind === 'color_flicker'));
  const anomaly = output.anomalies.find((item) => item.kind === 'color_flicker');
  assert.ok((anomaly?.amplitude ?? 0) >= 8);
});

test('detectTimelineDetailed：子块极值闪烁可检出且不重复块均值', () => {
  const fps = 120;
  const count = fps * 2;
  const records = Array.from({ length: count }, (_, index) => {
    const t = (index * 1000) / fps;
    const wave = 20 * Math.sin((2 * Math.PI * 10 * t) / 1000);
    return { t, blocks: [100], sub: { min: [60], max: [140 + wave] } };
  });
  const output = detectTimelineDetailed({
    ...baseDetectInput,
    records,
    motionFilter: false,
    subBlock: true,
    subBlockMinAmplitude: 8,
  });
  const flicker = output.anomalies.find((item) => item.kind === 'flicker');
  assert.ok(flicker);
  assert.match(flicker?.description ?? '', /子块极值/);
});

test('detectTimelineDetailed：噪声自适应抬高门限时显式标记采样不足', () => {
  const records = Array.from({ length: 60 }, (_, index) => ({
    t: (index * 1000) / 60,
    blocks: [index % 2 === 0 ? 0 : 100],
  }));
  const output = detectTimelineDetailed({
    ...baseDetectInput,
    records,
    adaptiveThreshold: true,
    flickerMinAmplitude: 1,
  });
  assert.equal(output.adaptive.enabled, true);
  assert.ok(output.adaptive.effectiveMinAmplitude > 8);
  assert.equal(output.sampling.sufficient, false);
  assert.match(output.sampling.reason ?? '', /噪声底/);
});

test('detectTimelineDetailed：单块全局漂移按 local 口径抑制并计入 suppression', () => {
  const records = Array.from({ length: 120 }, (_, index) => ({
    t: (index * 1000) / 60,
    blocks: [index * 1.5],
  }));
  const output = detectTimelineDetailed({
    ...baseDetectInput,
    flickerMinAmplitude: 500,
    records,
    driftMinDelta: 20,
    driftMinRsquared: 0.9,
    driftScope: 'local',
  });
  assert.equal(output.anomalies.some((item) => item.kind === 'drift'), false);
  assert.ok(output.suppressed >= 1);
  assert.ok(output.suppressions.some((item) => item.reason === 'global_drift'));
});
