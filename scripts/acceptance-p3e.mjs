import { spawnSync } from 'node:child_process';
import { access, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

import { PACKAGE_VERSION } from './lib/package-version.mjs';
const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const cli = path.join(root, 'dist', 'cli', 'index.js');
const tempDir = path.join(root, '.tmp', 'acceptance-p3e');
const configPath = path.join(tempDir, 'eyeguard.yaml');
const emptyConfigPath = path.join(tempDir, 'empty.yaml');
const reviewConfigPath = path.join(tempDir, 'review.yaml');
const runsDir = path.join(tempDir, '.eyeguard', 'runs');
const trendsDir = path.join(tempDir, '.eyeguard', 'trends');
const trendJson = path.join(trendsDir, 'trend-demo.json');
const trendMd = path.join(trendsDir, 'trend-demo.md');

const checks = [];
let failed = 0;

function record(name, ok, detail = '') {
  checks.push({ name, ok, detail });
  if (!ok) failed += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function runCli(args, timeout = 120000) {
  return spawnSync(process.execPath, [cli, ...args], {
    cwd: root,
    encoding: 'utf8',
    timeout,
    windowsHide: true,
  });
}

function tail(text, limit = 600) {
  const value = String(text ?? '').trim();
  return value.length <= limit ? value : value.slice(-limit);
}

async function exists(target) {
  try {
    await access(target);
    return true;
  } catch {
    return false;
  }
}

async function readJson(target) {
  return JSON.parse(await readFile(target, 'utf8'));
}

function configYaml() {
  return `project: trend-demo
type: web
base_url: http://127.0.0.1:5173
browser: msedge
headless: true
viewport:
  width: 1280
  height: 720
scenes:
  - name: home
    actions:
      - goto: /
    checks: []
gate:
  allow_unknown: false
  require_all_checks_compiled: true
`;
}

function emptyConfigYaml() {
  return `project: trend-empty
type: web
base_url: http://127.0.0.1:5174
browser: msedge
headless: true
viewport:
  width: 1280
  height: 720
scenes:
  - name: home
    actions:
      - goto: /
    checks: []
`;
}

function reviewConfigYaml() {
  return `project: trend-review
type: web
base_url: http://127.0.0.1:5175
browser: msedge
headless: true
viewport:
  width: 1280
  height: 720
scenes:
  - name: home
    actions:
      - goto: /
    checks: []
`;
}

const VERDICT_LABELS = {
  pass: '可发布',
  needs_review: '需复核',
  blocked: '阻断',
};

function makeScene(name, verdict, ratio, driftStatus) {
  return {
    name,
    verdict,
    reasons: [],
    startedAt: '2026-11-01T10:00:00.000Z',
    durationMs: 1000,
    actions: [],
    checks: [],
    capture: {},
    screenshots: [],
    diff: { status: 'compared', threshold: 0.01, ratio },
    baseline: {
      status: 'approved',
      drift: {
        status: driftStatus,
        consecutive: driftStatus === 'alert' ? 2 : 1,
        alertRuns: 2,
        threshold: 0.01,
        ratios: [ratio],
      },
    },
  };
}

function makeResult({ runId, at, project = 'trend-demo', verdict, scenes, summary = {}, review }) {
  const count = (target) => scenes.filter((scene) => scene.verdict === target).length;
  return {
    schemaVersion: 'eyeguard.p2-adapters/10',
    runId,
    project,
    type: 'web',
    adapter: { id: 'web', name: 'Web', status: 'available' },
    createdAt: at,
    finishedAt: at,
    verdict,
    verdictLabel: VERDICT_LABELS[verdict],
    reasons: [],
    scenes,
    summary: {
      sceneCount: scenes.length,
      passed: count('pass'),
      needsReview: count('needs_review'),
      blocked: count('blocked'),
      deterministicFailures: 0,
      visualConflicts: 0,
      perfP95Ms: 100,
      causalCostUsd: 0,
      bugHistoryNew: 0,
      bugHistoryRecurring: 0,
      driftAlerts: 0,
      ...summary,
    },
    ...(review ? { review } : {}),
    vision: {},
    coverage: {},
    risk: {},
    environment: {},
    artifacts: {},
  };
}

function makeReview(project, { passed, needsReview, blocked = 0, clusters = [] }) {
  const unitCount = passed + needsReview + blocked;
  return {
    schema: 'eyeguard.review/1',
    project,
    type: 'web',
    unitCount,
    passed,
    needsReview,
    blocked,
    reviewRate: unitCount > 0 ? needsReview / unitCount : 0,
    clusters: clusters.map((cluster) => ({
      repeated: cluster.units.length > 1,
      deterministicizable: cluster.code === 'diff-threshold',
      suggestion: '固定模板',
      samples: [`${cluster.code}-sample`],
      evidence: [`scenes/${cluster.units[0]}/requests/01.json`],
      ...cluster,
    })),
    top: clusters.map((cluster) => cluster.code).slice(0, 5),
    unmatchedHits: 0,
    unmatchedSamples: [],
    boundary: '归因统计只基于本次运行内的原因文本与场景证据；不推断业务语义，也不替代人工判断。未归因原因必须保持可见，不得静默丢弃。',
  };
}

function buildRuns() {
  return [
    makeResult({
      runId: 'trend-demo-20261101-a',
      at: '2026-11-01T10:00:00.000Z',
      verdict: 'pass',
      scenes: [makeScene('home', 'pass', 0.001, 'ok'), makeScene('beta', 'pass', 0.002, 'ok')],
      summary: { perfP95Ms: 100, causalCostUsd: 0.001 },
    }),
    makeResult({
      runId: 'trend-demo-20261102-b',
      at: '2026-11-02T10:00:00.000Z',
      verdict: 'needs_review',
      scenes: [makeScene('home', 'needs_review', 0.008, 'watch'), makeScene('alpha', 'blocked', 0.03, 'watch')],
      summary: { deterministicFailures: 2, visualConflicts: 1, diffExceeded: 1, perfP95Ms: 120, causalCostUsd: 0.002, bugHistoryNew: 1 },
    }),
    makeResult({
      runId: 'trend-demo-20261103-c',
      at: '2026-11-03T10:00:00.000Z',
      verdict: 'blocked',
      scenes: [makeScene('home', 'blocked', 0.009, 'alert'), makeScene('alpha', 'blocked', 0.04, 'watch')],
      summary: { deterministicFailures: 4, visualConflicts: 3, diffExceeded: 2, perfP95Ms: 200, causalCostUsd: 0.003, bugHistoryNew: 2 },
    }),
    makeResult({
      runId: 'trend-demo-20261104-d',
      at: '2026-11-04T10:00:00.000Z',
      verdict: 'blocked',
      scenes: [makeScene('home', 'blocked', 0.02, 'alert'), makeScene('beta', 'needs_review', 0.003, 'ok')],
      summary: { deterministicFailures: 3, visualConflicts: 1, diffExceeded: 1, perfP95Ms: 260, causalCostUsd: 0.006, bugHistoryNew: 0 },
    }),
    makeResult({
      runId: 'trend-demo-20261105-e',
      at: '2026-11-05T10:00:00.000Z',
      verdict: 'needs_review',
      scenes: [makeScene('home', 'pass', 0.002, 'ok'), makeScene('beta', 'needs_review', 0.004, 'watch')],
      summary: { visualConflicts: 1, perfP95Ms: 150, causalCostUsd: 0.004, bugHistoryNew: 0 },
    }),
    makeResult({
      runId: 'other-project-20261103-a',
      at: '2026-11-03T09:00:00.000Z',
      project: 'other-project',
      verdict: 'pass',
      scenes: [makeScene('home', 'pass', 0.001, 'ok')],
      summary: { perfP95Ms: 90, causalCostUsd: 0 },
    }),
  ];
}

function buildReviewRuns() {
  return [
    makeResult({
      runId: 'trend-review-20261106-a',
      at: '2026-11-06T10:00:00.000Z',
      project: 'trend-review',
      verdict: 'needs_review',
      scenes: [makeScene('home', 'needs_review', 0.002, 'ok'), makeScene('beta', 'pass', 0.001, 'ok')],
      review: makeReview('trend-review', {
        passed: 1,
        needsReview: 1,
        clusters: [{ code: 'check-unknown', label: '检查项结果未知（unknown）', category: 'checks', hits: 1, units: ['home'] }],
      }),
    }),
    makeResult({
      runId: 'trend-review-20261107-b',
      at: '2026-11-07T10:00:00.000Z',
      project: 'trend-review',
      verdict: 'needs_review',
      scenes: [makeScene('home', 'needs_review', 0.003, 'ok'), makeScene('alpha', 'needs_review', 0.02, 'ok')],
      review: makeReview('trend-review', {
        passed: 0,
        needsReview: 2,
        clusters: [
          { code: 'check-unknown', label: '检查项结果未知（unknown）', category: 'checks', hits: 2, units: ['home', 'alpha'] },
          { code: 'diff-threshold', label: '像素差异超过阈值', category: 'diff', hits: 1, units: ['alpha'] },
        ],
      }),
    }),
    makeResult({
      runId: 'trend-review-20261108-c',
      at: '2026-11-08T10:00:00.000Z',
      project: 'trend-review',
      verdict: 'pass',
      scenes: [makeScene('home', 'pass', 0.001, 'ok'), makeScene('beta', 'pass', 0.002, 'ok')],
      review: makeReview('trend-review', { passed: 2, needsReview: 0 }),
    }),
    makeResult({
      runId: 'trend-review-20261109-d',
      at: '2026-11-09T10:00:00.000Z',
      project: 'trend-review',
      verdict: 'pass',
      scenes: [makeScene('home', 'pass', 0.001, 'ok'), makeScene('beta', 'pass', 0.001, 'ok')],
      review: makeReview('trend-review', { passed: 2, needsReview: 0 }),
    }),
  ];
}

async function writeRun(run) {
  const dir = path.join(runsDir, run.runId);
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, 'result.json'), JSON.stringify(run, null, 2), 'utf8');
}

