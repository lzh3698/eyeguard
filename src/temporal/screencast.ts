import type { Page } from 'playwright';
import { PNG } from 'pngjs';
import type { TimelineRecord } from './timeline.js';

export interface ScreencastCaptureInput {
  page: Page;
  durationMs: number;
  cols: number;
  rows: number;
  region: { x: number; y: number; w: number; h: number };
}

export interface ScreencastCaptureOutput {
  records: TimelineRecord[];
  error?: string;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function blockMeans(png: PNG, cols: number, rows: number, region: { x: number; y: number; w: number; h: number }): number[] {
  const sx = Math.floor(png.width * region.x);
  const sy = Math.floor(png.height * region.y);
  const sw = Math.max(1, Math.floor(png.width * region.w));
  const sh = Math.max(1, Math.floor(png.height * region.h));
  const blocks: number[] = [];
  for (let row = 0; row < rows; row += 1) {
    const y0 = sy + Math.floor((row * sh) / rows);
    const y1 = sy + Math.floor(((row + 1) * sh) / rows);
    for (let col = 0; col < cols; col += 1) {
      const x0 = sx + Math.floor((col * sw) / cols);
      const x1 = sx + Math.floor(((col + 1) * sw) / cols);
      let sum = 0;
      let count = 0;
      for (let y = y0; y < y1; y += 1) {
        let index = (y * png.width + x0) * 4;
        for (let x = x0; x < x1; x += 1) {
          sum += (png.data[index]! * 299 + png.data[index + 1]! * 587 + png.data[index + 2]! * 114) / 1000;
          count += 1;
          index += 4;
        }
      }
      blocks.push(Math.round((count > 0 ? sum / count : 0) * 100) / 100);
    }
  }
  return blocks;
}

export async function captureScreencast(input: ScreencastCaptureInput): Promise<ScreencastCaptureOutput> {
  const session = await input.page.context().newCDPSession(input.page);
  const raw: TimelineRecord[] = [];
  let framesSeen = 0;
  let decodeError: string | null = null;
  session.on('Page.screencastFrame', (frame) => {
    framesSeen += 1;
    session.send('Page.screencastFrameAck', { sessionId: frame.sessionId }).catch(() => undefined);
    if (decodeError) return;
    try {
      const png = PNG.sync.read(Buffer.from(frame.data, 'base64'));
      raw.push({
        t: (frame.metadata?.timestamp ?? Date.now() / 1000) * 1000,
        blocks: blockMeans(png, input.cols, input.rows, input.region),
      });
    } catch (error) {
      decodeError = (error as Error).message ?? String(error);
    }
  });
  const viewport = input.page.viewportSize();
  const maxWidth = viewport ? Math.min(viewport.width, 960) : undefined;
  const maxHeight = viewport && maxWidth !== undefined
    ? Math.round((maxWidth * viewport.height) / viewport.width)
    : undefined;
  try {
    await session.send('Page.startScreencast', {
      format: 'png',
      everyNthFrame: 1,
      ...(maxWidth !== undefined && maxHeight !== undefined ? { maxWidth, maxHeight } : {}),
    });
    await sleep(input.durationMs);
  } finally {
    await session.send('Page.stopScreencast').catch(() => undefined);
    await session.detach().catch(() => undefined);
  }
  if (decodeError) {
    return { records: [], error: `screencast 帧解码失败：${decodeError}` };
  }
  if (framesSeen === 0) {
    return { records: [], error: 'screencast 在采样期内未收到任何帧（页面可能完全静止）' };
  }
  raw.sort((a, b) => a.t - b.t);
  const start = raw[0]!.t;
  for (const record of raw) record.t = Math.round((record.t - start) * 1000) / 1000;
  return { records: raw };
}
