import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import type { Config } from '../src/types.js';
import { inspectReviewExceptions } from '../src/review-exceptions/review-inspection.js';
import { inspectSecurityExceptions } from '../src/security/model.js';
import { signGovernanceItem } from '../src/governance/ledger.js';
import {
  GOVERNANCE_REVIEW_BOUNDARY,
  GOVERNANCE_REVIEW_SCHEMA,
  governanceReview,
  renderGovernanceReview,
} from '../src/governance/review.js';

const DAY = 24 * 60 * 60 * 1000;

function reviewConfig(dir: string, project = 'governance-review-unit'): Config {
  return {
    project,
    configDir: dir,
    configPath: path.join(dir, 'eyeguard.yaml'),
    profile: 'standard',
    reviewExceptions: {
      enabled: true,
      autoClose: true,
      path: '.eyguard/review-exceptions.json',
      keyEnv: 'EYEGUARD_TEST_REVIEW_KEY',
    },
    security: { exceptionsPath: 'security-exceptions.json', mode: 'standard' },
  } as unknown as Config;
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((item) => canonical(item));
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined)
      .sort(([left], [right]) => left.localeCompare(right));
    return Object.fromEntries(entries.map(([key, item]) => [key, canonical(item)]));
  }
  return value;
}

function reviewSignature(entry: Record<string, unknown>, key: string): string {
  const payload = JSON.stringify(canonical({
    version: 1,
    id: entry.id,
    unit: entry.unit,
    code: entry.code,
    match: entry.match ?? null,
    reason: entry.reason,
    approvedBy: entry.approvedBy,
    approvedAt: entry.approvedAt,
    expiresAt: entry.expiresAt,
    note: entry.note ?? null,
  }));
  return createHmac('sha256', key).update(payload, 'utf8').digest('hex');
}

function securitySignature(item: Record<string, unknown>, key: string): string {
  const payload = JSON.stringify({
    version: 1,
    fingerprint: item.fingerprint,
    reason: item.reason,
    approvedBy: item.approvedBy,
    approvedAt: item.approvedAt,
    approvalReference: item.approvalReference,
    expiresAt: item.expiresAt,
    allowCritical: item.allowCritical === true,
  });
  return createHmac('sha256', key).update(payload, 'utf8').digest('hex');
}

