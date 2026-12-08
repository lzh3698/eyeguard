import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';

import { websocketExchange } from '../src/adapters/ws-client.js';

interface WsSocketLike {
  on(event: 'message', handler: (data: Buffer | string) => void): void;
  send(data: string): void;
  ping(): void;
  terminate(): void;
  close(): void;
}

interface WsServerLike {
  on(event: 'connection', handler: (socket: WsSocketLike) => void): void;
  on(event: 'listening' | 'error', handler: (value?: unknown) => void): void;
  close(callback: () => void): void;
  address(): AddressInfo | string | null;
  clients: Set<WsSocketLike>;
}

const require = createRequire(import.meta.url);
// 使用 Playwright 自带的 ws 实现作为对端，避免客户端与服务端同源实现自洽误判。
const { wsServer: WsServer } = require('playwright-core/lib/utilsBundle') as {
  wsServer: new (options: { port: number; host: string }) => WsServerLike;
};

function startServer(onConnection: (socket: WsSocketLike) => void): Promise<{ port: number; wss: WsServerLike }> {
  return new Promise((resolve, reject) => {
    const wss = new WsServer({ port: 0, host: '127.0.0.1' });
    wss.on('listening', () => {
      const address = wss.address();
      if (address === null || typeof address === 'string') {
        reject(new Error('WebSocket 测试服务没有端口'));
        return;
      }
      resolve({ port: address.port, wss });
    });
    wss.on('error', reject);
    wss.on('connection', onConnection);
  });
}

async function stopServer(wss: WsServerLike): Promise<void> {
  for (const client of wss.clients) client.terminate();
  await new Promise<void>((resolve) => wss.close(() => resolve()));
}

async function closedPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (address === null || typeof address === 'string') {
        reject(new Error('无法分配临时端口'));
        return;
      }
      const port = address.port;
      server.close(() => resolve(port));
    });
  });
}

test('WebSocket 客户端与真实 ws 服务端完成握手与文本往返', async () => {
  const received: string[] = [];
  const { port, wss } = await startServer((socket) => {
    socket.on('message', (data) => {
      const text = Buffer.isBuffer(data) ? data.toString('utf8') : String(data);
      received.push(text);
      socket.send(text);
    });
  });
  try {
    const result = await websocketExchange({
      url: `ws://127.0.0.1:${port}/echo`,
      timeoutMs: 2000,
      message: 'hello',
      expectReply: true,
    });
    assert.equal(result.ok, true);
    if (result.ok) {
      assert.equal(result.status, 101);
      assert.equal(result.replyBytes, 5);
    }
    assert.deepEqual(received, ['hello']);
  } finally {
    await stopServer(wss);
  }
});

test('WebSocket 客户端支持 126 长度编码的较大消息', async () => {
  const payload = 'x'.repeat(300);
  const { port, wss } = await startServer((socket) => {
    socket.on('message', (data) => socket.send(Buffer.isBuffer(data) ? data.toString('utf8') : String(data)));
  });
  try {
    const result = await websocketExchange({
      url: `ws://127.0.0.1:${port}/echo`,
      timeoutMs: 2000,
      message: payload,
      expectReply: true,
    });
    assert.equal(result.ok, true);
    if (result.ok) assert.equal(result.replyBytes, Buffer.byteLength(payload));
  } finally {
    await stopServer(wss);
  }
});

test('WebSocket 客户端只测握手时不发送消息', async () => {
  const received: string[] = [];
  const { port, wss } = await startServer((socket) => {
    socket.on('message', (data) => received.push(String(data)));
  });
  try {
    const result = await websocketExchange({
      url: `ws://127.0.0.1:${port}/handshake`,
      timeoutMs: 2000,
      expectReply: false,
    });
    assert.equal(result.ok, true);
    assert.deepEqual(received, []);
  } finally {
    await stopServer(wss);
  }
});

test('WebSocket 客户端在服务端提前关闭时失败而不是静默通过', async () => {
  const { port, wss } = await startServer((socket) => socket.close());
  try {
    const result = await websocketExchange({
      url: `ws://127.0.0.1:${port}/close`,
      timeoutMs: 2000,
      message: 'ping',
      expectReply: true,
    });
    assert.equal(result.ok, false);
    if (!result.ok) assert.match(result.error, /关闭/);
  } finally {
    await stopServer(wss);
  }
});

test('WebSocket 客户端对非 ws 协议与无法连接的地址给出明确错误', async () => {
  const invalid = await websocketExchange({
    url: 'http://127.0.0.1:1/ws',
    timeoutMs: 200,
    expectReply: false,
  });
  assert.equal(invalid.ok, false);
  if (!invalid.ok) assert.match(invalid.error, /只接受 ws\/wss/);

  const port = await closedPort();
  const refused = await websocketExchange({
    url: `ws://127.0.0.1:${port}/ws`,
    timeoutMs: 1000,
    expectReply: false,
  });
  assert.equal(refused.ok, false);
  if (!refused.ok) assert.match(refused.error, /WebSocket 请求失败|WebSocket 握手/);
});

test('WebSocket 客户端校验 Sec-WebSocket-Accept 与 HTTP 状态', async () => {
  const badAccept = net.createServer((socket) => {
    socket.once('data', () => {
      socket.end(
        'HTTP/1.1 101 Switching Protocols\r\n'
        + 'Upgrade: websocket\r\n'
        + 'Connection: Upgrade\r\n'
        + 'Sec-WebSocket-Accept: bogus\r\n\r\n',
      );
    });
  });
  await new Promise<void>((resolve) => badAccept.listen(0, '127.0.0.1', () => resolve()));
  const acceptPort = (badAccept.address() as AddressInfo).port;
  try {
    const result = await websocketExchange({
      url: `ws://127.0.0.1:${acceptPort}/ws`,
      timeoutMs: 1000,
      expectReply: false,
    });
    assert.equal(result.ok, false);
    if (!result.ok) assert.match(result.error, /Sec-WebSocket-Accept/);
  } finally {
    await new Promise<void>((resolve) => badAccept.close(() => resolve()));
  }

  const forbidden = net.createServer((socket) => {
    socket.once('data', () => {
      socket.end('HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n');
    });
  });
  await new Promise<void>((resolve) => forbidden.listen(0, '127.0.0.1', () => resolve()));
  const forbiddenPort = (forbidden.address() as AddressInfo).port;
  try {
    const result = await websocketExchange({
      url: `ws://127.0.0.1:${forbiddenPort}/ws`,
      timeoutMs: 1000,
      expectReply: false,
    });
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.status, 403);
      assert.match(result.error, /HTTP 403/);
    }
  } finally {
    await new Promise<void>((resolve) => forbidden.close(() => resolve()));
  }
});