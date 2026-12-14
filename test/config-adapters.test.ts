import test from 'node:test';
import assert from 'node:assert/strict';

import { ConfigError } from '../src/config/primitives.js';
import {
  parseApi,
  parseCli,
  parseLibrary,
  parsePerfBaseline,
  parsePerf,
  parseEmbeddedHil,
  parseEmbeddedSerial,
  parseEmbedded,
  parseDesktop,
  parseGame,
} from '../src/config/adapters.js';

function expectConfigError(fn: () => unknown, pattern: RegExp): void {
  assert.throws(fn, (err: unknown) => {
    assert.ok(err instanceof ConfigError, `应抛出 ConfigError，实际为 ${String(err)}`);
    assert.match((err as Error).message, pattern);
    return true;
  });
}

const huge = 'x'.repeat(70000);

test('适配器配置：api 缺省/自定义/URL/headers', () => {
  assert.deepEqual(parseApi(undefined), { baseUrl: undefined, timeoutMs: 15000, headers: {} });
  assert.deepEqual(parseApi({
    base_url: 'https://example.com',
    timeout_ms: 100,
    headers: { A: '1' },
  }), { baseUrl: 'https://example.com', timeoutMs: 100, headers: { A: '1' } });
  expectConfigError(() => parseApi({ base_url: 'ftp://x' }), /api.base_url 必须是合法的 http\(s\) URL/);
  expectConfigError(() => parseApi({ base_url: 'not a url' }), /api.base_url 必须是合法的 http\(s\) URL/);
  expectConfigError(() => parseApi({ timeout_ms: 99 }), /api.timeout_ms 必须是/);
  expectConfigError(() => parseApi({ timeout_ms: 300001 }), /api.timeout_ms 必须是/);
  expectConfigError(() => parseApi({ headers: [] }), /api.headers 必须是对象/);
  expectConfigError(() => parseApi({ headers: { A: 1 } }), /api.headers.A 必须是字符串/);
});

test('适配器配置：cli 与 library 缺省/自定义/边界', () => {
  assert.deepEqual(parseCli(undefined), { cwd: undefined, env: {}, timeoutMs: 60000, watchFiles: [] });
  assert.deepEqual(parseCli({
    cwd: '/tmp',
    env: { A: '1' },
    timeout_ms: 100,
    watch_files: ['a', 'b'],
  }), { cwd: '/tmp', env: { A: '1' }, timeoutMs: 100, watchFiles: ['a', 'b'] });
  expectConfigError(() => parseCli({ watch_files: {} }), /cli.watch_files 必须是字符串数组/);
  expectConfigError(() => parseCli({ watch_files: Array.from({ length: 21 }, () => 'a') }), /cli.watch_files 最多 20 项/);
  expectConfigError(() => parseCli({ watch_files: [1] }), /cli.watch_files\[0\] 必须是非空字符串/);
  expectConfigError(() => parseCli({ timeout_ms: 99 }), /cli.timeout_ms 必须是/);
  expectConfigError(() => parseCli({ env: [] }), /cli.env 必须是对象/);

  assert.deepEqual(parseLibrary(undefined), {
    cwd: undefined,
    env: {},
    timeoutMs: 120000,
    testCommand: undefined,
    reportPath: undefined,
  });
  assert.deepEqual(parseLibrary({
    cwd: '/tmp',
    env: { A: '1' },
    timeout_ms: 100,
    test_command: 'node test.js',
    report_path: 'r.json',
  }), {
    cwd: '/tmp',
    env: { A: '1' },
    timeoutMs: 100,
    testCommand: 'node test.js',
    reportPath: 'r.json',
  });
  expectConfigError(() => parseLibrary({ timeout_ms: 99 }), /library.timeout_ms 必须是/);
  expectConfigError(() => parseLibrary({ env: [] }), /library.env 必须是对象/);
});

test('适配器配置：perf baseline 缺省/自定义/范围', () => {
  assert.deepEqual(parsePerfBaseline(undefined), { enabled: false, tolerancePct: 20, minDeltaMs: 10 });
  assert.deepEqual(parsePerfBaseline({ enabled: true, tolerance_pct: 0, min_delta_ms: 60000 }), {
    enabled: true,
    tolerancePct: 0,
    minDeltaMs: 60000,
  });
  expectConfigError(() => parsePerfBaseline({ enabled: 1 }), /perf.baseline.enabled 必须是 true 或 false/);
  expectConfigError(() => parsePerfBaseline({ tolerance_pct: -1 }), /tolerance_pct 必须在/);
  expectConfigError(() => parsePerfBaseline({ tolerance_pct: 10001 }), /tolerance_pct 必须在/);
  expectConfigError(() => parsePerfBaseline({ min_delta_ms: -1 }), /min_delta_ms 必须在/);
  expectConfigError(() => parsePerfBaseline({ min_delta_ms: 60001 }), /min_delta_ms 必须在/);
});

