import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import type { Config, SecurityFinding, SecuritySeverity } from '../types.js';
import { finding, type ScannerOutcome, type SourceInventory } from './common.js';

export interface Dependency {
  ecosystem: 'npm' | 'pypi' | 'cargo' | 'go' | 'nuget' | 'composer' | 'gem' | 'maven';
  name: string;
  version: string;
  license?: string;
  sourceFile: string;
  direct: boolean;
  purl: string;
}

interface DependencyInventory {
  dependencies: Dependency[];
  supported: boolean;
  errors: string[];
  reason?: string;
}

const MANIFESTS = new Set([
  'package.json', 'package-lock.json', 'npm-shrinkwrap.json', 'yarn.lock', 'pnpm-lock.yaml',
  'requirements.txt', 'Pipfile.lock', 'poetry.lock', 'pyproject.toml', 'Cargo.lock', 'go.mod',
  'packages.lock.json', 'composer.lock', 'Gemfile.lock', 'pom.xml',
]);

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function parseJson(content: string): unknown {
  try {
    return JSON.parse(content) as unknown;
  } catch {
    return undefined;
  }
}

function purl(ecosystem: Dependency['ecosystem'], name: string, version: string): string {
  const packageName = ecosystem === 'npm' && name.startsWith('@')
    ? `${encodeURIComponent(name.slice(0, name.indexOf('/')))}/${encodeURIComponent(name.slice(name.indexOf('/') + 1))}`
    : ecosystem === 'maven'
      ? name.split(':').map(encodeURIComponent).join('/')
      : encodeURIComponent(name);
  return `pkg:${ecosystem}/${packageName}@${encodeURIComponent(version)}`;
}

function addDependency(
  target: Dependency[], ecosystem: Dependency['ecosystem'], name: string, version: string,
  sourceFile: string, direct: boolean, license?: string | string[],
): void {
  const cleanName = name.trim();
  const cleanVersion = version.trim().replace(/^v(?=\d)/, '');
  if (!cleanName || !cleanVersion || /^[<>=~!^]/.test(cleanVersion)) return;
  const licenses = Array.isArray(license)
    ? license.filter((item): item is string => typeof item === 'string')
    : typeof license === 'string' ? [license] : [];
  target.push({
    ecosystem, name: cleanName, version: cleanVersion, sourceFile, direct,
    ...(licenses.length > 0 ? { license: licenses.join(' OR ') } : {}),
    purl: purl(ecosystem, cleanName, cleanVersion),
  });
}

function parsePackageLock(file: SourceFileLike, target: Dependency[], lockedNames?: Set<string>): boolean {
  const lock = parseJson(file.content);
  if (!isObject(lock)) return false;
  if (isObject(lock.packages)) {
    const initialCount = target.length;
    for (const [key, value] of Object.entries(lock.packages)) {
      if (!key.includes('node_modules/') || !isObject(value)) continue;
      const packageName = key.slice(key.lastIndexOf('node_modules/') + 'node_modules/'.length);
      lockedNames?.add(packageName.toLowerCase());
      const name = typeof value.name === 'string' ? value.name : packageName;
      if (typeof value.version === 'string') addDependency(target, 'npm', name, value.version, file.relativePath, false, value.license as string | undefined);
    }
    const root = lock.packages[''];
    const hasRootPackage = isObject(root) && typeof root.name === 'string' && typeof root.version === 'string';
    if (hasRootPackage || target.length > initialCount) return true;
  }
  if (isObject(lock.dependencies)) {
    const initialCount = target.length;
    const visit = (dependencies: Record<string, unknown>, prefix = ''): void => {
      for (const [name, value] of Object.entries(dependencies)) {
        if (!isObject(value)) continue;
        const fullName = prefix ? `${prefix}>${name}` : name;
        lockedNames?.add(name.toLowerCase());
        if (typeof value.version === 'string') addDependency(target, 'npm', name, value.version, file.relativePath, false, value.license as string | undefined);
        if (isObject(value.dependencies)) visit(value.dependencies, fullName);
      }
    };
    visit(lock.dependencies);
    if (target.length > initialCount) return true;
  }
  return false;
}

