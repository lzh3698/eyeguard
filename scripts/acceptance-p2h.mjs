import { spawn, spawnSync } from 'node:child_process';
import { access, cp, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

import { PACKAGE_VERSION } from './lib/package-version.mjs';
const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const cli = path.join(root, 'dist', 'cli', 'index.js');
const mockServer = path.join(root, 'scripts', 'mock-explorer-server.mjs');
const tempDir = path.join(root, '.tmp', 'acceptance-p2h');
const mockPort = 5208;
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

async function fileSize(target) {
  try {
    return (await stat(target)).size;
  } catch {
    return 0;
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

function exploreWindowCount() {
  const probe = spawnSync('powershell', [
    '-NoProfile',
    '-Command',
    "$c=(Get-Process powershell -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowTitle -match '火眼桌面探索演示' } | Measure-Object).Count; Write-Output $c",
  ], { encoding: 'utf8', timeout: 60000, windowsHide: true });
  return Number(String(probe.stdout ?? '').trim());
}

function buildConfig(options = {}) {
  const {
    project,
    windowTitle = '火眼桌面探索演示',
    start = true,
    timeoutMs = 10000,
    recordVideo = false,
  } = options;
  return `project: ${project}
type: desktop
${start ? 'start_command: powershell -NoProfile -ExecutionPolicy Bypass -File explore-app.ps1\n' : ''}ready_wait_ms: ${start ? 2500 : 0}
baseline:
  dir: .eyeguard/baselines
  require_approval: false
  drift_alert_runs: 3
diff:
  pixel_threshold: 0.005
  pixelmatch_threshold: 0.1
  ignore_regions: []
desktop:
  window_title: ${windowTitle}
  process_name: powershell
  logs: [explore-demo.log]
  timeout_ms: ${timeoutMs}
gate:
  allow_unknown: false
  require_all_checks_compiled: true
  coverage: {}
scenes: []
explorer:
  enabled: true
  goal: 探索桌面应用主要功能，发现死控件、交互异常与界面缺陷
  record_video: ${recordVideo}
  settle_ms: 300
  max_elements: 40
  budget:
    max_steps: 8
    max_minutes: 5
    max_tokens: 60000
  provider:
    name: mock-desktop-planner
    kind: openai-compatible
    model: mock-desktop-explorer
    base_url: ${mockBase}/v1
    timeout_ms: 15000
    max_tokens: 1200
    temperature: 0
`;
}

async function writeConfig(name, yaml) {
  await mkdir(tempDir, { recursive: true });
  const file = path.join(tempDir, name);
  await writeFile(file, yaml, 'utf8');
  return file;
}

async function control(mode) {
  let lastError;
  for (let attempt = 1; attempt <= 5; attempt += 1) {
    try {
      const response = await fetch(`${mockBase}/control`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ mode }),
      });
      if (!response.ok) throw new Error(`mock control 失败：${response.status}`);
      return;
    } catch (error) {
      lastError = error;
      await sleep(200 * attempt);
    }
  }
  throw lastError;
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

async function listRunDirs() {
  const runsDir = path.join(tempDir, '.eyeguard', 'runs');
  if (!(await exists(runsDir))) return [];
  const entries = await readdir(runsDir, { withFileTypes: true });
  return entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name);
}

async function loadRun(name) {
  const runDir = path.join(tempDir, '.eyeguard', 'runs', name);
  const result = await readJson(path.join(runDir, 'result.json'));
  return { runDir, result };
}

async function runExplore(project, configPath, timeout = 300000) {
  const before = new Set(await listRunDirs());
  const proc = runCli(['explore', project, '--config', configPath], timeout);
  const after = await listRunDirs();
  const created = after.filter((name) => !before.has(name));
  if (created.length !== 1) {
    record(`${project} 运行目录`, false, `新增 ${created.length} 个目录；stderr=${tail(proc.stderr)}`);
    return null;
  }
  const loaded = await loadRun(created[0]);
  return { ...loaded, proc, output: `${proc.stdout ?? ''}\n${proc.stderr ?? ''}` };
}

