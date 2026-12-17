import test from 'node:test';
import assert from 'node:assert/strict';

import {
  apiArtifact,
  cliArtifact,
  pairItem,
  previewHashSuffix,
  redactedPreview,
} from './diff-adapter-helpers.js';

test('适配器差异：文本脱敏覆盖 Bearer/Basic/JWT 与 CRLF 归一', async () => {
  const before = [
    'Authorization: Bearer old-secret-123',
    'basic dXNlcjpwYXNz==',
    'jwt eyJhbGciOi.eyJzdWIiOi.SflKxwRJSMeKKF2QT4fwpMeJf',
  ].join('\n');
  const after = [
    'Authorization: Bearer new-secret-456',
    'basic bmV3OnNlY3JldA==',
    'jwt eyJhbGciOi.eyJzdWIiOi.AbCdEfGhIjKlMnOpQrStUv',
  ].join('\n');
  const item = await pairItem(
    { kind: 'cli', artifact: cliArtifact({ stdout: before }) },
    { kind: 'cli', artifact: cliArtifact({ stdout: after }) },
  );
  assert.equal(item.status, 'changed');
  assert.equal(item.truncated, false);
  assert.deepEqual(item.changes, [
    {
      path: '$.stdout:line 1',
      kind: 'changed',
      before: 'Authorization: [REDACTED]',
      after: 'Authorization: [REDACTED]',
    },
    { path: '$.stdout:line 2', kind: 'changed', before: 'basic [REDACTED]', after: 'basic [REDACTED]' },
    { path: '$.stdout:line 3', kind: 'changed', before: 'jwt [REDACTED]', after: 'jwt [REDACTED]' },
  ]);

  const crlf = await pairItem(
    { kind: 'cli', artifact: cliArtifact({ stdout: 'a\r\nb\r\n' }) },
    { kind: 'cli', artifact: cliArtifact({ stdout: 'a\nb\nc\r\n' }) },
  );
  assert.equal(crlf.status, 'changed');
  assert.deepEqual(crlf.changes, [{ path: '$.stdout:line 3', kind: 'added', after: 'c' }]);
  assert.equal('before' in crlf.changes[0]!, false);
});

test('适配器差异：赋值脱敏覆盖引号、块标量、集合、序列、注释、参数与嵌套引用', async () => {
  const cases: Array<[string, string]> = [
    ['password: secret', 'password: [REDACTED]'],
    ['password = "a b"', 'password = [REDACTED]'],
    ['password: "a\\"b" rest', 'password: [REDACTED] rest'],
    ["password: 'a\\'b'", 'password: [REDACTED]'],
    ['password: "unterminated', 'password: [REDACTED]'],
    ["password: 'unterminated", 'password: [REDACTED]'],
    ['"password": "secret"', '"password": [REDACTED]'],
    ["'password': 'secret'", "'password': [REDACTED]"],
    ['password: |\n  one\n  two\nnext: ok', 'password: [REDACTED]\n[REDACTED]\n[REDACTED]\nnext: ok'],
    [
      'password: >- # note\n  one\n\n  two\nnext: ok',
      'password: [REDACTED]\n[REDACTED]\n\n[REDACTED]\nnext: ok',
    ],
    ['password: |\n  only', 'password: [REDACTED]\n[REDACTED]'],
    ['password: |', 'password: [REDACTED]'],
    ['password: {a: 1, q: "x]y"} tail', 'password: [REDACTED] tail'],
    ['password: {q: "a\\"b", s: \'c]d\'} tail', 'password: [REDACTED] tail'],
    ['password: [1, 2} tail', 'password: [REDACTED]'],
    ['password: {a: [1', 'password: [REDACTED]'],
    ['password: abc, def; ghi] jkl}', 'password: [REDACTED], def; ghi] jkl}'],
    ['tokens:\n  - a\n  - b\nnext: ok', 'tokens:\n  [REDACTED]\n[REDACTED]\nnext: ok'],
    ['tokens:\n- a\n- b\nnext: ok', 'tokens:\n[REDACTED]\n[REDACTED]\nnext: ok'],
    ['password: # c\n  actual\nnext: x', 'password: # c\n  [REDACTED]\nnext: x'],
    ['password: # trailing', 'password: # trailing'],
    ['password: # c\nnext: x', 'password: # c\nnext: x'],
    ['curl --token=abc -H x', 'curl --token=[REDACTED] -H x'],
    ['curl --password secret rest', 'curl --password [REDACTED] rest'],
    ['tool -token abc', 'tool -token [REDACTED]'],
    ['token abc', 'token abc'],
    ['["password"] = "abc"', '["password"] = [REDACTED]'],
    ["('password') = 'abc'", "('password') = [REDACTED]"],
    ['"token = abc"', '"token = [REDACTED]"'],
    ["'token = abc'", "'token = [REDACTED]'"],
    ['"hello: token = abc"', '"hello: token = [REDACTED]"'],
    ["'it\\'s token = abc'", "'it\\'s token = [REDACTED]'"],
    ["'path\\\\to token = abc'", "'path\\\\to token = [REDACTED]'"],
    ['"token\\q" = abc', '"token\\q" = [REDACTED]'],
    ['"\\u0070assword": x', '"\\u0070assword": [REDACTED]'],
    ["'\\x70assword' = x", "'\\x70assword' = [REDACTED]"],
    ['password: a, token=b', 'password: [REDACTED], token=[REDACTED]'],
    ['password: "token=x"', 'password: [REDACTED]'],
  ];
  for (const [input, expected] of cases) {
    assert.equal(await redactedPreview(input), expected, input);
  }
});