interface SourceFileLike {
  relativePath: string;
  content: string;
}

function parseYarnLock(content: string, sourceFile: string, target: Dependency[]): boolean {
  let found = false;
  for (const block of content.split(/\r?\n\s*\r?\n/)) {
    const header = block.split(/\r?\n/)[0];
    const version = block.match(/^\s+version\s+["']?([^"'\s]+)["']?\s*$/m)?.[1];
    if (!header?.endsWith(':') || !version) continue;
    for (const selector of header.slice(0, -1).split(/,\s*/)) {
      const clean = selector.trim().replace(/^"|"$/g, '');
      const at = clean.lastIndexOf('@');
      if (at <= 0) continue;
      addDependency(target, 'npm', clean.slice(0, at), version, sourceFile, false);
      found = true;
    }
  }
  return found;
}

function parsePnpmLock(content: string, sourceFile: string, target: Dependency[]): boolean {
  const lock = parseYaml(content);
  if (!isObject(lock) || !isObject(lock.packages)) return false;
  let found = false;
  for (const [key, value] of Object.entries(lock.packages)) {
    if (!isObject(value)) continue;
    const clean = key.replace(/^\//, '');
    const match = clean.match(/^(.*?)(?:@|\/)(\d[^/]*)$/);
    if (!match?.[1] || !match[2]) continue;
    const name = match[1].replace(/\//g, '/');
    addDependency(target, 'npm', name, match[2].split('(')[0]!, sourceFile, false);
    found = true;
  }
  return found;
}

function parseRequirements(file: SourceFileLike, target: Dependency[]): boolean {
  let found = false;
  for (const raw of file.content.split(/\r?\n/)) {
    const line = raw.split('#')[0]!.trim();
    const match = line.match(/^([A-Za-z0-9_.-]+)(?:\[[^\]]+\])?\s*==\s*([^\s;]+)/);
    if (!match?.[1] || !match[2]) continue;
    addDependency(target, 'pypi', match[1], match[2], file.relativePath, true);
    found = true;
  }
  return found;
}

function parsePoetryLock(file: SourceFileLike, target: Dependency[]): boolean {
  let found = false;
  for (const block of file.content.split(/\[\[package\]\]/).slice(1)) {
    const name = block.match(/^\s*name\s*=\s*["']([^"']+)["']/m)?.[1];
    const version = block.match(/^\s*version\s*=\s*["']([^"']+)["']/m)?.[1];
    if (!name || !version) continue;
    addDependency(target, 'pypi', name, version, file.relativePath, false);
    found = true;
  }
  return found;
}

function parseCargoLock(file: SourceFileLike, target: Dependency[]): boolean {
  let found = false;
  for (const block of file.content.split(/\[\[package\]\]/).slice(1)) {
    const name = block.match(/^\s*name\s*=\s*["']([^"']+)["']/m)?.[1];
    const version = block.match(/^\s*version\s*=\s*["']([^"']+)["']/m)?.[1];
    if (!name || !version) continue;
    addDependency(target, 'cargo', name, version, file.relativePath, false);
    found = true;
  }
  return found;
}

function parseGoMod(file: SourceFileLike, target: Dependency[]): boolean {
  let found = false;
  for (const raw of file.content.split(/\r?\n/)) {
    const line = raw.trim();
    const single = line.match(/^([^\s]+)\s+v([^\s]+)/);
    const block = line.match(/^([^\s]+)\s+v([^\s]+)\s*$/);
    const match = single ?? block;
    if (!match?.[1] || !match[2] || line.startsWith('module ') || line.startsWith('go ')) continue;
    addDependency(target, 'go', match[1], `v${match[2]}`, file.relativePath, true);
    found = true;
  }
  return found;
}

function parseNugetLock(file: SourceFileLike, target: Dependency[]): boolean {
  const lock = parseJson(file.content);
  if (!isObject(lock) || !isObject(lock.dependencies)) return false;
  let found = false;
  for (const [framework, entries] of Object.entries(lock.dependencies)) {
    if (!isObject(entries)) continue;
    for (const [name, value] of Object.entries(entries)) {
      if (typeof value !== 'string') continue;
      addDependency(target, 'nuget', name, value, `${file.relativePath}#${framework}`, false);
      found = true;
    }
  }
  return found;
}

function parseComposerLock(file: SourceFileLike, target: Dependency[]): boolean {
  const lock = parseJson(file.content);
  if (!isObject(lock)) return false;
  let found = false;
  for (const section of ['packages', 'packages-dev']) {
    const entries = lock[section];
    if (!Array.isArray(entries)) continue;
    for (const value of entries) {
      if (!isObject(value) || typeof value.name !== 'string' || typeof value.version !== 'string') continue;
      addDependency(target, 'composer', value.name, value.version.replace(/^v/, ''), file.relativePath, section === 'packages', value.license as string | undefined);
      found = true;
    }
  }
  return found;
}

function parseGemLock(file: SourceFileLike, target: Dependency[]): boolean {
  let found = false;
  for (const match of file.content.matchAll(/^    ([A-Za-z0-9_.-]+) \(([^)]+)\)$/gm)) {
    if (!match[1] || !match[2]) continue;
    addDependency(target, 'gem', match[1], match[2], file.relativePath, false);
    found = true;
  }
  return found;
}

