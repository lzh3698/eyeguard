// E-305 自动归并与受控自动关闭：仅对已登记复发模式 + E-303 verified_fixed + 完整证据链执行自动关闭；
// 未知新模式升级人工；证据不足/预算耗尽/探索未完成/回归不关闭；绝不把“未再出现”写成“已修复”。
import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Config, ExploreBug, RunResult } from '../types.js';
import { bugHistoryPath, readBugHistory } from './bugs.js';
import { verifyFix, type FixDecision, type FixVerificationReport } from './fix-verification.js';
import { nowIso, relativeTo } from '../util.js';

export const AUTO_CLOSURE_SCHEMA = 'eyguard.auto-closures/1';
export const AUTO_CLOSURE_REVIEW_DAYS = 30;
export const AUTO_CLOSURE_BOUNDARY = '自动关闭仅依据 E-303 修复验证 verified_fixed、已登记的历史复发模式与 E-302/E-401 完整证据链；未知新模式升级人工，证据不足、预算耗尽、探索未完成或存在回归一律不关闭；关闭记录保存证据链哈希与复核到期时间，绝不把“未再出现”写成“已修复”，也不修改目标项目代码。';

export type AutoClosureAction = 'auto_closed' | 'planned_close' | 'escalated' | 'kept_open' | 'already_closed';

export interface AutoClosureEvidenceChain {
  beforeRunId: string;
  beforeBugArtifact: string;
  beforeTrace: string;
  beforeConsole: string;
  beforeNetwork: string;
  beforeRunLog: string;
  replayScreenshots: string[];
  afterRunId: string;
  afterEvidence: string;
  afterResult: string;
  fixVerificationDecision: FixDecision;
  fixVerificationHash: string;
  fixVerificationSummary: FixVerificationReport['summary'];
}

export interface AutoClosureRecord {
  fingerprint: string;
  bugId: string;
  title: string;
  action: AutoClosureAction;
  status: 'closed' | 'needs_review' | 'kept_open';
  patternKnown: boolean;
  historyOccurrences: number;
  verifyDecision: FixDecision;
  reason: string;
  evidenceChain: AutoClosureEvidenceChain;
  closedAt?: string;
  reviewBy?: string;
  reopenCondition?: string;
}

export interface AutoClosureLedger {
  schema: typeof AUTO_CLOSURE_SCHEMA;
  updatedAt: string;
  records: AutoClosureRecord[];
}

export interface AutoClosureReport {
  schema: typeof AUTO_CLOSURE_SCHEMA;
  project: string;
  type: string;
  beforeRunId: string;
  afterRunId: string;
  applied: boolean;
  ledgerPath: string;
  summary: {
    total: number;
    autoClosed: number;
    plannedClose: number;
    escalated: number;
    keptOpen: number;
    alreadyClosed: number;
    autoCloseAccuracy: number | null;
  };
  records: AutoClosureRecord[];
  verdictImpact: 'none' | 'needs_review';
  boundary: string;
}

export interface AutoCloseInput {
  config: Config;
  before: { result: RunResult; runDir: string };
  after: { result: RunResult; runDir: string };
  apply: boolean;
  bugId?: string;
}

function autoClosureLedgerPath(config: Config): string {
  return path.join(config.configDir, '.eyeguard', 'bug-closures.json');
}

function evidenceChainFor(
  beforeRunId: string,
  afterRunId: string,
  bug: ExploreBug,
  fixReport: FixVerificationReport,
  fixBugDecision: FixDecision,
): AutoClosureEvidenceChain {
  const evidence = bug.evidence;
  return {
    beforeRunId,
    beforeBugArtifact: bug.artifact,
    beforeTrace: evidence?.trace ?? '缺失',
    beforeConsole: evidence?.console ?? '缺失',
    beforeNetwork: evidence?.network ?? '缺失',
    beforeRunLog: evidence?.runLog ?? '缺失',
    replayScreenshots: evidence?.screenshots ?? [],
    afterRunId,
    afterEvidence: 'evidence.json',
    afterResult: 'result.json',
    fixVerificationDecision: fixBugDecision,
    fixVerificationHash: createHash('sha256').update(JSON.stringify(fixReport)).digest('hex').slice(0, 32),
    fixVerificationSummary: fixReport.summary,
  };
}

