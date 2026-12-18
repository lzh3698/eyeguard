import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PNG } from 'pngjs';
import { compareImages, ImageSizeMismatchError } from '../src/diff/compare.js';

type Rgba = [number, number, number, number];

function writePng(file: string, width: number, height: number, colorAt: (x: number, y: number) => Rgba): void {
  const png = new PNG({ width, height });
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const offset = (y * width + x) * 4;
      const [r, g, b, a] = colorAt(x, y);
      png.data[offset] = r;
      png.data[offset + 1] = g;
      png.data[offset + 2] = b;
      png.data[offset + 3] = a;
    }
  }
  writeFileSync(file, PNG.sync.write(png));
}

const black: Rgba = [0, 0, 0, 255];
const red: Rgba = [255, 0, 0, 255];

test('图像比较：完全一致时 ratio 为 0 并写出差异图', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'eyeguard-diff-same-'));
  try {
    const baseline = path.join(dir, 'baseline.png');
    const current = path.join(dir, 'current.png');
    const diff = path.join(dir, 'nested', 'diff.png');
    writePng(baseline, 4, 4, () => black);
    writePng(current, 4, 4, () => black);

    const stats = await compareImages({
      baselinePath: baseline,
      currentPath: current,
      diffPath: diff,
      pixelmatchThreshold: 0.1,
      ignoreRegions: [],
    });

    assert.deepEqual(stats, {
      ratio: 0,
      diffPixels: 0,
      totalPixels: 16,
      ignoredPixels: 0,
      width: 4,
      height: 4,
    });
    assert.ok(existsSync(diff), '差异图应写入嵌套目录');
    const written = PNG.sync.read(await readFile(diff));
    assert.equal(written.width, 4);
    assert.equal(written.height, 4);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('图像比较：单个像素变化计入 diffPixels 与 ratio', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'eyeguard-diff-one-'));
  try {
    const baseline = path.join(dir, 'baseline.png');
    const current = path.join(dir, 'current.png');
    const diff = path.join(dir, 'diff.png');
    writePng(baseline, 4, 4, () => black);
    writePng(current, 4, 4, (x, y) => (x === 1 && y === 1 ? red : black));

    const stats = await compareImages({
      baselinePath: baseline,
      currentPath: current,
      diffPath: diff,
      pixelmatchThreshold: 0.1,
      ignoreRegions: [],
    });

    assert.equal(stats.diffPixels, 1);
    assert.equal(stats.totalPixels, 16);
    assert.equal(stats.ratio, 1 / 16);
    assert.equal(stats.ignoredPixels, 0);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('图像比较：忽略区域覆盖变化像素后不计入差异和分母', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'eyeguard-diff-ignore-'));
  try {
    const baseline = path.join(dir, 'baseline.png');
    const current = path.join(dir, 'current.png');
    const diff = path.join(dir, 'diff.png');
    writePng(baseline, 4, 4, () => black);
    writePng(current, 4, 4, (x, y) => (x === 1 && y === 1 ? red : black));

    const stats = await compareImages({
      baselinePath: baseline,
      currentPath: current,
      diffPath: diff,
      pixelmatchThreshold: 0.1,
      ignoreRegions: [{ name: 'changed', x: 1, y: 1, width: 1, height: 1 }],
    });

    assert.equal(stats.diffPixels, 0);
    assert.equal(stats.ignoredPixels, 1);
    assert.equal(stats.totalPixels, 15);
    assert.equal(stats.ratio, 0);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('图像比较：忽略区域越界裁剪、重叠不重复计数、全忽略时 ratio 为 0', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'eyeguard-diff-clip-'));
  try {
    const baseline = path.join(dir, 'baseline.png');
    const current = path.join(dir, 'current.png');
    const diff = path.join(dir, 'diff.png');
    writePng(baseline, 4, 4, () => black);
    writePng(current, 4, 4, () => red);

    const clipped = await compareImages({
      baselinePath: baseline,
      currentPath: current,
      diffPath: diff,
      pixelmatchThreshold: 0.1,
      ignoreRegions: [
        { x: -5, y: -5, width: 10, height: 10 },
        { x: 2, y: 2, width: 100, height: 100 },
      ],
    });
    assert.equal(clipped.ignoredPixels, 16);
    assert.equal(clipped.totalPixels, 0);
    assert.equal(clipped.ratio, 0);
    assert.equal(clipped.diffPixels, 0);

    const partial = await compareImages({
      baselinePath: baseline,
      currentPath: current,
      diffPath: diff,
      pixelmatchThreshold: 0.1,
      ignoreRegions: [
        { x: 2, y: 2, width: 100, height: 100 },
        { x: 2, y: 2, width: 1, height: 1 },
      ],
    });
    assert.equal(partial.ignoredPixels, 4);
    assert.equal(partial.totalPixels, 12);
    assert.ok(partial.diffPixels > 0);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('图像比较：仅宽度或仅高度不一致也抛出 ImageSizeMismatchError', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'eyeguard-diff-size-one-'));
  try {
    const baseline = path.join(dir, 'baseline.png');
    const current = path.join(dir, 'current.png');
    const diff = path.join(dir, 'diff.png');
    writePng(baseline, 4, 4, () => black);
    for (const [width, height] of [[5, 4], [4, 3]] as const) {
      writePng(current, width, height, () => black);
      await assert.rejects(
        compareImages({
          baselinePath: baseline,
          currentPath: current,
          diffPath: diff,
          pixelmatchThreshold: 0.1,
          ignoreRegions: [],
        }),
        (error: unknown) => {
          assert.ok(error instanceof ImageSizeMismatchError);
          assert.deepEqual(error.baselineSize, [4, 4]);
          assert.deepEqual(error.currentSize, [width, height]);
          return true;
        },
      );
    }
    assert.equal(existsSync(diff), false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('图像比较：差异图像素颜色固定为 diffColor [220,38,38]', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'eyeguard-diff-color-'));
  try {
    const baseline = path.join(dir, 'baseline.png');
    const current = path.join(dir, 'current.png');
    const diff = path.join(dir, 'diff.png');
    writePng(baseline, 4, 4, () => black);
    writePng(current, 4, 4, (x, y) => (x === 1 && y === 1 ? red : black));

    const stats = await compareImages({
      baselinePath: baseline,
      currentPath: current,
      diffPath: diff,
      pixelmatchThreshold: 0.1,
      ignoreRegions: [],
    });
    assert.equal(stats.diffPixels, 1);
    const written = PNG.sync.read(await readFile(diff));
    const offset = (1 * written.width + 1) * 4;
    assert.deepEqual(
      [written.data[offset], written.data[offset + 1], written.data[offset + 2], written.data[offset + 3]],
      [220, 38, 38, 255],
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('图像比较：抗锯齿像素在 includeAA=false 下不计入差异', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'eyeguard-diff-aa-'));
  try {
    const baseline = path.join(dir, 'baseline.png');
    const current = path.join(dir, 'current.png');
    const diff = path.join(dir, 'diff.png');
    // 8x8 对角线上一个黑色像素 + 相邻一条 128 灰阶“抗锯齿”像素，位移后
    // pixelmatch 仅把灰阶像素识别为 AA：includeAA=false 时 diffPixels 为 0，
    // includeAA=true 时会变成 15 个差异像素，用于锁定 includeAA 选项。
    writePng(baseline, 8, 8, (x, y) => {
      if (x === y + 1) return black;
      if (x === y) return [128, 128, 128, 255];
      return [255, 255, 255, 255];
    });
    writePng(current, 8, 8, (x, y) => {
      if (x === y) return black;
      if (x === y + 1) return [128, 128, 128, 255];
      return [255, 255, 255, 255];
    });

    const stats = await compareImages({
      baselinePath: baseline,
      currentPath: current,
      diffPath: diff,
      pixelmatchThreshold: 0.1,
      ignoreRegions: [],
    });
    assert.equal(stats.diffPixels, 0);
    assert.equal(stats.totalPixels, 64);
    assert.equal(stats.ratio, 0);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('图像比较：尺寸不一致抛出 ImageSizeMismatchError 且不写差异图', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'eyeguard-diff-size-'));
  try {
    const baseline = path.join(dir, 'baseline.png');
    const current = path.join(dir, 'current.png');
    const diff = path.join(dir, 'diff.png');
    writePng(baseline, 4, 4, () => black);
    writePng(current, 5, 3, () => black);

    await assert.rejects(
      compareImages({
        baselinePath: baseline,
        currentPath: current,
        diffPath: diff,
        pixelmatchThreshold: 0.1,
        ignoreRegions: [],
      }),
      (error: unknown) => {
        assert.ok(error instanceof ImageSizeMismatchError);
        assert.equal(error.name, 'ImageSizeMismatchError');
        assert.deepEqual(error.baselineSize, [4, 4]);
        assert.deepEqual(error.currentSize, [5, 3]);
        assert.match(error.message, /4x4/);
        assert.match(error.message, /5x3/);
        return true;
      },
    );
    assert.equal(existsSync(diff), false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
