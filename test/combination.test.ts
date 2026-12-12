import test from 'node:test';
import assert from 'node:assert/strict';

import {
  describeRow,
  generateCoveringArray,
  verifyCoverage,
  type MatrixAssignment,
  type MatrixDimension,
} from '../src/coverage/matrix.js';
import {
  VERDICT_PAIRWISE_DIMENSIONS,
  VERDICT_TRIPLE_DIMENSIONS,
  verdictPairwiseConstraint,
} from '../src/coverage/matrices.js';
import { evaluateSceneVerdict, type SceneVerdictInput } from '../src/verdict/engine.js';
import type {
  BaselineStatus,
  CheckResult,
  CheckStatus,
  CheckType,
  CriticResult,
  DiffResult,
  Verdict,
} from '../src/types.js';

const RANK: Record<Verdict, number> = { pass: 0, needs_review: 1, blocked: 2 };

function raise(current: Verdict, next: Verdict): Verdict {
  return RANK[next] > RANK[current] ? next : current;
}

/** 独立于实现的重写规则表：只按 REVIEW_SPEC / 结论口径推导，不复用引擎代码。 */
function expectedVerdict(values: Readonly<MatrixAssignment>): Verdict {
  let verdict: Verdict = 'pass';
  const status = values.status;
  const type = values.checkType;
  const isVision = type === 'vision';
  const allowUnknown = values.allowUnknown === 'true';

  if (status === 'uncompiled') verdict = raise(verdict, 'blocked');
  if (status === 'fail') {
    if (type === 'deterministic' || type === 'protocol' || type === 'metric' || type === 'probe') {
      verdict = raise(verdict, 'blocked');
    }
    if (isVision) verdict = raise(verdict, 'needs_review');
  }
  if (status === 'unknown_evaluated') {
    verdict = raise(verdict, isVision ? 'needs_review' : (allowUnknown ? 'needs_review' : 'blocked'));
  }
  if (status === 'unknown_unevaluated') {
    verdict = raise(verdict, allowUnknown ? 'needs_review' : 'blocked');
  }
  if (values.baseline === 'candidate' || values.baseline === 'mismatch' || values.baseline === 'missing') {
    verdict = raise(verdict, 'needs_review');
  }
  if (values.diff === 'compared_over' || values.diff === 'no_screenshot' || values.diff === 'error') {
    verdict = raise(verdict, 'needs_review');
  }
  if (values.diff === 'no_baseline' && values.baseline !== 'candidate') {
    verdict = raise(verdict, 'needs_review');
  }
  if (values.critic !== undefined && values.critic !== 'off' && values.critic !== 'evaluated_pass') {
    verdict = raise(verdict, 'needs_review');
  }
  return verdict;
}

function asCheck(values: Readonly<MatrixAssignment>): CheckResult {
  const token = values.status!;
  const status: CheckStatus = token === 'unknown_evaluated' || token === 'unknown_unevaluated'
    ? 'unknown'
    : token as CheckStatus;
  const check: CheckResult = {
    id: 'combo-check',
    source: 'check',
    type: values.checkType as CheckType,
    kind: 'expr',
    description: '组合矩阵检查',
    status,
  };
  if (token === 'unknown_evaluated') check.evaluated = true;
  if (token === 'unknown_unevaluated') check.evaluated = false;
  return check;
}

function asDiff(token: string): DiffResult {
  switch (token) {
    case 'compared_same':
      return { status: 'compared', threshold: 0.001, ratio: 0 };
    case 'compared_over':
      return { status: 'compared', threshold: 0.001, ratio: 0.05 };
    case 'no_screenshot':
      return { status: 'no_screenshot', threshold: 0.001 };
    case 'no_baseline':
      return { status: 'no_baseline', threshold: 0.001 };
    case 'error':
      return { status: 'error', threshold: 0.001, message: '像素比对失败' };
    default:
      return { status: 'not_applicable', threshold: 0.001 };
  }
}

function asCritic(token: string | undefined): CriticResult | undefined {
  if (!token || token === 'off') return undefined;
  const base: CriticResult = {
    enabled: true,
    status: 'evaluated',
    providers: ['mock'],
    outputs: [],
    ruleIssues: [],
    issues: [],
    conflict: false,
    summary: '组合矩阵评审',
    tokens: 0,
    layoutScore: 4.5,
    aestheticScore: 4.5,
  };
  switch (token) {
    case 'evaluated_low':
      return { ...base, layoutScore: 2.5 };
    case 'evaluated_conflict':
      return { ...base, layoutScore: 4.8, aestheticScore: 2.9, scoreGap: 1.9, conflict: true };
    case 'evaluated_issues':
      return {
        ...base,
        issues: [{
          source: 'rule',
          type: 'layout',
          severity: 'medium',
          description: '按钮重叠',
        }],
      };
    case 'rules_only':
      return { ...base, status: 'rules_only' };
    case 'all_failed':
      return { ...base, status: 'all_failed' };
    case 'no_screenshot':
      return { ...base, status: 'no_screenshot' };
    default:
      return base;
  }
}

