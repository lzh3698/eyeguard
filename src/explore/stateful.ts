// E-301 状态化探索：登录态/Cookie/localStorage、多角色、SQLite 初始化、多步骤流程与状态/转移覆盖率。
import { createRequire } from 'node:module';
import path from 'node:path';
import { getDeps } from '../deps/index.js';
import type { BrowserContext, Page } from 'playwright';
import type {
  Config,
  ExplorerAction,
  ExplorerElement,
  ExplorerStateEdge,
  ExplorerStateNode,
  ExplorerStep,
  ExploreResult,
} from '../types.js';
import type {
  ExplorerCookieSession,
  ExplorerFlowConfig,
  ExplorerRoleConfig,
  ExplorerSessionConfig,
  ExplorerStatefulConfig,
  ExplorerStateCoverageReport,
  ExplorerUnreachableReason,
} from './stateful-types.js';
import { describeExplorerAction } from './actions.js';
import { truncate } from '../util.js';

const DEFAULT_ROLE = 'default';
const COVERAGE_BOUNDARY = '状态/转移覆盖率按本次探索真实到达的状态、快照可交互元素与已尝试动作计算，只反映声明入口、授权会话与预算内的可达范围；未尝试元素、预算耗尽、模型结束、无效模型目标、会话/流程失败均列入不可达原因，不代表未观测状态或全部业务分支已被覆盖。';

interface StoredOrigin {
  origin: string;
  localStorage?: Array<{ name?: unknown; value?: unknown }> | Record<string, unknown>;
}

interface LoadedSession {
  cookies: ExplorerCookieSession[];
  localStorageByOrigin: Map<string, Record<string, string>>;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function resolveInside(baseDir: string, target: string, label: string): string {
  const resolved = path.resolve(baseDir, target);
  const relative = path.relative(baseDir, resolved);
  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new Error(`${label} 越出配置目录：${target}`);
  }
  return resolved;
}

async function loadSession(baseDir: string, session: ExplorerSessionConfig | undefined, config: Config): Promise<LoadedSession> {
  const origin = new URL(config.baseUrl).origin;
  const loaded: LoadedSession = { cookies: [], localStorageByOrigin: new Map([[origin, {}]]) };
  if (session?.storageState) {
    const file = resolveInside(baseDir, session.storageState, 'explorer.stateful.session.storage_state');
    const parsed: unknown = JSON.parse(await getDeps().fs.readFile(file, 'utf8'));
    if (!isObject(parsed)) throw new Error('storage_state 必须是 JSON 对象');
    if (Array.isArray(parsed.cookies)) {
      for (const raw of parsed.cookies) {
        if (!isObject(raw)) continue;
        if (typeof raw.name !== 'string' || typeof raw.value !== 'string') continue;
        const cookie: ExplorerCookieSession = { name: raw.name, value: raw.value };
        if (typeof raw.url === 'string' && raw.url) cookie.url = raw.url;
        if (typeof raw.domain === 'string' && raw.domain) cookie.domain = raw.domain;
        if (typeof raw.path === 'string' && raw.path) cookie.path = raw.path;
        if (raw.httpOnly === true) cookie.httpOnly = true;
        if (raw.secure === true) cookie.secure = true;
        if (raw.sameSite === 'Strict' || raw.sameSite === 'Lax' || raw.sameSite === 'None') cookie.sameSite = raw.sameSite;
        if (!cookie.url && !cookie.domain) cookie.url = config.baseUrl;
        loaded.cookies.push(cookie);
      }
    }
    if (Array.isArray(parsed.origins)) {
      for (const rawOrigin of parsed.origins as StoredOrigin[]) {
        if (!isObject(rawOrigin) || typeof rawOrigin.origin !== 'string') continue;
        const storage = loaded.localStorageByOrigin.get(rawOrigin.origin) ?? {};
        if (Array.isArray(rawOrigin.localStorage)) {
          for (const item of rawOrigin.localStorage) {
            if (isObject(item) && typeof item.name === 'string' && typeof item.value === 'string') {
              storage[item.name] = item.value;
            }
          }
        } else if (isObject(rawOrigin.localStorage)) {
          for (const [key, item] of Object.entries(rawOrigin.localStorage)) {
            if (typeof item === 'string') storage[key] = item;
          }
        }
        loaded.localStorageByOrigin.set(rawOrigin.origin, storage);
      }
    }
  }
  for (const cookie of session?.cookies ?? []) loaded.cookies.push(cookie);
  if (session?.localStorage) {
    const storage = loaded.localStorageByOrigin.get(origin) ?? {};
    Object.assign(storage, session.localStorage);
    loaded.localStorageByOrigin.set(origin, storage);
  }
  return loaded;
}

