// E-203 Diff 级审查：把变更路径与相对 import 依赖闭包映射到 review_coverage 规则（requirements[].paths），
// 输出规则命中、命中证据、影响映射文件与未覆盖路径；与 E-003 变更影响/历史运行核对联动，缺口失败闭合。
import path from 'node:path';
import type { CheckType, Config } from '../types.js';
import { evaluateProjectChangeImpact, globToRegExp } from './change-impact.js';
import type { ChangeImpactReport, ImpactRunVerification } from './types.js';

export const DIFF_REVIEW_BOUNDARY = 'Diff 级审查只基于变更文件清单、requirements[].paths glob、相对 import 依赖闭包与 E-003 项目级映射（配置/契约/基线）判断规则命中与未覆盖路径；文件级匹配不解析 AST，不替代代码语义审查，也不执行检查或代替重新运行门禁；未声明 paths 的规则不会被变更自动触发。';

export type DiffRuleStatus = 'hit' | 'manual' | 'unbound';

export interface DiffRuleEvidence {
  ruleId: string;
  file: string;
  kind: 'path_glob' | 'dependency_closure';
  detail: string;
}

export interface DiffRuleHit {
  ruleId: string;
  description: string;
  category: string;
  source?: string;
  status: DiffRuleStatus;
  matchedFiles: string[];
  directFiles: string[];
  dependencyFiles: string[];
  paths: string[];
  scenes: string[];
  checkTypes: CheckType[];
  checks: string[];
  evidence: DiffRuleEvidence[];
  reason?: string;
}

export type DiffReviewGapKind = 'uncovered_path' | 'unbound_rule' | 'manual_rule';

export interface DiffReviewGap {
  kind: DiffReviewGapKind;
  detail: string;
  file?: string;
  ruleId?: string;
}

export interface ImpactMappedFile {
  file: string;
  kind: 'config' | 'contract' | 'baseline';
  detail: string;
}

export interface DiffReviewReport {
  schema: 'eyeguard.diff-review/1';
  enabled: boolean;
  passed: boolean;
  onGap: 'needs_review' | 'blocked';
  verdictImpact: 'none' | 'needs_review' | 'blocked';
  changedFiles: string[];
  rules: DiffRuleHit[];
  uncoveredPaths: string[];
  impactMappedFiles: ImpactMappedFile[];
  gaps: DiffReviewGap[];
  requiredScenes: string[];
  requiredCheckTypes: CheckType[];
  requiredChecks: string[];
  impact: ChangeImpactReport;
  runVerification?: ImpactRunVerification;
  runSelection?: 'explicit' | 'latest';
  notes: string[];
  boundary: string;
}

