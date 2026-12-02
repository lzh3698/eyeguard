import { spawn, spawnSync } from 'node:child_process';
import { access, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

import { PACKAGE_VERSION } from './lib/package-version.mjs';
const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const cli = path.join(root, 'dist', 'cli', 'index.js');
const mockScript = path.join(root, 'scripts', 'mock-vlm-server.mjs');
const tempDir = path.join(root, '.tmp', 'acceptance-p3i');
const sitePort = 5206;
const mockPort = 5207;
const mockUrl = `http://127.0.0.1:${mockPort}`;

const checks = [];
let failed = 0;
let mockProcess;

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

function tail(text, limit = 900) {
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

async function waitHealth(timeoutMs = 15000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const response = await fetch(`${mockUrl}/health`, { signal: AbortSignal.timeout(1000) });
      if (response.ok) return;
    } catch {
      // 服务还未就绪
    }
    await sleep(200);
  }
  throw new Error('mock VLM 服务启动超时');
}

async function setMode(mode) {
  const response = await fetch(`${mockUrl}/control`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ mode }),
    signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) throw new Error(`切换 mock 模式失败：HTTP ${response.status}`);
}

function providerBlock() {
  return `      provider:
        name: mock-vlm
        kind: openai-compatible
        model: mock-vlm
        base_url: ${mockUrl}/v1
        timeout_ms: 15000
        max_tokens: 400
        temperature: 0
        pricing:
          input_per_million: 1
          output_per_million: 2`;
}

function vlmBlock(maxGoals, provider = true) {
  return `    vlm:
      enabled: true
      goal: "探索场景中的主要区域，优先覆盖尚未访问的导航节点"
      max_goals: ${maxGoals}
${provider ? providerBlock() : ''}`;
}

function sceneBlock(options) {
  const {
    name,
    url = '/',
    steps = 20,
    screenshots = true,
    waitMs = 600,
  } = options;
  return `  - name: ${name}
    actions:
      - goto: ${url.startsWith('/') ? `"${url}"` : url}
      - wait_ms: ${waitMs}
      - traverse:
          mode: vlm
          steps: ${steps}
          screenshots: ${screenshots}
      - probe: final
      - screenshot: final
    checks:
      - type: deterministic
        expr: "document.title.includes('3D')"
        description: "3D 页面已渲染"
      - type: deterministic
        text: "无控制台 error"
      - type: deterministic
        text: "无资源 404"`;
}

function configYaml(options = {}) {
  const {
    project,
    scenes,
    maxGoals = 3,
    provider = true,
    probeExpr,
    engineBlock = probeExpr ? `engine:\n  kind: custom\n  probe_expr: ${JSON.stringify(probeExpr)}` : 'engine:\n  kind: custom',
  } = options;
  return `project: ${project}
type: game3d
base_url: http://127.0.0.1:${sitePort}
start_command: node ../../examples/game3d-site/server.mjs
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
${engineBlock}
game:
  dimension: 3d
  probe_checks:
    - "player.visible === true"
  traversal:
    step_timeout_ms: 5000
    navmesh:
      corridor_width: 1.6
      arrive_radius: 0.3
      fall_threshold: 1.5
    script_paths:
      - name: ring
        nodes: [n0, n1, n2, n3, n4, n5, n0]
${vlmBlock(maxGoals, provider)}
gate:
  allow_unknown: false
  require_all_checks_compiled: true
  coverage: {}
vision:
  enabled: false
  providers: []
critic:
  enabled: false
scenes:
${scenes}
`;
}

async function writeConfig(name, yaml) {
  await mkdir(tempDir, { recursive: true });
  const file = path.join(tempDir, name);
  await writeFile(file, yaml, 'utf8');
  return file;
}

async function listRunDirs() {
  const runsDir = path.join(tempDir, '.eyeguard', 'runs');
  if (!(await exists(runsDir))) return [];
  const entries = await readdir(runsDir, { withFileTypes: true });
  return entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name);
}

