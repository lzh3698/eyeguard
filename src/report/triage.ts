import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { RunResult } from '../types.js';
import { fileExists, nowIso, truncate, writeJson } from '../util.js';
import { reviewUnitRefs } from './review.js';

export const TRIAGE_SCHEMA = 'eyeguard.triage/1';

export const UNIT_OUTCOMES = ['defect', 'false_positive', 'by_design', 'not_reproducible'] as const;
export const RUN_OUTCOMES = ['audit_pass', 'audit_missed_defect'] as const;
export type TriageOutcome = (typeof UNIT_OUTCOMES)[number] | (typeof RUN_OUTCOMES)[number];

export const TRIAGE_OUTCOMES: readonly TriageOutcome[] = [...UNIT_OUTCOMES, ...RUN_OUTCOMES];

export const TRIAGE_LABELS: Record<TriageOutcome, string> = {
  defect: '真实缺陷',
  false_positive: '误报',
  by_design: '预期行为',
  not_reproducible: '无法复现',
  audit_pass: '抽检通过',
  audit_missed_defect: '抽检发现漏检',
};

export interface TriageEntry {
  unit?: string;
  outcome: TriageOutcome;
  note?: string;
  at: string;
}

export interface TriageFile {
  schema: typeof TRIAGE_SCHEMA;
  runId: string;
  project: string;
  updatedAt: string;
  entries: TriageEntry[];
}

export function triagePath(runDir: string): string {
  return path.join(runDir, 'triage.json');
}

function isOutcome(value: unknown): value is TriageOutcome {
  return typeof value === 'string' && (TRIAGE_OUTCOMES as readonly string[]).includes(value);
}

function isEntry(value: unknown): value is TriageEntry {
  if (!value || typeof value !== 'object') return false;
  const entry = value as Record<string, unknown>;
  return isOutcome(entry.outcome) && typeof entry.at === 'string'
    && (entry.unit === undefined || typeof entry.unit === 'string')
    && (entry.note === undefined || typeof entry.note === 'string');
}

export async function readTriage(runDir: string): Promise<TriageFile | undefined> {
  const file = triagePath(runDir);
  if (!(await fileExists(file))) return undefined;
  try {
    const parsed = JSON.parse(await readFile(file, 'utf8')) as TriageFile;
    if (parsed?.schema !== TRIAGE_SCHEMA || !Array.isArray(parsed.entries)) return undefined;
    return { ...parsed, entries: parsed.entries.filter(isEntry) };
  } catch {
    return undefined;
  }
}

export interface TriageInput {
  unit?: string;
  outcome: string;
  note?: string;
}

export async function recordTriage(
  runDir: string,
  result: RunResult,
  input: TriageInput,
): Promise<TriageFile> {
  if (!isOutcome(input.outcome)) {
    throw new Error(`不支持的处置结论：${input.outcome}（可用：${TRIAGE_OUTCOMES.join(' / ')}）`);
  }
  const outcome = input.outcome;
  const unit = input.unit?.trim() || undefined;
  const note = input.note ? truncate(input.note.trim(), 500) : undefined;
  const unitLevel = (UNIT_OUTCOMES as readonly string[]).includes(outcome);

  if (unitLevel) {
    if (!unit) throw new Error('单元级处置必须提供单元名（场景名 / 联合:<名称> / 探索）。');
    const ref = reviewUnitRefs(result.scenes, result.joint?.scenarios, result.explore, result.spec)
      .find((item) => item.name === unit);
    if (!ref) {
      throw new Error(`单元「${unit}」不在本次运行的复核单元中（可用：${reviewUnitRefs(result.scenes, result.joint?.scenarios, result.explore, result.spec).map((item) => item.name).join(' / ') || '无'}）。`);
    }
    if (ref.verdict !== 'needs_review') {
      throw new Error(`单元「${unit}」的结论是 ${ref.verdict}，只有需复核（needs_review）单元可录入处置结论。`);
    }
  } else {
    if (unit) throw new Error('运行级抽检结论（audit_pass / audit_missed_defect）不需要单元名。');
    if (result.verdict !== 'pass') {
      throw new Error(`运行级抽检只适用于可发布（pass）运行；本次结论为 ${result.verdictLabel}。`);
    }
  }

  const existing = await readTriage(runDir);
  const entries = (existing?.entries ?? []).filter((entry) => {
    if (unitLevel) return entry.unit !== unit;
    return !(RUN_OUTCOMES as readonly string[]).includes(entry.outcome);
  });
  entries.push({
    ...(unit ? { unit } : {}),
    outcome,
    ...(note ? { note } : {}),
    at: nowIso(),
  });
  const file: TriageFile = {
    schema: TRIAGE_SCHEMA,
    runId: result.runId,
    project: result.project,
    updatedAt: nowIso(),
    entries,
  };
  await writeJson(triagePath(runDir), file);
  return file;
}
