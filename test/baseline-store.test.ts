import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { baselineMetaPath, readBaselineMeta } from '../src/baseline/store.js';
import type { Config } from '../src/types.js';

function configFor(dir: string): Config {
  return {
    project: 'baseline-meta',
    configDir: dir,
    baseline: { dir: 'baselines' },
  } as unknown as Config;
}

async function withProject(run: (config: Config) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'eyeguard-baseline-meta-'));
  try {
    await run(configFor(dir));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test('基线 meta.json 结构完整时正常读取', async () => {
  await withProject(async (config) => {
    const file = baselineMetaPath(config, 'home');
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, JSON.stringify({
      project: config.project,
      scene: 'home',
      viewport: [1280, 720],
      approvedAt: '2026-12-07T00:00:00.000Z',
      approvedBy: 'tester',
      runId: 'run-1',
      sourceImage: 'current.png',
      sha256: 'a'.repeat(64),
    }), 'utf8');
    const meta = await readBaselineMeta(config, 'home');
    assert.ok(meta);
    assert.deepEqual(meta.viewport, [1280, 720]);
  });
});

test('基线 meta.json 缺少 viewport 时按缺少审批记录处理而不是抛异常', async () => {
  await withProject(async (config) => {
    const file = baselineMetaPath(config, 'home');
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, JSON.stringify({
      project: config.project,
      scene: 'home',
      approvedAt: '2026-12-07T00:00:00.000Z',
      approvedBy: 'tester',
      runId: 'run-1',
      sourceImage: 'current.png',
      sha256: 'a'.repeat(64),
    }), 'utf8');
    assert.equal(await readBaselineMeta(config, 'home'), null);
  });
});

test('基线 meta.json 非法 JSON 时返回 null', async () => {
  await withProject(async (config) => {
    const file = baselineMetaPath(config, 'home');
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, '{ not json', 'utf8');
    assert.equal(await readBaselineMeta(config, 'home'), null);
  });
});
