import test from 'node:test';
import assert from 'node:assert/strict';

import {
  applySchemaRules,
  evaluateAdapterExpr,
  evaluateAdapterValue,
  getPath,
  p95,
  schemaError,
} from '../src/adapters/evaluate.js';

test('getPath：点号/方括号/数组索引与空值边界', () => {
  assert.equal(getPath({ a: { b: [{ c: 1 }] } }, 'a.b[0].c'), 1);
  assert.equal(getPath({ a: [10, 20] }, 'a.1'), 20);
  assert.equal(getPath({ a: [10] }, 'a.x'), undefined);
  assert.equal(getPath({ a: 'text' }, 'a.b'), undefined);
  assert.equal(getPath(null, 'a'), undefined);
  assert.equal(getPath(undefined, 'a.b'), undefined);
  assert.equal(getPath({ a: null }, 'a.b'), undefined);
  assert.deepEqual(getPath({ a: 1 }, ''), { a: 1 });
});

test('p95：空数组、非有限值、未排序与单元素', () => {
  assert.equal(p95([]), 0);
  assert.equal(p95([Number.NaN, Number.POSITIVE_INFINITY, 1, 2]), 2);
  assert.equal(p95([1]), 1);
  assert.equal(p95([3, 1, 2, 4]), 4);
  assert.equal(p95([5, 5, 5, 5, 5]), 5);
});

test('evaluateAdapterValue：普通值、数组对象与宿主函数', () => {
  assert.deepEqual(evaluateAdapterValue('a + b', { a: 1, b: 2 }), { ok: true, value: 3 });
  assert.deepEqual(
    evaluateAdapterValue('arr[0] + obj.x', { arr: [1], obj: { x: 2 } }),
    { ok: true, value: 3 },
  );
  assert.deepEqual(
    evaluateAdapterValue('add(2, 3)', { add: (a: number, b: number) => a + b }),
    { ok: true, value: 5 },
  );
  assert.deepEqual(
    evaluateAdapterValue('make()', { make: () => ({ ok: true }) }),
    { ok: true, value: { ok: true } },
  );
  assert.deepEqual(
    evaluateAdapterValue('missing()', { missing: () => undefined }),
    { ok: true, value: undefined },
  );
});

test('evaluateAdapterValue：宿主函数抛错、循环引用与非法表达式失败闭合', () => {
  const thrown = evaluateAdapterValue('boom()', {
    boom: () => { throw new Error('宿主函数失败'); },
  });
  assert.equal(thrown.ok, false);
  assert.match(thrown.error ?? '', /宿主函数失败/);

  const circular: Record<string, unknown> = {};
  circular.self = circular;
  const cycle = evaluateAdapterValue('1', { circular });
  assert.equal(cycle.ok, false);
  assert.match(cycle.error ?? '', /循环引用/);

  const unsupported = evaluateAdapterValue('1', { value: Symbol('x') });
  assert.equal(unsupported.ok, false);
  assert.match(unsupported.error ?? '', /不支持的值类型/);

  const syntax = evaluateAdapterValue('(', {});
  assert.equal(syntax.ok, false);
  assert.ok((syntax.error ?? '').length > 0);
});

test('evaluateAdapterExpr：真值/假值/字符串/空值与错误详情', () => {
  assert.equal(evaluateAdapterExpr('true', {}).ok, true);
  assert.match(evaluateAdapterExpr('true', {}).detail, /通过/);
  assert.equal(evaluateAdapterExpr('false', {}).ok, false);
  assert.match(evaluateAdapterExpr('false', {}).detail, /失败/);
  assert.equal(evaluateAdapterExpr('"hello"', {}).ok, true);
  assert.match(evaluateAdapterExpr('"hello"', {}).detail, /hello/);
  assert.equal(evaluateAdapterExpr('null', {}).ok, false);
  assert.match(evaluateAdapterExpr('null', {}).detail, /null/);
  assert.equal(evaluateAdapterExpr('undefined', {}).ok, false);
  assert.match(evaluateAdapterExpr('undefined', {}).detail, /undefined/);
  const failed = evaluateAdapterExpr('(', {});
  assert.equal(failed.ok, false);
  assert.match(failed.detail, /断言表达式执行出错/);
});

test('判定表：合法复合 schema 走完所有规则的放行分支', () => {
  const schema = {
    type: 'object',
    nullable: true,
    required: ['a', 's', 'n'],
    properties: {
      a: {
        type: 'array',
        minItems: 1,
        maxItems: 3,
        uniqueItems: true,
        items: { type: 'integer' },
      },
      s: { type: 'string', minLength: 1, maxLength: 5, pattern: '^a' },
      n: { type: 'number', minimum: 0, maximum: 10, enum: [5] },
    },
  };
  const value = { a: [1, 2], s: 'abc', n: 5 };

  assert.equal(schemaError(value, schema, '$'), null);
  assert.deepEqual(applySchemaRules(value, schema), { error: null, ruleId: null });
  assert.equal(schemaError(null, schema, '$'), null);
});

test('判定表：skip 后由后续规则命中，错误路径不吞掉上下文', () => {
  const schema = {
    type: 'object',
    properties: {
      a: { type: 'string', minLength: 2, pattern: '^x' },
    },
  };
  assert.equal(schemaError({ a: 'yy' }, schema, '$'), '$.a 不匹配 pattern：^x');
  assert.equal(schemaError({ a: 'y' }, { type: 'object', properties: { a: { enum: ['z'] } } }, '$'), '$.a 不在枚举值内');

  const first: Record<string, unknown> = {};
  first.self = first;
  const second: Record<string, unknown> = {};
  second.self = second;
  assert.equal(schemaError([first, second], { uniqueItems: true }, '$'), '$ 存在重复元素');
});
