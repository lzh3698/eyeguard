import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { judgeSceneVision } from '../src/vision/judge.js';
import { extractJsonObject, parseVisionResponse, VisionParseError } from '../src/vision/schema.js';
import type { CompiledCheck, Config, VisionProviderConfig } from '../src/types.js';

const PROVIDERS: VisionProviderConfig[] = [
  {
    name: 'p1',
    kind: 'openai-compatible',
    model: 'model-1',
    baseUrl: 'http://127.0.0.1:1/v1',
    timeoutMs: 1000,
    maxTokens: 100,
    temperature: 0,
  },
  {
    name: 'p2',
    kind: 'openai-compatible',
    model: 'model-2',
    baseUrl: 'http://127.0.0.1:1/v1',
    timeoutMs: 1000,
    maxTokens: 100,
    temperature: 0,
  },
];

function configFor(dir: string, overrides: Partial<Config['vision']> = {}): Config {
  return {
    project: 'p',
    configDir: dir,
    vision: {
      enabled: true,
      providers: PROVIDERS,
      onlyOnDiff: false,
      requireAgreement: true,
      cache: { enabled: false, dir: '.eyeguard/vision-cache', maxEntries: 10 },
      ...overrides,
    },
  } as unknown as Config;
}

const CHECK = {
  id: 'v1',
  source: 'check',
  type: 'vision',
  kind: 'vision',
  description: '按钮完整可见',
} as unknown as CompiledCheck;

function visionContent(verdict: 'pass' | 'fail' | 'unknown', issues: unknown[] = [], summary = ''): string {
  return JSON.stringify({
    checks: [{
      check_id: 'v1',
      verdict,
      confidence: 0.9,
      issues,
      summary,
    }],
  });
}

function mockProvider(handler: (model: string) => { status?: number; content?: string }): () => void {
  const original = globalThis.fetch;
  globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? '{}')) as { model?: string };
    const result = handler(body.model ?? '');
    if (result.status && result.status !== 200) {
      return new Response('provider failed', { status: result.status });
    }
    return new Response(JSON.stringify({
      choices: [{ message: { content: result.content ?? '' } }],
      usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
    }), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  return () => { globalThis.fetch = original; };
}

