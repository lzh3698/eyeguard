import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { loadConfig } from '../src/config/load.js';
import { evaluateReviewCoverage } from '../src/review-coverage/engine.js';
import {
  evaluateReviewCompleteness,
  REVIEW_COMPLETENESS_BOUNDARY,
  type ReviewCompletenessInput,
} from '../src/review-coverage/completeness.js';
import type {
  ChangeImpactReport,
  ImpactRunVerification,
  ReviewCoverageConfig,
  ReviewCoverageReport,
  ReviewCoverageRequirementConfig,
} from '../src/review-coverage/types.js';
import type { CheckResult, SceneResult } from '../src/types.js';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const cli = path.join(root, '.tmp/test-build/src/cli/index.js');

function check(overrides: Partial<CheckResult> = {}): CheckResult {
  return {
    id: 'c1',
    source: 'check',
    type: 'deterministic',
    kind: 'expr',
    description: '页面存在主标题',
    status: 'pass',
    detail: '通过，返回值：true',
    expr: 'document.querySelector("h1")',
    ...overrides,
  };
}

function scene(name: string, checks: CheckResult[], error?: string): SceneResult {
  return {
    name,
    checks,
    ...(error ? { error } : {}),
  } as unknown as SceneResult;
}

function requirement(overrides: Partial<ReviewCoverageRequirementConfig> = {}): ReviewCoverageRequirementConfig {
  return {
    id: 'REQ-1',
    description: '首页主标题可见',
    category: 'functional',
    scenes: ['home'],
    checkTypes: ['deterministic'],
    checks: ['页面存在主标题'],
    notApplicable: false,
    ...overrides,
  };
}

function config(overrides: Partial<ReviewCoverageConfig> = {}): ReviewCoverageConfig {
  return {
    enabled: true,
    onGap: 'blocked',
    template: false,
    sources: [],
    requirements: [requirement()],
    ...overrides,
  };
}

function evaluate(
  scenes: SceneResult[],
  cfg: ReviewCoverageConfig = config(),
  options: Omit<Partial<ReviewCompletenessInput>, 'config' | 'coverage' | 'scenes'> = {},
) {
  const extraChecks = options.extraChecks ?? [];
  const coverage = evaluateReviewCoverage(cfg, scenes, extraChecks);
  return evaluateReviewCompleteness({
    config: cfg,
    coverage,
    scenes,
    extraChecks,
    ...options,
  });
}

function passedCoverage(): ReviewCoverageReport {
  return {
    schema: 'eyeguard.review-coverage/1',
    enabled: true,
    passed: true,
    onGap: 'blocked',
    verdictImpact: 'none',
    total: 1,
    covered: 1,
    notApplicable: 0,
    uncovered: 0,
    coverageRate: 100,
    missing: [],
    items: [{
      id: 'REQ-1',
      description: '首页主标题可见',
      category: 'functional',
      status: 'covered',
      scenes: ['home'],
      checkTypes: ['deterministic'],
      checks: ['页面存在主标题'],
      matchedScenes: ['home'],
      matchedCheckIds: ['home/c1'],
      evidence: [{
        scene: 'home',
        id: 'c1',
        type: 'deterministic',
        description: '页面存在主标题',
        status: 'pass',
      }],
    }],
    notes: [],
    boundary: 'boundary',
  };
}

test('完备性门禁：全部覆盖且证据完整时通过，disabled 时不产生缺口', () => {
  const ok = evaluate([scene('home', [check()])]);
  assert.equal(ok.schema, 'eyeguard.review-completeness/1');
  assert.equal(ok.enabled, true);
  assert.equal(ok.passed, true);
  assert.equal(ok.verdictImpact, 'none');
  assert.deepEqual(ok.gaps, []);
  assert.deepEqual(ok.gapKinds, []);
  assert.equal(ok.totalRequirements, 1);
  assert.equal(ok.covered, 1);
  assert.equal(ok.boundary, REVIEW_COMPLETENESS_BOUNDARY);
  assert.match(ok.notes.join('\n'), /审查项 1/);
  // 只有 expr 没有 detail 的检查项同样具备证据内容
  const exprOnly = evaluate([scene('home', [check({ detail: undefined })])]);
  assert.equal(exprOnly.passed, true);
  // evaluated=true 的 unknown 检查项按已评估证据处理
  const evaluatedUnknown = evaluate([scene('home', [check({ status: 'unknown', detail: undefined, expr: undefined, evaluated: true })])]);
  assert.equal(evaluatedUnknown.passed, true);
  // 未启用时直接通过
  const disabled = evaluate([scene('home', [check()])], config({ enabled: false }));
  assert.equal(disabled.enabled, false);
  assert.equal(disabled.passed, true);
  assert.match(disabled.notes.join('\n'), /未启用/);
});

