// E-103 API/状态/业务预言机本地验收服务：默认满足不变量，?bug= 参数按需注入对应缺陷。
import { createServer } from 'node:http';

const port = Number(process.env.PORT ?? 5231);
const ITEMS = [1, 2, 3, 4, 5].map((id) => ({ id, name: `item-${id}` }));
let state = { orders: [], concurrent: [], flakyCalls: 0, nextConcurrent: 1 };

function json(response, status, body) {
  response.writeHead(status, { 'content-type': 'application/json' });
  response.end(JSON.stringify(body));
}

function resetState() {
  state = { orders: [], concurrent: [], flakyCalls: 0, nextConcurrent: 1 };
}

async function readJson(request) {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  if (chunks.length === 0) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    return {};
  }
}

const server = createServer(async (request, response) => {
  const url = new URL(request.url ?? '/', 'http://localhost');
  const bug = url.searchParams.get('bug') ?? '';
  const path = url.pathname;

  if (request.method === 'GET' && path === '/health') return json(response, 200, { ok: true });
  if (request.method === 'POST' && path === '/api/reset') {
    resetState();
    return json(response, 200, { reset: true });
  }
  if (request.method === 'GET' && path === '/api/admin') {
    const auth = request.headers.authorization ?? '';
    if (auth === 'Bearer admin') return json(response, 200, { ok: true, role: 'admin' });
    if (bug === 'open') return json(response, 200, { ok: true, role: 'user' });
    return json(response, 403, { error: 'forbidden' });
  }
  if (request.method === 'POST' && path === '/api/orders') {
    const body = await readJson(request);
    if (typeof body.qty === 'number' && body.qty <= 0) {
      return json(response, 400, { error: bug === 'wrong_code' ? 'wrong_code' : 'invalid_quantity' });
    }
    if (body.sku === 'none') return json(response, 404, { error: 'sku_not_found' });
    return json(response, 201, { id: `order-${state.orders.length + 1}`, sku: body.sku ?? 'p-1', qty: body.qty ?? 1 });
  }
  if (request.method === 'GET' && path === '/api/items') {
    const page = Math.max(1, Number(url.searchParams.get('page') ?? '1') || 1);
    const size = Math.max(1, Number(url.searchParams.get('size') ?? '2') || 2);
    let items = ITEMS.slice((page - 1) * size, page * size);
    if (page === 2 && bug === 'dup') items = [items[0], { ...items[0], name: 'duplicate' }].filter(Boolean);
    if (page === 2 && bug === 'order') items = [...items].reverse();
    if (page === 1 && bug === 'size') items = ITEMS.slice(0, size + 1);
    return json(response, 200, { page, items });
  }
  if (request.method === 'POST' && path === '/api/concurrent') {
    const id = bug === 'race' ? 'dup' : `c-${state.nextConcurrent++}`;
    state.concurrent.push({ id });
    return json(response, 201, { id });
  }
  if (request.method === 'GET' && path === '/api/concurrent') {
    return json(response, 200, { orders: state.concurrent });
  }
  if (request.method === 'GET' && path === '/api/flaky') {
    if (bug === 'always-fail') return json(response, 503, { state: 'unavailable' });
    state.flakyCalls += 1;
    if (state.flakyCalls === 1) return json(response, 503, { state: 'retry' });
    return json(response, 200, { state: 'ok' });
  }
  if (request.method === 'POST' && path === '/api/cancel') {
    return json(response, 202, { status: 'cancelled' });
  }
  if (request.method === 'GET' && path === '/api/slow') {
    const ms = Math.max(0, Math.min(3000, Number(url.searchParams.get('ms') ?? '0') || 0));
    await new Promise((resolve) => setTimeout(resolve, ms));
    return json(response, 200, { ok: true, ms });
  }
  return json(response, 404, { error: 'not_found', path });
});

server.listen(port, '127.0.0.1', () => {
  console.log(`oracle-site listening on http://127.0.0.1:${port}`);
});
const shutdown = () => server.close(() => process.exit(0));
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
