import { performance } from 'node:perf_hooks';
import { getDeps } from '../deps/index.js';
import path from 'node:path';
import { runProject } from '../run.js';
import type { Config, RunResult, Verdict } from '../types.js';
import { ensureSafeDir, nowIso, truncate } from '../util.js';
import { renderSoakHtml, renderSoakMarkdown } from './report.js';
import {
  SOAK_SCHEMA_VERSION,
  type SoakArtifacts,
  type SoakPlan,
  type SoakReport,
  type SoakRound,
  type SoakStats,
  type SoakStatus,
  type SoakStopReason,
  type SoakSummary,
} from './types.js';

export function emptySummary(): SoakSummary {
  return {
    totalRounds: 0,
    completedRuns: 0,
    pass: 0,
    needsReview: 0,
    blocked: 0,
    errors: 0,
    issues: 0,
    unpricedCalls: 0,
    costComplete: true,
    verdictChanges: 0,
    recoveredRuns: 0,
    maxNonPassStreak: 0,
  };
}

function stats(values: number[]): SoakStats | undefined {
  if (values.length === 0) return undefined;
  const sorted = [...values].sort((a, b) => a - b);
  const sum = sorted.reduce((total, value) => total + value, 0);
  return {
    min: sorted[0]!,
    avg: Math.round((sum / sorted.length) * 10) / 10,
    p95: sorted[Math.max(0, Math.ceil(sorted.length * 0.95) - 1)]!,
    max: sorted[sorted.length - 1]!,
  };
}

export function soakIssueCount(result: RunResult): number {
  return result.summary.deterministicFailures
    + result.summary.visionFailures
    + (result.summary.jointFailures ?? 0)
    + result.summary.apiRequestFailures
    + result.summary.cliFailures
    + result.summary.libraryFailures
    + result.summary.embeddedFailures
    + result.summary.embeddedHilFailures
    + result.summary.consoleErrors
    + result.summary.networkFailures
    + result.summary.uncompiled
    + result.summary.diffExceeded
    + result.summary.traversalFindings;
}

function rssMb(): number {
  return Math.round((process.memoryUsage().rss / 1024 / 1024) * 10) / 10;
}

function aggregate(rounds: SoakRound[]): SoakSummary {
  const summary = emptySummary();
  const completed = rounds.filter((round) => round.execution === 'completed');
  const durations = completed.map((round) => round.durationMs);
  const rssValues = completed.map((round) => round.runnerRssMb);
  const costs = completed.map((round) => round.costUsd).filter((value): value is number => value !== undefined);
  const p95Values = completed.map((round) => round.perfP95Ms).filter((value): value is number => value !== undefined);
  summary.totalRounds = rounds.length;
  summary.completedRuns = completed.length;
  summary.errors = rounds.length - completed.length;
  summary.issues = rounds.reduce((total, round) => total + round.issues, 0);
  summary.unpricedCalls = rounds.reduce((total, round) => total + round.unpricedCalls, 0);
  summary.costComplete = summary.unpricedCalls === 0;
  if (costs.length > 0) summary.costUsd = costs.reduce((total, value) => total + value, 0);
  summary.runDurationMs = stats(durations);
  summary.runnerRssMb = stats(rssValues);
  if (rssValues.length > 0) summary.runnerRssGrowthMb = Math.round((rssValues[rssValues.length - 1]! - rssValues[0]!) * 10) / 10;
  if (p95Values.length > 0) summary.perfP95MaxMs = Math.max(...p95Values);

  let previous: Verdict | undefined;
  let nonPassStreak = 0;
  for (const round of completed) {
    if (!round.verdict) continue;
    if (round.verdict === 'pass') summary.pass += 1;
    else if (round.verdict === 'needs_review') summary.needsReview += 1;
    else summary.blocked += 1;
    if (previous) {
      if (previous !== round.verdict) summary.verdictChanges += 1;
      if (previous !== 'pass' && round.verdict === 'pass') summary.recoveredRuns += 1;
    }
    nonPassStreak = round.verdict === 'pass' ? 0 : nonPassStreak + 1;
    summary.maxNonPassStreak = Math.max(summary.maxNonPassStreak, nonPassStreak);
    previous = round.verdict;
  }
  return summary;
}

function aggregateVerdict(summary: SoakSummary): Verdict | null {
  if (summary.blocked > 0 || summary.errors > 0) return 'blocked';
  if (summary.needsReview > 0) return 'needs_review';
  return summary.completedRuns > 0 ? 'pass' : null;
}

export function artifactsFor(config: Config, soakId: string): SoakArtifacts {
  const dir = path.resolve(config.configDir, '.eyeguard', 'soak', soakId);
  return {
    dir,
    json: path.join(dir, 'soak.json'),
    markdown: path.join(dir, 'soak.md'),
    html: path.join(dir, 'soak.html'),
  };
}

async function validateSoakDirectory(configDir: string, artifacts: SoakArtifacts): Promise<void> {
  const projectRoot = await getDeps().fs.realpath(path.resolve(configDir));
  const canonicalDir = await ensureSafeDir(projectRoot, path.relative(projectRoot, artifacts.dir));
  assertInside(projectRoot, canonicalDir);
}

async function atomicWrite(filePath: string, content: string): Promise<void> {
  const tempPath = `${filePath}.${getDeps().random.uuid()}.tmp`;
  try {
    await getDeps().fs.writeFile(tempPath, content, { encoding: 'utf8', flag: 'wx' });
    await getDeps().fs.rename(tempPath, filePath);
  } finally {
    await getDeps().fs.rm(tempPath, { force: true }).catch(() => undefined);
  }
}

