import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

import {
  baseResult,
  configFor,
  withRoot,
  writeResult,
} from './diff-adapter-helpers.js';
import { buildAdapterDiffReport } from '../src/diff/adapter.js';

const CURRENT_TIME = '2026-12-13T00:00:03.000Z';

async function writeRawResult(runDir: string, raw: string): Promise<void> {
  await mkdir(runDir, { recursive: true });
  await writeFile(path.join(runDir, 'result.json'), raw, 'utf8');
}

function runsDir(root: string): string {
  return path.join(root, '.eyeguard', 'runs');
}

async function reportFor(
  root: string,
  current: { runId: string; project: string; type: 'api' | 'cli' | 'web'; createdAt: string },
) {
  return buildAdapterDiffReport(
    configFor(root),
    { ...current, scenes: [] },
    path.join(root, 'cur'),
  );
}

test('适配器差异：历史运行选择跳过损坏/字段非法/项目类型不符/同 ID/未来候选', async () => {
  await withRoot(async (root) => {
    const dir = runsDir(root);
    const badTime = '2026-12-13T00:00:02.500Z';
    const write = (name: string, result: unknown) => writeResult(path.join(dir, name), result);
    await mkdir(path.join(dir, 'missing-result'), { recursive: true });
    await writeRawResult(path.join(dir, 'bad-json'), '{ bad');
    await write('null-result', null);
    await write('array-result', []);
    await write('bad-runid', { ...baseResult('x', badTime, [] as never), runId: 5 });
    await write('bad-project', { ...baseResult('x', badTime, [] as never), project: 5 });
    await write('bad-type', { ...baseResult('x', badTime, [] as never), type: 5 });
    await write('bad-createdAt', { ...baseResult('x', badTime, [] as never), createdAt: 5 });
    await write('bad-date', baseResult('x', 'not-a-date', [] as never));
    await write('bad-scenes', baseResult('x', badTime, 'x' as never));
    await write('missing-scenes', { runId: 'x', project: 'p', type: 'api', createdAt: badTime });
    await write('bad-scene-item', baseResult('x', badTime, [5] as never));
    await write('bad-scene-name', baseResult('x', badTime, [{ name: 5 }] as never));
    await write('bad-scene-requests', baseResult('x', badTime, [{ name: 's', requests: 'x' }] as never));
    await write('bad-evidence-item', baseResult('x', badTime, [{ name: 's', requests: [{ name: 'r' }] }] as never));
    await write('bad-evidence-artifact', baseResult('x', badTime, [
      { name: 's', executions: [{ name: 'r', artifact: 5 }] },
    ] as never));
    await write('bad-embedded', baseResult('x', badTime, [{ name: 's', embedded: 5 }] as never));
    await write('bad-embedded-frames', baseResult('x', badTime, [
      { name: 's', embedded: { frames: [{ name: 'f' }] } },
    ] as never));
    await write('other-project', baseResult('x', badTime, [], { project: 'other' }));
    await write('other-type', baseResult('x', badTime, [], { type: 'cli' }));
    await write('same-run', baseResult('current', badTime, []));
    await write('future', baseResult('future', '2026-12-13T00:00:04.000Z', []));
    await write('prev-valid', baseResult('prev-valid', '2026-12-13T00:00:02.000Z', []));
    await writeFile(path.join(dir, 'not-a-directory'), 'x', 'utf8');

    const report = await reportFor(root, { runId: 'current', project: 'p', type: 'api', createdAt: CURRENT_TIME });
    assert.deepEqual(report?.reference, {
      status: 'previous_run',
      runId: 'prev-valid',
      createdAt: '2026-12-13T00:00:02.000Z',
    });
    assert.deepEqual(report?.items, []);
  });
});

