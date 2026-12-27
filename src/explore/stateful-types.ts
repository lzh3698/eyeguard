import type { ExplorerAction } from '../types.js';

export interface ExplorerCookieSession {
  name: string;
  value: string;
  url?: string;
  domain?: string;
  path?: string;
  httpOnly?: boolean;
  secure?: boolean;
  sameSite?: 'Strict' | 'Lax' | 'None';
}

export interface ExplorerSessionConfig {
  /** 相对 configDir 的 Playwright storageState JSON 路径（可含 cookies/origins/localStorage） */
  storageState?: string;
  cookies?: ExplorerCookieSession[];
  localStorage?: Record<string, string>;
}

export interface ExplorerRoleConfig extends ExplorerSessionConfig {
  name: string;
  startPath?: string;
}

export interface ExplorerSqliteConfig {
  /** 相对 configDir 的 SQLite 数据库文件路径，启动前可执行 initSql 初始化 */
  sqlitePath: string;
  initSql?: string[];
}

export interface ExplorerFlowConfig {
  name: string;
  steps: ExplorerAction[];
}

export interface ExplorerStatefulConfig {
  /** model=现有模型引导；deterministic=纯确定性爬取（无需 provider）；hybrid=确定性爬取 + 模型引导 */
  crawlMode?: 'model' | 'deterministic' | 'hybrid';
  startPath?: string;
  /** 确定性/模型填表时的固定输入值（按 selector 或字段 name 匹配） */
  fillValues?: Record<string, string>;
  session?: ExplorerSessionConfig;
  roles?: ExplorerRoleConfig[];
  database?: ExplorerSqliteConfig;
  flows?: ExplorerFlowConfig[];
}

export interface ExplorerUnreachableReason {
  kind:
    | 'budget_steps'
    | 'budget_minutes'
    | 'budget_tokens'
    | 'model_finished'
    | 'no_elements'
    | 'action_failed'
    | 'invalid_model_target'
    | 'database_error'
    | 'unattempted_action'
    | 'session_error'
    | 'flow_error';
  stateId?: string;
  action?: string;
  detail: string;
}

export interface ExplorerRoleCoverage {
  role: string;
  states: number;
  steps: number;
  transitions: number;
  unreachable: number;
}

export interface ExplorerStateCoverageReport {
  schema: 'eyguard.explore-coverage/1';
  crawlMode: 'model' | 'deterministic' | 'hybrid';
  deterministicSteps: number;
  modelSteps: number;
  statesReached: number;
  transitionsDiscovered: number;
  transitionsAttempted: number;
  availableActions: number;
  attemptedActions: number;
  transitionCoverage: number;
  roleCoverage: ExplorerRoleCoverage[];
  database?: { path: string; initialized: boolean; statements: number; error?: string };
  unreachableReasons: ExplorerUnreachableReason[];
  boundary: string;
}
