import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

import { buildReviewReport } from '../src/report/review.js';
import type { RunResult, SceneResult } from '../src/types.js';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const fixtureDir = path.join(root, 'test/fixtures/report');
const hashFile = path.join(fixtureDir, 'review-rule-hashes.json');
const update = process.env.UPDATE_GOLDEN === '1';

interface RuleCase {
  name: string;
  reason: string;
  expected: string;
  diffStatus?: string;
  diffMessage?: string;
  baselineStatus?: string;
}

const rich = JSON.parse(readFileSync(path.join(fixtureDir, 'rich.json'), 'utf8')) as RunResult;
const cases = JSON.parse(readFileSync(path.join(fixtureDir, 'review-rule-cases.json'), 'utf8')) as RuleCase[];
const baseScene = rich.scenes[0]!;

function sceneFor(item: RuleCase): SceneResult {
  const scene = JSON.parse(JSON.stringify(baseScene)) as SceneResult;
  scene.name = item.name;
  scene.verdict = 'needs_review';
  scene.reasons = [item.reason];
  scene.diff = {
    ...scene.diff,
    status: (item.diffStatus ?? 'compared') as SceneResult['diff']['status'],
    message: item.diffMessage ?? (item.diffStatus ? item.reason : ''),
  };
  scene.baseline = {
    ...scene.baseline,
    status: (item.baselineStatus ?? 'approved') as SceneResult['baseline']['status'],
  };
  return scene;
}

function reportFor(scenes: SceneResult[]) {
  return buildReviewReport({
    project: 'review-rules',
    type: 'web',
    scenes,
  });
}

function digest(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value), 'utf8').digest('hex');
}

test('复核规则目录：每条规则都能命中并归因到唯一类别', () => {
  for (const item of cases) {
    const report = reportFor([sceneFor(item)]);
    assert.equal(report.needsReview, 1, `${item.name} 应计入需复核`);
    assert.equal(report.unmatchedHits, 0, `${item.name} 不应落入未归因`);
    assert.deepEqual(
      report.clusters.map((cluster) => cluster.code),
      [item.expected],
      `${item.name} 归因码应为 ${item.expected}`,
    );
  }
});

test('复核规则归因：全目录逐条输出哈希稳定', () => {
  const next: Record<string, string> = {};
  const known = existsSync(hashFile) ? (JSON.parse(readFileSync(hashFile, 'utf8')) as Record<string, string>) : {};
  const mismatches: string[] = [];
  for (const item of cases) {
    const hash = digest(reportFor([sceneFor(item)]));
    next[item.name] = hash;
    if (!update && known[item.name] !== hash) mismatches.push(item.name);
  }
  if (update) {
    writeFileSync(hashFile, `${JSON.stringify(next, null, 2)}\n`, 'utf8');
    return;
  }
  assert.deepEqual(mismatches, [], `复核规则输出漂移（UPDATE_GOLDEN=1 可确认更新）：${mismatches.join('；')}`);
});

test('复核归因：重复单元、样本上限、证据上限与未归因截断', () => {
  const first = sceneFor(cases[0]!);
  first.name = '单元-甲';
  first.reasons = [
    cases[0]!.reason,
    ...Array.from({ length: 6 }, (_, index) => `未分类原因-${index}-${'长'.repeat(320)}`),
  ];
  const second = JSON.parse(JSON.stringify(first)) as SceneResult;
  second.name = '单元-乙';
  const report = reportFor([first, second]);
  assert.equal(report.unitCount, 2);
  assert.equal(report.needsReview, 2);
  assert.equal(report.unmatchedHits, 12);
  assert.equal(report.unmatchedSamples.length, 10);
  assert.ok(report.unmatchedSamples.every((sample) => sample.length === 301 && sample.endsWith('…')));
  const cluster = report.clusters[0]!;
  assert.equal(cluster.code, cases[0]!.expected);
  assert.equal(cluster.repeated, true);
  assert.deepEqual(cluster.units, ['单元-甲', '单元-乙']);
  assert.equal(cluster.hits, 2);
  assert.equal(cluster.samples.length, 2);
  assert.ok(cluster.evidence.length <= 20);
});

test('复核归因：联合场景、探索与规格单元命名与证据', () => {
  const scene = sceneFor(cases[0]!);
  scene.name = '场景甲';
  const report = buildReviewReport({
    project: 'units',
    type: 'web',
    scenes: [scene],
    jointScenarios: [{
      name: '联合甲',
      verdict: 'needs_review',
      reasons: [cases[1]!.reason],
      channels: [
        { name: 'web', type: 'web', verdict: 'needs_review', sceneNames: ['场景甲', '场景乙'] },
        { name: 'api', type: 'api', verdict: 'pass', sceneNames: ['场景甲'] },
      ],
    } as unknown as NonNullable<RunResult['joint']>['scenarios'][number]],
    explore: {
      ...rich.explore!,
      verdict: 'needs_review',
      reasons: [cases[2]!.reason],
    },
    spec: {
      ...rich.spec!,
      enabled: true,
      status: 'changed',
      reason: cases[3]!.reason,
      changedSections: ['A', 'B'],
      artifact: 'spec/approval.json',
    },
  });
  assert.deepEqual(report.clusters.map((cluster) => cluster.code).sort(), [
    cases[0]!.expected,
    cases[1]!.expected,
    cases[2]!.expected,
    cases[3]!.expected,
  ].sort());
  const jointCluster = report.clusters.find((cluster) => cluster.code === cases[1]!.expected)!;
  assert.deepEqual(jointCluster.units, ['联合:联合甲']);
  assert.ok(jointCluster.evidence.includes('@scene:场景甲'));
  assert.ok(jointCluster.evidence.includes('@scene:场景乙'));
  const exploreCluster = report.clusters.find((cluster) => cluster.code === cases[2]!.expected)!;
  assert.deepEqual(exploreCluster.units, ['探索']);
  assert.ok(exploreCluster.evidence.includes('@explore'));
  const specCluster = report.clusters.find((cluster) => cluster.code === cases[3]!.expected)!;
  assert.deepEqual(specCluster.units, ['规格审批']);
  assert.ok(specCluster.evidence.some((item) => item.includes('变更 section：A、B')));
  assert.ok(specCluster.evidence.some((item) => item.includes('审批文件：spec/approval.json')));
});
