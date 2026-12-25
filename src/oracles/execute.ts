// E-103 预言机执行器：对权限越权/错误码契约/分页排序/并发竞态/重试超时取消语义执行不变量或差分检查；
// 失败输出最小反例，证据不足或未声明不变量返回 unknown 转人工。
import { getPath } from '../adapters/evaluate.js';
import type { ApiRequestOutcome } from '../adapters/api.js';
import { truncate } from '../util.js';
import type { MetamorphicRelationConfig, MetamorphicRequestSpec } from '../types.js';
import type {
  ConcurrencyRaceOracleConfig,
  ErrorContractOracleConfig,
  OracleCounterexample,
  OracleExecutionDeps,
  OracleRelationResult,
  PaginationOrderOracleConfig,
  PermissionEscalationOracleConfig,
  RetryTimeoutOracleConfig,
} from './types.js';

function ok2xx(outcome: ApiRequestOutcome): boolean {
  return outcome.status !== undefined && outcome.status >= 200 && outcome.status < 300;
}

function specLabel(spec: MetamorphicRequestSpec): string {
  const method = (spec.method ?? 'GET').toUpperCase();
  return spec.name ? `${spec.name}（${method} ${spec.url}）` : `${method} ${spec.url}`;
}

function preview(value: unknown, max = 220): string {
  if (value === undefined) return '(缺失)';
  try {
    return truncate(typeof value === 'string' ? value : JSON.stringify(value), max);
  } catch {
    return truncate(String(value), max);
  }
}

function result(
  status: OracleRelationResult['status'],
  detail: string,
  counterexample?: OracleCounterexample,
): OracleRelationResult {
  return {
    status,
    detail: truncate(detail, 600),
    ...(counterexample ? { counterexample } : {}),
  };
}

function outcomeError(outcome: ApiRequestOutcome, label: string): OracleRelationResult | undefined {
  if (outcome.error) return result('unknown', `${label} 请求执行失败：${truncate(outcome.error, 200)}`);
  if (outcome.status === undefined) return result('unknown', `${label} 未取得 HTTP 状态码，证据不足`);
  return undefined;
}

function jsonEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== typeof b || a === null || b === null) return false;
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((item, index) => jsonEqual(item, b[index]));
  }
  if (typeof a === 'object' && typeof b === 'object') {
    const left = a as Record<string, unknown>;
    const right = b as Record<string, unknown>;
    const keysA = Object.keys(left).sort();
    const keysB = Object.keys(right).sort();
    return keysA.length === keysB.length
      && keysA.every((key, index) => key === keysB[index] && jsonEqual(left[key], right[key]));
  }
  return false;
}

function firstDifference(expected: unknown, actual: unknown, path = '$'): { path: string; expected: unknown; actual: unknown } | undefined {
  if (jsonEqual(expected, actual)) return undefined;
  if (Array.isArray(expected) && Array.isArray(actual)) {
    const length = Math.max(expected.length, actual.length);
    for (let index = 0; index < length; index += 1) {
      const diff = firstDifference(expected[index], actual[index], `${path}[${index}]`);
      if (diff) return diff;
    }
  }
  if (typeof expected === 'object' && expected !== null && typeof actual === 'object' && actual !== null && !Array.isArray(expected) && !Array.isArray(actual)) {
    const left = expected as Record<string, unknown>;
    const right = actual as Record<string, unknown>;
    for (const key of [...new Set([...Object.keys(left), ...Object.keys(right)])].sort()) {
      const diff = firstDifference(left[key], right[key], `${path}.${key}`);
      if (diff) return diff;
    }
  }
  return { path, expected, actual };
}

function compareSortValues(a: unknown, b: unknown): number | undefined {
  if (typeof a === 'number' && typeof b === 'number' && Number.isFinite(a) && Number.isFinite(b)) return a - b;
  if (typeof a === 'string' && typeof b === 'string') return a.localeCompare(b);
  return undefined;
}

