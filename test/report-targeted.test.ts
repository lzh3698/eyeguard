import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { buildReviewReport } from '../src/report/review.js';
import { renderConsoleSummary } from '../src/report/summary.js';
import { buildReviewMetrics } from '../src/report/metrics.js';
import { readTriage, recordTriage, triagePath, TRIAGE_SCHEMA } from '../src/report/triage.js';
import type { Config, RunResult } from '../src/types.js';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const fixtureDir = path.join(root, 'test/fixtures/report');
const goldenDir = path.join(root, 'test/golden/report');
const samples = ['api', 'cli', 'web', 'rich'];
const update = process.env.UPDATE_GOLDEN === '1';

function fixture(name: string): RunResult {
  return JSON.parse(readFileSync(path.join(fixtureDir, `${name}.json`), 'utf8')) as RunResult;
}

function reviewFor(result: RunResult): unknown {
  return buildReviewReport({
    project: result.project,
    type: result.type,
    scenes: result.scenes,
    jointScenarios: result.joint?.scenarios,
    explore: result.explore,
    spec: result.spec,
  });
}

function compareGolden(name: string, actual: string, label: string, posixPaths = false): string[] {
  const normalize = (text: string): string => {
    const lf = text.replace(/\r\n/g, '\n');
    // 摘要里的 runDir 由 path.join 拼接：Windows 生成反斜杠、Linux 生成斜杠；
    // 统一成 POSIX 分隔符后 golden 才能跨平台逐字节比较。
    return posixPaths ? lf.replace(/\\/g, '/') : lf;
  };
  const golden = path.join(goldenDir, name);
  const normalized = normalize(actual);
  if (update) {
    writeFileSync(golden, normalized, 'utf8');
    return [];
  }
  if (!existsSync(golden)) return [`缺少 golden 文件：${golden}`];
  const expected = normalize(readFileSync(golden, 'utf8'));
  if (expected === normalized) return [];
  return [`${label} 与 ${name} 不一致`];
}

test('报告控制台摘要逐字节可复现', () => {
  const mismatches: string[] = [];
  for (const sample of samples) {
    const result = fixture(sample);
    const actual = renderConsoleSummary(result, `<workspace>/.eyeguard/runs/${sample}`);
    mismatches.push(...compareGolden(`summary-${sample}.txt`, actual, `summary:${sample}`, true));
  }
  assert.deepEqual(mismatches, [], `控制台摘要漂移（UPDATE_GOLDEN=1 可确认更新）：${mismatches.join('；')}`);
});

test('复核归因报告逐字节可复现', () => {
  const mismatches: string[] = [];
  for (const sample of samples) {
    const actual = `${JSON.stringify(reviewFor(fixture(sample)), null, 2)}\n`;
    mismatches.push(...compareGolden(`review-${sample}.json`, actual, `review:${sample}`));
  }
  assert.deepEqual(mismatches, [], `复核归因漂移（UPDATE_GOLDEN=1 可确认更新）：${mismatches.join('；')}`);
});

function metricsConfig(dir: string): Config {
  return { project: 'acceptance', type: 'web', configDir: dir } as unknown as Config;
}

async function writeRun(dir: string, name: string, result: unknown): Promise<void> {
  const runDir = path.join(dir, '.eyeguard', 'runs', name);
  await mkdir(runDir, { recursive: true });
  await writeFile(path.join(runDir, 'result.json'), JSON.stringify(result), 'utf8');
}

