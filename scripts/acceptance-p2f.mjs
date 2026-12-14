import { spawnSync } from 'node:child_process';
import { access, cp, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { PACKAGE_VERSION } from './lib/package-version.mjs';
const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const cli = path.join(root, 'dist', 'cli', 'index.js');
const tempDir = path.join(root, '.tmp', 'acceptance-p2f');
const libraryDir = path.join(tempDir, 'library');
const perfDir = path.join(tempDir, 'perf');
const embeddedDir = path.join(tempDir, 'embedded');
const configDir = path.join(tempDir, 'configs');
const perfPort = 5212;
const embeddedPort = 5213;
const wsDeadPort = 5214;
const grpcPort = 5216;
const mqttPort = 5217;

const checks = [];
let failed = 0;

function record(name, ok, detail = '') {
  checks.push({ name, ok, detail });
  if (!ok) failed += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function runCli(args, timeout = 300000) {
  return spawnSync(process.execPath, [cli, ...args], {
    cwd: root,
    encoding: 'utf8',
    timeout,
    windowsHide: true,
  });
}

function tail(text, limit = 600) {
  const value = String(text ?? '').trim();
  return value.length <= limit ? value : value.slice(-limit);
}

async function exists(target) {
  try {
    await access(target);
    return true;
  } catch {
    return false;
  }
}

async function fileSize(target) {
  try {
    return (await stat(target)).size;
  } catch {
    return 0;
  }
}

async function readJson(target) {
  return JSON.parse(await readFile(target, 'utf8'));
}

async function listRunNames(runsDir) {
  if (!(await exists(runsDir))) return [];
  const entries = await readdir(runsDir, { withFileTypes: true });
  return entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name);
}

function isPortOpen(port) {
  return new Promise((resolve) => {
    const socket = net.connect({ host: '127.0.0.1', port });
    socket.setTimeout(1200);
    socket.on('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.on('timeout', () => {
      socket.destroy();
      resolve(false);
    });
    socket.on('error', () => resolve(false));
  });
}

async function writeConfig(name, yaml) {
  await mkdir(configDir, { recursive: true });
  const file = path.join(configDir, name);
  await writeFile(file, yaml, 'utf8');
  return file;
}

async function rewriteConfig(sourceRel, targetDir, name, project, mutate) {
  let yaml = await readFile(path.join(root, sourceRel), 'utf8');
  yaml = yaml.replace(/^project: .*$/m, `project: ${project}`);
  if (mutate) yaml = mutate(yaml);
  await mkdir(targetDir, { recursive: true });
  const file = path.join(targetDir, name);
  await writeFile(file, yaml, 'utf8');
  return file;
}

function runsRootOf(configPath) {
  return path.join(path.dirname(configPath), '.eyeguard', 'runs');
}

async function runConfig(project, config, timeout = 240000) {
  const runsDir = runsRootOf(config);
  const before = new Set(await listRunNames(runsDir));
  const proc = runCli(['run', project, '--config', config], timeout);
  const after = await listRunNames(runsDir);
  const created = after.filter((name) => !before.has(name));
  const output = `${proc.stdout ?? ''}\n${proc.stderr ?? ''}`;
  if (created.length !== 1) {
    record(`${project} 运行目录`, false, `新增 ${created.length} 个；${tail(output)}`);
    return { proc, output };
  }
  const runDir = path.join(runsDir, created[0]);
  let result;
  try {
    result = await readJson(path.join(runDir, 'result.json'));
  } catch (error) {
    record(`${project} result.json`, false, String(error.message));
    return { proc, output, runDir };
  }
  return { proc, output, runDir, result, config };
}

function sceneOf(run, name) {
  return run?.result?.scenes?.find((scene) => scene.name === name);
}

function checkOf(scene, description) {
  return scene?.checks?.find((check) => check.description === description);
}

function recordBasics(label, run, expected) {
  if (!run?.result) return false;
  record(`${label} 退出码`, run.proc.status === expected.exit, `实际 ${run.proc.status}`);
  record(`${label} 总结论`, run.result.verdict === expected.verdict, String(run.result.verdict));
  record(`${label} schema`, run.result.schemaVersion === 'eyeguard.p2-adapters/11',
    String(run.result.schemaVersion));
  return true;
}

