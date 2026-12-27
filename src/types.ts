export type Verdict = 'pass' | 'needs_review' | 'blocked';
import type { ReviewCoverageConfig, ReviewCoverageReport } from './review-coverage/types.js';

export type ProjectType =
  | 'web'
  | 'api'
  | 'cli'
  | 'desktop'
  | 'game2d'
  | 'game3d'
  | 'library'
  | 'perf'
  | 'embedded';

export type AdapterId = ProjectType;

export type AdapterReliabilityLevel = 'high' | 'medium-high' | 'medium' | 'low';

/** 能力成熟度：只有 stable 计入深度分；beta/experimental 必须显式标注。 */
export type AdapterMaturity = 'stable' | 'beta' | 'experimental';

export interface AdapterDeclaration {
  id: AdapterId;
  name: string;
  maturity: AdapterMaturity;
  reliability: AdapterReliabilityLevel;
  reliability_notes: string[];
  human_in_loop: string[];
}

export type CheckType =
  | 'deterministic'
  | 'protocol'
  | 'metric'
  | 'vision'
  | 'subjective'
  | 'probe'
  | 'uncompiled';

export type CheckStatus =
  | 'pass'
  | 'fail'
  | 'unknown'
  | 'manual'
  | 'uncompiled'
  | 'not_run'
  | 'not_applicable';

export type IssueSeverity = 'low' | 'medium' | 'high';
export type SecuritySeverity = 'critical' | 'high' | 'medium' | 'low' | 'info';
export type SecurityMode = 'audit' | 'enforce';
export type SecurityScannerId =
  | 'secrets'
  | 'sast'
  | 'dependencies'
  | 'sbom'
  | 'licenses'
  | 'container'
  | 'iac'
  | 'dast'
  | 'fuzz'
  | 'external';
export type SecurityFindingStatus = 'open' | 'accepted' | 'false_positive' | 'fixed';

export interface SecurityFinding {
  id: string;
  scanner: SecurityScannerId | string;
  ruleId: string;
  title: string;
  description: string;
  severity: SecuritySeverity;
  confidence: number;
  status: SecurityFindingStatus;
  fingerprint: string;
  cwe?: string[];
  cve?: string[];
  package?: string;
  file?: string;
  line?: number;
  url?: string;
  method?: string;
  evidence?: string;
  remediation?: string;
  firstSeenAt?: string;
  lastSeenAt?: string;
}

export interface SecurityException {
  fingerprint: string;
  reason: string;
  approvedBy: string;
  approvedAt: string;
  approvalReference: string;
  expiresAt: string;
  allowCritical?: boolean;
  signature?: string;
}

export interface ExternalSecurityScannerConfig {
  name: string;
  enabled: boolean;
  required: boolean;
  image: string;
  command: string[];
  format: 'sarif' | 'semgrep' | 'trivy' | 'osv' | 'gitleaks' | 'text';
  network?: 'none' | 'bridge' | 'host';
  timeoutMs?: number;
  env?: Record<string, string>;
  reportPath?: string;
}

export type GateProfile = 'standard' | 'release';

export interface SecuritySandboxConfig {
  mode: 'docker' | 'podman' | 'host';
  image: string;
  allowHostExecution: boolean;
  network: 'none' | 'bridge' | 'host';
  memoryMb: number;
  cpus: number;
  pidsLimit: number;
  user: string;
}

export interface SecurityAuthorizationConfig {
  enabled: boolean;
  reference?: string;
  allowedHosts: string[];
  allowProduction: boolean;
  maxRequests: number;
  ratePerSecond: number;
}

export interface SecurityIdentityConfig {
  name: string;
  headers: Record<string, string>;
  cookies: Record<string, string>;
}

export interface SecurityObjectConfig {
  name: string;
  path: string;
  ownerIdentity: string;
  otherIdentity: string;
  ownerId: string;
  otherId: string;
}

export interface SecurityFuzzConfig {
  enabled: boolean;
  method: string;
  path: string;
  seedBody?: unknown;
  maxRequests: number;
  timeoutMs: number;
}

export interface SecurityLicensePolicy {
  allowed: string[];
  denied: string[];
  review: string[];
  failOnUnknown: boolean;
}

export interface SecurityUploadConfig {
  enabled: boolean;
  path: string;
  field: string;
  filename: string;
  allowedContentTypes: string[];
}

export interface SecurityDastConfig {
  enabled: boolean;
  active: boolean;
  timeoutMs: number;
  identities: SecurityIdentityConfig[];
  protectedPaths: string[];
  objects: SecurityObjectConfig[];
  ssrfCallbackUrl?: string;
  upload: SecurityUploadConfig;
  fuzz: SecurityFuzzConfig;
}

export interface SecurityDependencyDatabaseConfig {
  mode: 'builtin' | 'osv';
  endpoint: string;
  timeoutMs: number;
  maxQueries: number;
}

export interface SecurityConfig {
  enabled: boolean;
  mode: SecurityMode;
  failClosed: boolean;
  blockSeverities: SecuritySeverity[];
  reviewSeverities: SecuritySeverity[];
  requiredScanners: SecurityScannerId[];
  exceptionsPath: string;
  sandbox: SecuritySandboxConfig;
  dependencyDatabase: SecurityDependencyDatabaseConfig;
  authorization: SecurityAuthorizationConfig;
  redactEvidence: boolean;
  licensePolicy: SecurityLicensePolicy;
  externalScanners: ExternalSecurityScannerConfig[];
  dast: SecurityDastConfig;
}

export interface SecurityScannerResult {
  id: string;
  status: 'pass' | 'findings' | 'error' | 'skipped';
  required: boolean;
  findingCount: number;
  durationMs: number;
  reason?: string;
  toolVersion?: string;
}
export interface SecurityRunResult {
  schemaVersion: string;
  status: 'checked' | 'error' | 'disabled';
  mode: SecurityMode;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  target?: string;
  sandbox: {
    mode: SecuritySandboxConfig['mode'];
    available: boolean;
    reason?: string;
  };
  scanners: SecurityScannerResult[];
  findings: SecurityFinding[];
  summary: {
    critical: number;
    high: number;
    medium: number;
    low: number;
    info: number;
    open: number;
    accepted: number;
    falsePositive: number;
    scannerErrors: number;
    requiredMissing: number;
  };
  verdictImpact: 'none' | 'needs_review' | 'blocked';
  reasons: string[];
  artifacts: {
    json: string;
    sarif: string;
    sbom?: string;
  };
}


export type VisionVerdict = 'pass' | 'fail' | 'unknown';

export type CheckKind =
  | 'expr'
  | 'console_errors_absent'
  | 'no_network_failures'
  | 'probe_expr'
  | 'vision_pending'
  | 'subjective_manual'
  | 'uncompiled'
  | 'contract'
  | 'invariant'
  | 'state_machine'
  | 'metamorphic';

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

export interface DesktopRecordConfig {
  intervalMs: number;
  maxFrames: number;
  maxDurationMs: number;
}

export interface RecordConfig {
  video: boolean;
  keyframes: number;
  ffmpegPath?: string;
  desktop: DesktopRecordConfig;
}

export interface VideoRuntime {
  enabled: boolean;
  ffmpegPath?: string;
  reason?: string;
}

export interface TemporalConfig {
  frameCount: number;
  intervalMs: number;
  changeThreshold: number;
  vlmAdvisory: boolean;
  timeline: TimelineConfig;
}

export interface TimelineConfig {
  mode: 'raf' | 'step' | 'screencast';
  fps: number;
  durationMs: number;
  blockCols: number;
  blockRows: number;
  region: { x: number; y: number; w: number; h: number };
  selector: string;
  channels: 'luma' | 'luma_chroma';
  maxWidth: number;
  flickerMinHz: number;
  flickerMaxHz: number;
  flickerMinAmplitude: number;
  flickerMinCycles: number;
  jitterStd: number;
  motionFilter: boolean;
  adaptiveThreshold: boolean;
  subBlock: boolean;
  subBlockMinAmplitude: number;
  driftMinDelta: number;
  driftMinRsquared: number;
  driftScope: 'local' | 'all';
}

export type RecordingStatus = 'recorded' | 'error';

export interface RecordingResult {
  status: RecordingStatus;
  video?: string;
  keyframes: string[];
  reason?: string;
  warning?: string;
}

