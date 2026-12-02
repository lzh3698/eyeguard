import type { IssueSeverity, TemporalAnomaly } from '../types.js';
import { resampleUniform, spectralPeak } from './fft.js';

export interface TimelineDetectInput {
  records: Array<{ t: number; blocks: number[] }>;
  cols: number;
  rows: number;
  mode: 'raf' | 'step' | 'screencast';
  expectedFps: number;
  flickerMinHz: number;
  flickerMaxHz: number;
  flickerMinAmplitude: number;
  flickerMinCycles: number;
  jitterStd: number;
  motionFilter?: boolean;
  driftMinDelta?: number;
  driftMinRsquared?: number;
  driftScope?: 'local' | 'all';
}

export interface TimelineDetectOutput {
  anomalies: TemporalAnomaly[];
  suppressed: number;
}

interface Candidate {
  kind: 'flicker' | 'jitter';
  col: number;
  row: number;
  amplitude: number;
  std: number;
  frequencyHz: number;
  crossings: number;
  peakIndex: number;
  peakSign: 1 | -1;
  severity: IssueSeverity;
}

function detrend(values: number[], window: number): number[] {
  const half = Math.max(1, Math.floor(window / 2));
  const out: number[] = [];
  for (let i = 0; i < values.length; i += 1) {
    let sum = 0;
    let count = 0;
    for (let j = Math.max(0, i - half); j <= Math.min(values.length - 1, i + half); j += 1) {
      sum += values[j]!;
      count += 1;
    }
    out.push(values[i]! - sum / count);
  }
  return out;
}

export function detectTimeline(input: TimelineDetectInput): TemporalAnomaly[] {
  return detectTimelineDetailed(input).anomalies;
}

interface DriftCandidate {
  col: number;
  row: number;
  startFrame: number;
  endFrame: number;
  windowSec: number;
  delta: number;
  rsquared: number;
}

const DRIFT_WINDOW_MS = 1000;
const DRIFT_MIN_POINTS = 8;
const DRIFT_MIN_R2 = 0.6;

function linearFit(points: Array<{ t: number; v: number }>): { slope: number; rsquared: number } | null {
  const n = points.length;
  if (n < DRIFT_MIN_POINTS) return null;
  const t0 = points[0]!.t;
  let sx = 0;
  let sy = 0;
  let sxx = 0;
  let sxy = 0;
  for (const point of points) {
    const x = (point.t - t0) / 1000;
    sx += x;
    sy += point.v;
    sxx += x * x;
    sxy += x * point.v;
  }
  const denom = n * sxx - sx * sx;
  if (Math.abs(denom) < 1e-9) return null;
  const slope = (n * sxy - sx * sy) / denom;
  const intercept = (sy - slope * sx) / n;
  const meanY = sy / n;
  let ssRes = 0;
  let ssTot = 0;
  for (const point of points) {
    const x = (point.t - t0) / 1000;
    const predicted = intercept + slope * x;
    ssRes += (point.v - predicted) ** 2;
    ssTot += (point.v - meanY) ** 2;
  }
  const rsquared = ssTot > 1e-12 ? 1 - ssRes / ssTot : 0;
  return { slope, rsquared };
}

