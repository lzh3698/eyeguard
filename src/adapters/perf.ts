import path from 'node:path';
import type { PerfLoadAction, PerfLoadRecord, PerfWindow } from '../types.js';
import type { Config } from '../types.js';
import { ensureDir, nowIso, relativeTo, safeSegment, truncate, writeJson } from '../util.js';

const MAX_ARTIFACT_SAMPLES = 500;
const MAX_RESPONSE_BYTES = 512 * 1024;

interface Sample {
  status: number | null;
  latencyMs: number;
  startedAt: number;
  error?: string;
}

export interface PerfLoadOutcome {
  record: PerfLoadRecord;
}

export function describePerfLoad(action: PerfLoadAction): string {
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
  const target = action.path ?? config.perf.path;
  let url: string;
  try {
    url = new URL(target, base.endsWith('/') ? base : `${base}/`).toString();
  } catch {
    throw new Error(`无法解析压测 URL：${target}`);
  }
  const method = (action.method ?? config.perf.method).toUpperCase();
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

  if (config.perf.warmupMs > 0) {
    const warmupDeadline = Date.now() + config.perf.warmupMs;
    while (Date.now() < warmupDeadline) {
      await issueRequest(url, method, config.perf.headers, config.perf.timeoutMs);
    }
  }

  const startAt = Date.now();
  const deadline = startAt + durationMs;
  const samples: Sample[] = [];
  const worker = async (): Promise<void> => {
    while (Date.now() < deadline) {
      samples.push(await issueRequest(url, method, config.perf.headers, config.perf.timeoutMs));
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

  const storedSamples = samples
    .slice(0, Math.min(config.perf.maxSamples, MAX_ARTIFACT_SAMPLES))
    .map((sample) => ({
      status: sample.status,
      latencyMs: sample.latencyMs,
      ...(sample.error ? { error: sample.error } : {}),
    }));

  await writeJson(artifactAbs, {
    schema_version: 'eyeguard.perf-load/1',
    scene: options.sceneName,
    index: options.index,
    name,
    request: { method, url },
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
      durationMs: elapsedMs,
      concurrency,
      warmupMs: config.perf.warmupMs,
      total: samples.length,
      success,
      failure,
      errorRate: samples.length > 0 ? failure / samples.length : 0,
      rps: Number((samples.length / (elapsedMs / 1000)).toFixed(2)),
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
