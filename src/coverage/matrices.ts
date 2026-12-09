// 组合矩阵的维度声明。维度取值本身是测试令牌，具体输入由 test/combination.test.ts
// 与 scripts/acceptance-matrix.mjs 映射；这里只负责“空间定义 + 物理约束”，
// 让两两/三三覆盖结论可以被独立复核。
import type { MatrixAssignment, MatrixDimension } from './matrix.js';

/** 结论引擎：检查类型 × 状态 × 门禁开关 × 基线 × 差异 × 界面评审。 */
export const VERDICT_PAIRWISE_DIMENSIONS: MatrixDimension[] = [
  {
    id: 'checkType',
    values: ['deterministic', 'protocol', 'metric', 'vision', 'subjective', 'probe', 'uncompiled'],
  },
  {
    id: 'status',
    values: [
      'pass',
      'fail',
      'unknown_evaluated',
      'unknown_unevaluated',
      'manual',
      'uncompiled',
      'not_run',
    ],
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
];

/** 非 web 适配器没有截图基线：基线与差异必须同时为 not_applicable。 */
export function verdictPairwiseConstraint(values: Readonly<MatrixAssignment>): boolean {
  const baselineAbsent = values.baseline === 'not_applicable';
  const diffAbsent = values.diff === 'not_applicable';
  if (baselineAbsent !== diffAbsent) return false;
  if (values.checkType === 'uncompiled' && values.status !== 'uncompiled') return false;
  return true;
}

/**
 * 高风险三三组合：检查类型 × 状态 × 门禁开关 × 基线。
 * 取代表性取值（而非全量取值），覆盖“视觉 unknown + 放宽开关 + 基线候选”
 * 这类两两能过、三三才暴露的交互。
 */
export const VERDICT_TRIPLE_DIMENSIONS: MatrixDimension[] = [
  { id: 'checkType', values: ['deterministic', 'protocol', 'metric', 'vision', 'subjective', 'probe'] },
  {
    id: 'status',
    values: ['pass', 'fail', 'unknown_evaluated', 'unknown_unevaluated', 'manual', 'uncompiled'],
  },
  { id: 'allowUnknown', values: ['false', 'true'] },
  { id: 'baseline', values: ['not_applicable', 'approved', 'candidate', 'missing'] },
];
