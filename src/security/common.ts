import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import type { SecurityFinding, SecurityScannerResult, SecuritySeverity } from '../types.js';
import { toPosix, truncate } from '../util.js';
import { createSecurityFinding } from './model.js';
import { redactObject, redactText } from './redact.js';

const MAX_FILES = 10000;
const MAX_FILE_BYTES = 8 * 1024 * 1024;
const MAX_TOTAL_BYTES = 128 * 1024 * 1024;
const SKIP_DIRS = new Set([
  '.git', '.eyeguard', '.venv', 'venv', 'node_modules', 'vendor', 'dist', 'build',
  'target', 'bin', 'obj', 'coverage', '.next', '.nuxt', '.cache', '__pycache__',
]);
const TEXT_EXTENSIONS = new Set([
  '.js', '.jsx', '.mjs', '.cjs', '.ts', '.tsx', '.vue', '.svelte', '.json', '.jsonc',
  '.py', '.pyw', '.java', '.kt', '.kts', '.go', '.rs', '.cs', '.fs', '.vb', '.php',
  '.rb', '.pl', '.sh', '.bash', '.zsh', '.ps1', '.bat', '.cmd', '.sql', '.graphql',
  '.yaml', '.yml', '.toml', '.ini', '.cfg', '.conf', '.properties', '.xml', '.html',
  '.htm', '.css', '.scss', '.env', '.txt', '.md', '.tf', '.tfvars', '.hcl', '.mod',
  '.sum', '.gradle', '.csproj', '.fsproj', '.vbproj', '.sln', '.lock', '.ipynb',
]);

export interface SourceFile {
  relativePath: string;
  absolutePath: string;
  content: string;
}

export interface SourceInventory {
  files: SourceFile[];
  errors: string[];
  truncated: boolean;
}

export interface ScannerOutcome {
  findings: SecurityFinding[];
  reason?: string;
  error?: string;
  data?: unknown;
}

export type FindingInput = Omit<SecurityFinding, 'id' | 'fingerprint' | 'status'> & { status?: SecurityFinding['status'] };

export function finding(input: FindingInput): SecurityFinding {
  const safe = redactObject({
    ...input,
    title: redactText(input.title),
    description: redactText(input.description),
    remediation: input.remediation ? redactText(input.remediation) : undefined,
    evidence: input.evidence ? redactText(truncate(input.evidence, 1200)) : undefined,
    file: input.file ? redactText(input.file) : undefined,
    url: input.url ? redactText(input.url) : undefined,
  }) as FindingInput;
  return createSecurityFinding({
    ...safe,
    confidence: Math.max(0, Math.min(1, input.confidence)),
  });
}

export function scannerResult(
  id: string,
  required: boolean,
  startedAt: number,
  findings: SecurityFinding[],
  options: { error?: string; skipped?: string; reason?: string; toolVersion?: string } = {},
): SecurityScannerResult {
  const status = options.error ? 'error' : options.skipped ? 'skipped' : findings.length > 0 ? 'findings' : 'pass';
  const reason = options.error ?? options.skipped ?? options.reason;
  return {
    id,
    status,
    required,
    findingCount: findings.length,
    durationMs: Date.now() - startedAt,
    ...(reason ? { reason: redactText(truncate(reason, 1000)) } : {}),
    ...(options.toolVersion ? { toolVersion: options.toolVersion } : {}),
  };
}

export function isSourceFile(name: string): boolean {
  const base = path.basename(name);
  if (base === '.env' || base.startsWith('.env.') || base.startsWith('Dockerfile') || base === 'Containerfile') return true;
  if ((base.startsWith('requirements') && /\.(?:txt|in)$/.test(base))
    || ['package-lock.json', 'npm-shrinkwrap.json', 'yarn.lock', 'pnpm-lock.yaml', 'Cargo.lock', 'go.sum',
      'Pipfile.lock', 'poetry.lock', 'Gemfile.lock', 'composer.lock', 'LICENSE', 'LICENSE.md',
      'NOTICE', 'NOTICE.txt'].includes(base)) return true;
  return TEXT_EXTENSIONS.has(path.extname(name).toLowerCase());
}

export async function inventoryProject(root: string): Promise<SourceInventory> {
  const files: SourceFile[] = [];
  const errors: string[] = [];
  let totalBytes = 0;
  let truncated = false;

  const visit = async (directory: string): Promise<void> => {
    if (files.length >= MAX_FILES || totalBytes >= MAX_TOTAL_BYTES) {
      truncated = true;
      return;
    }
    let entries;
    try {
      entries = await readdir(directory, { withFileTypes: true });
    } catch (error) {
      errors.push(`${toPosix(path.relative(root, directory)) || '.'}: ${(error as Error).message}`);
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (files.length >= MAX_FILES || totalBytes >= MAX_TOTAL_BYTES) {
        truncated = true;
        return;
      }
      const absolute = path.join(directory, entry.name);
      if (entry.isSymbolicLink()) {
        errors.push(`${toPosix(path.relative(root, absolute))}: 符号链接未扫描`);
        continue;
      }
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) await visit(absolute);
        continue;
      }
      if (!entry.isFile() || !isSourceFile(entry.name)) continue;
      const relativePath = toPosix(path.relative(root, absolute));
      try {
        // 先 stat 再读：直接 readFile 会把超大文件整体读入内存后才看到 8MB 上限，可能 OOM。
        const infoStat = await stat(absolute);
        if (!infoStat.isFile()) continue;
        if (infoStat.size > MAX_FILE_BYTES) {
          truncated = true;
          continue;
        }
        if (totalBytes + infoStat.size > MAX_TOTAL_BYTES) {
          truncated = true;
          return;
        }
        const info = await readFile(absolute);
        if (info.byteLength > MAX_FILE_BYTES) {
          truncated = true;
          continue;
        }
        totalBytes += info.byteLength;
        files.push({ relativePath, absolutePath: absolute, content: info.toString('utf8') });
      } catch (error) {
        errors.push(`${relativePath}: ${(error as Error).message}`);
      }
    }
  };

  await visit(path.resolve(root));
  return { files, errors, truncated };
}

export function linesMatching(content: string, pattern: RegExp): Array<{ line: number; text: string }> {
  const matches: Array<{ line: number; text: string }> = [];
  const lines = content.split(/\r?\n/);
  for (let index = 0; index < lines.length; index += 1) {
    pattern.lastIndex = 0;
    if (pattern.test(lines[index]!)) matches.push({ line: index + 1, text: lines[index]! });
  }
  return matches;
}

export function severityFromText(value: string | undefined, fallback: SecuritySeverity = 'medium'): SecuritySeverity {
  switch (value?.toUpperCase()) {
    case 'CRITICAL': return 'critical';
    case 'ERROR':
    case 'HIGH': return 'high';
    case 'WARNING':
    case 'MEDIUM': return 'medium';
    case 'NOTE':
    case 'LOW': return 'low';
    case 'INFO':
    case 'INFORMATIONAL':
    case 'NONE': return 'info';
    default: return fallback;
  }
}
