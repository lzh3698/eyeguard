import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import type { Config, RunResult } from '../src/types.js';
import { VERSION } from '../src/version.js';
import { writeEvidenceBundle } from '../src/evidence/verdict-evidence.js';
import {
  GOVERNANCE_BOUNDARY,
  GOVERNANCE_SCHEMA,
  GOVERNANCE_SIGNOFF_SCHEMA,
  REQUIRED_IRREDUCIBLE_IDS,
  computeSignoffSignature,
  evaluateGovernance,
  governanceSignoffsPath,
  governanceStatus,
  irreducibleItemHash,
  normalizeGovernanceExpiry,
  readGovernanceSignoffs,
  signGovernanceItem,
  validateGovernanceLedger,
  verifySignoffSignature,
  type GovernanceEvidenceRef,
  type GovernanceLedger,
  type GovernanceSignoff,
  type GovernanceStatus,
} from '../src/governance/ledger.js';
import { renderGovernanceStatus } from '../src/governance/report.js';

function officialLedger(): GovernanceLedger {
  const raw = JSON.parse(readFileSync(path.join(process.cwd(), 'docs', 'irreducible-items.json'), 'utf8'));
  return validateGovernanceLedger(raw);
}

function signoffFor(
  ledger: GovernanceLedger,
  itemId: string,
  key: string,
  options: { expiresAt?: string; itemHash?: string; role?: string; evidence?: GovernanceEvidenceRef } = {},
): GovernanceSignoff {
  const item = ledger.items.find((entry) => entry.id === itemId);
  assert.ok(item);
  const base: Omit<GovernanceSignoff, 'signature'> = {
    schema: GOVERNANCE_SIGNOFF_SCHEMA,
    version: 1,
    project: 'governance-test',
    item: item.id,
    itemHash: options.itemHash ?? irreducibleItemHash(item),
    signer: '张三',
    role: options.role ?? item.requiredRole,
    signedAt: '2026-12-07T00:00:00.000Z',
    expiresAt: options.expiresAt ?? '2027-12-31T23:59:59.999Z',
    keySource: 'env',
    ...(options.evidence ? { evidence: options.evidence } : {}),
  };
  return { ...base, signature: computeSignoffSignature(base, key) };
}

test('不可消除项台账覆盖 L5 五项且拒绝缺项与重复 id', () => {
  const ledger = officialLedger();
  assert.equal(ledger.schema, GOVERNANCE_SCHEMA);
  assert.deepEqual(ledger.items.map((item) => item.id).sort(), [...REQUIRED_IRREDUCIBLE_IDS].sort());
  for (const item of ledger.items) {
    assert.ok(item.residualRisk.length > 0);
    assert.ok(item.requiredRole.length > 0);
  }
  const missing = structuredClone(ledger) as unknown as { items: Array<Record<string, unknown>> };
  missing.items = missing.items.filter((item) => item.id !== 'production-capacity');
  assert.throws(() => validateGovernanceLedger(missing), /缺少必需条目/);
  const duplicated = structuredClone(ledger) as unknown as { items: Array<Record<string, unknown>> };
  duplicated.items.push({ ...duplicated.items[0] });
  assert.throws(() => validateGovernanceLedger(duplicated), /重复/);
});

test('签署载荷可验证，篡改签署人或到期时间即失效', () => {
  const ledger = officialLedger();
  const key = 'k'.repeat(48);
  const signoff = signoffFor(ledger, 'unknown-vulnerabilities', key);
  assert.equal(verifySignoffSignature(signoff, key), true);
  assert.equal(verifySignoffSignature({ ...signoff, signer: '李四' }, key), false);
  assert.equal(verifySignoffSignature({ ...signoff, expiresAt: '2030-01-01T00:00:00.000Z' }, key), false);
  assert.equal(verifySignoffSignature(signoff, 'x'.repeat(48)), false);
});

