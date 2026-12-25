// E-004 审查完备性统一门禁：汇总 E-001 覆盖矩阵、检查编译状态、执行证据与 E-003 变更影响/历史运行核对。
// 任何需求缺检查项、检查未编译、证据缺失或适用性未说明均不得 pass。
import type { CheckResult, SceneResult } from '../types.js';
import { isExecutedCheckEvidence } from './engine.js';
import type {
  ChangeImpactReport,
  ImpactRunVerification,
  ReviewCompletenessGap,
  ReviewCompletenessGapKind,
  ReviewCompletenessReport,
  ReviewCoverageConfig,
  ReviewCoverageItemResult,
  ReviewCoverageReport,
  ReviewCoverageRequirementConfig,
} from './types.js';

export const REVIEW_COMPLETENESS_BOUNDARY = '审查完备性门禁汇总 E-001 覆盖矩阵、检查项编译状态、执行证据与 E-003 变更影响/历史运行核对：声明的审查项缺检查项、检查未编译、证据缺失或适用性未说明均不得 pass；它不证明未声明需求或范围外事项已被覆盖。';

export interface ReviewCompletenessEvidenceState {
  /** review-coverage.json 产物状态 */
  coverageArtifact?: 'present' | 'missing' | 'invalid';
  /** 产物中记录的覆盖矩阵；与按 result.json 重算结果不一致时按证据缺失失败闭合 */
  storedCoverage?: ReviewCoverageReport;
  /** result.json 中记录的覆盖矩阵；缺失/不一致均按证据缺失失败闭合 */
  resultCoverage?: ReviewCoverageReport;
  /** 其它必需证据文件/字段缺失清单 */
  missingFiles?: string[];
}

export interface ReviewCompletenessInput {
  config: ReviewCoverageConfig | undefined;
  coverage: ReviewCoverageReport;
  scenes: SceneResult[];
  extraChecks?: CheckResult[];
  evidence?: ReviewCompletenessEvidenceState;
  changeImpact?: ChangeImpactReport;
  runVerification?: ImpactRunVerification;
}

interface ScopedCheck {
  scene: string;
  check: CheckResult;
}

type Impact = ReviewCompletenessReport['verdictImpact'];

const IMPACT_RANK: Record<Impact, number> = { none: 0, needs_review: 1, blocked: 2 };

function maxImpact(left: Impact, right: Impact): Impact {
  return IMPACT_RANK[left] >= IMPACT_RANK[right] ? left : right;
}

function disabledReport(onGap: 'needs_review' | 'blocked'): ReviewCompletenessReport {
  return {
    schema: 'eyeguard.review-completeness/1',
    enabled: false,
    passed: true,
    onGap,
    verdictImpact: 'none',
    totalRequirements: 0,
    covered: 0,
    notApplicable: 0,
    gaps: [],
    gapKinds: [],
    missing: [],
    notes: ['审查完备性门禁未启用（review_coverage.enabled=false）'],
    boundary: REVIEW_COMPLETENESS_BOUNDARY,
  };
}

function hasAnySelector(requirement: ReviewCoverageRequirementConfig): boolean {
  return requirement.scenes.length > 0
    || requirement.checkTypes.length > 0
    || requirement.checks.length > 0;
}

function matchesSelector(check: CheckResult, selector: string): boolean {
  return check.id === selector || check.description === selector;
}

function checkHasEvidencePayload(check: CheckResult): boolean {
  return (typeof check.detail === 'string' && check.detail.trim().length > 0)
    || (typeof check.expr === 'string' && check.expr.trim().length > 0)
    || check.evaluated === true;
}

