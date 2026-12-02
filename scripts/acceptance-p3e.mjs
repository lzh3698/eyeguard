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

function makeResult({ runId, at, project = 'trend-demo', verdict, scenes, summary = {} }) {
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
    vision: {},
    coverage: {},
    risk: {},
    environment: {},
    artifacts: {},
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
  for (const run of buildRuns()) {
    await writeRun(run);
  }
  await mkdir(path.join(runsDir, 'broken-run'), { recursive: true });
  await writeFile(path.join(runsDir, 'broken-run', 'result.json'), '{ not-json', 'utf8');

  await scenarioCli();
  await scenarioMcp();

  console.log('');
  console.log(`验收结果：${checks.length - failed}/${checks.length} 通过${failed > 0 ? `，失败 ${failed}` : ''}`);
  if (failed > 0) process.exitCode = 1;
}

main().catch((error) => {
  console.error(`验收异常：${error.stack ?? error.message}`);
  process.exitCode = 1;
});
