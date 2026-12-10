// 组合验收矩阵：两两/三三组合的真实执行层。
//
// 覆盖两类组合：
// 1) 小空间全组合：适配器（api/cli/library）× 结果（pass/bug）× 入口（CLI/MCP），
//    共 12 行，全部执行，每行带组合 ID（C-E-001…C-E-012）。
// 2) 高风险三三组合：API + Web + CLI 三通道联合场景（C-T-JOINT-001），
//    验证变量跨三通道贯通、三通道结论与联合检查。
//
// 组合空间与覆盖校验由 dist/coverage/matrix.js 生成/复核；本脚本只负责把每一行
// 映射成真实配置并断言结果，不使用“跳过”或“静默通过”。
import { spawnSync } from 'node:child_process';
import { access, cp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const cli = path.join(root, 'dist', 'cli', 'index.js');
const tempDir = path.join(root, '.tmp', 'acceptance-matrix');
const configDir = path.join(tempDir, 'configs');
const apiDir = path.join(configDir, 'api');
const cliDir = path.join(configDir, 'cli');
const libraryDir = path.join(configDir, 'library');
const jointDir = path.join(configDir, 'joint');
const apiPort = 5204;
const jointPort = 5219;

const matrixModule = await import(pathToFileURL(path.join(root, 'dist', 'coverage', 'matrix.js')).href);
const { generateCoveringArray, verifyCoverage } = matrixModule;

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

async function listRunNames(dir) {
  const runsDir = path.join(dir, '.eyeguard', 'runs');
  if (!(await exists(runsDir))) return [];
  const entries = await readdir(runsDir, { withFileTypes: true });
  return entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name);
}

async function writeConfig(sourceRel, target, project) {
  let yaml = await readFile(path.join(root, sourceRel), 'utf8');
  yaml = yaml.replace(/^project: .*$/m, `project: ${project}`);
  await writeFile(target, yaml, 'utf8');
  return target;
}

async function runConfig(project, configPath) {
  const dir = path.dirname(configPath);
  const before = new Set(await listRunNames(dir));
  const proc = runCli(['run', project, '--config', configPath]);
  const after = await listRunNames(dir);
  const created = after.filter((name) => !before.has(name));
  const output = `${proc.stdout ?? ''}\n${proc.stderr ?? ''}`;
  if (created.length !== 1) {
    return { proc, output, error: `新增运行目录 ${created.length} 个` };
  }
  const runDir = path.join(dir, '.eyeguard', 'runs', created[0]);
  try {
    return {
      proc,
      output,
      runDir,
      result: await readJson(path.join(runDir, 'result.json')),
    };
  } catch (error) {
    return { proc, output, error: String(error.message) };
  }
}

async function runViaMcp(configPath) {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [cli, 'mcp', '--config', configPath],
    cwd: root,
    env: { ...process.env },
    stderr: 'pipe',
  });
  const client = new Client({ name: 'eyeguard-acceptance-matrix', version: '1.0.0' });
  try {
    await Promise.race([
      client.connect(transport),
      sleep(30000).then(() => { throw new Error('MCP 连接超时'); }),
    ]);
    const response = await client.callTool(
      { name: 'run_check', arguments: {} },
      undefined,
      { timeout: 300000 },
    );
    const text = response.content?.[0]?.text;
    if (typeof text !== 'string') throw new Error('MCP run_check 未返回文本');
    return JSON.parse(text);
  } finally {
    await client.close().catch(() => undefined);
    await sleep(400);
  }
}

