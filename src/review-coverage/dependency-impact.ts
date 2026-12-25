// E-003 相对 import 依赖闭包：变更的底层文件即使不直接匹配 requirements.paths，也可通过 import 链命中审查项。
import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { globToRegExp } from './change-impact.js';
import type { ReviewCoverageConfig } from './types.js';

const IGNORE_DIRS = new Set(['node_modules', '.git', '.eyeguard', '.tmp', 'dist', 'build', 'coverage', '.next', 'out', '.cache']);
const CODE_EXTENSIONS = ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs'];
const RESOLVE_EXTENSIONS = ['', '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.json', '.vue', '.css'];
const MAX_FILES = 5000;

function normalizeFile(file: string): string {
  return file.trim().replace(/\\/g, '/').replace(/^\.\//, '');
}

async function collectProjectFiles(root: string): Promise<{ files: string[]; truncated: boolean }> {
  const files: string[] = [];
  let truncated = false;
  const stack = [''];
  while (stack.length > 0) {
    const relativeDir = stack.pop()!;
    const absoluteDir = relativeDir ? path.join(root, relativeDir) : root;
    let entries;
    try {
      entries = await readdir(absoluteDir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const relative = relativeDir ? `${relativeDir}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (!IGNORE_DIRS.has(entry.name)) stack.push(relative);
      } else if (entry.isFile()) {
        if (files.length >= MAX_FILES) {
          truncated = true;
          return { files, truncated };
        }
        files.push(normalizeFile(relative));
      }
    }
  }
  return { files, truncated };
}

export function extractRelativeImports(text: string): string[] {
  const specs = new Set<string>();
  const patterns = [
    /\b(?:import|export)\s+(?:[^'";]*?\sfrom\s+)?['"](\.[^'"]+)['"]/g,
    /\b(?:require|import)\s*\(\s*['"](\.[^'"]+)['"]\s*\)/g,
  ];
  for (const pattern of patterns) {
    for (const match of text.matchAll(pattern)) {
      if (match[1]) specs.add(match[1]);
    }
  }
  return [...specs];
}

function relativeCandidate(root: string, base: string): string | undefined {
  const normalized = path.posix.normalize(base);
  if (normalized === '..' || normalized.startsWith('../') || normalized.startsWith('/')) return undefined;
  return normalizeFile(normalized);
}

async function resolveImport(root: string, fromFile: string, spec: string, knownFiles: Set<string>): Promise<string | undefined> {
  const raw = path.posix.normalize(path.posix.join(path.posix.dirname(fromFile), spec.replace(/\\/g, '/')));
  const base = relativeCandidate(root, raw);
  if (!base) return undefined;
  const candidates: string[] = [];
  for (const extension of RESOLVE_EXTENSIONS) candidates.push(`${base}${extension}`);
  // TypeScript ESM 常见写法：import './util.js' 实际指向 src/util.ts 等源码后缀
  const jsMatch = base.match(/^(.*)\.(?:js|jsx|mjs|cjs)$/);
  if (jsMatch?.[1]) {
    for (const extension of ['.ts', '.tsx', '.mts', '.cts', '.d.ts']) candidates.push(`${jsMatch[1]}${extension}`);
  }
  for (const extension of CODE_EXTENSIONS) candidates.push(`${base}/index${extension}`);
  for (const candidate of candidates) {
    const normalized = normalizeFile(candidate);
    if (knownFiles.has(normalized)) return normalized;
    try {
      const info = await stat(path.join(root, normalized));
      if (info.isFile()) return normalized;
    } catch {
      // 继续尝试下一个后缀
    }
  }
  return undefined;
}

export interface DependencyImpactExpansion {
  dependencyMatches: Record<string, string[]>;
  scannedFiles: number;
  truncated: boolean;
  notes: string[];
}

/**
 * 对每个声明了 paths 的审查需求：找出匹配 paths 的工程文件，沿相对 import 闭包展开，
 * 若闭包内包含变更文件，则把该变更文件记录为该需求的依赖命中来源（不改变直接命中语义）。
 */
export async function expandChangedByDependencies(
  config: ReviewCoverageConfig | undefined,
  configDir: string,
  changedFilesInput: string[],
): Promise<DependencyImpactExpansion> {
  const changedFiles = new Set(changedFilesInput.map(normalizeFile).filter(Boolean));
  if (!config?.requirements?.length || changedFiles.size === 0) {
    return { dependencyMatches: {}, scannedFiles: 0, truncated: false, notes: [] };
  }
  const { files, truncated } = await collectProjectFiles(configDir);
  const knownFiles = new Set(files);
  const importCache = new Map<string, string[]>();

  const importsOf = async (file: string): Promise<string[]> => {
    const cached = importCache.get(file);
    if (cached) return cached;
    if (!CODE_EXTENSIONS.some((extension) => file.endsWith(extension))) {
      importCache.set(file, []);
      return [];
    }
    let text = '';
    try {
      text = await readFile(path.join(configDir, file), 'utf8');
    } catch {
      importCache.set(file, []);
      return [];
    }
    const resolved: string[] = [];
    for (const spec of extractRelativeImports(text)) {
      const target = await resolveImport(configDir, file, spec, knownFiles);
      if (target) resolved.push(target);
    }
    importCache.set(file, resolved);
    return resolved;
  };

  const dependencyMatches: Record<string, string[]> = {};
  const notes: string[] = [];
  for (const requirement of config.requirements) {
    const patterns = requirement.paths ?? [];
    if (patterns.length === 0) continue;
    const matchers = patterns.map((pattern) => globToRegExp(pattern));
    const entryFiles = files.filter((file) => matchers.some((matcher) => matcher.test(file)));
    if (entryFiles.length === 0) continue;
    const visited = new Set<string>();
    const queue = [...entryFiles];
    const depHits = new Set<string>();
    while (queue.length > 0) {
      const current = queue.shift()!;
      if (visited.has(current)) continue;
      visited.add(current);
      if (changedFiles.has(current)) depHits.add(current);
      for (const imported of await importsOf(current)) {
        if (!visited.has(imported)) queue.push(imported);
      }
    }
    if (depHits.size > 0) {
      dependencyMatches[requirement.id] = [...depHits].sort();
    }
  }
  if (truncated) notes.push(`工程文件数超过 ${MAX_FILES} 上限，import 依赖闭包扫描已截断`);
  return { dependencyMatches, scannedFiles: files.length, truncated, notes };
}
