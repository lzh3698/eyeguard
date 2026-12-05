import os from 'node:os';
import { Worker } from 'node:worker_threads';
import type { Page } from 'playwright';
import { decodeFrame, type FrameDecodeOptions } from './frame-decode.js';
import type { TimelineRecord } from './timeline.js';

export interface ScreencastCaptureInput {
  page: Page;
  durationMs: number;
  cols: number;
  rows: number;
  region: { x: number; y: number; w: number; h: number };
  channels?: 'luma' | 'luma_chroma';
  maxWidth?: number;
  subBlocks?: number;
}

export interface ScreencastCaptureOutput {
  records: TimelineRecord[];
  error?: string;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const MAX_PENDING_FRAMES = 1024;

/**
 * 解码线程池：CDP 帧回调里只做 ack + 入队，PNG 解码与块均值在 worker 线程完成，
 * 避免解码占用主线程造成 screencast 回执背压（帧率上限从解码速度解耦）。
 */
class FrameDecodePool {
  private workers: Worker[] = [];
  private queue: Array<{ data: string; t: number }> = [];
  private inflight = new Map<Worker, number>();
  private results: TimelineRecord[] = [];
  private errors: string[] = [];
  private nextWorker = 0;
  private closed = false;
  private drain: (() => void) | null = null;

  constructor(options: FrameDecodeOptions, size: number) {
    const workerUrl = new URL('./screencast-worker.js', import.meta.url);
    try {
      for (let i = 0; i < size; i += 1) {
        const worker = new Worker(workerUrl, { workerData: options });
        worker.on('message', (message: { ok: boolean; record?: TimelineRecord; error?: string }) => {
          this.inflight.set(worker, (this.inflight.get(worker) ?? 1) - 1);
          if (message.ok && message.record) this.results.push(message.record);
          else this.errors.push(String(message.error ?? '未知解码错误'));
          this.pump();
        });
        worker.on('error', (error) => {
          this.errors.push((error as Error).message ?? String(error));
          this.forget(worker);
          this.pump();
        });
        worker.on('exit', (code) => {
          if (!this.closed && code !== 0) this.errors.push(`帧解码线程异常退出（${code}）`);
          this.forget(worker);
          this.pump();
        });
        this.workers.push(worker);
        this.inflight.set(worker, 0);
      }
    } catch (error) {
      for (const worker of this.workers) worker.terminate().catch(() => undefined);
      throw error;
    }
    if (this.workers.length === 0) throw new Error('无法启动帧解码线程');
  }

  get pending(): number {
    return this.queue.length + [...this.inflight.values()].reduce((sum, value) => sum + value, 0);
  }

  private forget(worker: Worker): void {
    const index = this.workers.indexOf(worker);
    if (index >= 0) this.workers.splice(index, 1);
    this.inflight.delete(worker);
  }

  submit(data: string, t: number): void {
    this.queue.push({ data, t });
    this.pump();
  }

  private pump(): void {
    while (this.queue.length > 0 && this.workers.length > 0) {
      const worker = this.workers[this.nextWorker % this.workers.length]!;
      this.nextWorker += 1;
      const task = this.queue.shift()!;
      this.inflight.set(worker, (this.inflight.get(worker) ?? 0) + 1);
      worker.postMessage({ data: task.data, t: task.t });
    }
    if (this.workers.length === 0 && this.queue.length > 0) {
      this.errors.push('帧解码线程不可用');
      this.queue.length = 0;
    }
    if (this.queue.length === 0 && this.pending === 0 && this.drain) {
      const resolve = this.drain;
      this.drain = null;
      resolve();
    }
  }

  async finish(): Promise<{ records: TimelineRecord[]; error?: string }> {
    await new Promise<void>((resolve) => {
      this.drain = resolve;
      this.pump();
    });
    this.closed = true;
    await Promise.all(this.workers.map((worker) => worker.terminate()));
    if (this.errors.length > 0) {
      return { records: [], error: `screencast 帧解码失败：${this.errors[0]}` };
    }
    return { records: this.results.sort((a, b) => a.t - b.t) };
  }
}

export async function captureScreencast(input: ScreencastCaptureInput): Promise<ScreencastCaptureOutput> {
  const session = await input.page.context().newCDPSession(input.page);
  const decodeOptions: FrameDecodeOptions = {
    cols: input.cols,
    rows: input.rows,
    region: input.region,
    channels: input.channels,
    subBlocks: input.subBlocks,
  };
  const workerCount = Math.min(2, Math.max(1, (os.availableParallelism?.() ?? os.cpus().length) - 1));
  let pool: FrameDecodePool | null = null;
  try {
    pool = new FrameDecodePool(decodeOptions, workerCount);
  } catch {
    pool = null;
  }
  const fallbackRaw: Array<{ data: string; t: number }> = [];
  const raw: TimelineRecord[] = [];
  let framesSeen = 0;
  let decodeError: string | null = null;
  session.on('Page.screencastFrame', (frame) => {
    framesSeen += 1;
    session.send('Page.screencastFrameAck', { sessionId: frame.sessionId }).catch(() => undefined);
    if (decodeError) return;
    const t = (frame.metadata?.timestamp ?? Date.now() / 1000) * 1000;
    if (pool) {
      if (pool.pending >= MAX_PENDING_FRAMES) {
        decodeError = 'screencast 解码队列积压，已停止继续记录';
        return;
      }
      pool.submit(frame.data, t);
    } else {
      fallbackRaw.push({ data: frame.data, t });
    }
  });
  const viewport = input.page.viewportSize();
  const limit = input.maxWidth ?? 960;
  const maxWidth = viewport ? Math.min(viewport.width, limit) : undefined;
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
  if (pool) {
    const decoded = await pool.finish();
    raw.push(...decoded.records);
    decodeError ??= decoded.error ?? null;
  } else if (!decodeError) {
    try {
      for (const item of fallbackRaw) {
        raw.push(decodeFrame({ ...decodeOptions, data: item.data, t: item.t }));
      }
    } catch (error) {
      decodeError = `screencast 帧解码失败：${(error as Error).message ?? String(error)}`;
    }
  }
  if (decodeError) {
    return { records: [], error: decodeError };
  }
  if (framesSeen === 0) {
    return { records: [], error: 'screencast 在采样期内未收到任何帧（页面可能完全静止）' };
  }
  raw.sort((a, b) => a.t - b.t);
  const start = raw[0]!.t;
  for (const record of raw) record.t = Math.round((record.t - start) * 1000) / 1000;
  return { records: raw };
}
