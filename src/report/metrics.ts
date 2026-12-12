import { readdir } from 'node:fs/promises';
import path from 'node:path';
import type { Config, ProjectType, ReviewCategory, RunResult, Verdict } from '../types.js';
import { fileExists, readJson } from '../util.js';
import { readTriage } from './triage.js';

export const REVIEW_METRICS_SCHEMA = 'eyeguard.review-metrics/1';

const DEFAULT_LIMIT = 10;
const MAX_LIMIT = 100;

export interface ReviewMetricsRunPoint {
  runId: string;
  createdAt: string;
  verdict: Verdict;
  verdictLabel: string;
  unitCount: number;
  needsReview: number;
  reviewRate: number;
  reviewSource: 'review' | 'summary_fallback';
  triageEntries: number;
}

export interface ReviewMetricsCluster {
  code: string;
  label: string;
  category: ReviewCategory;
  deterministicizable: boolean;
  runs: number;
  hits: number;
}

export interface ReviewMetricsTriage {
  entries: number;
  triagedUnits: number;
  defect: number;
  falsePositive: number;
  byDesign: number;
  notReproducible: number;
  defectShare?: number;
  falsePositiveRate?: number;
  auditedPassRuns: number;
  missedDefectRuns: number;
  falsePassRate?: number;
}

export interface ReviewMetrics {
  schema: typeof REVIEW_METRICS_SCHEMA;
  project: string;
  type: ProjectType;
  generatedAt: string;
  window: {
    limit: number;
    runs: number;
    scanned: number;
    firstAt?: string;
    lastAt?: string;
  };
  units: {
    total: number;
    passed: number;
    needsReview: number;
    blocked: number;
  };
  reviewRate: number;
  reviewsPerThousandRuns: number;
  triage: ReviewMetricsTriage;
  clusters: ReviewMetricsCluster[];
  series: ReviewMetricsRunPoint[];
  notes: string[];
  emptyReason?: string;
}

export interface ReviewMetricsOptions {
  project?: string;
  limit?: number;
}

function clampLimit(limit: number | undefined): number {
  const value = typeof limit === 'number' && Number.isFinite(limit) ? Math.trunc(limit) : DEFAULT_LIMIT;
  return Math.min(MAX_LIMIT, Math.max(1, value));
}

const NOTES = [
  '复核率 = 窗口内 needs_review 单元 / 全部复核单元（单元 = 场景 + 联合场景 + 探索），与单轮 review.json 同口径。',
  '每千次运行复核工单数 = 窗口内 needs_review 单元总数 / 运行次数 × 1000。',
  '真实缺陷占比与误报率只统计已用 triage 录入处置的需复核单元；未录入时不可计算，不猜测。',
  '假通过率 = 抽检发现漏检的 pass 运行数 / 已抽检的 pass 运行数；未抽检时不可计算。',
];

interface TriageTotals {
  entries: number;
  triagedUnits: number;
  defect: number;
  falsePositive: number;
  byDesign: number;
  notReproducible: number;
  auditedPassRuns: number;
  missedDefectRuns: number;
}

