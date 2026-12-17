import test from 'node:test';
import assert from 'node:assert/strict';

import {
  apiArtifact,
  cliArtifact,
  frameArtifact,
  pairItem,
  previewHashSuffix,
} from './diff-adapter-helpers.js';

function textPreview(value: string): string {
  if (value.length <= 320) return value;
  return `${value.slice(0, 307)}…${previewHashSuffix(value)}`;
}

test('适配器差异：文本行级差异配对、增删与上限截断', async () => {
  const pair = async (before: string, after: string) => pairItem(
    { kind: 'cli', artifact: cliArtifact({ stdout: before }) },
    { kind: 'cli', artifact: cliArtifact({ stdout: after }) },
  );
  const replaced = await pair('a\nb\nc\nold1\nold2\nold3\nz', 'a\nb\nc\nnew1\nz');
  assert.deepEqual(replaced.changes, [
    { path: '$.stdout:line 4', kind: 'changed', before: 'old1', after: 'new1' },
    { path: '$.stdout:line 5', kind: 'removed', before: 'old2' },
    { path: '$.stdout:line 6', kind: 'removed', before: 'old3' },
  ]);

  const moreAdded = await pair('a\nold\nz', 'a\nnew1\nnew2\nnew3\nz');
  assert.deepEqual(moreAdded.changes, [
    { path: '$.stdout:line 2', kind: 'changed', before: 'old', after: 'new1' },
    { path: '$.stdout:line 3', kind: 'added', after: 'new2' },
    { path: '$.stdout:line 4', kind: 'added', after: 'new3' },
  ]);

  const inserted = await pair('a\nz', 'a\nnew1\nnew2\nz');
  assert.deepEqual(inserted.changes, [
    { path: '$.stdout:line 2', kind: 'added', after: 'new1' },
    { path: '$.stdout:line 3', kind: 'added', after: 'new2' },
  ]);

  const removed = await pair('a\nold1\nold2\nz', 'a\nz');
  assert.deepEqual(removed.changes, [
    { path: '$.stdout:line 2', kind: 'removed', before: 'old1' },
    { path: '$.stdout:line 3', kind: 'removed', before: 'old2' },
  ]);

  const trailing = await pair('a\n', 'a');
  assert.deepEqual(trailing.changes, [{ path: '$.stdout:line 2', kind: 'removed', before: '' }]);
  assert.equal('after' in trailing.changes[0]!, false);

  const emptyToText = await pair('', 'x');
  assert.deepEqual(emptyToText.changes, [
    { path: '$.stdout:line 1', kind: 'changed', before: '', after: 'x' },
  ]);

  const same = await pair('same', 'same');
  assert.equal(same.status, 'same');
  assert.deepEqual(same.changes, []);

  const boundaryLines = Array.from({ length: 500 }, (_, index) => `a${index}`).join('\n');
  const boundaryAfter = Array.from({ length: 500 }, (_, index) => `b${index}`).join('\n');
  const boundary = await pair(boundaryLines, boundaryAfter);
  assert.equal(boundary.truncated, true);
  assert.equal(boundary.changes.length, 200);
  assert.equal(boundary.changes[0]!.path, '$.stdout:line 1');
  assert.equal(boundary.changes[199]!.path, '$.stdout:line 200');
  assert.deepEqual(boundary.changes[0], {
    path: '$.stdout:line 1',
    kind: 'changed',
    before: 'a0',
    after: 'b0',
  });

  const bigBefore = `${'a'.repeat(4000)}\n${Array(500).fill('x').join('\n')}`;
  const bigAfter = `${'b'.repeat(4000)}\n${Array(500).fill('x').join('\n')}`;
  const big = await pair(bigBefore, bigAfter);
  assert.equal(big.truncated, true);
  assert.deepEqual(big.changes, [
    {
      path: '$.stdout',
      kind: 'changed',
      before: textPreview('a'.repeat(4000)),
      after: textPreview('b'.repeat(4000)),
    },
  ]);

  const oneSideBig = Array.from({ length: 501 }, (_, index) => `word${index}`).join('\n');
  const oneSide = await pair(oneSideBig, 'short');
  assert.equal(oneSide.truncated, true);
  assert.deepEqual(oneSide.changes, [
    {
      path: '$.stdout',
      kind: 'changed',
      before: textPreview(oneSideBig.slice(0, 4000)),
      after: 'short',
    },
  ]);
});

