import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import type {
  ActionConfig,
  ApiConfig,
  BaselineConfig,
  CaptureConfig,
  ChaosConfig,
  ChaosStrategy,
  CheckConfig,
  CliConfig,
  Config,
  CoverageConfig,
  CriticConfig,
  CriticDesignRulesConfig,
  DesktopConfig,
  DiffConfig,
  EngineConfig,
  ExplorerConfig,
  GameConfig,
  GateConfig,
  IgnoreRegion,
  ProjectType,
  RecordConfig,
  RiskBudgetConfig,
  SceneConfig,
  TemporalConfig,
  Viewport,
  VisionConfig,
  VisionProviderConfig,
  VisionProviderPricing,
} from '../types.js';
import { isLocalUrl } from '../explore/safety.js';

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigError';
  }
}

type Dict = Record<string, unknown>;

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
  return {
    video: obj.video === undefined ? false : asBool(obj.video, 'record.video'),
    keyframes: obj.keyframes === undefined ? 3 : asInt(obj.keyframes, 'record.keyframes', 0, 12),
    ffmpegPath: optionalString(obj.ffmpeg_path, 'record.ffmpeg_path'),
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
    frameCount: obj.frame_count === undefined ? 4 : asInt(obj.frame_count, 'temporal.frame_count', 2, 10),
    intervalMs: obj.interval_ms === undefined ? 250 : asInt(obj.interval_ms, 'temporal.interval_ms', 50, 5000),
    changeThreshold,
  };
}

