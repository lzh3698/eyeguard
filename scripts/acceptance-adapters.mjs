import { spawnSync } from 'node:child_process';
import { access, cp, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

import { PACKAGE_VERSION } from './lib/package-version.mjs';
import { EXPECTED_MCP_TOOLS } from './lib/mcp-tools.mjs';
const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const cli = path.join(root, 'dist', 'cli', 'index.js');
const tempDir = path.join(root, '.tmp', 'acceptance-adapters');
const runsDir = path.join(tempDir, '.eyeguard', 'runs');
const apiPort = 5204;
const unreachablePort = 5299;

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

async function listRunNames() {
  if (!(await exists(runsDir))) return [];
  const entries = await readdir(runsDir, { withFileTypes: true });
  return entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name);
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
  await mkdir(tempDir, { recursive: true });
  const file = path.join(tempDir, name);
  await writeFile(file, yaml, 'utf8');
  return file;
}

async function demoConfig(sourceRel, project, name, apiDemo = false, rewrites = []) {
  let yaml = await readFile(path.join(root, sourceRel), 'utf8');
  yaml = yaml.replace(/^project: .*$/m, `project: ${project}`);
  if (apiDemo) {
    yaml = yaml.replace('start_command: node server.mjs', 'start_command: node ../../examples/api-demo/server.mjs');
  }
  for (const [from, to] of rewrites) yaml = yaml.split(from).join(to);
  return writeConfig(name, yaml);
}

async function runConfig(project, config, timeout = 240000) {
  const before = new Set(await listRunNames());
  const proc = runCli(['run', project, '--config', config], timeout);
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
  return { proc, output, runDir, result, config };
}

function sceneOf(run, name) {
  return run?.result?.scenes?.find((scene) => scene.name === name);
}

function checkStatus(scene, description) {
  return scene?.checks?.find((check) => check.description === description)?.status;
}

function recordBasics(label, run, expected) {
  if (!run?.result) return false;
  record(`${label} 退出码`, run.proc.status === expected.exit, `实际 ${run.proc.status}`);
  record(`${label} 总结论`, run.result.verdict === expected.verdict, String(run.result.verdict));
  record(`${label} schema`, run.result.schemaVersion === 'eyeguard.p2-adapters/11',
    String(run.result.schemaVersion));
  return true;
}

async function scenarioRegistry() {
  const version = runCli(['--version'], 30000);
  record('CLI 版本', String(version.stdout).trim() === PACKAGE_VERSION, String(version.stdout).trim());
  const adapters = runCli(['adapters'], 60000);
  const text = `${adapters.stdout ?? ''}\n${adapters.stderr ?? ''}`;
  record('adapters 命令退出码', adapters.status === 0, String(adapters.status));
  record('adapters 可用清单', text.includes('● web · Web 页面适配器（可用）')
    && text.includes('● api · API 接口适配器（可用）')
    && text.includes('● cli · CLI 命令适配器（可用）'), tail(text, 300));
  record('adapters 九类全部可用', text.includes('● library · 库适配器（可用）')
    && text.includes('● embedded · 嵌入式适配器（可用）')
    && text.includes('● perf · 性能适配器（可用）')
    && !text.includes('（计划中）'));
  record('adapters 可靠性声明', text.includes('API 接口适配器') && text.includes('可靠性 high')
    && text.includes('CLI 命令适配器') && text.includes('可靠性 medium'));
  record('adapters 人工介入点', text.includes('人工介入：') && text.includes('写操作'));
}

async function scenarioApiPass() {
  const config = await demoConfig('examples/api-demo/eyeguard.yaml', 'adapters-api', 'api-pass.yaml', true);
  const run = await runConfig('adapters-api', config);
  if (!recordBasics('API 通过', run, { exit: 0, verdict: 'pass' })) return;
  const { result, runDir, output } = run;
  record('API 类型与声明', result.type === 'api'
    && result.adapter?.id === 'api'
    && result.adapter?.name === 'API 接口适配器'
    && result.adapter?.reliability === 'high'
    && result.adapter?.reliability_notes.length >= 2
    && result.adapter?.human_in_loop.length >= 2, JSON.stringify(result.adapter));
  record('API 四个场景通过', result.scenes?.length === 4
    && result.scenes.every((scene) => scene.verdict === 'pass'),
  (result.scenes ?? []).map((scene) => `${scene.name}:${scene.verdict}`).join(','));
  record('API 摘要计数', result.summary.sceneCount === 4
    && result.summary.protocolChecks === 4
    && result.summary.protocolFailures === 0
    && result.summary.metricChecks === 2
    && result.summary.metricFailures === 0
    && result.summary.apiRequests === 8
    && result.summary.apiRequestFailures === 0, JSON.stringify({
    protocol: result.summary.protocolChecks,
    metric: result.summary.metricChecks,
    requests: result.summary.apiRequests,
  }));
  const catalog = sceneOf(run, 'catalog');
  record('API 检查类型与状态', checkStatus(catalog, '健康检查 200 且服务标识正确') === 'pass'
    && checkStatus(catalog, '商品列表结构完整') === 'pass'
    && checkStatus(catalog, '请求 p95 延迟低于 1 秒') === 'pass'
    && checkStatus(catalog, '全部请求成功') === 'pass',
  JSON.stringify((catalog?.checks ?? []).map((check) => `${check.type}:${check.status}`)));
  record('API 视觉检查不适用', (catalog?.checks ?? []).every((check) => check.status !== 'not_applicable'),
    (catalog?.checks ?? []).map((check) => check.status).join(','));
  record('API 请求记录', catalog?.requests?.length === 2
    && catalog.requests[0].name === 'health'
    && catalog.requests[0].method === 'GET'
    && catalog.requests[0].status === 200
    && catalog.requests[1].name === 'list'
    && catalog.requests[1].status === 200, JSON.stringify(catalog?.requests?.map((item) => ({
    name: item.name, status: item.status,
  }))));
  record('API 场景动作描述', (catalog?.actions ?? []).some((action) => action.action === 'request GET /health' && action.ok)
    && (catalog?.actions ?? []).some((action) => action.action === 'request GET /api/products' && action.ok),
  (catalog?.actions ?? []).map((action) => action.action).join(' | '));
  record('API 基线差异不适用', catalog?.baseline?.status === 'not_applicable'
    && catalog?.diff?.status === 'not_applicable', `${catalog?.baseline?.status}/${catalog?.diff?.status}`);
  const artifacts = result.artifacts?.requests ?? [];
  record('API 产物清单', artifacts.length === 8
    && artifacts.includes('scenes/catalog/requests/01-health.json')
    && artifacts.includes('scenes/validation/requests/03-out-of-stock.json'),
  JSON.stringify(artifacts.slice(0, 3)));
  const healthArtifact = path.join(runDir, 'scenes/catalog/requests/01-health.json');
  record('API 请求证据落盘', await exists(healthArtifact) && await fileSize(healthArtifact) > 100,
    `${await fileSize(healthArtifact)} 字节`);
  if (await exists(healthArtifact)) {
    const data = await readJson(healthArtifact);
    record('API 请求证据结构', data.schema_version === 'eyeguard.request/1'
      && data.scene === 'catalog'
      && data.request?.method === 'GET'
      && data.request?.url === `http://127.0.0.1:${apiPort}/health`
      && !('headers' in (data.request ?? {}))
      && data.response?.status === 200
      && data.response?.body?.status === 'ok', JSON.stringify(data.request));
    record('API 证据不保存请求头', !('headers' in (data.request ?? {})));
  }
  const listRecord = catalog?.requests?.find((item) => item.name === 'list');
  record('API 请求体预览', typeof listRecord?.bodyPreview === 'string'
    && listRecord.bodyPreview.includes('Mechanical Keyboard'), String(listRecord?.bodyPreview).slice(0, 80));
  const md = await readFile(path.join(runDir, 'report.md'), 'utf8');
  record('API Markdown 适配器声明', md.includes('# 火眼验收报告')
    && md.includes('适配器：API 接口适配器（api）· 成熟度：稳定（stable）· 判定可靠性：高')
    && md.includes('人工介入点：'));
  record('API Markdown 摘要', md.includes('- 协议/指标检查：协议 4（失败 0）/ 指标 2（失败 0）')
    && md.includes('- API 请求：8 次（失败 0）'));
  record('API Markdown 请求证据', md.includes('#### API 请求序列')
    && md.includes('scenes/catalog/requests/01-health.json')
    && md.includes('截图基线与像素差异：不适用'));
  record('API Markdown 不含视觉章节', !md.includes('### 视觉交叉投票') && !md.includes('### 三图对比'));
  const html = await readFile(path.join(runDir, 'report.html'), 'utf8');
  record('API HTML 适配器与请求表', html.includes('API 接口适配器')
    && html.includes('API 请求序列')
    && html.includes('01-health.json')
    && html.includes('不适用'));
  record('API 控制台摘要', output.includes('适配器：API 接口适配器（api）')
    && output.includes('协议/指标：协议 4 项（失败 0）')
    && output.includes('API 请求：8 次（失败 0）')
    && output.includes('请求产物：'), tail(output, 400));
}

