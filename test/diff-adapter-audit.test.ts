// @ts-nocheck
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readdir, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';

import {
  apiArtifact,
  baseResult,
  cliArtifact,
  configFor,
  frameArtifact,
  pairItem,
  redactedPreview,
  withRoot,
  writeArtifact,
  writeResult,
} from './diff-adapter-helpers.js';
import { buildAdapterDiffReport } from '../src/diff/adapter.js';

test('W-005 diff-adapter 第 1 批：敏感键矩阵与赋值/块/流/序列解析边界', async () => {
  // 敏感键全部变体必须脱敏；带非法分隔字符的近似键不得误判为敏感
  const fieldPath = (key: string): string => (
    /^[A-Za-z_$][\w$]*$/.test(key) ? `$.${key}` : `$[${JSON.stringify(key)}]`
  );
  for (const key of [
    'apikey', 'api-key', 'api_key',
    'accesskey', 'access-key', 'access_key',
    'privatekey', 'private-key', 'private_key',
    'authorization', 'cookie', 'token', 'password', 'passwd', 'secret', 'session',
  ]) {
    const item = await pairItem(
      { kind: 'api', artifact: apiArtifact(200, { [key]: 'old-value' }) },
      { kind: 'api', artifact: apiArtifact(200, { [key]: 'new-value' }) },
    );
    assert.deepEqual(item.changes, [
      { path: fieldPath(key), kind: 'changed', before: '[REDACTED]', after: '[REDACTED]' },
    ], key);
  }
  for (const key of ['apixkey', 'accessxkey', 'privatexkey']) {
    const item = await pairItem(
      { kind: 'api', artifact: apiArtifact(200, { [key]: 'old-value' }) },
      { kind: 'api', artifact: apiArtifact(200, { [key]: 'new-value' }) },
    );
    assert.deepEqual(item.changes, [
      { path: fieldPath(key), kind: 'changed', before: 'old-value', after: 'new-value' },
    ], key);
  }

  // 双引号键含非法 JSON 转义 \x 时 JSON 分支应失败回退 raw（不得被单引号解码误判为 password）
  for (const input of [
    '"pass\\x77ord": x',
    '"pass\\x77ord" = x',
  ]) {
    assert.equal(await redactedPreview(input), input, input);
  }
  // 单引号键的 \u 四位解码与 \x 两位解码都要生效
  assert.equal(await redactedPreview("'\\u0070assword' = x"), "'\\u0070assword' = [REDACTED]");
  assert.equal(await redactedPreview("'\\x70assword' = x"), "'\\x70assword' = [REDACTED]");

  // 引号值内含空格/逗号/冒号/井号时必须扫描到配对引号
  const quoted: Array<[string, string]> = [
    ["password: 'a b, c' tail", 'password: [REDACTED] tail'],
    ['password: "a b, c" tail', 'password: [REDACTED] tail'],
    ["password: 'a: b # c' tail", 'password: [REDACTED] tail'],
    ['password: "a\\" b, c" tail', 'password: [REDACTED] tail'],
  ];
  for (const [input, expected] of quoted) assert.equal(await redactedPreview(input), expected, input);

  // 块标量头组合、空白行、缩进边界与 CRLF
  const blocks: Array<[string, string]> = [
    ['password: |2\n  a\nnext: x', 'password: [REDACTED]\n[REDACTED]\nnext: x'],
    ['password: >2-\n  a\nnext: x', 'password: [REDACTED]\n[REDACTED]\nnext: x'],
    ['password: |+\n  a\nnext: x', 'password: [REDACTED]\n[REDACTED]\nnext: x'],
    ['password: >-2\n  a\nnext: x', 'password: [REDACTED]\n[REDACTED]\nnext: x'],
    ['password: |2-   # c\n  a\nnext: x', 'password: [REDACTED]\n[REDACTED]\nnext: x'],
    ['password: |\t# c\n  a\nnext: x', 'password: [REDACTED]\n[REDACTED]\nnext: x'],
    ['password: |\r\n  a\r\nnext: x', 'password: [REDACTED]\n[REDACTED]\nnext: x'],
    ['password: |\n  a\n   \n\t\n  b\nnext: x', 'password: [REDACTED]\n[REDACTED]\n[REDACTED]\n[REDACTED]\n[REDACTED]\nnext: x'],
    ['password: |\n  a\n bad\nnext: x', 'password: [REDACTED]\n[REDACTED]\n bad\nnext: x'],
  ];
  for (const [input, expected] of blocks) assert.equal(await redactedPreview(input), expected, input);

  // 流式集合：平衡嵌套/引号内括号/不匹配闭合与额外闭合
  const flow: Array<[string, string]> = [
    ['password: [1, 2] tail', 'password: [REDACTED] tail'],
    ['password: [1, [2, 3]] tail', 'password: [REDACTED] tail'],
    ['password: {a: [1, {b: "x}y"}], c: \'q]r\'} tail', 'password: [REDACTED] tail'],
    ['password: {a: [1, 2} tail', 'password: [REDACTED]'],
    ['password: {a: 1] tail', 'password: [REDACTED]'],
    ['password: {a: 1}} tail', 'password: [REDACTED]} tail'],
    ['password: ["a\\"] b", \'c\\\'d\'] tail', 'password: [REDACTED] tail'],
  ];
  for (const [input, expected] of flow) assert.equal(await redactedPreview(input), expected, input);

  // 序列与命令行风格、注释换行与缩进
  const sequences: Array<[string, string]> = [
    ['password: -abc, keep', 'password: [REDACTED], keep'],
    ['password: -x, keep', 'password: [REDACTED], keep'],
    ['password: - a', 'password: [REDACTED]'],
    ['password: -\nnext: x', 'password: [REDACTED]\nnext: x'],
    ['tool --password\tsecret rest', 'tool --password\t[REDACTED] rest'],
    ['tool --password', 'tool --password'],
    ['tool --password   ', 'tool --password   '],
    ['password: # c\n\tactual\nnext: x', 'password: # c\n\t[REDACTED]\nnext: x'],
    ['password: # c\n\nnext: x', 'password: # c\n\nnext: x'],
  ];
  for (const [input, expected] of sequences) assert.equal(await redactedPreview(input), expected, input);
});

