import test from 'node:test';
import assert from 'node:assert/strict';

import { evaluateRiskBudget } from '../src/risk/engine.js';
import type { Config, VisionRunSummary } from '../src/types.js';

function configWithBudget(budget: Config['gate']['riskBudget']): Config {
  return { gate: { riskBudget: budget } } as unknown as Config;
}

const vision: VisionRunSummary = {
  enabled: true,
  status: 'pass',
  conflicts: 0,
  reasons: [],
  votes: [],
  critiques: [],
  calls: 0,
  cachedCalls: 0,
  inputTokens: 0,
  outputTokens: 0,
} as unknown as VisionRunSummary;

test('风险预算：配置成本上限但存在未计价调用时失败关闭', () => {
  const report = evaluateRiskBudget(
    configWithBudget({ maxCostUsd: 1 }),
    [],
    vision,
    undefined,
    [],
    0.5,
    2,
  );
  assert.equal(report.passed, false);
  assert.equal(report.usage.unpricedCalls, 2);
  assert.match(report.reasons.join('\n'), /未计价/);
});

test('风险预算：未配置上限时未计价调用不阻断', () => {
  const report = evaluateRiskBudget(configWithBudget({}), [], vision, undefined, [], undefined, 3);
  assert.equal(report.passed, true);
  assert.equal(report.usage.unpricedCalls, 3);
});

test('风险预算：已计价成本超过上限时阻断，等于上限时通过', () => {
  const over = evaluateRiskBudget(configWithBudget({ maxCostUsd: 1 }), [], vision, undefined, [], 1.000001);
  assert.equal(over.passed, false);
  assert.match(over.reasons.join('\n'), /超过风险预算/);

  const equal = evaluateRiskBudget(configWithBudget({ maxCostUsd: 1 }), [], vision, undefined, [], 1);
  assert.equal(equal.passed, true);
});

test('风险预算：确定性失败与探索高严重度发现计入用量', () => {
  const scenes = [{
    checks: [
      { type: 'deterministic', status: 'fail' },
      { type: 'probe', status: 'fail' },
      { type: 'vision', status: 'unknown' },
    ],
  }];
  const explore = {
    findings: [
      { source: 'deterministic', severity: 'low' },
      { source: 'autonomous', severity: 'high' },
      { source: 'chaos', severity: 'high' },
    ],
  };
  const report = evaluateRiskBudget(
    configWithBudget({
      maxDeterministicFailures: 1,
      maxUnknown: 0,
      maxAutonomousHighIssues: 0,
      maxChaosHighIssues: 0,
    }),
    scenes as never,
    vision,
    explore as never,
  );
  assert.equal(report.usage.deterministicFailures, 3);
  assert.equal(report.usage.unknown, 1);
  assert.equal(report.usage.autonomousHighIssues, 1);
  assert.equal(report.usage.chaosHighIssues, 1);
  assert.equal(report.passed, false);
});
