import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import fs from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { PNG } from 'pngjs';

import {
  baselineImagePath,
  baselineMetaPath,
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

function makePngWithOneWhitePixel(width: number, height: number): Buffer {
  const png = new PNG({ width, height });
  for (let index = 0; index < width * height; index += 1) {
    png.data[index * 4] = 0;
    png.data[index * 4 + 1] = 0;
    png.data[index * 4 + 2] = 0;
    png.data[index * 4 + 3] = 255;
  }
  png.data[0] = 255;
  png.data[1] = 255;
  png.data[2] = 255;
  return PNG.sync.write(png);
}

async function withDir(run: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'eyeguard-baseline-audit-'));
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

async function seedRun(
  dir: string,
  runId: string,
  scenes: Array<{ name: string; verdict?: string; diff?: Record<string, unknown>; perfLoads?: Record<string, unknown>[]; png?: Buffer; omitDiff?: boolean }>,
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
        ...(item.omitDiff ? {} : { diff: item.diff ?? { status: 'compared', threshold: 0.001, ratio: 0 } }),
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

function validMeta(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    project: 'p',
    scene: 'home',
    viewport: [1280, 720],
    approvedAt: '2026-12-07T00:00:00.000Z',
    approvedBy: 'tester',
    runId: 'run-1',
    sourceImage: 'current.png',
    sha256: 'a'.repeat(64),
    ...overrides,
  };
}

