import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Config } from '../src/types.js';
import { createSecurityRequestBudget, scanDast } from '../src/security/dynamic.js';

function dastConfig(): Config {
  return {
    security: {
      authorization: {
        enabled: true,
        reference: 'authorized-test',
        allowedHosts: ['127.0.0.1'],
        allowProduction: false,
        maxRequests: 50,
        ratePerSecond: 1000,
      },
      sandbox: { mode: 'host', allowHostExecution: true },
      dast: {
        enabled: true,
        active: false,
        timeoutMs: 2000,
        identities: [
          { name: 'owner', headers: { 'x-identity': 'owner' }, cookies: {} },
          { name: 'other', headers: { 'x-identity': 'other' }, cookies: {} },
        ],
        protectedPaths: [],
        objects: [{ name: 'record', path: '/objects/{id}', ownerIdentity: 'owner', otherIdentity: 'other', ownerId: 'owner-id', otherId: 'other-id' }],
        upload: { enabled: false },
        fuzz: { enabled: false },
      },
    },
  } as unknown as Config;
}

async function withServer(handler: http.RequestListener, run: (baseUrl: string) => Promise<void>): Promise<void> {
  const server = http.createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const address = server.address() as AddressInfo;
    await run(`http://127.0.0.1:${address.port}/`);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

test('E-204 DAST IDOR 负向测试访问同一 owner 对象路径，不把 other 访问自己对象误报为越权', async () => {
  const seen: string[] = [];
  await withServer((req, res) => {
    const pathname = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
    const identity = String(req.headers['x-identity'] ?? 'anonymous');
    seen.push(`${req.method} ${pathname} ${identity}`);
    if (req.method === 'TRACE') { res.statusCode = 405; res.end(); return; }
    if (pathname === '/objects/other-id') { res.statusCode = 200; res.end(JSON.stringify({ owner: 'other' })); return; }
    if (pathname === '/objects/owner-id' && identity === 'owner') { res.statusCode = 200; res.end(JSON.stringify({ owner: 'owner' })); return; }
    if (pathname === '/objects/owner-id') { res.statusCode = 403; res.end('forbidden'); return; }
    res.statusCode = 404; res.end('not found');
  }, async (baseUrl) => {
    const outcome = await scanDast(dastConfig(), baseUrl, createSecurityRequestBudget());
    assert.equal(outcome.findings.some((item) => item.ruleId === 'dast.authz.idor-read'), false);
    assert.ok(seen.includes('GET /objects/owner-id owner'));
    assert.ok(seen.includes('GET /objects/owner-id other'));
    assert.ok(!seen.some((line) => line.includes('/objects/other-id')), '负向测试不应访问 other 自己的对象路径');
  });

  await withServer((req, res) => {
    const pathname = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
    if (req.method === 'TRACE') { res.statusCode = 405; res.end(); return; }
    if (pathname === '/objects/owner-id') { res.statusCode = 200; res.end(JSON.stringify({ owner: 'owner' })); return; }
    res.statusCode = 404; res.end('not found');
  }, async (baseUrl) => {
    const outcome = await scanDast(dastConfig(), baseUrl, createSecurityRequestBudget());
    assert.ok(outcome.findings.some((item) => item.ruleId === 'dast.authz.idor-read'));
  });
});
