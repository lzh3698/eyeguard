import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';

import { stableJson } from './canonical.js';

export const GOVERNANCE_SCHEMA = 'eyguard.governance/1';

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
