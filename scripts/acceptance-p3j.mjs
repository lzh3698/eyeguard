import { spawn, spawnSync } from 'node:child_process';
import { access, cp, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

import { PACKAGE_VERSION } from './lib/package-version.mjs';
const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const cli = path.join(root, 'dist', 'cli', 'index.js');
const mockVision = path.join(root, 'scripts', 'mock-vision-server.mjs');
const tempDir = path.join(root, '.tmp', 'acceptance-p3j');
const perfPort = 5214;
const bugPort = 5215;
const visionPort = 5216;
const sitePort = 5173;
const mockBase = `http://127.0.0.1:${visionPort}`;
const siteUrl = `http://127.0.0.1:${sitePort}`;

const perfConfigPath = path.join(tempDir, 'perf.yaml');
const perfRegressedPath = path.join(tempDir, 'perf-regressed.yaml');
const perfBugConfigPath = path.join(tempDir, 'perf-bug.yaml');
const visionConfigPath = path.join(tempDir, 'vision.yaml');
const nopriceConfigPath = path.join(tempDir, 'vision-noprice.yaml');
const runsDir = path.join(tempDir, '.eyeguard', 'runs');
const cacheDir = path.join(tempDir, '.eyeguard', 'cache', 'vision');
const perfBaselineRoot = path.join(tempDir, '.eyeguard', 'perf-baselines');
const approvalLog = path.join(perfBaselineRoot, 'approvals.jsonl');

const checks = [];
let failed = 0;
let mockProcess = null;

function record(name, ok, detail = '') {
  checks.push({ name, ok, detail });
  if (!ok) failed += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function runCli(args, timeout = 300000) {
  return spawnSync(process.execPath, [cli, ...args], {
    cwd: root,
    encoding: 'utf8',
    timeout,
    windowsHide: true,
  });
}

function tail(text, limit = 700) {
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

async function listRunNames() {
  if (!(await exists(runsDir))) return [];
  const entries = await readdir(runsDir, { withFileTypes: true });
  return entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name);
}

async function runConfig(project, configPath, timeout = 240000) {
  const before = new Set(await listRunNames());
  const proc = runCli(['run', project, '--config', configPath], timeout);
  const after = await listRunNames();
  const created = after.filter((name) => !before.has(name));
  const output = `${proc.stdout ?? ''}\n${proc.stderr ?? ''}`;
  if (created.length !== 1) {
    record(`${project} 运行目录`, false, `新增 ${created.length} 个；${tail(output)}`);
    return { proc, output };
  }
  const runDir = path.join(runsDir, created[0]);
  let result;
  try {
    result = await readJson(path.join(runDir, 'result.json'));
  } catch (error) {
    record(`${project} result.json`, false, String(error.message));
    return { proc, output, runDir };
  }
  return { proc, output, runDir, result, configPath };
}

function sceneOf(run, name) {
  return run?.result?.scenes?.find((scene) => scene.name === name);
}

function isPortOpen(port) {
  return new Promise((resolve) => {
    const socket = net.connect({ host: '127.0.0.1', port });
    socket.setTimeout(1200);
    socket.on('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.on('timeout', () => {
      socket.destroy();
      resolve(false);
    });
    socket.on('error', () => resolve(false));
  });
}

async function waitForMock() {
  for (let i = 0; i < 60; i += 1) {
    try {
      const response = await fetch(`${mockBase}/health`);
      if (response.ok) return;
    } catch {
      // 继续等待
    }
    await sleep(200);
  }
  throw new Error('mock 视觉服务未就绪');
}

async function startMock() {
  mockProcess = spawn(process.execPath, [mockVision], {
    cwd: root,
    env: { ...process.env, MOCK_VISION_PORT: String(visionPort) },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  mockProcess.stdout.on('data', (chunk) => process.stdout.write(`[mock] ${chunk}`));
  mockProcess.stderr.on('data', (chunk) => process.stderr.write(`[mock] ${chunk}`));
  await waitForMock();
}

async function stopMock() {
  if (!mockProcess) return;
  mockProcess.kill();
  mockProcess = null;
  await sleep(500);
}

async function controlVision(a, b) {
  const response = await fetch(`${mockBase}/control`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ a, b }),
  });
  if (!response.ok) throw new Error(`mock control 失败：${response.status}`);
}

