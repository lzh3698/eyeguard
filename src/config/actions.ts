// 动作、检查、模板与蜕变关系配置段（parseAction 为统一的动作分派入口）。
import type {
  ActionConfig,
  CheckConfig,
  EmbeddedFrameProbe,
  MetamorphicRelationConfig,
  MetamorphicRequestSpec,
  ScriptedExpectationConfig,
  TemplateConfig,
} from '../types.js';
import { ConfigError, asObject, asString, optionalString, asNumber, asInt, asBool, parseStringMap, optionalRawString } from './primitives.js';
import { isOracleRelationType } from '../oracles/types.js'; import { parseOracleRelationSpec } from '../oracles/config.js';

export const HTTP_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'];

export function parseRequestAction(value: unknown, label: string): ActionConfig {
  if (typeof value === 'string') {
    const text = asString(value, label);
    const match = /^([A-Za-z]+)\s+(.+)$/.exec(text);
    if (!match) return { kind: 'request', method: 'GET', url: text };
    const method = match[1]!.toUpperCase();
    if (!HTTP_METHODS.includes(method)) {
      throw new ConfigError(`${label} 不支持 HTTP 方法 ${method}`);
    }
    return { kind: 'request', method, url: asString(match[2], label) };
  }
  const obj = asObject(value, label);
  const method = (optionalString(obj.method, `${label}.method`) ?? 'GET').toUpperCase();
  if (!HTTP_METHODS.includes(method)) {
    throw new ConfigError(`${label}.method 不支持 ${method}（可用：${HTTP_METHODS.join('、')}）`);
  }
  const headers = parseStringMap(obj.headers, `${label}.headers`);
  const body = optionalRawString(obj.body, `${label}.body`);
  const hasJson = obj.json !== undefined;
  if (body !== undefined && hasJson) {
    throw new ConfigError(`${label}.body 与 ${label}.json 只能二选一`);
  }
  return {
    kind: 'request',
    name: optionalString(obj.name, `${label}.name`),
    method,
    url: asString(obj.url, `${label}.url`),
    ...(Object.keys(headers).length > 0 ? { headers } : {}),
    ...(body !== undefined ? { body } : {}),
    ...(hasJson ? { json: obj.json } : {}),
    ...(obj.timeout_ms === undefined
      ? {}
      : { timeoutMs: asInt(obj.timeout_ms, `${label}.timeout_ms`, 100, 600000) }),
  };
}

export function parseExecAction(value: unknown, label: string): ActionConfig {
  if (typeof value === 'string') {
    return { kind: 'exec', command: asString(value, label) };
  }
  const obj = asObject(value, label);
  const env = parseStringMap(obj.env, `${label}.env`);
  return {
    kind: 'exec',
    name: optionalString(obj.name, `${label}.name`),
    command: asString(obj.command, `${label}.command`),
    cwd: optionalString(obj.cwd, `${label}.cwd`),
    ...(Object.keys(env).length > 0 ? { env } : {}),
    ...(obj.timeout_ms === undefined
      ? {}
      : { timeoutMs: asInt(obj.timeout_ms, `${label}.timeout_ms`, 100, 600000) }),
  };
}

export function parseLibraryRunAction(value: unknown, label: string): ActionConfig {
  if (typeof value === 'string') {
    return { kind: 'library_run', command: asString(value, label) };
  }
  const obj = asObject(value, label);
  return {
    kind: 'library_run',
    name: optionalString(obj.name, `${label}.name`),
    command: optionalString(obj.command, `${label}.command`),
    cwd: optionalString(obj.cwd, `${label}.cwd`),
    reportPath: optionalString(obj.report_path, `${label}.report_path`),
    ...(obj.timeout_ms === undefined
      ? {}
      : { timeoutMs: asInt(obj.timeout_ms, `${label}.timeout_ms`, 100, 600000) }),
  };
}

