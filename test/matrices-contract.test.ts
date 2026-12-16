import test from 'node:test';
import assert from 'node:assert/strict';

import {
  VERDICT_PAIRWISE_DIMENSIONS,
  VERDICT_TRIPLE_DIMENSIONS,
  verdictPairwiseConstraint,
} from '../src/coverage/matrices.js';
import type { MatrixAssignment } from '../src/coverage/matrix.js';

// 维度取值是覆盖结论的“测试令牌”，必须逐字固定。只验证“能生成覆盖阵列”
// 不足以发现某个取值被改成空串或拼错，因此这里做完整深比较。
test('matrices 契约：两两矩阵维度与取值逐字固定', () => {
  assert.deepEqual(VERDICT_PAIRWISE_DIMENSIONS, [
    {
      id: 'checkType',
      values: ['deterministic', 'protocol', 'metric', 'vision', 'subjective', 'probe', 'uncompiled'],
    },
    {
      id: 'status',
      values: ['pass', 'fail', 'unknown_evaluated', 'unknown_unevaluated', 'manual', 'uncompiled'],
    },
    { id: 'allowUnknown', values: ['false', 'true'] },
    { id: 'baseline', values: ['not_applicable', 'approved', 'candidate', 'mismatch', 'missing'] },
    {
      id: 'diff',
      values: ['not_applicable', 'compared_same', 'compared_over', 'no_screenshot', 'no_baseline', 'error'],
    },
    {
      id: 'critic',
      values: [
        'off',
        'evaluated_pass',
        'evaluated_low',
        'evaluated_conflict',
        'evaluated_issues',
        'rules_only',
        'all_failed',
        'no_screenshot',
      ],
    },
  ]);
});

test('matrices 契约：三三矩阵维度与取值逐字固定', () => {
  assert.deepEqual(VERDICT_TRIPLE_DIMENSIONS, [
    { id: 'checkType', values: ['deterministic', 'protocol', 'metric', 'vision', 'subjective', 'probe'] },
    { id: 'status', values: ['pass', 'fail', 'unknown_evaluated', 'unknown_unevaluated', 'manual'] },
    { id: 'allowUnknown', values: ['false', 'true'] },
    { id: 'baseline', values: ['not_applicable', 'approved', 'candidate', 'missing'] },
    {
      id: 'diff',
      values: ['not_applicable', 'compared_same', 'compared_over', 'no_screenshot', 'no_baseline', 'error'],
    },
  ]);
});

const BASE: MatrixAssignment = {
  checkType: 'deterministic',
  status: 'pass',
  allowUnknown: 'false',
  baseline: 'not_applicable',
  diff: 'not_applicable',
};

function allowed(values: Partial<MatrixAssignment>): boolean {
  return verdictPairwiseConstraint({ ...BASE, ...values } as MatrixAssignment);
}

// 独立重写的期望约束，不复用被测函数：
// 1) baseline 与 diff 的“缺失”必须同步；
// 2) uncompiled 检查类型与 uncompiled 状态互为充要；
// 3) manual 与 subjective 互为充要；
// 4) baseline 只允许真实运行路径能产生的 diff 状态。
function expected(values: MatrixAssignment): boolean {
  const baselineAbsent = values.baseline === 'not_applicable';
  const diffAbsent = values.diff === 'not_applicable';
  if (baselineAbsent !== diffAbsent) return false;
  if ((values.checkType === 'uncompiled') !== (values.status === 'uncompiled')) return false;
  if ((values.status === 'manual') !== (values.checkType === 'subjective')) return false;
  if (values.baseline === 'not_applicable') return true;
  if (values.baseline === 'missing') return values.diff === 'no_screenshot';
  if (values.baseline === 'candidate') return values.diff === 'no_baseline';
  if (values.baseline === 'approved') {
    return values.diff === 'compared_same'
      || values.diff === 'compared_over'
      || values.diff === 'no_screenshot'
      || values.diff === 'error';
  }
  if (values.baseline === 'mismatch') {
    return values.diff === 'compared_same'
      || values.diff === 'compared_over'
      || values.diff === 'error';
  }
  return false;
}

