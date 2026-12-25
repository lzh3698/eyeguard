// E-104 桌面 / 游戏 / 嵌入式客观预言机（纯逻辑模块）：控件状态、窗口生命周期、输入/焦点序列、
// 资源加载、帧时序、导航可达性、协议帧序列、设备时序与 HIL 崩溃恢复不变量；缺少证据一律不通过。
import type {
  DesktopControlInfo,
  DesktopLogInfo,
  DesktopProcessInfo,
  DesktopWindowInfo,
  EmbeddedFrameRecord,
  EmbeddedHilRecord,
} from '../types.js';

export interface DomainOracleResult {
  ok: boolean;
  issues: string[];
  checked?: number;
  details?: Record<string, unknown>;
}

export const DOMAIN_ORACLES_BOUNDARY = '桌面/游戏/嵌入式预言机只基于实际快照、动作留痕、rAF/资源条目、导航图、协议帧与 HIL 日志等客观证据；缺少证据、未采集截图/探针/设备记录时一律不通过，不冒充真实设备或真实引擎通过。';

function actionLabel(action: { action: string; ok: boolean; error?: string } | string): string {
  return typeof action === 'string' ? action : action.action;
}

/** 桌面控件状态：存在性/可用/可见/值包含或相等，缺失或离屏不通过。 */
export function desktopControlState(
  controls: DesktopControlInfo[],
  name: string,
  expected: { enabled?: boolean; offscreen?: boolean; value?: unknown; valueIncludes?: string } = {},
): DomainOracleResult {
  const issues: string[] = [];
  const control = controls.find((item) => item.name === name) ?? controls.find((item) => item.name.includes(name));
  if (!control) return { ok: false, issues: [`控件不存在：${name}`] };
  if (expected.enabled !== undefined && control.enabled !== expected.enabled) {
    issues.push(`控件 ${name} enabled=${control.enabled}，期望 ${expected.enabled}`);
  }
  if (expected.offscreen !== undefined && control.offscreen !== expected.offscreen) {
    issues.push(`控件 ${name} offscreen=${control.offscreen}，期望 ${expected.offscreen}`);
  }
  if (expected.offscreen === undefined && control.offscreen) issues.push(`控件 ${name} 离屏不可见`);
  if (expected.value !== undefined && control.value !== expected.value) {
    issues.push(`控件 ${name} value=${String(control.value)}，期望 ${String(expected.value)}`);
  }
  if (expected.valueIncludes !== undefined && !String(control.value ?? '').includes(expected.valueIncludes)) {
    issues.push(`控件 ${name} value 不包含「${expected.valueIncludes}」`);
  }
  return { ok: issues.length === 0, issues, checked: 1, details: { name: control.name, value: control.value ?? null } };
}

/** 用户输入/焦点动作序列：按声明顺序在动作留痕中匹配子串，且匹配动作全部执行成功。 */
export function desktopInputSequence(actions: Array<{ action: string; ok: boolean; error?: string }>, expected: string[]): DomainOracleResult {
  const issues: string[] = [];
  if (expected.length === 0) return { ok: false, issues: ['未声明输入/焦点序列'] };
  let cursor = 0;
  for (const entry of expected) {
    let found = false;
    for (let index = cursor; index < actions.length; index += 1) {
      const action = actions[index]!;
      if (!actionLabel(action).includes(entry)) continue;
      if (!action.ok) issues.push(`动作序列项未成功：${entry}（${action.error ?? '执行失败'}）`);
      cursor = index + 1;
      found = true;
      break;
    }
    if (!found) issues.push(`动作序列缺少或顺序不符：${entry}`);
  }
  return { ok: issues.length === 0, issues, checked: expected.length, details: { matched: cursor } };
}