test('适配器差异：历史运行按 createdAt 后取，平局按 runId 大者取', async () => {
  await withRoot(async (root) => {
    const dir = runsDir(root);
    await writeResult(path.join(dir, 'tie-y'), baseResult('r-y', '2026-12-13T00:00:02.000Z', []));
    await writeResult(path.join(dir, 'tie-z'), baseResult('r-z', '2026-12-13T00:00:02.000Z', []));
    const tie = await reportFor(root, { runId: 'current', project: 'p', type: 'api', createdAt: CURRENT_TIME });
    assert.equal(tie?.reference.runId, 'r-z');
  });
  await withRoot(async (root) => {
    const dir = runsDir(root);
    await writeResult(path.join(dir, 'late'), baseResult('r-late', '2026-12-13T00:00:02.500Z', []));
    await writeResult(path.join(dir, 'early'), baseResult('r-early', '2026-12-13T00:00:02.000Z', []));
    const latest = await reportFor(root, { runId: 'current', project: 'p', type: 'api', createdAt: CURRENT_TIME });
    assert.equal(latest?.reference.runId, 'r-late');
  });
});

test('适配器差异：时间戳目录按项目前缀、同秒分组与 createdAt/runId 择新', async () => {
  const current = { runId: 'current', project: 'p', type: 'api' as const, createdAt: '2026-12-13T00:00:10.000Z' };
  const write = (root: string, name: string, result: unknown) => writeResult(path.join(runsDir(root), name), result);

  await withRoot(async (root) => {
    await write(root, 'p-20261213-000001-aaaa', baseResult('r-a', '2026-12-13T00:00:01.000Z', []));
    await write(root, 'p-20261213-000002-bbbb', baseResult('r-b', '2026-12-13T00:00:02.000Z', []));
    await write(root, 'other-20261213-000003-cccc', baseResult('r-c', '2026-12-13T00:00:03.000Z', []));
    const report = await reportFor(root, current);
    assert.equal(report?.reference.runId, 'r-b');
  });

  await withRoot(async (root) => {
    const dir = runsDir(root);
    await write(root, 'p-20261213-000001-aaaa', baseResult('r-a', '2026-12-13T00:00:05.000Z', []));
    await write(root, 'p-20261213-000001-bbbb', baseResult('r-b', '2026-12-13T00:00:02.000Z', []));
    await writeRawResult(path.join(dir, 'p-20261213-000001-cccc'), '{ bad');
    const report = await reportFor(root, current);
    assert.equal(report?.reference.runId, 'r-a');
  });

  await withRoot(async (root) => {
    await write(root, 'p-20261213-000001-aaaa', baseResult('r-z', '2026-12-13T00:00:02.000Z', []));
    await write(root, 'p-20261213-000001-bbbb', baseResult('r-y', '2026-12-13T00:00:02.000Z', []));
    const report = await reportFor(root, current);
    assert.equal(report?.reference.runId, 'r-z');
  });

  await withRoot(async (root) => {
    const dir = runsDir(root);
    await mkdir(path.join(dir, 'p-20261213-000009-zzzz'), { recursive: true });
    await write(root, 'p-20261213-000008-aaaa', baseResult('r-good', '2026-12-13T00:00:02.000Z', []));
    const report = await reportFor(root, current);
    assert.equal(report?.reference.runId, 'r-good');
  });

  await withRoot(async (root) => {
    const dir = runsDir(root);
    await mkdir(path.join(dir, 'p-20261213-000001-aaaa'), { recursive: true });
    await write(root, 'other-20261213-000002-bbbb', baseResult('r-other', '2026-12-13T00:00:02.000Z', []));
    const report = await reportFor(root, current);
    assert.deepEqual(report?.reference, { status: 'none' });
  });

  await withRoot(async (root) => {
    await write(root, 'p-20261213-000001-aaaa', baseResult('r-stamp', '2026-12-13T00:00:01.000Z', []));
    await write(root, 'legacy-prev', baseResult('r-legacy', '2026-12-13T00:00:05.000Z', []));
    const report = await reportFor(root, current);
    assert.equal(report?.reference.runId, 'r-legacy');
  });
});