test('完备性门禁：删除检查项、需求无检查项或绑定场景无检查项均失败闭合', () => {
  const deleted = evaluate([scene('home', [])]);
  assert.equal(deleted.passed, false);
  assert.equal(deleted.verdictImpact, 'blocked');
  assert.ok(deleted.gapKinds.includes('requirement_without_checks'));
  assert.ok(deleted.gaps.some((gap) => (
    gap.kind === 'requirement_without_checks'
    && gap.requirementId === 'REQ-1'
    && gap.detail.includes('页面存在主标题')
    && gap.refs.includes('页面存在主标题')
  )));
  assert.match(deleted.notes.join('\n'), /完备性缺口/);

  const unbound = evaluate([scene('home', [check()])], config({
    requirements: [requirement({ scenes: [], checkTypes: [], checks: [] })],
  }));
  assert.equal(unbound.passed, false);
  assert.ok(unbound.gaps.some((gap) => gap.kind === 'requirement_without_checks' && gap.detail.includes('未绑定任何')));
  assert.equal(unbound.verdictImpact, 'blocked');

  const sceneWithoutChecks = evaluate([scene('home', [])], config({
    requirements: [requirement({ checkTypes: [], checks: [] })],
  }));
  assert.equal(sceneWithoutChecks.passed, false);
  assert.ok(sceneWithoutChecks.gaps.some((gap) => gap.kind === 'requirement_without_checks' && gap.detail.includes('绑定场景内没有任何检查项')));

  const noRequirements = evaluate([scene('home', [check()])], config({ requirements: [] }));
  assert.equal(noRequirements.passed, false);
  assert.ok(noRequirements.gaps.some((gap) => gap.kind === 'requirement_without_checks' && gap.detail.includes('未声明任何审查项')));

  const needsReview = evaluate([scene('home', [])], config({ onGap: 'needs_review' }));
  assert.equal(needsReview.passed, false);
  assert.equal(needsReview.verdictImpact, 'needs_review');
});

test('完备性门禁：检查未编译时即使其他证据覆盖需求也不得 pass', () => {
  const report = evaluate([
    scene('home', [
      check(),
      check({ id: 'c2', type: 'uncompiled', status: 'uncompiled', description: '无法编译的检查', detail: '语法错误' }),
    ]),
  ]);
  assert.equal(report.passed, false);
  assert.equal(report.verdictImpact, 'blocked');
  assert.ok(report.gapKinds.includes('check_uncompiled'));
  assert.ok(report.gaps.some((gap) => (
    gap.kind === 'check_uncompiled'
    && gap.detail.includes('home/c2')
    && gap.detail.includes('语法错误')
    && gap.refs.includes('home/c2')
  )));
});

