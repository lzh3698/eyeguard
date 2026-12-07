import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

import type { Config } from '../types.js';
import { fileExists, nowIso, safeSegment, truncate } from '../util.js';

export const GOVERNANCE_SCHEMA = 'eyguard.governance/1';
export const GOVERNANCE_SIGNOFF_SCHEMA = 'eyguard.governance-signoff/1';
export const GOVERNANCE_KEY_ENV = 'EYEGUARD_GOVERNANCE_KEY';
export const GOVERNANCE_BOUNDARY = '不可消除项签署只记录「谁在什么角色下、接受哪一项残余风险、接受至何时」，不等于缺陷已修复，也不把未知风险变成已覆盖。台账条目内容变化会使既有签署失效；签署文件与本地密钥不应提交仓库。';

export const REQUIRED_IRREDUCIBLE_IDS = [
  'unknown-vulnerabilities',
  'subjective-aesthetics',
  'unformalized-business-semantics',
  'absolute-proof',
  'production-capacity',
] as const;

export interface IrreducibleItem {
  id: string;
  title: string;
  category: string;
  scope: string;
  mitigation: string;
  residualRisk: string;
  requiredRole: string;
}

export interface GovernanceLedger {
  schema: typeof GOVERNANCE_SCHEMA;
  updated?: string;
  title: string;
  boundary: string;
  items: IrreducibleItem[];
}

export interface GovernanceSignoff {
  schema: typeof GOVERNANCE_SIGNOFF_SCHEMA;
  version: 1;
  project: string;
  item: string;
  itemHash: string;
  signer: string;
  role: string;
  signedAt: string;
  expiresAt: string;
  note?: string;
  keySource: 'env' | 'local';
  signature: string;
}

export type GovernanceItemState = 'valid' | 'unsigned' | 'expired' | 'changed' | 'invalid';

export interface GovernanceItemStatus {
  item: IrreducibleItem;
  status: GovernanceItemState;
  reason: string;
  signoff?: GovernanceSignoff;
}

export interface GovernanceStatus {
  schema: typeof GOVERNANCE_SCHEMA;
  project: string;
  ledgerPath: string;
  signoffsPath: string;
  keyPath: string;
  hasKey: boolean;
  boundary: string;
  items: GovernanceItemStatus[];
  signed: number;
  valid: number;
  unsigned: number;
  expired: number;
  changed: number;
  invalid: number;
  orphaned: string[];
  malformedSignoffs: number;
  complete: boolean;
}

export interface GovernanceSignOptions {
  signer: string;
  role?: string;
  expiresAt: string;
  note?: string;
  ledgerPath?: string;
}

export interface GovernanceSignResult {
  item: IrreducibleItem;
  signoff: GovernanceSignoff;
  signoffsPath: string;
  keyPath: string;
  keySource: 'env' | 'local';
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((item) => canonical(item));
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined)
      .sort(([left], [right]) => left.localeCompare(right));
    return Object.fromEntries(entries.map(([key, item]) => [key, canonical(item)]));
  }
  return value;
}

function stableJson(value: unknown): string {
  return JSON.stringify(canonical(value));
}

function requiredString(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(`${label} 必须是非空字符串`);
  }
  return value.trim();
}

