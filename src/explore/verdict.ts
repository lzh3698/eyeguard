import type {
  ChaosResult,
  ExplorerBudgetConfig,
  ExplorerFinding,
  ExploreResult,
  Verdict,
} from '../types.js';

export function mergeBudget(
  base: ExplorerBudgetConfig,
  override?: Partial<ExplorerBudgetConfig>,
): ExplorerBudgetConfig {
  return {
    maxSteps: override?.maxSteps ?? base.maxSteps,
    maxMinutes: override?.maxMinutes ?? base.maxMinutes,
    maxTokens: override?.maxTokens ?? base.maxTokens,
  };
}

export function verdictFor(
  status: ExploreResult['status'],
  findings: ExplorerFinding[],
  reason?: string,
  chaos?: ChaosResult,
): { verdict: Verdict; reasons: string[] } {
  const deterministic = findings.filter(
    (finding) => finding.source === 'deterministic' || finding.source === 'invariant',
  );
  const chaosFindings = findings.filter((finding) => finding.source === 'chaos').length;
  const autonomousFindings = findings.filter((finding) => finding.source === 'autonomous').length;
  const reasons: string[] = [];
  if (deterministic.length > 0) {
    reasons.push(`探索发现 ${deterministic.length} 个确定性异常（控制台/日志/进程/网络/不变式）`);
    return { verdict: 'blocked', reasons };
  }
  if (status === 'budget_exhausted') {
    reasons.push(`探索预算耗尽${reason ? `：${reason}` : ''}，覆盖面可能不足`);
  }
  if (status === 'failed') {
    reasons.push(`探索未能正常完成${reason ? `：${reason}` : ''}`);
  }
  if (autonomousFindings > 0) {
    reasons.push(`自主探索发现 ${autonomousFindings} 个异常，需人工复核`);
  }
  if (chaosFindings > 0) {
    reasons.push(`混沌探索发现 ${chaosFindings} 个异常，最高只需人工复核`);
  }
  if (chaos?.status === 'budget_exhausted') {
    reasons.push(`混沌探索预算耗尽${chaos.reason ? `：${chaos.reason}` : ''}`);
  }
  if (chaos?.status === 'error' || chaos?.status === 'refused') {
    reasons.push(`混沌探索未正常执行${chaos.reason ? `：${chaos.reason}` : ''}`);
  }
  if (reasons.length > 0) {
    return { verdict: 'needs_review', reasons };
  }
  return { verdict: 'pass', reasons: [] };
}
