import { spawn, spawnSync } from 'node:child_process';
import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const cli = path.join(root, 'dist', 'cli', 'index.js');
const mockServer = path.join(root, 'scripts', 'mock-vision-server.mjs');
const tempDir = path.join(root, '.tmp', 'acceptance-p1');
const configPath = path.join(tempDir, 'eyeguard.yaml');
const mockPort = 5199;
const mockBase = `http://127.0.0.1:${mockPort}`;
const pageUrl = 'http://127.0.0.1:5173';
const cacheDir = path.join(tempDir, '.eyeguard', 'cache', 'vision');

const checks = [];
let failed = 0;
let mockProcess = null;

function record(name, ok, detail = '') {
  checks.push({ name, ok, detail });
  if (!ok) failed += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
}

function runCli(args, timeout = 120000) {
  return spawnSync(process.execPath, [cli, ...args], {
    cwd: root,
    encoding: 'utf8',
    timeout,
    windowsHide: true,
  });
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function configYaml(options = {}) {
  const {
    project = 'acceptance-p1',
    cache = false,
    allowUnknown = false,
    riskBudget = null,
    coverage = null,
  } = options;
  const riskBlock = riskBudget
    ? `  risk_budget:\n${Object.entries(riskBudget).map(([key, value]) => `    ${key}: ${value}`).join('\n')}`
    : '';
  const coverageBlock = coverage
    ? `  coverage:\n`
      + `    required_scenes: [${coverage.requiredScenes?.join(', ') ?? ''}]\n`
      + `    required_check_types: [${coverage.requiredCheckTypes?.join(', ') ?? ''}]\n`
      + `    required_states: [${coverage.requiredStates?.join(', ') ?? ''}]`
    : '  coverage: {}';
  return `project: ${project}
type: web
base_url: ${pageUrl}
start_command: node ../../examples/demo-site/server.mjs
ready_wait_ms: 10000
browser: msedge
headless: true
viewport:
  width: 1280
  height: 720
baseline:
  dir: .eyeguard/baselines
  require_approval: true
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
  timeout_ms: 15000
gate:
  allow_unknown: ${allowUnknown}
  require_all_checks_compiled: true
${riskBlock}
${coverageBlock}
vision:
  enabled: true
  only_on_diff: false
  require_agreement: true
  cache:
    enabled: ${cache}
    dir: .eyeguard/cache/vision
  providers:
    - name: provider-a
      kind: openai-compatible
      model: mock-a
      base_url: ${mockBase}/a
      timeout_ms: 10000
      max_tokens: 800
      temperature: 0
      pricing:
        input_per_million: 1
        output_per_million: 2
    - name: provider-b
      kind: openai-compatible
      model: mock-b
      base_url: ${mockBase}/b
      timeout_ms: 10000
      max_tokens: 800
      temperature: 0
      pricing:
        input_per_million: 1
        output_per_million: 2
scenes:
  - name: home
    actions:
      - goto: /
      - wait_ms: 500
      - screenshot: home
    checks:
      - type: deterministic
        expr: "document.querySelector('#cta') !== null"
        description: "主行动按钮存在"
      - type: deterministic
        text: "无控制台 error"
      - type: vision
        text: "主按钮完整可见，没有重叠或缺块"
`;
}

async function writeConfig(options) {
  await writeFile(configPath, configYaml(options), 'utf8');
}

async function newestRun() {
  const runsDir = path.join(tempDir, '.eyeguard', 'runs');
  const entries = await readdir(runsDir, { withFileTypes: true });
  const loaded = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const runDir = path.join(runsDir, entry.name);
    try {
      const result = JSON.parse(await readFile(path.join(runDir, 'result.json'), 'utf8'));
      loaded.push({ runDir, result });
    } catch {
      // 跳过不完整目录
    }
  }
  loaded.sort((a, b) => String(a.result.createdAt).localeCompare(String(b.result.createdAt)));
  const latest = loaded[loaded.length - 1];
  if (!latest) throw new Error('没有可读取的运行结果');
  return latest;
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
  mockProcess.kill();
  mockProcess = null;
  await sleep(500);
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

async function runScene(label, options, timeout = 120000) {
  await writeConfig(options);
  const output = runCli(['run', 'acceptance-p1', '--config', configPath, '--scene', 'home'], timeout);
  const latest = await newestRun();
  if (output.status !== 0) {
    console.log(`  [${label}] exit=${output.status} verdict=${latest.result.verdict}`);
  }
  return { output, ...latest };
}

async function mcpTest() {
  await writeConfig({ project: 'acceptance-p1', cache: false });
  await control('pass', 'pass');
  const env = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (typeof value === 'string') env[key] = value;
  }
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [cli, 'mcp', '--config', configPath],
    cwd: root,
    env,
    stderr: 'pipe',
  });
  const client = new Client({ name: 'eyeguard-acceptance', version: '1.0.0' });
  try {
    await Promise.race([
      client.connect(transport),
      sleep(30000).then(() => { throw new Error('MCP 连接超时'); }),
    ]);
    const tools = await client.listTools();
    const names = tools.tools.map((tool) => tool.name).sort();
    record(
      'MCP 暴露预期工具',
      ['approve_baseline', 'get_report', 'list_projects', 'run_check'].every((name) => names.includes(name)),
      names.join(', '),
    );

    const response = await client.callTool({
      name: 'run_check',
      arguments: { project: 'acceptance-p1', scene: 'home' },
    });
    const text = response.content?.[0]?.text ?? '';
    let payload = null;
    try {
      payload = JSON.parse(text);
    } catch {
      // 保留失败信息
    }
    record(
      'MCP run_check 返回短摘要与三态结论',
      Boolean(payload) && payload.verdict === 'pass' && typeof payload.artifacts?.report_html === 'string',
      payload ? `${payload.verdict} · ${text.length} 字符` : text.slice(0, 200),
    );
    record(
      'MCP 返回不含完整运行日志',
      text.length < 8000 && !text.includes('启动项目：') && !text.includes('启动浏览器'),
      `${text.length} 字符`,
    );
    const fileOk = payload?.artifacts?.report_html
      ? await readFile(payload.artifacts.report_html, 'utf8').then(() => true).catch(() => false)
      : false;
    record('MCP 报告路径存在', fileOk);

    const report = await client.callTool({
      name: 'get_report',
      arguments: { run_id: payload?.run_id ?? 'missing' },
    });
    const reportText = report.content?.[0]?.text ?? '';
    record('MCP get_report 可按 run_id 读取', reportText.includes('"run_id"') && reportText.includes('"verdict"'));
  } finally {
    await client.close().catch(() => undefined);
    await sleep(500);
  }
}

