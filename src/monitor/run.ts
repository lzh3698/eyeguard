import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { runProject } from '../run.js';
import type { Config, Verdict } from '../types.js';
import {
  createRunDirectory,
  nowIso,
  readJson,
  relativeTo,
  truncate,
  writeJson,
} from '../util.js';
import {
  MONITOR_REGRESSION_SCHEMA_VERSION,
  MONITOR_SCHEMA_VERSION,
  type MonitorAlert,
  type MonitorAlertSeverity,
  type MonitorRegressionFile,
  type MonitorRegressionSeed,
  type MonitorReport,
  type MonitorRound,
  type MonitorSummary,
} from './types.js';
import { renderMonitorMarkdown } from './report.js';

export const MONITOR_BOUNDARY = '运行时监控只能证明被采样时刻、目标环境与本次配置覆盖范围内没有出现已声明缺陷；预发通过 ≠ 生产无问题，采样间隔外的瞬时缺陷、生产数据差异、第三方依赖与未知漏洞仍需人工与专门手段处理。';

export interface MonitorOptions {
  target?: string;
  maxRuns?: number;
  intervalMs?: number;
  alertOn?: MonitorAlertSeverity[];
  sloP95Ms?: number;
  webhook?: string;
  scene?: string;
  writeRegressionSeeds?: boolean;
  signal?: AbortSignal;
  onProgress?: (message: string) => void;
}

function normalizeUrl(input: string, label: string): string {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    throw new Error(`${label}必须是合法的 http/https URL`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(`${label}只支持 http/https`);
  }
  return url.toString();
}

export function parseMonitorAlertOn(input: string): MonitorAlertSeverity[] {
  const items = input.split(',').map((item) => item.trim()).filter((item) => item.length > 0);
  if (items.length === 0) throw new Error('--alert-on 不能为空；可用 needs_review,blocked 或 none');
  if (items.length === 1 && items[0] === 'none') return [];
  const out: MonitorAlertSeverity[] = [];
  for (const item of items) {
    if (item !== 'needs_review' && item !== 'blocked') {
      throw new Error('--alert-on 只支持 needs_review、blocked 或 none');
    }
    if (!out.includes(item)) out.push(item);
  }
  return out;
}

function emptySummary(): MonitorSummary {
  return {
    runs: 0,
    pass: 0,
    needsReview: 0,
    blocked: 0,
    errors: 0,
    alerts: 0,
    deliveredAlerts: 0,
    deliveryFailures: 0,
    consecutiveAlerts: 0,
    sloBreaches: 0,
    lastVerdict: null,
    regressionScenes: 0,
  };
}

function worstVerdict(rounds: MonitorRound[]): Verdict | null {
  let result: Verdict | null = null;
  for (const round of rounds) {
    if (round.execution === 'error') return 'blocked';
    if (round.verdict === 'blocked') return 'blocked';
    if (round.verdict === 'needs_review') result = 'needs_review';
    else if (round.verdict === 'pass' && result === null) result = 'pass';
  }
  return result;
}

function failedScenes(result: Awaited<ReturnType<typeof runProject>>['result']): MonitorRegressionSeed[] {
  const at = nowIso();
  const runId = result.runId;
  const seeds: MonitorRegressionSeed[] = [];
  for (const scene of result.scenes) {
    if (scene.verdict === 'pass') continue;
    seeds.push({
      scene: scene.name,
      verdict: scene.verdict,
      reasons: scene.reasons.slice(0, 5),
      firstSeenAt: at,
      lastSeenAt: at,
      occurrences: 1,
      lastRunId: runId,
      monitorIds: [],
    });
  }
  return seeds;
}

function isRegressionSeed(value: unknown): value is MonitorRegressionSeed {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const seed = value as Record<string, unknown>;
  return typeof seed.scene === 'string'
    && (seed.verdict === 'pass' || seed.verdict === 'needs_review' || seed.verdict === 'blocked')
    && Array.isArray(seed.reasons)
    && seed.reasons.every((reason) => typeof reason === 'string')
    && typeof seed.firstSeenAt === 'string'
    && typeof seed.lastSeenAt === 'string'
    && typeof seed.occurrences === 'number' && Number.isFinite(seed.occurrences)
    && typeof seed.lastRunId === 'string'
    && Array.isArray(seed.monitorIds)
    && seed.monitorIds.every((id) => typeof id === 'string');
}

