// E-204 安全审查深度：VEX 声明应用、漏洞可达性分析与密钥历史/轮换检查。
// 只输出确定性候选与显式边界，不把未观测、未扫描或无效 VEX 声明当作安全结论。
import { createHash } from 'node:crypto';
import type { SecurityFinding, SecuritySeverity } from '../types.js';
import type { SourceFile } from './common.js';
import { finding } from './common.js';
import { redactText } from './redact.js';
import { truncate } from '../util.js';

export const SECURITY_DEPTH_SCHEMA = 'eyguard.security-depth/1';
export const SECURITY_DEPTH_BOUNDARY = '安全审查深度只基于提供的 VEX 文档、源码文本与历史快照做确定性分析：VEX 仅按漏洞 ID/产品匹配且无效声明显式忽略；可达性仅做静态 import/require 文本扫描（动态加载、别名、间接依赖未覆盖时不证明不可达）；密钥历史仅扫描提供的快照文本并比较当前哈希是否仍存在，不读取真实 git 对象之外的环境或凭据，不证明所有历史/轮换已完成；密钥值仅输出脱敏占位与哈希前缀。';

export interface VexStatement {
  vulnerabilityId: string;
  status: 'not_affected' | 'affected' | 'fixed' | 'under_investigation';
  justification?: string;
  detail?: string;
  timestamp?: string;
  products: string[];
  source: 'cyclonedx' | 'openvex';
}

export interface VexParseResult {
  statements: VexStatement[];
  ignored: Array<{ index: number; reason: string }>;
}

export interface VexApplication {
  vulnerabilityId: string;
  package?: string;
  status: VexStatement['status'];
  justification?: string;
  findingRuleId: string;
}

export interface ApplyVexResult {
  active: SecurityFinding[];
  suppressed: Array<{ finding: SecurityFinding; statement: VexStatement; justification: string }>;
  applied: VexApplication[];
  ignored: Array<{ index: number; reason: string }>;
  boundary: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function normalizeId(value: string): string {
  return value.trim().toUpperCase();
}

function productNames(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value) {
    if (typeof item === 'string' && item.trim()) out.push(item.trim());
    else if (isRecord(item) && typeof item['@id'] === 'string' && item['@id'].trim()) out.push(item['@id'].trim());
  }
  return [...new Set(out)];
}

function cyclonedxStatus(state: string): VexStatement['status'] | undefined {
  switch (state.trim().toLowerCase()) {
    case 'not_affected': return 'not_affected';
    case 'false_positive': return 'not_affected';
    case 'resolved':
    case 'resolved_with_pedigree': return 'fixed';
    case 'exploitable': return 'affected';
    case 'in_triage': return 'under_investigation';
    default: return undefined;
  }
}

/** 解析 CycloneDX VEX（vulnerabilities）或 OpenVEX（statements）子集；非法条目进入 ignored 而非静默丢弃。 */
export function parseVexDocument(input: unknown): VexParseResult {
  if (!isRecord(input)) throw new Error('VEX 文档必须是 JSON 对象');
  const statements: VexStatement[] = [];
  const ignored: Array<{ index: number; reason: string }> = [];
  if (Array.isArray(input.vulnerabilities)) {
    input.vulnerabilities.forEach((item, index) => {
      if (!isRecord(item) || !nonEmptyString(item.id)) {
        ignored.push({ index, reason: '缺少漏洞 ID' });
        return;
      }
      const analysis = isRecord(item.analysis) ? item.analysis : {};
      const state = typeof analysis.state === 'string' ? analysis.state : '';
      const status = cyclonedxStatus(state);
      if (!status) {
        ignored.push({ index, reason: `不支持的 CycloneDX analysis.state：${state || '缺失'}` });
        return;
      }
      const affects = Array.isArray(item.affects)
        ? item.affects.filter((entry): entry is Record<string, unknown> => isRecord(entry) && nonEmptyString(entry.ref)).map((entry) => String(entry.ref).trim())
        : [];
      const justification = typeof analysis.justification === 'string' && analysis.justification.trim()
        ? analysis.justification.trim()
        : typeof analysis.detail === 'string' && analysis.detail.trim() ? analysis.detail.trim() : undefined;
      const detail = typeof analysis.detail === 'string' && analysis.detail.trim() ? analysis.detail.trim() : undefined;
      const timestamp = typeof analysis.lastUpdated === 'string' ? analysis.lastUpdated
        : typeof item.updated === 'string' ? item.updated : undefined;
      statements.push({
        vulnerabilityId: item.id.trim(),
        status,
        ...(justification ? { justification } : {}),
        ...(detail ? { detail } : {}),
        ...(timestamp ? { timestamp } : {}),
        products: affects,
        source: 'cyclonedx',
      });
    });
    return { statements, ignored };
  }
  if (Array.isArray(input.statements)) {
    input.statements.forEach((item, index) => {
      if (!isRecord(item) || !isRecord(item.vulnerability) || !nonEmptyString(item.vulnerability.name)) {
        ignored.push({ index, reason: '缺少 vulnerability.name' });
        return;
      }
      const status = typeof item.status === 'string' ? item.status.trim().toLowerCase() : '';
      if (!['not_affected', 'affected', 'fixed', 'under_investigation'].includes(status)) {
        ignored.push({ index, reason: `不支持的 OpenVEX status：${status || '缺失'}` });
        return;
      }
      const justification = typeof item.justification === 'string' && item.justification.trim() ? item.justification.trim() : undefined;
      const detail = typeof item.impact_statement === 'string' && item.impact_statement.trim()
        ? item.impact_statement.trim()
        : typeof item.status_notes === 'string' && item.status_notes.trim() ? item.status_notes.trim() : undefined;
      const timestamp = typeof item.timestamp === 'string' ? item.timestamp : undefined;
      statements.push({
        vulnerabilityId: String(item.vulnerability.name).trim(),
        status: status as VexStatement['status'],
        ...(justification ? { justification } : {}),
        ...(detail ? { detail } : {}),
        ...(timestamp ? { timestamp } : {}),
        products: productNames(item.products),
        source: 'openvex',
      });
    });
    return { statements, ignored };
  }
  throw new Error('VEX 文档缺少 vulnerabilities 或 statements 数组');
}

