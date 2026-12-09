import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { decodeProtoMessage, encodeProtoMessage, loadProtoSchema } from '../src/adapters/proto.js';

async function withProto(source: string, run: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'eyeguard-proto-boundary-'));
  await writeFile(path.join(dir, 'boundary.proto'), source, 'utf8');
  try {
    await run(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const BOUNDARY_PROTO = `syntax = "proto3";
package probe;

message Numbers {
  sint32 s32 = 1;
  sint64 s64 = 2;
  repeated sint32 rs32 = 3;
  int32 i32 = 4;
  uint32 u32 = 5;
  uint64 u64 = 6;
  fixed32 f32 = 7;
  sfixed64 sf64 = 8;
  double d = 9;
  float f = 10;
}

service S { rpc Echo (Numbers) returns (Numbers); }
`;

// C-P-01：sint32/sint64 的 zigzag 边界必须完整往返，不能被 asIntN 截成负数。
test('C-P-01 proto sint 边界值编解码往返一致', async () => {
  await withProto(BOUNDARY_PROTO, async (dir) => {
    const schema = await loadProtoSchema(path.join(dir, 'boundary.proto'));
    const cases: Array<Record<string, unknown>> = [
      { s32: 0 },
      { s32: 1 },
      { s32: -1 },
      { s32: 1073741823 },
      { s32: 1073741824 },
      { s32: 2147483647 },
      { s32: -1073741824 },
      { s32: -2147483648 },
      { s64: '0' },
      { s64: '1' },
      { s64: '-1' },
      { s64: '4611686018427387904' },
      { s64: '9223372036854775807' },
      { s64: '-4611686018427387904' },
      { s64: '-9223372036854775808' },
      { rs32: [-1, 1, 2147483647, -2147483648] },
      {
        i32: -2147483648,
        u32: 4294967295,
        u64: '18446744073709551615',
        f32: 4294967295,
        sf64: '-9223372036854775808',
        d: 1.5,
        f: 0.5,
      },
    ];
    for (const input of cases) {
      const encoded = encodeProtoMessage(schema, 'probe.Numbers', input);
      const decoded = decodeProtoMessage(schema, 'probe.Numbers', encoded);
      assert.deepEqual(decoded, input, `输入 ${JSON.stringify(input)} 的往返结果不一致`);
    }
  });
});

const ONEOF_PROTO = `syntax = "proto3";
package probe;

message Choice {
  oneof kind {
    string text = 1;
    int32 number = 2;
  }
}

service S { rpc Echo (Choice) returns (Choice); }
`;

// C-P-02：oneof 编码不能同时写出多个成员；解码必须“后者胜出”。
test('C-P-02 proto oneof 编码拒绝多成员、解码按最后成员胜出', async () => {
  await withProto(ONEOF_PROTO, async (dir) => {
    const schema = await loadProtoSchema(path.join(dir, 'boundary.proto'));
    assert.throws(
      () => encodeProtoMessage(schema, 'probe.Choice', { text: 'a', number: 7 }),
      /oneof「kind」同时设置了/,
    );

    const text = encodeProtoMessage(schema, 'probe.Choice', { text: 'a' });
    const number = encodeProtoMessage(schema, 'probe.Choice', { number: 7 });
    assert.deepEqual(
      decodeProtoMessage(schema, 'probe.Choice', Buffer.concat([text, number])),
      { number: 7 },
    );
    assert.deepEqual(
      decodeProtoMessage(schema, 'probe.Choice', Buffer.concat([number, text])),
      { text: 'a' },
    );
  });
});

const MAP_ENUM_PROTO = `syntax = "proto3";
package probe;

enum Color { COLOR_UNSPECIFIED = 0; RED = 1; }

message M {
  map<string, Color> colors = 1;
  map<string, int32> nums = 2;
}

service S { rpc Echo (M) returns (M); }
`;

// C-P-03：map 枚举值缺省时应为 0 值名称，而不是空对象。
test('C-P-03 proto map 枚举缺省值为 0 值而不是空对象', async () => {
  await withProto(MAP_ENUM_PROTO, async (dir) => {
    const schema = await loadProtoSchema(path.join(dir, 'boundary.proto'));
    const inner = Buffer.from([0x0a, 0x01, 0x6b]); // key="k"，省略 value
    const enumEntry = Buffer.concat([Buffer.from([0x0a, inner.length]), inner]);
    const intEntry = Buffer.concat([Buffer.from([0x12, inner.length]), inner]);
    assert.deepEqual(decodeProtoMessage(schema, 'probe.M', enumEntry), {
      colors: { k: 'COLOR_UNSPECIFIED' },
    });
    assert.deepEqual(decodeProtoMessage(schema, 'probe.M', intEntry), {
      nums: { k: 0 },
    });
  });
});

// C-P-04：重复 service/enum/rpc 必须拒绝，不能静默覆盖。
test('C-P-04 proto 重复 service/enum/rpc 声明被拒绝', async () => {
  await withProto(`syntax = "proto3";
package probe;
service S { rpc A (E) returns (E); }
service S { rpc B (E) returns (E); }
enum E { X = 0; }
`, async (dir) => {
    await assert.rejects(
      () => loadProtoSchema(path.join(dir, 'boundary.proto')),
      /重复的 service「probe\.S」/,
    );
  });

  await withProto(`syntax = "proto3";
package probe;
enum E { X = 0; }
enum E { Y = 0; }
message M { E e = 1; }
`, async (dir) => {
    await assert.rejects(
      () => loadProtoSchema(path.join(dir, 'boundary.proto')),
      /重复的 enum「probe\.E」/,
    );
  });

  await withProto(`syntax = "proto3";
package probe;
message M { }
service S {
  rpc A (M) returns (M);
  rpc A (M) returns (M);
}
`, async (dir) => {
    await assert.rejects(
      () => loadProtoSchema(path.join(dir, 'boundary.proto')),
      /rpc「A」重复/,
    );
  });
});
