import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEPTH_DYNAMIC_BOUNDARY,
  runSecurityDepthDynamic,
  type SecurityDepthDynamicSpec,
} from '../src/security/depth-dynamic.js';

async function withServer(handler: http.RequestListener, run: (baseUrl: string) => Promise<void>): Promise<void> {
  const server = http.createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const address = server.address() as AddressInfo;
    await run(`http://127.0.0.1:${address.port}`);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

function fixtureHandler(state: { requests: string[]; counter: number }): http.RequestListener {
  return (req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const identity = String(req.headers['x-identity'] ?? 'anonymous');
    state.requests.push(`${req.method} ${url.pathname}${url.search} ${identity}`);
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const bodyText = Buffer.concat(chunks).toString('utf8');
      if (url.pathname === '/objects/owner-id') {
        if (req.method === 'GET') {
          res.statusCode = identity === 'owner' ? 200 : 403;
          res.end(JSON.stringify({ id: 'owner-id' }));
          return;
        }
        if (req.method === 'PUT' || req.method === 'DELETE') { res.statusCode = 200; res.end(JSON.stringify({ ok: true })); return; }
        res.statusCode = 403; res.end('forbidden'); return;
      }
      if (url.pathname === '/objects/missing-id') { res.statusCode = 404; res.end('missing'); return; }
      if (url.pathname === '/open-objects/owner-id') { res.statusCode = 200; res.end(JSON.stringify({ id: 'owner-id' })); return; }
      if (url.pathname === '/create') {
        state.counter += 1;
        res.statusCode = 200; res.end(JSON.stringify({ id: `obj-${state.counter}` })); return;
      }
      if (url.pathname === '/idem-create') {
        state.counter += 1;
        res.statusCode = 200; res.end(JSON.stringify({ id: `idem-${state.counter}` })); return;
      }
      if (url.pathname === '/text') {
        state.counter += 1;
        res.statusCode = 200; res.end(`plain-response-${state.counter}`); return;
      }
      if (url.pathname === '/alternate') {
        state.counter += 1;
        res.statusCode = state.counter % 2 === 0 ? 201 : 200; res.end(JSON.stringify({ ok: true })); return;
      }
      if (url.pathname === '/drop' || url.pathname.startsWith('/drop/')) { req.socket.destroy(); return; }
      if (url.pathname === '/state-nested') {
        state.counter += 1;
        res.statusCode = 200; res.end(JSON.stringify({ data: { state: `nested-${state.counter}` } })); return;
      }
      if (url.pathname.startsWith('/path-echo/')) {
        const target = decodeURIComponent(url.pathname.slice('/path-echo/'.length));
        if (target.startsWith('http://127.0.0.1:')) void fetch(target).catch(() => undefined);
        res.statusCode = 200; res.end('received'); return;
      }
      if (url.pathname === '/idem') {
        const key = String(req.headers['idempotency-key'] ?? '');
        res.statusCode = 200; res.end(JSON.stringify({ id: key ? 'obj-fixed' : `obj-${++state.counter}` })); return;
      }
      if (url.pathname === '/numeric') {
        state.counter += 1;
        res.statusCode = 200; res.end(JSON.stringify({ total: state.counter })); return;
      }
      if (url.pathname === '/boom') { res.statusCode = 500; res.end('server error'); return; }
      if (url.pathname === '/state' || url.pathname.startsWith('/state/')) {
        let parsed: Record<string, unknown> = {};
        try { parsed = JSON.parse(bodyText) as Record<string, unknown>; } catch { /* ignore */ }
        if (String(parsed.value ?? '').includes('<script>')) {
          res.statusCode = 500; res.end('Traceback (most recent call last): at handler (/app/state.js:10:1)'); return;
        }
        state.counter += 1;
        res.statusCode = 200; res.end(JSON.stringify({ state: `s${state.counter}` })); return;
      }
      if (url.pathname === '/echo-query') {
        const target = url.searchParams.get('url');
        if (target) void fetch(target).catch(() => undefined);
        res.statusCode = 200; res.end('received'); return;
      }
      if (url.pathname === '/echo-body') {
        let parsed: Record<string, unknown> = {};
        try { parsed = JSON.parse(bodyText) as Record<string, unknown>; } catch { /* ignore */ }
        const target = typeof parsed.callback === 'string' ? parsed.callback : '';
        if (target.startsWith('http://127.0.0.1:')) void fetch(target).catch(() => undefined);
        res.statusCode = 200; res.end('received'); return;
      }
      if (url.pathname === '/no-fetch') { res.statusCode = 200; res.end('not fetched'); return; }
      res.statusCode = 404; res.end('not found');
    });
  };
}