function buildInput(values: Readonly<MatrixAssignment>): SceneVerdictInput {
  return {
    checks: [asCheck(values)],
    capture: { consoleErrors: [], pageErrors: [], networkFailures: [], warnings: [] } as never,
    diff: asDiff(values.diff!) as never,
    baseline: {
      status: values.baseline as BaselineStatus,
      ...(values.baseline === 'approved' ? { approvedAt: '2026-01-01T00:00:00.000Z' } : {}),
    } as never,
    gate: { allowUnknown: values.allowUnknown === 'true', requireAllChecksCompiled: true } as never,
    consoleErrorsEnabled: true,
    networkFailuresEnabled: true,
    critic: asCritic(values.critic!),
  };
}

test('C-P-MATRIX 覆盖阵列：两两覆盖、约束生效、结果稳定', () => {
  const dimensions: MatrixDimension[] = [
    { id: 'a', values: ['0', '1'] },
    { id: 'b', values: ['0', '1', '2'] },
    { id: 'c', values: ['x', 'y'] },
  ];
  const constraints = (values: Readonly<MatrixAssignment>): boolean => !(values.a === '0' && values.c === 'y');
  const options = { strength: 2, constraints, idPrefix: 'C-P-MATRIX' };
  const rows = generateCoveringArray(dimensions, options);

  assert.ok(rows.length >= 4, `两两覆盖至少需要 4 行，实际 ${rows.length}`);
  assert.ok(rows.every((row) => constraints(row.values)), '结果中不允许出现非法组合');
  assert.equal(new Set(rows.map((row) => row.id)).size, rows.length, '组合 ID 必须唯一');
  assert.match(rows[0]!.id, /^C-P-MATRIX-\d{3}$/);

  const report = verifyCoverage(dimensions, rows, options);
  assert.deepEqual(report.missingTuples, []);
  assert.equal(report.coveredTuples, report.totalTuples);
  assert.equal(report.invalidRows, 0);

  assert.deepEqual(generateCoveringArray(dimensions, options), rows, '同输入必须生成相同阵列');
});

test('C-T-MATRIX 覆盖阵列：三三覆盖完整', () => {
  const dimensions: MatrixDimension[] = [
    { id: 'a', values: ['0', '1', '2'] },
    { id: 'b', values: ['0', '1'] },
    { id: 'c', values: ['x', 'y', 'z'] },
    { id: 'd', values: ['p', 'q'] },
  ];
  const options = { strength: 3, idPrefix: 'C-T-MATRIX' };
  const rows = generateCoveringArray(dimensions, options);
  const report = verifyCoverage(dimensions, rows, options);

  assert.deepEqual(report.missingTuples, []);
  assert.equal(report.totalTuples, 3 * 2 * 3 + 3 * 2 * 2 + 3 * 3 * 2 + 2 * 3 * 2);
  assert.ok(rows.length < 3 * 2 * 3 * 2, '三三组合应少于全组合');
});

test('C-P-MATRIX 覆盖阵列：非法输入直接报错', () => {
  assert.throws(() => generateCoveringArray([]), /至少需要一个维度/);
  assert.throws(
    () => generateCoveringArray([{ id: 'a', values: ['0'] }, { id: 'a', values: ['1'] }]),
    /维度 id 重复/,
  );
  assert.throws(
    () => generateCoveringArray([{ id: 'a', values: ['0', '0'] }], { strength: 1 }),
    /重复取值/,
  );
  assert.throws(
    () => generateCoveringArray([{ id: 'a', values: ['0'] }], { strength: 2 }),
    /超过维度数/,
  );
  assert.throws(
    () => generateCoveringArray(
      [{ id: 'a', values: ['0', '1'] }, { id: 'b', values: ['0', '1'] }],
      { constraints: () => false },
    ),
    /没有任何合法组合/,
  );
  assert.throws(
    () => generateCoveringArray(
      [{ id: 'a', values: ['0', '1', '2'] }, { id: 'b', values: ['0', '1'] }],
      { maxAssignments: 2 },
    ),
    /超过上限/,
  );
  assert.throws(
    () => generateCoveringArray(
      [{ id: 'a', values: ['0', '1'] }, { id: 'b', values: ['0', '1'] }],
      { maxAssignments: Number.NaN },
    ),
    /上限必须是正整数/,
  );
  assert.throws(
    () => verifyCoverage(
      [{ id: 'a', values: ['0', '1'] }],
      [{ values: { a: '0' } }],
      { strength: 1, maxAssignments: 0 },
    ),
    /上限必须是正整数/,
  );
});

