import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { loadConfig } from '../src/config/load.js';
import {
  buildSpecSections,
  compareSpecApproval,
  specApprovalPath,
} from '../src/spec/engine.js';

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

// 审批文件字段类型被破坏（例如 sections 为 null）时，必须返回 invalid 而不是在验签展开时抛异常。
test('spec 审批结构损坏时返回 invalid 而不是崩溃', async () => {
  await withConfig(`project: spec-malformed
type: perf
base_url: http://127.0.0.1:1
spec:
  enabled: true
perf:
  isolated: true
  duration_ms: 1000
scenes:
  - name: sample
    actions:
      - load: /
    checks: []
`, async (file) => {
    const config = await loadConfig(file);
    const approval = specApprovalPath(config);
    await mkdir(path.dirname(approval), { recursive: true });
    await writeFile(approval, JSON.stringify({
      schema: 'eyeguard.spec-approval/1',
      project: config.project,
      rulesHash: 'a'.repeat(64),
      sections: null,
      signature: 'b'.repeat(64),
      approvedBy: 'someone',
      approvedAt: new Date().toISOString(),
    }), 'utf8');
    const comparison = await compareSpecApproval(config);
    assert.equal(comparison.status, 'invalid');
    assert.match(comparison.reason ?? '', /结构不完整/);
  });
});
