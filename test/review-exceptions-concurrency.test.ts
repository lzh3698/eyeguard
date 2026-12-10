import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { loadConfig } from '../src/config/load.js';
import {
  addException,
  exceptionFilePath,
  revokeException,
  validateExceptions,
} from '../src/review-exceptions/engine.js';

const YAML = `project: exception-race
type: cli
review_exceptions:
  enabled: true

scenes:
  - name: smoke
    actions:
      - exec:
          name: node-version
          command: node --version
    checks:
      - type: deterministic
        expr: exitCode === 0
        description: node runs
`;

async function withConfig(run: (config: Awaited<ReturnType<typeof loadConfig>>) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'eyeguard-exceptions-'));
  const file = path.join(dir, 'eyeguard.yaml');
  await writeFile(file, YAML, 'utf8');
  try {
    await run(await loadConfig(file));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function entry(unit: string) {
  return {
    unit,
    code: 'check-unknown',
    reason: '并发回归',
    approvedBy: 'tester',
    expiresAt: '2030-01-01T00:00:00.000Z',
  };
}

test('例外文件：并发添加不丢条目，文件始终可解析', async () => {
  await withConfig(async (config) => {
    const total = 24;
    await Promise.all(
      Array.from({ length: total }, (_, index) => addException(config, entry(`unit-${index}`))),
    );

    const file = exceptionFilePath(config);
    const parsed = JSON.parse(await readFile(file, 'utf8')) as { exceptions: { unit: string }[] };
    assert.equal(parsed.exceptions.length, total, '并发写入丢条目');

    const units = new Set(parsed.exceptions.map((item) => item.unit));
    assert.equal(units.size, total, '存在重复条目');

    const validation = await validateExceptions(config);
    assert.equal(validation.entries.length, total, '有效例外数不等于写入数（签名/密钥竞态）');
    assert.equal(validation.invalid, false);
  });
});

test('例外文件：并发添加与撤销混跑后文件仍可解析且无残留锁', async () => {
  await withConfig(async (config) => {
    const seeded = await addException(config, entry('keep-me'));
    const total = 16;
    await Promise.all([
      ...Array.from({ length: total }, (_, index) => addException(config, entry(`mixed-${index}`))),
      addException(config, entry('revoke-target')).then((created) => revokeException(config, created.id)),
    ]);

    const file = exceptionFilePath(config);
    const parsed = JSON.parse(await readFile(file, 'utf8')) as { exceptions: { id: string; unit: string }[] };
    assert.equal(parsed.exceptions.length, total + 1, '添加与撤销并发时丢条目');
    assert.ok(parsed.exceptions.some((item) => item.id === seeded.id), '已有条目被覆盖');

    await assert.rejects(readFile(`${file}.lock`, 'utf8'), '锁文件未释放');
  });
});

test('例外文件：残留的过期锁会被接管而不是永久阻塞', async () => {
  await withConfig(async (config) => {
    const file = exceptionFilePath(config);
    const lock = `${file}.lock`;
    await mkdir(path.dirname(lock), { recursive: true });
    await writeFile(lock, '999999\n', 'utf8');
    const stale = new Date(Date.now() - 60_000);
    await utimes(lock, stale, stale);

    const created = await addException(config, entry('after-stale-lock'));
    const parsed = JSON.parse(await readFile(file, 'utf8')) as { exceptions: { id: string }[] };
    assert.ok(parsed.exceptions.some((item) => item.id === created.id));
  });
});