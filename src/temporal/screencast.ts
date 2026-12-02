import type { Page } from 'playwright';
import { PNG } from 'pngjs';
import type { TimelineRecord } from './timeline.js';

export interface ScreencastCaptureInput {
  page: Page;
  durationMs: number;
  cols: number;
  rows: number;
  region: { x: number; y: number; w: number; h: number };
  channels?: 'luma' | 'luma_chroma';
}

export interface ScreencastCaptureOutput {
  records: TimelineRecord[];
  error?: string;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function blockMeans(
  png: PNG,
  cols: number,
  rows: number,
  region: { x: number; y: number; w: number; h: number },
  wantChroma: boolean,
): { blocks: number[]; cb?: number[]; cr?: number[] } {
  const sx = Math.floor(png.width * region.x);
  const sy = Math.floor(png.height * region.y);
  const sw = Math.max(1, Math.floor(png.width * region.w));
  const sh = Math.max(1, Math.floor(png.height * region.h));
  const blocks: number[] = [];
  const cb: number[] = [];
  const cr: number[] = [];
  for (let row = 0; row < rows; row += 1) {
    const y0 = sy + Math.floor((row * sh) / rows);
    const y1 = sy + Math.floor(((row + 1) * sh) / rows);
    for (let col = 0; col < cols; col += 1) {
      const x0 = sx + Math.floor((col * sw) / cols);
      const x1 = sx + Math.floor(((col + 1) * sw) / cols);
      let sumR = 0;
      let sumG = 0;
      let sumB = 0;
      let count = 0;
      for (let y = y0; y < y1; y += 1) {
        let index = (y * png.width + x0) * 4;
        for (let x = x0; x < x1; x += 1) {
          sumR += png.data[index]!;
          sumG += png.data[index + 1]!;
          sumB += png.data[index + 2]!;
          count += 1;
          index += 4;
        }
      }
      const r = count > 0 ? sumR / count : 0;
      const g = count > 0 ? sumG / count : 0;
      const b = count > 0 ? sumB / count : 0;
      blocks.push(Math.round(((r * 299 + g * 587 + b * 114) / 1000) * 100) / 100);
      if (wantChroma) {
        cb.push(Math.round((128 - 0.168736 * r - 0.331264 * g + 0.5 * b) * 100) / 100);
        cr.push(Math.round((128 + 0.5 * r - 0.418688 * g - 0.081312 * b) * 100) / 100);
      }
    }
  }
  return wantChroma ? { blocks, cb, cr } : { blocks };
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
      const means = blockMeans(png, input.cols, input.rows, input.region, input.channels === 'luma_chroma');
      raw.push({
        t: (frame.metadata?.timestamp ?? Date.now() / 1000) * 1000,
        blocks: means.blocks,
        ...(means.cb && means.cr ? { chroma: { cb: means.cb, cr: means.cr } } : {}),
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