test('适配器差异：JSON 键脱敏、路径转义与动态敏感键', async () => {
  const longSecret = `authorization_${'a'.repeat(40)}`;
  const charsetSecret = `session${'b'.repeat(25)}`;
  const beforeBody = {
    password: 'old-password',
    nested: { token: 'old-token', keep: 1 },
    list: [{ secret: 's1' }],
    'token-value': 'old-token-value',
    'weird key': 'x',
    [longSecret]: 'long-secret',
    [charsetSecret]: 'charset-secret',
  };
  const afterBody = {
    password: 'new-password',
    nested: { token: 'new-token', keep: 2 },
    list: [{ secret: 's2' }],
    'token-value': 'new-token-value',
    'weird key': 'y',
    [longSecret]: 'long-secret-2',
    [charsetSecret]: 'charset-secret-2',
  };
  const item = await pairItem(
    { kind: 'api', artifact: apiArtifact(200, beforeBody) },
    { kind: 'api', artifact: apiArtifact(200, afterBody) },
  );
  assert.equal(item.status, 'changed');
  const byPath = new Map(item.changes.map((change) => [change.path, change]));
  assert.deepEqual(byPath.get('$.password'), {
    path: '$.password',
    kind: 'changed',
    before: '[REDACTED]',
    after: '[REDACTED]',
  });
  assert.deepEqual(byPath.get('$.nested.token'), {
    path: '$.nested.token',
    kind: 'changed',
    before: '[REDACTED]',
    after: '[REDACTED]',
  });
  assert.deepEqual(byPath.get('$.list[0].secret'), {
    path: '$.list[0].secret',
    kind: 'changed',
    before: '[REDACTED]',
    after: '[REDACTED]',
  });
  assert.deepEqual(byPath.get('$["token-value"]'), {
    path: '$[\"token-value\"]',
    kind: 'changed',
    before: '[REDACTED]',
    after: '[REDACTED]',
  });
  assert.deepEqual(byPath.get('$["weird key"]'), {
    path: '$["weird key"]',
    kind: 'changed',
    before: 'x',
    after: 'y',
  });
  assert.deepEqual(byPath.get('$.nested.keep'), {
    path: '$.nested.keep',
    kind: 'changed',
    before: '1',
    after: '2',
  });
  assert.equal(item.changes.filter((change) => change.path === '$["[REDACTED]"]').length, 2);
  const text = JSON.stringify(item.changes);
  for (const secret of [
    'old-password', 'new-password', 'old-token', 'new-token', 's1', 's2',
    'old-token-value', 'new-token-value', 'long-secret', 'charset-secret',
  ]) {
    assert.ok(!text.includes(secret), `差异不应泄漏 ${secret}`);
  }

  const numeric = await pairItem(
    { kind: 'api', artifact: apiArtifact(200, { token: [1, 2] }) },
    { kind: 'api', artifact: apiArtifact(200, { token: [1, 3] }) },
  );
  assert.deepEqual(numeric.changes, [
    { path: '$.token[1]', kind: 'changed', before: '[REDACTED]', after: '[REDACTED]' },
  ]);
  assert.equal(numeric.truncated, false);

  const embedded = await pairItem(
    { kind: 'api', artifact: apiArtifact(200, { msg: 'password: old Bearer oldtok' }) },
    { kind: 'api', artifact: apiArtifact(200, { msg: 'password: new Bearer newtok' }) },
  );
  assert.deepEqual(embedded.changes, [
    { path: '$.msg', kind: 'changed', before: 'password: [REDACTED]', after: 'password: [REDACTED]' },
  ]);
});