test('适配器配置：perf HTTP 缺省与全字段', () => {
  const perf = parsePerf(undefined, false);
  assert.equal(perf.transport, 'http');
  assert.equal(perf.method, 'GET');
  assert.equal(perf.durationMs, 5000);
  assert.equal(perf.concurrency, 5);
  assert.equal(perf.warmupMs, 500);
  assert.equal(perf.timeoutMs, 3000);
  assert.equal(perf.path, '/');
  assert.equal(perf.maxSamples, 2000);
  assert.deepEqual(perf.websocket, { expectReply: false, replyTimeoutMs: 3000 });
  assert.equal(perf.mqtt, undefined);
  assert.equal(perf.grpc, undefined);
  assert.equal(perf.baseline.enabled, false);

  const full = parsePerf({
    transport: 'http',
    method: 'post',
    duration_ms: 100,
    concurrency: 1,
    warmup_ms: 0,
    timeout_ms: 100,
    path: '/api',
    headers: { A: '1' },
    max_samples: 0,
    metrics_path: 'm.json',
    isolated: true,
    allow_on_production: true,
    baseline: { enabled: true },
  }, false);
  assert.equal(full.method, 'POST');
  assert.equal(full.durationMs, 100);
  assert.equal(full.concurrency, 1);
  assert.equal(full.warmupMs, 0);
  assert.equal(full.timeoutMs, 100);
  assert.equal(full.path, '/api');
  assert.deepEqual(full.headers, { A: '1' });
  assert.equal(full.maxSamples, 0);
  assert.equal(full.metricsPath, 'm.json');
  assert.equal(full.isolated, true);
  assert.equal(full.allowOnProduction, true);

  expectConfigError(() => parsePerf({ transport: 'udp' }, false), /perf.transport 不支持 udp/);
  expectConfigError(() => parsePerf({ method: 'TRACE' }, false), /perf.method 不支持 TRACE/);
  expectConfigError(() => parsePerf({ transport: 'websocket', method: 'POST' }, false), /只能是 GET/);
  expectConfigError(() => parsePerf({ websocket: 1 }, false), /perf.websocket 必须是对象/);
  expectConfigError(() => parsePerf({ websocket: { message: 'x' } }, false), /只在 perf.transport=websocket 时可用/);
  expectConfigError(() => parsePerf({ transport: 'websocket', websocket: { message: huge } }, false), /perf.websocket.message 不能超过/);
  expectConfigError(() => parsePerf({ timeout_ms: 99 }, false), /perf.timeout_ms 必须是/);
  expectConfigError(() => parsePerf({ duration_ms: 99 }, false), /perf.duration_ms 必须是/);
  expectConfigError(() => parsePerf({ concurrency: 0 }, false), /perf.concurrency 必须是/);
  expectConfigError(() => parsePerf({ warmup_ms: -1 }, false), /perf.warmup_ms 必须是/);
  expectConfigError(() => parsePerf({ max_samples: -1 }, false), /perf.max_samples 必须是/);
  expectConfigError(() => parsePerf({ headers: [] }, false), /perf.headers 必须是对象/);
  expectConfigError(() => parsePerf({ isolated: 1 }, false), /perf.isolated 必须是 true 或 false/);
  expectConfigError(() => parsePerf({ allow_on_production: 1 }, false), /perf.allow_on_production 必须是 true 或 false/);
  expectConfigError(() => parsePerf({ isolated: true, allow_on_production: true }, true), /不应同时设置/);
});