export async function buildReviewMetrics(
  config: Config,
  options: ReviewMetricsOptions = {},
): Promise<ReviewMetrics> {
  const project = options.project ?? config.project;
  const limit = clampLimit(options.limit);
  const notes = [...NOTES];
  const base: ReviewMetrics = {
    schema: REVIEW_METRICS_SCHEMA,
    project,
    type: config.type,
    generatedAt: new Date().toISOString(),
    window: { limit, runs: 0, scanned: 0 },
    units: { total: 0, passed: 0, needsReview: 0, blocked: 0 },
    reviewRate: 0,
    reviewsPerThousandRuns: 0,
    triage: {
      entries: 0,
      triagedUnits: 0,
      defect: 0,
      falsePositive: 0,
      byDesign: 0,
      notReproducible: 0,
      auditedPassRuns: 0,
      missedDefectRuns: 0,
    },
    clusters: [],
    series: [],
    notes,
  };

  const runsDir = path.resolve(config.configDir, '.eyeguard', 'runs');
  if (!(await fileExists(runsDir))) {
    return { ...base, emptyReason: '暂无运行记录。' };
  }
  const entries = await readdir(runsDir, { withFileTypes: true });
  const matched: Array<{ result: RunResult; runDir: string }> = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const runDir = path.join(runsDir, entry.name);
    try {
      const result = await readJson<RunResult>(path.join(runDir, 'result.json'));
      if (!result || !result.summary || !Array.isArray(result.scenes)) continue;
      if (typeof result.createdAt !== 'string' || typeof result.runId !== 'string') continue;
      if (result.project !== project) continue;
      matched.push({ result, runDir });
    } catch {
      // 跳过不完整或损坏的运行目录
    }
  }
  matched.sort((a, b) => b.result.createdAt.localeCompare(a.result.createdAt));
  const selected = matched.slice(0, limit).reverse();
  if (selected.length === 0) {
    return {
      ...base,
      window: { limit, runs: 0, scanned: 0 },
      emptyReason: `没有找到项目「${project}」的运行记录。`,
    };
  }

  const units = { total: 0, passed: 0, needsReview: 0, blocked: 0 };
  const triage: TriageTotals = {
    entries: 0,
    triagedUnits: 0,
    defect: 0,
    falsePositive: 0,
    byDesign: 0,
    notReproducible: 0,
    auditedPassRuns: 0,
    missedDefectRuns: 0,
  };
  const clusterMap = new Map<string, {
    label: string;
    category: ReviewCategory;
    deterministicizable: boolean;
    runs: Set<string>;
    hits: number;
  }>();
  const series: ReviewMetricsRunPoint[] = [];
  let fallbackRuns = 0;

  for (const { result, runDir } of selected) {
    const review = (result as { review?: RunResult['review'] }).review;
    const hasReview = review !== undefined;
    let unitCount: number;
    let needsReview: number;
    let passed: number;
    let blocked: number;
    if (review) {
      unitCount = review.unitCount;
      needsReview = review.needsReview;
      passed = review.passed;
      blocked = review.blocked;
    } else {
      unitCount = result.summary.sceneCount ?? result.scenes.length;
      needsReview = result.summary.needsReview ?? 0;
      passed = result.summary.passed ?? 0;
      blocked = result.summary.blocked ?? 0;
      fallbackRuns += 1;
    }
    units.total += unitCount;
    units.passed += passed;
    units.needsReview += needsReview;
    units.blocked += blocked;

    for (const cluster of review?.clusters ?? []) {
      const entry = clusterMap.get(cluster.code) ?? {
        label: cluster.label,
        category: cluster.category,
        deterministicizable: cluster.deterministicizable,
        runs: new Set<string>(),
        hits: 0,
      };
      entry.runs.add(result.runId);
      entry.hits += cluster.hits;
      clusterMap.set(cluster.code, entry);
    }

    const triageFile = await readTriage(runDir);
    let triageCount = 0;
    if (triageFile) {
      triageCount = triageFile.entries.length;
      triage.entries += triageCount;
      let audited = false;
      let missed = false;
      for (const entry of triageFile.entries) {
        if (entry.outcome === 'defect') { triage.defect += 1; triage.triagedUnits += 1; }
        else if (entry.outcome === 'false_positive') { triage.falsePositive += 1; triage.triagedUnits += 1; }
        else if (entry.outcome === 'by_design') { triage.byDesign += 1; triage.triagedUnits += 1; }
        else if (entry.outcome === 'not_reproducible') { triage.notReproducible += 1; triage.triagedUnits += 1; }
        else if (entry.outcome === 'audit_pass') audited = true;
        else if (entry.outcome === 'audit_missed_defect') { audited = true; missed = true; }
      }
      if (audited && result.verdict === 'pass') {
        triage.auditedPassRuns += 1;
        if (missed) triage.missedDefectRuns += 1;
      }
    }

    series.push({
      runId: result.runId,
      createdAt: result.createdAt,
      verdict: result.verdict,
      verdictLabel: result.verdictLabel,
      unitCount,
      needsReview,
      reviewRate: unitCount > 0 ? needsReview / unitCount : 0,
      reviewSource: hasReview ? 'review' : 'summary_fallback',
      triageEntries: triageCount,
    });
  }

  if (fallbackRuns > 0) {
    notes.push(`窗口内 ${fallbackRuns} 次运行没有归因数据（旧版本），其单元数按场景级 summary 近似，复核率仅供参考。`);
  }
  if (triage.triagedUnits === 0) {
    notes.push('窗口内没有已处置的需复核单元：真实缺陷占比、误报率暂不可计算。');
  }
  if (triage.auditedPassRuns === 0) {
    notes.push('窗口内没有已抽检的 pass 运行：假通过率暂不可计算。');
  }

  const clusters: ReviewMetricsCluster[] = [...clusterMap.entries()]
    .map(([code, entry]) => ({
      code,
      label: entry.label,
      category: entry.category,
      deterministicizable: entry.deterministicizable,
      runs: entry.runs.size,
      hits: entry.hits,
    }))
    .sort((left, right) => (right.runs - left.runs)
      || (right.hits - left.hits)
      || left.code.localeCompare(right.code));

  const triagedTotal = triage.triagedUnits;
  const triageMetrics: ReviewMetricsTriage = {
    entries: triage.entries,
    triagedUnits: triage.triagedUnits,
    defect: triage.defect,
    falsePositive: triage.falsePositive,
    byDesign: triage.byDesign,
    notReproducible: triage.notReproducible,
    auditedPassRuns: triage.auditedPassRuns,
    missedDefectRuns: triage.missedDefectRuns,
  };
  if (triagedTotal > 0) {
    triageMetrics.defectShare = triage.defect / triagedTotal;
    triageMetrics.falsePositiveRate = triage.falsePositive / triagedTotal;
  }
  if (triage.auditedPassRuns > 0) {
    triageMetrics.falsePassRate = triage.missedDefectRuns / triage.auditedPassRuns;
  }

  const runs = series.length;
  return {
    ...base,
    window: {
      limit,
      runs,
      scanned: matched.length,
      firstAt: series[0]?.createdAt,
      lastAt: series.at(-1)?.createdAt,
    },
    units,
    reviewRate: units.total > 0 ? units.needsReview / units.total : 0,
    reviewsPerThousandRuns: runs > 0 ? (units.needsReview / runs) * 1000 : 0,
    triage: triageMetrics,
    clusters,
    series,
  };
}
