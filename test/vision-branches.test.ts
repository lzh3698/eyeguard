import test from 'node:test';
import assert from 'node:assert/strict';
import type { Config, VisionProviderConfig } from '../src/types.js';
import { ChatError, requestChat } from '../src/vision/chat.js';
import {
  callVisionProviderRouted,
  checkVisionProviderHealth,
  resetVisionRoutingState,
} from '../src/vision/routing.js';

function provider(overrides: Partial<VisionProviderConfig> = {}): VisionProviderConfig {
  return {
    name: 'p1',
    kind: 'openai-compatible',
    model: 'model-p1',
    baseUrl: 'http://mock.test/v1',
    timeoutMs: 500,
    maxTokens: 100,
    temperature: 0,
    ...overrides,
  };
}

function configFor(dir = '/virtual', overrides: Record<string, unknown> = {}): Config {
  return {
    project: 'vision-branch',
    configDir: dir,
    vision: {
      enabled: true,
      providers: [provider()],
      onlyOnDiff: false,
      requireAgreement: true,
      cache: { enabled: false, dir: '.eyeguard/vision-cache', maxEntries: 10 },
      healthCheck: false,
      retry: { maxAttempts: 2, baseDelayMs: 1 },
      circuit: { failureThreshold: 1, cooldownMs: 100 },
      ...overrides,
    },
  } as unknown as Config;
}

function withFetch<T>(handler: (url: string, init?: RequestInit) => Promise<Response> | Response, run: () => Promise<T>): Promise<T> {
  const original = globalThis.fetch;
  globalThis.fetch = ((url: unknown, init?: RequestInit) => handler(String(url), init)) as typeof fetch;
  return run().finally(() => { globalThis.fetch = original; });
}

test('E-501 视觉请求分支：尾斜杠端点、日期 retry-after、usage 缺失字段与内容数组解析', async () => {
  let calls = 0;
  const results = await withFetch((url) => {
    calls += 1;
    assert.ok(url.endsWith('/v1/chat/completions'));
    if (calls === 1) {
      return new Response('busy', { status: 429, headers: { 'retry-after': new Date(Date.now() + 30).toUTCString() } });
    }
    return new Response(JSON.stringify({
      model: 'response-model',
      choices: [{ message: { content: [{ text: 'a' }, 'b', 1, null, { text: 42 }] } }],
      usage: { prompt_tokens: 3, completion_tokens: 4 },
    }), { status: 200 });
  }, () => requestChat(provider({ baseUrl: 'http://mock.test/v1/' }), [{ role: 'user', content: 'hi' }], 2000, '测试', { maxAttempts: 2, baseDelayMs: 1 }));
  assert.equal(results.content, 'ab');
  assert.equal(results.usage?.totalTokens, 7);
  assert.equal(results.model, 'response-model');
  assert.equal(results.requestAttempts, 2);

  const noUsage = await withFetch(() => new Response(JSON.stringify({
    choices: [{ message: { content: 'plain' } }],
    usage: { prompt_tokens: 3 },
  }), { status: 200 }), () => requestChat(provider(), [{ role: 'user', content: 'hi' }], 2000));
  assert.equal(noUsage.content, 'plain');
  assert.equal(noUsage.usage, undefined);

  const withTotal = await withFetch(() => new Response(JSON.stringify({
    choices: [{ message: { content: 'ok' } }],
    usage: { prompt_tokens: 2, completion_tokens: 5, total_tokens: 9 },
  }), { status: 200 }), () => requestChat(provider(), [{ role: 'user', content: 'hi' }], 2000));
  assert.equal(withTotal.usage?.totalTokens, 9);
});

