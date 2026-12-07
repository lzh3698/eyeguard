import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import {
  finding,
  inventoryProject,
  isSourceFile,
  linesMatching,
  scannerResult,
  severityFromText,
} from '../src/security/common.js';
import {
  applySecurityExceptions,
  createSecurityFinding,
  evaluateSecurityGate,
  fingerprintSecurityFinding,
  loadSecurityExceptions,
  mergeSecurityVerdict,
  securitySeverityRank,
  summarizeSecurityFindings,
} from '../src/security/model.js';
import {
  fingerprintRedactedValue,
  redactHeaders,
  redactObject,
  redactText,
  safeHostEnvironment,
} from '../src/security/redact.js';
import { securityFindingsToSarif } from '../src/security/sarif.js';
import { versionLessThan } from '../src/security/supply-chain.js';
import { parseCvssScore } from '../src/security/external.js';
import type { Config, SecurityException, SecurityFinding, SecurityScannerResult } from '../src/types.js';

function tempDir(prefix: string): Promise<string> {
  return mkdtemp(path.join(os.tmpdir(), prefix));
}

function findingInput(overrides: Record<string, unknown> = {}) {
  return {
    scanner: 'sast',
    ruleId: 'rule-1',
    title: '硬编码密钥',
    description: '发现疑似密钥',
    severity: 'high' as const,
    confidence: 0.9,
    ...overrides,
  };
}

function scanner(
  id: string,
  status: SecurityScannerResult['status'],
  required = false,
): SecurityScannerResult {
  return {
    id,
    status,
    required,
    findingCount: 0,
    durationMs: 1,
  };
}

function exceptionFixture(overrides: Partial<SecurityException> = {}): SecurityException {
  const base: SecurityException = {
    fingerprint: 'a'.repeat(64),
    reason: '已确认误报',
    approvedBy: 'qa',
    approvedAt: new Date(Date.now() - 60_000).toISOString(),
    expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
    approvalReference: 'CHG-1',
  };
  return { ...base, ...overrides };
}

test('common：finding 会脱敏并收敛置信度', () => {
  const result = finding(findingInput({
    title: 'token sk-abcdefghijklmnopqrstuvwx',
    description: 'password=hunter2',
    confidence: 2,
    evidence: 'Bearer abcdefghijklmnopqrstuvwxyz',
  }));
  assert.equal(result.confidence, 1);
  assert.ok(!result.title.includes('sk-abcdefghijklmnopqrstuvwx'));
  assert.ok(result.description.includes('<已脱敏>'));
  assert.match(result.id, /^sec-[a-f0-9]{16}$/);
  assert.equal(result.status, 'open');
});

test('common：scannerResult 状态优先级与原因', () => {
  assert.equal(scannerResult('s', true, Date.now(), [], { reason: 'ok' }).status, 'pass');
  assert.equal(scannerResult('s', true, Date.now(), [finding(findingInput())]).status, 'findings');
  assert.equal(scannerResult('s', true, Date.now(), [], { skipped: 'disabled' }).status, 'skipped');
  assert.equal(scannerResult('s', true, Date.now(), [], { error: 'boom' }).status, 'error');
  const result = scannerResult('s', true, Date.now(), [], {
    error: 'boom password=secret',
    toolVersion: '1.2.3',
  });
  assert.match(result.reason ?? '', /<已脱敏>/);
  assert.equal(result.toolVersion, '1.2.3');
});

test('common：文件类型识别、行匹配与严重度映射', () => {
  assert.equal(isSourceFile('src/app.ts'), true);
  assert.equal(isSourceFile('Dockerfile'), true);
  assert.equal(isSourceFile('.env.production'), true);
  assert.equal(isSourceFile('requirements-dev.txt'), true);
  assert.equal(isSourceFile('image.png'), false);
  assert.deepEqual(linesMatching('a\nb\na', /a/g), [
    { line: 1, text: 'a' },
    { line: 3, text: 'a' },
  ]);
  assert.equal(severityFromText('CRITICAL'), 'critical');
  assert.equal(severityFromText('error'), 'high');
  assert.equal(severityFromText('warning'), 'medium');
  assert.equal(severityFromText('note'), 'low');
  assert.equal(severityFromText('none'), 'info');
  assert.equal(severityFromText(undefined), 'medium');
  assert.equal(severityFromText('mystery', 'low'), 'low');
});