/** 焦点可达性证据：目标控件必须存在、可用且未离屏；缺失则明确不通过。 */
export function desktopFocusTargets(controls: DesktopControlInfo[], names: string[]): DomainOracleResult {
  const issues: string[] = [];
  if (names.length === 0) return { ok: false, issues: ['未声明焦点目标'] };
  for (const name of names) {
    const control = controls.find((item) => item.name === name) ?? controls.find((item) => item.name.includes(name));
    if (!control) {
      issues.push(`焦点目标控件不存在：${name}`);
      continue;
    }
    if (!control.enabled) issues.push(`焦点目标不可用：${name}`);
    if (control.offscreen) issues.push(`焦点目标离屏：${name}`);
  }
  return { ok: issues.length === 0, issues, checked: names.length };
}

/** 窗口生命周期：窗口几何有效、未离屏、进程存活响应；可选标题/尺寸边界。 */
export function desktopWindowLifecycle(
  windowInfo: DesktopWindowInfo,
  processInfo: DesktopProcessInfo,
  expected: { minWidth?: number; minHeight?: number; maxWidth?: number; maxHeight?: number; titleIncludes?: string } = {},
): DomainOracleResult {
  const issues: string[] = [];
  if (!windowInfo.title || !windowInfo.title.trim()) issues.push('窗口标题为空（窗口未建立或已销毁）');
  if (expected.titleIncludes && !windowInfo.title.includes(expected.titleIncludes)) {
    issues.push(`窗口标题不包含「${expected.titleIncludes}」：${windowInfo.title}`);
  }
  const { x, y, width, height } = windowInfo.bounds;
  if (![x, y, width, height].every((value) => Number.isFinite(value))) issues.push('窗口 bounds 非有限数值');
  if (width <= 0 || height <= 0) issues.push(`窗口尺寸无效：${width}x${height}`);
  if (expected.minWidth !== undefined && width < expected.minWidth) issues.push(`窗口宽度 ${width} < 下限 ${expected.minWidth}`);
  if (expected.minHeight !== undefined && height < expected.minHeight) issues.push(`窗口高度 ${height} < 下限 ${expected.minHeight}`);
  if (expected.maxWidth !== undefined && width > expected.maxWidth) issues.push(`窗口宽度 ${width} > 上限 ${expected.maxWidth}`);
  if (expected.maxHeight !== undefined && height > expected.maxHeight) issues.push(`窗口高度 ${height} > 上限 ${expected.maxHeight}`);
  if (windowInfo.offscreen) issues.push('窗口离屏（offscreen）');
  if (!processInfo.alive || processInfo.pid <= 0) issues.push(`进程未存活或 PID 无效（alive=${processInfo.alive}, pid=${processInfo.pid}）`);
  if (!processInfo.responding) issues.push('进程未响应（窗口可能挂起）');
  return {
    ok: issues.length === 0,
    issues,
    checked: 6,
    details: { title: windowInfo.title, bounds: windowInfo.bounds, pid: processInfo.pid },
  };
}

/** 资源/产物存在性：仅接受实际文件存在与日志快照；缺失资源不通过。 */
export function desktopResourcesPresent(fileExists: (relative: string) => boolean, paths: string[]): DomainOracleResult {
  const issues: string[] = [];
  if (paths.length === 0) return { ok: false, issues: ['未声明资源路径'] };
  for (const path of paths) {
    try {
      if (!fileExists(path)) issues.push(`资源/产物不存在：${path}`);
    } catch (error) {
      issues.push(`资源检查失败：${path}（${(error as Error).message}）`);
    }
  }
  return { ok: issues.length === 0, issues, checked: paths.length };
}

export interface DesktopOracleContext {
  window: DesktopWindowInfo;
  process: DesktopProcessInfo;
  controls: DesktopControlInfo[];
  logs: DesktopLogInfo[];
  actions: Array<{ action: string; ok: boolean; error?: string }>;
  fileExists: (relative: string) => boolean;
}