async function scenarioApiBug() {
  const config = await demoConfig('examples/api-demo/eyeguard.bug.yaml', 'adapters-api-bug', 'api-bug.yaml', true);
  const run = await runConfig('adapters-api-bug', config);
  if (!recordBasics('API bug', run, { exit: 2, verdict: 'blocked' })) return;
  const { result, runDir, output } = run;
  record('API bug 两个场景阻断', result.scenes?.length === 2
    && result.scenes.every((scene) => scene.verdict === 'blocked'),
  (result.scenes ?? []).map((scene) => scene.verdict).join(','));
  record('API bug 摘要失败计数', result.summary.deterministicFailures === 2
    && result.summary.protocolFailures === 1
    && result.summary.metricFailures === 0, JSON.stringify({
    deterministic: result.summary.deterministicFailures,
    protocol: result.summary.protocolFailures,
  }));
  const broken = sceneOf(run, 'broken-catalog');
  const shape = sceneOf(run, 'broken-shape');
  record('API bug 协议失败详情', String(broken?.checks?.[0]?.detail).includes('false')
    && broken?.checks?.[0]?.status === 'fail', String(broken?.checks?.[0]?.detail));
  record('API bug 结构失败详情', shape?.checks?.[0]?.status === 'fail'
    && String(shape?.checks?.[0]?.detail).includes('false'), String(shape?.checks?.[0]?.detail));
  record('API bug 结论原因', result.reasons.some((reason) => reason.includes('协议/指标/确定性检查失败'))
    && result.reasons.some((reason) => reason.includes('确定性检查失败')));
  record('API bug 证据落盘', await exists(path.join(runDir, 'scenes/broken-catalog/requests/01-failing-list.json')));
  record('API bug 控制台摘要', output.includes('结论：阻断') && output.includes('问题：2 项'),
    tail(output, 300));
}

const apiTemplateSpecRewrites = [
  ['spec: openapi.unsupported.yaml', 'spec: ../../examples/api-demo/openapi.unsupported.yaml'],
  ['spec: openapi.yaml', 'spec: ../../examples/api-demo/openapi.yaml'],
];

async function scenarioApiTemplatesPass() {
  const config = await demoConfig(
    'examples/api-demo/eyeguard.templates.yaml',
    'adapters-api-templates',
    'api-templates.yaml',
    true,
    apiTemplateSpecRewrites,
  );
  const run = await runConfig('adapters-api-templates', config);
  if (!recordBasics('API 模板通过', run, { exit: 0, verdict: 'pass' })) return;
  const { result, runDir, output } = run;
  record('API 模板四个场景通过', result.scenes?.length === 4
    && result.scenes.every((scene) => scene.verdict === 'pass'),
  (result.scenes ?? []).map((scene) => `${scene.name}:${scene.verdict}`).join(','));
  record('API 模板摘要计数', result.summary.protocolChecks === 4
    && result.summary.protocolFailures === 0
    && result.summary.metricChecks === 0
    && result.summary.apiRequests === 10
    && result.summary.apiRequestFailures === 0
    && result.summary.deterministicFailures === 0
    && result.summary.unknown === 0, JSON.stringify({
    protocol: result.summary.protocolChecks,
    requests: result.summary.apiRequests,
    unknown: result.summary.unknown,
  }));
  const contractScene = sceneOf(run, 'contract-catalog');
  const contractChecks = contractScene?.checks ?? [];
  record('API 契约模板逐请求判定', contractChecks.length === 3
    && contractChecks.every((check) => check.source === 'template' && check.type === 'protocol' && check.status === 'pass')
    && contractChecks.map((check) => check.id).join(',') === 'tpl-1-health,tpl-1-list,tpl-1-product'
    && String(contractChecks[0]?.detail).includes('符合契约'), JSON.stringify(contractChecks.map((check) => check.id)));
  const cartCheck = sceneOf(run, 'cart-sum')?.checks?.find((check) => check.id === 'tpl-1-cart');
  record('API 金额守恒模板', cartCheck?.status === 'pass'
    && cartCheck?.type === 'deterministic'
    && String(cartCheck?.detail).includes('sum=479.7 total=479.7'), JSON.stringify(cartCheck ?? null));
  const stateCheck = sceneOf(run, 'order-flow')?.checks?.find((check) => check.id === 'tpl-1-statemachine');
  record('API 状态机模板', stateCheck?.status === 'pass'
    && String(stateCheck?.detail).includes('created → paid → shipped'), JSON.stringify(stateCheck ?? null));
  const idempotentCheck = sceneOf(run, 'note-idempotent')?.checks
    ?.find((check) => String(check.id).startsWith('tpl-1-'));
  record('API 幂等模板', idempotentCheck?.status === 'pass'
    && String(idempotentCheck?.detail).includes('共 2 次'), JSON.stringify(idempotentCheck ?? null));
  record('API 模板产物清单', (result.artifacts?.requests ?? []).length === 10);
  const md = await readFile(path.join(runDir, 'report.md'), 'utf8');
  record('API 模板报告', md.includes('tpl-1-statemachine') && md.includes('tpl-1-cart')
    && md.includes('| template |'));
  record('API 模板控制台摘要', output.includes('结论：可发布')
    && output.includes('API 请求：10 次（失败 0）'), tail(output, 400));
}

async function scenarioApiTemplatesBug() {
  const config = await demoConfig(
    'examples/api-demo/eyeguard.templates.bug.yaml',
    'adapters-api-templates-bug',
    'api-templates-bug.yaml',
    true,
    apiTemplateSpecRewrites,
  );
  const run = await runConfig('adapters-api-templates-bug', config);
  if (!recordBasics('API 模板 bug', run, { exit: 2, verdict: 'blocked' })) return;
  const { result } = run;
  record('API 模板 bug 四个场景阻断', result.scenes?.length === 4
    && result.scenes.every((scene) => scene.verdict === 'blocked'),
  (result.scenes ?? []).map((scene) => scene.verdict).join(','));
  record('API 模板 bug 摘要计数', result.summary.protocolFailures === 2
    && result.summary.deterministicFailures === 4
    && result.summary.apiRequests === 7
    && result.summary.unknown === 0, JSON.stringify({
    protocol: result.summary.protocolFailures,
    failures: result.summary.deterministicFailures,
    requests: result.summary.apiRequests,
  }));
  const contractCheck = sceneOf(run, 'contract-broken')?.checks?.find((check) => check.id === 'tpl-1-list-broken');
  record('API 契约模板返回未声明状态码', contractCheck?.status === 'fail'
    && String(contractCheck?.detail).includes('返回 500，未在契约中声明'), JSON.stringify(contractCheck ?? null));
  const cartCheck = sceneOf(run, 'cart-sum-broken')?.checks?.find((check) => check.id === 'tpl-1-cart-broken');
  record('API 金额守恒模板阻断', cartCheck?.status === 'fail'
    && String(cartCheck?.detail).includes('金额守恒被破坏'), JSON.stringify(cartCheck ?? null));
  const stateCheck = sceneOf(run, 'transition-illegal')?.checks?.find((check) => check.id === 'tpl-1-statemachine');
  record('API 状态机模板阻断', stateCheck?.status === 'fail'
    && String(stateCheck?.detail).includes('出现 1 条非法状态转移'), JSON.stringify(stateCheck ?? null));
  const idempotentCheck = sceneOf(run, 'note-not-idempotent')?.checks
    ?.find((check) => String(check.id).startsWith('tpl-1-'));
  record('API 幂等模板阻断', idempotentCheck?.status === 'fail'
    && String(idempotentCheck?.detail).includes('响应不一致'), JSON.stringify(idempotentCheck ?? null));
  record('API 模板 bug 结论原因', result.reasons.some((reason) => reason.includes('协议/指标/确定性检查失败')),
    result.reasons.join('；'));
}

