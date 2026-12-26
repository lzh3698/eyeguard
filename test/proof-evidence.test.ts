import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, unlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Config, RunResult } from '../src/types.js';
import { VERSION } from '../src/version.js';
import {
  EVIDENCE_BUNDLE_BOUNDARY,
  checkEvidenceHash,
  computeRulesVersion,
  environmentFingerprint,
  ruleVersionForCheck,
  sha256Hex,
  stableStringify,
  verifyEvidenceBundle,
  writeEvidenceBundle,
} from '../src/evidence/verdict-evidence.js';

function makeResult(overrides: Partial<RunResult> = {}): RunResult {
  const check = {
    id: 'check-home',
    source: 'check' as const,
    type: 'deterministic' as const,
    kind: 'expr' as const,
    description: '首页检查',
    status: 'pass' as const,
    detail: 'ok',
    expr: 'true',
    evaluated: true,
  };
  return {
    schemaVersion: 'test',
    runId: 'run-1',
    project: 'evidence-unit',
    type: 'api',
    adapter: { kind: 'api', maturity: 'stable' },
    createdAt: '2026-12-26T00:00:00.000Z',
    finishedAt: '2026-12-26T00:00:01.000Z',
    verdict: 'pass',
    verdictLabel: '通过',
    reasons: [],
    scenes: [{ name: 'home', checks: [check] }],
    summary: {},
    review: {},
    vision: {},
    coverage: {},
    risk: {},
    cost: {},
    environment: { node: process.version, platform: process.platform, browser: 'none', viewport: [1280, 720] },
    artifacts: {},
    ...overrides,
  } as unknown as RunResult;
}

function makeConfig(): Config {
  return {
    project: 'evidence-unit',
    configDir: 'C:/fixture',
    configPath: 'C:/fixture/eyeguard.yaml',
  } as unknown as Config;
}

test('evidence：规范化哈希与版本/环境/检查哈希稳定可复算', () => {
  assert.equal(stableStringify({ b: 1, a: { d: 2, c: [1, undefined] } }), '{"a":{"c":[1,null],"d":2},"b":1}');
  assert.equal(sha256Hex('abc').length, 64);
  const result = makeResult();
  const env1 = environmentFingerprint({ viewport: [1280, 720], browser: 'none', platform: 'win32', node: 'v24' });
  const env2 = environmentFingerprint({ node: 'v24', platform: 'win32', browser: 'none', viewport: [1280, 720] });
  assert.equal(env1, env2);
  const check = result.scenes[0]!.checks[0]!;
  assert.match(ruleVersionForCheck(check), /^[a-f0-9]{64}$/);
  assert.match(checkEvidenceHash('home', check), /^[a-f0-9]{64}$/);
  assert.notEqual(checkEvidenceHash('home', check), checkEvidenceHash('other', check));
  assert.equal(computeRulesVersion(result), computeRulesVersion(makeResult()));
  assert.match(computeRulesVersion(result), /^[a-f0-9]{64}$/);
});

