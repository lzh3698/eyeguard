// 安全与门禁配置段：风险预算、覆盖率门槛、release 扫描器清单与外部扫描器沙箱。
import type {
  CoverageConfig,
  ExternalSecurityScannerConfig,
  GateConfig,
  GateProfile,
  RiskBudgetConfig,
  SecurityConfig,
  SecurityDastConfig,
  SecurityFuzzConfig,
  SecurityIdentityConfig,
  SecurityLicensePolicy,
  SecurityObjectConfig,
  SecuritySandboxConfig,
  SecurityScannerId,
  SecuritySeverity,
} from '../types.js';
import { ConfigError, isObject, asObject, asString, optionalString, asNumber, asInt, asFloatRange, asBool, asStringArray, parseStringMap } from './primitives.js';
import path from 'node:path';
import { assertContainerImageReference } from '../util.js';

export const STANDARD_REQUIRED_SCANNERS: SecurityScannerId[] = ['secrets', 'sast', 'dependencies', 'sbom', 'licenses'];
export const RELEASE_REQUIRED_SCANNERS: SecurityScannerId[] = [...STANDARD_REQUIRED_SCANNERS, 'container', 'iac', 'external'];
export const DEFAULT_SANDBOX_IMAGE = 'node:24-alpine@sha256:116b800c3754b440ee0aa3ed2f20f5bf3d99a554bfd9adeea09ea8017f6e85f5';
export const GITLEAKS_TRUSTED_CONFIG = String.raw`[extend]
useDefault = true

[[rules]]
id = "eyeguard-aws-access-key-id"
description = "AWS access key ID"
regex = '''\b(AKIA|ASIA)[A-Z0-9]{16}\b'''
severity = "HIGH"
`;
export const RELEASE_EXTERNAL_SCANNER_PRESETS = [
  {
    name: 'osv', enabled: true, required: true, image: 'ghcr.io/google/osv-scanner:v2.3.2@sha256:3f9707926c6741647b30220a6235803d3537adcc473dac789b0f93cc031e2f21',
    command: ['scan', 'source', '--format', 'json', '--recursive', '/workspace'],
    format: 'osv', network: 'bridge', timeout_ms: 300000,
  },
  {
    name: 'trivy', enabled: true, required: true, image: 'aquasec/trivy:0.74.0@sha256:62b1e65e8869bc4b4c6aa4fa2b21595256c7c2f6018a9d9ad61caf87187c1969',
    command: ['fs', '--timeout', '9m', '--format', 'json', '--quiet', '--no-progress', '--skip-version-check', '--scanners', 'vuln,misconfig,secret', '--cache-dir', '/output/trivy-cache', '/workspace'],
    format: 'trivy', network: 'bridge', timeout_ms: 600000,
    env: {
      TRIVY_DB_REPOSITORY: 'ghcr.io/aquasecurity/trivy-db',
      TRIVY_JAVA_DB_REPOSITORY: 'ghcr.io/aquasecurity/trivy-java-db',
    },
  },
  {
    name: 'semgrep', enabled: true, required: true, image: 'semgrep/semgrep:1.172.0-nonroot@sha256:d1012a3bf2acf47721216fbf7ff12d4c2971cc7f9c7b77cf6c6e9dcf006bd487',
    command: ['semgrep', 'scan', '--config', 'p/security-audit', '--config', 'r/javascript.browser.security.eval-detected', '--json', '--metrics=off', '/workspace'],
    format: 'semgrep', network: 'bridge', timeout_ms: 300000,
  },
  {
    name: 'gitleaks', enabled: true, required: true, image: 'zricethezav/gitleaks:v8.30.1@sha256:c00b6bd0aeb3071cbcb79009cb16a60dd9e0a7c60e2be9ab65d25e6bc8abbb7f',
    command: ['dir', '--report-format', 'json', '--report-path', '/output/gitleaks-report.json', '--redact', '--no-banner', '/workspace'],
    format: 'gitleaks', network: 'none', timeout_ms: 300000, report_path: '/output/gitleaks-report.json',
    env: { GITLEAKS_CONFIG_TOML: GITLEAKS_TRUSTED_CONFIG },
  },
] as const satisfies ReadonlyArray<Record<string, unknown>>;