function recordBasics(label, run, expected) {
  if (!run) return false;
  record(`${label} 退出码`, run.proc.status === expected.exit, `实际 ${run.proc.status}`);
  record(`${label} 总结论`, run.result.verdict === expected.verdict, String(run.result.verdict));
  record(`${label} schema`, run.result.schemaVersion === 'eyeguard.p2-adapters/10',
    String(run.result.schemaVersion));
  return true;
}

async function scenarioRegistry(validConfig, badConfig) {
  const version = runCli(['--version'], 30000);
  record('CLI 版本', String(version.stdout).trim() === PACKAGE_VERSION, String(version.stdout).trim());

  const help = runCli(['explore', '--help'], 60000);
  const helpText = `${help.stdout ?? ''}\n${help.stderr ?? ''}`;
  record('explore 帮助含桌面', helpText.includes('桌面应用') && helpText.includes('仅 Web'),
    tail(helpText, 300));

  const adapters = runCli(['adapters'], 60000);
  const adapterText = `${adapters.stdout ?? ''}\n${adapters.stderr ?? ''}`;
  record('适配器登记桌面自主探索', adapterText.includes('桌面自主探索：控件快照、状态图、动作轨迹、死控件与日志错误发现')
    && adapterText.includes('桌面探索暂不支持混沌/组合探索与自动复现 bug 单')
    && adapterText.includes('桌面场景与桌面探索录屏'), tail(adapterText, 400));

  for (const [label, config] of [['探索演示配置', validConfig], ['失败路径演示配置', badConfig]]) {
    const proc = runCli(['list', '--config', config], 60000);
    record(`${label}可加载`, proc.status === 0, tail(proc.stderr, 200));
  }
}

async function scenarioUnitExports() {
  const module = await import(pathToFileURL(path.join(root, 'dist', 'explore', 'desktop-loop.js')).href);
  const { toSendKeys, buildDesktopElements, desktopFingerprint } = module;
  record('toSendKeys Enter', toSendKeys('Enter') === '{ENTER}', String(toSendKeys('Enter')));
  record('toSendKeys Escape', toSendKeys('Escape') === '{ESC}', String(toSendKeys('Escape')));
  record('toSendKeys F5', toSendKeys('F5') === '{F5}', String(toSendKeys('F5')));
  record('toSendKeys Ctrl+S', toSendKeys('Ctrl+S') === '^s', String(toSendKeys('Ctrl+S')));
  record('toSendKeys Shift+Tab', toSendKeys('Shift+Tab') === '+{TAB}', String(toSendKeys('Shift+Tab')));
  record('toSendKeys 拒绝 Alt', toSendKeys('Alt+F4') === null, String(toSendKeys('Alt+F4')));
  record('toSendKeys 拒绝多修饰键', toSendKeys('Ctrl+Alt+S') === null, String(toSendKeys('Ctrl+Alt+S')));
  record('toSendKeys 拒绝未知键', toSendKeys('Launch') === null, String(toSendKeys('Launch')));

  const snapshot = {
    window: { title: '测试窗口' },
    process: { name: 'demo', pid: 1, responding: true, alive: true },
    controls: [
      { name: 'saveButton', type: 'Button', enabled: true, offscreen: false, bounds: { x: 0, y: 0, width: 80, height: 30 }, patterns: ['InvokePatternIdentifiers.Pattern'] },
      { name: 'hiddenButton', type: 'Button', enabled: true, offscreen: true, bounds: { x: 0, y: 0, width: 80, height: 30 }, patterns: [] },
      { name: '', type: 'Edit', enabled: true, offscreen: false, bounds: { x: 0, y: 0, width: 80, height: 30 }, patterns: [] },
      { name: 'Ready', type: 'Text', enabled: true, offscreen: false, bounds: { x: 0, y: 0, width: 80, height: 30 }, patterns: [] },
      { name: 'x'.repeat(130), type: 'Button', enabled: true, offscreen: false, bounds: { x: 0, y: 0, width: 80, height: 30 }, patterns: [] },
      { name: 'legacyItem', type: 'Pane', enabled: true, offscreen: false, bounds: { x: 0, y: 0, width: 80, height: 30 }, patterns: ['LegacyIAccessiblePatternIdentifiers.Pattern'] },
    ],
  };
  const elements = buildDesktopElements(snapshot, 40);
  record('桌面元素提取', elements.length === 2
    && elements.map((item) => item.selector).join(',') === 'saveButton,legacyItem',
  elements.map((item) => item.selector).join(','));

  const first = desktopFingerprint(snapshot);
  const second = desktopFingerprint(snapshot);
  snapshot.controls[0].value = 'changed';
  const third = desktopFingerprint(snapshot);
  record('桌面指纹稳定', /^[0-9a-f]{16}$/.test(first) && first === second, first);
  record('桌面指纹随值变化', first !== third, `${first}/${third}`);
}

