import { PNG } from 'pngjs';
import type {
  IssueSeverity,
  TemporalAnomaly,
  TemporalFrame,
  TemporalSample,
} from '../types.js';
import { formatPercent } from '../util.js';

interface FrameStats {
  width: number;
  height: number;
  total: number;
  whiteRatio: number;
  blackRatio: number;
  dominantRatio: number;
}

const STEP = 2;
const LOCAL_GRID = 4;
const LOCAL_CELL_THRESHOLD = 0.5;

function decode(buffer: Buffer): PNG | null {
  try {
    return PNG.sync.read(buffer);
  } catch {
    return null;
  }
}

function analyzeFrame(png: PNG): FrameStats {
  const buckets = new Map<number, number>();
  let total = 0;
  let white = 0;
  let black = 0;
  for (let y = 0; y < png.height; y += STEP) {
    for (let x = 0; x < png.width; x += STEP) {
      const offset = (png.width * y + x) * 4;
      const r = png.data[offset] ?? 0;
      const g = png.data[offset + 1] ?? 0;
      const b = png.data[offset + 2] ?? 0;
      total += 1;
      if (r >= 240 && g >= 240 && b >= 240) white += 1;
      if (r <= 15 && g <= 15 && b <= 15) black += 1;
      const bucket = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4);
      buckets.set(bucket, (buckets.get(bucket) ?? 0) + 1);
    }
  }
  let dominant = 0;
  for (const count of buckets.values()) dominant = Math.max(dominant, count);
  return {
    width: png.width,
    height: png.height,
    total: Math.max(1, total),
    whiteRatio: white / Math.max(1, total),
    blackRatio: black / Math.max(1, total),
    dominantRatio: dominant / Math.max(1, total),
  };
}

interface ChangeStats {
  overall: number;
  cells: number[];
}

function changedRatio(previous: PNG, current: PNG): ChangeStats | null {
  if (previous.width !== current.width || previous.height !== current.height) return null;
  const width = previous.width;
  const height = previous.height;
  const cellCols = new Array<number>(width);
  for (let x = 0; x < width; x += 1) {
    cellCols[x] = Math.min(LOCAL_GRID - 1, Math.floor((x * LOCAL_GRID) / width));
  }
  const cellRows = new Array<number>(height);
  for (let y = 0; y < height; y += 1) {
    cellRows[y] = Math.min(LOCAL_GRID - 1, Math.floor((y * LOCAL_GRID) / height));
  }
  const cellChanged = new Array<number>(LOCAL_GRID * LOCAL_GRID).fill(0);
  const cellTotal = new Array<number>(LOCAL_GRID * LOCAL_GRID).fill(0);
  let total = 0;
  let changed = 0;
  for (let y = 0; y < previous.height; y += STEP) {
    const rowBase = cellRows[y]! * LOCAL_GRID;
    for (let x = 0; x < previous.width; x += STEP) {
      const offset = (previous.width * y + x) * 4;
      total += 1;
      const cell = rowBase + cellCols[x]!;
      cellTotal[cell] = (cellTotal[cell] ?? 0) + 1;
      const dr = Math.abs((previous.data[offset] ?? 0) - (current.data[offset] ?? 0));
      const dg = Math.abs((previous.data[offset + 1] ?? 0) - (current.data[offset + 1] ?? 0));
      const db = Math.abs((previous.data[offset + 2] ?? 0) - (current.data[offset + 2] ?? 0));
      if (Math.max(dr, dg, db) > 24) {
        changed += 1;
        cellChanged[cell] = (cellChanged[cell] ?? 0) + 1;
      }
    }
  }
  return {
    overall: changed / Math.max(1, total),
    cells: cellChanged.map((value, index) => value / Math.max(1, cellTotal[index]!)),
  };
}

function push(
  anomalies: TemporalAnomaly[],
  entry: TemporalAnomaly,
): void {
  if (anomalies.length >= 12) return;
  if (anomalies.some((item) => item.kind === entry.kind && item.frameIndex === entry.frameIndex)) return;
  anomalies.push(entry);
}

export interface AnalyzeSampleInput {
  index: number;
  frames: TemporalFrame[];
  buffers: Buffer[];
  threshold: number;
}

export interface AnalyzeSampleOutput {
  sample?: TemporalSample;
  error?: string;
}

