import test from 'node:test';
import assert from 'node:assert/strict';
import http2 from 'node:http2';
import net from 'node:net';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';

import { grpcCall } from '../src/adapters/grpc-client.js';
import {
  decodeProtoMessage,
  encodeProtoMessage,
  findMethod,
  findService,
  loadProtoSchema,
} from '../src/adapters/proto.js';

type Responder = (stream: http2.ServerHttp2Stream, request: Buffer) => void;

interface GrpcServerHandle {
  port: number;
  close(): Promise<void>;
}

function startGrpcServer(respond: Responder): Promise<GrpcServerHandle> {
  const server = http2.createServer();
  server.on('stream', (rawStream) => {
    const stream = rawStream as unknown as http2.ServerHttp2Stream;
    const chunks: Buffer[] = [];
    stream.on('data', (chunk: Buffer) => chunks.push(chunk));
    stream.on('error', () => {
      // 测试客户端中断属于预期场景
    });
    stream.on('end', () => {
      const frame = Buffer.concat(chunks);
      if (frame.length < 5) {
        stream.respond({ ':status': 200, 'content-type': 'application/grpc' }, { waitForTrailers: true });
        stream.on('wantTrailers', () => stream.sendTrailers({ 'grpc-status': '13' }));
        stream.end();
        return;
      }
      const length = frame.readUInt32BE(1);
      respond(stream, frame.subarray(5, 5 + length));
    });
  });
  return new Promise((resolve, reject) => {
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address() as AddressInfo;
      resolve({
        port: address.port,
        close: () => new Promise<void>((done) => server.close(() => done())),
      });
    });
  });
}

function frame(payload: Buffer): Buffer {
  const header = Buffer.alloc(5);
  header[0] = 0;
  header.writeUInt32BE(payload.length, 1);
  return Buffer.concat([header, payload]);
}

