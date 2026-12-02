import { spawnSync } from 'node:child_process';
import { access, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

import { PACKAGE_VERSION } from './lib/package-version.mjs';
const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const cli = path.join(root, 'dist', 'cli', 'index.js');
const tempDir = path.join(root, '.tmp', 'acceptance-p2g');
const sitePort = 5206;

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

function navmeshConfigYaml(options = {}) {
  const {
    project,
    scenes,
    scriptPaths = [
      { name: 'ring', nodes: ['n0', 'n1', 'n2', 'n3', 'n4', 'n5', 'n0'] },
      { name: 'shortcut', nodes: ['n0', 'n2', 'n0'] },
      { name: 'wall-block', nodes: ['n2', 'n3'] },
      { name: 'through-hole', nodes: ['n1'] },
    ],
    probeChecks = ['player.visible === true'],
    corridorWidth = 1.2,
    arriveRadius = 0.3,
    fallThreshold = 1.5,
    stepTimeout = 5000,
  } = options;
  const pathLines = scriptPaths.map((item) => `      - name: ${item.name}\n        nodes: [${item.nodes.join(', ')}]`).join('\n');
  const probeLines = probeChecks.map((item) => `    - ${JSON.stringify(item)}`).join('\n');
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
engine:
  kind: custom
  probe_timeout_ms: 4000
game:
  dimension: 3d
  probe_checks:
${probeLines}
  traversal:
    step_timeout_ms: ${stepTimeout}
    navmesh:
      corridor_width: ${corridorWidth}
      arrive_radius: ${arriveRadius}
      fall_threshold: ${fallThreshold}
    script_paths:
${pathLines}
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
${scenes.join('\n')}
`;
}

const commonChecks = `    checks:
      - type: deterministic
        expr: "document.title.includes('3D')"
        description: "3D 页面已渲染"
      - type: deterministic
        text: "无控制台 error"
      - type: deterministic
        text: "无资源 404"`;

function successScenes() {
  return [
    `  - name: random-walk
    actions:
      - goto: /
      - wait_ms: 800
      - traverse:
          steps: 8
          screenshots: true
      - probe: final
      - screenshot: final
${commonChecks}`,
    `  - name: path-ring
    actions:
      - goto: /
      - wait_ms: 500
      - traverse: ring
      - probe: final
      - screenshot: final
${commonChecks}`,
  ];
}

function bugScenes() {
  return [
    `  - name: wall-stuck
    actions:
      - goto: "/?bug=navmesh-wall"
      - wait_ms: 500
      - traverse: wall-block
      - probe: final
      - screenshot: final
${commonChecks}`,
    `  - name: floor-hole
    actions:
      - goto: "/?bug=navmesh-hole"
      - wait_ms: 500
      - traverse: through-hole
      - probe: final
      - screenshot: final
${commonChecks}`,
    `  - name: spawn-off-navmesh
    actions:
      - goto: "/?bug=navmesh-off"
      - wait_ms: 500
      - traverse:
          steps: 3
          screenshots: true
      - probe: final
      - screenshot: final
${commonChecks}`,
  ];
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

async function scenarioSuccess() {
  const config = await writeConfig('success.yaml', navmeshConfigYaml({
    project: 'p2g-success',
    scenes: successScenes(),
  }));
  const run = await runConfig('p2g-success', config);
  if (!recordBasics('success', run, { exit: 0, verdict: 'pass' })) return null;
  const { result, runDir, output } = run;

  const randomScene = sceneOf(run, 'random-walk');
  const randomTraversal = randomScene?.traversals?.[0];
  record('random 游历存在', randomScene?.traversals?.length === 1, String(randomScene?.traversals?.length));
  record('random 游历完成', randomTraversal?.dimension === '3d'
    && randomTraversal?.mode === 'random'
    && randomTraversal?.status === 'completed'
    && randomTraversal?.steps.length === 8, `${randomTraversal?.dimension}/${randomTraversal?.mode}/${randomTraversal?.status}/${randomTraversal?.steps.length}`);
  record('random 无问题', (randomTraversal?.findings ?? []).length === 0,
    JSON.stringify(randomTraversal?.findings ?? []));
  record('random 导航网格统计', randomTraversal?.navmesh?.nodes === 6
    && randomTraversal?.navmesh?.edges === 7, JSON.stringify(randomTraversal?.navmesh));
  record('random 访问与覆盖', (randomTraversal?.visited ?? 0) >= 5
    && (randomTraversal?.visited ?? 0) <= 6
    && Math.abs((randomTraversal?.coverage ?? 0) - (randomTraversal?.visited ?? 0) / 6) < 0.001,
  `${randomTraversal?.visited}/${randomTraversal?.coverage}`);
  const edgeKeys = new Set(['n0-n1', 'n1-n2', 'n2-n3', 'n3-n4', 'n4-n5', 'n5-n0', 'n0-n2']);
  const stepsOk = (randomTraversal?.steps ?? []).length === 8
    && (randomTraversal?.steps ?? []).every((step) => {
      if (!step.ok || step.durationMs < 0) return false;
      if (!Array.isArray(step.to) || step.to.length !== 2) return false;
      if (!['up', 'down', 'left', 'right'].includes(step.direction)) return false;
      if (typeof step.fromNode !== 'string' || typeof step.toNode !== 'string') return false;
      return edgeKeys.has(`${step.fromNode}-${step.toNode}`) || edgeKeys.has(`${step.toNode}-${step.fromNode}`);
    });
  record('random 步进轨迹', stepsOk,
    JSON.stringify((randomTraversal?.steps ?? []).map((step) => `${step.fromNode}>${step.toNode}`)));

  const pathScene = sceneOf(run, 'path-ring');
  const pathTraversal = pathScene?.traversals?.[0];
  record('path 游历完成', pathTraversal?.dimension === '3d'
    && pathTraversal?.mode === 'path'
    && pathTraversal?.pathName === 'ring'
    && pathTraversal?.status === 'completed'
    && pathTraversal?.steps.length === 6
    && pathTraversal?.visited === 6
    && Math.abs((pathTraversal?.coverage ?? 0) - 1) < 0.001,
  `${pathTraversal?.mode}/${pathTraversal?.pathName}/${pathTraversal?.status}/${pathTraversal?.steps.length}/${pathTraversal?.coverage}`);
  record('path 无问题', (pathTraversal?.findings ?? []).length === 0);

  record('摘要计数', result.summary.traversalSteps === 14
    && result.summary.traversalFindings === 0
    && typeof result.summary.traversalCoverage === 'number',
  JSON.stringify({
    steps: result.summary.traversalSteps,
    findings: result.summary.traversalFindings,
    coverage: result.summary.traversalCoverage,
  }));
  record('动作描述 3D', (randomScene?.actions ?? []).some((action) => action.action.includes('3D 导航网格随机游历 8 步') && action.ok)
    && (pathScene?.actions ?? []).some((action) => action.action.includes('3D 导航网格路径游历 ring') && action.ok),
  (randomScene?.actions ?? []).map((action) => action.action).join(' | '));
  record('控制台 3D 摘要', output.includes('引擎探针：2 个检查（失败 0）')
    && output.includes('3D 游历：14 步')
    && output.includes('游历产物：')
    && !output.includes('2D 游历：'), tail(output, 500));

  record('产物清单', (result.artifacts.traversals ?? []).includes('scenes/random-walk/traverse-1.json')
    && (result.artifacts.traversals ?? []).includes('scenes/path-ring/traverse-1.json'),
  JSON.stringify(result.artifacts.traversals));
  record('游历产物路径', randomTraversal?.artifact === 'scenes/random-walk/traverse-1.json',
    String(randomTraversal?.artifact));
  const artifactAbs = path.join(runDir, randomTraversal?.artifact ?? 'missing');
  record('游历产物落盘', await exists(artifactAbs) && await fileSize(artifactAbs) > 400,
    `${await fileSize(artifactAbs)} 字节`);
  if (await exists(artifactAbs)) {
    const data = JSON.parse(await readFile(artifactAbs, 'utf8'));
    const nodeIds = (data.navmesh?.nodes ?? []).map((node) => node.id);
    record('游历产物结构', data.schema_version === 'eyeguard.traverse/2'
      && data.dimension === '3d'
      && data.scene === 'random-walk'
      && data.mode === 'random'
      && data.status === 'completed'
      && data.navmesh?.corridor_width === 1.2
      && data.navmesh?.arrive_radius === 0.3
      && data.navmesh?.fall_threshold === 1.5
      && data.navmesh?.floor_y === 0
      && data.navmesh?.edges?.length === 7
      && nodeIds.join(',') === 'n0,n1,n2,n3,n4,n5'
      && data.steps?.length === 8
      && data.visited_nodes?.length === data.visited,
    `${data.schema_version}/${data.dimension}/${data.status}/${data.steps?.length}`);
  }
  const evidence = path.join(runDir, 'scenes', 'random-walk', 'traverse', 'evidence-01-step-01.png');
  record('游历步进截图', await fileSize(evidence) > 1000, `${await fileSize(evidence)} 字节`);

  const probe = randomScene?.probes?.find((item) => item.name === 'final');
  record('3D 探针含导航网格', probe?.status === 'sampled'
    && (probe?.keys ?? []).includes('navmesh')
    && (probe?.keys ?? []).includes('player'), JSON.stringify(probe?.keys));

  const md = await readFile(path.join(runDir, 'report.md'), 'utf8');
  record('Markdown 3D 摘要', md.includes('- 3D 游历：14 步')
    && md.includes('平均覆盖')
    && !md.includes('- 2D 游历：'), tail(md, 500));
  record('Markdown 3D 章节', md.includes('### 引擎探针与 3D 游历')
    && md.includes('3D 导航网格随机游历')
    && md.includes('3D 导航网格路径「ring」')
    && !md.includes('### 引擎探针与 2D 游历'));
  const html = await readFile(path.join(runDir, 'report.html'), 'utf8');
  record('HTML 3D 章节', html.includes('3D 游历')
    && html.includes('导航网格随机游历')
    && html.includes('导航网格路径 ring')
    && html.includes('个导航节点')
    && !html.includes('个可走瓦片'));
  return run;
}

async function scenarioBugs() {
  const config = await writeConfig('bugs.yaml', navmeshConfigYaml({
    project: 'p2g-bugs',
    scenes: bugScenes(),
  }));
  const run = await runConfig('p2g-bugs', config);
  if (!recordBasics('bugs', run, { exit: 2, verdict: 'blocked' })) return null;
  const { result, runDir, output } = run;
  record('bugs 三场景阻断', result.scenes?.length === 3
    && result.scenes.every((scene) => scene.verdict === 'blocked'),
  (result.scenes ?? []).map((scene) => `${scene.name}:${scene.verdict}`).join(','));
  record('bugs 摘要计数', result.summary.traversalSteps === 3
    && result.summary.traversalFindings === 3,
  JSON.stringify({
    steps: result.summary.traversalSteps,
    findings: result.summary.traversalFindings,
    coverage: result.summary.traversalCoverage,
  }));
  record('bugs 控制台 3D 原因', output.includes('3D 游历发现')
    && output.includes('3D 游历：3 步')
    && !output.includes('2D 游历发现'), tail(output, 500));

  const wall = sceneOf(run, 'wall-stuck');
  const wallFinding = wall?.traversals?.[0]?.findings?.[0];
  record('撞墙判定 stuck', wallFinding?.kind === 'stuck'
    && wallFinding?.severity === 'high'
    && wallFinding?.node === 'n2'
    && wallFinding?.stepIndex === 2
    && typeof wallFinding?.description === 'string'
    && wallFinding.description.includes('n3'),
  JSON.stringify(wallFinding ?? null));
  const wallTraversal = wall?.traversals?.[0];
  record('撞墙步进记录', wallTraversal?.status === 'failed'
    && wallTraversal?.steps.length === 2
    && wallTraversal.steps[0].ok === true
    && wallTraversal.steps[0].toNode === 'n2'
    && wallTraversal.steps[1].ok === false
    && wallTraversal.steps[1].fromNode === 'n2'
    && wallTraversal.steps[1].toNode === 'n3'
    && wallTraversal.steps[1].to === null,
  JSON.stringify((wallTraversal?.steps ?? []).map((step) => `${step.fromNode}>${step.toNode}:${step.ok}`)));
  record('撞墙证据截图', await fileSize(path.join(runDir, wallFinding?.screenshot ?? 'missing')) > 1000,
    `${await fileSize(path.join(runDir, wallFinding?.screenshot ?? 'missing'))} 字节`);

  const hole = sceneOf(run, 'floor-hole');
  const holeFinding = hole?.traversals?.[0]?.findings?.[0];
  record('坠落判定 fell_out', holeFinding?.kind === 'fell_out'
    && holeFinding?.severity === 'high'
    && Array.isArray(holeFinding?.position)
    && holeFinding.position[1] < -1.5,
  JSON.stringify(holeFinding ?? null));
  record('坠落证据截图', await fileSize(path.join(runDir, holeFinding?.screenshot ?? 'missing')) > 1000,
    `${await fileSize(path.join(runDir, holeFinding?.screenshot ?? 'missing'))} 字节`);

  const off = sceneOf(run, 'spawn-off-navmesh');
  const offTraversal = off?.traversals?.[0];
  const offFinding = offTraversal?.findings?.[0];
  record('偏离判定 off_navmesh', offFinding?.kind === 'off_navmesh'
    && offFinding?.severity === 'high'
    && Math.abs((offFinding?.position?.[0] ?? 0) - 0.8) < 0.01
    && Math.abs((offFinding?.position?.[2] ?? 0) - 0.8) < 0.01,
  JSON.stringify(offFinding ?? null));
  record('偏离不执行步进', offTraversal?.status === 'failed'
    && offTraversal?.steps.length === 0
    && offTraversal?.visited === 1,
  `${offTraversal?.status}/${offTraversal?.steps.length}/${offTraversal?.visited}`);

  const md = await readFile(path.join(runDir, 'report.md'), 'utf8');
  const mdFindingCount = md.split('3D 游历发现 1 个问题').length - 1;
  record('故障 Markdown 3D', mdFindingCount >= 3
    && md.includes('off_navmesh')
    && md.includes('fell_out')
    && md.includes('stuck')
    && !md.includes('2D 游历发现'));
  return run;
}

async function scenarioConfigErrors() {
  const base = (type, gameBlock) => `project: p2g-invalid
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
    checks:
      - type: deterministic
        text: "无控制台 error"
`;
  const cases = [
    {
      name: '3d-waypoints',
      yaml: base('game3d', `  dimension: 3d
  traversal:
    script_paths:
      - name: bad
        waypoints: [[0, 0]]`),
      expect: 'waypoints 仅 2D 游戏支持',
    },
    {
      name: '2d-nodes',
      yaml: base('game2d', `  dimension: 2d
  traversal:
    script_paths:
      - name: bad
        nodes: [n0]`),
      expect: 'nodes 仅 3D 游戏支持',
    },
    {
      name: '2d-navmesh',
      yaml: base('game2d', `  dimension: 2d
  traversal:
    navmesh:
      corridor_width: 1.2`),
      expect: 'game.traversal.navmesh 仅 3D 游戏支持',
    },
    {
      name: '3d-empty-nodes',
      yaml: base('game3d', `  dimension: 3d
  traversal:
    script_paths:
      - name: bad
        nodes: []`),
      expect: 'nodes 必须是非空数组',
    },
    {
      name: '3d-duplicate-node',
      yaml: base('game3d', `  dimension: 3d
  traversal:
    script_paths:
      - name: bad
        nodes: [n0, n0]`),
      expect: '与上一个节点重复',
    },
    {
      name: '3d-radius-conflict',
      yaml: base('game3d', `  dimension: 3d
  traversal:
    navmesh:
      corridor_width: 1.0
      arrive_radius: 0.6`),
      expect: 'arrive_radius 必须小于 corridor_width 的一半',
    },
  ];
  for (const item of cases) {
    const file = await writeConfig(`invalid-${item.name}.yaml`, item.yaml);
    const proc = runCli(['list', '--config', file], 60000);
    record(`配置拒绝 ${item.name}`, proc.status === 2 && String(proc.stderr).includes(item.expect),
      tail(proc.stderr, 240));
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
  const client = new Client({ name: 'eyeguard-acceptance-p2g', version: '1.0.0' });
  try {
    await Promise.race([
      client.connect(transport),
      sleep(30000).then(() => { throw new Error('MCP 连接超时'); }),
    ]);
    const projects = await client.callTool({ name: 'list_projects', arguments: {} });
    const project = JSON.parse(projects.content?.[0]?.text ?? '{}').projects?.[0] ?? {};
    record('MCP 3D 配置', project.game?.dimension === '3d'
      && project.game?.traversal?.keys?.up === 'KeyW'
      && project.game?.traversal?.keys?.down === 'KeyS'
      && project.game?.traversal?.keys?.left === 'KeyA'
      && project.game?.traversal?.keys?.right === 'KeyD'
      && project.game?.traversal?.navmesh?.corridorWidth === 1.2
      && project.game?.traversal?.navmesh?.arriveRadius === 0.3
      && project.game?.traversal?.navmesh?.fallThreshold === 1.5
      && project.game?.traversal?.script_paths?.join(',') === 'ring,shortcut,wall-block,through-hole',
    JSON.stringify(project.game ?? null));

    const reportResponse = await client.callTool({
      name: 'get_report',
      arguments: { run_id: successRun.runId },
    });
    const payload = JSON.parse(reportResponse.content?.[0]?.text ?? '{}');
    const randomDetail = (payload.traversals?.details ?? []).find((item) => item.scene === 'random-walk');
    record('MCP 游历摘要', payload.traversals?.steps === 14
      && payload.traversals?.findings === 0
      && typeof payload.traversals?.coverage === 'number',
    JSON.stringify({
      steps: payload.traversals?.steps,
      findings: payload.traversals?.findings,
      coverage: payload.traversals?.coverage,
    }));
    record('MCP 3D 游历明细', randomDetail?.dimension === '3d'
      && randomDetail?.mode === 'random'
      && randomDetail?.status === 'completed'
      && randomDetail?.steps === 8
      && randomDetail?.navmesh?.nodes === 6
      && randomDetail?.navmesh?.edges === 7
      && (randomDetail?.findings ?? []).length === 0,
    JSON.stringify(randomDetail ?? null));
    record('MCP 游历产物路径', typeof randomDetail?.artifact === 'string'
      && path.isAbsolute(randomDetail.artifact)
      && await exists(randomDetail.artifact), String(randomDetail?.artifact));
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
  const version = runCli(['--version'], 30000);
  record('CLI 版本', String(version.stdout).trim() === PACKAGE_VERSION, String(version.stdout).trim());

  const successRun = await scenarioSuccess();
  await scenarioBugs();
  await scenarioConfigErrors();
  if (successRun) {
    const successConfig = path.join(tempDir, 'success.yaml');
    await scenarioMcp(successRun, successConfig);
  }
  await sleep(800);
  record('3D 演示服务已停止', (await isPortOpen(sitePort)) === false);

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
  console.error(`验收中断：${error.stack ?? error.message}`);
  process.exitCode = 1;
});
