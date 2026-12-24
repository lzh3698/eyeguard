// E-001 审查范围矩阵配置段：requirements 中每个审查项必须绑定场景/检查类型/检查项，或显式不适用并说明理由。
import type { CheckType, ProjectType } from '../types.js';
import type {
  ReviewCoverageConfig,
  ReviewCoverageRequirementConfig,
} from '../review-coverage/types.js';
import { mergeReviewCoverageTemplate } from '../review-coverage/templates.js';
import {
  ConfigError,
  asBool,
  asObject,
  asString,
  asStringArray,
  optionalString,
} from './primitives.js';

const ALLOWED_CHECK_TYPES = new Set<CheckType>([
  'deterministic',
  'protocol',
  'metric',
  'vision',
  'subjective',
  'probe',
]);

function uniqueStrings(values: string[]): string[] {
  return [...new Set(values)];
}

function parseRequirement(value: unknown, index: number): ReviewCoverageRequirementConfig {
  const label = `review_coverage.requirements[${index}]`;
  const obj = asObject(value, label);
  const id = asString(obj.id, `${label}.id`);
  const descriptionRaw = obj.description ?? obj.title;
  const description = asString(descriptionRaw, `${label}.description`);
  const category = optionalString(obj.category, `${label}.category`) ?? 'general';
  const source = optionalString(obj.source, `${label}.source`);
  const scenes = uniqueStrings(
    obj.scenes === undefined ? [] : asStringArray(obj.scenes, `${label}.scenes`),
  );
  const checkTypesRaw = obj.check_types === undefined
    ? []
    : asStringArray(obj.check_types, `${label}.check_types`);
  const checkTypes = uniqueStrings(checkTypesRaw).map((item) => {
    if (!ALLOWED_CHECK_TYPES.has(item as CheckType)) {
      throw new ConfigError(
        `${label}.check_types 包含未知检查类型「${item}」；可选：${[...ALLOWED_CHECK_TYPES].join('/')}`,
      );
    }
    return item as CheckType;
  });
  const checks = uniqueStrings(
    obj.checks === undefined ? [] : asStringArray(obj.checks, `${label}.checks`),
  );
  const notApplicable = obj.not_applicable === undefined
    ? false
    : asBool(obj.not_applicable, `${label}.not_applicable`);
  const reason = optionalString(obj.not_applicable_reason, `${label}.not_applicable_reason`);
  if (notApplicable && !reason) {
    throw new ConfigError(`${label}.not_applicable=true 时必须提供 not_applicable_reason`);
  }
  if (!notApplicable && reason) {
    throw new ConfigError(`${label}.not_applicable_reason 仅在 not_applicable=true 时允许填写`);
  }
  return {
    id,
    description,
    category,
    ...(source ? { source } : {}),
    scenes,
    checkTypes,
    checks,
    notApplicable,
    ...(reason ? { notApplicableReason: reason } : {}),
  };
}

export function parseReviewCoverage(
  value: unknown,
  projectType: ProjectType = 'web',
): ReviewCoverageConfig {
  if (value === undefined || value === null) {
    return {
      enabled: false,
      onGap: 'blocked',
      template: true,
      templateType: projectType,
      requirements: [],
    };
  }
  const obj = asObject(value, 'review_coverage');
  const enabled = obj.enabled === undefined ? false : asBool(obj.enabled, 'review_coverage.enabled');
  const template = obj.template === undefined ? true : asBool(obj.template, 'review_coverage.template');
  const onGapRaw = optionalString(obj.on_gap, 'review_coverage.on_gap') ?? 'blocked';
  if (onGapRaw !== 'blocked' && onGapRaw !== 'needs_review') {
    throw new ConfigError('review_coverage.on_gap 只支持 blocked / needs_review');
  }
  const requirementsRaw = obj.requirements === undefined ? [] : obj.requirements;
  if (!Array.isArray(requirementsRaw)) {
    throw new ConfigError('review_coverage.requirements 必须是数组');
  }
  const custom = requirementsRaw.map((item, index) => parseRequirement(item, index));
  const seen = new Set<string>();
  for (const requirement of custom) {
    if (seen.has(requirement.id)) {
      throw new ConfigError(`review_coverage.requirements id 重复：${requirement.id}`);
    }
    seen.add(requirement.id);
  }
  const requirements = template
    ? mergeReviewCoverageTemplate(projectType, custom)
    : custom;
  return {
    enabled,
    onGap: onGapRaw,
    template,
    ...(template ? { templateType: projectType } : {}),
    requirements,
  };
}
