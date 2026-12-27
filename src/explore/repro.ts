import path from 'node:path';
import type { BrowserContext } from 'playwright';
import type {
  Config,
  ExploreBug,
  ExploreEvidenceResult,
  ExplorerAction,
  ExplorerFinding,
  ExplorerStep,
  IssueSeverity,
} from '../types.js';
import { bugFingerprint } from '../history/bugs.js';
import { nowIso, relativeTo, truncate } from '../util.js';
import { describeExplorerAction } from './actions.js';
import { buildExploreVideoEvidence } from './video-evidence.js';
import { writeBugArtifact, writeBugEvidence } from './repro-evidence.js';
import { MAX_PATH, MAX_SEQUENCE, runReplayAttempt } from './repro-replay.js';
import type {
  BugStability,
  FindingSignal,
  FindingTrigger,
  InternalFinding,
  ReplayAttempt,
  ReproBudget,
  ReproResult,
} from './repro-types.js';

export type { FindingSignal, FindingTrigger, InternalFinding } from './repro-types.js';

export interface BuildBugsInput {
  config: Config;
  context: BrowserContext;
  runDir: string;
  runId: string;
  steps: ExplorerStep[];
  findings: InternalFinding[];
  video?: {
    ffmpegPath: string;
    videoAbs: string;
    durationMs: number;
  };
  onProgress?: (message: string) => void;
}

export interface BuildBugsOutput {
  bugs: ExploreBug[];
  videoEvidence?: ExploreEvidenceResult;
}

const MAX_VERIFIED_BUGS = 8;
const REPLAY_BUDGET = 24;
const REPLAY_RUNS = 3;

function severityRank(severity: IssueSeverity): number {
  return severity === 'high' ? 3 : severity === 'medium' ? 2 : 1;
}

function clusterFindings(items: InternalFinding[]): InternalFinding[] {
  const map = new Map<string, InternalFinding>();
  for (const item of items) {
    const key = `${item.finding.type}|${item.finding.stateId ?? ''}|${item.finding.description}`;
    const existing = map.get(key);
    if (!existing) {
      map.set(key, { ...item });
      continue;
    }
    if (severityRank(item.finding.severity) > severityRank(existing.finding.severity)) {
      map.set(key, {
        finding: { ...item.finding },
        trigger: item.trigger ?? existing.trigger,
      });
    } else if (!existing.trigger && item.trigger) {
      existing.trigger = item.trigger;
    }
  }
  return [...map.values()];
}

function bugTitle(finding: ExplorerFinding): string {
  const labels: Record<string, string> = {
    dead_button: '死按钮',
    console_error: '控制台错误',
    page_error: '页面异常',
    network_failure: '网络失败',
    horizontal_overflow: '横向溢出',
    invariant_failed: '不变式失败',
    action_failed: '动作失败',
    unexpected_dialog: '意外弹窗',
    visual_issue: '视觉问题',
  };
  const label = labels[finding.type] ?? finding.type;
  const description = finding.description.startsWith(`${label}：`)
    || finding.description.startsWith(`${label}:`)
    ? finding.description
    : `${label}：${finding.description}`;
  return truncate(description, 90);
}

function stepDescription(step: ExplorerStep | undefined, action: ExplorerAction): string {
  return step ? `${step.action}` : describeExplorerAction(action);
}

function classifyReplays(
  first: ReplayAttempt,
  confirmations: ReplayAttempt[],
): { verification: string; stability: BugStability; reproducible: boolean } {
  const all = [first, ...confirmations];
  const reproduced = all.filter((item) => item.result === 'reproduced').length;
  const failed = all.filter((item) => item.result === 'not_reproduced').length;
  const budgeted = all.filter((item) => item.result === 'budget').length;
  if (reproduced === all.length) {
    return { verification: 'reproduced', stability: 'stable', reproducible: true };
  }
  if (reproduced > 0 && failed > 0) {
    return { verification: 'unstable', stability: 'unstable', reproducible: false };
  }
  if (reproduced === 0 && failed > 0 && budgeted === 0) {
    return { verification: 'not_reproduced', stability: 'not_reproduced', reproducible: false };
  }
  return { verification: 'budget_exhausted', stability: 'inconclusive', reproducible: false };
}