export function parsePerfLoadAction(value: unknown, label: string): ActionConfig {
  if (typeof value === 'string') {
    return { kind: 'load', path: asString(value, label) };
  }
  if (typeof value === 'number') {
    return { kind: 'load', durationMs: asInt(value, label, 100, 300000) };
  }
  const obj = asObject(value, label);
  const method = optionalString(obj.method, `${label}.method`);
  if (method !== undefined) {
    const upper = method.toUpperCase();
    if (!HTTP_METHODS.includes(upper) && upper !== 'PUBLISH') {
      throw new ConfigError(`${label}.method 不支持 ${upper}（可用：${HTTP_METHODS.join('、')}、PUBLISH）`);
    }
  }
  const message = obj.message === undefined ? undefined : asString(obj.message, `${label}.message`);
  if (message !== undefined && Buffer.byteLength(message, 'utf8') > 65536) {
    throw new ConfigError(`${label}.message 不能超过 65536 字节`);
  }
  return {
    kind: 'load',
    name: optionalString(obj.name, `${label}.name`),
    path: optionalString(obj.path, `${label}.path`),
    ...(method === undefined ? {} : { method: method.toUpperCase() }),
    ...(message === undefined ? {} : { message }),
    ...(obj.expect_reply === undefined
      ? {}
      : { expectReply: asBool(obj.expect_reply, `${label}.expect_reply`) }),
    ...(obj.duration_ms === undefined
      ? {}
      : { durationMs: asInt(obj.duration_ms, `${label}.duration_ms`, 100, 300000) }),
    ...(obj.concurrency === undefined
      ? {}
      : { concurrency: asInt(obj.concurrency, `${label}.concurrency`, 1, 50) }),
  };
}

export function parseEmbeddedProbe(value: unknown, label: string): EmbeddedFrameProbe {
  const parsed = parseEmbeddedFrameAction(value, label);
  if (parsed.kind !== 'frame') throw new ConfigError(`${label} 不是合法的帧探测配置`);
  return {
    send: parsed.send,
    ...(parsed.name === undefined ? {} : { name: parsed.name }),
    ...(parsed.expectJson === undefined ? {} : { expectJson: parsed.expectJson }),
    ...(parsed.expectText === undefined ? {} : { expectText: parsed.expectText }),
    ...(parsed.expectWithinMs === undefined ? {} : { expectWithinMs: parsed.expectWithinMs }),
    ...(parsed.timeoutMs === undefined ? {} : { timeoutMs: parsed.timeoutMs }),
  };
}

export function parseHilPowerAction(value: unknown, label: string): ActionConfig {
  const obj = asObject(value, label);
  return {
    kind: 'hil_power',
    name: optionalString(obj.name, `${label}.name`),
    offMs: obj.off_ms === undefined ? 300 : asInt(obj.off_ms, `${label}.off_ms`, 50, 60000),
    waitReadyMs: obj.wait_ready_ms === undefined
      ? 5000
      : asInt(obj.wait_ready_ms, `${label}.wait_ready_ms`, 100, 120000),
    ...(obj.frame === undefined ? {} : { frame: parseEmbeddedProbe(obj.frame, `${label}.frame`) }),
  };
}

export function parseHilFirmwareAction(value: unknown, label: string): ActionConfig {
  const obj = asObject(value, label);
  const actionRaw = optionalString(obj.action, `${label}.action`);
  if (actionRaw !== 'flash' && actionRaw !== 'rollback') {
    throw new ConfigError(`${label}.action 只支持 flash 或 rollback`);
  }
  const version = asString(obj.version, `${label}.version`);
  if (version.trim() === '') throw new ConfigError(`${label}.version 不能为空`);
  return {
    kind: 'hil_firmware',
    name: optionalString(obj.name, `${label}.name`),
    action: actionRaw,
    version,
    ...(obj.frame === undefined ? {} : { frame: parseEmbeddedProbe(obj.frame, `${label}.frame`) }),
  };
}

export function parseEmbeddedFrameAction(value: unknown, label: string): ActionConfig {
  if (typeof value === 'string') {
    return { kind: 'frame', send: asString(value, label) };
  }
  const obj = asObject(value, label);
  let send: string;
  if (obj.send_json !== undefined) {
    if (obj.send !== undefined) {
      throw new ConfigError(`${label}.send 与 ${label}.send_json 只能二选一`);
    }
    send = JSON.stringify(obj.send_json);
  } else {
    send = asString(obj.send, `${label}.send`);
  }
  return {
    kind: 'frame',
    name: optionalString(obj.name, `${label}.name`),
    send,
    ...(obj.expect_json === undefined ? {} : { expectJson: obj.expect_json }),
    ...(obj.expect_text === undefined
      ? {}
      : { expectText: asString(obj.expect_text, `${label}.expect_text`) }),
    ...(obj.expect_within_ms === undefined
      ? {}
      : { expectWithinMs: asInt(obj.expect_within_ms, `${label}.expect_within_ms`, 1, 60000) }),
    ...(obj.timeout_ms === undefined
      ? {}
      : { timeoutMs: asInt(obj.timeout_ms, `${label}.timeout_ms`, 100, 60000) }),
  };
}