test('适配器配置：perf websocket 字段与默认 expectReply', () => {
  const withMessage = parsePerf({
    transport: 'websocket',
    websocket: { message: 'hello', reply_timeout_ms: 100 },
  }, false);
  assert.equal(withMessage.transport, 'websocket');
  assert.deepEqual(withMessage.websocket, { message: 'hello', expectReply: true, replyTimeoutMs: 100 });
  const noMessage = parsePerf({ transport: 'websocket', websocket: {} }, false);
  assert.deepEqual(noMessage.websocket, { expectReply: false, replyTimeoutMs: 3000 });
  const explicit = parsePerf({
    transport: 'websocket',
    websocket: { message: 'm', expect_reply: false },
  }, false);
  assert.equal(explicit.websocket.expectReply, false);
  expectConfigError(() => parsePerf({ transport: 'websocket', websocket: { expect_reply: 1 } }, false), /expect_reply 必须是 true 或 false/);
  expectConfigError(() => parsePerf({ transport: 'websocket', websocket: { reply_timeout_ms: 99 } }, false), /reply_timeout_ms 必须是/);
});

test('适配器配置：perf MQTT 必填/全字段/边界', () => {
  const full = parsePerf({
    transport: 'mqtt',
    mqtt: {
      topic: 't',
      message: 'm',
      qos: 1,
      client_id_prefix: 'p',
      username: 'u',
      password: 'p',
      port: 1,
      tls: true,
    },
  }, false);
  assert.equal(full.transport, 'mqtt');
  assert.equal(full.method, 'PUBLISH');
  assert.deepEqual(full.mqtt, {
    topic: 't',
    message: 'm',
    qos: 1,
    clientIdPrefix: 'p',
    username: 'u',
    password: 'p',
    port: 1,
    tls: true,
  });
  assert.equal(full.websocket.expectReply, false);
  expectConfigError(() => parsePerf({ transport: 'mqtt', method: 'GET' }, false), /只能是 PUBLISH/);
  expectConfigError(() => parsePerf({ mqtt: 1 }, false), /perf.mqtt 必须是对象/);
  expectConfigError(() => parsePerf({ mqtt: { topic: 't' } }, false), /只在 perf.transport=mqtt 时可用/);
  expectConfigError(() => parsePerf({ transport: 'mqtt', mqtt: {} }, false), /必须配置 perf.mqtt.topic/);
  expectConfigError(() => parsePerf({ transport: 'mqtt', mqtt: { topic: 't' } }, false), /必须配置 perf.mqtt.message/);
  expectConfigError(() => parsePerf({ transport: 'mqtt', mqtt: { topic: 't', message: huge } }, false), /perf.mqtt.message 不能超过/);
  expectConfigError(() => parsePerf({ transport: 'mqtt', mqtt: { topic: 't', message: 'm', client_id_prefix: 'x'.repeat(65001) } }, false), /client_id_prefix 过长/);
  expectConfigError(() => parsePerf({ transport: 'mqtt', mqtt: { topic: 't', message: 'm', password: 'p' } }, false), /必须与 perf.mqtt.username 同时配置/);
  expectConfigError(() => parsePerf({ transport: 'mqtt', mqtt: { topic: 't', message: 'm', qos: 2 } }, false), /qos 必须是/);
  expectConfigError(() => parsePerf({ transport: 'mqtt', mqtt: { topic: 't', message: 'm', port: 0 } }, false), /port 必须是/);
  expectConfigError(() => parsePerf({ transport: 'mqtt', mqtt: { topic: 't', message: 'm', tls: 1 } }, false), /tls 必须是 true 或 false/);
});