const ADAPTERS = {
  api: {
    type: 'api',
    pass: { source: 'examples/api-demo/eyeguard.yaml', project: 'matrix-api-pass', file: 'pass.yaml' },
    bug: { source: 'examples/api-demo/eyeguard.bug.yaml', project: 'matrix-api-bug', file: 'bug.yaml' },
    dir: apiDir,
  },
  cli: {
    type: 'cli',
    pass: { source: 'examples/cli-demo/eyeguard.yaml', project: 'matrix-cli-pass', file: 'pass.yaml' },
    bug: { source: 'examples/cli-demo/eyeguard.bug.yaml', project: 'matrix-cli-bug', file: 'bug.yaml' },
    dir: cliDir,
  },
  library: {
    type: 'library',
    pass: { source: 'examples/library-demo/eyeguard.yaml', project: 'matrix-library-pass', file: 'pass.yaml' },
    bug: { source: 'examples/library-demo/eyeguard.bug.yaml', project: 'matrix-library-bug', file: 'bug.yaml' },
    dir: libraryDir,
  },
};

const EXPECTED = {
  pass: { exit: 0, verdict: 'pass' },
  bug: { exit: 2, verdict: 'blocked' },
};

async function prepare() {
  await rm(tempDir, { recursive: true, force: true });
  await mkdir(apiDir, { recursive: true });
  await mkdir(cliDir, { recursive: true });
  await mkdir(libraryDir, { recursive: true });
  await mkdir(jointDir, { recursive: true });

  await cp(path.join(root, 'examples', 'api-demo', 'server.mjs'), path.join(apiDir, 'server.mjs'));
  await cp(path.join(root, 'examples', 'cli-demo', 'tools'), path.join(cliDir, 'tools'), { recursive: true });
  await cp(path.join(root, 'examples', 'library-demo', 'lib.mjs'), path.join(libraryDir, 'lib.mjs'));
  await cp(path.join(root, 'examples', 'library-demo', 'test-runner.mjs'), path.join(libraryDir, 'test-runner.mjs'));
  await cp(path.join(root, 'examples', 'joint-demo', 'server.mjs'), path.join(jointDir, 'server.mjs'));
  await cp(path.join(root, 'examples', 'joint-demo', 'openapi.yaml'), path.join(jointDir, 'openapi.yaml'));
  await cp(path.join(root, 'examples', 'library-demo', 'lib.mjs'), path.join(jointDir, 'lib.mjs'));
  await cp(path.join(root, 'examples', 'library-demo', 'test-runner.mjs'), path.join(jointDir, 'test-runner.mjs'));

  const configs = {};
  for (const [adapter, spec] of Object.entries(ADAPTERS)) {
    configs[adapter] = {};
    for (const variant of ['pass', 'bug']) {
      const entry = spec[variant];
      configs[adapter][variant] = await writeConfig(
        entry.source,
        path.join(spec.dir, entry.file),
        entry.project,
      );
    }
  }
  return configs;
}

