import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { RunResult } from '../src/types.js';
import { analyzeRootCause } from '../src/history/root-cause.js';

async function withTempDir(run: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'eyeguard-root-branches-'));
  try {
    await run(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function baseRun(overrides: Record<string, unknown> = {}): RunResult {
  return {
    schemaVersion: 'eyeguard.p2-adapters/11',
    runId: 'run-1',
    project: 'root-branch-project',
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

function explore(overrides: Record<string, unknown> = {}): RunResult['explore'] {
  return {
    enabled: true,
    adapter: 'web',
    status: 'explored',
    startedAt: '2026-01-01T00:00:00.000Z',
    finishedAt: '2026-01-01T00:00:01.000Z',
    durationMs: 1,
    goal: '分支测试',
    budget: { maxSteps: 5, maxMinutes: 5, maxTokens: 1000 },
    usage: { steps: 1, minutes: 0, tokens: 0 },
    states: [],
    edges: [],
    steps: [],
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

test('E-304 根因分支：无 explore、未知/未编译检查、可选字段缺失与无效 URL 归一', async () => {
  const run = baseRun({
    scenes: [
      {
        name: 'plain',
        checks: [
          { id: 'pass-check', description: '通过', status: 'pass' },
          { id: 'unknown-check', description: '未编译检查', status: 'uncompiled' },
          { id: 'net-check', description: '接口 http://example.test/api/orders 返回异常', status: 'unknown' },
        ],
        capture: {
          consoleErrors: [{ text: 'console 无位置' }],
          pageErrors: [{ text: 'page 错误' }],
          networkFailures: [
            { url: 'not a url::bad', kind: undefined, status: undefined, errorText: undefined },
            { url: '???', kind: 'http_error', status: 500, errorText: undefined },
          ],
        },
        diff: { status: 'compared', threshold: 0.1, ratio: undefined, diffPixels: 0 },
      },
      {
        name: 'empty-scene',
        checks: [],
      },
      {
        name: 'diff-only',
        checks: [],
        diff: { status: 'compared', threshold: 0.1, ratio: 0.5, diffPixels: 12 },
      },
    ],
    causal: {
      status: 'ran',
      evidence: [{ id: 'ev-ok', system: 'web', kind: 'metric', summary: '正常指标', bad: false }],
      seams: [],
      hypotheses: [
        { id: 'H-bad', title: '未支持', seam: 'web', status: 'weak', evidence: ['ev-ok'], cause: 'c' },
        { id: 'H-nonbad', title: '非失败证据', seam: 'web', status: 'supported', evidence: ['ev-ok'], cause: 'c' },
        { id: 'H-comp', title: '组件假设', seam: 'db', status: 'supported', evidence: ['ev-ok2'], cause: '数据库连接失败' },
      ],
      rejected: [],
      calls: 1,
      errors: 0,
      totalTokens: 1,
    },
  });
  (run.causal as any).evidence.push({ id: 'ev-ok2', system: 'db', kind: 'log', summary: '连接超时', bad: true });
  const report = await analyzeRootCause({ result: run });
  assert.equal(report.verdictImpact, 'none');
  assert.ok(report.candidates.some((item) => item.kind === 'interface' && item.target === '/api/orders'));
  assert.ok(report.candidates.some((item) => item.kind === 'component' && item.target === 'scene:plain/unknown-check'));
  const seam = report.candidates.find((item) => item.target === 'seam:db');
  assert.ok(seam);
  assert.equal(seam!.kind, 'component');
  assert.ok(report.rejected.some((item) => item.target === 'H-bad' && item.reason.includes('weak')));
  assert.ok(report.rejected.some((item) => item.target === 'H-nonbad' && item.reason.includes('非失败')));
  const baselineDiff = report.candidates.find((item) => item.target === 'baseline:diff-only');
  assert.ok(baselineDiff?.reason.includes('diff'));
});

test('E-304 根因分支：Bug 稳定性/历史可选字段缺失与无证据场景基线', async () => {
  const run = baseRun({
    explore: explore({
      bugs: [
        {
          id: 'BUG-001',
          type: 'console_error',
          title: '错误',
          description: '控制台错误：x',
          stateLabel: '首页',
          stability: undefined,
          verification: 'reproduced',
          historyOccurrences: 2,
        },
      ],
      steps: [
        { index: 1, action: '点击 #x', ok: false, error: undefined, stateId: 'S1' },
        { index: 2, action: '点击 #y', ok: true, stateId: 'S1' },
      ],
    }),
    scenes: [
      {
        name: 'baseline-only',
        checks: [],
        baseline: { status: 'candidate', drift: { status: 'alert', consecutive: 2 } },
      },
      {
        name: 'candidate-baseline',
        checks: [],
        baseline: { status: 'candidate' },
      },
    ],
  });
  const report = await analyzeRootCause({ result: run });
  const bug = report.candidates.find((item) => item.target === 'console_error');
  assert.ok(bug);
  assert.ok(bug!.evidence.some((item) => item.type === 'bug' && item.weight === 3 && item.summary.includes('未记录')));
  assert.ok(bug!.evidence.some((item) => item.type === 'history' && item.summary.includes('首见 -')));
  const step = report.candidates.find((item) => item.target === 'step@S1');
  assert.ok(step);
  assert.ok(report.candidates.some((item) => item.target === 'baseline:baseline-only'));
});

test('E-304 根因分支：before 对比涵盖无 explore、网络新增/复发与跳过未变化发现', async () => {
  const before = baseRun({
    runId: 'run-before',
    explore: explore({
      findings: [
        { id: 'F-same', source: 'deterministic', type: 'console_error', description: '已有错误', stateId: 'S1' },
      ],
    }),
  });
  const after = baseRun({
    runId: 'run-after',
    explore: explore({
      findings: [
        { id: 'F-same', source: 'deterministic', type: 'console_error', description: '已有错误', stateId: 'S1' },
        { id: 'F-net', source: 'deterministic', type: 'network_failure', description: '网络失败：500 http://example.test/api/pay', stateId: 'S1' },
        { id: 'F-net-bad', source: 'deterministic', type: 'network_failure', description: '网络失败：无地址', stateId: 'S1' },
      ],
      bugs: [
        {
          id: 'BUG-net',
          type: 'network_failure',
          title: '网络失败：500 /api/pay',
          description: '网络失败：500 http://example.test/api/pay',
          stateLabel: '支付',
          stability: 'stable',
          verification: 'reproduced',
          fingerprint: 'fp-net',
        },
        {
          id: 'BUG-new-bad',
          type: 'network_failure',
          title: '网络失败：无地址',
          description: '网络失败：无地址',
          stateLabel: '支付',
          stability: 'stable',
          verification: 'reproduced',
          fingerprint: 'fp-net-bad',
        },
        {
          id: 'BUG-comp',
          type: 'console_error',
          title: '已有错误',
          description: '已有错误',
          stateLabel: '首页',
          stability: 'stable',
          verification: 'reproduced',
          fingerprint: 'fp-comp',
        },
      ],
    }),
  });
  const report = await analyzeRootCause({
    result: after,
    before,
    changedFiles: ['config/missing.yaml', '/outside/absolute-lonely.ts'],
  });
  const net = report.candidates.find((item) => item.target === '/api/pay');
  assert.ok(net);
  assert.ok(net!.evidence.some((item) => item.ref === 'diff.before:run-before:finding:F-net'));
  assert.ok(net!.reason.includes('新增'));
  assert.ok(report.candidates.some((item) => item.target === 'network_failure'));
  assert.ok(report.candidates.some((item) => item.target === 'console_error'));
  assert.ok(report.candidates.some((item) => item.kind === 'config' && item.target === 'config/missing.yaml' && item.reason.includes('不可读')));
  assert.ok(report.rejected.some((item) => item.target === '/outside/absolute-lonely.ts'));

  const beforeNoExplore = baseRun({ runId: 'run-empty' });
  const afterOnly = baseRun({
    runId: 'run-next',
    explore: explore({
      bugs: [
        {
          id: 'BUG-recurring',
          type: 'console_error',
          title: '再次出现',
          description: '再次出现',
          stateLabel: '首页',
          stability: 'stable',
          verification: 'reproduced',
          fingerprint: 'fp-recurring',
        },
      ],
    }),
  });
  const first = await analyzeRootCause({ result: afterOnly });
  assert.ok(first.candidates.some((item) => item.target === 'console_error'));
  const second = await analyzeRootCause({ result: afterOnly, before: afterOnly });
  const recurring = second.candidates.find((item) => item.target === 'console_error');
  assert.ok(recurring?.evidence.some((item) => item.summary.includes('已出现')));
  const third = await analyzeRootCause({ result: afterOnly, before: beforeNoExplore });
  assert.ok(third.candidates.length > 0);
});

test('E-304 根因分支：配置/源码变更关联与不可读变更拒绝', async () => {
  await withTempDir(async (dir) => {
    await mkdir(path.join(dir, 'sub'), { recursive: true });
    await writeFile(path.join(dir, 'eyguard.yaml'), 'base_url: http://example.test\n', 'utf8');
    await writeFile(path.join(dir, 'code', 'cart.ts'), 'export const endpoint = "/api/cart";\n', 'utf8').catch(async () => {
      await mkdir(path.join(dir, 'code'), { recursive: true });
      await writeFile(path.join(dir, 'code', 'cart.ts'), 'export const endpoint = "/api/cart";\n', 'utf8');
    });
    const run = baseRun({
      explore: explore({
        findings: [
          { id: 'F-1', source: 'deterministic', type: 'network_failure', severity: 'high', description: '网络失败：500 http://example.test/api/cart', stateId: 'S1' },
        ],
      }),
    });
    const report = await analyzeRootCause({
      result: run,
      configDir: dir,
      changedFiles: ['eyguard.yaml', 'code/cart.ts', 'code/missing.ts'],
    });
    assert.ok(report.candidates.some((item) => item.kind === 'config' && item.target === 'eyguard.yaml'));
    assert.ok(report.candidates.some((item) => item.kind === 'interface' && item.target === 'code/cart.ts'));
    assert.ok(report.rejected.some((item) => item.kind === 'change' && item.target === 'code/missing.ts' && item.reason.includes('不可读')));
  });
});
