import { spawn, spawnSync } from 'node:child_process';
import { access, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

import { PACKAGE_VERSION } from './lib/package-version.mjs';
const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const cli = path.join(root, 'dist', 'cli', 'index.js');
const mockServer = path.join(root, 'scripts', 'mock-explorer-server.mjs');
const tempDir = path.join(root, '.tmp', 'acceptance-p3b');
const configPath = path.join(tempDir, 'eyeguard.yaml');
const historyPath = path.join(tempDir, '.eyeguard', 'bug-history.json');
const sitePort = 5331;
const siteUrl = `http://127.0.0.1:${sitePort}`;
const mockPort = 5332;
const mockBase = `http://127.0.0.1:${mockPort}`;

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

function configYaml() {
  return `project: acceptance-p3b
type: web
base_url: ${siteUrl}
start_command: set PORT=${sitePort}&& node ../../examples/explorer-site/server.mjs
ready_wait_ms: 60000
browser: msedge
headless: true
viewport:
  width: 1280
  height: 720
baseline:
  dir: .eyeguard/baselines
  require_approval: true
  drift_alert_runs: 3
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
  timeout_ms: 45000
gate:
  allow_unknown: false
  require_all_checks_compiled: true
  coverage:
    required_states:
      - 首页
      - 商品列表
      - 商品详情
      - 购物车
      - 结算页
explorer:
  enabled: true
  goal: 探索购物流程，发现死按钮、控制台错误、布局溢出与视觉缺陷
  strategy: state-machine
  allow_combinations: false
  record_video: false
  settle_ms: 300
  max_elements: 40
  verify_repro: true
  invariant_checks:
    - no_horizontal_overflow
  budget:
    max_steps: 12
    max_minutes: 5
    max_tokens: 100000
  provider:
    name: explorer-mock
    kind: openai-compatible
    model: mock-explorer
    base_url: ${mockBase}
    timeout_ms: 30000
    max_tokens: 800
    temperature: 0
scenes: []
`;
}

async function control(mode) {
  const response = await fetch(`${mockBase}/control`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ mode }),
  });
  if (!response.ok) throw new Error(`mock control 失败：${response.status}`);
}

async function waitForMock() {
  for (let i = 0; i < 100; i += 1) {
    try {
      const response = await fetch(`${mockBase}/health`);
      if (response.ok) return;
    } catch {
      // 继续等待
    }
    await sleep(200);
  }
  throw new Error('mock 决策服务未就绪');
}

async function startMock() {
  if (await isPortOpen(mockPort)) {
    throw new Error(`端口 ${mockPort} 已被占用，无法启动 mock 决策服务`);
  }
  mockProcess = spawn(process.execPath, [mockServer], {
    cwd: root,
    env: { ...process.env, MOCK_EXPLORER_PORT: String(mockPort) },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  mockProcess.stdout.on('data', (chunk) => process.stdout.write(`[mock] ${chunk}`));
  mockProcess.stderr.on('data', (chunk) => process.stderr.write(`[mock] ${chunk}`));
  await waitForMock();
}

async function stopMock() {
  if (!mockProcess) return;
  const pid = mockProcess.pid;
  mockProcess.kill();
  mockProcess = null;
  await sleep(500);
  if (pid && await isPortOpen(mockPort)) {
    spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true });
    await sleep(300);
  }
}

async function runExplore(label, mode, extraArgs = []) {
  await control(mode);
  const started = Date.now();
  const proc = runCli(['explore', 'acceptance-p3b', '--config', configPath, ...extraArgs], 600000);
  const elapsed = Date.now() - started;
  const output = `${proc.stdout ?? ''}\n${proc.stderr ?? ''}`;
  const match = output.match(/^数据：(.+result\.json)\s*$/m);
  if (!match) {
    record(`${label} 运行结果路径`, false,
      `耗时 ${elapsed}ms，status=${proc.status}；output=${tail(output, 1200)}`);
    return null;
  }
  const resultPath = match[1].trim();
  let result;
  try {
    result = await readJson(resultPath);
  } catch (error) {
    record(`${label} result.json`, false, `${resultPath}：${error.message}`);
    return null;
  }
  return { runDir: path.dirname(resultPath), result, proc, output };
}

