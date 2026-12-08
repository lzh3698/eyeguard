import path from 'node:path';
import type { PerfLoadAction, PerfLoadRecord, PerfTransport, PerfWindow } from '../types.js';
import type { Config } from '../types.js';
import { ensureDir, nowIso, relativeTo, safeSegment, truncate, writeJson } from '../util.js';
import { websocketExchange } from './ws-client.js';

const MAX_ARTIFACT_SAMPLES = 500;
const MAX_RESPONSE_BYTES = 512 * 1024;

interface Sample {
  status: number | null;
  latencyMs: number;
  startedAt: number;
  replyBytes?: number;
  error?: string;
}

export interface PerfLoadOutcome {
  record: PerfLoadRecord;
}

export function describePerfLoad(
  action: PerfLoadAction,
  transport: PerfTransport = 'http',
  defaults?: { message?: string; expectReply?: boolean },
): string {
  if (transport === 'websocket') {
    const hasMessage = action.message !== undefined || defaults?.message !== undefined;
    if (hasMessage) return 'ws load（消息往返）';
    const waits = action.expectReply ?? defaults?.expectReply ?? false;
    return waits ? 'ws load（等待首帧）' : 'ws load（仅握手）';
  }
  return `load ${action.method ?? '默认方法'} ${action.path ?? '默认路径'}`;
}

function percentile(sorted: number[], ratio: number): number {
  if (sorted.length === 0) return 0;
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * ratio) - 1));
  return sorted[index] ?? 0;
}

function stats(latencies: number[]): { min: number; avg: number; p50: number; p95: number; p99: number; max: number } {
  if (latencies.length === 0) {
    return { min: 0, avg: 0, p50: 0, p95: 0, p99: 0, max: 0 };
  }
  const sorted = [...latencies].sort((a, b) => a - b);
  const sum = latencies.reduce((total, value) => total + value, 0);
  return {
    min: sorted[0] ?? 0,
    avg: Number((sum / latencies.length).toFixed(3)),
    p50: percentile(sorted, 0.5),
    p95: percentile(sorted, 0.95),
    p99: percentile(sorted, 0.99),
    max: sorted[sorted.length - 1] ?? 0,
  };
}

function buildWindows(samples: Sample[], startAt: number, durationMs: number): PerfWindow[] {
  const bucketCount = Math.max(1, Math.ceil(durationMs / 1000));
  const buckets: Sample[][] = Array.from({ length: bucketCount }, () => []);
  for (const sample of samples) {
    const index = Math.min(bucketCount - 1, Math.max(0, Math.floor((sample.startedAt - startAt) / 1000)));
    buckets[index]!.push(sample);
  }
  return buckets.map((bucket, index) => {
    const remaining = durationMs - index * 1000;
    const seconds = Math.max(0.001, Math.min(1000, remaining) / 1000);
    const latencies = bucket.map((sample) => sample.latencyMs);
    return {
      index: index + 1,
      count: bucket.length,
      failures: bucket.filter((sample) => sample.error !== undefined || sample.status === null).length,
      rps: Number((bucket.length / seconds).toFixed(2)),
      p95Ms: stats(latencies).p95,
    };
  });
}

async function discardBody(response: Response): Promise<void> {
  try {
    if (response.body) await response.body.cancel();
  } catch {
    // 连接可能已被服务端关闭，无需处理
  }
}

function toWebSocketUrl(base: string, target: string): string {
  let url: URL;
  try {
    url = new URL(target, base.endsWith('/') ? base : `${base}/`);
  } catch {
    throw new Error(`无法解析 WebSocket 压测地址：${target}`);
  }
  if (url.protocol === 'http:') url.protocol = 'ws:';
  else if (url.protocol === 'https:') url.protocol = 'wss:';
  else if (url.protocol !== 'ws:' && url.protocol !== 'wss:') {
    throw new Error(`WebSocket 压测地址必须使用 ws/wss（当前 ${url.protocol}）：${target}`);
  }
  return url.toString();
}