async function prepareJointConfig() {
  const fixture = parseYaml(await readFile(path.join(root, 'examples', 'joint-demo', 'eyeguard.yaml'), 'utf8'));
  fixture.project = 'matrix-joint-3ch';
  fixture.start_command = 'node server.mjs';
  fixture.scenes = [];
  fixture.gate.coverage = {};
  fixture.joint = {
    enabled: true,
    scenarios: [{
      name: 'api-web-cli',
      channels: [
        {
          name: 'api',
          type: 'api',
          base_url: `http://127.0.0.1:${jointPort}`,
          scenes: [{
            name: 'm-api-create',
            actions: [{
              request: {
                name: 'create',
                method: 'POST',
                url: '/api/products',
                json: { title: '三通道商品', price: 268 },
              },
            }],
            checks: [{
              type: 'protocol',
              expr: "status === 201 && body.title === '三通道商品' && body.price === 268",
              description: 'API 创建商品成功',
            }],
          }],
          extracts: [
            { name: 'productId', expr: 'body.id' },
            { name: 'productTitle', expr: 'body.title' },
          ],
        },
        {
          name: 'web',
          type: 'web',
          scenes: [{
            name: 'm-web-product',
            actions: [
              { goto: '/product/{{productId}}' },
              { wait_ms: 200 },
              { screenshot: 'm-web-product' },
            ],
            checks: [{
              type: 'deterministic',
              expr: "document.querySelector('#title')?.textContent.trim() === '{{productTitle}}'",
              description: 'Web 页面标题来自 API 提取变量',
            }],
          }],
        },
        {
          name: 'cli',
          type: 'cli',
          scenes: [{
            name: 'm-cli-audit',
            actions: [{
              exec: { name: 'audit', command: "node -e \"console.log('audit-ok')\"" },
            }],
            checks: [{
              type: 'deterministic',
              expr: "exitCode === 0 && stdout.includes('audit-ok')",
              description: 'CLI 审计命令成功',
            }],
          }],
          extracts: [{ name: 'auditOutput', expr: 'stdout.trim()' }],
        },
      ],
      checks: [
        {
          type: 'deterministic',
          expr: "channels.api.verdict === 'pass' && channels.web.verdict === 'pass' && channels.cli.verdict === 'pass'",
          description: 'API/Web/CLI 三通道均通过',
        },
        {
          type: 'deterministic',
          expr: "variables.productId === channels.api.extracted.productId && variables.auditOutput === 'audit-ok'",
          description: '三通道提取变量贯通',
        },
      ],
    }, {
      name: 'api-library',
      channels: [
        {
          name: 'api',
          type: 'api',
          base_url: `http://127.0.0.1:${jointPort}`,
          scenes: [{
            name: 'm-api-create-lib',
            actions: [{
              request: {
                name: 'create',
                method: 'POST',
                url: '/api/products',
                json: { title: '库联合商品', price: 88 },
              },
            }],
            checks: [{
              type: 'protocol',
              expr: "status === 201 && body.title === '库联合商品'",
              description: 'API 创建商品成功',
            }],
          }],
          extracts: [{ name: 'productId', expr: 'body.id' }],
        },
        {
          name: 'library',
          type: 'library',
          library: {
            test_command: 'node test-runner.mjs',
            report_path: 'reports/library-report.json',
            timeout_ms: 60000,
          },
          scenes: [{
            name: 'm-library-suite',
            actions: [{ library_run: { name: 'suite' } }],
            checks: [{
              type: 'protocol',
              expr: 'report.failed === 0',
              description: '库测试失败数为 0',
            }],
          }],
        },
      ],
      checks: [
        {
          type: 'deterministic',
          expr: "channels.api.verdict === 'pass' && channels.library.verdict === 'pass'",
          description: 'API 与库通道均通过',
        },
        {
          type: 'deterministic',
          expr: 'variables.productId === channels.api.extracted.productId',
          description: 'API 变量可被联合检查读取',
        },
      ],
    }],
  };
  const target = path.join(jointDir, 'eyeguard.yaml');
  await writeFile(target, stringifyYaml(fixture), 'utf8');
  return target;
}

