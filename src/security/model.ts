import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { lstat, readFile, realpath } from 'node:fs/promises';
import path from 'node:path';
import type {
  Config,
  SecurityConfig,
  SecurityException,
  SecurityFinding,
  SecurityFindingStatus,
  SecurityRunResult,
  SecurityScannerResult,
  SecuritySeverity,
  Verdict,
} from '../types.js';
import { fileExists, isPathInside, nowIso } from '../util.js';

const SEVERITY_RANK: Record<SecuritySeverity, number> = {
  info: 0,
  low: 1,
  medium: 2,
  high: 3,
  critical: 4,
};

export function securitySeverityRank(severity: SecuritySeverity): number {
  return SEVERITY_RANK[severity];
}

export function fingerprintSecurityFinding(input: Pick<SecurityFinding, 'scanner' | 'ruleId' | 'package' | 'file' | 'url' | 'method' | 'title'>): string {
  const location = input.url
    ? [input.method?.toUpperCase() ?? 'GET', input.url]
    : [input.file ?? ''];
  const value = JSON.stringify(input.package
    ? [input.scanner, input.ruleId, input.package, location, input.title]
    : [input.scanner, input.ruleId, location, input.title]);
  return createHash('sha256').update(value).digest('hex');
}

export function createSecurityFinding(input: Omit<SecurityFinding, 'id' | 'fingerprint' | 'status'> & { status?: SecurityFindingStatus }): SecurityFinding {
  const fingerprint = fingerprintSecurityFinding(input);
  return {
    ...input,
    status: input.status ?? 'open',
    fingerprint,
    id: `sec-${fingerprint.slice(0, 16)}`,
    firstSeenAt: input.firstSeenAt ?? nowIso(),
    lastSeenAt: input.lastSeenAt ?? nowIso(),
  };
}

function securityExceptionSignature(item: SecurityException, key: string): string {
  const payload = JSON.stringify({
    version: 1,
    fingerprint: item.fingerprint,
    reason: item.reason,
    approvedBy: item.approvedBy,
    approvedAt: item.approvedAt,
    approvalReference: item.approvalReference,
    expiresAt: item.expiresAt,
    allowCritical: item.allowCritical === true,
  });
  return createHmac('sha256', key).update(payload, 'utf8').digest('hex');
}

function validateSecurityException(item: SecurityException, index: number, signedRequired: boolean, nowMs: number = Date.now()): SecurityException {
  const label = `安全例外[${index}]`;
  if (typeof item?.fingerprint !== 'string' || !/^[a-f0-9]{64}$/i.test(item.fingerprint)) {
    throw new Error(`${label}.fingerprint 必须是 64 位十六进制`);
  }
  for (const field of ['reason', 'approvedBy', 'approvalReference'] as const) {
    if (typeof item[field] !== 'string' || item[field].trim() === '') throw new Error(`${label}.${field} 必须是非空字符串`);
  }
  const approvedAt = Date.parse(item.approvedAt);
  const expiresAt = Date.parse(item.expiresAt);
  if (!Number.isFinite(approvedAt)) throw new Error(`${label}.approvedAt 必须是合法时间`);
  if (!Number.isFinite(expiresAt)) throw new Error(`${label}.expiresAt 必须是合法时间`);
  if (approvedAt > nowMs + 5 * 60 * 1000) throw new Error(`${label}.approvedAt 不能是未来时间`);
  if (expiresAt <= approvedAt) throw new Error(`${label}.expiresAt 必须晚于 approvedAt`);
  const signatureRequired = signedRequired || item.allowCritical === true || item.signature !== undefined;
  if (signatureRequired) {
    const key = process.env.EYEGUARD_SECURITY_EXCEPTION_KEY;
    if (!key || key.length < 32) {
      throw new Error('安全例外签名需要至少 32 字节的 EYEGUARD_SECURITY_EXCEPTION_KEY，且密钥不得写入仓库');
    }
    if (typeof item.signature !== 'string' || !/^[a-f0-9]{64}$/i.test(item.signature)) {
      throw new Error(`${label}.signature 必须是 64 位十六进制 HMAC-SHA256`);
    }
    const expected = Buffer.from(securityExceptionSignature(item, key), 'hex');
    const supplied = Buffer.from(item.signature, 'hex');
    if (expected.length !== supplied.length || !timingSafeEqual(expected, supplied)) {
      throw new Error(`${label}.signature 校验失败`);
    }
  }
  return item;
}

