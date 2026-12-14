import type { Page } from 'playwright';
import { BLOCK_SAMPLER_SOURCE } from './block-sampler.js';

export interface TimelineCaptureInput {
  page: Page;
  mode: 'raf' | 'step';
  fps: number;
  durationMs: number;
  cols: number;
  rows: number;
  region: { x: number; y: number; w: number; h: number };
  selector: string;
  channels?: 'luma' | 'luma_chroma';
  subBlocks?: number;
  /** 测试注入：覆盖「durationMs + 20s」的完成等待上限，生产不传。 */
  deadlineMs?: number;
  /** 测试注入：轮询页面完成状态的间隔，生产默认 100ms。 */
  pollIntervalMs?: number;
}

export interface TimelineChroma {
  cb: number[];
  cr: number[];
}

export interface TimelineSub {
  min: number[];
  max: number[];
}

export interface TimelineRecord {
  t: number;
  blocks: number[];
  chroma?: TimelineChroma;
  sub?: TimelineSub;
}

export interface TimelineCaptureOutput {
  records: TimelineRecord[];
  error?: string;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function installTimelineHook(page: Page): Promise<void> {
  await page.evaluate(BLOCK_SAMPLER_SOURCE);
  await page.evaluate(() => {
    if (window.__eyeguardTimeline) return;
    const state: any = {
      running: false,
      finished: false,
      records: [],
      error: null,
      mode: 'raf',
      opts: null,
      sampler: null,
      originalRaf: null,
      queue: [],
    };

    function snapshot(t: number) {
      const wantChroma = state.opts.channels === 'luma_chroma';
      const wantSub = (state.opts.subBlocks || 1) > 1;
      if (wantChroma || wantSub) {
        const all = state.sampler.sampleAll();
        const record: any = { t, blocks: all.blocks };
        if (wantChroma) record.chroma = { cb: all.cb, cr: all.cr };
        if (wantSub && all.subMin && all.subMax) record.sub = { min: all.subMin, max: all.subMax };
        return record;
      }
      return { t, blocks: state.sampler.sample() };
    }

    function rafLoop() {
      const startedAt = performance.now();
      function tick(t: number) {
        if (!state.running) return;
        try {
          state.records.push(snapshot(t));
        } catch (error) {
          state.error = String(error);
          state.running = false;
          state.finished = true;
          return;
        }
        if (performance.now() - startedAt >= state.opts.durationMs) {
          state.running = false;
          state.finished = true;
          return;
        }
        requestAnimationFrame(tick);
      }
      requestAnimationFrame(tick);
    }

    async function run(opts: {
      mode: 'raf' | 'step';
      fps: number;
      durationMs: number;
      cols: number;
      rows: number;
      region: { x: number; y: number; w: number; h: number };
      selector: string;
      channels?: 'luma' | 'luma_chroma';
      subBlocks?: number;
    }) {
      state.opts = opts;
      state.mode = opts.mode;
      state.records = [];
      state.error = null;
      state.finished = false;
      try {
        state.sampler = window.__eyeguardBlockSampler({
          cols: opts.cols,
          rows: opts.rows,
          region: opts.region,
          selector: opts.selector,
          subBlocks: opts.subBlocks || 1,
        });
      } catch (error) {
        state.error = String(error);
        state.finished = true;
        return;
      }
      if (opts.mode === 'step') {
        state.originalRaf = window.requestAnimationFrame.bind(window);
        state.queue = [];
        window.requestAnimationFrame = (callback: FrameRequestCallback) => {
          state.queue.push(callback);
          return state.queue.length;
        };
        await new Promise((resolve) => setTimeout(resolve, 100));
        const total = Math.max(2, Math.round((opts.durationMs / 1000) * opts.fps));
        const dt = 1000 / opts.fps;
        for (let i = 0; i < total; i += 1) {
          const pending = state.queue;
          state.queue = [];
          const virtualTime = i * dt;
          for (const callback of pending) {
            try {
              callback(virtualTime);
            } catch {
              // 页面渲染回调异常不终止采样
            }
          }
          try {
            state.records.push(snapshot(virtualTime));
          } catch (error) {
            state.error = String(error);
            break;
          }
        }
        window.requestAnimationFrame = state.originalRaf;
        const rest = state.queue;
        state.queue = [];
        for (const callback of rest) {
          try {
            state.originalRaf(callback);
          } catch {
            // 恢复失败不终止
          }
        }
        state.finished = true;
      } else {
        state.running = true;
        rafLoop();
      }
    }

    window.__eyeguardTimeline = {
      run,
      snapshot() {
        return { records: state.records.slice(), error: state.error, finished: state.finished };
      },
      done() {
        return state.finished;
      },
    };
  });
}

export async function captureTimeline(input: TimelineCaptureInput): Promise<TimelineCaptureOutput> {
  await installTimelineHook(input.page);
  await input.page.evaluate(
    (opts) => {
      window.__eyeguardTimeline.run(opts);
    },
    {
      mode: input.mode,
      fps: input.fps,
      durationMs: input.durationMs,
      cols: input.cols,
      rows: input.rows,
      region: input.region,
      selector: input.selector,
      channels: input.channels ?? 'luma',
      subBlocks: input.subBlocks ?? 1,
    },
  );
  const deadline = Date.now() + (input.deadlineMs ?? input.durationMs + 20000);
  const pollIntervalMs = input.pollIntervalMs ?? 100;
  let finished = false;
  while (Date.now() < deadline) {
    finished = await input.page.evaluate(() => window.__eyeguardTimeline.done());
    if (finished) break;
    await sleep(pollIntervalMs);
  }
  if (!finished) {
    return { records: [], error: `时序采样在 ${input.deadlineMs ?? input.durationMs + 20000}ms 内未完成` };
  }
  const snapshot = await input.page.evaluate(() => window.__eyeguardTimeline.snapshot());
  return { records: snapshot.records as TimelineRecord[], error: snapshot.error ?? undefined };
}

declare global {
  interface Window {
    __eyeguardTimeline: {
      run: (opts: {
        mode: 'raf' | 'step';
        fps: number;
        durationMs: number;
        cols: number;
        rows: number;
        region: { x: number; y: number; w: number; h: number };
        selector: string;
        channels?: 'luma' | 'luma_chroma';
        subBlocks?: number;
      }) => Promise<void>;
      snapshot: () => {
        records: TimelineRecord[];
        error: string | null;
        finished: boolean;
      };
      done: () => boolean;
    };
  }
}
