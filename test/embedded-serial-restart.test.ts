import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { EmbeddedSerialSession } from '../src/adapters/embedded.js';
import type { Config } from '../src/types.js';

async function withBridge(
  source: string,
  run: (config: Config, dir: string) => Promise<void>,
): Promise<void> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'eyeguard-serial-restart-'));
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

// C-S-01：超时 kill 后重启，不能把上一进程残留的半行拼到新进程的首帧。
test('C-S-01 串口超时重启后首帧不含旧进程残留半行', async () => {
  const bridge = `
import { createInterface } from 'node:readline';
import fs from 'node:fs';
import path from 'node:path';
const marker = path.join(process.cwd(), 'started.marker');
if (!fs.existsSync(marker)) {
  process.stdout.write('PART'); // 半行，不带换行；之后不再响应，触发超时
  process.stdin.resume();
} else {
  const rl = createInterface({ input: process.stdin });
  rl.on('line', () => process.stdout.write('OK\\n'));
}
`;
  await withBridge(bridge, async (config, dir) => {
    const session = new EmbeddedSerialSession(config);
    try {
      const first = await session.exchange('{"cmd":"first"}', 500);
      assert.equal(first.timeout, true);
      // 重启标记由测试侧写入：首进程可能在 500ms 超时前尚未启动（CI 高并发时），
      // 若依赖首进程自己写 marker，第二次启动会误走“首进程”分支而永不响应。
      await writeFile(path.join(dir, 'started.marker'), '1', 'utf8');
      const second = await session.exchange('{"cmd":"second"}', 15000);
      assert.equal(second.timeout, undefined);
      assert.equal(second.response, 'OK');
    } finally {
      session.close();
    }
  });
});

// C-S-06：半行分多次到达时必须按换行拼成完整一行。
test('C-S-06 串口半行跨数据块正确拼接', async () => {
  const bridge = `
import { createInterface } from 'node:readline';
const rl = createInterface({ input: process.stdin });
rl.on('line', () => {
  process.stdout.write('PAR');
  setTimeout(() => process.stdout.write('T\\n'), 30);
});
`;
  await withBridge(bridge, async (config) => {
    const session = new EmbeddedSerialSession(config);
    try {
      const outcome = await session.exchange('{"cmd":"ping"}', 2000);
      assert.equal(outcome.timeout, undefined);
      assert.equal(outcome.response, 'PART');
    } finally {
      session.close();
    }
  });
});

// C-S-07：桥接命令不存在时必须明确报启动失败，而不是挂起或静默通过。
test('C-S-07 串口桥接命令不存在时明确报启动失败', async () => {
  await withBridge('', async (config) => {
    const broken = {
      ...config,
      embedded: {
        ...config.embedded,
        serial: {
          ...config.embedded.serial!,
          bridgeCommand: 'eyeguard-definitely-missing-bridge',
          bridgeArgs: [],
        },
      },
    } as Config;
    const session = new EmbeddedSerialSession(broken);
    try {
      await assert.rejects(
        () => session.exchange('{"cmd":"ping"}', 1000),
        /串口桥接进程启动失败/,
      );
      await assert.rejects(
        () => session.connect(1000),
        /串口桥接进程启动失败/,
      );
    } finally {
      session.close();
    }
  });
});

// C-S-02：未匹配到 pending 的输出进入有界队列，避免长时间运行时无界增长。
test('C-S-02 串口无主输出队列保持有界', async () => {
  const bridge = `
for (let index = 0; index < 150; index += 1) {
  process.stdout.write('noise-' + index + '\\n');
}
process.stdin.resume();
`;
  await withBridge(bridge, async (config) => {
    const session = new EmbeddedSerialSession(config);
    try {
      await session.connect(4000);
      const lines = (session as unknown as { lines: string[] }).lines;
      const deadline = Date.now() + 3000;
      while (lines.length === 0 && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      assert.ok(lines.length > 0, '应收到无主输出');
      assert.ok(lines.length <= 100, `队列长度 ${lines.length} 超过上限`);
    } finally {
      session.close();
    }
  });
});
