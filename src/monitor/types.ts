import type { Verdict } from '../types.js';

export const MONITOR_SCHEMA_VERSION = 'eyeguard.monitor/1';
export const MONITOR_REGRESSION_SCHEMA_VERSION = 'eyeguard.monitor.regression/1';

export type MonitorStatus = 'running' | 'completed' | 'interrupted';
export type MonitorAlertSeverity = 'needs_review' | 'blocked';
export type MonitorAlertKind = 'verdict' | 'error' | 'slo';
export type MonitorDelivery = 'ok' | 'failed' | 'skipped';

export interface MonitorAlert {
  round: number;
  kind: MonitorAlertKind;
  severity: MonitorAlertSeverity;
  message: string;
  runId?: string;
  scene?: string;
  delivered?: MonitorDelivery;
  deliveryError?: string;
}

export interface MonitorRound {
  index: number;
  execution: 'completed' | 'error';
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  runId?: string;
  verdict?: Verdict | null;
  sceneCount: number;
  passed: number;
  needsReview: number;
  blocked: number;
  issues: number;
  perfP95Ms?: number;
  runDir?: string;
  error?: string;
}

export interface MonitorRegressionSeed {
  scene: string;
  verdict: Verdict;
  reasons: string[];
  firstSeenAt: string;
  lastSeenAt: string;
  occurrences: number;
  lastRunId: string;
  monitorIds: string[];
}

export interface MonitorRegressionFile {
  schema: typeof MONITOR_REGRESSION_SCHEMA_VERSION;
  updatedAt: string;
  seeds: MonitorRegressionSeed[];
}

export interface MonitorSummary {
  runs: number;
  pass: number;
  needsReview: number;
  blocked: number;
  errors: number;
  alerts: number;
  deliveredAlerts: number;
  deliveryFailures: number;
  consecutiveAlerts: number;
  sloBreaches: number;
  lastVerdict: Verdict | null;
  regressionScenes: number;
}

export interface MonitorArtifacts {
  dir: string;
  json: string;
  markdown: string;
  /** 只有实际写入项目级回归种子文件时才存在（--no-regression 时为 undefined）。 */
  regressionSeeds?: string;
}

export interface MonitorReport {
  schemaVersion: typeof MONITOR_SCHEMA_VERSION;
  monitorId: string;
  project: string;
  type: string;
  configPath: string;
  target: string;
  targetOverridden: boolean;
  webhookHost?: string;
  status: MonitorStatus;
  verdict: Verdict | null;
  startedAt: string;
  endedAt?: string;
  durationMs: number;
  summary: MonitorSummary;
  alerts: MonitorAlert[];
  rounds: MonitorRound[];
  regressionSeeds: MonitorRegressionSeed[];
  artifacts: MonitorArtifacts;
  boundary: string;
}
