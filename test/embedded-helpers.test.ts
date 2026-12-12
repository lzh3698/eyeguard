import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';

import {
  EmbeddedTcpSession,
  computeEmbeddedTiming,
  describeEmbeddedFrame,
  describeEmbeddedHilAction,
  executeEmbeddedFrame,
  executeEmbeddedHilFirmware,
  executeEmbeddedHilPower,
  readEmbeddedLogs,
  summarizeEmbedded,
  waitForTcp,
  writeEmbeddedResult,
  type EmbeddedSession,
} from '../src/adapters/embedded.js';
import type {
  Config,
  EmbeddedFrameAction,
  EmbeddedFrameRecord,
  EmbeddedHilRecord,
} from '../src/types.js';

function baseConfig(configDir: string, overrides: Record<string, unknown> = {}): Config {
  return {
    configDir,
    embedded: {
      mode: 'simulation',
      transport: 'serial',
      host: '127.0.0.1',
      port: 0,
      serial: {
        bridgeCommand: 'node',
        bridgeArgs: [],
        device: 'COM3',
        baudRate: 115200,
      },
      timeoutMs: 1000,
      logs: [],
      maxLogBytes: 1024,
      ...overrides,
    },
  } as unknown as Config;
}

class FakeSession implements EmbeddedSession {
  closed = 0;
  constructor(
    private readonly outcome:
      | { response?: string; rttMs?: number; timeout?: boolean }
      | Error,
  ) {}

  async connect(): Promise<void> {
    // 测试不需要真实连接
  }

  async exchange(): Promise<{ response?: string; rttMs: number; timeout?: boolean }> {
    if (this.outcome instanceof Error) throw this.outcome;
    return {
      ...(this.outcome.response === undefined ? {} : { response: this.outcome.response }),
      rttMs: this.outcome.rttMs ?? 10,
      ...(this.outcome.timeout ? { timeout: true } : {}),
    };
  }

  close(): void {
    this.closed += 1;
  }
}