test('E-501 视觉请求分支：非法 JSON、非对象响应、提供方错误与空数组内容均失败闭合', async () => {
  await assert.rejects(
    withFetch(() => new Response('not-json', { status: 200 }), () => requestChat(provider(), [{ role: 'user', content: 'hi' }], 2000)),
    (error: unknown) => error instanceof ChatError && /不是合法 JSON/.test(error.message) && error.requestAttempts === 1,
  );
  await assert.rejects(
    withFetch(() => new Response('null', { status: 200 }), () => requestChat(provider(), [{ role: 'user', content: 'hi' }], 2000)),
    /响应不是 JSON 对象/,
  );
  await assert.rejects(
    withFetch(() => new Response(JSON.stringify({ error: {} }), { status: 200 }), () => requestChat(provider(), [{ role: 'user', content: 'hi' }], 2000)),
    /提供方返回错误：未知错误/,
  );
  await assert.rejects(
    withFetch(() => new Response(JSON.stringify({ error: { message: 'bad request' } }), { status: 200 }), () => requestChat(provider(), [{ role: 'user', content: 'hi' }], 2000)),
    /提供方返回错误：bad request/,
  );
  await assert.rejects(
    withFetch(() => new Response(JSON.stringify({ choices: [{ message: { content: [{ text: 42 }, 1, null] } }] }), { status: 200 }), () => requestChat(provider(), [{ role: 'user', content: 'hi' }], 2000)),
    /响应缺少文本内容/,
  );
});

test('E-501 视觉健康检查分支：尾斜杠 baseUrl、默认路径、超时/默认超时、URL 非法与网络异常', async () => {
  const seen: string[] = [];
  const baseConfig = configFor('/virtual', { healthCheck: true });
  const ok = await withFetch((url) => {
    seen.push(url);
    return new Response('{}', { status: 200 });
  }, () => checkVisionProviderHealth(provider({ baseUrl: 'http://mock.test/v1/' }), baseConfig));
  assert.equal(ok.health, 'ok');
  assert.equal(seen[0], 'http://mock.test/v1/models');
  // healthPath 缺省时使用 /models（key 不设置）
  const configNoPath = configFor('/virtual', { healthCheck: true, healthPath: undefined });
  const okDefault = await withFetch(() => new Response('{}', { status: 200 }), () => checkVisionProviderHealth(provider(), configNoPath));
  assert.equal(okDefault.health, 'ok');
  const invalid = await checkVisionProviderHealth(provider({ baseUrl: 'http://[bad' }), baseConfig);
  assert.equal(invalid.health, 'failed');
  assert.match(invalid.detail ?? '', /URL 非法/);
  const failed = await withFetch(() => { throw new TypeError('network down'); }, () => checkVisionProviderHealth(provider(), configFor('/virtual', { healthCheck: true, healthTimeoutMs: undefined })));
  assert.equal(failed.health, 'failed');
  assert.match(failed.detail ?? '', /健康检查失败/);
  const timeout = await withFetch((_url, init) => new Promise<Response>((_resolve, reject) => {
    init?.signal?.addEventListener('abort', () => {
      const error = new Error('timed out');
      error.name = 'TimeoutError';
      reject(error);
    });
  }), () => checkVisionProviderHealth(provider(), configFor('/virtual', { healthCheck: true, healthTimeoutMs: 5 })));
  assert.equal(timeout.health, 'failed');
  assert.match(timeout.detail ?? '', /健康检查超时/);
});

