// 默认依赖实现（D-103）：唯一允许直接 import Node 内建模块的 deps 文件之一。
import { spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { constants, createWriteStream } from 'node:fs';
import * as fsp from 'node:fs/promises';
import type { Deps } from './types.js';

export const defaultDeps: Deps = {
  fs: {
    readFile: fsp.readFile,
    writeFile: fsp.writeFile,
    stat: fsp.stat,
    unlink: fsp.unlink,
    mkdir: fsp.mkdir,
    rename: fsp.rename,
    rm: fsp.rm,
    copyFile: fsp.copyFile,
    access: fsp.access,
    readdir: fsp.readdir,
    realpath: fsp.realpath,
    createWriteStream,
    constants,
  },
  clock: {
    now: () => Date.now(),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  },
  random: {
    bytes: (size) => randomBytes(size),
    uuid: () => randomUUID(),
  },
  spawn,
  net: {
    fetch: ((...args: Parameters<typeof fetch>) => fetch(...args)) as typeof fetch,
  },
};