export function parseAction(raw: unknown, index: number): ActionConfig {
  const label = `scenes.actions[${index}]`;
  const obj = asObject(raw, label);
  if ('goto' in obj) return { kind: 'goto', url: asString(obj.goto, `${label}.goto`) };
  if ('wait_ms' in obj) return { kind: 'wait', ms: asInt(obj.wait_ms, `${label}.wait_ms`, 0, 600000) };
  if ('screenshot' in obj) return { kind: 'screenshot', name: asString(obj.screenshot, `${label}.screenshot`) };
  if ('click' in obj) return { kind: 'click', selector: asString(obj.click, `${label}.click`) };
  if ('press' in obj) return { kind: 'press', key: asString(obj.press, `${label}.press`) };
  if ('assert' in obj) return { kind: 'assert', text: asString(obj.assert, `${label}.assert`) };
  if ('fill' in obj) {
    const fill = asObject(obj.fill, `${label}.fill`);
    return {
      kind: 'fill',
      selector: asString(fill.selector, `${label}.fill.selector`),
      value: typeof fill.value === 'string' ? fill.value : String(fill.value ?? ''),
    };
  }
  if ('scroll' in obj) {
    if (typeof obj.scroll === 'number') {
      return { kind: 'scroll', x: 0, y: asInt(obj.scroll, `${label}.scroll`, 0, 100000) };
    }
    const scroll = asObject(obj.scroll, `${label}.scroll`);
    return {
      kind: 'scroll',
      x: asInt(scroll.x ?? 0, `${label}.scroll.x`, 0, 100000),
      y: asInt(scroll.y ?? 0, `${label}.scroll.y`, 0, 100000),
      selector: optionalString(scroll.selector, `${label}.scroll.selector`),
    };
  }
  if ('request' in obj) return parseRequestAction(obj.request, `${label}.request`);
  if ('exec' in obj) return parseExecAction(obj.exec, `${label}.exec`);
  if ('library_run' in obj) return parseLibraryRunAction(obj.library_run, `${label}.library_run`);
  if ('load' in obj) return parsePerfLoadAction(obj.load, `${label}.load`);
  if ('hil_power' in obj) return parseHilPowerAction(obj.hil_power, `${label}.hil_power`);
  if ('hil_firmware' in obj) return parseHilFirmwareAction(obj.hil_firmware, `${label}.hil_firmware`);
  if ('frame' in obj) return parseEmbeddedFrameAction(obj.frame, `${label}.frame`);
  if ('frames' in obj) {
    if (typeof obj.frames === 'number') {
      return { kind: 'frames', count: asInt(obj.frames, `${label}.frames`, 2, 10) };
    }
    const frames = asObject(obj.frames, `${label}.frames`);
    return {
      kind: 'frames',
      count: frames.count === undefined
        ? undefined
        : asInt(frames.count, `${label}.frames.count`, 2, 10),
      intervalMs: frames.interval_ms === undefined
        ? undefined
        : asInt(frames.interval_ms, `${label}.frames.interval_ms`, 50, 5000),
    };
  }
  if ('timeline' in obj) {
    if (typeof obj.timeline === 'number') {
      return { kind: 'timeline', durationMs: asInt(obj.timeline, `${label}.timeline`, 200, 120000) };
    }
    const timeline = asObject(obj.timeline, `${label}.timeline`);
    let mode: 'raf' | 'step' | 'screencast' | undefined;
    if (timeline.mode !== undefined) {
      const rawMode = asString(timeline.mode, `${label}.timeline.mode`);
      if (rawMode !== 'raf' && rawMode !== 'step' && rawMode !== 'screencast') {
        throw new ConfigError(`${label}.timeline.mode 仅支持 raf、step 或 screencast`);
      }
      mode = rawMode;
    }
    return {
      kind: 'timeline',
      durationMs: timeline.duration_ms === undefined
        ? undefined
        : asInt(timeline.duration_ms, `${label}.timeline.duration_ms`, 200, 120000),
      fps: timeline.fps === undefined
        ? undefined
        : asInt(timeline.fps, `${label}.timeline.fps`, 24, 240),
      mode,
    };
  }
  if ('probe' in obj) {
    if (obj.probe === true || obj.probe === null || obj.probe === undefined) {
      return { kind: 'probe' };
    }
    if (typeof obj.probe === 'string') {
      return { kind: 'probe', name: asString(obj.probe, `${label}.probe`) };
    }
    if (typeof obj.probe === 'boolean') {
      throw new ConfigError(`${label}.probe 不能为 false；不需要探针时删除该动作`);
    }
    const probe = asObject(obj.probe, `${label}.probe`);
    return { kind: 'probe', name: optionalString(probe.name, `${label}.probe.name`) };
  }
  if ('probe_series' in obj) {
    const series = asObject(obj.probe_series, `${label}.probe_series`);
    const durationMs = series.duration_ms === undefined
      ? 2000
      : asInt(series.duration_ms, `${label}.probe_series.duration_ms`, 200, 120000);
    const intervalMs = series.interval_ms === undefined
      ? 100
      : asInt(series.interval_ms, `${label}.probe_series.interval_ms`, 20, 5000);
    if (Math.floor(durationMs / intervalMs) + 1 < 3) {
      throw new ConfigError(`${label}.probe_series 需要至少 3 个采样点：interval_ms 不得超过 duration_ms 的一半`);
    }
    const watchRaw = series.watch;
    if (!Array.isArray(watchRaw) || watchRaw.length === 0 || watchRaw.length > 16) {
      throw new ConfigError(`${label}.probe_series.watch 必须是 1~16 项的数组`);
    }
    const watch = watchRaw.map((item, i) => {
      const entry = asObject(item, `${label}.probe_series.watch[${i}]`);
      const pathValue = asString(entry.path, `${label}.probe_series.watch[${i}].path`);
      if (!/^[A-Za-z_$][A-Za-z0-9_$]*(\.[A-Za-z_$][A-Za-z0-9_$]*)*$/.test(pathValue)) {
        throw new ConfigError(`${label}.probe_series.watch[${i}].path 必须是点分字段路径（如 lighting.intensity）`);
      }
      const maxDelta = asNumber(entry.max_delta, `${label}.probe_series.watch[${i}].max_delta`);
      if (!(maxDelta > 0)) {
        throw new ConfigError(`${label}.probe_series.watch[${i}].max_delta 必须是正数`);
      }
      return { path: pathValue, maxDelta };
    });
    return { kind: 'probe_series', durationMs, intervalMs, watch };
  }
  if ('replay_consistency' in obj) {
    const replay = asObject(obj.replay_consistency, `${label}.replay_consistency`);
    const blockTolerance = replay.block_tolerance === undefined
      ? 2
      : asNumber(replay.block_tolerance, `${label}.replay_consistency.block_tolerance`);
    if (blockTolerance < 0 || blockTolerance > 64) {
      throw new ConfigError(`${label}.replay_consistency.block_tolerance 必须是 0~64 之间的数字`);
    }
    const mismatchRatio = replay.mismatch_ratio === undefined
      ? 0.02
      : asNumber(replay.mismatch_ratio, `${label}.replay_consistency.mismatch_ratio`);
    if (mismatchRatio < 0.001 || mismatchRatio > 1) {
      throw new ConfigError(`${label}.replay_consistency.mismatch_ratio 必须是 0.001~1 之间的数字`);
    }
    return {
      kind: 'replay_consistency',
      runs: replay.runs === undefined
        ? 2
        : asInt(replay.runs, `${label}.replay_consistency.runs`, 2, 4),
      frames: replay.frames === undefined
        ? 120
        : asInt(replay.frames, `${label}.replay_consistency.frames`, 2, 600),
      fps: replay.fps === undefined
        ? 60
        : asInt(replay.fps, `${label}.replay_consistency.fps`, 24, 240),
      seed: replay.seed === undefined
        ? 42
        : asInt(replay.seed, `${label}.replay_consistency.seed`, 0, 2147483647),
      blockTolerance,
      mismatchRatio,
    };
  }
  if ('scripted_check' in obj) {
    const scripted = asObject(obj.scripted_check, `${label}.scripted_check`);
    const frames = scripted.frames === undefined
      ? 180
      : asInt(scripted.frames, `${label}.scripted_check.frames`, 2, 600);
    const fps = scripted.fps === undefined
      ? 60
      : asInt(scripted.fps, `${label}.scripted_check.fps`, 24, 240);
    const listRaw = scripted.expectations;
    if (!Array.isArray(listRaw) || listRaw.length === 0 || listRaw.length > 16) {
      throw new ConfigError(`${label}.scripted_check.expectations 必须是 1~16 项的数组`);
    }
    const expectations = listRaw.map((item, i): ScriptedExpectationConfig => {
      const prefix = `${label}.scripted_check.expectations[${i}]`;
      const entry = asObject(item, prefix);
      const kind = asString(entry.kind, `${prefix}.kind`);
      if (kind === 'block_change') {
        const col = asInt(entry.col, `${prefix}.col`, 0, 63);
        const row = asInt(entry.row, `${prefix}.row`, 0, 63);
        const from = asInt(entry.from, `${prefix}.from`, 2, frames);
        const to = asInt(entry.to, `${prefix}.to`, from, frames);
        const delta = asNumber(entry.delta, `${prefix}.delta`);
        if (delta === 0 || Math.abs(delta) > 255) {
          throw new ConfigError(`${prefix}.delta 必须是非零数字（绝对值不超过 255，负值表示变暗）`);
        }
        return { kind: 'block_change', col, row, from, to, delta };
      }
      if (kind === 'probe') {
        const at = asInt(entry.at, `${prefix}.at`, 1, frames);
        const pathValue = asString(entry.path, `${prefix}.path`);
        if (!/^[A-Za-z_$][A-Za-z0-9_$]*(\.[A-Za-z_$][A-Za-z0-9_$]*)*$/.test(pathValue)) {
          throw new ConfigError(`${prefix}.path 必须是点分字段路径（如 player.hp）`);
        }
        const equals = asNumber(entry.equals, `${prefix}.equals`);
        const tolerance = entry.tolerance === undefined
          ? 0
          : asNumber(entry.tolerance, `${prefix}.tolerance`);
        if (tolerance < 0) {
          throw new ConfigError(`${prefix}.tolerance 必须是非负数字`);
        }
        return { kind: 'probe', at, path: pathValue, equals, tolerance };
      }
      throw new ConfigError(`${prefix}.kind 仅支持 block_change 或 probe`);
    });
    return { kind: 'scripted_check', frames, fps, expectations };
  }
  if ('traverse' in obj) {
    if (typeof obj.traverse === 'number') {
      return {
        kind: 'traverse',
        mode: 'random',
        steps: asInt(obj.traverse, `${label}.traverse`, 1, 500),
        screenshots: false,
      };
    }
    if (typeof obj.traverse === 'string') {
      return {
        kind: 'traverse',
        mode: 'path',
        path: asString(obj.traverse, `${label}.traverse`),
        steps: 500,
        screenshots: false,
      };
    }
    const traverse = asObject(obj.traverse, `${label}.traverse`);
    const modeRaw = optionalString(traverse.mode, `${label}.traverse.mode`);
    if (modeRaw !== undefined && modeRaw !== 'random' && modeRaw !== 'path' && modeRaw !== 'vlm') {
      throw new ConfigError(`${label}.traverse.mode 只支持 random、path 或 vlm`);
    }
    const pathName = optionalString(traverse.path, `${label}.traverse.path`);
    const mode = modeRaw === 'path' || (modeRaw === undefined && pathName !== undefined)
      ? 'path'
      : modeRaw === 'vlm'
        ? 'vlm'
        : 'random';
    if (mode === 'path' && pathName === undefined) {
      throw new ConfigError(`${label}.traverse.mode=path 时必须指定 path`);
    }
    if (mode === 'vlm' && pathName !== undefined) {
      throw new ConfigError(`${label}.traverse.mode=vlm 不接受 path；目标由 game.traversal.vlm 的模型选择`);
    }
    return {
      kind: 'traverse',
      mode,
      path: pathName,
      steps: traverse.steps === undefined
        ? (mode === 'path' ? 500 : mode === 'vlm' ? 40 : 20)
        : asInt(traverse.steps, `${label}.traverse.steps`, 1, 500),
      screenshots: traverse.screenshots === undefined
        ? false
        : asBool(traverse.screenshots, `${label}.traverse.screenshots`),
    };
  }
  return { kind: 'unsupported', raw, reason: '不支持该动作' };
}

