// HTML 报告共享标签与格式化工具。拆分自 report/html.ts，输出必须逐字节稳定（见 test/report-golden.test.ts）。
import type {
  CheckStatus,
  IssueSeverity,
  PerfBaselineComparison,
  Verdict,
  VisionVerdict,
} from '../../../types.js';

export const STATUS_LABEL: Record<CheckStatus, string> = {
  pass: '通过',
  fail: '失败',
  unknown: '未知',
  manual: '人工',
  uncompiled: '未编译',
  not_run: '未执行',
  not_applicable: '不适用',
};

export const VISION_LABEL: Record<VisionVerdict, string> = {
  pass: '通过',
  fail: '失败',
  unknown: '未知',
};

export const VISION_CLASS: Record<VisionVerdict, string> = {
  pass: 'ok',
  fail: 'bad',
  unknown: 'warn',
};

export function formatCost(value: number | undefined): string {
  return value === undefined ? '未配置单价' : `$${value.toFixed(6)}`;
}

export function describePerfBaseline(baseline: PerfBaselineComparison): string {
  const p95 = baseline.baseline
    ? `p95 ${baseline.baseline.p95Ms}ms → ${baseline.current.p95Ms}ms`
    : '';
  if (baseline.status === 'missing') {
    return '缺少已批准的性能基线（结论最高需复核）';
  }
  if (baseline.status === 'environment_mismatch') {
    return `环境不一致（基线 perf.isolated=${baseline.baselineIsolated}，当前 ${baseline.currentIsolated}）${p95 ? ` · ${p95}` : ''}`;
  }
  if (baseline.status === 'regressed') {
    return `回退：${baseline.regressions.join('；')}`;
  }
  return `在容差 ${baseline.tolerancePct}% 内${p95 ? `（${p95}）` : ''}`;
}

export const STATUS_CLASS: Record<CheckStatus, string> = {
  pass: 'ok',
  fail: 'bad',
  unknown: 'warn',
  manual: 'note',
  uncompiled: 'bad',
  not_run: 'muted',
  not_applicable: 'muted',
};

export function verdictClass(verdict: Verdict): string {
  return verdict === 'pass' ? 'pass' : verdict === 'needs_review' ? 'review' : 'blocked';
}

export const SEVERITY_LABEL: Record<IssueSeverity, string> = {
  low: '低',
  medium: '中',
  high: '高',
};

export const SEVERITY_CLASS: Record<IssueSeverity, string> = {
  low: 'note',
  medium: 'warn',
  high: 'bad',
};

