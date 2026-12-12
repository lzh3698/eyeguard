import { existsSync } from 'node:fs';
import { open } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';
import type {
  Config,
  DesktopLogInfo,
  EmbeddedFrameAction,
  EmbeddedFrameProbe,
  EmbeddedFrameRecord,
  EmbeddedFrameStatus,
  EmbeddedHilFirmwareAction,
  EmbeddedHilPowerAction,
  EmbeddedHilRecord,
  EmbeddedHilSummary,
  EmbeddedResult,
  EmbeddedTimingStats,
} from '../types.js';
import { ensureDir, nowIso, relativeTo, safeSegment, truncate, writeJson } from '../util.js';
import { redactObject } from '../security/redact.js';

export interface EmbeddedExchangeOutcome {
  response?: string;
  rttMs: number;
  timeout?: boolean;
}

export interface EmbeddedSession {
  connect(timeoutMs: number): Promise<void>;
  exchange(send: string, timeoutMs: number): Promise<EmbeddedExchangeOutcome>;
  close(): void;
}

export class EmbeddedTcpSession implements EmbeddedSession {
  private socket: net.Socket | null = null;
  private buffer = '';
  private decoder = new StringDecoder('utf8');
  private lines: string[] = [];
  private pending: {
    resolve: (line: string) => void;
    reject: (error: Error) => void;
    timer: NodeJS.Timeout;
  } | null = null;

  constructor(private readonly config: Config) {}

  private fail(error: Error): void {
    if (!this.pending) return;
    const pending = this.pending;
    this.pending = null;
    clearTimeout(pending.timer);
    pending.reject(error);
  }

  private onData(chunk: Buffer | string): void {
    // 按行切分前必须跨 chunk 解码：多字节 UTF-8 字符被分片切开时，
    // 逐块 toString 会把它变成替换字符，导致 JSON 期望永远对不上。
    this.buffer += typeof chunk === 'string' ? chunk : this.decoder.write(chunk);
    let index = this.buffer.indexOf('\n');
    while (index >= 0) {
      const line = this.buffer.slice(0, index).replace(/\r$/, '');
      this.buffer = this.buffer.slice(index + 1);
      if (this.pending) {
        const pending = this.pending;
        this.pending = null;
        clearTimeout(pending.timer);
        pending.resolve(line);
      } else {
        this.lines.push(line);
        if (this.lines.length > 100) this.lines.shift();
      }
      index = this.buffer.indexOf('\n');
    }
  }

  async connect(timeoutMs: number): Promise<void> {
    if (this.socket) return;
    this.buffer = '';
    this.decoder = new StringDecoder('utf8');
    this.lines.length = 0;
    await new Promise<void>((resolve, reject) => {
      const socket = net.createConnection({
        host: this.config.embedded.host,
        port: this.config.embedded.port,
      });
      const timer = setTimeout(() => {
        socket.destroy();
        const error = new Error(`连接 ${this.config.embedded.host}:${this.config.embedded.port} 超时（${timeoutMs}ms）`);
        (error as Error & { timeout?: boolean }).timeout = true;
        reject(error);
      }, timeoutMs);
      socket.setNoDelay(true);
      socket.once('connect', () => {
        clearTimeout(timer);
        this.socket = socket;
        resolve();
      });
      socket.on('data', (chunk) => {
        if (this.socket === socket) this.onData(chunk);
      });
      socket.on('error', (error) => {
        clearTimeout(timer);
        // 旧连接的错误不能污染新连接的 pending 请求。
        if (this.socket && this.socket !== socket) return;
        this.fail(error);
        if (!this.socket) reject(error);
      });
      socket.on('close', () => {
        if (this.socket !== socket) return;
        this.socket = null;
        this.fail(new Error('TCP 连接已关闭'));
      });
    });
  }

  async exchange(
    send: string,
    timeoutMs: number,
  ): Promise<{ response?: string; rttMs: number; timeout?: boolean }> {
    await this.connect(timeoutMs);
    const started = Date.now();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending = null;
        this.close();
        resolve({ rttMs: Date.now() - started, timeout: true });
      }, timeoutMs);
      this.pending = {
        resolve: (line) => resolve({ response: line, rttMs: Date.now() - started }),
        reject,
        timer,
      };
      try {
        this.socket!.write(send.endsWith('\n') ? send : `${send}\n`);
      } catch (error) {
        clearTimeout(timer);
        this.pending = null;
        reject(error as Error);
      }
    });
  }

  close(): void {
    this.fail(new Error('会话已关闭'));
    this.socket?.destroy();
    this.socket = null;
    this.buffer = '';
    this.decoder = new StringDecoder('utf8');
    this.lines.length = 0;
  }
}