test('buildReviewMetrics：窗口统计、集群合并、triage 与抽检比例', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'eyeguard-metrics-'));
  try {
    const web = fixture('web');
    const api = JSON.parse(JSON.stringify(fixture('api'))) as RunResult;
    const older = {
      ...web,
      project: 'acceptance',
      runId: 'run-older',
      createdAt: '2026-12-01T00:00:00.000Z',
      review: {
        ...web.review,
        clusters: [
          { code: 'C-1', label: '选择器漂移', category: 'unknown', deterministicizable: true, hits: 1, units: [], repeated: true, samples: [], evidence: [] },
        ],
      },
    };
    const newer = {
      ...api,
      project: 'acceptance',
      runId: 'run-newer',
      createdAt: '2026-12-02T00:00:00.000Z',
      review: {
        ...api.review,
        clusters: [
          { code: 'C-1', label: '选择器漂移', category: 'unknown', deterministicizable: true, hits: 2, units: [], repeated: true, samples: [], evidence: [] },
          { code: 'C-2', label: '字体抖动', category: 'unknown', deterministicizable: false, hits: 1, units: [], repeated: false, samples: [], evidence: [] },
        ],
      },
    };
    await writeRun(dir, 'run-older', older);
    await writeRun(dir, 'run-newer', newer);
    await writeFile(path.join(dir, '.eyeguard', 'runs', 'run-older', 'triage.json'), JSON.stringify({
      schema: TRIAGE_SCHEMA,
      runId: 'run-older',
      project: 'acceptance',
      updatedAt: '2026-12-01T00:00:00.000Z',
      entries: [
        { unit: 'home', outcome: 'defect', at: '2026-12-01T00:00:00.000Z' },
        { outcome: 'audit_pass', at: '2026-12-01T00:00:00.000Z' },
      ],
    }), 'utf8');
    await writeFile(path.join(dir, '.eyeguard', 'runs', 'run-newer', 'triage.json'), JSON.stringify({
      schema: TRIAGE_SCHEMA,
      runId: 'run-newer',
      project: 'acceptance',
      updatedAt: '2026-12-02T00:00:00.000Z',
      entries: [{ outcome: 'audit_missed_defect', at: '2026-12-02T00:00:00.000Z' }],
    }), 'utf8');

    const metrics = await buildReviewMetrics(metricsConfig(dir), { limit: 10 });
    assert.deepEqual(metrics.window, {
      limit: 10,
      runs: 2,
      scanned: 2,
      firstAt: '2026-12-01T00:00:00.000Z',
      lastAt: '2026-12-02T00:00:00.000Z',
    });
    assert.deepEqual(metrics.units, { total: 2, passed: 1, needsReview: 0, blocked: 1 });
    assert.equal(metrics.reviewRate, 0);
    assert.equal(metrics.reviewsPerThousandRuns, 0);
    assert.deepEqual(metrics.clusters, [
      { code: 'C-1', label: '选择器漂移', category: 'unknown', deterministicizable: true, runs: 2, hits: 3 },
      { code: 'C-2', label: '字体抖动', category: 'unknown', deterministicizable: false, runs: 1, hits: 1 },
    ]);
    assert.deepEqual(metrics.series.map((point) => point.runId), ['run-older', 'run-newer']);
    assert.deepEqual(metrics.triage, {
      entries: 3,
      triagedUnits: 1,
      defect: 1,
      falsePositive: 0,
      byDesign: 0,
      notReproducible: 0,
      auditedPassRuns: 1,
      missedDefectRuns: 1,
      defectShare: 1,
      falsePositiveRate: 0,
      falsePassRate: 1,
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('buildReviewMetrics：缺目录、无匹配、损坏记录与旧版回退', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'eyeguard-metrics-empty-'));
  try {
    const empty = await buildReviewMetrics(metricsConfig(dir), { limit: 0 });
    assert.equal(empty.window.limit, 1);
    assert.equal(empty.emptyReason, '暂无运行记录。');
    assert.equal(empty.window.runs, 0);

    await mkdir(path.join(dir, '.eyeguard', 'runs', 'broken'), { recursive: true });
    await writeFile(path.join(dir, '.eyeguard', 'runs', 'broken', 'result.json'), '{ not json', 'utf8');
    await writeRun(dir, 'other', { ...fixture('web'), project: 'someone-else', runId: 'other' });
    const noMatch = await buildReviewMetrics(metricsConfig(dir));
    assert.equal(noMatch.emptyReason, '没有找到项目「acceptance」的运行记录。');

    const legacy = { ...fixture('web'), project: 'acceptance', runId: 'legacy', createdAt: '2026-12-03T00:00:00.000Z' };
    delete (legacy as { review?: unknown }).review;
    await writeRun(dir, 'legacy', legacy);
    const fallback = await buildReviewMetrics(metricsConfig(dir), { limit: 5 });
    assert.equal(fallback.series.length, 1);
    assert.equal(fallback.series[0]?.reviewSource, 'summary_fallback');
    assert.equal(fallback.window.scanned, 1);
    assert.ok(fallback.notes.some((note) => note.includes('没有归因数据')));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

async function triageRunDir(): Promise<{ dir: string; result: RunResult }> {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'eyeguard-triage-'));
  const result = fixture('rich');
  result.explore = { ...(result.explore as NonNullable<RunResult['explore']>), verdict: 'needs_review' };
  return { dir, result };
}

test('recordTriage：单元级处置覆盖旧记录并截断备注', async () => {
  const { dir, result } = await triageRunDir();
  try {
    const first = await recordTriage(dir, result, { outcome: 'defect', unit: ' 探索 ', note: 'x'.repeat(600) });
    assert.equal(first.schema, TRIAGE_SCHEMA);
    assert.equal(first.runId, result.runId);
    assert.equal(first.entries.length, 1);
    assert.equal(first.entries[0]?.unit, '探索');
    assert.equal(first.entries[0]?.note?.length, 501);
    assert.ok(first.entries[0]?.note?.endsWith('…'));
    assert.equal((await readTriage(dir))?.entries.length, 1);

    const second = await recordTriage(dir, result, { outcome: 'false_positive', unit: '探索' });
    assert.equal(second.entries.length, 1);
    assert.equal(second.entries[0]?.outcome, 'false_positive');
    assert.equal(second.entries[0]?.note, undefined);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('recordTriage：运行级抽检只保留一条并拒绝非法组合', async () => {
  const { dir, result } = await triageRunDir();
  const passing = { ...result, verdict: 'pass', verdictLabel: '可发布' } as RunResult;
  try {
    await recordTriage(dir, passing, { outcome: 'audit_pass' });
    const file = await recordTriage(dir, passing, { outcome: 'audit_missed_defect' });
    assert.equal(file.entries.length, 1);
    assert.equal(file.entries[0]?.outcome, 'audit_missed_defect');
    assert.equal(file.entries[0]?.unit, undefined);

    await assert.rejects(recordTriage(dir, passing, { outcome: 'bogus' }), /不支持的处置结论/);
    await assert.rejects(
      recordTriage(dir, passing, { outcome: 'defect' }),
      /单元级处置必须提供单元名/,
    );
    await assert.rejects(
      recordTriage(dir, passing, { outcome: 'defect', unit: '不存在' }),
      /不在本次运行的复核单元中/,
    );
    await assert.rejects(
      recordTriage(dir, passing, { outcome: 'audit_pass', unit: '探索' }),
      /不需要单元名/,
    );
    await assert.rejects(
      recordTriage(dir, { ...passing, verdict: 'blocked', verdictLabel: '阻断' } as RunResult, { outcome: 'audit_pass' }),
      /只适用于可发布/,
    );
    const blockedUnit = result.scenes.find((scene) => scene.verdict !== 'needs_review');
    assert.ok(blockedUnit);
    await assert.rejects(
      recordTriage(dir, result, { outcome: 'defect', unit: blockedUnit.name }),
      /只有需复核/,
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('readTriage：缺失、损坏、schema 不符与非法条目均安全降级', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'eyeguard-triage-read-'));
  try {
    assert.equal(await readTriage(dir), undefined);
    assert.equal(triagePath(dir), path.join(dir, 'triage.json'));

    await writeFile(triagePath(dir), '{ not json', 'utf8');
    assert.equal(await readTriage(dir), undefined);

    await writeFile(triagePath(dir), JSON.stringify({ schema: 'other', entries: [] }), 'utf8');
    assert.equal(await readTriage(dir), undefined);

    await writeFile(triagePath(dir), JSON.stringify({
      schema: TRIAGE_SCHEMA,
      runId: 'r',
      project: 'p',
      updatedAt: 'now',
      entries: [
        { outcome: 'defect', at: 'now', unit: 'home', note: 'ok' },
        { outcome: 'bogus', at: 'now' },
        { at: 'now' },
        'not-an-object',
      ],
    }), 'utf8');
    const parsed = await readTriage(dir);
    assert.equal(parsed?.entries.length, 1);
    assert.equal(parsed?.entries[0]?.unit, 'home');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
