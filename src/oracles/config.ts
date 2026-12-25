// E-103 oracle 关系配置解析：坏配置/空集合/非法状态码/非法路径/非法时间界一律 ConfigError 失败闭合。
import { ConfigError, asBool, asInt, asNumber, asObject, asString, optionalString } from '../config/primitives.js';
import type { MetamorphicRequestSpec } from '../types.js';
import type {
  ConcurrencyRaceOracleConfig,
  ErrorContractCase,
  ErrorContractOracleConfig,
  OracleRelationSpec,
  OracleRelationType,
  PaginationOrderOracleConfig,
  PermissionEscalationOracleConfig,
  RetryTimeoutOracleConfig,
  RetryTimeoutStep,
} from './types.js';

function parseSpec(raw: unknown, label: string): MetamorphicRequestSpec {
  const obj = asObject(raw, label);
  const url = asString(obj.url, `${label}.url`);
  const name = optionalString(obj.name, `${label}.name`);
  const methodRaw = optionalString(obj.method, `${label}.method`);
  let headers: Record<string, string> | undefined;
  if (obj.headers !== undefined) {
    const rawHeaders = asObject(obj.headers, `${label}.headers`);
    headers = Object.fromEntries(Object.entries(rawHeaders).map(([key, value]) => [key, asString(value, `${label}.headers.${key}`)]));
  }
  const json = obj.json;
  const bodyRaw = obj.body;
  if (json !== undefined && bodyRaw !== undefined) throw new ConfigError(`${label} 不能同时提供 json 与 body`);
  if (bodyRaw !== undefined && typeof bodyRaw !== 'string') throw new ConfigError(`${label}.body 必须是字符串`);
  return {
    ...(name ? { name } : {}),
    ...(methodRaw ? { method: methodRaw.toUpperCase() } : {}),
    url,
    ...(headers ? { headers } : {}),
    ...(json !== undefined ? { json } : {}),
    ...(bodyRaw !== undefined ? { body: bodyRaw as string } : {}),
  };
}

function parseStatusCode(value: unknown, label: string): number {
  const code = asInt(value, label, 100, 599);
  return code;
}

function parseStatusList(value: unknown, label: string, required: boolean): number[] | undefined {
  if (value === undefined) {
    if (required) throw new ConfigError(`${label} 必须提供`);
    return undefined;
  }
  const raw = Array.isArray(value) ? value : [value];
  if (raw.length === 0) throw new ConfigError(`${label} 不能为空数组`);
  if (raw.length > 20) throw new ConfigError(`${label} 最多 20 个状态码`);
  const codes = raw.map((item, index) => parseStatusCode(item, `${label}[${index}]`));
  return [...new Set(codes)];
}

function parseNonNegative(value: unknown, label: string, integer = false): number | undefined {
  if (value === undefined) return undefined;
  const number = integer ? asInt(value, label, 0, 3600000) : asNumber(value, label);
  if (number < 0) throw new ConfigError(`${label} 不能为负数`);
  return number;
}

function parseOracleObject(raw: unknown, type: OracleRelationType, label: string): Record<string, unknown> {
  if (raw === undefined) throw new ConfigError(`${label}.oracle 必须提供（${type} 关系需要显式 oracle 配置）`);
  return asObject(raw, `${label}.oracle`);
}

function parsePermission(obj: Record<string, unknown>, label: string): PermissionEscalationOracleConfig {
  const control = parseSpec(obj.control, `${label}.oracle.control`);
  const attempt = parseSpec(obj.attempt, `${label}.oracle.attempt`);
  const deniedStatuses = parseStatusList(obj.denied_statuses, `${label}.oracle.denied_statuses`, false) ?? [401, 403];
  return { control, attempt, deniedStatuses };
}

