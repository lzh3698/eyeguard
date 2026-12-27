// E-303 修复验证闭环：对比修复前后运行，验证原复现步骤覆盖、问题消失、无新增回归与基线变化；
// 证据不足或结果不一致时显式 needs_review，不把“本次未复现”当作已修复，本模块不修改历史/不自动关闭。
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { ExploreBug, RunResult } from '../types.js';
import { verifyEvidenceBundle } from '../evidence/verdict-evidence.js';
import { fileExists, isPathInside, nowIso } from '../util.js';

export const FIX_VERIFICATION_SCHEMA = 'eyeguard.fix-verification/1';
export const FIX_VERIFICATION_BOUNDARY = '修复验证仅对比指定修复前后运行目录并离线复核证据，覆盖原最小复现步骤、相关回归与基线变化；判定 verified_fixed 只表示本次运行范围内验证通过且可供后续受控关闭/人工复核使用，不证明其它环境或未观测路径已修复；本命令不修改 Bug 历史、不自动关闭 Bug，证据不足或验证不完整时不得自动关闭。';

export type FixDecision = 'verified_fixed' | 'not_fixed' | 'insufficient_evidence' | 'regressed';

export interface FixIssue {
  code:
    | 'before_not_stable'
    | 'before_missing_steps'
    | 'before_evidence_missing'
    | 'before_evidence_invalid'
    | 'after_incomplete'
    | 'after_coverage_incomplete'
    | 'after_evidence_invalid'
    | 'original_step_not_covered'
    | 'after_steps_missing'
    | 'bug_still_present';
  detail: string;
}

export interface StepCoverageItem {
  step: string;
  covered: boolean;
  matchedStepIndex?: number;
  matchedAction?: string;
}

export interface BaselineChange {
  scene: string;
  code: string;
  detail: string;
  blocking: boolean;
}

export interface FixVerificationBugResult {
  bugId: string;
  fingerprint: string;
  title: string;
  beforeRunId: string;
  beforeVerification: string;
  beforeStability?: string;
  requiredSteps: string[];
  stepCoverage: StepCoverageItem[];
  stepsCovered: boolean;
  stillPresent: boolean;
  afterBugId?: string;
  issues: FixIssue[];
  decision: FixDecision;
  eligibleForAutoClose: boolean;
}

export interface RegressionReport {
  passed: boolean;
  newBugs: string[];
  newFindings: string[];
  newSceneFailures: string[];
  verdictWorse: boolean;
  coverageRegressed: boolean;
  stateCoverageRegressed: boolean;
  baselineChanges: BaselineChange[];
  issues: string[];
}

export interface FixVerificationReport {
  schema: typeof FIX_VERIFICATION_SCHEMA;
  project: string;
  type: RunResult['type'];
  beforeRunId: string;
  afterRunId: string;
  generatedAt: string;
  decision: FixDecision;
  eligibleForAutoClose: boolean;
  summary: {
    total: number;
    verifiedFixed: number;
    notFixed: number;
    insufficientEvidence: number;
    regressed: number;
  };
  bugs: FixVerificationBugResult[];
  regression: RegressionReport;
  baseline: { passed: boolean; changes: BaselineChange[] };
  verdictImpact: 'none' | 'needs_review';
  boundary: string;
}

export interface VerifyFixInput {
  before: { result: RunResult; runDir: string };
  after: { result: RunResult; runDir: string };
  bugId?: string;
}

