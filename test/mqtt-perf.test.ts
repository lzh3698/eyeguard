import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import type { AddressInfo } from 'node:net';

import { mqttPublish } from '../src/adapters/mqtt-client.js';

interface MqttPacket {
  type: number;
  flags: number;
  body: Buffer;
}

interface PublishRecord {
  topic: string;
  payload: string;
  qos: number;
  packetId?: number;
}

interface BrokerOptions {
  connackCode?: number;
  closeBeforeConnack?: boolean;
  ackQos1?: boolean;
  pubackIdOffset?: number;
}

interface BrokerHandle {
  port: number;
  publishes: PublishRecord[];
  connects: number;
  disconnects: number;
  close(): Promise<void>;
}

function encodeRemainingLength(length: number): Buffer {
  const bytes: number[] = [];
  let remaining = length;
  do {
    let digit = remaining % 128;
    remaining = Math.floor(remaining / 128);
    if (remaining > 0) digit |= 0x80;
    bytes.push(digit);
  } while (remaining > 0);
  return Buffer.from(bytes);
}

function packet(header: number, body: Buffer): Buffer {
  return Buffer.concat([Buffer.from([header]), encodeRemainingLength(body.length), body]);
}

function extract(buffer: Buffer): { packet: MqttPacket; consumed: number } | null {
  if (buffer.length < 2) return null;
  let multiplier = 1;
  let length = 0;
  let offset = 1;
  for (;;) {
    if (offset >= buffer.length) return null;
    const digit = buffer[offset]!;
    length += (digit & 0x7f) * multiplier;
    multiplier *= 128;
    offset += 1;
    if ((digit & 0x80) === 0) break;
    if (multiplier > 128 * 128 * 128) return null;
  }
  if (buffer.length < offset + length) return null;
  const header = buffer[0]!;
  return {
    packet: {
      type: (header >> 4) & 0x0f,
      flags: header & 0x0f,
      body: buffer.subarray(offset, offset + length),
    },
    consumed: offset + length,
  };
}

function startBroker(options: BrokerOptions = {}): Promise<BrokerHandle> {
  const publishes: PublishRecord[] = [];
  let connects = 0;
  let disconnects = 0;
  const server = net.createServer((socket) => {
    let buffer = Buffer.alloc(0);
    socket.on('error', () => {
      // 测试服务端主动断开属于预期场景
    });
    socket.on('data', (chunk: Buffer | string) => {
      buffer = Buffer.concat([buffer, Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)]);
      for (;;) {
        const extracted = extract(buffer);
        if (!extracted) break;
        buffer = buffer.subarray(extracted.consumed);
        const { packet: item } = extracted;
        if (item.type === 1) {
          connects += 1;
          if (options.closeBeforeConnack) {
            socket.destroy();
            return;
          }
          const code = options.connackCode ?? 0;
          socket.write(packet(0x20, Buffer.from([0x00, code])));
          continue;
        }
        if (item.type === 3) {
          const topicLength = item.body.readUInt16BE(0);
          const topic = item.body.subarray(2, 2 + topicLength).toString('utf8');
          let offset = 2 + topicLength;
          const qos = (item.flags >> 1) & 0x03;
          let packetId: number | undefined;
          if (qos > 0) {
            packetId = item.body.readUInt16BE(offset);
            offset += 2;
          }
          const payload = item.body.subarray(offset).toString('utf8');
          publishes.push({ topic, payload, qos, ...(packetId === undefined ? {} : { packetId }) });
          if (qos === 1 && options.ackQos1 !== false && packetId !== undefined) {
            const ack = Buffer.alloc(2);
            ack.writeUInt16BE(packetId + (options.pubackIdOffset ?? 0), 0);
            socket.write(packet(0x40, ack));
          }
          continue;
        }
        if (item.type === 14) {
          disconnects += 1;
          socket.end();
        }
      }
    });
  });
  return new Promise((resolve, reject) => {
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address() as AddressInfo;
      resolve({
        port: address.port,
        publishes,
        get connects() {
          return connects;
        },
        get disconnects() {
          return disconnects;
        },
        close: () => new Promise<void>((done) => server.close(() => done())),
      });
    });
  });
}

async function closedPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address() as AddressInfo;
      const port = address.port;
      server.close(() => resolve(port));
    });
  });
}

function options(port: number, overrides: Partial<Parameters<typeof mqttPublish>[0]> = {}) {
  return {
    host: '127.0.0.1',
    port,
    tls: false,
    clientId: 'eyeguard-test',
    topic: 'eyeguard/load',
    message: 'ping',
    qos: 0 as 0 | 1,
    timeoutMs: 1000,
    ...overrides,
  };
}

test('MQTT QoS 0 发布：完成 CONNECT、PUBLISH 与 DISCONNECT', async () => {
  const broker = await startBroker();
  try {
    const result = await mqttPublish(options(broker.port));
    assert.equal(result.ok, true);
    assert.equal(result.status, 0);
    assert.equal(result.bytes, 4);
    assert.equal(broker.connects, 1);
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.deepEqual(broker.publishes.map((item) => [item.topic, item.payload, item.qos]), [
      ['eyeguard/load', 'ping', 0],
    ]);
    assert.equal(broker.disconnects, 1);
  } finally {
    await broker.close();
  }
});

test('MQTT QoS 1 发布等待 PUBACK 后才判定成功', async () => {
  const broker = await startBroker();
  try {
    const result = await mqttPublish(options(broker.port, { qos: 1 }));
    assert.equal(result.ok, true);
    assert.equal(broker.publishes.length, 1);
    assert.equal(broker.publishes[0]!.qos, 1);
    assert.equal(typeof broker.publishes[0]!.packetId, 'number');
  } finally {
    await broker.close();
  }
});

test('MQTT CONNACK 非 0 返回码进入样本错误而不是静默通过', async () => {
  const broker = await startBroker({ connackCode: 5 });
  try {
    const result = await mqttPublish(options(broker.port));
    assert.equal(result.ok, false);
    assert.equal(result.status, 5);
    assert.match(result.error ?? '', /未授权/);
  } finally {
    await broker.close();
  }
});

test('MQTT 服务端在 CONNACK 前关闭连接时失败并说明原因', async () => {
  const broker = await startBroker({ closeBeforeConnack: true });
  try {
    const result = await mqttPublish(options(broker.port));
    assert.equal(result.ok, false);
    assert.match(result.error ?? '', /CONNACK 前关闭/);
  } finally {
    await broker.close();
  }
});

test('MQTT QoS 1 未收到 PUBACK 时按超时失败', async () => {
  const broker = await startBroker({ ackQos1: false });
  try {
    const result = await mqttPublish(options(broker.port, { qos: 1, timeoutMs: 300 }));
    assert.equal(result.ok, false);
    assert.match(result.error ?? '', /PUBACK 超时/);
  } finally {
    await broker.close();
  }
});

test('MQTT PUBACK 包标识不匹配时失败', async () => {
  const broker = await startBroker({ pubackIdOffset: 7 });
  try {
    const result = await mqttPublish(options(broker.port, { qos: 1 }));
    assert.equal(result.ok, false);
    assert.match(result.error ?? '', /包标识不匹配/);
  } finally {
    await broker.close();
  }
});

test('MQTT 连接被拒绝时给出明确错误', async () => {
  const port = await closedPort();
  const result = await mqttPublish(options(port, { timeoutMs: 500 }));
  assert.equal(result.ok, false);
  assert.match(result.error ?? '', /MQTT 连接错误|超时/);
});
