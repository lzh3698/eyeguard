// E-403 验收：多次运行 needs_review 聚类去重、最小证据/决策入口、人工复核率与按项目下钻，未归因不丢失。
import { spawnSync } from 'node:child_process';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cli = path.join(root, 'dist', 'cli', 'index.js');
const tempDir = path.join(root, '.tmp', 'acceptance-review-clusters');
const runsDir = path.join(tempDir, 'runs');

const checks = [];
let failed = 0;

function record(name, ok, detail = '') {
  checks.push({ name, ok, detail });
  if (!ok) failed += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
}

function runCli(args) {
  return spawnSync(process.execPath, [cli, ...args], {
    cwd: root,
    encoding: 'utf8',
    timeout: 60000,
    windowsHide: true,
  });
}

function parseJson(text) {
  try { return JSON.parse(text); } catch { return {}; }
}

function cluster(code, label, category, hits, deterministicizable, extra = {}) {
  return {
    code,
    label,
    category,
    hits,
    units: ['scene:main'],
    repeated: hits > 1,
    deterministicizable,
    ...(extra.suggestion ? { suggestion: extra.suggestion } : {}),
    samples: [`${label} 示例`],
    evidence: ['scenes/main'],
  };
}

async function main() {
  await rm(tempDir, { recursive: true, force: true });
  await mkdir(path.join(runsDir, 'run-1'), { recursive: true });
  await mkdir(path.join(runsDir, 'run-2'), { recursive: true });
  await mkdir(path.join(runsDir, 'run-3'), { recursive: true });
  await writeFile(path.join(runsDir, 'run-1', 'review.json'), JSON.stringify({
    schema: 'eyeguard.review/1',
    project: 'fixture',
    unitCount: 10,
    needsReview: 6,
    passed: 4,
    blocked: 0,
    clusters: [
      cluster('checks-uncompiled', '检查项无法编译', 'checks', 4, true, { suggestion: '补齐 expr 或移除未编译检查项' }),
      cluster('vision-unknown', '视觉结论需人工复核', 'vision', 2, false),
    ],
    unmatchedHits: 2,
    unmatchedSamples: ['未归因原因样本 A'],
  }), 'utf8');
  await writeFile(path.join(runsDir, 'run-1', 'result.json'), JSON.stringify({
    project: 'proj-a',
    createdAt: '2026-12-25T00:00:00.000Z',
  }), 'utf8');
  await writeFile(path.join(runsDir, 'run-1', 'triage.json'), JSON.stringify({
    schema: 'eyeguard.triage/1',
    runId: 'run-1',
    project: 'proj-a',
    updatedAt: '2026-12-25T00:00:00.000Z',
    entries: [{ unit: 'scene:main', outcome: 'defect', at: '2026-12-25T00:00:00.000Z' }],
  }), 'utf8');
  await writeFile(path.join(runsDir, 'run-2', 'result.json'), JSON.stringify({
    project: 'proj-b',
    createdAt: '2026-12-26T00:00:00.000Z',
    review: {
      clusters: [
        { ...cluster('checks-uncompiled', '检查项无法编译', 'checks', 3, true), units: ['scene:main', 'scene:extra'], samples: ['第二个样例'] },
        cluster('state-order', '状态顺序需复核', 'checks', 2, true, { suggestion: '转为 state_machine 模板' }),
      ],
      unmatchedHits: 1,
      unmatchedSamples: ['未归因原因样本 B'],
      unitCount: 20,
      needsReview: 6,
      passed: 14,
      blocked: 0,
    },
  }), 'utf8');
  await writeFile(path.join(runsDir, 'run-3', 'review.json'), JSON.stringify({
    schema: 'eyeguard.review/1',
    clusters: [cluster('checks-uncompiled', '检查项无法编译', 'checks', 1, true)],
    unmatchedHits: 0,
    unmatchedSamples: [],
    unitCount: 5,
    needsReview: 1,
    passed: 4,
    blocked: 0,
  }), 'utf8');
  await writeFile(path.join(runsDir, 'run-3', 'result.json'), JSON.stringify({
    project: 'proj-c',
    createdAt: '2026-12-27T00:00:00.000Z',
  }), 'utf8');

  const outFile = path.join(tempDir, 'decision-clusters.json');
  const proc = runCli(['review-clusters', '--runs', runsDir, '--out', outFile, '--json']);
  const report = parseJson(proc.stdout);
  const saved = parseJson(await readFile(outFile, 'utf8'));
  record(
    '聚类去重：跨 3 次运行合并同类 needs_review 并展示聚类前后数量与缩减率',
    proc.status === 0
      && report.schema === 'eyeguard.decision-clusters/1'
      && report.runs === 3
      && report.rawNeedsReview === 15
      && report.clusterCount === 4
      && report.reductionRate === 73.33
      && report.clusters?.length === 4
      && report.clusters[0]?.code === 'checks-uncompiled'
      && report.clusters[0]?.hits === 8
      && report.clusters[0]?.runs?.length === 3
      && saved.schema === report.schema,
    `exit=${proc.status}, raw=${report.rawNeedsReview}, clusters=${report.clusterCount}, reduction=${report.reductionRate}%`,
  );
  record(
    '最小人工决策清单：每类包含去重单元、最小证据、决策入口与建议，不自动关闭',
    report.clusters?.every((cluster) => cluster.decision?.command?.includes('eyeguard triage')
      && cluster.decision?.minimalEvidence?.length > 0
      && typeof cluster.decision?.suggestedOutcome === 'string')
      && report.notes?.some((note) => note.includes('不自动关闭'))
      && report.boundary?.includes('不改变原始发现')
      && report.triageOutcomes?.defect === 1,
    `clusters=${report.clusters?.map((c) => `${c.code}:${c.hits}`).join(',')}`,
  );
  record(
    '未归因原因与不可确定性化原因保留人工，不丢失样本',
    report.clusters?.some((cluster) => cluster.code === 'unmatched' && cluster.hits === 3 && cluster.decision?.minimalEvidence?.length > 0)
      && report.clusters?.some((cluster) => cluster.code === 'vision-unknown' && cluster.deterministicizable === false)
      && report.clusters?.some((cluster) => cluster.code === 'state-order' && cluster.deterministicizable === true),
    `codes=${report.clusters?.map((c) => c.code).join(',')}`,
  );
  record(
    '人工复核率可度量并可下钻：总体、按项目与按运行均可复算',
    report.overall?.unitCount === 35
      && report.overall?.needsReview === 13
      && report.overall?.reviewRate === 37.14
      && report.byProject?.length === 3
      && report.byProject?.some((item) => item.project === 'proj-a' && item.reviewRate === 60)
      && report.byRun?.length === 3
      && report.byRun?.some((item) => item.runId === 'run-2' && item.reviewRate === 30),
    `overall=${report.overall?.reviewRate}, projects=${report.byProject?.map((p) => `${p.project}:${p.reviewRate}`).join(',')}`,
  );

  const emptyDir = path.join(tempDir, 'empty-runs');
  await mkdir(emptyDir, { recursive: true });
  const empty = runCli(['review-clusters', '--runs', emptyDir, '--json']);
  record(
    '空运行目录失败闭合返回配置错误码 2，不伪造 0 复核率报告',
    empty.status === 2 && `${empty.stdout}\n${empty.stderr}`.includes('没有可用的 review 报告'),
    `exit=${empty.status}`,
  );

  console.log('');
  console.log(`验收结果：${checks.length - failed}/${checks.length} 通过`);
  if (failed > 0) process.exitCode = 1;
}

main().catch((error) => {
  console.error(`待复核聚类验收脚本异常：${error.stack ?? error.message}`);
  process.exitCode = 1;
});
