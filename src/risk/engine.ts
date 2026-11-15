import type {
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
): RiskBudgetReport {
  const limits = config.gate.riskBudget;
  const deterministicFindings = explore
    ? explore.findings.filter(
      (finding) => finding.source === 'deterministic' || finding.source === 'invariant',
    ).length
    : 0;
  const usage = {
    deterministicFailures: scenes.reduce(
      (sum, scene) => sum + scene.checks.filter(
        (check) => (
          check.type === 'deterministic'
          || check.type === 'protocol'
          || check.type === 'metric'
          || check.type === 'probe'
        ) && check.status === 'fail',
      ).length,
      0,
    ) + deterministicFindings,
    unknown: scenes.reduce(
      (sum, scene) => sum + scene.checks.filter((check) => check.status === 'unknown').length,
      0,
    ),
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

  return {
    passed: reasons.length === 0,
    exceeded: reasons.length > 0,
    reasons,
    limits,
    usage,
  };
}
