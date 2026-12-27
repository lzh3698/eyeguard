// E-301 状态化探索配置解析：登录态/Cookie/localStorage、多角色、SQLite、多步骤流程、确定性爬取模式。
import type { ExplorerAction } from '../types.js';
import type {
  ExplorerCookieSession,
  ExplorerFlowConfig,
  ExplorerRoleConfig,
  ExplorerSessionConfig,
  ExplorerSqliteConfig,
  ExplorerStatefulConfig,
} from '../explore/stateful-types.js';
import { ConfigError, isObject, optionalString, asString } from './primitives.js';

const ACTION_KINDS = new Set(['click', 'dblclick', 'fill', 'press', 'scroll', 'wait', 'goto', 'finish']);

function parseStringMap(value: unknown, label: string): Record<string, string> {
  if (value === undefined || value === null) return {};
  if (!isObject(value)) throw new ConfigError(`${label} 必须是对象`);
  const out: Record<string, string> = {};
  for (const [key, raw] of Object.entries(value)) {
    if (key.trim() === '') throw new ConfigError(`${label} 的键不能为空`);
    out[key] = asString(raw, `${label}.${key}`);
  }
  return out;
}

function parseCookies(value: unknown, label: string): ExplorerCookieSession[] | undefined {
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value)) throw new ConfigError(`${label} 必须是数组`);
  return value.map((item, index) => {
    const entryLabel = `${label}[${index}]`;
    if (!isObject(item)) throw new ConfigError(`${entryLabel} 必须是对象`);
    const name = asString(item.name, `${entryLabel}.name`);
    const cookieValue = asString(item.value, `${entryLabel}.value`);
    const url = optionalString(item.url, `${entryLabel}.url`);
    const domain = optionalString(item.domain, `${entryLabel}.domain`);
    if (!url && !domain) throw new ConfigError(`${entryLabel} 必须提供 url 或 domain`);
    const sameSiteRaw = optionalString(item.sameSite ?? item.same_site, `${entryLabel}.sameSite`);
    if (sameSiteRaw !== undefined && !['Strict', 'Lax', 'None'].includes(sameSiteRaw)) {
      throw new ConfigError(`${entryLabel}.sameSite 只能是 Strict / Lax / None`);
    }
    const cookie: ExplorerCookieSession = { name, value: cookieValue };
    if (url) cookie.url = url;
    if (domain) cookie.domain = domain;
    const cookiePath = optionalString(item.path, `${entryLabel}.path`);
    if (cookiePath) cookie.path = cookiePath;
    if (item.httpOnly === true) cookie.httpOnly = true;
    if (item.secure === true) cookie.secure = true;
    if (sameSiteRaw) cookie.sameSite = sameSiteRaw as ExplorerCookieSession['sameSite'];
    return cookie;
  });
}

function parseSession(value: unknown, label: string): ExplorerSessionConfig | undefined {
  if (value === undefined || value === null) return undefined;
  if (!isObject(value)) throw new ConfigError(`${label} 必须是对象`);
  const session: ExplorerSessionConfig = {};
  const storageState = optionalString(value.storage_state ?? value.storageState, `${label}.storage_state`);
  if (storageState !== undefined) {
    if (storageState.includes('\0')) throw new ConfigError(`${label}.storage_state 非法`);
    session.storageState = storageState;
  }
  const cookies = parseCookies(value.cookies, `${label}.cookies`);
  if (cookies) session.cookies = cookies;
  if (value.local_storage !== undefined || value.localStorage !== undefined) {
    session.localStorage = parseStringMap(value.local_storage ?? value.localStorage, `${label}.local_storage`);
  }
  return session;
}

function parseRoles(value: unknown): ExplorerRoleConfig[] | undefined {
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value)) throw new ConfigError('explorer.stateful.roles 必须是数组');
  const names = new Set<string>();
  return value.map((item, index) => {
    const label = `explorer.stateful.roles[${index}]`;
    if (!isObject(item)) throw new ConfigError(`${label} 必须是对象`);
    const name = asString(item.name, `${label}.name`);
    if (names.has(name)) throw new ConfigError(`${label}.name 重复：${name}`);
    names.add(name);
    const session = parseSession(item, label) ?? {};
    const startPath = optionalString(item.start_path ?? item.startPath, `${label}.start_path`);
    return {
      name,
      ...session,
      ...(startPath ? { startPath } : {}),
    };
  });
}

