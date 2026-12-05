import type { BrowserContext, Page } from 'playwright';
import path from 'node:path';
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
import { ensureDir, nowIso, truncate, writeJson } from '../util.js';
import { attachActivity, type ActivityMonitor } from './activity.js';
import { describeExplorerAction, executeExplorerAction } from './actions.js';
import { evaluateInvariants } from './invariants.js';
import { prepareExplorerPage, screenshotBuffer, settle } from './page.js';
import { bufferHash, snapshotPage } from './snapshot.js';
import { buildExploreVideoEvidence } from './video-evidence.js';

export type FindingSignal =
  | 'dead_button'
  | 'console_error'
  | 'page_error'
  | 'network_failure'
  | 'invariant'
  | 'action_failed'
  | 'dialog'
  | 'visual';

export interface FindingTrigger {
  signal: FindingSignal;
  actionDepth: number;
  selector?: string;
  check?: string;
  matchText?: string;
}

export interface InternalFinding {
  finding: ExplorerFinding;
  trigger?: FindingTrigger;
  sequence?: ExplorerAction[];
  stateLabel?: string;
  screenshot?: string;
}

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

interface ReproBudget {
  remaining: number;
}

type ReproResult = 'reproduced' | 'not_reproduced' | 'budget';

const MAX_PATH = 12;
const MAX_SEQUENCE = 20;
const MAX_VERIFIED_BUGS = 8;
const REPLAY_BUDGET = 24;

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

async function attemptReplay(input: {
  config: Config;
  context: BrowserContext;
  prefix: ExplorerAction[];
  probe?: ExplorerAction;
  trigger: FindingTrigger;
  budget: ReproBudget;
}): Promise<ReproResult> {
  if (input.budget.remaining <= 0) return 'budget';
  input.budget.remaining -= 1;

  const { config, context, trigger } = input;
  const replaySettle = Math.min(config.explorer.settleMs, 300);
  let page: Page | null = null;
  let monitor: ActivityMonitor | null = null;
  const pagesBefore = new Set<Page>();
  let pageCountBefore = 0;

  try {
    page = await context.newPage();
    for (const item of context.pages()) pagesBefore.add(item);
    pageCountBefore = pagesBefore.size;
    page.setDefaultTimeout(config.capture.timeoutMs);
    await prepareExplorerPage(page);
    monitor = attachActivity(page, config.capture);

    await page.goto(config.baseUrl, { waitUntil: 'load', timeout: config.capture.timeoutMs });
    await settle(page, 150);

    for (const action of input.prefix) {
      if (action.kind === 'finish') continue;
      try {
        await executeExplorerAction(page, action, config.capture.timeoutMs);
      } catch {
        return 'not_reproduced';
      }
      await settle(page, replaySettle);
    }

    if (input.probe && trigger.signal === 'dead_button' && input.probe.selector) {
      const target = page.locator(input.probe.selector).first();
      await target.focus({ timeout: 1000 }).catch(() => undefined);
      const box = await target.boundingBox().catch(() => null);
      if (box) {
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
        await settle(page, 50);
      }
    }

    const beforeMark = monitor.mark();
    const beforeUrl = page.url();
    const beforeShot = await screenshotBuffer(page);
    const beforeSnapshot = await snapshotPage(page, config.explorer.maxElements);

    if (input.probe) {
      let probeError: string | undefined;
      try {
        await executeExplorerAction(page, input.probe, config.capture.timeoutMs);
      } catch (error) {
        probeError = (error as Error).message;
      }
      await settle(page, replaySettle);
      if (trigger.signal === 'action_failed') {
        return probeError ? 'reproduced' : 'not_reproduced';
      }
      if (probeError) return 'not_reproduced';
    }

    if (trigger.signal === 'dead_button') {
      const afterShot = await screenshotBuffer(page);
      const afterSnapshot = await snapshotPage(page, config.explorer.maxElements);
      const delta = monitor.since(beforeMark);
      const newPage = context.pages().filter((item) => !item.isClosed()).length > pageCountBefore;
      const changed = page.url() !== beforeUrl
        || afterSnapshot.fingerprint !== beforeSnapshot.fingerprint
        || bufferHash(afterShot) !== bufferHash(beforeShot)
        || delta.requests > 0
        || delta.networkFailures.length > 0
        || delta.consoleErrors.length > 0
        || delta.pageErrors.length > 0
        || delta.dialogs.length > 0
        || newPage;
      return changed ? 'not_reproduced' : 'reproduced';
    }

    if (trigger.signal === 'console_error') {
      const match = trigger.matchText ?? '';
      const found = monitor.result().consoleErrors.some((item) => item.text.includes(match));
      return found ? 'reproduced' : 'not_reproduced';
    }

    if (trigger.signal === 'page_error') {
      const match = trigger.matchText ?? '';
      const found = monitor.result().pageErrors.some((item) => item.text.includes(match));
      return found ? 'reproduced' : 'not_reproduced';
    }

    if (trigger.signal === 'network_failure') {
      const match = trigger.matchText ?? '';
      const found = monitor.result().networkFailures.some((item) => item.url.includes(match));
      return found ? 'reproduced' : 'not_reproduced';
    }

    if (trigger.signal === 'dialog') {
      const match = trigger.matchText ?? '';
      const found = monitor.dialogs().some((item) => item.message.includes(match));
      return found ? 'reproduced' : 'not_reproduced';
    }

    if (trigger.signal === 'invariant' && trigger.check) {
      const violations = await evaluateInvariants(page, [trigger.check]);
      return violations.length > 0 ? 'reproduced' : 'not_reproduced';
    }

    return 'not_reproduced';
  } catch {
    return 'not_reproduced';
  } finally {
    try {
      monitor?.dispose();
    } catch {
      // 清理失败不影响复现结论
    }
    try {
      for (const item of context.pages()) {
        if (!pagesBefore.has(item)) await item.close().catch(() => undefined);
      }
      if (page) await page.close().catch(() => undefined);
    } catch {
      // 浏览器上下文可能已关闭，清理失败不影响复现结论
    }
  }
}

