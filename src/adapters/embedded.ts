import { existsSync } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import type {
  Config,
  DesktopLogInfo,
  EmbeddedFrameAction,
  EmbeddedFrameRecord,
  EmbeddedFrameStatus,
  EmbeddedResult,
} from '../types.js';
import { ensureDir, nowIso, relativeTo, safeSegment, truncate, writeJson } from '../util.js';

export class EmbeddedTcpSession {
  private socket: net.Socket | null = null;
  private buffer = '';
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
    this.buffer += typeof chunk === 'string' ? chunk : chunk.toString('utf8');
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
      }
      index = this.buffer.indexOf('\n');
    }
  }

  async connect(timeoutMs: number): Promise<void> {
    if (this.socket) return;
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
      socket.on('data', (chunk) => this.onData(chunk));
      socket.on('error', (error) => {
        clearTimeout(timer);
        this.fail(error);
        if (!this.socket) reject(error);
      });
      socket.on('close', () => {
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
  }
}

export function describeEmbeddedFrame(action: EmbeddedFrameAction): string {
  return `frame ${truncate(action.send.replace(/\s+/g, ' '), 80)}`;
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
        error: `响应 JSON 与预期不一致：实际 ${truncate(JSON.stringify(parsed), 300)}`,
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
  session: EmbeddedTcpSession,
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

  await writeJson(artifactAbs, {
    schema_version: 'eyeguard.embedded-frame/1',
    scene: options.sceneName,
    index: options.index,
    name,
    mode: config.embedded.mode,
    host: config.embedded.host,
    port: config.embedded.port,
    sent: action.send,
    response: record.response ?? null,
    status: record.status,
    rtt_ms: record.rttMs ?? null,
    expect_within_ms: record.expectWithinMs ?? null,
    expectation: record.expectation ?? null,
    error: record.error ?? null,
    captured_at: capturedAt,
  });

  return { ...record, artifact: relativeTo(options.runDir, artifactAbs) };
}

export async function readEmbeddedLogs(config: Config): Promise<DesktopLogInfo[]> {
  const logs: DesktopLogInfo[] = [];
  for (const entry of config.embedded.logs) {
    const filePath = path.isAbsolute(entry) ? entry : path.resolve(config.configDir, entry);
    try {
      const info = await stat(filePath);
      const text = await readFile(filePath, 'utf8');
      logs.push({
        path: entry,
        exists: true,
        text: text.length > config.embedded.maxLogBytes ? text.slice(-config.embedded.maxLogBytes) : text,
        ...(info.size > config.embedded.maxLogBytes ? { error: '日志已截断' } : {}),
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

export function summarizeEmbedded(frames: EmbeddedFrameRecord[], mode: 'simulation' | 'log'): string {
  if (mode === 'log') return '纯日志模式：未建立协议连接，只保留日志证据';
  if (frames.length === 0) return '仿真模式：没有发送任何帧';
  const ok = frames.filter((frame) => frame.status === 'ok').length;
  const failed = frames.length - ok;
  const rtts = frames.flatMap((frame) => (frame.rttMs === undefined ? [] : [frame.rttMs]));
  const maxRtt = rtts.length > 0 ? Math.max(...rtts) : 0;
  return `仿真模式：${frames.length} 帧，通过 ${ok}，失败 ${failed}，最大往返 ${maxRtt}ms`;
}

export async function writeEmbeddedResult(
  config: Config,
  sceneName: string,
  frames: EmbeddedFrameRecord[],
  logs: DesktopLogInfo[],
  sceneDir: string,
  runDir: string,
): Promise<EmbeddedResult> {
  const mode = config.embedded.mode === 'log' ? 'log' : 'simulation';
  const artifactAbs = path.join(sceneDir, 'embedded', 'summary.json');
  await ensureDir(path.dirname(artifactAbs));
  const summary = summarizeEmbedded(frames, mode);
  await writeJson(artifactAbs, {
    schema_version: 'eyeguard.embedded/1',
    scene: sceneName,
    mode,
    transport: mode === 'simulation' ? config.embedded.transport : null,
    host: mode === 'simulation' ? config.embedded.host : null,
    port: mode === 'simulation' ? config.embedded.port : null,
    frames,
    logs,
    summary,
    captured_at: nowIso(),
  });
  return {
    mode,
    ...(mode === 'simulation' ? { transport: config.embedded.transport } : {}),
    frames,
    logs,
    summary,
    artifact: relativeTo(runDir, artifactAbs),
  };
}