test('完备性门禁：覆盖项缺少证据内容或证据数组为空均失败闭合', () => {
  const stripped = evaluate([scene('home', [check({ detail: undefined, expr: undefined, evaluated: undefined })])]);
  assert.equal(stripped.passed, false);
  assert.ok(stripped.gaps.some((gap) => (
    gap.kind === 'evidence_missing'
    && gap.requirementId === 'REQ-1'
    && gap.detail.includes('缺少证据内容')
    && gap.refs.includes('home/c1')
  )));

  const emptyEvidence = evaluateReviewCompleteness({
    config: config(),
    coverage: {
      ...passedCoverage(),
      items: [{ ...passedCoverage().items[0]!, evidence: [] }],
    },
    scenes: [scene('home', [check()])],
  });
  assert.equal(emptyEvidence.passed, false);
  assert.ok(emptyEvidence.gaps.some((gap) => gap.kind === 'evidence_missing' && gap.detail.includes('证据为空')));

  const missingCheck = evaluateReviewCompleteness({
    config: config(),
    coverage: {
      ...passedCoverage(),
      items: [{
        ...passedCoverage().items[0]!,
        evidence: [{
          scene: 'home',
          id: 'ghost',
          type: 'deterministic',
          description: '不存在的检查',
          status: 'pass',
        }],
      }],
    },
    scenes: [scene('home', [check()])],
  });
  assert.equal(missingCheck.passed, false);
  assert.ok(missingCheck.gaps.some((gap) => gap.kind === 'evidence_missing' && gap.detail.includes('证据引用的检查项不存在：home/ghost')));

  const notExecuted = evaluateReviewCompleteness({
    config: config(),
    coverage: {
      ...passedCoverage(),
      items: [{
        ...passedCoverage().items[0]!,
        evidence: [{
          scene: 'home',
          id: 'c1',
          type: 'deterministic',
          description: '页面存在主标题',
          status: 'not_run',
        }],
      }],
    },
    scenes: [scene('home', [check({ status: 'not_run', detail: undefined })])],
  });
  assert.equal(notExecuted.passed, false);
  assert.ok(notExecuted.gaps.some((gap) => gap.kind === 'evidence_missing' && gap.detail.includes('证据引用的检查项未执行：home/c1')));

  const runLevel = evaluate([], config({
    requirements: [requirement({ scenes: [], checkTypes: ['deterministic'], checks: ['页面存在主标题'] })],
  }), {
    extraChecks: [check({ id: 'run-check' })],
  });
  assert.equal(runLevel.passed, true);
  assert.equal(runLevel.covered, 1);
});

test('完备性门禁：适用性未说明、缺场景与未执行检查项均失败闭合', () => {
  const unexplained = evaluate([scene('home', [check()])], config({
    requirements: [requirement({
      scenes: [],
      checkTypes: [],
      checks: [],
      notApplicable: true,
    })],
  }));
  assert.equal(unexplained.passed, false);
  assert.ok(unexplained.gaps.some((gap) => (
    gap.kind === 'applicability_unexplained'
    && gap.requirementId === 'REQ-1'
    && gap.detail.includes('未说明理由')
  )));

  const explained = evaluate([scene('home', [check()])], config({
    requirements: [requirement({
      scenes: [],
      checkTypes: [],
      checks: [],
      notApplicable: true,
      notApplicableReason: '纯审美不纳入自动化',
    })],
  }));
  assert.equal(explained.passed, true);
  assert.equal(explained.notApplicable, 1);

  const missingScene = evaluate([scene('home', [check()])], config({
    requirements: [requirement({ scenes: ['missing'] })],
  }));
  assert.equal(missingScene.passed, false);
  assert.ok(missingScene.gaps.some((gap) => gap.kind === 'evidence_missing' && gap.detail.includes('缺少或未完成场景证据：missing')));

  const failedScene = evaluate([scene('home', [check()], '启动失败')]);
  assert.equal(failedScene.passed, false);
  assert.ok(failedScene.gaps.some((gap) => gap.kind === 'evidence_missing' && gap.detail.includes('缺少或未完成场景证据：home')));

  const notRun = evaluate([scene('home', [check({ status: 'not_run', detail: undefined, expr: undefined })])]);
  assert.equal(notRun.passed, false);
  assert.ok(notRun.gaps.some((gap) => gap.kind === 'evidence_missing' && gap.detail.includes('检查项未执行：页面存在主标题')));
  assert.ok(notRun.gaps.some((gap) => gap.kind === 'evidence_missing' && gap.detail.includes('缺少检查类型证据：deterministic')));

  const crossScene = evaluate(
    [scene('home', [check()]), scene('other', [check({ id: 'c9', description: '别的检查' })])],
    config({
      requirements: [requirement({ scenes: ['home'], checkTypes: [], checks: ['别的检查'] })],
    }),
  );
  assert.equal(crossScene.passed, false);
  assert.ok(crossScene.gaps.some((gap) => gap.kind === 'requirement_without_checks' && gap.detail.includes('检查项未在绑定场景执行：别的检查')));

  const sceneHasCheckMissingSelector = evaluate(
    [scene('home', [check()])],
    config({
      requirements: [requirement({ scenes: ['home'], checkTypes: [], checks: ['页面存在主标题', '第二个检查'] })],
    }),
  );
  assert.equal(sceneHasCheckMissingSelector.passed, false);
  assert.ok(sceneHasCheckMissingSelector.gaps.some((gap) => gap.kind === 'requirement_without_checks' && gap.detail.includes('需求绑定的检查项不存在：第二个检查')));

  const uncoveredFallback = evaluateReviewCompleteness({
    config: config(),
    coverage: {
      ...passedCoverage(),
      passed: false,
      covered: 0,
      uncovered: 1,
      coverageRate: 0,
      missing: ['REQ-1'],
      items: [{
        ...passedCoverage().items[0]!,
        status: 'uncovered',
        evidence: [],
        reason: '自定义缺口原因',
      }],
    },
    scenes: [scene('home', [check()])],
  });
  assert.equal(uncoveredFallback.passed, false);
  assert.ok(uncoveredFallback.gaps.some((gap) => gap.kind === 'evidence_missing' && gap.detail.includes('审查项未覆盖：REQ-1')));
});