test('W-005 diff-adapter 第 2 批：动态敏感键路径、节点上限、标头与截断传播', async () => {
  // 动态敏感键：长键/合法字符集键路径显示 [REDACTED]；阈值边界必须精确
  const longAt40 = `token ${'a'.repeat(34)}`; // 长度 40，含空格不满足 charset，不应视为 dynamic secret
  const longAt41 = `token ${'a'.repeat(35)}`; // 长度 41，满足 >40
  const prefixSpaceCharset = `token ${'a'.repeat(24)}`; // 尾部 24 位 charset，但整串含空格
  const suffixAfterCharset = `token${'a'.repeat(19)} `; // 前 24 位 charset，但尾部含空格
  for (const [key, expectedPath] of [
    [longAt40, `$[${JSON.stringify(longAt40)}]`],
    [longAt41, '$["[REDACTED]"]'],
    [prefixSpaceCharset, `$[${JSON.stringify(prefixSpaceCharset)}]`],
    [suffixAfterCharset, `$[${JSON.stringify(suffixAfterCharset)}]`],
  ]) {
    const item = await pairItem(
      { kind: 'api', artifact: apiArtifact(200, { [key]: 'old' }) },
      { kind: 'api', artifact: apiArtifact(200, { [key]: 'new' }) },
    );
    assert.equal(item.changes[0]?.path, expectedPath, key);
    assert.equal(item.changes[0]?.before, '[REDACTED]');
  }

  // JSON 节点上限边界：恰好 5000 个节点不截断，5001 才截断
  const atLimit = { arr: Array.from({ length: 4998 }, (_, index) => index) };
  const atLimitItem = await pairItem(
    { kind: 'api', artifact: apiArtifact(200, atLimit) },
    { kind: 'api', artifact: apiArtifact(200, atLimit) },
  );
  assert.equal(atLimitItem.truncated, false);
  const overLimit = { arr: Array.from({ length: 4999 }, (_, index) => index) };
  const overLimitItem = await pairItem(
    { kind: 'api', artifact: apiArtifact(200, overLimit) },
    { kind: 'api', artifact: apiArtifact(200, overLimit) },
  );
  assert.equal(overLimitItem.truncated, true);

  // headers 里非 content-type 字段在前时，必须按名称查找 content-type 而不是取第一个
  const headersFirst = await pairItem(
    { kind: 'api', artifact: apiArtifact(200, null, { headers: { 'x-other': 'before', 'Content-Type': 'application/json' } }) },
    { kind: 'api', artifact: apiArtifact(200, null, { headers: { 'x-other': 'after', 'Content-Type': 'application/json' } }) },
  );
  assert.equal(headersFirst.status, 'same');
  assert.deepEqual(headersFirst.changes, []);

  // 相同超长多行文本不得因 LCS 逻辑进入截断分支；文本差异截断必须向上传播到 item.truncated
  const hugeSame = Array.from({ length: 501 }, (_, index) => `line-${index}`).join('\n');
  const sameLarge = await pairItem(
    { kind: 'api', artifact: apiArtifact(200, hugeSame) },
    { kind: 'api', artifact: apiArtifact(200, hugeSame) },
  );
  assert.equal(sameLarge.status, 'same');
  assert.equal(sameLarge.truncated, false);
  assert.deepEqual(sameLarge.changes, []);

  const longApiText = await pairItem(
    { kind: 'api', artifact: apiArtifact(200, 'a'.repeat(400)) },
    { kind: 'api', artifact: apiArtifact(200, 'b'.repeat(400)) },
  );
  assert.equal(longApiText.status, 'changed');
  assert.equal(longApiText.truncated, true);

  const hugeFrameSent = Array.from({ length: 501 }, (_, index) => `f-${index}`).join('\n');
  const frameTruncated = await pairItem(
    { kind: 'embedded', artifact: frameArtifact({ sent: hugeFrameSent }) },
    { kind: 'embedded', artifact: frameArtifact({ sent: `${hugeFrameSent}\nend` }) },
  );
  assert.equal(frameTruncated.truncated, true);

  let deepA: Record<string, unknown> = { leaf: 1 };
  let deepB: Record<string, unknown> = { leaf: 2 };
  for (let index = 0; index < 16; index += 1) {
    deepA = { child: deepA };
    deepB = { child: deepB };
  }
  const frameDeep = await pairItem(
    { kind: 'embedded', artifact: frameArtifact({ expectation: deepA }) },
    { kind: 'embedded', artifact: frameArtifact({ expectation: deepB }) },
  );
  assert.equal(frameDeep.truncated, true);

  // no_reference / 新增项初始 truncated 必须为 false
  const noRef = await pairItem(null, { kind: 'api', artifact: apiArtifact(200, { a: 1 }) });
  assert.equal(noRef.status, 'no_reference');
  assert.equal(noRef.truncated, false);
});

