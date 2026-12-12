// Web/页面配置段：视口、差异忽略区、基线、采集、录屏、时域时间线与引擎探针。
import type {
  BaselineConfig,
  CaptureConfig,
  DiffConfig,
  EngineConfig,
  IgnoreRegion,
  RecordConfig,
  TemporalConfig,
  TimelineConfig,
  Viewport,
} from '../types.js';
import { ConfigError, isObject, asObject, optionalString, asNumber, asInt, asFloatRange, asBool, asStringArray } from './primitives.js';
import { normalizeEngineKind, supportedEngineKinds } from '../probe/engines.js';

export function parseViewport(value: unknown): Viewport {
  if (value === undefined || value === null) return { width: 1280, height: 720 };
  const obj = asObject(value, 'viewport');
  return {
    width: asInt(obj.width ?? 1280, 'viewport.width', 320, 10000),
    height: asInt(obj.height ?? 720, 'viewport.height', 240, 10000),
  };
}

export function parseIgnoreRegions(value: unknown): IgnoreRegion[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new ConfigError('diff.ignore_regions 必须是数组');
  return value.map((item, i) => {
    const obj = asObject(item, `diff.ignore_regions[${i}]`);
    return {
      name: optionalString(obj.name, `diff.ignore_regions[${i}].name`),
      x: asInt(obj.x ?? 0, `diff.ignore_regions[${i}].x`, 0, 10000),
      y: asInt(obj.y ?? 0, `diff.ignore_regions[${i}].y`, 0, 10000),
      width: asInt(obj.width, `diff.ignore_regions[${i}].width`, 1, 10000),
      height: asInt(obj.height, `diff.ignore_regions[${i}].height`, 1, 10000),
    };
  });
}

export function parseBaseline(value: unknown): BaselineConfig {
  const obj = isObject(value) ? value : {};
  return {
    dir: optionalString(obj.dir, 'baseline.dir') ?? '.eyeguard/baselines',
    requireApproval: obj.require_approval === undefined ? true : asBool(obj.require_approval, 'baseline.require_approval'),
    driftAlertRuns: obj.drift_alert_runs === undefined ? 3 : asInt(obj.drift_alert_runs, 'baseline.drift_alert_runs', 1, 1000),
  };
}

export function parseDiff(value: unknown): DiffConfig {
  const obj = isObject(value) ? value : {};
  const pixelThreshold = obj.pixel_threshold === undefined ? 0.001 : asNumber(obj.pixel_threshold, 'diff.pixel_threshold');
  const pixelmatchThreshold = obj.pixelmatch_threshold === undefined ? 0.1 : asNumber(obj.pixelmatch_threshold, 'diff.pixelmatch_threshold');
  if (pixelThreshold < 0 || pixelThreshold > 1) throw new ConfigError('diff.pixel_threshold 必须是 0~1 的比例');
  if (pixelmatchThreshold < 0 || pixelmatchThreshold > 1) throw new ConfigError('diff.pixelmatch_threshold 必须是 0~1');
  return {
    pixelThreshold,
    pixelmatchThreshold,
    ignoreRegions: parseIgnoreRegions(obj.ignore_regions),
  };
}

export function parseCapture(value: unknown): CaptureConfig {
  const obj = isObject(value) ? value : {};
  const patterns = obj.ignore_network_patterns === undefined ? [] : asStringArray(obj.ignore_network_patterns, 'capture.ignore_network_patterns');
  for (const pattern of patterns) {
    try {
      new RegExp(pattern);
    } catch {
      throw new ConfigError(`无效的网络忽略正则：${pattern}`);
    }
  }
  return {
    consoleErrors: obj.console_errors === undefined ? true : asBool(obj.console_errors, 'capture.console_errors'),
    networkFailures: obj.network_failures === undefined ? true : asBool(obj.network_failures, 'capture.network_failures'),
    ignoreNetworkPatterns: patterns,
    fullPage: obj.full_page === undefined ? false : asBool(obj.full_page, 'capture.full_page'),
    stabilize: obj.stabilize === undefined ? true : asBool(obj.stabilize, 'capture.stabilize'),
    timeoutMs: obj.timeout_ms === undefined ? 15000 : asInt(obj.timeout_ms, 'capture.timeout_ms', 1000, 300000),
  };
}

