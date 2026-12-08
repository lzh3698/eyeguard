import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import {
  createEmbeddedSession,
  EmbeddedSerialSession,
} from '../src/adapters/embedded.js';
import type { Config } from '../src/types.js';

async function withBridge(
  source: string,
  run: (config: Config, dir: string) => Promise<void>,
): Promise<void> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'eyeguard-serial-'));
  const script = path.join(dir, 'bridge.mjs');
  await writeFile(script, source, 'utf8');
  const config = {
    configDir: dir,
    embedded: {
      mode: 'simulation',
      transport: 'serial',
      host: '',
      port: 0,
      serial: {
        bridgeCommand: process.execPath,
        bridgeArgs: [script],
        device: 'COM3',
        baudRate: 115200,
      },
      timeoutMs: 1000,
      logs: [],
      maxLogBytes: 1024,
    },
  } as unknown as Config;
  try {
    await run(config, dir);
  } finally {
    for (let attempt = 0; attempt < 20; attempt += 1) {
      try {
        await rm(dir, { recursive: true, force: true });
        break;
      } catch (error) {
        if (attempt === 19) throw error;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    }
  }
}

const ECHO_BRIDGE = `
import { createInterface } from 'node:readline';
const device = process.env.EYEGUARD_SERIAL_DEVICE ?? '';
const baud = process.env.EYEGUARD_SERIAL_BAUD ?? '';
const rl = createInterface({ input: process.stdin });
rl.on('line', (line) => {
  const frame = JSON.parse(line);
  process.stdout.write(JSON.stringify({ ok: true, echo: frame, device, baud }) + '\\n');
});
`;

const SILENT_BRIDGE = 'process.stdin.resume();\n';

const CRASH_BRIDGE = `
process.stdin.resume();
process.stderr.write('device not found\\n');
process.exit(7);
`;

test('串口桥接会话按行收发并传递设备环境变量', async () => {
  await withBridge(ECHO_BRIDGE, async (config) => {
    const session = new EmbeddedSerialSession(config);
    try {
      const outcome = await session.exchange('{"cmd":"ping"}', 1000);
      assert.equal(outcome.timeout, undefined);
      assert.deepEqual(JSON.parse(outcome.response!), {
        ok: true,
        echo: { cmd: 'ping' },
        device: 'COM3',
        baud: '115200',
      });
      assert.ok(outcome.rttMs >= 0);
    } finally {
      session.close();
    }
  });
});

test('串口桥接无响应时判超时而不是静默通过', async () => {
  await withBridge(SILENT_BRIDGE, async (config) => {
    const session = new EmbeddedSerialSession(config);
    try {
      const outcome = await session.exchange('{"cmd":"ping"}', 200);
      assert.equal(outcome.timeout, true);
      assert.equal(outcome.response, undefined);
    } finally {
      session.close();
    }
  });
});

test('串口桥接进程退出时带 code 与 stderr 报错，且不静默重连', async () => {
  await withBridge(CRASH_BRIDGE, async (config) => {
    const session = new EmbeddedSerialSession(config);
    try {
      await assert.rejects(
        () => session.exchange('{"cmd":"ping"}', 1000),
        /串口桥接进程已退出（code=7）.*device not found/s,
      );
      await assert.rejects(
        () => session.connect(1000),
        /串口桥接进程已退出（code=7）/,
      );
    } finally {
      session.close();
    }
  });
});

test('createEmbeddedSession 按 transport 选择串口会话', async () => {
  await withBridge(ECHO_BRIDGE, async (config) => {
    const session = createEmbeddedSession(config);
    try {
      assert.ok(session instanceof EmbeddedSerialSession);
      const outcome = await session.exchange('{"cmd":"ping"}', 1000);
      assert.ok(outcome.response);
    } finally {
      session.close();
    }
  });
});
