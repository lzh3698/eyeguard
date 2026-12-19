import { createHash, randomBytes } from 'node:crypto';
import { lstat, readFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import type { LibraryRunAction, LibraryRunRecord } from '../types.js';
import { collectOutputStream, killProcessTree } from './cli.js';
import { ensureDir, nowIso, relativeTo, resolveProjectPath, safeSegment, toPosix, truncate, writeJson } from '../util.js';
import type { Config } from '../types.js';

import { redactObject, redactText } from '../security/redact.js';
import { buildSandboxInvocation, prepareSandboxOutputDir, stopSandbox, type SandboxInvocation } from '../security/sandbox.js';

const MAX_OUTPUT_BYTES = 256 * 1024;
const PREVIEW_CHARS = 600;
const MAX_REPORT_BYTES = 4 * 1024 * 1024;
// FAT/exFAT/SMB 的 mtime 精度可能粗到 2 秒：运行期间新写的报告会被截断到 startedAt 之前。
// 仅凭「mtime 比 startedAt 早」会误判；这里结合运行前快照区分旧产物与本次新产物。
const COARSE_MTIME_TOLERANCE_MS = 2000;

export interface LibraryReportPreRun {
  existed: boolean;
  mtimeMs?: number;
  size?: number;
  sha256?: string;
}

export interface LibraryRunOutcome {
  record: LibraryRunRecord;
  stdout: string;
  stderr: string;
}

export function describeLibraryRun(action: LibraryRunAction): string {
  return `library_run ${action.command ?? '（默认测试命令）'}`;
}

export function resolveSandboxLibraryReport(
  cwd: string,
  configuredReportPath: string,
): { relativePath: string; containerPath: string } {
  const relativePath = path.relative(path.resolve(cwd), path.resolve(configuredReportPath));
  if (!relativePath || relativePath === '..' || relativePath.startsWith(`..${path.sep}`) || path.isAbsolute(relativePath)) {
    throw new Error('安全沙箱的 library.report_path 必须位于 cwd 内');
  }
  return { relativePath, containerPath: `/output/${toPosix(relativePath)}` };
}

export async function snapshotLibraryReport(reportPath: string): Promise<LibraryReportPreRun> {
  try {
    const info = await lstat(reportPath);
    if (!info.isFile()) return { existed: true };
    const snapshot: LibraryReportPreRun = { existed: true, mtimeMs: info.mtimeMs, size: info.size };
    if (info.size <= MAX_REPORT_BYTES) {
      try {
        snapshot.sha256 = createHash('sha256').update(await readFile(reportPath)).digest('hex');
      } catch {
        // 快照哈希失败时退回 mtime/size 指纹；不改变旧产物判定方向
      }
    }
    return snapshot;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { existed: false };
    return { existed: true };
  }
}

export async function readLibraryReport(
  reportPath: string,
  startedAt: number,
  outputRoot?: string,
  preRun?: LibraryReportPreRun,
): Promise<{ report?: unknown; reportError?: string }> {
  try {
    if (outputRoot) {
      const [resolvedRoot, resolvedReport] = await Promise.all([realpath(outputRoot), realpath(reportPath)]);
      const relativeReport = path.relative(resolvedRoot, resolvedReport);
      if (!relativeReport || relativeReport === '..' || relativeReport.startsWith(`..${path.sep}`) || path.isAbsolute(relativeReport)) {
        return { reportError: '报告路径解析后越出沙箱输出目录' };
      }
    }
    const info = outputRoot ? await lstat(reportPath) : await stat(reportPath);
    if (!info.isFile()) return { reportError: `报告路径不是文件：${reportPath}` };
    if (info.size > MAX_REPORT_BYTES) {
      return { reportError: `报告文件超过 ${MAX_REPORT_BYTES} 字节上限：${reportPath}` };
    }
    const text = await readFile(reportPath, 'utf8');
    if (info.mtimeMs < startedAt) {
      const withinCoarseWindow = startedAt - info.mtimeMs <= COARSE_MTIME_TOLERANCE_MS;
      let changedSinceSnapshot = false;
      if (preRun && withinCoarseWindow) {
        if (!preRun.existed) changedSinceSnapshot = true;
        else if (preRun.size !== info.size || preRun.mtimeMs !== info.mtimeMs) changedSinceSnapshot = true;
        else if (preRun.sha256 !== undefined) {
          changedSinceSnapshot = createHash('sha256').update(text).digest('hex') !== preRun.sha256;
        }
      }
      if (!changedSinceSnapshot) {
        return { reportError: `报告文件早于本次运行，可能是旧产物：${reportPath}` };
      }
    }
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
  const cwd = await resolveProjectPath(config.configDir, action.cwd ?? config.library.cwd ?? '.', 'library_run 工作目录');
  const timeoutMs = action.timeoutMs ?? config.library.timeoutMs;
  const reportInput = action.reportPath ?? config.library.reportPath;
  const configuredReportPath = reportInput ? path.resolve(cwd, reportInput) : undefined;
  const useSandboxOutput = config.security.enabled
    && config.security.sandbox.mode !== 'host'
    && configuredReportPath !== undefined;
  const outputDir = useSandboxOutput
    ? path.join(options.sceneDir, 'library-output', `${String(options.index).padStart(2, '0')}-${name}`)
    : undefined;
  let reportPath = configuredReportPath;
  let containerReportPath: string | undefined;
  if (useSandboxOutput && configuredReportPath && outputDir) {
    const { relativePath, containerPath } = resolveSandboxLibraryReport(cwd, configuredReportPath);
    containerReportPath = containerPath;
    reportPath = path.join(outputDir, relativePath);
    await prepareSandboxOutputDir(outputDir);
  }
  const artifactAbs = path.join(
    options.sceneDir,
    'library',
    `${String(options.index).padStart(2, '0')}-${name}.json`,
  );
  await ensureDir(path.dirname(artifactAbs));
  const preRunReport = reportPath ? await snapshotLibraryReport(reportPath) : undefined;
  const capturedAt = nowIso();
  const started = Date.now();

  const env = Object.fromEntries(Object.entries({
    ...(config.security.enabled ? {} : process.env),
    ...config.library.env,
    ...(containerReportPath ? { EYEGUARD_LIBRARY_REPORT_PATH: containerReportPath } : {}),
  }).filter((entry): entry is [string, string] => typeof entry[1] === 'string'));
  let sandbox: SandboxInvocation | undefined;
  try {
    sandbox = config.security.enabled
      ? buildSandboxInvocation(config, command, {
        cwd,
        env,
        ...(outputDir ? { outputDir } : {}),
        containerName: `eyeguard-library-${randomBytes(6).toString('hex')}`,
      })
      : undefined;
  } catch (error) {
    throw new Error(`库测试安全执行初始化失败：${redactText((error as Error).message)}`);
  }
  const child = sandbox
    ? spawn(sandbox.command, sandbox.args, {
      cwd: sandbox.cwd,
      env: sandbox.env,
      shell: sandbox.shell,
      windowsHide: true,
      detached: process.platform !== 'win32',
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    : spawn(command, {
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

  let error: string | undefined;
  if (timedOut) error = `库测试命令超时（${timeoutMs}ms），已终止`;
  else if (closed.error) error = `库测试命令启动失败：${closed.error.message}`;

  let report: unknown;
  let reportError: string | undefined;
  if (reportPath) {
    const parsed = await readLibraryReport(reportPath, started, outputDir, preRunReport);
    report = parsed.report;
    reportError = parsed.reportError;
  }

  const durationMs = Date.now() - started;
  await writeJson(artifactAbs, redactObject({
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
  }));

  return {
    record: {
      index: options.index,
      name,
      command: redactText(command),
      cwd: redactText(cwd),
      exitCode: closed.code,
      durationMs,
      stdoutPreview: redactText(truncate(stdout, PREVIEW_CHARS)),
      stderrPreview: redactText(truncate(stderr, PREVIEW_CHARS)),
      stdoutTruncated,
      stderrTruncated,
      ...(report !== undefined ? { report: redactObject(report) as unknown } : {}),
      ...(reportError ? { reportError: redactText(reportError) } : {}),
      artifact: relativeTo(options.runDir, artifactAbs),
      ...(error ? { error: redactText(error) } : {}),
    },
    stdout,
    stderr,
  };
}
