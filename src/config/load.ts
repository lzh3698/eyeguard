/**
 * 配置加载入口（D-101 拆分后的薄壳）。
 *
 * 只保留「读文件 + 组装 Config」：
 *   - 类型/标量校验：`primitives.ts`
 *   - Web/页面/时序/引擎段：`web.ts`
 *   - API/CLI/库/性能/桌面/嵌入式/游戏段：`adapters.ts`
 *   - 安全与门禁段：`security.ts`
 *   - 视觉/评论/混沌/探索/因果段：`vision.ts`（供应商价格在 `vision-provider.ts`）
 *   - 动作/检查/模板/蜕变段：`actions.ts`
 *   - 场景与类型校验：`scenes.ts`
 *   - 联合场景：`joint.ts`
 *   - 配置模板：`template.ts`
 *
 * 拆分只搬代码、不改语义；`config-load.test.ts` 等既有断言全部保持原样。
 * 对外接口（`loadConfig` / `ConfigError` / `configTemplateForProfile` /
 * `RELEASE_*` / `CONFIG_TEMPLATE`）仍在 `config/load.js` 上导出。
 */
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import type {
  Config,
  GateProfile,
  ProjectType,
} from '../types.js';
import { isLocalUrl } from '../explore/safety.js';
import { ConfigError, sceneDirectoryKey, isObject, asString, optionalString, asInt, asBool, assertHttpUrl } from './primitives.js';
import { parseViewport, parseBaseline, parseDiff, parseCapture, parseRecord, parseTemporal, parseEngine } from './web.js';
import { parseApi, parseCli, parseLibrary, parsePerf, parseEmbedded, parseDesktop, parseGame } from './adapters.js';
import { parseGate, parseSecurity } from './security.js';
import { parseVision, parseCritic, parseExplorer, parseCausal } from './vision.js';
import { parseScene, BROWSER_TYPES, TYPE_ALIASES, projectTypeFromString, validateAdapterScenes } from './scenes.js';
import { emptyJoint, parseConsensus, parseSpec, parseReviewExceptions, parseJoint } from './joint.js';
import { parseReviewCoverage } from './review-coverage.js';
import { loadReviewCoverageSources } from '../review-coverage/importers.js';
import { applyReviewCoverageCandidates } from '../review-coverage/candidates.js';

// 对外接口保持不变：CLI/MCP/验收脚本仍从 config/load.js 导入这些符号。
export { ConfigError } from './primitives.js';
export { RELEASE_REQUIRED_SCANNERS, RELEASE_EXTERNAL_SCANNER_PRESETS } from './security.js';
export { CONFIG_TEMPLATE, configTemplateForProfile } from './template.js';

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
  const reviewCoverage = await loadReviewCoverageSources(
    parseReviewCoverage(raw.review_coverage, type),
    configDir,
  );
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
    reviewCoverage,
    scenes,
    configPath,
    configDir,
    raw,
  };
  config.joint = parseJoint(raw.joint, config);
  config.reviewCoverage = await applyReviewCoverageCandidates(config, raw.review_coverage);
  return config;
}