export async function loadSecurityExceptions(config: Config, configDir: string): Promise<SecurityException[]> {
  const file = path.resolve(configDir, config.security.exceptionsPath);
  if (!isPathInside(configDir, file)) throw new Error('安全例外路径越出项目配置目录');
  if (!(await fileExists(file))) return [];
  const resolvedFile = await realpath(file);
  // 与 resolvedFile 一样先取规范拼写再比较，避免短拼写 TEMP 下把合法例外文件误判为越界
  const resolvedRoot = await realpath(path.resolve(configDir));
  if (!isPathInside(resolvedRoot, resolvedFile)) throw new Error('安全例外路径解析后越出项目配置目录');
  const info = await lstat(resolvedFile);
  if (!info.isFile()) throw new Error('安全例外路径不是普通文件');
  if (info.size > 1024 * 1024) throw new Error('安全例外文件超过 1MB 上限');
  try {
    const value = JSON.parse(await readFile(resolvedFile, 'utf8')) as { exceptions?: SecurityException[] } | SecurityException[];
    const exceptions = Array.isArray(value) ? value : value.exceptions;
    if (!Array.isArray(exceptions)) throw new Error('缺少 exceptions 数组');
    const signedRequired = config.profile === 'release' || config.security.mode === 'enforce';
    const seen = new Set<string>();
    return exceptions.map((item, index) => {
      const validated = validateSecurityException(item, index, signedRequired);
      if (seen.has(validated.fingerprint)) throw new Error(`安全例外指纹重复：${validated.fingerprint}`);
      seen.add(validated.fingerprint);
      return validated;
    });
  } catch (error) {
    if ((error as Error).message.startsWith('安全例外') || (error as Error).message.includes('EYEGUARD_SECURITY_EXCEPTION_KEY')) {
      throw error;
    }
    throw new Error(`安全例外文件无效：${(error as Error).message}`);
  }
}

export type SecurityExceptionReviewState = 'active' | 'expiring' | 'expired' | 'invalid';

export interface SecurityExceptionInspectionEntry {
  index: number;
  fingerprint?: string;
  approvedBy?: string;
  expiresAt?: string;
  allowCritical?: boolean;
  state: SecurityExceptionReviewState;
  reason: string;
}

export interface SecurityExceptionInspection {
  present: boolean;
  file: string;
  fileError?: string;
  active: number;
  expiring: number;
  expired: number;
  invalid: number;
  entries: SecurityExceptionInspectionEntry[];
}

export async function inspectSecurityExceptions(
  config: Config,
  configDir: string,
  options: { now?: number; windowMs?: number } = {},
): Promise<SecurityExceptionInspection> {
  const now = options.now ?? Date.now();
  const windowMs = options.windowMs ?? 30 * 24 * 60 * 60 * 1000;
  const file = path.resolve(configDir, config.security.exceptionsPath);
  const base = { file, active: 0, expiring: 0, expired: 0, invalid: 0, entries: [] as SecurityExceptionInspectionEntry[] };
  if (!isPathInside(configDir, file)) {
    return { present: true, ...base, fileError: '安全例外路径越出项目配置目录' };
  }
  if (!(await fileExists(file))) return { present: false, ...base };
  try {
    const resolvedFile = await realpath(file);
    const resolvedRoot = await realpath(path.resolve(configDir));
    if (!isPathInside(resolvedRoot, resolvedFile)) {
      return { present: true, ...base, fileError: '安全例外路径解析后越出项目配置目录' };
    }
    const info = await lstat(resolvedFile);
    if (!info.isFile()) return { present: true, ...base, fileError: '安全例外路径不是普通文件' };
    if (info.size > 1024 * 1024) return { present: true, ...base, fileError: '安全例外文件超过 1MB 上限' };
    const value = JSON.parse(await readFile(resolvedFile, 'utf8')) as { exceptions?: SecurityException[] } | SecurityException[];
    const exceptions = Array.isArray(value) ? value : value.exceptions;
    if (!Array.isArray(exceptions)) return { present: true, ...base, fileError: '缺少 exceptions 数组' };
    const signedRequired = config.profile === 'release' || config.security.mode === 'enforce';
    const seen = new Set<string>();
    const entries: SecurityExceptionInspectionEntry[] = [];
    for (const [index, item] of exceptions.entries()) {
      const identity = item && typeof item === 'object'
        ? {
          ...(typeof item.fingerprint === 'string' ? { fingerprint: item.fingerprint } : {}),
          ...(typeof item.approvedBy === 'string' ? { approvedBy: item.approvedBy } : {}),
          ...(typeof item.expiresAt === 'string' ? { expiresAt: item.expiresAt } : {}),
          ...(item.allowCritical === true ? { allowCritical: true } : {}),
        }
        : {};
      let validated: SecurityException;
      try {
        validated = validateSecurityException(item, index, signedRequired, now);
      } catch (error) {
        entries.push({ index, ...identity, state: 'invalid', reason: (error as Error).message });
        continue;
      }
      if (seen.has(validated.fingerprint)) {
        entries.push({ index, ...identity, state: 'invalid', reason: '安全例外指纹重复' });
        continue;
      }
      seen.add(validated.fingerprint);
      const expiresAt = Date.parse(validated.expiresAt);
      if (expiresAt <= now) {
        entries.push({ index, ...identity, state: 'expired', reason: `已过期（${validated.expiresAt}）` });
      } else if (expiresAt <= now + windowMs) {
        entries.push({ index, ...identity, state: 'expiring', reason: `将在复核窗口内到期（${validated.expiresAt}）` });
      } else {
        entries.push({ index, ...identity, state: 'active', reason: `有效至 ${validated.expiresAt}` });
      }
    }
    const counts = { active: 0, expiring: 0, expired: 0, invalid: 0 };
    for (const entry of entries) counts[entry.state] += 1;
    return { present: true, ...base, ...counts, entries };
  } catch (error) {
    return { present: true, ...base, fileError: `安全例外文件无效：${(error as Error).message}` };
  }
}

