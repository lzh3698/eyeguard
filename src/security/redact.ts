import { createHash } from 'node:crypto';

const PRIVATE_KEY = /-----BEGIN (?:[A-Z0-9][A-Z0-9 ]* )?PRIVATE KEY(?: BLOCK)?-----[\s\S]*?(?:-----END (?:[A-Z0-9][A-Z0-9 ]* )?PRIVATE KEY(?: BLOCK)?-----|$)/g;
const JWT = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g;
const BEARER = /\b(Bearer|Basic)\s+[A-Za-z0-9+/_=.-]{12,}/gi;
const AWS = /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g;
const GITHUB = /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/g;
const PROVIDER_TOKEN = /\b(?:sk-(?:ant-)?[A-Za-z0-9_-]{16,}|glpat-[A-Za-z0-9_-]{16,}|xox[baprs]-[A-Za-z0-9-]{16,})\b/g;
const ASSIGNMENT = /((?:password|passwd|pwd|secret|token|api[_-]?key|access[_-]?key|authorization|client[_-]?secret|private[_-]?key|credentials?|session[_-]?id|cookie|set[_-]?cookie|jwt)\b\s*(?:\\?["'])?\s*[:=]\s*)(?:\\?"(?:\\.|[^"\\\r\n])*\\?"|\\?'(?:\\.|[^'\\\r\n])*\\?'|\\?"[^\r\n]*|\\?'[^\r\n]*|([^\r\n,"'}\]]+))/gi;
const URL_SECRET = /([?&](?:token|key|api_key|access_token|password|secret|sig|signature|session[_-]?id|sessionid|cookie|jwt)(?:\[\])?=)([^&#\s]+)/gi;
const URI_USERINFO = /\b([a-z][a-z0-9+.-]*:\/\/)([^/@\r\n]+)(@)/gi;
const SENSITIVE_HEADER = /^([ \t]*(?:authorization|proxy-authorization|cookie|set-cookie)[ \t]*:[ \t]*)[^\r\n]*/gim;
const AUTHORIZATION_ASSIGNMENT = /\b((?:authorization|proxy-authorization)\b\s*(?:\\?["'])?\s*[:=]\s*)(?:\\?"(?:\\.|[^"\\\r\n])*\\?"|\\?'(?:\\.|[^'\\\r\n])*\\?'|[^\r\n,;}\]]+)/gi;

const SENSITIVE_LINE_KEY = /^\s*(?:-\s+)?["']?([A-Za-z0-9_.-]+)["']?\s*:\s*[|>][+-]?\d*\s*(?:#.*)?$/;

/**
 * YAML 块标量（`password: |` 后跟缩进的多行内容）不是单行 key/value，
 * 只做正则替换会把块内容原样保留。这里按缩进把整块替换为占位符。
 */
function redactYamlBlockScalars(value: string): string {
  const lines = value.split(/\r?\n/);
  let blockIndent = -1;
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]!;
    if (blockIndent >= 0) {
      const trimmed = line.trim();
      if (trimmed === '') continue;
      const indent = line.length - line.trimStart().length;
      if (indent > blockIndent) {
        lines[index] = `${line.slice(0, indent)}<已脱敏>`;
        continue;
      }
      blockIndent = -1;
    }
    const match = SENSITIVE_LINE_KEY.exec(line);
    if (match && SENSITIVE_KEY.test(match[1]!)) {
      blockIndent = line.length - line.trimStart().length;
    }
  }
  return lines.join('\n');
}

export function redactText(value: string): string {
  return redactTextAtDepth(redactYamlBlockScalars(value), 0);
}

function redactTextAtDepth(value: string, depth: number): string {
  if (depth > 20) return '<已脱敏：嵌套过深>';
  const jsonRedacted = value.replace(/"(?:\\.|[^"\\\r\n])*"/g, (literal) => {
    try {
      const parsed: unknown = JSON.parse(literal);
      return typeof parsed === 'string' ? JSON.stringify(redactTextAtDepth(parsed, depth + 1)) : literal;
    } catch {
      return literal;
    }
  });
  return jsonRedacted
    .replace(PRIVATE_KEY, '<已脱敏：私钥>')
    .replace(JWT, '<已脱敏：JWT>')
    .replace(BEARER, '$1 <已脱敏>')
    .replace(AWS, '<已脱敏：访问密钥>')
    .replace(GITHUB, '<已脱敏：令牌>')
    .replace(PROVIDER_TOKEN, '<已脱敏：服务商令牌>')
    .replace(URL_SECRET, '$1<已脱敏>')
    .replace(SENSITIVE_HEADER, '$1<已脱敏>')
    .replace(AUTHORIZATION_ASSIGNMENT, '$1<已脱敏>')
    .replace(URI_USERINFO, '$1<已脱敏>$3')
    .replace(ASSIGNMENT, (_match, prefix: string) => `${prefix}<已脱敏>`);
}

const SENSITIVE_KEY = /(?:password|passwd|pwd|secret|token|api[_-]?key|access[_-]?key|authorization|client[_-]?secret|cookie|set-cookie|private[_-]?key|credentials?|session[_-]?id|jwt)/i;

export function redactObject(value: unknown, depth = 0): unknown {
  if (depth > 20) return '<已脱敏：嵌套过深>';
  if (typeof value === 'string') return redactText(value);
  if (Array.isArray(value)) return value.map((item) => redactObject(item, depth + 1));
  if (value && typeof value === 'object') {
    const result: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      result[key] = SENSITIVE_KEY.test(key) ? '<已脱敏>' : redactObject(item, depth + 1);
    }
    return result;
  }
  return value;
}

function stableFingerprintValue(value: unknown, depth = 0): string {
  if (depth > 20) return '"<已脱敏：嵌套过深>"';
  if (Array.isArray(value)) return `[${value.map((item) => stableFingerprintValue(item, depth + 1)).join(',')}]`;
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record).sort().map((key) => `${JSON.stringify(key)}:${stableFingerprintValue(record[key], depth + 1)}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'undefined';
}

function fingerprintValue(value: unknown): string {
  return createHash('sha256').update(stableFingerprintValue(value)).digest('hex');
}

function fingerprintPath(parent: string, key: string): string {
  const dynamicSecret = SENSITIVE_KEY.test(key)
    && (key.length > 40 || /^[A-Za-z0-9._~+/=-]{24,}$/.test(key));
  const displayKey = dynamicSecret ? '[REDACTED]' : key;
  return /^[A-Za-z_$][\w$]*$/.test(displayKey) ? `${parent}.${displayKey}` : `${parent}[${JSON.stringify(displayKey)}]`;
}

export function fingerprintRedactedValue(value: unknown): { hash: string; paths: Record<string, string> } {
  const paths: Record<string, string> = {};
  const visit = (item: unknown, pathName: string, depth: number, sensitive = false): void => {
    if (sensitive || depth > 20) {
      paths[pathName] = fingerprintValue(item);
      return;
    }
    if (Array.isArray(item)) {
      item.forEach((child, index) => visit(child, `${pathName}[${index}]`, depth + 1));
      return;
    }
    if (item && typeof item === 'object') {
      for (const [key, child] of Object.entries(item as Record<string, unknown>)) {
        visit(child, fingerprintPath(pathName, key), depth + 1, SENSITIVE_KEY.test(key));
      }
      return;
    }
    if (typeof item === 'string' && redactText(item) !== item) paths[pathName] = fingerprintValue(item);
  };
  visit(value, '$', 0);
  return { hash: fingerprintValue(value), paths };
}

export function redactHeaders(headers: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(headers).map(([key, value]) => [
    key,
    SENSITIVE_KEY.test(key) ? '<已脱敏>' : redactText(value),
  ]));
}

export function safeHostEnvironment(extra: Record<string, string> = {}): Record<string, string> {
  const result: Record<string, string> = {};
  for (const key of ['PATH', 'HOME', 'USERPROFILE', 'LANG', 'LC_ALL', 'TZ', 'SystemRoot', 'COMSPEC', 'PATHEXT']) {
    const value = process.env[key];
    if (value !== undefined) result[key] = value;
  }
  for (const [key, value] of Object.entries(extra)) {
    if (/^(?:PATH|HOME|USERPROFILE|LANG|LC_ALL|TZ|SystemRoot|COMSPEC|PATHEXT)$/i.test(key)) continue;
    result[key] = value;
  }
  return result;
}
