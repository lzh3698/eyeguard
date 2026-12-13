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

export interface SchemaRuleContext {
  value: unknown;
  schema: unknown;
  path: string;
}

/**
 * - `skip`：规则不适用，继续下一条
 * - `ok`：规则明确放行，立即结束（例如 schema:true、nullable:true）
 * - `{ error }`：规则判失败，立即返回该错误
 */
export type SchemaRuleOutcome = 'skip' | 'ok' | { error: string };

export interface SchemaRule {
  /** 稳定 ID：测试按 ID 枚举并逐条触发，禁止无名分支。 */
  id: string;
  description: string;
  evaluate(context: SchemaRuleContext): SchemaRuleOutcome;
}

/** 只有 schema-shape 通过后才会取 spec；表顺序即判定顺序。 */
function specOf(context: SchemaRuleContext): Record<string, unknown> {
  return context.schema as Record<string, unknown>;
}

function actualOf(context: SchemaRuleContext): string {
  return valueType(context.value);
}

const RULES: SchemaRule[] = [
  {
    id: 'schema-true',
    description: 'schema 为 true 时接受任何值',
    evaluate: ({ schema }) => (schema === true ? 'ok' : 'skip'),
  },
  {
    id: 'schema-false',
    description: 'schema 为 false 时拒绝任何值',
    evaluate: ({ schema, path }) => (schema === false ? { error: `${path} 不允许任何值` } : 'skip'),
  },
  {
    id: 'schema-shape',
    description: 'schema 必须是对象、数组形式之外的 JSON Schema 或布尔值',
    evaluate: ({ schema, path }) => (
      typeof schema !== 'object' || schema === null || Array.isArray(schema)
        ? { error: `${path} 的 schema 必须是对象或布尔值` }
        : 'skip'
    ),
  },
  {
    id: 'nullable',
    description: 'nullable:true 时放行 null',
    evaluate: (context) => (
      context.value === null && specOf(context).nullable === true ? 'ok' : 'skip'
    ),
  },
  {
    id: 'type',
    description: '显式 type 必须匹配（integer 可匹配 number）',
    evaluate: (context) => {
      const spec = specOf(context);
      if (spec.type === undefined) return 'skip';
      const allowed = Array.isArray(spec.type)
        ? spec.type.filter((item): item is string => typeof item === 'string')
        : [String(spec.type)];
      const actual = actualOf(context);
      const matches = allowed.includes(actual)
        || (actual === 'integer' && allowed.includes('number'));
      return matches ? 'skip' : { error: `${context.path} 类型应为 ${allowed.join('|')}，实际为 ${actual}` };
    },
  },
  {
    id: 'object-keywords',
    description: '声明对象关键字时值必须是对象',
    evaluate: (context) => {
      const spec = specOf(context);
      const hasObjectKeywords = spec.required !== undefined || spec.properties !== undefined;
      const actual = actualOf(context);
      return hasObjectKeywords && actual !== 'object'
        ? { error: `${context.path} 应为对象，实际为 ${actual}` }
        : 'skip';
    },
  },
  {
    id: 'array-keywords',
    description: '声明数组关键字时值必须是数组',
    evaluate: (context) => {
      const spec = specOf(context);
      const hasArrayKeywords = spec.minItems !== undefined || spec.maxItems !== undefined
        || spec.items !== undefined || spec.uniqueItems !== undefined;
      const actual = actualOf(context);
      return hasArrayKeywords && actual !== 'array'
        ? { error: `${context.path} 应为数组，实际为 ${actual}` }
        : 'skip';
    },
  },
  {
    id: 'enum-shape',
    description: 'enum 必须是数组',
    evaluate: (context) => {
      const { enum: values } = specOf(context);
      return values !== undefined && !Array.isArray(values)
        ? { error: `${context.path} 的 enum 必须是数组` }
        : 'skip';
    },
  },
  {
    id: 'enum-value',
    description: '值必须命中 enum 中的某一项（按 JSON 深比较）',
    evaluate: (context) => {
      const { enum: values } = specOf(context);
      if (!Array.isArray(values)) return 'skip';
      const matched = values.some(
        (item) => JSON.stringify(item) === JSON.stringify(context.value),
      );
      return matched ? 'skip' : { error: `${context.path} 不在枚举值内` };
    },
  },
  {
    id: 'minimum',
    description: '数值不得小于 minimum',
    evaluate: (context) => {
      const spec = specOf(context);
      const actual = actualOf(context);
      if (actual !== 'number' && actual !== 'integer') return 'skip';
      if (typeof spec.minimum !== 'number') return 'skip';
      return (context.value as number) < spec.minimum
        ? { error: `${context.path} 应 >= ${spec.minimum}，实际为 ${context.value as number}` }
        : 'skip';
    },
  },
  {
    id: 'maximum',
    description: '数值不得大于 maximum',
    evaluate: (context) => {
      const spec = specOf(context);
      const actual = actualOf(context);
      if (actual !== 'number' && actual !== 'integer') return 'skip';
      if (typeof spec.maximum !== 'number') return 'skip';
      return (context.value as number) > spec.maximum
        ? { error: `${context.path} 应 <= ${spec.maximum}，实际为 ${context.value as number}` }
        : 'skip';
    },
  },
  {
    id: 'min-length',
    description: '字符串长度不得小于 minLength',
    evaluate: (context) => {
      const spec = specOf(context);
      if (actualOf(context) !== 'string') return 'skip';
      if (typeof spec.minLength !== 'number') return 'skip';
      return (context.value as string).length < spec.minLength
        ? { error: `${context.path} 长度应 >= ${spec.minLength}` }
        : 'skip';
    },
  },
  {
    id: 'max-length',
    description: '字符串长度不得大于 maxLength',
    evaluate: (context) => {
      const spec = specOf(context);
      if (actualOf(context) !== 'string') return 'skip';
      if (typeof spec.maxLength !== 'number') return 'skip';
      return (context.value as string).length > spec.maxLength
        ? { error: `${context.path} 长度应 <= ${spec.maxLength}` }
        : 'skip';
    },
  },
  {
    id: 'pattern-valid',
    description: 'pattern 必须是合法正则',
    evaluate: (context) => {
      const spec = specOf(context);
      if (actualOf(context) !== 'string' || typeof spec.pattern !== 'string') return 'skip';
      try {
        new RegExp(spec.pattern);
        return 'skip';
      } catch {
        return { error: `${context.path} 的 pattern 不是合法正则：${spec.pattern}` };
      }
    },
  },
  {
    id: 'pattern-match',
    description: '字符串必须匹配 pattern',
    evaluate: (context) => {
      const spec = specOf(context);
      if (actualOf(context) !== 'string' || typeof spec.pattern !== 'string') return 'skip';
      // pattern-valid 已在前一条规则保证可编译。
      const regex = new RegExp(spec.pattern);
      return regex.test(context.value as string)
        ? 'skip'
        : { error: `${context.path} 不匹配 pattern：${spec.pattern}` };
    },
  },
  {
    id: 'min-items',
    description: '数组元素数不得少于 minItems',
    evaluate: (context) => {
      const spec = specOf(context);
      if (actualOf(context) !== 'array') return 'skip';
      if (typeof spec.minItems !== 'number') return 'skip';
      return (context.value as unknown[]).length < spec.minItems
        ? { error: `${context.path} 元素数应 >= ${spec.minItems}，实际为 ${(context.value as unknown[]).length}` }
        : 'skip';
    },
  },
  {
    id: 'max-items',
    description: '数组元素数不得多于 maxItems',
    evaluate: (context) => {
      const spec = specOf(context);
      if (actualOf(context) !== 'array') return 'skip';
      if (typeof spec.maxItems !== 'number') return 'skip';
      return (context.value as unknown[]).length > spec.maxItems
        ? { error: `${context.path} 元素数应 <= ${spec.maxItems}，实际为 ${(context.value as unknown[]).length}` }
        : 'skip';
    },
  },
  {
    id: 'unique-items',
    description: 'uniqueItems:true 时数组元素不得重复',
    evaluate: (context) => {
      if (specOf(context).uniqueItems !== true || actualOf(context) !== 'array') return 'skip';
      const seen = new Set<string>();
      for (const item of context.value as unknown[]) {
        let key: string;
        try {
          key = JSON.stringify(item) ?? String(item);
        } catch {
          key = String(item);
        }
        if (seen.has(key)) return { error: `${context.path} 存在重复元素` };
        seen.add(key);
      }
      return 'skip';
    },
  },
  {
    id: 'items',
    description: '数组元素逐个匹配 items schema',
    evaluate: (context) => {
      const spec = specOf(context);
      if (spec.items === undefined || actualOf(context) !== 'array') return 'skip';
      for (const [index, item] of (context.value as unknown[]).entries()) {
        const error = schemaError(item, spec.items, `${context.path}[${index}]`);
        if (error) return { error };
      }
      return 'skip';
    },
  },
  {
    id: 'required-shape',
    description: 'required 必须是字符串数组',
    evaluate: (context) => {
      const spec = specOf(context);
      if (actualOf(context) !== 'object' || spec.required === undefined) return 'skip';
      return Array.isArray(spec.required)
        ? 'skip'
        : { error: `${context.path} 的 required 必须是数组` };
    },
  },
  {
    id: 'required-missing',
    description: '对象必须包含 required 中的每个字段',
    evaluate: (context) => {
      const spec = specOf(context);
      if (actualOf(context) !== 'object' || !Array.isArray(spec.required)) return 'skip';
      const object = context.value as Record<string, unknown>;
      for (const key of spec.required) {
        if (typeof key === 'string' && !Object.hasOwn(object, key)) {
          return { error: `${context.path} 缺少必填字段 ${key}` };
        }
      }
      return 'skip';
    },
  },
  {
    id: 'properties-shape',
    description: 'properties 必须是对象',
    evaluate: (context) => {
      const spec = specOf(context);
      if (actualOf(context) !== 'object' || spec.properties === undefined) return 'skip';
      return typeof spec.properties !== 'object' || spec.properties === null
        ? { error: `${context.path} 的 properties 必须是对象` }
        : 'skip';
    },
  },
  {
    id: 'properties',
    description: '对象字段逐个匹配 properties schema',
    evaluate: (context) => {
      const spec = specOf(context);
      if (actualOf(context) !== 'object' || typeof spec.properties !== 'object' || spec.properties === null) {
        return 'skip';
      }
      const object = context.value as Record<string, unknown>;
      for (const [key, childSchema] of Object.entries(spec.properties as Record<string, unknown>)) {
        if (!Object.hasOwn(object, key)) continue;
        const error = schemaError(object[key], childSchema, `${context.path}.${key}`);
        if (error) return { error };
      }
      return 'skip';
    },
  },
];

/**
 * 显式判定表：每条规则都有稳定 ID，测试必须逐条触发。
 * 表顺序即判定顺序；没有 `default` 兜底分支。
 */
export const SCHEMA_RULES: readonly SchemaRule[] = Object.freeze(RULES);

export interface SchemaRuleTrace {
  error: string | null;
  /** 命中的规则 ID；全部 skip 时为 null（不存在 default 黑洞）。 */
  ruleId: string | null;
}

export function applySchemaRules(value: unknown, schema: unknown, path = '$'): SchemaRuleTrace {
  const context: SchemaRuleContext = { value, schema, path };
  for (const rule of SCHEMA_RULES) {
    const outcome = rule.evaluate(context);
    if (outcome === 'skip') continue;
    if (outcome === 'ok') return { error: null, ruleId: rule.id };
    return { error: outcome.error, ruleId: rule.id };
  }
  return { error: null, ruleId: null };
}

export function schemaError(value: unknown, schema: unknown, path: string): string | null {
  return applySchemaRules(value, schema, path).error;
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
