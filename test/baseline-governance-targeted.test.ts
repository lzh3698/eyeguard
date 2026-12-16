import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { PNG } from 'pngjs';

import {
  baselineImagePath,
  baselineRoot,
  baselineSceneDir,
  installBaseline,
  readBaselineMeta,
} from '../src/baseline/store.js';
import { readRunResult, resolveRunDir } from '../src/baseline/run-store.js';
import { approveSceneBaseline } from '../src/baseline/approve.js';
import {
  analyzeBaselineImpact,
  auditBaselines,
  evaluateSceneDrift,
  pngSize,
  readApprovalLog,
  summarizeImpactForLog,
} from '../src/baseline/governance.js';
import {
  approvePerfBaseline,
  comparePerfBaseline,
  installPerfBaseline,
  metricsFromLoad,
  perfBaselineApprovalsPath,
  perfBaselineDir,
  perfBaselinePath,
  perfBaselineRoot,
  readPerfBaseline,
} from '../src/baseline/perf.js';
import type { Config, PerfBaselineEntry, PerfLoadRecord } from '../src/types.js';

function makePng(width: number, height: number, color: [number, number, number]): Buffer {
  const png = new PNG({ width, height });
  for (let index = 0; index < width * height; index += 1) {
    png.data[index * 4] = color[0];
    png.data[index * 4 + 1] = color[1];
    png.data[index * 4 + 2] = color[2];
    png.data[index * 4 + 3] = 255;
  }
  return PNG.sync.write(png);
}

