import type { Page } from 'playwright';
import type {
  ReplayComparison,
  ReplayFrameMismatch,
  TemporalAnomaly,
} from '../types.js';
import { truncate } from '../util.js';
import type { TimelineRecord } from './timeline.js';

const REPLAY_INIT_SOURCE = `(() => {
  if (window.__eyeguardReplayEnv) return;
  const original = window.requestAnimationFrame.bind(window);
  const originalCancel = window.cancelAnimationFrame.bind(window);
  const queue = [];
  let paused = true;
  window.requestAnimationFrame = (callback) => {
    if (!paused) return original(callback);
    const id = 0x40000000 + queue.length;
    queue.push({ id, cb: callback });
    return id;
  };
  window.cancelAnimationFrame = (id) => {
    if (paused && id >= 0x40000000) {
      const index = queue.findIndex((entry) => entry.id === id);
      if (index >= 0) queue.splice(index, 1);
      return;
    }
    originalCancel(id);
  };
  window.__eyeguardReplayEnv = {
    queue,
    resume() {
      if (!paused) return;
      paused = false;
      window.requestAnimationFrame = original;
      window.cancelAnimationFrame = originalCancel;
      const rest = queue.splice(0);
      for (const entry of rest) {
        try { original(entry.cb); } catch {}
      }
    },
  };
})();`;

export interface ReplayCaptureInput {
  page: Page;
  runs: number;
  frames: number;
  fps: number;
  seed: number;
  cols: number;
  rows: number;
  region: { x: number; y: number; w: number; h: number };
  selector: string;
  timeoutMs: number;
}

export interface ReplayRunOutput {
  index: number;
  url: string;
  frames: number;
  records: TimelineRecord[];
  error?: string;
}

interface ReplayEnv {
  queue: Array<{ id: number; cb: FrameRequestCallback }>;
  resume: () => void;
}

function replayUrl(current: string, seed: number): string {
  const url = new URL(current);
  url.searchParams.set('eyeguard_seed', String(seed));
  return url.toString();
}

export async function captureReplayRuns(input: ReplayCaptureInput): Promise<ReplayRunOutput[]> {
  const current = input.page.url();
  if (!/^(https?|file):/i.test(current)) {
    throw new Error('replay_consistency 需要先用 goto 打开页面');
  }
  const url = replayUrl(current, input.seed);
  const session = await input.page.context().newCDPSession(input.page);
  await session.send('Page.enable');
  const added = await session.send(
    'Page.addScriptToEvaluateOnNewDocument',
    { source: REPLAY_INIT_SOURCE },
  );
  const runs: ReplayRunOutput[] = [];
  try {
    for (let index = 1; index <= input.runs; index += 1) {
      try {
        await input.page.goto(url, { waitUntil: 'load', timeout: input.timeoutMs });
        await input.page.waitForSelector(input.selector, { state: 'attached', timeout: input.timeoutMs });
        const records = await input.page.evaluate(
          (opts) => {
            const env = (window as unknown as { __eyeguardReplayEnv?: ReplayEnv }).__eyeguardReplayEnv;
            if (!env) throw new Error('重放环境未安装（页面可能未加载）');
            const canvas = document.querySelector(opts.selector) as HTMLCanvasElement | null;
            if (!canvas || !canvas.width || !canvas.height) {
              env.resume();
              throw new Error(`未找到可见 canvas（selector=${opts.selector}）`);
            }
            const off = document.createElement('canvas');
            off.width = opts.cols;
            off.height = opts.rows;
            const octx = off.getContext('2d', { willReadFrequently: true });
            if (!octx) {
              env.resume();
              throw new Error('无法创建采样画布');
            }
            const sx = Math.floor(canvas.width * opts.region.x);
            const sy = Math.floor(canvas.height * opts.region.y);
            const sw = Math.max(1, Math.floor(canvas.width * opts.region.w));
            const sh = Math.max(1, Math.floor(canvas.height * opts.region.h));
            const sample = (): number[] => {
              octx.clearRect(0, 0, opts.cols, opts.rows);
              octx.drawImage(canvas, sx, sy, sw, sh, 0, 0, opts.cols, opts.rows);
              const img = octx.getImageData(0, 0, opts.cols, opts.rows);
              const blocks: number[] = [];
              for (let i = 0; i < img.data.length; i += 4) {
                const y = (img.data[i]! * 299 + img.data[i + 1]! * 587 + img.data[i + 2]! * 114) / 1000;
                blocks.push(Math.round(y * 100) / 100);
              }
              return blocks;
            };
            const dt = 1000 / opts.fps;
            const records: Array<{ t: number; blocks: number[] }> = [];
            try {
              for (let frame = 0; frame < opts.frames; frame += 1) {
                const pending = env.queue.splice(0);
                const virtualTime = frame * dt;
                for (const entry of pending) {
                  try {
                    entry.cb(virtualTime);
                  } catch {
                    // 页面渲染回调异常不终止重放采样
                  }
                }
                records.push({ t: virtualTime, blocks: sample() });
              }
            } finally {
              env.resume();
            }
            return records;
          },
          {
            frames: input.frames,
            fps: input.fps,
            cols: input.cols,
            rows: input.rows,
            region: input.region,
            selector: input.selector,
          },
        );
        runs.push({ index, url, frames: records.length, records });
      } catch (error) {
        runs.push({
          index,
          url,
          frames: 0,
          records: [],
          error: truncate((error as Error).message ?? String(error), 600),
        });
        await input.page.evaluate(() => {
          try {
            (window as unknown as { __eyeguardReplayEnv?: ReplayEnv }).__eyeguardReplayEnv?.resume();
          } catch {
            // 页面已离开时忽略
          }
        }).catch(() => undefined);
      }
    }
  } finally {
    await session.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: added.identifier })
      .catch(() => undefined);
    await session.detach().catch(() => undefined);
  }
  return runs;
}

