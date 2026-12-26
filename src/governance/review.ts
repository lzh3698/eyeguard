// E-405 签署与例外治理：汇总不可消除项签署、复核例外、安全例外的到期/篡改/证据链状态，
// 输出定期复核清单；只做可见性与门禁，不自动续期、不把夹具占位签名当作真实责任人签署。
import type { Config } from '../types.js';
import {
  inspectReviewExceptions,
  type ReviewExceptionInspection,
} from '../review-exceptions/review-inspection.js';
import { inspectSecurityExceptions, type SecurityExceptionInspection } from '../security/model.js';
import {
  governanceStatus,
  type GovernanceItemStatus,
  type GovernanceStatus,
} from './ledger.js';

export const GOVERNANCE_REVIEW_SCHEMA = 'eyguard.governance-review/1';
export const GOVERNANCE_REVIEW_BOUNDARY = '定期复核视图只汇总不可消除项签署、复核例外与安全例外的有效期、篡改/过期/待复核状态及签署关联的证据链状态；复核窗口内到期项需要负责人重新签署或审批，不自动续期也不静默通过；验收夹具中的占位签名不构成目标项目的真实责任人签署。';

export interface GovernanceReviewReport {
  schema: typeof GOVERNANCE_REVIEW_SCHEMA;
  generatedAt: string;
  project: string;
  reviewWindowDays: number;
  reviewWindowUntil: string;
  boundary: string;
  signoffs: {
    complete: boolean;
    valid: number;
    unsigned: number;
    expired: number;
    changed: number;
    invalid: number;
    expiringSoon: number;
    evidenceLinked: number;
    evidenceVerified: number;
    malformedSignoffs: number;
    orphaned: string[];
    items: GovernanceItemStatus[];
  };
  reviewExceptions: ReviewExceptionInspection;
  securityExceptions: SecurityExceptionInspection;
  needsAction: string[];
  exitCode: 0 | 1;
}

function expiringSignoffIds(status: GovernanceStatus, nowMs: number, windowMs: number): string[] {
  const ids: string[] = [];
  for (const entry of status.items) {
    if (entry.status !== 'valid' || !entry.signoff) continue;
    const expires = Date.parse(entry.signoff.expiresAt);
    if (Number.isFinite(expires) && expires <= nowMs + windowMs) ids.push(entry.item.id);
  }
  return ids;
}