function detectDriftCandidates(
  input: TimelineDetectInput,
  series: number[][],
): { kept: DriftCandidate[]; suppressed: number } {
  const count = input.records.length;
  const totalBlocks = input.cols * input.rows;
  const minDelta = input.driftMinDelta ?? 10;
  const minR2 = input.driftMinRsquared ?? DRIFT_MIN_R2;
  const scope = input.driftScope ?? 'local';
  const windowFrames = Math.min(count, Math.max(DRIFT_MIN_POINTS, Math.round(input.expectedFps)));
  const stepFrames = Math.max(1, Math.round(windowFrames / 2));
  const windows: Array<{ start: number; end: number }> = [];
  for (let start = 0; start + windowFrames <= count; start += stepFrames) {
    windows.push({ start, end: start + windowFrames });
  }
  if (windows.length === 0 && count >= DRIFT_MIN_POINTS) windows.push({ start: 0, end: count });
  if (windows.length === 0) return { kept: [], suppressed: 0 };

  const cums: number[][] = [];
  const r2s: number[][] = [];
  const spanSecs: number[] = [];
  for (const window of windows) {
    spanSecs.push(Math.max(0.001, (input.records[window.end - 1]!.t - input.records[window.start]!.t) / 1000));
  }
  for (let block = 0; block < totalBlocks; block += 1) {
    const values = series[block]!;
    const cumRow: number[] = [];
    const r2Row: number[] = [];
    for (const window of windows) {
      const points: Array<{ t: number; v: number }> = [];
      for (let frame = window.start; frame < window.end; frame += 1) {
        points.push({ t: input.records[frame]!.t, v: values[frame]! });
      }
      const fit = linearFit(points);
      cumRow.push(fit ? fit.slope * spanSecs[cumRow.length]! : 0);
      r2Row.push(fit ? fit.rsquared : 0);
    }
    cums.push(cumRow);
    r2s.push(r2Row);
  }

  const candidates: Array<{ block: number; window: number; delta: number; rsquared: number }> = [];
  for (let block = 0; block < totalBlocks; block += 1) {
    let bestWindow = -1;
    let bestAbs = 0;
    for (let window = 0; window < windows.length; window += 1) {
      const abs = Math.abs(cums[block]![window]!);
      if (abs > bestAbs) {
        bestAbs = abs;
        bestWindow = window;
      }
    }
    if (bestWindow < 0 || bestAbs < minDelta) continue;
    if (r2s[block]![bestWindow]! < minR2) continue;
    candidates.push({ block, window: bestWindow, delta: cums[block]![bestWindow]!, rsquared: r2s[block]![bestWindow]! });
  }

  const kept: DriftCandidate[] = [];
  let suppressed = 0;
  const voteFloor = minDelta * 0.5;
  for (const candidate of candidates) {
    const sign = candidate.delta >= 0 ? 1 : -1;
    let votes = 0;
    for (let block = 0; block < totalBlocks; block += 1) {
      const value = cums[block]![candidate.window]!;
      if (Math.abs(value) >= voteFloor && (value >= 0 ? 1 : -1) === sign) votes += 1;
    }
    const global = votes >= Math.ceil(totalBlocks * 0.5);
    if (global && scope === 'local') {
      suppressed += 1;
      continue;
    }
    const window = windows[candidate.window]!;
    kept.push({
      col: candidate.block % input.cols,
      row: Math.floor(candidate.block / input.cols),
      startFrame: window.start,
      endFrame: window.end,
      windowSec: spanSecs[candidate.window]!,
      delta: candidate.delta,
      rsquared: candidate.rsquared,
    });
  }
  return { kept, suppressed };
}

