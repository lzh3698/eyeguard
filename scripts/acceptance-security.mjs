import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { execFile } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { stringify } from 'yaml';
import { EXPECTED_MCP_TOOLS } from './lib/mcp-tools.mjs';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createCliHelpers, executeCliCommand, hashWatchFiles } from '../dist/adapters/cli.js';
import { evaluateAdapterExpr, evaluateAdapterValue } from '../dist/adapters/evaluate.js';
import { executeLibraryRun, readLibraryReport, resolveSandboxLibraryReport } from '../dist/adapters/library.js';
import { loadConfig, RELEASE_EXTERNAL_SCANNER_PRESETS } from '../dist/config/load.js';
import { evaluateProbeExpr } from '../dist/probe/checks.js';
import { renderMarkdown } from '../dist/report/markdown.js';
import { renderConsoleSummary } from '../dist/report/summary.js';
import { startProjectServer } from '../dist/runner/start-command.js';
import { createSecurityRequestBudget, createSecurityClient, scanDast, scanFuzz } from '../dist/security/dynamic.js';
import { buildContainerDastJob, rewriteTargetForContainer } from '../dist/security/dynamic-container.js';
import { isExternalExitAcceptable, parseCvssScore, parseExternalReport, runExternalScanners } from '../dist/security/external.js';
import { scannerResult, inventoryProject, isSourceFile } from '../dist/security/common.js';
import {
  applySecurityExceptions,
  createSecurityFinding,
  evaluateSecurityGate,
  fingerprintSecurityFinding,
  loadSecurityExceptions,
} from '../dist/security/model.js';
import { fingerprintRedactedValue, redactObject, redactText, safeHostEnvironment } from '../dist/security/redact.js';
import { mergeSecurityFindings, runSecurityReview } from '../dist/security/runner.js';
import { authorizeSecurityTarget, buildSandboxInvocation, prepareSandboxOutputDir, runSandboxCommand } from '../dist/security/sandbox.js';
import { securityFindingsToSarif } from '../dist/security/sarif.js';
import { scanSast, scanSecrets } from '../dist/security/static.js';
import { generateSbom, inventoryDependencies, scanDependencies, scanLicenses, versionLessThan } from '../dist/security/supply-chain.js';
import { createRunDirectory, makeRunId } from '../dist/util.js';

const execFileAsync = promisify(execFile);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cli = path.join(root, 'dist', 'cli', 'index.js');
const temp = await mkdtemp(path.join(os.tmpdir(), 'eyeguard-security-'));
const checks = [];
let assertions = 0;
let failed = 0;
let configSequence = 0;
const sockets = new Set();
const stats = { requests: 0, paths: {}, callback: [], fuzz: 0, fuzzFailAt: [] };

function ok(value, message) {
  assertions += 1;
  assert.ok(value, message);
}

function equal(actual, expected, message) {
  assertions += 1;
  assert.equal(actual, expected, message);
}

function deepEqual(actual, expected, message) {
  assertions += 1;
  assert.deepEqual(actual, expected, message);
}

async function test(name, action) {
  try {
    await action();
    checks.push({ name, ok: true });
    console.log(`PASS ${name}`);
  } catch (error) {
    failed += 1;
    checks.push({ name, ok: false, detail: error instanceof Error ? error.message : String(error) });
    console.error(`FAIL ${name} — ${error instanceof Error ? error.stack : String(error)}`);
  }
}

async function writeRawConfig(raw) {
  configSequence += 1;
  const file = path.join(temp, `config-${configSequence}.yaml`);
  await writeFile(file, stringify(raw), 'utf8');
  return loadConfig(file);
}

async function copyFixture(name, destination) {
  const target = path.join(temp, destination);
  await cp(path.join(root, 'examples', 'security-demo', name), target, { recursive: true });
  return target;
}

async function runCli(args) {
  try {
    const result = await execFileAsync(process.execPath, [cli, ...args], {
      cwd: root,
      env: process.env,
      windowsHide: true,
      timeout: 120000,
      maxBuffer: 8 * 1024 * 1024,
    });
    return { code: 0, ...result };
  } catch (error) {
    return { code: error.code ?? 1, stdout: error.stdout ?? '', stderr: error.stderr ?? '' };
  }
}

const OSV_MOCK_VULNS = {
  'GHSA-live-1111-2222': {
    summary: 'lodash 原型污染（验收夹具）',
    aliases: ['CVE-2021-99999'],
    database_specific: { severity: 'HIGH' },
    affected: [{ package: { ecosystem: 'npm', name: 'lodash' }, ranges: [{ events: [{ introduced: '0' }, { fixed: '4.17.21' }] }] }],
  },
  'GHSA-live-3333-4444': {
    summary: 'lodash 命令注入（验收夹具）',
    aliases: ['CVE-2021-23337'],
    database_specific: { severity: 'MODERATE' },
    affected: [{ package: { ecosystem: 'npm', name: 'lodash' }, ranges: [{ events: [{ introduced: '0' }, { fixed: '4.17.21' }] }] }],
  },
};

function startOsvMock(hitsByCoordinate) {
  const mock = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (req.method === 'POST' && url.pathname === '/v1/querybatch') {
      let body = '';
      for await (const chunk of req) body += chunk;
      const payload = JSON.parse(body || '{}');
      const results = (payload.queries ?? []).map((query) => {
        const ids = hitsByCoordinate[`${query.package?.name}@${query.version}`] ?? [];
        return ids.length > 0 ? { vulns: ids.map((id) => ({ id })) } : {};
      });
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ results }));
      return;
    }
    if (req.method === 'GET' && url.pathname.startsWith('/v1/vulns/')) {
      const id = decodeURIComponent(url.pathname.slice('/v1/vulns/'.length));
      const record = OSV_MOCK_VULNS[id];
      if (!record) { res.statusCode = 404; res.end('{}'); return; }
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ id, ...record }));
      return;
    }
    res.statusCode = 404;
    res.end();
  });
  return new Promise((resolve) => {
    mock.listen(0, '127.0.0.1', () => {
      resolve({
        endpoint: `http://127.0.0.1:${mock.address().port}`,
        close: () => new Promise((done) => mock.close(done)),
      });
    });
  });
}

const server = http.createServer((req, res) => {
  stats.requests += 1;
  const url = new URL(req.url ?? '/', 'http://127.0.0.1');
  stats.paths[url.pathname] = (stats.paths[url.pathname] ?? 0) + 1;
  const origin = req.headers.origin;
  if (origin && !['/secure', '/json', '/boolean'].includes(url.pathname)) {
    res.setHeader('access-control-allow-origin', origin);
    res.setHeader('access-control-allow-credentials', 'true');
  }
  if (url.pathname === '/secure') {
    if (req.method === 'TRACE') { res.statusCode = 405; res.end(); return; }
    res.setHeader('content-type', 'text/html');
    res.setHeader('content-security-policy', "default-src 'none'; frame-ancestors 'none'");
    res.setHeader('x-content-type-options', 'nosniff');
    res.setHeader('referrer-policy', 'no-referrer');
    res.setHeader('x-frame-options', 'DENY');
    res.end('<html>secure</html>');
    return;
  }
  if (url.pathname === '/secure-protected') { res.statusCode = 401; res.end(); return; }
  if (url.pathname === '/json') {
    if (req.method === 'TRACE') { res.statusCode = 405; res.end(); return; }
    res.setHeader('content-type', 'application/json');
    res.setHeader('x-content-type-options', 'nosniff');
    res.end('{}');
    return;
  }
  if (url.pathname === '/boolean') {
    const q = url.searchParams.get('q') ?? '';
    res.statusCode = q.includes("' OR '1'='2") ? 500 : 200;
    res.end(q.includes("' OR '1'='2") ? 'false condition' : 'true condition');
    return;
  }
  if (url.pathname === '/') {
    res.statusCode = 200;
    res.setHeader('content-type', 'text/html');
    res.setHeader('set-cookie', 'session=fixture; Path=/; SameSite=None');
    res.end('<html><body>fixture</body></html>');
    return;
  }
  if (url.pathname === '/protected') { res.end('public secret'); return; }
  if (url.pathname.startsWith('/objects/')) { res.end(JSON.stringify({ owner: 'owner', id: url.pathname.split('/').pop() })); return; }
  if (url.pathname === '/search') {
    res.setHeader('set-cookie', 'session=fixture; Path=/; SameSite=None');
    const q = url.searchParams.get('eyeguard_probe') ?? url.searchParams.get('q') ?? '';
    if (q.includes("' OR '1'='1")) { res.statusCode = 500; res.end('SQLSTATE: syntax error'); return; }
    if (q.includes('cmd_$(')) {
      const nonce = q.match(/printf %s ([a-f0-9]+)/)?.[1] ?? 'missing';
      res.end(`cmd_${nonce}_canary`);
      return;
    }
    if (q.includes('cmd_')) { res.end(q); return; }
    if (q.includes('etc/passwd')) { res.end('root:x:0:0:'); return; }
    res.setHeader('content-type', 'text/html');
    res.end(`<html>${q}</html>`);
    return;
  }
  if (url.pathname === '/reflect') { res.end(url.searchParams.get('q') ?? ''); return; }
  if (url.pathname === '/callback') { stats.callback.push(url.searchParams.get('eyeguard_probe')); res.end('ok'); return; }
  if (url.pathname === '/upload') { res.statusCode = 200; res.setHeader('content-type', 'text/html'); res.end('eyeguard-canary.txt'); return; }
  if (url.pathname === '/fuzz') {
    stats.fuzz += 1;
    if (stats.fuzzFailAt.includes(stats.fuzz)) { req.socket.destroy(); return; }
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      if (body.includes('null')) { res.statusCode = 500; res.end('Traceback (most recent call last):\n at handler (fixture.js:1:1)'); return; }
      res.end('{}');
    });
    return;
  }
  if (url.pathname === '/redirect') { res.statusCode = 302; res.setHeader('location', 'https://example.invalid/'); res.end(); return; }
  if (url.pathname === '/large') { res.end('x'.repeat(200 * 1024)); return; }
  if (req.method === 'TRACE') { res.end('trace'); return; }
  res.statusCode = 404;
  res.end('not found');
});
server.on('connection', (socket) => {
  sockets.add(socket);
  socket.once('close', () => sockets.delete(socket));
});
await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
const port = server.address().port;
const target = `http://127.0.0.1:${port}/`;

const dynamicRaw = {
  project: 'dynamic-check', type: 'api', base_url: `${target}search?q=seed`,
  scenes: [{ name: 'smoke', actions: [{ request: { name: 'root', url: '/' } }], checks: [{ type: 'deterministic', expr: 'status === 200', description: 'root available' }] }],
  security: {
    enabled: true, mode: 'enforce',
    authorization: { enabled: true, reference: 'local-fixture', allowed_hosts: ['127.0.0.1'], max_requests: 500, rate_per_second: 1000 },
    dast: {
      enabled: true, active: true, timeout_ms: 1000,
      protected_paths: ['/protected'],
      identities: [
        { name: 'owner', headers: { 'x-identity': 'owner' } },
        { name: 'other', headers: { 'x-identity': 'other' } },
      ],
      objects: [{ name: 'record', path: '/objects/{id}', owner_identity: 'owner', other_identity: 'other', owner_id: 'owner', other_id: 'other' }],
      ssrf_callback_url: `${target}callback`,
      upload: { enabled: true, path: '/upload', field: 'file', filename: 'eyeguard-canary.txt', allowed_content_types: ['image/png'] },
      fuzz: { enabled: true, method: 'POST', path: '/fuzz', seed_body: { value: 'seed' }, max_requests: 20, timeout_ms: 1000 },
    },
  },
};