test('适配器配置：perf gRPC 必填/全字段/强制头', () => {
  const full = parsePerf({
    transport: 'grpc',
    grpc: {
      proto: 'p.proto',
      service: 'S',
      method: 'M',
      request: { a: 1 },
      stream: true,
      port: 1,
      tls: true,
      authority: 'a',
    },
  }, false);
  assert.equal(full.transport, 'grpc');
  assert.equal(full.method, 'POST');
  assert.deepEqual(full.grpc, {
    proto: 'p.proto',
    service: 'S',
    method: 'M',
    request: { a: 1 },
    stream: true,
    port: 1,
    tls: true,
    authority: 'a',
  });
  const minimal = parsePerf({ transport: 'grpc', grpc: { proto: 'p', service: 's', method: 'm' } }, false);
  assert.deepEqual(minimal.grpc, { proto: 'p', service: 's', method: 'm', request: {}, stream: false });
  expectConfigError(() => parsePerf({ transport: 'grpc', method: 'GET' }, false), /只能是 POST/);
  expectConfigError(() => parsePerf({ grpc: 1 }, false), /perf.grpc 必须是对象/);
  expectConfigError(() => parsePerf({ grpc: { proto: 'p' } }, false), /只在 perf.transport=grpc 时可用/);
  expectConfigError(() => parsePerf({ transport: 'grpc', grpc: {} }, false), /必须配置 perf.grpc.proto/);
  expectConfigError(() => parsePerf({ transport: 'grpc', grpc: { proto: 'p' } }, false), /必须配置 perf.grpc.service/);
  expectConfigError(() => parsePerf({ transport: 'grpc', grpc: { proto: 'p', service: 's' } }, false), /必须配置 perf.grpc.method/);
  expectConfigError(() => parsePerf({ transport: 'grpc', grpc: { proto: 'p', service: 's', method: 'm', request: [] } }, false), /request 必须是 JSON 对象/);
  expectConfigError(() => parsePerf({ transport: 'grpc', grpc: { proto: 'p', service: 's', method: 'm', stream: 1 } }, false), /stream 必须是 true 或 false/);
  expectConfigError(() => parsePerf({ transport: 'grpc', grpc: { proto: 'p', service: 's', method: 'm', port: 0 } }, false), /port 必须是/);
  expectConfigError(() => parsePerf({ transport: 'grpc', grpc: { proto: 'p', service: 's', method: 'm', tls: 1 } }, false), /tls 必须是 true 或 false/);
  expectConfigError(() => parsePerf({ transport: 'grpc', grpc: { proto: 'p', service: 's', method: 'm' }, headers: { ':path': 'x' } }, false), /不能覆盖 gRPC 强制头/);
  expectConfigError(() => parsePerf({ transport: 'grpc', grpc: { proto: 'p', service: 's', method: 'm' }, headers: { TE: 'x' } }, false), /不能覆盖 gRPC 强制头/);
});

test('适配器配置：embedded HIL 缺省/协议/字段边界', () => {
  assert.equal(parseEmbeddedHil(undefined, 'simulation'), undefined);
  expectConfigError(() => parseEmbeddedHil(undefined, 'hil'), /需要 embedded.hil.control_url/);
  expectConfigError(() => parseEmbeddedHil({}, 'simulation'), /仅在 embedded.mode=hil 时可用/);
  assert.deepEqual(parseEmbeddedHil({ control_url: 'http://127.0.0.1:1/' }, 'hil'), {
    controlUrl: 'http://127.0.0.1:1',
    timeoutMs: 15000,
  });
  assert.deepEqual(parseEmbeddedHil({
    control_url: 'https://h/',
    token: 't',
    timeout_ms: 1000,
  }, 'hil'), { controlUrl: 'https://h', token: 't', timeoutMs: 1000 });
  expectConfigError(() => parseEmbeddedHil({}, 'hil'), /control_url 必须是非空字符串/);
  expectConfigError(() => parseEmbeddedHil({ control_url: 'not a url' }, 'hil'), /不是合法 URL/);
  expectConfigError(() => parseEmbeddedHil({ control_url: 'ftp://x' }, 'hil'), /只支持 http 或 https/);
  expectConfigError(() => parseEmbeddedHil({ control_url: 'http://x', timeout_ms: 999 }, 'hil'), /timeout_ms 必须是/);
});

test('适配器配置：embedded serial 必填/参数/边界', () => {
  assert.deepEqual(parseEmbeddedSerial({ bridge_command: 'node' }, 'simulation'), {
    bridgeCommand: 'node',
    bridgeArgs: [],
  });
  assert.deepEqual(parseEmbeddedSerial({
    bridge_command: 'node',
    bridge_args: ['a'],
    device: 'COM3',
    baud_rate: 115200,
  }, 'log'), {
    bridgeCommand: 'node',
    bridgeArgs: ['a'],
    device: 'COM3',
    baudRate: 115200,
  });
  expectConfigError(() => parseEmbeddedSerial(undefined, 'simulation'), /必须配置 embedded.serial/);
  expectConfigError(() => parseEmbeddedSerial({}, 'hil'), /serial 不支持 embedded.mode=hil/);
  expectConfigError(() => parseEmbeddedSerial({}, 'simulation'), /bridge_command 必须是非空字符串/);
  expectConfigError(() => parseEmbeddedSerial({ bridge_command: 'x'.repeat(1025) }, 'simulation'), /最长 1024 字符/);
  expectConfigError(() => parseEmbeddedSerial({ bridge_command: 'n', bridge_args: {} }, 'simulation'), /bridge_args 必须是字符串数组/);
  expectConfigError(() => parseEmbeddedSerial({ bridge_command: 'n', bridge_args: Array.from({ length: 33 }, () => 'a') }, 'simulation'), /最多 32 项/);
  expectConfigError(() => parseEmbeddedSerial({ bridge_command: 'n', bridge_args: [1] }, 'simulation'), /bridge_args\[0\] 必须是非空字符串/);
  expectConfigError(() => parseEmbeddedSerial({ bridge_command: 'n', baud_rate: 0 }, 'simulation'), /baud_rate 必须是/);
});

