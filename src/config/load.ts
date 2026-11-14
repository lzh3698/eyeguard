import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import type {
  ActionConfig,
  BaselineConfig,
  CaptureConfig,
  CheckConfig,
  Config,
  DiffConfig,
  GateConfig,
  IgnoreRegion,
  SceneConfig,
  Viewport,
} from '../types.js';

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

function parseGate(value: unknown): GateConfig {
  const obj = isObject(value) ? value : {};
  return {
    allowUnknown: obj.allow_unknown === undefined ? false : asBool(obj.allow_unknown, 'gate.allow_unknown'),
    requireAllChecksCompiled: obj.require_all_checks_compiled === undefined
      ? true
      : asBool(obj.require_all_checks_compiled, 'gate.require_all_checks_compiled'),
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
  if ('probe' in obj) {
    return { kind: 'unsupported', raw, reason: 'P0 不支持引擎探针（计划 P2 实现）' };
  }
  return { kind: 'unsupported', raw, reason: 'P0 不支持该动作' };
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
  const type = optionalString(raw.type, 'type') ?? 'web';
  if (type !== 'web') {
    throw new ConfigError(`P0 仅支持 type: web，当前为 ${type}`);
  }
  const baseUrl = asString(raw.base_url, 'base_url');
  try {
    const parsed = new URL(baseUrl);
    if (!['http:', 'https:', 'file:'].includes(parsed.protocol)) {
      throw new Error('protocol');
    }
  } catch {
    throw new ConfigError('base_url 必须是合法的 http(s) 或 file URL');
  }

  const scenesRaw = raw.scenes;
  if (!Array.isArray(scenesRaw) || scenesRaw.length === 0) {
    throw new ConfigError('scenes 必须是非空数组');
  }
  const scenes = scenesRaw.map((item, i) => parseScene(item, i));
  const names = new Set<string>();
  for (const scene of scenes) {
    if (names.has(scene.name)) throw new ConfigError(`场景名重复：${scene.name}`);
    names.add(scene.name);
  }

  const browser = optionalString(raw.browser, 'browser') ?? 'msedge';
  if (browser !== 'msedge' && browser !== 'chromium') {
    throw new ConfigError('browser 只支持 msedge 或 chromium');
  }

  return {
    project,
    type: 'web',
    baseUrl,
    startCommand: optionalString(raw.start_command, 'start_command'),
    readyWaitMs: raw.ready_wait_ms === undefined ? 5000 : asInt(raw.ready_wait_ms, 'ready_wait_ms', 0, 600000),
    browser,
    headless: raw.headless === undefined ? true : asBool(raw.headless, 'headless'),
    viewport: parseViewport(raw.viewport),
    baseline: parseBaseline(raw.baseline),
    diff: parseDiff(raw.diff),
    capture: parseCapture(raw.capture),
    gate: parseGate(raw.gate),
    scenes,
    configPath,
    configDir,
    raw,
  };
}

export const CONFIG_TEMPLATE = `# 火眼 EyeGuard P0 配置（确定性基线闭环）
# 运行：eyeguard run <project> --config <本文件>
project: my-project
type: web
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

gate:
  allow_unknown: false        # false：unknown 直接阻断；true：unknown 降为需复核
  require_all_checks_compiled: true

scenes:
  - name: home
    actions:
      - goto: /
      - wait_ms: 800
      - screenshot: home
    checks:
      - type: deterministic
        expr: "document.querySelector('h1') !== null"
        description: "页面存在主标题"
      - type: deterministic
        text: "无控制台 error"
      - type: deterministic
        text: "无资源 404"
      - type: subjective
        text: "首页美观"
      # - type: vision        # P0 未接入视觉引擎，编译为 unknown；P1 启用
      #   text: "主按钮完整可见，没有重叠或溢出"
`;
