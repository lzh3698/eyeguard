import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createHmac } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { loadConfig } from '../src/config/load.js';
import {
  baselineBindingSections,
  collectBaselineBindings,
  damagedBaselineBindings,
  summarizeBaselineBindings,
} from '../src/spec/baselines.js';
import {
  SPEC_BOUNDARY,
  approveSpec,
  buildSpecSections,
  buildSpecSnapshot,
  compareSpecApproval,
  evaluateSpec,
  signingKey,
  specApprovalPath,
  specArtifactExists,
  specDirectory,
  specKeyPath,
  specLogPath,
  specStatus,
} from '../src/spec/engine.js';
import type {
  Config,
  SpecApproval,
  SpecBaselineBindings,
  SpecRunResult,
} from '../src/types.js';

async function withDir(run: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'eyeguard-spec-targeted-'));
  try {
    await run(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const sha256 = (value: string | Buffer): string =>
  createHash('sha256').update(value).digest('hex');

function bindingsConfig(dir: string, overrides: Record<string, unknown> = {}): Config {
  return {
    project: 'p',
    configDir: dir,
    type: 'web',
    baseline: { dir: '.eyeguard/baselines' },
    scenes: [{ name: 'b' }, { name: 'a' }, { name: 'a' }],
    joint: {
      scenarios: [{
        name: 'j',
        channels: [{ name: 'c', scenes: [{ name: 'j2' }, { name: 'a' }] }],
      }],
    },
    perf: { baseline: { tolerancePct: 10 } },
    ...overrides,
  } as unknown as Config;
}

function baselineDir(config: Config, scene: string): string {
  return path.join(config.configDir, config.baseline.dir, config.project, scene);
}

function metaFor(config: Config, scene: string, imageSha: string): Record<string, unknown> {
  return {
    project: config.project,
    scene,
    viewport: [12, 34],
    approvedAt: '2026-01-01T00:00:00.000Z',
    approvedBy: 'alice',
    runId: 'r1',
    sha256: imageSha,
  };
}

test('spec 基线绑定：截图状态枚举与元数据透传', async () => {
  await withDir(async (dir) => {
    const config = bindingsConfig(dir);

    // 先用不存在任何基线文件的目录验证 missing 与 configuredScenes 去重排序。
    const empty = await collectBaselineBindings(config);
    assert.deepEqual(empty.screenshots.map((item) => item.scene), ['a', 'b', 'j2']);
    for (const item of empty.screenshots) {
      assert.deepEqual(item, {
        scene: item.scene,
        status: 'missing',
        imageSha256: null,
        metaSha256: null,
        approvedAt: null,
        approvedBy: null,
        runId: null,
        viewport: null,
      });
    }
    assert.deepEqual(empty.perf, []);

    const aDir = baselineDir(config, 'a');
    await mkdir(aDir, { recursive: true });
    const image = path.join(aDir, 'baseline.png');
    const metaFile = path.join(aDir, 'meta.json');
    await writeFile(image, 'image-a');
    const imageSha = sha256('image-a');
    await writeFile(metaFile, JSON.stringify(metaFor(config, 'a', imageSha)));

    // b：仅图片 -> missing_meta；j2：仅 meta -> missing_image
    const bDir = baselineDir(config, 'b');
    await mkdir(bDir, { recursive: true });
    await writeFile(path.join(bDir, 'baseline.png'), 'image-b');
    const j2Dir = baselineDir(config, 'j2');
    await mkdir(j2Dir, { recursive: true });
    await writeFile(path.join(j2Dir, 'meta.json'), JSON.stringify(metaFor(config, 'j2', imageSha)));

    const bindings = await collectBaselineBindings(config);
    const byScene = Object.fromEntries(bindings.screenshots.map((item) => [item.scene, item]));
    assert.equal(byScene.a?.status, 'approved');
    assert.equal(byScene.a?.imageSha256, imageSha);
    assert.equal(byScene.a?.metaSha256, sha256(await readFile(metaFile)));
    assert.equal(byScene.a?.approvedAt, '2026-01-01T00:00:00.000Z');
    assert.equal(byScene.a?.approvedBy, 'alice');
    assert.equal(byScene.a?.runId, 'r1');
    assert.deepEqual(byScene.a?.viewport, [12, 34]);
    assert.equal(byScene.b?.status, 'missing_meta');
    assert.equal(byScene.b?.metaSha256, null);
    assert.equal(byScene.j2?.status, 'missing_image');
    assert.equal(byScene.j2?.imageSha256, null);

    // 大写哈希也应接受（大小写不敏感比较）
    await writeFile(metaFile, JSON.stringify(metaFor(config, 'a', imageSha.toUpperCase())));
    assert.equal((await collectBaselineBindings(config)).screenshots
      .find((item) => item.scene === 'a')?.status, 'approved');

    // 哈希不一致
    await writeFile(metaFile, JSON.stringify(metaFor(config, 'a', '0'.repeat(64))));
    assert.equal((await collectBaselineBindings(config)).screenshots
      .find((item) => item.scene === 'a')?.status, 'sha_mismatch');

    // meta 结构非法/根节点非法/字段类型错误 -> invalid_meta，viewport 为 null
    const invalidMetas: unknown[] = [
      null,
      [],
      {},
      metaFor(config, 'wrong-project', imageSha),
      metaFor(config, 'wrong-scene', imageSha),
      { ...metaFor(config, 'a', imageSha), project: undefined },
      { ...metaFor(config, 'a', imageSha), scene: undefined },
      { ...metaFor(config, 'a', imageSha), sha256: 123 },
      { ...metaFor(config, 'a', imageSha), sha256: 'abc' },
      { ...metaFor(config, 'a', imageSha), sha256: 'g'.repeat(64) },
      { ...metaFor(config, 'a', imageSha), viewport: null },
      { ...metaFor(config, 'a', imageSha), viewport: [1] },
      { ...metaFor(config, 'a', imageSha), viewport: [1, '2'] },
      { ...metaFor(config, 'a', imageSha), viewport: [1, Number.NaN] },
      { ...metaFor(config, 'a', imageSha), approvedAt: undefined },
    ];
    for (const bad of invalidMetas) {
      await writeFile(metaFile, JSON.stringify(bad));
      const item = (await collectBaselineBindings(config)).screenshots
        .find((entry) => entry.scene === 'a')!;
      assert.equal(item.status, 'invalid_meta', JSON.stringify(bad));
      const vp = bad !== null && typeof bad === 'object'
        ? (bad as { viewport?: unknown }).viewport
        : undefined;
      const validViewport = Array.isArray(vp)
        && vp.length === 2
        && Number.isFinite(vp[0])
        && Number.isFinite(vp[1]);
      assert.deepEqual(item.viewport, validViewport ? [12, 34] : null, JSON.stringify(bad));
    }
    await writeFile(metaFile, '{broken');
    assert.equal((await collectBaselineBindings(config)).screenshots
      .find((item) => item.scene === 'a')?.status, 'invalid_meta');

    // 旧 baseline 的 meta 中缺少 approvedBy/runId 时透传 null
    const legacy = metaFor(config, 'a', imageSha);
    delete legacy.approvedBy;
    delete legacy.runId;
    await writeFile(metaFile, JSON.stringify(legacy));
    const legacyItem = (await collectBaselineBindings(config)).screenshots
      .find((item) => item.scene === 'a')!;
    assert.equal(legacyItem.status, 'approved');
    assert.equal(legacyItem.approvedBy, null);
    assert.equal(legacyItem.runId, null);
  });
});

test('spec 基线绑定：不可读截图/元数据与 perf 绑定排序/状态', async () => {
  await withDir(async (dir) => {
    const config = bindingsConfig(dir, { type: 'perf', scenes: [{ name: 's1' }, { name: 's2' }] });

    // 截图路径为目录时 digestOrNull 返回 null -> unreadable
    const s1Shot = baselineDir(config, 's1');
    await mkdir(path.join(s1Shot, 'baseline.png'), { recursive: true });
    await writeFile(path.join(s1Shot, 'meta.json'), JSON.stringify(metaFor(config, 's1', sha256('x'))));
    const shot = (await collectBaselineBindings(config)).screenshots
      .find((item) => item.scene === 's1')!;
    assert.equal(shot.status, 'unreadable');
    assert.equal(shot.imageSha256, null);

    const perfDir = path.join(dir, '.eyeguard', 'perf-baselines', config.project, 's1');
    await mkdir(path.join(perfDir, 'dir.json'), { recursive: true });
    await writeFile(path.join(perfDir, 'note.txt'), 'ignored');
    const entry = (load: string, overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
      schema: 'eyguard.perf-baseline/1',
      project: 'p',
      scene: 's1',
      load,
      approvedAt: '2026-01-01T00:00:00.000Z',
      approvedBy: 'bob',
      runId: 'r1',
      isolated: true,
      tolerancePct: 10,
      metrics: { avgMs: 1, p95Ms: 2, p99Ms: 3, errorRate: 0, rps: 4 },
      ...overrides,
    });
    await writeFile(path.join(perfDir, 'a.json'), JSON.stringify(entry('a')));
    await writeFile(path.join(perfDir, 'b.json'), JSON.stringify(entry('b', { schema: 'other' })));
    await writeFile(path.join(perfDir, 'c.json'), JSON.stringify(entry('c', { project: 'other' })));
    await writeFile(path.join(perfDir, 'd.json'), JSON.stringify(entry('d', { scene: 's2' })));
    await writeFile(path.join(perfDir, 'e.json'), JSON.stringify(entry('other-load')));
    await writeFile(path.join(perfDir, 'f.json'), JSON.stringify(entry('f', { metrics: { p95Ms: 1 } })));
    await writeFile(path.join(perfDir, 'g.json'), JSON.stringify(entry('g', { metrics: { ...entry('g').metrics as object, p99Ms: Number.NaN } })));
    await writeFile(path.join(perfDir, 'h.json'), '{broken');

    const perf = (await collectBaselineBindings(config)).perf;
    assert.deepEqual(perf.map((item) => item.load), ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']);
    assert.equal(perf[0]?.status, 'present');
    assert.equal(perf[0]?.scene, 's1');
    assert.equal(perf[0]?.sha256, sha256(await readFile(path.join(perfDir, 'a.json'))));
    assert.equal(perf[0]?.approvedAt, '2026-01-01T00:00:00.000Z');
    assert.equal(perf[0]?.approvedBy, 'bob');
    assert.equal(perf[0]?.runId, 'r1');
    assert.deepEqual(perf[0]?.metrics, { avgMs: 1, p95Ms: 2, p99Ms: 3, errorRate: 0, rps: 4 });
    for (const item of perf.slice(1)) {
      assert.equal(item.status, 'invalid', item.load);
      assert.equal(item.approvedAt, null, item.load);
      assert.equal(item.approvedBy, null, item.load);
      assert.equal(item.runId, null, item.load);
      assert.equal(item.metrics, null, item.load);
      assert.ok(item.sha256);
    }

    // web 配置不收集 perf 绑定
    const web = bindingsConfig(dir, { type: 'web', scenes: [{ name: 's1' }] });
    assert.deepEqual((await collectBaselineBindings(web)).perf, []);

    // 汇总/损坏清单/分段命名
    assert.deepEqual(baselineBindingSections({ screenshots: [], perf: [] }), [
      ['screenshot_baselines', []],
      ['perf_baselines', []],
    ]);
    const synthetic: SpecBaselineBindings = {
      screenshots: [
        { scene: 'ok', status: 'approved', imageSha256: null, metaSha256: null, approvedAt: null, approvedBy: null, runId: null, viewport: null },
        { scene: 'none', status: 'missing', imageSha256: null, metaSha256: null, approvedAt: null, approvedBy: null, runId: null, viewport: null },
        { scene: 'bad', status: 'missing_meta', imageSha256: null, metaSha256: null, approvedAt: null, approvedBy: null, runId: null, viewport: null },
        { scene: 'noimg', status: 'missing_image', imageSha256: null, metaSha256: null, approvedAt: null, approvedBy: null, runId: null, viewport: null },
        { scene: 'inv', status: 'invalid_meta', imageSha256: null, metaSha256: null, approvedAt: null, approvedBy: null, runId: null, viewport: null },
        { scene: 'sha', status: 'sha_mismatch', imageSha256: null, metaSha256: null, approvedAt: null, approvedBy: null, runId: null, viewport: null },
        { scene: 'unread', status: 'unreadable', imageSha256: null, metaSha256: null, approvedAt: null, approvedBy: null, runId: null, viewport: null },
      ],
      perf: [
        { scene: 's1', load: 'ok', status: 'present', sha256: null, approvedAt: null, approvedBy: null, runId: null, metrics: null },
        { scene: 's1', load: 'bad', status: 'invalid', sha256: null, approvedAt: null, approvedBy: null, runId: null, metrics: null },
        { scene: 's2', load: 'unread', status: 'unreadable', sha256: null, approvedAt: null, approvedBy: null, runId: null, metrics: null },
      ],
    };
    assert.deepEqual(damagedBaselineBindings(synthetic), [
      '截图 bad：missing_meta',
      '截图 noimg：missing_image',
      '截图 inv：invalid_meta',
      '截图 sha：sha_mismatch',
      '截图 unread：unreadable',
      '性能 s1/bad：invalid',
      '性能 s2/unread：unreadable',
    ]);
    assert.deepEqual(summarizeBaselineBindings(synthetic), {
      screenshots: 7,
      verifiedScreenshots: 1,
      perf: 3,
      scenes: ['ok', 'none', 'bad', 'noimg', 'inv', 'sha', 'unread'],
      perfRefs: ['s1/ok', 's1/bad', 's2/unread'],
    });
  });
});

const BASE_YAML = `project: spec-t
type: web
base_url: http://127.0.0.1:1
spec:
  enabled: true
  key_env: EYEGUARD_TEST_SPEC_KEY
scenes:
  - name: s
    actions: []
    checks: []
`;

async function specConfig(dir: string, yaml = BASE_YAML): Promise<Config> {
  const file = path.join(dir, 'eyeguard.yaml');
  await writeFile(file, yaml, 'utf8');
  return loadConfig(file);
}

async function withSpec(
  yaml: string,
  run: (config: Config, dir: string) => Promise<void>,
): Promise<void> {
  await withDir(async (dir) => {
    const config = await specConfig(dir, yaml);
    const previous = process.env[config.spec.keyEnv];
    delete process.env[config.spec.keyEnv];
    try {
      await run(config, dir);
    } finally {
      if (previous === undefined) delete process.env[config.spec.keyEnv];
      else process.env[config.spec.keyEnv] = previous;
    }
  });
}

test('spec 引擎：路径/密钥/状态与 missing 评估', async () => {
  await withSpec(BASE_YAML, async (config, dir) => {
    assert.equal(specDirectory(config), path.resolve(dir, config.spec.dir));
    assert.equal(specApprovalPath(config), path.join(specDirectory(config), 'spec-t.spec.json'));
    assert.equal(specKeyPath(config), path.join(specDirectory(config), 'spec-t.key'));
    assert.equal(specLogPath(config), path.join(specDirectory(config), 'spec-t.approvals.jsonl'));
    assert.equal(await specArtifactExists(config), false);

    const outside = { ...config, spec: { ...config.spec, dir: '../outside' } } as Config;
    assert.throws(() => specDirectory(outside), /spec\.dir 越出配置目录：\.\.\/outside/);

    assert.deepEqual(await signingKey(config, false), {});
    const created = await signingKey(config, true);
    assert.equal(created.source, 'local');
    assert.match(created.key ?? '', /^[a-f0-9]{64}$/);
    assert.equal((await readFile(specKeyPath(config), 'utf8')).trim(), created.key);
    assert.deepEqual(await signingKey(config, false), created);

    // 短 key 文件视为无效；create=true 也不会重建（已有文件但长度不足）
    await writeFile(specKeyPath(config), 'short\n', 'utf8');
    assert.deepEqual(await signingKey(config, false), {});
    assert.deepEqual(await signingKey(config, true), {});

    // 环境变量优先；短环境变量忽略
    process.env[config.spec.keyEnv] = 'e'.repeat(40);
    assert.deepEqual(await signingKey(config, true), { key: 'e'.repeat(40), source: 'env' });
    process.env[config.spec.keyEnv] = 'short';
    await writeFile(specKeyPath(config), `${'l'.repeat(32)}\n`, 'utf8');
    assert.deepEqual(await signingKey(config, true), { key: 'l'.repeat(32), source: 'local' });
    delete process.env[config.spec.keyEnv];

    const evaluated = await evaluateSpec(config) as SpecRunResult;
    assert.equal(evaluated.enabled, true);
    assert.equal(evaluated.status, 'missing');
    assert.match(evaluated.reason ?? '', /未找到规格审批/);
    assert.equal(evaluated.rulesHash, (await buildSpecSnapshot(config)).rulesHash);
    assert.equal(evaluated.approvedHash, undefined);
    assert.deepEqual(evaluated.baselineBinding, {
      screenshots: 1,
      verifiedScreenshots: 0,
      perf: 0,
      scenes: ['s'],
      perfRefs: [],
    });
    assert.deepEqual(evaluated.changedSections, []);
    assert.equal(evaluated.artifact, specApprovalPath(config));
    assert.equal(evaluated.boundary, SPEC_BOUNDARY);
    assert.equal(evaluated.approvedBy, undefined);
    assert.equal(evaluated.expiresAt, undefined);

    const status = await specStatus(config);
    assert.equal(status.comparison.status, 'missing');
    assert.equal(status.approvalPath, specApprovalPath(config));
    assert.equal(status.keyPath, specKeyPath(config));
    assert.equal(status.logPath, specLogPath(config));
    assert.equal(status.hasKey, true);
    assert.equal(status.snapshot.project, 'spec-t');

    const disabled = { ...config, spec: { ...config.spec, enabled: false } } as Config;
    assert.equal(await evaluateSpec(disabled), undefined);
  });
});

test('spec 引擎：审批校验、选项更新、幂等、日志与 evaluate approved', async () => {
  await withSpec(BASE_YAML, async (config) => {
    await assert.rejects(() => approveSpec(config, { approvedBy: '' }), /审批人不能为空/);
    await assert.rejects(() => approveSpec(config, { approvedBy: '   ' }), /审批人不能为空/);
    await assert.rejects(
      () => approveSpec(config, { approvedBy: 'alice', expiresAt: 'not-a-date' }),
      /expiresAt 必须是合法时间/,
    );
    await assert.rejects(
      () => approveSpec(config, { approvedBy: 'alice', expiresAt: '2000-01-01T00:00:00.000Z' }),
      /expiresAt 必须晚于当前时间/,
    );

    const expiry = new Date(Date.now() + 3_600_000).toISOString();
    const first = await approveSpec(config, {
      approvedBy: ' alice ',
      expiresAt: expiry,
      note: 'initial',
      approvalReference: 'REF-1',
    });
    assert.equal(first.unchanged, false);
    assert.equal(first.approval.approvedBy, 'alice');
    assert.equal(first.approval.note, 'initial');
    assert.equal(first.approval.approvalReference, 'REF-1');
    assert.equal(first.approval.expiresAt, expiry);
    assert.equal(first.approval.keySource, 'local');
    assert.match(first.approval.signature, /^[a-f0-9]{64}$/);
    assert.equal(first.path, specApprovalPath(config));
    assert.equal(first.log, specLogPath(config));
    assert.equal(await specArtifactExists(config), true);
    const logLines = (await readFile(first.log, 'utf8')).trim().split('\n');
    assert.equal(logLines.length, 1);
    const logEntry = JSON.parse(logLines[0]!) as Record<string, unknown>;
    assert.equal(logEntry.schema, 'eyeguard.spec-approval-log/1');
    assert.equal(logEntry.signature, first.approval.signature);

    const approved = await compareSpecApproval(config);
    assert.equal(approved.status, 'approved');
    assert.deepEqual(approved.changedSections, []);
    assert.deepEqual(approved.approval, first.approval);
    assert.equal(approved.reason, undefined);

    const evaluated = await evaluateSpec(config) as SpecRunResult;
    assert.equal(evaluated.status, 'approved');
    assert.equal(evaluated.rulesHash, appliedRulesHash(approved.snapshot));
    assert.equal(evaluated.approvedHash, first.approval.rulesHash);
    assert.equal(evaluated.approvedBy, 'alice');
    assert.equal(evaluated.approvedAt, first.approval.approvedAt);
    assert.equal(evaluated.expiresAt, expiry);
    const status = await specStatus(config);
    assert.equal(status.comparison.status, 'approved');
    assert.equal(status.hasKey, true);

    // 同参数（省略 options 视为沿用）幂等
    const same = await approveSpec(config, { approvedBy: 'alice' });
    assert.equal(same.unchanged, true);
    assert.deepEqual(same.approval, first.approval);
    assert.equal((await readFile(first.log, 'utf8')).trim().split('\n').length, 1);

    // 改 note：生成新审批，沿用 expiresAt 与 approvalReference
    const noteChanged = await approveSpec(config, { approvedBy: 'bob', note: 'updated' });
    assert.equal(noteChanged.unchanged, false);
    assert.equal(noteChanged.approval.approvedBy, 'bob');
    assert.equal(noteChanged.approval.note, 'updated');
    assert.equal(noteChanged.approval.expiresAt, expiry);
    assert.equal(noteChanged.approval.approvalReference, 'REF-1');
    assert.equal((await compareSpecApproval(config)).approval?.approvedBy, 'bob');

    // 仅改 approvalReference 也生成新审批
    const refChanged = await approveSpec(config, { approvedBy: 'bob', approvalReference: 'REF-2' });
    assert.equal(refChanged.unchanged, false);
    assert.equal(refChanged.approval.approvalReference, 'REF-2');
    assert.equal(refChanged.approval.note, 'updated');

    // 改 expiresAt（同瞬间不同格式不视为变化）
    const sameInstant = new Date(expiry).toISOString();
    assert.equal(
      (await approveSpec(config, { approvedBy: 'bob', expiresAt: sameInstant })).unchanged,
      true,
    );
    const later = new Date(Date.parse(expiry) + 60_000).toISOString();
    const expiryChanged = await approveSpec(config, { approvedBy: 'bob', expiresAt: later });
    assert.equal(expiryChanged.unchanged, false);
    assert.equal(expiryChanged.approval.expiresAt, later);
    assert.equal(expiryChanged.approval.note, 'updated');
    assert.equal(expiryChanged.approval.approvalReference, 'REF-2');

    // force 即使内容相同也重新签发并追加日志
    const forced = await approveSpec(config, { approvedBy: 'bob', force: true });
    assert.equal(forced.unchanged, false);
    assert.equal(forced.approval.expiresAt, later);
    assert.notEqual(forced.approval.signature, expiryChanged.approval.signature);
    assert.equal((await readFile(first.log, 'utf8')).trim().split('\n').length, 5);
  });
});

test('spec 引擎：同毫秒重新签发 approvedAt 单调递增且签名不同', async () => {
  await withSpec(BASE_YAML, async (config) => {
    const realNow = Date.now;
    const fixed = Date.parse('2026-12-26T00:00:00.000Z');
    Date.now = () => fixed;
    try {
      const first = await approveSpec(config, { approvedBy: 'alice' });
      const forced = await approveSpec(config, { approvedBy: 'alice', force: true });
      assert.equal(first.approval.approvedAt, new Date(fixed).toISOString());
      assert.equal(forced.approval.approvedAt, new Date(fixed + 1).toISOString());
      assert.notEqual(forced.approval.signature, first.approval.signature);
      Date.now = () => fixed + 5000;
      const later = await approveSpec(config, { approvedBy: 'alice', force: true });
      assert.equal(later.approval.approvedAt, new Date(fixed + 5000).toISOString());
    } finally {
      Date.now = realNow;
    }
  });
});

test('spec 引擎：reviewCoverage 缺省回退 section 与显式默认值哈希一致', async () => {
  await withSpec(BASE_YAML, async (config) => {
    const explicit = {
      ...config,
      reviewCoverage: { enabled: false, onGap: 'blocked', template: false, sources: [], requirements: [] },
    } as unknown as Config;
    const withoutCoverage = { ...config, reviewCoverage: undefined } as unknown as Config;
    const undefinedSections = await buildSpecSections(withoutCoverage);
    const explicitSections = await buildSpecSections(explicit);
    const undefinedCoverage = undefinedSections.find((section) => section.name === 'review_coverage')!;
    const explicitCoverage = explicitSections.find((section) => section.name === 'review_coverage')!;
    assert.equal(undefinedCoverage.hash, explicitCoverage.hash);
    assert.notEqual(undefinedCoverage.hash, (await buildSpecSections(config)).find((section) => section.name === 'review_coverage')!.hash);
  });
});

function appliedRulesHash(snapshot: { rulesHash: string }): string {
  return snapshot.rulesHash;
}

test('spec 引擎：审批文件非法根节点/字段/密钥候选分支', async () => {
  await withSpec(BASE_YAML, async (config) => {
    const approvalPath = specApprovalPath(config);
    await mkdir(path.dirname(approvalPath), { recursive: true });

    for (const [content, pattern] of [
      ['{', /规格审批文件不是合法 JSON/],
      ['null', /规格审批文件根节点必须是对象/],
      ['[]', /规格审批文件根节点必须是对象/],
      ['"x"', /规格审批文件根节点必须是对象/],
      [JSON.stringify({ schema: 'wrong', project: 'other' }), /规格审批 schema 或项目不匹配（schema=wrong，project=other）/],
      [JSON.stringify({}), /规格审批 schema 或项目不匹配（schema=缺失，project=缺失）/],
    ] as const) {
      await writeFile(approvalPath, content, 'utf8');
      const result = await compareSpecApproval(config);
      assert.equal(result.status, 'invalid', content);
      assert.match(result.reason ?? '', pattern, content);
    }

    const base = {
      schema: 'eyeguard.spec-approval/1',
      project: config.project,
      rulesHash: 'a'.repeat(64),
      sections: [{ name: 'project', hash: 'b'.repeat(64) }],
      signature: 'c'.repeat(64),
      approvedBy: 'alice',
      approvedAt: '2026-01-01T00:00:00.000Z',
    };
    const structural: unknown[] = [
      { ...base, rulesHash: 1 },
      { ...base, sections: null },
      { ...base, sections: [null] },
      { ...base, sections: [{ name: 1, hash: 'b' }] },
      { ...base, sections: [{ name: 'x', hash: 1 }] },
      { ...base, signature: 1 },
      { ...base, approvedBy: 1 },
      { ...base, approvedAt: 1 },
    ];
    for (const bad of structural) {
      await writeFile(approvalPath, JSON.stringify(bad), 'utf8');
      const result = await compareSpecApproval(config);
      assert.equal(result.status, 'invalid', JSON.stringify(bad));
      assert.equal(
        result.reason,
        '规格审批文件结构不完整（rulesHash/sections/signature/approvedBy/approvedAt 缺失或类型错误）',
        JSON.stringify(bad),
      );
    }

    // 有效签名审批，但没有任何签名密钥候选（环境变量未设且本地 key 不存在）
    const approval = await approveSpec(config, { approvedBy: 'alice' });
    await rm(specKeyPath(config), { force: true });
    const noKey = await compareSpecApproval(config);
    assert.equal(noKey.status, 'invalid');
    assert.equal(
      noKey.reason,
      `缺少规格签名密钥：请设置 ${config.spec.keyEnv}（至少 32 字节）或保留本地密钥文件 ${specKeyPath(config)}`,
    );
    assert.deepEqual(noKey.approval, approval.approval);

    // 环境变量提供错误密钥 + 本地密钥正确：候选逐个尝试后通过
    const keyText = 'k'.repeat(64);
    await writeFile(specKeyPath(config), `${keyText}\n`, 'utf8');
    process.env[config.spec.keyEnv] = 'e'.repeat(64);
    // 该审批签名用的是此前被删除的本地密钥，本地新密钥也不匹配 -> 签名失败
    const wrongSig = await compareSpecApproval(config);
    assert.equal(wrongSig.status, 'invalid');
    assert.equal(wrongSig.reason, '规格审批签名校验失败：审批文件可能被修改，或签名密钥已更换；请重新审批');

    // 短签名格式直接拒绝
    await writeFile(approvalPath, JSON.stringify({ ...approval.approval, signature: 'zz' }), 'utf8');
    assert.equal((await compareSpecApproval(config)).status, 'invalid');
    // 长度 64 但非十六进制
    await writeFile(approvalPath, JSON.stringify({ ...approval.approval, signature: 'z'.repeat(64) }), 'utf8');
    assert.equal((await compareSpecApproval(config)).status, 'invalid');
  });
});

test('spec 引擎：环境变量密钥签发、expired 与 changed/baselineOnly 分支', async () => {
  await withSpec(BASE_YAML, async (config) => {
    process.env[config.spec.keyEnv] = 'e'.repeat(40);
    const envApproved = await approveSpec(config, { approvedBy: 'alice' });
    assert.equal(envApproved.approval.keySource, 'env');
    assert.equal((await compareSpecApproval(config)).status, 'approved');
    // 去掉本地 key 后仅靠 env 验证仍通过
    await rm(specKeyPath(config), { force: true });
    assert.equal((await compareSpecApproval(config)).status, 'approved');

    // 环境变量密钥更换 -> 签名失败
    process.env[config.spec.keyEnv] = 'f'.repeat(40);
    assert.equal((await compareSpecApproval(config)).status, 'invalid');

    // 用当前 env 密钥签发，再伪造已过期时间（独立计算签名）
    const expiredAt = new Date(Date.now() - 60_000).toISOString();
    const signing = await signingKey(config, false);
    const now = new Date().toISOString();
    const snapshot = await buildSpecSnapshot(config);
    const payload: Omit<SpecApproval, 'signature'> = {
      schema: 'eyeguard.spec-approval/1',
      project: config.project,
      rulesHash: snapshot.rulesHash,
      sections: snapshot.sections,
      baselines: snapshot.baselines,
      approvedBy: 'alice',
      approvedAt: now,
      expiresAt: expiredAt,
      keySource: 'env',
    };
    const canonical = (value: unknown): unknown => {
      if (Array.isArray(value)) return value.map(canonical);
      if (value !== null && typeof value === 'object') {
        return Object.fromEntries(
          Object.entries(value as Record<string, unknown>)
            .filter(([, item]) => item !== undefined)
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([key, item]) => [key, canonical(item)]),
        );
      }
      return value;
    };
    const signaturePayload = canonical({
      version: 1,
      schema: payload.schema,
      project: payload.project,
      rulesHash: payload.rulesHash,
      sections: [...payload.sections].sort((a, b) => a.name.localeCompare(b.name)),
      approvedBy: payload.approvedBy,
      approvedAt: payload.approvedAt,
      expiresAt: payload.expiresAt ?? null,
      note: payload.note ?? null,
      approvalReference: payload.approvalReference ?? null,
      keySource: payload.keySource,
      baselines: payload.baselines,
    });
    const signature = createHmac('sha256', signing.key!).update(JSON.stringify(signaturePayload), 'utf8').digest('hex');
    const approvalPath = specApprovalPath(config);
    await writeFile(approvalPath, JSON.stringify({ ...payload, signature }), 'utf8');
    const expired = await compareSpecApproval(config);
    assert.equal(expired.status, 'expired');
    assert.equal(expired.reason, `规格审批已过期（${expiredAt}）；请重新审批`);

    // 非法 expiresAt 但签名有效也视为过期/无效时间
    const badExpiryPayload = { ...payload, expiresAt: 'not-a-date' };
    const badPayload = canonical({
      version: 1,
      schema: badExpiryPayload.schema,
      project: badExpiryPayload.project,
      rulesHash: badExpiryPayload.rulesHash,
      sections: [...badExpiryPayload.sections].sort((a, b) => a.name.localeCompare(b.name)),
      approvedBy: badExpiryPayload.approvedBy,
      approvedAt: badExpiryPayload.approvedAt,
      expiresAt: badExpiryPayload.expiresAt ?? null,
      note: badExpiryPayload.note ?? null,
      approvalReference: badExpiryPayload.approvalReference ?? null,
      keySource: badExpiryPayload.keySource,
      baselines: badExpiryPayload.baselines,
    });
    const badSignature = createHmac('sha256', signing.key!).update(JSON.stringify(badPayload), 'utf8').digest('hex');
    await writeFile(approvalPath, JSON.stringify({ ...badExpiryPayload, signature: badSignature }), 'utf8');
    assert.equal((await compareSpecApproval(config)).status, 'expired');
  });

  await withSpec(BASE_YAML, async (config) => {
    // 基线变更（baselineOnly）与规则变更（非 baselineOnly）文案
    const shotDir = baselineDir(config, 's');
    // 无任何基线时先批准；同状态再次审批幂等
    const clean = await approveSpec(config, { approvedBy: 'alice' });
    assert.equal(clean.unchanged, false);
    assert.equal(clean.approval.baselines?.screenshots[0]?.status, 'missing');
    assert.equal((await approveSpec(config, { approvedBy: 'alice' })).unchanged, true);

    // 仅出现 baseline.png（缺 meta）-> 绑定变更；损坏条目未 force 时拒绝，force 接受并记录
    await mkdir(shotDir, { recursive: true });
    await writeFile(path.join(shotDir, 'baseline.png'), 'shot');
    const damagedPreview = await compareSpecApproval(config);
    assert.equal(damagedPreview.status, 'changed');
    assert.deepEqual(damagedPreview.changedSections, ['screenshot_baselines']);
    assert.equal(
      damagedPreview.reason,
      `已绑定基线已变更（${clean.approval.rulesHash.slice(0, 12)} → ${damagedPreview.snapshot.rulesHash.slice(0, 12)}），涉及：screenshot_baselines；请确认基线审批记录后重新执行 spec-approve`,
    );
    await assert.rejects(
      () => approveSpec(config, { approvedBy: 'alice' }),
      /已绑定基线存在损坏或未完成审批的条目，拒绝批准规格（可用 --force 明确接受并记录）：截图 s：missing_meta/,
    );
    const approved = await approveSpec(config, { approvedBy: 'alice', force: true });
    assert.equal(approved.unchanged, false);
    assert.equal(approved.approval.baselines?.screenshots[0]?.status, 'missing_meta');

    // 修复基线为 approved -> screenshot_baselines 变更
    const meta = metaFor(config, 's', sha256('shot'));
    await writeFile(path.join(shotDir, 'meta.json'), JSON.stringify(meta));
    const baselineChanged = await compareSpecApproval(config);
    assert.equal(baselineChanged.status, 'changed');
    assert.deepEqual(baselineChanged.changedSections, ['screenshot_baselines']);
    assert.equal(
      baselineChanged.reason,
      `已绑定基线已变更（${approved.approval.rulesHash.slice(0, 12)} → ${baselineChanged.snapshot.rulesHash.slice(0, 12)}），涉及：screenshot_baselines；请确认基线审批记录后重新执行 spec-approve`,
    );
    const reapproved = await approveSpec(config, { approvedBy: 'alice' });
    assert.equal(reapproved.unchanged, false);
    assert.equal((await compareSpecApproval(config)).status, 'approved');

    // 规则变更（gate 字段）-> 普通 changed 文案
    const mutated = { ...config, gate: { ...config.gate, requireAllChecksCompiled: !config.gate.requireAllChecksCompiled } } as Config;
    const changed = await compareSpecApproval(mutated);
    assert.equal(changed.status, 'changed');
    assert.deepEqual(changed.changedSections, ['gate']);
    assert.equal(
      changed.reason,
      `验证规格已变更（${reapproved.approval.rulesHash.slice(0, 12)} → ${changed.snapshot.rulesHash.slice(0, 12)}），涉及：gate；请重新审批`,
    );
    const evaluatedChanged = await evaluateSpec(mutated) as SpecRunResult;
    assert.equal(evaluatedChanged.status, 'changed');
    assert.deepEqual(evaluatedChanged.changedSections, ['gate']);
  });
});

test('spec 引擎：buildSpecSections/snapshot 覆盖各配置段与契约文件哈希', async () => {
  await withSpec(BASE_YAML, async (config, dir) => {
    const sections = await buildSpecSections(config);
    const names = sections.map((section) => section.name);
    assert.deepEqual(names, [
      'project', 'scenes', 'joint', 'consensus', 'gate', 'baseline', 'diff', 'capture',
      'record', 'temporal', 'engine', 'game', 'api', 'cli', 'library', 'perf', 'embedded',
      'desktop', 'vision', 'critic', 'explorer', 'causal', 'security', 'review_exceptions',
      'review_coverage', 'contracts', 'screenshot_baselines', 'perf_baselines',
    ]);
    assert.ok(sections.every((section) => /^[a-f0-9]{64}$/.test(section.hash)));
    const snapshot = await buildSpecSnapshot(config);
    assert.equal(snapshot.schema, 'eyeguard.spec/1');
    assert.equal(snapshot.project, 'spec-t');
    assert.equal(snapshot.type, 'web');
    assert.match(snapshot.rulesHash, /^[a-f0-9]{64}$/);
    assert.deepEqual(snapshot.sections, sections);
    assert.deepEqual(snapshot.baselines, await collectBaselineBindings(config));

    // 契约模板：contract 与 grpc_contract 存在/缺失文件各自计入 contracts 段
    const contractDir = path.join(dir, 'contracts');
    await mkdir(contractDir, { recursive: true });
    await writeFile(path.join(contractDir, 'present.yaml'), 'openapi: 3.0.0', 'utf8');
    await writeFile(path.join(contractDir, 'present.proto'), 'syntax = "proto3";', 'utf8');
    const legacy = { kind: 'legacy' };
    const withTemplates = {
      ...config,
      scenes: [{
        ...config.scenes[0]!,
        templates: [
          { kind: 'contract', spec: 'contracts/present.yaml' },
          { kind: 'grpc_contract', proto: 'contracts/present.proto' },
          { kind: 'contract', spec: 'contracts/missing.yaml' },
          { kind: 'grpc_contract', proto: 'contracts/missing.proto' },
          legacy,
        ],
      }],
      joint: {
        ...config.joint,
        scenarios: [{
          name: 'sc',
          checks: [],
          channels: [{
            name: 'ch',
            type: 'api',
            scenes: [{
              ...config.scenes[0]!,
              templates: [{ kind: 'contract', spec: 'contracts/joint.yaml' }],
            }],
            extracts: [],
          }],
        }],
      },
    } as unknown as Config;
    const contracts = (await buildSpecSections(withTemplates))
      .find((section) => section.name === 'contracts')!;
    // 只比对哈希不同与稳定，不绑定内部排序细节
    assert.match(contracts.hash, /^[a-f0-9]{64}$/);
    assert.notEqual(contracts.hash, sections.find((section) => section.name === 'contracts')!.hash);
    assert.equal((await buildSpecSections(withTemplates)).find((s) => s.name === 'contracts')!.hash, contracts.hash);

    // 外置 security 段字段变化会改变 security 段哈希
    const security = sections.find((section) => section.name === 'security')!;
    const withSecurity = {
      ...config,
      security: {
        ...config.security,
        enabled: !config.security.enabled,
        mode: config.security.mode === 'enforce' ? 'audit' : 'enforce',
        authorization: { ...config.security.authorization, maxRequests: config.security.authorization.maxRequests + 1 },
        dast: { ...config.security.dast, enabled: !config.security.dast.enabled },
      },
    } as Config;
    const securityChanged = (await buildSpecSections(withSecurity))
      .find((section) => section.name === 'security')!;
    assert.notEqual(securityChanged.hash, security.hash);
  });
});
