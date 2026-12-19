import type { Verdict } from '../types.js';

export const SOAK_SCHEMA_VERSION = 'eyeguard.soak/1';

export type SoakStatus = 'running' | 'completed' | 'stopped' | 'interrupted' | 'paused' | 'failed';
export type SoakStopReason = 'max_runs' | 'duration' | 'stop_on_verdict' | 'signal' | 'segment' | 'run_error' | 'internal_error';

export interface SoakPlan {
  maxRuns: number | null;
  durationMs: number | null;
  intervalMs: number;
  stopOnVerdict: 'needs_review' | 'block' | null;
  scene: string | null;
  lifecycle: 'per_run' | 'external';
  baselinePolicy: 'candidate_only';
}

export interface SoakRound {
  index: number;
  execution: 'completed' | 'error';
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  runId?: string;
  verdict?: Verdict;
  sceneCount: number;
  passedScenes: number;
  needsReviewScenes: number;
  blockedScenes: number;
  issues: number;
  costUsd?: number;
  unpricedCalls: number;
  perfP95Ms?: number;
  runnerRssMb: number;
  runDir?: string;
  resultJson?: string;
  reportMarkdown?: string;
  reportHtml?: string;
  error?: string;
}

export interface SoakStats {
  min: number;
  avg: number;
  p95: number;
  max: number;
}

export interface SoakSummary {
  totalRounds: number;
  completedRuns: number;
  pass: number;
  needsReview: number;
  blocked: number;
  errors: number;
  issues: number;
  costUsd?: number;
  unpricedCalls: number;
  costComplete: boolean;
  runDurationMs?: SoakStats;
  runnerRssMb?: SoakStats;
  runnerRssGrowthMb?: number;
  perfP95MaxMs?: number;
  verdictChanges: number;
  recoveredRuns: number;
  maxNonPassStreak: number;
}

export interface SoakArtifacts {
  dir: string;
  json: string;
  markdown: string;
  html: string;
}

export interface SoakReport {
  schemaVersion: typeof SOAK_SCHEMA_VERSION;
  soakId: string;
  project: string;
  type: string;
  configPath: string;
  status: SoakStatus;
  stopReason?: SoakStopReason;
  verdict: Verdict | null;
  startedAt: string;
  endedAt?: string;
  durationMs: number;
  plan: SoakPlan;
  summary: SoakSummary;
  rounds: SoakRound[];
  artifacts: SoakArtifacts;
  error?: string;
}
