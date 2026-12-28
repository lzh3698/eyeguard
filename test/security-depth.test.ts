import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { SecurityFinding } from '../src/types.js';
import type { SourceFile } from '../src/security/common.js';
import {
  SECURITY_DEPTH_SCHEMA,
  analyzeVulnerabilityReachability,
  applyVexToFindings,
  parseVexDocument,
  scanSecretHistoryAndRotation,
  summarizeDepthSeverities,
} from '../src/security/depth.js';

function depFinding(overrides: Partial<SecurityFinding> = {}): SecurityFinding {
  return {
    id: 'F-1',
    scanner: 'dependencies',
    ruleId: 'dependency.vulnerable',
    title: '存在已知漏洞',
    description: '依赖存在漏洞',
    severity: 'high',
    confidence: 0.9,
    status: 'open',
    fingerprint: 'fp-1',
    package: 'lodash',
    cve: ['CVE-2024-0001'],
    ...overrides,
  } as SecurityFinding;
}

test('E-204 VEX 解析：CycloneDX 与 OpenVEX 有效/无效状态及产品规范化', () => {
  const cdx = parseVexDocument({
    vulnerabilities: [
      { id: 'CVE-2024-0001', analysis: { state: 'not_affected', justification: 'component_not_present', detail: '未使用该模块' }, affects: [{ ref: 'pkg:npm/lodash@4.17.20' }] },
      { id: 'CVE-2024-0002', analysis: { state: 'resolved_with_pedigree', detail: '已升级' }, updated: '2026-12-01T00:00:00Z' },
      { id: 'CVE-2024-0003', analysis: { state: 'exploitable' } },
      { id: 'CVE-2024-0004', analysis: { state: 'false_positive' } },
      { id: 'CVE-2024-0005', analysis: { state: 'in_triage' } },
      { id: 'CVE-2024-0006', analysis: { state: 'bogus' } },
      { analysis: { state: 'resolved' } },
    ],
  });
  assert.equal(cdx.statements.length, 5);
  assert.equal(cdx.ignored.length, 2);
  assert.ok(cdx.ignored.some((item) => item.reason.includes('bogus')));
  assert.ok(cdx.ignored.some((item) => item.reason.includes('缺少漏洞 ID')));
  const first = cdx.statements[0]!;
  assert.equal(first.source, 'cyclonedx');
  assert.equal(first.status, 'not_affected');
  assert.equal(first.justification, 'component_not_present');
  assert.deepEqual(first.products, ['pkg:npm/lodash@4.17.20']);
  assert.equal(cdx.statements[1]!.status, 'fixed');
  assert.equal(cdx.statements[1]!.justification, '已升级');
  assert.equal(cdx.statements[1]!.timestamp, '2026-12-01T00:00:00Z');
  assert.equal(cdx.statements[3]!.status, 'not_affected');
  assert.equal(cdx.statements[4]!.status, 'under_investigation');

  const openvex = parseVexDocument({
    statements: [
      {
        vulnerability: { name: 'CVE-2024-0001' },
        status: 'not_affected',
        justification: 'vulnerable_code_not_in_execute_path',
        impact_statement: '漏洞代码不在执行路径',
        timestamp: '2026-12-02T00:00:00Z',
        products: [{ '@id': 'pkg:npm/lodash@4.17.20' }, 'lodash', 42],
      },
      { vulnerability: { name: 'CVE-2024-0002' }, status: 'fixed', status_notes: '已修复', products: ['*'] },
      { vulnerability: { name: 'CVE-2024-0003' }, status: 'affected' },
      { vulnerability: { name: 'CVE-2024-0004' }, status: 'unknown' },
      { vulnerability: { name: '' }, status: 'fixed' },
    ],
  });
  assert.equal(openvex.statements.length, 3);
  assert.equal(openvex.ignored.length, 2);
  assert.equal(openvex.statements[0]!.source, 'openvex');
  assert.deepEqual(openvex.statements[0]!.products, ['pkg:npm/lodash@4.17.20', 'lodash']);
  assert.equal(openvex.statements[0]!.justification, 'vulnerable_code_not_in_execute_path');
  assert.equal(openvex.statements[0]!.detail, '漏洞代码不在执行路径');
  assert.equal(openvex.statements[1]!.detail, '已修复');
  assert.equal(openvex.statements[2]!.products.length, 0);

  assert.throws(() => parseVexDocument(null), /必须是 JSON 对象/);
  assert.throws(() => parseVexDocument([]), /必须是 JSON 对象/);
  assert.throws(() => parseVexDocument({ foo: [] }), /缺少 vulnerabilities 或 statements/);
});