async function withDir(run: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'eyeguard-embedded-helpers-'));
  try {
    await run(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function frameOptions(dir: string, index: number, sceneName = 'scene') {
  return {
    sceneName,
    sceneDir: path.join(dir, 'scene'),
    runDir: dir,
    index,
  };
}

// 覆盖 frame 记录的全部状态分支：ok、JSON 不一致、非法 JSON、文本不符、RTT 超限、超时、异常。
test('embedded 帧执行器覆盖 ok/mismatch/timeout/error 全部分支', async () => {
  await withDir(async (dir) => {
    const config = baseConfig(dir);
    const cases: Array<{
      action: EmbeddedFrameAction;
      session: FakeSession;
      status: string;
      error?: RegExp;
    }> = [
      {
        action: { kind: 'frame', send: 'a', expectJson: { ok: true } },
        session: new FakeSession({ response: '{"ok":true}', rttMs: 5 }),
        status: 'ok',
      },
      {
        action: { kind: 'frame', send: 'b', expectJson: { ok: true } },
        session: new FakeSession({ response: '{"ok":false}' }),
        status: 'mismatch',
        error: /响应 JSON 与预期不一致/,
      },
      {
        action: { kind: 'frame', send: 'c', expectJson: { ok: true } },
        session: new FakeSession({ response: 'not-json' }),
        status: 'mismatch',
        error: /响应不是合法 JSON/,
      },
      {
        action: { kind: 'frame', send: 'd', expectText: 'READY' },
        session: new FakeSession({ response: 'BUSY' }),
        status: 'mismatch',
        error: /响应不包含预期文本/,
      },
      {
        action: { kind: 'frame', send: 'e', expectText: 'OK', expectWithinMs: 3 },
        session: new FakeSession({ response: 'OK', rttMs: 50 }),
        status: 'mismatch',
        error: /往返耗时 50ms 超过预期 3ms/,
      },
      {
        action: { kind: 'frame', send: 'f', expectText: 'OK' },
        session: new FakeSession({ timeout: true }),
        status: 'timeout',
        error: /等待响应超时/,
      },
      {
        action: { kind: 'frame', send: 'g', expectText: 'OK' },
        session: new FakeSession(Object.assign(new Error('端口已断开'), { timeout: true })),
        status: 'timeout',
      },
      {
        action: { kind: 'frame', send: 'h', expectText: 'OK' },
        session: new FakeSession(new Error('设备错误')),
        status: 'error',
        error: /设备错误/,
      },
    ];
    for (const [index, item] of cases.entries()) {
      const record = await executeEmbeddedFrame(config, item.action, item.session, frameOptions(dir, index));
      assert.equal(record.status, item.status, `${item.action.send} 状态`);
      if (item.error) assert.match(record.error ?? '', item.error);
      const artifactPath = path.join(dir, record.artifact);
      const artifact = JSON.parse(await readFile(artifactPath, 'utf8'));
      assert.equal(artifact.status, item.status);
      assert.equal(artifact.sent, item.action.send);
    }
  });
});

test('embedded RTT 统计覆盖空集合与分位数', () => {
  assert.deepEqual(computeEmbeddedTiming([]), {
    count: 0,
    minRttMs: 0,
    p50RttMs: 0,
    p95RttMs: 0,
    maxRttMs: 0,
    jitterMs: 0,
  });
  const frames = [10, 20, 30, 40].map((rttMs, index) => ({
    index,
    name: `f${index}`,
    sent: 'x',
    status: 'ok' as const,
    rttMs,
    artifact: '',
  }));
  const timing = computeEmbeddedTiming([...frames, { index: 9, name: 'f9', sent: 'x', status: 'timeout' as const, artifact: '' }]);
  assert.equal(timing.count, 4);
  assert.equal(timing.minRttMs, 10);
  assert.equal(timing.maxRttMs, 40);
  assert.equal(timing.p50RttMs, 20);
  assert.equal(timing.p95RttMs, 40);
  assert.equal(timing.jitterMs, 30);
});

test('embedded 描述文本与摘要覆盖 log/仿真/HIL 模式', () => {
  assert.equal(describeEmbeddedFrame({ kind: 'frame', send: 'a   b' }), 'frame a b');
  assert.equal(
    describeEmbeddedHilAction({ kind: 'hil_power', offMs: 100, waitReadyMs: 200 }),
    'HIL 掉电 100ms',
  );
  assert.equal(
    describeEmbeddedHilAction({ kind: 'hil_firmware', action: 'flash', version: '1.2.3' }),
    'HIL 固件 flash 1.2.3',
  );
  assert.match(summarizeEmbedded([], 'log'), /纯日志模式/);
  assert.match(summarizeEmbedded([], 'simulation'), /没有发送任何帧/);
  const okFrame: EmbeddedFrameRecord = {
    index: 0, name: 'f', sent: 'x', response: 'y', status: 'ok', rttMs: 10, artifact: '',
  };
  assert.match(summarizeEmbedded([okFrame], 'simulation'), /通过 1，失败 0/);
  assert.match(
    summarizeEmbedded([okFrame], 'hil', [
      { index: 0, kind: 'power', name: 'p', status: 'ok', request: {}, artifact: '', durationMs: 1 },
    ]),
    /HIL 控制 1 次，通过 1，失败 0/,
  );
});

test('embedded 日志读取覆盖存在/截断/缺失/非文件错误', async () => {
  await withDir(async (dir) => {
    const small = path.join(dir, 'small.log');
    const big = path.join(dir, 'big.log');
    await writeFile(small, 'hello', 'utf8');
    await writeFile(big, 'x'.repeat(100), 'utf8');
    await mkdir(path.join(dir, 'a-directory'));
    const config = baseConfig(dir, {
      logs: [small, 'big.log', 'missing.log', 'a-directory'],
      maxLogBytes: 10,
    });
    const logs = await readEmbeddedLogs(config);
    assert.equal(logs[0]!.exists, true);
    assert.equal(logs[0]!.text, 'hello');
    assert.equal(logs[1]!.text.length, 10);
    assert.equal(logs[1]!.truncated, true);
    assert.equal(logs[1]!.error, undefined);
    assert.equal(logs[2]!.exists, false);
    assert.equal(logs[2]!.error, '日志文件不存在');
    assert.equal(logs[3]!.exists, true);
    assert.ok(logs[3]!.error && logs[3]!.error !== '日志文件不存在');
  });
});

test('embedded 结果写入覆盖 simulation/log/hil 三种模式', async () => {
  await withDir(async (dir) => {
    const frames: EmbeddedFrameRecord[] = [
      { index: 0, name: 'f', sent: 'x', response: 'y', status: 'ok', rttMs: 9, artifact: '' },
    ];
    const logs = [{ path: 'a.log', exists: true, text: 'log' }];
    for (const mode of ['simulation', 'log', 'hil'] as const) {
      const config = baseConfig(dir, mode === 'hil'
        ? {
          mode,
          hil: { controlUrl: 'http://127.0.0.1:1', timeoutMs: 100 },
        }
        : { mode });
      const hilActions: EmbeddedHilRecord[] = mode === 'hil'
        ? [{
          index: 0,
          kind: 'power',
          name: 'p',
          status: 'ok',
          request: { off_ms: 10 },
          artifact: '',
          durationMs: 1,
          frame: frames[0]!,
        }]
        : [];
      const sceneDir = path.join(dir, `scene-${mode}`);
      const result = await writeEmbeddedResult(config, 'scene', frames, logs, sceneDir, dir, hilActions);
      assert.equal(result.mode, mode);
      const artifact = JSON.parse(await readFile(path.join(dir, result.artifact), 'utf8'));
      assert.equal(artifact.mode, mode);
      if (mode === 'hil') assert.equal(artifact.hil.reliability, 'high');
    }
  });
});

test('embedded TCP 会话覆盖正常收发/超时/连接拒绝', async () => {
  const server = net.createServer((socket) => {
    socket.on('data', (chunk) => socket.write(chunk));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  const dir = await mkdtemp(path.join(os.tmpdir(), 'eyeguard-embedded-tcp-'));
  try {
    const config = baseConfig(dir, { transport: 'tcp', host: '127.0.0.1', port, serial: undefined });
    const session = new EmbeddedTcpSession(config);
    const outcome = await session.exchange('ping', 1000);
    assert.equal(outcome.response, 'ping');
    session.close();

    const silent = net.createServer((socket) => {
      // 接受连接但不响应；必须 resume 才能感知客户端销毁后的 EOF
      socket.resume();
    });
    await new Promise<void>((resolve) => silent.listen(0, '127.0.0.1', resolve));
    const silentPort = (silent.address() as AddressInfo).port;
    const silentConfig = baseConfig(dir, { transport: 'tcp', host: '127.0.0.1', port: silentPort, serial: undefined });
    const silentSession = new EmbeddedTcpSession(silentConfig);
    const timedOut = await silentSession.exchange('ping', 200);
    assert.equal(timedOut.timeout, true);
    silentSession.close();
    await new Promise<void>((resolve) => silent.close(() => resolve()));

    const closed = net.createServer();
    await new Promise<void>((resolve) => closed.listen(0, '127.0.0.1', resolve));
    const closedPort = (closed.address() as AddressInfo).port;
    await new Promise<void>((resolve) => closed.close(() => resolve()));
    const refused = new EmbeddedTcpSession(baseConfig(dir, { transport: 'tcp', host: '127.0.0.1', port: closedPort, serial: undefined }));
    await assert.rejects(() => refused.exchange('ping', 500), /ECONNREFUSED|连接/);
    refused.close();
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(dir, { recursive: true, force: true });
  }
});

test('embedded waitForTcp 成功与超时', async () => {
  const server = net.createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  try {
    await waitForTcp('127.0.0.1', port, 500);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  await assert.rejects(() => waitForTcp('127.0.0.1', 1, 300), /就绪超时/);
});

interface HilServer {
  port: number;
  paths: string[];
  authorization: Array<string | undefined>;
  close(): Promise<void>;
}

function startHilServer(
  respond: (path: string, body: unknown) => { status: number; body: unknown },
): Promise<HilServer> {
  const paths: string[] = [];
  const authorization: Array<string | undefined> = [];
  const server = http.createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk) => chunks.push(chunk));
    request.on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
      paths.push(request.url ?? '');
      authorization.push(request.headers.authorization);
      const result = respond(request.url ?? '', body);
      response.writeHead(result.status, { 'content-type': 'application/json' });
      response.end(JSON.stringify(result.body));
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({
        port: (server.address() as AddressInfo).port,
        paths,
        authorization,
        close: () => new Promise<void>((done) => server.close(() => done())),
      });
    });
  });
}

