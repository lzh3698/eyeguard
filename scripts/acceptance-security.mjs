import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { stringify } from 'yaml';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createCliHelpers, executeCliCommand, hashWatchFiles } from '../dist/adapters/cli.js';
import { evaluateAdapterExpr, evaluateAdapterValue } from '../dist/adapters/evaluate.js';
import { executeLibraryRun, readLibraryReport, resolveSandboxLibraryReport } from '../dist/adapters/library.js';
import { loadConfig } from '../dist/config/load.js';
import { evaluateProbeExpr } from '../dist/probe/checks.js';
import { renderMarkdown } from '../dist/report/markdown.js';
import { renderConsoleSummary } from '../dist/report/summary.js';
import { startProjectServer } from '../dist/runner/start-command.js';
import { createSecurityRequestBudget, createSecurityClient, scanDast, scanFuzz } from '../dist/security/dynamic.js';
import { isExternalExitAcceptable, parseExternalReport, runExternalScanners } from '../dist/security/external.js';
import { scannerResult } from '../dist/security/common.js';
import {
  applySecurityExceptions,
  createSecurityFinding,
  evaluateSecurityGate,
  fingerprintSecurityFinding,
} from '../dist/security/model.js';
import { fingerprintRedactedValue, redactObject, redactText, safeHostEnvironment } from '../dist/security/redact.js';
import { mergeSecurityFindings, runSecurityReview } from '../dist/security/runner.js';
import { authorizeSecurityTarget, buildSandboxInvocation, prepareSandboxOutputDir } from '../dist/security/sandbox.js';
import { securityFindingsToSarif } from '../dist/security/sarif.js';
import { scanSast, scanSecrets } from '../dist/security/static.js';

