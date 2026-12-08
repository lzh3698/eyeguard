import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { p95 } from '../src/adapters/evaluate.js';
import { decodeProtoMessage, encodeProtoMessage, loadProtoSchema } from '../src/adapters/proto.js';
import { redactText } from '../src/security/redact.js';

const PROTO = `syntax = "proto3";
package prop;

enum Color {
  COLOR_UNSPECIFIED = 0;
  RED = 1;
  BLUE = 2;
}

message Item {
  string name = 1;
  int32 count = 2;
  bool active = 3;
  repeated string tags = 4;
  Color color = 5;
}

service PropertyService {
  rpc Noop (Item) returns (Item);
}
`;

function rng(seed: number): () => number {
  let value = seed >>> 0;
  return () => {
    value = (value + 0x6d2b79f5) >>> 0;
    let t = value;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

test('property: proto3 编码/解码往返保持声明的字段值', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'eyeguard-property-'));
  const file = path.join(dir, 'item.proto');
  await writeFile(file, PROTO, 'utf8');
  try {
    const schema = await loadProtoSchema(file);
    const random = rng(20261208);
    const colors = ['RED', 'BLUE'];
    for (let round = 0; round < 300; round += 1) {
      const value = {
        name: `n-${round}-${Math.floor(random() * 1e6)}`,
        count: 1 + Math.floor(random() * 100000),
        active: true,
        tags: Array.from({ length: 1 + Math.floor(random() * 4) }, (_, index) => `t${index}-${round}`),
        color: colors[Math.floor(random() * colors.length)]!,
      };
      const encoded = encodeProtoMessage(schema, 'prop.Item', value);
      const decoded = decodeProtoMessage(schema, 'prop.Item', encoded) as Record<string, unknown>;
      assert.equal(decoded.name, value.name);
      assert.equal(decoded.count, value.count);
      assert.equal(decoded.active, true);
      assert.deepEqual(decoded.tags, value.tags);
      assert.equal(decoded.color, value.color);
      // 二次往返必须稳定（编码结果与首次一致）。
      assert.deepEqual(encodeProtoMessage(schema, 'prop.Item', decoded), encoded);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('property: p95 始终落在 min/max 之间且与排序分位一致', () => {
  const random = rng(42);
  for (let round = 0; round < 200; round += 1) {
    const values = Array.from({ length: 1 + Math.floor(random() * 50) }, () => random() * 1000);
    const result = p95(values);
    const sorted = [...values].sort((left, right) => left - right);
    const expected = sorted[Math.max(0, Math.ceil(0.95 * sorted.length) - 1)]!;
    assert.equal(result, expected);
    assert.ok(result >= sorted[0]!);
    assert.ok(result <= sorted[sorted.length - 1]!);
  }
  assert.equal(p95([]), 0);
});

test('property: 文本脱敏是幂等的且不泄露原始令牌', () => {
  const random = rng(7);
  const secrets = [
    'sk-live-abcdefghijklmnopqrstuvwxyz0123456789',
    'ghp_1234567890abcdefghijklmnopqrstuvwxyz',
    'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.signature123456',
  ];
  for (let round = 0; round < 200; round += 1) {
    const secret = secrets[Math.floor(random() * secrets.length)]!;
    const text = `prefix ${secret} suffix-${round}`;
    const once = redactText(text);
    const twice = redactText(once);
    assert.equal(twice, once);
    assert.equal(once.includes(secret), false);
  }
});
