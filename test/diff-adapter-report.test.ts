import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';

import {
  adapterDiffKindLabel,
  adapterDiffStatusLabel,
  buildAdapterDiffReport,
  serializeAdapterDiffReport,
} from '../src/diff/adapter.js';
import {
  apiArtifact,
  baseResult,
  cliArtifact,
  configFor,
  CUR_TIME,
  frameArtifact,
  pairItem,
  PREV_TIME,
  scene,
  withRoot,
  writeArtifact,
  writeResult,
} from './diff-adapter-helpers.js';

test('适配器差异：重复名称键、全状态摘要与序列化字段', async () => {
  await withRoot(async (root) => {
    const prevDir = path.join(root, '.eyeguard', 'runs', 'previous');
    const curDir = path.join(root, 'cur');
    const prevScenes = [scene('s', {
      requests: [
        { name: 'dup', artifact: 'dup-0.json' },
        { name: 'dup', artifact: 'dup-1.json' },
        { name: 'keep', artifact: 'keep.json' },
        { name: 'gone', artifact: 'gone.json' },
      ],
      executions: [{ name: 'cli', artifact: 'cli.json' }],
      frames: [{ name: 'frame', artifact: 'frame.json' }],
    })];
    const curScenes = [scene('s', {
      requests: [
        { name: 'dup', artifact: 'dup.json' },
        { name: 'keep', artifact: 'keep.json' },
        { name: 'added', artifact: 'added.json' },
        { name: 'broken', artifact: 'missing.json' },
      ],
      executions: [{ name: 'cli', artifact: 'cli.json' }],
      frames: [{ name: 'frame', artifact: 'frame.json' }],
    })];
    await writeResult(prevDir, baseResult('previous', PREV_TIME, prevScenes));
    await writeResult(curDir, baseResult('current', CUR_TIME, curScenes));
    await writeArtifact(prevDir, 'dup-0.json', apiArtifact(200, { v: 'old' }));
    await writeArtifact(prevDir, 'dup-1.json', apiArtifact(200, { v: 'old1' }));
    await writeArtifact(prevDir, 'keep.json', apiArtifact(200, { same: true }));
    await writeArtifact(prevDir, 'gone.json', apiArtifact(200, { gone: true }));
    await writeArtifact(prevDir, 'cli.json', cliArtifact({ exit_code: 0 }));
    await writeArtifact(prevDir, 'frame.json', frameArtifact({ status: 'ok' }));
    await writeArtifact(curDir, 'dup.json', apiArtifact(200, { v: 'new' }));
    await writeArtifact(curDir, 'keep.json', apiArtifact(200, { same: true }));
    await writeArtifact(curDir, 'added.json', apiArtifact(200, { added: true }));
    await writeArtifact(curDir, 'cli.json', cliArtifact({ exit_code: 1 }));
    await writeArtifact(curDir, 'frame.json', frameArtifact({ status: 'mismatch' }));

    const report = (await buildAdapterDiffReport(
      configFor(root),
      { runId: 'current', project: 'p', type: 'api', createdAt: CUR_TIME, scenes: curScenes },
      curDir,
    ))!;
    assert.equal(report.schema, 'eyeguard.adapter-diff/1');
    assert.equal(report.runId, 'current');
    assert.equal(report.project, 'p');
    assert.equal(report.type, 'api');
    assert.equal(report.verdictImpact, 'none');
    assert.equal(new Date(report.generatedAt).toISOString(), report.generatedAt);
    assert.deepEqual(report.reference, {
      status: 'previous_run',
      runId: 'previous',
      createdAt: PREV_TIME,
    });
    assert.deepEqual(
      report.items.map((item) => ({ name: item.name, kind: item.kind, key: item.key, status: item.status })),
      [
        { name: 'dup', kind: 'api', key: 'api|s|dup|0', status: 'changed' },
        { name: 'keep', kind: 'api', key: 'api|s|keep|0', status: 'same' },
        { name: 'added', kind: 'api', key: 'api|s|added|0', status: 'added' },
        { name: 'broken', kind: 'api', key: 'api|s|broken|0', status: 'error' },
        { name: 'cli', kind: 'cli', key: 'cli|s|cli|0', status: 'changed' },
        { name: 'frame', kind: 'embedded', key: 'embedded|s|frame|0', status: 'changed' },
        { name: 'dup', kind: 'api', key: 'api|s|dup|1', status: 'removed' },
        { name: 'gone', kind: 'api', key: 'api|s|gone|0', status: 'removed' },
      ],
    );
    const [dup, keep, added, broken, cli, frame, dup1, gone] = report.items;
    assert.equal(dup!.beforeArtifact, 'dup-0.json');
    assert.equal(dup!.afterArtifact, 'dup.json');
    assert.match(dup!.beforeHash ?? '', /^[0-9a-f]{64}$/);
    assert.match(dup!.afterHash ?? '', /^[0-9a-f]{64}$/);
    assert.notEqual(dup!.beforeHash, dup!.afterHash);
    assert.deepEqual(dup!.changes, [{ path: '$.v', kind: 'changed', before: 'old', after: 'new' }]);
    assert.equal(dup!.truncated, false);
    assert.equal(dup!.error, undefined);

    assert.equal(keep!.beforeHash, keep!.afterHash);
    assert.equal(keep!.beforeArtifact, 'keep.json');
    assert.equal(keep!.afterArtifact, 'keep.json');
    assert.deepEqual(keep!.changes, []);

    assert.equal(added!.beforeHash, undefined);
    assert.match(added!.afterHash ?? '', /^[0-9a-f]{64}$/);
    assert.equal(added!.beforeArtifact, undefined);
    assert.equal(added!.afterArtifact, 'added.json');
    assert.deepEqual(added!.changes, []);

    assert.equal(broken!.error, '请求读取失败：文件不存在');
    assert.equal(broken!.beforeHash, undefined);
    assert.equal(broken!.afterHash, undefined);
    assert.equal(broken!.beforeArtifact, undefined);
    assert.equal(broken!.afterArtifact, 'missing.json');
    assert.deepEqual(broken!.changes, []);
    assert.equal(broken!.truncated, false);

    assert.deepEqual(cli!.changes, [{ path: '$.exitCode', kind: 'changed', before: '0', after: '1' }]);
    assert.deepEqual(frame!.changes, [
      { path: '$.status', kind: 'changed', before: 'ok', after: 'mismatch' },
    ]);
    assert.match(dup1!.beforeHash ?? '', /^[0-9a-f]{64}$/);
    assert.equal(dup1!.afterHash, undefined);
    assert.equal(dup1!.beforeArtifact, 'dup-1.json');
    assert.equal(dup1!.afterArtifact, undefined);
    assert.deepEqual(dup1!.changes, []);
    assert.match(gone!.beforeHash ?? '', /^[0-9a-f]{64}$/);
    assert.equal(gone!.beforeArtifact, 'gone.json');
    assert.equal(gone!.afterArtifact, undefined);

    assert.deepEqual(report.summary, {
      total: 8,
      same: 1,
      changed: 3,
      added: 1,
      removed: 2,
      noReference: 0,
      errors: 1,
      byKind: {
        api: { total: 6, changed: 1 },
        cli: { total: 1, changed: 1 },
        embedded: { total: 1, changed: 1 },
      },
    });

    const serialized = serializeAdapterDiffReport(report);
    assert.deepEqual(Object.keys(serialized), [
      'schema_version', 'run_id', 'project', 'type', 'generated_at',
      'reference', 'verdict_impact', 'summary', 'items',
    ]);
    assert.equal(serialized.schema_version, 'eyeguard.adapter-diff/1');
    assert.equal(serialized.run_id, 'current');
    assert.equal(serialized.project, 'p');
    assert.equal(serialized.type, 'api');
    assert.equal(serialized.generated_at, report.generatedAt);
    assert.deepEqual(serialized.reference, {
      status: 'previous_run',
      run_id: 'previous',
      created_at: PREV_TIME,
    });
    assert.equal(serialized.verdict_impact, 'none');
    assert.deepEqual(serialized.summary, {
      total: 8,
      same: 1,
      changed: 3,
      added: 1,
      removed: 2,
      no_reference: 0,
      errors: 1,
      by_kind: {
        api: { total: 6, changed: 1 },
        cli: { total: 1, changed: 1 },
        embedded: { total: 1, changed: 1 },
      },
    });
    const serializedItems = serialized.items as Array<Record<string, unknown>>;
    assert.deepEqual(
      serializedItems,
      report.items.map((item) => ({
        kind: item.kind,
        key: item.key,
        scene: item.scene,
        name: item.name,
        status: item.status,
        before_hash: item.beforeHash ?? null,
        after_hash: item.afterHash ?? null,
        before_artifact: item.beforeArtifact ?? null,
        after_artifact: item.afterArtifact ?? null,
        changes: item.changes,
        truncated: item.truncated,
        error: item.error ?? null,
      })),
    );
    assert.equal(serializedItems[2]!.before_hash, null);
    assert.equal(serializedItems[2]!.before_artifact, null);
    assert.equal(serializedItems[2]!.after_hash, added!.afterHash);
    assert.equal(serializedItems[3]!.after_hash, null);
    assert.equal(serializedItems[3]!.error, '请求读取失败：文件不存在');
    assert.equal(serializedItems[0]!.error, null);
    assert.equal(serializedItems[6]!.after_artifact, null);
  });
});