export function assertDigestPinnedImage(image: string, label: string): void {
  if (!/@sha256:[a-f0-9]{64}$/i.test(image)) {
    throw new ConfigError(`${label} 必须固定到 sha256 digest，禁止使用可变版本标签`);
  }
}

export function optionalCount(value: unknown, label: string): number | undefined {
  if (value === undefined || value === null) return undefined;
  return asInt(value, label, 0, 1000000);
}

export function parseRiskBudget(value: unknown): RiskBudgetConfig {
  if (value === undefined || value === null) return {};
  const obj = asObject(value, 'gate.risk_budget');
  return {
    maxDeterministicFailures: optionalCount(obj.max_deterministic_failures, 'gate.risk_budget.max_deterministic_failures'),
    maxUnknown: optionalCount(obj.max_unknown, 'gate.risk_budget.max_unknown'),
    maxVisualConflicts: optionalCount(obj.max_visual_conflicts, 'gate.risk_budget.max_visual_conflicts'),
    maxAutonomousHighIssues: optionalCount(obj.max_autonomous_high_issues, 'gate.risk_budget.max_autonomous_high_issues'),
    maxChaosHighIssues: optionalCount(obj.max_chaos_high_issues, 'gate.risk_budget.max_chaos_high_issues'),
    maxCostUsd: obj.max_cost_usd === undefined
      ? undefined
      : asFloatRange(obj.max_cost_usd, 'gate.risk_budget.max_cost_usd', 0, 1000000),
  };
}

export function parseCoverage(value: unknown): CoverageConfig {
  if (value === undefined || value === null) {
    return { requiredScenes: [], requiredCheckTypes: [], requiredStates: [] };
  }
  const obj = asObject(value, 'gate.coverage');
  return {
    requiredScenes: obj.required_scenes === undefined
      ? []
      : asStringArray(obj.required_scenes, 'gate.coverage.required_scenes'),
    requiredCheckTypes: obj.required_check_types === undefined
      ? []
      : asStringArray(obj.required_check_types, 'gate.coverage.required_check_types'),
    requiredStates: obj.required_states === undefined
      ? []
      : asStringArray(obj.required_states, 'gate.coverage.required_states'),
  };
}

export function parseGate(value: unknown, profile: GateProfile, sceneNames: string[]): GateConfig {
  const obj = isObject(value) ? value : {};
  const coverage = parseCoverage(obj.coverage);
  const allowUnknown = obj.allow_unknown === undefined ? false : asBool(obj.allow_unknown, 'gate.allow_unknown');
  const requireAllChecksCompiled = obj.require_all_checks_compiled === undefined
    ? true
    : asBool(obj.require_all_checks_compiled, 'gate.require_all_checks_compiled');
  const riskBudget = parseRiskBudget(obj.risk_budget);
  return {
    allowUnknown: profile === 'release' ? false : allowUnknown,
    requireAllChecksCompiled: profile === 'release' ? true : requireAllChecksCompiled,
    riskBudget: profile === 'release'
      ? {
        maxDeterministicFailures: 0,
        maxUnknown: 0,
        maxVisualConflicts: 0,
        maxAutonomousHighIssues: 0,
        maxChaosHighIssues: 0,
        maxCostUsd: 0,
      }
      : riskBudget,
    coverage: profile === 'release'
      ? {
        requiredScenes: [...new Set([...sceneNames, ...coverage.requiredScenes])],
        requiredCheckTypes: [...new Set([...coverage.requiredCheckTypes, 'deterministic'])],
        requiredStates: coverage.requiredStates,
      }
      : coverage,
  };
}

export function parseSecuritySeverities(value: unknown, label: string): SecuritySeverity[] {
  const allowed = new Set<SecuritySeverity>(['critical', 'high', 'medium', 'low', 'info']);
  const items = asStringArray(value, label);
  const result = items.map((item) => {
    const severity = item as SecuritySeverity;
    if (!allowed.has(severity)) throw new ConfigError(`${label} 包含未知严重度：${item}`);
    return severity;
  });
  if (new Set(result).size !== result.length) throw new ConfigError(`${label} 存在重复严重度`);
  return result;
}

export function parseContainerImage(value: unknown, label: string): string {
  const image = optionalString(value, label) ?? DEFAULT_SANDBOX_IMAGE;
  try {
    assertContainerImageReference(image, label);
  } catch (error) {
    throw new ConfigError((error as Error).message);
  }
  return image;
}

