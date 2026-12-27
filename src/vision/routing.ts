// E-501 视觉模型路由：健康检查、熔断、重试参数透传、模型版本锁定与本地/离线 fallback 调度。
import type { Config, VisionProviderConfig, VisionProviderOutput } from '../types.js';
import { truncate } from '../util.js';
import { callVisionProvider } from './provider.js';

export interface VisionCallRoutingInput {
  provider: VisionProviderConfig;
  config: Config;
  systemPrompt: string;
  userPrompt: string;
  imageDataUrls: string[];
  expectedIds: string[];
  role: 'primary' | 'fallback';
  promptHash: string;
}

interface CircuitState {
  failures: number;
  openUntil: number;
}

const circuits = new Map<string, CircuitState>();

export function resetVisionRoutingState(): void {
  circuits.clear();
}

function circuitKey(config: Config, provider: VisionProviderConfig): string {
  return `${config.configDir}|${provider.name}|${provider.baseUrl}|${provider.model}|${provider.modelVersion ?? ''}`;
}

function retryOptions(config: Config): { maxAttempts: number; baseDelayMs: number } {
  const retry = config.vision.retry;
  return {
    maxAttempts: Math.max(1, retry?.maxAttempts ?? 3),
    baseDelayMs: Math.max(0, retry?.baseDelayMs ?? 1000),
  };
}

export async function checkVisionProviderHealth(
  provider: VisionProviderConfig,
  config: Config,
): Promise<{ health: 'ok' | 'failed' | 'skipped'; detail?: string }> {
  if (!config.vision.healthCheck) return { health: 'skipped' };
  const base = provider.baseUrl.endsWith('/') ? provider.baseUrl : `${provider.baseUrl}/`;
  const pathValue = (config.vision.healthPath ?? '/models').replace(/^\/+/, '');
  let url: string;
  try {
    url = new URL(pathValue, base).toString();
  } catch (error) {
    return { health: 'failed', detail: `健康检查 URL 非法：${truncate((error as Error).message, 160)}` };
  }
  try {
    const response = await fetch(url, {
      method: 'GET',
      signal: AbortSignal.timeout(config.vision.healthTimeoutMs ?? 2000),
    });
    if (!response.ok) return { health: 'failed', detail: `健康检查 HTTP ${response.status}` };
    return { health: 'ok' };
  } catch (error) {
    const message = (error as Error).name === 'TimeoutError'
      ? `健康检查超时（${config.vision.healthTimeoutMs ?? 2000}ms）`
      : `健康检查失败：${truncate((error as Error).message, 200)}`;
    return { health: 'failed', detail: message };
  }
}

export async function callVisionProviderRouted(input: VisionCallRoutingInput): Promise<VisionProviderOutput> {
  const { provider, config, role } = input;
  const key = circuitKey(config, provider);
  const now = Date.now();
  const threshold = Math.max(1, config.vision.circuit?.failureThreshold ?? 2);
  const cooldown = Math.max(100, config.vision.circuit?.cooldownMs ?? 60000);
  let state = circuits.get(key);
  let circuit: 'closed' | 'open' | 'half_open' = 'closed';
  if (state && state.openUntil > now) {
    circuit = 'open';
    return {
      provider: provider.name,
      model: provider.model,
      ...(provider.modelVersion ? { modelVersion: provider.modelVersion } : {}),
      promptHash: input.promptHash,
      status: 'error',
      error: `熔断中：${provider.name} 连续失败 ${state.failures} 次，冷却至 ${new Date(state.openUntil).toISOString()}`,
      cached: false,
      attempts: 0,
      durationMs: 0,
      routing: { role, health: 'skipped', circuit },
    };
  }
  if (state && state.openUntil > 0 && state.openUntil <= now) circuit = 'half_open';

  const health = await checkVisionProviderHealth(provider, config);
  if (health.health === 'failed') {
    state = state ?? { failures: 0, openUntil: 0 };
    state.failures += 1;
    if (state.failures >= threshold) state.openUntil = now + cooldown;
    circuits.set(key, state);
    return {
      provider: provider.name,
      model: provider.model,
      ...(provider.modelVersion ? { modelVersion: provider.modelVersion } : {}),
      promptHash: input.promptHash,
      status: 'error',
      error: health.detail ?? '健康检查失败',
      cached: false,
      attempts: 0,
      durationMs: 0,
      routing: { role, health: 'failed', circuit: state.openUntil > now ? 'open' : 'closed' },
    };
  }

  const output = await callVisionProvider({
    provider,
    systemPrompt: input.systemPrompt,
    userPrompt: input.userPrompt,
    imageDataUrls: input.imageDataUrls,
    expectedIds: input.expectedIds,
    retry: retryOptions(config),
  });
  if (output.status === 'ok') {
    circuits.delete(key);
    return {
      ...output,
      ...(provider.modelVersion ? { modelVersion: provider.modelVersion } : {}),
      promptHash: input.promptHash,
      routing: { role, health: health.health, circuit: circuit === 'half_open' ? 'closed' : circuit },
    };
  }
  state = state ?? { failures: 0, openUntil: 0 };
  state.failures += 1;
  if (state.failures >= threshold) state.openUntil = now + cooldown;
  circuits.set(key, state);
  return {
    ...output,
    ...(provider.modelVersion ? { modelVersion: provider.modelVersion } : {}),
    promptHash: input.promptHash,
    routing: { role, health: health.health, circuit: state.openUntil > now ? 'open' : 'closed' },
  };
}