export type TemporalAnomalyKind =
  | 'sudden_change'
  | 'local_change'
  | 'flash_white'
  | 'flash_black'
  | 'solid_frame'
  | 'flicker'
  | 'color_flicker'
  | 'jitter'
  | 'stutter'
  | 'drift'
  | 'param_jitter'
  | 'replay_mismatch'
  | 'script_missing'
  | 'script_unexpected'
  | 'script_mismatch';

export interface TemporalFrame {
  index: number;
  timestampMs: number;
  image: string;
}

export interface TemporalAnomaly {
  kind: TemporalAnomalyKind;
  severity: IssueSeverity;
  description: string;
  frameIndex: number;
  runIndex?: number;
  ratio?: number;
  region?: { col: number; row: number };
  frequencyHz?: number;
  amplitude?: number;
}

export interface TimelineSamplingInfo {
  frames: number;
  durationMs: number;
  effectiveFps: number;
  expectedFps: number;
  minHz: number;
  maxHz: number;
  requiredMinFps: number;
  requiredMaxFps: number;
  coveredMaxHz: number;
  sufficient: boolean;
  complete: boolean;
  reason?: string;
  coverageNote?: string;
}

export interface TimelineCoverage {
  declaredMinHz: number;
  declaredMaxHz: number;
  coveredMaxHz: number;
  requiredMinFps: number;
  requiredMaxFps: number;
  complete: boolean;
  insufficientRuns: number;
  partialRuns: number;
  note?: string;
}

export type TimelineSuppressionReason =
  | 'global_shift'
  | 'motion_propagation'
  | 'global_drift'
  | 'periodic_dedup';

export interface TimelineSuppressedCandidate {
  kind: 'flicker' | 'jitter' | 'drift';
  col: number;
  row: number;
  frameStart: number;
  frameEnd: number;
  amplitude: number;
  reason: TimelineSuppressionReason;
  escalate: boolean;
  detail?: string;
}

export interface TimelineSuppressionAudit {
  motionFilterOff: {
    anomalies: number;
    flicker: number;
    colorFlicker: number;
    jitter: number;
    drift: number;
  };
  extraCandidates: number;
}

export interface TimelineSuppressionSummary {
  total: number;
  escalated: number;
  byReason: Partial<Record<TimelineSuppressionReason, number>>;
  candidates: TimelineSuppressedCandidate[];
  audit?: TimelineSuppressionAudit;
}

export interface TimelineResult {
  status: 'checked' | 'error' | 'unknown';
  mode: 'raf' | 'step' | 'screencast';
  fps: number;
  frames: number;
  durationMs: number;
  blocks: { cols: number; rows: number };
  region?: { x: number; y: number; w: number; h: number };
  anomalies: TemporalAnomaly[];
  suppressed?: number;
  suppression?: TimelineSuppressionSummary;
  coverage?: TimelineCoverage;
  summary: string;
  artifact?: string;
  reason?: string;
}

export interface VideoClipAnomaly {
  kind: TemporalAnomalyKind;
  severity: IssueSeverity;
  frameIndex: number;
  atMs: number;
}

export type VideoEvidenceSource = 'timeline' | 'replay' | 'scripted';

export interface VideoClip {
  id: string;
  video: string;
  startMs: number;
  durationMs: number;
  source: VideoEvidenceSource;
  timelineRun: number;
  frameIndex: number;
  fps: number;
  anomalies: VideoClipAnomaly[];
}

export interface VideoEvidenceSheetFrame {
  tile: number;
  source: VideoEvidenceSource;
  timelineRun: number;
  frameIndex: number;
  atMs: number;
  kinds: string[];
}

export interface VideoEvidenceResult {
  clips: VideoClip[];
  source?: string;
  contactSheet?: string;
  sheetFrames: VideoEvidenceSheetFrame[];
  artifact?: string;
  warning?: string;
}

export interface TemporalVlmAdvisoryProvider {
  provider: string;
  model: string;
  status: 'ok' | 'error';
  summary?: string;
  issues?: VisionIssue[];
  error?: string;
  cached?: boolean;
  durationMs?: number;
}

export interface TemporalVlmAdvisory {
  status: 'evaluated' | 'all_failed' | 'skipped';
  note: string;
  reason?: string;
  providers: TemporalVlmAdvisoryProvider[];
  artifact?: string;
}

export interface ProbeSeriesWatch {
  path: string;
  maxDelta: number;
}

export interface ProbeSeriesPathResult {
  path: string;
  maxDelta: number;
  status: 'checked' | 'error';
  samples: number;
  min?: number;
  max?: number;
  observedDelta?: number;
  peakSample?: number;
  values?: number[];
  valuesOmitted?: boolean;
  reason?: string;
}

export interface ProbeSeriesRun {
  durationMs: number;
  intervalMs: number;
  samples: number;
  source: ProbeSource;
  capturedAt: string;
  paths: ProbeSeriesPathResult[];
  anomalies: TemporalAnomaly[];
  reason?: string;
}

export interface ProbeSeriesResult {
  status: 'checked' | 'error';
  runs: ProbeSeriesRun[];
  samples: number;
  paths: number;
  anomalies: TemporalAnomaly[];
  summary: string;
  artifact?: string;
  reason?: string;
}

export interface ReplayRunRecord {
  index: number;
  url: string;
  frames: number;
  error?: string;
}

export interface ReplayFrameMismatch {
  frame: number;
  diffBlocks: number;
  totalBlocks: number;
  ratio: number;
  maxBlockDiff: number;
  block?: { col: number; row: number };
}

export interface ReplayComparison {
  run: number;
  mismatchedFrames: number;
  maxRatio: number;
  mismatches: ReplayFrameMismatch[];
}

export interface ReplayConsistencyResult {
  status: 'checked' | 'error';
  seed: number;
  fps: number;
  frames: number;
  runs: ReplayRunRecord[];
  blocks: { cols: number; rows: number };
  comparisons: ReplayComparison[];
  anomalies: TemporalAnomaly[];
  summary: string;
  artifact?: string;
  reason?: string;
}

export type ScriptedExpectationConfig =
  | { kind: 'block_change'; col: number; row: number; from: number; to: number; delta: number }
  | { kind: 'probe'; at: number; path: string; equals: number; tolerance: number };

export interface ScriptedBlockEvidence {
  col: number;
  row: number;
  from: number;
  to: number;
  delta: number;
  baseline: number;
  peakFrame: number;
  peakDeviation: number;
  outsideFrame?: number;
  outsideDeviation?: number;
}

export interface ScriptedProbeEvidence {
  at: number;
  path: string;
  equals: number;
  tolerance: number;
  observed?: number;
  reason?: string;
}

export interface ScriptedExpectationResult {
  index: number;
  kind: 'block_change' | 'probe';
  status: 'pass' | 'fail' | 'error';
  description: string;
  detail?: string;
  block?: ScriptedBlockEvidence;
  probe?: ScriptedProbeEvidence;
}

export interface ScriptedCheckResult {
  status: 'checked' | 'error';
  frames: number;
  fps: number;
  blocks: { cols: number; rows: number };
  expectations: ScriptedExpectationResult[];
  passed: number;
  failed: number;
  errored: number;
  anomalies: TemporalAnomaly[];
  summary: string;
  artifact?: string;
  reason?: string;
}

export interface TemporalSample {
  index: number;
  frames: TemporalFrame[];
  anomalies: TemporalAnomaly[];
  summary: string;
}

export type TemporalStatus = 'checked' | 'insufficient_frames' | 'error';

export interface TemporalResult {
  status: TemporalStatus;
  samples: TemporalSample[];
  frames: number;
  anomalies: TemporalAnomaly[];
  summary: string;
  reason?: string;
  artifact?: string;
}

export interface ApiConfig {
  baseUrl?: string;
  timeoutMs: number;
  headers: Record<string, string>;
}

export interface CliConfig {
  cwd?: string;
  env: Record<string, string>;
  timeoutMs: number;
  watchFiles: string[];
}

export interface LibraryConfig {
  cwd?: string;
  env: Record<string, string>;
  timeoutMs: number;
  testCommand?: string;
  reportPath?: string;
}

export interface PerfBaselineConfig {
  enabled: boolean;
  tolerancePct: number;
  minDeltaMs: number;
}

export type PerfTransport = 'http' | 'websocket' | 'mqtt' | 'grpc';

export interface PerfWebSocketConfig {
  message?: string;
  expectReply: boolean;
  replyTimeoutMs: number;
}

export interface PerfMqttConfig {
  topic: string;
  message: string;
  qos: 0 | 1;
  clientIdPrefix: string;
  username?: string;
  password?: string;
  port?: number;
  tls?: boolean;
}