export function parseSecuritySandbox(value: unknown, profile: GateProfile = 'standard'): SecuritySandboxConfig {
  const obj = isObject(value) ? value : {};
  const mode = optionalString(obj.mode, 'security.sandbox.mode') ?? 'docker';
  if (mode !== 'docker' && mode !== 'podman' && mode !== 'host') {
    throw new ConfigError('security.sandbox.mode 只支持 docker / podman / host');
  }
  const network = optionalString(obj.network, 'security.sandbox.network') ?? 'none';
  if (network !== 'none' && network !== 'bridge' && network !== 'host') {
    throw new ConfigError('security.sandbox.network 只支持 none / bridge / host');
  }
  return {
    mode,
    image: parseContainerImage(obj.image, 'security.sandbox.image'),
    allowHostExecution: obj.allow_host_execution === undefined
      ? false
      : asBool(obj.allow_host_execution, 'security.sandbox.allow_host_execution'),
    network,
    memoryMb: obj.memory_mb === undefined ? (profile === 'release' ? 2048 : 1024) : asInt(obj.memory_mb, 'security.sandbox.memory_mb', 128, 65536),
    cpus: obj.cpus === undefined ? (profile === 'release' ? 2 : 1) : asNumber(obj.cpus, 'security.sandbox.cpus'),
    pidsLimit: obj.pids_limit === undefined ? (profile === 'release' ? 256 : 128) : asInt(obj.pids_limit, 'security.sandbox.pids_limit', 16, 4096),
    user: optionalString(obj.user, 'security.sandbox.user') ?? '65534:65534',
  };
}

export function parseSecurityAuthorization(value: unknown): SecurityConfig['authorization'] {
  const obj = isObject(value) ? value : {};
  const rate = obj.rate_per_second === undefined ? 5 : asNumber(obj.rate_per_second, 'security.authorization.rate_per_second');
  if (rate <= 0 || rate > 1000) throw new ConfigError('security.authorization.rate_per_second 必须大于 0 且不超过 1000');
  return {
    enabled: obj.enabled === undefined ? false : asBool(obj.enabled, 'security.authorization.enabled'),
    reference: optionalString(obj.reference, 'security.authorization.reference'),
    allowedHosts: obj.allowed_hosts === undefined ? [] : asStringArray(obj.allowed_hosts, 'security.authorization.allowed_hosts'),
    allowProduction: obj.allow_production === undefined
      ? false
      : asBool(obj.allow_production, 'security.authorization.allow_production'),
    maxRequests: obj.max_requests === undefined ? 200 : asInt(obj.max_requests, 'security.authorization.max_requests', 1, 10000),
    ratePerSecond: rate,
  };
}

export function parseSecurityIdentities(value: unknown): SecurityIdentityConfig[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new ConfigError('security.dast.identities 必须是数组');
  const names = new Set<string>();
  return value.map((item, index) => {
    const obj = asObject(item, `security.dast.identities[${index}]`);
    const name = asString(obj.name, `security.dast.identities[${index}].name`);
    if (names.has(name)) throw new ConfigError(`security.dast.identities 名称重复：${name}`);
    names.add(name);
    return {
      name,
      headers: parseStringMap(obj.headers, `security.dast.identities[${index}].headers`),
      cookies: parseStringMap(obj.cookies, `security.dast.identities[${index}].cookies`),
    };
  });
}

export function parseSecurityObjects(value: unknown): SecurityObjectConfig[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new ConfigError('security.dast.objects 必须是数组');
  return value.map((item, index) => {
    const obj = asObject(item, `security.dast.objects[${index}]`);
    return {
      name: asString(obj.name, `security.dast.objects[${index}].name`),
      path: asString(obj.path, `security.dast.objects[${index}].path`),
      ownerIdentity: asString(obj.owner_identity, `security.dast.objects[${index}].owner_identity`),
      otherIdentity: asString(obj.other_identity, `security.dast.objects[${index}].other_identity`),
      ownerId: asString(obj.owner_id, `security.dast.objects[${index}].owner_id`),
      otherId: asString(obj.other_id, `security.dast.objects[${index}].other_id`),
    };
  });
}

