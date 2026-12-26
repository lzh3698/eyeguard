// E-201 代码审查适配器：内置确定性静态分析（危险模式/污点 SQL 与 HTML 汇聚/复杂度/重复/死代码/API 兼容/依赖可达性），
// 标准化 finding 与证据；外部工具失败或不可用显式进入 tools 与 finding，绝不静默 pass。
import { spawnSync } from 'node:child_process';
import { builtinModules } from 'node:module';
import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';

export const CODE_REVIEW_BOUNDARY = '代码审查适配器基于文本/行级启发式与有限导出/依赖比对，不构建完整 AST/类型检查器、不做跨过程深度污点证明；外部工具只校验可执行性与退出状态（可选解析标准化 JSON findings），失败或不可用显式阻断；结论需结合测试与人工复核。';

export type CodeSeverity = 'critical' | 'high' | 'medium' | 'low';
export type CodeVerdictImpact = 'none' | 'needs_review' | 'blocked';

export interface CodeFinding {
  ruleId: string;
  category: 'dangerous' | 'injection' | 'secrets' | 'error-handling' | 'complexity' | 'duplication' | 'dead-code' | 'api-compat' | 'dependencies' | 'parse' | 'external';
  severity: CodeSeverity;
  material: boolean;
  verdictImpact: Exclude<CodeVerdictImpact, 'none'> | 'none';
  file: string;
  line?: number;
  message: string;
  evidence: string;
  source: 'builtin' | 'external';
}

export interface ExternalToolResult {
  name: string;
  command: string;
  status: 'ok' | 'failed' | 'unavailable';
  exitCode?: number | null;
  detail: string;
}

export interface CodeReviewReport {
  schema: 'eyeguard.code-review/1';
  target: string;
  scannedFiles: number;
  findings: CodeFinding[];
  summary: Record<string, number>;
  counts: Record<CodeSeverity, number>;
  tools: ExternalToolResult[];
  passed: boolean;
  verdictImpact: CodeVerdictImpact;
  notes: string[];
  boundary: string;
}

export interface CodeReviewOptions {
  baselineDir?: string;
  complexityThreshold?: number;
  duplicationMinLines?: number;
  externalTools?: Array<{ name: string; command: string }>;
}

const IGNORE_DIRS = new Set(['node_modules', '.git', '.eyeguard', '.tmp', 'dist', 'build', 'coverage']);
const CODE_EXT = ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs'];
const SECRET_KEY = /(?:password|passwd|secret|token|api[_-]?key|private[_-]?key|access[_-]?key)/i;
const SECRET_PLACEHOLDER = /^(?:\$\{?[A-Za-z_][A-Za-z0-9_]*\}?|\$[A-Za-z_][A-Za-z0-9_]*|<[^>]+>|\{\{[^}]+\}\}|process\.env\.[A-Za-z0-9_]+|.*\?.*:.*)$/;
const SQL_KEYWORD = /\b(?:SELECT|INSERT|UPDATE|DELETE|DROP|ALTER|CREATE)\b/i;

function impactFor(severity: CodeSeverity): Exclude<CodeVerdictImpact, 'none'> | 'none' {
  if (severity === 'critical' || severity === 'high') return 'blocked';
  if (severity === 'medium') return 'needs_review';
  return 'none';
}

