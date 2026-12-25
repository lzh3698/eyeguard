// E-002 模型候选断言/需求确定性校验：模型只提候选，确定性校验器按配置场景/检查项/断言语法复核；
// 通过项成为 origin='candidate' 的审查项并进入候选报告，拒绝项不生效但保留理由可见。
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import vm from 'node:vm';
import { parse as parseYaml } from 'yaml';
import { compileScene } from '../checks/compiler.js';
import { ConfigError, isObject } from '../config/primitives.js';
import type { CheckConfig, CheckType, Config, JointConfig, SceneConfig } from '../types.js';
import { isPathInside, safeSegment } from '../util.js';
import { globToRegExp } from './change-impact.js';
import {
  REVIEW_COVERAGE_CHECK_TYPES,
  type ReviewCoverageCandidateAssertionConfig,
  type ReviewCoverageCandidateReport,
  type ReviewCoverageConfig,
  type ReviewCoverageRequirementConfig,
} from './types.js';

export const REVIEW_CANDIDATES_BOUNDARY = '候选断言/需求来自模型或外部建议：确定性校验器按已声明场景、检查项与断言语法复核后，仅将通过项作为 origin=candidate 的审查项；被拒候选保留在候选报告但不得静默生效，不证明未声明需求已被覆盖。';

const ALLOWED_CHECK_TYPES = new Set<string>(REVIEW_COVERAGE_CHECK_TYPES);

export interface CandidateValidationContext {
  scenes: SceneConfig[];
  joint: JointConfig;
  existingIds: Set<string>;
}

export interface CandidateInputEntry {
  value: unknown;
  input: string;
}

export interface CandidateValidationResult {
  requirements: ReviewCoverageRequirementConfig[];
  report: ReviewCoverageCandidateReport;
}

function sceneCheckSelectors(scene: SceneConfig): Set<string> {
  const selectors = new Set<string>();
  for (const compiled of compileScene(scene)) {
    if (compiled.id) selectors.add(compiled.id);
    if (compiled.description) selectors.add(compiled.description);
  }
  for (const check of scene.checks) {
    for (const value of [check.description, check.text, check.expr]) {
      if (typeof value === 'string' && value.trim()) selectors.add(value.trim());
    }
  }
  return selectors;
}

function buildSelectorContext(scenes: SceneConfig[], joint: JointConfig): {
  sceneNames: Set<string>;
  sceneSelectors: Map<string, Set<string>>;
  jointSelectors: Set<string>;
  allInitialSelectors: Set<string>;
} {
  const sceneNames = new Set<string>();
  const sceneSelectors = new Map<string, Set<string>>();
  const addScene = (scene: SceneConfig): void => {
    sceneNames.add(scene.name);
    const existing = sceneSelectors.get(scene.name) ?? new Set<string>();
    for (const selector of sceneCheckSelectors(scene)) existing.add(selector);
    sceneSelectors.set(scene.name, existing);
  };
  for (const scene of scenes) addScene(scene);
  const jointSelectors = new Set<string>();
  for (const scenario of joint.scenarios) {
    for (const channel of scenario.channels) {
      for (const scene of channel.scenes) addScene(scene);
    }
    scenario.checks.forEach((check, index) => {
      jointSelectors.add(`joint-${safeSegment(scenario.name)}-${index + 1}`);
      for (const value of [check.description, check.expr]) {
        if (typeof value === 'string' && value.trim()) jointSelectors.add(value.trim());
      }
    });
  }
  const allInitialSelectors = new Set<string>();
  for (const selectors of sceneSelectors.values()) {
    for (const selector of selectors) allInitialSelectors.add(selector);
  }
  for (const selector of jointSelectors) allInitialSelectors.add(selector);
  return { sceneNames, sceneSelectors, jointSelectors, allInitialSelectors };
}

