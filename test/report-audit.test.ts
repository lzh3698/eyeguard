import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  STATUS_LABEL as HTML_STATUS_LABEL,
  VISION_LABEL as HTML_VISION_LABEL,
  VISION_CLASS,
  STATUS_CLASS,
  SEVERITY_LABEL,
  SEVERITY_CLASS,
  formatCost as htmlFormatCost,
  describePerfBaseline as htmlDescribePerfBaseline,
  verdictClass,
} from '../src/report/partials/html/common.js';
import {
  CHECK_STATUS_LABEL,
  VISION_LABEL as MD_VISION_LABEL,
  formatCost as mdFormatCost,
  describePerfBaseline as mdDescribePerfBaseline,
  sceneHeading,
  formatJointValue,
  markdownCell,
  changeSummary,
} from '../src/report/partials/markdown/common.js';
import {
  TRIAGE_SCHEMA,
  UNIT_OUTCOMES,
  RUN_OUTCOMES,
  TRIAGE_OUTCOMES,
  TRIAGE_LABELS,
  triagePath,
  readTriage,
  recordTriage,
} from '../src/report/triage.js';
import { buildReviewMetrics } from '../src/report/metrics.js';
import { renderConsoleSummary } from '../src/report/summary.js';
import {
  reviewUnitRefs,
  classifyReviewReason,
  buildReviewReport,
} from '../src/report/review.js';
import {
  renderGallery, renderDesktop, renderCapture, renderChecks as htmlRenderChecks,
  renderActions, renderAdapterEvidence as htmlRenderAdapterEvidence, renderVision as htmlRenderVision,
  renderCritic as htmlRenderCritic, renderRecordingAndTemporal as htmlRenderRecordingAndTemporal,
  renderProbesAndTraversals as htmlRenderProbesAndTraversals,
} from '../src/report/partials/html/scene.js';
import {
  renderChecks as mdRenderChecks, renderCapture as mdRenderCapture, renderDiff,
  renderEvidence, renderDesktop as mdRenderDesktop, renderAdapterEvidence as mdRenderAdapterEvidence,
  renderVision as mdRenderVision, renderCritic as mdRenderCritic,
  renderRecordingAndTemporal as mdRenderRecordingAndTemporal,
  renderProbesAndTraversals as mdRenderProbesAndTraversals,
} from '../src/report/partials/markdown/scene.js';
import {
  renderReviewExceptions as htmlRenderReviewExceptions,
  renderSpec as htmlRenderSpec,
  renderConsensus as htmlRenderConsensus,
  renderSecurity as htmlRenderSecurity,
  renderGates as htmlRenderGates,
  renderAdapterDiffSection,
  renderJointSection,
} from '../src/report/partials/html/run.js';
import {
  renderSecurity as mdRenderSecurity,
  renderConsensus as mdRenderConsensus,
  renderSpec as mdRenderSpec,
  renderReviewExceptions as mdRenderReviewExceptions,
  renderGates as mdRenderGates,
  RELIABILITY_LABEL,
  renderAdapterDiffs as mdRenderAdapterDiffs,
  renderReview as mdRenderReview,
} from '../src/report/partials/markdown/run.js';
import {
  SOURCE_LABEL, CHAOS_STRATEGY_LABEL as HTML_CHAOS_STRATEGY_LABEL,
  CHAOS_STATUS_LABEL as HTML_CHAOS_STATUS_LABEL, STRATEGY_STATUS_LABEL as HTML_STRATEGY_STATUS_LABEL,
  STRATEGY_HINT_LABEL as HTML_STRATEGY_HINT_LABEL, EXPLORE_STATUS_LABEL as HTML_EXPLORE_STATUS_LABEL,
  CAUSAL_STATUS_LABEL as HTML_CAUSAL_STATUS_LABEL,
  renderExploreChange, renderExplore as htmlRenderExplore, renderCausal as htmlRenderCausal,
} from '../src/report/partials/html/explore.js';
import {
  EXPLORE_STATUS_LABEL as MD_EXPLORE_STATUS_LABEL, FINDING_SOURCE_LABEL,
  CHAOS_STRATEGY_LABEL as MD_CHAOS_STRATEGY_LABEL, STRATEGY_STATUS_LABEL as MD_STRATEGY_STATUS_LABEL,
  STRATEGY_HINT_LABEL as MD_STRATEGY_HINT_LABEL, VERIFICATION_LABEL,
  CAUSAL_STATUS_LABEL as MD_CAUSAL_STATUS_LABEL,
  renderExplore as mdRenderExplore, renderCausal as mdRenderCausal,
} from '../src/report/partials/markdown/explore.js';
import { renderScene, renderReview as htmlRenderReview } from '../src/report/partials/html/document.js';
import { renderJoint } from '../src/report/partials/markdown/document.js';
import { renderHtml } from '../src/report/html.js';
import { renderMarkdown } from '../src/report/markdown.js';
import type { Config, RunResult, SceneResult } from '../src/types.js';

const baseResult = (): RunResult => ({
  schemaVersion: 'eyeguard.result/1',
  runId: 'run-1',
  project: 'proj',
  type: 'web',
  adapter: {
    id: 'web',
    name: 'Web',
    maturity: 'stable',
    reliability: 'high',
    reliability_notes: [],
    human_in_loop: [],
  },
  createdAt: '2026-12-01T00:00:00.000Z',
  finishedAt: '2026-12-01T00:00:01.000Z',
  verdict: 'needs_review',
  verdictLabel: '需复核',
  reasons: [],
  scenes: [],
  summary: {
    sceneCount: 0,
    passed: 0,
    needsReview: 0,
    blocked: 0,
    deterministicFailures: 0,
    consoleErrors: 0,
    networkFailures: 0,
    uncompiled: 0,
    unknown: 0,
    diffExceeded: 0,
    manualChecks: 0,
    visionChecks: 0,
    visionFailures: 0,
    visualConflicts: 0,
    visionUnknown: 0,
    criticScenes: 0,
    criticIssues: 0,
    criticHighIssues: 0,
    criticConflicts: 0,
    providerErrors: 0,
    cachedCalls: 0,
    exploreSteps: 0,
    exploreStates: 0,
    exploreBugs: 0,
    bugHistoryTracked: 0,
    bugHistoryNew: 0,
    bugHistoryRecurring: 0,
    bugHistoryNotSeen: 0,
    causalHypotheses: 0,
    causalSupported: 0,
    causalUnverified: 0,
    causalRejected: 0,
    causalSeamTypes: 0,
    strategySources: 0,
    strategyHints: 0,
    autonomousFindings: 0,
    invariantFailures: 0,
    chaosExperiments: 0,
    chaosFindings: 0,
    recordedScenes: 0,
    keyframes: 0,
    temporalAnomalies: 0,
    temporalHighAnomalies: 0,
    probeChecks: 0,
    probeFailures: 0,
    probeScenes: 0,
    traversalSteps: 0,
    traversalFindings: 0,
    traversalVlmDecisions: 0,
    traversalVlmCalls: 0,
    traversalVlmErrors: 0,
    protocolChecks: 0,
    protocolFailures: 0,
    metricChecks: 0,
    metricFailures: 0,
    apiRequests: 0,
    apiRequestFailures: 0,
    cliExecs: 0,
    cliFailures: 0,
    libraryRuns: 0,
    libraryFailures: 0,
    perfLoads: 0,
    perfErrors: 0,
    perfBaselineMissing: 0,
    perfBaselineRegressions: 0,
    embeddedFrames: 0,
    embeddedFailures: 0,
    embeddedHilActions: 0,
    embeddedHilFailures: 0,
  },
  review: {
    schema: 'eyeguard.review/1',
    project: 'proj',
    type: 'web',
    unitCount: 0,
    passed: 0,
    needsReview: 0,
    blocked: 0,
    reviewRate: 0,
    clusters: [],
    top: [],
    unmatchedHits: 0,
    unmatchedSamples: [],
    boundary: 'b',
  },
  vision: {
    enabled: false,
    providers: [],
    checks: 0,
    passed: 0,
    failed: 0,
    unknown: 0,
    conflicts: 0,
    highIssues: 0,
    providerCalls: 0,
    providerErrors: 0,
    cachedCalls: 0,
    inputTokens: 0,
    outputTokens: 0,
  },
  coverage: {
    passed: true,
    requiredScenes: [],
    missingScenes: [],
    requiredCheckTypes: [],
    missingCheckTypes: [],
    requiredStates: [],
    missingStates: [],
    notes: [],
    coveredScenes: [],
    coveredCheckTypes: [],
    coveredStates: [],
  },
  risk: {
    passed: true,
    exceeded: false,
    reasons: [],
    limits: {},
    usage: {
      deterministicFailures: 0,
      unknown: 0,
      visualConflicts: 0,
      autonomousHighIssues: 0,
      chaosHighIssues: 0,
    },
  },
  cost: { sources: [], exceeded: false, unpricedCalls: 0 },
  artifacts: {},
} as unknown as RunResult);

function withScenes(scenes: Partial<SceneResult>[]): RunResult {
  const result = baseResult();
  result.scenes = scenes.map((scene, index) => ({
    name: `场景${index}`,
    verdict: 'needs_review',
    reasons: [],
    startedAt: '2026-12-01T00:00:00.000Z',
    durationMs: 1,
    checks: [],
    actions: [],
    screenshots: [],
    capture: { consoleErrors: [], pageErrors: [], networkFailures: [], warnings: [] },
    baseline: { status: 'missing' },
    diff: { status: 'not_applicable' },
    ...scene,
  }) as unknown as SceneResult);
  return result;
}

const configFor = (dir: string): Config => ({ project: 'proj', type: 'web', configDir: dir }) as unknown as Config;
const clone = <T,>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
const rootDir = fileURLToPath(new URL('../../../', import.meta.url));
const auditHashFile = path.join(rootDir, 'test/fixtures/report/report-audit-hashes.json');
const auditSnapshots: Record<string, string> = {};
function snap(key: string, value: string): void {
  // 摘要输出含 path.join(runDir, artifact)（Windows 反斜杠、Linux 正斜杠），统一分隔符后哈希，保证跨平台快照一致
  auditSnapshots[key] = createHash('sha256').update(value.replace(/\\/g, '/'), 'utf8').digest('hex');
}
function snapMetrics(key: string, value: unknown): void {
  const normalized = JSON.parse(JSON.stringify(value)) as { generatedAt?: string };
  normalized.generatedAt = 'fixed';
  snap(key, JSON.stringify(normalized));
}

test('报告共享标签与格式化工具：所有映射与分支输出精确匹配', () => {
  assert.deepEqual(HTML_STATUS_LABEL, {
    pass: '通过', fail: '失败', unknown: '未知', manual: '人工',
    uncompiled: '未编译', not_run: '未执行', not_applicable: '不适用',
  });
  assert.deepEqual(HTML_VISION_LABEL, { pass: '通过', fail: '失败', unknown: '未知' });
  assert.deepEqual(VISION_CLASS, { pass: 'ok', fail: 'bad', unknown: 'warn' });
  assert.deepEqual(STATUS_CLASS, {
    pass: 'ok', fail: 'bad', unknown: 'warn', manual: 'note',
    uncompiled: 'bad', not_run: 'muted', not_applicable: 'muted',
  });
  assert.deepEqual(SEVERITY_LABEL, { low: '低', medium: '中', high: '高' });
  assert.deepEqual(SEVERITY_CLASS, { low: 'note', medium: 'warn', high: 'bad' });
  assert.deepEqual(CHECK_STATUS_LABEL, HTML_STATUS_LABEL);
  assert.deepEqual(MD_VISION_LABEL, HTML_VISION_LABEL);
  assert.equal(verdictClass('pass'), 'pass');
  assert.equal(verdictClass('needs_review'), 'review');
  assert.equal(verdictClass('blocked'), 'blocked');
  assert.equal(htmlFormatCost(undefined), '未配置单价');
  assert.equal(htmlFormatCost(1.23456789), '$1.234568');
  assert.equal(mdFormatCost(undefined), '未配置单价');
  assert.equal(mdFormatCost(0), '$0.000000');
});

test('describePerfBaseline：missing/环境不一致/回退/容差与有基线分支', () => {
  const base = (status: string, baseline: boolean, extra: Record<string, unknown> = {}) => ({
    status,
    baseline: baseline ? { p95Ms: 100 } : undefined,
    current: { p95Ms: 120 },
    tolerancePct: 5,
    baselineIsolated: true,
    currentIsolated: false,
    regressions: ['p95 超限', '错误率超限'],
    ...extra,
  }) as any;
  for (const fn of [htmlDescribePerfBaseline, mdDescribePerfBaseline]) {
    assert.equal(fn(base('missing', true)), '缺少已批准的性能基线（结论最高需复核）');
    assert.equal(
      fn(base('environment_mismatch', true)),
      '环境不一致（基线 perf.isolated=true，当前 false） · p95 100ms → 120ms',
    );
    assert.equal(
      fn(base('environment_mismatch', false)),
      '环境不一致（基线 perf.isolated=true，当前 false）',
    );
    assert.equal(fn(base('regressed', true)), '回退：p95 超限；错误率超限');
    assert.equal(fn(base('ok', true)), '在容差 5% 内（p95 100ms → 120ms）');
    assert.equal(fn(base('ok', false)), '在容差 5% 内');
  }
});

test('Markdown 共享辅助：场景标题、联合值、单元格与变化摘要全部边界', () => {
  assert.equal(sceneHeading({ name: '首页', verdict: 'pass' } as any), '## 场景：首页 — 可发布');
  assert.equal(
    sceneHeading({ name: '首页', verdict: 'needs_review', jointScenario: '下单', jointChannel: 'web' } as any),
    '## 场景：首页（联合 下单 / web） — 需复核',
  );
  assert.equal(
    sceneHeading({ name: '首页', verdict: 'blocked', jointScenario: '下单' } as any),
    '## 场景：首页（联合 下单 / -） — 阻断',
  );
  assert.equal(formatJointValue('a|b\r\nc'), 'a\\|b c');
  assert.equal(formatJointValue({ a: 1 }), '{"a":1}');
  assert.equal(formatJointValue('x'.repeat(200)).length, 161);
  const circular: Record<string, unknown> = {};
  circular.self = circular;
  assert.equal(formatJointValue(circular), '[object Object]');
  assert.equal(markdownCell('a<b>|c\nd'), 'a&lt;b&gt;\\|c d');
  assert.equal(markdownCell('a\r\nb'), 'a b');

  const none = { urlChanged: false, domChanged: false, visualChanged: false, networkDelta: 0, consoleDelta: 0 } as any;
  assert.equal(changeSummary(none), '无变化');
  const all = {
    urlChanged: true, domChanged: true, visualChanged: true,
    networkDelta: 2, consoleDelta: 3, dialog: true, newPage: true,
  } as any;
  assert.equal(changeSummary(all), 'URL / DOM / 视觉 / 网络 2 / 控制台 3 / 弹窗 / 新页面');
  assert.equal(changeSummary(all, true), '窗口 / 控件树 / 视觉 / 网络 2 / 日志 3 / 弹窗 / 新页面');
});

test('triage 常量与映射完整', () => {
  assert.equal(TRIAGE_SCHEMA, 'eyeguard.triage/1');
  assert.deepEqual(UNIT_OUTCOMES, ['defect', 'false_positive', 'by_design', 'not_reproducible']);
  assert.deepEqual(RUN_OUTCOMES, ['audit_pass', 'audit_missed_defect']);
  assert.deepEqual(TRIAGE_OUTCOMES, [...UNIT_OUTCOMES, ...RUN_OUTCOMES]);
  assert.deepEqual(TRIAGE_LABELS, {
    defect: '真实缺陷',
    false_positive: '误报',
    by_design: '预期行为',
    not_reproducible: '无法复现',
    audit_pass: '抽检通过',
    audit_missed_defect: '抽检发现漏检',
  });
});

