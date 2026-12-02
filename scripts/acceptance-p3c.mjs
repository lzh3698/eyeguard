import { spawn, spawnSync } from 'node:child_process';
import { access, copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

import { PACKAGE_VERSION } from './lib/package-version.mjs';
const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const cli = path.join(root, 'dist', 'cli', 'index.js');
const mockServer = path.join(root, 'scripts', 'mock-causal-server.mjs');
const tempDir = path.join(root, '.tmp', 'acceptance-p3c');
const runsDir = path.join(tempDir, '.eyeguard', 'runs');
const mockPort = 5333;
const mockBase = `http://127.0.0.1:${mockPort}`;
const apiDriftPort = 5342;
const apiUnverifiedPort = 5344;
const apiNoBadPort = 5345;
const perfPort = 5346;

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

async function writeConfig(name, yaml) {
  const file = path.join(tempDir, name);
  await writeFile(file, yaml, 'utf8');
  return file;
}

function causalBlock() {
  return `causal:
  enabled: true
  max_hypotheses: 5
  max_evidence: 60
  provider:
    name: causal-mock
    kind: openai-compatible
    model: mock-causal
    base_url: ${mockBase}
    timeout_ms: 30000
    max_tokens: 800
    temperature: 0
`;
}

function cliYaml() {
  return `project: causal-cli
type: cli
cli:
  cwd: .
  timeout_ms: 15000
  watch_files:
    - data/tasks.json

gate:
  allow_unknown: false
  require_all_checks_compiled: true
  coverage: {}

scenes:
  - name: false-success
    actions:
      - exec:
          name: reset
          command: node tools/task-cli.mjs reset
      - exec:
          name: add
          command: node tools/task-cli.mjs add silent-loss
          env:
            BUG: no-write
    checks:
      - type: deterministic
        expr: "stdout.includes('created task')"
        description: "命令自报创建成功"
      - type: protocol
        expr: "execution('add').changedFiles.length > 0"
        description: "任务文件应发生变化（实际未落盘）"

${causalBlock()}`;
}

function apiYaml(project, port, scenes) {
  return `project: ${project}
type: api
base_url: http://127.0.0.1:${port}
start_command: set PORT=${port}&& node server-api.mjs
ready_wait_ms: 15000

gate:
  allow_unknown: false
  require_all_checks_compiled: true
  coverage: {}

scenes:
${scenes}

${causalBlock()}`;
}

const driftScenes = `  - name: drifted-contract
    actions:
      - request:
          name: failing-list
          url: /api/products?bug=error
    checks:
      - type: protocol
        expr: "status === 500"
        description: "接口按错误路径返回 500（本场景接受该状态）"`;

const unverifiedScenes = `  - name: mixed-status
    actions:
      - request:
          name: healthy
          url: /api/products
      - request:
          name: failing
          url: /api/products?bug=error
    checks:
      - type: protocol
        expr: "status === 500"
        description: "最后一个请求按错误路径返回 500"`;

const noBadScenes = `  - name: healthy-only
    actions:
      - request:
          name: healthy
          url: /api/products
    checks:
      - type: protocol
        expr: "status === 200"
        description: "接口返回 200"`;

function perfYaml() {
  return `project: causal-perf
type: perf
base_url: http://127.0.0.1:${perfPort}
start_command: node server-perf.mjs ${perfPort}
ready_wait_ms: 15000

perf:
  isolated: true
  duration_ms: 800
  concurrency: 3
  warmup_ms: 100
  method: GET
  path: /

gate:
  allow_unknown: false
  require_all_checks_compiled: true
  coverage: {}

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

${causalBlock()}`;
}

function guardedYaml() {
  return `project: causal-invalid
type: api
base_url: http://127.0.0.1:${apiDriftPort}
causal:
  enabled: true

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

async function mockStats() {
  const response = await fetch(`${mockBase}/stats`);
  if (!response.ok) throw new Error(`mock stats 失败：${response.status}`);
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
  throw new Error('mock 因果服务未就绪');
}

async function startMock() {
  if (await isPortOpen(mockPort)) {
    throw new Error(`端口 ${mockPort} 已被占用，无法启动 mock 因果服务`);
  }
  mockProcess = spawn(process.execPath, [mockServer], {
    cwd: root,
    env: { ...process.env, MOCK_CAUSAL_PORT: String(mockPort) },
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

async function runConfig(project, configPath, label) {
  const started = Date.now();
  const proc = runCli(['run', project, '--config', configPath], 240000);
  const elapsed = Date.now() - started;
  const output = `${proc.stdout ?? ''}\n${proc.stderr ?? ''}`;
  const match = output.match(/^数据：(.+result\.json)\s*$/m);
  if (!match) {
    record(`${label} 运行结果路径`, false, `耗时 ${elapsed}ms，status=${proc.status}；output=${tail(output, 1200)}`);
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
  record(`${label} 退出码`, run.proc.status === expected.exit, `实际 ${run.proc.status}`);
  record(`${label} 总结论`, run.result.verdict === expected.verdict, run.result.verdict);
  record(`${label} result schema`, run.result.schemaVersion === 'eyeguard.p2-adapters/10', String(run.result.schemaVersion));
  return true;
}

function supportedOf(result) {
  return (result.causal?.hypotheses ?? []).filter((item) => item.status === 'supported');
}

async function causalJsonOf(run) {
  return readJson(path.join(run.runDir, 'causal.json'));
}

async function scenarioCliRun(configPath) {
  await control('cli');
  const run = await runConfig('causal-cli', configPath, 'cli');
  if (!checkBasics('cli', run, { exit: 2, verdict: 'blocked' })) return null;
  const { result, output } = run;
  const causal = result.causal;
  const supported = supportedOf(result);
  record('cli 因果状态', causal?.status === 'ran', String(causal?.status));
  record('cli 接缝类型', supported[0]?.seam === 'cli_filesystem', String(supported[0]?.seam));
  record('cli 假设有据', supported.length === 1
    && supported[0]?.status === 'supported'
    && supported[0]?.badEvidence >= 1, JSON.stringify(supported[0]));
  record('cli 假设跨系统', new Set(supported[0]?.systems ?? []).size === 2
    && supported[0]?.systems.includes('cli')
    && supported[0]?.systems.includes('check'), String(supported[0]?.systems));
  record('cli 证据编号校验', (supported[0]?.evidence ?? []).every((id) => /^OBS-\d{3}$/.test(id))
    && supported[0]?.evidence.length >= 2, String(supported[0]?.evidence));
  record('cli 摘要因果计数', result.summary.causalHypotheses === 1
    && result.summary.causalSupported === 1
    && result.summary.causalUnverified === 0
    && result.summary.causalRejected === 0
    && result.summary.causalSeamTypes === 1, JSON.stringify(result.summary));
  record('cli 产物索引', result.artifacts.causalJson === 'causal.json', String(result.artifacts.causalJson));
  const stats = await mockStats();
  record('cli mock 调用次数', stats.requests === 1 && stats.last_seam === 'cli_filesystem',
    JSON.stringify(stats));
  const artifact = await causalJsonOf(run);
  record('cli causal.json schema', artifact.schema_version === 'eyeguard.causal/1'
    && artifact.run_id === result.runId, `${artifact.schema_version}/${artifact.run_id}`);
  record('cli causal.json 用量', artifact.usage?.calls === 1
    && artifact.usage?.errors === 0
    && artifact.usage?.total_tokens === 800, JSON.stringify(artifact.usage));
  record('cli causal.json 结论影响', artifact.verdict_impact === 'needs_review', String(artifact.verdict_impact));
  record('cli 控制台因果行', output.includes('因果假设：完成')
    && output.includes('假设 1 条（有据 1 / 待验证 0 / 拒绝 0）')
    && output.includes('调用 1（错误 0）· 800 tokens')
    && output.includes('因果产物：'), tail(output, 500));
  record('cli 控制台有据假设', output.includes(`有据假设：${supported[0]?.title}`), tail(output, 400));
  const md = await readFile(path.join(run.runDir, 'report.md'), 'utf8');
  const html = await readFile(path.join(run.runDir, 'report.html'), 'utf8');
  record('cli 报告因果区', md.includes('## 跨系统因果假设')
    && md.includes('### 证据清单')
    && md.includes('### 接缝覆盖')
    && md.includes('有据（失败证据 1）')
    && html.includes('跨系统因果假设')
    && html.includes('1 类接缝 · 拒绝 0'), tail(md, 400));
  return { runId: result.runId, title: supported[0]?.title, seam: supported[0]?.seam };
}

async function scenarioApiDrift(configPath) {
  await control('api');
  const run = await runConfig('causal-api', configPath, 'api-drift');
  if (!checkBasics('api-drift', run, { exit: 1, verdict: 'needs_review' })) return null;
  const { result, output } = run;
  const supported = supportedOf(result);
  record('api-drift 场景本身通过', result.scenes?.[0]?.verdict === 'pass', String(result.scenes?.[0]?.verdict));
  record('api-drift 复核原因', result.reasons.some((reason) => reason.includes('跨系统因果假设需人工复核')),
    JSON.stringify(result.reasons));
  record('api-drift 接缝类型', supported[0]?.seam === 'api_contract', String(supported[0]?.seam));
  record('api-drift 证据数', result.causal?.evidence.length === 2, String(result.causal?.evidence.length));
  record('api-drift 证据含失败接口', result.causal?.evidence.some((item) => item.system === 'api' && item.bad === true),
    JSON.stringify(result.causal?.evidence?.map((item) => `${item.id}/${item.system}/${item.bad}`)));
  const stats = await mockStats();
  record('api-drift mock 调用', stats.requests === 1 && stats.last_seam === 'api_contract', JSON.stringify(stats));
  const artifact = await causalJsonOf(run);
  record('api-drift causal.json 假设', artifact.hypotheses?.length === 1
    && artifact.hypotheses[0].status === 'supported'
    && artifact.hypotheses[0].seam === 'api_contract'
    && artifact.verdict_impact === 'needs_review', JSON.stringify(artifact.hypotheses?.[0]));
  const md = await readFile(path.join(run.runDir, 'report.md'), 'utf8');
  record('api-drift 报告口径', md.includes('有据假设与生成异常只把结论压到「需复核」'),
    tail(md, 400));
  record('api-drift 控制台复核行', output.includes('跨系统因果假设需人工复核'), tail(output, 400));
  return { runId: result.runId, title: supported[0]?.title, seam: supported[0]?.seam };
}

async function scenarioInvalid(configPath) {
  await control('invalid');
  const run = await runConfig('causal-api', configPath, 'invalid');
  if (!checkBasics('invalid', run, { exit: 1, verdict: 'needs_review' })) return;
  const { result } = run;
  const rejected = result.causal?.rejected ?? [];
  const reasons = rejected.map((item) => item.reason).join('\n');
  record('invalid 拒绝数量', rejected.length === 5, String(rejected.length));
  record('invalid 拒绝未知证据', reasons.includes('不存在的证据'), tail(reasons, 300));
  record('invalid 拒绝单系统', reasons.includes('一个系统'), tail(reasons, 300));
  record('invalid 拒绝不可用接缝', reasons.includes('接缝不可用或不在清单中'), tail(reasons, 300));
  record('invalid 拒绝缺因果说明', reasons.includes('缺少 cause'), tail(reasons, 300));
  record('invalid 拒绝重复假设', reasons.includes('与已采纳假设重复'), tail(reasons, 300));
  record('invalid 只采纳有效假设', supportedOf(result).length === 1
    && result.causal?.hypotheses.length === 1,
  JSON.stringify(result.causal?.hypotheses?.map((item) => `${item.title}/${item.status}`)));
  const artifact = await causalJsonOf(run);
  record('invalid causal.json 拒绝留痕', artifact.rejected?.length === 5
    && artifact.rejected.every((item) => typeof item.reason === 'string' && item.reason.length > 0),
  JSON.stringify(artifact.rejected?.map((item) => item.reason)));
  const md = await readFile(path.join(run.runDir, 'report.md'), 'utf8');
  record('invalid 报告拒绝区', md.includes('### 被拒绝的候选')
    && md.includes('伪造证据编号')
    && md.includes('OBS-999'), tail(md, 500));
}

async function scenarioEmpty(configPath) {
  await control('empty');
  const run = await runConfig('causal-api', configPath, 'empty');
  if (!checkBasics('empty', run, { exit: 0, verdict: 'pass' })) return;
  const { result } = run;
  record('empty 状态', result.causal?.status === 'ran', String(result.causal?.status));
  record('empty 不臆造假设', result.causal?.hypotheses.length === 0
    && result.causal?.rejected.length === 0
    && result.causal?.verdictImpact === 'none',
  JSON.stringify({
    hypotheses: result.causal?.hypotheses.length,
    rejected: result.causal?.rejected.length,
    impact: result.causal?.verdictImpact,
  }));
  record('empty 摘要计数', result.summary.causalSupported === 0
    && result.summary.causalUnverified === 0, JSON.stringify(result.summary));
  const stats = await mockStats();
  record('empty mock 仍被调用一次', stats.requests === 1 && stats.last_hypotheses === 0, JSON.stringify(stats));
}

async function scenarioError(configPath) {
  await control('error');
  const run = await runConfig('causal-api', configPath, 'error');
  if (!checkBasics('error', run, { exit: 1, verdict: 'needs_review' })) return;
  const { result, output } = run;
  record('error 状态', result.causal?.status === 'error', String(result.causal?.status));
  record('error 原因与用量', String(result.causal?.reason ?? '').includes('因果假设生成失败')
    && String(result.causal?.reason ?? '').includes('HTTP 500')
    && result.causal?.calls === 1
    && result.causal?.errors === 1
    && result.causal?.totalTokens === 0, JSON.stringify({
    reason: result.causal?.reason,
    calls: result.causal?.calls,
    errors: result.causal?.errors,
    tokens: result.causal?.totalTokens,
  }));
  record('error 进入结论原因', result.reasons.some((reason) => reason.includes('因果假设生成失败')),
    JSON.stringify(result.reasons));
  record('error 控制台提示', output.includes('因果提示：因果假设生成失败'), tail(output, 400));
}

async function scenarioBadJson(configPath) {
  await control('badjson');
  const run = await runConfig('causal-api', configPath, 'badjson');
  if (!checkBasics('badjson', run, { exit: 1, verdict: 'needs_review' })) return;
  const { result } = run;
  record('badjson 解析保护', result.causal?.status === 'error'
    && String(result.causal?.reason ?? '').includes('解析失败')
    && result.causal?.errors === 1, String(result.causal?.reason));
  const md = await readFile(path.join(run.runDir, 'report.md'), 'utf8');
  record('badjson 报告异常态', md.includes('状态：生成异常'), tail(md, 300));
}

async function scenarioUnverified(configPath) {
  await control('unverified');
  const run = await runConfig('causal-api-unverified', configPath, 'unverified');
  if (!checkBasics('unverified', run, { exit: 0, verdict: 'pass' })) return;
  const { result, output } = run;
  const hypotheses = result.causal?.hypotheses ?? [];
  record('unverified 状态', result.causal?.status === 'ran', String(result.causal?.status));
  record('unverified 假设待验证', hypotheses.length === 1
    && hypotheses[0].status === 'unverified'
    && hypotheses[0].badEvidence === 0, JSON.stringify(hypotheses[0]));
  record('unverified 不影响结论', result.causal?.verdictImpact === 'none'
    && !result.reasons.some((reason) => reason.includes('跨系统因果假设需人工复核')),
  JSON.stringify({ impact: result.causal?.verdictImpact, reasons: result.reasons }));
  record('unverified 摘要计数', result.summary.causalSupported === 0
    && result.summary.causalUnverified === 1, JSON.stringify(result.summary));
  record('unverified 控制台线索', output.includes('有据 0 / 待验证 1'), tail(output, 400));
  const stats = await mockStats();
  record('unverified mock 调用', stats.requests === 1 && stats.last_hypotheses === 1, JSON.stringify(stats));
}

async function scenarioNoEvidence(configPath) {
  await control('api');
  const run = await runConfig('causal-api-nobad', configPath, 'nobad');
  if (!checkBasics('nobad', run, { exit: 0, verdict: 'pass' })) return;
  const { result, output } = run;
  record('nobad 状态', result.causal?.status === 'no_evidence', String(result.causal?.status));
  record('nobad 原因', String(result.causal?.reason ?? '').includes('没有同时包含失败证据'),
    String(result.causal?.reason));
  record('nobad 零假设零调用', result.causal?.hypotheses.length === 0
    && result.causal?.calls === 0
    && result.causal?.verdictImpact === 'none', JSON.stringify({
    hypotheses: result.causal?.hypotheses.length,
    calls: result.causal?.calls,
    impact: result.causal?.verdictImpact,
  }));
  const stats = await mockStats();
  record('nobad 不调用模型', stats.requests === 0, JSON.stringify(stats));
  record('nobad 控制台提示', output.includes('因果假设：无可用证据')
    && output.includes('因果提示：'), tail(output, 400));
}

async function scenarioPerf(configPath) {
  await control('perf');
  const run = await runConfig('causal-perf', configPath, 'perf');
  if (!checkBasics('perf', run, { exit: 2, verdict: 'blocked' })) return null;
  const { result } = run;
  const supported = supportedOf(result);
  record('perf 接缝类型', supported[0]?.seam === 'perf_metric', String(supported[0]?.seam));
  record('perf 假设有据', supported.length === 1
    && supported[0].badEvidence >= 1, JSON.stringify(supported[0]));
  record('perf 摘要接缝数', result.summary.causalSeamTypes === 1, String(result.summary.causalSeamTypes));
  const stats = await mockStats();
  record('perf mock 调用', stats.requests === 1 && stats.last_seam === 'perf_metric', JSON.stringify(stats));
  return { runId: result.runId, seam: supported[0]?.seam };
}

function scenarioSeamCoverage(cliRun, apiRun, perfRun) {
  const seams = [cliRun?.seam, apiRun?.seam, perfRun?.seam].filter(Boolean);
  const unique = [...new Set(seams)].sort();
  record('三类跨系统接缝覆盖', unique.length >= 3
    && unique.includes('api_contract')
    && unique.includes('cli_filesystem')
    && unique.includes('perf_metric'), unique.join(', '));
}

async function scenarioCliCommand(apiRun, configPath) {
  const proc = runCli(['causal', apiRun?.runId ?? 'missing', '--config', configPath], 60000);
  const text = `${proc.stdout ?? ''}\n${proc.stderr ?? ''}`;
  record('CLI causal 退出码', proc.status === 0, String(proc.status));
  record('CLI causal 头部', text.includes(`跨系统因果假设：causal-api / ${apiRun?.runId ?? ''}`)
    && text.includes('状态：已完成')
    && text.includes('模型：causal-mock / mock-causal'), tail(text, 500));
  record('CLI causal 计数', text.includes('证据：2 条 · 假设：1 条（有据 1 / 待验证 0）· 拒绝 0 条')
    && text.includes('用量：1 次调用（错误 0）· 800 tokens')
    && text.includes('接缝：api_contract(2 证据 / 1 假设)'), tail(text, 500));
  record('CLI causal 假设明细', text.includes('CAU-001 [有据]')
    && text.includes('因果链：')
    && text.includes('预测：'), tail(text, 700));
  record('CLI causal 口径与产物', text.includes('有据只代表引用了失败证据')
    && text.includes(`数据：${path.join(runsDir, apiRun?.runId ?? 'missing')}`), tail(text, 500));
}

function scenarioConfigGuard(configPath) {
  const proc = runCli(['list', '--config', configPath], 60000);
  const stderr = String(proc.stderr ?? '');
  record('causal 缺 provider 拒绝加载', proc.status === 2
    && stderr.includes('必须配置 causal.provider'), tail(stderr, 300));
}

async function scenarioMcp(apiRun, configPath) {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [cli, 'mcp', '--config', configPath],
    cwd: root,
    env: { ...process.env },
    stderr: 'pipe',
  });
  const client = new Client({ name: 'eyeguard-acceptance-p3c', version: '1.0.0' });
  try {
    await Promise.race([
      client.connect(transport),
      sleep(30000).then(() => { throw new Error('MCP 连接超时'); }),
    ]);
    const tools = await client.listTools();
    const names = tools.tools.map((tool) => tool.name);
    record('MCP 暴露 list_causal_hypotheses', names.includes('list_causal_hypotheses'), names.join(', '));

    const response = await client.callTool({
      name: 'list_causal_hypotheses',
      arguments: { run_id: apiRun?.runId ?? 'missing' },
    });
    const payload = JSON.parse(response.content?.[0]?.text ?? '{}');
    record('MCP 因果状态', payload.status === 'ran'
      && payload.provider?.model === 'mock-causal', JSON.stringify({
      status: payload.status,
      provider: payload.provider,
    }));
    record('MCP 假设明细', payload.hypotheses?.[0]?.status === 'supported'
      && payload.hypotheses?.[0]?.seam === 'api_contract'
      && payload.hypotheses?.[0]?.bad_evidence === 1
      && payload.hypotheses?.[0]?.evidence?.length >= 2, JSON.stringify(payload.hypotheses?.[0]));
    const badEvidence = payload.evidence?.find((item) => item.bad);
    record('MCP 证据产物可追踪', typeof badEvidence?.artifact === 'string'
      && path.isAbsolute(badEvidence.artifact)
      && await exists(badEvidence.artifact), String(badEvidence?.artifact));
    record('MCP 因果产物', typeof payload.artifact === 'string'
      && payload.artifact.endsWith('causal.json')
      && await exists(payload.artifact), String(payload.artifact));
    record('MCP 口径', String(payload.note ?? '').includes('仍需人工确认'), String(payload.note));

    const report = await client.callTool({
      name: 'get_report',
      arguments: { run_id: apiRun?.runId ?? 'missing' },
    });
    const reportPayload = JSON.parse(report.content?.[0]?.text ?? '{}');
    record('MCP 运行结果含因果摘要', reportPayload.causal?.status === 'ran'
      && reportPayload.causal?.hypotheses?.[0]?.status === 'supported'
      && reportPayload.causal?.verdict_impact === 'needs_review'
      && reportPayload.causal?.tokens === 800, JSON.stringify(reportPayload.causal));
    record('MCP 报告因果产物', typeof reportPayload.artifacts?.causal_json === 'string'
      && reportPayload.artifacts.causal_json.endsWith('causal.json'),
    String(reportPayload.artifacts?.causal_json));

    const projects = await client.callTool({ name: 'list_projects', arguments: {} });
    const projectsPayload = JSON.parse(projects.content?.[0]?.text ?? '{}');
    const project = projectsPayload.projects?.[0];
    record('MCP 项目声明因果配置', project?.causal_enabled === true
      && project?.causal_provider?.model === 'mock-causal'
      && project?.causal_provider?.max_hypotheses === 5, JSON.stringify(project?.causal_provider));
  } finally {
    await client.close().catch(() => undefined);
    await sleep(800);
  }
}

async function scenarioCleanup() {
  const ports = [mockPort, apiDriftPort, apiUnverifiedPort, apiNoBadPort, perfPort];
  const open = [];
  for (const port of ports) {
    if (await isPortOpen(port)) open.push(port);
  }
  record('演示端口已全部释放', open.length === 0, open.join(', '));
}

async function main() {
  await rm(tempDir, { recursive: true, force: true });
  await mkdir(path.join(tempDir, 'tools'), { recursive: true });
  await copyFile(path.join(root, 'examples', 'api-demo', 'server.mjs'), path.join(tempDir, 'server-api.mjs'));
  await copyFile(path.join(root, 'examples', 'perf-demo', 'server.mjs'), path.join(tempDir, 'server-perf.mjs'));
  await copyFile(
    path.join(root, 'examples', 'cli-demo', 'tools', 'task-cli.mjs'),
    path.join(tempDir, 'tools', 'task-cli.mjs'),
  );

  const cliConfig = await writeConfig('causal-cli.yaml', cliYaml());
  const apiConfig = await writeConfig('causal-api.yaml', apiYaml('causal-api', apiDriftPort, driftScenes));
  const unverifiedConfig = await writeConfig(
    'causal-api-unverified.yaml',
    apiYaml('causal-api-unverified', apiUnverifiedPort, unverifiedScenes),
  );
  const noBadConfig = await writeConfig(
    'causal-api-nobad.yaml',
    apiYaml('causal-api-nobad', apiNoBadPort, noBadScenes),
  );
  const perfConfig = await writeConfig('causal-perf.yaml', perfYaml());
  const guardConfig = await writeConfig('causal-invalid.yaml', guardedYaml());

  const version = runCli(['--version'], 30000);
  record('CLI 版本', String(version.stdout).trim() === PACKAGE_VERSION, String(version.stdout).trim());

  for (const port of [mockPort, apiDriftPort, apiUnverifiedPort, apiNoBadPort, perfPort]) {
    if (await isPortOpen(port)) {
      throw new Error(`端口 ${port} 已被占用；请先停止相关服务再跑验收`);
    }
  }
  await startMock();

  try {
    const cliRun = await scenarioCliRun(cliConfig);
    const apiRun = await scenarioApiDrift(apiConfig);
    if (!apiRun) throw new Error('api-drift 场景失败，无法继续验证拒绝与 MCP');
    await scenarioInvalid(apiConfig);
    await scenarioEmpty(apiConfig);
    await scenarioError(apiConfig);
    await scenarioBadJson(apiConfig);
    await scenarioUnverified(unverifiedConfig);
    await scenarioNoEvidence(noBadConfig);
    const perfRun = await scenarioPerf(perfConfig);
    scenarioSeamCoverage(cliRun, apiRun, perfRun);
    await scenarioCliCommand(apiRun, apiConfig);
    scenarioConfigGuard(guardConfig);
    await scenarioMcp(apiRun, apiConfig);
    await stopMock();
    await sleep(1000);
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