export async function persist(
  configDir: string,
  report: SoakReport,
  startMark?: number,
  baseElapsedMs = 0,
): Promise<void> {
  report.summary = aggregate(report.rounds);
  report.verdict = aggregateVerdict(report.summary);
  // 时长与预算判定统一用单调时钟，避免虚拟机/NTP 墙钟偏差让「等待后未到预算、轮后却超预算」；
  // 分段续跑时把此前各段的已用时长 baseElapsedMs 叠加到本段单调时钟上。
  report.durationMs = Math.max(
    0,
    startMark === undefined
      ? Date.now() - Date.parse(report.startedAt)
      : baseElapsedMs + performance.now() - startMark,
  );
  await validateSoakDirectory(configDir, report.artifacts);
  await atomicWrite(report.artifacts.json, `${JSON.stringify(report, null, 2)}\n`);
  await atomicWrite(report.artifacts.markdown, renderSoakMarkdown(report));
  await atomicWrite(report.artifacts.html, renderSoakHtml(report));
}

export function wait(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const onAbort = (): void => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      resolve();
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

// 等到性能时钟的绝对目标点：定时器在锁存循环时间上仲裁，可能比 performance.now() 早亚毫秒返回，
// 这里以小步 await 兜底，保证返回时目标点已被越过，时长预检不再有竞态
export async function waitUntil(target: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return;
  const remaining = target - performance.now();
  if (remaining > 0) await wait(remaining, signal);
  while (!signal?.aborted && performance.now() < target) {
    await wait(1, signal);
  }
}

export async function executeRound(
  config: Config,
  plan: SoakPlan,
  index: number,
  onProgress?: (message: string) => void,
): Promise<SoakRound> {
  const startedAt = nowIso();
  const started = performance.now();
  onProgress?.(`开始第 ${index} 轮`);
  try {
    const { result, runDir } = await runProject(config, {
      sceneName: plan.scene ?? undefined,
      onProgress: (message) => onProgress?.(`#${index} ${message}`),
    });
    return {
      index,
      execution: 'completed',
      startedAt,
      finishedAt: nowIso(),
      durationMs: Math.max(0, performance.now() - started),
      runId: result.runId,
      verdict: result.verdict,
      sceneCount: result.summary.sceneCount,
      passedScenes: result.summary.passed,
      needsReviewScenes: result.summary.needsReview,
      blockedScenes: result.summary.blocked,
      issues: soakIssueCount(result),
      ...(result.cost.totalUsd !== undefined ? { costUsd: result.cost.totalUsd } : {}),
      unpricedCalls: result.cost.unpricedCalls,
      ...(result.summary.perfP95Ms !== undefined ? { perfP95Ms: result.summary.perfP95Ms } : {}),
      runnerRssMb: rssMb(),
      runDir,
      resultJson: path.join(runDir, result.artifacts.resultJson),
      reportMarkdown: path.join(runDir, result.artifacts.reportMd),
      reportHtml: path.join(runDir, result.artifacts.reportHtml),
    };
  } catch (error) {
    return {
      index,
      execution: 'error',
      startedAt,
      finishedAt: nowIso(),
      durationMs: Math.max(0, performance.now() - started),
      sceneCount: 0,
      passedScenes: 0,
      needsReviewScenes: 0,
      blockedScenes: 0,
      issues: 0,
      unpricedCalls: 0,
      runnerRssMb: rssMb(),
      error: truncate((error as Error)?.message ?? String(error), 1000),
    };
  }
}

export function finish(report: SoakReport, status: SoakStatus, stopReason: SoakStopReason, error?: string): void {
  report.status = status;
  report.stopReason = stopReason;
  report.endedAt = nowIso();
  if (error) report.error = error;
}

function assertInside(root: string, target: string): void {
  const relative = path.relative(root, target);
  if (relative === '' || relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new Error('soak 报告路径越出项目目录');
  }
}

export async function loadSoakReport(configDir: string, soakId: string): Promise<SoakReport> {
  if (!soakId || soakId === '.' || soakId === '..' || /[\\/\0]/.test(soakId)) {
    throw new Error('无效的 soak 编号');
  }
  const root = path.resolve(configDir, '.eyeguard', 'soak');
  const dir = path.resolve(root, soakId);
  assertInside(root, dir);
  const jsonPath = path.join(dir, 'soak.json');
  assertInside(root, jsonPath);
  let canonicalProject: string;
  let canonicalRoot: string;
  let canonicalDir: string;
  let canonicalFile: string;
  try {
    canonicalProject = await getDeps().fs.realpath(path.resolve(configDir));
    canonicalRoot = await getDeps().fs.realpath(root);
  } catch {
    throw new Error(`找不到 soak 报告：${soakId}`);
  }
  assertInside(canonicalProject, canonicalRoot);
  try {
    canonicalDir = await getDeps().fs.realpath(dir);
    canonicalFile = await getDeps().fs.realpath(jsonPath);
  } catch {
    throw new Error(`找不到 soak 报告：${soakId}`);
  }
  assertInside(canonicalRoot, canonicalDir);
  assertInside(canonicalDir, canonicalFile);
  let parsed: unknown;
  try {
    parsed = JSON.parse(await getDeps().fs.readFile(canonicalFile, 'utf8'));
  } catch {
    throw new Error(`soak 报告损坏：${soakId}`);
  }
  if (!parsed || typeof parsed !== 'object') throw new Error(`soak 报告格式错误：${soakId}`);
  const report = parsed as Partial<SoakReport>;
  if (report.schemaVersion !== SOAK_SCHEMA_VERSION || !Array.isArray(report.rounds)
    || !report.summary || !report.plan || !report.artifacts) {
    throw new Error(`soak 报告格式错误：${soakId}`);
  }
  return report as SoakReport;
}