function parsePipfileLock(file: SourceFileLike, target: Dependency[]): boolean {
  const lock = parseJson(file.content);
  if (!isObject(lock)) return false;
  let found = false;
  for (const section of ['default', 'develop']) {
    const entries = lock[section];
    if (!isObject(entries)) continue;
    for (const [name, value] of Object.entries(entries)) {
      if (!isObject(value) || typeof value.version !== 'string') continue;
      addDependency(target, 'pypi', name, value.version.replace(/^==/, ''), file.relativePath, true);
      found = true;
    }
  }
  return found;
}

function parsePom(file: SourceFileLike, target: Dependency[]): boolean {
  let found = false;
  for (const match of file.content.matchAll(/<dependency>([\s\S]*?)<\/dependency>/g)) {
    const block = match[1] ?? '';
    const group = block.match(/<groupId>([^<]+)<\/groupId>/)?.[1];
    const artifact = block.match(/<artifactId>([^<]+)<\/artifactId>/)?.[1];
    const version = block.match(/<version>([^<]+)<\/version>/)?.[1];
    if (!group || !artifact || !version || version.startsWith('${')) continue;
    addDependency(target, 'maven', `${group}:${artifact}`, version, file.relativePath, false);
    found = true;
  }
  return found;
}

function parsePyproject(file: SourceFileLike, target: Dependency[]): boolean {
  const section = file.content.match(/dependencies\s*=\s*\[([\s\S]*?)\]/)?.[1] ?? '';
  let found = false;
  for (const match of section.matchAll(/["']([A-Za-z0-9_.-]+)\s*==\s*([^"'\s;]+)["']/g)) {
    if (!match[1] || !match[2]) continue;
    addDependency(target, 'pypi', match[1], match[2], file.relativePath, true);
    found = true;
  }
  return found;
}