function perfYaml(options) {
  const { project, port, isolated = true, baseline = true, loadPath = '/' } = options;
  const baselineBlock = baseline
    ? `  baseline:
    enabled: true
    tolerance_pct: 20
    min_delta_ms: 10
`
    : '';
  return `project: ${project}
type: perf
base_url: http://127.0.0.1:${port}
start_command: node perf-server.mjs ${port}
ready_wait_ms: 5000

perf:
  isolated: ${isolated}
  allow_on_production: false
  duration_ms: 600
  concurrency: 3
  warmup_ms: 100
  timeout_ms: 2000
  method: GET
  path: ${loadPath}
  max_samples: 200
${baselineBlock}
gate:
  allow_unknown: false
  require_all_checks_compiled: true

scenes:
  - name: fast-load
    actions:
      - load:
          name: fast
          path: ${loadPath}
          duration_ms: 600
          concurrency: 3
    checks:
      - type: metric
        expr: "errorRate === 0"
        description: "错误率为 0"
      - type: metric
        expr: "p95Ms < 500"
        description: "p95 低于 500ms"
`;
}

function bugPerfYaml() {
  return `project: acceptance-p3j-perf-bug
type: perf
base_url: http://127.0.0.1:${bugPort}
start_command: node perf-server.mjs ${bugPort}
ready_wait_ms: 5000

perf:
  isolated: true
  duration_ms: 500
  concurrency: 2
  warmup_ms: 100
  method: GET
  path: /
  baseline:
    enabled: true
    tolerance_pct: 20
    min_delta_ms: 10

scenes:
  - name: impossible-latency
    actions:
      - load:
          name: impossible
          path: /
    checks:
      - type: metric
        expr: "p95Ms < 0.001"
        description: "故意设置不可能的 p95 阈值"
`;
}

function visionYaml(options) {
  const { project, pricing = true, cacheEnabled = true, maxEntries = 1, maxCostUsd = 0.01 } = options;
  const pricingBlock = pricing
    ? `      pricing:
        input_per_million: 100
        output_per_million: 100
`
    : '';
  return `project: ${project}
type: web
base_url: ${siteUrl}
start_command: node ../../examples/demo-site/server.mjs
ready_wait_ms: 10000
browser: msedge
headless: true
viewport:
  width: 1280
  height: 720
baseline:
  dir: .eyeguard/baselines
  require_approval: false
diff:
  pixel_threshold: 0.001
  pixelmatch_threshold: 0.1
  ignore_regions: []
capture:
  console_errors: true
  network_failures: true
  ignore_network_patterns: []
  full_page: false
  stabilize: true
  # CI 上这个演示站点的首个浏览器用例偶发导航超过 15s（2026-12-10 分片 4 两次失败均在
  # 动作 1 的 page.goto）；对齐其它浏览器夹具用 30s，服务未就绪仍由 start_command 报错。
  timeout_ms: 30000
gate:
  allow_unknown: false
  require_all_checks_compiled: true
  risk_budget:
    max_cost_usd: ${maxCostUsd}
vision:
  enabled: true
  only_on_diff: false
  require_agreement: true
  cache:
    enabled: ${cacheEnabled}
    max_entries: ${maxEntries}
    dir: .eyeguard/cache/vision
  providers:
    - name: provider-a
      kind: openai-compatible
      model: mock-a
      base_url: ${mockBase}/a
      timeout_ms: 10000
      max_tokens: 800
      temperature: 0
${pricingBlock}    - name: provider-b
      kind: openai-compatible
      model: mock-b
      base_url: ${mockBase}/b
      timeout_ms: 10000
      max_tokens: 800
      temperature: 0
${pricingBlock}scenes:
  - name: home
    actions:
      - goto: /
      - wait_ms: 500
      - screenshot: home
    checks:
      - type: deterministic
        expr: "document.querySelector('#cta') !== null"
        description: "主行动按钮存在"
      - type: vision
        text: "主按钮完整可见，没有重叠或缺块"
`;
}

async function readApprovals() {
  if (!(await exists(approvalLog))) return [];
  const text = await readFile(approvalLog, 'utf8');
  return text.split('\n').filter((line) => line.trim().length > 0).map((line) => JSON.parse(line));
}

async function startMcp(configPath) {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [cli, 'mcp', '--config', configPath],
    cwd: root,
    env: { ...process.env },
    stderr: 'pipe',
  });
  const client = new Client({ name: 'eyeguard-acceptance-p3j', version: '1.0.0' });
  await Promise.race([
    client.connect(transport),
    sleep(30000).then(() => { throw new Error('MCP 连接超时'); }),
  ]);
  return client;
}