test('适配器差异：行级预览截断与总长/单行边界', async () => {
  const pair = async (before: string, after: string) => pairItem(
    { kind: 'cli', artifact: cliArtifact({ stdout: before }) },
    { kind: 'cli', artifact: cliArtifact({ stdout: after }) },
  );
  const longLines = await pair('a'.repeat(330), 'b'.repeat(330));
  assert.equal(longLines.truncated, true);
  assert.deepEqual(longLines.changes, [
    {
      path: '$.stdout:line 1',
      kind: 'changed',
      before: textPreview('a'.repeat(330)),
      after: textPreview('b'.repeat(330)),
    },
  ]);

  const oneLong = await pair('a'.repeat(321), 'b');
  assert.equal(oneLong.truncated, true);
  assert.equal(oneLong.changes[0]!.before, textPreview('a'.repeat(321)));
  assert.equal(oneLong.changes[0]!.after, 'b');

  const totalLongLinesShort = await pair(
    `${'a'.repeat(200)}\n${'b'.repeat(200)}`,
    `${'a'.repeat(200)}\n${'c'.repeat(200)}`,
  );
  assert.equal(totalLongLinesShort.truncated, false);
  assert.deepEqual(totalLongLinesShort.changes, [
    {
      path: '$.stdout:line 2',
      kind: 'changed',
      before: 'b'.repeat(200),
      after: 'c'.repeat(200),
    },
  ]);
});

test('适配器差异：CLI 字段、变更文件集合与截断标志', async () => {
  const full = await pairItem(
    {
      kind: 'cli',
      artifact: cliArtifact({
        command: 'a',
        exit_code: 0,
        signal: null,
        changed_files: ['a', 'c'],
        stdout: 'same\n',
        stderr: 'e1\n',
        error: null,
      }),
    },
    {
      kind: 'cli',
      artifact: cliArtifact({
        command: 'b',
        exit_code: 2,
        signal: 'SIGTERM',
        changed_files: ['b', 'c', 'd'],
        stdout: 'same\n',
        stderr: 'e2\n',
        error: 'oops',
      }),
    },
  );
  assert.equal(full.status, 'changed');
  assert.equal(full.truncated, false);
  assert.deepEqual(full.changes, [
    { path: '$.command', kind: 'changed', before: 'a', after: 'b' },
    { path: '$.exitCode', kind: 'changed', before: '0', after: '2' },
    { path: '$.signal', kind: 'changed', before: 'null', after: 'SIGTERM' },
    { path: '$.error', kind: 'changed', before: 'undefined', after: 'oops' },
    { path: '$.changedFiles', kind: 'added', after: 'b' },
    { path: '$.changedFiles', kind: 'added', after: 'd' },
    { path: '$.changedFiles', kind: 'removed', before: 'a' },
    { path: '$.stderr:line 1', kind: 'changed', before: 'e1', after: 'e2' },
  ]);

  const sortedSame = await pairItem(
    { kind: 'cli', artifact: cliArtifact({ changed_files: ['b', 'a'] }) },
    { kind: 'cli', artifact: cliArtifact({ changed_files: ['a', 'b'] }) },
  );
  assert.equal(sortedSame.status, 'same');
  assert.equal(sortedSame.beforeHash, sortedSame.afterHash);

  const defaultSame = await pairItem(
    { kind: 'cli', artifact: { command: 'c', exit_code: null, changed_files: [], stdout: '', stderr: '' } },
    {
      kind: 'cli',
      artifact: {
        command: 'c',
        exit_code: null,
        signal: null,
        changed_files: [],
        stdout: '',
        stderr: '',
        stdout_truncated: false,
        stderr_truncated: false,
        error: null,
      },
    },
  );
  assert.equal(defaultSame.status, 'same');

  const flagCases: Array<[string, Record<string, unknown>, Record<string, unknown>, boolean, boolean]> = [
    ['stdout-before', { stdout_truncated: true }, { stdout_truncated: false }, true, true],
    ['stdout-after', { stdout_truncated: false }, { stdout_truncated: true }, true, true],
    ['stderr-before', { stderr_truncated: true }, { stderr_truncated: false }, true, true],
    ['stderr-after', { stderr_truncated: false }, { stderr_truncated: true }, true, true],
    ['both-true', { stdout_truncated: true }, { stdout_truncated: true }, true, false],
    ['both-false', { stdout_truncated: false }, { stdout_truncated: false }, false, false],
  ];
  for (const [label, beforeExtra, afterExtra, truncated, changed] of flagCases) {
    const item = await pairItem(
      { kind: 'cli', artifact: cliArtifact({ stdout: 'x', ...beforeExtra }) },
      { kind: 'cli', artifact: cliArtifact({ stdout: 'x', ...afterExtra }) },
    );
    assert.equal(item.truncated, truncated, label);
    assert.equal(item.status, changed ? 'changed' : 'same', label);
  }
});

