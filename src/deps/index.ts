// 依赖注入入口（D-103）。生产代码用 getDeps()；测试用 withDeps()/setDeps() 注入假实现。
import { defaultDeps } from './default.js';
import type { Deps } from './types.js';

export type { ClockDeps, Deps, FsDeps, NetDeps, RandomDeps, SpawnedChild, WriteStreamDep } from './types.js';
export { defaultDeps } from './default.js';

let current: Deps = defaultDeps;

/** 当前依赖。业务模块在调用点读取，避免把 deps 透传到每一层。 */
export function getDeps(): Deps {
  return current;
}

/**
 * 合并式替换依赖，返回恢复函数。
 * 注意：进程级单例，测试结束必须调用恢复函数（withDeps 会自动恢复）。
 */
export function setDeps(patch: Partial<Deps>): () => void {
  const previous = current;
  current = { ...current, ...patch };
  return () => {
    current = previous;
  };
}

/** 在给定依赖下执行 fn，结束后自动恢复，即使抛错。 */
export async function withDeps<T>(patch: Partial<Deps>, fn: () => Promise<T> | T): Promise<T> {
  const restore = setDeps(patch);
  try {
    return await fn();
  } finally {
    restore();
  }
}