async function runConfig(label, config, timeout = 300000) {
  const before = new Set(await listRunDirs());
  const proc = runCli(['run', label, '--config', config], timeout);
  const after = await listRunDirs();
  const created = after.filter((name) => !before.has(name));
  if (created.length !== 1) {
    record(`${label} 运行目录`, false, `新增 ${created.length} 个；stderr=${tail(proc.stderr)}`);
    return null;
  }
  const runDir = path.join(tempDir, '.eyeguard', 'runs', created[0]);
  const result = JSON.parse(await readFile(path.join(runDir, 'result.json'), 'utf8'));
  return {
    runId: created[0],
    runDir,
    result,
    proc,
    output: `${proc.stdout ?? ''}\n${proc.stderr ?? ''}`,
  };
}

function sceneOf(run, name) {
  return (run?.result.scenes ?? []).find((scene) => scene.name === name);
}

function recordBasics(label, run, expected) {
  if (!run) return false;
  record(`${label} 退出码`, run.proc.status === expected.exit, `实际 ${run.proc.status}`);
  record(`${label} 总结论`, run.result.verdict === expected.verdict, run.result.verdict);
  record(`${label} schema`, run.result.schemaVersion === 'eyeguard.p2-adapters/10',
    String(run.result.schemaVersion));
  record(`${label} 适配器`, run.result.type === 'game3d' && run.result.adapter?.id === 'game3d',
    `${run.result.type}/${run.result.adapter?.id}`);
  return true;
}

const SUCCESS_SCENE = sceneBlock({ name: 'vlm-explore', steps: 20 });