test('matrices 契约：约束函数在全部取值笛卡尔积上与独立规则一致', () => {
  const types = VERDICT_PAIRWISE_DIMENSIONS.find((item) => item.id === 'checkType')!.values;
  const statuses = VERDICT_PAIRWISE_DIMENSIONS.find((item) => item.id === 'status')!.values;
  const baselineValues = VERDICT_PAIRWISE_DIMENSIONS.find((item) => item.id === 'baseline')!.values;
  const diffValues = VERDICT_PAIRWISE_DIMENSIONS.find((item) => item.id === 'diff')!.values;
  let checked = 0;
  for (const checkType of types) {
    for (const status of statuses) {
      for (const baseline of baselineValues) {
        for (const diff of diffValues) {
          const values = { ...BASE, checkType, status, baseline, diff } as MatrixAssignment;
          assert.equal(
            verdictPairwiseConstraint(values),
            expected(values),
            `约束不一致：${JSON.stringify(values)}`,
          );
          checked += 1;
        }
      }
    }
  }
  assert.equal(checked, 7 * 6 * 5 * 6);
});

test('matrices 契约：缺失同步、uncompiled 与 manual 双向约束', () => {
  // baseline 缺失但 diff 存在 / 反之都不成立。
  assert.equal(allowed({ baseline: 'not_applicable', diff: 'compared_same' }), false);
  assert.equal(allowed({ baseline: 'approved', diff: 'not_applicable' }), false);
  assert.equal(allowed({ baseline: 'not_applicable', diff: 'not_applicable' }), true);

  // uncompiled 类型与状态必须同时出现。
  assert.equal(allowed({ checkType: 'uncompiled', status: 'uncompiled' }), true);
  assert.equal(allowed({ checkType: 'uncompiled', status: 'pass' }), false);
  assert.equal(allowed({ checkType: 'deterministic', status: 'uncompiled' }), false);

  // manual 只与 subjective 同时出现。
  assert.equal(allowed({ checkType: 'subjective', status: 'manual' }), true);
  assert.equal(allowed({ checkType: 'subjective', status: 'pass' }), false);
  assert.equal(allowed({ checkType: 'deterministic', status: 'manual' }), false);
});

test('matrices 契约：baseline 与 diff 的逐条真实路径', () => {
  assert.equal(allowed({ baseline: 'missing', diff: 'no_screenshot' }), true);
  assert.equal(allowed({ baseline: 'missing', diff: 'no_baseline' }), false);
  assert.equal(allowed({ baseline: 'candidate', diff: 'no_baseline' }), true);
  assert.equal(allowed({ baseline: 'candidate', diff: 'compared_same' }), false);

  for (const diff of ['compared_same', 'compared_over', 'no_screenshot', 'error']) {
    assert.equal(allowed({ baseline: 'approved', diff }), true, `approved/${diff}`);
  }
  assert.equal(allowed({ baseline: 'approved', diff: 'no_baseline' }), false);

  for (const diff of ['compared_same', 'compared_over', 'error']) {
    assert.equal(allowed({ baseline: 'mismatch', diff }), true, `mismatch/${diff}`);
  }
  assert.equal(allowed({ baseline: 'mismatch', diff: 'no_screenshot' }), false);
  assert.equal(allowed({ baseline: 'mismatch', diff: 'no_baseline' }), false);

  // 未声明的 baseline 走 default 分支，必须拒绝；diff 不能提前触发缺失同步分支。
  assert.equal(allowed({ baseline: 'bogus' as never, diff: 'not_applicable' }), false);
  assert.equal(allowed({ baseline: 'bogus' as never, diff: 'compared_same' }), false);
  assert.equal(allowed({ baseline: '' as never, diff: 'compared_over' }), false);
});