function isSecretLiteral(value: string): boolean {
  const trimmed = value.trim().replace(/^['"`]|['"`]$/g, '');
  if (trimmed.length < 4) return false;
  if (SECRET_PLACEHOLDER.test(trimmed)) return false;
  if (/^(?:changeme|example|dummy|test)$/i.test(trimmed)) return false;
  return true;
}

function isCodeFile(rel: string): boolean {
  const lower = rel.toLowerCase();
  return CODE_EXT.some((ext) => lower.endsWith(ext)) && !lower.endsWith('.d.ts');
}

function stripStringsForCounting(line: string): string {
  return line.replace(/'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`/g, '""');
}

function scanSecretLine(rel: string, line: string, lineNo: number, push: (finding: Omit<CodeFinding, 'material' | 'verdictImpact' | 'source'>) => void): boolean {
  const match = /^\s*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(.+?);?\s*$/.exec(line)
    ?? /^\s*["']?([A-Za-z_$][\w$]*)["']?\s*[:=]\s*(.+?);?\s*$/.exec(line);
  if (!match) return false;
  const key = match[1]!;
  const value = match[2]!.trim();
  if (!SECRET_KEY.test(key) || !isSecretLiteral(value)) return false;
  push({
    ruleId: 'CODE-HARDCODED-SECRET',
    category: 'secrets',
    severity: 'critical',
    file: rel,
    line: lineNo,
    message: `疑似硬编码密钥：${key}（值已脱敏）`,
    evidence: `${key}=[REDACTED len=${value.length}]`,
  });
  return true;
}

function lineExports(text: string): string[] {
  const names = new Set<string>();
  for (const match of text.matchAll(/\bexport\s+(?:default\s+)?(?:async\s+)?(?:function|class|const|let|var|interface|type|enum)\s+([A-Za-z_$][\w$]*)/g)) {
    if (match[1]) names.add(match[1]);
  }
  for (const match of text.matchAll(/\bexport\s*\{([^}]+)\}(?:\s*from\s*['"][^'"]+['"])?/g)) {
    for (const part of (match[1] ?? '').split(',')) {
      const name = part.trim().split(/\s+as\s+/).pop()?.trim();
      if (name && /^[A-Za-z_$][\w$]*$/.test(name)) names.add(name);
    }
  }
  for (const match of text.matchAll(/\bexport\s+default\s+(?:async\s+)?(?:function|class)\s+([A-Za-z_$][\w$]*)/g)) {
    if (match[1]) names.add(match[1]);
  }
  return [...names].sort();
}

function importedPackages(lines: string[]): Set<string> {
  const builtins = new Set([...builtinModules, ...builtinModules.map((name) => `node:${name}`)]);
  const packages = new Set<string>();
  const addSpec = (spec: string): void => {
    if (!spec || spec.startsWith('.') || spec.startsWith('/') || builtins.has(spec) || spec.startsWith('node:')) return;
    const segments = spec.split('/');
    const pkg = spec.startsWith('@') ? segments.slice(0, 2).join('/') : segments[0]!;
    if (pkg) packages.add(pkg);
  };
  const text = lines.join('\n');
  for (const match of text.matchAll(/\b(?:import|export)\s+(?:[^'";]*?\sfrom\s+)?['"]([^'"]+)['"]/g)) addSpec(match[1]!);
  for (const match of text.matchAll(/\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/g)) addSpec(match[1]!);
  for (const match of text.matchAll(/\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g)) addSpec(match[1]!);
  return packages;
}

function computeFunctionComplexity(
  rel: string,
  lines: string[],
  threshold: number,
  push: (finding: Omit<CodeFinding, 'material' | 'verdictImpact' | 'source'>) => void,
): void {
  let current: { name: string; line: number; startDepth: number; complexity: number } | undefined;
  let depth = 0;
  for (let index = 0; index < lines.length; index += 1) {
    const raw = lines[index]!;
    const line = stripStringsForCounting(raw);
    if (!current) {
      const fn = /^\s*(?:export\s+)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)\s*\(/.exec(raw)
        ?? /^\s*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>\s*\{/.exec(raw);
      if (fn) {
        current = { name: fn[1]!, line: index + 1, startDepth: depth, complexity: 1 };
      }
    }
    depth += (line.match(/\{/g)?.length ?? 0) - (line.match(/\}/g)?.length ?? 0);
    if (current) {
      const stripped = line.replace(/^\s*(?:export\s+)?(?:async\s+)?function\s+[^{]*\{/, '');
      const decisions = stripped.match(/\b(?:if|for|while|case|catch)\b|&&|\|\||\?\?|\?(?!\?)/g)?.length ?? 0;
      current.complexity += decisions;
      if (depth <= current.startDepth) {
        if (current.complexity > threshold) {
          push({
            ruleId: 'CODE-COMPLEXITY',
            category: 'complexity',
            severity: 'medium',
            file: rel,
            line: current.line,
            message: `函数 ${current.name} 圈复杂度估算 ${current.complexity} 超过阈值 ${threshold}`,
            evidence: `function=${current.name} complexity=${current.complexity} threshold=${threshold}`,
          });
        }
        current = undefined;
      }
    }
  }
}

function scanCodeFile(
  rel: string,
  text: string,
  options: { complexityThreshold: number; duplicationMinLines: number },
  push: (finding: Omit<CodeFinding, 'material' | 'verdictImpact' | 'source'>) => void,
): void {
  const lines = text.split(/\r?\n/);
  const importLines = new Set<number>();
  for (let index = 0; index < lines.length; index += 1) {
    const raw = lines[index]!;
    const lineNo = index + 1;
    const trimmed = raw.trim();
    if (/^import\s/.test(trimmed)) importLines.add(lineNo);
    if (!/^\s*(?:\/\/|\*|\/\*)/.test(raw)) {
      if (scanSecretLine(rel, raw, lineNo, push)) continue;
      if (/\beval\s*\(|\bnew\s+Function\s*\(|\bdocument\.write\s*\(/.test(raw)) {
        push({
          ruleId: 'CODE-DANGEROUS-EVAL',
          category: 'dangerous',
          severity: 'critical',
          file: rel,
          line: lineNo,
          message: '使用动态代码执行/文档写入危险模式（eval/new Function/document.write）',
          evidence: trimmed.slice(0, 160),
        });
        continue;
      }
      if (/\b(?:exec|execSync|spawnSync)\s*\(/.test(raw) && (/\$\{/.test(raw) || /\+\s*[A-Za-z_$]/.test(raw))) {
        push({
          ruleId: 'CODE-DANGEROUS-EXEC',
          category: 'dangerous',
          severity: 'critical',
          file: rel,
          line: lineNo,
          message: '动态拼接命令传入子进程执行，存在命令注入风险',
          evidence: trimmed.slice(0, 160),
        });
        continue;
      }
      if (/\b(?:query|execute|raw|execSQL)\s*\(/.test(raw) && SQL_KEYWORD.test(raw) && (/\$\{/.test(raw) || /\+\s*[A-Za-z_$]/.test(raw))) {
        push({
          ruleId: 'CODE-SQL-INJECTION',
          category: 'injection',
          severity: 'critical',
          file: rel,
          line: lineNo,
          message: 'SQL 语句通过模板插值/字符串拼接构造并执行，存在注入风险',
          evidence: trimmed.slice(0, 160),
        });
        continue;
      }
      if (/\.innerHTML\s*=\s*(?:`[^`]*\$\{|[^;]*\+\s*[A-Za-z_$])/.test(raw)) {
        push({
          ruleId: 'CODE-XSS-SINK',
          category: 'injection',
          severity: 'high',
          file: rel,
          line: lineNo,
          message: 'innerHTML 写入动态拼接/插值内容，存在 XSS 风险',
          evidence: trimmed.slice(0, 160),
        });
        continue;
      }
      if (/\bcatch\s*(?:\([^)]*\))?\s*\{\s*\}/.test(raw)) {
        push({
          ruleId: 'CODE-EMPTY-CATCH',
          category: 'error-handling',
          severity: 'medium',
          file: rel,
          line: lineNo,
          message: '空 catch 块吞掉异常，错误对调用方不可见',
          evidence: trimmed.slice(0, 160),
        });
        continue;
      }
    }
  }
  computeFunctionComplexity(rel, lines, options.complexityThreshold, push);

  // 死代码：终结语句后的不可达语句 + 未使用导入符号
  for (let index = 0; index < lines.length; index += 1) {
    const raw = lines[index]!;
    if (/^\s*(?:return|throw|break|continue)\b/.test(raw) && !/\breturn\s*(?:undefined|null|;)?\s*$/.test(raw)) {
      let next = index + 1;
      while (next < lines.length && /^\s*(?:\/\/|$)/.test(lines[next]!)) next += 1;
      const following = lines[next];
      if (following !== undefined && /^\s*[A-Za-z_$][\w$.]*\s*[=(.[]/.test(following) && !/^\s*(?:case|default|else)\b/.test(following)) {
        push({
          ruleId: 'CODE-DEAD-CODE',
          category: 'dead-code',
          severity: 'medium',
          file: rel,
          line: next + 1,
          message: '终结语句（return/throw/break/continue）后的不可达代码',
          evidence: following.trim().slice(0, 160),
        });
      }
    }
    if (importLines.has(index + 1)) {
      const spec = /^import\s+(.+?)\s+from\s+['"][^'"]+['"]/.exec(raw.trim());
      if (spec) {
        const body = spec[1]!.replace(/[{}]/g, ' ');
        const symbols = body.split(',').map((part) => part.trim().replace(/^type\s+/, '')).filter(Boolean).map((part) => {
          const pieces = part.split(/\s+as\s+/);
          return (pieces[1] ?? pieces[0] ?? '').trim();
        }).filter((name) => /^[A-Za-z_$][\w$]*$/.test(name) && name !== 'type');
        for (const symbol of symbols) {
          const rest = lines.filter((_, idx) => !importLines.has(idx + 1)).join('\n');
          const count = rest.match(new RegExp(`\\b${symbol.replace(/[$]/g, '\\$')}\\b`, 'g'))?.length ?? 0;
          if (count === 0) {
            push({
              ruleId: 'CODE-DEAD-CODE',
              category: 'dead-code',
              severity: 'medium',
              file: rel,
              line: index + 1,
              message: `未使用的导入符号：${symbol}`,
              evidence: `unused import ${symbol}`,
            });
          }
        }
      }
    }
  }

  // 重复代码块：连续规范化行窗口
  const minLines = options.duplicationMinLines;
  const normalized = lines.map((raw, idx) => ({
    idx: idx + 1,
    text: raw.trim().replace(/\s+/g, ' '),
  }));
  const windows = new Map<string, Array<{ line: number; end: number }>>();
  for (let index = 0; index + minLines <= normalized.length; index += 1) {
    const slice = normalized.slice(index, index + minLines);
    if (slice.some((item) => item.text.length < 8 || /^(?:\/\/|\*|\/\*|\}|\)|\{|\];?|\);?)$/.test(item.text))) continue;
    const key = slice.map((item) => item.text).join('\n');
    const list = windows.get(key) ?? [];
    list.push({ line: slice[0]!.idx, end: slice[minLines - 1]!.idx });
    windows.set(key, list);
  }
  const reportedBlocks: Array<{ start: number; end: number }> = [];
  for (const [key, list] of [...windows.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const first = list[0]!;
    const second = list.find((item) => item.line > first.end);
    if (!second) continue;
    if (reportedBlocks.some((block) => first.line >= block.start && first.end <= block.end)) continue;
    reportedBlocks.push({ start: first.line, end: first.end });
    push({
      ruleId: 'CODE-DUPLICATION',
      category: 'duplication',
      severity: 'medium',
      file: rel,
      line: second.line,
      message: `连续 ${minLines} 行与 ${first.line}-${first.end} 行重复`,
      evidence: key.split('\n')[0]!.slice(0, 120),
    });
  }
}

function readExternalFindings(toolName: string, stdout: string, targetDir: string): CodeFinding[] {
  let parsed: unknown;
  try { parsed = JSON.parse(stdout); } catch { return []; }
  const list = Array.isArray(parsed)
    ? parsed
    : (parsed && typeof parsed === 'object' && Array.isArray((parsed as { findings?: unknown[] }).findings) ? (parsed as { findings: unknown[] }).findings : []);
  const findings: CodeFinding[] = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const raw = item as Record<string, unknown>;
    const message = typeof raw.message === 'string' ? raw.message : '外部工具 finding';
    const file = typeof raw.file === 'string' ? path.relative(targetDir, path.resolve(targetDir, raw.file)).replace(/\\/g, '/') : '.';
    const severityRaw = typeof raw.severity === 'string' ? raw.severity.toLowerCase() : 'medium';
    const severity: CodeSeverity = severityRaw === 'critical' || severityRaw === 'high' || severityRaw === 'low' ? severityRaw : 'medium';
    const impact = impactFor(severity);
    findings.push({
      ruleId: `EXT:${toolName}:${typeof raw.ruleId === 'string' ? raw.ruleId : 'finding'}`,
      category: 'external',
      severity,
      material: impact !== 'none',
      verdictImpact: impact,
      file,
      ...(typeof raw.line === 'number' ? { line: raw.line } : {}),
      message,
      evidence: 'external tool normalized finding',
      source: 'external',
    });
  }
  return findings;
}

async function listFiles(dir: string, prefix = ''): Promise<string[]> {
  const entries = await readdir(path.join(dir, prefix), { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      if (!IGNORE_DIRS.has(entry.name)) files.push(...await listFiles(dir, rel));
    } else if (entry.isFile()) files.push(rel);
  }
  return files.sort();
}

function buildReport(target: string, scannedFiles: number, findings: CodeFinding[], tools: ExternalToolResult[], notes: string[]): CodeReviewReport {
  const rank: Record<CodeVerdictImpact, number> = { none: 0, needs_review: 1, blocked: 2 };
  let verdictImpact: CodeVerdictImpact = 'none';
  for (const finding of findings) if (rank[finding.verdictImpact] > rank[verdictImpact]) verdictImpact = finding.verdictImpact;
  const summary: Record<string, number> = {};
  const counts: Record<CodeSeverity, number> = { critical: 0, high: 0, medium: 0, low: 0 };
  for (const finding of findings) {
    summary[finding.ruleId] = (summary[finding.ruleId] ?? 0) + 1;
    counts[finding.severity] += 1;
  }
  return {
    schema: 'eyeguard.code-review/1',
    target,
    scannedFiles,
    findings: findings.sort((a, b) => a.file.localeCompare(b.file) || (a.line ?? 0) - (b.line ?? 0) || a.ruleId.localeCompare(b.ruleId)),
    summary,
    counts,
    tools,
    passed: verdictImpact === 'none',
    verdictImpact,
    notes,
    boundary: CODE_REVIEW_BOUNDARY,
  };
}

/** 扫描目标目录并返回标准化代码审查报告；外部工具失败/不可用显式阻断。 */
export async function reviewCodeTarget(targetDir: string, options: CodeReviewOptions = {}): Promise<CodeReviewReport> {
  const info = await stat(targetDir);
  if (!info.isDirectory()) throw new Error(`目标不是目录：${targetDir}`);
  const complexityThreshold = options.complexityThreshold ?? 10;
  const duplicationMinLines = options.duplicationMinLines ?? 5;
  const files = await listFiles(targetDir);
  const codeFiles = files.filter(isCodeFile);
  const findings: CodeFinding[] = [];
  const push = (finding: Omit<CodeFinding, 'material' | 'verdictImpact' | 'source'>): void => {
    const verdictImpact = impactFor(finding.severity);
    findings.push({ ...finding, material: verdictImpact !== 'none', verdictImpact, source: 'builtin' });
  };
  const allText = new Map<string, string>();
  for (const rel of codeFiles) {
    let text: string;
    try {
      text = await readFile(path.join(targetDir, rel), 'utf8');
    } catch (error) {
      push({
        ruleId: 'CODE-PARSE-ERROR',
        category: 'parse',
        severity: 'high',
        file: rel,
        message: `源码读取失败：${(error as Error).message}`,
        evidence: 'read error',
      });
      continue;
    }
    allText.set(rel, text);
    scanCodeFile(rel, text, { complexityThreshold, duplicationMinLines }, push);
  }

  // API 兼容：相对 baseline 目录比对各文件导出符号，删除导出即阻断
  if (options.baselineDir) {
    for (const [rel, currentText] of allText) {
      let baselineText: string;
      try {
        baselineText = await readFile(path.join(options.baselineDir, rel), 'utf8');
      } catch {
        continue;
      }
      const currentExports = new Set(lineExports(currentText));
      for (const name of lineExports(baselineText)) {
        if (!currentExports.has(name)) {
          push({
            ruleId: 'CODE-API-REMOVED',
            category: 'api-compat',
            severity: 'high',
            file: rel,
            line: 1,
            message: `相对基线移除了导出符号：${name}`,
            evidence: `removed export ${name}`,
          });
        }
      }
    }
  }

  // 依赖可达性：未声明导入阻断，声明但源码不可达的兴趣告警
  const packagePath = path.join(targetDir, 'package.json');
  const allImported = new Set<string>();
  for (const text of allText.values()) {
    for (const pkg of importedPackages(text.split(/\r?\n/))) allImported.add(pkg);
  }
  try {
    const packageText = await readFile(packagePath, 'utf8');
    let pkg: Record<string, unknown>;
    try {
      pkg = JSON.parse(packageText) as Record<string, unknown>;
    } catch (error) {
      push({
        ruleId: 'CODE-PARSE-ERROR',
        category: 'parse',
        severity: 'high',
        file: 'package.json',
        message: `package.json 解析失败：${(error as Error).message}`,
        evidence: 'parse error',
      });
      pkg = {};
    }
    const section = (name: string): Record<string, string> => (
      pkg[name] && typeof pkg[name] === 'object' ? pkg[name] as Record<string, string> : {}
    );
    const declared = new Set([
      ...Object.keys(section('dependencies')),
      ...Object.keys(section('devDependencies')),
      ...Object.keys(section('peerDependencies')),
      ...Object.keys(section('optionalDependencies')),
    ]);
    for (const pkgName of [...allImported].sort()) {
      if (declared.size > 0 && !declared.has(pkgName)) {
        push({
          ruleId: 'CODE-DEP-MISSING',
          category: 'dependencies',
          severity: 'high',
          file: 'package.json',
          message: `源码导入了未在 package.json 声明的依赖：${pkgName}`,
          evidence: `undeclared import ${pkgName}`,
        });
      }
    }
    for (const pkgName of Object.keys(section('dependencies')).sort()) {
      if (!allImported.has(pkgName)) {
        push({
          ruleId: 'CODE-DEP-UNUSED',
          category: 'dependencies',
          severity: 'low',
          file: 'package.json',
          message: `运行时依赖在源码中不可达（未发现 import/require）：${pkgName}`,
          evidence: `unreachable dependency ${pkgName}`,
        });
      }
    }
  } catch {
    if (allImported.size > 0) {
      push({
        ruleId: 'CODE-DEP-MISSING',
        category: 'dependencies',
        severity: 'high',
        file: 'package.json',
        message: '源码导入了外部依赖但缺少 package.json，依赖声明不可验证',
        evidence: `imports=${[...allImported].sort().join(',')}`,
      });
    }
  }

  // 外部工具：失败/不可用显式可见并阻断
  const tools: ExternalToolResult[] = [];
  for (const tool of options.externalTools ?? []) {
    const executable = tool.command.trim().replace(/^["']/, '').split(/\s+/)[0] ?? '';
    let missingExecutable = false;
    if (!executable) {
      missingExecutable = true;
    } else {
      const probe = process.platform === 'win32'
        ? spawnSync('where', [executable], { encoding: 'utf8', windowsHide: true, timeout: 10000 })
        : spawnSync('sh', ['-c', `command -v ${executable.replace(/[^A-Za-z0-9_./-]/g, '')}`], { encoding: 'utf8', windowsHide: true, timeout: 10000 });
      missingExecutable = probe.status !== 0 || Boolean(probe.error);
    }
    if (missingExecutable) {
      const detail = `未找到可执行文件：${executable || '(空命令)'}`;
      tools.push({ name: tool.name, command: tool.command, status: 'unavailable', detail });
      findings.push({
        ruleId: 'CODE-TOOL-FAILED',
        category: 'external',
        severity: 'high',
        material: true,
        verdictImpact: 'blocked',
        file: '.',
        message: `外部审查工具不可用：${tool.name}`,
        evidence: detail,
        source: 'external',
      });
      continue;
    }
    const proc = spawnSync(tool.command, {
      cwd: targetDir,
      shell: true,
      encoding: 'utf8',
      timeout: 30000,
      windowsHide: true,
    });
    const output = `${proc.stdout ?? ''}\n${proc.stderr ?? ''}\n${proc.error ? proc.error.message : ''}`.trim();
    if (proc.error || proc.status !== 0) {
      const status = 'failed' as const;
      const detail = (proc.error?.message ?? (output.split(/\r?\n/).filter(Boolean).slice(-3).join(' | ') || `exit=${String(proc.status)}`)).slice(0, 300);
      tools.push({ name: tool.name, command: tool.command, status, ...(proc.status !== null ? { exitCode: proc.status } : {}), detail });
      const verdictImpact = 'blocked' as const;
      findings.push({
        ruleId: 'CODE-TOOL-FAILED',
        category: 'external',
        severity: 'high',
        material: true,
        verdictImpact,
        file: '.',
        message: `外部审查工具执行失败：${tool.name}（exit=${String(proc.status)}）`,
        evidence: detail,
        source: 'external',
      });
      continue;
    }
    const detail = output ? output.slice(0, 200) : 'exit=0';
    tools.push({ name: tool.name, command: tool.command, status: 'ok', exitCode: 0, detail });
    const normalized = readExternalFindings(tool.name, proc.stdout ?? '', targetDir);
    for (const finding of normalized) findings.push(finding);
  }

  // 去重
  const unique = new Map<string, CodeFinding>();
  for (const finding of findings) {
    const key = `${finding.ruleId}|${finding.file}|${finding.line ?? 0}|${finding.message}|${finding.evidence}`;
    if (!unique.has(key)) unique.set(key, finding);
  }
  const deduped = [...unique.values()];
  const notes = [
    `扫描 ${codeFiles.length} 个代码文件，发现 ${deduped.length} 项问题（critical ${deduped.filter((f) => f.severity === 'critical').length} / high ${deduped.filter((f) => f.severity === 'high').length} / medium ${deduped.filter((f) => f.severity === 'medium').length} / low ${deduped.filter((f) => f.severity === 'low').length}）`,
    ...(tools.length > 0 ? [`外部工具 ${tools.length} 个：${tools.map((tool) => `${tool.name}=${tool.status}`).join('、')}`] : []),
    ...(codeFiles.length === 0 ? ['目标目录内未发现 JS/TS 代码文件，按 needs_review 失败闭合'] : []),
    'critical/high 升级为 blocked，medium 升级为 needs_review，low 仅告警；密钥只输出脱敏占位',
  ];
  if (codeFiles.length === 0) {
    const verdictImpact = 'needs_review' as const;
    deduped.push({
      ruleId: 'CODE-NO-FILES',
      category: 'parse',
      severity: 'medium',
      material: true,
      verdictImpact,
      file: '.',
      message: '目标目录内未发现 JS/TS 代码文件',
      evidence: 'scannedFiles=0',
      source: 'builtin',
    });
  }
  return buildReport(targetDir, codeFiles.length, deduped, tools, notes);
}
