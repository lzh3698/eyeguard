import test from 'node:test';
import assert from 'node:assert/strict';

import { ConfigError } from '../src/config/primitives.js';
import {
  DEFAULT_SANDBOX_IMAGE,
  RELEASE_EXTERNAL_SCANNER_PRESETS,
  assertDigestPinnedImage,
  optionalCount,
  parseRiskBudget,
  parseCoverage,
  parseGate,
  parseSecuritySeverities,
  parseContainerImage,
  parseSecuritySandbox,
  parseSecurityAuthorization,
  parseSecurityIdentities,
  parseSecurityObjects,
  parseSecurityFuzz,
  parseSecurityUpload,
  parseSecurityDast,
  parseSecurityLicensePolicy,
  parseExternalScanner,
  parseSecurityDependencyDatabase,
  parseSecurity,
} from '../src/config/security.js';

function expectConfigError(fn: () => unknown, pattern: RegExp): void {
  assert.throws(fn, (err: unknown) => {
    assert.ok(err instanceof ConfigError, `应抛出 ConfigError，实际为 ${String(err)}`);
    assert.match((err as Error).message, pattern);
    return true;
  });
}

const digest = 'a'.repeat(64);
const pinnedImage = `node:24-alpine@sha256:${digest}`;
const hugeEnv = 'x'.repeat(65536);

test('安全配置：digest 固定与可选计数', () => {
  assertDigestPinnedImage(pinnedImage, 'img');
  expectConfigError(() => assertDigestPinnedImage('node:24-alpine', 'img'), /必须固定到 sha256 digest/);
  expectConfigError(() => assertDigestPinnedImage(`node@sha256:${'g'.repeat(64)}`, 'img'), /必须固定到 sha256 digest/);
  assert.equal(optionalCount(undefined, 'n'), undefined);
  assert.equal(optionalCount(null, 'n'), undefined);
  assert.equal(optionalCount(0, 'n'), 0);
  assert.equal(optionalCount(1000000, 'n'), 1000000);
  expectConfigError(() => optionalCount(-1, 'n'), /必须是 0~1000000/);
  expectConfigError(() => optionalCount(1000001, 'n'), /必须是 0~1000000/);
  expectConfigError(() => optionalCount(1.5, 'n'), /必须是 0~1000000/);
});

test('安全配置：风险预算缺省/全字段/边界', () => {
  assert.deepEqual(parseRiskBudget(undefined), {});
  assert.deepEqual(parseRiskBudget(null), {});
  assert.deepEqual(parseRiskBudget({}), {
    maxDeterministicFailures: undefined,
    maxUnknown: undefined,
    maxVisualConflicts: undefined,
    maxAutonomousHighIssues: undefined,
    maxChaosHighIssues: undefined,
    maxCostUsd: undefined,
  });
  assert.deepEqual(parseRiskBudget({
    max_deterministic_failures: 0,
    max_unknown: 1,
    max_visual_conflicts: 2,
    max_autonomous_high_issues: 3,
    max_chaos_high_issues: 4,
    max_cost_usd: 0,
  }), {
    maxDeterministicFailures: 0,
    maxUnknown: 1,
    maxVisualConflicts: 2,
    maxAutonomousHighIssues: 3,
    maxChaosHighIssues: 4,
    maxCostUsd: 0,
  });
  expectConfigError(() => parseRiskBudget(1), /gate.risk_budget 必须是对象/);
  expectConfigError(() => parseRiskBudget({ max_unknown: -1 }), /max_unknown 必须是/);
  expectConfigError(() => parseRiskBudget({ max_cost_usd: -1 }), /max_cost_usd 必须在/);
  expectConfigError(() => parseRiskBudget({ max_cost_usd: 1000001 }), /max_cost_usd 必须在/);
});

test('安全配置：覆盖率缺省/全字段/数组校验', () => {
  assert.deepEqual(parseCoverage(undefined), { requiredScenes: [], requiredCheckTypes: [], requiredStates: [] });
  assert.deepEqual(parseCoverage(null), { requiredScenes: [], requiredCheckTypes: [], requiredStates: [] });
  assert.deepEqual(parseCoverage({}), { requiredScenes: [], requiredCheckTypes: [], requiredStates: [] });
  assert.deepEqual(parseCoverage({
    required_scenes: ['a'],
    required_check_types: ['b'],
    required_states: ['c'],
  }), { requiredScenes: ['a'], requiredCheckTypes: ['b'], requiredStates: ['c'] });
  expectConfigError(() => parseCoverage(1), /gate.coverage 必须是对象/);
  expectConfigError(() => parseCoverage({ required_scenes: {} }), /required_scenes 必须是字符串数组/);
  expectConfigError(() => parseCoverage({ required_check_types: {} }), /required_check_types 必须是字符串数组/);
  expectConfigError(() => parseCoverage({ required_states: {} }), /required_states 必须是字符串数组/);
});

