import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import type { AddressInfo } from 'node:net';

import { mqttPublish } from '../src/adapters/mqtt-client.js';

interface FakeBroker {
  port: number;
  connectPacket(): Buffer;
  close(): Promise<void>;
}

function startBroker(): Promise<FakeBroker> {
  let packet = Buffer.alloc(0);
  const server = net.createServer((socket) => {
    socket.on('data', (chunk) => {
      if (packet.length === 0) packet = Buffer.from(chunk);
      socket.write(Buffer.from([0x20, 0x02, 0x00, 0x00])); // CONNACK 成功
    });
    socket.on('error', () => {
      // 客户端主动断开属于预期
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const address = server.address() as AddressInfo;
      resolve({
        port: address.port,
        connectPacket: () => packet,
        close: () => new Promise<void>((done) => server.close(() => done())),
      });
    });
  });
}

function publish(port: number, extra: Partial<Parameters<typeof mqttPublish>[0]> = {}) {
  return mqttPublish({
    host: '127.0.0.1',
    port,
    tls: false,
    clientId: 'probe',
    topic: 't',
    message: 'm',
    qos: 0,
    timeoutMs: 1000,
    ...extra,
  });
}

// C-M-01：只配置 password 不配置 username 时 CONNECT flags 非法，必须在发送前拒绝。
test('C-M-01 MQTT 仅 password 时拒绝而不是发出非法 CONNECT', async () => {
  const outcome = await publish(1, { password: 'secret' });
  assert.equal(outcome.ok, false);
  assert.match(outcome.error ?? '', /password 必须与 username 同时配置/);
});

// C-M-01：username+password 时 flags 必须是 0xC2（username=1、password=1、clean session=1）。
test('C-M-01 MQTT username+password 的 CONNECT flags 为 0xC2', async () => {
  const broker = await startBroker();
  try {
    const outcome = await publish(broker.port, { username: 'u', password: 'p' });
    assert.equal(outcome.ok, true, outcome.error ?? '');
    const packet = broker.connectPacket();
    assert.equal(packet[0], 0x10);
    assert.equal(packet[9], 0xc2);
  } finally {
    await broker.close();
  }
});

// C-M-02：clientId/username/password 超过 65535 字节必须返回失败，不能让 writeUInt16BE 抛错崩溃。
test('C-M-02 MQTT 超长 clientId/username/password 返回失败而不是崩溃', async () => {
  const cases: Array<[string, Partial<Parameters<typeof mqttPublish>[0]>, RegExp]> = [
    ['clientId', { clientId: 'x'.repeat(65536) }, /clientId 超过 65535 字节/],
    ['username', { username: 'u'.repeat(65536), password: 'p' }, /username 超过 65535 字节/],
    ['password', { username: 'u', password: 'p'.repeat(65536) }, /password 超过 65535 字节/],
  ];
  for (const [label, extra, expected] of cases) {
    const outcome = await publish(1, extra);
    assert.equal(outcome.ok, false, `${label} 应失败`);
    assert.match(outcome.error ?? '', expected);
  }
});

// C-M-02：65535 字节是合法边界，应能完成 CONNECT/PUBLISH。
test('C-M-02 MQTT 65535 字节 clientId 在边界内可以发布', async () => {
  const broker = await startBroker();
  try {
    const outcome = await publish(broker.port, { clientId: 'x'.repeat(65535) });
    assert.equal(outcome.ok, true, outcome.error ?? '');
  } finally {
    await broker.close();
  }
});
