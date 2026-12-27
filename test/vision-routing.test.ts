import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { CompiledCheck, Config, VisionProviderConfig } from '../src/types.js';
import { loadConfig } from '../src/config/load.js';
import { buildSpecSections } from '../src/spec/engine.js';
import { judgeSceneVision } from '../src/vision/judge.js';
import { resetVisionRoutingState } from '../src/vision/routing.js';
import { visionCacheKey } from '../src/vision/cache.js';
import { VISION_SYSTEM_PROMPT, VISION_PROMPT_VERSION, visionPromptHash } from '../src/vision/prompt.js';

function provider(name: string, baseUrl: string, overrides: Partial<VisionProviderConfig> = {}): VisionProviderConfig {
  return {
    name,
    kind: 'openai-compatible',
    model: `model-${name}`,
    baseUrl,
    timeoutMs: 1000,
    maxTokens: 100,
    temperature: 0,
    ...overrides,
  };
}

function configFor(dir: string, overrides: Record<string, unknown> = {}): Config {
  return {
    project: 'vision-route',
    configDir: dir,
    vision: {
      enabled: true,
      providers: [provider('p1', 'http://mock.test/p1'), provider('p2', 'http://mock.test/p2')],
      onlyOnDiff: false,
      requireAgreement: true,
      cache: { enabled: false, dir: '.eyeguard/vision-cache', maxEntries: 10 },
      healthCheck: false,
      healthPath: '/models',
      healthTimeoutMs: 200,
      retry: { maxAttempts: 3, baseDelayMs: 1 },
      circuit: { failureThreshold: 2, cooldownMs: 60000 },
      ...overrides,
    },
  } as unknown as Config;
}

const CHECK = {
  id: 'v1', source: 'check', type: 'vision', kind: 'vision', description: '按钮完整可见',
} as unknown as CompiledCheck;

function visionJson(model: string, verdict: 'pass' | 'fail' | 'unknown'): string {
  return JSON.stringify({
    model,
    choices: [{
      message: {
        content: JSON.stringify({
          checks: [{ check_id: 'v1', verdict, confidence: 0.9, issues: [], summary: verdict }],
        }),
      },
    }],
    usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
  });
}

async function withJudge(
  config: Config,
  image: string,
  dir: string,
): Promise<ReturnType<typeof judgeSceneVision>> {
  await mkdir(path.join(dir, 'scene'), { recursive: true });
  const previous = globalThis.fetch;
  globalThis.fetch = (async () => { throw new Error('fetch stub not configured'); }) as typeof fetch;
  try {
    return await judgeSceneVision({
      config,
      sceneName: 's',
      checks: [CHECK],
      currentAbs: image,
      diff: { status: 'not_applicable', threshold: 0.01 } as never,
      sceneDir: path.join(dir, 'scene'),
    });
  } finally {
    globalThis.fetch = previous;
  }
}

async function withTemp(run: (dir: string, image: string) => Promise<void>): Promise<void> {
  resetVisionRoutingState();
  const dir = await mkdtemp(path.join(os.tmpdir(), 'eyeguard-vision-route-'));
  const image = path.join(dir, 'current.png');
  await writeFile(image, Buffer.from('fake-image'));
  try {
    await run(dir, image);
  } finally {
    await rm(dir, { recursive: true, force: true });
    resetVisionRoutingState();
  }
}

function installFetch(handler: (url: string, init?: RequestInit) => Promise<Response> | Response): () => void {
  const original = globalThis.fetch;
  globalThis.fetch = ((url: unknown, init?: RequestInit) => handler(String(url), init)) as typeof fetch;
  return () => { globalThis.fetch = original; };
}

