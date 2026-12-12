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

export interface RemainingLengthResult {
  /** -1 表示长度字段尚未收全（不是错误）。 */
  length: number;
  /** 已消费的长度字段字节数（1~4）。 */
  consumed: number;
  malformed?: string;
}

/**
 * 解析 MQTT 3.1.1 Remaining Length。规范允许 1~4 字节（最大 268435455），
 * 旧实现用 multiplier > 128^3 判断，会把合法的 4 字节长度当成“未收全”而永久挂起。
 */
export function parseMqttRemainingLength(buffer: Buffer, offset: number): RemainingLengthResult {
  let multiplier = 1;
  let length = 0;
  let consumed = 0;
  for (;;) {
    if (offset + consumed >= buffer.length) return { length: -1, consumed: 0 };
    const digit = buffer[offset + consumed]!;
    length += (digit & 0x7f) * multiplier;
    multiplier *= 128;
    consumed += 1;
    if ((digit & 0x80) === 0) break;
    if (consumed >= 4) {
      return { length: -1, consumed: 0, malformed: 'MQTT Remaining Length 超过 4 字节上限' };
    }
  }
  if (length > 268435455) {
    return { length: -1, consumed: 0, malformed: 'MQTT Remaining Length 超过 268435455 上限' };
  }
  return { length, consumed };
}

function readPacket(buffer: Buffer): { packet?: Packet; consumed: number; malformed?: string } {
  if (buffer.length < 2) return { consumed: 0 };
  const remaining = parseMqttRemainingLength(buffer, 1);
  if (remaining.malformed) return { consumed: 0, malformed: remaining.malformed };
  if (remaining.length < 0) return { consumed: 0 };
  const offset = 1 + remaining.consumed;
  if (buffer.length < offset + remaining.length) return { consumed: 0 };
  const header = buffer[0]!;
  return {
    packet: {
      type: (header >> 4) & 0x0f,
      flags: header & 0x0f,
      body: buffer.subarray(offset, offset + remaining.length),
    },
    consumed: offset + remaining.length,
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
        const parsed = readPacket(buffer);
        if (parsed.malformed) {
          fail(parsed.malformed);
          return;
        }
        if (!parsed.packet || parsed.consumed === 0) break;
        buffer = buffer.subarray(parsed.consumed);
        onPacket(parsed.packet);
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
