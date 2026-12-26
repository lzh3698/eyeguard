import type { Browser, BrowserContext, Page } from 'playwright';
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
import { evaluateReviewCoverage } from './review-coverage/engine.js';
import { evaluateReviewCompleteness } from './review-coverage/completeness.js';
import { resolveReviewCoverageApproval } from './review-coverage/approval.js';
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
import { evaluateBaselineAndDiff, summarizeCost, summarizeVision } from './pipeline/evaluate.js';
import { runScene } from './pipeline/run-scene.js';
import { runDesktopScene } from './pipeline/run-desktop.js';
import { buildRunSummary } from './pipeline/aggregate.js';
import { buildArtifacts, buildEnvironment } from './pipeline/artifacts.js';
import { persistRunArtifacts } from './pipeline/persist.js';
import { defaultLaunchBrowser, type RunProjectRuntime } from './pipeline/run-runtime.js';
import { fallbackExplore, fallbackScene } from './pipeline/fallbacks.js';

export interface RunProjectOptions {
  sceneName?: string;
  exploreOnly?: boolean;
  explorerBudget?: Partial<ExplorerBudgetConfig>;
  chaos?: boolean;
  onProgress?: (message: string) => void;
  /**
   * 测试注入点（D-201）：只覆盖外部执行入口，生产调用不要设置。
   * 未提供的字段回落到真实实现；用于在无浏览器/桌面的环境下验证编排分支。
   */
  runtime?: RunProjectRuntime;
}

export interface RunProjectOutput {
  result: RunResult;
  runDir: string;
}


export async function runProject(
  config: Config,
  options: RunProjectOptions = {},
): Promise<RunProjectOutput> {
  const runtime = options.runtime ?? {};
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
        launchBrowser: runtime.launchBrowser,
        runBrowserScene: async (channelConfig, context, scene) => {
          const sceneOutcome = await (runtime.runScene ?? runScene)(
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
        server = await (runtime.startProjectServer ?? startProjectServer)(config, runDir);
      }
      const wantsVideo = (runScenes.length > 0 && config.record.video)
        || (shouldExplore && config.explorer.recordVideo);
      if (wantsVideo && (browserType || config.type === 'desktop')) {
        const resolution = await (runtime.resolveFfmpeg ?? resolveFfmpeg)(config.record.ffmpegPath);
        videoRuntime = resolution.path
          ? { enabled: true, ffmpegPath: resolution.path }
          : { enabled: false, reason: resolution.reason };
        if (!videoRuntime.enabled) {
          options.onProgress?.(`录屏不可用：${videoRuntime.reason}`);
        }
      }
      if (browserType) {
        options.onProgress?.(`启动浏览器：${config.browser}`);
        browser = await (runtime.launchBrowser ?? defaultLaunchBrowser)(config);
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
            const outcome = await (runtime.runScene ?? runScene)(config, context, scene, runDir, runId, videoRuntime);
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
            explore = await (runtime.runExplorer ?? runExplorer)(config, context, runDir, {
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
            const result = await (runtime.runDesktopScene ?? runDesktopScene)(config, scene, runDir, runId, videoRuntime);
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
            explore = await (runtime.runDesktopExplorer ?? runDesktopExplorer)(config, runDir, {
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
            const result = await (runtime.runAdapterScene ?? runAdapterScene)(config, scene, runDir);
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
        security = await (runtime.runSecurityReview ?? runSecurityReview)(config, {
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
  const reviewCoverageApproval = await resolveReviewCoverageApproval(config);
  const reviewCoverage = evaluateReviewCoverage(config.reviewCoverage, sceneResults, jointChecks, reviewCoverageApproval);
  const reviewCompleteness = reviewCoverage.enabled
    ? evaluateReviewCompleteness({
      config: config.reviewCoverage,
      coverage: reviewCoverage,
      scenes: sceneResults,
      extraChecks: jointChecks,
    })
    : undefined;
  if (reviewCoverage.enabled) {
    options.onProgress?.(
      `审查覆盖矩阵：覆盖 ${reviewCoverage.covered}/${reviewCoverage.total}${reviewCoverage.uncovered > 0 ? `（缺口：${reviewCoverage.missing.join('、')}）` : ''}`,
    );
  }
  if (reviewCompleteness && !reviewCompleteness.passed) {
    options.onProgress?.(`审查完备性门禁：未通过（${reviewCompleteness.gaps.length} 个缺口：${reviewCompleteness.gapKinds.join('、')}）`);
  }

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
  if (reviewCoverage.enabled && !reviewCoverage.passed) {
    overallVerdict = mergeSecurityVerdict(overallVerdict, reviewCoverage.verdictImpact);
    const missing = reviewCoverage.missing.length > 0
      ? `未覆盖审查项：${reviewCoverage.missing.join('、')}`
      : '未声明任何审查项';
    const approvalNote = reviewCoverage.approval && !reviewCoverage.approval.passed
      ? `；规格未审批（${reviewCoverage.approval.status ?? 'unknown'}），自动生成项尚未生效`
      : '';
    gateReasons.push(`审查覆盖矩阵未通过（${missing}）${approvalNote}；详见 review-coverage.json`);
  }
  if (reviewCompleteness?.enabled && !reviewCompleteness.passed) {
    overallVerdict = mergeSecurityVerdict(overallVerdict, reviewCompleteness.verdictImpact);
    gateReasons.push(`审查完备性门禁未通过（${reviewCompleteness.gapKinds.join('、')}）；详见 review-completeness.json`);
  }
  let bugHistory: RunResult['bugHistory'];
  if (explore) {
    try {
      bugHistory = await (runtime.updateBugHistory ?? updateBugHistory)({ config, runId, explore });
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
      causal = await (runtime.runCausal ?? runCausal)({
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

  const summary = buildRunSummary({
    config,
    sceneResults,
    visionSummary,
    explore,
    bugHistory,
    causal,
    joint,
    jointChecks,
    security,
    consensus,
    spec,
    reviewExceptions,
  });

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
    adapterDiff = await (runtime.buildAdapterDiffReport ?? buildAdapterDiffReport)(config, {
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
    ...(options.sceneName ? { sceneFilter: options.sceneName } : {}),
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
    ...(reviewCoverage.enabled ? { reviewCoverage } : {}),
    ...(reviewCompleteness?.enabled ? { reviewCompleteness } : {}),
    environment: buildEnvironment({ config, jointMode, jointUsesBrowser, browserType }),
    artifacts: buildArtifacts({
      runDir,
      config,
      sceneResults,
      explore,
      causal,
      adapterDiff,
      joint,
      security,
      consensus,
      spec,
      reviewExceptions,
      reviewCoverage,
      reviewCompleteness,
    }),
  };

  await persistRunArtifacts({
    runDir,
    runId,
    result,
    coverage,
    risk,
    review,
    summary,
    sceneResults,
    config,
    consensus,
    spec,
    reviewExceptions,
    reviewCoverage,
    reviewCompleteness,
    joint,
    causal,
    adapterDiff,
  });

  return { result, runDir };
}