async function prepare() {
  await rm(tempDir, { recursive: true, force: true });
  await mkdir(libraryDir, { recursive: true });
  await mkdir(perfDir, { recursive: true });
  await mkdir(embeddedDir, { recursive: true });
  await mkdir(configDir, { recursive: true });

  await cp(path.join(root, 'examples', 'library-demo', 'lib.mjs'), path.join(libraryDir, 'lib.mjs'));
  await cp(path.join(root, 'examples', 'library-demo', 'test-runner.mjs'),
    path.join(libraryDir, 'test-runner.mjs'));
  await cp(path.join(root, 'examples', 'perf-demo', 'server.mjs'), path.join(perfDir, 'server.mjs'));
  await cp(path.join(root, 'examples', 'perf-demo', 'grpc-server.mjs'),
    path.join(perfDir, 'grpc-server.mjs'));
  await cp(path.join(root, 'examples', 'perf-demo', 'mqtt-server.mjs'),
    path.join(perfDir, 'mqtt-server.mjs'));
  await cp(path.join(root, 'examples', 'perf-demo', 'hello.proto'), path.join(perfDir, 'hello.proto'));
  await cp(path.join(root, 'examples', 'perf-demo', 'hello.proto'), path.join(configDir, 'hello.proto'));
  await cp(path.join(root, 'examples', 'embedded-demo', 'device-sim.mjs'),
    path.join(embeddedDir, 'device-sim.mjs'));
  await cp(path.join(root, 'examples', 'embedded-demo', 'serial-bridge.mjs'),
    path.join(embeddedDir, 'serial-bridge.mjs'));
  await cp(path.join(root, 'examples', 'embedded-demo', 'serial-silent.mjs'),
    path.join(embeddedDir, 'serial-silent.mjs'));
  await writeFile(path.join(embeddedDir, 'device.log'), 'boot ok\nready for commands\n', 'utf8');

  const libraryPass = await rewriteConfig(
    'examples/library-demo/eyeguard.yaml', libraryDir, 'pass.yaml', 'acceptance-library');
  const libraryBug = await rewriteConfig(
    'examples/library-demo/eyeguard.bug.yaml', libraryDir, 'bug.yaml', 'acceptance-library-bug');
  const libraryNoreport = await rewriteConfig(
    'examples/library-demo/eyeguard.noreport.yaml', libraryDir, 'noreport.yaml',
    'acceptance-library-noreport');

  const perfMutate = (yaml) => yaml
    .replace(/base_url: http:\/\/127\.0\.0\.1:\d+/, `base_url: http://127.0.0.1:${perfPort}`)
    .replace(/^start_command: node server\.mjs.*$/m, `start_command: node server.mjs ${perfPort}`);
  const perfPass = await rewriteConfig(
    'examples/perf-demo/eyeguard.yaml', perfDir, 'pass.yaml', 'acceptance-perf', perfMutate);
  const perfBug = await rewriteConfig(
    'examples/perf-demo/eyeguard.bug.yaml', perfDir, 'bug.yaml', 'acceptance-perf-bug', perfMutate);
  const perfNotisolated = await rewriteConfig(
    'examples/perf-demo/eyeguard.notisolated.yaml', perfDir, 'notisolated.yaml',
    'acceptance-perf-notisolated', perfMutate);
  const perfWs = await rewriteConfig(
    'examples/perf-demo/eyeguard.ws.yaml', perfDir, 'ws.yaml', 'acceptance-perf-ws', perfMutate);
  const grpcMutate = (yaml) => yaml
    .replace(/base_url: http:\/\/127\.0\.0\.1:\d+/, `base_url: http://127.0.0.1:${perfPort}`)
    .replace(/^start_command: node grpc-server\.mjs.*$/m,
      `start_command: node grpc-server.mjs ${perfPort} ${grpcPort}`)
    .replace(/^    port: \d+$/m, `    port: ${grpcPort}`);
  const perfGrpc = await rewriteConfig(
    'examples/perf-demo/eyeguard.grpc.yaml', perfDir, 'grpc.yaml', 'acceptance-perf-grpc', grpcMutate);
  const mqttMutate = (yaml) => yaml
    .replace(/base_url: http:\/\/127\.0\.0\.1:\d+/, `base_url: http://127.0.0.1:${perfPort}`)
    .replace(/^start_command: node mqtt-server\.mjs.*$/m,
      `start_command: node mqtt-server.mjs ${perfPort} ${mqttPort}`)
    .replace(/^    port: \d+$/m, `    port: ${mqttPort}`);
  const perfMqtt = await rewriteConfig(
    'examples/perf-demo/eyeguard.mqtt.yaml', perfDir, 'mqtt.yaml', 'acceptance-perf-mqtt', mqttMutate);
  const perfProd = await rewriteConfig(
    'examples/perf-demo/eyeguard.prod.yaml', perfDir, 'prod.yaml', 'acceptance-perf-prod');
  const grpcContractMutate = (yaml) => yaml
    .replace(/base_url: http:\/\/127\.0\.0\.1:\d+/, `base_url: http://127.0.0.1:${perfPort}`)
    .replace(/^start_command: node grpc-server\.mjs.*$/m,
      `start_command: node grpc-server.mjs ${perfPort} ${grpcPort}`)
    .replace(/^(\s*)url: http:\/\/127\.0\.0\.1:\d+$/gm, `$1url: http://127.0.0.1:${grpcPort}`);
  const perfGrpcContract = await rewriteConfig(
    'examples/perf-demo/eyeguard.grpc-contract.yaml', perfDir, 'grpc-contract.yaml',
    'acceptance-perf-grpc-contract', grpcContractMutate);
  const grpcContractBugYaml = grpcContractMutate(
    await readFile(path.join(root, 'examples/perf-demo/eyeguard.grpc-contract.yaml'), 'utf8'),
  )
    .replace(/^project: .*$/m, 'project: acceptance-perf-grpc-contract-bug')
    .replace('min_messages: 2', 'min_messages: 3');
  const perfGrpcContractBug = path.join(perfDir, 'grpc-contract-bug.yaml');
  await writeFile(perfGrpcContractBug, grpcContractBugYaml, 'utf8');

  const embeddedMutate = (yaml) => yaml
    .replace(/5211/g, String(embeddedPort))
    .replace(/^start_command: node device-sim\.mjs.*$/m,
      `start_command: node device-sim.mjs ${embeddedPort}`);
  const embeddedPass = await rewriteConfig(
    'examples/embedded-demo/eyeguard.yaml', embeddedDir, 'pass.yaml', 'acceptance-embedded',
    embeddedMutate);
  const embeddedBug = await rewriteConfig(
    'examples/embedded-demo/eyeguard.bug.yaml', embeddedDir, 'bug.yaml', 'acceptance-embedded-bug',
    embeddedMutate);
  const embeddedLog = await rewriteConfig(
    'examples/embedded-demo/eyeguard.log.yaml', embeddedDir, 'log.yaml', 'acceptance-embedded-log');
  const embeddedSerial = await rewriteConfig(
    'examples/embedded-demo/eyeguard.serial.yaml', embeddedDir, 'serial.yaml',
    'acceptance-embedded-serial');
  const embeddedSerialTimeout = await rewriteConfig(
    'examples/embedded-demo/eyeguard.serial.timeout.yaml', embeddedDir, 'serial-timeout.yaml',
    'acceptance-embedded-serial-timeout');

  return {
    libraryPass,
    libraryBug,
    libraryNoreport,
    perfPass,
    perfBug,
    perfNotisolated,
    perfWs,
    perfGrpc,
    perfMqtt,
    perfProd,
    perfGrpcContract,
    perfGrpcContractBug,
    embeddedPass,
    embeddedBug,
    embeddedLog,
    embeddedSerial,
    embeddedSerialTimeout,
  };
}

async function scenarioRegistry() {
  const version = runCli(['--version'], 30000);
  record('CLI 版本', String(version.stdout).trim() === PACKAGE_VERSION, String(version.stdout).trim());
  const adapters = runCli(['adapters'], 60000);
  const text = `${adapters.stdout ?? ''}\n${adapters.stderr ?? ''}`;
  record('adapters 命令退出码', adapters.status === 0, String(adapters.status));
  record('adapters 九个可用适配器',
    ['web', 'api', 'cli', 'game2d', 'desktop', 'game3d', 'library', 'embedded', 'perf']
      .every((id) => text.includes(`● ${id} · `) && text.includes('（可用）')),
    tail(text, 300));
  record('adapters 无计划中条目', !text.includes('（计划中）'), tail(text, 300));
  record('adapters 库能力声明', text.includes('library · 库适配器（可用）· 成熟度 稳定（stable）· 可靠性 high')
    && text.includes('退出码非 0 与报告缺失/非法 JSON 自动判失败'));
  record('adapters 性能能力声明', text.includes('perf · 性能适配器（可用）· 成熟度 测试中（beta）· 可靠性 medium')
    && text.includes('p50/p95/p99')
    && text.includes('MQTT')
    && text.includes('gRPC')
    && text.includes('未设置 perf.isolated=true 时不能作为可发布结论'));
  record('adapters 嵌入式能力声明', text.includes('embedded · 嵌入式适配器（可用）· 成熟度 测试中（beta）· 可靠性 medium-high')
    && text.includes('hil_power')
    && text.includes('embedded.transport=serial')
    && text.includes('不直接打开设备')
    && text.includes('HIL 需要外部夹具')
    && text.includes('embedded.mode=log 不建立连接'));
}

async function scenarioShippedDemos() {
  const demos = [
    'examples/library-demo/eyeguard.yaml',
    'examples/library-demo/eyeguard.bug.yaml',
    'examples/library-demo/eyeguard.noreport.yaml',
    'examples/perf-demo/eyeguard.yaml',
    'examples/perf-demo/eyeguard.bug.yaml',
    'examples/perf-demo/eyeguard.notisolated.yaml',
    'examples/perf-demo/eyeguard.ws.yaml',
    'examples/perf-demo/eyeguard.grpc.yaml',
    'examples/perf-demo/eyeguard.grpc-contract.yaml',
    'examples/perf-demo/eyeguard.mqtt.yaml',
    'examples/embedded-demo/eyeguard.yaml',
    'examples/embedded-demo/eyeguard.bug.yaml',
    'examples/embedded-demo/eyeguard.log.yaml',
    'examples/embedded-demo/eyeguard.hil.yaml',
    'examples/embedded-demo/eyeguard.serial.yaml',
    'examples/embedded-demo/eyeguard.serial.timeout.yaml',
  ];
  for (const config of demos) {
    const proc = runCli(['list', '--config', config], 60000);
    record(`演示配置可加载 ${config.split('/')[1]}/${path.basename(config)}`, proc.status === 0,
      tail(proc.stderr, 200));
  }
}