async function attemptSequenceReplay(input: {
  config: Config;
  context: BrowserContext;
  sequence: ExplorerAction[];
  trigger: FindingTrigger;
  budget: ReproBudget;
}): Promise<ReproResult> {
  if (input.budget.remaining <= 0) return 'budget';
  input.budget.remaining -= 1;
  if (input.sequence.length === 0 || input.sequence.length > MAX_SEQUENCE) return 'not_reproduced';

  const { config, context, trigger } = input;
  const replaySettle = Math.min(config.explorer.settleMs, 300);
  let page: Page | null = null;
  let monitor: ActivityMonitor | null = null;
  const pagesBefore = new Set<Page>();

  try {
    page = await context.newPage();
    for (const item of context.pages()) pagesBefore.add(item);
    page.setDefaultTimeout(config.capture.timeoutMs);
    await prepareExplorerPage(page);
    monitor = attachActivity(page, config.capture);

    await page.goto(config.baseUrl, { waitUntil: 'load', timeout: config.capture.timeoutMs });
    await settle(page, 150);

    for (const action of input.sequence) {
      if (action.kind === 'finish') continue;
      try {
        await executeExplorerAction(page, action, config.capture.timeoutMs);
      } catch {
        return 'not_reproduced';
      }
      await settle(page, replaySettle);
    }

    if (trigger.signal === 'console_error') {
      const match = trigger.matchText ?? '';
      return monitor.result().consoleErrors.some((item) => item.text.includes(match))
        ? 'reproduced'
        : 'not_reproduced';
    }
    if (trigger.signal === 'page_error') {
      const match = trigger.matchText ?? '';
      return monitor.result().pageErrors.some((item) => item.text.includes(match))
        ? 'reproduced'
        : 'not_reproduced';
    }
    if (trigger.signal === 'network_failure') {
      const match = trigger.matchText ?? '';
      return monitor.result().networkFailures.some((item) => item.url.includes(match))
        ? 'reproduced'
        : 'not_reproduced';
    }
    if (trigger.signal === 'dialog') {
      const match = trigger.matchText ?? '';
      return monitor.dialogs().some((item) => item.message.includes(match))
        ? 'reproduced'
        : 'not_reproduced';
    }
    if (trigger.signal === 'invariant' && trigger.check) {
      const violations = await evaluateInvariants(page, [trigger.check]);
      return violations.length > 0 ? 'reproduced' : 'not_reproduced';
    }

    return 'not_reproduced';
  } catch {
    return 'not_reproduced';
  } finally {
    try {
      monitor?.dispose();
    } catch {
      // 清理失败不影响复现结论
    }
    try {
      for (const item of context.pages()) {
        if (!pagesBefore.has(item)) await item.close().catch(() => undefined);
      }
      if (page) await page.close().catch(() => undefined);
    } catch {
      // 浏览器上下文可能已关闭，清理失败不影响复现结论
    }
  }
}

function stepDescription(step: ExplorerStep | undefined, action: ExplorerAction): string {
  return step ? `${step.action}` : describeExplorerAction(action);
}