test('签署到期时间只接受未来时间且日期按当日结束计算', () => {
  const now = Date.parse('2026-12-07T12:00:00.000Z');
  assert.equal(normalizeGovernanceExpiry('2027-01-31', now), '2027-01-31T23:59:59.999Z');
  assert.equal(normalizeGovernanceExpiry('2027-01-31T00:00:00.000Z', now), '2027-01-31T00:00:00.000Z');
  assert.throws(() => normalizeGovernanceExpiry('2026-01-01', now), /晚于当前时间/);
  assert.throws(() => normalizeGovernanceExpiry('not-a-date', now), /合法日期/);
});

test('未签署、有效、到期、台账变更与签名无效分状态报告', () => {
  const ledger = officialLedger();
  const key = 'g'.repeat(48);
  const signoffs = ledger.items.map((item) => signoffFor(ledger, item.id, key));
  const now = Date.parse('2027-01-01T00:00:00.000Z');
  const complete = evaluateGovernance({ ledger, signoffs, key, project: 'governance-test', nowMs: now });
  assert.equal(complete.complete, true);
  assert.equal(complete.valid, ledger.items.length);

  const unsigned = evaluateGovernance({
    ledger,
    signoffs: signoffs.filter((item) => item.item !== 'absolute-proof'),
    key,
    project: 'governance-test',
    nowMs: now,
  });
  assert.equal(unsigned.complete, false);
  assert.equal(unsigned.unsigned, 1);
  assert.equal(unsigned.items.find((item) => item.item.id === 'absolute-proof')?.status, 'unsigned');

  const expired = evaluateGovernance({
    ledger,
    signoffs,
    key,
    project: 'governance-test',
    nowMs: Date.parse('2028-06-01T00:00:00.000Z'),
  });
  assert.equal(expired.expired, ledger.items.length);

  const changed = evaluateGovernance({
    ledger,
    signoffs: [signoffFor(ledger, 'unknown-vulnerabilities', key, { itemHash: 'a'.repeat(64) })],
    key,
    project: 'governance-test',
    nowMs: now,
  });
  assert.equal(changed.changed, 1);
  assert.equal(changed.items.find((item) => item.item.id === 'unknown-vulnerabilities')?.status, 'changed');

  const first = signoffs[0];
  assert.ok(first);
  const invalid = evaluateGovernance({
    ledger,
    signoffs: [{ ...first, signature: 'b'.repeat(64) }],
    key,
    project: 'governance-test',
    nowMs: now,
  });
  assert.equal(invalid.invalid, 1);
});

test('责任角色不符或关联证据链状态异常时签署无效可见', () => {
  const ledger = officialLedger();
  const key = 'r'.repeat(48);
  const now = Date.parse('2027-01-01T00:00:00.000Z');
  const evidence: GovernanceEvidenceRef = {
    runId: 'run-1',
    evidenceSha256: 'a'.repeat(64),
    verifiedAt: '2026-12-26T00:00:00.000Z',
  };
  const wrongRole = ledger.items.map((item) => signoffFor(ledger, item.id, key, {
    role: item.id === 'unknown-vulnerabilities' ? '普通用户' : item.requiredRole,
  }));
  const roleResult = evaluateGovernance({ ledger, signoffs: wrongRole, key, project: 'governance-test', nowMs: now });
  assert.equal(roleResult.complete, false);
  assert.equal(roleResult.invalid, 1);
  const roleEntry = roleResult.items.find((entry) => entry.item.id === 'unknown-vulnerabilities');
  assert.equal(roleEntry?.status, 'invalid');
  assert.match(roleEntry?.reason ?? '', /签署角色.*不一致/);

  const linked = ledger.items.map((item) => signoffFor(ledger, item.id, key, {
    ...(item.id === 'unknown-vulnerabilities' ? { evidence } : {}),
  }));
  assert.equal(verifySignoffSignature(linked[0]!, key), true);
  assert.equal(verifySignoffSignature({ ...linked[0]!, evidence: { ...evidence, evidenceSha256: 'b'.repeat(64) } }, key), false);

  const unverified = evaluateGovernance({ ledger, signoffs: linked, key, project: 'governance-test', nowMs: now });
  assert.equal(unverified.complete, false);
  assert.equal(unverified.evidenceLinked, 1);
  assert.equal(unverified.evidenceVerified, 0);
  const unverifiedEntry = unverified.items.find((entry) => entry.item.id === 'unknown-vulnerabilities');
  assert.equal(unverifiedEntry?.status, 'invalid');
  assert.equal(unverifiedEntry?.evidence?.status, 'invalid');
  assert.match(unverifiedEntry?.reason ?? '', /未经验证/);

  const verified = evaluateGovernance({
    ledger,
    signoffs: linked,
    key,
    project: 'governance-test',
    nowMs: now,
    evidenceStatus: { 'unknown-vulnerabilities': { status: 'verified', reason: '关联证据链已复核' } },
  });
  assert.equal(verified.complete, true);
  assert.equal(verified.evidenceLinked, 1);
  assert.equal(verified.evidenceVerified, 1);
  assert.equal(verified.items.find((entry) => entry.item.id === 'unknown-vulnerabilities')?.evidence?.status, 'verified');

  const tampered = evaluateGovernance({
    ledger,
    signoffs: linked,
    key,
    project: 'governance-test',
    nowMs: now,
    evidenceStatus: { 'unknown-vulnerabilities': { status: 'tampered', reason: 'evidence.json 哈希不一致' } },
  });
  assert.equal(tampered.complete, false);
  assert.equal(tampered.items.find((entry) => entry.item.id === 'unknown-vulnerabilities')?.evidence?.status, 'tampered');
});

