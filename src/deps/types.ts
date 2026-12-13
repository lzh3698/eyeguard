// 统一依赖注入契约（D-103）：默认实现见 default.ts，测试假实现见 fake.ts。
// 业务模块只依赖本接口，不直接 import node:fs / node:child_process。
import type * as fsp from 'node:fs/promises';
import type { createWriteStream, constants } from 'node:fs';
import type { spawn } from 'node:child_process';

export interface FsDeps {
  readFile: typeof fsp.readFile;
  writeFile: typeof fsp.writeFile;
  stat: typeof fsp.stat;
  unlink: typeof fsp.unlink;
  mkdir: typeof fsp.mkdir;
  rename: typeof fsp.rename;
  rm: typeof fsp.rm;
  copyFile: typeof fsp.copyFile;
  access: typeof fsp.access;
  readdir: typeof fsp.readdir;
  realpath: typeof fsp.realpath;
  createWriteStream: typeof createWriteStream;
  constants: typeof constants;
}

export interface ClockDeps {
  now(): number;
  sleep(ms: number): Promise<void>;
}

export interface RandomDeps {
  bytes(size: number): Buffer;
  uuid(): string;
}

export interface NetDeps {
  fetch: typeof fetch;
}

export interface Deps {
  fs: FsDeps;
  clock: ClockDeps;
  random: RandomDeps;
  spawn: typeof spawn;
  net: NetDeps;
}

/** spawn 返回的子进程类型；业务模块用它替代直接 import node:child_process。 */
export type SpawnedChild = ReturnType<typeof spawn>;

/** fs.createWriteStream 返回的写流类型。 */
export type WriteStreamDep = ReturnType<FsDeps['createWriteStream']>;