export function startUrlFor(config: Config, stateful: ExplorerStatefulConfig | undefined, role?: ExplorerRoleConfig): string {
  const base = new URL(config.baseUrl);
  const pathValue = role?.startPath ?? stateful?.startPath;
  if (!pathValue) return config.baseUrl;
  const resolved = new URL(pathValue, config.baseUrl);
  if (resolved.origin !== base.origin) {
    throw new Error(`探索起始路径不能跨源：${pathValue}`);
  }
  return resolved.toString();
}

function roleSessions(stateful: ExplorerStatefulConfig, role?: ExplorerRoleConfig): ExplorerSessionConfig {
  const merged: ExplorerSessionConfig = {};
  if (stateful.session?.storageState ?? role?.storageState) {
    merged.storageState = role?.storageState ?? stateful.session?.storageState;
  }
  const cookies = [...(stateful.session?.cookies ?? []), ...(role?.cookies ?? [])];
  if (cookies.length > 0) merged.cookies = cookies;
  const localStorage = { ...(stateful.session?.localStorage ?? {}), ...(role?.localStorage ?? {}) };
  if (Object.keys(localStorage).length > 0) merged.localStorage = localStorage;
  return merged;
}

export async function applyRoleSession(
  config: Config,
  context: BrowserContext,
  page: Page,
  stateful: ExplorerStatefulConfig | undefined,
  role?: ExplorerRoleConfig,
): Promise<void> {
  if (!stateful) return;
  const session = roleSessions(stateful, role);
  const loaded = await loadSession(config.configDir, session, config);
  const maybeContext = context as unknown as {
    clearCookies?: () => Promise<void>;
    addCookies?: (cookies: unknown[]) => Promise<void>;
  };
  if (typeof maybeContext.clearCookies === 'function') await maybeContext.clearCookies();
  if (loaded.cookies.length > 0 && typeof maybeContext.addCookies === 'function') {
    const cookies = loaded.cookies.map((cookie) => {
      if (cookie.url) {
        return {
          name: cookie.name,
          value: cookie.value,
          url: cookie.url,
          ...(cookie.httpOnly !== undefined ? { httpOnly: cookie.httpOnly } : {}),
          ...(cookie.secure !== undefined ? { secure: cookie.secure } : {}),
          ...(cookie.sameSite ? { sameSite: cookie.sameSite } : {}),
        };
      }
      return {
        name: cookie.name,
        value: cookie.value,
        domain: cookie.domain!,
        path: cookie.path ?? '/',
        ...(cookie.httpOnly !== undefined ? { httpOnly: cookie.httpOnly } : {}),
        ...(cookie.secure !== undefined ? { secure: cookie.secure } : {}),
        ...(cookie.sameSite ? { sameSite: cookie.sameSite } : {}),
      };
    });
    await maybeContext.addCookies(cookies);
  }
  const origin = new URL(startUrlFor(config, stateful, role)).origin;
  const storage = loaded.localStorageByOrigin.get(origin) ?? {};
  const startUrl = startUrlFor(config, stateful, role);
  await page.goto(startUrl, { waitUntil: 'load', timeout: config.capture.timeoutMs });
  if (Object.keys(storage).length > 0) {
    await page.evaluate((items: Record<string, string>) => {
      try {
        window.localStorage.clear();
        for (const [key, value] of Object.entries(items)) window.localStorage.setItem(key, value);
      } catch {
        // 非浏览器上下文或存储不可用时由后续快照/断言显式暴露
      }
    }, storage).catch(() => undefined);
    await page.goto(startUrl, { waitUntil: 'load', timeout: config.capture.timeoutMs });
  }
}