function hilConfig(dir: string, controlPort: number, embeddedPort = controlPort, extra: Record<string, unknown> = {}): Config {
  return baseConfig(dir, {
    mode: 'hil',
    transport: 'tcp',
    host: '127.0.0.1',
    port: embeddedPort,
    serial: undefined,
    hil: { controlUrl: `http://127.0.0.1:${controlPort}`, timeoutMs: 500, token: 'secret', ...extra },
  });
}

test('embedded HIL 控制覆盖成功/未就绪/版本不符/业务失败/HTTP 失败/未配置', async () => {
  await withDir(async (dir) => {
    const hil = await startHilServer((url, body) => {
      if (url === '/power') {
        if ((body as { off_ms?: number }).off_ms === 500) return { status: 200, body: { ok: true, ready: false } };
        return { status: 200, body: { ok: true, ready: true } };
      }
      if (url === '/firmware') {
        const version = (body as { version?: string }).version;
        if (version === '9.9.9') return { status: 200, body: { ok: false, error: '刷写被拒绝' } };
        if (version === '2.0.0') return { status: 200, body: { ok: true, version: '1.0.0' } };
        return { status: 200, body: { ok: true, version } };
      }
      return { status: 500, body: { error: 'boom' } };
    });
    const options = frameOptions(dir, 0);
    try {
      const power = await executeEmbeddedHilPower(
        hilConfig(dir, hil.port),
        { kind: 'hil_power', offMs: 100, waitReadyMs: 100 },
        options,
      );
      assert.equal(power.record.status, 'ok');
      assert.equal(power.record.httpStatus, 200);
      assert.equal(hil.paths[0], '/power');
      assert.equal(hil.authorization[0], 'Bearer secret');

      const notReady = await executeEmbeddedHilPower(
        hilConfig(dir, hil.port),
        { kind: 'hil_power', offMs: 500, waitReadyMs: 100 },
        options,
      );
      assert.equal(notReady.record.status, 'mismatch');
      assert.match(notReady.record.error ?? '', /设备未就绪/);

      const firmware = await executeEmbeddedHilFirmware(
        hilConfig(dir, hil.port),
        { kind: 'hil_firmware', action: 'flash', version: '1.2.3' },
        options,
      );
      assert.equal(firmware.record.status, 'ok');

      const versionMismatch = await executeEmbeddedHilFirmware(
        hilConfig(dir, hil.port),
        { kind: 'hil_firmware', action: 'rollback', version: '2.0.0' },
        options,
      );
      assert.equal(versionMismatch.record.status, 'mismatch');
      assert.match(versionMismatch.record.error ?? '', /固件版本不符/);

      const rejected = await executeEmbeddedHilFirmware(
        hilConfig(dir, hil.port),
        { kind: 'hil_firmware', action: 'flash', version: '9.9.9' },
        options,
      );
      assert.equal(rejected.record.status, 'error');
      assert.match(rejected.record.error ?? '', /刷写被拒绝/);

      const noHil = await executeEmbeddedHilPower(
        baseConfig(dir, { mode: 'hil', transport: 'tcp', serial: undefined }),
        { kind: 'hil_power', offMs: 100, waitReadyMs: 100 },
        options,
      );
      assert.equal(noHil.record.status, 'error');
      assert.match(noHil.record.error ?? '', /未配置 embedded\.hil/);
    } finally {
      await hil.close();
    }
  });
});