async function scenarioSuccess() {
  await setMode('success');
  const config = await writeConfig('success.yaml', configYaml({
    project: 'p3i-success',
    maxGoals: 4,
    scenes: SUCCESS_SCENE,
  }));
  const run = await runConfig('p3i-success', config);
  if (!recordBasics('success', run, { exit: 0, verdict: 'pass' })) return null;
  const { result, runDir, output } = run;

  const scene = sceneOf(run, 'vlm-explore');
  const traversal = scene?.traversals?.[0];
  record('VLM 游历存在', scene?.traversals?.length === 1, String(scene?.traversals?.length));
  record('VLM 游历完成', traversal?.dimension === '3d'
    && traversal?.mode === 'vlm'
    && traversal?.status === 'completed',
  `${traversal?.dimension}/${traversal?.mode}/${traversal?.status}`);
  record('VLM 无问题', (traversal?.findings ?? []).length === 0,
    JSON.stringify(traversal?.findings ?? []));
  record('VLM 行走轨迹', traversal?.steps.length === 5
    && traversal?.visited === 5
    && Math.abs((traversal?.coverage ?? 0) - 5 / 6) < 0.001,
  `${traversal?.steps.length}/${traversal?.visited}/${traversal?.coverage}`);
  record('VLM 导航网格统计', traversal?.navmesh?.nodes === 6 && traversal?.navmesh?.edges === 7,
    JSON.stringify(traversal?.navmesh));

  const vlm = traversal?.vlm;
  record('VLM 决策序列', vlm?.decisions.length === 4
    && vlm.decisions[0]?.target === 'n2'
    && vlm.decisions[0]?.route?.join('>') === 'n0>n2'
    && vlm.decisions[0]?.hops === 1
    && vlm.decisions[1]?.target === 'n4'
    && vlm.decisions[1]?.route?.join('>') === 'n2>n3>n4'
    && vlm.decisions[1]?.hops === 2
    && vlm.decisions[2]?.target === 'n0'
    && vlm.decisions[2]?.route?.join('>') === 'n4>n5>n0'
    && vlm.decisions[2]?.hops === 2
    && vlm.decisions[3]?.done === true
    && vlm.decisions[3]?.ok === true,
  JSON.stringify((vlm?.decisions ?? []).map((item) => `${item.target ?? 'done'}:${item.route?.join('>') ?? '-'}:${item.ok}`)));
  record('VLM 决策元数据', vlm?.stopReason === 'done'
    && vlm?.calls === 4
    && vlm?.errors === 0
    && vlm?.inputTokens === 4800
    && vlm?.outputTokens === 160
    && typeof vlm?.costUsd === 'number'
    && Math.abs(vlm.costUsd - 0.00512) < 1e-9,
  JSON.stringify(vlm ? {
    stop: vlm.stopReason,
    calls: vlm.calls,
    errors: vlm.errors,
    tokens: [vlm.inputTokens, vlm.outputTokens],
    cost: vlm.costUsd,
  } : null));
  record('VLM 摘要计数', result.summary.traversalVlmDecisions === 4
    && result.summary.traversalVlmCalls === 4
    && result.summary.traversalVlmErrors === 0
    && Math.abs((result.summary.traversalVlmCostUsd ?? 0) - 0.00512) < 1e-9
    && result.summary.traversalSteps === 5
    && result.summary.traversalFindings === 0,
  JSON.stringify({
    decisions: result.summary.traversalVlmDecisions,
    calls: result.summary.traversalVlmCalls,
    errors: result.summary.traversalVlmErrors,
    cost: result.summary.traversalVlmCostUsd,
    steps: result.summary.traversalSteps,
  }));

  record('动作描述 VLM', (scene?.actions ?? []).some(
    (action) => action.action.includes('3D VLM 目标驱动游历') && action.ok,
  ), (scene?.actions ?? []).map((action) => action.action).join(' | '));
  record('控制台 VLM 摘要', output.includes('VLM 游历：4 次决策')
    && output.includes('模型调用 4（失败 0）')
    && output.includes('3D 游历：5 步'), tail(output, 600));

  record('产物清单', (result.artifacts.traversals ?? []).includes('scenes/vlm-explore/traverse-1.json'),
    JSON.stringify(result.artifacts.traversals));
  const artifactAbs = path.join(runDir, traversal?.artifact ?? 'missing');
  record('游历产物落盘', await exists(artifactAbs) && await fileSize(artifactAbs) > 800,
    `${await fileSize(artifactAbs)} 字节`);
  if (await exists(artifactAbs)) {
    const data = JSON.parse(await readFile(artifactAbs, 'utf8'));
    record('产物 VLM 结构', data.schema_version === 'eyeguard.traverse/2'
      && data.mode === 'vlm'
      && data.vlm?.goal?.includes('探索场景')
      && data.vlm?.provider === 'mock-vlm'
      && data.vlm?.max_goals === 4
      && data.vlm?.stop_reason === 'done'
      && data.vlm?.calls === 4
      && data.vlm?.decisions?.length === 4
      && data.vlm?.decisions?.[0]?.target === 'n2'
      && data.vlm?.decisions?.[3]?.done === true
      && data.vlm?.input_tokens === 4800
      && Math.abs((data.vlm?.cost_usd ?? 0) - 0.00512) < 1e-9,
    JSON.stringify({
      schema: data.schema_version,
      mode: data.mode,
      stop: data.vlm?.stop_reason,
      decisions: data.vlm?.decisions?.length,
    }));
  }

  const evidence = path.join(runDir, 'scenes', 'vlm-explore', 'traverse', 'vlm-goal-01.png');
  record('VLM 决策截图', await fileSize(evidence) > 1000, `${await fileSize(evidence)} 字节`);
  const evidenceDone = path.join(runDir, 'scenes', 'vlm-explore', 'traverse', 'vlm-goal-04.png');
  record('VLM 完成截图', await fileSize(evidenceDone) > 1000, `${await fileSize(evidenceDone)} 字节`);

  const md = await readFile(path.join(runDir, 'report.md'), 'utf8');
  record('Markdown VLM 章节', md.includes('3D VLM 目标驱动游历')
    && md.includes('VLM 决策：目标「探索场景中的主要区域')
    && md.includes('决策 1：目标 n2')
    && md.includes('决策 4：结束探索')
    && md.includes('- VLM 游历决策：4 次')
    && md.includes('模型调用 4（失败 0）'), tail(md, 700));
  const html = await readFile(path.join(runDir, 'report.html'), 'utf8');
  record('HTML VLM 章节', html.includes('VLM 目标驱动游历')
    && html.includes('VLM 决策')
    && html.includes('结束探索')
    && html.includes('vlm-goal-01.png'));

  const probe = scene?.probes?.find((item) => item.name === 'final');
  record('VLM 末态探针', probe?.status === 'sampled'
    && (probe?.keys ?? []).includes('navmesh')
    && (probe?.keys ?? []).includes('player'), JSON.stringify(probe?.keys));
  return { run, config };
}