test('完备性门禁：证据产物缺失、无效或与重算不一致均按证据缺失失败闭合', () => {
  const scenes = [scene('home', [check()])];
  const coverage = evaluateReviewCoverage(config(), scenes);
  const base: ReviewCompletenessInput = { config: config(), coverage, scenes };

  const missing = evaluateReviewCompleteness({ ...base, evidence: { coverageArtifact: 'missing' } });
  assert.equal(missing.passed, false);
  assert.ok(missing.gaps.some((gap) => gap.kind === 'evidence_missing' && gap.detail === '证据文件缺失：review-coverage.json' && gap.refs.includes('review-coverage.json')));

  const invalid = evaluateReviewCompleteness({ ...base, evidence: { coverageArtifact: 'invalid' } });
  assert.ok(invalid.gaps.some((gap) => gap.kind === 'evidence_missing' && gap.detail === '证据文件无效：review-coverage.json'));

  const matching = evaluateReviewCompleteness({
    ...base,
    evidence: { coverageArtifact: 'present', storedCoverage: coverage },
  });
  assert.equal(matching.passed, true);

  const mismatched = evaluateReviewCompleteness({
    ...base,
    evidence: {
      coverageArtifact: 'present',
      storedCoverage: {
        ...coverage,
        covered: 0,
        uncovered: 1,
        passed: false,
        missing: ['REQ-1'],
        items: [{ ...coverage.items[0]!, status: 'uncovered' }],
      },
    },
  });
  assert.equal(mismatched.passed, false);
  assert.ok(mismatched.gaps.some((gap) => gap.kind === 'evidence_missing' && gap.detail.includes('记录证据与重算结果不一致')));

  const tamperedEvidence = evaluateReviewCompleteness({
    ...base,
    evidence: {
      coverageArtifact: 'present',
      storedCoverage: {
        ...coverage,
        items: [{ ...coverage.items[0]!, evidence: [] }],
      },
    },
  });
  assert.equal(tamperedEvidence.passed, false);
  assert.ok(tamperedEvidence.gaps.some((gap) => gap.kind === 'evidence_missing' && gap.detail.includes('记录证据与重算结果不一致')));

  const resultMismatch = evaluateReviewCompleteness({
    ...base,
    evidence: {
      coverageArtifact: 'present',
      storedCoverage: coverage,
      resultCoverage: {
        ...coverage,
        items: [{ ...coverage.items[0]!, evidence: [] }],
      },
    },
  });
  assert.equal(resultMismatch.passed, false);
  assert.ok(resultMismatch.gaps.some((gap) => gap.kind === 'evidence_missing' && gap.detail.includes('运行结果记录的覆盖矩阵证据与重算结果不一致')));

  const malformedStored = evaluateReviewCompleteness({
    ...base,
    evidence: {
      coverageArtifact: 'present',
      storedCoverage: { schema: 'bad' } as unknown as ReviewCoverageReport,
    },
  });
  assert.ok(malformedStored.gaps.some((gap) => gap.kind === 'evidence_missing' && gap.detail.includes('记录证据与重算结果不一致')));

  const extraMissing = evaluateReviewCompleteness({
    ...base,
    evidence: { coverageArtifact: 'present', storedCoverage: coverage, missingFiles: ['result.json#reviewCoverage'] },
  });
  assert.equal(extraMissing.passed, false);
  assert.ok(extraMissing.gaps.some((gap) => gap.kind === 'evidence_missing' && gap.detail === '证据缺失：result.json#reviewCoverage'));
});