function parseToolPayload(response) {
  const text = response.content?.[0]?.text ?? '';
  try {
    return { text, payload: JSON.parse(text) };
  } catch {
    return { text, payload: null };
  }
}

async function scenarioRegistry() {
  const version = runCli(['--version'], 30000);
  record('CLI 版本', String(version.stdout).trim() === PACKAGE_VERSION, String(version.stdout).trim());
  const adapters = runCli(['adapters'], 60000);
  const text = `${adapters.stdout ?? ''}\n${adapters.stderr ?? ''}`;
  record('适配器声明性能基线能力', adapters.status === 0
    && text.includes('性能基线') && text.includes('人工批准'), tail(text, 300));
}

async function scenarioPerfBaseline() {
  const first = await runConfig('acceptance-p3j-perf', perfConfigPath);
  if (!first.result) return null;
  const scene = sceneOf(first, 'fast-load');
  const load = scene?.perfLoads?.[0];
  record('缺基线运行退出码', first.proc.status === 1, String(first.proc.status));
  record('缺基线运行结论', first.result.verdict === 'needs_review', String(first.result.verdict));
  record('缺基线标记', load?.baseline?.status === 'missing'
    && first.result.summary.perfBaselineMissing === 1
    && first.result.summary.perfBaselineRegressions === 0,
  JSON.stringify({ status: load?.baseline?.status, missing: first.result.summary.perfBaselineMissing }));
  record('缺基线原因可操作', (first.result.reasons ?? []).some((reason) =>
    reason.includes('缺少已批准的性能基线') && reason.includes('approve-perf')),
  (first.result.reasons ?? []).join('；'));
  record('缺基线控制台提示', first.output.includes('缺基线 1'), tail(first.output, 300));
  const md = await readFile(path.join(first.runDir, 'report.md'), 'utf8');
  record('缺基线 Markdown 报告', md.includes('性能基线：')
    && md.includes('缺少已批准的性能基线（结论最高需复核）'));
  const html = await readFile(path.join(first.runDir, 'report.html'), 'utf8');
  record('缺基线 HTML 报告', html.includes('1 缺 / 0 回退') && html.includes('性能基线'));

  const baselineFile = path.join(perfBaselineRoot, 'acceptance-p3j-perf', 'fast-load', 'fast.json');
  record('审批前无基线文件', (await exists(baselineFile)) === false);

  const approve = runCli(['approve-perf', first.result.runId, 'fast-load', '--config', perfConfigPath]);
  const approveText = `${approve.stdout ?? ''}\n${approve.stderr ?? ''}`;
  record('CLI 批准性能基线', approve.status === 0
    && approveText.includes('已批准性能基线：acceptance-p3j-perf / fast-load / fast'),
  tail(approveText, 300));
  record('CLI 批准输出环境与容差', approveText.includes('隔离环境：是') && approveText.includes('容差 20%'));
  record('性能基线文件落盘', await exists(baselineFile));
  if (await exists(baselineFile)) {
    const entry = await readJson(baselineFile);
    record('性能基线结构', entry.schema === 'eyguard.perf-baseline/1'
      && entry.project === 'acceptance-p3j-perf'
      && entry.scene === 'fast-load'
      && entry.load === 'fast'
      && entry.runId === first.result.runId
      && entry.isolated === true
      && entry.tolerancePct === 20
      && entry.metrics.p95Ms > 0
      && entry.metrics.p99Ms >= entry.metrics.p95Ms
      && entry.metrics.errorRate === 0
      && typeof entry.approvedAt === 'string'
      && entry.approvedBy.length > 0, JSON.stringify(entry.metrics));
  }
  let approvals = await readApprovals();
  record('审批记录追加', approvals.length === 1
    && approvals[0].action === 'approve'
    && approvals[0].load === 'fast'
    && approvals[0].forced === undefined, JSON.stringify(approvals.at(-1)));
  record('首次审批无历史归档', (await exists(path.join(perfBaselineRoot, 'acceptance-p3j-perf', 'fast-load', 'history'))) === false);

  const entry = await readJson(baselineFile);
  entry.metrics = { avgMs: 30000, p95Ms: 60000, p99Ms: 90000, errorRate: 0, rps: 1 };
  await writeFile(baselineFile, JSON.stringify(entry, null, 2), 'utf8');
  const matched = await runConfig('acceptance-p3j-perf', perfConfigPath);
  if (!matched.result) return null;
  const matchedLoad = sceneOf(matched, 'fast-load')?.perfLoads?.[0];
  record('容差内运行通过', matched.proc.status === 0
    && matched.result.verdict === 'pass'
    && matchedLoad?.baseline?.status === 'matched', JSON.stringify({
    exit: matched.proc.status,
    verdict: matched.result.verdict,
    status: matchedLoad?.baseline?.status,
  }));
  record('容差内不误报回退', matched.result.summary.perfBaselineRegressions === 0
    && matched.result.summary.perfBaselineMissing === 0,
  JSON.stringify(matched.result.summary.perfBaselineRegressions));
  const matchedMd = await readFile(path.join(matched.runDir, 'report.md'), 'utf8');
  record('容差内 Markdown 报告', matchedMd.includes('在容差 20% 内'));

  entry.metrics = { avgMs: 1, p95Ms: 1, p99Ms: 1, errorRate: 0, rps: 1000 };
  await writeFile(baselineFile, JSON.stringify(entry, null, 2), 'utf8');
  const regressed = await runConfig('acceptance-p3j-perf', perfRegressedPath);
  if (!regressed.result) return null;
  const regressedLoad = sceneOf(regressed, 'fast-load')?.perfLoads?.[0];
  record('性能回退运行降级', regressed.proc.status === 1
    && regressed.result.verdict === 'needs_review'
    && regressedLoad?.baseline?.status === 'regressed', JSON.stringify({
    exit: regressed.proc.status,
    verdict: regressed.result.verdict,
    status: regressedLoad?.baseline?.status,
    regressions: regressedLoad?.baseline?.regressions,
  }));
  record('性能回退计数与原因', regressed.result.summary.perfBaselineRegressions === 1
    && (regressed.result.reasons ?? []).some((reason) =>
      reason.includes('性能回退') && reason.includes('容差 20%')),
  (regressed.result.reasons ?? []).join('；'));
  record('性能回退控制台提示', regressed.output.includes('基线回退 1'), tail(regressed.output, 300));
  const regressedHtml = await readFile(path.join(regressed.runDir, 'report.html'), 'utf8');
  record('性能回退 HTML 报告', regressedHtml.includes('0 缺 / 1 回退'));

  const noIsolatedPath = path.join(tempDir, 'perf-notisolated.yaml');
  await writeFile(noIsolatedPath, perfYaml({
    project: 'acceptance-p3j-perf',
    port: perfPort,
    isolated: false,
    baseline: true,
  }), 'utf8');
  const mismatch = await runConfig('acceptance-p3j-perf', noIsolatedPath);
  if (!mismatch.result) return null;
  const mismatchLoad = sceneOf(mismatch, 'fast-load')?.perfLoads?.[0];
  record('基线环境不一致降级', mismatch.proc.status === 1
    && mismatch.result.verdict === 'needs_review'
    && mismatchLoad?.baseline?.status === 'environment_mismatch',
  JSON.stringify({ exit: mismatch.proc.status, status: mismatchLoad?.baseline?.status }));
  record('环境不一致原因', (mismatch.result.reasons ?? []).some((reason) =>
    reason.includes('性能基线环境不一致')), (mismatch.result.reasons ?? []).join('；'));

  const client = await startMcp(noIsolatedPath);
  try {
    const tools = await client.listTools();
    const names = tools.tools.map((tool) => tool.name);
    record('MCP 暴露 approve_perf_baseline', names.includes('approve_perf_baseline'), names.join(', '));
    const approveResponse = await client.callTool({
      name: 'approve_perf_baseline',
      arguments: { scene: 'fast-load', load: 'fast', run_id: mismatch.result.runId },
    });
    const { payload: approved } = parseToolPayload(approveResponse);
    record('MCP 批准性能基线', approved?.ok === true
      && approved.scene === 'fast-load'
      && approved.load === 'fast'
      && approved.isolated === false
      && approved.tolerance_pct === 20
      && typeof approved.approved_by === 'string',
    JSON.stringify({ ok: approved?.ok, isolated: approved?.isolated }));
    record('MCP 批准返回路径', typeof approved?.baseline === 'string'
      && await exists(approved.baseline)
      && typeof approved?.approvals_log === 'string'
      && await exists(approved.approvals_log));
    record('再次审批归档历史', typeof approved?.archived_to === 'string'
      && await exists(approved.archived_to));
    approvals = await readApprovals();
    record('再次审批记录追加', approvals.length === 2
      && approvals[1].isolated === false
      && approvals[1].load === 'fast', JSON.stringify(approvals.at(-1)));

    const reportResponse = await client.callTool({
      name: 'get_report',
      arguments: { run_id: regressed.result.runId },
    });
    const { payload: report } = parseToolPayload(reportResponse);
    const remoteLoad = report?.evidence?.[0]?.perf_loads?.[0];
    record('MCP 报告含性能基线状态', remoteLoad?.baseline?.status === 'regressed'
      && report?.summary?.perf_baseline_regressions === 1,
    JSON.stringify({ status: remoteLoad?.baseline?.status }));
    record('MCP 报告含成本字段', report?.cost
      && report.cost.total_usd === null
      && report.cost.limit_usd === null
      && report.cost.exceeded === false
      && Array.isArray(report.cost.sources)
      && report.cost.sources.length === 0, JSON.stringify(report?.cost));
  } finally {
    await client.close().catch(() => undefined);
    await sleep(500);
  }

  return { first, regressed, mismatch };
}