async function scenarioConfigRejections() {
  const base = buildConfig({ project: 'p2h-invalid' });
  const cases = [
    {
      name: 'desktop-chaos',
      yaml: `${base}  chaos:\n    enabled: true\n`,
      expect: '桌面探索暂不支持混沌探索',
    },
    {
      name: 'desktop-combinations',
      yaml: `${base}  allow_combinations: true\n`,
      expect: '桌面探索暂不支持组合动作',
    },
    {
      name: 'desktop-strategy',
      yaml: base.replace('  record_video: false', '  record_video: false\n  strategy: bfs'),
      expect: 'explorer.strategy 目前只支持 state-machine',
    },
    {
      name: 'desktop-invariants',
      yaml: `${base}  invariant_checks:\n    - no_horizontal_overflow\n`,
      expect: '桌面适配器不支持 explorer.invariant_checks',
    },
    {
      name: 'game2d-explore',
      yaml: `project: p2h-game2d
type: game2d
base_url: http://127.0.0.1:5298
game:
  dimension: 2d
gate:
  allow_unknown: false
  require_all_checks_compiled: true
  coverage: {}
scenes:
  - name: smoke
    actions:
      - wait_ms: 10
    checks:
      - type: deterministic
        expr: "true"
        description: "ok"
explorer:
  enabled: true
  provider:
    name: mock-desktop-planner
    kind: openai-compatible
    model: mock-desktop-explorer
    base_url: ${mockBase}/v1
`,
      expect: '自主探索目前支持 web 与 desktop 适配器',
    },
  ];
  for (const item of cases) {
    const file = await writeConfig(`invalid-${item.name}.yaml`, item.yaml);
    const proc = runCli(['list', '--config', file], 60000);
    record(`配置拒绝 ${item.name}`, proc.status === 2 && String(proc.stderr).includes(item.expect),
      tail(proc.stderr, 240));
  }

  const chaosFile = await writeConfig('invalid-cli-chaos.yaml', buildConfig({ project: 'p2h-chaos-cli' }));
  const chaosProc = runCli(['explore', 'p2h-chaos-cli', '--config', chaosFile, '--chaos'], 60000);
  record('CLI 拒绝桌面混沌', chaosProc.status === 2
    && String(chaosProc.stderr).includes('桌面探索暂不支持混沌探索'), tail(chaosProc.stderr, 240));
}

