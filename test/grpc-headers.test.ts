import test from 'node:test';
import assert from 'node:assert/strict';
import http2 from 'node:http2';
import type { AddressInfo } from 'node:net';

import { grpcCall } from '../src/adapters/grpc-client.js';

interface HeaderServer {
  port: number;
  seen(): http2.IncomingHttpHeaders | undefined;
  close(): Promise<void>;
}

function startHeaderServer(): Promise<HeaderServer> {
  const server: http2.Http2Server = http2.createServer();
  let last: http2.IncomingHttpHeaders | undefined;
  server.on('stream', (rawStream, headers) => {
    const stream = rawStream as unknown as http2.ServerHttp2Stream;
    last = headers;
    const payload = Buffer.from('ok');
    const header = Buffer.alloc(5);
    header[0] = 0;
    header.writeUInt32BE(payload.length, 1);
    stream.respond({ ':status': 200, 'content-type': 'application/grpc' }, { waitForTrailers: true });
    stream.on('wantTrailers', () => stream.sendTrailers({ 'grpc-status': '0' }));
    stream.end(Buffer.concat([header, payload]));
  });
  server.on('error', () => {
    // 测试内关闭服务器可能触发，忽略
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const address = server.address() as AddressInfo;
      resolve({
        port: address.port,
        seen: () => last,
        close: () => new Promise<void>((done) => server.close(() => done())),
      });
    });
  });
}

function call(port: number, headers: Record<string, string>) {
  return grpcCall({
    host: '127.0.0.1',
    port,
    tls: false,
    path: '/demo.Greeter/Say',
    request: Buffer.from('ping'),
    timeoutMs: 1000,
    stream: false,
    headers,
  });
}

// C-G-01：用户 headers 大小写重复或与强制头同名时，不能使 http2 抛错、不能覆盖强制头。
test('C-G-01 gRPC 用户 headers 归一化且不覆盖强制头', async () => {
  const server = await startHeaderServer();
  try {
    const outcome = await call(server.port, {
      'Content-Type': 'application/json',
      'TE': 'nope',
      'Grpc-Timeout': '1H',
      ':path': '/demo.Greeter/Other',
      'X-Trace': 'abc',
      'X-Mixed-Case': 'Value',
    });
    assert.equal(outcome.ok, true, outcome.error ?? '');
    const seen = server.seen()!;
    assert.equal(seen['content-type'], 'application/grpc');
    assert.equal(seen['te'], 'trailers');
    assert.notEqual(seen['grpc-timeout'], '1H');
    assert.equal(seen[':path'], '/demo.Greeter/Say');
    assert.equal(seen['x-trace'], 'abc');
    assert.equal(seen['x-mixed-case'], 'Value');
  } finally {
    await server.close();
  }
});

// C-G-01：非法 header 名称在 session.request() 同步抛错时必须转成失败结果，不能留下无 error 监听器的会话。
test('C-G-01 gRPC 非法 header 名称返回失败而不是崩溃', async () => {
  const server = await startHeaderServer();
  try {
    const outcome = await call(server.port, { 'bad header': 'x' });
    assert.equal(outcome.ok, false);
    assert.match(outcome.error ?? '', /gRPC 请求无法发送/);
  } finally {
    await server.close();
  }
});
