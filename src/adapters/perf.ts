import path from 'node:path';
import type { PerfLoadAction, PerfLoadRecord, PerfTransport, PerfWindow } from '../types.js';
import type { Config } from '../types.js';
import { ensureDir, nowIso, relativeTo, safeSegment, truncate, writeJson } from '../util.js';
import { websocketExchange } from './ws-client.js';
import { mqttPublish } from './mqtt-client.js';
import { grpcCall } from './grpc-client.js';
import { decodeProtoMessage, encodeProtoMessage, findMethod, findService, loadProtoSchema } from './proto.js';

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
  if (transport === 'mqtt') {
    const hasMessage = action.message !== undefined || defaults?.message !== undefined;
    return hasMessage ? 'mqtt load（发布消息）' : 'mqtt load（发布）';
  }
  if (transport === 'grpc') {
    return 'grpc load（一元调用）';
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
    // 失败请求的“延迟”通常是连接拒绝/超时截断，混进成功延迟分位会掩盖真实慢请求。
    const latencies = bucket
      .filter((sample) => sample.error === undefined)
      .map((sample) => sample.latencyMs);
    return {
      index: index + 1,
      count: bucket.length,
      failures: bucket.filter((sample) => sample.error !== undefined || sample.status === null).length,
      rps: Number((bucket.length / seconds).toFixed(2)),
      p95Ms: stats(latencies).p95,
    };
  });
}