function checkBasics(label, run, expected) {
  if (!run) return false;
  const { result, proc } = run;
  record(`${label} 退出码`, proc.status === expected.exit, `实际 ${proc.status}`);
  record(`${label} 总结论`, result.verdict === expected.verdict, result.verdict);
  record(`${label} result schema`, result.schemaVersion === 'eyeguard.p2-adapters/10', String(result.schemaVersion));
  record(`${label} 探索状态`, result.explore?.status === expected.status, String(result.explore?.status));
  return true;
}

async function readHistory() {
  return readJson(historyPath);
}

function scopeOf(history) {
  return history?.scopes?.find((scope) => scope.project === 'acceptance-p3b' && scope.type === 'web');
}

function historyEntryOf(history) {
  return scopeOf(history)?.bugs?.[0];
}

async function scenarioDeadFirst() {
  const run = await runExplore('dead-1', 'dead');
  if (!checkBasics('dead-1', run, { exit: 1, verdict: 'needs_review', status: 'explored' })) return null;
  const { result, runDir, output } = run;
  const bug = result.explore.bugs[0];
  const history = result.bugHistory;
  record('dead-1 历史状态', history?.status === 'updated'
    && history?.tracked === 1
    && history?.open === 1
    && history?.newBugs === 1
    && history?.recurringBugs === 0
    && history?.notSeenBugs === 0
    && history?.runBugs === 1, JSON.stringify(history));
  record('dead-1 摘要历史计数', result.summary.bugHistoryTracked === 1
    && result.summary.bugHistoryNew === 1
    && result.summary.bugHistoryRecurring === 0
    && result.summary.bugHistoryNotSeen === 0, JSON.stringify(result.summary));
  record('dead-1 bug 指纹', /^[0-9a-f]{16}$/.test(bug?.fingerprint ?? ''), String(bug?.fingerprint));
  record('dead-1 bug 历史标记', bug?.historyStatus === 'new'
    && bug?.historyFirstSeenRun === result.runId
    && bug?.historyOccurrences === 1, `${bug?.historyStatus}/${bug?.historyFirstSeenRun}/${bug?.historyOccurrences}`);

  const bugJson = await readJson(path.join(runDir, 'bugs', `${bug.id}.json`));
  record('dead-1 bug 单 schema', bugJson.schema_version === 'eyeguard.bug/2', String(bugJson.schema_version));
  record('dead-1 bug 单指纹', bugJson.fingerprint === bug.fingerprint, String(bugJson.fingerprint));

  record('dead-1 历史文件存在', await exists(historyPath));
  const file = await readHistory();
  const entry = historyEntryOf(file);
  record('dead-1 历史文件结构', file.schemaVersion === 'eyeguard.bug-history/1'
    && scopeOf(file)?.lastRunId === result.runId
    && entry?.status === 'open'
    && entry?.occurrences === 1
    && entry?.firstSeen?.runId === result.runId
    && entry?.examples?.length === 1, JSON.stringify({
    schema: file.schemaVersion,
    lastRun: scopeOf(file)?.lastRunId,
    entry,
  }));
  record('dead-1 历史证据链', entry?.examples?.[0]?.artifact === bug.artifact
    && entry?.examples?.[0]?.bugId === bug.id, JSON.stringify(entry?.examples));

  const md = await readFile(path.join(runDir, 'report.md'), 'utf8');
  const html = await readFile(path.join(runDir, 'report.html'), 'utf8');
  record('dead-1 报告历史区', md.includes('### Bug 历史追踪')
    && md.includes('本次新增 1')
    && html.includes('Bug 历史追踪')
    && html.includes(bug.fingerprint), tail(md, 400));
  record('dead-1 控制台历史行', output.includes(`Bug 历史：追踪 1 个（开放 1）· 新增 1 / 复发 0 / 未再出现 0`), tail(output));
  return { runId: result.runId, fingerprint: bug.fingerprint, title: bug.title };
}