async function loadLedger(file: string): Promise<AutoClosureLedger> {
  let raw: string;
  try {
    raw = await readFile(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { schema: AUTO_CLOSURE_SCHEMA, updatedAt: nowIso(), records: [] };
    }
    throw new Error(`无法读取自动关闭台账 ${file}：${(error as Error).message}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new Error(`自动关闭台账不是合法 JSON：${(error as Error).message}`);
  }
  if (!parsed || typeof parsed !== 'object' || (parsed as { schema?: string }).schema !== AUTO_CLOSURE_SCHEMA
    || !Array.isArray((parsed as { records?: unknown }).records)) {
    throw new Error('自动关闭台账 schema 不匹配或 records 非数组');
  }
  const records = (parsed as { records: unknown[] }).records.filter((item): item is AutoClosureRecord => Boolean(
    item && typeof item === 'object'
    && typeof (item as AutoClosureRecord).fingerprint === 'string'
    && typeof (item as AutoClosureRecord).status === 'string',
  ));
  return {
    schema: AUTO_CLOSURE_SCHEMA,
    updatedAt: typeof (parsed as { updatedAt?: string }).updatedAt === 'string' ? (parsed as { updatedAt: string }).updatedAt : nowIso(),
    records,
  };
}

async function saveLedger(file: string, ledger: AutoClosureLedger): Promise<void> {
  const dir = path.dirname(file);
  await mkdir(dir, { recursive: true });
  const temp = `${file}.tmp-${process.pid}`;
  await writeFile(temp, `${JSON.stringify(ledger, null, 2)}\n`, 'utf8');
  await rename(temp, file);
}

function accuracyOf(ledger: AutoClosureLedger): number | null {
  const closed = ledger.records.filter((item) => item.status === 'closed');
  if (closed.length === 0) return null;
  const verified = closed.filter((item) => item.evidenceChain.fixVerificationDecision === 'verified_fixed').length;
  return Math.round((verified / closed.length) * 10000) / 100;
}

export async function autoCloseBugs(input: AutoCloseInput): Promise<AutoClosureReport> {
  const { config, before, after } = input;
  if (before.result.project !== config.project || after.result.project !== config.project) {
    throw new Error(`运行项目与配置项目不一致（${before.result.project}/${after.result.project} vs ${config.project}）`);
  }
  const fixReport = await verifyFix({
    before,
    after,
    ...(input.bugId ? { bugId: input.bugId } : {}),
  });
  const ledgerFile = autoClosureLedgerPath(config);
  const ledger = await loadLedger(ledgerFile);
  const historyFile = bugHistoryPath(config);
  const { history } = await readBugHistory(historyFile);
  const scope = history.scopes.find((item) => item.project === config.project && item.type === config.type);
  const records: AutoClosureRecord[] = [];
  const timestamp = nowIso();
  const reviewBy = new Date(Date.parse(timestamp) + AUTO_CLOSURE_REVIEW_DAYS * 24 * 60 * 60 * 1000).toISOString();
  let ledgerChanged = false;

  for (const bugResult of fixReport.bugs) {
    const beforeBug = (before.result.explore?.bugs ?? []).find((bug) => bug.id === bugResult.bugId);
    if (!beforeBug) continue;
    const entry = scope?.bugs.find((item) => item.fingerprint === beforeBug.fingerprint);
    const knownPattern = Boolean(entry && entry.firstSeen.runId !== before.result.runId);
    const chain = evidenceChainFor(before.result.runId, after.result.runId, beforeBug, fixReport, bugResult.decision);
    let action: AutoClosureAction;
    let status: AutoClosureRecord['status'];
    let reason: string;
    if (bugResult.decision !== 'verified_fixed') {
      action = 'kept_open';
      status = 'kept_open';
      reason = `修复验证未通过（${bugResult.decision}）：${bugResult.issues.map((item) => item.detail).join('；') || '证据不足/存在回归/未修复'}；不自动关闭`;
    } else if (!knownPattern) {
      action = 'escalated';
      status = 'needs_review';
      reason = `未知新模式（${entry ? `历史首见于 ${entry.firstSeen.runId}` : '未登记历史指纹'}），修复验证通过但升级人工复核，不自动关闭`;
    } else {
      const existing = ledger.records.find((item) => item.fingerprint === beforeBug.fingerprint);
      if (input.apply && existing?.status === 'closed') {
        action = 'already_closed';
        status = 'closed';
        reason = `已在自动关闭台账中关闭（${existing.closedAt ?? '-'}），保留原有证据链与复核到期时间`;
        records.push({ ...existing, action: 'already_closed', reason });
        continue;
      }
      action = input.apply ? 'auto_closed' : 'planned_close';
      status = input.apply ? 'closed' : 'kept_open';
      reason = `已知复发模式（历史首见 ${entry!.firstSeen.runId}，出现 ${entry!.occurrences} 次）+ E-303 verified_fixed + 完整证据链，符合受控自动关闭条件`;
    }
    const record: AutoClosureRecord = {
      fingerprint: beforeBug.fingerprint,
      bugId: beforeBug.id,
      title: beforeBug.title,
      action,
      status,
      patternKnown: knownPattern,
      historyOccurrences: entry?.occurrences ?? 0,
      verifyDecision: bugResult.decision,
      reason,
      evidenceChain: chain,
      ...(status === 'closed' ? {
        closedAt: timestamp,
        reviewBy,
        reopenCondition: '同指纹在后续运行复发、复核到期或证据被篡改/删除时重新打开复核',
      } : {}),
    };
    records.push(record);
    if (input.apply && (action === 'auto_closed' || action === 'escalated')) {
      const index = ledger.records.findIndex((item) => item.fingerprint === record.fingerprint && item.status === 'closed');
      const insertIndex = index >= 0 && action === 'auto_closed' ? index : ledger.records.findIndex((item) => item.fingerprint === record.fingerprint && item.status !== 'closed');
      if (insertIndex >= 0) ledger.records[insertIndex] = record;
      else ledger.records.push(record);
      ledgerChanged = true;
    }
  }
  if (ledgerChanged) {
    ledger.updatedAt = timestamp;
    await saveLedger(ledgerFile, ledger);
  }
  const autoClosed = records.filter((item) => item.action === 'auto_closed').length;
  const plannedClose = records.filter((item) => item.action === 'planned_close').length;
  const escalated = records.filter((item) => item.action === 'escalated').length;
  const keptOpen = records.filter((item) => item.action === 'kept_open').length;
  const alreadyClosed = records.filter((item) => item.action === 'already_closed').length;
  const accuracyLedger = await loadLedger(ledgerFile);
  return {
    schema: AUTO_CLOSURE_SCHEMA,
    project: config.project,
    type: config.type,
    beforeRunId: before.result.runId,
    afterRunId: after.result.runId,
    applied: input.apply,
    ledgerPath: relativeTo(config.configDir, ledgerFile),
    summary: {
      total: records.length,
      autoClosed,
      plannedClose,
      escalated,
      keptOpen,
      alreadyClosed,
      autoCloseAccuracy: accuracyOf(accuracyLedger),
    },
    records,
    verdictImpact: escalated > 0 || keptOpen > 0 ? 'needs_review' : 'none',
    boundary: AUTO_CLOSURE_BOUNDARY,
  };
}