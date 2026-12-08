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
  const authority = options.authority ?? `${options.host}:${options.port}`;
  const url = `${scheme}://${authority}`;

  return new Promise<GrpcCallOutcome>((resolve) => {
    let settled = false;
    let timer: NodeJS.Timeout | undefined;
    let responseBuffer = Buffer.alloc(0);
    const messages: Buffer[] = [];
    let responseHeaders: Record<string, string> | undefined;
    let responseTrailers: Record<string, string> | undefined;
    let streamEnded = false;

    const session = http2.connect(url, options.tls
      ? { servername: options.host }
      : {});
    const request = session.request({
      ':method': 'POST',
      ':path': options.path,
      ':scheme': scheme,
      ':authority': authority,
      'content-type': 'application/grpc',
      te: 'trailers',
      'user-agent': 'eyeguard-grpc/1',
      'grpc-timeout': `${options.timeoutMs}m`,
      ...options.headers,
    });

    const finish = (outcome: GrpcCallOutcome): void => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      try {
        request.close();
      } catch {
        // 请求可能已经结束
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

    timer = setTimeout(() => {
      fail(`gRPC 调用超时（${options.timeoutMs}ms）`);
    }, options.timeoutMs);

    session.on('error', (error: Error) => {
      fail(`gRPC 连接错误：${error.message}`, null);
    });
    session.on('close', () => {
      if (!settled && !streamEnded) fail('gRPC 会话在响应完成前关闭', null);
    });
    request.on('error', (error: Error) => {
      fail(`gRPC 请求错误：${error.message}`, null);
    });
    request.on('response', (headers) => {
      responseHeaders = normalizeHeaders(headers);
      const httpStatus = Number(responseHeaders[':status'] ?? 0);
      if (httpStatus !== 200) {
        fail(`gRPC HTTP 状态异常：${httpStatus}`, null);
      }
    });
    request.on('trailers', (trailers) => {
      responseTrailers = normalizeHeaders(trailers);
    });
    request.on('data', (chunk: Buffer) => {
      responseBuffer = Buffer.concat([responseBuffer, chunk]);
      consume();
    });
    request.on('end', () => {
      streamEnded = true;
      consume();
      if (!settled) complete();
    });

    request.end(frame(options.request));
  });
}
