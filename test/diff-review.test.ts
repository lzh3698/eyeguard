import test from 'node:test';
import assert from 'node:assert/strict';
import type { Config } from '../src/types.js';
import type { ReviewCoverageConfig, ReviewCoverageRequirementConfig } from '../src/review-coverage/types.js';
import { DIFF_REVIEW_BOUNDARY, attachDiffReviewRunVerification, evaluateDiffReview } from '../src/review-coverage/diff-review.js';

function requirement(overrides: Partial<ReviewCoverageRequirementConfig> = {}): ReviewCoverageRequirementConfig {
  return {
    id: 'RULE-ENTRY',
    description: '入口规则',
    category: 'functional',
    paths: ['src/entry.ts'],
    scenes: ['home'],
    checkTypes: ['deterministic'],
    checks: ['首页检查'],
    notApplicable: false,
    ...overrides,
  };
}

function coverage(overrides: Partial<ReviewCoverageConfig> = {}): ReviewCoverageConfig {
  return {
    enabled: true,
    onGap: 'blocked',
    template: false,
    sources: [],
    requirements: [requirement()],
    ...overrides,
  };
}

function config(reviewCoverage: ReviewCoverageConfig | undefined, overrides: Partial<Config> = {}): Config {
  return {
    project: 'diff-review-unit',
    type: 'api',
    configDir: 'C:/fixture',
    configPath: 'C:/fixture/eyeguard.yaml',
    baseline: { dir: '.eyeguard/baselines' },
    reviewCoverage,
    scenes: [{ name: 'home', actions: [], checks: [], templates: [] }],
    joint: { scenarios: [] },
    ...overrides,
  } as unknown as Config;
}

test('diff-review：未启用 review_coverage 时失败闭合且不产生规则命中', () => {
  const report = evaluateDiffReview(config(undefined), ['src/entry.ts']);
  assert.equal(report.schema, 'eyeguard.diff-review/1');
  assert.equal(report.enabled, false);
  assert.equal(report.passed, false);
  assert.equal(report.verdictImpact, 'none');
  assert.equal(report.rules.length, 0);
  assert.match(report.notes.join('；'), /review_coverage 未启用/);
  assert.equal(report.boundary, DIFF_REVIEW_BOUNDARY);
});

test('diff-review：直接路径命中输出规则证据与必须重跑项', () => {
  const report = evaluateDiffReview(config(coverage()), ['src\\entry.ts', './src/entry.ts']);
  assert.equal(report.passed, true);
  assert.equal(report.verdictImpact, 'none');
  assert.deepEqual(report.changedFiles, ['src/entry.ts']);
  assert.equal(report.rules.length, 1);
  const rule = report.rules[0]!;
  assert.equal(rule.ruleId, 'RULE-ENTRY');
  assert.equal(rule.status, 'hit');
  assert.deepEqual(rule.directFiles, ['src/entry.ts']);
  assert.deepEqual(rule.dependencyFiles, []);
  assert.equal(rule.evidence.length, 1);
  assert.equal(rule.evidence[0]!.kind, 'path_glob');
  assert.deepEqual(report.requiredScenes, ['home']);
  assert.deepEqual(report.requiredCheckTypes, ['deterministic']);
  assert.deepEqual(report.requiredChecks, ['首页检查']);
  assert.deepEqual(report.gaps, []);
  assert.deepEqual(report.uncoveredPaths, []);
  assert.ok(report.impact);
});

test('diff-review：仅依赖闭包命中也触发规则并记录证据', () => {
  const report = evaluateDiffReview(config(coverage()), ['src/lib/dep.ts'], {
    'RULE-ENTRY': ['src/lib/dep.ts'],
  });
  assert.equal(report.passed, true);
  const rule = report.rules[0]!;
  assert.deepEqual(rule.directFiles, []);
  assert.deepEqual(rule.dependencyFiles, ['src/lib/dep.ts']);
  assert.equal(rule.evidence[0]!.kind, 'dependency_closure');
  assert.match(rule.evidence[0]!.detail, /依赖闭包/);
  assert.match(report.notes.join('；'), /仅依赖闭包 1/);
});