/**
 * 串口/CAN 等物理总线会话：由外部桥接进程把设备 I/O 转成 stdin/stdout 文本行。
 * EyeGuard 不直接打开串口，也不假设桥接进程用什么语言或驱动；桥接进程退出、
 * 无响应或 stderr 有错误都会作为样本错误上报，不会静默重连或假装通过。
 */
export class EmbeddedSerialSession implements EmbeddedSession {
  private child: ChildProcessWithoutNullStreams | null = null;
  private buffer = '';
  private decoder = new StringDecoder('utf8');
  private stderrDecoder = new StringDecoder('utf8');
  private stderr = '';
  private lines: string[] = [];
  private exitInfo: { code: number | null; signal: NodeJS.Signals | null } | null = null;
  private pending: {
    resolve: (line: string) => void;
    reject: (error: Error) => void;
    timer: NodeJS.Timeout;
  } | null = null;

  constructor(private readonly config: Config) {}

  private fail(error: Error): void {
    if (!this.pending) return;
    const pending = this.pending;
    this.pending = null;
    clearTimeout(pending.timer);
    pending.reject(error);
  }

  private exitMessage(): string {
    const info = this.exitInfo;
    const code = info?.code ?? null;
    const signal = info?.signal ?? null;
    const detail = this.stderr.trim();
    return `串口桥接进程已退出（code=${code ?? 'null'}${signal ? `，signal=${signal}` : ''}）${detail ? `：${truncate(detail, 300)}` : ''}`;
  }

  private onData(chunk: Buffer | string): void {
    // 按行切分前必须跨 chunk 解码：多字节 UTF-8 字符被分片切开时，
    // 逐块 toString 会把它变成替换字符，导致 JSON 期望永远对不上。
    this.buffer += typeof chunk === 'string' ? chunk : this.decoder.write(chunk);
    let index = this.buffer.indexOf('\n');
    while (index >= 0) {
      const line = this.buffer.slice(0, index).replace(/\r$/, '');
      this.buffer = this.buffer.slice(index + 1);
      if (this.pending) {
        const pending = this.pending;
        this.pending = null;
        clearTimeout(pending.timer);
        pending.resolve(line);
      } else {
        this.lines.push(line);
        if (this.lines.length > 100) this.lines.shift();
      }
      index = this.buffer.indexOf('\n');
    }
  }

