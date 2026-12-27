import type {
  VisionCheckOutput,
  VisionProviderConfig,
  VisionProviderOutput,
} from '../types.js';
import { buildRetryPrompt } from './prompt.js';
import { parseVisionResponse, VisionParseError } from './schema.js';
import { ChatError, costOfProvider, requestChat, type ChatMessage } from './chat.js';
import { truncate } from '../util.js';

export interface CallProviderInput {
  provider: VisionProviderConfig;
  systemPrompt: string;
  userPrompt: string;
  imageDataUrls: string[];
  expectedIds: string[];
  retry?: { maxAttempts: number; baseDelayMs: number };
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
        ...input.imageDataUrls.map((url) => ({ type: 'image_url' as const, image_url: { url } })),
      ],
    },
  ];

  let attempts = 0;
  let requestAttempts = 0;
  let lastError = '';
  while (attempts < 2) {
    attempts += 1;
    try {
      const raw = await requestChat(provider, messages, provider.timeoutMs, '视觉提供方', input.retry);
      requestAttempts += raw.requestAttempts ?? 1;
      if (provider.modelVersion && raw.model !== provider.modelVersion) {
        lastError = `模型版本锁定不匹配：期望 ${provider.modelVersion}，实际 ${raw.model ?? '未返回模型版本'}`;
        break;
      }
      const checks: VisionCheckOutput[] = parseVisionResponse(raw.content, input.expectedIds);
      return {
        provider: provider.name,
        model: provider.model,
        status: 'ok',
        cached: false,
        attempts: requestAttempts,
        durationMs: Date.now() - started,
        usage: raw.usage,
        costUsd: costOfProvider(provider, raw.usage),
        checks,
      };
    } catch (error) {
      lastError = truncate((error as Error).message, 500);
      if (error instanceof ChatError) {
        requestAttempts += error.requestAttempts ?? 0;
      }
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
    attempts: requestAttempts,
    durationMs: Date.now() - started,
  };
}