async function scenarioRejections(configs) {
  const conflict = await writeConfig('invalid-perf-conflict.yaml', `project: invalid-perf-conflict
type: perf
base_url: http://127.0.0.1:${perfPort}
perf:
  isolated: true
  allow_on_production: true
scenes:
  - name: sample
    actions:
      - load: /
    checks: []
`);
  const conflictProc = runCli(['list', '--config', conflict], 60000);
  record('配置拒绝 perf 隔离与生产冲突', conflictProc.status === 2
    && String(conflictProc.stderr).includes('perf.isolated=true 与 perf.allow_on_production=true'),
  tail(conflictProc.stderr, 200));

  const wsUnderHttp = await writeConfig('invalid-perf-ws-http.yaml', `project: invalid-perf-ws-http
type: perf
base_url: http://127.0.0.1:${perfPort}
perf:
  isolated: true
  websocket:
    message: ping
scenes:
  - name: sample
    actions:
      - load: /
    checks: []
`);
  const wsUnderHttpProc = runCli(['list', '--config', wsUnderHttp], 60000);
  record('配置拒绝 http 传输下的 websocket 块', wsUnderHttpProc.status === 2
    && String(wsUnderHttpProc.stderr).includes('perf.websocket 只在 perf.transport=websocket 时可用'),
  tail(wsUnderHttpProc.stderr, 200));

  const wsPost = await writeConfig('invalid-perf-ws-post.yaml', `project: invalid-perf-ws-post
type: perf
base_url: http://127.0.0.1:${perfPort}
perf:
  isolated: true
  transport: websocket
  method: POST
  path: /ws
scenes:
  - name: sample
    actions:
      - load: /ws
    checks: []
`);
  const wsPostProc = runCli(['list', '--config', wsPost], 60000);
  record('配置拒绝 websocket 非 GET 方法', wsPostProc.status === 2
    && String(wsPostProc.stderr).includes('perf.transport=websocket 时 perf.method 只能是 GET'),
  tail(wsPostProc.stderr, 200));

  const wsMessageUnderHttp = await writeConfig('invalid-perf-load-message-http.yaml', `project: invalid-perf-load-message-http
type: perf
base_url: http://127.0.0.1:${perfPort}
perf:
  isolated: true
scenes:
  - name: sample
    actions:
      - load:
          path: /
          message: ping
    checks: []
`);
  const wsMessageUnderHttpProc = runCli(['list', '--config', wsMessageUnderHttp], 60000);
  record('配置拒绝 http 传输下的消息动作', wsMessageUnderHttpProc.status === 2
    && String(wsMessageUnderHttpProc.stderr)
      .includes('使用 message/expect_reply，但 perf.transport 不是 websocket'),
  tail(wsMessageUnderHttpProc.stderr, 200));

  const mqttUnderHttp = await writeConfig('invalid-perf-mqtt-http.yaml', `project: invalid-perf-mqtt-http
type: perf
base_url: http://127.0.0.1:${perfPort}
perf:
  isolated: true
  mqtt:
    topic: eyeguard/load
    message: ping
scenes:
  - name: sample
    actions:
      - load: /
    checks: []
`);
  const mqttUnderHttpProc = runCli(['list', '--config', mqttUnderHttp], 60000);
  record('配置拒绝 http 传输下的 mqtt 块', mqttUnderHttpProc.status === 2
    && String(mqttUnderHttpProc.stderr).includes('perf.mqtt 只在 perf.transport=mqtt 时可用'),
  tail(mqttUnderHttpProc.stderr, 200));

  const mqttMissingTopic = await writeConfig('invalid-perf-mqtt-topic.yaml', `project: invalid-perf-mqtt-topic
type: perf
base_url: http://127.0.0.1:${perfPort}
perf:
  isolated: true
  transport: mqtt
  mqtt:
    message: ping
scenes:
  - name: sample
    actions:
      - load: /
    checks: []
`);
  const mqttMissingTopicProc = runCli(['list', '--config', mqttMissingTopic], 60000);
  record('配置拒绝 mqtt 缺少 topic', mqttMissingTopicProc.status === 2
    && String(mqttMissingTopicProc.stderr).includes('必须配置 perf.mqtt.topic'),
  tail(mqttMissingTopicProc.stderr, 200));

  const mqttBadMethod = await writeConfig('invalid-perf-mqtt-method.yaml', `project: invalid-perf-mqtt-method
type: perf
base_url: http://127.0.0.1:${perfPort}
perf:
  isolated: true
  transport: mqtt
  method: GET
  mqtt:
    topic: eyeguard/load
    message: ping
scenes:
  - name: sample
    actions:
      - load: /
    checks: []
`);
  const mqttBadMethodProc = runCli(['list', '--config', mqttBadMethod], 60000);
  record('配置拒绝 mqtt 非 PUBLISH 方法', mqttBadMethodProc.status === 2
    && String(mqttBadMethodProc.stderr).includes('perf.transport=mqtt 时 perf.method 只能是 PUBLISH'),
  tail(mqttBadMethodProc.stderr, 200));

  const grpcUnderMqtt = await writeConfig('invalid-perf-grpc-mqtt.yaml', `project: invalid-perf-grpc-mqtt
type: perf
base_url: http://127.0.0.1:${perfPort}
perf:
  isolated: true
  transport: mqtt
  mqtt:
    topic: eyeguard/load
    message: ping
  grpc:
    proto: hello.proto
    service: demo.Greeter
    method: SayHello
scenes:
  - name: sample
    actions:
      - load: /
    checks: []
`);
  const grpcUnderMqttProc = runCli(['list', '--config', grpcUnderMqtt], 60000);
  record('配置拒绝 mqtt 传输下的 grpc 块', grpcUnderMqttProc.status === 2
    && String(grpcUnderMqttProc.stderr).includes('perf.grpc 只在 perf.transport=grpc 时可用'),
  tail(grpcUnderMqttProc.stderr, 200));

  const grpcMissingProto = await writeConfig('invalid-perf-grpc-proto.yaml', `project: invalid-perf-grpc-proto
type: perf
base_url: http://127.0.0.1:${perfPort}
perf:
  isolated: true
  transport: grpc
  grpc:
    service: demo.Greeter
    method: SayHello
scenes:
  - name: sample
    actions:
      - load: /
    checks: []
`);
  const grpcMissingProtoProc = runCli(['list', '--config', grpcMissingProto], 60000);
  record('配置拒绝 grpc 缺少 proto', grpcMissingProtoProc.status === 2
    && String(grpcMissingProtoProc.stderr).includes('必须配置 perf.grpc.proto'),
  tail(grpcMissingProtoProc.stderr, 200));

  const badTransport = await writeConfig('invalid-perf-transport.yaml', `project: invalid-perf-transport
type: perf
base_url: http://127.0.0.1:${perfPort}
perf:
  isolated: true
  transport: kafka
scenes:
  - name: sample
    actions:
      - load: /
    checks: []
`);
  const badTransportProc = runCli(['list', '--config', badTransport], 60000);
  record('配置拒绝未知传输', badTransportProc.status === 2
    && String(badTransportProc.stderr).includes('perf.transport 不支持 kafka'),
  tail(badTransportProc.stderr, 200));

  const logFrame = await writeConfig('invalid-embedded-log-frame.yaml', `project: invalid-embedded-log-frame
type: embedded
embedded:
  mode: log
  logs: [device.log]
scenes:
  - name: sample
    actions:
      - frame:
          send: ping
    checks: []
`);
  const logFrameProc = runCli(['list', '--config', logFrame], 60000);
  record('配置拒绝 log 模式帧动作', logFrameProc.status === 2
    && String(logFrameProc.stderr).includes('embedded.mode=log 不建立协议连接'),
  tail(logFrameProc.stderr, 200));

  const hilNoControl = await writeConfig('invalid-hil-no-control.yaml', `project: invalid-hil-no-control
type: embedded
embedded:
  mode: hil
  port: 5220
scenes:
  - name: sample
    actions:
      - hil_power: { off_ms: 100 }
    checks: []
`);
  const hilNoControlProc = runCli(['list', '--config', hilNoControl], 60000);
  record('配置拒绝 HIL 缺控制接口', hilNoControlProc.status === 2
    && String(hilNoControlProc.stderr).includes('control_url'), tail(hilNoControlProc.stderr, 200));

  const hilInSimulation = await writeConfig('invalid-hil-simulation.yaml', `project: invalid-hil-simulation
type: embedded
embedded:
  mode: simulation
  port: 5220
  hil:
    control_url: http://127.0.0.1:5221
scenes:
  - name: sample
    actions:
      - hil_power: { off_ms: 100 }
    checks: []
`);
  const hilInSimulationProc = runCli(['list', '--config', hilInSimulation], 60000);
  record('配置拒绝仿真模式声明 HIL', hilInSimulationProc.status === 2
    && String(hilInSimulationProc.stderr).includes('embedded.hil 仅在 embedded.mode=hil 时可用'),
  tail(hilInSimulationProc.stderr, 200));

  const hilBadUrl = await writeConfig('invalid-hil-url.yaml', `project: invalid-hil-url
type: embedded
embedded:
  mode: hil
  port: 5220
  hil:
    control_url: ftp://127.0.0.1:5221
scenes:
  - name: sample
    actions: []
    checks: []
`);
  const hilBadUrlProc = runCli(['list', '--config', hilBadUrl], 60000);
  record('配置拒绝 HIL 非 HTTP 控制地址', hilBadUrlProc.status === 2
    && String(hilBadUrlProc.stderr).includes('只支持 http 或 https'),
  tail(hilBadUrlProc.stderr, 200));

  const hilActionInSimulation = await writeConfig('invalid-hil-action-simulation.yaml', `project: invalid-hil-action-simulation
type: embedded
embedded:
  mode: simulation
  port: 5220
scenes:
  - name: sample
    actions:
      - hil_firmware: { action: rollback, version: "0.9.0" }
    checks: []
`);
  const hilActionInSimulationProc = runCli(['list', '--config', hilActionInSimulation], 60000);
  record('配置拒绝仿真模式 HIL 动作', hilActionInSimulationProc.status === 2
    && String(hilActionInSimulationProc.stderr).includes('仅 embedded.mode=hil 支持'),
  tail(hilActionInSimulationProc.stderr, 200));

  const serialNoBridge = await writeConfig('invalid-serial-no-bridge.yaml', `project: invalid-serial-no-bridge
type: embedded
embedded:
  mode: simulation
  transport: serial
scenes:
  - name: sample
    actions: []
    checks: []
`);
  const serialNoBridgeProc = runCli(['list', '--config', serialNoBridge], 60000);
  record('配置拒绝串口缺桥接进程', serialNoBridgeProc.status === 2
    && String(serialNoBridgeProc.stderr).includes('必须配置 embedded.serial'), tail(serialNoBridgeProc.stderr, 200));

  const serialWithPort = await writeConfig('invalid-serial-port.yaml', `project: invalid-serial-port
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
`);
  const serialWithPortProc = runCli(['list', '--config', serialWithPort], 60000);
  record('配置拒绝串口同时配置 host/port', serialWithPortProc.status === 2
    && String(serialWithPortProc.stderr).includes('不使用 embedded.host/port'), tail(serialWithPortProc.stderr, 200));

  const serialHil = await writeConfig('invalid-serial-hil.yaml', `project: invalid-serial-hil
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
`);
  const serialHilProc = runCli(['list', '--config', serialHil], 60000);
  record('配置拒绝串口 HIL 组合', serialHilProc.status === 2
    && String(serialHilProc.stderr).includes('不支持 embedded.mode=hil'), tail(serialHilProc.stderr, 200));

  const prodProc = runCli(['run', 'acceptance-perf-prod', '--config', configs.perfProd], 60000);
  const prodText = `${prodProc.stdout ?? ''}\n${prodProc.stderr ?? ''}`;
  record('生产压测前置拒绝', prodProc.status === 2
    && prodText.includes('性能压测默认禁止指向非本地环境'), tail(prodText, 300));
}