async function scenarioApiTemplatesUnknown() {
  const config = await demoConfig(
    'examples/api-demo/eyeguard.templates.unknown.yaml',
    'adapters-api-templates-unknown',
    'api-templates-unknown.yaml',
    true,
    apiTemplateSpecRewrites,
  );
  const run = await runConfig('adapters-api-templates-unknown', config);
  if (!recordBasics('API 模板范围外', run, { exit: 2, verdict: 'blocked' })) return;
  const { result } = run;
  record('API 模板范围外计数', result.summary.unknown === 2
    && result.summary.apiRequests === 2, JSON.stringify({ unknown: result.summary.unknown }));
  const legacyCheck = sceneOf(run, 'undeclared-endpoint')?.checks?.find((check) => check.id === 'tpl-1-legacy');
  record('API 未声明接口给 unknown', legacyCheck?.status === 'unknown'
    && String(legacyCheck?.detail).includes('未在契约中声明'), JSON.stringify(legacyCheck ?? null));
  const keywordCheck = sceneOf(run, 'unsupported-keyword')?.checks?.find((check) => check.id === 'tpl-1-health');
  record('API 不支持关键字给 unknown', keywordCheck?.status === 'unknown'
    && String(keywordCheck?.detail).includes('暂不支持的校验关键字'), JSON.stringify(keywordCheck ?? null));
  record('API 范围外门禁阻断', result.reasons.some((reason) => reason.includes('allow_unknown=false')),
    result.reasons.join('；'));
}

async function scenarioApiTemplatesSwagger() {
  let yaml = await readFile(path.join(root, 'examples/api-demo/eyeguard.templates.yaml'), 'utf8');
  yaml = yaml
    .replace(/^project: .*$/m, 'project: adapters-api-templates-swagger')
    .replace('start_command: node server.mjs', 'start_command: node ../../examples/api-demo/server.mjs')
    .replace('spec: openapi.yaml', 'spec: ../../examples/api-demo/swagger.yaml');
  // 额外补一条 404 请求，覆盖 Swagger 2.0 根 responses 与 $ref 映射。
  yaml += `
  - name: contract-not-found
    actions:
      - request:
          name: missing
          url: /api/products/does-not-exist
    templates:
      - kind: contract
        description: 商品不存在响应符合契约
        spec: ../../examples/api-demo/swagger.yaml
`;
  const config = await writeConfig('api-templates-swagger.yaml', yaml);
  const run = await runConfig('adapters-api-templates-swagger', config);
  if (!recordBasics('API 模板 Swagger 2.0 通过', run, { exit: 0, verdict: 'pass' })) return;
  const { result } = run;
  record('Swagger 2.0 四个模板场景通过', result.scenes?.slice(0, 4).every((scene) => scene.verdict === 'pass'),
    (result.scenes ?? []).map((scene) => `${scene.name}:${scene.verdict}`).join(','));
  const contractChecks = sceneOf(run, 'contract-catalog')?.checks ?? [];
  record('Swagger 2.0 契约判定与 OpenAPI 3.x 一致', contractChecks.length === 3
    && contractChecks.every((check) => check.source === 'template' && check.type === 'protocol' && check.status === 'pass')
    && contractChecks.map((check) => check.id).join(',') === 'tpl-1-health,tpl-1-list,tpl-1-product',
  JSON.stringify(contractChecks.map((check) => `${check.id}:${check.status}`)));
  record('Swagger 2.0 转换在证据中可见', contractChecks.length > 0
    && contractChecks.every((check) => String(check.detail).includes('Swagger 2.0 已按内置规则转换为 OpenAPI 3.x')),
  String(contractChecks[0]?.detail));
  const notFound = sceneOf(run, 'contract-not-found')?.checks?.[0];
  record('Swagger 2.0 根 responses/$ref 映射生效', notFound?.status === 'pass'
    && String(notFound?.detail).includes('返回 404，状态码与响应结构符合契约')
    && String(notFound?.detail).includes('Swagger 2.0'), JSON.stringify(notFound ?? null));
}

async function scenarioApiTemplatesSwaggerBug() {
  const config = await demoConfig(
    'examples/api-demo/eyeguard.templates.bug.yaml',
    'adapters-api-templates-swagger-bug',
    'api-templates-swagger-bug.yaml',
    true,
    [['spec: openapi.yaml', 'spec: ../../examples/api-demo/swagger.yaml']],
  );
  const run = await runConfig('adapters-api-templates-swagger-bug', config);
  if (!recordBasics('API 模板 Swagger 2.0 bug', run, { exit: 2, verdict: 'blocked' })) return;
  const contractCheck = sceneOf(run, 'contract-broken')?.checks?.find((check) => check.id === 'tpl-1-list-broken');
  record('Swagger 2.0 未声明状态码同样阻断', contractCheck?.status === 'fail'
    && String(contractCheck?.detail).includes('返回 500，未在契约中声明')
    && String(contractCheck?.detail).includes('Swagger 2.0'), JSON.stringify(contractCheck ?? null));
}

async function scenarioApiProtoContract() {
  const rewrite = (yaml, project) => yaml
    .replace(/^project: .*$/m, `project: ${project}`)
    .replace('start_command: node server.mjs', 'start_command: node ../../examples/api-demo/server.mjs')
    .replace('spec: ../perf-demo/hello.proto', 'spec: ../../examples/perf-demo/hello.proto');
  const passYaml = rewrite(
    await readFile(path.join(root, 'examples/api-demo/eyeguard.proto.yaml'), 'utf8'),
    'adapters-api-proto',
  );
  const passConfig = await writeConfig('api-proto.yaml', passYaml);
  const passRun = await runConfig('adapters-api-proto', passConfig);
  if (!recordBasics('API proto3 契约通过', passRun, { exit: 0, verdict: 'pass' })) return;
  const passCheck = sceneOf(passRun, 'proto-contract')?.checks?.[0];
  record('proto3 契约判定通过并标注转换', passCheck?.status === 'pass'
    && String(passCheck?.detail).includes('proto3 已按内置规则转换为 JSON Schema')
    && String(passCheck?.detail).includes('符合契约'), JSON.stringify(passCheck ?? null));

  const bugYaml = rewrite(
    await readFile(path.join(root, 'examples/api-demo/eyeguard.proto.bug.yaml'), 'utf8'),
    'adapters-api-proto-bug',
  );
  const bugConfig = await writeConfig('api-proto-bug.yaml', bugYaml);
  const bugRun = await runConfig('adapters-api-proto-bug', bugConfig);
  if (!recordBasics('API proto3 契约 bug', bugRun, { exit: 2, verdict: 'blocked' })) return;
  const bugCheck = sceneOf(bugRun, 'proto-contract-broken')?.checks?.[0];
  record('proto3 契约字段类型不符时阻断', bugCheck?.status === 'fail'
    && String(bugCheck?.detail).includes('$.count 类型应为 integer')
    && String(bugCheck?.detail).includes('proto3'), JSON.stringify(bugCheck ?? null));
}

