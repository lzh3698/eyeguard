import type { StateMachineTemplateConfig } from '../types.js';

export const FORMAL_SCHEMA = 'eyguard.formal/1';

export const FORMAL_BOUNDARY = '形式化模型检查只验证声明的有限模型（三态聚合或状态机转移图），不证明 TypeScript 实现与模型逐行一致，也不覆盖模型外行为。TLC 的「无错误」只表示在该模型与参数内未找到反例；超时、模型过大或工具链缺失一律不视为通过。';

export type FormalCheckStatus = 'pass' | 'needs_review' | 'blocked';

export interface FormalStateMachineModel {
  name: string;
  transitions: Array<[string, string]>;
  initial?: string;
  terminal?: string[];
}

export interface StateMachineAnalysis {
  states: string[];
  initial: string;
  initialInferred: boolean;
  terminals: string[];
  terminalInferred: boolean;
  reachable: string[];
  unreachable: string[];
  deadlocks: string[];
  nondeterministic: Array<{ state: string; targets: string[] }>;
  livelocks: string[];
  notes: string[];
  reviewReasons: string[];
}

export interface GeneratedTla {
  moduleName: string;
  spec: string;
  config: string;
  analysis: StateMachineAnalysis;
  model: FormalStateMachineModel;
}

export interface TlcStats {
  generatedStates?: number;
  distinctStates?: number;
  depth?: number;
}

export type TlcOutcomeKind = 'pass' | 'deadlock' | 'invariant_violation' | 'error' | 'timeout';

export interface TlcOutcome {
  kind: TlcOutcomeKind;
  reason: string;
  version?: string;
  stats: TlcStats;
  invariant?: string;
  trace: string[];
  exitCode?: number | null;
}

export interface FormalCheck {
  id: string;
  title: string;
  source: 'builtin' | 'state_machine' | 'tla_file';
  status: FormalCheckStatus;
  reason: string;
  moduleName?: string;
  declaredStates?: number;
  findings?: string[];
  trace?: string[];
  stats?: TlcStats;
}

export interface FormalToolchain {
  available: boolean;
  javaPath?: string;
  jarPath?: string;
  tlcVersion?: string;
  missing?: string;
}

export interface FormalReport {
  schema: typeof FORMAL_SCHEMA;
  version: 1;
  project: string;
  generatedAt: string;
  toolchain: FormalToolchain;
  boundary: string;
  checks: FormalCheck[];
  verdict: FormalCheckStatus;
  reasons: string[];
  artifacts?: { dir: string; json: string; markdown: string };
}

export function stateMachineModel(
  name: string,
  template: StateMachineTemplateConfig,
): FormalStateMachineModel {
  return {
    name,
    transitions: template.transitions,
    ...(template.initial ? { initial: template.initial } : {}),
    ...(template.terminal ? { terminal: template.terminal } : {}),
  };
}