test('common：inventoryProject 跳过目录并读取文本文件', async () => {
  const root = await tempDir('eyeguard-inventory-');
  try {
    await mkdir(path.join(root, 'src'), { recursive: true });
    await mkdir(path.join(root, 'node_modules'), { recursive: true });
    await writeFile(path.join(root, 'src', 'app.ts'), 'const a = 1;\n', 'utf8');
    await writeFile(path.join(root, 'README.md'), '# demo\n', 'utf8');
    await writeFile(path.join(root, 'image.png'), 'not text', 'utf8');
    await writeFile(path.join(root, 'node_modules', 'ignored.js'), 'x', 'utf8');
    const inventory = await inventoryProject(root);
    const paths = inventory.files.map((file) => file.relativePath).sort();
    assert.deepEqual(paths, ['README.md', 'src/app.ts']);
    assert.deepEqual(inventory.errors, []);
    assert.equal(inventory.truncated, false);
    const missing = await inventoryProject(path.join(root, 'does-not-exist'));
    assert.equal(missing.files.length, 0);
    assert.equal(missing.errors.length, 1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('model：严重度排序、指纹稳定与查找字段区分', () => {
  assert.deepEqual(
    ['info', 'low', 'medium', 'high', 'critical'].map((item) => securitySeverityRank(item as never)),
    [0, 1, 2, 3, 4],
  );
  const base = { scanner: 'sast', ruleId: 'r1', file: 'a.ts', title: 't' };
  assert.equal(fingerprintSecurityFinding(base), fingerprintSecurityFinding({ ...base }));
  assert.notEqual(fingerprintSecurityFinding(base), fingerprintSecurityFinding({ ...base, file: 'b.ts' }));
  assert.notEqual(
    fingerprintSecurityFinding({ scanner: 'sast', ruleId: 'r1', package: 'p@1', file: 'a.ts', title: 't' }),
    fingerprintSecurityFinding({ scanner: 'sast', ruleId: 'r1', file: 'a.ts', title: 't' }),
  );
  const created = createSecurityFinding({
    scanner: 'dast',
    ruleId: 'r2',
    title: 't',
    description: 'd',
    severity: 'medium',
    confidence: 0.5,
    url: 'http://example.test/path',
    method: 'post',
  });
  assert.equal(created.status, 'open');
  assert.equal(created.id, `sec-${created.fingerprint.slice(0, 16)}`);
});

test('model：安全例外加载、路径越界与重复指纹', async () => {
  const root = await tempDir('eyeguard-exceptions-');
  try {
    const file = path.join(root, 'exceptions.json');
    const config = {
      profile: 'standard',
      security: { exceptionsPath: 'exceptions.json', mode: 'warn' },
    } as unknown as Config;
    assert.deepEqual(await loadSecurityExceptions(config, root), []);

    const unsigned = exceptionFixture({ fingerprint: 'b'.repeat(64) });
    await writeFile(file, JSON.stringify({ exceptions: [unsigned] }), 'utf8');
    assert.equal((await loadSecurityExceptions(config, root)).length, 1);

    await writeFile(file, JSON.stringify({ exceptions: [unsigned, unsigned] }), 'utf8');
    await assert.rejects(() => loadSecurityExceptions(config, root), /指纹重复/);

    await writeFile(file, '{bad json', 'utf8');
    await assert.rejects(() => loadSecurityExceptions(config, root), /安全例外文件无效/);

    const traversal = {
      profile: 'standard',
      security: { exceptionsPath: '../outside.json', mode: 'warn' },
    } as unknown as Config;
    await assert.rejects(() => loadSecurityExceptions(traversal, root), /越出项目配置目录/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('model：强制签名例外缺少密钥或签名错误时失败', async () => {
  const root = await tempDir('eyeguard-exceptions-sign-');
  const previous = process.env.EYEGUARD_SECURITY_EXCEPTION_KEY;
  try {
    const file = path.join(root, 'exceptions.json');
    const config = {
      profile: 'release',
      security: { exceptionsPath: 'exceptions.json', mode: 'enforce' },
    } as unknown as Config;
    const unsigned = exceptionFixture({ fingerprint: 'c'.repeat(64) });
    await writeFile(file, JSON.stringify({ exceptions: [unsigned] }), 'utf8');
    delete process.env.EYEGUARD_SECURITY_EXCEPTION_KEY;
    await assert.rejects(() => loadSecurityExceptions(config, root), /EYEGUARD_SECURITY_EXCEPTION_KEY/);

    const key = 'k'.repeat(32);
    process.env.EYEGUARD_SECURITY_EXCEPTION_KEY = key;
    await assert.rejects(() => loadSecurityExceptions(config, root), /signature 必须是/);

    const signable = exceptionFixture({ fingerprint: 'c'.repeat(64), signature: '0'.repeat(64) });
    await writeFile(file, JSON.stringify({ exceptions: [signable] }), 'utf8');
    await assert.rejects(() => loadSecurityExceptions(config, root), /signature 校验失败/);

    const payload = JSON.stringify({
      version: 1,
      fingerprint: signable.fingerprint,
      reason: signable.reason,
      approvedBy: signable.approvedBy,
      approvedAt: signable.approvedAt,
      approvalReference: signable.approvalReference,
      expiresAt: signable.expiresAt,
      allowCritical: false,
    });
    const signature = createHmac('sha256', key).update(payload, 'utf8').digest('hex');
    await writeFile(file, JSON.stringify({ exceptions: [{ ...signable, signature }] }), 'utf8');
    const loaded = await loadSecurityExceptions(config, root);
    assert.equal(loaded.length, 1);
    assert.equal(loaded[0]!.signature, signature);
  } finally {
    if (previous === undefined) delete process.env.EYEGUARD_SECURITY_EXCEPTION_KEY;
    else process.env.EYEGUARD_SECURITY_EXCEPTION_KEY = previous;
    await rm(root, { recursive: true, force: true });
  }
});

test('model：例外应用只关闭活跃且信息完整的条目', () => {
  const now = Date.now();
  const target = createSecurityFinding(findingInput({ severity: 'high' }) as never);
  const other = createSecurityFinding(findingInput({ ruleId: 'other' }) as never);
  const active = exceptionFixture({ fingerprint: target.fingerprint });
  assert.equal(
    applySecurityExceptions([target], [active], now)[0]!.status,
    'accepted',
  );
  assert.equal(
    applySecurityExceptions([target], [{ ...active, expiresAt: new Date(now - 1000).toISOString() }], now)[0]!.status,
    'open',
  );
  assert.equal(
    applySecurityExceptions([target], [{ ...active, approvalReference: '' }], now)[0]!.status,
    'open',
  );
  assert.equal(applySecurityExceptions([other], [active], now)[0]!.status, 'open');

  const critical = createSecurityFinding(findingInput({ severity: 'critical' }) as never);
  const criticalException = exceptionFixture({ fingerprint: critical.fingerprint, allowCritical: true });
  assert.equal(applySecurityExceptions([critical], [criticalException], now)[0]!.status, 'open');
  assert.equal(
    applySecurityExceptions(
      [critical],
      [{ ...criticalException, signature: 'f'.repeat(64) }],
      now,
    )[0]!.status,
    'accepted',
  );
});

test('model：汇总、门禁与合并结论', () => {
  const findings = [
    createSecurityFinding(findingInput({ severity: 'critical', status: 'open' }) as never),
    createSecurityFinding(findingInput({ ruleId: 'r2', severity: 'low', status: 'accepted' }) as never),
    createSecurityFinding(findingInput({ ruleId: 'r3', severity: 'medium', status: 'false_positive' }) as never),
  ];
  const summary = summarizeSecurityFindings(findings, [
    scanner('sast', 'pass', true),
    scanner('dast', 'error', true),
    scanner('container', 'skipped', false),
  ]);
  assert.equal(summary.critical, 1);
  assert.equal(summary.low, 1);
  assert.equal(summary.accepted, 1);
  assert.equal(summary.falsePositive, 1);
  assert.equal(summary.open, 1);
  assert.equal(summary.scannerErrors, 1);
  assert.equal(summary.requiredMissing, 1);

  const config = {
    mode: 'enforce',
    failClosed: true,
    blockSeverities: ['critical'],
    reviewSeverities: ['high'],
    requiredScanners: ['sast', 'external'],
  } as never;
  const blocked = evaluateSecurityGate(
    config,
    [scanner('sast', 'pass', true), scanner('dast', 'error', true)],
    [findings[0]!],
  );
  assert.equal(blocked.verdictImpact, 'blocked');
  assert.ok(blocked.reasons.some((reason) => reason.includes('阻断级别')));

  const missing = evaluateSecurityGate(
    { ...(config as object), blockSeverities: [] } as never,
    [scanner('sast', 'pass', true), scanner('dast', 'error', true)],
    [],
  );
  assert.equal(missing.verdictImpact, 'blocked');
  assert.ok(missing.reasons.some((reason) => reason.includes('安全扫描未完整完成')));

  const review = evaluateSecurityGate(
    { ...(config as object), mode: 'warn', blockSeverities: [] } as never,
    [scanner('sast', 'pass', true), scanner('external:trivy', 'pass')],
    [createSecurityFinding(findingInput({ severity: 'high' }) as never)],
  );
  assert.equal(review.verdictImpact, 'needs_review');
  assert.ok(review.reasons.some((reason) => reason.includes('需要复核')));

  const clean = evaluateSecurityGate(
    { ...(config as object), mode: 'warn', requiredScanners: [] } as never,
    [scanner('sast', 'pass', true)],
    [],
  );
  assert.equal(clean.verdictImpact, 'none');

  assert.equal(mergeSecurityVerdict('pass', 'blocked'), 'blocked');
  assert.equal(mergeSecurityVerdict('pass', 'needs_review'), 'needs_review');
  assert.equal(mergeSecurityVerdict('blocked', 'needs_review'), 'blocked');
  assert.equal(mergeSecurityVerdict('needs_review', 'none'), 'needs_review');
});

test('redact：常见密钥、请求头与 URL 脱敏', () => {
  const jwt = 'eyJabcdefgh.abcdefgh.abcdefgh';
  const text = [
    'api_key=plain-secret',
    'Authorization: Bearer abcdefghijklmnop',
    'https://user:pass@example.test/path?token=abc123',
    jwt,
    'AKIAABCDEFGHIJKLMNOP',
    'ghp_abcdefghijklmnopqrstuvwxyz',
    '-----BEGIN RSA PRIVATE KEY-----\nMIIE\n-----END RSA PRIVATE KEY-----',
  ].join('\n');
  const redacted = redactText(text);
  assert.ok(!redacted.includes('plain-secret'));
  assert.ok(!redacted.includes('abcdefghijklmnop'));
  assert.ok(!redacted.includes('user:pass'));
  assert.ok(!redacted.includes(jwt));
  assert.ok(!redacted.includes('AKIAABCDEFGHIJKLMNOP'));
  assert.ok(!redacted.includes('ghp_abcdefghijklmnopqrstuvwxyz'));
  assert.ok(redacted.includes('<已脱敏：私钥>'));
  assert.equal(redactText('"password":"secret"'), '"password":<已脱敏>');
});

test('redact：对象、路径指纹与宿主环境白名单', () => {
  const redacted = redactObject({
    token: 'abc',
    nested: { password: 'p', list: ['secret=1'] },
  }) as Record<string, unknown>;
  assert.equal(redacted.token, '<已脱敏>');
  const nested = redacted.nested as Record<string, unknown>;
  assert.equal(nested.password, '<已脱敏>');
  assert.ok(String((nested.list as string[])[0]).includes('<已脱敏>'));

  const fingerprint = fingerprintRedactedValue({
    token: 'abc',
    normal: 'value',
    bearer: 'Bearer abcdefghijklmnop',
    [`token_${'a'.repeat(50)}`]: 'x',
  });
  assert.match(fingerprint.hash, /^[a-f0-9]{64}$/);
  assert.ok(Object.keys(fingerprint.paths).includes('$["[REDACTED]"]'));
  assert.ok(Object.keys(fingerprint.paths).includes('$.bearer'));

  assert.deepEqual(redactHeaders({ authorization: 'Bearer abc', accept: 'application/json' }), {
    authorization: '<已脱敏>',
    accept: 'application/json',
  });
  const env = safeHostEnvironment({ PATH: 'evil', CUSTOM_FLAG: '1' });
  assert.equal(env.CUSTOM_FLAG, '1');
  assert.notEqual(env.PATH, 'evil');
  assert.equal(Object.keys(env).includes('custom_flag'), false);
});

test('sarif：规则去重、位置与默认修复建议', () => {
  const first = createSecurityFinding(findingInput({
    scanner: 'sast',
    ruleId: 'r1',
    file: 'src\\a.ts',
    line: 3,
    cwe: ['CWE-1'],
    cve: ['CVE-1'],
  }) as never);
  const second = createSecurityFinding(findingInput({ scanner: 'sast', ruleId: 'r1', file: 'src/b.ts' }) as never);
  const noFile = createSecurityFinding(findingInput({ scanner: 'sast', ruleId: 'r2' }) as never);
  const sarif = securityFindingsToSarif([first, second, noFile]);
  const run = (sarif.runs as Array<Record<string, unknown>>)[0]!;
  const driver = (run.tool as Record<string, unknown>).driver as Record<string, unknown>;
  assert.equal((driver.rules as unknown[]).length, 2);
  const results = run.results as Array<Record<string, unknown>>;
  assert.equal(results.length, 3);
  assert.deepEqual(
    (results[0]!.locations as Array<Record<string, unknown>>)[0]!.physicalLocation,
    {
      artifactLocation: { uri: 'src/a.ts' },
      region: { startLine: 3 },
    },
  );
  assert.equal(results[1]!.locations !== undefined, true);
  assert.equal(results[2]!.locations, undefined);
  const rules = driver.rules as Array<Record<string, unknown>>;
  assert.match(String((rules[1]!.help as Record<string, string>).text), /按安全基线修复/);
  assert.equal(results[0]!.level, 'error');
});

test('supply-chain：版本比较覆盖预发布与非法版本', () => {
  assert.equal(versionLessThan('1.2.3', '1.2.4'), true);
  assert.equal(versionLessThan('1.2.4', '1.2.3'), false);
  assert.equal(versionLessThan('1.2.3', '1.2.3'), false);
  assert.equal(versionLessThan('1.0.0-alpha', '1.0.0'), true);
  assert.equal(versionLessThan('1.0.0', '1.0.0-alpha'), false);
  assert.equal(versionLessThan('1.0.0-alpha', '1.0.0-beta'), true);
  assert.equal(versionLessThan('1.0.0-beta.2', '1.0.0-beta.10'), true);
  assert.equal(versionLessThan('1.0.0-1', '1.0.0-alpha'), true);
  assert.equal(versionLessThan('not-a-version', '1.0.0'), null);
});

test('external：CVSS 分数解析', () => {
  assert.equal(parseCvssScore(7.5), 7.5);
  assert.equal(parseCvssScore('7.5'), 7.5);
  assert.equal(parseCvssScore(' 9 '), 9);
  assert.equal(parseCvssScore(11), undefined);
  assert.equal(parseCvssScore('nope'), undefined);
  assert.equal(parseCvssScore(undefined), undefined);
  const vector = parseCvssScore('CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:H/A:H');
  assert.ok(typeof vector === 'number' && vector > 9);
});
