import type {
  VisionCheckOutput,
  VisionProviderConfig,
  VisionProviderOutput,
  VisionUsage,
} from '../types.js';
import { buildRetryPrompt } from './prompt.js';
import { parseVisionResponse, VisionParseError } from './schema.js';
import { truncate } from '../util.js';

interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string | Array<Record<string, unknown>>;
}

interface RawProviderResult {
  content: string;
  usage?: VisionUsage;
}

export interface CallProviderInput {
  provider: VisionProviderConfig;
  systemPrompt: string;
  userPrompt: string;
  imageDataUrl: string;
  expectedIds: string[];
}

export class ProviderError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ProviderError';
  }
}

function endpointFor(provider: VisionProviderConfig): string {
  const base = provider.baseUrl.endsWith('/') ? provider.baseUrl : `${provider.baseUrl}/`;
  return new URL('chat/completions', base).toString();
}

function parseUsage(value: unknown): VisionUsage | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const obj = value as Record<string, unknown>;
  const input = typeof obj.prompt_tokens === 'number' ? obj.prompt_tokens : undefined;
  const output = typeof obj.completion_tokens === 'number' ? obj.completion_tokens : undefined;
  if (input === undefined || output === undefined) return undefined;
  return {
    inputTokens: input,
    outputTokens: output,
    totalTokens: typeof obj.total_tokens === 'number' ? obj.total_tokens : input + output,
  };
}

function extractContent(payload: unknown): string {
  if (typeof payload !== 'object' || payload === null) {
    throw new ProviderError('响应不是 JSON 对象');
  }
  const obj = payload as Record<string, unknown>;
  const error = obj.error;
  if (typeof error === 'object' && error !== null) {
    const message = (error as Record<string, unknown>).message;
    throw new ProviderError(`提供方返回错误：${truncate(String(message ?? '未知错误'), 300)}`);
  }
  const choices = obj.choices;
  if (!Array.isArray(choices) || choices.length === 0) {
    throw new ProviderError('响应缺少 choices');
  }
  const first = choices[0] as Record<string, unknown>;
  const message = first.message as Record<string, unknown> | undefined;
  const content = message?.content;
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    const text = content
      .map((part) => {
        if (typeof part === 'string') return part;
        if (typeof part === 'object' && part !== null) {
          const item = part as Record<string, unknown>;
          return typeof item.text === 'string' ? item.text : '';
        }
        return '';
      })
      .join('');
    if (text.trim()) return text;
  }
  throw new ProviderError('响应缺少文本内容');
}

async function requestOnce(
  provider: VisionProviderConfig,
  messages: ChatMessage[],
  timeoutMs: number,
): Promise<RawProviderResult> {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (provider.apiKeyEnv) {
    const key = process.env[provider.apiKeyEnv];
    if (!key) {
      throw new ProviderError(`缺少环境变量 ${provider.apiKeyEnv}（视觉提供方 ${provider.name}）`);
    }
    headers.authorization = `Bearer ${key}`;
  }

  let response: Response;
  try {
    response = await fetch(endpointFor(provider), {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model: provider.model,
        messages,
        temperature: provider.temperature,
        max_tokens: provider.maxTokens,
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    const message = (error as Error).name === 'TimeoutError'
      ? `请求超时（${timeoutMs}ms）`
      : `请求失败：${truncate((error as Error).message, 300)}`;
    throw new ProviderError(message);
  }

  if (!response.ok) {
    const body = await response.text().catch(() => '');
    throw new ProviderError(`HTTP ${response.status}：${truncate(body, 300)}`);
  }

  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new ProviderError('响应不是合法 JSON');
  }
  const usage = parseUsage((payload as Record<string, unknown>)?.usage);
  return { content: extractContent(payload), usage };
}

function costOf(provider: VisionProviderConfig, usage: VisionUsage | undefined): number | undefined {
  if (!provider.pricing || !usage) return undefined;
  return (
    usage.inputTokens * provider.pricing.inputPerMillion
    + usage.outputTokens * provider.pricing.outputPerMillion
  ) / 1_000_000;
}

export async function callVisionProvider(input: CallProviderInput): Promise<VisionProviderOutput> {
  const { provider } = input;
  const started = Date.now();
  const messages: ChatMessage[] = [
    { role: 'system', content: input.systemPrompt },
    {
      role: 'user',
      content: [
        { type: 'text', text: input.userPrompt },
        { type: 'image_url', image_url: { url: input.imageDataUrl } },
      ],
    },
  ];

  let attempts = 0;
  let lastError = '';
  while (attempts < 2) {
    attempts += 1;
    try {
      const raw = await requestOnce(provider, messages, provider.timeoutMs);
      const checks: VisionCheckOutput[] = parseVisionResponse(raw.content, input.expectedIds);
      return {
        provider: provider.name,
        model: provider.model,
        status: 'ok',
        cached: false,
        attempts,
        durationMs: Date.now() - started,
        usage: raw.usage,
        costUsd: costOf(provider, raw.usage),
        checks,
      };
    } catch (error) {
      lastError = truncate((error as Error).message, 500);
      if (error instanceof VisionParseError && attempts === 1) {
        messages.push({ role: 'assistant', content: truncate((error as VisionParseError).message, 100) });
        messages.push({ role: 'user', content: buildRetryPrompt(lastError) });
        continue;
      }
      break;
    }
  }

  return {
    provider: provider.name,
    model: provider.model,
    status: 'error',
    error: lastError,
    cached: false,
    attempts,
    durationMs: Date.now() - started,
  };
}
