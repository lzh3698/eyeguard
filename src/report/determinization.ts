// E-105 needs_review 确定性化：汇总高频复核原因，区分可形式化类别并输出转化清单与人工保留项。
// 转化只给出确定性机制/目标建议与回归守卫，不自动把未转化的人工原因静默改为 pass。
import type { ReviewReport } from '../types.js';

export const DETERMINIZATION_BOUNDARY = '确定性化统计只基于运行内 review 归因簇与未归因原因文本：可形式化项输出不变量/状态机/模板/确定性检查转化清单；不可形式化或未归因项保持人工复核，不静默改为通过，也不宣称转化后已证明所有业务正确。';

export type DeterminizationMechanism = 'deterministic_check' | 'invariant' | 'state_machine' | 'template' | 'manual';

export interface DeterminizationInput {
  runId?: string;
  review: Pick<ReviewReport, 'clusters' | 'unmatchedHits' | 'unmatchedSamples' | 'needsReview' | 'unitCount'>;
}

export interface DeterminizationTopReason {
  code: string;
  label: string;
  category: string;
  hits: number;
  share: number;
  deterministicizable: boolean;
  mechanism: DeterminizationMechanism;
  repeated: boolean;
  example?: string;
  suggestion?: string;
}

export interface DeterminizationConversion {
  code: string;
  label: string;
  category: string;
  mechanism: Exclude<DeterminizationMechanism, 'manual'>;
  hits: number;
  units: string[];
  target: string;
  suggestion: string;
  regressionGuard: string;
}

export interface DeterminizationManualItem {
  code: string;
  label: string;
  category: string;
  hits: number;
  reason: string;
  suggestion?: string;
}

export interface DeterminizationReport {
  schema: 'eyeguard.determinization/1';
  topN: number;
  reports: number;
  totalHits: number;
  unmatchedHits: number;
  unmatchedSamples: string[];
  deterministicizableHits: number;
  convertedHits: number;
  manualHits: number;
  topReasons: DeterminizationTopReason[];
  conversions: DeterminizationConversion[];
  manual: DeterminizationManualItem[];
  notes: string[];
  boundary: string;
}

function mechanismFor(code: string, category: string): Exclude<DeterminizationMechanism, 'manual'> {
  const text = `${code} ${category}`.toLowerCase();
  if (/state|transition|order|lifecycle/.test(text)) return 'state_machine';
  if (/sum|conserv|idempot|invariant|metamorphic|race|permission|error/.test(text)) return 'invariant';
  if (/baseline|spec|exception|template|contract|coverage/.test(text)) return 'template';
  return 'deterministic_check';
}