async function readRegressionSeeds(file: string): Promise<MonitorRegressionFile | null> {
  try {
    const data = await readJson<MonitorRegressionFile>(file);
    if (data.schema !== MONITOR_REGRESSION_SCHEMA_VERSION || !Array.isArray(data.seeds)) return null;
    // 旧版本或手工编辑可能留下字段缺失的种子；过滤掉畸形条目，避免后续展开 monitorIds 时抛异常。
    return { ...data, seeds: data.seeds.filter(isRegressionSeed) };
  } catch {
    return null;
  }
}

export function mergeRegressionSeeds(
  existing: MonitorRegressionFile | null,
  current: MonitorRegressionSeed[],
  monitorId: string,
  at: string,
): MonitorRegressionSeed[] {
  const merged = new Map<string, MonitorRegressionSeed>();
  for (const seed of existing?.seeds ?? []) merged.set(seed.scene, { ...seed, monitorIds: [...seed.monitorIds] });
  for (const seed of current) {
    // 本次监控内同一场景可能连续失败多轮，seed.occurrences 才是本次要累加的增量；
    // 不能再按「每次持久化 +1」计，否则中断重试或 final 兜底持久化会把次数翻倍。
    const delta = Math.max(1, Math.round(seed.occurrences));
    const previous = merged.get(seed.scene);
    if (!previous) {
      merged.set(seed.scene, { ...seed, occurrences: delta, monitorIds: [monitorId] });
      continue;
    }
    merged.set(seed.scene, {
      ...previous,
      verdict: seed.verdict,
      reasons: seed.reasons,
      firstSeenAt: previous.firstSeenAt,
      lastSeenAt: at,
      occurrences: previous.occurrences + delta,
      lastRunId: seed.lastRunId,
      monitorIds: previous.monitorIds.includes(monitorId)
        ? previous.monitorIds
        : [...previous.monitorIds, monitorId].slice(-10),
    });
  }
  return [...merged.values()];
}

async function deliverWebhook(
  webhook: string,
  payload: unknown,
): Promise<{ delivered: 'ok' | 'failed'; error?: string }> {
  try {
    const response = await fetch(webhook, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      return { delivered: 'failed', error: `HTTP ${response.status}` };
    }
    // 监控可能连续发送很多轮，必须消费/释放响应体，避免连接一直挂起到 GC。
    await response.body?.cancel().catch(() => undefined);
    return { delivered: 'ok' };
  } catch (error) {
    return { delivered: 'failed', error: truncate((error as Error)?.message ?? String(error), 300) };
  }
}

function summarize(report: MonitorReport, alertOn: MonitorAlertSeverity[]): void {
  const summary = emptySummary();
  summary.runs = report.rounds.length;
  for (const round of report.rounds) {
    if (round.execution === 'error') summary.errors += 1;
    else if (round.verdict === 'pass') summary.pass += 1;
    else if (round.verdict === 'needs_review') summary.needsReview += 1;
    else if (round.verdict === 'blocked') summary.blocked += 1;
  }
  summary.alerts = report.alerts.length;
  summary.deliveredAlerts = report.alerts.filter((item) => item.delivered === 'ok').length;
  summary.deliveryFailures = report.alerts.filter((item) => item.delivered === 'failed').length;
  summary.sloBreaches = report.alerts.filter((item) => item.kind === 'slo').length;
  summary.regressionScenes = report.regressionSeeds.length;
  let streak = 0;
  for (const round of report.rounds) {
    const alerting = round.execution === 'error'
      || (round.verdict !== undefined && round.verdict !== null && alertOn.includes(round.verdict as MonitorAlertSeverity));
    if (alerting) {
      streak += 1;
      summary.consecutiveAlerts = Math.max(summary.consecutiveAlerts, streak);
    } else {
      streak = 0;
    }
  }
  const last = report.rounds[report.rounds.length - 1];
  summary.lastVerdict = last?.verdict ?? null;
  report.summary = summary;
}