test('适配器差异：无参考空报告全零摘要、参考空字段与枚举标签', async () => {
  await withRoot(async (root) => {
    const report = (await buildAdapterDiffReport(
      configFor(root),
      { runId: 'empty', project: 'p', type: 'web', createdAt: CUR_TIME, scenes: [] },
      path.join(root, 'cur'),
    ))!;
    assert.deepEqual(report.reference, { status: 'none' });
    assert.deepEqual(report.summary, {
      total: 0,
      same: 0,
      changed: 0,
      added: 0,
      removed: 0,
      noReference: 0,
      errors: 0,
      byKind: {
        api: { total: 0, changed: 0 },
        cli: { total: 0, changed: 0 },
        embedded: { total: 0, changed: 0 },
      },
    });
    assert.deepEqual(report.items, []);
    const serialized = serializeAdapterDiffReport(report);
    assert.equal(serialized.schema_version, 'eyeguard.adapter-diff/1');
    assert.equal(serialized.run_id, 'empty');
    assert.equal(serialized.project, 'p');
    assert.equal(serialized.type, 'web');
    assert.deepEqual(serialized.reference, { status: 'none', run_id: null, created_at: null });
    assert.equal(serialized.verdict_impact, 'none');
    assert.deepEqual(serialized.summary, {
      total: 0,
      same: 0,
      changed: 0,
      added: 0,
      removed: 0,
      no_reference: 0,
      errors: 0,
      by_kind: {
        api: { total: 0, changed: 0 },
        cli: { total: 0, changed: 0 },
        embedded: { total: 0, changed: 0 },
      },
    });
    assert.deepEqual(serialized.items, []);
  });

  assert.equal(adapterDiffKindLabel('api'), 'API');
  assert.equal(adapterDiffKindLabel('cli'), 'CLI');
  assert.equal(adapterDiffKindLabel('embedded'), '协议帧');
  const labels = {
    same: '相同',
    changed: '有变化',
    added: '新增',
    removed: '移除',
    no_reference: '无参考',
    error: '读取失败',
  } as const;
  for (const [status, label] of Object.entries(labels)) {
    assert.equal(adapterDiffStatusLabel(status as keyof typeof labels), label, status);
  }
});