async function discardBody(response: Response): Promise<number> {
  if (!response.body) return 0;
  let bytes = 0;
  try {
    const reader = response.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value?.byteLength ?? 0;
      if (bytes >= MAX_RESPONSE_BYTES) {
        await reader.cancel();
        break;
      }
    }
  } catch {
    // 连接可能已被服务端关闭，已读到的字节仍然有效
  }
  return bytes;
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
    const replyBytes = await discardBody(response);
    return {
      status: response.status,
      latencyMs,
      startedAt,
      replyBytes,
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
    throw new Error('load.message / load.expect_reply 只在 perf.transport=websocket/mqtt 时可用');
  }
  if (transport === 'grpc' && (action.message !== undefined || action.expectReply !== undefined)) {
    throw new Error('gRPC 压测不支持 load.message / load.expect_reply，请求体由 perf.grpc.request 定义');
  }
  if (transport === 'mqtt' && action.expectReply !== undefined) {
    throw new Error('MQTT 压测不支持 load.expect_reply，QoS 1 回执由 perf.mqtt.qos 决定');
  }
  const target = action.path ?? config.perf.path;
  let url: string;
  let method: string;
  let message: string | undefined;
  let expectReply: boolean | undefined;
  let requestBytes: number | undefined;
  let transportArtifact: Record<string, unknown> = {};
  let grpcResponsePreview: unknown;
  let sampleOnce: () => Promise<Sample>;

  if (transport === 'mqtt') {
    const mqtt = config.perf.mqtt;
    if (!mqtt) throw new Error('perf.transport=mqtt 缺少 perf.mqtt 配置');
    let parsed: URL;
    try {
      parsed = new URL(base);
    } catch {
      throw new Error(`无法解析 MQTT 压测基础地址：${base}`);
    }
    const tlsEnabled = mqtt.tls ?? parsed.protocol === 'https:';
    const port = mqtt.port
      ?? (parsed.port ? Number(parsed.port) : (tlsEnabled ? 8883 : 1883));
    const mqttMessage = action.message ?? mqtt.message;
    if (Buffer.byteLength(mqttMessage, 'utf8') > 65536) {
      throw new Error('MQTT 消息不能超过 65536 字节');
    }
    message = mqttMessage;
    requestBytes = Buffer.byteLength(mqttMessage, 'utf8');
    url = `${tlsEnabled ? 'mqtts' : 'mqtt'}://${parsed.hostname}:${port}/${mqtt.topic}`;
    method = 'PUBLISH';
    transportArtifact = {
      mqtt: {
        topic: mqtt.topic,
        qos: mqtt.qos,
        message_bytes: Buffer.byteLength(message, 'utf8'),
      },
    };
    let sequence = 0;
    sampleOnce = async (): Promise<Sample> => {
      const startedAt = Date.now();
      sequence += 1;
      const outcome = await mqttPublish({
        host: parsed.hostname,
        port,
        tls: tlsEnabled,
        clientId: `${mqtt.clientIdPrefix}-${process.pid}-${sequence}`,
        topic: mqtt.topic,
        message: mqttMessage,
        qos: mqtt.qos,
        timeoutMs: config.perf.timeoutMs,
        ...(mqtt.username === undefined ? {} : { username: mqtt.username }),
        ...(mqtt.password === undefined ? {} : { password: mqtt.password }),
      });
      const latencyMs = Date.now() - startedAt;
      if (!outcome.ok) {
        return {
          status: outcome.status,
          latencyMs,
          startedAt,
          error: truncate(outcome.error ?? 'MQTT 发布失败', 300),
        };
      }
      // MQTT 的回应只有固定长度的 PUBACK（QoS 1，4 字节）；QoS 0 没有回应。
      // 不能把发布消息本身算成 reply_bytes，那是请求而非回复。
      return {
        status: outcome.status ?? 0,
        latencyMs,
        startedAt,
        replyBytes: mqtt.qos === 0 ? 0 : 4,
      };
    };
  } else if (transport === 'grpc') {
    const grpc = config.perf.grpc;
    if (!grpc) throw new Error('perf.transport=grpc 缺少 perf.grpc 配置');
    let parsed: URL;
    try {
      parsed = new URL(base);
    } catch {
      throw new Error(`无法解析 gRPC 压测基础地址：${base}`);
    }
    const protoPath = path.resolve(path.dirname(config.configPath), grpc.proto);
    const schema = await loadProtoSchema(protoPath);
    const service = findService(schema, grpc.service);
    const grpcMethod = findMethod(schema, service, grpc.method);
    const requestPayload = encodeProtoMessage(schema, grpcMethod.inputType, grpc.request);
    requestBytes = requestPayload.length;
    const tlsEnabled = grpc.tls ?? parsed.protocol === 'https:';
    const port = grpc.port
      ?? (parsed.port ? Number(parsed.port) : (tlsEnabled ? 443 : 80));
    const grpcPath = `/${service.fullName}/${grpcMethod.name}`;
    url = `${tlsEnabled ? 'grpcs' : 'grpc'}://${parsed.hostname}:${port}${grpcPath}`;
    method = 'POST';
    transportArtifact = {
      grpc: {
        service: service.fullName,
        method: grpcMethod.name,
        stream: grpc.stream,
        request: grpc.request,
        request_bytes: requestBytes,
        ...(schema.warnings.length > 0 ? { warnings: schema.warnings } : {}),
      },
    };
    sampleOnce = async (): Promise<Sample> => {
      const startedAt = Date.now();
      const outcome = await grpcCall({
        host: parsed.hostname,
        port,
        tls: tlsEnabled,
        ...(grpc.authority === undefined ? {} : { authority: grpc.authority }),
        path: grpcPath,
        request: requestPayload,
        timeoutMs: config.perf.timeoutMs,
        stream: grpc.stream,
        headers: config.perf.headers,
      });
      const latencyMs = Date.now() - startedAt;
      if (!outcome.ok) {
        return {
          status: outcome.status,
          latencyMs,
          startedAt,
          error: truncate(outcome.error ?? 'gRPC 调用失败', 300),
        };
      }
      try {
        for (const responseMessage of outcome.messages) {
          const decoded = decodeProtoMessage(schema, grpcMethod.outputType, responseMessage);
          if (grpcResponsePreview === undefined) grpcResponsePreview = decoded;
        }
      } catch (error) {
        return {
          status: outcome.status,
          latencyMs,
          startedAt,
          error: truncate(`gRPC 响应解码失败：${(error as Error).message ?? String(error)}`, 300),
        };
      }
      return { status: outcome.status ?? 0, latencyMs, startedAt, replyBytes: outcome.bytes };
    };
  } else {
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
    if (transport === 'http' && !['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'].includes(declaredMethod)) {
      throw new Error(`HTTP 压测不支持方法：${declaredMethod}`);
    }
    method = transport === 'websocket' ? 'WS' : declaredMethod;
    message = action.message ?? config.perf.websocket.message;
    expectReply = action.expectReply ?? config.perf.websocket.expectReply;
    sampleOnce = async (): Promise<Sample> => {
      if (transport === 'websocket') {
        const startedAt = Date.now();
        const outcome = await websocketExchange({
          url,
          headers: config.perf.headers,
          timeoutMs: config.perf.timeoutMs,
          replyTimeoutMs: config.perf.websocket.replyTimeoutMs,
          ...(message === undefined ? {} : { message }),
          expectReply: expectReply ?? false,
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
  }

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

  const sampleSafely = async (): Promise<Sample> => {
    const startedAt = Date.now();
    try {
      return await sampleOnce();
    } catch (error) {
      // 协议客户端可能在 DNS/握手阶段直接抛错；单个样本失败不能终止整轮压测。
      return {
        status: null,
        latencyMs: Date.now() - startedAt,
        startedAt,
        error: truncate((error as Error).message ?? String(error), 300),
      };
    }
  };

  if (config.perf.warmupMs > 0) {
    const warmupDeadline = Date.now() + config.perf.warmupMs;
    while (Date.now() < warmupDeadline) {
      await sampleSafely();
    }
  }

  const startAt = Date.now();
  const deadline = startAt + durationMs;
  const samples: Sample[] = [];
  const worker = async (): Promise<void> => {
    while (Date.now() < deadline) {
      samples.push(await sampleSafely());
    }
  };
  await Promise.all(Array.from({ length: concurrency }, () => worker()));

  const elapsedMs = Math.max(1, Date.now() - startAt);
  // 延迟分位只统计成功请求；失败样本单列在 failure/error_rate。
  const latencies = samples
    .filter((sample) => sample.error === undefined)
    .map((sample) => sample.latencyMs);
  const aggregate = stats(latencies);
  const failure = samples.filter((sample) => sample.error !== undefined).length;
  const success = samples.length - failure;
  // 全失败或零样本必须让动作失败，否则 perf 场景会以“无可发布证据”的通过收尾。
  const loadError = samples.length === 0
    ? '压测未产生任何样本'
    : failure === samples.length
      ? `全部 ${samples.length} 个压测请求失败：${truncate(samples[0]?.error ?? '未知原因', 300)}`
      : undefined;
  const windows = buildWindows(samples, startAt, durationMs);
  const metricResult = await fetchMetrics(config, base);
  const replyBytes = samples.reduce((total, sample) => total + (sample.replyBytes ?? 0), 0);
  const messageBytes = transport === 'websocket'
    ? (message === undefined ? undefined : Buffer.byteLength(message, 'utf8'))
    : requestBytes;
  if (transport === 'websocket') {
    transportArtifact = {
      websocket: {
        expect_reply: expectReply ?? false,
        message_bytes: messageBytes ?? 0,
        reply_bytes: replyBytes,
      },
    };
  } else if (transport === 'mqtt') {
    const mqttArtifact = transportArtifact.mqtt as Record<string, unknown>;
    mqttArtifact.reply_bytes = replyBytes;
  } else if (transport === 'grpc') {
    const grpcArtifact = transportArtifact.grpc as Record<string, unknown>;
    grpcArtifact.reply_bytes = replyBytes;
    if (grpcResponsePreview !== undefined) grpcArtifact.response = grpcResponsePreview;
  }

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
    ...transportArtifact,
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
    ...(loadError ? { error: loadError } : {}),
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
      replyBytes,
      minMs: aggregate.min,
      avgMs: aggregate.avg,
      p50Ms: aggregate.p50,
      p95Ms: aggregate.p95,
      p99Ms: aggregate.p99,
      maxMs: aggregate.max,
      windows,
      ...(metricResult.metrics ? { metrics: metricResult.metrics } : {}),
      ...(metricResult.metricError ? { metricError: metricResult.metricError } : {}),
      ...(loadError ? { error: loadError } : {}),
      ...(storedSamples.length > 0 ? { samples: storedSamples } : {}),
      artifact: relativeTo(options.runDir, artifactAbs),
    },
  };
}