function suppressMotionCandidates(
  input: TimelineDetectInput,
  jitters: Candidate[],
  series: number[][],
  residuals: number[][],
  count: number,
): { kept: Candidate[]; suppressed: number } {
  if (jitters.length === 0) return { kept: jitters, suppressed: 0 };
  const totalBlocks = input.cols * input.rows;
  const stepFrames = Math.max(3, Math.round(input.expectedFps * 0.4));
  const eventLag = Math.max(2, Math.round(input.expectedFps * 0.25));
  const threshold = input.flickerMinAmplitude;

  const prefix: number[][] = [];
  const stepScore = (block: number, frame: number): number => {
    const values = series[block]!;
    const acc = prefix[block]!;
    const preStart = Math.max(0, frame - stepFrames);
    const preCount = frame - preStart;
    const preMean = preCount > 0
      ? (acc[frame]! - acc[preStart]!) / preCount
      : values[Math.max(0, Math.min(count - 1, frame))]!;
    const postEnd = Math.min(count, frame + stepFrames);
    const postCount = postEnd - frame;
    const postMean = postCount > 0 ? (acc[postEnd]! - acc[frame]!) / postCount : values[Math.max(0, count - 1)]!;
    return postMean - preMean;
  };
  for (let block = 0; block < totalBlocks; block += 1) {
    const values = series[block]!;
    const acc = new Float64Array(count + 1);
    for (let i = 0; i < count; i += 1) acc[i + 1] = acc[i]! + values[i]!;
    prefix.push(Array.from(acc));
  }

  const eventsByBlock: Array<{ pos: number[]; neg: number[] }> = [];
  for (let block = 0; block < totalBlocks; block += 1) {
    const pos: number[] = [];
    const neg: number[] = [];
    const residual = residuals[block]!;
    for (let frame = 0; frame < residual.length; frame += 1) {
      if (residual[frame]! >= threshold) pos.push(frame);
      else if (residual[frame]! <= -threshold) neg.push(frame);
    }
    eventsByBlock.push({ pos, neg });
  }

  const kept: Candidate[] = [];
  let suppressed = 0;
  for (const candidate of jitters) {
    const frame = candidate.peakIndex;
    const sign = candidate.peakSign;
    let globalVotes = 0;
    for (let block = 0; block < totalBlocks; block += 1) {
      const score = stepScore(block, frame);
      if (Math.abs(score) >= threshold && (score > 0 ? 1 : -1) === sign) globalVotes += 1;
    }
    if (globalVotes >= Math.ceil(totalBlocks * 0.5)) {
      suppressed += 1;
      continue;
    }
    let neighborVotes = 0;
    for (let dRow = -2; dRow <= 2 && neighborVotes < 2; dRow += 1) {
      for (let dCol = -2; dCol <= 2 && neighborVotes < 2; dCol += 1) {
        if (dRow === 0 && dCol === 0) continue;
        const col = candidate.col + dCol;
        const row = candidate.row + dRow;
        if (col < 0 || row < 0 || col >= input.cols || row >= input.rows) continue;
        const events = eventsByBlock[row * input.cols + col]!;
        const frames = sign > 0 ? events.pos : events.neg;
        const hit = frames.some((item) => item !== frame && Math.abs(item - frame) <= eventLag);
        if (hit) neighborVotes += 1;
      }
    }
    if (neighborVotes >= 2) {
      suppressed += 1;
      continue;
    }
    kept.push(candidate);
  }
  return { kept, suppressed };
}