  async connect(timeoutMs: number): Promise<void> {
    if (this.child) return;
    if (this.exitInfo) throw new Error(this.exitMessage());
    const serial = this.config.embedded.serial;
    if (!serial) {
      throw new Error('embedded.transport=serial 缺少 embedded.serial 配置');
    }
    this.stderr = '';
    this.stderrDecoder = new StringDecoder('utf8');
    this.buffer = '';
    this.decoder = new StringDecoder('utf8');
    this.lines.length = 0;
    const child = spawn(serial.bridgeCommand, serial.bridgeArgs, {
      cwd: this.config.configDir,
      env: {
        ...process.env,
        EYEGUARD_SERIAL_DEVICE: serial.device ?? '',
        EYEGUARD_SERIAL_BAUD: serial.baudRate === undefined ? '' : String(serial.baudRate),
      },
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    this.child = child;
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.child === child) this.child = null;
        // 启动超时后保留退出原因，避免下一次 connect 静默重启并掩盖故障。
        if (!this.exitInfo) {
          this.exitInfo = { code: null, signal: null };
          this.stderr = truncate(`启动超时（${timeoutMs}ms）`, 300);
        }
        child.kill();
        reject(new Error(`串口桥接进程启动超时（${timeoutMs}ms）`));
      }, timeoutMs);
      child.once('spawn', () => {
        clearTimeout(timer);
        // spawn 之后的 error（例如 kill 信号发送失败）没有监听器会变成
        // uncaughtException；转成当前会话的失败原因。
        child.off('error', onSpawnError);
        child.on('error', (error) => {
          if (this.child !== child) return;
          this.exitInfo = { code: null, signal: null };
          this.stderr = truncate(`桥接进程错误：${error.message}`, 300);
          this.fail(new Error(this.exitMessage()));
        });
        resolve();
      });
      const onSpawnError = (error: Error): void => {
        clearTimeout(timer);
        if (this.child === child) this.child = null;
        reject(new Error(`串口桥接进程启动失败：${error.message}`));
      };
      child.once('error', onSpawnError);
      child.stdout.on('data', (chunk) => {
        // 已被 kill/替换的旧进程数据必须丢弃，否则会污染新进程的首帧。
        if (this.child === child) this.onData(chunk);
      });
      child.stdin.on('error', (error) => {
        this.fail(new Error(this.exitInfo
          ? this.exitMessage()
          : `串口桥接进程 stdin 写入失败：${error.message}`));
      });
      child.stderr.on('data', (chunk) => {
        if (this.child !== child) return;
        this.stderr = truncate(this.stderr + (typeof chunk === 'string' ? chunk : this.stderrDecoder.write(chunk)), 4000);
      });
      child.once('exit', (code, signal) => {
        // 只处理当前子进程；超时 kill 或已切换到新进程时，旧进程的 exit 事件必须忽略。
        if (this.child !== child) return;
        this.child = null;
        this.exitInfo = { code, signal };
        this.fail(new Error(this.exitMessage()));
      });
    });
    if (this.exitInfo) throw new Error(this.exitMessage());
  }

  async exchange(
    send: string,
    timeoutMs: number,
  ): Promise<EmbeddedExchangeOutcome> {
    await this.connect(timeoutMs);
    const child = this.child;
    if (!child) {
      throw new Error(this.exitInfo ? this.exitMessage() : '串口桥接进程不可用');
    }
    const started = Date.now();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending = null;
        this.kill();
        resolve({ rttMs: Date.now() - started, timeout: true });
      }, timeoutMs);
      this.pending = {
        resolve: (line) => resolve({ response: line, rttMs: Date.now() - started }),
        reject,
        timer,
      };
      try {
        child.stdin.write(send.endsWith('\n') ? send : `${send}\n`);
      } catch (error) {
        clearTimeout(timer);
        this.pending = null;
        reject(error as Error);
        return;
      }
      // 桥接进程可能在 connect 之后、pending 建立之前就退出；此时不能再等满超时。
      if (this.exitInfo) {
        clearTimeout(timer);
        this.pending = null;
        reject(new Error(this.exitMessage()));
      }
    });
  }

  private kill(): void {
    const child = this.child;
    this.child = null;
    this.exitInfo = null;
    this.buffer = '';
    this.decoder = new StringDecoder('utf8');
    this.lines.length = 0;
    if (!child) return;
    try {
      child.stdin.end();
    } catch {
      // 忽略：进程可能已经退出，下面仍会尝试 kill。
    }
    child.kill();
  }

  close(): void {
    this.fail(new Error('会话已关闭'));
    this.kill();
  }
}

export function createEmbeddedSession(config: Config): EmbeddedSession {
  return config.embedded.transport === 'serial'
    ? new EmbeddedSerialSession(config)
    : new EmbeddedTcpSession(config);
}

export function describeEmbeddedFrame(action: EmbeddedFrameAction): string {
  return `frame ${truncate(action.send.replace(/\s+/g, ' '), 80)}`;
}

export function describeEmbeddedHilAction(
  action: EmbeddedHilPowerAction | EmbeddedHilFirmwareAction,
): string {
  if (action.kind === 'hil_power') return `HIL 掉电 ${action.offMs}ms`;
  return `HIL 固件 ${action.action} ${action.version}`;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function probeTcp(host: string, port: number, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port });
    socket.setTimeout(timeoutMs);
    const done = (ok: boolean): void => {
      socket.destroy();
      resolve(ok);
    };
    socket.once('connect', () => done(true));
    socket.once('timeout', () => done(false));
    socket.once('error', () => done(false));
  });
}

export async function waitForTcp(host: string, port: number, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() <= deadline) {
    if (await probeTcp(host, port, Math.min(500, timeoutMs))) return;
    await delay(100);
  }
  throw new Error(`等待 ${host}:${port} 就绪超时（${timeoutMs}ms）`);
}