async function scenarioBlockedApproval() {
  const blockedRun = await runConfig('acceptance-p3j-perf-bug', perfBugConfigPath);
  if (!blockedRun.result) return;
  record('阻断压测运行结论', blockedRun.proc.status === 2
    && blockedRun.result.verdict === 'blocked', String(blockedRun.result.verdict));
  const refused = runCli(['approve-perf', blockedRun.result.runId, 'impossible-latency', '--config', perfBugConfigPath]);
  const refusedText = `${refused.stdout ?? ''}\n${refused.stderr ?? ''}`;
  record('CLI 默认拒绝阻断场景', refused.status === 2
    && refusedText.includes('默认拒绝批准性能基线'), tail(refusedText, 300));
  const forced = runCli([
    'approve-perf', blockedRun.result.runId, 'impossible-latency', '--config', perfBugConfigPath, '--force',
  ]);
  record('CLI 强制批准阻断场景', forced.status === 0, tail(`${forced.stdout}\n${forced.stderr}`, 300));
  const forcedBaseline = path.join(
    perfBaselineRoot, 'acceptance-p3j-perf-bug', 'impossible-latency', 'impossible.json',
  );
  record('强制批准基线落盘', await exists(forcedBaseline));
  const approvals = await readApprovals();
  record('强制审批标记', approvals.length === 3 && approvals[2].forced === true,
    JSON.stringify(approvals.at(-1)));
}