async function scenarioInvalid() {
  await setMode('invalid');
  const config = await writeConfig('invalid-target.yaml', configYaml({
    project: 'p3i-invalid',
    maxGoals: 2,
    scenes: sceneBlock({ name: 'vlm-invalid', steps: 10 }),
  }));
  const run = await runConfig('p3i-invalid', config);
  if (!recordBasics('invalid', run, { exit: 1, verdict: 'needs_review' })) return;
  const traversal = sceneOf(run, 'vlm-invalid')?.traversals?.[0];
  const finding = traversal?.findings?.[0];
  record('无效目标判定', traversal?.status === 'failed'
    && finding?.kind === 'vlm_error'
    && finding?.severity === 'medium'
    && String(finding?.description).includes('n99'),
  JSON.stringify(finding ?? null));
  record('无效目标重试', traversal?.vlm?.calls === 2
    && traversal?.vlm?.errors === 1
    && traversal?.vlm?.stopReason === 'error'
    && traversal?.vlm?.decisions?.[0]?.attempts === 2
    && String(traversal?.vlm?.decisions?.[0]?.error).includes('不在导航网格'),
  JSON.stringify(traversal?.vlm ? {
    calls: traversal.vlm.calls,
    errors: traversal.vlm.errors,
    stop: traversal.vlm.stopReason,
    decision: traversal.vlm.decisions[0],
  } : null));
  record('无效目标未移动', traversal?.steps.length === 0 && traversal?.visited === 1,
    `${traversal?.steps.length}/${traversal?.visited}`);
}

async function scenarioError() {
  await setMode('error');
  const config = await writeConfig('upstream-error.yaml', configYaml({
    project: 'p3i-error',
    maxGoals: 2,
    scenes: sceneBlock({ name: 'vlm-error', steps: 10 }),
  }));
  const run = await runConfig('p3i-error', config);
  if (!recordBasics('error', run, { exit: 1, verdict: 'needs_review' })) return;
  const traversal = sceneOf(run, 'vlm-error')?.traversals?.[0];
  const finding = traversal?.findings?.[0];
  record('模型错误判定', traversal?.status === 'failed'
    && finding?.kind === 'vlm_error'
    && finding?.severity === 'medium'
    && String(finding?.description).includes('HTTP 500'),
  JSON.stringify(finding ?? null));
  record('模型错误用量', traversal?.vlm?.calls === 1
    && traversal?.vlm?.errors === 1
    && traversal?.vlm?.inputTokens === 0
    && traversal?.vlm?.costUsd === undefined,
  JSON.stringify(traversal?.vlm ? {
    calls: traversal.vlm.calls,
    input: traversal.vlm.inputTokens,
    cost: traversal.vlm.costUsd ?? null,
  } : null));
}

async function scenarioRetry() {
  await setMode('retry-pass');
  const config = await writeConfig('retry-pass.yaml', configYaml({
    project: 'p3i-retry',
    maxGoals: 1,
    scenes: sceneBlock({ name: 'vlm-retry', steps: 5, screenshots: false }),
  }));
  const run = await runConfig('p3i-retry', config);
  if (!recordBasics('retry', run, { exit: 0, verdict: 'pass' })) return;
  const traversal = sceneOf(run, 'vlm-retry')?.traversals?.[0];
  const vlm = traversal?.vlm;
  record('解析重试成功', traversal?.status === 'completed'
    && vlm?.calls === 2
    && vlm?.errors === 0
    && vlm?.decisions.length === 1
    && vlm.decisions[0]?.target === 'n2'
    && vlm.decisions[0]?.attempts === 2
    && vlm.decisions[0]?.ok === true,
  JSON.stringify(vlm ? {
    status: traversal?.status,
    calls: vlm.calls,
    errors: vlm.errors,
    decision: vlm.decisions[0],
  } : null));
  record('解析重试用量', vlm?.inputTokens === 2400
    && vlm?.outputTokens === 80
    && typeof vlm?.costUsd === 'number'
    && Math.abs(vlm.costUsd - 0.00256) < 1e-9
    && vlm?.stopReason === 'max_goals',
  JSON.stringify({
    tokens: [vlm?.inputTokens, vlm?.outputTokens],
    cost: vlm?.costUsd,
    stop: vlm?.stopReason,
  }));
}

