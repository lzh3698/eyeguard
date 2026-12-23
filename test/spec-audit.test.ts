// @ts-nocheck
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createHmac } from 'node:crypto';
import { existsSync } from 'node:fs';
import fs from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';

import { loadConfig } from '../src/config/load.js';
import { perfBaselineDir } from '../src/baseline/perf.js';
import { collectBaselineBindings } from '../src/spec/baselines.js';
import {
  SPEC_BOUNDARY,
  approveSpec,
  buildSpecSections,
  buildSpecSnapshot,
  compareSpecApproval,
  signingKey,
  specApprovalPath,
  specKeyPath,
  specStatus,
} from '../src/spec/engine.js';

const BASE_YAML = `project: spec-t
type: web
base_url: http://127.0.0.1:1
spec:
  enabled: true
  key_env: EYEGUARD_TEST_SPEC_AUDIT_KEY
scenes:
  - name: s
    actions: []
    checks: []
`;

function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([, item]) => item !== undefined)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, item]) => [key, canonical(item)]),
    );
  }
  return value;
}

function hashOf(value) {
  return sha256(JSON.stringify(canonical(value)));
}

async function withDir(run) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'eyeguard-spec-audit-'));
  try {
    await run(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function withSpec(yaml, run) {
  await withDir(async (dir) => {
    const file = path.join(dir, 'eyeguard.yaml');
    await writeFile(file, yaml, 'utf8');
    const config = await loadConfig(file);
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

function bindingsConfig(dir, overrides = {}) {
  return {
    project: 'p',
    configDir: dir,
    type: 'web',
    baseline: { dir: '.eyeguard/baselines' },
    scenes: [{ name: 'a' }],
    joint: { scenarios: [] },
    perf: { baseline: { tolerancePct: 10 } },
    ...overrides,
  };
}

function shotMeta(config, scene, hash) {
  return {
    project: config.project,
    scene,
    viewport: [12, 34],
    approvedAt: '2026-01-01T00:00:00.000Z',
    approvedBy: 'alice',
    runId: 'r1',
    sha256: hash,
  };
}

function entry(load, metrics = { avgMs: 1, p95Ms: 2, p99Ms: 3, errorRate: 0, rps: 4 }) {
  return {
    schema: 'eyguard.perf-baseline/1',
    project: 'p',
    scene: 'a',
    load,
    approvedAt: '2026-01-01T00:00:00.000Z',
    approvedBy: 'bob',
    runId: 'r1',
    isolated: true,
    tolerancePct: 10,
    metrics,
  };
}

async function writeSignedApproval(config, overrides = {}) {
  const signing = await signingKey(config, true);
  const snapshot = await buildSpecSnapshot(config);
  const base = {
    schema: 'eyeguard.spec-approval/1',
    project: config.project,
    rulesHash: snapshot.rulesHash,
    sections: snapshot.sections,
    baselines: snapshot.baselines,
    approvedBy: 'alice',
    approvedAt: new Date().toISOString(),
    keySource: signing.source,
    ...overrides,
  };
  const payload = canonical({
    version: 1,
    schema: base.schema,
    project: base.project,
    rulesHash: base.rulesHash,
    sections: [...base.sections].sort((a, b) => a.name.localeCompare(b.name)),
    approvedBy: base.approvedBy,
    approvedAt: base.approvedAt,
    expiresAt: base.expiresAt ?? null,
    note: base.note ?? null,
    approvalReference: base.approvalReference ?? null,
    keySource: base.keySource,
    ...(base.baselines !== undefined ? { baselines: base.baselines } : {}),
  });
  const signature = createHmac('sha256', signing.key).update(JSON.stringify(payload)).digest('hex');
  await writeRawApproval(config, { ...base, signature });
  return { signature, base, snapshot };
}

async function writeRawApproval(config, approval) {
  const file = specApprovalPath(config);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify(approval), 'utf8');
}

test('W-005 spec 第 1 批：基线绑定校验、排序与不可读/畸形边界', async () => {
  await withDir(async (dir) => {
    // 截图 meta：数组 sha256、前缀/后缀污染、viewports 长度非 2 全部 invalid_meta
    const config = bindingsConfig(dir);
    const sceneDir = path.join(dir, '.eyeguard', 'baselines', 'p', 'a');
    await mkdir(sceneDir, { recursive: true });
    await writeFile(path.join(sceneDir, 'baseline.png'), 'image-a');
    const imageHash = sha256('image-a');
    const metaPath = path.join(sceneDir, 'meta.json');
    const writeMeta = async (meta) => writeFile(metaPath, JSON.stringify(meta), 'utf8');
    const statusOf = async () => (await collectBaselineBindings(config)).screenshots.find((item) => item.scene === 'a');

    await writeMeta(shotMeta(config, 'a', imageHash));
    assert.equal((await statusOf()).status, 'approved');
    await writeMeta({ ...shotMeta(config, 'a', imageHash), viewport: [1, 2, 3] });
    assert.equal((await statusOf()).status, 'invalid_meta');
    await writeMeta({ ...shotMeta(config, 'a', imageHash), sha256: [imageHash] });
    assert.equal((await statusOf()).status, 'invalid_meta');
    await writeMeta({ ...shotMeta(config, 'a', imageHash), sha256: `gg${imageHash}` });
    assert.equal((await statusOf()).status, 'invalid_meta');
    await writeMeta({ ...shotMeta(config, 'a', imageHash), sha256: `${imageHash}zz` });
    assert.equal((await statusOf()).status, 'invalid_meta');
    // 恰好 64 位十六进制但不同内容仍是 sha_mismatch（不是 invalid_meta）
    await writeMeta(shotMeta(config, 'a', '0'.repeat(64)));
    assert.equal((await statusOf()).status, 'sha_mismatch');

    // 性能基线：metrics 为 null/数组/标量/Infinity 均 invalid（覆盖 isMetrics 入口与有限性）
    const perfConfig = bindingsConfig(dir, { type: 'perf' });
    const pdir = perfBaselineDir(perfConfig, 'a');
    await mkdir(pdir, { recursive: true });
    await writeFile(path.join(pdir, 'null.json'), JSON.stringify(entry('null', null)), 'utf8');
    await writeFile(path.join(pdir, 'arr.json'), JSON.stringify(entry('arr', [])), 'utf8');
    await writeFile(path.join(pdir, 'str.json'), JSON.stringify(entry('str', 'nope')), 'utf8');
    await writeFile(path.join(pdir, 'num.json'), JSON.stringify(entry('num', 5)), 'utf8');
    await writeFile(
      path.join(pdir, 'inf.json'),
      '{"schema":"eyguard.perf-baseline/1","project":"p","scene":"a","load":"inf","isolated":true,"tolerancePct":10,"metrics":{"avgMs":1,"p95Ms":2,"p99Ms":1e999,"errorRate":0,"rps":4}}',
      'utf8',
    );
    const perf = (await collectBaselineBindings(perfConfig)).perf;
    for (const load of ['null', 'arr', 'str', 'num', 'inf']) {
      const item = perf.find((entryItem) => entryItem.load === load);
      assert.ok(item, load);
      assert.equal(item.status, 'invalid', load);
    }

    // 性能绑定排序：readdir 顺序为 ax 在前，但 localeCompare 必须让 _x 在前
    const orderDir = path.join(dir, 'order');
    const orderConfig = bindingsConfig(orderDir, { type: 'perf' });
    const orderPerfDir = perfBaselineDir(orderConfig, 'a');
    await mkdir(orderPerfDir, { recursive: true });
    await writeFile(path.join(orderPerfDir, 'ax.json'), JSON.stringify(entry('ax')), 'utf8');
    await writeFile(path.join(orderPerfDir, '_x.json'), JSON.stringify(entry('_x')), 'utf8');
    const ordered = (await collectBaselineBindings(orderConfig)).perf;
    assert.deepEqual(ordered.map((item) => item.load), ['_x', 'ax']);
    assert.ok(ordered.every((item) => item.status === 'present'));

    // 多场景排序：场景顺序优先于 load 名称（s1/z 必须排在 s2/a 前）
    const multiDir = path.join(dir, 'multi');
    const multiConfig = bindingsConfig(multiDir, {
      type: 'perf',
      scenes: [{ name: 's1' }, { name: 's2' }],
    });
    for (const [scene, load] of [['s1', 'z'], ['s2', 'a']]) {
      const targetDir = perfBaselineDir(multiConfig, scene);
      await mkdir(targetDir, { recursive: true });
      await writeFile(
        path.join(targetDir, `${load}.json`),
        JSON.stringify({ ...entry(load), scene, load }),
        'utf8',
      );
    }
    const multi = (await collectBaselineBindings(multiConfig)).perf;
    assert.deepEqual(multi.map((item) => `${item.scene}/${item.load}`), ['s1/z', 's2/a']);
    assert.ok(multi.every((item) => item.status === 'present'));
  });
});

test('W-005 spec 第 4 批：perf 基线摘要不可读但 JSON 可解析时保持 unreadable', async () => {
  await withDir(async (dir) => {
    const config = bindingsConfig(dir, { type: 'perf' });
    const perfDir = perfBaselineDir(config, 'a');
    await mkdir(perfDir, { recursive: true });
    const target = path.join(perfDir, 'unreadable.json');
    await writeFile(target, JSON.stringify(entry('unreadable')), 'utf8');
    const original = fs.createReadStream;
    fs.createReadStream = function patched(filePath, ...args) {
      if (String(filePath) === target) {
        const stream = new PassThrough();
        process.nextTick(() => stream.destroy(Object.assign(new Error('EACCES'), { code: 'EACCES' })));
        return stream;
      }
      return original.call(this, filePath, ...args);
    };
    syncBuiltinESMExports();
    try {
      const bindings = (await collectBaselineBindings(config)).perf;
      assert.equal(bindings.length, 1);
      assert.equal(bindings[0]?.load, 'unreadable');
      assert.equal(bindings[0]?.status, 'unreadable');
      assert.equal(bindings[0]?.sha256, null);
      assert.equal(bindings[0]?.approvedBy, 'bob');
    } finally {
      fs.createReadStream = original;
      syncBuiltinESMExports();
    }
  });
});

test('W-005 spec 第 2 批：规格快照覆盖全部配置段与契约模板哈希', async () => {
  await withSpec(BASE_YAML, async (config, dir) => {
    assert.ok(SPEC_BOUNDARY.includes('规格审批覆盖验证规则本身'));
    assert.ok(SPEC_BOUNDARY.includes('它不覆盖 base_url、启动命令、密钥与环境变量'));

    const clone = (value) => structuredClone(value);
    const sectionsOf = async (cfg) => {
      const list = await buildSpecSections(cfg);
      return Object.fromEntries(list.map((section) => [section.name, section.hash]));
    };

    // 构造覆盖所有嵌套配置段的富配置
    const rich = clone(config);
    rich.profile = 'deep';
    rich.joint = {
      scenarios: [{
        name: 'sc',
        checks: [{ type: 'api', target: '/x' }],
        channels: [{
          name: 'ch',
          type: 'api',
          scenes: [{ name: 'js', actions: [], checks: [] }],
          extracts: [{ name: 'v', from: 'body' }],
        }],
      }],
    };
    rich.baseline = { ...rich.baseline, dir: '.eyeguard/baselines', requireApproval: true, driftAlertRuns: 3 };
    rich.record = { ...rich.record, video: true, keyframes: ['a', 'b'], desktop: true };
    rich.api = { ...rich.api, timeoutMs: 1234 };
    rich.cli = { ...rich.cli, timeoutMs: 2345, watchFiles: ['a', 'b'] };
    rich.library = { ...rich.library, timeoutMs: 3456, testCommand: ['npm', 'test'], reportPath: 'report.json' };
    rich.perf = {
      ...rich.perf,
      mqtt: { topic: 't', message: 'm', username: 'u', password: 'secret' },
    };
    rich.embedded = { ...rich.embedded, hil: { timeoutMs: 4567 } };
    const provider = {
      name: 'vision-a',
      kind: 'openai',
      model: 'm1',
      baseUrl: 'http://127.0.0.1:1/v1',
      timeoutMs: 1111,
      maxTokens: 222,
      temperature: 0.2,
    };
    rich.vision = { ...rich.vision, enabled: true, onlyOnDiff: true, requireAgreement: true, providers: [provider] };
    rich.critic = { ...rich.critic, enabled: true, requireAgreement: true, designRules: ['r1', 'r2'], providers: [provider] };
    rich.explorer = { ...rich.explorer, enabled: true, provider: { ...provider, name: 'explorer-a' } };
    rich.causal = { ...rich.causal, enabled: true, maxHypotheses: 3, maxEvidence: 4, provider: { ...provider, name: 'causal-a' } };
    rich.security = {
      ...rich.security,
      authorization: { ...rich.security.authorization, enabled: true, allowedHosts: ['example.com'], allowProduction: true, maxRequests: 5, ratePerSecond: 2 },
      dast: { ...rich.security.dast, enabled: true, active: true, protectedPaths: ['/admin'] },
      externalScanners: [{
        name: 'semgrep',
        enabled: true,
        required: true,
        image: 'returntocorp/semgrep:latest',
        command: ['semgrep', 'scan'],
        format: 'json',
        network: 'none',
        timeoutMs: 1000,
        reportPath: 'semgrep.json',
      }],
    };
    rich.reviewExceptions = { ...rich.reviewExceptions, enabled: true, autoClose: false };

    const base = await sectionsOf(rich);
    const changedPairs = [];
    const addChange = (section, label, mutate) => changedPairs.push({ section, label, mutate });
    addChange('project', 'project.profile', (cfg) => { cfg.profile = 'other-profile'; });
    addChange('joint', 'scenario.name', (cfg) => { cfg.joint.scenarios[0].name = 'sc2'; });
    addChange('joint', 'scenario.checks', (cfg) => { cfg.joint.scenarios[0].checks = [{ type: 'cli' }]; });
    addChange('joint', 'channel.name', (cfg) => { cfg.joint.scenarios[0].channels[0].name = 'ch2'; });
    addChange('joint', 'channel.type', (cfg) => { cfg.joint.scenarios[0].channels[0].type = 'cli'; });
    addChange('joint', 'channel.scenes', (cfg) => { cfg.joint.scenarios[0].channels[0].scenes = [{ name: 'js2' }]; });
    addChange('joint', 'channel.extracts', (cfg) => { cfg.joint.scenarios[0].channels[0].extracts = [{ name: 'v2' }]; });
    addChange('baseline', 'baseline.driftAlertRuns', (cfg) => { cfg.baseline.driftAlertRuns = 9; });
    addChange('baseline', 'baseline.requireApproval', (cfg) => { cfg.baseline.requireApproval = !cfg.baseline.requireApproval; });
    addChange('record', 'record.video', (cfg) => { cfg.record.video = false; });
    addChange('record', 'record.keyframes', (cfg) => { cfg.record.keyframes = ['c']; });
    addChange('record', 'record.desktop', (cfg) => { cfg.record.desktop = false; });
    addChange('api', 'api.timeoutMs', (cfg) => { cfg.api.timeoutMs = 9999; });
    addChange('cli', 'cli.timeoutMs', (cfg) => { cfg.cli.timeoutMs = 9999; });
    addChange('cli', 'cli.watchFiles', (cfg) => { cfg.cli.watchFiles = ['c']; });
    addChange('library', 'library.timeoutMs', (cfg) => { cfg.library.timeoutMs = 9999; });
    addChange('library', 'library.testCommand', (cfg) => { cfg.library.testCommand = ['node', 'x']; });
    addChange('library', 'library.reportPath', (cfg) => { cfg.library.reportPath = 'other.json'; });
    addChange('perf', 'perf.mqtt.topic', (cfg) => { cfg.perf.mqtt.topic = 't2'; });
    addChange('embedded', 'embedded.mode', (cfg) => { cfg.embedded.mode = cfg.embedded.mode === 'tcp' ? 'serial' : 'tcp'; });
    addChange('embedded', 'embedded.hil.timeoutMs', (cfg) => { cfg.embedded.hil.timeoutMs = 9999; });
    addChange('vision', 'vision.enabled', (cfg) => { cfg.vision.enabled = !cfg.vision.enabled; });
    addChange('vision', 'vision.providers[0].model', (cfg) => { cfg.vision.providers[0].model = 'm2'; });
    addChange('critic', 'critic.enabled', (cfg) => { cfg.critic.enabled = !cfg.critic.enabled; });
    addChange('critic', 'critic.designRules', (cfg) => { cfg.critic.designRules = ['r3']; });
    addChange('explorer', 'explorer.enabled', (cfg) => { cfg.explorer.enabled = !cfg.explorer.enabled; });
    addChange('explorer', 'explorer.provider.model', (cfg) => { cfg.explorer.provider.model = 'm2'; });
    addChange('causal', 'causal.enabled', (cfg) => { cfg.causal.enabled = !cfg.causal.enabled; });
    addChange('causal', 'causal.maxHypotheses', (cfg) => { cfg.causal.maxHypotheses = 99; });
    addChange('causal', 'causal.provider.model', (cfg) => { cfg.causal.provider.model = 'm2'; });
    addChange('security', 'security.authorization.maxRequests', (cfg) => { cfg.security.authorization.maxRequests = 99; });
    addChange('security', 'security.dast.enabled', (cfg) => { cfg.security.dast.enabled = !cfg.security.dast.enabled; });
    addChange('security', 'security.externalScanners[0].timeoutMs', (cfg) => { cfg.security.externalScanners[0].timeoutMs = 9999; });
    addChange('security', 'security.externalScanners[0].image', (cfg) => { cfg.security.externalScanners[0].image = 'other:latest'; });
    addChange('review_exceptions', 'reviewExceptions.autoClose', (cfg) => { cfg.reviewExceptions.autoClose = !cfg.reviewExceptions.autoClose; });
    for (const item of changedPairs) {
      const changed = clone(rich);
      item.mutate(changed);
      const changedSections = await sectionsOf(changed);
      assert.notEqual(changedSections[item.section], base[item.section], item.label);
    }

    // contracts：空模板时必须是空数组的哈希（不能被占位字符串污染）
    const emptyContracts = await hashOf([]);
    const contractDir = path.join(dir, 'contracts');
    await mkdir(contractDir, { recursive: true });
    const yamlPath = path.join(contractDir, 'present.yaml');
    const protoPath = path.join(contractDir, 'present.proto');
    const jointPath = path.join(contractDir, 'joint.yaml');
    await writeFile(yamlPath, 'openapi: 3.0.0', 'utf8');
    await writeFile(protoPath, 'syntax = "proto3";', 'utf8');
    await writeFile(jointPath, 'openapi: 3.0.1', 'utf8');
    const plainConfig = clone(config);
    plainConfig.joint = { scenarios: [] };
    const plainContracts = (await buildSpecSections(plainConfig)).find((item) => item.name === 'contracts').hash;
    assert.equal(plainContracts, emptyContracts);

    const withTemplates = clone(config);
    withTemplates.scenes = [{
      ...withTemplates.scenes[0],
      templates: [
        { kind: 'contract', spec: 'contracts/present.yaml' },
        { kind: 'grpc_contract', proto: 'contracts/present.proto' },
        { kind: 'contract', spec: 'contracts/missing.yaml' },
        { kind: 'grpc_contract', proto: 'contracts/missing.proto' },
        { kind: 'legacy', proto: 'contracts/present.proto' },
      ],
    }];
    withTemplates.joint = {
      scenarios: [{
        name: 'sc',
        checks: [],
        channels: [{
          name: 'ch',
          type: 'api',
          scenes: [{
            ...withTemplates.scenes[0],
            templates: [{ kind: 'contract', spec: 'contracts/joint.yaml' }],
          }],
          extracts: [],
        }],
      }],
    };
    const expectedItems = [
      { scene: 's', template: 1, spec: 'contracts/present.yaml', sha256: sha256('openapi: 3.0.0') },
      { scene: 's', template: 2, spec: 'contracts/present.proto', sha256: sha256('syntax = "proto3";') },
      { scene: 's', template: 3, spec: 'contracts/missing.yaml', sha256: 'missing:ENOENT' },
      { scene: 's', template: 4, spec: 'contracts/missing.proto', sha256: 'missing:ENOENT' },
      { scene: 'sc/ch/s', template: 1, spec: 'contracts/joint.yaml', sha256: sha256('openapi: 3.0.1') },
    ];
    const contractHash = (await buildSpecSections(withTemplates)).find((item) => item.name === 'contracts').hash;
    assert.equal(contractHash, hashOf(expectedItems));
  });
});

test('W-005 spec 第 3 批：密钥/签名格式、changed 原因与审批边界', async () => {
  await withSpec(BASE_YAML, async (config) => {
    const approvalPath = specApprovalPath(config);
    const mkdirApproval = async () => mkdir(path.dirname(approvalPath), { recursive: true });
    await mkdirApproval();

    // 环境变量密钥恰好 32 字节可用
    process.env[config.spec.keyEnv] = 'e'.repeat(32);
    assert.deepEqual(await signingKey(config, false), { key: 'e'.repeat(32), source: 'env' });
    delete process.env[config.spec.keyEnv];

    // 早期返回分支的 changedSections 必须是 []（不能被占位字符串污染）
    const missing = await compareSpecApproval(config);
    assert.equal(missing.status, 'missing');
    assert.deepEqual(missing.changedSections, []);

    for (const content of ['{', 'null', '[]', '"x"']) {
      await writeFile(approvalPath, content, 'utf8');
      const result = await compareSpecApproval(config);
      assert.equal(result.status, 'invalid');
      assert.deepEqual(result.changedSections, []);
    }
    for (const content of [
      JSON.stringify({}),
      JSON.stringify({ schema: 'wrong', project: config.project }),
      JSON.stringify({ schema: 'wrong', project: 'other' }),
    ]) {
      await writeFile(approvalPath, content, 'utf8');
      const result = await compareSpecApproval(config);
      assert.equal(result.status, 'invalid');
      assert.deepEqual(result.changedSections, []);
    }

    const baseApproval = {
      schema: 'eyeguard.spec-approval/1',
      project: config.project,
      rulesHash: 'a'.repeat(64),
      sections: [{ name: 'project', hash: 'b'.repeat(64) }],
      signature: 'c'.repeat(64),
      approvedBy: 'alice',
      approvedAt: '2026-01-01T00:00:00.000Z',
    };
    // 结构校验：valid + null 混合的 sections 必须 invalid（不是 some 通过）
    await signingKey(config, true);
    await writeRawApproval(config, { ...baseApproval, sections: [{ name: 'project', hash: 'b'.repeat(64) }, null] });
    const mixedSections = await compareSpecApproval(config);
    assert.equal(mixedSections.status, 'invalid');
    assert.equal(
      mixedSections.reason,
      '规格审批文件结构不完整（rulesHash/sections/signature/approvedBy/approvedAt 缺失或类型错误）',
    );
    assert.deepEqual(mixedSections.changedSections, []);

    // 无密钥、签名失败、过期分支的 changedSections 均为 []；expiresAt 恰好等于当前时间即过期
    const fresh = await writeSignedApproval(config, { expiresAt: new Date(Date.now() + 3600000).toISOString() });
    assert.equal((await compareSpecApproval(config)).status, 'approved');
    const keyText = await readFile(specKeyPath(config), 'utf8');
    await rm(specKeyPath(config), { force: true });
    const noKey = await compareSpecApproval(config);
    assert.equal(noKey.status, 'invalid');
    assert.deepEqual(noKey.changedSections, []);
    await writeFile(specKeyPath(config), keyText, 'utf8');
    await writeRawApproval(config, { ...fresh.base, signature: 'a'.repeat(63) });
    const shortSig = await compareSpecApproval(config);
    assert.equal(shortSig.status, 'invalid');
    assert.deepEqual(shortSig.changedSections, []);
    await writeRawApproval(config, { ...fresh.base, signature: fresh.signature });
    const realNow = Date.now;
    try {
      Date.now = () => Date.parse(fresh.base.expiresAt);
      const exactExpired = await compareSpecApproval(config);
      assert.equal(exactExpired.status, 'expired');
      assert.deepEqual(exactExpired.changedSections, []);
    } finally {
      Date.now = realNow;
    }

    // 签名必须完整匹配 64 位十六进制：多 2 位/多 1 位十六进制即使 Buffer 截断后相同也必须拒绝
    await writeRawApproval(config, { ...fresh.base, signature: `${fresh.signature}zz` });
    assert.equal((await compareSpecApproval(config)).status, 'invalid');
    await writeRawApproval(config, { ...fresh.base, signature: `${fresh.signature}a` });
    assert.equal((await compareSpecApproval(config)).status, 'invalid');

    // 只错 schema 或只错 project 也必须命中 schema/项目不匹配（不是等到验签失败）
    const validShape = {
      ...fresh.base,
      signature: 'c'.repeat(64),
    };
    await writeRawApproval(config, { ...validShape, schema: 'wrong' });
    const wrongSchema = await compareSpecApproval(config);
    assert.equal(wrongSchema.status, 'invalid');
    assert.match(wrongSchema.reason, /schema 或项目不匹配（schema=wrong/);
    assert.deepEqual(wrongSchema.changedSections, []);
    await writeRawApproval(config, { ...validShape, project: 'other' });
    const wrongProject = await compareSpecApproval(config);
    assert.equal(wrongProject.status, 'invalid');
    assert.match(wrongProject.reason, /schema 或项目不匹配（schema=eyeguard\.spec-approval\/1，project=other）/);
    assert.deepEqual(wrongProject.changedSections, []);

    // 环境变量错误 + 本地密钥正确：任一候选验签通过即可 approved
    await writeRawApproval(config, { ...fresh.base, signature: fresh.signature });
    process.env[config.spec.keyEnv] = 'w'.repeat(40);
    assert.equal((await compareSpecApproval(config)).status, 'approved');
    delete process.env[config.spec.keyEnv];

    // 同一 approvalReference 再次审批仍幂等
    const withRef = await writeSignedApproval(config, { approvalReference: 'REF-9' });
    assert.equal((await compareSpecApproval(config)).status, 'approved');
    const sameRef = await approveSpec(config, { approvedBy: 'alice', approvalReference: 'REF-9' });
    assert.equal(sameRef.unchanged, true);

    // 仅 rulesHash 不同（sections 未变）：changed 且涉及未知（非 baselineOnly）
    const snapshot = await buildSpecSnapshot(config);
    const rulesOnly = await writeSignedApproval(config, {
      rulesHash: 'f'.repeat(64),
      sections: snapshot.sections,
      baselines: snapshot.baselines,
      keySource: 'local',
    });
    await writeRawApproval(config, { ...rulesOnly.base, signature: rulesOnly.signature });
    const rulesChanged = await compareSpecApproval(config);
    assert.equal(rulesChanged.status, 'changed');
    assert.deepEqual(rulesChanged.changedSections, []);
    assert.equal(rulesChanged.reason, `验证规格已变更（${'f'.repeat(12)} → ${snapshot.rulesHash.slice(0, 12)}），涉及：未知；请重新审批`);

    // 仅 sections 不同但 rulesHash 与当前一致：仍必须 changed
    const sectionsOnly = snapshot.sections.map((section) => (
      section.name === 'gate' ? { ...section, hash: 'e'.repeat(64) } : section
    ));
    const sectionOnlySigned = await writeSignedApproval(config, {
      rulesHash: snapshot.rulesHash,
      sections: sectionsOnly,
      baselines: snapshot.baselines,
      keySource: 'local',
    });
    await writeRawApproval(config, { ...sectionOnlySigned.base, signature: sectionOnlySigned.signature });
    const changedSection = await compareSpecApproval(config);
    assert.equal(changedSection.status, 'changed');
    assert.deepEqual(changedSection.changedSections, ['gate']);

    // 混合变更（普通规则 + 基线）不是 baselineOnly，且多变更名用 '、' 连接
    const mixedSectionValues = snapshot.sections.map((section) => (
      section.name === 'gate' || section.name === 'screenshot_baselines'
        ? { ...section, hash: 'd'.repeat(64) }
        : section
    ));
    const mixedSigned = await writeSignedApproval(config, {
      rulesHash: snapshot.rulesHash,
      sections: mixedSectionValues,
      baselines: snapshot.baselines,
      keySource: 'local',
    });
    await writeRawApproval(config, { ...mixedSigned.base, signature: mixedSigned.signature });
    const mixed = await compareSpecApproval(config);
    assert.equal(mixed.status, 'changed');
    assert.deepEqual(mixed.changedSections, ['gate', 'screenshot_baselines']);
    assert.ok(mixed.reason.startsWith('验证规格已变更'));
    assert.ok(mixed.reason.includes('涉及：gate、screenshot_baselines；请重新审批'));

    // 仅 perf_baselines 变更属于 baselineOnly；再叠加 screenshot_baselines 时两者用 '、' 连接
    const perfConfig = structuredClone(config);
    perfConfig.type = 'perf';
    const cleanPerf = await approveSpec(perfConfig, { approvedBy: 'alice' });
    assert.equal(cleanPerf.unchanged, false);
    const perfDir = perfBaselineDir(perfConfig, 's');
    await mkdir(perfDir, { recursive: true });
    await writeFile(path.join(perfDir, 'steady.json'), JSON.stringify({
      schema: 'eyguard.perf-baseline/1',
      project: perfConfig.project,
      scene: 's',
      load: 'steady',
      metrics: { avgMs: 1, p95Ms: 2, p99Ms: 3, errorRate: 0, rps: 4 },
    }), 'utf8');
    const perfChanged = await compareSpecApproval(perfConfig);
    assert.equal(perfChanged.status, 'changed');
    assert.deepEqual(perfChanged.changedSections, ['perf_baselines']);
    assert.ok(perfChanged.reason.startsWith('已绑定基线已变更'));
    const shotDir = path.join(perfConfig.configDir, perfConfig.baseline.dir, perfConfig.project, 's');
    await mkdir(shotDir, { recursive: true });
    await writeFile(path.join(shotDir, 'baseline.png'), 'shot', 'utf8');
    const bothBaselines = await compareSpecApproval(perfConfig);
    assert.equal(bothBaselines.status, 'changed');
    assert.deepEqual(bothBaselines.changedSections, ['screenshot_baselines', 'perf_baselines']);
    assert.ok(bothBaselines.reason.includes('涉及：screenshot_baselines、perf_baselines；请确认基线审批记录后重新执行 spec-approve'));
  });

  // 多个损坏基线同时存在时，拒绝文案用 '；' 连接
  await withSpec(BASE_YAML, async (config) => {
    const multi = structuredClone(config);
    multi.scenes = [{ name: 's' }, { name: 's2' }];
    const baseDir = path.join(multi.configDir, multi.baseline.dir, multi.project);
    for (const scene of ['s', 's2']) {
      await mkdir(path.join(baseDir, scene), { recursive: true });
      await writeFile(path.join(baseDir, scene, 'baseline.png'), 'only-image', 'utf8');
    }
    await assert.rejects(
      () => approveSpec(multi, { approvedBy: 'alice' }),
      (error) => {
        assert.equal(
          error.message,
          '已绑定基线存在损坏或未完成审批的条目，拒绝批准规格（可用 --force 明确接受并记录）：截图 s：missing_meta；截图 s2：missing_meta',
        );
        return true;
      },
    );
  });

  // createdAt 边界：expiresAt 恰好等于当前时间必须拒绝；但不能创建 key 时明确失败
  await withSpec(BASE_YAML, async (config) => {
    const fixedNow = Date.parse('2026-12-31T00:00:00.000Z');
    const realNow = Date.now;
    try {
      Date.now = () => fixedNow;
      await assert.rejects(
        () => approveSpec(config, { approvedBy: 'alice', expiresAt: new Date(fixedNow).toISOString() }),
        /expiresAt 必须晚于当前时间/,
      );
    } finally {
      Date.now = realNow;
    }
    await mkdir(path.dirname(specKeyPath(config)), { recursive: true });
    await writeFile(specKeyPath(config), 'short\n', 'utf8');
    await assert.rejects(() => approveSpec(config, { approvedBy: 'alice' }), /无法创建规格签名密钥/);
  });

  // 过期审批不得沿用过期时间；恰好到期（>=）也不得沿用
  await withSpec(BASE_YAML, async (config) => {
    const expiry = new Date(Date.now() + 3600000).toISOString();
    await approveSpec(config, { approvedBy: 'alice', expiresAt: expiry });
    const realNow = Date.now;
    try {
      Date.now = () => Date.parse(expiry);
      const reapproved = await approveSpec(config, { approvedBy: 'alice', force: true });
      assert.equal(reapproved.approval.expiresAt, undefined);
    } finally {
      Date.now = realNow;
    }
    const expiry2 = new Date(Date.now() + 7200000).toISOString();
    await approveSpec(config, { approvedBy: 'alice', expiresAt: expiry2, force: true });
    try {
      Date.now = () => Date.parse(expiry2) + 1;
      const reapprovedExpired = await approveSpec(config, { approvedBy: 'alice', force: true });
      assert.equal(reapprovedExpired.approval.expiresAt, undefined);
    } finally {
      Date.now = realNow;
    }
  });

  // specStatus 不得为了探测密钥而创建本地 key 文件
  await withSpec(BASE_YAML, async (config) => {
    const status = await specStatus(config);
    assert.equal(status.hasKey, false);
    assert.equal(existsSync(specKeyPath(config)), false);
  });
});