test('安全配置：gate 标准/release 覆盖合并', () => {
  const standard = parseGate(undefined, 'standard', ['home']);
  assert.equal(standard.allowUnknown, false);
  assert.equal(standard.requireAllChecksCompiled, true);
  assert.deepEqual(standard.coverage, { requiredScenes: [], requiredCheckTypes: [], requiredStates: [] });
  const custom = parseGate({
    allow_unknown: true,
    require_all_checks_compiled: false,
    risk_budget: { max_unknown: 1 },
    coverage: { required_scenes: ['x'], required_states: ['s'] },
  }, 'standard', ['home']);
  assert.equal(custom.allowUnknown, true);
  assert.equal(custom.requireAllChecksCompiled, false);
  assert.equal(custom.riskBudget.maxUnknown, 1);
  assert.deepEqual(custom.coverage.requiredScenes, ['x']);
  const release = parseGate({
    allow_unknown: true,
    require_all_checks_compiled: false,
    risk_budget: { max_unknown: 9 },
    coverage: { required_scenes: ['x', 'home'], required_check_types: ['vision'], required_states: ['s'] },
  }, 'release', ['home']);
  assert.equal(release.allowUnknown, false);
  assert.equal(release.requireAllChecksCompiled, true);
  assert.deepEqual(release.riskBudget, {
    maxDeterministicFailures: 0,
    maxUnknown: 0,
    maxVisualConflicts: 0,
    maxAutonomousHighIssues: 0,
    maxChaosHighIssues: 0,
    maxCostUsd: 0,
  });
  assert.deepEqual(release.coverage.requiredScenes.sort(), ['home', 'x']);
  assert.deepEqual([...release.coverage.requiredCheckTypes].sort(), ['deterministic', 'vision']);
  assert.deepEqual(release.coverage.requiredStates, ['s']);
  expectConfigError(() => parseGate({ allow_unknown: 1 }, 'standard', []), /allow_unknown 必须是 true 或 false/);
  expectConfigError(() => parseGate({ require_all_checks_compiled: 1 }, 'standard', []), /require_all_checks_compiled 必须是 true 或 false/);
});

test('安全配置：严重度列表与容器镜像', () => {
  assert.deepEqual(parseSecuritySeverities(['critical', 'info'], 's'), ['critical', 'info']);
  expectConfigError(() => parseSecuritySeverities(['critical', 'critical'], 's'), /存在重复严重度/);
  expectConfigError(() => parseSecuritySeverities(['nope'], 's'), /包含未知严重度/);
  expectConfigError(() => parseSecuritySeverities('critical', 's'), /必须是字符串数组/);

  assert.equal(parseContainerImage(undefined, 'img'), DEFAULT_SANDBOX_IMAGE);
  assert.equal(parseContainerImage(pinnedImage, 'img'), pinnedImage);
  expectConfigError(() => parseContainerImage('bad image', 'img'), /不是合法镜像引用/);
  expectConfigError(() => parseContainerImage('', 'img'), /img.*必须是非空字符串/);
});