test('完备性门禁：汇总 E-003 变更影响与历史运行漏跑缺口', () => {
  const scenes = [scene('home', [check()])];
  const coverage = evaluateReviewCoverage(config(), scenes);
  const changeImpact: ChangeImpactReport = {
    schema: 'eyeguard.change-impact/1',
    enabled: true,
    passed: false,
    verdictImpact: 'blocked',
    onGap: 'blocked',
    changedFiles: ['README.md'],
    items: [
      {
        requirementId: 'REQ-UNBOUND',
        description: '未绑定需求',
        category: 'functional',
        status: 'unbound',
        matchedFiles: ['src/a.ts'],
        paths: ['src/**'],
        scenes: [],
        checkTypes: [],
        checks: [],
      },
      {
        requirementId: 'REQ-HUMAN',
        description: '人工需求',
        category: 'functional',
        status: 'human',
        matchedFiles: ['src/b.ts'],
        paths: ['src/**'],
        scenes: [],
        checkTypes: [],
        checks: [],
      },
      {
        requirementId: 'REQ-1',
        description: '首页主标题可见',
        category: 'functional',
        status: 'impacted',
        matchedFiles: ['src/c.ts'],
        paths: ['src/**'],
        scenes: ['home'],
        checkTypes: ['deterministic'],
        checks: ['页面存在主标题'],
      },
    ],
    uncoveredFiles: ['README.md'],
    requiredScenes: ['home'],
    requiredCheckTypes: ['deterministic'],
    requiredChecks: ['页面存在主标题'],
    requirementsWithoutPaths: [],
    configChanged: false,
    contracts: [],
    baselines: [],
    notes: [],
    boundary: 'boundary',
  };
  const verification: ImpactRunVerification = {
    schema: 'eyeguard.impact-run/1',
    runId: 'run-1',
    requiredScenes: [{ scene: 'home', present: false, completed: false }],
    missingScenes: ['home'],
    missingCheckTypes: ['deterministic'],
    missingChecks: ['页面存在主标题'],
    passed: false,
    verdictImpact: 'blocked',
    notes: [],
    boundary: 'boundary',
  };
  const report = evaluateReviewCompleteness({
    config: config(),
    coverage,
    scenes,
    changeImpact,
    runVerification: verification,
  });
  assert.equal(report.passed, false);
  assert.equal(report.verdictImpact, 'blocked');
  assert.deepEqual(report.changeImpact, {
    evaluated: true,
    uncoveredFiles: ['README.md'],
    runVerificationPassed: false,
  });
  assert.ok(report.gaps.some((gap) => gap.kind === 'change_impact_gap' && gap.refs.includes('README.md')));
  assert.ok(report.gaps.some((gap) => gap.kind === 'change_impact_gap' && gap.requirementId === 'REQ-UNBOUND'));
  assert.ok(report.gaps.some((gap) => gap.kind === 'change_impact_gap' && gap.requirementId === 'REQ-HUMAN'));
  assert.ok(report.gaps.some((gap) => gap.kind === 'change_impact_gap' && gap.detail.includes('历史运行漏跑场景：home')));
  assert.ok(report.gaps.some((gap) => gap.kind === 'change_impact_gap' && gap.detail.includes('历史运行漏跑检查类型：deterministic')));
  assert.ok(report.gaps.some((gap) => gap.kind === 'change_impact_gap' && gap.detail.includes('历史运行漏跑检查项：页面存在主标题')));
  assert.match(report.notes.join('\n'), /E-003 变更影响已核对/);

  const humanOnly = evaluateReviewCompleteness({
    config: config(),
    coverage,
    scenes,
    changeImpact: {
      ...changeImpact,
      verdictImpact: 'needs_review',
      uncoveredFiles: [],
      items: [changeImpact.items[1]!],
    },
  });
  assert.equal(humanOnly.passed, false);
  assert.equal(humanOnly.verdictImpact, 'needs_review');
  assert.ok(humanOnly.gaps.every((gap) => gap.kind === 'change_impact_gap'));

  const failedVerificationFallback = evaluateReviewCompleteness({
    config: config(),
    coverage,
    scenes,
    changeImpact: {
      ...changeImpact,
      passed: true,
      verdictImpact: 'none',
      uncoveredFiles: [],
      items: [],
    },
    runVerification: { ...verification, missingScenes: [], missingCheckTypes: [], missingChecks: [] },
  });
  assert.equal(failedVerificationFallback.passed, false);
  assert.ok(failedVerificationFallback.gaps.some((gap) => gap.kind === 'change_impact_gap' && gap.detail.includes('历史运行核对未通过：run-1')));
});