export function applySecurityExceptions(findings: SecurityFinding[], exceptions: SecurityException[], now = Date.now()): SecurityFinding[] {
  const active = new Map<string, SecurityException>();
  for (const exception of exceptions) {
    if (Date.parse(exception.expiresAt) <= now) continue;
    active.set(exception.fingerprint, exception);
  }
  return findings.map((finding) => {
    const exception = active.get(finding.fingerprint);
    if (!exception) return finding;
    if (!exception.approvedAt || !Number.isFinite(Date.parse(exception.approvedAt)) || !exception.approvalReference?.trim()) return finding;
    if (finding.severity === 'critical' && (exception.allowCritical !== true || !/^[a-f0-9]{64}$/i.test(exception.signature ?? ''))) return finding;
    return { ...finding, status: 'accepted' };
  });
}

export function summarizeSecurityFindings(findings: SecurityFinding[], scanners: SecurityScannerResult[]): SecurityRunResult['summary'] {
  const summary: SecurityRunResult['summary'] = {
    critical: 0,
    high: 0,
    medium: 0,
    low: 0,
    info: 0,
    open: 0,
    accepted: 0,
    falsePositive: 0,
    scannerErrors: scanners.filter((scanner) => scanner.status === 'error').length,
    requiredMissing: scanners.filter((scanner) => scanner.required && scanner.status !== 'pass' && scanner.status !== 'findings').length,
  };
  for (const finding of findings) {
    summary[finding.severity] += 1;
    if (finding.status === 'accepted') summary.accepted += 1;
    else if (finding.status === 'false_positive') summary.falsePositive += 1;
    else if (finding.status === 'open') summary.open += 1;
  }
  return summary;
}

export function evaluateSecurityGate(
  config: SecurityConfig,
  scanners: SecurityScannerResult[],
  findings: SecurityFinding[],
): { verdictImpact: SecurityRunResult['verdictImpact']; reasons: string[] } {
  const reasons: string[] = [];
  const open = findings.filter((finding) => finding.status === 'open');
  const blocking = open.filter((finding) => config.blockSeverities.includes(finding.severity));
  const review = open.filter((finding) => config.reviewSeverities.includes(finding.severity));
  const errors = scanners.filter((scanner) => scanner.status === 'error');
  const missing = scanners.filter((scanner) => scanner.required && (scanner.status === 'skipped' || scanner.status === 'error'));
  const present = new Set(scanners.map((scanner) => scanner.id));
  // 真正执行过的外部扫描器才算覆盖；skipped（含显式禁用）不满足 external 必需要求。
  const hasExternalRan = scanners.some((scanner) => scanner.id.startsWith('external:') && scanner.status !== 'skipped');
  const externalAlreadyMissing = missing.some((scanner) => scanner.id.startsWith('external'));
  const absent = config.requiredScanners.filter((id) => (
    id === 'external'
      ? !externalAlreadyMissing && !hasExternalRan
      : !present.has(id)
  ));
  const enforce = config.mode === 'enforce';

  if (blocking.length > 0) {
    reasons.push(`安全发现 ${blocking.length} 项达到阻断级别（${blocking.slice(0, 3).map((item) => `${item.severity}:${item.ruleId}`).join('、')}）`);
    if (enforce) return { verdictImpact: 'blocked', reasons };
  }
  if (review.length > 0) {
    reasons.push(`安全发现 ${review.length} 项需要复核（${review.slice(0, 3).map((item) => `${item.severity}:${item.ruleId}`).join('、')}）`);
  }
  if (errors.length > 0 || missing.length > 0 || absent.length > 0) {
    reasons.push(`安全扫描未完整完成：错误 ${errors.length} 项，必需扫描缺失 ${missing.length + absent.length} 项`);
    if (enforce && config.failClosed) return { verdictImpact: 'blocked', reasons };
  }
  if (reasons.length > 0) return { verdictImpact: 'needs_review', reasons };
  return { verdictImpact: 'none', reasons };
}

export function mergeSecurityVerdict(current: Verdict, impact: SecurityRunResult['verdictImpact']): Verdict {
  if (impact === 'blocked') return 'blocked';
  if (impact === 'needs_review' && current === 'pass') return 'needs_review';
  return current;
}