async function callJson(client, name, args = {}) {
  const response = await client.callTool({ name, arguments: args });
  const text = response.content?.[0]?.text ?? '{}';
  if (response.isError) throw new Error(text);
  return JSON.parse(text);
}

async function scenarioCli() {
  const version = runCli(['--version']);
  record('CLI 版本与 package.json 一致', version.status === 0 && String(version.stdout).trim() === PACKAGE_VERSION,
    tail(version.stdout + version.stderr, 200));

  const help = runCli(['trend', '--help']);
  record('趋势命令帮助', help.status === 0
    && String(help.stdout).includes('--limit')
    && String(help.stdout).includes('--no-write'), tail(help.stdout, 300));

  const dry = runCli(['trend', '--config', configPath, '--no-write']);
  const dryText = String(dry.stdout ?? '');
  record('趋势只读输出', dry.status === 0
    && dryText.includes('趋势报告：trend-demo [web]')
    && dryText.includes('窗口：最近 5 次运行（匹配 5 次 / 上限 10）')
    && dryText.includes('结论分布：可发布 1 · 需复核 2 · 阻断 2'), tail(dryText, 600));
  record('趋势问题与成本汇总', dryText.includes('问题：最近 1 个 · 窗口合计 15 个 · 新增 Bug 3 个')
    && dryText.includes('因果模型成本：窗口合计 $0.016000')
    && dryText.includes('性能 p95：窗口均值 166ms'), tail(dryText, 600));
  record('趋势较上次变化', dryText.includes('较上次：阻断 ↓1 · 复核 →0 · 问题 ↓3 · 差异 ↓1 · p95 ↓110 · 成本 ↓0.002000'),
    tail(dryText, 600));
  record('趋势提示分级', dryText.includes('[提示] 最近一次运行已脱离阻断')
    && dryText.includes('[关注] 窗口内重复阻断：home(2 次)、alpha(2 次)'), tail(dryText, 600));
  record('趋势场景热点输出', dryText.includes('场景热点：')
    && dryText.includes('- home：运行 5 次 · 阻断 2 · 复核 1 · 差异超阈值 1 · 最大差异 2.000%'), tail(dryText, 600));
  record('--no-write 不落盘', !(await exists(trendsDir)), trendsDir);

  const write = runCli(['trend', '--config', configPath]);
  const writeText = String(write.stdout ?? '');
  record('趋势默认落盘', write.status === 0
    && writeText.includes(`数据：${trendJson}`)
    && writeText.includes(`报告：${trendMd}`), tail(writeText, 500));
  record('趋势产物存在', await exists(trendJson) && await exists(trendMd));

  const report = await readJson(trendJson);
  record('趋势 JSON schema', report.schema === 'eyeguard.trend/1'
    && report.project === 'trend-demo' && report.type === 'web', JSON.stringify({ schema: report.schema }));
  record('趋势窗口与扫描', report.window.limit === 10
    && report.window.runs === 5
    && report.window.scanned === 5
    && report.window.firstAt === '2026-11-01T10:00:00.000Z'
    && report.window.lastAt === '2026-11-05T10:00:00.000Z', JSON.stringify(report.window));
  record('趋势结论分布', report.summary.passedRuns === 1
    && report.summary.needsReviewRuns === 2
    && report.summary.blockedRuns === 2
    && report.summary.currentBlockedStreak === 0, JSON.stringify(report.summary));
  record('趋势问题与 Bug 汇总', report.summary.latestIssues === 1
    && report.summary.totalIssues === 15
    && report.summary.totalNewBugs === 3
    && report.summary.driftAlerts === 2, JSON.stringify(report.summary));
  record('趋势成本与性能汇总', Math.abs(report.summary.totalCostUsd - 0.016) < 1e-9
    && Math.abs(report.summary.avgPerfP95Ms - 166) < 1e-9, JSON.stringify(report.summary));
  record('趋势最近运行点', report.latest.runId === 'trend-demo-20261105-e'
    && report.latest.verdict === 'needs_review'
    && report.latest.verdictLabel === '需复核'
    && report.latest.issues === 1
    && report.latest.perfP95Ms === 150, JSON.stringify(report.latest));
  record('趋势序列顺序', Array.isArray(report.series) && report.series.length === 5
    && report.series[0].runId === 'trend-demo-20261101-a'
    && report.series[4].runId === 'trend-demo-20261105-e', JSON.stringify(report.series.map((item) => item.runId)));
  record('趋势序列问题数', report.series.map((item) => item.issues).join(',') === '0,3,7,4,1',
    report.series.map((item) => item.issues).join(','));
  record('趋势阻断对比', report.deltas.blocked.latest === 0
    && report.deltas.blocked.previous === 1
    && report.deltas.blocked.direction === 'down'
    && report.deltas.blocked.better === true, JSON.stringify(report.deltas.blocked));
  record('趋势复核与问题对比', report.deltas.needsReview.direction === 'flat'
    && report.deltas.needsReview.better === null
    && report.deltas.issues.latest === 1
    && report.deltas.issues.previous === 4
    && report.deltas.issues.direction === 'down', JSON.stringify({
    needsReview: report.deltas.needsReview,
    issues: report.deltas.issues,
  }));
  record('趋势性能与成本对比', report.deltas.perfP95Ms.latest === 150
    && report.deltas.perfP95Ms.previous === 260
    && report.deltas.causalCostUsd.direction === 'down', JSON.stringify({
    perf: report.deltas.perfP95Ms,
    cost: report.deltas.causalCostUsd,
  }));
  record('趋势恢复提示', report.alerts.some((item) => item.code === 'blocked_recovered' && item.level === 'info'),
    JSON.stringify(report.alerts));
  record('趋势重复阻断提示', report.alerts.some((item) => item.code === 'repeated_scene_blocked'
    && item.message.includes('home(2 次)') && item.message.includes('alpha(2 次)')), JSON.stringify(report.alerts));
  record('趋势热点排序与数据', report.hotspots.length === 3
    && report.hotspots[0].scene === 'home'
    && report.hotspots[0].runs === 5
    && report.hotspots[0].blocked === 2
    && report.hotspots[0].needsReview === 1
    && report.hotspots[0].diffExceeded === 1
    && report.hotspots[0].driftAlerts === 2
    && Math.abs(report.hotspots[0].maxDiffRatio - 0.02) < 1e-9, JSON.stringify(report.hotspots));
  record('趋势热点覆盖其他场景', report.hotspots[1].scene === 'alpha'
    && report.hotspots[1].blocked === 2
    && report.hotspots[1].diffExceeded === 2
    && report.hotspots[2].scene === 'beta'
    && report.hotspots[2].needsReview === 2, JSON.stringify(report.hotspots.map((item) => item.scene)));
  record('趋势口径说明', Array.isArray(report.notes)
    && report.notes.length === 3
    && report.notes[1].includes('问题数 = 确定性失败'), JSON.stringify(report.notes));
  record('趋势产物路径回写', typeof report.artifacts?.json === 'string'
    && path.isAbsolute(report.artifacts.json)
    && report.artifacts.json.endsWith('trend-demo.json')
    && report.artifacts.markdown.endsWith('trend-demo.md'));

  const markdown = await readFile(trendMd, 'utf8');
  record('趋势 Markdown 标题与概览', markdown.includes('# EyeGuard 趋势报告 · trend-demo')
    && markdown.includes('| 指标 | 最近一次 | 上一次 | 变化 |')
    && markdown.includes('| 三态结论 | 需复核 | 阻断 | 有变化 |'), tail(markdown, 500));
  record('趋势 Markdown 运行序列', markdown.includes('## 运行序列')
    && markdown.includes('trend-demo-20261101-a')
    && markdown.includes('trend-demo-20261105-e'), tail(markdown, 500));
  record('趋势 Markdown 热点与提示', markdown.includes('## 场景热点')
    && markdown.includes('| home | 5 | 2 | 1 | 1 |')
    && markdown.includes('[关注] 窗口内重复阻断'), tail(markdown, 500));
  record('趋势 Markdown 口径', markdown.includes('## 口径')
    && markdown.includes('问题数 = 确定性失败')
    && markdown.includes('漂移告警 2'), tail(markdown, 500));

  const before = await readFile(trendJson, 'utf8');
  const limit = runCli(['trend', '--config', configPath, '--limit', '2', '--no-write']);
  const limitText = String(limit.stdout ?? '');
  record('趋势 limit 截取窗口', limit.status === 0
    && limitText.includes('窗口：最近 2 次运行（匹配 5 次 / 上限 2）')
    && limitText.includes('结论分布：可发布 0 · 需复核 1 · 阻断 1'), tail(limitText, 500));
  record('趋势 limit 不覆盖产物', (await readFile(trendJson, 'utf8')) === before);

  const other = runCli(['trend', 'other-project', '--config', configPath]);
  const otherText = String(other.stdout ?? '');
  record('趋势项目过滤', other.status === 0
    && otherText.includes('趋势报告：other-project [web]')
    && otherText.includes('窗口：最近 1 次运行（匹配 1 次 / 上限 10）'), tail(otherText, 500));
  const otherReport = await readJson(path.join(trendsDir, 'other-project.json'));
  record('趋势项目过滤产物', otherReport.project === 'other-project'
    && otherReport.series.length === 1
    && otherReport.series[0].runId === 'other-project-20261103-a', JSON.stringify(otherReport.window));

  const missing = runCli(['trend', 'missing-project', '--config', configPath]);
  const missingText = String(missing.stdout ?? '');
  record('趋势空项目提示', missing.status === 0
    && missingText.includes('没有找到项目「missing-project」的运行记录。'), tail(missingText, 300));
  record('趋势空项目不落盘', !(await exists(path.join(trendsDir, 'missing-project.json'))));

  const badZero = runCli(['trend', '--config', configPath, '--limit', '0']);
  const badHigh = runCli(['trend', '--config', configPath, '--limit', '101']);
  const badText = runCli(['trend', '--config', configPath, '--limit', 'abc']);
  record('趋势拒绝非法 limit', badZero.status === 2 && badHigh.status === 2 && badText.status === 2
    && String(badZero.stderr).includes('--limit 需要是 1-100 的整数'), tail(badZero.stderr, 300));
}

