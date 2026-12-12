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
    // not_run 只在场景动作失败时产生，且必然同时带 input.error；本矩阵不建模
    // error 维度，因此不把孤立的 not_run 当作可发生状态（该路径由
    // test/verdict-engine.test.ts 的“场景异常”用例覆盖）。
    values: [
      'pass',
      'fail',
      'unknown_evaluated',
      'unknown_unevaluated',
      'manual',
      'uncompiled',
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

/**
 * 物理约束（双向）：
 * - 非 web 适配器没有截图基线：baseline 与 diff 必须同时为 not_applicable；
 * - uncompiled 检查类型与 uncompiled 状态互为充要条件（运行器只给无法编译的
 *   检查打 uncompiled，其他检查失败时是 not_run/fail）；
 * - 主观项只由人工复核产出，因此 manual 与 subjective 互为充要条件。
 *
 * 这些约束不成立时，组合在真实运行中不会出现，不能计入“已覆盖”。
 */
export function verdictPairwiseConstraint(values: Readonly<MatrixAssignment>): boolean {
  const baselineAbsent = values.baseline === 'not_applicable';
  const diffAbsent = values.diff === 'not_applicable';
  if (baselineAbsent !== diffAbsent) return false;
  if ((values.checkType === 'uncompiled') !== (values.status === 'uncompiled')) return false;
  if ((values.status === 'manual') !== (values.checkType === 'subjective')) return false;
  // 基线与差异还必须符合真实运行路径（逐条对照 src/run.ts evaluateBaselineAndDiff）：
  // - missing：只有“未采集截图”会得到，因此只能伴随 no_screenshot；
  // - candidate：require_approval 首跑分支固定返回 no_baseline；自动批准分支返回 approved 而不是 candidate；
  // - approved：已有基线，可见截图时已完成比对、无截图时 no_screenshot、比对抛错时 error；
  // - mismatch：只会在截图已采集后（哈希/视口/尺寸不一致）产生，因此 no_screenshot 不可能。
  // 不约束这些组合会把物理上不存在的状态计入覆盖，虚增结论可信度。
  switch (values.baseline) {
    case 'not_applicable':
      return true;
    case 'missing':
      return values.diff === 'no_screenshot';
    case 'candidate':
      return values.diff === 'no_baseline';
    case 'approved':
      return values.diff === 'compared_same'
        || values.diff === 'compared_over'
        || values.diff === 'no_screenshot'
        || values.diff === 'error';
    case 'mismatch':
      return values.diff === 'compared_same'
        || values.diff === 'compared_over'
        || values.diff === 'error';
    default:
      return false;
  }
}

/**
 * 高风险三三组合：检查类型 × 状态 × 门禁开关 × 基线 × 差异。
 * 取代表性取值（而非全量取值），覆盖“视觉 unknown + 放宽开关 + 基线候选/缺失 +
 * 像素差异超阈值”这类两两能过、三三才暴露的交互。
 *
 * diff 必须进入三三维度：只有 baseline 没有 diff 时，“候选/缺失基线 + 无截图”
 * 是无法发生的状态，会虚增覆盖数。
 */
export const VERDICT_TRIPLE_DIMENSIONS: MatrixDimension[] = [
  { id: 'checkType', values: ['deterministic', 'protocol', 'metric', 'vision', 'subjective', 'probe'] },
  { id: 'status', values: ['pass', 'fail', 'unknown_evaluated', 'unknown_unevaluated', 'manual'] },
  { id: 'allowUnknown', values: ['false', 'true'] },
  { id: 'baseline', values: ['not_applicable', 'approved', 'candidate', 'missing'] },
  { id: 'diff', values: ['not_applicable', 'compared_same', 'compared_over', 'no_screenshot', 'no_baseline', 'error'] },
];
