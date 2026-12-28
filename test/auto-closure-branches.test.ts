import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Config, ExploreBug, ExploreResult, RunResult } from '../src/types.js';
import { autoCloseBugs, AUTO_CLOSURE_SCHEMA } from '../src/history/auto-closure.js';
import { writeEvidenceBundle } from '../src/evidence/verdict-evidence.js';

async function withTempDir(run: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'eyeguard-auto-branches-'));
  try {
    await run(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function configFor(dir: string): Config {
  return { project: 'close-branch', type: 'web', configDir: dir, configPath: path.join(dir, 'eyguard.yaml') } as unknown as Config;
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
    fingerprint: `fp-${id}`,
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
  project?: string;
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
    goal: '自动关闭分支测试',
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
    project: input.project ?? 'close-branch',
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

async function seedHistory(config: Config, fingerprint: string, firstSeenRun: string): Promise<void> {
  const file = path.join(config.configDir, '.eyeguard', 'bug-history.json');
  await mkdir(path.dirname(file), { recursive: true });
  const at = '2026-01-01T00:00:00.000Z';
  await writeFile(file, JSON.stringify({
    schemaVersion: 'eyeguard.bug-history/1',
    updatedAt: at,
    scopes: [{
      project: config.project,
      type: config.type,
      lastRunId: firstSeenRun,
      lastRunAt: at,
      bugs: [{
        fingerprint,
        title: '控制台错误：stable-error',
        severity: 'high',
        source: 'deterministic',
        type: 'console_error',
        description: '控制台错误：stable-error',
        status: 'open',
        occurrences: 2,
        missedRuns: 0,
        firstSeen: { runId: firstSeenRun, at },
        lastSeen: { runId: 'run-old', at },
        examples: [],
      }],
    }],
  }, null, 2), 'utf8');
}

test('E-305 自动关闭分支：无证据 Bug 证据链缺失字段、决策回归原因回退与项目不一致拒绝', async () => {
  await withTempDir(async (dir) => {
    const config = configFor(dir);
    const before = makeResult({
      runId: 'before',
      verdict: 'blocked',
      explore: { verdict: 'blocked', bugs: [makeBug()] },
    });
    const after = makeResult({ runId: 'after', createdAt: '2026-01-02T00:00:00.000Z' });
    const beforeDir = await prepareRun(dir, before, config);
    const afterDir = await prepareRun(dir, after, config);
    const report = await autoCloseBugs({
      config,
      before: { result: before, runDir: beforeDir },
      after: { result: after, runDir: afterDir },
      apply: false,
      bugId: 'BUG-001',
    });
    assert.equal(report.records[0]!.action, 'kept_open');
    assert.equal(report.records[0]!.evidenceChain.beforeTrace, '缺失');
    assert.equal(report.records[0]!.evidenceChain.beforeConsole, '缺失');
    assert.equal(report.records[0]!.evidenceChain.beforeNetwork, '缺失');
    assert.equal(report.records[0]!.evidenceChain.beforeRunLog, '缺失');
    assert.deepEqual(report.records[0]!.evidenceChain.replayScreenshots, []);
    assert.equal(report.records[0]!.historyOccurrences, 0);

    const stableBefore = makeResult({
      runId: 'before-regressed',
      verdict: 'blocked',
      explore: { verdict: 'blocked', bugs: [withEvidence(makeBug({ id: 'BUG-reg', fingerprint: 'fp-reg', artifact: 'bugs/BUG-reg.json' }))] },
    });
    const regressedAfter = makeResult({
      runId: 'after-regressed',
      createdAt: '2026-01-03T00:00:00.000Z',
      verdict: 'blocked',
      explore: {
        verdict: 'blocked',
        findings: [{ id: 'F-new', source: 'deterministic', type: 'console_error', severity: 'high', description: '新增发现' }],
      },
    });
    const regBeforeDir = await prepareRun(dir, stableBefore, config);
    const regAfterDir = await prepareRun(dir, regressedAfter, config);
    const regressed = await autoCloseBugs({
      config,
      before: { result: stableBefore, runDir: regBeforeDir },
      after: { result: regressedAfter, runDir: regAfterDir },
      apply: false,
    });
    assert.equal(regressed.records[0]!.verifyDecision, 'regressed');
    assert.ok(regressed.records[0]!.reason.includes('证据不足/存在回归/未修复'));

    await assert.rejects(
      autoCloseBugs({
        config,
        before: { result: { ...before, project: 'other' }, runDir: beforeDir },
        after: { result: after, runDir: afterDir },
        apply: false,
      }),
      /运行项目与配置项目不一致/,
    );
    await assert.rejects(
      autoCloseBugs({
        config,
        before: { result: before, runDir: beforeDir },
        after: { result: { ...after, project: 'other' }, runDir: afterDir },
        apply: false,
      }),
      /运行项目与配置项目不一致/,
    );
  });
});

test('E-305 自动关闭分支：未登记历史指纹升级人工、重复应用替换待复核记录且台账 updatedAt 缺失回退', async () => {
  await withTempDir(async (dir) => {
    const config = configFor(dir);
    const before = makeResult({
      runId: 'before',
      verdict: 'blocked',
      explore: { verdict: 'blocked', bugs: [withEvidence(makeBug())] },
    });
    const after = makeResult({ runId: 'after', createdAt: '2026-01-02T00:00:00.000Z' });
    const beforeDir = await prepareRun(dir, before, config);
    const afterDir = await prepareRun(dir, after, config);
    const ledgerFile = path.join(dir, '.eyeguard', 'bug-closures.json');
    await mkdir(path.dirname(ledgerFile), { recursive: true });
    await writeFile(ledgerFile, JSON.stringify({ schema: AUTO_CLOSURE_SCHEMA, records: [] }), 'utf8');
    const first = await autoCloseBugs({
      config,
      before: { result: before, runDir: beforeDir },
      after: { result: after, runDir: afterDir },
      apply: true,
    });
    assert.equal(first.records[0]!.action, 'escalated');
    assert.ok(first.records[0]!.reason.includes('未登记历史指纹'));
    assert.equal(first.records[0]!.historyOccurrences, 0);
    const second = await autoCloseBugs({
      config,
      before: { result: before, runDir: beforeDir },
      after: { result: after, runDir: afterDir },
      apply: true,
    });
    assert.equal(second.records[0]!.action, 'escalated');
    const ledger = JSON.parse(await readFile(ledgerFile, 'utf8')) as { updatedAt: string; records: unknown[] };
    assert.equal(typeof ledger.updatedAt, 'string');
    assert.equal(ledger.records.length, 1);
  });
});

test('E-305 自动关闭分支：已关闭台账缺少 closedAt、台账读取失败与旧记录已关闭短路', async () => {
  await withTempDir(async (dir) => {
    const config = configFor(dir);
    await seedHistory(config, 'fp-stable', 'run-old');
    const before = makeResult({
      runId: 'before',
      verdict: 'blocked',
      explore: { verdict: 'blocked', bugs: [withEvidence(makeBug({ fingerprint: 'fp-stable' }))] },
    });
    const after = makeResult({ runId: 'after', createdAt: '2026-01-02T00:00:00.000Z' });
    const beforeDir = await prepareRun(dir, before, config);
    const afterDir = await prepareRun(dir, after, config);
    const ledgerFile = path.join(dir, '.eyeguard', 'bug-closures.json');
    await mkdir(path.dirname(ledgerFile), { recursive: true });
    await writeFile(ledgerFile, JSON.stringify({
      schema: AUTO_CLOSURE_SCHEMA,
      updatedAt: '2026-01-01T00:00:00.000Z',
      records: [{
        fingerprint: 'fp-stable',
        bugId: 'BUG-001',
        status: 'closed',
        action: 'auto_closed',
        evidenceChain: { fixVerificationDecision: 'verified_fixed' },
      }],
    }), 'utf8');
    const report = await autoCloseBugs({
      config,
      before: { result: before, runDir: beforeDir },
      after: { result: after, runDir: afterDir },
      apply: true,
    });
    assert.equal(report.records[0]!.action, 'already_closed');
    assert.ok(report.records[0]!.reason.includes('-'));

    await rm(ledgerFile);
    await mkdir(ledgerFile);
    await assert.rejects(
      autoCloseBugs({
        config,
        before: { result: before, runDir: beforeDir },
        after: { result: after, runDir: afterDir },
        apply: true,
      }),
      /无法读取自动关闭台账/,
    );
  });
});
