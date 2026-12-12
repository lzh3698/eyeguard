import type {
  CheckResult,
  Config,
  ExploreResult,
  RiskBudgetReport,
  SceneResult,
  VisionRunSummary,
} from '../types.js';

export function evaluateRiskBudget(
  config: Config,
  scenes: SceneResult[],
  vision: VisionRunSummary,
  explore?: ExploreResult,
  extraChecks: CheckResult[] = [],
  costUsd?: number,
  unpricedCalls = 0,
): RiskBudgetReport {
  const limits = config.gate.riskBudget;
  const deterministicFindings = explore
    ? explore.findings.filter(
      (finding) => finding.source === 'deterministic' || finding.source === 'invariant',
    ).length
    : 0;
  const allChecks = [...scenes.flatMap((scene) => scene.checks), ...extraChecks];
  const usage = {
    deterministicFailures: allChecks.filter(
      (check) => (
        check.type === 'deterministic'
        || check.type === 'protocol'
        || check.type === 'metric'
        || check.type === 'probe'
      ) && check.status === 'fail',
    ).length + deterministicFindings,
    unknown: allChecks.filter((check) => check.status === 'unknown').length,
    // Critic 只允许把场景升级为需复核，不能借风险预算间接阻断。
    visualConflicts: vision.conflicts,
    autonomousHighIssues: explore
      ? explore.findings.filter(
        (finding) => finding.source === 'autonomous' && finding.severity === 'high',
      ).length
      : 0,
    chaosHighIssues: explore
      ? explore.findings.filter(
        (finding) => finding.source === 'chaos' && finding.severity === 'high',
      ).length
      : 0,
    ...(costUsd !== undefined ? { costUsd } : {}),
    ...(unpricedCalls > 0 ? { unpricedCalls } : {}),
  };

  const reasons: string[] = [];
  const compare = (label: string, value: number, limit: number | undefined): void => {
    if (limit === undefined) return;
    if (value > limit) reasons.push(`${label} ${value} 超过风险预算 ${limit}`);
  };
  compare('确定性失败', usage.deterministicFailures, limits.maxDeterministicFailures);
  compare('unknown', usage.unknown, limits.maxUnknown);
  compare('视觉冲突', usage.visualConflicts, limits.maxVisualConflicts);
  compare('自主发现高严重度异常', usage.autonomousHighIssues, limits.maxAutonomousHighIssues);
  compare('混沌发现高严重度异常', usage.chaosHighIssues, limits.maxChaosHighIssues);
  if (limits.maxCostUsd !== undefined) {
    // 存在未计价调用时 totalUsd 只是“已计价部分”，直接比较会放行超支；
    // 显式配置了成本上限却无法核对时必须失败关闭。
    if (unpricedCalls > 0) {
      reasons.push(
        `存在 ${unpricedCalls} 次未计价模型调用，无法核对成本预算 $${limits.maxCostUsd.toFixed(6)}（请配置模型单价）`,
      );
    } else if (costUsd !== undefined && costUsd > limits.maxCostUsd) {
      reasons.push(`模型成本 $${costUsd.toFixed(6)} 超过风险预算 $${limits.maxCostUsd.toFixed(6)}`);
    }
  }

  return {
    passed: reasons.length === 0,
    exceeded: reasons.length > 0,
    reasons,
    limits,
    usage,
  };
}
