import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { loadConfig } from '../src/config/load.js';
import { buildSpecSections } from '../src/spec/engine.js';

async function withConfig(yaml: string, run: (file: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'eyeguard-spec-engine-'));
  const file = path.join(dir, 'eyeguard.yaml');
  await writeFile(file, yaml, 'utf8');
  try {
    await run(file);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function perfConfig(options: { password?: string; headers?: string; durationMs?: number }): string {
  return `project: spec-perf
type: perf
base_url: http://127.0.0.1:1
perf:
  isolated: true
  transport: mqtt
  duration_ms: ${options.durationMs ?? 1000}
  headers: ${options.headers ?? '{}'}
  mqtt:
    topic: t
    message: m
    username: u
    password: ${options.password ?? 'p'}
scenes:
  - name: sample
    actions:
      - load: /
    checks: []
`;
}

async function perfHash(yaml: string): Promise<string> {
  let hash = '';
  await withConfig(yaml, async (file) => {
    const config = await loadConfig(file);
    const sections = await buildSpecSections(config);
    hash = sections.find((section) => section.name === 'perf')!.hash;
  });
  return hash;
}

// 密码轮换不得使规格审批失效；headers 同样已被显式排除。
test('spec perf 哈希排除 mqtt 密码与 headers，但保留其他参数', async () => {
  const base = await perfHash(perfConfig({ password: 'p1', durationMs: 1000 }));
  const rotated = await perfHash(perfConfig({ password: 'p2', durationMs: 1000 }));
  assert.equal(rotated, base);

  const headersChanged = await perfHash(perfConfig({ password: 'p1', headers: '{ x-token: a }', durationMs: 1000 }));
  assert.equal(headersChanged, base);

  const durationChanged = await perfHash(perfConfig({ password: 'p1', durationMs: 2000 }));
  assert.notEqual(durationChanged, base);
});
