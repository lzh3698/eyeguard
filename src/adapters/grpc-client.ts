import http2 from 'node:http2';

const MAX_MESSAGE_BYTES = 16 * 1024 * 1024;

export interface GrpcCallOptions {
  host: string;
  port: number;
  tls: boolean;
  authority?: string;
  path: string;
  request: Buffer;
  timeoutMs: number;
  stream: boolean;
  headers?: Record<string, string>;
}

export interface GrpcCallOutcome {
  ok: boolean;
  status: number | null;
  bytes: number;
  messages: Buffer[];
  headers?: Record<string, string>;
  trailers?: Record<string, string>;
  error?: string;
}

function frame(payload: Buffer): Buffer {
  const header = Buffer.alloc(5);
  header[0] = 0;
  header.writeUInt32BE(payload.length, 1);
  return Buffer.concat([header, payload]);
}

function headerValue(value: string | string[] | undefined): string | undefined {
  if (Array.isArray(value)) return value[0];
  return value;
}

function normalizeHeaders(headers: http2.IncomingHttpHeaders): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) {
    const text = headerValue(value);
    if (text !== undefined) result[key.toLowerCase()] = text;
  }
  return result;
}

const GRPC_RESERVED_HEADERS = new Set(['content-type', 'te', 'grpc-timeout', 'user-agent']);

/**
 * 用户 headers 统一小写并剔除 gRPC 强制头。
 * 不剔除会带来两种故障：大小写不同的同名头使 http2 抛错；小写同名头会静默覆盖
 * content-type/te/grpc-timeout，导致请求实际不是合法 gRPC 却可能被宽松服务端放行。
 */
function requestHeaders(headers: Record<string, string> | undefined): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers ?? {})) {
    const name = key.toLowerCase();
    // 伪头（:method/:path/:authority 等）由客户端根据服务/方法推导，用户不能覆盖，
    // 否则可以把调用重定向到别的方法，产生“假通过”。
    if (name.startsWith(':') || GRPC_RESERVED_HEADERS.has(name)) continue;
    result[name] = value;
  }
  return result;
}