export function buildDesktopOracle(context: DesktopOracleContext): Record<string, unknown> {
  return {
    require: requireOracleResult,
    controlState: (name: string, expected?: { enabled?: boolean; offscreen?: boolean; value?: unknown; valueIncludes?: string }) =>
      desktopControlState(context.controls, name, expected),
    inputSequence: (expected: string[]) => desktopInputSequence(context.actions, expected),
    focusTargets: (names: string[]) => desktopFocusTargets(context.controls, names),
    windowLifecycle: (expected?: { minWidth?: number; minHeight?: number; maxWidth?: number; maxHeight?: number; titleIncludes?: string }) =>
      desktopWindowLifecycle(context.window, context.process, expected),
    resourcesPresent: (paths: string[]) => desktopResourcesPresent(context.fileExists, paths),
  };
}

function requireOracleResult(result: DomainOracleResult): boolean {
  if (!result?.ok) throw new Error(result?.issues?.join('；') || 'oracle 未通过');
  return true;
}

export interface EmbeddedOracleContext {
  mode: string;
  frames: EmbeddedFrameRecord[];
  timing: { count: number; minRttMs: number; p50RttMs: number; p95RttMs: number; maxRttMs: number; jitterMs: number };
  hilActions: EmbeddedHilRecord[];
  logs: DesktopLogInfo[];
  logText: string;
}

/** 协议帧序列不变量：帧全部 ok 且请求/响应载荷按声明顺序匹配；证据缺失不通过。 */
export function embeddedProtocolSequence(
  frames: EmbeddedFrameRecord[],
  expected: Array<{ name?: string; requestIncludes?: string; responseIncludes?: string }>,
): DomainOracleResult {
  const issues: string[] = [];
  if (expected.length === 0) return { ok: false, issues: ['未声明协议帧序列'] };
  if (frames.length < expected.length) issues.push(`协议帧数量不足：${frames.length}/${expected.length}`);
  expected.forEach((item, index) => {
    const frame = frames[index];
    const label = item.name ?? `第 ${index + 1} 帧`;
    if (!frame) {
      issues.push(`缺少协议帧：${label}`);
      return;
    }
    if (item.name !== undefined && frame.name !== item.name) issues.push(`第 ${index + 1} 帧名称 ${frame.name}，期望 ${item.name}`);
    if (frame.status !== 'ok') issues.push(`协议帧 ${label} 状态非 ok：${frame.status}`);
    if (item.requestIncludes !== undefined && !frame.sent.includes(item.requestIncludes)) issues.push(`协议帧 ${label} 请求缺少「${item.requestIncludes}」`);
    if (item.responseIncludes !== undefined && !(frame.response ?? '').includes(item.responseIncludes)) issues.push(`协议帧 ${label} 响应缺少「${item.responseIncludes}」`);
  });
  return { ok: issues.length === 0, issues, checked: expected.length };
}

/** 设备时序不变量：帧数下界、最大往返/抖动上界与有限数值证据。 */
export function embeddedTimingInvariant(
  timing: EmbeddedOracleContext['timing'],
  expected: { minFrames?: number; maxRttMs?: number; maxJitterMs?: number; minJitterMs?: number } = {},
): DomainOracleResult {
  const issues: string[] = [];
  if (!Number.isFinite(timing.count) || timing.count <= 0) issues.push('缺少可用的协议帧时序统计');
  if (expected.minFrames !== undefined && timing.count < expected.minFrames) issues.push(`协议帧数 ${timing.count} < 下界 ${expected.minFrames}`);
  if (expected.maxRttMs !== undefined && timing.maxRttMs > expected.maxRttMs) {
    issues.push(`最大往返 ${Math.round(timing.maxRttMs)}ms > 上限 ${expected.maxRttMs}ms`);
  }
  if (expected.maxJitterMs !== undefined && timing.jitterMs > expected.maxJitterMs) {
    issues.push(`抖动 ${Math.round(timing.jitterMs)}ms > 上限 ${expected.maxJitterMs}ms`);
  }
  if (expected.minJitterMs !== undefined && timing.jitterMs < expected.minJitterMs) {
    issues.push(`抖动 ${Math.round(timing.jitterMs)}ms < 下界 ${expected.minJitterMs}ms（未观测到预期慢帧）`);
  }
  for (const [key, value] of Object.entries({ minRtt: timing.minRttMs, p50Rtt: timing.p50RttMs, p95Rtt: timing.p95RttMs, maxRtt: timing.maxRttMs, jitter: timing.jitterMs })) {
    if (!Number.isFinite(value) || value < 0) issues.push(`时序字段 ${key} 非法：${value}`);
  }
  return { ok: issues.length === 0, issues, checked: 4, details: { ...timing } };
}

