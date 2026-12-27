// 视觉/评论/混沌/探索/因果配置段。
import type {
  CausalConfig,
  ChaosConfig,
  ChaosStrategy,
  CriticConfig,
  CriticDesignRulesConfig,
  ExplorerConfig,
  ProjectType,
  StrategyMigrationConfig,
  VisionConfig,
  VisionProviderConfig,
} from '../types.js';
import { ConfigError, isObject, asObject, asString, optionalString, asNumber, asInt, asBool, asStringArray } from './primitives.js';
import { parseOpenAiProvider } from './vision-provider.js';
import { parseExplorerStateful } from './explorer-stateful.js';

export function parseVision(value: unknown): VisionConfig {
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
  const retry = isObject(obj.retry) ? obj.retry : {};
  const circuit = isObject(obj.circuit) ? obj.circuit : {};
  const fallback = obj.fallback === undefined || obj.fallback === null
    ? undefined
    : parseOpenAiProvider(obj.fallback, 'vision.fallback');
  if (fallback && names.has(fallback.name)) throw new ConfigError(`视觉 fallback provider 名称与主 provider 重复：${fallback.name}`);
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
    healthCheck: obj.health_check === undefined ? false : asBool(obj.health_check, 'vision.health_check'),
    healthPath: optionalString(obj.health_path, 'vision.health_path') ?? '/models',
    healthTimeoutMs: obj.health_timeout_ms === undefined ? 2000 : asInt(obj.health_timeout_ms, 'vision.health_timeout_ms', 100, 60000),
    retry: {
      maxAttempts: retry.max_attempts === undefined ? 3 : asInt(retry.max_attempts, 'vision.retry.max_attempts', 1, 6),
      baseDelayMs: retry.base_delay_ms === undefined ? 1000 : asInt(retry.base_delay_ms, 'vision.retry.base_delay_ms', 0, 10000),
    },
    circuit: {
      failureThreshold: circuit.failure_threshold === undefined ? 2 : asInt(circuit.failure_threshold, 'vision.circuit.failure_threshold', 1, 20),
      cooldownMs: circuit.cooldown_ms === undefined ? 60000 : asInt(circuit.cooldown_ms, 'vision.circuit.cooldown_ms', 100, 300000),
    },
    ...(fallback ? { fallback } : {}),
  };
}

export function parseVisionProvider(value: unknown, index: number): VisionProviderConfig {
  return parseOpenAiProvider(value, `vision.providers[${index}]`);
}

export function parseCriticDesignRules(value: unknown): CriticDesignRulesConfig {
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

export function parseCritic(value: unknown, visionProviders: VisionProviderConfig[]): CriticConfig {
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

export const CHAOS_STRATEGIES: ChaosStrategy[] = ['mutation', 'chaos_mode', 'seam_probe', 'llm_hypothesis'];

export function parseChaos(value: unknown): ChaosConfig {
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

export function parseStrategyMigration(value: unknown): StrategyMigrationConfig {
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

export function parseExplorer(value: unknown, type: ProjectType): ExplorerConfig {
  const obj = isObject(value) ? value : {};
  const enabled = obj.enabled === undefined ? false : asBool(obj.enabled, 'explorer.enabled');
  const provider = obj.provider === undefined || obj.provider === null
    ? undefined
    : parseOpenAiProvider(obj.provider, 'explorer.provider');
  const stateful = parseExplorerStateful(obj.stateful);
  if (type === 'desktop' && stateful) {
    throw new ConfigError('桌面探索暂不支持 explorer.stateful（仅 Web 探索）');
  }
  if (enabled && !provider && stateful?.crawlMode !== 'deterministic') {
    throw new ConfigError('explorer.enabled=true 时必须配置 explorer.provider（决策模型；deterministic 确定性爬取除外）');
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
    ...(stateful ? { stateful } : {}),
  };
}

export function parseCausal(value: unknown): CausalConfig {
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
