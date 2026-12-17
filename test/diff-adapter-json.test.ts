import test from 'node:test';
import assert from 'node:assert/strict';

import {
  apiArtifact,
  cliArtifact,
  expectedHash,
  frameArtifact,
  pairItem,
  previewHashSuffix,
} from './diff-adapter-helpers.js';

function textPreview(value: string): string {
  if (value.length <= 320) return value;
  return `${value.slice(0, 307)}…${previewHashSuffix(value)}`;
}

test('适配器差异：JSON 路径、排序、数组增删与类型转换', async () => {
  const objectItem = await pairItem(
    { kind: 'api', artifact: apiArtifact(200, { b: 1, a: 'x', gone: true }) },
    { kind: 'api', artifact: apiArtifact(200, { b: 2, a: 'y', added: null }) },
  );
  assert.deepEqual(objectItem.changes, [
    { path: '$.a', kind: 'changed', before: 'x', after: 'y' },
    { path: '$.added', kind: 'added', after: 'null' },
    { path: '$.b', kind: 'changed', before: '1', after: '2' },
    { path: '$.gone', kind: 'removed', before: 'true' },
  ]);
  assert.equal('before' in objectItem.changes[1]!, false);
  assert.equal('after' in objectItem.changes[3]!, false);
  assert.equal(objectItem.status, 'changed');

  const grown = await pairItem(
    { kind: 'api', artifact: apiArtifact(200, { arr: [0, 1, 2] }) },
    { kind: 'api', artifact: apiArtifact(200, { arr: [0, 1, 2, 3, 4] }) },
  );
  assert.deepEqual(grown.changes, [
    { path: '$.arr[3]', kind: 'added', after: '3' },
    { path: '$.arr[4]', kind: 'added', after: '4' },
  ]);
  const shrunk = await pairItem(
    { kind: 'api', artifact: apiArtifact(200, { arr: [0, 1, 2, 3, 4] }) },
    { kind: 'api', artifact: apiArtifact(200, { arr: [0, 1, 2] }) },
  );
  assert.deepEqual(shrunk.changes, [
    { path: '$.arr[3]', kind: 'removed', before: '3' },
    { path: '$.arr[4]', kind: 'removed', before: '4' },
  ]);

  const types = await pairItem(
    { kind: 'api', artifact: apiArtifact(200, { v: [1, 2], n: null, s: 'text' }) },
    { kind: 'api', artifact: apiArtifact(200, { v: { a: 1 }, n: 0, s: 12 }) },
  );
  assert.deepEqual(types.changes, [
    { path: '$.n', kind: 'changed', before: 'null', after: '0' },
    { path: '$.s', kind: 'changed', before: 'text', after: '12' },
    { path: '$.v', kind: 'changed', before: '[1,2]', after: '{"a":1}' },
  ]);

  const weirdKeys = await pairItem(
    { kind: 'api', artifact: apiArtifact(200, { 'a b': 1, 'x.y': 1, 'q"k': 1, '1num': 1 }) },
    { kind: 'api', artifact: apiArtifact(200, { 'a b': 2, 'x.y': 2, 'q"k': 2, '1num': 2 }) },
  );
  assert.deepEqual(
    weirdKeys.changes.map((change) => change.path),
    ['$["1num"]', '$["a b"]', '$["q\\"k"]', '$["x.y"]'],
  );

  const mixedBody = await pairItem(
    { kind: 'api', artifact: apiArtifact(200, 'hello\r\nworld') },
    { kind: 'api', artifact: apiArtifact(200, { a: 1 }) },
  );
  assert.deepEqual(mixedBody.changes, [
    { path: '$.body', kind: 'changed', before: 'hello\nworld', after: '{"a":1}' },
  ]);
});