export interface ReplayCompareInput {
  runs: ReplayRunOutput[];
  cols: number;
  rows: number;
  blockTolerance: number;
  mismatchRatio: number;
}

export interface ReplayCompareOutput {
  comparisons: ReplayComparison[];
  anomalies: TemporalAnomaly[];
  errors: string[];
}

const MAX_MISMATCH_DETAILS = 32;
const MAX_ANOMALIES = 8;

function round(value: number, digits: number): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

export function compareReplayRuns(input: ReplayCompareInput): ReplayCompareOutput {
  const totalBlocks = input.cols * input.rows;
  const comparisons: ReplayComparison[] = [];
  const anomalies: TemporalAnomaly[] = [];
  const errors: string[] = [];
  const baseline = input.runs[0];
  if (!baseline || baseline.error || baseline.records.length === 0) {
    if (baseline?.error) errors.push(`第 1 次重放失败：${baseline.error}`);
    return { comparisons, anomalies, errors };
  }
  for (const run of input.runs.slice(1)) {
    if (run.error) {
      errors.push(`第 ${run.index} 次重放失败：${run.error}`);
      continue;
    }
    if (run.records.length !== baseline.records.length) {
      errors.push(`第 ${run.index} 次重放帧数与第 1 次不一致（${run.records.length} vs ${baseline.records.length}）`);
      continue;
    }
    const mismatches: ReplayFrameMismatch[] = [];
    for (let frame = 0; frame < baseline.records.length; frame += 1) {
      const a = baseline.records[frame]!.blocks;
      const b = run.records[frame]!.blocks;
      if (a.length !== totalBlocks || b.length !== totalBlocks) {
        errors.push(`第 ${frame + 1} 帧采样块数与网格不一致`);
        break;
      }
      let diffBlocks = 0;
      let maxBlockDiff = 0;
      let maxIndex = 0;
      for (let i = 0; i < totalBlocks; i += 1) {
        const diff = Math.abs(a[i]! - b[i]!);
        if (diff > input.blockTolerance) diffBlocks += 1;
        if (diff > maxBlockDiff) {
          maxBlockDiff = diff;
          maxIndex = i;
        }
      }
      const ratio = totalBlocks > 0 ? diffBlocks / totalBlocks : 0;
      if (ratio > input.mismatchRatio) {
        mismatches.push({
          frame: frame + 1,
          diffBlocks,
          totalBlocks,
          ratio: round(ratio, 4),
          maxBlockDiff: round(maxBlockDiff, 2),
          block: { col: maxIndex % input.cols, row: Math.floor(maxIndex / input.cols) },
        });
      }
    }
    const maxRatio = mismatches.reduce((max, item) => Math.max(max, item.ratio), 0);
    comparisons.push({
      run: run.index,
      mismatchedFrames: mismatches.length,
      maxRatio,
      mismatches: mismatches.slice(0, MAX_MISMATCH_DETAILS),
    });
    for (const mismatch of mismatches) {
      if (anomalies.length >= MAX_ANOMALIES) break;
      anomalies.push({
        kind: 'replay_mismatch',
        severity: mismatch.ratio >= input.mismatchRatio * 2 ? 'high' : 'medium',
        description: `第 ${mismatch.frame} 帧与第 1 次重放不一致：${mismatch.diffBlocks}/${totalBlocks} 个块亮度差超过 ${input.blockTolerance}（占 ${round(mismatch.ratio * 100, 1)}%，最大块差 ${mismatch.maxBlockDiff}）`,
        frameIndex: mismatch.frame,
        amplitude: mismatch.maxBlockDiff,
        ...(mismatch.block ? { region: mismatch.block } : {}),
      });
    }
  }
  return { comparisons, anomalies, errors };
}
