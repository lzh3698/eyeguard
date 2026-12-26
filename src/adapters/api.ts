import path from 'node:path';
import type { ApiRequestAction, ApiRequestRecord, Config } from '../types.js';
import { ensureDir, nowIso, relativeTo, safeSegment, truncate, writeJson } from '../util.js';
import { fingerprintRedactedValue, redactHeaders, redactObject, redactText } from '../security/redact.js';

const MAX_BODY_BYTES = 512 * 1024;
const PREVIEW_CHARS = 600;

export interface ApiRequestOutcome {
  record: ApiRequestRecord;
  status?: number;
  headers: Record<string, string>;
  body: unknown;
  text: string;
  latencyMs: number;
  error?: string;
}

export function describeApiRequest(action: ApiRequestAction): string {
  return `request ${action.method} ${action.url}`;
}

async function readCappedBody(response: Response): Promise<{ text: string; truncated: boolean }> {
  if (!response.body) return { text: '', truncated: false };
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  let truncated = false;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (total + value.byteLength > MAX_BODY_BYTES) {
      const remaining = MAX_BODY_BYTES - total;
      if (remaining > 0) chunks.push(value.subarray(0, remaining));
      truncated = true;
      await reader.cancel().catch(() => undefined);
      break;
    }
    chunks.push(value);
    total += value.byteLength;
  }
  const buffer = Buffer.concat(chunks.map((chunk) => Buffer.from(chunk)));
  return { text: buffer.toString('utf8'), truncated };
}

function normalizeHeaders(input: Record<string, string>): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(input)) result[key.toLowerCase()] = value;
  return result;
}

function parseBody(text: string, contentType: string): unknown {
  if (text === '') return '';
  if (contentType.includes('json') || /^\s*[[{]/.test(text)) {
    try {
      return JSON.parse(text) as unknown;
    } catch {
      return text;
    }
  }
  return text;
}

function previewBody(body: unknown): string {
  try {
    return truncate(typeof body === 'string' ? body : JSON.stringify(body), PREVIEW_CHARS);
  } catch {
    return truncate(String(body), PREVIEW_CHARS);
  }
}

export async function executeApiRequest(
  config: Config,
  action: ApiRequestAction,
  options: { sceneName: string; sceneDir: string; runDir: string; index: number },
): Promise<ApiRequestOutcome> {
  const name = safeSegment(action.name ?? `${action.method.toLowerCase()}-${options.index}`);
  const base = config.api.baseUrl ?? config.baseUrl;
  let url: string;
  try {
    url = base
      ? new URL(action.url, base.endsWith('/') ? base : `${base}/`).toString()
      : new URL(action.url).toString();
  } catch {
    throw new Error(`无法解析请求 URL：${action.url}`);
  }

  const headers = normalizeHeaders({ ...config.api.headers, ...(action.headers ?? {}) });
  let body: string | undefined;
  if (action.json !== undefined) {
    body = JSON.stringify(action.json);
    if (!('content-type' in headers)) headers['content-type'] = 'application/json';
  } else if (action.body !== undefined) {
    body = action.body;
  }
  if (action.method === 'GET' || action.method === 'HEAD') body = undefined;

  const timeoutMs = action.timeoutMs ?? config.api.timeoutMs;
  const artifactAbs = path.join(
    options.sceneDir,
    'requests',
    `${String(options.index).padStart(2, '0')}-${name}.json`,
  );
  await ensureDir(path.dirname(artifactAbs));
  const capturedAt = nowIso();
  const started = Date.now();

  let response: Response;
  try {
    response = await fetch(url, {
      method: action.method,
      headers,
      body,
      signal: AbortSignal.timeout(timeoutMs),
      redirect: config.security.enabled ? 'error' : 'follow',
    });
  } catch (error) {
    const rawMessage = (error as Error).message ?? String(error);
    const timedOut = (error as Error).name === 'TimeoutError' || /aborted due to timeout|请求超时/i.test(rawMessage);
    const message = truncate(timedOut ? `请求超时（${timeoutMs}ms）` : rawMessage, 500);
    const latencyMs = Date.now() - started;
    await writeJson(artifactAbs, redactObject({
      schema_version: 'eyeguard.request/1',
      scene: options.sceneName,
      index: options.index,
      name,
      request: { method: action.method, url, body: body ? redactText(body) : undefined },
      error: message,
      latency_ms: latencyMs,
      captured_at: capturedAt,
    }));
    return {
      record: {
        index: options.index,
        name,
        method: action.method,
        url: redactText(url),
        ok: false,
        latencyMs,
        artifact: relativeTo(options.runDir, artifactAbs),
        error: redactText(message),
      },
      headers: {},
      body: undefined,
      text: '',
      latencyMs,
      error: message,
    };
  }

  let raw: { text: string; truncated: boolean };
  try {
    raw = await readCappedBody(response);
  } catch (error) {
    const message = truncate(`读取响应失败：${(error as Error).message}`, 500);
    const latencyMs = Date.now() - started;
    await writeJson(artifactAbs, redactObject({
      schema_version: 'eyeguard.request/1',
      scene: options.sceneName,
      index: options.index,
      name,
      request: { method: action.method, url, body: body ? redactText(body) : undefined },
      response: { status: response.status, headers: redactHeaders(Object.fromEntries(response.headers.entries())) },
      error: message,
      latency_ms: latencyMs,
      captured_at: capturedAt,
    }));
    return {
      record: {
        index: options.index,
        name,
        method: action.method,
        url: redactText(url),
        status: response.status,
        ok: false,
        latencyMs,
        responseHeaders: redactHeaders(Object.fromEntries(response.headers.entries())),
        artifact: relativeTo(options.runDir, artifactAbs),
        error: redactText(message),
      },
      status: response.status,
      headers: Object.fromEntries(response.headers.entries()),
      body: undefined,
      text: '',
      latencyMs,
      error: message,
    };
  }

  const latencyMs = Date.now() - started;
  const responseHeaders = Object.fromEntries(response.headers.entries());
  const parsed = parseBody(raw.text, responseHeaders['content-type'] ?? '');
  const responseFingerprint = fingerprintRedactedValue(parsed);
  await writeJson(artifactAbs, redactObject({
    schema_version: 'eyeguard.request/1',
    scene: options.sceneName,
    index: options.index,
    name,
    request: { method: action.method, url, body: body ? redactText(body) : undefined },
    response: {
      status: response.status,
      headers: responseHeaders,
      body: parsed,
      body_hash: responseFingerprint.hash,
      redacted_hashes: Object.entries(responseFingerprint.paths).map(([path, hash]) => ({ path, hash })),
      text_truncated: raw.truncated,
    },
    latency_ms: latencyMs,
    captured_at: capturedAt,
  }));

  return {
    record: {
      index: options.index,
      name,
      method: action.method,
      url: redactText(url),
      status: response.status,
      ok: response.ok,
      latencyMs,
      responseHeaders: redactHeaders(responseHeaders),
      bodyPreview: redactText(previewBody(parsed)),
      artifact: relativeTo(options.runDir, artifactAbs),
    },
    status: response.status,
    headers: responseHeaders,
    body: parsed,
    text: raw.text,
    latencyMs,
  };
}