test('E-204 VEX 应用：仅 not_affected/fixed 精确匹配时抑制，其余保留并注明', () => {
  const lodash = depFinding();
  const otherPkg = depFinding({ id: 'F-2', fingerprint: 'fp-2', package: 'express', cve: ['CVE-2024-0003'] });
  const noCve = depFinding({ id: 'F-3', fingerprint: 'fp-3', ruleId: 'sast.xss', cve: undefined, package: undefined, evidence: '原始证据' });
  const statements = parseVexDocument({
    statements: [
      { vulnerability: { name: 'CVE-2024-0001' }, status: 'not_affected', justification: '不在执行路径', products: ['pkg:npm/lodash@4.17.20'] },
      { vulnerability: { name: 'CVE-2024-0003' }, status: 'affected', impact_statement: '仍可利用', products: ['express'] },
    ],
  }).statements;
  const result = applyVexToFindings([lodash, otherPkg, noCve], statements);
  assert.equal(result.suppressed.length, 1);
  assert.equal(result.suppressed[0]!.finding.package, 'lodash');
  assert.equal(result.suppressed[0]!.justification, '不在执行路径');
  assert.equal(result.active.length, 2);
  const express = result.active.find((item) => item.package === 'express');
  assert.ok(express?.evidence?.includes('[VEX affected] 仍可利用'));
  assert.equal(result.active.find((item) => item.id === 'F-3')!.evidence, '原始证据');
  assert.equal(result.applied.length, 2);
  assert.equal(result.applied.find((item) => item.package === 'express')!.status, 'affected');
  assert.equal(result.ignored.length, 0);
  assert.match(result.boundary, /VEX/);

  const noMatch = applyVexToFindings([depFinding({ cve: ['CVE-2024-9999'] })], statements);
  assert.equal(noMatch.active.length, 1);
  assert.equal(noMatch.suppressed.length, 0);
  const productMismatch = applyVexToFindings([depFinding({ package: 'react' })], statements);
  assert.equal(productMismatch.active.length, 1);
  const fixed = applyVexToFindings([depFinding()], [{
    vulnerabilityId: 'CVE-2024-0001', status: 'fixed', products: ['lodash'], source: 'openvex',
  }]);
  assert.equal(fixed.suppressed.length, 1);
  assert.equal(fixed.suppressed[0]!.justification, 'openvex:fixed');
  const star = applyVexToFindings([depFinding({ package: undefined })], [{
    vulnerabilityId: 'CVE-2024-0001', status: 'not_affected', products: ['*'], detail: '全局豁免', source: 'cyclonedx',
  }]);
  assert.equal(star.suppressed.length, 1);
  const noPackageStatement = applyVexToFindings([depFinding({ package: undefined })], [{
    vulnerabilityId: 'CVE-2024-0001', status: 'not_affected', products: ['lodash'], source: 'cyclonedx',
  }]);
  assert.equal(noPackageStatement.active.length, 1);
});