test('embedded HIL 掉电后等待设备失败会标记 mismatch 且关闭会话', async () => {
  await withDir(async (dir) => {
    const hil = await startHilServer(() => ({ status: 200, body: { ok: true } }));
    try {
      const outcome = await executeEmbeddedHilPower(
        hilConfig(dir, hil.port, 1),
        {
          kind: 'hil_power',
          offMs: 10,
          waitReadyMs: 200,
          frame: { send: 'ping', expectText: 'pong' },
        },
        frameOptions(dir, 0),
      );
      assert.equal(outcome.record.status, 'mismatch');
      assert.match(outcome.record.error ?? '', /就绪超时/);
    } finally {
      await hil.close();
    }
  });
});

test('embedded HIL HTTP 失败返回 error', async () => {
  await withDir(async (dir) => {
    const server = http.createServer((_request, response) => {
      response.writeHead(503, { 'content-type': 'text/plain' });
      response.end('unavailable');
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as AddressInfo).port;
    try {
      const outcome = await executeEmbeddedHilPower(
        hilConfig(dir, port),
        { kind: 'hil_power', offMs: 10, waitReadyMs: 10 },
        frameOptions(dir, 0),
      );
      assert.equal(outcome.record.status, 'error');
      assert.match(outcome.record.error ?? '', /HTTP 503/);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