async function scenarioApiMetamorphic() {
  const config = await demoConfig(
    'examples/api-demo/eyeguard.metamorphic.yaml',
    'adapters-api-metamorphic',
    'api-metamorphic.yaml',
    true,
  );
  const run = await runConfig('adapters-api-metamorphic', config);
  if (!recordBasics('API 变形关系通过', run, { exit: 0, verdict: 'pass' })) return;
  const { result, runDir, output } = run;
  record('API 变形关系场景通过', result.scenes?.length === 1 && result.scenes[0]?.verdict === 'pass',
    (result.scenes ?? []).map((scene) => `${scene.name}:${scene.verdict}`).join(','));
  const checks = sceneOf(run, 'metamorphic-relations')?.checks ?? [];
  record('API 变形关系三条全过', checks.length === 3
    && checks.every((check) => check.source === 'template' && check.type === 'deterministic'
      && check.kind === 'metamorphic' && check.status === 'pass')
    && checks.map((check) => check.id).join(',')
      === 'tpl-1-metamorphic-1-order_independence,tpl-1-metamorphic-2-round_trip,tpl-1-metamorphic-3-scale_invariance',
  JSON.stringify(checks.map((check) => `${check.id}:${check.status}`)));
  record('API 变形关系通过详情', String(checks[0]?.detail).includes('终态一致')
    && String(checks[1]?.detail).includes('往返前后结果一致')
    && String(checks[2]?.detail).includes('规模 1') && String(checks[2]?.detail).includes('规模 3'),
  JSON.stringify(checks.map((check) => check.detail)));
  record('API 变形关系摘要计数', result.summary.deterministicFailures === 0
    && result.summary.unknown === 0
    && result.summary.apiRequests === 23
    && result.summary.apiRequestFailures === 0,
  JSON.stringify({ failures: result.summary.deterministicFailures, requests: result.summary.apiRequests, unknown: result.summary.unknown }));
  record('API 变形关系重放证据', (result.artifacts?.requests ?? []).length === 23
    && await exists(path.join(runDir, 'scenes/metamorphic-relations/requests/02-metamorphic-2.json'))
    && await exists(path.join(runDir, 'scenes/metamorphic-relations/requests/23-metamorphic-23.json')),
  String((result.artifacts?.requests ?? []).length));
  const scene = sceneOf(run, 'metamorphic-relations');
  record('API 变形关系动作留痕', (scene?.actions ?? []).length === 23
    && String(scene?.actions?.[1]?.action).includes('变形 tpl-1'),
  String((scene?.actions ?? []).length));
  record('API 变形关系控制台摘要', output.includes('结论：可发布'), tail(output, 300));

  const bugConfig = await demoConfig(
    'examples/api-demo/eyeguard.metamorphic.bug.yaml',
    'adapters-api-metamorphic-bug',
    'api-metamorphic-bug.yaml',
    true,
  );
  const bugRun = await runConfig('adapters-api-metamorphic-bug', bugConfig);
  if (!recordBasics('API 变形关系注入缺陷', bugRun, { exit: 2, verdict: 'blocked' })) return;
  const bugChecks = sceneOf(bugRun, 'metamorphic-broken')?.checks ?? [];
  record('API 变形关系三条全阻断', bugChecks.length === 3 && bugChecks.every((check) => check.status === 'fail'),
    JSON.stringify(bugChecks.map((check) => `${check.id}:${check.status}`)));
  record('API 顺序无关最小反例', String(bugChecks[0]?.detail).includes('顺序 A')
    && String(bugChecks[0]?.detail).includes('顺序 B')
    && String(bugChecks[0]?.detail).includes('首个差异 $.total')
    && String(bugChecks[0]?.detail).includes('最小反例'),
  String(bugChecks[0]?.detail));
  record('API 往返一致最小反例', String(bugChecks[1]?.detail).includes('往返前')
    && String(bugChecks[1]?.detail).includes('往返后')
    && String(bugChecks[1]?.detail).includes('首个差异 $.theme')
    && String(bugChecks[1]?.detail).includes('最小反例'),
  String(bugChecks[1]?.detail));
  record('API 缩放不变最小反例', String(bugChecks[2]?.detail).includes('规模 1')
    && String(bugChecks[2]?.detail).includes('规模 3')
    && String(bugChecks[2]?.detail).includes('首个差异 $.tags[1]')
    && String(bugChecks[2]?.detail).includes('最小反例'),
  String(bugChecks[2]?.detail));
  record('API 变形关系阻断摘要', bugRun.result?.summary?.deterministicFailures === 3
    && bugRun.result?.reasons?.some((reason) => reason.includes('确定性检查失败')),
  String(bugRun.result?.summary?.deterministicFailures));

  const unknownConfig = await demoConfig(
    'examples/api-demo/eyeguard.metamorphic.unknown.yaml',
    'adapters-api-metamorphic-unknown',
    'api-metamorphic-unknown.yaml',
    true,
  );
  const unknownRun = await runConfig('adapters-api-metamorphic-unknown', unknownConfig);
  if (!recordBasics('API 变形关系终态不可读', unknownRun, { exit: 2, verdict: 'blocked' })) return;
  const unknownCheck = sceneOf(unknownRun, 'metamorphic-unknown')?.checks
    ?.find((check) => String(check.id).startsWith('tpl-1-metamorphic'));
  record('API 变形关系 unknown 可见', unknownCheck?.status === 'unknown'
    && String(unknownCheck?.detail).includes('终态读取返回 404'), JSON.stringify(unknownCheck ?? null));
  record('API 变形关系 unknown 门禁', unknownRun.result?.reasons?.some((reason) => reason.includes('allow_unknown=false')),
    (unknownRun.result?.reasons ?? []).join('；'));
}

async function scenarioApiReviewAttribution() {
  const config = await demoConfig(
    'examples/api-demo/eyeguard.templates.unknown.yaml',
    'adapters-api-attribution',
    'api-review.yaml',
    true,
    [...apiTemplateSpecRewrites, ['allow_unknown: false', 'allow_unknown: true']],
  );
  const run = await runConfig('adapters-api-attribution', config);
  if (!recordBasics('复核归因', run, { exit: 1, verdict: 'needs_review' })) return;
  const { result, runDir, output } = run;
  const review = result.review;
  record('复核归因统计', review?.unitCount === 2
    && review.needsReview === 2
    && review.passed === 0
    && review.blocked === 0
    && review.reviewRate === 1, JSON.stringify(review ? {
    unit: review.unitCount, needs: review.needsReview, rate: review.reviewRate,
  } : null));
  const cluster = review?.clusters?.[0];
  record('复核归因 Top 原因', cluster?.code === 'check-unknown'
    && cluster.units.length === 2
    && cluster.hits === 2
    && cluster.repeated === true
    && cluster.deterministicizable === false
    && String(cluster.suggestion ?? '').includes('OPT-L2-1'), JSON.stringify(cluster ?? null));
  record('复核归因证据可下钻', Array.isArray(cluster?.evidence)
    && cluster.evidence.includes('scenes/undeclared-endpoint/requests/01-legacy.json')
    && cluster.evidence.includes('scenes/unsupported-keyword/requests/01-health.json'),
  JSON.stringify(cluster?.evidence ?? []));
  record('复核归因无未归因原因', review?.unmatchedHits === 0,
    JSON.stringify(review?.unmatchedSamples ?? []));
  const reviewJson = await readJson(path.join(runDir, 'review.json'));
  record('复核归因产物落盘', JSON.stringify(reviewJson) === JSON.stringify(review));
  const md = await readFile(path.join(runDir, 'report.md'), 'utf8');
  record('复核归因报告段落', md.includes('## 人工复核归因')
    && md.includes('check-unknown')
    && md.includes('复核率：2/2 个单元（100.000%）'));
  const html = await readFile(path.join(runDir, 'report.html'), 'utf8');
  record('复核归因 HTML 段落', html.includes('人工复核归因') && html.includes('check-unknown'));
  record('复核归因控制台摘要', output.includes('人工复核：2/2'), tail(output, 300));
}

