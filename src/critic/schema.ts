import type { CriticIssue, IssueSeverity } from '../types.js';
import { truncate } from '../util.js';
import { extractJsonObject, VisionParseError } from '../vision/schema.js';

const ISSUE_TYPES = new Set([
  'overlap',
  'overflow',
  'contrast',
  'misalignment',
  'spacing',
  'hierarchy',
  'other',
]);

const SEVERITIES: IssueSeverity[] = ['low', 'medium', 'high'];

export interface CriticScore {
  layoutScore: number;
  aestheticScore: number;
  confidence: number;
  issues: CriticIssue[];
  summary: string;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function parseScore(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > 5) {
    throw new VisionParseError(`${label} 必须是 1~5 的整数`);
  }
  return value;
}

function parseIssue(value: unknown): CriticIssue | null {
  const obj = asRecord(value);
  if (!obj) return null;
  const description = typeof obj.description === 'string' ? obj.description.trim() : '';
  if (!description) return null;
  return {
    source: 'vision',
    type: typeof obj.type === 'string' && ISSUE_TYPES.has(obj.type) ? obj.type : 'other',
    severity: SEVERITIES.includes(obj.severity as IssueSeverity)
      ? obj.severity as IssueSeverity
      : 'medium',
    description: truncate(description, 500),
    evidenceRegion: typeof obj.evidence_region === 'string'
      ? truncate(obj.evidence_region, 200)
      : undefined,
    suggestion: typeof obj.suggestion === 'string' ? truncate(obj.suggestion, 300) : undefined,
  };
}

export function parseCriticResponse(content: string): CriticScore {
  const raw = extractJsonObject(content);
  const obj = asRecord(raw);
  if (!obj) throw new VisionParseError('返回内容不是 JSON 对象');
  const layoutScore = parseScore(obj.layout_score, 'layout_score');
  const aestheticScore = parseScore(obj.aesthetic_score, 'aesthetic_score');
  const confidenceRaw = typeof obj.confidence === 'number' && Number.isFinite(obj.confidence)
    ? obj.confidence
    : 0.5;
  const rawIssues = Array.isArray(obj.issues) ? obj.issues : [];
  return {
    layoutScore,
    aestheticScore,
    confidence: Math.min(1, Math.max(0, confidenceRaw)),
    issues: rawIssues
      .slice(0, 10)
      .map(parseIssue)
      .filter((issue): issue is CriticIssue => issue !== null),
    summary: typeof obj.summary === 'string' ? truncate(obj.summary.trim(), 500) : '',
  };
}