test('W-005 diff-adapter 第 3 批：历史运行选择与时间戳/文件混杂边界', async () => {
  await withRoot(async (root) => {
    const runsDir = path.join(root, '.eyeguard', 'runs');
    const current = { runId: 'current', project: 'p', type: 'api', createdAt: '2026-12-13T00:00:10.000Z' };
    const reportFor = () => buildAdapterDiffReport(
      configFor(root),
      { ...current, scenes: [] },
      path.join(root, 'cur'),
    );

    // 时间戳目录名顺序与 createdAt 顺序冲突：时间戳分支按目录名排序取第一组，legacy 分支按 createdAt 取新
    await writeResult(path.join(runsDir, 'p-20261213-000001-aaaa'), baseResult('r-newer', '2026-12-13T00:00:05.000Z', []));
    await writeResult(path.join(runsDir, 'p-20261213-000002-bbbb'), baseResult('r-older', '2026-12-13T00:00:01.000Z', []));
    const timestamp = await reportFor();
    assert.equal(timestamp?.reference.runId, 'r-older');

    // 尾随非法字符：不满足严格时间戳格式，整批退回 legacy 分支（按 createdAt 选 r-newer）
    await writeResult(path.join(runsDir, 'p-20261213-000003-cccc-extra'), baseResult('r-malformed', '2026-12-13T00:00:00.000Z', []));
    const legacy = await reportFor();
    assert.equal(legacy?.reference.runId, 'r-newer');

    // 普通文件不能作为候选目录；但它的存在导致过滤行为必须正确
    await withRoot(async (root2) => {
      const dir2 = path.join(root2, '.eyeguard', 'runs');
      await writeResult(path.join(dir2, 'p-20261213-000001-aaaa'), baseResult('r-newer', '2026-12-13T00:00:05.000Z', []));
      await writeResult(path.join(dir2, 'p-20261213-000002-bbbb'), baseResult('r-older', '2026-12-13T00:00:01.000Z', []));
      const fs = await import('node:fs/promises');
      await fs.writeFile(path.join(dir2, 'not-a-dir'), 'x', 'utf8');
      const mixed = await buildAdapterDiffReport(
        configFor(root2),
        { ...current, scenes: [] },
        path.join(root2, 'cur'),
      );
      assert.equal(mixed?.reference.runId, 'r-older');
    });
  });
});

test('W-005 diff-adapter 第 4 批：块标量/续行/引号/脱敏与预览边界', async () => {
  const redactionCases: Array<[string, string]> = [
    ['password: |x\n   a\n b\nnext: x', 'password: [REDACTED]\n[REDACTED]\n[REDACTED]\nnext: x'],
    ['password: |bad |\n   a\n b\nnext: x', 'password: [REDACTED]\n[REDACTED]\n[REDACTED]\nnext: x'],
    ['password: >x |2\n   a\n b\nnext: x', 'password: [REDACTED]\n[REDACTED]\n[REDACTED]\nnext: x'],
    ['password: >\n   a\n b\nnext: x', 'password: [REDACTED]\n[REDACTED]\n b\nnext: x'],
    ['password = >2-\n  a\nnext: x', 'password = [REDACTED]\n[REDACTED]\nnext: x'],
    ['password = |2\n  a\nnext: x', 'password = [REDACTED]\n[REDACTED]\nnext: x'],
    ['password = |2 # c\n  a\nnext: x', 'password = [REDACTED]\n[REDACTED]\nnext: x'],
    ['password = |2-\n  a\nnext: x', 'password = [REDACTED]\n[REDACTED]\nnext: x'],
    ['password = |-\n  a\nnext: x', 'password = [REDACTED]\n[REDACTED]\nnext: x'],
    ['password = |+ \n  a\nnext: x', 'password = [REDACTED]\n[REDACTED]\nnext: x'],
    ['password: |+x\n   a\n b\nnext: x', 'password: [REDACTED]\n[REDACTED]\n[REDACTED]\nnext: x'],
    ['password: >-x\n   a\n b\nnext: x', 'password: [REDACTED]\n[REDACTED]\n[REDACTED]\nnext: x'],
    ['password = | # c\n  a\nnext: x', 'password = [REDACTED]\n[REDACTED]\nnext: x'],
    ['password = |  # c\n  a\nnext: x', 'password = [REDACTED]\n[REDACTED]\nnext: x'],
    ['password = | #\n  a\nnext: x', 'password = [REDACTED]\n[REDACTED]\nnext: x'],
    ['password = x y', 'password = [REDACTED] y'],
    ['password = - a', 'password = [REDACTED]'],
    ['password = - a rest', 'password = [REDACTED]'],
    ['password: x,y', 'password: [REDACTED],y'],
    ['password: x;y', 'password: [REDACTED];y'],
    ['password: x}y', 'password: [REDACTED]}y'],
    ['  password: |x\n   a\n b\nnext: x', '  password: [REDACTED]\n[REDACTED]\n b\nnext: x'],
    ['password: x\n- item', 'password: [REDACTED]\n- item'],
    ['  password: - a\n- item', '  password: [REDACTED]\n- item'],
    ['  password: - a\n  x-y\nnext: z', '  password: [REDACTED]\n  x-y\nnext: z'],
    ['  password: - a\n  - item\nnext: y', '  password: [REDACTED]\n[REDACTED]\nnext: y'],
    ['"a: \\"password\\" = b": x', '"a: \\"password\\" = [REDACTED]": x'],
    ["\"a: 'password' = b\": x", "\"a: 'password' = [REDACTED]\": x"],
    ['  password: x y', '  password: [REDACTED] y'],
    ['a: b\n  password: x y', 'a: b\n  password: [REDACTED] y'],
    ['  password: x\n  y', '  password: [REDACTED]\n  y'],
    ['password] = x', 'password] = x'],
    ['password) = x', 'password) = x'],
    ['password = # c\n  actual', 'password = [REDACTED] c\n  actual'],
    ['password = # c\n   actual', 'password = [REDACTED] c\n   actual'],
    ['    prefix\npassword: #', '    prefix\npassword: #'],
    ['    prefix\ntoken: # c', '    prefix\ntoken: # c'],
    ['--"password" secret', '--"password" secret'],
    ["--'password' secret", "--'password' secret"],
    ['--password"x"', '--password"x"'],
    ['--password|x', '--password|x'],
    ['Bearer   secret', 'Bearer   [REDACTED]'],
    ['Bearer  a.b.c', 'Bearer  [REDACTED]'],
  ];
  for (const [input, expected] of redactionCases) {
    assert.equal(await redactedPreview(input), expected, input);
  }

  // 标头字段未经 JSON 归一化直接进入脱敏：CRLF + 多空格 Bearer 必须保留换行并全部脱敏
  const headerCrlf = await pairItem(
    { kind: 'api', artifact: apiArtifact(200, 'x', { headers: { 'Content-Type': 'text/plain\r\nBearer   abc' } }) },
    { kind: 'api', artifact: apiArtifact(200, 'x', { headers: { 'Content-Type': 'application/json' } }) },
  );
  assert.deepEqual(headerCrlf.changes, [{
    path: '$.headers.content-type',
    kind: 'changed',
    before: 'text/plain\nBearer   [REDACTED]',
    after: 'application/json',
  }]);
});

