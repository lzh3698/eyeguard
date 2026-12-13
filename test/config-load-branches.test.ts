import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { loadConfig } from '../src/config/load.js';
import type { Config } from '../src/types.js';

const WEB = `project: p
type: web
base_url: http://127.0.0.1:1
scenes:
  - name: s
    actions: []
`;

const API = `project: p
type: api
api:
  base_url: http://127.0.0.1:1
scenes:
  - name: s
    actions: []
`;

const CLI = `project: p
type: cli
cli:
  cwd: .
scenes:
  - name: s
    actions: []
`;

const PERF = `project: p
type: perf
base_url: http://127.0.0.1:1
scenes:
  - name: s
    actions: []
`;

const LIBRARY = `project: p
type: library
scenes:
  - name: s
    actions: []
`;

const EMBEDDED = `project: p
type: embedded
embedded:
  mode: simulation
  port: 5311
scenes:
  - name: s
    actions: []
`;

const DESKTOP = `project: p
type: desktop
desktop:
  window_title: demo
scenes:
  - name: s
    actions: []
`;

const JOINT = `project: p
type: api
api:
  base_url: http://127.0.0.1:1
scenes: []
joint:
  enabled: true
  scenarios:
    - name: one
      channels:
        - name: api
          type: api
          scenes:
            - name: j-api
              actions:
                - request: { name: ping, url: /ping }
        - name: cli
          type: cli
          scenes:
            - name: j-cli
              actions:
                - exec: { name: noop, command: node -e "0" }
      checks:
        - type: deterministic
          expr: "channels.api.verdict === 'pass'"
          description: "api"
`;