test('diff-review：未覆盖路径/人工规则/未绑定规则形成缺口并按 on_gap 升级', () => {
  const uncovered = evaluateDiffReview(config(coverage()), ['src/new-file.ts']);
  assert.equal(uncovered.passed, false);
  assert.equal(uncovered.verdictImpact, 'blocked');
  assert.deepEqual(uncovered.uncoveredPaths, ['src/new-file.ts']);
  assert.equal(uncovered.gaps[0]!.kind, 'uncovered_path');
  assert.equal(uncovered.gaps[0]!.file, 'src/new-file.ts');

  const manual = evaluateDiffReview(config(coverage({
    requirements: [requirement({
      notApplicable: true,
      notApplicableReason: '品牌文案人工确认',
      scenes: [],
      checkTypes: [],
      checks: [],
    })],
  })), ['src/entry.ts']);
  assert.equal(manual.passed, false);
  assert.equal(manual.verdictImpact, 'needs_review');
  assert.equal(manual.rules[0]!.status, 'manual');
  assert.equal(manual.gaps[0]!.kind, 'manual_rule');

  const unbound = evaluateDiffReview(config(coverage({
    onGap: 'needs_review',
    requirements: [requirement({ scenes: [], checkTypes: [], checks: [] })],
  })), ['src/entry.ts']);
  assert.equal(unbound.passed, false);
  assert.equal(unbound.verdictImpact, 'needs_review');
  assert.equal(unbound.rules[0]!.status, 'unbound');
  assert.equal(unbound.gaps[0]!.kind, 'unbound_rule');
});

test('diff-review：项目级配置/契约/基线映射不计未覆盖且至少 needs_review', () => {
  const cfg = config(coverage(), {
    configPath: 'C:/fixture/eyeguard.yaml',
    scenes: [{
      name: 'home',
      actions: [],
      checks: [],
      templates: [{ kind: 'contract', spec: 'contracts/api.yaml' }],
    }],
  });
  const report = evaluateDiffReview(cfg, ['contracts/api.yaml', '.eyeguard/baselines/home/baseline.png', 'eyeguard.yaml']);
  assert.equal(report.passed, false);
  assert.equal(report.verdictImpact, 'needs_review');
  assert.deepEqual(report.uncoveredPaths, []);
  assert.deepEqual(report.impactMappedFiles.map((item) => item.kind).sort(), ['baseline', 'config', 'contract']);
  assert.deepEqual(report.gaps, []);
});

test('diff-review：历史运行核对合并按最严结论输出并保留证据', () => {
  const report = evaluateDiffReview(config(coverage()), ['src/entry.ts']);
  assert.equal(report.passed, true);
  const attached = attachDiffReviewRunVerification(report, {
    schema: 'eyeguard.impact-run/1',
    runId: 'run-1',
    requiredScenes: [{ scene: 'home', present: true, completed: false }],
    missingScenes: ['home'],
    missingCheckTypes: ['deterministic'],
    missingChecks: ['首页检查'],
    passed: false,
    verdictImpact: 'blocked',
    notes: ['上次运行未完成必须重跑场景：home'],
    boundary: '边界',
  }, 'latest');
  assert.equal(attached.passed, false);
  assert.equal(attached.verdictImpact, 'blocked');
  assert.equal(attached.runSelection, 'latest');
  assert.equal(attached.runVerification?.runId, 'run-1');
  assert.match(attached.notes.join('；'), /上次运行未完成/);

  const noImpact = attachDiffReviewRunVerification(report, {
    schema: 'eyeguard.impact-run/1',
    runId: 'run-2',
    requiredScenes: [],
    missingScenes: [],
    missingCheckTypes: [],
    missingChecks: [],
    passed: true,
    verdictImpact: 'none',
    notes: [],
    boundary: '边界',
  }, 'explicit');
  assert.equal(noImpact.passed, true);
  assert.equal(noImpact.verdictImpact, 'none');
});
