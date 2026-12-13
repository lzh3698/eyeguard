import { performance } from 'node:perf_hooks';
import { getDeps } from '../deps/index.js';
import path from 'node:path';
import { runProject } from '../run.js';
import type { Config, RunResult, Verdict } from '../types.js';
import { ensureSafeDir, makeRunId, nowIso, readJson, truncate } from '../util.js';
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

const MAX_SOAK_RUNS = 100000;
const MAX_SOAK_DURATION_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_SOAK_INTERVAL_MS = 24 * 60 * 60 * 1000;

export interface SoakOptions {
  maxRuns?: number;
  durationMs?: number;
  intervalMs?: number;
  stopOnVerdict?: 'needs_review' | 'block';
  scene?: string;
  signal?: AbortSignal;
  onProgress?: (message: string) => void;
}

export function parseSoakDuration(input: string): number {
  const match = /^(\d+(?:\.\d+)?)\s*(ms|s|m|h|d)?$/i.exec(input.trim());
  if (!match) throw new Error(`无效的 soak 时长：${input}（示例：30s、10m、2h、1d、250ms）`);
  const value = Number(match[1]);
  const unit = (match[2] ?? 'm').toLowerCase();
  const multiplier = unit === 'ms' ? 1 : unit === 's' ? 1000 : unit === 'm' ? 60000 : unit === 'h' ? 3600000 : 86400000;
  const durationMs = Math.round(value * multiplier);
  if (!Number.isSafeInteger(durationMs) || durationMs < 1 || durationMs > MAX_SOAK_DURATION_MS) {
    throw new Error(`soak 时长必须在 1ms～30 天之间：${input}`);
  }
  return durationMs;
}

export function parseSoakRunCount(input: string): number {
  const value = Number(input);
  if (!Number.isSafeInteger(value) || value < 1 || value > MAX_SOAK_RUNS) {
    throw new Error(`--runs 必须是 1～${MAX_SOAK_RUNS} 的整数`);
  }
  return value;
}

export function parseSoakInterval(input: string): number {
  const match = /^(\d+(?:\.\d+)?)\s*(ms|s|m|h|d)?$/i.exec(input.trim());
  if (!match) throw new Error(`无效的 soak 间隔：${input}（示例：0、5s、1m、1d）`);
  const value = Number(match[1]);
  const unit = (match[2] ?? 's').toLowerCase();
  const multiplier = unit === 'ms' ? 1 : unit === 's' ? 1000 : unit === 'm' ? 60000 : unit === 'h' ? 3600000 : 86400000;
  const intervalMs = Math.round(value * multiplier);
  if (!Number.isSafeInteger(intervalMs) || intervalMs < 0 || intervalMs > MAX_SOAK_INTERVAL_MS) {
    throw new Error(`soak 间隔必须在 0～24 小时之间：${input}`);
  }
  return intervalMs;
}

function normalizePlan(config: Config, options: SoakOptions): SoakPlan {
  const maxRuns = options.maxRuns ?? null;
  const durationMs = options.durationMs ?? null;
  const intervalMs = options.intervalMs ?? 0;
  if (maxRuns === null && durationMs === null) {
    throw new Error('soak 至少需要 --runs 或 --duration 中的一个上限');
  }
  if (maxRuns !== null && (!Number.isSafeInteger(maxRuns) || maxRuns < 1 || maxRuns > MAX_SOAK_RUNS)) {
    throw new Error(`maxRuns 必须是 1～${MAX_SOAK_RUNS} 的整数`);
  }
  if (durationMs !== null && (!Number.isSafeInteger(durationMs) || durationMs < 1 || durationMs > MAX_SOAK_DURATION_MS)) {
    throw new Error(`durationMs 必须在 1～${MAX_SOAK_DURATION_MS} 之间`);
  }
  if (!Number.isSafeInteger(intervalMs) || intervalMs < 0 || intervalMs > MAX_SOAK_INTERVAL_MS) {
    throw new Error(`intervalMs 必须在 0～${MAX_SOAK_INTERVAL_MS} 之间`);
  }
  if (options.stopOnVerdict !== undefined && options.stopOnVerdict !== 'needs_review' && options.stopOnVerdict !== 'block') {
    throw new Error('stopOnVerdict 只支持 needs_review 或 block');
  }
  return {
    maxRuns,
    durationMs,
    intervalMs,
    stopOnVerdict: options.stopOnVerdict ?? null,
    scene: options.scene ?? null,
    lifecycle: config.startCommand ? 'per_run' : 'external',
    baselinePolicy: 'candidate_only',
  };
}

