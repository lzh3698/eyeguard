import { spawn, type ChildProcess } from 'node:child_process';
import { createWriteStream, type WriteStream } from 'node:fs';
import path from 'node:path';
import type { Config } from '../types.js';
import { ensureDir } from '../util.js';

export interface ServerHandle {
  logPath: string;
  stop(): Promise<void>;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function probe(url: string): Promise<boolean> {
  try {
    await fetch(url, { signal: AbortSignal.timeout(1500) });
    return true;
  } catch {
    return false;
  }
}

export async function startProjectServer(config: Config, runDir: string): Promise<ServerHandle | null> {
  if (!config.startCommand) return null;

  const logDir = path.join(runDir, 'logs');
  await ensureDir(logDir);
  const logPath = path.join(logDir, 'start-command.log');
  const logStream: WriteStream = createWriteStream(logPath, { flags: 'a' });

  const nodeDir = path.dirname(process.execPath);
  const env = {
    ...process.env,
    PATH: `${nodeDir}${path.delimiter}${process.env.PATH ?? ''}`,
  };

  let child: ChildProcess;
  try {
    child = spawn(config.startCommand, {
      cwd: config.configDir,
      env,
      shell: true,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (error) {
    logStream.end();
    throw new Error(`启动命令执行失败：${(error as Error).message}`);
  }

  let exited = false;
  let exitInfo = '';
  let tail = '';
  const keepTail = (chunk: Buffer): void => {
    tail = (tail + chunk.toString()).slice(-4000);
  };
  child.stdout?.on('data', (chunk: Buffer) => {
    logStream.write(chunk);
    keepTail(chunk);
  });
  child.stderr?.on('data', (chunk: Buffer) => {
    logStream.write(chunk);
    keepTail(chunk);
  });
  child.on('exit', (code, signal) => {
    exited = true;
    exitInfo = `启动命令已退出（code=${code ?? 'null'}, signal=${signal ?? 'null'}）`;
  });
  const spawnError = new Promise<Error>((resolve) => {
    child.on('error', (error) => resolve(error));
  });

  const deadline = Date.now() + config.readyWaitMs;
  const readyUrl = config.type === 'api'
    ? (config.api.baseUrl ?? config.baseUrl)
    : config.baseUrl;
  const isHttp = /^https?:/i.test(readyUrl);
  while (Date.now() <= deadline) {
    if (exited) {
      logStream.end();
      throw new Error(`${exitInfo}\n${tail}`.trim());
    }
    if (!isHttp) {
      await delay(Math.max(0, deadline - Date.now()));
      if (exited) {
        logStream.end();
        throw new Error(`${exitInfo}\n${tail}`.trim());
      }
      return {
        logPath,
        stop: async () => {
          await stopChild(child, exited);
          logStream.end();
        },
      };
    }
    if (await probe(readyUrl)) {
      return {
        logPath,
        stop: async () => {
          await stopChild(child, exited);
          logStream.end();
        },
      };
    }
    const spawnFailure = await Promise.race([spawnError, delay(250).then(() => null)]);
    if (spawnFailure) {
      logStream.end();
      throw new Error(`启动命令无法执行：${spawnFailure.message}`);
    }
  }

  if (exited) {
    logStream.end();
    throw new Error(`${exitInfo}\n${tail}`.trim());
  }

  await stopChild(child, exited);
  logStream.end();
  throw new Error(`等待 ${readyUrl} 就绪超时（${config.readyWaitMs}ms）\n${tail}`.trim());
}

async function stopChild(child: ChildProcess, exited: boolean): Promise<void> {
  if (exited || child.pid === undefined) return;
  if (process.platform === 'win32') {
    await new Promise<void>((resolve) => {
      const killer = spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], {
        stdio: 'ignore',
        windowsHide: true,
      });
      const timer = setTimeout(() => {
        resolve();
      }, 4000);
      killer.on('exit', () => {
        clearTimeout(timer);
        resolve();
      });
      killer.on('error', () => {
        clearTimeout(timer);
        resolve();
      });
    });
    return;
  }
  child.kill('SIGTERM');
  await delay(800);
  if (!exited) child.kill('SIGKILL');
}