export interface PerfGrpcConfig {
  proto: string;
  service: string;
  method: string;
  request: Record<string, unknown>;
  stream: boolean;
  port?: number;
  tls?: boolean;
  authority?: string;
}

export interface PerfConfig {
  isolated: boolean;
  allowOnProduction: boolean;
  transport: PerfTransport;
  durationMs: number;
  concurrency: number;
  warmupMs: number;
  timeoutMs: number;
  method: string;
  path: string;
  headers: Record<string, string>;
  maxSamples: number;
  metricsPath?: string;
  websocket: PerfWebSocketConfig;
  mqtt?: PerfMqttConfig;
  grpc?: PerfGrpcConfig;
  baseline: PerfBaselineConfig;
}

export type EmbeddedMode = 'simulation' | 'log' | 'hil';

export type EmbeddedTransport = 'tcp' | 'serial';

export interface EmbeddedHilConfig {
  controlUrl: string;
  token?: string;
  timeoutMs: number;
}

/**
 * 串口/CAN 等物理总线通过外部桥接进程接入：EyeGuard 只与桥接进程的 stdin/stdout
 * 交换文本行，不直接打开设备，也不假设桥接进程的实现语言。
 */
export interface EmbeddedSerialConfig {
  bridgeCommand: string;
  bridgeArgs: string[];
  device?: string;
  baudRate?: number;
}

export interface EmbeddedConfig {
  mode: EmbeddedMode;
  transport: EmbeddedTransport;
  host: string;
  port: number;
  serial?: EmbeddedSerialConfig;
  timeoutMs: number;
  logs: string[];
  maxLogBytes: number;
  hil?: EmbeddedHilConfig;
}

export interface EngineConfig {
  kind: string;
  probeExpr?: string;
  probeEndpoint?: string;
  probeTimeoutMs: number;
}

export interface GameScriptPath {
  name: string;
  waypoints: Array<[number, number]>;
  nodes: string[];
}

export interface GameNavmeshConfig {
  corridorWidth: number;
  arriveRadius: number;
  fallThreshold: number;
}

export interface GameTraversalVlmConfig {
  enabled: boolean;
  provider?: VisionProviderConfig;
  goal: string;
  maxGoals: number;
}

export interface GameTraversalConfig {
  keys: { up: string; down: string; left: string; right: string };
  stepTimeoutMs: number;
  navmesh: GameNavmeshConfig;
  scriptPaths: GameScriptPath[];
  vlm: GameTraversalVlmConfig;
}

export interface GameConfig {
  dimension: '2d' | '3d';
  traversal: GameTraversalConfig;
  probeChecks: string[];
}

export interface DesktopBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface DesktopWindowInfo {
  title: string;
  className?: string;
  processId?: number;
  bounds: DesktopBounds;
  enabled: boolean;
  offscreen: boolean;
}

export interface DesktopControlInfo {
  name: string;
  type: string;
  automationId?: string;
  className?: string;
  bounds: DesktopBounds;
  enabled: boolean;
  offscreen: boolean;
  patterns: string[];
  value?: string;
}

export interface DesktopProcessInfo {
  name: string;
  pid: number;
  responding: boolean;
  alive: boolean;
  mainWindowTitle?: string;
}

export interface DesktopLogInfo {
  path: string;
  exists: boolean;
  text: string;
  error?: string;
  /** 文件超过读取上限，text 只保留尾部；这是告警，不是读取失败。 */
  truncated?: boolean;
}

export interface DesktopAttemptInfo {
  action: string;
  attempt: number;
  ok: boolean;
  durationMs: number;
  code?: string;
  error?: string;
}

export interface DesktopCapture {
  window: DesktopWindowInfo;
  process: DesktopProcessInfo;
  controls: DesktopControlInfo[];
  logs: DesktopLogInfo[];
  snapshot: string;
  attempts?: DesktopAttemptInfo[];
}

export interface DesktopConfig {
  windowTitle?: string;
  processName?: string;
  logs: string[];
  timeoutMs: number;
  retries: number;
  retryBackoffMs: number;
  controlTimeoutMs: number;
}

export type ProbeSource = 'page' | 'endpoint';

export interface ProbeEngineInfo {
  kind: string;
  name: string;
  bridge: 'verified' | 'absent' | 'invalid' | 'not_applicable';
  contract?: string;
  bridgeEngine?: string;
  version?: string;
  warnings: string[];
}

export interface ProbeCapture {
  name: string;
  status: 'sampled' | 'error';
  source?: ProbeSource;
  capturedAt: string;
  artifact?: string;
  keys?: string[];
  preview?: string;
  error?: string;
  summary: string;
  engine?: ProbeEngineInfo;
}

export type TraversalFindingKind =
  | 'stuck'
  | 'inside_wall'
  | 'out_of_map'
  | 'off_navmesh'
  | 'fell_out'
  | 'waypoint_blocked'
  | 'probe_error'
  | 'vlm_error'
  | 'goal_unreachable';

export interface TraversalFinding {
  kind: TraversalFindingKind;
  severity: IssueSeverity;
  description: string;
  stepIndex?: number;
  tile?: [number, number];
  node?: string;
  position?: [number, number, number];
  screenshot?: string;
}

export interface TraversalStep {
  index: number;
  direction: 'up' | 'down' | 'left' | 'right';
  from: [number, number];
  to: [number, number] | null;
  ok: boolean;
  durationMs: number;
  fromNode?: string;
  toNode?: string;
  note?: string;
}

export type TraversalDimension = '2d' | '3d';

export type TraversalMode = 'random' | 'path' | 'vlm';

export interface TraversalVlmDecision {
  index: number;
  thought: string;
  target?: string;
  from: string;
  route: string[] | null;
  hops: number;
  ok: boolean;
  done: boolean;
  durationMs: number;
  attempts: number;
  screenshot?: string;
  error?: string;
  usage?: VisionUsage;
  costUsd?: number;
}

export interface TraversalVlmSummary {
  goal: string;
  provider: string;
  model: string;
  maxGoals: number;
  stopReason: 'done' | 'max_goals' | 'step_limit' | 'error';
  decisions: TraversalVlmDecision[];
  calls: number;
  errors: number;
  inputTokens: number;
  outputTokens: number;
  costUsd?: number;
}

export interface TraversalResult {
  dimension: TraversalDimension;
  mode: TraversalMode;
  pathName?: string;
  status: 'completed' | 'failed';
  steps: TraversalStep[];
  visited: number;
  coverage: number;
  navmesh?: { nodes: number; edges: number };
  findings: TraversalFinding[];
  summary: string;
  reason?: string;
  artifact?: string;
  vlm?: TraversalVlmSummary;
}

export interface RiskBudgetConfig {
  maxDeterministicFailures?: number;
  maxUnknown?: number;
  maxVisualConflicts?: number;
  maxAutonomousHighIssues?: number;
  maxChaosHighIssues?: number;
  maxCostUsd?: number;
}

export interface CoverageConfig { requiredScenes: string[]; requiredCheckTypes: string[]; requiredStates: string[]; }

export interface GateConfig {
  allowUnknown: boolean;
  requireAllChecksCompiled: boolean;
  riskBudget: RiskBudgetConfig;
  coverage: CoverageConfig;
}

export interface VisionProviderPricing {
  inputPerMillion: number;
  outputPerMillion: number;
}

export interface VisionProviderConfig {
  name: string; kind: 'openai-compatible'; model: string; baseUrl: string;
  apiKeyEnv?: string; modelVersion?: string; local?: boolean;
  timeoutMs: number; maxTokens: number; temperature: number;
  pricing?: VisionProviderPricing;
}

export interface VisionCacheConfig {
  enabled: boolean;
  dir: string;
  maxEntries: number;
}

export interface VisionConfig {
  enabled: boolean; providers: VisionProviderConfig[];
  onlyOnDiff: boolean; requireAgreement: boolean;
  cache: VisionCacheConfig;
  healthCheck: boolean; healthPath: string; healthTimeoutMs: number;
  retry: { maxAttempts: number; baseDelayMs: number };
  circuit: { failureThreshold: number; cooldownMs: number };
  fallback?: VisionProviderConfig;
}

export interface CriticDesignRulesConfig {
  contrastMin: number;
  minSpacingPx: number;
  disallowOverlap: boolean;
  disallowOverflow: boolean;
}

export interface CriticConfig {
  enabled: boolean;
  providers: string[];
  requireAgreement: boolean;
  designRules: CriticDesignRulesConfig;
}