function emptySummary(): SoakSummary {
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

function artifactsFor(config: Config, soakId: string): SoakArtifacts {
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

async function persist(configDir: string, report: SoakReport, startMark?: number): Promise<void> {
  report.summary = aggregate(report.rounds);
  report.verdict = aggregateVerdict(report.summary);
  // 时长与预算判定统一用单调时钟，避免虚拟机/NTP 墙钟偏差让「等待后未到预算、轮后却超预算」
  report.durationMs = Math.max(0, startMark === undefined ? Date.now() - Date.parse(report.startedAt) : performance.now() - startMark);
  await validateSoakDirectory(configDir, report.artifacts);
  await atomicWrite(report.artifacts.json, `${JSON.stringify(report, null, 2)}\n`);
  await atomicWrite(report.artifacts.markdown, renderSoakMarkdown(report));
  await atomicWrite(report.artifacts.html, renderSoakHtml(report));
}

function wait(ms: number, signal?: AbortSignal): Promise<void> {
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
async function waitUntil(target: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return;
  const remaining = target - performance.now();
  if (remaining > 0) await wait(remaining, signal);
  while (!signal?.aborted && performance.now() < target) {
    await wait(1, signal);
  }
}

async function executeRound(config: Config, plan: SoakPlan, index: number, onProgress?: (message: string) => void): Promise<SoakRound> {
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

function finish(report: SoakReport, status: SoakStatus, stopReason: SoakStopReason, error?: string): void {
  report.status = status;
  report.stopReason = stopReason;
  report.endedAt = nowIso();
  if (error) report.error = error;
}

export async function runSoak(config: Config, options: SoakOptions = {}): Promise<SoakReport> {
  const plan = normalizePlan(config, options);
  const runConfig: Config = {
    ...config,
    baseline: { ...config.baseline, requireApproval: true },
  };
  const soakId = `soak-${makeRunId(config.project)}`;
  const startedAt = nowIso();
  const report: SoakReport = {
    schemaVersion: SOAK_SCHEMA_VERSION,
    soakId,
    project: config.project,
    type: config.type,
    configPath: config.configPath,
    status: 'running',
    verdict: null,
    startedAt,
    durationMs: 0,
    plan,
    summary: emptySummary(),
    rounds: [],
    artifacts: artifactsFor(config, soakId),
  };
  const startMark = performance.now();
  await persist(config.configDir, report);

  try {
    while (true) {
      if (options.signal?.aborted) {
        finish(report, 'interrupted', 'signal');
        break;
      }
      const elapsed = performance.now() - startMark;
      if (report.rounds.length > 0 && plan.maxRuns !== null && report.rounds.length >= plan.maxRuns) {
        finish(report, 'completed', 'max_runs');
        break;
      }
      if (report.rounds.length > 0 && plan.durationMs !== null && elapsed >= plan.durationMs) {
        finish(report, 'completed', 'duration');
        break;
      }

      const round = await executeRound(runConfig, plan, report.rounds.length + 1, options.onProgress);
      report.rounds.push(round);
      await persist(config.configDir, report, startMark);
      options.onProgress?.(`第 ${round.index} 轮完成：${round.verdict ?? '执行异常'} · 已写入 soak.json`);

      if (round.execution === 'error') {
        finish(report, 'failed', 'run_error', round.error);
        break;
      }
      const elapsedAfterRun = performance.now() - startMark;
      if (plan.maxRuns !== null && report.rounds.length >= plan.maxRuns) {
        finish(report, 'completed', 'max_runs');
        break;
      }
      if (plan.durationMs !== null && elapsedAfterRun >= plan.durationMs) {
        finish(
          report,
          'stopped',
          'duration',
          `时间预算 ${plan.durationMs}ms 已在当前轮执行期间耗尽；本轮完成后停止，实际总耗时 ${Math.round(elapsedAfterRun)}ms`,
        );
        break;
      }
      if (plan.stopOnVerdict && round.verdict !== 'pass'
        && (plan.stopOnVerdict === 'needs_review' || round.verdict === 'blocked')) {
        finish(report, 'stopped', 'stop_on_verdict');
        break;
      }
      if (options.signal?.aborted) {
        finish(report, 'interrupted', 'signal');
        break;
      }
      if (plan.durationMs !== null) {
        await waitUntil(Math.min(startMark + plan.durationMs, performance.now() + plan.intervalMs), options.signal);
      } else {
        await wait(plan.intervalMs, options.signal);
      }
    }
  } catch (error) {
    finish(report, 'failed', 'internal_error', truncate((error as Error)?.message ?? String(error), 1000));
  } finally {
    if (report.status === 'running') finish(report, 'failed', 'internal_error', 'soak 编排意外退出');
    await persist(config.configDir, report, startMark);
  }
  return report;
}

export function soakExitCode(report: SoakReport): 0 | 1 | 2 {
  if (report.status !== 'completed') return 2;
  if (report.verdict === 'blocked' || report.summary.errors > 0) return 2;
  if (report.verdict === 'needs_review') return 1;
  return 0;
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