test('E-204 漏洞可达性：静态 import/require/Python 命中、未引用与截断/空源码显式 unknown', () => {
  const findings = [
    depFinding({ cve: ['CVE-2024-0001', 'CVE-2024-0002'] }),
    depFinding({ id: 'F-2', fingerprint: 'fp-2', package: '@scope/pkg', cve: ['CVE-2024-0003'] }),
    depFinding({ id: 'F-3', fingerprint: 'fp-3', package: 'requests', cve: ['CVE-2024-0004'] }),
    depFinding({ id: 'F-4', fingerprint: 'fp-4', package: 'express', cve: ['CVE-2024-0005'] }),
    depFinding({ id: 'F-5', fingerprint: 'fp-5', package: undefined }),
  ];
  const files: SourceFile[] = [
    {
      relativePath: 'src/app.ts',
      absolutePath: '/virtual/src/app.ts',
      content: "import debounce from 'lodash/debounce';\n// express is not imported here\nconst scoped = require('@scope/pkg');\nexport { x } from '@scope/pkg/sub';\n",
    },
    {
      relativePath: 'tools/run.py',
      absolutePath: '/virtual/tools/run.py',
      content: 'import os\nfrom requests.sessions import Session\nimport flask, json\n',
    },
  ];
  const report = analyzeVulnerabilityReachability(findings, files);
  assert.equal(report.length, 4);
  const lodash = report.find((item) => item.package === 'lodash')!;
  assert.equal(lodash.reachability, 'reachable');
  assert.deepEqual(lodash.cves, ['CVE-2024-0001', 'CVE-2024-0002']);
  assert.ok(lodash.evidence.some((line) => line.includes('src/app.ts:1')));
  assert.match(lodash.boundary, /不证明运行时/);
  const scoped = report.find((item) => item.package === '@scope/pkg')!;
  assert.equal(scoped.reachability, 'reachable');
  assert.equal(scoped.evidence.length, 2);
  const requests = report.find((item) => item.package === 'requests')!;
  assert.equal(requests.reachability, 'reachable');
  assert.ok(requests.evidence[0]!.includes('tools/run.py:2'));
  const express = report.find((item) => item.package === 'express')!;
  assert.equal(express.reachability, 'not_imported');
  assert.match(express.boundary, /不证明不可达/);

  const truncated = analyzeVulnerabilityReachability(findings, files, { truncated: true });
  assert.ok(truncated.every((item) => item.reachability === 'unknown'));
  assert.match(truncated[0]!.evidence[0]!, /截断/);
  const empty = analyzeVulnerabilityReachability(findings, []);
  assert.ok(empty.every((item) => item.reachability === 'unknown'));
  assert.deepEqual(analyzeVulnerabilityReachability([depFinding({ package: undefined })], files), []);
});

test('E-204 密钥历史与轮换：仍有效未轮换/超期/已轮换/当前文件迁移与非法输入', () => {
  const aws = 'AKIAIOSFODNN7EXAMPLE';
  const dbPass = 'supersecret123';
  const oldKey = 'sk-abcdefghijklmnopqrstuvwxyz';
  const report = scanSecretHistoryAndRotation({
    now: '2026-12-29T00:00:00.000Z',
    maxRotationDays: 30,
    revisions: [
      {
        revision: 'r1',
        at: '2026-01-01T00:00:00.000Z',
        files: {
          'config/app.env': `AWS_ACCESS_KEY_ID=${aws}\nDATABASE_URL=postgres://user:${dbPass}@db.local/app\nPASSWORD="example-placeholder"\n`,
          'keys/server.pem': '-----BEGIN PRIVATE KEY-----\nMIIB...\n-----END PRIVATE KEY-----\n',
        },
      },
      { revision: 'r2', at: '2026-12-20T00:00:00.000Z', files: { 'config/app.env': `AWS_ACCESS_KEY_ID=${aws}\nKEY='${oldKey}'\n` } },
      { revision: 'bad-missing' } as any,
      { revision: 'bad-time', at: 'not-a-date', files: {} },
      { revision: 'bad-files', at: '2026-12-21T00:00:00.000Z', files: [] as any },
    ],
    currentFiles: {
      'config/app.env': `AWS_ACCESS_KEY_ID=${aws}\n`,
      'moved/token.txt': `KEY='${oldKey}'\n`,
    },
  });
  assert.equal(report.schema, SECURITY_DEPTH_SCHEMA);
  assert.equal(report.ignored.length, 3);
  assert.equal(report.activeUnrotated, 2);
  assert.equal(report.rotated, 2);
  const stale = report.findings.find((item) => item.ruleId === 'secret.rotation.stale');
  assert.ok(stale);
  assert.equal(stale!.severity, 'high');
  assert.ok(stale!.title.includes('超过 30 天'));
  assert.ok(stale!.evidence?.includes(aws) === false);
  assert.ok(stale!.evidence?.includes('AKIA') === false);
  const active = report.findings.find((item) => item.ruleId === 'secret.history.active' && item.file === 'moved/token.txt');
  assert.ok(active);
  assert.equal(active!.ruleId, 'secret.history.active');
  const rotatedDb = report.findings.find((item) => item.ruleId === 'secret.history.rotated' && item.file === 'config/app.env');
  assert.ok(rotatedDb);
  assert.equal(rotatedDb!.severity, 'medium');
  assert.ok(rotatedDb!.description.includes(dbPass) === false);
  const rotatedKey = report.findings.find((item) => item.ruleId === 'secret.history.rotated' && item.file === 'keys/server.pem');
  assert.ok(rotatedKey);
  const summary = summarizeDepthSeverities(report.findings);
  assert.equal(summary.high, 2);
  assert.equal(summary.medium, 2);

  const noCurrent = scanSecretHistoryAndRotation({
    revisions: [{ revision: 'r1', at: '2026-12-28T00:00:00.000Z', files: { 'a.txt': `KEY='${oldKey}'` } }],
  });
  assert.equal(noCurrent.activeUnrotated, 1);
  assert.equal(noCurrent.rotated, 0);
  const noSecrets = scanSecretHistoryAndRotation({
    revisions: [{ revision: 'r1', at: '2026-12-28T00:00:00.000Z', files: { 'a.txt': 'password = "changeme"' } }],
  });
  assert.equal(noSecrets.findings.length, 0);

  assert.throws(() => scanSecretHistoryAndRotation({ revisions: [] }), /不能为空/);
  assert.throws(() => scanSecretHistoryAndRotation({ revisions: 'bad' as any }), /必须是数组/);
  assert.throws(() => scanSecretHistoryAndRotation({ revisions: [{ revision: 'r', at: '2026-12-28T00:00:00Z', files: {} }], now: 'bad' }), /now 必须是合法时间/);
  assert.throws(() => scanSecretHistoryAndRotation({ revisions: [{ revision: 'r', at: '2026-12-28T00:00:00Z', files: {} }], maxRotationDays: 0 }), /正数/);
  const allIgnored = scanSecretHistoryAndRotation({ revisions: [{ revision: '', at: '2026-01-01T00:00:00Z', files: {} }] });
  assert.equal(allIgnored.findings.length, 0);
  assert.equal(allIgnored.ignored.length, 1);
});

