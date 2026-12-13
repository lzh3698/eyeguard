import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

import { defaultDeps, getDeps, setDeps, withDeps } from '../src/deps/index.js';
import { createFakeDeps } from '../src/deps/fake.js';
import { moveVideo } from '../src/record/keyframes.js';
import { resolveFfmpeg } from '../src/record/ffmpeg.js';

test('默认依赖提供 fs/clock/random/spawn/net', () => {
  const deps = getDeps();
  assert.equal(typeof deps.fs.readFile, 'function');
  assert.equal(typeof deps.fs.writeFile, 'function');
  assert.equal(typeof deps.fs.createWriteStream, 'function');
  assert.equal(typeof deps.spawn, 'function');
  assert.equal(typeof deps.net.fetch, 'function');
  assert.ok(defaultDeps.clock.now() >= 1_600_000_000_000);
  assert.equal(defaultDeps.random.bytes(8).length, 8);
  assert.match(defaultDeps.random.uuid(), /^[0-9a-f-]{36}$/);
});

test('withDeps 注入内存假实现，结束后自动恢复', async () => {
  const realWrite = getDeps().fs.writeFile;
  const fake = createFakeDeps({ files: { '/virtual/in.txt': 'hello' } });

  await withDeps({ fs: fake.fs, clock: fake.clock, random: fake.random }, async () => {
    await getDeps().fs.writeFile('/virtual/out.txt', 'written');
    assert.equal(fake.written.get('/virtual/out.txt'), 'written');
    assert.equal(fake.read('/virtual/in.txt'), 'hello');
    assert.equal(getDeps().clock.now(), 1_700_000_000_000);
    assert.equal(getDeps().random.uuid(), '00000000-0000-4000-8000-000000000000');
  });

  assert.equal(getDeps().fs.writeFile, realWrite);
});

test('setDeps 返回恢复函数，可嵌套撤销', () => {
  const realNow = getDeps().clock.now;
  const restore = setDeps({ clock: { ...getDeps().clock, now: () => 42 } });
  assert.equal(getDeps().clock.now(), 42);
  restore();
  assert.equal(getDeps().clock.now, realNow);
});

test('moveVideo 优先 rename，跨盘失败时回退复制并删除源文件', async () => {
  const calls: string[] = [];
  await withDeps({
    fs: {
      ...defaultDeps.fs,
      rename: async () => {
        calls.push('rename');
        throw Object.assign(new Error('EXDEV: cross-device link not permitted'), { code: 'EXDEV' });
      },
      copyFile: async () => {
        calls.push('copyFile');
      },
      rm: async () => {
        calls.push('rm');
      },
    },
  }, async () => {
    await moveVideo('/virtual/source.webm', '/virtual/target.webm');
  });
  assert.deepEqual(calls, ['rename', 'copyFile', 'rm']);
});

test('moveVideo rename 成功时不做多余复制', async () => {
  const calls: string[] = [];
  await withDeps({
    fs: {
      ...defaultDeps.fs,
      rename: async () => {
        calls.push('rename');
      },
      copyFile: async () => {
        calls.push('copyFile');
      },
      rm: async () => {
        calls.push('rm');
      },
    },
  }, async () => {
    await moveVideo('/virtual/source.webm', '/virtual/target.webm');
  });
  assert.deepEqual(calls, ['rename']);
});

test('record 模块通过注入的 fs 判定 ffmpeg，而不是直接读写磁盘', async () => {  const accessed: string[] = [];
  await withDeps({
    fs: {
      ...defaultDeps.fs,
      access: async (target) => {
        accessed.push(String(target));
      },
    },
  }, async () => {
    const resolved = await resolveFfmpeg('/tools/ffmpeg');
    assert.equal(resolved.source, 'config');
    assert.equal(accessed.length, 1);
    assert.match(accessed[0]!, /ffmpeg$/);
  });
});

test('explore/soak/record/runner 不再直接 import node:fs 或 node:child_process', () => {
  const roots = ['src/explore', 'src/soak', 'src/record', 'src/runner'];
  const forbidden = /from 'node:(?:fs|fs\/promises|child_process)'/;
  const violations: string[] = [];

  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const target = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(target);
        continue;
      }
      if (!target.endsWith('.ts')) continue;
      if (forbidden.test(readFileSync(target, 'utf8'))) {
        violations.push(target.split(path.sep).join('/'));
      }
    }
  };

  for (const root of roots) walk(root);
  assert.deepEqual(violations, []);
});
