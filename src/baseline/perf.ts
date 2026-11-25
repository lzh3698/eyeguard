import { appendFile, copyFile, mkdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type {
  Config,
  PerfBaselineComparison,
  PerfBaselineEntry,
  PerfBaselineMetrics,
  PerfLoadRecord,
} from '../types.js';
import { ensureDir, fileExists, readJson, relativeTo, safeSegment, writeJson } from '../util.js';
import { readRunResult } from './run-store.js';

const ERROR_RATE_DELTA_FLOOR = 0.001;

export interface InstallPerfBaselineOptions {
  scene: string;
  load: string;
  metrics: PerfBaselineMetrics;
  isolated: boolean;
  tolerancePct: number;
  runId: string;
  approvedBy?: string;
  forced?: boolean;
}

export interface InstallPerfBaselineResult {
  entry: PerfBaselineEntry;
  path: string;
  archivedTo?: string;
  approvalsLog: string;
}

export interface ApprovePerfBaselineResult extends InstallPerfBaselineResult {
  scene: string;
  load: string;
}

export function perfBaselineRoot(config: Config): string {
  return path.resolve(config.configDir, '.eyeguard', 'perf-baselines');
}

export function perfBaselineDir(config: Config, scene: string): string {
  return path.join(perfBaselineRoot(config), safeSegment(config.project), safeSegment(scene));
}

export function perfBaselinePath(config: Config, scene: string, load: string): string {
  return path.join(perfBaselineDir(config, scene), `${safeSegment(load)}.json`);
}

export function perfBaselineApprovalsPath(config: Config): string {
  return path.join(perfBaselineRoot(config), 'approvals.jsonl');
}

function timestampForFile(): string {
  return new Date().toISOString().replace(/[:.]/g, '-');
}

function isMetrics(value: unknown): value is PerfBaselineMetrics {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const obj = value as Record<string, unknown>;
  return ['avgMs', 'p95Ms', 'p99Ms', 'errorRate', 'rps'].every((key) => {
    const metric = obj[key];
    return typeof metric === 'number' && Number.isFinite(metric);
  });
}

export function metricsFromLoad(load: PerfLoadRecord): PerfBaselineMetrics {
  return {
    avgMs: load.avgMs,
    p95Ms: load.p95Ms,
    p99Ms: load.p99Ms,
    errorRate: load.errorRate,
    rps: load.rps,
  };
}

export async function readPerfBaseline(
  config: Config,
  scene: string,
  load: string,
): Promise<PerfBaselineEntry | null> {
  const filePath = perfBaselinePath(config, scene, load);
  if (!(await fileExists(filePath))) return null;
  try {
    const entry = await readJson<PerfBaselineEntry>(filePath);
    if (entry.schema !== 'eyguard.perf-baseline/1') return null;
    if (typeof entry.isolated !== 'boolean' || typeof entry.tolerancePct !== 'number') return null;
    if (!isMetrics(entry.metrics)) return null;
    return entry;
  } catch {
    return null;
  }
}

export async function installPerfBaseline(
  config: Config,
  options: InstallPerfBaselineOptions,
): Promise<InstallPerfBaselineResult> {
  const dir = perfBaselineDir(config, options.scene);
  const target = perfBaselinePath(config, options.scene, options.load);
  await ensureDir(dir);

  let archivedTo: string | undefined;
  if (await fileExists(target)) {
    const historyDir = path.join(dir, 'history');
    await mkdir(historyDir, { recursive: true });
    const archive = path.join(historyDir, `${timestampForFile()}.json`);
    try {
      await copyFile(target, archive);
      archivedTo = archive;
    } catch {
      archivedTo = undefined;
    }
  }

  const entry: PerfBaselineEntry = {
    schema: 'eyguard.perf-baseline/1',
    project: config.project,
    scene: options.scene,
    load: options.load,
    approvedAt: new Date().toISOString(),
    approvedBy: options.approvedBy ?? (os.userInfo().username || 'unknown'),
    runId: options.runId,
    isolated: options.isolated,
    tolerancePct: options.tolerancePct,
    metrics: options.metrics,
  };
  await writeJson(target, entry);

  const approvalsLog = perfBaselineApprovalsPath(config);
  await ensureDir(path.dirname(approvalsLog));
  await appendFile(
    approvalsLog,
    `${JSON.stringify({
      action: 'approve',
      ...entry,
      ...(archivedTo ? { archived_to: relativeTo(config.configDir, archivedTo) } : {}),
      ...(options.forced ? { forced: true } : {}),
    })}\n`,
    'utf8',
  );

  return { entry, path: target, archivedTo, approvalsLog };
}

export async function approvePerfBaseline(input: {
  config: Config;
  runId: string;
  scene: string;
  load?: string;
  force?: boolean;
  approvedBy?: string;
}): Promise<ApprovePerfBaselineResult> {
  const { config, runId, scene } = input;
  if (config.type !== 'perf') {
    throw new Error(`当前配置类型为 ${config.type}，只有 perf 项目可以批准性能基线`);
  }
  const { result } = await readRunResult(config, runId);
  if (result.project !== config.project) {
    throw new Error(`运行 ${runId} 属于项目「${result.project}」，与当前配置项目「${config.project}」不一致`);
  }
  const sceneResult = result.scenes.find((item) => item.name === scene);
  if (!sceneResult) throw new Error(`运行 ${runId} 找不到场景「${scene}」`);
  const loads = sceneResult.perfLoads ?? [];
  if (loads.length === 0) {
    throw new Error(`场景「${scene}」没有性能压测记录，不能批准性能基线`);
  }
  const load = input.load
    ? loads.find((item) => item.name === input.load)
    : loads.length === 1 ? loads[0] : undefined;
  if (!load) {
    const names = loads.map((item) => item.name).join('、');
    throw new Error(
      input.load
        ? `场景「${scene}」找不到压测「${input.load}」（可用：${names}）`
        : `场景「${scene}」有多个压测（${names}），请指定要批准的压测名称`,
    );
  }
  if (sceneResult.verdict === 'blocked' && !input.force) {
    throw new Error(`场景「${scene}」结论为阻断，默认拒绝批准性能基线；如确认数据可信可加 --force`);
  }
  const installed = await installPerfBaseline(config, {
    scene,
    load: load.name,
    metrics: metricsFromLoad(load),
    isolated: config.perf.isolated,
    tolerancePct: config.perf.baseline.tolerancePct,
    runId,
    approvedBy: input.approvedBy,
    forced: input.force === true,
  });
  return { ...installed, scene, load: load.name };
}

function deltaPct(current: number, baseline: number): number | undefined {
  if (!Number.isFinite(current) || !Number.isFinite(baseline) || baseline <= 0) return undefined;
  return Number((((current - baseline) / baseline) * 100).toFixed(1));
}

export function comparePerfBaseline(
  config: Config,
  scene: string,
  load: PerfLoadRecord,
  entry: PerfBaselineEntry | null,
): PerfBaselineComparison {
  const tolerancePct = config.perf.baseline.tolerancePct;
  const minDeltaMs = config.perf.baseline.minDeltaMs;
  const current = metricsFromLoad(load);
  const base: PerfBaselineComparison = {
    status: 'missing',
    load: load.name,
    tolerancePct,
    minDeltaMs,
    current,
    currentIsolated: config.perf.isolated,
    regressions: [],
  };
  if (!entry) return base;

  const deltas = {
    p95Pct: deltaPct(current.p95Ms, entry.metrics.p95Ms),
    p99Pct: deltaPct(current.p99Ms, entry.metrics.p99Ms),
    errorRateDelta: Number((current.errorRate - entry.metrics.errorRate).toFixed(6)),
  };
  const regressions: string[] = [];
  const beyond = (value: number, baseline: number): boolean =>
    value > baseline * (1 + tolerancePct / 100)
    && value - baseline >= minDeltaMs;
  if (beyond(current.p95Ms, entry.metrics.p95Ms)) {
    regressions.push(
      `p95 ${entry.metrics.p95Ms}ms → ${current.p95Ms}ms（+${deltas.p95Pct ?? '?'}%，容差 ${tolerancePct}%）`,
    );
  }
  if (beyond(current.p99Ms, entry.metrics.p99Ms)) {
    regressions.push(
      `p99 ${entry.metrics.p99Ms}ms → ${current.p99Ms}ms（+${deltas.p99Pct ?? '?'}%，容差 ${tolerancePct}%）`,
    );
  }
  if (current.errorRate - entry.metrics.errorRate > Math.max(ERROR_RATE_DELTA_FLOOR, 0)) {
    regressions.push(
      `错误率 ${(entry.metrics.errorRate * 100).toFixed(2)}% → ${(current.errorRate * 100).toFixed(2)}%`,
    );
  }

  return {
    ...base,
    status: entry.isolated !== config.perf.isolated
      ? 'environment_mismatch'
      : regressions.length > 0 ? 'regressed' : 'matched',
    baseline: entry.metrics,
    approvedAt: entry.approvedAt,
    approvedBy: entry.approvedBy,
    runId: entry.runId,
    baselineIsolated: entry.isolated,
    regressions,
    deltas,
    artifact: relativeTo(config.configDir, perfBaselinePath(config, scene, load.name)),
  };
}