export function parseCheck(raw: unknown, index: number): CheckConfig {
  const label = `scenes.checks[${index}]`;
  const obj = asObject(raw, label);
  return {
    type: optionalString(obj.type, `${label}.type`),
    expr: optionalString(obj.expr, `${label}.expr`),
    text: optionalString(obj.text, `${label}.text`),
    description: optionalString(obj.description, `${label}.description`),
  };
}

export function parseTemplate(raw: unknown, index: number): TemplateConfig {
  const label = `scenes.templates[${index}]`;
  const obj = asObject(raw, label);
  const kind = asString(obj.kind, `${label}.kind`);
  const description = optionalString(obj.description, `${label}.description`);
  const base = description ? { description } : {};
  const request = kind === 'grpc_contract'
    ? undefined
    : optionalString(obj.request, `${label}.request`);
  if (kind === 'grpc_contract') {
    const proto = asString(obj.proto, `${label}.proto`);
    const service = asString(obj.service, `${label}.service`);
    const grpcMethod = asString(obj.method, `${label}.method`);
    const urlRaw = asString(obj.url, `${label}.url`);
    let parsed: URL;
    try {
      parsed = new URL(urlRaw);
    } catch {
      throw new ConfigError(`${label}.url 不是合法 URL：${urlRaw}`);
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new ConfigError(`${label}.url 只支持 http 或 https（gRPC h2c/HTTP2）：${urlRaw}`);
    }
    if (obj.request !== undefined
      && (typeof obj.request !== 'object' || obj.request === null || Array.isArray(obj.request))) {
      throw new ConfigError(`${label}.request 必须是 JSON 对象`);
    }
    const headers = parseStringMap(obj.headers, `${label}.headers`);
    for (const name of Object.keys(headers)) {
      const lower = name.toLowerCase();
      if (lower.startsWith(':') || ['content-type', 'te', 'grpc-timeout', 'user-agent'].includes(lower)) {
        throw new ConfigError(`${label}.headers 不能覆盖 gRPC 强制头「${name}」（content-type/te/grpc-timeout/user-agent 与伪头由客户端管理）`);
      }
    }
    const minMessages = obj.min_messages === undefined
      ? undefined
      : asInt(obj.min_messages, `${label}.min_messages`, 1, 1000);
    const timeoutMs = obj.timeout_ms === undefined
      ? undefined
      : asInt(obj.timeout_ms, `${label}.timeout_ms`, 100, 120000);
    return {
      kind,
      ...base,
      proto,
      service,
      method: grpcMethod,
      url: urlRaw,
      ...(obj.request !== undefined ? { request: obj.request } : {}),
      ...(Object.keys(headers).length > 0 ? { headers } : {}),
      ...(minMessages !== undefined ? { min_messages: minMessages } : {}),
      ...(timeoutMs !== undefined ? { timeout_ms: timeoutMs } : {}),
    };
  }
  if (kind === 'contract') {
    return { kind, ...base, spec: asString(obj.spec, `${label}.spec`) };
  }
  if (kind === 'sum_conservation') {
    const arrayPath = asString(obj.array_path, `${label}.array_path`);
    const fieldPath = asString(obj.field_path, `${label}.field_path`);
    const totalPath = optionalString(obj.total_path, `${label}.total_path`);
    const expected = obj.expected === undefined ? undefined : asNumber(obj.expected, `${label}.expected`);
    if ((totalPath === undefined) === (expected === undefined)) {
      throw new ConfigError(`${label} 必须且只能提供 total_path 或 expected 之一`);
    }
    let tolerance: number | undefined;
    if (obj.tolerance !== undefined) {
      tolerance = asNumber(obj.tolerance, `${label}.tolerance`);
      if (tolerance < 0) throw new ConfigError(`${label}.tolerance 不能为负数`);
    }
    return {
      kind,
      ...base,
      ...(request ? { request } : {}),
      array_path: arrayPath,
      field_path: fieldPath,
      ...(totalPath ? { total_path: totalPath } : {}),
      ...(expected !== undefined ? { expected } : {}),
      ...(tolerance !== undefined ? { tolerance } : {}),
    };
  }
  if (kind === 'idempotent') {
    const method = optionalString(obj.method, `${label}.method`);
    const url = optionalString(obj.url, `${label}.url`);
    return {
      kind,
      ...base,
      ...(request ? { request } : {}),
      ...(method ? { method: method.toUpperCase() } : {}),
      ...(url ? { url } : {}),
    };
  }
  if (kind === 'state_machine') {
    const statePath = asString(obj.state_path, `${label}.state_path`);
    if (!Array.isArray(obj.transitions) || obj.transitions.length === 0) {
      throw new ConfigError(`${label}.transitions 必须是非空数组`);
    }
    const transitions = obj.transitions.map((item, pairIndex) => {
      if (!Array.isArray(item) || item.length !== 2) {
        throw new ConfigError(`${label}.transitions[${pairIndex}] 必须是 [from, to] 两个状态的数组`);
      }
      return [
        asString(item[0], `${label}.transitions[${pairIndex}][0]`),
        asString(item[1], `${label}.transitions[${pairIndex}][1]`),
      ] as [string, string];
    });
    let source: 'body' | 'stdout' | undefined;
    if (obj.source !== undefined) {
      const rawSource = asString(obj.source, `${label}.source`);
      if (rawSource !== 'body' && rawSource !== 'stdout') {
        throw new ConfigError(`${label}.source 仅支持 body 或 stdout`);
      }
      source = rawSource;
    }
    const initial = optionalString(obj.initial, `${label}.initial`);
    let terminal: string[] | undefined;
    if (obj.terminal !== undefined) {
      if (!Array.isArray(obj.terminal) || obj.terminal.length === 0) {
        throw new ConfigError(`${label}.terminal 必须是非空数组`);
      }
      terminal = obj.terminal.map((item, terminalIndex) => {
        return asString(item, `${label}.terminal[${terminalIndex}]`);
      });
      const declared = new Set<string>();
      for (const [from, to] of transitions) {
        declared.add(from);
        declared.add(to);
      }
      if (initial) declared.add(initial);
      for (const state of terminal) {
        if (!declared.has(state)) {
          throw new ConfigError(`${label}.terminal 包含未声明的状态：${state}`);
        }
      }
    }
    return {
      kind,
      ...base,
      ...(request ? { request } : {}),
      ...(source ? { source } : {}),
      state_path: statePath,
      transitions,
      ...(initial ? { initial } : {}),
      ...(terminal ? { terminal } : {}),
    };
  }
  if (kind === 'metamorphic') {
    if (!Array.isArray(obj.relations) || obj.relations.length === 0) {
      throw new ConfigError(`${label}.relations 必须是非空数组（1~10 条变形关系）`);
    }
    if (obj.relations.length > 10) {
      throw new ConfigError(`${label}.relations 最多 10 条变形关系`);
    }
    const relations = obj.relations.map((item, relationIndex) => {
      return parseMetamorphicRelation(item, `${label}.relations[${relationIndex}]`);
    });
    return { kind, ...base, relations };
  }
  throw new ConfigError(`${label}.kind 不支持：${kind}（可用 contract / grpc_contract / sum_conservation / idempotent / state_machine / metamorphic）`);
}

