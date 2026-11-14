export type Verdict = 'pass' | 'needs_review' | 'blocked';

export type CheckType = 'deterministic' | 'vision' | 'subjective' | 'uncompiled';

export type CheckStatus = 'pass' | 'fail' | 'unknown' | 'manual' | 'uncompiled' | 'not_run';

export type CheckKind =
  | 'expr'
  | 'console_errors_absent'
  | 'no_network_failures'
  | 'vision_pending'
  | 'subjective_manual'
  | 'uncompiled';

export interface IgnoreRegion {
  name?: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Viewport {
  width: number;
  height: number;
}

export interface BaselineConfig {
  dir: string;
  requireApproval: boolean;
  driftAlertRuns: number;
}

export interface DiffConfig {
  pixelThreshold: number;
  pixelmatchThreshold: number;
  ignoreRegions: IgnoreRegion[];
}

export interface CaptureConfig {
  consoleErrors: boolean;
  networkFailures: boolean;
  ignoreNetworkPatterns: string[];
  fullPage: boolean;
  stabilize: boolean;
  timeoutMs: number;
}

export interface GateConfig {
  allowUnknown: boolean;
  requireAllChecksCompiled: boolean;
}

export type ActionConfig =
  | { kind: 'goto'; url: string }
  | { kind: 'wait'; ms: number }
  | { kind: 'screenshot'; name: string }
  | { kind: 'click'; selector: string }
  | { kind: 'fill'; selector: string; value: string }
  | { kind: 'press'; key: string }
  | { kind: 'scroll'; x: number; y: number; selector?: string }
  | { kind: 'assert'; text: string }
  | { kind: 'unsupported'; raw: unknown; reason: string };

export interface CheckConfig {
  type?: string;
  expr?: string;
  text?: string;
  description?: string;
}

export interface SceneConfig {
  name: string;
  actions: ActionConfig[];
  checks: CheckConfig[];
}

export interface Config {
  project: string;
  type: 'web';
  baseUrl: string;
  startCommand?: string;
  readyWaitMs: number;
  browser: 'msedge' | 'chromium';
  headless: boolean;
  viewport: Viewport;
  baseline: BaselineConfig;
  diff: DiffConfig;
  capture: CaptureConfig;
  gate: GateConfig;
  scenes: SceneConfig[];
  configPath: string;
  configDir: string;
  raw: unknown;
}

export interface CompiledCheck {
  id: string;
  source: 'check' | 'action';
  type: CheckType;
  kind: CheckKind;
  description: string;
  expr?: string;
  reason?: string;
}

export interface CheckResult {
  id: string;
  source: 'check' | 'action';
  type: CheckType;
  kind: CheckKind;
  description: string;
  status: CheckStatus;
  detail?: string;
  expr?: string;
}

export interface ConsoleIssue {
  text: string;
  location?: string;
}

export interface PageErrorIssue {
  text: string;
  stack?: string;
}

export type NetworkIssueKind = 'http_error' | 'request_failed';

export interface NetworkIssue {
  url: string;
  kind: NetworkIssueKind;
  status?: number;
  errorText?: string;
  resourceType?: string;
}

export interface CaptureResult {
  consoleErrors: ConsoleIssue[];
  pageErrors: PageErrorIssue[];
  networkFailures: NetworkIssue[];
  warnings: string[];
}

export type DiffStatus =
  | 'compared'
  | 'no_screenshot'
  | 'no_baseline'
  | 'size_mismatch'
  | 'error';

export interface DiffResult {
  status: DiffStatus;
  threshold: number;
  ratio?: number;
  diffPixels?: number;
  totalPixels?: number;
  ignoredPixels?: number;
  width?: number;
  height?: number;
  baselineImage?: string;
  currentImage?: string;
  diffImage?: string;
  message?: string;
}

export type BaselineStatus = 'approved' | 'candidate' | 'missing' | 'mismatch';

export interface BaselineInfo {
  status: BaselineStatus;
  approvedAt?: string;
  approvedBy?: string;
  runId?: string;
  viewport?: [number, number];
  message?: string;
}

export interface ActionTrace {
  index: number;
  action: string;
  ok: boolean;
  durationMs: number;
  error?: string;
}

export interface SceneResult {
  name: string;
  verdict: Verdict;
  reasons: string[];
  startedAt: string;
  durationMs: number;
  actions: ActionTrace[];
  checks: CheckResult[];
  capture: CaptureResult;
  diff: DiffResult;
  baseline: BaselineInfo;
  screenshots: string[];
  currentImage?: string;
  error?: string;
}

export interface RunSummary {
  sceneCount: number;
  passed: number;
  needsReview: number;
  blocked: number;
  deterministicFailures: number;
  consoleErrors: number;
  networkFailures: number;
  uncompiled: number;
  unknown: number;
  diffExceeded: number;
  manualChecks: number;
}

export interface RunEnvironment {
  node: string;
  platform: string;
  browser: string;
  viewport: [number, number];
}

export interface RunArtifacts {
  runDir: string;
  resultJson: string;
  reportMd: string;
  reportHtml: string;
  configSnapshot: string;
}

export interface RunResult {
  schemaVersion: string;
  runId: string;
  project: string;
  createdAt: string;
  finishedAt?: string;
  verdict: Verdict;
  verdictLabel: string;
  reasons: string[];
  scenes: SceneResult[];
  summary: RunSummary;
  environment: RunEnvironment;
  artifacts: RunArtifacts;
}

export interface BatchResult {
  result: RunResult;
  runDir: string;
}