test('安全配置：沙箱标准/release 缺省与字段边界', () => {
  const standard = parseSecuritySandbox(undefined);
  assert.equal(standard.mode, 'docker');
  assert.equal(standard.image, DEFAULT_SANDBOX_IMAGE);
  assert.equal(standard.network, 'none');
  assert.equal(standard.allowHostExecution, false);
  assert.equal(standard.memoryMb, 1024);
  assert.equal(standard.cpus, 1);
  assert.equal(standard.pidsLimit, 128);
  assert.equal(standard.user, '65534:65534');
  const release = parseSecuritySandbox(undefined, 'release');
  assert.equal(release.memoryMb, 2048);
  assert.equal(release.cpus, 2);
  assert.equal(release.pidsLimit, 256);
  const custom = parseSecuritySandbox({
    mode: 'podman',
    network: 'bridge',
    image: pinnedImage,
    allow_host_execution: true,
    memory_mb: 128,
    cpus: 64,
    pids_limit: 16,
    user: '1000:1000',
  }, 'standard');
  assert.equal(custom.mode, 'podman');
  assert.equal(custom.network, 'bridge');
  assert.equal(custom.image, pinnedImage);
  assert.equal(custom.allowHostExecution, true);
  assert.equal(custom.memoryMb, 128);
  assert.equal(custom.cpus, 64);
  assert.equal(custom.pidsLimit, 16);
  assert.equal(custom.user, '1000:1000');
  assert.equal(parseSecuritySandbox({ mode: 'host', network: 'host' }).mode, 'host');
  expectConfigError(() => parseSecuritySandbox({ mode: 'native' }), /mode 只支持/);
  expectConfigError(() => parseSecuritySandbox({ network: 'overlay' }), /network 只支持/);
  expectConfigError(() => parseSecuritySandbox({ image: 'bad image' }), /不是合法/);
  expectConfigError(() => parseSecuritySandbox({ allow_host_execution: 1 }), /allow_host_execution 必须是 true 或 false/);
  expectConfigError(() => parseSecuritySandbox({ memory_mb: 127 }), /memory_mb 必须是/);
  expectConfigError(() => parseSecuritySandbox({ cpus: 'x' }), /cpus 必须是数字/);
  expectConfigError(() => parseSecuritySandbox({ pids_limit: 15 }), /pids_limit 必须是/);
  expectConfigError(() => parseSecuritySandbox({ user: 1 }), /user 必须是非空字符串/);
});

test('安全配置：授权与身份/对象解析', () => {
  assert.deepEqual(parseSecurityAuthorization(undefined), {
    enabled: false,
    reference: undefined,
    allowedHosts: [],
    allowProduction: false,
    maxRequests: 200,
    ratePerSecond: 5,
  });
  assert.deepEqual(parseSecurityAuthorization({
    enabled: true,
    reference: 'r',
    allowed_hosts: ['a'],
    allow_production: true,
    max_requests: 1,
    rate_per_second: 1000,
  }), {
    enabled: true,
    reference: 'r',
    allowedHosts: ['a'],
    allowProduction: true,
    maxRequests: 1,
    ratePerSecond: 1000,
  });
  expectConfigError(() => parseSecurityAuthorization({ rate_per_second: 0 }), /rate_per_second 必须大于 0/);
  expectConfigError(() => parseSecurityAuthorization({ rate_per_second: 1001 }), /rate_per_second 必须大于 0/);
  expectConfigError(() => parseSecurityAuthorization({ enabled: 1 }), /authorization.enabled 必须是 true 或 false/);
  expectConfigError(() => parseSecurityAuthorization({ allowed_hosts: {} }), /allowed_hosts 必须是字符串数组/);
  expectConfigError(() => parseSecurityAuthorization({ allow_production: 1 }), /allow_production 必须是 true 或 false/);
  expectConfigError(() => parseSecurityAuthorization({ max_requests: 0 }), /max_requests 必须是/);

  assert.deepEqual(parseSecurityIdentities(undefined), []);
  assert.deepEqual(parseSecurityIdentities(null), []);
  assert.deepEqual(parseSecurityIdentities([
    { name: 'a', headers: { H: '1' }, cookies: { C: '2' } },
    { name: 'b' },
  ]), [
    { name: 'a', headers: { H: '1' }, cookies: { C: '2' } },
    { name: 'b', headers: {}, cookies: {} },
  ]);
  expectConfigError(() => parseSecurityIdentities({}), /identities 必须是数组/);
  expectConfigError(() => parseSecurityIdentities([1]), /identities\[0\] 必须是对象/);
  expectConfigError(() => parseSecurityIdentities([{}]), /identities\[0\].name 必须是非空字符串/);
  expectConfigError(() => parseSecurityIdentities([{ name: 'a' }, { name: 'a' }]), /名称重复/);
  expectConfigError(() => parseSecurityIdentities([{ name: 'a', headers: [] }]), /headers 必须是对象/);

  assert.deepEqual(parseSecurityObjects(undefined), []);
  assert.deepEqual(parseSecurityObjects(null), []);
  assert.deepEqual(parseSecurityObjects([{
    name: 'o',
    path: '/p',
    owner_identity: 'a',
    other_identity: 'b',
    owner_id: '1',
    other_id: '2',
  }]), [{ name: 'o', path: '/p', ownerIdentity: 'a', otherIdentity: 'b', ownerId: '1', otherId: '2' }]);
  expectConfigError(() => parseSecurityObjects({}), /objects 必须是数组/);
  expectConfigError(() => parseSecurityObjects([1]), /objects\[0\] 必须是对象/);
  expectConfigError(() => parseSecurityObjects([{ name: 'o' }]), /path 必须是非空字符串/);
  expectConfigError(() => parseSecurityObjects([{ name: 'o', path: '/p' }]), /owner_identity 必须是非空字符串/);
  expectConfigError(() => parseSecurityObjects([{ name: 'o', path: '/p', owner_identity: 'a' }]), /other_identity 必须是非空字符串/);
  expectConfigError(() => parseSecurityObjects([{ name: 'o', path: '/p', owner_identity: 'a', other_identity: 'b' }]), /owner_id 必须是非空字符串/);
});