export type CriticIssueSource = 'rule' | 'vision';

export interface CriticIssue {
  source: CriticIssueSource;
  type: string;
  severity: IssueSeverity;
  description: string;
  evidenceRegion?: string;
  suggestion?: string;
  provider?: string;
}

export interface CriticProviderOutput {
  provider: string;
  model: string;
  status: 'ok' | 'error';
  error?: string;
  cached: boolean;
  attempts: number;
  durationMs: number;
  layoutScore?: number;
  aestheticScore?: number;
  confidence?: number;
  issues: CriticIssue[];
  summary?: string;
  usage?: VisionUsage;
  costUsd?: number;
}

export type CriticStatus =
  | 'evaluated'
  | 'rules_only'
  | 'all_failed'
  | 'no_screenshot'
  | 'disabled'
  | 'error';

export interface CriticResult {
  enabled: boolean;
  status: CriticStatus;
  reason?: string;
  providers: string[];
  outputs: CriticProviderOutput[];
  ruleIssues: CriticIssue[];
  issues: CriticIssue[];
  layoutScore?: number;
  aestheticScore?: number;
  ruleScore?: number;
  scoreGap?: number;
  conflict: boolean;
  summary: string;
  artifact?: string;
  tokens: number;
  costUsd?: number;
}

export interface ExplorerBudgetConfig {
  maxSteps: number;
  maxMinutes: number;
  maxTokens: number;
}

export type ChaosStrategy = 'mutation' | 'chaos_mode' | 'seam_probe' | 'llm_hypothesis';

export interface ChaosConfig {
  enabled: boolean;
  budget: ExplorerBudgetConfig;
  strategies: ChaosStrategy[];
  maxHypotheses: number;
  allowOnProduction: boolean;
}

export interface ExplorerConfig {
  enabled: boolean;
  goal: string;
  provider?: VisionProviderConfig;
  budget: ExplorerBudgetConfig;
  strategy: 'state-machine';
  allowCombinations: boolean;
  recordVideo: boolean;
  settleMs: number;
  maxElements: number;
  invariantChecks: string[];
  verifyRepro: boolean;
  chaos: ChaosConfig;
  strategyMigration: StrategyMigrationConfig;
  stateful?: import('./explore/stateful-types.js').ExplorerStatefulConfig;
}

export interface CausalConfig {
  enabled: boolean;
  provider?: VisionProviderConfig;
  maxHypotheses: number;
  maxEvidence: number;
}

export interface StrategyMigrationConfig {
  enabled: boolean;
  maxSources: number;
  maxHints: number;
}

export type StrategyAdapter = 'web' | 'desktop';

export type StrategyHintKind = 'success' | 'dead' | 'failure' | 'sequence' | 'input';

export type StrategyConfidence = 'low' | 'medium' | 'high';

export type StrategyProfileUpdateStatus = 'written' | 'skipped' | 'error';

export type StrategyMigrationStatus = 'applied' | 'disabled' | 'no_sources' | 'no_hints';

export interface StrategyActionStats {
  attempts: number;
  ok: number;
  failed: number;
  newStates: number;
  dead: number;
}

export interface StrategyTargetStats {
  key: string;
  label: string;
  attempts: number;
  ok: number;
  failed: number;
  newStates: number;
  dead: number;
}

export interface StrategySequenceStats {
  pattern: string;
  attempts: number;
  newStates: number;
}

export interface StrategyProfile {
  schema: 'eyeguard.strategy-profile/1';
  project: string;
  type: ProjectType;
  adapter: StrategyAdapter;
  updatedAt: string;
  lastRunId?: string;
  lastRunAt?: string;
  seenRuns: string[];
  totals: {
    runs: number;
    steps: number;
    ok: number;
    failed: number;
    deadButtons: number;
    newStates: number;
    states: number;
    findings: number;
  };
  actions: Record<string, StrategyActionStats>;
  targets: StrategyTargetStats[];
  sequences: StrategySequenceStats[];
  notes: string[];
}

export interface StrategyHint {
  id: string;
  kind: StrategyHintKind;
  key: string;
  text: string;
  sourceProjects: string[];
  samples: number;
  confidence: StrategyConfidence;
}

export interface StrategySourceInfo {
  project: string;
  type: ProjectType;
  adapter: StrategyAdapter;
  relevance: number;
  steps: number;
  updatedAt: string;
  sameAdapter: boolean;
}

export interface StrategyProfileUpdate {
  status: StrategyProfileUpdateStatus;
  path?: string;
  runs?: number;
  steps?: number;
  reason?: string;
}

export interface StrategyMigration {
  enabled: boolean;
  status: StrategyMigrationStatus;
  reason?: string;
  sources: StrategySourceInfo[];
  hints: StrategyHint[];
  warnings: string[];
  profileUpdate?: StrategyProfileUpdate;
}

export interface ExplorerElement {
  index: number;
  tag: string;
  role?: string;
  name: string;
  selector: string;
  disabled: boolean;
  value?: string;
}

export type ExplorerActionKind = 'click' | 'dblclick' | 'fill' | 'press' | 'scroll' | 'wait' | 'goto' | 'finish';

export interface ExplorerAction {
  kind: ExplorerActionKind;
  selector?: string;
  value?: string;
  key?: string;
  url?: string;
  ms?: number;
  direction?: 'up' | 'down';
  amount?: number;
}

export interface PlannerCallInfo {
  model: string;
  durationMs: number;
  attempts: number;
  usage?: VisionUsage;
  costUsd?: number;
}

export interface ExplorerStepChange {
  urlChanged: boolean;
  domChanged: boolean;
  visualChanged: boolean;
  networkDelta: number;
  consoleDelta: number;
  dialog?: string;
  newPage: boolean;
}

export interface ExplorerStepTarget {
  tag?: string;
  role?: string;
  name?: string;
}

export interface ExplorerStep {
  index: number;
  stateId: string;
  stateLabel: string;
  action: string;
  actionJson: ExplorerAction;
  target?: ExplorerStepTarget;
  thought: string;
  expectation?: string;
  ok: boolean;
  durationMs: number;
  startedAtMs?: number;
  url: string;
  screenshot?: string;
  beforeScreenshot?: string;
  domFingerprint: string;
  change: ExplorerStepChange;
  newState: boolean;
  error?: string;
  planner: PlannerCallInfo; role?: string; source?: 'model' | 'deterministic' | 'flow';
}

export interface ExplorerStateNode {
  id: string;
  label: string;
  fingerprint: string;
  url: string;
  title: string;
  firstStep: number;
  visits: number;
  screenshot?: string;
  elements: number; role?: string;
}

export interface ExplorerStateEdge {
  from: string;
  to: string;
  action: string;
  stepIndex: number;
}

export type FindingSource = 'autonomous' | 'deterministic' | 'invariant' | 'chaos';

export interface ExplorerFinding {
  id: string;
  source: FindingSource;
  type: string;
  severity: IssueSeverity;
  description: string;
  evidenceRegion?: string;
  suggestion?: string;
  stepIndex?: number;
  stateId?: string;
}

export interface ExploreBug {
  id: string;
  title: string;
  severity: IssueSeverity;
  source: FindingSource;
  type: string;
  description: string;
  stateLabel: string;
  originalSteps: string[];
  minimizedSteps?: string[];
  reproducible: boolean;
  verification: string;
  attempts: number;
  screenshot?: string;
  artifact: string;
  createdAt: string;
  fingerprint: string;
  videoTimeMs?: number; videoClip?: string;
  historyStatus?: 'new' | 'recurring';
  historyFirstSeenRun?: string; historyOccurrences?: number;
  stability?: 'stable' | 'unstable' | 'not_reproduced' | 'inconclusive' | 'unverified';
  replayResults?: Array<{ run: number; phase: 'initial' | 'confirm'; result: 'reproduced' | 'not_reproduced' | 'budget'; steps: number; durationMs: number; url?: string; screenshot?: string }>;
  evidence?: { dir: string; trace: string; console: string; network: string; runLog: string; screenshots: string[]; video?: string };
}

export interface BugHistorySeen {
  runId: string;
  at: string;
}

export interface BugHistoryExample {
  runId: string;
  bugId: string;
  artifact: string;
  at: string;
}

export interface BugHistoryEntry {
  fingerprint: string;
  title: string;
  severity: IssueSeverity;
  source: FindingSource;
  type: string;
  description: string;
  status: 'open' | 'not_seen';
  occurrences: number;
  missedRuns: number;
  firstSeen: BugHistorySeen;
  lastSeen: BugHistorySeen;
  lastMissed?: BugHistorySeen;
  examples: BugHistoryExample[];
}