async function main() {
  await rm(tempDir, { recursive: true, force: true });
  await mkdir(tempDir, { recursive: true });
  if (await isPortOpen(mockPort)) throw new Error(`端口 ${mockPort} 已被占用`);

  try {
    await startMock();
    await control('pass', 'pass');

    const first = await runScene('candidate', { project: 'acceptance-p1', cache: false });
    record(
      '视觉场景首次运行生成候选基线',
      first.output.status === 1 && first.result.scenes[0].baseline.status === 'candidate',
      `exit=${first.output.status}, verdict=${first.result.verdict}`,
    );
    const approve = runCli(['approve', first.result.runId, 'home', '--config', configPath]);
    record('候选基线可人工批准', approve.status === 0);

    const passRun = await runScene('pass', { project: 'acceptance-p1', cache: false });
    const passScene = passRun.result.scenes[0];
    record(
      '正常截图多模型一致通过（不瞎报）',
      passRun.output.status === 0 && passRun.result.verdict === 'pass' && passScene.vision?.votes[0]?.verdict === 'pass',
      `exit=${passRun.output.status}, verdict=${passRun.result.verdict}`,
    );
    record(
      '视觉成本按 token 单价统计',
      Math.abs((passRun.result.vision.costUsd ?? 0) - 0.0028) < 1e-9,
      `cost=${passRun.result.vision.costUsd}`,
    );

    const passMarkdown = await readFile(path.join(passRun.runDir, 'report.md'), 'utf8');
    record(
      '覆盖率与风险预算未配置时显式标注',
      (passRun.result.coverage.notes ?? []).some((note) => note.includes('覆盖率门禁未配置'))
        && passMarkdown.includes('覆盖率门禁：未配置（仅记录）')
        && passMarkdown.includes('风险预算：未配置上限（仅统计）'),
      JSON.stringify(passRun.result.coverage.notes ?? []),
    );

    await rm(cacheDir, { recursive: true, force: true });
    const cacheFirst = await runScene('cache-miss', { project: 'acceptance-p1', cache: true });
    const cacheSecond = await runScene('cache-hit', { project: 'acceptance-p1', cache: true });
    record(
      '视觉缓存命中且不重复计费',
      cacheFirst.result.vision.cachedCalls === 0
        && cacheSecond.result.vision.cachedCalls === 2
        && cacheSecond.result.vision.costUsd === 0,
      `miss=${cacheFirst.result.vision.cachedCalls}, hit=${cacheSecond.result.vision.cachedCalls}, cost=${cacheSecond.result.vision.costUsd}`,
    );

    await control('fail', 'fail');
    const failRun = await runScene('vision-fail', { project: 'acceptance-p1', cache: false });
    const failScene = failRun.result.scenes[0];
    record(
      '多模型一致 fail 且高严重度能阻断',
      failRun.output.status === 2
        && failRun.result.verdict === 'blocked'
        && failScene.vision?.votes[0]?.verdict === 'fail'
        && failScene.vision?.votes[0]?.highSeverity === true,
      `exit=${failRun.output.status}, verdict=${failRun.result.verdict}, high=${failScene.vision?.votes[0]?.highSeverity}`,
    );

    await control('pass', 'fail');
    const conflictRun = await runScene('conflict', { project: 'acceptance-p1', cache: false });
    record(
      '模型结论冲突时需复核而非通过',
      conflictRun.output.status === 1
        && conflictRun.result.verdict === 'needs_review'
        && conflictRun.result.vision.conflicts === 1
        && conflictRun.result.scenes[0].vision?.votes[0]?.conflict === true,
      `exit=${conflictRun.output.status}, verdict=${conflictRun.result.verdict}, conflicts=${conflictRun.result.vision.conflicts}`,
    );

    await control('error', 'error');
    const errorRun = await runScene('all-error', { project: 'acceptance-p1', cache: false, allowUnknown: false });
    record(
      '视觉提供方全部失败且 allow_unknown=false 时阻断',
      errorRun.output.status === 2
        && errorRun.result.verdict === 'blocked'
        && errorRun.result.scenes[0].checks.some((check) => check.type === 'vision' && check.status === 'unknown' && check.evaluated === false),
      `exit=${errorRun.output.status}, providerErrors=${errorRun.result.vision.providerErrors}`,
    );
    const errorAllowed = await runScene('all-error-allowed', { project: 'acceptance-p1', cache: false, allowUnknown: true });
    record(
      'allow_unknown=true 时视觉失败降为需复核',
      errorAllowed.output.status === 1 && errorAllowed.result.verdict === 'needs_review',
      `exit=${errorAllowed.output.status}, verdict=${errorAllowed.result.verdict}`,
    );

    // OPT-L4-5：单个 provider 故障不得被另一个 provider 的 pass 掩盖（不按多数放行）
    await control('error', 'pass');
    const oneErrorRun = await runScene('one-provider-error', { project: 'acceptance-p1', cache: false, allowUnknown: false });
    const oneErrorScene = oneErrorRun.result.scenes[0];
    const oneErrorVote = oneErrorScene.vision?.votes?.[0];
    record(
      '单个 provider 失败时不按多数放行',
      oneErrorRun.output.status === 1
        && oneErrorRun.result.verdict === 'needs_review'
        && oneErrorVote?.availableProviders === 1
        && oneErrorVote?.verdict === 'unknown',
      `exit=${oneErrorRun.output.status}, verdict=${oneErrorRun.result.verdict}, available=${oneErrorVote?.availableProviders}, vote=${oneErrorVote?.verdict}`,
    );
    record(
      '单个 provider 失败残留可见',
      oneErrorRun.result.vision.providerErrors === 1
        && (oneErrorScene.vision?.outputs ?? []).some((output) => output.provider === 'provider-a' && output.status === 'error'),
      `providerErrors=${oneErrorRun.result.vision.providerErrors}`,
    );
    const oneErrorMd = await readFile(path.join(oneErrorRun.runDir, 'report.md'), 'utf8');
    record(
      '单个 provider 失败写入报告',
      oneErrorMd.includes('可用视觉模型不足 2 个（1）') && oneErrorMd.includes('provider-a'),
      oneErrorMd.slice(-200),
    );

    await control('retry-pass', 'pass');
    const retryRun = await runScene('retry', { project: 'acceptance-p1', cache: false });
    const retryStats = await mockStats();
    const retryOutput = retryRun.result.scenes[0].vision?.outputs.find((output) => output.provider === 'provider-a');
    record(
      'JSON 校验失败自动重试一次',
      retryRun.output.status === 0
        && retryOutput?.attempts === 2
        && retryStats.requests.a === 2,
      `attempts=${retryOutput?.attempts}, mockRequestsA=${retryStats.requests.a}`,
    );

    await control('rate-limit-pass', 'rate-limit-pass');
    const rateRun = await runScene('rate-limit', { project: 'acceptance-p1', cache: false });
    const rateStats = await mockStats();
    const rateOutputs = rateRun.result.scenes[0].vision?.outputs ?? [];
    record(
      'HTTP 429 遵守 Retry-After 并退避重试',
      rateRun.output.status === 0
        && rateOutputs.length === 2
        && rateOutputs.every((output) => output.attempts === 2)
        && rateStats.requests.a === 2
        && rateStats.requests.b === 2
        && rateOutputs.every((output) => output.durationMs >= 900),
      `attempts=${rateOutputs.map((output) => output.attempts).join('/')}, mockRequests=${rateStats.requests.a}/${rateStats.requests.b}, durations=${rateOutputs.map((output) => output.durationMs).join('/')}ms`,
    );

    await control('pass', 'fail');
    const riskRun = await runScene('risk', {
      project: 'acceptance-p1',
      cache: false,
      riskBudget: { max_visual_conflicts: 0 },
    });
    record(
      '风险预算超限强制阻断',
      riskRun.output.status === 2 && riskRun.result.risk.exceeded === true && riskRun.result.risk.usage.visualConflicts === 1,
      `exit=${riskRun.output.status}, exceeded=${riskRun.result.risk.exceeded}`,
    );

    await control('pass', 'pass');
    const coverageRun = await runScene('coverage', {
      project: 'acceptance-p1',
      cache: false,
      coverage: {
        requiredScenes: ['home', 'missing-scene'],
        requiredCheckTypes: ['deterministic', 'vision'],
      },
    });
    record(
      '覆盖率不足时不得判可发布',
      coverageRun.output.status === 2
        && coverageRun.result.coverage.passed === false
        && coverageRun.result.coverage.missingScenes.includes('missing-scene')
        && coverageRun.result.scenes[0].verdict === 'pass',
      `exit=${coverageRun.output.status}, overall=${coverageRun.result.verdict}, scene=${coverageRun.result.scenes[0].verdict}`,
    );

    const passReport = await readFile(path.join(passRun.runDir, 'report.html'), 'utf8');
    record(
      '报告包含视觉对照、覆盖率与风险预算',
      passReport.includes('视觉交叉投票') && passReport.includes('覆盖率门禁') && passReport.includes('风险预算'),
    );
    record(
      'coverage.json 与 risk.json 落盘',
      await readFile(path.join(passRun.runDir, 'coverage.json'), 'utf8').then(() => true).catch(() => false)
        && await readFile(path.join(passRun.runDir, 'risk.json'), 'utf8').then(() => true).catch(() => false),
    );

    await mcpTest();

    const portOpen = await isPortOpen(5173);
    record('运行结束后演示服务已回收（端口释放）', !portOpen, portOpen ? '5173 仍在监听' : '5173 未监听');
  } finally {
    await stopMock();
  }

  console.log('');
  console.log(`P1 验收结果：${checks.length - failed}/${checks.length} 通过`);
  if (failed > 0) {
    console.log(`失败项：${checks.filter((check) => !check.ok).map((check) => check.name).join('；')}`);
    process.exitCode = 1;
  }
}

main().catch(async (error) => {
  console.error(`P1 验收脚本异常：${error.stack ?? error.message}`);
  await stopMock();
  process.exitCode = 1;
});
