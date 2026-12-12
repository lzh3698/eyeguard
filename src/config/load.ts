import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import type {
  ActionConfig,
  ApiConfig,
  BaselineConfig,
  CaptureConfig,
  CausalConfig,
  ChaosConfig,
  ChaosStrategy,
  CheckConfig,
  CliConfig,
  Config,
  ConsensusConfig,
  ConsensusDetectorConfig,
  ConsensusGroupConfig,
  CoverageConfig,
  CriticConfig,
  CriticDesignRulesConfig,
  DesktopConfig,
  DiffConfig,
  EmbeddedConfig,
  EmbeddedFrameProbe,
  EmbeddedHilConfig,
  EmbeddedMode,
  EmbeddedSerialConfig,
  EngineConfig,
  ExplorerConfig,
  ExternalSecurityScannerConfig,
  GameConfig,
  GateConfig,
  GateProfile,
  IgnoreRegion,
  JointChannelConfig,
  JointConfig,
  JointExtractConfig,
  JointScenarioConfig,
  LibraryConfig,
  MetamorphicRelationConfig,
  MetamorphicRequestSpec,
  PerfBaselineConfig,
  PerfConfig,
  PerfGrpcConfig,
  PerfMqttConfig,
  ProjectType,
  RecordConfig,
  ReviewExceptionConfig,
  RiskBudgetConfig,
  SceneConfig,
  ScriptedExpectationConfig,
  SecurityConfig,
  SecurityDastConfig,
  SecurityFuzzConfig,
  SecurityIdentityConfig,
  SecurityLicensePolicy,
  SecurityObjectConfig,
  SecuritySandboxConfig,
  SecurityScannerId,
  SecuritySeverity,
  SpecConfig,
  StrategyMigrationConfig,  TemplateConfig,
  TemporalConfig,
  TimelineConfig,
  Viewport,
  VisionConfig,
  VisionProviderConfig,
  VisionProviderPricing,
} from '../types.js';
import { isLocalUrl } from '../explore/safety.js';
import { normalizeEngineKind, supportedEngineKinds } from '../probe/engines.js';
import { assertContainerImageReference, safeSegment } from '../util.js';

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigError';
  }
}

/**
 * 场景名到产物目录的归一化键。除了 safeSegment 的字符替换，还要按文件系统语义折叠：
 * Windows/macOS 默认大小写不敏感，Windows 还会忽略目录名末尾的点和空格。
 * 否则「Home」「home」在 Windows 上会写同一个 scenes/home 目录，截图/基线互相覆盖。
 */
function sceneDirectoryKey(name: string): string {
  const segment = safeSegment(name);
  if (process.platform === 'win32') return segment.toLowerCase().replace(/[. ]+$/, '');
  if (process.platform === 'darwin') return segment.toLowerCase();
  return segment;
}

type Dict = Record<string, unknown>;

const STANDARD_REQUIRED_SCANNERS: SecurityScannerId[] = ['secrets', 'sast', 'dependencies', 'sbom', 'licenses'];
export const RELEASE_REQUIRED_SCANNERS: SecurityScannerId[] = [...STANDARD_REQUIRED_SCANNERS, 'container', 'iac', 'external'];
const DEFAULT_SANDBOX_IMAGE = 'node:24-alpine@sha256:116b800c3754b440ee0aa3ed2f20f5bf3d99a554bfd9adeea09ea8017f6e85f5';
const GITLEAKS_TRUSTED_CONFIG = String.raw`[extend]
useDefault = true

[[rules]]
id = "eyeguard-aws-access-key-id"
description = "AWS access key ID"
regex = '''\b(AKIA|ASIA)[A-Z0-9]{16}\b'''
severity = "HIGH"
`;
export const RELEASE_EXTERNAL_SCANNER_PRESETS = [
  {
    name: 'osv', enabled: true, required: true, image: 'ghcr.io/google/osv-scanner:v2.3.2@sha256:3f9707926c6741647b30220a6235803d3537adcc473dac789b0f93cc031e2f21',
    command: ['scan', 'source', '--format', 'json', '--recursive', '/workspace'],
    format: 'osv', network: 'bridge', timeout_ms: 300000,
  },
  {
    name: 'trivy', enabled: true, required: true, image: 'aquasec/trivy:0.74.0@sha256:62b1e65e8869bc4b4c6aa4fa2b21595256c7c2f6018a9d9ad61caf87187c1969',
    command: ['fs', '--timeout', '9m', '--format', 'json', '--quiet', '--no-progress', '--skip-version-check', '--scanners', 'vuln,misconfig,secret', '--cache-dir', '/output/trivy-cache', '/workspace'],
    format: 'trivy', network: 'bridge', timeout_ms: 600000,
    env: {
      TRIVY_DB_REPOSITORY: 'ghcr.io/aquasecurity/trivy-db',
      TRIVY_JAVA_DB_REPOSITORY: 'ghcr.io/aquasecurity/trivy-java-db',
    },
  },
  {
    name: 'semgrep', enabled: true, required: true, image: 'semgrep/semgrep:1.172.0-nonroot@sha256:d1012a3bf2acf47721216fbf7ff12d4c2971cc7f9c7b77cf6c6e9dcf006bd487',
    command: ['semgrep', 'scan', '--config', 'p/security-audit', '--config', 'r/javascript.browser.security.eval-detected', '--json', '--metrics=off', '/workspace'],
    format: 'semgrep', network: 'bridge', timeout_ms: 300000,
  },
  {
    name: 'gitleaks', enabled: true, required: true, image: 'zricethezav/gitleaks:v8.30.1@sha256:c00b6bd0aeb3071cbcb79009cb16a60dd9e0a7c60e2be9ab65d25e6bc8abbb7f',
    command: ['dir', '--report-format', 'json', '--report-path', '/output/gitleaks-report.json', '--redact', '--no-banner', '/workspace'],
    format: 'gitleaks', network: 'none', timeout_ms: 300000, report_path: '/output/gitleaks-report.json',
    env: { GITLEAKS_CONFIG_TOML: GITLEAKS_TRUSTED_CONFIG },
  },
] as const satisfies ReadonlyArray<Record<string, unknown>>;

function assertDigestPinnedImage(image: string, label: string): void {
  if (!/@sha256:[a-f0-9]{64}$/i.test(image)) {
    throw new ConfigError(`${label} 必须固定到 sha256 digest，禁止使用可变版本标签`);
  }
}

function isObject(value: unknown): value is Dict {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asObject(value: unknown, label: string): Dict {
  if (!isObject(value)) throw new ConfigError(`${label} 必须是对象`);
  return value;
}

function asString(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new ConfigError(`${label} 必须是非空字符串`);
  }
  return value.trim();
}

function optionalString(value: unknown, label: string): string | undefined {
  if (value === undefined || value === null) return undefined;
  return asString(value, label);
}

function asNumber(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new ConfigError(`${label} 必须是数字`);
  }
  return value;
}

function asInt(value: unknown, label: string, min: number, max: number): number {
  const n = asNumber(value, label);
  if (!Number.isInteger(n) || n < min || n > max) {
    throw new ConfigError(`${label} 必须是 ${min}~${max} 之间的整数`);
  }
  return n;
}

function asFloatRange(value: unknown, label: string, min: number, max: number): number {
  const n = asNumber(value, label);
  if (n < min || n > max) {
    throw new ConfigError(`${label} 必须在 ${min}~${max} 之间`);
  }
  return n;
}

function asBool(value: unknown, label: string): boolean {
  if (typeof value !== 'boolean') throw new ConfigError(`${label} 必须是 true 或 false`);
  return value;
}

function asStringArray(value: unknown, label: string): string[] {
  if (!Array.isArray(value)) throw new ConfigError(`${label} 必须是字符串数组`);
  return value.map((item, i) => asString(item, `${label}[${i}]`));
}

function parseStringMap(value: unknown, label: string): Record<string, string> {
  if (value === undefined || value === null) return {};
  const obj = asObject(value, label);
  const result: Record<string, string> = {};
  for (const [key, item] of Object.entries(obj)) {
    if (typeof item !== 'string') throw new ConfigError(`${label}.${key} 必须是字符串`);
    result[key] = item;
  }
  return result;
}

function optionalRawString(value: unknown, label: string): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') throw new ConfigError(`${label} 必须是字符串`);
  return value;
}

function assertHttpUrl(value: string | undefined, label: string): void {
  if (value === undefined) return;
  try {
    const parsed = new URL(value);
    if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('protocol');
  } catch {
    throw new ConfigError(`${label} 必须是合法的 http(s) URL`);
  }
}

function parseViewport(value: unknown): Viewport {
  if (value === undefined || value === null) return { width: 1280, height: 720 };
  const obj = asObject(value, 'viewport');
  return {
    width: asInt(obj.width ?? 1280, 'viewport.width', 320, 10000),
    height: asInt(obj.height ?? 720, 'viewport.height', 240, 10000),
  };
}

