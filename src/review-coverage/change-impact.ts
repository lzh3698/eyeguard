// E-003 变更影响：按 review_coverage.requirements[].paths 的 glob 把 Git 变更文件映射到必须重跑的审查项/场景/检查项；项目级分析补充契约/基线/配置文件影响，并可核对指定历史运行是否漏跑。
import path from 'node:path';
import type { CheckResult, CheckType, Config, RunResult, SceneResult } from '../types.js';
import { safeSegment } from '../util.js';
import type {
  ChangeImpactItem,
  ChangeImpactReport,
  ImpactRunVerification,
  ReviewCoverageConfig,
} from './types.js';

export const CHANGE_IMPACT_BOUNDARY = '变更影响依据配置声明的 requirements[].paths glob、契约模板文件、基线目录与配置文件映射变化到审查项/场景/检查项；未声明 paths 的需求不会被自动选中，未映射文件按缺口失败闭合；本分析不执行检查，也不替代审查覆盖矩阵与人工复核。';
export const IMPACT_RUN_BOUNDARY = '历史运行核对只比对指定运行产物中的场景完成状态与已执行检查证据是否覆盖变更影响推导出的必须重跑项；它不重跑检查，不把未执行/未评估项当作已覆盖，也不替代重新运行门禁。';

function isExecutedImpactCheck(check: CheckResult): boolean {
  if (check.status === 'uncompiled' || check.status === 'not_run' || check.status === 'not_applicable' || check.status === 'manual') {
    return false;
  }
  if (check.status === 'unknown' && check.evaluated !== true) return false;
  return true;
}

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
  additionalMappedFiles: string[] = [],
  dependencyMatches: Record<string, string[]> = {},
): ChangeImpactReport {
  const changedFiles = [...new Set(changedFilesInput.map(normalizeFile).filter(Boolean))];
  const changedFileSet = new Set(changedFiles);
  const extraMapped = new Set(additionalMappedFiles.map(normalizeFile).filter(Boolean));
  if (!config?.enabled) {
    return {
      schema: 'eyeguard.change-impact/1',
      enabled: false,
      passed: false,
      verdictImpact: 'none',
      onGap: 'blocked',
      changedFiles,
      items: [],
      uncoveredFiles: [],
      requiredScenes: [],
      requiredCheckTypes: [],
      requiredChecks: [],
      requirementsWithoutPaths: [],
      configChanged: false,
      contracts: [],
      baselines: [],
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
    const directFiles = changedFiles.filter((file) => matchers.some((matcher) => matcher.test(file)));
    const dependencyFiles = (dependencyMatches[requirement.id] ?? [])
      .map(normalizeFile)
      .filter((file) => changedFileSet.has(file));
    const matchedFiles = [...new Set([...directFiles, ...dependencyFiles])];
    if (matchedFiles.length === 0) continue;
    const viaDependencies = [...new Set(dependencyFiles)];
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
        ...(viaDependencies.length > 0 ? { viaDependencies } : {}),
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
        ...(viaDependencies.length > 0 ? { viaDependencies } : {}),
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
      ...(viaDependencies.length > 0 ? { viaDependencies } : {}),
    });
  }

  const uncoveredFiles = changedFiles.filter((file) => !matchedByAny.has(file) && !extraMapped.has(file));
  const unboundCount = items.filter((item) => item.status === 'unbound').length;
  const humanCount = items.filter((item) => item.status === 'human').length;
  const impactedCount = items.filter((item) => item.status === 'impacted').length;
  const notes: string[] = [];
  const dependencyHitItems = items.filter((item) => (item.viaDependencies?.length ?? 0) > 0);
  if (dependencyHitItems.length > 0) {
    notes.push(`通过相对 import 依赖闭包命中：${dependencyHitItems.map((item) => `${item.requirementId} ← ${item.viaDependencies!.join('、')}`).join('；')}`);
  }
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
    onGap: config.onGap,
    changedFiles,
    items,
    uncoveredFiles,
    requiredScenes: [...requiredScenes],
    requiredCheckTypes: [...requiredCheckTypes],
    requiredChecks: [...requiredChecks],
    requirementsWithoutPaths,
    configChanged: false,
    contracts: [],
    baselines: [],
    notes,
    boundary: CHANGE_IMPACT_BOUNDARY,
  };
}