export async function initializeStatefulDatabase(
  config: Config,
  stateful: ExplorerStatefulConfig | undefined,
): Promise<ExplorerStateCoverageReport['database'] | undefined> {
  const db = stateful?.database;
  if (!db) return undefined;
  const file = resolveInside(config.configDir, db.sqlitePath, 'explorer.stateful.database.sqlite_path');
  try {
    await getDeps().fs.mkdir(path.dirname(file), { recursive: true });
    const require = createRequire(import.meta.url);
    const sqlite = require('node:sqlite') as {
      DatabaseSync: new (location: string) => { exec: (sql: string) => void; close: () => void };
    };
    const database = new sqlite.DatabaseSync(file);
    let statements = 0;
    try {
      for (const sql of db.initSql ?? []) {
        database.exec(sql);
        statements += 1;
      }
    } finally {
      database.close();
    }
    return { path: db.sqlitePath, initialized: true, statements };
  } catch (error) {
    return { path: db.sqlitePath, initialized: false, statements: 0, error: truncate((error as Error).message, 300) };
  }
}

export function roleList(stateful: ExplorerStatefulConfig | undefined): ExplorerRoleConfig[] {
  if (!stateful) return [];
  if (stateful.roles && stateful.roles.length > 0) return stateful.roles;
  return [{ name: DEFAULT_ROLE }];
}

export function roleName(role: ExplorerRoleConfig | undefined): string | undefined {
  return role?.name;
}

export function actionKey(action: ExplorerAction): string {
  switch (action.kind) {
    case 'click':
    case 'dblclick':
      return `${action.kind}|${action.selector ?? ''}`;
    case 'fill':
      return `fill|${action.selector ?? ''}`;
    case 'press':
      return `press|${action.key ?? ''}`;
    case 'scroll':
      return `scroll|${action.direction ?? 'down'}|${action.amount ?? 600}`;
    case 'wait':
      return `wait|${action.ms ?? 500}`;
    case 'goto':
      return `goto|${action.url ?? ''}`;
    case 'finish':
      return 'finish';
  }
}

export interface DeterministicChoice {
  action: ExplorerAction;
  element: ExplorerElement;
  thought: string;
  label: string;
}

export function pickDeterministicAction(
  elements: ExplorerElement[],
  attempted: Set<string>,
  fillValues: Record<string, string>,
): DeterministicChoice | null {
  for (const element of elements) {
    if (element.disabled) continue;
    if (element.tag === 'select') continue;
    const isInput = element.tag === 'input' || element.tag === 'textarea' || element.tag === 'contenteditable';
    const action: ExplorerAction = isInput
      ? {
        kind: 'fill',
        selector: element.selector,
        value: fillValues[element.selector]
          ?? fillValues[element.name]
          ?? (/password|密码/i.test(element.name) ? 'test-password' : 'test'),
      }
      : { kind: 'click', selector: element.selector };
    if (attempted.has(actionKey(action))) continue;
    return {
      action,
      element,
      label: element.name || element.selector,
      thought: `确定性爬取：${isInput ? '填写' : '点击'}尚未尝试的控件「${element.name || element.selector}」`,
    };
  }
  return null;
}

export function validateModelTarget(action: ExplorerAction, elements: ExplorerElement[]): string | null {
  if (action.kind === 'click' || action.kind === 'dblclick' || action.kind === 'fill') {
    if (!action.selector) return `模型目标缺少 selector（${action.kind}）`;
    if (!elements.some((element) => element.selector === action.selector)) {
      return `模型目标 selector 不在元素快照中：${action.selector}`;
    }
    if (action.kind === 'fill' && action.value === undefined) {
      return `模型目标 fill 缺少 value：${action.selector}`;
    }
  }
  if (action.kind === 'press' && !action.key) return '模型目标 press 缺少 key';
  if (action.kind === 'goto' && !action.url) return '模型目标 goto 缺少 url';
  return null;
}

export interface FlowQueueItem {
  flow: string;
  action: ExplorerAction;
}

export function buildFlowQueue(flows: ExplorerFlowConfig[] | undefined, startUrl: string): FlowQueueItem[] {
  const queue: FlowQueueItem[] = [];
  for (const flow of flows ?? []) {
    queue.push({ flow: flow.name, action: { kind: 'goto', url: startUrl } });
    for (const step of flow.steps) {
      if (step.kind === 'finish') continue;
      queue.push({ flow: flow.name, action: step });
    }
  }
  return queue;
}

export interface StateCoverageInput {
  config: Config;
  stateful: ExplorerStatefulConfig | undefined;
  states: ExplorerStateNode[];
  steps: ExplorerStep[];
  edges: ExplorerStateEdge[];
  status: ExploreResult['status'];
  reason?: string;
  finishRequested: boolean;
  database?: ExplorerStateCoverageReport['database'];
  extraUnreachable: ExplorerUnreachableReason[];
}