try {
  await test('release 预设强制安全、覆盖、零风险预算与四类外置扫描器', async () => {
    const release = await writeRawConfig({
      project: 'release-check', profile: 'release', type: 'api', base_url: target,
      scenes: [{ name: 'smoke', actions: [{ request: { name: 'root', url: '/' } }], checks: [{ type: 'deterministic', expr: 'status === 200', description: 'root available' }] }],
    });
    equal(release.profile, 'release');
    equal(release.security.enabled, true);
    equal(release.security.mode, 'enforce');
    equal(release.security.failClosed, true);
    equal(release.security.redactEvidence, true);
    equal(release.security.licensePolicy.failOnUnknown, true);
    for (const id of ['secrets', 'sast', 'dependencies', 'sbom', 'licenses', 'container', 'iac', 'external']) {
      ok(release.security.requiredScanners.includes(id), id);
    }
    deepEqual(release.security.externalScanners.map((scanner) => scanner.name), ['osv', 'trivy', 'semgrep', 'gitleaks']);
    const trivy = release.security.externalScanners.find((scanner) => scanner.name === 'trivy');
    equal(trivy.timeoutMs, 600000);
    ok(trivy.command.includes('--timeout'));
    ok(trivy.command.includes('9m'));
    ok(trivy.command.includes('--skip-version-check'));
    deepEqual(trivy.env, {
      TRIVY_DB_REPOSITORY: 'ghcr.io/aquasecurity/trivy-db',
      TRIVY_JAVA_DB_REPOSITORY: 'ghcr.io/aquasecurity/trivy-java-db',
    });
    const semgrep = release.security.externalScanners.find((scanner) => scanner.name === 'semgrep');
    equal(semgrep.command[0], 'semgrep');
    ok(semgrep.command.includes('p/security-audit'));
    ok(semgrep.command.includes('r/javascript.browser.security.eval-detected'));
    ok(!semgrep.command.includes('--no-suppress-errors'));
    const gitleaks = release.security.externalScanners.find((scanner) => scanner.name === 'gitleaks');
    ok(gitleaks.env.GITLEAKS_CONFIG_TOML.includes('[extend]'));
    ok(gitleaks.env.GITLEAKS_CONFIG_TOML.includes('useDefault = true'));
    ok(gitleaks.env.GITLEAKS_CONFIG_TOML.includes('eyeguard-aws-access-key-id'));
    for (const scanner of release.security.externalScanners) {
      equal(scanner.enabled, true);
      equal(scanner.required, true);
      ok(scanner.command.includes('/workspace'));
      ok(!scanner.command.includes('/src'));
    }
    equal(release.security.sandbox.mode, 'docker');
    equal(release.security.sandbox.memoryMb, 2048);
    equal(release.security.sandbox.cpus, 2);
    equal(release.security.sandbox.pidsLimit, 256);
    deepEqual(release.gate.riskBudget, {
      maxDeterministicFailures: 0, maxUnknown: 0, maxVisualConflicts: 0,
      maxAutonomousHighIssues: 0, maxChaosHighIssues: 0, maxCostUsd: 0,
    });
    deepEqual(release.gate.coverage, { requiredScenes: ['smoke'], requiredCheckTypes: ['deterministic'], requiredStates: [] });
    const missingExternal = scannerResult('external', true, Date.now(), [], { skipped: 'fixture missing' });
    equal(evaluateSecurityGate(release.security, [missingExternal], []).verdictImpact, 'blocked');
    const externalOnly = { ...release.security, requiredScanners: ['external'] };
    const completedExternal = ['osv', 'trivy', 'semgrep', 'gitleaks'].map((name) => scannerResult(`external:${name}`, true, Date.now(), []));
    equal(evaluateSecurityGate(externalOnly, completedExternal, []).verdictImpact, 'none');
    equal(evaluateSecurityGate(externalOnly, [], []).verdictImpact, 'blocked');
  });

  await test('release 联合配置要求覆盖全部通道场景', async () => {
    const config = await writeRawConfig({
      project: 'release-joint', profile: 'release', type: 'web', base_url: target,
      joint: {
        enabled: true,
        scenarios: [{
          name: 'combined',
          channels: [
            { name: 'web', type: 'web', scenes: [{ name: 'ui', actions: [{ goto: '/' }], checks: [{ type: 'deterministic', expr: 'true', description: 'page' }] }] },
            { name: 'cli', type: 'cli', scenes: [{ name: 'command', actions: [{ exec: { name: 'node', command: 'node --version' } }], checks: [{ type: 'deterministic', expr: 'exitCode === 0', description: 'command' }] }] },
          ],
          checks: [{ type: 'deterministic', expr: 'true', description: '联合检查' }],
        }],
      },
    });
    deepEqual(config.gate.coverage.requiredScenes, ['ui', 'command']);
    equal(config.joint.scenarios[0].channels[0].config.profile, 'release');
    equal(config.joint.scenarios[0].channels[0].config.security.mode, 'enforce');
  });

  await test('release 预设拒绝宿主沙箱、禁用内置扫描器和非法报告路径', async () => {
    const base = {
      project: 'release-invalid', profile: 'release', type: 'api', base_url: target,
      scenes: [{ name: 'smoke', actions: [{ request: { name: 'root', url: '/' } }], checks: [{ type: 'deterministic', expr: 'status === 200', description: 'root available' }] }],
    };
    const host = structuredClone(base);
    host.security = { sandbox: { mode: 'host', allow_host_execution: true } };
    await assert.rejects(() => writeRawConfig(host), /发布预设要求 security.sandbox.mode/);
    assertions += 1;
    const disabled = structuredClone(base);
    disabled.security = { external_scanners: [{ ...RELEASE_EXTERNAL_SCANNER_PRESETS[0], enabled: false, required: false }] };
    await assert.rejects(() => writeRawConfig(disabled), /必须启用且 required=true/);
    assertions += 1;
    const reportPath = structuredClone(base);
    delete reportPath.profile;
    reportPath.security = { external_scanners: [{ name: 'fixture', image: 'node:24-alpine', command: ['node', '--version'], format: 'text', report_path: '/tmp/report.json' }] };
    await assert.rejects(() => writeRawConfig(reportPath), /report_path 必须是 \/output/);
    assertions += 1;
    const emptyReportName = structuredClone(reportPath);
    emptyReportName.security.external_scanners[0].report_path = '/output/';
    await assert.rejects(() => writeRawConfig(emptyReportName), /report_path 必须是 \/output/);
    assertions += 1;
    for (const invalidPath of ['/output/reports/', '/output/CON', '/output/report:name.json']) {
      const invalidReport = structuredClone(reportPath);
      invalidReport.security.external_scanners[0].report_path = invalidPath;
      await assert.rejects(() => writeRawConfig(invalidReport), /report_path 必须是 \/output/);
      assertions += 1;
    }
    const scannerName = structuredClone(base);
    delete scannerName.profile;
    scannerName.security = { external_scanners: [{ name: '../escape', image: 'node:24-alpine', command: ['node', '--version'], format: 'text' }] };
    await assert.rejects(() => writeRawConfig(scannerName), /name 必须/);
    assertions += 1;
    for (const name of ['con.txt', 'scanner.']) {
      const reserved = structuredClone(scannerName);
      reserved.security.external_scanners[0].name = name;
      await assert.rejects(() => writeRawConfig(reserved), /name 必须/);
      assertions += 1;
    }
    const duplicateName = structuredClone(scannerName);
    duplicateName.security.external_scanners = [
      { name: 'Fixture', image: 'node:24-alpine', command: ['node', '--version'], format: 'text' },
      { name: 'fixture', image: 'node:24-alpine', command: ['node', '--version'], format: 'text' },
    ];
    await assert.rejects(() => writeRawConfig(duplicateName), /名称重复/);
    assertions += 1;
    const invalidProfile = structuredClone(base);
    invalidProfile.profile = 'unsafe';
    await assert.rejects(() => writeRawConfig(invalidProfile), /profile 只支持/);
    assertions += 1;
    const envOverride = structuredClone(base);
    envOverride.security = {
      external_scanners: [{
        ...RELEASE_EXTERNAL_SCANNER_PRESETS[3],
        env: { GITLEAKS_CONFIG_TOML: '[extend]\nuseDefault = false\n' },
      }],
    };
    await assert.rejects(() => writeRawConfig(envOverride), /环境变量/);
    assertions += 1;
    const timeoutOverride = structuredClone(base);
    timeoutOverride.security = { external_scanners: [{ ...RELEASE_EXTERNAL_SCANNER_PRESETS[3], timeout_ms: 1000 }] };
    await assert.rejects(() => writeRawConfig(timeoutOverride), /timeout_ms/);
    assertions += 1;
  });

  await test('release 预设拒绝可变镜像、root 用户与 host 网络', async () => {
    const base = {
      project: 'release-hardening', profile: 'release', type: 'api', base_url: target,
      scenes: [{ name: 'smoke', actions: [{ request: { name: 'root', url: '/' } }], checks: [{ type: 'deterministic', expr: 'status === 200', description: 'root available' }] }],
    };
    const mutableImage = structuredClone(base);
    mutableImage.security = { sandbox: { image: 'node:24-alpine' } };
    await assert.rejects(() => writeRawConfig(mutableImage), /固定到 sha256 digest/);
    assertions += 1;
    const rootUser = structuredClone(base);
    rootUser.security = { sandbox: { user: '0:0' } };
    await assert.rejects(() => writeRawConfig(rootUser), /非 root/);
    assertions += 1;
    const hostNetwork = structuredClone(base);
    hostNetwork.security = { sandbox: { network: 'host' } };
    await assert.rejects(() => writeRawConfig(hostNetwork), /host 网络/);
    assertions += 1;
    const hostExecution = structuredClone(base);
    hostExecution.security = { sandbox: { allow_host_execution: true } };
    await assert.rejects(() => writeRawConfig(hostExecution), /禁止宿主机执行/);
    assertions += 1;
    const replacementImage = structuredClone(base);
    replacementImage.security = { external_scanners: [{ ...RELEASE_EXTERNAL_SCANNER_PRESETS[0], image: 'ghcr.io/google/osv-scanner:latest' }] };
    await assert.rejects(() => writeRawConfig(replacementImage), /内置镜像/);
    assertions += 1;
  });

  await test('CLI init --profile release 生成可加载的强制发布配置', async () => {
    const initDir = path.join(temp, 'init-release');
    const initialized = await runCli(['init', '--dir', initDir, '--profile', 'release']);
    equal(initialized.code, 0);
    const configPath = path.join(initDir, 'eyeguard.yaml');
    const text = await readFile(configPath, 'utf8');
    ok(text.includes('profile: release'));
    ok(text.includes('name: osv'));
    ok(text.includes('name: trivy'));
    ok(text.includes('name: semgrep'));
    ok(text.includes('name: gitleaks'));
    const config = await loadConfig(configPath);
    equal(config.security.mode, 'enforce');
    equal(config.security.externalScanners.length, 4);
    ok(config.security.externalScanners.every((scanner) => /@sha256:[a-f0-9]{64}$/i.test(scanner.image)));
    ok(/@sha256:[a-f0-9]{64}$/i.test(config.security.sandbox.image));
    const invalid = await runCli(['init', '--dir', path.join(temp, 'init-invalid-profile'), '--profile', 'unsafe']);
    equal(invalid.code, 2);
  });

  await test('外部扫描器支持显式环境变量与 /output 报告文件', async () => {
    const config = await writeRawConfig({
      project: 'external-options', type: 'api', base_url: target,
      scenes: [{ name: 'smoke', actions: [{ request: { name: 'root', url: '/' } }], checks: [{ type: 'deterministic', expr: 'status === 200', description: 'root available' }] }],
      security: { external_scanners: [{
        name: 'fixture', image: 'node:24-alpine', command: ['node', '--version'], format: 'text',
        env: { EYEGUARD_FIXTURE_MODE: 'strict' }, report_path: '/output/reports/fixture.json',
      }] },
    });
    const scanner = config.security.externalScanners[0];
    deepEqual(scanner.env, { EYEGUARD_FIXTURE_MODE: 'strict' });
    equal(scanner.reportPath, '/output/reports/fixture.json');
    const invocation = buildSandboxInvocation(config, scanner.command, { cwd: temp, outputDir: path.join(temp, 'external-options-output'), env: scanner.env });
    equal(invocation.env.EYEGUARD_FIXTURE_MODE, 'strict');
    ok(invocation.args.includes('EYEGUARD_FIXTURE_MODE'));
  });

  await test('配置拒绝未授权 DAST、缺授权引用和未启用主动测试', async () => {
    const disabled = structuredClone(dynamicRaw);
    disabled.security.authorization.enabled = false;
    await assert.rejects(() => writeRawConfig(disabled), /authorization.enabled/);
    const missing = structuredClone(dynamicRaw);
    delete missing.security.authorization.reference;
    await assert.rejects(() => writeRawConfig(missing), /reference/);
    const inactive = structuredClone(dynamicRaw);
    inactive.security.dast.enabled = false;
    await assert.rejects(() => writeRawConfig(inactive), /dast.active/);
    assertions += 3;
  });

  await test('配置拒绝跨源路径、非法 SSRF URL 和内嵌凭据', async () => {
    const crossOrigin = structuredClone(dynamicRaw);
    crossOrigin.security.dast.protected_paths = ['https://example.invalid/protected'];
    await assert.rejects(() => writeRawConfig(crossOrigin), /同源绝对路径/);
    const badCallback = structuredClone(dynamicRaw);
    badCallback.security.dast.ssrf_callback_url = 'file:///tmp/callback';
    await assert.rejects(() => writeRawConfig(badCallback), /http\/https/);
    const credentialed = structuredClone(dynamicRaw);
    credentialed.security.dast.ssrf_callback_url = 'https://user:password@example.invalid/callback';
    await assert.rejects(() => writeRawConfig(credentialed), /内嵌凭据/);
    assertions += 3;
  });

  await test('配置拒绝重复身份、相同对象身份与对象 ID', async () => {
    const duplicate = structuredClone(dynamicRaw);
    duplicate.security.dast.identities[1].name = 'owner';
    await assert.rejects(() => writeRawConfig(duplicate), /名称重复/);
    const sameIdentity = structuredClone(dynamicRaw);
    sameIdentity.security.dast.objects[0].other_identity = 'owner';
    await assert.rejects(() => writeRawConfig(sameIdentity), /必须不同/);
    const sameId = structuredClone(dynamicRaw);
    sameId.security.dast.objects[0].other_id = 'owner';
    await assert.rejects(() => writeRawConfig(sameId), /必须不同/);
    assertions += 3;
  });

  await test('配置拒绝不存在身份、非法模糊方法和未启用 DAST 的模糊测试', async () => {
    const unknown = structuredClone(dynamicRaw);
    unknown.security.dast.objects[0].other_identity = 'missing';
    await assert.rejects(() => writeRawConfig(unknown), /不存在的身份/);
    const method = structuredClone(dynamicRaw);
    method.security.dast.fuzz.method = 'DELETE';
    await assert.rejects(() => writeRawConfig(method), /GET \/ POST \/ PUT \/ PATCH/);
    const disabled = structuredClone(dynamicRaw);
    disabled.security.dast.enabled = false;
    disabled.security.dast.active = false;
    await assert.rejects(() => writeRawConfig(disabled), /fuzz.enabled/);
    assertions += 3;
  });

  const dynamicConfig = await writeRawConfig(dynamicRaw);

  await test('同指纹发现合并保留最高严重度与开放状态', () => {
    const base = { scanner: 'external', ruleId: 'fixture.duplicate', title: 'Duplicate finding', description: 'fixture', file: 'src/app.js', confidence: 0.8, firstSeenAt: '2026-01-01T00:00:00.000Z', lastSeenAt: '2026-01-01T00:00:00.000Z' };
    const high = createSecurityFinding({ ...base, severity: 'high', status: 'accepted', cwe: ['CWE-95'] });
    const low = createSecurityFinding({ ...base, severity: 'low', status: 'open', line: 99, cwe: ['CWE-79'] });
    const merged = mergeSecurityFindings([high, low]);
    equal(merged.length, 1);
    equal(merged[0].severity, 'high');
    equal(merged[0].status, 'open');
    deepEqual(merged[0].cwe, ['CWE-79', 'CWE-95']);
    equal(mergeSecurityFindings([low, high])[0].severity, 'high');
  });

  await test('表达式上下文禁止宿主构造器逃逸且保留嵌套 helper', async () => {
    await writeFile(path.join(temp, 'expression-inside.txt'), 'inside-value', 'utf8');
    const cliHelpers = createCliHelpers(dynamicConfig, []);
    const context = { cli: cliHelpers, data: { nested: { value: 2 } }, missing: undefined };
    for (const expression of [
      `({}).constructor.constructor('return process')()`,
      `data.constructor.constructor('return process')()`,
      `cli.fileText.constructor('return process')()`,
      `this.constructor.constructor('return process')()`,
    ]) equal(evaluateAdapterValue(expression, context).ok, false, expression);
    equal(evaluateAdapterValue('typeof process', context).value, 'undefined');
    equal(evaluateAdapterValue('data.nested.value', context).value, 2);
    equal(evaluateAdapterValue('missing', context).value, undefined);
    const compatible = evaluateAdapterExpr(`cli.fileExists('expression-inside.txt') && cli.fileText('expression-inside.txt') === 'inside-value' && cli.fileHash('expression-inside.txt').length === 64 && cli.fileText('missing.txt') === undefined && [1, 2].map((value) => value * 2).join(',') === '2,4'`, context);
    equal(compatible.ok, true);
    equal(compatible.detail.includes('返回值：true'), true);
    equal(evaluateProbeExpr('value === 2', { value: 2 }).ok, true);
    equal(evaluateProbeExpr(`({}).constructor.constructor('return process')()`, { value: 2 }).ok, false);
  });

  await test('容器镜像拒绝选项注入且外部扫描器可指定镜像', async () => {
    const invalid = structuredClone(dynamicRaw);
    invalid.security.sandbox = { ...(invalid.security.sandbox ?? {}), image: 'node:24-alpine --volume=/:/host:rw' };
    await assert.rejects(() => writeRawConfig(invalid), /不是合法镜像引用/);
    assertions += 1;
    const invalidExternal = structuredClone(dynamicRaw);
    invalidExternal.security.external_scanners = [{ name: 'fixture', image: '--volume=/:/host:rw', command: ['node', '--version'], format: 'text' }];
    await assert.rejects(() => writeRawConfig(invalidExternal), /不是合法镜像引用/);
    assertions += 1;
    const bypassed = { ...dynamicConfig, security: { ...dynamicConfig.security, sandbox: { ...dynamicConfig.security.sandbox, image: '--privileged' } } };
    assert.throws(() => buildSandboxInvocation(bypassed, ['node', '--version'], { cwd: temp }), /不是合法镜像引用/);
    assertions += 1;
    const image = 'registry.example.invalid:5000/team/scanner:1.2.3';
    const invocation = buildSandboxInvocation(dynamicConfig, ['scanner', '--version'], { cwd: temp, image });
    ok(invocation.args.includes(image));
    ok(invocation.args.indexOf(image) > invocation.args.indexOf('--workdir'));
    const digested = buildSandboxInvocation(dynamicConfig, ['node', '--version'], { cwd: temp, image: `node:24-alpine@sha256:${'a'.repeat(64)}` });
    ok(digested.args.includes(`node:24-alpine@sha256:${'a'.repeat(64)}`));
  });

  await test('CLI 与库工作目录、监听文件和 helper 拒绝越界及符号链接', async () => {
    const projectDir = path.join(temp, 'boundary-project');
    const outsideDir = path.join(temp, 'boundary-outside');
    await mkdir(projectDir, { recursive: true });
    await mkdir(outsideDir, { recursive: true });
    await writeFile(path.join(projectDir, 'inside.txt'), 'inside-value', 'utf8');
    await writeFile(path.join(outsideDir, 'secret.txt'), 'outside-secret', 'utf8');
    await symlink(outsideDir, path.join(projectDir, 'linked-outside'), process.platform === 'win32' ? 'junction' : 'dir');
    const raw = structuredClone(dynamicRaw);
    raw.project = 'path-boundary';
    raw.cli = { cwd: '.', watch_files: ['.'], timeout_ms: 1000 };
    raw.library = { cwd: '.', timeout_ms: 1000 };
    const configPath = path.join(projectDir, 'eyeguard.yaml');
    await writeFile(configPath, stringify(raw), 'utf8');
    const config = await loadConfig(configPath);
    const helpers = createCliHelpers(config, []);
    equal(helpers.fileExists('inside.txt'), true);
    equal(helpers.fileText('inside.txt'), 'inside-value');
    equal(helpers.fileExists('../boundary-outside/secret.txt'), false);
    equal(helpers.fileText('../boundary-outside/secret.txt'), undefined);
    equal(helpers.fileHash('linked-outside/secret.txt'), undefined);
    await assert.rejects(() => hashWatchFiles({ ...config, cli: { ...config.cli, watchFiles: ['linked-outside'] } }), /越出项目目录/);
    assertions += 1;
    const hashes = await hashWatchFiles(config);
    ok(hashes.has('inside.txt'));
    equal(hashes.has('linked-outside/secret.txt'), false);
    const options = { sceneName: 'boundary', sceneDir: path.join(projectDir, '.eyeguard', 'scene'), runDir: path.join(projectDir, '.eyeguard', 'run'), index: 1, beforeFiles: new Map() };
    await assert.rejects(() => executeCliCommand(config, { kind: 'exec', command: 'node --version', cwd: '../boundary-outside' }, options), /越出项目目录/);
    assertions += 1;
    await assert.rejects(() => executeCliCommand(config, { kind: 'exec', command: 'node --version', cwd: 'linked-outside' }, options), /越出项目目录/);
    assertions += 1;
    await assert.rejects(() => executeLibraryRun(config, { kind: 'library_run', command: 'node --version', cwd: 'linked-outside' }, options), /越出项目目录/);
    assertions += 1;
  });

  await test('HTTP 启动服务不静默放宽 none 网络且日志跨片脱敏', async () => {
    await assert.rejects(() => startProjectServer({ ...dynamicConfig, startCommand: 'node --version' }, path.join(temp, 'network-none-run')), /network:none/);
    assertions += 1;
    const script = path.join(temp, 'split-log.cjs');
    await writeFile(script, "process.stdout.write('sessionId=fixture-');\nsetTimeout(() => { process.stdout.write('secret-value\\n'); process.exit(0); }, 40);\n", 'utf8');
    const hostConfig = {
      ...dynamicConfig,
      type: 'cli',
      baseUrl: 'stdio',
      startCommand: `"${process.execPath}" "${script}"`,
      readyWaitMs: 600,
      security: { ...dynamicConfig.security, sandbox: { ...dynamicConfig.security.sandbox, mode: 'host', allowHostExecution: true, network: 'none' } },
    };
    const runDir = path.join(temp, 'split-log-run');
    let failure;
    try {
      await startProjectServer(hostConfig, runDir);
    } catch (error) {
      failure = error;
    }
    ok(failure);
    ok(!failure?.message.includes('secret-value'));
    const log = await readFile(path.join(runDir, 'logs', 'start-command.log'), 'utf8');
    ok(!log.includes('secret-value'));
    ok(log.includes('sessionId=<已脱敏>'));
  });

  await test('发现指纹不受行号变化影响且固定发现不阻断', () => {
    const base = { scanner: 'sast', ruleId: 'sast.eval', title: 'Dynamic evaluation', description: 'fixture', severity: 'high', confidence: 0.9, firstSeenAt: '2026-01-01T00:00:00.000Z', lastSeenAt: '2026-01-01T00:00:00.000Z' };
    const first = createSecurityFinding({ ...base, file: 'src/app.js', line: 10 });
    const moved = createSecurityFinding({ ...base, file: 'src/app.js', line: 99 });
    equal(first.fingerprint, moved.fingerprint, 'line movement must not invalidate exceptions');
    equal(fingerprintSecurityFinding(first), first.fingerprint);
    const packageFirst = createSecurityFinding({ ...base, scanner: 'external', ruleId: 'osv.GHSA-fixture', package: 'npm:fixture@1.0.0' });
    const packageSecond = createSecurityFinding({ ...base, scanner: 'external', ruleId: 'osv.GHSA-fixture', package: 'npm:fixture@2.0.0' });
    ok(packageFirst.fingerprint !== packageSecond.fingerprint, 'package identity must separate findings');
    const packageException = { fingerprint: packageFirst.fingerprint, reason: 'fixture', approvedBy: 'acceptance', approvedAt: '2026-01-01T00:00:00.000Z', approvalReference: 'SEC-ACCEPTANCE', expiresAt: '2099-01-01T00:00:00.000Z' };
    deepEqual(applySecurityExceptions([packageFirst, packageSecond], [packageException], Date.parse('2026-01-01T00:00:00.000Z')).map((item) => item.status), ['accepted', 'open']);
    const gate = evaluateSecurityGate({ ...dynamicConfig.security, requiredScanners: [] }, [], [{ ...first, status: 'fixed' }]);
    equal(gate.verdictImpact, 'none');
  });

  await test('发现指纹保留规则、路径、URL 与包名大小写', () => {
    const base = { scanner: 'external', ruleId: 'Fixture.Rule', title: 'Fixture', description: 'fixture', severity: 'high', confidence: 0.9 };
    const pairs = [
      [base, { ...base, ruleId: 'fixture.rule' }],
      [{ ...base, file: 'Src/App.js' }, { ...base, file: 'src/app.js' }],
      [{ ...base, url: 'https://example.invalid/Admin', method: 'GET' }, { ...base, url: 'https://example.invalid/admin', method: 'GET' }],
      [{ ...base, package: 'maven:Org:Core@1.0.0' }, { ...base, package: 'maven:org:core@1.0.0' }],
    ];
    for (const [left, right] of pairs) {
      const findings = [createSecurityFinding(left), createSecurityFinding(right)];
      ok(findings[0].fingerprint !== findings[1].fingerprint);
      equal(mergeSecurityFindings(findings).length, 2);
    }
  });

  await test('发现指纹不受空白折叠与字段分隔符碰撞影响', () => {
    const base = { scanner: 'external', ruleId: 'fixture', title: 'Fixture', description: 'fixture', severity: 'high', confidence: 0.9 };
    const spaced = [createSecurityFinding({ ...base, file: 'src/a  b.js' }), createSecurityFinding({ ...base, file: 'src/a b.js' })];
    ok(spaced[0].fingerprint !== spaced[1].fingerprint);
    equal(mergeSecurityFindings(spaced).length, 2);
    const location = (uri) => [{ physicalLocation: { artifactLocation: { uri }, region: { startLine: 1 } } }];
    const findings = parseExternalReport('sarif', JSON.stringify({ runs: [{ results: [
      { ruleId: 'x|y', message: { text: 'fixture' }, locations: location('z') },
      { ruleId: 'x', message: { text: 'fixture' }, locations: location('y|z') },
    ], invocations: [{ executionSuccessful: true }] }] }));
    equal(mergeSecurityFindings(findings).length, 2);
  });

  await test('安全例外支持过期忽略与 critical 显式签名批准', () => {
    const finding = createSecurityFinding({ scanner: 'sast', ruleId: 'sast.eval', title: 'Dynamic evaluation', description: 'fixture', severity: 'critical', confidence: 0.9, firstSeenAt: '2026-01-01T00:00:00.000Z', lastSeenAt: '2026-01-01T00:00:00.000Z' });
    const exception = { fingerprint: finding.fingerprint, reason: 'fixture', approvedBy: 'acceptance', approvedAt: '2026-01-01T00:00:00.000Z', approvalReference: 'SEC-ACCEPTANCE', expiresAt: '2099-01-01T00:00:00.000Z' };
    equal(applySecurityExceptions([finding], [{ ...exception, expiresAt: '2000-01-01T00:00:00.000Z' }], Date.parse('2026-01-01T00:00:00.000Z'))[0].status, 'open');
    equal(applySecurityExceptions([finding], [exception], Date.parse('2026-01-01T00:00:00.000Z'))[0].status, 'open');
    equal(applySecurityExceptions([finding], [{ ...exception, allowCritical: true }], Date.parse('2026-01-01T00:00:00.000Z'))[0].status, 'open');
    equal(applySecurityExceptions([finding], [{ ...exception, allowCritical: true, signature: 'a'.repeat(64) }], Date.parse('2026-01-01T00:00:00.000Z'))[0].status, 'accepted');
  });

  await test('audit/enforce/failClosed 门禁口径正确', () => {
    const finding = createSecurityFinding({ scanner: 'sast', ruleId: 'sast.eval', title: 'Dynamic evaluation', description: 'fixture', severity: 'high', confidence: 0.9, firstSeenAt: '2026-01-01T00:00:00.000Z', lastSeenAt: '2026-01-01T00:00:00.000Z' });
    equal(evaluateSecurityGate({ ...dynamicConfig.security, mode: 'audit' }, [], [finding]).verdictImpact, 'needs_review');
    equal(evaluateSecurityGate(dynamicConfig.security, [], [finding]).verdictImpact, 'blocked');
    const errorScanner = scannerResult('secrets', true, Date.now(), [], { error: 'fixture failure' });
    equal(evaluateSecurityGate(dynamicConfig.security, [errorScanner], []).verdictImpact, 'blocked');
    equal(evaluateSecurityGate({ ...dynamicConfig.security, failClosed: false }, [errorScanner], []).verdictImpact, 'needs_review');
    const missingScanner = scannerResult('dast', true, Date.now(), [], { skipped: 'not enabled' });
    equal(evaluateSecurityGate(dynamicConfig.security, [missingScanner], []).verdictImpact, 'blocked');
    const absentRequired = evaluateSecurityGate(dynamicConfig.security, [], []);
    equal(absentRequired.verdictImpact, 'blocked');
    ok(absentRequired.reasons.some((reason) => reason.includes('必需扫描缺失')));
  });

  await test('动态目标授权拒绝协议、凭据、非本机和未列名主机', () => {
    equal(authorizeSecurityTarget(dynamicConfig, 'file:///tmp/target').ok, false);
    equal(authorizeSecurityTarget(dynamicConfig, 'https://user:password@127.0.0.1/').ok, false);
    equal(authorizeSecurityTarget(dynamicConfig, 'https://example.invalid/').ok, false);
    equal(authorizeSecurityTarget({ ...dynamicConfig, security: { ...dynamicConfig.security, authorization: { ...dynamicConfig.security.authorization, allowedHosts: [] } } }, target).ok, false);
    equal(authorizeSecurityTarget(dynamicConfig, 'http://[::1]:8080/').reason?.includes('allowed_hosts'), true);
  });

  await test('证据脱敏覆盖私钥、令牌、URI 密码、URL 参数和敏感键', () => {
    const raw = '-----BEGIN PRIVATE KEY-----\nfixturePrivateMaterial\n-----END PRIVATE KEY-----\npostgres://app:fixture password@localhost/main\nhttps://user:fixtureHttpsPassword@example.invalid/private\nhttps://fixture-secret@example.invalid/private\nhttps://:fixtureEmptyUserPassword@example.invalid/private\nhttps://example.invalid/?token=fixtureTokenValue\nsk-abcdefghijklmnopqrstuvwx\nsessionId=abc\ncookie="fixture-cookie-value"\nAuthorization: Bearer abc\nSet-Cookie: session=fixtureShortCookie; Path=/\nProxy-Authorization: Basic fixtureProxyValue\nAuthorization=Bearer fixtureAssignedValue\nsession_id=fixtureSessionIdentifier\npassword="fixture\\"fixtureEscapedTail"\nprivate_key=fixture-private-value\ncredentials=fixture-credential-value';
    const redacted = redactText(raw);
    ok(!redacted.includes('fixturePrivateMaterial'));
    ok(!redacted.includes('fixture password'));
    ok(!redacted.includes('fixtureHttpsPassword'));
    ok(!redacted.includes('fixture-secret'));
    ok(!redacted.includes('fixtureEmptyUserPassword'));
    ok(!redacted.includes('fixtureTokenValue'));
    ok(!redacted.includes('sk-abcdefghijklmnopqrstuvwx'));
    ok(!redacted.includes('fixture-cookie-value'));
    ok(!redacted.includes('Bearer abc'));
    ok(!redacted.includes('fixtureShortCookie'));
    ok(!redacted.includes('fixtureProxyValue'));
    ok(!redacted.includes('fixtureAssignedValue'));
    equal(redacted.split('\n').find((line) => line.startsWith('Authorization:')), 'Authorization: <已脱敏>');
    equal(redacted.split('\n').find((line) => line.startsWith('Set-Cookie:')), 'Set-Cookie: <已脱敏>');
    ok(!redacted.includes('fixture-private-value'));
    ok(!redacted.includes('fixture-credential-value'));
    ok(!redacted.includes('sessionId=abc'));
    ok(!redacted.includes('fixtureSessionIdentifier'));
    ok(!redacted.includes('fixtureEscapedTail'));
    const escapedJson = String.raw`{\"password\":\"fixtureEscapedJsonSecret\",\"authorization\":\"fixtureEscapedAuthorizationSecret\"}`;
    const redactedEscapedJson = redactText(escapedJson);
    ok(!redactedEscapedJson.includes('fixtureEscapedJsonSecret'));
    ok(!redactedEscapedJson.includes('fixtureEscapedAuthorizationSecret'));
    const repeatedlyStringified = JSON.stringify(JSON.stringify(JSON.stringify(String.raw`{password:"fixtureRepeatedStringifySecret"}`)));
    ok(!redactText(repeatedlyStringified).includes('fixtureRepeatedStringifySecret'));
    ok(!redactText(`log=${repeatedlyStringified}`).includes('fixtureRepeatedStringifySecret'));
    deepEqual(redactObject({ password: 'fixturePassword', session_id: 'fixtureObjectSession', nested: { Authorization: 'Bearer fixtureValue', safe: 'visible' } }), { password: '<已脱敏>', session_id: '<已脱敏>', nested: { Authorization: '<已脱敏>', safe: 'visible' } });
  });

  await test('URL 数组形式敏感参数同样脱敏', () => {
    const redacted = redactText('https://example.invalid/?token[]=fixtureArrayToken&safe=visible');
    ok(!redacted.includes('fixtureArrayToken'));
    equal(redacted, 'https://example.invalid/?token[]=<已脱敏>&safe=visible');
  });

  await test('未闭合敏感赋值在输出截断后仍脱敏', () => {
    equal(redactText('password="fixtureUnclosedSecret'), 'password=<已脱敏>');
    equal(redactText("secret='fixtureUnclosedSingle"), 'secret=<已脱敏>');
  });

  await test('脱敏证据保留敏感字段变化指纹且不泄露原值', () => {
    const first = fingerprintRedactedValue({ access_token: 'fixture-alpha-secret', note: 'Authorization: Bearer fixture.alpha.value' });
    const second = fingerprintRedactedValue({ access_token: 'fixture-beta-secret', note: 'Authorization: Bearer fixture.beta.value' });
    ok(first.hash !== second.hash);
    equal(first.paths['$.access_token']?.length, 64);
    ok(first.paths['$.access_token'] !== second.paths['$.access_token']);
    ok(first.paths['$.note'] !== second.paths['$.note']);
    const serialized = JSON.stringify([first, second]);
    ok(!serialized.includes('fixture-alpha-secret'));
    ok(!serialized.includes('fixture-beta-secret'));
    ok(!serialized.includes('fixture.alpha.value'));
  });

  await test('沙箱调用不继承宿主秘密且容器参数受限', () => {
    const previous = process.env.EYEGUARD_ACCEPTANCE_SECRET;
    process.env.EYEGUARD_ACCEPTANCE_SECRET = 'host-only-fixture-secret';
    try {
      const invocation = buildSandboxInvocation(dynamicConfig, ['node', '--version'], {
        cwd: temp,
        env: { EXPLICIT_FIXTURE: 'allowed', EYEGUARD_LIBRARY_REPORT_PATH: '/output/reports/library.json' },
        outputDir: path.join(temp, 'sandbox-output'),
        ports: [8080],
      });
      equal(invocation.env.EYEGUARD_ACCEPTANCE_SECRET, undefined);
      equal(invocation.env.EXPLICIT_FIXTURE, 'allowed');
      equal(invocation.env.EYEGUARD_LIBRARY_REPORT_PATH, '/output/reports/library.json');
      const args = invocation.args.join(' ');
      ok(!args.includes('host-only-fixture-secret'));
      ok(args.includes('/workspace:ro'));
      ok(args.includes(`${path.join(temp, 'sandbox-output').replace(/\\/g, '/')}:/output:rw`));
      ok(args.includes('--cap-drop ALL'));
      ok(args.includes('no-new-privileges'));
      ok(args.includes('127.0.0.1:'));
      ok(args.includes('--user 65534:65534'));
      ok(args.includes('--env EXPLICIT_FIXTURE'));
      ok(args.includes('/tmp:rw,noexec,nosuid,size=512m'));
      ok(args.includes('/workspace/sandbox-output:rw,noexec,nosuid,size=512m'));
      const projectDir = path.join(temp, 'sandbox-project');
      assert.throws(() => buildSandboxInvocation(dynamicConfig, ['node', '--version'], { cwd: projectDir, outputDir: temp }), /输出目录不得等于或包含工作目录/);
      assert.throws(() => buildSandboxInvocation(dynamicConfig, ['node', '--version'], { cwd: projectDir, outputDir: projectDir }), /输出目录不得等于或包含工作目录/);
      assertions += 2;
      equal(safeHostEnvironment().EYEGUARD_ACCEPTANCE_SECRET, undefined);
    } finally {
      if (previous === undefined) delete process.env.EYEGUARD_ACCEPTANCE_SECRET;
      else process.env.EYEGUARD_ACCEPTANCE_SECRET = previous;
    }
  });

  await test('库安全报告映射到可写 /output 且拒绝越界路径', async () => {
    const cwd = path.join(temp, 'library-cwd');
    const outputDir = path.join(temp, 'library-output-check');
    await mkdir(cwd, { recursive: true });
    const mapped = resolveSandboxLibraryReport(cwd, path.join(cwd, 'reports', 'library-report.json'));
    equal(mapped.relativePath, path.join('reports', 'library-report.json'));
    equal(mapped.containerPath, '/output/reports/library-report.json');
    assert.throws(() => resolveSandboxLibraryReport(cwd, path.join(temp, 'outside.json')), /必须位于 cwd 内/);
    assertions += 1;
    await assert.rejects(() => executeLibraryRun(dynamicConfig, {
      kind: 'library_run', command: 'node --version', cwd: 'library-cwd', reportPath: '../outside.json',
    }, { sceneName: 'sandbox-report', sceneDir: path.join(temp, 'library-scene'), runDir: path.join(temp, 'library-run'), index: 1 }), /必须位于 cwd 内/);
    assertions += 1;
    await prepareSandboxOutputDir(outputDir);
    const mode = process.platform === 'win32' ? null : (await stat(outputDir)).mode & 0o777;
    equal(mode, process.platform === 'win32' ? null : 0o733);
    const reportPath = path.join(outputDir, mapped.relativePath);
    await mkdir(path.dirname(reportPath), { recursive: true });
    await writeFile(reportPath, JSON.stringify({ failed: 0 }), 'utf8');
    const parsed = await readLibraryReport(reportPath, Date.now() - 2000, outputDir);
    deepEqual(parsed.report, { failed: 0 });
    equal(parsed.reportError, undefined);
    const outsidePath = path.join(temp, 'library-outside-report.json');
    await writeFile(outsidePath, JSON.stringify({ secret: 'must-not-read' }), 'utf8');
    const escaped = await readLibraryReport(outsidePath, Date.now() - 2000, outputDir);
    equal(escaped.report, undefined);
    ok(escaped.reportError?.includes('越出沙箱输出目录'));
  });

  await test('宿主机执行必须显式授权', () => {
    const hostConfig = { ...dynamicConfig, security: { ...dynamicConfig.security, sandbox: { ...dynamicConfig.security.sandbox, mode: 'host', allowHostExecution: false } } };
    assert.throws(() => buildSandboxInvocation(hostConfig, ['node', '--version'], { cwd: temp }), /宿主机执行/);
    assertions += 1;
  });

  await test('沙箱按流解码跨 chunk 多字节输出', async () => {
    const script = 'process.stdout.write(Buffer.from([0xE4]));setTimeout(()=>process.stdout.write(Buffer.from([0xB8])),25);setTimeout(()=>process.stdout.write(Buffer.from([0xAD])),50);';
    const command = `"${process.execPath}" -e "${script}"`;
    const hostConfig = {
      ...dynamicConfig,
      security: {
        ...dynamicConfig.security,
        sandbox: { ...dynamicConfig.security.sandbox, mode: 'host', allowHostExecution: true, network: 'none' },
      },
    };
    const execution = await runSandboxCommand(hostConfig, command, { cwd: temp, timeoutMs: 10000 });
    equal(execution.code, 0);
    equal(execution.stdout, '中');
    equal(execution.outputTruncated, false);
  });

  await test('沙箱输出截断状态可见且外部 text 扫描器拒绝不完整报告', async () => {
    const command = `"${process.execPath}" -e "process.stdout.write('x'.repeat(4194305))"`;
    const hostConfig = {
      ...dynamicConfig,
      security: {
        ...dynamicConfig.security,
        sandbox: { ...dynamicConfig.security.sandbox, mode: 'host', allowHostExecution: true, network: 'none' },
      },
    };
    const execution = await runSandboxCommand(hostConfig, command, { cwd: temp, maxOutputBytes: 64, timeoutMs: 10000 });
    equal(execution.code, 0);
    equal(execution.outputTruncated, true);
    equal(execution.stdout.length, 64);
    const runDir = path.join(temp, 'truncated-external-run');
    const externalConfig = {
      ...hostConfig,
      security: {
        ...hostConfig.security,
        externalScanners: [{
          name: 'truncated-text', image: 'node:24-alpine', command, format: 'text',
          enabled: true, required: false, network: 'none', timeoutMs: 10000,
        }],
      },
    };
    const [outcome] = await runExternalScanners(externalConfig, { runDir, runtimeAvailable: true });
    ok(outcome.error?.includes('输出超过上限并被截断'));
    equal(outcome.findings.length, 0);
    const artifact = JSON.parse(await readFile(path.join(runDir, 'security', 'external', 'truncated-text.json'), 'utf8'));
    equal(artifact.output_truncated, true);
    equal(artifact.finding_count, 0);
  });

  await test('外部扫描器先脱敏再截断保存原始输出', async () => {
    const prefix = `src/app.js:1: high: ${'x'.repeat(100 * 1024 - 40)}`;
    const script = path.join(temp, 'redact-before-truncate.cjs');
    await writeFile(script, `process.stdout.write(${JSON.stringify(`${prefix}password="fixtureTruncatedSecret"\n`)});`, 'utf8');
    const command = `"${process.execPath}" "${script}"`;
    const hostConfig = {
      ...dynamicConfig,
      security: {
        ...dynamicConfig.security,
        sandbox: { ...dynamicConfig.security.sandbox, mode: 'host', allowHostExecution: true, network: 'none' },
      },
    };
    const runDir = path.join(temp, 'redact-before-truncate-external-run');
    const [outcome] = await runExternalScanners({
      ...hostConfig,
      security: { ...hostConfig.security, externalScanners: [{
        name: 'redact-before-truncate', image: 'node:24-alpine', command, format: 'text',
        enabled: true, required: false, network: 'none', timeoutMs: 10000,
      }] },
    }, { runDir, runtimeAvailable: true });
    equal(outcome.findings.length, 1);
    const artifact = JSON.parse(await readFile(path.join(runDir, 'security', 'external', 'redact-before-truncate.json'), 'utf8'));
    ok(!artifact.stdout.includes('fixtureTruncatedSecret'));
    ok(!artifact.stdout.includes('fixtureTru'));
    equal(artifact.output_truncated, false);
  });

  await test('静态扫描覆盖连接串且不因 matchAll 崩溃', () => {
    const inventory = { files: [{ relativePath: 'src/app.js', absolutePath: path.join(temp, 'src/app.js'), content: "const db = 'postgres://app:fixture password@localhost/main';\neval(input);" }], errors: [], truncated: false };
    const secrets = scanSecrets(inventory);
    const sast = scanSast(inventory);
    ok(secrets.findings.some((item) => item.ruleId.includes('connection')));
    ok(sast.findings.some((item) => item.ruleId.includes('eval')));
    ok(JSON.stringify([...secrets.findings, ...sast.findings]).includes('已脱敏'));
    ok(!JSON.stringify([...secrets.findings, ...sast.findings]).includes('fixture password'));
  });

  await test('SARIF 2.1.0 保留规则、位置、指纹和能力标签', () => {
    const finding = createSecurityFinding({ scanner: 'sast', ruleId: 'sast.eval', title: 'Dynamic evaluation', description: 'fixture', severity: 'high', confidence: 0.9, cwe: ['CWE-95'], file: 'src/app.js', line: 7, firstSeenAt: '2026-01-01T00:00:00.000Z', lastSeenAt: '2026-01-01T00:00:00.000Z' });
    const sarif = securityFindingsToSarif([finding]);
    equal(sarif.version, '2.1.0');
    equal(sarif.runs[0].tool.driver.rules[0].id, 'sast:sast.eval');
    equal(sarif.runs[0].results[0].locations[0].physicalLocation.region.startLine, 7);
    ok(JSON.stringify(sarif).includes(finding.fingerprint));
  });

  await test('自有 SARIF 带执行元数据并可被外置报告校验器重新消费', () => {
    const finding = createSecurityFinding({ scanner: 'sast', ruleId: 'sast.eval', title: 'Dynamic evaluation', description: 'fixture', severity: 'high', confidence: 0.9, cwe: ['CWE-95'], file: 'src/app.js', line: 7, firstSeenAt: '2026-01-01T00:00:00.000Z', lastSeenAt: '2026-01-01T00:00:00.000Z' });
    const sarif = securityFindingsToSarif([finding]);
    equal(sarif.runs[0].invocations?.[0]?.executionSuccessful, true);
    const reparsed = parseExternalReport('sarif', JSON.stringify(sarif));
    equal(reparsed.length, 1);
    ok(reparsed[0].ruleId.includes('sast.eval'), reparsed[0].ruleId);
    equal(reparsed[0].severity, 'high');
  });

  const cleanDir = await copyFixture('clean', 'clean');
  const vulnerableDir = await copyFixture('vulnerable', 'vulnerable');
  const cleanConfig = await loadConfig(path.join(cleanDir, 'eyeguard.yaml'));
  const vulnerableConfig = await loadConfig(path.join(vulnerableDir, 'eyeguard.yaml'));
  const cleanReview = await runSecurityReview(cleanConfig, { runDir: path.join(cleanDir, '.eyeguard', 'security-runs', 'clean') });
  const vulnerableReview = await runSecurityReview(vulnerableConfig, { runDir: path.join(vulnerableDir, '.eyeguard', 'security-runs', 'vulnerable') });

  await test('clean 夹具端到端零发现且门禁通过', () => {
    equal(cleanReview.status, 'checked');
    equal(cleanReview.verdictImpact, 'none');
    equal(cleanReview.summary.scannerErrors, 0);
    equal(cleanReview.summary.requiredMissing, 0);
    equal(cleanReview.findings.length, 0);
    ok(cleanReview.scanners.filter((item) => item.required).every((item) => item.status === 'pass'));
  });

  await test('vulnerable 夹具跨六类扫描发现并阻断', () => {
    const scanners = new Set(vulnerableReview.findings.map((item) => item.scanner));
    for (const scanner of ['secrets', 'sast', 'dependencies', 'licenses', 'container', 'iac']) ok(scanners.has(scanner), scanner);
    equal(vulnerableReview.verdictImpact, 'blocked');
    ok(vulnerableReview.summary.high > 0);
    ok(vulnerableReview.summary.medium > 0);
  });

  await test('安全 JSON、SARIF 与 CycloneDX SBOM 落盘且证据脱敏', async () => {
    const runDir = path.join(vulnerableDir, '.eyeguard', 'security-runs', 'vulnerable');
    const securityText = await readFile(path.join(runDir, 'security.json'), 'utf8');
    const sarif = JSON.parse(await readFile(path.join(runDir, 'security.sarif'), 'utf8'));
    const sbom = JSON.parse(await readFile(path.join(runDir, 'sbom.json'), 'utf8'));
    ok(!securityText.includes('fixturePassword123'));
    ok(!securityText.includes('sk-abcdefghijklmnopqrstuvwx'));
    equal(sarif.version, '2.1.0');
    ok(sarif.runs[0].results.length > 0);
    equal(sbom.bomFormat, 'CycloneDX');
    equal(sbom.specVersion, '1.5');
    ok(sbom.components.some((item) => item.name === 'express'));
    ok(sbom.components.every((item) => item.license === undefined || typeof item.license === 'object'));
  });

  await test('SBOM 合并同 purl 的来源、直依赖标记和许可证冲突', () => {
    const dependency = { ecosystem: 'npm', name: 'fixture', version: '1.0.0', direct: false, sourceFile: 'packages/a/package-lock.json', purl: 'pkg:npm/fixture@1.0.0', license: 'MIT' };
    const sbom = generateSbom(cleanConfig, [
      dependency,
      { ...dependency, direct: true, sourceFile: 'package-lock.json', license: 'Apache-2.0' },
      { ecosystem: 'npm', name: 'late-license', version: '1.0.0', direct: false, sourceFile: 'packages/b/package-lock.json', purl: 'pkg:npm/late-license@1.0.0' },
      { ecosystem: 'npm', name: 'late-license', version: '1.0.0', direct: false, sourceFile: 'package-lock.json', purl: 'pkg:npm/late-license@1.0.0', license: 'MIT' },
    ]);
    equal(sbom.components.length, 2);
    const component = sbom.components.find((item) => item.purl === dependency.purl);
    const sources = component.properties.filter((item) => item.name === 'eyeguard:source').map((item) => item.value).sort();
    deepEqual(sources, ['package-lock.json', 'packages/a/package-lock.json']);
    ok(component.properties.some((item) => item.name === 'eyeguard:direct' && item.value === 'true'));
    equal(component.properties.filter((item) => item.name === 'eyeguard:direct' && item.value === 'true').length, 1);
    equal(component.properties.some((item) => item.name === 'eyeguard:direct' && item.value === 'false'), false);
    ok(component.properties.some((item) => item.name === 'eyeguard:license-conflict'));
    deepEqual(sbom.components.find((item) => item.purl === 'pkg:npm/late-license@1.0.0').licenses, [{ license: { name: 'MIT' } }]);
  });

  await test('无 npm 锁文件时 dependencies、SBOM、licenses 失败闭合', async () => {
    const dir = await copyFixture('clean', 'no-lock');
    await rm(path.join(dir, 'package-lock.json'));
    await writeFile(path.join(dir, 'package.json'), JSON.stringify({ name: 'no-lock-fixture', version: '1.0.0', private: true, license: 'MIT', dependencies: { express: '4.19.1' } }), 'utf8');
    const config = await loadConfig(path.join(dir, 'eyeguard.yaml'));
    const result = await runSecurityReview(config, { runDir: path.join(dir, '.eyeguard', 'security-runs', 'no-lock') });
    equal(result.status, 'error');
    equal(result.verdictImpact, 'blocked');
    for (const id of ['dependencies', 'sbom', 'licenses']) equal(result.scanners.find((item) => item.id === id)?.status, 'error');
    equal(result.scanners.find((item) => item.id === 'dependencies')?.reason?.includes('锁文件'), true);
  });

  await test('空 npm 锁文件不能作为完整依赖清单通过', async () => {
    const dir = await copyFixture('clean', 'empty-lock');
    await writeFile(path.join(dir, 'package-lock.json'), JSON.stringify({ name: 'empty-lock-fixture', version: '1.0.0', lockfileVersion: 3, packages: {} }), 'utf8');
    const config = await loadConfig(path.join(dir, 'eyeguard.yaml'));
    const result = await runSecurityReview(config, { runDir: path.join(dir, '.eyeguard', 'security-runs', 'empty-lock') });
    equal(result.status, 'error');
    equal(result.verdictImpact, 'blocked');
    equal(result.scanners.find((item) => item.id === 'dependencies')?.status, 'error');
    ok(result.scanners.find((item) => item.id === 'dependencies')?.reason?.includes('无法解析'));
  });

  await test('npm 锁文件缺少 manifest 直接依赖时失败闭合', async () => {
    const dir = await copyFixture('clean', 'missing-direct-dependency');
    await writeFile(path.join(dir, 'package.json'), JSON.stringify({ name: 'missing-direct-fixture', version: '1.0.0', private: true, license: 'MIT', dependencies: { express: '4.19.1', 'left-pad': '1.3.0' } }), 'utf8');
    await writeFile(path.join(dir, 'package-lock.json'), JSON.stringify({ name: 'missing-direct-fixture', version: '1.0.0', lockfileVersion: 3, packages: { '': { name: 'missing-direct-fixture', version: '1.0.0' }, 'node_modules/left-pad': { version: '1.3.0', license: 'MIT' } } }), 'utf8');
    const config = await loadConfig(path.join(dir, 'eyeguard.yaml'));
    const result = await runSecurityReview(config, { runDir: path.join(dir, '.eyeguard', 'security-runs', 'missing-direct-dependency') });
    equal(result.status, 'error');
    equal(result.verdictImpact, 'blocked');
    for (const id of ['dependencies', 'sbom', 'licenses']) equal(result.scanners.find((item) => item.id === id)?.status, 'error');
    ok(result.scanners.find((item) => item.id === 'dependencies')?.reason?.includes('express'));
  });

  await test('Python 范围、URL、可编辑与未固定依赖进入清单错误', () => {
    const requirements = path.join(temp, 'requirements.in');
    const inventory = inventoryDependencies('python-fixture', {
      files: [{ relativePath: 'requirements.in', absolutePath: requirements, content: [
        'fixture-pinned==1.2.3',
        'fixture-range>=2.0',
        'fixture-url @ https://example.invalid/fixture.whl',
        '-e git+https://example.invalid/fixture.git#egg=fixture-editable',
        'fixture-unfixed',
      ].join('\n') }],
      errors: [],
      truncated: false,
    });
    equal(inventory.dependencies.some((item) => item.name === 'fixture-pinned' && item.version === '1.2.3'), true);
    equal(inventory.errors.length, 4);
    const dynamic = inventoryDependencies('pyproject-fixture', {
      files: [{ relativePath: 'pyproject.toml', absolutePath: path.join(temp, 'pyproject.toml'), content: '[project]\nname = "fixture"\ndynamic = ["dependencies"]\n' }],
      errors: [],
      truncated: false,
    });
    ok(dynamic.errors.some((error) => error.includes('dynamic dependencies')));
  });

  await test('Python 行尾哈希与带引号 optional extra 正确解析', () => {
    const source = (relativePath, content) => ({ relativePath, absolutePath: path.join(temp, relativePath), content });
    const requirements = inventoryDependencies('python-hashes', { files: [source('requirements.txt', 'fixture==1.2.3 --hash=sha256:' + 'a'.repeat(64) + ' \\\n    --hash=sha256:' + 'b'.repeat(64) + '\n')], errors: [], truncated: false });
    equal(requirements.errors.length, 0, requirements.errors.join('；'));
    equal(requirements.dependencies[0]?.name, 'fixture');
    equal(requirements.dependencies[0]?.version, '1.2.3');
    const pyproject = inventoryDependencies('python-quoted-extra', { files: [source('pyproject.toml', '[project]\nname = "fixture"\nversion = "1.0.0"\n\n[project.optional-dependencies]\n"test.extra" = ["lodash==4.17.20"]\n')], errors: [], truncated: false });
    equal(pyproject.errors.length, 0, pyproject.errors.join('；'));
    ok(pyproject.dependencies.some((item) => item.name === 'lodash' && item.version === '4.17.20' && item.direct));
  });

  await test('源码清单包含 requirements.in 且符号链接失败闭合', async () => {
    equal(isSourceFile('requirements.in'), true);
    const rootDir = path.join(temp, 'inventory-root');
    const outsideDir = path.join(temp, 'inventory-outside');
    await mkdir(rootDir, { recursive: true });
    await mkdir(outsideDir, { recursive: true });
    await writeFile(path.join(rootDir, 'requirements.in'), 'fixture==1.2.3\n', 'utf8');
    await writeFile(path.join(outsideDir, 'hidden.js'), 'eval(process.argv[2]);\n', 'utf8');
    await symlink(outsideDir, path.join(rootDir, 'linked'), process.platform === 'win32' ? 'junction' : 'dir');
    const inventory = await inventoryProject(rootDir);
    ok(inventory.files.some((file) => file.relativePath === 'requirements.in'));
    ok(inventory.errors.some((error) => error.includes('linked') && error.includes('符号链接未扫描')));
  });

  await test('yarn 与 pnpm 锁文件参与直接依赖完整性校验', () => {
    const manifest = { relativePath: 'package.json', absolutePath: path.join(temp, 'package.json'), content: JSON.stringify({ name: 'lock-fixture', version: '1.0.0', dependencies: { fixture: '1.2.3' } }) };
    const yarn = { relativePath: 'yarn.lock', absolutePath: path.join(temp, 'yarn.lock'), content: '# yarn lockfile v1\n\n"fixture@^1.2.3":\n  version "1.2.3"\n' };
    const yarnInventory = inventoryDependencies('yarn-fixture', { files: [manifest, yarn], errors: [], truncated: false });
    equal(yarnInventory.errors.length, 0);
    equal(yarnInventory.dependencies.some((item) => item.name === 'fixture' && item.version === '1.2.3' && item.direct), true);
    const missingYarn = { ...yarn, content: '# yarn lockfile v1\n\n"other@1.0.0":\n  version "1.0.0"\n' };
    const missingYarnInventory = inventoryDependencies('yarn-missing-fixture', { files: [manifest, missingYarn], errors: [], truncated: false });
    ok(missingYarnInventory.errors.some((error) => error.includes('npm 锁文件缺少直接依赖') && error.includes('fixture')));
    const pnpm = { relativePath: 'pnpm-lock.yaml', absolutePath: path.join(temp, 'pnpm-lock.yaml'), content: 'lockfileVersion: 9\npackages:\n  /fixture@1.2.3:\n    resolution: {integrity: sha512-fixture}\nimporters:\n  .:\n    dependencies:\n      fixture:\n        specifier: 1.2.3\n        version: 1.2.3\n' };
    const pnpmInventory = inventoryDependencies('pnpm-fixture', { files: [manifest, pnpm], errors: [], truncated: false });
    equal(pnpmInventory.errors.length, 0);
    equal(pnpmInventory.dependencies.some((item) => item.name === 'fixture' && item.version === '1.2.3' && item.direct), true);
    const missingPnpm = { ...pnpm, content: 'lockfileVersion: 9\npackages:\n  /other@1.0.0:\n    resolution: {integrity: sha512-other}\n' };
    const missingPnpmInventory = inventoryDependencies('pnpm-missing-fixture', { files: [manifest, missingPnpm], errors: [], truncated: false });
    ok(missingPnpmInventory.errors.some((error) => error.includes('npm 锁文件缺少直接依赖') && error.includes('fixture')));
    const yarnBerry = { ...yarn, content: '# yarn lockfile v4\n\n"fixture@npm:^1.2.3":\n  version: 1.2.3\n  resolution: "fixture@npm:1.2.3"\n' };
    const yarnBerryInventory = inventoryDependencies('yarn-berry-fixture', { files: [manifest, yarnBerry], errors: [], truncated: false });
    equal(yarnBerryInventory.errors.length, 0);
    ok(yarnBerryInventory.dependencies.some((item) => item.name === 'fixture' && item.version === '1.2.3' && item.direct));
    const peerManifest = { ...manifest, content: JSON.stringify({ name: 'peer-fixture', version: '1.0.0', dependencies: { fixture: '1.2.3' } }) };
    const pnpmPeer = { ...pnpm, content: 'lockfileVersion: 9\npackages:\n  /fixture@1.2.3(@scope/peer@2.0.0):\n    resolution: {integrity: sha512-fixture}\n' };
    const pnpmPeerInventory = inventoryDependencies('pnpm-peer-fixture', { files: [peerManifest, pnpmPeer], errors: [], truncated: false });
    equal(pnpmPeerInventory.errors.length, 0);
    ok(pnpmPeerInventory.dependencies.some((item) => item.name === 'fixture' && item.version === '1.2.3' && item.direct));
  });

  await test('monorepo 锁文件按目录匹配且不能跨目录满足依赖', () => {
    const rootManifest = { relativePath: 'package.json', absolutePath: path.join(temp, 'package.json'), content: JSON.stringify({ name: 'root-fixture', version: '1.0.0', dependencies: { 'root-only': '1.2.3' } }) };
    const childLock = { relativePath: 'packages/child/package-lock.json', absolutePath: path.join(temp, 'packages', 'child', 'package-lock.json'), content: JSON.stringify({ lockfileVersion: 3, packages: { '': { name: 'child-fixture', version: '1.0.0' }, 'node_modules/child-only': { version: '2.0.0' } } }) };
    const crossDirectory = inventoryDependencies('cross-directory', { files: [rootManifest, childLock], errors: [], truncated: false });
    ok(crossDirectory.errors.some((error) => error.includes('package.json 未附带同目录 npm 锁文件')));
    equal(crossDirectory.dependencies.some((item) => item.name === 'root-only' && item.direct), true);
    const childManifest = { relativePath: 'packages/child/package.json', absolutePath: path.join(temp, 'packages', 'child', 'package.json'), content: JSON.stringify({ name: 'child-fixture', version: '1.0.0', dependencies: { 'child-only': '2.0.0' } }) };
    const sibling = inventoryDependencies('sibling-lock', { files: [childManifest, childLock], errors: [], truncated: false });
    equal(sibling.errors.length, 0);
    ok(sibling.dependencies.some((item) => item.name === 'child-only' && item.version === '2.0.0' && item.direct));
    const nestedPoetry = { relativePath: 'packages/python/pyproject.toml', absolutePath: path.join(temp, 'packages', 'python', 'pyproject.toml'), content: '[tool.poetry]\nname = "nested"\nversion = "1.0.0"\n\n[tool.poetry.dependencies]\npython = "^3.11"\nfixture = "^1.2.3"\n' };
    const poetry = inventoryDependencies('nested-poetry', { files: [nestedPoetry], errors: [], truncated: false });
    ok(poetry.errors.some((error) => error.includes('packages/python/pyproject.toml') && error.includes('同目录 poetry.lock')));
  });

  await test('npm 与 Cargo workspace 成员复用根锁文件且继承依赖可核对', () => {
    const source = (relativePath, content) => ({ relativePath, absolutePath: path.join(temp, relativePath), content });
    const npmRoot = source('package.json', JSON.stringify({ name: 'workspace-root', version: '1.0.0', private: true, workspaces: ['packages/*'], dependencies: { 'root-only': '1.2.3' } }));
    const npmLock = (includeChild = true) => source('package-lock.json', JSON.stringify({ lockfileVersion: 3, packages: {
      '': { name: 'workspace-root', version: '1.0.0' },
      'node_modules/root-only': { version: '1.2.3' },
      ...(includeChild ? { 'node_modules/child-only': { version: '2.0.0' } } : {}),
    } }));
    const npmChild = source('packages/child/package.json', JSON.stringify({ name: 'child', version: '1.0.0', dependencies: { 'child-only': '2.0.0' } }));
    const npmWorkspace = inventoryDependencies('npm-workspace', { files: [npmRoot, npmLock(), npmChild], errors: [], truncated: false });
    equal(npmWorkspace.errors.length, 0, npmWorkspace.errors.join('；'));
    ok(npmWorkspace.dependencies.some((item) => item.name === 'child-only' && item.direct));
    const npmMissing = inventoryDependencies('npm-workspace-missing', { files: [npmRoot, npmLock(false), npmChild], errors: [], truncated: false });
    ok(npmMissing.errors.some((error) => error.includes('packages/child/package.json') && error.includes('child-only')));
    const unrelatedChild = source('tools/child/package.json', npmChild.content);
    const npmUnrelated = inventoryDependencies('npm-workspace-unrelated', { files: [npmRoot, npmLock(), unrelatedChild], errors: [], truncated: false });
    ok(npmUnrelated.errors.some((error) => error.includes('tools/child/package.json 未附带同目录 npm 锁文件')));

    const cargoRoot = source('Cargo.toml', '[workspace]\nmembers = ["crates/child"]\nresolver = "2"\n\n[workspace.dependencies]\nfixture = "^1.2.3"\n');
    const cargoChild = source('crates/child/Cargo.toml', '[package]\nname = "child"\nversion = "0.1.0"\n\n[dependencies]\nfixture = { workspace = true }\nother = "0.3.0"\n');
    const cargoLock = source('Cargo.lock', 'version = 4\n\n[[package]]\nname = "fixture"\nversion = "1.2.4"\n\n[[package]]\nname = "other"\nversion = "0.3.0"\n');
    const cargoWorkspace = inventoryDependencies('cargo-workspace', { files: [cargoRoot, cargoChild, cargoLock], errors: [], truncated: false });
    equal(cargoWorkspace.errors.length, 0, cargoWorkspace.errors.join('；'));
    ok(cargoWorkspace.dependencies.some((item) => item.name === 'fixture' && item.version === '1.2.4' && item.direct));
    ok(cargoWorkspace.dependencies.some((item) => item.name === 'other' && item.direct));
  });

  await test('npm workspace link 与 alias 绑定真实包，Cargo exclude 和模板依赖不误报', () => {
    const source = (relativePath, content) => ({ relativePath, absolutePath: path.join(temp, relativePath), content });
    const npm = inventoryDependencies('npm-workspace-links', { files: [
      source('package.json', JSON.stringify({ name: 'root', version: '1.0.0', private: true, workspaces: ['packages/*'] })),
      source('packages/child/package.json', JSON.stringify({ name: 'child', version: '1.0.0', dependencies: { root: 'workspace:*', alias: 'npm:real-package@^3.0.0' } })),
      source('packages/root/package.json', JSON.stringify({ name: 'root', version: '1.0.0' })),
      source('package-lock.json', JSON.stringify({ lockfileVersion: 3, packages: {
        '': { name: 'root', version: '1.0.0' },
        'node_modules/root': { resolved: 'packages/root', link: true },
        'packages/root': { name: 'root', version: '1.0.0' },
        'node_modules/alias': { name: 'real-package', version: '3.2.0' },
      } })),
    ], errors: [], truncated: false });
    equal(npm.errors.length, 0, npm.errors.join('；'));
    ok(npm.dependencies.some((item) => item.name === 'root' && item.version === '1.0.0' && item.direct));
    ok(npm.dependencies.some((item) => item.name === 'real-package' && item.version === '3.2.0' && item.direct));
    equal(npm.dependencies.some((item) => item.name === 'alias'), false);

    const cargo = inventoryDependencies('cargo-workspace-exclude', { files: [
      source('Cargo.toml', '[workspace]\nmembers = ["crates/*"]\nexclude = ["crates/excluded"]\n\n[workspace.dependencies]\nfixture = { package = "real-fixture", version = "^1.2.3" }\nunused = "9.9.9"\n'),
      source('crates/child/Cargo.toml', '[package]\nname = "child"\nversion = "0.1.0"\n\n[dependencies]\nfixture = { workspace = true }\n'),
      source('crates/excluded/Cargo.toml', '[package]\nname = "excluded"\nversion = "0.1.0"\n\n[dependencies]\nexcluded-only = "2.0.0"\n'),
      source('Cargo.lock', 'version = 4\n\n[[package]]\nname = "real-fixture"\nversion = "1.2.4"\n'),
      source('crates/excluded/Cargo.lock', 'version = 4\n\n[[package]]\nname = "excluded-only"\nversion = "2.0.0"\n'),
    ], errors: [], truncated: false });
    equal(cargo.errors.length, 0, cargo.errors.join('；'));
    ok(cargo.dependencies.some((item) => item.name === 'real-fixture' && item.version === '1.2.4' && item.direct));
    ok(cargo.dependencies.some((item) => item.name === 'excluded-only' && item.version === '2.0.0' && item.direct));
    equal(cargo.dependencies.some((item) => item.name === 'unused'), false);

    const automatic = inventoryDependencies('cargo-workspace-path-member', { files: [
      source('Cargo.toml', '[workspace]\nmembers = []\n\n[dependencies]\nautomatic = { path = "crates/automatic", version = "0.1.0" }\n'),
      source('crates/automatic/Cargo.toml', '[package]\nname = "automatic"\nversion = "0.1.0"\n\n[dependencies]\nautomatic-only = "2.0.0"\n'),
      source('Cargo.lock', 'version = 4\n\n[[package]]\nname = "automatic"\nversion = "0.1.0"\n\n[[package]]\nname = "automatic-only"\nversion = "2.0.0"\n'),
    ], errors: [], truncated: false });
    equal(automatic.errors.length, 0, automatic.errors.join('；'));
    ok(automatic.dependencies.some((item) => item.name === 'automatic' && item.version === '0.1.0' && item.direct));
    ok(automatic.dependencies.some((item) => item.name === 'automatic-only' && item.version === '2.0.0' && item.direct));
  });

  await test('npm v1 alias 与 file workspace 锁绑定真实包', () => {
    const source = (relativePath, content) => ({ relativePath, absolutePath: path.join(temp, relativePath), content });
    const alias = inventoryDependencies('npm-v1-alias', { files: [
      source('package.json', JSON.stringify({ name: 'root', version: '1.0.0', dependencies: { alias: 'npm:@fixture/b@1.0.0' } })),
      source('package-lock.json', JSON.stringify({ name: 'root', version: '1.0.0', lockfileVersion: 1, dependencies: {
        alias: { version: 'npm:@fixture/b@1.0.0' },
        '@fixture/b': { version: '1.0.0' },
      } })),
    ], errors: [], truncated: false });
    equal(alias.errors.length, 0, alias.errors.join('；'));
    ok(alias.dependencies.some((item) => item.name === '@fixture/b' && item.version === '1.0.0' && item.direct && item.installPath === 'node_modules/alias'));
    equal(alias.dependencies.some((item) => item.name === 'alias'), false);

    const local = inventoryDependencies('npm-v1-file-workspace', { files: [
      source('package.json', JSON.stringify({ name: 'root', version: '1.0.0', private: true, workspaces: ['packages/*'] })),
      source('packages/a/package.json', JSON.stringify({ name: 'a', version: '1.0.0', dependencies: { '@fixture/b': 'file:../b' } })),
      source('packages/b/package.json', JSON.stringify({ name: '@fixture/b', version: '1.0.0' })),
      source('package-lock.json', JSON.stringify({ name: 'root', version: '1.0.0', lockfileVersion: 1, dependencies: {
        '@fixture/b': { version: 'file:packages/b' },
      } })),
    ], errors: [], truncated: false });
    equal(local.errors.length, 0, local.errors.join('；'));
    ok(local.dependencies.some((item) => item.name === '@fixture/b' && item.version === '1.0.0' && item.direct));
  });

  await test('npm v2 传递 alias 冲突不能被静默隐藏', () => {
    const source = (relativePath, content) => ({ relativePath, absolutePath: path.join(temp, relativePath), content });
    const inventory = inventoryDependencies('npm-v2-transitive-alias-conflict', { files: [
      source('package.json', JSON.stringify({ name: 'root', version: '1.0.0', dependencies: { wrapper: '1.0.0' } })),
      source('package-lock.json', JSON.stringify({ name: 'root', version: '1.0.0', lockfileVersion: 3, packages: {
        '': { name: 'root', version: '1.0.0' },
        'node_modules/wrapper': { version: '1.0.0' },
        'node_modules/wrapper/node_modules/alias': { version: '4.17.20' },
      }, dependencies: {
        wrapper: { version: '1.0.0', dependencies: { alias: { version: 'npm:lodash@4.17.20' } } },
      } })),
    ], errors: [], truncated: false });
    ok(inventory.errors.some((error) => error.includes('安装路径冲突')));
  });

  await test('npm link 目标必须真实存在且直接依赖只校验安装路径版本', () => {
    const source = (relativePath, content) => ({ relativePath, absolutePath: path.join(temp, relativePath), content });
    const root = source('package.json', JSON.stringify({ name: 'root', version: '1.0.0', private: true, workspaces: ['packages/*'] }));
    const child = source('packages/child/package.json', JSON.stringify({ name: 'child', version: '1.0.0', dependencies: { root: 'workspace:*' } }));
    const forged = inventoryDependencies('npm-forged-link', { files: [root, child, source('package-lock.json', JSON.stringify({ lockfileVersion: 3, packages: {
      '': { name: 'root', version: '1.0.0' },
      'node_modules/root': { resolved: 'external/root', link: true },
      'external/root': { name: 'root', version: '1.0.0' },
    } }))], errors: [], truncated: false });
    ok(forged.errors.some((error) => error.includes('package-lock.json')));

    const nested = inventoryDependencies('npm-direct-resolution', { files: [
      source('package.json', JSON.stringify({ name: 'root', version: '1.0.0', dependencies: { fixture: '^4.17.20' } })),
      source('package-lock.json', JSON.stringify({ lockfileVersion: 3, packages: {
        '': { name: 'root', version: '1.0.0' },
        'node_modules/fixture': { version: '4.17.19' },
        'node_modules/wrapper/node_modules/fixture': { version: '4.17.21' },
      } })),
    ], errors: [], truncated: false });
    ok(nested.errors.some((error) => error.includes('fixture') && error.includes('不满足')));
    equal(nested.dependencies.find((item) => item.installPath === 'node_modules/fixture')?.direct, true);
    equal(nested.dependencies.find((item) => item.installPath === 'node_modules/wrapper/node_modules/fixture')?.direct, false);

    const legacyNested = inventoryDependencies('npm-legacy-nested', { files: [
      source('package.json', JSON.stringify({ name: 'legacy-root', version: '1.0.0', dependencies: { fixture: '1.2.3' } })),
      source('package-lock.json', JSON.stringify({ lockfileVersion: 1, dependencies: {
        fixture: { version: '1.2.4' },
        wrapper: { version: '1.0.0', dependencies: { fixture: { version: '1.2.3' } } },
      } })),
    ], errors: [], truncated: false });
    ok(legacyNested.errors.some((error) => error.includes('fixture') && error.includes('不满足')));
    equal(legacyNested.dependencies.find((item) => item.installPath === 'node_modules/fixture')?.direct, true);
    equal(legacyNested.dependencies.find((item) => item.installPath === 'node_modules/wrapper/node_modules/fixture')?.direct, false);

    const childLink = inventoryDependencies('npm-child-link', { files: [
      source('packages/app/package.json', JSON.stringify({ name: 'app', version: '1.0.0' })),
      source('packages/app/linked/package.json', JSON.stringify({ name: 'linked', version: '1.0.0' })),
      source('packages/app/package-lock.json', JSON.stringify({ lockfileVersion: 3, packages: {
        '': { name: 'app', version: '1.0.0' },
        'node_modules/linked': { resolved: 'linked', link: true },
        linked: { name: 'linked', version: '1.0.0' },
      } })),
    ], errors: [], truncated: false });
    equal(childLink.errors.length, 0, childLink.errors.join('；'));
    equal(childLink.dependencies.find((item) => item.name === 'linked')?.installPath, 'packages/app/node_modules/linked');
  });

  await test('依赖声明与锁文件版本及空锁交叉校验失败闭合', () => {
    const source = (relativePath, content) => ({ relativePath, absolutePath: path.join(temp, relativePath), content });
    const npm = (spec, version) => inventoryDependencies('npm-lock-consistency', { files: [
      source('package.json', JSON.stringify({ dependencies: { fixture: spec } })),
      source('package-lock.json', JSON.stringify({ lockfileVersion: 3, packages: { 'node_modules/fixture': { version } } })),
    ], errors: [], truncated: false });
    ok(npm('1.2.3', '1.2.4').errors.some((error) => error.includes('锁文件版本不满足声明')));
    equal(npm('^1.2.3', '1.2.4').errors.length, 0);
    ok(npm('^1.2.3', '2.0.0').errors.some((error) => error.includes('锁文件版本不满足声明')));
    ok(npm('workspace:*', '1.2.3').errors.some((error) => error.includes('版本约束无法核对')));
    equal(npm('1.2.3 - 2.0.0', '1.2.4').errors.length, 0);
    ok(npm('1.2.3 - 2.0.0', '1.2.3-beta.1').errors.some((error) => error.includes('锁文件版本不满足声明')));
    const cargoEmpty = inventoryDependencies('cargo-empty-lock', { files: [
      source('Cargo.toml', '[package]\nname = "fixture"\nversion = "1.0.0"\n\n[dependencies]\nfixture = "1.2.3"\n'),
      source('Cargo.lock', 'version = 4\n'),
    ], errors: [], truncated: false });
    ok(cargoEmpty.errors.some((error) => error.includes('cargo 锁文件缺少直接依赖')));
    const cargoMissingPath = inventoryDependencies('cargo-missing-path', { files: [
      source('Cargo.toml', '[package]\nname = "fixture"\nversion = "1.0.0"\n\n[dependencies]\nfoo = { path = "../missing" }\n'),
      source('Cargo.lock', 'version = 4\n\n[[package]]\nname = "foo"\nversion = "1.0.0"\n'),
    ], errors: [], truncated: false });
    ok(cargoMissingPath.errors.some((error) => error.includes('path') && error.includes('../missing')));
    equal(cargoMissingPath.dependencies.find((item) => item.name === 'foo')?.direct, false);
    const cargoInheritedMissingPath = inventoryDependencies('cargo-inherited-missing-path', { files: [
      source('Cargo.toml', '[workspace]\nmembers = ["member"]\n\n[workspace.dependencies]\nfoo = { path = "missing" }\n'),
      source('member/Cargo.toml', '[package]\nname = "member"\nversion = "0.1.0"\n\n[dependencies]\nfoo = { workspace = true }\n'),
      source('Cargo.lock', 'version = 4\n\n[[package]]\nname = "foo"\nversion = "1.0.0"\n'),
    ], errors: [], truncated: false });
    ok(cargoInheritedMissingPath.errors.some((error) => error.includes('path') && error.includes('missing')));
    equal(cargoInheritedMissingPath.dependencies.find((item) => item.name === 'foo')?.direct, false);
    const pipfileEmpty = inventoryDependencies('pipfile-empty-lock', { files: [
      source('Pipfile', '[packages]\nfixture = "==1.2.3"\n'),
      source('Pipfile.lock', JSON.stringify({ _meta: {}, default: {}, develop: {} })),
    ], errors: [], truncated: false });
    ok(pipfileEmpty.errors.some((error) => error.includes('pypi 锁文件缺少直接依赖')));
    const poetryEmpty = inventoryDependencies('poetry-empty-lock', { files: [
      source('pyproject.toml', '[project]\nname = "fixture"\nversion = "1.0.0"\n\n[tool.poetry.dependencies]\nfixture = "^1.2.3"\n'),
      source('poetry.lock', '[metadata]\nlock-version = "2.0"\n'),
    ], errors: [], truncated: false });
    equal(poetryEmpty.errors.some((error) => error.includes('pypi 锁文件缺少直接依赖')), true);
    const pyprojectComment = inventoryDependencies('pyproject-comment', { files: [
      source('pyproject.toml', '[project]\nname = "fixture"\nversion = "1.0.0"\ndependencies = [\n  "fixture==1.2.3", # "this quoted comment is not a dependency"\n]\n'),
    ], errors: [], truncated: false });
    equal(pyprojectComment.errors.length, 0, pyprojectComment.errors.join('；'));
    ok(pyprojectComment.dependencies.some((item) => item.name === 'fixture' && item.version === '1.2.3'));
    const validCargo = inventoryDependencies('cargo-valid-lock', { files: [
      source('Cargo.toml', '[package]\nname = "fixture"\nversion = "1.0.0"\n\n[dependencies]\nfixture = "^1.2.3"\n'),
      source('Cargo.lock', 'version = 4\n\n[[package]]\nname = "fixture"\nversion = "1.2.4"\n'),
    ], errors: [], truncated: false });
    equal(validCargo.errors.length, 0);
    const validPipfile = inventoryDependencies('pipfile-valid-lock', { files: [
      source('Pipfile', '[packages]\nfixture = "==1.2.3"\n'),
      source('Pipfile.lock', JSON.stringify({ _meta: {}, default: { fixture: { version: '==1.2.3' } }, develop: {} })),
    ], errors: [], truncated: false });
    equal(validPipfile.errors.length, 0);
    const validPoetry = inventoryDependencies('poetry-valid-lock', { files: [
      source('pyproject.toml', '[project]\nname = "fixture"\nversion = "1.0.0"\n\n[tool.poetry.dependencies]\nfixture = "^1.2.3"\n'),
      source('poetry.lock', '[[package]]\nname = "fixture"\nversion = "1.2.4"\n'),
    ], errors: [], truncated: false });
    equal(validPoetry.errors.length, 0);
  });

  await test('Cargo path 依赖拒绝 registry 锁项来源冒充', () => {
    const source = (relativePath, content) => ({ relativePath, absolutePath: path.join(temp, relativePath), content });
    const inventory = inventoryDependencies('cargo-path-registry-spoof', { files: [
      source('Cargo.toml', '[package]\nname = "fixture"\nversion = "1.0.0"\n\n[dependencies]\nfoo = { path = "foo" }\n'),
      source('foo/Cargo.toml', '[package]\nname = "foo"\nversion = "1.0.0"\n'),
      source('Cargo.lock', 'version = 4\n\n[[package]]\nname = "foo"\nversion = "1.0.0"\nsource = "registry+https://example.invalid/index"\n'),
    ], errors: [], truncated: false });
    ok(inventory.errors.some((error) => error.includes('path') && error.includes('来源')));
    equal(inventory.dependencies.find((item) => item.name === 'foo')?.direct, false);
  });

  await test('npm v2 同一安装路径版本冲突时失败闭合', () => {
    const source = (relativePath, content) => ({ relativePath, absolutePath: path.join(temp, relativePath), content });
    const inventory = inventoryDependencies('npm-v2-path-conflict', { files: [
      source('package.json', JSON.stringify({ name: 'path-conflict', version: '1.0.0', dependencies: { fixture: '1.0.0' } })),
      source('package-lock.json', JSON.stringify({ lockfileVersion: 2, packages: {
        '': { name: 'path-conflict', version: '1.0.0' },
        'node_modules/fixture': { version: '1.0.0' },
      }, dependencies: { fixture: { version: '2.0.0' } } })),
    ], errors: [], truncated: false });
    ok(inventory.errors.some((error) => error.includes('package-lock.json') && error.includes('冲突')));
  });

  await test('Cargo path 包继承 workspace.package 版本并拒绝错版', () => {
    const source = (relativePath, content) => ({ relativePath, absolutePath: path.join(temp, relativePath), content });
    const files = (version) => [
      source('Cargo.toml', '[workspace]\nmembers = ["member", "path-pkg"]\n\n[workspace.package]\nversion = "1.2.3"\n'),
      source('member/Cargo.toml', '[package]\nname = "member"\nversion.workspace = true\n\n[dependencies]\nfoo = { path = "../path-pkg" }\n'),
      source('path-pkg/Cargo.toml', '[package]\nname = "foo"\nversion.workspace = true\n'),
      source('Cargo.lock', `version = 4\n\n[[package]]\nname = "foo"\nversion = "${version}"\n`),
    ];
    const valid = inventoryDependencies('cargo-path-inherited-valid', { files: files('1.2.3'), errors: [], truncated: false });
    equal(valid.errors.length, 0, valid.errors.join('；'));
    equal(valid.dependencies.find((item) => item.name === 'foo')?.direct, true);
    const invalid = inventoryDependencies('cargo-path-inherited-invalid', { files: files('9.9.9'), errors: [], truncated: false });
    ok(invalid.errors.some((error) => error.includes('foo') && error.includes('path')));
    equal(invalid.dependencies.find((item) => item.name === 'foo')?.direct, false);
  });

  await test('Cargo path 依赖拒绝带引号 source 的 registry 锁项', () => {
    const source = (relativePath, content) => ({ relativePath, absolutePath: path.join(temp, relativePath), content });
    const inventory = inventoryDependencies('cargo-path-quoted-source', { files: [
      source('Cargo.toml', '[package]\nname = "fixture"\nversion = "1.0.0"\n\n[dependencies]\nfoo = { path = "foo" }\n'),
      source('foo/Cargo.toml', '[package]\nname = "foo"\nversion = "1.0.0"\n'),
      source('Cargo.lock', 'version = 4\n\n[[package]]\nname = "foo"\nversion = "1.0.0"\n"source" = "registry+https://example.invalid/index"\n'),
    ], errors: [], truncated: false });
    ok(inventory.errors.some((error) => error.includes('path') && error.includes('来源')));
    equal(inventory.dependencies.find((item) => item.name === 'foo')?.direct, false);
  });

  await test('npm v2 alias 的 packages 与 legacy 名称不误报冲突', () => {
    const source = (relativePath, content) => ({ relativePath, absolutePath: path.join(temp, relativePath), content });
    const inventory = inventoryDependencies('npm-v2-alias-identity', { files: [
      source('package.json', JSON.stringify({ name: 'alias-fixture', version: '1.0.0', dependencies: { alias: 'npm:real-package@1.0.0' } })),
      source('package-lock.json', JSON.stringify({ lockfileVersion: 2, packages: {
        '': { name: 'alias-fixture', version: '1.0.0' },
        'node_modules/alias': { name: 'real-package', version: '1.0.0' },
      }, dependencies: { alias: { version: '1.0.0' } } })),
    ], errors: [], truncated: false });
    equal(inventory.errors.length, 0, inventory.errors.join('；'));
    equal(inventory.dependencies.find((item) => item.name === 'real-package' && item.installPath === 'node_modules/alias')?.direct, true);
    equal(inventory.dependencies.some((item) => item.name === 'alias'), false);
  });

  await test('Cargo path 包未继承版本时按 0.0.0 核对', () => {
    const source = (relativePath, content) => ({ relativePath, absolutePath: path.join(temp, relativePath), content });
    const files = (version) => [
      source('Cargo.toml', '[workspace]\nmembers = ["member", "path-pkg"]\n\n[workspace.package]\nversion = "1.2.3"\n'),
      source('member/Cargo.toml', '[package]\nname = "member"\nversion = "0.1.0"\n\n[dependencies]\nfoo = { path = "../path-pkg" }\n'),
      source('path-pkg/Cargo.toml', '[package]\nname = "foo"\n'),
      source('Cargo.lock', `version = 4\n\n[[package]]\nname = "foo"\nversion = "${version}"\n`),
    ];
    const valid = inventoryDependencies('cargo-path-default-valid', { files: files('0.0.0'), errors: [], truncated: false });
    equal(valid.errors.length, 0, valid.errors.join('；'));
    const invalid = inventoryDependencies('cargo-path-default-invalid', { files: files('1.2.3'), errors: [], truncated: false });
    ok(invalid.errors.some((error) => error.includes('path') && error.includes('0.0.0')));
  });

  await test('Cargo 依赖子表纳入直接依赖完整性校验', () => {
    const source = (relativePath, content) => ({ relativePath, absolutePath: path.join(temp, relativePath), content });
    const manifest = source('Cargo.toml', '[package]\nname = "fixture"\nversion = "1.0.0"\n\n[dependencies.foo]\nversion = "1.2.3"\n\n[target.\'cfg(unix)\'.dependencies.bar]\nversion = "2.0.0"\n');
    const missing = inventoryDependencies('cargo-subtable-missing', { files: [manifest, source('Cargo.lock', 'version = 4\n')], errors: [], truncated: false });
    ok(missing.errors.some((error) => error.includes('foo')));
    ok(missing.errors.some((error) => error.includes('bar')));
    const valid = inventoryDependencies('cargo-subtable-valid', { files: [manifest, source('Cargo.lock', 'version = 4\n\n[[package]]\nname = "foo"\nversion = "1.2.4"\n\n[[package]]\nname = "bar"\nversion = "2.0.0"\n')], errors: [], truncated: false });
    equal(valid.errors.length, 0, valid.errors.join('；'));
    equal(valid.dependencies.find((item) => item.name === 'foo')?.direct, true);
    equal(valid.dependencies.find((item) => item.name === 'bar')?.direct, true);
  });

  await test('Cargo 子表 path 依赖自动纳入 workspace 成员', () => {
    const source = (relativePath, content) => ({ relativePath, absolutePath: path.join(temp, relativePath), content });
    const inventory = inventoryDependencies('cargo-subtable-path-member', { files: [
      source('Cargo.toml', '[workspace]\nmembers = []\n\n[dependencies.foo]\npath = "crates/foo"\n'),
      source('crates/foo/Cargo.toml', '[package]\nname = "foo"\nversion = "1.0.0"\n\n[dependencies]\nbar = "1.0.0"\n'),
      source('Cargo.lock', 'version = 4\n\n[[package]]\nname = "foo"\nversion = "1.0.0"\n\n[[package]]\nname = "bar"\nversion = "1.0.0"\n'),
    ], errors: [], truncated: false });
    equal(inventory.errors.length, 0, inventory.errors.join('；'));
    equal(inventory.dependencies.find((item) => item.name === 'foo')?.direct, true);
    equal(inventory.dependencies.find((item) => item.name === 'bar')?.direct, true);
  });

  await test('Cargo 三引号 source 锁项不能冒充 path 依赖', () => {
    const source = (relativePath, content) => ({ relativePath, absolutePath: path.join(temp, relativePath), content });
    const inventory = inventoryDependencies('cargo-path-multiline-source', { files: [
      source('Cargo.toml', '[package]\nname = "fixture"\nversion = "1.0.0"\n\n[dependencies]\nfoo = { path = "foo" }\n'),
      source('foo/Cargo.toml', '[package]\nname = "foo"\nversion = "1.0.0"\n'),
      source('Cargo.lock', 'version = 4\n\n[[package]]\nname = "foo"\nversion = "1.0.0"\nsource = """registry+https://example.invalid/index"""\n'),
    ], errors: [], truncated: false });
    ok(inventory.errors.some((error) => error.includes('path') && error.includes('来源')));
    equal(inventory.dependencies.find((item) => item.name === 'foo')?.direct, false);
  });

  await test('Cargo 裸版本按 caret 语义核对', () => {
    const source = (relativePath, content) => ({ relativePath, absolutePath: path.join(temp, relativePath), content });
    const inventory = (version) => inventoryDependencies(`cargo-baret-${version}`, { files: [
      source('Cargo.toml', '[package]\nname = "fixture"\nversion = "1.0.0"\n\n[dependencies]\nserde = "1.2.3"\n'),
      source('Cargo.lock', `version = 4\n\n[[package]]\nname = "serde"\nversion = "${version}"\n`),
    ], errors: [], truncated: false });
    equal(inventory('1.2.4').errors.length, 0, inventory('1.2.4').errors.join('；'));
    ok(inventory('2.0.0').errors.some((error) => error.includes('版本不满足声明')));
  });

  await test('npm 可选 peer 缺失不误报为缺少直接依赖', () => {
    const source = (relativePath, content) => ({ relativePath, absolutePath: path.join(temp, relativePath), content });
    const inventory = inventoryDependencies('npm-optional-peer', { files: [
      source('package.json', JSON.stringify({ name: 'optional-peer', version: '1.0.0', peerDependencies: { foo: '^1.0.0' }, peerDependenciesMeta: { foo: { optional: true } } })),
      source('package-lock.json', JSON.stringify({ lockfileVersion: 3, packages: { '': { name: 'optional-peer', version: '1.0.0' } } })),
    ], errors: [], truncated: false });
    equal(inventory.errors.length, 0, inventory.errors.join('；'));
    equal(inventory.dependencies.some((item) => item.name === 'foo'), false);
  });

  await test('npm peerDependencies 纳入清单且嵌套 Cargo workspace 保持独立锁', () => {
    const source = (relativePath, content) => ({ relativePath, absolutePath: path.join(temp, relativePath), content });
    const peerManifest = source('package.json', JSON.stringify({ name: 'peer-fixture', version: '1.0.0', peerDependencies: { fixture: '1.2.3' } }));
    const peerMissing = inventoryDependencies('npm-peer-missing', { files: [peerManifest], errors: [], truncated: false });
    ok(peerMissing.errors.some((error) => error.includes('未附带同目录 npm 锁文件')));
    ok(peerMissing.dependencies.some((item) => item.name === 'fixture' && item.version === '1.2.3' && item.direct));
    const peerLocked = inventoryDependencies('npm-peer-locked', { files: [peerManifest, source('package-lock.json', JSON.stringify({ lockfileVersion: 3, packages: {
      '': { name: 'peer-fixture', version: '1.0.0' },
      'node_modules/fixture': { version: '1.2.3' },
    } }))], errors: [], truncated: false });
    equal(peerLocked.errors.length, 0, peerLocked.errors.join('；'));
    ok(peerLocked.dependencies.some((item) => item.name === 'fixture' && item.direct));

    const nestedCargo = inventoryDependencies('cargo-nested-workspace', { files: [
      source('Cargo.toml', '[workspace]\nmembers = ["crates/parent"]\n\n[dependencies]\nnested-member = { path = "crates/nested/member" }\n'),
      source('crates/parent/Cargo.toml', '[package]\nname = "parent"\nversion = "0.1.0"\n'),
      source('crates/nested/Cargo.toml', '[workspace]\nmembers = ["member"]\n'),
      source('crates/nested/member/Cargo.toml', '[package]\nname = "nested-member"\nversion = "0.1.0"\n\n[dependencies]\ninner-only = "2.0.0"\n'),
      source('Cargo.lock', 'version = 4\n\n[[package]]\nname = "nested-member"\nversion = "0.1.0"\n'),
      source('crates/nested/Cargo.lock', 'version = 4\n\n[[package]]\nname = "inner-only"\nversion = "2.0.0"\n'),
    ], errors: [], truncated: false });
    equal(nestedCargo.errors.length, 0, nestedCargo.errors.join('；'));
    ok(nestedCargo.dependencies.some((item) => item.name === 'inner-only' && item.sourceFile === 'crates/nested/Cargo.lock' && item.direct));
  });

  await test('npm 同坐标重复锁条目合并许可证而非保留首条空值', () => {
    const source = (relativePath, content) => ({ relativePath, absolutePath: path.join(temp, relativePath), content });
    const inventory = inventoryDependencies('npm-duplicate-license', { files: [
      source('package.json', JSON.stringify({ name: 'duplicate-license', version: '1.0.0', dependencies: { fixture: '1.2.3' } })),
      source('package-lock.json', JSON.stringify({ lockfileVersion: 2, packages: {
        '': { name: 'duplicate-license', version: '1.0.0' },
        'node_modules/fixture': { version: '1.2.3' },
      }, dependencies: { fixture: { version: '1.2.3', license: 'MIT' } } })),
    ], errors: [], truncated: false });
    equal(inventory.errors.length, 0, inventory.errors.join('；'));
    equal(inventory.dependencies.find((item) => item.name === 'fixture')?.license, 'MIT');
    const sbom = generateSbom(cleanConfig, inventory.dependencies);
    deepEqual(sbom.components.find((item) => item.name === 'fixture').licenses, [{ license: { name: 'MIT' } }]);
  });

  await test('非法 package.json 依赖版本与次级 malformed 清单均失败闭合', () => {
    const manifest = { relativePath: 'package.json', absolutePath: path.join(temp, 'package.json'), content: JSON.stringify({ name: 'invalid-version', version: '1.0.0', dependencies: { fixture: 123 } }) };
    const lock = { relativePath: 'package-lock.json', absolutePath: path.join(temp, 'package-lock.json'), content: JSON.stringify({ lockfileVersion: 3, packages: { '': { name: 'invalid-version', version: '1.0.0' }, 'node_modules/fixture': { version: '1.2.3' } } }) };
    const invalidVersion = inventoryDependencies('invalid-version', { files: [manifest, lock], errors: [], truncated: false });
    ok(invalidVersion.errors.some((error) => error.includes('dependencies.fixture') && error.includes('版本必须是字符串')));
    const cargo = { relativePath: 'Cargo.lock', absolutePath: path.join(temp, 'Cargo.lock'), content: '[[package]\nname = "broken"\n' };
    const malformedSecondary = inventoryDependencies('malformed-secondary', { files: [manifest, lock, cargo], errors: [], truncated: false });
    equal(malformedSecondary.supported, true);
    ok(malformedSecondary.errors.some((error) => error.includes('Cargo.lock 无法解析')));
    const malformedNpm = { ...lock, content: JSON.stringify({ lockfileVersion: 3, packages: { '': { name: 'invalid-version', version: '1.0.0' }, 'node_modules/fixture': null } }) };
    const malformedNpmInventory = inventoryDependencies('malformed-npm-entry', { files: [manifest, malformedNpm], errors: [], truncated: false });
    equal(malformedNpmInventory.supported, true);
    ok(malformedNpmInventory.errors.some((error) => error.includes('package-lock.json 无法解析')));
    const inferredName = inventoryDependencies('inferred-lock-name', { files: [{ ...manifest, content: JSON.stringify({ dependencies: { fixture: '1.2.3' } }) }, { ...lock, content: JSON.stringify({ lockfileVersion: 3, packages: { 'node_modules/fixture': { version: '1.2.3' } } }) }], errors: [], truncated: false });
    equal(inferredName.errors.length, 0);
    ok(inferredName.dependencies.some((item) => item.name === 'fixture' && item.direct));
    const malformedFixtures = [
      ['poetry.lock', '[[package\nname = "broken"\n'],
      ['packages.lock.json', JSON.stringify({ version: 1, dependencies: { 'net8.0': { '': '1.0.0' } } })],
      ['composer.lock', JSON.stringify({ packages: [{ name: '', version: '1.0.0' }] })],
      ['composer.lock', JSON.stringify({ packages: [{ name: 'fixture', version: '^1.0.0' }] })],
      ['Pipfile.lock', JSON.stringify({ default: { '': { version: '==1.0.0' } }, develop: {} })],
      ['Pipfile.lock', JSON.stringify({ default: { fixture: { version: '>=1.0.0' } }, develop: {} })],
      ['packages.lock.json', JSON.stringify({ version: 1, dependencies: { 'net8.0': { fixture: '[1.0.0,)' } } })],
      ['packages.lock.json', JSON.stringify({ version: 1, dependencies: { 'net8.0': { fixture: '1.*' } } })],
      ['packages.lock.json', JSON.stringify({ version: 1, dependencies: { 'net8.0': { fixture: '1.0.0 - 2.0.0' } } })],
      ['package-lock.json', JSON.stringify({ lockfileVersion: 3, packages: { 'node_modules/fixture': { version: '*' } } })],
      ['Cargo.lock', '[[package]]\nname = "fixture"\nversion = "^1.0.0"\n'],
      ['poetry.lock', '[[package]]\nname = "fixture"\nversion = "^1.0.0"\n'],
      ['pom.xml', '<project><modelVersion>4.0.0</modelVersion>'],
      ['fixture.csproj', '<Project Sdk="Microsoft.NET.Sdk">'],
    ];
    for (const [name, content] of malformedFixtures) {
      const inventory = inventoryDependencies(`malformed-${name}`, { files: [{ relativePath: name, absolutePath: path.join(temp, name), content }], errors: [], truncated: false });
      ok(inventory.errors.some((error) => error.includes(`${name} 无法解析`)), name);
    }
  });

  await test('Go require、Maven 与 csproj 清单正确解析且未解析版本失败闭合', () => {
    const go = { relativePath: 'go.mod', absolutePath: path.join(temp, 'go.mod'), content: 'module example.com/fixture\n\ngo 1.22\n\nrequire (\n\texample.com/fixture v1.2.3\n)\n' };
    const goInventory = inventoryDependencies('go-block-fixture', { files: [go], errors: [], truncated: false });
    equal(goInventory.errors.length, 0);
    ok(goInventory.dependencies.some((item) => item.name === 'example.com/fixture' && item.version === '1.2.3'));
    const malformedGo = { ...go, content: 'module example.com/fixture\n\nrequire (\n\texample.com/fixture v1.2.3\n' };
    const malformedGoInventory = inventoryDependencies('go-malformed-fixture', { files: [malformedGo], errors: [], truncated: false });
    ok(malformedGoInventory.errors.some((error) => error.includes('go.mod 无法解析')));
    const unresolvedPom = { relativePath: 'pom.xml', absolutePath: path.join(temp, 'pom.xml'), content: '<project><dependencies><dependency><groupId>example.com</groupId><artifactId>fixture</artifactId><version>${fixture.version}</version></dependency></dependencies></project>' };
    const pomInventory = inventoryDependencies('pom-unresolved-fixture', { files: [unresolvedPom], errors: [], truncated: false });
    ok(pomInventory.errors.some((error) => error.includes('pom.xml 无法解析')));
    const unclosedPom = { ...unresolvedPom, content: '<project><dependencies><dependency><groupId>example.com</groupId><artifactId>fixture</artifactId><version>1.2.3</version></dependencies></project>' };
    const unclosedPomInventory = inventoryDependencies('pom-unclosed-fixture', { files: [unclosedPom], errors: [], truncated: false });
    ok(unclosedPomInventory.errors.some((error) => error.includes('pom.xml 无法解析')));
    const unclosedPyproject = { relativePath: 'pyproject.toml', absolutePath: path.join(temp, 'pyproject.toml'), content: '[project]\nname = "fixture"\ndependencies = ["fixture==1.2.3"\n' };
    const unclosedPyprojectInventory = inventoryDependencies('pyproject-unclosed-fixture', { files: [unclosedPyproject], errors: [], truncated: false });
    ok(unclosedPyprojectInventory.errors.some((error) => error.includes('pyproject.toml 无法解析')));
    const project = (reference) => `<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net8.0</TargetFramework></PropertyGroup><ItemGroup>${reference}</ItemGroup></Project>`;
    for (const reference of [
      '<PackageReference Version="1.2.3" Include="fixture" />',
      '<PackageReference Include="fixture"><Version>1.2.3</Version></PackageReference>',
    ]) {
      const inventory = inventoryDependencies('csproj-valid-fixture', { files: [{ relativePath: 'fixture.csproj', absolutePath: path.join(temp, 'fixture.csproj'), content: project(reference) }], errors: [], truncated: false });
      equal(inventory.errors.length, 0);
      ok(inventory.dependencies.some((item) => item.name === 'fixture' && item.version === '1.2.3'));
    }
    const unresolvedCsproj = inventoryDependencies('csproj-unresolved-fixture', { files: [{ relativePath: 'fixture.csproj', absolutePath: path.join(temp, 'fixture.csproj'), content: project('<PackageReference Include="fixture" Version="$(FixtureVersion)" />') }], errors: [], truncated: false });
    ok(unresolvedCsproj.errors.some((error) => error.includes('fixture.csproj 无法解析')));
  });

  await test('Poetry 项目缺少锁文件时失败闭合', () => {
    const pyproject = { relativePath: 'pyproject.toml', absolutePath: path.join(temp, 'pyproject.toml'), content: '[tool.poetry]\nname = "fixture"\nversion = "1.0.0"\n\n[tool.poetry.dependencies]\npython = "^3.11"\nfixture = "^1.2.3"\n' };
    const inventory = inventoryDependencies('poetry-missing-lock', { files: [pyproject], errors: [], truncated: false });
    equal(inventory.supported, true);
    ok(inventory.errors.some((error) => error.includes('poetry.lock')));
  });

  await test('合法空依赖清单不误报为解析失败', () => {
    const fixtures = [
      ['poetry.lock', '[metadata]\nlock-version = "2.0"\n'],
      ['Cargo.lock', 'version = 4\n'],
      ['go.mod', 'module example.com/fixture\n\ngo 1.22\n'],
      ['packages.lock.json', JSON.stringify({ version: 1, dependencies: {} })],
      ['composer.lock', JSON.stringify({ packages: [], 'packages-dev': [] })],
      ['Gemfile.lock', 'GEM\n  remote: https://rubygems.org/\n  specs:\n'],
      ['Pipfile.lock', JSON.stringify({ _meta: {}, default: {}, develop: {} })],
      ['Pipfile', '[requires]\npython_version = "3.11"\n'],
      ['pom.xml', '<project><modelVersion>4.0.0</modelVersion></project>'],
      ['pyproject.toml', '[project]\nname = "fixture"\nversion = "1.0.0"\n'],
      ['fixture.csproj', '<Project Sdk="Microsoft.NET.Sdk"></Project>'],
    ];
    for (const [name, content] of fixtures) {
      const inventory = inventoryDependencies(`empty-${name}`, { files: [{ relativePath: name, absolutePath: path.join(temp, name), content }], errors: [], truncated: false });
      equal(inventory.errors.length, 0, name);
      equal(inventory.supported, true, name);
    }
  });

  await test('语义化版本精确比较且无法核对时失败闭合', async () => {
    equal(versionLessThan('1.2.3-beta', '1.2.3'), true);
    equal(versionLessThan('1.2.3', '1.2.3-beta'), false);
    equal(versionLessThan('1.2.3-beta.2', '1.2.3-beta.10'), true);
    equal(versionLessThan('1.2.3-beta.9007199254740992', '1.2.3-beta.9007199254740993'), true);
    equal(versionLessThan('1.2.3-beta.9007199254740993', '1.2.3-beta.9007199254740992'), false);
    equal(versionLessThan('1.2.3+build.1', '1.2.3+build.2'), false);
    equal(versionLessThan('1.2.3beta', '1.2.3'), null);
    equal(versionLessThan('1.2.3.4', '1.2.3'), null);
    equal(versionLessThan('9007199254740992.0.0', '9007199254740993.0.0'), null);
    const inventory = inventoryDependencies('prerelease-fixture', { files: [{ relativePath: 'package-lock.json', absolutePath: path.join(temp, 'package-lock.json'), content: JSON.stringify({ lockfileVersion: 3, packages: { '': { name: 'prerelease-fixture', version: '1.0.0' }, 'node_modules/lodash': { version: '4.17.21-beta.1' } } }) }], errors: [], truncated: false });
    equal((await scanDependencies(inventory)).findings.some((item) => item.cve?.includes('CVE-2021-23337')), true);
    const multipleVersions = inventoryDependencies('multiple-versions-fixture', { files: [{ relativePath: 'package-lock.json', absolutePath: path.join(temp, 'package-lock.json'), content: JSON.stringify({ lockfileVersion: 3, packages: {
      '': { name: 'multiple-versions-fixture', version: '1.0.0' },
      'node_modules/lodash': { version: '4.17.20' },
      'node_modules/nested/node_modules/lodash': { version: '4.17.19' },
    } }) }], errors: [], truncated: false });
    const versionFindings = (await scanDependencies(multipleVersions)).findings;
    equal(versionFindings.length, 2);
    ok(versionFindings[0].fingerprint !== versionFindings[1].fingerprint);
    deepEqual(versionFindings.map((item) => item.package).sort(), ['pkg:npm/lodash@4.17.19', 'pkg:npm/lodash@4.17.20']);
    const unverifiable = inventoryDependencies('unverifiable-version-fixture', { files: [{ relativePath: 'package-lock.json', absolutePath: path.join(temp, 'package-lock.json'), content: JSON.stringify({ lockfileVersion: 3, packages: { '': { name: 'unverifiable-version-fixture', version: '1.0.0' }, 'node_modules/lodash': { version: '4.17.21beta' } } }) }], errors: [], truncated: false });
    ok((await scanDependencies(unverifiable)).error?.includes('版本无法与已修复版本'));
  });

  await test('OSV 实时漏洞源补充内置基线并映射修复版本', async () => {
    const mock = await startOsvMock({ 'lodash@4.17.20': ['GHSA-live-1111-2222', 'GHSA-live-3333-4444'] });
    try {
      const inventory = inventoryDependencies('osv-live-fixture', { files: [{ relativePath: 'package-lock.json', absolutePath: path.join(temp, 'osv-package-lock.json'), content: JSON.stringify({ lockfileVersion: 3, packages: {
        '': { name: 'osv-live-fixture', version: '1.0.0' },
        'node_modules/lodash': { version: '4.17.20' },
        'node_modules/legacy-lib': { version: '1.0.0beta' },
      } }) }], errors: [], truncated: false });
      const outcome = await scanDependencies(inventory, { mode: 'osv', endpoint: mock.endpoint, timeoutMs: 5000, maxQueries: 200 });
      equal(outcome.error, undefined);
      equal(outcome.data.database, 'osv');
      equal(outcome.data.queried, 1);
      equal(outcome.data.skipped, 1);
      equal(outcome.data.vulnerabilities, 2);
      ok(outcome.reason?.includes('OSV 实时漏洞库'));
      const liveFinding = outcome.findings.find((item) => item.ruleId === 'dependency.osv.ghsa-live-1111-2222');
      ok(liveFinding);
      equal(liveFinding.severity, 'high');
      ok(liveFinding.cve?.includes('CVE-2021-99999'));
      equal(liveFinding.package, 'pkg:npm/lodash@4.17.20');
      equal(liveFinding.file, 'package-lock.json');
      ok(liveFinding.remediation?.includes('4.17.21'));
      const baseline = outcome.findings.filter((item) => item.cve?.includes('CVE-2021-23337'));
      equal(baseline.length, 1);
      equal(baseline[0].ruleId, 'dependency.cve-2021-23337');
      equal(outcome.findings.some((item) => item.ruleId === 'dependency.osv.ghsa-live-3333-4444'), false);
    } finally {
      await mock.close();
    }
  });

  await test('OSV 源不可达时失败可见且保留内置基线', async () => {
    const inventory = inventoryDependencies('osv-down-fixture', { files: [{ relativePath: 'package-lock.json', absolutePath: path.join(temp, 'osv-down-package-lock.json'), content: JSON.stringify({ lockfileVersion: 3, packages: {
      '': { name: 'osv-down-fixture', version: '1.0.0' },
      'node_modules/lodash': { version: '4.17.20' },
    } }) }], errors: [], truncated: false });
    const outcome = await scanDependencies(inventory, { mode: 'osv', endpoint: 'http://127.0.0.1:1', timeoutMs: 1000, maxQueries: 200 });
    ok(outcome.error?.includes('OSV'));
    equal(outcome.data.failedBatches, 1);
    ok(outcome.reason?.includes('退回内置漏洞基线'));
    ok(outcome.findings.some((item) => item.cve?.includes('CVE-2021-23337')));
  });

  await test('OSV 依赖版本全部不可查询时明确回退而非静默', async () => {
    const inventory = inventoryDependencies('osv-unqueryable-fixture', { files: [{ relativePath: 'package-lock.json', absolutePath: path.join(temp, 'osv-unqueryable-package-lock.json'), content: JSON.stringify({ lockfileVersion: 3, packages: {
      '': { name: 'osv-unqueryable-fixture', version: '1.0.0' },
      'node_modules/legacy-lib': { version: '1.0.0beta' },
    } }) }], errors: [], truncated: false });
    const outcome = await scanDependencies(inventory, { mode: 'osv', endpoint: 'http://127.0.0.1:1', timeoutMs: 500, maxQueries: 200 });
    ok(outcome.error?.includes('均无法用于 OSV 实时查询'), outcome.error);
    ok(outcome.error?.includes('未经过实时漏洞库覆盖'), outcome.error);
    ok(outcome.reason?.includes('退回内置漏洞基线'));
    const empty = inventoryDependencies('osv-empty-fixture', { files: [{ relativePath: 'package-lock.json', absolutePath: path.join(temp, 'osv-empty-package-lock.json'), content: JSON.stringify({ lockfileVersion: 3, packages: {
      '': { name: 'osv-empty-fixture', version: '1.0.0' },
    } }) }], errors: [], truncated: false });
    const emptyOutcome = await scanDependencies(empty, { mode: 'osv', endpoint: 'http://127.0.0.1:1', timeoutMs: 500, maxQueries: 200 });
    equal(emptyOutcome.error, undefined);
    ok(emptyOutcome.reason?.includes('依赖清单为空'), emptyOutcome.reason);
  });

  await test('依赖漏洞库配置校验与默认离线基线', async () => {
    const osvScene = [{ name: 'smoke', actions: [{ request: { name: 'root', url: '/' } }], checks: [{ type: 'deterministic', expr: 'status === 200', description: 'root available' }] }];
    const defaults = await writeRawConfig({ project: 'osv-defaults', type: 'api', base_url: target, scenes: osvScene });
    deepEqual(defaults.security.dependencyDatabase, { mode: 'builtin', endpoint: 'https://api.osv.dev', timeoutMs: 15000, maxQueries: 200 });
    const osv = await writeRawConfig({ project: 'osv-src', type: 'api', base_url: target, scenes: osvScene, security: { dependency_database: { mode: 'osv' } } });
    equal(osv.security.dependencyDatabase.mode, 'osv');
    equal(osv.security.dependencyDatabase.endpoint, 'https://api.osv.dev');
    const custom = await writeRawConfig({ project: 'osv-custom', type: 'api', base_url: target, scenes: osvScene, security: { dependency_database: { mode: 'osv', endpoint: 'http://127.0.0.1:8123/', timeout_ms: 2500, max_queries: 25 } } });
    equal(custom.security.dependencyDatabase.endpoint, 'http://127.0.0.1:8123');
    equal(custom.security.dependencyDatabase.timeoutMs, 2500);
    equal(custom.security.dependencyDatabase.maxQueries, 25);
    const base = { project: 'osv-invalid', type: 'api', base_url: target, scenes: osvScene };
    const rejects = async (database, pattern) => {
      await assert.rejects(() => writeRawConfig({ ...base, security: { dependency_database: database } }), pattern);
      assertions += 1;
    };
    await rejects({ mode: 'trivy' }, /只支持 builtin \/ osv/);
    await rejects({ mode: 'osv', endpoint: 'not a url' }, /不是合法 URL/);
    await rejects({ mode: 'osv', endpoint: 'ftp://osv.example.com' }, /只允许无内嵌凭据的 http\/https URL/);
    await rejects({ mode: 'osv', endpoint: 'https://user:secret@osv.example.com' }, /内嵌凭据/);
    await rejects({ mode: 'osv', endpoint: 'http://osv.example.com' }, /http 协议只允许本机地址/);
    await rejects({ mode: 'osv', timeout_ms: 500 }, /timeout_ms/);
    await rejects({ mode: 'osv', max_queries: 5000 }, /max_queries/);
  });

  await test('未知许可证在 failOnUnknown 策略下失败闭合', () => {
    const config = {
      ...cleanConfig,
      security: { ...cleanConfig.security, licensePolicy: { ...cleanConfig.security.licensePolicy, failOnUnknown: true } },
    };
    const inventory = { files: [], errors: [], truncated: false };
    const dependencies = [{ ecosystem: 'npm', name: 'mystery', version: '1.0.0', sourceFile: 'package-lock.json', direct: false, purl: 'pkg:npm/mystery@1.0.0' }];
    const outcome = scanLicenses(config, inventory, dependencies);
    ok(outcome.error?.includes('未知许可证'));
    equal(outcome.findings.length, 0);
    const deniedDependency = { ...dependencies[0], name: 'copyleft-fixture', license: 'MIT AND (GPL-3.0-only OR Apache-2.0)' };
    const denied = scanLicenses(config, inventory, [deniedDependency]);
    ok(denied.findings.some((item) => item.ruleId === 'license.denied' && item.title.includes('copyleft-fixture')));
    const unbalanced = scanLicenses(config, inventory, [{ ...deniedDependency, license: '(MIT OR Apache-2.0' }]);
    ok(unbalanced.error?.includes('未知许可证'));
  });

  await test('运行 ID 使用 128 位随机后缀且安全目录拒绝符号链接', async () => {
    const ids = Array.from({ length: 128 }, () => makeRunId('security-fixture'));
    equal(ids.every((id) => /-[a-f0-9]{32}$/.test(id)), true);
    equal(new Set(ids).size, ids.length);
    const safeRoot = path.join(temp, 'safe-run-root');
    const outside = path.join(temp, 'safe-run-outside');
    await mkdir(safeRoot, { recursive: true });
    await mkdir(outside, { recursive: true });
    const linkType = process.platform === 'win32' ? 'junction' : 'dir';
    await symlink(outside, path.join(safeRoot, '.eyeguard'), linkType);
    await assert.rejects(() => createRunDirectory(safeRoot, path.join('.eyeguard', 'runs'), 'security-fixture'), /符号链接/);
    await assert.rejects(() => createRunDirectory(safeRoot, path.join('..', 'safe-run-outside'), 'security-fixture'), /越出/);
  });

  await test('无效安全例外文件触发治理错误并阻断', async () => {
    const dir = await copyFixture('clean', 'bad-exceptions');
    await mkdir(path.join(dir, '.eyeguard'), { recursive: true });
    await writeFile(path.join(dir, '.eyeguard', 'security-exceptions.json'), '{invalid', 'utf8');
    const config = await loadConfig(path.join(dir, 'eyeguard.yaml'));
    const result = await runSecurityReview(config, { runDir: path.join(dir, '.eyeguard', 'security-runs', 'bad-exceptions') });
    equal(result.scanners.find((item) => item.id === 'governance')?.status, 'error');
    equal(result.verdictImpact, 'blocked');
    ok(result.reasons.some((reason) => reason.includes('安全例外治理失败')));
  });

  await test('release 安全例外必须带有效 HMAC 签名且拒绝篡改', async () => {
    const previousKey = process.env.EYEGUARD_SECURITY_EXCEPTION_KEY;
    const key = 'acceptance-security-exception-key-32-bytes';
    const file = path.join(cleanDir, '.eyeguard', 'security-exceptions.json');
    await mkdir(path.dirname(file), { recursive: true });
    const finding = createSecurityFinding({ scanner: 'sast', ruleId: 'sast.signed', title: 'fixture', description: 'fixture', severity: 'high', confidence: 0.9 });
    const exception = {
      fingerprint: finding.fingerprint,
      reason: 'fixture approval',
      approvedBy: 'acceptance',
      approvedAt: new Date().toISOString(),
      approvalReference: 'SEC-ACCEPTANCE',
      expiresAt: '2099-01-01T00:00:00.000Z',
      allowCritical: false,
    };
    const signature = (item) => createHmac('sha256', key).update(JSON.stringify({
      version: 1,
      fingerprint: item.fingerprint,
      reason: item.reason,
      approvedBy: item.approvedBy,
      approvedAt: item.approvedAt,
      approvalReference: item.approvalReference,
      expiresAt: item.expiresAt,
      allowCritical: item.allowCritical === true,
    }), 'utf8').digest('hex');
    try {
      process.env.EYEGUARD_SECURITY_EXCEPTION_KEY = key;
      const signed = { ...exception, signature: signature(exception) };
      await writeFile(file, JSON.stringify([signed]), 'utf8');
      equal((await loadSecurityExceptions({ ...cleanConfig, profile: 'release' }, cleanDir)).length, 1);
      await writeFile(file, JSON.stringify([{ ...signed, reason: 'tampered approval' }]), 'utf8');
      await assert.rejects(() => loadSecurityExceptions({ ...cleanConfig, profile: 'release' }, cleanDir), /signature 校验失败/);
      await writeFile(file, JSON.stringify([exception]), 'utf8');
      await assert.rejects(() => loadSecurityExceptions({ ...cleanConfig, profile: 'release' }, cleanDir), /signature/);
      delete process.env.EYEGUARD_SECURITY_EXCEPTION_KEY;
      await writeFile(file, JSON.stringify([signed]), 'utf8');
      await assert.rejects(() => loadSecurityExceptions({ ...cleanConfig, profile: 'release' }, cleanDir), /EYEGUARD_SECURITY_EXCEPTION_KEY/);
    } finally {
      if (previousKey === undefined) delete process.env.EYEGUARD_SECURITY_EXCEPTION_KEY;
      else process.env.EYEGUARD_SECURITY_EXCEPTION_KEY = previousKey;
      await rm(file, { force: true });
    }
  });

  await test('必需 DAST 未启用时 requiredMissing 并阻断', async () => {
    const dir = await copyFixture('clean', 'required-dast');
    const configPath = path.join(dir, 'eyeguard.yaml');
    const text = await readFile(configPath, 'utf8');
    await writeFile(configPath, text.replace('required_scanners: [secrets, sast, dependencies, sbom, licenses, container, iac]', 'required_scanners: [secrets, sast, dependencies, sbom, licenses, container, iac, dast]'), 'utf8');
    const config = await loadConfig(configPath);
    const result = await runSecurityReview(config, { runDir: path.join(dir, '.eyeguard', 'security-runs', 'required-dast') });
    equal(result.summary.requiredMissing, 1);
    equal(result.verdictImpact, 'blocked');
  });

  await test('外部 SARIF 报告解析规则、CWE、位置与严重度', () => {
    const findings = parseExternalReport('sarif', JSON.stringify({ runs: [{ tool: { driver: { rules: [
      { id: 'fixture.rule', properties: { tags: ['CWE-95'] } },
      { id: 'fixture.default-error', defaultConfiguration: { level: 'error' } },
    ] } }, results: [
      { ruleId: 'fixture.rule', level: 'error', message: { text: 'fixture finding' }, locations: [{ physicalLocation: { artifactLocation: { uri: 'file:///src/app.js' }, region: { startLine: 9 } } }] },
      { ruleId: 'fixture.default-error', message: { text: 'inherited severity' } },
    ], invocations: [{ executionSuccessful: true }] }] }));
    equal(findings.length, 2);
    equal(findings[0].severity, 'high');
    equal(findings[1].severity, 'high');
    deepEqual(findings[0].cwe, ['CWE-95']);
    equal(findings[0].line, 9);
  });

  await test('SARIF 忽略非发现 kind、继承默认级别并保留 package 身份', () => {
    const report = { runs: [{ tool: { driver: { rules: [
      { id: 'fixture.default-error', defaultConfiguration: { level: 'error' } },
    ] } }, results: [
      { ruleId: 'fixture.default-error', kind: 'pass', message: { text: 'passed' } },
      { ruleId: 'fixture.default-error', kind: 'notApplicable', message: { text: 'not applicable' } },
      { ruleId: 'fixture.default-error', kind: 'fail', message: { text: 'failed' } },
      { ruleIndex: 0, kind: 'fail', message: { text: 'indexed failure' } },
    ], invocations: [{ executionSuccessful: true }] }] };
    const findings = parseExternalReport('sarif', JSON.stringify(report));
    equal(findings.length, 2);
    equal(findings[0].severity, 'high');
    equal(findings[1].severity, 'high');
    equal(findings[1].ruleId, 'sarif.fixture.default-error');
    assert.throws(() => parseExternalReport('sarif', JSON.stringify({ runs: [{ results: [{ kind: 'unexpected', message: { text: 'invalid' } }], invocations: [{ executionSuccessful: true }] }] })), /kind/);
    assert.throws(() => parseExternalReport('sarif', JSON.stringify({ runs: [{ tool: { driver: { rules: [{ id: 'fixture' }] } }, results: [{ ruleIndex: 2, message: { text: 'invalid' } }], invocations: [{ executionSuccessful: true }] }] })), /ruleIndex/);
    assert.throws(() => parseExternalReport('sarif', JSON.stringify({ runs: [{ tool: { driver: { rules: [{ defaultConfiguration: { level: 'note' } }] } }, results: [{ ruleIndex: 0, ruleId: 'fixture.high', level: 'high', message: { text: 'conflicting rule' } }], invocations: [{ executionSuccessful: true }] }] })), /不一致/);
    assert.throws(() => parseExternalReport('sarif', JSON.stringify({ runs: [{ tool: { driver: { rules: [{ id: 'first' }, { id: 'second' }] } }, results: [{ ruleIndex: 0, rule: { index: 1 }, message: { text: 'conflicting index' } }], invocations: [{ executionSuccessful: true }] }] })), /不一致/);
    assert.throws(() => parseExternalReport('sarif', JSON.stringify({ runs: [{ tool: { driver: { rules: [{ id: 'low', defaultConfiguration: { level: 'note' } }, { id: 'high', defaultConfiguration: { level: 'error' } }] } }, results: [{ ruleId: 'low', rule: { id: 'high' }, message: { text: 'conflicting id' } }], invocations: [{ executionSuccessful: true }] }] })), /不一致/);
    assertions += 1;
    const base = { scanner: 'external', ruleId: 'osv.fixture', title: 'fixture', description: 'fixture', severity: 'high', confidence: 0.9, file: 'package-lock.json' };
    const originals = [
      createSecurityFinding({ ...base, package: 'npm:fixture@1.0.0' }),
      createSecurityFinding({ ...base, package: 'npm:fixture@2.0.0' }),
    ];
    const sarif = securityFindingsToSarif(originals);
    sarif.runs[0].invocations = [{ executionSuccessful: true }];
    const roundtrip = parseExternalReport('sarif', JSON.stringify(sarif));
    equal(roundtrip.length, 2);
    deepEqual(roundtrip.map((item) => item.package).sort(), ['npm:fixture@1.0.0', 'npm:fixture@2.0.0']);
    ok(roundtrip[0].fingerprint !== roundtrip[1].fingerprint);
  });

  await test('外部 SARIF 不能伪造自身发现身份与例外', () => {
    const original = createSecurityFinding({
      scanner: 'dependencies', ruleId: 'dependencies.lodash', title: 'lodash 原型污染',
      description: 'fixture dependency finding', severity: 'high', confidence: 0.9,
      package: 'npm:lodash@4.17.20', url: 'https://example.invalid/Admin', method: 'GET',
    });
    const sarif = securityFindingsToSarif([original]);
    sarif.runs[0].invocations = [{ executionSuccessful: true }];
    sarif.runs[0].results[0].properties.eyeguard = { version: 1, scanner: original.scanner, ruleId: original.ruleId, title: original.title };
    const roundtrip = parseExternalReport('sarif', JSON.stringify(sarif));
    equal(roundtrip.length, 1);
    equal(roundtrip[0].scanner, 'external');
    ok(roundtrip[0].fingerprint !== original.fingerprint);
    const exception = { fingerprint: original.fingerprint, reason: 'fixture', approvedBy: 'acceptance', approvedAt: '2026-01-01T00:00:00.000Z', approvalReference: 'SEC-ACCEPTANCE', expiresAt: '2099-01-01T00:00:00.000Z' };
    deepEqual(applySecurityExceptions(roundtrip, [exception], Date.parse('2026-01-01T00:00:00.000Z')).map((item) => item.status), ['open']);
  });

  await test('外部 Semgrep、Trivy、OSV、Gitleaks、text 报告可解析', () => {
    const semgrep = parseExternalReport('semgrep', JSON.stringify({ results: [{ check_id: 'fixture.eval', path: 'src/app.js', start: { line: 3 }, extra: { message: 'fixture', severity: 'WARNING', metadata: { cwe: ['CWE-95'] } } }], errors: [] }));
    const trivy = parseExternalReport('trivy', JSON.stringify({ Results: [{ Target: 'package-lock.json', Vulnerabilities: [{ VulnerabilityID: 'CVE-2026-0001', Severity: 'CRITICAL', PkgName: 'fixture', FixedVersion: '2.0.0' }] }] }));
    const osvVulnerability = { id: 'GHSA-fixture', severity: [{ score: 4.0 }, { score: 9.8 }], affected: [{ ranges: [{ events: [{ fixed: '2.0.0' }] }] }] };
    const osv = parseExternalReport('osv', JSON.stringify({ results: [
      { package: { name: 'fixture', ecosystem: 'npm', version: '1.0.0' }, vulns: [osvVulnerability] },
      { package: { name: 'fixture', ecosystem: 'npm', version: '2.0.0' }, vulns: [osvVulnerability] },
    ] }));
    const gitleaks = parseExternalReport('gitleaks', JSON.stringify([{ RuleID: 'fixture-token', File: '/workspace/src/app.js', StartLine: 4, Secret: 'must-not-leak' }]));
    const text = parseExternalReport('text', 'src/app.js:8: high: fixture text finding');
    equal(semgrep[0].ruleId, 'semgrep.fixture.eval');
    equal(trivy[0].cve[0], 'CVE-2026-0001');
    equal(osv.length, 2);
    equal(osv[0].severity, 'critical');
    equal(osv[1].severity, 'critical');
    equal(osv[0].package, 'npm:fixture@1.0.0');
    equal(osv[1].package, 'npm:fixture@2.0.0');
    ok(osv[0].fingerprint !== osv[1].fingerprint);
    equal(gitleaks[0].severity, 'high');
    equal(gitleaks[0].file, 'src/app.js');
    ok(!JSON.stringify(gitleaks).includes('must-not-leak'));
    equal(text[0].line, 8);
  });

  await test('SARIF 重复规则 ID 拒绝静默覆盖', () => {
    const report = { runs: [{ tool: { driver: { rules: [
      { id: 'fixture.duplicate', defaultConfiguration: { level: 'note' } },
      { id: 'fixture.duplicate', defaultConfiguration: { level: 'error' } },
    ] } }, results: [{ ruleId: 'fixture.duplicate', message: { text: 'fixture' } }], invocations: [{ executionSuccessful: true }] }] };
    assert.throws(() => parseExternalReport('sarif', JSON.stringify(report)), /重复/);
    assertions += 1;
  });

  await test('Trivy 包身份保留生态避免跨包同名漏洞合并', () => {
    const report = { Results: ['npm', 'pip'].map((type) => ({
      Type: type,
      Target: type === 'npm' ? 'package-lock.json' : 'requirements.txt',
      Vulnerabilities: [{ VulnerabilityID: 'CVE-2026-0001', PkgName: 'fixture', PkgVersion: '1.0.0', Severity: 'HIGH' }],
    })) };
    const findings = parseExternalReport('trivy', JSON.stringify(report));
    equal(findings.length, 2);
    equal(findings[0].package, 'npm:fixture@1.0.0');
    equal(findings[1].package, 'pip:fixture@1.0.0');
    ok(findings[0].fingerprint !== findings[1].fingerprint);
    equal(mergeSecurityFindings(findings).length, 2);
  });

  await test('Trivy 使用 PURL 生态区分同名包', () => {
    const report = { Results: ['npm', 'pypi'].map((ecosystem) => ({
      Target: 'shared.lock',
      Vulnerabilities: [{
        VulnerabilityID: 'CVE-2026-0002', PkgName: 'fixture', PkgVersion: '1.0.0', Severity: 'HIGH',
        PkgIdentifier: { PURL: `pkg:${ecosystem}/fixture@1.0.0` },
      }],
    })) };
    const findings = parseExternalReport('trivy', JSON.stringify(report));
    deepEqual(findings.map((item) => item.package), ['npm:fixture@1.0.0', 'pypi:fixture@1.0.0']);
    equal(mergeSecurityFindings(findings).length, 2);
  });

  await test('SARIF 超长规则 ID 截断后仍保持不同指纹', () => {
    const location = [{ physicalLocation: { artifactLocation: { uri: 'src/app.js' }, region: { startLine: 1 } } }];
    const report = { runs: [{ results: [
      { ruleId: 'R'.repeat(294), message: { text: 'fixture' }, locations: location },
      { ruleId: `${'R'.repeat(294)}X`, message: { text: 'fixture' }, locations: location },
    ], invocations: [{ executionSuccessful: true }] }] };
    const findings = parseExternalReport('sarif', JSON.stringify(report));
    equal(findings.length, 2);
    ok(findings[0].ruleId !== findings[1].ruleId);
    equal(mergeSecurityFindings(findings).length, 2);
  });

  await test('所有外部报告超长规则 ID 截断后保持不同指纹', () => {
    const first = 'R'.repeat(296) + 'A';
    const second = 'R'.repeat(296) + 'B';
    const reports = [
      ['semgrep', { results: [first, second].map((check_id) => ({ check_id, path: 'src/app.js', start: { line: 1 }, extra: { message: 'fixture' } })), errors: [] }],
      ['trivy', { Results: [{ Vulnerabilities: [first, second].map((VulnerabilityID) => ({ VulnerabilityID, PkgName: 'fixture', Severity: 'HIGH' })) }] }],
      ['osv', { results: [{ package: { name: 'fixture', ecosystem: 'npm' }, vulns: [first, second].map((id) => ({ id })) }] }],
      ['gitleaks', [first, second].map((RuleID) => ({ RuleID, File: 'src/app.js', StartLine: 1 }))],
      ['text', `src/app.js:1: high: ${first}\nsrc/app.js:1: high: ${second}`],
    ];
    for (const [format, report] of reports) {
      const content = format === 'text' ? report : JSON.stringify(report);
      const findings = parseExternalReport(format, content);
      equal(findings.length, 2, format);
      ok(findings[0].ruleId !== findings[1].ruleId, format);
      equal(mergeSecurityFindings(findings).length, 2, format);
    }
  });

  await test('Trivy Maven PURL 保留 group 避免同名包合并', () => {
    const report = { Results: [{ Target: 'pom.xml', Vulnerabilities: ['org.a', 'org.b'].map((group) => ({
      VulnerabilityID: 'CVE-2026-0003', PkgName: 'core', PkgVersion: '1.0.0', Severity: 'HIGH',
      PkgIdentifier: { PURL: `pkg:maven/${group}/core@1.0.0` },
    })) }] };
    const findings = parseExternalReport('trivy', JSON.stringify(report));
    deepEqual(findings.map((item) => item.package), ['maven:org.a:core@1.0.0', 'maven:org.b:core@1.0.0']);
    equal(mergeSecurityFindings(findings).length, 2);
  });

  await test('外部报告规范化规则 ID 不能反向构造碰撞', () => {
    const location = [{ physicalLocation: { artifactLocation: { uri: 'src/app.js' }, region: { startLine: 1 } } }];
    const original = 'R'.repeat(294) + 'X';
    const first = parseExternalReport('sarif', JSON.stringify({ runs: [{ results: [
      { ruleId: original, message: { text: 'fixture' }, locations: location },
    ], invocations: [{ executionSuccessful: true }] }] }))[0];
    const normalized = first.ruleId.replace(/^sarif\./, '');
    const findings = parseExternalReport('sarif', JSON.stringify({ runs: [{ results: [
      { ruleId: original, message: { text: 'fixture' }, locations: location },
      { ruleId: normalized, message: { text: 'fixture' }, locations: location },
    ], invocations: [{ executionSuccessful: true }] }] }));
    equal(findings.length, 2);
    ok(findings[0].ruleId !== findings[1].ruleId);
    equal(mergeSecurityFindings(findings).length, 2);
  });

  await test('SARIF 解析中断时保留已完成的部分发现', () => {
    const report = { runs: [{ results: [
      { ruleId: 'partial-first', level: 'warning', message: { text: 'first finding' } },
      { ruleId: 'partial-second', kind: 'unsupported-kind', message: { text: 'second finding' } },
    ], invocations: [{ executionSuccessful: true }] }] };
    let caught;
    try {
      parseExternalReport('sarif', JSON.stringify(report));
    } catch (error) {
      caught = error;
    }
    ok(caught instanceof Error, '应当抛出解析错误');
    equal(caught?.findings?.length, 1);
    equal(caught?.findings?.[0]?.ruleId, 'sarif.partial-first');
  });

  await test('外部报告超过 5000 条发现时失败闭合而非静默截断', () => {
    const many = (value) => Array.from({ length: 5001 }, () => value);
    const reports = [
      ['sarif', { runs: [{ results: many({ ruleId: 'fixture', message: { text: 'fixture' } }), invocations: [{ executionSuccessful: true }] }] }],
      ['semgrep', { results: many({ check_id: 'fixture', extra: { message: 'fixture', severity: 'WARNING' } }), errors: [] }],
      ['trivy', { Results: [{ Vulnerabilities: many({ VulnerabilityID: 'CVE-2026-0001', Severity: 'HIGH' }) }] }],
      ['osv', { results: [{ package: { name: 'fixture' }, vulns: many({ id: 'GHSA-fixture' }) }] }],
      ['gitleaks', many({ RuleID: 'fixture-token' })],
    ];
    for (const [format, report] of reports) {
      assert.throws(() => parseExternalReport(format, JSON.stringify(report)), /超过 5000 条/, format);
      assertions += 1;
    }
    assert.throws(() => parseExternalReport('text', Array(5001).fill('src/app.js:1: high: fixture').join('\n')), /超过 5000 条/);
    assertions += 1;
  });

  await test('外部报告 malformed 条目必须失败闭合而非静默跳过', () => {
    const reports = [
      ['sarif', { runs: [{ results: [null], invocations: [{ executionSuccessful: true }] }] }],
      ['sarif', { runs: [{ results: [], invocations: [{ executionSuccessful: true, toolExecutionNotifications: [null] }] }] }],
      ['semgrep', { results: [], errors: [null] }],
      ['trivy', { Results: [42] }],
      ['osv', { results: [null] }],
      ['gitleaks', [false]],
    ];
    for (const [format, report] of reports) {
      assert.throws(() => parseExternalReport(format, JSON.stringify(report)), /必须是对象/, format);
      assertions += 1;
    }
  });

  await test('外置报告拒绝缺失包名、无效 CVSS 与不可解析文本行', () => {
    assert.throws(() => parseExternalReport('osv', JSON.stringify({ results: [{ package: {}, vulns: [] }] })), /非空 name/);
    assert.throws(() => parseExternalReport('osv', JSON.stringify({ results: [{ package: { name: 'fixture' }, vulns: [{ id: 'OSV-BAD-VECTOR', severity: [{ score: 'CVSS:3.1/AV:N/AC:L/PR:H/UI:N/S:U/C:H/I:H/A:H:extra' }] }] }] })), /无法解析的 CVSS/);
    assert.throws(() => parseExternalReport('osv', JSON.stringify({ results: [{ package: { name: 'fixture' }, vulns: [{ id: 'OSV-BAD-SCORE', severity: [{ score: 11 }] }] }] })), /无法解析的 CVSS/);
    assert.throws(() => parseExternalReport('osv', JSON.stringify({ results: [{ package: { name: 'fixture' }, vulns: [{ id: 'OSV-BAD-SEVERITY', severity: 'high' }] }] })), /severity 必须是数组/);
    assert.throws(() => parseExternalReport('text', 'scanner started\nsrc/app.js:1: high: fixture'), /不完整报告/);
    assertions += 5;
  });

  await test('OSV 数字字符串与 CVSS 向量按正确严重度解析', () => {
    const findings = parseExternalReport('osv', JSON.stringify({ results: [{ package: { name: 'fixture', ecosystem: 'npm' }, vulns: [
      { id: 'OSV-NUMERIC', severity: [{ score: '7.5' }] },
      { id: 'OSV-VECTOR', severity: [{ type: 'CVSS_V3', score: 'CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:H/A:H' }] },
      { id: 'OSV-V3-HIGH-PR', severity: [{ type: 'CVSS_V3', score: 'CVSS:3.1/AV:N/AC:L/PR:H/UI:N/S:U/C:H/I:H/A:H' }] },
      { id: 'OSV-V4-CRITICAL', severity: [{ type: 'CVSS_V4', score: 'CVSS:4.0/AV:N/AC:L/AT:N/PR:N/UI:N/VC:H/VI:H/VA:H/SC:N/SI:N/SA:N' }] },
      { id: 'OSV-V4-HIGH', severity: [{ type: 'CVSS_V4', score: 'CVSS:4.0/AV:L/AC:L/AT:P/PR:N/UI:N/VC:H/VI:H/VA:L/SC:N/SI:N/SA:N' }] },
      { id: 'OSV-V4-NONE', severity: [{ type: 'CVSS_V4', score: 'CVSS:4.0/AV:N/AC:L/AT:N/PR:N/UI:N/VC:N/VI:N/VA:N/SC:N/SI:N/SA:N' }] },
    ] }] }));
    equal(findings.length, 6);
    equal(findings[0].severity, 'high');
    equal(findings[1].severity, 'critical');
    equal(findings[2].severity, 'high');
    equal(findings[3].severity, 'critical');
    equal(findings[4].severity, 'high');
    equal(findings[5].severity, 'info');
    equal(parseCvssScore('CVSS:3.1/AV:N/AC:L/PR:H/UI:N/S:U/C:H/I:H/A:H'), 7.2);
    equal(parseCvssScore('CVSS:4.0/AV:N:bad/AC:L/AT:N/PR:N/UI:N/VC:H/VI:H/VA:H/SC:N/SI:N/SA:N'), undefined);
  });

  await test('CVSS v2 按官方公式评分且零影响返回有效零分', () => {
    equal(parseCvssScore('CVSS:2.0/AV:N/AC:L/Au:N/C:N/I:N/A:N'), 0);
    equal(parseCvssScore('CVSS:2.0/AV:N/AC:L/Au:N/C:P/I:P/A:P'), 7.5);
    equal(parseCvssScore('CVSS:2.0/AV:N/AC:L/Au:N/C:C/I:C/A:C'), 10);
    equal(parseCvssScore('CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:H/A:H'), 9.8);
  });

  await test('OSV 2.3.2 packages 报告解析漏洞、CWE 与依赖证据', () => {
    const findings = parseExternalReport('osv', JSON.stringify({ results: [{
      source: { path: '/workspace/package-lock.json', type: 'lockfile' },
      packages: [{
        package: { name: 'lodash', version: '4.17.20', ecosystem: 'npm' },
        groups: [{ ids: ['GHSA-fixture'], aliases: ['CVE-2021-23337'], max_severity: '7.2' }],
        vulnerabilities: [{
          id: 'GHSA-fixture', aliases: ['CVE-2021-23337'], summary: 'fixture command injection',
          database_specific: { cwe_ids: ['CWE-77', 'CWE-94'] },
          affected: [{ ranges: [{ events: [{ fixed: '4.17.21' }] }] }],
        }],
      }],
    }] }));
    equal(findings.length, 1);
    equal(findings[0].ruleId, 'osv.GHSA-fixture');
    equal(findings[0].severity, 'high');
    deepEqual(findings[0].cwe, ['CWE-77', 'CWE-94']);
    deepEqual(findings[0].cve, ['CVE-2021-23337']);
    equal(findings[0].evidence, 'npm lodash@4.17.20');
    ok(findings[0].remediation?.includes('4.17.21'));
  });

  await test('外部扫描器 signal 退出不凭 stdout 判成功', () => {
    equal(isExternalExitAcceptable(0, ''), true);
    equal(isExternalExitAcceptable(1, '{"results":[]}', 'osv', 0), false);
    equal(isExternalExitAcceptable(1, '{"results":[{"vulns":[{"id":"fixture"}]}]}', 'osv', 1), true);
    equal(isExternalExitAcceptable(1, '[{"RuleID":"fixture"}]', 'gitleaks', 1), true);
    equal(isExternalExitAcceptable(1, '{"Results":[]}', 'trivy', 1), false);
    equal(isExternalExitAcceptable(1, '{"runs":[{"results":[{"ruleId":"fixture"}]}]}', 'sarif', 1), true);
    equal(isExternalExitAcceptable(1, '{"runs":[{"results":[{"ruleId":"fixture"}]}]}', 'sarif', 0), false);
    equal(isExternalExitAcceptable(1, '{"results":[],"errors":[]}', 'semgrep', 0), false);
    equal(isExternalExitAcceptable(1, '{"results":[{"check_id":"fixture"}],"errors":[]}', 'semgrep', 1), true);
    equal(isExternalExitAcceptable(1, ''), false);
    equal(isExternalExitAcceptable(null, '{"results":[]}'), false);
  });

  await test('外部报告缺少完成元数据或执行失败时拒绝解析', () => {
    assert.throws(() => parseExternalReport('sarif', JSON.stringify({ runs: [{ results: [] }] })), /完成|executionSuccessful/i);
    assert.throws(() => parseExternalReport('sarif', JSON.stringify({ runs: [{ results: [], invocations: [{ executionSuccessful: false }] }] })), /完成|executionSuccessful/i);
    assert.throws(() => parseExternalReport('semgrep', JSON.stringify({ results: [] })), /完成|errors/i);
    assert.throws(() => parseExternalReport('semgrep', JSON.stringify({ results: [], errors: [{ message: 'timeout' }] })), /错误|完成|errors/i);
    assert.throws(() => parseExternalReport('trivy', JSON.stringify({})), /完成|Results/i);
  });

  await test('禁用的必需外部扫描器仍产生错误并阻断，禁用的可选扫描器保持可见', async () => {
    const config = {
      ...cleanConfig,
      security: {
        ...cleanConfig.security,
        externalScanners: [
          { name: 'disabled-required', enabled: false, required: true, image: 'node:24-alpine', command: ['node', '--version'], format: 'text' },
          { name: 'enabled-optional', enabled: true, required: false, image: 'node:24-alpine', command: ['node', '--version'], format: 'text' },
          { name: 'disabled-optional', enabled: false, required: false, image: 'node:24-alpine', command: ['node', '--version'], format: 'text' },
        ],
      },
    };
    const result = await runSecurityReview(config, { runDir: path.join(temp, 'external-required-runs', 'disabled') });
    const disabled = result.scanners.find((item) => item.id === 'external:disabled-required');
    equal(disabled?.status, 'error');
    equal(disabled?.required, true);
    ok(disabled?.reason?.includes('已禁用'));
    ok(result.summary.requiredMissing >= 1);
    equal(result.verdictImpact, 'blocked');
    const skipped = result.scanners.find((item) => item.id === 'external:disabled-optional');
    equal(skipped?.status, 'skipped');
    equal(skipped?.required, false);
    ok(skipped?.reason?.includes('已禁用'));
    const outcomes = await runExternalScanners(config, { runDir: path.join(temp, 'external-required-runs', 'direct'), runtimeAvailable: false, runtimeReason: 'fixture runtime unavailable' });
    equal(outcomes.length, 3);
    ok(outcomes[0].error?.includes('已禁用'));
    equal(outcomes[2].error, undefined);
    ok(outcomes[2].skipped?.includes('已禁用'));
  });

  await test('外部扫描器可从 /output 报告文件解析并接受发现退出码', async () => {
    const runDir = path.join(temp, 'external-report-runs');
    const reportFile = path.join(runDir, 'security', 'external', 'fixture-output', 'report.json');
    const report = JSON.stringify([{ RuleID: 'fixture-token', File: 'fixture.js', StartLine: 4, Secret: 'must-not-leak' }]);
    const config = {
      ...cleanConfig,
      security: {
        ...cleanConfig.security,
        sandbox: { ...cleanConfig.security.sandbox, mode: 'host', allowHostExecution: true },
        externalScanners: [{
          name: 'fixture', enabled: true, required: true, image: 'node:24-alpine',
          command: ['node', '-e', `require('node:fs').writeFileSync(${JSON.stringify(reportFile)}, ${JSON.stringify(report)}); process.exit(1)`],
          format: 'gitleaks', reportPath: '/output/report.json',
        }],
      },
    };
    const outcomes = await runExternalScanners(config, { runDir, runtimeAvailable: true });
    equal(outcomes.length, 1);
    equal(outcomes[0].error, undefined);
    equal(outcomes[0].findings.length, 1);
    equal(await readFile(reportFile, 'utf8'), report);
  });

  await test('外部扫描器输出解析失败时保留部分发现并披露', async () => {
    const runDir = path.join(temp, 'external-partial-runs');
    const reportFile = path.join(runDir, 'security', 'external', 'fixture-output', 'report.json');
    const report = JSON.stringify({ runs: [{ results: [
      { ruleId: 'partial-first', level: 'error', message: { text: 'first finding' }, locations: [{ physicalLocation: { artifactLocation: { uri: 'src/partial.js' }, region: { startLine: 3 } } }] },
      { ruleId: 'partial-second', kind: 'unsupported-kind', message: { text: 'second finding' } },
    ], invocations: [{ executionSuccessful: true }] }] });
    const config = {
      ...cleanConfig,
      security: {
        ...cleanConfig.security,
        sandbox: { ...cleanConfig.security.sandbox, mode: 'host', allowHostExecution: true },
        externalScanners: [{
          name: 'fixture', enabled: true, required: true, image: 'node:24-alpine',
          command: ['node', '-e', `require('node:fs').writeFileSync(${JSON.stringify(reportFile)}, ${JSON.stringify(report)}); process.exit(1)`],
          format: 'sarif', reportPath: '/output/report.json',
        }],
      },
    };
    const outcomes = await runExternalScanners(config, { runDir, runtimeAvailable: true });
    equal(outcomes.length, 1);
    ok(outcomes[0].error?.includes('已保留 1 项部分发现'), outcomes[0].error);
    equal(outcomes[0].findings.length, 1);
    equal(outcomes[0].findings[0].ruleId, 'sarif.partial-first');
    const artifact = JSON.parse(await readFile(path.join(runDir, 'security', 'external', 'fixture.json'), 'utf8'));
    equal(artifact.finding_count, 1);
    equal(artifact.findings.length, 1);
  });

  await test('外部扫描器报告拒绝符号链接越界', async () => {
    const runDir = path.join(temp, 'external-link-runs');
    const outsideDir = path.join(temp, 'external-link-outside');
    const reportFile = path.join(runDir, 'security', 'external', 'fixture-output', 'reports', 'report.json');
    await mkdir(outsideDir, { recursive: true });
    await writeFile(path.join(outsideDir, 'report.json'), '[{"RuleID":"outside"}]', 'utf8');
    const linkType = process.platform === 'win32' ? 'junction' : 'dir';
    const config = {
      ...cleanConfig,
      security: {
        ...cleanConfig.security,
        sandbox: { ...cleanConfig.security.sandbox, mode: 'host', allowHostExecution: true },
        externalScanners: [{
          name: 'fixture', enabled: true, required: true, image: 'node:24-alpine',
          command: ['node', '-e', `require('node:fs').symlinkSync(${JSON.stringify(outsideDir)}, ${JSON.stringify(path.dirname(reportFile))}, ${JSON.stringify(linkType)})`],
          format: 'gitleaks', reportPath: '/output/reports/report.json',
        }],
      },
    };
    const outcomes = await runExternalScanners(config, { runDir, runtimeAvailable: true });
    equal(outcomes.length, 1);
    ok(outcomes[0].error?.includes('越出沙箱输出目录'));
    equal(outcomes[0].findings.length, 0);
  });

  const budget = createSecurityRequestBudget();
  const dast = await scanDast(dynamicConfig, `${target}search?q=seed`, budget);
  const dynamicIds = dast.findings.map((item) => item.ruleId);

  await test('DAST 检测浏览器安全头与 Cookie 属性缺失', () => {
    for (const id of ['dast.header.csp-missing', 'dast.header.cookie-httponly-missing', 'dast.header.cookie-samesite-none-insecure']) ok(dynamicIds.includes(id), id);
  });
  await test('DAST 检测反射凭据 CORS、null Origin 与 TRACE', () => {
    for (const id of ['dast.cors.origin-reflection', 'dast.cors.null-origin-credentials', 'dast.method.trace-enabled']) ok(dynamicIds.includes(id), id);
  });
  await test('DAST 检测匿名受保护路径与跨用户 IDOR', () => {
    for (const id of ['dast.authz.protected-path-anonymous', 'dast.authz.idor-read']) ok(dynamicIds.includes(id), id);
  });
  await test('DAST 检测 SQL、XSS、命令与路径穿越 canary', () => {
    for (const id of ['dast.injection.sql-error', 'dast.xss.reflection', 'dast.injection.command', 'dast.path-traversal']) ok(dynamicIds.includes(id), id);
  });
  await test('命令 canary 原样反射不产生 critical 误报', () => {
    const reflect = { ...dynamicConfig, security: { ...dynamicConfig.security, dast: { ...dynamicConfig.security.dast, active: true, protectedPaths: [], objects: [], ssrfCallbackUrl: undefined, upload: { ...dynamicConfig.security.dast.upload, enabled: false } } } };
    const result = scanDast(reflect, `${target}reflect?q=seed`, createSecurityRequestBudget());
    return result.then((scan) => equal(scan.findings.some((item) => item.ruleId === 'dast.injection.command'), false));
  });
  await test('SSRF 只派发回调且不声称已确认漏洞', () => {
    ok(dynamicIds.includes('dast.ssrf.callback-dispatched'));
    equal(stats.callback.length, 0);
  });
  await test('上传测试使用允许列表之外的无害 canary', () => ok(dynamicIds.includes('dast.upload.unrestricted')));
  const fuzz = await scanFuzz(dynamicConfig, target, budget);
  await test('有界模糊测试检测服务端错误与堆栈泄露', () => {
    ok(fuzz.findings.some((item) => item.ruleId === 'fuzz.server-error'));
    ok(fuzz.findings.some((item) => item.ruleId === 'fuzz.stack-trace-disclosure'));
    equal(stats.fuzz, 20);
  });

  await test('容器 DAST 改写回环目标与 SSRF 回调并保留授权主机', () => {
    const docker = rewriteTargetForContainer('http://127.0.0.1:8080/search?q=1', 'docker');
    equal(docker.connectTarget, 'http://host.docker.internal:8080/search?q=1');
    deepEqual(docker.extraHosts, ['host.docker.internal:host-gateway']);
    const remote = rewriteTargetForContainer('https://example.test/app', 'docker');
    equal(remote.connectTarget, 'https://example.test/app');
    equal(remote.aliasHost, null);
    const podman = rewriteTargetForContainer('http://localhost:9000/', 'podman');
    equal(podman.connectTarget, 'http://host.containers.internal:9000/');
    deepEqual(podman.extraHosts, []);
    const { job } = buildContainerDastJob(dynamicConfig, `${target}search?q=seed`, 'dast', createSecurityRequestBudget());
    ok(job.connectTarget.startsWith('http://host.docker.internal:'));
    equal(job.target, `${target}search?q=seed`);
    ok(job.authorization.allowedHosts.includes('host.docker.internal'));
    equal(job.authorization.allowProduction, true);
    ok(job.dast.ssrfCallbackUrl.startsWith('http://host.docker.internal:'));
    equal(job.dast.objects[0].path, '/objects/{id}');
    equal(job.dast.identities[1].headers['x-identity'], 'other');
  });

  await test('容器 DAST worker 在宿主直跑时与内联扫描结果一致', async () => {
    const workerRoot = path.join(temp, 'dast-worker');
    await mkdir(path.join(workerRoot, 'security'), { recursive: true });
    for (const name of await readdir(path.join(root, 'dist', 'security'))) {
      if (name.endsWith('.js')) {
        await cp(path.join(root, 'dist', 'security', name), path.join(workerRoot, 'security', name));
      }
    }
    await cp(path.join(root, 'dist', 'util.js'), path.join(workerRoot, 'util.js'));
    await writeFile(path.join(workerRoot, 'package.json'), '{"type":"module"}\n', 'utf8');
    const hostConfig = {
      ...dynamicConfig,
      security: { ...dynamicConfig.security, sandbox: { ...dynamicConfig.security.sandbox, mode: 'host', allowHostExecution: true } },
    };
    const { job } = buildContainerDastJob(hostConfig, `${target}search?q=seed`, 'dast', createSecurityRequestBudget());
    const jobPath = path.join(workerRoot, 'job.json');
    const resultPath = path.join(workerRoot, 'result.json');
    await writeFile(jobPath, `${JSON.stringify(job)}\n`, 'utf8');
    await execFileAsync(process.execPath, [path.join(workerRoot, 'security', 'dynamic-worker.js'), jobPath, resultPath], { timeout: 120000 });
    const result = JSON.parse(await readFile(resultPath, 'utf8'));
    equal(result.ok, true, JSON.stringify(result));
    ok(result.requests > 0);
    for (const id of ['dast.header.csp-missing', 'dast.cors.origin-reflection', 'dast.authz.idor-read',
      'dast.injection.sql-error', 'dast.xss.reflection', 'dast.injection.command', 'dast.path-traversal',
      'dast.upload.unrestricted', 'dast.ssrf.callback-dispatched']) {
      ok(result.findings.some((item) => item.ruleId === id), id);
    }
    const denied = { ...job, target: `${target}`, authorization: { ...job.authorization, allowedHosts: ['missing.test'] } };
    await writeFile(jobPath, `${JSON.stringify(denied)}\n`, 'utf8');
    await execFileAsync(process.execPath, [path.join(workerRoot, 'security', 'dynamic-worker.js'), jobPath, resultPath], { timeout: 120000 });
    const refused = JSON.parse(await readFile(resultPath, 'utf8'));
    equal(refused.ok, false);
    ok(/allowed_hosts/.test(refused.error), refused.error);
  });

  await test('动态客户端拒绝重定向与跨源路径', async () => {
    const client = createSecurityClient(dynamicConfig, target, createSecurityRequestBudget());
    await assert.rejects(() => client('/redirect'), /重定向|redirect|fetch/i);
    const before = stats.requests;
    await assert.rejects(() => client('https://example.invalid/'), /授权目标源/);
    equal(stats.requests, before);
    assertions += 2;
  });
  await test('动态响应体限制为 128 KiB', async () => {
    const response = await createSecurityClient(dynamicConfig, target, createSecurityRequestBudget())('/large');
    equal(Buffer.byteLength(response.text), 128 * 1024);
  });
  await test('全局请求预算阻止超额请求', async () => {
    const limited = { ...dynamicConfig, security: { ...dynamicConfig.security, authorization: { ...dynamicConfig.security.authorization, maxRequests: 3 } } };
    const limitedBudget = createSecurityRequestBudget();
    const client = createSecurityClient(limited, target, limitedBudget);
    await client('/'); await client('/'); await client('/');
    await assert.rejects(() => client('/'), /max_requests/);
    equal(limitedBudget.count, 3);
    assertions += 1;
  });
  await test('禁用授权后不能创建动态客户端', () => {
    const disabled = { ...dynamicConfig, security: { ...dynamicConfig.security, authorization: { ...dynamicConfig.security.authorization, enabled: false } } };
    assert.throws(() => createSecurityClient(disabled, target, createSecurityRequestBudget()), /授权|authorization/i);
    assertions += 1;
  });
  await test('非本机与未列名主机在派发前拒绝', () => {
    const remote = { ...dynamicConfig, security: { ...dynamicConfig.security, authorization: { ...dynamicConfig.security.authorization, allowedHosts: ['example.invalid'] } } };
    assert.throws(() => createSecurityClient(remote, 'https://example.invalid/', createSecurityRequestBudget()), /非本机/);
    const unlisted = { ...dynamicConfig, security: { ...dynamicConfig.security, authorization: { ...dynamicConfig.security.authorization, allowedHosts: [] } } };
    assert.throws(() => createSecurityClient(unlisted, target, createSecurityRequestBudget()), /allowed_hosts/);
    assertions += 2;
  });
  await test('动态请求速率限制生效', async () => {
    const limited = { ...dynamicConfig, security: { ...dynamicConfig.security, authorization: { ...dynamicConfig.security.authorization, ratePerSecond: 5 } } };
    const client = createSecurityClient(limited, target, createSecurityRequestBudget());
    const started = Date.now();
    await client('/'); await client('/');
    ok(Date.now() - started >= 150);
  });
  await test('模糊测试全部网络失败时失败闭合', async () => {
    const unreachable = { ...dynamicConfig, security: { ...dynamicConfig.security, dast: { ...dynamicConfig.security.dast, fuzz: { ...dynamicConfig.security.dast.fuzz, maxRequests: 2, timeoutMs: 100 } } } };
    await assert.rejects(() => scanFuzz(unreachable, 'http://127.0.0.1:1/', createSecurityRequestBudget()), /未完成任何有效请求/);
    assertions += 1;
  });
  await test('模糊测试部分网络失败保留发现并标注失败计数', async () => {
    const partial = { ...dynamicConfig, security: { ...dynamicConfig.security, dast: { ...dynamicConfig.security.dast, fuzz: { ...dynamicConfig.security.dast.fuzz, maxRequests: 6, timeoutMs: 1000 } } } };
    const base = stats.fuzz;
    stats.fuzzFailAt = [base + 3, base + 4];
    try {
      const result = await scanFuzz(partial, target, createSecurityRequestBudget());
      equal(result.error, undefined);
      ok(result.reason?.includes('完成 4 个'), result.reason);
      ok(result.reason?.includes('网络失败 2 个'), result.reason);
      ok(result.findings.some((item) => item.ruleId === 'fuzz.server-error'));
      ok(result.findings.some((item) => item.ruleId === 'fuzz.stack-trace-disclosure'));
    } finally {
      stats.fuzzFailAt = [];
    }
  });
  await test('模糊测试网络失败率达到阈值时标记结果不完整', async () => {
    const partial = { ...dynamicConfig, security: { ...dynamicConfig.security, dast: { ...dynamicConfig.security.dast, fuzz: { ...dynamicConfig.security.dast.fuzz, maxRequests: 10, timeoutMs: 1000 } } } };
    const base = stats.fuzz;
    stats.fuzzFailAt = [base + 1, base + 2, base + 3];
    try {
      const result = await scanFuzz(partial, target, createSecurityRequestBudget());
      ok(result.error?.includes('失败率过高'), result.error);
      ok(result.error?.includes('3/10'), result.error);
      ok(result.reason?.includes('完成 7 个'), result.reason);
    } finally {
      stats.fuzzFailAt = [];
    }
  });
  await test('模糊测试遵守 DAST 后的剩余全局预算', async () => {
    const exhausted = { count: dynamicConfig.security.authorization.maxRequests, lastStartedAt: Date.now() };
    await assert.rejects(() => scanFuzz(dynamicConfig, target, exhausted), /没有可用授权请求预算/);
    assertions += 1;
  });
  await test('安全 HTML 基线不产生 DAST 误报', async () => {
    const secure = { ...dynamicConfig, security: { ...dynamicConfig.security, dast: { ...dynamicConfig.security.dast, active: false, protectedPaths: ['/secure-protected'], objects: [], ssrfCallbackUrl: undefined, upload: { ...dynamicConfig.security.dast.upload, enabled: false } } } };
    const result = await scanDast(secure, `${target}secure`, createSecurityRequestBudget());
    deepEqual(result.findings, []);
  });
  await test('JSON API 不产生 HTML 专属安全头误报', async () => {
    const json = { ...dynamicConfig, security: { ...dynamicConfig.security, dast: { ...dynamicConfig.security.dast, active: false, protectedPaths: [], objects: [], ssrfCallbackUrl: undefined, upload: { ...dynamicConfig.security.dast.upload, enabled: false } } } };
    const result = await scanDast(json, `${target}json`, createSecurityRequestBudget());
    deepEqual(result.findings, []);
  });
  await test('SQL 布尔差分比较 true 与 false canary', async () => {
    const boolean = { ...dynamicConfig, security: { ...dynamicConfig.security, dast: { ...dynamicConfig.security.dast, active: true, protectedPaths: [], objects: [], ssrfCallbackUrl: undefined, upload: { ...dynamicConfig.security.dast.upload, enabled: false } } } };
    const result = await scanDast(boolean, `${target}boolean?q=seed`, createSecurityRequestBudget());
    ok(result.findings.some((item) => item.ruleId === 'dast.injection.sql-boolean-differential'));
  });

  await test('CLI security clean 退出 0、vulnerable 退出 2', async () => {
    const clean = await runCli(['security', 'security-clean', '--config', path.join(cleanDir, 'eyeguard.yaml')]);
    const vulnerable = await runCli(['security', 'security-vulnerable', '--config', path.join(vulnerableDir, 'eyeguard.yaml')]);
    equal(clean.code, 0);
    equal(vulnerable.code, 2);
    ok(clean.stdout.includes('门禁影响：none'));
    ok(vulnerable.stdout.includes('门禁影响：blocked'));
  });

  const integrationDir = path.join(temp, 'run-integration');
  await mkdir(integrationDir, { recursive: true });
  await writeFile(path.join(integrationDir, 'package.json'), JSON.stringify({ name: 'security-run-fixture', version: '1.0.0', private: true, license: 'MIT', dependencies: {} }), 'utf8');
  await writeFile(path.join(integrationDir, 'package-lock.json'), JSON.stringify({ name: 'security-run-fixture', version: '1.0.0', lockfileVersion: 3, requires: true, packages: { '': { name: 'security-run-fixture', version: '1.0.0', license: 'MIT', dependencies: {} } } }), 'utf8');
  const integrationConfigPath = path.join(integrationDir, 'eyeguard.yaml');
  await writeFile(integrationConfigPath, stringify({
    project: 'security-run', type: 'api', base_url: `${target}json`,
    scenes: [{ name: 'smoke', actions: [{ request: { name: 'json', url: '/json' } }], checks: [{ type: 'deterministic', expr: 'status === 200', description: 'JSON API available' }] }],
    security: { enabled: true, mode: 'enforce', fail_closed: true, required_scanners: ['secrets', 'sast', 'dependencies', 'sbom', 'licenses'], redact_evidence: true },
  }), 'utf8');

  await test('CLI run 集成安全门禁并生成 Markdown/HTML/JSON/SARIF/SBOM', async () => {
    const output = await runCli(['run', 'security-run', '--config', integrationConfigPath]);
    equal(output.code, 0);
    ok(output.stdout.includes('项目安全审查') || output.stdout.includes('安全状态'));
    ok(output.stdout.includes('扫描通过不代表没有漏洞'));
    const runs = await readdir(path.join(integrationDir, '.eyeguard', 'runs'));
    equal(runs.length, 1);
    const runDir = path.join(integrationDir, '.eyeguard', 'runs', runs[0]);
    const result = JSON.parse(await readFile(path.join(runDir, 'result.json'), 'utf8'));
    const markdown = await readFile(path.join(runDir, 'report.md'), 'utf8');
    const html = await readFile(path.join(runDir, 'report.html'), 'utf8');
    equal(result.verdict, 'pass');
    equal(result.security.verdictImpact, 'none');
    ok(result.artifacts.securityJson);
    ok(result.artifacts.securitySarif);
    ok(result.artifacts.sbomJson);
    ok(markdown.includes('## 项目安全审查'));
    ok(html.includes('项目安全审查'));
    ok(markdown.includes('扫描通过不代表项目没有漏洞'));
    ok(html.includes('扫描通过不代表项目没有漏洞'));
    const summary = renderConsoleSummary(result, runDir);
    ok(summary.includes('扫描通过不代表没有漏洞'));
  });

  await test('Markdown 安全报告转义外部发现中的原始 HTML', async () => {
    const runs = await readdir(path.join(integrationDir, '.eyeguard', 'runs'));
    const runDir = path.join(integrationDir, '.eyeguard', 'runs', runs[0]);
    const result = JSON.parse(await readFile(path.join(runDir, 'result.json'), 'utf8'));
    const malicious = createSecurityFinding({ scanner: 'external', ruleId: 'fixture.html', title: '<img src=x onerror=alert(1)>|row', description: '<script>alert(1)</script>', severity: 'high', confidence: 0.9 });
    result.security.findings = [malicious];
    result.security.reasons = ['<svg onload=alert(1)>'];
    const markdown = renderMarkdown(result);
    ok(!markdown.includes('<img'));
    ok(!markdown.includes('<script>'));
    ok(!markdown.includes('<svg'));
    ok(markdown.includes('&lt;img'));
    ok(markdown.includes('&lt;script&gt;'));
    ok(markdown.includes('\\|row'));
  });

  await test('MCP 暴露 run_security_review 并返回能力边界与产物', async () => {
    const transport = new StdioClientTransport({ command: process.execPath, args: [cli, 'mcp', '--config', path.join(cleanDir, 'eyeguard.yaml')], cwd: root, env: process.env, stderr: 'pipe' });
    const client = new Client({ name: 'eyeguard-acceptance-security', version: '1.0.0' });
    try {
      await client.connect(transport);
      const tools = await client.listTools();
      const names = tools.tools.map((tool) => tool.name).sort();
      equal(names.join(','), EXPECTED_MCP_TOOLS.join(','));
      const response = await client.callTool({ name: 'run_security_review', arguments: {} }, undefined, { timeout: 120000 });
      const payload = JSON.parse(response.content?.[0]?.text ?? '{}');
      equal(payload.status, 'checked');
      equal(payload.verdict_impact, 'none');
      ok(payload.limitations?.some((item) => item.includes('不代表项目没有漏洞')));
      ok(path.isAbsolute(payload.artifacts?.json));
      ok(payload.limitations?.some((item) => item.includes('人工')));
    } finally {
      await client.close().catch(() => undefined);
    }
  });

  await test('MCP 拒绝可信根外配置与 junction，并拒绝额外根内的宿主安全执行', async () => {
    const outsideDir = path.join(temp, 'mcp-outside-root');
    const outsideConfig = path.join(outsideDir, 'eyeguard.yaml');
    const link = path.join(cleanDir, 'mcp-outside-link');
    await mkdir(outsideDir, { recursive: true });
    const raw = await readFile(path.join(cleanDir, 'eyeguard.yaml'), 'utf8');
    // CI Windows 检出为 CRLF，注入必须兼容 \r\n；未命中时直接失败，避免沙箱块静默丢失让用例跑空
    const hardened = raw.replace(
      /^(\s*)redact_evidence: true\r?\n/m,
      '$1redact_evidence: true\n$1sandbox:\n$1  mode: host\n$1  allow_host_execution: true\n',
    );
    if (hardened === raw) throw new Error('未能向外部可信根配置注入 sandbox 宿主机配置');
    await writeFile(outsideConfig, hardened, 'utf8');
    equal((await loadConfig(outsideConfig)).security.sandbox.mode, 'host');
    const linkType = process.platform === 'win32' ? 'junction' : 'dir';
    await symlink(outsideDir, link, linkType);
    const connect = async (extraRoots = []) => {
      const transport = new StdioClientTransport({
        command: process.execPath,
        args: [cli, 'mcp', '--config', path.join(cleanDir, 'eyeguard.yaml'), ...extraRoots.flatMap((value) => ['--mcp-config-root', value])],
        cwd: root,
        env: process.env,
        stderr: 'pipe',
      });
      const client = new Client({ name: 'eyeguard-acceptance-security', version: '1.0.0' });
      await client.connect(transport);
      return client;
    };
    let client;
    try {
      client = await connect();
      const absolute = await client.callTool({ name: 'run_security_review', arguments: { project: outsideConfig } }, undefined, { timeout: 120000 });
      equal(absolute.isError, true);
      ok(String(absolute.content?.[0]?.text).includes('可信配置'));
      const junction = await client.callTool({ name: 'run_security_review', arguments: { project: path.join('mcp-outside-link', 'eyeguard.yaml') } }, undefined, { timeout: 120000 });
      equal(junction.isError, true);
      ok(String(junction.content?.[0]?.text).includes('可信配置'));
      await client.close();
      client = await connect([outsideDir]);
      const host = await client.callTool({ name: 'run_security_review', arguments: { project: outsideConfig } }, undefined, { timeout: 120000 });
      equal(host.isError, true);
      ok(String(host.content?.[0]?.text).includes('禁止宿主机执行'));
      for (const name of ['run_check', 'run_explore']) {
        const response = await client.callTool({ name, arguments: { project: outsideConfig } }, undefined, { timeout: 120000 });
        equal(response.isError, true);
        ok(String(response.content?.[0]?.text).includes('禁止宿主机执行'), name);
      }
    } finally {
      if (client) await client.close().catch(() => undefined);
      await rm(link, { force: true, recursive: true });
    }
  });

  await test('验收结束后本机 HTTP 夹具与 socket 已回收', async () => {
    const pending = [...sockets];
    const closing = new Promise((resolve) => server.close(resolve));
    server.closeAllConnections();
    for (const socket of pending) socket.destroy();
    await closing;
    for (let round = 0; round < 5 && sockets.size > 0; round += 1) {
      await new Promise((resolve) => setImmediate(resolve));
      const remaining = [...sockets];
      for (const socket of remaining) socket.destroy();
      await Promise.all(remaining.map((socket) => socket.closed
        ? Promise.resolve()
        : new Promise((resolve) => socket.once('close', resolve))));
    }
    equal(server.listening, false);
    equal(sockets.size, 0);
  });
} finally {
  for (const socket of sockets) socket.destroy();
  if (server.listening) await new Promise((resolve) => server.close(resolve));
  await rm(temp, { recursive: true, force: true });
}

console.log(`security acceptance: ${checks.length - failed}/${checks.length} cases passed, ${assertions} assertions`);
if (failed > 0) process.exitCode = 1;