async function scenarioApiManual() {
  const config = await demoConfig('examples/api-demo/eyeguard.review.yaml', 'adapters-api-manual', 'api-manual.yaml', true);
  const run = await runConfig('adapters-api-manual', config);
  if (!recordBasics('API 人工项', run, { exit: 0, verdict: 'pass' })) return;
  const { result, runDir } = run;
  record('API 人工项计数', result.summary.manualChecks === 1
    && result.summary.sceneCount === 1, JSON.stringify({ manual: result.summary.manualChecks }));
  const scene = sceneOf(run, 'health-with-manual-review');
  const manual = scene?.checks?.find((check) => check.status === 'manual');
  record('API 人工项单列', manual?.type === 'subjective'
    && manual?.description === '人工确认健康检查字段命名是否直观', JSON.stringify(manual ?? null));
  const md = await readFile(path.join(runDir, 'report.md'), 'utf8');
  record('API 人工项报告', md.includes('待人工主观项：1') && md.includes('人工确认健康检查字段命名是否直观'));
}

async function scenarioApiUncompiledReview() {
  const config = await writeConfig('api-uncompiled-review.yaml', `project: adapters-api-review
type: api
base_url: http://127.0.0.1:${apiPort}
start_command: node ../../examples/api-demo/server.mjs
ready_wait_ms: 15000
gate:
  allow_unknown: false
  require_all_checks_compiled: false
scenes:
  - name: missing-subjective-text
    actions:
      - request: /health
    checks:
      - type: subjective
`);
  const run = await runConfig('adapters-api-review', config);
  if (!recordBasics('API 未编译降级', run, { exit: 1, verdict: 'needs_review' })) return;
  const scene = sceneOf(run, 'missing-subjective-text');
  const uncompiled = scene?.checks?.find((check) => check.status === 'uncompiled');
  record('API 未编译检查', uncompiled?.status === 'uncompiled'
    && String(uncompiled?.detail).includes('缺少 text'), JSON.stringify(uncompiled ?? null));
  record('API 未编译原因', scene?.reasons?.some((reason) => reason.includes('无法编译')), (scene?.reasons ?? []).join('；'));
}

async function scenarioApiUnreachable() {
  const config = await writeConfig('api-unreachable.yaml', `project: adapters-api-unreachable
type: api
base_url: http://127.0.0.1:${unreachablePort}
api:
  timeout_ms: 2000
gate:
  allow_unknown: false
  require_all_checks_compiled: true
scenes:
  - name: unreachable
    actions:
      - request:
          name: health
          url: /health
    checks:
      - type: protocol
        expr: "status === 200"
        description: "服务应可达"
`);
  const run = await runConfig('adapters-api-unreachable', config);
  if (!recordBasics('API 不可达', run, { exit: 2, verdict: 'blocked' })) return;
  const { result, runDir, output } = run;
  const scene = sceneOf(run, 'unreachable');
  record('API 不可达场景错误', String(scene?.error).includes('request GET /health') && scene?.verdict === 'blocked',
    String(scene?.error));
  record('API 不可达动作失败', scene?.actions?.[0]?.ok === false && scene?.actions?.[0]?.error,
    JSON.stringify(scene?.actions?.[0] ?? null));
  record('API 不可达摘要', result.summary.apiRequests === 1
    && result.summary.apiRequestFailures === 1
    && result.summary.deterministicFailures === 0, JSON.stringify({
    requests: result.summary.apiRequests, failures: result.summary.apiRequestFailures,
  }));
  record('API 不可达检查未执行', scene?.checks?.[0]?.status === 'not_run', String(scene?.checks?.[0]?.status));
  const artifact = path.join(runDir, 'scenes/unreachable/requests/01-health.json');
  if (await exists(artifact)) {
    const data = await readJson(artifact);
    record('API 失败请求证据', typeof data.error === 'string'
      && data.request?.method === 'GET' && data.response === undefined, tail(data.error, 120));
  } else {
    record('API 失败请求证据', false, '失败请求证据缺失');
  }
  record('API 不可达控制台摘要', output.includes('结论：阻断') && output.includes('问题：1 项'),
    tail(output, 300));
}

async function scenarioCliPass() {
  const config = await demoConfig('examples/cli-demo/eyeguard.yaml', 'adapters-cli', 'cli-pass.yaml');
  const run = await runConfig('adapters-cli', config);
  if (!recordBasics('CLI 通过', run, { exit: 0, verdict: 'pass' })) return;
  const { result, runDir, output } = run;
  record('CLI 类型与声明', result.type === 'cli'
    && result.adapter?.id === 'cli'
    && result.adapter?.name === 'CLI 命令适配器'
    && result.adapter?.reliability === 'medium'
    && result.adapter?.human_in_loop.length >= 2, JSON.stringify(result.adapter));
  record('CLI 场景通过', result.scenes?.length === 2
    && result.scenes.every((scene) => scene.verdict === 'pass'),
  (result.scenes ?? []).map((scene) => `${scene.name}:${scene.verdict}`).join(','));
  record('CLI 摘要计数', result.summary.protocolChecks === 3
    && result.summary.protocolFailures === 0
    && result.summary.metricChecks === 2
    && result.summary.metricFailures === 0
    && result.summary.cliExecs === 6
    && result.summary.cliFailures === 0, JSON.stringify({
    protocol: result.summary.protocolChecks,
    metric: result.summary.metricChecks,
    execs: result.summary.cliExecs,
  }));
  const lifecycle = sceneOf(run, 'task-lifecycle');
  record('CLI 幂等检查', checkStatus(lifecycle, '重复完成任务不产生文件变更') === 'pass'
    && checkStatus(lifecycle, 'add 与 done 都写入任务文件') === 'pass',
  JSON.stringify((lifecycle?.checks ?? []).map((check) => `${check.type}:${check.status}`)));
  record('CLI 执行记录', lifecycle?.executions?.length === 5
    && lifecycle.executions.map((item) => item.name).join(',') === 'reset,add,list,done,done-again',
  (lifecycle?.executions ?? []).map((item) => item.name).join(','));
  const doneAgain = lifecycle?.executions?.find((item) => item.name === 'done-again');
  const done = lifecycle?.executions?.find((item) => item.name === 'done');
  record('CLI 变更文件追踪', done?.changedFiles.includes('data/tasks.json')
    && doneAgain?.changedFiles.length === 0, JSON.stringify({
    done: done?.changedFiles, doneAgain: doneAgain?.changedFiles,
  }));
  record('CLI 产物清单', (result.artifacts?.executions ?? []).length === 6
    && result.artifacts.executions.includes('scenes/task-lifecycle/execs/05-done-again.json'),
  JSON.stringify((result.artifacts?.executions ?? []).slice(0, 3)));
  const execArtifact = path.join(runDir, 'scenes/task-lifecycle/execs/05-done-again.json');
  record('CLI 执行证据落盘', await exists(execArtifact) && await fileSize(execArtifact) > 100,
    `${await fileSize(execArtifact)} 字节`);
  if (await exists(execArtifact)) {
    const data = await readJson(execArtifact);
    record('CLI 执行证据结构', data.schema_version === 'eyeguard.exec/1'
      && data.scene === 'task-lifecycle'
      && data.name === 'done-again'
      && data.command === 'node tools/task-cli.mjs done 1'
      && data.exit_code === 0
      && Array.isArray(data.changed_files)
      && data.changed_files.length === 0
      && Array.isArray(data.env_keys)
      && String(data.stdout).includes('already done'), `${data.schema_version}/${data.exit_code}`);
    record('CLI 证据不保存环境变量值', Array.isArray(data.env_keys) && !('env' in data));
  }
  const taskData = await readFile(path.join(tempDir, 'data/tasks.json'), 'utf8');
  record('CLI 产物文件内容', taskData.includes('write-acceptance-report') && taskData.includes('"done": true'));
  const md = await readFile(path.join(runDir, 'report.md'), 'utf8');
  record('CLI Markdown 适配器声明', md.includes('适配器：CLI 命令适配器（cli）· 成熟度：稳定（stable）· 判定可靠性：中'));
  record('CLI Markdown 执行证据', md.includes('#### CLI 执行序列')
    && md.includes('scenes/task-lifecycle/execs/05-done-again.json')
    && md.includes('截图基线与像素差异：不适用'));
  record('CLI Markdown 摘要', md.includes('- CLI 执行：6 次（失败 0）')
    && md.includes('- 协议/指标检查：协议 3（失败 0）/ 指标 2（失败 0）'));
  const html = await readFile(path.join(runDir, 'report.html'), 'utf8');
  record('CLI HTML 适配器与执行表', html.includes('CLI 命令适配器')
    && html.includes('CLI 执行序列')
    && html.includes('05-done-again.json')
    && html.includes('不适用'));
  record('CLI 控制台摘要', output.includes('适配器：CLI 命令适配器（cli）')
    && output.includes('CLI 执行：6 次（失败 0）')
    && output.includes('执行产物：'), tail(output, 400));
}

