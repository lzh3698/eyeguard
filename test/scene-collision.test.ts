import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { loadConfig } from '../src/config/load.js';

async function withConfig(yaml: string, run: (file: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'eyeguard-scene-collision-'));
  const file = path.join(dir, 'eyeguard.yaml');
  await writeFile(file, yaml, 'utf8');
  try {
    await run(file);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function twoScenes(first: string, second: string): string {
  return `project: scene-collision
type: api
base_url: http://127.0.0.1:1
scenes:
  - name: ${JSON.stringify(first)}
    actions: []
    templates: []
  - name: ${JSON.stringify(second)}
    actions: []
    templates: []
`;
}

// C-I-14：场景名最终都会经过 safeSegment 变成 scenes/<dir>；文件系统语义决定是否会互相覆盖。
// Windows/macOS 默认大小写不敏感，Windows 还忽略目录名末尾的点和空格。
test('C-I-14 场景名 × 文件系统折叠 → 产物目录冲突被拒绝', async (t) => {
  const foldedPlatform = process.platform === 'win32' || process.platform === 'darwin';
  const win32 = process.platform === 'win32';

  await t.test('C-I-14-case-insensitive', async () => {
    await withConfig(twoScenes('Home', 'home'), async (file) => {
      if (foldedPlatform) {
        await assert.rejects(() => loadConfig(file), /规范化后都指向目录/);
      } else {
        const config = await loadConfig(file);
        assert.deepEqual(config.scenes.map((scene) => scene.name), ['Home', 'home']);
      }
    });
  });

  await t.test('C-I-14-trailing-dot', async () => {
    await withConfig(twoScenes('home', 'home.'), async (file) => {
      if (win32) {
        await assert.rejects(() => loadConfig(file), /规范化后都指向目录/);
      } else {
        // 非 Windows 上 "home." 是合法且不同的目录名。
        const config = await loadConfig(file);
        assert.deepEqual(config.scenes.map((scene) => scene.name), ['home', 'home.']);
      }
    });
  });

  await t.test('C-I-14-safe-segment-fold', async () => {
    // safeSegment 在所有平台都会把 : 与 ? 替换成 -；两个不同场景名规范化后同目录，必须跨平台拒绝
    await withConfig(twoScenes('a:b', 'a?b'), async (file) => {
      await assert.rejects(() => loadConfig(file), /规范化后都指向目录/);
    });
  });

  await t.test('C-I-14-distinct-allowed', async () => {
    await withConfig(twoScenes('home', 'cart'), async (file) => {
      const config = await loadConfig(file);
      assert.deepEqual(config.scenes.map((scene) => scene.name), ['home', 'cart']);
    });
  });
});