export function parseSecurityFuzz(value: unknown): SecurityFuzzConfig {
  const obj = isObject(value) ? value : {};
  const method = (optionalString(obj.method, 'security.dast.fuzz.method') ?? 'POST').toUpperCase();
  if (!['GET', 'POST', 'PUT', 'PATCH'].includes(method)) {
    throw new ConfigError('security.dast.fuzz.method 只支持 GET / POST / PUT / PATCH');
  }
  return {
    enabled: obj.enabled === undefined ? false : asBool(obj.enabled, 'security.dast.fuzz.enabled'),
    method,
    path: optionalString(obj.path, 'security.dast.fuzz.path') ?? '/',
    seedBody: obj.seed_body,
    maxRequests: obj.max_requests === undefined ? 40 : asInt(obj.max_requests, 'security.dast.fuzz.max_requests', 1, 1000),
    timeoutMs: obj.timeout_ms === undefined ? 3000 : asInt(obj.timeout_ms, 'security.dast.fuzz.timeout_ms', 100, 30000),
  };
}

export function parseSecurityDast(value: unknown): SecurityDastConfig {
  const obj = isObject(value) ? value : {};
  return {
    enabled: obj.enabled === undefined ? false : asBool(obj.enabled, 'security.dast.enabled'),
    active: obj.active === undefined ? false : asBool(obj.active, 'security.dast.active'),
    timeoutMs: obj.timeout_ms === undefined ? 5000 : asInt(obj.timeout_ms, 'security.dast.timeout_ms', 100, 30000),
    identities: parseSecurityIdentities(obj.identities),
    protectedPaths: obj.protected_paths === undefined ? [] : asStringArray(obj.protected_paths, 'security.dast.protected_paths'),
    objects: parseSecurityObjects(obj.objects),
    ssrfCallbackUrl: optionalString(obj.ssrf_callback_url, 'security.dast.ssrf_callback_url'),
    upload: parseSecurityUpload(obj.upload),
    fuzz: parseSecurityFuzz(obj.fuzz),
  };
}

export function parseSecurityUpload(value: unknown): SecurityConfig['dast']['upload'] {
  const obj = isObject(value) ? value : {};
  return {
    enabled: obj.enabled === undefined ? false : asBool(obj.enabled, 'security.dast.upload.enabled'),
    path: optionalString(obj.path, 'security.dast.upload.path') ?? '/upload',
    field: optionalString(obj.field, 'security.dast.upload.field') ?? 'file',
    filename: optionalString(obj.filename, 'security.dast.upload.filename') ?? 'eyeguard-canary.txt',
    allowedContentTypes: obj.allowed_content_types === undefined
      ? ['image/png', 'image/jpeg', 'application/pdf']
      : asStringArray(obj.allowed_content_types, 'security.dast.upload.allowed_content_types'),
  };
}

export function parseSecurityLicensePolicy(value: unknown): SecurityLicensePolicy {
  const obj = isObject(value) ? value : {};
  return {
    allowed: obj.allowed === undefined
      ? ['MIT', 'ISC', 'Apache-2.0', 'BSD-2-Clause', 'BSD-3-Clause', 'MPL-2.0', 'CC0-1.0', 'Unlicense']
      : asStringArray(obj.allowed, 'security.license_policy.allowed'),
    denied: obj.denied === undefined ? [] : asStringArray(obj.denied, 'security.license_policy.denied'),
    review: obj.review === undefined
      ? ['AGPL-3.0-only', 'AGPL-3.0-or-later', 'GPL-2.0-only', 'GPL-3.0-only', 'SSPL-1.0', 'BUSL-1.1', 'Commons-Clause']
      : asStringArray(obj.review, 'security.license_policy.review'),
    failOnUnknown: obj.fail_on_unknown === undefined
      ? false
      : asBool(obj.fail_on_unknown, 'security.license_policy.fail_on_unknown'),
  };
}