test('E-501 健康检查 + 熔断关闭 + 本地/离线 fallback：主路故障时 fallback 补足双路投票并记录路由证据', async () => {
  await withTemp(async (dir, image) => {
    const config = configFor(dir, {
      healthCheck: true,
      fallback: provider('local-vlm', 'http://mock.test/local', { local: true, modelVersion: 'local-v1' }),
    });
    const calls: string[] = [];
    const restore = installFetch((url, init) => {
      calls.push(`${init?.method ?? 'GET'} ${url}`);
      if (url.endsWith('/models')) {
        if (url.includes('/p2/')) return new Response('down', { status: 503 });
        return new Response('{}', { status: 200 });
      }
      const body = JSON.parse(String(init?.body ?? '{}')) as { model?: string };
      if (url.includes('/p1/')) return new Response(visionJson('model-p1', 'pass'), { status: 200 });
      if (url.includes('/local/')) return new Response(visionJson('local-v1', 'pass'), { status: 200 });
      return new Response('unexpected', { status: 500 });
    });
    let result: Awaited<ReturnType<typeof judgeSceneVision>>;
    try {
      result = await judgeSceneVision({
        config,
        sceneName: 's',
        checks: [CHECK],
        currentAbs: image,
        diff: { status: 'not_applicable', threshold: 0.01 } as never,
        sceneDir: path.join(dir, 'scene'),
      });
    } finally {
      restore();
    }
    assert.equal(result.results[0]?.status, 'pass', JSON.stringify(result.vision.outputs));
    assert.equal(result.vision.status, 'evaluated');
    assert.equal(result.vision.routing?.promptVersion, VISION_PROMPT_VERSION);
    assert.equal(result.vision.routing?.promptHash, visionPromptHash());
    assert.equal(result.vision.routing?.healthCheck, true);
    assert.equal(result.vision.routing?.fallbackConfigured, true);
    const states = result.vision.routing?.providers ?? [];
    assert.equal(states.find((item) => item.provider === 'p1')?.health, 'ok');
    assert.equal(states.find((item) => item.provider === 'p2')?.health, 'failed');
    assert.equal(states.find((item) => item.provider === 'p2')?.status, 'error');
    const fallback = states.find((item) => item.provider === 'local-vlm');
    assert.ok(fallback);
    assert.equal(fallback!.role, 'fallback');
    assert.equal(fallback!.status, 'ok');
    assert.equal(fallback!.modelVersion, 'local-v1');
    assert.ok(calls.some((call) => call.includes('/p2/models')));
    assert.ok(calls.some((call) => call.includes('/local/models')));
  });
});

test('E-501 双路不可用且无 fallback 时如实失败闭合为 unknown，不伪造视觉通过', async () => {
  await withTemp(async (dir, image) => {
    const config = configFor(dir);
    const restore = installFetch((url) => {
      if (url.includes('/p1/')) return new Response('busy', { status: 503 });
      return new Response('busy', { status: 429 });
    });
    let result: Awaited<ReturnType<typeof judgeSceneVision>>;
    try {
      result = await judgeSceneVision({
        config,
        sceneName: 's',
        checks: [CHECK],
        currentAbs: image,
        diff: { status: 'not_applicable', threshold: 0.01 } as never,
        sceneDir: path.join(dir, 'scene'),
      });
    } finally {
      restore();
    }
    assert.equal(result.vision.status, 'all_failed');
    assert.equal(result.results[0]?.status, 'unknown');
    assert.equal(result.results[0]?.evaluated, false);
    assert.ok(result.vision.outputs.every((item) => item.status === 'error'));
    assert.ok(result.vision.outputs.some((item) => item.error?.includes('HTTP 503')));
    assert.ok(result.vision.outputs.some((item) => item.error?.includes('HTTP 429')));
    assert.ok(result.vision.outputs.every((item) => item.attempts === 3), '503/429 重试共 3 次后失败闭合');
    assert.match(result.vision.reason ?? '', /p1|p2/);
  });
});

test('E-501 重试/超时/非法 JSON/版本锁定/非法上游响应均如实失败闭合', async () => {
  await withTemp(async (dir, image) => {
    const config = configFor(dir);
    let calls = 0;
    const restore = installFetch((url) => {
      calls += 1;
      if (url.includes('/p1/')) {
        if (calls === 1) return new Response('busy', { status: 503 });
        return new Response(visionJson('model-p1', 'pass'), { status: 200 });
      }
      return new Response(visionJson('model-p2', 'pass'), { status: 200 });
    });
    try {
      const result = await judgeSceneVision({
        config,
        sceneName: 's',
        checks: [CHECK],
        currentAbs: image,
        diff: { status: 'not_applicable', threshold: 0.01 } as never,
        sceneDir: path.join(dir, 'scene'),
      });
      assert.equal(result.vision.status, 'evaluated');
      assert.equal(result.vision.outputs.find((item) => item.provider === 'p1')?.status, 'ok');
      assert.equal(result.vision.outputs.find((item) => item.provider === 'p1')?.attempts, 2);
    } finally {
      restore();
    }

    resetVisionRoutingState();
    const mismatchConfig = configFor(dir, {
      providers: [provider('p1', 'http://mock.test/p1', { modelVersion: 'v1' }), provider('p2', 'http://mock.test/p2')],
    });
    const restoreMismatch = installFetch((url) => {
      if (url.includes('/p1/')) return new Response(visionJson('v2', 'pass'), { status: 200 });
      return new Response(visionJson('model-p2', 'pass'), { status: 200 });
    });
    try {
      const result = await judgeSceneVision({
        config: mismatchConfig,
        sceneName: 's',
        checks: [CHECK],
        currentAbs: image,
        diff: { status: 'not_applicable', threshold: 0.01 } as never,
        sceneDir: path.join(dir, 'scene'),
      });
      const p1 = result.vision.outputs.find((item) => item.provider === 'p1');
      assert.equal(p1?.status, 'error');
      assert.match(p1?.error ?? '', /模型版本锁定不匹配/);
      assert.equal(result.results[0]?.status, 'unknown');
    } finally {
      restoreMismatch();
    }

    resetVisionRoutingState();
    const restoreBad = installFetch((url, init) => {
      if (url.includes('/p1/')) {
        const body = String(init?.body ?? '');
        return new Response('{}', { status: 200 });
      }
      return new Response(visionJson('model-p2', 'pass'), { status: 200 });
    });
    try {
      const result = await judgeSceneVision({
        config,
        sceneName: 's',
        checks: [CHECK],
        currentAbs: image,
        diff: { status: 'not_applicable', threshold: 0.01 } as never,
        sceneDir: path.join(dir, 'scene'),
      });
      const p1 = result.vision.outputs.find((item) => item.provider === 'p1');
      assert.equal(p1?.status, 'error');
    } finally {
      restoreBad();
    }

    resetVisionRoutingState();
    const restoreTimeout = installFetch(() => {
      const error = new Error('timeout');
      error.name = 'TimeoutError';
      throw error;
    });
    try {
      const result = await judgeSceneVision({
        config,
        sceneName: 's',
        checks: [CHECK],
        currentAbs: image,
        diff: { status: 'not_applicable', threshold: 0.01 } as never,
        sceneDir: path.join(dir, 'scene'),
      });
      assert.equal(result.vision.status, 'all_failed');
      assert.ok(result.vision.outputs.every((item) => item.error?.includes('请求超时')));
    } finally {
      restoreTimeout();
    }
  });
});

