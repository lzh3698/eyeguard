import { PNG } from 'pngjs';
import type { TimelineRecord } from './timeline.js';

export interface FrameDecodeOptions {
  cols: number;
  rows: number;
  region: { x: number; y: number; w: number; h: number };
  channels?: 'luma' | 'luma_chroma';
}

export interface FrameDecodeInput extends FrameDecodeOptions {
  data: string;
  t: number;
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

export function decodeFrame(input: FrameDecodeInput): TimelineRecord {
  const png = PNG.sync.read(Buffer.from(input.data, 'base64'));
  const means = blockMeans(png, input.cols, input.rows, input.region, input.channels === 'luma_chroma');
  return {
    t: input.t,
    blocks: means.blocks,
    ...(means.cb && means.cr ? { chroma: { cb: means.cb, cr: means.cr } } : {}),
  };
}
