// E-105 验收：review 归因夹具输出 Top N 与转化清单，保留人工/未归因项，并重跑缺陷基准集确认 recall 不降、无 false pass。
import { spawnSync } from 'node:child_process';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tempDir = path.join(root, '.tmp', 'acceptance-review-determinization');
const runsDir = path.join(tempDir, 'runs');

const checks = [];
let failed = 0;

function record(name, ok, detail = '') {
  checks.push({ name, ok, detail });
  if (!ok) failed += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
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
  await writeFile(path.join(runsDir, 'run-1', 'review.json'), JSON.stringify({
    schema: 'eyeguard.review/1',
    project: 'fixture',
    units: [],
    clusters: [
      cluster('checks-uncompiled', '检查项无法编译', 'checks', 5, true, { suggestion: '补齐 expr 或移除未编译检查项' }),
      cluster('vision-unknown', '视觉结论需人工复核', 'vision', 3, false, { suggestion: '补充确定性规则或多检测器共识' }),
    ],
    unmatchedHits: 2,
    unmatchedSamples: ['未归因原因样本 A'],
  }), 'utf8');
  await writeFile(path.join(runsDir, 'run-2', 'review.json'), JSON.stringify({
    schema: 'eyeguard.review/1',
    project: 'fixture',
    units: [],
    clusters: [
      cluster('checks-uncompiled', '检查项无法编译', 'checks', 2, true),
      cluster('state-order', '状态顺序需复核', 'checks', 4, true, { suggestion: '转为 state_machine 模板' }),
    ],
    unmatchedHits: 1,
    unmatchedSamples: ['未归因原因样本 B'],
  }), 'utf8');
  const proc = spawnSync(process.execPath, [
    path.join(root, 'scripts', 'review-determinization.mjs'),
    '--runs', runsDir,
    '--top', '5',
    '--json',
  ], { cwd: root, encoding: 'utf8', timeout: 120000, windowsHide: true });
  let report = {};
  try { report = JSON.parse(proc.stdout); } catch { report = {}; }
  record(
    'needs_review 确定性化：输出高频原因 Top N、转化清单与保留人工项',
    proc.status === 0
      && report.schema === 'eyeguard.determinization/1'
      && report.reports === 2
      && report.totalHits === 17
      && report.topReasons?.length === 3
      && report.topReasons[0]?.code === 'checks-uncompiled'
      && report.topReasons[0]?.hits === 7
      && report.topReasons[0]?.deterministicizable === true
      && report.topReasons.some((item) => item.code === 'state-order' && item.mechanism === 'state_machine')
      && report.topReasons.some((item) => item.code === 'vision-unknown' && item.mechanism === 'manual')
      && report.conversions?.some((item) => item.code === 'checks-uncompiled' && item.mechanism === 'deterministic_check')
      && report.manual?.some((item) => item.code === 'vision-unknown')
      && report.manual?.some((item) => item.code === 'unmatched' && item.hits === 3)
      && report.manualHits === 6,
    `exit=${proc.status}, hits=${report.totalHits}, top=${report.topReasons?.map((x) => `${x.code}:${x.hits}`).join(',')}`,
  );
  record(
    '确定性化不静默通过：未归因与不可确定性化原因保留人工且转化带回归守卫',
    report.unmatchedHits === 3
      && report.unmatchedSamples?.includes('未归因原因样本 A')
      && report.unmatchedSamples?.includes('未归因原因样本 B')
      && report.conversions?.every((item) => item.regressionGuard.includes('recall 不得下降') && item.target.length > 0)
      && report.notes?.some((note) => note.includes('不引入静默通过'))
      && report.boundary?.includes('不静默改为通过'),
    `manual=${report.manual?.length}, conversions=${report.conversions?.length}`,
  );

  const benchmarkOut = path.join(tempDir, 'benchmark.json');
  const benchmarkProc = spawnSync(process.execPath, [
    path.join(root, 'scripts', 'run-benchmark.mjs'),
    '--out', benchmarkOut,
  ], { cwd: root, encoding: 'utf8', timeout: 600000, windowsHide: true });
  let benchmark = {};
  try { benchmark = JSON.parse(await readFile(benchmarkOut, 'utf8')); } catch { benchmark = {}; }
  record(
    '回归守卫：转化清单不改变缺陷基准集，recall 保持 100% 且无 false pass',
    benchmarkProc.status === 0
      && benchmark.gate?.passed === true
      && benchmark.metrics?.recall === 100
      && benchmark.metrics?.falsePass === 0
      && benchmark.metrics?.falsePositive === 0,
    `exit=${benchmarkProc.status}, recall=${benchmark.metrics?.recall}, falsePass=${benchmark.metrics?.falsePass}`,
  );

  console.log('');
  console.log(`验收结果：${checks.length - failed}/${checks.length} 通过`);
  if (failed > 0) process.exitCode = 1;
}

main().catch((error) => {
  console.error(`确定性化验收脚本异常：${error.stack ?? error.message}`);
  process.exitCode = 1;
});