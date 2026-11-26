import type { Page } from 'playwright';
import type { EngineConfig, ProbeSource } from '../types.js';
import {
  inspectEngineSnapshot,
  type EngineSnapshotInspection,
} from './engines.js';

export interface ProbeSnapshot {
  source: ProbeSource;
  capturedAt: string;
  data: Record<string, unknown>;
  engine: EngineSnapshotInspection;
}

function finalize(
  source: ProbeSource,
  data: Record<string, unknown>,
  engine: EngineConfig,
): ProbeSnapshot {
  const inspection = inspectEngineSnapshot(engine.kind, data);
  if (inspection.error) throw new Error(inspection.error);
  return {
    source,
    capturedAt: new Date().toISOString(),
    data,
    engine: inspection,
  };
}

function assertObject(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('探针快照必须是 JSON 对象（例如 { player, tiles, camera }）');
  }
  return value as Record<string, unknown>;
}

async function fetchEndpoint(endpoint: string, timeoutMs: number): Promise<Record<string, unknown>> {
  let response: Response;
  try {
    response = await fetch(endpoint, {
      signal: AbortSignal.timeout(timeoutMs),
      headers: { accept: 'application/json' },
    });
  } catch (error) {
    throw new Error(`探针端点不可用（${timeoutMs}ms）：${(error as Error).message}`);
  }
  if (!response.ok) {
    throw new Error(`探针端点返回 HTTP ${response.status}`);
  }
  let data: unknown;
  try {
    data = await response.json();
  } catch {
    throw new Error('探针端点返回的不是合法 JSON');
  }
  return assertObject(data);
}

async function evaluatePageProbe(
  page: Page,
  expression: string,
  timeoutMs: number,
): Promise<Record<string, unknown>> {
  if (page.isClosed()) throw new Error('页面已关闭，无法读取页面探针');
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`探针读取超时（${timeoutMs}ms）`)), timeoutMs);
  });
  try {
    const evaluation = page.evaluate(async (source: string) => {
      try {
        const value = (0, eval)(source);
        const resolved = typeof value === 'function' ? await value() : await value;
        if (resolved === undefined || resolved === null) {
          return { ok: false as const, error: `探针表达式返回空值（${source}）` };
        }
        try {
          return { ok: true as const, data: JSON.parse(JSON.stringify(resolved)) };
        } catch {
          return { ok: false as const, error: '探针快照无法序列化为 JSON（可能存在循环引用）' };
        }
      } catch (error) {
        return { ok: false as const, error: (error as Error).message };
      }
    }, expression);
    const result = await Promise.race([evaluation, timeout]);
    if (!result.ok) throw new Error(`探针表达式执行失败：${result.error}`);
    return assertObject(result.data);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function captureProbe(page: Page, engine: EngineConfig): Promise<ProbeSnapshot> {
  if (engine.probeEndpoint) {
    const data = await fetchEndpoint(engine.probeEndpoint, engine.probeTimeoutMs);
    return finalize('endpoint', data, engine);
  }
  if (!engine.probeExpr) {
    throw new Error('未配置引擎探针：请在 eyeguard.yaml 的 engine 中设置 probe_expr 或 probe_endpoint');
  }
  const data = await evaluatePageProbe(page, engine.probeExpr, engine.probeTimeoutMs);
  return finalize('page', data, engine);
}
