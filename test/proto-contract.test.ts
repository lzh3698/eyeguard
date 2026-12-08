import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import type { ApiRequestOutcome } from '../src/adapters/api.js';
import { buildProtoContractDocument, loadProtoSchema } from '../src/adapters/proto.js';
import { evaluateTemplates } from '../src/templates/evaluate.js';
import type { ApiRequestRecord } from '../src/types.js';

async function withProto(source: string, run: (dir: string, file: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'eyeguard-proto-contract-'));
  const file = path.join(dir, 'contract.proto');
  await writeFile(file, source, 'utf8');
  try {
    await run(dir, file);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function outcome(body: unknown, overrides: Partial<ApiRequestOutcome> = {}): ApiRequestOutcome {
  const record: ApiRequestRecord = {
    index: 0,
    name: 'say-hello',
    method: 'POST',
    url: 'http://127.0.0.1:5204/demo.Greeter/SayHello',
    status: 200,
    ok: true,
    latencyMs: 5,
    artifact: 'requests/01-say-hello.json',
  };
  return {
    record,
    status: 200,
    headers: { 'content-type': 'application/json' },
    body,
    text: JSON.stringify(body),
    latencyMs: 5,
    ...overrides,
  };
}

const DEMO_PROTO = `syntax = "proto3";
package demo;
service Greeter {
  rpc SayHello (HelloRequest) returns (HelloReply);
}
message HelloRequest {
  string name = 1;
  int32 count = 2;
}
message HelloReply {
  string message = 1;
  int32 count = 2;
  repeated string tags = 3;
  int64 total = 4;
  State state = 5;
  map<string, int32> counters = 6;
  HelloReply next = 7;
}
enum State {
  STATE_UNSPECIFIED = 0;
  READY = 1;
}
`;

test('proto3 契约把声明的 message 转成 JSON Schema', async () => {
  await withProto(DEMO_PROTO, async (_dir, file) => {
    const schema = await loadProtoSchema(file);
    const built = buildProtoContractDocument(schema);
    assert.equal(built.error, undefined);
    const paths = built.doc.paths as Record<string, unknown>;
    const operation = paths['/demo.Greeter/SayHello'] as Record<string, unknown>;
    const post = operation.post as Record<string, unknown>;
    const responses = post.responses as Record<string, unknown>;
    const response = responses['200'] as Record<string, unknown>;
    const content = response.content as Record<string, unknown>;
    const media = content['application/json'] as Record<string, unknown>;
    const jsonSchema = media.schema as Record<string, unknown>;
    assert.deepEqual(jsonSchema.type, 'object');
    const properties = jsonSchema.properties as Record<string, unknown>;
    assert.deepEqual(properties.message, { type: 'string' });
    assert.deepEqual(properties.count, { type: 'integer' });
    assert.deepEqual(properties.tags, { type: 'array', items: { type: 'string' } });
    assert.deepEqual(properties.total, { type: ['integer', 'string'] });
    assert.deepEqual(properties.state, { type: ['string', 'integer'] });
    assert.deepEqual(properties.counters, { type: 'object' });
    assert.ok(built.warnings.some((warning) => warning.includes('map 字段')));
    assert.ok(built.warnings.some((warning) => warning.includes('递归引用')));
  });
});

test('proto3 契约在 JSON 响应符合时判 pass', async () => {
  await withProto(DEMO_PROTO, async (dir) => {
    const checks = await evaluateTemplates(
      [{ kind: 'contract', description: 'SayHello 响应符合 proto3', spec: 'contract.proto' }],
      {
        type: 'api',
        configDir: dir,
        requests: [outcome({ message: 'hello', count: 3, tags: ['a'], total: '10', state: 'READY' })],
        executions: [],
      },
    );
    assert.equal(checks.length, 1);
    assert.equal(checks[0]!.status, 'pass');
    assert.match(String(checks[0]!.detail), /proto3 已按内置规则转换为 JSON Schema/);
  });
});

test('proto3 契约在字段类型不符时判 fail 并给出路径', async () => {
  await withProto(DEMO_PROTO, async (dir) => {
    const checks = await evaluateTemplates(
      [{ kind: 'contract', description: 'SayHello 响应符合 proto3', spec: 'contract.proto' }],
      {
        type: 'api',
        configDir: dir,
        requests: [outcome({ message: 'hello', count: 'oops' })],
        executions: [],
      },
    );
    assert.equal(checks[0]!.status, 'fail');
    assert.match(String(checks[0]!.detail), /\$\.count 类型应为 integer/);
  });
});

test('proto3 契约未声明 message 时判 unknown，不冒充通过', async () => {
  await withProto(`syntax = "proto3";
package demo;
service Greeter {
  rpc SayHello (MissingRequest) returns (MissingReply);
}
`, async (dir) => {
    const checks = await evaluateTemplates(
      [{ kind: 'contract', description: '缺失 message', spec: 'contract.proto' }],
      {
        type: 'api',
        configDir: dir,
        requests: [outcome({ message: 'hello' })],
        executions: [],
      },
    );
    assert.equal(checks[0]!.status, 'unknown');
    assert.match(String(checks[0]!.detail), /proto 契约加载失败|未声明/);
  });
});

test('proto3 契约没有 rpc 时判 unknown', async () => {
  await withProto(`syntax = "proto3";
package demo;
service EmptyService {}
message Unused { string value = 1; }
`, async (dir) => {
    const checks = await evaluateTemplates(
      [{ kind: 'contract', description: '没有 rpc', spec: 'contract.proto' }],
      {
        type: 'api',
        configDir: dir,
        requests: [outcome({ value: 'x' })],
        executions: [],
      },
    );
    assert.equal(checks[0]!.status, 'unknown');
    assert.match(String(checks[0]!.detail), /没有声明任何可导入的 rpc|没有声明任何 service/);
  });
});

test('proto3 契约的请求不在声明路径内时判 unknown', async () => {
  await withProto(DEMO_PROTO, async (dir) => {
    const checks = await evaluateTemplates(
      [{ kind: 'contract', description: '范围外请求', spec: 'contract.proto' }],
      {
        type: 'api',
        configDir: dir,
        requests: [outcome({ message: 'hello' }, {
          record: {
            index: 0,
            name: 'other',
            method: 'POST',
            url: 'http://127.0.0.1:5204/other.Service/Other',
            status: 200,
            ok: true,
            latencyMs: 5,
            artifact: 'requests/01-other.json',
          },
        })],
        executions: [],
      },
    );
    assert.equal(checks[0]!.status, 'unknown');
    assert.match(String(checks[0]!.detail), /未在契约中声明/);
  });
});
