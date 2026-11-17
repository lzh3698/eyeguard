import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import type { LibraryRunAction, LibraryRunRecord } from '../types.js';
import { collectOutputStream, killProcessTree } from './cli.js';
import { ensureDir, nowIso, relativeTo, safeSegment, truncate, writeJson } from '../util.js';
import type { Config } from '../types.js';

const MAX_OUTPUT_BYTES = 256 * 1024;
const PREVIEW_CHARS = 600;
const MAX_REPORT_BYTES = 4 * 1024 * 1024;

export interface LibraryRunOutcome {
  record: LibraryRunRecord;
  stdout: string;
  stderr: string;
}

export function describeLibraryRun(action: LibraryRunAction): string {
  return `library_run ${action.command ?? '（默认测试命令）'}`;
}

async function readReport(
  reportPath: string,
  startedAt: number,
): Promise<{ report?: unknown; reportError?: string }> {
  try {
    const info = await stat(reportPath);
    if (!info.isFile()) return { reportError: `报告路径不是文件：${reportPath}` };
    if (info.mtimeMs + 1000 < startedAt) {
      return { reportError: `报告文件早于本次运行，可能是旧产物：${reportPath}` };
    }
    if (info.size > MAX_REPORT_BYTES) {
      return { reportError: `报告文件超过 ${MAX_REPORT_BYTES} 字节上限：${reportPath}` };
    }
    const text = await readFile(reportPath, 'utf8');
    try {
      return { report: JSON.parse(text) as unknown };
    } catch (error) {
      return { reportError: `报告不是合法 JSON：${(error as Error).message}` };
    }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') return { reportError: `找不到报告文件：${reportPath}` };
    return { reportError: `读取报告失败：${(error as Error).message}` };
  }
}

export async function executeLibraryRun(
  config: Config,
  action: LibraryRunAction,
  options: { sceneName: string; sceneDir: string; runDir: string; index: number },
): Promise<LibraryRunOutcome> {
  const command = action.command ?? config.library.testCommand;
  if (!command) {
    throw new Error('library_run 缺少 command，且 library.test_command 未配置');
  }
  const name = safeSegment(action.name ?? `library-${options.index}`);
  const cwd = path.resolve(config.configDir, action.cwd ?? config.library.cwd ?? '.');
  const timeoutMs = action.timeoutMs ?? config.library.timeoutMs;
  const reportInput = action.reportPath ?? config.library.reportPath;
  const reportPath = reportInput ? path.resolve(cwd, reportInput) : undefined;
  const artifactAbs = path.join(
    options.sceneDir,
    'library',
    `${String(options.index).padStart(2, '0')}-${name}.json`,
  );
  await ensureDir(path.dirname(artifactAbs));
  const capturedAt = nowIso();
  const started = Date.now();

  const child = spawn(command, {
    cwd,
    env: { ...process.env, ...config.library.env },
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

  let error: string | undefined;
  if (timedOut) error = `库测试命令超时（${timeoutMs}ms），已终止`;
  else if (closed.error) error = `库测试命令启动失败：${closed.error.message}`;

  let report: unknown;
  let reportError: string | undefined;
  if (reportPath) {
    const parsed = await readReport(reportPath, started);
    report = parsed.report;
    reportError = parsed.reportError;
  }

  const durationMs = Date.now() - started;
  await writeJson(artifactAbs, {
    schema_version: 'eyeguard.library-run/1',
    scene: options.sceneName,
    index: options.index,
    name,
    command,
    cwd,
    env_keys: Object.keys(config.library.env),
    exit_code: closed.code,
    signal: closed.signal,
    timed_out: timedOut,
    duration_ms: durationMs,
    report_path: reportPath ?? null,
    report: report ?? null,
    report_error: reportError ?? null,
    stdout,
    stderr,
    stdout_truncated: stdoutTruncated,
    stderr_truncated: stderrTruncated,
    error: error ?? null,
    captured_at: capturedAt,
  });

  return {
    record: {
      index: options.index,
      name,
      command,
      cwd,
      exitCode: closed.code,
      durationMs,
      stdoutPreview: truncate(stdout, PREVIEW_CHARS),
      stderrPreview: truncate(stderr, PREVIEW_CHARS),
      stdoutTruncated,
      stderrTruncated,
      ...(report !== undefined ? { report } : {}),
      ...(reportError ? { reportError } : {}),
      artifact: relativeTo(options.runDir, artifactAbs),
      ...(error ? { error } : {}),
    },
    stdout,
    stderr,
  };
}
