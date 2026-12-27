import path from 'node:path';
import type { BrowserContext, Page } from 'playwright';
import type {
  ChaosResult,
  Config,
  ExploreBug,
  ExploreEvidenceResult,
  ExploreResult,
  ExplorerStep,
  RecordingResult,
  StrategyMigration,
  VideoRuntime,
} from '../types.js';
import { relativeTo, truncate } from '../util.js';
import { runChaos } from './chaos.js';
import { buildBugs, type InternalFinding } from './repro.js';
import { finalizePageVideo } from '../record/video.js';
import {
  recordStrategyProfile,
  writeStrategyArtifact,
} from '../strategy/strategy.js';
import type { AddFinding } from './capture-findings.js';

export async function finalizeExploreRecording(input: {
  config: Config;
  optionsVideo?: VideoRuntime;
  recordVideo: boolean;
  page: Page | null;
  exploreDir: string;
  runDir: string;
  startedMs: number;
}): Promise<{ recording: RecordingResult | undefined; recordingDurationMs: number }> {
  let recording: RecordingResult | undefined;
  let recordingDurationMs = 0;
  if (!input.recordVideo) return { recording, recordingDurationMs };
  const video = input.optionsVideo;
  if (!input.page || !video?.enabled) {
    recording = {
      status: 'error',
      keyframes: [],
      reason: video?.reason ?? '探索未创建页面，无录屏',
    };
    return { recording, recordingDurationMs };
  }
  try {
    recordingDurationMs = Date.now() - input.startedMs;
    recording = await finalizePageVideo({
      page: input.page,
      targetAbs: path.join(input.exploreDir, 'video.webm'),
      durationMs: recordingDurationMs,
      ffmpegPath: video.ffmpegPath,
      keyframeCount: input.config.record.keyframes,
      keyframeDirAbs: path.join(input.exploreDir, 'keyframes'),
      relative: (absolute) => relativeTo(input.runDir, absolute),
      blockedReason: video.reason,
    });
  } catch (error) {
    recording = {
      status: 'error',
      keyframes: [],
      reason: `探索录屏保存失败：${truncate((error as Error).message, 400)}`,
    };
  }
  return { recording, recordingDurationMs };
}

export async function runChaosStage(input: {
  config: Config;
  context: BrowserContext;
  runDir: string;
  chaosRequested: boolean;
  chaosActive: boolean;
  steps: ExplorerStep[];
  onProgress?: (message: string) => void;
  addFinding: AddFinding;
}): Promise<ChaosResult | undefined> {
  if (!input.chaosActive) return undefined;
  const explorer = input.config.explorer;
  try {
    const output = await runChaos({
      config: input.config,
      context: input.context,
      runDir: input.runDir,
      enabled: input.chaosRequested,
      steps: input.steps,
      onProgress: input.onProgress,
    });
    for (const draft of output.drafts) {
      input.addFinding(draft.finding as Parameters<AddFinding>[0], draft.trigger, draft.dedupeKey, {
        sequence: draft.sequence,
        stateLabel: draft.stateLabel,
        screenshot: draft.screenshot,
      });
    }
    input.onProgress?.(
      `混沌探索：${output.result.experiments.length} 个实验 / ${output.result.findings} 个发现 / 状态 ${output.result.status}`,
    );
    return output.result;
  } catch (error) {
    return {
      enabled: true,
      status: 'error',
      reason: `混沌探索内部错误：${truncate((error as Error).message, 300)}`,
      budget: explorer.chaos.budget,
      usage: { steps: 0, minutes: 0, tokens: 0 },
      strategies: explorer.chaos.strategies,
      composer: explorer.allowCombinations,
      hypotheses: 0,
      hypothesisErrors: 1,
      tokens: 0,
      experiments: [],
      findings: 0,
    };
  }
}

export async function runBugReproStage(input: {
  config: Config;
  context: BrowserContext;
  runDir: string;
  runId: string;
  steps: ExplorerStep[];
  internalFindings: InternalFinding[];
  recording?: RecordingResult;
  recordingDurationMs: number;
  ffmpegPath?: string;
  onProgress?: (message: string) => void;
}): Promise<{ bugs: ExploreBug[]; exploreEvidence?: ExploreEvidenceResult }> {
  let bugs: ExploreBug[] = [];
  let exploreEvidence: ExploreEvidenceResult | undefined;
  if (input.internalFindings.length === 0) return { bugs, exploreEvidence };
  try {
    const bugOutput = await buildBugs({
      config: input.config,
      context: input.context,
      runDir: input.runDir,
      runId: input.runId,
      steps: input.steps,
      findings: input.internalFindings,
      ...(input.recording?.status === 'recorded' && input.recording.video && input.ffmpegPath
        ? {
          video: {
            ffmpegPath: input.ffmpegPath,
            videoAbs: path.join(input.runDir, input.recording.video),
            durationMs: input.recordingDurationMs,
          },
        }
        : {}),
      onProgress: input.onProgress,
    });
    bugs = bugOutput.bugs;
    exploreEvidence = bugOutput.videoEvidence;
  } catch (error) {
    input.onProgress?.(`bug 复现验证失败：${truncate((error as Error).message, 200)}`);
  }
  return { bugs, exploreEvidence };
}

export async function finalizeStrategyMigration(input: {
  config: Config;
  runId: string;
  exploreDir: string;
  strategy: StrategyMigration;
  result: ExploreResult;
}): Promise<StrategyMigration> {
  const migration = { ...input.strategy };
  try {
    migration.profileUpdate = await recordStrategyProfile({
      config: input.config,
      runId: input.runId,
      explore: input.result,
    });
  } catch (error) {
    migration.profileUpdate = {
      status: 'error',
      reason: `策略档案更新异常：${truncate((error as Error).message, 300)}`,
    };
  }
  try {
    await writeStrategyArtifact({
      exploreDir: input.exploreDir,
      runId: input.runId,
      migration,
    });
  } catch (error) {
    migration.warnings.push(`策略迁移产物写入失败：${truncate((error as Error).message, 300)}`);
  }
  input.result.strategy = migration;
  return migration;
}