async function scenarioLibraryPass(config) {
  const run = await runConfig('acceptance-library', config);
  if (!recordBasics('库通过', run, { exit: 0, verdict: 'pass' })) return;
  const { result, runDir, output } = run;
  const scene = sceneOf(run, 'test-suite');
  record('库适配器声明', result.type === 'library'
    && result.adapter?.id === 'library'
    && result.adapter?.name === '库适配器'
    && result.adapter?.reliability === 'high'
    && (result.adapter?.human_in_loop ?? []).length >= 3, JSON.stringify(result.adapter));
  record('库运行汇总', result.summary.libraryRuns === 1
    && result.summary.libraryFailures === 0
    && result.summary.protocolFailures === 0
    && result.summary.metricFailures === 0, JSON.stringify({
    libraryRuns: result.summary.libraryRuns,
    libraryFailures: result.summary.libraryFailures,
  }));
  record('库自动检查', checkOf(scene, '库运行「suite」退出码为 0')?.status === 'pass'
    && checkOf(scene, '库运行「suite」测试报告可解析')?.status === 'pass'
    && checkOf(scene, '库运行「suite」测试报告可解析')?.detail === '已读取并解析 JSON 报告',
  JSON.stringify((scene?.checks ?? []).map((check) => `${check.description}:${check.status}`)));
  record('库证据清单', result.artifacts?.libraryReports?.length === 1,
    JSON.stringify(result.artifacts?.libraryReports));
  const artifactPath = path.join(runDir, result.artifacts.libraryReports[0]);
  record('库证据落盘', await fileSize(artifactPath) > 1000, `${await fileSize(artifactPath)} 字节`);
  if (await exists(artifactPath)) {
    const artifact = await readJson(artifactPath);
    record('库证据结构', artifact.schema_version === 'eyeguard.library-run/1'
      && artifact.name === 'suite'
      && artifact.exit_code === 0
      && artifact.timed_out === false
      && artifact.report?.failed === 0
      && artifact.report?.total >= 800
      && artifact.report_error === null, artifact.schema_version);
  }
  const md = await readFile(path.join(runDir, 'report.md'), 'utf8');
  record('库 Markdown 报告', md.includes('库运行：1 次（失败 0）')
    && md.includes('#### 库测试运行序列')
    && md.includes('已读取并解析 JSON 报告'));
  const html = await readFile(path.join(runDir, 'report.html'), 'utf8');
  record('库 HTML 报告', html.includes('库测试运行序列') && html.includes('测试报告可解析'));
  record('库控制台摘要', output.includes('结论：可发布') && output.includes('库运行：1 次'),
    tail(output, 300));
}

async function scenarioLibraryBug(config) {
  const run = await runConfig('acceptance-library-bug', config);
  if (!recordBasics('库 bug', run, { exit: 2, verdict: 'blocked' })) return;
  const { result, runDir } = run;
  const scene = sceneOf(run, 'buggy-suite');
  record('库 bug 汇总', result.summary.libraryRuns === 1
    && result.summary.libraryFailures === 1, JSON.stringify({
    libraryRuns: result.summary.libraryRuns,
    libraryFailures: result.summary.libraryFailures,
  }));
  record('库 bug 检查失败', checkOf(scene, '测试报告失败数为 0')?.status === 'fail'
    && checkOf(scene, '库运行「buggy」退出码为 0')?.status === 'fail');
  record('库 bug 原因', (result.reasons ?? []).some((reason) =>
    reason.includes('[buggy-suite]') && reason.includes('测试报告失败数为 0')),
  (result.reasons ?? []).join('；'));
  const artifact = await readJson(path.join(runDir, result.artifacts.libraryReports[0]));
  record('库 bug 证据', artifact.exit_code === 1
    && artifact.report?.failed > 0
    && artifact.report_error === null, JSON.stringify({
    exit: artifact.exit_code,
    failed: artifact.report?.failed,
  }));
}