async function withJudge(run: (dir: string, image: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'eyeguard-vision-'));
  const image = path.join(dir, 'current.png');
  await writeFile(image, Buffer.from('fake-image'));
  try {
    await run(dir, image);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test('视觉 schema：JSON 提取与检查项缺失/畸形降级', () => {
  assert.deepEqual(extractJsonObject('```json\n{"a":1}\n```'), { a: 1 });
  assert.deepEqual(extractJsonObject('说明 {"a":2} 结束'), { a: 2 });
  assert.throws(() => extractJsonObject('not json'), VisionParseError);

  const missing = parseVisionResponse('{"checks":[]}', ['v1']);
  assert.equal(missing[0]?.verdict, 'unknown');
  assert.match(missing[0]?.summary ?? '', /未返回/);

  const malformed = parseVisionResponse('{"checks":[{"check_id":"v1"}]}', ['v1']);
  assert.equal(malformed[0]?.verdict, 'unknown');
  assert.equal(malformed[0]?.confidence, 0);

  const parsed = parseVisionResponse(visionContent('pass'), ['v1']);
  assert.equal(parsed[0]?.verdict, 'pass');
  assert.equal(parsed[0]?.confidence, 0.9);
  assert.throws(() => parseVisionResponse('{"other":1}', ['v1']), /checks/);
});

test('视觉投票：一致通过、冲突、unknown 与高严重度失败', async () => {
  await withJudge(async (dir, image) => {
    const config = configFor(dir);
    const base = {
      config,
      sceneName: 's',
      checks: [CHECK],
      currentAbs: image,
      diff: { status: 'not_applicable', threshold: 0.01 } as never,
      sceneDir: path.join(dir, 'scene'),
    };
    await mkdir(base.sceneDir, { recursive: true });

    let restore = mockProvider(() => ({ content: visionContent('pass') }));
    try {
      const passed = await judgeSceneVision(base);
      assert.equal(passed.vision.status, 'evaluated');
      assert.equal(passed.results[0]?.status, 'pass');
      assert.equal(passed.vision.votes[0]?.availableProviders, 2);
    } finally {
      restore();
    }

    restore = mockProvider((model) => ({ content: visionContent(model === 'model-1' ? 'pass' : 'fail') }));
    try {
      const conflict = await judgeSceneVision(base);
      assert.equal(conflict.results[0]?.status, 'unknown');
      assert.equal(conflict.vision.votes[0]?.conflict, true);
    } finally {
      restore();
    }

    restore = mockProvider(() => ({ content: visionContent('unknown') }));
    try {
      const unknown = await judgeSceneVision(base);
      assert.equal(unknown.results[0]?.status, 'unknown');
      assert.match(unknown.vision.votes[0]?.reason ?? '', /unknown/);
    } finally {
      restore();
    }

    restore = mockProvider(() => ({
      content: visionContent('fail', [{ type: 'overlap', severity: 'high', description: '按钮重叠' }], '发现重叠'),
    }));
    try {
      const failed = await judgeSceneVision(base);
      assert.equal(failed.results[0]?.status, 'fail');
      assert.equal(failed.results[0]?.severity, 'high');
      assert.equal(failed.vision.votes[0]?.highSeverity, true);
    } finally {
      restore();
    }
  });
});

test('视觉投票：单模型失败按 requireAgreement 闭合，全部失败标记 all_failed', async () => {
  await withJudge(async (dir, image) => {
    const base = {
      config: configFor(dir),
      sceneName: 's',
      checks: [CHECK],
      currentAbs: image,
      diff: { status: 'not_applicable', threshold: 0.01 } as never,
      sceneDir: path.join(dir, 'scene'),
    };
    await mkdir(base.sceneDir, { recursive: true });

    let restore = mockProvider((model) => (
      model === 'model-1' ? { content: visionContent('pass') } : { status: 500 }
    ));
    try {
      const partial = await judgeSceneVision(base);
      assert.equal(partial.results[0]?.status, 'unknown');
      assert.match(partial.vision.votes[0]?.reason ?? '', /可用视觉模型不足|调用失败/);
    } finally {
      restore();
    }

    restore = mockProvider(() => ({ status: 500 }));
    try {
      const allFailed = await judgeSceneVision(base);
      assert.equal(allFailed.vision.status, 'all_failed');
      assert.equal(allFailed.results[0]?.status, 'unknown');
    } finally {
      restore();
    }
  });
});

test('视觉判断：未启用/无截图/only_on_diff/无检查项直接短路', async () => {
  await withJudge(async (dir, image) => {
    const disabled = await judgeSceneVision({
      config: configFor(dir, { enabled: false }),
      sceneName: 's',
      checks: [CHECK],
      currentAbs: image,
      diff: { status: 'not_applicable', threshold: 0.01 } as never,
      sceneDir: path.join(dir, 'scene'),
    });
    assert.equal(disabled.vision.status, 'disabled');

    const noImage = await judgeSceneVision({
      config: configFor(dir),
      sceneName: 's',
      checks: [CHECK],
      currentAbs: null,
      diff: { status: 'not_applicable', threshold: 0.01 } as never,
      sceneDir: path.join(dir, 'scene'),
    });
    assert.equal(noImage.vision.status, 'no_screenshot');

    const skipped = await judgeSceneVision({
      config: configFor(dir, { onlyOnDiff: true }),
      sceneName: 's',
      checks: [CHECK],
      currentAbs: image,
      diff: { status: 'compared', ratio: 0.001, threshold: 0.01 } as never,
      sceneDir: path.join(dir, 'scene'),
    });
    assert.equal(skipped.vision.status, 'skipped');
    assert.equal(skipped.results[0]?.status, 'not_run');

    const noChecks = await judgeSceneVision({
      config: configFor(dir),
      sceneName: 's',
      checks: [],
      currentAbs: image,
      diff: { status: 'not_applicable', threshold: 0.01 } as never,
      sceneDir: path.join(dir, 'scene'),
    });
    assert.equal(noChecks.vision.status, 'skipped');
  });
});