test('W-005 baseline 第 1 批：store/run-store 校验、时间戳与审批元数据', async () => {
  await withDir(async (dir) => {
    // 逐字段破坏 meta（其余字段合法），每个字段都必须单独导致拒绝
    const metaPath = baselineMetaPath(impactConfig(dir), 'home');
    await mkdir(path.dirname(metaPath), { recursive: true });
    await writeFile(metaPath, JSON.stringify(validMeta()), 'utf8');
    assert.ok(await readBaselineMeta(impactConfig(dir), 'home'));
    for (const field of ['project', 'scene', 'approvedAt', 'approvedBy', 'runId', 'sourceImage', 'sha256']) {
      await writeFile(metaPath, JSON.stringify(validMeta({ [field]: 42 })), 'utf8');
      assert.equal(await readBaselineMeta(impactConfig(dir), 'home'), null, `${field} 非字符串应拒绝`);
    }
    for (const content of ['"text"', '42', 'true', 'null', '[]']) {
      await writeFile(metaPath, content, 'utf8');
      assert.equal(await readBaselineMeta(impactConfig(dir), 'home'), null, `meta=${content} 应拒绝`);
    }
    const badViewports: Array<[string, string]> = [
      ['null', JSON.stringify(validMeta({ viewport: null }))],
      ['string', JSON.stringify(validMeta({ viewport: 'x' }))],
      ['short', JSON.stringify(validMeta({ viewport: [800] }))],
      ['null-element', JSON.stringify(validMeta({ viewport: [800, null] }))],
      ['non-number', JSON.stringify(validMeta({ viewport: [800, '600'] }))],
      ['infinity', JSON.stringify(validMeta({ viewport: [800, null] })).replace('[800,null]', '[800,1e999]')],
    ];
    for (const [label, content] of badViewports) {
      await writeFile(metaPath, content, 'utf8');
      assert.equal(await readBaselineMeta(impactConfig(dir), 'home'), null, `viewport=${label} 应拒绝`);
    }

    // run-store：其余字段齐全但 createdAt 非字符串必须拒绝
    const config = impactConfig(dir);
    const badRunDir = path.join(dir, '.eyeguard', 'runs', 'no-created');
    await mkdir(badRunDir, { recursive: true });
    await writeFile(path.join(badRunDir, 'result.json'), JSON.stringify({
      runId: 'no-created',
      project: 'p',
      type: 'web',
      summary: {},
      scenes: [],
    }), 'utf8');
    await assert.rejects(() => readRunResult(config, 'no-created'), /结构不完整/);
    await assert.rejects(() => readRunResult(config, 'no-created'), /结构不完整/);

    // 时间戳：历史归档文件名必须保持 ISO 安全格式（不能是 undefined 或丢分隔符）
    const source = path.join(dir, 'source.png');
    await writeFile(source, makePng(8, 6, [10, 20, 30]));
    await installBaseline(config, 'ts', { sourceImage: source, runId: 'r1', viewport: [8, 6], approvedBy: 'alice' });
    assert.deepEqual(await readdir(path.join(baselineSceneDir(config, 'ts'), 'history')), []);
    await installBaseline(config, 'ts', { sourceImage: source, runId: 'r2', viewport: [8, 6], approvedBy: 'alice' });
    const history = await readdir(path.join(baselineSceneDir(config, 'ts'), 'history'));
    assert.equal(history.length, 1);
    assert.match(history[0]!, /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z\.png$/);
    const logLines = (await readFile(path.join(baselineRoot(config), 'approvals.jsonl'), 'utf8')).trim().split('\n');
    const logEntry = JSON.parse(logLines[0]!) as Record<string, unknown>;
    assert.equal(logEntry.action, 'approve');

    // approvedBy 缺省值：有用户名取用户名，空用户名回退 'unknown'
    const osCast = os as unknown as { userInfo: () => { username: string } };
    const realUserInfo = osCast.userInfo;
    try {
      osCast.userInfo = () => ({ username: 'tester' });
      const named = await installBaseline(config, 'name', { sourceImage: source, runId: 'r3', viewport: [8, 6] });
      assert.equal(named.approvedBy, 'tester');
      osCast.userInfo = () => ({ username: '' });
      const fallback = await installBaseline(config, 'anon', { sourceImage: source, runId: 'r4', viewport: [8, 6] });
      assert.equal(fallback.approvedBy, 'unknown');
    } finally {
      osCast.userInfo = realUserInfo;
    }

    // web 批准取配置视口（不得误取 PNG 尺寸）；force 元数据只在显式 force=true 时写入
    const black = makePng(10, 10, [0, 0, 0]);
    await seedRun(dir, 'rw', [{ name: 'w', verdict: 'pass', diff: { status: 'no_baseline', threshold: 0.001 }, png: black }], 'p');
    const webConfig = impactConfig(dir, { type: 'web', viewport: { width: 12, height: 12 } });
    const normal = await approveSceneBaseline({ config: webConfig, runId: 'rw', scene: 'w' });
    assert.deepEqual(normal.meta.viewport, [12, 12]);
    const readLastLog = async (): Promise<Record<string, unknown>> => {
      const lines = (await readFile(path.join(baselineRoot(webConfig), 'approvals.jsonl'), 'utf8')).trim().split('\n');
      return JSON.parse(lines[lines.length - 1]!) as Record<string, unknown>;
    };
    const normalLog = await readLastLog();
    assert.equal(normalLog.forced, undefined);
    assert.deepEqual(normalLog.impact, summarizeImpactForLog(normal.impact));
    assert.equal(normalLog.action, 'approve');
    const forced = await approveSceneBaseline({ config: webConfig, runId: 'rw', scene: 'w', force: true });
    assert.deepEqual(forced.meta.viewport, [12, 12]);
    const forcedLog = await readLastLog();
    assert.equal(forcedLog.forced, true);
    assert.equal(forcedLog.action, 'approve');

    // resolveRunDir 非法输入与正常解析仍保持
    assert.ok(resolveRunDir(webConfig, 'run-1').endsWith(path.join('runs', 'run-1')));
    assert.throws(() => resolveRunDir(webConfig, '..'));
  });
});

