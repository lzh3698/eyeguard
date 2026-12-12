import { createHash, randomBytes } from 'node:crypto';
import { readFileSync, realpathSync } from 'node:fs';
import { lstat, readdir, realpath } from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import type { CliExecAction, CliExecRecord, Config } from '../types.js';
import {
  ensureDir,
  isPathInside,
  nowIso,
  relativeTo,
  resolveProjectPath,
  safeSegment,
  sha256File,
  toPosix,
  truncate,
  writeJson,
} from '../util.js';

import { redactObject, redactText } from '../security/redact.js';
import { buildSandboxInvocation, stopSandbox, type SandboxInvocation } from '../security/sandbox.js';

const MAX_WATCH_FILES = 2000;
const MAX_HASH_BYTES = 5 * 1024 * 1024;
const MAX_OUTPUT_BYTES = 256 * 1024;
const PREVIEW_CHARS = 600;

export interface CliExecOutcome {
  record: CliExecRecord;
  stdout: string;
  stderr: string;
}

interface HashBudget {
  count: number;
}

async function hashEntry(
  abs: string,
  rel: string,
  out: Map<string, string>,
  budget: HashBudget,
): Promise<void> {
  if (budget.count >= MAX_WATCH_FILES) return;
  let info;
  try {
    info = await lstat(abs);
  } catch {
    return;
  }
  if (info.isDirectory()) {
    const base = path.basename(abs);
    if (base === 'node_modules' || base === '.git') return;
    let entries;
    try {
      entries = await readdir(abs, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const childRel = rel === '.' ? entry.name : `${rel}/${entry.name}`;
      await hashEntry(path.join(abs, entry.name), childRel, out, budget);
    }
    return;
  }
  if (!info.isFile()) return;
  budget.count += 1;
  if (info.size > MAX_HASH_BYTES) {
    out.set(rel, `meta:${info.size}:${Math.floor(info.mtimeMs)}`);
    return;
  }
  try {
    out.set(rel, await sha256File(abs));
  } catch {
    out.set(rel, `unreadable:${info.size}`);
  }
}

export async function hashWatchFiles(config: Config): Promise<Map<string, string>> {
  const result = new Map<string, string>();
  const budget: HashBudget = { count: 0 };
  if (config.cli.watchFiles.length === 0) return result;
  // rel 基准须与 resolveProjectPath 返回的规范拼写一致，否则短拼写 TEMP 下键会带出路径前缀
  const canonicalRoot = await realpath(config.configDir);
  for (const entry of config.cli.watchFiles) {
    const abs = path.resolve(config.configDir, entry);
    if (!isPathInside(config.configDir, abs)) throw new Error(`CLI 监听文件越出项目目录：${entry}`);
    let resolved: string;
    try {
      resolved = await resolveProjectPath(config.configDir, entry);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue;
      throw error;
    }
    const rel = toPosix(path.relative(canonicalRoot, resolved)) || '.';
    await hashEntry(resolved, rel, result, budget);
  }
  return result;
}

function diffFiles(before: Map<string, string>, after: Map<string, string>): string[] {
  const changed = new Set<string>();
  for (const [key, hash] of after) {
    if (before.get(key) !== hash) changed.add(key);
  }
  for (const key of before.keys()) {
    if (!after.has(key)) changed.add(key);
  }
  return [...changed].sort();
}

export function killProcessTree(pid: number | undefined): void {
  if (!pid) return;
  if (process.platform === 'win32') {
    spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
      .on('error', () => undefined);
    return;
  }
  // 子进程以 detached 启动后是进程组组长；只 kill 组长会留下孙进程继续占用端口/文件。
  try {
    process.kill(-pid, 'SIGKILL');
  } catch {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // 进程已经退出
    }
  }
}

export function collectOutputStream(
  stream: NodeJS.ReadableStream | null,
  finish: (text: string, truncated: boolean) => void,
): void {
  if (!stream) {
    finish('', false);
    return;
  }
  const chunks: Buffer[] = [];
  let bytes = 0;
  let truncated = false;
  let settled = false;
  const finishOnce = (): void => {
    if (settled) return;
    settled = true;
    finish(Buffer.concat(chunks).toString('utf8'), truncated);
  };
  stream.on('data', (chunk: Buffer) => {
    if (bytes >= MAX_OUTPUT_BYTES) {
      truncated = true;
      return;
    }
    const remaining = MAX_OUTPUT_BYTES - bytes;
    const piece = chunk.byteLength > remaining ? chunk.subarray(0, remaining) : chunk;
    chunks.push(piece);
    bytes += piece.byteLength;
    if (piece.byteLength < chunk.byteLength) truncated = true;
  });
  stream.on('end', finishOnce);
  // 管道错误（子进程被强杀、句柄失效）如果没有监听器会让整个审查进程崩溃；
  // 同时把输出标记为截断，避免报告把“读失败”当成“命令没有输出”。
  stream.on('error', () => {
    truncated = true;
    finishOnce();
  });
  stream.on('close', finishOnce);
}

export function describeCliExec(action: CliExecAction): string {
  return `exec ${action.command}`;
}

