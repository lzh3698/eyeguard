import test from 'node:test';
import assert from 'node:assert/strict';

import { countIssues } from '../src/trend/trend.js';
import { soakIssueCount } from '../src/soak/run.js';
import type { RunResult, RunSummary } from '../src/types.js';

// C-I-17：deterministicFailures 已含 protocol/metric/probe；trend/soak 不能再单独相加，
// 同时不能漏掉 visionFailures（run.ts 把它们拆开后旧汇总口径会少算视觉失败）。
function summary(overrides: Partial<RunSummary> = {}): RunSummary {
  return {
    deterministicFailures: 4,
    visionFailures: 3,
    protocolFailures: 2,
    metricFailures: 1,
    probeFailures: 1,
    visionChecks: 5,
    visualConflicts: 1,
    jointFailures: 0,
    apiRequestFailures: 0,
    cliFailures: 0,
    libraryFailures: 0,
    perfErrors: 0,
    embeddedFailures: 0,
    embeddedHilFailures: 0,
    consoleErrors: 0,
    networkFailures: 0,
    uncompiled: 0,
    diffExceeded: 0,
    traversalFindings: 0,
    ...overrides,
  } as unknown as RunSummary;
}

test('C-I-17 趋势问题计数 × 失败类型拆分 → 不重复、不漏视觉失败', async (t) => {
  await t.test('C-I-17-trend-single-count', () => {
    // 4 (=2 protocol + 1 metric + 1 probe) + 3 vision + 1 visual conflict
    assert.equal(countIssues(summary()), 8);
  });
  await t.test('C-I-17-trend-vision-only', () => {
    assert.equal(countIssues(summary({ deterministicFailures: 0, visualConflicts: 0 })), 3);
  });
  await t.test('C-I-17-soak-single-count', () => {
    const result = { summary: summary() } as unknown as RunResult;
    assert.equal(soakIssueCount(result), 7);
  });
  await t.test('C-I-17-soak-vision-only', () => {
    const result = { summary: summary({ deterministicFailures: 0 }) } as unknown as RunResult;
    assert.equal(soakIssueCount(result), 3);
  });
});
