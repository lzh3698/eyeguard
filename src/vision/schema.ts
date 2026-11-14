import type { IssueSeverity, VisionCheckOutput, VisionIssue, VisionVerdict } from '../types.js';
import { truncate } from '../util.js';

export class VisionParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'VisionParseError';
  }
}

const ISSUE_TYPES = new Set([
  'missing_limb',
  'clipping',
  'ui_overlap',
  'layout_break',
  'missing_asset',
  'animation_artifact',
  'sprite_glitch',
  'tile_gap',
  'other',
]);

const SEVERITIES: IssueSeverity[] = ['low', 'medium', 'high'];

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

export function extractJsonObject(text: string): unknown {
  const trimmed = text.trim();
  const stripped = trimmed
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/, '')
    .trim();
  try {
    return JSON.parse(stripped);
  } catch {
    // 模型偶尔会在 JSON 前后附带说明，退化为截取第一个对象
  }
  const start = stripped.indexOf('{');
  const end = stripped.lastIndexOf('}');
  if (start >= 0 && end > start) {
    try {
      return JSON.parse(stripped.slice(start, end + 1));
    } catch {
      // 落到统一错误
    }
  }
  throw new VisionParseError('返回内容不是合法 JSON');
}

function parseVerdict(value: unknown): VisionVerdict {
  return value === 'pass' || value === 'fail' || value === 'unknown' ? value : 'unknown';
}

function parseSeverity(value: unknown): IssueSeverity {
  return SEVERITIES.includes(value as IssueSeverity) ? value as IssueSeverity : 'medium';
}

function parseIssue(value: unknown): VisionIssue | null {
  const obj = asRecord(value);
  if (!obj) return null;
  const description = typeof obj.description === 'string' ? obj.description.trim() : '';
  if (!description) return null;
  const type = typeof obj.type === 'string' && ISSUE_TYPES.has(obj.type) ? obj.type : 'other';
  return {
    type,
    severity: parseSeverity(obj.severity),
    description: truncate(description, 500),
    evidenceRegion: typeof obj.evidence_region === 'string' ? truncate(obj.evidence_region, 200) : undefined,
    suggestion: typeof obj.suggestion === 'string' ? truncate(obj.suggestion, 300) : undefined,
  };
}

function parseCheck(value: unknown, expectedId: string): VisionCheckOutput | null {
  const obj = asRecord(value);
  if (!obj) return null;
  if (obj.check_id !== expectedId) return null;
  const rawIssues = Array.isArray(obj.issues) ? obj.issues : [];
  const issues = rawIssues
    .slice(0, 10)
    .map(parseIssue)
    .filter((issue): issue is VisionIssue => issue !== null);
  const confidenceRaw = typeof obj.confidence === 'number' && Number.isFinite(obj.confidence)
    ? obj.confidence
    : 0;
  return {
    checkId: expectedId,
    verdict: parseVerdict(obj.verdict),
    confidence: Math.min(1, Math.max(0, confidenceRaw)),
    issues,
    summary: typeof obj.summary === 'string' ? truncate(obj.summary.trim(), 500) : '',
  };
}

export function parseVisionResponse(content: string, expectedIds: string[]): VisionCheckOutput[] {
  const raw = extractJsonObject(content);
  const obj = asRecord(raw);
  if (!obj || !Array.isArray(obj.checks)) {
    throw new VisionParseError('缺少 checks 数组');
  }
  const results: VisionCheckOutput[] = [];
  for (const id of expectedIds) {
    const match = obj.checks.find((item) => asRecord(item)?.check_id === id);
    if (!match) {
      results.push({
        checkId: id,
        verdict: 'unknown',
        confidence: 0,
        issues: [],
        summary: '模型未返回该检查项',
      });
      continue;
    }
    const parsed = parseCheck(match, id);
    results.push(parsed ?? {
      checkId: id,
      verdict: 'unknown',
      confidence: 0,
      issues: [],
      summary: '模型返回的检查项结构不合法',
    });
  }
  return results;
}
