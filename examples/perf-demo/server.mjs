import http from 'node:http';

const port = Number(process.argv[2] ?? 5210);
const stats = { requests: 0, errors: 0, totalMs: 0, latencies: [] };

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
    }));
    return;
  }
  finish(404, { ok: false, error: 'not-found' });
});

server.listen(port, '127.0.0.1', () => {
  console.log(`perf-demo server listening on http://127.0.0.1:${port}`);
});

process.on('SIGTERM', () => server.close(() => process.exit(0)));