export function parseExternalScanner(value: unknown, label: string): ExternalSecurityScannerConfig {
  const scanner = asObject(value, label);
  const name = asString(scanner.name, `${label}.name`);
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(name)
    || name.endsWith('.')
    || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name)) {
    throw new ConfigError(`${label}.name 必须是 1~64 位字母、数字、点、下划线或连字符，且不能是 Windows 保留设备名或以点结尾`);
  }
  const command = asStringArray(scanner.command, `${label}.command`);
  if (command.length === 0) throw new ConfigError(`${label}.command 不能为空`);
  const format = optionalString(scanner.format, `${label}.format`) ?? 'sarif';
  if (!['sarif', 'semgrep', 'trivy', 'osv', 'gitleaks', 'text'].includes(format)) {
    throw new ConfigError(`${label}.format 不支持：${format}`);
  }
  const network = optionalString(scanner.network, `${label}.network`);
  if (network !== undefined && network !== 'none' && network !== 'bridge' && network !== 'host') {
    throw new ConfigError(`${label}.network 只支持 none / bridge / host`);
  }
  const env = parseStringMap(scanner.env, `${label}.env`);
  for (const key of Object.keys(env)) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) throw new ConfigError(`${label}.env 包含非法环境变量名：${key}`);
  }
  const reportPath = optionalString(scanner.report_path, `${label}.report_path`);
  const reportSegments = reportPath?.slice('/output/'.length).split('/');
  if (reportPath && (reportPath.length <= '/output/'.length || !reportPath.startsWith('/output/') || reportPath.includes('\\') || path.posix.normalize(reportPath) !== reportPath
    || reportSegments?.some((segment) => !segment || segment === '.' || segment === '..' || /[<>:"|?*\u0000-\u001f]/.test(segment)
      || /[. ]$/.test(segment) || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(segment)))) {
    throw new ConfigError(`${label}.report_path 必须是 /output 下的规范绝对路径`);
  }
  return {
    name,
    enabled: scanner.enabled === undefined ? true : asBool(scanner.enabled, `${label}.enabled`),
    required: scanner.required === undefined ? false : asBool(scanner.required, `${label}.required`),
    image: parseContainerImage(scanner.image, `${label}.image`),
    command,
    format: format as 'sarif' | 'semgrep' | 'trivy' | 'osv' | 'gitleaks' | 'text',
    ...(network ? { network: network as 'none' | 'bridge' | 'host' } : {}),
    timeoutMs: scanner.timeout_ms === undefined
      ? 120000
      : asInt(scanner.timeout_ms, `${label}.timeout_ms`, 1000, 600000),
    ...(Object.keys(env).length > 0 ? { env } : {}),
    ...(reportPath ? { reportPath } : {}),
  };
}

export function parseSecurityDependencyDatabase(value: unknown): SecurityConfig['dependencyDatabase'] {
  const obj = isObject(value) ? value : {};
  const mode = optionalString(obj.mode, 'security.dependency_database.mode') ?? 'builtin';
  if (mode !== 'builtin' && mode !== 'osv') {
    throw new ConfigError('security.dependency_database.mode 只支持 builtin / osv');
  }
  const endpointRaw = optionalString(obj.endpoint, 'security.dependency_database.endpoint')
    ?? 'https://api.osv.dev';
  let endpoint: URL;
  try {
    endpoint = new URL(endpointRaw);
  } catch {
    throw new ConfigError('security.dependency_database.endpoint 不是合法 URL');
  }
  if (!['http:', 'https:'].includes(endpoint.protocol) || endpoint.username || endpoint.password) {
    throw new ConfigError('security.dependency_database.endpoint 只允许无内嵌凭据的 http/https URL');
  }
  if (endpoint.protocol === 'http:'
    && !['127.0.0.1', 'localhost', '::1', '[::1]'].includes(endpoint.hostname)) {
    throw new ConfigError('security.dependency_database.endpoint 的 http 协议只允许本机地址');
  }
  return {
    mode,
    endpoint: endpointRaw.replace(/\/+$/, ''),
    timeoutMs: obj.timeout_ms === undefined
      ? 15000
      : asInt(obj.timeout_ms, 'security.dependency_database.timeout_ms', 1000, 60000),
    maxQueries: obj.max_queries === undefined
      ? 200
      : asInt(obj.max_queries, 'security.dependency_database.max_queries', 1, 1000),
  };
}

