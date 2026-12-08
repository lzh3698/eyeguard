import test from 'node:test';
import assert from 'node:assert/strict';
import http2 from 'node:http2';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';

import { evaluateTemplates } from '../src/templates/evaluate.js';
import {
  encodeProtoMessage,
  loadProtoSchema,
  type ProtoSchema,
} from '../src/adapters/proto.js';
import type { TemplateConfig } from '../src/types.js';

const PROTO = `syntax = "proto3";
package demo;

service Greeter {
  rpc SayHello (HelloRequest) returns (HelloReply);
  rpc StreamHello (HelloRequest) returns (stream HelloReply);
}

message HelloRequest {
  string name = 1;
  int32 count = 2;
}

message HelloReply {
  string message = 1;
  int32 count = 2;
  repeated string tags = 3;
}
`;

type Responder = (stream: http2.ServerHttp2Stream, request: Buffer) => void;

function frame(payload: Buffer): Buffer {
  const header = Buffer.alloc(5);
  header[0] = 0;
  header.writeUInt32BE(payload.length, 1);
  return Buffer.concat([header, payload]);
}

function startServer(respond: Responder): Promise<{ port: number; close(): Promise<void> }> {
  const server = http2.createServer();
  server.on('stream', (rawStream) => {
    const stream = rawStream as unknown as http2.ServerHttp2Stream;
    const chunks: Buffer[] = [];
    stream.on('data', (chunk: Buffer) => chunks.push(chunk));
    stream.on('error', () => {});
    stream.on('end', () => {
      const body = Buffer.concat(chunks);
      respond(stream, body.length >= 5 ? body.subarray(5, 5 + body.readUInt32BE(1)) : Buffer.alloc(0));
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

function respondWith(
  stream: http2.ServerHttp2Stream,
  messages: Buffer[],
  trailers: Record<string, string> = { 'grpc-status': '0' },
): void {
  stream.respond({ ':status': 200, 'content-type': 'application/grpc' }, { waitForTrailers: true });
  stream.on('wantTrailers', () => stream.sendTrailers(trailers));
  for (const message of messages) stream.write(frame(message));
  stream.end();
}

async function withProto(run: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'eyeguard-grpc-contract-'));
  await writeFile(path.join(dir, 'hello.proto'), PROTO, 'utf8');
  try {
    await run(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function reply(schema: ProtoSchema, value: Record<string, unknown>): Buffer {
  return encodeProtoMessage(schema, 'demo.HelloReply', value);
}

async function evaluate(
  dir: string,
  template: Record<string, unknown>,
) {
  return evaluateTemplates(
    [template as unknown as TemplateConfig],
    { type: 'api', configDir: dir, requests: [], executions: [] },
  );
}

test('二进制 gRPC 契约：一元调用解码后符合 proto3 输出消息', async () => {
  await withProto(async (dir) => {
    const schema = await loadProtoSchema(path.join(dir, 'hello.proto'));
    const server = await startServer((stream) => {
      respondWith(stream, [reply(schema, { message: 'hello', count: 3, tags: ['a', 'b'] })]);
    });
    try {
      const checks = await evaluate(dir, {
        kind: 'grpc_contract',
        proto: 'hello.proto',
        service: 'demo.Greeter',
        method: 'SayHello',
        url: `http://127.0.0.1:${server.port}`,
        request: { name: 'eyeguard', count: 2 },
      });
      assert.equal(checks.length, 1);
      assert.equal(checks[0]!.status, 'pass');
      assert.match(String(checks[0]!.detail), /二进制解码后均符合 proto3 demo\.HelloReply 契约/);
      assert.match(String(checks[0]!.detail), /返回 1 条消息/);
    } finally {
      await server.close();
    }
  });
});

test('二进制 gRPC 契约：服务端流式逐条校验并支持 min_messages', async () => {
  await withProto(async (dir) => {
    const schema = await loadProtoSchema(path.join(dir, 'hello.proto'));
    const server = await startServer((stream) => {
      respondWith(stream, [
        reply(schema, { message: 'first', count: 1, tags: [] }),
        reply(schema, { message: 'second', count: 2, tags: ['x'] }),
      ]);
    });
    try {
      const checks = await evaluate(dir, {
        kind: 'grpc_contract',
        proto: 'hello.proto',
        service: 'demo.Greeter',
        method: 'StreamHello',
        url: `http://127.0.0.1:${server.port}`,
        request: { name: 'eyeguard' },
        min_messages: 2,
      });
      assert.equal(checks[0]!.status, 'pass');
      assert.match(String(checks[0]!.detail), /返回 2 条消息/);

      const tooFew = await evaluate(dir, {
        kind: 'grpc_contract',
        proto: 'hello.proto',
        service: 'demo.Greeter',
        method: 'StreamHello',
        url: `http://127.0.0.1:${server.port}`,
        request: { name: 'eyeguard' },
        min_messages: 3,
      });
      assert.equal(tooFew[0]!.status, 'fail');
      assert.match(String(tooFew[0]!.detail), /少于要求的最少 3 条/);
    } finally {
      await server.close();
    }
  });
});

test('二进制 gRPC 契约：grpc-status 非 0 判 fail', async () => {
  await withProto(async (dir) => {
    const server = await startServer((stream) => {
      respondWith(stream, [], { 'grpc-status': '13', 'grpc-message': 'boom' });
    });
    try {
      const checks = await evaluate(dir, {
        kind: 'grpc_contract',
        proto: 'hello.proto',
        service: 'demo.Greeter',
        method: 'SayHello',
        url: `http://127.0.0.1:${server.port}`,
      });
      assert.equal(checks[0]!.status, 'fail');
      assert.match(String(checks[0]!.detail), /status=13/);
    } finally {
      await server.close();
    }
  });
});

test('二进制 gRPC 契约：响应无法解码时判 fail 并给消息序号', async () => {
  await withProto(async (dir) => {
    const server = await startServer((stream) => {
      // 一个显然不是合法 HelloReply 的字节序列（未知 wire type 7）。
      respondWith(stream, [Buffer.from([0x3f, 0x01, 0x02])]);
    });
    try {
      const checks = await evaluate(dir, {
        kind: 'grpc_contract',
        proto: 'hello.proto',
        service: 'demo.Greeter',
        method: 'SayHello',
        url: `http://127.0.0.1:${server.port}`,
      });
      assert.equal(checks[0]!.status, 'fail');
      assert.match(String(checks[0]!.detail), /第 1 条响应无法按 demo\.HelloReply 解码/);
    } finally {
      await server.close();
    }
  });
});

test('二进制 gRPC 契约：proto 或 service 不存在时判 unknown，不冒充通过', async () => {
  await withProto(async (dir) => {
    const missingProto = await evaluate(dir, {
      kind: 'grpc_contract',
      proto: 'missing.proto',
      service: 'demo.Greeter',
      method: 'SayHello',
      url: 'http://127.0.0.1:1',
    });
    assert.equal(missingProto[0]!.status, 'unknown');
    assert.match(String(missingProto[0]!.detail), /proto 契约加载失败/);

    const missingService = await evaluate(dir, {
      kind: 'grpc_contract',
      proto: 'hello.proto',
      service: 'demo.Missing',
      method: 'SayHello',
      url: 'http://127.0.0.1:1',
    });
    assert.equal(missingService[0]!.status, 'unknown');
    assert.match(String(missingService[0]!.detail), /未找到 service/);
  });
});

test('二进制 gRPC 契约：连接失败判 fail 而不是 unknown', async () => {
  await withProto(async (dir) => {
    const checks = await evaluate(dir, {
      kind: 'grpc_contract',
      proto: 'hello.proto',
      service: 'demo.Greeter',
      method: 'SayHello',
      url: 'http://127.0.0.1:1',
      timeout_ms: 500,
    });
    assert.equal(checks[0]!.status, 'fail');
    assert.match(String(checks[0]!.detail), /调用失败/);
  });
});