function coverageMatches(
  computed: ReviewCoverageReport,
  stored: ReviewCoverageReport | undefined,
): boolean {
  if (!stored || stored.schema !== 'eyeguard.review-coverage/1' || !Array.isArray(stored.items)) return false;
  if (stored.passed !== computed.passed
    || stored.enabled !== computed.enabled
    || stored.onGap !== computed.onGap
    || stored.verdictImpact !== computed.verdictImpact
    || stored.total !== computed.total
    || stored.covered !== computed.covered
    || stored.uncovered !== computed.uncovered
    || stored.notApplicable !== computed.notApplicable
    || stored.coverageRate !== computed.coverageRate) {
    return false;
  }
  if (!Array.isArray(stored.missing) || !Array.isArray(computed.missing)) return false;
  if ([...stored.missing].sort().join('|') !== [...computed.missing].sort().join('|')) return false;
  return stored.items.length === computed.items.length
    && JSON.stringify(stored.items) === JSON.stringify(computed.items);
}

function findCheckEvidence(
  evidence: ReviewCoverageItemResult['evidence'][number],
  scenes: SceneResult[],
  extraChecks: CheckResult[],
): CheckResult | undefined {
  if (evidence.scene === '(run)') {
    return extraChecks.find((check) => check.id === evidence.id || check.description === evidence.description);
  }
  const scene = scenes.find((item) => item.name === evidence.scene);
  return scene?.checks.find((check) => check.id === evidence.id || check.description === evidence.description);
}

