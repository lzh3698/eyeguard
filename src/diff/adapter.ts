import { createHash } from 'node:crypto';
import { readdir, realpath } from 'node:fs/promises';
import path from 'node:path';
import type {
  AdapterDiffChange,
  AdapterDiffItem,
  AdapterDiffKind,
  AdapterDiffReport,
  AdapterDiffStatus,
  AdapterDiffSummary,
  Config,
  EmbeddedFrameRecord,
  RunResult,
} from '../types.js';
import { fileExists, nowIso, readJson, safeSegment } from '../util.js';

const MAX_JSON_CHANGES = 200;
const MAX_JSON_DEPTH = 12;
const MAX_JSON_NODES = 5000;
const MAX_TEXT_LINES = 500;
const MAX_TEXT_CHANGES = 200;
const REDACTED = '[REDACTED]';
const SENSITIVE_KEY = /(authorization|cookie|token|password|passwd|secret|api[-_]?key|access[-_]?key|private[-_]?key|session)/i;
const SENSITIVE_KEY_CANDIDATE = /"((?:\\.|[^"\\])*)"|'((?:\\.|[^'\\])*)'|([A-Za-z][A-Za-z0-9_.-]*)/g;
const JWT = /\b[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g;

interface ApiArtifact {
  request?: { method?: string; url?: string };
  response?: {
    status?: number;
    headers?: Record<string, string>;
    body?: unknown;
    body_hash?: string;
    redacted_hashes?: Array<{ path: string; hash: string }>;
    text_truncated?: boolean;
  };
  error?: string | null;
}

interface CliArtifact {
  command?: string;
  exit_code?: number | null;
  signal?: string | null;
  changed_files?: string[];
  stdout?: string;
  stderr?: string;
  stdout_truncated?: boolean;
  stderr_truncated?: boolean;
  error?: string | null;
}

interface EvidenceItem {
  kind: AdapterDiffKind;
  key: string;
  scene: string;
  name: string;
  artifact: string;
  data?: unknown;
  error?: string;
}

interface DiffContext {
  changes: AdapterDiffChange[];
  truncated: boolean;
  nodes: number;
}

interface Comparison {
  beforeHash: string;
  afterHash: string;
  changes: AdapterDiffChange[];
  truncated: boolean;
}

function emptyContext(): DiffContext {
  return { changes: [], truncated: false, nodes: 0 };
}

function emptySummary(): AdapterDiffSummary {
  return {
    total: 0,
    same: 0,
    changed: 0,
    added: 0,
    removed: 0,
    noReference: 0,
    errors: 0,
    byKind: {
      api: { total: 0, changed: 0 },
      cli: { total: 0, changed: 0 },
      embedded: { total: 0, changed: 0 },
    },
  };
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record).sort().map((key) => `${JSON.stringify(key)}:${stableJson(record[key])}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'undefined';
}

function hashValue(value: unknown): string {
  return createHash('sha256').update(stableJson(value)).digest('hex');
}

function decodeKey(raw: string, quote: string): string {
  if (quote === '"') {
    try {
      return JSON.parse(`"${raw}"`) as string;
    } catch {
      return raw;
    }
  }
  return raw
    .replace(/\\u([0-9a-f]{4})/gi, (_, hex: string) => String.fromCharCode(Number.parseInt(hex, 16)))
    .replace(/\\x([0-9a-f]{2})/gi, (_, hex: string) => String.fromCharCode(Number.parseInt(hex, 16)))
    .replace(/\\([\\'])/g, '$1');
}

function assignmentValueEnd(text: string, start: number, keyIndent?: number): number {
  const first = text[start];
  if (first === '"' || first === "'") {
    for (let index = start + 1; index < text.length; index += 1) {
      if (text[index] === '\\') index += 1;
      else if (text[index] === first) return index + 1;
    }
    return text.length;
  }
  if ((first === '|' || first === '>')
    && /^[|>](?:[1-9][+-]?|[+-][1-9]?)?[ \t]*(?:#[^\r\n]*)?(?:\r?\n|$)/.test(text.slice(start))) {
    let cursor = start;
    while (cursor < text.length && text[cursor] !== '\n') cursor += 1;
    if (cursor === text.length) return cursor;
    cursor += 1;
    let blockIndent: number | undefined;
    while (cursor < text.length) {
      let lineEnd = cursor;
      while (lineEnd < text.length && text[lineEnd] !== '\n') lineEnd += 1;
      const line = text.slice(cursor, lineEnd);
      if (/^[ \t]*$/.test(line)) {
        cursor = lineEnd < text.length ? lineEnd + 1 : lineEnd;
        continue;
      }
      const indent = line.match(/^[ \t]*/)?.[0].length ?? 0;
      blockIndent ??= indent;
      if (indent < blockIndent) break;
      cursor = lineEnd < text.length ? lineEnd + 1 : lineEnd;
    }
    return cursor;
  }
  if (first === '[' || first === '{') {
    const stack: string[] = [];
    let quote = '';
    for (let index = start; index < text.length; index += 1) {
      const char = text[index]!;
      if (quote) {
        if (char === '\\') index += 1;
        else if (char === quote) quote = '';
        continue;
      }
      if (char === '"' || char === "'") quote = char;
      else if (char === '[' || char === '{') stack.push(char);
      else if (char === ']' || char === '}') {
        const open = stack.pop();
        if ((char === ']' && open !== '[') || (char === '}' && open !== '{')) return text.length;
        if (stack.length === 0) return index + 1;
      }
    }
    return text.length;
  }
  const sequence = first === '-' && /[ \t]/.test(text[start + 1] ?? '');
  let end = start;
  if (sequence) {
    while (end < text.length && text[end] !== '\n') end += 1;
  } else {
    while (end < text.length && !/[\s,;}\]]/.test(text[end]!)) end += 1;
  }
  if (keyIndent !== undefined) {
    let cursor = end;
    while (cursor < text.length) {
      let lineEnd = cursor;
      while (lineEnd < text.length && text[lineEnd] !== '\n') lineEnd += 1;
      const line = text.slice(cursor, lineEnd);
      if (/^[ \t]*$/.test(line)) {
        cursor = lineEnd < text.length ? lineEnd + 1 : lineEnd;
        end = cursor;
        continue;
      }
      const indent = line.match(/^[ \t]*/)?.[0].length ?? 0;
      const indentlessSequence = sequence && indent === keyIndent && /^[ \t]*-/.test(line);
      if (indent <= keyIndent && !indentlessSequence) break;
      cursor = lineEnd < text.length ? lineEnd + 1 : lineEnd;
      end = cursor;
    }
  }
  return end;
}

function redactAssignments(value: string): string {
  let output = '';
  let cursor = 0;
  const candidates = new RegExp(SENSITIVE_KEY_CANDIDATE.source, 'g');
  for (let match = candidates.exec(value); match; match = candidates.exec(value)) {
    if (match.index < cursor) continue;
    const quote = match[1] !== undefined ? '"' : match[2] !== undefined ? "'" : '';
    const key = decodeKey(match[1] ?? match[2] ?? match[3] ?? '', quote);
    if (quote) {
      const nested = redactAssignments(key);
      if (nested !== key) {
        const encoded = quote === '"'
          ? JSON.stringify(nested).slice(1, -1)
          : nested.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
        output += `${value.slice(cursor, match.index)}${quote}${encoded}${quote}`;
        cursor = match.index + match[0].length;
        continue;
      }
    }
    if (!SENSITIVE_KEY.test(key)) continue;
    const keyEnd = match.index + match[0].length;
    const keyLineStart = value.lastIndexOf('\n', keyEnd - 1) + 1;
    const keyIndent = value.slice(keyLineStart, keyEnd).match(/^[ \t]*/)?.[0].length ?? 0;
    let separator = keyEnd;
    if (!match[3]) {
      while (value[separator] === ']' || value[separator] === ')') separator += 1;
    }
    while (separator < value.length && /[ \t]/.test(value[separator]!)) separator += 1;
    let start = separator;
    if (value[separator] === ':' || value[separator] === '=') {
      start = separator + 1;
      while (start < value.length && /\s/.test(value[start]!)) start += 1;
      if (value[separator] === ':' && value[start] === '#') {
        const commentEnd = value.indexOf('\n', start);
        if (commentEnd < 0) continue;
        const nextStart = commentEnd + 1;
        const nextIndent = value.slice(nextStart).match(/^[ \t]*/)?.[0].length ?? 0;
        if (nextIndent <= keyIndent) continue;
        start = nextStart + nextIndent;
      }
    } else {
      const flag = match[3] !== undefined
        && (value.slice(Math.max(0, match.index - 2), match.index) === '--' || value[match.index - 1] === '-');
      if (!flag || separator === keyEnd) continue;
    }
    if (start >= value.length) continue;
    const end = assignmentValueEnd(value, start, value[separator] === ':' ? keyIndent : undefined);
    if (end <= start) continue;
    const secret = value.slice(start, end);
    const redacted = secret.split('\n').map((line) => line.length > 0 ? REDACTED : '').join('\n');
    output += value.slice(cursor, start) + redacted;
    cursor = end;
  }
  return output + value.slice(cursor);
}

function redactText(value: string): string {
  return value
    .replace(/\r\n/g, '\n')
    .replace(/\b(Bearer|Basic)(\s+)[A-Za-z0-9._~+/=-]+/gi, (_, prefix: string, space: string) => `${prefix}${space}${REDACTED}`)
    .replace(JWT, REDACTED);
}

interface Preview {
  text: string;
  truncated: boolean;
}

function preview(value: string, max = 320): Preview {
  if (value.length <= max) return { text: value, truncated: false };
  const suffix = `…${hashValue(value).slice(0, 12)}`;
  return { text: `${value.slice(0, max - suffix.length)}${suffix}`, truncated: true };
}

function safeTextPreview(value: string): Preview {
  return preview(redactAssignments(redactText(value)), 320);
}

function safeText(value: string): string {
  return safeTextPreview(value).text;
}

function redactJson(value: unknown, key?: string): unknown {
  if (key && SENSITIVE_KEY.test(key)) return REDACTED;
  if (Array.isArray(value)) return value.map((item) => redactJson(item));
  if (value && typeof value === 'object') {
    const output: Record<string, unknown> = {};
    for (const [childKey, childValue] of Object.entries(value as Record<string, unknown>)) {
      output[childKey] = redactJson(childValue, childKey);
    }
    return output;
  }
  return typeof value === 'string' ? safeText(value) : value;
}

function safeValue(value: unknown, key?: string): Preview {
  if (key && SENSITIVE_KEY.test(key)) return { text: REDACTED, truncated: false };
  if (value === undefined) return { text: 'undefined', truncated: false };
  if (typeof value === 'string') return safeTextPreview(value);
  try {
    return preview(JSON.stringify(redactJson(value)) ?? String(value), 320);
  } catch {
    return { text: REDACTED, truncated: false };
  }
}

function pathKey(pathName: string): string | undefined {
  return pathName.match(/\.([^.[\]]+)$/)?.[1]
    ?? pathName.match(/\["([^"]+)"\]$/)?.[1];
}

function addChange(
  context: DiffContext,
  pathName: string,
  kind: AdapterDiffChange['kind'],
  before?: unknown,
  after?: unknown,
  sensitive = false,
): void {
  if (context.changes.length >= MAX_JSON_CHANGES) {
    context.truncated = true;
    return;
  }
  const key = sensitive ? 'token' : pathKey(pathName);
  const beforePreview = kind !== 'added' ? safeValue(before, key) : undefined;
  const afterPreview = kind !== 'removed' ? safeValue(after, key) : undefined;
  context.truncated ||= beforePreview?.truncated === true || afterPreview?.truncated === true;
  context.changes.push({
    path: pathName,
    kind,
    ...(beforePreview ? { before: beforePreview.text } : {}),
    ...(afterPreview ? { after: afterPreview.text } : {}),
  });
}

function childPath(parent: string, key: string): string {
  const dynamicSecret = SENSITIVE_KEY.test(key)
    && (key.length > 40 || /^[A-Za-z0-9._~+/=-]{24,}$/.test(key));
  const displayKey = dynamicSecret ? '[REDACTED]' : key;
  return /^[A-Za-z_$][\w$]*$/.test(displayKey) ? `${parent}.${displayKey}` : `${parent}[${JSON.stringify(displayKey)}]`;
}

function diffJson(before: unknown, after: unknown): { changes: AdapterDiffChange[]; truncated: boolean } {
  const context = emptyContext();
  walkJson(before, after, '$', 0, context);
  return { changes: context.changes, truncated: context.truncated };
}

function walkJson(
  before: unknown,
  after: unknown,
  pathName: string,
  depth: number,
  context: DiffContext,
  sensitive = false,
): void {
  context.nodes += 1;
  if (context.nodes > MAX_JSON_NODES) {
    context.truncated = true;
    return;
  }
  if (before === after) return;
  const key = pathKey(pathName);
  const redacted = sensitive || (key !== undefined && SENSITIVE_KEY.test(key));
  if (depth > MAX_JSON_DEPTH) {
    addChange(context, pathName, 'changed', before, after, redacted);
    context.truncated = true;
    return;
  }
  if (Array.isArray(before) && Array.isArray(after)) {
    const length = Math.max(before.length, after.length);
    for (let index = 0; index < length; index += 1) {
      const itemPath = `${pathName}[${index}]`;
      if (index >= before.length) addChange(context, itemPath, 'added', undefined, after[index], redacted);
      else if (index >= after.length) addChange(context, itemPath, 'removed', before[index], undefined, redacted);
      else walkJson(before[index], after[index], itemPath, depth + 1, context, redacted);
    }
    return;
  }
  if (isRecord(before) && isRecord(after)) {
    const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])].sort();
    for (const childKey of keys) {
      const itemPath = childPath(pathName, childKey);
      const hadBefore = Object.prototype.hasOwnProperty.call(before, childKey);
      const hasAfter = Object.prototype.hasOwnProperty.call(after, childKey);
      const childSensitive = redacted || SENSITIVE_KEY.test(childKey);
      if (!hadBefore) addChange(context, itemPath, 'added', undefined, after[childKey], childSensitive);
      else if (!hasAfter) addChange(context, itemPath, 'removed', before[childKey], undefined, childSensitive);
      else walkJson(before[childKey], after[childKey], itemPath, depth + 1, context, childSensitive);
    }
    return;
  }
  addChange(context, pathName, 'changed', before, after, redacted);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function normalizeJsonLineEndings<T>(value: T): T {
  if (typeof value === 'string') return value.replace(/\r\n/g, '\n') as T;
  if (Array.isArray(value)) return value.map((item) => normalizeJsonLineEndings(item)) as T;
  if (isRecord(value)) {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, normalizeJsonLineEndings(item)])) as T;
  }
  return value;
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

function isApiArtifact(value: unknown): value is ApiArtifact {
  if (!isRecord(value)) return false;
  if (value.error !== undefined && value.error !== null && typeof value.error !== 'string') return false;
  if (value.response === undefined) return typeof value.error === 'string';
  if (!isRecord(value.response) || typeof value.response.status !== 'number') return false;
  const headers = value.response.headers;
  if (headers !== undefined && (!isRecord(headers) || Object.values(headers).some((item) => typeof item !== 'string'))) {
    return false;
  }
  if (!Object.prototype.hasOwnProperty.call(value.response, 'body') && typeof value.error !== 'string') return false;
  if (value.response.body_hash !== undefined && typeof value.response.body_hash !== 'string') return false;
  if (value.response.redacted_hashes !== undefined && (!Array.isArray(value.response.redacted_hashes)
    || value.response.redacted_hashes.some((item) => !isRecord(item) || typeof item.path !== 'string' || typeof item.hash !== 'string'))) {
    return false;
  }
  return value.response.text_truncated === undefined || typeof value.response.text_truncated === 'boolean';
}

function isCliArtifact(value: unknown): value is CliArtifact {
  if (!isRecord(value) || typeof value.command !== 'string') return false;
  if (value.exit_code !== null && typeof value.exit_code !== 'number') return false;
  if (value.signal !== undefined && value.signal !== null && typeof value.signal !== 'string') return false;
  if (!isStringArray(value.changed_files) || typeof value.stdout !== 'string' || typeof value.stderr !== 'string') {
    return false;
  }
  if (value.error !== undefined && value.error !== null && typeof value.error !== 'string') return false;
  return (value.stdout_truncated === undefined || typeof value.stdout_truncated === 'boolean')
    && (value.stderr_truncated === undefined || typeof value.stderr_truncated === 'boolean');
}

function isEmbeddedArtifact(value: unknown): value is Partial<EmbeddedFrameRecord> {
  if (!isRecord(value) || typeof value.sent !== 'string') return false;
  if (value.response !== undefined && value.response !== null && typeof value.response !== 'string') return false;
  if (!['ok', 'mismatch', 'timeout', 'error'].includes(String(value.status))) return false;
  return value.error === undefined || value.error === null || typeof value.error === 'string';
}

function isEvidenceList(value: unknown): boolean {
  return Array.isArray(value) && value.every((item) => isRecord(item)
    && typeof item.name === 'string'
    && typeof item.artifact === 'string');
}

function isSceneList(value: unknown): value is RunResult['scenes'] {
  return Array.isArray(value) && value.every((scene) => {
    if (!isRecord(scene) || typeof scene.name !== 'string') return false;
    if (scene.requests !== undefined && !isEvidenceList(scene.requests)) return false;
    if (scene.executions !== undefined && !isEvidenceList(scene.executions)) return false;
    if (scene.embedded === undefined) return true;
    return isRecord(scene.embedded)
      && (scene.embedded.frames === undefined || isEvidenceList(scene.embedded.frames));
  });
}

interface TextOperation {
  kind: 'same' | 'added' | 'removed';
  line: string;
  lineNumber: number;
}

function diffText(before: string, after: string, pathName: string): { changes: AdapterDiffChange[]; truncated: boolean } {
  if (before === after) return { changes: [], truncated: false };
  const left = before.replace(/\r\n/g, '\n').split('\n');
  const right = after.replace(/\r\n/g, '\n').split('\n');
  const safeLeft = redactAssignments(redactText(before)).split('\n');
  const safeRight = redactAssignments(redactText(after)).split('\n');
  if (left.length > MAX_TEXT_LINES || right.length > MAX_TEXT_LINES) {
    return {
      changes: [{
        path: pathName,
        kind: 'changed',
        before: safeText(before.slice(0, 4000)),
        after: safeText(after.slice(0, 4000)),
      }],
      truncated: true,
    };
  }

  const matrix = Array.from({ length: left.length + 1 }, () => new Uint16Array(right.length + 1));
  for (let i = left.length - 1; i >= 0; i -= 1) {
    for (let j = right.length - 1; j >= 0; j -= 1) {
      matrix[i]![j] = left[i] === right[j]
        ? matrix[i + 1]![j + 1]! + 1
        : Math.max(matrix[i + 1]![j]!, matrix[i]![j + 1]!);
    }
  }

  const operations: TextOperation[] = [];
  let i = 0;
  let j = 0;
  while (i < left.length || j < right.length) {
    if (i < left.length && j < right.length && left[i] === right[j]) {
      operations.push({ kind: 'same', line: left[i]!, lineNumber: i + 1 });
      i += 1;
      j += 1;
    } else if (i < left.length && (j >= right.length || matrix[i + 1]![j]! >= matrix[i]![j + 1]!)) {
      operations.push({ kind: 'removed', line: left[i]!, lineNumber: i + 1 });
      i += 1;
    } else {
      operations.push({ kind: 'added', line: right[j]!, lineNumber: j + 1 });
      j += 1;
    }
  }

  const changes: AdapterDiffChange[] = [];
  let truncated = false;
  let limitReached = false;
  const pushChange = (change: AdapterDiffChange): boolean => {
    if (changes.length >= MAX_TEXT_CHANGES) {
      truncated = true;
      limitReached = true;
      return false;
    }
    changes.push(change);
    return true;
  };
  const pushLineChange = (
    linePath: string,
    kind: AdapterDiffChange['kind'],
    beforeLine?: string,
    afterLine?: string,
  ): boolean => {
    const beforePreview = kind !== 'added' ? preview(beforeLine ?? '', 320) : undefined;
    const afterPreview = kind !== 'removed' ? preview(afterLine ?? '', 320) : undefined;
    truncated ||= beforePreview?.truncated === true || afterPreview?.truncated === true;
    return pushChange({
      path: linePath,
      kind,
      ...(beforePreview ? { before: beforePreview.text } : {}),
      ...(afterPreview ? { after: afterPreview.text } : {}),
    });
  };
  for (let index = 0; index < operations.length; index += 1) {
    const operation = operations[index]!;
    if (operation.kind === 'same') continue;
    if (operation.kind === 'removed') {
      let addedStart = index + 1;
      while (operations[addedStart]?.kind === 'removed') addedStart += 1;
      if (operations[addedStart]?.kind === 'added') {
        let addedEnd = addedStart;
        while (operations[addedEnd]?.kind === 'added') addedEnd += 1;
        const paired = Math.min(addedStart - index, addedEnd - addedStart);
        for (let offset = 0; offset < paired; offset += 1) {
          const removed = operations[index + offset]!;
          const added = operations[addedStart + offset]!;
          if (!pushLineChange(
            `${pathName}:line ${removed.lineNumber}`,
            'changed',
            safeLeft[removed.lineNumber - 1] ?? '',
            safeRight[added.lineNumber - 1] ?? '',
          )) break;
        }
        if (limitReached) break;
        for (let removedIndex = index + paired; removedIndex < addedStart; removedIndex += 1) {
          const removed = operations[removedIndex]!;
          if (!pushLineChange(
            `${pathName}:line ${removed.lineNumber}`,
            'removed',
            safeLeft[removed.lineNumber - 1] ?? '',
          )) break;
        }
        if (limitReached) break;
        for (let addedIndex = addedStart + paired; addedIndex < addedEnd; addedIndex += 1) {
          const added = operations[addedIndex]!;
          if (!pushLineChange(
            `${pathName}:line ${added.lineNumber}`,
            'added',
            undefined,
            safeRight[added.lineNumber - 1] ?? '',
          )) break;
        }
        if (limitReached) break;
        index = addedEnd - 1;
        continue;
      }
    }
    if (!pushLineChange(
      `${pathName}:line ${operation.lineNumber}`,
      operation.kind,
      operation.kind === 'removed' ? safeLeft[operation.lineNumber - 1] ?? '' : undefined,
      operation.kind === 'added' ? safeRight[operation.lineNumber - 1] ?? '' : undefined,
    )) break;
  }
  return { changes, truncated };
}

function normalizeApi(data: unknown): Record<string, unknown> {
  const artifact = (data ?? {}) as ApiArtifact;
  const headers = artifact.response?.headers ?? {};
  const contentType = Object.entries(headers).find(([key]) => key.toLowerCase() === 'content-type')?.[1];
  const result: Record<string, unknown> = {
    status: artifact.response?.status,
    contentType,
    body: typeof artifact.response?.body === 'string'
      ? artifact.response.body.replace(/\r\n/g, '\n')
      : normalizeJsonLineEndings(artifact.response?.body),
    truncated: artifact.response?.text_truncated === true,
    error: artifact.error ?? undefined,
  };
  if (typeof artifact.response?.body_hash === 'string') result.bodyHash = artifact.response.body_hash;
  if (artifact.response?.redacted_hashes?.length) {
    result.redactedHashes = Object.fromEntries(artifact.response.redacted_hashes.map((item) => [item.path, item.hash]));
  }
  return result;
}

function apiContentHash(value: Record<string, unknown>): string {
  const content = { ...value };
  delete content.bodyHash;
  delete content.redactedHashes;
  return hashValue(content);
}

function compareApi(beforeData: unknown, afterData: unknown): Comparison {
  const before = normalizeApi(beforeData);
  const after = normalizeApi(afterData);
  const context = emptyContext();
  if (before.status !== after.status) addChange(context, '$.status', 'changed', before.status, after.status);
  if (before.contentType !== after.contentType) {
    addChange(context, '$.headers.content-type', 'changed', before.contentType, after.contentType);
  }
  if (before.error !== after.error) addChange(context, '$.error', 'changed', before.error, after.error);
  if (typeof before.body === 'string' && typeof after.body === 'string') {
    const text = diffText(before.body, after.body, '$.body');
    context.changes.push(...text.changes);
    context.truncated ||= text.truncated;
  } else if (typeof before.body !== 'string' && typeof after.body !== 'string') {
    const json = diffJson(before.body, after.body);
    context.changes.push(...json.changes);
    context.truncated ||= json.truncated;
  } else {
    addChange(context, '$.body', 'changed', before.body, after.body);
  }
  const beforeRedacted = (before.redactedHashes ?? {}) as Record<string, string>;
  const afterRedacted = (after.redactedHashes ?? {}) as Record<string, string>;
  for (const pathName of [...new Set([...Object.keys(beforeRedacted), ...Object.keys(afterRedacted)])].sort()) {
    if (typeof beforeRedacted[pathName] === 'string'
      && typeof afterRedacted[pathName] === 'string'
      && beforeRedacted[pathName] !== afterRedacted[pathName]) {
      addChange(context, pathName, 'changed', REDACTED, REDACTED, true);
    }
  }
  if (before.bodyHash && after.bodyHash && before.bodyHash !== after.bodyHash && context.changes.length === 0) {
    addChange(context, '$.body', 'changed', REDACTED, REDACTED, true);
  }
  context.truncated ||= before.truncated === true || after.truncated === true;
  return { beforeHash: apiContentHash(before), afterHash: apiContentHash(after), changes: context.changes, truncated: context.truncated };
}

function normalizeCli(data: unknown): Record<string, unknown> {
  const artifact = (data ?? {}) as CliArtifact;
  return {
    command: artifact.command ?? '',
    exitCode: artifact.exit_code ?? null,
    signal: artifact.signal ?? null,
    changedFiles: [...(artifact.changed_files ?? [])].sort(),
    stdout: (artifact.stdout ?? '').replace(/\r\n/g, '\n'),
    stderr: (artifact.stderr ?? '').replace(/\r\n/g, '\n'),
    stdoutTruncated: artifact.stdout_truncated === true,
    stderrTruncated: artifact.stderr_truncated === true,
    error: artifact.error ?? undefined,
  };
}

function compareCli(beforeData: unknown, afterData: unknown): Comparison {
  const before = normalizeCli(beforeData);
  const after = normalizeCli(afterData);
  const context = emptyContext();
  for (const key of ['command', 'exitCode', 'signal', 'error'] as const) {
    if (before[key] !== after[key]) addChange(context, `$.${key}`, 'changed', before[key], after[key]);
  }
  const beforeFiles = before.changedFiles as string[];
  const afterFiles = after.changedFiles as string[];
  for (const file of afterFiles.filter((item) => !beforeFiles.includes(item))) {
    addChange(context, '$.changedFiles', 'added', undefined, file);
  }
  for (const file of beforeFiles.filter((item) => !afterFiles.includes(item))) {
    addChange(context, '$.changedFiles', 'removed', file, undefined);
  }
  for (const key of ['stdout', 'stderr'] as const) {
    const text = diffText(String(before[key] ?? ''), String(after[key] ?? ''), `$.${key}`);
    context.changes.push(...text.changes);
    context.truncated ||= text.truncated;
  }
  context.truncated ||= before.stdoutTruncated === true || after.stdoutTruncated === true
    || before.stderrTruncated === true || after.stderrTruncated === true;
  return { beforeHash: hashValue(before), afterHash: hashValue(after), changes: context.changes, truncated: context.truncated };
}

function normalizeEmbedded(data: unknown): Record<string, unknown> {
  const frame = (data ?? {}) as Partial<EmbeddedFrameRecord>;
  return {
    sent: (frame.sent ?? '').replace(/\r\n/g, '\n'),
    response: (frame.response ?? '').replace(/\r\n/g, '\n'),
    expectation: normalizeJsonLineEndings(frame.expectation),
    status: frame.status,
    error: frame.error ?? null,
  };
}

function compareEmbedded(beforeData: unknown, afterData: unknown): Comparison {
  const before = normalizeEmbedded(beforeData);
  const after = normalizeEmbedded(afterData);
  const context = emptyContext();
  for (const key of ['sent', 'response'] as const) {
    const text = diffText(String(before[key] ?? ''), String(after[key] ?? ''), `$.${key}`);
    context.changes.push(...text.changes);
    context.truncated ||= text.truncated;
  }
  const expectation = diffJson(before.expectation, after.expectation);
  context.changes.push(...expectation.changes);
  context.truncated ||= expectation.truncated;
  for (const key of ['status', 'error'] as const) {
    if (before[key] !== after[key]) addChange(context, `$.${key}`, 'changed', before[key], after[key]);
  }
  return { beforeHash: hashValue(before), afterHash: hashValue(after), changes: context.changes, truncated: context.truncated };
}

function compareEvidence(kind: AdapterDiffKind, before: unknown, after: unknown): Comparison {
  if (kind === 'api') return compareApi(before, after);
  if (kind === 'cli') return compareCli(before, after);
  return compareEmbedded(before, after);
}

function assertInsideRunDir(runDir: string, target: string): void {
  const relative = path.relative(runDir, target);
  if (relative === '') return;
  if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new Error('证据路径越出运行目录');
  }
}

async function resolveArtifact(runDir: string, artifact: string): Promise<string> {
  const resolved = path.resolve(runDir, artifact);
  assertInsideRunDir(runDir, resolved);
  const canonicalRunDir = await realpath(runDir);
  const canonicalArtifact = await realpath(resolved);
  assertInsideRunDir(canonicalRunDir, canonicalArtifact);
  return canonicalArtifact;
}

function makeKey(kind: AdapterDiffKind, scene: string, name: string, seen: Map<string, number>): string {
  const base = `${kind}|${scene}|${name}`;
  const occurrence = seen.get(base) ?? 0;
  seen.set(base, occurrence + 1);
  return `${base}|${occurrence}`;
}

function evidenceReadError(error: unknown, label: string): string {
  if (error instanceof Error && error.message === '证据路径越出运行目录') {
    return `${label}读取失败：证据路径越出运行目录`;
  }
  if (error instanceof SyntaxError) return `${label}读取失败：不是有效 JSON`;
  if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return `${label}读取失败：文件不存在`;
  return `${label}读取失败`;
}

async function loadEvidence(item: EvidenceItem, runDir: string): Promise<void> {
  const label = item.kind === 'api' ? '请求' : item.kind === 'cli' ? '执行' : '协议帧';
  try {
    const artifact = await resolveArtifact(runDir, item.artifact);
    const data = await readJson<unknown>(artifact);
    const valid = item.kind === 'api' ? isApiArtifact(data)
      : item.kind === 'cli' ? isCliArtifact(data)
        : isEmbeddedArtifact(data);
    if (!valid) {
      item.error = `${label}证据结构无效`;
      return;
    }
    item.data = data;
  } catch (error) {
    item.error = evidenceReadError(error, label);
  }
}

async function collectEvidence(scenes: RunResult['scenes'], runDir: string): Promise<EvidenceItem[]> {
  const items: EvidenceItem[] = [];
  const seen = new Map<string, number>();
  for (const scene of scenes) {
    for (const request of scene.requests ?? []) {
      const item: EvidenceItem = {
        kind: 'api',
        key: makeKey('api', scene.name, request.name, seen),
        scene: scene.name,
        name: request.name,
        artifact: request.artifact,
      };
      await loadEvidence(item, runDir);
      items.push(item);
    }
    for (const execution of scene.executions ?? []) {
      const item: EvidenceItem = {
        kind: 'cli',
        key: makeKey('cli', scene.name, execution.name, seen),
        scene: scene.name,
        name: execution.name,
        artifact: execution.artifact,
      };
      await loadEvidence(item, runDir);
      items.push(item);
    }
    for (const frame of scene.embedded?.frames ?? []) {
      const item: EvidenceItem = {
        kind: 'embedded',
        key: makeKey('embedded', scene.name, frame.name, seen),
        scene: scene.name,
        name: frame.name,
        artifact: frame.artifact,
      };
      await loadEvidence(item, runDir);
      items.push(item);
    }
  }
  return items;
}

async function findPreviousRun(
  config: Config,
  current: { runId: string; project: string; type: RunResult['type']; createdAt: string },
): Promise<{ result: RunResult; runDir: string } | undefined> {
  const runsDir = path.resolve(config.configDir, '.eyeguard', 'runs');
  if (!(await fileExists(runsDir))) return undefined;
  const entries = await readdir(runsDir, { withFileTypes: true });
  const directories = entries.filter((entry) => entry.isDirectory());
  const loadCandidate = async (entry: (typeof directories)[number]): Promise<{ result: RunResult; runDir: string } | undefined> => {
    try {
      const runDir = path.join(runsDir, entry.name);
      const result = await readJson<RunResult>(path.join(runDir, 'result.json'));
      if (
        !result
        || typeof result.runId !== 'string'
        || typeof result.project !== 'string'
        || typeof result.type !== 'string'
        || typeof result.createdAt !== 'string'
        || !Number.isFinite(Date.parse(result.createdAt))
        || !isSceneList(result.scenes)
      ) return undefined;
      if (result.runId === current.runId || result.project !== current.project || result.type !== current.type) return undefined;
      if (result.createdAt > current.createdAt) return undefined;
      return { result, runDir };
    } catch {
      return undefined;
    }
  };

  if (directories.every((entry) => /^.+-\d{8}-\d{6}-[0-9a-f]{4}$/.test(entry.name))) {
    const prefix = `${safeSegment(current.project)}-`;
    const ordered = directories
      .filter((entry) => entry.name.startsWith(prefix))
      .sort((a, b) => b.name.localeCompare(a.name));
    for (let index = 0; index < ordered.length; index += 1) {
      const entry = ordered[index]!;
      const candidate = await loadCandidate(entry);
      if (!candidate) continue;
      const stamp = entry.name.slice(prefix.length, prefix.length + 15);
      let latest = candidate;
      for (let next = index + 1; next < ordered.length; next += 1) {
        const otherEntry = ordered[next]!;
        if (otherEntry.name.slice(prefix.length, prefix.length + 15) !== stamp) break;
        const other = await loadCandidate(otherEntry);
        if (other && (other.result.createdAt > latest.result.createdAt
          || (other.result.createdAt === latest.result.createdAt && other.result.runId > latest.result.runId))) {
          latest = other;
        }
      }
      return latest;
    }
    return undefined;
  }

  let latest: { result: RunResult; runDir: string } | undefined;
  for (const entry of directories) {
    const candidate = await loadCandidate(entry);
    if (candidate && (!latest || candidate.result.createdAt > latest.result.createdAt
      || (candidate.result.createdAt === latest.result.createdAt && candidate.result.runId > latest.result.runId))) {
      latest = candidate;
    }
  }
  return latest;
}

function itemHash(item: EvidenceItem): string | undefined {
  if (item.error) return undefined;
  if (item.kind === 'api') return apiContentHash(normalizeApi(item.data));
  if (item.kind === 'cli') return hashValue(normalizeCli(item.data));
  return hashValue(normalizeEmbedded(item.data));
}

function compareItems(before: EvidenceItem, after: EvidenceItem): AdapterDiffItem {
  if (before.error || after.error) {
    return {
      kind: after.kind,
      key: after.key,
      scene: after.scene,
      name: after.name,
      status: 'error',
      beforeHash: itemHash(before),
      afterHash: itemHash(after),
      beforeArtifact: before.artifact,
      afterArtifact: after.artifact,
      changes: [],
      truncated: false,
      error: before.error ?? after.error,
    };
  }
  const comparison = compareEvidence(after.kind, before.data, after.data);
  return {
    kind: after.kind,
    key: after.key,
    scene: after.scene,
    name: after.name,
    status: comparison.beforeHash === comparison.afterHash && comparison.changes.length === 0 ? 'same' : 'changed',
    beforeHash: comparison.beforeHash,
    afterHash: comparison.afterHash,
    beforeArtifact: before.artifact,
    afterArtifact: after.artifact,
    changes: comparison.changes,
    truncated: comparison.truncated,
  };
}

function summarize(items: AdapterDiffItem[]): AdapterDiffSummary {
  const summary = emptySummary();
  for (const item of items) {
    summary.total += 1;
    summary.byKind[item.kind].total += 1;
    if (item.status === 'same') summary.same += 1;
    else if (item.status === 'changed') {
      summary.changed += 1;
      summary.byKind[item.kind].changed += 1;
    } else if (item.status === 'added') summary.added += 1;
    else if (item.status === 'removed') summary.removed += 1;
    else if (item.status === 'no_reference') summary.noReference += 1;
    else summary.errors += 1;
  }
  return summary;
}

export async function buildAdapterDiffReport(
  config: Config,
  current: { runId: string; project: string; type: RunResult['type']; createdAt: string; scenes: RunResult['scenes'] },
  runDir: string,
): Promise<AdapterDiffReport | undefined> {
  const currentItems = await collectEvidence(current.scenes, runDir);
  const previous = await findPreviousRun(config, current);
  const items: AdapterDiffItem[] = [];
  if (!previous) {
    for (const item of currentItems) {
      items.push({
        kind: item.kind,
        key: item.key,
        scene: item.scene,
        name: item.name,
        status: item.error ? 'error' : 'no_reference',
        afterHash: itemHash(item),
        afterArtifact: item.artifact,
        changes: [],
        truncated: false,
        ...(item.error ? { error: item.error } : {}),
      });
    }
  } else {
    const previousItems = await collectEvidence(previous.result.scenes, previous.runDir);
    const previousByKey = new Map(previousItems.map((item) => [item.key, item]));
    const consumed = new Set<string>();
    for (const item of currentItems) {
      const before = previousByKey.get(item.key);
      if (!before) {
        items.push({
          kind: item.kind,
          key: item.key,
          scene: item.scene,
          name: item.name,
          status: item.error ? 'error' : 'added',
          afterHash: itemHash(item),
          afterArtifact: item.artifact,
          changes: [],
          truncated: false,
          ...(item.error ? { error: item.error } : {}),
        });
        continue;
      }
      consumed.add(before.key);
      items.push(compareItems(before, item));
    }
    for (const item of previousItems) {
      if (consumed.has(item.key)) continue;
      items.push({
        kind: item.kind,
        key: item.key,
        scene: item.scene,
        name: item.name,
        status: item.error ? 'error' : 'removed',
        beforeHash: itemHash(item),
        beforeArtifact: item.artifact,
        changes: [],
        truncated: false,
        ...(item.error ? { error: item.error } : {}),
      });
    }
  }
  return {
    schema: 'eyeguard.adapter-diff/1',
    runId: current.runId,
    project: current.project,
    type: current.type,
    generatedAt: nowIso(),
    reference: previous
      ? { status: 'previous_run', runId: previous.result.runId, createdAt: previous.result.createdAt }
      : { status: 'none' },
    verdictImpact: 'none',
    summary: summarize(items),
    items,
  };
}

export function serializeAdapterDiffReport(report: AdapterDiffReport): Record<string, unknown> {
  return {
    schema_version: report.schema,
    run_id: report.runId,
    project: report.project,
    type: report.type,
    generated_at: report.generatedAt,
    reference: {
      status: report.reference.status,
      run_id: report.reference.runId ?? null,
      created_at: report.reference.createdAt ?? null,
    },
    verdict_impact: report.verdictImpact,
    summary: {
      total: report.summary.total,
      same: report.summary.same,
      changed: report.summary.changed,
      added: report.summary.added,
      removed: report.summary.removed,
      no_reference: report.summary.noReference,
      errors: report.summary.errors,
      by_kind: report.summary.byKind,
    },
    items: report.items.map((item) => ({
      kind: item.kind,
      key: item.key,
      scene: item.scene,
      name: item.name,
      status: item.status,
      before_hash: item.beforeHash ?? null,
      after_hash: item.afterHash ?? null,
      before_artifact: item.beforeArtifact ?? null,
      after_artifact: item.afterArtifact ?? null,
      changes: item.changes,
      truncated: item.truncated,
      error: item.error ?? null,
    })),
  };
}

export function adapterDiffKindLabel(kind: AdapterDiffKind): string {
  return { api: 'API', cli: 'CLI', embedded: '协议帧' }[kind];
}

export function adapterDiffStatusLabel(status: AdapterDiffStatus): string {
  return {
    same: '相同',
    changed: '有变化',
    added: '新增',
    removed: '移除',
    no_reference: '无参考',
    error: '读取失败',
  }[status];
}