test('W-005 baseline 第 2 批：性能基线的校验、归档、审批与比较边界', async () => {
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
    const metrics = (p95: number, p99: number, errorRate: number) => ({
      avgMs: p95,
      p95Ms: p95,
      p99Ms: p99,
      errorRate,
      rps: 100,
    });
    const file = perfBaselinePath(config, 's', 'steady');
    await mkdir(path.dirname(file), { recursive: true });
    const baseEntry: PerfBaselineEntry = {
      schema: 'eyguard.perf-baseline/1',
      project: 'p',
      scene: 's',
      load: 'steady',
      approvedAt: '2026-01-01T00:00:00.000Z',
      approvedBy: 'alice',
      runId: 'r1',
      isolated: true,
      tolerancePct: 10,
      metrics: metrics(100, 200, 0),
    };

    // 错误 schema 但其余字段合法：也必须返回 null
    await writeFile(file, JSON.stringify({ ...baseEntry, schema: 'eyguard.perf-baseline/other' }), 'utf8');
    assert.equal(await readPerfBaseline(config, 's', 'steady'), null);
    // 原始 JSON 中的 Infinity（1e999）不是有限数，必须拒绝（不能因 typeof number 放行）
    await writeFile(
      file,
      '{"schema":"eyguard.perf-baseline/1","project":"p","scene":"s","load":"steady","approvedAt":"x","approvedBy":"a","runId":"r1","isolated":true,"tolerancePct":10,"metrics":{"avgMs":1,"p95Ms":1,"p99Ms":1e999,"errorRate":0,"rps":1}}',
      'utf8',
    );
    assert.equal(await readPerfBaseline(config, 's', 'steady'), null);
    await rm(file, { force: true });

    // 首次安装不应创建 history 目录；已有 history 目录时重复安装也必须成功归档
    const first = await installPerfBaseline(config, {
      scene: 's',
      load: 'steady',
      metrics: metrics(100, 200, 0),
      isolated: true,
      tolerancePct: 10,
      runId: 'r1',
      approvedBy: 'alice',
    });
    assert.equal(first.archivedTo, undefined);
    const historyDir = path.join(perfBaselineDir(config, 's'), 'history');
    assert.equal(existsSync(historyDir), false);
    await mkdir(historyDir, { recursive: true });
    const second = await installPerfBaseline(config, {
      scene: 's',
      load: 'steady',
      metrics: metrics(100, 200, 0),
      isolated: true,
      tolerancePct: 10,
      runId: 'r2',
      approvedBy: 'bob',
      forced: true,
    });
    assert.ok(second.archivedTo);
    assert.match(path.basename(second.archivedTo!), /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z\.json$/);
    const logLines = (await readFile(perfBaselineApprovalsPath(config), 'utf8')).trim().split('\n');
    const lastLog = JSON.parse(logLines[logLines.length - 1]!) as Record<string, unknown>;
    assert.equal(lastLog.action, 'approve');
    assert.equal(lastLog.forced, true);

    // approvedBy 缺省值：有用户名取用户名，空用户名回退 'unknown'
    const osCast = os as unknown as { userInfo: () => { username: string } };
    const realUserInfo = osCast.userInfo;
    try {
      osCast.userInfo = () => ({ username: 'tester' });
      const named = await installPerfBaseline(config, {
        scene: 'u',
        load: 'steady',
        metrics: metrics(100, 200, 0),
        isolated: true,
        tolerancePct: 10,
        runId: 'r3',
      });
      assert.equal(named.entry.approvedBy, 'tester');
      osCast.userInfo = () => ({ username: '' });
      const anon = await installPerfBaseline(config, {
        scene: 'u',
        load: 'steady',
        metrics: metrics(100, 200, 0),
        isolated: true,
        tolerancePct: 10,
        runId: 'r4',
      });
      assert.equal(anon.entry.approvedBy, 'unknown');
    } finally {
      osCast.userInfo = realUserInfo;
    }

    // 审批：缺失 perfLoads 场景不能批准；force 元数据只在 force=true 时写入日志
    await seedRun(dir, 'rp', [
      { name: 'auto', verdict: 'pass', perfLoads: [load('steady', 100) as unknown as Record<string, unknown>] },
      { name: 'noloads', verdict: 'pass' },
      { name: 'blocked', verdict: 'blocked', perfLoads: [load('steady', 100) as unknown as Record<string, unknown>] },
    ]);
    await assert.rejects(() => approvePerfBaseline({ config, runId: 'rp', scene: 'noloads' }), /没有性能压测记录/);
    await approvePerfBaseline({ config, runId: 'rp', scene: 'auto', approvedBy: 'carol' });
    const autoLogLines = (await readFile(perfBaselineApprovalsPath(config), 'utf8')).trim().split('\n');
    const autoLog = JSON.parse(autoLogLines[autoLogLines.length - 1]!) as Record<string, unknown>;
    assert.equal(autoLog.forced, undefined);
    assert.equal(autoLog.action, 'approve');
    const forced = await approvePerfBaseline({ config, runId: 'rp', scene: 'blocked', force: true });
    const forcedLines = (await readFile(perfBaselineApprovalsPath(config), 'utf8')).trim().split('\n');
    const forcedLog = JSON.parse(forcedLines[forcedLines.length - 1]!) as Record<string, unknown>;
    assert.equal(forcedLog.forced, true);
    assert.equal(forced.entry.runId, 'rp');

    // 比较：missing 时 regressions 必须为空；错误率增量为减法；错误率边界/阈值/消息格式
    const missing = comparePerfBaseline(config, 's', load('steady', 100), null);
    assert.equal(missing.status, 'missing');
    assert.deepEqual(missing.regressions, []);

    const zeroFloor = comparePerfBaseline(config, 's', load('steady', 100, 200, 0.001), baseEntry);
    assert.equal(zeroFloor.status, 'matched');
    assert.deepEqual(zeroFloor.regressions, []);

    const lowered = comparePerfBaseline(config, 's', load('steady', 100, 200, 0.005), {
      ...baseEntry,
      metrics: metrics(100, 200, 0.01),
    });
    assert.equal(lowered.status, 'matched');
    assert.deepEqual(lowered.regressions, []);

    const raised = comparePerfBaseline(config, 's', load('steady', 100, 200, 0.02), {
      ...baseEntry,
      metrics: metrics(100, 200, 0.01),
    });
    assert.equal(raised.status, 'regressed');
    assert.deepEqual(raised.regressions, ['错误率 1.00% → 2.00%']);
    assert.equal(raised.deltas?.errorRateDelta, 0.01);

    // 恰好等于容差上限不算回归；恰好等于 minDeltaMs 的最小增量算回归
    const toleranceConfig = {
      ...config,
      perf: { isolated: true, baseline: { tolerancePct: 25, minDeltaMs: 5 } },
    } as unknown as Config;
    const atTolerance = comparePerfBaseline(toleranceConfig, 's', load('steady', 100, 80), {
      ...baseEntry,
      metrics: metrics(80, 80, 0),
    });
    assert.equal(atTolerance.status, 'matched');
    assert.deepEqual(atTolerance.regressions, []);

    const zeroTolerance = {
      ...config,
      perf: { isolated: true, baseline: { tolerancePct: 0, minDeltaMs: 5 } },
    } as unknown as Config;
    const atMinDelta = comparePerfBaseline(zeroTolerance, 's', load('steady', 15, 10), {
      ...baseEntry,
      metrics: metrics(10, 10, 0),
    });
    assert.equal(atMinDelta.status, 'regressed');
    assert.equal(atMinDelta.regressions.length, 1);
    assert.ok(atMinDelta.regressions[0]!.startsWith('p95 10ms → 15ms'));

    // p95 / p99 各自单独回归且基线为 0 时，未知百分比必须是 '+?%'
    const p95Only = comparePerfBaseline(config, 's', load('steady', 10, 1000), {
      ...baseEntry,
      metrics: metrics(0, 1000, 0),
    });
    assert.deepEqual(p95Only.regressions, ['p95 0ms → 10ms（+?%，容差 10%）']);
    const p99Only = comparePerfBaseline(config, 's', load('steady', 1000, 20), {
      ...baseEntry,
      metrics: metrics(1000, 0, 0),
    });
    assert.deepEqual(p99Only.regressions, ['p99 0ms → 20ms（+?%，容差 10%）']);

    // 非零基线错误率的降幅回归判定与 errorRateDelta 符号
    const lowerError = comparePerfBaseline(config, 's', load('steady', 100, 200, 0), {
      ...baseEntry,
      metrics: metrics(100, 200, 0.005),
    });
    assert.equal(lowerError.status, 'matched');
    assert.deepEqual(lowerError.deltas, { p95Pct: 0, p99Pct: 0, errorRateDelta: -0.005 });
  });
});

