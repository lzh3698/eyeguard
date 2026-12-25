// E-001 审查范围矩阵：检查每个声明的审查项是否绑定到实际执行的检查证据，或显式标记不适用。
import type { CheckResult, SceneResult } from '../types.js';
import type {
  ReviewCoverageConfig,
  ReviewCoverageItemResult,
  ReviewCoverageReport,
} from './types.js';

export const REVIEW_COVERAGE_BOUNDARY = '审查覆盖矩阵只验证声明的审查项是否绑定到实际执行的检查证据；它不证明未声明需求已被覆盖，不替代范围外人工审查，也不包含审美等主观判断。';

interface ScopedCheck {
  scene: string;
  check: CheckResult;
}

export function isExecutedCheckEvidence(check: CheckResult): boolean {
  if (check.status === 'uncompiled' || check.status === 'not_run' || check.status === 'not_applicable' || check.status === 'manual') {
    return false;
  }
  if (check.status === 'unknown' && check.evaluated !== true) return false;
  return true;
}

function checkId(scoped: ScopedCheck): string {
  return `${scoped.scene}/${scoped.check.id}`;
}

function disabledReport(config: ReviewCoverageConfig): ReviewCoverageReport {
  return {
    schema: 'eyeguard.review-coverage/1',
    enabled: false,
    passed: true,
    onGap: config.onGap,
    verdictImpact: 'none',
    total: 0,
    covered: 0,
    notApplicable: 0,
    uncovered: 0,
    coverageRate: 0,
    missing: [],
    items: [],
    notes: ['审查覆盖矩阵未启用'],
    boundary: REVIEW_COVERAGE_BOUNDARY,
  };
}

export function evaluateReviewCoverage(
  config: ReviewCoverageConfig | undefined,
  scenes: SceneResult[],
  extraChecks: CheckResult[] = [],
): ReviewCoverageReport {
  if (!config?.enabled) return disabledReport(config ?? { enabled: false, onGap: 'blocked', template: false, sources: [], requirements: [] });

  const sceneByName = new Map(scenes.map((scene) => [scene.name, scene]));
  const allScoped: ScopedCheck[] = [
    ...scenes.flatMap((scene) => scene.checks.map((check) => ({ scene: scene.name, check }))),
    ...extraChecks.map((check) => ({ scene: '(run)', check })),
  ];
  const items: ReviewCoverageItemResult[] = [];

  for (const requirement of config.requirements) {
    if (requirement.notApplicable) {
      items.push({
        id: requirement.id,
        description: requirement.description,
        category: requirement.category,
        ...(requirement.source ? { source: requirement.source } : {}),
        status: 'not_applicable',
        scenes: [...requirement.scenes],
        checkTypes: [...requirement.checkTypes],
        checks: [...requirement.checks],
        matchedScenes: [],
        matchedCheckIds: [],
        evidence: [],
        reason: requirement.notApplicableReason,
      });
      continue;
    }

    const hasSelector = requirement.scenes.length > 0
      || requirement.checkTypes.length > 0
      || requirement.checks.length > 0;
    let scope: ScopedCheck[] = [];
    let matchedScenes: string[] = [];
    const reasons: string[] = [];

    if (!hasSelector) {
      reasons.push('未绑定任何场景、检查类型或检查项');
    } else if (requirement.scenes.length > 0) {
      const completed = requirement.scenes.filter((name) => {
        const scene = sceneByName.get(name);
        return scene !== undefined && scene.error === undefined;
      });
      matchedScenes = completed;
      const missingScenes = requirement.scenes.filter((name) => !completed.includes(name));
      if (missingScenes.length > 0) {
        reasons.push(`缺少或未完成场景：${missingScenes.join('、')}`);
      }
      scope = allScoped.filter((item) => completed.includes(item.scene));
    } else {
      scope = allScoped;
    }

    const executed = scope.filter((item) => isExecutedCheckEvidence(item.check));
    const missingTypes = requirement.checkTypes.filter((type) => (
      !executed.some((item) => item.check.type === type)
    ));
    if (missingTypes.length > 0) {
      reasons.push(`缺少检查类型：${missingTypes.join('、')}`);
    }
    const missingChecks = requirement.checks.filter((selector) => (
      !executed.some((item) => item.check.id === selector || item.check.description === selector)
    ));
    if (missingChecks.length > 0) {
      reasons.push(`缺少检查项：${missingChecks.join('、')}`);
    }
    if (hasSelector && executed.length === 0 && missingTypes.length === 0 && missingChecks.length === 0) {
      reasons.push('未匹配到任何已执行检查项');
    }
    if (requirement.scenes.length === 0) {
      matchedScenes = [...new Set(executed.map((item) => item.scene))];
    }

    const status = reasons.length === 0 ? 'covered' : 'uncovered';
    items.push({
      id: requirement.id,
      description: requirement.description,
      category: requirement.category,
      ...(requirement.source ? { source: requirement.source } : {}),
      status,
      scenes: [...requirement.scenes],
      checkTypes: [...requirement.checkTypes],
      checks: [...requirement.checks],
      matchedScenes,
      matchedCheckIds: executed.map(checkId),
      evidence: executed.map((item) => ({
        scene: item.scene,
        id: item.check.id,
        type: item.check.type,
        description: item.check.description,
        status: item.check.status,
      })),
      ...(reasons.length > 0 ? { reason: reasons.join('；') } : {}),
    });
  }

  const total = items.length;
  const covered = items.filter((item) => item.status === 'covered').length;
  const notApplicable = items.filter((item) => item.status === 'not_applicable').length;
  const uncovered = items.filter((item) => item.status === 'uncovered').length;
  const applicable = total - notApplicable;
  const coverageRate = total === 0
    ? 0
    : applicable === 0
      ? 100
      : Math.round((covered / applicable) * 10000) / 100;
  const passed = total > 0 && uncovered === 0;
  const missing = items.filter((item) => item.status === 'uncovered').map((item) => item.id);
  const notes: string[] = [];
  if (config.template && config.templateType) {
    notes.push(`已叠加内置审查清单模板：${config.templateType}`);
  }
  if (total === 0) {
    notes.push('review_coverage.enabled=true 但未声明任何审查项，按缺口失败闭合');
  }
  if (uncovered > 0) {
    notes.push(`${uncovered} 个审查项未覆盖或未绑定可执行证据：${missing.join('、')}`);
  }
  if (notApplicable > 0) {
    notes.push(`${notApplicable} 个审查项标记为不适用（已记录理由，不计入覆盖率分母）`);
  }

  return {
    schema: 'eyeguard.review-coverage/1',
    enabled: true,
    passed,
    onGap: config.onGap,
    verdictImpact: passed ? 'none' : config.onGap,
    total,
    covered,
    notApplicable,
    uncovered,
    coverageRate,
    missing,
    items,
    notes,
    boundary: REVIEW_COVERAGE_BOUNDARY,
  };
}