test('适配器差异：行尾归一与内容哈希口径', async () => {
  const apiCrlf = await pairItem(
    { kind: 'api', artifact: apiArtifact(200, { a: 'x\r\ny', arr: ['p\r\nq'] }) },
    { kind: 'api', artifact: apiArtifact(200, { a: 'x\ny', arr: ['p\nq'] }) },
  );
  assert.equal(apiCrlf.status, 'same');
  assert.equal(apiCrlf.beforeHash, apiCrlf.afterHash);
  assert.deepEqual(apiCrlf.changes, []);

  const apiTextCrlf = await pairItem(
    { kind: 'api', artifact: apiArtifact(200, 'a\r\nb') },
    { kind: 'api', artifact: apiArtifact(200, 'a\nb') },
  );
  assert.equal(apiTextCrlf.status, 'same');

  const cliCrlf = await pairItem(
    { kind: 'cli', artifact: cliArtifact({ stdout: 'a\r\nb\r\n' }) },
    { kind: 'cli', artifact: cliArtifact({ stdout: 'a\nb\n' }) },
  );
  assert.equal(cliCrlf.status, 'same');
  assert.equal(cliCrlf.beforeHash, cliCrlf.afterHash);

  const expectedApiHash = expectedHash({
    status: 200,
    contentType: undefined,
    body: null,
    truncated: false,
    error: undefined,
  });
  const minimal = await pairItem(
    null,
    { kind: 'api', artifact: { response: { status: 200, body: null } } },
  );
  assert.equal(minimal.afterHash, expectedApiHash);
  assert.equal(minimal.status, 'no_reference');

  const hashed = await pairItem(
    null,
    {
      kind: 'api',
      artifact: {
        response: {
          status: 200,
          body: null,
          body_hash: 'h',
          redacted_hashes: [{ path: '$.x', hash: 'h' }],
        },
      },
    },
  );
  assert.equal(hashed.afterHash, expectedApiHash);

  const cliMinimal = await pairItem(
    null,
    {
      kind: 'cli',
      artifact: {
        command: 'c',
        exit_code: 0,
        signal: null,
        changed_files: ['b', 'a'],
        stdout: 'x\r\n',
        stderr: '',
        stdout_truncated: false,
        stderr_truncated: false,
        error: null,
      },
    },
  );
  assert.equal(
    cliMinimal.afterHash,
    expectedHash({
      command: 'c',
      exitCode: 0,
      signal: null,
      changedFiles: ['a', 'b'],
      stdout: 'x\n',
      stderr: '',
      stdoutTruncated: false,
      stderrTruncated: false,
      error: undefined,
    }),
  );

  const frameMinimal = await pairItem(
    null,
    {
      kind: 'embedded',
      artifact: {
        sent: 'a\r\n',
        response: 'b',
        expectation: { y: 'q\r\n', x: [1] },
        status: 'ok',
        error: null,
      },
    },
  );
  assert.equal(
    frameMinimal.afterHash,
    expectedHash({
      sent: 'a\n',
      response: 'b',
      expectation: { y: 'q\n', x: [1] },
      status: 'ok',
      error: null,
    }),
  );

  const errorOnlySame = await pairItem(
    { kind: 'api', artifact: { error: 'boom' } },
    { kind: 'api', artifact: { error: 'boom' } },
  );
  assert.equal(errorOnlySame.status, 'same');
  assert.equal(errorOnlySame.beforeHash, errorOnlySame.afterHash);
  const errorOnlyDifferent = await pairItem(
    { kind: 'api', artifact: { error: 'boom' } },
    { kind: 'api', artifact: { error: 'bang' } },
  );
  assert.equal(errorOnlyDifferent.status, 'changed');
  assert.deepEqual(errorOnlyDifferent.changes, [
    { path: '$.error', kind: 'changed', before: 'boom', after: 'bang' },
  ]);
});

test('适配器差异：JSON 深度、节点、变更数上限与预览截断', async () => {
  let deepBefore: Record<string, unknown> = { leaf: 1 };
  let deepAfter: Record<string, unknown> = { leaf: 2 };
  for (let index = 0; index < 16; index += 1) {
    deepBefore = { child: deepBefore };
    deepAfter = { child: deepAfter };
  }
  const deep = await pairItem(
    { kind: 'api', artifact: apiArtifact(200, deepBefore) },
    { kind: 'api', artifact: apiArtifact(200, deepAfter) },
  );
  assert.equal(deep.truncated, true);
  assert.equal(deep.changes.length, 1);
  assert.equal(deep.changes[0]!.path, `$${'.child'.repeat(13)}`);
  assert.equal(deep.changes[0]!.kind, 'changed');
  assert.ok(deep.changes[0]!.before?.includes('"leaf":1'));
  assert.ok(deep.changes[0]!.after?.includes('"leaf":2'));

  const equalArray = Array.from({ length: 6000 }, (_, index) => index);
  const equalNodes = await pairItem(
    { kind: 'api', artifact: apiArtifact(200, { arr: equalArray }) },
    { kind: 'api', artifact: apiArtifact(200, { arr: equalArray }) },
  );
  assert.equal(equalNodes.status, 'same');
  assert.deepEqual(equalNodes.changes, []);
  assert.equal(equalNodes.truncated, true);

  const wideBefore = Array.from({ length: 6000 }, (_, index) => index);
  const wideAfter = wideBefore.map((value) => value + 1);
  const wide = await pairItem(
    { kind: 'api', artifact: apiArtifact(200, wideBefore) },
    { kind: 'api', artifact: apiArtifact(200, wideAfter) },
  );
  assert.equal(wide.truncated, true);
  assert.equal(wide.changes.length, 200);
  assert.deepEqual(wide.changes[0], { path: '$[0]', kind: 'changed', before: '0', after: '1' });
  assert.equal(wide.changes[199]!.path, '$[199]');

  const longLeaf = 'x'.repeat(400);
  const longDiff = await pairItem(
    { kind: 'api', artifact: apiArtifact(200, { leaf: longLeaf }) },
    { kind: 'api', artifact: apiArtifact(200, { leaf: `${longLeaf}y` }) },
  );
  assert.equal(longDiff.truncated, true);
  assert.equal(longDiff.changes[0]!.before, textPreview(longLeaf));
  assert.equal(longDiff.changes[0]!.after, textPreview(`${longLeaf}y`));
});