function normalizeFile(file: string): string {
  return file.trim().replace(/\\/g, '/').replace(/^\.\//, '');
}

/** 根据配置、变更文件与依赖闭包生成 Diff 级审查报告（规则命中 + 证据 + 未覆盖路径）。 */
export function evaluateDiffReview(
  config: Config,
  changedFilesInput: string[],
  dependencyMatches: Record<string, string[]> = {},
): DiffReviewReport {
  const changedFiles = [...new Set(changedFilesInput.map(normalizeFile).filter(Boolean))];
  const changedSet = new Set(changedFiles);
  const impact = evaluateProjectChangeImpact(config, changedFiles, dependencyMatches);
  const coverage = config.reviewCoverage;
  const base = {
    schema: 'eyeguard.diff-review/1' as const,
    changedFiles,
    impact,
    boundary: DIFF_REVIEW_BOUNDARY,
  };
  if (!coverage?.enabled) {
    return {
      ...base,
      enabled: false,
      passed: false,
      onGap: 'blocked' as const,
      verdictImpact: 'none' as const,
      rules: [],
      uncoveredPaths: [],
      impactMappedFiles: [],
      gaps: [],
      requiredScenes: [],
      requiredCheckTypes: [],
      requiredChecks: [],
      notes: ['review_coverage 未启用，无法进行 Diff 级审查'],
    };
  }

  const rules: DiffRuleHit[] = [];
  const gaps: DiffReviewGap[] = [];
  const matchedByRule = new Set<string>();
  for (const requirement of coverage.requirements) {
    const patterns = requirement.paths ?? [];
    if (patterns.length === 0) continue;
    const matchers = patterns.map((pattern) => globToRegExp(pattern));
    const directFiles = changedFiles.filter((file) => matchers.some((matcher) => matcher.test(file)));
    const dependencyFiles = [...new Set((dependencyMatches[requirement.id] ?? [])
      .map(normalizeFile)
      .filter((file) => changedSet.has(file)))].sort();
    const matchedFiles = [...new Set([...directFiles, ...dependencyFiles])];
    if (matchedFiles.length === 0) continue;
    for (const file of matchedFiles) matchedByRule.add(file);
    const evidence: DiffRuleEvidence[] = [
      ...directFiles.map((file): DiffRuleEvidence => ({
        ruleId: requirement.id,
        file,
        kind: 'path_glob',
        detail: `${file} 命中规则 paths：${patterns.join('、')}`,
      })),
      ...dependencyFiles.map((file): DiffRuleEvidence => ({
        ruleId: requirement.id,
        file,
        kind: 'dependency_closure',
        detail: `${file} 经相对 import 依赖闭包命中 ${requirement.id}`,
      })),
    ];
    const unbound = requirement.scenes.length === 0
      && requirement.checkTypes.length === 0
      && requirement.checks.length === 0;
    const status: DiffRuleStatus = requirement.notApplicable ? 'manual' : unbound ? 'unbound' : 'hit';
    const reason = requirement.notApplicable
      ? (requirement.notApplicableReason ?? '人工项，需要人工复核')
      : unbound ? '受影响规则未绑定场景/检查类型/检查项，无法推导必须重跑的检查' : undefined;
    if (status === 'manual') {
      gaps.push({
        kind: 'manual_rule',
        ruleId: requirement.id,
        detail: `规则 ${requirement.id} 为人工复核项，需要人工确认：${reason}`,
      });
    } else if (status === 'unbound') {
      gaps.push({
        kind: 'unbound_rule',
        ruleId: requirement.id,
        detail: `规则 ${requirement.id} 命中变更但未绑定检查项：${reason}`,
      });
    }
    rules.push({
      ruleId: requirement.id,
      description: requirement.description,
      category: requirement.category,
      ...(requirement.source ? { source: requirement.source } : {}),
      status,
      matchedFiles,
      directFiles,
      dependencyFiles,
      paths: [...patterns],
      scenes: [...requirement.scenes],
      checkTypes: [...requirement.checkTypes],
      checks: [...requirement.checks],
      evidence,
      ...(reason ? { reason } : {}),
    });
  }

  const impactMappedFiles: ImpactMappedFile[] = [];
  const configRel = normalizeFile(path.relative(config.configDir, config.configPath));
  if (changedSet.has(configRel) && !matchedByRule.has(configRel)) {
    impactMappedFiles.push({ file: configRel, kind: 'config', detail: '配置文件变更：必须重跑全部场景' });
  }
  for (const contract of impact.contracts) {
    if (!matchedByRule.has(contract.path)) {
      impactMappedFiles.push({
        file: contract.path,
        kind: 'contract',
        detail: `契约文件变更（${contract.kind}）：必须复核并重跑场景 ${contract.scenes.join('、')}`,
      });
    }
  }
  for (const baseline of impact.baselines) {
    for (const file of baseline.files) {
      if (!matchedByRule.has(file)) {
        impactMappedFiles.push({
          file,
          kind: 'baseline',
          detail: `基线文件变更：必须复核并重跑场景基线 ${baseline.scene}`,
        });
      }
    }
  }

  const uncoveredPaths = [...impact.uncoveredFiles];
  for (const file of uncoveredPaths) {
    gaps.push({
      kind: 'uncovered_path',
      file,
      detail: `变更文件未被任何适用规则 paths、依赖闭包或项目级影响映射覆盖：${file}`,
    });
  }

  const notes = [...impact.notes];
  if (rules.length > 0) {
    notes.push(`规则命中 ${rules.length} 条（直接路径 ${rules.filter((rule) => rule.directFiles.length > 0).length} / 仅依赖闭包 ${rules.filter((rule) => rule.directFiles.length === 0 && rule.dependencyFiles.length > 0).length}）`);
  }
  if (impactMappedFiles.length > 0) {
    notes.push(`项目级影响映射文件 ${impactMappedFiles.length} 个：${impactMappedFiles.map((item) => item.file).join('、')}`);
  }
  if (gaps.length > 0) {
    notes.push(`审查缺口 ${gaps.length} 个（未覆盖路径 ${uncoveredPaths.length} / 未绑定规则 ${gaps.filter((gap) => gap.kind === 'unbound_rule').length} / 人工规则 ${gaps.filter((gap) => gap.kind === 'manual_rule').length}）`);
  }
  let verdictImpact = impact.verdictImpact;
  if (gaps.some((gap) => gap.kind === 'unbound_rule') && verdictImpact === 'none') verdictImpact = coverage.onGap;
  if (gaps.some((gap) => gap.kind === 'manual_rule') && verdictImpact === 'none') verdictImpact = 'needs_review';
  if (uncoveredPaths.length > 0 && verdictImpact === 'none') verdictImpact = coverage.onGap;
  const passed = verdictImpact === 'none';

  return {
    ...base,
    enabled: true,
    passed,
    onGap: coverage.onGap,
    verdictImpact,
    rules,
    uncoveredPaths,
    impactMappedFiles,
    gaps,
    requiredScenes: [...impact.requiredScenes],
    requiredCheckTypes: [...impact.requiredCheckTypes],
    requiredChecks: [...impact.requiredChecks],
    notes,
  };
}

/** 将 E-003 历史运行核对结果合并进 Diff 级审查报告，按最严结论输出。 */
export function attachDiffReviewRunVerification(
  report: DiffReviewReport,
  verification: ImpactRunVerification,
  selection: 'explicit' | 'latest',
): DiffReviewReport {
  const rank = { none: 0, needs_review: 1, blocked: 2 } as const;
  const verdictImpact = rank[verification.verdictImpact] > rank[report.verdictImpact]
    ? verification.verdictImpact
    : report.verdictImpact;
  return {
    ...report,
    verdictImpact,
    passed: verdictImpact === 'none',
    runVerification: verification,
    runSelection: selection,
    notes: [...report.notes, ...verification.notes],
  };
}
