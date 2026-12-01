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
  const anomalies: TemporalAnomaly[] = [];
  const count = input.records.length;
  if (count < 6) return anomalies;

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
  if (durationSec <= 0) return anomalies;
  const window = Math.max(5, Math.round(input.expectedFps / 2));
  const effectiveFps = (count - 1) / durationSec;
  const sampleRate = Math.min(128, Math.max(8, effectiveFps));
  const totalBlocks = input.cols * input.rows;
  const candidates: Candidate[] = [];

  for (let index = 0; index < totalBlocks; index += 1) {
    const values = input.records.map((record) => record.blocks[index] ?? 0);
    const residual = detrend(values, window);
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
        severity: amplitude >= input.flickerMinAmplitude * 3 ? 'high' : 'medium',
      });
    }
  }

  const flickers = candidates.filter((item) => item.kind === 'flicker').sort((a, b) => b.amplitude - a.amplitude);
  const jitters = candidates.filter((item) => item.kind === 'jitter').sort((a, b) => b.amplitude - a.amplitude);
  for (const [kind, list] of [['flicker', flickers], ['jitter', jitters]] as const) {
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
  return anomalies;
}
