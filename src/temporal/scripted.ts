import type { Page } from 'playwright';
import type {
  ScriptedBlockEvidence,
  ScriptedExpectationConfig,
  ScriptedExpectationResult,
  ScriptedProbeEvidence,
  TemporalAnomaly,
} from '../types.js';
import { truncate } from '../util.js';
import { readProbePath } from '../probe/series.js';
import type { TimelineRecord } from './timeline.js';

const SCRIPTED_INIT_SOURCE = `(() => {
  if (window.__eyeguardScriptedEnv) return;
  const queue = [];
  window.requestAnimationFrame = (callback) => {
    const id = 0x50000000 + queue.length;
    queue.push({ id, cb: callback });
    return id;
  };
  window.cancelAnimationFrame = (id) => {
    if (id >= 0x50000000) {
      const index = queue.findIndex((entry) => entry.id === id);
      if (index >= 0) queue.splice(index, 1);
    }
  };
  const state = { opts: null, records: [], frame: 0 };
  const sampleBlocks = (canvas, opts) => {
    if (!canvas || !canvas.width || !canvas.height) {
      throw new Error('未找到可见 canvas（selector=' + opts.selector + '）');
    }
    const off = document.createElement('canvas');
    off.width = opts.cols;
    off.height = opts.rows;
    const octx = off.getContext('2d', { willReadFrequently: true });
    if (!octx) throw new Error('无法创建采样画布');
    const sx = Math.floor(canvas.width * opts.region.x);
    const sy = Math.floor(canvas.height * opts.region.y);
    const sw = Math.max(1, Math.floor(canvas.width * opts.region.w));
    const sh = Math.max(1, Math.floor(canvas.height * opts.region.h));
    octx.drawImage(canvas, sx, sy, sw, sh, 0, 0, opts.cols, opts.rows);
    const img = octx.getImageData(0, 0, opts.cols, opts.rows);
    const blocks = [];
    for (let i = 0; i < img.data.length; i += 4) {
      const y = (img.data[i] * 299 + img.data[i + 1] * 587 + img.data[i + 2] * 114) / 1000;
      blocks.push(Math.round(y * 100) / 100);
    }
    return blocks;
  };
  window.__eyeguardScriptedEnv = {
    start(opts) {
      state.opts = opts;
      state.records = [];
      state.frame = 0;
    },
    advance(until) {
      const o = state.opts;
      if (!o) throw new Error('剧本环境未启动');
      const target = Math.min(until, o.frames);
      const dt = 1000 / o.fps;
      while (state.frame < target) {
        const pending = queue.splice(0);
        const virtualTime = state.frame * dt;
        for (const entry of pending) {
          try { entry.cb(virtualTime); } catch {}
        }
        const canvas = document.querySelector(o.selector);
        state.records.push({ t: virtualTime, blocks: sampleBlocks(canvas, o) });
        state.frame += 1;
      }
      return state.frame;
    },
    snapshot() {
      return { records: state.records.slice(), frame: state.frame };
    },
  };
})();`;

export interface ScriptedCaptureInput {
  page: Page;
  frames: number;
  fps: number;
  cols: number;
  rows: number;
  region: { x: number; y: number; w: number; h: number };
  selector: string;
  probeFrames: number[];
  readProbe?: (frame: number) => Promise<Record<string, unknown>>;
  timeoutMs: number;
}

export interface ScriptedProbeReading {
  frame: number;
  data?: Record<string, unknown>;
  error?: string;
}

export interface ScriptedCaptureOutput {
  records: TimelineRecord[];
  probes: ScriptedProbeReading[];
  error?: string;
}

export async function captureScriptedCheck(input: ScriptedCaptureInput): Promise<ScriptedCaptureOutput> {
  const current = input.page.url();
  if (!/^(https?|file):/i.test(current)) {
    throw new Error('scripted_check 需要先用 goto 打开页面');
  }
  const session = await input.page.context().newCDPSession(input.page);
  await session.send('Page.enable');
  const added = await session.send(
    'Page.addScriptToEvaluateOnNewDocument',
    { source: SCRIPTED_INIT_SOURCE },
  );
  const probes: ScriptedProbeReading[] = [];
  try {
    try {
      await input.page.goto(current, { waitUntil: 'load', timeout: input.timeoutMs });
      await input.page.waitForSelector(input.selector, { state: 'attached', timeout: input.timeoutMs });
      await input.page.evaluate((opts) => {
        const env = (window as unknown as { __eyeguardScriptedEnv?: { start: (opts: unknown) => void } })
          .__eyeguardScriptedEnv;
        if (!env) throw new Error('剧本环境未安装（页面可能未加载）');
        env.start(opts);
      }, {
        frames: input.frames,
        fps: input.fps,
        cols: input.cols,
        rows: input.rows,
        region: input.region,
        selector: input.selector,
      });
      const probeFrames = [...new Set(input.probeFrames)].sort((a, b) => a - b);
      for (const frame of probeFrames) {
        await input.page.evaluate((until) => {
          const env = (window as unknown as { __eyeguardScriptedEnv?: { advance: (until: number) => number } })
            .__eyeguardScriptedEnv;
          if (!env) throw new Error('剧本环境未安装（页面可能未加载）');
          env.advance(until);
        }, frame);
        if (input.readProbe) {
          try {
            probes.push({ frame, data: await input.readProbe(frame) });
          } catch (error) {
            probes.push({ frame, error: truncate((error as Error).message ?? String(error), 400) });
          }
        }
      }
      const snapshot = await input.page.evaluate((total) => {
        const env = (window as unknown as {
          __eyeguardScriptedEnv?: { advance: (until: number) => number; snapshot: () => { records: Array<{ t: number; blocks: number[] }>; frame: number } };
        }).__eyeguardScriptedEnv;
        if (!env) throw new Error('剧本环境未安装（页面可能未加载）');
        env.advance(total);
        return env.snapshot();
      }, input.frames);
      const records: TimelineRecord[] = snapshot.records
        .filter((record) => Array.isArray(record.blocks))
        .map((record) => ({ t: record.t, blocks: record.blocks }));
      return { records, probes };
    } catch (error) {
      return {
        records: [],
        probes,
        error: truncate((error as Error).message ?? String(error), 600),
      };
    }
  } finally {
    await session.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: added.identifier })
      .catch(() => undefined);
    await session.detach().catch(() => undefined);
  }
}

