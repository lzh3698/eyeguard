import { PNG } from 'pngjs';
import type { TimelineRecord } from './timeline.js';

export interface FrameDecodeOptions {
  cols: number;
  rows: number;
  region: { x: number; y: number; w: number; h: number };
  channels?: 'luma' | 'luma_chroma';
  subBlocks?: number;
}

export interface FrameDecodeInput extends FrameDecodeOptions {
  data: string;
  t: number;
}

interface BlockMeans {
  blocks: number[];
  cb?: number[];
  cr?: number[];
  subMin?: number[];
  subMax?: number[];
}

function blockMeans(
  png: PNG,
  cols: number,
  rows: number,
  region: { x: number; y: number; w: number; h: number },
  wantChroma: boolean,
  wantSub: boolean,
): BlockMeans {
  const sx = Math.floor(png.width * region.x);
  const sy = Math.floor(png.height * region.y);
  const sw = Math.max(1, Math.floor(png.width * region.w));
  const sh = Math.max(1, Math.floor(png.height * region.h));
  const blocks: number[] = [];
  const cb: number[] = [];
  const cr: number[] = [];
  const subMin: number[] = [];
  const subMax: number[] = [];
  const subSums = [
    { r: 0, g: 0, b: 0, n: 0 },
    { r: 0, g: 0, b: 0, n: 0 },
    { r: 0, g: 0, b: 0, n: 0 },
    { r: 0, g: 0, b: 0, n: 0 },
  ];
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
      if (!wantSub) {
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
      } else {
        // 子块极值与页面采样器同口径：块切成 2×2 子格，各子格面积平均后取 luma min/max
        const xm = x0 + Math.floor((x1 - x0) / 2);
        const ym = y0 + Math.floor((y1 - y0) / 2);
        const xs = [x0, xm, x1];
        const ys = [y0, ym, y1];
        for (const cell of subSums) {
          cell.r = 0;
          cell.g = 0;
          cell.b = 0;
          cell.n = 0;
        }
        for (let gy = 0; gy < 2; gy += 1) {
          for (let gx = 0; gx < 2; gx += 1) {
            const cell = subSums[gy * 2 + gx]!;
            for (let y = ys[gy]!; y < ys[gy + 1]!; y += 1) {
              let index = (y * png.width + xs[gx]!) * 4;
              for (let x = xs[gx]!; x < xs[gx + 1]!; x += 1) {
                cell.r += png.data[index]!;
                cell.g += png.data[index + 1]!;
                cell.b += png.data[index + 2]!;
                cell.n += 1;
                index += 4;
              }
            }
            sumR += cell.r;
            sumG += cell.g;
            sumB += cell.b;
            count += cell.n;
          }
        }
        let lo = 255;
        let hi = 0;
        let seen = false;
        for (const cell of subSums) {
          if (cell.n === 0) continue;
          const luma = (cell.r * 299 + cell.g * 587 + cell.b * 114) / (1000 * cell.n);
          if (luma < lo) lo = luma;
          if (luma > hi) hi = luma;
          seen = true;
        }
        if (!seen) {
          lo = 0;
          hi = 0;
        }
        subMin.push(Math.round(lo * 100) / 100);
        subMax.push(Math.round(hi * 100) / 100);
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
  const out: BlockMeans = { blocks };
  if (wantChroma) {
    out.cb = cb;
    out.cr = cr;
  }
  if (wantSub) {
    out.subMin = subMin;
    out.subMax = subMax;
  }
  return out;
}

export function decodeFrame(input: FrameDecodeInput): TimelineRecord {
  const png = PNG.sync.read(Buffer.from(input.data, 'base64'));
  const wantSub = (input.subBlocks ?? 1) > 1;
  const means = blockMeans(
    png,
    input.cols,
    input.rows,
    input.region,
    input.channels === 'luma_chroma',
    wantSub,
  );
  const record: TimelineRecord = { t: input.t, blocks: means.blocks };
  if (means.cb && means.cr) record.chroma = { cb: means.cb, cr: means.cr };
  if (means.subMin && means.subMax) record.sub = { min: means.subMin, max: means.subMax };
  return record;
}