export async function governanceReview(
  config: Config,
  options: { ledgerPath?: string; nowMs?: number; windowDays?: number } = {},
): Promise<GovernanceReviewReport> {
  const nowMs = options.nowMs ?? Date.now();
  const windowDays = options.windowDays ?? 30;
  if (!Number.isFinite(windowDays) || windowDays <= 0) {
    throw new Error('复核窗口天数必须是正数');
  }
  const windowMs = windowDays * 24 * 60 * 60 * 1000;
  const status = await governanceStatus(config, {
    ...(options.ledgerPath ? { ledgerPath: options.ledgerPath } : {}),
    nowMs,
  });
  const reviewExceptions = await inspectReviewExceptions(config, { now: nowMs, windowMs });
  const securityExceptions = await inspectSecurityExceptions(config, config.configDir, { now: nowMs, windowMs });
  const expiringSoon = expiringSignoffIds(status, nowMs, windowMs);
  const needsAction: string[] = [];
  for (const entry of status.items) {
    if (entry.status !== 'valid') {
      needsAction.push(`不可消除项 ${entry.item.id}：${entry.reason}`);
    } else if (expiringSoon.includes(entry.item.id)) {
      needsAction.push(`不可消除项 ${entry.item.id}：签署将在复核窗口内到期（${entry.signoff?.expiresAt ?? '未知'}），需要定期复核`);
    }
  }
  if (status.malformedSignoffs > 0) {
    needsAction.push(`签署记录存在 ${status.malformedSignoffs} 行损坏记录`);
  }
  if (reviewExceptions.fileError) {
    needsAction.push(`复核例外文件无效：${reviewExceptions.fileError}`);
  }
  for (const entry of reviewExceptions.entries) {
    if (entry.state === 'active') continue;
    needsAction.push(`复核例外 ${entry.id ?? '-'}：${entry.reason}`);
  }
  if (securityExceptions.fileError) {
    needsAction.push(`安全例外文件无效：${securityExceptions.fileError}`);
  }
  for (const entry of securityExceptions.entries) {
    if (entry.state === 'active') continue;
    needsAction.push(`安全例外 ${entry.fingerprint?.slice(0, 12) ?? `#${entry.index}`}：${entry.reason}`);
  }
  return {
    schema: GOVERNANCE_REVIEW_SCHEMA,
    generatedAt: new Date(nowMs).toISOString(),
    project: config.project,
    reviewWindowDays: windowDays,
    reviewWindowUntil: new Date(nowMs + windowMs).toISOString(),
    boundary: GOVERNANCE_REVIEW_BOUNDARY,
    signoffs: {
      complete: status.complete,
      valid: status.valid,
      unsigned: status.unsigned,
      expired: status.expired,
      changed: status.changed,
      invalid: status.invalid,
      expiringSoon: expiringSoon.length,
      evidenceLinked: status.evidenceLinked,
      evidenceVerified: status.evidenceVerified,
      malformedSignoffs: status.malformedSignoffs,
      orphaned: status.orphaned,
      items: status.items,
    },
    reviewExceptions,
    securityExceptions,
    needsAction,
    exitCode: needsAction.length === 0 ? 0 : 1,
  };
}

export function renderGovernanceReview(report: GovernanceReviewReport): string {
  const lines: string[] = [];
  lines.push(`签署与例外治理复核 · ${report.project}`);
  lines.push(`复核窗口：${report.reviewWindowDays} 天（至 ${report.reviewWindowUntil}）`);
  const s = report.signoffs;
  lines.push(`不可消除项签署：${s.valid}/${s.items.length} 有效 · 未签署 ${s.unsigned} · 到期 ${s.expired} · 变更 ${s.changed} · 无效 ${s.invalid} · 窗口内到期 ${s.expiringSoon} · 证据链 ${s.evidenceVerified}/${s.evidenceLinked} 通过`);
  lines.push(`复核例外：${report.reviewExceptions.present ? `有效 ${report.reviewExceptions.active} · 待复核 ${report.reviewExceptions.expiring} · 过期 ${report.reviewExceptions.expired} · 无效 ${report.reviewExceptions.invalid}` : '未配置例外文件'}`);
  if (report.reviewExceptions.fileError) lines.push(`  文件错误：${report.reviewExceptions.fileError}`);
  for (const entry of report.reviewExceptions.entries.filter((item) => item.state !== 'active')) {
    lines.push(`  [${entry.state}] ${entry.id ?? '-'} · ${entry.reason}`);
  }
  lines.push(`安全例外：${report.securityExceptions.present ? `有效 ${report.securityExceptions.active} · 待复核 ${report.securityExceptions.expiring} · 过期 ${report.securityExceptions.expired} · 无效 ${report.securityExceptions.invalid}` : '未配置安全例外文件'}`);
  if (report.securityExceptions.fileError) lines.push(`  文件错误：${report.securityExceptions.fileError}`);
  for (const entry of report.securityExceptions.entries.filter((item) => item.state !== 'active')) {
    lines.push(`  [${entry.state}] ${entry.fingerprint?.slice(0, 12) ?? `#${entry.index}`} · ${entry.reason}`);
  }
  if (report.needsAction.length === 0) {
    lines.push('复核结论：通过，所有签署与例外均在有效期内，关联证据链复核通过。');
  } else {
    lines.push(`复核结论：需要处理 ${report.needsAction.length} 项：`);
    for (const item of report.needsAction) lines.push(`  - ${item}`);
  }
  lines.push(`边界：${report.boundary}`);
  return lines.join('\n');
}