async function scenarioCliBug() {
  const config = await demoConfig('examples/cli-demo/eyeguard.bug.yaml', 'adapters-cli-bug', 'cli-bug.yaml');
  const run = await runConfig('adapters-cli-bug', config);
  if (!recordBasics('CLI bug', run, { exit: 2, verdict: 'blocked' })) return;
  const { result, runDir, output } = run;
  const scene = sceneOf(run, 'false-success');
  const falseSuccess = scene?.checks?.find((check) => check.description === '命令自报创建成功');
  const persistence = scene?.checks?.find((check) => check.description === '任务文件应发生变化（实际未落盘）');
  record('CLI bug 假成功仍通过', falseSuccess?.status === 'pass', String(falseSuccess?.status));
  record('CLI bug 落盘检查阻断', persistence?.status === 'fail', String(persistence?.status));
  record('CLI bug 摘要', result.summary.cliExecs === 2
    && result.summary.protocolFailures === 1
    && result.summary.deterministicFailures === 1, JSON.stringify({
    execs: result.summary.cliExecs,
    protocol: result.summary.protocolFailures,
    deterministic: result.summary.deterministicFailures,
  }));
  const artifact = path.join(runDir, 'scenes/false-success/execs/02-add.json');
  if (await exists(artifact)) {
    const data = await readJson(artifact);
    record('CLI bug 证据显示假成功', String(data.stdout).includes('created task')
      && data.changed_files.length === 0 && data.exit_code === 0, JSON.stringify({
      stdout: String(data.stdout).trim(), changed: data.changed_files,
    }));
  } else {
    record('CLI bug 证据显示假成功', false, '执行证据缺失');
  }
  record('CLI bug 控制台摘要', output.includes('结论：阻断') && output.includes('问题：1 项'),
    tail(output, 300));
}

async function scenarioCliTemplatesPass() {
  const config = await demoConfig('examples/cli-demo/eyeguard.templates.yaml', 'adapters-cli-templates', 'cli-templates.yaml');
  const run = await runConfig('adapters-cli-templates', config);
  if (!recordBasics('CLI 模板通过', run, { exit: 0, verdict: 'pass' })) return;
  const { result } = run;
  record('CLI 模板摘要计数', result.scenes?.length === 1
    && result.scenes.every((scene) => scene.verdict === 'pass')
    && result.summary.protocolChecks === 1
    && result.summary.protocolFailures === 0
    && result.summary.deterministicFailures === 0
    && result.summary.cliExecs === 3
    && result.summary.unknown === 0, JSON.stringify({
    scenes: result.scenes?.length,
    execs: result.summary.cliExecs,
    unknown: result.summary.unknown,
  }));
  const scene = sceneOf(run, 'task-state-machine');
  const stateCheck = scene?.checks?.find((check) => check.id === 'tpl-1-statemachine');
  record('CLI 状态机模板', stateCheck?.status === 'pass'
    && stateCheck?.source === 'template'
    && String(stateCheck?.detail).includes('empty → open → complete'), JSON.stringify(stateCheck ?? null));
  record('CLI 状态机观测来源', (scene?.executions ?? []).map((item) => item.name).join(',') === 'reset-state,add-state,done-state',
    (scene?.executions ?? []).map((item) => item.name).join(','));
}

async function scenarioCliTemplatesBug() {
  const config = await demoConfig('examples/cli-demo/eyeguard.templates.bug.yaml', 'adapters-cli-templates-bug', 'cli-templates-bug.yaml');
  const run = await runConfig('adapters-cli-templates-bug', config);
  if (!recordBasics('CLI 模板 bug', run, { exit: 2, verdict: 'blocked' })) return;
  const { result } = run;
  record('CLI 模板 bug 摘要', result.summary.cliExecs === 3
    && result.summary.protocolFailures === 1
    && result.summary.deterministicFailures === 1, JSON.stringify({
    execs: result.summary.cliExecs,
    protocol: result.summary.protocolFailures,
  }));
  const stateCheck = sceneOf(run, 'false-state')?.checks?.find((check) => check.id === 'tpl-1-statemachine');
  record('CLI 状态机模板阻断', stateCheck?.status === 'fail'
    && String(stateCheck?.detail).includes('出现 2 条非法状态转移'), JSON.stringify(stateCheck ?? null));
  record('CLI 模板 bug 结论原因', result.reasons.some((reason) => reason.includes('协议/指标/确定性检查失败')),
    result.reasons.join('；'));
}

async function scenarioCliManual() {
  const config = await demoConfig('examples/cli-demo/eyeguard.review.yaml', 'adapters-cli-manual', 'cli-manual.yaml');
  const run = await runConfig('adapters-cli-manual', config);
  if (!recordBasics('CLI 人工项', run, { exit: 0, verdict: 'pass' })) return;
  const { result, runDir } = run;
  record('CLI 人工项计数', result.summary.manualChecks === 1
    && result.summary.cliExecs === 3, JSON.stringify({
    manual: result.summary.manualChecks, execs: result.summary.cliExecs,
  }));
  const manual = sceneOf(run, 'list-format')?.checks?.find((check) => check.status === 'manual');
  record('CLI 人工项单列', manual?.type === 'subjective'
    && manual?.description === '人工确认列表输出文案是否清晰', JSON.stringify(manual ?? null));
  const md = await readFile(path.join(runDir, 'report.md'), 'utf8');
  record('CLI 人工项报告', md.includes('待人工主观项：1') && md.includes('人工确认列表输出文案是否清晰'));
}