export function detectTimelineDetailed(input: TimelineDetectInput): TimelineDetectOutput {
  const anomalies: TemporalAnomaly[] = [];
  const count = input.records.length;
  if (count < 6) return { anomalies, suppressed: 0 };

  const expectedIntervalMs = 1000 / Math.max(1, input.expectedFps);
  const gaps: number[] = [];
  for (let i = 1; i < count; i += 1) gaps.push(input.records[i]!.t - input.records[i - 1]!.t);
  const sortedGaps = [...gaps].sort((a, b) => a - b);
  const p95 = sortedGaps[Math.min(sortedGaps.length - 1, Math.floor(sortedGaps.length * 0.95))]!;
  if (input.mode === 'raf' && p95 > expectedIntervalMs * 1.8 + 4) {
    anomalies.push({
      kind: 'stutter',
      severity: p95 > expectedIntervalMs * 3 ? 'high' : 'medium',
      frameIndex: 1,
      ratio: Number((p95 / expectedIntervalMs).toFixed(2)),
      description: `采样期间帧间隔 p95 ${p95.toFixed(1)}ms（预期 ${expectedIntervalMs.toFixed(1)}ms），画面出现卡顿`,
    });
  }

  const durationSec = (input.records[count - 1]!.t - input.records[0]!.t) / 1000;
  if (durationSec <= 0) return { anomalies, suppressed: 0 };
  const window = Math.max(5, Math.round(input.expectedFps / 2));
  const effectiveFps = (count - 1) / durationSec;
  const sampleRate = Math.min(128, Math.max(8, effectiveFps));
  const totalBlocks = input.cols * input.rows;
  const candidates: Candidate[] = [];
  const blockSeries: number[][] = [];
  const blockResiduals: number[][] = [];

  for (let index = 0; index < totalBlocks; index += 1) {
    const values = input.records.map((record) => record.blocks[index] ?? 0);
    const residual = detrend(values, window);
    blockSeries.push(values);
    blockResiduals.push(residual);
    let min = Number.POSITIVE_INFINITY;
    let max = Number.NEGATIVE_INFINITY;
    let sum = 0;
    let squareSum = 0;
    for (const value of residual) {
      if (value < min) min = value;
      if (value > max) max = value;
      sum += value;
      squareSum += value * value;
    }
    const amplitude = max - min;
    const mean = sum / residual.length;
    const std = Math.sqrt(Math.max(0, squareSum / residual.length - mean * mean));
    if (amplitude < input.flickerMinAmplitude && std < input.jitterStd) continue;

    let crossings = 0;
    let previousSign = 0;
    for (const value of residual) {
      const shifted = value - mean;
      const sign = shifted > 0 ? 1 : shifted < 0 ? -1 : 0;
      if (sign !== 0) {
        if (previousSign !== 0 && sign !== previousSign) crossings += 1;
        previousSign = sign;
      }
    }
    let frequencyHz = crossings / 2 / durationSec;
    const uniform = resampleUniform(
      residual.map((value, frameIndex) => ({ t: input.records[frameIndex]!.t, value })),
      sampleRate,
      128,
    );
    const peak = uniform.length >= 16
      ? spectralPeak(uniform, sampleRate, input.flickerMinHz, input.flickerMaxHz)
      : null;
    let periodic: boolean;
    if (peak) {
      periodic = peak.powerRatio >= 0.3 && crossings >= 2;
      if (periodic) frequencyHz = peak.frequencyHz;
    } else {
      periodic = crossings >= input.flickerMinCycles * 2
        && frequencyHz >= input.flickerMinHz
        && frequencyHz <= input.flickerMaxHz;
    }
    const centeredAbsolute = residual.map((value) => Math.abs(value - mean)).sort((a, b) => a - b);
    const peakAbs = centeredAbsolute[centeredAbsolute.length - 1] ?? 0;
    const robustSigma = 1.4826 * (centeredAbsolute[Math.floor(centeredAbsolute.length / 2)] ?? 0);
    let peakIndex = 0;
    let peakValue = 0;
    residual.forEach((value, frameIndex) => {
      if (Math.abs(value) > Math.abs(peakValue)) {
        peakValue = value;
        peakIndex = frameIndex;
      }
    });

    const col = index % input.cols;
    const row = Math.floor(index / input.cols);
    const peakSign: 1 | -1 = peakValue >= 0 ? 1 : -1;
    if (periodic) {
      candidates.push({
        kind: 'flicker',
        col,
        row,
        amplitude,
        std,
        frequencyHz,
        crossings,
        peakIndex,
        peakSign,
        severity: amplitude >= input.flickerMinAmplitude * 2 ? 'high' : 'medium',
      });
    } else if (
      (peakAbs >= input.flickerMinAmplitude && peakAbs >= 4 * robustSigma + 2)
      || std >= input.jitterStd
    ) {
      candidates.push({
        kind: 'jitter',
        col,
        row,
        amplitude,
        std,
        frequencyHz,
        crossings,
        peakIndex,
        peakSign,
        severity: amplitude >= input.flickerMinAmplitude * 3 ? 'high' : 'medium',
      });
    }
  }

  const flickers = candidates.filter((item) => item.kind === 'flicker').sort((a, b) => b.amplitude - a.amplitude);
  const drift = detectDriftCandidates(input, blockSeries);
  const driftBlocks = new Set(drift.kept.map((item) => item.row * input.cols + item.col));
  const jitterCandidates = candidates
    .filter((item) => item.kind === 'jitter' && !driftBlocks.has(item.row * input.cols + item.col))
    .sort((a, b) => b.amplitude - a.amplitude);
  const motionFiltered = input.motionFilter === false
    ? { kept: jitterCandidates, suppressed: 0 }
    : suppressMotionCandidates(input, jitterCandidates, blockSeries, blockResiduals, count);
  for (const [kind, list] of [['flicker', flickers], ['jitter', motionFiltered.kept]] as const) {
    const used = new Set<string>();
    let emitted = 0;
    for (const candidate of list) {
      if (emitted >= 6) break;
      const key = `${candidate.col}:${candidate.row}`;
      const nearUsed = [...used].some((item) => {
        const [col, row] = item.split(':').map(Number);
        return Math.abs(col! - candidate.col) <= 1 && Math.abs(row! - candidate.row) <= 1;
      });
      if (nearUsed || used.has(key)) continue;
      used.add(key);
      emitted += 1;
      const region = { col: candidate.col, row: candidate.row };
      if (kind === 'flicker') {
        anomalies.push({
          kind: 'flicker',
          severity: candidate.severity,
          frameIndex: candidate.peakIndex + 1,
          region,
          frequencyHz: Number(candidate.frequencyHz.toFixed(1)),
          amplitude: Number(candidate.amplitude.toFixed(1)),
          description: `区域 (${candidate.col},${candidate.row}) 检测到周期性闪烁：约 ${candidate.frequencyHz.toFixed(1)}Hz，亮度幅度 ${candidate.amplitude.toFixed(1)}（第 ${candidate.peakIndex + 1} 帧最强）`,
        });
      } else {
        anomalies.push({
          kind: 'jitter',
          severity: candidate.severity,
          frameIndex: candidate.peakIndex + 1,
          region,
          amplitude: Number(candidate.amplitude.toFixed(1)),
          description: `区域 (${candidate.col},${candidate.row}) 检测到非周期性亮度抖动：幅度 ${candidate.amplitude.toFixed(1)}，标准差 ${candidate.std.toFixed(1)}（第 ${candidate.peakIndex + 1} 帧最强）`,
        });
      }
    }
  }

  const minDriftDelta = input.driftMinDelta ?? 10;
  const driftSorted = drift.kept.sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta));
  {
    const used = new Set<string>();
    let emitted = 0;
    for (const candidate of driftSorted) {
      if (emitted >= 6) break;
      const key = `${candidate.col}:${candidate.row}`;
      const nearUsed = [...used].some((item) => {
        const [col, row] = item.split(':').map(Number);
        return Math.abs(col! - candidate.col) <= 1 && Math.abs(row! - candidate.row) <= 1;
      });
      if (nearUsed || used.has(key)) continue;
      used.add(key);
      emitted += 1;
      const direction = candidate.delta >= 0 ? '上升' : '下降';
      anomalies.push({
        kind: 'drift',
        severity: Math.abs(candidate.delta) >= minDriftDelta * 2 ? 'high' : 'medium',
        frameIndex: candidate.endFrame,
        region: { col: candidate.col, row: candidate.row },
        amplitude: Number(Math.abs(candidate.delta).toFixed(1)),
        description: `区域 (${candidate.col},${candidate.row}) 检测到缓慢亮度漂移：${candidate.windowSec.toFixed(1)}s 内累计${direction} ${Math.abs(candidate.delta).toFixed(1)}（第 ${candidate.startFrame + 1}~${candidate.endFrame} 帧）`,
      });
    }
  }
  return { anomalies, suppressed: motionFiltered.suppressed + drift.suppressed };
}
