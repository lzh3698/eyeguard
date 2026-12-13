import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { startMcpServer } from '../src/mcp/server.js';

interface ToolResult {
  content: Array<{ type: string; text?: string }>;
  isError?: boolean;
}

async function startServer(): Promise<{ url: string; close: () => Promise<void> }> {
  return new Promise((resolve) => {
    const server = http.createServer((request, response) => {
      if (request.url === '/health') {
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ ok: true }));
        return;
      }
      response.writeHead(404);
      response.end();
    });
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = address && typeof address === 'object' ? address.port : 0;
      resolve({
        url: `http://127.0.0.1:${port}`,
        close: () => new Promise<void>((done) => server.close(() => done())),
      });
    });
  });
}

async function call(client: Client, name: string, args: Record<string, unknown> = {}): Promise<{ isError: boolean; text: string; json: any }> {
  const result = await client.callTool({ name, arguments: args }) as ToolResult;
  const text = result.content
    .filter((item) => item.type === 'text')
    .map((item) => item.text ?? '')
    .join('\n');
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    json = undefined;
  }
  return { isError: result.isError === true, text, json };
}

async function withMcp(run: (client: Client, root: string) => Promise<void>): Promise<void> {
  const server = await startServer();
  const dir = await mkdtemp(path.join(os.tmpdir(), 'eyeguard-mcp-'));
  const configPath = path.join(dir, 'eyeguard.yaml');
  await writeFile(configPath, `project: mcp-demo
type: api
api:
  base_url: ${server.url}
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

  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await startMcpServer({ configPath, transport: serverTransport });
  const client = new Client({ name: 'eyeguard-test', version: '1.0.0' });
  await client.connect(clientTransport);
  try {
    await run(client, dir);
  } finally {
    await client.close();
    await server.close();
    await rm(dir, { recursive: true, force: true });
  }
}

test('MCP：15 个工具可列出，只读工具返回结构化结果', async () => {
  await withMcp(async (client) => {
    const tools = await client.listTools();
    const names = tools.tools.map((tool) => tool.name).sort();
    assert.deepEqual(names, [
      'approve_baseline',
      'approve_perf_baseline',
      'baseline_impact',
      'get_report',
      'get_strategy',
      'get_trend',
      'list_adapters',
      'list_baselines',
      'list_bug_history',
      'list_causal_hypotheses',
      'list_projects',
      'run_check',
      'run_explore',
      'run_security_review',
      'triage_review',
    ]);

    const adapters = await call(client, 'list_adapters');
    assert.equal(adapters.isError, false);
    assert.equal(adapters.json.adapters.length, 9);

    const projects = await call(client, 'list_projects');
    assert.equal(projects.isError, false);
    assert.equal(projects.json.projects[0].project, 'mcp-demo');

    for (const name of ['list_baselines', 'list_bug_history', 'get_strategy', 'get_trend']) {
      const result = await call(client, name);
      assert.equal(result.isError, false, `${name} 应成功：${result.text}`);
    }
  });
});

test('MCP：run_check 成功、场景不存在、并发队列与结果缺失', async () => {
  await withMcp(async (client) => {
    const ok = await call(client, 'run_check');
    assert.equal(ok.isError, false);
    assert.equal(ok.json.verdict, 'pass');
    const runId = ok.json.run_id as string;
    assert.ok(runId);

    const report = await call(client, 'get_report', { run_id: runId });
    assert.equal(report.isError, false);
    assert.equal(report.json.run_id, runId);

    const causal = await call(client, 'list_causal_hypotheses', { run_id: runId });
    assert.equal(causal.isError, false);
    assert.equal(causal.json.enabled, false);

    const missing = await call(client, 'run_check', { scene: 'missing' });
    assert.equal(missing.isError, false);
    assert.equal(missing.json.verdict, 'blocked');
    assert.ok(missing.json.reasons.some((reason: string) => reason.includes('找不到场景')));

    const [first, second] = await Promise.all([
      call(client, 'run_check'),
      call(client, 'run_check'),
    ]);
    assert.equal(first.isError, false);
    assert.equal(second.isError, false);
    assert.equal(first.json.verdict, 'pass');
    assert.equal(second.json.verdict, 'pass');
  });
});

test('MCP：非法参数、目标缺失与未启用能力返回明确错误', async () => {
  await withMcp(async (client) => {
    const invalid = await call(client, 'run_check', { project: 123 });
    assert.equal(invalid.isError, true);
    assert.match(invalid.text, /project|Expected|invalid/i);

    const reportMissing = await call(client, 'get_report', { run_id: 'does-not-exist' });
    assert.equal(reportMissing.isError, true);
    assert.match(reportMissing.text, /找不到运行结果/);

    const causalMissing = await call(client, 'list_causal_hypotheses', { run_id: 'does-not-exist' });
    assert.equal(causalMissing.isError, true);

    const baseline = await call(client, 'approve_baseline', { scene: 'missing' });
    assert.equal(baseline.isError, true);
    assert.match(baseline.text, /找不到包含场景|还没有任何运行记录/);

    const perf = await call(client, 'approve_perf_baseline', { scene: 'missing' });
    assert.equal(perf.isError, true);

    const impact = await call(client, 'baseline_impact', { scene: 'missing' });
    assert.equal(impact.isError, true);

    const triage = await call(client, 'triage_review', {
      run_id: 'does-not-exist',
      outcome: 'defect',
    });
    assert.equal(triage.isError, true);

    const security = await call(client, 'run_security_review');
    assert.equal(security.isError, true);
    assert.match(security.text, /未启用安全审查/);

    const explore = await call(client, 'run_explore');
    assert.equal(explore.isError, true);
    assert.match(explore.text, /未启用自主探索/);
  });
});