export function validateGovernanceLedger(input: unknown): GovernanceLedger {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('不可消除项台账必须是 JSON 对象');
  }
  const raw = input as Record<string, unknown>;
  if (raw.schema !== GOVERNANCE_SCHEMA) {
    throw new Error(`不可消除项台账 schema 必须是 ${GOVERNANCE_SCHEMA}`);
  }
  const title = requiredString(raw.title, 'title');
  const boundary = requiredString(raw.boundary, 'boundary');
  if (!Array.isArray(raw.items) || raw.items.length === 0) {
    throw new Error('不可消除项台账 items 必须是非空数组');
  }
  const items: IrreducibleItem[] = [];
  const seen = new Set<string>();
  for (const [index, value] of raw.items.entries()) {
    const label = `items[${index}]`;
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
      throw new Error(`${label} 必须是对象`);
    }
    const item = value as Record<string, unknown>;
    const id = requiredString(item.id, `${label}.id`);
    if (!/^[a-z0-9][a-z0-9-]*$/.test(id)) {
      throw new Error(`${label}.id 只能使用小写字母、数字与连字符`);
    }
    if (seen.has(id)) throw new Error(`${label}.id 重复：${id}`);
    seen.add(id);
    items.push({
      id,
      title: requiredString(item.title, `${label}.title`),
      category: requiredString(item.category, `${label}.category`),
      scope: requiredString(item.scope, `${label}.scope`),
      mitigation: requiredString(item.mitigation, `${label}.mitigation`),
      residualRisk: requiredString(item.residualRisk, `${label}.residualRisk`),
      requiredRole: requiredString(item.requiredRole, `${label}.requiredRole`),
    });
  }
  const missing = REQUIRED_IRREDUCIBLE_IDS.filter((id) => !seen.has(id));
  if (missing.length > 0) {
    throw new Error(`不可消除项台账缺少必需条目：${missing.join('、')}`);
  }
  return {
    schema: GOVERNANCE_SCHEMA,
    ...(typeof raw.updated === 'string' && raw.updated.trim().length > 0 ? { updated: raw.updated.trim() } : {}),
    title,
    boundary,
    items,
  };
}

