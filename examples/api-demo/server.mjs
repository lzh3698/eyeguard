import { createServer } from 'node:http';

const port = Number(process.env.PORT ?? 5204);
const startedAt = Date.now();

const products = [
  { id: 'p-1', name: 'Mechanical Keyboard', price: 299.9, stock: 12 },
  { id: 'p-2', name: 'USB-C Hub', price: 129.5, stock: 0 },
  { id: 'p-3', name: 'Ergonomic Mouse', price: 89.9, stock: 34 },
];
const orders = new Map([
  ['order-1', { id: 'order-1', sku: 'p-1', qty: 1, status: 'paid' }],
]);
let nextOrder = 2;
let requestSeq = 0;
const noteApplies = new Map();
let metaCart = [];
let metaSettings = { theme: 'light', lang: 'zh' };
let metaTags = [];
let metaTagSeq = 0;

const TRANSITIONS = {
  created: ['paid'],
  paid: ['shipped'],
  shipped: ['delivered'],
  delivered: [],
};

function json(response, status, payload, headers = {}) {
  const text = JSON.stringify(payload, null, 2);
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(text),
    ...headers,
  });
  response.end(text);
}

function readJsonBody(request) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    request.on('data', (chunk) => {
      size += chunk.byteLength;
      if (size > 64 * 1024) {
        reject(new Error('payload_too_large'));
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });
    request.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8');
      if (text.trim() === '') {
        resolve(null);
        return;
      }
      try {
        resolve(JSON.parse(text));
      } catch {
        reject(new Error('invalid_json'));
      }
    });
    request.on('error', reject);
  });
}