export function inventoryDependencies(projectName: string, inventory: SourceInventory): DependencyInventory {
  const dependencies: Dependency[] = [];
  const errors: string[] = [];
  const directNames = new Set<string>();
  const lockedNpmNames = new Set<string>();
  let supported = false;
  const hasNpmLock = inventory.files.some((file) => {
    return file.relativePath === 'package-lock.json' || file.relativePath === 'npm-shrinkwrap.json';
  });
  const packageManifest = inventory.files.find((file) => file.relativePath === 'package.json');
  if (packageManifest) {
    const manifest = parseJson(packageManifest.content);
    if (isObject(manifest)) {
      supported = true;
      for (const section of ['dependencies', 'devDependencies', 'optionalDependencies']) {
        const entries = manifest[section];
        if (!isObject(entries)) continue;
        for (const [name, version] of Object.entries(entries)) {
          if (typeof version !== 'string') continue;
          directNames.add(name.toLowerCase());
          if (!hasNpmLock && /^\d/.test(version.replace(/^v/, ''))) {
            addDependency(dependencies, 'npm', name, version, packageManifest.relativePath, true);
          }
        }
      }
      if (directNames.size > 0 && !hasNpmLock) {
        errors.push('package.json 未附带可解析的 npm 锁文件，无法生成完整依赖清单');
      }
    } else {
      errors.push('package.json 不是合法 JSON');
    }
  }
  for (const file of inventory.files) {
    const base = path.basename(file.relativePath);
    if (!MANIFESTS.has(base) && !base.endsWith('.csproj')) continue;
    let parsed = false;
    try {
      if (base === 'package-lock.json' || base === 'npm-shrinkwrap.json') parsed = parsePackageLock(file, dependencies, lockedNpmNames);
      else if (base === 'yarn.lock') parsed = parseYarnLock(file.content, file.relativePath, dependencies);
      else if (base === 'pnpm-lock.yaml') parsed = parsePnpmLock(file.content, file.relativePath, dependencies);
      else if (base === 'requirements.txt') parsed = parseRequirements(file, dependencies);
      else if (base === 'Pipfile.lock') parsed = parsePipfileLock(file, dependencies);
      else if (base === 'poetry.lock') parsed = parsePoetryLock(file, dependencies);
      else if (base === 'Cargo.lock') parsed = parseCargoLock(file, dependencies);
      else if (base === 'go.mod') parsed = parseGoMod(file, dependencies);
      else if (base === 'packages.lock.json') parsed = parseNugetLock(file, dependencies);
      else if (base === 'composer.lock') parsed = parseComposerLock(file, dependencies);
      else if (base === 'Gemfile.lock') parsed = parseGemLock(file, dependencies);
      else if (base === 'pom.xml') parsed = parsePom(file, dependencies);
      else if (base === 'pyproject.toml') parsed = parsePyproject(file, dependencies);
      else if (base.endsWith('.csproj')) {
        for (const match of file.content.matchAll(/<PackageReference\s+Include="([^"]+)"\s+Version="([^"]+)"/g)) {
          if (!match[1] || !match[2]) continue;
          addDependency(dependencies, 'nuget', match[1], match[2], file.relativePath, true);
          parsed = true;
        }
      }
    } catch (error) {
      errors.push(`${file.relativePath} 解析失败：${(error as Error).message}`);
    }
    if (parsed) supported = true;
    else if (['package-lock.json', 'npm-shrinkwrap.json', 'pnpm-lock.yaml', 'Pipfile.lock', 'packages.lock.json', 'composer.lock'].includes(base)) {
      errors.push(`${file.relativePath} 无法解析为受支持的依赖锁文件`);
    }
  }
  if (directNames.size > 0 && hasNpmLock) {
    const missing = [...directNames].filter((name) => !lockedNpmNames.has(name));
    if (missing.length > 0) errors.push(`npm 锁文件缺少 package.json 直接依赖：${missing.join('、')}`);
  }
  for (const dependency of dependencies) {
    if (dependency.ecosystem === 'npm' && directNames.has(dependency.name.toLowerCase())) dependency.direct = true;
  }
  const unique = new Map<string, Dependency>();
  for (const dependency of dependencies) {
    const key = `${dependency.ecosystem}:${dependency.name.toLowerCase()}:${dependency.version}:${dependency.sourceFile}`;
    const previous = unique.get(key);
    unique.set(key, previous ? { ...previous, direct: previous.direct || dependency.direct } : dependency);
  }
  const sorted = [...unique.values()].sort((a, b) => a.purl.localeCompare(b.purl));
  return {
    dependencies: sorted,
    supported,
    errors,
    ...(supported ? {} : { reason: `${projectName} 未发现受支持的依赖清单或锁文件` }),
  };
}

