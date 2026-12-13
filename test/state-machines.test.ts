import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { loadConfig } from '../src/config/load.js';
import {
  baselineImagePath,
  baselineMetaPath,
  baselineSceneDir,
  installBaseline,
  readBaselineMeta,
} from '../src/baseline/store.js';
import { approveSceneBaseline } from '../src/baseline/approve.js';
import { pngSize, readApprovalLog } from '../src/baseline/governance.js';
import { approveSpec, compareSpecApproval, specApprovalPath } from '../src/spec/engine.js';
import {
  addException,
  applyReviewExceptions,
  revokeException,
  validateExceptions,
} from '../src/review-exceptions/engine.js';
import {
  approvePerfBaseline,
  comparePerfBaseline,
  installPerfBaseline,
  readPerfBaseline,
} from '../src/baseline/perf.js';
import type { Config, PerfLoadRecord, SceneResult } from '../src/types.js';
import { PNG } from 'pngjs';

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
  const dir = await mkdtemp(path.join(os.tmpdir(), 'eyeguard-state-'));
  try {
    await run(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function webConfig(dir: string, overrides: Partial<Config> = {}): Config {
  return {
    project: 'p',
    configDir: dir,
    type: 'web',
    viewport: { width: 800, height: 600 },
    baseline: { dir: '.eyeguard/baselines' },
    ...overrides,
  } as unknown as Config;
}

function scene(name: string, reasons: string[]): SceneResult {
  return {
    name,
    verdict: 'needs_review',
    reasons,
    startedAt: new Date(0).toISOString(),
    durationMs: 1,
    actions: [],
    checks: [],
    capture: { consoleErrors: [], pageErrors: [], networkFailures: [], warnings: [] },
    diff: { status: 'not_applicable', threshold: 0.01 },
    baseline: { status: 'candidate' },
    screenshots: [],
  } as unknown as SceneResult;
}

test('基线状态：首次安装、重复安装归档、畸形 meta 拒绝', async () => {
  await withDir(async (dir) => {
    const config = webConfig(dir);
    const source = path.join(dir, 'source.png');
    await writeFile(source, Buffer.from('fake-png-bytes'));

    const first = await installBaseline(config, 'home', {
      sourceImage: source,
      runId: 'run-1',
      viewport: [800, 600],
      approvedBy: 'alice',
    });
    assert.equal(first.project, 'p');
    assert.equal(first.scene, 'home');
    assert.equal(first.approvedBy, 'alice');
    assert.equal(first.viewport[0], 800);
    assert.ok(first.sha256.length > 0);

    const read = await readBaselineMeta(config, 'home');
    assert.deepEqual(read, first);
    assert.equal(await readFile(baselineImagePath(config, 'home')).then((value) => value.toString()), 'fake-png-bytes');

    await installBaseline(config, 'home', {
      sourceImage: source,
      runId: 'run-2',
      viewport: [800, 600],
    });
    const history = await readdir(path.join(baselineSceneDir(config, 'home'), 'history'));
    assert.equal(history.filter((name) => name.endsWith('.png')).length, 1);

    const log = await readFile(path.join(dir, '.eyeguard/baselines/approvals.jsonl'), 'utf8');
    const entries = log.trim().split('\n').map((line) => JSON.parse(line) as Record<string, unknown>);
    assert.equal(entries.length, 2);
    assert.equal(entries[0]?.action, 'approve');

    const metaPath = baselineMetaPath(config, 'home');
    for (const [label, content] of [
      ['null', 'null'],
      ['array', '[]'],
      ['missing-fields', JSON.stringify({ project: 'p', scene: 'home' })],
      ['bad-viewport', JSON.stringify({ ...first, viewport: [800] })],
      ['bad-number', JSON.stringify({ ...first, viewport: [800, '600'] })],
      ['bad-json', '{'],
    ] as const) {
      await writeFile(metaPath, content);
      assert.equal(await readBaselineMeta(config, 'home'), null, `${label} 应被拒绝`);
    }
  });
});

function specYaml(): string {
  return `project: spec-state
type: web
base_url: http://127.0.0.1:1
spec:
  enabled: true
scenes:
  - name: home
    actions: []
    checks: []
`;
}

test('规格状态机：missing → approved → 幂等 → 篡改 invalid → expired', async () => {
  await withDir(async (dir) => {
    const file = path.join(dir, 'eyeguard.yaml');
    await writeFile(file, specYaml(), 'utf8');
    const config = await loadConfig(file);

    assert.equal((await compareSpecApproval(config)).status, 'missing');
    const approved = await approveSpec(config, { approvedBy: 'alice', note: 'initial' });
    assert.equal(approved.unchanged, false);
    assert.equal((await compareSpecApproval(config)).status, 'approved');

    const again = await approveSpec(config, { approvedBy: 'alice', note: 'initial' });
    assert.equal(again.unchanged, true);

    const approvalPath = specApprovalPath(config);
    const original = JSON.parse(await readFile(approvalPath, 'utf8')) as Record<string, unknown>;
    await writeFile(approvalPath, JSON.stringify({ ...original, note: 'tampered' }), 'utf8');
    const tampered = await compareSpecApproval(config);
    assert.equal(tampered.status, 'invalid');
    assert.match(tampered.reason ?? '', /签名校验失败/);

    const expiresAt = new Date(Date.now() + 1200).toISOString();
    await approveSpec(config, { approvedBy: 'alice', expiresAt, force: true });
    assert.equal((await compareSpecApproval(config)).status, 'approved');
    await new Promise((resolve) => setTimeout(resolve, 1300));
    const expired = await compareSpecApproval(config);
    assert.equal(expired.status, 'expired');
    assert.match(expired.reason ?? '', /过期/);
  });
});

function exceptionConfig(dir: string, overrides: Partial<Config['reviewExceptions']> = {}): Config {
  return {
    project: 'exc',
    configDir: dir,
    reviewExceptions: {
      enabled: true,
      autoClose: true,
      path: 'exceptions.json',
      keyEnv: 'EYEGUARD_TEST_EXCEPTION_KEY',
      ...overrides,
    },
  } as unknown as Config;
}

test('例外状态机：none → applied → auto_close=false 只审计 → 过期 ignored → invalid 根节点', async () => {
  await withDir(async (dir) => {
    const config = exceptionConfig(dir);
    assert.equal((await validateExceptions(config)).missing, true);
    const none = await applyReviewExceptions(config, [], undefined, undefined);
    assert.equal(none?.status, 'none');
    assert.equal(none?.reason?.includes('未配置例外文件'), true);

    const future = new Date(Date.now() + 60_000).toISOString();
    await addException(config, {
      unit: 'home',
      code: 'vision-unavailable',
      reason: 'vision 未知但不影响发布',
      approvedBy: 'alice',
      expiresAt: future,
    });

    const appliedScene = scene('home', ['存在 1 个无法评估的视觉检查项且 gate.allow_unknown=false']);
    const applied = await applyReviewExceptions(config, [appliedScene], undefined, undefined);
    assert.equal(applied?.status, 'applied');
    assert.equal(appliedScene.verdict, 'pass');
    assert.equal(applied?.applied.length, 1);
    assert.ok(appliedScene.reasons.some((reason) => reason.includes('已按签名例外关闭')));

    const auditConfig = exceptionConfig(dir, { autoClose: false });
    const auditScene = scene('home', ['存在 1 个无法评估的视觉检查项且 gate.allow_unknown=false']);
    const audit = await applyReviewExceptions(auditConfig, [auditScene], undefined, undefined);
    assert.equal(audit?.status, 'none');
    assert.equal(auditScene.verdict, 'needs_review');
    assert.ok(audit?.ignored.some((item) => item.reason.includes('auto_close=false')));

    const later = Date.now() + 120_000;
    const validation = await validateExceptions(config, { now: later });
    assert.ok(validation.ignored.some((item) => item.reason.includes('过期')));

    const exceptionsPath = path.join(dir, 'exceptions.json');
    for (const [label, content] of [
      ['array', '[]'],
      ['null', 'null'],
      ['bad-schema', JSON.stringify({ schema: 'other', project: 'exc', exceptions: [] })],
      ['bad-exceptions', JSON.stringify({ schema: 'eyeguard.review-exceptions/1', project: 'exc', exceptions: {} })],
    ] as const) {
      await writeFile(exceptionsPath, content, 'utf8');
      const invalid = await validateExceptions(config);
      assert.equal(invalid.invalid, true, `${label} 应判定 invalid`);
    }
  });
});

test('性能基线状态机：missing/matched/regressed/environment_mismatch 与畸形文件', async () => {
  await withDir(async (dir) => {
    const config = {
      project: 'p',
      configDir: dir,
      type: 'perf',
      perf: { isolated: true, baseline: { tolerancePct: 10, minDeltaMs: 5 } },
    } as unknown as Config;
    const load = (name: string, p95Ms: number): PerfLoadRecord => ({
      name,
      avgMs: p95Ms,
      p95Ms,
      p99Ms: p95Ms * 2,
      errorRate: 0,
      rps: 100,
    }) as unknown as PerfLoadRecord;

    assert.equal(await readPerfBaseline(config, 's', 'steady'), null);
    assert.equal(comparePerfBaseline(config, 's', load('steady', 100), null).status, 'missing');

    const installed = await installPerfBaseline(config, {
      scene: 's',
      load: 'steady',
      metrics: { avgMs: 100, p95Ms: 100, p99Ms: 200, errorRate: 0, rps: 100 },
      isolated: true,
      tolerancePct: 10,
      runId: 'r1',
      approvedBy: 'alice',
    });
    assert.ok(installed.path.endsWith('steady.json'));
    assert.equal((await readPerfBaseline(config, 's', 'steady'))?.approvedBy, 'alice');

    const matched = comparePerfBaseline(config, 's', load('steady', 100), await readPerfBaseline(config, 's', 'steady'));
    assert.equal(matched.status, 'matched');
    assert.equal(matched.regressions.length, 0);

    const regressed = comparePerfBaseline(config, 's', load('steady', 200), await readPerfBaseline(config, 's', 'steady'));
    assert.equal(regressed.status, 'regressed');
    assert.ok(regressed.regressions.some((item) => item.includes('p95')));

    const mismatchConfig = {
      ...config,
      perf: { isolated: false, baseline: { tolerancePct: 10, minDeltaMs: 5 } },
    } as unknown as Config;
    const mismatch = comparePerfBaseline(mismatchConfig, 's', load('steady', 100), await readPerfBaseline(config, 's', 'steady'));
    assert.equal(mismatch.status, 'environment_mismatch');

    const file = installed.path;
    await writeFile(file, JSON.stringify({ schema: 'other' }), 'utf8');
    assert.equal(await readPerfBaseline(config, 's', 'steady'), null);
    await writeFile(file, JSON.stringify({ schema: 'eyguard.perf-baseline/1', isolated: true, tolerancePct: 10, metrics: {} }), 'utf8');
    assert.equal(await readPerfBaseline(config, 's', 'steady'), null);
    await writeFile(file, '{', 'utf8');
    assert.equal(await readPerfBaseline(config, 's', 'steady'), null);
  });
});

test('性能基线审批：运行归属、场景/压测选择、阻断与 force 转移', async () => {
  await withDir(async (dir) => {
    const config = {
      project: 'p',
      configDir: dir,
      type: 'perf',
      perf: { isolated: true, baseline: { tolerancePct: 10, minDeltaMs: 5 } },
    } as unknown as Config;
    const load = (name: string): Record<string, unknown> => ({
      index: 1,
      name,
      method: 'GET',
      url: '/',
      total: 1,
      failure: 0,
      errorRate: 0,
      rps: 100,
      avgMs: 100,
      p50Ms: 100,
      p95Ms: 100,
      p99Ms: 200,
      durationMs: 100,
    });
    const runDir = path.join(dir, '.eyeguard/runs/r1');
    await mkdir(runDir, { recursive: true });
    await writeFile(path.join(runDir, 'result.json'), JSON.stringify({
      runId: 'r1',
      project: 'p',
      type: 'perf',
      createdAt: new Date(0).toISOString(),
      summary: {},
      scenes: [{
        name: 's',
        verdict: 'blocked',
        perfLoads: [load('a'), load('b')],
      }],
    }), 'utf8');

    await assert.rejects(
      () => approvePerfBaseline({ config, runId: 'r1', scene: 's' }),
      /多个压测/,
    );
    await assert.rejects(
      () => approvePerfBaseline({ config, runId: 'r1', scene: 's', load: 'missing' }),
      /找不到压测/,
    );
    await assert.rejects(
      () => approvePerfBaseline({ config, runId: 'r1', scene: 's', load: 'a' }),
      /结论为阻断/,
    );
    await assert.rejects(
      () => approvePerfBaseline({ config, runId: 'missing', scene: 's' }),
      /找不到|ENOENT|运行/,
    );

    const approved = await approvePerfBaseline({ config, runId: 'r1', scene: 's', load: 'a', force: true });
    assert.equal(approved.load, 'a');
    assert.ok(approved.entry.approvedBy.length > 0);
    assert.equal(await readPerfBaseline(config, 's', 'a').then((entry) => entry?.runId), 'r1');

    const wrongProject = {
      ...config,
      project: 'other',
    } as unknown as Config;
    await assert.rejects(
      () => approvePerfBaseline({ config: wrongProject, runId: 'r1', scene: 's', load: 'a' }),
      /不一致/,
    );

    const notPerf = { ...config, type: 'web' } as unknown as Config;
    await assert.rejects(
      () => approvePerfBaseline({ config: notPerf, runId: 'r1', scene: 's' }),
      /只有 perf 项目/,
    );
  });
});

test('基线影响分析：create → unchanged → replace → size_mismatch，阻断需 force', async () => {
  await withDir(async (dir) => {
    const config = {
      project: 'p',
      configDir: dir,
      type: 'web',
      viewport: { width: 10, height: 10 },
      baseline: { dir: '.eyeguard/baselines', driftAlertRuns: 2 },
      diff: { pixelThreshold: 0.001, pixelmatchThreshold: 0.1, ignoreRegions: [] },
    } as unknown as Config;
    const runDir = path.join(dir, '.eyeguard/runs/r1');
    const sceneDir = path.join(runDir, 'scenes/s');
    await mkdir(sceneDir, { recursive: true });
    await writeFile(path.join(sceneDir, 'current.png'), makePng(10, 10, [255, 0, 0]));
    await writeFile(path.join(runDir, 'result.json'), JSON.stringify({
      runId: 'r1',
      project: 'p',
      type: 'web',
      createdAt: new Date(0).toISOString(),
      summary: {},
      scenes: [{ name: 's', verdict: 'pass', diff: { status: 'compared', ratio: 0.005 } }],
    }), 'utf8');

    const created = await approveSceneBaseline({ config, runId: 'r1', scene: 's' });
    assert.equal(created.impact.action, 'create');
    assert.ok(created.impact.warnings.some((item) => item.code === 'first_baseline'));
    assert.equal(await pngSize(baselineImagePath(config, 's')).then(([w, h]) => `${w}x${h}`), '10x10');

    const unchanged = await approveSceneBaseline({ config, runId: 'r1', scene: 's' });
    assert.equal(unchanged.impact.action, 'unchanged');
    assert.ok(unchanged.impact.warnings.some((item) => item.code === 'no_visual_change'));

    await writeFile(path.join(sceneDir, 'current.png'), makePng(10, 10, [0, 255, 0]));
    const replaced = await approveSceneBaseline({ config, runId: 'r1', scene: 's' });
    assert.equal(replaced.impact.action, 'replace');
    assert.equal(replaced.impact.diff.status, 'compared');
    assert.ok((replaced.impact.diff.ratio ?? 0) > 0);

    await writeFile(path.join(sceneDir, 'current.png'), makePng(12, 10, [0, 0, 255]));
    const mismatch = await approveSceneBaseline({ config, runId: 'r1', scene: 's', force: true });
    assert.equal(mismatch.impact.diff.status, 'size_mismatch');
    assert.ok(mismatch.impact.warnings.some((item) => item.code === 'size_mismatch'));

    await writeFile(path.join(runDir, 'result.json'), JSON.stringify({
      runId: 'r1',
      project: 'p',
      type: 'web',
      createdAt: new Date(0).toISOString(),
      summary: {},
      scenes: [{ name: 's', verdict: 'blocked', diff: { status: 'compared', ratio: 0.005 } }],
    }), 'utf8');
    await assert.rejects(
      () => approveSceneBaseline({ config, runId: 'r1', scene: 's' }),
      /阻断/,
    );
    const forced = await approveSceneBaseline({ config, runId: 'r1', scene: 's', force: true });
    assert.ok(forced.impact.warnings.some((item) => item.code === 'scene_blocked'));

    await assert.rejects(
      () => approveSceneBaseline({ config: { ...config, project: 'other' } as unknown as Config, runId: 'r1', scene: 's' }),
      /不一致/,
    );
    await assert.rejects(
      () => approveSceneBaseline({ config, runId: 'r1', scene: 'missing' }),
      /没有场景/,
    );
    await rm(path.join(sceneDir, 'current.png'));
    await assert.rejects(
      () => approveSceneBaseline({ config, runId: 'r1', scene: 's' }),
      /current\.png/,
    );
  });
});

test('基线审计：审批日志跳过 null/数组/损坏行', async () => {
  await withDir(async (dir) => {
    const config = webConfig(dir);
    const logDir = path.join(dir, '.eyeguard/baselines');
    await mkdir(logDir, { recursive: true });
    await writeFile(path.join(logDir, 'approvals.jsonl'), [
      'null',
      '[]',
      '"text"',
      '{broken',
      JSON.stringify({ action: 'approve', project: 'p', scene: 's' }),
      '',
    ].join('\n'), 'utf8');
    const entries = await readApprovalLog(config);
    assert.equal(entries.length, 1);
    assert.equal(entries[0]?.scene, 's');
  });
});

test('例外状态机：撤销后不可再用，非法输入明确拒绝', async () => {
  await withDir(async (dir) => {
    const config = exceptionConfig(dir);
    const future = new Date(Date.now() + 60_000).toISOString();
    const entry = await addException(config, {
      unit: 'home',
      code: 'vision-unavailable',
      reason: 'r',
      approvedBy: 'alice',
      expiresAt: future,
    });
    assert.equal(await revokeException(config, entry.id), true);
    assert.equal(await revokeException(config, entry.id), false);
    const validation = await validateExceptions(config);
    assert.equal(validation.entries.length, 0);

    await assert.rejects(
      () => addException(config, { unit: '', code: 'x', reason: 'r', approvedBy: 'a', expiresAt: future }),
      /不能为空/,
    );
    await assert.rejects(
      () => addException(config, { unit: 'home', code: 'spec-schema', reason: 'r', approvedBy: 'a', expiresAt: future }),
      /不可设置例外/,
    );
    await assert.rejects(
      () => addException(config, { unit: 'home', code: 'x', match: ' ', reason: 'r', approvedBy: 'a', expiresAt: future }),
      /match 不能为空/,
    );
    await assert.rejects(
      () => addException(config, { unit: 'home', code: 'x', reason: 'r', approvedBy: 'a', expiresAt: 'not-a-date' }),
      /合法时间/,
    );
    await assert.rejects(
      () => addException(config, { unit: 'home', code: 'x', reason: 'r', approvedBy: 'a', expiresAt: '2000-01-01T00:00:00Z' }),
      /晚于当前时间/,
    );
  });
});
