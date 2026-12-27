import test from 'node:test';
import assert from 'node:assert/strict';
import type { BenchmarkReport } from '../src/benchmark/types.js';
import {
  EFFECTIVENESS_METRICS_BOUNDARY,
  computeEffectivenessMetrics,
  type PilotRecordInput,
} from '../src/report/effectiveness-metrics.js';

function benchmarkReport(overrides: Partial<BenchmarkReport> = {}): BenchmarkReport {
  return {
    schema: 'eyeguard.benchmark/1',
    name: 'unit-bench',
    gate: { passed: true, reasons: [], coreFalsePassCategories: [] },
    metrics: {
      totalVariants: 22,
      executed: 22,
      blocked: 0,
      errors: 0,
      defects: 11,
      controls: 11,
      detected: 11,
      missed: 0,
      falsePass: 0,
      falsePositive: 0,
      recall: 100,
      falsePassRate: 0,
      falsePositiveRate: 0,
      localizationAccuracy: 90.91,
      rootCauseExpected: 0,
      rootCauseAccuracy: 0,
      evidenceCompleteness: 100,
    },
    categories: [],
    domains: { api: { total: 2, detected: 2, falsePass: 0, falsePositive: 0, blocked: 0 } },
    variants: [],
    notes: [],
    boundary: 'benchmark-boundary',
    ...overrides,
  };
}

test('effectiveness-metrics：运行/triage/基准/真实试点复算并严格分栏', () => {
  const pilots: PilotRecordInput[] = [
    {
      source: 'real_pilot',
      project: 'pilot-a',
      date: '2026-12-20',
      nonExample: true,
      authorized: true,
      reportedFindings: 10,
      confirmedDefects: 8,
      falsePositives: 2,
      missedDefects: 1,
      manualReviewedFindings: 5,
      autoClosedFindings: 4,
      autoClosedCorrect: 3,
    },
    { source: 'mock', project: 'mock-p', date: '2026-12-20', nonExample: true, authorized: true },
    { source: 'real_pilot', project: 'example-p', date: '2026-12-20', nonExample: true, authorized: true, example: true },
    { source: 'real_pilot', project: 'unauth-p', date: '2026-12-20', nonExample: true, authorized: false },
    { source: 'real_pilot', project: 'no-flag', date: '2026-12-20', authorized: true },
    { source: 'real_pilot', project: 'bad-number', date: '2026-12-20', nonExample: true, authorized: true, reportedFindings: -1 },
  ];
  const input = {
    runs: [
      {
        runId: 'r1',
        project: 'proj-a',
        createdAt: '2026-12-25T01:00:00.000Z',
        verdict: 'needs_review',
        review: { unitCount: 10, needsReview: 3, passed: 7, blocked: 0 },
        triage: { entries: [{ unit: 'u1', outcome: 'defect' }, { unit: 'u2', outcome: 'false_positive' }] },
      },
      {
        runId: 'r2',
        project: 'proj-b',
        createdAt: '2026-12-26T01:00:00.000Z',
        verdict: 'pass',
        summary: { passed: 2, needsReview: 0, blocked: 0 },
      },
      {
        runId: 'r3',
        project: 'proj-a',
        createdAt: '2026-12-26T02:00:00.000Z',
        verdict: 'blocked',
        review: { unitCount: 0, needsReview: 0 },
      },
    ],
    benchmark: benchmarkReport(),
    benchmarkLabel: 'seeded',
    pilots,
  };
  const report = computeEffectivenessMetrics(input);
  assert.equal(report.schema, 'eyeguard.effectiveness-metrics/1');
  assert.equal(report.boundary, EFFECTIVENESS_METRICS_BOUNDARY);
  assert.equal(report.runs.count, 3);
  assert.equal(report.runs.unitCount, 10);
  assert.equal(report.runs.needsReview, 3);
  assert.equal(report.runs.reviewRate, 30);
  assert.equal(report.runs.manualTicketsPer1000Runs, 1000);
  assert.deepEqual(report.runs.verdicts, { pass: 1, needs_review: 1, blocked: 1, other: 0 });
  assert.equal(report.runs.byProject.find((item) => item.project === 'proj-a')?.reviewRate, 30);
  assert.equal(report.runs.byProject.find((item) => item.project === 'proj-b')?.manualTicketsPer1000Runs, 0);
  assert.equal(report.runs.byDay.length, 2);
  assert.equal(report.triage.entries, 2);
  assert.equal(report.triage.falsePositive, 1);
  assert.equal(report.triage.falsePositiveRate, 50);
  assert.equal(report.benchmark.present, true);
  assert.equal(report.benchmark.recall, 100);
  assert.equal(report.benchmark.falsePassRate, 0);
  assert.equal(report.benchmark.gatePassed, true);
  assert.equal(report.realPilot.samples, 6);
  assert.equal(report.realPilot.accepted, 1);
  assert.equal(report.realPilot.rejected, 5);
  assert.equal(report.realPilot.rejectedReasons.example_or_mock_not_real_pilot, 2);
  assert.equal(report.realPilot.rejectedReasons.authorization_not_declared, 1);
  assert.equal(report.realPilot.rejectedReasons.non_example_not_declared, 1);
  assert.equal(report.realPilot.rejectedReasons.invalid_reportedFindings, 1);
  assert.equal(report.realPilot.falsePositiveRate, 20);
  assert.equal(report.realPilot.missedDefectRate, 11.11);
  assert.equal(report.realPilot.manualReviewRate, 50);
  assert.equal(report.realPilot.autoCloseAccuracy, 75);
  // 可复算：同输入重复调用完全一致
  assert.deepEqual(computeEffectivenessMetrics(input), report);
});

test('effectiveness-metrics：无样本时指标为 null，不把基准/空数据冒充真实试点', () => {
  const empty = computeEffectivenessMetrics({ runs: [], pilots: [] });
  assert.equal(empty.runs.reviewRate, null);
  assert.equal(empty.runs.manualTicketsPer1000Runs, null);
  assert.equal(empty.triage.falsePositiveRate, null);
  assert.equal(empty.benchmark.present, false);
  assert.equal(empty.realPilot.accepted, 0);
  assert.equal(empty.realPilot.falsePositiveRate, null);
  assert.equal(empty.realPilot.missedDefectRate, null);
  assert.equal(empty.realPilot.manualReviewRate, null);
  assert.equal(empty.realPilot.autoCloseAccuracy, null);
  assert.match(empty.realPilot.note, /尚无通过校验的真实试点记录/);

  const onlyMock = computeEffectivenessMetrics({
    pilots: [{ source: 'mock', project: 'demo', date: '2026-12-25', nonExample: true, authorized: true, reportedFindings: 5 }],
  });
  assert.equal(onlyMock.realPilot.accepted, 0);
  assert.equal(onlyMock.realPilot.falsePositiveRate, null);
  assert.equal(onlyMock.realPilot.rejected, 1);
});
