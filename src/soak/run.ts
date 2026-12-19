import { performance } from 'node:perf_hooks';
import type { Config } from '../types.js';
import { makeRunId, nowIso, truncate } from '../util.js';
import {
  artifactsFor,
  emptySummary,
  executeRound,
  finish,
  loadSoakReport,
  persist,
  wait,
  waitUntil,
} from './engine.js';
import {
  SOAK_SCHEMA_VERSION,
  type SoakPlan,
  type SoakReport,
  type SoakRound,
} from './types.js';

export { loadSoakReport, soakIssueCount } from './engine.js';

const MAX_SOAK_RUNS = 100000;
const MAX_SOAK_DURATION_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_SOAK_INTERVAL_MS = 24 * 60 * 60 * 1000;

export interface SoakOptions {
  maxRuns?: number;
  durationMs?: number;
  intervalMs?: number;
  stopOnVerdict?: 'needs_review' | 'block';
  scene?: string;
  /** 续跑既有 soak（沿用原 soakId、计划与轮次，只追加新轮次） */
  resumeSoakId?: string;
  /** 本进程最多运行的时长（分段续跑用；到时以 paused/segment 干净退出） */
  segmentMs?: number;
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

function validateSegment(segmentMs: number | undefined): number | null {
  if (segmentMs === undefined) return null;
  if (!Number.isSafeInteger(segmentMs) || segmentMs < 1 || segmentMs > MAX_SOAK_DURATION_MS) {
    throw new Error(`segmentMs 必须在 1～${MAX_SOAK_DURATION_MS} 之间`);
  }
  return segmentMs;
}

function validateResumePlan(plan: SoakPlan, options: SoakOptions): void {
  const mismatches: string[] = [];
  if (options.maxRuns !== undefined && options.maxRuns !== plan.maxRuns) mismatches.push('--runs');
  if (options.durationMs !== undefined && options.durationMs !== plan.durationMs) mismatches.push('--duration');
  if (options.intervalMs !== undefined && options.intervalMs !== plan.intervalMs) mismatches.push('--interval');
  if (options.stopOnVerdict !== undefined && options.stopOnVerdict !== plan.stopOnVerdict) mismatches.push('--stop-on');
  if (options.scene !== undefined && options.scene !== plan.scene) mismatches.push('--scene');
  if (mismatches.length > 0) {
    throw new Error(`续跑沿用原计划，不能修改 ${mismatches.join(' / ')}；请新建 soak 或传入相同值`);
  }
}

function shouldStopOnVerdict(plan: SoakPlan, round: SoakRound | undefined): boolean {
  return Boolean(plan.stopOnVerdict && round?.verdict !== undefined && round.verdict !== 'pass'
    && (plan.stopOnVerdict === 'needs_review' || round.verdict === 'blocked'));
}

export async function runSoak(config: Config, options: SoakOptions = {}): Promise<SoakReport> {
  const segmentMs = validateSegment(options.segmentMs);
  const runConfig: Config = {
    ...config,
    baseline: { ...config.baseline, requireApproval: true },
  };
  let report: SoakReport;
  let baseElapsedMs = 0;
  const resumed = options.resumeSoakId !== undefined;
  if (resumed) {
    report = await loadSoakReport(config.configDir, options.resumeSoakId!);
    if (report.project !== config.project) {
      throw new Error(`浸泡报告项目为「${report.project}」，与当前项目「${config.project}」不一致`);
    }
    if (report.status !== 'running' && report.status !== 'interrupted' && report.status !== 'paused') {
      throw new Error(`浸泡 ${report.soakId} 状态为 ${report.status}，不能续跑`);
    }
    validateResumePlan(report.plan, options);
    baseElapsedMs = Math.max(0, report.durationMs);
    report.status = 'running';
    delete report.stopReason;
    delete report.endedAt;
    delete report.error;
  } else {
    const plan = normalizePlan(config, options);
    const soakId = `soak-${makeRunId(config.project)}`;
    const startedAt = nowIso();
    report = {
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
  }
  const plan = report.plan;
  const startMark = performance.now();
  const elapsedNow = (): number => baseElapsedMs + (performance.now() - startMark);
  let roundsThisSegment = 0;
  await persist(config.configDir, report, startMark, baseElapsedMs);

  try {
    if (resumed && report.rounds.length > 0
      && shouldStopOnVerdict(plan, report.rounds[report.rounds.length - 1])) {
      finish(report, 'stopped', 'stop_on_verdict');
    }
    while (report.status === 'running') {
      if (options.signal?.aborted) {
        finish(report, 'interrupted', 'signal');
        break;
      }
      const elapsed = elapsedNow();
      if (report.rounds.length > 0 && plan.maxRuns !== null && report.rounds.length >= plan.maxRuns) {
        finish(report, 'completed', 'max_runs');
        break;
      }
      if (report.rounds.length > 0 && plan.durationMs !== null && elapsed >= plan.durationMs) {
        finish(report, 'completed', 'duration');
        break;
      }
      if (segmentMs !== null && roundsThisSegment > 0 && performance.now() - startMark >= segmentMs) {
        finish(report, 'paused', 'segment');
        break;
      }

      const round = await executeRound(runConfig, plan, report.rounds.length + 1, options.onProgress);
      roundsThisSegment += 1;
      report.rounds.push(round);
      await persist(config.configDir, report, startMark, baseElapsedMs);
      options.onProgress?.(`第 ${round.index} 轮完成：${round.verdict ?? '执行异常'} · 已写入 soak.json`);

      if (round.execution === 'error') {
        finish(report, 'failed', 'run_error', round.error);
        break;
      }
      const elapsedAfterRun = elapsedNow();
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
      if (shouldStopOnVerdict(plan, round)) {
        finish(report, 'stopped', 'stop_on_verdict');
        break;
      }
      if (options.signal?.aborted) {
        finish(report, 'interrupted', 'signal');
        break;
      }
      if (segmentMs !== null && performance.now() - startMark >= segmentMs) {
        finish(report, 'paused', 'segment');
        break;
      }
      const segmentTarget = segmentMs === null ? Number.POSITIVE_INFINITY : startMark + segmentMs;
      if (plan.durationMs !== null) {
        const durationTarget = startMark + Math.max(0, plan.durationMs - baseElapsedMs);
        await waitUntil(
          Math.min(durationTarget, performance.now() + plan.intervalMs, segmentTarget),
          options.signal,
        );
      } else {
        const intervalTarget = Math.min(performance.now() + plan.intervalMs, segmentTarget);
        await wait(Math.max(0, intervalTarget - performance.now()), options.signal);
      }
    }
  } catch (error) {
    finish(report, 'failed', 'internal_error', truncate((error as Error)?.message ?? String(error), 1000));
  } finally {
    if (report.status === 'running') finish(report, 'failed', 'internal_error', 'soak 编排意外退出');
    await persist(config.configDir, report, startMark, baseElapsedMs);
  }
  return report;
}

export function soakExitCode(report: SoakReport): 0 | 1 | 2 {
  if (report.status === 'paused') return 0;
  if (report.status !== 'completed') return 2;
  if (report.verdict === 'blocked' || report.summary.errors > 0) return 2;
  if (report.verdict === 'needs_review') return 1;
  return 0;
}
