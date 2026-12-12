// 联合场景配置段：通道合并、共识、spec 与场景校验。
import type {
  CheckConfig,
  Config,
  ConsensusConfig,
  ConsensusDetectorConfig,
  ConsensusGroupConfig,
  JointChannelConfig,
  JointConfig,
  JointExtractConfig,
  JointScenarioConfig,
  ReviewExceptionConfig,
  SpecConfig,
} from '../types.js';
import { ConfigError, sceneDirectoryKey, isObject, asObject, asString, optionalString, asBool, assertHttpUrl } from './primitives.js';
import { parseEngine } from './web.js';
import { parseApi, parseCli, parseLibrary, parsePerf, parseEmbedded, parseGame } from './adapters.js';
import { parseExplorer, parseCausal } from './vision.js';
import { parseCheck } from './actions.js';
import { validateSceneName, parseScene, BROWSER_TYPES, projectTypeFromString, rawSection, validateTemplateScenes, validateAdapterScenes } from './scenes.js';
import path from 'node:path';
import { isLocalUrl } from '../explore/safety.js';

export function emptyJoint(): JointConfig {
  return { enabled: false, scenarios: [] };
}

export function parseConsensus(value: unknown, sceneNames: Set<string>, jointRequested: boolean): ConsensusConfig {  const obj = value === undefined || value === null ? {} : asObject(value, 'consensus');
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

export function parseSpec(value: unknown): SpecConfig {
  const obj = value === undefined || value === null ? {} : asObject(value, 'spec');
  const enabled = obj.enabled === undefined ? false : asBool(obj.enabled, 'spec.enabled');
  const dir = optionalString(obj.dir, 'spec.dir') ?? '.eyeguard/specs';
  const keyEnv = optionalString(obj.key_env, 'spec.key_env') ?? 'EYEGUARD_SPEC_KEY';
  if (path.isAbsolute(dir)) {
    throw new ConfigError('spec.dir 必须是相对配置目录的路径');
  }
  return { enabled, dir, keyEnv };
}

export function parseReviewExceptions(value: unknown): ReviewExceptionConfig {
  const obj = value === undefined || value === null ? {} : asObject(value, 'review_exceptions');
  const enabled = obj.enabled === undefined ? false : asBool(obj.enabled, 'review_exceptions.enabled');
  const autoClose = obj.auto_close === undefined ? true : asBool(obj.auto_close, 'review_exceptions.auto_close');
  const file = optionalString(obj.path, 'review_exceptions.path') ?? '.eyeguard/review-exceptions.json';
  const keyEnv = optionalString(obj.key_env, 'review_exceptions.key_env') ?? 'EYEGUARD_REVIEW_EXCEPTION_KEY';
  if (path.isAbsolute(file)) throw new ConfigError('review_exceptions.path 必须是相对配置目录的路径');
  return { enabled, autoClose, path: file, keyEnv };
}

export function parseJointExtracts(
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

export function validatePageBaseUrl(value: string, label: string): void {
  try {
    const parsed = new URL(value);
    if (!['http:', 'https:', 'file:'].includes(parsed.protocol)) throw new Error('protocol');
  } catch {
    throw new ConfigError(`${label} 必须是合法的 http(s) 或 file URL`);
  }
}

export function buildJointChannelConfig(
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

export const TEMPLATE_PATTERN = /\{\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\}\}/g;

export function collectTemplateNames(value: unknown, names: Set<string>): void {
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

export function parseJoint(value: unknown, base: Config): JointConfig {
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
