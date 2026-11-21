import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type {
  CheckResult,
  CompiledCheck,
  Config,
  DesktopCapture,
  DesktopControlInfo,
  DesktopLogInfo,
  DesktopProcessInfo,
  DesktopWindowInfo,
} from '../types.js';
import { truncate } from '../util.js';
import { evaluateAdapterExpr, getPath } from './evaluate.js';
import { DESKTOP_HELPER_SCRIPT } from './desktop-script.js';

const LOG_TAIL_BYTES = 262144;

export interface DesktopSnapshot {
  window: DesktopWindowInfo;
  process: DesktopProcessInfo;
  controls: DesktopControlInfo[];
}

export interface DesktopActionOutcome {
  snapshot: DesktopSnapshot;
  method?: string;
  screenshotAbs?: string;
}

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
  const scriptPath = path.join(runDir, 'desktop-helper.ps1');
  // Windows PowerShell 5.1 需要 BOM 才能按 UTF-8 读取脚本
  await writeFile(scriptPath, `\uFEFF${DESKTOP_HELPER_SCRIPT}`, 'utf8');
  return scriptPath;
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
  const args = [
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
  ];
  const timeout = config.desktop.timeoutMs + 15000;

  const { code, stderr } = await new Promise<{ code: number | null; stderr: string }>((resolve, reject) => {
    let child;
    try {
      child = spawn('powershell.exe', args, {
        windowsHide: true,
        stdio: ['ignore', 'ignore', 'pipe'],
      });
    } catch (error) {
      reject(new Error(`无法启动 PowerShell 桌面助手：${(error as Error).message}`));
      return;
    }
    let errorText = '';
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`桌面助手执行超时（${timeout}ms）`));
    }, timeout);
    child.stderr?.on('data', (chunk: Buffer) => {
      errorText = (errorText + chunk.toString('utf8')).slice(-8000);
    });
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(new Error(`桌面助手启动失败：${error.message}`));
    });
    child.on('close', (exitCode) => {
      clearTimeout(timer);
      resolve({ code: exitCode, stderr: errorText });
    });
  });

  let payload: Dict;
  try {
    payload = asDict(JSON.parse(await readFile(options.outPath, 'utf8')));
  } catch {
    throw new Error(
      `桌面助手没有返回有效结果（exit=${code ?? 'null'}）：${truncate(stderr.trim() || '无输出', 600)}`,
    );
  }
  if (payload.ok !== true) {
    throw new Error(asString(payload.error) || truncate(stderr.trim() || '桌面助手执行失败', 600));
  }

  return {
    snapshot: {
      window: mapWindow(payload.window),
      process: mapProcess(payload.process),
      controls: mapControls(payload.controls),
    },
    method: asString(payload.method) || undefined,
    screenshotAbs: options.screenshotPath,
  };
}

export async function desktopSnapshot(
  config: Config,
  scriptPath: string,
  outPath: string,
): Promise<DesktopActionOutcome> {
  return invokeDesktop(config, scriptPath, 'snapshot', { outPath });
}

export async function desktopScreenshot(
  config: Config,
  scriptPath: string,
  outPath: string,
  screenshotPath: string,
): Promise<DesktopActionOutcome> {
  return invokeDesktop(config, scriptPath, 'screenshot', { outPath, screenshotPath });
}

export async function desktopClick(
  config: Config,
  scriptPath: string,
  outPath: string,
  controlName: string,
  screenshotPath?: string,
  settleMs?: number,
): Promise<DesktopActionOutcome> {
  return invokeDesktop(config, scriptPath, 'click', {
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
  return invokeDesktop(config, scriptPath, 'fill', {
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
  return invokeDesktop(config, scriptPath, 'keys', {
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
      const text = await readFile(filePath, 'utf8');
      logs.push({
        path: entry,
        exists: true,
        text: text.length > LOG_TAIL_BYTES ? text.slice(-LOG_TAIL_BYTES) : text,
      });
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
): Record<string, unknown> {
  const controls = snapshot.controls;
  const logText = logs.map((log) => log.text).join('\n');
  return {
    window: snapshot.window,
    process: snapshot.process,
    controls,
    logs,
    logText,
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
    logHasError: (): boolean => /(error|exception|fatal|panic|崩溃|异常)/i.test(logText),
    logLines: (): string[] => logText.split(/\r?\n/).filter((line) => line.trim() !== ''),
    fileExists: (relative: string): boolean => existsSync(
      path.isAbsolute(relative) ? relative : path.resolve(config.configDir, relative),
    ),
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
