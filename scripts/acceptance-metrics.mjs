// E-404 验收：指标可复算、可按项目/时间对比；缺陷基准与真实试点的数据分栏；mock/示例不混入真实试点指标。
import { spawnSync } from 'node:child_process';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cli = path.join(root, 'dist', 'cli', 'index.js');
const tempDir = path.join(root, '.tmp', 'acceptance-metrics');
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

async function main() {
  await rm(tempDir, { recursive: true, force: true });
  await mkdir(path.join(runsDir, 'run-1'), { recursive: true });
  await mkdir(path.join(runsDir, 'run-2'), { recursive: true });
  await writeFile(path.join(runsDir, 'run-1', 'result.json'), JSON.stringify({
    runId: 'run-1',
    project: 'proj-a',
    createdAt: '2026-12-25T10:00:00.000Z',
    verdict: 'needs_review',
    summary: { passed: 4, needsReview: 2, blocked: 0 },
    review: { unitCount: 6, needsReview: 2, passed: 4, blocked: 0 },
  }), 'utf8');
  await writeFile(path.join(runsDir, 'run-1', 'triage.json'), JSON.stringify({
    schema: 'eyeguard.triage/1',
    entries: [{ unit: 'scene:a', outcome: 'defect' }, { unit: 'scene:b', outcome: 'false_positive' }],
  }), 'utf8');
  await writeFile(path.join(runsDir, 'run-2', 'result.json'), JSON.stringify({
    runId: 'run-2',
    project: 'proj-b',
    createdAt: '2026-12-26T10:00:00.000Z',
    verdict: 'pass',
    summary: { passed: 3, needsReview: 0, blocked: 0 },
    review: { unitCount: 3, needsReview: 0, passed: 3, blocked: 0 },
    triage: { entries: [{ outcome: 'audit_pass' }] },
  }), 'utf8');
  const benchmarkFile = path.join(tempDir, 'benchmark.json');
  await writeFile(benchmarkFile, JSON.stringify({
    schema: 'eyeguard.benchmark/1',
    name: 'seeded-fixture',
    gate: { passed: true, reasons: [], coreFalsePassCategories: [] },
    metrics: {
      totalVariants: 22, executed: 22, blocked: 0, errors: 0, defects: 11, controls: 11,
      detected: 11, missed: 0, falsePass: 0, falsePositive: 0,
      recall: 100, falsePassRate: 0, falsePositiveRate: 0, localizationAccuracy: 90.91, evidenceCompleteness: 100,
    },
    categories: [],
    domains: { api: { total: 2, detected: 2, falsePass: 0, falsePositive: 0, blocked: 0 } },
    variants: [],
    notes: [],
    boundary: 'fixture',
  }), 'utf8');
  const pilotFile = path.join(tempDir, 'pilot.json');
  await writeFile(pilotFile, JSON.stringify({
    schema: 'eyeguard.pilot-records/1',
    records: [
      {
        source: 'real_pilot', project: 'real-project', date: '2026-12-20',
        nonExample: true, authorized: true,
        reportedFindings: 10, confirmedDefects: 8, falsePositives: 2, missedDefects: 1,
        manualReviewedFindings: 4,
      },
      {
        source: 'mock', project: 'mock-project', date: '2026-12-20',
        nonExample: true, authorized: true, reportedFindings: 5, falsePositives: 5,
      },
      {
        source: 'example', project: 'example-project', date: '2026-12-20',
        nonExample: true, authorized: true, example: true, reportedFindings: 5,
      },
    ],
  }), 'utf8');

  const outFile = path.join(tempDir, 'metrics.json');
  const proc = runCli(['metrics', '--runs', runsDir, '--benchmark', benchmarkFile, '--pilot', pilotFile, '--out', outFile, '--json']);
  const report = parseJson(proc.stdout);
  const saved = parseJson(await readFile(outFile, 'utf8'));
  const again = runCli(['metrics', '--runs', runsDir, '--benchmark', benchmarkFile, '--pilot', pilotFile, '--json']);
  record(
    '效能指标可确定性复算：重复执行输出完全一致并落盘',
    proc.status === 0
      && report.schema === 'eyeguard.effectiveness-metrics/1'
      && JSON.stringify(report) === JSON.stringify(saved)
      && again.status === 0
      && again.stdout === proc.stdout,
    `exit=${proc.status}, bytes=${proc.stdout.length}`,
  );
  record(
    '运行指标：人工复核率、每千次运行人工工单数、按项目与按日期可对比',
    report.runs?.count === 2
      && report.runs?.unitCount === 9
      && report.runs?.needsReview === 2
      && report.runs?.reviewRate === 22.22
      && report.runs?.manualTicketsPer1000Runs === 1000
      && report.runs?.byProject?.length === 2
      && report.runs?.byProject?.some((item) => item.project === 'proj-a' && item.reviewRate === 33.33)
      && report.runs?.byDay?.length === 2
      && report.runs?.byDay?.[0]?.date === '2026-12-25',
    `rate=${report.runs?.reviewRate}, tickets=${report.runs?.manualTicketsPer1000Runs}`,
  );
  record(
    '误报率与基准指标：triage 单独复算，缺陷基准分栏展示且不混入真实试点',
    report.triage?.entries === 2
      && report.triage?.falsePositive === 1
      && report.triage?.falsePositiveRate === 50
      && report.benchmark?.present === true
      && report.benchmark?.recall === 100
      && report.benchmark?.falsePassRate === 0
      && report.benchmark?.localizationAccuracy === 90.91
      && report.realPilot?.accepted === 1
      && report.realPilot?.rejected === 2,
    `triageFp=${report.triage?.falsePositiveRate}, pilotAccepted=${report.realPilot?.accepted}`,
  );
  record(
    '真实试点指标仅来自已校验真实记录，mock/示例被拒并记录原因',
    report.realPilot?.samples === 3
      && report.realPilot?.reportedFindings === 10
      && report.realPilot?.falsePositiveRate === 20
      && report.realPilot?.missedDefectRate === 11.11
      && report.realPilot?.manualReviewRate === 40
      && report.realPilot?.autoCloseAccuracy === null
      && report.realPilot?.rejectedReasons?.example_or_mock_not_real_pilot === 2
      && report.boundary?.includes('严格分栏'),
    `fp=${report.realPilot?.falsePositiveRate}, missed=${report.realPilot?.missedDefectRate}`,
  );

  const noPilot = runCli(['metrics', '--runs', runsDir, '--benchmark', benchmarkFile, '--json']);
  const noPilotReport = parseJson(noPilot.stdout);
  record(
    '无真实试点记录时指标为 null 并明确提示，不用基准/示例填充',
    noPilot.status === 0
      && noPilotReport.realPilot?.accepted === 0
      && noPilotReport.realPilot?.falsePositiveRate === null
      && noPilotReport.realPilot?.missedDefectRate === null
      && noPilotReport.realPilot?.manualReviewRate === null
      && noPilotReport.realPilot?.note?.includes('尚无通过校验的真实试点记录'),
    `exit=${noPilot.status}`,
  );

  const badBenchmark = path.join(tempDir, 'bad-benchmark.json');
  await writeFile(badBenchmark, JSON.stringify({ schema: 'wrong' }), 'utf8');
  const bad = runCli(['metrics', '--benchmark', badBenchmark, '--json']);
  const missingRuns = runCli(['metrics', '--runs', path.join(tempDir, 'missing-runs'), '--json']);
  record(
    '坏输入失败闭合：非法基准报告/缺失运行目录返回配置错误码 2',
    bad.status === 2 && missingRuns.status === 2,
    `bad=${bad.status}, missing=${missingRuns.status}`,
  );

  console.log('');
  console.log(`验收结果：${checks.length - failed}/${checks.length} 通过`);
  if (failed > 0) process.exitCode = 1;
}

main().catch((error) => {
  console.error(`效能指标验收脚本异常：${error.stack ?? error.message}`);
  process.exitCode = 1;
});