const server = createServer(async (request, response) => {
  const url = new URL(request.url ?? '/', 'http://localhost');
  const bug = url.searchParams.get('bug') ?? '';
  requestSeq += 1;
  response.setHeader('x-service', 'eyeguard-api-demo');
  response.setHeader('x-request-id', `req-${requestSeq}`);
  response.setHeader('cache-control', 'no-store');

  if (bug === 'slow') await new Promise((resolve) => setTimeout(resolve, 300));

  if (request.method === 'GET' && url.pathname === '/health') {
    if (bug === 'error') {
      json(response, 500, { status: 'error', error: 'internal_error' });
      return;
    }
    json(response, 200, {
      status: 'ok',
      version: '1.0.0',
      uptime_s: Math.round((Date.now() - startedAt) / 1000),
    });
    return;
  }

  if (request.method === 'GET' && url.pathname === '/api/products') {
    if (bug === 'error') {
      json(response, 500, { error: 'internal_error', message: 'simulated failure' });
      return;
    }
    const items = bug === 'shape'
      ? products.map(({ price, ...rest }) => rest)
      : products;
    json(response, 200, {
      items,
      total: items.length,
      bug: bug || null,
    });
    return;
  }

  if (request.method === 'GET' && url.pathname === '/api/carts/demo') {
    const items = [
      { sku: 'p-1', qty: 1, amount: 299.9 },
      { sku: 'p-3', qty: 2, amount: 179.8 },
    ];
    const sum = Math.round(items.reduce((acc, item) => acc + item.amount, 0) * 100) / 100;
    json(response, 200, {
      items,
      total: bug === 'sum' ? Math.round((sum + 10) * 100) / 100 : sum,
    });
    return;
  }

  const productMatch = /^\/api\/products\/([^/]+)$/.exec(url.pathname);
  if (request.method === 'GET' && productMatch) {
    const id = decodeURIComponent(productMatch[1]);
    const product = products.find((item) => item.id === id);
    if (!product) {
      json(response, 404, { error: 'not_found', id });
      return;
    }
    json(response, 200, product);
    return;
  }

  if (request.method === 'POST' && url.pathname === '/api/orders') {
    let payload;
    try {
      payload = await readJsonBody(request);
    } catch (error) {
      json(response, 400, { error: error.message });
      return;
    }
    if (!payload || typeof payload.sku !== 'string' || !Number.isInteger(payload.qty)) {
      json(response, 400, { error: 'invalid_payload', expected: { sku: 'string', qty: 'integer' } });
      return;
    }
    const product = products.find((item) => item.id === payload.sku);
    if (!product) {
      json(response, 422, { error: 'unknown_sku', sku: payload.sku });
      return;
    }
    if (payload.qty <= 0) {
      json(response, 400, { error: 'invalid_quantity', qty: payload.qty });
      return;
    }
    if (product.stock <= 0) {
      json(response, 409, { error: 'out_of_stock', sku: payload.sku });
      return;
    }
    const id = `order-${nextOrder}`;
    nextOrder += 1;
    const order = {
      id,
      sku: payload.sku,
      qty: payload.qty,
      status: 'created',
      total: Math.round(product.price * payload.qty * 100) / 100,
    };
    orders.set(id, order);
    json(response, 201, order, { location: `/api/orders/${id}` });
    return;
  }

  const orderMatch = /^\/api\/orders\/([^/]+)$/.exec(url.pathname);
  if (orderMatch) {
    const id = decodeURIComponent(orderMatch[1]);
    if (request.method === 'GET') {
      const order = orders.get(id);
      if (!order) {
        json(response, 404, { error: 'not_found', id });
        return;
      }
      json(response, 200, order);
      return;
    }
    if (request.method === 'DELETE') {
      if (!orders.has(id)) {
        json(response, 404, { error: 'not_found', id });
        return;
      }
      orders.delete(id);
      response.writeHead(204);
      response.end();
      return;
    }
  }

  const transitionMatch = /^\/api\/orders\/([^/]+)\/transition$/.exec(url.pathname);
  if (request.method === 'POST' && transitionMatch) {
    const id = decodeURIComponent(transitionMatch[1]);
    const order = orders.get(id);
    if (!order) {
      json(response, 404, { error: 'not_found', id });
      return;
    }
    let payload;
    try {
      payload = await readJsonBody(request);
    } catch (error) {
      json(response, 400, { error: error.message });
      return;
    }
    const to = payload && typeof payload.to === 'string' ? payload.to : undefined;
    if (!to) {
      json(response, 400, { error: 'invalid_payload', expected: { to: 'string' } });
      return;
    }
    const allowed = TRANSITIONS[order.status] ?? [];
    if (bug !== 'transition' && !allowed.includes(to)) {
      json(response, 409, { error: 'illegal_transition', from: order.status, to });
      return;
    }
    order.status = to;
    json(response, 200, order);
    return;
  }

  const noteMatch = /^\/api\/orders\/([^/]+)\/note$/.exec(url.pathname);
  if (request.method === 'PUT' && noteMatch) {
    const id = decodeURIComponent(noteMatch[1]);
    const order = orders.get(id);
    if (!order) {
      json(response, 404, { error: 'not_found', id });
      return;
    }
    let payload;
    try {
      payload = await readJsonBody(request);
    } catch (error) {
      json(response, 400, { error: error.message });
      return;
    }
    if (!payload || typeof payload.note !== 'string' || payload.note.trim() === '') {
      json(response, 400, { error: 'invalid_payload', expected: { note: 'string' } });
      return;
    }
    if (bug === 'note') {
      const applies = (noteApplies.get(id) ?? 0) + 1;
      noteApplies.set(id, applies);
      order.note = `${payload.note}#${applies}`;
    } else {
      order.note = payload.note;
    }
    json(response, 200, order);
    return;
  }

  if (request.method === 'POST' && url.pathname === '/api/reset') {
    metaCart = [];
    metaSettings = { theme: 'light', lang: 'zh' };
    metaTags = [];
    metaTagSeq = 0;
    json(response, 200, { ok: true });
    return;
  }

  if (request.method === 'POST' && url.pathname === '/api/metamorphic/cart/items') {
    let payload;
    try {
      payload = await readJsonBody(request);
    } catch (error) {
      json(response, 400, { error: error.message });
      return;
    }
    const product = products.find((item) => item.id === payload?.sku);
    if (!product) {
      json(response, 404, { error: 'product_not_found', sku: payload?.sku ?? null });
      return;
    }
    // bug=order：仅第一件加购商品打折，使总额依赖加入顺序
    const amount = bug === 'order' && metaCart.length === 0
      ? Math.round(product.price * 50) / 100
      : product.price;
    metaCart.push({ sku: product.id, qty: 1, amount });
    json(response, 201, { ok: true, count: metaCart.length });
    return;
  }

  if (request.method === 'GET' && url.pathname === '/api/metamorphic/cart') {
    const total = Math.round(metaCart.reduce((acc, item) => acc + item.amount, 0) * 100) / 100;
    json(response, 200, { items: metaCart, total });
    return;
  }

  if (request.method === 'GET' && url.pathname === '/api/metamorphic/settings') {
    json(response, 200, metaSettings);
    return;
  }

  if (request.method === 'PUT' && url.pathname === '/api/metamorphic/settings') {
    let payload;
    try {
      payload = await readJsonBody(request);
    } catch (error) {
      json(response, 400, { error: error.message });
      return;
    }
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      json(response, 400, { error: 'invalid_payload' });
      return;
    }
    // bug=rt：导入时篡改主题，使导出→导入→导出不再一致
    metaSettings = bug === 'rt' ? { ...payload, theme: `${payload.theme ?? ''}-mutated` } : { ...payload };
    json(response, 200, { ok: true });
    return;
  }

  if (request.method === 'POST' && url.pathname === '/api/metamorphic/tags') {
    let payload;
    try {
      payload = await readJsonBody(request);
    } catch (error) {
      json(response, 400, { error: error.message });
      return;
    }
    const name = payload?.name;
    if (typeof name !== 'string' || name.trim() === '') {
      json(response, 400, { error: 'invalid_payload', expected: { name: 'string' } });
      return;
    }
    // bug=scale：不去重并附加序号，使终态随写入次数变化
    if (bug === 'scale') {
      metaTagSeq += 1;
      metaTags.push(`${name}-${metaTagSeq}`);
    } else if (!metaTags.includes(name)) {
      metaTags.push(name);
    }
    json(response, 201, { ok: true, count: metaTags.length });
    return;
  }

  if (request.method === 'GET' && url.pathname === '/api/metamorphic/tags') {
    json(response, 200, { tags: metaTags });
    return;
  }

  // proto3 契约导入演示：按 gRPC-gateway 风格用 JSON 暴露 demo.Greeter.SayHello。
  if (request.method === 'POST' && url.pathname === '/demo.Greeter/SayHello') {
    const bad = url.searchParams.get('bad') === '1';
    json(response, 200, {
      message: 'hello eyeguard',
      count: bad ? 'oops' : 3,
      tags: ['grpc', 'contract'],
    });
    return;
  }

  json(response, 404, { error: 'route_not_found', method: request.method, path: url.pathname });
});

server.listen(port, '127.0.0.1', () => {
  console.log(`api demo listening on http://127.0.0.1:${port}`);
});

const shutdown = () => {
  server.close(() => process.exit(0));
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