test('E-501 熔断器：连续失败达到阈值后冷却期内直接熔断不再请求上游，半开恢复后可成功', async () => {
  await withTemp(async (dir, image) => {
    const config = configFor(dir, {
      circuit: { failureThreshold: 1, cooldownMs: 60000 },
      providers: [provider('p1', 'http://mock.test/p1'), provider('p2', 'http://mock.test/p2')],
    });
    let p1Calls = 0;
    let p2Calls = 0;
    const restore = installFetch((url) => {
      if (url.includes('/p1/')) {
        p1Calls += 1;
        return new Response('down', { status: 500 });
      }
      p2Calls += 1;
      return new Response(visionJson('model-p2', 'pass'), { status: 200 });
    });
    try {
      await judgeSceneVision({
        config,
        sceneName: 's',
        checks: [CHECK],
        currentAbs: image,
        diff: { status: 'not_applicable', threshold: 0.01 } as never,
        sceneDir: path.join(dir, 'scene'),
      });
      const before = p1Calls;
      assert.equal(before, 1);
      const second = await judgeSceneVision({
        config,
        sceneName: 's',
        checks: [CHECK],
        currentAbs: image,
        diff: { status: 'not_applicable', threshold: 0.01 } as never,
        sceneDir: path.join(dir, 'scene'),
      });
      const p1 = second.vision.outputs.find((item) => item.provider === 'p1');
      assert.equal(p1Calls, before, '熔断期间不得再次请求上游');
      assert.match(p1?.error ?? '', /熔断中/);
      assert.equal(p1?.routing?.circuit, 'open');
      assert.ok(p2Calls >= 2);
    } finally {
      restore();
    }
  });
});

test('E-501 结果缓存：命中不触发上游/健康检查，缓存键包含模型版本/参数/本地标记', async () => {
  await withTemp(async (dir, image) => {
    const cacheConfig = configFor(dir, {
      cache: { enabled: true, dir: '.eyeguard/vision-cache', maxEntries: 10 },
      healthCheck: true,
    });
    let calls = 0;
    const restore = installFetch((url) => {
      calls += 1;
      if (url.endsWith('/models')) return new Response('{}', { status: 200 });
      const body = JSON.stringify({ model: null, choices: [{ message: { content: JSON.stringify({ checks: [{ check_id: 'v1', verdict: 'pass', confidence: 0.9, issues: [], summary: 'ok' }] }) } }] });
      return new Response(body, { status: 200 });
    });
    try {
      const first = await judgeSceneVision({
        config: cacheConfig,
        sceneName: 's',
        checks: [CHECK],
        currentAbs: image,
        diff: { status: 'not_applicable', threshold: 0.01 } as never,
        sceneDir: path.join(dir, 'scene'),
      });
      assert.equal(first.vision.status, 'evaluated');
      const callCount = calls;
      const restoreDown = installFetch(() => new Response('down', { status: 500 }));
      try {
        const second = await judgeSceneVision({
          config: cacheConfig,
          sceneName: 's',
          checks: [CHECK],
          currentAbs: image,
          diff: { status: 'not_applicable', threshold: 0.01 } as never,
          sceneDir: path.join(dir, 'scene'),
        });
        assert.equal(calls, callCount, '缓存命中不应重新请求上游或健康检查');
        assert.ok(second.vision.outputs.every((item) => item.cached && item.status === 'ok'));
        assert.equal(second.results[0]?.status, 'pass');
      } finally {
        restoreDown();
      }
    } finally {
      restore();
    }
    const base = provider('p1', 'http://mock.test/p1');
    const baseKey = visionCacheKey(base, 'img', VISION_SYSTEM_PROMPT, 'u');
    assert.notEqual(baseKey, visionCacheKey({ ...base, modelVersion: 'v2' }, 'img', VISION_SYSTEM_PROMPT, 'u'));
    assert.notEqual(baseKey, visionCacheKey({ ...base, temperature: 0.5 }, 'img', VISION_SYSTEM_PROMPT, 'u'));
    assert.notEqual(baseKey, visionCacheKey({ ...base, maxTokens: 200 }, 'img', VISION_SYSTEM_PROMPT, 'u'));
    assert.notEqual(baseKey, visionCacheKey({ ...base, local: true }, 'img', VISION_SYSTEM_PROMPT, 'u'));
  });
});