function parseAssertion(
  value: unknown,
  add: (reason: string) => void,
): ReviewCoverageCandidateAssertionConfig | undefined {
  if (value === undefined) return undefined;
  if (!isObject(value)) {
    add('assertion 必须是对象');
    return undefined;
  }
  const typeRaw = value.type === undefined || typeof value.type !== 'string' ? '' : value.type.trim();
  if (!ALLOWED_CHECK_TYPES.has(typeRaw)) {
    add(`assertion.type 未知检查类型「${String(value.type ?? '')}」`);
    return undefined;
  }
  const readOptional = (field: 'expr' | 'text' | 'description', label: string): string | undefined => {
    const raw = value[field];
    if (raw === undefined) return undefined;
    if (typeof raw !== 'string' || !raw.trim()) {
      add(`${label} 必须是非空字符串`);
      return undefined;
    }
    return raw;
  };
  const expr = readOptional('expr', 'assertion.expr');
  const text = readOptional('text', 'assertion.text');
  const description = readOptional('description', 'assertion.description');
  const assertion: ReviewCoverageCandidateAssertionConfig = {
    type: typeRaw as CheckType,
    ...(expr !== undefined ? { expr } : {}),
    ...(text !== undefined ? { text } : {}),
    ...(description !== undefined ? { description } : {}),
  };
  const synthetic: CheckConfig = {
    type: assertion.type,
    ...(assertion.expr !== undefined ? { expr: assertion.expr } : {}),
    ...(assertion.text !== undefined ? { text: assertion.text } : {}),
    ...(assertion.description !== undefined ? { description: assertion.description } : {}),
  };
  const compiled = compileScene({ name: 'candidate-assertion', actions: [], checks: [synthetic] });
  const uncompiled = compiled.find((check) => check.type === 'uncompiled');
  if (uncompiled) {
    add(`assertion 无法编译：${uncompiled.reason ?? '未知原因'}`);
  }
  if (assertion.expr !== undefined && assertion.type !== 'vision' && assertion.type !== 'subjective') {
    try {
      // 只做语法编译，不执行表达式；执行期仍由对应适配器/检查求值器负责。
      new vm.Script(`(${assertion.expr})`);
    } catch (error) {
      add(`assertion.expr 语法错误：${(error as Error).message}`);
    }
  }
  return assertion;
}

/**
 * 确定性校验候选断言/需求：不调用模型，只按配置上下文验证结构、id 唯一、场景/检查项命中、
 * paths glob 与断言语法。拒绝项记录到候选报告但不进入有效需求。
 */
