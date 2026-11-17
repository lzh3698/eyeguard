import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import type { CliExecAction, CliExecRecord, Config } from '../types.js';
import {
  ensureDir,
  nowIso,
  relativeTo,
  safeSegment,
  sha256File,
  toPosix,
  truncate,
  writeJson,
} from '../util.js';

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
    info = await stat(abs);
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
      await hashEntry(path.join(abs, entry.name), `${rel}/${entry.name}`, out, budget);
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
  for (const entry of config.cli.watchFiles) {
    const abs = path.resolve(config.configDir, entry);
    const rel = toPosix(path.relative(config.configDir, abs)) || '.';
    await hashEntry(abs, rel, result, budget);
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
  try {
    process.kill(pid, 'SIGKILL');
  } catch {
    // 进程已经退出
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
  stream.on('end', () => finish(Buffer.concat(chunks).toString('utf8'), truncated));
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
  const cwd = path.resolve(config.configDir, action.cwd ?? config.cli.cwd ?? '.');
  const timeoutMs = action.timeoutMs ?? config.cli.timeoutMs;
  const started = Date.now();
  const artifactAbs = path.join(
    options.sceneDir,
    'execs',
    `${String(options.index).padStart(2, '0')}-${name}.json`,
  );
  await ensureDir(path.dirname(artifactAbs));
  const capturedAt = nowIso();

  const child = spawn(action.command, {
    cwd,
    env: { ...process.env, ...config.cli.env, ...(action.env ?? {}) },
    shell: true,
    windowsHide: true,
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

  const durationMs = Date.now() - started;
  const afterFiles = await hashWatchFiles(config);
  const changedFiles = diffFiles(options.beforeFiles, afterFiles);
  let error: string | undefined;
  if (timedOut) error = `命令超时（${timeoutMs}ms），已终止`;
  else if (closed.error) error = `命令启动失败：${closed.error.message}`;

  await writeJson(artifactAbs, {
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
  });

  return {
    outcome: {
      record: {
        index: options.index,
        name,
        command: action.command,
        cwd,
        exitCode: closed.code,
        ...(closed.signal ? { signal: closed.signal } : {}),
        durationMs,
        stdoutPreview: truncate(stdout, PREVIEW_CHARS),
        stderrPreview: truncate(stderr, PREVIEW_CHARS),
        stdoutTruncated,
        stderrTruncated,
        changedFiles,
        artifact: relativeTo(options.runDir, artifactAbs),
        ...(error ? { error } : {}),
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
  const resolve = (input: string): string => path.resolve(config.configDir, input);
  return {
    fileExists: (input: string): boolean => existsSync(resolve(input)),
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