test('C-P-MATRIX 覆盖标签：取值包含分隔符时不能误判为已覆盖', () => {
  const dimensions: MatrixDimension[] = [
    { id: 'a', values: ['x|b=y', 'x'] },
    { id: 'b', values: ['z', 'y|b=z'] },
  ];
  const options = { strength: 2, idPrefix: 'C-P-MATRIX' };
  const rows = generateCoveringArray(dimensions, options);
  const report = verifyCoverage(dimensions, rows, options);

  // 朴素 `${id}=${value}` 标签会把 {a:'x|b=y',b:'z'} 与 {a:'x',b:'y|b=z'}
  // 拼成同一个标签，导致 4 个真实组合只被记成 3 个。
  assert.equal(report.totalTuples, 4, `标签必须区分全部 4 个两两元组：${rows.length} 行`);
  assert.equal(report.coveredTuples, 4);
  assert.deepEqual(report.missingTuples, []);
});

test('C-P-MATRIX 覆盖校验：缺行必须被检出', () => {
  const dimensions: MatrixDimension[] = [
    { id: 'a', values: ['0', '1'] },
    { id: 'b', values: ['0', '1', '2'] },
  ];
  const rows = generateCoveringArray(dimensions, { idPrefix: 'C-P-MATRIX' });
  const report = verifyCoverage(dimensions, rows.slice(0, 1));
  assert.ok(report.missingTuples.length > 0, '只保留一行时应有未覆盖元组');
  assert.ok(report.missingTuples.every((label) => label.includes('=')));
});

test('C-P-VERDICT 结论引擎全维度两两组合', async (t) => {
  const options = {
    strength: 2,
    constraints: verdictPairwiseConstraint,
    idPrefix: 'C-P-VERDICT',
  } as const;
  const rows = generateCoveringArray(VERDICT_PAIRWISE_DIMENSIONS, options);
  const report = verifyCoverage(VERDICT_PAIRWISE_DIMENSIONS, rows, options);

  assert.deepEqual(report.missingTuples, [], '两两组合必须全覆盖');
  assert.equal(report.invalidRows, 0);
  assert.ok(report.coveredTuples > 0);
  assert.ok(rows.every((row) => verdictPairwiseConstraint(row.values)), '生成行必须全部满足物理约束');

  for (const row of rows) {
    await t.test(`${row.id} ${describeRow(row)}`, () => {
      const actual = evaluateSceneVerdict(buildInput(row.values));
      assert.equal(actual.verdict, expectedVerdict(row.values));
      assert.ok(Array.isArray(actual.reasons));
    });
  }
});

test('C-T-VERDICT 结论引擎高风险三三组合', async (t) => {
  const options = {
    strength: 3,
    constraints: verdictPairwiseConstraint,
    idPrefix: 'C-T-VERDICT',
  } as const;
  const rows = generateCoveringArray(VERDICT_TRIPLE_DIMENSIONS, options);
  const report = verifyCoverage(VERDICT_TRIPLE_DIMENSIONS, rows, options);

  assert.deepEqual(report.missingTuples, [], '三三组合必须全覆盖');
  assert.equal(report.invalidRows, 0);
  assert.ok(rows.every((row) => verdictPairwiseConstraint(row.values)), '三三生成行必须全部满足物理约束');
  assert.ok(rows.length < VERDICT_TRIPLE_DIMENSIONS
    .reduce((total, dimension) => total * dimension.values.length, 1), '三三组合应少于全组合');

  for (const row of rows) {
    await t.test(`${row.id} ${describeRow(row)}`, () => {
      const actual = evaluateSceneVerdict(buildInput(row.values));
      assert.equal(actual.verdict, expectedVerdict(row.values));
    });
  }
});

test('C-P-VERDICT 约束必须与 evaluateBaselineAndDiff 的真实返回路径一致', () => {
  const base = { checkType: 'deterministic', status: 'pass', allowUnknown: 'false' } as const;
  const allowed = [
    { baseline: 'not_applicable', diff: 'not_applicable' },
    { baseline: 'missing', diff: 'no_screenshot' },
    { baseline: 'candidate', diff: 'no_baseline' },
    { baseline: 'approved', diff: 'no_screenshot' },
    { baseline: 'approved', diff: 'error' },
    { baseline: 'approved', diff: 'compared_same' },
    { baseline: 'mismatch', diff: 'compared_over' },
    { baseline: 'mismatch', diff: 'error' },
  ];
  for (const values of allowed) {
    assert.equal(verdictPairwiseConstraint({ ...base, ...values }), true, `真实路径应被允许：${JSON.stringify(values)}`);
  }
  // 这些组合在 src/run.ts 中不存在：
  // - candidate 只由 require_approval 首跑分支返回，diff 固定 no_baseline；
  // - mismatch 只在已采集截图后的哈希/视口/尺寸检查中产生，不会 no_screenshot。
  const denied = [
    { baseline: 'candidate', diff: 'compared_same' },
    { baseline: 'candidate', diff: 'compared_over' },
    { baseline: 'mismatch', diff: 'no_screenshot' },
    { baseline: 'approved', diff: 'no_baseline' },
    { baseline: 'missing', diff: 'no_baseline' },
  ];
  for (const values of denied) {
    assert.equal(verdictPairwiseConstraint({ ...base, ...values }), false, `不可发生状态不应计入覆盖：${JSON.stringify(values)}`);
  }
});