async function scenarioReviewMetrics() {
  const before = runCli(['trend', 'trend-review', '--config', reviewConfigPath, '--no-write']);
  const beforeText = String(before.stdout ?? '');
  record('复核指标未录入提示', before.status === 0
    && beforeText.includes('复核指标：复核率 37.500%（3/8 单元）')
    && beforeText.includes('每千次运行 750 个复核单元')
    && beforeText.includes('Top：检查项结果未知（unknown）（2 次运行 / 3 条）')
    && beforeText.includes('处置录入：未录入')
    && beforeText.includes('假通过抽检：未抽检'), tail(beforeText, 800));

  const t1 = runCli(['triage', 'trend-review-20261106-a', 'home', '--outcome', 'defect', '--note', '确认缺陷', '--config', reviewConfigPath]);
  record('triage 录入单元处置', t1.status === 0
    && String(t1.stdout).includes('已记录处置：trend-review-20261106-a · home → 真实缺陷')
    && String(t1.stdout).includes('共 1 条'), tail(t1.stdout + t1.stderr, 300));
  const triageFile = await readJson(path.join(runsDir, 'trend-review-20261106-a', 'triage.json'));
  record('triage 产物落盘', triageFile.schema === 'eyeguard.triage/1'
    && triageFile.runId === 'trend-review-20261106-a'
    && triageFile.entries.length === 1
    && triageFile.entries[0].unit === 'home'
    && triageFile.entries[0].outcome === 'defect'
    && triageFile.entries[0].note === '确认缺陷', JSON.stringify(triageFile.entries));

  const t2 = runCli(['triage', 'trend-review-20261107-b', 'alpha', '--outcome', 'false_positive', '--config', reviewConfigPath]);
  const t3 = runCli(['triage', 'trend-review-20261108-c', '--outcome', 'audit_pass', '--config', reviewConfigPath]);
  const t4 = runCli(['triage', 'trend-review-20261109-d', '--outcome', 'audit_missed_defect', '--config', reviewConfigPath]);
  record('triage 录入运行级抽检', t2.status === 0 && t3.status === 0 && t4.status === 0,
    tail(`${t2.stderr}${t3.stderr}${t4.stderr}`, 300));

  const badUnit = runCli(['triage', 'trend-review-20261106-a', 'beta', '--outcome', 'defect', '--config', reviewConfigPath]);
  record('triage 拒绝非需复核单元', badUnit.status === 2
    && String(badUnit.stderr).includes('只有需复核（needs_review）单元可录入处置结论'), tail(badUnit.stderr, 300));
  const badUnknown = runCli(['triage', 'trend-review-20261106-a', 'ghost', '--outcome', 'defect', '--config', reviewConfigPath]);
  record('triage 拒绝未知单元', badUnknown.status === 2
    && String(badUnknown.stderr).includes('不在本次运行的复核单元中'), tail(badUnknown.stderr, 300));
  const badAudit = runCli(['triage', 'trend-review-20261106-a', '--outcome', 'audit_pass', '--config', reviewConfigPath]);
  record('triage 拒绝在非 pass 运行抽检', badAudit.status === 2
    && String(badAudit.stderr).includes('只适用于可发布（pass）运行'), tail(badAudit.stderr, 300));
  const badOutcome = runCli(['triage', 'trend-review-20261106-a', 'home', '--outcome', 'maybe', '--config', reviewConfigPath]);
  record('triage 拒绝未知结论', badOutcome.status === 2
    && String(badOutcome.stderr).includes('不支持的处置结论'), tail(badOutcome.stderr, 300));
  const missingOutcome = runCli(['triage', 'trend-review-20261106-a', 'home', '--config', reviewConfigPath]);
  record('triage 拒绝缺少结论', missingOutcome.status === 2
    && String(missingOutcome.stderr).includes('缺少 --outcome'), tail(missingOutcome.stderr, 300));
  const badRun = runCli(['triage', '../escape', '--outcome', 'audit_pass', '--config', reviewConfigPath]);
  record('triage 拒绝非法运行 ID', badRun.status === 2
    && String(badRun.stderr).includes('运行 ID 不合法'), tail(badRun.stderr, 300));

  const after = runCli(['trend', 'trend-review', '--config', reviewConfigPath]);
  const afterText = String(after.stdout ?? '');
  record('复核指标处置与抽检', after.status === 0
    && afterText.includes('处置录入：已处置 2 个单元（真实缺陷 1 / 误报 1 / 预期 0 / 无法复现 0） · 真实缺陷占比 50.000% · 误报率 50.000%')
    && afterText.includes('假通过抽检：已抽检 2 次 pass 运行 · 漏检 1 次 · 假通过率 50.000%'), tail(afterText, 900));

  const report = await readJson(path.join(trendsDir, 'trend-review.json'));
  record('复核指标 JSON 聚合', report.schema === 'eyeguard.trend/1'
    && report.review?.schema === 'eyeguard.review-metrics/1'
    && report.review.project === 'trend-review'
    && report.review.window.runs === 4
    && report.review.units.total === 8
    && report.review.units.needsReview === 3
    && report.review.units.passed === 5
    && Math.abs(report.review.reviewRate - 0.375) < 1e-9
    && report.review.reviewsPerThousandRuns === 750, JSON.stringify(report.review?.window ?? null));
  record('复核指标处置统计', report.review.triage.entries === 4
    && report.review.triage.triagedUnits === 2
    && report.review.triage.defect === 1
    && report.review.triage.falsePositive === 1
    && report.review.triage.defectShare === 0.5
    && report.review.triage.falsePositiveRate === 0.5
    && report.review.triage.auditedPassRuns === 2
    && report.review.triage.missedDefectRuns === 1
    && report.review.triage.falsePassRate === 0.5, JSON.stringify(report.review?.triage ?? null));
  record('复核指标聚类窗口聚合', report.review.clusters.length === 2
    && report.review.clusters[0].code === 'check-unknown'
    && report.review.clusters[0].runs === 2
    && report.review.clusters[0].hits === 3
    && report.review.clusters[1].code === 'diff-threshold', JSON.stringify(report.review?.clusters ?? []));
  record('复核指标序列数据来源', report.review.series.length === 4
    && report.review.series.every((point) => point.reviewSource === 'review')
    && report.review.series.map((point) => point.triageEntries).join(',') === '1,1,1,1',
  JSON.stringify(report.review?.series ?? []));

  const reviewMarkdown = await readFile(path.join(trendsDir, 'trend-review.md'), 'utf8');
  record('复核指标 Markdown', reviewMarkdown.includes('## 复核指标')
    && reviewMarkdown.includes('复核率：37.500%（3/8 个单元）')
    && reviewMarkdown.includes('真实缺陷占比 50.000%')
    && reviewMarkdown.includes('假通过率 50.000%')
    && reviewMarkdown.includes('| 原因 | 类别 | 运行 | 命中 | 可自动化 |')
    && reviewMarkdown.includes('检查项结果未知（unknown）（check-unknown）'), tail(reviewMarkdown, 800));

  const legacy = runCli(['trend', '--config', configPath, '--no-write']);
  const legacyText = String(legacy.stdout ?? '');
  record('复核指标旧数据回退', legacy.status === 0
    && legacyText.includes('注：窗口内 5 次运行没有归因数据（旧版本），复核率按场景级 summary 近似。'),
  tail(legacyText, 500));
  const legacyReport = await readJson(trendJson);
  record('复核指标旧数据 JSON', legacyReport.review.units.total === 10
    && legacyReport.review.units.needsReview === 3
    && legacyReport.review.reviewsPerThousandRuns === 600
    && legacyReport.review.series.every((point) => point.reviewSource === 'summary_fallback'),
  JSON.stringify(legacyReport.review.units));
}

