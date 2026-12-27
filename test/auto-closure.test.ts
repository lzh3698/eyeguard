import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Config, ExploreBug, ExploreResult, RunResult } from '../src/types.js';
import { autoCloseBugs, AUTO_CLOSURE_SCHEMA } from '../src/history/auto-closure.js';
import { writeEvidenceBundle } from '../src/evidence/verdict-evidence.js';
import { bugHistoryPath } from '../src/history/bugs.js';

async function withTempDir(run: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'eyeguard-auto-close-'));
  try {
    await run(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function configFor(dir: string, project = 'close-project'): Config {
  return { project, type: 'web', configDir: dir, configPath: path.join(dir, 'eyguard.yaml') } as unknown as Config;
}

function makeBug(overrides: Partial<ExploreBug> = {}): ExploreBug {
  const id = overrides.id ?? 'BUG-001';
  return {
    id,
    title: '控制台错误：stable-error',
    severity: 'high',
    source: 'deterministic',
    type: 'console_error',
    description: '控制台错误：stable-error',
    stateLabel: '首页',
    originalSteps: ['点击 #stable'],
    minimizedSteps: ['点击 #stable'],
    reproducible: true,
    verification: 'reproduced',
    stability: 'stable',
    attempts: 3,
    artifact: `bugs/${id}.json`,
    createdAt: '2026-01-01T00:00:00.000Z',
    fingerprint: 'fp-stable',
    historyStatus: 'recurring',
    historyFirstSeenRun: 'run-old',
    historyOccurrences: 2,
    ...overrides,
  };
}

function withEvidence(bug: ExploreBug): ExploreBug {
  const base = `bugs/${bug.id}`;
  return {
    ...bug,
    evidence: {
      dir: base,
      trace: `${base}/trace.json`,
      console: `${base}/console.json`,
      network: `${base}/network.json`,
      runLog: `${base}/run.log`,
      screenshots: [`${base}/screenshots/replay-1.png`],
    },
  };
}

function makeResult(input: {
  runId: string;
  createdAt?: string;
  verdict?: RunResult['verdict'];
  explore?: Partial<ExploreResult>;
}): RunResult {
  const explore: ExploreResult = {
    enabled: true,
    adapter: 'web',
    status: 'explored',
    startedAt: input.createdAt ?? '2026-01-01T00:00:00.000Z',
    finishedAt: input.createdAt ?? '2026-01-01T00:00:01.000Z',
    durationMs: 1000,
    goal: '自动关闭测试',
    budget: { maxSteps: 5, maxMinutes: 5, maxTokens: 1000 },
    usage: { steps: 1, minutes: 0, tokens: 0 },
    states: [],
    edges: [],
    steps: [{ index: 1, action: '点击 #stable' } as any],
    findings: [],
    bugs: [],
    plannerCalls: 1,
    plannerErrors: 0,
    plannerTokens: 0,
    coverage: { passed: true, requiredScenes: [], missingScenes: [], requiredCheckTypes: [], missingCheckTypes: [], requiredStates: [], missingStates: [], notes: [], coveredScenes: [], coveredCheckTypes: [] },
    verdict: 'pass',
    reasons: [],
    ...input.explore,
  };
  return {
    schemaVersion: 'eyeguard.p2-adapters/11',
    runId: input.runId,
    project: 'close-project',
    type: 'web',
    adapter: {} as any,
    createdAt: input.createdAt ?? '2026-01-01T00:00:00.000Z',
    finishedAt: input.createdAt ?? '2026-01-01T00:00:01.000Z',
    verdict: input.verdict ?? 'pass',
    verdictLabel: '通过',
    reasons: [],
    scenes: [],
    summary: {} as any,
    review: {} as any,
    vision: {} as any,
    coverage: { passed: true, requiredScenes: [], missingScenes: [], requiredCheckTypes: [], missingCheckTypes: [], requiredStates: [], missingStates: [], notes: [], coveredScenes: [], coveredCheckTypes: [] },
    risk: {} as any,
    cost: {} as any,
    explore,
    environment: {} as any,
    artifacts: {} as any,
  };
}

async function prepareRun(dir: string, result: RunResult, config: Config): Promise<string> {
  const runDir = path.join(dir, result.runId);
  await mkdir(runDir, { recursive: true });
  for (const bug of result.explore?.bugs ?? []) {
    if (!bug.evidence) continue;
    const bugDirRel = bug.artifact.replace(/\.json$/, '');
    await mkdir(path.join(runDir, bugDirRel, 'screenshots'), { recursive: true });
    await writeFile(path.join(runDir, bug.artifact), JSON.stringify({ schema_version: 'eyeguard.bug/2', id: bug.id }), 'utf8');
    await writeFile(path.join(runDir, bug.evidence.trace), JSON.stringify({
      schema_version: 'eyeguard.bug-trace/1',
      attempts: 3,
      attempts_log: [{ run: 1, phase: 'initial', result: 'reproduced' }],
    }), 'utf8');
    await writeFile(path.join(runDir, bug.evidence.console), JSON.stringify({ schema_version: 'eyeguard.bug-console/1', attempts: [] }), 'utf8');
    await writeFile(path.join(runDir, bug.evidence.network), JSON.stringify({ schema_version: 'eyeguard.bug-network/1', attempts: [] }), 'utf8');
    await writeFile(path.join(runDir, bug.evidence.runLog), 'verification=reproduced\n', 'utf8');
    for (const shot of bug.evidence.screenshots) await writeFile(path.join(runDir, shot), 'png', 'utf8');
  }
  await writeFile(path.join(runDir, 'result.json'), JSON.stringify(result, null, 2), 'utf8');
  await writeEvidenceBundle({ runDir, result, config });
  return runDir;
}

async function seedHistory(config: Config, input: { firstSeenRun: string; occurrences?: number }): Promise<void> {
  const file = bugHistoryPath(config);
  await mkdir(path.dirname(file), { recursive: true });
  const at = '2026-01-01T00:00:00.000Z';
  await writeFile(file, JSON.stringify({
    schemaVersion: 'eyeguard.bug-history/1',
    updatedAt: at,
    scopes: [{
      project: config.project,
      type: config.type,
      lastRunId: input.firstSeenRun,
      lastRunAt: at,
      bugs: [{
        fingerprint: 'fp-stable',
        title: '控制台错误：stable-error',
        severity: 'high',
        source: 'deterministic',
        type: 'console_error',
        description: '控制台错误：stable-error',
        status: 'open',
        occurrences: input.occurrences ?? 2,
        missedRuns: 0,
        firstSeen: { runId: input.firstSeenRun, at },
        lastSeen: { runId: 'run-old', at },
        examples: [],
      }],
    }],
  }, null, 2), 'utf8');
}

test('E-305 已知复发模式 + verified_fixed 才自动关闭，保留证据链/复核到期且重复执行幂等', async () => {
  await withTempDir(async (dir) => {
    const config = configFor(dir);
    await seedHistory(config, { firstSeenRun: 'run-old' });
    const before = makeResult({
      runId: 'before',
      verdict: 'blocked',
      explore: { verdict: 'blocked', bugs: [withEvidence(makeBug())] },
    });
    const after = makeResult({ runId: 'after', createdAt: '2026-01-02T00:00:00.000Z' });
    const beforeDir = await prepareRun(dir, before, config);
    const afterDir = await prepareRun(dir, after, config);

    const preview = await autoCloseBugs({ config, before: { result: before, runDir: beforeDir }, after: { result: after, runDir: afterDir }, apply: false });
    assert.equal(preview.schema, AUTO_CLOSURE_SCHEMA);
    assert.equal(preview.applied, false);
    assert.equal(preview.summary.plannedClose, 1);
    assert.equal(preview.summary.autoClosed, 0);
    assert.equal(preview.records[0]!.action, 'planned_close');
    assert.equal(preview.summary.autoCloseAccuracy, null);

    const applied = await autoCloseBugs({ config, before: { result: before, runDir: beforeDir }, after: { result: after, runDir: afterDir }, apply: true });
    assert.equal(applied.applied, true);
    assert.equal(applied.summary.autoClosed, 1);
    assert.equal(applied.summary.autoCloseAccuracy, 100);
    assert.equal(applied.verdictImpact, 'none');
    const record = applied.records[0]!;
    assert.equal(record.action, 'auto_closed');
    assert.equal(record.status, 'closed');
    assert.equal(record.patternKnown, true);
    assert.equal(record.historyOccurrences, 2);
    assert.equal(record.verifyDecision, 'verified_fixed');
    assert.ok(record.closedAt);
    assert.ok(record.reviewBy);
    assert.ok(Date.parse(record.reviewBy!) - Date.parse(record.closedAt!) === 30 * 24 * 60 * 60 * 1000);
    assert.equal(record.evidenceChain.beforeTrace, 'bugs/BUG-001/trace.json');
    assert.equal(record.evidenceChain.afterEvidence, 'evidence.json');
    assert.equal(record.evidenceChain.fixVerificationDecision, 'verified_fixed');
    assert.match(record.evidenceChain.fixVerificationHash, /^[a-f0-9]{32}$/);
    const ledgerPath = path.join(dir, applied.ledgerPath);
    const ledger = JSON.parse(await readFile(ledgerPath, 'utf8')) as { schema: string; records: Array<{ status: string; fingerprint: string }> };
    assert.equal(ledger.schema, AUTO_CLOSURE_SCHEMA);
    assert.equal(ledger.records.length, 1);
    assert.equal(ledger.records[0]!.status, 'closed');
    assert.equal(ledger.records[0]!.fingerprint, 'fp-stable');
    assert.match(applied.boundary, /绝不把“未再出现”写成“已修复”/);

    const again = await autoCloseBugs({ config, before: { result: before, runDir: beforeDir }, after: { result: after, runDir: afterDir }, apply: true });
    assert.equal(again.summary.alreadyClosed, 1);
    assert.equal(again.summary.autoClosed, 0);
    assert.equal(again.records[0]!.action, 'already_closed');
    const ledgerAfter = JSON.parse(await readFile(ledgerPath, 'utf8')) as { records: unknown[] };
    assert.equal(ledgerAfter.records.length, 1);
  });
});

test('E-305 证据不足/探索未完成/仍存在缺陷一律不自动关闭', async () => {
  await withTempDir(async (dir) => {
    const config = configFor(dir);
    await seedHistory(config, { firstSeenRun: 'run-old' });
    const before = makeResult({
      runId: 'before',
      verdict: 'blocked',
      explore: { verdict: 'blocked', bugs: [withEvidence(makeBug())] },
    });
    const afterIncomplete = makeResult({
      runId: 'after-incomplete',
      createdAt: '2026-01-02T00:00:00.000Z',
      verdict: 'needs_review',
      explore: { status: 'budget_exhausted', reason: '达到步数上限', steps: [] },
    });
    const afterStill = makeResult({
      runId: 'after-still',
      createdAt: '2026-01-03T00:00:00.000Z',
      verdict: 'blocked',
      explore: { verdict: 'blocked', bugs: [withEvidence(makeBug())] },
    });
    const beforeDir = await prepareRun(dir, before, config);
    const incompleteDir = await prepareRun(dir, afterIncomplete, config);
    const stillDir = await prepareRun(dir, afterStill, config);
    const report = await autoCloseBugs({
      config,
      before: { result: before, runDir: beforeDir },
      after: { result: afterIncomplete, runDir: incompleteDir },
      apply: true,
    });
    assert.equal(report.summary.keptOpen, 1);
    assert.equal(report.summary.autoClosed, 0);
    assert.equal(report.summary.autoCloseAccuracy, null);
    assert.equal(report.records[0]!.action, 'kept_open');
    assert.equal(report.records[0]!.status, 'kept_open');
    assert.equal(report.verdictImpact, 'needs_review');
    assert.ok(report.records[0]!.reason.includes('不自动关闭'));
    assert.equal(await readFile(path.join(dir, '.eyeguard', 'bug-closures.json'), 'utf8').catch(() => 'missing'), 'missing');

    const stillReport = await autoCloseBugs({
      config,
      before: { result: before, runDir: beforeDir },
      after: { result: afterStill, runDir: stillDir },
      apply: true,
    });
    assert.equal(stillReport.summary.keptOpen, 1);
    assert.equal(stillReport.summary.autoClosed, 0);
    assert.equal(stillReport.records[0]!.verifyDecision, 'not_fixed');
    assert.equal(await readFile(path.join(dir, '.eyeguard', 'bug-closures.json'), 'utf8').catch(() => 'missing'), 'missing');
  });
});

test('E-305 未知新模式即使修复验证通过也升级人工，不自动关闭', async () => {
  await withTempDir(async (dir) => {
    const config = configFor(dir);
    await seedHistory(config, { firstSeenRun: 'before', occurrences: 1 });
    const before = makeResult({
      runId: 'before',
      verdict: 'blocked',
      explore: { verdict: 'blocked', bugs: [withEvidence(makeBug({ historyStatus: 'new', historyFirstSeenRun: 'before', historyOccurrences: 1 }))] },
    });
    const after = makeResult({ runId: 'after', createdAt: '2026-01-02T00:00:00.000Z' });
    const beforeDir = await prepareRun(dir, before, config);
    const afterDir = await prepareRun(dir, after, config);
    const report = await autoCloseBugs({
      config,
      before: { result: before, runDir: beforeDir },
      after: { result: after, runDir: afterDir },
      apply: true,
    });
    assert.equal(report.records[0]!.verifyDecision, 'verified_fixed');
    assert.equal(report.records[0]!.patternKnown, false);
    assert.equal(report.records[0]!.action, 'escalated');
    assert.equal(report.records[0]!.status, 'needs_review');
    assert.ok(report.records[0]!.reason.includes('未知新模式'));
    assert.equal(report.summary.autoClosed, 0);
    assert.equal(report.summary.escalated, 1);
    assert.equal(report.verdictImpact, 'needs_review');
    const ledger = JSON.parse(await readFile(path.join(dir, report.ledgerPath), 'utf8')) as { records: Array<{ status: string }> };
    assert.equal(ledger.records[0]!.status, 'needs_review');
  });
});

test('E-305 自动关闭台账损坏或 schema 不符时失败闭合', async () => {
  await withTempDir(async (dir) => {
    const config = configFor(dir);
    await seedHistory(config, { firstSeenRun: 'run-old' });
    const before = makeResult({
      runId: 'before',
      verdict: 'blocked',
      explore: { verdict: 'blocked', bugs: [withEvidence(makeBug())] },
    });
    const after = makeResult({ runId: 'after', createdAt: '2026-01-02T00:00:00.000Z' });
    const beforeDir = await prepareRun(dir, before, config);
    const afterDir = await prepareRun(dir, after, config);
    const ledgerPath = path.join(dir, '.eyeguard', 'bug-closures.json');
    await mkdir(path.dirname(ledgerPath), { recursive: true });
    await writeFile(ledgerPath, 'not json', 'utf8');
    await assert.rejects(
      autoCloseBugs({ config, before: { result: before, runDir: beforeDir }, after: { result: after, runDir: afterDir }, apply: true }),
      /不是合法 JSON/,
    );
    await writeFile(ledgerPath, JSON.stringify({ schema: 'wrong', records: [] }), 'utf8');
    await assert.rejects(
      autoCloseBugs({ config, before: { result: before, runDir: beforeDir }, after: { result: after, runDir: afterDir }, apply: true }),
      /schema 不匹配/,
    );
  });
});