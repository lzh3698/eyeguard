// 场景执行与收尾之间共享的状态类型（D-102 拆分 run-scene.ts）。
import type { Page } from 'playwright';
import type {
  CaptureResult,
  CompiledCheck,
  Config,
  ProbeCapture,
  ProbeSeriesRun,
  ReplayComparison,
  SceneConfig,
  SceneResult,
  ScriptedExpectationResult,
  TemporalAnomaly,
  TemporalSample,
  TimelineSamplingInfo,
  TimelineSuppressedCandidate,
  TimelineSuppressionAudit,
  TraversalResult,
  VideoRuntime,
} from '../types.js';
import type { ReplayRunOutput } from '../temporal/replay.js';
import type { TimelineAdaptiveInfo } from '../temporal/flicker.js';

export interface SceneRunOutcome {
  result: SceneResult;
  currentAbs: string | null;
}

export interface TimelineRun {
  mode: 'raf' | 'step' | 'screencast';
  fps: number;
  startOffsetMs: number;
  frames: number;
  durationMs: number;
  anomalies: TemporalAnomaly[];
  suppressed?: number;
  suppressions?: TimelineSuppressedCandidate[];
  audit?: TimelineSuppressionAudit;
  adaptive?: TimelineAdaptiveInfo;
  sampling?: TimelineSamplingInfo;
  reason?: string;
}

export interface EvidenceRun {
  run: number;
  fps: number;
  startOffsetMs: number;
  durationMs: number;
  anomalies: TemporalAnomaly[];
}

export interface ScriptedEvidenceRun {
  run: number;
  fps: number;
  startOffsetMs: number;
  anomalies: TemporalAnomaly[];
}

export interface ReplayMeta {
  seed: number;
  fps: number;
  frames: number;
  blockTolerance: number;
  mismatchRatio: number;
}

export interface ScriptedMeta {
  runs: number;
  fps: number;
  frames: number;
}

export interface SceneFinalizeState {
  config: Config;
  scene: SceneConfig;
  sceneDir: string;
  runDir: string;
  runId: string;
  video: VideoRuntime;
  page: Page;
  start: number;
  startedAt: string;
  capture: CaptureResult;
  compiled: CompiledCheck[];
  actionTraces: SceneResult['actions'];
  screenshots: string[];
  lastScreenshotAbs: string | null;
  sceneError: string | undefined;
  temporalSamples: TemporalSample[];
  temporalErrors: string[];
  temporalFrames: number;
  timelineRuns: TimelineRun[];
  replayEvidenceRuns: EvidenceRun[];
  scriptedEvidenceRuns: ScriptedEvidenceRun[];
  probes: ProbeCapture[];
  probeSeriesRuns: ProbeSeriesRun[];
  replayRuns: ReplayRunOutput[];
  replayComparisons: ReplayComparison[];
  replayAnomalies: TemporalAnomaly[];
  replayErrors: string[];
  replayMeta: ReplayMeta | undefined;
  scriptedResults: ScriptedExpectationResult[];
  scriptedAnomalies: TemporalAnomaly[];
  scriptedErrors: string[];
  scriptedCount: number;
  scriptedMeta: ScriptedMeta | undefined;
  traversals: TraversalResult[];
  lastProbeSnapshot: unknown;
}