async function scenarioDeadRecurring(first) {
  const run = await runExplore('dead-2', 'dead');
  if (!checkBasics('dead-2', run, { exit: 1, verdict: 'needs_review', status: 'explored' })) return;
  const { result, runDir } = run;
  const bug = result.explore.bugs[0];
  const history = result.bugHistory;
  record('dead-2 复发计数', history?.status === 'updated'
    && history?.tracked === 1
    && history?.open === 1
    && history?.newBugs === 0
    && history?.recurringBugs === 1
    && history?.notSeenBugs === 0, JSON.stringify(history));
  record('dead-2 指纹稳定', bug?.fingerprint === first?.fingerprint, `${first?.fingerprint} / ${bug?.fingerprint}`);
  record('dead-2 bug 历史标记', bug?.historyStatus === 'recurring'
    && bug?.historyFirstSeenRun === first?.runId
    && bug?.historyOccurrences === 2, `${bug?.historyStatus}/${bug?.historyFirstSeenRun}/${bug?.historyOccurrences}`);

  const entry = historyEntryOf(await readHistory());
  record('dead-2 历史文件累加', entry?.status === 'open'
    && entry?.occurrences === 2
    && entry?.missedRuns === 0
    && entry?.firstSeen?.runId === first?.runId
    && entry?.lastSeen?.runId === result.runId
    && entry?.examples?.length === 2, JSON.stringify(entry));
  const md = await readFile(path.join(runDir, 'report.md'), 'utf8');
  record('dead-2 报告复发标记', md.includes('复发（首见')
    && md.includes('第 2 次')
    && md.includes(first?.runId ?? 'missing'), tail(md, 400));
}

async function scenarioHappyNotSeen(first) {
  const run = await runExplore('happy', 'happy');
  if (!checkBasics('happy', run, { exit: 0, verdict: 'pass', status: 'explored' })) return null;
  const { result, runDir, output } = run;
  const history = result.bugHistory;
  record('happy 无 bug', result.explore.bugs.length === 0, String(result.explore.bugs.length));
  record('happy 未再出现计数', history?.status === 'updated'
    && history?.tracked === 1
    && history?.open === 0
    && history?.newBugs === 0
    && history?.recurringBugs === 0
    && history?.notSeenBugs === 1
    && history?.runBugs === 0, JSON.stringify(history));
  record('happy 摘要未再出现', result.summary.bugHistoryTracked === 1
    && result.summary.bugHistoryNotSeen === 1, JSON.stringify(result.summary));

  const entry = historyEntryOf(await readHistory());
  record('happy 未再出现清单', history?.notSeen?.[0]?.fingerprint === first?.fingerprint
    && history?.notSeen?.[0]?.missedRuns === 1
    && history?.notSeen?.[0]?.lastSeenRun === entry?.lastSeen?.runId,
  JSON.stringify(history?.notSeen));
  record('happy 历史文件标记未再出现', entry?.status === 'not_seen'
    && entry?.missedRuns === 1
    && entry?.lastMissed?.runId === result.runId
    && entry?.lastSeen?.runId !== result.runId, JSON.stringify(entry));
  const md = await readFile(path.join(runDir, 'report.md'), 'utf8');
  const html = await readFile(path.join(runDir, 'report.html'), 'utf8');
  record('happy 报告未再出现', md.includes('未再出现 1')
    && md.includes('不等同于已修复')
    && html.includes('未再出现 1')
    && html.includes('不等于已修复'), tail(md, 500));
  record('happy 控制台未再出现', output.includes('未再出现 1')
    && output.includes('未再出现：'), tail(output));
  return { runId: result.runId };
}

