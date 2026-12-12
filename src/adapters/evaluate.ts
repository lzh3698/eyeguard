import vm from 'node:vm';
import { truncate } from '../util.js';

export interface AdapterEvaluation {
  ok: boolean;
  detail: string;
}

export interface AdapterValueEvaluation {
  ok: boolean;
  value?: unknown;
  error?: string;
}

export function getPath(value: unknown, path: string): unknown {
  const parts = path
    .replace(/\[(\d+)\]/g, '.$1')
    .split('.')
    .filter((part) => part !== '');
  let current: unknown = value;
  for (const part of parts) {
    if (current === null || current === undefined) return undefined;
    if (Array.isArray(current)) {
      const index = Number(part);
      if (!Number.isInteger(index)) return undefined;
      current = current[index];
    } else if (typeof current === 'object') {
      current = (current as Record<string, unknown>)[part];
    } else {
      return undefined;
    }
  }
  return current;
}

export function p95(values: number[]): number {
  const sorted = values.filter((value) => Number.isFinite(value)).sort((a, b) => a - b);
  if (sorted.length === 0) return 0;
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * 0.95) - 1));
  return sorted[index]!;
}

function valueType(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  if (typeof value === 'number') return Number.isInteger(value) ? 'integer' : 'number';
  return typeof value;
}

export function schemaError(value: unknown, schema: unknown, path: string): string | null {
  if (schema === true) return null;
  if (schema === false) return `${path} 不允许任何值`;
  if (typeof schema !== 'object' || schema === null || Array.isArray(schema)) {
    return `${path} 的 schema 必须是对象或布尔值`;
  }
  const spec = schema as Record<string, unknown>;
  const actual = valueType(value);

  if (value === null && spec.nullable === true) return null;

  if (spec.type !== undefined) {
    const allowed = Array.isArray(spec.type)
      ? spec.type.filter((item): item is string => typeof item === 'string')
      : [String(spec.type)];
    const matches = allowed.includes(actual)
      || (actual === 'integer' && allowed.includes('number'));
    if (!matches) return `${path} 类型应为 ${allowed.join('|')}，实际为 ${actual}`;
  }

  // 即使没有显式写 type，只要声明了对象/数组关键字，值就必须是对应类型；
  // 否则 undefined/null/字符串会跳过全部约束，造成“缺失报告也通过 schema 检查”的假通过。
  const hasObjectKeywords = spec.required !== undefined || spec.properties !== undefined;
  if (hasObjectKeywords && actual !== 'object') {
    return `${path} 应为对象，实际为 ${actual}`;
  }
  const hasArrayKeywords = spec.minItems !== undefined || spec.maxItems !== undefined
    || spec.items !== undefined || spec.uniqueItems !== undefined;
  if (hasArrayKeywords && actual !== 'array') {
    return `${path} 应为数组，实际为 ${actual}`;
  }

  if (spec.enum !== undefined) {
    if (!Array.isArray(spec.enum)) return `${path} 的 enum 必须是数组`;
    if (!spec.enum.some((item) => JSON.stringify(item) === JSON.stringify(value))) {
      return `${path} 不在枚举值内`;
    }
  }

  if (actual === 'number' || actual === 'integer') {
    const num = value as number;
    if (typeof spec.minimum === 'number' && num < spec.minimum) {
      return `${path} 应 >= ${spec.minimum}，实际为 ${num}`;
    }
    if (typeof spec.maximum === 'number' && num > spec.maximum) {
      return `${path} 应 <= ${spec.maximum}，实际为 ${num}`;
    }
  }

  if (actual === 'string') {
    const text = value as string;
    if (typeof spec.minLength === 'number' && text.length < spec.minLength) {
      return `${path} 长度应 >= ${spec.minLength}`;
    }
    if (typeof spec.maxLength === 'number' && text.length > spec.maxLength) {
      return `${path} 长度应 <= ${spec.maxLength}`;
    }
    if (typeof spec.pattern === 'string') {
      let regex: RegExp;
      try {
        regex = new RegExp(spec.pattern);
      } catch {
        return `${path} 的 pattern 不是合法正则：${spec.pattern}`;
      }
      if (!regex.test(text)) return `${path} 不匹配 pattern：${spec.pattern}`;
    }
  }

  if (actual === 'array') {
    const items = value as unknown[];
    if (typeof spec.minItems === 'number' && items.length < spec.minItems) {
      return `${path} 元素数应 >= ${spec.minItems}，实际为 ${items.length}`;
    }
    if (typeof spec.maxItems === 'number' && items.length > spec.maxItems) {
      return `${path} 元素数应 <= ${spec.maxItems}，实际为 ${items.length}`;
    }
    if (spec.uniqueItems === true) {
      const seen = new Set<string>();
      for (const item of items) {
        let key: string;
        try {
          key = JSON.stringify(item) ?? String(item);
        } catch {
          key = String(item);
        }
        if (seen.has(key)) return `${path} 存在重复元素`;
        seen.add(key);
      }
    }
    if (spec.items !== undefined) {
      for (const [index, item] of items.entries()) {
        const error = schemaError(item, spec.items, `${path}[${index}]`);
        if (error) return error;
      }
    }
  }

  if (actual === 'object') {
    const obj = value as Record<string, unknown>;
    if (spec.required !== undefined) {
      if (!Array.isArray(spec.required)) return `${path} 的 required 必须是数组`;
      for (const key of spec.required) {
        if (typeof key === 'string' && !Object.hasOwn(obj, key)) return `${path} 缺少必填字段 ${key}`;
      }
    }
    if (spec.properties !== undefined) {
      if (typeof spec.properties !== 'object' || spec.properties === null) {
        return `${path} 的 properties 必须是对象`;
      }
      for (const [key, childSchema] of Object.entries(spec.properties as Record<string, unknown>)) {
        if (!Object.hasOwn(obj, key)) continue;
        const error = schemaError(obj[key], childSchema, `${path}.${key}`);
        if (error) return error;
      }
    }
  }

  return null;
}