export function computeEmbeddedTiming(frames: EmbeddedFrameRecord[]): EmbeddedTimingStats {
  const rtts = frames.flatMap((frame) => (frame.rttMs === undefined ? [] : [frame.rttMs]));
  if (rtts.length === 0) {
    return { count: 0, minRttMs: 0, p50RttMs: 0, p95RttMs: 0, maxRttMs: 0, jitterMs: 0 };
  }
  const sorted = [...rtts].sort((left, right) => left - right);
  const percentile = (ratio: number): number => sorted[
    Math.min(sorted.length - 1, Math.max(0, Math.ceil(ratio * sorted.length) - 1))
  ]!;
  const minRttMs = sorted[0]!;
  const maxRttMs = sorted[sorted.length - 1]!;
  return {
    count: rtts.length,
    minRttMs,
    p50RttMs: percentile(0.5),
    p95RttMs: percentile(0.95),
    maxRttMs,
    jitterMs: maxRttMs - minRttMs,
  };
}

function deepEqual(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (typeof left !== typeof right) return false;
  if (Array.isArray(left) && Array.isArray(right)) {
    if (left.length !== right.length) return false;
    return left.every((item, index) => deepEqual(item, right[index]));
  }
  if (left && right && typeof left === 'object' && typeof right === 'object' && !Array.isArray(left) && !Array.isArray(right)) {
    const leftKeys = Object.keys(left as Record<string, unknown>).sort();
    const rightKeys = Object.keys(right as Record<string, unknown>).sort();
    if (!deepEqual(leftKeys, rightKeys)) return false;
    return leftKeys.every((key) => deepEqual(
      (left as Record<string, unknown>)[key],
      (right as Record<string, unknown>)[key],
    ));
  }
  return false;
}

function evaluateExpectation(
  action: EmbeddedFrameAction,
  response: string,
): { ok: boolean; error?: string; expectation?: unknown } {
  if (action.expectJson === undefined && action.expectText === undefined) {
    return { ok: true };
  }
  if (action.expectJson !== undefined) {
    try {
      const parsed = JSON.parse(response) as unknown;
      if (deepEqual(parsed, action.expectJson)) {
        return { ok: true, expectation: action.expectJson };
      }
      return {
        ok: false,
        expectation: action.expectJson,
        error: `响应 JSON 与预期不一致：预期 ${truncate(JSON.stringify(action.expectJson), 200)}，实际 ${truncate(JSON.stringify(parsed), 300)}`,
      };
    } catch (error) {
      return {
        ok: false,
        expectation: action.expectJson,
        error: `响应不是合法 JSON：${truncate((error as Error).message, 200)}`,
      };
    }
  }
  if (!response.includes(action.expectText!)) {
    return {
      ok: false,
      expectation: action.expectText,
      error: `响应不包含预期文本「${action.expectText}」`,
    };
  }
  return { ok: true, expectation: action.expectText };
}

