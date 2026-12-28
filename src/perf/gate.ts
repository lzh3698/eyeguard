// 性能回归门禁的纯比较逻辑（D-505）。采样与环境信息由 scripts/perf-gate.mjs 提供，
// 这里只负责「当前 p95 是否超过基线 20%」以及缺基线时失败闭合，便于单测。
import { createHash } from 'node:crypto';

export interface PerfOperationBaseline {
  p95Ms: number;
  medianMs?: number;
  samples: number;
  workload: string;
}

export interface PerfBaseline {
  schemaVersion: 'eyeguard.perf/1';
  recordedAt: string;
  node: string;
  platform: string;
  cpuModel?: string;
  cpuCount?: number;
  memoryBucketGb?: number;
  hardwareFingerprint?: string;
  thresholdPct: number;
  operations: Record<string, PerfOperationBaseline>;
}

export interface PerfEnvironment {
  platform: string;
  arch: string;
  cpuModel: string;
  cpuCount: number;
  memoryBucketGb: number;
  node?: string;
}

export function environmentFingerprint(env: PerfEnvironment): string {
  const memoryBucketGb = Math.max(1, Math.round(env.memoryBucketGb));
  const hash = createHash('sha256')
    .update(`${env.platform}\0${env.arch}\0${env.cpuModel}\0${env.cpuCount}\0${memoryBucketGb}`)
    .digest('hex')
    .slice(0, 16);
  return `${env.platform}-${env.arch}-${hash}`;
}

export function evaluateBaselineEnvironment(
  baseline: Partial<Pick<PerfBaseline, 'platform' | 'cpuModel' | 'cpuCount' | 'memoryBucketGb' | 'hardwareFingerprint'>>,
  current: PerfEnvironment,
): { compatible: boolean; status: 'matched' | 'skipped_environment'; fingerprint: string; reasons: string[] } {
  const reasons: string[] = [];
  if (baseline.platform && baseline.platform !== current.platform) {
    reasons.push(`平台不一致：基线 ${baseline.platform}，当前 ${current.platform}`);
  }
  if (baseline.cpuModel && baseline.cpuModel !== current.cpuModel) {
    reasons.push(`CPU 型号不一致：基线 ${baseline.cpuModel}，当前 ${current.cpuModel}`);
  }
  if (typeof baseline.cpuCount === 'number' && baseline.cpuCount !== current.cpuCount) {
    reasons.push(`CPU 核数不一致：基线 ${baseline.cpuCount}，当前 ${current.cpuCount}`);
  }
  if (typeof baseline.memoryBucketGb === 'number' && baseline.memoryBucketGb !== current.memoryBucketGb) {
    reasons.push(`内存档位不一致：基线 ${baseline.memoryBucketGb}GB，当前 ${current.memoryBucketGb}GB`);
  }
  const fingerprint = environmentFingerprint(current);
  if (baseline.hardwareFingerprint && baseline.hardwareFingerprint !== fingerprint) {
    reasons.push(`硬件指纹不一致：基线 ${baseline.hardwareFingerprint}，当前 ${fingerprint}`);
  }
  return {
    compatible: reasons.length === 0,
    status: reasons.length === 0 ? 'matched' : 'skipped_environment',
    fingerprint,
    reasons,
  };
}

export interface PerfMeasurement {
  name: string;
  p95Ms: number;
  medianMs: number;
  samples: number;
}

export interface PerfViolation {
  name: string;
  baselineP95Ms: number;
  actualP95Ms: number;
  allowedP95Ms: number;
  ratio: number;
}

export interface PerfComparison {
  ok: boolean;
  thresholdPct: number;
  violations: PerfViolation[];
  missingBaseline: string[];
}

/**
 * 比较当前测量与基线。
 * - 基线缺失对应操作 → 失败（零静默，不允许「没测过就算通过」）。
 * - 基线 p95 <= 0 → 视为无效基线并失败（避免除零把回归吞掉）。
 * - 只有严格超过 `baseline * (1 + thresholdPct/100)` 才算回归；等于阈值不算。
 */
export function comparePerf(
  baseline: PerfBaseline,
  measurements: PerfMeasurement[],
  thresholdPct: number = baseline.thresholdPct,
): PerfComparison {
  const violations: PerfViolation[] = [];
  const missingBaseline: string[] = [];
  for (const measurement of measurements) {
    const recorded = baseline.operations[measurement.name];
    if (!recorded) {
      missingBaseline.push(measurement.name);
      continue;
    }
    if (!(recorded.p95Ms > 0)) {
      violations.push({
        name: measurement.name,
        baselineP95Ms: recorded.p95Ms,
        actualP95Ms: measurement.p95Ms,
        allowedP95Ms: 0,
        ratio: Number.POSITIVE_INFINITY,
      });
      continue;
    }
    const allowedP95Ms = recorded.p95Ms * (1 + thresholdPct / 100);
    if (measurement.p95Ms > allowedP95Ms) {
      violations.push({
        name: measurement.name,
        baselineP95Ms: recorded.p95Ms,
        actualP95Ms: measurement.p95Ms,
        allowedP95Ms,
        ratio: measurement.p95Ms / recorded.p95Ms,
      });
    }
  }
  return {
    ok: violations.length === 0 && missingBaseline.length === 0,
    thresholdPct,
    violations,
    missingBaseline,
  };
}