async function scenarioCostAndCache() {
  await rm(cacheDir, { recursive: true, force: true });
  await controlVision('pass', 'pass');
  const run = await runConfig('acceptance-p3j-vision', visionConfigPath);
  if (!run.result) return null;
  record('成本预算超限运行退出码', run.proc.status === 2, String(run.proc.status));
  record('成本预算超限结论', run.result.verdict === 'blocked', String(run.result.verdict));
  const cost = run.result.cost;
  record('成本汇总按来源统计', cost
    && cost.sources.length === 1
    && cost.sources[0].kind === 'vision'
    && cost.sources[0].calls === 2
    && cost.sources[0].cachedCalls === 0
    && Math.abs((cost.sources[0].costUsd ?? 0) - 0.24) < 1e-9
    && Math.abs((cost.totalUsd ?? 0) - 0.24) < 1e-9
    && cost.limitUsd === 0.01
    && cost.exceeded === true
    && cost.unpricedCalls === 0, JSON.stringify(cost));
  record('风险预算记录成本用量', run.result.risk.passed === false
    && Math.abs((run.result.risk.usage.costUsd ?? 0) - 0.24) < 1e-9,
  JSON.stringify(run.result.risk.usage));
  record('成本熔断原因', (run.result.reasons ?? []).some((reason) =>
    reason.includes('风险预算熔断') && reason.includes('超过风险预算')),
  (run.result.reasons ?? []).join('；'));
  record('成本控制台摘要', run.output.includes('成本：合计') && run.output.includes('已超限')
    && run.output.includes('预算 $0.010000'), tail(run.output, 400));
  const md = await readFile(path.join(run.runDir, 'report.md'), 'utf8');
  record('成本 Markdown 报告', md.includes('模型成本合计：$0.240000')
    && md.includes('预算 $0.010000（已超限）'));
  const html = await readFile(path.join(run.runDir, 'report.html'), 'utf8');
  record('成本 HTML 报告', html.includes('模型成本合计') && html.includes('已超限'));
  const cacheFiles = (await exists(cacheDir))
    ? (await readdir(cacheDir)).filter((name) => name.endsWith('.json'))
    : [];
  record('视觉缓存条目上限生效', cacheFiles.length === 1, `${cacheFiles.length} 个：${cacheFiles.join(',')}`);
  return run;
}