function productMatches(products: string[], packageName: string | undefined): boolean {
  if (products.length === 0 || products.includes('*')) return true;
  if (!packageName) return false;
  const name = packageName.toLowerCase();
  return products.some((product) => {
    const normalized = product.toLowerCase();
    if (normalized === name) return true;
    if (normalized.includes(`/${name}@`)) return true;
    if (normalized.endsWith(`/${name}`)) return true;
    return normalized.split(/[\/@#?]/).includes(name);
  });
}

/** 将 VEX 声明应用到依赖漏洞 finding：仅匹配 CVE 与产品；not_affected/fixed 才抑制，其余保留并记录应用。 */
export function applyVexToFindings(findings: SecurityFinding[], statements: VexStatement[]): ApplyVexResult {
  const active: SecurityFinding[] = [];
  const suppressed: ApplyVexResult['suppressed'] = [];
  const applied: VexApplication[] = [];
  for (const item of findings) {
    const cves = new Set((item.cve ?? []).map(normalizeId));
    const cveIds = (item.cve ?? []).filter((cve) => cves.has(normalizeId(cve)));
    if (cveIds.length === 0) {
      active.push(item);
      continue;
    }
    let matched: VexStatement | undefined;
    for (const statement of statements) {
      if (!cves.has(normalizeId(statement.vulnerabilityId))) continue;
      if (!productMatches(statement.products, item.package)) continue;
      matched = statement;
      break;
    }
    if (!matched) {
      active.push(item);
      continue;
    }
    const justification = matched.justification ?? matched.detail ?? `${matched.source}:${matched.status}`;
    applied.push({
      vulnerabilityId: matched.vulnerabilityId,
      ...(item.package ? { package: item.package } : {}),
      status: matched.status,
      justification,
      findingRuleId: item.ruleId,
    });
    if (matched.status === 'not_affected' || matched.status === 'fixed') {
      suppressed.push({ finding: item, statement: matched, justification });
      continue;
    }
    active.push({
      ...item,
      evidence: redactText(truncate(`${item.evidence ? `${item.evidence}；` : ''}[VEX ${matched.status}] ${justification}`, 1200)),
    });
  }
  return {
    active,
    suppressed,
    applied,
    ignored: [],
    boundary: 'VEX 仅抑制与声明漏洞 ID/产品精确匹配且状态为 not_affected/fixed 的 finding；affected/under_investigation 保留并注明，所有抑制与应用明细均在结果中可见。',
  };
}

export interface DependencyReachability {
  package: string;
  cves: string[];
  reachability: 'reachable' | 'not_imported' | 'unknown';
  evidence: string[];
  boundary: string;
}

const JS_IMPORT = /\b(?:import\s+(?:type\s+)?(?:[\s\S]*?\s+from\s+)?|export\s+[\s\S]*?\s+from\s+|require\s*\(\s*|import\s*\(\s*)['"]([^'"]+)['"]/g;
const PY_IMPORT = /^[ \t]*(?:from[ \t]+([A-Za-z_][\w.]*)|import[ \t]+([A-Za-z_][\w., \t]*))/gm;

function lineOfIndex(content: string, index: number): number {
  return content.slice(0, index).split(/\r?\n/).length;
}

function importMatches(specifier: string, packageName: string): boolean {
  const clean = specifier.trim();
  if (!clean) return false;
  if (clean === packageName) return true;
  if (clean.startsWith(`${packageName}/`)) return true;
  if (packageName.includes('/')) return clean.startsWith(`${packageName}/`);
  return false;
}

function pythonModules(packageName: string): string[] {
  const base = packageName.replace(/[-.]/g, '_').toLowerCase();
  return [...new Set([packageName.toLowerCase(), base])];
}

/** 静态判断依赖漏洞包是否被源码 import/require；未发现引用时显式标注不证明不可达。 */
export function analyzeVulnerabilityReachability(
  findings: SecurityFinding[],
  files: SourceFile[],
  options: { truncated?: boolean } = {},
): DependencyReachability[] {
  const packages = new Map<string, Set<string>>();
  for (const item of findings) {
    if (!item.package || !item.package.trim()) continue;
    const key = item.package.trim();
    const set = packages.get(key) ?? new Set<string>();
    for (const cve of item.cve ?? []) set.add(cve);
    packages.set(key, set);
  }
  const sorted = [...packages.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  return sorted.map(([packageName, cves]) => {
    if (options.truncated) {
      return {
        package: packageName,
        cves: [...cves].sort(),
        reachability: 'unknown' as const,
        evidence: ['源码清单达到预算上限被截断，未扫描完整'],
        boundary: '源码未完整采集，不能判定可达性。',
      };
    }
    if (files.length === 0) {
      return {
        package: packageName,
        cves: [...cves].sort(),
        reachability: 'unknown' as const,
        evidence: ['没有可扫描的源码文件'],
        boundary: '没有源码文本，不能判定可达性。',
      };
    }
    const evidence: string[] = [];
    const modules = packageName.startsWith('@') || packageName.includes('/') ? [packageName] : pythonModules(packageName);
    for (const file of files) {
      const lines = file.content.split(/\r?\n/);
      JS_IMPORT.lastIndex = 0;
      for (const match of file.content.matchAll(JS_IMPORT)) {
        const specifier = match[1] ?? '';
        if (!importMatches(specifier, packageName)) continue;
        const line = lineOfIndex(file.content, match.index ?? 0);
        evidence.push(`${file.relativePath}:${line}: ${truncate(redactText((lines[line - 1] ?? '').trim()), 140)}`);
      }
      if (file.relativePath.endsWith('.py')) {
        PY_IMPORT.lastIndex = 0;
        for (const match of file.content.matchAll(PY_IMPORT)) {
          const raw = match[1] ?? match[2] ?? '';
          const names = raw.split(',').map((item) => item.trim().split(/\s+/)[0]!.toLowerCase()).filter(Boolean);
          if (!names.some((name) => modules.some((mod) => name === mod || name.startsWith(`${mod}.`)))) continue;
          const line = lineOfIndex(file.content, match.index ?? 0);
          evidence.push(`${file.relativePath}:${line}: ${truncate(redactText((lines[line - 1] ?? '').trim()), 140)}`);
        }
      }
    }
    if (evidence.length > 0) {
      return {
        package: packageName,
        cves: [...cves].sort(),
        reachability: 'reachable' as const,
        evidence: [...new Set(evidence)].slice(0, 20),
        boundary: '静态 import/require 命中只说明源码引用该包，不证明运行时必然执行漏洞路径。',
      };
    }
    return {
      package: packageName,
      cves: [...cves].sort(),
      reachability: 'not_imported' as const,
      evidence: ['静态 import/require 扫描未发现引用'],
      boundary: '未发现静态引用不证明不可达：动态加载、配置别名、框架自动注入与构建产物仍可能加载该包。',
    };
  });
}

export interface SecretHistoryRevision {
  revision: string;
  at: string;
  files: Record<string, string>;
}

export interface SecretHistoryInput {
  revisions: SecretHistoryRevision[];
  currentFiles?: Record<string, string>;
  maxRotationDays?: number;
  now?: string;
}

export interface SecretHistoryOccurrence {
  file: string;
  kind: string;
  secretHash: string;
  firstSeenRevision: string;
  firstSeenAt: string;
  lastSeenRevision: string;
  lastSeenAt: string;
  occurrences: number;
}

export interface SecretHistoryReport {
  schema: typeof SECURITY_DEPTH_SCHEMA;
  findings: SecurityFinding[];
  occurrences: SecretHistoryOccurrence[];
  activeUnrotated: number;
  rotated: number;
  ignored: Array<{ revision: string; reason: string }>;
  boundary: string;
}

interface SecretPattern {
  kind: string;
  pattern: RegExp;
  capture?: number;
}

const SECRET_PATTERNS: SecretPattern[] = [
  { kind: 'private-key', pattern: /-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----/ },
  { kind: 'aws-access-key', pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/ },
  { kind: 'github-token', pattern: /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/ },
  { kind: 'api-token', pattern: /\b(?:sk-(?:ant-)?[A-Za-z0-9_-]{16,}|glpat-[A-Za-z0-9_-]{16,}|xox[baprs]-[A-Za-z0-9-]{16,})\b/ },
  { kind: 'connection-string', pattern: /\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis|amqp):\/\/[^\s/@:"']+:([^@\r\n"']+)@/i, capture: 1 },
  { kind: 'generic-secret', pattern: /\b(?:password|passwd|pwd|secret|token|api[_-]?key|access[_-]?key|client[_-]?secret|auth[_-]?key)\b\s*["']?\s*[:=]\s*["']([^"'\r\n]{8,})["']/i, capture: 1 },
];

const SECRET_PLACEHOLDER = /^(?:x+|\*+|\.+|<.*>|\$\{.*\}|process\.env|import\.meta\.env|os\.environ|your[_-].*|example.*|sample.*|dummy.*|test[_-]?secret.*|changeme.*|replace[_-]?me.*|redacted.*|todo|null|undefined|true|false)$/i;

function shortHash(value: string): string {
  return createHash('sha256').update(value).digest('hex').slice(0, 16);
}

function scanRevisionFiles(files: Record<string, string>): Array<{ file: string; line: number; kind: string; hash: string; redactedLine: string }> {
  const hits: Array<{ file: string; line: number; kind: string; hash: string; redactedLine: string }> = [];
  for (const file of Object.keys(files).sort()) {
    const content = files[file] ?? '';
    if (typeof content !== 'string' || content.length === 0) continue;
    const lines = content.split(/\r?\n/);
    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index]!;
      for (const rule of SECRET_PATTERNS) {
        rule.pattern.lastIndex = 0;
        const match = rule.pattern.exec(line);
        if (!match) continue;
        const value = (rule.capture ? match[rule.capture] : match[0]) ?? '';
        if (!value || SECRET_PLACEHOLDER.test(value)) continue;
        const redactedLine = truncate(redactText(line.replace(value, `[REDACTED len=${value.length}]`)).trim(), 180);
        hits.push({ file, line: index + 1, kind: rule.kind, hash: shortHash(`${rule.kind}:${value}`), redactedLine });
      }
    }
  }
  return hits;
}

/** 扫描历史快照中的密钥并对比当前快照：区分仍有效未轮换、已移除/轮换与超期未轮换。 */
export function scanSecretHistoryAndRotation(input: SecretHistoryInput): SecretHistoryReport {
  if (!Array.isArray(input.revisions)) throw new Error('密钥历史 revisions 必须是数组');
  if (input.revisions.length === 0) throw new Error('密钥历史 revisions 不能为空');
  const ignored: Array<{ revision: string; reason: string }> = [];
  const map = new Map<string, SecretHistoryOccurrence>();
  const validRevisions: SecretHistoryRevision[] = [];
  for (const revision of input.revisions) {
    if (!isRecord(revision) || !nonEmptyString(revision.revision)) {
      ignored.push({ revision: String((revision as { revision?: unknown })?.revision ?? '?'), reason: '缺少 revision' });
      continue;
    }
    if (!nonEmptyString(revision.at) || !Number.isFinite(Date.parse(revision.at))) {
      ignored.push({ revision: revision.revision, reason: '提交时间非法' });
      continue;
    }
    if (!isRecord(revision.files)) {
      ignored.push({ revision: revision.revision, reason: 'files 必须是对象' });
      continue;
    }
    validRevisions.push(revision);
  }
  if (validRevisions.length === 0) {
    return {
      schema: SECURITY_DEPTH_SCHEMA,
      findings: [],
      occurrences: [],
      activeUnrotated: 0,
      rotated: 0,
      ignored,
      boundary: SECURITY_DEPTH_BOUNDARY,
    };
  }
  validRevisions.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  for (const revision of validRevisions) {
    for (const hit of scanRevisionFiles(revision.files)) {
      const key = `${hit.file}|${hit.kind}|${hit.hash}`;
      const existing = map.get(key);
      if (!existing) {
        map.set(key, {
          file: hit.file,
          kind: hit.kind,
          secretHash: hit.hash,
          firstSeenRevision: revision.revision,
          firstSeenAt: revision.at,
          lastSeenRevision: revision.revision,
          lastSeenAt: revision.at,
          occurrences: 1,
        });
      } else {
        existing.lastSeenRevision = revision.revision;
        existing.lastSeenAt = revision.at;
        existing.occurrences += 1;
      }
    }
  }
  const currentFiles = input.currentFiles ?? validRevisions[validRevisions.length - 1]!.files;
  const currentHashes = new Map<string, string>();
  for (const hit of scanRevisionFiles(currentFiles)) currentHashes.set(hit.hash, hit.file);
  const nowMs = input.now ? Date.parse(input.now) : Date.now();
  if (!Number.isFinite(nowMs)) throw new Error('now 必须是合法时间');
  const maxRotationDays = input.maxRotationDays;
  if (maxRotationDays !== undefined && (!Number.isFinite(maxRotationDays) || maxRotationDays <= 0)) {
    throw new Error('maxRotationDays 必须是正数');
  }
  const findings: SecurityFinding[] = [];
  let activeUnrotated = 0;
  let rotated = 0;
  const occurrences = [...map.values()].sort((a, b) => a.file.localeCompare(b.file) || a.kind.localeCompare(b.kind) || a.secretHash.localeCompare(b.secretHash));
  for (const occurrence of occurrences) {
    const activeFile = currentHashes.get(occurrence.secretHash);
    const ageDays = Math.max(0, Math.floor((nowMs - Date.parse(occurrence.firstSeenAt)) / (24 * 60 * 60 * 1000)));
    if (activeFile) {
      activeUnrotated += 1;
      const stale = maxRotationDays !== undefined && ageDays > maxRotationDays;
      findings.push(finding({
        scanner: 'secrets',
        ruleId: stale ? 'secret.rotation.stale' : 'secret.history.active',
        title: stale ? `历史暴露密钥超过 ${maxRotationDays} 天仍未轮换：${occurrence.file}` : `历史提交暴露且当前仍有效的密钥：${occurrence.file}`,
        description: `密钥类型 ${occurrence.kind} 在提交 ${occurrence.firstSeenRevision}（${occurrence.firstSeenAt}）中出现，当前仍在 ${activeFile} 中匹配（哈希 ${occurrence.secretHash}），已持续 ${ageDays} 天；必须轮换并清理历史。`,
        severity: 'high',
        confidence: 0.94,
        cwe: ['CWE-798'],
        file: activeFile,
        evidence: `首次出现 ${occurrence.firstSeenRevision}@${occurrence.firstSeenAt}；累计出现 ${occurrence.occurrences} 次；当前文件 ${activeFile}；密钥哈希前缀 ${occurrence.secretHash}`,
        remediation: '立即轮换泄露凭据，清理仓库历史或失效旧密钥，并在 CI 中加入历史密钥扫描与轮换期限。',
      }));
      continue;
    }
    rotated += 1;
    findings.push(finding({
      scanner: 'secrets',
      ruleId: 'secret.history.rotated',
      title: `历史提交曾暴露密钥（当前已移除或变更）：${occurrence.file}`,
      description: `密钥类型 ${occurrence.kind} 在提交 ${occurrence.firstSeenRevision}（${occurrence.firstSeenAt}）中出现，当前快照未再匹配到相同哈希；仍应确认该凭据已在服务端轮换/吊销。`,
      severity: 'medium',
      confidence: 0.82,
      cwe: ['CWE-798'],
      file: occurrence.file,
      evidence: `首次出现 ${occurrence.firstSeenRevision}@${occurrence.firstSeenAt}；最后出现 ${occurrence.lastSeenRevision}@${occurrence.lastSeenAt}；累计 ${occurrence.occurrences} 次；密钥哈希前缀 ${occurrence.secretHash}`,
      remediation: '确认历史凭据已吊销或轮换；必要时重写历史并从备份/缓存中移除。',
    }));
  }
  return {
    schema: SECURITY_DEPTH_SCHEMA,
    findings,
    occurrences,
    activeUnrotated,
    rotated,
    ignored,
    boundary: SECURITY_DEPTH_BOUNDARY,
  };
}

export interface DepthSeveritySummary {
  critical: number;
  high: number;
  medium: number;
  low: number;
  info: number;
}

export function summarizeDepthSeverities(findings: SecurityFinding[]): DepthSeveritySummary {
  const summary: DepthSeveritySummary = { critical: 0, high: 0, medium: 0, low: 0, info: 0 };
  for (const item of findings) summary[item.severity as SecuritySeverity] += 1;
  return summary;
}