export interface BugHistoryScope {
  project: string;
  type: ProjectType;
  lastRunId?: string;
  lastRunAt?: string;
  bugs: BugHistoryEntry[];
}

export interface BugHistoryFile {
  schemaVersion: 'eyeguard.bug-history/1';
  updatedAt: string;
  scopes: BugHistoryScope[];
}

export interface BugHistorySummary {
  status: 'updated' | 'skipped' | 'error';
  reason?: string;
  warning?: string;
  path: string;
  tracked: number;
  open: number;
  newBugs: number;
  recurringBugs: number;
  notSeenBugs: number;
  runBugs: number;
  notSeen: Array<{
    fingerprint: string;
    title: string;
    severity: IssueSeverity;
    lastSeenRun: string;
    missedRuns: number;
  }>;
}

export type CausalSystem =
  | 'ui'
  | 'network'
  | 'api'
  | 'check'
  | 'cli'
  | 'filesystem'
  | 'library'
  | 'perf'
  | 'embedded'
  | 'fixture'
  | 'probe'
  | 'desktop';

export type CausalSeam =
  | 'ui_network'
  | 'ui_state'
  | 'api_contract'
  | 'cli_filesystem'
  | 'perf_metric'
  | 'embedded_timing'
  | 'probe_visual'
  | 'desktop_state';

export type CausalHypothesisStatus = 'supported' | 'unverified';

export interface CausalObservation {
  id: string;
  system: CausalSystem;
  scene?: string;
  kind: string;
  bad: boolean;
  summary: string;
  artifact?: string;
}

export interface CausalHypothesis {
  id: string;
  title: string;
  seam: CausalSeam;
  cause: string;
  prediction?: string;
  confidence: 'low' | 'medium' | 'high';
  severity: IssueSeverity;
  evidence: string[];
  systems: CausalSystem[];
  status: CausalHypothesisStatus;
  badEvidence: number;
}

export interface CausalRejection {
  title: string;
  seam?: string;
  evidence: string[];
  reason: string;
}

export interface CausalSeamCoverage {
  seam: CausalSeam;
  label: string;
  systems: CausalSystem[];
  observations: number;
  hypotheses: number;
}

export interface CausalResult {
  enabled: boolean;
  status: 'ran' | 'error' | 'disabled' | 'no_evidence';
  reason?: string;
  provider?: { name: string; model: string };
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  evidence: CausalObservation[];
  seams: CausalSeamCoverage[];
  hypotheses: CausalHypothesis[];
  rejected: CausalRejection[];
  calls: number;
  errors: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  costUsd?: number;
  verdictImpact: 'none' | 'needs_review';
}

export interface ExploreBudgetUsage {
  steps: number;
  minutes: number;
  tokens: number;
}

export type ChaosExperimentKind = ChaosStrategy | 'composer';

export interface ChaosExperiment {
  id: string;
  strategy: ChaosExperimentKind;
  title: string;
  stateId?: string;
  stateLabel: string;
  actions: string[];
  ok: boolean;
  error?: string;
  durationMs: number;
  url: string;
  screenshot?: string;
  findingCount: number;
}

export interface ChaosResult {
  enabled: boolean;
  status: 'ran' | 'budget_exhausted' | 'skipped' | 'refused' | 'error';
  reason?: string;
  budget: ExplorerBudgetConfig;
  usage: ExploreBudgetUsage;
  strategies: ChaosStrategy[];
  composer: boolean;
  hypotheses: number;
  hypothesisErrors: number;
  tokens: number;
  costUsd?: number;
  experiments: ChaosExperiment[];
  findings: number;
}

export interface ExploreEvidenceClip {
  id: string;
  video: string;
  startMs: number;
  durationMs: number;
  bugIds: string[];
}

export interface ExploreEvidenceResult {
  clips: ExploreEvidenceClip[];
  artifact: string;
  warning?: string;
}

export interface ExploreResult {
  enabled: boolean;
  adapter: 'web' | 'desktop';
  status: 'explored' | 'budget_exhausted' | 'failed' | 'disabled';
  reason?: string;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  goal: string;
  budget: ExplorerBudgetConfig;
  usage: ExploreBudgetUsage;
  states: ExplorerStateNode[];
  edges: ExplorerStateEdge[];
  steps: ExplorerStep[];
  findings: ExplorerFinding[];
  bugs: ExploreBug[];
  plannerCalls: number;
  plannerErrors: number;
  plannerTokens: number;
  plannerCostUsd?: number;
  chaos?: ChaosResult;
  recording?: RecordingResult;
  videoEvidence?: ExploreEvidenceResult;
  strategy?: StrategyMigration;
  coverage: CoverageReport; stateCoverage?: import('./explore/stateful-types.js').ExplorerStateCoverageReport;
  verdict: Verdict;
  reasons: string[];
}

export interface ApiRequestAction {
  kind: 'request';
  name?: string;
  method: string;
  url: string;
  headers?: Record<string, string>;
  body?: string;
  json?: unknown;
  timeoutMs?: number;
}

export interface CliExecAction {
  kind: 'exec';
  name?: string;
  command: string;
  cwd?: string;
  env?: Record<string, string>;
  timeoutMs?: number;
}

export interface LibraryRunAction {
  kind: 'library_run';
  name?: string;
  command?: string;
  cwd?: string;
  reportPath?: string;
  timeoutMs?: number;
}

export interface PerfLoadAction {
  kind: 'load';
  name?: string;
  path?: string;
  method?: string;
  durationMs?: number;
  concurrency?: number;
  message?: string;
  expectReply?: boolean;
}

export interface EmbeddedFrameProbe {
  name?: string;
  send: string;
  expectJson?: unknown;
  expectText?: string;
  expectWithinMs?: number;
  timeoutMs?: number;
}

export interface EmbeddedFrameAction extends EmbeddedFrameProbe {
  kind: 'frame';
}

export interface EmbeddedHilPowerAction {
  kind: 'hil_power';
  name?: string;
  offMs: number;
  waitReadyMs: number;
  frame?: EmbeddedFrameProbe;
}