function parseDatabase(value: unknown): ExplorerSqliteConfig | undefined {
  if (value === undefined || value === null) return undefined;
  if (!isObject(value)) throw new ConfigError('explorer.stateful.database 必须是对象');
  const sqlitePath = asString(value.sqlite_path ?? value.sqlitePath, 'explorer.stateful.database.sqlite_path');
  const raw = value.init_sql ?? value.initSql;
  if (raw === undefined || raw === null) return { sqlitePath };
  if (!Array.isArray(raw)) throw new ConfigError('explorer.stateful.database.init_sql 必须是字符串数组');
  const initSql = raw.map((item, index) => {
    const sql = asString(item, `explorer.stateful.database.init_sql[${index}]`);
    if (sql.trim() === '') throw new ConfigError(`explorer.stateful.database.init_sql[${index}] 不能为空`);
    return sql;
  });
  return { sqlitePath, initSql };
}

function parseAction(value: unknown, label: string): ExplorerAction {
  if (!isObject(value)) throw new ConfigError(`${label} 必须是对象`);
  const kind = asString(value.type ?? value.kind, `${label}.type`);
  if (!ACTION_KINDS.has(kind)) {
    throw new ConfigError(`${label}.type 不支持：${kind}（可用：${[...ACTION_KINDS].join(' / ')}）`);
  }
  if (kind === 'click' || kind === 'dblclick' || kind === 'fill') {
    const selector = asString(value.selector, `${label}.selector`);
    if (kind === 'fill') {
      const fillValue = value.value === undefined ? '' : asString(value.value, `${label}.value`);
      return { kind, selector, value: fillValue };
    }
    return { kind, selector };
  }
  if (kind === 'press') {
    return { kind: 'press', key: asString(value.key, `${label}.key`) };
  }
  if (kind === 'scroll') {
    const direction = optionalString(value.direction, `${label}.direction`);
    if (direction !== undefined && direction !== 'up' && direction !== 'down') {
      throw new ConfigError(`${label}.direction 只能是 up / down`);
    }
    const amount = value.amount === undefined ? 600 : Number(value.amount);
    if (!Number.isFinite(amount) || amount <= 0) throw new ConfigError(`${label}.amount 必须是正数`);
    return { kind: 'scroll', ...(direction ? { direction: direction as 'up' | 'down' } : {}), amount };
  }
  if (kind === 'wait') {
    const ms = value.ms === undefined ? 500 : Number(value.ms);
    if (!Number.isFinite(ms) || ms < 0) throw new ConfigError(`${label}.ms 必须是非负数`);
    return { kind: 'wait', ms };
  }
  if (kind === 'goto') {
    return { kind: 'goto', url: asString(value.url, `${label}.url`) };
  }
  return { kind: 'finish' };
}

function parseFlows(value: unknown): ExplorerFlowConfig[] | undefined {
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value)) throw new ConfigError('explorer.stateful.flows 必须是数组');
  const names = new Set<string>();
  return value.map((item, index) => {
    const label = `explorer.stateful.flows[${index}]`;
    if (!isObject(item)) throw new ConfigError(`${label} 必须是对象`);
    const name = asString(item.name, `${label}.name`);
    if (names.has(name)) throw new ConfigError(`${label}.name 重复：${name}`);
    names.add(name);
    if (!Array.isArray(item.steps) || item.steps.length === 0) {
      throw new ConfigError(`${label}.steps 必须是非空数组`);
    }
    return {
      name,
      steps: item.steps.map((step, stepIndex) => parseAction(step, `${label}.steps[${stepIndex}]`)),
    };
  });
}

export function parseExplorerStateful(value: unknown): ExplorerStatefulConfig | undefined {
  if (value === undefined || value === null) return undefined;
  if (!isObject(value)) throw new ConfigError('explorer.stateful 必须是对象');
  const modeRaw = optionalString(value.crawl_mode ?? value.crawlMode, 'explorer.stateful.crawl_mode') ?? 'model';
  if (modeRaw !== 'model' && modeRaw !== 'deterministic' && modeRaw !== 'hybrid') {
    throw new ConfigError('explorer.stateful.crawl_mode 只能是 model / deterministic / hybrid');
  }
  const config: ExplorerStatefulConfig = { crawlMode: modeRaw };
  const startPath = optionalString(value.start_path ?? value.startPath, 'explorer.stateful.start_path');
  if (startPath !== undefined) {
    if (startPath.trim() === '') throw new ConfigError('explorer.stateful.start_path 不能为空');
    config.startPath = startPath;
  }
  if (value.fill_values !== undefined || value.fillValues !== undefined) {
    config.fillValues = parseStringMap(value.fill_values ?? value.fillValues, 'explorer.stateful.fill_values');
  }
  const session = parseSession(value.session, 'explorer.stateful.session');
  if (session) config.session = session;
  const roles = parseRoles(value.roles);
  if (roles) config.roles = roles;
  const database = parseDatabase(value.database);
  if (database) config.database = database;
  const flows = parseFlows(value.flows);
  if (flows) config.flows = flows;
  return config;
}
