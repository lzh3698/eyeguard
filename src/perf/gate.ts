// 性能回归门禁的纯比较逻辑（D-505）。采样与环境信息由 scripts/perf-gate.mjs 提供，
// 这里只负责「当前 p95 是否超过基线 20%」以及缺基线时失败闭合，便于单测。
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
  thresholdPct: number;
  operations: Record<string, PerfOperationBaseline>;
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
