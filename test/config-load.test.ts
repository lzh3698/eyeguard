import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { loadConfig } from '../src/config/load.js';

async function withConfig(yaml: string, run: (file: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'eyeguard-config-'));
  const file = path.join(dir, 'eyeguard.yaml');
  await writeFile(file, yaml, 'utf8');
  try {
    await run(file);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function apiScene(template: string): string {
  return `project: property-config
type: api
base_url: http://127.0.0.1:1
scenes:
  - name: sample
    actions: []
    templates:
${template}
`;
}

test('配置加载：embedded.transport=serial 解析桥接字段', async () => {
  await withConfig(`project: serial-config
type: embedded
embedded:
  mode: simulation
  transport: serial
  serial:
    bridge_command: node
    bridge_args: [bridge.mjs, --flag]
    device: COM3
    baud_rate: 115200
scenes:
  - name: sample
    actions: []
    checks: []
`, async (file) => {
    const config = await loadConfig(file);
    assert.equal(config.embedded.transport, 'serial');
    assert.equal(config.embedded.host, '');
    assert.equal(config.embedded.port, 0);
    assert.deepEqual(config.embedded.serial, {
      bridgeCommand: 'node',
      bridgeArgs: ['bridge.mjs', '--flag'],
      device: 'COM3',
      baudRate: 115200,
    });
  });
});

test('配置加载：串口缺桥接进程被拒绝', async () => {
  await withConfig(`project: serial-missing
type: embedded
embedded:
  mode: simulation
  transport: serial
scenes:
  - name: sample
    actions: []
    checks: []
`, async (file) => {
    await assert.rejects(() => loadConfig(file), /必须配置 embedded\.serial/);
  });
});

test('配置加载：串口同时配置 host/port 与 HIL 组合被拒绝', async () => {
  await withConfig(`project: serial-port
type: embedded
embedded:
  mode: simulation
  transport: serial
  port: 5220
  serial:
    bridge_command: node
scenes:
  - name: sample
    actions: []
    checks: []
`, async (file) => {
    await assert.rejects(() => loadConfig(file), /不使用 embedded\.host\/port/);
  });
  await withConfig(`project: serial-hil
type: embedded
embedded:
  mode: hil
  transport: serial
  serial:
    bridge_command: node
scenes:
  - name: sample
    actions: []
    checks: []
`, async (file) => {
    await assert.rejects(() => loadConfig(file), /不支持 embedded\.mode=hil/);
  });
});

test('配置加载：grpc_contract 模板解析完整字段', async () => {
  await withConfig(apiScene(`      - kind: grpc_contract
        proto: hello.proto
        service: demo.Greeter
        method: StreamHello
        url: http://127.0.0.1:5218
        request: { name: eyeguard }
        min_messages: 2
        timeout_ms: 3000
        headers: { x-token: abc }
`), async (file) => {
    const config = await loadConfig(file);
    const template = config.scenes[0]!.templates![0]!;
    assert.equal(template.kind, 'grpc_contract');
    if (template.kind !== 'grpc_contract') return;
    assert.equal(template.proto, 'hello.proto');
    assert.equal(template.service, 'demo.Greeter');
    assert.equal(template.method, 'StreamHello');
    assert.equal(template.url, 'http://127.0.0.1:5218');
    assert.deepEqual(template.request, { name: 'eyeguard' });
    assert.equal(template.min_messages, 2);
    assert.equal(template.timeout_ms, 3000);
    assert.deepEqual(template.headers, { 'x-token': 'abc' });
  });
});

test('配置加载：grpc_contract 非法 URL / request / 数值被拒绝', async () => {
  const base = (extra: string): string => apiScene(`      - kind: grpc_contract
        proto: hello.proto
        service: demo.Greeter
        method: SayHello
${extra}
`);
  await withConfig(base('        url: ftp://127.0.0.1:1'), async (file) => {
    await assert.rejects(() => loadConfig(file), /只支持 http 或 https/);
  });
  await withConfig(base('        url: not-a-url'), async (file) => {
    await assert.rejects(() => loadConfig(file), /不是合法 URL/);
  });
  await withConfig(base('        url: http://127.0.0.1:1\n        request: [1, 2]'), async (file) => {
    await assert.rejects(() => loadConfig(file), /request 必须是 JSON 对象/);
  });
  await withConfig(base('        url: http://127.0.0.1:1\n        min_messages: 0'), async (file) => {
    await assert.rejects(() => loadConfig(file), /min_messages/);
  });
});
