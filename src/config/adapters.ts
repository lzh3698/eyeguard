// 适配器配置段：API、CLI、库、性能（HTTP/WS/MQTT/gRPC）、桌面、嵌入式（HIL/串口）、游戏。
import type {
  ApiConfig,
  CliConfig,
  DesktopConfig,
  EmbeddedConfig,
  EmbeddedHilConfig,
  EmbeddedMode,
  EmbeddedSerialConfig,
  GameConfig,
  LibraryConfig,
  PerfBaselineConfig,
  PerfConfig,
  PerfGrpcConfig,
  PerfMqttConfig,
  ProjectType,
} from '../types.js';
import { ConfigError, isObject, asObject, asString, optionalString, asInt, asFloatRange, asBool, parseStringMap, assertHttpUrl } from './primitives.js';
import { parseOpenAiProvider } from './vision-provider.js';
import { HTTP_METHODS } from './actions.js';

export function parseApi(value: unknown): ApiConfig {
  const obj = isObject(value) ? value : {};
  const baseUrl = optionalString(obj.base_url, 'api.base_url');
  assertHttpUrl(baseUrl, 'api.base_url');
  return {
    baseUrl,
    timeoutMs: obj.timeout_ms === undefined
      ? 15000
      : asInt(obj.timeout_ms, 'api.timeout_ms', 100, 300000),
    headers: parseStringMap(obj.headers, 'api.headers'),
  };
}

export function parseCli(value: unknown): CliConfig {
  const obj = isObject(value) ? value : {};
  const watchRaw = obj.watch_files === undefined ? [] : obj.watch_files;
  if (!Array.isArray(watchRaw)) throw new ConfigError('cli.watch_files 必须是字符串数组');
  if (watchRaw.length > 20) throw new ConfigError('cli.watch_files 最多 20 项');
  return {
    cwd: optionalString(obj.cwd, 'cli.cwd'),
    env: parseStringMap(obj.env, 'cli.env'),
    timeoutMs: obj.timeout_ms === undefined
      ? 60000
      : asInt(obj.timeout_ms, 'cli.timeout_ms', 100, 600000),
    watchFiles: watchRaw.map((item, i) => asString(item, `cli.watch_files[${i}]`)),
  };
}

export function parseLibrary(value: unknown): LibraryConfig {
  const obj = isObject(value) ? value : {};
  return {
    cwd: optionalString(obj.cwd, 'library.cwd'),
    env: parseStringMap(obj.env, 'library.env'),
    timeoutMs: obj.timeout_ms === undefined
      ? 120000
      : asInt(obj.timeout_ms, 'library.timeout_ms', 100, 600000),
    testCommand: optionalString(obj.test_command, 'library.test_command'),
    reportPath: optionalString(obj.report_path, 'library.report_path'),
  };
}

export function parsePerfBaseline(value: unknown): PerfBaselineConfig {
  const obj = isObject(value) ? value : {};
  return {
    enabled: obj.enabled === undefined ? false : asBool(obj.enabled, 'perf.baseline.enabled'),
    tolerancePct: obj.tolerance_pct === undefined
      ? 20
      : asFloatRange(obj.tolerance_pct, 'perf.baseline.tolerance_pct', 0, 10000),
    minDeltaMs: obj.min_delta_ms === undefined
      ? 10
      : asFloatRange(obj.min_delta_ms, 'perf.baseline.min_delta_ms', 0, 60000),
  };
}

