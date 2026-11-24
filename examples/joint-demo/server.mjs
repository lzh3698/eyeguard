import { createServer } from 'node:http';

const port = Number(process.env.PORT ?? 5219);
const products = new Map();
let nextId = 1;

function json(response, status, payload) {
  const text = JSON.stringify(payload, null, 2);
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(text),
    'cache-control': 'no-store',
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

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (char) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[char]));
}

function page(product) {
  const title = product ? escapeHtml(product.title) : '联合验收演示';
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<style>
  body{margin:0;font:16px/1.6 system-ui,"Microsoft YaHei",sans-serif;background:#f6f7f8;color:#1f2933}
  main{max-width:680px;margin:48px auto;padding:28px;background:#fff;border:1px solid #e4e7eb;border-radius:14px}
  h1{margin:0 0 12px;font-size:26px}
  .meta{color:#6b7280}
  a{color:#0f766e}
</style>
</head>
<body>
<main>
  <h1 id="title">${title}</h1>
  <p class="meta" id="meta">${product ? `商品 ${escapeHtml(product.id)} · 价格 ¥${product.price}` : 'API 创建商品后，本页展示跨层结果。'}</p>
  <p><a href="/products">商品列表</a></p>
</main>
</body>
</html>`;
}

const server = createServer(async (request, response) => {
  const url = new URL(request.url ?? '/', 'http://localhost');

  if (request.method === 'GET' && url.pathname === '/favicon.ico') {
    response.writeHead(204);
    response.end();
    return;
  }

  if (request.method === 'GET' && (url.pathname === '/' || url.pathname === '/products')) {
    const items = [...products.values()];
    response.writeHead(200, {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
    });
    response.end(items.length === 0
      ? page(null)
      : page(items[items.length - 1]));
    return;
  }

  if (request.method === 'POST' && url.pathname === '/api/products') {
    let payload;
    try {
      payload = await readJsonBody(request);
    } catch (error) {
      json(response, 400, { error: error.message });
      return;
    }
    if (!payload || typeof payload.title !== 'string' || payload.title.trim() === '') {
      json(response, 400, { error: 'invalid_payload', expected: { title: 'string' } });
      return;
    }
    const id = `jp-${nextId}`;
    nextId += 1;
    const product = {
      id,
      title: payload.title,
      price: typeof payload.price === 'number' ? payload.price : 199,
      secret: 'joint-secret-123',
    };
    products.set(id, product);
    json(response, 201, product);
    return;
  }

  const productMatch = /^\/api\/products\/([^/]+)$/.exec(url.pathname);
  if (request.method === 'GET' && productMatch) {
    const product = products.get(decodeURIComponent(productMatch[1]));
    if (!product) {
      json(response, 404, { error: 'not_found' });
      return;
    }
    json(response, 200, product);
    return;
  }

  const pageMatch = /^\/product\/([^/]+)$/.exec(url.pathname);
  if (request.method === 'GET' && pageMatch) {
    const product = products.get(decodeURIComponent(pageMatch[1]));
    if (!product) {
      response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
      response.end('Not Found');
      return;
    }
    response.writeHead(200, {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
    });
    response.end(page(product));
    return;
  }

  json(response, 404, { error: 'route_not_found', method: request.method, path: url.pathname });
});

server.listen(port, '127.0.0.1', () => {
  console.log(`joint demo listening on http://127.0.0.1:${port}`);
});

const shutdown = () => {
  server.close(() => process.exit(0));
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