function normalizeStep(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

function findingKey(source: string, type: string, description: string): string {
  return `${source}|${type}|${normalizeStep(description)}`;
}

function verdictRank(verdict: RunResult['verdict']): number {
  return verdict === 'blocked' ? 2 : verdict === 'needs_review' ? 1 : 0;
}

function resolveEvidenceFile(runDir: string, relative: string): string | undefined {
  const resolved = path.resolve(runDir, relative);
  if (!isPathInside(path.resolve(runDir), resolved)) return undefined;
  return resolved;
}

async function inspectBeforeEvidence(
  runDir: string,
  bug: ExploreBug,
): Promise<{ passed: boolean; issues: FixIssue[] }> {
  const issues: FixIssue[] = [];
  const evidence = bug.evidence;
  if (!evidence) {
    issues.push({ code: 'before_evidence_missing', detail: `Bug ${bug.id} 缺少 E-302 证据路径（trace/console/network/run.log/截图）` });
    return { passed: false, issues };
  }
  const files = [bug.artifact, evidence.trace, evidence.console, evidence.network, evidence.runLog, ...evidence.screenshots];
  for (const relative of files) {
    const resolved = resolveEvidenceFile(runDir, relative);
    if (!resolved || !(await fileExists(resolved))) {
      issues.push({ code: 'before_evidence_missing', detail: `Bug ${bug.id} 证据文件缺失或越界：${relative}` });
      return { passed: false, issues };
    }
  }
  const tracePath = resolveEvidenceFile(runDir, evidence.trace)!;
  let trace: { schema_version?: string; attempts_log?: Array<{ result?: string }> } | null = null;
  try {
    trace = JSON.parse(await readFile(tracePath, 'utf8')) as { schema_version?: string; attempts_log?: Array<{ result?: string }> };
  } catch (error) {
    issues.push({ code: 'before_evidence_invalid', detail: `Bug ${bug.id} trace 无法解析：${(error as Error).message}` });
    return { passed: false, issues };
  }
  if (!trace || trace.schema_version !== 'eyeguard.bug-trace/1'
    || !Array.isArray(trace.attempts_log)
    || !trace.attempts_log.some((item) => item.result === 'reproduced')) {
    issues.push({ code: 'before_evidence_invalid', detail: `Bug ${bug.id} trace 缺少稳定复现的重放记录或 schema 不匹配` });
    return { passed: false, issues };
  }
  return { passed: issues.length === 0, issues };
}

function analyzeBaseline(before: RunResult, after: RunResult): BaselineChange[] {
  const beforeScenes = new Map(before.scenes.map((scene) => [scene.name, scene]));
  const changes: BaselineChange[] = [];
  for (const scene of after.scenes) {
    const prior = beforeScenes.get(scene.name);
    if (!scene.baseline && !scene.diff) continue;
    const baselineStatus = scene.baseline?.status;
    if (baselineStatus === 'mismatch') {
      changes.push({ scene: scene.name, code: 'baseline_mismatch', detail: '基线元数据/哈希不一致', blocking: true });
    } else if (baselineStatus === 'candidate') {
      changes.push({ scene: scene.name, code: 'baseline_unapproved', detail: '基线为未批准候选', blocking: true });
    } else if (baselineStatus === 'missing' && prior?.baseline && prior.baseline.status !== 'missing') {
      changes.push({ scene: scene.name, code: 'baseline_status_changed', detail: `基线状态由 ${prior.baseline.status} 变为 missing`, blocking: true });
    }
    if (scene.baseline?.drift?.status === 'alert') {
      changes.push({ scene: scene.name, code: 'baseline_drift_alert', detail: `基线漂移告警（连续 ${scene.baseline.drift.consecutive} 次）`, blocking: true });
    }
    if (scene.diff) {
      if (scene.diff.status === 'size_mismatch' || scene.diff.status === 'error') {
        changes.push({ scene: scene.name, code: `baseline_diff_${scene.diff.status}`, detail: scene.diff.message ?? `基线差异状态 ${scene.diff.status}`, blocking: true });
      } else if (scene.diff.status === 'compared') {
        const ratio = scene.diff.ratio ?? 0;
        if (ratio > scene.diff.threshold) {
          changes.push({ scene: scene.name, code: 'baseline_diff_exceeded', detail: `像素差异 ${ratio.toFixed(4)} 超过阈值 ${scene.diff.threshold}`, blocking: true });
        } else if (ratio > 0 || (scene.diff.diffPixels ?? 0) > 0) {
          changes.push({ scene: scene.name, code: 'baseline_minor_diff', detail: `存在阈值内像素差异 ${ratio.toFixed(4)}（差异像素 ${scene.diff.diffPixels ?? 0}）`, blocking: false });
        }
      }
    }
  }
  return changes;
}

function analyzeRegression(before: RunResult, after: RunResult): RegressionReport {
  const beforeExplore = before.explore;
  const afterExplore = after.explore;
  const beforeBugFps = new Set((beforeExplore?.bugs ?? []).map((bug) => bug.fingerprint));
  const newBugs = (afterExplore?.bugs ?? [])
    .filter((bug) => !beforeBugFps.has(bug.fingerprint))
    .map((bug) => `${bug.id}:${bug.fingerprint}:${bug.title}`);
  const beforeFindings = new Set((beforeExplore?.findings ?? []).map((item) => findingKey(item.source, item.type, item.description)));
  const newFindings = (afterExplore?.findings ?? [])
    .filter((item) => !beforeFindings.has(findingKey(item.source, item.type, item.description)))
    .map((item) => `${item.source}|${item.type}|${item.description}`);
  const failureStatuses = new Set(['fail', 'unknown', 'uncompiled']);
  const beforeFailures = new Set<string>();
  for (const scene of before.scenes) {
    for (const check of scene.checks ?? []) {
      if (failureStatuses.has(check.status)) beforeFailures.add(`${scene.name}\u0000${check.id}`);
    }
  }
  const newSceneFailures: string[] = [];
  for (const scene of after.scenes) {
    for (const check of scene.checks ?? []) {
      if (!failureStatuses.has(check.status)) continue;
      const key = `${scene.name}\u0000${check.id}`;
      if (!beforeFailures.has(key)) newSceneFailures.push(`${scene.name}/${check.id}:${check.status}`);
    }
  }
  const verdictWorse = verdictRank(after.verdict) > verdictRank(before.verdict);
  const coverageRegressed = before.coverage?.passed === true && after.coverage?.passed === false;
  const beforeStates = beforeExplore?.stateCoverage?.statesReached;
  const afterStates = afterExplore?.stateCoverage?.statesReached;
  const stateCoverageRegressed = typeof beforeStates === 'number' && typeof afterStates === 'number' && afterStates < beforeStates;
  const baselineChanges = analyzeBaseline(before, after);
  const blockingBaseline = baselineChanges.filter((item) => item.blocking);
  const issues: string[] = [];
  if (newBugs.length > 0) issues.push(`新增 Bug 单 ${newBugs.length} 个：${newBugs.join('；')}`);
  if (newFindings.length > 0) issues.push(`新增发现 ${newFindings.length} 个：${newFindings.slice(0, 5).join('；')}`);
  if (newSceneFailures.length > 0) issues.push(`新增场景失败 ${newSceneFailures.length} 项：${newSceneFailures.slice(0, 5).join('；')}`);
  if (verdictWorse) issues.push(`整体结论恶化：${before.verdict} → ${after.verdict}`);
  if (coverageRegressed) issues.push('覆盖率门禁由通过变为不通过');
  if (stateCoverageRegressed) issues.push(`可达状态覆盖下降：${beforeStates} → ${afterStates}`);
  for (const item of blockingBaseline) {
    issues.push(`基线变化 [${item.code}] ${item.scene}：${item.detail}`);
  }
  return {
    passed: issues.length === 0,
    newBugs,
    newFindings,
    newSceneFailures,
    verdictWorse,
    coverageRegressed,
    stateCoverageRegressed,
    baselineChanges,
    issues,
  };
}

export async function verifyFix(input: VerifyFixInput): Promise<FixVerificationReport> {
  const { before, after } = input;
  if (before.result.project !== after.result.project || before.result.type !== after.result.type) {
    throw new Error(`修复前后运行的项目/类型不一致（${before.result.project}/${before.result.type} vs ${after.result.project}/${after.result.type}）`);
  }
  if (before.result.runId === after.result.runId || path.resolve(before.runDir) === path.resolve(after.runDir)) {
    throw new Error('修复前后运行不能是同一个运行目录');
  }
  if (after.result.createdAt < before.result.createdAt) {
    throw new Error(`修复后运行时间早于修复前运行（${after.result.createdAt} < ${before.result.createdAt}）`);
  }
  const allBeforeBugs = before.result.explore?.bugs ?? [];
  if (allBeforeBugs.length === 0) {
    throw new Error('修复前运行没有可验证的 Bug 单');
  }
  const selectedBugs = input.bugId
    ? allBeforeBugs.filter((bug) => bug.id === input.bugId || bug.fingerprint === input.bugId)
    : allBeforeBugs;
  if (selectedBugs.length === 0) {
    throw new Error(`修复前运行找不到指定 Bug：${input.bugId}`);
  }
  const afterExplore = after.result.explore;
  const regression = analyzeRegression(before.result, after.result);
  const afterEvidence = await verifyEvidenceBundle(after.runDir);
  const afterGlobalIssues: FixIssue[] = [];
  if (!afterExplore || !afterExplore.enabled || afterExplore.status !== 'explored') {
    afterGlobalIssues.push({
      code: 'after_incomplete',
      detail: `修复后探索未完整完成（${afterExplore?.status ?? '未执行'}${afterExplore?.reason ? `：${afterExplore.reason}` : ''}）`,
    });
  }
  if (after.result.coverage && after.result.coverage.passed === false) {
    afterGlobalIssues.push({
      code: 'after_coverage_incomplete',
      detail: `修复后覆盖率门禁未通过（缺失场景：${after.result.coverage.missingScenes.join('、') || '无'}；缺失状态：${after.result.coverage.missingStates.join('、') || '无'}）`,
    });
  }
  if (!afterEvidence.passed) {
    afterGlobalIssues.push({
      code: 'after_evidence_invalid',
      detail: `修复后证据包复核未通过：${afterEvidence.issues.slice(0, 3).map((item) => `[${item.code}] ${item.detail}`).join('；')}`,
    });
  }
  const afterActions = (afterExplore?.steps ?? []).map((step) => normalizeStep(step.action));
  const afterBugs = afterExplore?.bugs ?? [];
  const bugResults: FixVerificationBugResult[] = [];

  for (const bug of selectedBugs) {
    const issues: FixIssue[] = [];
    if (!bug.reproducible || bug.verification !== 'reproduced'
      || bug.stability === 'unstable' || bug.stability === 'not_reproduced' || bug.stability === 'inconclusive') {
      issues.push({
        code: 'before_not_stable',
        detail: `修复前 Bug ${bug.id} 不是稳定复现（verification=${bug.verification}，stability=${bug.stability ?? '未记录'}）`,
      });
    }
    const requiredSteps = (bug.minimizedSteps && bug.minimizedSteps.length > 0
      ? bug.minimizedSteps
      : bug.originalSteps).map(normalizeStep).filter((step) => step.length > 0);
    if (requiredSteps.length === 0) {
      issues.push({ code: 'before_missing_steps', detail: `修复前 Bug ${bug.id} 没有可校验的复现步骤` });
    }
    const beforeEvidence = await inspectBeforeEvidence(before.runDir, bug);
    issues.push(...beforeEvidence.issues);
    const stepCoverage: StepCoverageItem[] = requiredSteps.map((step) => {
      const index = afterActions.findIndex((action) => action === step);
      return {
        step,
        covered: index >= 0,
        ...(index >= 0 ? { matchedStepIndex: index, matchedAction: afterActions[index]! } : {}),
      };
    });
    if (requiredSteps.length > 0 && stepCoverage.some((item) => !item.covered)) {
      const missing = stepCoverage.filter((item) => !item.covered).map((item) => item.step);
      issues.push({
        code: afterActions.length === 0 ? 'after_steps_missing' : 'original_step_not_covered',
        detail: `修复后运行未覆盖原复现步骤：${missing.join(' → ')}`,
      });
    }
    issues.push(...afterGlobalIssues);
    const stillPresentBug = afterBugs.find((item) => item.fingerprint === bug.fingerprint);
    const stillPresent = Boolean(stillPresentBug);
    if (stillPresentBug) {
      issues.push({
        code: 'bug_still_present',
        detail: `修复后运行仍出现同指纹 Bug ${stillPresentBug.id}（verification=${stillPresentBug.verification}）`,
      });
    }
    let decision: FixDecision;
    if (stillPresent) decision = 'not_fixed';
    else if (issues.length > 0) decision = 'insufficient_evidence';
    else if (!regression.passed) decision = 'regressed';
    else decision = 'verified_fixed';
    bugResults.push({
      bugId: bug.id,
      fingerprint: bug.fingerprint,
      title: bug.title,
      beforeRunId: before.result.runId,
      beforeVerification: bug.verification,
      ...(bug.stability ? { beforeStability: bug.stability } : {}),
      requiredSteps,
      stepCoverage,
      stepsCovered: requiredSteps.length > 0 && stepCoverage.every((item) => item.covered),
      stillPresent,
      ...(stillPresentBug ? { afterBugId: stillPresentBug.id } : {}),
      issues,
      decision,
      eligibleForAutoClose: decision === 'verified_fixed',
    });
  }
  const summary = {
    total: bugResults.length,
    verifiedFixed: bugResults.filter((item) => item.decision === 'verified_fixed').length,
    notFixed: bugResults.filter((item) => item.decision === 'not_fixed').length,
    insufficientEvidence: bugResults.filter((item) => item.decision === 'insufficient_evidence').length,
    regressed: bugResults.filter((item) => item.decision === 'regressed').length,
  };
  const decision: FixDecision = summary.notFixed > 0
    ? 'not_fixed'
    : summary.regressed > 0
      ? 'regressed'
      : summary.insufficientEvidence > 0 || summary.total === 0
        ? 'insufficient_evidence'
        : 'verified_fixed';
  const baselineChanges = regression.baselineChanges;
  return {
    schema: FIX_VERIFICATION_SCHEMA,
    project: before.result.project,
    type: before.result.type,
    beforeRunId: before.result.runId,
    afterRunId: after.result.runId,
    generatedAt: nowIso(),
    decision,
    eligibleForAutoClose: decision === 'verified_fixed' && bugResults.every((item) => item.eligibleForAutoClose),
    summary,
    bugs: bugResults,
    regression,
    baseline: {
      passed: !baselineChanges.some((item) => item.blocking),
      changes: baselineChanges,
    },
    verdictImpact: decision === 'verified_fixed' ? 'none' : 'needs_review',
    boundary: FIX_VERIFICATION_BOUNDARY,
  };
}