test('W-005 diff-adapter 第 5 批：预览脱敏、正文/截断与 LCS 边界', async () => {
  // 新增对象预览中的嵌套敏感键与字符串脱敏
  const jsonAddedSensitive = await pairItem(
    { kind: 'api', artifact: apiArtifact(200, { keep: 1 }) },
    { kind: 'api', artifact: apiArtifact(200, { keep: 1, profile: { password: 'secret1', note: 'Bearer secret' } }) },
  );
  assert.deepEqual(jsonAddedSensitive.changes, [{
    path: '$.profile',
    kind: 'added',
    after: '{"password":"[REDACTED]","note":"Bearer [REDACTED]"}',
  }]);

  // JSON 变更数量达到 200 上限后必须标记 truncated
  const many = (pad: number): Record<string, number> => Object.fromEntries(
    Array.from({ length: 201 }, (_, index) => [`k${String(index).padStart(4, '0')}`, pad]),
  );
  const json201 = await pairItem(
    { kind: 'api', artifact: apiArtifact(200, many(0)) },
    { kind: 'api', artifact: apiArtifact(200, many(1)) },
  );
  assert.equal(json201.truncated, true);
  assert.equal(json201.changes.length, 200);
  assert.deepEqual(json201.changes[0], { path: '$.k0000', kind: 'changed', before: '0', after: '1' });
  assert.deepEqual(json201.changes.at(-1), { path: '$.k0199', kind: 'changed', before: '0', after: '1' });

  // 嵌套数组在第 13 层超深时截断并报告当前路径
  let deepA: unknown = 1;
  let deepB: unknown = 2;
  for (let index = 0; index < 13; index += 1) {
    deepA = [deepA];
    deepB = [deepB];
  }
  const deepArray13 = await pairItem(
    { kind: 'api', artifact: apiArtifact(200, deepA) },
    { kind: 'api', artifact: apiArtifact(200, deepB) },
  );
  assert.equal(deepArray13.truncated, true);
  assert.deepEqual(deepArray13.changes, [{
    path: `$${'[0]'.repeat(13)}`,
    kind: 'changed',
    before: '1',
    after: '2',
  }]);

  // 结构校验：错误字段非字符串、redacted_hashes 空数组合法与混合非法、CLI 命令非字符串
  const apiErrNum = await pairItem(
    { kind: 'api', artifact: apiArtifact(200, 'x', {}, { error: 1 }) },
    { kind: 'api', artifact: apiArtifact(200, 'y', {}, { error: 1 }) },
  );
  assert.equal(apiErrNum.status, 'error');
  assert.equal(apiErrNum.error, '请求证据结构无效');
  assert.deepEqual(apiErrNum.changes, []);

  const apiHashEmpty = await pairItem(
    { kind: 'api', artifact: apiArtifact(200, 'x', { redacted_hashes: [] }) },
    { kind: 'api', artifact: apiArtifact(200, 'x', { redacted_hashes: [] }) },
  );
  assert.equal(apiHashEmpty.status, 'same');
  assert.deepEqual(apiHashEmpty.changes, []);

  const mixedHashArtifact = apiArtifact(200, 'x', {
    redacted_hashes: [{ path: 'a', hash: 'b' }, { path: 'c' }],
  });
  const apiHashMixed = await pairItem(
    { kind: 'api', artifact: mixedHashArtifact },
    { kind: 'api', artifact: mixedHashArtifact },
  );
  assert.equal(apiHashMixed.status, 'error');
  assert.equal(apiHashMixed.error, '请求证据结构无效');

  const cliCmdNum = await pairItem(
    { kind: 'cli', artifact: cliArtifact({ command: 1 }) },
    { kind: 'cli', artifact: cliArtifact({ command: 1 }) },
  );
  assert.equal(cliCmdNum.status, 'error');
  assert.equal(cliCmdNum.error, '执行证据结构无效');

  // API body 对象与字符串混合时走 $.body 预览，不得误入文本/JSON 专属分支
  const mixedObjStr = await pairItem(
    { kind: 'api', artifact: apiArtifact(200, { a: 1 }) },
    { kind: 'api', artifact: apiArtifact(200, 'str') },
  );
  assert.equal(mixedObjStr.status, 'changed');
  assert.deepEqual(mixedObjStr.changes, [{
    path: '$.body', kind: 'changed', before: '{"a":1}', after: 'str',
  }]);
  const mixedStrObj = await pairItem(
    { kind: 'api', artifact: apiArtifact(200, 'str') },
    { kind: 'api', artifact: apiArtifact(200, { a: 1 }) },
  );
  assert.equal(mixedStrObj.status, 'changed');
  assert.deepEqual(mixedStrObj.changes, [{
    path: '$.body', kind: 'changed', before: 'str', after: '{"a":1}',
  }]);

  // redacted_hashes 变更顺序必须按路径排序（规范化后对象键顺序可乱）
  const redactOrder = await pairItem(
    {
      kind: 'api',
      artifact: apiArtifact(200, 'x', {
        redacted_hashes: [{ path: 'b', hash: '1' }, { path: 'a', hash: '2' }],
      }),
    },
    {
      kind: 'api',
      artifact: apiArtifact(200, 'x', {
        redacted_hashes: [{ path: 'a', hash: '4' }, { path: 'b', hash: '3' }],
      }),
    },
  );
  assert.deepEqual(redactOrder.changes.map((change) => change.path), ['a', 'b']);
  assert.deepEqual(redactOrder.changes, [
    { path: 'a', kind: 'changed', before: '[REDACTED]', after: '[REDACTED]' },
    { path: 'b', kind: 'changed', before: '[REDACTED]', after: '[REDACTED]' },
  ]);

  // body_hash 相同或单侧缺失时不得额外报告 body 变更
  const bodyHashSame = await pairItem(
    { kind: 'api', artifact: apiArtifact(200, 'x', { body_hash: 'h1' }) },
    { kind: 'api', artifact: apiArtifact(200, 'x', { body_hash: 'h1' }) },
  );
  assert.equal(bodyHashSame.status, 'same');
  assert.deepEqual(bodyHashSame.changes, []);
  const bodyHashOne = await pairItem(
    { kind: 'api', artifact: apiArtifact(200, 'x', { body_hash: 'h1' }) },
    { kind: 'api', artifact: apiArtifact(200, 'x') },
  );
  assert.equal(bodyHashOne.status, 'same');
  assert.deepEqual(bodyHashOne.changes, []);
  const bodyHashOneRev = await pairItem(
    { kind: 'api', artifact: apiArtifact(200, 'x') },
    { kind: 'api', artifact: apiArtifact(200, 'x', { body_hash: 'h1' }) },
  );
  assert.equal(bodyHashOneRev.status, 'same');
  assert.deepEqual(bodyHashOneRev.changes, []);

  // CLI stderr 的 CRLF 必须先归一化再按行比较
  const cliCrlf = await pairItem(
    { kind: 'cli', artifact: cliArtifact({ stderr: 'a\r\nb' }) },
    { kind: 'cli', artifact: cliArtifact({ stderr: 'a\r\nc' }) },
  );
  assert.deepEqual(cliCrlf.changes, [{
    path: '$.stderr:line 2', kind: 'changed', before: 'b', after: 'c',
  }]);

  // 协议帧 response 的 null/undefined 默认回退为单个空行，不得替换成占位文案
  const embRespNull = await pairItem(
    { kind: 'embedded', artifact: frameArtifact({ response: null }) },
    { kind: 'embedded', artifact: frameArtifact({ response: '' }) },
  );
  assert.equal(embRespNull.status, 'same');
  assert.deepEqual(embRespNull.changes, []);
  const missingResponse = frameArtifact();
  delete missingResponse.response;
  const embRespUndef = await pairItem(
    { kind: 'embedded', artifact: missingResponse },
    { kind: 'embedded', artifact: frameArtifact({ response: '' }) },
  );
  assert.equal(embRespUndef.status, 'same');
  assert.deepEqual(embRespUndef.changes, []);
  const embRespNullStr = await pairItem(
    { kind: 'embedded', artifact: frameArtifact({ response: null }) },
    { kind: 'embedded', artifact: frameArtifact({ response: 'r' }) },
  );
  assert.deepEqual(embRespNullStr.changes, [{
    path: '$.response:line 1', kind: 'changed', before: '', after: 'r',
  }]);

  // 单侧超长行截断必须向上传播到 item.truncated（前后两侧分别验证）
  const longAfter = await pairItem(
    { kind: 'api', artifact: apiArtifact(200, 'x') },
    { kind: 'api', artifact: apiArtifact(200, 'y'.repeat(400)) },
  );
  assert.equal(longAfter.truncated, true);
  assert.equal(longAfter.changes[0]?.before, 'x');
  assert.ok(longAfter.changes[0]?.after?.includes('…'));
  const longBefore = await pairItem(
    { kind: 'api', artifact: apiArtifact(200, 'x'.repeat(400)) },
    { kind: 'api', artifact: apiArtifact(200, 'y') },
  );
  assert.equal(longBefore.truncated, true);
  assert.equal(longBefore.changes[0]?.after, 'y');
  assert.ok(longBefore.changes[0]?.before?.includes('…'));

  // 单侧超过 500 行时必须直接进入整体截断分支（单条 $.body 变更）
  const midSingle = await pairItem(
    { kind: 'api', artifact: apiArtifact(200, 'single') },
    { kind: 'api', artifact: apiArtifact(200, Array.from({ length: 501 }, (_, index) => `l${index}`).join('\n')) },
  );
  assert.equal(midSingle.truncated, true);
  assert.equal(midSingle.changes.length, 1);
  assert.equal(midSingle.changes[0]?.path, '$.body');
  assert.equal(midSingle.changes[0]?.before, 'single');
  assert.ok(midSingle.changes[0]?.after?.includes('…'));
  const midSingleLeft = await pairItem(
    { kind: 'api', artifact: apiArtifact(200, Array.from({ length: 501 }, (_, index) => `l${index}`).join('\n')) },
    { kind: 'api', artifact: apiArtifact(200, 'single') },
  );
  assert.equal(midSingleLeft.truncated, true);
  assert.equal(midSingleLeft.changes.length, 1);
  assert.equal(midSingleLeft.changes[0]?.path, '$.body');
  assert.equal(midSingleLeft.changes[0]?.after, 'single');

  // LCS 矩阵与成对替换边界
  const diff1071 = await pairItem(
    { kind: 'api', artifact: apiArtifact(200, 'a') },
    { kind: 'api', artifact: apiArtifact(200, 'b\na') },
  );
  assert.deepEqual(diff1071.changes, [{ path: '$.body:line 1', kind: 'added', after: 'b' }]);

  const diff1084 = await pairItem(
    { kind: 'api', artifact: apiArtifact(200, 'a\na') },
    { kind: 'api', artifact: apiArtifact(200, 'b\na\na') },
  );
  assert.deepEqual(diff1084.changes, [{ path: '$.body:line 1', kind: 'added', after: 'b' }]);

  const diff1086 = await pairItem(
    { kind: 'api', artifact: apiArtifact(200, 'a\na') },
    { kind: 'api', artifact: apiArtifact(200, 'b\na') },
  );
  assert.deepEqual(diff1086.changes, [{
    path: '$.body:line 1', kind: 'changed', before: 'a', after: 'b',
  }]);

  const multi1274 = await pairItem(
    { kind: 'api', artifact: apiArtifact(200, 'a\na') },
    { kind: 'api', artifact: apiArtifact(200, 'b\na\nb') },
  );
  assert.deepEqual(multi1274.changes, [
    { path: '$.body:line 1', kind: 'changed', before: 'a', after: 'b' },
    { path: '$.body:line 3', kind: 'added', after: 'b' },
  ]);
  const multi1274b = await pairItem(
    { kind: 'api', artifact: apiArtifact(200, 'a\nb\nc') },
    { kind: 'api', artifact: apiArtifact(200, 'b\nc\nd\ne\nf') },
  );
  assert.deepEqual(multi1274b.changes, [
    { path: '$.body:line 1', kind: 'removed', before: 'a' },
    { path: '$.body:line 3', kind: 'added', after: 'd' },
    { path: '$.body:line 4', kind: 'added', after: 'e' },
    { path: '$.body:line 5', kind: 'added', after: 'f' },
  ]);
});