test('安全配置：fuzz/upload 缺省/自定义/边界', () => {
  assert.deepEqual(parseSecurityFuzz(undefined), {
    enabled: false,
    method: 'POST',
    path: '/',
    seedBody: undefined,
    maxRequests: 40,
    timeoutMs: 3000,
  });
  assert.deepEqual(parseSecurityFuzz({
    enabled: true,
    method: 'get',
    path: '/f',
    seed_body: { a: 1 },
    max_requests: 1,
    timeout_ms: 100,
  }), {
    enabled: true,
    method: 'GET',
    path: '/f',
    seedBody: { a: 1 },
    maxRequests: 1,
    timeoutMs: 100,
  });
  expectConfigError(() => parseSecurityFuzz({ method: 'DELETE' }), /method 只支持/);
  expectConfigError(() => parseSecurityFuzz({ enabled: 1 }), /fuzz.enabled 必须是 true 或 false/);
  expectConfigError(() => parseSecurityFuzz({ max_requests: 0 }), /max_requests 必须是/);
  expectConfigError(() => parseSecurityFuzz({ timeout_ms: 99 }), /timeout_ms 必须是/);

  assert.deepEqual(parseSecurityUpload(undefined), {
    enabled: false,
    path: '/upload',
    field: 'file',
    filename: 'eyeguard-canary.txt',
    allowedContentTypes: ['image/png', 'image/jpeg', 'application/pdf'],
  });
  assert.deepEqual(parseSecurityUpload({
    enabled: true,
    path: '/u',
    field: 'f',
    filename: 'n',
    allowed_content_types: ['text/plain'],
  }), { enabled: true, path: '/u', field: 'f', filename: 'n', allowedContentTypes: ['text/plain'] });
  expectConfigError(() => parseSecurityUpload({ enabled: 1 }), /upload.enabled 必须是 true 或 false/);
  expectConfigError(() => parseSecurityUpload({ allowed_content_types: {} }), /allowed_content_types 必须是字符串数组/);
});

test('安全配置：dast 组合与非法布尔/超时', () => {
  const dast = parseSecurityDast(undefined);
  assert.equal(dast.enabled, false);
  assert.equal(dast.active, false);
  assert.equal(dast.timeoutMs, 5000);
  assert.deepEqual(dast.identities, []);
  assert.deepEqual(dast.protectedPaths, []);
  assert.deepEqual(dast.objects, []);
  assert.equal(dast.upload.enabled, false);
  assert.equal(dast.fuzz.enabled, false);
  const custom = parseSecurityDast({
    enabled: true,
    active: true,
    timeout_ms: 100,
    identities: [{ name: 'a' }],
    protected_paths: ['/p'],
    objects: [],
    ssrf_callback_url: 'https://cb',
    upload: { enabled: true },
    fuzz: { enabled: true },
  });
  assert.equal(custom.enabled, true);
  assert.equal(custom.active, true);
  assert.equal(custom.timeoutMs, 100);
  assert.equal(custom.identities.length, 1);
  assert.deepEqual(custom.protectedPaths, ['/p']);
  assert.equal(custom.ssrfCallbackUrl, 'https://cb');
  assert.equal(custom.upload.enabled, true);
  assert.equal(custom.fuzz.enabled, true);
  expectConfigError(() => parseSecurityDast({ enabled: 1 }), /dast.enabled 必须是 true 或 false/);
  expectConfigError(() => parseSecurityDast({ active: 1 }), /dast.active 必须是 true 或 false/);
  expectConfigError(() => parseSecurityDast({ timeout_ms: 99 }), /dast.timeout_ms 必须是/);
  expectConfigError(() => parseSecurityDast({ protected_paths: {} }), /protected_paths 必须是字符串数组/);
  expectConfigError(() => parseSecurityDast({ ssrf_callback_url: 1 }), /ssrf_callback_url 必须是非空字符串/);
});

