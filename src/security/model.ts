import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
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
import { fileExists, nowIso } from '../util.js';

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

export function fingerprintSecurityFinding(input: Pick<SecurityFinding, 'scanner' | 'ruleId' | 'file' | 'url' | 'method' | 'title'>): string {
  const location = input.url
    ? `${input.method ?? 'GET'} ${input.url}`
    : input.file ?? '';
  const value = [input.scanner, input.ruleId, location, input.title]
    .map((item) => String(item).replace(/\s+/g, ' ').trim().toLowerCase())
    .join('|');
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

export async function loadSecurityExceptions(config: Config, configDir: string): Promise<SecurityException[]> {
  const file = path.resolve(configDir, config.security.exceptionsPath);
  if (!(await fileExists(file))) return [];
  try {
    const value = JSON.parse(await readFile(file, 'utf8')) as { exceptions?: SecurityException[] } | SecurityException[];
    const exceptions = Array.isArray(value) ? value : value.exceptions;
    if (!Array.isArray(exceptions)) throw new Error('缺少 exceptions 数组');
    return exceptions.filter((item): item is SecurityException => (
      typeof item?.fingerprint === 'string'
      && typeof item?.reason === 'string'
      && typeof item?.approvedBy === 'string'
      && typeof item?.expiresAt === 'string'
      && Number.isFinite(Date.parse(item.expiresAt))
    ));
  } catch (error) {
    throw new Error(`安全例外文件无效：${(error as Error).message}`);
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
    if (finding.severity === 'critical' && exception.allowCritical !== true) return finding;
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
  const enforce = config.mode === 'enforce';

  if (blocking.length > 0) {
    reasons.push(`安全发现 ${blocking.length} 项达到阻断级别（${blocking.slice(0, 3).map((item) => `${item.severity}:${item.ruleId}`).join('、')}）`);
    if (enforce) return { verdictImpact: 'blocked', reasons };
  }
  if (review.length > 0) {
    reasons.push(`安全发现 ${review.length} 项需要复核（${review.slice(0, 3).map((item) => `${item.severity}:${item.ruleId}`).join('、')}）`);
  }
  if (errors.length > 0 || missing.length > 0) {
    reasons.push(`安全扫描未完整完成：错误 ${errors.length} 项，必需扫描缺失 ${missing.length} 项`);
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