async function scenarioRows(configs) {
  const dimensions = [
    { id: 'adapter', values: Object.keys(ADAPTERS) },
    { id: 'variant', values: ['pass', 'bug'] },
    { id: 'entry', values: ['cli', 'mcp'] },
  ];
  const options = { strength: 3, idPrefix: 'C-E' };
  const rows = generateCoveringArray(dimensions, options);
  const report = verifyCoverage(dimensions, rows, options);
  record('C-E-MATRIX 小空间全组合完整', report.missingTuples.length === 0
    && rows.length === 3 * 2 * 2, `${rows.length} 行 / ${report.totalTuples} 元组`);
  record('C-E-MATRIX 无非法行', report.invalidRows === 0);

  const executed = [];
  for (const row of rows) {
    const { adapter, variant, entry } = row.values;
    const label = `${row.id} ${adapter}/${variant}/${entry}`;
    const expected = EXPECTED[variant];
    const config = configs[adapter][variant];
    const project = ADAPTERS[adapter][variant].project;

    if (entry === 'cli') {
      const run = await runConfig(project, config);
      if (!run.result) {
        record(`${label} 运行`, false, run.error ?? tail(run.output));
        executed.push({ id: row.id, values: row.values, ok: false });
        continue;
      }
      const { result } = run;
      record(`${label} 退出码`, run.proc.status === expected.exit, `实际 ${run.proc.status}`);
      record(`${label} 结论`, result.verdict === expected.verdict, String(result.verdict));
      record(`${label} 适配器`, result.type === adapter && result.adapter?.id === adapter,
        JSON.stringify({ type: result.type, adapter: result.adapter?.id }));
      if (variant === 'pass') {
        const types = new Set((result.scenes ?? []).flatMap((scene) => (scene.checks ?? []).map((check) => check.type)));
        record(`${label} 检查类型组合`,
          ['deterministic', 'protocol', 'metric'].every((type) => types.has(type)),
          [...types].join(','));
        record(`${label} 零失败`,
          result.summary.deterministicFailures === 0
          && result.summary.protocolFailures === 0
          && result.summary.metricFailures === 0,
          JSON.stringify({
            deterministic: result.summary.deterministicFailures,
            protocol: result.summary.protocolFailures,
            metric: result.summary.metricFailures,
          }));
      } else {
        const failures = result.summary.deterministicFailures
          + result.summary.protocolFailures
          + result.summary.metricFailures
          + (result.summary.libraryFailures ?? 0);
        record(`${label} 失败被识别`, failures > 0, String(failures));
      }
      executed.push({ id: row.id, values: row.values, ok: result.verdict === expected.verdict });
    } else {
      let payload;
      try {
        payload = await runViaMcp(config);
      } catch (error) {
        record(`${label} MCP 运行`, false, String(error?.message ?? error));
        executed.push({ id: row.id, values: row.values, ok: false });
        continue;
      }
      record(`${label} 结论`, payload.verdict === expected.verdict, String(payload.verdict));
      record(`${label} 适配器`, payload.type === adapter && payload.adapter?.id === adapter,
        JSON.stringify({ type: payload.type, adapter: payload.adapter?.id }));
      record(`${label} 运行 ID`, typeof payload.run_id === 'string' && payload.run_id.length > 0);
      if (variant === 'pass') {
        // MCP 摘要没有 deterministic_checks 计数，只能断言协议/指标检查确实存在；
        // 三类型同时存在由同组合的 CLI 行（C-E-003/007/011）负责证明。
        record(`${label} 检查类型组合`,
          (payload.summary?.protocol_checks ?? 0) > 0
          && (payload.summary?.metric_checks ?? 0) > 0,
          JSON.stringify(payload.summary));
        record(`${label} 零失败`,
          payload.summary?.deterministic_failures === 0
          && payload.summary?.protocol_failures === 0
          && payload.summary?.metric_failures === 0,
          JSON.stringify(payload.summary));
      } else {
        const failures = (payload.summary?.deterministic_failures ?? 0)
          + (payload.summary?.protocol_failures ?? 0)
          + (payload.summary?.metric_failures ?? 0);
        record(`${label} 失败被识别`, failures > 0, String(failures));
      }
      executed.push({ id: row.id, values: row.values, ok: payload.verdict === expected.verdict });
    }
  }
  return { rows, executed, report };
}

