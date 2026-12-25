import { existsSync, readFileSync } from 'node:fs';
import { open, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type {
  CheckResult,
  CompiledCheck,
  Config,
  DesktopAttemptInfo,
  DesktopCapture,
  DesktopControlInfo,
  DesktopLogInfo,
  DesktopProcessInfo,
  DesktopWindowInfo,
} from '../types.js';
import { truncate } from '../util.js';
import { evaluateAdapterExpr, getPath } from './evaluate.js';
import { buildDesktopOracle } from '../oracles/domain.js';
import { DESKTOP_HELPER_SCRIPT } from './desktop-script.js';
import { DESKTOP_LINUX_HELPER_SCRIPT } from './desktop-linux-script.js';
import { getDeps } from '../deps/index.js';

export const DESKTOP_LOG_TAIL_BYTES = 262144;

export interface DesktopSnapshot {
  window: DesktopWindowInfo;
  process: DesktopProcessInfo;
  controls: DesktopControlInfo[];
}

export interface DesktopActionOutcome {
  snapshot: DesktopSnapshot;
  method?: string;
  screenshotAbs?: string;
  attempts: DesktopAttemptInfo[];
}

export type DesktopErrorCode =
  | 'window_not_found'
  | 'control_not_found'
  | 'control_not_clickable'
  | 'control_write_failed'
  | 'unknown_action'
  | 'action_failed'
  | 'helper_timeout'
  | 'helper_no_result'
  | 'helper_start_failed';

export class DesktopInvokeError extends Error {
  readonly code: DesktopErrorCode;
  readonly attempts: DesktopAttemptInfo[];

  constructor(code: DesktopErrorCode, message: string, attempts: DesktopAttemptInfo[] = []) {
    super(message);
    this.name = 'DesktopInvokeError';
    this.code = code;
    this.attempts = attempts;
  }
}

const READ_ONLY_ACTIONS = new Set(['snapshot', 'screenshot']);
const SAFE_RETRY_CODES = new Set<DesktopErrorCode>(['window_not_found', 'control_not_found']);

type Dict = Record<string, unknown>;

function asDict(value: unknown): Dict {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Dict
    : {};
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function asNumber(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function asBool(value: unknown): boolean {
  return value === true;
}

function mapBounds(value: unknown): DesktopWindowInfo['bounds'] {
  const obj = asDict(value);
  return {
    x: asNumber(obj.x),
    y: asNumber(obj.y),
    width: asNumber(obj.width),
    height: asNumber(obj.height),
  };
}

function mapWindow(value: unknown): DesktopWindowInfo {
  const obj = asDict(value);
  return {
    title: asString(obj.title),
    className: asString(obj.class_name) || undefined,
    processId: asNumber(obj.process_id) || undefined,
    bounds: mapBounds(obj.bounds),
    enabled: asBool(obj.enabled),
    offscreen: asBool(obj.offscreen),
  };
}

function mapProcess(value: unknown): DesktopProcessInfo {
  const obj = asDict(value);
  return {
    name: asString(obj.name),
    pid: asNumber(obj.pid),
    responding: asBool(obj.responding),
    alive: asBool(obj.alive),
    mainWindowTitle: asString(obj.main_window_title) || undefined,
  };
}

function mapControls(value: unknown): DesktopControlInfo[] {
  const list = Array.isArray(value) ? value : value ? [value] : [];
  return list.map((item) => {
    const obj = asDict(item);
    const patterns = Array.isArray(obj.patterns)
      ? obj.patterns.map((pattern) => asString(pattern))
      : [];
    return {
      name: asString(obj.name),
      type: asString(obj.type),
      automationId: asString(obj.automation_id) || undefined,
      className: asString(obj.class_name) || undefined,
      bounds: mapBounds(obj.bounds),
      enabled: asBool(obj.enabled),
      offscreen: asBool(obj.offscreen),
      patterns,
      value: asString(obj.value) || undefined,
    };
  });
}

export async function ensureDesktopHelper(runDir: string): Promise<string> {
  if (process.platform === 'linux') {
    const scriptPath = path.join(runDir, 'desktop-helper.py');
    await writeFile(scriptPath, DESKTOP_LINUX_HELPER_SCRIPT, 'utf8');
    return scriptPath;
  }
  if (process.platform !== 'win32') {
    throw new Error(
      `当前平台 ${process.platform} 没有桌面采集适配器：Windows 使用 UI Automation，Linux 使用 AT-SPI；macOS 明确不支持，不会静默通过。`,
    );
  }
  const scriptPath = path.join(runDir, 'desktop-helper.ps1');
  // Windows PowerShell 5.1 需要 BOM 才能按 UTF-8 读取脚本
  await writeFile(scriptPath, `\uFEFF${DESKTOP_HELPER_SCRIPT}`, 'utf8');
  return scriptPath;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const KNOWN_ERROR_CODES: DesktopErrorCode[] = [
  'window_not_found',
  'control_not_found',
  'control_not_clickable',
  'control_write_failed',
  'unknown_action',
  'action_failed',
  'helper_timeout',
  'helper_no_result',
  'helper_start_failed',
];

function normalizeErrorCode(raw: unknown, message: string): DesktopErrorCode {
  const text = asString(raw);
  if ((KNOWN_ERROR_CODES as string[]).includes(text)) return text as DesktopErrorCode;
  if (message.includes('未找到窗口')) return 'window_not_found';
  if (message.includes('找不到控件')) return 'control_not_found';
  return 'action_failed';
}

async function writeAttemptsFile(
  filePath: string,
  action: string,
  attempts: DesktopAttemptInfo[],
  finalError?: string,
): Promise<void> {
  try {
    await writeFile(filePath, `${JSON.stringify({
      schema_version: 'eyeguard.desktop-attempts/1',
      action,
      ok: !finalError,
      total_ms: attempts.reduce((sum, item) => sum + item.durationMs, 0),
      attempts,
      ...(finalError ? { error: truncate(finalError, 1000) } : {}),
    }, null, 2)}\n`, 'utf8');
  } catch {
    // 诊断文件写失败不应覆盖原始错误
  }
}

async function invokeDesktop(
  config: Config,
  scriptPath: string,
  action: string,
  options: {
    outPath: string;
    controlName?: string;
    value?: string;
    keys?: string;
    screenshotPath?: string;
    settleMs?: number;
  },
): Promise<DesktopActionOutcome> {
  const linux = scriptPath.endsWith('.py');
  const args = linux
    ? [
      scriptPath,
      '--action', action,
      '--out', options.outPath,
      '--window-title', config.desktop.windowTitle ?? '',
      '--process-name', config.desktop.processName ?? '',
      '--control-name', options.controlName ?? '',
      '--value', options.value ?? '',
      '--keys', options.keys ?? '',
      '--screenshot-out', options.screenshotPath ?? '',
      '--settle-ms', String(options.settleMs ?? 0),
      '--timeout-ms', String(config.desktop.timeoutMs),
      '--control-timeout-ms', String(config.desktop.controlTimeoutMs),
    ]
    : [
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      scriptPath,
      '-Action',
      action,
      '-Out',
      options.outPath,
      '-WindowTitle',
      config.desktop.windowTitle ?? '',
      '-ProcessName',
      config.desktop.processName ?? '',
      '-ControlName',
      options.controlName ?? '',
      '-Value',
      options.value ?? '',
      '-Keys',
      options.keys ?? '',
      '-ScreenshotOut',
      options.screenshotPath ?? '',
      '-SettleMs',
      String(options.settleMs ?? 0),
      '-TimeoutMs',
      String(config.desktop.timeoutMs),
      '-ControlTimeoutMs',
      String(config.desktop.controlTimeoutMs),
    ];
  const command = linux ? (process.env.EYEGUARD_PYTHON ?? 'python3') : 'powershell.exe';
  const helperLabel = linux ? 'Linux AT-SPI 桌面助手' : 'PowerShell 桌面助手';
  const timeout = config.desktop.timeoutMs + config.desktop.controlTimeoutMs + 15000;

  const { code, stderr } = await new Promise<{ code: number | null; stderr: string }>((resolve, reject) => {
    let child;
    try {
      child = getDeps().spawn(command, args, {
        windowsHide: true,
        stdio: ['ignore', 'ignore', 'pipe'],
      });
    } catch (error) {
      reject(new DesktopInvokeError(
        'helper_start_failed',
        `无法启动 ${helperLabel}：${(error as Error).message}`,
      ));
      return;
    }
    let errorText = '';
    let settled = false;
    const timer = setTimeout(() => {
      child.kill();
      if (!settled) {
        settled = true;
        reject(new DesktopInvokeError('helper_timeout', `${helperLabel}执行超时（${timeout}ms）`));
      }
    }, timeout);
    child.stderr?.on('data', (chunk: Buffer) => {
      errorText = (errorText + chunk.toString('utf8')).slice(-8000);
    });
    child.on('error', (error) => {
      clearTimeout(timer);
      if (!settled) {
        settled = true;
        reject(new DesktopInvokeError('helper_start_failed', `${helperLabel}启动失败：${error.message}`));
      }
    });
    child.on('close', (exitCode) => {
      clearTimeout(timer);
      if (!settled) {
        settled = true;
        resolve({ code: exitCode, stderr: errorText });
      }
    });
  });

  let payload: Dict;
  try {
    payload = asDict(JSON.parse(await readFile(options.outPath, 'utf8')));
  } catch {
    throw new DesktopInvokeError(
      'helper_no_result',
      `桌面助手没有返回有效结果（exit=${code ?? 'null'}）：${truncate(stderr.trim() || '无输出', 600)}`,
    );
  }
  if (payload.ok !== true) {
    const message = asString(payload.error) || truncate(stderr.trim() || '桌面助手执行失败', 600);
    throw new DesktopInvokeError(normalizeErrorCode(payload.code, message), message);
  }

  return {
    snapshot: {
      window: mapWindow(payload.window),
      process: mapProcess(payload.process),
      controls: mapControls(payload.controls),
    },
    method: asString(payload.method) || undefined,
    screenshotAbs: options.screenshotPath,
    attempts: [],
  };
}

async function runDesktopAction(
  config: Config,
  scriptPath: string,
  action: string,
  options: {
    outPath: string;
    controlName?: string;
    value?: string;
    keys?: string;
    screenshotPath?: string;
    settleMs?: number;
  },
): Promise<DesktopActionOutcome> {
  const attempts: DesktopAttemptInfo[] = [];
  const maxAttempts = 1 + config.desktop.retries;
  const attemptsPath = `${options.outPath.replace(/\.json$/i, '')}-attempts.json`;
  let last: DesktopInvokeError | null = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const started = Date.now();
    try {
      const outcome = await invokeDesktop(config, scriptPath, action, options);
      attempts.push({ action, attempt, ok: true, durationMs: Date.now() - started });
      await writeAttemptsFile(attemptsPath, action, attempts);
      return { ...outcome, attempts };
    } catch (error) {
      last = error instanceof DesktopInvokeError
        ? error
        : new DesktopInvokeError(
          'action_failed',
          truncate((error as Error).message ?? String(error), 1000),
        );
      attempts.push({
        action,
        attempt,
        ok: false,
        durationMs: Date.now() - started,
        code: last.code,
        error: truncate(last.message, 500),
      });
      const retryable = READ_ONLY_ACTIONS.has(action) || SAFE_RETRY_CODES.has(last.code);
      if (!retryable || attempt >= maxAttempts) break;
      if (config.desktop.retryBackoffMs > 0) await delay(config.desktop.retryBackoffMs);
    }
  }

  await writeAttemptsFile(attemptsPath, action, attempts, last?.message);
  const totalMs = attempts.reduce((sum, item) => sum + item.durationMs, 0);
  const failures = attempts
    .filter((item) => !item.ok)
    .map((item) => `第 ${item.attempt} 次 ${item.code ?? '失败'}（${item.durationMs}ms）`);
  const message = attempts.length > 1
    ? `${last?.message ?? '桌面动作失败'}（已尝试 ${attempts.length} 次，累计 ${totalMs}ms：${failures.join('；')}）`
    : last?.message ?? '桌面动作失败';
  throw new DesktopInvokeError(last?.code ?? 'action_failed', message, attempts);
}

export async function desktopSnapshot(
  config: Config,
  scriptPath: string,
  outPath: string,
): Promise<DesktopActionOutcome> {
  return runDesktopAction(config, scriptPath, 'snapshot', { outPath });
}

export async function desktopScreenshot(
  config: Config,
  scriptPath: string,
  outPath: string,
  screenshotPath: string,
): Promise<DesktopActionOutcome> {
  return runDesktopAction(config, scriptPath, 'screenshot', { outPath, screenshotPath });
}

export async function desktopClick(
  config: Config,
  scriptPath: string,
  outPath: string,
  controlName: string,
  screenshotPath?: string,
  settleMs?: number,
): Promise<DesktopActionOutcome> {
  return runDesktopAction(config, scriptPath, 'click', {
    outPath,
    controlName,
    screenshotPath,
    settleMs,
  });
}

export async function desktopFill(
  config: Config,
  scriptPath: string,
  outPath: string,
  controlName: string,
  value: string,
  screenshotPath?: string,
  settleMs?: number,
): Promise<DesktopActionOutcome> {
  return runDesktopAction(config, scriptPath, 'fill', {
    outPath,
    controlName,
    value,
    screenshotPath,
    settleMs,
  });
}

export async function desktopKeys(
  config: Config,
  scriptPath: string,
  outPath: string,
  keys: string,
  screenshotPath?: string,
  settleMs?: number,
): Promise<DesktopActionOutcome> {
  return runDesktopAction(config, scriptPath, 'keys', {
    outPath,
    keys,
    screenshotPath,
    settleMs,
  });
}

export async function readDesktopLogs(config: Config): Promise<DesktopLogInfo[]> {
  const logs: DesktopLogInfo[] = [];
  for (const entry of config.desktop.logs) {
    const filePath = path.isAbsolute(entry) ? entry : path.resolve(config.configDir, entry);
    try {
      // 先 stat 再整文件 readFile 会把超大日志整个读进内存；只读尾部上限字节。
      const handle = await open(filePath, 'r');
      try {
        const info = await handle.stat();
        if (!info.isFile()) {
          logs.push({ path: entry, exists: true, text: '', error: '日志路径不是普通文件' });
          continue;
        }
        const start = Math.max(0, info.size - DESKTOP_LOG_TAIL_BYTES);
        const length = Math.max(0, Math.min(DESKTOP_LOG_TAIL_BYTES, info.size - start));
        const buffer = Buffer.alloc(length);
        let offsetBytes = 0;
        while (offsetBytes < length) {
          const { bytesRead } = await handle.read(buffer, offsetBytes, length - offsetBytes, start + offsetBytes);
          if (bytesRead === 0) break;
          offsetBytes += bytesRead;
        }
        // 从多字节字符中间开始截断时跳过续字节，避免首字符变成替换符。
        let offset = 0;
        while (offset < buffer.length && (buffer[offset]! & 0xc0) === 0x80) offset += 1;
        logs.push({
          path: entry,
          exists: true,
          text: buffer.subarray(offset).toString('utf8'),
          ...(info.size > DESKTOP_LOG_TAIL_BYTES ? { truncated: true } : {}),
        });
      } finally {
        await handle.close();
      }
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      logs.push({
        path: entry,
        exists: existsSync(filePath),
        text: '',
        error: code === 'ENOENT' ? '日志文件不存在' : truncate((error as Error).message, 300),
      });
    }
  }
  return logs;
}

function findControl(controls: DesktopControlInfo[], name: string): DesktopControlInfo | null {
  return controls.find((control) => control.name === name)
    ?? controls.find((control) => control.name.includes(name))
    ?? null;
}

function matchesType(control: DesktopControlInfo, type: string): boolean {
  const actual = control.type.toLowerCase();
  const expected = type.toLowerCase();
  return actual === expected || actual.includes(expected);
}

function readConfigFile(config: Config, relative: string): string {
  const filePath = path.isAbsolute(relative) ? relative : path.resolve(config.configDir, relative);
  return readFileSync(filePath, 'utf8');
}

export function buildDesktopContext(
  config: Config,
  snapshot: DesktopSnapshot,
  logs: DesktopLogInfo[],
  actions: Array<{ action: string; ok: boolean; error?: string }> = [],
): Record<string, unknown> {
  const controls = snapshot.controls; const logText = logs.map((log) => log.text).join('\n');
  const fileExists = (relative: string): boolean => existsSync(path.isAbsolute(relative) ? relative : path.resolve(config.configDir, relative));
  return {
    window: snapshot.window,
    process: snapshot.process,
    controls, logs,
    logText,
    desktopOracle: buildDesktopOracle({ window: snapshot.window, process: snapshot.process, controls, logs, actions, fileExists }),
    control: (name: string): DesktopControlInfo | null => findControl(controls, name),
    controlExists: (name: string): boolean => findControl(controls, name) !== null,
    controlCount: (): number => controls.length,
    controlsOfType: (type: string): DesktopControlInfo[] => controls.filter(
      (control) => matchesType(control, type),
    ),
    windowSize: (): { width: number; height: number } => ({
      width: snapshot.window.bounds.width,
      height: snapshot.window.bounds.height,
    }),
    alive: (): boolean => snapshot.process.alive
      && snapshot.process.pid > 0
      && snapshot.process.responding,
    noCrash: (): boolean => snapshot.process.alive
      && snapshot.process.pid > 0
      && snapshot.process.responding
      && !snapshot.window.offscreen,
    logHasError: (): boolean => /(error|exception|fatal|panic|崩溃|异常|错误|失败)/i.test(logText),
    logLines: (): string[] => logText.split(/\r?\n/).filter((line) => line.trim() !== ''),
    fileExists,
    fileText: (relative: string): string => readConfigFile(config, relative),
    get: getPath,
  };
}

export function evaluateDesktopCheck(
  check: CompiledCheck,
  context: Record<string, unknown>,
): CheckResult {
  const base: CheckResult = {
    id: check.id,
    source: check.source,
    type: check.type,
    kind: check.kind,
    description: check.description,
    status: 'pass',
    expr: check.expr,
  };
  if (check.type === 'uncompiled') {
    return { ...base, status: 'uncompiled', detail: check.reason ?? '无法编译' };
  }
  if (check.type === 'subjective') {
    return { ...base, status: 'manual', detail: '主观项，仅列入人工复核，不参与自动结论' };
  }
  if (check.type === 'vision') {
    return { ...base, status: 'not_applicable', detail: '视觉检查由截图投票流程执行' };
  }
  if (check.kind === 'console_errors_absent' || check.kind === 'no_network_failures') {
    return { ...base, status: 'not_applicable', detail: 'desktop 适配器不采集控制台与浏览器网络' };
  }
  if (check.expr) {
    const evaluation = evaluateAdapterExpr(check.expr, context);
    return {
      ...base,
      status: evaluation.ok ? 'pass' : 'fail',
      detail: evaluation.detail,
    };
  }
  return { ...base, status: 'unknown', detail: '该检查项没有可执行的表达式' };
}

export function desktopCapture(
  snapshot: DesktopSnapshot,
  logs: DesktopLogInfo[],
  snapshotArtifact: string,
): DesktopCapture {
  return {
    window: snapshot.window,
    process: snapshot.process,
    controls: snapshot.controls,
    logs,
    snapshot: snapshotArtifact,
  };
}
