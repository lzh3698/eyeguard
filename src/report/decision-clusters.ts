// E-403 needs_review 聚类与最小人工决策：跨运行聚合/去重待复核原因，保留未归因样本与可下钻证据，
// 输出最小人工决策清单、证据摘要、决策入口与人工复核率；只做分组与建议，不自动关闭或改为 pass。
import type { ReviewCluster, ReviewCategory } from '../types.js';

export const DECISION_CLUSTERS_BOUNDARY = '待复核聚类只基于运行 review 归因簇与未归因文本做跨运行分组去重，输出最小人工决策清单与证据摘要；聚类不改变原始发现、不自动判定缺陷或关闭问题，不把未再出现当作已修复，未归因原因保持人工处理。';

export interface DecisionClusterTriageEntry {
  unit?: string;
  outcome: string;
  at?: string;
}

export interface DecisionClusterInput {
  runId?: string;
  project?: string;
  createdAt?: string;
  review: {
    clusters?: Array<Partial<ReviewCluster> & { code?: string; label?: string; category?: string; hits?: number }>;
    unmatchedHits?: number;
    unmatchedSamples?: string[];
    unitCount?: number;
    needsReview?: number;
    passed?: number;
    blocked?: number;
    reviewRate?: number;
  };
  triage?: DecisionClusterTriageEntry[];
}

export interface DecisionEntry {
  command: string;
  suggestedOutcome: string;
  summary: string;
  minimalEvidence: string[];
  drillDown: string[];
}

export interface DecisionCluster {
  code: string;
  label: string;
  category: string;
  hits: number;
  runs: string[];
  repeated: boolean;
  deterministicizable: boolean;
  units: string[];
  samples: string[];
  evidence: string[];
  suggestion?: string;
  decision: DecisionEntry;
}

export interface DecisionClusterRunSummary {
  runId: string;
  project: string;
  createdAt?: string;
  unitCount: number;
  needsReview: number;
  reviewRate: number | null;
  passed?: number;
  blocked?: number;
  triaged: number;
}

export interface DecisionClusterProjectSummary {
  project: string;
  runs: number;
  unitCount: number;
  needsReview: number;
  reviewRate: number | null;
}