test('读取签署记录时坏行计数且非法证据绑定不让伪造条目生效', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'eyguard-governance-read-'));
  try {
    const ledger = officialLedger();
    const key = 's'.repeat(48);
    const valid = signoffFor(ledger, 'absolute-proof', key, {
      evidence: { runId: 'run-9', evidenceSha256: 'c'.repeat(64), verifiedAt: '2026-12-26T00:00:00.000Z' },
    });
    const badEvidence = { ...valid, evidence: { runId: 'run-9', evidenceSha256: 'not-a-hash', verifiedAt: 'x' } };
    const file = path.join(dir, 'signoffs.jsonl');
    await writeFile(file, [
      JSON.stringify(valid),
      JSON.stringify(badEvidence),
      '{not json',
      '',
    ].join('\n'), 'utf8');
    const loaded = await readGovernanceSignoffs(file);
    assert.equal(loaded.signoffs.length, 1);
    assert.equal(loaded.malformed, 2);
    assert.deepEqual(loaded.signoffs[0]?.evidence, valid.evidence);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('控制台报告展示证据链、损坏/孤儿记录与占位签名边界', () => {
  const ledger = officialLedger();
  const key = 't'.repeat(48);
  const now = Date.parse('2026-12-26T00:00:00.000Z');
  const evidence: GovernanceEvidenceRef = {
    runId: 'run-1',
    evidenceSha256: 'a'.repeat(64),
    verifiedAt: '2026-12-26T00:00:00.000Z',
  };
  const signoffs = ledger.items.map((item, index) => signoffFor(ledger, item.id, key, {
    ...(index === 0 ? { evidence } : {}),
    ...(index === 1 ? { expiresAt: '2026-01-01T00:00:00.000Z' } : {}),
    ...(index === 2 ? { role: '错误角色' } : {}),
  }));
  const evaluated = evaluateGovernance({
    ledger,
    signoffs,
    key,
    project: 'governance-test',
    nowMs: now,
    evidenceStatus: { 'unknown-vulnerabilities': { status: 'verified', reason: '关联证据链已复核' } },
  });
  const status: GovernanceStatus = {
    schema: GOVERNANCE_SCHEMA,
    project: 'governance-test',
    ledgerPath: 'docs/irreducible-items.json',
    signoffsPath: '.eyguard/governance/signoffs.jsonl',
    keyPath: '.eyguard/governance/key',
    hasKey: false,
    boundary: GOVERNANCE_BOUNDARY,
    ...evaluated,
    orphaned: ['ghost-item'],
    malformedSignoffs: 1,
  };
  const text = renderGovernanceStatus(status);
  assert.match(text, /证据链绑定：1 项签署关联运行证据 · 复核通过 1/);
  assert.match(text, /损坏的签署记录：1 行/);
  assert.match(text, /台账中不存在的签署条目：ghost-item/);
  assert.match(text, /\[已到期\][^\n]*\n[^\n]*签署已于/);
  assert.match(text, /\[签名无效\][^\n]*\n[^\n]*签署角色「错误角色」与台账责任角色/);
  assert.match(text, /证据链：运行 run-1 · SHA-256 aaaaaaaaaaaa… · verified/);
  assert.match(text, /--by <真实责任人> --role .* --expires <日期> \[--run <run_id\|latest>\]/);
  assert.match(text, /占位签名不构成目标项目的真实责任人签署/);
  assert.match(text, /未完成：存在未签署、已到期、已变更或签名无效的条目/);
});

function evidenceRunResult(project: string, runId: string): RunResult {
  return {
    schemaVersion: 'test',
    runId,
    project,
    type: 'api',
    adapter: { kind: 'api', maturity: 'stable' },
    createdAt: '2026-12-26T00:00:00.000Z',
    finishedAt: '2026-12-26T00:00:01.000Z',
    verdict: 'pass',
    verdictLabel: '通过',
    reasons: [],
    scenes: [{
      name: 'home',
      checks: [{
        id: 'check-home',
        source: 'check',
        type: 'deterministic',
        kind: 'expr',
        description: '首页检查',
        status: 'pass',
        detail: 'ok',
        expr: 'true',
        evaluated: true,
      }],
    }],
    summary: {},
    review: {},
    vision: {},
    coverage: {},
    risk: {},
    cost: {},
    environment: { node: VERSION, platform: process.platform, browser: 'none', viewport: [1280, 720] },
    artifacts: {},
  } as unknown as RunResult;
}

test('签署绑定证据链时拒绝无历史运行、其它项目、缺证据与复核失败', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'eyguard-governance-evidence-errors-'));
  try {
    const config = { project: 'governance-evidence-errors', configDir: dir, configPath: path.join(dir, 'eyeguard.yaml') } as unknown as Config;
    const ledgerPath = path.join(process.cwd(), 'docs', 'irreducible-items.json');
    const base = {
      signer: '验收夹具占位人（非真实签署）',
      role: '安全负责人',
      expiresAt: '2030-01-01',
      ledgerPath,
    };
    await assert.rejects(
      signGovernanceItem(config, 'unknown-vulnerabilities', { ...base, runId: 'latest' }),
      /没有可关联的历史运行/,
    );
    const runsDir = path.join(dir, '.eyeguard', 'runs');
    const otherId = 'other-project-run';
    const otherDir = path.join(runsDir, otherId);
    await mkdir(otherDir, { recursive: true });
    await writeFile(path.join(otherDir, 'result.json'), JSON.stringify(evidenceRunResult('another-project', otherId)), 'utf8');
    await assert.rejects(
      signGovernanceItem(config, 'unknown-vulnerabilities', { ...base, runId: otherId }),
      /关联运行属于其它项目/,
    );
    const goodId = 'good-run';
    const goodDir = path.join(runsDir, goodId);
    await mkdir(goodDir, { recursive: true });
    const good = evidenceRunResult(config.project, goodId);
    await writeFile(path.join(goodDir, 'result.json'), JSON.stringify(good), 'utf8');
    await writeFile(path.join(goodDir, 'report.md'), '# report\n', 'utf8');
    await writeEvidenceBundle({ runDir: goodDir, result: good, config });
    await rm(path.join(goodDir, 'evidence.json'));
    await assert.rejects(
      signGovernanceItem(config, 'unknown-vulnerabilities', { ...base, runId: goodId }),
      /缺少 evidence\.json/,
    );
    await writeFile(path.join(goodDir, 'report.md'), '# tampered\n', 'utf8');
    await writeEvidenceBundle({ runDir: goodDir, result: good, config });
    await writeFile(path.join(goodDir, 'report.md'), '# tampered after bundle\n', 'utf8');
    await assert.rejects(
      signGovernanceItem(config, 'unknown-vulnerabilities', { ...base, runId: goodId }),
      /关联运行证据链复核未通过/,
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('签署可绑定运行证据链，证据缺失或篡改使签署失效', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'eyguard-governance-evidence-'));
  try {
    const project = 'governance-evidence-unit';
    const config = { project, configDir: dir, configPath: path.join(dir, 'eyeguard.yaml') } as unknown as Config;
    const runDir = path.join(dir, '.eyeguard', 'runs', 'run-evidence');
    await mkdir(runDir, { recursive: true });
    const result = evidenceRunResult(project, 'run-evidence');
    const reportPath = path.join(runDir, 'report.md');
    await writeFile(path.join(runDir, 'result.json'), JSON.stringify(result), 'utf8');
    await writeFile(reportPath, '# report\n', 'utf8');
    await writeEvidenceBundle({ runDir, result, config });
    const ledgerPath = path.join(process.cwd(), 'docs', 'irreducible-items.json');

    await assert.rejects(
      signGovernanceItem(config, 'unknown-vulnerabilities', {
        signer: '李四', role: '普通用户', expiresAt: '2030-01-01', ledgerPath,
      }),
      /只能由台账责任角色签署/,
    );
    await assert.rejects(
      signGovernanceItem(config, 'unknown-vulnerabilities', {
        signer: '李四', role: '安全负责人', expiresAt: '2030-01-01', runId: 'missing-run', ledgerPath,
      }),
      /找不到运行结果/,
    );
    const signed = await signGovernanceItem(config, 'unknown-vulnerabilities', {
      signer: '李四', role: '安全负责人', expiresAt: '2030-01-01', runId: 'latest', ledgerPath,
    });
    assert.equal(signed.signoff.evidence?.runId, 'run-evidence');
    assert.match(signed.signoff.evidence?.evidenceSha256 ?? '', /^[a-f0-9]{64}$/);
    const validStatus = await governanceStatus(config, { ledgerPath });
    assert.equal(validStatus.evidenceLinked, 1);
    assert.equal(validStatus.evidenceVerified, 1);
    assert.equal(validStatus.items[0]?.status, 'valid');
    assert.equal(validStatus.items[0]?.evidence?.status, 'verified');
    assert.equal(validStatus.complete, false);
    const signoffsFile = governanceSignoffsPath(config);
    assert.ok((await readFile(signoffsFile, 'utf8')).includes('"evidence"'));

    const evidencePath = path.join(runDir, 'evidence.json');
    const originalEvidence = await readFile(evidencePath, 'utf8');
    await writeFile(reportPath, '# tampered\n', 'utf8');
    const tamperedFile = await governanceStatus(config, { ledgerPath });
    assert.equal(tamperedFile.items[0]?.status, 'invalid');
    assert.equal(tamperedFile.items[0]?.evidence?.status, 'invalid');
    assert.match(tamperedFile.items[0]?.reason ?? '', /关联证据包复核未通过/);
    assert.equal(tamperedFile.evidenceVerified, 0);

    await writeFile(reportPath, '# report\n', 'utf8');
    await writeFile(evidencePath, `${originalEvidence}\n`, 'utf8');
    const tamperedBundle = await governanceStatus(config, { ledgerPath });
    assert.equal(tamperedBundle.items[0]?.evidence?.status, 'tampered');
    assert.match(tamperedBundle.items[0]?.reason ?? '', /哈希与签署记录绑定不一致/);

    await rm(evidencePath);
    const missing = await governanceStatus(config, { ledgerPath });
    assert.equal(missing.items[0]?.evidence?.status, 'missing');
    assert.match(missing.items[0]?.reason ?? '', /缺少 evidence.json/);
    assert.equal(missing.complete, false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
