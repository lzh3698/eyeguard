import type {
  IssueSeverity,
  TemporalAnomaly,
  TimelineSamplingInfo,
  TimelineSuppressedCandidate,
  TimelineSuppressionReason,
} from '../types.js';
import { resampleUniform, spectralPeak } from './fft.js';

export interface TimelineDetectInput {
  records: Array<{
    t: number;
    blocks: number[];
    chroma?: { cb: number[]; cr: number[] };
    sub?: { min: number[]; max: number[] };
  }>;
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
  channels?: 'luma' | 'luma_chroma';
  adaptiveThreshold?: boolean;
  subBlock?: boolean;
  subBlockMinAmplitude?: number;
}

export interface TimelineAdaptiveInfo {
  enabled: boolean;
  noiseFloor: number;
  effectiveMinAmplitude: number;
  effectiveJitterStd: number;
}

export interface TimelineDetectOutput {
  anomalies: TemporalAnomaly[];
  suppressed: number;
  suppressions: TimelineSuppressedCandidate[];
  adaptive: TimelineAdaptiveInfo;
  sampling: TimelineSamplingInfo;
}

const MIN_SAMPLES_PER_CYCLE = 2.5;
const MIN_TIMELINE_FRAMES = 6;

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? 0;
}

// 采样充分性只描述“本次数据能不能支撑声明频带”，不改变检测数字。
// 2.5× 频率取自校准口径（README 视觉时序量化声明），低于该值不承诺检出。
export function evaluateTimelineSampling(
  input: Pick<
    TimelineDetectInput,
    'records' | 'mode' | 'expectedFps' | 'flickerMinHz' | 'flickerMaxHz' | 'flickerMinCycles'
  >,
): TimelineSamplingInfo {
  const count = input.records.length;
  const durationMs = count >= 2 ? input.records[count - 1]!.t - input.records[0]!.t : 0;
  const durationSec = durationMs / 1000;
  const effectiveFps = durationSec > 0 ? (count - 1) / durationSec : 0;
  const requiredMinFps = MIN_SAMPLES_PER_CYCLE * input.flickerMinHz;
  const requiredMaxFps = MIN_SAMPLES_PER_CYCLE * input.flickerMaxHz;
  const coveredMaxHz = Math.min(input.flickerMaxHz, effectiveFps / MIN_SAMPLES_PER_CYCLE);
  const requiredDurationSec = input.flickerMinCycles / input.flickerMinHz;
  const reasons: string[] = [];
  if (count < MIN_TIMELINE_FRAMES) {
    reasons.push(
      input.mode === 'screencast' && count <= 1
        ? `静态页仅 ${count} 帧，无法形成时序结论`
        : `采样帧数不足（${count}/${MIN_TIMELINE_FRAMES}）`,
    );
  }
  if (durationSec <= 0) {
    reasons.push('采样时长非正，时间轴无法对齐');
  } else {
    if (effectiveFps < requiredMinFps - 1e-9) {
      reasons.push(
        `有效 ${round1(effectiveFps)}fps 低于最低 ${round1(requiredMinFps)}fps（2.5×${round1(input.flickerMinHz)}Hz）`,
      );
    }
    if (durationSec < requiredDurationSec - 1e-9) {
      reasons.push(
        `时长 ${round1(durationSec)}s 不足以覆盖 ${input.flickerMinCycles} 个周期（${round1(input.flickerMinHz)}Hz 需 ≥${round1(requiredDurationSec)}s）`,
      );
    }
  }
  const sufficient = reasons.length === 0;
  const complete = sufficient && effectiveFps >= requiredMaxFps - 1e-9;
  const coverageNote = sufficient && !complete
    ? `有效 ${round1(effectiveFps)}fps 仅覆盖 ${round1(input.flickerMinHz)}~${round1(coveredMaxHz)}Hz，声明上限 ${round1(input.flickerMaxHz)}Hz（完整覆盖需 ≥${round1(requiredMaxFps)}fps）`
    : undefined;
  return {
    frames: count,
    durationMs: Math.round(durationMs),
    effectiveFps: round1(effectiveFps),
    expectedFps: round1(input.expectedFps),
    minHz: input.flickerMinHz,
    maxHz: input.flickerMaxHz,
    requiredMinFps: round1(requiredMinFps),
    requiredMaxFps: round1(requiredMaxFps),
    coveredMaxHz: round1(coveredMaxHz),
    sufficient,
    complete,
    ...(reasons.length > 0 ? { reason: reasons.join('；') } : {}),
    ...(coverageNote ? { coverageNote } : {}),
  };
}

