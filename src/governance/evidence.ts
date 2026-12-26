import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

import { findLatestRunResult, readRunResult } from '../baseline/run-store.js';
import { verifyEvidenceBundle } from '../evidence/verdict-evidence.js';
import type { Config } from '../types.js';
import { nowIso } from '../util.js';
import type { GovernanceSignoff } from './ledger.js';
import type { GovernanceLedger } from './schema.js';

export interface GovernanceEvidenceRef {
  runId: string;
  evidenceSha256: string;
  verifiedAt: string;
}

export type GovernanceEvidenceState = 'verified' | 'missing' | 'tampered' | 'invalid';

export interface GovernanceEvidenceCheck {
  status: GovernanceEvidenceState;
  reason: string;
}

export interface SignoffEvidenceAssessment {
  linked: boolean;
  verified: boolean;
  evidence?: { ref: GovernanceEvidenceRef } & GovernanceEvidenceCheck;
  invalidReason?: string;
  statusDetail?: string;
}

export function parseSignoffEvidence(raw: unknown): { ok: true; ref?: GovernanceEvidenceRef } | { ok: false } {
  if (raw === undefined) return { ok: true };
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false };
  const ref = raw as Record<string, unknown>;
  if (typeof ref.runId !== 'string' || ref.runId.trim().length === 0
    || typeof ref.evidenceSha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(ref.evidenceSha256)
    || typeof ref.verifiedAt !== 'string' || ref.verifiedAt.trim().length === 0) return { ok: false };
  return {
    ok: true,
    ref: {
      runId: ref.runId.trim(),
      evidenceSha256: ref.evidenceSha256.trim(),
      verifiedAt: ref.verifiedAt.trim(),
    },
  };
}

export function assessSignoffEvidence(
  itemId: string,
  signoff: GovernanceSignoff,
  checks?: Record<string, GovernanceEvidenceCheck>,
): SignoffEvidenceAssessment {
  const linked = signoff.evidence;
  if (!linked) return { linked: false, verified: false };
  const checked = checks?.[itemId];
  const evidence = {
    ref: linked,
    status: checked?.status ?? 'invalid' as const,
    reason: checked?.reason ?? '关联证据链未经验证',
  };
  const verified = checked?.status === 'verified';
  return {
    linked: true,
    verified,
    evidence,
    ...(verified
      ? { statusDetail: checked.reason }
      : { invalidReason: checked?.reason ?? '关联证据链未经验证' }),
  };
}

export async function resolveSignoffEvidence(config: Config, runId: string): Promise<GovernanceEvidenceRef> {
  const target = runId === 'latest' ? await findLatestRunResult(config) : await readRunResult(config, runId);
  if (!target) throw new Error('没有可关联的历史运行；请先执行 eyeguard run 生成证据包');
  if (target.result.project !== config.project) {
    throw new Error(`关联运行属于其它项目：${target.result.project}（当前项目 ${config.project}）`);
  }
  let raw: Buffer;
  try {
    raw = await readFile(path.join(target.runDir, 'evidence.json'));
  } catch {
    throw new Error('关联运行缺少 evidence.json，无法建立证据链绑定');
  }
  const report = await verifyEvidenceBundle(target.runDir);
  if (!report.passed) {
    const details = report.issues.slice(0, 3).map((issue) => issue.detail).join('；');
    throw new Error(`关联运行证据链复核未通过：${details || '未知问题'}`);
  }
  return {
    runId: target.result.runId,
    evidenceSha256: createHash('sha256').update(raw).digest('hex'),
    verifiedAt: nowIso(),
  };
}

async function verifySignoffEvidence(config: Config, ref: GovernanceEvidenceRef): Promise<GovernanceEvidenceCheck> {
  let loaded: Awaited<ReturnType<typeof readRunResult>>;
  try {
    loaded = await readRunResult(config, ref.runId);
  } catch (error) {
    return { status: 'missing', reason: `关联运行证据缺失：${(error as Error).message}` };
  }
  if (loaded.result.project !== config.project) {
    return { status: 'invalid', reason: `关联运行属于其它项目：${loaded.result.project}` };
  }
  let raw: Buffer;
  try {
    raw = await readFile(path.join(loaded.runDir, 'evidence.json'));
  } catch {
    return { status: 'missing', reason: '关联运行缺少 evidence.json，证据链缺失' };
  }
  const digest = createHash('sha256').update(raw).digest('hex');
  if (digest !== ref.evidenceSha256) {
    return { status: 'tampered', reason: 'evidence.json 哈希与签署记录绑定不一致，证据链可能被篡改' };
  }
  const report = await verifyEvidenceBundle(loaded.runDir);
  if (!report.passed) {
    const details = report.issues.slice(0, 3).map((issue) => issue.detail).join('；');
    return { status: 'invalid', reason: `关联证据包复核未通过：${details || '未知问题'}` };
  }
  return { status: 'verified', reason: `关联证据链已复核（运行 ${ref.runId}）` };
}

export async function collectGovernanceEvidenceStatus(
  config: Config,
  ledger: GovernanceLedger,
  signoffs: GovernanceSignoff[],
): Promise<Record<string, GovernanceEvidenceCheck>> {
  const latest = new Map<string, GovernanceSignoff>();
  for (const signoff of signoffs) {
    if (signoff.project !== config.project) continue;
    latest.set(signoff.item, signoff);
  }
  const status: Record<string, GovernanceEvidenceCheck> = {};
  for (const item of ledger.items) {
    const signoff = latest.get(item.id);
    if (signoff?.evidence) status[item.id] = await verifySignoffEvidence(config, signoff.evidence);
  }
  return status;
}