test('E-204 动态深度 BOLA：显式写/删方法负向测试与自访问对照区分', async () => {
  const state = { requests: [] as string[], counter: 0 };
  await withServer(fixtureHandler(state), async (baseUrl) => {
    const spec: SecurityDepthDynamicSpec = {
      baseUrl,
      identities: [
        { name: 'owner', headers: { 'x-identity': 'owner' }, cookies: { session: 'o' } },
        { name: 'other', headers: { 'x-identity': 'other' } },
      ],
      bola: [
        { name: 'record', path: '/objects/{id}', ownerId: 'owner-id', ownerIdentity: 'owner', otherIdentity: 'other', methods: ['GET', 'PUT', 'PATCH', 'DELETE'] },
        { name: 'open-read', path: '/open-objects/{id}', ownerId: 'owner-id', ownerIdentity: 'owner', otherIdentity: 'other' },
        { name: 'drop-request', path: '/drop/{id}', ownerId: 'owner-id', ownerIdentity: 'owner', otherIdentity: 'other', methods: ['PUT'] },
        { name: 'missing-owner', path: '/objects/{id}', ownerId: 'missing-id', ownerIdentity: 'owner', otherIdentity: 'other', methods: ['GET'] },
        { name: 'unknown-identity', path: '/objects/{id}', ownerId: 'owner-id', ownerIdentity: 'owner', otherIdentity: 'ghost' },
        { name: '', path: '/x', ownerId: '1', ownerIdentity: 'owner', otherIdentity: 'other' },
      ],
    };
    const result = await runSecurityDepthDynamic(spec);
    assert.equal(result.boundary, DEPTH_DYNAMIC_BOUNDARY);
    const rules = result.findings.map((item) => item.ruleId).sort();
    assert.deepEqual(rules, ['dast.authz.bola-delete', 'dast.authz.bola-put', 'dast.authz.bola-read']);
    assert.ok(!result.findings.some((item) => item.ruleId === 'dast.authz.bola-patch'));
    assert.ok(result.findings.some((item) => item.title.includes('写/删(PUT)')));
    assert.ok(result.findings.some((item) => item.title.includes('写/删(DELETE)')));
    assert.ok(result.findings.some((item) => item.title.includes('读取疑似越权：open-read') && item.severity === 'high'));
    assert.ok(state.requests.some((line) => line.startsWith('PUT /objects/owner-id other')));
    assert.ok(state.requests.some((line) => line.startsWith('PATCH /objects/owner-id other')));
    assert.ok(result.checks.some((item) => item.name === 'record' && item.status === 'passed' && item.detail.includes('PATCH')));
    assert.ok(result.checks.some((item) => item.name === 'open-read' && item.status === 'finding'));
    assert.ok(result.incomplete.some((line) => line.includes('owner 基线返回 404')));
    assert.ok(result.incomplete.some((line) => line.includes('bola drop-request PUT 请求失败')));
    assert.ok(result.incomplete.some((line) => line.includes('不存在的身份')));
    assert.ok(result.incomplete.some((line) => line.includes('缺少 name/path/ownerId')));
  });
});