interface Advisory {
  ecosystem: Dependency['ecosystem'];
  name: string;
  fixed: string;
  severity: SecuritySeverity;
  cve: string;
  title: string;
}

const ADVISORIES: Advisory[] = [
  { ecosystem: 'npm', name: 'lodash', fixed: '4.17.21', severity: 'high', cve: 'CVE-2021-23337', title: 'lodash 原型污染' },
  { ecosystem: 'npm', name: 'minimist', fixed: '1.2.6', severity: 'critical', cve: 'CVE-2021-44906', title: 'minimist 原型污染' },
  { ecosystem: 'npm', name: 'axios', fixed: '1.6.0', severity: 'high', cve: 'CVE-2023-45857', title: 'axios 凭据泄露' },
  { ecosystem: 'npm', name: 'express', fixed: '4.19.2', severity: 'medium', cve: 'CVE-2024-29041', title: 'express 开放重定向' },
  { ecosystem: 'npm', name: 'tar', fixed: '6.1.9', severity: 'high', cve: 'CVE-2021-37701', title: 'tar 路径穿越' },
  { ecosystem: 'npm', name: 'ws', fixed: '8.17.1', severity: 'high', cve: 'CVE-2024-37890', title: 'ws 拒绝服务' },
  { ecosystem: 'npm', name: 'semver', fixed: '7.5.2', severity: 'medium', cve: 'CVE-2022-25883', title: 'semver 正则拒绝服务' },
  { ecosystem: 'npm', name: 'json5', fixed: '2.2.2', severity: 'high', cve: 'CVE-2022-46175', title: 'json5 原型污染' },
  { ecosystem: 'npm', name: 'qs', fixed: '6.10.3', severity: 'medium', cve: 'CVE-2022-24999', title: 'qs 原型属性覆盖' },
  { ecosystem: 'npm', name: 'ip', fixed: '2.0.1', severity: 'high', cve: 'CVE-2024-29415', title: 'ip 地址校验绕过' },
  { ecosystem: 'npm', name: 'path-to-regexp', fixed: '0.1.12', severity: 'high', cve: 'CVE-2024-45296', title: 'path-to-regexp 回溯拒绝服务' },
  { ecosystem: 'pypi', name: 'requests', fixed: '2.32.4', severity: 'medium', cve: 'CVE-2024-47081', title: 'requests .netrc 凭据泄露' },
  { ecosystem: 'pypi', name: 'urllib3', fixed: '2.5.0', severity: 'high', cve: 'CVE-2025-50181', title: 'urllib3 重定向校验绕过' },
  { ecosystem: 'pypi', name: 'pyyaml', fixed: '5.4', severity: 'high', cve: 'CVE-2020-14343', title: 'PyYAML 不安全加载' },
  { ecosystem: 'pypi', name: 'cryptography', fixed: '42.0.4', severity: 'high', cve: 'CVE-2024-26130', title: 'cryptography 空指针拒绝服务' },
  { ecosystem: 'pypi', name: 'jinja2', fixed: '3.1.3', severity: 'medium', cve: 'CVE-2024-22195', title: 'Jinja2 HTML 属性注入' },
  { ecosystem: 'pypi', name: 'werkzeug', fixed: '3.0.3', severity: 'high', cve: 'CVE-2024-34069', title: 'Werkzeug 调试器远程代码执行' },
  { ecosystem: 'pypi', name: 'aiohttp', fixed: '3.10.11', severity: 'medium', cve: 'CVE-2024-52304', title: 'aiohttp 请求走私' },
  { ecosystem: 'pypi', name: 'setuptools', fixed: '70.0.0', severity: 'high', cve: 'CVE-2024-6345', title: 'setuptools 远程代码执行' },
  { ecosystem: 'go', name: 'golang.org/x/net', fixed: '0.33.0', severity: 'high', cve: 'CVE-2024-45338', title: 'golang.org/x/net 报文处理拒绝服务' },
];