test('W-005 diff-adapter 第 6 批：历史运行场景结构校验边界', async () => {
  // 证据名称非字符串时必须拒绝该历史运行候选
  await withRoot(async (root) => {
    const runsDir = path.join(root, '.eyeguard', 'runs');
    await writeResult(path.join(runsDir, 'p-20261213-000001-aaaa'), baseResult(
      'prev-num-name',
      '2026-12-13T00:00:00.000Z',
      [{ name: 's', requests: [{ name: 1, artifact: 'x.json' }] } as never],
    ));
    const report = await buildAdapterDiffReport(
      configFor(root),
      { runId: 'cur', project: 'p', type: 'api', createdAt: '2026-12-13T00:00:01.000Z', scenes: [] },
      path.join(root, 'cur'),
    );
    assert.equal(report?.reference.status, 'none');
  });

  // embedded 存在但未提供 frames 时该历史运行仍合法
  await withRoot(async (root) => {
    const runsDir = path.join(root, '.eyeguard', 'runs');
    await writeResult(path.join(runsDir, 'p-20261213-000001-aaaa'), baseResult(
      'prev-embedded',
      '2026-12-13T00:00:00.000Z',
      [{ name: 's', embedded: {} } as never],
    ));
    const report = await buildAdapterDiffReport(
      configFor(root),
      { runId: 'cur', project: 'p', type: 'api', createdAt: '2026-12-13T00:00:01.000Z', scenes: [] },
      path.join(root, 'cur'),
    );
    assert.equal(report?.reference.status, 'previous_run');
    assert.equal(report?.reference.runId, 'prev-embedded');
  });
});

