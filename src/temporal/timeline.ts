import type { Page } from 'playwright';

export interface TimelineCaptureInput {
  page: Page;
  mode: 'raf' | 'step';
  fps: number;
  durationMs: number;
  cols: number;
  rows: number;
  region: { x: number; y: number; w: number; h: number };
  selector: string;
}

export interface TimelineRecord {
  t: number;
  blocks: number[];
}

export interface TimelineCaptureOutput {
  records: TimelineRecord[];
  error?: string;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function installTimelineHook(page: Page): Promise<void> {
  await page.evaluate(() => {
    if (window.__eyeguardTimeline) return;
    const state: any = {
      running: false,
      finished: false,
      records: [],
      error: null,
      mode: 'raf',
      opts: null,
      off: null,
      octx: null,
      originalRaf: null,
      queue: [],
    };

    function sample(): number[] {
      const canvas = document.querySelector(state.opts.selector) as HTMLCanvasElement | null;
      if (!canvas || !canvas.width || !canvas.height) {
        throw new Error(`未找到可见 canvas（selector=${state.opts.selector}）`);
      }
      const sx = Math.floor(canvas.width * state.opts.region.x);
      const sy = Math.floor(canvas.height * state.opts.region.y);
      const sw = Math.max(1, Math.floor(canvas.width * state.opts.region.w));
      const sh = Math.max(1, Math.floor(canvas.height * state.opts.region.h));
      state.octx.clearRect(0, 0, state.opts.cols, state.opts.rows);
      state.octx.drawImage(canvas, sx, sy, sw, sh, 0, 0, state.opts.cols, state.opts.rows);
      const img = state.octx.getImageData(0, 0, state.opts.cols, state.opts.rows);
      const blocks: number[] = [];
      for (let i = 0; i < img.data.length; i += 4) {
        const y = (img.data[i] * 299 + img.data[i + 1] * 587 + img.data[i + 2] * 114) / 1000;
        blocks.push(Math.round(y * 100) / 100);
      }
      return blocks;
    }

    function rafLoop() {
      const startedAt = performance.now();
      function tick(t: number) {
        if (!state.running) return;
        try {
          state.records.push({ t, blocks: sample() });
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
    }) {
      state.opts = opts;
      state.mode = opts.mode;
      state.records = [];
      state.error = null;
      state.finished = false;
      state.off = document.createElement('canvas');
      state.off.width = opts.cols;
      state.off.height = opts.rows;
      state.octx = state.off.getContext('2d', { willReadFrequently: true });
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
            state.records.push({ t: virtualTime, blocks: sample() });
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
    },
  );
  const deadline = Date.now() + input.durationMs + 20000;
  let finished = false;
  while (Date.now() < deadline) {
    finished = await input.page.evaluate(() => window.__eyeguardTimeline.done());
    if (finished) break;
    await sleep(100);
  }
  if (!finished) {
    return { records: [], error: `时序采样在 ${input.durationMs + 20000}ms 内未完成` };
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
