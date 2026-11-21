import net from 'node:net';
import { appendFileSync, writeFileSync } from 'node:fs';

const port = Number(process.argv[2] ?? 5211);
const version = process.env.DEVICE_VERSION ?? '1.0.0';
const logPath = 'device.log';
writeFileSync(logPath, `boot ok\nversion ${version}\nready for commands\n`, 'utf8');

function log(message) {
  appendFileSync(logPath, `${new Date().toISOString()} ${message}\n`, 'utf8');
}

const server = net.createServer((socket) => {
  socket.setNoDelay(true);
  let buffer = '';
  socket.on('data', (chunk) => {
    buffer += chunk.toString('utf8');
    let index = buffer.indexOf('\n');
    while (index >= 0) {
      const line = buffer.slice(0, index).trim();
      buffer = buffer.slice(index + 1);
      index = buffer.indexOf('\n');
      if (line === '') continue;
      handle(socket, line);
    }
  });
});

function respond(socket, payload) {
  log(`tx ${JSON.stringify(payload)}`);
  socket.write(`${JSON.stringify(payload)}\n`);
}

function handle(socket, line) {
  log(`rx ${line}`);
  let frame;
  try {
    frame = JSON.parse(line);
  } catch {
    respond(socket, { ok: false, error: 'invalid-json' });
    return;
  }
  if (frame.cmd === 'ping') {
    setTimeout(() => respond(socket, { ok: true, pong: true }), 10);
    return;
  }
  if (frame.cmd === 'read') {
    respond(socket, { ok: true, temp: 23.5 });
    return;
  }
  if (frame.cmd === 'version') {
    respond(socket, { ok: true, version });
    return;
  }
  if (frame.cmd === 'echo') {
    respond(socket, { ok: true, echo: frame });
    return;
  }
  if (frame.cmd === 'slow') {
    setTimeout(() => respond(socket, { ok: true, slow: true }), 300);
    return;
  }
  respond(socket, { ok: false, error: 'unknown-command' });
}

server.listen(port, '127.0.0.1', () => {
  console.log(`embedded-demo device sim listening on tcp://127.0.0.1:${port}`);
});

process.on('SIGTERM', () => server.close(() => process.exit(0)));