test('W-005 diff-adapter 第 7 批：脱敏标量回退、越界路径与历史选择平局', async () => {
  // EOF 块标量头带空白/注释时，等号赋值与命令行必须整体脱敏
  for (const [input, expected] of [
    ['password = |  ', 'password = [REDACTED]'],
    ['password = | # c', 'password = [REDACTED]'],
    // 键行含缩进时，注释换行不能把键的缩进误算成 0
    ['  password:\n  x\n y', '  password:\n  [REDACTED]\n y'],
    // 裸标识符形式的 --flag key 之前必须有 - 才算 flag
    ['--password secret', '--password [REDACTED]'],
    ['-password secret', '-password [REDACTED]'],
    // 注释行里出现敏感赋值时，后续继续扫描仍应完成注释内脱敏
    ['password: # token = z\n ]', 'password: # token = [REDACTED]\n ]'],
  ]) {
    assert.equal(await redactedPreview(input), expected, input);
  }

  // 证据路径直接为 ..（越出运行目录）必须报越界错误
  await withRoot(async (root) => {
    const curDir = path.join(root, 'cur');
    const scenes = [{ name: 's', requests: [{ name: 'req', artifact: '..' }] }] as never;
    await writeResult(curDir, baseResult('current', '2026-12-13T00:00:01.000Z', scenes));
    const report = await buildAdapterDiffReport(
      configFor(root),
      { runId: 'current', project: 'p', type: 'api', createdAt: '2026-12-13T00:00:01.000Z', scenes },
      curDir,
    );
    assert.equal(report?.items[0]?.status, 'error');
    assert.equal(report?.items[0]?.error, '请求读取失败：证据路径越出运行目录');
  });

  // 运行目录内符号链接指向目录外文件时，规范化路径后仍必须拦截
  await withRoot(async (root) => {
    const curDir = path.join(root, 'cur');
    const outside = path.join(root, 'outside');
    await mkdir(outside, { recursive: true });
    await writeFile(path.join(outside, 'evidence.json'), JSON.stringify(apiArtifact(200, 'x')), 'utf8');
    const scenes = [{ name: 's', requests: [{ name: 'req', artifact: 'link/evidence.json' }] }] as never;
    await writeResult(curDir, baseResult('current', '2026-12-13T00:00:01.000Z', scenes));
    await symlink(outside, path.join(curDir, 'link'), 'junction');
    const report = await buildAdapterDiffReport(
      configFor(root),
      { runId: 'current', project: 'p', type: 'api', createdAt: '2026-12-13T00:00:01.000Z', scenes },
      curDir,
    );
    assert.equal(report?.items[0]?.status, 'error');
    assert.equal(report?.items[0]?.error, '请求读取失败：证据路径越出运行目录');
  });

  // 上一运行与当前运行 createdAt 完全相等时仍应作为参考，不能被排除
  await withRoot(async (root) => {
    const prevDir = path.join(root, '.eyeguard', 'runs', 'prev-equal');
    await writeResult(prevDir, baseResult('prev-equal', '2026-12-13T00:00:01.000Z', []));
    const report = await buildAdapterDiffReport(
      configFor(root),
      { runId: 'current', project: 'p', type: 'api', createdAt: '2026-12-13T00:00:01.000Z', scenes: [] },
      path.join(root, 'cur'),
    );
    assert.equal(report?.reference.status, 'previous_run');
    assert.equal(report?.reference.runId, 'prev-equal');
  });

  // 同秒目录组内：createdAt 相同且 runId 更小的后续目录不得替换首候选
  await withRoot(async (root) => {
    const runsDir = path.join(root, '.eyeguard', 'runs');
    await writeResult(
      path.join(runsDir, 'p-20261213-000001-bbbb'),
      baseResult('r-z', '2026-12-13T00:00:00.000Z', []),
    );
    await writeResult(
      path.join(runsDir, 'p-20261213-000001-aaaa'),
      baseResult('r-y', '2026-12-13T00:00:00.000Z', []),
    );
    const report = await buildAdapterDiffReport(
      configFor(root),
      { runId: 'current', project: 'p', type: 'api', createdAt: '2026-12-13T00:00:01.000Z', scenes: [] },
      path.join(root, 'cur'),
    );
    assert.equal(report?.reference.runId, 'r-z');
  });

  // 同秒目录组内：createdAt 更早但 runId 更大的后续目录不得因并列条件替换首候选
  await withRoot(async (root) => {
    const runsDir = path.join(root, '.eyeguard', 'runs');
    await writeResult(
      path.join(runsDir, 'p-20261213-000001-bbbb'),
      baseResult('r-a', '2026-12-13T00:00:00.000Z', []),
    );
    await writeResult(
      path.join(runsDir, 'p-20261213-000001-aaaa'),
      baseResult('r-z', '2026-12-12T23:59:59.000Z', []),
    );
    const report = await buildAdapterDiffReport(
      configFor(root),
      { runId: 'current', project: 'p', type: 'api', createdAt: '2026-12-13T00:00:01.000Z', scenes: [] },
      path.join(root, 'cur'),
    );
    assert.equal(report?.reference.runId, 'r-a');
  });

  // 同秒目录组内：createdAt 与 runId 都相同（>= 与 > 分界）时保留先出现者及其证据
  await withRoot(async (root) => {
    const runsDir = path.join(root, '.eyeguard', 'runs');
    const firstDir = path.join(runsDir, 'p-20261213-000001-bbbb');
    await writeArtifact(firstDir, 'a.json', apiArtifact(200, 'x'));
    await writeResult(
      firstDir,
      baseResult('r-same', '2026-12-13T00:00:00.000Z', [
        { name: 's', requests: [{ name: 'req', artifact: 'a.json' }] },
      ] as never),
    );
    await writeResult(
      path.join(runsDir, 'p-20261213-000001-aaaa'),
      baseResult('r-same', '2026-12-13T00:00:00.000Z', []),
    );
    const report = await buildAdapterDiffReport(
      configFor(root),
      { runId: 'current', project: 'p', type: 'api', createdAt: '2026-12-13T00:00:01.000Z', scenes: [] },
      path.join(root, 'cur'),
    );
    assert.equal(report?.reference.runId, 'r-same');
    assert.equal(report?.items.length, 1);
    assert.equal(report?.items[0]?.status, 'removed');
    assert.equal(report?.summary.total, 1);
  });

  // 非规范目录名触发全量扫描时，createdAt/runId 完全相同的候选必须保留先出现者
  await withRoot(async (root) => {
    const runsDir = path.join(root, '.eyeguard', 'runs');
    await mkdir(path.join(runsDir, 'legacy-empty'), { recursive: true });
    await mkdir(path.join(runsDir, 'legacy-one'), { recursive: true });
    await mkdir(path.join(runsDir, 'legacy-two'), { recursive: true });
    const order = (await readdir(runsDir, { withFileTypes: true }))
      .filter((entry) => entry.isDirectory() && (entry.name === 'legacy-one' || entry.name === 'legacy-two'))
      .map((entry) => entry.name);
    const [first, second] = order;
    const firstDir = path.join(runsDir, first!);
    await writeArtifact(firstDir, 'a.json', apiArtifact(200, 'x'));
    await writeResult(firstDir, baseResult('r-tie', '2026-12-13T00:00:00.000Z', [
      { name: 's', requests: [{ name: 'req', artifact: 'a.json' }] },
    ] as never));
    await writeResult(
      path.join(runsDir, second!),
      baseResult('r-tie', '2026-12-13T00:00:00.000Z', []),
    );
    const report = await buildAdapterDiffReport(
      configFor(root),
      { runId: 'current', project: 'p', type: 'api', createdAt: '2026-12-13T00:00:01.000Z', scenes: [] },
      path.join(root, 'cur'),
    );
    assert.equal(report?.reference.runId, 'r-tie');
    assert.equal(report?.items.length, 1);
    assert.equal(report?.items[0]?.status, 'removed');
    assert.equal(report?.items[0]?.truncated, false);
    assert.equal(report?.summary.total, 1);
  });
});