export interface DecisionClustersReport {
  schema: 'eyeguard.decision-clusters/1';
  runs: number;
  rawNeedsReview: number;
  clusterCount: number;
  reductionRate: number;
  triageEntries: number;
  overall: {
    unitCount: number;
    needsReview: number;
    reviewRate: number | null;
    passed: number;
    blocked: number;
  };
  clusters: DecisionCluster[];
  byRun: DecisionClusterRunSummary[];
  byProject: DecisionClusterProjectSummary[];
  triageOutcomes: Record<string, number>;
  notes: string[];
  boundary: string;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function normalizeText(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

function reviewNeeds(input: DecisionClusterInput): number {
  if (typeof input.review.needsReview === 'number') return input.review.needsReview;
  let sum = input.review.unmatchedHits ?? 0;
  for (const cluster of input.review.clusters ?? []) sum += typeof cluster.hits === 'number' ? cluster.hits : 0;
  return sum;
}

function reviewUnits(input: DecisionClusterInput, needsReview: number): number {
  return typeof input.review.unitCount === 'number' ? input.review.unitCount : needsReview;
}

function reviewRateOf(input: DecisionClusterInput, needsReview: number, unitCount: number): number | null {
  if (typeof input.review.reviewRate === 'number' && Number.isFinite(input.review.reviewRate)) return input.review.reviewRate;
  return unitCount > 0 ? round2((needsReview / unitCount) * 100) : null;
}

function decisionFor(
  code: string,
  deterministicizable: boolean,
  suggestion: string | undefined,
  units: string[],
  samples: string[],
  evidence: string[],
  runId: string,
): DecisionEntry {
  const unit = units.find((item) => item && !item.startsWith('unmatched')) ?? (samples[0] ? `未归因:${normalizeText(samples[0]).slice(0, 60)}` : undefined);
  const command = code === 'unmatched' || !unit
    ? `eyeguard triage --run ${runId} --unit "<待复核单元>" --outcome <defect|false_positive|by_design|not_reproducible>`
    : `eyeguard triage --run ${runId} --unit "${unit}" --outcome <defect|false_positive|by_design|not_reproducible>`;
  const minimalEvidence = [...new Set([...evidence, ...samples])].filter(Boolean).slice(0, 3);
  return {
    command,
    suggestedOutcome: deterministicizable
      ? '优先按建议转为确定性检查/不变量/模板后复跑；确认缺陷时记录 defect，人工语义判断记录 false_positive/by_design/not_reproducible'
      : '保留人工复核，按证据判定 defect / false_positive / by_design / not_reproducible',
    summary: suggestion ?? (deterministicizable ? `将 ${code} 转为确定性检查后复跑` : '人工复核原因并记录处置结论'),
    minimalEvidence,
    drillDown: [...new Set([`run:${runId}`, ...units.slice(0, 10)])],
  };
}

/** 聚合多次运行 review 报告，输出去重后的最小人工决策清单与可度量的复核率。 */
export function buildDecisionClusters(inputs: DecisionClusterInput[]): DecisionClustersReport {
  const aggregated = new Map<string, {
    code: string;
    label: string;
    category: string;
    hits: number;
    runs: string[];
    repeated: boolean;
    deterministicizable: boolean;
    units: string[];
    samples: string[];
    evidence: string[];
    suggestion?: string;
  }>();
  const byRun: DecisionClusterRunSummary[] = [];
  const projectMap = new Map<string, { runs: number; unitCount: number; needsReview: number }>();
  const triageOutcomes: Record<string, number> = {};
  let rawNeedsReview = 0;
  let clusterHits = 0;
  let unmatchedHitsTotal = 0;
  let totalUnits = 0;
  let totalNeedsReview = 0;
  let totalPassed = 0;
  let totalBlocked = 0;
  let triageEntries = 0;
  const unmatchedSamples: string[] = [];

  const add = (
    code: string,
    input: DecisionClusterInput,
    runId: string,
    fields: {
      label: string;
      category: string;
      hits: number;
      units: string[];
      samples: string[];
      evidence: string[];
      deterministicizable: boolean;
      suggestion?: string;
    },
  ): void => {
    const existing = aggregated.get(code) ?? {
      code,
      label: fields.label,
      category: fields.category,
      hits: 0,
      runs: [],
      repeated: false,
      deterministicizable: fields.deterministicizable,
      units: [],
      samples: [],
      evidence: [],
      ...(fields.suggestion ? { suggestion: fields.suggestion } : {}),
    };
    existing.hits += fields.hits;
    if (!existing.runs.includes(runId)) existing.runs.push(runId);
    existing.repeated = existing.repeated || fields.hits > 1 || existing.hits > fields.hits;
    existing.deterministicizable = existing.deterministicizable && fields.deterministicizable;
    existing.suggestion = existing.suggestion ?? fields.suggestion;
    for (const unit of fields.units) if (!existing.units.includes(unit) && existing.units.length < 50) existing.units.push(unit);
    for (const sample of fields.samples) if (!existing.samples.includes(sample) && existing.samples.length < 5) existing.samples.push(sample);
    for (const item of fields.evidence) if (!existing.evidence.includes(item) && existing.evidence.length < 10) existing.evidence.push(item);
    aggregated.set(code, existing);
  };

  for (const input of inputs) {
    const runId = input.runId ?? `run-${byRun.length + 1}`;
    const project = input.project ?? 'unknown';
    const needsReview = reviewNeeds(input);
    const unitCount = reviewUnits(input, needsReview);
    const reviewRate = reviewRateOf(input, needsReview, unitCount);
    totalUnits += unitCount;
    totalNeedsReview += needsReview;
    totalPassed += input.review.passed ?? 0;
    totalBlocked += input.review.blocked ?? 0;
    const entries = input.triage ?? [];
    triageEntries += entries.length;
    for (const entry of entries) triageOutcomes[entry.outcome] = (triageOutcomes[entry.outcome] ?? 0) + 1;
    byRun.push({
      runId,
      project,
      ...(input.createdAt ? { createdAt: input.createdAt } : {}),
      unitCount,
      needsReview,
      reviewRate,
      ...(typeof input.review.passed === 'number' ? { passed: input.review.passed } : {}),
      ...(typeof input.review.blocked === 'number' ? { blocked: input.review.blocked } : {}),
      triaged: entries.length,
    });
    const projectSummary = projectMap.get(project) ?? { runs: 0, unitCount: 0, needsReview: 0 };
    projectSummary.runs += 1;
    projectSummary.unitCount += unitCount;
    projectSummary.needsReview += needsReview;
    projectMap.set(project, projectSummary);

    for (const cluster of input.review.clusters ?? []) {
      const code = normalizeText(cluster.code ?? '') || 'unknown';
      const hits = typeof cluster.hits === 'number' && cluster.hits >= 0 ? cluster.hits : 0;
      rawNeedsReview += hits;
      clusterHits += hits;
      add(code, input, runId, {
        label: cluster.label ?? code,
        category: cluster.category ?? 'unknown',
        hits,
        units: Array.isArray(cluster.units) ? cluster.units : [],
        samples: Array.isArray(cluster.samples) ? cluster.samples : [],
        evidence: Array.isArray(cluster.evidence) ? cluster.evidence : [],
        deterministicizable: cluster.deterministicizable === true,
        ...(cluster.suggestion ? { suggestion: cluster.suggestion } : {}),
      });
    }
    const unmatched = input.review.unmatchedHits ?? 0;
    if (unmatched > 0) {
      rawNeedsReview += unmatched;
      unmatchedHitsTotal += unmatched;
      for (const sample of input.review.unmatchedSamples ?? []) {
        if (!unmatchedSamples.includes(sample) && unmatchedSamples.length < 20) unmatchedSamples.push(sample);
      }
      add('unmatched', input, runId, {
        label: '未归因原因',
        category: 'unknown',
        hits: unmatched,
        units: [],
        samples: input.review.unmatchedSamples ?? [],
        evidence: [],
        deterministicizable: false,
        suggestion: '保留未归因样本供人工归因；不自动转化、不静默丢弃',
      });
    }
  }

  const clusters: DecisionCluster[] = [...aggregated.values()]
    .sort((a, b) => b.hits - a.hits || a.code.localeCompare(b.code))
    .map((cluster) => ({
      ...cluster,
      decision: decisionFor(
        cluster.code,
        cluster.deterministicizable,
        cluster.suggestion,
        cluster.units,
        cluster.samples,
        cluster.evidence,
        cluster.runs[0] ?? 'latest',
      ),
    }));
  const clusterCount = clusters.length;
  const reductionRate = rawNeedsReview > 0 ? round2(((rawNeedsReview - clusterCount) / rawNeedsReview) * 100) : 0;
  const byProject: DecisionClusterProjectSummary[] = [...projectMap.entries()]
    .map(([project, value]) => ({
      project,
      runs: value.runs,
      unitCount: value.unitCount,
      needsReview: value.needsReview,
      reviewRate: value.unitCount > 0 ? round2((value.needsReview / value.unitCount) * 100) : null,
    }))
    .sort((a, b) => a.project.localeCompare(b.project));
  const overallReviewRate = totalUnits > 0 ? round2((totalNeedsReview / totalUnits) * 100) : null;
  const notes = [
    `聚合 ${inputs.length} 次运行：原始 needs_review 计数 ${rawNeedsReview}（归因簇命中 ${clusterHits} / 未归因 ${unmatchedHitsTotal}），去重后最小人工决策项 ${clusterCount}，聚类缩减率 ${reductionRate}%`,
    `人工复核率：总体 ${overallReviewRate ?? '无样本'}%（needs_review ${totalNeedsReview}/${totalUnits} 单元）；可按 byProject / byRun 下钻`,
    `处置记录 ${triageEntries} 条；聚类只做分组与建议，不自动关闭问题、不把未再出现当作已修复`,
  ];
  return {
    schema: 'eyeguard.decision-clusters/1',
    runs: inputs.length,
    rawNeedsReview,
    clusterCount,
    reductionRate,
    triageEntries,
    overall: {
      unitCount: totalUnits,
      needsReview: totalNeedsReview,
      reviewRate: overallReviewRate,
      passed: totalPassed,
      blocked: totalBlocked,
    },
    clusters,
    byRun,
    byProject,
    triageOutcomes,
    notes,
    boundary: DECISION_CLUSTERS_BOUNDARY,
  };
}

export type DecisionCategory = ReviewCategory | 'unknown';