async function scenarioJointChannels() {
  const config = await prepareJointConfig();
  const run = await runConfig('matrix-joint-3ch', config);
  if (!run.result) {
    record('C-T-JOINT-001 三通道联合运行', false, run.error ?? tail(run.output));
    return;
  }
  const { result } = run;
  const scenarios = result.joint?.scenarios ?? [];
  const three = scenarios.find((item) => item.name === 'api-web-cli');
  const pair = scenarios.find((item) => item.name === 'api-library');
  const channels = three?.channels ?? [];
  record('C-T-JOINT-001 退出码', run.proc.status === 0, `实际 ${run.proc.status}`);
  record('C-T-JOINT-001 总结论', result.verdict === 'pass', String(result.verdict));
  record('C-T-JOINT-001 场景与通道计数', scenarios.length === 2
    && result.summary.jointChannels === 5,
  JSON.stringify({ scenarios: scenarios.length, channels: result.summary.jointChannels }));
  record('C-T-JOINT-001 三通道', channels.length === 3,
    `${channels.length} 个通道`);
  record('C-T-JOINT-001 通道类型', channels.map((channel) => channel.type).sort().join(',')
    === 'api,cli,web', channels.map((channel) => channel.type).join(','));
  record('C-T-JOINT-001 通道结论', channels.length === 3
    && channels.every((channel) => channel.verdict === 'pass'),
  channels.map((channel) => `${channel.name}:${channel.verdict}`).join(','));
  const apiChannel = channels.find((channel) => channel.name === 'api');
  const apiProductId = (apiChannel?.extracts ?? []).find((item) => item.name === 'productId')?.value;
  const variables = result.joint?.variables?.['api-web-cli'] ?? {};
  record('C-T-JOINT-001 变量贯通',
    variables.productId === apiProductId
    && variables.productTitle === '三通道商品'
    && variables.auditOutput === 'audit-ok',
    JSON.stringify({ variables, apiProductId }));
  record('C-T-JOINT-001 提取计数', result.joint?.extracted === 4
    && result.joint?.extractionFailures === 0,
  JSON.stringify({ extracted: result.joint?.extracted, failures: result.joint?.extractionFailures }));
  record('C-T-JOINT-001 联合检查', (three?.checks ?? []).length === 2
    && (three?.checks ?? []).every((check) => check.status === 'pass'),
  JSON.stringify((three?.checks ?? []).map((check) => check.status)));
  record('C-T-JOINT-001 场景标签', (result.scenes ?? []).filter(
    (scene) => scene.jointScenario === 'api-web-cli',
  ).length === 3 && (result.scenes ?? []).every((scene) => scene.jointChannelType !== undefined),
  (result.scenes ?? []).map((scene) => `${scene.jointChannel}:${scene.jointChannelType}`).join(','));

  const pairChannels = pair?.channels ?? [];
  record('C-P-JOINT-001 两通道', pairChannels.length === 2
    && pairChannels.every((channel) => channel.verdict === 'pass'),
  pairChannels.map((channel) => `${channel.name}:${channel.verdict}`).join(','));
  record('C-P-JOINT-001 通道类型', pairChannels.map((channel) => channel.type).sort().join(',')
    === 'api,library', pairChannels.map((channel) => channel.type).join(','));
  const pairApi = pairChannels.find((channel) => channel.name === 'api');
  const pairProductId = (pairApi?.extracts ?? []).find((item) => item.name === 'productId')?.value;
  const pairVariables = result.joint?.variables?.['api-library'] ?? {};
  record('C-P-JOINT-001 变量贯通', pairVariables.productId === pairProductId,
    JSON.stringify({ variables: pairVariables, apiProductId: pairProductId }));
  record('C-P-JOINT-001 联合检查', (pair?.checks ?? []).length === 2
    && (pair?.checks ?? []).every((check) => check.status === 'pass'),
  JSON.stringify((pair?.checks ?? []).map((check) => check.status)));
  record('C-P-JOINT-001 场景标签', (result.scenes ?? []).filter(
    (scene) => scene.jointScenario === 'api-library',
  ).length === 2);
}

async function main() {
  if (await isPortOpen(apiPort) || await isPortOpen(jointPort)) {
    throw new Error(`端口 ${apiPort}/${jointPort} 已被占用；请先停止相关服务再跑组合矩阵`);
  }
  const configs = await prepare();
  const matrix = await scenarioRows(configs);
  await scenarioJointChannels();
  await sleep(400);

  record('端口释放', (await isPortOpen(apiPort)) === false && (await isPortOpen(jointPort)) === false,
    `api=${await isPortOpen(apiPort)} joint=${await isPortOpen(jointPort)}`);

  await writeFile(path.join(tempDir, 'matrix.json'), `${JSON.stringify({
    generatedAt: new Date().toISOString(),
    rows: matrix.rows,
    executed: matrix.executed,
    coverage: matrix.report,
  }, null, 2)}\n`, 'utf8');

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

main().catch((error) => {
  console.error(`验收脚本异常：${error.stack ?? error.message}`);
  process.exitCode = 2;
});