function actionOf(step: ExplorerStep): ExplorerAction | undefined {
  return step.actionJson;
}

export function computeStateCoverage(input: StateCoverageInput): ExplorerStateCoverageReport {
  const stateful = input.stateful;
  const crawlMode = stateful?.crawlMode ?? 'model';
  const roles = stateful && stateful.roles && stateful.roles.length > 0
    ? stateful.roles.map((role) => role.name)
    : [DEFAULT_ROLE];
  const attemptedByState = new Map<string, Set<string>>();
  let deterministicSteps = 0;
  let modelSteps = 0;
  let transitionsAttempted = 0;
  const unreachable: ExplorerUnreachableReason[] = [...input.extraUnreachable];
  for (const step of input.steps) {
    const source = step.source ?? 'model';
    if (source === 'deterministic') deterministicSteps += 1;
    else if (source === 'model') modelSteps += 1;
    const action = actionOf(step);
    if (action && action.kind !== 'finish' && action.kind !== 'goto' && action.kind !== 'wait') {
      transitionsAttempted += 1;
      const set = attemptedByState.get(step.stateId) ?? new Set<string>();
      set.add(actionKey(action));
      attemptedByState.set(step.stateId, set);
    }
    if (!step.ok && step.error) {
      unreachable.push({
        kind: step.error.includes('模型返回无效目标') ? 'invalid_model_target' : 'action_failed',
        stateId: step.stateId,
        action: step.action,
        detail: `步骤 ${step.index}（状态 ${step.stateId}）失败：${truncate(step.error, 200)}`,
      });
    }
  }
  let availableActions = 0;
  let attemptedActions = 0;
  for (const state of input.states) {
    availableActions += state.elements;
    const attempted = attemptedByState.get(state.id)?.size ?? 0;
    attemptedActions += Math.min(state.elements, attempted);
    if (state.elements > attempted) {
      unreachable.push({
        kind: 'unattempted_action',
        stateId: state.id,
        detail: `状态 ${state.id}${state.role ? `（角色 ${state.role}）` : ''} 仍有 ${state.elements - attempted} 个元素未尝试（模型结束/预算耗尽/流程未覆盖）`,
      });
    }
  }
  if (input.status === 'budget_exhausted') {
    const text = input.reason ?? '';
    const kind: ExplorerUnreachableReason['kind'] = /分钟/.test(text)
      ? 'budget_minutes'
      : /tokens/.test(text)
        ? 'budget_tokens'
        : 'budget_steps';
    unreachable.unshift({ kind, detail: `预算耗尽：${text || '达到预算上限'}` });
  } else if (input.status === 'failed') {
    unreachable.unshift({ kind: 'action_failed', detail: `探索失败：${input.reason ?? '未知原因'}` });
  } else if (input.finishRequested) {
    unreachable.unshift({
      kind: crawlMode === 'model' ? 'model_finished' : 'no_elements',
      detail: crawlMode === 'model' ? '决策模型主动结束探索' : '确定性爬取没有剩余未尝试元素或可回访入口',
    });
  }
  const roleCoverage = roles.map((name) => {
    const roleStates = input.states.filter((state) => (state.role ?? DEFAULT_ROLE) === name);
    const stateIds = new Set(roleStates.map((state) => state.id));
    return {
      role: name,
      states: roleStates.length,
      steps: input.steps.filter((step) => (step.role ?? DEFAULT_ROLE) === name).length,
      transitions: input.edges.filter((edge) => stateIds.has(edge.from)).length,
      unreachable: unreachable.filter((reason) => !reason.stateId || stateIds.has(reason.stateId)).length,
    };
  });
  return {
    schema: 'eyguard.explore-coverage/1',
    crawlMode,
    deterministicSteps,
    modelSteps,
    statesReached: input.states.length,
    transitionsDiscovered: input.edges.length,
    transitionsAttempted,
    availableActions,
    attemptedActions,
    transitionCoverage: availableActions > 0 ? Math.min(1, attemptedActions / availableActions) : 1,
    roleCoverage,
    ...(input.database ? { database: input.database } : {}),
    unreachableReasons: unreachable,
    boundary: COVERAGE_BOUNDARY,
  };
}

export function describePlannedAction(action: ExplorerAction): string {
  return action.kind === 'finish' ? '结束探索' : describeExplorerAction(action);
}
