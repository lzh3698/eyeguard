import type { Page } from 'playwright';
import type {
  EngineConfig,
  ProbeSeriesPathResult,
  ProbeSeriesRun,
  ProbeSeriesWatch,
  TemporalAnomaly,
} from '../types.js';
import { truncate } from '../util.js';
import { captureProbe } from './capture.js';

export interface ProbeSeriesInput {
  durationMs: number;
  intervalMs: number;
  watch: ProbeSeriesWatch[];
}

export interface ProbeSeriesSampling {
  run: ProbeSeriesRun;
  lastSnapshot?: Record<string, unknown>;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function round6(value: number): number {
  return Math.round(value * 1e6) / 1e6;
}

export function readProbePath(
  data: Record<string, unknown>,
  path: string,
): { ok: true; value: number } | { ok: false; reason: string } {
  let current: unknown = data;
  for (const segment of path.split('.')) {
    if (typeof current !== 'object' || current === null || Array.isArray(current)) {
      return { ok: false, reason: `路径 ${path} 在字段 ${segment} 之前不是对象` };
    }
    const record = current as Record<string, unknown>;
    if (!(segment in record)) {
      return { ok: false, reason: `路径 ${path} 缺少字段 ${segment}` };
    }
    current = record[segment];
  }
  if (typeof current !== 'number' || !Number.isFinite(current)) {
    return { ok: false, reason: `路径 ${path} 的值不是有限数字（${current === null ? 'null' : typeof current}）` };
  }
  return { ok: true, value: current };
}

export async function sampleProbeSeries(
  page: Page,
  engine: EngineConfig,
  input: ProbeSeriesInput,
): Promise<ProbeSeriesSampling> {
  const valuesByPath: number[][] = input.watch.map(() => []);
  const pathErrors: Array<string | undefined> = input.watch.map(() => undefined);
  const started = Date.now();
  let samples = 0;
  let lastSnapshot: Record<string, unknown> | undefined;
  let source: ProbeSeriesRun['source'] = engine.probeEndpoint ? 'endpoint' : 'page';
  let failure: string | undefined;

  for (let offset = 0; offset <= input.durationMs; offset += input.intervalMs) {
    const waitMs = started + offset - Date.now();
    if (waitMs > 0) await sleep(waitMs);
    try {
      const snapshot = await captureProbe(page, engine);
      lastSnapshot = snapshot.data;
      source = snapshot.source;
      samples += 1;
      input.watch.forEach((item, index) => {
        if (pathErrors[index]) return;
        const read = readProbePath(snapshot.data, item.path);
        if (!read.ok) {
          pathErrors[index] = `${read.reason}（第 ${samples} 次采样）`;
          return;
        }
        valuesByPath[index]!.push(read.value);
      });
    } catch (error) {
      failure = truncate((error as Error).message ?? String(error), 600);
      break;
    }
  }

  const anomalies: TemporalAnomaly[] = [];
  const paths: ProbeSeriesPathResult[] = input.watch.map((item, index) => {
    const values = valuesByPath[index]!;
    if (pathErrors[index] || values.length < 2) {
      return {
        path: item.path,
        maxDelta: item.maxDelta,
        status: 'error',
        samples: values.length,
        reason: truncate(pathErrors[index] ?? '有效采样不足 2 个', 300),
      };
    }
    let min = Number.POSITIVE_INFINITY;
    let max = Number.NEGATIVE_INFINITY;
    let observed = 0;
    let peakSample = 1;
    for (let i = 0; i < values.length; i += 1) {
      const value = values[i]!;
      if (value < min) min = value;
      if (value > max) max = value;
      if (i > 0) {
        const delta = Math.abs(value - values[i - 1]!);
        if (delta > observed) {
          observed = delta;
          peakSample = i + 1;
        }
      }
    }
    const observedDelta = round6(observed);
    if (observed > item.maxDelta) {
      anomalies.push({
        kind: 'param_jitter',
        severity: observed >= item.maxDelta * 2 ? 'high' : 'medium',
        frameIndex: peakSample,
        amplitude: observedDelta,
        description: `探针字段 ${item.path} 相邻采样最大变化 ${observedDelta} 超过阈值 ${item.maxDelta}（第 ${peakSample} 次采样最剧，共 ${values.length} 次采样）`,
      });
    }
    return {
      path: item.path,
      maxDelta: item.maxDelta,
      status: 'checked',
      samples: values.length,
      min: round6(min),
      max: round6(max),
      observedDelta,
      peakSample,
      ...(values.length <= 256
        ? { values: values.map(round6) }
        : { valuesOmitted: true }),
    };
  });

  const run: ProbeSeriesRun = {
    durationMs: input.durationMs,
    intervalMs: input.intervalMs,
    samples,
    source,
    capturedAt: new Date().toISOString(),
    paths,
    anomalies,
    ...(failure ? { reason: failure } : {}),
  };
  return {
    run,
    ...(lastSnapshot ? { lastSnapshot } : {}),
  };
}
