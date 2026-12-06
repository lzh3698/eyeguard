import { spawn, type ChildProcess } from 'node:child_process';
import { createWriteStream, type WriteStream } from 'node:fs';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import type { Config } from '../types.js';
import { ensureDir } from '../util.js';
import { redactText } from '../security/redact.js';
import { buildSandboxInvocation, stopSandbox, type SandboxInvocation } from '../security/sandbox.js';

export interface ServerHandle {
  logPath: string;
  stop(): Promise<void>;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function probe(url: string, securityEnabled: boolean): Promise<boolean> {
  try {
    await fetch(url, { signal: AbortSignal.timeout(1500), redirect: securityEnabled ? 'error' : 'follow' });
    return true;
  } catch {
    return false;
  }
}

export async function startProjectServer(config: Config, runDir: string): Promise<ServerHandle | null> {
  if (!config.startCommand) return null;

  const nodeDir = path.dirname(process.execPath);
  const readyUrl = config.type === 'api'
    ? (config.api.baseUrl ?? config.baseUrl)
    : config.baseUrl;
  const isHttp = /^https?:/i.test(readyUrl);
  if (config.security.enabled && config.security.sandbox.mode !== 'host'
    && config.security.sandbox.network === 'none' && isHttp) {
    throw new Error('安全沙箱 network:none 无法启动 HTTP 服务；请显式配置 network:bridge 后重试');
  }
  const logDir = path.join(runDir, 'logs');
  await ensureDir(logDir);
  const logPath = path.join(logDir, 'start-command.log');
  const logStream: WriteStream = createWriteStream(logPath, { flags: 'a' });
  const logChunks: Buffer[] = [];
  let logBytes = 0;
  let logTruncated = false;
  const captureLog = (chunk: Buffer): void => {
    if (logBytes >= 1024 * 1024) {
      logTruncated = true;
      return;
    }
    const remaining = 1024 * 1024 - logBytes;
    const piece = chunk.byteLength > remaining ? chunk.subarray(0, remaining) : chunk;
    logChunks.push(Buffer.from(piece));
    logBytes += piece.byteLength;
    if (piece.byteLength < chunk.byteLength) logTruncated = true;
  };
  const redactedLog = (): string => redactText([
    Buffer.concat(logChunks).toString('utf8'),
    logTruncated ? '\n[日志超过 1MiB，已截断]\n' : '',
  ].join(''));
  const logTail = (): string => redactedLog().slice(-4000);

  let child: ChildProcess;
  let sandbox: SandboxInvocation | undefined;
  const cleanup = async (): Promise<void> => {
    if (sandbox) await stopSandbox(sandbox);
    await new Promise<void>((resolve) => {
      logStream.once('finish', resolve);
      logStream.once('error', resolve);
      logStream.end(redactedLog());
    });
  };
  const targetPort = isHttp
    ? Number(new URL(readyUrl).port || (new URL(readyUrl).protocol === 'https:' ? 443 : 80))
    : undefined;
  try {
    const env = Object.fromEntries(Object.entries({ ...process.env, PATH: `${nodeDir}${path.delimiter}${process.env.PATH ?? ''}` })
      .filter((entry): entry is [string, string] => typeof entry[1] === 'string'));
    sandbox = config.security.enabled
      ? buildSandboxInvocation(config, config.startCommand, {
        cwd: config.configDir,
        env: {},
        ...(targetPort && config.security.sandbox.mode !== 'host' && config.security.sandbox.network !== 'host'
          ? { ports: [targetPort] }
          : {}),
        containerName: `eyeguard-${randomBytes(6).toString('hex')}`,
      })
      : undefined;
    child = sandbox
      ? spawn(sandbox.command, sandbox.args, {
        cwd: sandbox.cwd,
        env: sandbox.env,
        shell: sandbox.shell,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      : spawn(config.startCommand, {
        cwd: config.configDir,
        env,
        shell: true,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
  } catch (error) {
    await cleanup();
    throw new Error(`启动命令执行失败：${redactText((error as Error).message)}`);
  }

  let exited = false;
  let exitInfo = '';
  child.stdout?.on('data', captureLog);
  child.stderr?.on('data', captureLog);
  child.on('exit', (code, signal) => {
    exited = true;
    exitInfo = `启动命令已退出（code=${code ?? 'null'}, signal=${signal ?? 'null'}）`;
  });
  const spawnError = new Promise<Error>((resolve) => {
    child.on('error', (error) => resolve(error));
  });

  const deadline = Date.now() + config.readyWaitMs;
  while (Date.now() <= deadline) {
    if (exited) {
      await cleanup();
      throw new Error(`${exitInfo}\n${logTail()}`.trim());
    }
    if (!isHttp) {
      const spawnFailure = await Promise.race([
        spawnError,
        delay(Math.max(0, deadline - Date.now())).then(() => null),
      ]);
      if (spawnFailure) {
        await cleanup();
        throw new Error(`启动命令无法执行：${redactText(spawnFailure.message)}`);
      }
      if (exited) {
        await cleanup();
        throw new Error(`${exitInfo}\n${logTail()}`.trim());
      }
      return {
        logPath,
        stop: async () => {
          await stopChild(child, exited);
          await cleanup();
        },
      };
    }
    if (await probe(readyUrl, config.security.enabled)) {
      return {
        logPath,
        stop: async () => {
          await stopChild(child, exited);
          await cleanup();
        },
      };
    }
    const spawnFailure = await Promise.race([spawnError, delay(250).then(() => null)]);
    if (spawnFailure) {
      await cleanup();
      throw new Error(`启动命令无法执行：${redactText(spawnFailure.message)}`);
    }
  }

  if (exited) {
    await cleanup();
    throw new Error(`${exitInfo}\n${logTail()}`.trim());
  }

  await stopChild(child, exited);
  await cleanup();
  throw new Error(`等待 ${readyUrl} 就绪超时（${config.readyWaitMs}ms）\n${logTail()}`.trim());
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