test('E-204 动态深度并发/重放/幂等：重复副作用、幂等键通过、计数变化与服务端错误', async () => {
  const state = { requests: [] as string[], counter: 0 };
  await withServer(fixtureHandler(state), async (baseUrl) => {
    const result = await runSecurityDepthDynamic({
      baseUrl,
      identities: [{ name: 'user', headers: { 'x-identity': 'user' } }],
      replay: [
        { name: 'concurrent-create', path: '/create', method: 'POST', body: { amount: 1 }, concurrency: 2, repeats: 2, identity: 'user' },
        { name: 'sequential-create', path: '/create', repeats: 2 },
        { name: 'keyed-duplicate', path: '/idem-create', repeats: 2, idempotencyHeader: 'idempotency-key' },
        { name: 'idempotent-create', path: '/idem', method: 'POST', body: { amount: 1 }, repeats: 2, idempotencyHeader: 'idempotency-key', idempotencyKey: 'same-key', identity: 'user' },
        { name: 'numeric-change', path: '/numeric', method: 'POST', body: {}, repeats: 2 },
        { name: 'text-inconsistent', path: '/text', repeats: 2 },
        { name: 'alternate-status', path: '/alternate', repeats: 2 },
        { name: 'drop-replay', path: '/drop', repeats: 2 },
        { name: 'server-boom-sequential', path: '/boom', method: 'POST', body: {}, repeats: 2 },
        { name: 'server-boom-concurrent', path: '/boom', method: 'POST', body: {}, repeats: 2, concurrency: 2 },
        { name: 'bad-repeats', path: '/create', repeats: 1 },
        { name: 'bad-concurrency', path: '/create', concurrency: 9 },
        { name: 'unknown-identity', path: '/create', identity: 'ghost' },
        { name: '', path: '/create' },
      ],
    });
    const byRule = (ruleId: string) => result.findings.filter((item) => item.ruleId === ruleId);
    assert.equal(byRule('depth.concurrency.duplicate-side-effect').length, 1);
    assert.ok(byRule('depth.idempotency.replay-sensitive').some((item) => item.title.includes('sequential-create') && !item.description.includes('携带相同')));
    assert.ok(byRule('depth.idempotency.replay-sensitive').some((item) => item.title.includes('keyed-duplicate') && item.description.includes('携带相同 idempotency-key')));
    assert.equal(byRule('depth.idempotency.replay-inconsistent').length, 3);
    assert.ok(byRule('depth.idempotency.replay-inconsistent').some((item) => item.title.includes('numeric-change') && item.description.includes('计数字段变化')));
    assert.ok(byRule('depth.idempotency.replay-inconsistent').some((item) => item.title.includes('text-inconsistent') && !item.description.includes('计数字段变化')));
    assert.equal(byRule('depth.idempotency.server-error').length, 1);
    assert.equal(byRule('depth.concurrency.server-error').length, 1);
    assert.equal(result.findings.some((item) => item.title.includes('idempotent-create')), false);
    assert.ok(result.checks.some((item) => item.name === 'idempotent-create' && item.status === 'passed'));
    assert.ok(result.incomplete.some((line) => line.includes('replay drop-replay 请求失败')));
    assert.ok(result.incomplete.some((line) => line.includes('repeats 必须是')));
    assert.ok(result.incomplete.some((line) => line.includes('concurrency 必须是')));
    assert.ok(result.incomplete.some((line) => line.includes('不存在的身份')));
    assert.ok(result.incomplete.some((line) => line.includes('缺少 name/path')));
  });
});

test('E-204 动态深度状态化 fuzz：多步状态链、服务端错误/堆栈披露与预算不完整', async () => {
  const state = { requests: [] as string[], counter: 0 };
  await withServer(fixtureHandler(state), async (baseUrl) => {
    const result = await runSecurityDepthDynamic({
      baseUrl,
      maxRequests: 30,
      identities: [{ name: 'default', headers: { 'x-identity': 'state' } }],
      statefulFuzz: [
        { name: 'state-chain', path: '/state', method: 'POST', seedBody: { value: 'seed' }, field: 'value', payloads: ['ok', '<script>alert(1)</script>'], steps: 3, stateKey: 'state', nextPath: '/state/{state}/next' },
        { name: 'nested-state', path: '/state-nested', steps: 2, stateKey: 'state', nextPath: '/state/{state}/next' },
        { name: 'default-steps', path: '/state' },
        { name: 'drop-state', path: '/drop', steps: 1 },
        { name: 'bad-steps', path: '/state', steps: 50 },
        { name: '', path: '/state' },
      ],
    });
    assert.ok(result.findings.some((item) => item.ruleId === 'fuzz.stateful.server-error'));
    assert.ok(result.findings.some((item) => item.ruleId === 'fuzz.stateful.stack-trace-disclosure'));
    assert.ok(state.requests.some((line) => line.includes('/state/s1/next')));
    assert.ok(state.requests.some((line) => line.includes('/state/nested-') && line.includes('next')));
    assert.ok(result.checks.some((item) => item.name === 'state-chain' && item.status === 'finding'));
    assert.ok(result.checks.some((item) => item.name === 'default-steps' && item.detail === 'steps=4 method=POST'));
    assert.ok(result.checks.some((item) => item.name === 'nested-state' && item.detail === 'steps=2 method=POST'));
    assert.ok(result.incomplete.some((line) => line.includes('statefulFuzz drop-state 请求失败')));
    assert.ok(result.incomplete.some((line) => line.includes('steps 必须是')));
    assert.ok(result.incomplete.some((line) => line.includes('缺少 name/path')));
    const budget = await runSecurityDepthDynamic({
      baseUrl,
      maxRequests: 1,
      statefulFuzz: [{ name: 'over-budget', path: '/state', steps: 2 }],
    });
    assert.ok(budget.incomplete.some((line) => line.includes('超过 maxRequests=1')));
  });
});