export async function executeEmbeddedFrame(
  config: Config,
  action: EmbeddedFrameAction,
  session: EmbeddedSession,
  options: { sceneName: string; sceneDir: string; runDir: string; index: number },
): Promise<EmbeddedFrameRecord> {
  const name = safeSegment(action.name ?? `frame-${options.index}`);
  const timeoutMs = action.timeoutMs ?? config.embedded.timeoutMs;
  const artifactAbs = path.join(
    options.sceneDir,
    'embedded',
    'frames',
    `${String(options.index).padStart(2, '0')}-${name}.json`,
  );
  await ensureDir(path.dirname(artifactAbs));
  const capturedAt = nowIso();

  let record: EmbeddedFrameRecord;
  try {
    const outcome = await session.exchange(action.send, timeoutMs);
    if (outcome.timeout) {
      record = {
        index: options.index,
        name,
        sent: action.send,
        status: 'timeout',
        ...(action.expectWithinMs !== undefined ? { expectWithinMs: action.expectWithinMs } : {}),
        error: `等待响应超时（${timeoutMs}ms）`,
        artifact: '',
      };
    } else {
      const response = outcome.response ?? '';
      const expectation = evaluateExpectation(action, response);
      let status: EmbeddedFrameStatus = expectation.ok ? 'ok' : 'mismatch';
      let error = expectation.error;
      if (
        status === 'ok'
        && action.expectWithinMs !== undefined
        && outcome.rttMs > action.expectWithinMs
      ) {
        status = 'mismatch';
        error = `往返耗时 ${outcome.rttMs}ms 超过预期 ${action.expectWithinMs}ms`;
      }
      record = {
        index: options.index,
        name,
        sent: action.send,
        response,
        status,
        rttMs: outcome.rttMs,
        ...(action.expectWithinMs !== undefined ? { expectWithinMs: action.expectWithinMs } : {}),
        ...(expectation.expectation !== undefined ? { expectation: expectation.expectation } : {}),
        ...(error ? { error } : {}),
        artifact: '',
      };
    }
  } catch (error) {
    const isTimeout = (error as Error & { timeout?: boolean }).timeout === true;
    record = {
      index: options.index,
      name,
      sent: action.send,
      status: isTimeout ? 'timeout' : 'error',
      ...(action.expectWithinMs !== undefined ? { expectWithinMs: action.expectWithinMs } : {}),
      error: truncate((error as Error).message ?? String(error), 300),
      artifact: '',
    };
  }

  await writeJson(artifactAbs, redactObject({
    schema_version: 'eyeguard.embedded-frame/1',
    scene: options.sceneName,
    index: options.index,
    name,
    mode: config.embedded.mode,
    transport: config.embedded.transport,
    host: config.embedded.transport === 'serial' ? null : config.embedded.host,
    port: config.embedded.transport === 'serial' ? null : config.embedded.port,
    ...(config.embedded.serial
      ? {
        serial: {
          bridge_command: config.embedded.serial.bridgeCommand,
          device: config.embedded.serial.device ?? null,
          baud_rate: config.embedded.serial.baudRate ?? null,
        },
      }
      : {}),
    sent: action.send,
    response: record.response ?? null,
    status: record.status,
    rtt_ms: record.rttMs ?? null,
    expect_within_ms: record.expectWithinMs ?? null,
    expectation: record.expectation ?? null,
    error: record.error ?? null,
    captured_at: capturedAt,
  }));

  return { ...record, artifact: relativeTo(options.runDir, artifactAbs) };
}

export interface EmbeddedHilOutcome {
  record: EmbeddedHilRecord;
  frame?: EmbeddedFrameRecord;
  session?: EmbeddedTcpSession;
}

interface HilControlOutcome {
  ok: boolean;
  status: number;
  data: unknown;
  error?: string;
}

