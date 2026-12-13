import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import {
  adapterDiffKindLabel,
  adapterDiffStatusLabel,
  buildAdapterDiffReport,
  serializeAdapterDiffReport,
} from '../src/diff/adapter.js';
import type { Config, RunResult } from '../src/types.js';

function apiArtifact(status: number, body: unknown, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    request: { method: 'GET', url: 'http://127.0.0.1/health' },
    response: {
      status,
      headers: { 'content-type': 'application/json' },
      body,
      ...extra,
    },
    error: null,
  };
}

function cliArtifact(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    command: 'node task.mjs',
    exit_code: 0,
    signal: null,
    changed_files: ['data/tasks.json'],
    stdout: 'done\n',
    stderr: '',
    error: null,
    ...overrides,
  };
}

function frameArtifact(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { sent: 'ping', response: 'pong', expectation: null, status: 'ok', error: undefined, ...overrides };
}

function scene(name: string, options: {
  requests?: Array<{ name: string; artifact: string }>;
  executions?: Array<{ name: string; artifact: string }>;
  frames?: Array<{ name: string; artifact: string }>;
} = {}): RunResult['scenes'][number] {
  return {
    name,
    ...(options.requests ? { requests: options.requests } : {}),
    ...(options.executions ? { executions: options.executions } : {}),
    ...(options.frames ? { embedded: { frames: options.frames } } : {}),
  } as unknown as RunResult['scenes'][number];
}

async function writeFiles(runDir: string, files: Record<string, unknown>): Promise<void> {
  for (const [relative, data] of Object.entries(files)) {
    const target = path.join(runDir, relative);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, JSON.stringify(data), 'utf8');
  }
}

async function writeResult(runDir: string, result: Record<string, unknown>): Promise<void> {
  await mkdir(runDir, { recursive: true });
  await writeFile(path.join(runDir, 'result.json'), JSON.stringify(result), 'utf8');
}

function configFor(root: string): Config {
  return { configDir: root, project: 'p', type: 'api' } as unknown as Config;
}

