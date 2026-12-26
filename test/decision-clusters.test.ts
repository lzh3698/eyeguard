import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DECISION_CLUSTERS_BOUNDARY,
  buildDecisionClusters,
  type DecisionClusterInput,
} from '../src/report/decision-clusters.js';

function review(overrides: Partial<DecisionClusterInput['review']> = {}): DecisionClusterInput['review'] {
  return {
    clusters: [],
    unmatchedHits: 0,
    unmatchedSamples: [],
    unitCount: 10,
    needsReview: 3,
    passed: 7,
    blocked: 0,
    ...overrides,
  };
}

test('decision-clusters：跨运行合并同类 needs_review，保留最小证据与决策入口', () => {
  const report = buildDecisionClusters([
    {
      runId: 'run-1',
      project: 'proj-a',
      createdAt: '2026-12-25T00:00:00.000Z',
      review: review({
        clusters: [
          {
            code: 'checks-uncompiled',
            label: '检查项无法编译',
            category: 'checks',
            hits: 3,
            units: ['scene:a', 'scene:b'],
            repeated: true,
            deterministicizable: true,
            suggestion: '补齐 expr',
            samples: ['样例 1'],
            evidence: ['scenes/a'],
          },
          {
            code: 'vision-unknown',
            label: '视觉待复核',
            category: 'vision',
            hits: 1,
            units: ['scene:c'],
            repeated: false,
            deterministicizable: false,
            samples: ['视觉样例'],
            evidence: ['scenes/c'],
          },
        ],
      }),
      triage: [{ unit: 'scene:a', outcome: 'defect' }],
    },
    {
      runId: 'run-2',
      project: 'proj-b',
      createdAt: '2026-12-26T00:00:00.000Z',
      review: review({
        clusters: [
          {
            code: 'checks-uncompiled',
            label: '检查项无法编译',
            category: 'checks',
            hits: 2,
            units: ['scene:a', 'scene:d'],
            repeated: true,
            deterministicizable: true,
            samples: ['样例 2'],
            evidence: ['scenes/d'],
          },
        ],
        unmatchedHits: 2,
        unmatchedSamples: ['未归因原因 X'],
        unitCount: 20,
        needsReview: 4,
      }),
    },
  ]);
  assert.equal(report.schema, 'eyeguard.decision-clusters/1');
  assert.equal(report.runs, 2);
  assert.equal(report.rawNeedsReview, 8);
  assert.equal(report.clusterCount, 3);
  assert.equal(report.clusters[0]!.code, 'checks-uncompiled');
  assert.equal(report.clusters[0]!.hits, 5);
  assert.deepEqual(report.clusters[0]!.runs, ['run-1', 'run-2']);
  assert.deepEqual(report.clusters[0]!.units, ['scene:a', 'scene:b', 'scene:d']);
  assert.equal(report.clusters[0]!.decision.command, 'eyeguard triage --run run-1 --unit "scene:a" --outcome <defect|false_positive|by_design|not_reproducible>');
  assert.ok(report.clusters[0]!.decision.minimalEvidence.includes('scenes/a'));
  assert.equal(report.clusters.some((cluster) => cluster.code === 'unmatched' && cluster.hits === 2), true);
  assert.equal(report.triageEntries, 1);
  assert.deepEqual(report.triageOutcomes, { defect: 1 });
  assert.equal(report.overall.unitCount, 30);
  assert.equal(report.overall.needsReview, 7);
  assert.equal(report.overall.reviewRate, 23.33);
  assert.equal(report.byProject.length, 2);
  assert.equal(report.byProject.find((item) => item.project === 'proj-b')?.reviewRate, 20);
  assert.equal(report.notes.some((note) => note.includes('不自动关闭')), true);
  assert.equal(report.boundary, DECISION_CLUSTERS_BOUNDARY);
});

test('decision-clusters：空白/空输入与缺省字段安全降级，零样本复核率为 null', () => {
  const empty = buildDecisionClusters([]);
  assert.equal(empty.runs, 0);
  assert.equal(empty.rawNeedsReview, 0);
  assert.equal(empty.clusterCount, 0);
  assert.equal(empty.reductionRate, 0);
  assert.equal(empty.overall.reviewRate, null);
  assert.deepEqual(empty.byProject, []);

  const minimal = buildDecisionClusters([{
    review: {
      clusters: [{ code: '  ', hits: 1 }],
      unitCount: 0,
      needsReview: 0,
    },
  }]);
  assert.equal(minimal.clusters[0]!.code, 'unknown');
  assert.equal(minimal.byRun[0]!.reviewRate, null);
  assert.equal(minimal.overall.reviewRate, null);
  assert.equal(minimal.clusters[0]!.decision.command.includes('eyeguard triage'), true);
});
