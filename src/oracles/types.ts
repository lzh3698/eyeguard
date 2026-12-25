// E-103 API/状态/业务预言机：权限越权、错误码契约、分页排序边界、并发竞态、重试/超时/取消语义。
// 关系作为 metamorphic 模板扩展接入；未声明不变量/证据不足时自动 unknown 转人工，不伪造通过或失败。
import type { MetamorphicRequestSpec } from '../types.js';

export const ORACLE_RELATION_TYPES = [
  'permission_escalation',
  'error_contract',
  'pagination_order',
  'concurrency_race',
  'retry_timeout',
] as const;

export type OracleRelationType = (typeof ORACLE_RELATION_TYPES)[number];

export function isOracleRelationType(type: string): type is OracleRelationType {
  return (ORACLE_RELATION_TYPES as readonly string[]).includes(type);
}

export interface PermissionEscalationOracleConfig {
  control: MetamorphicRequestSpec;
  attempt: MetamorphicRequestSpec;
  deniedStatuses: number[];
}

export interface ErrorContractCase {
  name?: string;
  request: MetamorphicRequestSpec;
  expectedStatus: number[];
  expectedErrorPath?: string;
  expectedErrorValue?: unknown;
}

export interface ErrorContractOracleConfig {
  cases: ErrorContractCase[];
}

export interface PaginationPage {
  name?: string;
  request: MetamorphicRequestSpec;
}

export interface PaginationOrderOracleConfig {
  pages: PaginationPage[];
  itemsPath: string;
  idPath?: string;
  sortPath?: string;
  order?: 'asc' | 'desc';
  maxPageSize?: number;
  expectedTotal?: number;
  unique: boolean;
}

export interface ConcurrencyRaceOracleConfig {
  requests: MetamorphicRequestSpec[];
  state: MetamorphicRequestSpec;
  statePath?: string;
  expected?: unknown;
  maxItemsPath?: string;
  maxItems?: number;
  uniquePath?: string;
  requestStatuses?: number[];
}

export interface RetryTimeoutStep {
  name?: string;
  request: MetamorphicRequestSpec;
  expectedStatus: number[];
  minMs?: number;
  maxMs?: number;
  bodyPath?: string;
  bodyValue?: unknown;
}

export interface RetryTimeoutOracleConfig {
  steps: RetryTimeoutStep[];
}

export type OracleRelationSpec =
  | PermissionEscalationOracleConfig
  | ErrorContractOracleConfig
  | PaginationOrderOracleConfig
  | ConcurrencyRaceOracleConfig
  | RetryTimeoutOracleConfig;

export interface OracleCounterexample {
  step?: string;
  expected?: unknown;
  actual?: unknown;
  request?: string;
  responsePreview?: string;
  path?: string;
}

export interface OracleRelationResult {
  status: 'pass' | 'fail' | 'unknown';
  detail: string;
  counterexample?: OracleCounterexample;
}

export interface OracleExecutionDeps {
  runSpec: (label: string, spec: MetamorphicRequestSpec) => Promise<import('../adapters/api.js').ApiRequestOutcome>;
  reset: () => Promise<string | undefined>;
}