test('安全配置：许可证策略缺省/自定义', () => {
  const defaults = parseSecurityLicensePolicy(undefined);
  assert.equal(defaults.allowed.includes('MIT'), true);
  assert.deepEqual(defaults.denied, []);
  assert.equal(defaults.review.includes('AGPL-3.0-only'), true);
  assert.equal(defaults.failOnUnknown, false);
  assert.deepEqual(parseSecurityLicensePolicy({
    allowed: ['MIT'],
    denied: ['X'],
    review: [],
    fail_on_unknown: true,
  }), { allowed: ['MIT'], denied: ['X'], review: [], failOnUnknown: true });
  expectConfigError(() => parseSecurityLicensePolicy({ allowed: {} }), /license_policy.allowed 必须是字符串数组/);
  expectConfigError(() => parseSecurityLicensePolicy({ denied: {} }), /license_policy.denied 必须是字符串数组/);
  expectConfigError(() => parseSecurityLicensePolicy({ review: {} }), /license_policy.review 必须是字符串数组/);
  expectConfigError(() => parseSecurityLicensePolicy({ fail_on_unknown: 1 }), /fail_on_unknown 必须是 true 或 false/);
});

test('安全配置：外部扫描器名称/命令/格式/网络/env/report_path', () => {
  assert.deepEqual(parseExternalScanner({ name: 's', command: ['a'] }, 'x'), {
    name: 's',
    enabled: true,
    required: false,
    image: DEFAULT_SANDBOX_IMAGE,
    command: ['a'],
    format: 'sarif',
    timeoutMs: 120000,
  });
  assert.deepEqual(parseExternalScanner({
    name: 's',
    command: ['a'],
    enabled: false,
    required: true,
    image: pinnedImage,
    format: 'text',
    network: 'bridge',
    timeout_ms: 1000,
    env: { A: '1' },
    report_path: '/output/r.json',
  }, 'x'), {
    name: 's',
    enabled: false,
    required: true,
    image: pinnedImage,
    command: ['a'],
    format: 'text',
    network: 'bridge',
    timeoutMs: 1000,
    env: { A: '1' },
    reportPath: '/output/r.json',
  });
  expectConfigError(() => parseExternalScanner(1, 'x'), /x 必须是对象/);
  expectConfigError(() => parseExternalScanner({ name: 'bad name', command: ['a'] }, 'x'), /必须是 1~64 位/);
  expectConfigError(() => parseExternalScanner({ name: 'a.', command: ['a'] }, 'x'), /必须是 1~64 位/);
  expectConfigError(() => parseExternalScanner({ name: 'con', command: ['a'] }, 'x'), /必须是 1~64 位/);
  expectConfigError(() => parseExternalScanner({ name: 'com1.txt', command: ['a'] }, 'x'), /必须是 1~64 位/);
  expectConfigError(() => parseExternalScanner({ name: 's' }, 'x'), /command 必须是字符串数组/);
  expectConfigError(() => parseExternalScanner({ name: 's', command: [] }, 'x'), /command 不能为空/);
  expectConfigError(() => parseExternalScanner({ name: 's', command: ['a'], format: 'xml' }, 'x'), /format 不支持/);
  expectConfigError(() => parseExternalScanner({ name: 's', command: ['a'], network: 'overlay' }, 'x'), /network 只支持/);
  expectConfigError(() => parseExternalScanner({ name: 's', command: ['a'], env: { '1bad': 'x' } }, 'x'), /非法环境变量名/);
  expectConfigError(() => parseExternalScanner({ name: 's', command: ['a'], env: [] }, 'x'), /env 必须是对象/);
  expectConfigError(() => parseExternalScanner({ name: 's', command: ['a'], report_path: 'out.json' }, 'x'), /\/output 下的规范绝对路径/);
  expectConfigError(() => parseExternalScanner({ name: 's', command: ['a'], report_path: '/output/' }, 'x'), /\/output 下的规范绝对路径/);
  expectConfigError(() => parseExternalScanner({ name: 's', command: ['a'], report_path: '/output//r.json' }, 'x'), /\/output 下的规范绝对路径/);
  expectConfigError(() => parseExternalScanner({ name: 's', command: ['a'], report_path: '/output/../r.json' }, 'x'), /\/output 下的规范绝对路径/);
  expectConfigError(() => parseExternalScanner({ name: 's', command: ['a'], report_path: '/output/r.json/' }, 'x'), /\/output 下的规范绝对路径/);
  expectConfigError(() => parseExternalScanner({ name: 's', command: ['a'], report_path: '/output/con.json' }, 'x'), /\/output 下的规范绝对路径/);
  expectConfigError(() => parseExternalScanner({ name: 's', command: ['a'], report_path: '/output/a\\b.json' }, 'x'), /\/output 下的规范绝对路径/);
  expectConfigError(() => parseExternalScanner({ name: 's', command: ['a'], enabled: 1 }, 'x'), /enabled 必须是 true 或 false/);
  expectConfigError(() => parseExternalScanner({ name: 's', command: ['a'], required: 1 }, 'x'), /required 必须是 true 或 false/);
  expectConfigError(() => parseExternalScanner({ name: 's', command: ['a'], timeout_ms: 999 }, 'x'), /timeout_ms 必须是/);
});