interface Candidate {
  kind: 'flicker' | 'color_flicker' | 'jitter';
  col: number;
  row: number;
  amplitude: number;
  std: number;
  frequencyHz: number;
  crossings: number;
  peakIndex: number;
  peakSign: 1 | -1;
  peakAbs: number;
  severity: IssueSeverity;
  sub?: boolean;
}

interface SeriesAnalysis {
  residual: number[];
  amplitude: number;
  std: number;
  crossings: number;
  frequencyHz: number;
  peakIndex: number;
  peakValue: number;
  peakAbs: number;
  robustSigma: number;
  periodic: boolean;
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

// screencast 出帧由内容驱动，长停顿会把“帧数窗”压成比半个闪烁周期还短，
// 去趋势时把信号自身当趋势扣掉；非均匀采样时改按时间窗取均值，保证窗跨时长与均匀采样一致
function detrendTime(values: number[], records: TimelineDetectInput['records'], halfMs: number): number[] {
  const out: number[] = [];
  for (let i = 0; i < values.length; i += 1) {
    const t = records[i]!.t;
    let sum = 0;
    let count = 0;
    for (let j = 0; j < values.length; j += 1) {
      if (Math.abs(records[j]!.t - t) <= halfMs + 1e-6) {
        sum += values[j]!;
        count += 1;
      }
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
const ADAPTIVE_NOISE_FLOOR_K = 3;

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
): { kept: DriftCandidate[]; suppressed: number; details: TimelineSuppressedCandidate[] } {
  const count = input.records.length;
  const totalBlocks = input.cols * input.rows;
  const minDelta = input.driftMinDelta ?? 10;
  const minR2 = input.driftMinRsquared ?? DRIFT_MIN_R2;
  const scope = input.driftScope ?? 'local';
  const windows: Array<{ start: number; end: number }> = [];
  const driftGaps: number[] = [];
  for (let i = 1; i < count; i += 1) driftGaps.push(input.records[i]!.t - input.records[i - 1]!.t);
  const sortedDriftGaps = [...driftGaps].sort((a, b) => a - b);
  const medianDriftGap = sortedDriftGaps[Math.floor(sortedDriftGaps.length / 2)] ?? 0;
  const p95DriftGap = sortedDriftGaps[Math.min(sortedDriftGaps.length - 1, Math.floor(sortedDriftGaps.length * 0.95))] ?? 0;
  const irregularDrift = medianDriftGap > 0 && p95DriftGap > medianDriftGap * 1.8 + 4;
  if (irregularDrift) {
    // screencast 成簇出帧时，帧数窗会跨过远超 1 秒的墙钟时间，或把几个密集帧拟合成陡斜率，
    // 周期信号的一段上升沿就被当成缓慢漂移；按“1 秒窗”本义改用时间切窗
    const firstT = input.records[0]!.t;
    const lastT = input.records[count - 1]!.t;
    for (let anchor = firstT; anchor + 1000 <= lastT + 1e-6; anchor += 500) {
      let start = 0;
      while (start < count && input.records[start]!.t < anchor - 1e-6) start += 1;
      let end = start;
      while (end < count && input.records[end]!.t <= anchor + 1000 + 1e-6) end += 1;
      // 只有半个周期长的单调段（1.2Hz 半波即 417ms）拟合成线也像漂移，
      // 要求窗内实际时间覆盖 ≥0.8s，不足一分钟级别的证据不当“1 秒累计变化”
      const span = end > start ? input.records[end - 1]!.t - input.records[start]!.t : 0;
      if (end - start >= DRIFT_MIN_POINTS && span >= 800) windows.push({ start, end });
    }
  } else {
    const windowFrames = Math.min(count, Math.max(DRIFT_MIN_POINTS, Math.round(input.expectedFps)));
    const stepFrames = Math.max(1, Math.round(windowFrames / 2));
    for (let start = 0; start + windowFrames <= count; start += stepFrames) {
      windows.push({ start, end: start + windowFrames });
    }
    if (windows.length === 0 && count >= DRIFT_MIN_POINTS) windows.push({ start: 0, end: count });
  }
  // 非均匀采样下时间窗凑不满（覆盖 <0.8s 或点数不足）时不退回帧数窗：
  // 帧数窗正是成簇采样误报的来源，证据不足宁可不判漂移
  if (windows.length === 0) return { kept: [], suppressed: 0, details: [] };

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

  const medianAbsByWindow = windows.map((_, window) => {
    const values: number[] = [];
    for (let block = 0; block < totalBlocks; block += 1) {
      values.push(Math.abs(cums[block]![window]!));
    }
    return median(values);
  });

  const kept: DriftCandidate[] = [];
  const details: TimelineSuppressedCandidate[] = [];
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
      const window = windows[candidate.window]!;
      const amplitude = Math.abs(candidate.delta);
      const baseline = medianAbsByWindow[candidate.window] ?? 0;
      details.push({
        kind: 'drift',
        col: candidate.block % input.cols,
        row: Math.floor(candidate.block / input.cols),
        frameStart: window.start + 1,
        frameEnd: window.end,
        amplitude: round1(amplitude),
        reason: 'global_drift',
        escalate: false,
        detail: `全局同向慢变抑制；本块 ${round1(amplitude)} vs 全局中位 ${round1(baseline)}`,
      });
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
  return { kept, suppressed, details };
}

function suppressMotionCandidates(
  input: TimelineDetectInput,
  jitters: Candidate[],
  series: number[][],
  residuals: number[][],
  count: number,
  noiseFloor: number,
  detailKind: 'flicker' | 'jitter',
): { kept: Candidate[]; suppressed: number; details: TimelineSuppressedCandidate[] } {
  if (jitters.length === 0) return { kept: jitters, suppressed: 0, details: [] };
  const totalBlocks = input.cols * input.rows;
  const stepFrames = Math.max(3, Math.round(input.expectedFps * 0.4));
  const eventLag = Math.max(2, Math.round(input.expectedFps * 0.25));
  const threshold = input.flickerMinAmplitude;
  // 强候选（峰值 ≥6×噪声底）只接受“位移型”邻居证据：短窗均值确实被推移。
  // 单点噪声尖峰对短窗均值贡献 ~幅值/窗长，在噪声尖峰量级下过不了短窗门限；
  // 噪声量级候选（峰值 <6×噪声底）与噪声尖峰无法区分，沿用一致性规则：
  // 邻居同向越限即视为传播，宁可漏报 σ≥2 的小脉冲也不把粗噪声放成告警
  const shortFrames = Math.max(3, Math.round(input.expectedFps * 0.1));
  const shortGate = Math.max(2, threshold);
  const significantGate = 6 * noiseFloor;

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
  const shortStep = (block: number, frameIndex: number): number => {
    const acc = prefix[block]!;
    const preStart = Math.max(0, frameIndex - shortFrames);
    const preCount = frameIndex - preStart;
    const preMean = preCount > 0
      ? (acc[frameIndex]! - acc[preStart]!) / preCount
      : series[block]![Math.max(0, Math.min(count - 1, frameIndex))]!;
    const postEnd = Math.min(count, frameIndex + shortFrames);
    const postCount = postEnd - frameIndex;
    const postMean = postCount > 0 ? (acc[postEnd]! - acc[frameIndex]!) / postCount : series[block]![count - 1]!;
    return postMean - preMean;
  };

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
  const details: TimelineSuppressedCandidate[] = [];
  let suppressed = 0;
  for (const candidate of jitters) {
    const frame = candidate.peakIndex;
    const sign = candidate.peakSign;
    const significant = candidate.peakAbs >= significantGate;
    // 全局投票只看位移幅度不看方向：阶跃过渡的“前兆负峰”（阶跃前对称窗拖出的反向残差）
    // 与阶跃同帧同幅异号，同样属于场景过渡，不能当独立抖动
    let globalVotes = 0;
    for (let block = 0; block < totalBlocks; block += 1) {
      if (Math.abs(stepScore(block, frame)) >= threshold) globalVotes += 1;
    }
    if (globalVotes >= Math.ceil(totalBlocks * 0.5)) {
      suppressed += 1;
      const ownStep = Math.abs(stepScore(candidate.row * input.cols + candidate.col, frame));
      details.push({
        kind: detailKind,
        col: candidate.col,
        row: candidate.row,
        frameStart: frame + 1,
        frameEnd: frame + 1,
        amplitude: round1(candidate.peakAbs),
        reason: 'global_shift',
        escalate: false,
        detail: `全局位移抑制；本块位移 ${round1(ownStep)}，峰值 ${round1(candidate.peakAbs)}`,
      });
      continue;
    }
    let neighborVotes = 0;
    let neighborStepMax = 0;
    for (let dRow = -2; dRow <= 2 && neighborVotes < 2; dRow += 1) {
      for (let dCol = -2; dCol <= 2 && neighborVotes < 2; dCol += 1) {
        if (dRow === 0 && dCol === 0) continue;
        const col = candidate.col + dCol;
        const row = candidate.row + dRow;
        if (col < 0 || row < 0 || col >= input.cols || row >= input.rows) continue;
        const block = row * input.cols + col;
        const events = eventsByBlock[block]!;
        const frames = sign > 0 ? events.pos : events.neg;
        let hit = false;
        let stepAbs = 0;
        for (const item of frames) {
          if (item === frame || Math.abs(item - frame) > eventLag) continue;
          const step = shortStep(block, item);
          if (significant && (Math.abs(step) < shortGate || (step > 0 ? 1 : -1) !== sign)) continue;
          hit = true;
          stepAbs = Math.max(stepAbs, Math.abs(step));
        }
        if (hit) {
          neighborVotes += 1;
          neighborStepMax = Math.max(neighborStepMax, stepAbs);
        }
      }
    }
    if (neighborVotes >= 2) {
      suppressed += 1;
      const ownStep = Math.abs(stepScore(candidate.row * input.cols + candidate.col, frame));
      details.push({
        kind: detailKind,
        col: candidate.col,
        row: candidate.row,
        frameStart: frame + 1,
        frameEnd: frame + 1,
        amplitude: round1(candidate.peakAbs),
        reason: 'motion_propagation',
        escalate: false,
        detail: `运动传播抑制；本块位移 ${round1(ownStep)}、邻居最大位移 ${round1(neighborStepMax)}、峰值 ${round1(candidate.peakAbs)}`,
      });
      continue;
    }
    kept.push(candidate);
  }
  return { kept, suppressed, details };
}

const SUPPRESSION_GROUP_MIN = 4;
const SUPPRESSION_MEDIAN_RATIO = 1.5;

// 抑制升级：合法运动/全局过渡的候选幅度在本轮内彼此接近（实测 mover 132~145、
// 全局漂移 28~47），而被运动掩盖的真实缺陷会显著偏离同因候选的典型幅度。
// 因此不使用“邻居位移倍数”（真实快速 mover 的峰值/短窗位移可达 3.8×），
// 改与同因候选中位比较；样本不足 4 项时不升级，只保留明细与双跑审计。
function applySuppressionEscalation(
  suppressions: TimelineSuppressedCandidate[],
  minAmplitude: number,
  driftMinDelta: number,
): void {
  const groups = new Map<TimelineSuppressionReason, TimelineSuppressedCandidate[]>();
  for (const item of suppressions) {
    if (item.reason === 'periodic_dedup') continue;
    const list = groups.get(item.reason) ?? [];
    list.push(item);
    groups.set(item.reason, list);
  }
  for (const list of groups.values()) {
    if (list.length < SUPPRESSION_GROUP_MIN) continue;
    const typical = median(list.map((item) => item.amplitude));
    const drift = list[0]!.kind === 'drift';
    const floor = drift ? Math.max(driftMinDelta * 2, 20) : minAmplitude * 4;
    for (const item of list) {
      item.escalate = item.amplitude >= Math.max(floor, typical * SUPPRESSION_MEDIAN_RATIO)
        && item.amplitude > typical + 1e-9;
      if (item.escalate) {
        const ratio = typical > 0 ? item.amplitude / typical : 0;
        item.detail = `${item.detail ?? ''}；幅度为同因候选中位 ${round1(typical)} 的 ${round1(ratio)} 倍`;
      }
    }
  }
}

function analyzeSeries(
  values: number[],
  records: TimelineDetectInput['records'],
  input: TimelineDetectInput,
  durationSec: number,
  sampleRate: number,
  window: number,
  irregular: boolean,
): SeriesAnalysis {
  const half = Math.max(1, Math.floor(window / 2));
  const residual = irregular
    ? detrendTime(values, records, half * (1000 / Math.max(1, input.expectedFps)))
    : detrend(values, window);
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

  let crossings = 0;
  let previousSign = 0;
  let lastCrossingIndex = -1;
  const crossingIntervals: number[] = [];
  for (let frameIndex = 0; frameIndex < residual.length; frameIndex += 1) {
    const shifted = residual[frameIndex]! - mean;
    const sign = shifted > 0 ? 1 : shifted < 0 ? -1 : 0;
    if (sign !== 0) {
      if (previousSign !== 0 && sign !== previousSign) {
        crossings += 1;
        if (lastCrossingIndex >= 0) crossingIntervals.push(frameIndex - lastCrossingIndex);
        lastCrossingIndex = frameIndex;
      }
      previousSign = sign;
    }
  }
  let crossingCv: number | null = null;
  if (crossingIntervals.length >= 3) {
    const meanInterval = crossingIntervals.reduce((sum, value) => sum + value, 0) / crossingIntervals.length;
    if (meanInterval > 0) {
      const variance = crossingIntervals.reduce((sum, value) => sum + (value - meanInterval) ** 2, 0)
        / crossingIntervals.length;
      crossingCv = Math.sqrt(variance) / meanInterval;
    }
  }
  let frequencyHz = crossings / 2 / durationSec;
  const uniform = resampleUniform(
    residual.map((value, frameIndex) => ({ t: records[frameIndex]!.t, value })),
    sampleRate,
    128,
  );
  const peak = uniform.length >= 16
    ? spectralPeak(uniform, sampleRate, input.flickerMinHz, input.flickerMaxHz)
    : null;
  let periodic: boolean;
  if (peak) {
    // 低帧率录屏（take<96）下归一化占比抽样方差大：白噪声尾部可达 0.3~0.43，
    // 真实周期信号（正弦/方波）≥0.48。提高门限，并用过零间隔变异系数兜住窄带
    //（正弦 ≤0.42，白噪声中位 0.58）；take≥96 时门限仍为 0.3，行为不变
    const ratioGate = uniform.length >= 96 ? 0.3 : 0.45;
    periodic = (
      peak.powerRatio >= ratioGate
      || (peak.powerRatio >= 0.3 && crossingCv !== null && crossingCv <= 0.45)
      // 非均匀采样把能量摊到邻频、占比被稀释，但过零间隔仍规则时以频谱峰恢复周期判定
      || (peak.powerRatio >= 0.15 && crossingCv !== null && crossingCv <= 0.35
        && crossings >= input.flickerMinCycles * 2)
    ) && crossings >= 2;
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
  return { residual, amplitude, std, crossings, frequencyHz, peakIndex, peakValue, peakAbs, robustSigma, periodic };
}

export function detectTimelineDetailed(input: TimelineDetectInput): TimelineDetectOutput {
  const anomalies: TemporalAnomaly[] = [];
  const adaptiveInfo: TimelineAdaptiveInfo = {
    enabled: input.adaptiveThreshold === true,
    noiseFloor: 0,
    effectiveMinAmplitude: input.flickerMinAmplitude,
    effectiveJitterStd: input.jitterStd,
  };
  const count = input.records.length;
  const sampling = evaluateTimelineSampling(input);
  if (count < MIN_TIMELINE_FRAMES) {
    return { anomalies, suppressed: 0, suppressions: [], adaptive: adaptiveInfo, sampling };
  }

  const expectedIntervalMs = 1000 / Math.max(1, input.expectedFps);
  const gaps: number[] = [];
  for (let i = 1; i < count; i += 1) gaps.push(input.records[i]!.t - input.records[i - 1]!.t);
  const sortedGaps = [...gaps].sort((a, b) => a - b);
  const p95 = sortedGaps[Math.min(sortedGaps.length - 1, Math.floor(sortedGaps.length * 0.95))]!;
  const medianGap = sortedGaps[Math.floor(sortedGaps.length / 2)] ?? 0;
  // screencast 长停顿：p95 间隔远大于中位间隔时去趋势改用时间窗（见 detrendTime）
  const irregularSampling = medianGap > 0 && p95 > medianGap * 1.8 + 4;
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
  if (durationSec <= 0) {
    return { anomalies, suppressed: 0, suppressions: [], adaptive: adaptiveInfo, sampling };
  }
  const window = Math.max(5, Math.round(input.expectedFps / 2));
  const effectiveFps = (count - 1) / durationSec;
  const sampleRate = Math.min(128, Math.max(8, effectiveFps));
  const totalBlocks = input.cols * input.rows;
  const candidates: Candidate[] = [];
  const blockSeries: number[][] = [];
  const blockResiduals: number[][] = [];
  const blockStats: SeriesAnalysis[] = [];

  for (let index = 0; index < totalBlocks; index += 1) {
    const values = input.records.map((record) => record.blocks[index] ?? 0);
    const stats = analyzeSeries(values, input.records, input, durationSec, sampleRate, window, irregularSampling);
    blockSeries.push(values);
    blockResiduals.push(stats.residual);
    blockStats.push(stats);
  }

  // 噪声自适应：逐块残差 MAD 估 σ，跨块中位数得噪声底，有效门限 = max(用户门限, k·噪声底)，
  // 只升不降，默认关闭时与固定门限完全一致；色度门限沿用亮度噪声底
  let effectiveMinAmplitude = input.flickerMinAmplitude;
  let effectiveJitterStd = input.jitterStd;
  const sigmas = blockStats.map((stats) => stats.robustSigma).sort((a, b) => a - b);
  const noiseFloor = sigmas[Math.floor(sigmas.length / 2)] ?? 0;
  if (adaptiveInfo.enabled) {
    effectiveMinAmplitude = Math.max(input.flickerMinAmplitude, ADAPTIVE_NOISE_FLOOR_K * noiseFloor);
    effectiveJitterStd = Math.max(input.jitterStd, ADAPTIVE_NOISE_FLOOR_K * noiseFloor);
    adaptiveInfo.noiseFloor = Number(noiseFloor.toFixed(3));
    adaptiveInfo.effectiveMinAmplitude = Number(effectiveMinAmplitude.toFixed(3));
    adaptiveInfo.effectiveJitterStd = Number(effectiveJitterStd.toFixed(3));
    // 自适应门限是为压噪而主动抬高；抬过校准可靠线（峰峰 6~8）后，
    // 本次运行已经无法对声明范围内的弱信号作“未发现”结论，必须显式转为采样不足。
    if (effectiveMinAmplitude > 8 + 1e-9) {
      const note = `噪声底 ${adaptiveInfo.noiseFloor} 将幅度门限抬至 ${adaptiveInfo.effectiveMinAmplitude}，高于校准可靠线 6~8`;
      sampling.sufficient = false;
      sampling.complete = false;
      sampling.reason = sampling.reason ? `${sampling.reason}；${note}` : note;
      sampling.coverageNote = undefined;
    }
  }

  for (let index = 0; index < totalBlocks; index += 1) {
    const stats = blockStats[index]!;
    if (stats.amplitude < effectiveMinAmplitude && stats.std < effectiveJitterStd) continue;

    const col = index % input.cols;
    const row = Math.floor(index / input.cols);
    const peakSign: 1 | -1 = stats.peakValue >= 0 ? 1 : -1;
    if (stats.periodic) {
      candidates.push({
        kind: 'flicker',
        col,
        row,
        amplitude: stats.amplitude,
        std: stats.std,
        frequencyHz: stats.frequencyHz,
        crossings: stats.crossings,
        peakIndex: stats.peakIndex,
        peakSign,
        peakAbs: stats.peakAbs,
        severity: stats.amplitude >= effectiveMinAmplitude * 2 ? 'high' : 'medium',
      });
    } else if (
      (stats.peakAbs >= effectiveMinAmplitude && stats.peakAbs >= 4 * stats.robustSigma + 2)
      || stats.std >= effectiveJitterStd
    ) {
      candidates.push({
        kind: 'jitter',
        col,
        row,
        amplitude: stats.amplitude,
        std: stats.std,
        frequencyHz: stats.frequencyHz,
        crossings: stats.crossings,
        peakIndex: stats.peakIndex,
        peakSign,
        peakAbs: stats.peakAbs,
        severity: stats.amplitude >= effectiveMinAmplitude * 3 ? 'high' : 'medium',
      });
    }
  }

  const chromaFlickers: Candidate[] = [];
  if (input.channels === 'luma_chroma') {
    for (let index = 0; index < totalBlocks; index += 1) {
      const cbValues: number[] = [];
      const crValues: number[] = [];
      let complete = true;
      for (const record of input.records) {
        const cb = record.chroma?.cb[index];
        const cr = record.chroma?.cr[index];
        if (cb === undefined || cr === undefined) {
          complete = false;
          break;
        }
        cbValues.push(cb);
        crValues.push(cr);
      }
      if (!complete) continue;
      const cbResidual = detrend(cbValues, window);
      const crResidual = detrend(crValues, window);
      let covCb = 0;
      let covCr = 0;
      let covCbCr = 0;
      for (let i = 0; i < cbResidual.length; i += 1) {
        covCb += cbResidual[i]! ** 2;
        covCr += crResidual[i]! ** 2;
        covCbCr += cbResidual[i]! * crResidual[i]!;
      }
      if (Math.max(covCb, covCr) < 1e-6) continue;
      // 主方向投影：等亮度色闪在 Cb/Cr 平面上是过原点的振荡，投影到协方差主轴才能得到有符号周期序列
      const theta = 0.5 * Math.atan2(2 * covCbCr, covCb - covCr);
      const ux = Math.cos(theta);
      const uy = Math.sin(theta);
      const projected = cbValues.map((value, i) => value * ux + crValues[i]! * uy);
      const stats = analyzeSeries(projected, input.records, input, durationSec, sampleRate, window, irregularSampling);
      // 只报周期性色度闪烁：非周期色度变化（移动彩色物体等）不产出色度 jitter，避免新增误报面
      if (stats.amplitude < effectiveMinAmplitude || !stats.periodic) continue;
      chromaFlickers.push({
        kind: 'color_flicker',
        col: index % input.cols,
        row: Math.floor(index / input.cols),
        amplitude: stats.amplitude,
        std: stats.std,
        frequencyHz: stats.frequencyHz,
        crossings: stats.crossings,
        peakIndex: stats.peakIndex,
        peakSign: stats.peakValue >= 0 ? 1 : -1,
        peakAbs: stats.peakAbs,
        severity: stats.amplitude >= effectiveMinAmplitude * 2 ? 'high' : 'medium',
      });
    }
  }

  const flickers = candidates.filter((item) => item.kind === 'flicker').sort((a, b) => b.amplitude - a.amplitude);
  chromaFlickers.sort((a, b) => b.amplitude - a.amplitude);
  const driftRaw = detectDriftCandidates(input, blockSeries);
  // 同一块已有周期性证据（FFT 峰 + 规则过零）时，不足一周期的线性拟合多半是
  // 欠采样周期的单调段（成簇出帧只采到上升沿），不再并列报漂移
  const periodicBlocks = new Set(
    [...flickers, ...chromaFlickers].map((item) => item.row * input.cols + item.col),
  );
  const driftKept = driftRaw.kept.filter((item) => !periodicBlocks.has(item.row * input.cols + item.col));
  const dedupDetails: TimelineSuppressedCandidate[] = driftRaw.kept
    .filter((item) => periodicBlocks.has(item.row * input.cols + item.col))
    .map((item) => ({
      kind: 'drift',
      col: item.col,
      row: item.row,
      frameStart: item.startFrame + 1,
      frameEnd: item.endFrame,
      amplitude: round1(Math.abs(item.delta)),
      reason: 'periodic_dedup',
      escalate: false,
      detail: '同块已有周期候选，漂移视为欠采样单调段去重',
    }));
  const drift = {
    kept: driftKept,
    suppressed: driftRaw.suppressed + dedupDetails.length,
    details: [...driftRaw.details, ...dedupDetails],
  };
  const driftBlocks = new Set(drift.kept.map((item) => item.row * input.cols + item.col));

  // 亚块灵敏度（P5-3）：块均值稳定但块内局部闪时，块均值序列不出门限。
  // 逐块取块内 2×2 子格亮度的 min/max 时序，分别做同一套周期分析，
  // 取更强一侧；门限独立（默认 8），漂移块与块均值已告警的块不重复报。
  const subFlickers: Candidate[] = [];
  if (input.subBlock === true) {
    const subThreshold = Math.max(1, input.subBlockMinAmplitude ?? 8);
    for (let index = 0; index < totalBlocks; index += 1) {
      if (driftBlocks.has(index)) continue;
      const meanStats = blockStats[index]!;
      if (meanStats.amplitude >= effectiveMinAmplitude || meanStats.std >= effectiveJitterStd) continue;
      const minValues: number[] = [];
      const maxValues: number[] = [];
      let complete = true;
      for (const record of input.records) {
        const sub = record.sub;
        if (!sub || sub.min[index] === undefined || sub.max[index] === undefined) {
          complete = false;
          break;
        }
        minValues.push(sub.min[index]!);
        maxValues.push(sub.max[index]!);
      }
      if (!complete) continue;
      const maxStats = analyzeSeries(maxValues, input.records, input, durationSec, sampleRate, window, irregularSampling);
      const minStats = analyzeSeries(minValues, input.records, input, durationSec, sampleRate, window, irregularSampling);
      const stats = maxStats.amplitude >= minStats.amplitude ? maxStats : minStats;
      if (!stats.periodic || stats.amplitude < subThreshold) continue;
      subFlickers.push({
        kind: 'flicker',
        sub: true,
        col: index % input.cols,
        row: Math.floor(index / input.cols),
        amplitude: stats.amplitude,
        std: stats.std,
        frequencyHz: stats.frequencyHz,
        crossings: stats.crossings,
        peakIndex: stats.peakIndex,
        peakSign: stats.peakValue >= 0 ? 1 : -1,
        peakAbs: stats.peakAbs,
        severity: stats.amplitude >= subThreshold * 2 ? 'high' : 'medium',
      });
    }
    subFlickers.sort((a, b) => b.amplitude - a.amplitude);
    for (const candidate of subFlickers) flickers.push(candidate);
    flickers.sort((a, b) => b.amplitude - a.amplitude);
  }
  const subMotionFiltered = input.motionFilter !== false && subFlickers.length > 0
    ? suppressMotionCandidates(input, subFlickers, blockSeries, blockResiduals, count, noiseFloor, 'flicker')
    : { kept: subFlickers, suppressed: 0, details: [] as TimelineSuppressedCandidate[] };
  if (subMotionFiltered.suppressed > 0) {
    const keptSet = new Set(subMotionFiltered.kept);
    for (let i = flickers.length - 1; i >= 0; i -= 1) {
      if (flickers[i]!.sub === true && !keptSet.has(flickers[i]!)) flickers.splice(i, 1);
    }
  }

  const jitterCandidates = candidates
    .filter((item) => item.kind === 'jitter' && !driftBlocks.has(item.row * input.cols + item.col))
    .sort((a, b) => b.amplitude - a.amplitude);
  const motionFiltered = input.motionFilter === false
    ? { kept: jitterCandidates, suppressed: 0, details: [] as TimelineSuppressedCandidate[] }
    : suppressMotionCandidates(input, jitterCandidates, blockSeries, blockResiduals, count, noiseFloor, 'jitter');
  for (const [kind, list] of [['flicker', flickers], ['color_flicker', chromaFlickers], ['jitter', motionFiltered.kept]] as const) {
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
        const prefix = candidate.sub === true ? '块内局部（子块极值）' : '';
        anomalies.push({
          kind: 'flicker',
          severity: candidate.severity,
          frameIndex: candidate.peakIndex + 1,
          region,
          frequencyHz: Number(candidate.frequencyHz.toFixed(1)),
          amplitude: Number(candidate.amplitude.toFixed(1)),
          description: `区域 (${candidate.col},${candidate.row}) ${prefix}检测到周期性闪烁：约 ${candidate.frequencyHz.toFixed(1)}Hz，亮度幅度 ${candidate.amplitude.toFixed(1)}（第 ${candidate.peakIndex + 1} 帧最强）`,
        });
      } else if (kind === 'color_flicker') {
        anomalies.push({
          kind: 'color_flicker',
          severity: candidate.severity,
          frameIndex: candidate.peakIndex + 1,
          region,
          frequencyHz: Number(candidate.frequencyHz.toFixed(1)),
          amplitude: Number(candidate.amplitude.toFixed(1)),
          description: `区域 (${candidate.col},${candidate.row}) 检测到周期性色度闪烁：约 ${candidate.frequencyHz.toFixed(1)}Hz，色差幅度 ${candidate.amplitude.toFixed(1)}（第 ${candidate.peakIndex + 1} 帧最强）`,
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
  const suppressions = [
    ...drift.details,
    ...motionFiltered.details,
    ...subMotionFiltered.details,
  ].sort((a, b) => b.amplitude - a.amplitude);
  applySuppressionEscalation(suppressions, effectiveMinAmplitude, input.driftMinDelta ?? 10);
  return {
    anomalies,
    suppressed: motionFiltered.suppressed + subMotionFiltered.suppressed + drift.suppressed,
    suppressions,
    adaptive: adaptiveInfo,
    sampling,
  };
}
