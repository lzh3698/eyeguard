import crypto from 'node:crypto';
import http from 'node:http';
import https from 'node:https';
import type { Duplex } from 'node:stream';

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const DEFAULT_MAX_REPLY_BYTES = 512 * 1024;

export interface WsExchangeOptions {
  /** ws:// 或 wss:// 地址 */
  url: string;
  /** 握手附加请求头（复用 perf.headers） */
  headers?: Record<string, string>;
  /** 握手超时（毫秒） */
  timeoutMs: number;
  /** 等待回复的超时（毫秒），默认与握手超时相同 */
  replyTimeoutMs?: number;
  /** 连接建立后发送的文本消息；不设置则只测握手 */
  message?: string;
  /** 是否等待服务端的第一条数据帧；message 存在时通常应为 true */
  expectReply: boolean;
  /** 单条回复帧的最大字节数，默认 512 KiB */
  maxReplyBytes?: number;
}

export type WsExchangeResult =
  | { ok: true; status: 101; replyBytes: number }
  | { ok: false; status: number | null; error: string };

function encodeFrame(opcode: number, payload: Buffer): Buffer {
  const length = payload.length;
  let header: Buffer;
  if (length < 126) {
    header = Buffer.from([0x80 | opcode, 0x80 | length]);
  } else if (length <= 0xffff) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode;
    header[1] = 0x80 | 126;
    header.writeUInt16BE(length, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | opcode;
    header[1] = 0x80 | 127;
    header.writeBigUInt64BE(BigInt(length), 2);
  }
  const mask = crypto.randomBytes(4);
  const masked = Buffer.alloc(length);
  for (let index = 0; index < length; index += 1) {
    masked[index] = payload[index]! ^ mask[index % 4]!;
  }
  return Buffer.concat([header, mask, masked]);
}

/**
 * 最小 RFC 6455 客户端：握手、发送一条文本帧、等待第一条数据帧，然后关闭。
 * 不实现压缩、子协议协商与客户端认证；只用于压测采样，每条采样独立建连。
 */
