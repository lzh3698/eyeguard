import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, unlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Config, ExploreBug, ExploreResult, RunResult, SceneResult } from '../src/types.js';
import { verifyFix } from '../src/history/fix-verification.js';
import { writeEvidenceBundle } from '../src/evidence/verdict-evidence.js';

async function withTempDir(run: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'eyeguard-fix-branches-'));
  try {
    await run(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function configFor(dir: string, project = 'fix-branch-project'): Config {
  return { project, type: 'web', configDir: dir, configPath: path.join(dir, 'eyguard.yaml') } as unknown as Config;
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
    artifact: `bugs/${overrides.id ?? 'BUG-001'}.json`,
    createdAt: '2026-01-01T00:00:00.000Z',
    fingerprint: 'fp-stable',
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
  coveragePassed?: boolean;
  missingScenes?: string[];
  explore?: Partial<ExploreResult> | undefined;
  scenes?: SceneResult[];
  hasExplore?: boolean;
}): RunResult {
  const explore: ExploreResult = {
    enabled: true,
    adapter: 'web',
    status: 'explored',
    startedAt: '2026-01-01T00:00:00.000Z',
    finishedAt: '2026-01-01T00:00:01.000Z',
    durationMs: 1000,
    goal: '修复验证分支测试',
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
    coverage: { passed: true, requiredScenes: [], missingScenes: [], missingCheckTypes: [], requiredCheckTypes: [], requiredStates: [], missingStates: [], notes: [], coveredScenes: [], coveredCheckTypes: [] },
    verdict: 'pass',
    reasons: [],
    ...(input.explore ?? {}),
  };
  return {
    schemaVersion: 'eyeguard.p2-adapters/11',
    runId: input.runId,
    project: 'fix-branch-project',
    type: 'web',
    adapter: {} as any,
    createdAt: input.createdAt ?? '2026-01-01T00:00:00.000Z',
    finishedAt: input.createdAt ?? '2026-01-01T00:00:01.000Z',
    verdict: input.verdict ?? 'pass',
    verdictLabel: '通过',
    reasons: [],
    scenes: input.scenes ?? [],
    summary: {} as any,
    review: {} as any,
    vision: {} as any,
    coverage: {
      passed: input.coveragePassed ?? true,
      requiredScenes: [],
      missingScenes: input.missingScenes ?? [],
      missingCheckTypes: [],
      requiredCheckTypes: [],
      requiredStates: [],
      missingStates: ['state-x'],
      notes: [],
      coveredScenes: [],
      coveredCheckTypes: [],
    },
    risk: {} as any,
    cost: {} as any,
    explore: input.hasExplore === false ? undefined : explore,
    environment: {} as any,
    artifacts: {} as any,
  } as RunResult;
}

async function prepareRun(dir: string, result: RunResult, config: Config): Promise<string> {
  const runDir = path.join(dir, result.runId);
  await mkdir(runDir, { recursive: true });
  for (const bug of result.explore?.bugs ?? []) {
    if (!bug.evidence) continue;
    const bugDirRel = bug.artifact.replace(/\.json$/, '');
    await mkdir(path.join(runDir, bugDirRel, 'screenshots'), { recursive: true });
    await writeFile(path.join(runDir, bug.artifact), JSON.stringify({ schema_version: 'eyeguard.bug/2', id: bug.id }), 'utf8');
    const tracePath = path.join(runDir, bug.evidence.trace);
    if (path.resolve(tracePath).startsWith(path.resolve(runDir))) {
      await mkdir(path.dirname(tracePath), { recursive: true });
      await writeFile(tracePath, JSON.stringify({
        schema_version: 'eyeguard.bug-trace/1',
        attempts: 3,
        attempts_log: [{ run: 1, phase: 'initial', result: 'reproduced' }],
      }), 'utf8');
    }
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
  return runDir;
}

test('E-303 修复验证分支：证据缺失/越界/损坏/trace 无效与步骤缺失逐项闭合', async () => {
  await withTempDir(async (dir) => {
    const config = configFor(dir);
    const noEvidence = makeBug({ id: 'BUG-no-evidence' });
    const escaped = withEvidence(makeBug({ id: 'BUG-escape', fingerprint: 'fp-escape' }));
    escaped.evidence = { ...escaped.evidence!, trace: '../outside-trace.json', screenshots: [] };
    const missingFile = withEvidence(makeBug({ id: 'BUG-missing', fingerprint: 'fp-missing' }));
    missingFile.evidence = { ...missingFile.evidence!, console: 'bugs/BUG-missing/console-missing.json' };
    const badJson = withEvidence(makeBug({ id: 'BUG-bad-json', fingerprint: 'fp-json', artifact: 'bugs/BUG-bad-json.json' }));
    const wrongSchema = withEvidence(makeBug({ id: 'BUG-wrong-schema', fingerprint: 'fp-schema', artifact: 'bugs/BUG-wrong-schema.json' }));
    const noSteps = withEvidence(makeBug({
      id: 'BUG-no-steps',
      fingerprint: 'fp-steps',
      artifact: 'bugs/BUG-no-steps.json',
      stability: undefined,
      minimizedSteps: [],
      originalSteps: ['   '],
    }));
    const before = makeResult({
      runId: 'before',
      verdict: 'blocked',
      explore: { verdict: 'blocked', bugs: [noEvidence, escaped, missingFile, badJson, wrongSchema, noSteps] },
    });
    const after = makeResult({
      runId: 'after',
      createdAt: '2026-01-02T00:00:00.000Z',
      explore: { steps: [] },
    });
    const beforeDir = await prepareRun(dir, before, config);
    await prepareRun(dir, after, config);
    await unlink(path.join(beforeDir, 'bugs/BUG-missing/console-missing.json'));
    await writeFile(path.join(beforeDir, 'bugs/BUG-bad-json/trace.json'), 'not-json', 'utf8');
    await writeFile(path.join(beforeDir, 'bugs/BUG-wrong-schema/trace.json'), JSON.stringify({ schema_version: 'wrong' }), 'utf8');
    const report = await verifyFix({
      before: { result: before, runDir: beforeDir },
      after: { result: after, runDir: path.join(dir, 'after') },
    });
    assert.equal(report.decision, 'insufficient_evidence');
    const issuesOf = (id: string) => report.bugs.find((item) => item.bugId === id)!.issues.map((item) => item.code);
    assert.ok(issuesOf('BUG-no-evidence').includes('before_evidence_missing'));
    assert.ok(issuesOf('BUG-escape').includes('before_evidence_missing'));
    assert.ok(issuesOf('BUG-missing').includes('before_evidence_missing'));
    assert.ok(issuesOf('BUG-bad-json').includes('before_evidence_invalid'));
    assert.ok(issuesOf('BUG-wrong-schema').includes('before_evidence_invalid'));
    assert.ok(issuesOf('BUG-no-steps').includes('before_missing_steps'));
    assert.ok(report.bugs.filter((item) => item.bugId !== 'BUG-no-steps').every((item) => item.issues.some((issue) => issue.code === 'after_steps_missing')));
    assert.equal(report.bugs.find((item) => item.bugId === 'BUG-no-steps')!.beforeStability, undefined);
  });
});

test('E-303 修复验证分支：回归基线候选/漂移/尺寸错误/轻微差异与状态覆盖下降', async () => {
  await withTempDir(async (dir) => {
    const config = configFor(dir);
    const bug = withEvidence(makeBug());
    const before = makeResult({
      runId: 'before',
      verdict: 'pass',
      explore: {
        bugs: [bug],
        findings: undefined as any,
        stateCoverage: { statesReached: 3 } as any,
      },
      scenes: [{
        name: 'home',
        checks: undefined as any,
        baseline: { status: 'approved' },
      } as unknown as SceneResult],
    });
    const afterScene = (name: string, extra: Record<string, unknown>): SceneResult => ({
      name,
      verdict: 'blocked',
      reasons: [],
      startedAt: '2026-01-02T00:00:00.000Z',
      durationMs: 1,
      actions: [],
      checks: undefined as any,
      capture: { consoleErrors: [], pageErrors: [], networkFailures: [], warnings: [] },
      screenshots: [],
      ...extra,
    } as unknown as SceneResult);
    const after = makeResult({
      runId: 'after',
      createdAt: '2026-01-02T00:00:00.000Z',
      verdict: 'blocked',
      coveragePassed: true,
      missingScenes: [],
      explore: {
        verdict: 'blocked',
        steps: [{ index: 1, action: '点击 #stable' } as any],
        findings: [{ id: 'F-new', source: 'deterministic', type: 'console_error', severity: 'high', description: '新发现' }],
        bugs: [withEvidence(makeBug({ id: 'BUG-new', fingerprint: 'fp-new', artifact: 'bugs/BUG-new.json' }))],
        stateCoverage: { statesReached: 1 } as any,
      },
      scenes: [
        afterScene('home', {
          baseline: { status: 'missing' },
          diff: { status: 'error' },
          checks: [{ id: 'c-new', source: 'deterministic', type: 'deterministic', kind: 'check', description: 'x', status: 'fail' }],
        }),
        afterScene('candidate', {
          baseline: { status: 'candidate' },
          diff: { status: 'size_mismatch' },
        }),
        afterScene('drift', {
          baseline: { status: 'approved', drift: { status: 'alert', consecutive: 3 } },
          diff: { status: 'compared', threshold: 0.1, ratio: 0.02, diffPixels: 0 },
        }),
        afterScene('minor-pixels', {
          baseline: { status: 'approved' },
          diff: { status: 'compared', threshold: 0.1, ratio: 0, diffPixels: 2 },
        }),
        afterScene('nochange', {
          baseline: { status: 'approved' },
          diff: { status: 'compared', threshold: 0.1, ratio: 0, diffPixels: 0 },
        }),
        afterScene('ratio-undefined', {
          baseline: { status: 'approved' },
          diff: { status: 'compared', threshold: 0.1, diffPixels: 0 },
        }),
        afterScene('no-baseline', {}),
      ],
    });
    const beforeDir = await prepareRun(dir, before, config);
    const afterDir = await prepareRun(dir, after, config);
    const report = await verifyFix({
      before: { result: before, runDir: beforeDir },
      after: { result: after, runDir: afterDir },
    });
    assert.equal(report.decision, 'regressed');
    assert.equal(report.bugs[0]!.decision, 'regressed');
    assert.equal(report.regression.verdictWorse, true);
    assert.equal(report.regression.coverageRegressed, false);
    assert.equal(report.regression.stateCoverageRegressed, true);
    assert.ok(report.regression.newBugs.some((item) => item.includes('fp-new')));
    assert.ok(report.regression.newFindings.some((item) => item.includes('新发现')));
    assert.ok(report.regression.newSceneFailures.includes('home/c-new:fail'));
    assert.ok(report.regression.issues.some((item) => item.includes('整体结论恶化')));
    assert.ok(report.regression.issues.some((item) => item.includes('可达状态覆盖下降')));
    const codes = report.baseline.changes.map((item) => item.code);
    assert.ok(codes.includes('baseline_status_changed'));
    assert.ok(codes.includes('baseline_diff_error'));
    assert.ok(codes.includes('baseline_diff_size_mismatch'));
    assert.ok(codes.includes('baseline_unapproved'));
    assert.ok(codes.includes('baseline_drift_alert'));
    assert.ok(codes.includes('baseline_minor_diff'));
    assert.equal(report.baseline.passed, false);
  });
});

test('E-303 修复验证分支：修复后未执行探索/覆盖率缺失/无原因与旧 Bug 指纹未写入', async () => {
  await withTempDir(async (dir) => {
    const config = configFor(dir);
    const bug = withEvidence(makeBug());
    const before = makeResult({
      runId: 'before',
      verdict: 'blocked',
      explore: { verdict: 'blocked', bugs: [bug] },
    });
    const afterNoExplore = makeResult({
      runId: 'after-no-explore',
      createdAt: '2026-01-02T00:00:00.000Z',
      coveragePassed: false,
      missingScenes: [],
      hasExplore: false,
    });
    const afterIncomplete = makeResult({
      runId: 'after-incomplete',
      createdAt: '2026-01-03T00:00:00.000Z',
      explore: { status: 'budget_exhausted', verdict: 'needs_review', steps: undefined as any, bugs: undefined as any },
    });
    const beforeDir = await prepareRun(dir, before, config);
    await prepareRun(dir, afterNoExplore, config);
    await prepareRun(dir, afterIncomplete, config);
    const noExploreReport = await verifyFix({
      before: { result: before, runDir: beforeDir },
      after: { result: afterNoExplore, runDir: path.join(dir, 'after-no-explore') },
    });
    const noExploreIssues = noExploreReport.bugs[0]!.issues;
    assert.ok(noExploreIssues.some((item) => item.code === 'after_incomplete' && item.detail.includes('未执行')));
    assert.ok(noExploreIssues.some((item) => item.code === 'after_coverage_incomplete' && item.detail.includes('无')));
    assert.equal(noExploreReport.regression.coverageRegressed, true);
    assert.ok(noExploreReport.regression.issues.some((item) => item.includes('覆盖率门禁')));
    const incompleteReport = await verifyFix({
      before: { result: before, runDir: beforeDir },
      after: { result: afterIncomplete, runDir: path.join(dir, 'after-incomplete') },
    });
    const incompleteIssues = incompleteReport.bugs[0]!.issues;
    assert.ok(incompleteIssues.some((item) => item.code === 'after_incomplete' && !item.detail.includes('：')));
    assert.ok(incompleteIssues.some((item) => item.code === 'after_steps_missing'));
  });
});