async function scenarioLibraryNoreport(config) {
  await sleep(1500);
  const run = await runConfig('acceptance-library-noreport', config);
  if (!recordBasics('库旧报告', run, { exit: 2, verdict: 'blocked' })) return;
  const { result, runDir } = run;
  const scene = sceneOf(run, 'missing-report');
  record('库旧报告检查失败', checkOf(scene, '应能读取测试报告')?.status === 'fail'
    && checkOf(scene, '库运行「missing-report」测试报告可解析')?.status === 'fail');
  record('库旧报告原因', (result.reasons ?? []).some((reason) =>
    reason.includes('报告文件早于本次运行，可能是旧产物')), (result.reasons ?? []).join('；'));
  const artifact = await readJson(path.join(runDir, result.artifacts.libraryReports[0]));
  record('库旧报告证据', artifact.exit_code === 0
    && artifact.report === null
    && String(artifact.report_error).includes('报告文件早于本次运行'),
  String(artifact.report_error));
}

async function scenarioPerfPass(config) {
  const run = await runConfig('acceptance-perf', config);
  if (!recordBasics('性能通过', run, { exit: 0, verdict: 'pass' })) return;
  const { result, runDir, output } = run;
  record('性能适配器声明', result.type === 'perf'
    && result.adapter?.id === 'perf'
    && result.adapter?.name === '性能适配器'
    && result.adapter?.reliability === 'medium'
    && (result.adapter?.human_in_loop ?? []).length >= 3, JSON.stringify(result.adapter));
  record('性能压测汇总', result.summary.perfLoads === 2
    && result.summary.perfErrors === 0
    && result.summary.perfP95Ms > 0
    && result.summary.perfP95Ms < 1000, JSON.stringify({
    perfLoads: result.summary.perfLoads,
    perfErrors: result.summary.perfErrors,
    perfP95Ms: result.summary.perfP95Ms,
  }));
  const fastScene = sceneOf(run, 'fast-load');
  const soakScene = sceneOf(run, 'soak-load');
  record('性能自动检查', checkOf(fastScene, '压测「fast」至少有一个成功请求')?.status === 'pass'
    && checkOf(soakScene, '压测「soak」至少有一个成功请求')?.status === 'pass'
    && checkOf(fastScene, '指标端点采集到请求计数')?.status === 'pass');
  record('性能证据清单', result.artifacts?.perfLoads?.length === 2,
    JSON.stringify(result.artifacts?.perfLoads));
  const fastArtifactPath = path.join(runDir, result.artifacts.perfLoads[0]);
  record('性能证据落盘', await fileSize(fastArtifactPath) > 1000,
    `${await fileSize(fastArtifactPath)} 字节`);
  if (await exists(fastArtifactPath)) {
    const artifact = await readJson(fastArtifactPath);
    record('性能证据结构', artifact.schema_version === 'eyeguard.perf-load/1'
      && artifact.request?.url === `http://127.0.0.1:${perfPort}/`
      && artifact.success > 0
      && artifact.failure === 0
      && artifact.error_rate === 0
      && artifact.rps > 0
      && artifact.stats.p50 <= artifact.stats.p95
      && artifact.stats.p95 <= artifact.stats.p99
      && artifact.windows.length >= 1
      && artifact.samples.length > 0
      && artifact.samples.length <= 200
      && artifact.metrics?.requests > 0
      && artifact.metric_error === null, JSON.stringify({
      total: artifact.total,
      rps: artifact.rps,
      stats: artifact.stats,
      windows: artifact.windows.length,
      samples: artifact.samples.length,
    }));
    const soakArtifact = await readJson(path.join(runDir, result.artifacts.perfLoads[1]));
    record('性能逐秒窗口', soakArtifact.windows.length >= 2
      && soakArtifact.windows.every((item) => item.failures === 0 && item.count > 0)
      && soakArtifact.stats.p95 >= 5, JSON.stringify(soakArtifact.windows));
  }
  const md = await readFile(path.join(runDir, 'report.md'), 'utf8');
  record('性能 Markdown 报告', md.includes('性能压测：2 轮（失败请求 0')
    && md.includes('#### 性能压测序列')
    && md.includes('逐秒窗口'));
  const html = await readFile(path.join(runDir, 'report.html'), 'utf8');
  record('性能 HTML 报告', html.includes('性能压测序列') && html.includes('逐秒窗口'));
  record('性能控制台摘要', output.includes('结论：可发布') && output.includes('压测：2 轮'),
    tail(output, 300));
}

async function scenarioPerfBug(config) {
  const run = await runConfig('acceptance-perf-bug', config);
  if (!recordBasics('性能 bug', run, { exit: 2, verdict: 'blocked' })) return;
  const { result, runDir } = run;
  const scene = sceneOf(run, 'impossible-latency');
  record('性能 bug 汇总', result.summary.perfLoads === 1
    && result.summary.perfErrors === 0, JSON.stringify({
    perfLoads: result.summary.perfLoads,
    perfErrors: result.summary.perfErrors,
  }));
  record('性能 bug 检查失败', checkOf(scene, '故意设置不可能的 p95 阈值')?.status === 'fail'
    && checkOf(scene, '压测「impossible」至少有一个成功请求')?.status === 'pass');
  record('性能 bug 原因', (result.reasons ?? []).some((reason) =>
    reason.includes('[impossible-latency]') && reason.includes('故意设置不可能的 p95 阈值')),
  (result.reasons ?? []).join('；'));
  const artifact = await readJson(path.join(runDir, result.artifacts.perfLoads[0]));
  record('性能 bug 证据', artifact.success > 0 && artifact.stats.p95 >= 0
    && artifact.samples.length > 0, JSON.stringify({ p95: artifact.stats.p95 }));
}

async function scenarioPerfNotisolated(config) {
  const run = await runConfig('acceptance-perf-notisolated', config);
  if (!recordBasics('性能未隔离', run, { exit: 1, verdict: 'needs_review' })) return;
  const { result, output } = run;
  record('性能未隔离降级原因', (result.reasons ?? []).some((reason) =>
    reason.includes('压测未标记 perf.isolated=true')), (result.reasons ?? []).join('；'));
  record('性能未隔离场景', result.scenes?.length === 1
    && result.scenes[0].verdict === 'needs_review'
    && result.scenes[0].checks.every((check) => check.status === 'pass'),
  (result.scenes ?? []).map((scene) => `${scene.name}:${scene.verdict}`).join(','));
  record('性能未隔离控制台摘要', output.includes('结论：需复核'), tail(output, 300));
}