function parseErrorCase(raw: unknown, label: string): ErrorContractCase {
  const obj = asObject(raw, label);
  const request = parseSpec(obj.request, `${label}.request`);
  const expectedStatus = parseStatusList(obj.expected_status, `${label}.expected_status`, true)!;
  const expectedErrorPath = optionalString(obj.expected_error_path, `${label}.expected_error_path`);
  if (expectedErrorPath !== undefined && !expectedErrorPath.trim()) {
    throw new ConfigError(`${label}.expected_error_path 必须是非空字符串`);
  }
  return {
    ...(optionalString(obj.name, `${label}.name`) ? { name: optionalString(obj.name, `${label}.name`) } : {}),
    request,
    expectedStatus,
    ...(expectedErrorPath ? { expectedErrorPath: expectedErrorPath.trim() } : {}),
    ...(obj.expected_error_value !== undefined ? { expectedErrorValue: obj.expected_error_value } : {}),
  };
}

function parseErrorContract(obj: Record<string, unknown>, label: string): ErrorContractOracleConfig {
  if (!Array.isArray(obj.cases) || obj.cases.length === 0 || obj.cases.length > 50) {
    throw new ConfigError(`${label}.oracle.cases 必须是 1~50 个用例的数组`);
  }
  return { cases: obj.cases.map((item, index) => parseErrorCase(item, `${label}.oracle.cases[${index}]`)) };
}

function parsePaginationPage(raw: unknown, label: string): { name?: string; request: MetamorphicRequestSpec } {
  const obj = asObject(raw, label);
  const name = optionalString(obj.name, `${label}.name`);
  return { ...(name ? { name } : {}), request: parseSpec(obj.request, `${label}.request`) };
}

function parsePagination(obj: Record<string, unknown>, label: string): PaginationOrderOracleConfig {
  if (!Array.isArray(obj.pages) || obj.pages.length === 0 || obj.pages.length > 50) {
    throw new ConfigError(`${label}.oracle.pages 必须是 1~50 页的数组`);
  }
  const pages = obj.pages.map((item, index) => parsePaginationPage(item, `${label}.oracle.pages[${index}]`));
  const itemsPath = asString(obj.items_path, `${label}.oracle.items_path`).trim();
  if (!itemsPath) throw new ConfigError(`${label}.oracle.items_path 必须是非空字符串`);
  const idPath = optionalString(obj.id_path, `${label}.oracle.id_path`);
  const sortPath = optionalString(obj.sort_path, `${label}.oracle.sort_path`);
  let order: 'asc' | 'desc' | undefined;
  if (obj.order !== undefined) {
    const rawOrder = asString(obj.order, `${label}.oracle.order`);
    if (rawOrder !== 'asc' && rawOrder !== 'desc') throw new ConfigError(`${label}.oracle.order 只支持 asc 或 desc`);
    order = rawOrder;
  }
  if (order && !sortPath) throw new ConfigError(`${label}.oracle.order 需要同时提供 sort_path`);
  const maxPageSize = parseNonNegative(obj.max_page_size, `${label}.oracle.max_page_size`, true);
  if (maxPageSize !== undefined && maxPageSize < 1) throw new ConfigError(`${label}.oracle.max_page_size 必须 >= 1`);
  const expectedTotal = parseNonNegative(obj.expected_total, `${label}.oracle.expected_total`, true);
  const unique = obj.unique === undefined ? Boolean(idPath) : asBool(obj.unique, `${label}.oracle.unique`);
  return {
    pages,
    itemsPath,
    ...(idPath ? { idPath: idPath.trim() } : {}),
    ...(sortPath ? { sortPath: sortPath.trim() } : {}),
    ...(order ? { order } : {}),
    ...(maxPageSize !== undefined ? { maxPageSize } : {}),
    ...(expectedTotal !== undefined ? { expectedTotal } : {}),
    unique,
  };
}