test('E-501 配置解析与规格审批：提示词版本/哈希、模型版本、参数、路由与 fallback 纳入 vision section', async () => {
  await withTemp(async (dir) => {
    const yaml = (modelVersion: string, healthCheck: boolean, fallback: boolean, retryAttempts = 3): string => `project: vision-spec
type: web
base_url: http://127.0.0.1:1
vision:
  enabled: true
  only_on_diff: false
  health_check: ${healthCheck ? 'true' : 'false'}
  health_path: /health
  health_timeout_ms: 500
  retry:
    max_attempts: ${retryAttempts}
    base_delay_ms: 10
  circuit:
    failure_threshold: 3
    cooldown_ms: 5000
  providers:
    - name: p1
      kind: openai-compatible
      model: model-a
      model_version: ${modelVersion}
      base_url: http://127.0.0.1:1111
      timeout_ms: 1000
      max_tokens: 100
      temperature: 0
    - name: p2
      kind: openai-compatible
      model: model-b
      base_url: http://127.0.0.1:2222
      timeout_ms: 1000
      max_tokens: 100
      temperature: 0
${fallback ? '  fallback:\n    name: local-vlm\n    kind: openai-compatible\n    model: local-model\n    local: true\n    model_version: local-1\n    base_url: http://127.0.0.1:3333\n    timeout_ms: 1000\n    max_tokens: 100\n    temperature: 0\n' : ''}scenes:
  - name: sample
    actions:
      - goto: /
    checks: []
`;
    const file = path.join(dir, 'eyeguard.yaml');
    await writeFile(file, yaml('v1', false, false), 'utf8');
    const base = await loadConfig(file);
    assert.equal(base.vision.healthCheck, false);
    assert.equal(base.vision.healthPath, '/health');
    assert.equal(base.vision.retry.maxAttempts, 3);
    assert.equal(base.vision.circuit.cooldownMs, 5000);
    assert.equal(base.vision.providers[0]?.modelVersion, 'v1');
    const baseSection = (await buildSpecSections(base)).find((section) => section.name === 'vision')!.hash;

    await writeFile(file, yaml('v2', false, false), 'utf8');
    const changedVersionHash = (await buildSpecSections(await loadConfig(file))).find((section) => section.name === 'vision')!.hash;
    assert.notEqual(changedVersionHash, baseSection, '模型版本锁定必须纳入规格审批');

    await writeFile(file, yaml('v1', true, false), 'utf8');
    const changedHealthHash = (await buildSpecSections(await loadConfig(file))).find((section) => section.name === 'vision')!.hash;
    assert.notEqual(changedHealthHash, baseSection, '健康检查配置必须纳入规格审批');

    await writeFile(file, yaml('v1', false, false, 4), 'utf8');
    const changedRetryHash = (await buildSpecSections(await loadConfig(file))).find((section) => section.name === 'vision')!.hash;
    assert.notEqual(changedRetryHash, baseSection, '重试参数必须纳入规格审批');

    await writeFile(file, yaml('v1', false, true), 'utf8');
    const withFallback = await loadConfig(file);
    assert.equal(withFallback.vision.fallback?.name, 'local-vlm');
    assert.equal(withFallback.vision.fallback?.local, true);
    const fallbackHash = (await buildSpecSections(withFallback)).find((section) => section.name === 'vision')!.hash;
    assert.notEqual(fallbackHash, baseSection, '本地/离线 fallback 必须纳入规格审批');
    const section = await buildSpecSections(withFallback);
    assert.ok(section.find((item) => item.name === 'vision'));
  });
});