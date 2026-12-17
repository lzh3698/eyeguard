import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';

import {
  apiArtifact,
  baseResult,
  CUR_TIME,
  PREV_TIME,
  scene,
  withRoot,
  writeArtifact,
  writeResult,
  configFor,
} from './diff-adapter-helpers.js';
import { buildAdapterDiffReport } from '../src/diff/adapter.js';
import type { AdapterDiffItem } from '../src/types.js';

test('适配器差异：产物结构校验逐类拒绝非法 API/CLI/协议帧证据', async () => {
  await withRoot(async (root) => {
    const runDir = path.join(root, 'cur');
    const apiInvalid: unknown[] = [
      null,
      1,
      'text',
      [],
      { error: 5 },
      {},
      { error: null },
      { error: 'boom', response: [] },
      { response: { status: '200', body: null } },
      { response: { status: 200 } },
      { response: { status: 200, headers: null, body: null } },
      { response: { status: 200, headers: [], body: null } },
      { response: { status: 200, headers: { a: 1 }, body: null } },
      { response: { status: 200, body: null, body_hash: 5 } },
      { response: { status: 200, body: null, redacted_hashes: 'x' } },
      { response: { status: 200, body: null, redacted_hashes: [null] } },
      { response: { status: 200, body: null, redacted_hashes: [{ hash: 'h' }] } },
      { response: { status: 200, body: null, redacted_hashes: [{ path: '$.x' }] } },
      { response: { status: 200, body: null, redacted_hashes: [{ path: 1, hash: 'h' }] } },
      { response: { status: 200, body: null, redacted_hashes: [{ path: '$.x', hash: 2 }] } },
      { response: { status: 200, body: null, text_truncated: 'yes' } },
    ];
    const apiValid: unknown[] = [
      { error: 'boom' },
      { error: 'boom', response: { status: 500 } },
      apiArtifact(200, { ok: true }),
      {
        response: {
          status: 200,
          headers: {},
          body: null,
          body_hash: 'h',
          redacted_hashes: [{ path: '$.x', hash: 'h' }],
          text_truncated: false,
        },
      },
    ];
    const cliInvalid: unknown[] = [
      null,
      1,
      'text',
      [],
      {},
      { command: 1 },
      { command: 'c', exit_code: '0', changed_files: [], stdout: '', stderr: '' },
      { command: 'c', changed_files: [], stdout: '', stderr: '' },
      { command: 'c', exit_code: 0, signal: 1, changed_files: [], stdout: '', stderr: '' },
      { command: 'c', exit_code: 0, changed_files: 'x', stdout: '', stderr: '' },
      { command: 'c', exit_code: 0, changed_files: [1], stdout: '', stderr: '' },
      { command: 'c', exit_code: 0, changed_files: [], stdout: 1, stderr: '' },
      { command: 'c', exit_code: 0, changed_files: [], stdout: '', stderr: 1 },
      { command: 'c', exit_code: 0, changed_files: [], stdout: '', stderr: '', error: 1 },
      { command: 'c', exit_code: 0, changed_files: [], stdout: '', stderr: '', stdout_truncated: 'yes' },
      { command: 'c', exit_code: 0, changed_files: [], stdout: '', stderr: '', stderr_truncated: 1 },
    ];
    const cliValid: unknown[] = [
      { command: 'c', exit_code: 0, changed_files: [], stdout: '', stderr: '' },
      { command: 'c', exit_code: null, changed_files: [], stdout: '', stderr: '', signal: null, error: null, stdout_truncated: false, stderr_truncated: false },
      { command: 'c', exit_code: 0, changed_files: ['a'], stdout: 'o', stderr: 'e', error: 'fail' },
    ];
    const embeddedInvalid: unknown[] = [
      null,
      1,
      'text',
      [],
      {},
      { sent: 1, status: 'ok' },
      { sent: 'a', status: 'ok', response: 1 },
      { sent: 'a', status: 'ok', response: {} },
      { sent: 'a', status: 'bogus' },
      { sent: 'a' },
      { sent: 'a', status: 5 },
      { sent: 'a', status: 'ok', error: 5 },
    ];
    const embeddedValid: unknown[] = [
      { sent: 'a', status: 'ok' },
      { sent: 'a', response: null, status: 'timeout', error: null },
      { sent: 'a', response: 'r', status: 'mismatch', error: 'err' },
      { sent: 'a', response: '', status: 'error' },
    ];
    const requests: Array<{ name: string; artifact: string }> = [];
    const executions: Array<{ name: string; artifact: string }> = [];
    const frames: Array<{ name: string; artifact: string }> = [];
    const record = async (
      kind: 'api' | 'cli' | 'embedded',
      name: string,
      data: unknown,
      target: Array<{ name: string; artifact: string }>,
    ) => {
      const artifact = `${kind}/${name}.json`;
      await writeArtifact(runDir, artifact, JSON.stringify(data));
      target.push({ name, artifact });
    };
    for (const [index, data] of apiInvalid.entries()) await record('api', `api-invalid-${index}`, data, requests);
    for (const [index, data] of apiValid.entries()) await record('api', `api-valid-${index}`, data, requests);
    for (const [index, data] of cliInvalid.entries()) await record('cli', `cli-invalid-${index}`, data, executions);
    for (const [index, data] of cliValid.entries()) await record('cli', `cli-valid-${index}`, data, executions);
    for (const [index, data] of embeddedInvalid.entries()) await record('embedded', `embedded-invalid-${index}`, data, frames);
    for (const [index, data] of embeddedValid.entries()) await record('embedded', `embedded-valid-${index}`, data, frames);

    const scenes = [scene('s', { requests, executions, frames })];
    const report = await buildAdapterDiffReport(
      configFor(root),
      { runId: 'cur', project: 'p', type: 'api', createdAt: CUR_TIME, scenes },
      runDir,
    );
    const byName = new Map(report!.items.map((item) => [item.name, item]));
    const label = { api: '请求', cli: '执行', embedded: '协议帧' } as const;
    const check = (
      kind: 'api' | 'cli' | 'embedded',
      prefix: string,
      count: number,
    ) => {
      for (let index = 0; index < count; index += 1) {
        const item = byName.get(`${prefix}-${index}`)!;
        assert.equal(item.status, 'error', `${prefix}-${index}`);
        assert.equal(item.error, `${label[kind]}证据结构无效`, `${prefix}-${index}`);
        assert.equal(item.afterHash, undefined);
        assert.deepEqual(item.changes, []);
        assert.equal(item.truncated, false);
      }
    };
    check('api', 'api-invalid', apiInvalid.length);
    check('cli', 'cli-invalid', cliInvalid.length);
    check('embedded', 'embedded-invalid', embeddedInvalid.length);
    for (const [index] of apiValid.entries()) {
      const item = byName.get(`api-valid-${index}`)!;
      assert.equal(item.status, 'no_reference');
      assert.equal(item.error, undefined);
      assert.match(item.afterHash ?? '', /^[0-9a-f]{64}$/);
    }
    for (const [index] of cliValid.entries()) assert.equal(byName.get(`cli-valid-${index}`)?.status, 'no_reference');
    for (const [index] of embeddedValid.entries()) assert.equal(byName.get(`embedded-valid-${index}`)?.status, 'no_reference');
    assert.equal(report!.summary.total, apiInvalid.length + apiValid.length + cliInvalid.length + cliValid.length + embeddedInvalid.length + embeddedValid.length);
    assert.equal(report!.summary.errors, apiInvalid.length + cliInvalid.length + embeddedInvalid.length);
    assert.equal(report!.summary.noReference, apiValid.length + cliValid.length + embeddedValid.length);
  });
});