export async function loadGovernanceLedger(file: string): Promise<GovernanceLedger> {
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch (error) {
    throw new Error(`无法读取不可消除项台账 ${file}：${(error as Error).message}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new Error(`不可消除项台账不是合法 JSON：${(error as Error).message}`);
  }
  return validateGovernanceLedger(parsed);
}

export function irreducibleItemHash(item: IrreducibleItem): string {
  return createHash('sha256').update(stableJson(item), 'utf8').digest('hex');
}

export function normalizeGovernanceExpiry(input: string, nowMs: number = Date.now()): string {
  const trimmed = input.trim();
  if (trimmed.length === 0) throw new Error('--expires 不能为空');
  const normalized = /^\d{4}-\d{2}-\d{2}$/.test(trimmed) ? `${trimmed}T23:59:59.999Z` : trimmed;
  const parsed = Date.parse(normalized);
  if (!Number.isFinite(parsed)) throw new Error('--expires 必须是合法日期或 ISO 时间');
  if (parsed <= nowMs) throw new Error('--expires 必须晚于当前时间');
  return new Date(parsed).toISOString();
}

function signoffPayload(signoff: Omit<GovernanceSignoff, 'signature'>): string {
  return stableJson({
    version: 1,
    schema: signoff.schema,
    project: signoff.project,
    item: signoff.item,
    itemHash: signoff.itemHash,
    signer: signoff.signer,
    role: signoff.role,
    signedAt: signoff.signedAt,
    expiresAt: signoff.expiresAt,
    note: signoff.note ?? null,
    keySource: signoff.keySource,
  });
}

export function computeSignoffSignature(signoff: Omit<GovernanceSignoff, 'signature'>, key: string): string {
  return createHmac('sha256', key).update(signoffPayload(signoff), 'utf8').digest('hex');
}

export function verifySignoffSignature(signoff: GovernanceSignoff, key: string): boolean {
  if (!/^[a-f0-9]{64}$/i.test(signoff.signature)) return false;
  const expected = Buffer.from(computeSignoffSignature(signoff, key), 'hex');
  const supplied = Buffer.from(signoff.signature, 'hex');
  return expected.length === supplied.length && timingSafeEqual(expected, supplied);
}

export function governanceDirectory(config: Config): string {
  return path.join(config.configDir, '.eyguard', 'governance');
}

function governanceBaseName(config: Config): string {
  return safeSegment(config.project);
}

export function governanceKeyPath(config: Config): string {
  return path.join(governanceDirectory(config), `${governanceBaseName(config)}.key`);
}

export function governanceSignoffsPath(config: Config): string {
  return path.join(governanceDirectory(config), `${governanceBaseName(config)}.signoffs.jsonl`);
}

function envKey(): string | undefined {
  const key = process.env[GOVERNANCE_KEY_ENV];
  return key && key.length >= 32 ? key : undefined;
}

async function localKey(file: string, create: boolean): Promise<string | undefined> {
  try {
    const key = (await readFile(file, 'utf8')).trim();
    return key.length >= 32 ? key : undefined;
  } catch {
    if (!create) return undefined;
    await mkdir(path.dirname(file), { recursive: true });
    const key = randomBytes(32).toString('hex');
    await writeFile(file, `${key}\n`, 'utf8');
    return key;
  }
}

export async function governanceSigningKey(
  config: Config,
  create: boolean,
): Promise<{ key?: string; source?: 'env' | 'local'; path: string }> {
  const keyPath = governanceKeyPath(config);
  const fromEnv = envKey();
  if (fromEnv) return { key: fromEnv, source: 'env', path: keyPath };
  const local = await localKey(keyPath, create);
  return local ? { key: local, source: 'local', path: keyPath } : { path: keyPath };
}

function parseSignoff(value: unknown): GovernanceSignoff | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  if (raw.schema !== GOVERNANCE_SIGNOFF_SCHEMA || raw.version !== 1) return null;
  if (raw.keySource !== 'env' && raw.keySource !== 'local') return null;
  const fields = ['project', 'item', 'itemHash', 'signer', 'role', 'signedAt', 'expiresAt', 'signature'] as const;
  for (const field of fields) {
    if (typeof raw[field] !== 'string' || raw[field].trim().length === 0) return null;
  }
  if (!/^[a-f0-9]{64}$/i.test(raw.signature as string)) return null;
  if (!/^[a-f0-9]{64}$/i.test(raw.itemHash as string)) return null;
  return {
    schema: GOVERNANCE_SIGNOFF_SCHEMA,
    version: 1,
    project: (raw.project as string).trim(),
    item: (raw.item as string).trim(),
    itemHash: (raw.itemHash as string).trim(),
    signer: (raw.signer as string).trim(),
    role: (raw.role as string).trim(),
    signedAt: (raw.signedAt as string).trim(),
    expiresAt: (raw.expiresAt as string).trim(),
    ...(typeof raw.note === 'string' && raw.note.trim().length > 0 ? { note: truncate(raw.note.trim(), 500) } : {}),
    keySource: raw.keySource,
    signature: (raw.signature as string).trim(),
  };
}

export async function readGovernanceSignoffs(file: string): Promise<{ signoffs: GovernanceSignoff[]; malformed: number }> {
  if (!(await fileExists(file))) return { signoffs: [], malformed: 0 };
  const text = await readFile(file, 'utf8');
  const signoffs: GovernanceSignoff[] = [];
  let malformed = 0;
  for (const line of text.split(/\r?\n/)) {
    if (line.trim().length === 0) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      malformed += 1;
      continue;
    }
    const signoff = parseSignoff(parsed);
    if (!signoff) {
      malformed += 1;
      continue;
    }
    signoffs.push(signoff);
  }
  return { signoffs, malformed };
}

function latestSignoffs(signoffs: GovernanceSignoff[], project: string): Map<string, GovernanceSignoff> {
  const latest = new Map<string, GovernanceSignoff>();
  for (const signoff of signoffs) {
    if (signoff.project !== project) continue;
    latest.set(signoff.item, signoff);
  }
  return latest;
}

export function evaluateGovernance(input: {
  ledger: GovernanceLedger;
  signoffs: GovernanceSignoff[];
  key?: string;
  project: string;
  nowMs?: number;
}): Pick<GovernanceStatus, 'items' | 'signed' | 'valid' | 'unsigned' | 'expired' | 'changed' | 'invalid' | 'orphaned' | 'complete'> {
  const nowMs = input.nowMs ?? Date.now();
  const latest = latestSignoffs(input.signoffs, input.project);
  const known = new Set(input.ledger.items.map((item) => item.id));
  const orphaned = [...latest.keys()].filter((id) => !known.has(id)).sort();
  const items: GovernanceItemStatus[] = [];
  let signed = 0;
  let valid = 0;
  let unsigned = 0;
  let expired = 0;
  let changed = 0;
  let invalid = 0;
  for (const item of input.ledger.items) {
    const signoff = latest.get(item.id);
    if (!signoff) {
      unsigned += 1;
      items.push({ item, status: 'unsigned', reason: '未找到有效签署记录' });
      continue;
    }
    signed += 1;
    if (signoff.itemHash !== irreducibleItemHash(item)) {
      changed += 1;
      items.push({ item, status: 'changed', reason: '台账条目已变化，既有签署失效', signoff });
      continue;
    }
    if (!input.key) {
      invalid += 1;
      items.push({ item, status: 'invalid', reason: `缺少签署密钥（${GOVERNANCE_KEY_ENV} 或本地密钥）`, signoff });
      continue;
    }
    if (!verifySignoffSignature(signoff, input.key)) {
      invalid += 1;
      items.push({ item, status: 'invalid', reason: '签名校验失败，签署记录可能被篡改', signoff });
      continue;
    }
    const expiresAt = Date.parse(signoff.expiresAt);
    if (!Number.isFinite(expiresAt)) {
      invalid += 1;
      items.push({ item, status: 'invalid', reason: '签署记录的过期时间不合法', signoff });
      continue;
    }
    if (expiresAt <= nowMs) {
      expired += 1;
      items.push({ item, status: 'expired', reason: `签署已于 ${signoff.expiresAt} 到期`, signoff });
      continue;
    }
    valid += 1;
    items.push({ item, status: 'valid', reason: `有效至 ${signoff.expiresAt}`, signoff });
  }
  return {
    items,
    signed,
    valid,
    unsigned,
    expired,
    changed,
    invalid,
    orphaned,
    complete: valid === input.ledger.items.length,
  };
}

export async function governanceStatus(
  config: Config,
  options: { ledgerPath?: string; nowMs?: number } = {},
): Promise<GovernanceStatus> {
  const ledgerPath = path.resolve(options.ledgerPath ?? 'docs/irreducible-items.json');
  const ledger = await loadGovernanceLedger(ledgerPath);
  const signoffsPath = governanceSignoffsPath(config);
  const signing = await governanceSigningKey(config, false);
  const loaded = await readGovernanceSignoffs(signoffsPath);
  const evaluated = evaluateGovernance({
    ledger,
    signoffs: loaded.signoffs,
    ...(signing.key ? { key: signing.key } : {}),
    project: config.project,
    ...(options.nowMs !== undefined ? { nowMs: options.nowMs } : {}),
  });
  return {
    schema: GOVERNANCE_SCHEMA,
    project: config.project,
    ledgerPath,
    signoffsPath,
    keyPath: signing.path,
    hasKey: Boolean(signing.key),
    boundary: GOVERNANCE_BOUNDARY,
    ...evaluated,
    malformedSignoffs: loaded.malformed,
  };
}

export async function signGovernanceItem(
  config: Config,
  itemId: string,
  options: GovernanceSignOptions,
): Promise<GovernanceSignResult> {
  const ledgerPath = path.resolve(options.ledgerPath ?? 'docs/irreducible-items.json');
  const ledger = await loadGovernanceLedger(ledgerPath);
  const item = ledger.items.find((entry) => entry.id === itemId);
  if (!item) throw new Error(`台账中不存在条目：${itemId}；可用条目：${ledger.items.map((entry) => entry.id).join('、')}`);
  const signer = requiredString(options.signer, '--by');
  const role = options.role === undefined ? item.requiredRole : requiredString(options.role, '--role');
  const expiresAt = normalizeGovernanceExpiry(options.expiresAt);
  const signing = await governanceSigningKey(config, true);
  if (!signing.key || !signing.source) throw new Error('无法创建签署密钥');
  const base: Omit<GovernanceSignoff, 'signature'> = {
    schema: GOVERNANCE_SIGNOFF_SCHEMA,
    version: 1,
    project: config.project,
    item: item.id,
    itemHash: irreducibleItemHash(item),
    signer,
    role,
    signedAt: nowIso(),
    expiresAt,
    ...(options.note ? { note: truncate(options.note, 500) } : {}),
    keySource: signing.source,
  };
  const signoff: GovernanceSignoff = { ...base, signature: computeSignoffSignature(base, signing.key) };
  const signoffsPath = governanceSignoffsPath(config);
  await mkdir(path.dirname(signoffsPath), { recursive: true });
  await appendFile(signoffsPath, `${JSON.stringify(signoff)}\n`, 'utf8');
  return {
    item,
    signoff,
    signoffsPath,
    keyPath: signing.path,
    keySource: signing.source,
  };
}

export function governanceExitCode(status: GovernanceStatus): 0 | 1 {
  return status.complete ? 0 : 1;
}