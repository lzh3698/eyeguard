// 测试用假依赖（D-103）：与 default.ts 分离，业务代码永远不 import 本文件。
import { defaultDeps } from './default.js';
import type { Deps } from './types.js';

export interface FakeDepsOptions {
  /** 内存文件：路径 → 内容。未指定的路径读取会抛 ENOENT。 */
  files?: Record<string, string | Buffer>;
  /** 固定时钟（毫秒）。每次 now() 返回同一值，便于断言时间字段。 */
  now?: number;
  /** 固定随机源，按顺序消费；用尽后回退到 0。 */
  randomBytes?: number[][];
  /** 逐项覆盖任意依赖。 */
  overrides?: Partial<Deps>;
}

export interface FakeDeps extends Deps {
  /** 读取内存文件内容（便于断言）。 */
  read(path: string): string | undefined;
  /** 写入记录：路径 → 内容。 */
  written: Map<string, string | Buffer>;
}

/** 构造内存文件系统假实现；未覆盖的操作沿用默认实现。 */
export function createFakeDeps(options: FakeDepsOptions = {}): FakeDeps {
  const files = new Map(Object.entries(options.files ?? {}));
  const written = new Map<string, string | Buffer>();
  const bytesQueue = [...(options.randomBytes ?? [])];
  const now = options.now ?? 1_700_000_000_000;

  const deps: FakeDeps = {
    ...defaultDeps,
    clock: {
      now: () => now,
      sleep: async () => undefined,
    },
    random: {
      bytes: (size) => {
        const next = bytesQueue.shift();
        if (next) return Buffer.from(next.slice(0, size));
        return Buffer.alloc(size);
      },
      uuid: () => '00000000-0000-4000-8000-000000000000',
    },
    fs: {
      ...defaultDeps.fs,
      readFile: (async (target: unknown) => {
        const key = String(target);
        const value = files.get(key);
        if (value === undefined) {
          const error = new Error(`ENOENT: no such file or directory, open '${key}'`) as NodeJS.ErrnoException;
          error.code = 'ENOENT';
          throw error;
        }
        return typeof value === 'string' ? value : Buffer.from(value);
      }) as typeof defaultDeps.fs.readFile,
      writeFile: (async (target: unknown, data: string | Buffer) => {
        const key = String(target);
        files.set(key, data);
        written.set(key, data);
      }) as typeof defaultDeps.fs.writeFile,
      stat: (async (target: unknown) => {
        const key = String(target);
        if (!files.has(key)) {
          const error = new Error(`ENOENT: no such file or directory, stat '${key}'`) as NodeJS.ErrnoException;
          error.code = 'ENOENT';
          throw error;
        }
        const size = Buffer.byteLength(String(files.get(key)));
        return { size, isFile: () => true, isDirectory: () => false } as Awaited<ReturnType<typeof defaultDeps.fs.stat>>;
      }) as typeof defaultDeps.fs.stat,
    },
    read: (path) => {
      const value = files.get(path);
      if (value === undefined) return undefined;
      return typeof value === 'string' ? value : value.toString('utf8');
    },
    written,
    ...(options.overrides ?? {}),
  };
  return deps;
}