test('适配器差异：缺失/损坏/越界/目录证据按类型降级为明确错误', async () => {
  await withRoot(async (root) => {
    const runDir = path.join(root, 'cur');
    await writeArtifact(root, 'outside.json', apiArtifact(200, {}));
    await writeArtifact(runDir, 'broken.json', '{ not json');
    const scenes = [scene('s', {
      requests: [
        { name: 'req-missing', artifact: 'missing.json' },
        { name: 'req-broken', artifact: 'broken.json' },
        { name: 'req-outside', artifact: '../outside.json' },
        { name: 'req-absolute-outside', artifact: path.join(root, 'outside.json') },
        { name: 'req-dir', artifact: '' },
      ],
      executions: [
        { name: 'cli-missing', artifact: 'missing.json' },
        { name: 'cli-broken', artifact: 'broken.json' },
        { name: 'cli-dir', artifact: '' },
      ],
      frames: [
        { name: 'frame-missing', artifact: 'missing.json' },
        { name: 'frame-broken', artifact: 'broken.json' },
        { name: 'frame-dir', artifact: '' },
      ],
    })];
    const report = await buildAdapterDiffReport(
      configFor(root),
      { runId: 'cur', project: 'p', type: 'api', createdAt: CUR_TIME, scenes },
      runDir,
    );
    const expected: Record<string, string> = {
      'req-missing': '请求读取失败：文件不存在',
      'req-broken': '请求读取失败：不是有效 JSON',
      'req-outside': '请求读取失败：证据路径越出运行目录',
      'req-absolute-outside': '请求读取失败：证据路径越出运行目录',
      'req-dir': '请求读取失败',
      'cli-missing': '执行读取失败：文件不存在',
      'cli-broken': '执行读取失败：不是有效 JSON',
      'cli-dir': '执行读取失败',
      'frame-missing': '协议帧读取失败：文件不存在',
      'frame-broken': '协议帧读取失败：不是有效 JSON',
      'frame-dir': '协议帧读取失败',
    };
    const byName = new Map(report!.items.map((item) => [item.name, item]));
    for (const [name, message] of Object.entries(expected)) {
      const item = byName.get(name)!;
      assert.equal(item.status, 'error', name);
      assert.equal(item.error, message, name);
      assert.equal(item.afterHash, undefined, name);
      assert.equal(item.beforeHash, undefined, name);
    }
    assert.equal(report!.reference.status, 'none');
    assert.equal(report!.summary.errors, Object.keys(expected).length);
    assert.equal(report!.summary.noReference, 0);
  });
});