async function scenarioHappy(config) {
  await control('desktop');
  const run = await runExplore('p2h-happy', config);
  if (!recordBasics('桌面探索通过', run, { exit: 1, verdict: 'needs_review' })) return;
  const { result, runDir, output } = run;
  const explore = result.explore;
  record('桌面探索适配器声明', result.type === 'desktop'
    && result.adapter?.id === 'desktop'
    && result.adapter?.name === '桌面应用适配器'
    && result.adapter?.reliability === 'medium-high'
    && (result.adapter?.human_in_loop ?? []).length >= 3, JSON.stringify(result.adapter));
  record('桌面探索状态', explore?.enabled === true
    && explore.adapter === 'desktop'
    && explore.status === 'explored'
    && explore.goal.includes('死控件'), JSON.stringify({
    adapter: explore?.adapter, status: explore?.status,
  }));
  record('桌面探索步数', explore?.steps.length === 4
    && explore.steps[0].action.startsWith('填写 nameBox')
    && explore.steps[1].action === '点击 saveButton'
    && explore.steps[2].action === '点击 deadButton'
    && explore.steps[3].action === '结束探索',
  (explore?.steps ?? []).map((step) => step.action).join(' | '));
  record('桌面探索状态图', (explore?.states ?? []).length >= 3
    && (explore?.edges ?? []).length >= 2
    && explore.edges.every((edge) => edge.from !== edge.to),
  `${explore?.states?.length}/${explore?.edges?.length}`);
  const dead = (explore?.findings ?? []).find((finding) => finding.type === 'dead_control');
  const visual = (explore?.findings ?? []).find((finding) => finding.type === 'visual_issue');
  record('死控件发现', dead?.source === 'autonomous'
    && dead.severity === 'medium'
    && dead.description.includes('deadButton')
    && String(dead.suggestion).includes('纯视觉反馈无法自动判定'), JSON.stringify(dead));
  record('界面发现', visual?.source === 'autonomous' && visual.severity === 'low', JSON.stringify(visual));
  record('自主发现计数', explore?.findings.length === 2
    && explore.findings.every((finding) => finding.source === 'autonomous')
    && result.summary.autonomousFindings === 2
    && result.summary.deterministicFailures === 0, JSON.stringify({
    findings: explore?.findings.length,
    autonomous: result.summary.autonomousFindings,
    deterministic: result.summary.deterministicFailures,
  }));
  record('桌面探索不生成 bug 单', explore?.bugs.length === 0
    && result.summary.exploreBugs === 0 && result.summary.exploreSteps === 4
    && result.summary.exploreStates >= 3, JSON.stringify({
    bugs: explore?.bugs.length, summary: result.summary.exploreSteps,
  }));
  record('桌面探索决策统计', explore?.plannerCalls === 4
    && explore.plannerErrors === 0
    && explore.plannerTokens > 0, JSON.stringify({
    calls: explore?.plannerCalls, errors: explore?.plannerErrors, tokens: explore?.plannerTokens,
  }));
  record('桌面探索结论原因', explore?.reasons.some((reason) => reason.includes('自主探索发现')) === true,
    (explore?.reasons ?? []).join('；'));

  const graphPath = path.join(runDir, 'explore', 'state-graph.json');
  const tracesPath = path.join(runDir, 'explore', 'action-traces.json');
  const findingsPath = path.join(runDir, 'explore', 'findings.json');
  record('桌面探索产物落盘', await exists(graphPath) && await exists(tracesPath) && await exists(findingsPath),
    `${await fileSize(graphPath)}/${await fileSize(tracesPath)}/${await fileSize(findingsPath)}`);
  if (await exists(graphPath)) {
    const graph = await readJson(graphPath);
    record('状态图结构', graph.schema_version === 'eyeguard.explore-graph/1'
      && graph.adapter === 'desktop'
      && graph.states.length >= 3
      && graph.edges.length >= 2, `${graph.schema_version}/${graph.states?.length}`);
  }
  if (await exists(tracesPath)) {
    const traces = await readJson(tracesPath);
    record('动作轨迹结构', traces.schema_version === 'eyeguard.explore-traces/1'
      && traces.adapter === 'desktop'
      && traces.steps.length === 4, `${traces.schema_version}/${traces.steps?.length}`);
    const screenshots = new Set(traces.steps.flatMap((step) => [step.screenshot, step.beforeScreenshot]));
    let shotsOk = screenshots.size >= 6;
    for (const shot of screenshots) {
      if (!shot || !(await exists(path.join(runDir, shot))) || (await fileSize(path.join(runDir, shot))) < 5000) {
        shotsOk = false;
      }
    }
    record('探索截图落盘', shotsOk, [...screenshots].join(','));
  }
  if (await exists(findingsPath)) {
    const findings = await readJson(findingsPath);
    record('发现清单结构', findings.length === 2
      && findings.every((finding) => typeof finding.id === 'string' && finding.id.startsWith('F-')),
    `${findings.length} 条`);
  }
  record('桌面辅助脚本落盘', await exists(path.join(runDir, 'desktop-helper.ps1'))
    && await fileSize(path.join(runDir, 'desktop-helper.ps1')) > 4000,
  `${await fileSize(path.join(runDir, 'desktop-helper.ps1'))} 字节`);
  const logText = await readFile(path.join(tempDir, 'explore-demo.log'), 'utf8').catch(() => '');
  record('桌面应用日志写入', logText.includes('已保存'), logText.trim().slice(-120));

  const md = await readFile(path.join(runDir, 'report.md'), 'utf8');
  record('桌面探索 Markdown', md.includes('## 自主探索')
    && md.includes('- 适配器：桌面应用（UI Automation）')
    && md.includes('dead_control')
    && md.includes('（桌面探索暂不生成自动复现 bug 单，发现见上表）'));
  const html = await readFile(path.join(runDir, 'report.html'), 'utf8');
  record('桌面探索 HTML', html.includes('桌面应用（UI Automation）')
    && html.includes('dead_control'));
  record('桌面探索控制台摘要', output.includes('适配器：桌面应用适配器（desktop）')
    && output.includes('探索：完成') && output.includes('2 个问题'), tail(output, 400));
}

