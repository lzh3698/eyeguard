import test from 'node:test';
import assert from 'node:assert/strict';
import { PNG } from 'pngjs';

import { analyzeFrames } from '../src/temporal/detector.js';
import type { TemporalFrame } from '../src/types.js';

function frameBuffer(
  width: number,
  height: number,
  pixel: (x: number, y: number) => [number, number, number, number],
): Buffer {
  const png = new PNG({ width, height });
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const [r, g, b, a] = pixel(x, y);
      const offset = (width * y + x) * 4;
      png.data[offset] = r;
      png.data[offset + 1] = g;
      png.data[offset + 2] = b;
      png.data[offset + 3] = a;
    }
  }
  return PNG.sync.write(png);
}

function frames(count: number): TemporalFrame[] {
  return Array.from({ length: count }, (_, index) => ({
    index: index + 1,
    timestampMs: index * 16,
    image: `frame-${index + 1}.png`,
  }));
}

const black = (): [number, number, number, number] => [0, 0, 0, 255];
const white = (): [number, number, number, number] => [255, 255, 255, 255];

test('analyzeFrames：不足两帧或无法解码时报错', () => {
  assert.match(analyzeFrames({ index: 1, frames: frames(1), buffers: [], threshold: 0.2 }).error ?? '', /不足 2 帧/);
  const result = analyzeFrames({ index: 1, frames: frames(2), buffers: [Buffer.from('nope'), Buffer.from('nope')], threshold: 0.2 });
  assert.match(result.error ?? '', /无法解码/);
});

test('analyzeFrames：尺寸不一致时报错', () => {
  const result = analyzeFrames({
    index: 2,
    frames: frames(2),
    buffers: [frameBuffer(16, 16, black), frameBuffer(8, 8, black)],
    threshold: 0.2,
  });
  assert.match(result.error ?? '', /尺寸与前帧不一致/);
});

test('analyzeFrames：相同帧没有异常', () => {
  const buffer = frameBuffer(16, 16, black);
  const result = analyzeFrames({ index: 1, frames: frames(2), buffers: [buffer, buffer], threshold: 0.2 });
  assert.ok(result.sample);
  assert.deepEqual(result.sample.anomalies, []);
  assert.match(result.sample.summary, /未发现帧间异常/);
});

test('analyzeFrames：整屏突变与闪白', () => {
  const result = analyzeFrames({
    index: 1,
    frames: frames(2),
    buffers: [frameBuffer(16, 16, black), frameBuffer(16, 16, white)],
    threshold: 0.2,
  });
  assert.ok(result.sample);
  const kinds = result.sample.anomalies.map((item) => item.kind);
  assert.ok(kinds.includes('sudden_change'));
  assert.ok(kinds.includes('flash_white'));
  const sudden = result.sample.anomalies.find((item) => item.kind === 'sudden_change');
  assert.equal(sudden?.severity, 'high');
  assert.match(result.sample.summary, /发现 \d+ 个帧间异常/);
});

test('analyzeFrames：闪黑与纯色块', () => {
  const gradient = frameBuffer(32, 32, (x, y) => [x * 8, y * 8, (x + y) * 4, 255]);
  const result = analyzeFrames({
    index: 1,
    frames: frames(2),
    buffers: [gradient, frameBuffer(32, 32, black)],
    threshold: 0.9,
  });
  assert.ok(result.sample);
  const kinds = result.sample.anomalies.map((item) => item.kind);
  assert.ok(kinds.includes('flash_black'));
  assert.ok(kinds.includes('solid_frame'));
});

test('analyzeFrames：局部变化给区域坐标', () => {
  const result = analyzeFrames({
    index: 1,
    frames: frames(2),
    buffers: [
      frameBuffer(64, 64, black),
      frameBuffer(64, 64, (x, y) => (x < 16 && y < 16 ? white() : black())),
    ],
    threshold: 0.3,
  });
  assert.ok(result.sample);
  const local = result.sample.anomalies.find((item) => item.kind === 'local_change');
  assert.ok(local);
  assert.deepEqual(local?.region, { col: 0, row: 0 });
  assert.equal(local?.severity, 'medium');
});

test('analyzeFrames：异常数量上限为 12', () => {
  const buffers: Buffer[] = [frameBuffer(16, 16, black)];
  for (let index = 0; index < 20; index += 1) {
    buffers.push(frameBuffer(16, 16, index % 2 === 0 ? white : black));
  }
  const result = analyzeFrames({ index: 1, frames: frames(buffers.length), buffers, threshold: 0.2 });
  assert.ok(result.sample);
  assert.ok(result.sample.anomalies.length <= 12);
});
