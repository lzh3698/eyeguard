import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { loadConfig } from '../src/config/load.js';
import { compareSpecApproval, specApprovalPath } from '../src/spec/engine.js';

// C-I-16：spec 审批根节点为 null/数组/标量时必须是可控的 invalid，而不是 TypeError。
test('C-I-16 规格审批根节点畸形 → invalid 而非崩溃', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'eyeguard-spec-null-'));
  const file = path.join(dir, 'eyeguard.yaml');
  await writeFile(file, `project: spec-null
type: web
base_url: http://127.0.0.1:1
scenes:
  - name: sample
    actions: []
    checks: []
`, 'utf8');
  try {
    const config = await loadConfig(file);
    const approvalPath = specApprovalPath(config);
    await mkdir(path.dirname(approvalPath), { recursive: true });
    for (const [label, content] of [
      ['null', 'null'],
      ['array', '[]'],
      ['scalar', '"text"'],
    ] as const) {
      await t.test(`C-I-16-${label}`, async () => {
        await writeFile(approvalPath, content, 'utf8');
        const comparison = await compareSpecApproval(config);
        assert.equal(comparison.status, 'invalid');
        assert.match(comparison.reason ?? '', /根节点|结构不完整|schema/);
      });
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