test('适配器配置：embedded TCP/serial 模式与日志约束', () => {
  const base = parseEmbedded(undefined, false);
  assert.equal(base.mode, 'simulation');
  assert.equal(base.transport, 'tcp');
  assert.equal(base.host, '127.0.0.1');
  assert.equal(base.port, 0);
  assert.equal(base.timeoutMs, 1500);
  assert.equal(base.maxLogBytes, 262144);

  const log = parseEmbedded({ mode: 'log', logs: ['a.log'], host: 'h', timeout_ms: 100, max_log_bytes: 1024 }, true);
  assert.equal(log.mode, 'log');
  assert.equal(log.host, 'h');
  assert.equal(log.timeoutMs, 100);
  assert.equal(log.maxLogBytes, 1024);

  const serial = parseEmbedded({
    mode: 'simulation',
    transport: 'serial',
    serial: { bridge_command: 'node' },
    logs: ['a.log'],
    timeout_ms: 100,
    max_log_bytes: 1024,
  }, true);
  assert.equal(serial.transport, 'serial');
  assert.equal(serial.host, '');
  assert.equal(serial.port, 0);

  expectConfigError(() => parseEmbedded({ mode: 'console' }, false), /mode 只支持/);
  expectConfigError(() => parseEmbedded({ transport: 'udp' }, false), /transport 只支持/);
  expectConfigError(() => parseEmbedded({ logs: {} }, false), /logs 必须是字符串数组/);
  expectConfigError(() => parseEmbedded({ logs: Array.from({ length: 21 }, () => 'a') }, false), /logs 最多 20 项/);
  expectConfigError(() => parseEmbedded({ logs: [1] }, false), /logs\[0\] 必须是非空字符串/);
  expectConfigError(
    () => parseEmbedded({ transport: 'serial', serial: { bridge_command: 'n' }, port: 1 }, false),
    /不使用 embedded.host\/port/,
  );
  expectConfigError(
    () => parseEmbedded({ mode: 'log', transport: 'serial', serial: { bridge_command: 'n' } }, true),
    /必须配置至少一个 embedded.logs/,
  );
  expectConfigError(
    () => parseEmbedded({ transport: 'serial', serial: { bridge_command: 'n' }, timeout_ms: 99 }, false),
    /timeout_ms 必须是/,
  );
  expectConfigError(() => parseEmbedded({}, true), /必须配置 embedded.port/);
  expectConfigError(() => parseEmbedded({ mode: 'log' }, true), /必须配置至少一个 embedded.logs/);
  expectConfigError(() => parseEmbedded({ port: 70000 }, false), /port 必须是/);
  expectConfigError(() => parseEmbedded({ transport: 'serial', serial: { bridge_command: 'n' }, max_log_bytes: 1 }, false), /max_log_bytes 必须是/);
});