async function withRoot(run: (root: string) => Promise<void>): Promise<void> {
  const root = await mkdtemp(path.join(os.tmpdir(), 'eyeguard-diff-'));
  try {
    await run(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

test('适配器差异：没有历史运行时标记 no_reference', async () => {
  await withRoot(async (root) => {
    const runDir = path.join(root, 'cur');
    const scenes = [scene('s', { requests: [{ name: 'health', artifact: 'scenes/s/req.json' }] })];
    await writeResult(runDir, {
      runId: 'cur',
      project: 'p',
      type: 'api',
      createdAt: '2026-12-13T00:00:01.000Z',
      scenes,
    });
    await writeFiles(runDir, { 'scenes/s/req.json': apiArtifact(200, { ok: true }) });

    const report = await buildAdapterDiffReport(
      configFor(root),
      { runId: 'cur', project: 'p', type: 'api', createdAt: '2026-12-13T00:00:01.000Z', scenes },
      runDir,
    );

    assert.equal(report?.reference.status, 'none');
    assert.equal(report?.items.length, 1);
    assert.equal(report?.items[0]?.status, 'no_reference');
    assert.equal(report?.items[0]?.kind, 'api');
  });
});

test('适配器差异：新增/移除/未变/变更分别归类', async () => {
  await withRoot(async (root) => {
    const previousDir = path.join(root, '.eyeguard', 'runs', 'previous');
    const currentDir = path.join(root, 'current');
    const previousScenes = [
      scene('s', {
        requests: [
          { name: 'same', artifact: 'scenes/s/same.json' },
          { name: 'gone', artifact: 'scenes/s/gone.json' },
        ],
        executions: [{ name: 'cli', artifact: 'scenes/s/cli.json' }],
        frames: [{ name: 'frame', artifact: 'scenes/s/frame.json' }],
      }),
    ];
    const currentScenes = [
      scene('s', {
        requests: [
          { name: 'same', artifact: 'scenes/s/same.json' },
          { name: 'new', artifact: 'scenes/s/new.json' },
        ],
        executions: [{ name: 'cli', artifact: 'scenes/s/cli.json' }],
        frames: [{ name: 'frame', artifact: 'scenes/s/frame.json' }],
      }),
    ];
    await writeResult(previousDir, {
      runId: 'previous',
      project: 'p',
      type: 'api',
      createdAt: '2026-12-13T00:00:00.000Z',
      scenes: previousScenes,
    });
    await writeFiles(previousDir, {
      'scenes/s/same.json': apiArtifact(200, { ok: true }),
      'scenes/s/gone.json': apiArtifact(200, { gone: true }),
      'scenes/s/cli.json': cliArtifact(),
      'scenes/s/frame.json': frameArtifact(),
    });
    await writeResult(currentDir, {
      runId: 'current',
      project: 'p',
      type: 'api',
      createdAt: '2026-12-13T00:00:01.000Z',
      scenes: currentScenes,
    });
    await writeFiles(currentDir, {
      'scenes/s/same.json': apiArtifact(200, { ok: true }),
      'scenes/s/new.json': apiArtifact(201, { created: true }),
      'scenes/s/cli.json': cliArtifact({ command: 'node task.mjs --new', stdout: 'done twice\n' }),
      'scenes/s/frame.json': frameArtifact({ response: 'pong-2' }),
    });

    const report = await buildAdapterDiffReport(
      configFor(root),
      { runId: 'current', project: 'p', type: 'api', createdAt: '2026-12-13T00:00:01.000Z', scenes: currentScenes },
      currentDir,
    );

    assert.equal(report?.reference.status, 'previous_run');
    const byKey = new Map(report?.items.map((item) => [item.name, item]));
    assert.equal(byKey.get('same')?.status, 'same');
    assert.equal(byKey.get('new')?.status, 'added');
    assert.equal(byKey.get('gone')?.status, 'removed');
    assert.equal(byKey.get('cli')?.status, 'changed');
    assert.equal(byKey.get('frame')?.status, 'changed');
    assert.ok(byKey.get('cli')?.changes.some((change) => change.path === '$.command'));
    assert.equal(report?.summary.added, 1);
    assert.equal(report?.summary.removed, 1);
    assert.equal(report?.summary.changed, 2);
    assert.equal(report?.verdictImpact, 'none');
  });
});

test('适配器差异：敏感键、Bearer/JWT 与脱敏哈希不泄漏原值', async () => {
  await withRoot(async (root) => {
    const previousDir = path.join(root, '.eyeguard', 'runs', 'previous');
    const currentDir = path.join(root, 'current');
    const scenes = [scene('s', {
      requests: [{ name: 'auth', artifact: 'scenes/s/auth.json' }],
      executions: [{ name: 'cli', artifact: 'scenes/s/cli.json' }],
    })];
    await writeResult(previousDir, {
      runId: 'previous',
      project: 'p',
      type: 'api',
      createdAt: '2026-12-13T00:00:00.000Z',
      scenes,
    });
    await writeFiles(previousDir, {
      'scenes/s/auth.json': apiArtifact(200, { password: 'old-password', token: 'old-token' }, {
        redacted_hashes: [{ path: '$.password', hash: 'hash-old' }],
      }),
      'scenes/s/cli.json': cliArtifact({ stdout: 'Authorization: Bearer old-secret\n' }),
    });
    await writeResult(currentDir, {
      runId: 'current',
      project: 'p',
      type: 'api',
      createdAt: '2026-12-13T00:00:01.000Z',
      scenes,
    });
    await writeFiles(currentDir, {
      'scenes/s/auth.json': apiArtifact(200, { password: 'new-password', token: 'new-token' }, {
        redacted_hashes: [{ path: '$.password', hash: 'hash-new' }],
      }),
      'scenes/s/cli.json': cliArtifact({ stdout: 'Authorization: Bearer new-secret\n' }),
    });

    const report = await buildAdapterDiffReport(
      configFor(root),
      { runId: 'current', project: 'p', type: 'api', createdAt: '2026-12-13T00:00:01.000Z', scenes },
      currentDir,
    );
    const serialized = JSON.stringify(serializeAdapterDiffReport(report!));

    assert.ok(serialized.includes('[REDACTED]'));
    for (const secret of ['old-password', 'new-password', 'old-token', 'new-token', 'old-secret', 'new-secret', 'hash-old', 'hash-new']) {
      assert.ok(!serialized.includes(secret), `差异报告不应包含 ${secret}`);
    }
  });
});

test('适配器差异：深度、节点与文本变更上限触发截断', async () => {
  await withRoot(async (root) => {
    const previousDir = path.join(root, '.eyeguard', 'runs', 'previous');
    const currentDir = path.join(root, 'current');
    const scenes = [scene('s', {
      requests: [
        { name: 'deep', artifact: 'scenes/s/deep.json' },
        { name: 'wide', artifact: 'scenes/s/wide.json' },
      ],
      executions: [{ name: 'long', artifact: 'scenes/s/long.json' }],
    })];

    let deepBefore: Record<string, unknown> = { leaf: 1 };
    let deepAfter: Record<string, unknown> = { leaf: 2 };
    for (let i = 0; i < 16; i += 1) {
      const beforeParent: Record<string, unknown> = { child: deepBefore };
      const afterParent: Record<string, unknown> = { child: deepAfter };
      deepBefore = beforeParent;
      deepAfter = afterParent;
    }
    const wideBefore = Array.from({ length: 6000 }, (_, index) => index);
    const wideAfter = wideBefore.map((value) => value + 1);
    const longBefore = Array.from({ length: 700 }, (_, index) => `line-${index}`).join('\n');
    const longAfter = Array.from({ length: 700 }, (_, index) => `changed-${index}`).join('\n');

    await writeResult(previousDir, {
      runId: 'previous',
      project: 'p',
      type: 'api',
      createdAt: '2026-12-13T00:00:00.000Z',
      scenes,
    });
    await writeFiles(previousDir, {
      'scenes/s/deep.json': apiArtifact(200, deepBefore),
      'scenes/s/wide.json': apiArtifact(200, wideBefore),
      'scenes/s/long.json': cliArtifact({ stdout: longBefore }),
    });
    await writeResult(currentDir, {
      runId: 'current',
      project: 'p',
      type: 'api',
      createdAt: '2026-12-13T00:00:01.000Z',
      scenes,
    });
    await writeFiles(currentDir, {
      'scenes/s/deep.json': apiArtifact(200, deepAfter),
      'scenes/s/wide.json': apiArtifact(200, wideAfter),
      'scenes/s/long.json': cliArtifact({ stdout: longAfter }),
    });

    const report = await buildAdapterDiffReport(
      configFor(root),
      { runId: 'current', project: 'p', type: 'api', createdAt: '2026-12-13T00:00:01.000Z', scenes },
      currentDir,
    );
    const byKey = new Map(report?.items.map((item) => [item.name, item]));

    assert.equal(byKey.get('deep')?.truncated, true);
    assert.equal(byKey.get('wide')?.truncated, true);
    assert.ok((byKey.get('wide')?.changes.length ?? 0) <= 200);
    assert.equal(byKey.get('long')?.truncated, true);
    assert.ok((byKey.get('long')?.changes.length ?? 0) <= 200);
  });
});

test('适配器差异：证据缺失/损坏/越界统一降级为 error', async () => {
  await withRoot(async (root) => {
    const runDir = path.join(root, 'cur');
    const scenes = [scene('s', {
      requests: [
        { name: 'missing', artifact: 'scenes/s/missing.json' },
        { name: 'broken', artifact: 'scenes/s/broken.json' },
        { name: 'shape', artifact: 'scenes/s/shape.json' },
        { name: 'outside', artifact: '../outside.json' },
      ],
    })];
    await writeResult(runDir, {
      runId: 'cur',
      project: 'p',
      type: 'api',
      createdAt: '2026-12-13T00:00:01.000Z',
      scenes,
    });
    await mkdir(path.join(runDir, 'scenes/s'), { recursive: true });
    await writeFile(path.join(runDir, 'scenes/s/broken.json'), '{ not json', 'utf8');
    await writeFile(path.join(runDir, 'scenes/s/shape.json'), JSON.stringify({ unexpected: true }), 'utf8');
    await writeFile(path.join(runDir, 'outside.json'), JSON.stringify(apiArtifact(200, {})), 'utf8');

    const report = await buildAdapterDiffReport(
      configFor(root),
      { runId: 'cur', project: 'p', type: 'api', createdAt: '2026-12-13T00:00:01.000Z', scenes },
      runDir,
    );
    const byKey = new Map(report?.items.map((item) => [item.name, item]));

    assert.equal(byKey.get('missing')?.status, 'error');
    assert.match(byKey.get('missing')?.error ?? '', /文件不存在/);
    assert.equal(byKey.get('broken')?.status, 'error');
    assert.match(byKey.get('broken')?.error ?? '', /不是有效 JSON/);
    assert.equal(byKey.get('shape')?.status, 'error');
    assert.match(byKey.get('shape')?.error ?? '', /证据结构无效/);
    assert.equal(byKey.get('outside')?.status, 'error');
    assert.match(byKey.get('outside')?.error ?? '', /越出运行目录/);
  });
});

test('适配器差异：枚举标签覆盖所有 kind/status', () => {
  assert.equal(adapterDiffKindLabel('api'), 'API');
  assert.equal(adapterDiffKindLabel('cli'), 'CLI');
  assert.equal(adapterDiffKindLabel('embedded'), '协议帧');
  for (const status of ['same', 'changed', 'added', 'removed', 'no_reference', 'error'] as const) {
    assert.ok(adapterDiffStatusLabel(status).length > 0);
  }
});
