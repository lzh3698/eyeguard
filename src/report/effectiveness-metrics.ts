// E-404 审查效能指标：从运行结果/归档 triage/缺陷基准报告/真实试点记录复算人工复核率、误报率、漏报率、
// 假通过率、每千次运行人工工单数与自动关闭准确率；基准集与真实试点严格分栏，mock/示例数据不得混入真实试点指标。
import type { BenchmarkReport } from '../benchmark/types.js';

export const EFFECTIVENESS_METRICS_BOUNDARY = '效能指标只基于输入的运行结果、triage 记录、缺陷基准报告与显式标记的真实试点记录做确定性复算；缺陷基准（仓内夹具/示例）与真实试点严格分栏，mock/示例/未授权记录不计入真实试点；没有样本时指标为 null 而非 0，自动关闭未接入时不伪造准确率。';

export interface MetricsTriageEntry {
  unit?: string;
  outcome: string;
}

export interface MetricsRunInput {
  runId?: string;
  project?: string;
  createdAt?: string;
  verdict?: string;
  summary?: { passed?: number; needsReview?: number; blocked?: number };
  review?: {
    unitCount?: number;
    needsReview?: number;
    passed?: number;
    blocked?: number;
    reviewRate?: number;
  };
  triage?: { entries?: MetricsTriageEntry[] };
}

export interface PilotRecordInput {
  id?: string;
  project?: string;
  date?: string;
  source?: string;
  kind?: string;
  example?: boolean;
  nonExample?: boolean;
  authorized?: boolean;
  reportedFindings?: number;
  confirmedDefects?: number;
  falsePositives?: number;
  missedDefects?: number;
  manualReviewedFindings?: number;
  autoClosedFindings?: number;
  autoClosedCorrect?: number;
}

export interface EffectivenessMetricsInput {
  runs?: MetricsRunInput[];
  benchmark?: BenchmarkReport;
  benchmarkLabel?: string;
  pilots?: PilotRecordInput[];
}

