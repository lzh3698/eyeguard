import test from 'node:test';
import assert from 'node:assert/strict';

import { MONITOR_BOUNDARY, monitorExitCode, parseMonitorAlertOn } from '../src/monitor/run.js';
import { renderMonitorMarkdown } from '../src/monitor/report.js';
import type { MonitorReport } from '../src/monitor/types.js';

function report(overrides: Partial<MonitorReport> = {}): MonitorReport {
  return {
    schemaVersion: 'eyeguard.monitor/1',
    monitorId: 'monitor-test',
    project: 'monitor-test',
    type: 'web',
    configPath: 'eyguard.yaml',
    target: 'https://example.test/',
    targetOverridden: true,
    status: 'completed',
    verdict: 'pass',
    startedAt: '2026-12-07T00:00:00.000Z',
    endedAt: '2026-12-07T00:00:01.000Z',
    durationMs: 1000,
    summary: {
      runs: 1,
      pass: 1,
      needsReview: 0,
      blocked: 0,
      errors: 0,
      alerts: 0,
      deliveredAlerts: 0,
      deliveryFailures: 0,
      consecutiveAlerts: 0,
      sloBreaches: 0,
      lastVerdict: 'pass',
      regressionScenes: 0,
    },
    alerts: [],
    rounds: [],
    regressionSeeds: [],
    artifacts: {
      dir: '.eyguard/monitor/monitor-test',
      json: '.eyguard/monitor/monitor-test/monitor.json',
      markdown: '.eyguard/monitor/monitor-test/monitor.md',
      regressionSeeds: '.eyguard/monitor/regression-seeds.json',
    },
    boundary: MONITOR_BOUNDARY,
    ...overrides,
  };
}

test('监控告警目标解析支持默认、none 与去重', () => {
  assert.deepEqual(parseMonitorAlertOn('needs_review,blocked'), ['needs_review', 'blocked']);
  assert.deepEqual(parseMonitorAlertOn('none'), []);
  assert.deepEqual(parseMonitorAlertOn('blocked,blocked,needs_review'), ['blocked', 'needs_review']);
  assert.throws(() => parseMonitorAlertOn('pass'), /只支持/);
  assert.throws(() => parseMonitorAlertOn(''), /不能为空/);
});

test('监控退出码按结论分级且中断视为失败', () => {
  assert.equal(monitorExitCode(report()), 0);
  assert.equal(monitorExitCode(report({ verdict: 'needs_review' })), 1);
  assert.equal(monitorExitCode(report({ verdict: 'blocked' })), 2);
  assert.equal(monitorExitCode(report({ status: 'interrupted' })), 2);
  assert.equal(monitorExitCode(report({
    summary: { ...report().summary, errors: 1 },
  })), 2);
});

test('监控报告显式写出目标、告警与生产边界', () => {
  const md = renderMonitorMarkdown(report({
    verdict: 'blocked',
    summary: {
      ...report().summary,
      pass: 0,
      blocked: 1,
      alerts: 1,
      lastVerdict: 'blocked',
      regressionScenes: 1,
    },
    alerts: [{ round: 1, kind: 'verdict', severity: 'blocked', message: '必须元素缺失', delivered: 'ok' }],
    regressionSeeds: [{
      scene: 'fail',
      verdict: 'blocked',
      reasons: ['必须元素缺失'],
      firstSeenAt: '2026-12-07T00:00:00.000Z',
      lastSeenAt: '2026-12-07T00:00:00.000Z',
      occurrences: 1,
      lastRunId: 'run-1',
      monitorIds: ['monitor-test'],
    }],
  }));
  assert.match(md, /https:\/\/example\.test\//);
  assert.match(md, /必须元素缺失/);
  assert.match(md, /预发通过 ≠ 生产无问题/);
  assert.match(md, /不自动修改基线/);
});

test('关闭回灌时报告明说未写入项目种子', () => {
  const md = renderMonitorMarkdown(report({
    summary: { ...report().summary, regressionScenes: 1 },
    regressionSeeds: [{
      scene: 'fail',
      verdict: 'blocked',
      reasons: ['必须元素缺失'],
      firstSeenAt: '2026-12-07T00:00:00.000Z',
      lastSeenAt: '2026-12-07T00:00:00.000Z',
      occurrences: 1,
      lastRunId: 'run-1',
      monitorIds: ['monitor-test'],
    }],
    artifacts: {
      dir: '.eyguard/monitor/monitor-test',
      json: '.eyguard/monitor/monitor-test/monitor.json',
      markdown: '.eyguard/monitor/monitor-test/monitor.md',
    },
  }));
  assert.match(md, /--no-regression/);
  assert.match(md, /未写入项目级回归种子文件/);
});