async function scenarioBudgetDoesNotMarkFixed(happyRun) {
  const run = await runExplore('budget', 'happy', ['--max-steps', '1']);
  if (!run) return;
  const { result, proc } = run;
  record('budget 退出码非 0', proc.status !== 0, `实际 ${proc.status}`);
  record('budget 探索状态', result.explore?.status === 'budget_exhausted', String(result.explore?.status));
  record('budget 历史未计未再出现', result.bugHistory?.status === 'updated'
    && result.bugHistory?.notSeenBugs === 0, JSON.stringify(result.bugHistory));
  const entry = historyEntryOf(await readHistory());
  record('budget 不改变未再出现状态', entry?.status === 'not_seen'
    && entry?.missedRuns === 1
    && entry?.lastMissed?.runId === happyRun?.runId, JSON.stringify(entry));
}

async function scenarioCli(first) {
  const version = runCli(['--version'], 30000);
  record('CLI 版本', String(version.stdout).trim() === PACKAGE_VERSION, String(version.stdout).trim());
  const proc = runCli(['bugs', '--config', configPath], 60000);
  const text = `${proc.stdout ?? ''}\n${proc.stderr ?? ''}`;
  record('CLI bugs 退出码', proc.status === 0, String(proc.status));
  record('CLI bugs 历史摘要', text.includes('Bug 历史索引')
    && text.includes('追踪：1 个（开放 0 / 未再出现 1）')
    && text.includes('最后运行：'), tail(text));
  record('CLI bugs 指纹与状态', text.includes(first?.fingerprint ?? 'missing')
    && text.includes('[未再出现]')
    && text.includes('证据 bugs/'), tail(text));
  record('CLI bugs 口径', text.includes('不等同于已修复'), tail(text));
}

async function scenarioCorrupt(first) {
  await writeFile(historyPath, '{"schemaVersion":"eyeguard.bug-history/1","scopes": [BROKEN', 'utf8');
  const run = await runExplore('dead-corrupt', 'dead');
  if (!checkBasics('dead-corrupt', run, { exit: 1, verdict: 'needs_review', status: 'explored' })) return null;
  const { result, runDir } = run;
  const history = result.bugHistory;
  record('corrupt 未阻断运行', result.verdict === 'needs_review', result.verdict);
  record('corrupt 历史重建', history?.status === 'updated'
    && history?.tracked === 1
    && history?.open === 1
    && history?.newBugs === 1
    && String(history?.warning ?? '').includes('已另存为'), JSON.stringify(history));
  const entries = await readdir(path.join(tempDir, '.eyeguard'));
  const backups = entries.filter((name) => name.startsWith('bug-history.json.corrupt-'));
  record('corrupt 损坏文件留证', backups.length === 1, backups.join(', '));
  if (backups.length === 1) {
    const backup = await readFile(path.join(tempDir, '.eyeguard', backups[0]), 'utf8');
    record('corrupt 备份内容保留', backup.includes('BROKEN'), backup.slice(0, 80));
  }
  const rebuilt = await readHistory();
  const entry = historyEntryOf(rebuilt);
  record('corrupt 新索引可用', rebuilt.schemaVersion === 'eyeguard.bug-history/1'
    && entry?.status === 'open'
    && entry?.occurrences === 1
    && entry?.firstSeen?.runId === result.runId, JSON.stringify(entry));
  const md = await readFile(path.join(runDir, 'report.md'), 'utf8');
  record('corrupt 报告提示', md.includes('已另存为'), tail(md, 500));
  const bug = result.explore.bugs[0];
  record('corrupt bug 重新计为新增', bug?.historyStatus === 'new'
    && bug?.historyOccurrences === 1, `${bug?.historyStatus}/${bug?.historyOccurrences}`);
  return { runId: result.runId, fingerprint: bug?.fingerprint };
}