async function scenarioCliTimeout() {
  await writeConfig('sleep.mjs', 'setTimeout(() => {}, 5000);\n');
  const config = await writeConfig('cli-timeout.yaml', `project: adapters-cli-timeout
type: cli
cli:
  cwd: .
  timeout_ms: 1500
  watch_files: []
gate:
  allow_unknown: false
  require_all_checks_compiled: true
scenes:
  - name: hang
    actions:
      - exec:
          name: hang
          command: node sleep.mjs
    checks:
      - type: deterministic
        expr: "exitCode === 0"
        description: "命令应在超时前结束"
`);
  const run = await runConfig('adapters-cli-timeout', config, 120000);
  if (!recordBasics('CLI 超时', run, { exit: 2, verdict: 'blocked' })) return;
  const { result, runDir } = run;
  const scene = sceneOf(run, 'hang');
  record('CLI 超时动作失败', scene?.actions?.[0]?.ok === false
    && String(scene?.actions?.[0]?.error).includes('超时'), JSON.stringify(scene?.actions?.[0] ?? null));
  record('CLI 超时摘要', result.summary.cliExecs === 1
    && result.summary.cliFailures === 1, JSON.stringify({
    execs: result.summary.cliExecs, failures: result.summary.cliFailures,
  }));
  const artifact = path.join(runDir, 'scenes/hang/execs/01-hang.json');
  if (await exists(artifact)) {
    const data = await readJson(artifact);
    record('CLI 超时证据', data.timed_out === true
      && typeof data.error === 'string'
      && data.error.includes('超时')
      && data.duration_ms >= 1400, JSON.stringify({
      timed_out: data.timed_out, duration: data.duration_ms,
    }));
  } else {
    record('CLI 超时证据', false, '执行证据缺失');
  }
}

async function scenarioConfigErrors() {
  const baseApi = `project: invalid-adapters
type: api
base_url: http://127.0.0.1:${apiPort}
gate:
  allow_unknown: false
  require_all_checks_compiled: true
scenes:
  - name: sample
    actions:
      - request: /health
    checks:
      - type: deterministic
        expr: "status === 200"
        description: "接口可用"
`;
  const baseCli = `project: invalid-adapters
type: cli
gate:
  allow_unknown: false
  require_all_checks_compiled: true
scenes:
  - name: sample
    actions:
      - exec: node -e "process.exit(0)"
    checks:
      - type: deterministic
        expr: "exitCode === 0"
        description: "命令成功"
`;
  const cases = [
    {
      name: 'web-request',
      yaml: baseApi.replace('type: api', 'type: web'),
      expect: '仅 api 适配器支持',
    },
    {
      name: 'api-goto',
      yaml: baseApi.replace('      - request: /health', '      - goto: /'),
      expect: '不属于 api 适配器',
    },
    {
      name: 'api-vision-check',
      yaml: baseApi.replace('      - type: deterministic\n        expr: "status === 200"\n        description: "接口可用"', '      - type: vision\n        text: "按钮可见"'),
      expect: 'api 适配器不支持',
    },
    {
      name: 'api-no-base',
      yaml: baseApi.replace(`base_url: http://127.0.0.1:${apiPort}\n`, ''),
      expect: '请配置 base_url 或 api.base_url',
    },
    {
      name: 'api-body-json',
      yaml: baseApi.replace('      - request: /health', '      - request:\n          url: /health\n          body: raw\n          json: { a: 1 }'),
      expect: '只能二选一',
    },
    {
      name: 'api-bad-method',
      yaml: baseApi.replace('      - request: /health', '      - request:\n          method: TRACE\n          url: /health'),
      expect: 'request.method 不支持 TRACE',
    },
    {
      name: 'api-vision-enabled',
      yaml: `${baseApi}vision:\n  enabled: true\n  providers: []\n`,
      expect: 'vision 不支持当前适配器',
    },
    {
      name: 'api-timeout-range',
      yaml: baseApi.replace('type: api\n', 'type: api\napi:\n  timeout_ms: 50\n'),
      expect: 'api.timeout_ms 必须是 100~300000',
    },
    {
      name: 'api-missing-expr',
      yaml: baseApi.replace('        expr: "status === 200"\n        description: "接口可用"', '        text: "接口可用"'),
      expect: '必须提供 expr 表达式',
    },
    {
      name: 'cli-base-url',
      yaml: baseCli.replace('type: cli\n', `type: cli\nbase_url: http://127.0.0.1:${apiPort}\n`),
      expect: '不使用 base_url',
    },
    {
      name: 'cli-start-command',
      yaml: baseCli.replace('type: cli\n', 'type: cli\nstart_command: node server.mjs\n'),
      expect: '不支持 start_command',
    },
    {
      name: 'cli-game-probe',
      yaml: `${baseCli}game:\n  probe_checks:\n    - "player.visible === true"\n`,
      expect: 'game.probe_checks 仅 web / game2d / game3d 适配器支持',
    },
    {
      name: 'cli-watch-too-many',
      yaml: baseCli.replace('type: cli\n', `type: cli\ncli:\n  watch_files:\n${Array.from({ length: 21 }, (_, index) => `    - data/f${index}.json`).join('\n')}\n`),
      expect: 'cli.watch_files 最多 20 项',
    },
    {
      name: 'web-template-rejected',
      yaml: baseApi.replace('type: api', 'type: web').replace(
        '    checks:',
        '    templates:\n      - kind: contract\n        spec: openapi.yaml\n    checks:',
      ),
      expect: '仅 api / cli 适配器支持',
    },
    {
      name: 'cli-template-contract',
      yaml: baseCli.replace(
        '    checks:',
        '    templates:\n      - kind: contract\n        spec: openapi.yaml\n    checks:',
      ),
      expect: '不支持 cli 适配器',
    },
    {
      name: 'api-template-unknown-kind',
      yaml: baseApi.replace('    checks:', '    templates:\n      - kind: machine\n    checks:'),
      expect: 'kind 不支持：machine',
    },
    {
      name: 'api-template-sum-conflict',
      yaml: baseApi.replace(
        '    checks:',
        '    templates:\n      - kind: sum_conservation\n        array_path: items\n        field_path: amount\n        total_path: total\n        expected: 1\n    checks:',
      ),
      expect: '必须且只能提供 total_path 或 expected 之一',
    },
    {
      name: 'api-template-state-stdout',
      yaml: baseApi.replace(
        '    checks:',
        '    templates:\n      - kind: state_machine\n        state_path: status\n        source: stdout\n        transitions:\n          - [a, b]\n    checks:',
      ),
      expect: '只能是 body',
    },
    {
      name: 'web-metamorphic',
      yaml: baseApi.replace('type: api', 'type: web').replace(
        '    checks:',
        '    templates:\n      - kind: metamorphic\n        relations:\n          - type: order_independence\n            requests:\n              - url: /a\n              - url: /b\n            state:\n              url: /state\n    checks:',
      ),
      expect: '仅 api / cli 适配器支持',
    },
    {
      name: 'cli-metamorphic',
      yaml: baseCli.replace(
        '    checks:',
        '    templates:\n      - kind: metamorphic\n        relations:\n          - type: scale_invariance\n            requests:\n              - url: /a\n            scales: [1, 2]\n            state:\n              url: /state\n    checks:',
      ),
      expect: '不支持 cli 适配器',
    },
    {
      name: 'api-metamorphic-empty',
      yaml: baseApi.replace(
        '    checks:',
        '    templates:\n      - kind: metamorphic\n        relations: []\n    checks:',
      ),
      expect: 'relations 必须是非空数组',
    },
    {
      name: 'api-metamorphic-type',
      yaml: baseApi.replace(
        '    checks:',
        '    templates:\n      - kind: metamorphic\n        relations:\n          - type: commutative\n    checks:',
      ),
      expect: 'type 不支持：commutative',
    },
    {
      name: 'api-metamorphic-order-single',
      yaml: baseApi.replace(
        '    checks:',
        '    templates:\n      - kind: metamorphic\n        relations:\n          - type: order_independence\n            requests:\n              - url: /a\n            state:\n              url: /state\n    checks:',
      ),
      expect: '2~20 个请求',
    },
    {
      name: 'api-metamorphic-scales-equal',
      yaml: baseApi.replace(
        '    checks:',
        '    templates:\n      - kind: metamorphic\n        relations:\n          - type: scale_invariance\n            requests:\n              - url: /a\n            scales: [2, 2]\n            state:\n              url: /state\n    checks:',
      ),
      expect: '两个规模值必须不同',
    },
    {
      name: 'api-metamorphic-consume-body',
      yaml: baseApi.replace(
        '    checks:',
        '    templates:\n      - kind: metamorphic\n        relations:\n          - type: round_trip\n            produce:\n              url: /state\n            consume:\n              method: PUT\n              url: /state\n              json: { a: 1 }\n    checks:',
      ),
      expect: '不能自带 json 或 body',
    },
  ];
  for (const item of cases) {
    const file = await writeConfig(`invalid-${item.name}.yaml`, item.yaml);
    const proc = runCli(['list', '--config', file], 60000);
    record(`配置拒绝 ${item.name}`, proc.status === 2
      && String(proc.stderr).includes(item.expect), tail(proc.stderr, 200));
  }
}