export function parsePerf(value: unknown, required: boolean): PerfConfig {
  const obj = isObject(value) ? value : {};
  const transportRaw = optionalString(obj.transport, 'perf.transport') ?? 'http';
  if (transportRaw !== 'http' && transportRaw !== 'websocket' && transportRaw !== 'mqtt' && transportRaw !== 'grpc') {
    throw new ConfigError(`perf.transport 不支持 ${transportRaw}（可用：http、websocket、mqtt、grpc）`);
  }
  const transport = transportRaw;
  const defaultMethod = transport === 'mqtt' ? 'PUBLISH' : transport === 'grpc' ? 'POST' : 'GET';
  const method = (optionalString(obj.method, 'perf.method') ?? defaultMethod).toUpperCase();
  if (transport === 'mqtt') {
    if (method !== 'PUBLISH') {
      throw new ConfigError('perf.transport=mqtt 时 perf.method 只能是 PUBLISH（消息队列发布固定为 PUBLISH）');
    }
  } else if (transport === 'grpc') {
    if (method !== 'POST') {
      throw new ConfigError('perf.transport=grpc 时 perf.method 只能是 POST（gRPC 固定为 HTTP/2 POST）');
    }
  } else {
    if (!HTTP_METHODS.includes(method)) {
      throw new ConfigError(`perf.method 不支持 ${method}（可用：${HTTP_METHODS.join('、')}）`);
    }
    if (transport === 'websocket' && method !== 'GET') {
      throw new ConfigError('perf.transport=websocket 时 perf.method 只能是 GET（WebSocket 握手固定为 GET）');
    }
  }
  if (obj.websocket !== undefined && !isObject(obj.websocket)) {
    throw new ConfigError('perf.websocket 必须是对象');
  }
  const wsObj = isObject(obj.websocket) ? obj.websocket : {};
  if (transport !== 'websocket' && Object.keys(wsObj).length > 0) {
    throw new ConfigError('perf.websocket 只在 perf.transport=websocket 时可用，不会静默忽略');
  }
  const timeoutMs = obj.timeout_ms === undefined
    ? 3000
    : asInt(obj.timeout_ms, 'perf.timeout_ms', 100, 60000);
  const wsMessage = optionalString(wsObj.message, 'perf.websocket.message');
  if (wsMessage !== undefined && Buffer.byteLength(wsMessage, 'utf8') > 65536) {
    throw new ConfigError('perf.websocket.message 不能超过 65536 字节');
  }
  if (obj.mqtt !== undefined && !isObject(obj.mqtt)) {
    throw new ConfigError('perf.mqtt 必须是对象');
  }
  const mqttObj = isObject(obj.mqtt) ? obj.mqtt : {};
  if (transport !== 'mqtt' && Object.keys(mqttObj).length > 0) {
    throw new ConfigError('perf.mqtt 只在 perf.transport=mqtt 时可用，不会静默忽略');
  }
  let mqtt: PerfMqttConfig | undefined;
  if (transport === 'mqtt') {
    const topic = optionalString(mqttObj.topic, 'perf.mqtt.topic');
    if (topic === undefined) throw new ConfigError('perf.transport=mqtt 时必须配置 perf.mqtt.topic');
    const message = optionalString(mqttObj.message, 'perf.mqtt.message');
    if (message === undefined) throw new ConfigError('perf.transport=mqtt 时必须配置 perf.mqtt.message');
    if (Buffer.byteLength(message, 'utf8') > 65536) {
      throw new ConfigError('perf.mqtt.message 不能超过 65536 字节');
    }
    const clientIdPrefix = optionalString(mqttObj.client_id_prefix, 'perf.mqtt.client_id_prefix') ?? 'eyeguard';
    if (Buffer.byteLength(clientIdPrefix, 'utf8') > 65000) {
      throw new ConfigError('perf.mqtt.client_id_prefix 过长（加上进程号后必须不超过 65535 字节）');
    }
    const username = mqttObj.username === undefined
      ? undefined
      : optionalString(mqttObj.username, 'perf.mqtt.username');
    const password = mqttObj.password === undefined
      ? undefined
      : optionalString(mqttObj.password, 'perf.mqtt.password');
    if (password !== undefined && username === undefined) {
      throw new ConfigError('perf.mqtt.password 必须与 perf.mqtt.username 同时配置（MQTT 3.1.1 不允许只设置密码）');
    }
    mqtt = {
      topic,
      message,
      qos: mqttObj.qos === undefined ? 0 : asInt(mqttObj.qos, 'perf.mqtt.qos', 0, 1) as 0 | 1,
      clientIdPrefix,
      ...(username === undefined ? {} : { username }),
      ...(password === undefined ? {} : { password }),
      ...(mqttObj.port === undefined ? {} : { port: asInt(mqttObj.port, 'perf.mqtt.port', 1, 65535) }),
      ...(mqttObj.tls === undefined ? {} : { tls: asBool(mqttObj.tls, 'perf.mqtt.tls') }),
    };
  }
  if (obj.grpc !== undefined && !isObject(obj.grpc)) {
    throw new ConfigError('perf.grpc 必须是对象');
  }
  const grpcObj = isObject(obj.grpc) ? obj.grpc : {};
  if (transport !== 'grpc' && Object.keys(grpcObj).length > 0) {
    throw new ConfigError('perf.grpc 只在 perf.transport=grpc 时可用，不会静默忽略');
  }
  let grpc: PerfGrpcConfig | undefined;
  if (transport === 'grpc') {
    const proto = optionalString(grpcObj.proto, 'perf.grpc.proto');
    if (proto === undefined) throw new ConfigError('perf.transport=grpc 时必须配置 perf.grpc.proto（本地 .proto 文件）');
    const service = optionalString(grpcObj.service, 'perf.grpc.service');
    if (service === undefined) throw new ConfigError('perf.transport=grpc 时必须配置 perf.grpc.service');
    const grpcMethod = optionalString(grpcObj.method, 'perf.grpc.method');
    if (grpcMethod === undefined) throw new ConfigError('perf.transport=grpc 时必须配置 perf.grpc.method');
    if (grpcObj.request !== undefined && !isObject(grpcObj.request)) {
      throw new ConfigError('perf.grpc.request 必须是 JSON 对象');
    }
    grpc = {
      proto,
      service,
      method: grpcMethod,
      request: isObject(grpcObj.request) ? grpcObj.request : {},
      stream: grpcObj.stream === undefined ? false : asBool(grpcObj.stream, 'perf.grpc.stream'),
      ...(grpcObj.port === undefined ? {} : { port: asInt(grpcObj.port, 'perf.grpc.port', 1, 65535) }),
      ...(grpcObj.tls === undefined ? {} : { tls: asBool(grpcObj.tls, 'perf.grpc.tls') }),
      ...(grpcObj.authority === undefined
        ? {}
        : { authority: optionalString(grpcObj.authority, 'perf.grpc.authority') }),
    };
  }
  const perf: PerfConfig = {
    isolated: obj.isolated === undefined ? false : asBool(obj.isolated, 'perf.isolated'),
    allowOnProduction: obj.allow_on_production === undefined
      ? false
      : asBool(obj.allow_on_production, 'perf.allow_on_production'),
    transport,
    durationMs: obj.duration_ms === undefined
      ? 5000
      : asInt(obj.duration_ms, 'perf.duration_ms', 100, 300000),
    concurrency: obj.concurrency === undefined
      ? 5
      : asInt(obj.concurrency, 'perf.concurrency', 1, 50),
    warmupMs: obj.warmup_ms === undefined
      ? 500
      : asInt(obj.warmup_ms, 'perf.warmup_ms', 0, 60000),
    timeoutMs,
    method,
    path: optionalString(obj.path, 'perf.path') ?? '/',
    headers: parseStringMap(obj.headers, 'perf.headers'),
    maxSamples: obj.max_samples === undefined
      ? 2000
      : asInt(obj.max_samples, 'perf.max_samples', 0, 20000),
    metricsPath: optionalString(obj.metrics_path, 'perf.metrics_path'),
    websocket: {
      ...(wsMessage === undefined ? {} : { message: wsMessage }),
      expectReply: wsObj.expect_reply === undefined
        ? wsMessage !== undefined
        : asBool(wsObj.expect_reply, 'perf.websocket.expect_reply'),
      replyTimeoutMs: wsObj.reply_timeout_ms === undefined
        ? timeoutMs
        : asInt(wsObj.reply_timeout_ms, 'perf.websocket.reply_timeout_ms', 100, 60000),
    },
    ...(mqtt === undefined ? {} : { mqtt }),
    ...(grpc === undefined ? {} : { grpc }),
    baseline: parsePerfBaseline(obj.baseline),
  };
  if (transport === 'grpc') {
    for (const name of Object.keys(perf.headers)) {
      const lower = name.toLowerCase();
      if (lower.startsWith(':') || ['content-type', 'te', 'grpc-timeout', 'user-agent'].includes(lower)) {
        throw new ConfigError(`perf.headers 不能覆盖 gRPC 强制头「${name}」（content-type/te/grpc-timeout/user-agent 与伪头由客户端管理）`);
      }
    }
  }
  if (required && perf.isolated && perf.allowOnProduction) {
    throw new ConfigError('perf.isolated=true 与 perf.allow_on_production=true 不应同时设置；隔离环境不应指向生产');
  }
  return perf;
}