async function scenarioPerfWebSocket(config) {
  const run = await runConfig('acceptance-perf-ws', config);
  if (!recordBasics('WebSocket 性能', run, { exit: 0, verdict: 'pass' })) return;
  const { result, runDir, output } = run;
  const scene = sceneOf(run, 'ws-echo');
  record('WebSocket 压测汇总', result.summary.perfLoads === 1
    && result.summary.perfErrors === 0
    && result.summary.perfP95Ms > 0, JSON.stringify({
    perfLoads: result.summary.perfLoads,
    perfErrors: result.summary.perfErrors,
    perfP95Ms: result.summary.perfP95Ms,
  }));
  record('WebSocket 自动检查', checkOf(scene, 'WebSocket 错误率为 0')?.status === 'pass'
    && checkOf(scene, 'WebSocket 往返 p95 低于 1000ms')?.status === 'pass'
    && checkOf(scene, '至少完成一次消息往返')?.status === 'pass'
    && checkOf(scene, '指标端点记录到 WebSocket 连接与消息')?.status === 'pass',
  JSON.stringify(scene?.checks?.map((check) => `${check.description}:${check.status}`)));
  const artifact = await readJson(path.join(runDir, result.artifacts.perfLoads[0]));
  record('WebSocket 证据结构', artifact.transport === 'websocket'
    && artifact.request?.method === 'WS'
    && artifact.request?.url === `ws://127.0.0.1:${perfPort}/ws`
    && artifact.request?.message_bytes > 0
    && artifact.websocket?.expect_reply === true
    && artifact.websocket?.message_bytes > 0
    && artifact.websocket?.reply_bytes > 0
    && artifact.success > 0
    && artifact.failure === 0
    && artifact.error_rate === 0
    && artifact.samples.length > 0
    && artifact.samples.every((sample) => sample.status === 101 && sample.replyBytes > 0)
    && artifact.metrics?.wsConnections > 0
    && artifact.metrics?.wsMessages > 0, JSON.stringify({
    transport: artifact.transport,
    request: artifact.request,
    websocket: artifact.websocket,
    success: artifact.success,
    failure: artifact.failure,
    samples: artifact.samples?.length,
    metrics: artifact.metrics,
  }));
  record('WebSocket 动作描述', scene?.actions?.[0]?.action === 'ws load（消息往返）',
    JSON.stringify(scene?.actions?.[0]));
  record('WebSocket 控制台摘要', output.includes('结论：可发布'), tail(output, 300));

  const deadConfig = await writeConfig('perf-ws-dead.yaml', `project: acceptance-perf-ws-dead
type: perf
base_url: http://127.0.0.1:${wsDeadPort}
perf:
  isolated: true
  transport: websocket
  timeout_ms: 500
  duration_ms: 300
  warmup_ms: 0
  concurrency: 1
  path: /ws
  websocket:
    message: ping
    reply_timeout_ms: 500
  metrics_path: /metrics
gate:
  allow_unknown: false
scenes:
  - name: ws-dead
    actions:
      - load: /ws
    checks:
      - type: metric
        expr: "errorRate === 0"
        description: "错误率为 0"
`);
  const deadRun = await runConfig('acceptance-perf-ws-dead', deadConfig);
  record('WebSocket 失败不静默', deadRun?.proc?.status === 2
    && deadRun.result?.verdict === 'blocked'
    && (deadRun.result?.reasons ?? []).some((reason) => reason.includes('WebSocket')),
  tail(deadRun.output ?? deadRun.proc.stderr, 300));
}

async function scenarioPerfGrpc(config) {
  const run = await runConfig('acceptance-perf-grpc', config);
  if (!recordBasics('gRPC 性能', run, { exit: 0, verdict: 'pass' })) return;
  const { result, runDir, output } = run;
  const scene = sceneOf(run, 'grpc-call');
  record('gRPC 压测汇总', result.summary.perfLoads === 1
    && result.summary.perfErrors === 0
    && result.summary.perfP95Ms > 0, JSON.stringify({
    perfLoads: result.summary.perfLoads,
    perfErrors: result.summary.perfErrors,
    perfP95Ms: result.summary.perfP95Ms,
  }));
  record('gRPC 自动检查', checkOf(scene, 'gRPC 错误率为 0')?.status === 'pass'
    && checkOf(scene, 'gRPC p95 低于 1000ms')?.status === 'pass'
    && checkOf(scene, '至少完成一次 gRPC 调用')?.status === 'pass'
    && checkOf(scene, '指标端点记录到 gRPC 调用')?.status === 'pass',
  JSON.stringify(scene?.checks?.map((check) => `${check.description}:${check.status}`)));
  const artifact = await readJson(path.join(runDir, result.artifacts.perfLoads[0]));
  record('gRPC 证据结构', artifact.transport === 'grpc'
    && artifact.request?.method === 'POST'
    && artifact.request?.url === `grpc://127.0.0.1:${grpcPort}/demo.Greeter/SayHello`
    && artifact.request?.message_bytes > 0
    && artifact.grpc?.service === 'demo.Greeter'
    && artifact.grpc?.method === 'SayHello'
    && artifact.grpc?.stream === false
    && artifact.grpc?.request_bytes > 0
    && artifact.grpc?.reply_bytes > 0
    && artifact.grpc?.response?.message === 'hello eyeguard'
    && artifact.grpc?.response?.count === 3
    && artifact.success > 0
    && artifact.failure === 0
    && artifact.error_rate === 0
    && artifact.samples.length > 0
    && artifact.samples.every((sample) => sample.status === 0 && sample.replyBytes > 0)
    && artifact.metrics?.grpcCalls > 0, JSON.stringify({
    transport: artifact.transport,
    request: artifact.request,
    grpc: artifact.grpc,
    success: artifact.success,
    failure: artifact.failure,
    samples: artifact.samples?.length,
    metrics: artifact.metrics,
  }));
  record('gRPC 动作描述', scene?.actions?.[0]?.action === 'grpc load（一元调用）',
    JSON.stringify(scene?.actions?.[0]));
  record('gRPC 控制台摘要', output.includes('结论：可发布'), tail(output, 300));

  const deadConfig = await writeConfig('perf-grpc-dead.yaml', `project: acceptance-perf-grpc-dead
type: perf
base_url: http://127.0.0.1:${wsDeadPort}
perf:
  isolated: true
  transport: grpc
  timeout_ms: 500
  duration_ms: 300
  warmup_ms: 0
  concurrency: 1
  grpc:
    proto: hello.proto
    service: demo.Greeter
    method: SayHello
    port: ${wsDeadPort}
    request:
      name: dead
  metrics_path: /metrics
gate:
  allow_unknown: false
scenes:
  - name: grpc-dead
    actions:
      - load:
          name: dead
    checks:
      - type: metric
        expr: "errorRate === 0"
        description: "错误率为 0"
`);
  const deadRun = await runConfig('acceptance-perf-grpc-dead', deadConfig);
  const deadArtifact = deadRun.result?.artifacts?.perfLoads?.length
    ? await readJson(path.join(deadRun.runDir, deadRun.result.artifacts.perfLoads[0]))
    : null;
  record('gRPC 失败不静默', deadRun?.proc?.status === 2
    && deadRun.result?.verdict === 'blocked'
    && (deadRun.result?.reasons ?? []).some((reason) => reason.includes('gRPC'))
    && deadArtifact?.transport === 'grpc'
    && deadArtifact?.failure > 0
    && String(deadArtifact?.samples?.[0]?.error ?? '').includes('gRPC'),
  tail(deadRun.output ?? deadRun.proc.stderr, 300));
}

async function scenarioGrpcContract(config, bugConfig) {
  const run = await runConfig('acceptance-perf-grpc-contract', config);
  if (!recordBasics('二进制 gRPC 契约通过', run, { exit: 0, verdict: 'pass' })) return;
  const checks = sceneOf(run, 'grpc-contract')?.checks ?? [];
  record('二进制 gRPC 契约检查通过', checks.length === 2
    && checks.every((check) => check.source === 'template'
      && check.kind === 'contract' && check.status === 'pass'),
  JSON.stringify(checks.map((check) => `${check.id}:${check.status}`)));
  record('二进制 gRPC 一元契约', String(checks[0]?.detail).includes('返回 1 条消息')
    && String(checks[0]?.detail).includes('二进制解码后均符合 proto3 demo.HelloReply 契约'),
  checks[0]?.detail);
  record('二进制 gRPC 流式契约', String(checks[1]?.detail).includes('返回 2 条消息')
    && String(checks[1]?.detail).includes('demo.HelloReply'), checks[1]?.detail);

  const bugRun = await runConfig('acceptance-perf-grpc-contract-bug', bugConfig);
  if (!recordBasics('二进制 gRPC 契约 bug', bugRun, { exit: 2, verdict: 'blocked' })) return;
  const bugChecks = sceneOf(bugRun, 'grpc-contract')?.checks ?? [];
  const bugCheck = bugChecks.find((check) => String(check.detail).includes('少于要求的最少'));
  record('二进制 gRPC 契约条数不足时阻断', bugCheck?.status === 'fail'
    && String(bugCheck?.detail).includes('最少 3 条'), JSON.stringify(bugCheck ?? null));
}

