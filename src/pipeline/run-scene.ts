// Web/游戏场景执行：动作、截图、视觉评审、时域与录屏证据（D-102 从 run.ts 拆出）。
import { attachCapture } from '../capture/session.js';
import { compileScene } from '../checks/compiler.js';
import { runNavmeshTraversal } from '../game/navmesh.js';
import { runGridTraversal } from '../game/traverse.js';
import { captureProbe } from '../probe/capture.js';
import { engineBridgeLabel } from '../probe/engines.js';
import { sampleProbeSeries } from '../probe/series.js';
import { describeAction, executeAction } from '../runner/actions.js';
import { analyzeFrames } from '../temporal/detector.js';
import { detectTimelineDetailed, evaluateTimelineSampling } from '../temporal/flicker.js';
import type { TimelineDetectOutput } from '../temporal/flicker.js';
import { captureReplayRuns, compareReplayRuns } from '../temporal/replay.js';
import type { ReplayRunOutput } from '../temporal/replay.js';
import { sampleFrames } from '../temporal/sample.js';
import { captureScreencast } from '../temporal/screencast.js';
import { captureScriptedCheck, evaluateScriptedExpectations } from '../temporal/scripted.js';
import { captureTimeline } from '../temporal/timeline.js';
import type { CompiledCheck, Config, ProbeCapture, ProbeSeriesRun, ReplayComparison, SceneConfig, SceneResult, ScriptedExpectationResult, TemporalAnomaly, TemporalSample, TimelineSuppressionAudit, TraversalResult, VideoRuntime } from '../types.js';
import { ensureDir, nowIso, relativeTo, safeSegment, truncate, writeJson } from '../util.js';
import path from 'node:path';
import type { BrowserContext, Page } from 'playwright';
import type { EvidenceRun, ReplayMeta, SceneRunOutcome, ScriptedEvidenceRun, ScriptedMeta, TimelineRun } from './scene-state.js';
import { finalizeScene } from './scene-finalize.js';

// Web/游戏场景执行：动作、截图、视觉评审、时域与录屏证据（D-102 从 run.ts 拆出）。

export async function runScene(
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
  const timelineRuns: TimelineRun[] = [];
  const replayEvidenceRuns: EvidenceRun[] = [];
  const scriptedEvidenceRuns: ScriptedEvidenceRun[] = [];
  let replayEvidenceCount = 0;
  let scriptedEvidenceCount = 0;
  const probes: ProbeCapture[] = [];
  const probeSeriesRuns: ProbeSeriesRun[] = [];
  const replayRuns: ReplayRunOutput[] = [];
  const replayComparisons: ReplayComparison[] = [];
  const replayAnomalies: TemporalAnomaly[] = [];
  const replayErrors: string[] = [];
  let replayMeta: ReplayMeta | undefined;
  const scriptedResults: ScriptedExpectationResult[] = [];
  const scriptedAnomalies: TemporalAnomaly[] = [];
  const scriptedErrors: string[] = [];
  let scriptedCount = 0;
  let scriptedMeta: ScriptedMeta | undefined;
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

  return finalizeScene({
    config,
    scene,
    sceneDir,
    runDir,
    runId,
    video,
    page,
    start,
    startedAt,
    capture,
    compiled,
    actionTraces,
    screenshots,
    lastScreenshotAbs,
    sceneError,
    temporalSamples,
    temporalErrors,
    temporalFrames,
    timelineRuns,
    replayEvidenceRuns,
    scriptedEvidenceRuns,
    probes,
    probeSeriesRuns,
    replayRuns,
    replayComparisons,
    replayAnomalies,
    replayErrors,
    replayMeta,
    scriptedResults,
    scriptedAnomalies,
    scriptedErrors,
    scriptedCount,
    scriptedMeta,
    traversals,
    lastProbeSnapshot,
  });
}
