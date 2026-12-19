import test from 'node:test';
import assert from 'node:assert/strict';

import {
  SCHEMA_RULES,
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

test('W-005 evaluate 第 3 批：剩余可观测分支与边界补测', () => {
  assert.equal(getPath({ a: [1, 2] }, 'a.length'), undefined);
  assert.equal(getPath({ a: 'abc' }, 'a.length'), undefined);
  assert.equal(getPath({ a: 'abc' }, 'a[0]'), undefined);

  assert.equal(p95([100, 1, 2, 3, 4]), 100);
  assert.equal(p95(Array.from({ length: 20 }, (_, i) => i + 1)), 19);

  assert.equal(schemaError(1, { properties: { a: { type: 'string' } } }, '$'), '$ 应为对象，实际为 integer');
  for (const schema of [{ maxItems: 1 }, { items: {} }, { uniqueItems: true }]) {
    assert.equal(schemaError('x', schema, '$'), '$ 应为数组，实际为 string');
  }
  assert.equal(schemaError('b', { enum: ['a', 'b', 'c'] }, '$'), null);
  assert.equal(schemaError(2, { enum: [1, 2, 3] }, '$'), null);
  assert.equal(schemaError({ a: 1 }, { enum: [{ a: 1 }, { a: 2 }] }, '$'), null);
});

test('W-005 evaluate 第 4 批：浮点/阈值类型/pattern 守卫与规则级防御分支', () => {
  // 浮点数与阈值类型错误（minimum/maximum 仅接受 number/integer 值）
  assert.equal(schemaError(1.5, { minimum: 2 }, '$'), '$ 应 >= 2，实际为 1.5');
  assert.equal(schemaError(1.5, { maximum: 1 }, '$'), '$ 应 <= 1，实际为 1.5');
  assert.equal(schemaError(3, { maximum: '2' }, '$'), null);
  assert.equal(schemaError('10', { maximum: 2 }, '$'), null);
  assert.equal(schemaError(3, { minimum: '2' }, '$'), null);
  assert.equal(schemaError('abc', { maxLength: '2' }, '$'), null);
  assert.equal(schemaError([1, 2, 3], { maxItems: '2' }, '$'), null);
  assert.equal(schemaError('abc', { minLength: '2' }, '$'), null);
  assert.equal(schemaError([1], { minItems: '2' }, '$'), null);

  // pattern-valid / pattern-match：非字符串 pattern 或非字符串值必须 skip
  assert.equal(schemaError(123, { pattern: '[' }, '$'), null);
  assert.equal(schemaError('abc', { pattern: 123 }, '$'), null);
  const throwingPattern = { toString() { throw new Error('pattern object'); } };
  assert.equal(schemaError('abc', { pattern: throwingPattern }, '$'), null);
  assert.equal(schemaError('abc', { pattern: '^a' }, '$'), null);

  // items 全部通过时 applySchemaRules 必须返回 ruleId=null 而不是 items
  assert.deepEqual(applySchemaRules(['a'], { items: { type: 'string' } }, '$'), { error: null, ruleId: null });
  assert.equal(schemaError({}, {}, '$'), null);
  assert.equal(schemaError({}, { required: undefined }, '$'), null);

  // 直接调用规则表防御性守卫（前置规则在公共路径会先拦截，但规则自身仍须 skip）
  const rule = (id: string): (typeof SCHEMA_RULES)[number] => {
    const found = SCHEMA_RULES.find((item) => item.id === id);
    assert.ok(found, `缺少规则 ${id}`);
    return found;
  };
  const context = (value: unknown, schema: unknown) => ({ value, schema, path: '$' });
  assert.equal(rule('unique-items').evaluate(context('xx', { uniqueItems: true })), 'skip');
  assert.equal(rule('unique-items').evaluate(context([1, 1], {})), 'skip');
  assert.equal(rule('min-items').evaluate(context('x', { minItems: 2 })), 'skip');
  assert.equal(rule('max-items').evaluate(context('xxx', { maxItems: 2 })), 'skip');
  assert.equal(rule('items').evaluate(context('x', { items: { type: 'string' } })), 'skip');
  assert.equal(rule('required-shape').evaluate(context(1, { required: ['a'] })), 'skip');
  assert.equal(rule('required-shape').evaluate(context(1, { required: 'a' })), 'skip');
  assert.equal(rule('required-missing').evaluate(context(1, { required: ['a'] })), 'skip');
  assert.equal(rule('properties-shape').evaluate(context(1, { properties: {} })), 'skip');
  assert.equal(rule('properties-shape').evaluate(context(1, { properties: 'x' })), 'skip');
  assert.equal(rule('properties').evaluate(context('abc', { properties: { '0': { type: 'number' } } })), 'skip');
  assert.equal(rule('properties').evaluate(context({}, { properties: null })), 'skip');
});

test('W-005 evaluate 第 2 批：规则 skip/边界、编码与沙箱属性', () => {
  // getPath 多位数组索引与空路径片段
  assert.equal(getPath({ a: Array.from({ length: 12 }, (_, i) => i) }, 'a[10]'), 10);
  assert.equal(getPath({ a: [1] }, 'a[0].x'), undefined);

  // schema-shape 对 null / 标量 schema 的错误闭合
  assert.match(schemaError(1, null, '$') ?? '', /schema 必须是对象或布尔值/);
  assert.match(schemaError(1, 'x', '$') ?? '', /schema 必须是对象或布尔值/);
  assert.match(schemaError(1, 1, '$') ?? '', /schema 必须是对象或布尔值/);

  // nullable 不放行 null 当 schema 未声明 nullable 或为 false
  assert.equal(schemaError(null, { type: 'string' }, '$'), '$ 类型应为 string，实际为 null');
  assert.equal(schemaError(null, { type: 'string', nullable: false }, '$'), '$ 类型应为 string，实际为 null');

  // 各规则对不适用类型/缺省关键字必须 skip（不被误伤）
  for (const value of ['x', true, null, {}, []]) {
    assert.equal(schemaError(value, { minimum: 2 }, '$'), null);
    assert.equal(schemaError(value, { maximum: 2 }, '$'), null);
  }
  for (const value of [1, true, null, {}, []]) {
    assert.equal(schemaError(value, { minLength: 2 }, '$'), null);
    assert.equal(schemaError(value, { maxLength: 2 }, '$'), null);
    assert.equal(schemaError(value, { pattern: '^a' }, '$'), null);
  }
  // uniqueItems：不同 BigInt/Symbol 不应因 JSON.stringify 失败被误判重复
  assert.equal(schemaError([BigInt(1), BigInt(2)], { uniqueItems: true }, '$'), null);
  assert.equal(schemaError([Symbol('a'), Symbol('b')], { uniqueItems: true }, '$'), null);
  assert.equal(schemaError([BigInt(1), BigInt(1)], { uniqueItems: true }, '$'), '$ 存在重复元素');
  // required：非字符串项忽略；properties：缺少字段不触发子 schema 失败
  assert.equal(schemaError({}, { required: [123, null] }, '$'), null);
  assert.equal(schemaError({}, { properties: { a: { type: 'string' } } }, '$'), null);
  assert.equal(schemaError({}, { properties: ['x'] }, '$'), null);
  // properties-shape 拒绝 null，放行数组（typeof object）
  assert.equal(schemaError({}, { properties: null }, '$'), '$ 的 properties 必须是对象');
  assert.equal(schemaError({}, { properties: ['x'] }, '$'), null);

  // evaluateAdapterValue：undefined/原始值/共享引用/沙箱属性与代码生成限制
  assert.deepEqual(evaluateAdapterValue('x === undefined', { x: undefined }), { ok: true, value: true });
  assert.deepEqual(evaluateAdapterValue('s + ":" + b + ":" + n', { s: 'a', b: true, n: null }), { ok: true, value: 'a:true:null' });
  const shared = { v: 2 };
  assert.deepEqual(evaluateAdapterValue('a.v + b.v', { a: shared, b: shared }), { ok: true, value: 4 });
  assert.deepEqual(
    evaluateAdapterValue(
      '(() => { const d = Object.getOwnPropertyDescriptor(globalThis, "x"); return d.writable && d.configurable && d.enumerable; })()',
      { x: 1 },
    ),
    { ok: true, value: true },
  );
  const evalBlocked = evaluateAdapterValue('eval("1+1")', {});
  assert.equal(evalBlocked.ok, false);
  assert.match(evalBlocked.error ?? '', /Code generation|code generation/i);
  const timeout = evaluateAdapterValue('(() => { while (true) {} })()', {});
  assert.equal(timeout.ok, false);
  assert.match(timeout.error ?? '', /timed out|timeout/i);

  // evaluateAdapterExpr：非字符串 JSON 预览与字符串原文预览
  assert.match(evaluateAdapterExpr('({a:1})', {}).detail, /\{"a":1\}/);
  assert.match(evaluateAdapterExpr('"hello"', {}).detail, /返回值：hello$/);
});