async function scenarioPerfMqtt(config) {
  const run = await runConfig('acceptance-perf-mqtt', config);
  if (!recordBasics('MQTT 性能', run, { exit: 0, verdict: 'pass' })) return;
  const { result, runDir, output } = run;
  const scene = sceneOf(run, 'mqtt-publish');
  record('MQTT 压测汇总', result.summary.perfLoads === 1
    && result.summary.perfErrors === 0
    && result.summary.perfP95Ms > 0, JSON.stringify({
    perfLoads: result.summary.perfLoads,
    perfErrors: result.summary.perfErrors,
    perfP95Ms: result.summary.perfP95Ms,
  }));
  record('MQTT 自动检查', checkOf(scene, 'MQTT 错误率为 0')?.status === 'pass'
    && checkOf(scene, 'MQTT 发布 p95 低于 1000ms')?.status === 'pass'
    && checkOf(scene, '至少完成一次 MQTT 发布')?.status === 'pass'
    && checkOf(scene, '指标端点记录到 MQTT 消息')?.status === 'pass',
  JSON.stringify(scene?.checks?.map((check) => `${check.description}:${check.status}`)));
  const artifact = await readJson(path.join(runDir, result.artifacts.perfLoads[0]));
  record('MQTT 证据结构', artifact.transport === 'mqtt'
    && artifact.request?.method === 'PUBLISH'
    && artifact.request?.url === `mqtt://127.0.0.1:${mqttPort}/eyeguard/load`
    && artifact.request?.message_bytes === 4
    && artifact.mqtt?.topic === 'eyeguard/load'
    && artifact.mqtt?.qos === 1
    && artifact.mqtt?.message_bytes === 4
    && artifact.mqtt?.reply_bytes > 0
    && artifact.success > 0
    && artifact.failure === 0
    && artifact.error_rate === 0
    && artifact.samples.length > 0
    && artifact.samples.every((sample) => sample.status === 0 && sample.replyBytes === 4)
    && artifact.metrics?.mqttMessages > 0, JSON.stringify({
    transport: artifact.transport,
    request: artifact.request,
    mqtt: artifact.mqtt,
    success: artifact.success,
    failure: artifact.failure,
    samples: artifact.samples?.length,
    metrics: artifact.metrics,
  }));
  record('MQTT 动作描述', scene?.actions?.[0]?.action === 'mqtt load（发布消息）',
    JSON.stringify(scene?.actions?.[0]));
  record('MQTT 控制台摘要', output.includes('结论：可发布'), tail(output, 300));

  const deadConfig = await writeConfig('perf-mqtt-dead.yaml', `project: acceptance-perf-mqtt-dead
type: perf
base_url: http://127.0.0.1:${wsDeadPort}
perf:
  isolated: true
  transport: mqtt
  timeout_ms: 500
  duration_ms: 300
  warmup_ms: 0
  concurrency: 1
  mqtt:
    topic: eyeguard/load
    message: ping
    qos: 1
    port: ${wsDeadPort}
  metrics_path: /metrics
gate:
  allow_unknown: false
scenes:
  - name: mqtt-dead
    actions:
      - load:
          name: dead
    checks:
      - type: metric
        expr: "errorRate === 0"
        description: "错误率为 0"
`);
  const deadRun = await runConfig('acceptance-perf-mqtt-dead', deadConfig);
  const deadArtifact = deadRun.result?.artifacts?.perfLoads?.length
    ? await readJson(path.join(deadRun.runDir, deadRun.result.artifacts.perfLoads[0]))
    : null;
  record('MQTT 失败不静默', deadRun?.proc?.status === 2
    && deadRun.result?.verdict === 'blocked'
    && (deadRun.result?.reasons ?? []).some((reason) => reason.includes('MQTT'))
    && deadArtifact?.transport === 'mqtt'
    && deadArtifact?.failure > 0
    && String(deadArtifact?.samples?.[0]?.error ?? '').includes('MQTT'),
  tail(deadRun.output ?? deadRun.proc.stderr, 300));
}

async function scenarioEmbeddedPass(config) {
  const run = await runConfig('acceptance-embedded', config);
  if (!recordBasics('嵌入式通过', run, { exit: 0, verdict: 'pass' })) return;
  const { result, runDir, output } = run;
  const scene = sceneOf(run, 'protocol-session');
  record('嵌入式适配器声明', result.type === 'embedded'
    && result.adapter?.id === 'embedded'
    && result.adapter?.name === '嵌入式适配器'
    && result.adapter?.reliability === 'medium-high'
    && (result.adapter?.human_in_loop ?? []).length >= 3, JSON.stringify(result.adapter));
  record('嵌入式帧汇总', result.summary.embeddedFrames === 3
    && result.summary.embeddedFailures === 0, JSON.stringify({
    embeddedFrames: result.summary.embeddedFrames,
    embeddedFailures: result.summary.embeddedFailures,
  }));
  record('嵌入式自动检查', ['帧 #1「ping」符合协议与时限预期',
    '帧 #2「read-temp」符合协议与时限预期',
    '帧 #3「echo」符合协议与时限预期']
    .every((description) => checkOf(scene, description)?.status === 'pass'));
  record('嵌入式证据清单', result.artifacts?.embedded?.length === 1,
    JSON.stringify(result.artifacts?.embedded));
  const artifactPath = path.join(runDir, result.artifacts.embedded[0]);
  record('嵌入式证据落盘', await fileSize(artifactPath) > 500, `${await fileSize(artifactPath)} 字节`);
  if (await exists(artifactPath)) {
    const artifact = await readJson(artifactPath);
    record('嵌入式证据结构', artifact.schema_version === 'eyeguard.embedded/1'
      && artifact.mode === 'simulation'
      && artifact.transport === 'tcp'
      && artifact.port === embeddedPort
      && artifact.frames.length === 3
      && artifact.frames.every((frame) => frame.status === 'ok' && frame.rttMs < 500)
      && String(artifact.summary).includes('3 帧'), JSON.stringify({
      mode: artifact.mode,
      port: artifact.port,
      summary: artifact.summary,
    }));
    const frameFiles = await Promise.all(
      artifact.frames.map((frame) => exists(path.join(runDir, frame.artifact))),
    );
    record('嵌入式帧证据落盘', frameFiles.every(Boolean),
      artifact.frames.map((frame) => frame.artifact).join(', '));
  }
  const md = await readFile(path.join(runDir, 'report.md'), 'utf8');
  record('嵌入式 Markdown 报告', md.includes('嵌入式帧：3 帧（失败 0）')
    && md.includes('#### 嵌入式证据')
    && md.includes('仿真模式：3 帧'));
  const html = await readFile(path.join(runDir, 'report.html'), 'utf8');
  record('嵌入式 HTML 报告', html.includes('嵌入式证据') && html.includes('500ms'));
  record('嵌入式控制台摘要', output.includes('结论：可发布') && output.includes('嵌入式帧：3 帧'),
    tail(output, 300));
}

async function scenarioEmbeddedBug(config) {
  const run = await runConfig('acceptance-embedded-bug', config);
  if (!recordBasics('嵌入式 bug', run, { exit: 2, verdict: 'blocked' })) return;
  const { result, runDir } = run;
  const scene = sceneOf(run, 'timing-bug');
  record('嵌入式 bug 汇总', result.summary.embeddedFrames === 1
    && result.summary.embeddedFailures === 1, JSON.stringify({
    embeddedFrames: result.summary.embeddedFrames,
    embeddedFailures: result.summary.embeddedFailures,
  }));
  record('嵌入式 bug 检查失败', checkOf(scene, '所有帧应在时限内通过')?.status === 'fail'
    && String(checkOf(scene, '帧 #1「slow-response」符合协议与时限预期')?.detail)
      .includes('超过预期 100ms'));
  record('嵌入式 bug 原因', (result.reasons ?? []).some((reason) =>
    reason.includes('[timing-bug]') && reason.includes('超过预期 100ms')),
  (result.reasons ?? []).join('；'));
  const artifact = await readJson(path.join(runDir, result.artifacts.embedded[0]));
  record('嵌入式 bug 证据', artifact.frames.length === 1
    && artifact.frames[0].status === 'mismatch'
    && artifact.frames[0].rttMs >= 100
    && artifact.frames[0].expectWithinMs === 100, JSON.stringify(artifact.frames[0]));
}

