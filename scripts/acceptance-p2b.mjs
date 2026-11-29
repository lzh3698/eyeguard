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
const tempDir = path.join(root, '.tmp', 'acceptance-p2b');
const configPath = path.join(tempDir, 'eyeguard.yaml');
const chaosConfigPath = path.join(tempDir, 'chaos.yaml');
const mockPort = 5202;
const mockBase = `http://127.0.0.1:${mockPort}`;
const sitePort = 5183;
const siteUrl = `http://127.0.0.1:${sitePort}`;
const couponInvariant = "expr:Number(document.querySelector('#coupon-count')?.textContent||0)<=1";
const allStrategies = ['mutation', 'chaos_mode', 'seam_probe', 'llm_hypothesis'];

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

function runCli(args, timeout = 600000) {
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

function configYaml(options = {}) {
  const {
    project = 'acceptance-p2b',
    baseUrl = siteUrl,
    chaosEnabled = false,
    allowCombinations = false,
    chaosBudgetSteps = 20,
    chaosStrategies = allStrategies,
    chaosAllowProduction = false,
    invariants = ['no_horizontal_overflow'],
    coverageStates = [],
    withSite = true,
  } = options;
  const coverage = coverageStates.length > 0
    ? `  coverage:\n    required_states:\n${coverageStates.map((state) => `      - ${state}`).join('\n')}\n`
    : '  coverage: {}\n';
  return `project: ${project}
type: web
base_url: ${baseUrl}
${withSite ? 'start_command: node ../../examples/explorer-site/server.mjs\n' : ''}ready_wait_ms: 60000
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
${coverage}explorer:
  enabled: true
  goal: 探索购物流程并用混沌策略暴露状态竞争与重复提交
  strategy: state-machine
  allow_combinations: ${allowCombinations}
  record_video: false
  settle_ms: 300
  max_elements: 40
  verify_repro: true
  invariant_checks: ${JSON.stringify(invariants)}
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
  chaos:
    enabled: ${chaosEnabled}
    strategies: ${JSON.stringify(chaosStrategies)}
    max_hypotheses: 2
    allow_on_production: ${chaosAllowProduction}
    budget:
      max_steps: ${chaosBudgetSteps}
      max_minutes: 3
      max_tokens: 60000
scenes: []
`;
}

async function writeYaml(name, options) {
  const file = path.join(tempDir, name);
  await writeFile(file, configYaml(options), 'utf8');
  return file;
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

async function runExplore(label, mode, config, extraArgs = []) {
  await control(mode);
  const before = new Set(await listRunDirs());
  const proc = runCli(['explore', 'acceptance-p2b', '--config', config, ...extraArgs]);
  const after = await listRunDirs();
  const created = after.filter((name) => !before.has(name));
  if (created.length !== 1) {
    record(`${label} 运行目录`, false, `新增 ${created.length} 个目录；stderr=${tail(proc.stderr)}`);
    return null;
  }
  const loaded = await loadRun(created[0]);
  return { ...loaded, proc, output: `${proc.stdout ?? ''}\n${proc.stderr ?? ''}` };
}

function checkBasics(label, run, expected) {
  if (!run) return false;
  const { result, proc } = run;
  record(`${label} 退出码`, proc.status === expected.exit, `实际 ${proc.status}`);
  record(`${label} 总结论`, result.verdict === expected.verdict, result.verdict);
  record(`${label} schema`, result.schemaVersion === 'eyeguard.p2-adapters/10', String(result.schemaVersion));
  record(`${label} 探索状态`, result.explore?.status === expected.status, String(result.explore?.status));
  return true;
}

async function scenarioDefaultOff() {
  const run = await runExplore(
    'default-off',
    'happy',
    configPath,
  );
  if (!checkBasics('default-off', run, { exit: 0, verdict: 'pass', status: 'explored' })) return;
  const { result, runDir } = run;
  record('default-off 无 chaos 结果', result.explore?.chaos === undefined, JSON.stringify(result.explore?.chaos ?? null));
  record('default-off 混沌摘要为零', result.summary.chaosExperiments === 0 && result.summary.chaosFindings === 0,
    `${result.summary.chaosExperiments}/${result.summary.chaosFindings}`);
  record('default-off 无混沌产物', !(await exists(path.join(runDir, 'explore', 'chaos-traces.json'))));
  record('default-off 覆盖率通过', result.coverage.passed, result.coverage.missingStates.join(','));
  const md = await readFile(path.join(runDir, 'report.md'), 'utf8');
  record('default-off 报告无混沌章节', !md.includes('### 混沌探索'));
}

async function scenarioChaos() {
  const chaosConfig = await writeYaml('chaos.yaml', {
    chaosEnabled: true,
    allowCombinations: true,
    invariants: ['no_horizontal_overflow', couponInvariant],
  });
  const run = await runExplore('chaos', 'chaos', chaosConfig);  if (!checkBasics('chaos', run, { exit: 1, verdict: 'needs_review', status: 'explored' })) return;
  const { result, runDir } = run;
  const explore = result.explore;
  const chaos = explore.chaos;
  record('chaos 探索本身需复核', explore.verdict === 'needs_review', explore.verdict);
  record('chaos 状态完成', chaos?.status === 'ran', `${chaos?.status}/${chaos?.reason ?? ''}`);
  record('chaos 预算上限', chaos?.budget.maxSteps === 20, JSON.stringify(chaos?.budget));
  record('chaos 用量', chaos?.usage.steps === 18, String(chaos?.usage.steps));
  record('chaos 实验数量', chaos?.experiments.length === 5, String(chaos?.experiments.length));
  record('chaos 策略覆盖', chaos?.composer === true
    && allStrategies.every((strategy) => chaos?.strategies.includes(strategy)), JSON.stringify(chaos?.strategies));
  record('chaos 含 LLM 假设实验', chaos?.experiments.some((experiment) => experiment.strategy === 'llm_hypothesis'));
  record('chaos 假设统计', chaos?.hypotheses === 1 && chaos?.hypothesisErrors === 0,
    `${chaos?.hypotheses}/${chaos?.hypothesisErrors}`);
  record('chaos tokens', chaos?.tokens === 920, String(chaos?.tokens));

  const finding = explore.findings.find((item) => item.source === 'chaos');
  record('chaos finding 来源', Boolean(finding) && finding?.source === 'chaos', String(finding?.source));
  record('chaos finding 不变式', finding?.type === 'invariant_failed' && String(finding?.description).includes('coupon-count'),
    `${finding?.type}/${finding?.description ?? ''}`);
  record('chaos 摘要统计', result.summary.chaosExperiments === 5 && result.summary.chaosFindings === 1,
    `${result.summary.chaosExperiments}/${result.summary.chaosFindings}`);
  record('chaos 风险用量', result.risk.usage.chaosHighIssues === 1, String(result.risk.usage.chaosHighIssues));
  record('chaos 风险预算未超限', result.risk.passed === true, result.risk.reasons.join(','));

  const bug = explore.bugs.find((item) => item.source === 'chaos');
  record('chaos bug 可复现', bug?.reproducible === true && bug?.verification === 'reproduced',
    `${bug?.verification}/${bug?.attempts} 次`);
  record('chaos bug 最小步骤', Array.isArray(bug?.minimizedSteps)
    && bug.minimizedSteps.length === 1
    && bug.minimizedSteps[0].includes('双击 #btn-coupon'), JSON.stringify(bug?.minimizedSteps));
  record('chaos bug 截图存在', Boolean(bug?.screenshot) && await exists(path.join(runDir, bug.screenshot ?? 'missing')));
  record('chaos bug 单落盘', bug ? (await exists(path.join(runDir, 'bugs', `${bug.id}.json`))) : false);

  const tracesPath = path.join(runDir, 'explore', 'chaos-traces.json');
  record('chaos 轨迹产物', await exists(tracesPath));
  if (await exists(tracesPath)) {
    const traces = JSON.parse(await readFile(tracesPath, 'utf8'));
    record('chaos 轨迹结构', traces.schema_version === 'eyeguard.chaos-traces/1'
      && traces.status === 'ran'
      && traces.experiments.length === 5
      && traces.findings.length === 1, `${traces.status}/${traces.experiments.length}/${traces.findings.length}`);
    record('chaos 轨迹发现序列', Array.isArray(traces.findings[0]?.sequence)
      && traces.findings[0].sequence.some((step) => step.includes('双击 #btn-coupon')),
    JSON.stringify(traces.findings[0]?.sequence));
  }

  const html = await readFile(path.join(runDir, 'report.html'), 'utf8');
  const md = await readFile(path.join(runDir, 'report.md'), 'utf8');
  record('chaos HTML 章节', html.includes('混沌探索') && html.includes('CH-001') && html.includes('LLM 假设'));
  record('chaos Markdown 章节', md.includes('### 混沌探索') && md.includes('结论上限') && md.includes('CH-001'));
  record('chaos 控制台摘要', run.output.includes('混沌：') && run.output.includes('5 个实验'));
}

async function scenarioBudget() {
  const budgetConfig = await writeYaml('chaos-budget.yaml', {
    chaosEnabled: false,
    allowCombinations: false,
    chaosBudgetSteps: 4,
    invariants: ['no_horizontal_overflow', couponInvariant],
  });
  const run = await runExplore('chaos-budget', 'chaos', budgetConfig, ['--chaos']);
  if (checkBasics('chaos-budget', run, { exit: 1, verdict: 'needs_review', status: 'explored' })) {
    const chaos = run.result.explore.chaos;
    record('chaos-budget 状态', chaos?.status === 'budget_exhausted', String(chaos?.status));
    record('chaos-budget 原因', String(chaos?.reason).includes('4 个混沌动作上限'), String(chaos?.reason));
    record('chaos-budget 实验数', chaos?.experiments.length === 1, String(chaos?.experiments.length));
    record('chaos-budget 无假设调用', chaos?.hypotheses === 0 && chaos?.tokens === 0,
      `${chaos?.hypotheses}/${chaos?.tokens}`);
    record('chaos-budget 仍产出 finding', run.result.explore.findings.some((item) => item.source === 'chaos'));
  }
}

async function scenarioSafety() {
  const productionConfig = await writeYaml('production.yaml', {
    baseUrl: 'https://example.com',
    chaosEnabled: true,
    withSite: false,
  });
  const rejected = runCli(['list', '--config', productionConfig], 60000);
  record('生产环境默认拒绝', rejected.status === 2 && String(rejected.stderr).includes('不是本机地址'),
    tail(rejected.stderr, 200));

  const allowedConfig = await writeYaml('production-allowed.yaml', {
    baseUrl: 'https://example.com',
    chaosEnabled: true,
    chaosAllowProduction: true,
    withSite: false,
  });
  const allowed = runCli(['list', '--config', allowedConfig], 60000);
  record('生产环境显式允许', allowed.status === 0, tail(allowed.stderr, 160));

  const cliConfig = await writeYaml('production-cli.yaml', {
    baseUrl: 'https://example.com',
    chaosEnabled: false,
    withSite: false,
  });
  const cliRejected = runCli(['explore', 'acceptance-p2b', '--config', cliConfig, '--chaos'], 60000);
  record('CLI --chaos 生产拦截', cliRejected.status === 2 && String(cliRejected.stderr).includes('不是本机地址'),
    tail(cliRejected.stderr, 200));
}

async function scenarioConfigErrors() {
  const cases = [
    {
      name: 'chaos-strategy',
      yaml: configYaml({ chaosEnabled: true, chaosStrategies: ['random_walk'] }),
      expect: '不支持的混沌策略',
    },
    {
      name: 'chaos-hypotheses',
      yaml: configYaml({ chaosEnabled: true }).replace('max_hypotheses: 2', 'max_hypotheses: 9'),
      expect: 'max_hypotheses',
    },
    {
      name: 'chaos-budget',
      yaml: configYaml({ chaosEnabled: true }).replace('max_steps: 20', 'max_steps: 0'),
      expect: 'max_steps',
    },
  ];
  for (const item of cases) {
    const file = path.join(tempDir, `invalid-${item.name}.yaml`);
    await writeFile(file, item.yaml, 'utf8');
    const proc = runCli(['list', '--config', file], 60000);
    record(`配置拒绝 ${item.name}`, proc.status === 2 && String(proc.stderr).includes(item.expect),
      tail(proc.stderr, 160));
  }
}

async function scenarioMcp() {
  await control('chaos');
  const before = new Set(await listRunDirs());
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [cli, 'mcp', '--config', chaosConfigPath],
    cwd: root,
    env: { ...process.env },
    stderr: 'pipe',
  });
  const client = new Client({ name: 'eyeguard-acceptance-p2b', version: '1.0.0' });
  try {
    await Promise.race([
      client.connect(transport),
      sleep(30000).then(() => { throw new Error('MCP 连接超时'); }),
    ]);
    const tools = await client.listTools();
    const names = tools.tools.map((tool) => tool.name).sort();
    record('MCP 工具清单', names.join(',') === 'approve_baseline,approve_perf_baseline,baseline_impact,get_report,get_strategy,get_trend,list_adapters,list_baselines,list_bug_history,list_causal_hypotheses,list_projects,run_check,run_explore,run_security_review',
      names.join(','));

    const response = await client.callTool(
      { name: 'run_explore', arguments: { chaos: true } },
      undefined,
      { timeout: 600000 },
    );
    const payload = JSON.parse(response.content?.[0]?.text ?? '{}');
    record('MCP chaos 结论', payload.verdict === 'needs_review', String(payload.verdict));
    record('MCP chaos 摘要', payload.explore?.chaos?.status === 'ran'
      && payload.explore?.chaos?.experiments === 5
      && payload.explore?.chaos?.findings === 1, JSON.stringify(payload.explore?.chaos));
    record('MCP chaos bug', payload.explore?.bugs_detail?.some((bug) => bug.source === 'chaos'
      && bug.reproducible === true && bug.minimized_steps?.[0]?.includes('双击 #btn-coupon')));
    const tracesPath = payload.explore?.artifacts?.chaos_traces;
    record('MCP chaos 轨迹路径', typeof tracesPath === 'string' && path.isAbsolute(tracesPath)
      && await exists(tracesPath));

    const reportResponse = await client.callTool({
      name: 'get_report',
      arguments: { run_id: payload.run_id },
    });
    const reportPayload = JSON.parse(reportResponse.content?.[0]?.text ?? '{}');
    record('MCP get_report 含 chaos', reportPayload.explore?.chaos?.status === 'ran');

    const projects = await client.callTool({ name: 'list_projects', arguments: {} });
    const project = JSON.parse(projects.content?.[0]?.text ?? '{}').projects?.[0] ?? {};
    record('MCP list_projects 含 chaos', project.allow_combinations === true
      && project.chaos_enabled === true
      && project.chaos_strategies?.length === 4
      && project.chaos_budget?.maxSteps === 20, JSON.stringify({
      allow_combinations: project.allow_combinations,
      chaos_enabled: project.chaos_enabled,
      chaos_budget: project.chaos_budget,
    }));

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
  await mkdir(tempDir, { recursive: true });
  await writeYaml('eyeguard.yaml', {
    chaosEnabled: false,
    allowCombinations: false,
    coverageStates: ['首页', '商品列表', '商品详情', '购物车', '结算页'],
  });

  if (await isPortOpen(sitePort)) {
    throw new Error(`端口 ${sitePort} 已被占用；请先停止示例站点再跑验收`);
  }
  await startMock();

  try {
    await scenarioDefaultOff();
    await scenarioChaos();
    await scenarioBudget();
    await scenarioSafety();
    await scenarioConfigErrors();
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