export interface EffectivenessMetricsReport {
  schema: 'eyeguard.effectiveness-metrics/1';
  runs: {
    count: number;
    unitCount: number;
    needsReview: number;
    reviewRate: number | null;
    manualTicketsPer1000Runs: number | null;
    verdicts: { pass: number; needs_review: number; blocked: number; other: number };
    byProject: Array<{ project: string; runs: number; unitCount: number; needsReview: number; reviewRate: number | null; manualTicketsPer1000Runs: number | null }>;
    byDay: Array<{ date: string; runs: number; unitCount: number; needsReview: number; reviewRate: number | null }>;
  };
  triage: {
    entries: number;
    defect: number;
    falsePositive: number;
    byDesign: number;
    notReproducible: number;
    falsePositiveRate: number | null;
  };
  benchmark: {
    present: boolean;
    label?: string;
    gatePassed?: boolean;
    totalVariants?: number;
    recall?: number;
    falsePassRate?: number;
    falsePositiveRate?: number;
    localizationAccuracy?: number;
    evidenceCompleteness?: number;
    byDomain?: Record<string, { total: number; detected: number; falsePass: number; falsePositive: number; blocked: number }>;
  };
  realPilot: {
    samples: number;
    accepted: number;
    rejected: number;
    rejectedReasons: Record<string, number>;
    reportedFindings: number;
    confirmedDefects: number;
    falsePositives: number;
    missedDefects: number;
    falsePositiveRate: number | null;
    missedDefectRate: number | null;
    manualReviewRate: number | null;
    autoCloseAccuracy: number | null;
    note: string;
  };
  notes: string[];
  boundary: string;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function percent(numerator: number, denominator: number): number | null {
  return denominator > 0 ? round2((numerator / denominator) * 100) : null;
}

function runNeedsReview(run: MetricsRunInput): number {
  return run.review?.needsReview ?? run.summary?.needsReview ?? 0;
}

function runUnitCount(run: MetricsRunInput, needsReview: number): number {
  return run.review?.unitCount ?? (needsReview > 0 ? needsReview : 0);
}

function runVerdict(run: MetricsRunInput): 'pass' | 'needs_review' | 'blocked' | 'other' {
  if (run.verdict === 'pass') return 'pass';
  if (run.verdict === 'needs_review') return 'needs_review';
  if (run.verdict === 'blocked') return 'blocked';
  if ((run.summary?.blocked ?? run.review?.blocked ?? 0) > 0) return 'blocked';
  if ((run.review?.needsReview ?? run.summary?.needsReview ?? 0) > 0) return 'needs_review';
  if ((run.review?.passed ?? run.summary?.passed ?? 0) > 0) return 'pass';
  return 'other';
}

function dayOf(createdAt: string | undefined): string | undefined {
  if (!createdAt) return undefined;
  const match = /^(\d{4}-\d{2}-\d{2})/.exec(createdAt);
  return match?.[1];
}

function isRealPilotRecord(record: PilotRecordInput): { accepted: boolean; reason?: string } {
  if (!record || typeof record !== 'object') return { accepted: false, reason: 'invalid_record' };
  if (record.example === true || record.source === 'example' || record.source === 'mock' || record.kind === 'example' || record.kind === 'mock') {
    return { accepted: false, reason: 'example_or_mock_not_real_pilot' };
  }
  if (record.source !== 'real_pilot' && record.kind !== 'real_pilot') {
    return { accepted: false, reason: 'missing_real_pilot_source' };
  }
  if (record.nonExample !== true) return { accepted: false, reason: 'non_example_not_declared' };
  if (record.authorized !== true) return { accepted: false, reason: 'authorization_not_declared' };
  const numericFields: Array<keyof PilotRecordInput> = [
    'reportedFindings', 'confirmedDefects', 'falsePositives', 'missedDefects',
    'manualReviewedFindings', 'autoClosedFindings', 'autoClosedCorrect',
  ];
  for (const field of numericFields) {
    const value = record[field];
    if (value !== undefined && (typeof value !== 'number' || !Number.isFinite(value) || value < 0)) {
      return { accepted: false, reason: `invalid_${String(field)}` };
    }
  }
  if (typeof record.project !== 'string' || !record.project.trim()) return { accepted: false, reason: 'missing_project' };
  if (typeof record.date !== 'string' || !/^\d{4}-\d{2}-\d{2}/.test(record.date)) return { accepted: false, reason: 'missing_date' };
  return { accepted: true };
}

/** 确定性复算全部效能指标；同输入重复调用得到完全一致的报告。 */
export function computeEffectivenessMetrics(input: EffectivenessMetricsInput): EffectivenessMetricsReport {
  const runs = input.runs ?? [];
  const verdicts = { pass: 0, needs_review: 0, blocked: 0, other: 0 };
  const projectMap = new Map<string, { runs: number; unitCount: number; needsReview: number }>();
  const dayMap = new Map<string, { runs: number; unitCount: number; needsReview: number }>();
  let totalUnits = 0;
  let totalNeedsReview = 0;
  let triageEntries = 0;
  let defect = 0;
  let falsePositive = 0;
  let byDesign = 0;
  let notReproducible = 0;
  for (const run of runs) {
    const needsReview = runNeedsReview(run);
    const units = runUnitCount(run, needsReview);
    totalUnits += units;
    totalNeedsReview += needsReview;
    verdicts[runVerdict(run)] += 1;
    const project = run.project?.trim() || 'unknown';
    const p = projectMap.get(project) ?? { runs: 0, unitCount: 0, needsReview: 0 };
    p.runs += 1;
    p.unitCount += units;
    p.needsReview += needsReview;
    projectMap.set(project, p);
    const day = dayOf(run.createdAt);
    if (day) {
      const d = dayMap.get(day) ?? { runs: 0, unitCount: 0, needsReview: 0 };
      d.runs += 1;
      d.unitCount += units;
      d.needsReview += needsReview;
      dayMap.set(day, d);
    }
    for (const entry of run.triage?.entries ?? []) {
      triageEntries += 1;
      if (entry.outcome === 'defect') defect += 1;
      else if (entry.outcome === 'false_positive') falsePositive += 1;
      else if (entry.outcome === 'by_design') byDesign += 1;
      else if (entry.outcome === 'not_reproducible') notReproducible += 1;
    }
  }
  const triagedUnits = defect + falsePositive + byDesign + notReproducible;
  const byProject = [...projectMap.entries()]
    .map(([project, value]) => ({
      project,
      runs: value.runs,
      unitCount: value.unitCount,
      needsReview: value.needsReview,
      reviewRate: percent(value.needsReview, value.unitCount),
      manualTicketsPer1000Runs: value.runs > 0 ? round2((value.needsReview / value.runs) * 1000) : null,
    }))
    .sort((a, b) => a.project.localeCompare(b.project));
  const byDay = [...dayMap.entries()]
    .map(([date, value]) => ({
      date,
      runs: value.runs,
      unitCount: value.unitCount,
      needsReview: value.needsReview,
      reviewRate: percent(value.needsReview, value.unitCount),
    }))
    .sort((a, b) => a.date.localeCompare(b.date));

  const benchmarkReport = input.benchmark;
  const benchmark: EffectivenessMetricsReport['benchmark'] = benchmarkReport
    ? {
      present: true,
      ...(input.benchmarkLabel ? { label: input.benchmarkLabel } : {}),
      gatePassed: benchmarkReport.gate?.passed === true,
      totalVariants: benchmarkReport.metrics?.totalVariants,
      recall: benchmarkReport.metrics?.recall,
      falsePassRate: benchmarkReport.metrics?.falsePassRate,
      falsePositiveRate: benchmarkReport.metrics?.falsePositiveRate,
      localizationAccuracy: benchmarkReport.metrics?.localizationAccuracy,
      evidenceCompleteness: benchmarkReport.metrics?.evidenceCompleteness,
      ...(benchmarkReport.domains ? { byDomain: benchmarkReport.domains } : {}),
    }
    : { present: false };

  const pilotRecords = input.pilots ?? [];
  const rejectedReasons: Record<string, number> = {};
  let accepted = 0;
  let rejected = 0;
  let reportedFindings = 0;
  let confirmedDefects = 0;
  let pilotFalsePositives = 0;
  let missedDefects = 0;
  let manualReviewedFindings = 0;
  let autoClosedFindings = 0;
  let autoClosedCorrect = 0;
  for (const record of pilotRecords) {
    const validation = isRealPilotRecord(record);
    if (!validation.accepted) {
      rejected += 1;
      const reason = validation.reason ?? 'invalid_record';
      rejectedReasons[reason] = (rejectedReasons[reason] ?? 0) + 1;
      continue;
    }
    accepted += 1;
    reportedFindings += record.reportedFindings ?? 0;
    confirmedDefects += record.confirmedDefects ?? 0;
    pilotFalsePositives += record.falsePositives ?? 0;
    missedDefects += record.missedDefects ?? 0;
    manualReviewedFindings += record.manualReviewedFindings ?? 0;
    autoClosedFindings += record.autoClosedFindings ?? 0;
    autoClosedCorrect += record.autoClosedCorrect ?? 0;
  }
  const realPilot: EffectivenessMetricsReport['realPilot'] = {
    samples: pilotRecords.length,
    accepted,
    rejected,
    rejectedReasons,
    reportedFindings,
    confirmedDefects,
    falsePositives: pilotFalsePositives,
    missedDefects,
    falsePositiveRate: percent(pilotFalsePositives, reportedFindings),
    missedDefectRate: percent(missedDefects, confirmedDefects + missedDefects),
    manualReviewRate: percent(manualReviewedFindings, reportedFindings),
    autoCloseAccuracy: percent(autoClosedCorrect, autoClosedFindings),
    note: accepted === 0
      ? '尚无通过校验的真实试点记录（需 source=real_pilot、nonExample=true、authorized=true 且非 example/mock）；真实试点指标保持 null，不混入示例/基准数据'
      : `已接受 ${accepted} 条真实试点记录，拒绝 ${rejected} 条示例/mock/未授权/不完整记录；指标仅基于已接受记录求和复算`,
  };

  const notes = [
    `运行 ${runs.length} 次：单元 ${totalUnits}，needs_review ${totalNeedsReview}，人工复核率 ${percent(totalNeedsReview, totalUnits) ?? '无样本'}%，每千次运行人工工单 ${runs.length > 0 ? round2((totalNeedsReview / runs.length) * 1000) : '无样本'}`,
    `triage ${triageEntries} 条：误报率 ${percent(falsePositive, triagedUnits) ?? '无样本'}%（false_positive ${falsePositive}/已处置单元 ${triagedUnits}）`,
    benchmarkReport
      ? `缺陷基准 ${input.benchmarkLabel ?? benchmarkReport.name ?? ''}：recall ${benchmarkReport.metrics?.recall}% / falsePass ${benchmarkReport.metrics?.falsePassRate}% / falsePositive ${benchmarkReport.metrics?.falsePositiveRate}%`
      : '未提供缺陷基准报告：基准指标不可用（保持未提供状态，不以示例冒充）',
    `真实试点：接受 ${accepted} 条 / 拒绝 ${rejected} 条；示例与基准数据不计入真实试点`,
    '自动关闭准确率仅从真实试点记录的 autoClosedFindings/autoClosedCorrect 复算；E-305 自动关闭未接入且无样本时为 null',
  ];
  return {
    schema: 'eyeguard.effectiveness-metrics/1',
    runs: {
      count: runs.length,
      unitCount: totalUnits,
      needsReview: totalNeedsReview,
      reviewRate: percent(totalNeedsReview, totalUnits),
      manualTicketsPer1000Runs: runs.length > 0 ? round2((totalNeedsReview / runs.length) * 1000) : null,
      verdicts,
      byProject,
      byDay,
    },
    triage: {
      entries: triageEntries,
      defect,
      falsePositive,
      byDesign,
      notReproducible,
      falsePositiveRate: percent(falsePositive, triagedUnits),
    },
    benchmark,
    realPilot,
    notes,
    boundary: EFFECTIVENESS_METRICS_BOUNDARY,
  };
}