async function scenarioError(config) {
  await control('desktop-error');
  const run = await runExplore('p2h-error', config);
  if (!recordBasics('桌面日志错误', run, { exit: 2, verdict: 'blocked' })) return;
  const { result, runDir, output } = run;
  const explore = result.explore;
  const logFinding = (explore?.findings ?? []).find((finding) => finding.type === 'log_error');
  record('日志错误发现', logFinding?.source === 'deterministic'
    && logFinding.severity === 'high'
    && logFinding.description.includes('错误：保存失败'), JSON.stringify(logFinding));
  record('日志错误步数', explore?.steps.length === 5
    && explore.steps[3].action === '点击 errorButton'
    && explore.steps[4].action === '结束探索',
  (explore?.steps ?? []).map((step) => step.action).join(' | '));
  record('日志错误结论原因', explore?.verdict === 'blocked'
    && explore.reasons.some((reason) => reason.includes('确定性异常')), (explore?.reasons ?? []).join('；'));
  record('日志错误摘要', result.summary.deterministicFailures === 1
    && result.summary.autonomousFindings === 2, JSON.stringify({
    deterministic: result.summary.deterministicFailures,
    autonomous: result.summary.autonomousFindings,
  }));
  const graph = await readJson(path.join(runDir, 'explore', 'state-graph.json'));
  record('日志错误状态图', graph.adapter === 'desktop' && graph.status === 'explored'
    && graph.states.length >= 3, `${graph.status}/${graph.states?.length}`);
  record('日志错误控制台摘要', output.includes('结论：阻断') && output.includes('探索：完成'),
    tail(output, 300));
}

