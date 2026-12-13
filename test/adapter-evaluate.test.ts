import test from 'node:test';
import assert from 'node:assert/strict';

import {
  SCHEMA_RULES,
  applySchemaRules,
  matchesSchema,
  schemaError,
  schemaErrors,
} from '../src/adapters/evaluate.js';

const EXPECTED_RULES = [
  'schema-true',
  'schema-false',
  'schema-shape',
  'nullable',
  'type',
  'object-keywords',
  'array-keywords',
  'enum-shape',
  'enum-value',
  'minimum',
  'maximum',
  'min-length',
  'max-length',
  'pattern-valid',
  'pattern-match',
  'min-items',
  'max-items',
  'unique-items',
  'items',
  'required-shape',
  'required-missing',
  'properties-shape',
  'properties',
] as const;

interface RuleCase {
  value: unknown;
  schema: unknown;
  error: string | null;
}

const CASES: Record<(typeof EXPECTED_RULES)[number], RuleCase> = {
  'schema-true': { value: { any: true }, schema: true, error: null },
  'schema-false': { value: 1, schema: false, error: '$ 不允许任何值' },
  'schema-shape': { value: 1, schema: [], error: '$ 的 schema 必须是对象或布尔值' },
  nullable: { value: null, schema: { nullable: true }, error: null },
  type: { value: 1, schema: { type: 'string' }, error: '$ 类型应为 string，实际为 integer' },
  'object-keywords': { value: 'x', schema: { required: ['a'] }, error: '$ 应为对象，实际为 string' },
  'array-keywords': { value: {}, schema: { minItems: 1 }, error: '$ 应为数组，实际为 object' },
  'enum-shape': { value: 'a', schema: { enum: 'a' }, error: '$ 的 enum 必须是数组' },
  'enum-value': { value: 'c', schema: { enum: ['a', 'b'] }, error: '$ 不在枚举值内' },
  minimum: { value: 1, schema: { minimum: 2 }, error: '$ 应 >= 2，实际为 1' },
  maximum: { value: 3, schema: { maximum: 2 }, error: '$ 应 <= 2，实际为 3' },
  'min-length': { value: 'a', schema: { minLength: 2 }, error: '$ 长度应 >= 2' },
  'max-length': { value: 'abc', schema: { maxLength: 2 }, error: '$ 长度应 <= 2' },
  'pattern-valid': { value: 'a', schema: { pattern: '[' }, error: '$ 的 pattern 不是合法正则：[' },
  'pattern-match': { value: 'abc', schema: { pattern: '^z' }, error: '$ 不匹配 pattern：^z' },
  'min-items': { value: [1], schema: { minItems: 2 }, error: '$ 元素数应 >= 2，实际为 1' },
  'max-items': { value: [1, 2, 3], schema: { maxItems: 2 }, error: '$ 元素数应 <= 2，实际为 3' },
  'unique-items': { value: [1, 1], schema: { uniqueItems: true }, error: '$ 存在重复元素' },
  items: { value: ['a'], schema: { items: { type: 'number' } }, error: '$[0] 类型应为 number，实际为 string' },
  'required-shape': { value: {}, schema: { required: 'a' }, error: '$ 的 required 必须是数组' },
  'required-missing': { value: {}, schema: { required: ['a'] }, error: '$ 缺少必填字段 a' },
  'properties-shape': { value: {}, schema: { properties: 'x' }, error: '$ 的 properties 必须是对象' },
  properties: {
    value: { a: 'x' },
    schema: { properties: { a: { type: 'number' } } },
    error: '$.a 类型应为 number，实际为 string',
  },
};

test('判定表 ID 固定、无重复，且每条规则都有可触发样例', () => {
  const ids = SCHEMA_RULES.map((rule) => rule.id);
  assert.deepEqual(ids, [...EXPECTED_RULES]);
  assert.equal(new Set(ids).size, ids.length, '规则 ID 不能重复');
  assert.equal(Object.isFrozen(SCHEMA_RULES), true, '判定表必须冻结，防止运行时被替换');

  const caseIds = Object.keys(CASES).sort();
  assert.deepEqual(caseIds, [...EXPECTED_RULES].sort(), '每个规则 ID 必须有且仅有一个测试样例');
});

test('每条规则按 ID 命中，并返回表中声明的错误文案', () => {
  const misses: string[] = [];

  for (const rule of SCHEMA_RULES) {
    const fixture = CASES[rule.id as keyof typeof CASES];
    assert.ok(fixture, `规则 ${rule.id} 缺少样例`);
    const trace = applySchemaRules(fixture.value, fixture.schema);
    if (trace.ruleId !== rule.id) {
      misses.push(`${rule.id}: 命中 ${trace.ruleId ?? 'null'}（应为 ${rule.id}）`);
      continue;
    }
    if (trace.error !== fixture.error) {
      misses.push(`${rule.id}: 错误文案 ${JSON.stringify(trace.error)}（应为 ${JSON.stringify(fixture.error)}）`);
    }
  }

  assert.deepEqual(misses, [], `判定表未覆盖：\n${misses.join('\n')}`);
});

test('没有 default 黑洞：未知关键字全部 skip 时返回 null 而不是错误', () => {
  assert.deepEqual(applySchemaRules(123, { unknownKeyword: true }), { error: null, ruleId: null });
  assert.deepEqual(applySchemaRules(123, {}), { error: null, ruleId: null });
  assert.equal(schemaError(123, {}, '$'), null);
});

test('schemaError/matchesSchema/schemaErrors 仍保持原契约', () => {
  const schema = {
    type: 'object',
    required: ['name', 'score'],
    properties: {
      name: { type: 'string', minLength: 1 },
      score: { type: 'number', minimum: 0, maximum: 100 },
    },
  };

  assert.equal(schemaError({ name: 'a', score: 90 }, schema, '$'), null);
  assert.equal(matchesSchema({ name: 'a', score: 90 }, schema), true);
  assert.deepEqual(schemaErrors({ name: 'a', score: 90 }, schema), []);
  assert.equal(matchesSchema({ name: '', score: 101 }, schema), false);
  assert.deepEqual(schemaErrors({ name: '', score: 101 }, schema), ['$.name 长度应 >= 1']);
});

test('integer 可匹配 number，nullable 优先于类型检查', () => {
  assert.equal(schemaError(1, { type: 'number' }, '$'), null);
  assert.equal(schemaError(1.5, { type: 'integer' }, '$'), '$ 类型应为 integer，实际为 number');
  assert.equal(schemaError(null, { type: 'string', nullable: true }, '$'), null);
});
