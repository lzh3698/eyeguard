import { spawn, spawnSync } from 'node:child_process';
import { access, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const cli = path.join(root, 'dist', 'cli', 'index.js');
const mockServer = path.join(root, 'scripts', 'mock-explorer-server.mjs');
const tempDir = path.join(root, '.tmp', 'acceptance-p2a');
const configPath = path.join(tempDir, 'eyeguard.yaml');
const mockPort = 5202;
const mockBase = `http://127.0.0.1:${mockPort}`;
const sitePort = 5183;
const siteUrl = `http://127.0.0.1:${sitePort}`;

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

function tail(text, limit = 500) {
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

function configYaml() {
  return `project: acceptance-p2a
type: web
base_url: ${siteUrl}
start_command: node ../../examples/explorer-site/server.mjs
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

async function writeConfig() {
  await mkdir(tempDir, { recursive: true });
  await writeFile(configPath, configYaml(), 'utf8');
}

async function control(mode) {
  const response = await fetch(`${mockBase}/control`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ mode }),
  });
  if (!response.ok) throw new Error(`mock control 失败：${response.status}`);
}

async function mockStats() {
  const response = await fetch(`${mockBase}/stats`);
  return response.json();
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

async function isPortOpen(port) {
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

async function listRunDirs() {
  const runsDir = path.join(tempDir, '.eyeguard', 'runs');
  if (!(await exists(runsDir))) return [];
  const entries = await readdir(runsDir, { withFileTypes: true });
  return entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name);
}

async function loadRun(name) {
  const runDir = path.join(tempDir, '.eyeguard', 'runs', name);
  const result = JSON.parse(await readFile(path.join(runDir, 'result.json'), 'utf8'));
  return { runDir, result };
}

async function runExplore(label, mode, extraArgs = []) {
  await control(mode);
  const before = new Set(await listRunDirs());
  const proc = runCli(['explore', 'acceptance-p2a', '--config', configPath, ...extraArgs]);
  const after = await listRunDirs();
  const created = after.filter((name) => !before.has(name));
  if (created.length !== 1) {
    record(`${label} 运行目录`, false, `新增 ${created.length} 个目录；stderr=${tail(proc.stderr)}`);
    return null;
  }
  const loaded = await loadRun(created[0]);
  return { ...loaded, proc, output: `${proc.stdout ?? ''}\n${proc.stderr ?? ''}` };
}

function expectExit(exitCode) {
  return exitCode === 0 ? 0 : exitCode === 1 ? 1 : 2;
}

function checkBasics(label, run, expected) {
  if (!run) return false;
  const { result, proc } = run;
  record(`${label} 退出码`, proc.status === expected.exit, `实际 ${proc.status}`);
  record(`${label} 总结论`, result.verdict === expected.verdict, result.verdict);
  record(`${label} schema`, result.schemaVersion === 'eyeguard.p2a/1', String(result.schemaVersion));
  record(`${label} 探索状态`, result.explore?.status === expected.status, String(result.explore?.status));
  record(`${label} 探索结论`, result.explore?.verdict === expected.exploreVerdict, String(result.explore?.verdict));
  return true;
}

async function latestBugFile(runDir, bugId) {
  const file = path.join(runDir, 'bugs', `${bugId}.json`);
  return JSON.parse(await readFile(file, 'utf8'));
}

async function scenarioHappy() {
  const run = await runExplore('happy', 'happy');
  if (!checkBasics('happy', run, { exit: 0, verdict: 'pass', status: 'explored', exploreVerdict: 'pass' })) return;
  const { result, runDir } = run;
  const explore = result.explore;
  record('happy 步数', explore.usage.steps === 6, String(explore.usage.steps));
  record('happy 状态数', explore.states.length >= 6, String(explore.states.length));
  record('happy 无 finding', explore.findings.length === 0, String(explore.findings.length));
  record('happy 无 bug', explore.bugs.length === 0, String(explore.bugs.length));
  record('happy 决策调用', explore.plannerCalls === 6, String(explore.plannerCalls));
  record('happy 决策错误', explore.plannerErrors === 0, String(explore.plannerErrors));
  record('happy tokens', explore.plannerTokens === 5520, String(explore.plannerTokens));
  record('happy 覆盖率', result.coverage.passed && result.coverage.missingStates.length === 0, result.coverage.missingStates.join(','));
  record('happy 摘要字段', result.summary.exploreSteps === 6
    && result.summary.exploreStates >= 6
    && result.summary.exploreBugs === 0
    && result.summary.autonomousFindings === 0
    && result.summary.invariantFailures === 0);

  const graphPath = path.join(runDir, 'explore', 'state-graph.json');
  const tracesPath = path.join(runDir, 'explore', 'action-traces.json');
  const findingsPath = path.join(runDir, 'explore', 'findings.json');
  record('happy state-graph 产物', await exists(graphPath));
  record('happy action-traces 产物', await exists(tracesPath));
  record('happy findings 产物', await exists(findingsPath));
  if (await exists(graphPath)) {
    const graph = JSON.parse(await readFile(graphPath, 'utf8'));
    record('happy 状态图内容', graph.schema_version === 'eyeguard.explore-graph/1'
      && graph.states.length >= 6
      && graph.edges.length >= 5, `${graph.states.length} 节点 / ${graph.edges.length} 迁移`);
  }
  if (await exists(findingsPath)) {
    const findings = JSON.parse(await readFile(findingsPath, 'utf8'));
    record('happy findings 为空', Array.isArray(findings) && findings.length === 0);
  }
  let shots = 0;
  for (const step of explore.steps) {
    if (step.beforeScreenshot && await exists(path.join(runDir, step.beforeScreenshot))) shots += 1;
    if (step.screenshot && await exists(path.join(runDir, step.screenshot))) shots += 1;
  }
  record('happy 每步前后截图', shots === 12, `${shots} 张`);

  const html = await readFile(path.join(runDir, 'report.html'), 'utf8');
  const md = await readFile(path.join(runDir, 'report.md'), 'utf8');
  record('happy HTML 探索区', html.includes('自主探索') && html.includes('状态图') && html.includes('动作轨迹'));
  record('happy Markdown 探索区', md.includes('## 自主探索') && md.includes('### 状态图'));
}

async function scenarioDead() {
  const run = await runExplore('dead', 'dead');
  if (!checkBasics('dead', run, { exit: 1, verdict: 'needs_review', status: 'explored', exploreVerdict: 'needs_review' })) return;
  const { result, runDir } = run;
  const explore = result.explore;
  record('dead 覆盖率', result.coverage.passed);
  record('dead finding 数量', explore.findings.length === 1, String(explore.findings.length));
  const finding = explore.findings[0];
  record('dead finding 类型', finding?.type === 'dead_button' && finding?.source === 'autonomous', `${finding?.type}/${finding?.source}`);
  const bug = explore.bugs[0];
  record('dead bug 可复现', bug?.reproducible === true && bug?.verification === 'reproduced', `${bug?.verification}/${bug?.attempts} 次`);
  record('dead 最小步骤', Array.isArray(bug?.minimizedSteps) && bug.minimizedSteps.length >= 1, JSON.stringify(bug?.minimizedSteps));
  record('dead bug 截图存在', Boolean(bug?.screenshot) && await exists(path.join(runDir, bug.screenshot ?? 'missing')));
  const bugJson = bug ? await latestBugFile(runDir, bug.id) : null;
  record('dead bug 单落盘', bugJson?.schema_version === 'eyeguard.bug/1' && bugJson.reproducible === true);
  record('dead 摘要', result.summary.exploreBugs === 1 && result.summary.autonomousFindings === 1);
  const html = await readFile(path.join(runDir, 'report.html'), 'utf8');
  record('dead HTML bug 卡', html.includes('BUG-001') && html.includes('死按钮') && html.includes('ok-text'));
}

async function scenarioConsole() {
  const run = await runExplore('console', 'console');
  if (!checkBasics('console', run, { exit: 2, verdict: 'blocked', status: 'explored', exploreVerdict: 'blocked' })) return;
  const { result, runDir } = run;
  const explore = result.explore;
  const finding = explore.findings[0];
  record('console finding 类型', finding?.type === 'console_error' && finding?.source === 'deterministic', `${finding?.type}/${finding?.source}`);
  const bug = explore.bugs[0];
  record('console bug 可复现', bug?.reproducible === true && bug?.verification === 'reproduced', `${bug?.verification}/${bug?.attempts} 次`);
  record('console 风险统计', result.risk.usage.deterministicFailures >= 1, String(result.risk.usage.deterministicFailures));
  record('console 摘要确定性失败', result.summary.deterministicFailures >= 1, String(result.summary.deterministicFailures));
  const html = await readFile(path.join(runDir, 'report.html'), 'utf8');
  record('console HTML 证据', html.includes('控制台错误') && html.includes('BUG-001'));
}

async function scenarioOverflow() {
  const run = await runExplore('overflow', 'overflow');
  if (!checkBasics('overflow', run, { exit: 2, verdict: 'blocked', status: 'explored', exploreVerdict: 'blocked' })) return;
  const { result } = run;
  const explore = result.explore;
  const finding = explore.findings[0];
  record('overflow finding 类型', finding?.type === 'horizontal_overflow' && finding?.source === 'invariant', `${finding?.type}/${finding?.source}`);
  const bug = explore.bugs[0];
  record('overflow bug 可复现', bug?.reproducible === true && bug?.verification === 'reproduced', `${bug?.verification}/${bug?.attempts} 次`);
  record('overflow 摘要不变式', result.summary.invariantFailures === 1, String(result.summary.invariantFailures));
}

async function scenarioVisual() {
  const run = await runExplore('visual', 'visual');
  if (!checkBasics('visual', run, { exit: 1, verdict: 'needs_review', status: 'explored', exploreVerdict: 'needs_review' })) return;
  const { result } = run;
  const explore = result.explore;
  record('visual finding 数量', explore.findings.length === 1, String(explore.findings.length));
  record('visual finding 类型', explore.findings[0]?.type === 'visual_issue', String(explore.findings[0]?.type));
  const bug = explore.bugs[0];
  record('visual 不做重放验证', bug?.verification === 'visual_only' && bug?.reproducible === false, `${bug?.verification}/${bug?.attempts} 次`);
}

async function scenarioMalformed() {
  const run = await runExplore('malformed', 'malformed');
  if (!checkBasics('malformed', run, { exit: 0, verdict: 'pass', status: 'explored', exploreVerdict: 'pass' })) return;
  const { result, runDir } = run;
  record('malformed 无决策错误', result.explore.plannerErrors === 0, String(result.explore.plannerErrors));
  record('malformed tokens 含重试', result.explore.plannerTokens === 6440, String(result.explore.plannerTokens));
  const traces = JSON.parse(await readFile(path.join(runDir, 'explore', 'action-traces.json'), 'utf8'));
  record('malformed 首步重试', traces.steps[0]?.planner?.attempts === 2, String(traces.steps[0]?.planner?.attempts));
  record('malformed 后续单次', traces.steps.slice(1).every((step) => step.planner?.attempts === 1));
}

async function scenarioBudget() {
  const run = await runExplore('budget', 'happy', ['--max-steps', '2']);
  if (!run) return;
  const { result, proc } = run;
  record('budget 退出码非 0', proc.status !== 0, `实际 ${proc.status}`);
  record('budget 探索状态', result.explore?.status === 'budget_exhausted', String(result.explore?.status));
  record('budget 探索结论', result.explore?.verdict === 'needs_review', String(result.explore?.verdict));
  record('budget 步数', result.explore?.usage.steps === 2, String(result.explore?.usage.steps));
  record('budget 原因含预算', result.explore?.reasons.some((reason) => reason.includes('预算耗尽')) === true);
}

async function scenarioConfigErrors() {
  const cases = [
    {
      name: 'no-provider',
      yaml: `project: invalid-no-provider
type: web
base_url: ${siteUrl}
explorer:
  enabled: true
scenes: []
`,
      expect: '必须配置 explorer.provider',
    },
    {
      name: 'allow-combinations',
      yaml: `project: invalid-allow-combinations
type: web
base_url: ${siteUrl}
explorer:
  enabled: true
  allow_combinations: true
  provider:
    name: mock
    kind: openai-compatible
    model: mock
    base_url: ${mockBase}
scenes: []
`,
      expect: 'allow_combinations',
    },
    {
      name: 'record-video',
      yaml: `project: invalid-record-video
type: web
base_url: ${siteUrl}
explorer:
  enabled: true
  record_video: true
  provider:
    name: mock
    kind: openai-compatible
    model: mock
    base_url: ${mockBase}
scenes: []
`,
      expect: 'record_video',
    },
    {
      name: 'strategy',
      yaml: `project: invalid-strategy
type: web
base_url: ${siteUrl}
explorer:
  enabled: true
  strategy: random-walk
  provider:
    name: mock
    kind: openai-compatible
    model: mock
    base_url: ${mockBase}
scenes: []
`,
      expect: '只支持 state-machine',
    },
  ];
  for (const item of cases) {
    const file = path.join(tempDir, `invalid-${item.name}.yaml`);
    await writeFile(file, item.yaml, 'utf8');
    const proc = runCli(['list', '--config', file], 60000);
    record(`配置拒绝 ${item.name}`, proc.status === 2 && String(proc.stderr).includes(item.expect), tail(proc.stderr, 160));
  }
}

async function scenarioCliErrors() {
  const before = new Set(await listRunDirs());
  const proc = runCli(['explore', 'acceptance-p2a', '--config', configPath, '--max-steps', '0'], 60000);
  const after = await listRunDirs();
  record('CLI 拒绝非法步数', proc.status === 2 && String(proc.stderr).includes('--max-steps'), tail(proc.stderr, 160));
  const added = after.filter((name) => !before.has(name));
  record('CLI 非法参数不产生运行', added.length === 0, `新增：${added.join(',') || '无'}`);

  const disabled = runCli(['explore', 'demo-site', '--config', 'examples/demo-site/eyeguard.yaml'], 60000);
  record('CLI 拒绝未启用 explorer', disabled.status === 2 && String(disabled.stderr).includes('未开启'), tail(disabled.stderr, 160));
}

async function scenarioMcp() {
  await control('happy');
  const before = new Set(await listRunDirs());
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [cli, 'mcp', '--config', configPath],
    cwd: root,
    env: { ...process.env },
    stderr: 'pipe',
  });
  const client = new Client({ name: 'eyeguard-acceptance-p2a', version: '1.0.0' });
  try {
    await Promise.race([
      client.connect(transport),
      sleep(30000).then(() => { throw new Error('MCP 连接超时'); }),
    ]);
    const tools = await client.listTools();
    const names = tools.tools.map((tool) => tool.name).sort();
    record('MCP 暴露 run_explore', names.includes('run_explore'), names.join(', '));

    const chaos = await client.callTool({ name: 'run_explore', arguments: { chaos: true } });
    record('MCP 拒绝 chaos', chaos.isError === true && String(chaos.content?.[0]?.text).includes('P2-B'),
      tail(chaos.content?.[0]?.text, 120));

    const response = await client.callTool(
      { name: 'run_explore', arguments: { max_steps: 6 } },
      undefined,
      { timeout: 300000 },
    );
    const payload = JSON.parse(response.content?.[0]?.text ?? '{}');
    record('MCP run_explore 结论', payload.verdict === 'pass', String(payload.verdict));
    record('MCP run_explore 摘要', payload.explore?.status === 'explored' && payload.explore?.steps === 6
      && payload.explore?.states >= 6, JSON.stringify({
      status: payload.explore?.status,
      steps: payload.explore?.steps,
      states: payload.explore?.states,
    }));
    const graphPath = payload.explore?.artifacts?.state_graph;
    record('MCP 返回绝对产物路径', typeof graphPath === 'string' && path.isAbsolute(graphPath) && await exists(graphPath));

    const reportResponse = await client.callTool({
      name: 'get_report',
      arguments: { run_id: payload.run_id },
    });
    const reportPayload = JSON.parse(reportResponse.content?.[0]?.text ?? '{}');
    record('MCP get_report 含 explore', reportPayload.explore?.status === 'explored'
      && typeof reportPayload.explore?.artifacts?.findings === 'string');

    const projects = await client.callTool({ name: 'list_projects', arguments: {} });
    const projectPayload = JSON.parse(projects.content?.[0]?.text ?? '{}');
    const project = projectPayload.projects?.[0] ?? {};
    record('MCP list_projects 含 explorer', project.explorer_enabled === true
      && project.explorer_strategy === 'state-machine'
      && project.explorer_budget?.maxSteps === 12, JSON.stringify(project.explorer_budget));

    const after = await listRunDirs();
    record('MCP run_explore 产生运行', after.filter((name) => !before.has(name)).length === 1);
  } finally {
    await client.close().catch(() => undefined);
    await sleep(800);
  }
}

async function scenarioCleanup() {
  const siteOpen = await isPortOpen(sitePort);
  record('演示站点已停止', siteOpen === false);
  const mockOpen = await isPortOpen(mockPort);
  record('mock 决策服务已停止', mockOpen === false);
}

async function main() {
  await rm(tempDir, { recursive: true, force: true });
  await writeConfig();

  if (await isPortOpen(sitePort)) {
    throw new Error(`端口 ${sitePort} 已被占用；请先停止示例站点再跑验收`);
  }
  await startMock();

  try {
    await scenarioHappy();
    await scenarioDead();
    await scenarioConsole();
    await scenarioOverflow();
    await scenarioVisual();
    await scenarioMalformed();
    await scenarioBudget();
    await scenarioConfigErrors();
    await scenarioCliErrors();
    await scenarioMcp();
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
