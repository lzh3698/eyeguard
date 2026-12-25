import test from 'node:test';
import assert from 'node:assert/strict';

import { compileScene } from '../src/checks/compiler.js';
import { evaluateSceneVerdict } from '../src/verdict/engine.js';
import { evaluateReviewCoverage, isExecutedCheckEvidence } from '../src/review-coverage/engine.js';
import type { CheckResult, SceneConfig, SceneResult } from '../src/types.js';
import type { ReviewCoverageConfig } from '../src/review-coverage/types.js';

function verdictInput(checks: CheckResult[], gate: Record<string, unknown> = {}) {
  return {
    checks,
    capture: { consoleErrors: [], pageErrors: [], networkFailures: [], warnings: [] },
    diff: { status: 'not_applicable', threshold: 0.001 },
    baseline: { status: 'not_applicable' },
    gate: { allowUnknown: false, requireAllChecksCompiled: true, ...gate },
    consoleErrorsEnabled: false,
    networkFailuresEnabled: false,
  } as never;
}

function check(overrides: Partial<CheckResult> = {}): CheckResult {
  return {
    id: 'c1',
    source: 'check',
    type: 'deterministic',
    kind: 'expr',
    description: '检查项',
    status: 'pass',
    ...overrides,
  };
}

test('E-106 检查器自验证：假检查/空检查/异常检查编译与判定失败闭合', () => {
  const scene = {
    name: 'self-check',
    actions: [],
    checks: [
      { type: 'deterministic', text: '无法识别的短语' },
      { type: 'protocol' },
      { type: 'unknown-type', expr: 'true' },
      {},
      { type: 'subjective', text: '审美判断' },
    ],
  } as unknown as SceneConfig;
  const compiled = compileScene(scene);
  assert.equal(compiled.length, 5);
  assert.equal(compiled[0]?.type, 'uncompiled');
  assert.equal(compiled[1]?.type, 'uncompiled');
  assert.equal(compiled[2]?.type, 'uncompiled');
  assert.equal(compiled[3]?.type, 'uncompiled');
  assert.equal(compiled[4]?.type, 'subjective');

  const uncompiled = evaluateSceneVerdict(verdictInput(compiled.map((item, index) => check({
    id: item.id,
    type: item.type,
    status: item.type === 'subjective' ? 'manual' : 'uncompiled',
    description: item.description,
    detail: item.reason ?? '无法编译',
    ...(index === 0 ? { detail: '无法编译' } : {}),
  }))));
  assert.equal(uncompiled.verdict, 'blocked');
  const unknown = evaluateSceneVerdict(verdictInput([check({ status: 'unknown', detail: '结果未知' })]));
  assert.notEqual(unknown.verdict, 'pass');
  const manual = check({ type: 'subjective', status: 'manual', detail: '主观项' });
  assert.equal(isExecutedCheckEvidence(manual), false);
  const thrown = evaluateSceneVerdict(verdictInput([check({ status: 'fail', detail: '断言执行出错' })]));
  assert.equal(thrown.verdict, 'blocked');

  const emptyCoverage = evaluateReviewCoverage({
    enabled: true,
    onGap: 'blocked',
    template: false,
    sources: [],
    requirements: [],
  }, []);
  assert.equal(emptyCoverage.passed, false);
  assert.equal(emptyCoverage.verdictImpact, 'blocked');

  const config: ReviewCoverageConfig = {
    enabled: true,
    onGap: 'needs_review',
    template: false,
    sources: [],
    requirements: [{
      id: 'REQ-SELF',
      description: '缺少检查证据的假通过',
      category: 'functional',
      scenes: ['main'],
      checkTypes: ['deterministic'],
      checks: ['声明的检查'],
      notApplicable: false,
    }],
  };
  const sceneResult = { name: 'main', checks: [] } as unknown as SceneResult;
  const missingEvidence = evaluateReviewCoverage(config, [sceneResult]);
  assert.equal(missingEvidence.passed, false);
  assert.equal(missingEvidence.verdictImpact, 'needs_review');
  assert.equal(missingEvidence.uncovered, 1);
});

test('E-106 检查器自验证：重复运行结果确定性一致', () => {
  const config: ReviewCoverageConfig = {
    enabled: true,
    onGap: 'blocked',
    template: false,
    sources: [],
    requirements: [{
      id: 'REQ-STABLE',
      description: '重复运行结果一致',
      category: 'functional',
      scenes: ['main'],
      checkTypes: ['deterministic'],
      checks: ['检查项'],
      notApplicable: false,
    }],
  };
  const sceneResult = { name: 'main', checks: [check()] } as unknown as SceneResult;
  const first = JSON.stringify(evaluateReviewCoverage(config, [sceneResult]));
  for (let round = 0; round < 5; round += 1) {
    assert.equal(JSON.stringify(evaluateReviewCoverage(config, [sceneResult])), first);
  }
  const compileA = JSON.stringify(compileScene({ name: 'stable', actions: [], checks: [{ type: 'deterministic', expr: 'true', description: 'ok' }] } as SceneConfig));
  const compileB = JSON.stringify(compileScene({ name: 'stable', actions: [], checks: [{ type: 'deterministic', expr: 'true', description: 'ok' }] } as SceneConfig));
  assert.equal(compileA, compileB);
});