test('E-204 动态深度回调确认：SSRF 查询/请求体真实回调确认、未回调不冒充安全', async () => {
  const state = { requests: [] as string[], counter: 0 };
  await withServer(fixtureHandler(state), async (baseUrl) => {
    const result = await runSecurityDepthDynamic({
      baseUrl,
      identities: [{ name: 'default', headers: { 'x-identity': 'tester' } }],
      callback: [
        { name: 'ssrf-query', path: '/echo-query', param: 'url', inject: 'query', callbackTimeoutMs: 1500 },
        { name: 'ssrf-body', path: '/echo-body', method: 'POST', param: 'callback', inject: 'body', payloads: ['{callback}'], callbackTimeoutMs: 1500 },
        { name: 'defaults', path: '/echo-query' },
        { name: 'path-inject', path: '/path-echo/{value}', inject: 'path' },
        { name: 'no-callback', path: '/no-fetch', param: 'url', inject: 'query', callbackTimeoutMs: 200 },
        { name: 'bad-path', path: '/no-fetch', inject: 'path', callbackTimeoutMs: 100 },
        { name: 'drop-callback', path: '/drop' },
        { name: '', path: '/no-fetch' },
      ],
    });
    const confirmed = result.findings.filter((item) => item.ruleId === 'dast.ssrf.callback-confirmed');
    assert.equal(confirmed.length, 4);
    assert.ok(confirmed.every((item) => item.severity === 'high'));
    assert.ok(result.checks.some((item) => item.name === 'no-callback' && item.status === 'not_confirmed'));
    assert.ok(result.checks.some((item) => item.name === 'bad-path' && item.status === 'not_confirmed'));
    assert.ok(result.incomplete.some((line) => line.includes('callback drop-callback 请求失败')));
    assert.ok(result.incomplete.some((line) => line.includes('callback 条目缺少 name/path')));
  });
});

test('E-204 动态深度 spec 校验：非法 URL/凭据/预算/身份结构失败闭合', async () => {
  await assert.rejects(runSecurityDepthDynamic(null), /必须是 JSON 对象/);
  await assert.rejects(runSecurityDepthDynamic({ baseUrl: 'not a url' }), /不是合法 URL/);
  await assert.rejects(runSecurityDepthDynamic({ baseUrl: 'ftp://x.test' }), /只支持 http\/https/);
  await assert.rejects(runSecurityDepthDynamic({ baseUrl: 'http://u:p@x.test' }), /不能内嵌凭据/);
  await assert.rejects(runSecurityDepthDynamic({ baseUrl: 'http://127.0.0.1:1', maxRequests: 0 }), /maxRequests/);
  await assert.rejects(runSecurityDepthDynamic({ baseUrl: 'http://127.0.0.1:1', timeoutMs: 50 }), /timeoutMs/);
  await assert.rejects(runSecurityDepthDynamic({ baseUrl: 'http://127.0.0.1:1', identities: 'bad' }), /identities 必须是数组/);
  await assert.rejects(runSecurityDepthDynamic({ baseUrl: 'http://127.0.0.1:1', identities: [{ name: '' }] }), /需要 name/);
  const empty = await runSecurityDepthDynamic({ baseUrl: 'http://127.0.0.1:1' });
  assert.equal(empty.findings.length, 0);
  assert.equal(empty.requests, 0);
});

function runCli(args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  const root = fileURLToPath(new URL('../../../', import.meta.url));
  const cli = path.join(root, '.tmp/test-build/src/cli/index.js');
  return new Promise((resolve) => {
    execFile(process.execPath, [cli, ...args], { cwd: root, encoding: 'utf8' }, (error, stdout, stderr) => {
      resolve({ code: typeof (error as { code?: unknown })?.code === 'number' ? (error as { code: number }).code : error ? 1 : 0, stdout, stderr });
    });
  });
}

