import type {
  Config,
  RiskBudgetReport,
  SceneResult,
  VisionRunSummary,
} from '../types.js';

export function evaluateRiskBudget(
  config: Config,
  scenes: SceneResult[],
  vision: VisionRunSummary,
): RiskBudgetReport {
  const limits = config.gate.riskBudget;
  const usage = {
    deterministicFailures: scenes.reduce(
      (sum, scene) => sum + scene.checks.filter(
        (check) => check.type === 'deterministic' && check.status === 'fail',
      ).length,
      0,
    ),
    unknown: scenes.reduce(
      (sum, scene) => sum + scene.checks.filter((check) => check.status === 'unknown').length,
      0,
    ),
    visualConflicts: vision.conflicts,
    autonomousHighIssues: 0,
    chaosHighIssues: 0,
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