function respondWith(
  stream: http2.ServerHttp2Stream,
  messages: Buffer[],
  trailers: Record<string, string> | null = { 'grpc-status': '0' },
  status = 200,
): void {
  stream.respond({ ':status': status, 'content-type': 'application/grpc' }, { waitForTrailers: true });
  if (trailers) {
    stream.on('wantTrailers', () => stream.sendTrailers(trailers));
  }
  for (const message of messages) stream.write(frame(message));
  stream.end();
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

const PROTO = `
syntax = "proto3";
package demo;

enum Color {
  COLOR_UNSPECIFIED = 0;
  RED = 1;
  BLUE = 2;
}

message Inner {
  string note = 1;
}

message Payload {
  string name = 1;
  int32 count = 2;
  repeated string tags = 3;
  Inner inner = 4;
  Color color = 5;
  map<string, int32> scores = 6;
  bool ok = 7;
  bytes blob = 8;
}

service Greeter {
  rpc Say (Payload) returns (Payload);
  rpc Stream (Payload) returns (stream Payload);
}
`;

test('gRPC 一元调用：真实 HTTP/2 对端返回消息与 grpc-status:0', async () => {
  const server = await startGrpcServer((stream, request) => {
    assert.equal(request.toString('utf8'), 'hello');
    respondWith(stream, [Buffer.from('pong')]);
  });
  try {
    const result = await grpcCall({
      host: '127.0.0.1',
      port: server.port,
      tls: false,
      path: '/demo.Greeter/Say',
      request: Buffer.from('hello'),
      timeoutMs: 2000,
      stream: false,
    });
    assert.equal(result.ok, true);
    assert.equal(result.status, 0);
    assert.equal(result.messages.length, 1);
    assert.equal(result.messages[0]!.toString('utf8'), 'pong');
    assert.equal(result.trailers?.['grpc-status'], '0');
  } finally {
    await server.close();
  }
});

test('gRPC 服务端流式：stream=true 接受多条消息，stream=false 明确失败', async () => {
  const server = await startGrpcServer((stream) => {
    respondWith(stream, [Buffer.from('one'), Buffer.from('two')]);
  });
  try {
    const streamed = await grpcCall({
      host: '127.0.0.1',
      port: server.port,
      tls: false,
      path: '/demo.Greeter/Stream',
      request: Buffer.from('go'),
      timeoutMs: 2000,
      stream: true,
    });
    assert.equal(streamed.ok, true);
    assert.equal(streamed.messages.length, 2);

    const unary = await grpcCall({
      host: '127.0.0.1',
      port: server.port,
      tls: false,
      path: '/demo.Greeter/Stream',
      request: Buffer.from('go'),
      timeoutMs: 2000,
      stream: false,
    });
    assert.equal(unary.ok, false);
    assert.match(unary.error ?? '', /2 条响应消息/);
  } finally {
    await server.close();
  }
});

test('gRPC 非 0 grpc-status 进入样本错误并保留状态码', async () => {
  const server = await startGrpcServer((stream) => {
    respondWith(stream, [], { 'grpc-status': '5', 'grpc-message': 'not%20found' });
  });
  try {
    const result = await grpcCall({
      host: '127.0.0.1',
      port: server.port,
      tls: false,
      path: '/demo.Greeter/Say',
      request: Buffer.from('x'),
      timeoutMs: 2000,
      stream: false,
    });
    assert.equal(result.ok, false);
    assert.equal(result.status, 5);
    assert.match(result.error ?? '', /status=5/);
    assert.match(result.error ?? '', /not found/);
  } finally {
    await server.close();
  }
});

test('gRPC 响应缺少 grpc-status 时失败而不是静默通过', async () => {
  const server = await startGrpcServer((stream) => {
    respondWith(stream, [Buffer.from('body')], null);
  });
  try {
    const result = await grpcCall({
      host: '127.0.0.1',
      port: server.port,
      tls: false,
      path: '/demo.Greeter/Say',
      request: Buffer.from('x'),
      timeoutMs: 2000,
      stream: false,
    });
    assert.equal(result.ok, false);
    assert.match(result.error ?? '', /缺少 grpc-status/);
  } finally {
    await server.close();
  }
});

test('gRPC HTTP 状态非 200 时失败', async () => {
  const server = await startGrpcServer((stream) => {
    respondWith(stream, [], null, 503);
  });
  try {
    const result = await grpcCall({
      host: '127.0.0.1',
      port: server.port,
      tls: false,
      path: '/demo.Greeter/Say',
      request: Buffer.from('x'),
      timeoutMs: 2000,
      stream: false,
    });
    assert.equal(result.ok, false);
    assert.match(result.error ?? '', /HTTP 状态异常：503/);
  } finally {
    await server.close();
  }
});

test('gRPC 无法连接时给出明确错误', async () => {
  const port = await closedPort();
  const result = await grpcCall({
    host: '127.0.0.1',
    port,
    tls: false,
    path: '/demo.Greeter/Say',
    request: Buffer.from('x'),
    timeoutMs: 800,
    stream: false,
  });
  assert.equal(result.ok, false);
  assert.match(result.error ?? '', /gRPC 连接错误|gRPC 请求错误|ECONNREFUSED|超时/);
});

test('proto 解析与 protobuf 编解码往返一致', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'eyeguard-proto-'));
  const file = path.join(dir, 'demo.proto');
  await writeFile(file, PROTO, 'utf8');
  try {
    const schema = await loadProtoSchema(file);
    const service = findService(schema, 'demo.Greeter');
    const method = findMethod(schema, service, 'Say');
    const value = {
      name: 'eyeguard',
      count: 3,
      tags: ['a', 'b'],
      inner: { note: 'nested' },
      color: 'BLUE',
      scores: { alice: 1, bob: 2 },
      ok: true,
      blob: 'AQID',
    };
    const encoded = encodeProtoMessage(schema, method.inputType, value);
    const decoded = decodeProtoMessage(schema, method.outputType, encoded);
    assert.deepEqual(decoded, value);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('proto 编码拒绝未声明字段而不是静默丢弃', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'eyeguard-proto-'));
  const file = path.join(dir, 'demo.proto');
  await writeFile(file, PROTO, 'utf8');
  try {
    const schema = await loadProtoSchema(file);
    assert.throws(
      () => encodeProtoMessage(schema, 'demo.Payload', { unknown_field: 1 }),
      /未声明字段/,
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