test('适配器差异：API 状态/头/错误/哈希与正文类型分支', async () => {
  const fields = await pairItem(
    {
      kind: 'api',
      artifact: apiArtifact(200, null, { headers: { 'Content-Type': 'application/json' } }, { error: 'old' }),
    },
    {
      kind: 'api',
      artifact: apiArtifact(201, null, { headers: { 'content-type': 'text/plain' } }, { error: 'new' }),
    },
  );
  assert.deepEqual(fields.changes, [
    { path: '$.status', kind: 'changed', before: '200', after: '201' },
    { path: '$.headers.content-type', kind: 'changed', before: 'application/json', after: 'text/plain' },
    { path: '$.error', kind: 'changed', before: 'old', after: 'new' },
  ]);

  const headerCase = await pairItem(
    { kind: 'api', artifact: apiArtifact(200, null, { headers: { 'Content-Type': 'application/json' } }) },
    { kind: 'api', artifact: apiArtifact(200, null, { headers: { 'content-type': 'application/json' } }) },
  );
  assert.equal(headerCase.status, 'same');

  const headerAdded = await pairItem(
    { kind: 'api', artifact: apiArtifact(200, null, { headers: undefined }) },
    { kind: 'api', artifact: apiArtifact(200, null, { headers: { 'Content-Type': 'application/json' } }) },
  );
  assert.deepEqual(headerAdded.changes, [
    { path: '$.headers.content-type', kind: 'changed', before: 'undefined', after: 'application/json' },
  ]);

  const bodyText = await pairItem(
    { kind: 'api', artifact: apiArtifact(200, 'a\nold\nz') },
    { kind: 'api', artifact: apiArtifact(200, 'a\nnew\nz') },
  );
  assert.deepEqual(bodyText.changes, [
    { path: '$.body:line 2', kind: 'changed', before: 'old', after: 'new' },
  ]);

  const hashFallback = await pairItem(
    { kind: 'api', artifact: apiArtifact(200, { ok: true }, { body_hash: 'h1' }) },
    { kind: 'api', artifact: apiArtifact(200, { ok: true }, { body_hash: 'h2' }) },
  );
  assert.equal(hashFallback.beforeHash, hashFallback.afterHash);
  assert.equal(hashFallback.status, 'changed');
  assert.deepEqual(hashFallback.changes, [
    { path: '$.body', kind: 'changed', before: '[REDACTED]', after: '[REDACTED]' },
  ]);

  const hashAndBody = await pairItem(
    { kind: 'api', artifact: apiArtifact(200, { ok: true }, { body_hash: 'h1' }) },
    { kind: 'api', artifact: apiArtifact(200, { ok: false }, { body_hash: 'h2' }) },
  );
  assert.deepEqual(hashAndBody.changes, [
    { path: '$.ok', kind: 'changed', before: 'true', after: 'false' },
  ]);

  const redacted = await pairItem(
    {
      kind: 'api',
      artifact: apiArtifact(200, { ok: true }, {
        body_hash: 'h1',
        redacted_hashes: [
          { path: '$.password', hash: 'old' },
          { path: '$.same', hash: 's' },
          { path: '$.onlyBefore', hash: 'b' },
        ],
      }),
    },
    {
      kind: 'api',
      artifact: apiArtifact(200, { ok: true }, {
        body_hash: 'h2',
        redacted_hashes: [
          { path: '$.password', hash: 'new' },
          { path: '$.same', hash: 's' },
          { path: '$.onlyAfter', hash: 'a' },
        ],
      }),
    },
  );
  assert.equal(redacted.beforeHash, redacted.afterHash);
  assert.deepEqual(redacted.changes, [
    { path: '$.password', kind: 'changed', before: '[REDACTED]', after: '[REDACTED]' },
  ]);

  const oneSideRedacted = await pairItem(
    {
      kind: 'api',
      artifact: apiArtifact(200, { ok: true }, { redacted_hashes: [{ path: '$.x', hash: 'h' }] }),
    },
    { kind: 'api', artifact: apiArtifact(200, { ok: true }) },
  );
  assert.equal(oneSideRedacted.status, 'same');
  assert.deepEqual(oneSideRedacted.changes, []);

  const sameRedacted = await pairItem(
    { kind: 'api', artifact: apiArtifact(200, { ok: true }, { redacted_hashes: [{ path: '$.x', hash: 'h' }] }) },
    { kind: 'api', artifact: apiArtifact(200, { ok: true }, { redacted_hashes: [{ path: '$.x', hash: 'h' }] }) },
  );
  assert.equal(sameRedacted.status, 'same');

  const apiFlagCases: Array<[Record<string, unknown>, Record<string, unknown>, boolean, boolean]> = [
    [{ text_truncated: true }, { text_truncated: false }, true, true],
    [{ text_truncated: false }, { text_truncated: true }, true, true],
    [{ text_truncated: true }, { text_truncated: true }, true, false],
    [{ text_truncated: false }, { text_truncated: false }, false, false],
  ];
  for (const [beforeExtra, afterExtra, truncated, changed] of apiFlagCases) {
    const item = await pairItem(
      { kind: 'api', artifact: apiArtifact(200, { ok: true }, beforeExtra) },
      { kind: 'api', artifact: apiArtifact(200, { ok: true }, afterExtra) },
    );
    assert.equal(item.truncated, truncated);
    assert.equal(item.status, changed ? 'changed' : 'same');
  }
});