test('安全配置：依赖数据库 endpoint 与凭据', () => {
  assert.deepEqual(parseSecurityDependencyDatabase(undefined), {
    mode: 'builtin',
    endpoint: 'https://api.osv.dev',
    timeoutMs: 15000,
    maxQueries: 200,
  });
  assert.deepEqual(parseSecurityDependencyDatabase({
    mode: 'osv',
    endpoint: 'https://osv.example.com/',
    timeout_ms: 1000,
    max_queries: 1,
  }), { mode: 'osv', endpoint: 'https://osv.example.com', timeoutMs: 1000, maxQueries: 1 });
  assert.equal(parseSecurityDependencyDatabase({ endpoint: 'http://localhost:8080' }).endpoint, 'http://localhost:8080');
  expectConfigError(() => parseSecurityDependencyDatabase({ mode: 'local' }), /mode 只支持/);
  expectConfigError(() => parseSecurityDependencyDatabase({ endpoint: 'not a url' }), /不是合法 URL/);
  expectConfigError(() => parseSecurityDependencyDatabase({ endpoint: 'ftp://x' }), /只允许无内嵌凭据的 http\/https/);
  expectConfigError(() => parseSecurityDependencyDatabase({ endpoint: 'https://u:p@x' }), /只允许无内嵌凭据/);
  expectConfigError(() => parseSecurityDependencyDatabase({ endpoint: 'http://example.com' }), /http 协议只允许本机地址/);
  expectConfigError(() => parseSecurityDependencyDatabase({ timeout_ms: 999 }), /timeout_ms 必须是/);
  expectConfigError(() => parseSecurityDependencyDatabase({ max_queries: 0 }), /max_queries 必须是/);
});