async function scenarioShippedDemos() {
  const configs = [
    'examples/api-demo/eyeguard.yaml',
    'examples/api-demo/eyeguard.bug.yaml',
    'examples/api-demo/eyeguard.review.yaml',
    'examples/api-demo/eyeguard.templates.yaml',
    'examples/api-demo/eyeguard.templates.bug.yaml',
    'examples/api-demo/eyeguard.templates.unknown.yaml',
    'examples/api-demo/eyeguard.metamorphic.yaml',
    'examples/api-demo/eyeguard.metamorphic.bug.yaml',
    'examples/api-demo/eyeguard.metamorphic.unknown.yaml',
    'examples/api-demo/eyeguard.proto.yaml',
    'examples/api-demo/eyeguard.proto.bug.yaml',
    'examples/cli-demo/eyeguard.yaml',
    'examples/cli-demo/eyeguard.bug.yaml',
    'examples/cli-demo/eyeguard.review.yaml',
    'examples/cli-demo/eyeguard.templates.yaml',
    'examples/cli-demo/eyeguard.templates.bug.yaml',
  ];
  for (const config of configs) {
    const proc = runCli(['list', '--config', config], 60000);
    record(`演示配置可加载 ${config.split('/')[1]}/${path.basename(config)}`, proc.status === 0,
      tail(proc.stderr, 200));
  }
}

async function scenarioMcp() {
  const config = await demoConfig('examples/api-demo/eyeguard.yaml', 'adapters-api-mcp', 'api-mcp.yaml', true);
  const before = new Set(await listRunNames());
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [cli, 'mcp', '--config', config],
    cwd: root,
    env: { ...process.env },
    stderr: 'pipe',
  });
  const client = new Client({ name: 'eyeguard-acceptance-adapters', version: '1.0.0' });
  try {
    await Promise.race([
      client.connect(transport),
      sleep(30000).then(() => { throw new Error('MCP 连接超时'); }),
    ]);
    const tools = await client.listTools();
    const names = tools.tools.map((tool) => tool.name).sort();
    record('MCP 工具清单', names.join(',') === EXPECTED_MCP_TOOLS.join(','),
      names.join(','));

    const adaptersResponse = await client.callTool({ name: 'list_adapters', arguments: {} });
    const adapters = JSON.parse(adaptersResponse.content?.[0]?.text ?? '{}').adapters ?? [];
    record('MCP list_adapters 清单', adapters.length === 9
      && adapters.filter((adapter) => adapter.status === 'available').map((adapter) => adapter.id).join(',')
        === 'web,api,cli,game2d,desktop,game3d,library,embedded,perf',
    `${adapters.length} 个`);
    const apiAdapter = adapters.find((adapter) => adapter.id === 'api');
    record('MCP list_adapters 声明', apiAdapter?.reliability === 'high'
      && (apiAdapter?.reliability_notes ?? []).length >= 2
      && (apiAdapter?.human_in_loop ?? []).length >= 2
      && (apiAdapter?.capabilities ?? []).length >= 3, JSON.stringify(apiAdapter?.reliability));

    const response = await client.callTool(
      { name: 'run_check', arguments: { scene: 'catalog' } },
      undefined,
      { timeout: 600000 },
    );
    const payload = JSON.parse(response.content?.[0]?.text ?? '{}');
    record('MCP run_check 结论', payload.verdict === 'pass', String(payload.verdict));
    record('MCP run_check 适配器', payload.type === 'api'
      && payload.adapter?.id === 'api'
      && payload.adapter?.reliability === 'high', JSON.stringify(payload.adapter));
    record('MCP run_check 协议计数', payload.summary?.protocol_checks === 1
      && payload.summary?.protocol_failures === 0
      && payload.summary?.metric_checks === 1
      && payload.summary?.api_requests === 2, JSON.stringify(payload.summary));
    const evidence = payload.evidence?.[0];
    record('MCP 请求证据', evidence?.requests?.length === 2
      && evidence.requests[0].name === 'health'
      && evidence.requests[0].status === 200
      && path.isAbsolute(evidence.requests[0].artifact ?? '')
      && evidence.requests[1].name === 'list', JSON.stringify(evidence?.requests ?? null));
    const requestPath = evidence?.requests?.[0]?.artifact
      ?? path.join(tempDir, '.eyeguard', 'runs', payload.run_id, 'scenes/catalog/requests/01-health.json');
    record('MCP 请求产物路径', path.isAbsolute(requestPath) && await exists(requestPath),
      String(requestPath));

    const reportResponse = await client.callTool({
      name: 'get_report',
      arguments: { run_id: payload.run_id },
    });
    const reportPayload = JSON.parse(reportResponse.content?.[0]?.text ?? '{}');
    record('MCP get_report 适配器', reportPayload.type === 'api'
      && reportPayload.adapter?.id === 'api'
      && reportPayload.summary?.api_requests === 2, JSON.stringify(reportPayload.adapter));

    const projects = await client.callTool({ name: 'list_projects', arguments: {} });
    const project = JSON.parse(projects.content?.[0]?.text ?? '{}').projects?.[0] ?? {};
    record('MCP list_projects 适配器', project.type === 'api'
      && project.adapter?.id === 'api'
      && project.adapter?.reliability === 'high'
      && (project.adapter?.human_in_loop ?? []).length >= 2, JSON.stringify(project.adapter));

    const after = await listRunNames();
    record('MCP run_check 产生运行', after.filter((name) => !before.has(name)).length === 1);
  } finally {
    await client.close().catch(() => undefined);
    await sleep(800);
  }
}

async function scenarioCleanup() {
  record(`端口 ${apiPort} 未残留`, (await isPortOpen(apiPort)) === false);
  record(`端口 ${unreachablePort} 未使用`, (await isPortOpen(unreachablePort)) === false);
}

async function main() {
  await rm(tempDir, { recursive: true, force: true });
  await mkdir(tempDir, { recursive: true });
  await cp(path.join(root, 'examples', 'cli-demo', 'tools'), path.join(tempDir, 'tools'), {
    recursive: true,
  });
  if (await isPortOpen(apiPort)) {
    throw new Error(`端口 ${apiPort} 已被占用；请先停止相关服务再跑验收`);
  }

  try {
    await scenarioRegistry();
    await scenarioApiPass();
    await scenarioApiBug();
    await scenarioApiTemplatesPass();
    await scenarioApiTemplatesBug();
    await scenarioApiTemplatesUnknown();
    await scenarioApiTemplatesSwagger();
    await scenarioApiTemplatesSwaggerBug();
    await scenarioApiProtoContract();
    await scenarioApiMetamorphic();
    await scenarioApiReviewAttribution();
    await scenarioApiManual();
    await scenarioApiUncompiledReview();
    await scenarioApiUnreachable();
    await scenarioCliPass();
    await scenarioCliBug();
    await scenarioCliTemplatesPass();
    await scenarioCliTemplatesBug();
    await scenarioCliManual();
    await scenarioCliTimeout();
    await scenarioConfigErrors();
    await scenarioShippedDemos();
    await scenarioMcp();
    await scenarioCleanup();
  } finally {
    await sleep(300);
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
  process.exitCode = 2;
});