test('复核例外巡检：有效/待复核/过期/篡改/非法条目与坏文件均可见', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'eyguard-review-inspect-'));
  const config = reviewConfig(dir);
  const key = 'e'.repeat(48);
  const previous = process.env.EYEGUARD_TEST_REVIEW_KEY;
  process.env.EYEGUARD_TEST_REVIEW_KEY = key;
  try {
    const missing = await inspectReviewExceptions(config, { now: 1_000_000, windowMs: 30 * DAY });
    assert.equal(missing.present, false);
    assert.equal(missing.entries.length, 0);

    const file = path.join(dir, '.eyguard', 'review-exceptions.json');
    await mkdir(path.dirname(file), { recursive: true });
    const now = Date.parse('2026-12-26T00:00:00.000Z');
    const base = {
      unit: 'home',
      code: 'check-unknown',
      reason: '定期复核测试',
      approvedBy: '张三',
      approvedAt: new Date(now - 2 * DAY).toISOString(),
    };
    const make = (id: string, expiresAt: string, overrides: Record<string, unknown> = {}) => {
      const entry: Record<string, unknown> = { id, ...base, expiresAt, ...overrides };
      if (typeof overrides.signature !== 'string') entry.signature = reviewSignature(entry, key);
      return entry;
    };
    const active = make('active-1', new Date(now + 90 * DAY).toISOString());
    const expiring = make('expiring-1', new Date(now + 5 * DAY).toISOString());
    const expired = make('expired-1', new Date(now - DAY).toISOString(), {
      approvedAt: new Date(now - 60 * DAY).toISOString(),
    });
    const tampered = make('tampered-1', new Date(now + 90 * DAY).toISOString());
    tampered.approvedBy = '李四';
    const forbidden = make('forbidden-1', new Date(now + 90 * DAY).toISOString(), { unit: '规格审批' });
    await writeFile(file, `${JSON.stringify({
      schema: 'eyeguard.review-exceptions/1',
      project: config.project,
      exceptions: [
        active,
        expiring,
        expired,
        tampered,
        forbidden,
        { id: 'missing-field', unit: 'home' },
        'not-an-object',
      ],
    }, null, 2)}\n`, 'utf8');

    const report = await inspectReviewExceptions(config, { now, windowMs: 30 * DAY });
    assert.equal(report.present, true);
    assert.equal(report.active, 1);
    assert.equal(report.expiring, 1);
    assert.equal(report.expired, 1);
    assert.equal(report.invalid, 4);
    const states = new Map(report.entries.map((entry) => [entry.id, entry.state]));
    assert.equal(states.get('active-1'), 'active');
    assert.equal(states.get('expiring-1'), 'expiring');
    assert.equal(states.get('expired-1'), 'expired');
    assert.equal(states.get('tampered-1'), 'invalid');
    assert.equal(states.get('forbidden-1'), 'invalid');
    assert.match(report.entries.find((entry) => entry.id === 'tampered-1')?.reason ?? '', /签名校验失败/);

    await writeFile(file, '{broken', 'utf8');
    const broken = await inspectReviewExceptions(config, { now });
    assert.equal(broken.present, true);
    assert.match(broken.fileError ?? '', /不是合法 JSON/);

    await writeFile(file, JSON.stringify({ schema: 'wrong', project: config.project, exceptions: [] }), 'utf8');
    const wrongSchema = await inspectReviewExceptions(config, { now });
    assert.match(wrongSchema.fileError ?? '', /schema 或项目不匹配/);
  } finally {
    if (previous === undefined) delete process.env.EYEGUARD_TEST_REVIEW_KEY;
    else process.env.EYEGUARD_TEST_REVIEW_KEY = previous;
    await rm(dir, { recursive: true, force: true });
  }
});

test('复核例外巡检：运行级类别、空 match、非法时间与缺密钥均显式无效且坏路径可见', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'eyguard-review-inspect-invalid-'));
  const config = reviewConfig(dir, 'governance-review-invalid');
  const previous = process.env.EYEGUARD_TEST_REVIEW_KEY;
  delete process.env.EYEGUARD_TEST_REVIEW_KEY;
  try {
    const file = path.join(dir, '.eyguard', 'review-exceptions.json');
    await mkdir(path.dirname(file), { recursive: true });
    const now = Date.parse('2026-12-26T00:00:00.000Z');
    const base = {
      unit: 'home',
      code: 'check-unknown',
      reason: '复核测试',
      approvedBy: '张三',
      approvedAt: new Date(now - 2 * DAY).toISOString(),
      expiresAt: new Date(now + 90 * DAY).toISOString(),
    };
    const make = (id: string, overrides: Record<string, unknown> = {}) => {
      const entry: Record<string, unknown> = { id, ...base, ...overrides };
      entry.signature = 'a'.repeat(64);
      return entry;
    };
    await writeFile(file, JSON.stringify({
      schema: 'eyeguard.review-exceptions/1',
      project: config.project,
      exceptions: [
        make('consensus', { code: 'consensus-conflict' }),
        make('spec', { code: 'spec-changed' }),
        make('empty-match', { match: '' }),
        make('future', { approvedAt: new Date(now + DAY).toISOString() }),
        make('reversed', { expiresAt: new Date(now - 30 * DAY).toISOString() }),
        make('bad-time', { expiresAt: 'not-a-date' }),
        make('no-key'),
      ],
    }), 'utf8');
    const report = await inspectReviewExceptions(config, { now, windowMs: 30 * DAY });
    assert.equal(report.invalid, 7);
    const byId = new Map(report.entries.map((entry) => [entry.id, entry.reason]));
    assert.match(byId.get('consensus') ?? '', /运行级门禁类别.*不可设置例外/);
    assert.match(byId.get('spec') ?? '', /运行级门禁类别.*不可设置例外/);
    assert.match(byId.get('empty-match') ?? '', /match 必须是非空字符串/);
    assert.match(byId.get('future') ?? '', /approvedAt 不能是未来时间/);
    assert.match(byId.get('reversed') ?? '', /expiresAt 必须晚于 approvedAt/);
    assert.match(byId.get('bad-time') ?? '', /审批\/过期时间不合法/);
    assert.match(byId.get('no-key') ?? '', /缺少例外签名密钥/);

    await rm(file, { force: true });
    await mkdir(file);
    const unreadable = await inspectReviewExceptions(config, { now });
    assert.equal(unreadable.present, true);
    assert.match(unreadable.fileError ?? '', /无法读取例外文件/);
  } finally {
    if (previous === undefined) delete process.env.EYEGUARD_TEST_REVIEW_KEY;
    else process.env.EYEGUARD_TEST_REVIEW_KEY = previous;
    await rm(dir, { recursive: true, force: true });
  }
});