async function scenarioMcp(corruptRun) {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [cli, 'mcp', '--config', configPath],
    cwd: root,
    env: { ...process.env },
    stderr: 'pipe',
  });
  const client = new Client({ name: 'eyeguard-acceptance-p3b', version: '1.0.0' });
  try {
    await Promise.race([
      client.connect(transport),
      sleep(30000).then(() => { throw new Error('MCP 连接超时'); }),
    ]);
    const tools = await client.listTools();
    const names = tools.tools.map((tool) => tool.name).sort();
    record('MCP 暴露 list_bug_history', names.includes('list_bug_history'), names.join(', '));

    const response = await client.callTool({ name: 'list_bug_history', arguments: {} });
    const payload = JSON.parse(response.content?.[0]?.text ?? '{}');
    record('MCP 历史路径', typeof payload.path === 'string'
      && path.isAbsolute(payload.path)
      && await exists(payload.path), String(payload.path));
    record('MCP 历史摘要', payload.scope?.project === 'acceptance-p3b'
      && payload.scope?.type === 'web'
      && payload.scope?.tracked === 1
      && payload.scope?.open === 1
      && payload.scope?.not_seen === 0, JSON.stringify(payload.scope));
    const bug = payload.scope?.bugs?.[0];
    record('MCP 历史证据链', bug?.fingerprint === corruptRun?.fingerprint
      && bug?.status === 'open'
      && bug?.occurrences === 1
      && bug?.first_seen_run === corruptRun?.runId
      && typeof bug?.latest_artifact === 'string'
      && bug.latest_artifact.endsWith('.json'), JSON.stringify(bug));
    record('MCP 历史口径', String(payload.note ?? '').includes('不等同于已修复'));

    const report = await client.callTool({
      name: 'get_report',
      arguments: { run_id: corruptRun?.runId ?? 'missing' },
    });
    const reportPayload = JSON.parse(report.content?.[0]?.text ?? '{}');
    record('MCP 运行结果含历史摘要', reportPayload.bug_history?.status === 'updated'
      && reportPayload.bug_history?.new_bugs === 1
      && reportPayload.bug_history?.tracked === 1, JSON.stringify(reportPayload.bug_history));
    record('MCP bug 明细含历史标记', reportPayload.explore?.bugs_detail?.[0]?.history_status === 'new'
      && reportPayload.explore?.bugs_detail?.[0]?.fingerprint === corruptRun?.fingerprint,
    JSON.stringify(reportPayload.explore?.bugs_detail?.[0]));
  } finally {
    await client.close().catch(() => undefined);
    await sleep(800);
  }
}

async function scenarioCleanup() {
  record('演示站点已停止', (await isPortOpen(sitePort)) === false);
  record('mock 决策服务已停止', (await isPortOpen(mockPort)) === false);
}

async function main() {
  await rm(tempDir, { recursive: true, force: true });
  await mkdir(tempDir, { recursive: true });
  await writeFile(configPath, configYaml(), 'utf8');

  if (await isPortOpen(sitePort)) {
    throw new Error(`端口 ${sitePort} 已被占用；请先停止示例站点再跑验收`);
  }
  await startMock();

  try {
    const first = await scenarioDeadFirst();
    if (!first) throw new Error('首轮 dead 探索失败，无法继续验证历史追踪');
    await scenarioDeadRecurring(first);
    const happyRun = await scenarioHappyNotSeen(first);
    await scenarioBudgetDoesNotMarkFixed(happyRun);
    await scenarioCli(first);
    const corruptRun = await scenarioCorrupt(first);
    if (!corruptRun) throw new Error('损坏历史恢复场景失败，无法继续验证 MCP');
    await scenarioMcp(corruptRun);
    await stopMock();
    await scenarioCleanup();
  } finally {
    await stopMock();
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
  await stopMock();
  process.exitCode = 2;
});