test('triage 读取与持久化：非法条目、空白、无可用单元与覆盖规则', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'eyeguard-triage-audit-'));
  try {
    assert.equal(await readTriage(dir), undefined);
    await writeFile(triagePath(dir), 'null', 'utf8');
    assert.equal(await readTriage(dir), undefined);
    await writeFile(triagePath(dir), JSON.stringify({ schema: TRIAGE_SCHEMA, entries: 'x' }), 'utf8');
    assert.equal(await readTriage(dir), undefined);
    await writeFile(triagePath(dir), JSON.stringify({ schema: TRIAGE_SCHEMA, entries: [
      null,
      1,
      [],
      { outcome: 3, at: 'x' },
      { outcome: 'defect', at: 3 },
      { outcome: 'defect', at: 'x', unit: 1 },
      { outcome: 'defect', at: 'x', note: 1 },
      { outcome: 'defect', at: 'x', unit: 'u', note: 'n' },
      { outcome: 'audit_pass', at: 'x' },
    ] }), 'utf8');
    assert.deepEqual((await readTriage(dir))?.entries, [
      { outcome: 'defect', at: 'x', unit: 'u', note: 'n' },
      { outcome: 'audit_pass', at: 'x' },
    ]);
    await rm(triagePath(dir), { force: true });

    const result = withScenes([
      { name: '一', verdict: 'needs_review', reasons: ['r'] },
      { name: '二', verdict: 'needs_review', reasons: ['r'] },
    ]);
    await assert.rejects(
      recordTriage(dir, result, { outcome: 'defect', unit: '   ' }),
      /单元级处置必须提供单元名/,
    );
    const first = await recordTriage(dir, result, { outcome: 'defect', unit: ' 一 ', note: '   ' });
    assert.equal(first.entries[0]?.unit, '一');
    assert.equal(first.entries[0]?.note, undefined);
    const second = await recordTriage(dir, result, { outcome: 'by_design', unit: '二', note: '  备注  ' });
    assert.deepEqual(second.entries.map((entry) => entry.unit), ['一', '二']);
    assert.equal(second.entries[1]?.note, '备注');
    const replaced = await recordTriage(dir, result, { outcome: 'not_reproducible', unit: '一' });
    assert.deepEqual(replaced.entries.map((entry) => entry.outcome), ['by_design', 'not_reproducible']);

    const emptyResult = baseResult();
    await assert.rejects(
      recordTriage(dir, emptyResult, { outcome: 'defect', unit: '不存在' }),
      /可用：无/,
    );

    const passing = { ...result, verdict: 'pass' } as RunResult;
    const runLevel = await recordTriage(dir, passing, { outcome: 'audit_pass' });
    assert.equal(runLevel.entries.length, 3);
    const replacedRun = await recordTriage(dir, passing, { outcome: 'audit_missed_defect', note: '抽检' });
    assert.equal(replacedRun.entries.length, 3);
    assert.equal(replacedRun.entries.filter((entry) => RUN_OUTCOMES.includes(entry.outcome as any)).length, 1);
    assert.equal(replacedRun.entries.at(-1)?.outcome, 'audit_missed_defect');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('buildReviewMetrics：limit 归一化、损坏记录过滤、回退字段与聚类平局', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'eyeguard-metrics-audit-'));
  try {
    const missing = await buildReviewMetrics(configFor(dir));
    assert.equal(missing.emptyReason, '暂无运行记录。');

    const runsDir = path.join(dir, '.eyeguard', 'runs');
    await mkdir(runsDir, { recursive: true });
    await writeFile(path.join(runsDir, 'file-not-dir'), 'x', 'utf8');
    const put = async (name: string, content: string): Promise<void> => {
      const runDir = path.join(runsDir, name);
      await mkdir(runDir, { recursive: true });
      await writeFile(path.join(runDir, 'result.json'), content, 'utf8');
    };
    await put('bad-json', '{');
    await put('null-result', 'null');
    await put('no-summary', JSON.stringify({ scenes: [], summary: null }));
    await put('no-scenes', JSON.stringify({ scenes: {}, summary: {} }));
    await put('bad-created', JSON.stringify({ ...baseResult(), createdAt: 1 }));
    await put('bad-runid', JSON.stringify({ ...baseResult(), runId: 1 }));
    await put('other-project', JSON.stringify({ ...baseResult(), project: 'other' }));

    const legacy = baseResult() as any;
    delete legacy.review;
    legacy.runId = 'legacy';
    legacy.createdAt = '2026-12-02T00:00:00.000Z';
    legacy.summary.sceneCount = undefined;
    legacy.summary.needsReview = undefined;
    legacy.summary.passed = undefined;
    legacy.summary.blocked = undefined;
    legacy.verdict = 'pass';
    legacy.verdictLabel = '通过';
    legacy.scenes = [{}, {}];
    await put('legacy', JSON.stringify(legacy));

    const withReview = baseResult() as any;
    withReview.runId = 'reviewed';
    withReview.createdAt = '2026-12-01T00:00:00.000Z';
    withReview.review = {
      ...withReview.review,
      unitCount: 4,
      needsReview: 2,
      passed: 1,
      blocked: 1,
      reviewRate: 0.5,
      clusters: [
        { code: 'B', label: 'B', category: 'unknown', deterministicizable: true, hits: 2, units: [], repeated: false, samples: [], evidence: [] },
        { code: 'A', label: 'A', category: 'unknown', deterministicizable: true, hits: 2, units: [], repeated: false, samples: [], evidence: [] },
        { code: 'C', label: 'C', category: 'unknown', deterministicizable: false, hits: 4, units: [], repeated: true, samples: [], evidence: [] },
        { code: 'C', label: 'C', category: 'unknown', deterministicizable: false, hits: 1, units: [], repeated: true, samples: [], evidence: [] },
      ],
    };
    withReview.summary.sceneCount = 4;
    withReview.summary.needsReview = 2;
    withReview.summary.passed = 1;
    withReview.summary.blocked = 1;
    await put('reviewed', JSON.stringify(withReview));

    for (const [input, expected] of [
      [undefined, 10], [Number.NaN, 10], [Number.POSITIVE_INFINITY, 10], ['2', 10],
      [2.9, 2], [0, 1], [-1, 1], [100, 100], [101, 100],
    ] as const) {
      const metrics = await buildReviewMetrics(configFor(dir), { limit: input as any });
      assert.equal(metrics.window.limit, expected);
    }
    const metrics = await buildReviewMetrics(configFor(dir), { limit: 10, project: 'proj' });
    snapMetrics('metrics/main', metrics);
    assert.equal(metrics.window.scanned, 2);
    assert.equal(metrics.window.runs, 2);
    assert.equal(metrics.window.firstAt, '2026-12-01T00:00:00.000Z');
    assert.equal(metrics.window.lastAt, '2026-12-02T00:00:00.000Z');
    assert.deepEqual(metrics.series.map((point) => point.runId), ['reviewed', 'legacy']);
    assert.deepEqual(metrics.units, { total: 6, passed: 1, needsReview: 2, blocked: 1 });
    assert.equal(metrics.reviewRate, 1 / 3);
    assert.equal(metrics.reviewsPerThousandRuns, 1000);
    assert.deepEqual(metrics.clusters, [
      { code: 'C', label: 'C', category: 'unknown', deterministicizable: false, runs: 1, hits: 5 },
      { code: 'A', label: 'A', category: 'unknown', deterministicizable: true, runs: 1, hits: 2 },
      { code: 'B', label: 'B', category: 'unknown', deterministicizable: true, runs: 1, hits: 2 },
    ]);
    assert.equal(metrics.series[1]?.reviewSource, 'summary_fallback');
    assert.equal(metrics.series[1]?.unitCount, 2);
    assert.equal(metrics.series[1]?.needsReview, 0);
    assert.ok(metrics.notes.some((note) => note.includes('1 次运行没有归因数据')));
    assert.ok(metrics.notes.some((note) => note.includes('没有已处置的需复核单元')));
    assert.ok(metrics.notes.some((note) => note.includes('没有已抽检的 pass 运行')));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('buildReviewMetrics：全部 triage 结论、抽检边界与零单元比例', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'eyeguard-metrics-triage-'));
  try {
    const runsDir = path.join(dir, '.eyeguard', 'runs');
    await mkdir(runsDir, { recursive: true });
    const passing = baseResult() as any;
    passing.runId = 'pass-run';
    passing.createdAt = '2026-12-01T00:00:00.000Z';
    passing.verdict = 'pass';
    passing.summary.sceneCount = 0;
    passing.review.unitCount = 0;
    const passDir = path.join(runsDir, 'pass-run');
    await mkdir(passDir, { recursive: true });
    await writeFile(path.join(passDir, 'result.json'), JSON.stringify(passing), 'utf8');
    await writeFile(path.join(passDir, 'triage.json'), JSON.stringify({
      schema: TRIAGE_SCHEMA,
      runId: 'pass-run',
      project: 'proj',
      updatedAt: 'x',
      entries: [
        { unit: 'u1', outcome: 'defect', at: 'x' },
        { unit: 'u2', outcome: 'false_positive', at: 'x' },
        { unit: 'u3', outcome: 'by_design', at: 'x' },
        { unit: 'u4', outcome: 'not_reproducible', at: 'x' },
        { outcome: 'audit_pass', at: 'x' },
        { outcome: 'audit_missed_defect', at: 'x' },
      ],
    }), 'utf8');

    const blocked = baseResult() as any;
    blocked.runId = 'blocked-run';
    blocked.createdAt = '2026-12-02T00:00:00.000Z';
    blocked.verdict = 'blocked';
    blocked.summary.sceneCount = 1;
    blocked.summary.blocked = 1;
    delete blocked.review;
    const blockedDir = path.join(runsDir, 'blocked-run');
    await mkdir(blockedDir, { recursive: true });
    await writeFile(path.join(blockedDir, 'result.json'), JSON.stringify(blocked), 'utf8');
    await writeFile(path.join(blockedDir, 'triage.json'), JSON.stringify({
      schema: TRIAGE_SCHEMA,
      runId: 'blocked-run',
      project: 'proj',
      updatedAt: 'x',
      entries: [{ outcome: 'audit_missed_defect', at: 'x' }],
    }), 'utf8');

    const metrics = await buildReviewMetrics(configFor(dir), { limit: 10 });
    snapMetrics('metrics/triage', metrics);
    assert.equal(metrics.units.total, 1);
    assert.equal(metrics.reviewRate, 0);
    assert.equal(metrics.reviewsPerThousandRuns, 0);
    assert.equal(metrics.triage.entries, 7);
    assert.equal(metrics.triage.triagedUnits, 4);
    assert.equal(metrics.triage.defect, 1);
    assert.equal(metrics.triage.falsePositive, 1);
    assert.equal(metrics.triage.byDesign, 1);
    assert.equal(metrics.triage.notReproducible, 1);
    assert.equal(metrics.triage.defectShare, 0.25);
    assert.equal(metrics.triage.falsePositiveRate, 0.25);
    assert.equal(metrics.triage.auditedPassRuns, 1);
    assert.equal(metrics.triage.missedDefectRuns, 1);
    assert.equal(metrics.triage.falsePassRate, 1);
    assert.equal(metrics.series[0]?.reviewRate, 0);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('reviewUnitRefs 与 classifyReviewReason：覆盖全部规则与边界组合', () => {
  const scene = (extra: Record<string, unknown> = {}) => ({
    name: 's', verdict: 'needs_review', diff: { status: 'error', message: 'm' },
    baseline: { status: 'missing' }, ...extra,
  }) as any;
  assert.deepEqual(
    reviewUnitRefs(
      [scene()],
      [{ name: 'j', verdict: 'blocked' } as any],
      { verdict: 'needs_review' } as any,
      { enabled: true, status: 'pending' } as any,
    ),
    [
      { name: 's', verdict: 'needs_review' },
      { name: '联合:j', verdict: 'blocked' },
      { name: '探索', verdict: 'needs_review' },
      { name: '规格审批', verdict: 'needs_review' },
    ],
  );
  assert.deepEqual(reviewUnitRefs([], undefined, undefined, { enabled: true, status: 'approved' } as any), []);
  assert.deepEqual(reviewUnitRefs([], undefined, undefined, { enabled: false, status: 'pending' } as any), []);

  const cases: Array<[string, string | undefined, any?]> = [
    ['存在无法编译的检查项', 'checks-uncompiled'],
    ['视觉检查失败', 'vision-fail'],
    ['视觉结论需要人工复核', 'vision-unknown'],
    ['无法评估的视觉检查项', 'vision-unavailable'],
    ['有 2 个 unknown 检查项', 'check-unknown'],
    ['界面评审未完成', 'critic-incomplete'],
    ['界面评审没有截图证据', 'critic-no-screenshot'],
    ['界面评审仅完成规则层', 'critic-rules-only'],
    ['界面评审模型评分分歧', 'critic-conflict'],
    ['界面评审发现高严重度问题', 'critic-issues'],
    ['界面评审低分', 'critic-low-score'],
    ['录屏证据不可用', 'recording-unavailable'],
    ['探索录屏失败', 'recording-unavailable'],
    ['帧间检查未完成', 'temporal-incomplete'],
    ['帧间异常', 'temporal-anomalies'],
    ['视觉时序采样不足', 'timeline-sampling-insufficient'],
    ['视觉时序检查未完成', 'timeline-incomplete'],
    ['部分时序采样失败', 'timeline-partial-failure'],
    ['视觉时序抑制升级', 'timeline-suppression-escalation'],
    ['视觉时序异常', 'timeline-anomalies'],
    ['探针序列检查未完成', 'probe-incomplete'],
    ['部分探针路径不可用', 'probe-partial-failure'],
    ['探针序列异常', 'probe-anomalies'],
    ['重放一致性检查未完成', 'replay-incomplete'],
    ['部分重放失败或不可比', 'replay-partial-failure'],
    ['重放一致性异常', 'replay-anomalies'],
    ['剧本断言检查未完成', 'script-incomplete'],
    ['部分剧本期望无法判定', 'script-partial-unknown'],
    ['剧本断言异常', 'script-anomalies'],
    ['游历未完成', 'traversal-incomplete'],
    ['游历发现 3 个问题', 'traversal-findings'],
    ['本场景没有截图', 'diff-no-screenshot'],
    ['没有可用基线', 'diff-no-baseline'],
    ['像素差异超过阈值', 'diff-threshold'],
    ['多检测器共识冲突', 'consensus-conflict'],
    ['多检测器共识证据不完整', 'consensus-incomplete'],
    ['多检测器共识失败', 'consensus-fail'],
    ['未找到规格审批', 'spec-missing'],
    ['已绑定基线已变更', 'spec-baseline-changed'],
    ['验证规格已变更', 'spec-changed'],
    ['规格审批已过期', 'spec-expired'],
    ['规格审批签名无效', 'spec-invalid'],
    ['规格签名密钥 不是合法 JSON', 'spec-invalid'],
    ['混沌探索预算耗尽', 'explore-chaos-budget'],
    ['混沌探索未正常执行', 'explore-chaos-incomplete'],
    ['混沌探索发现异常', 'explore-chaos-findings'],
    ['探索预算耗尽', 'explore-budget-exhausted'],
    ['探索未能正常完成', 'explore-incomplete'],
    ['探索发现确定性异常', 'explore-deterministic'],
    ['自主探索发现异常', 'explore-autonomous-findings'],
    ['完全未知原因', undefined],
  ];
  for (const [reason, code] of cases) assert.equal(classifyReviewReason(reason)?.code, code, reason);
  assert.equal(classifyReviewReason('m', scene({ diff: { status: 'size_mismatch', message: 'm' } }))?.code, 'diff-error');
  assert.equal(classifyReviewReason('m', scene({ diff: { status: 'error', message: 'm' } }))?.code, 'diff-error');
  assert.equal(classifyReviewReason('m', scene({ diff: { status: 'error', message: 'other' } })), undefined);
  assert.equal(classifyReviewReason('m', scene({ diff: { status: 'compared', message: 'm' } })), undefined);
  assert.equal(classifyReviewReason('m'), undefined);
  assert.equal(classifyReviewReason('基线待批准', scene({ baseline: { status: 'candidate' } }))?.code, 'baseline-candidate');
  assert.equal(classifyReviewReason('基线不一致', scene({ baseline: { status: 'mismatch' } }))?.code, 'baseline-mismatch');
  assert.equal(classifyReviewReason('缺少基线', scene({ baseline: { status: 'missing' } }))?.code, 'baseline-missing');
  assert.equal(classifyReviewReason('缺少基线'), undefined);
  assert.equal(classifyReviewReason('游历发现 3 个问题')?.code, 'traversal-findings');
  assert.equal(classifyReviewReason('游历发现 3 个问题')?.label, '游历发现问题');
  assert.equal(classifyReviewReason('规格审批 不合法'), undefined);
  assert.equal(classifyReviewReason('其他 签名'), undefined);
  assert.equal(classifyReviewReason('其他 检查失败'), undefined);
});

test('buildReviewReport：计数、原因聚类、证据上限、未归因截断与规格审批单元', () => {
  const longReason = `未知原因-${'x'.repeat(400)}`;
  const reasons = Array.from({ length: 12 }, (_, index) => `未知原因-${index}-${'y'.repeat(350)}`);
  const shots = Array.from({ length: 13 }, (_, index) => `shot-${index}.png`);
  const richScene = withScenes([
    {
      name: 'a',
      verdict: 'needs_review',
      reasons: ['无法编译的检查项', '无法编译的检查项', ...reasons],
      screenshots: [...shots, 'shot-0.png', '', 'shot-1.png'],
      currentImage: 'current.png',
      requests: [{ artifact: 'req.json' }],
      executions: [{ artifact: 'exec.json' }],
      recording: { video: 'video.webm' },
      videoEvidence: { clips: [{ video: 'clip.mp4' }] },
      diff: { status: 'compared', baselineImage: 'base.png', currentImage: 'current.png', diffImage: 'diff.png' },
    } as any,
    { name: 'b', verdict: 'needs_review', reasons: ['检查项无法编译'] },
    { name: 'c', verdict: 'pass', reasons: ['不应归类'] },
    { name: 'd', verdict: 'blocked', reasons: ['不应归类'] },
  ]).scenes;
  const result = withScenes([]);
  const scenes: any[] = JSON.parse(JSON.stringify(richScene));
  scenes[0].reasons = ['无法编译的检查项', '无法编译的检查项', longReason, ...reasons];
  scenes[0].screenshots = [...shots, 'shot-0.png', '', 'shot-1.png'];
  scenes[0].currentImage = 'current.png';
  scenes[0].requests = [{ artifact: 'req.json' }];
  scenes[0].executions = [{ artifact: 'exec.json' }];
  scenes[0].recording = { video: 'video.webm' };
  scenes[0].videoEvidence = { clips: [{ video: 'clip.mp4' }] };
  scenes[0].diff = { status: 'compared', baselineImage: 'base.png', currentImage: 'current.png', diffImage: 'diff.png' };
  scenes[1].reasons = ['无法编译的检查项'];
  scenes[2].reasons = ['不应归类'];
  scenes[3].reasons = ['不应归类'];
  const report = buildReviewReport({
    project: 'proj',
    type: 'web',
    scenes,
    jointScenarios: [{
      name: 'j1',
      verdict: 'needs_review',
      reasons: ['多检测器共识冲突'],
      durationMs: 1,
      channels: [
        { name: 'web', type: 'web', verdict: 'pass', sceneNames: ['a', 'shared'], adapter: { name: 'Web' }, extracts: [] },
        { name: 'api', type: 'api', verdict: 'pass', sceneNames: ['shared', 'b'], adapter: { name: 'API' }, extracts: [] },
      ],
    } as any],
    explore: {
      verdict: 'needs_review',
      reasons: ['探索发现确定性异常'],
      recording: { video: 'exp.webm' },
      videoEvidence: { clips: [{ video: 'exp-clip.mp4' }, { video: 'exp.webm' }] },
    } as any,
    spec: {
      enabled: true,
      status: 'pending',
      reason: '验证规格已变更',
      changedSections: ['a', 'b'],
      artifact: 'spec.json',
    } as any,
  });
  assert.equal(report.schema, 'eyeguard.review/1');
  assert.equal(report.unitCount, 7);
  assert.equal(report.passed, 1);
  assert.equal(report.blocked, 1);
  assert.equal(report.needsReview, 5);
  assert.equal(report.reviewRate, 5 / 7);
  const checks = report.clusters.find((cluster) => cluster.code === 'checks-uncompiled')!;
  assert.equal(checks.hits, 3);
  assert.equal(checks.units.length, 2);
  assert.equal(checks.repeated, true);
  assert.equal(checks.samples.length, 3);
  assert.ok(checks.evidence.includes('shot-0.png'));
  assert.ok(checks.evidence.includes('current.png'));
  assert.ok(checks.evidence.includes('base.png'));
  assert.ok(checks.evidence.includes('diff.png'));
  assert.ok(checks.evidence.includes('video.webm'));
  assert.ok(checks.evidence.includes('req.json'));
  assert.ok(checks.evidence.includes('exec.json'));
  assert.ok(checks.evidence.includes('clip.mp4'));
  assert.equal(checks.evidence.length, 20);
  assert.equal(report.clusters.find((cluster) => cluster.code === 'consensus-conflict')!.evidence.includes('@scene:a'), true);
  assert.deepEqual(
    report.clusters.find((cluster) => cluster.code === 'consensus-conflict')!.evidence,
    ['@scene:a', '@scene:shared', '@scene:b'],
  );
  assert.deepEqual(
    report.clusters.find((cluster) => cluster.code === 'explore-deterministic')!.evidence,
    ['@explore', 'exp.webm', 'exp-clip.mp4'],
  );
  const specCluster = report.clusters.find((cluster) => cluster.code === 'spec-changed')!;
  assert.equal(specCluster.units[0], '规格审批');
  assert.ok(specCluster.evidence.includes('规格审批状态：pending'));
  assert.ok(specCluster.evidence.includes('变更 section：a、b'));
  assert.ok(specCluster.evidence.includes('审批文件：spec.json'));
  assert.equal(report.top.length, 4);
  assert.equal(report.unmatchedHits > 0, true);
  assert.equal(report.unmatchedSamples.length, 10);

  const empty = buildReviewReport({ project: 'p', type: 'web', scenes: [] });
  assert.equal(empty.reviewRate, 0);
  assert.equal(empty.unitCount, 0);
  const approved = buildReviewReport({
    project: 'p', type: 'web', scenes: [],
    spec: { enabled: true, status: 'approved', changedSections: [], artifact: 'x' } as any,
  });
  assert.equal(approved.unitCount, 0);
  const specFallback = buildReviewReport({
    project: 'p', type: 'web', scenes: [],
    spec: { enabled: true, status: 'pending', changedSections: [], artifact: undefined } as any,
  });
  assert.equal(specFallback.clusters.length, 0);
  assert.equal(specFallback.unmatchedHits, 1);
  assert.equal(specFallback.unmatchedSamples[0], '验证规格审批状态：pending');
  snap('review/main', JSON.stringify(report));
  snap('review/specFallback', JSON.stringify(specFallback));
});

test('renderConsoleSummary：全量可选区块与嵌套条件输出', () => {
  const result: any = baseResult();
  result.summary = {
    ...result.summary,
    sceneCount: 2, passed: 1, needsReview: 1, blocked: 0,
    deterministicFailures: 1, visionFailures: 1, jointFailures: 1,
    apiRequestFailures: 1, cliFailures: 1, libraryFailures: 1,
    embeddedFailures: 1, embeddedHilFailures: 1, consoleErrors: 1,
    networkFailures: 1, uncompiled: 1, diffExceeded: 1, traversalFindings: 1,
    manualChecks: 2, jointChannels: 2,
    protocolChecks: 1, protocolFailures: 1, metricChecks: 1, metricFailures: 1,
    apiRequests: 1, cliExecs: 1, libraryRuns: 1,
    perfLoads: 2, perfErrors: 1, perfP95Ms: 123,
    perfBaselineMissing: 1, perfBaselineRegressions: 2,
    embeddedFrames: 2, embeddedHilActions: 3,
    criticScenes: 1, criticIssues: 2, criticHighIssues: 1, criticConflicts: 0,
    probeChecks: 1, probeFailures: 0, probeScenes: 1,
    traversalSteps: 2, traversalCoverage: 0.5,
    traversalVlmDecisions: 1, traversalVlmCalls: 2, traversalVlmErrors: 0, traversalVlmCostUsd: 0.1,
    recordedScenes: 1, keyframes: 2,
    temporalAnomalies: 1, temporalHighAnomalies: 1,
    visionChecks: 2,
  };
  result.joint = {
    extracted: 2, extractionFailures: 1,
    scenarios: [{
      name: '联合', verdict: 'needs_review',
      channels: [{ name: 'web', type: 'web', verdict: 'pass' }],
      checks: [{ status: 'fail' }, { status: 'pass' }],
    }],
  };
  result.review = {
    ...result.review, needsReview: 2, unitCount: 4, reviewRate: 0.5,
    unmatchedHits: 3,
    clusters: [
      { label: 'A', units: [1, 2] }, { label: 'B', units: [1] }, { label: 'C', units: [1] },
    ],
  };
  result.security = {
    status: 'warn', verdictImpact: 'review',
    summary: { open: 1, accepted: 2, falsePositive: 3, scannerErrors: 4, requiredMissing: 5,
      critical: 1, high: 2, medium: 3, low: 4, info: 5 },
  };
  result.artifacts.securityJson = 'sec.json';
  result.artifacts.securitySarif = 'sec.sarif';
  result.artifacts.sbomJson = 'sbom.json';
  result.consensus = { groups: [1], passed: 1, failed: 2, conflicts: 3, incomplete: 4, verdictImpact: 'review' };
  result.spec = {
    status: 'pending', changedSections: ['a', 'b'],
    baselineBinding: { screenshots: 'sha', perf: 'perf' },
  };
  result.reviewExceptions = { status: 'applied', applied: [1, 2], ignored: [3] };
  result.cost = {
    totalUsd: 1.234567, sources: [{ label: 'vision', costUsd: 1 }, { label: 'free' }],
    unpricedCalls: 2, limitUsd: 5, exceeded: true,
  };
  result.explore = {
    verdict: 'needs_review', reasons: [], status: 'explored',
    steps: [1, 2], states: [1], findings: [1],
    bugs: [{ reproducible: true }, { reproducible: false }],
    plannerCalls: 2, plannerErrors: 1, plannerTokens: 10, plannerCostUsd: 0.5,
    recording: { status: 'recorded' },
    videoEvidence: { clips: [{ video: 'c.mp4' }] },
    strategy: {
      enabled: true, status: 'applied', sources: [1], hints: [1, 2],
      warnings: ['w1', 'w2', 'w3'],
      profileUpdate: { status: 'written', runs: 2, steps: 3, path: 'profile.json' },
    },
    chaos: {
      status: 'ran', experiments: [1], findings: 2, composer: true,
      hypotheses: 3, hypothesisErrors: 1, tokens: 10, costUsd: 0.2,
    },
  };
  result.bugHistory = {
    status: 'ok', tracked: 2, open: 1, newBugs: 1, recurringBugs: 1,
    notSeenBugs: 4, path: 'history.json', warning: '历史提示',
    notSeen: [
      { title: 't1', lastSeenRun: 'r1', missedRuns: 2 },
      { title: 't2', lastSeenRun: 'r2', missedRuns: 3 },
      { title: 't3', lastSeenRun: 'r3', missedRuns: 4 },
      { title: 't4', lastSeenRun: 'r4', missedRuns: 5 },
    ],
  };
  result.causal = {
    status: 'ran', evidence: [1, 2], rejected: [1], calls: 2, errors: 1,
    totalTokens: 20, costUsd: 0.1, reason: 'r',
    hypotheses: [
      { status: 'supported', title: 'h1', seam: 's', evidence: ['e1', 'e2'] },
      { status: 'supported', title: 'h2', seam: 's', evidence: ['e'] },
      { status: 'supported', title: 'h3', seam: 's', evidence: ['e'] },
      { status: 'supported', title: 'h4', seam: 's', evidence: ['e'] },
    ],
  };
  result.artifacts.causalJson = 'causal.json';
  result.artifacts.jointJson = 'joint.json';
  result.artifacts.traversals = ['traversal.json'];
  result.artifacts.probes = ['probe.json'];
  result.artifacts.requests = ['req.json'];
  result.artifacts.executions = ['exec.json'];
  result.artifacts.libraryReports = ['library.json'];
  result.artifacts.perfLoads = ['perf.json'];
  result.artifacts.embedded = ['embedded.json'];
  result.artifacts.videos = ['video.webm'];
  result.vision = { ...result.vision, enabled: true, enabledField: true, costUsd: 0.3 };
  result.artifacts.criticJson = 'critic.json';
  result.adapterDiff = {
    summary: { total: 1, changed: 1, added: 1, removed: 1, noReference: 1, errors: 1 },
    reference: { runId: 'ref' },
  };
  result.artifacts.adapterDiffJson = 'adapter-diff.json';
  result.coverage = {
    ...result.coverage, passed: true, requiredScenes: ['s'],
  };
  result.risk = { ...result.risk, passed: false, limits: { max: 1 } };
  result.reasons = ['r1', 'r2', 'r3', 'r4', 'r5', 'r6', 'r7'];
  result.scenes = [{
    name: 's1', verdict: 'needs_review', reasons: [],
    checks: [], actions: [], screenshots: [],
    capture: { consoleErrors: [], pageErrors: [], networkFailures: [], warnings: [] },
    baseline: { status: 'missing', drift: { status: 'alert', consecutive: 2, ratios: [0.1], threshold: 0.2 } },
    diff: { status: 'not_applicable' },
    critic: { enabled: true, outputs: [{ costUsd: 0.1, cached: true }, { costUsd: 0.2, cached: false }, { cached: true }] },
    probes: [{ status: 'sampled', engine: { bridge: 'verified', warnings: ['w'] } }],
    temporal: {},
    visualTimeline: { anomalies: [{ severity: 'high' }, { severity: 'low' }] },
    replayConsistency: {
      runs: [{}, {}], comparisons: [{ mismatchedFrames: 2 }], anomalies: [{ severity: 'high' }],
    },
    scriptedCheck: { expectations: [1, 2], failed: 1, errored: 1, anomalies: [{ severity: 'high' }] },
    probeSeries: { samples: 3, anomalies: [{ severity: 'high' }, { severity: 'low' }] },
    traversals: [{ dimension: '3d' }],
    recording: { status: 'error' },
  }];

  const text = renderConsoleSummary(result, 'run-dir');
  for (const expected of [
    '场景：2（通过 1 / 需复核 1 / 阻断 0）',
    '联合场景：1 个 · 通道 2 个 · 提取变量 2 个（失败 1）· 联合检查失败 1 个',
    '联合 联合：needs_review · web(web)=pass',
    '问题：13 项 · 待人工主观项 2 项',
    '人工复核：2/4 个单元（复核率 50.000%） · Top：A×2、B×1 · 未归因 3 条',
    '协议/指标：协议 1 项（失败 1）· 指标 1 项（失败 1）',
    'API 请求：1 次（失败 1）', 'CLI 执行：1 次（失败 1）', '库运行：1 次（失败 1）',
    '安全：warn · 门禁 review',
    '安全严重度：critical 1 / high 2 / medium 3 / low 4 / info 5',
    '安全产物：', '安全 SARIF：', 'SBOM：',
    '共识：1 组', '验证规格：pending · 变更 a、b · 基线 截图 sha/性能 perf',
    '签名例外：applied · 自动关闭 2 个复核单元 · 忽略 1',
    '压测：2 轮 · 失败请求 1 · 最高 p95 123ms · 缺基线 1 · 基线回退 2',
    '嵌入式帧：2 帧（失败 1）', 'HIL 控制：3 次（失败 1）',
    '成本：合计 $1.234567（vision $1.000000） · 2 次未计价（未计入合计） · 预算 $5.000000 已超限',
    '探索：完成 · 2 步', '可复现 1', '探索决策：2 次调用（错误 1）· 10 tokens · 成本 $0.500000',
    '策略迁移：已应用 · 来源 1 · 提示 2 · 档案已更新（2 次运行 / 3 步） · profile.json',
    '策略提示：w1', '策略提示：w2',
    '混沌：完成 · 1 个实验 · 2 个发现 · 组合动作 开 · 假设 3（错误 1）· 10 tokens · 成本 $0.200000',
    '未再出现：t1', '未再出现：t2', '未再出现：t3', '其余 1 个见报告',
    'Bug 历史提示：历史提示', '因果假设：完成', '有据假设：h1', '有据假设：h3',
    '视觉：2 项检查', '界面评审：1 个场景',
    '引擎探针：1 个检查（失败 0）· 1 个场景采样成功',
    '引擎探针桥：1/1 已验证 · 桥提示 1 条',
    '3D 游历：2 步 · 问题 1 个 · 平均覆盖 50.0%',
    'VLM 游历：1 次决策 · 模型调用 2（失败 0）· 成本 $0.1000',
    '探针产物：', '请求产物：', '执行产物：', '库报告：', '压测产物：', '嵌入式产物：',
    '适配器差异：1 项', '适配器差异参考：ref', '适配器差异产物：',
    '联合场景产物：', '游历产物：',
    '录屏：2 段 · 关键帧 2 张 · 失败 1',
    '帧间：异常 1 项（高 1）', '视觉时序：异常 2 项（高 1）',
    '重放一致性：不一致 2 帧（高 1）',
    '剧本断言：不符 1 项 · 无法判定 1（高 1）',
    '探针序列：异常 2 项（高 1）', '录屏产物：',
    '基线治理：1 个场景差异接近阈值（其中 1 个告警）',
    '覆盖率门禁：通过 · 风险预算：熔断', '… 其余 1 条见报告',
  ]) assert.ok(text.includes(expected), `缺少摘要片段：${expected}`);

  // 其余枚举与反向分支
  const variants = clone(result);
  variants.explore.status = 'budget_exhausted';
  variants.explore.plannerCostUsd = undefined;
  variants.explore.strategy.status = 'disabled';
  variants.explore.strategy.profileUpdate = { status: 'skipped', path: 'profile.json' };
  variants.explore.chaos.status = 'error';
  variants.explore.chaos.costUsd = undefined;
  variants.explore.chaos.composer = false;
  variants.bugHistory.status = 'error';
  variants.causal.status = 'error';
  variants.causal.hypotheses = [];
  variants.causal.costUsd = undefined;
  variants.causal.reason = undefined;
  variants.scenes[0].baseline.drift.status = 'warn';
  variants.scenes[0].replayConsistency.comparisons = [{ mismatchedFrames: 0 }];
  variants.scenes[0].scriptedCheck = { expectations: [1], failed: 0, errored: 0, anomalies: [] };
  variants.scenes[0].probeSeries = { samples: 4, anomalies: [] };
  variants.vision.enabled = false;
  variants.summary.visionChecks = 0;
  variants.summary.traversalCoverage = undefined;
  variants.summary.traversalVlmCostUsd = undefined;
  variants.scenes[0].traversals = [{ dimension: '2d' }];
  variants.coverage = { ...variants.coverage, passed: false };
  variants.risk = { ...variants.risk, passed: true };
  variants.reasons = [];
  const text2 = renderConsoleSummary(variants, 'run-dir');
  snap('summary/mega', text);
  snap('summary/variants', text2);
  for (const expected of [
    '探索：预算耗尽', '未配置单价', '策略迁移：未启用', '档案未更新',
    '混沌：执行异常', '组合动作 关', 'Bug 历史：写入失败', '因果假设：生成异常',
    '因果提示：无可用证据', '重放一致性：2 次重放 · 未发现不一致',
    '剧本断言：1 个场景 1 项期望全部符合', '探针序列：1 个场景 4 次采样 · 未发现参数抖动',
    '2D 游历', '覆盖率门禁：未通过 · 风险预算：未超限',
  ]) assert.ok(text2.includes(expected), `缺少变体片段：${expected}`);
  assert.ok(!text2.includes('其中 1 个告警'));
  assert.ok(!text2.includes('平均覆盖'));
  assert.ok(!text2.includes('结论原因：'));

  const zero: any = clone(result);
  zero.summary.sceneCount = 0;
  delete zero.joint;
  const zeroNoScene = renderConsoleSummary(zero, 'r');
  assert.ok(!zeroNoScene.includes('- 场景：'));
  zero.explore = { ...result.explore, verdict: 'needs_review', reasons: [] };
  const zeroExplore = renderConsoleSummary(zero, 'r');
  assert.ok(zeroExplore.includes('场景：未配置（仅自主探索）'));
  zero.explore = undefined;
  const zeroBare = renderConsoleSummary(zero, 'r');
  assert.ok(!zeroBare.includes('场景：'));
  zero.joint = result.joint;
  const zeroJoint = renderConsoleSummary(zero, 'r');
  assert.ok(zeroJoint.includes('场景：由联合通道提供'));
  snap('summary/zeroNoScene', zeroNoScene);
  snap('summary/zeroExplore', zeroExplore);
  snap('summary/zeroBare', zeroBare);
  snap('summary/zeroJoint', zeroJoint);
});

test('renderConsoleSummary：成本、映射标签与空配置分支', () => {
  const base: any = baseResult();
  base.cost = { sources: [], exceeded: false, unpricedCalls: 2, limitUsd: 5 };
  assert.ok(renderConsoleSummary(base, 'r').includes('成本：未配置模型单价（2 次调用未计价），预算 $5.000000 无法核对'));
  base.cost = { sources: [], exceeded: false, unpricedCalls: 2 };
  assert.ok(renderConsoleSummary(base, 'r').includes('成本：2 次模型调用未配置单价，未计入合计'));
  base.cost = { sources: [], exceeded: false, unpricedCalls: 0 };
  assert.ok(!renderConsoleSummary(base, 'r').includes('成本：'));
  base.cost = { sources: [], exceeded: false, unpricedCalls: 0, totalUsd: 0 };
  assert.ok(renderConsoleSummary(base, 'r').includes('成本：合计 $0.000000'));
  base.cost = undefined;
  assert.ok(!renderConsoleSummary(base, 'r').includes('成本：'));

  const statusCases: Array<[string, string]> = [
    ['budget_exhausted', '探索：预算耗尽'], ['failed', '探索：失败'], ['disabled', '探索：未启用'],
  ];
  for (const [status, expected] of statusCases) {
    const value: any = baseResult();
    value.explore = {
      verdict: 'needs_review', reasons: [], status, steps: [], states: [], findings: [], bugs: [],
      plannerCalls: 0, plannerErrors: 0, plannerTokens: 0,
    };
    assert.ok(renderConsoleSummary(value, 'r').includes(expected));
  }
  for (const [status, expected] of [
    ['disabled', '策略迁移：未启用'], ['no_sources', '策略迁移：无其它项目档案'], ['no_hints', '策略迁移：档案不足以生成提示'],
  ] as const) {
    const value: any = baseResult();
    value.explore = {
      verdict: 'needs_review', reasons: [], status: 'explored', steps: [], states: [], findings: [], bugs: [],
      plannerCalls: 0, plannerErrors: 0, plannerTokens: 0,
      strategy: { enabled: true, status, sources: [], hints: [], warnings: [], profileUpdate: { status: 'error', reason: 'x', path: 'profile.json' } },
    };
    assert.ok(renderConsoleSummary(value, 'r').includes(expected));
    assert.ok(renderConsoleSummary(value, 'r').includes('档案更新失败（x）'));
  }
  for (const [status, expected] of [
    ['budget_exhausted', '混沌：预算耗尽'], ['skipped', '混沌：跳过'],
    ['refused', '混沌：拒绝执行'], ['error', '混沌：执行异常'],
  ] as const) {
    const value: any = baseResult();
    value.explore = {
      verdict: 'needs_review', reasons: [], status: 'explored', steps: [], states: [], findings: [], bugs: [],
      plannerCalls: 0, plannerErrors: 0, plannerTokens: 0,
      chaos: { status, experiments: [], findings: 0, composer: false, hypotheses: 0, hypothesisErrors: 0, tokens: 0 },
    };
    assert.ok(renderConsoleSummary(value, 'r').includes(expected));
  }
  for (const [status, expected] of [
    ['ran', '因果假设：完成'], ['error', '因果假设：生成异常'], ['disabled', '因果假设：未启用'], ['no_evidence', '因果假设：无可用证据'],
  ] as const) {
    const value: any = baseResult();
    value.causal = {
      status, evidence: [], hypotheses: [], rejected: [], calls: 0, errors: 0, totalTokens: 0,
    };
    assert.ok(renderConsoleSummary(value, 'r').includes(expected));
    if (status === 'error' || status === 'no_evidence') assert.ok(renderConsoleSummary(value, 'r').includes('因果提示：无可用证据'));
  }
  const noRuns = baseResult();
  const noRunsText = renderConsoleSummary(noRuns, 'r');
  assert.ok(noRunsText.includes('覆盖率门禁：未配置（仅记录） · 风险预算：未配置上限（仅统计）'));
  snap('summary/costVariants', [
    renderConsoleSummary({ ...base, cost: { sources: [], exceeded: false, unpricedCalls: 2, limitUsd: 5 } }, 'r'),
    renderConsoleSummary({ ...base, cost: { sources: [], exceeded: false, unpricedCalls: 2 } }, 'r'),
    renderConsoleSummary({ ...base, cost: { sources: [], exceeded: false, unpricedCalls: 0 } }, 'r'),
    renderConsoleSummary({ ...base, cost: { sources: [], exceeded: false, unpricedCalls: 0, totalUsd: 0 } }, 'r'),
    renderConsoleSummary({ ...base, cost: undefined }, 'r'),
    noRunsText,
  ].join('\n===---===\n'));
  const exploreLabelTexts: string[] = [];
  const causalLabelTexts: string[] = [];
  for (const [status] of [['budget_exhausted'], ['failed'], ['disabled'], ['ran']] as const) {
    const value: any = baseResult();
    value.explore = {
      verdict: 'needs_review', reasons: [], status, steps: [], states: [], findings: [], bugs: [],
      plannerCalls: 0, plannerErrors: 0, plannerTokens: 0,
      chaos: { status, experiments: [], findings: 0, composer: false, hypotheses: 0, hypothesisErrors: 0, tokens: 0 },
    };
    exploreLabelTexts.push(renderConsoleSummary(value, 'r'));
  }
  for (const status of ['ran', 'error', 'disabled', 'no_evidence'] as const) {
    const value: any = baseResult();
    value.causal = { status, evidence: [], hypotheses: [], rejected: [], calls: 0, errors: 0, totalTokens: 0 };
    causalLabelTexts.push(renderConsoleSummary(value, 'r'));
  }
  for (const status of ['disabled', 'no_sources', 'no_hints', 'applied'] as const) {
    const value: any = baseResult();
    value.explore = {
      verdict: 'needs_review', reasons: [], status: 'explored', steps: [], states: [], findings: [], bugs: [],
      plannerCalls: 0, plannerErrors: 0, plannerTokens: 0,
      strategy: { enabled: true, status, sources: [], hints: [], warnings: [], profileUpdate: { status: 'error', reason: 'x', path: 'profile.json' } },
    };
    exploreLabelTexts.push(renderConsoleSummary(value, 'r'));
  }
  snap('summary/exploreCausalLabels', `${exploreLabelTexts.join('\n===---===\n')}\n###\n${causalLabelTexts.join('\n===---===\n')}`);
});

test('探索与因果 partial：标签映射、完整输出与空分支', () => {
  assert.deepEqual(SOURCE_LABEL, { autonomous: '自主发现', deterministic: '确定性', invariant: '不变式', chaos: '混沌发现' });
  assert.deepEqual(FINDING_SOURCE_LABEL, SOURCE_LABEL);
  assert.deepEqual(HTML_CHAOS_STRATEGY_LABEL, MD_CHAOS_STRATEGY_LABEL);
  assert.deepEqual(HTML_CHAOS_STRATEGY_LABEL, {
    composer: '组合动作', mutation: '输入变异', chaos_mode: '混沌模式',
    seam_probe: '接缝探测', llm_hypothesis: 'LLM 假设',
  });
  assert.deepEqual(HTML_CHAOS_STATUS_LABEL, {
    ran: '已完成', budget_exhausted: '预算耗尽', skipped: '跳过', refused: '拒绝执行', error: '执行异常',
  });
  assert.deepEqual(HTML_STRATEGY_STATUS_LABEL, MD_STRATEGY_STATUS_LABEL);
  assert.deepEqual(HTML_STRATEGY_STATUS_LABEL, {
    applied: '已应用', disabled: '未启用', no_sources: '无其它项目档案', no_hints: '档案不足以生成提示',
  });
  assert.deepEqual(HTML_STRATEGY_HINT_LABEL, MD_STRATEGY_HINT_LABEL);
  assert.deepEqual(HTML_STRATEGY_HINT_LABEL, {
    dead: '死控件提醒', failure: '失败提醒', success: '成功经验', input: '表单组合', sequence: '点击组合',
  });
  assert.deepEqual(HTML_EXPLORE_STATUS_LABEL, MD_EXPLORE_STATUS_LABEL);
  assert.deepEqual(HTML_EXPLORE_STATUS_LABEL, {
    explored: '已完成', budget_exhausted: '预算耗尽', failed: '失败', disabled: '未启用',
  });
  assert.deepEqual(VERIFICATION_LABEL, {
    reproduced: '重放通过', unstable: '不稳定（需复核）', not_reproduced: '重放未复现', visual_only: '仅视觉证据',
    disabled: '未开启验证', no_trigger: '无可重放路径', path_truncated: '路径过长未验证',
    verification_capped: '超出验证上限', budget_exhausted: '重放预算耗尽',
  });
  assert.deepEqual(HTML_CAUSAL_STATUS_LABEL, MD_CAUSAL_STATUS_LABEL);
  assert.deepEqual(HTML_CAUSAL_STATUS_LABEL, {
    ran: '已完成', error: '生成异常', disabled: '未启用', no_evidence: '无可用证据',
  });

  assert.equal(renderExploreChange({ urlChanged: false, domChanged: false, visualChanged: false, networkDelta: 0, consoleDelta: 0 } as any), '无变化');
  assert.equal(
    renderExploreChange({ urlChanged: true, domChanged: true, visualChanged: true, networkDelta: 2, consoleDelta: 3, dialog: true, newPage: true } as any),
    'URL / DOM / 视觉 / 网络 2 / 控制台 3 / 弹窗 / 新页面',
  );

  const bug = {
    id: 'b1', title: 'bug', severity: 'high', description: 'desc', reproducible: true,
    verification: 'reproduced', stability: 'stable', attempts: 2, stateLabel: 'state', historyStatus: 'recurring',
    historyFirstSeenRun: 'r0', historyOccurrences: 2, fingerprint: 'fp', artifact: 'bug.json',
    videoClip: 'clip.mp4', videoTimeMs: 1500, minimizedSteps: ['s1', 's2'], screenshot: 'bug.png',
    replayResults: [
      { run: 1, phase: 'initial', result: 'reproduced', steps: 2, durationMs: 5 },
      { run: 2, phase: 'confirm', result: 'reproduced', steps: 2, durationMs: 4 },
    ],
    evidence: {
      dir: 'bugs/b1', trace: 'bugs/b1/trace.json', console: 'bugs/b1/console.json',
      network: 'bugs/b1/network.json', runLog: 'bugs/b1/run.log',
      screenshots: ['bugs/b1/screenshots/replay-1.png'],
    },
  };
  const bug2 = {
    id: 'b2', title: 'bug2', severity: 'low', description: 'desc2', reproducible: false,
    verification: 'visual_only', attempts: 0, stateLabel: 'state2', historyStatus: 'new',
    fingerprint: 'fp2', artifact: 'bug2.json',
  };
  const bug3 = {
    id: 'b3', title: 'bug3', severity: 'medium', description: 'desc3', reproducible: false,
    verification: 'unstable', stability: 'unstable', attempts: 3, stateLabel: 'state3',
    fingerprint: 'fp3', artifact: 'bug3.json',
    replayResults: [
      { run: 1, phase: 'initial', result: 'reproduced', steps: 1, durationMs: 2 },
      { run: 2, phase: 'confirm', result: 'not_reproduced', steps: 1, durationMs: 2 },
    ],
  };
  const explore: any = {
    adapter: 'web', goal: '目标', status: 'explored', reason: '探索原因', verdict: 'needs_review', reasons: ['探索原因'],
    usage: { steps: 2, minutes: 3, tokens: 4 }, budget: { maxSteps: 10, maxMinutes: 20, maxTokens: 30 },
    plannerCalls: 2, plannerErrors: 1, plannerTokens: 5, plannerCostUsd: 0.5,
    steps: [
      { index: 1, stateId: 's1', stateLabel: '状态', action: '点击', ok: true,
        change: { urlChanged: true, domChanged: true, visualChanged: true, networkDelta: 2, consoleDelta: 3, dialog: true, newPage: true },
        thought: '思考', screenshot: 'step.png' },
      { index: 2, stateId: 's2', stateLabel: '', action: '失败动作', ok: false, error: '错误',
        change: { urlChanged: false, domChanged: false, visualChanged: false, networkDelta: 0, consoleDelta: 0 },
        thought: '无截图' },
    ],
    states: [
      { id: 'st1', label: '', url: 'http://example.com', firstStep: 1, visits: 2, elements: 3, screenshot: 'state.png' },
      { id: 'st2', label: '标签', url: 'u2', firstStep: 2, visits: 1, elements: 0 },
    ],
    edges: [{ from: 's1', to: 's2', action: '点击', stepIndex: 1 }],
    findings: [
      { id: 'f1', source: 'autonomous', type: 't', severity: 'low', description: 'd', suggestion: '建议' },
      { id: 'f2', source: 'deterministic', type: 't2', severity: 'medium', description: 'd2' },
      { id: 'f3', source: 'invariant', type: 't3', severity: 'high', description: 'd3' },
      { id: 'f4', source: 'chaos', type: 't4', severity: 'unknown', description: 'd4' },
    ],
    bugs: [bug, bug2, bug3],
    chaos: {
      status: 'ran', reason: '混沌原因', findings: 2, composer: true,
      usage: { steps: 1, minutes: 2, tokens: 3 }, budget: { maxSteps: 10, maxMinutes: 20, maxTokens: 30 },
      strategies: ['composer', 'mutation'], hypotheses: 2, hypothesisErrors: 1, tokens: 4, costUsd: 0.2,
      experiments: [
        { id: 'e1', strategy: 'composer', title: '实验', ok: true, stateLabel: '完成', actions: ['a', 'b'], findingCount: 2, screenshot: 'e.png' },
        { id: 'e2', strategy: 'x', title: '失败实验', ok: false, error: '失败', actions: [], findingCount: 0 },
      ],
    },
    strategy: {
      enabled: true, status: 'applied', reason: '策略原因',
      sources: [
        { project: 'p1', type: 'web', adapter: 'web', sameAdapter: true, relevance: 1, steps: 2, updatedAt: 'u1' },
        { project: 'p2', type: 'api', adapter: 'api', sameAdapter: false, relevance: 2, steps: 3, updatedAt: 'u2' },
      ],
      hints: [
        { id: 'h1', kind: 'dead', confidence: 'high', text: '提示1', sourceProjects: ['p1'] },
        { id: 'h2', kind: 'x', confidence: 'low', text: '提示2', sourceProjects: ['p1', 'p2'] },
      ],
      warnings: ['警告'],
      profileUpdate: { status: 'written', runs: 2, steps: 3, path: 'profile.json' },
    },
    recording: { status: 'recorded', video: 'video.webm', keyframes: ['k1', 'k2'] },
  };
  const result: any = baseResult();
  result.explore = explore;
  result.bugHistory = {
    status: 'updated', tracked: 2, open: 1, newBugs: 1, recurringBugs: 1, notSeenBugs: 1,
    path: 'history.json', warning: '历史警告',
    notSeen: [{ fingerprint: 'fp3', title: '旧 bug', severity: 'high', lastSeenRun: 'r9', missedRuns: 3 }],
  };
  result.summary.causalSeamTypes = 2;
  result.artifacts.causalJson = 'causal.json';
  const htmlExplore = htmlRenderExplore(result);
  const mdExplore = mdRenderExplore(result);
  for (const [text, label] of [[htmlExplore, 'html'], [mdExplore, 'md']] as const) {
    for (const expected of [
      '探索原因', '目标', '状态', 'st1', 's2', '失败动作', '错误', '建议', 'b1', 'bug', '复发', '新增',
      'clip.mp4', '混沌', '实验', '策略迁移', '提示1', '警告', 'video.webm',
      '历史', '旧 bug', 'fp3', 'bugs/b1/trace.json', 'bugs/b1/console.json', 'bugs/b1/network.json',
      'bugs/b1/run.log', 'replay-1.png', '不稳定（需复核）', 'bug3',
    ]) {
      assert.ok(text.includes(expected), `${label} 缺少 ${expected}`);
    }
  }
  assert.ok(htmlExplore.includes('最小复现步骤'));
  assert.ok(mdExplore.includes('关键帧 2 张'));
  assert.ok(htmlExplore.includes('最小复现步骤（2 步）'));
  assert.ok(htmlExplore.includes('（@1.50s）'));
  assert.ok(htmlExplore.includes('混沌探索'));
  assert.ok(mdExplore.includes('重放通过'));
  assert.ok(mdExplore.includes('仅视觉证据'));
  assert.ok(mdExplore.includes('截图证据'));
  assert.ok(mdExplore.includes('bug 单 3 个（可复现 1，不稳定 1）'));
  assert.ok(htmlExplore.includes('重复运行：#1 reproduced / #2 not_reproduced'));
  assert.ok(htmlExplore.includes('稳定性：稳定复现'));

  // 空/反向分支
  const emptyExplore: any = {
    adapter: 'desktop', goal: '空目标', status: 'failed', verdict: 'blocked', reasons: [],
    usage: { steps: 0, minutes: 0, tokens: 0 }, budget: { maxSteps: 1, maxMinutes: 1, maxTokens: 1 },
    plannerCalls: 0, plannerErrors: 0, plannerTokens: 0,
    steps: [], states: [], edges: [], findings: [], bugs: [],
  };
  const emptyResult: any = baseResult();
  emptyResult.explore = emptyExplore;
  const htmlEmpty = htmlRenderExplore(emptyResult);
  const mdEmpty = mdRenderExplore(emptyResult);
  for (const expected of ['桌面探索暂不生成自动复现 bug 单', '没有记录到状态节点', '没有状态迁移', '没有执行任何动作', '没有发现问题']) {
    assert.ok(htmlEmpty.includes(expected), `html 空分支缺少：${expected}`);
  }
  for (const expected of ['桌面应用（UI Automation）', '（没有记录到状态节点）', '（没有执行任何动作）', '（没有发现问题）', '（桌面探索暂不生成自动复现 bug 单，发现见上表）']) {
    assert.ok(mdEmpty.includes(expected), `md 空分支缺少：${expected}`);
  }
  assert.equal(htmlRenderExplore(baseResult()), '');
  assert.equal(mdRenderExplore(baseResult()), '');

  const errorVariant: any = clone(result);
  errorVariant.explore.status = 'budget_exhausted';
  errorVariant.explore.recording = { status: 'error', reason: '录屏失败' };
  errorVariant.explore.strategy = {
    ...errorVariant.explore.strategy, enabled: false, status: 'disabled',
    profileUpdate: { status: 'error', reason: '写失败' }, sources: [], hints: [],
  };
  errorVariant.explore.chaos = {
    ...errorVariant.explore.chaos, status: 'error', experiments: [], strategies: [], composer: false,
    costUsd: undefined, reason: undefined,
  };
  errorVariant.bugHistory = { status: 'error', reason: '历史写失败' };
  const htmlError = htmlRenderExplore(errorVariant);
  const mdError = mdRenderExplore(errorVariant);
  for (const expected of ['预算耗尽', '录屏失败', '失败（写失败）', '没有参考其它项目档案', '没有生成迁移提示', '没有执行混沌实验', '历史索引写入失败：历史写失败']) {
    assert.ok(htmlError.includes(expected), `html error 分支缺少：${expected}`);
  }
  assert.ok(mdError.includes('预算耗尽'));
  assert.ok(mdError.includes('探索录屏失败：录屏失败'));
  assert.ok(mdError.includes('档案更新失败（写失败）'));
  assert.ok(mdError.includes('历史索引写入失败：历史写失败'));
  assert.ok(mdError.includes('（没有执行混沌实验）'));
  assert.ok(mdError.includes('（没有生成迁移提示）'));
  assert.ok(mdError.includes('未配置单价'));

  const skipVariant: any = clone(result);
  skipVariant.bugHistory.status = 'skipped';
  skipVariant.explore.strategy.enabled = false;
  skipVariant.explore.strategy.profileUpdate = undefined;
  skipVariant.explore.recording = undefined;
  const mdSkip = mdRenderExplore(skipVariant);
  assert.ok(!mdSkip.includes('策略迁移：'));
  assert.ok(!mdSkip.includes('Bug 历史'));

  // 因果
  const causal: any = {
    status: 'ran', reason: '因果原因', provider: { name: 'prov', model: 'model' },
    evidence: [
      { id: 'ev1', system: 'web', scene: 's1', kind: 'k1', summary: '摘要1', bad: false, artifact: 'ev1.json' },
      { id: 'ev2', system: 'api', kind: 'k2', summary: '摘要2', bad: true },
    ],
    seams: [{ seam: 'web-api', label: '接缝', systems: ['web', 'api'], observations: 1, hypotheses: 2 }],
    hypotheses: [
      { id: 'h1', title: '假设1', seam: 'web-api', status: 'supported', badEvidence: 1, confidence: 'high', severity: 'high', systems: ['web'], evidence: ['ev1'], cause: '原因', prediction: '预测' },
      { id: 'h2', title: '假设2', seam: 'x', status: 'unverified', confidence: 'low', severity: 'low', systems: ['api'], evidence: [], cause: '原因2' },
    ],
    rejected: [{ title: '拒绝1', seam: 's', evidence: ['ev1'], reason: '理由' }, { title: '拒绝2', evidence: [], reason: '理由2' }],
    calls: 2, errors: 1, totalTokens: 10, costUsd: 0.1,
  };
  const causalResult: any = clone(result);
  causalResult.causal = causal;
  const htmlCausal = htmlRenderCausal(causalResult);
  const mdCausal = mdRenderCausal(causalResult);
  for (const [text, label] of [[htmlCausal, 'html'], [mdCausal, 'md']] as const) {
    for (const expected of ['跨系统因果假设', '因果原因', 'prov', 'model', 'ev1', 'ev2', '接缝', '假设1', '假设2', '拒绝1', '拒绝2', '有据', '替换']) {
      if (expected === '替换') continue;
      assert.ok(text.includes(expected), `${label} 因果缺少 ${expected}`);
    }
  }
  assert.ok(htmlCausal.includes('预测：预测'));
  assert.ok(mdCausal.includes('预测'));
  assert.ok(mdCausal.includes('ev1.json'));

  const causalEmpty: any = clone(result);
  causalEmpty.causal = {
    status: 'no_evidence', evidence: [], seams: [], hypotheses: [], rejected: [], calls: 0, errors: 0, totalTokens: 0,
  };
  const htmlCausalEmpty = htmlRenderCausal(causalEmpty);
  const mdCausalEmpty = mdRenderCausal(causalEmpty);
  for (const [text, label] of [[htmlCausalEmpty, 'html'], [mdCausalEmpty, 'md']] as const) {
    for (const expected of ['无可用证据', '没有收集到证据', '没有可用接缝', '没有采纳任何因果假设']) {
      if (label === 'md' && expected === '没有收集到证据') { assert.ok(text.includes('（本次没有采纳任何因果假设）')); continue; }
      if (label === 'md' && expected === '没有可用接缝') continue;
      assert.ok(text.includes(expected), `${label} 因果空分支缺少 ${expected}`);
    }
  }
  assert.ok(htmlRenderCausal(causalResult).includes('假设1'));
  assert.equal(htmlRenderCausal({ ...baseResult(), causal: undefined } as any), '');
  assert.equal(mdRenderCausal({ ...baseResult(), causal: undefined } as any), '');
  snap('explore/html', htmlExplore);
  snap('explore/md', mdExplore);
  snap('explore/htmlEmpty', htmlEmpty);
  snap('explore/mdEmpty', mdEmpty);
  snap('explore/htmlError', htmlError);
  snap('explore/mdError', mdError);
  snap('explore/mdSkip', mdSkip);
  snap('explore/htmlCausal', htmlCausal);
  snap('explore/mdCausal', mdCausal);
  snap('explore/htmlCausalEmpty', htmlCausalEmpty);
  snap('explore/mdCausalEmpty', mdCausalEmpty);
});

test('运行级 partial（HTML/Markdown）：安全、共识、规格、例外、门禁、差异、联合与复核', () => {
  const result: any = baseResult();
  result.artifacts = {
    exceptionsJson: 'exc.json', specJson: 'spec.json', consensusJson: 'con.json',
    securityJson: 'sec.json', securitySarif: 'sec.sarif', sbomJson: 'sbom.json',
    adapterDiffJson: 'diff.json',
  };
  result.reviewExceptions = {
    enabled: true, status: 'applied', autoClose: true, reason: '例外说明', file: 'exceptions.yml',
    boundary: '例外边界',
    applied: [
      { unit: '场景1', code: 'C1', match: 'signature', approvedBy: '张三', expiresAt: '2027-01-01', id: 'id1' },
      { unit: '场景2', code: 'C2', approvedBy: '李四', expiresAt: '2027-02-01', id: 'id2' },
    ],
    ignored: [{ id: 'i1', reason: '忽略原因' }, { reason: '无 id 忽略' }],
  };
  result.spec = {
    enabled: true, status: 'pending', rulesHash: 'rh', approvedHash: 'ah',
    approvedBy: '审批人', approvedAt: '2026-01-01', expiresAt: '2027-01-01',
    baselineBinding: { screenshots: 2, verifiedScreenshots: 1, perf: 3, scenes: ['a', 'b'], perfRefs: ['p1'] },
    changedSections: ['s1', 's2'], reason: '规格原因', boundary: '规格边界',
  };
  result.consensus = {
    enabled: true, verdictImpact: 'needs_review', passed: 1, failed: 1, conflicts: 1, incomplete: 1,
    boundary: '共识边界', reasons: ['共识原因'],
    groups: [
      { id: 'g1', description: '描述', status: 'conflict', verdictImpact: 'needs_review',
        detectors: [
          { kind: 'rule', scene: 's1', ref: 'r1', status: 'pass', detail: 'd1' },
          { kind: 'vision', ref: 'r2', status: 'fail', detail: 'd2' },
          { kind: 'api', ref: 'r3', status: 'unknown', detail: 'd3' },
        ] },
      { id: 'g2', status: 'pass', verdictImpact: 'pass', detectors: [] },
    ],
  };
  result.security = {
    status: 'findings', mode: 'standard', verdictImpact: 'blocked', target: 'https://target',
    sandbox: { mode: 'none', available: false, reason: '无沙箱' },
    summary: { open: 1, accepted: 2, falsePositive: 3, scannerErrors: 1, requiredMissing: 1, critical: 1, high: 1, medium: 1, low: 1, info: 1 },
    reasons: ['安全原因'],
    scanners: [
      { id: 's1', status: 'error', required: true, findingCount: 0, durationMs: 10, reason: '扫描错误' },
      { id: 's2', status: 'findings', required: false, findingCount: 2, durationMs: 20, toolVersion: '1.0' },
      { id: 's3', status: 'skipped', required: false, findingCount: 0, durationMs: 0 },
      { id: 's4', status: 'ok', required: true, findingCount: 0, durationMs: 5 },
    ],
    findings: [
      { severity: 'critical', status: 'open', scanner: 's1', ruleId: 'R1', file: 'a.ts', line: 2, title: 't1', description: 'd1', evidence: 'ev', remediation: 'fix' },
      { severity: 'high', status: 'accepted', scanner: 's1', ruleId: 'R2', file: 'b.ts', title: 't2', description: 'd2' },
      { severity: 'medium', status: 'open', scanner: 's2', ruleId: 'R3', url: 'https://u', method: 'POST', title: 't3', description: 'd3', remediation: 'fix' },
      { severity: 'low', status: 'open', scanner: 's2', ruleId: 'R4', url: 'https://u2', title: 't4', description: 'd4' },
      { severity: 'info', status: 'false_positive', scanner: 's2', ruleId: 'R5', title: 't5', description: 'd5' },
    ],
    artifacts: { json: 'fallback.json', sarif: 'fallback.sarif', sbom: 'fallback.sbom' },
  };
  result.coverage = {
    passed: false,
    requiredScenes: ['s1'], missingScenes: ['s2'],
    requiredCheckTypes: ['t1'], missingCheckTypes: ['t2'],
    requiredStates: ['st1'], missingStates: ['st2'],
    notes: ['覆盖说明'],
  };
  result.risk = {
    passed: false, reasons: ['风险超限'],
    limits: { maxFailures: 1 },
    usage: { deterministicFailures: 2, unknown: 1, visualConflicts: 1, autonomousHighIssues: 1, chaosHighIssues: 1 },
  };
  result.adapterDiff = {
    reference: { runId: 'ref-1' },
    summary: { total: 5, same: 1, changed: 1, added: 1, removed: 1, noReference: 1, errors: 1 },
    items: [
      { kind: 'api', scene: 's1', name: 'n1', status: 'same', changes: [], afterArtifact: 'a1.json' },
      { kind: 'cli', scene: 's2', name: 'n2', status: 'changed', truncated: true,
        changes: Array.from({ length: 21 }, (_, index) => ({
          kind: index % 3 === 0 ? 'added' : index % 3 === 1 ? 'removed' : 'changed',
          path: `p${index}`, before: index === 0 ? undefined : `b${index}`, after: index === 1 ? undefined : `a${index}`,
        })),
      },
      { kind: 'embedded', scene: 's3', name: 'n3', status: 'error', error: '读取错误', changes: [] },
      { kind: 'api', scene: 's4', name: 'n4', status: 'added', changes: [] },
      { kind: 'api', scene: 's5', name: 'n5', status: 'removed', changes: [] },
      { kind: 'api', scene: 's6', name: 'n6', status: 'no_reference', changes: [] },
    ],
  };
  result.joint = {
    extracted: 2, extractionFailures: 1,
    scenarios: [
      {
        name: '联合', verdict: 'needs_review', startedAt: '2026-01-01', durationMs: 10, error: '执行错误',
        reasons: ['联合原因'],
        channels: [
          { name: 'web', adapter: { name: 'Web' }, type: 'web', verdict: 'pass', sceneNames: ['a', 'b'],
            extracts: [
              { name: 'x', status: 'ok', sensitive: false, value: 'v' },
              { name: 'y', status: 'ok', sensitive: false, value: { a: 1 } },
              { name: 'secret', status: 'ok', sensitive: true, value: 's' },
              { name: 'bad', status: 'failed' },
            ] },
          { name: 'api', adapter: { name: 'API' }, type: 'api', verdict: 'blocked', sceneNames: ['c'], extracts: [] },
        ],
        variables: { v1: 'text', v2: { n: 1 } },
        checks: [
          { id: 'c1', type: 't', status: 'pass', description: 'd|1', detail: 'ok' },
          { id: 'c2', type: 't', status: 'fail', description: 'd2' },
          { id: 'c3', type: 't', status: 'unknown', description: 'd3', detail: 'x' },
        ],
      },
      { name: '空联合', verdict: 'pass', startedAt: 't', durationMs: 1, channels: [], variables: {}, checks: [], reasons: [] },
    ],
  };
  result.review = {
    schema: 'eyeguard.review/1', project: 'p', type: 'web', unitCount: 2,
    passed: 1, needsReview: 1, blocked: 0, reviewRate: 0.5,
    clusters: [
      { code: 'C1', label: '原因1', category: 'checks', hits: 2, units: ['u1'], repeated: false,
        deterministicizable: true, suggestion: '建议1', samples: [], evidence: ['e1', 'e2', 'e3', 'e4'] },
      { code: 'C2', label: '原因2', category: 'vision', hits: 1, units: ['u1'], repeated: false,
        deterministicizable: false, samples: [], evidence: [] },
    ],
    top: ['C1', 'C2'], unmatchedHits: 1, unmatchedSamples: ['未知原因'], boundary: '复核边界',
  };

  const html = [
    htmlRenderReviewExceptions(result), htmlRenderSpec(result), htmlRenderConsensus(result),
    htmlRenderSecurity(result), htmlRenderGates(result), renderAdapterDiffSection(result),
    renderJointSection(result), htmlRenderReview(result),
  ].join('\n');
  const md = [
    mdRenderReviewExceptions(result), mdRenderSpec(result), mdRenderConsensus(result),
    mdRenderSecurity(result), mdRenderGates(result), mdRenderAdapterDiffs(result),
    mdRenderReview(result),
  ].join('\n');
  for (const expected of [
    '签名例外', '场景1', '例外说明', '验证规格审批', 'pending', 's1', 's2', '规格原因',
    '多检测器共识', '共识原因', '安全', 'critical', 'high', 'medium', 'low', 'info',
    '覆盖率', '风险预算', '风险超限', '适配器差异', 'ref-1',
  ]) {
    assert.ok(html.includes(expected), `html 运行级缺少：${expected}`);
    assert.ok(md.includes(expected), `md 运行级缺少：${expected}`);
  }
  for (const expected of [
    '自动关闭', '开启', '已关闭', '忽略', 'exceptions.yml', 'match=signature',
    '变更 section', '已批准哈希', '基线绑定', '截图 2 个', '性能 3 个',
    '门禁 needs_review', '冲突', '扫描器', '安全发现', '证据：ev',
    'api', 'CLI', '协议帧', '新增', '移除', '修改', '读取失败',
    '其余 1 处变化见 JSON', '差异内容超过展示上限',
    '多适配器联合场景', '已脱敏', '提取变量', '联合检查',
    '人工复核归因', '可自动化建议', '未归因原因 1 条', '复核边界',
    '证据（前 3）', '共 4 条',
  ]) assert.ok(html.includes(expected), `html 运行级缺少：${expected}`);
  for (const expected of [
    '例外文件', '说明：例外说明', '已关闭：', 'match=signature',
    '验证规格审批（L3-3）', '已批准', '基线绑定', '截图场景', '性能基线',
    '门禁影响：needs_review', '扫描器',
    '其余 1 处变化见 JSON', '差异内容超过展示上限',
    'Top 原因', '可自动化建议', '未归因原因 1 条', '共 4 条', '复核边界',
  ]) assert.ok(md.includes(expected), `md 运行级缺少：${expected}`);

  // 空分支与离散枚举
  const empty: any = baseResult();
  assert.equal(htmlRenderReviewExceptions(empty), '');
  assert.equal(htmlRenderSpec(empty), '');
  assert.equal(htmlRenderConsensus(empty), '');
  assert.equal(htmlRenderSecurity(empty), '');
  assert.equal(renderAdapterDiffSection(empty), '');
  assert.equal(renderJointSection(empty), '');
  assert.equal(mdRenderReviewExceptions(empty), '');
  assert.equal(mdRenderSpec(empty), '');
  assert.equal(mdRenderConsensus(empty), '');
  assert.equal(mdRenderSecurity(empty), '');
  assert.equal(mdRenderAdapterDiffs(empty), '');
  assert.equal(mdRenderReview(empty), '');

  const emptyGates = { ...empty, risk: { ...empty.risk, limits: { max: undefined } } };
  assert.ok(htmlRenderGates(emptyGates).includes('未配置覆盖率要求。'));
  assert.ok(htmlRenderGates(emptyGates).includes('未配置预算上限（仅统计）'));
  assert.ok(htmlRenderGates(emptyGates).includes('未配置（仅记录）'));
  assert.ok(htmlRenderGates(emptyGates).includes('仅统计'));
  assert.ok(htmlRenderGates({ ...empty, coverage: { ...empty.coverage, requiredScenes: ['x'], passed: true }, risk: { ...empty.risk, limits: { m: 1 }, passed: true } }).includes('通过'));
  assert.ok(mdRenderGates(emptyGates).includes('未配置（仅记录）'));
  assert.ok(mdRenderGates(emptyGates).includes('未配置上限（仅统计）'));
  assert.ok(mdRenderGates({ ...empty, risk: { ...empty.risk, limits: { m: 1 }, passed: true, usage: { ...empty.risk.usage, autonomousHighIssues: 1, chaosHighIssues: 2 } } }).includes('自主发现高严重度 1 / 混沌发现高严重度 2'));
  assert.ok(mdRenderGates({ ...empty, coverage: { ...empty.coverage, requiredScenes: ['a'], missingScenes: ['b'], requiredCheckTypes: ['c'], missingCheckTypes: ['d'], requiredStates: ['e'], missingStates: ['f'], notes: ['n'] } }).includes('缺少：f'));

  // 空项适配器差异与无参考
  const emptyDiff: any = clone(empty);
  emptyDiff.adapterDiff = {
    reference: {}, summary: { total: 0, same: 0, changed: 0, added: 0, removed: 0, noReference: 0, errors: 0 }, items: [],
  };
  assert.ok(htmlRenderGates(empty).includes('未配置覆盖率要求。'));
  assert.ok(renderAdapterDiffSection(emptyDiff).includes('没有可比较的证据。'));
  assert.ok(mdRenderAdapterDiffs(emptyDiff).includes('无（首次运行或没有同项目同类型记录）'));
  assert.ok(mdRenderAdapterDiffs(emptyDiff).includes('（没有可比较的 API、CLI 或协议帧证据）'));

  // 反向枚举：无效、关闭、未启用、空列表
  const alt: any = clone(result);
  alt.reviewExceptions = {
    enabled: true, status: 'invalid', autoClose: false, boundary: 'b',
    applied: [], ignored: [],
  };
  alt.spec = {
    enabled: true, status: 'approved', changedSections: [], boundary: 'b',
  };
  alt.consensus = {
    enabled: true, verdictImpact: 'pass', passed: 0, failed: 0, conflicts: 0, incomplete: 0,
    boundary: 'b', reasons: [], groups: [],
  };
  alt.security = {
    ...alt.security, verdictImpact: 'pass', target: undefined, sandbox: { mode: 'none', available: true },
    reasons: [], scanners: [{ id: 's', status: 'ok', required: false, findingCount: 0, durationMs: 0 }],
    findings: [],
    artifacts: { json: 'j', sarif: 's' },
  };
  alt.spec.baselineBinding = undefined;
  alt.adapterDiff = {
    reference: {}, summary: { total: 0, same: 0, changed: 0, added: 0, removed: 0, noReference: 0, errors: 0 }, items: [],
  };
  const altHtml = [
    htmlRenderReviewExceptions(alt), htmlRenderSpec(alt), htmlRenderConsensus(alt),
    htmlRenderSecurity(alt), htmlRenderGates({ ...alt, coverage: { ...alt.coverage, requiredScenes: [], requiredCheckTypes: [], requiredStates: [] }, risk: { ...alt.risk, limits: {} } }),
    renderAdapterDiffSection(alt),
  ].join('\n');
  assert.ok(altHtml.includes('关闭（只审计）'));
  assert.ok(altHtml.includes('未指定动态目标'));
  assert.ok(altHtml.includes('仅配置') || altHtml.includes('未配置'));
  assert.ok(mdRenderSpec(alt).includes('（规则与已批准规格一致）'));
  assert.ok(mdRenderSpec(alt).includes('规则哈希：-'));
  assert.ok(mdRenderConsensus({ ...alt, consensus: { ...alt.consensus, enabled: false } }) === '');
  assert.ok(mdRenderSecurity({ ...alt, security: { ...alt.security, target: undefined, sandbox: { mode: 'none', available: true } } }).includes('未指定动态目标'));
  assert.ok(mdRenderSecurity({ ...alt, artifacts: {}, security: { ...alt.security, target: undefined, sandbox: { mode: 'none', available: true }, artifacts: { json: 'j', sarif: 's' } } }).includes('JSON：`j`'));
  assert.ok(!mdRenderSecurity({ ...alt, security: undefined }).includes('安全'));

  const blocked: any = clone(result);
  blocked.consensus.verdictImpact = 'blocked';
  blocked.security.verdictImpact = 'blocked';
  assert.ok(htmlRenderConsensus(blocked).includes('门禁 blocked'));
  assert.ok(htmlRenderSecurity(blocked).includes('门禁 blocked'));
  assert.ok(mdRenderConsensus(blocked).includes('门禁影响：blocked'));
  const altMd = [
    mdRenderReviewExceptions(alt), mdRenderSpec(alt), mdRenderConsensus(alt),
    mdRenderSecurity(alt), mdRenderGates({ ...alt, coverage: { ...alt.coverage, requiredScenes: [], requiredCheckTypes: [], requiredStates: [] }, risk: { ...alt.risk, limits: {} } }),
    mdRenderAdapterDiffs(alt), mdRenderReview(alt),
  ].join('\n');
  snap('run/html', html);
  snap('run/md', md);
  snap('run/altHtml', altHtml);
  snap('run/altMd', altMd);
  snap('run/emptyGatesHtml', htmlRenderGates(emptyGates));
  snap('run/emptyGatesMd', mdRenderGates(emptyGates));
});

test('场景级 partial（HTML/Markdown）：桌面、采集、差异、证据、适配器、视觉、评审、录屏与探针', () => {
  const baseScene: any = {
    name: '场景', verdict: 'needs_review', reasons: ['原因'], startedAt: 't', durationMs: 5,
    checks: [], actions: [], screenshots: [], currentImage: undefined,
    capture: { consoleErrors: [], pageErrors: [], networkFailures: [], warnings: [] },
    baseline: { status: 'missing' }, diff: { status: 'not_applicable' },
  };
  assert.ok(htmlRenderChecks(baseScene).includes('本场景没有检查项。'));
  assert.equal(mdRenderChecks(baseScene), '（无检查项）');
  assert.ok(htmlRenderChecks({ ...baseScene, checks: [
    { id: 'c1', type: 't', status: 'pass', description: 'd', detail: 'detail' },
    { id: 'c2', type: 't', status: 'unknown', description: 'd2' },
  ] }).includes('detail'));
  assert.ok(mdRenderChecks({ ...baseScene, checks: [
    { id: 'c1', source: 's', type: 't', status: 'pass', description: 'd|1', detail: 'a\nb' },
  ] }).includes('d\\|1'));
  assert.ok(renderActions(baseScene).includes('无动作。'));

  // 桌面与采集
  const desktop: any = {
    window: { title: '窗口', className: 'cls', bounds: { x: 1, y: 2, width: 3, height: 4 }, enabled: true },
    process: { name: '进程', pid: 9, alive: true, responding: true },
    controls: [
      { name: '按钮', type: 'Button', enabled: true, offscreen: false, bounds: { x: 0, y: 0, width: 10, height: 20 }, patterns: ['Invoke', 'Value', 'Range', 'Extra'] },
      { name: '', type: 'Text', enabled: false, offscreen: true, bounds: { x: 1, y: 1, width: 2, height: 2 }, patterns: [] },
    ],
    logs: [
      { path: 'a.log', text: 'abc', truncated: true },
      { path: 'b.log', error: '读取失败' },
    ],
    snapshot: 'desktop.json',
    attempts: [
      { ok: false, attempt: 1, code: 'timeout', durationMs: 10 },
      { ok: false, attempt: 2, durationMs: 5 },
      { ok: true, attempt: 3 },
    ],
  };
  const sceneDesktop: any = { ...baseScene, desktop };
  const htmlDesktop = renderDesktop(sceneDesktop);
  assert.ok(htmlDesktop.includes('重试：第 1 次 timeout（10ms）；第 2 次 失败（5ms）'));
  assert.ok(htmlDesktop.includes('Invoke、Value、Range'));
  assert.ok(htmlDesktop.includes('已截断'));
  assert.ok(htmlDesktop.includes('读取失败'));
  assert.ok(renderDesktop({ ...baseScene, desktop: undefined }).includes('没有桌面快照'));
  assert.ok(mdRenderDesktop(sceneDesktop).includes('类名 cls'));
  assert.ok(mdRenderDesktop({ ...baseScene, desktop: { ...desktop, controls: Array.from({ length: 41 }, (_, index) => desktop.controls[0]) } }).includes('其余 1 个控件见快照'));
  assert.ok(mdRenderDesktop({ ...baseScene, desktop: { ...desktop, controls: [], logs: [], attempts: [] } }).includes('重试') === false);
  assert.ok(mdRenderDesktop({ ...baseScene, desktop: undefined }).includes('没有桌面快照'));

  const captureScene: any = {
    ...baseScene,
    capture: {
      consoleErrors: [{ text: 'console', location: 'line1' }, { text: 'console2' }],
      pageErrors: [{ text: 'page' }],
      networkFailures: [{ status: 404, url: '/a' }, { errorText: 'err', url: '/b' }, { url: '/c' }],
      warnings: ['warn'],
    },
  };
  for (const text of [renderCapture(captureScene), mdRenderCapture(captureScene)]) {
    for (const expected of ['console', 'page', '404', '/a', 'err', '/b', '失败', 'warn']) {
      assert.ok(text.includes(expected), `采集缺少 ${expected}`);
    }
  }
  assert.ok(renderCapture(baseScene).includes('未捕获控制台错误'));
  assert.ok(mdRenderCapture(baseScene).includes('控制台错误：0 条'));
  assert.ok(renderCapture({ ...baseScene, desktop }).includes('窗口'));
  assert.ok(renderCapture({ ...baseScene, requests: [] }).includes('不采集浏览器控制台'));
  assert.ok(mdRenderCapture({ ...baseScene, requests: [] }).includes('不采集浏览器控制台'));

  // 三图对比、差异与证据
  const gallery = renderGallery({ ...baseScene, currentImage: 'c.png', diff: { baselineImage: 'b.png', diffImage: 'd.png' } });
  assert.ok(gallery.includes('b.png') && gallery.includes('c.png') && gallery.includes('d.png'));
  assert.ok(renderGallery(baseScene).includes('无基线图'));
  const diffFull: any = {
    ...baseScene,
    baseline: { status: 'approved', approvedAt: '2026-01-01', approvedBy: '审批人', message: '基线说明',
      drift: { status: 'alert', consecutive: 2, ratios: [0.1, 0.2], threshold: 0.3 } },
    diff: { status: 'compared', ratio: 0.1, threshold: 0.2, diffPixels: 1, totalPixels: 2, ignoredPixels: 3, message: '差异说明' },
    currentImage: 'c.png', screenshots: ['c.png', 's1.png', 's2.png'],
  };
  const mdDiff = renderDiff(diffFull);
  for (const expected of ['批准于 2026-01-01', '基线说明', '像素差异', '差异像素', '忽略像素', '基线漂移告警', '10.000%']) assert.ok(mdDiff.includes(expected));
  assert.ok(renderDiff({ ...baseScene, baseline: { status: 'not_applicable' }, diff: { status: 'not_applicable', message: '不适用说明' } }).includes('不适用'));
  assert.ok(renderDiff({ ...baseScene, baseline: { status: 'candidate', drift: { status: 'warn', consecutive: 1, ratios: [], threshold: 0.1 } }, diff: { status: 'error', message: '错误' } }).includes('基线漂移提示'));
  assert.ok(renderDiff({ ...baseScene, baseline: { status: 'candidate' }, diff: { status: 'error' } }).includes('差异比对：error'));
  assert.ok(renderEvidence(diffFull).includes('s1.png') && renderEvidence(diffFull).includes('s2.png'));
  assert.ok(renderEvidence(baseScene).includes('无截图证据'));
  assert.ok(mdRenderChecks(diffFull) === '（无检查项）');

  // 适配器证据（HTML/MD）
  const adapterScene: any = {
    ...baseScene,
    requests: [{ index: 1, name: 'req', method: 'GET', url: 'https://u', ok: true, status: 200, latencyMs: 5, artifact: 'req.json' },
      { index: 2, name: 'req2', method: 'POST', url: 'https://u2', ok: false, error: 'boom', latencyMs: 6, artifact: 'req2.json' },
      { index: 3, name: 'req3', method: 'GET', url: 'https://u3', ok: false, latencyMs: 7, artifact: 'req3.json' }],
    executions: [{ index: 1, name: 'cli', command: 'cmd', exitCode: 0, signal: 'SIGTERM', durationMs: 3, changedFiles: ['a', 'b'], artifact: 'exec.json' },
      { index: 2, name: 'cli2', command: 'cmd2', exitCode: undefined, durationMs: 4, changedFiles: [], artifact: 'exec2.json' }],
    libraryRuns: [{ index: 1, name: 'lib', command: 'c', exitCode: 0, durationMs: 2, report: { ok: true }, artifact: 'lib.json' },
      { index: 2, name: 'lib2', command: 'c2', exitCode: 1, durationMs: 3, reportError: '解析失败', artifact: 'lib2.json' },
      { index: 3, name: 'lib3', command: 'c3', exitCode: 2, durationMs: 4, artifact: 'lib3.json' }],
    perfLoads: [{ index: 1, name: 'load', method: 'GET', url: 'https://load', total: 10, failure: 1, errorRate: 0.1, rps: 2, p50Ms: 1, p95Ms: 2, p99Ms: 3, artifact: 'load.json',
      baseline: { status: 'regressed', regressions: ['p95'], baseline: { p95Ms: 1 }, current: { p95Ms: 2 }, tolerancePct: 5, artifact: 'base.json' } },
    { index: 2, name: 'load2', method: 'GET', url: 'u', total: 1, failure: 0, errorRate: 0, rps: 1, p50Ms: 1, p95Ms: 1, p99Ms: 1, artifact: 'load2.json' }],
    embedded: {
      mode: 'tcp', transport: 'serial', summary: '摘要', artifact: 'emb.json',
      frames: [{ index: 1, name: 'f1', sent: 'AA', status: 'ok', rttMs: 5, expectWithinMs: 10, artifact: 'f1.json' },
        { index: 2, name: 'f2', sent: 'BB', status: 'timeout', error: '超时', artifact: 'f2.json' }],
      logs: [{ path: 'log', text: 'abc', truncated: true }, { path: 'log2', error: 'err' }],
      hil: { controlUrl: 'http://hil', reliability: 'high', timing: { count: 1, minRttMs: 1, p50RttMs: 2, p95RttMs: 3, maxRttMs: 4, jitterMs: 5 },
        actions: [{ index: 1, kind: 'power', name: '掉电', status: 'ok', httpStatus: 200, durationMs: 6, artifact: 'a1.json', frame: { status: 'ok', rttMs: 7 } },
          { index: 2, kind: 'firmware', name: '固件', status: 'fail', error: '失败', durationMs: 8, artifact: 'a2.json' },
          { index: 3, kind: 'power', name: '掉电2', status: 'ok', durationMs: 9, artifact: 'a3.json', frame: { status: 'ok' } }] },
    },
  };
  const htmlAdapter = htmlRenderAdapterEvidence(adapterScene);
  const mdAdapter = mdRenderAdapterEvidence(adapterScene);
  for (const [text, label] of [[htmlAdapter, 'html'], [mdAdapter, 'md']] as const) {
    for (const expected of ['API 请求序列', 'CLI 执行序列', '库测试运行序列', '性能压测序列', '嵌入式证据', 'HIL 控制与时序',
      'req', 'boom', 'SIGTERM', '解析失败', 'p95', 'base.json', 'f1', 'timeout', 'a1', '失败', '3 字符']) {
      assert.ok(text.includes(expected), `${label} 适配器证据缺少 ${expected}`);
    }
  }
  assert.ok(htmlRenderAdapterEvidence(baseScene).includes('无请求或执行记录'));
  assert.ok(mdRenderAdapterEvidence(baseScene).includes('无请求或执行记录'));
  assert.ok(mdRenderAdapterEvidence({ ...baseScene, perfLoads: [
    { ...adapterScene.perfLoads[0], metricError: '指标失败' },
    { ...adapterScene.perfLoads[1], metricError: '指标失败2' },
  ] }).includes('指标端点失败'));

  // 视觉
  const visionScene: any = {
    ...baseScene,
    vision: {
      status: 'evaluated',
      outputs: [
        { provider: 'p1', model: 'm1', status: 'ok', cached: true, attempts: 1, durationMs: 5, usage: { inputTokens: 1, outputTokens: 2 }, costUsd: 0.1 },
        { provider: 'p2', model: 'm2', status: 'fail', error: '模型错误', cached: false, attempts: 2, durationMs: 6 },
      ],
      votes: [
        { checkId: 'v1', description: '视觉', conflict: true, reason: '视觉原因', verdict: 'pass',
          providerVerdicts: [{ provider: 'p1', verdict: 'pass', confidence: 0.9 }, { provider: 'p2', verdict: 'fail' }],
          issues: [{ severity: 'high', type: 'type', description: '问题', evidenceRegion: '区域', suggestion: '建议' }] },
        { checkId: 'v2', description: '视觉2', conflict: false, reason: '原因2', verdict: 'unknown', providerVerdicts: [], issues: [] },
      ],
    },
  };
  const htmlVision = htmlRenderVision(visionScene);
  const mdVision = mdRenderVision(visionScene);
  for (const [text, label] of [[htmlVision, 'html'], [mdVision, 'md']] as const) {
    for (const expected of ['p1', 'm1', 'p2', 'v1', '视觉原因', '冲突', '问题', '建议', '模型错误']) {
      assert.ok(text.includes(expected), `${label} 视觉缺少 ${expected}`);
    }
  }
  assert.ok(htmlVision.includes('命中'));
  assert.ok(htmlVision.includes('未命中'));
  assert.ok(htmlVision.includes('tokens'));
  assert.ok(htmlRenderVision(baseScene).includes('没有视觉检查项'));
  assert.ok(htmlRenderVision({ ...baseScene, vision: { status: 'failed', reason: '模型不可用' } }).includes('模型不可用'));
  assert.ok(mdRenderVision(baseScene).includes('没有视觉检查项'));
  assert.ok(mdRenderVision({ ...baseScene, vision: { status: 'failed' } }).includes('- 状态：failed'));
  assert.ok(htmlRenderVision({ ...visionScene, vision: { ...visionScene.vision, votes: [{ ...visionScene.vision.votes[0], issues: [] }] } }).includes('没有视觉缺陷记录'));

  // 界面评审
  const criticScene: any = {
    ...baseScene,
    critic: {
      status: 'evaluated', reason: '评审原因', providers: ['p1'], conflict: true, tokens: 10, costUsd: 0.2,
      artifact: 'critic.json', ruleScore: 4, layoutScore: 3, aestheticScore: 2, scoreGap: 1, ruleIssues: [1],
      outputs: [{ provider: 'p1', model: 'm1', layoutScore: 3, aestheticScore: 2, confidence: 0.8, status: 'ok', cached: true, usage: { inputTokens: 1, outputTokens: 2 }, costUsd: 0.1 },
        { provider: 'p2', model: 'm2', status: 'fail', error: '失败', cached: false }],
      issues: [{ source: 'rule', type: 'type', severity: 'high', description: '问题', suggestion: '建议' },
        { source: 'model', type: 't2', severity: 'low', description: '问题2' }],
    },
  };
  const htmlCritic = htmlRenderCritic(criticScene);
  const mdCritic = mdRenderCritic(criticScene);
  for (const [text, label] of [[htmlCritic, 'html'], [mdCritic, 'md']] as const) {
    for (const expected of ['已完成', '评审原因', 'p1', '规则', '模型', '问题', '建议', '冲突']) {
      assert.ok(text.includes(expected), `${label} 评审缺少 ${expected}`);
    }
  }
  assert.ok(htmlCritic.includes('m1'));
  assert.ok(htmlCritic.includes('命中'));
  assert.ok(htmlCritic.includes('未命中'));
  for (const [status, expected] of [
    ['rules_only', '仅规则层'], ['all_failed', '模型全部失败'], ['no_screenshot', '无截图'], ['error', '内部错误'],
  ] as const) {
    assert.ok(htmlRenderCritic({ ...baseScene, critic: { ...criticScene.critic, status } }).includes(expected));
    assert.ok(mdRenderCritic({ ...baseScene, critic: { ...criticScene.critic, status } }).includes(expected));
  }
  assert.ok(htmlRenderCritic(baseScene).includes('未启用界面评审'));
  assert.ok(htmlRenderCritic({ ...baseScene, critic: { status: 'disabled' } }).includes('界面评审未启用'));
  assert.ok(mdRenderCritic(baseScene).includes('未启用界面评审'));
  assert.ok(mdRenderCritic({ ...baseScene, critic: { status: 'disabled' } }).includes('界面评审未启用'));
  assert.ok(htmlRenderCritic({ ...baseScene, critic: { ...criticScene.critic, outputs: [], issues: [] } }).includes('没有评分模型输出'));
  assert.ok(mdRenderCritic({ ...baseScene, critic: { ...criticScene.critic, outputs: [], issues: [], ruleScore: undefined, layoutScore: undefined, aestheticScore: undefined } }).includes('结论上限'));

  // 录屏、帧间、探针与游历
  const heavy: any = {
    ...baseScene,
    recording: { status: 'recorded', video: 'video.webm', warning: '警告', keyframes: ['k1'] },
    temporal: { summary: '帧间摘要', reason: '帧间原因', anomalies: [{ severity: 'high', description: '高异常' }, { severity: 'low', description: '低异常' }],
      samples: [{ frames: [{ index: 1, image: 'f1.png', timestampMs: 10 }], anomalies: [{ severity: 'high', description: '高异常' }, { severity: 'low', description: '样本异常' }] }], artifact: 'temporal.json' },
    visualTimeline: { summary: '时序摘要', reason: '时序原因', anomalies: [{ severity: 'high', description: '时序异常' }], artifact: 'timeline.json' },
    videoEvidence: { clips: [{ id: 'clip1', video: 'clip.mp4', source: 'timeline', timelineRun: 'run', frameIndex: 2, startMs: 1000, durationMs: 500, anomalies: [{ kind: 'visual', severity: 'high', frameIndex: 2, atMs: 1500 }] }],
      warning: '视频警告', sheetFrames: [{ tile: 1, source: 'replay', timelineRun: 'run2', frameIndex: 3, atMs: 2000 }], contactSheet: 'sheet.png', artifact: 'clips.json' },
    temporalVlmAdvisory: { status: 'ok', reason: '模型原因', note: '定位说明', artifact: 'advisory.json',
      providers: [{ provider: 'p1', model: 'm1', status: 'ok', summary: '观察', issues: [{ severity: 'warn', description: '问题', evidenceRegion: '区域' }] },
        { provider: 'p2', model: 'm2', status: 'error', error: '调用失败' }] },
    probeSeries: { summary: '探针摘要', reason: '探针原因', anomalies: [{ severity: 'high', description: '探针异常' }], artifact: 'series.json' },
    replayConsistency: { summary: '重放摘要', reason: '重放原因', anomalies: [{ severity: 'high', description: '重放异常' }], artifact: 'replay.json' },
    scriptedCheck: { summary: '剧本摘要', reason: '剧本原因', failed: 1, errored: 1,
      expectations: [{ status: 'pass', description: '通过' }, { status: 'fail', description: '失败', detail: '细节' }, { status: 'error', description: '错误' }],
      anomalies: [{ severity: 'high', description: '剧本异常' }], artifact: 'scripted.json' },
    probes: [
      { name: 'probe1', status: 'sampled', summary: '摘要', engine: { name: '桥', bridge: 'verified', warnings: ['桥警告'] }, artifact: 'p1.json', preview: 'preview' },
      { name: 'probe2', status: 'failed', error: '探针失败' },
      { name: 'probe3', status: 'failed' },
    ],
    traversals: [
      { dimension: '3d', mode: 'vlm', status: 'completed', summary: '3D VLM', steps: [1], visited: 2, coverage: 0.5, artifact: 't1.json',
        vlm: { goal: '目标', provider: 'p', model: 'm', calls: 1, errors: 0, inputTokens: 1, outputTokens: 2, costUsd: 0.1,
          decisions: [{ index: 1, done: true, ok: true, target: 't', thought: '思考', screenshot: 'd1.png' },
            { index: 2, ok: true, target: 't2', route: ['a', 'b'], hops: 2, thought: '思考2' },
            { index: 3, ok: true, target: 't3', thought: '思考3' },
            { index: 4, ok: false, thought: '思考4' },
            { index: 5, ok: false, target: 't5', error: '错误', thought: '思考5' }] },
        findings: [{ severity: 'high', kind: 'k', description: '发现', screenshot: 'fs.png' }, { severity: 'low', kind: 'k2', description: '发现2' }] },
      { dimension: '3d', mode: 'path', pathName: 'path1', status: 'failed', summary: '3D 路径', steps: [], visited: 0, coverage: 0,
        vlm: { goal: 'g', provider: 'p', model: 'm', calls: 0, errors: 0, inputTokens: 0, outputTokens: 0, decisions: [] }, findings: [] },
      { dimension: '3d', mode: 'random', pathName: 'p', status: 'completed', summary: '3D 随机', steps: [], visited: 0, coverage: 1, findings: [] },
      { dimension: '2d', mode: 'path', pathName: 'p2', status: 'completed', summary: '2D 路径', steps: [], visited: 0, coverage: 1, findings: [] },
      { dimension: '2d', mode: 'random', status: 'completed', summary: '2D 随机', steps: [], visited: 0, coverage: 1, findings: [] },
    ],
  };
  const htmlHeavy = htmlRenderRecordingAndTemporal(heavy);
  const mdHeavy = mdRenderRecordingAndTemporal(heavy);
  for (const [text, label] of [[htmlHeavy, 'html'], [mdHeavy, 'md']] as const) {
    for (const expected of ['video.webm', '关键帧', '帧间摘要', '高异常', '时序摘要', '视频证据', 'clip.mp4', '视频警告',
      '拼图', 'clips.json', '时序模型观察', '模型原因', '调用失败', '探针序列', '探针摘要', '重放一致性', '重放摘要',
      '剧本断言', '剧本摘要', '帧间原因', '时序原因', '重放原因', '剧本原因']) {
      assert.ok(text.includes(expected), `${label} 录屏/帧间缺少 ${expected}`);
    }
  }
  assert.ok(htmlRenderRecordingAndTemporal({ ...baseScene, recording: { status: 'error', reason: '录屏失败' }, temporal: undefined }).includes('录屏失败'));
  assert.ok(mdRenderRecordingAndTemporal({ ...baseScene, recording: { status: 'error' } }).includes('录屏失败：未知原因'));
  assert.ok(htmlRenderRecordingAndTemporal({ ...baseScene, recording: { status: 'recorded' } }).includes('录屏失败'));
  assert.ok(htmlRenderRecordingAndTemporal({ ...baseScene, videoEvidence: { clips: [], warning: '仅警告', sheetFrames: [] } }).includes('仅警告'));
  assert.ok(mdRenderRecordingAndTemporal({ ...baseScene, videoEvidence: { clips: [], warning: '仅警告', sheetFrames: [] } }).includes('仅警告'));
  assert.ok(htmlRenderRecordingAndTemporal({ ...baseScene, temporalVlmAdvisory: { status: 'failed', reason: '模型原因', note: 'note', providers: [{ provider: 'p', model: 'm', status: 'ok', issues: [] }] } }).includes('（无观察结论）'));
  assert.ok(htmlRenderRecordingAndTemporal({ ...baseScene, scriptedCheck: { summary: 's', failed: 0, errored: 0, expectations: [{ status: 'pass', description: 'ok' }], anomalies: [] } }).includes('剧本断言'));
  assert.ok(htmlRenderRecordingAndTemporal({ ...baseScene, temporal: { ...heavy.temporal, samples: [], anomalies: [] } }).includes('帧间检查'));
  assert.ok(htmlRenderRecordingAndTemporal(baseScene).includes('本场景未开启录屏或帧间检查'));
  assert.ok(mdRenderRecordingAndTemporal(baseScene).includes('本场景未开启录屏或帧间检查'));

  const htmlProbe = htmlRenderProbesAndTraversals(heavy);
  const mdProbe = mdRenderProbesAndTraversals(heavy);
  for (const [text, label] of [[htmlProbe, 'html'], [mdProbe, 'md']] as const) {
    for (const expected of ['probe1', '桥提示', 'probe2', '探针失败', '导航网格随机游历',
      '脚本路径', '随机游历', '决策 1', '结束探索', '目标 t2', '目标 t3', '失败', '发现', 't1.json']) {
      assert.ok(text.includes(expected), `${label} 探针/游历缺少 ${expected}`);
    }
  }
  assert.ok(htmlProbe.includes('VLM 目标驱动游历'));
  assert.ok(htmlProbe.includes('导航网格路径'));
  assert.ok(mdProbe.includes('3D VLM 目标驱动游历'));
  assert.ok(mdProbe.includes('3D 导航网格路径'));
  assert.ok(mdProbe.includes('预览'));
  assert.ok(htmlRenderProbesAndTraversals(baseScene).includes('没有探针或游历数据'));
  assert.ok(mdRenderProbesAndTraversals(baseScene).includes('没有探针或游历数据'));
  assert.ok(htmlRenderProbesAndTraversals({ ...baseScene, probes: [{ name: 'p', status: 'sampled', summary: '摘要' }] }).includes('摘要'));
  assert.ok(mdRenderProbesAndTraversals({ ...baseScene, traversals: [{ dimension: '3d', mode: 'vlm', status: 'completed', summary: 's', steps: [], visited: 0, coverage: 0, findings: [],
    vlm: { goal: 'g', provider: 'p', model: 'm', calls: 0, errors: 0, inputTokens: 0, outputTokens: 0, decisions: [] } }] }).includes('3D VLM'));
  assert.ok(htmlRenderProbesAndTraversals({ ...baseScene, traversals: [{ dimension: '3d', mode: 'vlm', status: 'completed', summary: 's', steps: [], visited: 0, coverage: 0, findings: [],
    vlm: { goal: 'g', provider: 'p', model: 'm', calls: 0, errors: 0, inputTokens: 0, outputTokens: 0, decisions: [] } }] }).includes('VLM 目标驱动游历'));
  snap('scene/checksHtml', htmlRenderChecks(baseScene) + htmlRenderChecks({ ...baseScene, checks: [
    { id: 'c1', type: 't', status: 'pass', description: 'd', detail: 'detail' },
    { id: 'c2', type: 't', status: 'unknown', description: 'd2' },
  ] }));
  snap('scene/checksMd', mdRenderChecks(baseScene) + mdRenderChecks({ ...baseScene, checks: [
    { id: 'c1', source: 's', type: 't', status: 'pass', description: 'd|1', detail: 'a\nb' },
  ] }));
  snap('scene/actionsHtml', renderActions(baseScene) + renderActions({ ...baseScene, actions: [
    { index: 1, action: '点击', ok: true, durationMs: 2 },
    { index: 2, action: '失败', ok: false, durationMs: 3, error: '错误' },
  ] }));
  snap('scene/gallery', gallery + renderGallery(baseScene));
  snap('scene/desktopHtml', htmlDesktop + renderDesktop({ ...baseScene, desktop: undefined }));
  snap('scene/desktopMd', mdRenderDesktop(sceneDesktop) + mdRenderDesktop({ ...baseScene, desktop: { ...desktop, controls: Array.from({ length: 41 }, () => desktop.controls[0]) } }) + mdRenderDesktop({ ...baseScene, desktop: { ...desktop, controls: [], logs: [], attempts: [] } }) + mdRenderDesktop({ ...baseScene, desktop: undefined }));
  snap('scene/captureHtml', renderCapture(captureScene) + renderCapture(baseScene) + renderCapture({ ...baseScene, desktop }) + renderCapture({ ...baseScene, requests: [] }));
  snap('scene/captureMd', mdRenderCapture(captureScene) + mdRenderCapture(baseScene) + mdRenderCapture({ ...baseScene, requests: [] }));
  snap('scene/diffMd', mdDiff + renderDiff(diffFull) + renderDiff({ ...baseScene, baseline: { status: 'not_applicable' }, diff: { status: 'not_applicable', message: '不适用说明' } }) + renderDiff({ ...baseScene, baseline: { status: 'candidate', drift: { status: 'warn', consecutive: 1, ratios: [], threshold: 0.1 } }, diff: { status: 'error', message: '错误' } }) + renderDiff({ ...baseScene, baseline: { status: 'candidate' }, diff: { status: 'error' } }));
  snap('scene/evidence', renderEvidence(diffFull) + renderEvidence(baseScene));
  snap('scene/adapterHtml', htmlAdapter + htmlRenderAdapterEvidence(baseScene));
  snap('scene/adapterMd', mdAdapter + mdRenderAdapterEvidence(baseScene) + mdRenderAdapterEvidence({ ...baseScene, perfLoads: [
    { ...adapterScene.perfLoads[0], metricError: '指标失败' },
    { ...adapterScene.perfLoads[1], metricError: '指标失败2' },
  ] }));
  snap('scene/visionHtml', htmlVision + htmlRenderVision(baseScene) + htmlRenderVision({ ...baseScene, vision: { status: 'failed', reason: '模型不可用' } }) + htmlRenderVision({ ...visionScene, vision: { ...visionScene.vision, votes: [{ ...visionScene.vision.votes[0], issues: [] }] } }));
  snap('scene/visionMd', mdVision + mdRenderVision(baseScene) + mdRenderVision({ ...baseScene, vision: { status: 'failed' } }));
  snap('scene/criticHtml', htmlCritic + htmlRenderCritic(baseScene) + htmlRenderCritic({ ...baseScene, critic: { status: 'disabled' } }) + htmlRenderCritic({ ...baseScene, critic: { ...criticScene.critic, outputs: [], issues: [] } }));
  snap('scene/criticMd', mdCritic + mdRenderCritic(baseScene) + mdRenderCritic({ ...baseScene, critic: { status: 'disabled' } }) + mdRenderCritic({ ...baseScene, critic: { ...criticScene.critic, outputs: [], issues: [], ruleScore: undefined, layoutScore: undefined, aestheticScore: undefined } }));
  snap('scene/criticStatuses', ['rules_only', 'all_failed', 'no_screenshot', 'error'].map((status) => htmlRenderCritic({ ...baseScene, critic: { ...criticScene.critic, status } }) + mdRenderCritic({ ...baseScene, critic: { ...criticScene.critic, status } })).join('\n'));
  snap('scene/heavyHtml', htmlHeavy);
  snap('scene/heavyMd', mdHeavy);
  snap('scene/heavyVariantsHtml', [
    htmlRenderRecordingAndTemporal({ ...baseScene, recording: { status: 'error', reason: '录屏失败' }, temporal: undefined }),
    htmlRenderRecordingAndTemporal({ ...baseScene, recording: { status: 'recorded' } }),
    htmlRenderRecordingAndTemporal({ ...baseScene, videoEvidence: { clips: [], warning: '仅警告', sheetFrames: [] } }),
    htmlRenderRecordingAndTemporal({ ...baseScene, temporalVlmAdvisory: { status: 'failed', reason: '模型原因', note: 'note', providers: [{ provider: 'p', model: 'm', status: 'ok', issues: [] }] } }),
    htmlRenderRecordingAndTemporal({ ...baseScene, scriptedCheck: { summary: 's', failed: 0, errored: 0, expectations: [{ status: 'pass', description: 'ok' }], anomalies: [] } }),
    htmlRenderRecordingAndTemporal({ ...baseScene, temporal: { ...heavy.temporal, samples: [], anomalies: [] } }),
    htmlRenderRecordingAndTemporal(baseScene),
  ].join('\n'));
  snap('scene/heavyVariantsMd', [
    mdRenderRecordingAndTemporal({ ...baseScene, recording: { status: 'error' } }),
    mdRenderRecordingAndTemporal({ ...baseScene, videoEvidence: { clips: [], warning: '仅警告', sheetFrames: [] } }),
    mdRenderRecordingAndTemporal(baseScene),
  ].join('\n'));
  snap('scene/probeHtml', htmlProbe + htmlRenderProbesAndTraversals(baseScene) + htmlRenderProbesAndTraversals({ ...baseScene, probes: [{ name: 'p', status: 'sampled', summary: '摘要' }] }));
  snap('scene/probeMd', mdProbe + mdRenderProbesAndTraversals(baseScene) + mdRenderProbesAndTraversals({ ...baseScene, traversals: [{ dimension: '3d', mode: 'vlm', status: 'completed', summary: 's', steps: [], visited: 0, coverage: 0, findings: [],
    vlm: { goal: 'g', provider: 'p', model: 'm', calls: 0, errors: 0, inputTokens: 0, outputTokens: 0, decisions: [] } }] }));
});

test('文档级编排（HTML/Markdown）：联合场景、场景标题与探针分区', () => {
  const joint: any = {
    extracted: 2, extractionFailures: 1,
    scenarios: [
      {
        name: '联合一', verdict: 'needs_review', durationMs: 12, error: '失败',
        reasons: ['原因'],
        channels: [
          { name: 'web', adapter: { name: 'Web' }, type: 'web', verdict: 'pass', sceneNames: ['a'],
            extracts: [
              { name: 'ok', status: 'ok', sensitive: false, value: 'v' },
              { name: 'sensitive', status: 'ok', sensitive: true, value: 'secret' },
              { name: 'bad', status: 'failed' },
            ] },
        ],
        variables: { v: 'text', obj: { a: 1 } },
        checks: [
          { id: 'c1', type: 't', status: 'pass', description: 'd|1', detail: 'line1\nline2' },
          { id: 'c2', type: 't', status: 'fail', description: 'd2' },
        ],
      },
      { name: '联合二', verdict: 'pass', durationMs: 1, channels: [], variables: {}, checks: [], reasons: [] },
    ],
  };
  const result: any = baseResult();
  result.joint = joint;
  const md = renderJoint(result);
  for (const expected of ['多适配器联合场景', '场景数：2', '提取变量：2 个（失败 1）', '联合场景：联合一', '执行错误：失败',
    '场景原因', 'ok=v', 'sensitive（脱敏）', 'bad（失败）', '变量', 'text', '{"a":1}', 'd\\|1', 'line1 line2']) {
    assert.ok(md.includes(expected), `Markdown 联合缺少：${expected}`);
  }
  assert.equal(renderJoint({ ...baseResult(), joint: undefined } as any), '');

  const sceneBase: any = {
    name: '场景', verdict: 'needs_review', reasons: [], startedAt: 't', durationMs: 1,
    checks: [], actions: [], screenshots: [], capture: { consoleErrors: [], pageErrors: [], networkFailures: [], warnings: [] },
    baseline: { status: 'missing' }, diff: { status: 'not_applicable' },
    probes: [{ name: 'p', status: 'failed', error: 'e' }],
  };
  assert.ok(renderScene({ ...sceneBase, traversals: [{ dimension: '3d', status: 'completed', summary: 's', steps: [], visited: 0, coverage: 0, findings: [] }] }, false, 'game3d')
    .includes('引擎探针与 3D 游历'));
  assert.ok(renderScene({ ...sceneBase, traversals: [] }, false, 'game3d').includes('引擎探针'));
  assert.ok(renderScene(sceneBase, false, 'web').includes('引擎探针与 2D 游历'));
  assert.ok(renderScene({
    ...sceneBase, reasons: ['原因'], error: '执行错误', jointScenario: '联合', jointChannel: 'web',
    baseline: { status: 'approved', approvedAt: '2026-01-01', approvedBy: '审批人' },
    diff: { status: 'compared', ratio: 0.5, threshold: 0.1 },
    baselineDrift: undefined,
  }, true, 'web').includes('已批准'));
  assert.ok(renderScene({
    ...sceneBase, baseline: { status: 'not_applicable' }, diff: { status: 'not_applicable' },
  }, false, 'api').includes('不适用'));
  assert.ok(renderScene({
    ...sceneBase, baseline: { status: 'candidate' }, diff: { status: 'error', message: '错误' },
  }, false, 'api').includes('错误'));
  assert.ok(renderScene({
    ...sceneBase, baseline: { status: 'candidate', drift: { status: 'warn', consecutive: 2, ratios: [0.1], threshold: 0.2 } },
  }, false, 'api').includes('基线漂移提示'));
  assert.ok(renderScene({
    ...sceneBase, jointScenario: '联合', baseline: { status: 'candidate' },
    baselineShift: undefined, diff: { status: 'error' },
  }, true, 'web').includes('联合 联合 / -'));
  assert.ok(renderScene({
    ...sceneBase, critic: { status: 'disabled' }, recording: { status: 'error' },
  }, true, 'web').includes('布局与美观评审'));
  assert.ok(renderScene({ ...sceneBase, baseline: { status: 'not_applicable', drift: { status: 'alert', consecutive: 1, ratios: [], threshold: 0.1 } } }, false, 'api').includes('基线漂移告警'));
  snap('document/jointMd', md);
  snap('document/scenesHtml', [
    renderScene({ ...sceneBase, traversals: [{ dimension: '3d', status: 'completed', summary: 's', steps: [], visited: 0, coverage: 0, findings: [] }] }, false, 'game3d'),
    renderScene({ ...sceneBase, traversals: [] }, false, 'game3d'),
    renderScene(sceneBase, false, 'web'),
    renderScene({ ...sceneBase, reasons: ['原因'], error: '执行错误', jointScenario: '联合', jointChannel: 'web',
      baseline: { status: 'approved', approvedAt: '2026-01-01', approvedBy: '审批人' },
      diff: { status: 'compared', ratio: 0.5, threshold: 0.1 } }, true, 'web'),
    renderScene({ ...sceneBase, baseline: { status: 'not_applicable' }, diff: { status: 'not_applicable' } }, false, 'api'),
    renderScene({ ...sceneBase, baseline: { status: 'candidate' }, diff: { status: 'error', message: '错误' } }, false, 'api'),
    renderScene({ ...sceneBase, baseline: { status: 'candidate', drift: { status: 'warn', consecutive: 2, ratios: [0.1], threshold: 0.2 } } }, false, 'api'),
    renderScene({ ...sceneBase, jointScenario: '联合', baseline: { status: 'candidate' }, diff: { status: 'error' } }, true, 'web'),
    renderScene({ ...sceneBase, critic: { status: 'disabled' }, recording: { status: 'error' } }, true, 'web'),
    renderScene({ ...sceneBase, baseline: { status: 'not_applicable', drift: { status: 'alert', consecutive: 1, ratios: [], threshold: 0.1 } } }, false, 'api'),
  ].join('\n'));
});

test('全量文档渲染：富结果与类型/成本/空场景/评审变体快照', () => {
  const rich = JSON.parse(readFileSync(path.join(rootDir, 'test/fixtures/report/rich.json'), 'utf8'));
  const mega: any = clone(rich);
  mega.type = 'web';
  mega.project = '全量<p>项目<br />换行</p>';
  mega.verdict = 'pass';
  mega.reasons = ['原因一', '原因二'];
  mega.finishedAt = undefined;
  mega.summary = {
    ...mega.summary,
    perfLoads: 1, perfErrors: 1, perfP95Ms: 123, perfBaselineMissing: 1, perfBaselineRegressions: 2,
    embeddedHilActions: 2, embeddedHilFailures: 1,
    criticScenes: 1, criticIssues: 2, criticHighIssues: 1, criticConflicts: 1,
    recordedScenes: 1, keyframes: 2, temporalAnomalies: 1, temporalHighAnomalies: 1,
    probeChecks: 1, probeFailures: 0, probeScenes: 1,
    traversalSteps: 2, traversalFindings: 1,
    traversalVlmDecisions: 1, traversalVlmCalls: 1, traversalVlmErrors: 0, traversalVlmCostUsd: 0.1,
  };
  mega.review = {
    ...mega.review,
    unitCount: 2, needsReview: 1, passed: 1, blocked: 0, reviewRate: 0.5,
    unmatchedHits: 1, unmatchedSamples: ['未归因'],
    clusters: [{
      code: 'C1', label: '原因', category: 'checks', hits: 2, units: ['u1'], repeated: false,
      deterministicizable: true, suggestion: '建议', samples: [], evidence: ['e1', 'e2', 'e3', 'e4'],
    }],
    top: ['C1'],
  };
  mega.cost = {
    totalUsd: 1.2, sources: [{ label: 'a', costUsd: 1 }, { label: 'b', costUsd: undefined }],
    unpricedCalls: 2, limitUsd: 5, exceeded: true,
  };
  mega.coverage = {
    ...mega.coverage,
    passed: false,
    requiredScenes: ['s'], missingScenes: ['m'],
    requiredCheckTypes: ['t'], missingCheckTypes: ['mt'],
    requiredStates: ['st'], missingStates: ['ms'],
    notes: ['覆盖说明'],
  };
  mega.risk = {
    ...mega.risk, passed: false, reasons: ['超限'],
    limits: { max: 1 },
    usage: { deterministicFailures: 2, unknown: 1, visualConflicts: 1, autonomousHighIssues: 1, chaosHighIssues: 1 },
  };
  mega.artifacts = {
    ...mega.artifacts,
    exceptionsJson: 'exc.json', specJson: 'spec.json', consensusJson: 'con.json',
    securityJson: 'sec.json', securitySarif: 'sec.sarif', sbomJson: 'sbom.json',
    adapterDiffJson: 'diff.json', causalJson: 'causal.json', jointJson: 'joint.json',
    criticJson: 'critic.json', probes: ['p.json'], requests: ['r.json'], executions: ['e.json'],
    libraryReports: ['l.json'], perfLoads: ['load.json'], embedded: ['emb.json'], videos: ['v.webm'],
    traversals: ['tr.json'],
  };
  mega.reviewExceptions = {
    enabled: true, status: 'applied', autoClose: true, file: 'exceptions.yml', reason: '例外',
    boundary: '边界',
    applied: [{ unit: 'u', code: 'C1', match: 'signature', approvedBy: 'alice', expiresAt: '2027', id: 'id' }],
    ignored: [{ id: 'i', reason: '忽略' }],
  };
  mega.spec = {
    enabled: true, status: 'pending', rulesHash: 'rh', approvedHash: 'ah', approvedBy: 'alice',
    approvedAt: '2026', expiresAt: '2027', changedSections: ['s'], reason: '规格', boundary: '边界',
    baselineBinding: { screenshots: 1, verifiedScreenshots: 1, perf: 1, scenes: ['s'], perfRefs: ['p'] },
  };
  mega.consensus = {
    enabled: true, verdictImpact: 'needs_review', passed: 1, failed: 1, conflicts: 1, incomplete: 1,
    boundary: '边界', reasons: ['共识'],
    groups: [{
      id: 'g', description: 'g', status: 'conflict', verdictImpact: 'needs_review',
      detectors: [{ kind: 'rule', scene: 's', ref: 'r', status: 'pass', detail: 'd' }],
    }],
  };
  mega.security = {
    status: 'findings', mode: 'standard', verdictImpact: 'blocked', target: 'https://t',
    sandbox: { mode: 'none', available: false, reason: '无沙箱' },
    summary: { open: 1, accepted: 1, falsePositive: 1, scannerErrors: 1, requiredMissing: 1, critical: 1, high: 1, medium: 1, low: 1, info: 1 },
    reasons: ['安全'],
    scanners: [{ id: 's', status: 'error', required: true, findingCount: 1, durationMs: 1, reason: 'err' }],
    findings: [{ severity: 'high', status: 'open', scanner: 's', ruleId: 'r', file: 'a', line: 1, title: 't', description: 'd', evidence: 'e', remediation: 'fix' }],
    artifacts: { json: 'sec.json', sarif: 'sec.sarif', sbom: 'sbom.json' },
  };
  mega.joint = {
    extracted: 1, extractionFailures: 1,
    scenarios: [{
      name: '联合', verdict: 'blocked', startedAt: 't', durationMs: 1, error: '错误', reasons: ['原因'],
      channels: [{ name: 'web', adapter: { name: 'Web' }, type: 'web', verdict: 'needs_review', sceneNames: ['a', 'b'],
        extracts: [{ name: 'x', status: 'ok', sensitive: false, value: 'v' }, { name: 's', status: 'ok', sensitive: true, value: 'secret' }] }],
      variables: { v: 'text' },
      checks: [
        { id: 'c1', type: 't', status: 'fail', description: 'd|1', detail: 'a|b\nc' },
        { id: 'c2', type: 't', status: 'pass', description: 'd2' },
        { id: 'c3', type: 't', status: 'unknown', description: 'd3' },
      ],
    }],
  };
  mega.adapterDiff = {
    reference: { runId: 'ref' },
    summary: { total: 2, same: 1, changed: 1, added: 0, removed: 0, noReference: 0, errors: 0 },
    items: [
      { kind: 'api', scene: 's', name: 'n', status: 'changed', truncated: true, afterArtifact: 'after.json', changes: [{ kind: 'changed', path: 'p', before: 'b', after: 'a' }] },
      { kind: 'api', scene: 's', name: 'same', status: 'same', changes: [] },
    ],
  };
  const scene = mega.scenes[0];
  scene.checks = [{ id: 'c1', type: 't', status: 'pass', description: 'd|1', detail: 'x|y\nz', source: 's' }];
  scene.actions = [{ index: 1, action: 'a', ok: true, durationMs: 1 }, { index: 2, action: 'b', ok: false, durationMs: 2, error: 'e' }];
  scene.capture = {
    consoleErrors: [{ text: 'ce', location: 'l' }], pageErrors: [{ text: 'pe' }],
    networkFailures: [{ status: 0, url: '/u', errorText: 'ne' }, { url: '/v' }], warnings: ['w'],
  };
  scene.baseline = { status: 'approved', approvedAt: '2026', approvedBy: 'alice', drift: { status: 'warn', consecutive: 1, ratios: [0.1], threshold: 0.2 } };
  scene.diff = { status: 'compared', ratio: 0.1, threshold: 0.2, diffPixels: 1, totalPixels: 2, ignoredPixels: 3, message: 'dm', baselineImage: 'b.png', currentImage: 'c.png', diffImage: 'd.png' };
  scene.screenshots = ['s1.png', 's2.png'];
  scene.currentImage = 'cur.png';
  scene.desktop = {
    window: { title: 'w', className: 'cls', bounds: { x: 0, y: 0, width: 1, height: 1 }, enabled: true },
    process: { name: 'p', pid: 1, alive: true, responding: true },
    controls: [{ name: 'c', type: 'Button', enabled: true, offscreen: false, bounds: { x: 0, y: 0, width: 1, height: 1 }, patterns: ['Invoke'] }],
    logs: [{ path: 'l', text: 'abc', truncated: true }, { path: 'e', error: 'err' }],
    snapshot: 'desktop.json', attempts: [{ ok: false, attempt: 1, code: 'x', durationMs: 1 }],
  };
  scene.requests = [{ index: 1, name: 'r', method: 'GET', url: 'https://u', ok: true, status: 200, latencyMs: 1, artifact: 'r.json' },
    { index: 2, name: 'r2', method: 'POST', url: 'u2', ok: false, error: 'boom', latencyMs: 2, artifact: 'r2.json' }];
  scene.executions = [{ index: 1, name: 'c', command: 'cmd', exitCode: 0, signal: 'SIG', durationMs: 1, changedFiles: ['a'], artifact: 'e.json' },
    { index: 2, name: 'c2', command: 'cmd2', durationMs: 2, changedFiles: [], artifact: 'e2.json' }];
  scene.libraryRuns = [{ index: 1, name: 'l', command: 'c', exitCode: 0, durationMs: 1, report: {}, artifact: 'l.json' },
    { index: 2, name: 'l2', command: 'c2', exitCode: 1, durationMs: 2, reportError: 'err', artifact: 'l2.json' }];
  scene.perfLoads = [{ index: 1, name: 'p', method: 'GET', url: 'u', total: 1, failure: 0, errorRate: 0, rps: 1, p50Ms: 1, p95Ms: 2, p99Ms: 3, artifact: 'p.json',
    baseline: { status: 'ok', baseline: { p95Ms: 1 }, current: { p95Ms: 2 }, tolerancePct: 5, artifact: 'base.json' } }];
  scene.embedded = {
    mode: 'tcp', transport: 'serial', summary: 's', artifact: 'emb.json',
    frames: [{ index: 1, name: 'f', sent: 'AA', status: 'ok', rttMs: 1, expectWithinMs: 2, artifact: 'f.json' },
      { index: 2, name: 'f2', sent: 'BB', status: 'fail', error: 'err', artifact: 'f2.json' }],
    logs: [{ path: 'l', text: 'abc', truncated: true }, { path: 'e', error: 'err' }],
    hil: { controlUrl: 'http://hil', reliability: 'high', timing: { count: 1, minRttMs: 1, p50RttMs: 2, p95RttMs: 3, maxRttMs: 4, jitterMs: 5 },
      actions: [{ index: 1, kind: 'power', name: 'p', status: 'ok', httpStatus: 200, durationMs: 1, artifact: 'a.json', frame: { status: 'ok', rttMs: 1 } },
        { index: 2, kind: 'firmware', name: 'f', status: 'fail', durationMs: 2, artifact: 'a2.json' }] },
  };
  scene.vision = {
    status: 'evaluated',
    outputs: [{ provider: 'p1', model: 'm1', status: 'ok', cached: true, attempts: 1, durationMs: 1, usage: { inputTokens: 1, outputTokens: 2 }, costUsd: 0.1 },
      { provider: 'p2', model: 'm2', status: 'fail', error: 'err', cached: false, attempts: 2, durationMs: 2 }],
    votes: [{ checkId: 'v', description: 'd|1', conflict: true, reason: 'r', verdict: 'pass',
      providerVerdicts: [{ provider: 'p1', verdict: 'pass', confidence: 0.5 }, { provider: 'p2', verdict: 'fail' }],
      issues: [{ severity: 'high', type: 't', description: 'd', evidenceRegion: 'reg', suggestion: 's' }, { severity: 'low', type: 't2', description: 'd2' }] }],
  };
  scene.critic = {
    enabled: true, status: 'evaluated', reason: 'r', providers: ['p'], conflict: true, tokens: 1, costUsd: 0.1,
    artifact: 'critic.json', ruleScore: 1, layoutScore: 2, aestheticScore: 3, scoreGap: 1, ruleIssues: [1],
    outputs: [{ provider: 'p', model: 'm', layoutScore: 2, aestheticScore: 3, confidence: 0.5, status: 'ok', cached: true, usage: { inputTokens: 1, outputTokens: 2 }, costUsd: 0.1 }],
    issues: [{ source: 'rule', type: 't', severity: 'high', description: 'd', suggestion: 's' }],
  };
  scene.recording = { status: 'recorded', video: 'video.webm', warning: 'w', keyframes: ['k1', 'k2'] };
  scene.temporal = { summary: 'ts', reason: 'tr', anomalies: [{ severity: 'high', description: 'h' }, { severity: 'low', description: 'l' }],
    samples: [{ frames: [{ index: 1, image: 'f.png', timestampMs: 1 }], anomalies: [{ severity: 'low', description: 'a' }] }], artifact: 'temporal.json' };
  scene.visualTimeline = { summary: 'vs', reason: 'vr', anomalies: [{ severity: 'high', description: 'h' }, { severity: 'low', description: 'l' }], artifact: 'timeline.json' };
  scene.videoEvidence = {
    clips: [{ id: 'c', video: 'c.mp4', source: 'timeline', timelineRun: 'r', frameIndex: 1, startMs: 1000, durationMs: 500, anomalies: [{ kind: 'k', severity: 'high', frameIndex: 1, atMs: 1500 }, { kind: 'k2', severity: 'low', frameIndex: 2, atMs: 1600 }] },
      { id: 'c2', video: 'c2.mp4', source: 'replay', timelineRun: 'r', frameIndex: 2, startMs: 1000, durationMs: 500, anomalies: [] }],
    warning: 'vw', sheetFrames: [{ tile: 1, source: 'replay', timelineRun: 'r2', frameIndex: 2, atMs: 2000 }, { tile: 2, source: 'timeline', timelineRun: 'r', frameIndex: 1, atMs: 1000 }], contactSheet: 'sheet.png', artifact: 'clips.json',
  };
  scene.temporalVlmAdvisory = {
    status: 'ok', reason: 'r', note: 'n', artifact: 'advisory.json',
    providers: [{ provider: 'p', model: 'm', status: 'ok', summary: 's', issues: [{ severity: 'warn', description: 'd', evidenceRegion: 'reg' }] },
      { provider: 'p2', model: 'm2', status: 'error', error: 'err' }],
  };
  scene.probeSeries = { summary: 'ps', reason: 'pr', samples: 1, anomalies: [{ severity: 'high', description: 'h' }, { severity: 'high', description: 'h2' }, { severity: 'low', description: 'l' }], artifact: 'series.json' };
  scene.replayConsistency = { summary: 'rs', reason: 'rr', runs: [{}], comparisons: [{ mismatchedFrames: 1 }], anomalies: [{ severity: 'high', description: 'h' }, { severity: 'low', description: 'l' }], artifact: 'replay.json' };
  scene.scriptedCheck = { summary: 'ss', reason: 'sr', failed: 1, errored: 1,
    expectations: [{ status: 'pass', description: 'p' }, { status: 'fail', description: 'f', detail: 'd' }, { status: 'error', description: 'e' }],
    anomalies: [{ severity: 'high', description: 'h' }, { severity: 'low', description: 'l' }], artifact: 'scripted.json' };
  scene.probes = [{ name: 'p', status: 'sampled', summary: 's', engine: { name: 'e', bridge: 'verified', warnings: ['w'] }, artifact: 'p.json', preview: 'preview' },
    { name: 'p2', status: 'failed', error: 'err' }];
  scene.traversals = [
    { dimension: '3d', mode: 'vlm', status: 'completed', summary: 's', steps: [1], visited: 1, coverage: 0.5, artifact: 't.json',
      vlm: { goal: 'g', provider: 'p', model: 'm', calls: 1, errors: 0, inputTokens: 1, outputTokens: 2, costUsd: 0.1,
        decisions: [{ index: 1, done: true, ok: true, target: 't', thought: 'th', screenshot: 'd.png' }] },
      findings: [{ severity: 'high', kind: 'k', description: 'd', screenshot: 'f.png' }] },
    { dimension: '2d', mode: 'path', pathName: 'p', status: 'completed', summary: 's2', steps: [], visited: 0, coverage: 0, findings: [] },
  ];

  const variants: Array<[string, any]> = [['mega', mega]];
  const noScenes = clone(mega); noScenes.scenes = []; variants.push(['noScenes', noScenes]);
  const api = clone(mega); api.type = 'api'; variants.push(['api', api]);
  const game2d = clone(mega); game2d.type = 'game2d'; variants.push(['game2d', game2d]);
  const game3d = clone(mega); game3d.type = 'game3d'; variants.push(['game3d', game3d]);
  const desktop = clone(mega); desktop.type = 'desktop'; variants.push(['desktop', desktop]);
  const costLimit = clone(mega); costLimit.cost = { sources: [], exceeded: false, unpricedCalls: 2, limitUsd: 5 }; variants.push(['costLimit', costLimit]);
  const costUnpriced = clone(mega); costUnpriced.cost = { sources: [], exceeded: false, unpricedCalls: 2 }; variants.push(['costUnpriced', costUnpriced]);
  const noCost = clone(mega); noCost.cost = undefined; variants.push(['noCost', noCost]);
  const noReview = clone(mega); noReview.review = undefined; variants.push(['noReview', noReview]);
  const zeroReview = clone(mega); zeroReview.review = { ...mega.review, unitCount: 0 }; variants.push(['zeroReview', zeroReview]);
  const passReasons = clone(mega); passReasons.verdict = 'pass'; passReasons.reasons = []; variants.push(['passNoReasons', passReasons]);
  const failReasons = clone(mega); failReasons.verdict = 'blocked'; failReasons.reasons = ['r']; variants.push(['blockedReasons', failReasons]);
  const metaMissing = clone(mega); metaMissing.scenes[0].baseline = { status: 'candidate' }; metaMissing.scenes[1].baseline = { status: 'mismatch' }; variants.push(['baselineStates', metaMissing]);
  const noCritic = clone(mega); noCritic.summary.criticScenes = 0; noCritic.scenes[0].critic = { enabled: true, status: 'disabled' };
  variants.push(['criticByScene', noCritic]);
  const mdOut: string[] = [];
  for (const [name, value] of variants) {
    const h = renderHtml(value);
    const m = renderMarkdown(value);
    snap(`full/html/${name}`, h);
    snap(`full/md/${name}`, m);
    mdOut.push(`${name}\n${h}\n${m}`);
  }
  assert.ok(mdOut[0]!.includes('全量'));
  assert.ok(mdOut[0]!.includes('HIL 控制'));
  assert.ok(mdOut[0]!.includes('适配器差异'));
  assert.ok(mdOut[0]!.includes('多适配器联合场景'));
});

test('报告边界：空集合、精确阈值、错误消息快照与单标志分支', async () => {
  // Markdown common：仅 LF / CRLF 均应折叠为空格
  assert.equal(formatJointValue('a\nb'), 'a b');
  assert.equal(formatJointValue('a\r\nb'), 'a b');
  assert.equal(markdownCell('a\nb'), 'a b');
  assert.equal(markdownCell('a\r\nb'), 'a b');
  snap('common/text', `${formatJointValue('a\nb')}|${formatJointValue('a\r\nb')}|${markdownCell('a\nb')}|${markdownCell('a\r\nb')}`);

  // 场景空集合边界
  const emptyScene: any = {
    name: '空白场景', verdict: 'pass', reasons: [], startedAt: 't', durationMs: 0,
    checks: [], actions: [], screenshots: [], currentImage: undefined,
    capture: { consoleErrors: [], pageErrors: [], networkFailures: [], warnings: [] },
    baseline: { status: 'not_applicable' }, diff: { status: 'not_applicable' },
    desktop: {
      window: { title: 'w', bounds: { x: 0, y: 0, width: 0, height: 0 } },
      process: { name: '', pid: 0, alive: false, responding: false },
      controls: [], logs: [], snapshot: 's.json', attempts: [],
    },
    requests: [], executions: [], libraryRuns: [], perfLoads: [],
    embedded: {
      mode: 'tcp', summary: '', artifact: 'e.json', frames: [], logs: [],
      hil: { controlUrl: 'u', reliability: 'high', timing: { count: 0, minRttMs: 0, p50RttMs: 0, p95RttMs: 0, maxRttMs: 0, jitterMs: 0 }, actions: [] },
    },
    vision: { status: 'evaluated', outputs: [], votes: [] },
    critic: { status: 'evaluated', outputs: [], issues: [], providers: [], conflict: false, tokens: 0, ruleIssues: [] },
    recording: { status: 'recorded', video: 'v.webm', keyframes: [] },
    temporal: { summary: '', anomalies: [], samples: [] },
    visualTimeline: { summary: '', anomalies: [] },
    videoEvidence: { clips: [], sheetFrames: [] },
    temporalVlmAdvisory: { status: 'empty', note: '', providers: [] },
    probeSeries: { summary: '', samples: 0, anomalies: [] },
    replayConsistency: { summary: '', runs: [], comparisons: [], anomalies: [] },
    scriptedCheck: { summary: '', failed: 0, errored: 0, expectations: [], anomalies: [] },
    probes: [], traversals: [],
  };
  snap('edge/sceneHtml', [
    renderDesktop(emptyScene),
    renderCapture(emptyScene),
    htmlRenderChecks(emptyScene),
    renderActions(emptyScene),
    htmlRenderAdapterEvidence(emptyScene),
    htmlRenderVision(emptyScene),
    htmlRenderVision({ ...emptyScene, vision: { status: 'failed', reason: '不可用' } }),
    htmlRenderCritic(emptyScene),
    htmlRenderRecordingAndTemporal(emptyScene),
    htmlRenderProbesAndTraversals(emptyScene),
    renderGallery(emptyScene),
    renderEvidence(emptyScene),
    renderCapture({ ...emptyScene, capture: { consoleErrors: [], pageErrors: [], networkFailures: [], warnings: [] } }),
  ].join('\n'));
  snap('edge/sceneMd', [
    mdRenderDesktop(emptyScene),
    mdRenderCapture(emptyScene),
    mdRenderChecks(emptyScene),
    renderDiff(emptyScene),
    renderEvidence(emptyScene),
    mdRenderAdapterEvidence(emptyScene),
    mdRenderVision(emptyScene),
    mdRenderCritic(emptyScene),
    mdRenderRecordingAndTemporal(emptyScene),
    mdRenderProbesAndTraversals(emptyScene),
    mdRenderCapture({ ...emptyScene, capture: { consoleErrors: [], pageErrors: [], networkFailures: [], warnings: [] } }),
  ].join('\n'));
  assert.ok(htmlRenderVision({ ...emptyScene, vision: { status: 'failed', reason: '不可用' } }).includes('视觉投票未执行'));
  assert.ok(mdRenderVision({ ...emptyScene, vision: { status: 'evaluated', outputs: [], votes: [] } }).includes('提供方调用'));
  assert.ok(htmlRenderVision({ ...emptyScene, vision: { status: 'evaluated', outputs: [], votes: [] } }).includes('没有视觉缺陷记录'));
  assert.ok(htmlRenderCritic(emptyScene).includes('没有评分模型输出'));
  assert.ok(mdRenderCritic(emptyScene).includes('界面评审问题') === false);
  assert.ok(htmlRenderAdapterEvidence(emptyScene).includes('没有执行混沌实验') === false);
  assert.ok(htmlRenderProbesAndTraversals(emptyScene).includes('没有探针或游历数据'));
  assert.ok(mdRenderProbesAndTraversals(emptyScene).includes('没有探针或游历数据'));

  // 探索空集合（桌面适配器、关闭 chaos/strategy、失败录屏）
  const emptyExploreResult: any = baseResult();
  emptyExploreResult.explore = {
    adapter: 'desktop', goal: '', status: 'disabled', verdict: 'pass', reasons: [],
    usage: { steps: 0, minutes: 0, tokens: 0 }, budget: { maxSteps: 0, maxMinutes: 0, maxTokens: 0 },
    plannerCalls: 0, plannerErrors: 0, plannerTokens: 0, plannerCostUsd: undefined,
    steps: [], states: [], edges: [], findings: [], bugs: [],
    chaos: {
      status: 'skipped', usage: { steps: 0, minutes: 0, tokens: 0 }, budget: { maxSteps: 0, maxMinutes: 0, maxTokens: 0 },
      strategies: [], experiments: [], composer: false, hypotheses: 0, hypothesisErrors: 0, tokens: 0, findings: 0,
    },
    strategy: { enabled: false, status: 'no_hints', sources: [], hints: [], warnings: [], profileUpdate: { status: 'error' } },
    recording: { status: 'error' },
  };
  emptyExploreResult.summary.causalSeamTypes = 0;
  const emptyCausalResult: any = clone(emptyExploreResult);
  emptyCausalResult.causal = {
    status: 'disabled', evidence: [], seams: [], hypotheses: [], rejected: [], calls: 0, errors: 0, totalTokens: 0,
  };
  snap('edge/exploreHtml', htmlRenderExplore(emptyExploreResult) + '\n' + htmlRenderCausal(emptyCausalResult));
  snap('edge/exploreMd', mdRenderExplore(emptyExploreResult) + '\n' + mdRenderCausal(emptyCausalResult));
  assert.ok(htmlRenderExplore(emptyExploreResult).includes('没有参考其它项目档案'));
  assert.ok(mdRenderExplore(emptyExploreResult).includes('失败（未知原因）'));

  // 运行级空集合、阈值 20/100 与错误消息
  const edgeResult: any = baseResult();
  edgeResult.artifacts = {};
  edgeResult.reviewExceptions = { enabled: true, status: 'invalid', autoClose: false, applied: [], ignored: [], boundary: 'b' };
  edgeResult.spec = { enabled: true, status: 'approved', changedSections: [], boundary: 'b' };
  edgeResult.consensus = {
    enabled: true, verdictImpact: 'pass', passed: 0, failed: 0, conflicts: 0, incomplete: 0,
    boundary: 'b', reasons: [], groups: [],
  };
  edgeResult.security = {
    status: 'ok', mode: 'standard', verdictImpact: 'pass', sandbox: { mode: 'none', available: true },
    summary: { open: 0, accepted: 0, falsePositive: 0, scannerErrors: 0, requiredMissing: 0, critical: 0, high: 0, medium: 0, low: 0, info: 0 },
    reasons: [], scanners: [], findings: [],
    artifacts: { json: 'j.json', sarif: 's.sarif' },
  };
  edgeResult.coverage = { passed: true, requiredScenes: [], missingScenes: [], requiredCheckTypes: [], missingCheckTypes: [], requiredStates: [], missingStates: [], notes: [], coveredScenes: [], coveredCheckTypes: [], coveredStates: [] };
  edgeResult.risk = { passed: true, reasons: [], limits: { max: undefined }, usage: { deterministicFailures: 0, unknown: 0, visualConflicts: 0, autonomousHighIssues: 0, chaosHighIssues: 0 } };
  edgeResult.adapterDiff = {
    reference: {}, summary: { total: 0, same: 0, changed: 0, added: 0, removed: 0, noReference: 0, errors: 0 }, items: [],
  };
  edgeResult.review = { ...edgeResult.review, unitCount: 0, clusters: [], unmatchedHits: 0, unmatchedSamples: [] };
  snap('edge/runHtml', [
    htmlRenderReviewExceptions(edgeResult), htmlRenderSpec(edgeResult), htmlRenderConsensus(edgeResult),
    htmlRenderSecurity(edgeResult), htmlRenderGates(edgeResult), renderAdapterDiffSection(edgeResult),
  ].join('\n'));
  snap('edge/runMd', [
    mdRenderReviewExceptions(edgeResult), mdRenderSpec(edgeResult), mdRenderConsensus(edgeResult),
    mdRenderSecurity(edgeResult), mdRenderGates(edgeResult), mdRenderAdapterDiffs(edgeResult), mdRenderReview(edgeResult),
  ].join('\n'));

  const manyItems: any[] = [];
  for (let index = 0; index < 101; index += 1) {
    manyItems.push({ kind: 'api', scene: `s${index}`, name: `n${index}`, status: 'same', changes: [] });
  }
  manyItems[0] = {
    kind: 'api', scene: 's0', name: 'twenty', status: 'changed', truncated: false,
    changes: Array.from({ length: 20 }, (_, i) => ({ kind: 'changed', path: `p${i}`, before: 'b', after: 'a' })),
  };
  manyItems[1] = {
    kind: 'cli', scene: 's1', name: 'twentyone', status: 'changed', truncated: true,
    changes: Array.from({ length: 21 }, (_, i) => ({ kind: i % 2 ? 'added' : 'removed', path: `p${i}`, before: i === 0 ? undefined : 'b', after: i === 1 ? undefined : 'a' })),
    error: undefined,
  };
  manyItems[2] = { kind: 'embedded', scene: 's2', name: 'err', status: 'error', changes: [], error: '错误' };
  const manyDiffResult: any = { ...edgeResult, adapterDiff: { reference: { runId: 'ref' }, summary: { total: 101, same: 98, changed: 2, added: 0, removed: 0, noReference: 0, errors: 1 }, items: manyItems } };
  const manyHtml = renderAdapterDiffSection(manyDiffResult);
  const manyMd = mdRenderAdapterDiffs(manyDiffResult);
  assert.ok(manyMd.includes('其余 1 项见 JSON'));
  assert.ok(!manyHtml.includes('其余 20 处'));
  assert.ok(!manyHtml.includes('其余 0 处'));
  assert.ok(!manyMd.includes('其余 0 处'));
  assert.ok(manyMd.includes('其余 1 处变化见 JSON'));
  snap('edge/manyDiffHtml', manyHtml);
  snap('edge/manyDiffMd', manyMd);

  // 错误消息完整文本（Triage）
  const dir = mkdtempSync(path.join(os.tmpdir(), 'eyeguard-triage-edge-'));
  try {
    const result = withScenes([
      { name: '场景A', verdict: 'needs_review', reasons: ['r'] },
      { name: '场景B', verdict: 'pass', reasons: [] },
    ]);
    const passing = { ...result, verdict: 'pass' } as RunResult;
    const messages: string[] = [];
    for (const attempt of [
      () => recordTriage(dir, passing, { outcome: 'bogus' }),
      () => recordTriage(dir, passing, { outcome: 'defect' }),
      () => recordTriage(dir, passing, { outcome: 'defect', unit: '不存在' }),
      () => recordTriage(dir, result, { outcome: 'defect', unit: '场景B' }),
      () => recordTriage(dir, passing, { outcome: 'audit_pass', unit: '场景A' }),
      () => recordTriage(dir, { ...passing, verdict: 'blocked', verdictLabel: '阻断' } as RunResult, { outcome: 'audit_pass' }),
    ]) {
      try { await attempt(); } catch (error) { messages.push((error as Error).message); }
    }
    assert.equal(messages.length, 6);
    assert.ok(messages[0]?.includes('defect / false_positive / by_design / not_reproducible / audit_pass / audit_missed_defect'));
    assert.ok(messages[2]?.includes('可用：场景A / 场景B'));
    snap('edge/triageErrors', messages.join('\n'));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }

  // Review 边界：基线分类、样本上限、排序与证据截断
  const singleReview = buildReviewReport({
    project: 'p', type: 'web',
    scenes: [{
      name: '唯一', verdict: 'needs_review', reasons: ['基线待批准', '基线待批准', '基线待批准', '基线待批准', '基线待批准', '基线待批准'],
      baseline: { status: 'candidate' }, diff: { status: 'not_applicable' }, screenshots: [],
    } as any],
  });
  assert.equal(singleReview.clusters[0]?.samples.length, 5);
  assert.equal(singleReview.clusters[0]?.repeated, false);
  assert.equal(singleReview.clusters[0]?.label, '首次基线待人工批准');
  assert.equal(singleReview.clusters[0]?.category, 'baseline');
  assert.equal(singleReview.clusters[0]?.deterministicizable, true);
  assert.ok(singleReview.clusters[0]?.suggestion);
  const noBaselineWord = buildReviewReport({
    project: 'p', type: 'web',
    scenes: [{ name: 's', verdict: 'needs_review', reasons: ['无关原因'], baseline: { status: 'candidate' }, diff: { status: 'not_applicable' }, screenshots: [] } as any],
  });
  assert.equal(noBaselineWord.clusters.length, 0);
  snap('edge/reviewSingle', JSON.stringify(singleReview));
  snap('edge/reviewNoBaseline', JSON.stringify(noBaselineWord));
  assert.equal(classifyReviewReason('游历发现 3 个问题')?.code, 'traversal-findings');
  assert.equal(classifyReviewReason('游历发现 3 个')?.code, undefined);
  assert.equal(classifyReviewReason('个问题')?.code, undefined);
  assert.equal(classifyReviewReason('像素差异超过阈值')?.code, 'diff-threshold');
  assert.equal(classifyReviewReason('像素差异')?.code, undefined);
  assert.equal(classifyReviewReason('超过阈值')?.code, undefined);
  assert.equal(classifyReviewReason('探索发现确定性异常')?.code, 'explore-deterministic');
  assert.equal(classifyReviewReason('探索发现')?.code, undefined);
  assert.equal(classifyReviewReason('确定性异常')?.code, undefined);
  const mismatchReview = buildReviewReport({
    project: 'p', type: 'web',
    scenes: [{ name: 's', verdict: 'needs_review', reasons: ['基线不一致'], baseline: { status: 'mismatch' }, diff: { status: 'not_applicable' }, screenshots: [] } as any],
  });
  assert.equal(mismatchReview.clusters[0]?.label, '基线信息不一致');
  assert.equal(mismatchReview.clusters[0]?.category, 'baseline');
  assert.equal(mismatchReview.clusters[0]?.deterministicizable, true);
  assert.ok(mismatchReview.clusters[0]?.suggestion);
  snap('edge/reviewMismatch', JSON.stringify(mismatchReview));

  // Summary 单标志与精确边界
  const singleScenes: Array<[string, any]> = [];
  const baseSummary = () => {
    const value: any = baseResult();
    value.scenes = [{ name: 's', baseline: { status: 'ok' } }];
    return value;
  };
  const recorded = baseSummary();
  recorded.summary.recordedScenes = 1;
  singleScenes.push(['recorded', recorded]);

  const exploreRecorded = baseSummary();
  exploreRecorded.explore = { status: 'explored', steps: [], states: [], findings: [], bugs: [], plannerCalls: 0, plannerErrors: 0, plannerTokens: 0, recording: { status: 'recorded' } };
  singleScenes.push(['exploreRecorded', exploreRecorded]);

  const exploreError = baseSummary();
  exploreError.explore = { status: 'explored', steps: [], states: [], findings: [], bugs: [], plannerCalls: 0, plannerErrors: 0, plannerTokens: 0, recording: { status: 'error' } };
  singleScenes.push(['exploreError', exploreError]);

  const temporalOnly = baseSummary();
  temporalOnly.scenes[0].temporal = { summary: 's', anomalies: [], samples: [] };
  singleScenes.push(['temporal', temporalOnly]);

  const timelineOnly = baseSummary();
  timelineOnly.scenes[0].visualTimeline = { summary: 's', anomalies: [{ severity: 'high', description: 'h' }, { severity: 'low', description: 'l' }] };
  singleScenes.push(['timeline', timelineOnly]);

  const replayOnly = baseSummary();
  replayOnly.scenes[0].replayConsistency = { summary: 's', runs: [{}, {}], comparisons: [{ mismatchedFrames: 1 }], anomalies: [{ severity: 'high', description: 'h' }, { severity: 'low', description: 'l' }] };
  singleScenes.push(['replay', replayOnly]);

  const replayClean = baseSummary();
  replayClean.scenes[0].replayConsistency = { summary: 's', runs: [{}, {}], comparisons: [{ mismatchedFrames: 0 }], anomalies: [] };
  singleScenes.push(['replayClean', replayClean]);

  const scriptedOnly = baseSummary();
  scriptedOnly.scenes[0].scriptedCheck = { summary: 's', failed: 0, errored: 2, expectations: [{}, {}], anomalies: [{ severity: 'high', description: 'h' }, { severity: 'low', description: 'l' }] };
  singleScenes.push(['scriptedError', scriptedOnly]);

  const scriptedClean = baseSummary();
  scriptedClean.scenes[0].scriptedCheck = { summary: 's', failed: 0, errored: 0, expectations: [{}, {}], anomalies: [] };
  singleScenes.push(['scriptedClean', scriptedClean]);

  const probeSeriesOnly = baseSummary();
  probeSeriesOnly.scenes[0].probeSeries = { summary: 's', samples: 3, anomalies: [{ severity: 'high', description: 'h' }, { severity: 'low', description: 'l' }] };
  singleScenes.push(['probeSeries', probeSeriesOnly]);

  const probeSeriesClean = baseSummary();
  probeSeriesClean.scenes[0].probeSeries = { summary: 's', samples: 3, anomalies: [] };
  singleScenes.push(['probeSeriesClean', probeSeriesClean]);

  const engineMix = baseSummary();
  engineMix.summary.probeChecks = 1;
  engineMix.summary.probeScenes = 1;
  engineMix.scenes[0].probes = [
    { status: 'sampled', engine: { bridge: 'verified', warnings: ['w1', 'w2'] } },
    { status: 'sampled', engine: { bridge: 'absent', warnings: [] } },
    { status: 'failed' },
  ];
  singleScenes.push(['engineMix', engineMix]);

  const traversalMix = baseSummary();
  traversalMix.scenes[0].traversals = [{ dimension: '3d' }, { dimension: '2d' }];
  traversalMix.summary.traversalSteps = 1;
  traversalMix.summary.traversalFindings = 0;
  singleScenes.push(['traversalMix', traversalMix]);

  const traversalEmpty = baseSummary();
  traversalEmpty.scenes[0].traversals = [];
  singleScenes.push(['traversalEmpty', traversalEmpty]);

  const summaryEdges: any = baseSummary();
  summaryEdges.bugHistory = {
    status: 'updated', tracked: 1, open: 0, newBugs: 0, recurringBugs: 0, notSeenBugs: 0, path: 'h.json',
    notSeen: [{ title: 'a'.repeat(60), lastSeenRun: 'r', missedRuns: 1 }, { title: 'b', lastSeenRun: 'r', missedRuns: 1 }, { title: 'c', lastSeenRun: 'r', missedRuns: 1 }],
  };
  summaryEdges.explore = {
    status: 'explored', steps: [], states: [], findings: [], bugs: [], plannerCalls: 0, plannerErrors: 0, plannerTokens: 0,
    strategy: { enabled: false, status: 'disabled', sources: [], hints: [], warnings: [] },
  };
  summaryEdges.cost = { sources: [{ label: 'a', costUsd: undefined }], exceeded: false, unpricedCalls: 0, totalUsd: 1, limitUsd: 2 };
  summaryEdges.spec = { status: 'approved', changedSections: [], baselineBinding: undefined };
  summaryEdges.reasons = ['1', '2', '3', '4', '5', '6'];
  summaryEdges.artifacts = { ...summaryEdges.artifacts, causalJson: undefined, adapterDiffJson: undefined };
  summaryEdges.adapterDiff = { summary: { total: 1, same: 1, changed: 0, added: 0, removed: 0, noReference: 0, errors: 0 }, reference: {} };
  const texts = singleScenes.map(([name, value]) => `${name}\n${renderConsoleSummary(value, 'r')}`);
  texts.push(`summaryEdges\n${renderConsoleSummary(summaryEdges, 'r')}`);
  snap('edge/summaryVariants', texts.join('\n===---===\n'));
  const edgesText = renderConsoleSummary(summaryEdges, 'r');
  assert.ok(edgesText.includes('a'.repeat(40)));
  assert.ok(!edgesText.includes('a'.repeat(41)));
  assert.ok(!edgesText.includes('其余 0 个见报告'));
  assert.ok(!edgesText.includes('其余 0 条见报告'));
  assert.ok(edgesText.includes('预算 $2.000000'));
});

test('残余边界：多元素拼接、缺失可选字段与单条件分支快照', async () => {
  // Markdown common catch 分支中的管道/换行处理
  const circular: any = {};
  circular.self = circular;
  circular.toString = () => 'a|b\nc';
  assert.equal(formatJointValue(circular), 'a\\|b c');
  snap('residual/commonCatch', formatJointValue(circular));

  // Summary 残余分支
  const summaryBase = (): any => {
    const value: any = baseResult();
    value.scenes = [{ name: 's', baseline: { status: 'ok' } }];
    return value;
  };
  const summaryVariants: Array<[string, any]> = [];
  const criticByScene = summaryBase(); criticByScene.summary.criticScenes = 0; criticByScene.scenes[0].critic = { enabled: true, outputs: [] }; summaryVariants.push(['criticByScene', criticByScene]);
  const noCritic = summaryBase(); noCritic.summary.criticScenes = 0; noCritic.scenes[0].critic = { enabled: false }; summaryVariants.push(['noCritic', noCritic]);
  const zeroWarnProbes = summaryBase(); zeroWarnProbes.summary.probeChecks = 1; zeroWarnProbes.summary.probeScenes = 1;
  zeroWarnProbes.scenes[0].probes = [{ status: 'sampled', engine: { bridge: 'absent', warnings: [] } }, { status: 'failed', engine: { bridge: 'verified', warnings: ['x'] } }];
  summaryVariants.push(['zeroWarnProbes', zeroWarnProbes]);
  const mixedTraversal = summaryBase(); mixedTraversal.scenes = [
    { name: 'a', baseline: { status: 'ok' }, traversals: [{ dimension: '3d' }] },
    { name: 'b', baseline: { status: 'ok' } },
  ]; mixedTraversal.summary.traversalSteps = 1; mixedTraversal.summary.traversalFindings = 0; summaryVariants.push(['mixedTraversal', mixedTraversal]);
  const undefinedLimit = summaryBase(); undefinedLimit.risk = { ...undefinedLimit.risk, limits: { max: undefined } }; summaryVariants.push(['undefinedLimit', undefinedLimit]);
  const onlyCheckTypes = summaryBase(); onlyCheckTypes.coverage = { ...onlyCheckTypes.coverage, requiredScenes: [], requiredCheckTypes: ['t'], requiredStates: [], missingCheckTypes: [], missingStates: [] }; summaryVariants.push(['onlyCheckTypes', onlyCheckTypes]);
  const onlyStates = summaryBase(); onlyStates.coverage = { ...onlyStates.coverage, requiredScenes: [], requiredCheckTypes: [], requiredStates: ['st'], missingScenes: [], missingCheckTypes: [], missingStates: [] }; summaryVariants.push(['onlyStates', onlyStates]);
  const enabledNoUpdate = summaryBase(); enabledNoUpdate.explore = { status: 'explored', steps: [], states: [], findings: [], bugs: [], plannerCalls: 0, plannerErrors: 0, plannerTokens: 0, strategy: { enabled: true, status: 'applied', sources: [], hints: [], warnings: [] } }; summaryVariants.push(['enabledNoUpdate', enabledNoUpdate]);
  const errorNoReason = summaryBase(); errorNoReason.explore = { status: 'explored', steps: [], states: [], findings: [], bugs: [], plannerCalls: 0, plannerErrors: 0, plannerTokens: 0, strategy: { enabled: false, status: 'disabled', sources: [], hints: [], warnings: [], profileUpdate: { status: 'error' } } }; summaryVariants.push(['errorNoReason', errorNoReason]);
  const twoSources = summaryBase(); twoSources.cost = { totalUsd: 1, sources: [{ label: 'a', costUsd: 1 }, { label: 'b', costUsd: 2 }], unpricedCalls: 0, exceeded: false }; summaryVariants.push(['twoSources', twoSources]);
  const twoExploreReasons = summaryBase(); twoExploreReasons.explore = { status: 'explored', steps: [], states: [], findings: [], bugs: [], plannerCalls: 0, plannerErrors: 0, plannerTokens: 0, reasons: ['a', 'b'] }; summaryVariants.push(['twoExploreReasons', twoExploreReasons]);
  const twoRiskReasons = summaryBase(); twoRiskReasons.risk = { ...twoRiskReasons.risk, passed: false, limits: { max: 1 }, reasons: ['a', 'b'] }; summaryVariants.push(['twoRiskReasons', twoRiskReasons]);
  snap('residual/summary', summaryVariants.map(([name, value]) => `${name}\n${renderConsoleSummary(value, 'r')}`).join('\n===---===\n'));

  // Review 残余分支
  const diffErrorNoMessage = buildReviewReport({
    project: 'p', type: 'web',
    scenes: [{ name: 's', verdict: 'needs_review', reasons: [''], diff: { status: 'error' }, baseline: { status: 'missing' }, screenshots: [] } as any],
  });
  // 空 message 与空 reason 仍匹配 diff-error
  assert.equal(diffErrorNoMessage.clusters[0]?.code, 'diff-error');
  snap('residual/reviewDiffErrorNoMessage', JSON.stringify(diffErrorNoMessage));
  const diffErrorScene: any = { name: 's', verdict: 'needs_review', reasons: ['boom'], diff: { status: 'error', message: 'boom' }, baseline: { status: 'missing' }, screenshots: [] };
  const diffError = buildReviewReport({ project: 'p', type: 'web', scenes: [diffErrorScene] });
  assert.equal(diffError.clusters[0]?.code, 'diff-error');
  assert.equal(diffError.clusters[0]?.label, '像素比对失败');
  assert.equal(diffError.clusters[0]?.category, 'diff');
  assert.equal(diffError.clusters[0]?.deterministicizable, false);
  snap('residual/reviewDiffError', JSON.stringify(diffError));
  assert.equal(classifyReviewReason('无关', { ...diffErrorScene, baseline: { status: 'mismatch' } })?.code, undefined);
  assert.equal(classifyReviewReason('无关', { ...diffErrorScene, baseline: { status: 'missing' } })?.code, undefined);
  const noShotsScene: any = { name: 's', verdict: 'needs_review', reasons: ['boom'], diff: { status: 'error', message: 'boom' }, baseline: { status: 'missing' } };
  const noShots = buildReviewReport({ project: 'p', type: 'web', scenes: [noShotsScene] });
  assert.ok(!JSON.stringify(noShots).includes('Stryker was here'));
  const manyShots: any = { name: 's', verdict: 'needs_review', reasons: ['boom'], diff: { status: 'error', message: 'boom' }, baseline: { status: 'missing' },
    screenshots: Array.from({ length: 25 }, (_, index) => `shot-${index}.png`), requests: Array.from({ length: 25 }, (_, index) => ({ artifact: `req-${index}.json` })) };
  const manyEvidence = buildReviewReport({ project: 'p', type: 'web', scenes: [manyShots] });
  assert.equal(manyEvidence.clusters[0]?.evidence.length, 20);
  snap('residual/reviewManyEvidence', JSON.stringify(manyEvidence));
  const manyJoint = buildReviewReport({
    project: 'p', type: 'web', scenes: [],
    jointScenarios: [{ name: 'j', verdict: 'needs_review', reasons: ['多检测器共识冲突'], channels: [{ name: 'c', sceneNames: Array.from({ length: 25 }, (_, index) => `s${index}`) }] } as any],
  });
  assert.equal(manyJoint.clusters[0]?.evidence.length, 20);
  snap('residual/reviewManyJoint', JSON.stringify(manyJoint));
  const manyExplore = buildReviewReport({
    project: 'p', type: 'web', scenes: [],
    explore: { verdict: 'needs_review', reasons: ['探索发现确定性异常'], videoEvidence: { clips: Array.from({ length: 25 }, (_, index) => ({ video: `c${index}.mp4` })) } } as any,
  });
  assert.equal(manyExplore.clusters[0]?.evidence.length, 20);
  snap('residual/reviewManyExplore', JSON.stringify(manyExplore));
  const specEmpty = buildReviewReport({
    project: 'p', type: 'web', scenes: [],
    spec: { enabled: true, status: 'pending', changedSections: [], artifact: undefined } as any,
  });
  snap('residual/reviewSpecEmpty', JSON.stringify(specEmpty));

  // HTML/Markdown 文档残余变体
  const rich = JSON.parse(readFileSync(path.join(rootDir, 'test/fixtures/report/rich.json'), 'utf8'));
  const docVariants: Array<[string, any]> = [];
  const docBase = clone(rich);
  docBase.finishedAt = undefined;
  docBase.scenes[0].baseline = { status: 'approved', approvedAt: '2026' };
  docBase.scenes[0].screenshots = [];
  docBase.scenes[0].desktop = {
    window: { title: 'w', bounds: { x: 0, y: 0, width: 1, height: 1 } },
    process: { name: '', pid: 0, alive: true, responding: false },
    controls: Array.from({ length: 41 }, (_, index) => ({ name: `c${index}`, type: 'T', enabled: true, offscreen: false, bounds: { x: 0, y: 0, width: 1, height: 1 }, patterns: [] })),
    logs: [{ path: 'l', text: 'abc' }], snapshot: 's.json', attempts: [{ ok: false, attempt: 1, durationMs: 1 }],
  };
  docBase.review = {
    ...docBase.review, unitCount: 3, needsReview: 2, clusters: [
      { code: 'C1', label: 'L1', category: 'checks', hits: 1, units: ['u'], repeated: false, deterministicizable: true, suggestion: '建议1', evidence: ['e1', 'e2', 'e3'] },
      { code: 'C2', label: 'L2', category: 'checks', hits: 1, units: ['u'], repeated: false, deterministicizable: true, evidence: ['x'] },
    ], unmatchedHits: 1, unmatchedSamples: ['a', 'b'],
  };
  docVariants.push(['docBase', docBase]);
  const docExploreRec = clone(docBase); docExploreRec.explore = { ...docBase.explore, recording: { status: 'recorded', video: 'e.webm', keyframes: [] } }; docVariants.push(['exploreRecorded', docExploreRec]);
  const docExploreErr = clone(docBase); docExploreErr.explore = { ...docBase.explore, recording: { status: 'error', reason: 'x' } }; docVariants.push(['exploreError', docExploreErr]);
  const docSceneErr = clone(docBase); docSceneErr.explore = { ...docBase.explore, recording: undefined }; docSceneErr.scenes[0].recording = { status: 'error', reason: 'x' }; docVariants.push(['sceneError', docSceneErr]);
  const docRecOnly = clone(docBase); docRecOnly.summary.recordedScenes = 1; docRecOnly.summary.keyframes = 1; docRecOnly.scenes[0].recording = undefined; docRecOnly.explore = { ...docBase.explore, recording: undefined };
  docRecOnly.explore.errors = [];
  docVariants.push(['recOnly', docRecOnly]);
  const docBugMix = clone(docBase); docBugMix.explore = { ...docBase.explore, bugs: [
    { id: 'b1', title: 't', severity: 'low', description: 'd', reproducible: true, verification: 'reproduced', attempts: 1, stateLabel: 's', historyStatus: 'new', fingerprint: 'f', artifact: 'a' },
    { id: 'b2', title: 't2', severity: 'low', description: 'd2', reproducible: false, verification: 'visual_only', attempts: 0, stateLabel: 's', historyStatus: 'unknown', fingerprint: 'f2', artifact: 'a2' },
  ] }; docVariants.push(['bugMix', docBugMix]);
  const docNoScenes = clone(docBase); docNoScenes.scenes = []; docNoScenes.explore = undefined; docVariants.push(['noScenesNoExplore', docNoScenes]);
  const docCostNotExceeded = clone(docBase); docCostNotExceeded.cost = { totalUsd: 1, sources: [{ label: 'a', costUsd: 1 }, { label: 'b', costUsd: 2 }], unpricedCalls: 0, limitUsd: 5, exceeded: false }; docVariants.push(['costNotExceeded', docCostNotExceeded]);
  const docCostNoLimit = clone(docBase); docCostNoLimit.cost = { totalUsd: 1, sources: [], unpricedCalls: 0, exceeded: false }; docVariants.push(['costNoLimit', docCostNoLimit]);
  const docPerfNoNotes = clone(docBase); docPerfNoNotes.summary.perfLoads = 1; docPerfNoNotes.summary.perfP95Ms = undefined; docPerfNoNotes.summary.perfBaselineMissing = 0; docPerfNoNotes.summary.perfBaselineRegressions = 0; docVariants.push(['perfNoNotes', docPerfNoNotes]);
  for (const [name, value] of docVariants) {
    snap(`residual/html/${name}`, renderHtml(value));
    snap(`residual/md/${name}`, renderMarkdown(value));
  }

  // 场景 partial 残余
  const captureOnly: any = {
    ...({ name: 's', verdict: 'pass', reasons: [], startedAt: 't', durationMs: 1, checks: [{ id: 'c', source: 's', type: 't', status: 'pass', description: 'd|1', detail: 'a|b\nc' }], actions: [], screenshots: [], capture: { consoleErrors: [], pageErrors: [], networkFailures: [], warnings: [] }, baseline: { status: 'candidate' }, diff: { status: 'not_applicable' } }),
  };
  assert.ok(mdRenderCapture(captureOnly).includes('控制台错误：0 条'));
  assert.ok(renderCapture({ ...captureOnly, desktop: undefined }).includes('未捕获控制台错误'));
  const captureMulti: any = { ...captureOnly, capture: { consoleErrors: Array.from({ length: 8 }, (_, i) => ({ text: `e${i}`, location: i ? 'l' : undefined })), pageErrors: [{ text: 'p' }], networkFailures: [{ status: 0, url: 'u' }], warnings: ['w1', 'w2'] } };
  snap('residual/captureMultiMd', mdRenderCapture(captureMulti));
  snap('residual/captureMultiHtml', renderCapture(captureMulti));
  const desktopNoAttempts: any = { ...captureOnly, desktop: { window: { title: 'w', bounds: { x: 0, y: 0, width: 1, height: 1 } }, process: { name: 'p', pid: 1, alive: true, responding: false }, controls: Array.from({ length: 40 }, () => ({ name: 'c', type: 'T', enabled: true, offscreen: false, bounds: { x: 0, y: 0, width: 1, height: 1 }, patterns: [] })), logs: [{ path: 'l', text: 'a' }], snapshot: 's.json' } };
  const desktopOverflow: any = { ...desktopNoAttempts, desktop: { ...desktopNoAttempts.desktop, controls: Array.from({ length: 41 }, () => ({ name: 'c', type: 'T', enabled: true, offscreen: false, bounds: { x: 0, y: 0, width: 1, height: 1 }, patterns: [] })) } };
  snap('residual/desktopMd', mdRenderDesktop(desktopNoAttempts) + '\n---\n' + mdRenderDesktop(desktopOverflow));
  snap('residual/desktopHtml', renderDesktop(desktopNoAttempts) + renderDesktop(desktopOverflow));
  const mixedProcess: any = { ...desktopNoAttempts, desktop: { ...desktopNoAttempts.desktop, process: { name: 'p', pid: 1, alive: true, responding: false } } };
  const mixedProcess2: any = { ...desktopNoAttempts, desktop: { ...desktopNoAttempts.desktop, process: { name: 'p', pid: 1, alive: false, responding: true } } };
  snap('residual/desktopProcessMd', mdRenderDesktop(mixedProcess) + mdRenderDesktop(mixedProcess2));
  snap('residual/desktopProcessHtml', renderDesktop(mixedProcess) + renderDesktop(mixedProcess2));
  const adapterOnlyNoHil: any = { ...captureOnly, requests: [{ index: 1, name: 'r', method: 'GET', url: 'u', ok: true, status: undefined, latencyMs: 1, artifact: 'r.json' }, { index: 2, name: 'r2', method: 'GET', url: 'u', ok: false, error: 'e', latencyMs: 1, artifact: 'r2.json' }], executions: [{ index: 1, name: 'e', command: 'c', exitCode: undefined, durationMs: 1, changedFiles: [], artifact: 'e.json' }], libraryRuns: [{ index: 1, name: 'l', command: 'c', exitCode: undefined, durationMs: 1, artifact: 'l.json' }, { index: 2, name: 'l2', command: 'c2', exitCode: 1, durationMs: 1, reportError: 'e', artifact: 'l2.json' }], perfLoads: [{ index: 1, name: 'p', method: 'GET', url: 'u', total: 1, failure: 0, errorRate: 0, rps: 1, p50Ms: 1, p95Ms: 1, p99Ms: 1, artifact: 'p.json', baseline: { status: 'ok', baseline: { p95Ms: 1 }, current: { p95Ms: 1 }, tolerancePct: 5 } }, { index: 2, name: 'p2', method: 'GET', url: 'u', total: 1, failure: 0, errorRate: 0, rps: 1, p50Ms: 1, p95Ms: 1, p99Ms: 1, artifact: 'p2.json' }], embedded: { mode: 'tcp', summary: 's', artifact: 'e.json', frames: [{ index: 1, name: 'f', sent: 'AA', status: 'fail', artifact: 'f.json' }], logs: [] } };
  snap('residual/adapterNoHilHtml', htmlRenderAdapterEvidence(adapterOnlyNoHil));
  snap('residual/adapterNoHilMd', mdRenderAdapterEvidence(adapterOnlyNoHil));
  assert.ok(mdRenderAdapterEvidence({ ...adapterOnlyNoHil, perfLoads: [adapterOnlyNoHil.perfLoads[1]] }).includes('#### 性能压测序列'));
  const visionAlt: any = { ...captureOnly, vision: { status: 'failed' } };
  const visionIssueNoSuggestion: any = { ...captureOnly, vision: { status: 'evaluated', outputs: [], votes: [{ checkId: 'v', description: 'd', conflict: false, reason: 'r', verdict: 'unknown', providerVerdicts: [], issues: [{ severity: 'low', type: 't', description: 'd' }] }] } };
  snap('residual/visionAltHtml', htmlRenderVision(visionAlt) + htmlRenderVision(visionIssueNoSuggestion));
  snap('residual/visionAltMd', mdRenderVision(visionAlt) + mdRenderVision(visionIssueNoSuggestion));
  const temporalAlt: any = { ...captureOnly, temporal: { summary: 's', anomalies: [{ severity: 'high', description: 'h1' }, { severity: 'high', description: 'h2' }, { severity: 'low', description: 'l1' }], samples: [] }, visualTimeline: { summary: 's', anomalies: [{ severity: 'high', description: 'h1' }, { severity: 'high', description: 'h2' }, { severity: 'low', description: 'l1' }] }, probeSeries: { summary: 's', samples: 0, anomalies: [{ severity: 'high', description: 'h1' }, { severity: 'high', description: 'h2' }, { severity: 'low', description: 'l1' }] }, replayConsistency: { summary: 's', runs: [], comparisons: [], anomalies: [{ severity: 'high', description: 'h1' }, { severity: 'high', description: 'h2' }, { severity: 'low', description: 'l1' }] }, scriptedCheck: { summary: 's', failed: 0, errored: 0, expectations: [], anomalies: [{ severity: 'high', description: 'h1' }, { severity: 'high', description: 'h2' }, { severity: 'low', description: 'l1' }] } };
  const videoMulti: any = { ...captureOnly, videoEvidence: { clips: [{ id: 'c', video: 'c.mp4', source: 'timeline', timelineRun: 'r', frameIndex: 1, startMs: 1000, durationMs: 500, anomalies: [{ kind: 'k1', severity: 'high', frameIndex: 1, atMs: 1500 }, { kind: 'k2', severity: 'low', frameIndex: 2, atMs: 1600 }] }], sheetFrames: [{ tile: 1, source: 'timeline', timelineRun: 'r', frameIndex: 1, atMs: 1 }, { tile: 2, source: 'replay', timelineRun: 'r', frameIndex: 2, atMs: 2 }] } };
  const videoSheetNoContact: any = { ...videoMulti, videoEvidence: { ...videoMulti.videoEvidence, contactSheet: undefined } };
  const advisoryAlt: any = { ...captureOnly, temporalVlmAdvisory: { status: 'ok', note: 'n', providers: [{ provider: 'p', model: 'm', status: 'ok' }, { provider: 'p2', model: 'm2', status: 'error' }] } };
  const probeAlt: any = { ...captureOnly, probes: [{ name: 'p', status: 'sampled', summary: 's', engine: { name: 'e', bridge: 'verified', warnings: ['w1', 'w2'] } }, { name: 'p2', status: 'sampled', summary: 's', engine: { name: 'e', bridge: 'absent', warnings: [] } }], traversals: [{ dimension: '3d', mode: 'path', status: 'completed', summary: 's', steps: [], visited: 0, coverage: 0, findings: [] }, { dimension: '2d', mode: 'path', status: 'completed', summary: 's', steps: [], visited: 0, coverage: 0, findings: [] }] };
  snap('residual/temporalAltHtml', htmlRenderRecordingAndTemporal(temporalAlt) + htmlRenderRecordingAndTemporal(videoMulti) + htmlRenderRecordingAndTemporal(videoSheetNoContact) + htmlRenderRecordingAndTemporal(advisoryAlt));
  snap('residual/temporalAltMd', mdRenderRecordingAndTemporal(temporalAlt) + mdRenderRecordingAndTemporal(videoMulti) + mdRenderRecordingAndTemporal(videoSheetNoContact) + mdRenderRecordingAndTemporal(advisoryAlt));
  snap('residual/probeAltHtml', htmlRenderProbesAndTraversals(probeAlt));
  snap('residual/probeAltMd', mdRenderProbesAndTraversals(probeAlt));
  const diffOrA: any = { ...captureOnly, baseline: { status: 'not_applicable' }, diff: { status: 'compared', ratio: 0, threshold: 1 } };
  const diffOrB: any = { ...captureOnly, baseline: { status: 'approved' }, diff: { status: 'not_applicable' } };
  snap('residual/diffOr', renderDiff(diffOrA) + '\n' + renderDiff(diffOrB));
  const criticAltA: any = { ...captureOnly, critic: { status: 'evaluated', providers: [], outputs: [], issues: [], layoutScore: 3, conflict: false, tokens: 0, ruleIssues: [] } };
  const criticAltB: any = { ...captureOnly, critic: { status: 'evaluated', providers: [], outputs: [], issues: [], aestheticScore: 4, conflict: false, tokens: 0, ruleIssues: [] } };
  const criticNoGap: any = { ...captureOnly, critic: { status: 'evaluated', providers: [], outputs: [], issues: [], layoutScore: 3, aestheticScore: 4, conflict: false, tokens: 0, ruleIssues: [] } };
  snap('residual/criticAltMd', mdRenderCritic(criticAltA) + mdRenderCritic(criticAltB) + mdRenderCritic(criticNoGap));

  // 探索残余变体
  const exploreBase: any = {
    adapter: 'web', goal: 'g', status: 'explored', verdict: 'needs_review', reasons: [],
    usage: { steps: 0, minutes: 0, tokens: 0 }, budget: { maxSteps: 1, maxMinutes: 1, maxTokens: 1 },
    plannerCalls: 0, plannerErrors: 0, plannerTokens: 0,
    steps: [], states: [], edges: [], findings: [], bugs: [],
  };
  const exploreVariants: Array<[string, any]> = [];
  exploreVariants.push(['webNoBugs', { ...exploreBase }]);
  exploreVariants.push(['bugsEdge', { ...exploreBase, bugs: [
    { id: 'b1', title: 't', severity: 'low', description: 'd', reproducible: true, verification: 'reproduced', attempts: 1, stateLabel: 's', historyStatus: 'recurring', fingerprint: 'f', artifact: 'a', videoClip: 'v.mp4', minimizedSteps: [] },
    { id: 'b2', title: 't2', severity: 'low', description: 'd2', reproducible: false, verification: 'visual_only', attempts: 0, stateLabel: 's', historyStatus: 'unknown', fingerprint: 'f2', artifact: 'a2', videoTimeMs: 1000 },
  ] }]);
  exploreVariants.push(['chaosFailNoError', { ...exploreBase, chaos: { status: 'skipped', usage: { steps: 0, minutes: 0, tokens: 0 }, budget: { maxSteps: 1, maxMinutes: 1, maxTokens: 1 }, strategies: [], experiments: [{ id: 'e', strategy: 'x', title: 't', ok: false, actions: [], findingCount: 0 }], composer: false, hypotheses: 0, hypothesisErrors: 0, tokens: 0, findings: 0 } }]);
  exploreVariants.push(['strategyNoUpdate', { ...exploreBase, strategy: { enabled: true, status: 'applied', sources: [], hints: [], warnings: [] } }]);
  exploreVariants.push(['strategySkippedNoPath', { ...exploreBase, strategy: { enabled: true, status: 'applied', sources: [], hints: [], warnings: [], profileUpdate: { status: 'skipped' } } }]);
  exploreVariants.push(['strategyPathNoUpdate', { ...exploreBase, strategy: { enabled: true, status: 'applied', sources: [], hints: [], warnings: [], profileUpdate: { status: 'error' } } }]);
  exploreVariants.push(['recordingNoVideo', { ...exploreBase, recording: { status: 'recorded', keyframes: [] } }]);
  exploreVariants.push(['reasonsTwo', { ...exploreBase, reasons: ['r1', 'r2'] }]);
  exploreVariants.push(['stepsShots', { ...exploreBase, steps: [{ index: 1, stateId: 's', stateLabel: 'l', action: 'a', ok: true, change: { urlChanged: false, domChanged: false, visualChanged: false, networkDelta: 0, consoleDelta: 0 }, thought: '', screenshot: 'a.png' }, { index: 2, stateId: 's2', stateLabel: 'l2', action: 'b', ok: false, error: 'e', change: { urlChanged: false, domChanged: false, visualChanged: false, networkDelta: 0, consoleDelta: 0 }, thought: '', screenshot: 'b.png' }], states: [{ id: 's', label: 'l', url: 'u', firstStep: 1, visits: 1, elements: 0, screenshot: 'a.png' }], edges: [{ from: 's', to: 's2', action: 'a', stepIndex: 1 }] }]);
  const causalVariant: any = {
    status: 'ran', evidence: [{ id: 'e', system: 'web', kind: 'k', summary: 's', bad: false, artifact: 'a' }],
    seams: [{ seam: 's', label: 'l', systems: [], observations: 0, hypotheses: 0 }, { seam: 's2', label: 'l2', systems: ['web'], observations: 1, hypotheses: 1 }],
    hypotheses: [], rejected: [{ title: 't', evidence: ['e1', 'e2'], reason: 'r' }, { title: 't2', evidence: [], reason: 'r2' }], calls: 0, errors: 0, totalTokens: 0,
  };
  for (const [name, value] of exploreVariants) {
    const result: any = baseResult(); result.explore = { ...value, verdict: 'needs_review' };
    snap(`residual/exploreHtml/${name}`, htmlRenderExplore(result));
    snap(`residual/exploreMd/${name}`, mdRenderExplore(result));
  }
  const causalResult: any = baseResult(); causalResult.causal = causalVariant; causalResult.summary.causalSeamTypes = 1;
  snap('residual/causalHtml', htmlRenderCausal(causalResult));
  snap('residual/causalMd', mdRenderCausal(causalResult));

  // 运行级残余
  const runEdge: any = baseResult();
  runEdge.artifacts = {};
  runEdge.spec = { enabled: true, status: 'pending', changedSections: [], baselineBinding: { screenshots: 0, verifiedScreenshots: 0, perf: 0, scenes: [], perfRefs: [] }, boundary: 'b', rulesHash: 'r' };
  runEdge.reviewExceptions = { enabled: true, status: 'invalid', autoClose: false, applied: [], ignored: [], boundary: 'b' };
  runEdge.consensus = { enabled: true, verdictImpact: 'other', passed: 0, failed: 0, conflicts: 0, incomplete: 0, boundary: 'b', reasons: [],
    groups: [{ id: 'g', status: 'other', verdictImpact: 'other', detectors: [{ kind: 'k', ref: 'r', status: 'other', detail: 'd' }] }] };
  runEdge.security = { status: 'ok', mode: 'standard', verdictImpact: 'other', sandbox: { mode: 'none', available: true },
    summary: { open: 0, accepted: 0, falsePositive: 0, scannerErrors: 0, requiredMissing: 0, critical: 0, high: 0, medium: 0, low: 0, info: 0 },
    reasons: ['r1', 'r2'], scanners: [{ id: 's', status: 'ok', required: false, findingCount: 0, durationMs: 0 }], findings: [], artifacts: { json: 'j', sarif: 's' } };
  runEdge.coverage = { passed: true, requiredScenes: ['s'], missingScenes: [], requiredCheckTypes: [], missingCheckTypes: [], requiredStates: [], missingStates: [], notes: [] };
  runEdge.risk = { passed: false, reasons: ['a', 'b'], limits: { max: 1 }, usage: { deterministicFailures: 0, unknown: 0, visualConflicts: 0, autonomousHighIssues: 1, chaosHighIssues: 0 } };
  runEdge.adapterDiff = { reference: { runId: 'r' }, summary: { total: 0, same: 0, changed: 0, added: 0, removed: 0, noReference: 0, errors: 0 }, items: [] };
  runEdge.review = { ...runEdge.review, unitCount: 4, needsReview: 1, passed: 3, blocked: 0, reviewRate: 0.25, clusters: Array.from({ length: 4 }, (_, i) => ({ code: `C${i}`, label: `L${i}`, category: 'checks', hits: 1, units: ['u'], repeated: false, deterministicizable: true, suggestion: `s${i}`, samples: [], evidence: ['e1', 'e2', 'e3'] })), unmatchedHits: 0, unmatchedSamples: [] };
  const runVariants: Array<[string, any]> = [['runEdge', runEdge]];
  const covCheck = clone(runEdge); covCheck.coverage = { ...runEdge.coverage, requiredScenes: [], requiredCheckTypes: ['t'], requiredStates: [] }; runVariants.push(['covCheck', covCheck]);
  const covState = clone(runEdge); covState.coverage = { ...runEdge.coverage, requiredScenes: [], requiredCheckTypes: [], requiredStates: ['s'] }; runVariants.push(['covState', covState]);
  const covScenesMissing = clone(runEdge); covScenesMissing.coverage = { ...runEdge.coverage, requiredScenes: ['s'], missingScenes: ['m'], requiredCheckTypes: [], requiredStates: [] }; runVariants.push(['covScenesMissing', covScenesMissing]);
  const covCheckMissing = clone(runEdge); covCheckMissing.coverage = { ...runEdge.coverage, requiredScenes: [], requiredCheckTypes: ['t'], missingCheckTypes: ['m'], requiredStates: [] }; runVariants.push(['covCheckMissing', covCheckMissing]);
  const riskAutoOnly = clone(runEdge); riskAutoOnly.risk = { ...runEdge.risk, usage: { ...runEdge.risk.usage, autonomousHighIssues: 1, chaosHighIssues: 0 } }; runVariants.push(['riskAutoOnly', riskAutoOnly]);
  const riskChaosOnly = clone(runEdge); riskChaosOnly.risk = { ...runEdge.risk, usage: { ...runEdge.risk.usage, autonomousHighIssues: 0, chaosHighIssues: 1 } }; runVariants.push(['riskChaosOnly', riskChaosOnly]);
  for (const [name, value] of runVariants) {
    snap(`residual/runHtml/${name}`, htmlRenderReviewExceptions(value) + htmlRenderSpec(value) + htmlRenderConsensus(value) + htmlRenderSecurity(value) + htmlRenderGates(value) + renderAdapterDiffSection(value) + htmlRenderReview(value));
    snap(`residual/runMd/${name}`, mdRenderReviewExceptions(value) + mdRenderSpec(value) + mdRenderConsensus(value) + mdRenderSecurity(value) + mdRenderGates(value) + mdRenderAdapterDiffs(value) + mdRenderReview(value));
  }
  const joinDiff = clone(runEdge); joinDiff.adapterDiff = { reference: { runId: 'r' }, summary: { total: 101, same: 98, changed: 2, added: 0, removed: 0, noReference: 0, errors: 1 }, items: [
    { kind: 'api', scene: 's', name: 'c', status: 'changed', changes: Array.from({ length: 20 }, (_, i) => ({ kind: 'changed', path: `p${i}`, before: 'b', after: 'a' })) },
    { kind: 'api', scene: 's', name: 'e', status: 'error', changes: [] },
    ...Array.from({ length: 99 }, (_, i) => ({ kind: 'api', scene: `s${i}`, name: `n${i}`, status: 'same', changes: [] })),
  ] };
  snap('residual/manyDiffMd2', mdRenderAdapterDiffs(joinDiff));
  snap('residual/manyDiffHtml2', renderAdapterDiffSection(joinDiff));

  // metrics 残余
  const root = mkdtempSync(path.join(os.tmpdir(), 'eyeguard-metrics-res-'));
  try {
    const emptyMetrics = await buildReviewMetrics(configFor(root));
    snapMetrics('residual/metricsEmpty', emptyMetrics);
    const runsDir = path.join(root, '.eyeguard', 'runs');
    await mkdir(runsDir, { recursive: true });
    const putRun = async (name: string, result: any): Promise<void> => {
      const dir = path.join(runsDir, name);
      await mkdir(dir, { recursive: true });
      await writeFile(path.join(dir, 'result.json'), JSON.stringify(result), 'utf8');
    };
    await putRun('reviewed', { ...baseResult(), runId: 'reviewed', createdAt: '2026-12-01T00:00:00.000Z', review: { ...baseResult().review, unitCount: 2, needsReview: 1, passed: 1, blocked: 0, clusters: [] } });
    await putRun('legacy', { ...baseResult(), runId: 'legacy', createdAt: '2026-12-02T00:00:00.000Z' });
    await putRun('oldest', { ...baseResult(), runId: 'oldest', createdAt: '2026-12-03T00:00:00.000Z' });
    await putRun('bad-summary', { ...baseResult(), runId: 'bad-summary', createdAt: '2026-12-04T00:00:00.000Z', summary: null, scenes: [] });
    await putRun('bad-scenes', { ...baseResult(), runId: 'bad-scenes', createdAt: '2026-12-05T00:00:00.000Z', scenes: {} });
    const ordered = await buildReviewMetrics(configFor(root), { limit: 2 });
    snapMetrics('residual/metricsOrderLimit', ordered);
    assert.equal(ordered.window.scanned, 3);
    assert.equal(ordered.window.runs, 2);
    assert.deepEqual(ordered.series.map((point) => point.runId), ['legacy', 'oldest']);
    // 审计通过但无漏检 / 两次通过审计一次漏检
    const auditBase = { ...baseResult(), createdAt: '2026-12-10T00:00:00.000Z' };
    const passDir = path.join(runsDir, 'pass-only');
    await mkdir(passDir, { recursive: true });
    await writeFile(path.join(passDir, 'result.json'), JSON.stringify({ ...auditBase, runId: 'pass-only', verdict: 'pass' }), 'utf8');
    await writeFile(path.join(passDir, 'triage.json'), JSON.stringify({ schema: 'eyeguard.triage/1', runId: 'pass-only', project: 'proj', updatedAt: 'x', entries: [{ outcome: 'audit_pass', at: 'x' }] }), 'utf8');
    const pass2Dir = path.join(runsDir, 'pass-missed');
    await mkdir(pass2Dir, { recursive: true });
    await writeFile(path.join(pass2Dir, 'result.json'), JSON.stringify({ ...auditBase, runId: 'pass-missed', verdict: 'pass', createdAt: '2026-12-11T00:00:00.000Z' }), 'utf8');
    await writeFile(path.join(pass2Dir, 'triage.json'), JSON.stringify({ schema: 'eyeguard.triage/1', runId: 'pass-missed', project: 'proj', updatedAt: 'x', entries: [{ outcome: 'audit_missed_defect', at: 'x' }] }), 'utf8');
    const onlyAudit = await buildReviewMetrics(configFor(root), { limit: 10 });
    assert.equal(onlyAudit.triage.auditedPassRuns, 2);
    assert.equal(onlyAudit.triage.missedDefectRuns, 1);
    assert.equal(onlyAudit.triage.falsePassRate, 0.5);
    snapMetrics('residual/metricsAudit', onlyAudit);
    const zeroUnitsDir = mkdtempSync(path.join(os.tmpdir(), 'eyeguard-metrics-zero-'));
    try {
      const zDir = path.join(zeroUnitsDir, '.eyeguard', 'runs', 'zero');
      await mkdir(zDir, { recursive: true });
      await writeFile(path.join(zDir, 'result.json'), JSON.stringify({ ...baseResult(), runId: 'zero', createdAt: '2026-12-01T00:00:00.000Z', review: { ...baseResult().review, unitCount: 0, needsReview: 0 } }), 'utf8');
      const zeroMetrics = await buildReviewMetrics(configFor(zeroUnitsDir));
      assert.equal(zeroMetrics.units.total, 0);
      assert.equal(zeroMetrics.reviewRate, 0);
      assert.equal(zeroMetrics.reviewsPerThousandRuns, 0);
      snapMetrics('residual/metricsZeroUnits', zeroMetrics);
    } finally { await rm(zeroUnitsDir, { recursive: true, force: true }); }
    // triage 过滤边界：异常旧条目（运行级带 unit、单元级缺 unit）
    const tDir = mkdtempSync(path.join(os.tmpdir(), 'eyeguard-triage-res-'));
    try {
      await writeFile(path.join(tDir, 'triage.json'), JSON.stringify({ schema: TRIAGE_SCHEMA, runId: 'r', project: 'proj', updatedAt: 'x', entries: [
        { outcome: 'audit_pass', unit: 'x', at: 'x' },
        { outcome: 'defect', at: 'x' },
      ] }), 'utf8');
      const z = { ...baseResult(), verdict: 'pass' } as RunResult;
      const tFile = await recordTriage(tDir, z, { outcome: 'audit_pass' });
      assert.equal(tFile.entries.length, 2);
      assert.equal(tFile.entries.some((entry) => entry.outcome === 'audit_pass' && entry.unit === 'x'), false);
      assert.equal(tFile.entries.some((entry) => entry.outcome === 'defect'), true);
      snap('residual/triageFilter', JSON.stringify(tFile.entries.map((entry) => entry.outcome)));
    } finally { await rm(tDir, { recursive: true, force: true }); }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('报告残余收尾：多元素、阈值与未覆盖分支快照', async () => {
  const baseScene: any = { name: 's', verdict: 'needs_review', reasons: [], startedAt: 't', durationMs: 1, checks: [], actions: [], screenshots: [], capture: { consoleErrors: [], pageErrors: [], networkFailures: [], warnings: [] }, baseline: { status: 'candidate' }, diff: { status: 'not_applicable' } };
  // HTML/Markdown 场景：视觉多问题、videoEvidence contactSheet 组合、advisory 多问题
  const visionTwo: any = { ...baseScene, vision: { status: 'evaluated', outputs: [], votes: [{ checkId: 'v', description: 'd', conflict: false, reason: 'r', verdict: 'unknown', providerVerdicts: [], issues: [{ severity: 'high', type: 't', description: 'd1', suggestion: 's' }, { severity: 'low', type: 't2', description: 'd2' }] }] } };
  snap('tail/visionTwoHtml', htmlRenderVision(visionTwo));
  const advisoryTwoIssues: any = { ...baseScene, temporalVlmAdvisory: { status: 'ok', note: 'n', providers: [{ provider: 'p', model: 'm', status: 'ok', summary: 's', issues: [{ severity: 'warn', description: 'd1' }, { severity: 'warn', description: 'd2' }] }] } };
  const sheetEmpty: any = { ...baseScene, videoEvidence: { clips: [], warning: 'w', contactSheet: 'sheet.png', sheetFrames: [] } };
  const sheetTwo: any = { ...baseScene, videoEvidence: { clips: [], warning: 'w', contactSheet: 'sheet.png', sheetFrames: [{ tile: 1, source: 'timeline', timelineRun: 'r', frameIndex: 1, atMs: 1 }, { tile: 2, source: 'replay', timelineRun: 'r', frameIndex: 2, atMs: 2 }] } };
  snap('tail/videoEvidenceHtml', htmlRenderRecordingAndTemporal(advisoryTwoIssues) + htmlRenderRecordingAndTemporal(sheetEmpty) + htmlRenderRecordingAndTemporal(sheetTwo));
  snap('tail/videoEvidenceMd', mdRenderRecordingAndTemporal(advisoryTwoIssues) + mdRenderRecordingAndTemporal(sheetEmpty) + mdRenderRecordingAndTemporal(sheetTwo));
  // Markdown 场景：无 detail 检查项、录屏无 video、advisory issue 无 region、无 baseline 的 perfLoads
  const mdSceneAlt: any = { ...baseScene, checks: [{ id: 'c', source: 's', type: 't', status: 'pass', description: 'd' }], recording: { status: 'recorded', keyframes: [] }, temporalVlmAdvisory: { status: 'ok', note: 'n', providers: [{ provider: 'p', model: 'm', status: 'ok', summary: 's', issues: [{ severity: 'warn', type: 't', description: 'd' }] }] }, perfLoads: [{ index: 1, name: 'p', method: 'GET', url: 'u', total: 1, failure: 0, errorRate: 0, rps: 1, p50Ms: 1, p95Ms: 1, p99Ms: 1, artifact: 'p.json' }] };
  snap('tail/mdSceneMd', mdRenderChecks(mdSceneAlt) + '\n' + mdRenderRecordingAndTemporal(mdSceneAlt) + '\n' + mdRenderAdapterEvidence(mdSceneAlt));
  // Markdown 探索：无 edges/无截图/13 张截图/失败步骤无 error
  const exploreBase: any = { adapter: 'web', goal: 'g', status: 'explored', verdict: 'needs_review', reasons: [], usage: { steps: 0, minutes: 0, tokens: 0 }, budget: { maxSteps: 1, maxMinutes: 1, maxTokens: 1 }, plannerCalls: 0, plannerErrors: 0, plannerTokens: 0, steps: [], states: [], edges: [], findings: [], bugs: [] };
  const expEdgesEmpty: any = { ...exploreBase, states: [{ id: 's', label: 'l', url: 'u', firstStep: 1, visits: 1, elements: 0 }] };
  const expNoShots: any = { ...exploreBase, steps: [{ index: 1, stateId: 's', stateLabel: 'l', action: 'a', ok: true, change: { urlChanged: false, domChanged: false, visualChanged: false, networkDelta: 0, consoleDelta: 0 }, thought: '' }] };
  const expFailNoError: any = { ...exploreBase, steps: [{ index: 1, stateId: 's', stateLabel: 'l', action: 'a', ok: false, change: { urlChanged: false, domChanged: false, visualChanged: false, networkDelta: 0, consoleDelta: 0 }, thought: '' }] };
  const expManyShots: any = { ...exploreBase, steps: Array.from({ length: 13 }, (_, i) => ({ index: i + 1, stateId: 's', stateLabel: 'l', action: 'a', ok: true, change: { urlChanged: false, domChanged: false, visualChanged: false, networkDelta: 0, consoleDelta: 0 }, thought: '', screenshot: `s${i}.png` })) };
  const expAltResult: any = baseResult();
  for (const [name, value] of [['edgesEmpty', expEdgesEmpty], ['noShots', expNoShots], ['failNoError', expFailNoError], ['manyShots', expManyShots]] as Array<[string, any]>) {
    expAltResult.explore = value;
    snap(`tail/exploreMd/${name}`, mdRenderExplore(expAltResult));
    snap(`tail/exploreHtml/${name}`, htmlRenderExplore(expAltResult));
  }

  // 运行级：spec 无 approvedAt/多 perfRefs、coverage 多值、risk 未超限、consensus 变体、联合原因 2 项
  const runBase: any = baseResult();
  runBase.review = { ...runBase.review, unitCount: 0, clusters: [] };
  runBase.coverage = { passed: false, requiredScenes: ['a', 'b'], missingScenes: ['c', 'd'], requiredCheckTypes: ['t1', 't2'], missingCheckTypes: ['u1', 'u2'], requiredStates: ['s1', 's2'], missingStates: ['m1', 'm2'], notes: ['n1', 'n2'] };
  runBase.risk = { passed: true, reasons: [], limits: { max: 1 }, usage: { deterministicFailures: 0, unknown: 0, visualConflicts: 0, autonomousHighIssues: 0, chaosHighIssues: 0 } };
  runBase.spec = { enabled: true, status: 'pending', changedSections: ['a', 'b'], boundary: 'b', approvedBy: 'alice', expiresAt: '2027', baselineBinding: { screenshots: 2, verifiedScreenshots: 1, perf: 2, scenes: ['a', 'b'], perfRefs: ['p1', 'p2'] } };
  runBase.reviewExceptions = { enabled: true, status: 'applied', autoClose: true, applied: [], ignored: [], boundary: 'b' };
  runBase.consensus = { enabled: true, verdictImpact: 'needs_review', passed: 1, failed: 1, conflicts: 1, incomplete: 1, boundary: 'b', reasons: ['r1', 'r2'],
    groups: [
      { id: 'g1', status: 'fail', verdictImpact: 'needs_review', detectors: [{ kind: 'k', ref: 'r', status: 'ok', detail: 'd' }] },
      { id: 'g2', status: 'pass', verdictImpact: 'pass', detectors: [] },
      { id: 'g3', status: 'other', verdictImpact: 'other', detectors: [] },
    ] };
  runBase.security = { status: 'ok', mode: 'standard', verdictImpact: 'other', sandbox: { mode: 'none', available: true }, summary: { open: 0, accepted: 0, falsePositive: 0, scannerErrors: 0, requiredMissing: 0, critical: 0, high: 0, medium: 0, low: 0, info: 0 }, reasons: ['r1', 'r2'], scanners: [], findings: [], artifacts: { json: 'j', sarif: 's' } };
  runBase.adapterDiff = { reference: { runId: 'r' }, summary: { total: 0, same: 0, changed: 0, added: 0, removed: 0, noReference: 0, errors: 0 }, items: [] };
  runBase.joint = { extracted: 0, extractionFailures: 0, scenarios: [{ name: 'j', verdict: 'needs_review', startedAt: 't', durationMs: 1, reasons: ['a', 'b'], channels: [{ name: 'c', adapter: { name: 'A' }, type: 'web', verdict: 'pass', sceneNames: ['s1', 's2'], extracts: [] }], variables: {}, checks: [] }] };
  snap('tail/runHtml', htmlRenderSpec(runBase) + htmlRenderGates(runBase) + htmlRenderConsensus(runBase) + htmlRenderSecurity(runBase) + renderJointSection(runBase) + htmlRenderReviewExceptions(runBase));
  snap('tail/runMd', mdRenderSpec(runBase) + mdRenderGates(runBase) + mdRenderConsensus(runBase) + mdRenderSecurity(runBase) + mdRenderReviewExceptions(runBase));
  assert.deepEqual(RELIABILITY_LABEL, { high: '高', 'medium-high': '中高', medium: '中', low: '低' });
  // 100/31 项适配器差异阈值
  const items100 = Array.from({ length: 100 }, (_, i) => ({ kind: 'api', scene: `s${i}`, name: `n${i}`, status: 'same', changes: [] }));
  const diff100: any = { ...runBase, adapterDiff: { reference: { runId: 'r' }, summary: { total: 100, same: 100, changed: 0, added: 0, removed: 0, noReference: 0, errors: 0 }, items: items100 } };
  const md100 = mdRenderAdapterDiffs(diff100);
  assert.ok(!md100.includes('其余'));
  snap('tail/diff100Md', md100);
  const items31 = Array.from({ length: 31 }, (_, i) => ({ kind: 'api', scene: `s${i}`, name: `n${i}`, status: 'changed', changes: [{ kind: 'changed', path: 'p', before: 'b', after: 'a' }] }));
  const diff31: any = { ...runBase, adapterDiff: { reference: { runId: 'r' }, summary: { total: 31, same: 0, changed: 31, added: 0, removed: 0, noReference: 0, errors: 0 }, items: items31 } };
  const md31 = mdRenderAdapterDiffs(diff31);
  const html31 = renderAdapterDiffSection(diff31);
  assert.equal((md31.match(/^### /gm) ?? []).length, 30);
  assert.equal((html31.match(/<details>/g) ?? []).length, 30);
  snap('tail/diff31Md', md31);
  snap('tail/diff31Html', html31);

  // Review：匹配规则但空 changedSections/无 artifact；未排序聚类排序
  const specMatchedEmpty = buildReviewReport({ project: 'p', type: 'web', scenes: [], spec: { enabled: true, status: 'pending', reason: '验证规格已变更', changedSections: [], artifact: undefined } as any });
  assert.equal(specMatchedEmpty.clusters[0]?.code, 'spec-changed');
  snap('tail/reviewSpecMatchedEmpty', JSON.stringify(specMatchedEmpty));
  const unordered = buildReviewReport({
    project: 'p', type: 'web', scenes: [
      { name: 'u1', verdict: 'needs_review', reasons: ['探索发现确定性异常'], diff: { status: 'not_applicable' }, baseline: { status: 'missing' }, screenshots: [] } as any,
      { name: 'u2', verdict: 'needs_review', reasons: ['多检测器共识冲突', '多检测器共识冲突'], diff: { status: 'not_applicable' }, baseline: { status: 'missing' }, screenshots: [] } as any,
    ],
  });
  assert.deepEqual(unordered.clusters.map((cluster) => cluster.code), ['consensus-conflict', 'explore-deterministic']);
  snap('tail/reviewSort', JSON.stringify(unordered));

  // Summary：错误原因有 path 无 reason；criticScenes>0 但场景未启用；probeSeries 2 高 1 低
  const sumBase = (): any => { const value: any = baseResult(); value.scenes = [{ name: 's', baseline: { status: 'ok' } }]; return value; };
  const sumErrorPath = sumBase(); sumErrorPath.explore = { status: 'explored', steps: [], states: [], findings: [], bugs: [], plannerCalls: 0, plannerErrors: 0, plannerTokens: 0, strategy: { enabled: true, status: 'applied', sources: [], hints: [], warnings: [], profileUpdate: { status: 'error', path: 'p.json' } } };
  const sumCriticOnly = sumBase(); sumCriticOnly.summary.criticScenes = 1; sumCriticOnly.scenes[0].critic = { enabled: false, outputs: [] };
  const sumSeriesHigh = sumBase(); sumSeriesHigh.scenes[0].probeSeries = { summary: 's', samples: 1, anomalies: [{ severity: 'high', description: 'h1' }, { severity: 'high', description: 'h2' }, { severity: 'low', description: 'l' }] };
  const sumTexts = [sumErrorPath, sumCriticOnly, sumSeriesHigh].map((value) => renderConsoleSummary(value, 'r')).join('\n===---===\n');
  snap('tail/summaryTail', sumTexts);
  assert.ok(renderConsoleSummary(sumErrorPath, 'r').includes('档案更新失败（未知原因）'));

  // Metrics：无匹配窗口 + 仅单元级 triage 的 pass 运行不视为已抽检
  const mroot = mkdtempSync(path.join(os.tmpdir(), 'eyeguard-metrics-tail-'));
  try {
    const runsDir = path.join(mroot, '.eyeguard', 'runs');
    await mkdir(runsDir, { recursive: true });
    await writeFile(path.join(runsDir, 'other'), JSON.stringify({ ...baseResult(), project: 'other' }), 'utf8');
    const noMatch = await buildReviewMetrics(configFor(mroot));
    snapMetrics('tail/metricsNoMatch', noMatch);
    assert.deepEqual(noMatch.window, { limit: 10, runs: 0, scanned: 0 });
    const passUnitDir = path.join(runsDir, 'pass-unit');
    await mkdir(passUnitDir, { recursive: true });
    await writeFile(path.join(passUnitDir, 'result.json'), JSON.stringify({ ...baseResult(), runId: 'pass-unit', verdict: 'pass', project: 'proj', createdAt: '2026-12-01T00:00:00.000Z' }), 'utf8');
    await writeFile(path.join(passUnitDir, 'triage.json'), JSON.stringify({ schema: TRIAGE_SCHEMA, runId: 'pass-unit', project: 'proj', updatedAt: 'x', entries: [{ unit: 'u', outcome: 'defect', at: 'x' }] }), 'utf8');
    const unitOnly = await buildReviewMetrics(configFor(mroot));
    assert.equal(unitOnly.triage.auditedPassRuns, 0);
    assert.equal(unitOnly.triage.missedDefectRuns, 0);
    snapMetrics('tail/metricsUnitOnlyPass', unitOnly);
  } finally { await rm(mroot, { recursive: true, force: true }); }
});

test('报告残余收尾2：共识门禁、异常录屏、3D 探针与排序逆序', () => {
  const baseConsensus: any = {
    enabled: true, verdictImpact: 'blocked', passed: 0, failed: 1, conflicts: 0, incomplete: 0,
    boundary: 'b', reasons: [], groups: [],
  };
  const consensus = baseResult();
  (consensus as any).consensus = baseConsensus;
  snap('tail2/consensusBlockedHtml', htmlRenderConsensus(consensus));
  snap('tail2/consensusBlockedMd', mdRenderConsensus(consensus));

  const exploreResult: any = baseResult();
  exploreResult.explore = {
    adapter: 'web', goal: 'g', status: 'explored', verdict: 'needs_review', reasons: [],
    usage: { steps: 0, minutes: 0, tokens: 0 }, budget: { maxSteps: 1, maxMinutes: 1, maxTokens: 1 },
    plannerCalls: 0, plannerErrors: 0, plannerTokens: 0, steps: [], states: [], edges: [], findings: [], bugs: [],
    recording: { status: 'error', video: 'v.mp4', reason: '失败', keyframes: [] },
  };
  snap('tail2/exploreRecordingErrorVideo', htmlRenderExplore(exploreResult));

  const rich = JSON.parse(readFileSync(path.join(rootDir, 'test/fixtures/report/rich.json'), 'utf8'));
  const game3d = clone(rich);
  game3d.type = 'game3d';
  const scene3d = clone(rich.scenes[0]);
  scene3d.traversals = undefined;
  scene3d.probes = [{ name: 'p', status: 'failed' }];
  game3d.scenes = [scene3d];
  snap('tail2/markdownGame3dNoTraversals', renderMarkdown(game3d));

  const sortReport = buildReviewReport({
    project: 'p', type: 'web', scenes: [
      { name: 's1', verdict: 'needs_review', reasons: ['有 1 个 unknown 检查项'], diff: { status: 'not_applicable' }, baseline: { status: 'missing' }, screenshots: [] } as any,
      { name: 's2', verdict: 'needs_review', reasons: ['像素差异超过阈值', '像素差异超过阈值'], diff: { status: 'not_applicable' }, baseline: { status: 'missing' }, screenshots: [] } as any,
    ],
  });
  assert.deepEqual(sortReport.clusters.map((cluster) => cluster.code), ['diff-threshold', 'check-unknown']);
  snap('tail2/reviewSortReverseCode', JSON.stringify(sortReport));
});

test('报告审计输出快照：所有合成样例输出哈希稳定（覆盖未进入 golden fixture 的分支）', () => {
  const update = process.env.UPDATE_GOLDEN === '1';
  const next = Object.fromEntries(Object.entries(auditSnapshots).sort(([a], [b]) => a.localeCompare(b)));
  if (update) {
    writeFileSync(auditHashFile, `${JSON.stringify(next, null, 2)}\n`, 'utf8');
    return;
  }
  assert.ok(existsSync(auditHashFile), `缺少审计输出哈希：${auditHashFile}`);
  const expected = JSON.parse(readFileSync(auditHashFile, 'utf8')) as Record<string, string>;
  assert.deepEqual(auditSnapshots, expected);
});
