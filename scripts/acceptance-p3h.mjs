import { spawnSync } from 'node:child_process';
import { access, cp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

import { PACKAGE_VERSION } from './lib/package-version.mjs';
const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const cli = path.join(root, 'dist', 'cli', 'index.js');
const fixture = path.join(root, 'examples', 'joint-demo', 'eyeguard.yaml');
const demoServer = path.join(root, 'examples', 'joint-demo', 'server.mjs');
const tempDir = path.join(root, '.tmp', 'acceptance-p3h');
const configDir = path.join(tempDir, 'configs');
const runsRoot = path.join(configDir, '.eyeguard', 'runs');
const sitePort = 5219;
const siteUrl = `http://127.0.0.1:${sitePort}`;
const rawSecret = 'joint-secret-123';
const configs = {
  main: path.join(configDir, 'eyeguard.yaml'),
  topScenes: path.join(configDir, 'invalid-top-scenes.yaml'),
  sameType: path.join(configDir, 'invalid-same-type.yaml'),
  unresolved: path.join(configDir, 'invalid-unresolved.yaml'),
  browserExtract: path.join(configDir, 'invalid-browser-extract.yaml'),
  desktop: path.join(configDir, 'invalid-desktop.yaml'),
  channelStart: path.join(configDir, 'invalid-channel-start.yaml'),
  missingMainType: path.join(configDir, 'invalid-missing-main-type.yaml'),
  noChecks: path.join(configDir, 'invalid-no-checks.yaml'),
};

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

function runCli(args, timeout = 240000) {
  return spawnSync(process.execPath, [cli, ...args], {
    cwd: root,
    encoding: 'utf8',
    timeout,
    windowsHide: true,
  });
}

function tail(text, limit = 900) {
  const value = String(text ?? '').trim();
  return value.length <= limit ? value : value.slice(-limit);
}

function cliOutput(proc) {
  return `${proc.stdout ?? ''}\n${proc.stderr ?? ''}`;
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

async function readText(target) {
  return readFile(target, 'utf8');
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

async function listRunNames() {
  if (!(await exists(runsRoot))) return [];
  const entries = await readdir(runsRoot, { withFileTypes: true });
  return entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name);
}

function serverCommand() {
  return `node "${demoServer.replace(/\\/g, '/')}"`;
}

function baseConfig(project) {
  return {
    project,
    type: 'web',
    base_url: siteUrl,
    start_command: serverCommand(),
    ready_wait_ms: 15000,
    browser: 'msedge',
    headless: true,
    viewport: { width: 1280, height: 720 },
    baseline: { dir: '.eyeguard/baselines', require_approval: false },
    capture: {
      console_errors: true,
      network_failures: true,
      ignore_network_patterns: [],
      full_page: false,
      stabilize: true,
      timeout_ms: 15000,
    },
    gate: { allow_unknown: false, require_all_checks_compiled: true, coverage: {} },
    scenes: [],
  };
}

function webChannel(name, options = {}) {
  return {
    name,
    type: 'web',
    ...(options.baseUrl ? { base_url: options.baseUrl } : {}),
    scenes: [
      {
        name: options.sceneName ?? `ui-${name}`,
        actions: [{ goto: options.goto ?? '/' }],
        checks: [{ type: 'deterministic', expr: 'true', description: '页面加载' }],
      },
    ],
    ...(options.extracts ? { extracts: options.extracts } : {}),
    ...(options.startCommand ? { start_command: options.startCommand } : {}),
  };
}

function apiChannel(name = 'api') {
  return {
    name,
    type: 'api',
    base_url: siteUrl,
    scenes: [
      {
        name: `api-${name}`,
        actions: [{ request: { name: 'health', url: '/products' } }],
        checks: [{ type: 'protocol', expr: 'status === 200', description: '健康检查' }],
      },
    ],
  };
}

function cliChannel(name = 'cli') {
  return {
    name,
    type: 'cli',
    scenes: [
      {
        name: `cli-${name}`,
        actions: [{ exec: { name: 'echo', command: "node -e \"console.log('ok')\"" } }],
        checks: [{ type: 'deterministic', expr: 'exitCode === 0', description: '命令成功' }],
      },
    ],
  };
}

function jointConfig(project, channels, options = {}) {
  const config = baseConfig(project);
  config.scenes = options.topScenes ?? [];
  config.joint = {
    enabled: true,
    scenarios: [
      {
        name: 'invalid-scenario',
        channels,
        checks: options.checks ?? [{ type: 'deterministic', expr: 'true', description: '联合检查' }],
      },
    ],
  };
  if (options.jointScenarios) config.joint.scenarios = options.jointScenarios;
  return config;
}

async function writeConfig(target, value) {
  await writeFile(target, stringifyYaml(value), 'utf8');
}

async function prepareConfigs() {
  await rm(tempDir, { recursive: true, force: true });
  await mkdir(configDir, { recursive: true });
  const main = parseYaml(await readFile(fixture, 'utf8'));
  main.project = 'p3h-joint';
  main.start_command = serverCommand();
  await writeConfig(configs.main, main);
  await cp(path.join(root, 'examples', 'joint-demo', 'openapi.yaml'), path.join(configDir, 'openapi.yaml'));

  await writeConfig(configs.topScenes, jointConfig('p3h-invalid-top-scenes', [
    apiChannel(),
    webChannel('ui'),
  ], {
    topScenes: [{
      name: 'top-level-scene',
      actions: [{ goto: '/' }],
      checks: [{ type: 'deterministic', expr: 'true', description: '顶层场景' }],
    }],
  }));

  await writeConfig(configs.sameType, jointConfig('p3h-invalid-same-type', [
    webChannel('uiA'),
    webChannel('uiB'),
  ]));

  await writeConfig(configs.unresolved, jointConfig('p3h-invalid-unresolved', [
    apiChannel(),
    webChannel('ui', { goto: '/product/{{missingId}}', sceneName: 'ui-unresolved' }),
  ]));

  await writeConfig(configs.browserExtract, jointConfig('p3h-invalid-browser-extract', [
    apiChannel(),
    webChannel('ui', {
      extracts: [{ name: 'title', expr: 'document.title' }],
      sceneName: 'ui-extract',
    }),
  ]));

  await writeConfig(configs.desktop, jointConfig('p3h-invalid-desktop', [
    apiChannel(),
    { name: 'desktop', type: 'desktop', scenes: [] },
  ]));

  await writeConfig(configs.channelStart, jointConfig('p3h-invalid-channel-start', [
    apiChannel(),
    webChannel('ui', { startCommand: serverCommand(), sceneName: 'ui-channel-start' }),
  ]));

  await writeConfig(configs.missingMainType, jointConfig('p3h-invalid-missing-main-type', [
    apiChannel(),
    cliChannel(),
  ]));

  await writeConfig(configs.noChecks, jointConfig('p3h-invalid-no-checks', [
    apiChannel(),
    webChannel('ui'),
  ], { checks: [] }));
}

async function runJoint(label, args = [], timeout = 240000) {
  const before = new Set(await listRunNames());
  const proc = runCli(['run', 'p3h-joint', '--config', configs.main, ...args], timeout);
  const after = await listRunNames();
  const created = after.filter((name) => !before.has(name));
  const output = `${cliOutput(proc)}${proc.error ? `\n${proc.error.message}` : ''}`;
  if (created.length !== 1) {
    record(`${label}运行目录`, false, `新增 ${created.length} 个；${tail(output)}`);
    return { proc, output };
  }
  const runDir = path.join(runsRoot, created[0]);
  let result;
  try {
    result = await readJson(path.join(runDir, 'result.json'));
  } catch (error) {
    record(`${label} result.json`, false, error.message);
    return { proc, output, runDir };
  }
  return { proc, output, runDir, result };
}

function assertNoSecret(label, text) {
  record(`${label}不含敏感原值`, !String(text).includes(rawSecret));
}

function countOf(text, token) {
  return String(text).split(token).length - 1;
}

async function scenarioVersionAndMainRun() {
  const version = runCli(['--version'], 30000);
  record('CLI 版本', version.status === 0 && version.stdout.trim() === PACKAGE_VERSION,
    version.stdout.trim());

  const run = await runJoint('联合主运行');
  if (!run?.result) return null;
  const { result, runDir } = run;
  record('主运行退出码', run.proc.status === 0, String(run.proc.status));
  record('主运行 schema', result.schemaVersion === 'eyeguard.p2-adapters/11',
    String(result.schemaVersion));
  record('主运行结论', result.verdict === 'pass' && result.verdictLabel === '可发布',
    `${result.verdict}/${result.verdictLabel}`);
  record('联合场景与通道计数', result.joint?.scenarios?.length === 2
    && result.summary.jointChannels === 4
    && result.scenes.length === 4, JSON.stringify({
    scenarios: result.joint?.scenarios?.length,
    channels: result.summary.jointChannels,
    scenes: result.scenes.length,
  }));
  record('联合场景全部通过', result.joint?.scenarios?.every((scenario) => scenario.verdict === 'pass')
    && result.joint.scenarios.every((scenario) => scenario.channels.every((channel) => channel.verdict === 'pass')));
  record('联合变量计数', result.summary.jointExtracted === 5
    && result.summary.jointExtractionFailures === 0
    && result.joint.extracted === 5 && result.joint.extractionFailures === 0,
  JSON.stringify({ extracted: result.summary.jointExtracted, failures: result.summary.jointExtractionFailures }));
  record('联合检查计数与结果', result.summary.jointChecks === 6
    && result.summary.jointFailures === 0
    && result.joint.scenarios.flatMap((scenario) => scenario.checks).length === 6
    && result.joint.scenarios.every((scenario) => scenario.checks.every((check) => check.status === 'pass')),
  JSON.stringify({ checks: result.summary.jointChecks, failures: result.summary.jointFailures }));

  const uiScene = result.scenes.find((scene) => scene.name === 'joint-ui-product');
  const apiScene = result.scenes.find((scene) => scene.name === 'joint-api-create');
  const cliScene = result.scenes.find((scene) => scene.name === 'joint-cli-audit');
  record('场景保留联合标签', uiScene?.jointScenario === 'api-ui-create'
    && uiScene?.jointChannel === 'ui' && uiScene?.jointChannelType === 'web'
    && apiScene?.jointChannelType === 'api' && cliScene?.jointChannelType === 'cli');
  record('变量模板已替换', uiScene?.actions?.[0]?.action?.includes('/product/jp-1')
    && !uiScene.actions[0].action.includes('{{'), uiScene?.actions?.[0]?.action);
  record('提取变量进入表达式', uiScene?.checks?.every((check) => check.status === 'pass')
    && apiScene?.verdict === 'pass' && cliScene?.verdict === 'pass');
  const contractCheck = apiScene?.checks?.find((check) => check.source === 'template');
  record('联合通道契约模板', contractCheck?.id === 'tpl-1-create'
    && contractCheck.status === 'pass'
    && contractCheck.type === 'protocol'
    && String(contractCheck.detail).includes('符合契约'), JSON.stringify(contractCheck ?? null));

  const sensitive = result.joint.scenarios[0].channels
    .flatMap((channel) => channel.extracts)
    .find((extract) => extract.name === 'apiSecret');
  record('敏感变量已脱敏', sensitive?.sensitive === true
    && sensitive.value === '<已脱敏>'
    && result.joint.variables['api-ui-create'].apiSecret === '<已脱敏>',
  JSON.stringify(sensitive));
  record('联合检查计入覆盖率', result.coverage.passed === true
    && result.coverage.coveredCheckTypes.includes('metric')
    && result.coverage.missingCheckTypes.length === 0,
  JSON.stringify({
    passed: result.coverage.passed,
    covered: result.coverage.coveredCheckTypes,
    missing: result.coverage.missingCheckTypes,
  }));

  const jointPath = path.join(runDir, 'joint.json');
  record('joint.json 已登记并落盘', result.artifacts.jointJson === 'joint.json'
    && await exists(jointPath));
  const jointArtifact = await readJson(jointPath);
  record('joint.json 结构与脱敏', jointArtifact.schema_version === 'eyeguard.joint/1'
    && jointArtifact.scenarios.length === 2
    && jointArtifact.variables['api-ui-create'].apiSecret === '<已脱敏>',
  `${jointArtifact.schema_version}/${jointArtifact.scenarios.length}`);

  const resultText = await readText(path.join(runDir, 'result.json'));
  const jointText = await readText(jointPath);
  assertNoSecret('result.json', resultText);
  assertNoSecret('joint.json', jointText);
  return run;
}

async function scenarioReports(run) {
  if (!run?.runDir) return;
  const md = await readText(path.join(run.runDir, 'report.md'));
  const html = await readText(path.join(run.runDir, 'report.html'));
  record('Markdown 联合汇总', md.includes('## 多适配器联合场景')
    && md.includes('联合场景：api-ui-create')
    && md.includes('联合场景：api-cli-audit'));
  record('Markdown 场景归属标签', md.includes('场景：joint-api-create（联合 api-ui-create / api）')
    && md.includes('场景：joint-ui-product（联合 api-ui-create / ui）'));
  record('Markdown 按通道决定证据区', countOf(md, '### 请求/执行证据') === 3
    && countOf(md, '### 视觉交叉投票') === 1,
  `请求证据 ${countOf(md, '### 请求/执行证据')} / 视觉 ${countOf(md, '### 视觉交叉投票')}`);
  record('Markdown 联合表与脱敏', md.includes('productId=jp-1')
    && md.includes('apiSecret（脱敏）') && md.includes('| apiSecret | &lt;已脱敏> |'));
  assertNoSecret('Markdown 报告', md);

  record('HTML 联合区块', html.includes('多适配器联合场景')
    && html.includes('联合场景：api-ui-create')
    && html.includes('联合场景：api-cli-audit'));
  record('HTML 按通道决定证据区', countOf(html, 'API 请求序列') === 2
    && countOf(html, 'CLI 执行序列') === 1
    && countOf(html, '三图对比') === 1,
  `API ${countOf(html, 'API 请求序列')} / CLI ${countOf(html, 'CLI 执行序列')} / 三图 ${countOf(html, '三图对比')}`);
  assertNoSecret('HTML 报告', html);
}

async function scenarioBaseline() {
  const audit = runCli(['baseline', '--config', configs.main], 60000);
  const output = cliOutput(audit);
  record('基线审计包含联合场景', audit.status === 0
    && output.includes('共 4 个场景')
    && output.includes('joint-api-create')
    && output.includes('joint-ui-product')
    && output.includes('joint-api-audit')
    && output.includes('joint-cli-audit'), tail(output));
  record('联合场景基线不算孤儿', !output.includes('孤儿基线'));
}

async function scenarioFilterAndMissing() {
  const filtered = await runJoint('联合场景过滤', ['--scene', 'api-ui-create']);
  if (filtered?.result) {
    record('联合场景过滤退出码', filtered.proc.status === 0, String(filtered.proc.status));
    record('联合场景过滤范围', filtered.result.joint?.scenarios?.length === 1
      && filtered.result.joint.scenarios[0].name === 'api-ui-create'
      && filtered.result.scenes.length === 2
      && filtered.result.summary.jointChannels === 2,
    JSON.stringify({
      scenarios: filtered.result.joint?.scenarios?.map((scenario) => scenario.name),
      scenes: filtered.result.scenes.map((scene) => scene.name),
    }));
  }

  const missing = await runJoint('缺失联合场景', ['--scene', 'no-such-joint']);
  if (missing?.result) {
    record('缺失联合场景退出码', missing.proc.status === 2, String(missing.proc.status));
    record('缺失联合场景结论', missing.result.verdict === 'blocked'
      // 致命错误会跳过联合执行，此时 result.joint 不出现；语义等价于 0 个可运行场景。
      && (missing.result.joint?.scenarios?.length ?? 0) === 0
      && missing.result.reasons.some((reason) => reason.includes('找不到联合场景')),
    tail(missing.result.reasons.join('；')));
  }

  const explore = runCli(['explore', 'p3h-joint', '--config', configs.main], 60000);
  record('联合配置拒绝 explore', explore.status !== 0
    && cliOutput(explore).includes('联合场景不支持自主探索'), tail(cliOutput(explore)));
}

async function scenarioValidation() {
  const cases = [
    ['顶层 scenes 冲突', configs.topScenes, '顶层 scenes 必须为空'],
    ['同类型通道被拒', configs.sameType, '至少需要两种不同适配器类型'],
    ['未定义模板变量被拒', configs.unresolved, '未定义的变量 {{missingId}}'],
    ['浏览器通道提取被拒', configs.browserExtract, '浏览器通道暂不支持变量提取'],
    ['桌面通道被拒', configs.desktop, '桌面通道暂不支持联合场景'],
    ['通道级 start_command 被拒', configs.channelStart, 'start_command 不支持'],
    ['缺少主适配器通道被拒', configs.missingMainType, '至少有一个场景必须包含顶层 type「web」'],
    ['缺少联合检查被拒', configs.noChecks, '至少需要一个跨通道检查'],
  ];
  for (const [label, configPath, marker] of cases) {
    const proc = runCli(['run', 'invalid', '--config', configPath], 30000);
    record(label, proc.status !== 0 && cliOutput(proc).includes(marker), tail(cliOutput(proc), 400));
  }
}

async function scenarioMcp(run) {
  if (!run?.result) return;
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [cli, 'mcp', '--config', configs.main],
    cwd: root,
    env: { ...process.env },
    stderr: 'pipe',
  });
  const client = new Client({ name: 'eyeguard-acceptance-p3h', version: '1.0.0' });
  try {
    await Promise.race([
      client.connect(transport),
      sleep(30000).then(() => { throw new Error('MCP 连接超时'); }),
    ]);
    const tools = await client.listTools();
    record('MCP 暴露 get_report', tools.tools.some((tool) => tool.name === 'get_report'),
      tools.tools.map((tool) => tool.name).sort().join(', '));

    const response = await client.callTool({
      name: 'get_report',
      arguments: { run_id: run.result.runId },
    }, undefined, { timeout: 60000 });
    const text = response.content?.[0]?.text ?? '';
    const payload = JSON.parse(text);
    record('MCP 联合摘要', payload.joint?.scenarios === 2
      && payload.joint?.channels === 4
      && payload.joint?.checks === 6
      && payload.joint?.failures === 0
      && payload.joint?.extracted === 5,
    JSON.stringify(payload.joint && {
      scenarios: payload.joint.scenarios,
      channels: payload.joint.channels,
      checks: payload.joint.checks,
      extracted: payload.joint.extracted,
    }));
    record('MCP 联合明细', payload.joint?.details?.length === 2
      && payload.joint.details[0].channels[0].extracts.some((extract) =>
        extract.name === 'apiSecret' && extract.value === '<已脱敏>')
      && payload.joint.artifact?.endsWith('joint.json'),
    payload.joint?.artifact);
    record('MCP 证据带联合标签', payload.evidence.some((item) =>
      item.scene === 'joint-ui-product'
      && item.joint_scenario === 'api-ui-create'
      && item.joint_channel === 'ui'), JSON.stringify(payload.evidence?.find(
      (item) => item.scene === 'joint-ui-product') ?? null));
    assertNoSecret('MCP 报告', text);
  } finally {
    await client.close().catch(() => undefined);
    await sleep(600);
  }
}

async function scenarioCleanup() {
  const portClosed = (await isPortOpen(sitePort)) === false;
  record('演示端口已释放', portClosed, String(sitePort));
  await rm(tempDir, { recursive: true, force: true });
  record('临时目录已清理', !(await exists(tempDir)));
}

async function main() {
  const modules = ['dist/cli/index.js', 'dist/joint/run.js'];
  for (const module of modules) {
    if (!(await exists(path.join(root, module)))) {
      throw new Error(`缺少构建产物 ${module}，请先执行 npm run build`);
    }
  }
  if (await isPortOpen(sitePort)) {
    throw new Error(`端口 ${sitePort} 已被占用，无法启动联合演示服务`);
  }

  await prepareConfigs();
  const mainRun = await scenarioVersionAndMainRun();
  await scenarioReports(mainRun);
  await scenarioBaseline();
  await scenarioFilterAndMissing();
  await scenarioValidation();
  await scenarioMcp(mainRun);
  await scenarioCleanup();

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
  await rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
  process.exitCode = 2;
});
