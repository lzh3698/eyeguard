import test from 'node:test';
import assert from 'node:assert/strict';

import { resampleUniform, spectralPeak } from '../src/temporal/fft.js';

test('resampleUniform：少于两个点、非法采样率或上限返回空数组', () => {
  assert.deepEqual(resampleUniform([], 10, 10), []);
  assert.deepEqual(resampleUniform([{ t: 0, value: 1 }], 10, 10), []);
  assert.deepEqual(resampleUniform([{ t: 0, value: 0 }, { t: 100, value: 1 }], 0, 10), []);
  assert.deepEqual(resampleUniform([{ t: 0, value: 0 }, { t: 100, value: 1 }], 10, 0), []);
});

test('resampleUniform：端点与线性插值', () => {
  const points = [
    { t: 0, value: 0 },
    { t: 100, value: 10 },
  ];
  assert.deepEqual(resampleUniform(points, 10, 10), [0, 10]);
  assert.deepEqual(resampleUniform(points, 20, 10), [0, 5, 10]);
});

test('resampleUniform：重复时间戳不产生 NaN', () => {
  const points = [
    { t: 0, value: 3 },
    { t: 0, value: 3 },
    { t: 10, value: 9 },
  ];
  const values = resampleUniform(points, 100, 4);
  assert.equal(values.length, 2);
  assert.ok(values.every((value) => Number.isFinite(value)));
});

test('spectralPeak：识别 10Hz 正弦', () => {
  const sampleRate = 120;
  const samples = Array.from({ length: 120 }, (_, index) => Math.sin((2 * Math.PI * 10 * index) / sampleRate));
  const peak = spectralPeak(samples, sampleRate, 8, 12);
  assert.ok(peak);
  assert.ok(Math.abs(peak.frequencyHz - 10) < 0.6, `frequency=${peak.frequencyHz}`);
  assert.ok(peak.amplitude > 0.7, `amplitude=${peak.amplitude}`);
  assert.ok(peak.powerRatio > 0 && peak.powerRatio <= 1.5, `powerRatio=${peak.powerRatio}`);
});

test('spectralPeak：样本不足、常量序列与越界频带返回 null', () => {
  assert.equal(spectralPeak(Array.from({ length: 10 }, () => 1), 60, 1, 10), null);
  assert.equal(spectralPeak(Array.from({ length: 64 }, () => 5), 60, 1, 10), null);
  const sine = Array.from({ length: 64 }, (_, index) => Math.sin((2 * Math.PI * 10 * index) / 120));
  assert.equal(spectralPeak(sine, 120, 70, 71), null);
});

test('spectralPeak：低采样率仍能归一化功率占比', () => {
  const sampleRate = 24;
  const samples = Array.from({ length: 24 }, (_, index) => Math.sin((2 * Math.PI * 3 * index) / sampleRate));
  const peak = spectralPeak(samples, sampleRate, 2, 4);
  assert.ok(peak);
  assert.ok(Math.abs(peak.frequencyHz - 3) < 0.8, `frequency=${peak.frequencyHz}`);
});