function runCli(args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  const root = fileURLToPath(new URL('../../../', import.meta.url));
  const cli = path.join(root, '.tmp/test-build/src/cli/index.js');
  return new Promise((resolve) => {
    execFile(process.execPath, [cli, ...args], { cwd: root, encoding: 'utf8' }, (error, stdout, stderr) => {
      resolve({ code: typeof (error as { code?: unknown })?.code === 'number' ? (error as { code: number }).code : error ? 1 : 0, stdout, stderr });
    });
  });
}

test('E-204 security-depth CLI：VEX 抑制、可达性与密钥历史 JSON/落盘/退出码及非法输入闭合', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'eyeguard-security-depth-cli-'));
  try {
    await writeFile(path.join(dir, 'app.ts'), "import x from 'lodash';\nexport const y = x;\n", 'utf8');
    const findings = [
      depFinding(),
      depFinding({ id: 'F-2', fingerprint: 'fp-2', cve: ['CVE-2024-0002'] }),
    ];
    const findingsPath = path.join(dir, 'findings.json');
    await writeFile(findingsPath, JSON.stringify(findings), 'utf8');
    const vexPath = path.join(dir, 'vex.json');
    await writeFile(vexPath, JSON.stringify({
      statements: [{ vulnerability: { name: 'CVE-2024-0001' }, status: 'fixed', products: ['lodash'] }],
    }), 'utf8');
    const historyPath = path.join(dir, 'history.json');
    await writeFile(historyPath, JSON.stringify({
      now: '2026-12-29T00:00:00.000Z',
      maxRotationDays: 30,
      revisions: [{ revision: 'r1', at: '2026-12-20T00:00:00.000Z', files: { 'config.ts': "const KEY='sk-abcdefghijklmnopqrstuvwxyz';\n" } }],
    }), 'utf8');
    const outPath = path.join(dir, 'report.json');
    const result = await runCli([
      'security-depth', '--target', dir, '--findings', findingsPath, '--vex', vexPath,
      '--history', historyPath, '--max-rotation-days', '30', '--out', outPath, '--json',
    ]);
    assert.equal(result.code, 1, result.stderr);
    const report = JSON.parse(await readFile(outPath, 'utf8')) as {
      schema: string;
      inventory: { files: number };
      vex: { statements: number; application: { suppressed: unknown[]; applied: unknown[] } };
      reachability: Array<{ package: string; reachability: string }>;
      secretHistory: { activeUnrotated: number; findings: unknown[] };
      summary: { verdict: string };
    };
    assert.equal(report.schema, 'eyguard.security-depth-report/1');
    assert.ok(report.inventory.files >= 1);
    assert.equal(report.vex.statements, 1);
    assert.equal(report.vex.application.suppressed.length, 1);
    assert.equal(report.vex.application.applied.length, 1);
    assert.equal(report.reachability.find((item) => item.package === 'lodash')!.reachability, 'reachable');
    assert.equal(report.secretHistory.activeUnrotated, 1);
    assert.equal(report.secretHistory.findings.length, 1);
    assert.equal(report.summary.verdict, 'needs_review');

    const cleanDir = await mkdtemp(path.join(os.tmpdir(), 'eyeguard-security-depth-clean-'));
    try {
      await writeFile(path.join(cleanDir, 'app.ts'), 'export const ok = 1;\n', 'utf8');
      const cleanFindings = [depFinding()];
      const cleanFindingsPath = path.join(cleanDir, 'findings.json');
      await writeFile(cleanFindingsPath, JSON.stringify(cleanFindings), 'utf8');
      const fixedVexPath = path.join(cleanDir, 'vex.json');
      await writeFile(fixedVexPath, JSON.stringify({
        statements: [{ vulnerability: { name: 'CVE-2024-0001' }, status: 'fixed', products: ['lodash'] }],
      }), 'utf8');
      const clean = await runCli(['security-depth', '--target', cleanDir, '--findings', cleanFindingsPath, '--vex', fixedVexPath, '--json']);
      assert.equal(clean.code, 0, clean.stderr);
      const cleanReport = JSON.parse(clean.stdout) as { summary: { verdict: string; activeFindings: number }; reachability: unknown[] };
      assert.equal(cleanReport.summary.verdict, 'ok');
      assert.equal(cleanReport.summary.activeFindings, 0);
      assert.deepEqual(cleanReport.reachability, []);
      const text = await runCli(['security-depth', '--target', cleanDir, '--findings', cleanFindingsPath, '--vex', fixedVexPath]);
      assert.equal(text.code, 0, text.stderr);
      assert.match(text.stdout, /安全审查深度：ok/);
    } finally {
      await rm(cleanDir, { recursive: true, force: true });
    }

    const richVexPath = path.join(dir, 'vex-ignored.json');
    await writeFile(richVexPath, JSON.stringify({
      statements: [
        { vulnerability: { name: 'CVE-2024-0001' }, status: 'fixed', products: ['lodash'] },
        { vulnerability: { name: 'CVE-2024-0009' }, status: 'bogus' },
      ],
    }), 'utf8');
    const textual = await runCli(['security-depth', '--target', dir, '--findings', findingsPath, '--vex', richVexPath, '--history', historyPath]);
    assert.equal(textual.code, 1, textual.stderr);
    assert.match(textual.stdout, /VEX：声明 1 条，忽略 1 条，抑制 1 个 finding/);
    assert.match(textual.stdout, /可达性 reachable：lodash/);
    assert.match(textual.stdout, /密钥历史：未轮换 1，已轮换\/移除 0，finding 1/);
    assert.match(textual.stdout, /边界：/);
    const missingTarget = await runCli(['security-depth', '--target', path.join(dir, 'does-not-exist')]);
    assert.equal(missingTarget.code, 1, missingTarget.stderr);
    assert.match(missingTarget.stdout, /安全审查深度：incomplete/);
    assert.match(missingTarget.stdout, /扫描不完整：/);

    const badFindingsPath = path.join(dir, 'bad-findings.json');
    await writeFile(badFindingsPath, '{}', 'utf8');
    const badFindings = await runCli(['security-depth', '--target', dir, '--findings', badFindingsPath]);
    assert.equal(badFindings.code, 2);
    assert.match(badFindings.stderr, /必须是 JSON 数组/);
    const badHistoryPath = path.join(dir, 'bad-history.json');
    await writeFile(badHistoryPath, '[]', 'utf8');
    const badHistory = await runCli(['security-depth', '--target', dir, '--history', badHistoryPath]);
    assert.equal(badHistory.code, 2);
    assert.match(badHistory.stderr, /必须是 JSON 对象/);
    const vexWithoutFindings = await runCli(['security-depth', '--target', dir, '--vex', vexPath]);
    assert.equal(vexWithoutFindings.code, 2);
    assert.match(vexWithoutFindings.stderr, /--vex 需要同时提供 --findings/);
    const badDays = await runCli(['security-depth', '--target', dir, '--history', historyPath, '--max-rotation-days', '0']);
    assert.equal(badDays.code, 2);
    assert.match(badDays.stderr, /正数/);
    const badJson = path.join(dir, 'broken.json');
    await writeFile(badJson, '{broken', 'utf8');
    const broken = await runCli(['security-depth', '--target', dir, '--findings', badJson]);
    assert.equal(broken.code, 2);
    assert.match(broken.stderr, /读取或解析失败/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
