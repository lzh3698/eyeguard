// 运行汇总统计：把场景/探索/安全/共识结果折叠成 result.summary（D-102 从 run.ts 拆出）。
import type {
  CausalResult,
  CheckResult,
  Config,
  ConsensusReport,
  ExploreResult,
  JointRunResult,
  ReviewExceptionReport,
  RunResult,
  SceneResult,
  SecurityRunResult,
  SpecRunResult,
  VisionRunSummary,
} from '../types.js';

export interface RunSummaryInput {
  config: Config;
  sceneResults: SceneResult[];
  visionSummary: VisionRunSummary;
  explore?: ExploreResult;
  bugHistory?: RunResult['bugHistory'];
  causal?: CausalResult;
  joint?: JointRunResult;
  jointChecks: CheckResult[];
  security?: SecurityRunResult;
  consensus?: ConsensusReport;
  spec?: SpecRunResult;
  reviewExceptions?: ReviewExceptionReport;
}

export function buildRunSummary(input: RunSummaryInput): RunResult['summary'] {
  const {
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
  } = input;
  return {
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
}