/**
 * 项目级变更影响：在 paths 映射基础上补充
 * - 配置文件变更：重跑全部场景；
 * - 契约模板（contract.spec / grpc_contract.proto）变更：复核契约并重跑对应场景；
 * - 基线目录文件变更：复核并重跑对应场景基线。
 */
export function evaluateProjectChangeImpact(
  config: Config,
  changedFilesInput: string[],
  dependencyMatches: Record<string, string[]> = {},
): ChangeImpactReport {
  const changedFiles = [...new Set(changedFilesInput.map(normalizeFile).filter(Boolean))];
  const changedSet = new Set(changedFiles);
  const configRel = normalizeFile(path.relative(config.configDir, config.configPath));
  const configChanged = changedSet.has(configRel);

  const contractMap = new Map<string, { path: string; kind: 'contract' | 'grpc_contract'; scenes: string[] }>();
  const addContract = (kind: 'contract' | 'grpc_contract', filePath: string, sceneLabel: string): void => {
    const normalized = normalizeFile(filePath);
    if (!changedSet.has(normalized)) return;
    const key = `${kind}:${normalized}`;
    const existing = contractMap.get(key);
    if (existing) {
      if (!existing.scenes.includes(sceneLabel)) existing.scenes.push(sceneLabel);
    } else {
      contractMap.set(key, { path: normalized, kind, scenes: [sceneLabel] });
    }
  };
  for (const scene of config.scenes) {
    for (const template of scene.templates ?? []) {
      if (template.kind === 'contract') addContract('contract', template.spec, scene.name);
      if (template.kind === 'grpc_contract') addContract('grpc_contract', template.proto, scene.name);
    }
  }
  for (const scenario of config.joint?.scenarios ?? []) {
    for (const channel of scenario.channels) {
      for (const scene of channel.scenes) {
        for (const template of scene.templates ?? []) {
          if (template.kind === 'contract') addContract('contract', template.spec, `${scenario.name}/${channel.name}/${scene.name}`);
          if (template.kind === 'grpc_contract') addContract('grpc_contract', template.proto, `${scenario.name}/${channel.name}/${scene.name}`);
        }
      }
    }
  }
  const contracts = [...contractMap.values()].sort((a, b) => a.path.localeCompare(b.path));

  const baselinePrefix = `${normalizeFile(config.baseline.dir).replace(/\/$/, '')}/`;
  const baselineMap = new Map<string, string[]>();
  const baselineFiles: string[] = [];
  for (const file of changedFiles) {
    if (!file.startsWith(baselinePrefix)) continue;
    baselineFiles.push(file);
    const segments = file.split('/');
    const scene = config.scenes.find((item) => segments.includes(safeSegment(item.name)))?.name ?? 'unknown';
    const files = baselineMap.get(scene) ?? [];
    if (!files.includes(file)) files.push(file);
    baselineMap.set(scene, files);
  }
  const baselines = [...baselineMap.entries()]
    .map(([scene, files]) => ({ scene, files: [...files].sort() }))
    .sort((a, b) => a.scene.localeCompare(b.scene));

  const extraMapped = new Set<string>([
    ...contracts.map((contract) => contract.path),
    ...baselineFiles,
    ...(configChanged ? [configRel] : []),
  ]);
  const base = evaluateChangeImpact(config.reviewCoverage, changedFiles, [...extraMapped], dependencyMatches);
  if (!base.enabled) {
    return {
      ...base,
      configChanged,
      contracts,
      baselines,
      notes: [
        ...base.notes,
        ...(configChanged ? ['配置文件变更'] : []),
        ...(contracts.length > 0 ? [`契约文件变更：${contracts.map((item) => item.path).join('、')}`] : []),
        ...(baselines.length > 0 ? [`基线文件变更：${baselines.flatMap((item) => item.files).join('、')}`] : []),
      ],
    };
  }

  const allSceneNames = [
    ...config.scenes.map((scene) => scene.name),
    ...(config.joint?.scenarios ?? []).flatMap((scenario) => scenario.channels.flatMap((channel) => (
      channel.scenes.map((scene) => `${scenario.name}/${channel.name}/${scene.name}`)
    ))),
  ];
  const addedScenes = new Set<string>();
  if (configChanged) for (const name of allSceneNames) addedScenes.add(name);
  for (const contract of contracts) for (const scene of contract.scenes) addedScenes.add(scene);
  for (const baseline of baselines) if (baseline.scene !== 'unknown') addedScenes.add(baseline.scene);

  const notes = [...base.notes];
  if (configChanged) notes.push(`配置文件变更：${configRel}；必须重跑全部场景`);
  if (contracts.length > 0) {
    notes.push(`契约文件变更，必须复核并重跑对应场景：${contracts.map((item) => `${item.path} → ${item.scenes.join('、')}`).join('；')}`);
  }
  if (baselines.length > 0) {
    notes.push(`基线文件变更，必须复核并重跑对应场景基线：${baselines.map((item) => `${item.scene}（${item.files.join('、')}）`).join('；')}`);
  }
  const needsReview = configChanged || contracts.length > 0 || baselines.length > 0;
  let verdictImpact = base.verdictImpact;
  if (needsReview && verdictImpact === 'none') verdictImpact = 'needs_review';
  const passed = verdictImpact === 'none';

  return {
    ...base,
    passed,
    verdictImpact,
    requiredScenes: [...new Set([...base.requiredScenes, ...addedScenes])],
    configChanged,
    contracts,
    baselines,
    notes,
  };
}