export function validateReviewCoverageCandidates(
  inputs: CandidateInputEntry[],
  context: CandidateValidationContext,
): CandidateValidationResult {
  const selectorContext = buildSelectorContext(context.scenes, context.joint);
  const seenIds = new Set(context.existingIds);
  const acceptedRequirements: ReviewCoverageRequirementConfig[] = [];
  const report: ReviewCoverageCandidateReport = {
    schema: 'eyeguard.review-candidates/1',
    total: inputs.length,
    acceptedCount: 0,
    rejectedCount: 0,
    accepted: [],
    rejected: [],
    notes: [],
    boundary: REVIEW_CANDIDATES_BOUNDARY,
  };

  inputs.forEach((entry, inputIndex) => {
    const index = inputIndex + 1;
    const { value, input } = entry;
    const reasons: string[] = [];
    const add = (reason: string): void => {
      if (!reasons.includes(reason)) reasons.push(reason);
    };
    if (!isObject(value)) {
      report.rejected.push({ index, input, reasons: ['候选必须是对象'] });
      return;
    }
    const rawId = value.id;
    let id: string | undefined;
    if (rawId === undefined) {
      id = `CANDIDATE-${index}`;
    } else if (typeof rawId === 'string' && rawId.trim()) {
      id = rawId.trim();
    } else {
      add('id 必须是非空字符串');
    }
    const rawDescription = value.description;
    let description: string | undefined;
    if (typeof rawDescription === 'string' && rawDescription.trim()) {
      description = rawDescription.trim();
    } else {
      add('description 必须是非空字符串');
    }
    let category = 'general';
    if (value.category !== undefined) {
      if (typeof value.category === 'string' && value.category.trim()) category = value.category.trim();
      else add('category 必须是非空字符串');
    }
    let source: string | undefined;
    if (value.source !== undefined) {
      if (typeof value.source === 'string' && value.source.trim()) source = value.source.trim();
      else add('source 必须是非空字符串');
    }
    let model: string | undefined;
    if (value.model !== undefined) {
      if (typeof value.model === 'string' && value.model.trim()) model = value.model.trim();
      else add('model 必须是非空字符串');
    }
    let rationale: string | undefined;
    if (value.rationale !== undefined) {
      if (typeof value.rationale === 'string' && value.rationale.trim()) rationale = value.rationale.trim();
      else add('rationale 必须是非空字符串');
    }

    const scenes: string[] = [];
    if (value.scenes !== undefined) {
      if (!Array.isArray(value.scenes)) {
        add('scenes 必须是字符串数组');
      } else {
        value.scenes.forEach((item, sceneIndex) => {
          if (typeof item !== 'string' || !item.trim()) {
            add(`scenes[${sceneIndex}] 必须是非空字符串`);
            return;
          }
          const scene = item.trim();
          if (!selectorContext.sceneNames.has(scene)) add(`场景不存在：${scene}`);
          if (!scenes.includes(scene)) scenes.push(scene);
        });
      }
    }

    const checkTypes: CheckType[] = [];
    if (value.check_types !== undefined) {
      if (!Array.isArray(value.check_types)) {
        add('check_types 必须是字符串数组');
      } else {
        value.check_types.forEach((item, typeIndex) => {
          if (typeof item !== 'string' || !item.trim()) {
            add(`check_types[${typeIndex}] 必须是非空字符串`);
            return;
          }
          const type = item.trim();
          if (!ALLOWED_CHECK_TYPES.has(type)) {
            add(`check_types 包含未知检查类型「${type}」`);
            return;
          }
          if (!checkTypes.includes(type as CheckType)) checkTypes.push(type as CheckType);
        });
      }
    }

    const checks: string[] = [];
    if (value.checks !== undefined) {
      if (!Array.isArray(value.checks)) {
        add('checks 必须是字符串数组');
      } else {
        value.checks.forEach((item, checkIndex) => {
          if (typeof item !== 'string' || !item.trim()) {
            add(`checks[${checkIndex}] 必须是非空字符串`);
            return;
          }
          const selector = item.trim();
          if (!checks.includes(selector)) checks.push(selector);
        });
      }
    }

    let paths: string[] | undefined;
    if (value.paths !== undefined) {
      if (!Array.isArray(value.paths)) {
        add('paths 必须是字符串数组');
      } else {
        const parsedPaths: string[] = [];
        value.paths.forEach((item, pathIndex) => {
          if (typeof item !== 'string' || !item.trim()) {
            add(`paths[${pathIndex}] 必须是非空字符串`);
            return;
          }
          const pattern = item.trim();
          if (path.isAbsolute(pattern) || pattern.split(/[\\/]/).includes('..')) {
            add(`paths[${pathIndex}] 必须是配置目录内的相对 glob，禁止绝对路径或 ..`);
            return;
          }
          try {
            globToRegExp(pattern);
          } catch (error) {
            add(`paths[${pathIndex}] glob 无法编译：${(error as Error).message}`);
            return;
          }
          if (!parsedPaths.includes(pattern)) parsedPaths.push(pattern);
        });
        if (parsedPaths.length > 0) paths = parsedPaths;
      }
    }

    let notApplicable = false;
    if (value.not_applicable !== undefined) {
      if (typeof value.not_applicable === 'boolean') notApplicable = value.not_applicable;
      else add('not_applicable 必须是 true 或 false');
    }
    let notApplicableReason: string | undefined;
    if (value.not_applicable_reason !== undefined) {
      if (typeof value.not_applicable_reason === 'string' && value.not_applicable_reason.trim()) {
        notApplicableReason = value.not_applicable_reason.trim();
      } else {
        add('not_applicable_reason 必须是非空字符串');
      }
    }
    if (notApplicable && !notApplicableReason) {
      add('not_applicable=true 时必须提供 not_applicable_reason');
    }
    if (!notApplicable && notApplicableReason) {
      add('not_applicable_reason 仅在 not_applicable=true 时允许填写');
    }

    const assertion = parseAssertion(value.assertion, add);
    if (notApplicable && (scenes.length > 0 || checkTypes.length > 0 || checks.length > 0 || assertion)) {
      add('not_applicable=true 与场景/检查类型/检查项/断言绑定冲突');
    }
    if (!notApplicable && !assertion && scenes.length === 0 && checkTypes.length === 0 && checks.length === 0) {
      add('候选未绑定任何场景、检查类型、检查项或断言');
    }
    if (notApplicable) {
      if (checks.length > 0) {
        // 冲突已在上面标记；避免继续把选择器当作有效映射。
      }
    } else if (checks.length > 0) {
      const scopeSelectors = scenes.length > 0
        ? new Set(scenes.flatMap((scene) => [...(selectorContext.sceneSelectors.get(scene) ?? [])]))
        : selectorContext.allInitialSelectors;
      for (const selector of checks) {
        if (!scopeSelectors.has(selector)) {
          add(`检查项「${selector}」未命中声明场景/联合检查项的 id 或 description`);
        }
      }
    }
    // 模型提出的新断言不要求已存在于声明场景；作为待实现检查项绑定，由覆盖矩阵暴露为缺口直至落地执行。
    if (!notApplicable && checks.length === 0 && assertion) {
      const implied = assertion.description ?? assertion.text ?? assertion.expr;
      if (implied) checks.push(implied);
    }
    if (id !== undefined) {
      if (seenIds.has(id)) add(`id 重复或与既有需求冲突：${id}`);
    }
    if (reasons.length > 0 || id === undefined || description === undefined) {
      report.rejected.push({
        index,
        input,
        ...(id ? { id } : {}),
        ...(description ? { description } : {}),
        ...(model ? { model } : {}),
        reasons,
      });
      return;
    }

    seenIds.add(id);
    const requirement: ReviewCoverageRequirementConfig = {
      id,
      description,
      category,
      ...(source !== undefined ? { source } : {}),
      ...(paths !== undefined ? { paths } : {}),
      scenes,
      checkTypes,
      checks,
      notApplicable,
      ...(notApplicableReason !== undefined ? { notApplicableReason } : {}),
      origin: 'candidate',
      ...(assertion !== undefined ? { assertion } : {}),
    };
    acceptedRequirements.push(requirement);
    report.accepted.push({
      index,
      input,
      id,
      requirementId: id,
      description,
      ...(model !== undefined ? { model } : {}),
      ...(rationale !== undefined ? { rationale } : {}),
      ...(assertion !== undefined ? { assertion } : {}),
    });
  });

  report.acceptedCount = report.accepted.length;
  report.rejectedCount = report.rejected.length;
  report.notes.push(`候选校验：通过 ${report.acceptedCount} / 拒绝 ${report.rejectedCount}（总数 ${report.total}）`);
  for (const rejected of report.rejected) {
    report.notes.push(
      `候选 #${rejected.index}${rejected.id ? `（${rejected.id}）` : ''} 被拒绝：${rejected.reasons.join('；')}`,
    );
  }
  return { requirements: acceptedRequirements, report };
}