async function scenarioWall() {
  await setMode('wall');
  const config = await writeConfig('wall.yaml', configYaml({
    project: 'p3i-wall',
    maxGoals: 1,
    scenes: sceneBlock({ name: 'vlm-wall', url: '/?bug=navmesh-wall', steps: 5 }),
  }));
  const run = await runConfig('p3i-wall', config);
  if (!recordBasics('wall', run, { exit: 2, verdict: 'blocked' })) return;
  const traversal = sceneOf(run, 'vlm-wall')?.traversals?.[0];
  const finding = traversal?.findings?.[0];
  record('VLM 行走失败判定', traversal?.status === 'failed'
    && finding?.kind === 'stuck'
    && finding?.severity === 'high'
    && traversal?.steps.length === 2
    && traversal?.steps[0]?.ok === true
    && traversal?.steps[1]?.ok === false,
  JSON.stringify(finding ?? null));
  record('VLM 失败决策记录', traversal?.vlm?.errors === 1
    && traversal?.vlm?.stopReason === 'error'
    && traversal?.vlm?.decisions?.[0]?.target === 'n3'
    && traversal?.vlm?.decisions?.[0]?.ok === false
    && String(traversal?.vlm?.decisions?.[0]?.error).includes('卡住'),
  JSON.stringify(traversal?.vlm?.decisions?.[0] ?? null));
}

async function scenarioUnreachable() {
  await setMode('unreachable');
  const probeExpr = `(() => {
    const p = window.__EYEGUARD_PROBE__;
    if (!p.navmesh.nodes.some((node) => node.id === 'iso')) {
      p.navmesh.nodes.push({ id: 'iso', x: 9, z: 9 });
    }
    return p;
  })()`;
  const config = await writeConfig('unreachable.yaml', configYaml({
    project: 'p3i-unreachable',
    maxGoals: 1,
    probeExpr,
    scenes: sceneBlock({ name: 'vlm-unreachable', steps: 5 }),
  }));
  const run = await runConfig('p3i-unreachable', config);
  if (!recordBasics('unreachable', run, { exit: 1, verdict: 'needs_review' })) return;
  const traversal = sceneOf(run, 'vlm-unreachable')?.traversals?.[0];
  const finding = traversal?.findings?.[0];
  record('不连通目标判定', traversal?.status === 'failed'
    && finding?.kind === 'goal_unreachable'
    && finding?.severity === 'medium'
    && String(finding?.description).includes('iso'),
  JSON.stringify(finding ?? null));
  record('不连通目标拒绝穿越', traversal?.steps.length === 0
    && traversal?.vlm?.decisions?.[0]?.target === 'iso'
    && traversal?.vlm?.decisions?.[0]?.route === null
    && traversal?.vlm?.decisions?.[0]?.ok === false,
  JSON.stringify(traversal?.vlm?.decisions?.[0] ?? null));
}

async function scenarioConfigErrors() {
  const base = (type, gameBlock, extraActions = '') => `project: p3i-invalid-config
type: ${type}
base_url: http://127.0.0.1:${sitePort}
browser: msedge
headless: true
game:
${gameBlock}
scenes:
  - name: home
    actions:
      - goto: /
${extraActions}    checks:
      - type: deterministic
        text: "无控制台 error"
`;
  const provider = `      provider:
        name: mock-vlm
        model: mock-vlm
        base_url: ${mockUrl}/v1`;
  const cases = [
    {
      name: '2d-vlm-block',
      yaml: base('game2d', `  dimension: 2d
  traversal:
    vlm:
      enabled: true
${provider}`),
      expect: 'game.traversal.vlm 仅 3D 游戏支持',
    },
    {
      name: '3d-vlm-no-provider',
      yaml: base('game3d', `  dimension: 3d
  traversal:
    vlm:
      enabled: true`),
      expect: '必须配置 provider',
    },
    {
      name: '3d-vlm-not-enabled',
      yaml: base('game3d', `  dimension: 3d
  traversal:
    navmesh:
      corridor_width: 1.2`, `      - traverse:
          mode: vlm
`),
      expect: '需要设置 game.traversal.vlm.enabled=true',
    },
    {
      name: '3d-vlm-with-path',
      yaml: base('game3d', `  dimension: 3d
  traversal:
    vlm:
      enabled: true
${provider}`, `      - traverse:
          mode: vlm
          path: ring
`),
      expect: '不接受 path',
    },
    {
      name: '2d-traverse-vlm',
      yaml: base('game2d', `  dimension: 2d`, `      - traverse:
          mode: vlm
`),
      expect: 'traverse.mode=vlm 仅 game3d 适配器支持',
    },
    {
      name: '3d-max-goals-zero',
      yaml: base('game3d', `  dimension: 3d
  traversal:
    vlm:
      enabled: true
      max_goals: 0
${provider}`),
      expect: 'max_goals 必须是 1~20 之间的整数',
    },
  ];
  for (const item of cases) {
    const file = await writeConfig(`invalid-${item.name}.yaml`, item.yaml);
    const proc = runCli(['list', '--config', file], 60000);
    record(`配置拒绝 ${item.name}`, proc.status === 2 && String(proc.stderr).includes(item.expect),
      tail(proc.stderr, 260));
  }
}