export function verifyImpactAgainstRun(
  report: ChangeImpactReport,
  run: Pick<RunResult, 'runId' | 'scenes'> & { joint?: RunResult['joint'] },
): ImpactRunVerification {
  const sceneLabel = (scene: SceneResult): string => (
    scene.jointScenario && scene.jointChannel
      ? `${scene.jointScenario}/${scene.jointChannel}/${scene.name}`
      : scene.name
  );
  const sceneByLabel = new Map(run.scenes.map((scene) => [sceneLabel(scene), scene]));
  const requiredScenes = report.requiredScenes.map((scene) => {
    const found = sceneByLabel.get(scene);
    return { scene, present: found !== undefined, completed: found !== undefined && found.error === undefined };
  });
  const missingScenes = requiredScenes.filter((item) => !item.completed).map((item) => item.scene);

  const executedChecks: CheckResult[] = [];
  for (const scene of run.scenes) {
    if (scene.error !== undefined) continue;
    for (const check of scene.checks) {
      if (isExecutedImpactCheck(check)) executedChecks.push(check);
    }
  }
  for (const scenario of run.joint?.scenarios ?? []) {
    if (scenario.error !== undefined) continue;
    for (const check of scenario.checks) {
      if (isExecutedImpactCheck(check)) executedChecks.push(check);
    }
  }
  const executedTypes = new Set(executedChecks.map((check) => check.type));
  const missingCheckTypes = report.requiredCheckTypes.filter((type) => !executedTypes.has(type));
  const missingChecks = report.requiredChecks.filter((selector) => (
    !executedChecks.some((check) => check.id === selector || check.description === selector)
  ));
  const passed = missingScenes.length === 0 && missingCheckTypes.length === 0 && missingChecks.length === 0;
  const notes: string[] = [];
  if (missingScenes.length > 0) notes.push(`上次运行未完成必须重跑场景：${missingScenes.join('、')}`);
  if (missingCheckTypes.length > 0) notes.push(`上次运行未执行必须重跑检查类型：${missingCheckTypes.join('、')}`);
  if (missingChecks.length > 0) notes.push(`上次运行未执行必须重跑检查项：${missingChecks.join('、')}`);
  if (passed) notes.push('上次运行已覆盖变更影响推导出的全部必须重跑场景/检查类型/检查项');
  const verdictImpact: ImpactRunVerification['verdictImpact'] = passed
    ? 'none'
    : report.verdictImpact === 'blocked' ? 'blocked' : report.onGap;
  return {
    schema: 'eyeguard.impact-run/1',
    runId: run.runId,
    requiredScenes,
    missingScenes,
    missingCheckTypes,
    missingChecks,
    passed,
    verdictImpact,
    notes,
    boundary: IMPACT_RUN_BOUNDARY,
  };
}