function versionParts(version: string): number[] | null {
  const clean = version.trim().replace(/^v/, '').split(/[+-]/)[0] ?? '';
  const parts = clean.split('.').map((part) => Number.parseInt(part, 10));
  if (parts.length === 0 || parts.some((part) => !Number.isFinite(part))) return null;
  return [parts[0] ?? 0, parts[1] ?? 0, parts[2] ?? 0];
}

export function versionLessThan(left: string, right: string): boolean | null {
  const a = versionParts(left);
  const b = versionParts(right);
  if (!a || !b) return null;
  for (let index = 0; index < 3; index += 1) {
    if (a[index]! !== b[index]!) return a[index]! < b[index]!;
  }
  return false;
}

export function scanDependencies(inventory: DependencyInventory): ScannerOutcome {
  const findings: SecurityFinding[] = [];
  for (const dependency of inventory.dependencies) {
    for (const advisory of ADVISORIES) {
      if (advisory.ecosystem !== dependency.ecosystem || advisory.name.toLowerCase() !== dependency.name.toLowerCase()) continue;
      if (versionLessThan(dependency.version, advisory.fixed) !== true) continue;
      findings.push(finding({
        scanner: 'dependencies', ruleId: `dependency.${advisory.cve.toLowerCase()}`, title: advisory.title,
        description: `${dependency.ecosystem} 依赖 ${dependency.name}@${dependency.version} 低于已修复版本 ${advisory.fixed}。`,
        severity: advisory.severity, confidence: 0.96, cve: [advisory.cve], cwe: ['CWE-1035'],
        file: dependency.sourceFile, evidence: `${dependency.name}@${dependency.version} < ${advisory.fixed}`,
        remediation: `升级 ${dependency.name} 到 ${advisory.fixed} 或更高版本，并运行回归测试；同时使用外部漏洞库复核。`,
      }));
    }
  }
  return {
    findings,
    data: { dependencies: inventory.dependencies },
    reason: '内置已知漏洞基线不是完整漏洞数据库；完整供应链审计需外接 OSV/Trivy 等实时来源。',
  };
}

export function generateSbom(config: Config, dependencies: Dependency[]): Record<string, unknown> {
  const components = new Map<string, Record<string, unknown>>();
  for (const dependency of dependencies) {
    if (components.has(dependency.purl)) continue;
    components.set(dependency.purl, {
      type: 'library',
      'bom-ref': dependency.purl,
      name: dependency.name,
      version: dependency.version,
      purl: dependency.purl,
      properties: [
        { name: 'eyeguard:ecosystem', value: dependency.ecosystem },
        { name: 'eyeguard:source', value: dependency.sourceFile },
        { name: 'eyeguard:direct', value: String(dependency.direct) },
      ],
      ...(dependency.license ? { licenses: [{ name: dependency.license }] } : {}),
    });
  }
  return {
    bomFormat: 'CycloneDX', specVersion: '1.5', serialNumber: `urn:uuid:${randomUUID()}`, version: 1,
    metadata: {
      timestamp: new Date().toISOString(),
      tools: { components: [{ type: 'application', name: 'EyeGuard', version: 'builtin' }] },
      component: { type: 'application', 'bom-ref': `pkg:generic/${encodeURIComponent(config.project)}`, name: config.project },
    },
    components: [...components.values()],
  };
}

