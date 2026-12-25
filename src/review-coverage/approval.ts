// E-002 未审批自动生成规格独立强制开关：require_spec_approval=true 时直接核对规格审批，不依赖 spec.enabled。
import type { Config } from '../types.js';
import { compareSpecApproval } from '../spec/engine.js';
import type { ReviewCoverageApprovalReport } from './types.js';

export async function resolveReviewCoverageApproval(
  config: Config,
): Promise<ReviewCoverageApprovalReport | undefined> {
  const coverage = config.reviewCoverage;
  if (!coverage?.enabled || coverage.requireSpecApproval !== true) return undefined;
  try {
    const comparison = await compareSpecApproval(config);
    return {
      required: true,
      passed: comparison.status === 'approved',
      status: comparison.status,
      ...(comparison.reason ? { reason: comparison.reason } : {}),
      changedSections: [...comparison.changedSections],
    };
  } catch (error) {
    return {
      required: true,
      passed: false,
      status: 'error',
      reason: `规格审批检查失败：${(error as Error).message ?? String(error)}`,
      changedSections: [],
    };
  }
}