test('适配器差异：协议帧 sent/response/expectation/status/error 比较', async () => {
  const item = await pairItem(
    {
      kind: 'embedded',
      artifact: frameArtifact({
        sent: 'hi\r\nthere',
        response: 'pong',
        expectation: { a: 'x\r\n', nested: ['1\r\n'] },
        status: 'ok',
        error: null,
      }),
    },
    {
      kind: 'embedded',
      artifact: frameArtifact({
        sent: 'hi\nthere!',
        response: 'pong2',
        expectation: { a: 'x\n2', nested: ['1\n'] },
        status: 'mismatch',
        error: 'bad',
      }),
    },
  );
  assert.equal(item.status, 'changed');
  assert.equal(item.truncated, false);
  assert.deepEqual(item.changes, [
    { path: '$.sent:line 2', kind: 'changed', before: 'there', after: 'there!' },
    { path: '$.response:line 1', kind: 'changed', before: 'pong', after: 'pong2' },
    { path: '$.a', kind: 'changed', before: 'x\n', after: 'x\n2' },
    { path: '$.status', kind: 'changed', before: 'ok', after: 'mismatch' },
    { path: '$.error', kind: 'changed', before: 'null', after: 'bad' },
  ]);

  const sameCrlf = await pairItem(
    {
      kind: 'embedded',
      artifact: frameArtifact({
        sent: 'a\r\nb',
        response: 'r\r\ns',
        expectation: { x: 'p\r\nq', arr: ['m\r\nn'] },
        status: 'ok',
        error: null,
      }),
    },
    {
      kind: 'embedded',
      artifact: frameArtifact({
        sent: 'a\nb',
        response: 'r\ns',
        expectation: { x: 'p\nq', arr: ['m\nn'] },
        status: 'ok',
        error: null,
      }),
    },
  );
  assert.equal(sameCrlf.status, 'same');
  assert.equal(sameCrlf.beforeHash, sameCrlf.afterHash);
  assert.equal(sameCrlf.truncated, false);

  const absentResponse = await pairItem(
    { kind: 'embedded', artifact: { sent: 'a', status: 'ok' } },
    { kind: 'embedded', artifact: { sent: 'a', response: null, status: 'ok', error: null } },
  );
  assert.equal(absentResponse.status, 'same');

  const primitiveExpectation = await pairItem(
    { kind: 'embedded', artifact: frameArtifact({ expectation: 1 }) },
    { kind: 'embedded', artifact: frameArtifact({ expectation: 2 }) },
  );
  assert.deepEqual(primitiveExpectation.changes, [
    { path: '$', kind: 'changed', before: '1', after: '2' },
  ]);
});