export async function buildBugs(input: BuildBugsInput): Promise<BuildBugsOutput> {
  const bugDir = path.join(input.runDir, 'bugs');
  await ensureDir(bugDir);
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
    let attempts = 0;

    if (trigger && sequence && sequence.length > 0) {
      originalSteps.push(...sequence.map((action) => describeExplorerAction(action)));
      if (!input.config.explorer.verifyRepro) {
        verification = 'disabled';
      } else if (trigger.signal === 'visual') {
        verification = 'visual_only';
      } else if (sequence.length > MAX_SEQUENCE) {
        verification = 'path_truncated';
      } else if (verifiedCount >= MAX_VERIFIED_BUGS) {
        verification = 'verification_capped';
      } else {
        verifiedCount += 1;
        const first = await attemptSequenceReplay({
          config: input.config,
          context: input.context,
          sequence,
          trigger,
          budget,
        });
        attempts += 1;
        if (first === 'budget') {
          verification = 'budget_exhausted';
        } else if (first === 'not_reproduced') {
          verification = 'not_reproduced';
        } else {
          reproducible = true;
          verification = 'reproduced';
          let current = [...sequence];
          let changed = true;
          while (changed) {
            changed = false;
            for (let position = 0; position < current.length; position += 1) {
              const candidate = [...current.slice(0, position), ...current.slice(position + 1)];
              if (candidate.length === 0) continue;
              const result = await attemptSequenceReplay({
                config: input.config,
                context: input.context,
                sequence: candidate,
                trigger,
                budget,
              });
              attempts += 1;
              if (result === 'reproduced') {
                current = candidate;
                changed = true;
                break;
              }
              if (result === 'budget') break;
            }
            if (budget.remaining <= 0) break;
          }
          minimizedSteps = current.map((action) => describeExplorerAction(action));
        }
        input.onProgress?.(`复现验证 ${id}：${verification}（${attempts} 次重放）`);
      }
    } else if (trigger) {
      const probe = trigger.signal === 'dead_button' || trigger.signal === 'action_failed'
        ? executedSteps[trigger.actionDepth]?.actionJson
        : undefined;
      const prefix = executedSteps
        .slice(0, trigger.actionDepth)
        .map((step) => step.actionJson);
      for (const [position, action] of prefix.entries()) {
        originalSteps.push(stepDescription(executedSteps[position], action));
      }
      if (probe) originalSteps.push(describeExplorerAction(probe));

      if (!input.config.explorer.verifyRepro) {
        verification = 'disabled';
      } else if (trigger.signal === 'visual') {
        verification = 'visual_only';
      } else if (prefix.length > MAX_PATH) {
        verification = 'path_truncated';
      } else if (verifiedCount >= MAX_VERIFIED_BUGS) {
        verification = 'verification_capped';
      } else {
        verifiedCount += 1;
        const first = await attemptReplay({
          config: input.config,
          context: input.context,
          prefix,
          probe,
          trigger,
          budget,
        });
        attempts += 1;
        if (first === 'budget') {
          verification = 'budget_exhausted';
        } else if (first === 'not_reproduced') {
          verification = 'not_reproduced';
        } else {
          reproducible = true;
          verification = 'reproduced';
          let current = [...prefix];
          let changed = true;
          while (changed) {
            changed = false;
            for (let position = 0; position < current.length; position += 1) {
              const candidate = [...current.slice(0, position), ...current.slice(position + 1)];
              const result = await attemptReplay({
                config: input.config,
                context: input.context,
                prefix: candidate,
                probe,
                trigger,
                budget,
              });
              attempts += 1;
              if (result === 'reproduced') {
                current = candidate;
                changed = true;
                break;
              }
              if (result === 'budget') break;
            }
            if (budget.remaining <= 0) break;
          }
          minimizedSteps = current.map((action) => describeExplorerAction(action));
          if (probe) minimizedSteps.push(describeExplorerAction(probe));
        }
        input.onProgress?.(`复现验证 ${id}：${verification}（${attempts} 次重放）`);
      }
    }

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
      attempts,
      screenshot: cluster.screenshot ?? sourceStep?.screenshot ?? sourceStep?.beforeScreenshot,
      artifact: `bugs/${id}.json`,
      createdAt: nowIso(),
      fingerprint: bugFingerprint(input.config.project, input.config.type, finding),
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
    await writeJson(path.join(bugDir, `${id}.json`), {
      schema_version: 'eyeguard.bug/2',
      id: bug.id,
      fingerprint: bug.fingerprint,
      title: bug.title,
      severity: bug.severity,
      source: bug.source,
      type: bug.type,
      description: bug.description,
      state: bug.stateLabel,
      reproducible: bug.reproducible,
      verification: bug.verification,
      attempts: bug.attempts,
      original_steps: bug.originalSteps,
      minimized_steps: bug.minimizedSteps ?? [],
      evidence: {
        run_id: input.runId,
        screenshot: bug.screenshot ?? null,
        finding_id: finding.id,
        video_time_ms: bug.videoTimeMs ?? null,
        video_clip: null,
      },
      created_at: bug.createdAt,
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
          if (clip.bugIds.includes(bug.id)) bug.videoClip = clip.video;
        }
      }
      for (const bug of bugs) {
        if (!bug.videoClip) continue;
        const finding = findingsByBug.get(bug.id);
        if (!finding) continue;
        await writeJson(path.join(bugDir, `${bug.id}.json`), {
          schema_version: 'eyguard.bug/2',
          id: bug.id,
          fingerprint: bug.fingerprint,
          title: bug.title,
          severity: bug.severity,
          source: bug.source,
          type: bug.type,
          description: bug.description,
          state: bug.stateLabel,
          reproducible: bug.reproducible,
          verification: bug.verification,
          attempts: bug.attempts,
          original_steps: bug.originalSteps,
          minimized_steps: bug.minimizedSteps ?? [],
          evidence: {
            run_id: input.runId,
            screenshot: bug.screenshot ?? null,
            finding_id: finding.id,
            video_time_ms: bug.videoTimeMs ?? null,
            video_clip: bug.videoClip,
          },
          created_at: bug.createdAt,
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