test('W-005 diff-adapter 第 8 批：含行分隔符目录名不得误入规范时间戳快速路径', async () => {
  await withRoot(async (root) => {
    const runsDir = path.join(root, '.eyeguard', 'runs');
    await writeResult(
      path.join(runsDir, 'p-z-20261213-000001-aaaa'),
      baseResult('r-normal', '2026-12-13T00:00:00.000Z', []),
    );
    // U+2028 LINE SEPARATOR：JS 正则 `.` 不匹配它，但 Windows/POSIX 文件名均允许
    const lineSeparator = String.fromCharCode(0x2028);
    const separatorName = `p-${lineSeparator}p-20261213-000002-bbbb`;
    await writeResult(
      path.join(runsDir, separatorName),
      baseResult('r-separator', '2026-12-13T00:00:00.500Z', []),
    );
    const report = await buildAdapterDiffReport(
      configFor(root),
      { runId: 'current', project: 'p', type: 'api', createdAt: '2026-12-13T00:00:01.000Z', scenes: [] },
      path.join(root, 'cur'),
    );
    assert.equal(report?.reference.runId, 'r-separator');
  });
});

test('W-005 diff-adapter 第 9 批：场景证据列表必须逐项 every 校验而非 some', async () => {
  await withRoot(async (root) => {
    const runsDir = path.join(root, '.eyeguard', 'runs');
    const current = { runId: 'current', project: 'p', type: 'api', createdAt: '2026-12-13T00:00:10.000Z' };
    const reportFor = () => buildAdapterDiffReport(
      configFor(root),
      { ...current, scenes: [] },
      path.join(root, 'cur'),
    );
    // 较新候选的 requests 同时含合法项与非法项（name 非字符串）：every 拒绝整个候选，
    // some 会把混合列表误判为合法并选为参考运行。
    await writeResult(
      path.join(runsDir, 'p-20261213-000002-bbbb'),
      baseResult('r-mixed', '2026-12-13T00:00:05.000Z', [
        { name: 's', requests: [{ name: 'req', artifact: 'a.json' }, { name: 1, artifact: 'b.json' }] },
      ] as never),
    );
    await writeResult(
      path.join(runsDir, 'p-20261213-000001-aaaa'),
      baseResult('r-valid', '2026-12-13T00:00:01.000Z', []),
    );
    const report = await reportFor();
    assert.equal(report?.reference.runId, 'r-valid');

    // 空证据数组是合法列表（every([]) 为 true，some([]) 为 false）：只剩该项时仍应被选中
    await withRoot(async (root2) => {
      const dir2 = path.join(root2, '.eyeguard', 'runs');
      await writeResult(
        path.join(dir2, 'p-20261213-000001-aaaa'),
        baseResult('r-empty', '2026-12-13T00:00:01.000Z', [
          { name: 's', requests: [] },
        ] as never),
      );
      const emptyReport = await buildAdapterDiffReport(
        configFor(root2),
        { ...current, scenes: [] },
        path.join(root2, 'cur'),
      );
      assert.equal(emptyReport?.reference.runId, 'r-empty');
    });
  });
});
