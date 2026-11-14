import { readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { PNG } from 'pngjs';
import pixelmatch from 'pixelmatch';
import type { IgnoreRegion } from '../types.js';

export interface CompareOptions {
  baselinePath: string;
  currentPath: string;
  diffPath: string;
  pixelmatchThreshold: number;
  ignoreRegions: IgnoreRegion[];
}

export interface CompareStats {
  ratio: number;
  diffPixels: number;
  totalPixels: number;
  ignoredPixels: number;
  width: number;
  height: number;
}

export class ImageSizeMismatchError extends Error {
  readonly baselineSize: [number, number];
  readonly currentSize: [number, number];

  constructor(baselineSize: [number, number], currentSize: [number, number]) {
    super(`基线尺寸 ${baselineSize[0]}x${baselineSize[1]} 与当前截图 ${currentSize[0]}x${currentSize[1]} 不一致`);
    this.name = 'ImageSizeMismatchError';
    this.baselineSize = baselineSize;
    this.currentSize = currentSize;
  }
}

function buildIgnoreMask(regions: IgnoreRegion[], width: number, height: number): Uint8Array {
  const mask = new Uint8Array(width * height);
  for (const region of regions) {
    const x1 = Math.max(0, Math.min(width, region.x));
    const y1 = Math.max(0, Math.min(height, region.y));
    const x2 = Math.max(0, Math.min(width, region.x + region.width));
    const y2 = Math.max(0, Math.min(height, region.y + region.height));
    for (let y = y1; y < y2; y += 1) {
      const row = y * width;
      for (let x = x1; x < x2; x += 1) {
        mask[row + x] = 1;
      }
    }
  }
  return mask;
}

export async function compareImages(options: CompareOptions): Promise<CompareStats> {
  const [baselineBuffer, currentBuffer] = await Promise.all([
    readFile(options.baselinePath),
    readFile(options.currentPath),
  ]);
  const baseline = PNG.sync.read(baselineBuffer);
  const current = PNG.sync.read(currentBuffer);

  if (baseline.width !== current.width || baseline.height !== current.height) {
    throw new ImageSizeMismatchError(
      [baseline.width, baseline.height],
      [current.width, current.height],
    );
  }

  const { width, height } = baseline;
  const mask = buildIgnoreMask(options.ignoreRegions, width, height);
  let ignoredPixels = 0;
  for (let i = 0; i < mask.length; i += 1) {
    if (mask[i] === 1) ignoredPixels += 1;
  }

  const baselineData = new Uint8Array(baseline.data);
  const currentData = new Uint8Array(current.data);
  for (let i = 0; i < mask.length; i += 1) {
    if (mask[i] !== 1) continue;
    const offset = i * 4;
    baselineData[offset] = 255;
    baselineData[offset + 1] = 255;
    baselineData[offset + 2] = 255;
    baselineData[offset + 3] = 255;
    currentData[offset] = 255;
    currentData[offset + 1] = 255;
    currentData[offset + 2] = 255;
    currentData[offset + 3] = 255;
  }

  const diffData = new Uint8Array(width * height * 4);
  const diffPixels = pixelmatch(baselineData, currentData, diffData, width, height, {
    threshold: options.pixelmatchThreshold,
    includeAA: false,
    alpha: 0.35,
    diffColor: [220, 38, 38],
  });

  const totalPixels = width * height - ignoredPixels;
  const ratio = totalPixels > 0 ? diffPixels / totalPixels : 0;

  const diffPng = new PNG({ width, height });
  diffPng.data = Buffer.from(diffData);
  await mkdir(path.dirname(options.diffPath), { recursive: true });
  await writeFile(options.diffPath, PNG.sync.write(diffPng));

  return {
    ratio,
    diffPixels,
    totalPixels,
    ignoredPixels,
    width,
    height,
  };
}
