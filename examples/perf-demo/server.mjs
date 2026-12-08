import http from 'node:http';
import { createRequire } from 'node:module';

// 演示/验收用的 WebSocket 服务端；复用 Playwright 自带的 ws 实现，
// 避免客户端与服务端同源实现造成的自洽误判。
const require = createRequire(import.meta.url);
const { wsServer } = require('playwright-core/lib/utilsBundle');

const port = Number(process.argv[2] ?? 5210);
const stats = {
  requests: 0,
  errors: 0,
  totalMs: 0,
  latencies: [],
  wsConnections: 0,
  wsMessages: 0,
  wsBytes: 0,
};

const server = http.createServer((req, res) => {
  const started = Date.now();
  const finish = (status, body) => {
    stats.requests += 1;
    const latency = Date.now() - started;
    stats.totalMs += latency;
    stats.latencies.push(latency);
    if (stats.latencies.length > 5000) stats.latencies.shift();
    if (status >= 400) stats.errors += 1;
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  };

  if (req.url === '/') {
    finish(200, { ok: true, route: 'fast' });
    return;
  }
  if (req.url === '/slow') {
    setTimeout(() => finish(200, { ok: true, route: 'slow' }), 25);
    return;
  }
  if (req.url === '/metrics') {
    const sorted = [...stats.latencies].sort((a, b) => a - b);
    const p95 = sorted.length === 0 ? 0 : sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1)];
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({
      requests: stats.requests,
      errors: stats.errors,
      avgMs: stats.requests === 0 ? 0 : Math.round(stats.totalMs / stats.requests),
      p95Ms: p95,
      wsConnections: stats.wsConnections,
      wsMessages: stats.wsMessages,
      wsBytes: stats.wsBytes,
    }));
    return;
  }
  finish(404, { ok: false, error: 'not-found' });
});

const wss = new wsServer({ noServer: true });
server.on('upgrade', (req, socket, head) => {
  if ((req.url ?? '').split('?')[0] !== '/ws') {
    socket.destroy();
    return;
  }
  stats.wsConnections += 1;
  wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
});
wss.on('connection', (ws) => {
  ws.on('message', (data) => {
    const text = Buffer.isBuffer(data) ? data.toString('utf8') : String(data);
    stats.wsMessages += 1;
    stats.wsBytes += Buffer.byteLength(text);
    ws.send(text);
  });
});

server.listen(port, '127.0.0.1', () => {
  console.log(`perf-demo server listening on http://127.0.0.1:${port} (websocket: ws://127.0.0.1:${port}/ws)`);
});

function stop() {
  wss.close();
  server.close(() => process.exit(0));
}

process.on('SIGTERM', stop);
process.on('SIGINT', stop);