export function parseEmbeddedHil(value: unknown, mode: EmbeddedMode): EmbeddedHilConfig | undefined {
  if (value === undefined) {
    if (mode === 'hil') {
      throw new ConfigError('embedded.mode=hil 需要 embedded.hil.control_url（继电器/夹具控制接口）');
    }
    return undefined;
  }
  if (mode !== 'hil') {
    throw new ConfigError('embedded.hil 仅在 embedded.mode=hil 时可用');
  }
  const obj = isObject(value) ? value : {};
  const controlUrlRaw = asString(obj.control_url, 'embedded.hil.control_url');
  let parsed: URL;
  try {
    parsed = new URL(controlUrlRaw);
  } catch {
    throw new ConfigError(`embedded.hil.control_url 不是合法 URL：${controlUrlRaw}`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new ConfigError('embedded.hil.control_url 只支持 http 或 https');
  }
  return {
    controlUrl: controlUrlRaw.replace(/\/+$/, ''),
    ...(obj.token === undefined ? {} : { token: asString(obj.token, 'embedded.hil.token') }),
    timeoutMs: obj.timeout_ms === undefined
      ? 15000
      : asInt(obj.timeout_ms, 'embedded.hil.timeout_ms', 1000, 120000),
  };
}

export function parseEmbeddedSerial(value: unknown, mode: EmbeddedMode): EmbeddedSerialConfig {
  if (!isObject(value)) {
    throw new ConfigError('embedded.transport=serial 时必须配置 embedded.serial（外部桥接进程）');
  }
  if (mode === 'hil') {
    throw new ConfigError('embedded.transport=serial 不支持 embedded.mode=hil；HIL 夹具目前只走 TCP');
  }
  const bridgeCommand = asString(value.bridge_command, 'embedded.serial.bridge_command').trim();
  if (bridgeCommand === '') {
    throw new ConfigError('embedded.serial.bridge_command 不能为空');
  }
  if (bridgeCommand.length > 1024) {
    throw new ConfigError('embedded.serial.bridge_command 最长 1024 字符');
  }
  const argsRaw = value.bridge_args === undefined ? [] : value.bridge_args;
  if (!Array.isArray(argsRaw)) throw new ConfigError('embedded.serial.bridge_args 必须是字符串数组');
  if (argsRaw.length > 32) throw new ConfigError('embedded.serial.bridge_args 最多 32 项');
  const bridgeArgs = argsRaw.map((item, i) => asString(item, `embedded.serial.bridge_args[${i}]`));
  return {
    bridgeCommand,
    bridgeArgs,
    ...(value.device === undefined
      ? {}
      : { device: asString(value.device, 'embedded.serial.device') }),
    ...(value.baud_rate === undefined
      ? {}
      : { baudRate: asInt(value.baud_rate, 'embedded.serial.baud_rate', 1, 4000000) }),
  };
}

export function parseEmbedded(value: unknown, required: boolean): EmbeddedConfig {
  const obj = isObject(value) ? value : {};
  const modeRaw = optionalString(obj.mode, 'embedded.mode') ?? 'simulation';
  if (modeRaw !== 'simulation' && modeRaw !== 'log' && modeRaw !== 'hil') {
    throw new ConfigError('embedded.mode 只支持 simulation、log 或 hil');
  }
  const transportRaw = optionalString(obj.transport, 'embedded.transport') ?? 'tcp';
  if (transportRaw !== 'tcp' && transportRaw !== 'serial') {
    throw new ConfigError('embedded.transport 只支持 tcp 或 serial');
  }
  const logsRaw = obj.logs === undefined ? [] : obj.logs;
  if (!Array.isArray(logsRaw)) throw new ConfigError('embedded.logs 必须是字符串数组');
  if (logsRaw.length > 20) throw new ConfigError('embedded.logs 最多 20 项');
  const logs = logsRaw.map((item, i) => asString(item, `embedded.logs[${i}]`));
  if (transportRaw === 'serial') {
    if (obj.host !== undefined || obj.port !== undefined) {
      throw new ConfigError('embedded.transport=serial 时不使用 embedded.host/port，请改用 embedded.serial');
    }
    if (required && modeRaw === 'log' && logs.length === 0) {
      throw new ConfigError('embedded.mode=log 时必须配置至少一个 embedded.logs 文件');
    }
    const serial = parseEmbeddedSerial(obj.serial, modeRaw);
    return {
      mode: modeRaw,
      transport: 'serial',
      host: '',
      port: 0,
      serial,
      timeoutMs: obj.timeout_ms === undefined
        ? 1500
        : asInt(obj.timeout_ms, 'embedded.timeout_ms', 100, 60000),
      logs,
      maxLogBytes: obj.max_log_bytes === undefined
        ? 262144
        : asInt(obj.max_log_bytes, 'embedded.max_log_bytes', 1024, 10485760),
    };
  }
  const port = obj.port === undefined ? 0 : asInt(obj.port, 'embedded.port', 1, 65535);
  if (required && modeRaw !== 'log' && port === 0) {
    throw new ConfigError(`embedded.mode=${modeRaw} 时必须配置 embedded.port`);
  }
  if (required && modeRaw === 'log' && logs.length === 0) {
    throw new ConfigError('embedded.mode=log 时必须配置至少一个 embedded.logs 文件');
  }
  const hil = parseEmbeddedHil(obj.hil, modeRaw);
  return {
    mode: modeRaw,
    transport: 'tcp',
    host: optionalString(obj.host, 'embedded.host') ?? '127.0.0.1',
    port,
    timeoutMs: obj.timeout_ms === undefined
      ? 1500
      : asInt(obj.timeout_ms, 'embedded.timeout_ms', 100, 60000),
    logs,
    maxLogBytes: obj.max_log_bytes === undefined
      ? 262144
      : asInt(obj.max_log_bytes, 'embedded.max_log_bytes', 1024, 10485760),
    ...(hil ? { hil } : {}),
  };
}

export function parseDesktop(value: unknown, required: boolean): DesktopConfig {
  const obj = isObject(value) ? value : {};
  const windowTitle = optionalString(obj.window_title, 'desktop.window_title');
  const processName = optionalString(obj.process_name, 'desktop.process_name');
  if (required && !windowTitle && !processName) {
    throw new ConfigError('desktop 适配器需要 desktop.window_title 或 desktop.process_name 至少一项');
  }
  if (windowTitle) {
    try {
      new RegExp(windowTitle);
    } catch {
      throw new ConfigError('desktop.window_title 必须是合法的正则表达式');
    }
  }
  const logsRaw = obj.logs === undefined ? [] : obj.logs;
  if (!Array.isArray(logsRaw)) throw new ConfigError('desktop.logs 必须是字符串数组');
  if (logsRaw.length > 20) throw new ConfigError('desktop.logs 最多 20 项');
  return {
    windowTitle,
    processName,
    logs: logsRaw.map((item, i) => asString(item, `desktop.logs[${i}]`)),
    timeoutMs: obj.timeout_ms === undefined
      ? 8000
      : asInt(obj.timeout_ms, 'desktop.timeout_ms', 500, 60000),
    retries: obj.retries === undefined
      ? 1
      : asInt(obj.retries, 'desktop.retries', 0, 3),
    retryBackoffMs: obj.retry_backoff_ms === undefined
      ? 400
      : asInt(obj.retry_backoff_ms, 'desktop.retry_backoff_ms', 0, 5000),
    controlTimeoutMs: obj.control_timeout_ms === undefined
      ? 2000
      : asInt(obj.control_timeout_ms, 'desktop.control_timeout_ms', 200, 15000),
  };
}

export function parseGame(value: unknown, type: ProjectType): GameConfig {
  const obj = isObject(value) ? value : {};
  const expectedDimension = type === 'game3d' ? '3d' : '2d';
  const dimension = optionalString(obj.dimension, 'game.dimension') ?? expectedDimension;
  if (dimension !== '2d' && dimension !== '3d') {
    throw new ConfigError(`game.dimension 只支持 2d 或 3d，当前为 ${dimension}`);
  }
  if (dimension !== expectedDimension) {
    throw new ConfigError(
      `game.dimension: ${dimension} 与 type: ${type} 不匹配（game3d 使用 3d，其余类型使用 2d）`,
    );
  }
  const traversal = isObject(obj.traversal) ? obj.traversal : {};
  if (dimension === '2d' && traversal.navmesh !== undefined) {
    throw new ConfigError('game.traversal.navmesh 仅 3D 游戏支持');
  }
  if (dimension === '2d' && traversal.vlm !== undefined) {
    throw new ConfigError('game.traversal.vlm 仅 3D 游戏支持');
  }
  const keys = isObject(traversal.keys) ? traversal.keys : {};
  const navmeshRaw = traversal.navmesh === undefined
    ? {}
    : asObject(traversal.navmesh, 'game.traversal.navmesh');
  const navmesh = {
    corridorWidth: navmeshRaw.corridor_width === undefined
      ? 1.5
      : asFloatRange(navmeshRaw.corridor_width, 'game.traversal.navmesh.corridor_width', 0.2, 100),
    arriveRadius: navmeshRaw.arrive_radius === undefined
      ? 0.35
      : asFloatRange(navmeshRaw.arrive_radius, 'game.traversal.navmesh.arrive_radius', 0.05, 10),
    fallThreshold: navmeshRaw.fall_threshold === undefined
      ? 2
      : asFloatRange(navmeshRaw.fall_threshold, 'game.traversal.navmesh.fall_threshold', 0.2, 1000),
  };
  if (navmesh.arriveRadius * 2 >= navmesh.corridorWidth) {
    throw new ConfigError(
      'game.traversal.navmesh.arrive_radius 必须小于 corridor_width 的一半，否则偏离检测与到达判定会互相冲突',
    );
  }
  const vlmRaw = traversal.vlm === undefined
    ? {}
    : asObject(traversal.vlm, 'game.traversal.vlm');
  const vlmEnabled = vlmRaw.enabled === undefined
    ? false
    : asBool(vlmRaw.enabled, 'game.traversal.vlm.enabled');
  const vlmProvider = vlmRaw.provider === undefined
    ? undefined
    : parseOpenAiProvider(vlmRaw.provider, 'game.traversal.vlm.provider');
  if (vlmEnabled && !vlmProvider) {
    throw new ConfigError('game.traversal.vlm.enabled=true 时必须配置 provider');
  }
  const vlm = {
    enabled: vlmEnabled,
    provider: vlmProvider,
    goal: optionalString(vlmRaw.goal, 'game.traversal.vlm.goal')
      ?? '探索场景中的主要区域，覆盖尽量多的导航节点',
    maxGoals: vlmRaw.max_goals === undefined
      ? 3
      : asInt(vlmRaw.max_goals, 'game.traversal.vlm.max_goals', 1, 20),
  };
  const pathsRaw = traversal.script_paths === undefined ? [] : traversal.script_paths;
  if (!Array.isArray(pathsRaw)) throw new ConfigError('game.traversal.script_paths 必须是数组');
  const names = new Set<string>();
  const scriptPaths = pathsRaw.map((item, i) => {
    const label = `game.traversal.script_paths[${i}]`;
    const pathObj = asObject(item, label);
    const name = asString(pathObj.name, `${label}.name`);
    if (names.has(name)) throw new ConfigError(`脚本路径名重复：${name}`);
    names.add(name);
    if (dimension === '3d') {
      if (pathObj.waypoints !== undefined) {
        throw new ConfigError(`${label}.waypoints 仅 2D 游戏支持；3D 请使用 nodes（导航节点 id）`);
      }
      if (!Array.isArray(pathObj.nodes) || pathObj.nodes.length === 0) {
        throw new ConfigError(`${label}.nodes 必须是非空数组（导航节点 id）`);
      }
      if (pathObj.nodes.length > 100) {
        throw new ConfigError(`${label}.nodes 最多 100 个节点`);
      }
      const nodes = pathObj.nodes.map((node, j) => asString(node, `${label}.nodes[${j}]`));
      for (let j = 1; j < nodes.length; j += 1) {
        if (nodes[j] === nodes[j - 1]) {
          throw new ConfigError(`${label}.nodes[${j}] 与上一个节点重复，路径包含原地踏步`);
        }
      }
      return { name, waypoints: [] as Array<[number, number]>, nodes };
    }
    if (pathObj.nodes !== undefined) {
      throw new ConfigError(`${label}.nodes 仅 3D 游戏支持；2D 请使用 waypoints`);
    }
    if (!Array.isArray(pathObj.waypoints) || pathObj.waypoints.length === 0) {
      throw new ConfigError(`${label}.waypoints 必须是非空数组`);
    }
    if (pathObj.waypoints.length > 100) {
      throw new ConfigError(`${label}.waypoints 最多 100 个坐标`);
    }
    const waypoints = pathObj.waypoints.map((point, j) => {
      if (!Array.isArray(point) || point.length !== 2) {
        throw new ConfigError(`${label}.waypoints[${j}] 必须是 [col, row]`);
      }
      return [
        asInt(point[0], `${label}.waypoints[${j}][0]`, 0, 10000),
        asInt(point[1], `${label}.waypoints[${j}][1]`, 0, 10000),
      ] as [number, number];
    });
    return { name, waypoints, nodes: [] as string[] };
  });
  const checksRaw = obj.probe_checks === undefined ? [] : obj.probe_checks;
  if (!Array.isArray(checksRaw)) throw new ConfigError('game.probe_checks 必须是字符串数组');
  const defaultKeys = dimension === '3d'
    ? { up: 'KeyW', down: 'KeyS', left: 'KeyA', right: 'KeyD' }
    : { up: 'ArrowUp', down: 'ArrowDown', left: 'ArrowLeft', right: 'ArrowRight' };
  return {
    dimension,
    traversal: {
      keys: {
        up: optionalString(keys.up, 'game.traversal.keys.up') ?? defaultKeys.up,
        down: optionalString(keys.down, 'game.traversal.keys.down') ?? defaultKeys.down,
        left: optionalString(keys.left, 'game.traversal.keys.left') ?? defaultKeys.left,
        right: optionalString(keys.right, 'game.traversal.keys.right') ?? defaultKeys.right,
      },
      stepTimeoutMs: traversal.step_timeout_ms === undefined
        ? (dimension === '3d' ? 4000 : 1200)
        : asInt(traversal.step_timeout_ms, 'game.traversal.step_timeout_ms', 100, 10000),
      navmesh,
      scriptPaths,
      vlm,
    },
    probeChecks: checksRaw.map((item, i) => asString(item, `game.probe_checks[${i}]`)),
  };
}