export function websocketExchange(options: WsExchangeOptions): Promise<WsExchangeResult> {
  const maxReply = Math.max(0, options.maxReplyBytes ?? DEFAULT_MAX_REPLY_BYTES);
  let target: URL;
  try {
    target = new URL(options.url);
  } catch {
    return Promise.resolve({ ok: false, status: null, error: `无效的 WebSocket URL：${options.url}` });
  }
  if (target.protocol !== 'ws:' && target.protocol !== 'wss:') {
    return Promise.resolve({
      ok: false,
      status: null,
      error: `不支持的 WebSocket 协议：${target.protocol}（只接受 ws/wss）`,
    });
  }
  const secure = target.protocol === 'wss:';
  const requestUrl = new URL(target.toString());
  requestUrl.protocol = secure ? 'https:' : 'http:';
  const key = crypto.randomBytes(16).toString('base64');
  const expectedAccept = crypto.createHash('sha1').update(`${key}${WS_GUID}`).digest('base64');
  const requestFn = secure ? https.request : http.request;

  return new Promise((resolve) => {
    let settled = false;
    let socket: Duplex | undefined;
    let request: http.ClientRequest | undefined;
    let timer: NodeJS.Timeout | undefined;
    let pending = Buffer.alloc(0);
    let fragments: Buffer[] = [];
    let fragmentBytes = 0;

    const clearTimer = (): void => {
      if (timer) {
        clearTimeout(timer);
        timer = undefined;
      }
    };
    const armTimer = (ms: number, message: string): void => {
      clearTimer();
      timer = setTimeout(() => fail(message), Math.max(1, ms));
    };
    const settle = (result: WsExchangeResult): void => {
      if (settled) return;
      settled = true;
      clearTimer();
      if (socket) {
        try {
          // 先发送 close 帧再 end：直接 destroy 会把排队中的 close 帧丢掉，
          // 服务端只能看到连接被重置。
          if (result.ok) socket.end(encodeFrame(0x8, Buffer.from([0x03, 0xe8])));
          else socket.destroy();
        } catch {
          try { socket.destroy(); } catch { /* 忽略关闭错误 */ }
        }
        if (result.ok) {
          const force = setTimeout(() => {
            try { socket?.destroy(); } catch { /* 忽略关闭错误 */ }
          }, 200);
          force.unref?.();
        }
      } else {
        try {
          request?.destroy();
        } catch {
          // 忽略取消失败
        }
      }
      resolve(result);
    };
    const fail = (message: string, status: number | null = null): void => {
      if (settled) return;
      settle({ ok: false, status, error: message });
    };

    const consumeFrames = (): void => {
      while (!settled) {
        if (pending.length < 2) return;
        const first = pending[0]!;
        const second = pending[1]!;
        const fin = (first & 0x80) !== 0;
        const opcode = first & 0x0f;
        const masked = (second & 0x80) !== 0;
        let length = second & 0x7f;
        let offset = 2;
        if (length === 126) {
          if (pending.length < 4) return;
          length = pending.readUInt16BE(2);
          offset = 4;
        } else if (length === 127) {
          if (pending.length < 10) return;
          const big = pending.readBigUInt64BE(2);
          if (big > BigInt(maxReply)) {
            fail(`WebSocket 回复超过 ${maxReply} 字节上限`);
            return;
          }
          length = Number(big);
          offset = 10;
        }
        const maskStart = offset;
        if (masked) offset += 4;
        if (pending.length < offset + length) {
          if (pending.length > maxReply + 14) fail(`WebSocket 回复超过 ${maxReply} 字节上限`);
          return;
        }
        let payload = pending.subarray(offset, offset + length);
        if (masked) {
          const mask = pending.subarray(maskStart, maskStart + 4);
          const copy = Buffer.alloc(length);
          for (let index = 0; index < length; index += 1) {
            copy[index] = payload[index]! ^ mask[index % 4]!;
          }
          payload = copy;
        }
        pending = pending.subarray(offset + length);

        if (opcode === 0x8) {
          fail('WebSocket 服务端在回复前关闭连接（close 帧）');
          return;
        }
        if (opcode === 0x9) {
          try {
            socket?.write(encodeFrame(0xa, payload));
          } catch {
            // 回 pong 失败不影响主流程
          }
          continue;
        }
        if (opcode === 0xa) continue;
        if (opcode === 0x0) {
          fragmentBytes += payload.length;
          if (fragmentBytes > maxReply) {
            fail(`WebSocket 回复超过 ${maxReply} 字节上限`);
            return;
          }
          fragments.push(Buffer.from(payload));
          if (!fin) continue;
          const whole = Buffer.concat(fragments);
          fragments = [];
          settle({ ok: true, status: 101, replyBytes: whole.length });
          return;
        }
        if (opcode === 0x1 || opcode === 0x2) {
          if (length > maxReply) {
            fail(`WebSocket 回复超过 ${maxReply} 字节上限`);
            return;
          }
          if (!fin) {
            fragments = [Buffer.from(payload)];
            fragmentBytes = length;
            continue;
          }
          settle({ ok: true, status: 101, replyBytes: length });
          return;
        }
        // 未知控制帧：忽略并继续解析
      }
    };

    armTimer(options.timeoutMs, 'WebSocket 握手超时');
    request = requestFn(requestUrl, {
      method: 'GET',
      headers: {
        ...options.headers,
        Connection: 'Upgrade',
        Upgrade: 'websocket',
        'Sec-WebSocket-Key': key,
        'Sec-WebSocket-Version': '13',
      },
    });
    request.on('upgrade', (response, upgradeSocket, head) => {
      const status = response.statusCode ?? 0;
      if (status !== 101) {
        fail(`WebSocket 握手失败：HTTP ${status}`, status);
        upgradeSocket.destroy();
        return;
      }
      const accept = String(response.headers['sec-websocket-accept'] ?? '');
      if (accept !== expectedAccept) {
        fail('WebSocket 握手失败：Sec-WebSocket-Accept 校验不通过', status);
        upgradeSocket.destroy();
        return;
      }
      socket = upgradeSocket;
      (socket as Duplex & { setNoDelay?: (noDelay: boolean) => void }).setNoDelay?.(true);
      armTimer(options.replyTimeoutMs ?? options.timeoutMs, '等待 WebSocket 回复超时');
      socket.on('data', (chunk: Buffer | string) => {
        pending = Buffer.concat([pending, Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)]);
        consumeFrames();
      });
      socket.on('error', (error: Error) => fail(`WebSocket 连接错误：${error.message}`));
      socket.on('close', () => {
        if (!settled) fail('WebSocket 连接在收到预期回复前关闭');
      });
      if (head.length > 0) {
        pending = Buffer.concat([pending, head]);
        consumeFrames();
      }
      if (settled) return;
      if (options.message !== undefined) {
        try {
          socket.write(encodeFrame(0x1, Buffer.from(options.message, 'utf8')));
        } catch (error) {
          fail(`WebSocket 发送失败：${(error as Error).message}`);
          return;
        }
      }
      if (!options.expectReply) settle({ ok: true, status: 101, replyBytes: 0 });
    });
    request.on('response', (response) => {
      const status = response.statusCode ?? 0;
      response.resume();
      fail(`WebSocket 握手失败：HTTP ${status}`, status);
    });
    request.on('error', (error: Error) => fail(`WebSocket 请求失败：${error.message}`));
    request.end();
  });
}