test('安全例外巡检：缺失/越界/非法/过期/待复核/篡改均可见', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'eyguard-security-inspect-'));
  const key = 'k'.repeat(48);
  const previous = process.env.EYEGUARD_SECURITY_EXCEPTION_KEY;
  process.env.EYEGUARD_SECURITY_EXCEPTION_KEY = key;
  try {
    const config = reviewConfig(dir);
    const missing = await inspectSecurityExceptions(config, dir, { now: 1_000_000, windowMs: 30 * DAY });
    assert.equal(missing.present, false);

    const outside = { ...config, security: { ...config.security, exceptionsPath: '../outside.json' } } as Config;
    const escaped = await inspectSecurityExceptions(outside, dir, { now: 1_000_000 });
    assert.match(escaped.fileError ?? '', /越出项目配置目录/);

    const file = path.join(dir, 'security-exceptions.json');
    const now = Date.parse('2026-12-26T00:00:00.000Z');
    const make = (fingerprintChar: string, expiresOffsetDays: number, overrides: Record<string, unknown> = {}) => {
      const item: Record<string, unknown> = {
        fingerprint: fingerprintChar.repeat(64),
        reason: '安全例外复核测试',
        approvedBy: '安全负责人',
        approvedAt: new Date(now - 2 * DAY).toISOString(),
        approvalReference: 'SEC-1',
        expiresAt: new Date(now + expiresOffsetDays * DAY).toISOString(),
        ...overrides,
      };
      if (typeof overrides.signature !== 'string') item.signature = securitySignature(item, key);
      return item;
    };
    const active = make('a', 90);
    const expiring = make('b', 5);
    const expired = make('c', -1, { approvedAt: new Date(now - 60 * DAY).toISOString() });
    const critical = make('d', 90, { allowCritical: true });
    const duplicate = make('a', 90);
    const tampered = make('e', 90);
    tampered.reason = '被篡改';
    await writeFile(file, JSON.stringify({ exceptions: [active, expiring, expired, critical, duplicate, tampered] }), 'utf8');
    const report = await inspectSecurityExceptions(config, dir, { now, windowMs: 30 * DAY });
    assert.equal(report.present, true);
    assert.equal(report.active, 2);
    assert.equal(report.expiring, 1);
    assert.equal(report.expired, 1);
    assert.equal(report.invalid, 2);
    assert.ok(report.entries.some((entry) => entry.state === 'invalid' && /指纹重复/.test(entry.reason)));
    assert.ok(report.entries.some((entry) => entry.state === 'invalid' && /校验失败/.test(entry.reason)));

    await writeFile(file, JSON.stringify({ exceptions: 'not-array' }), 'utf8');
    const malformed = await inspectSecurityExceptions(config, dir, { now });
    assert.match(malformed.fileError ?? '', /缺少 exceptions 数组/);

    await writeFile(file, '{broken', 'utf8');
    const broken = await inspectSecurityExceptions(config, dir, { now });
    assert.match(broken.fileError ?? '', /安全例外文件无效/);

    await writeFile(file, JSON.stringify({ exceptions: [active, { fingerprint: 'zz' }] }), 'utf8');
    const mixed = await inspectSecurityExceptions(config, dir, { now, windowMs: 30 * DAY });
    assert.equal(mixed.active, 1);
    assert.equal(mixed.invalid, 1);
    assert.match(mixed.entries.find((entry) => entry.state === 'invalid')?.reason ?? '', /fingerprint 必须是 64 位十六进制/);

    await rm(file, { force: true });
    await mkdir(file);
    const notFile = await inspectSecurityExceptions(config, dir, { now });
    assert.match(notFile.fileError ?? '', /不是普通文件/);
    await rm(file, { recursive: true, force: true });
    await writeFile(file, 'x'.repeat(1024 * 1024 + 16), 'utf8');
    const tooLarge = await inspectSecurityExceptions(config, dir, { now });
    assert.match(tooLarge.fileError ?? '', /超过 1MB 上限/);
  } finally {
    if (previous === undefined) delete process.env.EYEGUARD_SECURITY_EXCEPTION_KEY;
    else process.env.EYEGUARD_SECURITY_EXCEPTION_KEY = previous;
    await rm(dir, { recursive: true, force: true });
  }
});

