import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { copyFile, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type {
  ActionTrace,
  AdapterDiffReport,
  BaselineInfo,
  CaptureResult,
  CausalResult,
  CheckResult,
  CompiledCheck,
  Config,
  ConsensusReport,
  CriticIssue,  CriticResult,
  DesktopAttemptInfo,
  DesktopLogInfo,
  DiffResult,
  ExploreResult,
  ExplorerBudgetConfig,
  JointRunResult,
  ProbeCapture,
  ProbeSeriesResult,
  ProbeSeriesRun,
  RecordingResult,
  ReplayComparison,
  ReplayConsistencyResult,
  RunCostReport,
  RunResult,
  ReviewExceptionReport,
  SceneConfig,
  SceneResult,
  SceneVisionResult,
  ScriptedCheckResult,
  ScriptedExpectationResult,
  SecurityRunResult,
  SpecRunResult,
  TemporalAnomaly,
  TemporalResult,
  TemporalSample,
  TemporalVlmAdvisory,
  TimelineCoverage,
  TimelineResult,
  TimelineSamplingInfo,
  TimelineSuppressedCandidate,
  TimelineSuppressionAudit,
  TimelineSuppressionReason,
  TraversalResult,
  Verdict,
  VideoRuntime,
  VisionRunSummary,
} from './types.js';
import { compileScene } from './checks/compiler.js';
import { executeCheck } from './assertions/deterministic.js';
import { attachCapture } from './capture/session.js';
import { compareImages, ImageSizeMismatchError } from './diff/compare.js';
import { buildAdapterDiffReport, serializeAdapterDiffReport } from './diff/adapter.js';
import {
  baselineImagePath,
  installBaseline,
  readBaselineMeta,
} from './baseline/store.js';
import { evaluateSceneDrift, pngSize } from './baseline/governance.js';
import { startProjectServer, type ServerHandle } from './runner/start-command.js';
import { executeAction, describeAction } from './runner/actions.js';
import { combineVerdicts, evaluateSceneVerdict } from './verdict/engine.js';
import { evaluateConsensus } from './consensus/engine.js';
import { evaluateSpec, SPEC_BOUNDARY } from './spec/engine.js';
import { applyReviewExceptions, EXCEPTION_BOUNDARY } from './review-exceptions/engine.js';
import { judgeSceneVision } from './vision/judge.js';
import { evaluateCoverage } from './coverage/engine.js';
import { evaluateRiskBudget } from './risk/engine.js';
import { runExplorer } from './explore/loop.js';
import { runDesktopExplorer } from './explore/desktop-loop.js';
import { checkDesignRules } from './critic/rules.js';
import { judgeSceneCritic } from './critic/judge.js';
import { resolveFfmpeg } from './record/ffmpeg.js';
import { finalizePageVideo } from './record/video.js';
import { buildVideoEvidence } from './record/video-evidence.js';
import type { VideoEvidenceResult } from './types.js';
import { startDesktopRecorder, type DesktopRecorder } from './record/desktop.js';
import { sampleFrames } from './temporal/sample.js';
import { analyzeFrames } from './temporal/detector.js';
import { captureTimeline } from './temporal/timeline.js';
import { captureScreencast } from './temporal/screencast.js';
import { captureReplayRuns, compareReplayRuns, type ReplayRunOutput } from './temporal/replay.js';
import { captureScriptedCheck, evaluateScriptedExpectations } from './temporal/scripted.js';
import { detectTimelineDetailed, evaluateTimelineSampling } from './temporal/flicker.js';
import type { TimelineAdaptiveInfo, TimelineDetectOutput } from './temporal/flicker.js';
import { buildTemporalVlmAdvisory, TEMPORAL_ADVISORY_NOTE } from './temporal/vlm-advisory.js';
import type { TemporalAdvisoryAnomaly } from './temporal/vlm-advisory.js';
import { captureProbe } from './probe/capture.js';
import { sampleProbeSeries } from './probe/series.js';
import { engineBridgeLabel } from './probe/engines.js';
import { runGridTraversal } from './game/traverse.js';
import { runNavmeshTraversal } from './game/navmesh.js';
import { runAdapterScene } from './adapters/run.js';
import {
  buildDesktopContext,
  desktopCapture,
  desktopClick,
  desktopFill,
  desktopKeys,
  desktopScreenshot,
  ensureDesktopHelper,
  evaluateDesktopCheck,
  readDesktopLogs,
  type DesktopSnapshot,
} from './adapters/desktop.js';
import { adapterDeclaration, getAdapter } from './adapters/registry.js';
import { emptyBugHistorySummary, updateBugHistory } from './history/bugs.js';
import { runCausal } from './causal/run.js';
import { runJointScenarios } from './joint/run.js';
import { renderMarkdown } from './report/markdown.js';
import { renderHtml } from './report/html.js';
import { buildReviewReport } from './report/review.js';
import { runSecurityReview } from './security/runner.js';
import { mergeSecurityVerdict } from './security/model.js';
import { redactObject, redactText } from './security/redact.js';
import {
  createRunDirectory,
  ensureDir,
  fileExists,
  nowIso,
  relativeTo,
  safeSegment,
  sha256File,
  truncate,
  verdictLabel,
  writeJson,
} from './util.js';

export interface RunProjectOptions {
  sceneName?: string;
  exploreOnly?: boolean;
  explorerBudget?: Partial<ExplorerBudgetConfig>;
  chaos?: boolean;
  onProgress?: (message: string) => void;
}

export interface RunProjectOutput {
  result: RunResult;
  runDir: string;
}

function emptyCapture(): CaptureResult {
  return { consoleErrors: [], pageErrors: [], networkFailures: [], warnings: [] };
}

function fallbackExplore(config: Config, error: unknown): ExploreResult {
  const message = truncate((error as Error)?.message ?? String(error), 1000);
  const required = config.gate.coverage;
  return {
    enabled: true,
    adapter: config.type === 'desktop' ? 'desktop' : 'web',
    status: 'failed',
    reason: message,
    startedAt: nowIso(),
    finishedAt: nowIso(),
    durationMs: 0,
    goal: config.explorer.goal,
    budget: config.explorer.budget,
    usage: { steps: 0, minutes: 0, tokens: 0 },
    states: [],
    edges: [],
    steps: [],
    findings: [],
    bugs: [],
    plannerCalls: 0,
    plannerErrors: 1,
    plannerTokens: 0,
    coverage: {
      passed: required.requiredScenes.length === 0
        && required.requiredCheckTypes.length === 0
        && required.requiredStates.length === 0,
      requiredScenes: required.requiredScenes,
      missingScenes: required.requiredScenes,
      requiredCheckTypes: required.requiredCheckTypes,
      missingCheckTypes: required.requiredCheckTypes,
      requiredStates: required.requiredStates,
      missingStates: required.requiredStates,
      notes: ['探索启动失败，无法计算状态覆盖'],
      coveredScenes: [],
      coveredCheckTypes: [],
      coveredStates: [],
    },
    verdict: 'needs_review',
    reasons: [`探索启动失败：${message}`],
  };
}

function emptyDiff(threshold: number, message: string): DiffResult {
  return { status: 'error', threshold, message };
}

function fallbackScene(scene: SceneConfig, error: unknown, threshold: number): SceneResult {
  const message = truncate((error as Error)?.message ?? String(error), 1000);
  return {
    name: scene.name,
    verdict: 'blocked',
    reasons: [`场景内部错误：${message}`],
    startedAt: nowIso(),
    durationMs: 0,
    actions: [],
    checks: [],
    capture: emptyCapture(),
    diff: emptyDiff(threshold, message),
    baseline: { status: 'missing', message: '场景未完成，无法确认基线' },
    screenshots: [],
    error: message,
  };
}

interface SceneRunOutcome {
  result: SceneResult;
  currentAbs: string | null;
}

async function runScene(
  config: Config,
  context: BrowserContext,
  scene: SceneConfig,
  runDir: string,
  runId: string,
  video: VideoRuntime,
): Promise<SceneRunOutcome> {
  const sceneDir = path.join(runDir, 'scenes', safeSegment(scene.name));
  await ensureDir(sceneDir);
  const page: Page = await context.newPage();
  page.setDefaultTimeout(config.capture.timeoutMs);
  const collector = attachCapture(page, config.capture);

  const startedAt = nowIso();
  const start = Date.now();
  const actionTraces: SceneResult['actions'] = [];
  const screenshots: string[] = [];
  let lastScreenshotAbs: string | null = null;
  let sceneError: string | undefined;
  const gameChecks: CompiledCheck[] = config.game.probeChecks.map((expr, index) => ({
    id: `g${index + 1}`,
    source: 'check',
    type: 'probe',
    kind: 'probe_expr',
    description: `引擎探针：${expr}`,
    expr,
  }));
  const compiled = [...compileScene(scene), ...gameChecks];
  const screenshotCounts = new Map<string, number>();
  const temporalSamples: TemporalSample[] = [];
  const temporalErrors: string[] = [];
  let temporalFrames = 0;
  const timelineRuns: Array<{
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
  }> = [];
  const replayEvidenceRuns: Array<{
    run: number;
    fps: number;
    startOffsetMs: number;
    durationMs: number;
    anomalies: TemporalAnomaly[];
  }> = [];
  const scriptedEvidenceRuns: Array<{
    run: number;
    fps: number;
    startOffsetMs: number;
    anomalies: TemporalAnomaly[];
  }> = [];
  let replayEvidenceCount = 0;
  let scriptedEvidenceCount = 0;
  const probes: ProbeCapture[] = [];
  const probeSeriesRuns: ProbeSeriesRun[] = [];
  const replayRuns: ReplayRunOutput[] = [];
  const replayComparisons: ReplayComparison[] = [];
  const replayAnomalies: TemporalAnomaly[] = [];
  const replayErrors: string[] = [];
  let replayMeta: {
    seed: number;
    fps: number;
    frames: number;
    blockTolerance: number;
    mismatchRatio: number;
  } | undefined;
  const scriptedResults: ScriptedExpectationResult[] = [];
  const scriptedAnomalies: TemporalAnomaly[] = [];
  const scriptedErrors: string[] = [];
  let scriptedCount = 0;
  let scriptedMeta: {
    runs: number;
    fps: number;
    frames: number;
  } | undefined;
  const traversals: TraversalResult[] = [];
  let lastProbeSnapshot: unknown;
  let probeCount = 0;
  let traversalCount = 0;
  const probeNames = new Set<string>();

  for (let index = 0; index < scene.actions.length; index += 1) {
    const action = scene.actions[index]!;
    const actionStart = Date.now();
    if (action.kind === 'frames') {
      try {
        const count = action.count ?? config.temporal.frameCount;
        const intervalMs = action.intervalMs ?? config.temporal.intervalMs;
        const sampleIndex = temporalSamples.length + 1;
        const outDir = path.join(sceneDir, 'temporal', `sample-${sampleIndex}`);
        const captured = await sampleFrames({
          page,
          count,
          intervalMs,
          outDirAbs: outDir,
          runDir,
          indexOffset: temporalFrames,
        });
        temporalFrames += captured.frames.length;
        const analyzed = analyzeFrames({
          index: sampleIndex,
          frames: captured.frames,
          buffers: captured.buffers,
          threshold: config.temporal.changeThreshold,
        });
        if (analyzed.sample) temporalSamples.push(analyzed.sample);
        if (analyzed.error) temporalErrors.push(analyzed.error);
        actionTraces.push({
          index: index + 1,
          action: describeAction(action, config.game.dimension),
          ok: true,
          durationMs: Date.now() - actionStart,
        });
      } catch (error) {
        const message = truncate((error as Error).message ?? String(error), 1000);
        actionTraces.push({
          index: index + 1,
          action: describeAction(action, config.game.dimension),
          ok: false,
          durationMs: Date.now() - actionStart,
          error: message,
        });
        sceneError = `动作 ${index + 1}（${describeAction(action, config.game.dimension)}）失败：${message}`;
        break;
      }
      continue;
    }
    if (action.kind === 'timeline') {
      try {
        const timelineCfg = config.temporal.timeline;
        const mode = action.mode ?? timelineCfg.mode;
        const fps = action.fps ?? timelineCfg.fps;
        const durationMs = action.durationMs ?? timelineCfg.durationMs;
        const captured = mode === 'screencast'
          ? await captureScreencast({
              page,
              durationMs,
              cols: timelineCfg.blockCols,
              rows: timelineCfg.blockRows,
              region: timelineCfg.region,
              channels: timelineCfg.channels,
              maxWidth: timelineCfg.maxWidth,
              subBlocks: timelineCfg.subBlock ? 2 : 1,
            })
          : await captureTimeline({
              page,
              mode,
              fps,
              durationMs,
              cols: timelineCfg.blockCols,
              rows: timelineCfg.blockRows,
              region: timelineCfg.region,
              selector: timelineCfg.selector,
              channels: timelineCfg.channels,
              subBlocks: timelineCfg.subBlock ? 2 : 1,
            });
        const spanMs = captured.records.length >= 2
          ? captured.records[captured.records.length - 1]!.t - captured.records[0]!.t
          : 0;
        const effectiveFps = spanMs > 0
          ? Math.round(((captured.records.length - 1) / (spanMs / 1000)) * 10) / 10
          : Math.round((captured.records.length / (durationMs / 1000)) * 10) / 10;
        const runFps = mode === 'screencast' ? effectiveFps : fps;
        const detectorFps = mode === 'screencast' ? Math.max(1, Math.round(effectiveFps)) : fps;
        const detectInput = {
          records: captured.records,
          cols: timelineCfg.blockCols,
          rows: timelineCfg.blockRows,
          mode,
          expectedFps: detectorFps,
          flickerMinHz: timelineCfg.flickerMinHz,
          flickerMaxHz: timelineCfg.flickerMaxHz,
          flickerMinAmplitude: timelineCfg.flickerMinAmplitude,
          flickerMinCycles: timelineCfg.flickerMinCycles,
          jitterStd: timelineCfg.jitterStd,
          motionFilter: timelineCfg.motionFilter,
          adaptiveThreshold: timelineCfg.adaptiveThreshold,
          subBlock: timelineCfg.subBlock,
          subBlockMinAmplitude: timelineCfg.subBlockMinAmplitude,
          driftMinDelta: timelineCfg.driftMinDelta,
          driftMinRsquared: timelineCfg.driftMinRsquared,
          driftScope: timelineCfg.driftScope,
          channels: timelineCfg.channels,
        } satisfies Parameters<typeof detectTimelineDetailed>[0];
        const detected: TimelineDetectOutput = captured.error
          ? {
              anomalies: [],
              suppressed: 0,
              suppressions: [],
              adaptive: {
                enabled: timelineCfg.adaptiveThreshold,
                noiseFloor: 0,
                effectiveMinAmplitude: timelineCfg.flickerMinAmplitude,
                effectiveJitterStd: timelineCfg.jitterStd,
              },
              sampling: evaluateTimelineSampling({
                records: captured.records,
                mode,
                expectedFps: detectorFps,
                flickerMinHz: timelineCfg.flickerMinHz,
                flickerMaxHz: timelineCfg.flickerMaxHz,
                flickerMinCycles: timelineCfg.flickerMinCycles,
              }),
            }
          : detectTimelineDetailed(detectInput);
        // 抑制双跑审计：过滤开启时存在被抑制候选，就用关闭 motion_filter 再跑一遍，
        // 把“关闭复核可见多少候选”如实写进产物，不改变判定
        let audit: TimelineSuppressionAudit | undefined;
        if (!captured.error && detected.suppressed > 0 && timelineCfg.motionFilter) {
          const off = detectTimelineDetailed({ ...detectInput, motionFilter: false });
          const counts = { flicker: 0, colorFlicker: 0, jitter: 0, drift: 0 };
          for (const anomaly of off.anomalies) {
            if (anomaly.kind === 'flicker') counts.flicker += 1;
            else if (anomaly.kind === 'color_flicker') counts.colorFlicker += 1;
            else if (anomaly.kind === 'jitter') counts.jitter += 1;
            else if (anomaly.kind === 'drift') counts.drift += 1;
          }
          audit = {
            motionFilterOff: { anomalies: off.anomalies.length, ...counts },
            extraCandidates: Math.max(0, off.anomalies.length - detected.anomalies.length),
          };
        }
        timelineRuns.push({
          mode,
          fps: runFps,
          startOffsetMs: actionStart - start,
          frames: captured.records.length,
          durationMs: mode === 'screencast' && spanMs > 0 ? Math.round(spanMs) : durationMs,
          anomalies: detected.anomalies,
          suppressed: detected.suppressed,
          suppressions: detected.suppressions,
          ...(audit ? { audit } : {}),
          adaptive: detected.adaptive,
          sampling: detected.sampling,
          reason: captured.error,
        });
        actionTraces.push({
          index: index + 1,
          action: describeAction(action, config.game.dimension),
          ok: true,
          durationMs: Date.now() - actionStart,
        });
      } catch (error) {
        const message = truncate((error as Error).message ?? String(error), 1000);
        actionTraces.push({
          index: index + 1,
          action: describeAction(action, config.game.dimension),
          ok: false,
          durationMs: Date.now() - actionStart,
          error: message,
        });
        sceneError = `动作 ${index + 1}（${describeAction(action, config.game.dimension)}）失败：${message}`;
        break;
      }
      continue;
    }
    if (action.kind === 'probe') {
      probeCount += 1;
      const baseName = safeSegment(action.name ?? `probe-${probeCount}`);
      let name = baseName;
      for (let suffix = 2; probeNames.has(name); suffix += 1) name = `${baseName}-${suffix}`;
      probeNames.add(name);
      try {
        const snapshot = await captureProbe(page, config.engine);
        lastProbeSnapshot = snapshot.data;
        const probesDir = path.join(sceneDir, 'probes');
        await ensureDir(probesDir);
        const artifactAbs = path.join(probesDir, `${name}.json`);
        await writeJson(artifactAbs, {
          schema_version: 'eyeguard.probe/1',
          scene: scene.name,
          name,
          source: snapshot.source,
          captured_at: snapshot.capturedAt,
          engine: {
            kind: snapshot.engine.kind,
            name: snapshot.engine.name,
            bridge_status: snapshot.engine.bridgeStatus,
            contract: snapshot.engine.contract,
            bridge_engine: snapshot.engine.bridgeEngine,
            version: snapshot.engine.version,
            warnings: snapshot.engine.warnings,
          },
          snapshot: snapshot.data,
        });
        const keys = Object.keys(snapshot.data);
        const bridgeSuffix = snapshot.engine.bridgeStatus === 'not_applicable'
          ? ''
          : `（${snapshot.engine.name} ${engineBridgeLabel(snapshot.engine.bridgeStatus)}）`;
        probes.push({
          name,
          status: 'sampled',
          source: snapshot.source,
          capturedAt: snapshot.capturedAt,
          artifact: relativeTo(runDir, artifactAbs),
          keys,
          preview: truncate(JSON.stringify(snapshot.data), 800),
          summary: `${snapshot.source === 'endpoint' ? 'HTTP 端点' : '页面'}探针${bridgeSuffix}，${keys.length} 个字段：${keys.slice(0, 8).join('、') || '无'}`,
          ...(snapshot.engine.bridgeStatus === 'not_applicable'
            ? {}
            : {
              engine: {
                kind: snapshot.engine.kind,
                name: snapshot.engine.name,
                bridge: snapshot.engine.bridgeStatus,
                contract: snapshot.engine.contract,
                bridgeEngine: snapshot.engine.bridgeEngine,
                version: snapshot.engine.version,
                warnings: snapshot.engine.warnings,
              },
            }),
        });
        actionTraces.push({
          index: index + 1,
          action: describeAction(action, config.game.dimension),
          ok: true,
          durationMs: Date.now() - actionStart,
        });
      } catch (error) {
        const message = truncate((error as Error).message ?? String(error), 1000);
        probes.push({
          name,
          status: 'error',
          capturedAt: nowIso(),
          error: message,
          summary: `探针读取失败：${message}`,
        });
        actionTraces.push({
          index: index + 1,
          action: describeAction(action, config.game.dimension),
          ok: false,
          durationMs: Date.now() - actionStart,
          error: message,
        });
        sceneError = `动作 ${index + 1}（${describeAction(action, config.game.dimension)}）失败：${message}`;
        break;
      }
      continue;
    }
    if (action.kind === 'probe_series') {
      try {
        const sampling = await sampleProbeSeries(page, config.engine, {
          durationMs: action.durationMs,
          intervalMs: action.intervalMs,
          watch: action.watch,
        });
        probeSeriesRuns.push(sampling.run);
        if (sampling.lastSnapshot) lastProbeSnapshot = sampling.lastSnapshot;
        actionTraces.push({
          index: index + 1,
          action: describeAction(action, config.game.dimension),
          ok: true,
          durationMs: Date.now() - actionStart,
        });
      } catch (error) {
        const message = truncate((error as Error).message ?? String(error), 1000);
        actionTraces.push({
          index: index + 1,
          action: describeAction(action, config.game.dimension),
          ok: false,
          durationMs: Date.now() - actionStart,
          error: message,
        });
        sceneError = `动作 ${index + 1}（${describeAction(action, config.game.dimension)}）失败：${message}`;
        break;
      }
      continue;
    }
    if (action.kind === 'replay_consistency') {
      try {
        const timelineCfg = config.temporal.timeline;
        const captured = await captureReplayRuns({
          page,
          runs: action.runs,
          frames: action.frames,
          fps: action.fps,
          seed: action.seed,
          cols: timelineCfg.blockCols,
          rows: timelineCfg.blockRows,
          region: timelineCfg.region,
          selector: timelineCfg.selector,
          timeoutMs: config.capture.timeoutMs,
        });
        const base = replayRuns.length;
        const offsetRuns = captured.map((run) => ({ ...run, index: base + run.index }));
        replayRuns.push(...offsetRuns);
        replayMeta = {
          seed: action.seed,
          fps: action.fps,
          frames: action.frames,
          blockTolerance: action.blockTolerance,
          mismatchRatio: action.mismatchRatio,
        };
        const compared = compareReplayRuns({
          runs: offsetRuns,
          cols: timelineCfg.blockCols,
          rows: timelineCfg.blockRows,
          blockTolerance: action.blockTolerance,
          mismatchRatio: action.mismatchRatio,
        });
        replayComparisons.push(...compared.comparisons);
        replayAnomalies.push(...compared.anomalies);
        if (compared.anomalies.length > 0) {
          for (const run of offsetRuns) {
            if (run.error || run.records.length === 0) continue;
            const runAnomalies = compared.anomalies.filter((item) => item.runIndex === run.index);
            if (runAnomalies.length === 0) continue;
            replayEvidenceCount += 1;
            replayEvidenceRuns.push({
              run: replayEvidenceCount,
              fps: action.fps,
              startOffsetMs: run.startedAt - start,
              durationMs: run.finishedAt - run.startedAt,
              anomalies: runAnomalies,
            });
          }
        }
        replayErrors.push(...compared.errors);
        actionTraces.push({
          index: index + 1,
          action: describeAction(action, config.game.dimension),
          ok: true,
          durationMs: Date.now() - actionStart,
        });
      } catch (error) {
        const message = truncate((error as Error).message ?? String(error), 1000);
        actionTraces.push({
          index: index + 1,
          action: describeAction(action, config.game.dimension),
          ok: false,
          durationMs: Date.now() - actionStart,
          error: message,
        });
        sceneError = `动作 ${index + 1}（${describeAction(action, config.game.dimension)}）失败：${message}`;
        break;
      }
      continue;
    }
    if (action.kind === 'scripted_check') {
      try {
        const timelineCfg = config.temporal.timeline;
        scriptedCount += 1;
        const probeFrames = [...new Set(
          action.expectations
            .filter((item) => item.kind === 'probe')
            .map((item) => item.at),
        )].sort((a, b) => a - b);
        const captured = await captureScriptedCheck({
          page,
          frames: action.frames,
          fps: action.fps,
          cols: timelineCfg.blockCols,
          rows: timelineCfg.blockRows,
          region: timelineCfg.region,
          selector: timelineCfg.selector,
          probeFrames,
          ...(probeFrames.length > 0
            ? { readProbe: async () => (await captureProbe(page, config.engine)).data }
            : {}),
          timeoutMs: config.capture.timeoutMs,
        });
        scriptedMeta = {
          runs: (scriptedMeta?.runs ?? 0) + 1,
          fps: action.fps,
          frames: action.frames,
        };
        const evaluated = evaluateScriptedExpectations({
          records: captured.records,
          probes: captured.probes,
          cols: timelineCfg.blockCols,
          rows: timelineCfg.blockRows,
          frames: action.frames,
          expectations: action.expectations,
          indexOffset: scriptedResults.length,
          ...(captured.error ? { captureError: captured.error } : {}),
        });
        scriptedResults.push(...evaluated.results);
        scriptedAnomalies.push(...evaluated.anomalies);
        if (evaluated.anomalies.length > 0) {
          scriptedEvidenceCount += 1;
          scriptedEvidenceRuns.push({
            run: scriptedEvidenceCount,
            fps: action.fps,
            startOffsetMs: actionStart - start,
            anomalies: evaluated.anomalies,
          });
        }
        scriptedErrors.push(...evaluated.errors);
        if (captured.error) scriptedErrors.push(`剧本采样失败：${captured.error}`);
        actionTraces.push({
          index: index + 1,
          action: describeAction(action, config.game.dimension),
          ok: true,
          durationMs: Date.now() - actionStart,
        });
      } catch (error) {
        const message = truncate((error as Error).message ?? String(error), 1000);
        actionTraces.push({
          index: index + 1,
          action: describeAction(action, config.game.dimension),
          ok: false,
          durationMs: Date.now() - actionStart,
          error: message,
        });
        sceneError = `动作 ${index + 1}（${describeAction(action, config.game.dimension)}）失败：${message}`;
        break;
      }
      continue;
    }
    if (action.kind === 'traverse') {
      traversalCount += 1;
      const artifactAbs = path.join(sceneDir, `traverse-${traversalCount}.json`);
      try {
        const traverseInput = {
          page,
          engine: config.engine,
          game: config.game,
          mode: action.mode,
          steps: action.steps,
          pathName: action.path,
          screenshots: action.screenshots,
          sceneName: scene.name,
          sceneDir,
          runDir,
          fullPage: config.capture.fullPage,
          artifactAbs,
        };
        const result = config.game.dimension === '3d'
          ? await runNavmeshTraversal(traverseInput)
          : await runGridTraversal(traverseInput);
        traversals.push(result);
        actionTraces.push({
          index: index + 1,
          action: describeAction(action, config.game.dimension),
          ok: true,
          durationMs: Date.now() - actionStart,
        });
      } catch (error) {
        const message = truncate((error as Error).message ?? String(error), 1000);
        actionTraces.push({
          index: index + 1,
          action: describeAction(action, config.game.dimension),
          ok: false,
          durationMs: Date.now() - actionStart,
          error: message,
        });
        sceneError = `动作 ${index + 1}（${describeAction(action, config.game.dimension)}）失败：${message}`;
        break;
      }
      continue;
    }
    try {
      const outcome = await executeAction(page, action, {
        config,
        sceneDir,
        runDir,
        screenshotCounts,
      });
      if (outcome.screenshot) screenshots.push(outcome.screenshot);
      if (outcome.screenshotAbs) lastScreenshotAbs = outcome.screenshotAbs;
      actionTraces.push({
        index: index + 1,
        action: describeAction(action, config.game.dimension),
        ok: true,
        durationMs: Date.now() - actionStart,
      });
    } catch (error) {
      const message = truncate((error as Error).message ?? String(error), 1000);
      actionTraces.push({
        index: index + 1,
        action: describeAction(action, config.game.dimension),
        ok: false,
        durationMs: Date.now() - actionStart,
        error: message,
      });
      sceneError = `动作 ${index + 1}（${describeAction(action, config.game.dimension)}）失败：${message}`;
      break;
    }
  }

  collector.dispose();
  const capture = collector.result;

  let currentAbs: string | null = null;
  if (lastScreenshotAbs) {
    currentAbs = path.join(sceneDir, 'current.png');
    await copyFile(lastScreenshotAbs, currentAbs);
  }

  let criticRuleIssues: CriticIssue[] = [];
  let criticRuleScore: number | undefined;
  let criticRuleError: string | undefined;
  const checkMap = new Map<string, CheckResult>();
  if (sceneError) {
    for (const check of compiled) {
      checkMap.set(check.id, {
        id: check.id,
        source: check.source,
        type: check.type,
        kind: check.kind,
        description: check.description,
        status: check.type === 'uncompiled' ? 'uncompiled' : 'not_run',
        detail: check.type === 'uncompiled' ? (check.reason ?? '无法编译') : '场景执行失败，检查项未执行',
        expr: check.expr,
      });
    }
  } else {
    for (const check of compiled) {
      if (check.type === 'vision') continue;
      checkMap.set(check.id, await executeCheck(page, check, capture, lastProbeSnapshot));
    }
  }

  if (!sceneError && config.critic.enabled) {
    const rules = await checkDesignRules(page, config.critic.designRules);
    criticRuleIssues = rules.issues;
    criticRuleScore = rules.score;
    criticRuleError = rules.error;
  }

  let temporal: TemporalResult | undefined;
  if (temporalFrames > 0 || temporalErrors.length > 0) {
    const anomalies = temporalSamples.flatMap((sample) => sample.anomalies);
    const high = anomalies.filter((item) => item.severity === 'high').length;
    const counts = new Map<string, number>();
    for (const anomaly of anomalies) counts.set(anomaly.kind, (counts.get(anomaly.kind) ?? 0) + 1);
    const kinds = [...counts.entries()].map(([kind, count]) => `${kind} ${count}`).join(' / ');
    const reason = temporalErrors.length > 0 ? temporalErrors.join('；') : undefined;
    const summary = `${temporalSamples.length} 组采样共 ${temporalFrames} 帧；${
      anomalies.length === 0 ? '未发现帧间异常' : `发现 ${anomalies.length} 个帧间异常（${kinds}）`
    }${high > 0 ? `，其中高严重度 ${high} 个` : ''}${temporalErrors.length > 0 ? `；${temporalErrors.length} 组分析失败` : ''}`;
    temporal = {
      status: temporalErrors.length > 0 ? 'error' : 'checked',
      samples: temporalSamples,
      frames: temporalFrames,
      anomalies,
      summary,
      reason,
    };
    const artifactAbs = path.join(sceneDir, 'temporal.json');
    await writeJson(artifactAbs, {
      schema_version: 'eyeguard.temporal/1',
      scene: scene.name,
      threshold: config.temporal.changeThreshold,
      status: temporal.status,
      summary,
      reason: reason ?? null,
      samples: temporalSamples,
    });
    temporal.artifact = relativeTo(runDir, artifactAbs);
  }

  let visualTimeline: TimelineResult | undefined;
  if (timelineRuns.length > 0) {
    const anomalies = timelineRuns.flatMap((item) => item.anomalies);
    const high = anomalies.filter((item) => item.severity === 'high').length;
    const errors = timelineRuns
      .map((item) => item.reason)
      .filter((item): item is string => Boolean(item));
    const frames = timelineRuns.reduce((sum, item) => sum + item.frames, 0);
    const counts = new Map<string, number>();
    for (const anomaly of anomalies) counts.set(anomaly.kind, (counts.get(anomaly.kind) ?? 0) + 1);
    const kinds = [...counts.entries()].map(([kind, count]) => `${kind} ${count}`).join(' / ');
    const dominant = timelineRuns.reduce(
      (best, item) => (item.frames > best.frames ? item : best),
      timelineRuns[0]!,
    );
    const suppressed = timelineRuns.reduce((sum, item) => sum + (item.suppressed ?? 0), 0);
    const suppressions = timelineRuns.flatMap((item) => item.suppressions ?? []);
    const escalatedSuppressed = suppressions.filter((item) => item.escalate).length;
    const suppressionByReason: Partial<Record<TimelineSuppressionReason, number>> = {};
    for (const item of suppressions) {
      suppressionByReason[item.reason] = (suppressionByReason[item.reason] ?? 0) + 1;
    }
    const suppressionReasonLabels: Record<TimelineSuppressionReason, string> = {
      global_shift: '全局位移',
      motion_propagation: '运动传播',
      global_drift: '全局慢变',
      periodic_dedup: '周期去重',
    };
    const suppressionBreakdown = (Object.entries(suppressionByReason) as Array<[TimelineSuppressionReason, number]>)
      .map(([reason, count]) => `${suppressionReasonLabels[reason]} ${count}`)
      .join(' / ');
    const audits = timelineRuns
      .map((item) => item.audit)
      .filter((item): item is TimelineSuppressionAudit => Boolean(item));
    const audit: TimelineSuppressionAudit | undefined = audits.length > 0
      ? {
          motionFilterOff: audits.reduce(
            (acc, item) => ({
              anomalies: acc.anomalies + item.motionFilterOff.anomalies,
              flicker: acc.flicker + item.motionFilterOff.flicker,
              colorFlicker: acc.colorFlicker + item.motionFilterOff.colorFlicker,
              jitter: acc.jitter + item.motionFilterOff.jitter,
              drift: acc.drift + item.motionFilterOff.drift,
            }),
            { anomalies: 0, flicker: 0, colorFlicker: 0, jitter: 0, drift: 0 },
          ),
          extraCandidates: audits.reduce((sum, item) => sum + item.extraCandidates, 0),
        }
      : undefined;
    const samplings = timelineRuns
      .map((item) => item.sampling)
      .filter((item): item is TimelineSamplingInfo => Boolean(item));
    const insufficient = samplings.filter((item) => !item.sufficient);
    const partial = samplings.filter((item) => item.sufficient && !item.complete);
    const insufficientReasons = timelineRuns
      .map((item, index) => (
        item.sampling && !item.sampling.sufficient
          ? `第 ${index + 1} 段（${item.mode}）：${item.sampling.reason ?? '采样不足'}`
          : null
      ))
      .filter((item): item is string => Boolean(item));
    const coveredMaxHz = samplings.length > 0
      ? Math.min(...samplings.map((item) => item.coveredMaxHz))
      : 0;
    const requiredMaxFps = samplings.length > 0
      ? Math.max(...samplings.map((item) => item.requiredMaxFps))
      : 2.5 * config.temporal.timeline.flickerMaxHz;
    const roundedCovered = Math.round(coveredMaxHz * 10) / 10;
    const roundedRequiredMax = Math.round(requiredMaxFps * 10) / 10;
    const coverage: TimelineCoverage | undefined = samplings.length > 0
      ? {
          declaredMinHz: config.temporal.timeline.flickerMinHz,
          declaredMaxHz: config.temporal.timeline.flickerMaxHz,
          coveredMaxHz: roundedCovered,
          requiredMinFps: samplings[0]!.requiredMinFps,
          requiredMaxFps,
          complete: insufficient.length === 0 && partial.length === 0,
          insufficientRuns: insufficient.length,
          partialRuns: partial.length,
          ...(insufficient.length > 0
            ? { note: `采样不足 ${insufficient.length} 段，覆盖能力最低至 ${roundedCovered}Hz` }
            : partial.length > 0
              ? { note: `采样覆盖 ${config.temporal.timeline.flickerMinHz}~${roundedCovered}Hz，声明上限 ${config.temporal.timeline.flickerMaxHz}Hz（完整覆盖需 ≥${roundedRequiredMax}fps）` }
              : {}),
        }
      : undefined;
    const quietText = config.temporal.timeline.channels === 'luma_chroma'
      ? '未发现闪烁/色闪/抖动/卡顿/漂移'
      : '未发现闪烁/抖动/卡顿/漂移';
    const stateText = anomalies.length > 0
      ? `发现 ${anomalies.length} 个时序异常（${kinds}）`
      : insufficient.length > 0
        ? '未形成有效结论（采样不足）'
        : escalatedSuppressed > 0
          ? `抑制候选升级 ${escalatedSuppressed} 项（疑似真实缺陷）`
          : quietText;
    const summary = `${timelineRuns.length} 段时序采样共 ${frames} 帧（${dominant.mode} ${dominant.fps}fps）；${stateText}${
      high > 0 ? `，其中高严重度 ${high} 个` : ''
    }${
      suppressed > 0
        ? `；已过滤 ${suppressed} 项低频/运动候选${suppressionBreakdown ? `（${suppressionBreakdown}）` : ''}${
            escalatedSuppressed > 0 ? `，其中 ${escalatedSuppressed} 项疑似真实缺陷已升级复核` : ''
          }`
        : ''
    }${audit ? `；关闭运动过滤复核可见 ${audit.extraCandidates} 项额外候选` : ''}${
      coverage?.note ? `；${coverage.note}` : ''
    }${errors.length > 0 ? `；${errors.length} 段采样失败` : ''}`;
    const reasonParts = [...errors, ...insufficientReasons];
    visualTimeline = {
      status: errors.length > 0 ? 'error' : insufficient.length > 0 ? 'unknown' : 'checked',
      mode: dominant.mode,
      fps: dominant.fps,
      frames,
      durationMs: timelineRuns.reduce((sum, item) => sum + item.durationMs, 0),
      blocks: {
        cols: config.temporal.timeline.blockCols,
        rows: config.temporal.timeline.blockRows,
      },
      region: config.temporal.timeline.region,
      anomalies,
      suppressed,
      ...(suppressed > 0
        ? {
            suppression: {
              total: suppressed,
              escalated: escalatedSuppressed,
              byReason: suppressionByReason,
              candidates: suppressions,
              ...(audit ? { audit } : {}),
            },
          }
        : {}),
      ...(coverage ? { coverage } : {}),
      summary,
      reason: reasonParts.length > 0 ? reasonParts.join('；') : undefined,
    };
    const artifactAbs = path.join(sceneDir, 'timeline.json');
    await writeJson(artifactAbs, {
      schema_version: 'eyeguard.timeline/1',
      scene: scene.name,
      blocks: visualTimeline.blocks,
      region: visualTimeline.region ?? null,
      coverage: visualTimeline.coverage ?? null,
      suppression: visualTimeline.suppression ?? null,
      thresholds: {
        flicker_min_hz: config.temporal.timeline.flickerMinHz,
        flicker_max_hz: config.temporal.timeline.flickerMaxHz,
        flicker_min_amplitude: config.temporal.timeline.flickerMinAmplitude,
        flicker_min_cycles: config.temporal.timeline.flickerMinCycles,
        jitter_std: config.temporal.timeline.jitterStd,
        motion_filter: config.temporal.timeline.motionFilter,
        adaptive_threshold: config.temporal.timeline.adaptiveThreshold,
        sub_block: config.temporal.timeline.subBlock,
        sub_block_min_amplitude: config.temporal.timeline.subBlockMinAmplitude,
        screencast_max_width: config.temporal.timeline.maxWidth,
        drift_min_delta: config.temporal.timeline.driftMinDelta,
        drift_min_r2: config.temporal.timeline.driftMinRsquared,
        drift_scope: config.temporal.timeline.driftScope,
        channels: config.temporal.timeline.channels,
      },
      status: visualTimeline.status,
      summary,
      runs: timelineRuns,
    });
    visualTimeline.artifact = relativeTo(runDir, artifactAbs);
  }

  let probeSeries: ProbeSeriesResult | undefined;
  if (probeSeriesRuns.length > 0) {
    const anomalies = probeSeriesRuns.flatMap((item) => item.anomalies);
    const high = anomalies.filter((item) => item.severity === 'high').length;
    const paths = probeSeriesRuns.flatMap((item) => item.paths);
    const pathFailures = paths.filter((item) => item.status === 'error');
    const runFailures = probeSeriesRuns
      .map((item) => item.reason)
      .filter((item): item is string => Boolean(item));
    const samples = probeSeriesRuns.reduce((sum, item) => sum + item.samples, 0);
    const summary = `${probeSeriesRuns.length} 段探针序列共 ${samples} 次采样（${paths.length} 条路径）；${
      anomalies.length === 0 ? '未发现参数抖动' : `发现 ${anomalies.length} 个参数异常（param_jitter ${anomalies.length}）`
    }${high > 0 ? `，其中高严重度 ${high} 个` : ''}${pathFailures.length > 0 ? `；${pathFailures.length} 条路径不可用` : ''}${
      runFailures.length > 0 ? `；${runFailures.length} 段采样中断` : ''
    }`;
    const reasonParts = [
      ...runFailures,
      ...pathFailures.map((item) => item.reason ?? `${item.path} 不可用`),
    ];
    probeSeries = {
      status: reasonParts.length > 0 ? 'error' : 'checked',
      runs: probeSeriesRuns,
      samples,
      paths: paths.length,
      anomalies,
      summary,
      ...(reasonParts.length > 0 ? { reason: reasonParts.join('；') } : {}),
    };
    const artifactAbs = path.join(sceneDir, 'probe-series.json');
    await writeJson(artifactAbs, {
      schema_version: 'eyguard.probe-series/1',
      scene: scene.name,
      status: probeSeries.status,
      summary,
      runs: probeSeriesRuns,
    });
    probeSeries.artifact = relativeTo(runDir, artifactAbs);
  }

  let replayConsistency: ReplayConsistencyResult | undefined;
  if (replayRuns.length > 0) {
    const mismatchedFrames = replayComparisons.reduce((sum, item) => sum + item.mismatchedFrames, 0);
    const maxRatio = replayComparisons.reduce((max, item) => Math.max(max, item.maxRatio), 0);
    const high = replayAnomalies.filter((item) => item.severity === 'high').length;
    const runFailures = replayRuns.filter((run) => run.error).length;
    const frames = replayMeta?.frames ?? replayRuns[0]?.frames ?? 0;
    const summary = `${replayRuns.length} 次重放各 ${frames} 帧（${replayMeta?.fps ?? 0}fps，种子 ${replayMeta?.seed ?? 0}）；${
      mismatchedFrames === 0 && replayAnomalies.length === 0
        ? '未发现重放不一致'
        : `发现 ${mismatchedFrames} 帧重放不一致（最大差异占比 ${(maxRatio * 100).toFixed(1)}%）`
    }${high > 0 ? `，其中高严重度 ${high} 帧` : ''}${runFailures > 0 ? `；${runFailures} 次重放失败` : ''}`;
    replayConsistency = {
      status: replayErrors.length > 0 ? 'error' : 'checked',
      seed: replayMeta?.seed ?? 0,
      fps: replayMeta?.fps ?? 0,
      frames,
      runs: replayRuns.map((run) => ({
        index: run.index,
        url: run.url,
        frames: run.frames,
        ...(run.error ? { error: run.error } : {}),
      })),
      blocks: {
        cols: config.temporal.timeline.blockCols,
        rows: config.temporal.timeline.blockRows,
      },
      comparisons: replayComparisons,
      anomalies: replayAnomalies,
      summary,
      ...(replayErrors.length > 0 ? { reason: replayErrors.join('；') } : {}),
    };
    const artifactAbs = path.join(sceneDir, 'replay.json');
    await writeJson(artifactAbs, {
      schema_version: 'eyguard.replay/1',
      scene: scene.name,
      seed: replayConsistency.seed,
      fps: replayConsistency.fps,
      frames: replayConsistency.frames,
      blocks: replayConsistency.blocks,
      thresholds: {
        block_tolerance: replayMeta?.blockTolerance ?? 0,
        mismatch_ratio: replayMeta?.mismatchRatio ?? 0,
      },
      status: replayConsistency.status,
      summary,
      runs: replayConsistency.runs,
      comparisons: replayComparisons,
    });
    replayConsistency.artifact = relativeTo(runDir, artifactAbs);
  }

  let scriptedCheck: ScriptedCheckResult | undefined;
  if (scriptedCount > 0) {
    const passed = scriptedResults.filter((item) => item.status === 'pass').length;
    const failed = scriptedResults.filter((item) => item.status === 'fail').length;
    const errored = scriptedResults.filter((item) => item.status === 'error').length;
    const high = scriptedAnomalies.filter((item) => item.severity === 'high').length;
    const frames = scriptedMeta?.frames ?? 0;
    const fps = scriptedMeta?.fps ?? 0;
    const summary = `${scriptedMeta?.runs ?? 0} 段剧本各 ${frames} 帧（${fps}fps）断言 ${scriptedResults.length} 项：${
      failed === 0 && errored === 0
        ? '全部符合预期'
        : `不符 ${failed} 项${high > 0 ? `（高 ${high} 项）` : ''}${errored > 0 ? `，无法判定 ${errored} 项` : ''}`
    }`;
    scriptedCheck = {
      status: scriptedErrors.length > 0 ? 'error' : 'checked',
      frames,
      fps,
      blocks: {
        cols: config.temporal.timeline.blockCols,
        rows: config.temporal.timeline.blockRows,
      },
      expectations: scriptedResults,
      passed,
      failed,
      errored,
      anomalies: scriptedAnomalies,
      summary,
      ...(scriptedErrors.length > 0 ? { reason: scriptedErrors.join('；') } : {}),
    };
    const artifactAbs = path.join(sceneDir, 'scripted.json');
    await writeJson(artifactAbs, {
      schema_version: 'eyguard.scripted/1',
      scene: scene.name,
      frames: scriptedCheck.frames,
      fps: scriptedCheck.fps,
      blocks: scriptedCheck.blocks,
      status: scriptedCheck.status,
      summary,
      passed,
      failed,
      errored,
      expectations: scriptedResults,
      anomalies: scriptedAnomalies,
    });
    scriptedCheck.artifact = relativeTo(runDir, artifactAbs);
  }

  const sceneDurationMs = Date.now() - start;
  await page.close().catch(() => undefined);

  let recording: RecordingResult | undefined;
  if (config.record.video) {
    if (!video.enabled) {
      recording = {
        status: 'error',
        keyframes: [],
        reason: video.reason ?? '录屏未启用',
      };
    } else {
      try {
        recording = await finalizePageVideo({
          page,
          targetAbs: path.join(sceneDir, 'video.webm'),
          durationMs: sceneDurationMs,
          ffmpegPath: video.ffmpegPath,
          keyframeCount: config.record.keyframes,
          keyframeDirAbs: path.join(sceneDir, 'keyframes'),
          relative: (absolute) => relativeTo(runDir, absolute),
        });
      } catch (error) {
        recording = {
          status: 'error',
          keyframes: [],
          reason: `录屏保存失败：${truncate((error as Error).message, 400)}`,
        };
      }
    }
  }

  let videoEvidence: VideoEvidenceResult | undefined;
  let evidenceSheet: { image: Buffer; legend: string } | undefined;
  if (
    config.record.video
    && video.enabled
    && video.ffmpegPath
    && recording?.status === 'recorded'
    && recording.video
    && (
      timelineRuns.some((run) => run.anomalies.length > 0)
      || replayEvidenceRuns.length > 0
      || scriptedEvidenceRuns.length > 0
    )
  ) {
    try {
      const evidence = await buildVideoEvidence({
        ffmpegPath: video.ffmpegPath,
        videoAbs: path.join(sceneDir, 'video.webm'),
        sourceRelative: recording.video,
        runDir,
        sceneDirAbs: sceneDir,
        sceneDurationMs,
        runs: [
          ...timelineRuns.map((run, index) => ({
            run: index + 1,
            source: 'timeline' as const,
            fps: run.fps,
            startOffsetMs: run.startOffsetMs,
            anomalies: run.anomalies,
          })),
          ...replayEvidenceRuns.map((run) => ({ ...run, source: 'replay' as const })),
          ...scriptedEvidenceRuns.map((run) => ({ ...run, source: 'scripted' as const })),
        ],
      });
      const { sheet, ...rest } = evidence;
      videoEvidence = rest;
      evidenceSheet = sheet ? { image: sheet.buffer, legend: sheet.legend } : undefined;
    } catch (error) {
      videoEvidence = {
        clips: [],
        sheetFrames: [],
        warning: `视频证据生成失败：${truncate((error as Error).message, 400)}`,
      };
    }
  }

  let temporalVlmAdvisory: TemporalVlmAdvisory | undefined;
  if (config.temporal.vlmAdvisory) {
    if (!evidenceSheet) {
      temporalVlmAdvisory = {
        status: 'skipped',
        note: TEMPORAL_ADVISORY_NOTE,
        reason: '本次运行未生成视频证据拼图，无法做时序模型观察',
        providers: [],
      };
    } else {
      const advisoryAnomalies: TemporalAdvisoryAnomaly[] = timelineRuns.flatMap((run, index) => (
        run.anomalies.map((anomaly) => ({
          run: index + 1,
          kind: anomaly.kind,
          severity: anomaly.severity,
          frameIndex: anomaly.frameIndex,
          atMs: Math.round(((anomaly.frameIndex - 1) / Math.max(1, run.fps)) * 1000),
          description: anomaly.description,
        }))
      ));
      try {
        temporalVlmAdvisory = await buildTemporalVlmAdvisory({
          config,
          sceneName: scene.name,
          sceneDir,
          sheet: evidenceSheet,
          anomalies: advisoryAnomalies,
          relative: (absolute) => relativeTo(runDir, absolute),
        });
      } catch (error) {
        temporalVlmAdvisory = {
          status: 'skipped',
          note: TEMPORAL_ADVISORY_NOTE,
          reason: `时序模型观察生成失败：${truncate((error as Error).message, 400)}`,
          providers: [],
        };
      }
    }
  }

  const { baseline, diff } = await evaluateBaselineAndDiff(
    config,
    scene.name,
    sceneDir,
    runDir,
    currentAbs,
    runId,
    [config.viewport.width, config.viewport.height],
    sceneError !== undefined,
  );

  const visionChecks = compiled.filter((check) => check.type === 'vision');
  let sceneVision: SceneVisionResult | undefined;
  if (!sceneError && visionChecks.length > 0) {
    try {
      const outcome = await judgeSceneVision({
        config,
        sceneName: scene.name,
        checks: visionChecks,
        currentAbs,
        diff,
        sceneDir,
        ...(evidenceSheet ? { evidenceSheet } : {}),
      });
      sceneVision = outcome.vision;
      for (const result of outcome.results) checkMap.set(result.id, result);
    } catch (error) {
      const detail = `视觉检查内部错误：${truncate((error as Error).message, 400)}`;
      sceneVision = { status: 'all_failed', reason: detail, outputs: [], votes: [] };
      for (const check of visionChecks) {
        checkMap.set(check.id, {
          id: check.id,
          source: check.source,
          type: check.type,
          kind: check.kind,
          description: check.description,
          status: 'unknown',
          detail,
          evaluated: false,
        });
      }
    }
  }

  const checks = compiled
    .map((check) => checkMap.get(check.id))
    .filter((check): check is CheckResult => check !== undefined);

  let critic: CriticResult | undefined;
  if (config.critic.enabled) {
    try {
      critic = await judgeSceneCritic({
        config,
        sceneName: scene.name,
        currentAbs,
        ruleIssues: criticRuleIssues,
        ruleScore: criticRuleScore,
        ruleError: criticRuleError,
        sceneDir,
        runDir,
      });
    } catch (error) {
      critic = {
        enabled: true,
        status: 'error',
        reason: `界面评审内部错误：${truncate((error as Error).message, 400)}`,
        providers: config.critic.providers,
        outputs: [],
        ruleIssues: criticRuleIssues,
        issues: criticRuleIssues,
        ruleScore: criticRuleScore,
        conflict: false,
        summary: '界面评审内部错误',
        tokens: 0,
      };
    }
  }

  const verdict = evaluateSceneVerdict({
    checks,
    capture,
    diff,
    baseline,
    error: sceneError,
    gate: config.gate,
    consoleErrorsEnabled: config.capture.consoleErrors,
    networkFailuresEnabled: config.capture.networkFailures,
    vision: sceneVision,
    critic,
    temporal,
    visualTimeline,
    probeSeries,
    replayConsistency,
    scriptedCheck,
    recording,
    probes,
    traversals,
  });

  return {
    currentAbs,
    result: {
      name: scene.name,
      verdict: verdict.verdict,
      reasons: verdict.reasons,
      startedAt,
      durationMs: Date.now() - start,
      actions: actionTraces,
      checks,
      capture,
      diff,
      baseline,
      screenshots,
      currentImage: currentAbs ? relativeTo(runDir, currentAbs) : undefined,
      error: sceneError,
      recording,
      ...(videoEvidence ? { videoEvidence } : {}),
      ...(temporalVlmAdvisory ? { temporalVlmAdvisory } : {}),
      temporal,
      ...(visualTimeline ? { visualTimeline } : {}),
      ...(probeSeries ? { probeSeries } : {}),
      ...(replayConsistency ? { replayConsistency } : {}),
      ...(scriptedCheck ? { scriptedCheck } : {}),
      ...(probes.length > 0 ? { probes } : {}),
      ...(traversals.length > 0 ? { traversals } : {}),
      vision: sceneVision,
      critic,
    },
  };
}

function desktopScreenshotName(rawName: string, counts: Map<string, number>): string {
  const base = safeSegment(rawName || 'screenshot');
  let name = base;
  let suffix = 1;
  while (counts.has(name)) {
    suffix += 1;
    name = `${base}-${suffix}`;
  }
  counts.set(name, 1);
  return name;
}

function desktopRetryNote(attempts: DesktopAttemptInfo[]): string {
  return attempts.length > 1 ? `，重试 ${attempts.length - 1} 次后成功` : '';
}

async function runDesktopScene(
  config: Config,
  scene: SceneConfig,
  runDir: string,
  runId: string,
  video: VideoRuntime,
): Promise<SceneResult> {
  const sceneDir = path.join(runDir, 'scenes', safeSegment(scene.name));
  await ensureDir(sceneDir);
  const helper = await ensureDesktopHelper(runDir);
  const startedAt = nowIso();
  const start = Date.now();
  const actions: ActionTrace[] = [];
  const screenshots: string[] = [];
  const screenshotCounts = new Map<string, number>();
  let lastScreenshotAbs: string | null = null;
  let sceneError: string | undefined;
  let snapshot: DesktopSnapshot | null = null;
  const desktopAttempts: DesktopAttemptInfo[] = [];
  let recorder: DesktopRecorder | undefined;
  let recording: RecordingResult | undefined;
  const compiled = compileScene(scene);

  const recordAction = (index: number, label: string, ok: boolean, startedAtMs: number, error?: string): void => {
    actions.push({
      index,
      action: label,
      ok,
      durationMs: Date.now() - startedAtMs,
      ...(error ? { error } : {}),
    });
  };

  try {
    const initialName = desktopScreenshotName('initial', screenshotCounts);
    const initialAbs = path.join(sceneDir, `${initialName}.png`);
    const initial = await desktopScreenshot(
      config,
      helper,
      path.join(sceneDir, 'desktop-initial.json'),
      initialAbs,
    );
    snapshot = initial.snapshot;
    lastScreenshotAbs = initialAbs;
    desktopAttempts.push(...initial.attempts);
    screenshots.push(relativeTo(runDir, initialAbs));
  } catch (error) {
    sceneError = `桌面窗口采集失败：${truncate((error as Error).message, 1000)}`;
  }

  if (!sceneError && config.record.video) {
    if (!video.enabled) {
      recording = { status: 'error', keyframes: [], reason: video.reason ?? '录屏未启用' };
    } else {
      try {
        recorder = await startDesktopRecorder({
          config,
          runDir,
          outputDirAbs: sceneDir,
          keyframeCount: config.record.keyframes,
          video,
        });
      } catch (error) {
        recording = {
          status: 'error',
          keyframes: [],
          reason: `桌面录屏启动失败：${truncate((error as Error).message, 400)}`,
        };
      }
    }
  }

  if (!sceneError) {
    for (let index = 0; index < scene.actions.length; index += 1) {
      const action = scene.actions[index]!;
      const actionStart = Date.now();
      if (action.kind === 'wait') {
        await new Promise((resolve) => setTimeout(resolve, action.ms));
        recordAction(index + 1, `wait ${action.ms}ms`, true, actionStart);
        continue;
      }
      try {
        if (action.kind === 'screenshot') {
          const name = desktopScreenshotName(action.name, screenshotCounts);
          const absolute = path.join(sceneDir, `${name}.png`);
          const outcome = await desktopScreenshot(
            config,
            helper,
            path.join(sceneDir, `desktop-shot-${name}.json`),
            absolute,
          );
          snapshot = outcome.snapshot;
          lastScreenshotAbs = absolute;
          desktopAttempts.push(...outcome.attempts);
          screenshots.push(relativeTo(runDir, absolute));
          recordAction(index + 1, `screenshot ${action.name}`, true, actionStart);
          continue;
        }
        if (action.kind === 'click') {
          const outcome = await desktopClick(
            config,
            helper,
            path.join(sceneDir, `desktop-action-${index + 1}.json`),
            action.selector,
          );
          snapshot = outcome.snapshot;
          desktopAttempts.push(...outcome.attempts);
          recordAction(index + 1, `click 控件 ${action.selector}（${outcome.method ?? 'uia'}${desktopRetryNote(outcome.attempts)}）`, true, actionStart);
          continue;
        }
        if (action.kind === 'fill') {
          const outcome = await desktopFill(
            config,
            helper,
            path.join(sceneDir, `desktop-action-${index + 1}.json`),
            action.selector,
            action.value,
          );
          snapshot = outcome.snapshot;
          desktopAttempts.push(...outcome.attempts);
          recordAction(index + 1, `fill 控件 ${action.selector}（${outcome.method ?? 'uia'}${desktopRetryNote(outcome.attempts)}）`, true, actionStart);
          continue;
        }
        if (action.kind === 'press') {
          const outcome = await desktopKeys(
            config,
            helper,
            path.join(sceneDir, `desktop-action-${index + 1}.json`),
            action.key,
          );
          snapshot = outcome.snapshot;
          desktopAttempts.push(...outcome.attempts);
          recordAction(index + 1, `press ${action.key}${desktopRetryNote(outcome.attempts)}`, true, actionStart);
          continue;
        }
        throw new Error(`desktop 适配器不支持动作：${action.kind}`);
      } catch (error) {
        const message = truncate((error as Error).message ?? String(error), 1000);
        recordAction(index + 1, `${action.kind}`, false, actionStart, message);
        sceneError = `动作 ${index + 1}（${action.kind}）失败：${message}`;
        break;
      }
    }
  }

  let logs: DesktopLogInfo[] = [];
  let desktopInfo: SceneResult['desktop'];
  if (!sceneError && snapshot) {
    try {
      const finalName = desktopScreenshotName('final', screenshotCounts);
      const finalAbs = path.join(sceneDir, `${finalName}.png`);
      const final = await desktopScreenshot(
        config,
        helper,
        path.join(sceneDir, 'desktop-final.json'),
        finalAbs,
      );
      snapshot = final.snapshot;
      lastScreenshotAbs = finalAbs;
      desktopAttempts.push(...final.attempts);
      screenshots.push(relativeTo(runDir, finalAbs));
      logs = await readDesktopLogs(config);
      const artifactAbs = path.join(sceneDir, 'desktop.json');
      await writeJson(artifactAbs, {
        schema_version: 'eyeguard.desktop/2',
        scene: scene.name,
        captured_at: nowIso(),
        window: snapshot.window,
        process: snapshot.process,
        controls: snapshot.controls,
        logs,
        attempts: desktopAttempts,
      });
      desktopInfo = { ...desktopCapture(snapshot, logs, relativeTo(runDir, artifactAbs)), attempts: desktopAttempts };
    } catch (error) {
      sceneError = `桌面窗口终态采集失败：${truncate((error as Error).message, 1000)}`;
    }
  }

  if (recorder) {
    try {
      recording = await recorder.stop();
    } catch (error) {
      recording = {
        status: 'error',
        keyframes: [],
        reason: `桌面录屏结束失败：${truncate((error as Error).message, 400)}`,
      };
    }
  }
  if (config.record.video && !recording) {
    recording = { status: 'error', keyframes: [], reason: '桌面场景未进入录屏阶段' };
  }

  const checkMap = new Map<string, CheckResult>();
  if (sceneError) {
    for (const check of compiled) {
      checkMap.set(check.id, {
        id: check.id,
        source: check.source,
        type: check.type,
        kind: check.kind,
        description: check.description,
        status: check.type === 'uncompiled' ? 'uncompiled' : 'not_run',
        detail: check.type === 'uncompiled'
          ? (check.reason ?? '无法编译')
          : '场景执行失败，检查项未执行',
        expr: check.expr,
      });
    }
  } else if (snapshot) {
    const context = buildDesktopContext(config, snapshot, logs);
    for (const check of compiled) {
      if (check.type === 'vision') continue;
      checkMap.set(check.id, evaluateDesktopCheck(check, context));
    }
  }

  let currentAbs: string | null = lastScreenshotAbs;
  if (currentAbs && currentAbs !== path.join(sceneDir, 'current.png')) {
    const copyPath = path.join(sceneDir, 'current.png');
    await copyFile(currentAbs, copyPath);
    currentAbs = copyPath;
  }

  let viewport: [number, number] | undefined;
  if (currentAbs) {
    try {
      viewport = await pngSize(currentAbs);
    } catch {
      viewport = undefined;
    }
  }
  if (!viewport && snapshot && snapshot.window.bounds.width > 0 && snapshot.window.bounds.height > 0) {
    viewport = [snapshot.window.bounds.width, snapshot.window.bounds.height];
  }
  const { baseline, diff } = await evaluateBaselineAndDiff(
    config,
    scene.name,
    sceneDir,
    runDir,
    currentAbs,
    runId,
    viewport,
    sceneError !== undefined,
  );

  const visionChecks = compiled.filter((check) => check.type === 'vision');
  let sceneVision: SceneVisionResult | undefined;
  if (!sceneError && visionChecks.length > 0) {
    try {
      const outcome = await judgeSceneVision({
        config,
        sceneName: scene.name,
        checks: visionChecks,
        currentAbs,
        diff,
        sceneDir,
      });
      sceneVision = outcome.vision;
      for (const result of outcome.results) checkMap.set(result.id, result);
    } catch (error) {
      const detail = `视觉检查内部错误：${truncate((error as Error).message, 400)}`;
      sceneVision = { status: 'all_failed', reason: detail, outputs: [], votes: [] };
      for (const check of visionChecks) {
        checkMap.set(check.id, {
          id: check.id,
          source: check.source,
          type: check.type,
          kind: check.kind,
          description: check.description,
          status: 'unknown',
          detail,
          evaluated: false,
        });
      }
    }
  }

  const checks = compiled
    .map((check) => checkMap.get(check.id))
    .filter((check): check is CheckResult => check !== undefined);

  let critic: CriticResult | undefined;
  if (config.critic.enabled) {
    try {
      critic = await judgeSceneCritic({
        config,
        sceneName: scene.name,
        currentAbs,
        ruleIssues: [],
        sceneDir,
        runDir,
      });
    } catch (error) {
      critic = {
        enabled: true,
        status: 'error',
        reason: `界面评审内部错误：${truncate((error as Error).message, 400)}`,
        providers: config.critic.providers,
        outputs: [],
        ruleIssues: [],
        issues: [],
        conflict: false,
        summary: '界面评审内部错误',
        tokens: 0,
      };
    }
  }

  const verdict = evaluateSceneVerdict({
    checks,
    capture: emptyCapture(),
    diff,
    baseline,
    error: sceneError,
    gate: config.gate,
    consoleErrorsEnabled: false,
    networkFailuresEnabled: false,
    vision: sceneVision,
    critic,
    recording,
  });

  return {
    name: scene.name,
    verdict: verdict.verdict,
    reasons: verdict.reasons,
    startedAt,
    durationMs: Date.now() - start,
    actions,
    checks,
    capture: emptyCapture(),
    diff,
    baseline,
    screenshots,
    currentImage: currentAbs ? relativeTo(runDir, currentAbs) : undefined,
    error: sceneError,
    recording,
    desktop: desktopInfo,
    vision: sceneVision,
    critic,
  };
}

async function evaluateBaselineAndDiff(
  config: Config,
  sceneName: string,
  sceneDir: string,
  runDir: string,
  currentAbs: string | null,
  runId: string,
  viewport: [number, number] = [config.viewport.width, config.viewport.height],
  sceneFailed = false,
): Promise<{ baseline: BaselineInfo; diff: DiffResult }> {
  const threshold = config.diff.pixelThreshold;
  if (sceneFailed) {
    // 失败现场（弹窗、报错页、loading 态）不能成为基线，否则后续真实缺陷会被“基线一致”掩盖。
    return {
      baseline: { status: 'missing', message: '场景执行失败，未生成或更新基线' },
      diff: { status: 'no_screenshot', threshold, message: '场景执行失败，跳过基线比对' },
    };
  }
  const baselineAbs = baselineImagePath(config, sceneName);
  const meta = await readBaselineMeta(config, sceneName);
  const hasBaseline = await fileExists(baselineAbs);

  if (!currentAbs) {
    return {
      baseline: hasBaseline && meta
        ? {
            status: 'approved',
            approvedAt: meta.approvedAt,
            approvedBy: meta.approvedBy,
            runId: meta.runId,
            viewport: meta.viewport,
            message: '已有基线，但本场景未采集截图',
          }
        : { status: 'missing', message: '未采集截图，无法建立或比对基线' },
      diff: { status: 'no_screenshot', threshold, message: '未采集截图' },
    };
  }

  const currentImage = relativeTo(runDir, currentAbs);

  if (!hasBaseline) {
    if (config.baseline.requireApproval) {
      return {
        baseline: {
          status: 'candidate',
          message: `首次运行，已生成候选基线；确认截图无误后执行：eyeguard approve ${runId} ${sceneName}`,
        },
        diff: { status: 'no_baseline', threshold, currentImage },
      };
    }
    const installed = await installBaseline(config, sceneName, {
      sourceImage: currentAbs,
      runId,
      viewport,
      approvedBy: 'auto (require_approval=false)',
    });
    const baselineCopy = path.join(sceneDir, 'baseline.png');
    await copyFile(baselineAbs, baselineCopy);
    const stats = await compareImages({
      baselinePath: baselineAbs,
      currentPath: currentAbs,
      diffPath: path.join(sceneDir, 'diff.png'),
      pixelmatchThreshold: config.diff.pixelmatchThreshold,
      ignoreRegions: config.diff.ignoreRegions,
    });
    return {
      baseline: {
        status: 'approved',
        approvedAt: installed.approvedAt,
        approvedBy: installed.approvedBy,
        runId: installed.runId,
        viewport: installed.viewport,
        message: '已按配置自动批准基线（require_approval=false）',
      },
      diff: {
        status: 'compared',
        threshold,
        ratio: stats.ratio,
        diffPixels: stats.diffPixels,
        totalPixels: stats.totalPixels,
        ignoredPixels: stats.ignoredPixels,
        width: stats.width,
        height: stats.height,
        baselineImage: relativeTo(runDir, baselineCopy),
        currentImage,
        diffImage: relativeTo(runDir, path.join(sceneDir, 'diff.png')),
      },
    };
  }

  const baselineCopy = path.join(sceneDir, 'baseline.png');
  await copyFile(baselineAbs, baselineCopy);
  const baselineImage = relativeTo(runDir, baselineCopy);

  let baselineInfo: BaselineInfo;
  if (!meta) {
    baselineInfo = {
      status: 'mismatch',
      message: '基线图片存在但缺少 meta.json，无法确认已经过人工批准',
    };
  } else if (
    meta.viewport[0] !== viewport[0]
    || meta.viewport[1] !== viewport[1]
  ) {
    baselineInfo = {
      status: 'mismatch',
      approvedAt: meta.approvedAt,
      approvedBy: meta.approvedBy,
      runId: meta.runId,
      viewport: meta.viewport,
      message: `基线分辨率 ${meta.viewport[0]}x${meta.viewport[1]} 与当前视口 ${viewport[0]}x${viewport[1]} 不一致`,
    };
  } else {
    const actualSha = meta.sha256 ? await sha256File(baselineAbs) : '';
    if (meta.sha256 && actualSha !== meta.sha256) {
      baselineInfo = {
        status: 'mismatch',
        approvedAt: meta.approvedAt,
        approvedBy: meta.approvedBy,
        runId: meta.runId,
        viewport: meta.viewport,
        message: `基线文件哈希与审批记录不一致（记录 ${meta.sha256.slice(0, 12)}…，实际 ${actualSha.slice(0, 12)}…），可能被外部修改；请重新批准基线`,
      };
    } else {
      baselineInfo = {
        status: 'approved',
        approvedAt: meta.approvedAt,
        approvedBy: meta.approvedBy,
        runId: meta.runId,
        viewport: meta.viewport,
      };
    }
  }

  try {
    const stats = await compareImages({
      baselinePath: baselineAbs,
      currentPath: currentAbs,
      diffPath: path.join(sceneDir, 'diff.png'),
      pixelmatchThreshold: config.diff.pixelmatchThreshold,
      ignoreRegions: config.diff.ignoreRegions,
    });
    const drift = await evaluateSceneDrift(config, sceneName, runId);
    return {
      baseline: { ...baselineInfo, drift },
      diff: {
        status: 'compared',
        threshold,
        ratio: stats.ratio,
        diffPixels: stats.diffPixels,
        totalPixels: stats.totalPixels,
        ignoredPixels: stats.ignoredPixels,
        width: stats.width,
        height: stats.height,
        baselineImage,
        currentImage,
        diffImage: relativeTo(runDir, path.join(sceneDir, 'diff.png')),
      },
    };
  } catch (error) {
    if (error instanceof ImageSizeMismatchError) {
      return {
        baseline: {
          ...baselineInfo,
          status: 'mismatch',
          message: `${error.message}；请重新采集并批准基线`,
        },
        diff: {
          status: 'size_mismatch',
          threshold,
          baselineImage,
          currentImage,
          message: error.message,
        },
      };
    }
    return {
      baseline: baselineInfo,
      diff: {
        status: 'error',
        threshold,
        baselineImage,
        currentImage,
        message: truncate((error as Error).message, 500),
      },
    };
  }
}

function summarizeVision(config: Config, scenes: SceneResult[]): VisionRunSummary {
  const outputs = scenes.flatMap((scene) => scene.vision?.outputs ?? []);
  const votes = scenes.flatMap((scene) => scene.vision?.votes ?? []);
  const costValues = outputs
    .map((output) => output.costUsd)
    .filter((value): value is number => typeof value === 'number');
  const inputTokens = outputs.reduce((sum, output) => sum + (output.usage?.inputTokens ?? 0), 0);
  const outputTokens = outputs.reduce((sum, output) => sum + (output.usage?.outputTokens ?? 0), 0);
  return {
    enabled: config.vision.enabled,
    providers: config.vision.providers.map((provider) => provider.name),
    checks: votes.length,
    passed: votes.filter((vote) => vote.verdict === 'pass').length,
    failed: votes.filter((vote) => vote.verdict === 'fail').length,
    unknown: votes.filter((vote) => vote.verdict === 'unknown').length,
    conflicts: votes.filter((vote) => vote.conflict).length,
    highIssues: votes.filter((vote) => vote.verdict === 'fail' && vote.highSeverity).length,
    providerCalls: outputs.length,
    providerErrors: outputs.filter((output) => output.status === 'error').length,
    cachedCalls: outputs.filter((output) => output.cached).length,
    inputTokens,
    outputTokens,
    costUsd: costValues.length > 0 ? costValues.reduce((sum, value) => sum + value, 0) : undefined,
  };
}

function summarizeCost(
  config: Config,
  scenes: SceneResult[],
  vision: VisionRunSummary,
  explore: ExploreResult | undefined,
  causal: CausalResult | undefined,
): RunCostReport {
  const sources: RunCostReport['sources'] = [];
  const push = (source: RunCostReport['sources'][number]): void => {
    if ((source.calls ?? 0) === 0 && (source.tokens ?? 0) === 0 && source.costUsd === undefined) {
      return;
    }
    sources.push(source);
  };

  push({
    kind: 'vision',
    label: '视觉交叉投票',
    costUsd: vision.costUsd,
    tokens: vision.inputTokens + vision.outputTokens,
    calls: vision.providerCalls,
    cachedCalls: vision.cachedCalls,
  });

  const criticOutputs = scenes.flatMap((scene) => scene.critic?.outputs ?? []);
  const criticCosts = criticOutputs
    .map((output) => output.costUsd)
    .filter((value): value is number => typeof value === 'number');
  push({
    kind: 'critic',
    label: '界面评审',
    costUsd: criticCosts.length > 0 ? criticCosts.reduce((sum, value) => sum + value, 0) : undefined,
    tokens: criticOutputs.reduce((sum, output) => sum + (output.usage?.totalTokens ?? 0), 0),
    calls: criticOutputs.length,
    cachedCalls: criticOutputs.filter((output) => output.cached).length,
  });

  if (explore) {
    push({
      kind: 'explorer',
      label: '自主探索决策',
      costUsd: explore.plannerCostUsd,
      tokens: explore.plannerTokens,
      calls: explore.plannerCalls,
    });
    if (explore.chaos) {
      push({
        kind: 'chaos',
        label: '混沌探索',
        costUsd: explore.chaos.costUsd,
        tokens: explore.chaos.tokens,
      });
    }
  }

  if (causal) {
    push({
      kind: 'causal',
      label: '跨系统因果假设',
      costUsd: causal.costUsd,
      tokens: causal.totalTokens,
      calls: causal.calls,
    });
  }

  const vlmSummaries = scenes.flatMap(
    (scene) => (scene.traversals ?? []).map((traversal) => traversal.vlm).filter(
      (vlm): vlm is NonNullable<typeof vlm> => vlm !== undefined,
    ),
  );
  const traversalCosts = vlmSummaries
    .map((vlm) => vlm.costUsd)
    .filter((value): value is number => typeof value === 'number');
  push({
    kind: 'traversal_vlm',
    label: '3D VLM 目标决策',
    costUsd: traversalCosts.length > 0
      ? traversalCosts.reduce((sum, value) => sum + value, 0)
      : undefined,
    tokens: vlmSummaries.reduce((sum, vlm) => sum + vlm.inputTokens + vlm.outputTokens, 0),
    calls: vlmSummaries.reduce((sum, vlm) => sum + vlm.calls, 0),
  });

  const costValues = sources
    .map((source) => source.costUsd)
    .filter((value): value is number => value !== undefined);
  const totalUsd = costValues.length > 0
    ? costValues.reduce((sum, value) => sum + value, 0)
    : undefined;
  const limitUsd = config.gate.riskBudget.maxCostUsd;
  const unpricedCalls = sources.reduce(
    (sum, source) => sum
      + (source.costUsd === undefined
        ? Math.max(0, (source.calls ?? 0) - (source.cachedCalls ?? 0))
        : 0),
    0,
  );
  return {
    sources,
    ...(totalUsd !== undefined ? { totalUsd } : {}),
    ...(limitUsd !== undefined ? { limitUsd } : {}),
    exceeded: limitUsd !== undefined && totalUsd !== undefined && totalUsd > limitUsd,
    unpricedCalls,
  };
}

export async function runProject(
  config: Config,
  options: RunProjectOptions = {},
): Promise<RunProjectOutput> {
  const { id: runId, dir: runDir } = await createRunDirectory(config.configDir, path.join('.eyeguard', 'runs'), config.project);
  const configSnapshotPath = path.join(runDir, 'config.snapshot.yaml');
  await writeFile(configSnapshotPath, redactText(await readFile(config.configPath, 'utf8')), 'utf8');

  const createdAt = nowIso();
  const fatalReasons: string[] = [];
  const jointMode = config.joint.enabled;
  const sceneConfigs = jointMode
    ? []
    : (options.sceneName
      ? config.scenes.filter((scene) => scene.name === options.sceneName)
      : config.scenes);
  const runScenes = options.exploreOnly ? [] : sceneConfigs;
  const scenarioConfigs = jointMode
    ? (options.sceneName
      ? config.joint.scenarios.filter((scenario) => scenario.name === options.sceneName)
      : config.joint.scenarios)
    : [];
  const exploreSupported = config.type === 'web' || config.type === 'desktop';
  const shouldExplore = options.exploreOnly === true
    && !options.sceneName
    && exploreSupported
    && !jointMode;
  const browserType = config.type === 'web' || config.type === 'game2d' || config.type === 'game3d';
  const jointUsesBrowser = jointMode && config.joint.scenarios.some((scenario) =>
    scenario.channels.some((channel) =>
      channel.type === 'web' || channel.type === 'game2d' || channel.type === 'game3d'));
  if (jointMode) {
    if (options.exploreOnly) {
      fatalReasons.push('联合场景暂不支持自主探索；请移除 --explore');
    }
    if (options.sceneName && scenarioConfigs.length === 0) {
      fatalReasons.push(`找不到联合场景：${options.sceneName}`);
    }
    if (scenarioConfigs.length === 0) {
      fatalReasons.push('没有可运行的联合场景');
    }
  } else {
    if (options.sceneName && sceneConfigs.length === 0) {
      fatalReasons.push(`找不到场景：${options.sceneName}`);
    }
    if (options.exploreOnly && !exploreSupported) {
      fatalReasons.push('自主探索目前仅支持 web 与 desktop 适配器（游戏/库/嵌入式探索在后续阶段提供）');
    }
    if (shouldExplore && !config.explorer.enabled) {
      fatalReasons.push('explorer 未启用：请先在配置中设置 explorer.enabled=true');
    }
    if (shouldExplore && config.type === 'desktop' && options.chaos) {
      fatalReasons.push('桌面探索暂不支持混沌探索；请移除 --chaos');
    }
    if (runScenes.length === 0 && !shouldExplore) {
      fatalReasons.push('没有可运行的场景（自主探索请使用 eyeguard explore）');
    }
  }

  const sceneResults: SceneResult[] = [];
  let joint: JointRunResult | undefined;
  let explore: ExploreResult | undefined;
  let server: ServerHandle | null = null;
  let browser: Browser | null = null;
  let videoRuntime: VideoRuntime = { enabled: false };
  let security: SecurityRunResult | undefined;

  try {
    if (fatalReasons.length > 0) {
      // 配置级致命错误已经决定最终结论；继续启动服务/浏览器/压测只会产生与结论矛盾的部分证据。
      options.onProgress?.('配置存在致命错误，跳过场景执行');
    } else if (jointMode) {
      const outcome = await runJointScenarios({
        config,
        runId,
        runDir,
        scenarioName: options.sceneName,
        onProgress: options.onProgress,
        runBrowserScene: async (channelConfig, context, scene) => {
          const sceneOutcome = await runScene(
            channelConfig,
            context,
            scene,
            runDir,
            runId,
            { enabled: false },
          );
          return sceneOutcome.result;
        },
      });
      sceneResults.push(...outcome.scenes);
      joint = outcome.joint;
      fatalReasons.push(...outcome.fatalReasons);
    } else if (runScenes.length > 0 || shouldExplore) {
      if (config.startCommand) {
        options.onProgress?.(`启动项目：${config.startCommand}`);
        server = await startProjectServer(config, runDir);
      }
      const wantsVideo = (runScenes.length > 0 && config.record.video)
        || (shouldExplore && config.explorer.recordVideo);
      if (wantsVideo && (browserType || config.type === 'desktop')) {
        const resolution = await resolveFfmpeg(config.record.ffmpegPath);
        videoRuntime = resolution.path
          ? { enabled: true, ffmpegPath: resolution.path }
          : { enabled: false, reason: resolution.reason };
        if (!videoRuntime.enabled) {
          options.onProgress?.(`录屏不可用：${videoRuntime.reason}`);
        }
      }
      if (browserType) {
        options.onProgress?.(`启动浏览器：${config.browser}`);
        browser = await chromium.launch({
          channel: config.browser === 'msedge' ? 'msedge' : undefined,
          headless: config.headless,
        });
        const viewport = {
          width: config.viewport.width - (config.viewport.width % 2),
          height: config.viewport.height - (config.viewport.height % 2),
        };
        let context: BrowserContext;
        try {
          context = await browser.newContext({
            viewport,
            deviceScaleFactor: 1,
            reducedMotion: 'reduce',
            locale: 'zh-CN',
            recordVideo: videoRuntime.enabled
              ? { dir: path.join(runDir, 'videos'), size: viewport }
              : undefined,
          });
        } catch (error) {
          if (!videoRuntime.enabled) throw error;
          videoRuntime = {
            enabled: false,
            reason: `录屏上下文创建失败：${truncate((error as Error).message, 300)}`,
          };
          context = await browser.newContext({
            viewport,
            deviceScaleFactor: 1,
            reducedMotion: 'reduce',
            locale: 'zh-CN',
          });
        }

        for (const scene of runScenes) {
          options.onProgress?.(`运行场景：${scene.name}`);
          try {
            const outcome = await runScene(config, context, scene, runDir, runId, videoRuntime);
            sceneResults.push(outcome.result);
            options.onProgress?.(`场景 ${scene.name}：${verdictLabel(outcome.result.verdict)}`);
          } catch (error) {
            const failed = fallbackScene(scene, error, config.diff.pixelThreshold);
            sceneResults.push(failed);
            options.onProgress?.(`场景 ${scene.name}：阻断（内部错误）`);
          }
        }

        if (shouldExplore) {
          options.onProgress?.('开始自主探索');
          try {
            explore = await runExplorer(config, context, runDir, {
              runId,
              budgetOverride: options.explorerBudget,
              chaos: options.chaos,
              video: videoRuntime,
              onProgress: options.onProgress,
            });
            options.onProgress?.(
              `自主探索：${verdictLabel(explore.verdict)}（${explore.steps.length} 步 / ${explore.findings.length} 个问题）`,
            );
          } catch (error) {
            explore = fallbackExplore(config, error);
            options.onProgress?.('自主探索：内部错误');
          }
        }

        await context.close();
        if (videoRuntime.enabled) {
          await rm(path.join(runDir, 'videos'), { recursive: true, force: true }).catch(() => undefined);
        }
      } else if (config.type === 'desktop') {
        options.onProgress?.(`使用 ${getAdapter(config.type).name}（连接桌面窗口）`);
        for (const scene of runScenes) {
          options.onProgress?.(`运行场景：${scene.name}`);
          try {
            const result = await runDesktopScene(config, scene, runDir, runId, videoRuntime);
            sceneResults.push(result);
            options.onProgress?.(`场景 ${scene.name}：${verdictLabel(result.verdict)}`);
          } catch (error) {
            const failed = fallbackScene(scene, error, config.diff.pixelThreshold);
            sceneResults.push(failed);
            options.onProgress?.(`场景 ${scene.name}：阻断（内部错误）`);
          }
        }
        if (shouldExplore && !options.chaos) {
          options.onProgress?.('开始桌面自主探索');
          try {
            explore = await runDesktopExplorer(config, runDir, {
              runId,
              budgetOverride: options.explorerBudget,
              video: videoRuntime,
              onProgress: options.onProgress,
            });
            options.onProgress?.(
              `桌面自主探索：${verdictLabel(explore.verdict)}（${explore.steps.length} 步 / ${explore.findings.length} 个问题）`,
            );
          } catch (error) {
            explore = fallbackExplore(config, error);
            options.onProgress?.('桌面自主探索：内部错误');
          }
        }
      } else {
        options.onProgress?.(`使用 ${getAdapter(config.type).name}（不启动浏览器）`);
        for (const scene of runScenes) {
          options.onProgress?.(`运行场景：${scene.name}`);
          try {
            const result = await runAdapterScene(config, scene, runDir);
            sceneResults.push(result);
            options.onProgress?.(`场景 ${scene.name}：${verdictLabel(result.verdict)}`);
          } catch (error) {
            const failed = fallbackScene(scene, error, config.diff.pixelThreshold);
            sceneResults.push(failed);
            options.onProgress?.(`场景 ${scene.name}：阻断（内部错误）`);
          }
        }
      }
    }
    if (config.security.enabled && fatalReasons.length === 0) {
      options.onProgress?.('开始项目安全审查');
      try {
        security = await runSecurityReview(config, {
          runDir,
          target: config.type === 'api' ? config.api.baseUrl ?? config.baseUrl : config.baseUrl,
          onProgress: options.onProgress,
        });
        options.onProgress?.(`安全审查：${security.status}（${security.findings.length} 项发现 / ${security.summary.scannerErrors} 项扫描错误）`);
      } catch (error) {
        fatalReasons.push(`安全审查执行失败：${truncate((error as Error).message ?? String(error), 1500)}`);
      }
    }
  } catch (error) {
    fatalReasons.push(`运行中断：${truncate((error as Error).message ?? String(error), 1500)}`);
  } finally {
    try {
      await browser?.close();
    } catch {
      // 浏览器已关闭或崩溃，忽略清理错误
    }
    try {
      await server?.stop();
    } catch {
      // 启动命令退出失败不应覆盖运行结果
    }
  }

  if (explore && config.explorer.recordVideo && !explore.recording) {
    const reason = videoRuntime.reason ?? '探索未产出录屏';
    explore.recording = { status: 'error', keyframes: [], reason };
    explore.reasons.push(`探索录屏失败：${reason}`);
    if (explore.verdict !== 'blocked') explore.verdict = 'needs_review';
  }

  let consensus: ConsensusReport | undefined;
  if (config.consensus.enabled) {
    const outcome = evaluateConsensus(config, sceneResults, security);
    consensus = outcome.report;
    options.onProgress?.(`多检测器共识：${consensus.passed} 通过 / ${consensus.failed} 失败 / ${consensus.conflicts} 冲突 / ${consensus.incomplete} 证据不完整`);
    for (const impact of outcome.sceneImpacts) {
      const scene = sceneResults.find((item) => item.name === impact.scene);
      if (!scene) continue;
      scene.verdict = combineVerdicts([scene.verdict, impact.verdict], []);
      if (!scene.reasons.includes(impact.reason)) scene.reasons.push(impact.reason);
    }
  }

  const visionSummary = summarizeVision(config, sceneResults);
  const jointChecks = joint?.scenarios.flatMap((scenario) => scenario.checks) ?? [];
  const coverage = evaluateCoverage(config, sceneResults, explore, jointChecks);
  if (explore) explore.coverage = coverage;

  let spec: SpecRunResult | undefined;
  if (config.spec.enabled) {
    try {
      spec = await evaluateSpec(config);
    } catch (error) {
      spec = {
        enabled: true,
        status: 'invalid',
        reason: `规格审批检查失败：${(error as Error).message ?? String(error)}`,
        changedSections: [],
        boundary: SPEC_BOUNDARY,
      };
    }
    if (spec) {
      options.onProgress?.(`验证规格：${spec.status}${spec.changedSections.length > 0 ? `（变更：${spec.changedSections.join('、')}）` : ''}`);
    }
  }

  let reviewExceptions: ReviewExceptionReport | undefined;
  if (config.reviewExceptions.enabled) {
    try {
      reviewExceptions = await applyReviewExceptions(config, sceneResults, joint?.scenarios, explore);
    } catch (error) {
      reviewExceptions = {
        enabled: true,
        status: 'invalid',
        autoClose: config.reviewExceptions.autoClose,
        applied: [],
        ignored: [],
        reason: `签名例外检查失败：${(error as Error).message ?? String(error)}`,
        boundary: EXCEPTION_BOUNDARY,
      };
    }
    if (reviewExceptions) {
      options.onProgress?.(`签名例外：${reviewExceptions.status}${reviewExceptions.applied.length > 0 ? `（关闭 ${reviewExceptions.applied.length} 项）` : ''}`);
    }
  }

  const verdictInputs = sceneResults.map((scene) => scene.verdict);
  if (explore) verdictInputs.push(explore.verdict);
  if (joint) verdictInputs.push(...joint.scenarios.map((scenario) => scenario.verdict));
  let overallVerdict: Verdict = combineVerdicts(verdictInputs, fatalReasons);
  const gateReasons: string[] = [];
  if (security) {
    overallVerdict = mergeSecurityVerdict(overallVerdict, security.verdictImpact);
    gateReasons.push(...security.reasons.map((reason) => `[安全] ${reason}`));
  }
  if (consensus && consensus.verdictImpact !== 'none') {
    overallVerdict = mergeSecurityVerdict(overallVerdict, consensus.verdictImpact);
    gateReasons.push(...consensus.reasons.map((reason) => `[共识] ${reason}`));
  }
  if (spec && spec.status !== 'approved') {
    overallVerdict = mergeSecurityVerdict(overallVerdict, 'needs_review');
    gateReasons.push(`[规格] ${spec.reason ?? `规格审批状态：${spec.status}`}`);
  }
  if (reviewExceptions?.status === 'invalid') {
    overallVerdict = mergeSecurityVerdict(overallVerdict, 'needs_review');
    gateReasons.push(`[例外] ${reviewExceptions.reason ?? '签名例外文件无效'}`);
  }
  if (!coverage.passed) {
    const parts: string[] = [];
    if (coverage.missingScenes.length > 0) parts.push(`缺少场景：${coverage.missingScenes.join('、')}`);
    if (coverage.missingCheckTypes.length > 0) parts.push(`缺少检查类型：${coverage.missingCheckTypes.join('、')}`);
    if (coverage.missingStates.length > 0) parts.push(`缺少状态：${coverage.missingStates.join('、')}`);
    gateReasons.push(`覆盖率门禁未满足：${parts.join('；')}`);
    overallVerdict = 'blocked';
  }
  let bugHistory: RunResult['bugHistory'];
  if (explore) {
    try {
      bugHistory = await updateBugHistory({ config, runId, explore });
    } catch (error) {
      bugHistory = emptyBugHistorySummary(
        config,
        'error',
        `历史 Bug 写入失败：${(error as Error).message}`,
      );
    }
    if (bugHistory.status === 'error') {
      gateReasons.push(bugHistory.reason ?? '历史 Bug 写入失败');
      overallVerdict = 'blocked';
    }
  }

  let causal: CausalResult | undefined;
  if (config.causal.enabled) {
    options.onProgress?.('开始跨系统因果假设');
    try {
      causal = await runCausal({
        config,
        scenes: sceneResults,
        explore,
        onProgress: options.onProgress,
      });
    } catch (error) {
      causal = {
        enabled: true,
        status: 'error',
        reason: `因果假设内部错误：${(error as Error).message}`,
        startedAt: nowIso(),
        finishedAt: nowIso(),
        durationMs: 0,
        evidence: [],
        seams: [],
        hypotheses: [],
        rejected: [],
        calls: 0,
        errors: 1,
        inputTokens: 0,
        outputTokens: 0,
        totalTokens: 0,
        verdictImpact: 'needs_review',
      };
    }
    if (causal.status === 'error') {
      gateReasons.push(causal.reason ?? '因果假设生成失败');
      if (overallVerdict === 'pass') overallVerdict = 'needs_review';
    } else if (causal.verdictImpact === 'needs_review') {
      const supported = causal.hypotheses.filter((item) => item.status === 'supported');
      gateReasons.push(
        `跨系统因果假设需人工复核：${supported.map((item) => item.title).join('；')}`,
      );
      if (overallVerdict === 'pass') overallVerdict = 'needs_review';
    }
  }

  const cost = summarizeCost(config, sceneResults, visionSummary, explore, causal);
  const risk = evaluateRiskBudget(
    config,
    sceneResults,
    visionSummary,
    explore,
    jointChecks,
    cost.totalUsd,
    cost.unpricedCalls,
  );
  if (!risk.passed) {
    gateReasons.push(`风险预算熔断：${risk.reasons.join('；')}`);
    overallVerdict = 'blocked';
  }

  const summary = {
    sceneCount: sceneResults.length,
    passed: sceneResults.filter((scene) => scene.verdict === 'pass').length,
    needsReview: sceneResults.filter((scene) => scene.verdict === 'needs_review').length,
    blocked: sceneResults.filter((scene) => scene.verdict === 'blocked').length,
    deterministicFailures: sceneResults.reduce(
      (sum, scene) => sum + scene.checks.filter(
        (check) => (
          check.type === 'deterministic'
          || check.type === 'protocol'
          || check.type === 'metric'
          || check.type === 'probe'
        ) && check.status === 'fail',
      ).length,
      0,
    ) + (explore
      ? explore.findings.filter(
        (finding) => finding.source === 'deterministic' || finding.source === 'invariant',
      ).length
      : 0),
    consoleErrors: sceneResults.reduce(
      (sum, scene) => sum + scene.capture.consoleErrors.length + scene.capture.pageErrors.length,
      0,
    ),
    networkFailures: sceneResults.reduce(
      (sum, scene) => sum + scene.capture.networkFailures.length,
      0,
    ),
    uncompiled: sceneResults.reduce(
      (sum, scene) => sum + scene.checks.filter((check) => check.status === 'uncompiled').length,
      0,
    ),
    unknown: sceneResults.reduce(
      (sum, scene) => sum + scene.checks.filter((check) => check.status === 'unknown').length,
      0,
    ),
    diffExceeded: sceneResults.filter(
      (scene) => scene.diff.status === 'compared' && (scene.diff.ratio ?? 0) > scene.diff.threshold,
    ).length,
    manualChecks: sceneResults.reduce(
      (sum, scene) => sum + scene.checks.filter((check) => check.status === 'manual').length,
      0,
    ),
    visionChecks: sceneResults.reduce(
      (sum, scene) => sum + scene.checks.filter((check) => check.type === 'vision').length,
      0,
    ),
    visionFailures: sceneResults.reduce(
      (sum, scene) => sum + scene.checks.filter(
        (check) => check.type === 'vision' && check.status === 'fail',
      ).length,
      0,
    ),
    visualConflicts: visionSummary.conflicts,
    visionUnknown: sceneResults.reduce(
      (sum, scene) => sum + scene.checks.filter(
        (check) => check.type === 'vision' && check.status === 'unknown',
      ).length,
      0,
    ),
    criticScenes: sceneResults.filter(
      (scene) => scene.critic?.status === 'evaluated' || scene.critic?.status === 'rules_only',
    ).length,
    criticIssues: sceneResults.reduce(
      (sum, scene) => sum + (scene.critic?.issues.length ?? 0),
      0,
    ),
    criticHighIssues: sceneResults.reduce(
      (sum, scene) => sum + (scene.critic?.issues.filter((issue) => issue.severity === 'high').length ?? 0),
      0,
    ),
    criticConflicts: sceneResults.filter((scene) => scene.critic?.conflict).length,
    providerErrors: visionSummary.providerErrors,
    cachedCalls: visionSummary.cachedCalls,
    exploreSteps: explore?.steps.length ?? 0,
    exploreStates: explore?.states.length ?? 0,
    exploreBugs: explore?.bugs.length ?? 0,
    bugHistoryTracked: bugHistory?.tracked ?? 0,
    bugHistoryNew: bugHistory?.newBugs ?? 0,
    bugHistoryRecurring: bugHistory?.recurringBugs ?? 0,
    bugHistoryNotSeen: bugHistory?.notSeenBugs ?? 0,
    causalHypotheses: causal?.hypotheses.length ?? 0,
    causalSupported: causal?.hypotheses.filter((item) => item.status === 'supported').length ?? 0,
    causalUnverified: causal?.hypotheses.filter((item) => item.status === 'unverified').length ?? 0,
    causalRejected: causal?.rejected.length ?? 0,
    causalSeamTypes: causal ? new Set(causal.hypotheses.map((item) => item.seam)).size : 0,
    causalCostUsd: causal?.costUsd,
    strategySources: explore?.strategy?.sources.length ?? 0,
    strategyHints: explore?.strategy?.hints.length ?? 0,
    autonomousFindings: explore
      ? explore.findings.filter((finding) => finding.source === 'autonomous').length
      : 0,
    invariantFailures: explore
      ? explore.findings.filter((finding) => finding.source === 'invariant').length
      : 0,
    chaosExperiments: explore?.chaos?.experiments.length ?? 0,
    chaosFindings: explore
      ? explore.findings.filter((finding) => finding.source === 'chaos').length
      : 0,
    recordedScenes: sceneResults.filter((scene) => scene.recording?.status === 'recorded').length,
    keyframes: sceneResults.reduce(
      (sum, scene) => sum + (scene.recording?.keyframes.length ?? 0),
      0,
    ) + (explore?.recording?.keyframes.length ?? 0),
    temporalAnomalies: sceneResults.reduce(
      (sum, scene) => sum + (scene.temporal?.anomalies.length ?? 0),
      0,
    ),
    temporalHighAnomalies: sceneResults.reduce(
      (sum, scene) => sum
        + (scene.temporal?.anomalies.filter((item) => item.severity === 'high').length ?? 0),
      0,
    ),
    probeChecks: sceneResults.reduce(
      (sum, scene) => sum + scene.checks.filter((check) => check.type === 'probe').length,
      0,
    ),
    probeFailures: sceneResults.reduce(
      (sum, scene) => sum + scene.checks.filter(
        (check) => check.type === 'probe' && check.status === 'fail',
      ).length,
      0,
    ),
    probeScenes: sceneResults.filter(
      (scene) => scene.probes?.some((probe) => probe.status === 'sampled'),
    ).length,
    traversalSteps: sceneResults.reduce(
      (sum, scene) => sum + (scene.traversals?.reduce((count, item) => count + item.steps.length, 0) ?? 0),
      0,
    ),
    traversalFindings: sceneResults.reduce(
      (sum, scene) => sum + (scene.traversals?.reduce((count, item) => count + item.findings.length, 0) ?? 0),
      0,
    ),
    traversalCoverage: (() => {
      const items = sceneResults.flatMap((scene) => scene.traversals ?? []);
      if (items.length === 0) return undefined;
      return items.reduce((sum, item) => sum + item.coverage, 0) / items.length;
    })(),
    traversalVlmDecisions: sceneResults.reduce(
      (sum, scene) => sum
        + (scene.traversals?.reduce((count, item) => count + (item.vlm?.decisions.length ?? 0), 0) ?? 0),
      0,
    ),
    traversalVlmCalls: sceneResults.reduce(
      (sum, scene) => sum
        + (scene.traversals?.reduce((count, item) => count + (item.vlm?.calls ?? 0), 0) ?? 0),
      0,
    ),
    traversalVlmErrors: sceneResults.reduce(
      (sum, scene) => sum
        + (scene.traversals?.reduce((count, item) => count + (item.vlm?.errors ?? 0), 0) ?? 0),
      0,
    ),
    traversalVlmCostUsd: (() => {
      let total = 0;
      let known = false;
      for (const scene of sceneResults) {
        for (const traversal of scene.traversals ?? []) {
          if (traversal.vlm?.costUsd === undefined) continue;
          known = true;
          total += traversal.vlm.costUsd;
        }
      }
      return known ? total : undefined;
    })(),
    protocolChecks: sceneResults.reduce(
      (sum, scene) => sum + scene.checks.filter((check) => check.type === 'protocol').length,
      0,
    ),
    protocolFailures: sceneResults.reduce(
      (sum, scene) => sum + scene.checks.filter(
        (check) => check.type === 'protocol' && check.status === 'fail',
      ).length,
      0,
    ),
    metricChecks: sceneResults.reduce(
      (sum, scene) => sum + scene.checks.filter((check) => check.type === 'metric').length,
      0,
    ),
    metricFailures: sceneResults.reduce(
      (sum, scene) => sum + scene.checks.filter(
        (check) => check.type === 'metric' && check.status === 'fail',
      ).length,
      0,
    ),
    apiRequests: sceneResults.reduce((sum, scene) => sum + (scene.requests?.length ?? 0), 0),
    apiRequestFailures: sceneResults.reduce(
      (sum, scene) => sum + (scene.requests?.filter((record) => record.error !== undefined).length ?? 0),
      0,
    ),
    cliExecs: sceneResults.reduce((sum, scene) => sum + (scene.executions?.length ?? 0), 0),
    cliFailures: sceneResults.reduce(
      (sum, scene) => sum + (scene.executions?.filter((record) => record.error !== undefined).length ?? 0),
      0,
    ),
    libraryRuns: sceneResults.reduce((sum, scene) => sum + (scene.libraryRuns?.length ?? 0), 0),
    libraryFailures: sceneResults.reduce(
      (sum, scene) => sum
        + (scene.libraryRuns?.filter(
          (record) => record.error !== undefined || record.exitCode !== 0,
        ).length ?? 0),
      0,
    ),
    perfLoads: sceneResults.reduce((sum, scene) => sum + (scene.perfLoads?.length ?? 0), 0),
    perfErrors: sceneResults.reduce(
      (sum, scene) => sum + (scene.perfLoads?.reduce((count, record) => count + record.failure, 0) ?? 0),
      0,
    ),
    perfP95Ms: (() => {
      const loads = sceneResults.flatMap((scene) => scene.perfLoads ?? []);
      if (loads.length === 0) return undefined;
      return Math.max(...loads.map((record) => record.p95Ms));
    })(),
    perfBaselineMissing: sceneResults.reduce(
      (sum, scene) => sum
        + (scene.perfLoads?.filter((record) => record.baseline?.status === 'missing').length ?? 0),
      0,
    ),
    perfBaselineRegressions: sceneResults.reduce(
      (sum, scene) => sum
        + (scene.perfLoads?.filter(
          (record) => record.baseline?.status === 'regressed'
            || record.baseline?.status === 'environment_mismatch',
        ).length ?? 0),
      0,
    ),
    embeddedFrames: sceneResults.reduce(
      (sum, scene) => sum + (scene.embedded?.frames.length ?? 0),
      0,
    ),
    embeddedFailures: sceneResults.reduce(
      (sum, scene) => sum
        + (scene.embedded?.frames.filter((frame) => frame.status !== 'ok').length ?? 0),
      0,
    ),
    embeddedHilActions: sceneResults.reduce(
      (sum, scene) => sum + (scene.embedded?.hil?.actions.length ?? 0),
      0,
    ),
    embeddedHilFailures: sceneResults.reduce(
      (sum, scene) => sum
        + (scene.embedded?.hil?.actions.filter((action) => action.status !== 'ok').length ?? 0),
      0,
    ),
    ...(joint
      ? {
        jointScenarios: joint.scenarios.length,
        jointChannels: joint.scenarios.reduce((sum, scenario) => sum + scenario.channels.length, 0),
        jointChecks: jointChecks.length,
        jointFailures: jointChecks.filter((check) => check.status === 'fail').length,
        jointExtracted: joint.extracted,
        jointExtractionFailures: joint.extractionFailures,
      }
      : {}),
    ...(security
      ? {
        securityFindings: security.findings.length,
        securityBlocking: security.findings.filter(
          (item) => item.status === 'open' && config.security.blockSeverities.includes(item.severity),
        ).length,
        securityScannerErrors: security.summary.scannerErrors,
        securityAccepted: security.summary.accepted,
      }
      : {}),
    ...(consensus
      ? {
        consensusGroups: consensus.groups.length,
        consensusConflicts: consensus.conflicts,
        consensusIncomplete: consensus.incomplete,
      }
      : {}),
    ...(spec ? { specStatus: spec.status } : {}),
    ...(reviewExceptions ? { exceptionsApplied: reviewExceptions.applied.length } : {}),
  };

  const review = buildReviewReport({
    project: config.project,
    type: config.type,
    scenes: sceneResults,
    jointScenarios: joint?.scenarios,
    explore,
    spec,
  });

  const reasons: string[] = [...fatalReasons, ...gateReasons];
  for (const scene of sceneResults) {
    for (const reason of scene.reasons) reasons.push(`[${scene.name}] ${reason}`);
  }
  if (joint) {
    for (const scenario of joint.scenarios) {
      for (const reason of scenario.reasons) reasons.push(`[联合 ${scenario.name}] ${reason}`);
    }
  }
  if (explore) {
    for (const reason of explore.reasons) reasons.push(`[探索] ${reason}`);
  }

  let adapterDiff: AdapterDiffReport | undefined;
  try {
    adapterDiff = await buildAdapterDiffReport(config, {
      runId,
      project: config.project,
      type: config.type,
      createdAt,
      scenes: sceneResults,
    }, runDir);
  } catch {
    console.warn('[适配器差异] 报告生成失败；本次运行结论不变。');
    adapterDiff = undefined;
  }

  const result: RunResult = {
    schemaVersion: 'eyeguard.p2-adapters/11',
    runId,
    project: config.project,
    type: config.type,
    adapter: adapterDeclaration(config.type),
    createdAt,
    finishedAt: nowIso(),
    verdict: overallVerdict,
    verdictLabel: verdictLabel(overallVerdict),
    reasons,
    scenes: sceneResults,
    summary,
    review,
    vision: visionSummary,
    coverage,
    risk,
    cost,
    explore,
    bugHistory,
    causal,
    adapterDiff,
    joint,
    security,
    consensus,
    spec,
    reviewExceptions,
    environment: {
      node: process.version,
      platform: `${process.platform}-${process.arch}`,
      browser: jointMode
        ? (jointUsesBrowser ? config.browser : 'none')
        : (browserType ? config.browser : 'none'),
      viewport: [config.viewport.width, config.viewport.height],
    },
    artifacts: {
      runDir,
      resultJson: 'result.json',
      reportMd: 'report.md',
      reportHtml: 'report.html',
      configSnapshot: 'config.snapshot.yaml',
      coverageJson: 'coverage.json',
      riskJson: 'risk.json',
      reviewJson: 'review.json',
      ...(consensus ? { consensusJson: 'consensus.json' } : {}),
      ...(spec ? { specJson: 'spec.json' } : {}),
      ...(reviewExceptions ? { exceptionsJson: 'exceptions.json' } : {}),
      ...(config.critic.enabled ? { criticJson: 'critic.json' } : {}),
      ...(causal ? { causalJson: 'causal.json' } : {}),
      ...(adapterDiff ? { adapterDiffJson: 'adapter-diffs.json' } : {}),
      ...(joint ? { jointJson: 'joint.json' } : {}),
      ...(security
        ? {
          securityJson: security.artifacts.json,
          securitySarif: security.artifacts.sarif,
          ...(security.artifacts.sbom ? { sbomJson: security.artifacts.sbom } : {}),
        }
        : {}),
      ...(explore?.strategy ? { strategyJson: 'explore/strategy.json' } : {}),
      ...(sceneResults.some((scene) => scene.recording?.video) || explore?.recording?.video
        ? {
          videos: [
            ...sceneResults.flatMap((scene) => (scene.recording?.video ? [scene.recording.video] : [])),
            ...(explore?.recording?.video ? [explore.recording.video] : []),
          ],
        }
        : {}),
      ...(sceneResults.some((scene) => (scene.videoEvidence?.clips.length ?? 0) > 0)
        || (explore?.videoEvidence?.clips.length ?? 0) > 0
        ? {
          videoClips: [
            ...sceneResults.flatMap((scene) => (scene.videoEvidence?.clips ?? []).map((clip) => clip.video)),
            ...(explore?.videoEvidence?.clips ?? []).map((clip) => clip.video),
          ],
          ...(sceneResults.some((scene) => scene.videoEvidence?.contactSheet)
            ? {
              videoContactSheets: sceneResults.flatMap((scene) => (
                scene.videoEvidence?.contactSheet ? [scene.videoEvidence.contactSheet] : []
              )),
            }
            : {}),
          videoEvidenceJson: [
            ...sceneResults.flatMap((scene) => (
              scene.videoEvidence?.artifact ? [scene.videoEvidence.artifact] : []
            )),
            ...(explore?.videoEvidence?.artifact ? [explore.videoEvidence.artifact] : []),
          ],
        }
        : {}),
      ...(sceneResults.some((scene) => scene.probes?.some((probe) => probe.artifact))
        ? {
          probes: sceneResults.flatMap((scene) => (scene.probes ?? [])
            .filter((probe) => probe.artifact)
            .map((probe) => probe.artifact!)),
        }
        : {}),
      ...(sceneResults.some((scene) => scene.traversals?.some((item) => item.artifact))
        ? {
          traversals: sceneResults.flatMap((scene) => (scene.traversals ?? [])
            .filter((item) => item.artifact)
            .map((item) => item.artifact!)),
        }
        : {}),
      ...(sceneResults.some((scene) => (scene.requests?.length ?? 0) > 0)
        ? {
          requests: sceneResults.flatMap((scene) => (scene.requests ?? []).map((item) => item.artifact)),
        }
        : {}),
      ...(sceneResults.some((scene) => (scene.executions?.length ?? 0) > 0)
        ? {
          executions: sceneResults.flatMap((scene) => (scene.executions ?? []).map((item) => item.artifact)),
        }
        : {}),
      ...(sceneResults.some((scene) => (scene.libraryRuns?.length ?? 0) > 0)
        ? {
          libraryReports: sceneResults.flatMap((scene) => (scene.libraryRuns ?? []).map((item) => item.artifact)),
        }
        : {}),
      ...(sceneResults.some((scene) => (scene.perfLoads?.length ?? 0) > 0)
        ? {
          perfLoads: sceneResults.flatMap((scene) => (scene.perfLoads ?? []).map((item) => item.artifact)),
        }
        : {}),
      ...(sceneResults.some((scene) => scene.embedded !== undefined)
        ? {
          embedded: sceneResults.flatMap((scene) => (scene.embedded ? [scene.embedded.artifact] : [])),
        }
        : {}),
      ...(explore
        ? {
          exploreDir: 'explore',
          stateGraphJson: 'explore/state-graph.json',
          actionTracesJson: 'explore/action-traces.json',
          findingsJson: 'explore/findings.json',
          bugsDir: 'bugs',
          ...(explore.chaos
            ? { chaosTracesJson: 'explore/chaos-traces.json' }
            : {}),
        }
        : {}),
    },
  };

  if (adapterDiff) {
    await writeJson(path.join(runDir, 'adapter-diffs.json'), serializeAdapterDiffReport(adapterDiff));
  }
  await writeJson(path.join(runDir, 'result.json'), result);
  await writeJson(path.join(runDir, 'coverage.json'), coverage);
  await writeJson(path.join(runDir, 'risk.json'), risk);
  await writeJson(path.join(runDir, 'review.json'), review);
  if (consensus) {
    await writeJson(path.join(runDir, 'consensus.json'), consensus);
  }
  if (spec) {
    await writeJson(path.join(runDir, 'spec.json'), spec);
  }
  if (reviewExceptions) {
    await writeJson(path.join(runDir, 'exceptions.json'), reviewExceptions);
  }
  if (joint) {
    await writeJson(path.join(runDir, 'joint.json'), {
      schema_version: 'eyeguard.joint/1',
      run_id: runId,
      generated_at: nowIso(),
      scenarios: joint.scenarios,
      variables: joint.variables,
      extracted: joint.extracted,
      extraction_failures: joint.extractionFailures,
    });
  }
  if (causal) {
    await writeJson(path.join(runDir, 'causal.json'), {
      schema_version: 'eyeguard.causal/1',
      run_id: runId,
      generated_at: nowIso(),
      status: causal.status,
      reason: causal.reason ?? null,
      provider: causal.provider ?? null,
      evidence: causal.evidence,
      seams: causal.seams.map((seam) => ({
        seam: seam.seam,
        label: seam.label,
        systems: seam.systems,
        observations: seam.observations,
        hypotheses: seam.hypotheses,
      })),
      hypotheses: causal.hypotheses,
      rejected: causal.rejected,
      usage: {
        calls: causal.calls,
        errors: causal.errors,
        input_tokens: causal.inputTokens,
        output_tokens: causal.outputTokens,
        total_tokens: causal.totalTokens,
        cost_usd: causal.costUsd ?? null,
      },
      verdict_impact: causal.verdictImpact,
    });
  }
  if (config.critic.enabled) {
    const criticScenes = sceneResults.flatMap((scene) =>
      scene.critic ? [{ scene: scene.name, ...scene.critic }] : []);
    await writeJson(path.join(runDir, 'critic.json'), {
      schema_version: 'eyeguard.critic/1',
      enabled: true,
      scenes: criticScenes,
      totals: {
        scenes: summary.criticScenes,
        issues: summary.criticIssues,
        highIssues: summary.criticHighIssues,
        conflicts: summary.criticConflicts,
        tokens: criticScenes.reduce((sum, scene) => sum + scene.tokens, 0),
        costUsd: criticScenes
          .map((scene) => scene.costUsd)
          .filter((value): value is number => typeof value === 'number')
          .reduce((sum, value) => sum + value, 0),
      },
    });
  }
  await writeFile(path.join(runDir, 'report.md'), renderMarkdown(result), 'utf8');
  await writeFile(path.join(runDir, 'report.html'), renderHtml(result), 'utf8');

  return { result, runDir };
}
