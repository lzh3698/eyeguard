import { spawn, spawnSync } from 'node:child_process';
import { access, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

import { EXPECTED_MCP_TOOLS } from './lib/mcp-tools.mjs';
const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const cli = path.join(root, 'dist', 'cli', 'index.js');
const mockServer = path.join(root, 'scripts', 'mock-vision-server.mjs');
const tempDir = path.join(root, '.tmp', 'acceptance-p2c');
const mockPort = 5199;
const mockBase = `http://127.0.0.1:${mockPort}`;
const sitePort = 5173;
const siteUrl = `http://127.0.0.1:${sitePort}`;
const cacheDir = path.join(tempDir, '.eyeguard', 'cache', 'vision');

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

function runCli(args, timeout = 180000) {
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

function providerBlock(timeoutMs = 10000) {
  return `    - name: provider-a
      kind: openai-compatible
      model: mock-a
      base_url: ${mockBase}/a
      timeout_ms: ${timeoutMs}
      max_tokens: 800
      temperature: 0
      pricing:
        input_per_million: 1
        output_per_million: 2
    - name: provider-b
      kind: openai-compatible
      model: mock-b
      base_url: ${mockBase}/b
      timeout_ms: ${timeoutMs}
      max_tokens: 800
      temperature: 0
      pricing:
        input_per_million: 1
        output_per_million: 2
`;
}

function configYaml(options = {}) {
  const {
    project,
    pagePath = '/',
    scene = 'home',
    critic = true,
    criticProviders = ['provider-a', 'provider-b'],
    requireAgreement = true,
    cache = false,
    screenshot = true,
    riskBudget = null,
    designRules = {},
    providerTimeoutMs = 10000,
  } = options;
  const providers = options.providers ?? providerBlock(providerTimeoutMs);
  const rules = {
    contrast_min: designRules.contrastMin ?? 4.5,
    min_spacing_px: designRules.minSpacingPx ?? 8,
    disallow_overlap: designRules.disallowOverlap ?? true,
    disallow_overflow: designRules.disallowOverflow ?? true,
  };
  const riskBlock = riskBudget
    ? `  risk_budget:\n${Object.entries(riskBudget).map(([key, value]) => `    ${key}: ${value}`).join('\n')}\n`
    : '';
  const criticBlock = `critic:
  enabled: ${critic}
  providers: [${criticProviders.join(', ')}]
  require_agreement: ${requireAgreement}
  design_rules:
    contrast_min: ${rules.contrast_min}
    min_spacing_px: ${rules.min_spacing_px}
    disallow_overlap: ${rules.disallow_overlap}
    disallow_overflow: ${rules.disallow_overflow}
`;
  return `project: ${project}
type: web
base_url: ${siteUrl}
start_command: node ../../examples/demo-site/server.mjs
ready_wait_ms: 20000
browser: msedge
headless: true
viewport:
  width: 1280
  height: 720
baseline:
  dir: .eyeguard/baselines
  require_approval: false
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
  timeout_ms: 30000
gate:
  allow_unknown: false
  require_all_checks_compiled: true
${riskBlock}  coverage: {}
vision:
  enabled: false
  cache:
    enabled: ${cache}
    dir: .eyeguard/cache/vision
  providers:
${providers}${criticBlock}scenes:
  - name: ${scene}
    actions:
      - goto: ${pagePath}
      - wait_ms: 500
${screenshot ? '      - screenshot: shot\n' : ''}    checks:
      - type: deterministic
        expr: "document.body !== null"
        description: "页面已渲染"
      - type: deterministic
        text: "无控制台 error"
      - type: deterministic
        text: "无资源 404"
`;
}

async function writeConfig(name, options) {
  const file = path.join(tempDir, name);
  await writeFile(file, configYaml(options), 'utf8');
  return file;
}

async function control(a, b) {
  const response = await fetch(`${mockBase}/control`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ a, b }),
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
  throw new Error('mock 视觉服务未就绪');
}

async function startMock() {
  if (await isPortOpen(mockPort)) {
    throw new Error(`端口 ${mockPort} 已被占用，无法启动 mock 视觉服务`);
  }
  mockProcess = spawn(process.execPath, [mockServer], {
    cwd: root,
    env: { ...process.env, MOCK_VISION_PORT: String(mockPort) },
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

async function runScene(label, options, extraArgs = [], timeout = 180000) {
  const config = await writeConfig(`${label}.yaml`, options);
  const before = new Set(await listRunDirs());
  const proc = runCli(['run', options.project, '--config', config, ...extraArgs], timeout);
  const after = await listRunDirs();
  const created = after.filter((name) => !before.has(name));
  if (created.length !== 1) {
    record(`${label} 运行目录`, false, `新增 ${created.length} 个目录；stderr=${tail(proc.stderr)}`);
    return null;
  }
  const loaded = await loadRun(created[0]);
  return { ...loaded, config, proc, output: `${proc.stdout ?? ''}\n${proc.stderr ?? ''}` };
}

function sceneOf(run) {
  return run?.result.scenes?.[0];
}

function recordBasics(label, run, expected) {
  if (!run) return false;
  record(`${label} 退出码`, run.proc.status === expected.exit, `实际 ${run.proc.status}`);
  record(`${label} 总结论`, run.result.verdict === expected.verdict, run.result.verdict);
  record(`${label} schema`, run.result.schemaVersion === 'eyeguard.p2-adapters/11', String(run.result.schemaVersion));
  return true;
}

async function scenarioDefaultOff() {
  const run = await runScene('default-off', {
    project: 'p2c-off',
    critic: false,
    pagePath: '/',
  });
  if (!recordBasics('default-off', run, { exit: 0, verdict: 'pass' })) return;
  const { result, runDir } = run;
  const scene = sceneOf(run);
  record('default-off 无 critic 结果', scene.critic === undefined, JSON.stringify(scene.critic ?? null));
  record('default-off 无顶层 critic 产物', !(await exists(path.join(runDir, 'critic.json'))));
  record('default-off artifacts 无 critic', result.artifacts.criticJson === undefined);
  record('default-off 摘要为零', result.summary.criticScenes === 0
    && result.summary.criticIssues === 0
    && result.summary.criticConflicts === 0, JSON.stringify({
    scenes: result.summary.criticScenes,
    issues: result.summary.criticIssues,
    conflicts: result.summary.criticConflicts,
  }));
  record('default-off 控制台无评审摘要', !run.output.includes('界面评审：'));
  const md = await readFile(path.join(runDir, 'report.md'), 'utf8');
  record('default-off 报告无评审章节', !md.includes('### 布局与美观评审'));
}

async function scenarioPass() {
  await control('pass', 'pass');
  const run = await runScene('pass', {
    project: 'p2c-pass',
    pagePath: '/',
    critic: true,
  });
  if (!recordBasics('pass', run, { exit: 0, verdict: 'pass' })) return;
  const { result, runDir } = run;
  const critic = sceneOf(run).critic;
  record('pass 评审状态', critic?.status === 'evaluated', String(critic?.status));
  record('pass 双模型评分', critic?.layoutScore === 4
    && critic?.aestheticScore === 4
    && critic?.scoreGap === 0
    && critic?.conflict === false, `${critic?.layoutScore}/${critic?.aestheticScore}/${critic?.scoreGap}`);
  record('pass 规则层零误报', critic?.ruleIssues.length === 0 && critic?.ruleScore === 5,
    `${critic?.ruleIssues.length}/${critic?.ruleScore}`);
  record('pass 无评审问题', critic?.issues.length === 0);
  record('pass 两个模型均成功', critic?.outputs.length === 2
    && critic.outputs.every((output) => output.status === 'ok' && !output.cached), JSON.stringify(
    critic?.outputs.map((output) => `${output.provider}:${output.status}`)));
  record('pass 成本统计', (critic?.costUsd ?? 0) > 0 && critic?.tokens === 2400,
    `$${critic?.costUsd}/${critic?.tokens}`);
  record('pass 摘要统计', result.summary.criticScenes === 1
    && result.summary.criticIssues === 0
    && result.summary.criticConflicts === 0);

  const artifact = path.join(runDir, 'critic.json');
  record('pass 顶层产物存在', await exists(artifact));
  if (await exists(artifact)) {
    const data = JSON.parse(await readFile(artifact, 'utf8'));
    record('pass 顶层产物结构', data.schema_version === 'eyeguard.critic/1'
      && data.enabled === true
      && data.scenes.length === 1
      && data.totals.issues === 0, `${data.schema_version}/${data.scenes?.length}`);
  }
  record('pass 场景产物存在', Boolean(critic?.artifact)
    && await exists(path.join(runDir, critic.artifact)));

  const md = await readFile(path.join(runDir, 'report.md'), 'utf8');
  const html = await readFile(path.join(runDir, 'report.html'), 'utf8');
  record('pass Markdown 评审章节', md.includes('### 布局与美观评审')
    && md.includes('规则层评分')
    && md.includes('结论上限'));
  record('pass HTML 评审章节', html.includes('布局与美观评审')
    && html.includes('界面评审场景')
    && html.includes('critic-stats'));
  record('pass 控制台摘要', run.output.includes('界面评审：') && run.output.includes('最高只进需复核'));
}

async function scenarioLowScore() {
  await control('low', 'low');
  const run = await runScene('low', {
    project: 'p2c-low',
    pagePath: '/',
    critic: true,
  });
  if (!recordBasics('low', run, { exit: 1, verdict: 'needs_review' })) return;
  const critic = sceneOf(run).critic;
  record('low 评分低于 3', critic?.layoutScore === 2 && critic?.aestheticScore === 2,
    `${critic?.layoutScore}/${critic?.aestheticScore}`);
  record('low 规则层干净', critic?.ruleIssues.length === 0, String(critic?.ruleIssues.length));
  record('low 无评分冲突', critic?.conflict === false && critic?.scoreGap === 0, String(critic?.scoreGap));
  record('low 模型问题进入需复核', critic?.issues.some(
    (issue) => issue.source === 'vision' && issue.severity === 'medium',
  ));
  record('low 可复核原因', sceneOf(run).reasons.some((reason) => reason.includes('低于 3 分')),
    sceneOf(run).reasons.join('；'));
}

async function scenarioConflict() {
  await control('top', 'low');
  const run = await runScene('conflict', {
    project: 'p2c-conflict',
    pagePath: '/',
    critic: true,
    riskBudget: { max_visual_conflicts: 0 },
  });
  if (!recordBasics('conflict', run, { exit: 1, verdict: 'needs_review' })) return;
  const { result } = run;
  const critic = sceneOf(run).critic;
  record('conflict 评分分歧', critic?.scoreGap === 3 && critic?.conflict === true,
    `${critic?.scoreGap}/${critic?.conflict}`);
  record('conflict 分数取平均', critic?.layoutScore === 3.5 && critic?.aestheticScore === 3.5,
    `${critic?.layoutScore}/${critic?.aestheticScore}`);
  record('conflict 评审原因', sceneOf(run).reasons.some((reason) => reason.includes('评分分歧 3 分')),
    sceneOf(run).reasons.join('；'));
  record('conflict 不占用视觉风险预算', result.risk.passed === true
    && result.risk.usage.visualConflicts === 0, JSON.stringify({
    passed: result.risk.passed,
    visualConflicts: result.risk.usage.visualConflicts,
  }));
  record('conflict 不阻断', result.verdict === 'needs_review' && run.proc.status === 1);
}

async function scenarioRules() {
  await control('top', 'top');
  const run = await runScene('rules', {
    project: 'p2c-rules',
    pagePath: '/critic.html',
    critic: true,
  });
  if (!recordBasics('rules', run, { exit: 1, verdict: 'needs_review' })) return;
  const { result, runDir } = run;
  const critic = sceneOf(run).critic;
  const types = new Set((critic?.ruleIssues ?? []).map((issue) => issue.type));
  record('rules 规则层发现问题', critic?.ruleIssues.length >= 4, String(critic?.ruleIssues.length));
  record('rules 覆盖四类问题', ['overlap', 'overflow', 'contrast', 'spacing']
    .every((type) => types.has(type)), [...types].join(','));
  record('rules 高严重度问题', critic?.issues.some((issue) => issue.severity === 'high'));
  record('rules 规则评分下降', typeof critic?.ruleScore === 'number' && critic.ruleScore < 5,
    String(critic?.ruleScore));
  record('rules 视觉评分仍高', critic?.layoutScore === 5 && critic?.aestheticScore === 5,
    `${critic?.layoutScore}/${critic?.aestheticScore}`);
  record('rules 不阻断', run.proc.status === 1 && result.verdict === 'needs_review');
  record('rules 中高问题原因', sceneOf(run).reasons.some((reason) => reason.includes('中高严重度问题')),
    sceneOf(run).reasons.join('；'));
  record('rules 摘要高严重度', result.summary.criticHighIssues >= 1,
    String(result.summary.criticHighIssues));

  const md = await readFile(path.join(runDir, 'report.md'), 'utf8');
  const html = await readFile(path.join(runDir, 'report.html'), 'utf8');
  record('rules Markdown 列出规则问题', md.includes('| 规则 | overlap |')
    && md.includes('| 规则 | contrast |'));
  record('rules HTML 列出问题', html.includes('界面评审问题') && html.includes('向右溢出视口'));
  record('rules 控制台问题统计', run.output.includes('界面评审：') && run.output.includes('问题'));
}

async function scenarioPartial() {
  await control('pass', 'error');
  const run = await runScene('partial', {
    project: 'p2c-partial',
    pagePath: '/',
    critic: true,
  });
  if (!recordBasics('partial', run, { exit: 1, verdict: 'needs_review' })) return;
  const critic = sceneOf(run).critic;
  record('partial 状态降级', critic?.status === 'rules_only', String(critic?.status));
  record('partial 只有一个模型成功', critic?.outputs.filter((output) => output.status === 'ok').length === 1,
    JSON.stringify(critic?.outputs.map((output) => `${output.provider}:${output.status}`)));
  record('partial 保留单模型分数', critic?.layoutScore === 4 && critic?.scoreGap === undefined,
    `${critic?.layoutScore}/${critic?.scoreGap}`);
  record('partial 可复核原因', sceneOf(run).reasons.some((reason) => reason.includes('仅完成规则层')),
    sceneOf(run).reasons.join('；'));
}

async function scenarioAllFailed() {
  await control('error', 'error');
  const run = await runScene('all-failed', {
    project: 'p2c-fail',
    pagePath: '/',
    critic: true,
  });
  if (!recordBasics('all-failed', run, { exit: 1, verdict: 'needs_review' })) return;
  const critic = sceneOf(run).critic;
  record('all-failed 状态', critic?.status === 'all_failed', String(critic?.status));
  record('all-failed 保留错误信息', critic?.outputs.length === 2
    && critic.outputs.every((output) => output.status === 'error' && Boolean(output.error)));
  record('all-failed 不阻断', sceneOf(run).verdict === 'needs_review');
  record('all-failed 原因', sceneOf(run).reasons.some((reason) => reason.includes('界面评审未完成')),
    sceneOf(run).reasons.join('；'));
}

async function scenarioTimeout() {
  await control('timeout', 'timeout');
  const run = await runScene('timeout', {
    project: 'p2c-timeout',
    pagePath: '/',
    critic: true,
    providerTimeoutMs: 1000,
  });
  if (!recordBasics('timeout', run, { exit: 1, verdict: 'needs_review' })) return;
  const critic = sceneOf(run).critic;
  record('timeout 状态降级', critic?.status === 'all_failed', String(critic?.status));
  record('timeout 保留超时错误', critic?.outputs.length === 2
    && critic.outputs.every((output) => output.status === 'error' && String(output.error).includes('超时')),
  JSON.stringify(critic?.outputs.map((output) => `${output.provider}:${output.status}:${output.error}`)));
  record('timeout 不阻断', sceneOf(run).verdict === 'needs_review');
  record('timeout 评审原因', sceneOf(run).reasons.some((reason) => reason.includes('界面评审未完成')),
    sceneOf(run).reasons.join('；'));
}

async function scenarioRetry() {
  await control('retry-pass', 'retry-pass');
  const run = await runScene('retry', {
    project: 'p2c-retry',
    pagePath: '/',
    critic: true,
  });
  if (!recordBasics('retry', run, { exit: 0, verdict: 'pass' })) return;
  const critic = sceneOf(run).critic;
  record('retry 均重试一次', critic?.outputs.length === 2
    && critic.outputs.every((output) => output.status === 'ok' && output.attempts === 2),
  JSON.stringify(critic?.outputs.map((output) => output.attempts)));
  record('retry 重试后成功评分', critic?.layoutScore === 4 && critic?.aestheticScore === 4,
    `${critic?.layoutScore}/${critic?.aestheticScore}`);
}

async function scenarioNoScreenshot() {
  await control('pass', 'pass');
  const run = await runScene('no-screenshot', {
    project: 'p2c-noshot',
    pagePath: '/',
    critic: true,
    screenshot: false,
  });
  if (!recordBasics('no-screenshot', run, { exit: 1, verdict: 'needs_review' })) return;
  const scene = sceneOf(run);
  record('no-screenshot 无截图证据', scene.currentImage === undefined, String(scene.currentImage));
  record('no-screenshot 评审状态', scene.critic?.status === 'no_screenshot', String(scene.critic?.status));
  record('no-screenshot 可复核原因', scene.reasons.some((reason) => reason.includes('没有截图')),
    scene.reasons.join('；'));
}

async function scenarioCache() {
  await rm(cacheDir, { recursive: true, force: true });
  await control('pass', 'pass');
  const options = {
    project: 'p2c-cache',
    pagePath: '/',
    critic: true,
    cache: true,
  };
  const first = await runScene('cache-first', options);
  if (!recordBasics('cache-first', first, { exit: 0, verdict: 'pass' })) return;
  const firstCritic = sceneOf(first).critic;
  const statsAfterFirst = await mockStats();
  record('cache 首跑未命中', firstCritic?.outputs.every((output) => output.cached === false)
    && (firstCritic?.costUsd ?? 0) > 0, JSON.stringify(firstCritic?.outputs.map((output) => output.cached)));
  record('cache 首跑请求数', statsAfterFirst.requests.a === 1 && statsAfterFirst.requests.b === 1,
    `${statsAfterFirst.requests.a}/${statsAfterFirst.requests.b}`);

  const second = await runScene('cache-second', options);
  if (!recordBasics('cache-second', second, { exit: 0, verdict: 'pass' })) return;
  const secondCritic = sceneOf(second).critic;
  const statsAfterSecond = await mockStats();
  record('cache 二跑命中', secondCritic?.outputs.length === 2
    && secondCritic.outputs.every((output) => output.cached === true && output.attempts === 0),
  JSON.stringify(secondCritic?.outputs.map((output) => `${output.cached}:${output.attempts}`)));
  record('cache 二跑零成本', secondCritic?.costUsd === 0, String(secondCritic?.costUsd));
  record('cache 二跑不再请求模型', statsAfterSecond.requests.a === 1 && statsAfterSecond.requests.b === 1,
    `${statsAfterSecond.requests.a}/${statsAfterSecond.requests.b}`);
  record('cache 仍保持结论', secondCritic?.layoutScore === 4 && secondCritic?.conflict === false);
}

async function scenarioConfigErrors() {
  const base = {
    project: 'p2c-invalid',
    pagePath: '/',
    critic: true,
  };
  const cases = [
    {
      name: 'one-provider',
      yaml: configYaml({
        ...base,
        criticProviders: ['provider-a'],
        providers: providerBlock().split('    - name: provider-b')[0],
      }).replace('    - name: provider-b', ''),
      expect: '至少需要两个视觉 provider',
    },
    {
      name: 'unknown-provider',
      yaml: configYaml({
        ...base,
        criticProviders: ['provider-a', 'ghost'],
      }),
      expect: '未定义的视觉 provider',
    },
    {
      name: 'duplicate-provider',
      yaml: configYaml({
        ...base,
        criticProviders: ['provider-a', 'provider-a'],
      }),
      expect: 'critic.providers 存在重复名称',
    },
    {
      name: 'contrast-range',
      yaml: configYaml({
        ...base,
        designRules: { contrastMin: 30 },
      }),
      expect: 'contrast_min 必须在 1~21 之间',
    },
    {
      name: 'duplicate-vision-name',
      yaml: configYaml({
        ...base,
        providers: providerBlock().replace('name: provider-b', 'name: provider-a'),
      }),
      expect: '视觉 provider 名称重复',
    },
  ];
  for (const item of cases) {
    const file = path.join(tempDir, `invalid-${item.name}.yaml`);
    await writeFile(file, item.yaml, 'utf8');
    const proc = runCli(['list', '--config', file], 60000);
    record(`配置拒绝 ${item.name}`, proc.status === 2 && String(proc.stderr).includes(item.expect),
      tail(proc.stderr, 200));
  }
}

async function scenarioMcp() {
  await control('top', 'top');
  const config = await writeConfig('mcp.yaml', {
    project: 'p2c-mcp',
    pagePath: '/critic.html',
    critic: true,
  });
  const before = new Set(await listRunDirs());
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [cli, 'mcp', '--config', config],
    cwd: root,
    env: { ...process.env },
    stderr: 'pipe',
  });
  const client = new Client({ name: 'eyeguard-acceptance-p2c', version: '1.0.0' });
  try {
    await Promise.race([
      client.connect(transport),
      sleep(30000).then(() => { throw new Error('MCP 连接超时'); }),
    ]);
    const tools = await client.listTools();
    const names = tools.tools.map((tool) => tool.name).sort();
    record('MCP 工具清单', names.join(',') === EXPECTED_MCP_TOOLS.join(','),
      names.join(','));

    const response = await client.callTool(
      { name: 'run_check', arguments: { scene: 'home' } },
      undefined,
      { timeout: 600000 },
    );
    const payload = JSON.parse(response.content?.[0]?.text ?? '{}');
    record('MCP 评审结论', payload.verdict === 'needs_review', String(payload.verdict));
    record('MCP 评审摘要', payload.critic?.enabled === true
      && payload.critic.scenes === 1
      && payload.critic.issues >= 4
      && payload.critic.high_issues >= 1, JSON.stringify(payload.critic));
    record('MCP 规则问题明细', payload.critic?.top_issues?.some(
      (issue) => issue.source === 'rule' && issue.scene === 'home',
    ));
    record('MCP 场景状态', payload.critic?.scenes_detail?.[0]?.status === 'evaluated',
      JSON.stringify(payload.critic?.scenes_detail));
    const artifact = payload.artifacts?.critic_json;
    record('MCP 评审产物路径', typeof artifact === 'string'
      && path.isAbsolute(artifact)
      && await exists(artifact), String(artifact));

    const reportResponse = await client.callTool({
      name: 'get_report',
      arguments: { run_id: payload.run_id },
    });
    const reportPayload = JSON.parse(reportResponse.content?.[0]?.text ?? '{}');
    record('MCP get_report 含评审', reportPayload.critic?.scenes === 1
      && reportPayload.critic.issues === payload.critic.issues,
    JSON.stringify(reportPayload.critic));

    const projects = await client.callTool({ name: 'list_projects', arguments: {} });
    const project = JSON.parse(projects.content?.[0]?.text ?? '{}').projects?.[0] ?? {};
    record('MCP list_projects 含评审配置', project.critic_enabled === true
      && project.critic_providers?.length === 2, JSON.stringify({
      critic_enabled: project.critic_enabled,
      critic_providers: project.critic_providers,
    }));

    const after = await listRunDirs();
    record('MCP run_check 产生运行', after.filter((name) => !before.has(name)).length === 1);
  } finally {
    await client.close().catch(() => undefined);
    await sleep(800);
  }
}

async function scenarioRuleCrash() {
  const { loadConfig } = await import('../dist/config/load.js');
  const { checkDesignRules } = await import('../dist/critic/rules.js');
  const { judgeSceneCritic } = await import('../dist/critic/judge.js');
  const { evaluateSceneVerdict } = await import('../dist/verdict/engine.js');
  const configPath = await writeConfig('rule-crash.yaml', { project: 'p2c-rule-crash', critic: true });
  const config = await loadConfig(configPath);
  const crash = await checkDesignRules(
    { evaluate: async () => { throw new Error('fixture rule crash'); } },
    config.critic.designRules,
  );
  record(
    '规则层异常不再伪造评分',
    crash.error?.includes('fixture rule crash') && crash.score === undefined,
    JSON.stringify({ score: crash.score, error: crash.error }),
  );
  const sceneDir = path.join(tempDir, '.rule-crash-scene');
  await mkdir(sceneDir, { recursive: true });
  const critic = await judgeSceneCritic({
    config,
    sceneName: 'home',
    currentAbs: null,
    ruleIssues: [],
    ruleError: crash.error,
    sceneDir,
    runDir: tempDir,
  });
  record(
    '规则层异常时评审失败闭合',
    critic.status === 'error' && critic.reason?.includes('规则层异常'),
    `status=${critic.status}, reason=${critic.reason}`,
  );
  const verdict = evaluateSceneVerdict({
    checks: [],
    capture: { consoleErrors: [], pageErrors: [], networkFailures: [] },
    diff: { status: 'not_applicable' },
    baseline: { status: 'not_applicable' },
    gate: { allowUnknown: false, requireAllChecksCompiled: true },
    consoleErrorsEnabled: true,
    networkFailuresEnabled: true,
    critic,
  });
  record(
    '规则层异常进入需复核',
    verdict.verdict === 'needs_review'
      && verdict.reasons.some((reason) => reason.includes('界面评审未完成')),
    `verdict=${verdict.verdict}`,
  );
}

async function scenarioCleanup() {
  record('演示站点已停止', (await isPortOpen(sitePort)) === false);
  record('mock 视觉服务已停止', (await isPortOpen(mockPort)) === false);
  record('缓存目录已生成', await exists(cacheDir));
}

async function main() {
  await rm(tempDir, { recursive: true, force: true });
  await mkdir(tempDir, { recursive: true });
  if (await isPortOpen(sitePort)) {
    throw new Error(`端口 ${sitePort} 已被占用；请先停止示例站点再跑验收`);
  }
  await startMock();

  try {
    await scenarioDefaultOff();
    await scenarioPass();
    await scenarioLowScore();
    await scenarioConflict();
    await scenarioRules();
    await scenarioRuleCrash();
    await scenarioPartial();
    await scenarioAllFailed();
    await scenarioTimeout();
    await scenarioRetry();
    await scenarioNoScreenshot();
    await scenarioCache();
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
