import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import type {
  Config,
  SecurityDependencyDatabaseConfig,
  SecurityFinding,
  SecuritySeverity,
} from '../types.js';
import { finding, type ScannerOutcome, type SourceInventory } from './common.js';
import { parseCvssScore } from './external.js';

export interface Dependency {
  ecosystem: 'npm' | 'pypi' | 'cargo' | 'go' | 'nuget' | 'composer' | 'gem' | 'maven';
  name: string;
  version: string;
  license?: string;
  sourceFile: string;
  direct: boolean;
  purl: string;
  installPath?: string;
  lockSource?: string;
}

interface DependencyInventory {
  dependencies: Dependency[];
  supported: boolean;
  errors: string[];
  reason?: string;
}

interface DependencyDeclaration {
  ecosystem: Dependency['ecosystem'];
  directory: string;
  lockDirectory?: string;
  lockName?: string;
  dependencyPath?: string;
  name: string;
  spec: string;
  sourceFile: string;
}

const MANIFESTS = new Set([
  'package.json', 'package-lock.json', 'npm-shrinkwrap.json', 'yarn.lock', 'pnpm-lock.yaml',
  'requirements.txt', 'Pipfile', 'Pipfile.lock', 'poetry.lock', 'pyproject.toml', 'Cargo.toml', 'Cargo.lock', 'go.mod',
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

const PURL_TYPES: Record<Dependency['ecosystem'], string> = {
  npm: 'npm',
  pypi: 'pypi',
  cargo: 'cargo',
  go: 'golang',
  nuget: 'nuget',
  composer: 'composer',
  gem: 'gem',
  maven: 'maven',
};

function purl(ecosystem: Dependency['ecosystem'], name: string, version: string): string {
  // package-url 的 namespace 分隔符必须保留为 '/'：Go 模块路径与 Composer 的
  // vendor/package 都不是单个名称，整体 encodeURIComponent 会把 '/' 变成 %2F，
  // 生成 pkg:golang/github.com%2Ffoo%2Fbar 这类非规范 purl，SBOM 消费方无法还原坐标。
  const packageName = ecosystem === 'npm' && name.startsWith('@')
    ? `${encodeURIComponent(name.slice(0, name.indexOf('/')))}/${encodeURIComponent(name.slice(name.indexOf('/') + 1))}`
    : ecosystem === 'maven'
      ? name.split(':').map(encodeURIComponent).join('/')
      : ecosystem === 'go' || ecosystem === 'composer'
        ? name.split('/').map(encodeURIComponent).join('/')
        : encodeURIComponent(name);
  return `pkg:${PURL_TYPES[ecosystem]}/${packageName}@${encodeURIComponent(version)}`;
}

function addDependency(
  target: Dependency[], ecosystem: Dependency['ecosystem'], name: string, version: string,
  sourceFile: string, direct: boolean, license?: string | string[], installPath?: string,
): boolean {
  const cleanName = name.trim();
  const cleanVersion = version.trim().replace(/^v(?=\d)/, '');
  if (!cleanName || !cleanVersion || /^[<>=~!^\[(]/.test(cleanVersion) || /[\s,*|]/.test(cleanVersion)) return false;
  const licenses = Array.isArray(license)
    ? license.filter((item): item is string => typeof item === 'string')
    : typeof license === 'string' ? [license] : [];
  target.push({
    ecosystem, name: cleanName, version: cleanVersion, sourceFile, direct,
    ...(licenses.length > 0 ? { license: licenses.join(' OR ') } : {}),
    purl: purl(ecosystem, cleanName, cleanVersion),
    ...(installPath ? { installPath } : {}),
  });
  return true;
}

function normalizeDependencyName(ecosystem: Dependency['ecosystem'], name: string): string {
  const clean = name.trim();
  // Go 模块路径与 Maven groupId:artifactId 大小写敏感，统一小写会让 OSV 查不到真实包。
  if (ecosystem === 'go' || ecosystem === 'maven') return clean;
  if (ecosystem === 'pypi') return clean.toLowerCase().replace(/[-_.]+/g, '-');
  return clean.toLowerCase();
}

function directoryContains(parent: string, child: string): boolean {
  const relative = path.posix.relative(parent, child);
  return relative !== '' && relative !== '..' && !relative.startsWith('../') && !path.posix.isAbsolute(relative);
}

function workspacePatternMatches(relativeDirectory: string, pattern: string): boolean {
  const clean = pattern.replace(/^\.\//, '').replace(/\/$/, '');
  if (!clean || clean.startsWith('!')) return false;
  const expression = clean
    .split('**')
    .map((part) => part.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*'))
    .join('.*');
  return new RegExp(`^${expression}$`).test(relativeDirectory);
}

function npmWorkspacePatterns(value: unknown): string[] | undefined {
  const patterns = Array.isArray(value) ? value : isObject(value) ? value.packages : undefined;
  if (!Array.isArray(patterns) || patterns.some((pattern) => typeof pattern !== 'string' || !pattern.trim())) return undefined;
  return patterns.map((pattern) => pattern.trim());
}

function npmAlias(spec: string): { name: string; version: string } | undefined {
  if (!spec.startsWith('npm:')) return undefined;
  const coordinate = spec.slice('npm:'.length);
  const separator = coordinate.lastIndexOf('@');
  if (separator <= 0 || separator === coordinate.length - 1) return undefined;
  return { name: coordinate.slice(0, separator), version: coordinate.slice(separator + 1) };
}

interface InheritedDependencyVersion {
  spec: string;
  lockName?: string;
  dependencyPath?: string;
}

interface PartialVersion {
  core: number[];
  specified: number;
  prerelease: string[];
}

function partialVersion(value: string): PartialVersion | null {
  const clean = value.trim().replace(/^v/i, '').split('+', 1)[0] ?? '';
  const separator = clean.indexOf('-');
  const core = separator >= 0 ? clean.slice(0, separator) : clean;
  const prerelease = separator >= 0 ? clean.slice(separator + 1).split('.') : [];
  if (prerelease.some((part) => !/^[0-9A-Za-z-]+$/.test(part))) return null;
  const segments = core.split('.');
  if (segments.length === 0 || segments.length > 3) return null;
  const numbers: number[] = [];
  let specified = 0;
  let wildcard = false;
  for (const segment of segments) {
    if (/^(?:x|X|\*)$/.test(segment)) {
      wildcard = true;
      continue;
    }
    if (wildcard || !/^\d+$/.test(segment)) return null;
    const number = Number.parseInt(segment, 10);
    if (!Number.isSafeInteger(number)) return null;
    numbers.push(number);
    specified += 1;
  }
  while (numbers.length < 3) numbers.push(0);
  return { core: numbers, specified, prerelease };
}

function formatVersion(core: number[], prerelease: string[] = []): string {
  return `${core[0]}.${core[1]}.${core[2]}${prerelease.length > 0 ? `-${prerelease.join('.')}` : ''}`;
}

function compareVersions(left: string, right: string): number | null {
  const less = versionLessThan(left, right);
  if (less === null) return null;
  if (less) return -1;
  return versionLessThan(right, left) === true ? 1 : 0;
}

function partialUpperBound(version: PartialVersion): string | null {
  if (version.specified === 0) return null;
  const core = [...version.core];
  const index = version.specified - 1;
  core[index] = (core[index] ?? 0) + 1;
  for (let position = index + 1; position < core.length; position += 1) core[position] = 0;
  return formatVersion(core);
}

function versionTokenSatisfies(version: string, token: string, ecosystem: Dependency['ecosystem']): boolean | null {
  const match = token.match(/^(>=|<=|==|!=|\^|~|>|<|=)?(.+)$/);
  if (!match?.[2]) return null;
  const operator = match[1] ?? '';
  const raw = match[2];
  const parsedVersion = partialVersion(version);
  const boundary = partialVersion(raw);
  if (!parsedVersion || !boundary) return null;
  if (ecosystem === 'npm' && parsedVersion.prerelease.length > 0 && !raw.includes('-')) return false;
  const partial = boundary.specified < 3 || boundary.core.some((part, index) => index >= boundary.specified && part !== 0);
  const lower = formatVersion(boundary.core, boundary.prerelease);
  const upper = partialUpperBound(boundary);
  const exact = !partial && boundary.prerelease.length === 0 ? lower : formatVersion(boundary.core, boundary.prerelease);
  const comparison = compareVersions(version, exact);
  if (comparison === null) return null;
  if (operator === '!=') {
    if (!partial) return comparison !== 0;
    return !(comparison >= 0 && upper !== null && (compareVersions(version, upper) ?? 1) < 0);
  }
  if (operator === '^') {
    if (upper === null) return true;
    let index = 0;
    while (index < boundary.specified && boundary.core[index] === 0) index += 1;
    if (index >= boundary.specified) index = boundary.specified - 1;
    const core = [...boundary.core];
    core[index] = (core[index] ?? 0) + 1;
    for (let position = index + 1; position < core.length; position += 1) core[position] = 0;
    return comparison >= 0 && (compareVersions(version, formatVersion(core)) ?? 1) < 0;
  }
  if (operator === '~') {
    if (boundary.specified === 0) return true;
    const core = [...boundary.core];
    const index = boundary.specified === 1 ? 0 : 1;
    core[index] = (core[index] ?? 0) + 1;
    for (let position = index + 1; position < core.length; position += 1) core[position] = 0;
    return comparison >= 0 && (compareVersions(version, formatVersion(core)) ?? 1) < 0;
  }
  if (operator === '>=') return comparison >= 0;
  if (operator === '>') {
    if (!partial) return comparison > 0;
    return upper !== null && (compareVersions(version, upper) ?? -1) >= 0;
  }
  if (operator === '<=') {
    if (!partial) return comparison <= 0;
    return upper !== null && (compareVersions(version, upper) ?? 1) < 0;
  }
  if (operator === '<') return comparison < 0;
  if (operator === '=' || operator === '==') {
    if (!partial) return comparison === 0;
    return upper !== null && comparison >= 0 && (compareVersions(version, upper) ?? 1) < 0;
  }
  if (operator) return null;
  if (ecosystem === 'cargo') return versionTokenSatisfies(version, `^${raw}`, ecosystem);
  if (boundary.specified === 0) return true;
  if (!partial) return comparison === 0;
  return upper !== null && comparison >= 0 && (compareVersions(version, upper) ?? 1) < 0;
}

function versionSatisfiesSpec(version: string, spec: string, ecosystem: Dependency['ecosystem']): boolean | null {
  const clean = spec.trim();
  if (!clean) return null;
  let matched = false;
  let unsupported = false;
  for (const branch of clean.split('||')) {
    const text = branch.trim();
    if (!text) {
      unsupported = true;
      continue;
    }
    const hyphen = text.match(/^(\S+)\s+-\s+(\S+)$/);
    if (hyphen?.[1] && hyphen[2]) {
      const lower = partialVersion(hyphen[1]);
      const upper = partialVersion(hyphen[2]);
      const candidate = partialVersion(version);
      if (!lower || !upper || !candidate || lower.specified === 0 || upper.specified === 0) {
        unsupported = true;
        continue;
      }
      if (ecosystem === 'npm' && candidate.prerelease.length > 0 && !hyphen[1].includes('-') && !hyphen[2].includes('-')) continue;
      const lowerText = formatVersion(lower.core, lower.prerelease);
      const upperText = formatVersion(upper.core, upper.prerelease);
      const upperBound = upper.specified < 3 ? partialUpperBound(upper) : null;
      const lowerComparison = compareVersions(version, lowerText);
      const upperComparison = upperBound ? compareVersions(version, upperBound) : compareVersions(version, upperText);
      if (lowerComparison === null || upperComparison === null) unsupported = true;
      else if (lowerComparison >= 0 && (upperBound ? upperComparison < 0 : upperComparison <= 0)) matched = true;
      continue;
    }
    const normalized = text.replace(/(>=|<=|==|!=|\^|~|>|<|=)\s*/g, '$1').replace(/,/g, ' ').trim();
    const tokens = normalized.split(/\s+/).filter(Boolean);
    if (tokens.length === 0) {
      unsupported = true;
      continue;
    }
    let branchMatched = true;
    for (const token of tokens) {
      const satisfied = versionTokenSatisfies(version, token, ecosystem);
      if (satisfied === null) {
        unsupported = true;
        branchMatched = false;
        break;
      }
      if (!satisfied) branchMatched = false;
    }
    if (branchMatched) matched = true;
  }
  if (matched) return true;
  return unsupported ? null : false;
}

function stripTomlComment(value: string): string {
  let quote: string | undefined;
  let escaped = false;
  for (let index = 0; index < value.length; index += 1) {
    const character = value[index]!;
    if (quote) {
      if (escaped) escaped = false;
      else if (character === '\\' && quote === '"') escaped = true;
      else if (character === quote) quote = undefined;
    } else if (character === '"' || character === "'") quote = character;
    else if (character === '#') return value.slice(0, index).trim();
  }
  return value.trim();
}

function parseTomlDependencyValue(
  value: string, sourceFile: string, lineNumber: number, ecosystem: Dependency['ecosystem'],
  name: string, directory: string, declarations: DependencyDeclaration[], errors: string[],
  inheritedVersions?: ReadonlyMap<string, InheritedDependencyVersion>,
): boolean {
  const clean = stripTomlComment(value);
  const direct = clean.match(/^(["'])(.*?)\1$/)?.[2];
  const inlineTable = /^\{[\s\S]*\}$/.test(clean);
  const inline = inlineTable ? clean.match(/\bversion\s*=\s*(["'])(.*?)\1/)?.[2] : undefined;
  const dependencyPath = inlineTable ? clean.match(/\bpath\s*=\s*(["'])(.*?)\1/)?.[2] : undefined;
  const inherited = inlineTable && /\bworkspace\s*=\s*true\b/.test(clean) ? inheritedVersions?.get(name) : undefined;
  const spec = direct ?? inline ?? inherited?.spec ?? (dependencyPath && inline === undefined && !inherited ? '*' : undefined);
  const lockName = (inlineTable ? clean.match(/\bpackage\s*=\s*(["'])(.*?)\1/)?.[2] : undefined) ?? inherited?.lockName;
  if (!spec?.trim()) {
    errors.push(`${sourceFile}:${lineNumber} 的 ${name} 依赖缺少可核对的固定版本约束${inheritedVersions ? '或 workspace.dependencies 继承' : ''}`);
    return false;
  }
  const resolvedDependencyPath = dependencyPath
    ? path.posix.normalize(path.posix.join(directory, dependencyPath))
    : inherited?.dependencyPath;
  declarations.push({
    ecosystem, directory, name, spec: spec.trim(), sourceFile,
    ...(lockName ? { lockName } : {}),
    ...(resolvedDependencyPath ? { dependencyPath: resolvedDependencyPath } : {}),
  });
  return true;
}

function parseTomlDependencySections(
  content: string, sourceFile: string, ecosystem: Dependency['ecosystem'], sectionPattern: RegExp,
  declarations: DependencyDeclaration[], errors: string[], skipNames: ReadonlySet<string> = new Set(),
  inheritedVersions?: ReadonlyMap<string, InheritedDependencyVersion>,
): boolean {
  const directory = path.posix.dirname(sourceFile);
  let inSection = false;
  let foundSection = false;
  let malformed = false;
  let dependencyTable: { name: string; line: number; entries: string[] } | undefined;
  const flushDependencyTable = (): void => {
    if (!dependencyTable) return;
    foundSection = true;
    if (!skipNames.has(dependencyTable.name.toLowerCase())
      && !parseTomlDependencyValue(`{ ${dependencyTable.entries.join(' ')} }`, sourceFile, dependencyTable.line, ecosystem, dependencyTable.name, directory, declarations, errors, inheritedVersions)) {
      malformed = true;
    }
    dependencyTable = undefined;
  };
  const lines = content.split(/\r?\n/);
  for (let index = 0; index < lines.length; index += 1) {
    const line = stripTomlComment(lines[index] ?? '');
    if (!line) continue;
    const section = line.match(/^\[([^\]]+)\]$/)?.[1]?.trim();
    if (section) {
      flushDependencyTable();
      inSection = sectionPattern.test(section);
      foundSection ||= inSection;
      if (ecosystem === 'cargo' && !inSection) {
        const tableName = section.match(/^(?:dependencies|dev-dependencies|build-dependencies|target\..+\.(?:dependencies|dev-dependencies|build-dependencies))\.(.+)$/)?.[1];
        const cleanName = tableName?.match(/^(["'])(.*?)\1$/)?.[2] ?? tableName;
        if (cleanName) dependencyTable = { name: cleanName, line: index + 1, entries: [] };
      }
      continue;
    }
    if (dependencyTable) {
      const entry = line.match(/^("([^"]+)"|'([^']+)'|[A-Za-z0-9_.-]+)\s*=\s*(.+)$/);
      if (!entry?.[1] || !entry[4]) malformed = true;
      else dependencyTable.entries.push(`${entry[1]} = ${entry[4]}`);
      continue;
    }
    if (!inSection) continue;
    const entry = line.match(/^("([^"]+)"|'([^']+)'|[A-Za-z0-9_.-]+)\s*=\s*(.+)$/);
    const name = entry?.[2] ?? entry?.[3] ?? entry?.[1];
    if (!entry || !name || !entry[4]) {
      malformed = true;
      continue;
    }
    if (skipNames.has(name.toLowerCase())) continue;
    if (!parseTomlDependencyValue(entry[4], sourceFile, index + 1, ecosystem, name, directory, declarations, errors, inheritedVersions)) malformed = true;
  }
  flushDependencyTable();
  return !malformed && foundSection;
}

interface PackageLockContext {
  directory: string;
  manifests: ReadonlyMap<string, { manifest: Record<string, unknown> }>;
  workspaceRoots: ReadonlyMap<string, string>;
}

function parsePackageLock(
  file: SourceFileLike, target: Dependency[], lockedNames?: Set<string>, workspaceNames?: Set<string>,
  context?: PackageLockContext,
): boolean {
  const lock = parseJson(file.content);
  if (!isObject(lock)) return false;
  let recognized = false;
  let malformed = false;
  const validVersion = (value: unknown): value is string => typeof value === 'string'
    && value.trim().length > 0 && !/^[<>=~!^]/.test(value.trim());
  const installPaths = new Map<string, { name: string; version: string; explicitName?: boolean; dependency?: Dependency }>();
  const registerInstallPath = (installPath: string, name: string, version: string, explicitName = false): boolean => {
    const previous = installPaths.get(installPath);
    if (previous && (previous.name.toLowerCase() !== name.toLowerCase() || previous.version !== version)) return false;
    installPaths.set(installPath, {
      name, version,
      ...(explicitName || previous?.explicitName ? { explicitName: true } : {}),
      ...(previous?.dependency ? { dependency: previous.dependency } : {}),
    });
    return true;
  };
  const mergeLicense = (dependency: Dependency, value: unknown): void => {
    if (typeof value !== 'string' || !value) return;
    dependency.license = dependency.license && dependency.license !== value
      ? [...new Set([dependency.license, value])].join(' OR ')
      : dependency.license ?? value;
  };
  if (lock.packages !== undefined && !isObject(lock.packages)) malformed = true;
  if (isObject(lock.packages)) {
    for (const [key, value] of Object.entries(lock.packages)) {
      if (!key.includes('node_modules/')) continue;
      if (!isObject(value)) {
        malformed = true;
        continue;
      }
      const packageName = key.slice(key.lastIndexOf('node_modules/') + 'node_modules/'.length);
      if (!packageName) {
        malformed = true;
        continue;
      }
      lockedNames?.add(packageName.toLowerCase());
      if (value.link === true) {
        const resolved = typeof value.resolved === 'string' ? value.resolved.replace(/\\/g, '/') : undefined;
        const resolvedDirectory = resolved && context ? path.posix.normalize(path.posix.join(context.directory, resolved)) : undefined;
        const memberDirectory = resolvedDirectory ?? (resolved ? path.posix.normalize(resolved).replace(/^\.\//, '') : undefined);
        const linked = memberDirectory && context && isObject(context.manifests.get(memberDirectory)?.manifest)
          ? context.manifests.get(memberDirectory)!.manifest : undefined;
        const linkedName = typeof linked?.name === 'string' && linked.name.trim() ? linked.name : packageName;
        const linkedVersion = typeof linked?.version === 'string' && linked.version.trim() ? linked.version : undefined;
        const linkedLicense = typeof linked?.license === 'string' ? linked.license : undefined;
        const lockPackages = isObject(lock.packages) ? lock.packages : {};
        const locked = resolved && isObject(lockPackages[resolved]) ? lockPackages[resolved] : undefined;
        const validTarget = Boolean(resolved && !path.posix.isAbsolute(resolved) && !/^[A-Za-z]:\//.test(resolved)
          && memberDirectory && !path.posix.isAbsolute(memberDirectory) && memberDirectory !== '..'
          && !memberDirectory.startsWith('../') && linked && linkedVersion !== undefined
          && locked && validVersion(locked.version)
          && locked.name === linkedName && locked.version === linkedVersion);
        if (!validTarget || !linked || !memberDirectory || !linkedVersion) malformed = true;
        else {
          if (context && context.workspaceRoots.get(memberDirectory) === context.directory) workspaceNames?.add(linkedName.toLowerCase());
          const installPath = context ? `${context.directory === '.' ? '' : `${context.directory}/`}${key}` : key;
          if (!registerInstallPath(installPath, packageName, linkedVersion, true)) throw new Error(`npm 锁文件安装路径冲突：${installPath}`);
          if (!addDependency(target, 'npm', linkedName, linkedVersion, file.relativePath, false, linkedLicense, installPath)) malformed = true;
          else {
            installPaths.get(installPath)!.dependency = target[target.length - 1];
            recognized = true;
          }
        }
        continue;
      }
      const name = typeof value.name === 'string' && value.name.trim() ? value.name : packageName;
      if (!validVersion(value.version)) {
        malformed = true;
        continue;
      }
      const installPath = context ? `${context.directory === '.' ? '' : `${context.directory}/`}${key}` : key;
      if (!registerInstallPath(installPath, packageName, value.version, typeof value.name === 'string')) throw new Error(`npm 锁文件安装路径冲突：${installPath}`);
      if (!addDependency(target, 'npm', name, value.version, file.relativePath, false, value.license as string | undefined, installPath)) malformed = true;
      else {
        installPaths.get(installPath)!.dependency = target[target.length - 1];
        recognized = true;
      }
    }
    const root = lock.packages[''];
    if (root !== undefined && (!isObject(root) || typeof root.name !== 'string' || typeof root.version !== 'string')) malformed = true;
    if (isObject(root) && typeof root.name === 'string' && typeof root.version === 'string') recognized = true;
  }
  if (lock.dependencies !== undefined && !isObject(lock.dependencies)) malformed = true;
  if (isObject(lock.dependencies)) {
    const visit = (dependencies: Record<string, unknown>, parentInstallPath = ''): void => {
      for (const [name, value] of Object.entries(dependencies)) {
        if (!isObject(value) || typeof value.version !== 'string' || !value.version.trim()) {
          malformed = true;
          continue;
        }
        const alias = npmAlias(value.version);
        let dependencyName = alias?.name ?? name;
        let dependencyVersion = alias?.version ?? value.version;
        if (value.version.startsWith('file:')) {
          const reference = typeof value.resolved === 'string' && value.resolved.startsWith('file:') ? value.resolved : value.version;
          const localPath = reference.slice('file:'.length);
          const localDirectory = context && !path.posix.isAbsolute(localPath) && !/^[A-Za-z]:\//.test(localPath)
            ? path.posix.normalize(path.posix.join(context.directory, localPath))
            : undefined;
          const linked = localDirectory ? context?.manifests.get(localDirectory)?.manifest : undefined;
          if (!linked || typeof linked.name !== 'string' || linked.name.toLowerCase() !== name.toLowerCase()
            || typeof linked.version !== 'string' || !validVersion(linked.version) || /^(?:file|link|workspace):/.test(linked.version)) {
            malformed = true;
            continue;
          }
          dependencyVersion = linked.version;
        } else if (!validVersion(dependencyVersion)) {
          malformed = true;
          continue;
        }
        const relativeInstallPath = `${parentInstallPath ? `${parentInstallPath}/` : ''}node_modules/${name}`;
        const installPath = context ? `${context.directory === '.' ? '' : `${context.directory}/`}${relativeInstallPath}` : relativeInstallPath;
        lockedNames?.add(name.toLowerCase());
        lockedNames?.add(dependencyName.toLowerCase());
        if (!registerInstallPath(installPath, name, dependencyVersion)) throw new Error(`npm 锁文件安装路径冲突：${installPath}`);
        const registration = installPaths.get(installPath);
        const existing = registration?.dependency;
        if (existing && existing.name.toLowerCase() !== dependencyName.toLowerCase()) {
          if (registration?.explicitName) {
            mergeLicense(existing, value.license);
            recognized = true;
            continue;
          }
          throw new Error(`npm 锁文件安装路径冲突：${installPath}`);
        }
        if (!addDependency(target, 'npm', dependencyName, dependencyVersion, file.relativePath, false, value.license as string | undefined, installPath)) malformed = true;
        else {
          installPaths.get(installPath)!.dependency = target[target.length - 1];
          recognized = true;
        }
        if (value.dependencies !== undefined) {
          if (!isObject(value.dependencies)) malformed = true;
          else visit(value.dependencies, relativeInstallPath);
        }
      }
    };
    visit(lock.dependencies);
  }
  return recognized && !malformed;
}

interface SourceFileLike {
  relativePath: string;
  content: string;
}

function parseYarnLock(content: string, sourceFile: string, target: Dependency[], lockedNames?: Set<string>): boolean {
  let found = false;
  let malformed = false;
  for (const block of content.split(/\r?\n\s*\r?\n/)) {
    const lines = block.split(/\r?\n/);
    const header = lines.map((line) => line.trim()).find((line) => line && !line.startsWith('#'))?.replace(/;$/, '');
    if (!header || header === '__metadata:') continue;
    const versionMatch = block.match(/^\s+version(?:\s+|:\s*)(?:"([^"]+)"|'([^']+)'|([^\s]+))\s*$/m);
    const version = versionMatch?.[1] ?? versionMatch?.[2] ?? versionMatch?.[3];
    if (!header.endsWith(':') || !version || /^[<>=~!^]/.test(version)) {
      malformed = true;
      continue;
    }
    for (const selector of header.slice(0, -1).split(/,\s*/)) {
      const clean = selector.trim().replace(/^"|"$/g, '');
      const protocol = clean.indexOf('@npm:');
      const at = protocol > 0 ? protocol : clean.startsWith('@') ? clean.indexOf('@', 1) : clean.lastIndexOf('@');
      if (at <= 0) {
        malformed = true;
        continue;
      }
      const name = clean.slice(0, at);
      lockedNames?.add(name.toLowerCase());
      if (addDependency(target, 'npm', name, version, sourceFile, false)) found = true;
      else malformed = true;
    }
  }
  const meaningful = content.split(/\r?\n/).map((line) => line.trim()).filter((line) => line && !line.startsWith('#')).join('\n');
  return !malformed && (found || meaningful === '');
}

function parsePnpmLock(content: string, sourceFile: string, target: Dependency[], lockedNames?: Set<string>): boolean {
  const lock = parseYaml(content);
  if (!isObject(lock) || !isObject(lock.packages)) return false;
  let malformed = false;
  for (const [key, value] of Object.entries(lock.packages)) {
    if (!isObject(value)) {
      malformed = true;
      continue;
    }
    const clean = key.replace(/^\//, '');
    const base = clean.split('(', 1)[0] ?? clean;
    const match = base.match(/^(.*?)(?:@|\/)(\d[^/]*)$/);
    if (!match?.[1] || !match[2]) {
      malformed = true;
      continue;
    }
    const name = match[1];
    lockedNames?.add(name.toLowerCase());
    if (!addDependency(target, 'npm', name, match[2], sourceFile, false)) malformed = true;
  }
  return !malformed;
}

function parsePythonRequirement(
  raw: string,
  sourceFile: string,
  lineNumber: number,
  target: Dependency[],
  errors: string[],
): boolean {
  const line = raw.replace(/\s+#.*$/, '').trim();
  if (!line || line.startsWith('#')) return false;
  if (/^--hash(?:=|\s)/.test(line)) return false;
  if (/^(?:-r|-c|--requirement|--constraint|-e|--editable)(?:\s|=|$)/.test(line)) {
    errors.push(`${sourceFile}:${lineNumber} 包含无法完整展开的 Python 依赖声明：${line}`);
    return false;
  }
  if (line.startsWith('--')) return false;
  const declaration = line.split(';', 1)[0]!.trim()
    .replace(/(?:\s+--hash=[A-Za-z0-9_+-]+:[a-fA-F0-9]+)+\s*$/, '').trim();
  const match = declaration.match(/^([A-Za-z0-9_.-]+)(?:\[[^\]]+\])?\s*==\s*([^\s,]+)$/);
  if (!match?.[1] || !match[2] || !/^[A-Za-z0-9][A-Za-z0-9._+!-]*$/.test(match[2])) {
    errors.push(`${sourceFile}:${lineNumber} 的 Python 依赖未固定到精确版本或格式不受支持：${line}`);
    return false;
  }
  return addDependency(target, 'pypi', match[1], match[2], sourceFile, true);
}

function parseRequirements(file: SourceFileLike, target: Dependency[], errors: string[]): boolean {
  const content = file.content.replace(/\\\r?\n/g, ' ');
  let found = false;
  const lines = content.split(/\r?\n/);
  for (let index = 0; index < lines.length; index += 1) {
    if (parsePythonRequirement(lines[index]!, file.relativePath, index + 1, target, errors)) found = true;
  }
  const hasDependencyDeclaration = lines.some((raw) => {
    const line = raw.replace(/\s+#.*$/, '').trim();
    return line.length > 0 && !line.startsWith('#') && !line.startsWith('--');
  });
  return found || !hasDependencyDeclaration;
}

function parsePoetryLock(file: SourceFileLike, target: Dependency[]): boolean {
  let found = false;
  let malformed = file.content.split(/\r?\n/).some((line) => (
    /^\s*\[\[package\b/.test(line) && !/^\s*\[\[package\]\]\s*(?:#.*)?$/.test(line)
  ));
  for (const block of file.content.split(/\[\[package\]\]/).slice(1)) {
    const name = block.match(/^\s*name\s*=\s*["']([^"']+)["']/m)?.[1];
    const version = block.match(/^\s*version\s*=\s*["']([^"']+)["']/m)?.[1];
    if (!name?.trim() || !version?.trim()) {
      malformed = true;
      continue;
    }
    if (addDependency(target, 'pypi', name, version, file.relativePath, false)) found = true;
    else malformed = true;
  }
  return !malformed && (found || /^\s*\[metadata\]/m.test(file.content));
}

function parseCargoLock(file: SourceFileLike, target: Dependency[]): boolean {
  let found = false;
  let malformed = file.content.split(/\r?\n/).some((line) => (
    /^\s*\[\[package\b/.test(line) && !/^\s*\[\[package\]\]\s*(?:#.*)?$/.test(line)
  ));
  for (const block of file.content.split(/\[\[package\]\]/).slice(1)) {
    const name = block.match(/^\s*name\s*=\s*["']([^"']+)["']/m)?.[1];
    const version = block.match(/^\s*version\s*=\s*["']([^"']+)["']/m)?.[1];
    const sourceAssignment = block.match(/^\s*(?:"source"|'source'|source)\s*=\s*(.+)$/m)?.[1];
    const lockSource = sourceAssignment?.match(/^(["'])(.*?)\1/)?.[2]
      || sourceAssignment?.match(/^"""([\s\S]*?)"""/)?.[1]
      || sourceAssignment?.match(/^'''([\s\S]*?)'''/)?.[1]
      || (sourceAssignment ? '<external>' : undefined);
    if (!name?.trim() || !version?.trim()) {
      malformed = true;
      continue;
    }
    const dependencyIndex = target.length;
    if (addDependency(target, 'cargo', name, version, file.relativePath, false)) {
      if (lockSource) target[dependencyIndex]!.lockSource = lockSource;
      found = true;
    } else malformed = true;
  }
  return !malformed && (found || /^\s*version\s*=\s*\d+/m.test(file.content));
}

function parseGoMod(file: SourceFileLike, target: Dependency[]): boolean {
  let found = false;
  let malformed = false;
  let inRequire = false;
  for (const raw of file.content.split(/\r?\n/)) {
    const line = raw.replace(/\/\/.*$/, '').trim();
    if (!line) continue;
    if (/^require\s*\(/.test(line)) {
      inRequire = true;
      continue;
    }
    if (inRequire && line === ')') {
      inRequire = false;
      continue;
    }
    const match = line.match(/^(?:require\s+)?([^\s]+)\s+(v[^\s]+)$/);
    if (inRequire || line.startsWith('require ')) {
      if (!match?.[1] || !match[2]) malformed = true;
      else if (addDependency(target, 'go', match[1], match[2], file.relativePath, true)) found = true;
      else malformed = true;
    }
  }
  if (inRequire) malformed = true;
  return !malformed && (found || /^\s*module\s+\S+/m.test(file.content));
}

function parseNugetLock(file: SourceFileLike, target: Dependency[]): boolean {
  const lock = parseJson(file.content);
  if (!isObject(lock) || !isObject(lock.dependencies)) return false;
  let malformed = false;
  for (const [framework, entries] of Object.entries(lock.dependencies)) {
    if (!isObject(entries)) {
      malformed = true;
      continue;
    }
    for (const [name, value] of Object.entries(entries)) {
      // 真实 packages.lock.json 的值是对象：{type, requested, resolved, contentHash}；
      // 只接受字符串会让所有 NuGet 项目都解析失败。
      const resolved = typeof value === 'string'
        ? value
        : isObject(value) && typeof value.resolved === 'string'
          ? value.resolved
          : undefined;
      if (resolved === undefined || resolved.trim().length === 0 || name.trim().length === 0) {
        malformed = true;
        continue;
      }
      const direct = isObject(value) && typeof value.type === 'string' && /direct/i.test(value.type);
      if (!addDependency(target, 'nuget', name, resolved, `${file.relativePath}#${framework}`, direct)) malformed = true;
    }
  }
  return !malformed;
}

function parseComposerLock(file: SourceFileLike, target: Dependency[]): boolean {
  const lock = parseJson(file.content);
  if (!isObject(lock)) return false;
  let recognized = false;
  let malformed = false;
  for (const section of ['packages', 'packages-dev']) {
    const entries = lock[section];
    if (entries === undefined) continue;
    if (!Array.isArray(entries)) {
      malformed = true;
      continue;
    }
    recognized = true;
    for (const value of entries) {
      if (!isObject(value) || typeof value.name !== 'string' || !value.name.trim()
        || typeof value.version !== 'string' || !value.version.trim()) {
        malformed = true;
        continue;
      }
      if (!addDependency(target, 'composer', value.name, value.version.replace(/^v/, ''), file.relativePath, section === 'packages', value.license as string | undefined)) malformed = true;
    }
  }
  return recognized && !malformed;
}

function parseGemLock(file: SourceFileLike, target: Dependency[]): boolean {
  let found = false;
  let malformed = false;
  for (const match of file.content.matchAll(/^    ([A-Za-z0-9_.-]+) \(([^)]+)\)$/gm)) {
    if (!match[1] || !match[2]) continue;
    if (addDependency(target, 'gem', match[1], match[2], file.relativePath, false)) found = true;
    else malformed = true;
  }
  return !malformed && (found || /^GEM\s*$/m.test(file.content));
}

function parsePipfileLock(file: SourceFileLike, target: Dependency[]): boolean {
  const lock = parseJson(file.content);
  if (!isObject(lock)) return false;
  let recognized = false;
  let malformed = false;
  for (const section of ['default', 'develop']) {
    const entries = lock[section];
    if (entries === undefined) continue;
    if (!isObject(entries)) {
      malformed = true;
      continue;
    }
    recognized = true;
    for (const [name, value] of Object.entries(entries)) {
      if (!isObject(value) || name.trim().length === 0 || typeof value.version !== 'string' || !value.version.trim()) {
        malformed = true;
        continue;
      }
      if (!addDependency(target, 'pypi', name, value.version.replace(/^==/, ''), file.relativePath, true)) malformed = true;
    }
  }
  return recognized && !malformed;
}

function cargoPackageIdentity(content: string, inheritedVersion?: string): { name: string; version?: string } | undefined {
  const section = content.match(/(?:^|\n)[ \t]*\[package\][ \t]*\r?\n([\s\S]*?)(?=\r?\n[ \t]*\[|$)/)?.[1];
  if (!section) return undefined;
  const name = section.match(/(?:^|\n)\s*name\s*=\s*(["'])(.*?)\1/)?.[2];
  if (!name) return undefined;
  const directVersion = section.match(/(?:^|\n)\s*version\s*=\s*(["'])(.*?)\1/)?.[2];
  const inheritsVersion = /(?:^|\n)\s*version\.workspace\s*=\s*true\b/.test(section);
  const version = directVersion ?? (inheritsVersion ? inheritedVersion : '0.0.0');
  return { name, ...(version ? { version } : {}) };
}

function cargoPathDependencies(content: string): string[] {
  const paths: string[] = [];
  let inDependencies = false;
  for (const raw of content.split(/\r?\n/)) {
    const line = stripTomlComment(raw);
    const section = line.match(/^\[([^\]]+)\]$/)?.[1]?.trim();
    if (section) {
      inDependencies = /^(?:workspace\.)?(?:dependencies|dev-dependencies|build-dependencies)(?:\.|$)|^target\..+\.(?:dependencies|dev-dependencies|build-dependencies)(?:\.|$)/.test(section);
      continue;
    }
    if (!inDependencies) continue;
    const dependencyPath = line.match(/\bpath\s*=\s*(["'])(.*?)\1/)?.[2];
    if (dependencyPath) paths.push(dependencyPath);
  }
  return paths;
}

function parseCargoManifest(
  file: SourceFileLike, declarations: DependencyDeclaration[], errors: string[],
  inheritedVersions?: ReadonlyMap<string, InheritedDependencyVersion>,
): boolean {
  const errorsBefore = errors.length;
  const parsed = parseTomlDependencySections(
    file.content, file.relativePath, 'cargo',
    /^(?:dependencies|dev-dependencies|build-dependencies)$|^target\..+\.(?:dependencies|dev-dependencies|build-dependencies)$/,
    declarations, errors, new Set(), inheritedVersions,
  );
  if (errors.length > errorsBefore) return false;
  return parsed || /^\s*\[(?:package|workspace)\]/m.test(file.content);
}

function parsePipfileManifest(file: SourceFileLike, declarations: DependencyDeclaration[], errors: string[]): boolean {
  if (!file.content.trim()) return true;
  const errorsBefore = errors.length;
  const parsed = parseTomlDependencySections(file.content, file.relativePath, 'pypi', /^(?:packages|dev-packages)$/, declarations, errors);
  return errors.length === errorsBefore && (parsed || /^\s*\[[A-Za-z0-9_.-]+\]\s*$/m.test(file.content));
}

function isWellFormedProjectXml(content: string, expectedRoot: string): boolean {
  const stack: string[] = [];
  let root: string | undefined;
  let index = 0;
  while (index < content.length) {
    const start = content.indexOf('<', index);
    if (start < 0) break;
    if (content.startsWith('<!--', start)) {
      const end = content.indexOf('-->', start + 4);
      if (end < 0) return false;
      index = end + 3;
      continue;
    }
    if (content.startsWith('<![CDATA[', start)) {
      const end = content.indexOf(']]>', start + 9);
      if (end < 0) return false;
      index = end + 3;
      continue;
    }
    if (content.startsWith('<?', start)) {
      const end = content.indexOf('?>', start + 2);
      if (end < 0) return false;
      index = end + 2;
      continue;
    }
    if (content.startsWith('<!', start)) return false;
    if (content.startsWith('</', start)) {
      const match = content.slice(start + 2).match(/^([A-Za-z_][A-Za-z0-9_:.-]*)\s*>/);
      if (!match?.[1]) return false;
      if (stack.pop() !== match[1]) return false;
      index = start + 2 + match[0].length;
      continue;
    }
    if (stack.length === 0 && root) return false;
    const name = content.slice(start + 1).match(/^([A-Za-z_][A-Za-z0-9_:.-]*)/)?.[1];
    if (!name) return false;
    let quote: string | undefined;
    let end = -1;
    for (let position = start + 1 + name.length; position < content.length; position += 1) {
      const character = content[position]!;
      if (quote) {
        if (character === quote) quote = undefined;
      } else if (character === '"' || character === "'") quote = character;
      else if (character === '>') {
        end = position;
        break;
      }
    }
    if (end < 0 || quote) return false;
    const selfClosing = content.slice(start + 1 + name.length, end).trimEnd().endsWith('/');
    if (!selfClosing) stack.push(name);
    if (!root && (stack.length > 0 || selfClosing)) root = name;
    index = end + 1;
  }
  return stack.length === 0 && root?.toLowerCase() === expectedRoot.toLowerCase();
}

function parsePom(file: SourceFileLike, target: Dependency[]): boolean {
  if (!isWellFormedProjectXml(file.content, 'project')) return false;
  let found = false;
  let malformed = false;
  const openingTags = [...file.content.matchAll(/<dependency\b[^>]*>/gi)].length;
  const closingTags = [...file.content.matchAll(/<\/dependency\s*>/gi)].length;
  if (openingTags !== closingTags) malformed = true;
  for (const match of file.content.matchAll(/<dependency\b[^>]*>([\s\S]*?)<\/dependency\s*>/gi)) {
    const block = match[1] ?? '';
    const group = block.match(/<groupId>([^<]+)<\/groupId>/)?.[1];
    const artifact = block.match(/<artifactId>([^<]+)<\/artifactId>/)?.[1];
    const version = block.match(/<version>([^<]+)<\/version>/)?.[1];
    if (!group?.trim() || !artifact?.trim() || !version?.trim() || /\$\(|\$\{/.test(version)) {
      malformed = true;
      continue;
    }
    if (addDependency(target, 'maven', `${group}:${artifact}`, version, file.relativePath, false)) found = true;
    else malformed = true;
  }
  return !malformed && (found || /<project(?:\s|>)/i.test(file.content));
}

function parseCsproj(file: SourceFileLike, target: Dependency[]): boolean {
  if (!isWellFormedProjectXml(file.content, 'project')) return false;
  let malformed = false;
  let matched = 0;
  for (const match of file.content.matchAll(/<PackageReference\b([^>]*?)(?:\/>|>([\s\S]*?)<\/PackageReference>)/gi)) {
    matched += 1;
    const attributes = new Map([...match[1]!.matchAll(/([A-Za-z_:][A-Za-z0-9_:.-]*)\s*=\s*["']([^"']*)["']/g)]
      .map((attribute) => [attribute[1]!, attribute[2]!]));
    const name = attributes.get('Include');
    const version = attributes.get('Version') ?? match[2]?.match(/<Version>([^<]+)<\/Version>/)?.[1];
    if (!name?.trim() || !version?.trim() || /\$\(|\$\{/.test(version)) {
      malformed = true;
      continue;
    }
    if (!addDependency(target, 'nuget', name, version, file.relativePath, true)) malformed = true;
  }
  const openingTags = [...file.content.matchAll(/<PackageReference\b[^>]*>/gi)].length;
  if (openingTags !== matched) malformed = true;
  return !malformed;
}

function parsePyproject(file: SourceFileLike, target: Dependency[], errors: string[], declarations: DependencyDeclaration[]): boolean {
  const arrays: Array<{ body: string; index: number }> = [];
  let malformed = false;
  const arrayEnd = (start: number): number => {
    let depth = 0;
    let quote: string | undefined;
    let escaped = false;
    let comment = false;
    for (let index = start; index < file.content.length; index += 1) {
      const character = file.content[index]!;
      if (comment) {
        if (character === '\n') comment = false;
        continue;
      }
      if (quote) {
        if (escaped) escaped = false;
        else if (character === '\\' && quote === '"') escaped = true;
        else if (character === quote) quote = undefined;
        continue;
      }
      if (character === '#') comment = true;
      else if (character === '"' || character === "'") quote = character;
      else if (character === '[') depth += 1;
      else if (character === ']') {
        depth -= 1;
        if (depth === 0) return index;
      }
    }
    return -1;
  };
  const addArray = (value: string | undefined, index: number | undefined): void => {
    if (!value?.trimStart().startsWith('[')) {
      malformed = true;
      return;
    }
    const start = file.content.indexOf('[', index ?? 0);
    const end = start >= 0 ? arrayEnd(start) : -1;
    if (start < 0 || end < 0) {
      malformed = true;
      return;
    }
    arrays.push({ body: file.content.slice(start + 1, end), index: start + 1 });
  };
  for (const match of file.content.matchAll(/(?:^|\n)\s*dependencies\s*=\s*([^\n]*)/g)) addArray(match[1], match.index);
  const optional = file.content.match(/\[project\.optional-dependencies\]([\s\S]*?)(?=\n\[|$)/)?.[1];
  if (optional) {
    const offset = file.content.indexOf('[project.optional-dependencies]');
    for (const match of optional.matchAll(/^[ \t]*(?:[A-Za-z0-9_-]+|"([^"]+)"|'([^']+)')[ \t]*=[ \t]*([^\n]*)/gm)) {
      addArray(match[3], offset + (match.index ?? 0));
    }
  }
  const dynamicDependencies = /\bdynamic\s*=\s*\[[^\]]*["']dependencies["'][^\]]*\]/s.test(file.content);
  if (dynamicDependencies) {
    errors.push(`${file.relativePath} 使用 dynamic dependencies，无法生成完整固定依赖清单`);
  }
  if (/\[tool\.poetry(?:\.group\.[^\]]+)?\.(?:dependencies|dev-dependencies)\]/m.test(file.content)) {
    const errorsBefore = errors.length;
    const parsed = parseTomlDependencySections(
      file.content, file.relativePath, 'pypi',
      /^tool\.poetry(?:\.group\.[^.]+)?\.(?:dependencies|dev-dependencies)$/,
      declarations, errors, new Set(['python']),
    );
    if (!parsed && errors.length > errorsBefore) malformed = true;
  }
  if (arrays.length === 0) return !malformed && (dynamicDependencies || /^\s*\[(?:project|build-system|tool\.poetry)\]/m.test(file.content));
  for (const array of arrays) {
    let lineNumber = file.content.slice(0, array.index).split(/\r?\n/).length;
    for (const raw of array.body.split(/\r?\n/)) {
      lineNumber += 1;
      const line = stripTomlComment(raw);
      for (const match of line.matchAll(/["']([^"']+)["']/g)) {
        parsePythonRequirement(match[1]!, file.relativePath, lineNumber, target, errors);
      }
    }
  }
  return !malformed;
}

export function inventoryDependencies(projectName: string, inventory: SourceInventory): DependencyInventory {
  const dependencies: Dependency[] = [];
  const errors: string[] = [];
  const declarations: DependencyDeclaration[] = [];
  const npmLockNames = new Set(['package-lock.json', 'npm-shrinkwrap.json', 'yarn.lock', 'pnpm-lock.yaml']);
  const lockfileNames = new Set([
    'package-lock.json', 'npm-shrinkwrap.json', 'yarn.lock', 'pnpm-lock.yaml',
    'Pipfile.lock', 'poetry.lock', 'Cargo.lock',
  ]);
  const directNamesByDirectory = new Map<string, { manifest: string; names: Set<string>; lockDirectory: string }>();
  const lockedNamesByDirectory = new Map<string, Set<string>>();
  const workspaceNamesByDirectory = new Map<string, Set<string>>();
  const packageManifests = new Map<string, { file: SourceFileLike; manifest: Record<string, unknown> }>();
  for (const file of inventory.files.filter((item) => path.posix.basename(item.relativePath) === 'package.json')) {
    const manifest = parseJson(file.content);
    if (!isObject(manifest)) {
      errors.push(`${file.relativePath} 不是合法 JSON`);
      continue;
    }
    packageManifests.set(path.posix.dirname(file.relativePath), { file, manifest });
  }
  const npmLockDirectories = new Set(inventory.files
    .filter((file) => npmLockNames.has(path.posix.basename(file.relativePath)))
    .map((file) => path.posix.dirname(file.relativePath)));
  const npmWorkspaceRoots = new Map<string, string>();
  const manifestsByDepth = [...packageManifests.entries()].sort(([left], [right]) => left.split('/').length - right.split('/').length);
  for (const [directory, { file, manifest }] of manifestsByDepth) {
    if (manifest.workspaces === undefined) continue;
    const patterns = npmWorkspacePatterns(manifest.workspaces);
    if (!patterns) {
      errors.push(`${file.relativePath} 的 workspaces 必须是字符串数组或包含 packages 数组的对象`);
      continue;
    }
    if (!npmLockDirectories.has(directory)) continue;
    for (const memberDirectory of packageManifests.keys()) {
      if (!directoryContains(directory, memberDirectory) || npmWorkspaceRoots.has(memberDirectory)) continue;
      const relative = path.posix.relative(directory, memberDirectory);
      if (patterns.some((pattern) => workspacePatternMatches(relative, pattern))) npmWorkspaceRoots.set(memberDirectory, directory);
    }
  }
  let supported = false;
  for (const [directory, { file, manifest }] of packageManifests) {
    supported = true;
    const lockDirectory = npmWorkspaceRoots.get(directory) ?? directory;
    const directNames = new Set<string>();
    const optionalPeers = isObject(manifest.peerDependenciesMeta) ? manifest.peerDependenciesMeta : {};
    for (const section of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']) {
      const entries = manifest[section];
      if (entries === undefined) continue;
      if (!isObject(entries)) {
        errors.push(`${file.relativePath} 的 ${section} 必须是对象`);
        continue;
      }
      for (const [name, version] of Object.entries(entries)) {
        const optionalPeer = optionalPeers[name];
        if (section === 'peerDependencies' && isObject(optionalPeer) && optionalPeer.optional === true) continue;
        if (typeof version !== 'string') {
          errors.push(`${file.relativePath} 的 ${section}.${name} 版本必须是字符串`);
          continue;
        }
        directNames.add(name.toLowerCase());
        const alias = npmAlias(version);
        declarations.push({
          ecosystem: 'npm', directory, lockDirectory, name, spec: version, sourceFile: file.relativePath,
          ...(alias ? { lockName: alias.name } : {}),
        });
      }
    }
    directNamesByDirectory.set(directory, { manifest: file.relativePath, names: directNames, lockDirectory });
    const hasLock = npmLockDirectories.has(lockDirectory);
    if (directNames.size > 0 && !hasLock) {
      for (const section of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']) {
        const entries = manifest[section];
        if (!isObject(entries)) continue;
        for (const [name, version] of Object.entries(entries)) {
          const optionalPeer = optionalPeers[name];
          if (section === 'peerDependencies' && isObject(optionalPeer) && optionalPeer.optional === true) continue;
          if (typeof version === 'string' && /^\d/.test(version.replace(/^v/, ''))) {
            addDependency(dependencies, 'npm', name, version, file.relativePath, true);
          }
        }
      }
      errors.push(`${file.relativePath} 未附带同目录 npm 锁文件，无法生成完整依赖清单`);
    }
  }
  const cargoManifests = inventory.files.filter((file) => path.posix.basename(file.relativePath) === 'Cargo.toml');
  const cargoManifestByDirectory = new Map(cargoManifests.map((file) => [path.posix.dirname(file.relativePath), file]));
  const cargoWorkspaceRoots = new Map<string, string>();
  const cargoWorkspacePackageVersions = new Map<string, string>();
  const cargoInheritedVersions = new Map<string, ReadonlyMap<string, InheritedDependencyVersion>>();
  const cargoRoots = cargoManifests.filter((file) => /^\s*\[workspace\]/m.test(file.content)).sort((left, right) => (
    path.posix.dirname(left.relativePath).split('/').length - path.posix.dirname(right.relativePath).split('/').length
  ));
  const cargoRootDirectories = cargoRoots.map((file) => path.posix.dirname(file.relativePath));
  for (const rootDirectory of cargoRootDirectories) cargoWorkspaceRoots.set(rootDirectory, rootDirectory);
  for (const root of cargoRoots) {
    const directory = path.posix.dirname(root.relativePath);
    const belongsToNestedWorkspace = (candidate: string) => cargoRootDirectories.some((rootDirectory) => (
      rootDirectory !== directory && directoryContains(directory, rootDirectory) && directoryContains(rootDirectory, candidate)
    ));
    const inheritedDeclarations: DependencyDeclaration[] = [];
    parseTomlDependencySections(root.content, root.relativePath, 'cargo', /^workspace\.dependencies$/, inheritedDeclarations, []);
    const inherited = new Map(inheritedDeclarations.map((declaration) => [declaration.name, {
      spec: declaration.spec,
      ...(declaration.lockName ? { lockName: declaration.lockName } : {}),
      ...(declaration.dependencyPath ? { dependencyPath: declaration.dependencyPath } : {}),
    }]));
    const workspaceSection = root.content.match(/(?:^|\n)[ \t]*\[workspace\][ \t]*\r?\n([\s\S]*?)(?=\r?\n[ \t]*\[|$)/)?.[1] ?? '';
    const workspacePackageSection = root.content.match(/(?:^|\n)[ \t]*\[workspace\.package\][ \t]*\r?\n([\s\S]*?)(?=\r?\n[ \t]*\[|$)/)?.[1];
    const workspacePackageVersion = workspacePackageSection?.match(/(?:^|\n)\s*version\s*=\s*(["'])(.*?)\1/)?.[2];
    if (workspacePackageVersion) cargoWorkspacePackageVersions.set(directory, workspacePackageVersion);
    const members = workspaceSection.match(/\bmembers\s*=\s*\[([\s\S]*?)\]/)?.[1] ?? '';
    const excluded = workspaceSection.match(/\bexclude\s*=\s*\[([\s\S]*?)\]/)?.[1] ?? '';
    const quotedPatterns = (value: string): string[] => [...value.split(/\r?\n/).map(stripTomlComment).join('\n').matchAll(/["']([^"']+)["']/g)].map((match) => match[1]!);
    const patterns = quotedPatterns(members);
    const excludedPatterns = quotedPatterns(excluded);
    cargoWorkspaceRoots.set(directory, directory);
    cargoInheritedVersions.set(directory, inherited);
    const excludedDirectories = new Set(excludedPatterns.map((pattern) => pattern.replace(/\/$/, '')));
    const isExcluded = (relativeDirectory: string) => excludedDirectories.has(relativeDirectory) || [...excludedDirectories].some((directory) => relativeDirectory.startsWith(`${directory}/`));
    const memberDirectories = new Set<string>([directory]);
    for (const member of cargoManifests) {
      const memberDirectory = path.posix.dirname(member.relativePath);
      if (memberDirectory === directory || cargoWorkspaceRoots.has(memberDirectory) || belongsToNestedWorkspace(memberDirectory) || !directoryContains(directory, memberDirectory)) continue;
      const relative = path.posix.relative(directory, memberDirectory);
      if (patterns.some((pattern) => workspacePatternMatches(relative, pattern)) && !isExcluded(relative)) memberDirectories.add(memberDirectory);
    }
    let changed = true;
    while (changed) {
      changed = false;
      for (const memberDirectory of [...memberDirectories]) {
        const manifest = cargoManifestByDirectory.get(memberDirectory);
        if (!manifest) continue;
        for (const dependencyPath of cargoPathDependencies(manifest.content)) {
          const resolvedDirectory = path.posix.normalize(path.posix.join(memberDirectory, dependencyPath));
          const relative = path.posix.relative(directory, resolvedDirectory);
          if (resolvedDirectory === directory || memberDirectories.has(resolvedDirectory) || belongsToNestedWorkspace(resolvedDirectory) || isExcluded(relative) || cargoWorkspaceRoots.has(resolvedDirectory)) continue;
          if (!directoryContains(directory, resolvedDirectory) || !cargoManifestByDirectory.has(resolvedDirectory)) continue;
          memberDirectories.add(resolvedDirectory);
          changed = true;
        }
      }
    }
    for (const memberDirectory of memberDirectories) {
      cargoWorkspaceRoots.set(memberDirectory, directory);
      cargoInheritedVersions.set(memberDirectory, inherited);
    }
  }
  for (const file of inventory.files) {
    const base = path.posix.basename(file.relativePath);
    if (base === 'package.json') continue;
    const pythonRequirements = base.startsWith('requirements') && /\.(?:txt|in)$/.test(base);
    if (!MANIFESTS.has(base) && !pythonRequirements && !base.endsWith('.csproj')) continue;
    const directory = path.posix.dirname(file.relativePath);
    let parsed = false;
    try {
      if (base === 'package-lock.json' || base === 'npm-shrinkwrap.json') {
        const lockedNames = lockedNamesByDirectory.get(directory) ?? new Set<string>();
        const workspaceNames = workspaceNamesByDirectory.get(directory) ?? new Set<string>();
        lockedNamesByDirectory.set(directory, lockedNames);
        workspaceNamesByDirectory.set(directory, workspaceNames);
        parsed = parsePackageLock(file, dependencies, lockedNames, workspaceNames, { directory, manifests: packageManifests, workspaceRoots: npmWorkspaceRoots });
      } else if (base === 'yarn.lock') {
        const lockedNames = lockedNamesByDirectory.get(directory) ?? new Set<string>();
        lockedNamesByDirectory.set(directory, lockedNames);
        parsed = parseYarnLock(file.content, file.relativePath, dependencies, lockedNames);
      } else if (base === 'pnpm-lock.yaml') {
        const lockedNames = lockedNamesByDirectory.get(directory) ?? new Set<string>();
        lockedNamesByDirectory.set(directory, lockedNames);
        parsed = parsePnpmLock(file.content, file.relativePath, dependencies, lockedNames);
      } else if (pythonRequirements) parsed = parseRequirements(file, dependencies, errors);
      else if (base === 'Pipfile') parsed = parsePipfileManifest(file, declarations, errors);
      else if (base === 'Pipfile.lock') parsed = parsePipfileLock(file, dependencies);
      else if (base === 'poetry.lock') parsed = parsePoetryLock(file, dependencies);
      else if (base === 'Cargo.toml') {
        const declarationsBefore = declarations.length;
        parsed = parseCargoManifest(file, declarations, errors, cargoInheritedVersions.get(directory));
        const lockDirectory = cargoWorkspaceRoots.get(directory) ?? directory;
        for (const declaration of declarations.slice(declarationsBefore)) declaration.lockDirectory = lockDirectory;
      } else if (base === 'Cargo.lock') parsed = parseCargoLock(file, dependencies);
      else if (base === 'go.mod') parsed = parseGoMod(file, dependencies);
      else if (base === 'packages.lock.json') parsed = parseNugetLock(file, dependencies);
      else if (base === 'composer.lock') parsed = parseComposerLock(file, dependencies);
      else if (base === 'Gemfile.lock') parsed = parseGemLock(file, dependencies);
      else if (base === 'pom.xml') parsed = parsePom(file, dependencies);
      else if (base === 'pyproject.toml') parsed = parsePyproject(file, dependencies, errors, declarations);
      else if (base.endsWith('.csproj')) parsed = parseCsproj(file, dependencies);
    } catch (error) {
      errors.push(`${file.relativePath} 解析失败：${(error as Error).message}`);
    }
    if (parsed) supported = true;
    else errors.push(`${file.relativePath} 无法解析为受支持的依赖清单或锁文件`);
  }
  for (const pyproject of inventory.files.filter((file) => path.posix.basename(file.relativePath) === 'pyproject.toml')) {
    const directory = path.posix.dirname(pyproject.relativePath);
    if (/\[tool\.poetry(?:\.group\.[^\]]+)?\.dependencies\]/m.test(pyproject.content)
      && !inventory.files.some((file) => path.posix.dirname(file.relativePath) === directory && path.posix.basename(file.relativePath) === 'poetry.lock')) {
      errors.push(`${pyproject.relativePath} 包含 Poetry 依赖但缺少同目录 poetry.lock，无法生成完整固定依赖清单`);
    }
  }
  for (const direct of directNamesByDirectory.values()) {
    if (direct.names.size === 0) continue;
    const lockedNames = lockedNamesByDirectory.get(direct.lockDirectory) ?? new Set<string>();
    const missing = [...direct.names].filter((name) => !lockedNames.has(name));
    if (missing.length > 0) errors.push(`${direct.manifest} 的 npm 锁文件缺少直接依赖：${missing.join('、')}`);
  }
  for (const declaration of declarations) {
    const lockDirectory = declaration.lockDirectory ?? declaration.directory;
    const lockName = declaration.lockName ?? declaration.name;
    let pathVersion: string | undefined;
    if (declaration.dependencyPath) {
      const target = cargoManifestByDirectory.get(declaration.dependencyPath);
      const workspaceRoot = cargoWorkspaceRoots.get(declaration.dependencyPath);
      const inheritedVersion = workspaceRoot ? cargoWorkspacePackageVersions.get(workspaceRoot) : undefined;
      const identity = target ? cargoPackageIdentity(target.content, inheritedVersion) : undefined;
      if (!identity || normalizeDependencyName('cargo', identity.name) !== normalizeDependencyName('cargo', lockName)) {
        errors.push(`${declaration.sourceFile} 的 ${declaration.name} path 依赖无法核对：${declaration.dependencyPath}`);
        continue;
      }
      pathVersion = identity.version;
      if (!pathVersion) {
        errors.push(`${declaration.sourceFile} 的 ${declaration.name} path 依赖无法核对目标版本：${declaration.dependencyPath}`);
        continue;
      }
      const sourced = dependencies.some((dependency) => (
        dependency.ecosystem === 'cargo'
        && normalizeDependencyName('cargo', dependency.name) === normalizeDependencyName('cargo', lockName)
        && dependency.version === pathVersion
        && path.posix.dirname(dependency.sourceFile) === lockDirectory
        && lockfileNames.has(path.posix.basename(dependency.sourceFile))
        && dependency.lockSource !== undefined
      ));
      if (sourced) {
        errors.push(`${declaration.sourceFile} 的 ${declaration.name} path 依赖拒绝带 registry/git 来源的锁项：${declaration.dependencyPath}`);
        continue;
      }
    }
    const candidates = dependencies.filter((dependency) => (
      dependency.ecosystem === declaration.ecosystem
      && normalizeDependencyName(dependency.ecosystem, dependency.name) === normalizeDependencyName(declaration.ecosystem, lockName)
      && (!pathVersion || dependency.version === pathVersion)
      && (!declaration.dependencyPath || dependency.lockSource === undefined)
      && path.posix.dirname(dependency.sourceFile) === lockDirectory
      && lockfileNames.has(path.posix.basename(dependency.sourceFile))
    ));
    const installed = candidates.filter((dependency) => dependency.installPath);
    let selected = installed.length > 0 ? [] : candidates;
    if (installed.length > 0) {
      let directory = declaration.directory;
      while (directory === lockDirectory || directoryContains(lockDirectory, directory)) {
        const installPath = `${directory === '.' ? '' : `${directory}/`}node_modules/${declaration.name}`;
        const dependency = installed.find((item) => item.installPath === installPath);
        if (dependency) {
          selected = [dependency];
          break;
        }
        if (directory === lockDirectory) break;
        const parent = path.posix.dirname(directory);
        if (parent === directory) break;
        directory = parent;
      }
    }
    if (selected.length === 0) {
      if (pathVersion) {
        errors.push(`${declaration.sourceFile} 的 ${declaration.name} path 依赖锁文件缺少匹配版本 ${pathVersion}：${declaration.dependencyPath}`);
      } else {
        errors.push(`${declaration.sourceFile} 的 ${declaration.ecosystem} 锁文件缺少直接依赖${installed.length > 0 ? '安装路径' : ''}：${declaration.name}`);
      }
      continue;
    }
    if (declaration.ecosystem === 'npm' && selected.length === 1 && selected[0]?.installPath) selected[0].direct = true;
    const workspaceSpec = declaration.ecosystem === 'npm' && declaration.spec.startsWith('workspace:')
      ? declaration.spec.slice('workspace:'.length).trim()
      : undefined;
    if (workspaceSpec !== undefined && !workspaceNamesByDirectory.get(lockDirectory)?.has(lockName.toLowerCase())) {
      errors.push(`${declaration.sourceFile} 的 ${declaration.name} 版本约束无法核对：${declaration.spec}（未找到 npm workspace 本地成员）`);
      continue;
    }
    const alias = declaration.ecosystem === 'npm' ? npmAlias(declaration.spec) : undefined;
    const spec = workspaceSpec !== undefined ? workspaceSpec : alias?.version ?? declaration.spec;
    let localVersion: string | undefined;
    if (declaration.ecosystem === 'npm' && declaration.spec.startsWith('file:')) {
      const localPath = declaration.spec.slice('file:'.length);
      const localDirectory = !path.posix.isAbsolute(localPath) && !/^[A-Za-z]:\//.test(localPath)
        ? path.posix.normalize(path.posix.join(declaration.directory, localPath))
        : undefined;
      const localManifest = localDirectory ? packageManifests.get(localDirectory)?.manifest : undefined;
      if (!isObject(localManifest) || typeof localManifest.name !== 'string'
        || localManifest.name.toLowerCase() !== lockName.toLowerCase() || typeof localManifest.version !== 'string') {
        errors.push(`${declaration.sourceFile} 的 ${declaration.name} file 依赖无法核对本地包：${declaration.spec}`);
        continue;
      }
      localVersion = localManifest.version;
    }
    const satisfies = (dependency: Dependency): boolean | null => localVersion !== undefined
      ? dependency.version === localVersion
      : versionSatisfiesSpec(dependency.version, spec, declaration.ecosystem);
    const matches = selected.map(satisfies);
    if (!matches.includes(true)) {
      errors.push(matches.includes(null)
        ? `${declaration.sourceFile} 的 ${declaration.name} 版本约束无法核对：${declaration.spec}`
        : `${declaration.sourceFile} 的 ${declaration.name} 锁文件版本不满足声明：${declaration.spec}`);
      continue;
    }
    for (const dependency of selected) {
      if (satisfies(dependency) === true) dependency.direct = true;
    }
  }
  const unique = new Map<string, Dependency>();
  for (const dependency of dependencies) {
    const key = `${dependency.ecosystem}:${dependency.name.toLowerCase()}:${dependency.version}:${dependency.sourceFile}`;
    const previous = unique.get(key);
    const license = previous?.license && dependency.license && previous.license !== dependency.license
      ? [...new Set([previous.license, dependency.license])].join(' OR ')
      : previous?.license ?? dependency.license;
    const installPath = previous?.installPath ?? dependency.installPath;
    unique.set(key, previous ? {
      ...previous,
      direct: previous.direct || dependency.direct,
      ...(license ? { license } : {}),
      ...(installPath ? { installPath } : {}),
    } : dependency);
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

interface ParsedVersion {
  core: number[];
  prerelease: string[];
}

function versionParts(version: string): ParsedVersion | null {
  const clean = version.trim().replace(/^v/, '').split('+')[0] ?? '';
  if (!/^\d+(?:\.\d+){0,2}(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/.test(clean)) return null;
  const separator = clean.indexOf('-');
  const core = separator >= 0 ? clean.slice(0, separator) : clean;
  const prerelease = separator >= 0 ? clean.slice(separator + 1).split('.') : [];
  const parts = core.split('.').map((part) => Number.parseInt(part, 10));
  if (parts.length === 0 || parts.some((part) => !Number.isSafeInteger(part))) return null;
  return { core: [parts[0] ?? 0, parts[1] ?? 0, parts[2] ?? 0], prerelease };
}

export function versionLessThan(left: string, right: string): boolean | null {
  const a = versionParts(left);
  const b = versionParts(right);
  if (!a || !b) return null;
  for (let index = 0; index < 3; index += 1) {
    if (a.core[index]! !== b.core[index]!) return a.core[index]! < b.core[index]!;
  }
  if (a.prerelease.length === 0 && b.prerelease.length === 0) return false;
  if (a.prerelease.length === 0) return false;
  if (b.prerelease.length === 0) return true;
  for (let index = 0; index < Math.max(a.prerelease.length, b.prerelease.length); index += 1) {
    const leftPart = a.prerelease[index];
    const rightPart = b.prerelease[index];
    if (leftPart === undefined) return true;
    if (rightPart === undefined) return false;
    if (leftPart === rightPart) continue;
    const leftNumeric = /^\d+$/.test(leftPart);
    const rightNumeric = /^\d+$/.test(rightPart);
    if (leftNumeric && rightNumeric) {
      const leftValue = leftPart.replace(/^0+/, '') || '0';
      const rightValue = rightPart.replace(/^0+/, '') || '0';
      if (leftValue.length !== rightValue.length) return leftValue.length < rightValue.length;
      return leftValue < rightValue;
    }
    if (leftNumeric !== rightNumeric) return leftNumeric;
    return leftPart < rightPart;
  }
  return false;
}

function scanDependenciesBuiltin(inventory: DependencyInventory): ScannerOutcome {
  const findings: SecurityFinding[] = [];
  const errors: string[] = [];
  for (const dependency of inventory.dependencies) {
    for (const advisory of ADVISORIES) {
      if (advisory.ecosystem !== dependency.ecosystem || advisory.name.toLowerCase() !== dependency.name.toLowerCase()) continue;
      const comparison = versionLessThan(dependency.version, advisory.fixed);
      if (comparison === null) {
        errors.push(`${dependency.ecosystem} 依赖 ${dependency.name}@${dependency.version} 的版本无法与已修复版本 ${advisory.fixed} 核对`);
        continue;
      }
      if (comparison !== true) continue;
      findings.push(finding({
        scanner: 'dependencies', ruleId: `dependency.${advisory.cve.toLowerCase()}`, title: advisory.title,
        description: `${dependency.ecosystem} 依赖 ${dependency.name}@${dependency.version} 低于已修复版本 ${advisory.fixed}。`,
        severity: advisory.severity, confidence: 0.96, cve: [advisory.cve], cwe: ['CWE-1035'],
        package: dependency.purl,
        file: dependency.sourceFile, evidence: `${dependency.name}@${dependency.version} < ${advisory.fixed}`,
        remediation: `升级 ${dependency.name} 到 ${advisory.fixed} 或更高版本，并运行回归测试；同时使用外部漏洞库复核。`,
      }));
    }
  }
  return {
    findings,
    ...(errors.length > 0 ? { error: errors.join('；') } : {}),
    data: { dependencies: inventory.dependencies },
    reason: '内置已知漏洞基线不是完整漏洞数据库；完整供应链审计需外接 OSV/Trivy 等实时来源。',
  };
}

const OSV_ECOSYSTEMS: Record<Dependency['ecosystem'], string> = {
  npm: 'npm',
  pypi: 'PyPI',
  cargo: 'crates.io',
  go: 'Go',
  nuget: 'NuGet',
  composer: 'Packagist',
  gem: 'RubyGems',
  maven: 'Maven',
};

interface OsvVulnerability {
  id?: string;
  summary?: string;
  aliases?: string[];
  severity?: Array<{ type?: string; score?: string }>;
  database_specific?: { severity?: string };
  affected?: Array<{
    package?: { ecosystem?: string; name?: string };
    ranges?: Array<{ events?: Array<{ fixed?: string }> }>;
  }>;
}

function osvSeverity(vulnerability: OsvVulnerability): SecuritySeverity {
  // OSV 的规范严重度信号是 severity[].score（CVSS 向量/分数）；只读 database_specific.severity
  // 会把只带 severity 数组的 GHSA/PYSEC 记录一律降为 medium，默认阻断级别（high/critical）失效。
  let cvss: number | undefined;
  for (const entry of vulnerability.severity ?? []) {
    const parsed = parseCvssScore(entry?.score);
    if (parsed !== undefined) cvss = cvss === undefined ? parsed : Math.max(cvss, parsed);
  }
  if (cvss !== undefined) {
    if (cvss >= 9) return 'critical';
    if (cvss >= 7) return 'high';
    if (cvss >= 4) return 'medium';
    return cvss > 0 ? 'low' : 'info';
  }
  const raw = (vulnerability.database_specific?.severity ?? '').toLowerCase();
  if (raw.includes('critical')) return 'critical';
  if (raw.includes('high')) return 'high';
  if (raw.includes('moderate') || raw.includes('medium')) return 'medium';
  if (raw.includes('low')) return 'low';
  return 'medium';
}

function osvFixedVersion(vulnerability: OsvVulnerability, dependency: Dependency): string | undefined {
  const fixes = new Set<string>();
  const ecosystem = OSV_ECOSYSTEMS[dependency.ecosystem];
  for (const affected of vulnerability.affected ?? []) {
    if (affected.package?.name?.toLowerCase() !== dependency.name.toLowerCase()) continue;
    if (affected.package?.ecosystem && affected.package.ecosystem !== ecosystem) continue;
    for (const range of affected.ranges ?? []) {
      for (const event of range.events ?? []) {
        if (event.fixed) fixes.add(event.fixed);
      }
    }
  }
  const newer = [...fixes]
    .filter((version) => versionLessThan(dependency.version, version) === true)
    .sort((left, right) => {
      if (left === right) return 0;
      return versionLessThan(left, right) === true ? -1 : 1;
    });
  // 没有比当前版本更新的修复版本时不要随便给一个（可能是降级）版本。
  return newer[0];
}

async function fetchOsvJson(
  url: string,
  init: RequestInit,
  timeoutMs: number,
  label: string,
): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { ...init, signal: controller.signal });
    if (!response.ok) throw new Error(`${label} 返回 HTTP ${response.status}`);
    return await response.json();
  } catch (error) {
    const aborted = (error as Error).name === 'AbortError';
    throw new Error(aborted ? `${label} 超时 ${timeoutMs}ms` : `${label} 失败：${(error as Error).message}`);
  } finally {
    clearTimeout(timer);
  }
}

async function scanDependenciesOsv(
  inventory: DependencyInventory,
  database: SecurityDependencyDatabaseConfig,
): Promise<ScannerOutcome> {
  const findings: SecurityFinding[] = [];
  const errors: string[] = [];
  const versionQueryable = inventory.dependencies
    .filter((dependency) => versionLessThan(dependency.version, dependency.version) !== null);
  const queryable = versionQueryable.slice(0, database.maxQueries);
  const unparseable = inventory.dependencies.length - versionQueryable.length;
  const budgetSkipped = versionQueryable.length - queryable.length;
  const skipped = unparseable + budgetSkipped;
  const builtin = scanDependenciesBuiltin(inventory);
  findings.push(...builtin.findings);
  if (queryable.length === 0) {
    if (inventory.dependencies.length === 0) {
      return {
        findings,
        reason: '依赖清单为空，未查询 OSV 实时漏洞库，仅返回内置漏洞基线结果。',
      };
    }
    return {
      findings,
      error: `依赖清单共 ${inventory.dependencies.length} 个条目，但均无法用于 OSV 实时查询（版本缺失或非标准版本号），已退回内置漏洞基线；本次依赖未经过实时漏洞库覆盖`,
      reason: `依赖版本均无法用于 OSV 实时查询（${skipped} 个跳过），已退回内置漏洞基线。`,
    };
  }

  const idsByPurl = new Map<string, Set<string>>();
  const dependencyByPurl = new Map(queryable.map((dependency) => [dependency.purl, dependency]));
  let failedBatches = 0;
  let totalBatches = 0;
  for (let start = 0; start < queryable.length; start += 50) {
    totalBatches += 1;
    const chunk = queryable.slice(start, start + 50);
    const body = {
      queries: chunk.map((dependency) => ({
        package: {
          name: normalizeDependencyName(dependency.ecosystem, dependency.name),
          ecosystem: OSV_ECOSYSTEMS[dependency.ecosystem],
        },
        version: dependency.version,
      })),
    };
    try {
      const payload = await fetchOsvJson(
        `${database.endpoint}/v1/querybatch`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        },
        database.timeoutMs,
        'OSV querybatch',
      ) as { results?: Array<{ vulns?: Array<{ id?: string }> }> };
      const results = Array.isArray(payload?.results) ? payload.results : [];
      for (let index = 0; index < chunk.length; index += 1) {
        const dependency = chunk[index]!;
        const ids = new Set<string>();
        for (const vulnerability of results[index]?.vulns ?? []) {
          if (vulnerability?.id) ids.add(vulnerability.id);
        }
        if (ids.size > 0) idsByPurl.set(dependency.purl, ids);
      }
    } catch (error) {
      failedBatches += 1;
      errors.push((error as Error).message);
    }
  }

  if (totalBatches > 0 && failedBatches === totalBatches) {
    return {
      findings,
      error: errors.slice(0, 3).join('；'),
      data: { database: 'osv', endpoint: database.endpoint, queried: queryable.length, skipped, failedBatches },
      reason: 'OSV 实时漏洞库全部查询失败，已退回内置漏洞基线结果。',
    };
  }

  const uniqueIds = [...new Set([...idsByPurl.values()].flatMap((ids) => [...ids]))];
  if (uniqueIds.length > database.maxQueries) {
    errors.push(`OSV 漏洞详情数量 ${uniqueIds.length} 超过 max_queries ${database.maxQueries}，超出部分未取详情。`);
  }
  const details = new Map<string, OsvVulnerability>();
  for (const id of uniqueIds.slice(0, database.maxQueries)) {
    try {
      const detail = await fetchOsvJson(
        `${database.endpoint}/v1/vulns/${encodeURIComponent(id)}`,
        {},
        database.timeoutMs,
        `OSV ${id}`,
      ) as OsvVulnerability;
      details.set(id, detail);
    } catch (error) {
      errors.push((error as Error).message);
      details.set(id, { id });
    }
  }

  const builtinCves = new Set(builtin.findings.flatMap((item) => (
    (item.cve ?? []).map((cve) => `${item.package ?? ''}|${cve.toUpperCase()}`)
  )));
  for (const [purl, ids] of idsByPurl) {
    const dependency = dependencyByPurl.get(purl);
    if (!dependency) continue;
    for (const id of ids) {
      const vulnerability = details.get(id) ?? { id };
      const cves = [...new Set([id, ...(vulnerability.aliases ?? [])])]
        .filter((alias) => /^CVE-/i.test(alias))
        .map((alias) => alias.toUpperCase());
      if (cves.some((cve) => builtinCves.has(`${dependency.purl}|${cve}`))) continue;
      const fixed = osvFixedVersion(vulnerability, dependency);
      findings.push(finding({
        scanner: 'dependencies',
        ruleId: `dependency.osv.${id.toLowerCase()}`,
        title: vulnerability.summary ?? `OSV 漏洞 ${id}`,
        description: `OSV 实时漏洞库命中 ${dependency.ecosystem} 依赖 ${dependency.name}@${dependency.version}（${id}）。`,
        severity: osvSeverity(vulnerability),
        confidence: 0.9,
        cve: cves,
        cwe: ['CWE-1035'],
        package: dependency.purl,
        file: dependency.sourceFile,
        evidence: `${dependency.name}@${dependency.version} 命中 ${id}`,
        remediation: fixed
          ? `升级 ${dependency.name} 到 ${fixed} 或更高版本，并运行回归测试。`
          : `按 ${id} 公告修复，并复核上游依赖链。`,
      }));
    }
  }

  return {
    findings,
    ...(errors.length > 0 || budgetSkipped > 0
      ? {
        error: errors.length > 0
          ? `OSV 实时漏洞库部分查询失败：${errors.slice(0, 3).join('；')}`
          : `OSV 实时查询受 max_queries=${database.maxQueries} 限制，${budgetSkipped} 个依赖未查询，实时库未覆盖全部依赖`,
      }
      : {}),
    data: {
      database: 'osv',
      endpoint: database.endpoint,
      queried: queryable.length,
      skipped,
      unparseable,
      budgetSkipped,
      vulnerabilities: uniqueIds.length,
    },
    reason: `已查询 OSV 实时漏洞库（${queryable.length} 个依赖，跳过 ${skipped} 个无法查询或超出 max_queries 的条目）。`,
  };
}

export async function scanDependencies(
  inventory: DependencyInventory,
  database?: SecurityDependencyDatabaseConfig,
): Promise<ScannerOutcome> {
  if (database?.mode === 'osv') return scanDependenciesOsv(inventory, database);
  return scanDependenciesBuiltin(inventory);
}

function licenseValueOf(entry: unknown): string | undefined {
  if (!entry || typeof entry !== 'object') return undefined;
  const record = entry as Record<string, unknown>;
  if (typeof record.expression === 'string') return record.expression;
  const license = record.license;
  if (license && typeof license === 'object') {
    const name = (license as Record<string, unknown>).name;
    if (typeof name === 'string') return name;
  }
  // 兼容旧产物 { name }，避免合并历史 SBOM 时丢失许可证。
  return typeof record.name === 'string' ? record.name : undefined;
}

function licenseEntry(value: string): Record<string, unknown> {
  return /\b(?:AND|OR|WITH)\b/.test(value)
    ? { expression: value }
    : { license: { name: value } };
}

export function generateSbom(config: Config, dependencies: Dependency[]): Record<string, unknown> {
  const components = new Map<string, Record<string, unknown>>();
  for (const dependency of dependencies) {
    const existing = components.get(dependency.purl);
    if (!existing) {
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
        ...(dependency.license
          ? { licenses: [licenseEntry(dependency.license)] }
          : {}),
      });
      continue;
    }
    const properties = existing.properties as Array<{ name: string; value: string }>;
    if (!properties.some((property) => property.name === 'eyeguard:source' && property.value === dependency.sourceFile)) {
      properties.push({ name: 'eyeguard:source', value: dependency.sourceFile });
    }
    if (dependency.direct) {
      const directProperty = properties.find((property) => property.name === 'eyeguard:direct');
      if (directProperty) directProperty.value = 'true';
      else properties.push({ name: 'eyeguard:direct', value: 'true' });
    }
    const licenses = new Set<string>();
    for (const entry of (existing.licenses as unknown[] | undefined) ?? []) {
      const value = licenseValueOf(entry);
      if (value) licenses.add(value);
    }
    if (dependency.license) licenses.add(dependency.license);
    if (licenses.size > 0) existing.licenses = [...licenses].sort().map(licenseEntry);
    if (licenses.size > 1 && !properties.some((property) => property.name === 'eyeguard:license-conflict')) {
      properties.push({ name: 'eyeguard:license-conflict', value: [...licenses].sort().join(' | ') });
    }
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
  let depth = 0;
  for (const character of expression) {
    if (character === '(') depth += 1;
    if (character === ')') depth -= 1;
    if (depth < 0) return 'unknown';
  }
  if (depth !== 0) return 'unknown';
  const tokens = expression.replace(/[()]/g, ' ').split(/\s+/).filter(Boolean);
  const values: string[] = [];
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index]!;
    if (/^(?:AND|OR)$/i.test(token)) continue;
    if (/^WITH$/i.test(token)) {
      const exception = tokens[++index];
      if (!exception || values.length === 0) return 'unknown';
      values[values.length - 1] = `${values[values.length - 1]} WITH ${exception}`;
      continue;
    }
    values.push(token);
  }
  if (values.length === 0) return 'unknown';
  if (values.some((value) => config.security.licensePolicy.denied.some((pattern) => licenseMatches(value, pattern)))) return 'denied';
  if (values.every((value) => config.security.licensePolicy.allowed.some((pattern) => licenseMatches(value, pattern)))) return 'allowed';
  if (values.some((value) => config.security.licensePolicy.review.some((pattern) => licenseMatches(value, pattern)))) return 'review';
  return 'unknown';
}

export function scanLicenses(config: Config, inventory: SourceInventory, dependencies: Dependency[]): ScannerOutcome {
  const findings: SecurityFinding[] = [];
  const unknown: string[] = [];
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
    } else if (disposition === 'unknown') {
      if (config.security.licensePolicy.failOnUnknown) unknown.push(candidate.name);
      else findings.push(finding({
        scanner: 'licenses', ruleId: 'license.unknown', title: `依赖许可证无法识别：${candidate.name}`,
        description: `${candidate.name} 的许可证 ${candidate.expression} 不在允许列表，且未明确归类。`,
        severity: 'low', confidence: 0.8, file: candidate.file,
        evidence: `${candidate.name}: ${candidate.expression}`, remediation: '补齐许可证元数据并更新许可证策略。',
      }));
    }
  }
  if (unknown.length > 0) {
    return {
      findings,
      error: `存在 ${new Set(unknown).size} 个未知许可证，按策略失败闭合：${[...new Set(unknown)].join(', ')}`,
      reason: '许可证扫描基于清单元数据，不替代法务审查；锁文件未提供许可证时会形成数据盲区。',
    };
  }
  return {
    findings,
    reason: '许可证扫描基于清单元数据，不替代法务审查；锁文件未提供许可证时会形成数据盲区。',
  };
}
