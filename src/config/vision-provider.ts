// 视觉模型供应商价格与 OpenAI 兼容端点解析（被游戏段与视觉段共用）。
import type {
  VisionProviderConfig,
  VisionProviderPricing,
} from '../types.js';
import { ConfigError, asObject, asString, optionalString, asNumber, asInt } from './primitives.js';

export function parsePricing(value: unknown, label: string): VisionProviderPricing | undefined {
  if (value === undefined || value === null) return undefined;
  const obj = asObject(value, label);
  const input = asNumber(obj.input_per_million, `${label}.input_per_million`);
  const output = asNumber(obj.output_per_million, `${label}.output_per_million`);
  if (input < 0 || output < 0) throw new ConfigError(`${label} 单价不能为负数`);
  return { inputPerMillion: input, outputPerMillion: output };
}

export function parseOpenAiProvider(value: unknown, label: string): VisionProviderConfig {
  const obj = asObject(value, label);
  const kind = optionalString(obj.kind, `${label}.kind`) ?? 'openai-compatible';
  if (kind !== 'openai-compatible') {
    throw new ConfigError(`${label}.kind 目前只支持 openai-compatible`);
  }
  const baseUrl = optionalString(obj.base_url, `${label}.base_url`) ?? 'https://openrouter.ai/api/v1';
  try {
    const parsed = new URL(baseUrl);
    if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('protocol');
  } catch {
    throw new ConfigError(`${label}.base_url 必须是合法的 http(s) URL`);
  }
  const temperature = obj.temperature === undefined ? 0 : asNumber(obj.temperature, `${label}.temperature`);
  if (temperature < 0 || temperature > 2) throw new ConfigError(`${label}.temperature 必须在 0~2 之间`);
  return {
    name: asString(obj.name, `${label}.name`),
    kind: 'openai-compatible',
    model: asString(obj.model, `${label}.model`),
    baseUrl,
    apiKeyEnv: optionalString(obj.api_key_env, `${label}.api_key_env`),
    ...(optionalString(obj.model_version, `${label}.model_version`) ? { modelVersion: optionalString(obj.model_version, `${label}.model_version`) } : {}),
    ...(obj.local === undefined ? {} : { local: obj.local === true }),
    timeoutMs: obj.timeout_ms === undefined ? 60000 : asInt(obj.timeout_ms, `${label}.timeout_ms`, 1000, 300000),
    maxTokens: obj.max_tokens === undefined ? 1200 : asInt(obj.max_tokens, `${label}.max_tokens`, 1, 64000),
    temperature,
    pricing: parsePricing(obj.pricing, `${label}.pricing`),
  };
}