export interface PerfGateDecision {
  status: 'pass' | 'host_noise_suspected' | 'regression' | 'missing_baseline' | 'skipped_environment';
  ok: boolean;
  thresholdPct: number;
  environment: { compatible: boolean; fingerprint: string; reasons: string[] };
  comparison: PerfComparison;
  explanation: string[];
  noise: {
    hostLoadRatio?: number;
    medianRegression: boolean;
    p95OnlyViolation: boolean;
    spreadRatioActual?: number;
    spreadRatioBaseline?: number;
  };
}

export function classifyPerfGate(input: {
  baseline: PerfBaseline;
  measurements: PerfMeasurement[];
  currentEnvironment?: PerfEnvironment;
  thresholdPct?: number;
  hostLoadRatio?: number;
}): PerfGateDecision {
  const thresholdPct = input.thresholdPct ?? input.baseline.thresholdPct;
  const envResult = input.currentEnvironment
    ? evaluateBaselineEnvironment(input.baseline, input.currentEnvironment)
    : { compatible: true, status: 'matched' as const, fingerprint: input.baseline.hardwareFingerprint ?? 'unchecked', reasons: [] };
  const comparison = comparePerf(input.baseline, input.measurements, thresholdPct);
  const explanation: string[] = [];
  const emptyNoise = { medianRegression: false, p95OnlyViolation: false };
  if (!envResult.compatible) {
    explanation.push('运行环境与基线指纹不一致，已跳过性能回归比较（不伪造成通过/失败）');
    for (const reason of envResult.reasons) explanation.push(reason);
    return {
      status: 'skipped_environment',
      ok: false,
      thresholdPct,
      environment: envResult,
      comparison,
      explanation,
      noise: { ...emptyNoise, ...(input.hostLoadRatio !== undefined ? { hostLoadRatio: input.hostLoadRatio } : {}) },
    };
  }
  if (comparison.missingBaseline.length > 0) {
    explanation.push(`缺少基线操作：${comparison.missingBaseline.join(', ')}`);
    return {
      status: 'missing_baseline',
      ok: false,
      thresholdPct,
      environment: envResult,
      comparison,
      explanation,
      noise: { ...emptyNoise, ...(input.hostLoadRatio !== undefined ? { hostLoadRatio: input.hostLoadRatio } : {}) },
    };
  }
  if (comparison.violations.length === 0) {
    return {
      status: 'pass',
      ok: true,
      thresholdPct,
      environment: envResult,
      comparison,
      explanation: [`${input.measurements.length} 项均未超过基线 ${thresholdPct}%`],
      noise: { ...emptyNoise, ...(input.hostLoadRatio !== undefined ? { hostLoadRatio: input.hostLoadRatio } : {}) },
    };
  }
  let anyMedianRegression = false;
  let spreadRatioActual: number | undefined;
  let spreadRatioBaseline: number | undefined;
  for (const violation of comparison.violations) {
    const recorded = input.baseline.operations[violation.name];
    const actual = input.measurements.find((item) => item.name === violation.name);
    if (!recorded || !actual) continue;
    const baseMedian = recorded.medianMs ?? recorded.p95Ms;
    if (actual.medianMs > baseMedian * (1 + thresholdPct / 100)) anyMedianRegression = true;
    const baseSpread = baseMedian > 0 ? recorded.p95Ms / baseMedian : 1;
    const actualSpread = actual.medianMs > 0 ? actual.p95Ms / actual.medianMs : 1;
    spreadRatioActual = Math.max(spreadRatioActual ?? 0, actualSpread);
    spreadRatioBaseline = Math.max(spreadRatioBaseline ?? 0, baseSpread);
  }
  const highSpread = spreadRatioActual !== undefined && spreadRatioBaseline !== undefined
    && spreadRatioActual > Math.max(spreadRatioBaseline * 1.5, 1.5);
  const highHostLoad = (input.hostLoadRatio ?? 1) >= 1.5;
  const noise = {
    ...(input.hostLoadRatio !== undefined ? { hostLoadRatio: input.hostLoadRatio } : {}),
    medianRegression: anyMedianRegression,
    p95OnlyViolation: !anyMedianRegression,
    ...(spreadRatioActual !== undefined ? { spreadRatioActual } : {}),
    ...(spreadRatioBaseline !== undefined ? { spreadRatioBaseline } : {}),
  };
  if (!anyMedianRegression && (highSpread || highHostLoad)) {
    explanation.push('仅 p95 越界且中位数未回归，同时样本离散度/主机负载显著升高：判定为主机噪声疑似，不作为代码回归阻断');
    if (highSpread && spreadRatioActual && spreadRatioBaseline) {
      explanation.push(`p95/中位数离散度：基线 ${spreadRatioBaseline.toFixed(2)}x → 当前 ${spreadRatioActual.toFixed(2)}x`);
    }
    if (highHostLoad) explanation.push(`主机负载比例：${(input.hostLoadRatio ?? 0).toFixed(2)}x（阈值 1.5x）`);
    return { status: 'host_noise_suspected', ok: true, thresholdPct, environment: envResult, comparison, explanation, noise };
  }
  explanation.push('中位数与 p95 同时越界或缺少离散度/负载噪声证据：按性能回归处理');
  return { status: 'regression', ok: false, thresholdPct, environment: envResult, comparison, explanation, noise };
}