function decodeGrpcMessage(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

export async function grpcCall(options: GrpcCallOptions): Promise<GrpcCallOutcome> {
  const scheme = options.tls ? 'https' : 'http';
  // `authority` 是 HTTP/2 的 `:authority`（虚拟主机 / TLS SNI），不是 TCP 连接目标。
  // 旧实现把它当 URL 主机拼接，配置 `authority: api.internal` 时会连到默认端口而不是
  // 配置的 host:port，导致 perf 场景莫名连错服务。
  const authority = options.authority ?? `${options.host}:${options.port}`;
  const targetHost = options.host.includes(':') && !options.host.startsWith('[')
    ? `[${options.host}]`
    : options.host;
  const url = `${scheme}://${targetHost}:${options.port}`;
  const servername = options.authority
    ? options.authority.replace(/:\d+$/, '').replace(/^\[|\]$/g, '')
    : options.host;

  return new Promise<GrpcCallOutcome>((resolve) => {
    let settled = false;
    let timer: NodeJS.Timeout | undefined;
    let responseBuffer = Buffer.alloc(0);
    const messages: Buffer[] = [];
    let responseHeaders: Record<string, string> | undefined;
    let responseTrailers: Record<string, string> | undefined;
    let streamEnded = false;

    let request: http2.ClientHttp2Stream | undefined;

    const session = http2.connect(url, options.tls
      ? { servername }
      : {});

    const finish = (outcome: GrpcCallOutcome): void => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (request) {
        try {
          request.close();
        } catch {
          // 请求可能已经结束
        }
      }
      try {
        session.close();
      } catch {
        // 会话可能已经关闭
      }
      resolve(outcome);
    };

    const fail = (error: string, status: number | null = null): void => {
      finish({ ok: false, status, bytes: 0, messages, error });
    };

    // 必须在 request() 之前注册：request() 同步抛错时不能让 session 成为无 error 监听器的孤儿。
    session.on('error', (error: Error) => {
      fail(`gRPC 连接错误：${error.message}`, null);
    });
    session.on('close', () => {
      if (!settled && !streamEnded) fail('gRPC 会话在响应完成前关闭', null);
    });

    try {
      request = session.request({
        ':method': 'POST',
        ':path': options.path,
        ':scheme': scheme,
        ':authority': authority,
        'content-type': 'application/grpc',
        te: 'trailers',
        'user-agent': 'eyeguard-grpc/1',
        'grpc-timeout': `${options.timeoutMs}m`,
        ...requestHeaders(options.headers),
      });
    } catch (error) {
      fail(`gRPC 请求无法发送：${(error as Error).message ?? String(error)}`);
      return;
    }

    const consume = (): void => {
      for (;;) {
        if (responseBuffer.length < 5) return;
        const compressed = responseBuffer[0]!;
        const length = responseBuffer.readUInt32BE(1);
        if (compressed !== 0) {
          fail('gRPC 响应使用了压缩标志，但客户端未启用压缩');
          return;
        }
        if (length > MAX_MESSAGE_BYTES) {
          fail(`gRPC 响应消息超过 ${MAX_MESSAGE_BYTES} 字节上限`);
          return;
        }
        if (responseBuffer.length < 5 + length) return;
        messages.push(responseBuffer.subarray(5, 5 + length));
        responseBuffer = responseBuffer.subarray(5 + length);
      }
    };

    const complete = (): void => {
      if (settled) return;
      const headers = responseHeaders ?? {};
      const trailers = responseTrailers ?? {};
      const statusRaw = trailers['grpc-status'] ?? headers['grpc-status'];
      const grpcStatus = statusRaw === undefined ? null : Number(statusRaw);
      const message = decodeGrpcMessage(trailers['grpc-message'] ?? headers['grpc-message']);
      const bytes = messages.reduce((total, item) => total + item.length, 0);
      if (responseBuffer.length !== 0) {
        finish({
          ok: false,
          status: grpcStatus,
          bytes,
          messages,
          headers,
          trailers,
          error: `gRPC 响应在消息边界处截断（剩余 ${responseBuffer.length} 字节）`,
        });
        return;
      }
      if (grpcStatus === null || Number.isNaN(grpcStatus)) {
        finish({
          ok: false,
          status: null,
          bytes,
          messages,
          headers,
          trailers,
          error: 'gRPC 响应缺少 grpc-status（无法确认调用成功）',
        });
        return;
      }
      if (grpcStatus !== 0) {
        finish({
          ok: false,
          status: grpcStatus,
          bytes,
          messages,
          headers,
          trailers,
          error: `gRPC 调用失败：status=${grpcStatus}${message ? `，${message}` : ''}`,
        });
        return;
      }
      if (messages.length === 0) {
        finish({
          ok: false,
          status: 0,
          bytes,
          messages,
          headers,
          trailers,
          error: 'gRPC 调用成功但没有任何响应消息',
        });
        return;
      }
      if (!options.stream && messages.length !== 1) {
        finish({
          ok: false,
          status: 0,
          bytes,
          messages,
          headers,
          trailers,
          error: `一元 gRPC 调用收到 ${messages.length} 条响应消息（期望 1 条）`,
        });
        return;
      }
      finish({ ok: true, status: 0, bytes, messages, headers, trailers });
    };

    const stream = request;
    if (!stream) {
      fail('gRPC 请求创建失败：未返回请求流');
      return;
    }

    timer = setTimeout(() => {
      fail(`gRPC 调用超时（${options.timeoutMs}ms）`);
    }, options.timeoutMs);

    stream.on('error', (error: Error) => {
      fail(`gRPC 请求错误：${error.message}`, null);
    });
    stream.on('response', (headers) => {
      responseHeaders = normalizeHeaders(headers);
      const httpStatus = Number(responseHeaders[':status'] ?? 0);
      if (httpStatus !== 200) {
        fail(`gRPC HTTP 状态异常：${httpStatus}`, null);
      }
    });
    stream.on('trailers', (trailers) => {
      responseTrailers = normalizeHeaders(trailers);
    });
    stream.on('data', (chunk: Buffer) => {
      responseBuffer = Buffer.concat([responseBuffer, chunk]);
      consume();
    });
    stream.on('end', () => {
      streamEnded = true;
      consume();
      if (!settled) complete();
    });

    stream.end(frame(options.request));
  });
}