async function scenarioBadWindow(config) {
  await control('desktop');
  const run = await runExplore('p2h-bad', config, 120000);
  if (!recordBasics('桌面窗口缺失', run, { exit: 2, verdict: 'blocked' })) return;
  const { result, runDir } = run;
  const explore = result.explore;
  const unreachable = (explore?.findings ?? []).find((finding) => finding.type === 'app_unreachable');
  record('窗口缺失失败状态', explore?.status === 'failed'
    && explore.steps.length === 0
    && explore.states.length === 0
    && explore.plannerCalls === 0, JSON.stringify({
    status: explore?.status, steps: explore?.steps.length, states: explore?.states.length,
  }));
  record('窗口缺失确定性发现', unreachable?.source === 'deterministic'
    && unreachable.severity === 'high'
    && /未找到窗口|无法连接/.test(unreachable.description), JSON.stringify(unreachable));
  record('窗口缺失原因可读', String(explore?.reason).includes('未找到窗口')
    || String(explore?.reason).includes('无法连接'), String(explore?.reason));
  const graph = await readJson(path.join(runDir, 'explore', 'state-graph.json'));
  record('窗口缺失状态图', graph.adapter === 'desktop' && graph.status === 'failed'
    && graph.states.length === 0, `${graph.status}/${graph.states?.length}`);
  const md = await readFile(path.join(runDir, 'report.md'), 'utf8');
  record('窗口缺失报告', md.includes('## 自主探索')
    && md.includes('- 适配器：桌面应用（UI Automation）')
    && md.includes('app_unreachable'));
}

async function scenarioMcp(config) {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [cli, 'mcp', '--config', config],
    cwd: root,
    env: { ...process.env },
    stderr: 'pipe',
  });
  const client = new Client({ name: 'eyeguard-acceptance-p2h', version: '1.0.0' });
  try {
    await Promise.race([
      client.connect(transport),
      sleep(30000).then(() => { throw new Error('MCP 连接超时'); }),
    ]);
    const tools = await client.listTools();
    const exploreTool = tools.tools.find((tool) => tool.name === 'run_explore');
    record('MCP run_explore 桌面说明', String(exploreTool?.description ?? '').includes('桌面')
      && String(exploreTool?.description ?? '').includes('桌面暂不支持混沌探索'),
    String(exploreTool?.description ?? '').slice(0, 120));
    const response = await client.callTool({
      name: 'run_explore',
      arguments: { project: 'p2h-mcp', chaos: true },
    });
    const text = String(response.content?.[0]?.text ?? '');
    record('MCP 拒绝桌面混沌', response.isError === true
      && text.includes('桌面探索暂不支持混沌探索'), tail(text, 240));
  } finally {
    await client.close().catch(() => undefined);
    await sleep(500);
  }
}

async function scenarioCleanup() {
  record('mock 决策服务已停止', (await isPortOpen(mockPort)) === false);
  record('探索窗口已关闭', exploreWindowCount() === 0, String(exploreWindowCount()));
}

async function main() {
  await rm(tempDir, { recursive: true, force: true });
  await mkdir(tempDir, { recursive: true });
  await cp(path.join(root, 'examples', 'desktop-demo', 'explore-app.ps1'),
    path.join(tempDir, 'explore-app.ps1'));

  const happyConfig = await writeConfig('explore.yaml', buildConfig({ project: 'p2h-happy' }));
  const errorConfig = await writeConfig('explore-error.yaml', buildConfig({ project: 'p2h-error' }));
  const badConfig = await writeConfig('explore-bad.yaml', buildConfig({
    project: 'p2h-bad',
    windowTitle: 'EyeGuard No Such Window',
    start: false,
    timeoutMs: 1000,
  }));
  const mcpConfig = await writeConfig('explore-mcp.yaml', buildConfig({ project: 'p2h-mcp' }));

  if (await isPortOpen(mockPort)) {
    throw new Error(`端口 ${mockPort} 已被占用；请先停止相关服务再跑验收`);
  }

  await startMock();
  try {
    await scenarioRegistry(happyConfig, badConfig);
    await scenarioUnitExports();
    await scenarioConfigRejections();
    await scenarioHappy(happyConfig);
    await scenarioError(errorConfig);
    await scenarioBadWindow(badConfig);
    await scenarioMcp(mcpConfig);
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