async function persist(
  config: Config,
  report: MonitorReport,
  alerts: MonitorAlert[],
  regressionSeeds: MonitorRegressionSeed[],
  writeRegressionSeeds: boolean,
  monitorId: string,
  alertOn: MonitorAlertSeverity[],
  mergeSeeds: boolean,
): Promise<void> {
  const at = nowIso();
  report.alerts = alerts;
  report.regressionSeeds = regressionSeeds;
  // 逐轮持久化只刷新报告，回归种子只在本次监控结束时统一并入项目文件一次；
  // 否则最后一轮会在循环内和 finally 各写一次，导致出现次数被重复累加。
  if (mergeSeeds && writeRegressionSeeds && regressionSeeds.length > 0) {
    const regressionPath = path.join(config.configDir, '.eyguard', 'monitor', 'regression-seeds.json');
    const existing = await readRegressionSeeds(regressionPath);
    const merged = mergeRegressionSeeds(existing, regressionSeeds, monitorId, at);
    await writeJson(regressionPath, {
      schema: MONITOR_REGRESSION_SCHEMA_VERSION,
      updatedAt: at,
      seeds: merged,
    } satisfies MonitorRegressionFile);
    report.artifacts.regressionSeeds = relativeTo(config.configDir, regressionPath);
  }
  report.endedAt = at;
  report.durationMs = Math.max(0, Date.parse(at) - Date.parse(report.startedAt));
  summarize(report, alertOn);
  const jsonPath = path.join(config.configDir, report.artifacts.json);
  const markdownPath = path.join(config.configDir, report.artifacts.markdown);
  await writeJson(jsonPath, report);
  await writeFile(markdownPath, renderMonitorMarkdown(report), 'utf8');
}

