import type { VisionProviderConfig, VisionUsage } from '../types.js';
import { truncate } from '../util.js';

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string | Array<Record<string, unknown>>;
}

export interface RawChatResult {
  content: string;
  usage?: VisionUsage;
  requestAttempts?: number;
  model?: string;
}

export class ChatError extends Error {
  readonly status?: number;
  readonly retryAfterMs?: number;
  readonly requestAttempts?: number;

  constructor(message: string, options: { status?: number; retryAfterMs?: number; requestAttempts?: number } = {}) {
    super(message);
    this.name = 'ChatError';
    this.status = options.status;
    this.retryAfterMs = options.retryAfterMs;
    this.requestAttempts = options.requestAttempts;
  }
}

function retryAfterMs(value: string | null): number | undefined {
  if (!value) return undefined;
  const seconds = Number(value.trim());
  if (Number.isFinite(seconds) && seconds >= 0) return Math.min(15_000, Math.round(seconds * 1000));
  const at = Date.parse(value);
  if (!Number.isFinite(at)) return undefined;
  return Math.min(15_000, Math.max(0, at - Date.now()));
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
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
    throw new ChatError('响应不是 JSON 对象');
  }
  const obj = payload as Record<string, unknown>;
  const error = obj.error;
  if (typeof error === 'object' && error !== null) {
    const message = (error as Record<string, unknown>).message;
    throw new ChatError(`提供方返回错误：${truncate(String(message ?? '未知错误'), 300)}`);
  }
  const choices = obj.choices;
  if (!Array.isArray(choices) || choices.length === 0) {
    throw new ChatError('响应缺少 choices');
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
  throw new ChatError('响应缺少文本内容');
}

export async function requestChat(
  provider: VisionProviderConfig,
  messages: ChatMessage[],
  timeoutMs: number,
  roleLabel = '视觉提供方',
  retryOptions: { maxAttempts: number; baseDelayMs: number } = { maxAttempts: 3, baseDelayMs: 1000 },
): Promise<RawChatResult> {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (provider.apiKeyEnv) {
    const key = process.env[provider.apiKeyEnv];
    if (!key) {
      throw new ChatError(`缺少环境变量 ${provider.apiKeyEnv}（${roleLabel} ${provider.name}）`);
    }
    headers.authorization = `Bearer ${key}`;
  }

  const maxAttempts = Math.max(1, retryOptions.maxAttempts);
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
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
      throw new ChatError(message, { requestAttempts: attempt });
    }

    if (!response.ok) {
      const body = await response.text().catch(() => '');
      const retryAfter = response.status === 429 ? retryAfterMs(response.headers.get('retry-after')) : undefined;
      if ((response.status === 429 || response.status === 503 || response.status === 504) && attempt < maxAttempts) {
        await wait(retryAfter ?? Math.min(retryOptions.baseDelayMs * 2 ** (attempt - 1), 5000));
        continue;
      }
      throw new ChatError(`HTTP ${response.status}：${truncate(body, 300)}`, {
        status: response.status,
        retryAfterMs: retryAfter,
        requestAttempts: attempt,
      });
    }

    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      throw new ChatError('响应不是合法 JSON', { requestAttempts: attempt });
    }
    const usage = parseUsage((payload as Record<string, unknown>)?.usage);
    const responseModel = (payload as Record<string, unknown>)?.model;
    try {
      return {
        content: extractContent(payload),
        usage,
        requestAttempts: attempt,
        ...(typeof responseModel === 'string' && responseModel ? { model: responseModel } : {}),
      };
    } catch (error) {
      if (error instanceof ChatError) {
        throw new ChatError(error.message, { requestAttempts: attempt });
      }
      throw error;
    }
  }

  throw new ChatError('请求未执行', { requestAttempts: maxAttempts });
}

export function costOfProvider(
  provider: VisionProviderConfig,
  usage: VisionUsage | undefined,
): number | undefined {
  if (!provider.pricing || !usage) return undefined;
  return (
    usage.inputTokens * provider.pricing.inputPerMillion
    + usage.outputTokens * provider.pricing.outputPerMillion
  ) / 1_000_000;
}
