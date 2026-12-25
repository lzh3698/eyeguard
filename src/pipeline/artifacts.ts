// 运行元数据与产物清单（D-102 从 run.ts 拆出；只做纯映射，不写文件）。
import type {
  AdapterDiffReport,
  CausalResult,
  Config,
  ConsensusReport,
  ExploreResult,
  JointRunResult,
  ReviewExceptionReport,
  RunResult,
  SceneResult,
  SecurityRunResult,
  SpecRunResult,
} from '../types.js';

import type { ReviewCompletenessReport, ReviewCoverageReport } from '../review-coverage/types.js';

export interface RunEnvironmentInput {
  config: Config;
  jointMode: boolean;
  jointUsesBrowser: boolean;
  browserType: boolean;
}

export function buildEnvironment(input: RunEnvironmentInput): RunResult['environment'] {
  const { config, jointMode, jointUsesBrowser, browserType } = input;
  return {
      node: process.version,
      platform: `${process.platform}-${process.arch}`,
      browser: jointMode
        ? (jointUsesBrowser ? config.browser : 'none')
        : (browserType ? config.browser : 'none'),
      viewport: [config.viewport.width, config.viewport.height],
    };
}

export interface RunArtifactsInput {
  runDir: string;
  config: Config;
  sceneResults: SceneResult[];
  explore?: ExploreResult;
  causal?: CausalResult;
  adapterDiff?: AdapterDiffReport;
  joint?: JointRunResult;
  security?: SecurityRunResult;
  consensus?: ConsensusReport;
  spec?: SpecRunResult;
  reviewExceptions?: ReviewExceptionReport;
  reviewCoverage?: ReviewCoverageReport;
  reviewCompleteness?: ReviewCompletenessReport;
}

export function buildArtifacts(input: RunArtifactsInput): RunResult['artifacts'] {
  const {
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
  } = input;
  return {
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
      ...(reviewCoverage?.enabled ? { reviewCoverageJson: 'review-coverage.json' } : {}),
      ...(reviewCompleteness?.enabled ? { reviewCompletenessJson: 'review-completeness.json' } : {}),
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
    };
}
