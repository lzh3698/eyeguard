import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import http from 'node:http';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const cli = path.join(root, '.tmp/test-build/src/cli/index.js');

const COMMANDS = [
  'init',
  'run',
  'security',
  'explore',
  'soak',
  'monitor',
  'formal-check',
  'governance-status',
  'governance-sign',
  'governance-review',
  'approve',
  'spec-approve',
  'spec-status',
  'exception-add',
  'exception-list',
  'exception-revoke',
  'approve-perf',
  'baseline',
  'report',
  'diff',
  'soak-report',
  'list',
  'trend',
  'triage',
  'engines',
  'adapters',
  'bugs',
  'strategy',
  'causal',
  'mcp',
];

const REQUIRED = [
  'run',
  'security',
  'explore',
  'soak',
  'monitor',
  'formal-check',
  'governance-sign',
  'approve',
  'exception-revoke',
  'approve-perf',
  'report',
  'diff',
  'soak-report',
  'triage',
  'causal',
];

function runCliAsync(args: string[], cwd = root): Promise<{ status: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile(process.execPath, [cli, ...args], {
      cwd,
      encoding: 'utf8',
      timeout: 60000,
      windowsHide: true,
    }, (error, stdout, stderr) => {
      const status = typeof (error as NodeJS.ErrnoException | null)?.code === 'number'
        ? (error as unknown as { code: number }).code
        : 0;
      resolve({ status, stdout: stdout ?? '', stderr: stderr ?? '' });
    });
  });
}

test('CLI：所有子命令 --help 成功且包含用法', async () => {
  const results = await Promise.all(COMMANDS.map((command) => runCliAsync([command, '--help'])));
  for (const [index, command] of COMMANDS.entries()) {
    const result = results[index]!;
    assert.equal(result.status, 0, `${command} --help 应退出 0：${result.stderr}`);
    assert.match(`${result.stdout}\n${result.stderr}`, /Usage:|用法/, `${command} --help 缺少用法`);
  }
  const [global, version] = await Promise.all([runCliAsync(['--help']), runCliAsync(['--version'])]);
  assert.equal(global.status, 0);
  for (const command of COMMANDS) {
    assert.match(global.stdout, new RegExp(`\\b${command}\\b`), `全局帮助缺少 ${command}`);
  }
  assert.equal(version.status, 0);
  assert.match(version.stdout.trim(), /^\d+\.\d+\.\d+$/);
});

test('CLI：缺失必填参数与未知命令返回非零并给出原因', async () => {
  const results = await Promise.all(REQUIRED.map((command) => runCliAsync([command])));
  for (const [index, command] of REQUIRED.entries()) {
    const result = results[index]!;
    assert.notEqual(result.status, 0, `${command} 缺参应失败`);
    assert.match(`${result.stdout}\n${result.stderr}`, /missing required argument|required argument|required option/, `${command} 缺参提示不符`);
  }

  const unknown = await runCliAsync(['not-a-command']);
  assert.notEqual(unknown.status, 0);
  assert.match(`${unknown.stdout}\n${unknown.stderr}`, /unknown command/);
});

test('CLI：配置缺失、项目不匹配与运行 ID 路径越界返回 2', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'eyeguard-cli-'));
  try {
    const config = path.join(dir, 'eyeguard.yaml');
    await writeFile(config, `project: p
type: api
api:
  base_url: http://127.0.0.1:1
scenes:
  - name: s
    actions: []
`, 'utf8');

    const missingConfig = await runCliAsync(['report', 'r1', '-c', path.join(dir, 'missing.yaml')]);
    assert.equal(missingConfig.status, 2);
    assert.match(missingConfig.stderr, /配置错误/);

    const mismatch = await runCliAsync(['run', 'other', '-c', config]);
    assert.equal(mismatch.status, 2);
    assert.match(mismatch.stderr, /不一致/);

    const traversal = await runCliAsync(['report', '../outside', '-c', config]);
    assert.equal(traversal.status, 2);
    assert.match(traversal.stderr, /运行 ID 不合法/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('CLI：run 通过退出 0，场景不存在阻断退出 2', async () => {
  const server = http.createServer((request, response) => {
    if (request.url === '/health') {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ ok: true }));
      return;
    }
    response.writeHead(404);
    response.end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const port = address && typeof address === 'object' ? address.port : 0;
  const dir = await mkdtemp(path.join(os.tmpdir(), 'eyeguard-cli-run-'));
  try {
    const config = path.join(dir, 'eyeguard.yaml');
    await writeFile(config, `project: cli-run
type: api
api:
  base_url: http://127.0.0.1:${port}
  timeout_ms: 2000
gate:
  allow_unknown: false
  require_all_checks_compiled: true
  coverage: {}
scenes:
  - name: health
    actions:
      - request:
          name: health
          url: /health
    checks:
      - type: protocol
        expr: "request('health').status === 200"
        description: "健康检查 200"
`, 'utf8');

    const pass = await runCliAsync(['run', 'cli-run', '-c', config]);
    assert.equal(pass.status, 0, `${pass.stdout}\n${pass.stderr}`);
    assert.match(pass.stdout, /可发布/);

    const blocked = await runCliAsync(['run', 'cli-run', '-c', config, '-s', 'missing']);
    assert.equal(blocked.status, 2, blocked.stderr);
  } finally {
    await rm(dir, { recursive: true, force: true });
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