test('evidence：写入证据包并通过离线复核，绑定规则/环境/工具/时间/复现命令', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'eyeguard-evidence-'));
  try {
    const result = makeResult();
    await writeFile(path.join(dir, 'result.json'), JSON.stringify(result), 'utf8');
    await writeFile(path.join(dir, 'report.md'), '# report\n', 'utf8');
    const bundle = await writeEvidenceBundle({ runDir: dir, result, config: makeConfig() });
    assert.equal(bundle.schema, 'eyeguard.evidence/1');
    assert.equal(bundle.boundary, EVIDENCE_BUNDLE_BOUNDARY);
    assert.equal(bundle.toolVersion, VERSION);
    assert.equal(bundle.environmentFingerprint, environmentFingerprint(result.environment));
    assert.equal(bundle.rulesVersion, computeRulesVersion(result));
    assert.ok(bundle.files.some((file) => file.path === 'result.json' && file.role === 'result'));
    assert.ok(bundle.files.some((file) => file.path === 'report.md' && file.role === 'report'));
    assert.equal(bundle.checks.length, 1);
    const binding = bundle.checks[0]!;
    assert.equal(binding.scene, 'home');
    assert.equal(binding.checkId, 'check-home');
    assert.equal(binding.toolVersion, VERSION);
    assert.equal(binding.environmentFingerprint, bundle.environmentFingerprint);
    assert.equal(binding.reproCommand, 'eyeguard run home --config eyeguard.yaml');
    assert.ok(Number.isFinite(Date.parse(binding.recordedAt)));
    const report = await verifyEvidenceBundle(dir);
    assert.equal(report.passed, true);
    assert.equal(report.status, 'passed');
    assert.equal(report.verdictImpact, 'none');
    assert.equal(report.checkedFiles, 2);
    assert.equal(report.checkedChecks, 1);
    assert.deepEqual(report.issues, []);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('evidence：删除/篡改/缺失证据与绑定不一致均降级 needs_review', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'eyeguard-evidence-'));
  try {
    const result = makeResult();
    await writeFile(path.join(dir, 'result.json'), JSON.stringify(result), 'utf8');
    await writeFile(path.join(dir, 'report.md'), '# report\n', 'utf8');
    await writeFile(path.join(dir, 'artifact.txt'), 'evidence', 'utf8');
    await writeEvidenceBundle({ runDir: dir, result, config: makeConfig() });

    // 1) 篡改证据文件
    await writeFile(path.join(dir, 'artifact.txt'), 'tampered', 'utf8');
    const tampered = await verifyEvidenceBundle(dir);
    assert.equal(tampered.passed, false);
    assert.equal(tampered.status, 'needs_review');
    assert.ok(tampered.issues.some((issue) => issue.code === 'tampered_file' && issue.path === 'artifact.txt'));

    // 2) 删除证据文件
    await unlink(path.join(dir, 'artifact.txt'));
    const missing = await verifyEvidenceBundle(dir);
    assert.equal(missing.passed, false);
    assert.ok(missing.issues.some((issue) => issue.code === 'missing_file' && issue.path === 'artifact.txt'));
    await writeFile(path.join(dir, 'artifact.txt'), 'evidence', 'utf8');

    // 3) 删除 pass 检查绑定
    const original = await readFile(path.join(dir, 'evidence.json'), 'utf8');
    const bundle = JSON.parse(original);
    await writeFile(path.join(dir, 'evidence.json'), JSON.stringify({ ...bundle, checks: [] }), 'utf8');
    const missingBinding = await verifyEvidenceBundle(dir);
    assert.equal(missingBinding.passed, false);
    assert.ok(missingBinding.issues.some((issue) => issue.code === 'missing_binding' && issue.checkId === 'check-home'));

    // 4) 绑定证据哈希不一致
    await writeFile(path.join(dir, 'evidence.json'), JSON.stringify({
      ...bundle,
      checks: [{ ...bundle.checks[0], evidenceHash: 'f'.repeat(64) }],
    }), 'utf8');
    const mismatch = await verifyEvidenceBundle(dir);
    assert.ok(mismatch.issues.some((issue) => issue.code === 'binding_mismatch' && issue.checkId === 'check-home'));

    // 5) 工具版本/环境指纹/规则版本不一致
    await writeFile(path.join(dir, 'evidence.json'), JSON.stringify({
      ...bundle,
      toolVersion: '0.0.0-other',
      environmentFingerprint: 'e'.repeat(64),
      rulesVersion: 'd'.repeat(64),
    }), 'utf8');
    const mismatchedVersions = await verifyEvidenceBundle(dir);
    assert.ok(mismatchedVersions.issues.some((issue) => issue.code === 'tool_version_mismatch'));
    assert.ok(mismatchedVersions.issues.some((issue) => issue.code === 'environment_mismatch'));
    assert.ok(mismatchedVersions.issues.some((issue) => issue.code === 'rule_version_mismatch'));

    // 6) 证据包缺失/非法/result.json 缺失
    await unlink(path.join(dir, 'evidence.json'));
    const noBundle = await verifyEvidenceBundle(dir);
    assert.ok(noBundle.issues.some((issue) => issue.code === 'missing_bundle'));
    await writeFile(path.join(dir, 'evidence.json'), '{not-json', 'utf8');
    const badBundle = await verifyEvidenceBundle(dir);
    assert.ok(badBundle.issues.some((issue) => issue.code === 'invalid_bundle'));
    await writeFile(path.join(dir, 'evidence.json'), JSON.stringify(bundle), 'utf8');
    await unlink(path.join(dir, 'result.json'));
    const noResult = await verifyEvidenceBundle(dir);
    assert.ok(noResult.issues.some((issue) => issue.code === 'missing_result'));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