async function postHilControl(
  config: Config,
  endpoint: string,
  body: Record<string, unknown>,
): Promise<HilControlOutcome> {
  const hil = config.embedded.hil;
  if (!hil) {
    return { ok: false, status: 0, data: null, error: '未配置 embedded.hil' };
  }
  try {
    const response = await fetch(`${hil.controlUrl}${endpoint}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(hil.token ? { authorization: `Bearer ${hil.token}` } : {}),
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(hil.timeoutMs),
    });
    const text = await response.text();
    let data: unknown = text;
    try {
      data = text === '' ? null : JSON.parse(text);
    } catch {
      // 非 JSON 响应保留原文，便于定位夹具问题
    }
    if (!response.ok) {
      return {
        ok: false,
        status: response.status,
        data,
        error: `HIL 控制接口返回 HTTP ${response.status}`,
      };
    }
    if (data && typeof data === 'object' && (data as Record<string, unknown>).ok === false) {
      const message = (data as Record<string, unknown>).error;
      return {
        ok: false,
        status: response.status,
        data,
        error: typeof message === 'string' ? message : '夹具报告执行失败',
      };
    }
    return { ok: true, status: response.status, data };
  } catch (error) {
    const cause = (error as Error & { cause?: Error }).cause;
    const detail = [ (error as Error).message, cause?.message ].filter(Boolean).join('：');
    const message = (error as Error).name === 'TimeoutError'
      ? `HIL 控制接口超时（${hil.timeoutMs}ms）`
      : truncate(detail || String(error), 300);
    return { ok: false, status: 0, data: null, error: message };
  }
}

async function executeEmbeddedHil(
  config: Config,
  kind: 'power' | 'firmware',
  endpoint: string,
  fallbackName: string,
  request: Record<string, unknown>,
  action: EmbeddedHilPowerAction | EmbeddedHilFirmwareAction,
  options: { sceneName: string; sceneDir: string; runDir: string; index: number },
): Promise<EmbeddedHilOutcome> {
  const started = Date.now();
  const name = safeSegment(action.name ?? fallbackName);
  const artifactAbs = path.join(
    options.sceneDir,
    'embedded',
    'hil',
    `${String(options.index).padStart(2, '0')}-${name}.json`,
  );
  await ensureDir(path.dirname(artifactAbs));

  const control = await postHilControl(config, endpoint, request);
  let status: EmbeddedHilRecord['status'] = control.ok ? 'ok' : 'error';
  let error = control.ok ? undefined : control.error;
  let frame: EmbeddedFrameRecord | undefined;
  let session: EmbeddedTcpSession | undefined;

  if (control.ok && action.frame) {
    try {
      const waitMs = action.kind === 'hil_power' ? action.waitReadyMs : 5000;
      await waitForTcp(config.embedded.host, config.embedded.port, waitMs);
      session = new EmbeddedTcpSession(config);
      frame = await executeEmbeddedFrame(
        config,
        { ...action.frame, kind: 'frame' },
        session,
        options,
      );
      if (frame.status !== 'ok') {
        status = 'mismatch';
        error = frame.error ?? `验证帧状态为 ${frame.status}`;
      }
    } catch (failure) {
      status = 'mismatch';
      error = truncate((failure as Error).message ?? String(failure), 300);
      session?.close();
      session = undefined;
    }
  }

  if (control.ok && status === 'ok') {
    const payload = control.data;
    if (payload && typeof payload === 'object') {
      const record = payload as Record<string, unknown>;
      if (record.ready === false) {
        status = 'mismatch';
        error = '夹具报告设备未就绪';
      } else if (
        kind === 'firmware'
        && typeof record.version === 'string'
        && record.version !== request.version
      ) {
        status = 'mismatch';
        error = `固件版本不符：期望 ${String(request.version)}，实际 ${record.version}`;
      }
    }
  }

  if (session && status !== 'ok') {
    session.close();
    session = undefined;
  }

  const record: EmbeddedHilRecord = {
    index: options.index,
    kind,
    name,
    status,
    request,
    ...(control.data !== null && control.data !== undefined ? { response: control.data } : {}),
    ...(control.status > 0 ? { httpStatus: control.status } : {}),
    ...(frame ? { frame } : {}),
    ...(error ? { error } : {}),
    artifact: '',
    durationMs: Date.now() - started,
  };

  await writeJson(artifactAbs, redactObject({
    schema_version: 'eyeguard.embedded-hil/1',
    scene: options.sceneName,
    index: options.index,
    kind,
    name,
    request,
    response: record.response ?? null,
    http_status: record.httpStatus ?? null,
    status,
    frame: frame ?? null,
    error: error ?? null,
    duration_ms: record.durationMs,
    captured_at: nowIso(),
  }));

  return {
    record: { ...record, artifact: relativeTo(options.runDir, artifactAbs) },
    ...(frame ? { frame } : {}),
    ...(session ? { session } : {}),
  };
}

export async function executeEmbeddedHilPower(
  config: Config,
  action: EmbeddedHilPowerAction,
  options: { sceneName: string; sceneDir: string; runDir: string; index: number },
): Promise<EmbeddedHilOutcome> {
  return executeEmbeddedHil(
    config,
    'power',
    '/power',
    `power-${options.index}`,
    { off_ms: action.offMs, wait_ready_ms: action.waitReadyMs },
    action,
    options,
  );
}

export async function executeEmbeddedHilFirmware(
  config: Config,
  action: EmbeddedHilFirmwareAction,
  options: { sceneName: string; sceneDir: string; runDir: string; index: number },
): Promise<EmbeddedHilOutcome> {
  return executeEmbeddedHil(
    config,
    'firmware',
    '/firmware',
    `firmware-${options.index}`,
    { action: action.action, version: action.version },
    action,
    options,
  );
}

export async function readEmbeddedLogs(config: Config): Promise<DesktopLogInfo[]> {
  const logs: DesktopLogInfo[] = [];
  for (const entry of config.embedded.logs) {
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
        const maxBytes = Math.max(1, config.embedded.maxLogBytes);
        const start = Math.max(0, info.size - maxBytes);
        const length = Math.max(0, Math.min(maxBytes, info.size - start));
        const buffer = Buffer.alloc(length);
        if (length > 0) {
          let offsetBytes = 0;
          while (offsetBytes < length) {
            const { bytesRead } = await handle.read(buffer, offsetBytes, length - offsetBytes, start + offsetBytes);
            if (bytesRead === 0) break;
            offsetBytes += bytesRead;
          }
        }
        // 从多字节字符中间开始截断时跳过续字节，避免首字符变成替换符。
        let offset = 0;
        while (offset < buffer.length && (buffer[offset]! & 0xc0) === 0x80) offset += 1;
        logs.push({
          path: entry,
          exists: true,
          text: buffer.subarray(offset).toString('utf8'),
          ...(info.size > maxBytes ? { truncated: true } : {}),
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

export function summarizeEmbedded(
  frames: EmbeddedFrameRecord[],
  mode: 'simulation' | 'log' | 'hil',
  hilActions: EmbeddedHilRecord[] = [],
  timing: EmbeddedTimingStats = computeEmbeddedTiming(frames),
): string {
  if (mode === 'log') return '纯日志模式：未建立协议连接，只保留日志证据';
  if (frames.length === 0 && mode === 'simulation') return '仿真模式：没有发送任何帧';
  const ok = frames.filter((frame) => frame.status === 'ok').length;
  const failed = frames.length - ok;
  const timingText = timing.count > 0
    ? `，RTT p50 ${timing.p50RttMs}ms / p95 ${timing.p95RttMs}ms / 抖动 ${timing.jitterMs}ms`
    : '';
  if (mode === 'hil') {
    const hilOk = hilActions.filter((action) => action.status === 'ok').length;
    const hilFailed = hilActions.length - hilOk;
    return `HIL 模式：${frames.length} 帧，通过 ${ok}，失败 ${failed}；HIL 控制 ${hilActions.length} 次，通过 ${hilOk}，失败 ${hilFailed}${timingText}`;
  }
  return `仿真模式：${frames.length} 帧，通过 ${ok}，失败 ${failed}${timingText}`;
}

export async function writeEmbeddedResult(
  config: Config,
  sceneName: string,
  frames: EmbeddedFrameRecord[],
  logs: DesktopLogInfo[],
  sceneDir: string,
  runDir: string,
  hilActions: EmbeddedHilRecord[] = [],
): Promise<EmbeddedResult> {
  const mode: EmbeddedResult['mode'] = config.embedded.mode;
  const artifactAbs = path.join(sceneDir, 'embedded', 'summary.json');
  await ensureDir(path.dirname(artifactAbs));
  const timing = computeEmbeddedTiming(frames);
  const summary = summarizeEmbedded(frames, mode, hilActions, timing);
  const hilVerified = hilActions.length > 0
    && hilActions.every((action) => action.status === 'ok')
    && hilActions.some((action) => action.frame?.status === 'ok');
  const hil: EmbeddedHilSummary | undefined = mode === 'hil'
    ? {
      controlUrl: config.embedded.hil?.controlUrl ?? '',
      reliability: hilVerified ? 'high' : 'low',
      actions: hilActions,
      timing,
    }
    : undefined;
  await writeJson(artifactAbs, redactObject({
    schema_version: mode === 'hil' ? 'eyeguard.embedded/2' : 'eyeguard.embedded/1',
    scene: sceneName,
    mode,
    transport: mode === 'log' ? null : config.embedded.transport,
    host: mode === 'log' || config.embedded.transport === 'serial' ? null : config.embedded.host,
    port: mode === 'log' || config.embedded.transport === 'serial' ? null : config.embedded.port,
    ...(config.embedded.serial
      ? {
        serial: {
          bridge_command: config.embedded.serial.bridgeCommand,
          device: config.embedded.serial.device ?? null,
          baud_rate: config.embedded.serial.baudRate ?? null,
        },
      }
      : {}),
    frames,
    logs,
    ...(hil ? { hil } : {}),
    summary,
    captured_at: nowIso(),
  }));
  return {
    mode,
    ...(mode !== 'log' ? { transport: config.embedded.transport } : {}),
    frames,
    logs,
    ...(hil ? { hil } : {}),
    summary,
    artifact: relativeTo(runDir, artifactAbs),
  };
}