async function withConfigDir(run: (file: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'eyeguard-config-branch-'));
  try {
    await run(path.join(dir, 'eyeguard.yaml'));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function loadText(file: string, yaml: string): Promise<Config> {
  await writeFile(file, yaml, 'utf8');
  return loadConfig(file);
}

function perfYaml(transport: string, action: string): string {
  const extra = transport === 'mqtt'
    ? '  mqtt:\n    topic: t\n    message: hi\n'
    : transport === 'grpc'
      ? '  grpc:\n    proto: demo.proto\n    service: Demo\n    method: Ping\n'
      : '';
  return `project: p
type: perf
base_url: http://127.0.0.1:1
perf:
  transport: ${transport}
${extra}scenes:
  - name: s
    actions:
      - load: ${action}
`;
}

interface ErrorCase {
  name: string;
  yaml: string;
  pattern?: RegExp;
}

const ERROR_CASES: ErrorCase[] = [
  { name: 'YAML 语法错误', yaml: 'project: [unclosed', pattern: /YAML 解析失败/ },
  { name: '根节点不是对象', yaml: '- a\n- b\n', pattern: /根节点必须是对象/ },
  { name: 'profile 非法', yaml: `profile: strict\n${WEB}`, pattern: /profile 只支持/ },
  { name: 'adapter 与 type 不一致', yaml: `adapter: api\n${WEB}`, pattern: /不一致/ },
  { name: 'web 缺少 base_url', yaml: 'project: p\ntype: web\nscenes:\n  - name: s\n    actions: []\n', pattern: /必须提供 base_url/ },
  { name: 'base_url 协议非法', yaml: WEB.replace('http://127.0.0.1:1', 'ftp://example.com'), pattern: /合法的 http/ },
  { name: 'perf 缺少 base_url', yaml: 'project: p\ntype: perf\nscenes:\n  - name: s\n    actions: []\n', pattern: /perf 时必须提供 base_url/ },
  { name: 'cli 使用 base_url', yaml: `${CLI}base_url: http://127.0.0.1:1\n`, pattern: /不使用 base_url/ },
  { name: 'desktop 使用 base_url', yaml: `${DESKTOP}base_url: http://127.0.0.1:1\n`, pattern: /不使用 base_url/ },
  { name: 'library 使用 base_url', yaml: `${LIBRARY}base_url: http://127.0.0.1:1\n`, pattern: /不使用 base_url/ },
  { name: 'embedded 使用 base_url', yaml: `${EMBEDDED}base_url: http://127.0.0.1:1\n`, pattern: /不使用 base_url/ },
  { name: 'joint 顶层 scenes 非空', yaml: JOINT.replace('scenes: []', 'scenes:\n  - name: top\n    actions: []'), pattern: /顶层 scenes 必须为空/ },
  { name: 'joint 启用 explorer', yaml: `${JOINT}explorer:\n  enabled: true\n  provider: { name: x, model: m }\n`, pattern: /联合场景不支持 explorer/ },
  { name: 'joint 启用 vision', yaml: `${JOINT}vision:\n  enabled: true\n`, pattern: /联合场景暂不支持视觉投票/ },
  { name: 'joint 启用 critic', yaml: `${JOINT}critic:\n  enabled: true\n`, pattern: /联合场景暂不支持界面评审/ },
  { name: 'joint 启用录屏', yaml: `${JOINT}record:\n  video: true\n`, pattern: /联合场景暂不支持录屏/ },
  { name: 'api 启用 explorer', yaml: `${API}explorer:\n  enabled: true\n  provider: { name: x, model: m }\n`, pattern: /自主探索目前支持/ },
  { name: 'api 启用 vision', yaml: `${API}vision:\n  enabled: true\n`, pattern: /vision 不支持当前适配器/ },
  { name: 'cli 启用 critic', yaml: `${CLI}critic:\n  enabled: true\n`, pattern: /critic 不支持当前适配器/ },
  { name: 'cli 使用 record.video', yaml: `${CLI}record:\n  video: true\n`, pattern: /record\.video 不支持当前适配器/ },
  { name: 'cli 使用 start_command', yaml: `${CLI}start_command: node x\n`, pattern: /cli 不支持 start_command/ },
  { name: '混沌探索禁止非本地地址', yaml: WEB.replace('http://127.0.0.1:1', 'https://example.com').replace('actions: []', 'actions: []\nexplorer:\n  enabled: true\n  chaos:\n    enabled: true\n  provider: { name: x, model: m }'), pattern: /不是本机地址/ },
  { name: 'scenes 不是数组', yaml: `${WEB.replace('scenes:\n  - name: s\n    actions: []\n', 'scenes: 3\n')}`, pattern: /scenes 必须是数组/ },
  { name: 'scenes 为空', yaml: 'project: p\ntype: api\napi:\n  base_url: http://127.0.0.1:1\nscenes: []\n', pattern: /scenes 必须是非空数组/ },
  { name: '场景名重复', yaml: `${API}  - name: s\n    actions: []\n`, pattern: /场景名重复/ },
  { name: '场景目录碰撞', yaml: `${API}  - name: a b\n    actions: []\n  - name: a-b\n    actions: []\n`, pattern: /规范化后/ },
  { name: '非浏览器使用 game.probe_checks', yaml: `${API}game:\n  probe_checks: ['expr:1']\n`, pattern: /probe_checks 仅/ },
  { name: '非 game3d 使用 vlm traverse', yaml: WEB.replace('actions: []', 'actions:\n      - traverse: { mode: vlm }'), pattern: /仅 game3d/ },
  { name: 'perf 禁止非本地地址', yaml: PERF.replace('http://127.0.0.1:1', 'https://example.com'), pattern: /不是本机地址/ },
  { name: 'perf http 不支持 message', yaml: perfYaml('http', '{ message: hi }'), pattern: /不是 websocket\/mqtt/ },
  { name: 'perf mqtt 不支持 expect_reply', yaml: perfYaml('mqtt', '{ expect_reply: true }'), pattern: /MQTT 传输下不支持 expect_reply/ },
  { name: 'perf grpc 不支持 message', yaml: perfYaml('grpc', '{ message: hi }'), pattern: /gRPC 传输下不支持 message/ },
  { name: 'perf http 不支持 PUBLISH', yaml: perfYaml('http', '{ method: PUBLISH }'), pattern: /HTTP 传输下不支持 PUBLISH/ },
  { name: 'perf websocket 只支持 GET', yaml: perfYaml('websocket', '{ method: POST }'), pattern: /WebSocket 传输下只能使用 GET/ },
  { name: 'perf mqtt 只支持 PUBLISH', yaml: perfYaml('mqtt', '{ method: GET }'), pattern: /MQTT 传输下只能使用 PUBLISH/ },
  { name: 'perf grpc 只支持 POST', yaml: perfYaml('grpc', '{ method: GET }'), pattern: /gRPC 传输下只能使用 POST/ },
  { name: 'library_run 缺少 command', yaml: `${LIBRARY}  - name: s2\n    actions:\n      - library_run: {}\n`, pattern: /没有 command/ },
  { name: 'embedded log 模式禁止 frame', yaml: `${EMBEDDED.replace('mode: simulation', 'mode: log')}  - name: s2\n    actions:\n      - frame: ping\n`, pattern: /embedded.mode=log/ },
  { name: 'embedded simulation 禁止 hil 动作', yaml: `${EMBEDDED}  - name: s2\n    actions:\n      - hil_power: {}\n`, pattern: /仅 embedded.mode=hil/ },
  { name: 'api 相对 URL 且无 base_url', yaml: 'project: p\ntype: api\nscenes:\n  - name: s\n    actions:\n      - request: /x\n', pattern: /相对 URL/ },
  { name: 'browser 非法', yaml: `${WEB}browser: firefox\n`, pattern: /browser 只支持/ },
  { name: 'ready_wait_ms 越界', yaml: `${WEB}ready_wait_ms: -1\n`, pattern: /ready_wait_ms/ },
  { name: 'headless 非布尔', yaml: `${WEB}headless: yes-please\n`, pattern: /headless/ },
  { name: 'project 缺失', yaml: 'type: api\nscenes:\n  - name: s\n    actions: []\n', pattern: /project/ },
];

test('配置加载：未知键保留在 raw 中且不阻断', async () => {
  await withConfigDir(async (file) => {
    const config = await loadText(file, `${WEB}future_feature: true\n`);
    assert.equal((config.raw as Record<string, unknown>).future_feature, true);
    assert.equal(config.type, 'web');
  });
});

test('配置加载：配置文件不存在时抛出 ConfigError', async () => {
  await withConfigDir(async (file) => {
    await assert.rejects(
      () => loadConfig(path.join(path.dirname(file), 'missing.yaml')),
      (error: unknown) => {
        assert.equal((error as Error).name, 'ConfigError');
        return true;
      },
    );
  });
});

test('配置加载：非法/冲突组合统一抛出 ConfigError', async () => {
  await withConfigDir(async (file) => {
    for (const item of ERROR_CASES) {
      await assert.rejects(
        () => loadText(file, item.yaml),
        (error: unknown) => {
          assert.equal((error as Error).name, 'ConfigError', `${item.name} 应抛出 ConfigError`);
          if (item.pattern) {
            assert.match((error as Error).message, item.pattern, `${item.name} 错误信息不符`);
          }
          return true;
        },
      );
    }
  });
});

test('配置加载：缺省值与 web/API/CLI/perf/embedded 基础解析', async () => {
  await withConfigDir(async (file) => {
    const web = await loadText(file, WEB);
    assert.equal(web.project, 'p');
    assert.equal(web.type, 'web');
    assert.equal(web.baseUrl, 'http://127.0.0.1:1');
    assert.equal(web.profile, 'standard');
    assert.equal(web.browser, 'msedge');
    assert.equal(web.headless, true);
    assert.equal(web.readyWaitMs, 5000);
    assert.deepEqual(web.viewport, { width: 1280, height: 720 });
    assert.equal(web.baseline.requireApproval, true);
    assert.equal(web.diff.pixelThreshold, 0.001);
    assert.equal(web.capture.timeoutMs, 15000);
    assert.equal(web.record.video, false);
    assert.equal(web.temporal.frameCount, 8);
    assert.equal(web.scenes.length, 1);

    const api = await loadText(file, API);
    assert.equal(api.type, 'api');
    assert.equal(api.api.baseUrl, 'http://127.0.0.1:1');
    assert.equal(api.baseUrl, '');

    const cli = await loadText(file, CLI);
    assert.equal(cli.type, 'cli');
    assert.equal(cli.cli.cwd, '.');
    assert.equal(cli.api.baseUrl, undefined);

    const perf = await loadText(file, PERF);
    assert.equal(perf.type, 'perf');
    assert.equal(perf.perf.transport, 'http');

    const embedded = await loadText(file, EMBEDDED);
    assert.equal(embedded.type, 'embedded');
    assert.equal(embedded.embedded.mode, 'simulation');
    assert.equal(embedded.embedded.transport, 'tcp');

    const library = await loadText(file, LIBRARY);
    assert.equal(library.type, 'library');
    assert.equal(library.library.testCommand, undefined);
  });
});

test('配置加载：release profile 与 joint 场景名进入覆盖率门禁', async () => {
  await withConfigDir(async (file) => {
    const config = await loadText(file, `${JOINT}profile: release\n`);
    assert.equal(config.profile, 'release');
    assert.deepEqual(
      config.gate.coverage.requiredScenes.sort(),
      ['j-api', 'j-cli'],
    );
    assert.equal(config.gate.allowUnknown, false);
    assert.equal(config.security.enabled, true);
  });
});