function parseIgnoreRegions(value: unknown): IgnoreRegion[] {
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

function parseBaseline(value: unknown): BaselineConfig {
  const obj = isObject(value) ? value : {};
  return {
    dir: optionalString(obj.dir, 'baseline.dir') ?? '.eyeguard/baselines',
    requireApproval: obj.require_approval === undefined ? true : asBool(obj.require_approval, 'baseline.require_approval'),
    driftAlertRuns: obj.drift_alert_runs === undefined ? 3 : asInt(obj.drift_alert_runs, 'baseline.drift_alert_runs', 1, 1000),
  };
}

function parseDiff(value: unknown): DiffConfig {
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

function parseCapture(value: unknown): CaptureConfig {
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

function parseRecord(value: unknown): RecordConfig {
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

function parseTemporal(value: unknown): TemporalConfig {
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

function parseTemporalTimeline(value: unknown): TimelineConfig {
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

function parseEngine(value: unknown): EngineConfig {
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

function parseApi(value: unknown): ApiConfig {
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

function parseCli(value: unknown): CliConfig {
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

function parseLibrary(value: unknown): LibraryConfig {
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

function parsePerfBaseline(value: unknown): PerfBaselineConfig {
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

function parsePerf(value: unknown, required: boolean): PerfConfig {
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

function parseEmbeddedHil(value: unknown, mode: EmbeddedMode): EmbeddedHilConfig | undefined {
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

function parseEmbeddedSerial(value: unknown, mode: EmbeddedMode): EmbeddedSerialConfig {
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

function parseEmbedded(value: unknown, required: boolean): EmbeddedConfig {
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

function parseDesktop(value: unknown, required: boolean): DesktopConfig {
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

function parseGame(value: unknown, type: ProjectType): GameConfig {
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

function optionalCount(value: unknown, label: string): number | undefined {
  if (value === undefined || value === null) return undefined;
  return asInt(value, label, 0, 1000000);
}

function parseRiskBudget(value: unknown): RiskBudgetConfig {
  if (value === undefined || value === null) return {};
  const obj = asObject(value, 'gate.risk_budget');
  return {
    maxDeterministicFailures: optionalCount(obj.max_deterministic_failures, 'gate.risk_budget.max_deterministic_failures'),
    maxUnknown: optionalCount(obj.max_unknown, 'gate.risk_budget.max_unknown'),
    maxVisualConflicts: optionalCount(obj.max_visual_conflicts, 'gate.risk_budget.max_visual_conflicts'),
    maxAutonomousHighIssues: optionalCount(obj.max_autonomous_high_issues, 'gate.risk_budget.max_autonomous_high_issues'),
    maxChaosHighIssues: optionalCount(obj.max_chaos_high_issues, 'gate.risk_budget.max_chaos_high_issues'),
    maxCostUsd: obj.max_cost_usd === undefined
      ? undefined
      : asFloatRange(obj.max_cost_usd, 'gate.risk_budget.max_cost_usd', 0, 1000000),
  };
}

function parseCoverage(value: unknown): CoverageConfig {
  if (value === undefined || value === null) {
    return { requiredScenes: [], requiredCheckTypes: [], requiredStates: [] };
  }
  const obj = asObject(value, 'gate.coverage');
  return {
    requiredScenes: obj.required_scenes === undefined
      ? []
      : asStringArray(obj.required_scenes, 'gate.coverage.required_scenes'),
    requiredCheckTypes: obj.required_check_types === undefined
      ? []
      : asStringArray(obj.required_check_types, 'gate.coverage.required_check_types'),
    requiredStates: obj.required_states === undefined
      ? []
      : asStringArray(obj.required_states, 'gate.coverage.required_states'),
  };
}

function parseGate(value: unknown, profile: GateProfile, sceneNames: string[]): GateConfig {
  const obj = isObject(value) ? value : {};
  const coverage = parseCoverage(obj.coverage);
  const allowUnknown = obj.allow_unknown === undefined ? false : asBool(obj.allow_unknown, 'gate.allow_unknown');
  const requireAllChecksCompiled = obj.require_all_checks_compiled === undefined
    ? true
    : asBool(obj.require_all_checks_compiled, 'gate.require_all_checks_compiled');
  const riskBudget = parseRiskBudget(obj.risk_budget);
  return {
    allowUnknown: profile === 'release' ? false : allowUnknown,
    requireAllChecksCompiled: profile === 'release' ? true : requireAllChecksCompiled,
    riskBudget: profile === 'release'
      ? {
        maxDeterministicFailures: 0,
        maxUnknown: 0,
        maxVisualConflicts: 0,
        maxAutonomousHighIssues: 0,
        maxChaosHighIssues: 0,
        maxCostUsd: 0,
      }
      : riskBudget,
    coverage: profile === 'release'
      ? {
        requiredScenes: [...new Set([...sceneNames, ...coverage.requiredScenes])],
        requiredCheckTypes: [...new Set([...coverage.requiredCheckTypes, 'deterministic'])],
        requiredStates: coverage.requiredStates,
      }
      : coverage,
  };
}

function parseSecuritySeverities(value: unknown, label: string): SecuritySeverity[] {
  const allowed = new Set<SecuritySeverity>(['critical', 'high', 'medium', 'low', 'info']);
  const items = asStringArray(value, label);
  const result = items.map((item) => {
    const severity = item as SecuritySeverity;
    if (!allowed.has(severity)) throw new ConfigError(`${label} 包含未知严重度：${item}`);
    return severity;
  });
  if (new Set(result).size !== result.length) throw new ConfigError(`${label} 存在重复严重度`);
  return result;
}

function parseContainerImage(value: unknown, label: string): string {
  const image = optionalString(value, label) ?? DEFAULT_SANDBOX_IMAGE;
  try {
    assertContainerImageReference(image, label);
  } catch (error) {
    throw new ConfigError((error as Error).message);
  }
  return image;
}

function parseSecuritySandbox(value: unknown, profile: GateProfile = 'standard'): SecuritySandboxConfig {
  const obj = isObject(value) ? value : {};
  const mode = optionalString(obj.mode, 'security.sandbox.mode') ?? 'docker';
  if (mode !== 'docker' && mode !== 'podman' && mode !== 'host') {
    throw new ConfigError('security.sandbox.mode 只支持 docker / podman / host');
  }
  const network = optionalString(obj.network, 'security.sandbox.network') ?? 'none';
  if (network !== 'none' && network !== 'bridge' && network !== 'host') {
    throw new ConfigError('security.sandbox.network 只支持 none / bridge / host');
  }
  return {
    mode,
    image: parseContainerImage(obj.image, 'security.sandbox.image'),
    allowHostExecution: obj.allow_host_execution === undefined
      ? false
      : asBool(obj.allow_host_execution, 'security.sandbox.allow_host_execution'),
    network,
    memoryMb: obj.memory_mb === undefined ? (profile === 'release' ? 2048 : 1024) : asInt(obj.memory_mb, 'security.sandbox.memory_mb', 128, 65536),
    cpus: obj.cpus === undefined ? (profile === 'release' ? 2 : 1) : asNumber(obj.cpus, 'security.sandbox.cpus'),
    pidsLimit: obj.pids_limit === undefined ? (profile === 'release' ? 256 : 128) : asInt(obj.pids_limit, 'security.sandbox.pids_limit', 16, 4096),
    user: optionalString(obj.user, 'security.sandbox.user') ?? '65534:65534',
  };
}

function parseSecurityAuthorization(value: unknown): SecurityConfig['authorization'] {
  const obj = isObject(value) ? value : {};
  const rate = obj.rate_per_second === undefined ? 5 : asNumber(obj.rate_per_second, 'security.authorization.rate_per_second');
  if (rate <= 0 || rate > 1000) throw new ConfigError('security.authorization.rate_per_second 必须大于 0 且不超过 1000');
  return {
    enabled: obj.enabled === undefined ? false : asBool(obj.enabled, 'security.authorization.enabled'),
    reference: optionalString(obj.reference, 'security.authorization.reference'),
    allowedHosts: obj.allowed_hosts === undefined ? [] : asStringArray(obj.allowed_hosts, 'security.authorization.allowed_hosts'),
    allowProduction: obj.allow_production === undefined
      ? false
      : asBool(obj.allow_production, 'security.authorization.allow_production'),
    maxRequests: obj.max_requests === undefined ? 200 : asInt(obj.max_requests, 'security.authorization.max_requests', 1, 10000),
    ratePerSecond: rate,
  };
}

function parseSecurityIdentities(value: unknown): SecurityIdentityConfig[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new ConfigError('security.dast.identities 必须是数组');
  const names = new Set<string>();
  return value.map((item, index) => {
    const obj = asObject(item, `security.dast.identities[${index}]`);
    const name = asString(obj.name, `security.dast.identities[${index}].name`);
    if (names.has(name)) throw new ConfigError(`security.dast.identities 名称重复：${name}`);
    names.add(name);
    return {
      name,
      headers: parseStringMap(obj.headers, `security.dast.identities[${index}].headers`),
      cookies: parseStringMap(obj.cookies, `security.dast.identities[${index}].cookies`),
    };
  });
}

function parseSecurityObjects(value: unknown): SecurityObjectConfig[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new ConfigError('security.dast.objects 必须是数组');
  return value.map((item, index) => {
    const obj = asObject(item, `security.dast.objects[${index}]`);
    return {
      name: asString(obj.name, `security.dast.objects[${index}].name`),
      path: asString(obj.path, `security.dast.objects[${index}].path`),
      ownerIdentity: asString(obj.owner_identity, `security.dast.objects[${index}].owner_identity`),
      otherIdentity: asString(obj.other_identity, `security.dast.objects[${index}].other_identity`),
      ownerId: asString(obj.owner_id, `security.dast.objects[${index}].owner_id`),
      otherId: asString(obj.other_id, `security.dast.objects[${index}].other_id`),
    };
  });
}

function parseSecurityFuzz(value: unknown): SecurityFuzzConfig {
  const obj = isObject(value) ? value : {};
  const method = (optionalString(obj.method, 'security.dast.fuzz.method') ?? 'POST').toUpperCase();
  if (!['GET', 'POST', 'PUT', 'PATCH'].includes(method)) {
    throw new ConfigError('security.dast.fuzz.method 只支持 GET / POST / PUT / PATCH');
  }
  return {
    enabled: obj.enabled === undefined ? false : asBool(obj.enabled, 'security.dast.fuzz.enabled'),
    method,
    path: optionalString(obj.path, 'security.dast.fuzz.path') ?? '/',
    seedBody: obj.seed_body,
    maxRequests: obj.max_requests === undefined ? 40 : asInt(obj.max_requests, 'security.dast.fuzz.max_requests', 1, 1000),
    timeoutMs: obj.timeout_ms === undefined ? 3000 : asInt(obj.timeout_ms, 'security.dast.fuzz.timeout_ms', 100, 30000),
  };
}

function parseSecurityDast(value: unknown): SecurityDastConfig {
  const obj = isObject(value) ? value : {};
  return {
    enabled: obj.enabled === undefined ? false : asBool(obj.enabled, 'security.dast.enabled'),
    active: obj.active === undefined ? false : asBool(obj.active, 'security.dast.active'),
    timeoutMs: obj.timeout_ms === undefined ? 5000 : asInt(obj.timeout_ms, 'security.dast.timeout_ms', 100, 30000),
    identities: parseSecurityIdentities(obj.identities),
    protectedPaths: obj.protected_paths === undefined ? [] : asStringArray(obj.protected_paths, 'security.dast.protected_paths'),
    objects: parseSecurityObjects(obj.objects),
    ssrfCallbackUrl: optionalString(obj.ssrf_callback_url, 'security.dast.ssrf_callback_url'),
    upload: parseSecurityUpload(obj.upload),
    fuzz: parseSecurityFuzz(obj.fuzz),
  };
}

function parseSecurityUpload(value: unknown): SecurityConfig['dast']['upload'] {
  const obj = isObject(value) ? value : {};
  return {
    enabled: obj.enabled === undefined ? false : asBool(obj.enabled, 'security.dast.upload.enabled'),
    path: optionalString(obj.path, 'security.dast.upload.path') ?? '/upload',
    field: optionalString(obj.field, 'security.dast.upload.field') ?? 'file',
    filename: optionalString(obj.filename, 'security.dast.upload.filename') ?? 'eyeguard-canary.txt',
    allowedContentTypes: obj.allowed_content_types === undefined
      ? ['image/png', 'image/jpeg', 'application/pdf']
      : asStringArray(obj.allowed_content_types, 'security.dast.upload.allowed_content_types'),
  };
}

function parseSecurityLicensePolicy(value: unknown): SecurityLicensePolicy {
  const obj = isObject(value) ? value : {};
  return {
    allowed: obj.allowed === undefined
      ? ['MIT', 'ISC', 'Apache-2.0', 'BSD-2-Clause', 'BSD-3-Clause', 'MPL-2.0', 'CC0-1.0', 'Unlicense']
      : asStringArray(obj.allowed, 'security.license_policy.allowed'),
    denied: obj.denied === undefined ? [] : asStringArray(obj.denied, 'security.license_policy.denied'),
    review: obj.review === undefined
      ? ['AGPL-3.0-only', 'AGPL-3.0-or-later', 'GPL-2.0-only', 'GPL-3.0-only', 'SSPL-1.0', 'BUSL-1.1', 'Commons-Clause']
      : asStringArray(obj.review, 'security.license_policy.review'),
    failOnUnknown: obj.fail_on_unknown === undefined
      ? false
      : asBool(obj.fail_on_unknown, 'security.license_policy.fail_on_unknown'),
  };
}

function parseExternalScanner(value: unknown, label: string): ExternalSecurityScannerConfig {
  const scanner = asObject(value, label);
  const name = asString(scanner.name, `${label}.name`);
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(name)
    || name.endsWith('.')
    || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name)) {
    throw new ConfigError(`${label}.name 必须是 1~64 位字母、数字、点、下划线或连字符，且不能是 Windows 保留设备名或以点结尾`);
  }
  const command = asStringArray(scanner.command, `${label}.command`);
  if (command.length === 0) throw new ConfigError(`${label}.command 不能为空`);
  const format = optionalString(scanner.format, `${label}.format`) ?? 'sarif';
  if (!['sarif', 'semgrep', 'trivy', 'osv', 'gitleaks', 'text'].includes(format)) {
    throw new ConfigError(`${label}.format 不支持：${format}`);
  }
  const network = optionalString(scanner.network, `${label}.network`);
  if (network !== undefined && network !== 'none' && network !== 'bridge' && network !== 'host') {
    throw new ConfigError(`${label}.network 只支持 none / bridge / host`);
  }
  const env = parseStringMap(scanner.env, `${label}.env`);
  for (const key of Object.keys(env)) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) throw new ConfigError(`${label}.env 包含非法环境变量名：${key}`);
  }
  const reportPath = optionalString(scanner.report_path, `${label}.report_path`);
  const reportSegments = reportPath?.slice('/output/'.length).split('/');
  if (reportPath && (reportPath.length <= '/output/'.length || !reportPath.startsWith('/output/') || reportPath.includes('\\') || path.posix.normalize(reportPath) !== reportPath
    || reportSegments?.some((segment) => !segment || segment === '.' || segment === '..' || /[<>:"|?*\u0000-\u001f]/.test(segment)
      || /[. ]$/.test(segment) || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(segment)))) {
    throw new ConfigError(`${label}.report_path 必须是 /output 下的规范绝对路径`);
  }
  return {
    name,
    enabled: scanner.enabled === undefined ? true : asBool(scanner.enabled, `${label}.enabled`),
    required: scanner.required === undefined ? false : asBool(scanner.required, `${label}.required`),
    image: parseContainerImage(scanner.image, `${label}.image`),
    command,
    format: format as 'sarif' | 'semgrep' | 'trivy' | 'osv' | 'gitleaks' | 'text',
    ...(network ? { network: network as 'none' | 'bridge' | 'host' } : {}),
    timeoutMs: scanner.timeout_ms === undefined
      ? 120000
      : asInt(scanner.timeout_ms, `${label}.timeout_ms`, 1000, 600000),
    ...(Object.keys(env).length > 0 ? { env } : {}),
    ...(reportPath ? { reportPath } : {}),
  };
}

function parseSecurityDependencyDatabase(value: unknown): SecurityConfig['dependencyDatabase'] {
  const obj = isObject(value) ? value : {};
  const mode = optionalString(obj.mode, 'security.dependency_database.mode') ?? 'builtin';
  if (mode !== 'builtin' && mode !== 'osv') {
    throw new ConfigError('security.dependency_database.mode 只支持 builtin / osv');
  }
  const endpointRaw = optionalString(obj.endpoint, 'security.dependency_database.endpoint')
    ?? 'https://api.osv.dev';
  let endpoint: URL;
  try {
    endpoint = new URL(endpointRaw);
  } catch {
    throw new ConfigError('security.dependency_database.endpoint 不是合法 URL');
  }
  if (!['http:', 'https:'].includes(endpoint.protocol) || endpoint.username || endpoint.password) {
    throw new ConfigError('security.dependency_database.endpoint 只允许无内嵌凭据的 http/https URL');
  }
  if (endpoint.protocol === 'http:'
    && !['127.0.0.1', 'localhost', '::1', '[::1]'].includes(endpoint.hostname)) {
    throw new ConfigError('security.dependency_database.endpoint 的 http 协议只允许本机地址');
  }
  return {
    mode,
    endpoint: endpointRaw.replace(/\/+$/, ''),
    timeoutMs: obj.timeout_ms === undefined
      ? 15000
      : asInt(obj.timeout_ms, 'security.dependency_database.timeout_ms', 1000, 60000),
    maxQueries: obj.max_queries === undefined
      ? 200
      : asInt(obj.max_queries, 'security.dependency_database.max_queries', 1, 1000),
  };
}

function parseSecurity(value: unknown, profile: GateProfile): SecurityConfig {
  const obj = value === undefined || value === null ? {} : asObject(value, 'security');
  const enabled = obj.enabled === undefined ? profile === 'release' : asBool(obj.enabled, 'security.enabled');
  const mode = optionalString(obj.mode, 'security.mode') ?? (profile === 'release' ? 'enforce' : 'audit');
  if (mode !== 'audit' && mode !== 'enforce') throw new ConfigError('security.mode 只支持 audit / enforce');
  const failClosed = obj.fail_closed === undefined ? true : asBool(obj.fail_closed, 'security.fail_closed');
  const redactEvidence = obj.redact_evidence === undefined ? true : asBool(obj.redact_evidence, 'security.redact_evidence');
  const scannerIds = new Set<SecurityScannerId>([
    'secrets', 'sast', 'dependencies', 'sbom', 'licenses', 'container', 'iac', 'dast', 'fuzz', 'external',
  ]);
  const requiredScanners = (obj.required_scanners === undefined
    ? profile === 'release' ? RELEASE_REQUIRED_SCANNERS : STANDARD_REQUIRED_SCANNERS
    : asStringArray(obj.required_scanners, 'security.required_scanners')).map((item) => {
      const id = item as SecurityScannerId;
      if (!scannerIds.has(id)) throw new ConfigError(`security.required_scanners 包含未知扫描器：${item}`);
      return id;
    });
  if (new Set(requiredScanners).size !== requiredScanners.length) {
    throw new ConfigError('security.required_scanners 存在重复项');
  }
  if (profile === 'release') {
    for (const id of RELEASE_REQUIRED_SCANNERS) {
      if (!requiredScanners.includes(id)) requiredScanners.push(id);
    }
  }
  const blockSeverities = obj.block_severities === undefined
    ? ['critical', 'high'] as SecuritySeverity[]
    : parseSecuritySeverities(obj.block_severities, 'security.block_severities');
  if (profile === 'release') {
    for (const severity of ['critical', 'high'] as SecuritySeverity[]) {
      if (!blockSeverities.includes(severity)) blockSeverities.push(severity);
    }
  }
  const externalRaw = obj.external_scanners === undefined
    ? profile === 'release' ? RELEASE_EXTERNAL_SCANNER_PRESETS : []
    : obj.external_scanners;
  if (!Array.isArray(externalRaw)) throw new ConfigError('security.external_scanners 必须是数组');
  const externalNames = new Set<string>();
  const externalScanners = externalRaw.map((item, index) => {
    const label = `security.external_scanners[${index}]`;
    const scanner = parseExternalScanner(item, label);
    const normalizedName = scanner.name.toLowerCase();
    if (externalNames.has(normalizedName)) throw new ConfigError(`security.external_scanners 名称重复：${scanner.name}`);
    externalNames.add(normalizedName);
    return scanner;
  });
  if (profile === 'release') {
    for (const raw of RELEASE_EXTERNAL_SCANNER_PRESETS) {
      const preset = parseExternalScanner(raw, `security.external_scanners.release.${raw.name}`);
      const existing = externalScanners.find((scanner) => scanner.name === preset.name);
      if (!existing) {
        if (externalNames.has(preset.name.toLowerCase())) {
          throw new ConfigError(`security.external_scanners 名称重复：${preset.name}`);
        }
        externalScanners.push(preset);
        externalNames.add(preset.name.toLowerCase());
        continue;
      }
      if (!existing.enabled || !existing.required) {
        throw new ConfigError(`发布预设要求外部扫描器 ${preset.name} 必须启用且 required=true`);
      }
      const existingEnv = existing.env ?? {};
      const presetEnv = preset.env ?? {};
      const presetEnvKeys = Object.keys(presetEnv);
      if (existing.format !== preset.format || existing.network !== preset.network
        || existing.image !== preset.image
        || JSON.stringify(existing.command) !== JSON.stringify(preset.command)
        || existing.reportPath !== preset.reportPath
        || existing.timeoutMs !== preset.timeoutMs
        || Object.keys(existingEnv).length !== presetEnvKeys.length
        || presetEnvKeys.some((key) => existingEnv[key] !== presetEnv[key])) {
        throw new ConfigError(`发布预设要求外部扫描器 ${preset.name} 使用内置镜像、命令、格式、网络、环境变量、timeout_ms 与报告路径`);
      }
    }
    for (const scanner of externalScanners) {
      assertDigestPinnedImage(scanner.image, `security.external_scanners.${scanner.name}.image`);
      if (scanner.network === 'host') throw new ConfigError(`发布预设禁止外部扫描器 ${scanner.name} 使用 host 网络`);
    }
  }
  const sandbox = parseSecuritySandbox(obj.sandbox, profile);
  if (sandbox.cpus <= 0 || sandbox.cpus > 64) throw new ConfigError('security.sandbox.cpus 必须大于 0 且不超过 64');
  if (profile === 'release') {
    assertDigestPinnedImage(sandbox.image, 'security.sandbox.image');
    if (sandbox.mode === 'host' || sandbox.allowHostExecution) {
      throw new ConfigError('发布预设要求 security.sandbox.mode 使用 docker 或 podman，禁止宿主机执行');
    }
    if (sandbox.network === 'host') throw new ConfigError('发布预设禁止 security.sandbox.network 使用 host 网络');
    if (!/^[1-9]\d*(?::[1-9]\d*)?$/.test(sandbox.user)) {
      throw new ConfigError('发布预设要求 security.sandbox.user 使用非 root 的数字 UID 或 UID:GID');
    }
  }
  if (sandbox.mode === 'host' && externalScanners.some((scanner) => scanner.reportPath)) {
    throw new ConfigError('security.external_scanners.report_path 只能用于 docker/podman 沙箱');
  }
  const authorization = parseSecurityAuthorization(obj.authorization);
  const dast = parseSecurityDast(obj.dast);
  const licensePolicy = parseSecurityLicensePolicy(obj.license_policy);
  const relativePaths = [...dast.protectedPaths, ...dast.objects.map((item) => item.path), dast.fuzz.path,
    ...(dast.upload.enabled ? [dast.upload.path] : [])];
  if (relativePaths.some((item) => !item.startsWith('/') || item.startsWith('//'))) {
    throw new ConfigError('security.dast 的受保护路径、对象、模糊测试和上传路径必须是同源绝对路径');
  }
  const identityNames = new Set(dast.identities.map((item) => item.name));
  for (const object of dast.objects) {
    if (!identityNames.has(object.ownerIdentity) || !identityNames.has(object.otherIdentity)) {
      throw new ConfigError(`security.dast.objects.${object.name} 引用了不存在的身份`);
    }
    if (object.ownerIdentity === object.otherIdentity || object.ownerId === object.otherId) {
      throw new ConfigError(`security.dast.objects.${object.name} 的所有者与另一身份必须不同`);
    }
  }
  if (dast.ssrfCallbackUrl) {
    let callback: URL;
    try {
      callback = new URL(dast.ssrfCallbackUrl);
    } catch {
      throw new ConfigError('security.dast.ssrf_callback_url 不是合法 URL');
    }
    if (!['http:', 'https:'].includes(callback.protocol) || callback.username || callback.password) {
      throw new ConfigError('security.dast.ssrf_callback_url 只允许无内嵌凭据的 http/https URL');
    }
  }
  if (dast.enabled && !authorization.enabled) {
    throw new ConfigError('security.dast.enabled=true 时必须显式启用 security.authorization.enabled');
  }
  if (dast.enabled && !authorization.reference) {
    throw new ConfigError('security.dast.enabled=true 时必须填写 security.authorization.reference');
  }
  if (dast.active && !dast.enabled) throw new ConfigError('security.dast.active=true 时必须先启用 security.dast.enabled');
  if (dast.fuzz.enabled && !dast.enabled) throw new ConfigError('security.dast.fuzz.enabled=true 时必须先启用 security.dast.enabled');
  if (dast.upload.enabled && !dast.enabled) throw new ConfigError('security.dast.upload.enabled=true 时必须先启用 security.dast.enabled');
  return {
    enabled: profile === 'release' ? true : enabled,
    mode: profile === 'release' ? 'enforce' : mode,
    failClosed: profile === 'release' ? true : failClosed,
    blockSeverities,
    reviewSeverities: obj.review_severities === undefined
      ? ['medium']
      : parseSecuritySeverities(obj.review_severities, 'security.review_severities'),
    requiredScanners,
    exceptionsPath: optionalString(obj.exceptions_path, 'security.exceptions_path') ?? '.eyeguard/security-exceptions.json',
    sandbox,
    dependencyDatabase: parseSecurityDependencyDatabase(obj.dependency_database),
    authorization,
    redactEvidence: profile === 'release' ? true : redactEvidence,
    licensePolicy: profile === 'release' ? { ...licensePolicy, failOnUnknown: true } : licensePolicy,
    externalScanners,
    dast,
  };
}

function parsePricing(value: unknown, label: string): VisionProviderPricing | undefined {
  if (value === undefined || value === null) return undefined;
  const obj = asObject(value, label);
  const input = asNumber(obj.input_per_million, `${label}.input_per_million`);
  const output = asNumber(obj.output_per_million, `${label}.output_per_million`);
  if (input < 0 || output < 0) throw new ConfigError(`${label} 单价不能为负数`);
  return { inputPerMillion: input, outputPerMillion: output };
}

function parseOpenAiProvider(value: unknown, label: string): VisionProviderConfig {
  const obj = asObject(value, label);
  const kind = optionalString(obj.kind, `${label}.kind`) ?? 'openai-compatible';
  if (kind !== 'openai-compatible') {
    throw new ConfigError(`${label}.kind 目前只支持 openai-compatible`);
  }
  const baseUrl = optionalString(obj.base_url, `${label}.base_url`) ?? 'https://openrouter.ai/api/v1';
  try {
    const parsed = new URL(baseUrl);
    if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('protocol');
  } catch {
    throw new ConfigError(`${label}.base_url 必须是合法的 http(s) URL`);
  }
  const temperature = obj.temperature === undefined ? 0 : asNumber(obj.temperature, `${label}.temperature`);
  if (temperature < 0 || temperature > 2) throw new ConfigError(`${label}.temperature 必须在 0~2 之间`);
  return {
    name: asString(obj.name, `${label}.name`),
    kind: 'openai-compatible',
    model: asString(obj.model, `${label}.model`),
    baseUrl,
    apiKeyEnv: optionalString(obj.api_key_env, `${label}.api_key_env`),
    timeoutMs: obj.timeout_ms === undefined ? 60000 : asInt(obj.timeout_ms, `${label}.timeout_ms`, 1000, 300000),
    maxTokens: obj.max_tokens === undefined ? 1200 : asInt(obj.max_tokens, `${label}.max_tokens`, 1, 64000),
    temperature,
    pricing: parsePricing(obj.pricing, `${label}.pricing`),
  };
}

function parseVision(value: unknown): VisionConfig {
  const obj = isObject(value) ? value : {};
  const providersRaw = obj.providers === undefined ? [] : obj.providers;
  if (!Array.isArray(providersRaw)) throw new ConfigError('vision.providers 必须是数组');
  const providers = providersRaw.map((item, i) => parseVisionProvider(item, i));
  const enabled = obj.enabled === undefined ? false : asBool(obj.enabled, 'vision.enabled');
  const names = new Set<string>();
  for (const provider of providers) {
    if (names.has(provider.name)) throw new ConfigError(`视觉 provider 名称重复：${provider.name}`);
    names.add(provider.name);
  }
  if (enabled && providers.length < 2) {
    throw new ConfigError('vision.enabled=true 时至少需要配置两个 provider（视觉交叉投票）');
  }
  const cache = isObject(obj.cache) ? obj.cache : {};
  return {
    enabled,
    providers,
    onlyOnDiff: obj.only_on_diff === undefined ? true : asBool(obj.only_on_diff, 'vision.only_on_diff'),
    requireAgreement: obj.require_agreement === undefined ? true : asBool(obj.require_agreement, 'vision.require_agreement'),
    cache: {
      enabled: cache.enabled === undefined ? true : asBool(cache.enabled, 'vision.cache.enabled'),
      maxEntries: cache.max_entries === undefined
        ? 1000
        : asInt(cache.max_entries, 'vision.cache.max_entries', 1, 100000),
      dir: optionalString(cache.dir, 'vision.cache.dir') ?? '.eyeguard/cache/vision',
    },
  };
}

function parseVisionProvider(value: unknown, index: number): VisionProviderConfig {
  return parseOpenAiProvider(value, `vision.providers[${index}]`);
}

function parseCriticDesignRules(value: unknown): CriticDesignRulesConfig {
  const obj = isObject(value) ? value : {};
  const contrastMin = obj.contrast_min === undefined ? 4.5 : asNumber(obj.contrast_min, 'critic.design_rules.contrast_min');
  if (contrastMin < 1 || contrastMin > 21) {
    throw new ConfigError('critic.design_rules.contrast_min 必须在 1~21 之间');
  }
  return {
    contrastMin,
    minSpacingPx: obj.min_spacing_px === undefined
      ? 8
      : asInt(obj.min_spacing_px, 'critic.design_rules.min_spacing_px', 0, 200),
    disallowOverlap: obj.disallow_overlap === undefined
      ? true
      : asBool(obj.disallow_overlap, 'critic.design_rules.disallow_overlap'),
    disallowOverflow: obj.disallow_overflow === undefined
      ? true
      : asBool(obj.disallow_overflow, 'critic.design_rules.disallow_overflow'),
  };
}

function parseCritic(value: unknown, visionProviders: VisionProviderConfig[]): CriticConfig {
  const obj = isObject(value) ? value : {};
  const enabled = obj.enabled === undefined ? false : asBool(obj.enabled, 'critic.enabled');
  const available = new Set(visionProviders.map((provider) => provider.name));
  let providers: string[];
  if (obj.providers === undefined || obj.providers === null) {
    providers = [...available];
  } else {
    providers = asStringArray(obj.providers, 'critic.providers');
    if (new Set(providers).size !== providers.length) {
      throw new ConfigError('critic.providers 存在重复名称');
    }
    for (const name of providers) {
      if (!available.has(name)) {
        throw new ConfigError(`critic.providers 引用了未定义的视觉 provider：${name}`);
      }
    }
  }
  if (enabled && providers.length < 2) {
    throw new ConfigError('critic.enabled=true 时至少需要两个视觉 provider（评分交叉验证）');
  }
  return {
    enabled,
    providers,
    requireAgreement: obj.require_agreement === undefined
      ? true
      : asBool(obj.require_agreement, 'critic.require_agreement'),
    designRules: parseCriticDesignRules(obj.design_rules),
  };
}

const CHAOS_STRATEGIES: ChaosStrategy[] = ['mutation', 'chaos_mode', 'seam_probe', 'llm_hypothesis'];

function parseChaos(value: unknown): ChaosConfig {
  if (value === undefined || value === null) {
    return {
      enabled: false,
      budget: { maxSteps: 20, maxMinutes: 3, maxTokens: 60000 },
      strategies: [...CHAOS_STRATEGIES],
      maxHypotheses: 2,
      allowOnProduction: false,
    };
  }
  const obj = asObject(value, 'explorer.chaos');
  const budget = isObject(obj.budget) ? obj.budget : {};
  const strategiesRaw = obj.strategies === undefined ? CHAOS_STRATEGIES : obj.strategies;
  if (!Array.isArray(strategiesRaw)) {
    throw new ConfigError('explorer.chaos.strategies 必须是字符串数组');
  }
  const strategies: ChaosStrategy[] = [];
  for (const [index, item] of strategiesRaw.entries()) {
    const text = asString(item, `explorer.chaos.strategies[${index}]`);
    if (!CHAOS_STRATEGIES.includes(text as ChaosStrategy)) {
      throw new ConfigError(
        `不支持的混沌策略：${text}（可用：${CHAOS_STRATEGIES.join('、')}）`,
      );
    }
    if (!strategies.includes(text as ChaosStrategy)) strategies.push(text as ChaosStrategy);
  }
  return {
    enabled: obj.enabled === undefined ? false : asBool(obj.enabled, 'explorer.chaos.enabled'),
    budget: {
      maxSteps: budget.max_steps === undefined
        ? 20
        : asInt(budget.max_steps, 'explorer.chaos.budget.max_steps', 1, 200),
      maxMinutes: budget.max_minutes === undefined
        ? 3
        : asInt(budget.max_minutes, 'explorer.chaos.budget.max_minutes', 1, 30),
      maxTokens: budget.max_tokens === undefined
        ? 60000
        : asInt(budget.max_tokens, 'explorer.chaos.budget.max_tokens', 1000, 2000000),
    },
    strategies,
    maxHypotheses: obj.max_hypotheses === undefined
      ? 2
      : asInt(obj.max_hypotheses, 'explorer.chaos.max_hypotheses', 0, 5),
    allowOnProduction: obj.allow_on_production === undefined
      ? false
      : asBool(obj.allow_on_production, 'explorer.chaos.allow_on_production'),
  };
}

function parseStrategyMigration(value: unknown): StrategyMigrationConfig {
  if (value === undefined || value === null) {
    return { enabled: false, maxSources: 3, maxHints: 6 };
  }
  const obj = asObject(value, 'explorer.strategy_migration');
  return {
    enabled: obj.enabled === undefined
      ? false
      : asBool(obj.enabled, 'explorer.strategy_migration.enabled'),
    maxSources: obj.max_sources === undefined
      ? 3
      : asInt(obj.max_sources, 'explorer.strategy_migration.max_sources', 1, 5),
    maxHints: obj.max_hints === undefined
      ? 6
      : asInt(obj.max_hints, 'explorer.strategy_migration.max_hints', 0, 10),
  };
}

function parseExplorer(value: unknown, type: ProjectType): ExplorerConfig {
  const obj = isObject(value) ? value : {};
  const enabled = obj.enabled === undefined ? false : asBool(obj.enabled, 'explorer.enabled');
  const provider = obj.provider === undefined || obj.provider === null
    ? undefined
    : parseOpenAiProvider(obj.provider, 'explorer.provider');
  if (enabled && !provider) {
    throw new ConfigError('explorer.enabled=true 时必须配置 explorer.provider（决策模型）');
  }
  const strategy = optionalString(obj.strategy, 'explorer.strategy') ?? 'state-machine';
  if (strategy !== 'state-machine') {
    throw new ConfigError('explorer.strategy 目前只支持 state-machine');
  }
  const allowCombinations = obj.allow_combinations === undefined
    ? false
    : asBool(obj.allow_combinations, 'explorer.allow_combinations');
  const recordVideo = obj.record_video === undefined
    ? false
    : asBool(obj.record_video, 'explorer.record_video');
  const budget = isObject(obj.budget) ? obj.budget : {};
  const invariantsRaw = obj.invariant_checks === undefined
    ? (type === 'desktop' ? [] : ['no_horizontal_overflow'])
    : obj.invariant_checks;
  if (!Array.isArray(invariantsRaw)) throw new ConfigError('explorer.invariant_checks 必须是字符串数组');
  const invariantChecks = invariantsRaw.map((item, i) => {
    const text = asString(item, `explorer.invariant_checks[${i}]`);
    if (type === 'desktop') {
      throw new ConfigError('桌面适配器不支持 explorer.invariant_checks（不变式仅 Web 页面有效）');
    }
    if (text.startsWith('expr:')) {
      if (text.slice(5).trim() === '') {
        throw new ConfigError(`explorer.invariant_checks[${i}] 的 expr 不能为空`);
      }
      return text;
    }
    if (text !== 'no_horizontal_overflow') {
      throw new ConfigError(
        `不支持的不变式：${text}（可用：no_horizontal_overflow 或 expr:<JS 表达式>）`,
      );
    }
    return text;
  });
  const chaos = parseChaos(obj.chaos);
  if (type === 'desktop' && chaos.enabled) {
    throw new ConfigError('桌面探索暂不支持混沌探索；请将 explorer.chaos.enabled 设为 false');
  }
  if (type === 'desktop' && allowCombinations) {
    throw new ConfigError('桌面探索暂不支持组合动作；请将 explorer.allow_combinations 设为 false');
  }
  return {
    enabled,
    goal: optionalString(obj.goal, 'explorer.goal') ?? (type === 'desktop'
      ? '探索桌面应用主要功能，发现死控件、交互异常与界面缺陷'
      : '探索页面主要交互，发现死按钮、交互异常与界面缺陷'),
    provider,
    budget: {
      maxSteps: budget.max_steps === undefined
        ? 30
        : asInt(budget.max_steps, 'explorer.budget.max_steps', 1, 1000),
      maxMinutes: budget.max_minutes === undefined
        ? 10
        : asInt(budget.max_minutes, 'explorer.budget.max_minutes', 1, 600),
      maxTokens: budget.max_tokens === undefined
        ? 200000
        : asInt(budget.max_tokens, 'explorer.budget.max_tokens', 1000, 10000000),
    },
    strategy: 'state-machine',
    allowCombinations,
    recordVideo,
    settleMs: obj.settle_ms === undefined ? 600 : asInt(obj.settle_ms, 'explorer.settle_ms', 0, 10000),
    maxElements: obj.max_elements === undefined ? 40 : asInt(obj.max_elements, 'explorer.max_elements', 1, 200),
    invariantChecks,
    verifyRepro: obj.verify_repro === undefined ? true : asBool(obj.verify_repro, 'explorer.verify_repro'),
    chaos,
    strategyMigration: parseStrategyMigration(obj.strategy_migration),
  };
}

function parseCausal(value: unknown): CausalConfig {
  if (value === undefined || value === null) {
    return {
      enabled: false,
      maxHypotheses: 5,
      maxEvidence: 60,
    };
  }
  const obj = asObject(value, 'causal');
  const enabled = obj.enabled === undefined ? false : asBool(obj.enabled, 'causal.enabled');
  const provider = obj.provider === undefined || obj.provider === null
    ? undefined
    : parseOpenAiProvider(obj.provider, 'causal.provider');
  if (enabled && !provider) {
    throw new ConfigError('causal.enabled=true 时必须配置 causal.provider（因果假设模型）');
  }
  return {
    enabled,
    provider,
    maxHypotheses: obj.max_hypotheses === undefined
      ? 5
      : asInt(obj.max_hypotheses, 'causal.max_hypotheses', 1, 10),
    maxEvidence: obj.max_evidence === undefined
      ? 60
      : asInt(obj.max_evidence, 'causal.max_evidence', 10, 200),
  };
}

const HTTP_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'];

function parseRequestAction(value: unknown, label: string): ActionConfig {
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

function parseExecAction(value: unknown, label: string): ActionConfig {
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

function parseLibraryRunAction(value: unknown, label: string): ActionConfig {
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

function parsePerfLoadAction(value: unknown, label: string): ActionConfig {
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

function parseEmbeddedProbe(value: unknown, label: string): EmbeddedFrameProbe {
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

function parseHilPowerAction(value: unknown, label: string): ActionConfig {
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

function parseHilFirmwareAction(value: unknown, label: string): ActionConfig {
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

function parseEmbeddedFrameAction(value: unknown, label: string): ActionConfig {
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

function parseAction(raw: unknown, index: number): ActionConfig {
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

function parseCheck(raw: unknown, index: number): CheckConfig {
  const label = `scenes.checks[${index}]`;
  const obj = asObject(raw, label);
  return {
    type: optionalString(obj.type, `${label}.type`),
    expr: optionalString(obj.expr, `${label}.expr`),
    text: optionalString(obj.text, `${label}.text`),
    description: optionalString(obj.description, `${label}.description`),
  };
}

function parseTemplate(raw: unknown, index: number): TemplateConfig {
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

function parseMetamorphicSpec(raw: unknown, label: string): MetamorphicRequestSpec {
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

function parseMetamorphicRelation(raw: unknown, label: string): MetamorphicRelationConfig {
  const obj = asObject(raw, label);
  const type = asString(obj.type, `${label}.type`);
  if (type !== 'order_independence' && type !== 'round_trip' && type !== 'scale_invariance') {
    throw new ConfigError(`${label}.type 不支持：${type}（可用 order_independence / round_trip / scale_invariance）`);
  }
  const description = optionalString(obj.description, `${label}.description`);
  const statePath = optionalString(obj.state_path, `${label}.state_path`);
  const reset = obj.reset === undefined ? undefined : parseMetamorphicSpec(obj.reset, `${label}.reset`);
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

function validateSceneName(name: string): void {
  if (!name || name === '.' || name === '..' || /[\\/]/.test(name)) {
    throw new ConfigError(`场景名不合法：${name}`);
  }
}

function parseScene(raw: unknown, index: number): SceneConfig {
  const label = `scenes[${index}]`;
  const obj = asObject(raw, label);
  const name = asString(obj.name, `${label}.name`);
  validateSceneName(name);
  const actionsRaw = obj.actions === undefined ? [] : obj.actions;
  const checksRaw = obj.checks === undefined ? [] : obj.checks;
  const templatesRaw = obj.templates === undefined ? [] : obj.templates;
  if (!Array.isArray(actionsRaw)) throw new ConfigError(`${label}.actions 必须是数组`);
  if (!Array.isArray(checksRaw)) throw new ConfigError(`${label}.checks 必须是数组`);
  if (!Array.isArray(templatesRaw)) throw new ConfigError(`${label}.templates 必须是数组`);
  return {
    name,
    actions: actionsRaw.map((item, i) => parseAction(item, i)),
    checks: checksRaw.map((item, i) => parseCheck(item, i)),
    ...(templatesRaw.length > 0
      ? { templates: templatesRaw.map((item, i) => parseTemplate(item, i)) }
      : {}),
  };
}

const BROWSER_TYPES: ProjectType[] = ['web', 'game2d', 'game3d'];

const TYPE_ALIASES: Record<string, ProjectType> = {
  web: 'web',
  api: 'api',
  cli: 'cli',
  desktop: 'desktop',
  game2d: 'game2d',
  'game-2d': 'game2d',
  game3d: 'game3d',
  'game-3d': 'game3d',
  library: 'library',
  perf: 'perf',
  embedded: 'embedded',
};

function projectTypeFromString(raw: string, label: string): ProjectType {
  const type = TYPE_ALIASES[raw.toLowerCase()];
  if (!type) {
    throw new ConfigError(
      `${label} 只支持 web、api、cli、desktop、game2d（game-2d）、game3d（game-3d）、library、perf、embedded，当前为 ${raw}`,
    );
  }
  return type;
}

function rawSection(raw: unknown, key: string): unknown {
  return isObject(raw) ? raw[key] : undefined;
}

function validateTemplateScenes(type: ProjectType, scenes: SceneConfig[]): void {
  for (const scene of scenes) {
    const templates = scene.templates ?? [];
    if (templates.length === 0) continue;
    if (type !== 'api' && type !== 'cli') {
      throw new ConfigError(
        `场景「${scene.name}」声明了 templates，仅 api / cli 适配器支持（当前 type: ${type}）`,
      );
    }
    templates.forEach((template, index) => {
      const where = `场景「${scene.name}」的模板 ${index + 1}`;
      if (type === 'cli' && template.kind !== 'state_machine') {
        throw new ConfigError(`${where}（${template.kind}）不支持 cli 适配器；cli 仅支持 state_machine（source: stdout）`);
      }
      if (template.kind === 'state_machine') {
        if (type === 'cli' && template.source === 'body') {
          throw new ConfigError(`${where} 的 state_machine.source 在 cli 适配器只能是 stdout`);
        }
        if (type === 'api' && template.source === 'stdout') {
          throw new ConfigError(`${where} 的 state_machine.source 在 api 适配器只能是 body`);
        }
      }
    });
  }
}

function validateAdapterScenes(type: ProjectType, scenes: SceneConfig[]): void {
  const isBrowser = BROWSER_TYPES.includes(type);
  validateTemplateScenes(type, scenes);
  for (const scene of scenes) {
    scene.actions.forEach((action, index) => {
      const where = `场景「${scene.name}」的动作 ${index + 1}`;
      if (isBrowser) {
        if (action.kind === 'request') {
          throw new ConfigError(`${where} 是 request 动作，仅 api 适配器支持（当前 type: ${type}）`);
        }
        if (action.kind === 'exec') {
          throw new ConfigError(`${where} 是 exec 动作，仅 cli 适配器支持（当前 type: ${type}）`);
        }
        if (action.kind === 'library_run') {
          throw new ConfigError(`${where} 是 library_run 动作，仅 library 适配器支持（当前 type: ${type}）`);
        }
        if (action.kind === 'load') {
          throw new ConfigError(`${where} 是 load 动作，仅 perf 适配器支持（当前 type: ${type}）`);
        }
        if (action.kind === 'frame') {
          throw new ConfigError(`${where} 是 frame 动作，仅 embedded 适配器支持（当前 type: ${type}）`);
        }
        if (action.kind === 'hil_power' || action.kind === 'hil_firmware') {
          throw new ConfigError(`${where} 是 ${action.kind} 动作，仅 embedded.mode=hil 支持（当前 type: ${type}）`);
        }
        return;
      }
      if (type === 'desktop') {
        const allowed = ['wait', 'screenshot', 'click', 'fill', 'press'];
        if (!allowed.includes(action.kind)) {
          throw new ConfigError(
            `${where} 是 ${action.kind} 动作，desktop 适配器仅支持 wait / screenshot / click / fill / press（控件名）`,
          );
        }
        return;
      }
      if (type === 'api' && action.kind !== 'request' && action.kind !== 'wait') {
        throw new ConfigError(`${where} 不属于 api 适配器（仅支持 request / wait）`);
      }
      if (type === 'cli' && action.kind !== 'exec' && action.kind !== 'wait') {
        throw new ConfigError(`${where} 不属于 cli 适配器（仅支持 exec / wait）`);
      }
      if (type === 'library' && action.kind !== 'library_run' && action.kind !== 'wait') {
        throw new ConfigError(`${where} 不属于 library 适配器（仅支持 library_run / wait）`);
      }
      if (type === 'perf' && action.kind !== 'load' && action.kind !== 'wait') {
        throw new ConfigError(`${where} 不属于 perf 适配器（仅支持 load / wait）`);
      }
      if (type === 'embedded'
        && action.kind !== 'frame'
        && action.kind !== 'wait'
        && action.kind !== 'hil_power'
        && action.kind !== 'hil_firmware') {
        throw new ConfigError(`${where} 不属于 embedded 适配器（仅支持 frame / hil_power / hil_firmware / wait）`);
      }
    });
    scene.checks.forEach((check, index) => {
      const where = `场景「${scene.name}」的检查项 ${index + 1}`;
      if (isBrowser) {
        if (check.type === 'protocol' || check.type === 'metric') {
          throw new ConfigError(`${where} 使用 ${check.type} 检查，仅 api/cli/library/perf/embedded 适配器支持（当前 type: ${type}）`);
        }
        return;
      }
      if (type === 'desktop') {
        if (check.type === 'probe' || check.type === 'protocol' || check.type === 'metric') {
          throw new ConfigError(`${where} 使用 ${check.type} 检查，desktop 适配器不支持（可用 deterministic / vision / subjective）`);
        }
        if (check.type === 'deterministic' && !check.expr) {
          throw new ConfigError(`${where} 的 deterministic 检查必须提供 expr 表达式（可使用 window / process / control() / logText() 等）`);
        }
        return;
      }
      if (check.type === 'vision' || check.type === 'probe') {
        throw new ConfigError(`${where} 使用 ${check.type} 检查，${type} 适配器不支持（需要页面或引擎探针）`);
      }
      if (
        (check.type === 'deterministic' || check.type === 'protocol' || check.type === 'metric')
        && !check.expr
      ) {
        throw new ConfigError(`${where} 的 ${check.type} 检查必须提供 expr 表达式`);
      }
    });
  }
}

function emptyJoint(): JointConfig {
  return { enabled: false, scenarios: [] };
}

function parseConsensus(value: unknown, sceneNames: Set<string>, jointRequested: boolean): ConsensusConfig {  const obj = value === undefined || value === null ? {} : asObject(value, 'consensus');
  let onConflict: ConsensusConfig['onConflict'] = 'needs_review';
  if (obj.on_conflict !== undefined) {
    const raw = asString(obj.on_conflict, 'consensus.on_conflict');
    if (raw !== 'needs_review' && raw !== 'blocked') {
      throw new ConfigError('consensus.on_conflict 只支持 needs_review / blocked');
    }
    onConflict = raw;
  }
  const enabled = obj.enabled === undefined ? false : asBool(obj.enabled, 'consensus.enabled');
  if (!enabled) {
    return { enabled: false, onConflict, groups: [] };
  }
  if (jointRequested) {
    throw new ConfigError('联合场景暂不支持 consensus；请在单个运行配置中使用');
  }
  const groupsRaw = obj.groups;
  if (!Array.isArray(groupsRaw) || groupsRaw.length === 0) {
    throw new ConfigError('consensus.groups 必须是非空数组（跨检测器投票至少需要一个分组）');
  }
  if (groupsRaw.length > 20) throw new ConfigError('consensus.groups 最多 20 个分组');
  const seen = new Set<string>();
  const groups = groupsRaw.map((item, index): ConsensusGroupConfig => {
    const label = `consensus.groups[${index}]`;
    const group = asObject(item, label);
    const id = asString(group.id, `${label}.id`);
    if (!/^[A-Za-z0-9_.-]{1,64}$/.test(id)) {
      throw new ConfigError(`${label}.id 只允许 1~64 位字母、数字、下划线、点或短横线`);
    }
    if (seen.has(id)) throw new ConfigError(`consensus 分组 id 重复：${id}`);
    seen.add(id);
    const description = optionalString(group.description, `${label}.description`);
    const detectorsRaw = group.detectors;
    if (!Array.isArray(detectorsRaw) || detectorsRaw.length < 2 || detectorsRaw.length > 8) {
      throw new ConfigError(`${label}.detectors 必须是 2~8 个检测器（交叉投票至少需要两个）`);
    }
    const detectors = detectorsRaw.map((detectorRaw, detectorIndex): ConsensusDetectorConfig => {
      const detectorLabel = `${label}.detectors[${detectorIndex}]`;
      const detector = asObject(detectorRaw, detectorLabel);
      const hasSecurity = detector.security !== undefined;
      const hasCheck = detector.check !== undefined;
      const hasCritic = detector.critic !== undefined;
      const selectors = [hasSecurity, hasCheck, hasCritic].filter(Boolean).length;
      if (selectors !== 1) {
        throw new ConfigError(`${detectorLabel} 必须且只能声明 check+scene、critic+scene 或 security 其中一种`);
      }
      if (hasSecurity) {
        if (detector.scene !== undefined) {
          throw new ConfigError(`${detectorLabel} 的 security 检测器不接受 scene（安全发现是运行级证据）`);
        }
        return { security: asString(detector.security, `${detectorLabel}.security`) };
      }
      const scene = asString(detector.scene, `${detectorLabel}.scene`);
      if (!sceneNames.has(scene)) {
        throw new ConfigError(`${detectorLabel}.scene 引用了不存在的场景「${scene}」`);
      }
      if (hasCritic) {
        if (detector.critic !== true) {
          throw new ConfigError(`${detectorLabel}.critic 只能为 true；不需要界面评审检测器时移除该字段`);
        }
        return { scene, critic: true };
      }
      return { scene, check: asString(detector.check, `${detectorLabel}.check`) };
    });
    return { id, ...(description ? { description } : {}), detectors };
  });
  return { enabled: true, onConflict, groups };
}

function parseSpec(value: unknown): SpecConfig {
  const obj = value === undefined || value === null ? {} : asObject(value, 'spec');
  const enabled = obj.enabled === undefined ? false : asBool(obj.enabled, 'spec.enabled');
  const dir = optionalString(obj.dir, 'spec.dir') ?? '.eyeguard/specs';
  const keyEnv = optionalString(obj.key_env, 'spec.key_env') ?? 'EYEGUARD_SPEC_KEY';
  if (path.isAbsolute(dir)) {
    throw new ConfigError('spec.dir 必须是相对配置目录的路径');
  }
  return { enabled, dir, keyEnv };
}

function parseReviewExceptions(value: unknown): ReviewExceptionConfig {
  const obj = value === undefined || value === null ? {} : asObject(value, 'review_exceptions');
  const enabled = obj.enabled === undefined ? false : asBool(obj.enabled, 'review_exceptions.enabled');
  const autoClose = obj.auto_close === undefined ? true : asBool(obj.auto_close, 'review_exceptions.auto_close');
  const file = optionalString(obj.path, 'review_exceptions.path') ?? '.eyeguard/review-exceptions.json';
  const keyEnv = optionalString(obj.key_env, 'review_exceptions.key_env') ?? 'EYEGUARD_REVIEW_EXCEPTION_KEY';
  if (path.isAbsolute(file)) throw new ConfigError('review_exceptions.path 必须是相对配置目录的路径');
  return { enabled, autoClose, path: file, keyEnv };
}

function parseJointExtracts(
  value: unknown,
  label: string,
  isBrowser: boolean,
): JointExtractConfig[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new ConfigError(`${label} 必须是数组`);
  if (value.length > 20) throw new ConfigError(`${label} 最多 20 项`);
  if (isBrowser && value.length > 0) {
    throw new ConfigError(`${label}：浏览器通道暂不支持变量提取；请从 api / cli / library / perf / embedded 通道提取`);
  }
  const names = new Set<string>();
  return value.map((item, index) => {
    const itemLabel = `${label}[${index}]`;
    const obj = asObject(item, itemLabel);
    const name = asString(obj.name, `${itemLabel}.name`);
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
      throw new ConfigError(`${itemLabel}.name 必须是合法标识符（字母或下划线开头，仅含字母、数字、下划线）`);
    }
    if (names.has(name)) throw new ConfigError(`${label} 变量名重复：${name}`);
    names.add(name);
    return {
      name,
      expr: asString(obj.expr, `${itemLabel}.expr`),
      sensitive: obj.sensitive === undefined
        ? false
        : asBool(obj.sensitive, `${itemLabel}.sensitive`),
    };
  });
}

function validatePageBaseUrl(value: string, label: string): void {
  try {
    const parsed = new URL(value);
    if (!['http:', 'https:', 'file:'].includes(parsed.protocol)) throw new Error('protocol');
  } catch {
    throw new ConfigError(`${label} 必须是合法的 http(s) 或 file URL`);
  }
}

function buildJointChannelConfig(
  base: Config,
  value: unknown,
  scenarioIndex: number,
  channelIndex: number,
): JointChannelConfig {
  const label = `joint.scenarios[${scenarioIndex}].channels[${channelIndex}]`;
  const obj = asObject(value, label);
  const name = asString(obj.name, `${label}.name`);
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
    throw new ConfigError(`${label}.name 必须是合法标识符（用于 channels.${name} 表达式访问）`);
  }
  if (obj.start_command !== undefined) {
    throw new ConfigError(`${label}.start_command 不支持；请使用顶层 start_command 统一启动服务`);
  }
  const type = projectTypeFromString(asString(obj.type, `${label}.type`), `${label}.type`);
  if (type === 'desktop') {
    throw new ConfigError(`${label}：桌面通道暂不支持联合场景（窗口焦点与 UI Automation 会互相干扰）；请单独运行 desktop 配置`);
  }
  const isBrowser = BROWSER_TYPES.includes(type);

  const scenesRaw = obj.scenes;
  if (!Array.isArray(scenesRaw) || scenesRaw.length === 0) {
    throw new ConfigError(`${label}.scenes 必须是非空数组`);
  }
  const scenes = scenesRaw.map((item, index) => {
    try {
      return parseScene(item, index);
    } catch (error) {
      if (error instanceof ConfigError) throw new ConfigError(`${label}：${error.message}`);
      throw error;
    }
  });
  const sceneNames = new Set<string>();
  for (const scene of scenes) {
    if (sceneNames.has(scene.name)) {
      throw new ConfigError(`${label}.scenes 场景名重复：${scene.name}`);
    }
    sceneNames.add(scene.name);
  }
  validateAdapterScenes(type, scenes);

  const extracts = parseJointExtracts(obj.extracts, `${label}.extracts`, isBrowser);

  const apiRaw = obj.api === undefined ? rawSection(base.raw, 'api') : obj.api;
  const api = parseApi(apiRaw);
  const cliRaw = obj.cli === undefined ? rawSection(base.raw, 'cli') : obj.cli;
  const cli = parseCli(cliRaw);
  const libraryRaw = obj.library === undefined ? rawSection(base.raw, 'library') : obj.library;
  const library = parseLibrary(libraryRaw);
  const perfRaw = obj.perf === undefined ? rawSection(base.raw, 'perf') : obj.perf;
  const perf = parsePerf(perfRaw, type === 'perf');
  const embeddedRaw = obj.embedded === undefined ? rawSection(base.raw, 'embedded') : obj.embedded;
  const embedded = parseEmbedded(embeddedRaw, type === 'embedded');
  const gameRaw = obj.game === undefined
    ? (base.type === type ? rawSection(base.raw, 'game') : undefined)
    : obj.game;
  const game = parseGame(gameRaw, type);
  const engineRaw = obj.engine === undefined ? rawSection(base.raw, 'engine') : obj.engine;
  const engine = parseEngine(engineRaw);
  if (!isBrowser && game.probeChecks.length > 0) {
    throw new ConfigError(`${label}.game.probe_checks 仅 web / game2d / game3d 通道支持`);
  }

  const channelBaseRaw = optionalString(obj.base_url, `${label}.base_url`);
  let baseUrl: string;
  if (isBrowser) {
    baseUrl = channelBaseRaw ?? base.baseUrl;
    if (!baseUrl) throw new ConfigError(`${label} 的 ${type} 通道需要 base_url（通道或顶层）`);
    validatePageBaseUrl(baseUrl, `${label}.base_url`);
  } else if (type === 'api') {
    const inheritedApiBase = obj.api === undefined ? base.api.baseUrl : undefined;
    baseUrl = channelBaseRaw ?? api.baseUrl ?? inheritedApiBase ?? base.baseUrl ?? '';
    assertHttpUrl(baseUrl || undefined, `${label}.base_url`);
    if (baseUrl) api.baseUrl = baseUrl;
  } else if (type === 'perf') {
    baseUrl = channelBaseRaw ?? base.baseUrl;
    if (!baseUrl) throw new ConfigError(`${label} 的 perf 通道需要 base_url（通道或顶层）`);
    assertHttpUrl(baseUrl, `${label}.base_url`);
  } else {
    if (channelBaseRaw) {
      throw new ConfigError(`${label}.base_url 不适用于 ${type} 通道；请移除 base_url`);
    }
    baseUrl = '';
  }
  if (type === 'perf' && !perf.allowOnProduction && !isLocalUrl(baseUrl)) {
    throw new ConfigError(
      `${label} 的 perf base_url「${baseUrl}」不是本机地址；请设置 perf.allow_on_production: true 或改用本机地址`,
    );
  }
  if (type === 'perf') {
    for (const scene of scenes) {
      for (const [index, action] of scene.actions.entries()) {
        if (action.kind !== 'load') continue;
        if (perf.transport === 'http'
          && (action.message !== undefined || action.expectReply !== undefined)) {
          throw new ConfigError(
            `${label} 场景「${scene.name}」的动作 ${index + 1} 使用 message/expect_reply，但 perf.transport 不是 websocket/mqtt`,
          );
        }
        if (perf.transport === 'mqtt' && action.expectReply !== undefined) {
          throw new ConfigError(
            `${label} 场景「${scene.name}」的动作 ${index + 1} 在 MQTT 传输下不支持 expect_reply（QoS 1 回执由 qos 决定）`,
          );
        }
        if (perf.transport === 'grpc'
          && (action.message !== undefined || action.expectReply !== undefined)) {
          throw new ConfigError(
            `${label} 场景「${scene.name}」的动作 ${index + 1} 在 gRPC 传输下不支持 message/expect_reply（请求体由 perf.grpc.request 定义）`,
          );
        }
        if (perf.transport === 'http' && action.method === 'PUBLISH') {
          throw new ConfigError(
            `${label} 场景「${scene.name}」的动作 ${index + 1} 在 HTTP 传输下不支持 PUBLISH 方法`,
          );
        }
        if (perf.transport === 'websocket' && action.method !== undefined && action.method !== 'GET') {
          throw new ConfigError(
            `${label} 场景「${scene.name}」的动作 ${index + 1} 在 WebSocket 传输下只能使用 GET 握手`,
          );
        }
        if (perf.transport === 'mqtt' && action.method !== undefined && action.method !== 'PUBLISH') {
          throw new ConfigError(
            `${label} 场景「${scene.name}」的动作 ${index + 1} 在 MQTT 传输下只能使用 PUBLISH`,
          );
        }
        if (perf.transport === 'grpc' && action.method !== undefined && action.method !== 'POST') {
          throw new ConfigError(
            `${label} 场景「${scene.name}」的动作 ${index + 1} 在 gRPC 传输下只能使用 POST`,
          );
        }
      }
    }
  }

  if (type === 'library') {
    for (const scene of scenes) {
      for (const [index, action] of scene.actions.entries()) {
        if (action.kind === 'library_run' && !action.command && !library.testCommand) {
          throw new ConfigError(
            `${label} 场景「${scene.name}」的动作 ${index + 1} 是 library_run，但没有 command；请在动作中填写 command 或配置 library.test_command`,
          );
        }
      }
    }
  }
  if (type === 'embedded' && embedded.mode === 'log') {
    for (const scene of scenes) {
      const frameIndex = scene.actions.findIndex((action) => action.kind === 'frame');
      if (frameIndex >= 0) {
        throw new ConfigError(
          `${label} 场景「${scene.name}」的动作 ${frameIndex + 1} 是 frame，但 embedded.mode=log 不建立协议连接`,
        );
      }
    }
  }
  if (type === 'embedded') {
    for (const scene of scenes) {
      for (const [index, action] of scene.actions.entries()) {
        if ((action.kind === 'hil_power' || action.kind === 'hil_firmware') && embedded.mode !== 'hil') {
          throw new ConfigError(
            `${label} 场景「${scene.name}」的动作 ${index + 1} 是 ${action.kind}，仅 embedded.mode=hil 支持`,
          );
        }
      }
    }
  }
  if (type === 'api' && !baseUrl) {
    for (const scene of scenes) {
      for (const [index, action] of scene.actions.entries()) {
        if (action.kind === 'request' && !/^https?:\/\//i.test(action.url)) {
          throw new ConfigError(
            `${label} 场景「${scene.name}」的动作 ${index + 1} 使用相对 URL「${action.url}」，请配置通道 base_url 或 api.base_url`,
          );
        }
      }
    }
  }

  validateTemplateScenes(type, scenes);
  const config: Config = {
    project: base.project,
    profile: base.profile,
    type,
    baseUrl,
    startCommand: undefined,
    readyWaitMs: base.readyWaitMs,
    browser: base.browser,
    headless: base.headless,
    viewport: base.viewport,
    baseline: base.baseline,
    diff: base.diff,
    capture: base.capture,
    record: base.record,
    temporal: base.temporal,
    engine,
    game,
    api,
    cli,
    library,
    perf,
    embedded,
    desktop: base.desktop,
    security: base.security,
    gate: base.gate,
    vision: base.vision,
    critic: base.critic,
    explorer: parseExplorer(undefined, type),
    causal: parseCausal(undefined),
    joint: emptyJoint(),
    consensus: { enabled: false, onConflict: 'needs_review', groups: [] },
    spec: { enabled: false, dir: '.eyeguard/specs', keyEnv: 'EYEGUARD_SPEC_KEY' },
    reviewExceptions: {
      enabled: false,
      autoClose: true,
      path: '.eyeguard/review-exceptions.json',
      keyEnv: 'EYEGUARD_REVIEW_EXCEPTION_KEY',
    },
    scenes,
    configPath: base.configPath,
    configDir: base.configDir,
    raw: obj,
  };
  return { name, type, ...(baseUrl ? { baseUrl } : {}), scenes, extracts, config };
}

const TEMPLATE_PATTERN = /\{\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\}\}/g;

function collectTemplateNames(value: unknown, names: Set<string>): void {
  if (typeof value === 'string') {
    for (const match of value.matchAll(TEMPLATE_PATTERN)) {
      if (match[1]) names.add(match[1]);
    }
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectTemplateNames(item, names);
    return;
  }
  if (isObject(value)) {
    for (const item of Object.values(value)) collectTemplateNames(item, names);
  }
}

function parseJoint(value: unknown, base: Config): JointConfig {
  if (value === undefined || value === null) return emptyJoint();
  const obj = asObject(value, 'joint');
  const enabled = obj.enabled === undefined ? false : asBool(obj.enabled, 'joint.enabled');
  if (!enabled) return emptyJoint();
  if (base.scenes.length > 0) {
    throw new ConfigError('joint.enabled=true 时顶层 scenes 必须为空；请把场景放到 joint.scenarios[].channels[].scenes');
  }
  const scenariosRaw = obj.scenarios;
  if (!Array.isArray(scenariosRaw) || scenariosRaw.length === 0) {
    throw new ConfigError('joint.scenarios 必须是非空数组');
  }

  const scenarioNames = new Set<string>();
  const sceneNames = new Set<string>();
  const sceneDirs = new Map<string, string>();
  const scenarios: JointScenarioConfig[] = [];
  for (const [scenarioIndex, item] of scenariosRaw.entries()) {
    const label = `joint.scenarios[${scenarioIndex}]`;
    const scenarioObj = asObject(item, label);
    const name = asString(scenarioObj.name, `${label}.name`);
    validateSceneName(name);
    if (scenarioNames.has(name)) throw new ConfigError(`联合场景名重复：${name}`);
    scenarioNames.add(name);

    const channelsRaw = scenarioObj.channels;
    if (!Array.isArray(channelsRaw) || channelsRaw.length < 2) {
      throw new ConfigError(`${label}.channels 至少需要两个通道（例如 api + web）`);
    }
    if (channelsRaw.length > 10) throw new ConfigError(`${label}.channels 最多 10 个通道`);
    const channels = channelsRaw.map((channel, channelIndex) =>
      buildJointChannelConfig(base, channel, scenarioIndex, channelIndex));
    const channelNames = new Set<string>();
    for (const channel of channels) {
      if (channelNames.has(channel.name)) {
        throw new ConfigError(`${label}.channels 通道名重复：${channel.name}`);
      }
      channelNames.add(channel.name);
    }
    if (new Set(channels.map((channel) => channel.type)).size < 2) {
      throw new ConfigError(`${label}.channels 至少需要两种不同适配器类型；同类型多通道请直接合并场景`);
    }

    const checksRaw = scenarioObj.checks;
    if (!Array.isArray(checksRaw) || checksRaw.length === 0) {
      throw new ConfigError(`${label}.checks 至少需要一个跨通道检查，用表达式验证通道之间的联动`);
    }
    const checks = checksRaw.map((check, checkIndex) => {
      let parsed: CheckConfig;
      try {
        parsed = parseCheck(check, checkIndex);
      } catch (error) {
        if (error instanceof ConfigError) throw new ConfigError(`${label}：${error.message}`);
        throw error;
      }
      if (parsed.type !== 'deterministic' && parsed.type !== 'protocol' && parsed.type !== 'metric') {
        throw new ConfigError(
          `${label}.checks[${checkIndex}].type 只支持 deterministic / protocol / metric（联合检查必须可自动求值）`,
        );
      }
      if (!parsed.expr) {
        throw new ConfigError(`${label}.checks[${checkIndex}] 必须提供 expr 表达式`);
      }
      return parsed;
    });

    const available = new Set<string>();
    for (const channel of channels) {
      for (const scene of channel.scenes) {
        if (sceneNames.has(scene.name)) {
          throw new ConfigError(`场景名「${scene.name}」在联合场景中重复；所有通道的场景名必须全局唯一`);
        }
        sceneNames.add(scene.name);
        const sceneDir = sceneDirectoryKey(scene.name);
        const existingDir = sceneDirs.get(sceneDir);
        if (existingDir !== undefined) {
          throw new ConfigError(
            `场景名「${scene.name}」与「${existingDir}」规范化后都指向目录「${sceneDir}」，会导致产物互相覆盖；请改名`,
          );
        }
        sceneDirs.set(sceneDir, scene.name);
        const used = new Set<string>();
        collectTemplateNames(scene, used);
        for (const variable of used) {
          if (!available.has(variable)) {
            throw new ConfigError(
              `${label} 通道「${channel.name}」场景「${scene.name}」引用了未定义的变量 {{${variable}}}；变量必须来自前面通道的 extracts`,
            );
          }
        }
      }
      for (const extract of channel.extracts) {
        if (available.has(extract.name)) {
          throw new ConfigError(`${label} 变量「${extract.name}」重复；同一联合场景内变量名必须唯一`);
        }
        available.add(extract.name);
      }
    }

    scenarios.push({ name, channels, checks });
  }
  if (!scenarios.some((scenario) =>
    scenario.channels.some((channel) => channel.type === base.type))) {
    throw new ConfigError(
      `joint.scenarios 中至少有一个场景必须包含顶层 type「${base.type}」的通道；顶层 type 决定主适配器与报告口径`,
    );
  }
  return { enabled: true, scenarios };
}

export async function loadConfig(configPathInput: string): Promise<Config> {
  const configPath = path.resolve(configPathInput);
  const configDir = path.dirname(configPath);
  let text: string;
  try {
    text = await readFile(configPath, 'utf8');
  } catch {
    throw new ConfigError(`找不到配置文件：${configPath}`);
  }

  let raw: unknown;
  try {
    raw = parseYaml(text);
  } catch (error) {
    throw new ConfigError(`YAML 解析失败：${(error as Error).message}`);
  }
  if (!isObject(raw)) throw new ConfigError('配置文件根节点必须是对象');

  const project = asString(raw.project, 'project');
  const profileRaw = optionalString(raw.profile, 'profile') ?? 'standard';
  if (profileRaw !== 'standard' && profileRaw !== 'release') throw new ConfigError('profile 只支持 standard / release');
  const profile = profileRaw as GateProfile;
  const type = projectTypeFromString(optionalString(raw.type, 'type') ?? 'web', 'type');
  const jointRequested = isObject(raw.joint) && raw.joint.enabled === true;
  const adapterRaw = optionalString(raw.adapter, 'adapter');
  if (adapterRaw && TYPE_ALIASES[adapterRaw.toLowerCase()] !== type) {
    throw new ConfigError(`adapter「${adapterRaw}」与 type「${type}」不一致；省略 adapter 时按 type 自动路由`);
  }
  const isBrowser = BROWSER_TYPES.includes(type);

  const baseUrlRaw = optionalString(raw.base_url, 'base_url');
  let baseUrl: string;
  if (isBrowser) {
    if (!baseUrlRaw) throw new ConfigError(`type: ${type} 时必须提供 base_url`);
    baseUrl = baseUrlRaw;
    try {
      const parsed = new URL(baseUrl);
      if (!['http:', 'https:', 'file:'].includes(parsed.protocol)) throw new Error('protocol');
    } catch {
      throw new ConfigError('base_url 必须是合法的 http(s) 或 file URL');
    }
  } else if (type === 'api' || type === 'perf') {
    if (type === 'perf' && !baseUrlRaw) {
      throw new ConfigError('type: perf 时必须提供 base_url（压测目标的根地址）');
    }
    baseUrl = baseUrlRaw ?? '';
    assertHttpUrl(baseUrlRaw, 'base_url');
  } else {
    if (baseUrlRaw) {
      const hints: Partial<Record<ProjectType, string>> = {
        desktop: '请通过 start_command 启动应用并在 desktop.window_title 中匹配窗口',
        cli: '命令请在 exec 动作中指定',
        library: '测试命令请在 library_run 动作中指定',
        embedded: '仿真地址请在 embedded.host / embedded.port 中配置',
      };
      throw new ConfigError(
        `type: ${type} 不使用 base_url；${hints[type] ?? '请移除 base_url'}`,
      );
    }
    baseUrl = '';
  }

  const explorer = parseExplorer(raw.explorer, type);
  const causal = parseCausal(raw.causal);
  if (jointRequested) {
    if (Array.isArray(raw.scenes) && raw.scenes.length > 0) {
      throw new ConfigError('joint.enabled=true 时顶层 scenes 必须为空；请把场景放到 joint.scenarios[].channels[].scenes');
    }
    if (explorer.enabled) {
      throw new ConfigError('联合场景不支持 explorer；请移除 explorer.enabled=true 或单独运行 explore');
    }
    if (isObject(raw.vision) && raw.vision.enabled === true) {
      throw new ConfigError('联合场景暂不支持视觉投票；请将 vision.enabled 设为 false');
    }
    if (isObject(raw.critic) && raw.critic.enabled === true) {
      throw new ConfigError('联合场景暂不支持界面评审；请将 critic.enabled 设为 false');
    }
    if (isObject(raw.record) && raw.record.video === true) {
      throw new ConfigError('联合场景暂不支持录屏；请将 record.video 设为 false');
    }
  }
  if (type !== 'web') {
    const unsupported: string[] = [];
    if (explorer.enabled && type !== 'desktop') {
      throw new ConfigError('自主探索目前支持 web 与 desktop 适配器；游戏/库/嵌入式探索在后续阶段提供');
    }
    if (raw.vision !== undefined && isObject(raw.vision) && raw.vision.enabled === true) {
      unsupported.push('vision');
    }
    if (raw.critic !== undefined && isObject(raw.critic) && raw.critic.enabled === true) {
      unsupported.push('critic');
    }
    if (raw.record !== undefined && isObject(raw.record) && raw.record.video === true) {
      unsupported.push('record.video');
    }
    const allowed = isBrowser || type === 'desktop' ? ['record.video'] : [];
    if (type === 'desktop') allowed.push('vision', 'critic');
    const blocked = unsupported.filter((item) => !allowed.includes(item));
    if (blocked.length > 0) {
      throw new ConfigError(
        `${blocked.join('、')} 不支持当前适配器（type: ${type}）；请移除相关配置`,
      );
    }
    if (type === 'cli' && typeof raw.start_command === 'string' && raw.start_command.trim() !== '') {
      throw new ConfigError('type: cli 不支持 start_command；请在 exec 动作中启动或管理进程');
    }
  }
  if (explorer.chaos.enabled && !explorer.chaos.allowOnProduction && !isLocalUrl(baseUrl)) {
    throw new ConfigError(
      `base_url「${baseUrl}」不是本机地址；混沌探索默认禁止在非本地环境运行，确需运行时设置 explorer.chaos.allow_on_production: true`,
    );
  }
  const scenesRaw = raw.scenes === undefined ? [] : raw.scenes;
  if (!Array.isArray(scenesRaw)) {
    throw new ConfigError('scenes 必须是数组');
  }
  if (scenesRaw.length === 0 && !explorer.enabled && !jointRequested) {
    throw new ConfigError('scenes 必须是非空数组（未启用 explorer 或 joint 时）');
  }
  const scenes = scenesRaw.map((item, i) => parseScene(item, i));
  const names = new Set<string>();
  const sceneDirs = new Map<string, string>();
  for (const scene of scenes) {
    if (names.has(scene.name)) throw new ConfigError(`场景名重复：${scene.name}`);
    names.add(scene.name);
    const dir = sceneDirectoryKey(scene.name);
    const existing = sceneDirs.get(dir);
    if (existing !== undefined) {
      throw new ConfigError(
        `场景名「${scene.name}」与「${existing}」规范化后都指向目录「${dir}」，会导致截图/基线/产物互相覆盖；请改名`,
      );
    }
    sceneDirs.set(dir, scene.name);
  }
  validateAdapterScenes(type, scenes);

  const api = parseApi(raw.api);
  const cli = parseCli(raw.cli);
  const library = parseLibrary(raw.library);
  const perf = parsePerf(raw.perf, type === 'perf');
  const embedded = parseEmbedded(raw.embedded, type === 'embedded');
  const desktop = parseDesktop(raw.desktop, type === 'desktop');
  const game = parseGame(raw.game, type);
  if (!isBrowser && game.probeChecks.length > 0) {
    throw new ConfigError('game.probe_checks 仅 web / game2d / game3d 适配器支持（当前项目不是游戏页面）');
  }
  const vlmTraversals = scenes.filter(
    (scene) => scene.actions.some((action) => action.kind === 'traverse' && action.mode === 'vlm'),
  );
  if (vlmTraversals.length > 0) {
    if (type !== 'game3d') {
      throw new ConfigError('traverse.mode=vlm 仅 game3d 适配器支持');
    }
    if (!game.traversal.vlm.enabled) {
      throw new ConfigError('traverse.mode=vlm 需要设置 game.traversal.vlm.enabled=true 并配置 provider');
    }
  }
  if (type === 'perf' && !perf.allowOnProduction && !isLocalUrl(baseUrl)) {
    throw new ConfigError(
      `perf base_url「${baseUrl}」不是本机地址；性能压测默认禁止指向非本地环境，确需运行时设置 perf.allow_on_production: true`,
    );
  }
  if (type === 'perf') {
    for (const scene of scenes) {
      for (const [index, action] of scene.actions.entries()) {
        if (action.kind !== 'load') continue;
        if (perf.transport === 'http'
          && (action.message !== undefined || action.expectReply !== undefined)) {
          throw new ConfigError(
            `场景「${scene.name}」的动作 ${index + 1} 使用 message/expect_reply，但 perf.transport 不是 websocket/mqtt`,
          );
        }
        if (perf.transport === 'mqtt' && action.expectReply !== undefined) {
          throw new ConfigError(
            `场景「${scene.name}」的动作 ${index + 1} 在 MQTT 传输下不支持 expect_reply（QoS 1 回执由 qos 决定）`,
          );
        }
        if (perf.transport === 'grpc'
          && (action.message !== undefined || action.expectReply !== undefined)) {
          throw new ConfigError(
            `场景「${scene.name}」的动作 ${index + 1} 在 gRPC 传输下不支持 message/expect_reply（请求体由 perf.grpc.request 定义）`,
          );
        }
        if (perf.transport === 'http' && action.method === 'PUBLISH') {
          throw new ConfigError(
            `场景「${scene.name}」的动作 ${index + 1} 在 HTTP 传输下不支持 PUBLISH 方法`,
          );
        }
        if (perf.transport === 'websocket' && action.method !== undefined && action.method !== 'GET') {
          throw new ConfigError(
            `场景「${scene.name}」的动作 ${index + 1} 在 WebSocket 传输下只能使用 GET 握手`,
          );
        }
        if (perf.transport === 'mqtt' && action.method !== undefined && action.method !== 'PUBLISH') {
          throw new ConfigError(
            `场景「${scene.name}」的动作 ${index + 1} 在 MQTT 传输下只能使用 PUBLISH`,
          );
        }
        if (perf.transport === 'grpc' && action.method !== undefined && action.method !== 'POST') {
          throw new ConfigError(
            `场景「${scene.name}」的动作 ${index + 1} 在 gRPC 传输下只能使用 POST`,
          );
        }
      }
    }
  }
  if (type === 'library') {
    for (const scene of scenes) {
      for (const [index, action] of scene.actions.entries()) {
        if (action.kind === 'library_run' && !action.command && !library.testCommand) {
          throw new ConfigError(
            `场景「${scene.name}」的动作 ${index + 1} 是 library_run，但没有 command；请在动作中填写 command 或配置 library.test_command`,
          );
        }
      }
    }
  }
  if (type === 'embedded' && embedded.mode === 'log') {
    for (const scene of scenes) {
      const frameIndex = scene.actions.findIndex((action) => action.kind === 'frame');
      if (frameIndex >= 0) {
        throw new ConfigError(
          `场景「${scene.name}」的动作 ${frameIndex + 1} 是 frame，但 embedded.mode=log 不建立协议连接；请改用 simulation 或 hil 模式`,
        );
      }
    }
  }
  if (type === 'embedded') {
    for (const scene of scenes) {
      for (const [index, action] of scene.actions.entries()) {
        if ((action.kind === 'hil_power' || action.kind === 'hil_firmware')
          && embedded.mode !== 'hil') {
          throw new ConfigError(
            `场景「${scene.name}」的动作 ${index + 1} 是 ${action.kind}，仅 embedded.mode=hil 支持`,
          );
        }
      }
    }
  }
  if (type === 'api' && !baseUrl && !api.baseUrl) {
    for (const scene of scenes) {
      for (const [index, action] of scene.actions.entries()) {
        if (action.kind === 'request' && !/^https?:\/\//i.test(action.url)) {
          throw new ConfigError(
            `场景「${scene.name}」的动作 ${index + 1} 使用相对 URL「${action.url}」，请配置 base_url 或 api.base_url`,
          );
        }
      }
    }
  }

  const browser = optionalString(raw.browser, 'browser') ?? 'msedge';
  if (browser !== 'msedge' && browser !== 'chromium') {
    throw new ConfigError('browser 只支持 msedge 或 chromium');
  }
  const vision = parseVision(raw.vision);
  const critic = parseCritic(raw.critic, vision.providers);
  const consensus = parseConsensus(raw.consensus, names, jointRequested);
  const spec = parseSpec(raw.spec);
  const reviewExceptions = parseReviewExceptions(raw.review_exceptions);
  const jointScenes = jointRequested && isObject(raw.joint) && Array.isArray(raw.joint.scenarios)
    ? raw.joint.scenarios
    : [];
  const releaseSceneNames = jointScenes.length > 0
    ? jointScenes.flatMap((scenario) => isObject(scenario) && Array.isArray(scenario.channels)
      ? scenario.channels.flatMap((channel) => isObject(channel) && Array.isArray(channel.scenes)
        ? channel.scenes.map((scene) => isObject(scene) && typeof scene.name === 'string' ? scene.name : '').filter(Boolean)
        : [])
      : [])
    : scenes.map((scene) => scene.name);

  const config: Config = {
    project,
    profile,
    type,
    baseUrl,
    startCommand: optionalString(raw.start_command, 'start_command'),
    readyWaitMs: raw.ready_wait_ms === undefined ? 5000 : asInt(raw.ready_wait_ms, 'ready_wait_ms', 0, 600000),
    browser,
    headless: raw.headless === undefined ? true : asBool(raw.headless, 'headless'),
    viewport: parseViewport(raw.viewport),
    baseline: parseBaseline(raw.baseline),
    diff: parseDiff(raw.diff),
    capture: parseCapture(raw.capture),
    record: parseRecord(raw.record),
    temporal: parseTemporal(raw.temporal),
    engine: parseEngine(raw.engine),
    game,
    api,
    cli,
    library,
    perf,
    embedded,
    desktop,
    security: parseSecurity(raw.security, profile),
    gate: parseGate(raw.gate, profile, releaseSceneNames),
    vision,
    critic,
    explorer,
    causal,
    joint: emptyJoint(),
    consensus,
    spec,
    reviewExceptions,
    scenes,
    configPath,
    configDir,
    raw,
  };
  config.joint = parseJoint(raw.joint, config);
  return config;
}

export const CONFIG_TEMPLATE = `# 火眼 EyeGuard 配置（统一门禁内核 + Web/API/CLI/Desktop/游戏/库/性能/嵌入式适配器）
# 运行：eyeguard run <project> --config <本文件>
# 探索：eyeguard explore <project> --config <本文件> --budget 10m --max-steps 30
# 混沌：eyeguard explore <project> --config <本文件> --chaos
# 适配器：eyeguard adapters 查看能力、可靠性与人工介入点
project: my-project
profile: standard           # standard 保持辅助审查默认；release 强制安全、覆盖与零风险预算
type: web                # web | api | cli | desktop | game2d（game-2d）| game3d（game-3d）| library | perf | embedded
base_url: http://127.0.0.1:5173
# start_command: npm run dev
ready_wait_ms: 5000
browser: msedge          # msedge（复用本机 Edge，无需下载）或 chromium
headless: true
viewport:
  width: 1280
  height: 720

baseline:
  dir: .eyeguard/baselines
  require_approval: true
  drift_alert_runs: 3

diff:
  pixel_threshold: 0.001      # 差异像素占比超过此值 -> 需复核（0.001 = 0.1%）
  pixelmatch_threshold: 0.1   # 单像素颜色容忍度
  ignore_regions: []          # 例：{ x: 0, y: 0, width: 200, height: 40, name: 动态区 }

capture:
  console_errors: true
  network_failures: true
  ignore_network_patterns: [] # 例："favicon\\\\.ico"
  full_page: false
  stabilize: true             # 截图前禁用动画、等待字体
  timeout_ms: 15000

record:
  video: false                # 场景录屏（WebM）；需 ffmpeg（Playwright 自带或系统 PATH）
  keyframes: 3                # 每个场景从录屏均匀抽取的关键帧数量（0 = 不抽）
  # ffmpeg_path: C:\\ffmpeg\\bin\\ffmpeg.exe
  desktop:                    # 桌面录屏参数（P5-7）
    interval_ms: 66           # 采集间隔（16~2000ms；66≈15fps，实际受窗口大小/机器负载影响）
    max_frames: 1800          # 最大帧数（2~36000；超出保留视频并警告）
    max_duration_ms: 120000   # 最长录制时长（1000~1800000ms；超出保留视频并警告）

temporal:
  frame_count: 8              # frames 动作默认采样帧数（2~10；P5-5 起 4→8）
  interval_ms: 150            # frames 动作默认采样间隔（P5-5 起 250→150，默认覆盖约 1 秒）
  change_threshold: 0.45      # 相邻帧整屏变化像素占比超过此值记为突变；低于此值但 4x4 单区 >=50% 记局部突变
  vlm_advisory: false         # 时序异常拼图交给视觉模型做观察建议（默认关闭；仅参考，不改判定/投票/退出码）
  timeline:                   # timeline 动作的块级时序检测参数（微闪/抖动/卡顿）
    mode: raf                 # raf | step | screencast（screencast 走 CDP 合成器帧）
    fps: 60                   # 24~240
    duration_ms: 3000         # 200~120000
    block_cols: 10            # 采样网格列数（2~64）
    block_rows: 6             # 采样网格行数（2~64）
    selector: canvas          # 被采样的画布元素
    region: { x: 0, y: 0, w: 1, h: 1 }  # 画布内归一化区域
    channels: luma            # luma 只采亮度 | luma_chroma 追加 Cb/Cr 色度（检测等亮度色闪）
    max_width: 960            # screencast 截帧宽度上限（320~1920，按视口宽取小；越大解码成本越高）
    flicker_min_hz: 3         # 闪烁频率下限
    flicker_max_hz: 50        # 闪烁频率上限
    flicker_min_amplitude: 4  # 块亮度峰峰值下限（0~255）
    flicker_min_cycles: 2     # 至少几个明暗循环才算闪烁
    jitter_std: 4             # 非周期亮度抖动的标准差下限
    motion_filter: true       # 过滤全局同向变化与运动传播候选（false 回退原行为）
    adaptive_threshold: false # 噪声自适应门限：按运行内噪声底抬高有效幅度/抖动门限（k=3，只看升不看降）
    sub_block: false          # 亚块灵敏度：追加 2× 子网格块内 min/max，抓块均值稳定的局部闪烁（raf/step 页面采样 / screencast 解码同口径）
    sub_block_min_amplitude: 8 # 子块极值时序峰峰值下限（0~255，独立于块门限）
    drift_min_delta: 10       # 1 秒窗内累计亮度变化下限（≥此值判缓慢漂移，声明检出线 12/秒）
    drift_min_r2: 0.6         # 漂移线性拟合 R² 下限（单调性门槛）
    drift_scope: local        # local 只报局部漂移（全局慢变按场景过渡过滤）| all 全局也报

security:                     # 默认关闭；扫描通过不代表没有漏洞
  enabled: false
  mode: audit                 # audit 至少需复核；enforce 可对阻断级发现直接阻断
  fail_closed: true           # enforce 下扫描错误或必需扫描缺失即阻断
  block_severities: [critical, high]
  review_severities: [medium]
  required_scanners: [secrets, sast, dependencies, sbom, licenses]
  exceptions_path: .eyeguard/security-exceptions.json
  redact_evidence: true
  sandbox:
    mode: docker              # docker | podman | host；host 必须显式授权
    image: node:24-alpine@sha256:116b800c3754b440ee0aa3ed2f20f5bf3d99a554bfd9adeea09ea8017f6e85f5
    allow_host_execution: false
    network: none
    memory_mb: 1024
    cpus: 1
    pids_limit: 128
    user: "65534:65534"
  authorization:             # DAST/模糊测试必须显式授权，仅允许列名主机
    enabled: false
    reference:               # 例：变更单号或测试授权编号，不要写密钥
    allowed_hosts: [127.0.0.1]
    allow_production: false
    max_requests: 200
    rate_per_second: 5
  dast:
    enabled: false
    active: false            # 主动 canary 测试；开启前确认目标可写操作安全
    protected_paths: []
    identities: []
    objects: []
    fuzz:
      enabled: false
      method: POST
      path: /
      max_requests: 40

engine:                       # 引擎探针：游戏必须有探针，Web 页面可不配
  kind: custom                # unity/unreal/godot/cocos/three/phaser/pixi/custom；可用 eyeguard engines 查看桥包
  # probe_expr: "window.__EYEGUARD_PROBE__"        # 页面内取快照（对象或返回对象的函数）
  # probe_endpoint: http://127.0.0.1:5203/probe    # 原生引擎 HTTP 探针（二选一，端点优先；unreal 仅支持端点）
  probe_timeout_ms: 2000

game:
  dimension: 2d               # game3d 固定为 3d；其余类型为 2d
  probe_checks: []            # 全局探针断言，如 "player.visible === true"
  traversal:                  # 2D 瓦片游历 / 3D 导航网格游历
    step_timeout_ms: 1200     # 每次移动后等待角色到达的时间（3D 默认 4000）
    keys: { up: ArrowUp, down: ArrowDown, left: ArrowLeft, right: ArrowRight }
                              # 3D 默认 KeyW/KeyS/KeyA/KeyD；up=-z、down=+z、left=-x、right=+x
    # navmesh:                # 仅 3D：探针需暴露 navmesh.nodes 与 navmesh.edges
    #   corridor_width: 1.5   # 导航网格通道宽度（偏离检测阈值）
    #   arrive_radius: 0.35   # 到达节点的距离容差
    #   fall_threshold: 2     # 低于地面多少判定掉出地图
    script_paths: []          # 2D 例：{ name: main-route, waypoints: [[1,1],[5,1],[5,4]] }
                              # 3D 例：{ name: main-route, nodes: [spawn, hall, far] }

# 桌面适配器（type: desktop）：
# desktop:
#   window_title: "记事本"      # 窗口标题正则；与 process_name 至少一项
#   process_name: notepad       # 进程名（不含 .exe），用于崩溃与响应检测
#   logs: [demo.log]            # 相对配置文件目录的日志文件，供 logText()/logHasError() 断言
#   timeout_ms: 8000            # 等待窗口出现的超时
#   retries: 1                  # 助手尝试次数（0-3）；只读动作总是可重试，点击/输入仅在窗口或控件未找到时重试
#   retry_backoff_ms: 400       # 两次尝试之间的等待（0-5000）
#   control_timeout_ms: 2000    # 等待控件出现的时间（200-15000），用于晚加载的控件

# 库适配器（type: library）：
# library:
#   test_command: npm test
#   report_path: report.json    # 相对 cwd 的 JSON 报告；缺失/非法 JSON 自动判失败
#   cwd: .
#   env: {}
#   timeout_ms: 120000
#   安全容器下 /workspace 只读：命令必须把报告写到 $EYEGUARD_LIBRARY_REPORT_PATH（/output/...）

# 性能适配器（type: perf）：
# perf:
#   isolated: true              # 必须显式标记隔离环境，否则结论最高只到需复核
#   transport: http             # http（默认）| websocket | mqtt | grpc
#   duration_ms: 5000
#   concurrency: 5
#   warmup_ms: 500
#   method: GET                 # websocket=GET、mqtt=PUBLISH、grpc=POST，其余走 HTTP 方法
#   path: /
#   headers: {}
#   metrics_path: /metrics      # 可选：压测后读取 JSON 指标端点（走 http(s)）
#   max_samples: 2000
#   allow_on_production: false  # 非本机 base_url 默认拒绝压测
#   websocket:                  # 仅 transport: websocket；配置在其他传输下会被拒绝
#     message: '{"ping":1}'     # 可选：握手后发送一条文本消息
#     expect_reply: true        # 默认：有 message 时为 true，否则 false（只测握手）
#     reply_timeout_ms: 3000    # 等待首条回复的超时，默认同 timeout_ms
#   mqtt:                       # 仅 transport: mqtt；每条采样独立 CONNECT→PUBLISH→DISCONNECT
#     topic: eyeguard/load
#     message: ping
#     qos: 0                    # 0（不等回执）| 1（等待 PUBACK）
#     client_id_prefix: eyeguard
#     # username / password / port / tls
#   grpc:                       # 仅 transport: grpc；需要本地 .proto，单连接一元调用
#     proto: hello.proto        # 相对配置文件目录
#     service: demo.Greeter     # 完整服务名
#     method: SayHello          # 方法名（不支持流式）
#     request: { name: eyeguard }
#     # port / tls / authority
#   baseline:                   # 可选：性能基线治理，默认关闭
#     enabled: false            # true 时缺基线/回退/环境不一致会降到需复核
#     tolerance_pct: 20         # p95/p99 允许上浮百分比
#     min_delta_ms: 10          # 允许的小幅波动（同时满足超容差才判回退）

# 嵌入式适配器（type: embedded）：
# embedded:
#   mode: simulation            # simulation（TCP/串口桥接仿真）| hil（硬件在环）| log（纯日志，只进需复核）
#   transport: tcp              # tcp | serial（serial 需 embedded.serial 桥接进程）
#   host: 127.0.0.1
#   port: 5300
#   # transport: serial 时改为：
#   # serial:
#   #   bridge_command: node
#   #   bridge_args: [serial-bridge.mjs]
#   #   device: COM3            # 仅作为环境变量传给桥接进程，EyeGuard 不直接打开串口
#   #   baud_rate: 115200
#   timeout_ms: 1500
#   logs: [device.log]          # 可选：设备日志，供 logText 断言
#   max_log_bytes: 262144
#   hil:                        # mode: hil 时必填；夹具提供 POST /power 与 POST /firmware
#     control_url: http://127.0.0.1:5212
#     token: my-token           # 可选：Bearer Token
#     timeout_ms: 15000

gate:
  allow_unknown: false        # 视觉引擎未执行等无法评估的 unknown：false 阻断，true 降为需复核
  require_all_checks_compiled: true
  # 风险预算省略 = 不熔断；显式写 0 表示零容忍
  # risk_budget:
  #   max_deterministic_failures: 0
  #   max_unknown: 0
  #   max_visual_conflicts: 0
  #   max_cost_usd: 0.5         # 模型成本上限；超限或存在未计价调用时直接阻断
  coverage: {}                # required_scenes / required_check_types / required_states

vision:
  enabled: false              # 设为 true 时必须配置至少两个 provider
  only_on_diff: true          # 仅当像素差异超阈值或多模型无基线时调用视觉模型
  require_agreement: true     # 多模型必须一致；失败/冲突进需复核
  cache:
    enabled: true
    max_entries: 1000         # 缓存目录最多保留的条目数，超出按最久未修改清理
    dir: .eyeguard/cache/vision
  providers: []
  # providers:
  #   - name: provider-a
  #     kind: openai-compatible
  #     model: openai/gpt-4o-mini
  #     base_url: https://openrouter.ai/api/v1
  #     api_key_env: OPENROUTER_API_KEY
  #     timeout_ms: 60000
  #     max_tokens: 1200
  #     temperature: 0
  #   - name: provider-b
  #     kind: openai-compatible
  #     model: your-second-vision-model
  #     base_url: https://your-endpoint/v1
  #     api_key_env: VISION_API_KEY_B

critic:
  enabled: false              # 界面评审；最多只把场景升级为需复核，不阻断
  providers: []               # 省略 = 使用 vision.providers 全部；至少两个
  require_agreement: true     # 可用模型不足两个时只算规则层
  design_rules:
    contrast_min: 4.5         # WCAG AA 对比度下限
    min_spacing_px: 8         # 相邻交互元素最小间距
    disallow_overlap: true
    disallow_overflow: true

consensus:
  enabled: false              # 多检测器共识（OPT-L2-4）；默认关闭，不改变既有判定
  on_conflict: needs_review   # 检测器结论冲突：needs_review（默认）或 blocked
  groups: []
  # groups:
  #   - id: checkout-total
  #     description: 购物车总额展示与计算
  #     detectors:            # 2~8 个检测器；跨检测器投票至少两个
  #       - scene: checkout
  #         check: c2         # 场景检查项 id（c1..cN = checks 顺序，a1.. = assert 动作，tpl-* = 模板）
  #       - scene: checkout
  #         critic: true      # 该场景的界面评审结论
  #       - security: semantics.eval   # 安全发现的 ruleId 或 fingerprint（运行级）
  # 语义：全部检测器通过才算通过；任一失败即失败；缺证据/未知不通过，绝不多数表决放行

spec:
  enabled: false              # L3-3 验证规则一次性审批；默认关闭，不改变既有判定
  dir: .eyeguard/specs        # 相对配置目录；存放审批快照、审批日志与本地签名密钥
  key_env: EYEGUARD_SPEC_KEY  # 环境变量名；未设置（或少于 32 字节）时自动生成本地密钥文件

review_exceptions:
  enabled: false              # L3-4 签名例外；默认关闭，不改变既有判定
  auto_close: true            # 覆盖某复核单元全部 needs_review 原因时自动改为可发布
  path: .eyeguard/review-exceptions.json
  key_env: EYEGUARD_REVIEW_EXCEPTION_KEY

explorer:
  enabled: false              # 开启后可以不写 scenes，直接用 eyeguard explore
  goal: 探索页面主要交互，发现死按钮、交互异常与界面缺陷
  strategy: state-machine
  allow_combinations: true    # 启用 Composer 组合动作（快速重复、开合切换）；默认关闭
  record_video: false         # 探索过程录屏（WebM）；需 ffmpeg
  settle_ms: 600              # 每步动作后的稳定等待
  max_elements: 40            # 每次快照最多喂给决策模型的元素数
  verify_repro: true          # 发现异常后在新页面重放并贪心最小化步骤
  invariant_checks:
    - no_horizontal_overflow  # 页面不出现横向溢出
    # - "expr:document.querySelectorAll('img').length === [...document.images].filter(i => i.complete).length"
  budget:
    max_steps: 30
    max_minutes: 10
    max_tokens: 200000
  chaos:                      # 混沌探索，默认关闭；需 explorer.provider
    enabled: false
    strategies:               # mutation / chaos_mode / seam_probe / llm_hypothesis
      - mutation
      - chaos_mode
      - seam_probe
      - llm_hypothesis
    max_hypotheses: 2
    allow_on_production: false # 非本机 base_url 默认拒绝运行混沌探索
    budget:
      max_steps: 20
      max_minutes: 3
      max_tokens: 60000
  strategy_migration:         # 跨项目探索策略迁移（P3-G），默认关闭；档案总是自动记录
    enabled: false
    max_sources: 3            # 最多参考多少个其它项目的档案（1~5）
    max_hints: 6              # 最多注入多少条迁移提示（0~10）
  # provider:                 # 决策模型（OpenAI 兼容，需具备视觉能力）
  #   name: explorer-planner
  #   kind: openai-compatible
  #   model: openai/gpt-4o-mini
  #   base_url: https://openrouter.ai/api/v1
  #   api_key_env: OPENROUTER_API_KEY
  #   timeout_ms: 60000
  #   max_tokens: 1200
  #   temperature: 0

causal:                        # 跨系统因果假设（P3-C），默认关闭
  enabled: false
  max_hypotheses: 5            # 每次运行最多保留的假设数
  max_evidence: 60             # 喂给模型的证据条目上限
  # provider:                 # 因果假设模型（OpenAI 兼容；与 explorer.provider 独立）
  #   name: causal-hypothesis
  #   kind: openai-compatible
  #   model: openai/gpt-4o-mini
  #   base_url: https://openrouter.ai/api/v1
  #   api_key_env: OPENROUTER_API_KEY
  #   timeout_ms: 60000
  #   max_tokens: 1200
  #   temperature: 0

scenes:
  - name: home
    actions:
      - goto: /
      - wait_ms: 800
      - screenshot: home
      # - frames:             # 连续采样做帧间异常检测（配合 temporal 配置）
      #     count: 4
      #     interval_ms: 250
      # - timeline: { duration_ms: 3000, fps: 120, mode: step }  # 块级微闪/抖动/卡顿检测
      # - timeline: { duration_ms: 3000, mode: screencast }      # CDP 合成器帧采样（Web 通用）
      # - probe: player-state # 采集引擎探针快照（游戏场景）
      # - traverse:           # 2D 瓦片网格游历
      #     mode: path
      #     path: main-route
      # - library_run: npm test
      # - load: { path: /, duration_ms: 3000, concurrency: 4 }
      # - frame: { send_json: { cmd: ping }, expect_json: { ok: true }, expect_within_ms: 500 }
      # - hil_power: { off_ms: 300, wait_ready_ms: 5000, frame: { send: '{"cmd":"ping"}', expect_json: { ok: true } } }
      # - hil_firmware: { action: rollback, version: "0.9.0", frame: { send: '{"cmd":"version"}' } }
    checks:
      - type: deterministic
        expr: "document.querySelector('h1') !== null"
        description: "页面存在主标题"
      # - type: probe         # 对最近一次探针快照求值
      #   expr: "player.visible === true"
      #   description: "角色精灵可见"
      - type: deterministic
        text: "无控制台 error"
      - type: deterministic
        text: "无资源 404"
      - type: subjective
        text: "首页美观"
      # - type: vision        # 需配置 vision.enabled 与 vision.providers；无提供方时按未知项处理
      #   text: "主按钮完整可见，没有重叠或溢出"
`;

export function configTemplateForProfile(profile: GateProfile): string {
  if (profile !== 'release') return CONFIG_TEMPLATE;
  const externalBlock = stringifyYaml({ external_scanners: RELEASE_EXTERNAL_SCANNER_PRESETS })
    .trimEnd()
    .split('\n')
    .map((line) => `  ${line}`)
    .join('\n');
  return CONFIG_TEMPLATE
    .replace('profile: standard           # standard 保持辅助审查默认；release 强制安全、覆盖与零风险预算',
      'profile: release             # 强制 enforce、fail-closed、全部场景覆盖、零风险预算与容器外置扫描')
    .replace('security:                     # 默认关闭；扫描通过不代表没有漏洞\n  enabled: false\n  mode: audit                 # audit 至少需复核；enforce 可对阻断级发现直接阻断',
      'security:                     # 发布预设：扫描通过不代表没有漏洞\n  enabled: true\n  mode: enforce               # 阻断级发现、扫描错误和必需扫描缺失直接阻断')
    .replace('  required_scanners: [secrets, sast, dependencies, sbom, licenses]',
      `  required_scanners: [${RELEASE_REQUIRED_SCANNERS.join(', ')}]`)
    .replace('  exceptions_path: .eyeguard/security-exceptions.json',
      `${externalBlock}\n  exceptions_path: .eyeguard/security-exceptions.json`)
    .replace('    memory_mb: 1024\n    cpus: 1\n    pids_limit: 128',
      '    memory_mb: 2048\n    cpus: 2\n    pids_limit: 256')
    .replace('  # 风险预算省略 = 不熔断；显式写 0 表示零容忍\n  # risk_budget:\n  #   max_deterministic_failures: 0\n  #   max_unknown: 0\n  #   max_visual_conflicts: 0\n  #   max_cost_usd: 0.5         # 模型成本上限；超限或存在未计价调用时直接阻断\n  coverage: {}                # required_scenes / required_check_types / required_states',
      '  risk_budget:              # release 强制零容忍\n    max_deterministic_failures: 0\n    max_unknown: 0\n    max_visual_conflicts: 0\n    max_autonomous_high_issues: 0\n    max_chaos_high_issues: 0\n    max_cost_usd: 0\n  coverage: {}                # release 自动要求全部 scenes 与 deterministic 检查');
}