function conversionTarget(mechanism: Exclude<DeterminizationMechanism, 'manual'>, category: string): string {
  switch (mechanism) {
    case 'state_machine':
      return 'scenes[].templates[kind=state_machine] 或 metamorphic 状态关系';
    case 'invariant':
      return 'scenes[].templates（sum_conservation/idempotent/metamorphic/oracle）与不变量断言';
    case 'template':
      return `review_coverage/contract/基线/规格模板配置（category=${category}）`;
    case 'deterministic_check':
      return 'scenes[].checks[type=deterministic/protocol/metric] 或 E-102/E-104 客观预言机';
  }
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

interface AggregatedCluster {
  code: string;
  label: string;
  category: string;
  hits: number;
  repeated: boolean;
  deterministicizable: boolean;
  suggestion?: string;
  units: string[];
  samples: string[];
}

/** 每轮输出高频 needs_review 原因 Top N、转化清单与保留人工项；输入可来自多次运行 review 报告。 */
export function analyzeReviewDeterminization(
  inputs: DeterminizationInput[],
  options: { topN?: number } = {},
): DeterminizationReport {
  const topN = Number.isInteger(options.topN) && (options.topN as number) > 0 ? options.topN as number : 10;
  const aggregated = new Map<string, AggregatedCluster>();
  let unmatchedHits = 0;
  const unmatchedSamples: string[] = [];
  for (const input of inputs) {
    const review = input.review;
    unmatchedHits += review.unmatchedHits ?? 0;
    for (const sample of review.unmatchedSamples ?? []) {
      if (unmatchedSamples.length < 20 && !unmatchedSamples.includes(sample)) unmatchedSamples.push(sample);
    }
    for (const cluster of review.clusters ?? []) {
      const existing = aggregated.get(cluster.code) ?? {
        code: cluster.code,
        label: cluster.label,
        category: cluster.category,
        hits: 0,
        repeated: false,
        deterministicizable: cluster.deterministicizable,
        ...(cluster.suggestion ? { suggestion: cluster.suggestion } : {}),
        units: [],
        samples: [],
      };
      existing.hits += cluster.hits;
      existing.repeated = existing.repeated || cluster.repeated;
      // 同一 code 只要任一来源标记可确定性化且所有来源均可，按可形式化统计更保守；只要出现不可形式化则保留人工。
      existing.deterministicizable = existing.deterministicizable && cluster.deterministicizable;
      existing.suggestion = existing.suggestion ?? cluster.suggestion;
      for (const unit of cluster.units ?? []) if (!existing.units.includes(unit) && existing.units.length < 50) existing.units.push(unit);
      for (const sample of cluster.samples ?? []) if (!existing.samples.includes(sample) && existing.samples.length < 5) existing.samples.push(sample);
      aggregated.set(cluster.code, existing);
    }
  }
  const clusters = [...aggregated.values()].sort((a, b) => b.hits - a.hits || a.code.localeCompare(b.code));
  const totalClusterHits = clusters.reduce((sum, cluster) => sum + cluster.hits, 0);
  const totalHits = totalClusterHits + unmatchedHits;
  const topReasons: DeterminizationTopReason[] = clusters.slice(0, topN).map((cluster) => ({
    code: cluster.code,
    label: cluster.label,
    category: cluster.category,
    hits: cluster.hits,
    share: totalHits > 0 ? round2((cluster.hits / totalHits) * 100) : 0,
    deterministicizable: cluster.deterministicizable,
    mechanism: cluster.deterministicizable ? mechanismFor(cluster.code, cluster.category) : 'manual',
    repeated: cluster.repeated,
    ...(cluster.samples[0] ? { example: cluster.samples[0] } : {}),
    ...(cluster.suggestion ? { suggestion: cluster.suggestion } : {}),
  }));
  const conversions: DeterminizationConversion[] = clusters
    .filter((cluster) => cluster.deterministicizable)
    .map((cluster) => {
      const mechanism = mechanismFor(cluster.code, cluster.category);
      return {
        code: cluster.code,
        label: cluster.label,
        category: cluster.category,
        mechanism,
        hits: cluster.hits,
        units: cluster.units,
        target: conversionTarget(mechanism, cluster.category),
        suggestion: cluster.suggestion ?? `将 ${cluster.label} 转为 ${mechanism} 确定性检查并纳入规格/覆盖门禁`,
        regressionGuard: '转化后必须重跑缺陷基准集，recall 不得下降且不得出现 false pass；未转化原因保持 needs_review',
      };
    });
  const manual: DeterminizationManualItem[] = [
    ...clusters.filter((cluster) => !cluster.deterministicizable).map((cluster) => ({
      code: cluster.code,
      label: cluster.label,
      category: cluster.category,
      hits: cluster.hits,
      reason: '不可确定性化或依赖模型/人工语义判断，保留 needs_review 人工复核',
      ...(cluster.suggestion ? { suggestion: cluster.suggestion } : {}),
    })),
    ...(unmatchedHits > 0 ? [{
      code: 'unmatched',
      label: '未归因原因',
      category: 'unknown',
      hits: unmatchedHits,
      reason: '原因模板未匹配，必须保留样本供人工归因，不自动转化或静默丢弃',
      ...(unmatchedSamples[0] ? { suggestion: `样本：${unmatchedSamples[0]}` } : {}),
    }] : []),
  ];
  const deterministicizableHits = clusters.filter((cluster) => cluster.deterministicizable).reduce((sum, cluster) => sum + cluster.hits, 0);
  const convertedHits = conversions.reduce((sum, item) => sum + item.hits, 0);
  const manualHits = totalHits - convertedHits;
  const notes = [
    `聚合 ${inputs.length} 份运行 review 报告：原因命中 ${totalHits}（归因簇 ${totalClusterHits} / 未归因 ${unmatchedHits}），Top ${Math.min(topN, topReasons.length)} 已输出`,
    `可确定性化 ${deterministicizableHits} 命中（转化清单 ${conversions.length} 类 / ${convertedHits} 命中），保留人工 ${manualHits} 命中`,
    '转化清单为可执行配置/预言机目标建议并附回归守卫；未自动修改配置，未转化原因保持 needs_review，不引入静默通过',
  ];
  return {
    schema: 'eyeguard.determinization/1',
    topN,
    reports: inputs.length,
    totalHits,
    unmatchedHits,
    unmatchedSamples,
    deterministicizableHits,
    convertedHits,
    manualHits,
    topReasons,
    conversions,
    manual,
    notes,
    boundary: DETERMINIZATION_BOUNDARY,
  };
}