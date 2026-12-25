import test from 'node:test';
import assert from 'node:assert/strict';

import { analyzeReviewDeterminization, DETERMINIZATION_BOUNDARY, type DeterminizationInput } from '../src/report/determinization.js';
import type { ReviewCluster } from '../src/types.js';

function cluster(overrides: Partial<ReviewCluster> & { code: string; label: string }): ReviewCluster {
  return {
    category: 'checks',
    hits: 1,
    units: ['scene:main'],
    repeated: false,
    deterministicizable: false,
    samples: ['sample'],
    evidence: ['evidence'],
    ...overrides,
  } as ReviewCluster;
}

function input(runId: string, clusters: ReviewCluster[], extra: Partial<DeterminizationInput['review']> = {}): DeterminizationInput {
  return {
    runId,
    review: {
      clusters,
      unmatchedHits: 0,
      unmatchedSamples: [],
      needsReview: 0,
      unitCount: clusters.reduce((sum, item) => sum + item.hits, 0),
      ...extra,
    },
  };
}

test('E-105 needs_review 确定性化：高频原因 Top N、类别排序与共享占比', () => {
  const report = analyzeReviewDeterminization([
    input('run-1', [
      cluster({ code: 'checks-uncompiled', label: '检查项无法编译', hits: 5, deterministicizable: true, repeated: true, suggestion: '补齐 expr' }),
      cluster({ code: 'vision-unknown', label: '视觉结论需人工复核', hits: 3, category: 'vision', deterministicizable: false, suggestion: '补充确定性规则' }),
      cluster({ code: 'state-order', label: '状态顺序复核', hits: 2, category: 'checks', deterministicizable: true }),
    ]),
    input('run-2', [
      cluster({ code: 'checks-uncompiled', label: '检查项无法编译', hits: 2, deterministicizable: true, units: ['scene:other'], samples: ['other sample'] }),
      cluster({ code: 'vision-unknown', label: '视觉结论需人工复核', hits: 1, category: 'vision', deterministicizable: false }),
    ], { unmatchedHits: 2, unmatchedSamples: ['未知原因 A', '未知原因 A', '未知原因 B'] }),
  ]);
  assert.equal(report.schema, 'eyeguard.determinization/1');
  assert.equal(report.reports, 2);
  assert.equal(report.totalHits, 15);
  assert.equal(report.unmatchedHits, 2);
  assert.deepEqual(report.unmatchedSamples, ['未知原因 A', '未知原因 B']);
  assert.equal(report.topReasons.length, 3);
  assert.deepEqual(report.topReasons.map((item) => [item.code, item.hits]), [
    ['checks-uncompiled', 7],
    ['vision-unknown', 4],
    ['state-order', 2],
  ]);
  assert.equal(report.topReasons[0]?.share, 46.67);
  assert.equal(report.topReasons[0]?.repeated, true);
  assert.equal(report.topReasons[0]?.mechanism, 'deterministic_check');
  assert.equal(report.topReasons[2]?.mechanism, 'state_machine');
  assert.equal(report.topReasons[1]?.mechanism, 'manual');
  assert.equal(report.deterministicizableHits, 9);
  assert.equal(report.convertedHits, 9);
  assert.equal(report.manualHits, 6);
  assert.equal(report.conversions.length, 2);
  const state = report.conversions.find((item) => item.code === 'state-order');
  assert.equal(state?.mechanism, 'state_machine');
  assert.match(state?.target ?? '', /state_machine/);
  assert.match(state?.regressionGuard ?? '', /recall 不得下降/);
  const uncompiled = report.conversions.find((item) => item.code === 'checks-uncompiled');
  assert.deepEqual(uncompiled?.units, ['scene:main', 'scene:other']);
  assert.equal(uncompiled?.suggestion, '补齐 expr');
  assert.equal(report.manual.length, 2);
  assert.ok(report.manual.some((item) => item.code === 'vision-unknown' && item.reason.includes('保留 needs_review')));
  assert.ok(report.manual.some((item) => item.code === 'unmatched' && item.reason.includes('不自动转化')));
  assert.equal(report.notes.length, 3);
  assert.match(report.boundary, /不静默改为通过/);
  assert.equal(DETERMINIZATION_BOUNDARY, report.boundary);
});

test('E-105 转化机制映射、Top N 截断、空输入与不可确定性化保守合并', () => {
  const report = analyzeReviewDeterminization([
    input('run', [
      cluster({ code: 'sum-total', label: '金额守恒复核', hits: 4, category: 'checks', deterministicizable: true }),
      cluster({ code: 'baseline-missing', label: '基线待批准', hits: 3, category: 'baseline', deterministicizable: true }),
      cluster({ code: 'mixed', label: '混合原因', hits: 2, deterministicizable: true }),
      cluster({ code: 'unmatched-cluster', label: '人工审美', hits: 9, category: 'vision', deterministicizable: false }),
    ]),
  ], { topN: 2 });
  assert.equal(report.topReasons.length, 2);
  assert.equal(report.topReasons[0]?.code, 'unmatched-cluster');
  assert.equal(report.topReasons[1]?.code, 'sum-total');
  const conversions = Object.fromEntries(report.conversions.map((item) => [item.code, item.mechanism]));
  assert.equal(conversions['sum-total'], 'invariant');
  assert.equal(conversions['baseline-missing'], 'template');
  assert.equal(conversions.mixed, 'deterministic_check');
  const defaultTop = analyzeReviewDeterminization([input('run', [cluster({ code: 'a', label: 'A', hits: 1, deterministicizable: true })])], { topN: 0 });
  assert.equal(defaultTop.topN, 10);
  const conservative = analyzeReviewDeterminization([
    input('run-1', [cluster({ code: 'same', label: '同码原因', hits: 2, deterministicizable: true })]),
    input('run-2', [cluster({ code: 'same', label: '同码原因', hits: 3, deterministicizable: false })]),
  ]);
  assert.equal(conservative.conversions.length, 0);
  assert.equal(conservative.manualHits, 5);
  const empty = analyzeReviewDeterminization([]);
  assert.equal(empty.totalHits, 0);
  assert.equal(empty.topReasons.length, 0);
  assert.equal(empty.conversions.length, 0);
  assert.equal(empty.manual.length, 0);
  assert.match(empty.notes[0] ?? '', /聚合 0 份/);
});
