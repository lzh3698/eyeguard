import path from 'node:path';
import { getDeps } from '../deps/index.js';
import type { SpawnedChild, WriteStreamDep } from '../deps/index.js';
import type { Config } from '../types.js';
import { ensureDir } from '../util.js';
import { redactText } from '../security/redact.js';
import { buildSandboxInvocation, stopSandbox, type SandboxInvocation } from '../security/sandbox.js';

export interface ServerHandle {
  logPath: string;
  stop(): Promise<void>;
}

function delay(ms: number): Promise<void> {
  return getDeps().clock.sleep(ms);
}

async function probe(url: string, securityEnabled: boolean): Promise<boolean> {
  try {
    const response = await getDeps().net.fetch(url, {
      signal: AbortSignal.timeout(1500),
      redirect: securityEnabled ? 'error' : 'follow',
    });
    // 5xx 通常是开发服务器尚未编译完成或启动失败的中间态，不能当成“已就绪”。
    await response.body?.cancel().catch(() => undefined);
    return response.status < 500;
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
  const logStream: WriteStreamDep = getDeps().fs.createWriteStream(logPath, { flags: 'a' });
  // 写流错误（EACCES/ENOSPC/路径被删）必须有监听器，否则会以未捕获 error 事件让进程崩溃。
  let logStreamError: string | undefined;
  logStream.on('error', (error) => {
    logStreamError = (error as Error).message;
  });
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
  const logTail = (): string => {
    const text = redactedLog();
    return `${text}${logStreamError ? `\n[日志写入失败：${logStreamError}]` : ''}`.slice(-4000);
  };

  let child: SpawnedChild;
  let sandbox: SandboxInvocation | undefined;
  // stop() 与错误清理路径都可能调用 cleanup；必须 memoize 且保证日志流只 end 一次，
  // 否则第二次等待 'finish' 会永远不 resolve（ServerHandle.stop 卡死）。
  let cleanupPromise: Promise<void> | undefined;
  const cleanup = (): Promise<void> => {
    cleanupPromise ??= (async () => {
      try {
        if (sandbox) await stopSandbox(sandbox);
      } catch {
        // 容器清理失败不覆盖原始错误；运行结果里已有日志可用于排查
      } finally {
        // 写流可能在 cleanup 之前就已失败（文件只读、磁盘满、路径被删），此时
        // destroyed=true 且不会再发 finish/error；继续等 'finish' 会让 stop() 永久挂起。
        if (logStreamError || logStream.destroyed || logStream.writableFinished) {
          if (logStreamError && !logStream.destroyed) {
            try {
              logStream.destroy();
            } catch {
              // 已经销毁
            }
          }
        } else {
          await new Promise<void>((resolve) => {
            const done = (): void => resolve();
            logStream.once('finish', done);
            logStream.once('error', done);
            logStream.once('close', done);
            try {
              logStream.end(redactedLog());
            } catch {
              resolve();
            }
          });
        }
      }
    })();
    return cleanupPromise;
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
        containerName: `eyeguard-${getDeps().random.bytes(6).toString('hex')}`,
      })
      : undefined;
    child = sandbox
      ? getDeps().spawn(sandbox.command, sandbox.args, {
        cwd: sandbox.cwd,
        env: sandbox.env,
        shell: sandbox.shell,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      : getDeps().spawn(config.startCommand, {
        cwd: config.configDir,
        env,
        shell: true,
        // POSIX 下建立独立进程组，停止时才能连同 shell 派生的 npm/node 一起清理；
        // Windows 走 taskkill /T，未设置 detached 不影响既有行为。
        detached: process.platform !== 'win32',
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
  let spawnErrorValue: Error | undefined;
  const spawnError = new Promise<Error>((resolve) => {
    child.on('error', (error) => {
      spawnErrorValue = error;
      resolve(error);
    });
  });

  const deadline = getDeps().clock.now() + config.readyWaitMs;
  if (!isHttp) {
    // 非 HTTP 适配器没有可探测的地址：按 ready_wait_ms 留出就绪窗口（默认 5s），
    // 期间一旦 spawn 失败或进程退出立即报错。不能用固定 250ms 猜测“已就绪”：
    // 设备模拟器/TCP 服务尚未监听时，后续帧会以 ECONNREFUSED 失败。
    while (getDeps().clock.now() < deadline) {
      if (spawnErrorValue) {
        await cleanup();
        throw new Error(`启动命令无法执行：${redactText(spawnErrorValue.message)}`);
      }
      if (exited) {
        await cleanup();
        throw new Error(`${exitInfo}\n${logTail()}`.trim());
      }
      await delay(Math.min(250, Math.max(1, deadline - getDeps().clock.now())));
    }
    if (spawnErrorValue) {
      await cleanup();
      throw new Error(`启动命令无法执行：${redactText(spawnErrorValue.message)}`);
    }
    if (exited) {
      await cleanup();
      throw new Error(`${exitInfo}\n${logTail()}`.trim());
    }
    return {
      logPath,
      stop: async () => {
        await stopChild(child);
        await cleanup();
      },
    };
  }
  while (getDeps().clock.now() <= deadline) {
    if (exited) {
      await cleanup();
      throw new Error(`${exitInfo}\n${logTail()}`.trim());
    }
    if (await probe(readyUrl, config.security.enabled)) {
      return {
        logPath,
        stop: async () => {
          await stopChild(child);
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

  await stopChild(child);
  await cleanup();
  throw new Error(`等待 ${readyUrl} 就绪超时（${config.readyWaitMs}ms）\n${logTail()}`.trim());
}

function processAlive(child: SpawnedChild): boolean {
  return child.exitCode === null && child.signalCode === null;
}

async function stopChild(child: SpawnedChild): Promise<void> {
  if (child.pid === undefined || !processAlive(child)) return;
  if (process.platform === 'win32') {
    await new Promise<void>((resolve) => {
      const killer = getDeps().spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], {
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
  // 先用进程组信号（spawn 时 detached=true），再回退到单进程信号。
  const signalGroup = (signal: NodeJS.Signals): boolean => {
    try {
      process.kill(-child.pid!, signal);
      return true;
    } catch {
      return false;
    }
  };
  if (!signalGroup('SIGTERM')) child.kill('SIGTERM');
  await delay(800);
  if (processAlive(child)) {
    if (!signalGroup('SIGKILL')) child.kill('SIGKILL');
  }
}