function parseConcurrency(obj: Record<string, unknown>, label: string): ConcurrencyRaceOracleConfig {
  if (!Array.isArray(obj.requests) || obj.requests.length === 0 || obj.requests.length > 50) {
    throw new ConfigError(`${label}.oracle.requests 必须是 1~50 个请求的数组`);
  }
  const requests = obj.requests.map((item, index) => parseSpec(item, `${label}.oracle.requests[${index}]`));
  const state = parseSpec(obj.state, `${label}.oracle.state`);
  const statePath = optionalString(obj.state_path, `${label}.oracle.state_path`);
  const maxItemsPath = optionalString(obj.max_items_path, `${label}.oracle.max_items_path`);
  const maxItems = parseNonNegative(obj.max_items, `${label}.oracle.max_items`, true);
  if ((maxItemsPath === undefined) !== (maxItems === undefined)) {
    throw new ConfigError(`${label}.oracle.max_items_path 与 max_items 必须成对提供`);
  }
  if (maxItemsPath !== undefined && !maxItemsPath.trim()) throw new ConfigError(`${label}.oracle.max_items_path 必须是非空字符串`);
  const uniquePath = optionalString(obj.unique_path, `${label}.oracle.unique_path`);
  if (uniquePath !== undefined && !uniquePath.trim()) throw new ConfigError(`${label}.oracle.unique_path 必须是非空字符串`);
  const requestStatuses = parseStatusList(obj.request_statuses, `${label}.oracle.request_statuses`, false);
  return {
    requests,
    state,
    ...(statePath ? { statePath: statePath.trim() } : {}),
    ...(obj.expected !== undefined ? { expected: obj.expected } : {}),
    ...(maxItemsPath ? { maxItemsPath: maxItemsPath.trim(), maxItems } : {}),
    ...(uniquePath ? { uniquePath: uniquePath.trim() } : {}),
    ...(requestStatuses ? { requestStatuses } : {}),
  };
}

function parseRetryStep(raw: unknown, label: string): RetryTimeoutStep {
  const obj = asObject(raw, label);
  const request = parseSpec(obj.request, `${label}.request`);
  const expectedStatus = parseStatusList(obj.expected_status, `${label}.expected_status`, true)!;
  const minMs = parseNonNegative(obj.min_ms, `${label}.min_ms`);
  const maxMs = parseNonNegative(obj.max_ms, `${label}.max_ms`);
  if (minMs !== undefined && maxMs !== undefined && minMs > maxMs) {
    throw new ConfigError(`${label}.min_ms 不能大于 max_ms`);
  }
  const bodyPath = optionalString(obj.body_path, `${label}.body_path`);
  if (bodyPath !== undefined && !bodyPath.trim()) throw new ConfigError(`${label}.body_path 必须是非空字符串`);
  const name = optionalString(obj.name, `${label}.name`);
  return {
    ...(name ? { name } : {}),
    request,
    expectedStatus,
    ...(minMs !== undefined ? { minMs } : {}),
    ...(maxMs !== undefined ? { maxMs } : {}),
    ...(bodyPath ? { bodyPath: bodyPath.trim() } : {}),
    ...(obj.body_value !== undefined ? { bodyValue: obj.body_value } : {}),
  };
}

function parseRetryTimeout(obj: Record<string, unknown>, label: string): RetryTimeoutOracleConfig {
  if (!Array.isArray(obj.steps) || obj.steps.length === 0 || obj.steps.length > 50) {
    throw new ConfigError(`${label}.oracle.steps 必须是 1~50 个步骤的数组`);
  }
  return { steps: obj.steps.map((item, index) => parseRetryStep(item, `${label}.oracle.steps[${index}]`)) };
}

export function parseOracleRelationSpec(type: OracleRelationType, raw: unknown, label: string): OracleRelationSpec {
  const obj = parseOracleObject(raw, type, label);
  switch (type) {
    case 'permission_escalation':
      return parsePermission(obj, label);
    case 'error_contract':
      return parseErrorContract(obj, label);
    case 'pagination_order':
      return parsePagination(obj, label);
    case 'concurrency_race':
      return parseConcurrency(obj, label);
    case 'retry_timeout':
      return parseRetryTimeout(obj, label);
  }
}