export function parseRecord(value: unknown): RecordConfig {
  const obj = isObject(value) ? value : {};
  const desktop = isObject(obj.desktop) ? obj.desktop : {};
  return {
    video: obj.video === undefined ? false : asBool(obj.video, 'record.video'),
    keyframes: obj.keyframes === undefined ? 3 : asInt(obj.keyframes, 'record.keyframes', 0, 12),
    ffmpegPath: optionalString(obj.ffmpeg_path, 'record.ffmpeg_path'),
    desktop: {
      intervalMs: desktop.interval_ms === undefined
        ? 66
        : asInt(desktop.interval_ms, 'record.desktop.interval_ms', 16, 2000),
      maxFrames: desktop.max_frames === undefined
        ? 1800
        : asInt(desktop.max_frames, 'record.desktop.max_frames', 2, 36000),
      maxDurationMs: desktop.max_duration_ms === undefined
        ? 120000
        : asInt(desktop.max_duration_ms, 'record.desktop.max_duration_ms', 1000, 1800000),
    },
  };
}

export function parseTemporal(value: unknown): TemporalConfig {
  const obj = isObject(value) ? value : {};
  const changeThreshold = obj.change_threshold === undefined
    ? 0.45
    : asNumber(obj.change_threshold, 'temporal.change_threshold');
  if (changeThreshold < 0.01 || changeThreshold > 1) {
    throw new ConfigError('temporal.change_threshold 必须是 0.01~1 的比例');
  }
  return {
    frameCount: obj.frame_count === undefined ? 8 : asInt(obj.frame_count, 'temporal.frame_count', 2, 10),
    intervalMs: obj.interval_ms === undefined ? 150 : asInt(obj.interval_ms, 'temporal.interval_ms', 50, 5000),
    changeThreshold,
    vlmAdvisory: obj.vlm_advisory === undefined
      ? false
      : asBool(obj.vlm_advisory, 'temporal.vlm_advisory'),
    timeline: parseTemporalTimeline(obj.timeline),
  };
}