function wait(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0 || signal?.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = (): void => {
      clearTimeout(timer);
      resolve();
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export async function runMonitor(config: Config, options: MonitorOptions = {}): Promise<MonitorReport> {
  const maxRuns = options.maxRuns ?? 1;
  if (!Number.isInteger(maxRuns) || maxRuns < 1 || maxRuns > 1000) {
    throw new Error('监控运行轮数必须是 1~1000 的整数');
  }
  const intervalMs = options.intervalMs ?? 0;
  if (!Number.isInteger(intervalMs) || intervalMs < 0 || intervalMs > 24 * 60 * 60 * 1000) {
    throw new Error('监控轮间间隔必须在 0~24 小时之间');
  }
  const alertOn = options.alertOn ?? ['needs_review', 'blocked'];
  const target = options.target ? normalizeUrl(options.target, '--target ') : config.baseUrl;
  const webhook = options.webhook ? normalizeUrl(options.webhook, '--webhook ') : undefined;
  const sloP95Ms = options.sloP95Ms;
  if (sloP95Ms !== undefined && (!Number.isFinite(sloP95Ms) || sloP95Ms <= 0)) {
    throw new Error('--slo-p95 必须是正数毫秒');
  }

  const { id: monitorId, dir } = await createRunDirectory(config.configDir, '.eyguard/monitor', 'monitor');
  const startedAt = nowIso();
  const report: MonitorReport = {
    schemaVersion: MONITOR_SCHEMA_VERSION,
    monitorId,
    project: config.project,
    type: config.type,
    configPath: config.configPath,
    target,
    targetOverridden: options.target !== undefined,
    webhookHost: webhook ? new URL(webhook).host : undefined,
    status: 'running',
    verdict: null,
    startedAt,
    durationMs: 0,
    summary: emptySummary(),
    alerts: [],
    rounds: [],
    regressionSeeds: [],
    artifacts: {
      dir: relativeTo(config.configDir, dir),
      json: relativeTo(config.configDir, path.join(dir, 'monitor.json')),
      markdown: relativeTo(config.configDir, path.join(dir, 'monitor.md')),
    },
    boundary: MONITOR_BOUNDARY,
  };
  const runConfig: Config = { ...config, baseUrl: target };
  const alerts: MonitorAlert[] = [];
  let regressionSeeds: MonitorRegressionSeed[] = [];

  try {
    for (let index = 1; index <= maxRuns; index += 1) {
      if (options.signal?.aborted) {
        report.status = 'interrupted';
        break;
      }
      const roundStartedAt = nowIso();
      const roundMark = performance.now();
      options.onProgress?.(`第 ${index}/${maxRuns} 轮：${target}`);
      try {
        const { result, runDir } = await runProject(runConfig, {
          sceneName: options.scene,
          onProgress: options.onProgress,
        });
        const round: MonitorRound = {
          index,
          execution: 'completed',
          startedAt: roundStartedAt,
          finishedAt: nowIso(),
          durationMs: Math.round(performance.now() - roundMark),
          runId: result.runId,
          verdict: result.verdict,
          sceneCount: result.summary.sceneCount,
          passed: result.summary.passed,
          needsReview: result.summary.needsReview,
          blocked: result.summary.blocked,
          issues: (result.summary.deterministicFailures ?? 0) + (result.summary.consoleErrors ?? 0)
            + (result.summary.networkFailures ?? 0) + (result.summary.visionFailures ?? 0),
          perfP95Ms: result.summary.perfP95Ms,
          runDir: relativeTo(config.configDir, runDir),
        };
        report.rounds.push(round);
        const currentSeeds = failedScenes(result).map((seed) => ({ ...seed, monitorIds: [monitorId] }));
        for (const seed of currentSeeds) {
          const found = regressionSeeds.find((item) => item.scene === seed.scene);
          if (found) {
            found.occurrences += 1;
            found.lastSeenAt = seed.lastSeenAt;
            found.lastRunId = seed.lastRunId;
            found.verdict = seed.verdict;
            found.reasons = seed.reasons;
          } else {
            regressionSeeds.push(seed);
          }
        }
        if (result.verdict !== 'pass' && alertOn.includes(result.verdict as MonitorAlertSeverity)) {
          alerts.push({
            round: index,
            kind: 'verdict',
            severity: result.verdict === 'blocked' ? 'blocked' : 'needs_review',
            message: `${result.verdict}：${result.scenes.find((scene) => scene.verdict !== 'pass')?.reasons[0] ?? '运行未通过'}`,
            runId: result.runId,
          });
        }
        if (sloP95Ms !== undefined && result.summary.perfP95Ms !== undefined
          && result.summary.perfP95Ms > sloP95Ms) {
          alerts.push({
            round: index,
            kind: 'slo',
            severity: 'needs_review',
            message: `性能 p95 ${Math.round(result.summary.perfP95Ms)}ms 超过 SLO ${sloP95Ms}ms`,
            runId: result.runId,
          });
        }
      } catch (error) {
        const message = truncate((error as Error)?.message ?? String(error), 1000);
        report.rounds.push({
          index,
          execution: 'error',
          startedAt: roundStartedAt,
          finishedAt: nowIso(),
          durationMs: Math.round(performance.now() - roundMark),
          sceneCount: 0,
          passed: 0,
          needsReview: 0,
          blocked: 0,
          issues: 0,
          error: message,
        });
        alerts.push({
          round: index,
          kind: 'error',
          severity: 'blocked',
          message: `运行异常：${message}`,
        });
      }

      const newAlerts = alerts.filter((item) => item.delivered === undefined && webhook);
      for (const alert of newAlerts) {
        const delivery = await deliverWebhook(webhook!, {
          schema: 'eyeguard.monitor.alert/1',
          monitorId,
          project: config.project,
          target,
          round: alert.round,
          kind: alert.kind,
          severity: alert.severity,
          message: alert.message,
          runId: alert.runId,
          at: nowIso(),
        });
        alert.delivered = delivery.delivered;
        alert.deliveryError = delivery.error;
      }
      for (const alert of alerts) {
        if (alert.delivered === undefined) alert.delivered = 'skipped';
      }
      report.verdict = worstVerdict(report.rounds);
      report.status = 'completed';
      await persist(config, report, alerts, regressionSeeds, options.writeRegressionSeeds !== false, monitorId, alertOn, false);
      options.onProgress?.(`第 ${index} 轮完成：${report.rounds[report.rounds.length - 1]?.verdict ?? '执行异常'}`);
      if (index < maxRuns) await wait(intervalMs, options.signal);
    }
  } finally {
    if (report.status === 'running') {
      report.status = options.signal?.aborted ? 'interrupted' : 'completed';
    }
    report.verdict = worstVerdict(report.rounds);
    await persist(config, report, alerts, regressionSeeds, options.writeRegressionSeeds !== false, monitorId, alertOn, true);
  }
  return report;
}

export function monitorExitCode(report: MonitorReport): 0 | 1 | 2 {
  if (report.status === 'interrupted') return 2;
  if (report.verdict === 'blocked' || report.summary.errors > 0) return 2;
  if (report.verdict === 'needs_review') return 1;
  return 0;
}

export async function loadMonitorReport(configDir: string, monitorId: string): Promise<MonitorReport> {
  const file = path.join(configDir, '.eyguard', 'monitor', monitorId, 'monitor.json');
  return readJson<MonitorReport>(file);
}

export async function readMonitorReportFile(file: string): Promise<MonitorReport> {
  return readJson<MonitorReport>(file);
}

export async function readMonitorMarkdown(file: string): Promise<string> {
  return readFile(file, 'utf8');
}