async function issueRequest(
  url: string,
  method: string,
  headers: Record<string, string>,
  timeoutMs: number,
): Promise<Sample> {
  const startedAt = Date.now();
  try {
    const response = await fetch(url, {
      method,
      headers,
      signal: AbortSignal.timeout(timeoutMs),
    });
    const latencyMs = Date.now() - startedAt;
    await discardBody(response);
    return {
      status: response.status,
      latencyMs,
      startedAt,
      ...(response.ok ? {} : { error: `HTTP ${response.status}` }),
    };
  } catch (error) {
    return {
      status: null,
      latencyMs: Date.now() - startedAt,
      startedAt,
      error: truncate((error as Error).message ?? String(error), 300),
    };
  }
}

async function fetchMetrics(
  config: Config,
  baseUrl: string,
): Promise<{ metrics?: Record<string, unknown>; metricError?: string }> {
  if (!config.perf.metricsPath) return {};
  let url: string;
  try {
    url = new URL(config.perf.metricsPath, baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`).toString();
  } catch {
    return { metricError: `无法解析指标端点：${config.perf.metricsPath}` };
  }
  try {
    const response = await fetch(url, {
      method: 'GET',
      headers: config.perf.headers,
      signal: AbortSignal.timeout(config.perf.timeoutMs),
    });
    const text = await response.text();
    if (text.length > MAX_RESPONSE_BYTES) {
      return { metricError: `指标响应超过 ${MAX_RESPONSE_BYTES} 字节上限` };
    }
    if (!response.ok) {
      return { metricError: `指标端点返回 HTTP ${response.status}` };
    }
    try {
      const parsed = JSON.parse(text) as unknown;
      if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return { metricError: '指标端点返回的不是 JSON 对象' };
      }
      return { metrics: parsed as Record<string, unknown> };
    } catch (error) {
      return { metricError: `指标响应不是合法 JSON：${(error as Error).message}` };
    }
  } catch (error) {
    return { metricError: truncate(`指标端点请求失败：${(error as Error).message}`, 300) };
  }
}

export async function runPerfLoad(
  config: Config,
  action: PerfLoadAction,
  options: { sceneName: string; sceneDir: string; runDir: string; index: number },
): Promise<PerfLoadOutcome> {
  const base = config.baseUrl;
  if (!base) throw new Error('perf 适配器缺少 base_url');
  const transport = config.perf.transport;
  if (transport === 'http' && (action.message !== undefined || action.expectReply !== undefined)) {
    throw new Error('load.message / load.expect_reply 只在 perf.transport=websocket 时可用');
  }
  const target = action.path ?? config.perf.path;
  let url: string;
  if (transport === 'websocket') {
    url = toWebSocketUrl(base, target);
  } else {
    try {
      url = new URL(target, base.endsWith('/') ? base : `${base}/`).toString();
    } catch {
      throw new Error(`无法解析压测 URL：${target}`);
    }
  }
  const declaredMethod = (action.method ?? config.perf.method).toUpperCase();
  if (transport === 'websocket' && declaredMethod !== 'GET') {
    throw new Error('WebSocket 压测只支持 GET 握手，不能指定 method');
  }
  const method = transport === 'websocket' ? 'WS' : declaredMethod;
  const message = action.message ?? config.perf.websocket.message;
  const expectReply = action.expectReply ?? config.perf.websocket.expectReply;
  const durationMs = action.durationMs ?? config.perf.durationMs;
  const concurrency = action.concurrency ?? config.perf.concurrency;
  const name = safeSegment(action.name ?? `load-${options.index}`);
  const artifactAbs = path.join(
    options.sceneDir,
    'perf',
    `${String(options.index).padStart(2, '0')}-${name}.json`,
  );
  await ensureDir(path.dirname(artifactAbs));
  const capturedAt = nowIso();

  const sampleOnce = async (): Promise<Sample> => {
    if (transport === 'websocket') {
      const startedAt = Date.now();
      const outcome = await websocketExchange({
        url,
        headers: config.perf.headers,
        timeoutMs: config.perf.timeoutMs,
        replyTimeoutMs: config.perf.websocket.replyTimeoutMs,
        ...(message === undefined ? {} : { message }),
        expectReply,
      });
      const latencyMs = Date.now() - startedAt;
      if (!outcome.ok) {
        return {
          status: outcome.status,
          latencyMs,
          startedAt,
          error: truncate(outcome.error, 300),
        };
      }
      return { status: outcome.status, latencyMs, startedAt, replyBytes: outcome.replyBytes };
    }
    return issueRequest(url, method, config.perf.headers, config.perf.timeoutMs);
  };

  if (config.perf.warmupMs > 0) {
    const warmupDeadline = Date.now() + config.perf.warmupMs;
    while (Date.now() < warmupDeadline) {
      await sampleOnce();
    }
  }

  const startAt = Date.now();
  const deadline = startAt + durationMs;
  const samples: Sample[] = [];
  const worker = async (): Promise<void> => {
    while (Date.now() < deadline) {
      samples.push(await sampleOnce());
    }
  };
  await Promise.all(Array.from({ length: concurrency }, () => worker()));

  const elapsedMs = Math.max(1, Date.now() - startAt);
  const latencies = samples.map((sample) => sample.latencyMs);
  const aggregate = stats(latencies);
  const failure = samples.filter((sample) => sample.error !== undefined).length;
  const success = samples.length - failure;
  const windows = buildWindows(samples, startAt, durationMs);
  const metricResult = await fetchMetrics(config, base);
  const replyBytes = transport === 'websocket'
    ? samples.reduce((total, sample) => total + (sample.replyBytes ?? 0), 0)
    : undefined;
  const messageBytes = message === undefined ? undefined : Buffer.byteLength(message, 'utf8');

  const storedSamples = samples
    .slice(0, Math.min(config.perf.maxSamples, MAX_ARTIFACT_SAMPLES))
    .map((sample) => ({
      status: sample.status,
      latencyMs: sample.latencyMs,
      ...(sample.replyBytes === undefined ? {} : { replyBytes: sample.replyBytes }),
      ...(sample.error ? { error: sample.error } : {}),
    }));

  await writeJson(artifactAbs, {
    schema_version: 'eyeguard.perf-load/1',
    scene: options.sceneName,
    index: options.index,
    name,
    transport,
    request: {
      method,
      url,
      ...(messageBytes === undefined ? {} : { message_bytes: messageBytes }),
    },
    ...(transport === 'websocket'
      ? {
        websocket: {
          expect_reply: expectReply,
          message_bytes: messageBytes ?? 0,
          reply_bytes: replyBytes ?? 0,
        },
      }
      : {}),
    duration_ms: elapsedMs,
    planned_duration_ms: durationMs,
    concurrency,
    warmup_ms: config.perf.warmupMs,
    total: samples.length,
    success,
    failure,
    error_rate: samples.length > 0 ? failure / samples.length : 0,
    rps: Number((samples.length / (elapsedMs / 1000)).toFixed(2)),
    stats: aggregate,
    windows,
    metrics: metricResult.metrics ?? null,
    metric_error: metricResult.metricError ?? null,
    samples: storedSamples,
    captured_at: capturedAt,
  });

  return {
    record: {
      index: options.index,
      name,
      url,
      method,
      transport,
      durationMs: elapsedMs,
      concurrency,
      warmupMs: config.perf.warmupMs,
      total: samples.length,
      success,
      failure,
      errorRate: samples.length > 0 ? failure / samples.length : 0,
      rps: Number((samples.length / (elapsedMs / 1000)).toFixed(2)),
      ...(replyBytes === undefined ? {} : { replyBytes }),
      minMs: aggregate.min,
      avgMs: aggregate.avg,
      p50Ms: aggregate.p50,
      p95Ms: aggregate.p95,
      p99Ms: aggregate.p99,
      maxMs: aggregate.max,
      windows,
      ...(metricResult.metrics ? { metrics: metricResult.metrics } : {}),
      ...(metricResult.metricError ? { metricError: metricResult.metricError } : {}),
      ...(storedSamples.length > 0 ? { samples: storedSamples } : {}),
      artifact: relativeTo(options.runDir, artifactAbs),
    },
  };
}