export function parseTemporalTimeline(value: unknown): TimelineConfig {
  const obj = isObject(value) ? value : {};
  const mode = optionalString(obj.mode, 'temporal.timeline.mode') ?? 'raf';
  if (mode !== 'raf' && mode !== 'step' && mode !== 'screencast') {
    throw new ConfigError('temporal.timeline.mode 只支持 raf、step 或 screencast');
  }
  const fmin = obj.flicker_min_hz === undefined
    ? 3
    : asNumber(obj.flicker_min_hz, 'temporal.timeline.flicker_min_hz');
  const fmax = obj.flicker_max_hz === undefined
    ? 50
    : asNumber(obj.flicker_max_hz, 'temporal.timeline.flicker_max_hz');
  if (fmin <= 0 || fmax <= fmin) {
    throw new ConfigError('temporal.timeline 频率范围无效：需满足 0 < flicker_min_hz < flicker_max_hz');
  }
  const regionRaw = isObject(obj.region) ? obj.region : {};
  const regionValue = (key: string, fallback: number): number => {
    const raw = regionRaw[key];
    return raw === undefined ? fallback : asNumber(raw, `temporal.timeline.region.${key}`);
  };
  const region = {
    x: regionValue('x', 0),
    y: regionValue('y', 0),
    w: regionValue('w', 1),
    h: regionValue('h', 1),
  };
  if (region.x < 0 || region.y < 0 || region.w <= 0 || region.h <= 0
    || region.x + region.w > 1.0001 || region.y + region.h > 1.0001) {
    throw new ConfigError('temporal.timeline.region 必须是 0~1 的归一化区域且不越界');
  }
  return {
    mode,
    fps: obj.fps === undefined ? 60 : asInt(obj.fps, 'temporal.timeline.fps', 24, 240),
    durationMs: obj.duration_ms === undefined
      ? 3000
      : asInt(obj.duration_ms, 'temporal.timeline.duration_ms', 200, 120000),
    blockCols: obj.block_cols === undefined ? 10 : asInt(obj.block_cols, 'temporal.timeline.block_cols', 2, 64),
    blockRows: obj.block_rows === undefined ? 6 : asInt(obj.block_rows, 'temporal.timeline.block_rows', 2, 64),
    region,
    selector: optionalString(obj.selector, 'temporal.timeline.selector') ?? 'canvas',
    channels: (() => {
      const channels = optionalString(obj.channels, 'temporal.timeline.channels') ?? 'luma';
      if (channels !== 'luma' && channels !== 'luma_chroma') {
        throw new ConfigError('temporal.timeline.channels 只支持 luma 或 luma_chroma');
      }
      return channels;
    })(),
    maxWidth: obj.max_width === undefined
      ? 960
      : asInt(obj.max_width, 'temporal.timeline.max_width', 320, 1920),
    flickerMinHz: fmin,
    flickerMaxHz: fmax,
    flickerMinAmplitude: (() => {
      if (obj.flicker_min_amplitude === undefined) return 4;
      const value = asNumber(obj.flicker_min_amplitude, 'temporal.timeline.flicker_min_amplitude');
      if (!Number.isFinite(value) || value < 0 || value > 255) {
        throw new ConfigError('temporal.timeline.flicker_min_amplitude 必须是 0~255 之间的数');
      }
      return value;
    })(),
    flickerMinCycles: obj.flicker_min_cycles === undefined
      ? 2
      : asInt(obj.flicker_min_cycles, 'temporal.timeline.flicker_min_cycles', 1, 100),
    jitterStd: (() => {
      if (obj.jitter_std === undefined) return 4;
      const value = asNumber(obj.jitter_std, 'temporal.timeline.jitter_std');
      if (!Number.isFinite(value) || value < 0 || value > 255) {
        throw new ConfigError('temporal.timeline.jitter_std 必须是 0~255 之间的数');
      }
      return value;
    })(),
    motionFilter: obj.motion_filter === undefined
      ? true
      : asBool(obj.motion_filter, 'temporal.timeline.motion_filter'),
    adaptiveThreshold: obj.adaptive_threshold === undefined
      ? false
      : asBool(obj.adaptive_threshold, 'temporal.timeline.adaptive_threshold'),
    subBlock: obj.sub_block === undefined
      ? false
      : asBool(obj.sub_block, 'temporal.timeline.sub_block'),
    subBlockMinAmplitude: (() => {
      if (obj.sub_block_min_amplitude === undefined) return 8;
      const value = asNumber(obj.sub_block_min_amplitude, 'temporal.timeline.sub_block_min_amplitude');
      if (value <= 0 || value > 255) {
        throw new ConfigError('temporal.timeline.sub_block_min_amplitude 必须是 0~255 之间的正数');
      }
      return value;
    })(),
    driftMinDelta: (() => {
      if (obj.drift_min_delta === undefined) return 10;
      const value = asNumber(obj.drift_min_delta, 'temporal.timeline.drift_min_delta');
      if (value <= 0 || value > 255) {
        throw new ConfigError('temporal.timeline.drift_min_delta 必须是 0~255 之间的正数');
      }
      return value;
    })(),
    driftMinRsquared: obj.drift_min_r2 === undefined
      ? 0.6
      : asFloatRange(obj.drift_min_r2, 'temporal.timeline.drift_min_r2', 0, 1),
    driftScope: (() => {
      const scope = optionalString(obj.drift_scope, 'temporal.timeline.drift_scope') ?? 'local';
      if (scope !== 'local' && scope !== 'all') {
        throw new ConfigError('temporal.timeline.drift_scope 只支持 local 或 all');
      }
      return scope;
    })(),
  };
}

export function parseEngine(value: unknown): EngineConfig {
  const obj = isObject(value) ? value : {};
  const rawKind = optionalString(obj.kind, 'engine.kind') ?? 'custom';
  const normalizedKind = normalizeEngineKind(rawKind);
  if (!normalizedKind) {
    throw new ConfigError(
      `engine.kind 不支持：${rawKind}（支持 ${supportedEngineKinds().join(' / ')} 及其常见别名）`,
    );
  }
  const probeEndpoint = optionalString(obj.probe_endpoint, 'engine.probe_endpoint');
  if (probeEndpoint) {
    try {
      const parsed = new URL(probeEndpoint);
      if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('protocol');
    } catch {
      throw new ConfigError('engine.probe_endpoint 必须是合法的 http(s) URL');
    }
  }
  if (normalizedKind === 'unreal' && !probeEndpoint) {
    throw new ConfigError('engine.kind=unreal 需要配置 engine.probe_endpoint（Unreal 探针只提供 HTTP 端点）');
  }
  const probeExpr = optionalString(obj.probe_expr, 'engine.probe_expr');
  const hasBlock = isObject(value);
  return {
    kind: normalizedKind,
    probeEndpoint,
    probeExpr: probeEndpoint
      ? probeExpr
      : (probeExpr ?? (hasBlock ? 'window.__EYEGUARD_PROBE__' : undefined)),
    probeTimeoutMs: obj.probe_timeout_ms === undefined
      ? 2000
      : asInt(obj.probe_timeout_ms, 'engine.probe_timeout_ms', 100, 30000),
  };
}