test('W-005 baseline 第 3 批：审批日志/历史版本/漂移扫描与影响分析边界', async () => {
  await withDir(async (dir) => {
    // 审批日志读取失败（路径是目录）返回空数组而不是抛错
    const logCatchDir = path.join(dir, 'log-catch');
    const logCatchConfig = impactConfig(logCatchDir);
    await mkdir(path.join(baselineRoot(logCatchConfig), 'approvals.jsonl'), { recursive: true });
    assert.deepEqual(await readApprovalLog(logCatchConfig), []);

    // runs 目录读取失败（路径是文件）返回第三态 drift 对象而不是抛错
    const runsCatchDir = path.join(dir, 'runs-catch');
    const runsCatchConfig = impactConfig(runsCatchDir);
    await mkdir(path.join(runsCatchDir, '.eyeguard'), { recursive: true });
    await writeFile(path.join(runsCatchDir, '.eyeguard', 'runs'), 'not-a-dir', 'utf8');
    assert.equal((await evaluateSceneDrift(runsCatchConfig, 's')).status, 'ok');

    // 历史版本：只统计 history 根目录下的 .png 文件（含 2 个 png，忽略文本/子目录/伪造目录名）
    const config = impactConfig(dir);
    const black = makePng(10, 10, [0, 0, 0]);
    const white = makePng(10, 10, [255, 255, 255]);
    const source = path.join(dir, 'source.png');
    await writeFile(source, black);
    await installBaseline(config, 'h', { sourceImage: source, runId: 'r0', viewport: [10, 10], approvedBy: 'alice' });
    const historyDir = path.join(baselineSceneDir(config, 'h'), 'history');
    await writeFile(path.join(historyDir, '2026-01-01T00-00-00-000Z.png'), black);
    await writeFile(path.join(historyDir, '2026-01-02T00-00-00-000Z.png'), black);
    await writeFile(path.join(historyDir, 'notes.txt'), 'x', 'utf8');
    await mkdir(path.join(historyDir, 'fake.png'));
    await seedRun(dir, 'r-h', [{ name: 'h', verdict: 'pass', diff: { status: 'compared', ratio: 0 }, png: black }]);
    const historyImpact = await analyzeBaselineImpact({ config, runId: 'r-h', scene: 'h' });
    assert.equal(historyImpact.previous.historyVersions, 2);
    assert.equal(historyImpact.previous.approvals, 1);

    // history 路径被文件占用：readdir 失败按 0 个历史版本处理
    await installBaseline(config, 'hfile', { sourceImage: source, runId: 'r0', viewport: [10, 10], approvedBy: 'alice' });
    const hfileHistory = path.join(baselineSceneDir(config, 'hfile'), 'history');
    await rm(hfileHistory, { recursive: true, force: true });
    await writeFile(hfileHistory, 'not-a-dir', 'utf8');
    await seedRun(dir, 'r-hfile', [{ name: 'hfile', verdict: 'pass', diff: { status: 'compared', ratio: 0 }, png: black }]);
    const hfileImpact = await analyzeBaselineImpact({ config, runId: 'r-hfile', scene: 'hfile' });
    assert.equal(hfileImpact.previous.historyVersions, 0);

    // 审批计数：action/project/scene 三者必须同时匹配；无效行跳过
    const approvalLines = [
      JSON.stringify({ action: 'approve', project: 'p', scene: 'count' }),
      JSON.stringify({ action: 'reject', project: 'p', scene: 'count' }),
      JSON.stringify({ action: 'approve', project: 'other', scene: 'count' }),
      JSON.stringify({ action: 'approve', project: 'p', scene: 'other' }),
      'null',
      '{broken',
      '',
    ].join('\n');
    await writeFile(path.join(baselineRoot(config), 'approvals.jsonl'), approvalLines, 'utf8');
    await mkdir(path.join(baselineSceneDir(config, 'count'), 'history'), { recursive: true });
    const countConfig = impactConfig(dir, { scenes: [{ name: 'count' }], joint: { scenarios: [] } });
    const countAudit = await auditBaselines(countConfig);
    assert.equal(countAudit.scenes[0]?.approvals, 1);

    // 漂移扫描边界：半阈值/阈值恰好命中、低于半阈值停止、缺失 diff、非 compared 带 ratio 也不计入
    const seedDriftRun = async (sub: string, name: string, scene: Record<string, unknown> | null): Promise<Config> => {
      const subDir = path.join(dir, sub);
      const subConfig = impactConfig(subDir);
      const runDir = path.join(subDir, '.eyeguard', 'runs', name);
      await mkdir(runDir, { recursive: true });
      const payload = scene === null ? { project: 'p' } : { project: 'p', scenes: [scene] };
      await writeFile(path.join(runDir, 'result.json'), JSON.stringify(payload), 'utf8');
      return subConfig;
    };
    const halfConfig = await seedDriftRun('half', 'r1', { name: 's', diff: { status: 'compared', ratio: 0.0005 } });
    assert.deepEqual(await evaluateSceneDrift(halfConfig, 's'), {
      status: 'watch', consecutive: 1, alertRuns: 2, threshold: 0.001, ratios: [0.0005],
    });
    const exactConfig = await seedDriftRun('exact', 'r1', { name: 's', diff: { status: 'compared', ratio: 0.001 } });
    assert.equal((await evaluateSceneDrift(exactConfig, 's')).consecutive, 1);
    const lowConfig = await seedDriftRun('low', 'r1', { name: 's', diff: { status: 'compared', ratio: 0.0004 } });
    assert.equal((await evaluateSceneDrift(lowConfig, 's')).consecutive, 0);
    const statusConfig = await seedDriftRun('status', 'r1', { name: 's', diff: { status: 'no_screenshot', ratio: 0.0005 } });
    assert.equal((await evaluateSceneDrift(statusConfig, 's')).consecutive, 0);
    const missingDiffConfig = await seedDriftRun('nodiff', 'r1', { name: 's' });
    assert.equal((await evaluateSceneDrift(missingDiffConfig, 's')).consecutive, 0);
    const missingScenesConfig = await seedDriftRun('noscenes', 'r1', null);
    assert.equal((await evaluateSceneDrift(missingScenesConfig, 's')).consecutive, 0);

    // alertRuns=2 时只收集 2 个近阈值 run 后立即停止（更早的第 3 个近阈值 run 不再计入）
    const multiDir = path.join(dir, 'multi');
    const multiConfig = impactConfig(multiDir);
    for (const name of ['r1', 'r2', 'r3']) {
      const runDir = path.join(multiDir, '.eyeguard', 'runs', name);
      await mkdir(runDir, { recursive: true });
      await writeFile(path.join(runDir, 'result.json'), JSON.stringify({
        project: 'p', scenes: [{ name: 's', diff: { status: 'compared', ratio: 0.0008 } }],
      }), 'utf8');
    }
    const multi = await evaluateSceneDrift(multiConfig, 's');
    assert.equal(multi.consecutive, 2);
    assert.deepEqual(multi.ratios, [0.0008, 0.0008]);

    // 排序敏感性：readdir 顺序与代码点排序不同（a < C 大小写），必须按 sort+reverse 后扫描
    const orderDir = path.join(dir, 'order');
    const orderConfig = impactConfig(orderDir);
    const writeOrderRun = async (name: string, ratio: number): Promise<void> => {
      const runDir = path.join(orderDir, '.eyeguard', 'runs', name);
      await mkdir(runDir, { recursive: true });
      await writeFile(path.join(runDir, 'result.json'), JSON.stringify({
        project: 'p', scenes: [{ name: 's', diff: { status: 'compared', ratio } }],
      }), 'utf8');
    };
    await writeOrderRun('a', 0.01);
    await writeOrderRun('C', 0.0008);
    assert.equal((await evaluateSceneDrift(orderConfig, 's')).consecutive, 0);

    // 确定性排序：注入 readdir 顺序（a 在 C 前），不依赖各平台文件系统的枚举顺序。
    // 正确实现 sort().reverse() → ['a','C']，先遇到非近阈值的 a 即停止（consecutive=0）；
    // 若去掉 .sort() 仅剩 reverse() → ['C','a']，会先收集近阈值的 C 再被 a 打断（consecutive=1）。
    const deterministicDir = path.join(dir, 'order-deterministic');
    const deterministicConfig = impactConfig(deterministicDir);
    for (const [name, ratio] of [['a', 0.01], ['C', 0.0008]] as const) {
      const runDir = path.join(deterministicDir, '.eyeguard', 'runs', name);
      await mkdir(runDir, { recursive: true });
      await writeFile(path.join(runDir, 'result.json'), JSON.stringify({
        project: 'p', scenes: [{ name: 's', diff: { status: 'compared', ratio } }],
      }), 'utf8');
    }
    const deterministicRunsDir = path.resolve(deterministicDir, '.eyeguard', 'runs');
    const originalReaddir = fs.promises.readdir;
    try {
      (fs.promises as unknown as { readdir: unknown }).readdir = async (target: unknown, options: unknown) => {
        if (path.resolve(String(target)) === deterministicRunsDir) {
          return [
            { name: 'a', isDirectory: () => true },
            { name: 'C', isDirectory: () => true },
          ];
        }
        return (originalReaddir as (t: unknown, o: unknown) => Promise<unknown>)(target, options);
      };
      syncBuiltinESMExports();
      assert.equal((await evaluateSceneDrift(deterministicConfig, 's')).consecutive, 0);
    } finally {
      (fs.promises as unknown as { readdir: unknown }).readdir = originalReaddir;
      syncBuiltinESMExports();
    }

    // 上限与文件过滤：>60 个目录只看 60 个，且 runs 目录中的普通文件不得挤占扫描名额
    const manyDir = path.join(dir, 'many');
    const manyConfig = impactConfig(manyDir, { baseline: { dir: '.eyeguard/baselines', driftAlertRuns: 100 } });
    await mkdir(path.join(manyDir, '.eyeguard', 'runs'), { recursive: true });
    for (let index = 0; index < 61; index += 1) {
      const runDir = path.join(manyDir, '.eyeguard', 'runs', `r${String(index).padStart(2, '0')}`);
      await mkdir(runDir, { recursive: true });
      await writeFile(path.join(runDir, 'result.json'), JSON.stringify({
        project: 'p', scenes: [{ name: 's', diff: { status: 'compared', ratio: 0.0008 } }],
      }), 'utf8');
    }
    await writeFile(path.join(manyDir, '.eyeguard', 'runs', 'zzz.txt'), 'not-a-run', 'utf8');
    const many = await evaluateSceneDrift(manyConfig, 's');
    assert.equal(many.consecutive, 60);
    assert.equal(many.ratios.length, 60);

    // 影响分析：无 current.png 必须抛出精确缺失文案（不是 ENOENT）
    await seedRun(dir, 'r-missing', [{ name: 'missing-png', verdict: 'pass', diff: { status: 'no_baseline' } }]);
    await assert.rejects(
      () => analyzeBaselineImpact({ config, runId: 'r-missing', scene: 'missing-png' }),
      (error: Error) => {
        assert.equal(error.message, '该运行没有场景「missing-png」的 current.png 截图');
        return true;
      },
    );

    // compared 结果的 diffImage 路径必须是 approval-diff.png
    await installBaseline(config, 'img', { sourceImage: source, runId: 'r0', viewport: [10, 10], approvedBy: 'alice' });
    await seedRun(dir, 'r-img', [{ name: 'img', verdict: 'pass', diff: { status: 'compared', ratio: 0.5 }, png: white }]);
    const imageImpact = await analyzeBaselineImpact({ config, runId: 'r-img', scene: 'img' });
    assert.equal(imageImpact.diff.status, 'compared');
    assert.equal(imageImpact.diff.diffImage, path.join(dir, '.eyeguard', 'runs', 'r-img', 'scenes', 'img', 'approval-diff.png'));
    assert.ok(existsSync(imageImpact.diff.diffImage!));

    // 图片一致但 meta 缺失：完整性非 ok，动作必须是 replace 而不是 unchanged
    const eqSceneDir = baselineSceneDir(config, 'eq-no-meta');
    await mkdir(eqSceneDir, { recursive: true });
    await writeFile(baselineImagePath(config, 'eq-no-meta'), black);
    await seedRun(dir, 'r-eq', [{ name: 'eq-no-meta', verdict: 'pass', diff: { status: 'compared', ratio: 0 }, png: black }]);
    const eqNoMeta = await analyzeBaselineImpact({ config, runId: 'r-eq', scene: 'eq-no-meta' });
    assert.equal(eqNoMeta.previous.integrity, 'missing_meta');
    assert.equal(eqNoMeta.diff.status, 'compared');
    assert.equal(eqNoMeta.diff.diffPixels, 0);
    assert.equal(eqNoMeta.action, 'replace');
    assert.ok(eqNoMeta.warnings.some((item) => item.code === 'baseline_meta_missing'));

    // 视口只差一个维度也必须告警（宽或高任一不同）
    await installBaseline(config, 'vp', { sourceImage: source, runId: 'r0', viewport: [10, 10], approvedBy: 'alice' });
    const vpMetaPath = baselineMetaPath(config, 'vp');
    const vpMeta = JSON.parse(await readFile(vpMetaPath, 'utf8')) as Record<string, unknown>;
    await seedRun(dir, 'r-vp', [{ name: 'vp', verdict: 'pass', diff: { status: 'compared', ratio: 0 }, png: black }]);
    await writeFile(vpMetaPath, JSON.stringify({ ...vpMeta, viewport: [10, 4] }), 'utf8');
    const heightOnly = await analyzeBaselineImpact({ config, runId: 'r-vp', scene: 'vp' });
    assert.deepEqual(
      heightOnly.warnings.find((item) => item.code === 'viewport_changed'),
      { code: 'viewport_changed', message: '基线视口 10x4 与当前配置视口 10x10 不一致' },
    );
    await writeFile(vpMetaPath, JSON.stringify({ ...vpMeta, viewport: [5, 10] }), 'utf8');
    const widthOnly = await analyzeBaselineImpact({ config, runId: 'r-vp', scene: 'vp' });
    assert.deepEqual(
      widthOnly.warnings.find((item) => item.code === 'viewport_changed'),
      { code: 'viewport_changed', message: '基线视口 5x10 与当前配置视口 10x10 不一致' },
    );

    // 差异读取失败时 diff_error 必须保留实际错误消息，而不是固定回退文案
    await installBaseline(config, 'broken', { sourceImage: source, runId: 'r0', viewport: [10, 10], approvedBy: 'alice' });
    await writeFile(baselineImagePath(config, 'broken'), 'not-a-png', 'utf8');
    await seedRun(dir, 'r-broken', [{ name: 'broken', verdict: 'pass', diff: { status: 'compared', ratio: 0 }, png: white }]);
    const broken = await analyzeBaselineImpact({ config, runId: 'r-broken', scene: 'broken' });
    assert.equal(broken.diff.status, 'error');
    const brokenWarning = broken.warnings.find((item) => item.code === 'diff_error');
    assert.ok(brokenWarning);
    assert.equal(brokenWarning.message, broken.diff.message);
    assert.notEqual(brokenWarning.message, '基线比对失败');

    // 大变化告警边界：ratio 恰好等于阈值（不大于）不得产生 large_change
    const boundaryDir = path.join(dir, 'boundary');
    const boundaryConfig = impactConfig(boundaryDir, {
      viewport: { width: 100, height: 10 },
      diff: { pixelThreshold: 0.001, pixelmatchThreshold: 0.1, ignoreRegions: [] },
    });
    const boundaryBaseline = path.join(dir, 'boundary-baseline.png');
    await writeFile(boundaryBaseline, makePng(100, 10, [0, 0, 0]));
    await installBaseline(boundaryConfig, 's', { sourceImage: boundaryBaseline, runId: 'r0', viewport: [100, 10], approvedBy: 'alice' });
    await seedRun(boundaryDir, 'r1', [{
      name: 's', verdict: 'pass', diff: { status: 'compared', ratio: 0 }, png: makePngWithOneWhitePixel(100, 10),
    }]);
    const boundary = await analyzeBaselineImpact({ config: boundaryConfig, runId: 'r1', scene: 's' });
    assert.equal(boundary.diff.status, 'compared');
    assert.equal(boundary.diff.ratio, 0.001);
    assert.equal(boundary.diff.diffPixels, 1);
    assert.equal(boundary.warnings.some((item) => item.code === 'large_change'), false);

    // 过期边界：批准时间恰好 30 天（固定 Date.now）不算 stale
    await installBaseline(config, 'stale', { sourceImage: source, runId: 'r0', viewport: [10, 10], approvedBy: 'alice' });
    const staleMetaPath = baselineMetaPath(config, 'stale');
    const staleMeta = JSON.parse(await readFile(staleMetaPath, 'utf8')) as Record<string, unknown>;
    const fixedNow = Date.parse('2026-12-31T00:00:00.000Z');
    await writeFile(staleMetaPath, JSON.stringify({ ...staleMeta, approvedAt: new Date(fixedNow - 30 * 86400000).toISOString() }), 'utf8');
    await seedRun(dir, 'r-stale', [{ name: 'stale', verdict: 'pass', diff: { status: 'compared', ratio: 0 }, png: black }]);
    const realNow = Date.now;
    try {
      Date.now = () => fixedNow;
      const exactThirty = await analyzeBaselineImpact({ config, runId: 'r-stale', scene: 'stale' });
      assert.equal(exactThirty.warnings.some((item) => item.code === 'stale_baseline'), false);
    } finally {
      Date.now = realNow;
    }

    // 审计中的 drift watch 告警（alertRuns=3 且连续 2 次近阈值）
    const watchDir = path.join(dir, 'watch');
    const watchConfig = impactConfig(watchDir, {
      scenes: [{ name: 'w' }],
      joint: { scenarios: [] },
      baseline: { dir: '.eyeguard/baselines', driftAlertRuns: 3 },
    });
    await installBaseline(watchConfig, 'w', { sourceImage: source, runId: 'r0', viewport: [10, 10], approvedBy: 'alice' });
    for (const name of ['rw1', 'rw2']) {
      const runDir = path.join(watchDir, '.eyeguard', 'runs', name);
      await mkdir(runDir, { recursive: true });
      await writeFile(path.join(runDir, 'result.json'), JSON.stringify({
        project: 'p', scenes: [{ name: 'w', diff: { status: 'compared', ratio: 0.0008 } }],
      }), 'utf8');
    }
    const watchAudit = await auditBaselines(watchConfig);
    assert.equal(watchAudit.scenes[0]?.drift?.status, 'watch');
    assert.deepEqual(watchAudit.scenes[0]?.warnings, ['drift_watch']);
  });
});