/** 崩溃/掉电恢复不变量：必须存在成功的 HIL 掉电（可选固件回滚）动作、恢复帧与启动日志证据。 */
export function embeddedRecoveryInvariant(
  context: Pick<EmbeddedOracleContext, 'frames' | 'hilActions' | 'logText' | 'mode'>,
  expected: {
    powerCycleName?: string;
    firmwareActionName?: string;
    recoveryFrames: string[];
    logMarkers?: string[];
  },
): DomainOracleResult {
  const issues: string[] = [];
  const powerName = expected.powerCycleName ?? 'power-cycle';
  const power = context.hilActions.find((item) => item.name === powerName);
  if (!power) issues.push(`缺少 HIL 掉电恢复动作证据：${powerName}（mode=${context.mode}）`);
  else if (power.status !== 'ok') issues.push(`HIL 掉电恢复动作未成功：${powerName}（${power.status}${power.error ? `：${power.error}` : ''}）`);
  if (expected.firmwareActionName !== undefined) {
    const firmware = context.hilActions.find((item) => item.name === expected.firmwareActionName);
    if (!firmware) issues.push(`缺少 HIL 固件动作证据：${expected.firmwareActionName}`);
    else if (firmware.status !== 'ok') issues.push(`HIL 固件动作未成功：${expected.firmwareActionName}（${firmware.status}）`);
  }
  if (expected.recoveryFrames.length === 0) issues.push('未声明恢复后协议帧');
  for (const name of expected.recoveryFrames) {
    const frame = context.frames.find((item) => item.name === name);
    if (!frame) issues.push(`缺少恢复后协议帧：${name}`);
    else if (frame.status !== 'ok') issues.push(`恢复后协议帧未通过：${name}（${frame.status}）`);
  }
  for (const marker of expected.logMarkers ?? []) {
    if (!context.logText.includes(marker)) issues.push(`恢复日志缺少启动/版本证据：「${marker}」`);
  }
  return { ok: issues.length === 0, issues, checked: expected.recoveryFrames.length + 1 + (expected.firmwareActionName ? 1 : 0) };
}

export function buildEmbeddedOracle(context: EmbeddedOracleContext): Record<string, unknown> {
  return {
    require: requireOracleResult,
    protocolSequence: (expected: Array<{ name?: string; requestIncludes?: string; responseIncludes?: string }>) =>
      embeddedProtocolSequence(context.frames, expected),
    timing: (expected?: { minFrames?: number; maxRttMs?: number; maxJitterMs?: number; minJitterMs?: number }) =>
      embeddedTimingInvariant(context.timing, expected),
    recovery: (expected: { powerCycleName?: string; firmwareActionName?: string; recoveryFrames: string[]; logMarkers?: string[] }) =>
      embeddedRecoveryInvariant(context, expected),
  };
}