async function withDir(run: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'eyeguard-baseline-'));
  try {
    await run(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function impactConfig(dir: string, overrides: Record<string, unknown> = {}): Config {
  return {
    project: 'p',
    configDir: dir,
    type: 'web',
    viewport: { width: 10, height: 10 },
    baseline: { dir: '.eyeguard/baselines', driftAlertRuns: 2 },
    diff: { pixelThreshold: 0.001, pixelmatchThreshold: 0.1, ignoreRegions: [] },
    ...overrides,
  } as unknown as Config;
}

interface RunSceneSeed {
  name: string;
  verdict?: string;
  diff?: Record<string, unknown>;
  perfLoads?: Record<string, unknown>[];
  project?: string;
  png?: Buffer;
}

async function seedRun(
  dir: string,
  runId: string,
  scenes: RunSceneSeed[],
  runProject = 'p',
): Promise<void> {
  const runDir = path.join(dir, '.eyeguard', 'runs', runId);
  await mkdir(runDir, { recursive: true });
  await writeFile(
    path.join(runDir, 'result.json'),
    JSON.stringify({
      runId,
      project: runProject,
      type: 'web',
      createdAt: '2026-01-01T00:00:00.000Z',
      summary: {},
      scenes: scenes.map((item) => ({
        name: item.name,
        verdict: item.verdict ?? 'pass',
        diff: item.diff ?? { status: 'compared', threshold: 0.001, ratio: 0 },
        ...(item.perfLoads ? { perfLoads: item.perfLoads } : {}),
      })),
    }),
    'utf8',
  );
  for (const item of scenes) {
    if (!item.png) continue;
    const sceneDir = path.join(runDir, 'scenes', item.name);
    await mkdir(sceneDir, { recursive: true });
    await writeFile(path.join(sceneDir, 'current.png'), item.png);
  }
}

function formatPct(ratio: number): string {
  return `${(ratio * 100).toFixed(2)}%`;
}

test('基线辅助：run-store 路径/结构校验、审批日志与 pngSize', async () => {
  await withDir(async (dir) => {
    const config = impactConfig(dir);
    assert.equal(
      resolveRunDir(config, 'run-1'),
      path.resolve(dir, '.eyeguard', 'runs', 'run-1'),
    );
    for (const bad of ['.', '..', 'a/b', 'a\\b', '', 'with space', '../x']) {
      assert.throws(() => resolveRunDir(config, bad), /运行 ID 不合法/, `非法 runId=${JSON.stringify(bad)}`);
    }

    await assert.rejects(() => readRunResult(config, 'missing'), /找不到运行结果/);
    const runDir = path.join(dir, '.eyeguard', 'runs', 'bad');
    await mkdir(runDir, { recursive: true });
    const resultPath = path.join(runDir, 'result.json');
    for (const content of [
      'null',
      '[]',
      JSON.stringify({ project: 'p', createdAt: 'x', summary: {}, scenes: [] }),
      JSON.stringify({ runId: 'bad', createdAt: 'x', summary: {}, scenes: [] }),
      JSON.stringify({ runId: 'bad', project: 'p', createdAt: 'x', summary: null, scenes: [] }),
      JSON.stringify({ runId: 'bad', project: 'p', createdAt: 'x', summary: {}, scenes: {} }),
    ]) {
      await writeFile(resultPath, content, 'utf8');
      await assert.rejects(() => readRunResult(config, 'bad'), /结构不完整/, content);
    }
    const valid = {
      runId: 'ok',
      project: 'p',
      type: 'web',
      createdAt: 'x',
      summary: {},
      scenes: [],
    };
    await writeFile(resultPath, JSON.stringify(valid), 'utf8');
    const loaded = await readRunResult(config, 'bad');
    assert.deepEqual(loaded, { result: valid, runDir });

    // 审批日志缺失/空白/非对象行
    assert.deepEqual(await readApprovalLog(config), []);
    const logDir = baselineRoot(config);
    await mkdir(logDir, { recursive: true });
    await writeFile(
      path.join(logDir, 'approvals.jsonl'),
      ['', '  ', 'null', '[]', '"str"', '42', '{', JSON.stringify({ action: 'approve', scene: 's' })].join('\r\n'),
      'utf8',
    );
    const entries = await readApprovalLog(config);
    assert.deepEqual(entries, [{ action: 'approve', scene: 's' }]);

    const pngFile = path.join(dir, 'size.png');
    await writeFile(pngFile, makePng(7, 5, [1, 2, 3]));
    assert.deepEqual(await pngSize(pngFile), [7, 5]);
  });
});

test('基线漂移扫描：近阈值连续、watch/alert、排除与损坏记录', async () => {
  await withDir(async (dir) => {
    const config = impactConfig(dir);
    const runsDir = path.join(dir, '.eyeguard', 'runs');
    // 无 runs 目录直接返回 ok
    assert.deepEqual(await evaluateSceneDrift(config, 's'), {
      status: 'ok',
      consecutive: 0,
      alertRuns: 2,
      threshold: 0.001,
      ratios: [],
    });

    const seedRaw = async (name: string, content: string): Promise<void> => {
      const runDir = path.join(runsDir, name);
      await mkdir(runDir, { recursive: true });
      await writeFile(path.join(runDir, 'result.json'), content, 'utf8');
    };
    const withRatio = (name: string, ratio: number | undefined, project = 'p', scene = 's'): string =>
      JSON.stringify({
        project,
        scenes: [{ name: scene, diff: ratio === undefined ? { status: 'no_screenshot' } : { status: 'compared', ratio } }],
      });

    // 损坏/非对象/其它项目/无目标场景均跳过，继续向更早的 run 扫描。
    await seedRaw('r9', '{broken');
    await seedRaw('r8', 'null');
    await seedRaw('r7', withRatio('r7', 0.0008, 'other'));
    await seedRaw('r6', withRatio('r6', 0.0008, 'p', 'other-scene'));
    await seedRaw('r2', withRatio('r2', 0.0009));
    await seedRaw('r1', withRatio('r1', 0.0008));

    const alert = await evaluateSceneDrift(config, 's');
    assert.deepEqual(alert, {
      status: 'alert',
      consecutive: 2,
      alertRuns: 2,
      threshold: 0.001,
      ratios: [0.0009, 0.0008],
    });

    const watchConfig = impactConfig(dir, {
      baseline: { dir: '.eyeguard/baselines', driftAlertRuns: 3 },
    });
    assert.equal((await evaluateSceneDrift(watchConfig, 's')).status, 'watch');
    const excluded = await evaluateSceneDrift(config, 's', 'r2');
    assert.equal(excluded.status, 'watch');
    assert.equal(excluded.consecutive, 1);
    assert.deepEqual(excluded.ratios, [0.0008]);

    // 中途遇到非 compared/缺失 ratio/越界差异即停止向更早记录扫描。
    await seedRaw('r0', withRatio('r0', 0.0008));
    await seedRaw('r3', withRatio('r3', 0.0009));
    await seedRaw('r2', withRatio('r2', undefined));
    const stopped = await evaluateSceneDrift(config, 's');
    assert.equal(stopped.status, 'watch');
    assert.deepEqual(stopped.ratios, [0.0009]);

    await seedRaw('r2', withRatio('r2', 0.01));
    const outOfRange = await evaluateSceneDrift(config, 's');
    assert.equal(outOfRange.consecutive, 1);
    assert.deepEqual(outOfRange.ratios, [0.0009]);

    await seedRaw('r2', JSON.stringify({ project: 'p', scenes: [{ name: 's', diff: { status: 'compared' } }] }));
    const nonNumber = await evaluateSceneDrift(config, 's');
    assert.equal(nonNumber.consecutive, 1);
    assert.deepEqual(nonNumber.ratios, [0.0009]);

    // 最新 run 非 near 时立即停止，不继续向更早记录扫描。
    await seedRaw('rzz', JSON.stringify({ project: 'p', scenes: [{ name: 's', diff: { status: 'no_screenshot' } }] }));
    assert.equal((await evaluateSceneDrift(config, 's')).consecutive, 0);
  });
});

test('基线影响：create/unchanged/blocked + summarizeImpactForLog', async () => {
  await withDir(async (dir) => {
    const config = impactConfig(dir);
    const black = makePng(10, 10, [0, 0, 0]);
    await seedRun(dir, 'r1', [{ name: 's', verdict: 'pass', diff: { status: 'no_baseline', threshold: 0.001 }, png: black }]);

    const created = await analyzeBaselineImpact({ config, runId: 'r1', scene: 's' });
    assert.equal(created.schema, 'eyeguard.baseline-impact/1');
    assert.equal(created.action, 'create');
    assert.equal(created.previous.exists, false);
    assert.equal(created.previous.integrity, 'ok');
    assert.equal(created.previous.historyVersions, 0);
    assert.equal(created.previous.approvals, 0);
    assert.deepEqual(created.candidate.viewport, [10, 10]);
    assert.equal(created.candidate.sha256.length, 64);
    assert.equal(created.diff.status, 'no_baseline');
    assert.equal(created.drift.status, 'ok');
    assert.equal(
      created.scope,
      '仅影响场景「s」后续运行的基线比对；项目「p」内其它场景基线不受影响。',
    );
    assert.equal(
      created.verdictImpact,
      '当前运行该场景已可发布；批准不改变本次结论，只影响后续运行的比对基准。',
    );
    assert.equal(
      created.futureRuns,
      '下一次运行将以本次截图作为「s」的比对基准（差异阈值 0.10%）。',
    );
    assert.deepEqual(created.warnings, [
      { code: 'first_baseline', message: '首次建立基线：没有旧基线可比对' },
    ]);
    assert.deepEqual(created.blocking, []);
    assert.ok(existsSync(created.artifact));
    assert.deepEqual(summarizeImpactForLog(created), {
      action: 'create',
      diffStatus: 'no_baseline',
      diffRatio: null,
      diffPixels: null,
      threshold: 0.001,
      previousSha256: null,
      previousApprovedAt: null,
      previousRunId: null,
      integrity: 'ok',
      historyVersions: 0,
      approvals: 0,
      driftStatus: 'ok',
      driftConsecutive: 0,
      warnings: ['first_baseline'],
      blocking: [],
    });

    // 通过 approveSceneBaseline 安装后，同样截图再次分析应为 unchanged。
    const approved = await approveSceneBaseline({ config, runId: 'r1', scene: 's' });
    assert.equal(approved.impact.action, 'create');
    assert.equal(approved.meta.approvedBy.length > 0, true);
    assert.ok(existsSync(approved.latestImpactArtifact));
    assert.deepEqual(
      JSON.parse(await readFile(approved.latestImpactArtifact, 'utf8')),
      JSON.parse(JSON.stringify(approved.impact)),
    );
    const unchanged = await analyzeBaselineImpact({ config, runId: 'r1', scene: 's' });
    assert.equal(unchanged.action, 'unchanged');
    assert.equal(unchanged.previous.exists, true);
    assert.equal(unchanged.previous.integrity, 'ok');
    assert.equal(unchanged.previous.approvals, 1);
    assert.equal(unchanged.previous.approvedBy, approved.meta.approvedBy);
    assert.equal(unchanged.diff.status, 'compared');
    assert.equal(unchanged.diff.diffPixels, 0);
    assert.deepEqual(
      unchanged.warnings.map((item) => item.code),
      ['no_visual_change'],
    );
    assert.equal(
      unchanged.warnings[0]?.message,
      '候选截图与现有基线完全一致，批准只刷新审批记录',
    );
    assert.equal(
      unchanged.futureRuns,
      '截图与现有基线一致；批准只刷新审批记录，不改变比对基准。',
    );
    assert.equal(summarizeImpactForLog(unchanged).previousSha256, unchanged.previous.metaSha256);
    assert.equal(summarizeImpactForLog(unchanged).previousApprovedAt, unchanged.previous.approvedAt);
    assert.equal(summarizeImpactForLog(unchanged).previousRunId, 'r1');

    // blocked 场景：非 force 写入 blocking，force 清空；verdictImpact 文案区分三态。
    await seedRun(dir, 'r1', [{ name: 's', verdict: 'blocked', diff: { status: 'compared', ratio: 0 }, png: black }]);
    const blocked = await analyzeBaselineImpact({ config, runId: 'r1', scene: 's' });
    assert.deepEqual(blocked.blocking, [
      '该场景当前为「阻断」，拒绝批准基线；确认截图无误可显式使用 force',
    ]);
    assert.equal(
      blocked.verdictImpact,
      '当前运行该场景为阻断；批准只清除基线与差异相关的复核原因，断言、探针等其它阻断原因仍会保留。',
    );
    assert.ok(blocked.warnings.some((item) => item.code === 'scene_blocked' && item.message === '该场景当前为「阻断」，默认拒绝批准'));
    const forced = await analyzeBaselineImpact({ config, runId: 'r1', scene: 's', force: true });
    assert.deepEqual(forced.blocking, []);
    await assert.rejects(
      () => approveSceneBaseline({ config, runId: 'r1', scene: 's' }),
      /该场景当前为「阻断」，拒绝批准基线；确认截图无误可显式使用 force/,
    );

    await seedRun(dir, 'r1', [{ name: 's', verdict: 'needs_review', diff: { status: 'compared', ratio: 0 }, png: black }]);
    const review = await analyzeBaselineImpact({ config, runId: 'r1', scene: 's' });
    assert.equal(
      review.verdictImpact,
      '当前运行该场景为需复核；批准后基线相关的复核原因会消失，其它原因仍会保留。',
    );

    await assert.rejects(
      () => analyzeBaselineImpact({ config: { ...config, project: 'other' } as unknown as Config, runId: 'r1', scene: 's' }),
      /该运行属于项目「p」，与配置项目「other」不一致/,
    );
    await assert.rejects(
      () => analyzeBaselineImpact({ config, runId: 'r1', scene: 'missing' }),
      /运行 r1 中没有场景「missing」/,
    );
  });
});

test('基线影响：完整性、差异错误、大变化与视口/过期告警', async () => {
  await withDir(async (dir) => {
    const config = impactConfig(dir);
    const black = makePng(10, 10, [0, 0, 0]);
    const white = makePng(10, 10, [255, 255, 255]);
    const green = makePng(10, 10, [0, 255, 0]);
    const source = path.join(dir, 'source.png');
    await writeFile(source, black);
    await seedRun(dir, 'r1', [{ name: 's', verdict: 'pass', diff: { status: 'compared', ratio: 0.5 }, png: white }]);
    await installBaseline(config, 's', {
      sourceImage: source,
      runId: 'r0',
      viewport: [10, 10],
      approvedBy: 'alice',
    });
    const metaPath = path.join(baselineSceneDir(config, 's'), 'meta.json');
    const imagePath = baselineImagePath(config, 's');
    const originalMeta = JSON.parse(await readFile(metaPath, 'utf8')) as Record<string, unknown>;

    // 大变化告警：白对黑约 100% 差异 > 0.1%
    const large = await analyzeBaselineImpact({ config, runId: 'r1', scene: 's' });
    assert.equal(large.action, 'replace');
    assert.equal(large.diff.status, 'compared');
    const largeWarning = large.warnings.find((item) => item.code === 'large_change');
    assert.ok(largeWarning);
    assert.equal(
      largeWarning.message,
      `候选截图与现有基线差异 ${formatPct(large.diff.ratio!)}，超过阈值 0.10%；批准后这些变化将成为新基准`,
    );
    assert.equal(
      large.futureRuns,
      `下一次运行将用本次截图替换旧基线；与旧基线的 ${formatPct(large.diff.ratio!)} 差异不再触发基线告警。`,
    );

    // 视口变化告警
    await writeFile(metaPath, JSON.stringify({ ...originalMeta, viewport: [5, 4] }), 'utf8');
    const viewport = await analyzeBaselineImpact({ config, runId: 'r1', scene: 's' });
    assert.deepEqual(
      viewport.warnings.find((item) => item.code === 'viewport_changed'),
      { code: 'viewport_changed', message: '基线视口 5x4 与当前配置视口 10x10 不一致' },
    );

    // 过期基线告警（31 天）
    const staleAt = new Date(Date.now() - 31 * 86400000).toISOString();
    await writeFile(metaPath, JSON.stringify({ ...originalMeta, approvedAt: staleAt }), 'utf8');
    const stale = await analyzeBaselineImpact({ config, runId: 'r1', scene: 's' });
    assert.deepEqual(
      stale.warnings.find((item) => item.code === 'stale_baseline'),
      { code: 'stale_baseline', message: '现有基线已批准 31 天，超过 30 天，建议重新确认' },
    );
    assert.equal(stale.previous.approvedAt, staleAt);

    // sha 不一致：覆盖基线图片但 meta 哈希不改
    await writeFile(metaPath, JSON.stringify(originalMeta), 'utf8');
    await writeFile(imagePath, green);
    const sha = await analyzeBaselineImpact({ config, runId: 'r1', scene: 's' });
    assert.equal(sha.previous.integrity, 'sha_mismatch');
    assert.equal(sha.action, 'replace');
    assert.ok(sha.warnings.some((item) => item.code === 'baseline_sha_mismatch' && item.message === '基线图片哈希与 meta.json 不一致，可能被外部修改；本次批准可修复'));

    // 缺少 meta：仅图片存在
    await rm(metaPath);
    const noMeta = await analyzeBaselineImpact({ config, runId: 'r1', scene: 's' });
    assert.equal(noMeta.previous.integrity, 'missing_meta');
    assert.ok(noMeta.warnings.some((item) => item.code === 'baseline_meta_missing' && item.message === '基线图片存在但缺少 meta.json，无法确认审批记录'));
    assert.equal(noMeta.previous.metaPath, undefined);

    // 缺少图片：仅 meta 存在
    await rm(imagePath);
    await writeFile(metaPath, JSON.stringify(originalMeta), 'utf8');
    const noImage = await analyzeBaselineImpact({ config, runId: 'r1', scene: 's' });
    assert.equal(noImage.previous.integrity, 'missing_image');
    assert.equal(noImage.diff.status, 'no_baseline');
    assert.equal(noImage.action, 'replace');
    assert.ok(noImage.warnings.some((item) => item.code === 'baseline_image_missing' && item.message === 'meta.json 存在但 baseline.png 缺失'));
    assert.equal(
      noImage.futureRuns,
      '下一次运行将用本次截图替换旧基线；与旧基线的 未知 差异不再触发基线告警。',
    );

    // 尺寸不一致告警
    const tall = makePng(12, 10, [255, 255, 255]);
    await seedRun(dir, 'r1', [{ name: 's', verdict: 'pass', diff: { status: 'compared', ratio: 0.5 }, png: tall }]);
    await writeFile(imagePath, black);
    await writeFile(metaPath, JSON.stringify(originalMeta));
    const size = await analyzeBaselineImpact({ config, runId: 'r1', scene: 's' });
    assert.equal(size.diff.status, 'size_mismatch');
    assert.ok(size.warnings.some((item) => item.code === 'size_mismatch' && item.message === '基线尺寸 10x10 与当前截图 12x10 不一致'));
    assert.equal(
      size.futureRuns,
      '下一次运行将用本次截图替换旧基线；与旧基线的 未知 差异不再触发基线告警。',
    );

    // 差异读取抛出非尺寸异常（损坏基线 PNG）
    await writeFile(imagePath, 'not-a-png');
    const broken = await analyzeBaselineImpact({ config, runId: 'r1', scene: 's' });
    assert.equal(broken.diff.status, 'error');
    const diffError = broken.warnings.find((item) => item.code === 'diff_error');
    assert.ok(diffError);
    assert.ok(diffError.message.length > 0);
    assert.equal(summarizeImpactForLog(broken).diffRatio, null);
    assert.equal(summarizeImpactForLog(broken).previousSha256, broken.previous.metaSha256);
  });
});

test('基线影响：drift watch/alert 文案与默认摘要空值', async () => {
  await withDir(async (dir) => {
    const config = impactConfig(dir);
    const black = makePng(10, 10, [0, 0, 0]);
    const source = path.join(dir, 'source.png');
    await writeFile(source, black);
    await installBaseline(config, 's', { sourceImage: source, runId: 'r0', viewport: [10, 10] });
    await seedRun(dir, 'r-old1', [{ name: 's', diff: { status: 'compared', ratio: 0.0008 } }]);
    await seedRun(dir, 'r-old2', [{ name: 's', diff: { status: 'compared', ratio: 0.0009 } }]);
    await seedRun(dir, 'r-current', [{ name: 's', verdict: 'pass', diff: { status: 'compared', ratio: 0 }, png: black }]);

    const alert = await analyzeBaselineImpact({ config, runId: 'r-current', scene: 's' });
    assert.equal(alert.drift.status, 'alert');
    assert.equal(alert.drift.consecutive, 2);
    assert.deepEqual(
      alert.warnings.find((item) => item.code === 'drift_alert'),
      { code: 'drift_alert', message: '最近连续 2 次差异接近阈值（0.09%、0.08%），建议治理基线' },
    );

    const watchConfig = impactConfig(dir, {
      baseline: { dir: '.eyeguard/baselines', driftAlertRuns: 3 },
    });
    const watch = await analyzeBaselineImpact({ config: watchConfig, runId: 'r-current', scene: 's' });
    assert.equal(watch.drift.status, 'watch');
    assert.deepEqual(
      watch.warnings.find((item) => item.code === 'drift_watch'),
      { code: 'drift_watch', message: '最近连续 2 次差异接近阈值（0.09%、0.08%），请关注基线漂移' },
    );

    // summarizeImpactForLog 的兜底空值分支
    const sparse = { ...alert } as unknown as Parameters<typeof summarizeImpactForLog>[0];
    const summary = summarizeImpactForLog({
      ...sparse,
      diff: { status: 'no_baseline', threshold: 0.01 },
      previous: {
        ...sparse.previous,
        metaSha256: undefined,
        actualSha256: undefined,
        approvedAt: undefined,
        runId: undefined,
      },
    });
    assert.equal(summary.diffRatio, null);
    assert.equal(summary.diffPixels, null);
    assert.equal(summary.previousSha256, null);
    assert.equal(summary.previousApprovedAt, null);
    assert.equal(summary.previousRunId, null);
  });
});

test('基线审计：已批准/缺失/损坏/孤儿与漂移汇总', async () => {
  await withDir(async (dir) => {
    const config = {
      ...impactConfig(dir),
      scenes: [{ name: 'a' }, { name: 'b' }, { name: 'c' }, { name: 'd' }, { name: 'gone' }],
      joint: { scenarios: [{ channels: [{ scenes: [{ name: 'joint' }] }] }] },
    } as unknown as Config;

    // 尚无项目基线目录：全部 configured 场景为 missing，孤儿为空。
    const empty = await auditBaselines(config);
    assert.equal(empty.schema, 'eyeguard.baseline-audit/1');
    assert.equal(empty.project, 'p');
    assert.equal(empty.root, baselineRoot(config));
    assert.equal(empty.scenes.length, 6);
    assert.ok(empty.scenes.every((entry) => entry.status === 'missing' && entry.configured && entry.warnings.includes('missing_baseline')));
    assert.deepEqual(empty.orphans, []);
    assert.deepEqual(empty.summary, { total: 6, approved: 0, missing: 6, damaged: 0, driftAlerts: 0 });

    const black = makePng(10, 10, [0, 0, 0]);
    const green = makePng(10, 10, [0, 255, 0]);
    const source = path.join(dir, 'source.png');
    await writeFile(source, black);
    const base = path.join(baselineRoot(config), 'p');

    // a：完整批准
    await installBaseline(config, 'a', { sourceImage: source, runId: 'r0', viewport: [10, 10], approvedBy: 'alice' });
    // b：缺 meta，仅图片
    await mkdir(path.join(base, 'b'), { recursive: true });
    await writeFile(path.join(base, 'b', 'baseline.png'), black);
    // c：缺图片，仅 meta
    await mkdir(path.join(base, 'c'), { recursive: true });
    const meta = (await readBaselineMeta(config, 'a'))!;
    await writeFile(path.join(base, 'c', 'meta.json'), JSON.stringify({ ...meta, scene: 'c' }));
    // d：哈希不一致
    await installBaseline(config, 'd', { sourceImage: source, runId: 'r0', viewport: [10, 10] });
    await writeFile(path.join(base, 'd', 'baseline.png'), green);
    // 孤儿目录：未配置场景
    await mkdir(path.join(base, 'orphan-empty'), { recursive: true });
    await mkdir(path.join(base, 'orphan-image'), { recursive: true });
    await writeFile(path.join(base, 'orphan-image', 'baseline.png'), black);

    // a 的最近两次 run 接近阈值 -> drift alert
    await seedRun(dir, 'r2', [{ name: 'a', diff: { status: 'compared', ratio: 0.0008 } }]);
    await seedRun(dir, 'r1', [{ name: 'a', diff: { status: 'compared', ratio: 0.0009 } }]);

    const audit = await auditBaselines(config);
    assert.equal(audit.scenes.length, 6);
    const byScene = Object.fromEntries(audit.scenes.map((entry) => [entry.scene, entry]));
    assert.equal(byScene.a?.status, 'approved');
    assert.equal(byScene.a?.approvedBy, 'alice');
    assert.equal(byScene.a?.runId, 'r0');
    assert.deepEqual(byScene.a?.viewport, [10, 10]);
    assert.equal(byScene.a?.approvals, 1);
    assert.equal(byScene.a?.drift?.status, 'alert');
    assert.deepEqual(byScene.a?.warnings, ['drift_alert']);
    assert.equal(byScene.a?.metaPath, path.join(base, 'a', 'meta.json'));
    assert.equal(byScene.a?.image, path.join(base, 'a', 'baseline.png'));

    assert.equal(byScene.b?.status, 'meta_missing');
    assert.deepEqual(byScene.b?.warnings, ['baseline_meta_missing']);
    assert.equal(byScene.b?.image, path.join(base, 'b', 'baseline.png'));
    assert.equal(byScene.b?.metaPath, undefined);
    assert.equal(byScene.b?.drift?.status, 'ok');

    assert.equal(byScene.c?.status, 'image_missing');
    assert.deepEqual(byScene.c?.warnings, ['baseline_image_missing']);
    assert.equal(byScene.c?.image, undefined);
    assert.equal(byScene.c?.metaPath, path.join(base, 'c', 'meta.json'));
    assert.equal(byScene.c?.drift, undefined);

    assert.equal(byScene.d?.status, 'sha_mismatch');
    assert.deepEqual(byScene.d?.warnings, ['baseline_sha_mismatch']);

    assert.equal(byScene.gone?.status, 'missing');
    assert.deepEqual(byScene.gone?.warnings, ['missing_baseline']);
    assert.equal(byScene.joint?.status, 'missing');

    assert.equal(audit.orphans.length, 2);
    const orphans = Object.fromEntries(audit.orphans.map((entry) => [entry.scene, entry]));
    assert.equal(orphans['orphan-empty']?.configured, false);
    assert.equal(orphans['orphan-empty']?.status, 'missing');
    assert.deepEqual(orphans['orphan-empty']?.warnings, []);
    assert.equal(orphans['orphan-image']?.status, 'meta_missing');
    assert.deepEqual(orphans['orphan-image']?.warnings, ['baseline_meta_missing']);

    assert.deepEqual(audit.summary, { total: 6, approved: 1, missing: 2, damaged: 3, driftAlerts: 1 });
  });
});

test('性能基线：路径、畸形结构、归档、审批自动选压测与比较边界', async () => {
  await withDir(async (dir) => {
    const config = {
      project: 'p',
      configDir: dir,
      type: 'perf',
      perf: { isolated: true, baseline: { tolerancePct: 10, minDeltaMs: 5 } },
    } as unknown as Config;
    const load = (name: string, p95Ms: number, p99Ms = p95Ms * 2, errorRate = 0, rps = 100): PerfLoadRecord => ({
      name,
      method: 'GET',
      url: '/',
      index: 0,
      total: 10,
      failure: 0,
      durationMs: 100,
      avgMs: p95Ms,
      p50Ms: p95Ms,
      p95Ms,
      p99Ms,
      errorRate,
      rps,
    }) as unknown as PerfLoadRecord;

    assert.equal(perfBaselineRoot(config), path.resolve(dir, '.eyeguard', 'perf-baselines'));
    assert.equal(perfBaselineDir(config, 's'), path.join(perfBaselineRoot(config), 'p', 's'));
    assert.equal(perfBaselinePath(config, 's', 'steady'), path.join(perfBaselineDir(config, 's'), 'steady.json'));
    assert.equal(perfBaselineApprovalsPath(config), path.join(perfBaselineRoot(config), 'approvals.jsonl'));
    assert.deepEqual(metricsFromLoad(load('x', 12, 20, 0.01, 50)), {
      avgMs: 12,
      p95Ms: 12,
      p99Ms: 20,
      errorRate: 0.01,
      rps: 50,
    });

    // 畸形基线：schema/isolated/tolerancePct/metrics 字段逐一拒绝
    const file = perfBaselinePath(config, 's', 'steady');
    const valid = {
      schema: 'eyguard.perf-baseline/1',
      project: 'p',
      scene: 's',
      load: 'steady',
      approvedAt: '2026-01-01T00:00:00.000Z',
      approvedBy: 'alice',
      runId: 'r1',
      isolated: true,
      tolerancePct: 10,
      metrics: { avgMs: 100, p95Ms: 100, p99Ms: 200, errorRate: 0, rps: 100 },
    };
    await mkdir(path.dirname(file), { recursive: true });
    for (const bad of [
      { ...valid, isolated: 'yes' },
      { ...valid, tolerancePct: '10' },
      { ...valid, metrics: 'nope' },
      { ...valid, metrics: [] },
      { ...valid, metrics: { ...valid.metrics, p95Ms: '100' } },
      { ...valid, metrics: { ...valid.metrics, p99Ms: Number.NaN } },
    ]) {
      await writeFile(file, JSON.stringify(bad), 'utf8');
      assert.equal(await readPerfBaseline(config, 's', 'steady'), null, JSON.stringify(bad));
    }

    // 归档旧基线 + forced 标记（先清理畸形探测留下的 steady.json）
    await rm(file, { force: true });
    const first = await installPerfBaseline(config, {
      scene: 's',
      load: 'steady',
      metrics: metricsFromLoad(load('steady', 100)),
      isolated: true,
      tolerancePct: 10,
      runId: 'r1',
      approvedBy: 'alice',
    });
    assert.equal(first.archivedTo, undefined);
    const second = await installPerfBaseline(config, {
      scene: 's',
      load: 'steady',
      metrics: metricsFromLoad(load('steady', 100)),
      isolated: true,
      tolerancePct: 10,
      runId: 'r2',
      approvedBy: 'bob',
      forced: true,
    });
    assert.ok(second.archivedTo);
    assert.ok(existsSync(second.archivedTo));
    const history = await readdir(path.join(perfBaselineDir(config, 's'), 'history'));
    assert.equal(history.length, 1);
    const logLines = (await readFile(second.approvalsLog, 'utf8')).trim().split('\n');
    assert.equal(logLines.length, 2);
    const logEntry = JSON.parse(logLines[1]!) as Record<string, unknown>;
    assert.equal(logEntry.forced, true);
    assert.ok(String(logEntry.archived_to).includes('history'));
    assert.equal(logEntry.approvedBy, 'bob');

    // 审批：自动唯一压测、无场景、无压测、单场景多压测必须明确指定
    await seedRun(dir, 'rp1', [
      { name: 's-one', verdict: 'pass', perfLoads: [load('steady', 100) as unknown as Record<string, unknown>] },
      { name: 's-none', verdict: 'pass', perfLoads: [] },
      { name: 's-many', verdict: 'pass', perfLoads: [load('a', 100), load('b', 120)] as unknown as Record<string, unknown>[] },
    ]);
    await assert.rejects(
      () => approvePerfBaseline({ config, runId: 'rp1', scene: 'missing' }),
      /运行 rp1 找不到场景「missing」/,
    );
    await assert.rejects(
      () => approvePerfBaseline({ config, runId: 'rp1', scene: 's-none' }),
      /场景「s-none」没有性能压测记录，不能批准性能基线/,
    );
    await assert.rejects(
      () => approvePerfBaseline({ config, runId: 'rp1', scene: 's-many' }),
      /场景「s-many」有多个压测（a、b），请指定要批准的压测名称/,
    );
    await assert.rejects(
      () => approvePerfBaseline({ config, runId: 'rp1', scene: 's-many', load: 'c' }),
      /场景「s-many」找不到压测「c」（可用：a、b）/,
    );
    const auto = await approvePerfBaseline({ config, runId: 'rp1', scene: 's-one' });
    assert.equal(auto.load, 'steady');
    assert.equal(auto.scene, 's-one');
    assert.equal(auto.entry.approvedBy.length > 0, true);

    // 比较边界：仅 p99 回归、错误率回归、容差边界、minDeltaMs 抑制、environment_mismatch
    const entry = (await readPerfBaseline(config, 's', 'steady')) as PerfBaselineEntry;
    const p99 = comparePerfBaseline(config, 's', load('steady', 100, 250), entry);
    assert.equal(p99.status, 'regressed');
    assert.deepEqual(p99.regressions, ['p99 200ms → 250ms（+25%，容差 10%）']);
    assert.deepEqual(p99.deltas, { p95Pct: 0, p99Pct: 25, errorRateDelta: 0 });

    const errorRate = comparePerfBaseline(config, 's', load('steady', 100, 200, 0.01), entry);
    assert.equal(errorRate.status, 'regressed');
    assert.deepEqual(errorRate.regressions, ['错误率 0.00% → 1.00%']);
    assert.equal(errorRate.deltas?.errorRateDelta, 0.01);

    const belowFloor = comparePerfBaseline(config, 's', load('steady', 100, 200, 0.0005), entry);
    assert.equal(belowFloor.status, 'matched');
    assert.deepEqual(belowFloor.regressions, []);

    const boundary = comparePerfBaseline(config, 's', load('steady', 110, 220), entry);
    assert.equal(boundary.status, 'matched');

    const smallDeltaConfig = {
      ...config,
      perf: { isolated: true, baseline: { tolerancePct: 10, minDeltaMs: 5 } },
    } as unknown as Config;
    const lowBaseline: PerfBaselineEntry = {
      ...entry,
      metrics: { avgMs: 10, p95Ms: 10, p99Ms: 10, errorRate: 0, rps: 100 },
    };
    const suppressed = comparePerfBaseline(
      smallDeltaConfig,
      's',
      load('steady', 11.5, 11.5),
      lowBaseline,
    );
    assert.equal(suppressed.status, 'matched');
    assert.deepEqual(suppressed.regressions, []);
    assert.equal(suppressed.artifact, '.eyeguard/perf-baselines/p/s/steady.json');

    const zeroBaseline: PerfBaselineEntry = {
      ...entry,
      metrics: { avgMs: 0, p95Ms: 0, p99Ms: 0, errorRate: 0, rps: 100 },
    };
    const zero = comparePerfBaseline(config, 's', load('steady', 10, 20), zeroBaseline);
    assert.ok(zero.regressions.some((item) => item.includes('+?%')));
    assert.equal(zero.deltas?.p95Pct, undefined);

    const mismatchConfig = {
      ...config,
      perf: { isolated: false, baseline: { tolerancePct: 10, minDeltaMs: 5 } },
    } as unknown as Config;
    const mismatch = comparePerfBaseline(mismatchConfig, 's', load('steady', 200, 400), entry);
    assert.equal(mismatch.status, 'environment_mismatch');
    assert.ok(mismatch.regressions.length > 0);
    assert.equal(mismatch.baselineIsolated, true);
    assert.equal(mismatch.currentIsolated, false);
    assert.equal(mismatch.approvedBy, 'bob');
    assert.equal(mismatch.runId, 'r2');

    const nanLoad = { ...load('steady', 100), p95Ms: Number.NaN, p99Ms: Number.NaN };
    const nan = comparePerfBaseline(config, 's', nanLoad, entry);
    assert.equal(nan.status, 'matched');
    assert.equal(nan.deltas?.p95Pct, undefined);
  });
});

test('基线安装与桌面批准：audit 元数据、desktop 视口取 PNG 尺寸', async () => {
  await withDir(async (dir) => {
    const config = impactConfig(dir);
    const source = path.join(dir, 'source.png');
    await writeFile(source, makePng(8, 6, [10, 20, 30]));
    const meta = await installBaseline(config, 's', {
      sourceImage: source,
      runId: 'r1',
      viewport: [8, 6],
      approvedBy: 'bob',
      audit: { forced: true, impact: { action: 'replace' } },
    });
    const log = (await readFile(path.join(baselineRoot(config), 'approvals.jsonl'), 'utf8')).trim().split('\n');
    const entry = JSON.parse(log[0]!) as Record<string, unknown>;
    assert.equal(entry.forced, true);
    assert.deepEqual(entry.impact, { action: 'replace' });
    assert.equal(entry.approvedBy, 'bob');
    assert.deepEqual(await readBaselineMeta(config, 's'), meta);

    await seedRun(dir, 'rd', [{
      name: 's',
      verdict: 'pass',
      diff: { status: 'no_baseline', threshold: 0.001 },
      png: makePng(8, 6, [10, 20, 30]),
    }]);
    const desktopConfig = impactConfig(dir, { type: 'desktop' });
    const approved = await approveSceneBaseline({ config: desktopConfig, runId: 'rd', scene: 's' });
    assert.deepEqual(approved.meta.viewport, [8, 6]);
    assert.equal(approved.impact.action, 'unchanged');
  });
});