function runCliAsync(args: string[], cwd: string): Promise<{ status: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile(process.execPath, [cli, ...args], {
      cwd,
      encoding: 'utf8',
      timeout: 60000,
      windowsHide: true,
    }, (error, stdout, stderr) => {
      const status = typeof (error as NodeJS.ErrnoException | null)?.code === 'number'
        ? (error as unknown as { code: number }).code
        : 0;
      resolve({ status, stdout: stdout ?? '', stderr: stderr ?? '' });
    });
  });
}

test('CLI completeness：审计产物、最近运行与删除证据反例', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'eyeguard-completeness-'));
  try {
    const configPath = path.join(dir, 'eyeguard.yaml');
    await writeFile(configPath, `project: completeness-cli
type: api
api:
  base_url: http://127.0.0.1:1
review_coverage:
  enabled: true
  template: false
  requirements:
    - id: REQ-HEALTH
      description: 健康检查返回 200
      category: functional
      scenes: [health]
      check_types: [protocol]
      checks: ["健康检查 200"]
scenes:
  - name: health
    actions: []
    checks:
      - type: protocol
        expr: "true"
        description: "健康检查 200"
`, 'utf8');
    const runDir = path.join(dir, '.eyeguard', 'runs', 'run-1');
    await mkdir(runDir, { recursive: true });
    const result = {
      runId: 'run-1',
      createdAt: '2026-12-25T00:00:00.000Z',
      project: 'completeness-cli',
      summary: {},
      scenes: [{
        name: 'health',
        checks: [{
          id: 'chk-1',
          source: 'check',
          type: 'protocol',
          kind: 'expr',
          description: '健康检查 200',
          status: 'pass',
          detail: '通过，返回值：true',
          expr: 'true',
        }],
      }],
    };
    await writeFile(path.join(runDir, 'result.json'), JSON.stringify(result), 'utf8');
    const loaded = await loadConfig(configPath);
    const coverage = evaluateReviewCoverage(loaded.reviewCoverage, result.scenes as unknown as SceneResult[]);
    const storedResult = { ...result, reviewCoverage: coverage };
    await writeFile(path.join(runDir, 'result.json'), JSON.stringify(storedResult), 'utf8');
    const artifactPath = path.join(runDir, 'review-coverage.json');
    await writeFile(artifactPath, JSON.stringify(coverage), 'utf8');

    const passed = await runCliAsync(['completeness', '-c', configPath, '--run', 'run-1', '--json'], dir);
    assert.equal(passed.status, 0, `${passed.stdout}\n${passed.stderr}`);
    const parsed = JSON.parse(passed.stdout) as Record<string, unknown>;
    assert.equal(parsed.schema, 'eyeguard.review-completeness/1');
    assert.equal(parsed.passed, true);
    assert.equal(parsed.runId, 'run-1');
    assert.equal(parsed.runSelection, 'explicit');

    const text = await runCliAsync(['completeness', '-c', configPath, '--run', 'latest'], dir);
    assert.equal(text.status, 0, `${text.stdout}\n${text.stderr}`);
    assert.match(text.stdout, /审查完备性门禁：通过/);
    assert.match(text.stdout, /运行 run-1/);

    const latest = await runCliAsync(['completeness', '-c', configPath, '--json'], dir);
    assert.equal(latest.status, 0, `${latest.stdout}\n${latest.stderr}`);
    assert.equal((JSON.parse(latest.stdout) as Record<string, unknown>).runSelection, 'latest');

    const changedFile = path.join(dir, 'changed.txt');
    await writeFile(changedFile, 'README.md\n', 'utf8');
    const impacted = await runCliAsync(['completeness', '-c', configPath, '--run', 'run-1', '--files', changedFile, '--json'], dir);
    assert.equal(impacted.status, 2, `${impacted.stdout}\n${impacted.stderr}`);
    const impactedJson = JSON.parse(impacted.stdout) as {
      passed: boolean;
      gaps: Array<{ kind: string; detail: string }>;
      changeImpact?: { evaluated: boolean; runVerificationPassed?: boolean };
    };
    assert.equal(impactedJson.passed, false);
    assert.equal(impactedJson.changeImpact?.evaluated, true);
    assert.ok(impactedJson.gaps.some((gap) => gap.kind === 'change_impact_gap' && gap.detail.includes('README.md')));

    const resultPath = path.join(runDir, 'result.json');
    const tamperedResult = JSON.parse(await readFile(resultPath, 'utf8')) as {
      reviewCoverage?: { items?: Array<{ evidence?: unknown[] }> };
    };
    if (tamperedResult.reviewCoverage?.items?.[0]) tamperedResult.reviewCoverage.items[0].evidence = [];
    await writeFile(resultPath, JSON.stringify(tamperedResult), 'utf8');
    const mismatch = await runCliAsync(['completeness', '-c', configPath, '--run', 'run-1', '--json'], dir);
    assert.equal(mismatch.status, 2, `${mismatch.stdout}\n${mismatch.stderr}`);
    const mismatchJson = JSON.parse(mismatch.stdout) as { gaps: Array<{ detail: string }> };
    assert.ok(mismatchJson.gaps.some((gap) => gap.detail.includes('运行结果记录的覆盖矩阵证据与重算结果不一致')));
    await writeFile(resultPath, JSON.stringify(storedResult), 'utf8');

    await rm(artifactPath);
    const missing = await runCliAsync(['completeness', '-c', configPath, '--run', 'run-1', '--json'], dir);
    assert.equal(missing.status, 2, `${missing.stdout}\n${missing.stderr}`);
    const missingJson = JSON.parse(missing.stdout) as { passed: boolean; gaps: Array<{ kind: string; detail: string }> };
    assert.equal(missingJson.passed, false);
    assert.ok(missingJson.gaps.some((gap) => gap.kind === 'evidence_missing' && gap.detail === '证据文件缺失：review-coverage.json'));

    const disabledConfig = path.join(dir, 'disabled.yaml');
    await writeFile(disabledConfig, `project: completeness-disabled
type: api
api:
  base_url: http://127.0.0.1:1
scenes:
  - name: health
    actions: []
    checks: []
`, 'utf8');
    const disabled = await runCliAsync(['completeness', '-c', disabledConfig, '--json'], dir);
    assert.equal(disabled.status, 2);
    assert.match(disabled.stderr, /review_coverage\.enabled/);

    const noRun = await runCliAsync(['completeness', '-c', configPath, '--run', 'missing-run', '--json'], dir);
    assert.equal(noRun.status, 2);
    assert.match(noRun.stderr, /找不到运行结果/);
    await rm(path.join(dir, '.eyeguard'), { recursive: true, force: true });
    const noLatest = await runCliAsync(['completeness', '-c', configPath, '--json'], dir);
    assert.equal(noLatest.status, 2);
    assert.match(noLatest.stderr, /找不到项目 completeness-cli 的历史运行结果/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
