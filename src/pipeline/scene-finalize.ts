// 场景收尾：时域/重放/剧本/录屏证据、视觉评审与最终判定（D-102 从 run-scene.ts 拆出）。
import { executeCheck } from '../assertions/deterministic.js';
import { judgeSceneCritic } from '../critic/judge.js';
import { checkDesignRules } from '../critic/rules.js';
import { buildVideoEvidence } from '../record/video-evidence.js';
import { finalizePageVideo } from '../record/video.js';
import { TEMPORAL_ADVISORY_NOTE, buildTemporalVlmAdvisory } from '../temporal/vlm-advisory.js';
import type { TemporalAdvisoryAnomaly } from '../temporal/vlm-advisory.js';
import type { CheckResult, CriticIssue, CriticResult, ProbeSeriesResult, RecordingResult, ReplayConsistencyResult, SceneVisionResult, ScriptedCheckResult, TemporalResult, TemporalVlmAdvisory, TimelineCoverage, TimelineResult, TimelineSamplingInfo, TimelineSuppressionAudit, TimelineSuppressionReason, VideoEvidenceResult } from '../types.js';
import { relativeTo, truncate, writeJson } from '../util.js';
import { evaluateSceneVerdict } from '../verdict/engine.js';
import { judgeSceneVision } from '../vision/judge.js';
import { evaluateBaselineAndDiff } from './evaluate.js';
import { copyFile } from 'node:fs/promises';
import path from 'node:path';
import type { SceneFinalizeState, SceneRunOutcome } from './scene-state.js';

export async function finalizeScene(state: SceneFinalizeState): Promise<SceneRunOutcome> {
  const { config, scene, sceneDir, runDir, runId, video, page, start, startedAt, capture, compiled, actionTraces, screenshots, lastScreenshotAbs, sceneError, temporalSamples, temporalErrors, temporalFrames, timelineRuns, replayEvidenceRuns, scriptedEvidenceRuns, probes, probeSeriesRuns, replayRuns, replayComparisons, replayAnomalies, replayErrors, replayMeta, scriptedResults, scriptedAnomalies, scriptedErrors, scriptedCount, scriptedMeta, traversals, lastProbeSnapshot } = state;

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