test('签署与例外治理复核：未签署/窗口内到期/例外问题进入 needsAction，全部有效时通过', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'eyguard-governance-review-'));
  const ledgerPath = path.join(process.cwd(), 'docs', 'irreducible-items.json');
  const items = [
    { id: 'unknown-vulnerabilities', role: '安全负责人' },
    { id: 'subjective-aesthetics', role: '产品/品牌负责人' },
    { id: 'unformalized-business-semantics', role: '业务负责人' },
    { id: 'absolute-proof', role: '质量负责人' },
    { id: 'production-capacity', role: '运维/容量负责人' },
  ];
  try {
    const config = reviewConfig(dir);
    const now = Date.now();
    const unsigned = await governanceReview(config, { ledgerPath, nowMs: now, windowDays: 30 });
    assert.equal(unsigned.schema, GOVERNANCE_REVIEW_SCHEMA);
    assert.equal(unsigned.boundary, GOVERNANCE_REVIEW_BOUNDARY);
    assert.equal(unsigned.exitCode, 1);
    assert.equal(unsigned.signoffs.unsigned, 5);
    assert.equal(unsigned.needsAction.length, 5);
    const unsignedText = renderGovernanceReview(unsigned);
    assert.match(unsignedText, /需要处理 5 项/);
    assert.ok(unsignedText.includes('占位签名不构成目标项目的真实责任人签署'));

    const signoffsPath = path.join(dir, '.eyguard', 'governance');
    await mkdir(signoffsPath, { recursive: true });
    for (const [index, item] of items.entries()) {
      await signGovernanceItem(config, item.id, {
        signer: '验收夹具占位人',
        role: item.role,
        expiresAt: new Date(now + (index === 0 ? 10 : 90) * DAY).toISOString(),
        ledgerPath,
      });
    }
    const expiringReview = await governanceReview(config, { ledgerPath, nowMs: now, windowDays: 30 });
    assert.equal(expiringReview.signoffs.valid, 5);
    assert.equal(expiringReview.signoffs.expiringSoon, 1);
    assert.equal(expiringReview.exitCode, 1);
    assert.ok(expiringReview.needsAction.some((line) => line.includes('unknown-vulnerabilities') && line.includes('定期复核')));

    const reviewFile = path.join(dir, '.eyguard', 'review-exceptions.json');
    await mkdir(path.dirname(reviewFile), { recursive: true });
    const reviewKey = 'r'.repeat(48);
    process.env.EYEGUARD_TEST_REVIEW_KEY = reviewKey;
    const reviewEntry: Record<string, unknown> = {
      id: 'expired-exc',
      unit: 'home',
      code: 'check-unknown',
      reason: '过期例外',
      approvedBy: '张三',
      approvedAt: new Date(now - 60 * DAY).toISOString(),
      expiresAt: new Date(now - DAY).toISOString(),
    };
    reviewEntry.signature = reviewSignature(reviewEntry, reviewKey);
    await writeFile(reviewFile, JSON.stringify({
      schema: 'eyeguard.review-exceptions/1',
      project: config.project,
      exceptions: [reviewEntry],
    }), 'utf8');
    const securityFile = path.join(dir, 'security-exceptions.json');
    const securityKey = 's'.repeat(48);
    process.env.EYEGUARD_SECURITY_EXCEPTION_KEY = securityKey;
    const securityEntry: Record<string, unknown> = {
      fingerprint: 'f'.repeat(64),
      reason: '过期安全例外',
      approvedBy: '安全负责人',
      approvedAt: new Date(now - 60 * DAY).toISOString(),
      approvalReference: 'SEC-2',
      expiresAt: new Date(now - DAY).toISOString(),
    };
    securityEntry.signature = securitySignature(securityEntry, securityKey);
    await writeFile(securityFile, JSON.stringify([securityEntry]), 'utf8');
    const withExceptions = await governanceReview(config, { ledgerPath, nowMs: now, windowDays: 30 });
    assert.equal(withExceptions.exitCode, 1);
    assert.ok(withExceptions.needsAction.some((line) => line.includes('复核例外 expired-exc')));
    assert.ok(withExceptions.needsAction.some((line) => line.includes('安全例外')));
    const text = renderGovernanceReview(withExceptions);
    assert.ok(text.includes('复核例外：有效 0 · 待复核 0 · 过期 1 · 无效 0'));
    assert.ok(text.includes('安全例外：有效 0 · 待复核 0 · 过期 1 · 无效 0'));
    assert.ok(text.includes('[expired]'));

    const badWindow = governanceReview(config, { ledgerPath, nowMs: now, windowDays: 0 });
    await assert.rejects(badWindow, /必须是正数/);
  } finally {
    delete process.env.EYEGUARD_TEST_REVIEW_KEY;
    delete process.env.EYEGUARD_SECURITY_EXCEPTION_KEY;
    await rm(dir, { recursive: true, force: true });
  }
});

