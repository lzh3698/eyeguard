import type {
  ConsoleIssue,
  ExplorerAction,
  ExplorerFinding,
  NetworkIssue,
  PageErrorIssue,
} from '../types.js';

export type FindingSignal =
  | 'dead_button'
  | 'console_error'
  | 'page_error'
  | 'network_failure'
  | 'invariant'
  | 'action_failed'
  | 'dialog'
  | 'visual';

export interface FindingTrigger {
  signal: FindingSignal;
  actionDepth: number;
  selector?: string;
  check?: string;
  matchText?: string;
}

export interface InternalFinding {
  finding: ExplorerFinding;
  trigger?: FindingTrigger;
  sequence?: ExplorerAction[];
  stateLabel?: string;
  screenshot?: string;
}

export interface ReproBudget {
  remaining: number;
}

export type ReproResult = 'reproduced' | 'not_reproduced' | 'budget';

export type ReplayPhase = 'initial' | 'confirm' | 'minimize';

export interface ReplayRequest {
  method: string;
  url: string;
  resourceType: string;
}

export interface ReplayAttempt {
  run: number;
  phase: ReplayPhase;
  mode: 'path' | 'sequence';
  actions: string[];
  result: ReproResult;
  durationMs: number;
  stepsExecuted: number;
  url?: string;
  error?: string;
  consoleErrors: ConsoleIssue[];
  pageErrors: PageErrorIssue[];
  networkFailures: NetworkIssue[];
  dialogs: Array<{ type: string; message: string }>;
  requests: ReplayRequest[];
  warnings: string[];
  screenshot?: Buffer;
}

export interface ReplayRunSummary {
  run: number;
  phase: 'initial' | 'confirm';
  result: ReproResult;
  steps: number;
  durationMs: number;
  url?: string;
  screenshot?: string;
}

export type BugStability =
  | 'stable'
  | 'unstable'
  | 'not_reproduced'
  | 'inconclusive'
  | 'unverified';

export interface BugEvidencePaths {
  dir: string;
  trace: string;
  console: string;
  network: string;
  runLog: string;
  screenshots: string[];
  video?: string;
}
