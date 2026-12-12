import { readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Config, RunResult, RunSummary, Verdict } from '../types.js';
import { ensureDir, fileExists, formatPercent, readJson, safeSegment, writeJson } from '../util.js';
import { buildReviewMetrics, type ReviewMetrics } from '../report/metrics.js';

export const TREND_SCHEMA = 'eyeguard.trend/1';
const DEFAULT_LIMIT = 10;
const MAX_LIMIT = 100;

export type TrendMetricDirection = 'up' | 'down' | 'flat';

export interface TrendMetricDelta {
  label: string;
  latest: number;
  previous: number;
  delta: number;
  direction: TrendMetricDirection;
  better: boolean | null;
}

export interface TrendDeltas {
  blocked: TrendMetricDelta;
  needsReview: TrendMetricDelta;
  issues: TrendMetricDelta;
  deterministicFailures: TrendMetricDelta;
  diffExceeded: TrendMetricDelta;
  perfP95Ms?: TrendMetricDelta;
  bugHistoryNew?: TrendMetricDelta;
  causalCostUsd?: TrendMetricDelta;
}

export interface TrendPoint {
  runId: string;
  createdAt: string;
  finishedAt?: string;
  verdict: Verdict;
  verdictLabel: string;
  scenes: number;
  passed: number;
  needsReview: number;
  blocked: number;
  issues: number;
  deterministicFailures: number;
  diffExceeded: number;
  diffAvgRatio?: number;
  perfP95Ms?: number;
  exploreBugs: number;
  bugHistoryNew: number;
  bugHistoryRecurring: number;
  causalHypotheses: number;
  causalCostUsd?: number;
  providerErrors: number;
  durationMs: number;
  driftAlerts: number;
}

export interface TrendAlert {
  code: string;
  level: 'info' | 'watch' | 'alert';
  message: string;
}

export interface TrendSceneHotspot {
  scene: string;
  runs: number;
  blocked: number;
  needsReview: number;
  diffExceeded: number;
  avgDiffRatio?: number;
  maxDiffRatio?: number;
  driftAlerts: number;
}

export interface TrendReport {
  schema: typeof TREND_SCHEMA;
  project: string;
  type: string;
  generatedAt: string;
  window: {
    limit: number;
    runs: number;
    scanned: number;
    firstAt?: string;
    lastAt?: string;
  };
  summary: {
    passedRuns: number;
    needsReviewRuns: number;
    blockedRuns: number;
    currentBlockedStreak: number;
    latestIssues: number;
    totalIssues: number;
    totalNewBugs: number;
    totalCostUsd?: number;
    avgPerfP95Ms?: number;
    driftAlerts: number;
  };
  latest?: TrendPoint;
  deltas?: TrendDeltas;
  series: TrendPoint[];
  hotspots: TrendSceneHotspot[];
  alerts: TrendAlert[];
  notes: string[];
  review?: ReviewMetrics;
  emptyReason?: string;
  artifacts?: {
    json: string;
    markdown: string;
  };
}

export interface TrendOptions {
  project?: string;
  limit?: number;
}

function num(value: number | undefined): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function countable(value: number | undefined): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

export function countIssues(summary: RunSummary): number {
  // deterministicFailures 已包含 protocol / metric / probe 失败（run.ts 汇总口径），
  // 不能再单独相加，否则同一失败会被计两次；vision 失败不在其中，必须单独补。
  return num(summary.deterministicFailures)
    + num(summary.visionFailures)
    + num(summary.visualConflicts)
    + num(summary.autonomousFindings)
    + num(summary.chaosFindings)
    + num(summary.traversalFindings)
    + num(summary.apiRequestFailures)
    + num(summary.cliFailures)
    + num(summary.libraryFailures)
    + num(summary.perfErrors)
    + num(summary.embeddedFailures)
    + num(summary.embeddedHilFailures);
}

function clampLimit(limit: number | undefined): number {
  const value = typeof limit === 'number' && Number.isFinite(limit) ? Math.trunc(limit) : DEFAULT_LIMIT;
  return Math.min(MAX_LIMIT, Math.max(1, value));
}