async function scenarioUnpricedHonesty(costRun) {
  const run = await runConfig('acceptance-p3j-noprice', nopriceConfigPath);
  if (!run.result) return;
  const cost = run.result.cost;
  record('未配置单价运行结论', run.proc.status === 2 && run.result.verdict === 'blocked',
    `exit=${run.proc.status}, verdict=${run.result.verdict}`);
  record('未配置单价如实标记', cost
    && cost.totalUsd === undefined
    && cost.limitUsd === 0.02
    && cost.exceeded === false
    && cost.unpricedCalls === 2
    && cost.sources.length === 1
    && cost.sources[0].costUsd === undefined
    && cost.sources[0].calls === 2, JSON.stringify(cost));
  record('未配置单价配置上限时失败关闭', run.result.risk.passed === false
    && run.result.risk.usage.costUsd === undefined
    && run.result.risk.usage.unpricedCalls === 2
    && (run.result.reasons ?? []).some((reason) => reason.includes('未计价模型调用')),
  JSON.stringify(run.result.risk));
  record('未配置单价控制台提示', run.output.includes('未配置模型单价')
    && run.output.includes('预算 $0.020000 无法核对'),
  tail(run.output, 300));
  const md = await readFile(path.join(run.runDir, 'report.md'), 'utf8');
  record('未配置单价 Markdown 报告', md.includes('模型成本合计：未配置单价')
    && md.includes('预算 $0.020000 无法核对'));
  const html = await readFile(path.join(run.runDir, 'report.html'), 'utf8');
  record('未配置单价 HTML 报告', html.includes('未配置单价') && html.includes('无法核对'));
  if (costRun?.result) {
    const rejected = runCli(['approve-perf', costRun.result.runId, 'home', '--config', visionConfigPath]);
    const text = `${rejected.stdout ?? ''}\n${rejected.stderr ?? ''}`;
    record('非性能项目拒绝性能审批', rejected.status === 2
      && text.includes('只有 perf 项目可以批准性能基线'), tail(text, 300));
  }
}

async function main() {
  for (const port of [perfPort, bugPort, visionPort, sitePort]) {
    if (await isPortOpen(port)) {
      throw new Error(`端口 ${port} 已被占用；请先停止相关服务再跑验收`);
    }
  }
  await rm(tempDir, { recursive: true, force: true });
  await mkdir(tempDir, { recursive: true });
  await cp(path.join(root, 'examples', 'perf-demo', 'server.mjs'), path.join(tempDir, 'perf-server.mjs'));
  await writeFile(perfConfigPath, perfYaml({
    project: 'acceptance-p3j-perf',
    port: perfPort,
    isolated: true,
    baseline: true,
  }), 'utf8');
  await writeFile(perfBugConfigPath, bugPerfYaml(), 'utf8');
  await writeFile(perfRegressedPath, perfYaml({
    project: 'acceptance-p3j-perf',
    port: perfPort,
    isolated: true,
    baseline: true,
    loadPath: '/slow',
  }), 'utf8');
  await writeFile(visionConfigPath, visionYaml({
    project: 'acceptance-p3j-vision',
    pricing: true,
    cacheEnabled: true,
    maxEntries: 1,
    maxCostUsd: 0.01,
  }), 'utf8');
  await writeFile(nopriceConfigPath, visionYaml({
    project: 'acceptance-p3j-noprice',
    pricing: false,
    cacheEnabled: false,
    maxCostUsd: 0.02,
  }), 'utf8');

  try {
    await scenarioRegistry();
    await scenarioPerfBaseline();
    await scenarioBlockedApproval();
    await startMock();
    const costRun = await scenarioCostAndCache();
    await scenarioUnpricedHonesty(costRun);
    record(`端口 ${sitePort} 未残留`, (await isPortOpen(sitePort)) === false);
  } finally {
    await stopMock();
    for (const port of [perfPort, bugPort]) {
      record(`端口 ${port} 未残留`, (await isPortOpen(port)) === false);
    }
  }

  console.log('');
  console.log(`验收结果：${checks.length - failed}/${checks.length} 通过`);
  if (failed > 0) {
    console.log('失败项：');
    for (const check of checks.filter((item) => !item.ok)) {
      console.log(`- ${check.name}${check.detail ? `：${check.detail}` : ''}`);
    }
    process.exitCode = 1;
  }
}

main().catch(async (error) => {
  console.error(`验收中断：${error.stack ?? error.message}`);
  await stopMock().catch(() => undefined);
  process.exitCode = 2;
});