test('适配器差异：匹配项与移除项的双侧错误降级与哈希缺失', async () => {
  await withRoot(async (root) => {
    const prevDir = path.join(root, '.eyeguard', 'runs', 'previous');
    const curDir = path.join(root, 'cur');
    const prevScenes = [scene('s', {
      requests: [
        { name: 'before-error', artifact: 'bad-prev.json' },
        { name: 'after-error', artifact: 'ok-prev.json' },
        { name: 'both-error', artifact: 'missing-prev.json' },
        { name: 'removed-error', artifact: 'bad-gone.json' },
      ],
    })];
    const curScenes = [scene('s', {
      requests: [
        { name: 'before-error', artifact: 'ok-cur.json' },
        { name: 'after-error', artifact: 'bad-cur.json' },
        { name: 'both-error', artifact: 'bad-cur2.json' },
      ],
    })];
    await writeResult(prevDir, baseResult('previous', PREV_TIME, prevScenes));
    await writeResult(curDir, baseResult('current', CUR_TIME, curScenes));
    await writeArtifact(prevDir, 'bad-prev.json', '{ bad');
    await writeArtifact(prevDir, 'ok-prev.json', apiArtifact(200, { a: 1 }));
    await writeArtifact(prevDir, 'bad-gone.json', '{ bad3');
    await writeArtifact(curDir, 'ok-cur.json', apiArtifact(200, { a: 2 }));
    await writeArtifact(curDir, 'bad-cur.json', '{ bad2');
    await writeArtifact(curDir, 'bad-cur2.json', '{ bad4');

    const report = (await buildAdapterDiffReport(
      configFor(root),
      { runId: 'current', project: 'p', type: 'api', createdAt: CUR_TIME, scenes: curScenes },
      curDir,
    ))!;
    const [beforeError, afterError, bothError, removedError] = report.items;
    assert.equal(beforeError!.status, 'error');
    assert.equal(beforeError!.error, '请求读取失败：不是有效 JSON');
    assert.equal(beforeError!.beforeHash, undefined);
    assert.match(beforeError!.afterHash ?? '', /^[0-9a-f]{64}$/);
    assert.equal(beforeError!.beforeArtifact, 'bad-prev.json');
    assert.equal(beforeError!.afterArtifact, 'ok-cur.json');
    assert.deepEqual(beforeError!.changes, []);
    assert.equal(beforeError!.truncated, false);

    assert.equal(afterError!.status, 'error');
    assert.equal(afterError!.error, '请求读取失败：不是有效 JSON');
    assert.match(afterError!.beforeHash ?? '', /^[0-9a-f]{64}$/);
    assert.equal(afterError!.afterHash, undefined);
    assert.equal(afterError!.beforeArtifact, 'ok-prev.json');
    assert.equal(afterError!.afterArtifact, 'bad-cur.json');

    assert.equal(bothError!.status, 'error');
    assert.equal(bothError!.error, '请求读取失败：文件不存在');
    assert.equal(bothError!.beforeHash, undefined);
    assert.equal(bothError!.afterHash, undefined);
    assert.equal(bothError!.beforeArtifact, 'missing-prev.json');
    assert.equal(bothError!.afterArtifact, 'bad-cur2.json');

    assert.equal(removedError!.status, 'error');
    assert.equal(removedError!.error, '请求读取失败：不是有效 JSON');
    assert.equal(removedError!.beforeHash, undefined);
    assert.equal(removedError!.afterHash, undefined);
    assert.equal(removedError!.beforeArtifact, 'bad-gone.json');
    assert.equal(removedError!.afterArtifact, undefined);
    assert.deepEqual(removedError!.changes, []);

    assert.equal(report.summary.total, 4);
    assert.equal(report.summary.errors, 4);
    assert.deepEqual(report.summary.byKind, {
      api: { total: 4, changed: 0 },
      cli: { total: 0, changed: 0 },
      embedded: { total: 0, changed: 0 },
    });
  });

  const validErrorField = await pairItem(
    { kind: 'api', artifact: { error: 'boom' } },
    { kind: 'api', artifact: apiArtifact(200, null, {}, { error: 'boom' }) },
  );
  assert.equal(validErrorField.status, 'changed');
  assert.equal(validErrorField.error, undefined);
  assert.deepEqual(validErrorField.changes, [
    { path: '$.status', kind: 'changed', before: 'undefined', after: '200' },
    { path: '$.headers.content-type', kind: 'changed', before: 'undefined', after: 'application/json' },
    { path: '$', kind: 'changed', before: 'undefined', after: 'null' },
  ]);
});