test('安全配置：parseSecurity 标准缺省与自定义', () => {
  const standard = parseSecurity(undefined, 'standard');
  assert.equal(standard.enabled, false);
  assert.equal(standard.mode, 'audit');
  assert.equal(standard.failClosed, true);
  assert.deepEqual(standard.blockSeverities, ['critical', 'high']);
  assert.deepEqual(standard.reviewSeverities, ['medium']);
  assert.deepEqual(standard.requiredScanners, ['secrets', 'sast', 'dependencies', 'sbom', 'licenses']);
  assert.equal(standard.exceptionsPath, '.eyeguard/security-exceptions.json');
  assert.equal(standard.sandbox.mode, 'docker');
  assert.equal(standard.redactEvidence, true);
  assert.equal(standard.licensePolicy.failOnUnknown, false);
  assert.deepEqual(standard.externalScanners, []);
  assert.equal(standard.dast.enabled, false);

  const custom = parseSecurity({
    enabled: true,
    mode: 'enforce',
    fail_closed: false,
    redact_evidence: false,
    block_severities: ['critical', 'info'],
    review_severities: ['low'],
    required_scanners: ['secrets'],
    exceptions_path: 'e.json',
    license_policy: { allowed: ['MIT'] },
  }, 'standard');
  assert.equal(custom.enabled, true);
  assert.equal(custom.mode, 'enforce');
  assert.equal(custom.failClosed, false);
  assert.equal(custom.redactEvidence, false);
  assert.deepEqual(custom.blockSeverities, ['critical', 'info']);
  assert.deepEqual(custom.reviewSeverities, ['low']);
  assert.deepEqual(custom.requiredScanners, ['secrets']);
  assert.equal(custom.exceptionsPath, 'e.json');
  assert.deepEqual(custom.licensePolicy.allowed, ['MIT']);

  assert.deepEqual(parseSecurity({}, 'standard').requiredScanners, ['secrets', 'sast', 'dependencies', 'sbom', 'licenses']);
  expectConfigError(() => parseSecurity(1, 'standard'), /security 必须是对象/);
  expectConfigError(() => parseSecurity({ enabled: 1 }, 'standard'), /security.enabled 必须是 true 或 false/);
  expectConfigError(() => parseSecurity({ mode: 'warn' }, 'standard'), /security.mode 只支持/);
  expectConfigError(() => parseSecurity({ fail_closed: 1 }, 'standard'), /fail_closed 必须是 true 或 false/);
  expectConfigError(() => parseSecurity({ redact_evidence: 1 }, 'standard'), /redact_evidence 必须是 true 或 false/);
  expectConfigError(() => parseSecurity({ required_scanners: ['nope'] }, 'standard'), /未知扫描器/);
  expectConfigError(() => parseSecurity({ required_scanners: ['secrets', 'secrets'] }, 'standard'), /存在重复项/);
  expectConfigError(() => parseSecurity({ block_severities: ['critical', 'critical'] }, 'standard'), /存在重复严重度/);
  expectConfigError(() => parseSecurity({ review_severities: ['bad'] }, 'standard'), /包含未知严重度/);
  expectConfigError(() => parseSecurity({ external_scanners: {} }, 'standard'), /必须是数组/);
  expectConfigError(
    () => parseSecurity({ external_scanners: [{ name: 's', command: ['a'] }, { name: 'S', command: ['a'] }] }, 'standard'),
    /名称重复/,
  );
  expectConfigError(() => parseSecurity({ sandbox: { cpus: 65 } }, 'standard'), /cpus 必须大于 0 且不超过 64/);
  expectConfigError(() => parseSecurity({ sandbox: { cpus: 0 } }, 'standard'), /cpus 必须大于 0/);
  expectConfigError(
    () => parseSecurity({ sandbox: { mode: 'host' }, external_scanners: [{ name: 's', command: ['a'], report_path: '/output/r.json' }] }, 'standard'),
    /report_path 只能用于 docker\/podman/,
  );
});

test('安全配置：parseSecurity release 强制项与预置扫描器', () => {
  const release = parseSecurity(undefined, 'release');
  assert.equal(release.enabled, true);
  assert.equal(release.mode, 'enforce');
  assert.equal(release.failClosed, true);
  assert.equal(release.redactEvidence, true);
  assert.equal(release.licensePolicy.failOnUnknown, true);
  assert.deepEqual(release.requiredScanners, [
    'secrets', 'sast', 'dependencies', 'sbom', 'licenses', 'container', 'iac', 'external',
  ]);
  assert.deepEqual(release.blockSeverities, ['critical', 'high']);
  assert.equal(release.externalScanners.length, RELEASE_EXTERNAL_SCANNER_PRESETS.length);

  const merged = parseSecurity({
    required_scanners: ['secrets'],
    block_severities: ['critical'],
    external_scanners: [],
  }, 'release');
  assert.equal(merged.requiredScanners.includes('container'), true);
  assert.equal(merged.blockSeverities.includes('high'), true);
  assert.equal(merged.enabled, true);

  const preset = RELEASE_EXTERNAL_SCANNER_PRESETS[0]!;
  expectConfigError(
    () => parseSecurity({ external_scanners: [{ ...preset, required: false }] }, 'release'),
    /必须启用且 required=true/,
  );
  expectConfigError(
    () => parseSecurity({ external_scanners: [{ ...preset, network: 'none' }] }, 'release'),
    /使用内置镜像、命令、格式、网络/,
  );
  expectConfigError(
    () => parseSecurity({ external_scanners: [{ ...preset, name: 'OSV' }] }, 'release'),
    /名称重复/,
  );
  expectConfigError(
    () => parseSecurity({ external_scanners: [{ name: 'x', command: ['a'], image: DEFAULT_SANDBOX_IMAGE, network: 'host' }] }, 'release'),
    /禁止外部扫描器 x 使用 host 网络/,
  );
  expectConfigError(
    () => parseSecurity({ sandbox: { mode: 'host' } }, 'release'),
    /禁止宿主机执行/,
  );
  expectConfigError(
    () => parseSecurity({ sandbox: { allow_host_execution: true } }, 'release'),
    /禁止宿主机执行/,
  );
  expectConfigError(
    () => parseSecurity({ sandbox: { network: 'host' } }, 'release'),
    /禁止 security.sandbox.network 使用 host 网络/,
  );
  expectConfigError(
    () => parseSecurity({ sandbox: { user: '0' } }, 'release'),
    /非 root 的数字 UID/,
  );
  expectConfigError(
    () => parseSecurity({ sandbox: { image: 'node:24' } }, 'release'),
    /必须固定到 sha256 digest/,
  );
});