export function evaluateReviewCompleteness(input: ReviewCompletenessInput): ReviewCompletenessReport {
  const onGap = input.config?.onGap ?? 'blocked';
  if (!input.config?.enabled || !input.coverage.enabled) {
    return disabledReport(onGap);
  }
  const config = input.config;
  const scenes = input.scenes;
  const extraChecks = input.extraChecks ?? [];
  const gaps: ReviewCompletenessGap[] = [];
  const completedScenes = new Set(
    scenes.filter((scene) => scene.error === undefined).map((scene) => scene.name),
  );
  const allScoped: ScopedCheck[] = [
    ...scenes.flatMap((scene) => scene.checks.map((check) => ({ scene: scene.name, check }))),
    ...extraChecks.map((check) => ({ scene: '(run)', check })),
  ];

  // 编译状态：任何声明范围内的未编译检查项都不得 pass。
  for (const entry of allScoped) {
    if (entry.check.status === 'uncompiled' || entry.check.type === 'uncompiled') {
      const ref = `${entry.scene}/${entry.check.id}`;
      gaps.push({
        kind: 'check_uncompiled',
        detail: `检查未编译：${ref}（${entry.check.description}）${entry.check.detail ? `：${entry.check.detail}` : ''}`,
        refs: [ref],
      });
    }
  }
  if (config.requirements.length === 0 || input.coverage.total === 0) {
    gaps.push({
      kind: 'requirement_without_checks',
      detail: 'review_coverage.enabled=true 但未声明任何审查项',
      refs: ['requirements'],
    });
  }

  for (const requirement of config.requirements) {
    const item = input.coverage.items.find((entry) => entry.id === requirement.id);
    if (requirement.notApplicable) {
      if (!requirement.notApplicableReason?.trim()) {
        gaps.push({
          kind: 'applicability_unexplained',
          requirementId: requirement.id,
          detail: `审查项标记不适用但未说明理由：${requirement.id}`,
          refs: [requirement.id],
        });
      }
      continue;
    }
    const before = gaps.length;
    const add = (kind: ReviewCompletenessGapKind, detail: string, refs: string[]): void => {
      gaps.push({ kind, requirementId: requirement.id, detail, refs });
    };
    if (!hasAnySelector(requirement)) {
      add('requirement_without_checks', `审查项未绑定任何场景、检查类型或检查项：${requirement.id}`, [requirement.id]);
    }
    const missingScenes = requirement.scenes.filter((name) => !completedScenes.has(name));
    const completedForRequirement = requirement.scenes.filter((name) => completedScenes.has(name));
    const scope = requirement.scenes.length > 0
      ? allScoped.filter((entry) => completedForRequirement.includes(entry.scene))
      : allScoped;
    if (missingScenes.length > 0) {
      add('evidence_missing', `缺少或未完成场景证据：${missingScenes.join('、')}`, missingScenes);
    }
    for (const selector of requirement.checks) {
      const inAll = allScoped.filter((entry) => matchesSelector(entry.check, selector));
      const inScope = scope.filter((entry) => matchesSelector(entry.check, selector));
      if (inAll.length === 0) {
        add('requirement_without_checks', `需求绑定的检查项不存在：${selector}`, [selector]);
      } else if (inScope.length === 0) {
        add('requirement_without_checks', `检查项未在绑定场景执行：${selector}`, [selector]);
      } else if (!inScope.some((entry) => isExecutedCheckEvidence(entry.check))) {
        const statuses = [...new Set(inScope.map((entry) => entry.check.status))].join('/');
        add('evidence_missing', `检查项未执行：${selector}（${statuses}）`, [selector]);
      }
    }
    const executed = scope.filter((entry) => isExecutedCheckEvidence(entry.check));
    const missingTypes = requirement.checkTypes.filter((type) => (
      !executed.some((entry) => entry.check.type === type)
    ));
    if (missingTypes.length > 0) {
      add('evidence_missing', `缺少检查类型证据：${missingTypes.join('、')}`, missingTypes);
    }
    if (requirement.checks.length === 0
      && requirement.checkTypes.length === 0
      && requirement.scenes.length > 0
      && missingScenes.length === 0
      && scope.length === 0) {
      add('requirement_without_checks', `绑定场景内没有任何检查项：${requirement.id}`, requirement.scenes);
    }
    if (item?.status === 'covered') {
      if (item.evidence.length === 0) {
        add('evidence_missing', `审查项标记已覆盖但证据为空：${item.id}`, [item.id]);
      }
      for (const evidence of item.evidence) {
        const ref = `${evidence.scene}/${evidence.id}`;
        const check = findCheckEvidence(evidence, scenes, extraChecks);
        if (!check) {
          add('evidence_missing', `证据引用的检查项不存在：${ref}`, [ref]);
          continue;
        }
        if (!isExecutedCheckEvidence(check)) {
          add('evidence_missing', `证据引用的检查项未执行：${ref}（${check.status}）`, [ref]);
          continue;
        }
        if (!checkHasEvidencePayload(check)) {
          add('evidence_missing', `检查项缺少证据内容（detail/expr/evaluated）：${ref}`, [ref]);
        }
      }
    }
    if (item?.status === 'uncovered' && gaps.length === before) {
      add('evidence_missing', `审查项未覆盖：${item.id}${item.reason ? `（${item.reason}）` : ''}`, [item.id]);
    }
  }

  const evidenceState = input.evidence;
  if (evidenceState?.coverageArtifact === 'missing') {
    gaps.push({
      kind: 'evidence_missing',
      detail: '证据文件缺失：review-coverage.json',
      refs: ['review-coverage.json'],
    });
  } else if (evidenceState?.coverageArtifact === 'invalid') {
    gaps.push({
      kind: 'evidence_missing',
      detail: '证据文件无效：review-coverage.json',
      refs: ['review-coverage.json'],
    });
  }
  if (evidenceState?.storedCoverage && !coverageMatches(input.coverage, evidenceState.storedCoverage)) {
    gaps.push({
      kind: 'evidence_missing',
      detail: '覆盖矩阵记录证据与重算结果不一致',
      refs: ['review-coverage.json'],
    });
  }
  if (evidenceState?.resultCoverage && !coverageMatches(input.coverage, evidenceState.resultCoverage)) {
    gaps.push({
      kind: 'evidence_missing',
      detail: '运行结果记录的覆盖矩阵证据与重算结果不一致',
      refs: ['result.json#reviewCoverage'],
    });
  }
  for (const file of evidenceState?.missingFiles ?? []) {
    gaps.push({
      kind: 'evidence_missing',
      detail: `证据缺失：${file}`,
      refs: [file],
    });
  }

  const coverageGapCount = gaps.length;
  let changeImpactVerdict: Impact = 'none';
  const changeImpact = input.changeImpact;
  if (changeImpact?.enabled) {
    if (!changeImpact.passed) {
      changeImpactVerdict = changeImpact.verdictImpact;
      for (const file of changeImpact.uncoveredFiles) {
        gaps.push({
          kind: 'change_impact_gap',
          detail: `变更文件未映射到任何审查项：${file}`,
          refs: [file],
        });
      }
      for (const item of changeImpact.items) {
        if (item.status === 'unbound') {
          gaps.push({
            kind: 'change_impact_gap',
            requirementId: item.requirementId,
            detail: `受影响需求未绑定检查项：${item.requirementId}`,
            refs: [item.requirementId],
          });
        } else if (item.status === 'human') {
          gaps.push({
            kind: 'change_impact_gap',
            requirementId: item.requirementId,
            detail: `受影响需求为人工项，需人工复核：${item.requirementId}`,
            refs: [item.requirementId],
          });
        }
      }
    }
  }
  let verificationVerdict: Impact = 'none';
  const verification = input.runVerification;
  if (verification && !verification.passed) {
    verificationVerdict = verification.verdictImpact;
    const beforeVerification = gaps.length;
    for (const scene of verification.missingScenes) {
      gaps.push({ kind: 'change_impact_gap', detail: `历史运行漏跑场景：${scene}`, refs: [scene] });
    }
    for (const type of verification.missingCheckTypes) {
      gaps.push({ kind: 'change_impact_gap', detail: `历史运行漏跑检查类型：${type}`, refs: [type] });
    }
    for (const check of verification.missingChecks) {
      gaps.push({ kind: 'change_impact_gap', detail: `历史运行漏跑检查项：${check}`, refs: [check] });
    }
    if (gaps.length === beforeVerification) {
      gaps.push({
        kind: 'change_impact_gap',
        detail: `历史运行核对未通过：${verification.runId}`,
        refs: [verification.runId],
      });
    }
  }

  const coverageImpact: Impact = coverageGapCount > 0 ? onGap : 'none';
  const verdictImpact = maxImpact(maxImpact(coverageImpact, changeImpactVerdict), verificationVerdict);
  const passed = gaps.length === 0 && verdictImpact === 'none';
  const gapKinds = [...new Set(gaps.map((gap) => gap.kind))];
  const missing = [...new Set(gaps.map((gap) => gap.requirementId ?? gap.refs[0] ?? gap.detail))];
  const notes: string[] = [
    `审查项 ${input.coverage.total}（已覆盖 ${input.coverage.covered} / 不适用 ${input.coverage.notApplicable} / 未覆盖 ${input.coverage.uncovered}）`,
  ];
  if (gaps.length > 0) {
    notes.push(`${gaps.length} 个完备性缺口：${gapKinds.join('、')}`);
  }
  if (changeImpact?.enabled) {
    const loopOk = input.runVerification
      ? `，历史运行核对${input.runVerification.passed ? '通过' : '未通过'}（${input.runVerification.runId}）`
      : '';
    notes.push(`E-003 变更影响已核对：变更文件 ${changeImpact.changedFiles.length} 个，未映射 ${changeImpact.uncoveredFiles.length} 个${loopOk}`);
  } else if (!input.changeImpact) {
    notes.push('未提供变更文件清单，未执行 E-003 变更影响核对');
  }

  return {
    schema: 'eyeguard.review-completeness/1',
    enabled: true,
    passed,
    onGap,
    verdictImpact,
    totalRequirements: input.coverage.total,
    covered: input.coverage.covered,
    notApplicable: input.coverage.notApplicable,
    gaps,
    gapKinds,
    missing,
    ...(changeImpact?.enabled
      ? {
        changeImpact: {
          evaluated: true,
          uncoveredFiles: [...changeImpact.uncoveredFiles],
          ...(input.runVerification ? { runVerificationPassed: input.runVerification.passed } : {}),
        },
      }
      : {}),
    notes,
    boundary: REVIEW_COMPLETENESS_BOUNDARY,
  };
}