export interface EmbeddedHilFirmwareAction {
  kind: 'hil_firmware';
  name?: string;
  action: 'flash' | 'rollback';
  version: string;
  frame?: EmbeddedFrameProbe;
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
  | { kind: 'frames'; count?: number; intervalMs?: number }
  | { kind: 'timeline'; durationMs?: number; fps?: number; mode?: 'raf' | 'step' | 'screencast' }
  | { kind: 'probe'; name?: string }
  | { kind: 'probe_series'; durationMs: number; intervalMs: number; watch: ProbeSeriesWatch[] }
  | {
    kind: 'replay_consistency';
    runs: number;
    frames: number;
    fps: number;
    seed: number;
    blockTolerance: number;
    mismatchRatio: number;
  }
  | {
    kind: 'scripted_check';
    frames: number;
    fps: number;
    expectations: ScriptedExpectationConfig[];
  }
  | { kind: 'traverse'; mode: TraversalMode; steps: number; path?: string; screenshots: boolean }
  | ApiRequestAction
  | CliExecAction
  | LibraryRunAction
  | PerfLoadAction
  | EmbeddedFrameAction
  | EmbeddedHilPowerAction
  | EmbeddedHilFirmwareAction
  | { kind: 'unsupported'; raw: unknown; reason: string };

export interface CheckConfig {
  type?: string;
  expr?: string;
  text?: string;
  description?: string;
}

export interface ContractTemplateConfig {
  kind: 'contract';
  description?: string;
  spec: string;
}

/**
 * 二进制 gRPC 契约：按本地 proto 编解码真实 gRPC 调用（一元或服务端流式），
 * 把解码后的消息按 proto3 JSON Schema 校验。反射与客户端流式不在范围内。
 */
export interface GrpcContractTemplateConfig {
  kind: 'grpc_contract';
  description?: string;
  proto: string;
  service: string;
  method: string;
  url: string;
  request?: unknown;
  min_messages?: number;
  timeout_ms?: number;
  headers?: Record<string, string>;
}

export interface SumConservationTemplateConfig {
  kind: 'sum_conservation';
  description?: string;
  request?: string;
  array_path: string;
  field_path: string;
  total_path?: string;
  expected?: number;
  tolerance?: number;
}

export interface IdempotentTemplateConfig {
  kind: 'idempotent';
  description?: string;
  request?: string;
  method?: string;
  url?: string;
}

export interface StateMachineTemplateConfig {
  kind: 'state_machine';
  description?: string;
  request?: string;
  source?: 'body' | 'stdout';
  state_path: string;
  transitions: Array<[string, string]>;
  initial?: string;
  /** 显式声明的终态；未声明时由无出边状态推断。用于 OPT-L2-3 形式化模型检查。 */
  terminal?: string[];
}

export interface MetamorphicRequestSpec {
  name?: string; method?: string; url: string; headers?: Record<string, string>;
  json?: unknown; body?: string;
}

export type MetamorphicRelationType = 'order_independence' | 'round_trip' | 'scale_invariance' | 'permission_escalation' | 'error_contract' | 'pagination_order' | 'concurrency_race' | 'retry_timeout';

export interface MetamorphicRelationConfig {
  type: MetamorphicRelationType;
  description?: string;
  reset?: MetamorphicRequestSpec;
  requests?: MetamorphicRequestSpec[];
  state?: MetamorphicRequestSpec;
  state_path?: string;
  produce?: MetamorphicRequestSpec;
  consume?: MetamorphicRequestSpec;
  scales?: number[];
  oracle?: unknown;
}

export interface MetamorphicTemplateConfig {
  kind: 'metamorphic';
  description?: string;
  relations: MetamorphicRelationConfig[];
}

export type TemplateConfig =
  | ContractTemplateConfig
  | GrpcContractTemplateConfig
  | SumConservationTemplateConfig
  | IdempotentTemplateConfig
  | StateMachineTemplateConfig
  | MetamorphicTemplateConfig;

export interface SceneConfig {
  name: string;
  actions: ActionConfig[];
  checks: CheckConfig[];
  templates?: TemplateConfig[];
}

export interface JointExtractConfig {
  name: string;
  expr: string;
  sensitive: boolean;
}

export interface JointChannelConfig {
  name: string;
  type: ProjectType;
  baseUrl?: string;
  scenes: SceneConfig[];
  extracts: JointExtractConfig[];
  config: Config;
}

export interface JointScenarioConfig {
  name: string;
  channels: JointChannelConfig[];
  checks: CheckConfig[];
}

export interface JointConfig {
  enabled: boolean;
  scenarios: JointScenarioConfig[];
}

export interface ConsensusCheckDetectorConfig {
  scene: string;
  check: string;
}

export interface ConsensusCriticDetectorConfig {
  scene: string;
  critic: true;
}

export interface ConsensusSecurityDetectorConfig {
  security: string;
}

export type ConsensusDetectorConfig =
  | ConsensusCheckDetectorConfig
  | ConsensusCriticDetectorConfig
  | ConsensusSecurityDetectorConfig;

export interface ConsensusGroupConfig {
  id: string;
  description?: string;
  detectors: ConsensusDetectorConfig[];
}

export interface ConsensusConfig {
  enabled: boolean;
  onConflict: 'needs_review' | 'blocked';
  groups: ConsensusGroupConfig[];
}

export type ConsensusDetectorStatus = 'pass' | 'fail' | 'unknown' | 'absent';

export interface ConsensusDetectorResult {
  kind: 'check' | 'critic' | 'security';
  scene?: string;
  ref: string;
  status: ConsensusDetectorStatus;
  detail: string;
}

export type ConsensusGroupStatus = 'pass' | 'fail' | 'conflict' | 'unknown';

export interface ConsensusGroupResult {
  id: string;
  description?: string;
  status: ConsensusGroupStatus;
  verdictImpact: 'none' | 'needs_review' | 'blocked';
  detectors: ConsensusDetectorResult[];
  reason: string;
}

export interface ConsensusReport {
  schema: 'eyeguard.consensus/1';
  enabled: boolean;
  status: 'evaluated' | 'disabled';
  groups: ConsensusGroupResult[];
  passed: number;
  failed: number;
  conflicts: number;
  incomplete: number;
  verdictImpact: 'none' | 'needs_review' | 'blocked';
  reasons: string[];
  boundary: string;
}

export interface SpecConfig {
  enabled: boolean;
  dir: string;
  keyEnv: string;
}

export interface SpecSection {
  name: string;
  hash: string;
}

export interface ScreenshotBaselineBinding {
  scene: string;
  status: 'approved' | 'missing' | 'missing_image' | 'missing_meta' | 'invalid_meta' | 'sha_mismatch' | 'unreadable';
  imageSha256: string | null;
  metaSha256: string | null;
  approvedAt: string | null;
  approvedBy: string | null;
  runId: string | null;
  viewport: [number, number] | null;
}

export interface PerfBaselineBinding {
  scene: string;
  load: string;
  status: 'present' | 'invalid' | 'unreadable';
  sha256: string | null;
  approvedAt: string | null;
  approvedBy: string | null;
  runId: string | null;
  metrics: PerfBaselineMetrics | null;
}

export interface SpecBaselineBindings {
  screenshots: ScreenshotBaselineBinding[];
  perf: PerfBaselineBinding[];
}

export interface SpecBaselineBindingSummary {
  screenshots: number;
  verifiedScreenshots: number;
  perf: number;
  scenes: string[];
  perfRefs: string[];
}

export interface SpecSnapshot {
  schema: 'eyeguard.spec/1';
  project: string;
  type: ProjectType;
  rulesHash: string;
  sections: SpecSection[];
  baselines: SpecBaselineBindings;
}

export interface SpecApproval {
  schema: 'eyeguard.spec-approval/1';
  project: string;
  rulesHash: string;
  sections: SpecSection[];
  baselines?: SpecBaselineBindings;
  approvedBy: string;
  approvedAt: string;
  expiresAt?: string;
  note?: string;
  approvalReference?: string;
  keySource: 'env' | 'local';
  signature: string;
}

export interface SpecRunResult {
  enabled: boolean;
  status: 'disabled' | 'approved' | 'missing' | 'changed' | 'expired' | 'invalid';
  reason?: string;
  rulesHash?: string;
  approvedHash?: string;
  changedSections: string[];
  baselineBinding?: SpecBaselineBindingSummary;
  approvedBy?: string;
  approvedAt?: string;
  expiresAt?: string;
  artifact?: string;
  boundary: string;
}

export interface ReviewExceptionConfig {
  enabled: boolean;
  autoClose: boolean;
  path: string;
  keyEnv: string;
}

export interface ReviewExceptionEntry {
  id: string;
  unit: string;
  code: string;
  match?: string;
  reason: string;
  approvedBy: string;
  approvedAt: string;
  expiresAt: string;
  note?: string;
  signature: string;
}

export interface ReviewExceptionFile {
  schema: 'eyeguard.review-exceptions/1';
  project: string;
  exceptions: ReviewExceptionEntry[];
}

export interface AppliedReviewException {
  id: string;
  unit: string;
  code: string;
  match?: string;
  approvedBy: string;
  expiresAt: string;
}

export interface ReviewExceptionReport {
  enabled: boolean;
  status: 'disabled' | 'applied' | 'none' | 'invalid';
  autoClose: boolean;
  applied: AppliedReviewException[];
  ignored: Array<{ id?: string; reason: string }>;
  file?: string;
  reason?: string;
  boundary: string;
}

export interface Config {
  project: string;
  profile: GateProfile;
  type: ProjectType;
  baseUrl: string;
  startCommand?: string;
  readyWaitMs: number;
  browser: 'msedge' | 'chromium';
  headless: boolean;
  viewport: Viewport;
  baseline: BaselineConfig;
  diff: DiffConfig;
  capture: CaptureConfig;
  record: RecordConfig;
  temporal: TemporalConfig;
  engine: EngineConfig;
  game: GameConfig;
  api: ApiConfig;
  cli: CliConfig;
  library: LibraryConfig;
  perf: PerfConfig;
  embedded: EmbeddedConfig;
  desktop: DesktopConfig;
  security: SecurityConfig;
  gate: GateConfig;
  vision: VisionConfig;
  critic: CriticConfig;
  explorer: ExplorerConfig;
  causal: CausalConfig;
  joint: JointConfig;
  consensus: ConsensusConfig;
  spec: SpecConfig;
  reviewExceptions: ReviewExceptionConfig;
  reviewCoverage?: ReviewCoverageConfig;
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
  source: 'check' | 'action' | 'template';
  type: CheckType;
  kind: CheckKind;
  description: string;
  status: CheckStatus;
  detail?: string;
  expr?: string;
  evaluated?: boolean;
  severity?: IssueSeverity;
  issues?: VisionIssue[];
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
  | 'error'
  | 'not_applicable';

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

export type BaselineStatus = 'approved' | 'candidate' | 'missing' | 'mismatch' | 'not_applicable';

export interface BaselineDriftInfo {
  status: 'ok' | 'watch' | 'alert';
  consecutive: number;
  alertRuns: number;
  threshold: number;
  ratios: number[];
}

export interface BaselineInfo {
  status: BaselineStatus;
  approvedAt?: string;
  approvedBy?: string;
  runId?: string;
  viewport?: [number, number];
  drift?: BaselineDriftInfo;
  message?: string;
}

export interface ActionTrace {
  index: number;
  action: string;
  ok: boolean;
  durationMs: number;
  error?: string;
}

export interface ApiRequestRecord {
  index: number;
  name: string;
  method: string;
  url: string;
  status?: number;
  ok: boolean;
  latencyMs: number;
  responseHeaders?: Record<string, string>;
  bodyPreview?: string;
  artifact: string;
  error?: string;
}

export interface CliExecRecord {
  index: number;
  name: string;
  command: string;
  cwd: string;
  exitCode: number | null;
  signal?: string;
  durationMs: number;
  stdoutPreview: string;
  stderrPreview: string;
  stdoutTruncated: boolean;
  stderrTruncated: boolean;
  changedFiles: string[];
  artifact: string;
  error?: string;
}

export interface LibraryRunRecord {
  index: number;
  name: string;
  command: string;
  cwd: string;
  exitCode: number | null;
  durationMs: number;
  stdoutPreview: string;
  stderrPreview: string;
  stdoutTruncated: boolean;
  stderrTruncated: boolean;
  report?: unknown;
  reportError?: string;
  artifact: string;
  error?: string;
}

export interface PerfWindow {
  index: number;
  count: number;
  failures: number;
  rps: number;
  p95Ms: number;
}

export type PerfBaselineStatus = 'matched' | 'regressed' | 'missing' | 'environment_mismatch';

export interface PerfBaselineMetrics {
  avgMs: number;
  p95Ms: number;
  p99Ms: number;
  errorRate: number;
  rps: number;
}

export interface PerfBaselineEntry {
  schema: 'eyguard.perf-baseline/1';
  project: string;
  scene: string;
  load: string;
  approvedAt: string;
  approvedBy: string;
  runId: string;
  isolated: boolean;
  tolerancePct: number;
  metrics: PerfBaselineMetrics;
}

export interface PerfBaselineComparison {
  status: PerfBaselineStatus;
  load: string;
  tolerancePct: number;
  minDeltaMs: number;
  current: PerfBaselineMetrics;
  baseline?: PerfBaselineMetrics;
  approvedAt?: string;
  approvedBy?: string;
  runId?: string;
  baselineIsolated?: boolean;
  currentIsolated: boolean;
  regressions: string[];
  deltas?: {
    p95Pct?: number;
    p99Pct?: number;
    errorRateDelta?: number;
  };
  artifact?: string;
}

export interface PerfLoadRecord {
  index: number;
  name: string;
  url: string;
  method: string;
  transport: PerfTransport;
  durationMs: number;
  concurrency: number;
  warmupMs: number;
  total: number;
  success: number;
  failure: number;
  errorRate: number;
  rps: number;
  replyBytes?: number;
  minMs: number;
  avgMs: number;
  p50Ms: number;
  p95Ms: number;
  p99Ms: number;
  maxMs: number;
  windows: PerfWindow[];
  metrics?: Record<string, unknown>;
  metricError?: string;
  samples?: Array<{ status: number | null; latencyMs: number; error?: string }>;
  artifact: string;
  error?: string;
  baseline?: PerfBaselineComparison;
}

export type EmbeddedFrameStatus = 'ok' | 'mismatch' | 'timeout' | 'error';

export interface EmbeddedFrameRecord {
  index: number;
  name: string;
  sent: string;
  response?: string;
  status: EmbeddedFrameStatus;
  rttMs?: number;
  expectWithinMs?: number;
  expectation?: unknown;
  error?: string;
  artifact: string;
}

export type EmbeddedHilStatus = 'ok' | 'mismatch' | 'error';

export interface EmbeddedHilRecord {
  index: number;
  kind: 'power' | 'firmware';
  name: string;
  status: EmbeddedHilStatus;
  request: Record<string, unknown>;
  response?: unknown;
  httpStatus?: number;
  frame?: EmbeddedFrameRecord;
  error?: string;
  artifact: string;
  durationMs: number;
}

export interface EmbeddedTimingStats {
  count: number;
  minRttMs: number;
  p50RttMs: number;
  p95RttMs: number;
  maxRttMs: number;
  jitterMs: number;
}

export interface EmbeddedHilSummary {
  controlUrl: string;
  reliability: 'high' | 'low';
  actions: EmbeddedHilRecord[];
  timing: EmbeddedTimingStats;
}

export interface EmbeddedResult {
  mode: 'simulation' | 'log' | 'hil';
  transport?: EmbeddedTransport;
  frames: EmbeddedFrameRecord[];
  logs: DesktopLogInfo[];
  hil?: EmbeddedHilSummary;
  summary: string;
  artifact: string;
}

export type AdapterDiffKind = 'api' | 'cli' | 'embedded';
export type AdapterDiffStatus = 'same' | 'changed' | 'added' | 'removed' | 'no_reference' | 'error';

export interface AdapterDiffChange {
  path: string;
  kind: 'added' | 'removed' | 'changed';
  before?: string;
  after?: string;
}

export interface AdapterDiffItem {
  kind: AdapterDiffKind;
  key: string;
  scene: string;
  name: string;
  status: AdapterDiffStatus;
  beforeHash?: string;
  afterHash?: string;
  beforeArtifact?: string;
  afterArtifact?: string;
  changes: AdapterDiffChange[];
  truncated: boolean;
  error?: string;
}

export interface AdapterDiffSummary {
  total: number;
  same: number;
  changed: number;
  added: number;
  removed: number;
  noReference: number;
  errors: number;
  byKind: Record<AdapterDiffKind, { total: number; changed: number }>;
}

export interface AdapterDiffReference {
  status: 'previous_run' | 'none';
  runId?: string;
  createdAt?: string;
}

export interface AdapterDiffReport {
  schema: 'eyeguard.adapter-diff/1';
  runId: string;
  project: string;
  type: ProjectType;
  generatedAt: string;
  reference: AdapterDiffReference;
  verdictImpact: 'none';
  summary: AdapterDiffSummary;
  items: AdapterDiffItem[];
}

export interface VisionIssue {
  type: string;
  severity: IssueSeverity;
  description: string;
  evidenceRegion?: string;
  suggestion?: string;
}

export interface VisionUsage {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
}

export interface VisionCheckOutput {
  checkId: string;
  verdict: VisionVerdict;
  confidence: number;
  issues: VisionIssue[];
  summary: string;
}

export interface VisionProviderOutput {
  provider: string; model: string; status: 'ok' | 'error';
  error?: string; cached: boolean; attempts: number; durationMs: number;
  usage?: VisionUsage; costUsd?: number; checks?: VisionCheckOutput[];
  modelVersion?: string; promptHash?: string;
  routing?: { role: 'primary' | 'fallback'; health: 'ok' | 'failed' | 'skipped'; circuit: 'closed' | 'open' | 'half_open' };
}

export interface VisionProviderVerdict {
  provider: string;
  verdict: VisionVerdict;
  confidence?: number;
  summary?: string;
}

export interface VisionCheckVote {
  checkId: string;
  description: string;
  verdict: VisionVerdict;
  reason: string;
  conflict: boolean;
  highSeverity: boolean;
  availableProviders: number;
  issues: VisionIssue[];
  providerVerdicts: VisionProviderVerdict[];
}

export interface SceneVisionResult {
  status: 'evaluated' | 'skipped' | 'disabled' | 'no_screenshot' | 'all_failed';
  reason?: string; outputs: VisionProviderOutput[]; votes: VisionCheckVote[];
  routing?: { promptVersion: string; promptHash: string; healthCheck: boolean; fallbackConfigured: boolean; providers: Array<{ provider: string; model: string; modelVersion?: string; role: 'primary' | 'fallback'; health: 'ok' | 'failed' | 'skipped'; circuit: 'closed' | 'open' | 'half_open'; status: 'ok' | 'error'; cached: boolean; attempts: number; error?: string }> };
}

export interface VisionRunSummary {
  enabled: boolean;
  providers: string[];
  checks: number;
  passed: number;
  failed: number;
  unknown: number;
  conflicts: number;
  highIssues: number;
  providerCalls: number;
  providerErrors: number;
  cachedCalls: number;
  inputTokens: number;
  outputTokens: number;
  costUsd?: number;
}

export interface CoverageReport {
  passed: boolean;
  requiredScenes: string[];
  missingScenes: string[];
  requiredCheckTypes: string[];
  missingCheckTypes: string[];
  requiredStates: string[];
  missingStates: string[];
  notes: string[];
  coveredScenes: string[];
  coveredCheckTypes: string[];
  coveredStates?: string[];
}

export interface RiskBudgetReport {
  passed: boolean;
  exceeded: boolean;
  reasons: string[];
  limits: RiskBudgetConfig;
  usage: {
    deterministicFailures: number;
    unknown: number;
    visualConflicts: number;
    autonomousHighIssues: number;
    chaosHighIssues: number;
    costUsd?: number;
    unpricedCalls?: number;
  };
}

export type CostSourceKind = 'vision' | 'critic' | 'explorer' | 'chaos' | 'causal' | 'traversal_vlm';

export interface RunCostSource {
  kind: CostSourceKind;
  label: string;
  costUsd?: number;
  tokens?: number;
  calls?: number;
  cachedCalls?: number;
}

export interface RunCostReport {
  sources: RunCostSource[];
  totalUsd?: number;
  limitUsd?: number;
  exceeded: boolean;
  unpricedCalls: number;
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
  recording?: RecordingResult;
  videoEvidence?: VideoEvidenceResult;
  temporalVlmAdvisory?: TemporalVlmAdvisory;
  temporal?: TemporalResult;
  visualTimeline?: TimelineResult;
  probeSeries?: ProbeSeriesResult;
  replayConsistency?: ReplayConsistencyResult;
  scriptedCheck?: ScriptedCheckResult;
  probes?: ProbeCapture[];
  traversals?: TraversalResult[];
  requests?: ApiRequestRecord[];
  executions?: CliExecRecord[];
  libraryRuns?: LibraryRunRecord[];
  perfLoads?: PerfLoadRecord[];
  embedded?: EmbeddedResult;
  desktop?: DesktopCapture;
  vision?: SceneVisionResult;
  critic?: CriticResult;
  jointScenario?: string;
  jointChannel?: string;
  jointChannelType?: ProjectType;
}

export interface JointExtractResult {
  name: string;
  expr: string;
  sensitive: boolean;
  status: 'ok' | 'error';
  value?: unknown;
  valueLength?: number;
  error?: string;
}

export interface JointChannelResult {
  name: string;
  type: ProjectType;
  adapter: AdapterDeclaration;
  verdict: Verdict;
  reasons: string[];
  sceneNames: string[];
  extracts: JointExtractResult[];
}

export interface JointScenarioResult {
  name: string;
  verdict: Verdict;
  reasons: string[];
  startedAt: string;
  durationMs: number;
  channels: JointChannelResult[];
  checks: CheckResult[];
  variables: Record<string, unknown>;
  error?: string;
}

export interface JointRunResult {
  schema: 'eyeguard.joint/1';
  scenarios: JointScenarioResult[];
  variables: Record<string, Record<string, unknown>>;
  extracted: number;
  extractionFailures: number;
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
  visionChecks: number;
  visionFailures: number;
  visualConflicts: number;
  visionUnknown: number;
  criticScenes: number;
  criticIssues: number;
  criticHighIssues: number;
  criticConflicts: number;
  providerErrors: number;
  cachedCalls: number;
  exploreSteps: number;
  exploreStates: number;
  exploreBugs: number;
  bugHistoryNew?: number;
  bugHistoryRecurring?: number;
  bugHistoryNotSeen?: number;
  bugHistoryTracked?: number;
  causalHypotheses: number;
  causalSupported: number;
  causalUnverified: number;
  causalRejected: number;
  causalSeamTypes: number;
  causalCostUsd?: number;
  strategySources: number;
  strategyHints: number;
  autonomousFindings: number;
  invariantFailures: number;
  chaosExperiments: number;
  chaosFindings: number;
  recordedScenes: number;
  keyframes: number;
  temporalAnomalies: number;
  temporalHighAnomalies: number;
  probeChecks: number;
  probeFailures: number;
  probeScenes: number;
  traversalSteps: number;
  traversalFindings: number;
  traversalCoverage?: number;
  traversalVlmDecisions: number;
  traversalVlmCalls: number;
  traversalVlmErrors: number;
  traversalVlmCostUsd?: number;
  protocolChecks: number;
  protocolFailures: number;
  metricChecks: number;
  metricFailures: number;
  apiRequests: number;
  apiRequestFailures: number;
  cliExecs: number;
  cliFailures: number;
  libraryRuns: number;
  libraryFailures: number;
  perfLoads: number;
  perfErrors: number;
  perfP95Ms?: number;
  perfBaselineMissing: number;
  perfBaselineRegressions: number;
  embeddedFrames: number;
  embeddedFailures: number;
  embeddedHilActions: number;
  embeddedHilFailures: number;
  jointScenarios?: number;
  jointChannels?: number;
  jointChecks?: number;
  jointFailures?: number;
  jointExtracted?: number;
  jointExtractionFailures?: number;
  securityFindings?: number;
  securityBlocking?: number;
  securityScannerErrors?: number;
  securityAccepted?: number;
  consensusGroups?: number;
  consensusConflicts?: number;
  consensusIncomplete?: number;
  specStatus?: string;
  exceptionsApplied?: number;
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
  coverageJson: string;
  riskJson: string;
  reviewJson?: string;
  jointJson?: string;
  causalJson?: string;
  adapterDiffJson?: string;
  strategyJson?: string;
  exploreDir?: string;
  stateGraphJson?: string;
  actionTracesJson?: string;
  findingsJson?: string;
  bugsDir?: string;
  chaosTracesJson?: string;
  criticJson?: string;
  consensusJson?: string;
  specJson?: string;
  exceptionsJson?: string;
  reviewCoverageJson?: string;
  securityJson?: string;
  securitySarif?: string;
  sbomJson?: string;
  videos?: string[];
  videoClips?: string[];
  videoContactSheets?: string[];
  videoEvidenceJson?: string[];
  probes?: string[];
  traversals?: string[];
  requests?: string[];
  executions?: string[];
  libraryReports?: string[];
  perfLoads?: string[];
  embedded?: string[];
}

export type ReviewCategory =
  | 'runtime'
  | 'checks'
  | 'vision'
  | 'critic'
  | 'recording'
  | 'temporal'
  | 'timeline'
  | 'probe'
  | 'replay'
  | 'scripted'
  | 'traversal'
  | 'baseline'
  | 'diff'
  | 'consensus'
  | 'spec'
  | 'explore';

export interface ReviewCluster {
  code: string;
  label: string;
  category: ReviewCategory;
  hits: number;
  units: string[];
  repeated: boolean;
  deterministicizable: boolean;
  suggestion?: string;
  samples: string[];
  evidence: string[];
}

export interface ReviewReport {
  schema: 'eyeguard.review/1';
  project: string;
  type: ProjectType;
  unitCount: number;
  passed: number;
  needsReview: number;
  blocked: number;
  reviewRate: number;
  clusters: ReviewCluster[];
  top: string[];
  unmatchedHits: number;
  unmatchedSamples: string[];
  boundary: string;
}

export interface RunResult {
  schemaVersion: string;
  runId: string;
  project: string;
  type: ProjectType;
  sceneFilter?: string;
  adapter: AdapterDeclaration;
  createdAt: string;
  finishedAt?: string;
  verdict: Verdict;
  verdictLabel: string;
  reasons: string[];
  scenes: SceneResult[];
  summary: RunSummary;
  review: ReviewReport;
  vision: VisionRunSummary;
  coverage: CoverageReport;
  risk: RiskBudgetReport;
  cost: RunCostReport;
  explore?: ExploreResult;
  bugHistory?: BugHistorySummary;
  causal?: CausalResult;
  adapterDiff?: AdapterDiffReport;
  joint?: JointRunResult;
  security?: SecurityRunResult;
  consensus?: ConsensusReport;
  spec?: SpecRunResult;
  reviewExceptions?: ReviewExceptionReport;
  reviewCoverage?: ReviewCoverageReport;
  environment: RunEnvironment;
  artifacts: RunArtifacts;
}

export interface BatchResult {
  result: RunResult;
  runDir: string;
}
