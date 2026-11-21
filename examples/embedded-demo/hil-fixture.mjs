import { spawn } from 'node:child_process';
import http from 'node:http';
import net from 'node:net';

const controlPort = Number(process.argv[2] ?? 5212);
const devicePort = Number(process.argv[3] ?? 5211);
const token = process.env.HIL_TOKEN ?? '';

let device = null;
let deviceVersion = '1.0.0';
let busy = false;

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function probeDevice(timeoutMs = 300) {
  return new Promise((resolve) => {
    const socket = net.connect({ host: '127.0.0.1', port: devicePort });
    socket.setTimeout(timeoutMs);
    const done = (ok) => {
      socket.destroy();
      resolve(ok);
    };
    socket.once('connect', () => done(true));
    socket.once('timeout', () => done(false));
    socket.once('error', () => done(false));
  });
}

async function waitForDevice(timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() <= deadline) {
    if (await probeDevice()) return true;
    await delay(100);
  }
  return false;
}

function stopDevice() {
  return new Promise((resolve) => {
    if (!device || device.exitCode !== null) {
      device = null;
      resolve();
      return;
    }
    const target = device;
    const timer = setTimeout(() => {
      target.kill('SIGKILL');
      resolve();
    }, 2000);
    target.once('exit', () => {
      clearTimeout(timer);
      device = null;
      resolve();
    });
    target.kill('SIGTERM');
  });
}

async function startDevice(version) {
  await stopDevice();
  deviceVersion = version;
  device = spawn(process.execPath, ['device-sim.mjs', String(devicePort)], {
    cwd: new URL('.', import.meta.url),
    env: { ...process.env, DEVICE_VERSION: version },
    stdio: 'ignore',
    windowsHide: true,
  });
  device.once('exit', () => {
    if (device && device.exitCode !== null) device = null;
  });
}

function sendJson(response, status, payload) {
  const body = JSON.stringify(payload);
  response.writeHead(status, { 'content-type': 'application/json' });
  response.end(body);
}

function readJson(request) {
  return new Promise((resolve, reject) => {
    let body = '';
    request.on('data', (chunk) => {
      body += chunk;
      if (body.length > 65536) reject(new Error('请求体过大'));
    });
    request.on('end', () => {
      try {
        resolve(body === '' ? {} : JSON.parse(body));
      } catch {
        reject(new Error('请求体不是合法 JSON'));
      }
    });
    request.on('error', reject);
  });
}

async function handlePower(body, response) {
  const offMs = Number(body.off_ms ?? 300);
  const waitReadyMs = Number(body.wait_ready_ms ?? 5000);
  if (!Number.isFinite(offMs) || offMs < 0 || offMs > 60000) {
    sendJson(response, 400, { ok: false, error: 'off_ms 不合法' });
    return;
  }
  await stopDevice();
  await delay(offMs);
  await startDevice(deviceVersion);
  const ready = await waitForDevice(waitReadyMs);
  sendJson(response, ready ? 200 : 504, {
    ok: ready,
    off_ms: offMs,
    ready,
    version: deviceVersion,
  });
}

async function handleFirmware(body, response) {
  const action = String(body.action ?? '');
  const version = String(body.version ?? '');
  if ((action !== 'flash' && action !== 'rollback') || version === '') {
    sendJson(response, 400, { ok: false, error: '需要 action=flash|rollback 与 version' });
    return;
  }
  const previousVersion = deviceVersion;
  await stopDevice();
  await startDevice(version);
  const ready = await waitForDevice(5000);
  sendJson(response, ready ? 200 : 504, {
    ok: ready,
    action,
    version,
    previous_version: previousVersion,
    ready,
  });
}

const server = http.createServer(async (request, response) => {
  if (token !== '' && request.headers.authorization !== `Bearer ${token}`) {
    sendJson(response, 401, { ok: false, error: 'unauthorized' });
    return;
  }
  if (request.method === 'GET' && request.url === '/state') {
    sendJson(response, 200, {
      ok: true,
      busy,
      version: deviceVersion,
      device_pid: device?.pid ?? null,
    });
    return;
  }
  if (request.method !== 'POST' || (request.url !== '/power' && request.url !== '/firmware')) {
    sendJson(response, 404, { ok: false, error: 'not-found' });
    return;
  }
  if (busy) {
    sendJson(response, 409, { ok: false, error: '夹具正在执行上一个操作' });
    return;
  }
  busy = true;
  try {
    const body = await readJson(request);
    if (request.url === '/power') await handlePower(body, response);
    else await handleFirmware(body, response);
  } catch (error) {
    sendJson(response, 500, { ok: false, error: error.message });
  } finally {
    busy = false;
  }
});

await startDevice(deviceVersion);
if (!(await waitForDevice(5000))) {
  console.error('设备模拟器启动失败');
  process.exit(1);
}

server.listen(controlPort, '127.0.0.1', () => {
  console.log(`hil fixture listening on http://127.0.0.1:${controlPort}, device ${devicePort} v${deviceVersion}`);
});

async function shutdown() {
  await stopDevice();
  server.close(() => process.exit(0));
}

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