function runCliAsync(args: string[], cwd: string): Promise<{ status: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile(process.execPath, [cli, ...args], { cwd, encoding: 'utf8', timeout: 60000, windowsHide: true }, (error, stdout, stderr) => {
      const status = typeof (error as NodeJS.ErrnoException | null)?.code === 'number'
        ? (error as unknown as { code: number }).code
        : 0;
      resolve({ status, stdout: stdout ?? '', stderr: stderr ?? '' });
    });
  });
}

const root = fileURLToPath(new URL('../../../', import.meta.url));
const cli = path.join(root, '.tmp/test-build/src/cli/index.js');

test('governance-review CLI：JSON/文本/落盘与非法窗口失败闭合', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'eyguard-governance-review-cli-'));
  try {
    const configPath = path.join(dir, 'eyeguard.yaml');
    await writeFile(configPath, `project: governance-review-cli
type: web
base_url: http://127.0.0.1:9/
scenes:
  - name: home
    path: /
`, 'utf8');
    const ledgerPath = path.join(root, 'docs', 'irreducible-items.json');
    const outPath = path.join(dir, 'review.json');
    const json = await runCliAsync([
      'governance-review', '--config', configPath, '--ledger', ledgerPath,
      '--window-days', '30', '--out', outPath, '--json',
    ], root);
    assert.equal(json.status, 1, json.stderr);
    const parsed = JSON.parse(json.stdout) as { schema: string; exitCode: number; needsAction: string[] };
    assert.equal(parsed.schema, GOVERNANCE_REVIEW_SCHEMA);
    assert.equal(parsed.exitCode, 1);
    assert.equal(parsed.needsAction.length, 5);
    assert.deepEqual(JSON.parse(await readFile(outPath, 'utf8')), parsed);

    const text = await runCliAsync([
      'governance-review', '--config', configPath, '--ledger', ledgerPath, '--window-days', '30',
    ], root);
    assert.equal(text.status, 1, text.stderr);
    assert.match(text.stdout, /签署与例外治理复核/);
    assert.match(text.stdout, /需要处理 5 项/);

    const bad = await runCliAsync([
      'governance-review', '--config', configPath, '--ledger', ledgerPath, '--window-days', '0',
    ], root);
    assert.equal(bad.status, 2);
    assert.match(bad.stderr, /配置错误.*正数/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