export function parseMetamorphicSpec(raw: unknown, label: string): MetamorphicRequestSpec {
  const obj = asObject(raw, label);
  const url = asString(obj.url, `${label}.url`);
  const name = optionalString(obj.name, `${label}.name`);
  let method: string | undefined;
  if (obj.method !== undefined) {
    method = asString(obj.method, `${label}.method`).toUpperCase();
  }
  let headers: Record<string, string> | undefined;
  if (obj.headers !== undefined) {
    const rawHeaders = asObject(obj.headers, `${label}.headers`);
    headers = Object.fromEntries(Object.entries(rawHeaders).map(([key, value]) => [key, asString(value, `${label}.headers.${key}`)]));
  }
  let json: unknown;
  if (obj.json !== undefined) json = obj.json;
  let body: string | undefined;
  if (obj.body !== undefined) {
    if (typeof obj.body !== 'string') throw new ConfigError(`${label}.body 必须是字符串`);
    body = obj.body;
  }
  if (json !== undefined && body !== undefined) {
    throw new ConfigError(`${label} 不能同时提供 json 与 body`);
  }
  return {
    ...(name ? { name } : {}),
    ...(method ? { method } : {}),
    url,
    ...(headers ? { headers } : {}),
    ...(json !== undefined ? { json } : {}),
    ...(body !== undefined ? { body } : {}),
  };
}

