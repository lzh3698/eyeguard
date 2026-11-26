import http from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const port = Number(process.env.MOCK_ENGINE_PORT ?? 5217);
const fixtureRoot = path.join(root, 'bridges', 'contract', 'fixtures');
const threeBridge = path.join(root, 'bridges', 'three', 'eyeguard-probe.js');
const engines = ['unity', 'unreal', 'godot', 'cocos', 'three', 'phaser', 'pixi'];

const appHtml = `<!doctype html>
<html lang="zh-CN">
<head><meta charset="utf-8"><title>EyeGuard Engine Probe</title></head>
<body><h1>EyeGuard Engine Probe</h1><p>端点探针验收占位页面。</p></body>
</html>`;

const threeHtml = `<!doctype html>
<html lang="zh-CN">
<head><meta charset="utf-8"><title>Three EyeGuard Bridge</title></head>
<body>
<h1>Three.js EyeGuard Bridge</h1>
<script type="module">
  import { createThreeProbe } from '/bridges/three/eyeguard-probe.js';
  const mesh = {
    isMesh: true,
    name: 'armor-mesh',
    visible: true,
    material: { name: 'armor' },
    children: [],
  };
  const scene = {
    name: 'three-browser',
    children: [mesh],
    traverse(visitor) {
      visitor(this);
      for (const child of this.children) visitor(child);
    },
  };
  const camera = {
    position: { x: 0, y: 2.4, z: 7.2 },
    fov: 55,
    near: 0.1,
    far: 200,
    visible: true,
  };
  const renderer = {
    info: { render: { frame: 180, calls: 1, triangles: 12 } },
    getSize() {
      return { width: 1280, height: 720 };
    },
  };
  const player = { position: { x: 1, y: 0, z: -2 }, visible: true };
  const navmesh = {
    nodes: [
      { id: 'n0', x: 0, y: 0, z: 0 },
      { id: 'n1', x: 2, y: 0, z: 0 },
      { id: 'n2', x: 2, y: 0, z: -2 },
    ],
    edges: [['n0', 'n1'], ['n1', 'n2']],
    floor_y: 0,
  };
  createThreeProbe({ scene, camera, renderer, player, navmesh }).install(window);
  document.title = 'Three EyeGuard Bridge';
</script>
</body>
</html>`;

function fixtureFor(kind, variant) {
  const snapshot = structuredClone(fixtures.get(kind));
  if (!snapshot.eyeguard_bridge) return snapshot;
  if (variant === 'absent') {
    delete snapshot.eyeguard_bridge;
    return snapshot;
  }
  if (variant === 'mismatch') {
    snapshot.eyeguard_bridge.engine = kind === 'unity' ? 'phaser' : 'unity';
    return snapshot;
  }
  if (variant === 'bad-contract') {
    snapshot.eyeguard_bridge.contract = 'eyeguard.probe-bridge/0';
    return snapshot;
  }
  return snapshot;
}

const fixtures = new Map();

async function preloadFixtures() {
  for (const kind of engines) {
    const file = path.join(fixtureRoot, `${kind}.json`);
    fixtures.set(kind, JSON.parse(await readFile(file, 'utf8')));
  }
}

const server = http.createServer(async (request, response) => {
  const url = new URL(request.url ?? '/', `http://127.0.0.1:${port}`);
  const json = (status, payload) => {
    response.writeHead(status, {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    });
    response.end(JSON.stringify(payload));
  };
  try {
    if (url.pathname === '/health') {
      json(200, { ok: true, engines });
      return;
    }
    if (url.pathname === '/favicon.ico') {
      response.writeHead(204, { 'cache-control': 'no-store' });
      response.end();
      return;
    }
    if (url.pathname === '/app') {
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
      response.end(appHtml);
      return;
    }
    if (url.pathname === '/three') {
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
      response.end(threeHtml);
      return;
    }
    if (url.pathname === '/bridges/three/eyeguard-probe.js') {
      response.writeHead(200, {
        'content-type': 'text/javascript; charset=utf-8',
        'cache-control': 'no-store',
      });
      response.end(await readFile(threeBridge));
      return;
    }
    const segments = url.pathname.split('/').filter(Boolean);
    if (segments[0] === 'probe' && engines.includes(segments[1])) {
      const snapshot = fixtureFor(segments[1], segments[2]);
      json(200, snapshot);
      return;
    }
    json(404, { error: 'not found' });
  } catch (error) {
    json(500, { error: error instanceof Error ? error.message : String(error) });
  }
});

await preloadFixtures();
server.listen(port, '127.0.0.1', () => {
  console.log(`mock engine server listening on http://127.0.0.1:${port}`);
});

const shutdown = () => {
  server.close(() => process.exit(0));
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