const execFileAsync = promisify(execFile);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cli = path.join(root, 'dist', 'cli', 'index.js');
const temp = await mkdtemp(path.join(os.tmpdir(), 'eyeguard-security-'));
const checks = [];
let assertions = 0;
let failed = 0;
let configSequence = 0;
const sockets = new Set();
const stats = { requests: 0, paths: {}, callback: [], fuzz: 0 };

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
    const gate = evaluateSecurityGate(dynamicConfig.security, [], [{ ...first, status: 'fixed' }]);
    equal(gate.verdictImpact, 'none');
  });

  await test('安全例外支持过期忽略与 critical 显式批准', () => {
    const finding = createSecurityFinding({ scanner: 'sast', ruleId: 'sast.eval', title: 'Dynamic evaluation', description: 'fixture', severity: 'critical', confidence: 0.9, firstSeenAt: '2026-01-01T00:00:00.000Z', lastSeenAt: '2026-01-01T00:00:00.000Z' });
    const exception = { fingerprint: finding.fingerprint, reason: 'fixture', approvedBy: 'acceptance', expiresAt: '2099-01-01T00:00:00.000Z' };
    equal(applySecurityExceptions([finding], [{ ...exception, expiresAt: '2000-01-01T00:00:00.000Z' }], Date.parse('2026-01-01T00:00:00.000Z'))[0].status, 'open');
    equal(applySecurityExceptions([finding], [exception], Date.parse('2026-01-01T00:00:00.000Z'))[0].status, 'open');
    equal(applySecurityExceptions([finding], [{ ...exception, allowCritical: true }], Date.parse('2026-01-01T00:00:00.000Z'))[0].status, 'accepted');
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
  });

  await test('动态目标授权拒绝协议、凭据、非本机和未列名主机', () => {
    equal(authorizeSecurityTarget(dynamicConfig, 'file:///tmp/target').ok, false);
    equal(authorizeSecurityTarget(dynamicConfig, 'https://user:password@127.0.0.1/').ok, false);
    equal(authorizeSecurityTarget(dynamicConfig, 'https://example.invalid/').ok, false);
    equal(authorizeSecurityTarget({ ...dynamicConfig, security: { ...dynamicConfig.security, authorization: { ...dynamicConfig.security.authorization, allowedHosts: [] } } }, target).ok, false);
    equal(authorizeSecurityTarget(dynamicConfig, 'http://[::1]:8080/').reason?.includes('allowed_hosts'), true);
  });

  await test('证据脱敏覆盖私钥、令牌、URI 密码、URL 参数和敏感键', () => {
    const raw = '-----BEGIN PRIVATE KEY-----\nfixturePrivateMaterial\npostgres://app:fixture password@localhost/main\nhttps://example.invalid/?token=fixtureTokenValue\nsk-abcdefghijklmnopqrstuvwx\nsessionId=abc\ncookie="fixture-cookie-value"\nprivate_key=fixture-private-value\ncredentials=fixture-credential-value';
    const redacted = redactText(raw);
    ok(!redacted.includes('fixturePrivateMaterial'));
    ok(!redacted.includes('fixture password'));
    ok(!redacted.includes('fixtureTokenValue'));
    ok(!redacted.includes('sk-abcdefghijklmnopqrstuvwx'));
    ok(!redacted.includes('fixture-cookie-value'));
    ok(!redacted.includes('fixture-private-value'));
    ok(!redacted.includes('fixture-credential-value'));
    ok(!redacted.includes('sessionId=abc'));
    deepEqual(redactObject({ password: 'fixturePassword', nested: { Authorization: 'Bearer fixtureValue', safe: 'visible' } }), { password: '<已脱敏>', nested: { Authorization: '<已脱敏>', safe: 'visible' } });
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
    const findings = parseExternalReport('sarif', JSON.stringify({ runs: [{ tool: { driver: { rules: [{ id: 'fixture.rule', properties: { tags: ['CWE-95'] } }] } }, results: [{ ruleId: 'fixture.rule', level: 'error', message: { text: 'fixture finding' }, locations: [{ physicalLocation: { artifactLocation: { uri: 'file:///src/app.js' }, region: { startLine: 9 } } }] }] }] }));
    equal(findings.length, 1);
    equal(findings[0].severity, 'high');
    deepEqual(findings[0].cwe, ['CWE-95']);
    equal(findings[0].line, 9);
  });

  await test('外部 Semgrep、Trivy、OSV、Gitleaks、text 报告可解析', () => {
    const semgrep = parseExternalReport('semgrep', JSON.stringify({ results: [{ check_id: 'fixture.eval', path: 'src/app.js', start: { line: 3 }, extra: { message: 'fixture', severity: 'WARNING', metadata: { cwe: ['CWE-95'] } } }] }));
    const trivy = parseExternalReport('trivy', JSON.stringify({ Results: [{ Target: 'package-lock.json', Vulnerabilities: [{ VulnerabilityID: 'CVE-2026-0001', Severity: 'CRITICAL', PkgName: 'fixture', FixedVersion: '2.0.0' }] }] }));
    const osv = parseExternalReport('osv', JSON.stringify({ results: [{ package: { name: 'fixture', ecosystem: 'npm' }, vulns: [{ id: 'GHSA-fixture', severity: [{ score: 9.8 }], affected: [{ ranges: [{ events: [{ fixed: '2.0.0' }] }] }] }] }] }));
    const gitleaks = parseExternalReport('gitleaks', JSON.stringify([{ RuleID: 'fixture-token', File: 'src/app.js', StartLine: 4, Secret: 'must-not-leak' }]));
    const text = parseExternalReport('text', 'src/app.js:8: high: fixture text finding');
    equal(semgrep[0].ruleId, 'semgrep.fixture.eval');
    equal(trivy[0].cve[0], 'CVE-2026-0001');
    equal(osv[0].severity, 'critical');
    equal(gitleaks[0].severity, 'high');
    ok(!JSON.stringify(gitleaks).includes('must-not-leak'));
    equal(text[0].line, 8);
  });

  await test('OSV 数字字符串与 CVSS 向量按正确严重度解析', () => {
    const findings = parseExternalReport('osv', JSON.stringify({ results: [{ package: { name: 'fixture', ecosystem: 'npm' }, vulns: [
      { id: 'OSV-NUMERIC', severity: [{ score: '7.5' }] },
      { id: 'OSV-VECTOR', severity: [{ type: 'CVSS_V3', score: 'CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:H/A:H' }] },
    ] }] }));
    equal(findings[0].severity, 'high');
    equal(findings[1].severity, 'critical');
  });

  await test('外部扫描器 signal 退出不凭 stdout 判成功', () => {
    equal(isExternalExitAcceptable(0, ''), true);
    equal(isExternalExitAcceptable(1, '{"results":[]}'), true);
    equal(isExternalExitAcceptable(1, ''), false);
    equal(isExternalExitAcceptable(null, '{"results":[]}'), false);
  });

  await test('禁用的必需外部扫描器仍产生错误并阻断', async () => {
    const config = {
      ...cleanConfig,
      security: {
        ...cleanConfig.security,
        externalScanners: [
          { name: 'disabled-required', enabled: false, required: true, image: 'node:24-alpine', command: ['node', '--version'], format: 'text' },
          { name: 'enabled-optional', enabled: true, required: false, image: 'node:24-alpine', command: ['node', '--version'], format: 'text' },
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
    const outcomes = await runExternalScanners(config, { runDir: path.join(temp, 'external-required-runs', 'direct'), runtimeAvailable: false, runtimeReason: 'fixture runtime unavailable' });
    equal(outcomes.length, 2);
    ok(outcomes[0].error?.includes('已禁用'));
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
      equal(names.join(','), 'approve_baseline,approve_perf_baseline,baseline_impact,get_report,get_strategy,get_trend,list_adapters,list_baselines,list_bug_history,list_causal_hypotheses,list_projects,run_check,run_explore,run_security_review');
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