export function matchesSchema(value: unknown, schema: unknown): boolean {
  return schemaError(value, schema, '$') === null;
}

export function schemaErrors(value: unknown, schema: unknown): string[] {
  const error = schemaError(value, schema, '$');
  return error ? [error] : [];
}

interface EncodedHostFunction {
  id: number;
  call(...args: unknown[]): unknown;
}

function encodeEvaluationValue(
  value: unknown,
  functions: EncodedHostFunction[],
  ancestors: Set<object>,
): unknown {
  if (value === undefined) return ['undefined'];
  if (typeof value === 'function') {
    const id = functions.length;
    functions.push({ id, call: value as EncodedHostFunction['call'] });
    return ['function', id];
  }
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return ['value', value];
  if (typeof value === 'number') return ['number', String(value)];
  if (typeof value !== 'object') throw new Error('表达式上下文包含不支持的值类型');
  if (ancestors.has(value)) throw new Error('表达式上下文不能包含循环引用');
  ancestors.add(value);
  const encoded = Array.isArray(value)
    ? ['array', value.map((item) => encodeEvaluationValue(item, functions, ancestors))]
    : ['object', Object.entries(value).map(([key, item]) => [key, encodeEvaluationValue(item, functions, ancestors)])];
  ancestors.delete(value);
  return encoded;
}

export function evaluateAdapterValue(
  expression: string,
  context: Record<string, unknown>,
): AdapterValueEvaluation {
  try {
    const sandbox = vm.createContext(Object.create(null), {
      name: 'EyeGuardAdapterExpression',
      codeGeneration: { strings: false, wasm: false },
    });
    const runOptions = { timeout: 1000, codeGeneration: { strings: false, wasm: false } } as const;
    const functions: EncodedHostFunction[] = [];
    const encodedContext = JSON.stringify(encodeEvaluationValue(context, functions, new Set()));
    const parsedContext = vm.runInContext(`JSON.parse(${JSON.stringify(encodedContext)})`, sandbox, runOptions) as unknown;
    const decode = vm.runInContext(`(callback) => {
      const wrap = (id) => function (...args) {
        const result = JSON.parse(callback(id, JSON.stringify(args)));
        if (Object.prototype.hasOwnProperty.call(result, 'error')) throw new Error(result.error);
        return Object.prototype.hasOwnProperty.call(result, 'value') ? result.value : undefined;
      };
      const decode = (node) => {
        if (node[0] === 'undefined') return undefined;
        if (node[0] === 'value') return node[1];
        if (node[0] === 'number') return Number(node[1]);
        if (node[0] === 'function') return wrap(node[1]);
        if (node[0] === 'array') return node[1].map(decode);
        const result = {};
        for (const [key, child] of node[1]) {
          Object.defineProperty(result, key, { value: decode(child), writable: true, configurable: true, enumerable: true });
        }
        return result;
      };
      return decode;
    }`, sandbox, runOptions) as (callback: (id: number, args: string) => string) => (node: unknown) => unknown;
    const seeded = decode((id, args) => {
      try {
        const parsed = JSON.parse(args) as unknown[];
        return JSON.stringify({ value: functions[id]!.call(...parsed) });
      } catch (error) {
        return JSON.stringify({ error: truncate((error as Error).message, 240) });
      }
    })(parsedContext) as Record<string, unknown>;
    for (const [key, value] of Object.entries(seeded)) {
      Object.defineProperty(sandbox, key, { value, writable: true, configurable: true, enumerable: true });
    }
    const encoded = vm.runInContext(`JSON.stringify((${expression}))`, sandbox, runOptions) as string | undefined;
    return { ok: true, value: encoded === undefined ? undefined : JSON.parse(encoded) as unknown };
  } catch (error) {
    return {
      ok: false,
      error: truncate((error as Error).message, 240),
    };
  }
}

export function evaluateAdapterExpr(
  expression: string,
  context: Record<string, unknown>,
): AdapterEvaluation {
  const evaluation = evaluateAdapterValue(expression, context);
  if (!evaluation.ok) {
    return {
      ok: false,
      detail: `断言表达式执行出错：${evaluation.error}`,
    };
  }
  const value = evaluation.value;
  let preview: string;
  try {
    preview = typeof value === 'string' ? value : JSON.stringify(value);
  } catch {
    preview = String(value);
  }
  const ok = Boolean(value);
  return {
    ok,
    detail: `${ok ? '通过' : '失败'}，返回值：${truncate(String(preview), 240)}`,
  };
}
