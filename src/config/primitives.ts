// 标量校验原语：ConfigError、类型守卫与通用字段断言（不含任何配置段语义）。
import { safeSegment } from '../util.js';

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigError';
  }
}

/**
 * 场景名到产物目录的归一化键。除了 safeSegment 的字符替换，还要按文件系统语义折叠：
 * Windows/macOS 默认大小写不敏感，Windows 还会忽略目录名末尾的点和空格。
 * 否则「Home」「home」在 Windows 上会写同一个 scenes/home 目录，截图/基线互相覆盖。
 */
export function sceneDirectoryKey(name: string): string {
  const segment = safeSegment(name);
  if (process.platform === 'win32') return segment.toLowerCase().replace(/[. ]+$/, '');
  if (process.platform === 'darwin') return segment.toLowerCase();
  return segment;
}

export type Dict = Record<string, unknown>;

export function isObject(value: unknown): value is Dict {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function asObject(value: unknown, label: string): Dict {
  if (!isObject(value)) throw new ConfigError(`${label} 必须是对象`);
  return value;
}

export function asString(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new ConfigError(`${label} 必须是非空字符串`);
  }
  return value.trim();
}

export function optionalString(value: unknown, label: string): string | undefined {
  if (value === undefined || value === null) return undefined;
  return asString(value, label);
}

export function asNumber(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new ConfigError(`${label} 必须是数字`);
  }
  return value;
}

export function asInt(value: unknown, label: string, min: number, max: number): number {
  const n = asNumber(value, label);
  if (!Number.isInteger(n) || n < min || n > max) {
    throw new ConfigError(`${label} 必须是 ${min}~${max} 之间的整数`);
  }
  return n;
}

export function asFloatRange(value: unknown, label: string, min: number, max: number): number {
  const n = asNumber(value, label);
  if (n < min || n > max) {
    throw new ConfigError(`${label} 必须在 ${min}~${max} 之间`);
  }
  return n;
}

export function asBool(value: unknown, label: string): boolean {
  if (typeof value !== 'boolean') throw new ConfigError(`${label} 必须是 true 或 false`);
  return value;
}

export function asStringArray(value: unknown, label: string): string[] {
  if (!Array.isArray(value)) throw new ConfigError(`${label} 必须是字符串数组`);
  return value.map((item, i) => asString(item, `${label}[${i}]`));
}

export function parseStringMap(value: unknown, label: string): Record<string, string> {
  if (value === undefined || value === null) return {};
  const obj = asObject(value, label);
  const result: Record<string, string> = {};
  for (const [key, item] of Object.entries(obj)) {
    if (typeof item !== 'string') throw new ConfigError(`${label}.${key} 必须是字符串`);
    result[key] = item;
  }
  return result;
}

export function optionalRawString(value: unknown, label: string): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') throw new ConfigError(`${label} 必须是字符串`);
  return value;
}

export function assertHttpUrl(value: string | undefined, label: string): void {
  if (value === undefined) return;
  try {
    const parsed = new URL(value);
    if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('protocol');
  } catch {
    throw new ConfigError(`${label} 必须是合法的 http(s) URL`);
  }
}