test('E-501 视觉路由分支：无 modelVersion 熔断输出、半开恢复与尾斜杠健康检查', async () => {
  resetVisionRoutingState();
  const config = configFor('/route-branch', { healthCheck: true, circuit: { failureThreshold: 1, cooldownMs: 100 }, retry: { maxAttempts: 1, baseDelayMs: 1 } });
  const noVersion = provider({ name: 'no-version' });
  try {
    const first = await withFetch((url) => {
      if (url.endsWith('/models')) return new Response('down', { status: 503 });
      return new Response('{}', { status: 200 });
    }, () => callVisionProviderRouted({
      provider: noVersion,
      config,
      systemPrompt: 's',
      userPrompt: 'u',
      imageDataUrls: ['data:image/png;base64,AA=='],
      expectedIds: ['v1'],
      role: 'primary',
      promptHash: 'hash',
    }));
    assert.equal(first.status, 'error');
    assert.equal(first.modelVersion, undefined);
    assert.equal(first.routing?.circuit, 'open');
    const open = await withFetch(() => { throw new Error('should not fetch'); }, () => callVisionProviderRouted({
      provider: noVersion,
      config,
      systemPrompt: 's',
      userPrompt: 'u',
      imageDataUrls: ['data:image/png;base64,AA=='],
      expectedIds: ['v1'],
      role: 'fallback',
      promptHash: 'hash',
    }));
    assert.equal(open.status, 'error');
    assert.match(open.error ?? '', /熔断中/);
    assert.equal(open.routing?.role, 'fallback');
    assert.equal(open.modelVersion, undefined);
    await new Promise((resolve) => setTimeout(resolve, 130));
    const healthyResponse = JSON.stringify({
      model: 'model-p1',
      choices: [{ message: { content: JSON.stringify({ checks: [{ check_id: 'v1', verdict: 'pass', confidence: 0.9, issues: [], summary: 'ok' }] }) } }],
      usage: { prompt_tokens: 1, completion_tokens: 1 },
    });
    const halfOpen = await withFetch((url) => {
      if (url.endsWith('/models')) return new Response('down', { status: 503 });
      return new Response(healthyResponse, { status: 200 });
    }, () => callVisionProviderRouted({
      provider: noVersion,
      config: configFor('/route-branch', { healthCheck: true, circuit: { failureThreshold: 2, cooldownMs: 60000 }, retry: { maxAttempts: 1, baseDelayMs: 1 } }),
      systemPrompt: 's',
      userPrompt: 'u',
      imageDataUrls: ['data:image/png;base64,AA=='],
      expectedIds: ['v1'],
      role: 'primary',
      promptHash: 'hash',
    }));
    assert.equal(halfOpen.status, 'error');
  } finally {
    resetVisionRoutingState();
  }
});

test('E-501 视觉路由分支：半开健康后成功恢复与 modelVersion 透传', async () => {
  resetVisionRoutingState();
  const config = configFor('/route-half', { healthCheck: false, circuit: { failureThreshold: 1, cooldownMs: 100 }, retry: { maxAttempts: 1, baseDelayMs: 1 } });
  const versioned = provider({ name: 'versioned', modelVersion: 'v1' });
  try {
    const failed = await withFetch(() => new Response('busy', { status: 503 }), () => callVisionProviderRouted({
      provider: versioned,
      config,
      systemPrompt: 's',
      userPrompt: 'u',
      imageDataUrls: ['data:image/png;base64,AA=='],
      expectedIds: ['v1'],
      role: 'primary',
      promptHash: 'hash',
    }));
    assert.equal(failed.status, 'error');
    assert.equal(failed.modelVersion, 'v1');
    await new Promise((resolve) => setTimeout(resolve, 130));
    const body = JSON.stringify({
      model: 'v1',
      choices: [{ message: { content: JSON.stringify({ checks: [{ check_id: 'v1', verdict: 'pass', confidence: 0.9, issues: [], summary: 'ok' }] }) } }],
      usage: { prompt_tokens: 1, completion_tokens: 1 },
    });
    const recovered = await withFetch(() => new Response(body, { status: 200 }), () => callVisionProviderRouted({
      provider: versioned,
      config,
      systemPrompt: 's',
      userPrompt: 'u',
      imageDataUrls: ['data:image/png;base64,AA=='],
      expectedIds: ['v1'],
      role: 'primary',
      promptHash: 'hash',
    }));
    assert.equal(recovered.status, 'ok');
    assert.equal(recovered.routing?.circuit, 'closed');
    assert.equal(recovered.routing?.health, 'skipped');
    assert.equal(recovered.modelVersion, 'v1');
  } finally {
    resetVisionRoutingState();
  }
});