test('适配器配置：desktop 必填/正则/日志/边界', () => {
  assert.deepEqual(parseDesktop(undefined, false), {
    windowTitle: undefined,
    processName: undefined,
    logs: [],
    timeoutMs: 8000,
    retries: 1,
    retryBackoffMs: 400,
    controlTimeoutMs: 2000,
  });
  const full = parseDesktop({
    window_title: '^Notepad$',
    process_name: 'notepad.exe',
    logs: ['a.log'],
    timeout_ms: 500,
    retries: 0,
    retry_backoff_ms: 0,
    control_timeout_ms: 200,
  }, true);
  assert.equal(full.windowTitle, '^Notepad$');
  assert.equal(full.processName, 'notepad.exe');
  assert.deepEqual(full.logs, ['a.log']);
  assert.equal(full.timeoutMs, 500);
  assert.equal(full.retries, 0);
  assert.equal(full.retryBackoffMs, 0);
  assert.equal(full.controlTimeoutMs, 200);
  assert.equal(parseDesktop({ process_name: 'p' }, true).windowTitle, undefined);
  expectConfigError(() => parseDesktop({}, true), /至少一项/);
  expectConfigError(() => parseDesktop({ window_title: '(' }, false), /必须是合法的正则表达式/);
  expectConfigError(() => parseDesktop({ logs: {} }, false), /desktop.logs 必须是字符串数组/);
  expectConfigError(() => parseDesktop({ logs: Array.from({ length: 21 }, () => 'a') }, false), /desktop.logs 最多 20 项/);
  expectConfigError(() => parseDesktop({ logs: [1] }, false), /logs\[0\] 必须是非空字符串/);
  expectConfigError(() => parseDesktop({ timeout_ms: 499 }, false), /timeout_ms 必须是/);
  expectConfigError(() => parseDesktop({ retries: 4 }, false), /retries 必须是/);
  expectConfigError(() => parseDesktop({ retry_backoff_ms: 5001 }, false), /retry_backoff_ms 必须是/);
  expectConfigError(() => parseDesktop({ control_timeout_ms: 199 }, false), /control_timeout_ms 必须是/);
});

test('适配器配置：game 维度/遍历/VLM 与默认键位', () => {
  const g2 = parseGame(undefined, 'web');
  assert.equal(g2.dimension, '2d');
  assert.deepEqual(g2.traversal.keys, { up: 'ArrowUp', down: 'ArrowDown', left: 'ArrowLeft', right: 'ArrowRight' });
  assert.equal(g2.traversal.stepTimeoutMs, 1200);
  assert.deepEqual(g2.traversal.navmesh, { corridorWidth: 1.5, arriveRadius: 0.35, fallThreshold: 2 });
  assert.equal(g2.traversal.vlm.enabled, false);
  assert.equal(g2.traversal.vlm.goal, '探索场景中的主要区域，覆盖尽量多的导航节点');
  assert.equal(g2.traversal.vlm.maxGoals, 3);
  assert.deepEqual(g2.probeChecks, []);

  const g3 = parseGame({ dimension: '3d', traversal: { step_timeout_ms: 100, keys: { up: 'W' } } }, 'game3d');
  assert.equal(g3.dimension, '3d');
  assert.equal(g3.traversal.stepTimeoutMs, 100);
  assert.deepEqual(g3.traversal.keys, { up: 'W', down: 'KeyS', left: 'KeyA', right: 'KeyD' });
  expectConfigError(() => parseGame({ dimension: '4d' }, 'web'), /dimension 只支持 2d 或 3d/);
  expectConfigError(() => parseGame({ dimension: '3d' }, 'web'), /与 type: web 不匹配/);
  expectConfigError(() => parseGame({ dimension: '2d' }, 'game3d'), /与 type: game3d 不匹配/);
  expectConfigError(() => parseGame({ traversal: { navmesh: {} } }, 'web'), /navmesh 仅 3D/);
  expectConfigError(() => parseGame({ traversal: { vlm: {} } }, 'web'), /vlm 仅 3D/);
  expectConfigError(() => parseGame({ traversal: { navmesh: { corridor_width: 0.1 } } }, 'game3d'), /corridor_width 必须在/);
  expectConfigError(() => parseGame({ traversal: { navmesh: { arrive_radius: 0.01 } } }, 'game3d'), /arrive_radius 必须在/);
  expectConfigError(() => parseGame({ traversal: { navmesh: { fall_threshold: 1001 } } }, 'game3d'), /fall_threshold 必须在/);
  expectConfigError(
    () => parseGame({ traversal: { navmesh: { corridor_width: 1, arrive_radius: 0.5 } } }, 'game3d'),
    /必须小于 corridor_width 的一半/,
  );
  expectConfigError(() => parseGame({ traversal: { vlm: { enabled: true } } }, 'game3d'), /必须配置 provider/);
  expectConfigError(() => parseGame({ traversal: { vlm: { enabled: 1 } } }, 'game3d'), /vlm.enabled 必须是 true 或 false/);
  const vlm = parseGame({
    dimension: '3d',
    traversal: {
      vlm: { enabled: true, provider: { name: 'p', model: 'm' }, goal: 'g', max_goals: 1 },
    },
  }, 'game3d');
  assert.equal(vlm.traversal.vlm.enabled, true);
  assert.equal(vlm.traversal.vlm.goal, 'g');
  assert.equal(vlm.traversal.vlm.maxGoals, 1);
  expectConfigError(() => parseGame({ dimension: '3d', traversal: { vlm: { max_goals: 0 } } }, 'game3d'), /max_goals 必须是/);
  expectConfigError(() => parseGame({ traversal: { script_paths: {} } }, 'web'), /script_paths 必须是数组/);
  expectConfigError(() => parseGame({ probe_checks: {} }, 'web'), /probe_checks 必须是字符串数组/);
  expectConfigError(() => parseGame({ probe_checks: [1] }, 'web'), /probe_checks\[0\] 必须是非空字符串/);
});