async function scenarioMcp(successRun, successConfig) {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [cli, 'mcp', '--config', successConfig],
    cwd: root,
    env: { ...process.env },
    stderr: 'pipe',
  });
  const client = new Client({ name: 'eyeguard-acceptance-p3i', version: '1.0.0' });
  try {
    await Promise.race([
      client.connect(transport),
      sleep(30000).then(() => { throw new Error('MCP 连接超时'); }),
    ]);
    const projects = await client.callTool({ name: 'list_projects', arguments: {} });
    const project = JSON.parse(projects.content?.[0]?.text ?? '{}').projects?.[0] ?? {};
    record('MCP VLM 配置', project.game?.traversal?.vlm?.enabled === true
      && project.game?.traversal?.vlm?.goal?.includes('探索场景')
      && project.game?.traversal?.vlm?.max_goals === 4
      && project.game?.traversal?.vlm?.provider?.name === 'mock-vlm'
      && project.game?.traversal?.vlm?.provider?.base_url === `${mockUrl}/v1`,
    JSON.stringify(project.game?.traversal?.vlm ?? null));

    const reportResponse = await client.callTool({
      name: 'get_report',
      arguments: { run_id: successRun.runId },
    });
    const payload = JSON.parse(reportResponse.content?.[0]?.text ?? '{}');
    const detail = (payload.traversals?.details ?? []).find((item) => item.scene === 'vlm-explore');
    record('MCP VLM 游历明细', detail?.mode === 'vlm'
      && detail?.status === 'completed'
      && detail?.vlm?.stop_reason === 'done'
      && detail?.vlm?.calls === 4
      && detail?.vlm?.errors === 0
      && detail?.vlm?.decisions?.length === 4
      && detail?.vlm?.decisions?.[3]?.done === true
      && typeof detail?.vlm?.cost_usd === 'number'
      && path.isAbsolute(detail?.vlm?.decisions?.[0]?.screenshot ?? ''),
    JSON.stringify(detail?.vlm ?? null));
  } finally {
    await client.close().catch(() => undefined);
    await sleep(800);
  }
}

async function main() {
  await rm(tempDir, { recursive: true, force: true });
  await mkdir(tempDir, { recursive: true });
  if (await isPortOpen(sitePort)) {
    throw new Error(`端口 ${sitePort} 已被占用；请先停止 3D 演示服务再跑验收`);
  }
  if (await isPortOpen(mockPort)) {
    throw new Error(`端口 ${mockPort} 已被占用；请先停止 mock VLM 服务再跑验收`);
  }
  mockProcess = spawn(process.execPath, [mockScript], {
    cwd: root,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  mockProcess.stderr.on('data', (chunk) => {
    console.error(`[mock-vlm] ${String(chunk).trim()}`);
  });
  await waitHealth();

  try {
    const version = runCli(['--version'], 30000);
    record('CLI 版本', String(version.stdout).trim() === PACKAGE_VERSION, String(version.stdout).trim());

    const success = await scenarioSuccess();
    await scenarioInvalid();
    await scenarioError();
    await scenarioRetry();
    await scenarioWall();
    await scenarioUnreachable();
    await scenarioConfigErrors();
    if (success) {
      await scenarioMcp(success.run, success.config);
    }
    await sleep(800);
    record('3D 演示服务已停止', (await isPortOpen(sitePort)) === false);
  } finally {
    if (mockProcess && !mockProcess.killed) mockProcess.kill();
    mockProcess = undefined;
    await sleep(500);
    record('mock VLM 服务已停止', (await isPortOpen(mockPort)) === false);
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
  if (mockProcess && !mockProcess.killed) mockProcess.kill();
  process.exitCode = 1;
});
