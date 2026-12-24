// E-003 变更影响：按 review_coverage.requirements[].paths 的 glob 把 Git 变更文件映射到必须重跑的审查项/场景/检查项。
import type { CheckType } from '../types.js';
import type {
  ChangeImpactItem,
  ChangeImpactReport,
  ReviewCoverageConfig,
} from './types.js';

export const CHANGE_IMPACT_BOUNDARY = '变更影响只依据配置声明的 requirements[].paths glob 与输入变更文件清单映射审查项、场景与检查项；未声明 paths 的需求不会被自动选中，未映射文件按缺口失败闭合；本分析不执行检查，也不替代审查覆盖矩阵与人工复核。';

function escapeRegExpChar(char: string): string {
  return /[.+^${}()|[\]\\]/.test(char) ? `\\${char}` : char;
}

export function globToRegExp(pattern: string): RegExp {
  const normalized = pattern.replace(/\\/g, '/').replace(/^\.\//, '');
  let source = '^';
  for (let index = 0; index < normalized.length; index += 1) {
    const char = normalized[index]!;
    if (char === '*') {
      if (normalized[index + 1] === '*') {
        index += 1;
        if (normalized[index + 1] === '/') {
          index += 1;
          source += '(?:.*/)?';
        } else {
          source += '.*';
        }
      } else {
        source += '[^/]*';
      }
    } else if (char === '?') {
      source += '[^/]';
    } else {
      source += escapeRegExpChar(char);
    }
  }
  return new RegExp(`${source}$`);
}

function normalizeFile(file: string): string {
  return file.trim().replace(/\\/g, '/').replace(/^\.\//, '');
}

export function evaluateChangeImpact(
  config: ReviewCoverageConfig | undefined,
  changedFilesInput: string[],
): ChangeImpactReport {
  const changedFiles = [...new Set(changedFilesInput.map(normalizeFile).filter(Boolean))];
  if (!config?.enabled) {
    return {
      schema: 'eyeguard.change-impact/1',
      enabled: false,
      passed: false,
      verdictImpact: 'none',
      changedFiles,
      items: [],
      uncoveredFiles: [],
      requiredScenes: [],
      requiredCheckTypes: [],
      requiredChecks: [],
      requirementsWithoutPaths: [],
      notes: ['review_coverage 未启用，无法进行变更影响分析'],
      boundary: CHANGE_IMPACT_BOUNDARY,
    };
  }

  const items: ChangeImpactItem[] = [];
  const matchedByAny = new Set<string>();
  const requiredScenes = new Set<string>();
  const requiredCheckTypes = new Set<CheckType>();
  const requiredChecks = new Set<string>();
  const requirementsWithoutPaths: string[] = [];

  for (const requirement of config.requirements) {
    const patterns = requirement.paths ?? [];
    if (patterns.length === 0) {
      requirementsWithoutPaths.push(requirement.id);
      continue;
    }
    const matchers = patterns.map((pattern) => globToRegExp(pattern));
    const matchedFiles = changedFiles.filter((file) => matchers.some((matcher) => matcher.test(file)));
    if (matchedFiles.length === 0) continue;
    for (const file of matchedFiles) matchedByAny.add(file);
    if (requirement.notApplicable) {
      items.push({
        requirementId: requirement.id,
        description: requirement.description,
        category: requirement.category,
        ...(requirement.source ? { source: requirement.source } : {}),
        status: 'human',
        matchedFiles,
        paths: [...patterns],
        scenes: [...requirement.scenes],
        checkTypes: [...requirement.checkTypes],
        checks: [...requirement.checks],
        ...(requirement.notApplicableReason ? { reason: requirement.notApplicableReason } : {}),
      });
      continue;
    }
    const unbound = requirement.scenes.length === 0
      && requirement.checkTypes.length === 0
      && requirement.checks.length === 0;
    if (unbound) {
      items.push({
        requirementId: requirement.id,
        description: requirement.description,
        category: requirement.category,
        ...(requirement.source ? { source: requirement.source } : {}),
        status: 'unbound',
        matchedFiles,
        paths: [...patterns],
        scenes: [],
        checkTypes: [],
        checks: [],
        reason: '受影响需求未绑定场景/检查类型/检查项，无法确定必须重跑的检查',
      });
      continue;
    }
    for (const scene of requirement.scenes) requiredScenes.add(scene);
    for (const type of requirement.checkTypes) requiredCheckTypes.add(type);
    for (const selector of requirement.checks) requiredChecks.add(selector);
    items.push({
      requirementId: requirement.id,
      description: requirement.description,
      category: requirement.category,
      ...(requirement.source ? { source: requirement.source } : {}),
      status: 'impacted',
      matchedFiles,
      paths: [...patterns],
      scenes: [...requirement.scenes],
      checkTypes: [...requirement.checkTypes],
      checks: [...requirement.checks],
    });
  }

  const uncoveredFiles = changedFiles.filter((file) => !matchedByAny.has(file));
  const unboundCount = items.filter((item) => item.status === 'unbound').length;
  const humanCount = items.filter((item) => item.status === 'human').length;
  const impactedCount = items.filter((item) => item.status === 'impacted').length;
  const notes: string[] = [];
  let verdictImpact: ChangeImpactReport['verdictImpact'] = 'none';
  if (changedFiles.length === 0) {
    notes.push('未提供变更文件，本次变更影响为空');
  } else {
    if (uncoveredFiles.length > 0) {
      notes.push(`未映射到任何审查需求 paths 的变更文件：${uncoveredFiles.join('、')}`);
      verdictImpact = config.onGap;
    }
    if (unboundCount > 0) {
      notes.push(`${unboundCount} 个受影响需求未绑定检查项，无法推导重跑清单`);
      if (verdictImpact === 'none') verdictImpact = config.onGap;
    }
    if (humanCount > 0) {
      notes.push(`${humanCount} 个受影响需求为人工项，需要人工复核`);
      if (verdictImpact === 'none') verdictImpact = 'needs_review';
    }
    if (impactedCount === 0 && uncoveredFiles.length === 0 && humanCount === 0 && unboundCount === 0) {
      verdictImpact = 'none';
    }
    if (requirementsWithoutPaths.length > 0) {
      notes.push(`${requirementsWithoutPaths.length} 个审查项未声明 paths，不会被变更自动选中：${requirementsWithoutPaths.slice(0, 10).join('、')}${requirementsWithoutPaths.length > 10 ? ' 等' : ''}`);
    }
  }
  const passed = verdictImpact === 'none';

  return {
    schema: 'eyeguard.change-impact/1',
    enabled: true,
    passed,
    verdictImpact,
    changedFiles,
    items,
    uncoveredFiles,
    requiredScenes: [...requiredScenes],
    requiredCheckTypes: [...requiredCheckTypes],
    requiredChecks: [...requiredChecks],
    requirementsWithoutPaths,
    notes,
    boundary: CHANGE_IMPACT_BOUNDARY,
  };
}