function parseCandidateFile(raw: string, relativePath: string): unknown[] {
  let parsed: unknown;
  try {
    parsed = parseYaml(raw);
  } catch (error) {
    throw new ConfigError(`review_coverage.candidates_path 解析失败：${relativePath}（${(error as Error).message}）`);
  }
  if (Array.isArray(parsed)) return parsed;
  if (isObject(parsed) && Array.isArray(parsed.candidates)) return parsed.candidates;
  throw new ConfigError(`review_coverage.candidates_path 文档根节点必须是候选数组或含 candidates 数组的对象：${relativePath}`);
}

/**
 * 在 parseJoint 之后把 review_coverage.candidates[] 内联候选与 candidates_path 文件候选
 * 交给确定性校验器复核；坏文件/越界路径按 ConfigError 失败闭合，候选级错误记录为 rejected。
 */
export async function applyReviewCoverageCandidates(
  config: Config,
  rawReviewCoverage: unknown,
): Promise<ReviewCoverageConfig | undefined> {
  const coverage = config.reviewCoverage;
  if (!coverage) return undefined;
  const rawObject = isObject(rawReviewCoverage) ? rawReviewCoverage : {};
  const inlineRaw = rawObject.candidates;
  if (inlineRaw !== undefined && !Array.isArray(inlineRaw)) {
    throw new ConfigError('review_coverage.candidates 必须是数组');
  }
  const entries: CandidateInputEntry[] = [];
  for (const value of (inlineRaw as unknown[] | undefined) ?? []) {
    entries.push({ value, input: 'inline' });
  }
  const candidatesPath = coverage.candidatesPath;
  if (candidatesPath) {
    const target = path.resolve(config.configDir, candidatesPath);
    if (!isPathInside(config.configDir, target)) {
      throw new ConfigError(`review_coverage.candidates_path 路径越出配置目录：${candidatesPath}`);
    }
    let text: string;
    try {
      text = await readFile(target, 'utf8');
    } catch (error) {
      throw new ConfigError(
        `review_coverage.candidates_path 文件不可读：${candidatesPath}（${(error as NodeJS.ErrnoException).code ?? (error as Error).message}）`,
      );
    }
    const relative = candidatesPath.replace(/\\/g, '/');
    for (const value of parseCandidateFile(text, relative)) {
      entries.push({ value, input: relative });
    }
  }
  if (entries.length === 0 && !candidatesPath) return coverage;
  const validation = validateReviewCoverageCandidates(entries, {
    scenes: config.scenes,
    joint: config.joint,
    existingIds: new Set(coverage.requirements.map((requirement) => requirement.id)),
  });
  return {
    ...coverage,
    requirements: [...coverage.requirements, ...validation.requirements],
    candidateReport: validation.report,
  };
}