test('适配器配置：game 3D/2D 脚本路径与坐标校验', () => {
  const g3 = parseGame({
    dimension: '3d',
    traversal: { script_paths: [{ name: 'p', nodes: ['a', 'b'] }] },
  }, 'game3d');
  assert.deepEqual(g3.traversal.scriptPaths, [{ name: 'p', waypoints: [], nodes: ['a', 'b'] }]);
  expectConfigError(
    () => parseGame({ dimension: '3d', traversal: { script_paths: [{ name: 'p', nodes: ['a'] }, { name: 'p', nodes: ['b'] }] } }, 'game3d'),
    /脚本路径名重复/,
  );
  expectConfigError(
    () => parseGame({ dimension: '3d', traversal: { script_paths: [{ name: 'p', waypoints: [[1, 2]] }] } }, 'game3d'),
    /waypoints 仅 2D/,
  );
  expectConfigError(
    () => parseGame({ dimension: '3d', traversal: { script_paths: [{ name: 'p', nodes: [] }] } }, 'game3d'),
    /nodes 必须是非空数组/,
  );
  expectConfigError(
    () => parseGame({ dimension: '3d', traversal: { script_paths: [{ name: 'p', nodes: Array.from({ length: 101 }, (_, i) => `n${i}`) }] } }, 'game3d'),
    /nodes 最多 100 个节点/,
  );
  expectConfigError(
    () => parseGame({ dimension: '3d', traversal: { script_paths: [{ name: 'p', nodes: ['a', 'a'] }] } }, 'game3d'),
    /路径包含原地踏步/,
  );
  expectConfigError(
    () => parseGame({ dimension: '3d', traversal: { script_paths: [{ name: 'p', nodes: [1] }] } }, 'game3d'),
    /nodes\[0\] 必须是非空字符串/,
  );

  const g2 = parseGame({
    traversal: { script_paths: [{ name: 'p', waypoints: [[0, 0], [1, 2]] }] },
  }, 'web');
  assert.deepEqual(g2.traversal.scriptPaths, [{ name: 'p', waypoints: [[0, 0], [1, 2]], nodes: [] }]);
  expectConfigError(() => parseGame({ traversal: { script_paths: [{ name: 'p', nodes: ['a'] }] } }, 'web'), /nodes 仅 3D/);
  expectConfigError(() => parseGame({ traversal: { script_paths: [{ name: 'p', waypoints: [] }] } }, 'web'), /waypoints 必须是非空数组/);
  expectConfigError(() => parseGame({ traversal: { script_paths: [{ name: 'p', waypoints: Array.from({ length: 101 }, () => [0, 0]) }] } }, 'web'), /waypoints 最多 100 个坐标/);
  expectConfigError(() => parseGame({ traversal: { script_paths: [{ name: 'p', waypoints: [[0]] }] } }, 'web'), /必须是 \[col, row\]/);
  expectConfigError(() => parseGame({ traversal: { script_paths: [{ name: 'p', waypoints: [[-1, 0]] }] } }, 'web'), /waypoints\[0\]\[0\] 必须是/);
  expectConfigError(() => parseGame({ traversal: { script_paths: [{ name: 'p', waypoints: [[0, 10001]] }] } }, 'web'), /waypoints\[0\]\[1\] 必须是/);
  expectConfigError(() => parseGame({ traversal: { script_paths: [1] } }, 'web'), /script_paths\[0\] 必须是对象/);
  expectConfigError(() => parseGame({ traversal: { script_paths: [{ waypoints: [[0, 0]] }] } }, 'web'), /name 必须是非空字符串/);
  expectConfigError(() => parseGame({ traversal: { step_timeout_ms: 99 } }, 'web'), /step_timeout_ms 必须是/);
  expectConfigError(() => parseGame({ traversal: { keys: { up: 1 } } }, 'web'), /keys.up 必须是非空字符串/);
});
