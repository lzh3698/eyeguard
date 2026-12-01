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
  const jitterCandidates = candidates.filter((item) => item.kind === 'jitter').sort((a, b) => b.amplitude - a.amplitude);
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
  return { anomalies, suppressed: motionFiltered.suppressed };
}