export function parseMetamorphicRelation(raw: unknown, label: string): MetamorphicRelationConfig {
  const obj = asObject(raw, label);
  const type = asString(obj.type, `${label}.type`);
  const description = optionalString(obj.description, `${label}.description`);
  const statePath = optionalString(obj.state_path, `${label}.state_path`);
  const reset = obj.reset === undefined ? undefined : parseMetamorphicSpec(obj.reset, `${label}.reset`);
  if (isOracleRelationType(type)) return { type, ...(description ? { description } : {}), ...(reset ? { reset } : {}), oracle: parseOracleRelationSpec(type, obj.oracle, label) };
  if (type !== 'order_independence' && type !== 'round_trip' && type !== 'scale_invariance') throw new ConfigError(`${label}.type 不支持：${type}（可用 order_independence / round_trip / scale_invariance / permission_escalation / error_contract / pagination_order / concurrency_race / retry_timeout）`);
  if (type === 'order_independence') {
    if (!Array.isArray(obj.requests) || obj.requests.length < 2 || obj.requests.length > 20) {
      throw new ConfigError(`${label}.requests 必须是 2~20 个请求的数组（顺序无关需要至少两个请求）`);
    }
    if (!obj.state) throw new ConfigError(`${label} 缺少 state 请求（终态读取）`);
    const requests = obj.requests.map((item, i) => parseMetamorphicSpec(item, `${label}.requests[${i}]`));
    return {
      type,
      ...(description ? { description } : {}),
      ...(reset ? { reset } : {}),
      requests,
      state: parseMetamorphicSpec(obj.state, `${label}.state`),
      ...(statePath ? { state_path: statePath } : {}),
    };
  }
  if (type === 'round_trip') {
    if (!obj.produce) throw new ConfigError(`${label} 缺少 produce 请求（往返读取）`);
    if (!obj.consume) throw new ConfigError(`${label} 缺少 consume 请求（以 produce 响应为载荷写入）`);
    const consume = parseMetamorphicSpec(obj.consume, `${label}.consume`);
    if (!consume.method) {
      throw new ConfigError(`${label}.consume 必须显式声明 method（写入方法，如 PUT / POST）`);
    }
    if (consume.json !== undefined || consume.body !== undefined) {
      throw new ConfigError(`${label}.consume 不能自带 json 或 body——载荷固定取自 produce 响应`);
    }
    return {
      type,
      ...(description ? { description } : {}),
      ...(reset ? { reset } : {}),
      produce: parseMetamorphicSpec(obj.produce, `${label}.produce`),
      consume,
      ...(statePath ? { state_path: statePath } : {}),
    };
  }
  if (!Array.isArray(obj.requests) || obj.requests.length < 1 || obj.requests.length > 20) {
    throw new ConfigError(`${label}.requests 必须是 1~20 个请求的数组`);
  }
  if (!Array.isArray(obj.scales) || obj.scales.length !== 2) {
    throw new ConfigError(`${label}.scales 必须是恰好两个规模值的数组`);
  }
  const scales = obj.scales.map((item, i) => {
    if (!Number.isInteger(item) || (item as number) < 1 || (item as number) > 1000) {
      throw new ConfigError(`${label}.scales[${i}] 必须是 1~1000 的整数`);
    }
    return item as number;
  });
  if (scales[0] === scales[1]) {
    throw new ConfigError(`${label}.scales 两个规模值必须不同`);
  }
  if (!obj.state) throw new ConfigError(`${label} 缺少 state 请求（终态读取）`);
  return {
    type,
    ...(description ? { description } : {}),
    ...(reset ? { reset } : {}),
    requests: obj.requests.map((item, i) => parseMetamorphicSpec(item, `${label}.requests[${i}]`)),
    scales,
    state: parseMetamorphicSpec(obj.state, `${label}.state`),
    ...(statePath ? { state_path: statePath } : {}),
  };
}
