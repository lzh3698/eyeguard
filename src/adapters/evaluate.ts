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

function schemaError(value: unknown, schema: unknown, path: string): string | null {
  if (schema === true) return null;
  if (schema === false) return `${path} 不允许任何值`;
  if (typeof schema !== 'object' || schema === null || Array.isArray(schema)) {
    return `${path} 的 schema 必须是对象或布尔值`;
  }
  const spec = schema as Record<string, unknown>;
  const actual = valueType(value);

  if (spec.type !== undefined) {
    const allowed = Array.isArray(spec.type)
      ? spec.type.filter((item): item is string => typeof item === 'string')
      : [String(spec.type)];
    const matches = allowed.includes(actual)
      || (actual === 'integer' && allowed.includes('number'));
    if (!matches) return `${path} 类型应为 ${allowed.join('|')}，实际为 ${actual}`;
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
  }

  if (actual === 'array' && spec.items !== undefined) {
    for (const [index, item] of (value as unknown[]).entries()) {
      const error = schemaError(item, spec.items, `${path}[${index}]`);
      if (error) return error;
    }
  }

  if (actual === 'object') {
    const obj = value as Record<string, unknown>;
    if (spec.required !== undefined) {
      if (!Array.isArray(spec.required)) return `${path} 的 required 必须是数组`;
      for (const key of spec.required) {
        if (typeof key === 'string' && !(key in obj)) return `${path} 缺少必填字段 ${key}`;
      }
    }
    if (spec.properties !== undefined) {
      if (typeof spec.properties !== 'object' || spec.properties === null) {
        return `${path} 的 properties 必须是对象`;
      }
      for (const [key, childSchema] of Object.entries(spec.properties as Record<string, unknown>)) {
        if (!(key in obj)) continue;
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

export function evaluateAdapterValue(
  expression: string,
  context: Record<string, unknown>,
): AdapterValueEvaluation {
  try {
    const sandbox = vm.createContext(context);
    const value = vm.runInContext(`(${expression})`, sandbox, { timeout: 1000 });
    return { ok: true, value };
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