async function minimizeActions(input: {
  initial: ExplorerAction[];
  sequenceMode: boolean;
  budget: ReproBudget;
  runCandidate: (candidate: ExplorerAction[]) => Promise<ReproAttemptResult>;
}): Promise<ExplorerAction[]> {
  let current = [...input.initial];
  let changed = true;
  while (changed) {
    changed = false;
    for (let position = 0; position < current.length; position += 1) {
      const candidate = [...current.slice(0, position), ...current.slice(position + 1)];
      if (input.sequenceMode && candidate.length === 0) continue;
      const attempt = await input.runCandidate(candidate);
      if (attempt.result === 'reproduced') {
        current = candidate;
        changed = true;
        break;
      }
      if (attempt.result === 'budget') break;
    }
    if (input.budget.remaining <= 0) break;
  }
  return current;
}

interface ReproAttemptResult extends ReplayAttempt {
  result: ReproResult;
}

export async function buildBugs(input: BuildBugsInput): Promise<BuildBugsOutput> {
  const clusters = clusterFindings(input.findings);
  const executedSteps = input.steps.filter((step) => step.actionJson.kind !== 'finish');
  const budget: ReproBudget = { remaining: REPLAY_BUDGET };
  const bugs: ExploreBug[] = [];
  const findingsByBug = new Map<string, ExplorerFinding>();
  const videoAnchors: Array<{ bugId: string; atMs: number }> = [];
  let verifiedCount = 0;

  for (const [index, cluster] of clusters.entries()) {
    const { finding, trigger, sequence } = cluster;
    const id = `BUG-${String(index + 1).padStart(3, '0')}`;
    const sourceStep = input.steps.find((step) => step.index === finding.stepIndex);
    const originalSteps: string[] = [];
    let minimizedSteps: string[] | undefined;
    let reproducible = false;
    let verification = 'no_trigger';
    let stability: BugStability = 'unverified';
    let attempts = 0;
    const attemptsLog: ReplayAttempt[] = [];

    let mode: 'path' | 'sequence' | undefined;
    let prefix: ExplorerAction[] = [];
    let probe: ExplorerAction | undefined;
    let sequenceActions: ExplorerAction[] | undefined;

    if (trigger && sequence && sequence.length > 0) {
      mode = 'sequence';
      sequenceActions = sequence;
      originalSteps.push(...sequence.map((action) => describeExplorerAction(action)));
    } else if (trigger) {
      mode = 'path';
      probe = trigger.signal === 'dead_button' || trigger.signal === 'action_failed'
        ? executedSteps[trigger.actionDepth]?.actionJson
        : undefined;
      prefix = executedSteps
        .slice(0, trigger.actionDepth)
        .map((step) => step.actionJson);
      for (const [position, action] of prefix.entries()) {
        originalSteps.push(stepDescription(executedSteps[position], action));
      }
      if (probe) originalSteps.push(describeExplorerAction(probe));
    }

    if (mode && trigger) {
      const actionCount = mode === 'sequence' ? sequenceActions!.length : prefix.length;
      const limit = mode === 'sequence' ? MAX_SEQUENCE : MAX_PATH;
      if (!input.config.explorer.verifyRepro) {
        verification = 'disabled';
      } else if (trigger.signal === 'visual') {
        verification = 'visual_only';
      } else if (actionCount > limit) {
        verification = 'path_truncated';
      } else if (verifiedCount >= MAX_VERIFIED_BUGS) {
        verification = 'verification_capped';
      } else {
        verifiedCount += 1;
        const runAttempt = (
          phase: ReplayAttempt['phase'],
          runNo: number,
          attemptBudget: ReproBudget,
          captureScreenshot: boolean,
          candidate?: ExplorerAction[],
        ): Promise<ReplayAttempt> => runReplayAttempt({
          config: input.config,
          context: input.context,
          trigger,
          run: runNo,
          phase,
          mode,
          ...(mode === 'sequence'
            ? { sequence: candidate ?? sequenceActions! }
            : {
              prefix: candidate ?? prefix,
              ...(probe ? { probe } : {}),
            }),
          budget: attemptBudget,
          captureScreenshot,
        });
        const first = await runAttempt('initial', attempts + 1, budget, true);
        attempts = first.run;
        attemptsLog.push(first);
        if (first.result === 'budget') {
          verification = 'budget_exhausted';
          stability = 'inconclusive';
        } else {
          const confirmationBudget: ReproBudget = { remaining: REPLAY_RUNS - 1 };
          const confirmations: ReplayAttempt[] = [];
          for (let count = 0; count < REPLAY_RUNS - 1; count += 1) {
            const attempt = await runAttempt('confirm', attempts + 1, confirmationBudget, true);
            attempts = attempt.run;
            attemptsLog.push(attempt);
            confirmations.push(attempt);
          }
          const classified = classifyReplays(first, confirmations);
          verification = classified.verification;
          stability = classified.stability;
          reproducible = classified.reproducible;
          if (reproducible) {
            const initialActions = mode === 'sequence' ? sequenceActions! : prefix;
            const minimized = await minimizeActions({
              initial: initialActions,
              sequenceMode: mode === 'sequence',
              budget,
              runCandidate: async (candidate) => {
                const attempt = await runAttempt('minimize', attempts + 1, budget, false, candidate);
                attempts = attempt.run;
                attemptsLog.push(attempt);
                return attempt;
              },
            });
            minimizedSteps = minimized.map((action) => describeExplorerAction(action));
            if (mode === 'path' && probe) minimizedSteps.push(describeExplorerAction(probe));
          }
        }
        input.onProgress?.(`复现验证 ${id}：${verification}（${attempts} 次重放）`);
      }
    }

    const createdAt = nowIso();
    const fingerprint = bugFingerprint(input.config.project, input.config.type, finding);
    const evidenceResult = await writeBugEvidence({
      runDir: input.runDir,
      runId: input.runId,
      bugId: id,
      fingerprint,
      findingId: finding.id,
      verification,
      stability,
      attempts,
      attemptsLog,
      ...(input.video ? { video: relativeTo(input.runDir, input.video.videoAbs) } : {}),
    });
    const bug: ExploreBug = {
      id,
      title: bugTitle(finding),
      severity: finding.severity,
      source: finding.source,
      type: finding.type,
      description: finding.description,
      stateLabel: cluster.stateLabel ?? sourceStep?.stateLabel ?? '未知状态',
      originalSteps,
      minimizedSteps,
      reproducible,
      verification,
      stability,
      attempts,
      replayResults: evidenceResult.replayRuns,
      evidence: evidenceResult.evidence,
      screenshot: cluster.screenshot ?? sourceStep?.screenshot ?? sourceStep?.beforeScreenshot,
      artifact: `bugs/${id}.json`,
      createdAt,
      fingerprint,
    };
    if (input.video && sourceStep?.startedAtMs !== undefined) {
      const anchor = Math.min(
        input.video.durationMs,
        Math.max(0, sourceStep.startedAtMs + sourceStep.durationMs),
      );
      bug.videoTimeMs = anchor;
      videoAnchors.push({ bugId: bug.id, atMs: anchor });
    }
    bugs.push(bug);
    findingsByBug.set(bug.id, finding);
    await writeBugArtifact({
      runDir: input.runDir,
      runId: input.runId,
      bug,
      findingId: finding.id,
    });
  }

  let videoEvidence: ExploreEvidenceResult | undefined;
  if (input.video && videoAnchors.length > 0) {
    try {
      videoEvidence = await buildExploreVideoEvidence({
        ffmpegPath: input.video.ffmpegPath,
        videoAbs: input.video.videoAbs,
        videoDurationMs: input.video.durationMs,
        runDir: input.runDir,
        exploreDirAbs: path.join(input.runDir, 'explore'),
        anchors: videoAnchors,
      });
      for (const clip of videoEvidence.clips) {
        for (const bug of bugs) {
          if (clip.bugIds.includes(bug.id)) {
            bug.videoClip = clip.video;
            if (bug.evidence) bug.evidence = { ...bug.evidence, video: clip.video };
          }
        }
      }
      for (const bug of bugs) {
        if (!bug.videoClip) continue;
        const finding = findingsByBug.get(bug.id);
        if (!finding) continue;
        await writeBugArtifact({
          runDir: input.runDir,
          runId: input.runId,
          bug,
          findingId: finding.id,
        });
      }
    } catch (error) {
      videoEvidence = {
        clips: [],
        artifact: 'explore/evidence/clips.json',
        warning: `探索视频证据生成失败：${truncate((error as Error).message, 400)}`,
      };
    }
  }

  return { bugs, ...(videoEvidence ? { videoEvidence } : {}) };
}