export interface ScriptedEvaluationInput {
  records: TimelineRecord[];
  probes: ScriptedProbeReading[];
  cols: number;
  rows: number;
  frames: number;
  expectations: ScriptedExpectationConfig[];
  indexOffset?: number;
  captureError?: string;
}

export interface ScriptedEvaluationOutput {
  results: ScriptedExpectationResult[];
  anomalies: TemporalAnomaly[];
  errors: string[];
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function describeBlockExpectation(expectation: ScriptedExpectationConfig & { kind: 'block_change' }): string {
  const direction = expectation.delta < 0 ? '变暗' : '变亮';
  return `块 (${expectation.col},${expectation.row}) 第 ${expectation.from}–${expectation.to} 帧应${direction} ≥${Math.abs(expectation.delta)}`;
}

function evaluateBlockChange(
  expectation: ScriptedExpectationConfig & { kind: 'block_change' },
  input: ScriptedEvaluationInput,
): ScriptedExpectationResult {
  const base = { kind: 'block_change' as const, description: describeBlockExpectation(expectation) };
  if (expectation.col >= input.cols || expectation.row >= input.rows) {
    return {
      ...base,
      index: 0,
      status: 'error',
      detail: `块 (${expectation.col},${expectation.row}) 超出采样网格 ${input.cols}×${input.rows}`,
    };
  }
  const index = expectation.row * input.cols + expectation.col;
  const totalBlocks = input.cols * input.rows;
  const luma: number[] = [];
  for (let frame = 1; frame <= input.frames; frame += 1) {
    const record = input.records[frame - 1];
    if (!record || record.blocks.length !== totalBlocks) {
      return {
        ...base,
        index: 0,
        status: 'error',
        detail: `第 ${frame} 帧采样缺失或块数与网格 ${input.cols}×${input.rows} 不一致`,
      };
    }
    luma.push(record.blocks[index]!);
  }
  const baselineStart = Math.max(1, expectation.from - 30);
  let baselineSum = 0;
  for (let frame = baselineStart; frame <= expectation.from - 1; frame += 1) {
    baselineSum += luma[frame - 1]!;
  }
  const baseline = baselineSum / (expectation.from - baselineStart);
  const magnitude = Math.abs(expectation.delta);
  const sign = expectation.delta < 0 ? -1 : 1;
  let peakDeviation = 0;
  let peakFrame = expectation.from;
  for (let frame = expectation.from; frame <= expectation.to; frame += 1) {
    const deviation = sign * (luma[frame - 1]! - baseline);
    if (deviation > peakDeviation) {
      peakDeviation = deviation;
      peakFrame = frame;
    }
  }
  let outsideDeviation = 0;
  let outsideFrame = 0;
  for (let frame = 1; frame <= input.frames; frame += 1) {
    if (frame >= expectation.from && frame <= expectation.to) continue;
    const deviation = sign * (luma[frame - 1]! - baseline);
    if (deviation >= magnitude && frame > 0) {
      if (deviation > outsideDeviation) {
        outsideDeviation = deviation;
        outsideFrame = frame;
      }
    }
  }
  const evidence: ScriptedBlockEvidence = {
    col: expectation.col,
    row: expectation.row,
    from: expectation.from,
    to: expectation.to,
    delta: expectation.delta,
    baseline: round2(baseline),
    peakFrame,
    peakDeviation: round2(peakDeviation),
    ...(outsideFrame > 0
      ? { outsideFrame, outsideDeviation: round2(outsideDeviation) }
      : {}),
  };
  const missing = peakDeviation < magnitude;
  const unexpected = outsideFrame > 0;
  const status = missing || unexpected ? 'fail' : 'pass';
  const details: string[] = [
    `窗口内最大偏差 ${round2(peakDeviation)}（第 ${peakFrame} 帧）`,
  ];
  if (missing) details.push(`未达到 ${magnitude}`);
  if (unexpected) details.push(`窗口外第 ${outsideFrame} 帧偏差 ${round2(outsideDeviation)} 超过 ${magnitude}`);
  return { ...base, index: 0, status, detail: details.join('；'), block: evidence };
}

function evaluateProbe(
  expectation: ScriptedExpectationConfig & { kind: 'probe' },
  input: ScriptedEvaluationInput,
): ScriptedExpectationResult {
  const tolerance = expectation.tolerance ?? 0;
  const description = `第 ${expectation.at} 帧探针 ${expectation.path} 应等于 ${expectation.equals}±${tolerance}`;
  const base = { kind: 'probe' as const, description };
  const reading = input.probes.find((item) => item.frame === expectation.at);
  const evidence: ScriptedProbeEvidence = {
    at: expectation.at,
    path: expectation.path,
    equals: expectation.equals,
    tolerance,
  };
  if (!reading) {
    return {
      ...base,
      index: 0,
      status: 'error',
      detail: `第 ${expectation.at} 帧探针未采集`,
      probe: { ...evidence, reason: '未采集' },
    };
  }
  if (reading.error || !reading.data) {
    const reason = reading.error ?? '探针返回空值';
    return {
      ...base,
      index: 0,
      status: 'error',
      detail: `第 ${expectation.at} 帧探针读取失败：${reason}`,
      probe: { ...evidence, reason },
    };
  }
  const read = readProbePath(reading.data, expectation.path);
  if (!read.ok) {
    return {
      ...base,
      index: 0,
      status: 'error',
      detail: read.reason,
      probe: { ...evidence, reason: read.reason },
    };
  }
  const observed = read.value;
  const deviation = Math.abs(observed - expectation.equals);
  const pass = deviation <= tolerance;
  return {
    ...base,
    index: 0,
    status: pass ? 'pass' : 'fail',
    detail: `实测 ${observed}（偏差 ${round2(deviation)}）`,
    probe: { ...evidence, observed },
  };
}

export function evaluateScriptedExpectations(
  input: ScriptedEvaluationInput,
): ScriptedEvaluationOutput {
  const results: ScriptedExpectationResult[] = [];
  const anomalies: TemporalAnomaly[] = [];
  const errors: string[] = [];
  const active: ScriptedEvaluationInput = input.captureError
    ? { ...input, records: [], probes: [] }
    : input;
  let index = input.indexOffset ?? 0;
  for (const expectation of input.expectations) {
    index += 1;
    let result: ScriptedExpectationResult;
    if (input.captureError) {
      result = {
        index,
        kind: expectation.kind,
        status: 'error',
        description: expectation.kind === 'block_change'
          ? describeBlockExpectation(expectation)
          : `第 ${expectation.at} 帧探针 ${expectation.path} 应等于 ${expectation.equals}±${expectation.tolerance}`,
        detail: `剧本采样失败：${input.captureError}`,
      };
    } else {
      result = expectation.kind === 'block_change'
        ? evaluateBlockChange(expectation, active)
        : evaluateProbe(expectation, active);
      result.index = index;
    }
    results.push(result);
    if (result.status === 'error') {
      errors.push(`剧本断言 ${index}（${result.description}）无法判定：${result.detail ?? '未知原因'}`);
      continue;
    }
    if (result.status === 'fail' && result.block) {
      const evidence = result.block;
      if (evidence.peakDeviation < Math.abs(evidence.delta)) {
        anomalies.push({
          kind: 'script_missing',
          severity: 'high',
          description: `剧本期望未出现：${result.description}，窗口内最大偏差 ${evidence.peakDeviation}（第 ${evidence.peakFrame} 帧）`,
          frameIndex: evidence.peakFrame,
          amplitude: evidence.peakDeviation,
          region: { col: evidence.col, row: evidence.row },
        });
      }
      if (evidence.outsideFrame !== undefined) {
        anomalies.push({
          kind: 'script_unexpected',
          severity: 'high',
          description: `剧本窗口外出现变化：块 (${evidence.col},${evidence.row}) 第 ${evidence.outsideFrame} 帧偏差 ${evidence.outsideDeviation}（应只出现在第 ${evidence.from}–${evidence.to} 帧）`,
          frameIndex: evidence.outsideFrame,
          amplitude: evidence.outsideDeviation,
          region: { col: evidence.col, row: evidence.row },
        });
      }
    }
    if (result.status === 'fail' && result.probe && result.probe.observed !== undefined) {
      anomalies.push({
        kind: 'script_mismatch',
        severity: 'high',
        description: `剧本探针不符：第 ${result.probe.at} 帧 ${result.probe.path} 期望 ${result.probe.equals}±${result.probe.tolerance}，实测 ${result.probe.observed}`,
        frameIndex: result.probe.at,
        amplitude: round2(Math.abs(result.probe.observed - result.probe.equals)),
      });
    }
  }
  return { results, anomalies, errors };
}
