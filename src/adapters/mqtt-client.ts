import net from 'node:net';
import tls from 'node:tls';

export interface MqttPublishOptions {
  host: string;
  port: number;
  tls: boolean;
  clientId: string;
  topic: string;
  message: string;
  qos: 0 | 1;
  timeoutMs: number;
  username?: string;
  password?: string;
}

export interface MqttPublishOutcome {
  ok: boolean;
  status: number | null;
  bytes: number;
  error?: string;
}

const CONNACK_ERRORS: Record<number, string> = {
  1: '协议版本不被服务端接受',
  2: '客户端标识被服务端拒绝',
  3: '服务端不可用',
  4: '用户名或密码错误',
  5: '未授权',
};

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

function encodeString(value: string): Buffer {
  const body = Buffer.from(value, 'utf8');
  const length = Buffer.alloc(2);
  length.writeUInt16BE(body.length, 0);
  return Buffer.concat([length, body]);
}

function encodePacket(header: number, body: Buffer): Buffer {
  return Buffer.concat([Buffer.from([header]), encodeRemainingLength(body.length), body]);
}

function encodeConnect(options: MqttPublishOptions): Buffer {
  const flags = 0x02
    | (options.username === undefined ? 0 : 0x80)
    | (options.password === undefined ? 0 : 0x40);
  const variable = Buffer.concat([
    encodeString('MQTT'),
    Buffer.from([0x04, flags]),
    Buffer.from([0x00, 0x3c]),
  ]);
  const payload = Buffer.concat([
    encodeString(options.clientId),
    ...(options.username === undefined ? [] : [encodeString(options.username)]),
    ...(options.password === undefined ? [] : [encodeString(options.password)]),
  ]);
  return encodePacket(0x10, Buffer.concat([variable, payload]));
}

function encodePublish(options: MqttPublishOptions, packetId?: number): Buffer {
  const qos = options.qos;
  const variable = Buffer.concat([
    encodeString(options.topic),
    ...(qos > 0 && packetId !== undefined
      ? [Buffer.from([packetId >> 8, packetId & 0xff])]
      : []),
  ]);
  const body = Buffer.concat([variable, Buffer.from(options.message, 'utf8')]);
  return encodePacket(0x30 | (qos << 1), body);
}

interface Packet {
  type: number;
  flags: number;
  body: Buffer;
}

function readPacket(buffer: Buffer): { packet?: Packet; consumed: number } {
  if (buffer.length < 2) return { consumed: 0 };
  let multiplier = 1;
  let length = 0;
  let offset = 1;
  let digit = 0;
  do {
    if (offset >= buffer.length) return { consumed: 0 };
    digit = buffer[offset]!;
    length += (digit & 0x7f) * multiplier;
    multiplier *= 128;
    offset += 1;
    if (multiplier > 128 * 128 * 128) return { consumed: 0 };
  } while ((digit & 0x80) !== 0);
  if (buffer.length < offset + length) return { consumed: 0 };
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

export async function mqttPublish(options: MqttPublishOptions): Promise<MqttPublishOutcome> {
  if (options.topic.length === 0) {
    return { ok: false, status: null, bytes: 0, error: 'MQTT topic 不能为空' };
  }
  if (Buffer.byteLength(options.topic, 'utf8') > 65535) {
    return { ok: false, status: null, bytes: 0, error: 'MQTT topic 超过 65535 字节' };
  }
  if (options.password !== undefined && options.username === undefined) {
    return {
      ok: false,
      status: null,
      bytes: 0,
      error: 'MQTT password 必须与 username 同时配置（MQTT 3.1.1 不允许只设置密码标志）',
    };
  }
  const lengthFields: Array<[string, string | undefined]> = [
    ['clientId', options.clientId],
    ['username', options.username],
    ['password', options.password],
  ];
  for (const [label, value] of lengthFields) {
    if (value !== undefined && Buffer.byteLength(value, 'utf8') > 65535) {
      return { ok: false, status: null, bytes: 0, error: `MQTT ${label} 超过 65535 字节` };
    }
  }
  const payloadBytes = Buffer.byteLength(options.message, 'utf8');

  return new Promise<MqttPublishOutcome>((resolve) => {
    let settled = false;
    let buffer = Buffer.alloc(0);
    let connackReceived = false;
    let lastPacketId: number | undefined;
    let timer: NodeJS.Timeout | undefined;

    const socket = options.tls
      ? tls.connect({ host: options.host, port: options.port, servername: options.host })
      : net.connect({ host: options.host, port: options.port });

    const finish = (outcome: MqttPublishOutcome): void => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      try {
        if (outcome.ok) {
          socket.end(Buffer.from([0xe0, 0x00]));
        } else {
          socket.destroy();
        }
      } catch {
        // 连接可能已被服务端关闭，收尾失败不影响本次采样结论
        socket.destroy();
      }
      resolve(outcome);
    };

    const fail = (error: string, status: number | null = null): void => {
      finish({ ok: false, status, bytes: payloadBytes, error });
    };

    const arm = (ms: number, label: string): void => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => fail(`${label}（${ms}ms）`), ms);
    };

    const sendPublish = (): void => {
      const id = options.qos > 0 ? 1 : undefined;
      lastPacketId = id;
      const packet = encodePublish(options, id);
      if (options.qos === 0) {
        socket.write(packet, () => finish({ ok: true, status: 0, bytes: payloadBytes }));
        return;
      }
      arm(options.timeoutMs, '等待 MQTT PUBACK 超时');
      socket.write(packet);
    };

    const onPacket = (packet: Packet): void => {
      if (packet.type === 2) {
        if (connackReceived) return;
        if (packet.body.length < 2) {
          fail('MQTT CONNACK 结构不完整');
          return;
        }
        const code = packet.body[1]!;
        if (code !== 0) {
          fail(`MQTT 连接被拒绝：${CONNACK_ERRORS[code] ?? `返回码 ${code}`}`, code);
          return;
        }
        connackReceived = true;
        sendPublish();
        return;
      }
      if (packet.type === 4) {
        if (options.qos === 0) return;
        if (packet.body.length < 2) {
          fail('MQTT PUBACK 结构不完整');
          return;
        }
        const ackId = packet.body.readUInt16BE(0);
        if (lastPacketId !== undefined && ackId !== lastPacketId) {
          fail(`MQTT PUBACK 包标识不匹配（期望 ${lastPacketId}，收到 ${ackId}）`);
          return;
        }
        finish({ ok: true, status: 0, bytes: payloadBytes });
      }
    };

    socket.on('connect', () => {
      arm(options.timeoutMs, '等待 MQTT CONNACK 超时');
      socket.write(encodeConnect(options));
    });

    socket.on('data', (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);
      for (;;) {
        const { packet, consumed } = readPacket(buffer);
        if (!packet || consumed === 0) break;
        buffer = buffer.subarray(consumed);
        onPacket(packet);
        if (settled) return;
      }
    });

    socket.on('error', (error: Error) => {
      fail(`MQTT 连接错误：${error.message}`, null);
    });

    socket.on('close', () => {
      if (settled) return;
      if (!connackReceived) fail('MQTT 服务端在 CONNACK 前关闭连接');
      else if (options.qos > 0) fail('MQTT 服务端在 PUBACK 前关闭连接');
      else finish({ ok: true, status: 0, bytes: payloadBytes });
    });

    socket.setTimeout(options.timeoutMs, () => {
      fail(`MQTT 连接超时（${options.timeoutMs}ms）`);
    });
  });
}