function licenseMatches(expression: string, pattern: string): boolean {
  const normalize = (value: string): string => value.trim().toLowerCase().replace(/\s+/g, ' ');
  if (pattern === '*') return true;
  if (pattern.endsWith('.*')) return normalize(expression).startsWith(normalize(pattern.slice(0, -1)));
  return normalize(expression) === normalize(pattern);
}

function licenseDisposition(expression: string, config: Config): 'allowed' | 'denied' | 'review' | 'unknown' {
  const alternatives = expression.split(/\s+OR\s+/i);
  const all = expression.split(/\s+AND\s+/i);
  const candidates = alternatives.length > 1 ? alternatives : all;
  const values = candidates.map((item) => item.replace(/^\(|\)$/g, '').trim());
  if (values.some((value) => config.security.licensePolicy.denied.some((pattern) => licenseMatches(value, pattern)))) return 'denied';
  if (values.every((value) => config.security.licensePolicy.allowed.some((pattern) => licenseMatches(value, pattern)))) return 'allowed';
  if (values.some((value) => config.security.licensePolicy.review.some((pattern) => licenseMatches(value, pattern)))) return 'review';
  return 'unknown';
}

export function scanLicenses(config: Config, inventory: SourceInventory, dependencies: Dependency[]): ScannerOutcome {
  const findings: SecurityFinding[] = [];
  const candidates = new Map<string, { expression: string; file: string; name: string }>();
  for (const dependency of dependencies) {
    candidates.set(`${dependency.ecosystem}:${dependency.name}:${dependency.license ?? 'UNKNOWN'}`, {
      expression: dependency.license ?? 'UNKNOWN', file: dependency.sourceFile, name: dependency.name,
    });
  }
  const manifest = inventory.files.find((file) => file.relativePath === 'package.json');
  if (manifest) {
    const value = parseJson(manifest.content);
    if (isObject(value) && typeof value.license === 'string') {
      candidates.set(`root:${value.license}`, { expression: value.license, file: manifest.relativePath, name: config.project });
    } else {
      candidates.set('root:unknown', { expression: 'UNKNOWN', file: manifest.relativePath, name: config.project });
    }
  }
  for (const candidate of candidates.values()) {
    const disposition = licenseDisposition(candidate.expression, config);
    if (disposition === 'denied') {
      findings.push(finding({
        scanner: 'licenses', ruleId: 'license.denied', title: `依赖许可证被策略禁止：${candidate.name}`,
        description: `${candidate.name} 使用 ${candidate.expression}，命中 security.license_policy.denied。`,
        severity: 'high', confidence: 0.95, file: candidate.file,
        evidence: `${candidate.name}: ${candidate.expression}`, remediation: '替换依赖或取得法务审批后调整许可证策略。',
      }));
    } else if (disposition === 'review') {
      findings.push(finding({
        scanner: 'licenses', ruleId: 'license.review-required', title: `依赖许可证需要复核：${candidate.name}`,
        description: `${candidate.name} 使用 ${candidate.expression}，可能带来源代码开放或商业使用义务。`,
        severity: 'medium', confidence: 0.9, file: candidate.file,
        evidence: `${candidate.name}: ${candidate.expression}`, remediation: '由法务确认义务；必要时替换依赖或调整发布策略。',
      }));
    } else if (disposition === 'unknown' && config.security.licensePolicy.failOnUnknown) {
      findings.push(finding({
        scanner: 'licenses', ruleId: 'license.unknown', title: `依赖许可证无法识别：${candidate.name}`,
        description: `${candidate.name} 的许可证 ${candidate.expression} 不在允许列表，且未明确归类。`,
        severity: 'low', confidence: 0.8, file: candidate.file,
        evidence: `${candidate.name}: ${candidate.expression}`, remediation: '补齐许可证元数据并更新许可证策略。',
      }));
    }
  }
  return {
    findings,
    reason: '许可证扫描基于清单元数据，不替代法务审查；锁文件未提供许可证时会形成数据盲区。',
  };
}
