import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

const port = Number(process.argv[2] ?? 5380);
const stateFile = path.resolve(process.argv[3] ?? '.state');

const THEMES = {
  a: { body: '#ffffff', box: '#3355ff', label: 'state-a' },
  b: { body: '#ffffff', box: '#ff5533', label: 'state-b' },
  big: { body: '#0b0b0b', box: '#22cc88', label: 'state-big' },
};

async function readState() {
  try {
    const value = (await readFile(stateFile, 'utf8')).trim();
    return THEMES[value] ? value : 'a';
  } catch {
    return 'a';
  }
}

function renderHtml(state) {
  const theme = THEMES[state] ?? THEMES.a;
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<title>EyeGuard baseline governance demo</title>
<style>
  html, body { margin: 0; padding: 0; width: 100%; height: 100%; }
  body { background: ${theme.body}; font-family: sans-serif; }
  #box { position: fixed; left: 60px; top: 60px; width: 200px; height: 150px; background: ${theme.box}; }
  #caption { position: fixed; left: 60px; top: 230px; color: #1f2937; font-size: 20px; }
</style>
</head>
<body data-state="${theme.label}">
  <div id="box"></div>
  <p id="caption">baseline governance demo · ${theme.label}</p>
</body>
</html>`;
}

const server = createServer(async (request, response) => {
  const url = new URL(request.url ?? '/', 'http://localhost');
  if (url.pathname === '/favicon.ico') {
    response.writeHead(204);
    response.end();
    return;
  }
  if (url.pathname === '/health') {
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ ok: true }));
    return;
  }
  if (url.pathname !== '/') {
    response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
    response.end('Not Found');
    return;
  }
  const state = await readState();
  response.writeHead(200, {
    'content-type': 'text/html; charset=utf-8',
    'cache-control': 'no-store',
  });
  response.end(renderHtml(state));
});

server.listen(port, '127.0.0.1', () => {
  console.log(`baseline governance demo listening on http://127.0.0.1:${port}`);
});

const shutdown = () => {
  server.close(() => process.exit(0));
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
