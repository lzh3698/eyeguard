import { readFile } from 'node:fs/promises';

import type { Config, ReviewExceptionEntry, ReviewExceptionFile } from '../types.js';
import { envKey, exceptionFilePath, localKey, verify } from './engine.js';
import { exceptionFileProblem } from './file-shape.js';

export type ExceptionReviewState = 'active' | 'expiring' | 'expired' | 'invalid';

export interface ReviewExceptionInspectionEntry {
  id?: string;
  unit?: string;
  code?: string;
  approvedBy?: string;
  expiresAt?: string;
  state: ExceptionReviewState;
  reason: string;
}

export interface ReviewExceptionInspection {
  present: boolean;
  file: string;
  fileError?: string;
  active: number;
  expiring: number;
  expired: number;
  invalid: number;
  entries: ReviewExceptionInspectionEntry[];
}

export async function inspectReviewExceptions(
  config: Config,
  options: { now?: number; windowMs?: number } = {},
): Promise<ReviewExceptionInspection> {
  const now = options.now ?? Date.now();
  const windowMs = options.windowMs ?? 30 * 24 * 60 * 60 * 1000;
  const file = exceptionFilePath(config);
  const base = { file, active: 0, expiring: 0, expired: 0, invalid: 0, entries: [] as ReviewExceptionInspectionEntry[] };
  let raw: string;
  try {
    raw = await readFile(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { present: false, ...base };
    return { present: true, ...base, fileError: `无法读取例外文件：${(error as Error).message}` };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    return { present: true, ...base, fileError: `例外文件不是合法 JSON：${(error as Error).message}` };
  }
  const problem = exceptionFileProblem(parsed, config.project);
  if (problem) return { present: true, ...base, fileError: problem };
  const list = (parsed as ReviewExceptionFile).exceptions;
  const keyCandidates: string[] = [];
  const fromEnv = envKey(config);
  if (fromEnv) keyCandidates.push(fromEnv);
  const local = await localKey(config, false);
  if (local && !keyCandidates.includes(local)) keyCandidates.push(local);
  const entries: ReviewExceptionInspectionEntry[] = [];
  const counts = { active: 0, expiring: 0, expired: 0, invalid: 0 };
  const add = (entry: ReviewExceptionInspectionEntry) => {
    entries.push(entry);
    counts[entry.state] += 1;
  };
  for (const [index, value] of list.entries()) {
    const label = `例外[${index}]`;
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      add({ state: 'invalid', reason: `${label} 不是对象` });
      continue;
    }
    const entry = value as ReviewExceptionEntry;
    const identity = {
      ...(typeof entry.id === 'string' && entry.id.trim() ? { id: entry.id } : {}),
      ...(typeof entry.unit === 'string' && entry.unit.trim() ? { unit: entry.unit } : {}),
      ...(typeof entry.code === 'string' && entry.code.trim() ? { code: entry.code } : {}),
      ...(typeof entry.approvedBy === 'string' && entry.approvedBy.trim() ? { approvedBy: entry.approvedBy } : {}),
      ...(typeof entry.expiresAt === 'string' && entry.expiresAt.trim() ? { expiresAt: entry.expiresAt } : {}),
    };
    const missingField = (['id', 'unit', 'code', 'reason', 'approvedBy', 'approvedAt', 'expiresAt'] as const)
      .find((field) => typeof entry[field] !== 'string' || (entry[field] as string).trim() === '');
    if (missingField) {
      add({ ...identity, state: 'invalid', reason: `${label}.${missingField} 必须是非空字符串` });
      continue;
    }
    if (entry.match !== undefined && (typeof entry.match !== 'string' || entry.match.trim() === '')) {
      add({ ...identity, state: 'invalid', reason: `${label}.match 必须是非空字符串` });
      continue;
    }
    if (entry.unit === '规格审批') {
      add({ ...identity, state: 'invalid', reason: '不允许对规格审批设置例外（规格必须走 spec-approve）' });
      continue;
    }
    if (entry.code.startsWith('spec-') || entry.code.startsWith('consensus-')) {
      add({ ...identity, state: 'invalid', reason: `运行级门禁类别「${entry.code}」不可设置例外` });
      continue;
    }
    const approvedAt = Date.parse(entry.approvedAt);
    const expiresAt = Date.parse(entry.expiresAt);
    if (!Number.isFinite(approvedAt) || !Number.isFinite(expiresAt)) {
      add({ ...identity, state: 'invalid', reason: `${label} 审批/过期时间不合法` });
      continue;
    }
    if (approvedAt > now + 5 * 60 * 1000) {
      add({ ...identity, state: 'invalid', reason: `${label}.approvedAt 不能是未来时间` });
      continue;
    }
    if (expiresAt <= approvedAt) {
      add({ ...identity, state: 'invalid', reason: `${label}.expiresAt 必须晚于 approvedAt` });
      continue;
    }
    if (keyCandidates.length === 0) {
      add({ ...identity, state: 'invalid', reason: `${label} 缺少例外签名密钥` });
      continue;
    }
    if (!keyCandidates.some((key) => verify(entry, key))) {
      add({ ...identity, state: 'invalid', reason: `${label} 签名校验失败（可能被篡改）` });
      continue;
    }
    if (expiresAt <= now) {
      add({ ...identity, state: 'expired', reason: `${label} 已过期（${entry.expiresAt}）` });
      continue;
    }
    if (expiresAt <= now + windowMs) {
      add({ ...identity, state: 'expiring', reason: `${label} 将在复核窗口内到期（${entry.expiresAt}）` });
      continue;
    }
    add({ ...identity, state: 'active', reason: `有效至 ${entry.expiresAt}` });
  }
  return { present: true, ...base, ...counts, entries };
}
