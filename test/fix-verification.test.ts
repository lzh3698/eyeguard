import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, unlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Config, ExploreBug, ExploreResult, RunResult, SceneResult } from '../src/types.js';
import { verifyFix } from '../src/history/fix-verification.js';
import { writeEvidenceBundle } from '../src/evidence/verdict-evidence.js';

async function withTempDir(run: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'eyeguard-fix-verify-'));
  try {
    await run(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function configFor(dir: string, project = 'fix-project'): Config {
  return {
    project,
    type: 'web',
    configDir: dir,
    configPath: path.join(dir, 'eyguard.yaml'),
  } as unknown as Config;
}

function makeBug(overrides: Partial<ExploreBug> = {}): ExploreBug {
  return {
    id: 'BUG-001',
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
    replayResults: [
      { run: 1, phase: 'initial', result: 'reproduced', steps: 1, durationMs: 1 },
      { run: 2, phase: 'confirm', result: 'reproduced', steps: 1, durationMs: 1 },
      { run: 3, phase: 'confirm', result: 'reproduced', steps: 1, durationMs: 1 },
    ],
    artifact: 'bugs/BUG-001.json',
    createdAt: '2026-01-01T00:00:00.000Z',
    fingerprint: 'fp-stable',
    ...overrides,
  };
}

function makeResult(input: {
  runId: string;
  overrides?: Partial<RunResult>;
  explore?: Partial<ExploreResult>;
  scenes?: SceneResult[];
}): RunResult {
  const explore: ExploreResult = {
    enabled: true,
    adapter: 'web',
    status: 'explored',
    startedAt: '2026-01-01T00:00:00.000Z',
    finishedAt: '2026-01-01T00:00:01.000Z',
    durationMs: 1000,
    goal: '修复验证测试',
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
    project: 'fix-project',
    type: 'web',
    adapter: {} as any,
    createdAt: '2026-01-01T00:00:00.000Z',
    finishedAt: '2026-01-01T00:00:01.000Z',
    verdict: 'pass',
    verdictLabel: '通过',
    reasons: [],
    scenes: input.scenes ?? [],
    summary: {} as any,
    review: {} as any,
    vision: {} as any,
    coverage: { passed: true, requiredScenes: [], missingScenes: [], requiredCheckTypes: [], missingCheckTypes: [], requiredStates: [], missingStates: [], notes: [], coveredScenes: [], coveredCheckTypes: [] },
    risk: {} as any,
    cost: {} as any,
    explore,
    environment: {} as any,
    artifacts: {} as any,
    ...input.overrides,
  };
}

async function prepareRun(
  dir: string,
  result: RunResult,
  config: Config,
): Promise<void> {
  const runDir = path.join(dir, result.runId);
  await mkdir(runDir, { recursive: true });
  for (const bug of result.explore?.bugs ?? []) {
    if (!bug.evidence) continue;
    const bugDirRel = bug.artifact.replace(/\.json$/, '');
    await mkdir(path.join(runDir, bugDirRel, 'screenshots'), { recursive: true });
    await writeFile(path.join(runDir, bug.artifact), JSON.stringify({ schema_version: 'eyeguard.bug/2', id: bug.id }), 'utf8');
    await writeFile(path.join(runDir, bug.evidence.trace), JSON.stringify({
      schema_version: 'eyeguard.bug-trace/1',
      bug_id: bug.id,
      attempts: 3,
      attempts_log: [
        { run: 1, phase: 'initial', result: 'reproduced' },
        { run: 2, phase: 'confirm', result: 'reproduced' },
        { run: 3, phase: 'confirm', result: 'reproduced' },
      ],
    }), 'utf8');
    await writeFile(path.join(runDir, bug.evidence.console), JSON.stringify({ schema_version: 'eyeguard.bug-console/1', attempts: [] }), 'utf8');
    await writeFile(path.join(runDir, bug.evidence.network), JSON.stringify({ schema_version: 'eyeguard.bug-network/1', attempts: [] }), 'utf8');
    await writeFile(path.join(runDir, bug.evidence.runLog), 'verification=reproduced\n', 'utf8');
    for (const shot of bug.evidence.screenshots) {
      await mkdir(path.dirname(path.join(runDir, shot)), { recursive: true });
      await writeFile(path.join(runDir, shot), 'png', 'utf8');
    }
  }
  await writeFile(path.join(runDir, 'result.json'), JSON.stringify(result, null, 2), 'utf8');
  await writeEvidenceBundle({ runDir, result, config });
}

function withEvidence(bug: ExploreBug, runId: string): ExploreBug {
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

test('E-303 verifyFix 原复现步骤覆盖、问题消失且无回归时判定 verified_fixed', async () => {
  await withTempDir(async (dir) => {
    const config = configFor(dir);
    const bug = withEvidence(makeBug(), 'before');
    const before = makeResult({
      runId: 'before',
      overrides: { verdict: 'blocked' },
      explore: {
        verdict: 'blocked',
        bugs: [bug],
        findings: [{ id: 'F-1', source: 'deterministic', type: 'console_error', severity: 'high', description: '控制台错误：stable-error' }],
      },
    });
    const after = makeResult({
      runId: 'after',
      overrides: { createdAt: '2026-01-02T00:00:00.000Z', finishedAt: '2026-01-02T00:00:01.000Z' },
      explore: { steps: [{ index: 1, action: '点击 #stable' } as any] },
    });
    await prepareRun(dir, before, config);
    await prepareRun(dir, after, config);
    const report = await verifyFix({
      before: { result: before, runDir: path.join(dir, 'before') },
      after: { result: after, runDir: path.join(dir, 'after') },
    });
    assert.equal(report.schema, 'eyeguard.fix-verification/1');
    assert.equal(report.decision, 'verified_fixed');
    assert.equal(report.eligibleForAutoClose, true);
    assert.equal(report.summary.total, 1);
    assert.equal(report.summary.verifiedFixed, 1);
    assert.equal(report.bugs[0]!.stepsCovered, true);
    assert.deepEqual(report.bugs[0]!.stepCoverage, [
      { step: '点击 #stable', covered: true, matchedStepIndex: 0, matchedAction: '点击 #stable' },
    ]);
    assert.equal(report.bugs[0]!.stillPresent, false);
    assert.equal(report.bugs[0]!.eligibleForAutoClose, true);
    assert.equal(report.regression.passed, true);
    assert.equal(report.baseline.passed, true);
    assert.equal(report.verdictImpact, 'none');
    assert.match(report.boundary, /不自动关闭/);
  });
});

test('E-303 verifyFix 修复后未覆盖原步骤/运行不完整/证据缺失均不得判定修复', async () => {
  await withTempDir(async (dir) => {
    const config = configFor(dir);
    const bug = withEvidence(makeBug(), 'before');
    const before = makeResult({
      runId: 'before',
      overrides: { verdict: 'blocked' },
      explore: { verdict: 'blocked', bugs: [bug] },
    });
    const missingStep = makeResult({
      runId: 'after-missing-step',
      overrides: { createdAt: '2026-01-02T00:00:00.000Z', finishedAt: '2026-01-02T00:00:01.000Z' },
      explore: { steps: [{ index: 1, action: '点击 #other' } as any] },
    });
    const incomplete = makeResult({
      runId: 'after-incomplete',
      overrides: { createdAt: '2026-01-03T00:00:00.000Z', finishedAt: '2026-01-03T00:00:01.000Z' },
      explore: { status: 'budget_exhausted', reason: '达到 1 步上限', verdict: 'needs_review' },
    });
    await prepareRun(dir, before, config);
    await prepareRun(dir, missingStep, config);
    await prepareRun(dir, incomplete, config);
    const missingReport = await verifyFix({
      before: { result: before, runDir: path.join(dir, 'before') },
      after: { result: missingStep, runDir: path.join(dir, 'after-missing-step') },
    });
    assert.equal(missingReport.decision, 'insufficient_evidence');
    assert.equal(missingReport.eligibleForAutoClose, false);
    assert.equal(missingReport.bugs[0]!.decision, 'insufficient_evidence');
    assert.ok(missingReport.bugs[0]!.issues.some((item) => item.code === 'original_step_not_covered'));
    assert.equal(missingReport.verdictImpact, 'needs_review');

    const incompleteReport = await verifyFix({
      before: { result: before, runDir: path.join(dir, 'before') },
      after: { result: incomplete, runDir: path.join(dir, 'after-incomplete') },
    });
    assert.equal(incompleteReport.decision, 'insufficient_evidence');
    assert.ok(incompleteReport.bugs[0]!.issues.some((item) => item.code === 'after_incomplete'));
  });
});

test('E-303 verifyFix 修复前不稳定复现不满足证据条件；篡改修复后证据包也不得判定修复', async () => {
  await withTempDir(async (dir) => {
    const config = configFor(dir);
    const unstableBug = withEvidence(makeBug({ verification: 'unstable', stability: 'unstable', reproducible: false }), 'before');
    const before = makeResult({
      runId: 'before',
      overrides: { verdict: 'needs_review' },
      explore: { verdict: 'needs_review', bugs: [unstableBug] },
    });
    const after = makeResult({
      runId: 'after',
      overrides: { createdAt: '2026-01-02T00:00:00.000Z', finishedAt: '2026-01-02T00:00:01.000Z' },
    });
    await prepareRun(dir, before, config);
    await prepareRun(dir, after, config);
    const unstableReport = await verifyFix({
      before: { result: before, runDir: path.join(dir, 'before') },
      after: { result: after, runDir: path.join(dir, 'after') },
    });
    assert.equal(unstableReport.decision, 'insufficient_evidence');
    assert.ok(unstableReport.bugs[0]!.issues.some((item) => item.code === 'before_not_stable'));

    const stableBug = withEvidence(makeBug(), 'before-stable');
    const stableBefore = makeResult({
      runId: 'before-stable',
      overrides: { verdict: 'blocked' },
      explore: { verdict: 'blocked', bugs: [stableBug] },
    });
    const tamperedAfter = makeResult({
      runId: 'after-tampered',
      overrides: { createdAt: '2026-01-04T00:00:00.000Z', finishedAt: '2026-01-04T00:00:01.000Z' },
    });
    await prepareRun(dir, stableBefore, config);
    await prepareRun(dir, tamperedAfter, config);
    const tamperedDir = path.join(dir, 'after-tampered');
    await unlink(path.join(tamperedDir, 'evidence.json'));
    const tamperedReport = await verifyFix({
      before: { result: stableBefore, runDir: path.join(dir, 'before-stable') },
      after: { result: tamperedAfter, runDir: tamperedDir },
    });
    assert.equal(tamperedReport.decision, 'insufficient_evidence');
    assert.ok(tamperedReport.bugs[0]!.issues.some((item) => item.code === 'after_evidence_invalid'));
    const traceTamperDir = path.join(dir, 'after-trace-tamper');
    const traceTamper = makeResult({
      runId: 'after-trace-tamper',
      overrides: { createdAt: '2026-01-05T00:00:00.000Z', finishedAt: '2026-01-05T00:00:01.000Z' },
    });
    await prepareRun(dir, traceTamper, config);
    await unlink(path.join(traceTamperDir, 'evidence.json'));
    const tamperedTrace = await verifyFix({
      before: { result: stableBefore, runDir: path.join(dir, 'before-stable') },
      after: { result: traceTamper, runDir: traceTamperDir },
    });
    assert.equal(tamperedTrace.decision, 'insufficient_evidence');
  });
});

test('E-303 verifyFix 同指纹仍出现判定 not_fixed，不冒充已修复', async () => {
  await withTempDir(async (dir) => {
    const config = configFor(dir);
    const beforeBug = withEvidence(makeBug(), 'before');
    const afterBug = withEvidence(makeBug({ id: 'BUG-001' }), 'after');
    const before = makeResult({
      runId: 'before',
      overrides: { verdict: 'blocked' },
      explore: { verdict: 'blocked', bugs: [beforeBug] },
    });
    const after = makeResult({
      runId: 'after',
      overrides: { createdAt: '2026-01-02T00:00:00.000Z', finishedAt: '2026-01-02T00:00:01.000Z', verdict: 'blocked' },
      explore: { verdict: 'blocked', bugs: [afterBug] },
    });
    await prepareRun(dir, before, config);
    await prepareRun(dir, after, config);
    const report = await verifyFix({
      before: { result: before, runDir: path.join(dir, 'before') },
      after: { result: after, runDir: path.join(dir, 'after') },
    });
    assert.equal(report.decision, 'not_fixed');
    assert.equal(report.bugs[0]!.stillPresent, true);
    assert.equal(report.bugs[0]!.afterBugId, 'BUG-001');
    assert.ok(report.bugs[0]!.issues.some((item) => item.code === 'bug_still_present'));
    assert.equal(report.eligibleForAutoClose, false);
  });
});

test('E-303 verifyFix 新增 Bug/发现/场景失败或基线变化判定 regressed 且列明证据', async () => {
  await withTempDir(async (dir) => {
    const config = configFor(dir);
    const beforeBug = withEvidence(makeBug(), 'before');
    const newBug = withEvidence(makeBug({
      id: 'BUG-002',
      artifact: 'bugs/BUG-002.json',
      fingerprint: 'fp-new',
      type: 'network_failure',
      description: '网络失败：500 /api/new',
      title: '网络失败：500 /api/new',
    }), 'after');
    const before = makeResult({
      runId: 'before',
      overrides: { verdict: 'blocked' },
      explore: {
        verdict: 'blocked',
        bugs: [beforeBug],
        findings: [{ id: 'F-1', source: 'deterministic', type: 'console_error', severity: 'high', description: '控制台错误：stable-error' }],
      },
    });
    const afterScene = {
      name: 'home',
      verdict: 'blocked',
      reasons: ['基线不一致'],
      startedAt: '2026-01-02T00:00:00.000Z',
      durationMs: 1,
      actions: [],
      checks: [{ id: 'new-check', source: 'deterministic', type: 'deterministic', kind: 'check', description: '新失败', status: 'fail' }],
      capture: { consoleErrors: [], pageErrors: [], networkFailures: [], warnings: [] },
      diff: { status: 'compared', threshold: 0.1, ratio: 0.5, diffPixels: 50 },
      baseline: { status: 'mismatch', message: '基线篡改' },
      screenshots: [],
    } as unknown as SceneResult;
    const after = makeResult({
      runId: 'after',
      overrides: { createdAt: '2026-01-02T00:00:00.000Z', finishedAt: '2026-01-02T00:00:01.000Z', verdict: 'blocked' },
      explore: {
        verdict: 'blocked',
        bugs: [newBug],
        findings: [
          { id: 'F-1', source: 'deterministic', type: 'console_error', severity: 'high', description: '控制台错误：stable-error' },
          { id: 'F-2', source: 'deterministic', type: 'network_failure', severity: 'high', description: '网络失败：500 /api/new' },
        ],
      },
      scenes: [afterScene],
    });
    await prepareRun(dir, before, config);
    await prepareRun(dir, after, config);
    const report = await verifyFix({
      before: { result: before, runDir: path.join(dir, 'before') },
      after: { result: after, runDir: path.join(dir, 'after') },
    });
    assert.equal(report.decision, 'regressed');
    assert.equal(report.summary.regressed, 1);
    assert.equal(report.bugs[0]!.decision, 'regressed');
    assert.equal(report.bugs[0]!.eligibleForAutoClose, false);
    assert.equal(report.regression.passed, false);
    assert.ok(report.regression.newBugs.some((item) => item.includes('fp-new')));
    assert.ok(report.regression.newFindings.some((item) => item.includes('network_failure')));
    assert.ok(report.regression.newSceneFailures.includes('home/new-check:fail'));
    assert.equal(report.baseline.passed, false);
    assert.ok(report.baseline.changes.some((item) => item.code === 'baseline_mismatch' && item.blocking));
    assert.ok(report.baseline.changes.some((item) => item.code === 'baseline_diff_exceeded' && item.blocking));
    assert.equal(report.verdictImpact, 'needs_review');
  });
});

test('E-303 verifyFix 非法输入失败闭合（项目/类型不一致、同一运行、无 Bug、时间倒置、未知 Bug）', async () => {
  await withTempDir(async (dir) => {
    const config = configFor(dir);
    const bug = withEvidence(makeBug(), 'before');
    const before = makeResult({
      runId: 'before',
      overrides: { verdict: 'blocked' },
      explore: { verdict: 'blocked', bugs: [bug] },
    });
    const after = makeResult({
      runId: 'other',
      overrides: { createdAt: '2026-01-02T00:00:00.000Z', finishedAt: '2026-01-02T00:00:01.000Z' },
    });
    await prepareRun(dir, before, config);
    await prepareRun(dir, after, config);
    const beforeInput = { result: before, runDir: path.join(dir, 'before') };
    const afterInput = { result: after, runDir: path.join(dir, 'other') };
    await assert.rejects(
      verifyFix({ before: beforeInput, after: { result: { ...after, project: 'other-project' }, runDir: afterInput.runDir } }),
      /项目\/类型不一致/,
    );
    await assert.rejects(
      verifyFix({ before: beforeInput, after: beforeInput }),
      /不能是同一个运行目录/,
    );
    await assert.rejects(
      verifyFix({ before: afterInput, after: afterInput }),
      /不能是同一个运行目录/,
    );
    const noBugs = makeResult({ runId: 'nobugs', overrides: { createdAt: '2026-01-01T00:00:00.000Z', finishedAt: '2026-01-01T00:00:01.000Z' } });
    await prepareRun(dir, noBugs, config);
    await assert.rejects(
      verifyFix({ before: { result: noBugs, runDir: path.join(dir, 'nobugs') }, after: afterInput }),
      /没有可验证的 Bug 单/,
    );
    const olderAfter = makeResult({ runId: 'older', overrides: { createdAt: '2025-12-31T00:00:00.000Z', finishedAt: '2025-12-31T00:00:01.000Z' } });
    await prepareRun(dir, olderAfter, config);
    await assert.rejects(
      verifyFix({ before: beforeInput, after: { result: olderAfter, runDir: path.join(dir, 'older') } }),
      /早于修复前运行/,
    );
    await assert.rejects(
      verifyFix({ before: beforeInput, after: afterInput, bugId: 'BUG-999' }),
      /找不到指定 Bug/,
    );
  });
});
