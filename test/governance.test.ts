import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import {
  GOVERNANCE_SCHEMA,
  GOVERNANCE_SIGNOFF_SCHEMA,
  REQUIRED_IRREDUCIBLE_IDS,
  computeSignoffSignature,
  evaluateGovernance,
  irreducibleItemHash,
  normalizeGovernanceExpiry,
  validateGovernanceLedger,
  verifySignoffSignature,
  type GovernanceLedger,
  type GovernanceSignoff,
} from '../src/governance/ledger.js';

function officialLedger(): GovernanceLedger {
  const raw = JSON.parse(readFileSync(path.join(process.cwd(), 'docs', 'irreducible-items.json'), 'utf8'));
  return validateGovernanceLedger(raw);
}

function signoffFor(
  ledger: GovernanceLedger,
  itemId: string,
  key: string,
  options: { expiresAt?: string; itemHash?: string } = {},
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
    role: item.requiredRole,
    signedAt: '2026-12-07T00:00:00.000Z',
    expiresAt: options.expiresAt ?? '2027-12-31T23:59:59.999Z',
    keySource: 'env',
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