export async function executeCliCommand(
  config: Config,
  action: CliExecAction,
  options: { sceneName: string; sceneDir: string; runDir: string; index: number; beforeFiles: Map<string, string> },
): Promise<{ outcome: CliExecOutcome; afterFiles: Map<string, string> }> {
  const name = safeSegment(action.name ?? `exec-${options.index}`);
  const cwd = await resolveProjectPath(config.configDir, action.cwd ?? config.cli.cwd ?? '.', 'CLI 工作目录');
  const timeoutMs = action.timeoutMs ?? config.cli.timeoutMs;
  const started = Date.now();
  const artifactAbs = path.join(
    options.sceneDir,
    'execs',
    `${String(options.index).padStart(2, '0')}-${name}.json`,
  );
  await ensureDir(path.dirname(artifactAbs));
  const capturedAt = nowIso();

  const env = Object.fromEntries(Object.entries({
    ...(config.security.enabled ? {} : process.env),
    ...config.cli.env,
    ...(action.env ?? {}),
  }).filter((entry): entry is [string, string] => typeof entry[1] === 'string'));
  let sandbox: SandboxInvocation | undefined;
  try {
    sandbox = config.security.enabled
      ? buildSandboxInvocation(config, action.command, {
        cwd,
        env,
        containerName: `eyeguard-cli-${randomBytes(6).toString('hex')}`,
      })
      : undefined;
  } catch (error) {
    throw new Error(`CLI 安全执行初始化失败：${redactText((error as Error).message)}`);
  }
  const child = sandbox
    ? spawn(sandbox.command, sandbox.args, {
      cwd: sandbox.cwd,
      env: sandbox.env,
      shell: sandbox.shell,
      windowsHide: true,
      // POSIX 下 detached 让子进程成为进程组组长，超时才能整组清理。
      detached: process.platform !== 'win32',
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    : spawn(action.command, {
      cwd,
      env,
      shell: true,
      windowsHide: true,
      detached: process.platform !== 'win32',
      stdio: ['ignore', 'pipe', 'pipe'],
    });

  let stdout = '';
  let stderr = '';
  let stdoutTruncated = false;
  let stderrTruncated = false;
  collectOutputStream(child.stdout, (text, truncated) => {
    stdout = text;
    stdoutTruncated = truncated;
  });
  collectOutputStream(child.stderr, (text, truncated) => {
    stderr = text;
    stderrTruncated = truncated;
  });

  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    killProcessTree(child.pid);
  }, timeoutMs);

  const closed = await new Promise<{ code: number | null; signal: NodeJS.Signals | null; error?: Error }>((resolve) => {
    child.once('error', (error) => resolve({ code: null, signal: null, error }));
    child.once('close', (code, signal) => resolve({ code, signal }));
  });
  clearTimeout(timer);
  if (sandbox) await stopSandbox(sandbox);

  const durationMs = Date.now() - started;
  const afterFiles = await hashWatchFiles(config);
  const changedFiles = diffFiles(options.beforeFiles, afterFiles);
  let error: string | undefined;
  if (timedOut) error = `命令超时（${timeoutMs}ms），已终止`;
  else if (closed.error) error = `命令启动失败：${closed.error.message}`;

  await writeJson(artifactAbs, redactObject({
    schema_version: 'eyeguard.exec/1',
    scene: options.sceneName,
    index: options.index,
    name,
    command: action.command,
    cwd,
    env_keys: Object.keys(action.env ?? {}),
    exit_code: closed.code,
    signal: closed.signal,
    timed_out: timedOut,
    duration_ms: durationMs,
    changed_files: changedFiles,
    stdout,
    stderr,
    stdout_truncated: stdoutTruncated,
    stderr_truncated: stderrTruncated,
    error: error ?? null,
    captured_at: capturedAt,
  }));

  return {
    outcome: {
      record: {
        index: options.index,
        name,
        command: redactText(action.command),
        cwd: redactText(cwd),
        exitCode: closed.code,
        ...(closed.signal ? { signal: closed.signal } : {}),
        durationMs,
        stdoutPreview: redactText(truncate(stdout, PREVIEW_CHARS)),
        stderrPreview: redactText(truncate(stderr, PREVIEW_CHARS)),
        stdoutTruncated,
        stderrTruncated,
        changedFiles,
        artifact: relativeTo(options.runDir, artifactAbs),
        ...(error ? { error: redactText(error) } : {}),
      },
      stdout,
      stderr,
    },
    afterFiles,
  };
}

export function createCliHelpers(
  config: Config,
  executions: CliExecRecord[],
): Record<string, unknown> {
  const resolve = (input: string): string => {
    const target = path.resolve(config.configDir, input);
    if (!isPathInside(config.configDir, target)) throw new Error('CLI helper 文件路径越出项目目录');
    const resolved = realpathSync(target);
    if (!isPathInside(config.configDir, resolved)) throw new Error('CLI helper 文件解析后越出项目目录');
    return resolved;
  };
  return {
    fileExists: (input: string): boolean => {
      try {
        resolve(input);
        return true;
      } catch {
        return false;
      }
    },
    fileText: (input: string): string | undefined => {
      try {
        return readFileSync(resolve(input), 'utf8').slice(0, 100 * 1024);
      } catch {
        return undefined;
      }
    },
    fileHash: (input: string): string | undefined => {
      try {
        return createHash('sha256').update(readFileSync(resolve(input))).digest('hex');
      } catch {
        return undefined;
      }
    },
    execution: (name: string): CliExecRecord | null => {
      for (let index = executions.length - 1; index >= 0; index -= 1) {
        const item = executions[index];
        if (item && item.name === name) return item;
      }
      return null;
    },
    unchanged: (): boolean => {
      const last = executions[executions.length - 1];
      return last !== undefined && last.changedFiles.length === 0;
    },
  };
}