test('E-204 security-depth CLI 动态模式：授权要求、非本机保护、JSON/文本/落盘与退出码', async () => {
  const state = { requests: [] as string[], counter: 0 };
  const dir = await mkdtemp(path.join(os.tmpdir(), 'eyeguard-depth-dynamic-cli-'));
  try {
    await writeFile(path.join(dir, 'app.ts'), 'export const ok = 1;\n', 'utf8');
    await withServer(fixtureHandler(state), async (baseUrl) => {
      const specPath = path.join(dir, 'dynamic.json');
      await writeFile(specPath, JSON.stringify({
        baseUrl,
        replay: [{ name: 'dup', path: '/create', method: 'POST', body: { amount: 1 }, concurrency: 2, repeats: 2 }],
      }), 'utf8');
      const outPath = path.join(dir, 'depth.json');
      const ok = await runCli(['security-depth', '--target', dir, '--dynamic', specPath, '--authorize', 'auth-ref-1', '--out', outPath, '--json']);
      assert.equal(ok.code, 1, ok.stderr);
      const report = JSON.parse(await readFile(outPath, 'utf8')) as {
        dynamic: { authorization: string; findings: Array<{ ruleId: string }>; boundary: string; requests: number };
        summary: { dynamicFindings: number; verdict: string };
      };
      assert.equal(report.dynamic.authorization, 'auth-ref-1');
      assert.equal(report.dynamic.boundary, DEPTH_DYNAMIC_BOUNDARY);
      assert.ok(report.dynamic.findings.some((item) => item.ruleId === 'depth.concurrency.duplicate-side-effect'));
      assert.equal(report.summary.dynamicFindings, 1);
      assert.equal(report.summary.verdict, 'needs_review');
      const text = await runCli(['security-depth', '--target', dir, '--dynamic', specPath, '--authorize', 'auth-ref-1']);
      assert.equal(text.code, 1, text.stderr);
      assert.match(text.stdout, /动态深度：请求 \d+ 个，检查 \d+ 项，finding 1/);
      assert.match(text.stdout, /边界：/);
      const noAuth = await runCli(['security-depth', '--target', dir, '--dynamic', specPath]);
      assert.equal(noAuth.code, 2);
      assert.match(noAuth.stderr, /必须同时提供非空 --authorize/);
      const nonLocalPath = path.join(dir, 'nonlocal.json');
      await writeFile(nonLocalPath, JSON.stringify({ baseUrl: 'https://example.invalid' }), 'utf8');
      const nonLocal = await runCli(['security-depth', '--target', dir, '--dynamic', nonLocalPath, '--authorize', 'auth-ref-1']);
      assert.equal(nonLocal.code, 2);
      assert.match(nonLocal.stderr, /不是本机地址/);
      const cleanPath = path.join(dir, 'clean-dynamic.json');
      await writeFile(cleanPath, JSON.stringify({ baseUrl: 'http://127.0.0.1:1' }), 'utf8');
      const clean = await runCli(['security-depth', '--target', dir, '--dynamic', cleanPath, '--authorize', 'auth-ref-1', '--json']);
      assert.equal(clean.code, 0, clean.stderr);
      const cleanReport = JSON.parse(clean.stdout) as { dynamic: { requests: number }; summary: { verdict: string } };
      assert.equal(cleanReport.dynamic.requests, 0);
      assert.equal(cleanReport.summary.verdict, 'ok');
      const incompleteSpecPath = path.join(dir, 'incomplete-dynamic.json');
      await writeFile(incompleteSpecPath, JSON.stringify({
        baseUrl,
        maxRequests: 1,
        statefulFuzz: [{ name: 'over-budget', path: '/state', steps: 2 }],
      }), 'utf8');
      const incomplete = await runCli(['security-depth', '--target', dir, '--dynamic', incompleteSpecPath, '--authorize', 'auth-ref-1']);
      assert.equal(incomplete.code, 1, incomplete.stderr);
      assert.match(incomplete.stdout, /不完整 1 项/);
      assert.match(incomplete.stdout, /不完整：statefulFuzz over-budget 请求失败/);
      const bad = await runCli(['security-depth', '--target', dir, '--dynamic', path.join(dir, 'broken.json'), '--authorize', 'x']);
      assert.equal(bad.code, 2);
      assert.match(bad.stderr, /读取或解析失败|错误/);
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