function average(values: number[]): number | undefined {
  if (values.length === 0) return undefined;
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function toPoint(result: RunResult): TrendPoint {
  const summary = result.summary;
  const ratios: number[] = [];
  let driftAlerts = 0;
  let durationMs = 0;
  for (const scene of result.scenes ?? []) {
    durationMs += num(scene.durationMs);
    if (typeof scene.diff?.ratio === 'number' && Number.isFinite(scene.diff.ratio)) {
      ratios.push(scene.diff.ratio);
    }
    if (scene.baseline?.drift?.status === 'alert') driftAlerts += 1;
  }
  return {
    runId: result.runId,
    createdAt: result.createdAt,
    finishedAt: result.finishedAt,
    verdict: result.verdict,
    verdictLabel: result.verdictLabel,
    scenes: num(summary.sceneCount),
    passed: num(summary.passed),
    needsReview: num(summary.needsReview),
    blocked: num(summary.blocked),
    issues: countIssues(summary),
    deterministicFailures: num(summary.deterministicFailures),
    diffExceeded: num(summary.diffExceeded),
    diffAvgRatio: average(ratios),
    perfP95Ms: countable(summary.perfP95Ms),
    exploreBugs: num(summary.exploreBugs),
    bugHistoryNew: num(summary.bugHistoryNew),
    bugHistoryRecurring: num(summary.bugHistoryRecurring),
    causalHypotheses: num(summary.causalHypotheses),
    causalCostUsd: countable(summary.causalCostUsd),
    providerErrors: num(summary.providerErrors),
    durationMs,
    driftAlerts,
  };
}

function metricDelta(label: string, latest: number, previous: number): TrendMetricDelta {
  const delta = latest - previous;
  const direction: TrendMetricDirection = delta > 0 ? 'up' : delta < 0 ? 'down' : 'flat';
  return {
    label,
    latest,
    previous,
    delta,
    direction,
    better: direction === 'flat' ? null : delta < 0,
  };
}

function buildDeltas(latest: TrendPoint, previous: TrendPoint): TrendDeltas {
  const deltas: TrendDeltas = {
    blocked: metricDelta('阻断场景', latest.blocked, previous.blocked),
    needsReview: metricDelta('需复核场景', latest.needsReview, previous.needsReview),
    issues: metricDelta('问题数', latest.issues, previous.issues),
    deterministicFailures: metricDelta('确定性失败', latest.deterministicFailures, previous.deterministicFailures),
    diffExceeded: metricDelta('差异超阈值', latest.diffExceeded, previous.diffExceeded),
  };
  if (latest.perfP95Ms !== undefined && previous.perfP95Ms !== undefined) {
    deltas.perfP95Ms = metricDelta('性能 p95 (ms)', latest.perfP95Ms, previous.perfP95Ms);
  }
  deltas.bugHistoryNew = metricDelta('新增 Bug', latest.bugHistoryNew, previous.bugHistoryNew);
  if (latest.causalCostUsd !== undefined && previous.causalCostUsd !== undefined) {
    deltas.causalCostUsd = metricDelta('因果模型成本 (USD)', latest.causalCostUsd, previous.causalCostUsd);
  }
  return deltas;
}

function currentBlockedStreak(series: TrendPoint[]): number {
  let streak = 0;
  for (let index = series.length - 1; index >= 0; index -= 1) {
    const point = series[index];
    if (!point || point.verdict !== 'blocked') break;
    streak += 1;
  }
  return streak;
}

function buildHotspots(results: RunResult[]): TrendSceneHotspot[] {
  const map = new Map<string, {
    runs: number;
    blocked: number;
    needsReview: number;
    diffExceeded: number;
    ratios: number[];
    driftAlerts: number;
  }>();
  for (const result of results) {
    for (const scene of result.scenes ?? []) {
      const entry = map.get(scene.name) ?? {
        runs: 0,
        blocked: 0,
        needsReview: 0,
        diffExceeded: 0,
        ratios: [],
        driftAlerts: 0,
      };
      entry.runs += 1;
      if (scene.verdict === 'blocked') entry.blocked += 1;
      if (scene.verdict === 'needs_review') entry.needsReview += 1;
      if (scene.diff?.status === 'compared' && scene.diff.ratio !== undefined && scene.diff.ratio > scene.diff.threshold) {
        entry.diffExceeded += 1;
      }
      if (typeof scene.diff?.ratio === 'number' && Number.isFinite(scene.diff.ratio)) {
        entry.ratios.push(scene.diff.ratio);
      }
      if (scene.baseline?.drift?.status === 'alert') entry.driftAlerts += 1;
      map.set(scene.name, entry);
    }
  }
  const hotspots: TrendSceneHotspot[] = [];
  for (const [scene, entry] of map) {
    const hotspot: TrendSceneHotspot = {
      scene,
      runs: entry.runs,
      blocked: entry.blocked,
      needsReview: entry.needsReview,
      diffExceeded: entry.diffExceeded,
      maxDiffRatio: entry.ratios.length > 0 ? Math.max(...entry.ratios) : undefined,
      driftAlerts: entry.driftAlerts,
    };
    const avg = average(entry.ratios);
    if (avg !== undefined) hotspot.avgDiffRatio = avg;
    hotspots.push(hotspot);
  }
  hotspots.sort((a, b) => {
    const severity = (item: TrendSceneHotspot): number => item.blocked * 100 + item.needsReview * 10 + item.diffExceeded;
    return severity(b) - severity(a) || b.runs - a.runs || a.scene.localeCompare(b.scene);
  });
  return hotspots;
}

function buildAlerts(series: TrendPoint[], hotspots: TrendSceneHotspot[]): TrendAlert[] {
  const latest = series.at(-1);
  if (!latest) return [];
  const previous = series.length > 1 ? series.at(-2) : undefined;
  const alerts: TrendAlert[] = [];

  if (latest.verdict === 'blocked') {
    alerts.push({
      code: 'latest_blocked',
      level: 'alert',
      message: `最近一次运行结论为阻断：${latest.blocked} 个场景阻断、${latest.issues} 个问题。`,
    });
  }
  const streak = currentBlockedStreak(series);
  if (streak >= 2) {
    alerts.push({
      code: 'blocked_streak',
      level: 'alert',
      message: `已连续 ${streak} 次运行阻断，建议先核查重复出现的阻断场景。`,
    });
  }
  if (previous) {
    if (latest.blocked > previous.blocked) {
      alerts.push({
        code: 'blocked_increase',
        level: 'watch',
        message: `阻断场景从 ${previous.blocked} 增至 ${latest.blocked}（+${latest.blocked - previous.blocked}）。`,
      });
    }
    if (latest.issues > previous.issues) {
      alerts.push({
        code: 'issues_increase',
        level: 'watch',
        message: `问题数从 ${previous.issues} 增至 ${latest.issues}（+${latest.issues - previous.issues}）。`,
      });
    }
    if (latest.diffExceeded > previous.diffExceeded) {
      alerts.push({
        code: 'diff_increase',
        level: 'watch',
        message: `差异超阈值场景从 ${previous.diffExceeded} 增至 ${latest.diffExceeded}。`,
      });
    }
    if (
      latest.perfP95Ms !== undefined
      && previous.perfP95Ms !== undefined
      && previous.perfP95Ms > 0
      && latest.perfP95Ms > previous.perfP95Ms * 1.2
      && latest.perfP95Ms - previous.perfP95Ms >= 50
    ) {
      const percent = ((latest.perfP95Ms - previous.perfP95Ms) / previous.perfP95Ms) * 100;
      alerts.push({
        code: 'perf_regression',
        level: 'watch',
        message: `性能 p95 从 ${previous.perfP95Ms.toFixed(0)}ms 升至 ${latest.perfP95Ms.toFixed(0)}ms（+${percent.toFixed(1)}%）。`,
      });
    }
    if (
      latest.causalCostUsd !== undefined
      && previous.causalCostUsd !== undefined
      && previous.causalCostUsd > 0
      && latest.causalCostUsd > previous.causalCostUsd * 1.5
    ) {
      alerts.push({
        code: 'cost_increase',
        level: 'info',
        message: `因果模型成本从 $${previous.causalCostUsd.toFixed(6)} 升至 $${latest.causalCostUsd.toFixed(6)}。`,
      });
    }
    if (latest.verdict !== 'blocked' && previous.verdict === 'blocked') {
      alerts.push({
        code: 'blocked_recovered',
        level: 'info',
        message: '最近一次运行已脱离阻断，请核对修复是否覆盖了此前的阻断原因。',
      });
    }
  }
  if (latest.bugHistoryNew > 0) {
    alerts.push({
      code: 'new_bugs',
      level: 'watch',
      message: `最近一次运行新增 ${latest.bugHistoryNew} 个跨运行 Bug，可用 eyeguard bugs 查看证据链。`,
    });
  }
  if (latest.driftAlerts > 0) {
    alerts.push({
      code: 'baseline_drift',
      level: 'watch',
      message: `最近一次运行有 ${latest.driftAlerts} 个场景差异接近阈值并触发漂移告警，建议复核基线是否需要更新。`,
    });
  }
  const persistent = hotspots.filter((item) => item.blocked >= 2);
  if (persistent.length > 0) {
    alerts.push({
      code: 'repeated_scene_blocked',
      level: 'watch',
      message: `窗口内重复阻断：${persistent.slice(0, 3).map((item) => `${item.scene}(${item.blocked} 次)`).join('、')}${persistent.length > 3 ? ' 等' : ''}。`,
    });
  }
  const rank = { alert: 0, watch: 1, info: 2 };
  alerts.sort((a, b) => rank[a.level] - rank[b.level]);
  return alerts;
}

export async function buildTrend(config: Config, options: TrendOptions = {}): Promise<TrendReport> {
  const project = options.project ?? config.project;
  const limit = clampLimit(options.limit);
  const generatedAt = new Date().toISOString();
  const notes = [
    '趋势只聚合 .eyeguard/runs 中同一项目的运行，不改变任何单次运行的三态结论。',
    '问题数 = 确定性失败 + 视觉冲突 + 自主探索/混沌发现 + 探针/遍历/协议/指标/API/CLI/库/性能/嵌入式/HIL 失败。',
    '成本仅统计已配置单价的跨系统因果调用；未配置单价时显示为不统计。',
  ];
  const review = await buildReviewMetrics(config, { project, limit });
  const base: TrendReport = {
    schema: TREND_SCHEMA,
    project,
    type: config.type,
    generatedAt,
    window: { limit, runs: 0, scanned: 0 },
    summary: {
      passedRuns: 0,
      needsReviewRuns: 0,
      blockedRuns: 0,
      currentBlockedStreak: 0,
      latestIssues: 0,
      totalIssues: 0,
      totalNewBugs: 0,
      driftAlerts: 0,
    },
    series: [],
    hotspots: [],
    alerts: [],
    notes,
    review,
  };

  const runsDir = path.resolve(config.configDir, '.eyeguard', 'runs');
  if (!(await fileExists(runsDir))) {
    return { ...base, emptyReason: '暂无运行记录。' };
  }
  const entries = await readdir(runsDir, { withFileTypes: true });
  const matched: RunResult[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    try {
      const result = await readJson<RunResult>(path.join(runsDir, entry.name, 'result.json'));
      if (!result || !result.summary || !Array.isArray(result.scenes)) continue;
      if (typeof result.createdAt !== 'string' || typeof result.runId !== 'string') continue;
      if (result.project !== project) continue;
      matched.push(result);
    } catch {
      // 跳过不完整或损坏的运行目录
    }
  }
  matched.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const selected = matched.slice(0, limit).reverse();
  if (selected.length === 0) {
    return {
      ...base,
      window: { limit, runs: 0, scanned: 0 },
      emptyReason: `没有找到项目「${project}」的运行记录。`,
    };
  }

  const series = selected.map(toPoint);
  const latest = series.at(-1);
  if (!latest) {
    return { ...base, emptyReason: `没有找到项目「${project}」的运行记录。` };
  }
  const previous = series.length > 1 ? series.at(-2) : undefined;
  const deltas = previous ? buildDeltas(latest, previous) : undefined;
  const hotspots = buildHotspots(selected);
  const alerts = buildAlerts(series, hotspots);

  const totalCosts = series.map((point) => point.causalCostUsd).filter((value): value is number => value !== undefined);
  const perfValues = series.map((point) => point.perfP95Ms).filter((value): value is number => value !== undefined);
  const summary: TrendReport['summary'] = {
    passedRuns: series.filter((point) => point.verdict === 'pass').length,
    needsReviewRuns: series.filter((point) => point.verdict === 'needs_review').length,
    blockedRuns: series.filter((point) => point.verdict === 'blocked').length,
    currentBlockedStreak: currentBlockedStreak(series),
    latestIssues: latest.issues,
    totalIssues: series.reduce((sum, point) => sum + point.issues, 0),
    totalNewBugs: series.reduce((sum, point) => sum + point.bugHistoryNew, 0),
    driftAlerts: series.reduce((sum, point) => sum + point.driftAlerts, 0),
  };
  if (totalCosts.length > 0) summary.totalCostUsd = totalCosts.reduce((sum, value) => sum + value, 0);
  const avgPerf = average(perfValues);
  if (avgPerf !== undefined) summary.avgPerfP95Ms = avgPerf;

  return {
    ...base,
    window: {
      limit,
      runs: series.length,
      scanned: matched.length,
      firstAt: series[0]?.createdAt,
      lastAt: latest.createdAt,
    },
    summary,
    latest,
    deltas,
    series,
    hotspots,
    alerts,
  };
}

export async function saveTrendReport(config: Config, report: TrendReport): Promise<NonNullable<TrendReport['artifacts']>> {
  const dir = path.resolve(config.configDir, '.eyeguard', 'trends');
  await ensureDir(dir);
  const stem = safeSegment(report.project);
  const artifacts = {
    json: path.join(dir, `${stem}.json`),
    markdown: path.join(dir, `${stem}.md`),
  };
  const payload: TrendReport = { ...report, artifacts };
  await writeJson(artifacts.json, payload);
  await writeFile(artifacts.markdown, renderTrendMarkdown(report), 'utf8');
  return artifacts;
}

function formatDelta(delta: TrendMetricDelta | undefined): string {
  if (!delta) return '-';
  const arrow = delta.direction === 'up' ? '↑' : delta.direction === 'down' ? '↓' : '→';
  const abs = Math.abs(delta.delta);
  const value = abs >= 1 && Number.isInteger(abs) ? String(abs) : abs >= 1 ? abs.toFixed(3) : abs.toFixed(6);
  return `${arrow}${delta.delta === 0 ? '0' : value}`;
}

export function renderTrendConsole(report: TrendReport): string {
  const lines: string[] = [];
  lines.push(`趋势报告：${report.project} [${report.type}]`);
  if (report.emptyReason) {
    lines.push(report.emptyReason);
    return lines.join('\n');
  }
  lines.push(`窗口：最近 ${report.window.runs} 次运行（匹配 ${report.window.scanned} 次 / 上限 ${report.window.limit}） · ${report.window.firstAt} ~ ${report.window.lastAt}`);
  lines.push(`结论分布：可发布 ${report.summary.passedRuns} · 需复核 ${report.summary.needsReviewRuns} · 阻断 ${report.summary.blockedRuns}${report.summary.currentBlockedStreak > 1 ? ` · 连续阻断 ${report.summary.currentBlockedStreak} 次` : ''}`);
  lines.push(`问题：最近 ${report.summary.latestIssues} 个 · 窗口合计 ${report.summary.totalIssues} 个 · 新增 Bug ${report.summary.totalNewBugs} 个`);
  const review = report.review;
  if (review && !review.emptyReason && review.window.runs > 0) {
    const top = review.clusters[0];
    lines.push(`复核指标：复核率 ${formatPercent(review.reviewRate)}（${review.units.needsReview}/${review.units.total} 单元）· 每千次运行 ${review.reviewsPerThousandRuns.toFixed(0)} 个复核单元${top ? ` · Top：${top.label}（${top.runs} 次运行 / ${top.hits} 条）` : ''}`);
    const triage = review.triage;
    if (triage.triagedUnits > 0) {
      const parts = [
        `已处置 ${triage.triagedUnits} 个单元（真实缺陷 ${triage.defect} / 误报 ${triage.falsePositive} / 预期 ${triage.byDesign} / 无法复现 ${triage.notReproducible}）`,
      ];
      if (triage.defectShare !== undefined) parts.push(`真实缺陷占比 ${formatPercent(triage.defectShare)}`);
      if (triage.falsePositiveRate !== undefined) parts.push(`误报率 ${formatPercent(triage.falsePositiveRate)}`);
      lines.push(`处置录入：${parts.join(' · ')}`);
    } else {
      lines.push('处置录入：未录入（用 eyeguard triage <run_id> <unit> --outcome <结论> 录入后计算真实缺陷占比与误报率）');
    }
    if (triage.auditedPassRuns > 0 && triage.falsePassRate !== undefined) {
      lines.push(`假通过抽检：已抽检 ${triage.auditedPassRuns} 次 pass 运行 · 漏检 ${triage.missedDefectRuns} 次 · 假通过率 ${formatPercent(triage.falsePassRate)}`);
    } else {
      lines.push('假通过抽检：未抽检（pass 运行可用 triage --outcome audit_pass / audit_missed_defect 录入）');
    }
    const fallbackRuns = review.series.filter((point) => point.reviewSource === 'summary_fallback').length;
    if (fallbackRuns > 0) {
      lines.push(`注：窗口内 ${fallbackRuns} 次运行没有归因数据（旧版本），复核率按场景级 summary 近似。`);
    }
  }
  if (report.summary.totalCostUsd !== undefined) {
    lines.push(`因果模型成本：窗口合计 $${report.summary.totalCostUsd.toFixed(6)}`);
  }
  if (report.summary.avgPerfP95Ms !== undefined) {
    lines.push(`性能 p95：窗口均值 ${report.summary.avgPerfP95Ms.toFixed(0)}ms`);
  }
  if (report.latest) {
    lines.push(`最近运行：${report.latest.runId} · ${report.latest.verdictLabel} · 场景 ${report.latest.scenes} · 问题 ${report.latest.issues}`);
  }
  if (report.deltas) {
    const parts = [
      `阻断 ${formatDelta(report.deltas.blocked)}`,
      `复核 ${formatDelta(report.deltas.needsReview)}`,
      `问题 ${formatDelta(report.deltas.issues)}`,
      `差异 ${formatDelta(report.deltas.diffExceeded)}`,
    ];
    if (report.deltas.perfP95Ms) parts.push(`p95 ${formatDelta(report.deltas.perfP95Ms)}`);
    if (report.deltas.causalCostUsd) parts.push(`成本 ${formatDelta(report.deltas.causalCostUsd)}`);
    lines.push(`较上次：${parts.join(' · ')}`);
  }
  if (report.alerts.length > 0) {
    lines.push('提示：');
    const levelLabel = { alert: '告警', watch: '关注', info: '提示' };
    for (const alert of report.alerts) {
      lines.push(`- [${levelLabel[alert.level]}] ${alert.message}`);
    }
  }
  if (report.hotspots.length > 0) {
    lines.push('场景热点：');
    for (const hotspot of report.hotspots.slice(0, 5)) {
      const diff = hotspot.maxDiffRatio === undefined ? '' : ` · 最大差异 ${formatPercent(hotspot.maxDiffRatio)}`;
      lines.push(`- ${hotspot.scene}：运行 ${hotspot.runs} 次 · 阻断 ${hotspot.blocked} · 复核 ${hotspot.needsReview} · 差异超阈值 ${hotspot.diffExceeded}${diff}`);
    }
  }
  lines.push('口径：趋势不改变单次运行的三态结论；成本仅统计已配置单价的因果调用。');
  return lines.join('\n');
}

export function renderTrendMarkdown(report: TrendReport): string {
  const lines: string[] = [];
  lines.push(`# EyeGuard 趋势报告 · ${report.project}`);
  lines.push('');
  lines.push(`- 项目类型：${report.type}`);
  lines.push(`- 生成时间：${report.generatedAt}`);
  if (report.emptyReason) {
    lines.push('');
    lines.push(report.emptyReason);
    return `${lines.join('\n')}\n`;
  }
  lines.push(`- 窗口：最近 ${report.window.runs} 次运行（匹配 ${report.window.scanned} 次 / 上限 ${report.window.limit}）`);
  lines.push(`- 时间范围：${report.window.firstAt} ~ ${report.window.lastAt}`);
  lines.push('');
  lines.push('## 结论概览');
  lines.push('');
  lines.push('| 指标 | 最近一次 | 上一次 | 变化 |');
  lines.push('| --- | ---: | ---: | ---: |');
  const latest = report.latest;
  const previous = report.series.length > 1 ? report.series[report.series.length - 2] : undefined;
  lines.push(`| 三态结论 | ${latest?.verdictLabel ?? '-'} | ${previous?.verdictLabel ?? '-'} | ${previous && latest ? (latest.verdict === previous.verdict ? '→ 持平' : '有变化') : '-'} |`);
  lines.push(`| 阻断场景 | ${latest?.blocked ?? 0} | ${report.deltas?.blocked.previous ?? '-'} | ${formatDelta(report.deltas?.blocked)} |`);
  lines.push(`| 需复核场景 | ${latest?.needsReview ?? 0} | ${report.deltas?.needsReview.previous ?? '-'} | ${formatDelta(report.deltas?.needsReview)} |`);
  lines.push(`| 问题数 | ${latest?.issues ?? 0} | ${report.deltas?.issues.previous ?? '-'} | ${formatDelta(report.deltas?.issues)} |`);
  lines.push(`| 差异超阈值 | ${latest?.diffExceeded ?? 0} | ${report.deltas?.diffExceeded.previous ?? '-'} | ${formatDelta(report.deltas?.diffExceeded)} |`);
  lines.push(`| 性能 p95 | ${latest?.perfP95Ms !== undefined ? `${latest.perfP95Ms.toFixed(0)}ms` : '-'} | ${report.deltas?.perfP95Ms ? `${report.deltas.perfP95Ms.previous.toFixed(0)}ms` : '-'} | ${formatDelta(report.deltas?.perfP95Ms)} |`);
  lines.push(`| 新增 Bug | ${latest?.bugHistoryNew ?? 0} | ${report.deltas?.bugHistoryNew?.previous ?? '-'} | ${formatDelta(report.deltas?.bugHistoryNew)} |`);
  lines.push(`| 因果模型成本 | ${latest?.causalCostUsd !== undefined ? `$${latest.causalCostUsd.toFixed(6)}` : '未统计'} | ${report.deltas?.causalCostUsd ? `$${report.deltas.causalCostUsd.previous.toFixed(6)}` : '-'} | ${formatDelta(report.deltas?.causalCostUsd)} |`);
  lines.push('');
  lines.push('窗口汇总：'
    + `可发布 ${report.summary.passedRuns} · 需复核 ${report.summary.needsReviewRuns} · 阻断 ${report.summary.blockedRuns}`
    + ` · 问题合计 ${report.summary.totalIssues} · 新增 Bug ${report.summary.totalNewBugs}`
    + (report.summary.totalCostUsd !== undefined ? ` · 成本合计 $${report.summary.totalCostUsd.toFixed(6)}` : '')
    + (report.summary.avgPerfP95Ms !== undefined ? ` · p95 均值 ${report.summary.avgPerfP95Ms.toFixed(0)}ms` : '')
    + ` · 漂移告警 ${report.summary.driftAlerts}`);
  lines.push('');
  const review = report.review;
  if (review && !review.emptyReason && review.window.runs > 0) {
    lines.push('## 复核指标');
    lines.push('');
    lines.push(`- 复核率：${formatPercent(review.reviewRate)}（${review.units.needsReview}/${review.units.total} 个单元）· 每千次运行 ${review.reviewsPerThousandRuns.toFixed(0)} 个复核单元`);
    const triage = review.triage;
    if (triage.triagedUnits > 0) {
      const parts = [
        `已处置 ${triage.triagedUnits} 个单元（真实缺陷 ${triage.defect} / 误报 ${triage.falsePositive} / 预期 ${triage.byDesign} / 无法复现 ${triage.notReproducible}）`,
      ];
      if (triage.defectShare !== undefined) parts.push(`真实缺陷占比 ${formatPercent(triage.defectShare)}`);
      if (triage.falsePositiveRate !== undefined) parts.push(`误报率 ${formatPercent(triage.falsePositiveRate)}`);
      lines.push(`- 处置录入：${parts.join(' · ')}`);
    } else {
      lines.push('- 处置录入：未录入（真实缺陷占比与误报率不可计算；用 `eyeguard triage` 或 MCP `triage_review` 录入处置）');
    }
    if (triage.auditedPassRuns > 0 && triage.falsePassRate !== undefined) {
      lines.push(`- 假通过抽检：已抽检 ${triage.auditedPassRuns} 次 pass 运行 · 漏检 ${triage.missedDefectRuns} 次 · 假通过率 ${formatPercent(triage.falsePassRate)}`);
    } else {
      lines.push('- 假通过抽检：未抽检（假通过率不可计算；pass 运行可用 `audit_pass` / `audit_missed_defect` 录入）');
    }
    lines.push('');
    lines.push('| 运行 | 时间 | 结论 | 单元 | 复核 | 复核率 | 数据来源 | 处置条目 |');
    lines.push('| --- | --- | --- | ---: | ---: | ---: | --- | ---: |');
    for (const point of review.series) {
      const source = point.reviewSource === 'review' ? '归因' : '场景级近似';
      lines.push(`| ${point.runId} | ${point.createdAt} | ${point.verdictLabel} | ${point.unitCount} | ${point.needsReview} | ${formatPercent(point.reviewRate)} | ${source} | ${point.triageEntries} |`);
    }
    lines.push('');
    if (review.clusters.length > 0) {
      lines.push('复核 Top 原因（窗口聚合）：');
      lines.push('');
      lines.push('| 原因 | 类别 | 运行 | 命中 | 可自动化 |');
      lines.push('| --- | --- | ---: | ---: | --- |');
      for (const cluster of review.clusters.slice(0, 5)) {
        lines.push(`| ${cluster.label}（${cluster.code}） | ${cluster.category} | ${cluster.runs} | ${cluster.hits} | ${cluster.deterministicizable ? '是' : '否'} |`);
      }
      lines.push('');
    }
    lines.push('复核口径：');
    lines.push('');
    for (const note of review.notes) {
      lines.push(`- ${note}`);
    }
    lines.push('');
  }
  if (report.alerts.length > 0) {
    lines.push('## 提示');
    lines.push('');
    const levelLabel = { alert: '告警', watch: '关注', info: '提示' };
    for (const alert of report.alerts) {
      lines.push(`- [${levelLabel[alert.level]}] ${alert.message}`);
    }
    lines.push('');
  }
  lines.push('## 运行序列');
  lines.push('');
  lines.push('| 运行 | 时间 | 结论 | 场景 | 阻断 | 复核 | 问题 | 差异超阈值 | p95 | 新增 Bug | 成本 |');
  lines.push('| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |');
  for (const point of report.series) {
    lines.push(`| ${point.runId} | ${point.createdAt} | ${point.verdictLabel} | ${point.scenes} | ${point.blocked} | ${point.needsReview} | ${point.issues} | ${point.diffExceeded} | ${point.perfP95Ms !== undefined ? `${point.perfP95Ms.toFixed(0)}ms` : '-'} | ${point.bugHistoryNew} | ${point.causalCostUsd !== undefined ? `$${point.causalCostUsd.toFixed(6)}` : '-'} |`);
  }
  lines.push('');
  if (report.hotspots.length > 0) {
    lines.push('## 场景热点');
    lines.push('');
    lines.push('| 场景 | 运行 | 阻断 | 复核 | 差异超阈值 | 平均差异 | 最大差异 | 漂移告警 |');
    lines.push('| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |');
    for (const hotspot of report.hotspots) {
      lines.push(`| ${hotspot.scene} | ${hotspot.runs} | ${hotspot.blocked} | ${hotspot.needsReview} | ${hotspot.diffExceeded} | ${formatPercent(hotspot.avgDiffRatio)} | ${formatPercent(hotspot.maxDiffRatio)} | ${hotspot.driftAlerts} |`);
    }
    lines.push('');
  }
  lines.push('## 口径');
  lines.push('');
  for (const note of report.notes) {
    lines.push(`- ${note}`);
  }
  return `${lines.join('\n')}\n`;
}