export function analyzeFrames(input: AnalyzeSampleInput): AnalyzeSampleOutput {
  if (input.frames.length < 2) {
    return { error: `采样第 ${input.index} 组不足 2 帧，无法比较` };
  }
  const pngs: PNG[] = [];
  for (const buffer of input.buffers) {
    const png = decode(buffer);
    if (!png) return { error: `采样第 ${input.index} 组存在无法解码的帧` };
    pngs.push(png);
  }

  const stats = pngs.map(analyzeFrame);
  const anomalies: TemporalAnomaly[] = [];

  for (let index = 1; index < pngs.length; index += 1) {
    const previous = pngs[index - 1]!;
    const current = pngs[index]!;
    const before = stats[index - 1]!;
    const after = stats[index]!;
    const frameNo = index + 1;

    const change = changedRatio(previous, current);
    if (change === null) {
      return { error: `采样第 ${input.index} 组第 ${frameNo} 帧尺寸与前帧不一致` };
    }
    if (change.overall >= input.threshold) {
      const severity: IssueSeverity = change.overall >= 0.85 ? 'high' : 'medium';
      push(anomalies, {
        kind: 'sudden_change',
        severity,
        frameIndex: frameNo,
        ratio: change.overall,
        description: `第 ${frameNo} 帧相对上一帧突变 ${formatPercent(change.overall)}（阈值 ${formatPercent(input.threshold)}）`,
      });
    } else {
      let bestCell = -1;
      let bestRatio = 0;
      change.cells.forEach((ratio, index) => {
        if (ratio > bestRatio) {
          bestRatio = ratio;
          bestCell = index;
        }
      });
      if (bestCell >= 0 && bestRatio >= LOCAL_CELL_THRESHOLD) {
        const col = bestCell % LOCAL_GRID;
        const row = Math.floor(bestCell / LOCAL_GRID);
        push(anomalies, {
          kind: 'local_change',
          severity: 'medium',
          frameIndex: frameNo,
          ratio: bestRatio,
          region: { col, row },
          description: `第 ${frameNo} 帧局部突变：区域 (${col},${row}) 变化 ${formatPercent(bestRatio)}（整屏 ${formatPercent(change.overall)}，整屏阈值 ${formatPercent(input.threshold)}）`,
        });
      }
    }
    if (after.whiteRatio >= 0.85 && before.whiteRatio < 0.5) {
      push(anomalies, {
        kind: 'flash_white',
        severity: 'high',
        frameIndex: frameNo,
        ratio: after.whiteRatio,
        description: `第 ${frameNo} 帧大面积闪白（白色像素 ${formatPercent(after.whiteRatio)}）`,
      });
    }
    if (after.blackRatio >= 0.9 && before.blackRatio < 0.5) {
      push(anomalies, {
        kind: 'flash_black',
        severity: 'high',
        frameIndex: frameNo,
        ratio: after.blackRatio,
        description: `第 ${frameNo} 帧大面积闪黑（黑色像素 ${formatPercent(after.blackRatio)}）`,
      });
    }
    if (after.dominantRatio >= 0.98 && before.dominantRatio < 0.9) {
      push(anomalies, {
        kind: 'solid_frame',
        severity: 'medium',
        frameIndex: frameNo,
        ratio: after.dominantRatio,
        description: `第 ${frameNo} 帧几乎为单一颜色（${formatPercent(after.dominantRatio)}），疑似缺块或贴图异常`,
      });
    }
  }

  const counts = new Map<string, number>();
  for (const anomaly of anomalies) counts.set(anomaly.kind, (counts.get(anomaly.kind) ?? 0) + 1);
  const kinds = [...counts.entries()]
    .map(([kind, count]) => `${labelOf(kind)} ${count}`)
    .join(' / ');
  const summary = anomalies.length === 0
    ? `采样 ${input.frames.length} 帧；未发现帧间异常`
    : `采样 ${input.frames.length} 帧；发现 ${anomalies.length} 个帧间异常（${kinds}）`;

  return {
    sample: {
      index: input.index,
      frames: input.frames,
      anomalies,
      summary,
    },
  };
}

function labelOf(kind: string): string {
  switch (kind) {
    case 'sudden_change':
      return '突变';
    case 'local_change':
      return '局部突变';
    case 'flash_white':
      return '闪白';
    case 'flash_black':
      return '闪黑';
    case 'solid_frame':
      return '纯色块';
    default:
      return kind;
  }
}