test('安全配置：parseSecurity DAST 路径/身份/回调/开关前置条件', () => {
  const baseIdentities = [{ name: 'a' }, { name: 'b' }];
  const baseObjects = [{
    name: 'o',
    path: '/o',
    owner_identity: 'a',
    other_identity: 'b',
    owner_id: '1',
    other_id: '2',
  }];
  const enabledAuth = { enabled: true, reference: 'r' };
  const dast = {
    enabled: true,
    identities: baseIdentities,
    objects: baseObjects,
    protected_paths: ['/p'],
    fuzz: { enabled: true, path: '/f' },
    upload: { enabled: true, path: '/u' },
  };
  const ok = parseSecurity({ authorization: enabledAuth, dast }, 'standard');
  assert.equal(ok.dast.enabled, true);
  assert.equal(ok.dast.fuzz.enabled, true);
  assert.equal(ok.dast.upload.enabled, true);

  expectConfigError(
    () => parseSecurity({ authorization: enabledAuth, dast: { enabled: true, protected_paths: ['p'] } }, 'standard'),
    /必须是同源绝对路径/,
  );
  expectConfigError(
    () => parseSecurity({ authorization: enabledAuth, dast: { enabled: true, protected_paths: ['//p'] } }, 'standard'),
    /必须是同源绝对路径/,
  );
  expectConfigError(
    () => parseSecurity({
      authorization: enabledAuth,
      dast: { enabled: true, objects: [{ ...baseObjects[0]!, path: 'o' }] },
    }, 'standard'),
    /必须是同源绝对路径/,
  );
  expectConfigError(
    () => parseSecurity({
      authorization: enabledAuth,
      dast: { enabled: true, identities: baseIdentities, objects: [{ ...baseObjects[0]!, owner_identity: 'missing' }] },
    }, 'standard'),
    /引用了不存在的身份/,
  );
  expectConfigError(
    () => parseSecurity({
      authorization: enabledAuth,
      dast: { enabled: true, identities: baseIdentities, objects: [{ ...baseObjects[0]!, other_identity: 'a' }] },
    }, 'standard'),
    /所有者与另一身份必须不同/,
  );
  expectConfigError(
    () => parseSecurity({
      authorization: enabledAuth,
      dast: { enabled: true, identities: baseIdentities, objects: [{ ...baseObjects[0]!, other_id: '1' }] },
    }, 'standard'),
    /所有者与另一身份必须不同/,
  );
  expectConfigError(
    () => parseSecurity({ authorization: enabledAuth, dast: { enabled: true, ssrf_callback_url: 'not a url' } }, 'standard'),
    /ssrf_callback_url 不是合法 URL/,
  );
  expectConfigError(
    () => parseSecurity({ authorization: enabledAuth, dast: { enabled: true, ssrf_callback_url: 'ftp://x' } }, 'standard'),
    /只允许无内嵌凭据的 http\/https URL/,
  );
  expectConfigError(
    () => parseSecurity({ authorization: enabledAuth, dast: { enabled: true, ssrf_callback_url: 'https://u:p@x' } }, 'standard'),
    /只允许无内嵌凭据的 http\/https URL/,
  );
  expectConfigError(() => parseSecurity({ dast: { enabled: true } }, 'standard'), /必须显式启用 security.authorization.enabled/);
  expectConfigError(
    () => parseSecurity({ authorization: { enabled: true }, dast: { enabled: true } }, 'standard'),
    /必须填写 security.authorization.reference/,
  );
  expectConfigError(() => parseSecurity({ dast: { active: true } }, 'standard'), /必须先启用 security.dast.enabled/);
  expectConfigError(() => parseSecurity({ dast: { fuzz: { enabled: true } } }, 'standard'), /fuzz.enabled=true 时必须先启用/);
  expectConfigError(() => parseSecurity({ dast: { upload: { enabled: true } } }, 'standard'), /upload.enabled=true 时必须先启用/);
  assert.equal(parseSecurity({ dast: {} }, 'standard').dast.enabled, false);
});