async function scenarioMcp() {
  const before = await readFile(trendJson, 'utf8');
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [cli, 'mcp', '--config', configPath],
    cwd: root,
    env: { ...process.env },
    stderr: 'pipe',
  });
  const client = new Client({ name: 'eyeguard-acceptance-p3e', version: '1.0.0' });
  try {
    await Promise.race([
      client.connect(transport),
      sleep(30000).then(() => { throw new Error('MCP 连接超时'); }),
    ]);
    const tools = await client.listTools();
    const names = tools.tools.map((tool) => tool.name);
    record('MCP 暴露 get_trend', names.includes('get_trend'), names.join(', '));
    record('MCP 暴露 triage_review', names.includes('triage_review'), names.join(', '));

    const trend = await callJson(client, 'get_trend');
    record('MCP 趋势 schema 与窗口', trend.schema === 'eyeguard.trend/1'
      && trend.project === 'trend-demo'
      && trend.window.runs === 5
      && trend.window.scanned === 5
      && trend.window.limit === 10, JSON.stringify(trend.window));
    record('MCP 趋势汇总', trend.summary.passed_runs === 1
      && trend.summary.needs_review_runs === 2
      && trend.summary.blocked_runs === 2
      && trend.summary.total_issues === 15
      && trend.summary.total_new_bugs === 3
      && Math.abs(trend.summary.total_cost_usd - 0.016) < 1e-9, JSON.stringify(trend.summary));
    record('MCP 趋势最近运行', trend.latest.run_id === 'trend-demo-20261105-e'
      && trend.latest.verdict_label === '需复核'
      && trend.latest.issues === 1
      && trend.latest.perf_p95_ms === 150, JSON.stringify(trend.latest));
    record('MCP 趋势序列', trend.series.length === 5
      && trend.series[0].run_id === 'trend-demo-20261101-a'
      && trend.series[4].run_id === 'trend-demo-20261105-e', JSON.stringify(trend.series.map((item) => item.run_id)));
    record('MCP 趋势变化字段', trend.deltas.blocked.direction === 'down'
      && trend.deltas.blocked.better === true
      && trend.deltas.perf_p95_ms.direction === 'down'
      && trend.deltas.causal_cost_usd.direction === 'down', JSON.stringify(trend.deltas));
    record('MCP 趋势提示与热点', trend.alerts.some((item) => item.code === 'blocked_recovered')
      && trend.hotspots[0].scene === 'home'
      && trend.hotspots[0].blocked === 2, JSON.stringify(trend.hotspots[0]));
    record('MCP 趋势只读口径', String(trend.note ?? '').includes('只读聚合')
      && String(trend.note ?? '').includes('不写入趋势产物'));

    const limited = await callJson(client, 'get_trend', { limit: 2 });
    record('MCP 趋势 limit', limited.window.runs === 2
      && limited.window.scanned === 5
      && limited.series.length === 2
      && limited.series[0].run_id === 'trend-demo-20261104-d'
      && limited.summary.blocked_runs === 1
      && limited.summary.needs_review_runs === 1, JSON.stringify(limited.window));

    const triage = await callJson(client, 'triage_review', {
      run_id: 'trend-review-20261107-b',
      unit: 'home',
      outcome: 'by_design',
      note: '设计如此',
    });
    record('MCP triage 录入', triage.run_id === 'trend-review-20261107-b'
      && triage.entries.length === 2
      && triage.entries.some((entry) => entry.unit === 'home' && entry.outcome === 'by_design')
      && String(triage.note ?? '').includes('不改变本次运行的三态结论'), JSON.stringify(triage.entries));
    const badTriage = await client.callTool({
      name: 'triage_review',
      arguments: { run_id: 'trend-review-20261106-a', unit: 'ghost', outcome: 'defect' },
    });
    record('MCP triage 拒绝未知单元', badTriage.isError === true
      && String(badTriage.content?.[0]?.text ?? '').includes('不在本次运行的复核单元中'),
    String(badTriage.content?.[0]?.text ?? ''));

    const reviewTrend = await callJson(client, 'get_trend', { project: reviewConfigPath });
    record('MCP 复核指标', reviewTrend.review_metrics?.units?.total === 8
      && Math.abs(reviewTrend.review_metrics.review_rate - 0.375) < 1e-9
      && reviewTrend.review_metrics.reviews_per_thousand_runs === 750
      && reviewTrend.review_metrics.triage.triaged_units === 3
      && reviewTrend.review_metrics.triage.defect === 1
      && reviewTrend.review_metrics.triage.false_positive === 1
      && reviewTrend.review_metrics.triage.by_design === 1
      && Math.abs(reviewTrend.review_metrics.triage.defect_share - 1 / 3) < 1e-9
      && reviewTrend.review_metrics.triage.audited_pass_runs === 2
      && reviewTrend.review_metrics.triage.missed_defect_runs === 1
      && Math.abs(reviewTrend.review_metrics.triage.false_pass_rate - 0.5) < 1e-9
      && reviewTrend.review_metrics.clusters[0].code === 'check-unknown'
      && reviewTrend.review_metrics.fallback_runs === 0, JSON.stringify(reviewTrend.review_metrics));

    const empty = await callJson(client, 'get_trend', { project: emptyConfigPath });
    record('MCP 趋势空项目', empty.project === 'trend-empty'
      && empty.window.runs === 0
      && String(empty.empty_reason ?? '').includes('没有找到项目「trend-empty」'), JSON.stringify(empty.empty_reason));
  } finally {
    await client.close().catch(() => undefined);
    await sleep(800);
  }
  record('MCP 趋势不写产物', (await readFile(trendJson, 'utf8')) === before);
}

async function main() {
  await rm(tempDir, { recursive: true, force: true });
  await mkdir(tempDir, { recursive: true });
  await mkdir(runsDir, { recursive: true });
  await writeFile(configPath, configYaml(), 'utf8');
  await writeFile(emptyConfigPath, emptyConfigYaml(), 'utf8');
  await writeFile(reviewConfigPath, reviewConfigYaml(), 'utf8');
  for (const run of buildRuns()) {
    await writeRun(run);
  }
  for (const run of buildReviewRuns()) {
    await writeRun(run);
  }
  await mkdir(path.join(runsDir, 'broken-run'), { recursive: true });
  await writeFile(path.join(runsDir, 'broken-run', 'result.json'), '{ not-json', 'utf8');

  await scenarioCli();
  await scenarioReviewMetrics();
  await scenarioMcp();

  console.log('');
  console.log(`验收结果：${checks.length - failed}/${checks.length} 通过${failed > 0 ? `，失败 ${failed}` : ''}`);
  if (failed > 0) process.exitCode = 1;
}

main().catch((error) => {
  console.error(`验收异常：${error.stack ?? error.message}`);
  process.exitCode = 1;
});