export function parseSecurity(value: unknown, profile: GateProfile): SecurityConfig {
  const obj = value === undefined || value === null ? {} : asObject(value, 'security');
  const enabled = obj.enabled === undefined ? profile === 'release' : asBool(obj.enabled, 'security.enabled');
  const mode = optionalString(obj.mode, 'security.mode') ?? (profile === 'release' ? 'enforce' : 'audit');
  if (mode !== 'audit' && mode !== 'enforce') throw new ConfigError('security.mode 只支持 audit / enforce');
  const failClosed = obj.fail_closed === undefined ? true : asBool(obj.fail_closed, 'security.fail_closed');
  const redactEvidence = obj.redact_evidence === undefined ? true : asBool(obj.redact_evidence, 'security.redact_evidence');
  const scannerIds = new Set<SecurityScannerId>([
    'secrets', 'sast', 'dependencies', 'sbom', 'licenses', 'container', 'iac', 'dast', 'fuzz', 'external',
  ]);
  const requiredScanners = (obj.required_scanners === undefined
    ? profile === 'release' ? RELEASE_REQUIRED_SCANNERS : STANDARD_REQUIRED_SCANNERS
    : asStringArray(obj.required_scanners, 'security.required_scanners')).map((item) => {
      const id = item as SecurityScannerId;
      if (!scannerIds.has(id)) throw new ConfigError(`security.required_scanners 包含未知扫描器：${item}`);
      return id;
    });
  if (new Set(requiredScanners).size !== requiredScanners.length) {
    throw new ConfigError('security.required_scanners 存在重复项');
  }
  if (profile === 'release') {
    for (const id of RELEASE_REQUIRED_SCANNERS) {
      if (!requiredScanners.includes(id)) requiredScanners.push(id);
    }
  }
  const blockSeverities = obj.block_severities === undefined
    ? ['critical', 'high'] as SecuritySeverity[]
    : parseSecuritySeverities(obj.block_severities, 'security.block_severities');
  if (profile === 'release') {
    for (const severity of ['critical', 'high'] as SecuritySeverity[]) {
      if (!blockSeverities.includes(severity)) blockSeverities.push(severity);
    }
  }
  const externalRaw = obj.external_scanners === undefined
    ? profile === 'release' ? RELEASE_EXTERNAL_SCANNER_PRESETS : []
    : obj.external_scanners;
  if (!Array.isArray(externalRaw)) throw new ConfigError('security.external_scanners 必须是数组');
  const externalNames = new Set<string>();
  const externalScanners = externalRaw.map((item, index) => {
    const label = `security.external_scanners[${index}]`;
    const scanner = parseExternalScanner(item, label);
    const normalizedName = scanner.name.toLowerCase();
    if (externalNames.has(normalizedName)) throw new ConfigError(`security.external_scanners 名称重复：${scanner.name}`);
    externalNames.add(normalizedName);
    return scanner;
  });
  if (profile === 'release') {
    for (const raw of RELEASE_EXTERNAL_SCANNER_PRESETS) {
      const preset = parseExternalScanner(raw, `security.external_scanners.release.${raw.name}`);
      const existing = externalScanners.find((scanner) => scanner.name === preset.name);
      if (!existing) {
        if (externalNames.has(preset.name.toLowerCase())) {
          throw new ConfigError(`security.external_scanners 名称重复：${preset.name}`);
        }
        externalScanners.push(preset);
        externalNames.add(preset.name.toLowerCase());
        continue;
      }
      if (!existing.enabled || !existing.required) {
        throw new ConfigError(`发布预设要求外部扫描器 ${preset.name} 必须启用且 required=true`);
      }
      const existingEnv = existing.env ?? {};
      const presetEnv = preset.env ?? {};
      const presetEnvKeys = Object.keys(presetEnv);
      if (existing.format !== preset.format || existing.network !== preset.network
        || existing.image !== preset.image
        || JSON.stringify(existing.command) !== JSON.stringify(preset.command)
        || existing.reportPath !== preset.reportPath
        || existing.timeoutMs !== preset.timeoutMs
        || Object.keys(existingEnv).length !== presetEnvKeys.length
        || presetEnvKeys.some((key) => existingEnv[key] !== presetEnv[key])) {
        throw new ConfigError(`发布预设要求外部扫描器 ${preset.name} 使用内置镜像、命令、格式、网络、环境变量、timeout_ms 与报告路径`);
      }
    }
    for (const scanner of externalScanners) {
      assertDigestPinnedImage(scanner.image, `security.external_scanners.${scanner.name}.image`);
      if (scanner.network === 'host') throw new ConfigError(`发布预设禁止外部扫描器 ${scanner.name} 使用 host 网络`);
    }
  }
  const sandbox = parseSecuritySandbox(obj.sandbox, profile);
  if (sandbox.cpus <= 0 || sandbox.cpus > 64) throw new ConfigError('security.sandbox.cpus 必须大于 0 且不超过 64');
  if (profile === 'release') {
    assertDigestPinnedImage(sandbox.image, 'security.sandbox.image');
    if (sandbox.mode === 'host' || sandbox.allowHostExecution) {
      throw new ConfigError('发布预设要求 security.sandbox.mode 使用 docker 或 podman，禁止宿主机执行');
    }
    if (sandbox.network === 'host') throw new ConfigError('发布预设禁止 security.sandbox.network 使用 host 网络');
    if (!/^[1-9]\d*(?::[1-9]\d*)?$/.test(sandbox.user)) {
      throw new ConfigError('发布预设要求 security.sandbox.user 使用非 root 的数字 UID 或 UID:GID');
    }
  }
  if (sandbox.mode === 'host' && externalScanners.some((scanner) => scanner.reportPath)) {
    throw new ConfigError('security.external_scanners.report_path 只能用于 docker/podman 沙箱');
  }
  const authorization = parseSecurityAuthorization(obj.authorization);
  const dast = parseSecurityDast(obj.dast);
  const licensePolicy = parseSecurityLicensePolicy(obj.license_policy);
  const relativePaths = [...dast.protectedPaths, ...dast.objects.map((item) => item.path), dast.fuzz.path,
    ...(dast.upload.enabled ? [dast.upload.path] : [])];
  if (relativePaths.some((item) => !item.startsWith('/') || item.startsWith('//'))) {
    throw new ConfigError('security.dast 的受保护路径、对象、模糊测试和上传路径必须是同源绝对路径');
  }
  const identityNames = new Set(dast.identities.map((item) => item.name));
  for (const object of dast.objects) {
    if (!identityNames.has(object.ownerIdentity) || !identityNames.has(object.otherIdentity)) {
      throw new ConfigError(`security.dast.objects.${object.name} 引用了不存在的身份`);
    }
    if (object.ownerIdentity === object.otherIdentity || object.ownerId === object.otherId) {
      throw new ConfigError(`security.dast.objects.${object.name} 的所有者与另一身份必须不同`);
    }
  }
  if (dast.ssrfCallbackUrl) {
    let callback: URL;
    try {
      callback = new URL(dast.ssrfCallbackUrl);
    } catch {
      throw new ConfigError('security.dast.ssrf_callback_url 不是合法 URL');
    }
    if (!['http:', 'https:'].includes(callback.protocol) || callback.username || callback.password) {
      throw new ConfigError('security.dast.ssrf_callback_url 只允许无内嵌凭据的 http/https URL');
    }
  }
  if (dast.enabled && !authorization.enabled) {
    throw new ConfigError('security.dast.enabled=true 时必须显式启用 security.authorization.enabled');
  }
  if (dast.enabled && !authorization.reference) {
    throw new ConfigError('security.dast.enabled=true 时必须填写 security.authorization.reference');
  }
  if (dast.active && !dast.enabled) throw new ConfigError('security.dast.active=true 时必须先启用 security.dast.enabled');
  if (dast.fuzz.enabled && !dast.enabled) throw new ConfigError('security.dast.fuzz.enabled=true 时必须先启用 security.dast.enabled');
  if (dast.upload.enabled && !dast.enabled) throw new ConfigError('security.dast.upload.enabled=true 时必须先启用 security.dast.enabled');
  return {
    enabled: profile === 'release' ? true : enabled,
    mode: profile === 'release' ? 'enforce' : mode,
    failClosed: profile === 'release' ? true : failClosed,
    blockSeverities,
    reviewSeverities: obj.review_severities === undefined
      ? ['medium']
      : parseSecuritySeverities(obj.review_severities, 'security.review_severities'),
    requiredScanners,
    exceptionsPath: optionalString(obj.exceptions_path, 'security.exceptions_path') ?? '.eyeguard/security-exceptions.json',
    sandbox,
    dependencyDatabase: parseSecurityDependencyDatabase(obj.dependency_database),
    authorization,
    redactEvidence: profile === 'release' ? true : redactEvidence,
    licensePolicy: profile === 'release' ? { ...licensePolicy, failOnUnknown: true } : licensePolicy,
    externalScanners,
    dast,
  };
}