/** 通用导航可达性（导航网格/页面图）：缺失图证据或目标不可达均不通过。 */
export function navigationReachability(
  graph: { nodes?: unknown; edges?: unknown; start?: unknown; targets?: unknown } | undefined,
  options: { start?: string; targets?: string[] } = {},
): DomainOracleResult {
  if (!graph || !Array.isArray(graph.nodes) || !Array.isArray(graph.edges)) {
    return { ok: false, issues: ['缺少导航图证据（nodes/edges），不能声称导航可达'], checked: 0 };
  }
  const toId = (value: unknown): string => {
    if (typeof value === 'string') return value;
    if (value && typeof value === 'object' && typeof (value as { id?: unknown }).id === 'string') return (value as { id: string }).id;
    return String(value);
  };
  const issues: string[] = [];
  const nodes = graph.nodes.map(toId);
  const start = options.start ?? (typeof graph.start === 'string' ? graph.start : nodes[0]);
  const targets = options.targets ?? (Array.isArray(graph.targets) ? graph.targets.map(String) : []);
  const adjacency = new Map<string, string[]>();
  for (const node of nodes) adjacency.set(node, []);
  for (const edge of graph.edges) {
    if (!Array.isArray(edge) || edge.length !== 2) {
      issues.push(`导航边格式无效：${JSON.stringify(edge)}`);
      continue;
    }
    const from = toId(edge[0]);
    const to = toId(edge[1]);
    if (!adjacency.has(from) || !adjacency.has(to)) {
      issues.push(`导航边引用未知节点：${from}->${to}`);
      continue;
    }
    adjacency.get(from)!.push(to);
    adjacency.get(to)!.push(from);
  }
  if (!start || !adjacency.has(start)) issues.push(`起点不在导航图中：${String(start)}`);
  const visited = new Set<string>();
  if (start && adjacency.has(start)) {
    const queue = [start];
    visited.add(start);
    while (queue.length > 0) {
      const current = queue.shift()!;
      for (const next of adjacency.get(current) ?? []) {
        if (!visited.has(next)) {
          visited.add(next);
          queue.push(next);
        }
      }
    }
  }
  if (targets.length === 0) issues.push('未声明任何可达性目标节点');
  for (const target of targets) if (!visited.has(target)) issues.push(`目标不可达：${target}`);
  return { ok: issues.length === 0, issues, checked: targets.length, details: { visited: [...visited] } };
}

/** 游戏引擎探针证据校验：探针快照必须存在并满足期望路径值/可见性；缺少快照不通过。 */
export function gameProbeEvidence(
  snapshot: unknown,
  expected: { visiblePaths?: string[]; requiredPaths?: string[]; equals?: Record<string, unknown> } = {},
): DomainOracleResult {
  if (snapshot === undefined || snapshot === null || typeof snapshot !== 'object') {
    return { ok: false, issues: ['缺少引擎探针快照，不能声称游戏状态通过'], checked: 0 };
  }
  const readPath = (path: string): unknown => path.split('.').reduce<unknown>((current, key) => (
    current && typeof current === 'object' ? (current as Record<string, unknown>)[key] : undefined
  ), snapshot);
  const issues: string[] = [];
  for (const path of expected.visiblePaths ?? []) {
    if (readPath(path) !== true) issues.push(`探针可见性不满足：${path} !== true`);
  }
  for (const path of expected.requiredPaths ?? []) {
    if (readPath(path) === undefined) issues.push(`探针缺少必需路径：${path}`);
  }
  for (const [path, expectedValue] of Object.entries(expected.equals ?? {})) {
    if (JSON.stringify(readPath(path)) !== JSON.stringify(expectedValue)) {
      issues.push(`探针路径 ${path} 期望 ${JSON.stringify(expectedValue)}，实际 ${JSON.stringify(readPath(path))}`);
    }
  }
  return { ok: issues.length === 0, issues, checked: (expected.visiblePaths?.length ?? 0) + (expected.requiredPaths?.length ?? 0) + Object.keys(expected.equals ?? {}).length };
}

export function buildProbeOracle(snapshot: unknown): Record<string, unknown> {
  const navmesh = snapshot && typeof snapshot === 'object'
    ? (snapshot as Record<string, unknown>).navmesh ?? (snapshot as Record<string, unknown>).navigation
    : undefined;
  return {
    require: requireOracleResult,
    evidence: (expected?: { visiblePaths?: string[]; requiredPaths?: string[]; equals?: Record<string, unknown> }) =>
      gameProbeEvidence(snapshot, expected),
    navigationReachable: (options?: { start?: string; targets?: string[]; graph?: unknown }) =>
      navigationReachability(
        (options?.graph ?? navmesh) as { nodes?: unknown; edges?: unknown; start?: unknown; targets?: unknown } | undefined,
        options,
      ),
  };
}