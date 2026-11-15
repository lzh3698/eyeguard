import type { Page } from 'playwright';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { TemporalFrame } from '../types.js';
import { ensureDir, relativeTo } from '../util.js';

export interface FrameSampleInput {
  page: Page;
  count: number;
  intervalMs: number;
  outDirAbs: string;
  runDir: string;
  indexOffset: number;
}

export interface FrameSampleOutput {
  frames: TemporalFrame[];
  buffers: Buffer[];
}

export async function sampleFrames(input: FrameSampleInput): Promise<FrameSampleOutput> {
  await ensureDir(input.outDirAbs);
  const frames: TemporalFrame[] = [];
  const buffers: Buffer[] = [];
  const started = Date.now();

  for (let index = 0; index < input.count; index += 1) {
    const targetDelay = index * input.intervalMs;
    const wait = targetDelay - (Date.now() - started);
    if (wait > 0) await input.page.waitForTimeout(wait);
    const buffer = await input.page.screenshot({
      type: 'png',
      animations: 'allow',
      caret: 'hide',
    });
    const file = path.join(input.outDirAbs, `frame-${String(index + 1).padStart(2, '0')}.png`);
    await writeFile(file, buffer);
    frames.push({
      index: input.indexOffset + index + 1,
      timestampMs: Date.now() - started,
      image: relativeTo(input.runDir, file),
    });
    buffers.push(buffer);
  }

  return { frames, buffers };
}