test('适配器差异：预览截断边界、哈希后缀与敏感值不截断', async () => {
  const long320 = 'a'.repeat(320);
  const long321 = `${long320}b`;
  const boundary = await pairItem(
    { kind: 'api', artifact: apiArtifact(200, { msg: long320 }) },
    { kind: 'api', artifact: apiArtifact(200, { msg: long321 }) },
  );
  assert.equal(boundary.changes[0]!.before, long320);
  assert.equal(boundary.changes[0]!.before?.length, 320);
  assert.equal(boundary.changes[0]!.after, `${'a'.repeat(307)}…${previewHashSuffix(long321)}`);
  assert.equal(boundary.changes[0]!.after?.length, 320);
  assert.equal(boundary.truncated, true);

  const beforeLong = 'b'.repeat(321);
  const afterShort = 'b'.repeat(320);
  const truncBefore = await pairItem(
    { kind: 'api', artifact: apiArtifact(200, { msg: beforeLong }) },
    { kind: 'api', artifact: apiArtifact(200, { msg: afterShort }) },
  );
  assert.equal(truncBefore.changes[0]!.before, `${'b'.repeat(307)}…${previewHashSuffix(beforeLong)}`);
  assert.equal(truncBefore.changes[0]!.after, afterShort);
  assert.equal(truncBefore.truncated, true);

  const truncAfter = await pairItem(
    { kind: 'api', artifact: apiArtifact(200, { msg: afterShort }) },
    { kind: 'api', artifact: apiArtifact(200, { msg: beforeLong }) },
  );
  assert.equal(truncAfter.truncated, true);

  const sameLength = await pairItem(
    { kind: 'api', artifact: apiArtifact(200, { msg: long320 }) },
    { kind: 'api', artifact: apiArtifact(200, { msg: `${'a'.repeat(319)}z` }) },
  );
  assert.equal(sameLength.truncated, false);
  assert.equal(sameLength.changes[0]!.before, long320);
  assert.equal(sameLength.changes[0]!.after, `${'a'.repeat(319)}z`);

  const sensitiveLong = await pairItem(
    { kind: 'api', artifact: apiArtifact(200, { password: 'p'.repeat(500) }) },
    { kind: 'api', artifact: apiArtifact(200, { password: 'q'.repeat(500) }) },
  );
  assert.deepEqual(sensitiveLong.changes, [
    { path: '$.password', kind: 'changed', before: '[REDACTED]', after: '[REDACTED]' },
  ]);
  assert.equal(sensitiveLong.truncated, false);
});
