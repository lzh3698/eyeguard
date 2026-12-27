import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { RunResult } from '../src/types.js';
import { analyzeRootCause } from '../src/history/root-cause.js';
import { parseBenchmarkManifest } from '../src/benchmark/manifest.js';
import { evaluateBenchmark } from '../src/benchmark/engine.js';

async function withTempDir(run: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'eyeguard-root-cause-'));
  try {
    await run(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function makeRun(overrides: Record<string, unknown> = {}): RunResult {
  return {
    schemaVersion: 'eyeguard.p2-adapters/11',
    runId: 'run-1',
    project: 'root-project',
    type: 'web',
    adapter: {} as any,
    createdAt: '2026-01-01T00:00:00.000Z',
    finishedAt: '2026-01-01T00:00:01.000Z',
    verdict: 'blocked',
    verdictLabel: '阻断',
    reasons: [],
    scenes: [],
    summary: {} as any,
    review: {} as any,
    vision: {} as any,
    coverage: { passed: true, requiredScenes: [], missingScenes: [], requiredCheckTypes: [], missingCheckTypes: [], requiredStates: [], missingStates: [], notes: [], coveredScenes: [], coveredCheckTypes: [] },
    risk: {} as any,
    cost: {} as any,
    environment: {} as any,
    artifacts: {} as any,
    ...overrides,
  } as unknown as RunResult;
}

function exploreData(overrides: Record<string, unknown> = {}): RunResult['explore'] {
  return {
    enabled: true,
    adapter: 'web',
    status: 'explored',
    startedAt: '2026-01-01T00:00:00.000Z',
    finishedAt: '2026-01-01T00:00:01.000Z',
    durationMs: 1,
    goal: '根因测试',
    budget: { maxSteps: 5, maxMinutes: 5, maxTokens: 1000 },
    usage: { steps: 1, minutes: 0, tokens: 0 },
    states: [],
    edges: [],
    steps: [{ index: 1, action: '点击 #checkout', ok: true } as any],
    findings: [],
    bugs: [],
    plannerCalls: 0,
    plannerErrors: 0,
    plannerTokens: 0,
    coverage: { passed: true, requiredScenes: [], missingScenes: [], requiredCheckTypes: [], missingCheckTypes: [], requiredStates: [], missingStates: [], notes: [], coveredScenes: [], coveredCheckTypes: [] },
    verdict: 'blocked',
    reasons: [],
    ...overrides,
  } as unknown as RunResult['explore'];
}

test('E-304 analyzeRootCause 汇总接口/组件/配置候选与证据强度并拒绝无依据候选', async () => {
  await withTempDir(async (dir) => {
    await mkdir(path.join(dir, 'src'), { recursive: true });
    await mkdir(path.join(dir, 'config'), { recursive: true });
    await writeFile(path.join(dir, 'src', 'cart.ts'), "export const endpoint = '/api/cart';\nexport function checkout() { return 'checkout-error'; }\n", 'utf8');
    await writeFile(path.join(dir, 'src', 'unrelated.ts'), 'export const unrelatedThing = 42;\n', 'utf8');
    await writeFile(path.join(dir, 'config', 'eyguard.yaml'), 'base_url: http://example.test\n', 'utf8');
    const result = makeRun({
      explore: exploreData({
        findings: [
          { id: 'F-1', source: 'deterministic', type: 'network_failure', severity: 'high', description: '网络失败：500 http://example.test/api/cart', stateId: 'S1' },
          { id: 'F-2', source: 'deterministic', type: 'console_error', severity: 'high', description: '控制台错误：checkout-error', stateId: 'S1' },
        ],
        bugs: [
          {
            id: 'BUG-001', title: '网络失败：500 /api/cart', severity: 'high', source: 'deterministic',
            type: 'network_failure', description: '网络失败：500 http://example.test/api/cart', stateLabel: '购物车',
            originalSteps: ['点击 #checkout'], minimizedSteps: ['点击 #checkout'], reproducible: true,
            verification: 'reproduced', stability: 'stable', attempts: 3, artifact: 'bugs/BUG-001.json',
            createdAt: '2026-01-01T00:00:00.000Z', fingerprint: 'fp-cart',
            historyStatus: 'recurring', historyFirstSeenRun: 'run-0', historyOccurrences: 2,
          },
        ],
        steps: [
          { index: 1, action: '点击 #checkout', ok: true } as any,
          { index: 2, action: '点击 #pay', ok: false, error: '元素不可点击', stateId: 'S1' } as any,
        ],
      }),
      scenes: [{
        name: 'checkout',
        verdict: 'blocked',
        reasons: [],
        startedAt: '2026-01-01T00:00:00.000Z',
        durationMs: 1,
        actions: [],
        checks: [{ id: 'c1', source: 'deterministic', type: 'deterministic', kind: 'check', description: '购物车接口失败 /api/cart', status: 'fail', detail: 'status 500' }],
        capture: {
          consoleErrors: [{ text: 'checkout-error', location: 'http://example.test/cart.js:1' }],
          pageErrors: [{ text: 'TypeError: checkout failed' }],
          networkFailures: [{ url: 'http://example.test/api/cart', kind: 'http_error', status: 500, resourceType: 'fetch' }],
          warnings: [],
        },
        diff: { status: 'compared', threshold: 0.1, ratio: 0.3, diffPixels: 30 },
        baseline: { status: 'approved', drift: { status: 'alert', consecutive: 3, alertRuns: 3, threshold: 0.1, ratios: [0.2, 0.25, 0.3] } },
        screenshots: [],
      }],
      causal: {
        status: 'ran',
        evidence: [{ id: 'ev1', system: 'web', kind: 'network', summary: 'api 500 on /api/cart', bad: true }],
        seams: [],
        hypotheses: [
          { id: 'H-1', title: '购物车接口错误', seam: 'web-api', status: 'supported', badEvidence: 1, confidence: 'high', severity: 'high', systems: ['web'], evidence: ['ev1'], cause: '接口 /api/cart 返回 500 导致按钮失败', prediction: '修复接口后恢复' },
          { id: 'H-2', title: '编造假设', seam: 'web-api', status: 'supported', badEvidence: 1, confidence: 'high', severity: 'high', systems: ['web'], evidence: ['missing-id'], cause: '引用不存在的证据' },
          { id: 'H-3', title: '无证据假设', seam: 'web', status: 'supported', badEvidence: 0, confidence: 'low', severity: 'low', systems: ['web'], evidence: [], cause: '没有引用任何证据' },
        ],
        rejected: [],
        calls: 1,
        errors: 0,
        totalTokens: 1,
      } as any,
    });
    const report = await analyzeRootCause({
      result,
      configDir: dir,
      changedFiles: ['src/cart.ts', 'src/unrelated.ts', 'config/eyguard.yaml'],
    });
    assert.equal(report.schema, 'eyeguard.root-cause/1');
    assert.equal(report.status, 'located');
    assert.equal(report.verdictImpact, 'none');
    assert.equal(report.summary.changedFiles, 3);
    assert.ok(report.summary.high >= 2);
    const interfaceCandidate = report.candidates.find((item) => item.kind === 'interface' && item.target === '/api/cart');
    assert.ok(interfaceCandidate);
    assert.equal(interfaceCandidate!.evidenceStrength, 'high');
    assert.equal(interfaceCandidate!.conclusionAllowed, true);
    assert.ok(interfaceCandidate!.evidence.some((item) => item.type === 'network'));
    assert.ok(interfaceCandidate!.evidence.some((item) => item.type === 'finding'));
    assert.ok(interfaceCandidate!.evidence.some((item) => item.type === 'bug'));
    const causalCandidate = report.candidates.find((item) => item.target === 'seam:web-api');
    assert.ok(causalCandidate);
    assert.equal(causalCandidate!.evidenceStrength, 'high');
    assert.ok(causalCandidate!.evidence.some((item) => item.type === 'causal'));
    const changedCandidate = report.candidates.find((item) => item.target === 'src/cart.ts');
    assert.ok(changedCandidate);
    assert.equal(changedCandidate!.kind, 'interface');
    assert.ok(changedCandidate!.evidence.some((item) => item.type === 'changed' && item.ref === 'changed:src/cart.ts'));
    assert.ok(changedCandidate!.evidenceStrength === 'high');
    const configCandidate = report.candidates.find((item) => item.kind === 'config' && item.target === 'config/eyguard.yaml');
    assert.ok(configCandidate);
    const baselineCandidate = report.candidates.find((item) => item.kind === 'config' && item.target === 'baseline:checkout');
    assert.ok(baselineCandidate);
    assert.ok(report.rejected.some((item) => item.kind === 'causal_hypothesis' && item.target === 'H-2' && item.reason.includes('不存在')));
    assert.ok(report.rejected.some((item) => item.kind === 'causal_hypothesis' && item.target === 'H-3' && item.reason.includes('未引用')));
    assert.ok(report.rejected.some((item) => item.kind === 'change' && item.target === 'src/unrelated.ts' && item.reason.includes('拒绝')));
    assert.ok(report.candidates.every((item) => item.evidence.length > 0));
    assert.ok(report.candidates.every((item) => item.conclusionAllowed === (item.evidenceStrength === 'high')));
    assert.equal(report.primaryCandidateId, report.candidates[0]!.id);
    assert.match(report.boundary, /规则拒绝/);
  });
});

test('E-304 analyzeRootCause 结合 before 运行生成新增/复发历史对比证据', async () => {
  const bug = {
    id: 'BUG-001', title: '控制台错误：checkout-error', severity: 'high', source: 'deterministic',
    type: 'console_error', description: '控制台错误：checkout-error', stateLabel: '购物车',
    originalSteps: ['点击 #checkout'], minimizedSteps: ['点击 #checkout'], reproducible: true,
    verification: 'reproduced', stability: 'stable', attempts: 3, artifact: 'bugs/BUG-001.json',
    createdAt: '2026-01-01T00:00:00.000Z', fingerprint: 'fp-console',
  };
  const before = makeRun({
    runId: 'run-before',
    explore: exploreData({ bugs: [bug], findings: [{ id: 'F-1', source: 'deterministic', type: 'console_error', severity: 'high', description: '控制台错误：checkout-error', stateId: 'S1' }] }),
  });
  const after = makeRun({
    runId: 'run-after',
    explore: exploreData({
      bugs: [bug],
      findings: [
        { id: 'F-1', source: 'deterministic', type: 'console_error', severity: 'high', description: '控制台错误：checkout-error', stateId: 'S1' },
        { id: 'F-2', source: 'deterministic', type: 'network_failure', severity: 'high', description: '网络失败：500 /api/new', stateId: 'S1' },
      ],
    }),
  });
  const report = await analyzeRootCause({ result: after, before });
  const consoleCandidate = report.candidates.find((item) => item.target.includes('console_error'));
  assert.ok(consoleCandidate?.evidence.some((item) => item.ref === 'diff.before:run-before:bug:BUG-001'));
  assert.ok(consoleCandidate?.reason.includes('已出现'));
  const newInterface = report.candidates.find((item) => item.target === '/api/new');
  assert.ok(newInterface?.evidence.some((item) => item.ref === 'diff.before:run-before:finding:F-2'));
  assert.ok(newInterface?.reason.includes('新增'));
});

test('E-304 analyzeRootCause 无证据或无直接关联时失败闭合不编造结论', async () => {
  await withTempDir(async (dir) => {
    await mkdir(path.join(dir, 'src'), { recursive: true });
    await writeFile(path.join(dir, 'src', 'lonely.ts'), 'export const lonelyThing = 1;\n', 'utf8');
    const empty = makeRun({ explore: exploreData({ findings: [], bugs: [], steps: [] }) });
    const emptyReport = await analyzeRootCause({ result: empty, configDir: dir, changedFiles: ['src/lonely.ts'] });
    assert.equal(emptyReport.status, 'no_evidence');
    assert.equal(emptyReport.summary.candidates, 0);
    assert.equal(emptyReport.summary.rejected, 1);
    assert.equal(emptyReport.primaryCandidateId, undefined);
    assert.equal(emptyReport.verdictImpact, 'none');

    const oneFinding = makeRun({
      explore: exploreData({ findings: [{ id: 'F-1', source: 'autonomous', type: 'visual_issue', severity: 'low', description: '按钮偏移', stateId: 'S1' }] }),
    });
    const leadReport = await analyzeRootCause({ result: oneFinding, configDir: dir });
    assert.equal(leadReport.status, 'candidates_only');
    assert.equal(leadReport.candidates.length, 1);
    assert.equal(leadReport.candidates[0]!.evidenceStrength, 'medium');
    assert.equal(leadReport.candidates[0]!.conclusionAllowed, false);
  });
});

test('E-304 根因定位准确率进入缺陷基准统计', () => {
  const domains = ['web', 'api', 'cli', 'desktop', 'game2d', 'game3d', 'library', 'perf', 'embedded', 'security', 'business'];
  const manifest = parseBenchmarkManifest({
    schema: 'eyeguard.benchmark-manifest/1',
    name: 'root-cause-bench',
    cases: domains.map((domain) => ({
      id: domain,
      domain,
      environment: 'local-fixture',
      source: `examples/${domain}/eyeguard.yaml`,
      variants: domain === 'web'
        ? [
          { id: 'clean', kind: 'control', expected_verdict: 'pass' },
          {
            id: 'cart-500',
            kind: 'defect',
            defect_category: 'api',
            expected_verdict: 'blocked',
            expected_scene: 'home',
            expected_check: 'c1',
            expected_root_cause: '/api/cart',
          },
        ]
        : [{ id: 'clean', kind: 'control', expected_verdict: 'pass' }],
    })),
  });
  assert.equal(manifest.cases[0]!.variants[1]!.expectedRootCause, '/api/cart');
  const defectIndex = (report: ReturnType<typeof evaluateBenchmark>): number => report.variants.findIndex((item) => item.variantId === 'cart-500');
  const baseObservation = {
    caseId: 'web',
    variantId: 'cart-500',
    status: 'executed' as const,
    verdict: 'blocked' as const,
    scenes: [{ name: 'home', checks: [{ id: 'c1', description: '接口失败', status: 'fail' }] }],
    evidence: { resultJson: true, reportMarkdown: true, reportHtml: true, artifacts: [] },
  };
  const matched = evaluateBenchmark(manifest, [
    { ...baseObservation, rootCauseCandidates: ['/api/cart', 'src/cart.ts'] },
  ]);
  assert.equal(matched.metrics.rootCauseExpected, 1);
  assert.equal(matched.metrics.rootCauseAccuracy, 100);
  assert.equal(matched.variants[defectIndex(matched)]!.rootCauseLocalized, true);
  assert.ok(matched.notes.some((note) => note.includes('根因定位准确率 100%')));
  const mismatched = evaluateBenchmark(manifest, [
    { ...baseObservation, rootCauseCandidates: ['/api/other'] },
  ]);
  assert.equal(mismatched.metrics.rootCauseAccuracy, 0);
  assert.equal(mismatched.variants[defectIndex(mismatched)]!.rootCauseLocalized, false);
  assert.ok(mismatched.variants[defectIndex(mismatched)]!.reasons.some((reason) => reason.includes('根因候选未命中期望目标')));
  assert.throws(
    () => parseBenchmarkManifest({
      schema: 'eyeguard.benchmark-manifest/1',
      name: 'bad',
      cases: domains.map((domain) => ({
        id: domain,
        domain,
        environment: 'local',
        source: `examples/${domain}/eyeguard.yaml`,
        variants: [{ id: 'd', kind: 'defect', defect_category: 'c', expected_verdict: 'blocked', expected_root_cause: '' }],
      })),
    }),
    /expected_root_cause/,
  );
});