async function scenarioEmbeddedLog(config) {
  const run = await runConfig('acceptance-embedded-log', config);
  if (!recordBasics('嵌入式日志', run, { exit: 1, verdict: 'needs_review' })) return;
  const { result, runDir } = run;
  record('嵌入式日志汇总', result.summary.embeddedFrames === 0
    && result.summary.embeddedFailures === 0, JSON.stringify({
    embeddedFrames: result.summary.embeddedFrames,
  }));
  record('嵌入式日志降级原因', (result.reasons ?? []).some((reason) =>
    reason.includes('embedded.log 模式只保留日志证据')), (result.reasons ?? []).join('；'));
  const artifact = await readJson(path.join(runDir, result.artifacts.embedded[0]));
  record('嵌入式日志证据', artifact.mode === 'log'
    && artifact.frames.length === 0
    && artifact.logs.length === 1
    && String(artifact.logs[0].text).includes('boot ok'), JSON.stringify({
    mode: artifact.mode,
    logs: artifact.logs?.map((log) => log.path),
  }));
  const md = await readFile(path.join(runDir, 'report.md'), 'utf8');
  record('嵌入式日志 Markdown 报告', md.includes('embedded.log 模式只保留日志证据')
    && md.includes('日志包含启动记录'));
}

async function scenarioEmbeddedSerialPass(config) {
  const run = await runConfig('acceptance-embedded-serial', config);
  if (!recordBasics('嵌入式串口桥接通过', run, { exit: 0, verdict: 'pass' })) return;
  const { result, runDir, output } = run;
  const scene = sceneOf(run, 'serial-session');
  record('嵌入式串口桥接帧汇总', result.summary.embeddedFrames === 3
    && result.summary.embeddedFailures === 0, JSON.stringify({
    embeddedFrames: result.summary.embeddedFrames,
    embeddedFailures: result.summary.embeddedFailures,
  }));
  record('嵌入式串口桥接自动检查', ['串口桥接三帧协议全部通过', '串口桥接最大往返低于 500ms']
    .every((description) => checkOf(scene, description)?.status === 'pass'),
  JSON.stringify(scene?.checks?.map((check) => `${check.description}:${check.status}`)));
  const artifact = await readJson(path.join(runDir, result.artifacts.embedded[0]));
  record('嵌入式串口证据结构与传输', artifact.schema_version === 'eyeguard.embedded/1'
    && artifact.transport === 'serial'
    && artifact.host === null
    && artifact.port === null
    && artifact.serial?.bridge_command === 'node'
    && artifact.serial?.device === 'COM3'
    && artifact.serial?.baud_rate === 115200
    && artifact.frames.length === 3
    && artifact.frames.every((frame) => frame.status === 'ok' && frame.rttMs < 500),
  JSON.stringify({
    transport: artifact.transport,
    host: artifact.host,
    port: artifact.port,
    serial: artifact.serial,
    frames: artifact.frames?.map((frame) => frame.status),
  }));
  const frameArtifact = await readJson(path.join(runDir, artifact.frames[0].artifact));
  record('嵌入式串口帧证据含桥接配置', frameArtifact.transport === 'serial'
    && frameArtifact.host === null
    && frameArtifact.serial?.bridge_command === 'node'
    && frameArtifact.serial?.device === 'COM3', JSON.stringify(frameArtifact.serial));
  record('嵌入式串口控制台摘要', output.includes('结论：可发布') && output.includes('嵌入式帧：3 帧'),
    tail(output, 300));
}

async function scenarioEmbeddedSerialTimeout(config) {
  const run = await runConfig('acceptance-embedded-serial-timeout', config);
  if (!recordBasics('嵌入式串口桥接超时', run, { exit: 2, verdict: 'blocked' })) return;
  const { result, runDir } = run;
  const scene = sceneOf(run, 'serial-timeout');
  record('嵌入式串口超时帧状态', result.summary.embeddedFrames === 1
    && result.summary.embeddedFailures === 1, JSON.stringify({
    embeddedFrames: result.summary.embeddedFrames,
    embeddedFailures: result.summary.embeddedFailures,
  }));
  record('嵌入式串口超时检查失败', checkOf(scene, '串口桥接应在时限内回帧')?.status === 'fail');
  record('嵌入式串口超时原因不静默', (result.reasons ?? []).some((reason) =>
    reason.includes('[serial-timeout]') && reason.includes('等待响应超时（300ms）')),
  (result.reasons ?? []).join('；'));
  const artifact = await readJson(path.join(runDir, result.artifacts.embedded[0]));
  record('嵌入式串口超时证据', artifact.transport === 'serial'
    && artifact.frames.length === 1
    && artifact.frames[0].status === 'timeout'
    && String(artifact.frames[0].error).includes('300ms'), JSON.stringify(artifact.frames[0]));
}

async function scenarioCleanup() {
  record(`端口 ${perfPort} 未残留`, (await isPortOpen(perfPort)) === false);
  record(`端口 ${embeddedPort} 未残留`, (await isPortOpen(embeddedPort)) === false);
  record(`端口 ${grpcPort} 未残留`, (await isPortOpen(grpcPort)) === false);
  record(`端口 ${mqttPort} 未残留`, (await isPortOpen(mqttPort)) === false);
}

async function main() {
  if (await isPortOpen(perfPort) || await isPortOpen(embeddedPort)
    || await isPortOpen(wsDeadPort) || await isPortOpen(grpcPort) || await isPortOpen(mqttPort)) {
    throw new Error(`端口 ${perfPort}/${embeddedPort}/${wsDeadPort}/${grpcPort}/${mqttPort} 已被占用；请先停止相关服务再跑验收`);
  }
  let configs;
  try {
    configs = await prepare();
    await scenarioRegistry();
    await scenarioShippedDemos();
    await scenarioRejections(configs);
    await scenarioLibraryPass(configs.libraryPass);
    await scenarioLibraryBug(configs.libraryBug);
    await scenarioLibraryNoreport(configs.libraryNoreport);
    await scenarioPerfPass(configs.perfPass);
    await scenarioPerfBug(configs.perfBug);
    await scenarioPerfNotisolated(configs.perfNotisolated);
    await scenarioPerfWebSocket(configs.perfWs);
    await scenarioPerfGrpc(configs.perfGrpc);
    await scenarioGrpcContract(configs.perfGrpcContract, configs.perfGrpcContractBug);
    await scenarioPerfMqtt(configs.perfMqtt);
    await scenarioEmbeddedPass(configs.embeddedPass);
    await scenarioEmbeddedBug(configs.embeddedBug);
    await scenarioEmbeddedLog(configs.embeddedLog);
await scenarioEmbeddedSerialPass(configs.embeddedSerial);
await scenarioEmbeddedSerialTimeout(configs.embeddedSerialTimeout);
    await scenarioCleanup();
  } finally {
    await sleep(300);
  }

  console.log('');
  console.log(`验收结果：${checks.length - failed}/${checks.length} 通过`);
  if (failed > 0) {
    console.log('失败项：');
    for (const check of checks.filter((item) => !item.ok)) {
      console.log(`- ${check.name}${check.detail ? `：${check.detail}` : ''}`);
    }
    process.exitCode = 1;
  }
}

main().catch(async (error) => {
  console.error(`验收中断：${error.stack ?? error.message}`);
  process.exitCode = 2;
});