function parseEngine(value: unknown): EngineConfig {
  const obj = isObject(value) ? value : {};
  const probeEndpoint = optionalString(obj.probe_endpoint, 'engine.probe_endpoint');
  if (probeEndpoint) {
    try {
      const parsed = new URL(probeEndpoint);
      if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('protocol');
    } catch {
      throw new ConfigError('engine.probe_endpoint 必须是合法的 http(s) URL');
    }
  }
  const probeExpr = optionalString(obj.probe_expr, 'engine.probe_expr');
  const hasBlock = isObject(value);
  return {
    kind: optionalString(obj.kind, 'engine.kind') ?? 'custom',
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
  if (dimension === '3d') {
    if (traversal.script_paths !== undefined || traversal.navmesh_random !== undefined) {
      throw new ConfigError('3D 导航网格游历与脚本路径在 P2 实现；当前 game3d 仅支持探针、截图与视觉检查');
    }
  }
  const keys = isObject(traversal.keys) ? traversal.keys : {};
  const pathsRaw = traversal.script_paths === undefined ? [] : traversal.script_paths;
  if (!Array.isArray(pathsRaw)) throw new ConfigError('game.traversal.script_paths 必须是数组');
  const names = new Set<string>();
  const scriptPaths = pathsRaw.map((item, i) => {
    const label = `game.traversal.script_paths[${i}]`;
    const pathObj = asObject(item, label);
    const name = asString(pathObj.name, `${label}.name`);
    if (names.has(name)) throw new ConfigError(`脚本路径名重复：${name}`);
    names.add(name);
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
    return { name, waypoints };
  });
  const checksRaw = obj.probe_checks === undefined ? [] : obj.probe_checks;
  if (!Array.isArray(checksRaw)) throw new ConfigError('game.probe_checks 必须是字符串数组');
  return {
    dimension,
    traversal: {
      keys: {
        up: optionalString(keys.up, 'game.traversal.keys.up') ?? 'ArrowUp',
        down: optionalString(keys.down, 'game.traversal.keys.down') ?? 'ArrowDown',
        left: optionalString(keys.left, 'game.traversal.keys.left') ?? 'ArrowLeft',
        right: optionalString(keys.right, 'game.traversal.keys.right') ?? 'ArrowRight',
      },
      stepTimeoutMs: traversal.step_timeout_ms === undefined
        ? 1200
        : asInt(traversal.step_timeout_ms, 'game.traversal.step_timeout_ms', 100, 10000),
      scriptPaths,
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

function parseGate(value: unknown): GateConfig {
  const obj = isObject(value) ? value : {};
  return {
    allowUnknown: obj.allow_unknown === undefined ? false : asBool(obj.allow_unknown, 'gate.allow_unknown'),
    requireAllChecksCompiled: obj.require_all_checks_compiled === undefined
      ? true
      : asBool(obj.require_all_checks_compiled, 'gate.require_all_checks_compiled'),
    riskBudget: parseRiskBudget(obj.risk_budget),
    coverage: parseCoverage(obj.coverage),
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

function parseExplorer(value: unknown): ExplorerConfig {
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
    ? ['no_horizontal_overflow']
    : obj.invariant_checks;
  if (!Array.isArray(invariantsRaw)) throw new ConfigError('explorer.invariant_checks 必须是字符串数组');
  const invariantChecks = invariantsRaw.map((item, i) => {
    const text = asString(item, `explorer.invariant_checks[${i}]`);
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
  return {
    enabled,
    goal: optionalString(obj.goal, 'explorer.goal') ?? '探索页面主要交互，发现死按钮、交互异常与界面缺陷',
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
    chaos: parseChaos(obj.chaos),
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
    if (modeRaw !== undefined && modeRaw !== 'random' && modeRaw !== 'path') {
      throw new ConfigError(`${label}.traverse.mode 只支持 random 或 path`);
    }
    const pathName = optionalString(traverse.path, `${label}.traverse.path`);
    const mode = modeRaw === 'path' || (modeRaw === undefined && pathName !== undefined)
      ? 'path'
      : 'random';
    if (mode === 'path' && pathName === undefined) {
      throw new ConfigError(`${label}.traverse.mode=path 时必须指定 path`);
    }
    return {
      kind: 'traverse',
      mode,
      path: pathName,
      steps: traverse.steps === undefined
        ? (mode === 'path' ? 500 : 20)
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
  if (!Array.isArray(actionsRaw)) throw new ConfigError(`${label}.actions 必须是数组`);
  if (!Array.isArray(checksRaw)) throw new ConfigError(`${label}.checks 必须是数组`);
  return {
    name,
    actions: actionsRaw.map((item, i) => parseAction(item, i)),
    checks: checksRaw.map((item, i) => parseCheck(item, i)),
  };
}

const BROWSER_TYPES: ProjectType[] = ['web', 'game2d', 'game3d'];

function validateAdapterScenes(type: ProjectType, scenes: SceneConfig[]): void {
  const isBrowser = BROWSER_TYPES.includes(type);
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
        if (type === 'game3d' && action.kind === 'traverse') {
          throw new ConfigError(`${where} 是 3D 游历动作，导航网格游历在 P2 实现；当前请使用 probe / screenshot / vision 检查`);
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
    });
    scene.checks.forEach((check, index) => {
      const where = `场景「${scene.name}」的检查项 ${index + 1}`;
      if (isBrowser) {
        if (check.type === 'protocol' || check.type === 'metric') {
          throw new ConfigError(`${where} 使用 ${check.type} 检查，仅 api/cli 适配器支持（当前 type: ${type}）`);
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
  const typeRaw = optionalString(raw.type, 'type') ?? 'web';
  const TYPE_ALIASES: Record<string, ProjectType> = {
    web: 'web',
    api: 'api',
    cli: 'cli',
    desktop: 'desktop',
    game2d: 'game2d',
    'game-2d': 'game2d',
    game3d: 'game3d',
    'game-3d': 'game3d',
  };
  const type = TYPE_ALIASES[typeRaw.toLowerCase()];
  if (!type) {
    throw new ConfigError(
      `type 只支持 web、api、cli、desktop、game2d（game-2d）、game3d（game-3d），当前为 ${typeRaw}`,
    );
  }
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
  } else if (type === 'api') {
    baseUrl = baseUrlRaw ?? '';
    assertHttpUrl(baseUrlRaw, 'base_url');
  } else {
    if (baseUrlRaw) {
      throw new ConfigError(
        type === 'desktop'
          ? 'type: desktop 不使用 base_url；请通过 start_command 启动应用并在 desktop.window_title 中匹配窗口'
          : 'type: cli 不使用 base_url；命令请在 exec 动作中指定',
      );
    }
    baseUrl = '';
  }

  const explorer = parseExplorer(raw.explorer);
  if (type !== 'web') {
    const unsupported: string[] = [];
    if (explorer.enabled) {
      throw new ConfigError('自主探索目前仅 web 适配器支持；游戏/桌面探索在 P2 实现');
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
    const allowed = isBrowser ? ['record.video'] : [];
    if (type === 'desktop') allowed.push('vision', 'critic');
    const blocked = unsupported.filter((item) => !allowed.includes(item));
    if (blocked.length > 0) {
      throw new ConfigError(
        `${blocked.join('、')} 不支持当前适配器（type: ${type}）；${type === 'desktop' ? '桌面录屏在 P2 实现' : '请移除相关配置'}`,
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
  if (scenesRaw.length === 0 && !explorer.enabled) {
    throw new ConfigError('scenes 必须是非空数组（未启用 explorer 时）');
  }
  const scenes = scenesRaw.map((item, i) => parseScene(item, i));
  const names = new Set<string>();
  for (const scene of scenes) {
    if (names.has(scene.name)) throw new ConfigError(`场景名重复：${scene.name}`);
    names.add(scene.name);
  }
  validateAdapterScenes(type, scenes);

  const api = parseApi(raw.api);
  const cli = parseCli(raw.cli);
  const desktop = parseDesktop(raw.desktop, type === 'desktop');
  const game = parseGame(raw.game, type);
  if (!isBrowser && game.probeChecks.length > 0) {
    throw new ConfigError('game.probe_checks 仅 web / game2d / game3d 适配器支持（当前项目不是游戏页面）');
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

  return {
    project,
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
    desktop,
    gate: parseGate(raw.gate),
    vision,
    critic,
    explorer,
    scenes,
    configPath,
    configDir,
    raw,
  };
}

export const CONFIG_TEMPLATE = `# 火眼 EyeGuard 配置（统一门禁内核 + Web/API/CLI/Desktop/游戏适配器）
# 运行：eyeguard run <project> --config <本文件>
# 探索：eyeguard explore <project> --config <本文件> --budget 10m --max-steps 30
# 混沌：eyeguard explore <project> --config <本文件> --chaos
# 适配器：eyeguard adapters 查看能力、可靠性与人工介入点
project: my-project
type: web                # web | api | cli | desktop | game2d（game-2d）| game3d（game-3d）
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

temporal:
  frame_count: 4              # frames 动作默认采样帧数（2~10）
  interval_ms: 250            # frames 动作默认采样间隔
  change_threshold: 0.45      # 相邻帧变化像素占比超过此值记为突变

engine:                       # 引擎探针：游戏必须有探针，Web 页面可不配
  kind: custom
  # probe_expr: "window.__EYEGUARD_PROBE__"        # 页面内取快照（对象或返回对象的函数）
  # probe_endpoint: http://127.0.0.1:5203/probe    # 原生引擎 HTTP 探针（二选一，端点优先）
  probe_timeout_ms: 2000

game:
  dimension: 2d               # game3d 固定为 3d；其余类型为 2d
  probe_checks: []            # 全局探针断言，如 "player.visible === true"
  traversal:                  # 仅 2D；3D 导航网格游历在 P2 实现
    step_timeout_ms: 1200     # 每次按键后等待角色移动的时间
    keys: { up: ArrowUp, down: ArrowDown, left: ArrowLeft, right: ArrowRight }
    script_paths: []          # 例：{ name: main-route, waypoints: [[1,1],[5,1],[5,4]] }

# 桌面适配器（type: desktop）：
# desktop:
#   window_title: "记事本"      # 窗口标题正则；与 process_name 至少一项
#   process_name: notepad       # 进程名（不含 .exe），用于崩溃与响应检测
#   logs: [demo.log]            # 相对配置文件目录的日志文件，供 logText()/logHasError() 断言
#   timeout_ms: 8000            # 等待窗口出现的超时

gate:
  allow_unknown: false        # 视觉引擎未执行等无法评估的 unknown：false 阻断，true 降为需复核
  require_all_checks_compiled: true
  # 风险预算省略 = 不熔断；显式写 0 表示零容忍
  # risk_budget:
  #   max_deterministic_failures: 0
  #   max_unknown: 0
  #   max_visual_conflicts: 0
  coverage: {}                # required_scenes / required_check_types / required_states

vision:
  enabled: false              # 设为 true 时必须配置至少两个 provider
  only_on_diff: true          # 仅当像素差异超阈值或多模型无基线时调用视觉模型
  require_agreement: true     # 多模型必须一致；失败/冲突进需复核
  cache:
    enabled: true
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
  # provider:                 # 决策模型（OpenAI 兼容，需具备视觉能力）
  #   name: explorer-planner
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
      # - probe: player-state # 采集引擎探针快照（游戏场景）
      # - traverse:           # 2D 瓦片网格游历
      #     mode: path
      #     path: main-route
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
      # - type: vision        # P0 未接入视觉引擎，编译为 unknown；P1 启用
      #   text: "主按钮完整可见，没有重叠或溢出"
`;