function stableKey(value: unknown): string {
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function withReset(deps: OracleExecutionDeps): Promise<string | undefined> {
  return deps.reset();
}

function evaluatePermission(
  config: PermissionEscalationOracleConfig,
  deps: OracleExecutionDeps,
  resetError: string | undefined,
): Promise<OracleRelationResult> | OracleRelationResult {
  if (resetError) return result('unknown', resetError);
  return (async () => {
    const control = await deps.runSpec('权限对照（高权限请求）', config.control);
    const controlError = outcomeError(control, '权限对照');
    if (controlError) return controlError;
    if (!ok2xx(control)) {
      return result('unknown', `高权限对照请求未成功（status=${control.status}），无法证明低权限越权判定`, {
        step: '权限对照', expected: '2xx', actual: control.status, request: specLabel(config.control), responsePreview: preview(control.text),
      });
    }
    const attempt = await deps.runSpec('权限尝试（低权限请求）', config.attempt);
    if (attempt.error) {
      return result('unknown', `低权限尝试请求执行失败（无法区分网络错误与拒绝）：${truncate(attempt.error, 200)}`, {
        step: '权限尝试', request: specLabel(config.attempt),
      });
    }
    if (attempt.status !== undefined && ok2xx(attempt)) {
      return result('fail', `越权：低权限请求成功（status=${attempt.status}），期望被拒绝 ${config.deniedStatuses.join('/')}`, {
        step: '权限尝试', expected: config.deniedStatuses, actual: attempt.status, request: specLabel(config.attempt), responsePreview: preview(attempt.text),
      });
    }
    if (attempt.status === undefined || !config.deniedStatuses.includes(attempt.status)) {
      return result('fail', `权限错误码不符合约定：期望 ${config.deniedStatuses.join('/')}，实际 ${attempt.status ?? '缺失'}`, {
        step: '权限尝试', expected: config.deniedStatuses, actual: attempt.status, request: specLabel(config.attempt), responsePreview: preview(attempt.text),
      });
    }
    return result('pass', `高权限对照 2xx，低权限尝试被拒绝（status=${attempt.status}）`);
  })();
}

function evaluateErrorContract(
  config: ErrorContractOracleConfig,
  deps: OracleExecutionDeps,
  resetError: string | undefined,
): Promise<OracleRelationResult> | OracleRelationResult {
  if (resetError) return result('unknown', resetError);
  return (async () => {
    for (const [index, testCase] of config.cases.entries()) {
      const label = testCase.name ?? `错误用例 #${index + 1}`;
      const outcome = await deps.runSpec(label, testCase.request);
      const error = outcomeError(outcome, label);
      if (error) return error;
      if (!testCase.expectedStatus.includes(outcome.status!)) {
        return result('fail', `${label} 状态码不符合错误码契约：期望 ${testCase.expectedStatus.join('/')}，实际 ${outcome.status}`, {
          step: label, expected: testCase.expectedStatus, actual: outcome.status, request: specLabel(testCase.request), responsePreview: preview(outcome.text),
        });
      }
      if (testCase.expectedErrorPath !== undefined) {
        const body = outcome.body;
        if (body === undefined || body === null) {
          return result('fail', `${label} 错误响应体为空，期望错误字段 ${testCase.expectedErrorPath}`, {
            step: label, expected: testCase.expectedErrorPath, actual: '(空响应体)', request: specLabel(testCase.request),
          });
        }
        const value = getPath(body, testCase.expectedErrorPath);
        if (testCase.expectedErrorValue !== undefined) {
          if (!jsonEqual(value, testCase.expectedErrorValue)) {
            return result('fail', `${label} 错误字段 ${testCase.expectedErrorPath} 不匹配：期望 ${preview(testCase.expectedErrorValue)}，实际 ${preview(value)}`, {
              step: label, path: testCase.expectedErrorPath, expected: testCase.expectedErrorValue, actual: value, request: specLabel(testCase.request), responsePreview: preview(outcome.text),
            });
          }
        } else if (value === undefined || value === null || value === '') {
          return result('fail', `${label} 错误字段 ${testCase.expectedErrorPath} 缺失或为空（最小反例）`, {
            step: label, path: testCase.expectedErrorPath, expected: '非空错误字段', actual: value, request: specLabel(testCase.request), responsePreview: preview(outcome.text),
          });
        }
      }
    }
    return result('pass', `${config.cases.length} 个错误码契约用例全部满足状态码与错误字段约定`);
  })();
}

function evaluatePagination(
  config: PaginationOrderOracleConfig,
  deps: OracleExecutionDeps,
  resetError: string | undefined,
): Promise<OracleRelationResult> | OracleRelationResult {
  if (resetError) return result('unknown', resetError);
  return (async () => {
    const items: unknown[] = [];
    for (const [pageIndex, page] of config.pages.entries()) {
      const label = page.name ?? `分页第 ${pageIndex + 1} 页`;
      const outcome = await deps.runSpec(label, page.request);
      const error = outcomeError(outcome, label);
      if (error) return error;
      if (!ok2xx(outcome)) {
        return result('unknown', `${label} 返回 ${outcome.status}，分页观测不完整`, {
          step: label, expected: '2xx', actual: outcome.status, request: specLabel(page.request), responsePreview: preview(outcome.text),
        });
      }
      if (outcome.body === undefined || outcome.body === null) {
        return result('unknown', `${label} 响应体为空，无法提取分页条目`);
      }
      const value = getPath(outcome.body, config.itemsPath);
      if (!Array.isArray(value)) {
        return result('unknown', `${label} 的 ${config.itemsPath} 不是数组，无法验证分页不变量`, {
          step: label, path: config.itemsPath, actual: typeof value,
        });
      }
      if (config.maxPageSize !== undefined && value.length > config.maxPageSize) {
        return result('fail', `${label} 页大小 ${value.length} 超过上界 ${config.maxPageSize}`, {
          step: label, expected: `<=${config.maxPageSize}`, actual: value.length, request: specLabel(page.request),
        });
      }
      items.push(...value);
    }
    if (config.expectedTotal !== undefined && items.length !== config.expectedTotal) {
      return result('fail', `分页条目总数 ${items.length} 不等于期望 ${config.expectedTotal}`, {
        step: '分页汇总', expected: config.expectedTotal, actual: items.length,
      });
    }
    if (config.unique) {
      const seen = new Map<string, number>();
      for (const [index, item] of items.entries()) {
        const key = config.idPath ? getPath(item, config.idPath) : item;
        if (key === undefined) {
          return result('fail', `第 ${index + 1} 项缺少唯一键路径 ${config.idPath}`, {
            step: `条目 #${index + 1}`, path: config.idPath, expected: '存在唯一键', actual: '(缺失)', responsePreview: preview(item),
          });
        }
        const serialized = stableKey(key);
        const previous = seen.get(serialized);
        if (previous !== undefined) {
          return result('fail', `分页出现重复条目：第 ${previous + 1} 项与第 ${index + 1} 项键相同（${preview(key)}）`, {
            step: `条目 #${index + 1}`, expected: '跨页唯一', actual: key, responsePreview: preview(item),
          });
        }
        seen.set(serialized, index);
      }
    }
    if (config.sortPath && config.order) {
      let previousValue: unknown;
      let hasPrevious = false;
      for (const [index, item] of items.entries()) {
        const value = getPath(item, config.sortPath);
        if (value === undefined) {
          return result('fail', `第 ${index + 1} 项缺少排序字段 ${config.sortPath}`, {
            step: `条目 #${index + 1}`, path: config.sortPath, expected: '存在排序字段', actual: '(缺失)', responsePreview: preview(item),
          });
        }
        if (hasPrevious) {
          const compared = compareSortValues(previousValue, value);
          if (compared === undefined) {
            return result('fail', `排序字段类型不可比较：${preview(previousValue)} vs ${preview(value)}`, {
              step: `条目 #${index + 1}`, path: config.sortPath, expected: config.order, actual: [previousValue, value],
            });
          }
          const outOfOrder = config.order === 'asc' ? compared > 0 : compared < 0;
          if (outOfOrder) {
            return result('fail', `分页排序违反 ${config.order} 顺序：第 ${index} 项 ${preview(previousValue)} 与第 ${index + 1} 项 ${preview(value)}`, {
              step: `条目 #${index + 1}`, path: config.sortPath, expected: config.order, actual: [previousValue, value], responsePreview: preview(item),
            });
          }
        }
        previousValue = value;
        hasPrevious = true;
      }
    }
    return result('pass', `${config.pages.length} 页共 ${items.length} 项；分页唯一性/排序/边界满足不变量${config.unique ? '（去重）' : ''}`);
  })();
}

function evaluateConcurrency(
  config: ConcurrencyRaceOracleConfig,
  deps: OracleExecutionDeps,
  resetError: string | undefined,
): Promise<OracleRelationResult> | OracleRelationResult {
  if (resetError) return result('unknown', resetError);
  return (async () => {
    const outcomes = await Promise.all(config.requests.map((spec, index) => deps.runSpec(`并发请求 #${index + 1}`, spec)));
    for (const [index, outcome] of outcomes.entries()) {
      if (outcome.error) {
        return result('unknown', `并发请求 #${index + 1} 执行失败：${truncate(outcome.error, 160)}`, {
          step: `并发请求 #${index + 1}`, request: specLabel(config.requests[index]!),
        });
      }
      if (config.requestStatuses) {
        if (!config.requestStatuses.includes(outcome.status!)) {
          return result('fail', `并发请求 #${index + 1} 状态码 ${outcome.status ?? '缺失'} 不在允许集合 ${config.requestStatuses.join('/')}`, {
            step: `并发请求 #${index + 1}`, expected: config.requestStatuses, actual: outcome.status, request: specLabel(config.requests[index]!), responsePreview: preview(outcome.text),
          });
        }
      } else if (!ok2xx(outcome)) {
        return result('fail', `并发请求 #${index + 1} 返回非 2xx 状态 ${outcome.status ?? '缺失'}`, {
          step: `并发请求 #${index + 1}`, expected: '2xx', actual: outcome.status, request: specLabel(config.requests[index]!), responsePreview: preview(outcome.text),
        });
      }
    }
    const state = await deps.runSpec('并发终态读取', config.state);
    const stateError = outcomeError(state, '并发终态读取');
    if (stateError) return stateError;
    if (!ok2xx(state)) {
      return result('unknown', `并发终态读取返回 ${state.status}，无法验证不变量`, {
        step: '并发终态', expected: '2xx', actual: state.status, request: specLabel(config.state), responsePreview: preview(state.text),
      });
    }
    const body = state.body;
    const hasExpected = config.expected !== undefined;
    const hasMax = config.maxItemsPath !== undefined;
    const hasUnique = config.uniquePath !== undefined;
    if (!hasExpected && !hasMax && !hasUnique) {
      return result('unknown', '并发关系未声明任何不变量（expected / max_items_path / unique_path），自动转人工复核');
    }
    if (config.expected !== undefined) {
      const actualValue = config.statePath ? getPath(body, config.statePath) : body;
      const diff = firstDifference(config.expected, actualValue, config.statePath ? `$.${config.statePath}` : '$');
      if (diff) {
        return result('fail', `并发终态违反期望不变量：${diff.path} 期望 ${preview(diff.expected)}，实际 ${preview(diff.actual)}`, {
          step: '并发终态', path: diff.path, expected: diff.expected, actual: diff.actual, responsePreview: preview(body),
        });
      }
    }
    if (config.maxItemsPath !== undefined) {
      const value = getPath(body, config.maxItemsPath);
      if (!Array.isArray(value)) {
        return result('unknown', `并发终态 ${config.maxItemsPath} 不是数组，无法验证上限不变量`);
      }
      if (value.length > config.maxItems!) {
        return result('fail', `并发终态 ${config.maxItemsPath} 数量 ${value.length} 超过上限 ${config.maxItems}（并发竞态）`, {
          step: '并发终态', path: config.maxItemsPath, expected: `<=${config.maxItems}`, actual: value.length, responsePreview: preview(value),
        });
      }
    }
    if (config.uniquePath !== undefined) {
      const value = getPath(body, config.uniquePath);
      if (!Array.isArray(value)) {
        return result('unknown', `并发终态 ${config.uniquePath} 不是数组，无法验证唯一性不变量`);
      }
      const seen = new Set<string>();
      for (const [index, item] of value.entries()) {
        const key = stableKey(item);
        if (seen.has(key)) {
          return result('fail', `并发终态 ${config.uniquePath} 出现重复项（第 ${index + 1} 项，并发竞态）`, {
            step: '并发终态', path: `${config.uniquePath}[${index}]`, expected: '唯一', actual: item, responsePreview: preview(value),
          });
        }
        seen.add(key);
      }
    }
    return result('pass', `并发 ${outcomes.length} 个请求后终态满足声明的不变量${hasExpected ? '（期望值/唯一性/上限）' : ''}`);
  })();
}

function evaluateRetry(
  config: RetryTimeoutOracleConfig,
  deps: OracleExecutionDeps,
  resetError: string | undefined,
): Promise<OracleRelationResult> | OracleRelationResult {
  if (resetError) return result('unknown', resetError);
  return (async () => {
    const timings: number[] = [];
    for (const [index, step] of config.steps.entries()) {
      const label = step.name ?? `重试/时序步骤 #${index + 1}`;
      const startedAt = Date.now();
      const outcome = await deps.runSpec(label, step.request);
      const elapsed = Date.now() - startedAt;
      timings.push(elapsed);
      if (outcome.error) {
        return result('unknown', `${label} 请求执行失败，无法判定重试/超时语义：${truncate(outcome.error, 180)}`, {
          step: label, request: specLabel(step.request),
        });
      }
      if (outcome.status === undefined || !step.expectedStatus.includes(outcome.status)) {
        return result('fail', `${label} 状态码不符合重试/取消语义：期望 ${step.expectedStatus.join('/')}，实际 ${outcome.status ?? '缺失'}`, {
          step: label, expected: step.expectedStatus, actual: outcome.status, request: specLabel(step.request), responsePreview: preview(outcome.text),
        });
      }
      if (step.minMs !== undefined && elapsed < step.minMs) {
        return result('fail', `${label} 耗时 ${elapsed}ms 早于下界 ${step.minMs}ms（重试过快/超时取消过早）`, {
          step: label, expected: `>=${step.minMs}ms`, actual: `${elapsed}ms`, request: specLabel(step.request),
        });
      }
      if (step.maxMs !== undefined && elapsed > step.maxMs) {
        return result('fail', `${label} 耗时 ${elapsed}ms 超过上界 ${step.maxMs}ms（超时/取消未生效）`, {
          step: label, expected: `<=${step.maxMs}ms`, actual: `${elapsed}ms`, request: specLabel(step.request),
        });
      }
      if (step.bodyPath !== undefined) {
        const value = getPath(outcome.body ?? {}, step.bodyPath);
        if (step.bodyValue !== undefined) {
          if (!jsonEqual(value, step.bodyValue)) {
            return result('fail', `${label} 响应字段 ${step.bodyPath} 不匹配：期望 ${preview(step.bodyValue)}，实际 ${preview(value)}`, {
              step: label, path: step.bodyPath, expected: step.bodyValue, actual: value, request: specLabel(step.request), responsePreview: preview(outcome.text),
            });
          }
        } else if (value === undefined || value === null || value === '') {
          return result('fail', `${label} 响应字段 ${step.bodyPath} 缺失或为空`, {
            step: label, path: step.bodyPath, expected: '非空字段', actual: value, request: specLabel(step.request), responsePreview: preview(outcome.text),
          });
        }
      }
    }
    return result('pass', `${config.steps.length} 个重试/超时/取消步骤状态码、时序与响应字段全部满足约定（耗时 ${timings.join('/')}ms）`);
  })();
}

export async function executeOracleRelation(
  relation: MetamorphicRelationConfig,
  deps: OracleExecutionDeps,
): Promise<OracleRelationResult> {
  if (!relation.oracle) return result('unknown', `关系类型 ${relation.type} 缺少 oracle 配置，无法判定`);
  const resetError = await withReset(deps);
  switch (relation.type) {
    case 'permission_escalation':
      return await evaluatePermission(relation.oracle as PermissionEscalationOracleConfig, deps, resetError);
    case 'error_contract':
      return await evaluateErrorContract(relation.oracle as ErrorContractOracleConfig, deps, resetError);
    case 'pagination_order':
      return await evaluatePagination(relation.oracle as PaginationOrderOracleConfig, deps, resetError);
    case 'concurrency_race':
      return await evaluateConcurrency(relation.oracle as ConcurrencyRaceOracleConfig, deps, resetError);
    case 'retry_timeout':
      return await evaluateRetry(relation.oracle as RetryTimeoutOracleConfig, deps, resetError);
    default:
      return result('unknown', `关系类型 ${relation.type} 无对应预言机，自动转人工复核`);
  }
}