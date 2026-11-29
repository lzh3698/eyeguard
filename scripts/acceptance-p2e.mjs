import { spawn, spawnSync } from 'node:child_process';
import { access, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const cli = path.join(root, 'dist', 'cli', 'index.js');
const probeServer = path.join(root, 'scripts', 'mock-probe-server.mjs');
const tempDir = path.join(root, '.tmp', 'acceptance-p2e');
const sitePort = 5184;
const siteUrl = `http://127.0.0.1:${sitePort}`;
const probePort = 5203;
const probeBase = `http://127.0.0.1:${probePort}`;
const otherPorts = [5173, 5183, 5199, 5201, 5202];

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

function yamlList(items, indent) {
  if (items.length === 0) return `${indent}[]`;
  return items.map((item) => `${indent}- ${JSON.stringify(item)}`).join('\n');
}

function gameConfigYaml(options = {}) {
  const {
    project,
    bug = '',
    sceneName = 'home',
    actions = [
      `      - goto: /${bug ? `?bug=${bug}` : ''}`,
      '      - wait_ms: 200',
      '      - traverse: 30',
      '      - probe: final',
      '      - screenshot: final',
    ],
    probeChecks = [
      'tiles.walkable[player.row]?.[player.col] === true',
      'player.col < tiles.cols && player.row < tiles.rows',
    ],
    stepTimeout = 600,
    scriptPaths = [
      { name: 'main-route', waypoints: [[0, 0], [0, 3], [4, 3], [4, 1]] },
    ],
    engineBlock = true,
    probeEndpoint = null,
    checks = [
      '      - type: deterministic',
      '        expr: "document.title.includes(\'2D\')"',
      '        description: "游戏页面已渲染"',
      '      - type: probe',
      '        expr: "player.visible === true"',
      '        description: "角色精灵可见"',
      '      - type: deterministic',
      '        text: "无控制台 error"',
      '      - type: deterministic',
      '        text: "无资源 404"',
    ],
  } = options;
  const engineLines = engineBlock
    ? `engine:
  kind: custom
${probeEndpoint ? `  probe_endpoint: ${probeEndpoint}\n` : ''}  probe_timeout_ms: 2000
`
    : '';
  const scriptLines = scriptPaths.length === 0
    ? '    script_paths: []'
    : `    script_paths:\n${scriptPaths.map((item) => `      - name: ${item.name}\n        waypoints: ${JSON.stringify(item.waypoints)}`).join('\n')}`;
  const probeCheckLines = probeChecks.length === 0
    ? '  probe_checks: []'
    : `  probe_checks:\n${yamlList(probeChecks, '    ')}`;
  return `project: ${project}
type: web
base_url: ${siteUrl}
start_command: node ../../examples/game2d-site/server.mjs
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
${engineLines}game:
  dimension: 2d
${probeCheckLines}
  traversal:
    step_timeout_ms: ${stepTimeout}
${scriptLines}
gate:
  allow_unknown: false
  require_all_checks_compiled: true
  coverage: {}
vision:
  enabled: false
  providers: []
scenes:
  - name: ${sceneName}
    actions:
${actions.join('\n')}
    checks:
${checks.join('\n')}
`;
}

async function writeConfig(name, yaml) {
  await mkdir(tempDir, { recursive: true });
  const file = path.join(tempDir, name);
  await writeFile(file, yaml, 'utf8');
  return file;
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

async function waitForProbeMock() {
  for (let i = 0; i < 100; i += 1) {
    try {
      const response = await fetch(`${probeBase}/health`);
      if (response.ok) return;
    } catch {
      // 继续等待
    }
    await sleep(200);
  }
  throw new Error('mock 探针服务未就绪');
}

async function startProbeMock() {
  if (await isPortOpen(probePort)) {
    throw new Error(`端口 ${probePort} 已被占用，无法启动 mock 探针服务`);
  }
  mockProcess = spawn(process.execPath, [probeServer], {
    cwd: root,
    env: { ...process.env, MOCK_PROBE_PORT: String(probePort) },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  mockProcess.stdout.on('data', (chunk) => process.stdout.write(`[mock] ${chunk}`));
  mockProcess.stderr.on('data', (chunk) => process.stderr.write(`[mock] ${chunk}`));
  await waitForProbeMock();
}

async function stopProbeMock() {
  if (!mockProcess) return;
  const pid = mockProcess.pid;
  mockProcess.kill();
  mockProcess = null;
  await sleep(500);
  if (pid && await isPortOpen(probePort)) {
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
  const result = JSON.parse(await readFile(path.join(runDir, 'result.json'), 'utf8'));
  return { runDir, result };
}

async function runScene(label, options, timeout = 240000) {
  const config = await writeConfig(`${label}.yaml`, gameConfigYaml(options));
  const before = new Set(await listRunDirs());
  const proc = runCli(['run', options.project, '--config', config], timeout);
  const after = await listRunDirs();
  const created = after.filter((name) => !before.has(name));
  if (created.length !== 1) {
    record(`${label} 运行目录`, false, `新增 ${created.length} 个目录；stderr=${tail(proc.stderr)}`);
    return null;
  }
  const loaded = await loadRun(created[0]);
  const run = { ...loaded, config, proc, output: `${proc.stdout ?? ''}\n${proc.stderr ?? ''}` };
  if ((run.result.scenes ?? []).length === 0) {
    record(`${label} 场景结果`, false,
      `result.json 无 scenes；verdict=${run.result.verdict}；${tail(run.output)}`);
    return null;
  }
  return run;
}

function sceneOf(run) {
  return run?.result.scenes?.[0];
}

function recordBasics(label, run, expected) {
  if (!run) return false;
  record(`${label} 退出码`, run.proc.status === expected.exit, `实际 ${run.proc.status}`);
  record(`${label} 总结论`, run.result.verdict === expected.verdict, run.result.verdict);
  record(`${label} schema`, run.result.schemaVersion === 'eyeguard.p2-adapters/10', String(run.result.schemaVersion));
  return true;
}

async function readJson(target) {
  return JSON.parse(await readFile(target, 'utf8'));
}

async function scenarioRandomPass() {
  const run = await runScene('random-pass', { project: 'p2e-pass' });
  if (!recordBasics('random-pass', run, { exit: 0, verdict: 'pass' })) return;
  const { result, runDir, output } = run;
  const scene = sceneOf(run);
  record('random-pass 场景通过', scene.verdict === 'pass', scene.verdict);
  const traversal = scene.traversals?.[0];
  record('random-pass 游历存在', scene.traversals?.length === 1, String(scene.traversals?.length));
  record('random-pass 游历完成', traversal?.mode === 'random'
    && traversal?.status === 'completed'
    && traversal?.steps.length === 30, `${traversal?.mode}/${traversal?.status}/${traversal?.steps.length}`);
  record('random-pass 游历无问题', (traversal?.findings ?? []).length === 0,
    JSON.stringify(traversal?.findings ?? []));
  record('random-pass 访问与覆盖', (traversal?.visited ?? 0) > 10
    && (traversal?.coverage ?? 0) > 0.3
    && (traversal?.coverage ?? 0) <= 1, `${traversal?.visited}/${traversal?.coverage}`);
  let stepsOk = (traversal?.steps ?? []).length === 30;
  for (const step of traversal?.steps ?? []) {
    const distance = Math.abs(step.to[0] - step.from[0]) + Math.abs(step.to[1] - step.from[1]);
    if (!step.ok || distance !== 1 || step.durationMs < 0) stepsOk = false;
  }
  record('random-pass 步进轨迹', stepsOk);
  const probe = scene.probes?.[0];
  record('random-pass 探针结果', scene.probes?.length === 1
    && probe?.status === 'sampled'
    && probe?.source === 'page'
    && probe?.name === 'final'
    && (probe?.keys ?? []).includes('player')
    && (probe?.keys ?? []).includes('tiles'), JSON.stringify({
    count: scene.probes?.length, status: probe?.status, source: probe?.source, keys: probe?.keys,
  }));
  record('random-pass 探针产物路径', probe?.artifact === 'scenes/home/probes/final.json', String(probe?.artifact));
  const probeAbs = path.join(runDir, probe?.artifact ?? 'missing');
  record('random-pass 探针落盘', await exists(probeAbs) && await fileSize(probeAbs) > 100,
    `${await fileSize(probeAbs)} 字节`);
  if (await exists(probeAbs)) {
    const data = await readJson(probeAbs);
    record('random-pass 探针产物结构', data.schema_version === 'eyeguard.probe/1'
      && data.scene === 'home'
      && data.source === 'page'
      && data.snapshot?.player?.visible === true
      && Array.isArray(data.snapshot?.tiles?.walkable), `${data.schema_version}/${data.source}`);
  }
  record('random-pass 游历产物路径', traversal?.artifact === 'scenes/home/traverse-1.json', String(traversal?.artifact));
  const traverseAbs = path.join(runDir, traversal?.artifact ?? 'missing');
  record('random-pass 游历落盘', await exists(traverseAbs) && await fileSize(traverseAbs) > 200,
    `${await fileSize(traverseAbs)} 字节`);
  if (await exists(traverseAbs)) {
    const data = await readJson(traverseAbs);
    record('random-pass 游历产物结构', data.schema_version === 'eyeguard.traverse/2'
      && data.dimension === '2d'
      && data.mode === 'random'
      && data.status === 'completed'
      && data.grid?.cols === 6
      && data.grid?.rows === 4
      && data.steps?.length === 30, `${data.schema_version}/${data.status}/${data.steps?.length}`);
  }
  record('random-pass 产物清单', (result.artifacts.probes ?? []).includes('scenes/home/probes/final.json')
    && (result.artifacts.traversals ?? []).includes('scenes/home/traverse-1.json'),
  JSON.stringify({ probes: result.artifacts.probes, traversals: result.artifacts.traversals }));
  record('random-pass 摘要计数', result.summary.probeChecks === 3
    && result.summary.probeFailures === 0
    && result.summary.probeScenes === 1
    && result.summary.traversalSteps === 30
    && result.summary.traversalFindings === 0
    && typeof result.summary.traversalCoverage === 'number', JSON.stringify({
    probeChecks: result.summary.probeChecks,
    probeScenes: result.summary.probeScenes,
    traversalSteps: result.summary.traversalSteps,
    coverage: result.summary.traversalCoverage,
  }));
  record('random-pass 探针检查全过', scene.checks.filter((check) => check.type === 'probe')
    .every((check) => check.status === 'pass'), scene.checks.filter((check) => check.type === 'probe')
    .map((check) => check.status).join(','));
  record('random-pass 动作描述', (scene.actions ?? []).some((action) => action.action.includes('2D 网格随机游历 30 步') && action.ok)
    && (scene.actions ?? []).some((action) => action.action.includes('采集引擎探针 final') && action.ok),
  (scene.actions ?? []).map((action) => action.action).join(' | '));
  record('random-pass 控制台摘要', output.includes('引擎探针：3 个检查（失败 0）')
    && output.includes('2D 游历：30 步')
    && output.includes('游历产物：')
    && output.includes('探针产物：'), tail(output, 400));
  record('random-pass 风险预算', result.risk.passed === true, JSON.stringify(result.risk.reasons));
  const md = await readFile(path.join(runDir, 'report.md'), 'utf8');
  record('random-pass Markdown 摘要', md.includes('# 火眼验收报告')
    && md.includes('- 引擎探针：3 个检查（失败 0）')
    && md.includes('- 2D 游历：30 步'));
  record('random-pass Markdown 场景章节', md.includes('### 引擎探针与 2D 游历')
    && md.includes('scenes/home/probes/final.json')
    && md.includes('scenes/home/traverse-1.json')
    && md.includes('随机游历'));
  const html = await readFile(path.join(runDir, 'report.html'), 'utf8');
  record('random-pass HTML 章节', html.includes('火眼验收报告')
    && html.includes('引擎探针与 2D 游历')
    && html.includes('snapshot.json')
    && html.includes('traverse-1.json')
    && html.includes('覆盖'));
}

async function scenarioPathRoute() {
  const run = await runScene('path-route', {
    project: 'p2e-path',
    actions: [
      '      - goto: /',
      '      - wait_ms: 200',
      '      - traverse: main-route',
      '      - probe: final',
      '      - screenshot: final',
    ],
  });
  if (!recordBasics('path-route', run, { exit: 0, verdict: 'pass' })) return;
  const { result, runDir, output } = run;
  const scene = sceneOf(run);
  const traversal = scene.traversals?.[0];
  record('path-route 路径游历', traversal?.mode === 'path'
    && traversal?.pathName === 'main-route'
    && traversal?.status === 'completed', `${traversal?.mode}/${traversal?.pathName}/${traversal?.status}`);
  record('path-route 步数与覆盖', traversal?.steps.length === 9
    && traversal?.visited === 10
    && Math.abs((traversal?.coverage ?? 0) - 10 / 22) < 0.001,
  `${traversal?.steps.length}/${traversal?.visited}/${traversal?.coverage}`);
  record('path-route 无问题', (traversal?.findings ?? []).length === 0);
  record('path-route 摘要步数', result.summary.traversalSteps === 9, String(result.summary.traversalSteps));
  record('path-route 动作描述', (scene.actions ?? []).some((action) => action.action.includes('脚本路径游历 main-route') && action.ok),
    (scene.actions ?? []).map((action) => action.action).join(' | '));
  record('path-route 控制台摘要', output.includes('2D 游历：9 步'), tail(output, 300));
  const artifact = path.join(runDir, traversal?.artifact ?? 'missing');
  if (await exists(artifact)) {
    const data = await readJson(artifact);
    record('path-route 产物记录路径', data.mode === 'path' && data.path === 'main-route'
      && data.steps?.length === 9 && data.visited === 10, `${data.mode}/${data.path}/${data.steps?.length}`);
  } else {
    record('path-route 产物记录路径', false, '游历产物缺失');
  }
  const md = await readFile(path.join(runDir, 'report.md'), 'utf8');
  record('path-route Markdown 路径', md.includes('脚本路径「main-route」'));
}

async function scenarioScreenshots() {
  const run = await runScene('screenshots', {
    project: 'p2e-shots',
    actions: [
      '      - goto: /',
      '      - wait_ms: 200',
      '      - traverse:',
      '          steps: 6',
      '          screenshots: true',
      '      - probe: final',
      '      - screenshot: final',
    ],
  });
  if (!recordBasics('screenshots', run, { exit: 0, verdict: 'pass' })) return;
  const { runDir } = run;
  const traversal = sceneOf(run).traversals?.[0];
  record('screenshots 步数', traversal?.steps.length === 6, String(traversal?.steps.length));
  const shotsDir = path.join(runDir, 'scenes', 'home', 'traverse');
  let shots = [];
  try {
    shots = (await readdir(shotsDir)).filter((name) => name.startsWith('evidence-') && name.endsWith('.png'));
  } catch {
    shots = [];
  }
  record('screenshots 每步截图', shots.length === 6, `${shots.length} 张：${shots.join(',')}`);
  let sizesOk = shots.length === 6;
  for (const name of shots) {
    if (await fileSize(path.join(shotsDir, name)) <= 0) sizesOk = false;
  }
  record('screenshots 截图非空', sizesOk);
}

async function scenarioStuck() {
  const run = await runScene('stuck', {
    project: 'p2e-stuck',
    bug: 'stuck',
    stepTimeout: 300,
    actions: [
      '      - goto: /?bug=stuck',
      '      - wait_ms: 200',
      '      - probe: start',
      '      - traverse: 3',
      '      - screenshot: final',
    ],
  });
  if (!recordBasics('stuck', run, { exit: 2, verdict: 'blocked' })) return;
  const { result, runDir, output } = run;
  const scene = sceneOf(run);
  const traversal = scene.traversals?.[0];
  const finding = traversal?.findings?.[0];
  record('stuck 场景阻断', scene.verdict === 'blocked', scene.verdict);
  record('stuck 游历失败', traversal?.status === 'failed' && traversal?.findings.length === 1,
    `${traversal?.status}/${traversal?.findings.length}`);
  record('stuck 发现类型', finding?.kind === 'stuck' && finding?.severity === 'high'
    && finding?.stepIndex === 1, `${finding?.kind}/${finding?.severity}/${finding?.stepIndex}`);
  record('stuck 失败步记录', traversal?.steps?.[0]?.ok === false
    && traversal?.steps?.[0]?.to === null
    && String(traversal?.steps?.[0]?.note ?? '').includes('未移动'),
  JSON.stringify(traversal?.steps?.[0] ?? null));
  record('stuck 证据截图', typeof finding?.screenshot === 'string'
    && await exists(path.join(runDir, finding.screenshot))
    && await fileSize(path.join(runDir, finding.screenshot)) > 0, String(finding?.screenshot));
  record('stuck 摘要计数', result.summary.traversalSteps === 1
    && result.summary.traversalFindings === 1, `${result.summary.traversalSteps}/${result.summary.traversalFindings}`);
  record('stuck 问题计数', output.includes('问题：1 项'), tail(output, 300));
  record('stuck 不占风险预算', result.risk.passed === true, JSON.stringify(result.risk.reasons));
  const artifact = path.join(runDir, traversal?.artifact ?? 'missing');
  if (await exists(artifact)) {
    const data = await readJson(artifact);
    record('stuck 产物记录发现', data.status === 'failed'
      && data.findings?.[0]?.kind === 'stuck'
      && data.findings?.[0]?.screenshot, `${data.status}/${data.findings?.[0]?.kind}`);
  } else {
    record('stuck 产物记录发现', false, '游历产物缺失');
  }
  const md = await readFile(path.join(runDir, 'report.md'), 'utf8');
  const html = await readFile(path.join(runDir, 'report.html'), 'utf8');
  record('stuck Markdown 发现', md.includes('2D 游历发现 1 个问题')
    && md.includes('stuck') && md.includes('证据：'));
  record('stuck HTML 发现', html.includes('traverse-findings')
    && html.includes('stuck') && html.includes('证据截图'));
}

async function scenarioOutOfMap() {
  const run = await runScene('oob', {
    project: 'p2e-oob',
    bug: 'oob',
    stepTimeout: 400,
    actions: [
      '      - goto: /?bug=oob',
      '      - wait_ms: 200',
      '      - probe: start',
      '      - traverse: 3',
      '      - screenshot: final',
    ],
  });
  if (!recordBasics('oob', run, { exit: 2, verdict: 'blocked' })) return;
  const { runDir } = run;
  const traversal = sceneOf(run).traversals?.[0];
  const finding = traversal?.findings?.[0];
  record('oob 发现类型', finding?.kind === 'out_of_map' && finding?.severity === 'high',
    `${finding?.kind}/${finding?.severity}`);
  record('oob 出界坐标', Array.isArray(finding?.tile)
    && finding.tile[0] > 5 && finding.tile[1] >= 0, JSON.stringify(finding?.tile));
  record('oob 证据截图', typeof finding?.screenshot === 'string'
    && await exists(path.join(runDir, finding.screenshot)), String(finding?.screenshot));
  record('oob 原因可读', sceneOf(run).reasons.some((reason) => reason.includes('出了地图')),
    sceneOf(run).reasons.join('；'));
}

async function scenarioInsideWall() {
  const run = await runScene('wall', {
    project: 'p2e-wall',
    bug: 'wall',
    stepTimeout: 400,
    actions: [
      '      - goto: /?bug=wall',
      '      - wait_ms: 200',
      '      - probe: start',
      '      - traverse: cross-wall',
      '      - screenshot: final',
    ],
    scriptPaths: [
      { name: 'main-route', waypoints: [[0, 0], [0, 3], [4, 3], [4, 1]] },
      { name: 'cross-wall', waypoints: [[0, 0], [2, 0]] },
    ],
  });
  if (!recordBasics('wall', run, { exit: 2, verdict: 'blocked' })) return;
  const { runDir } = run;
  const traversal = sceneOf(run).traversals?.[0];
  const finding = traversal?.findings?.[0];
  record('wall 发现类型', finding?.kind === 'inside_wall' && finding?.severity === 'high',
    `${finding?.kind}/${finding?.severity}`);
  record('wall 穿墙坐标', Array.isArray(finding?.tile)
    && finding.tile[0] === 1 && finding.tile[1] === 0, JSON.stringify(finding?.tile));
  record('wall 路径名', traversal?.mode === 'path' && traversal?.pathName === 'cross-wall',
    `${traversal?.mode}/${traversal?.pathName}`);
  record('wall 证据截图', typeof finding?.screenshot === 'string'
    && await exists(path.join(runDir, finding.screenshot)), String(finding?.screenshot));
}

async function scenarioProbeFailure() {
  const run = await runScene('probe-fail', {
    project: 'p2e-probe-fail',
    actions: [
      '      - goto: /',
      '      - wait_ms: 200',
      '      - traverse: 5',
      '      - probe: final',
      '      - screenshot: final',
    ],
    probeChecks: ['player.col === 999'],
  });
  if (!recordBasics('probe-fail', run, { exit: 2, verdict: 'blocked' })) return;
  const { result, runDir, output } = run;
  const scene = sceneOf(run);
  const failedProbe = (scene.checks ?? []).find((check) => check.type === 'probe' && check.status === 'fail');
  record('probe-fail 探针检查失败', failedProbe?.description === '引擎探针：player.col === 999'
    && String(failedProbe?.detail).includes('false'), JSON.stringify(failedProbe ?? null));
  record('probe-fail 摘要计数', result.summary.probeChecks === 2
    && result.summary.probeFailures === 1
    && result.summary.deterministicFailures === 1, JSON.stringify({
    checks: result.summary.probeChecks,
    failures: result.summary.probeFailures,
    deterministic: result.summary.deterministicFailures,
  }));
  record('probe-fail 风险预算用量', result.risk.usage.deterministicFailures === 1
    && result.risk.passed === true, JSON.stringify(result.risk.usage));
  record('probe-fail 原因', result.reasons.some((reason) => reason.includes('确定性/探针检查失败')),
    result.reasons.join('；'));
  record('probe-fail 控制台问题计数', output.includes('问题：1 项'), tail(output, 300));
  const md = await readFile(path.join(runDir, 'report.md'), 'utf8');
  record('probe-fail Markdown', md.includes('引擎探针：player.col === 999')
    && md.includes('失败'));
}

async function scenarioProbeMissing() {
  const run = await runScene('probe-missing', {
    project: 'p2e-probe-missing',
    engineBlock: false,
    probeChecks: [],
    actions: [
      '      - goto: /',
      '      - wait_ms: 200',
      '      - traverse: 3',
      '      - screenshot: final',
    ],
    checks: [
      '      - type: deterministic',
      '        expr: "document.body !== null"',
      '        description: "页面已渲染"',
    ],
  });
  if (!recordBasics('probe-missing', run, { exit: 2, verdict: 'blocked' })) return;
  const scene = sceneOf(run);
  record('probe-missing 场景错误', String(scene.error).includes('未配置引擎探针'),
    String(scene.error));
  record('probe-missing 无探针结果', scene.probes === undefined);
  record('probe-missing 无游历结果', scene.traversals === undefined);
  record('probe-missing 动作失败', (scene.actions ?? []).some((action) => !action.ok
    && action.action.includes('2D 网格随机游历')), (scene.actions ?? []).map((action) => `${action.action}:${action.ok}`).join(' | '));
  record('probe-missing 摘要为零', run.result.summary.probeChecks === 0
    && run.result.summary.traversalSteps === 0 && run.result.summary.probeScenes === 0);
  const md = await readFile(path.join(run.runDir, 'report.md'), 'utf8');
  record('probe-missing 报告可读', md.includes('未配置引擎探针'));
}

async function scenarioEndpointProbe() {
  const run = await runScene('endpoint', {
    project: 'p2e-endpoint',
    probeEndpoint: `${probeBase}/probe`,
    probeChecks: ['player.col === 0'],
    actions: [
      '      - goto: /',
      '      - wait_ms: 200',
      '      - probe: native',
      '      - screenshot: final',
    ],
    checks: [
      '      - type: deterministic',
      '        expr: "document.title.includes(\'2D\')"',
      '        description: "游戏页面已渲染"',
      '      - type: probe',
      '        expr: "tiles.walkable[player.row][player.col] === true"',
      '        description: "探针网格可用"',
    ],
  });
  if (!recordBasics('endpoint', run, { exit: 0, verdict: 'pass' })) return;
  const { result, runDir, output } = run;
  const scene = sceneOf(run);
  const probe = scene.probes?.[0];
  record('endpoint 探针来源', probe?.source === 'endpoint' && probe?.status === 'sampled'
    && String(probe?.summary).includes('HTTP 端点'), `${probe?.source}/${probe?.status}`);
  record('endpoint 探针字段', (probe?.keys ?? []).includes('engine')
    && (probe?.keys ?? []).includes('player')
    && (probe?.keys ?? []).includes('tiles'), JSON.stringify(probe?.keys));
  const artifact = path.join(runDir, probe?.artifact ?? 'missing');
  if (await exists(artifact)) {
    const data = await readJson(artifact);
    record('endpoint 产物内容', data.schema_version === 'eyeguard.probe/1'
      && data.source === 'endpoint'
      && data.snapshot?.engine === 'mock-2d'
      && data.snapshot?.player?.col === 0, `${data.source}/${data.snapshot?.engine}`);
  } else {
    record('endpoint 产物内容', false, '探针产物缺失');
  }
  record('endpoint 摘要计数', result.summary.probeChecks === 2
    && result.summary.probeFailures === 0
    && result.summary.probeScenes === 1, JSON.stringify({
    checks: result.summary.probeChecks, failures: result.summary.probeFailures,
  }));
  record('endpoint 无游历摘要', !output.includes('2D 游历：') && !output.includes('游历产物：'), tail(output, 300));
  record('endpoint 检查全过', scene.checks.filter((check) => check.type === 'probe')
    .every((check) => check.status === 'pass'));
  const md = await readFile(path.join(runDir, 'report.md'), 'utf8');
  record('endpoint Markdown 来源', md.includes('HTTP 端点探针') && md.includes('native'));
}

async function scenarioConfigErrors() {
  const base = gameConfigYaml({
    project: 'p2e-invalid',
    actions: [
      '      - goto: /',
      '      - wait_ms: 200',
      '      - traverse: 5',
    ],
    checks: [
      '      - type: deterministic',
      '        expr: "document.body !== null"',
      '        description: "页面已渲染"',
    ],
  });
  const cases = [
    {
      name: 'dimension-3d',
      yaml: base.replace('  dimension: 2d', '  dimension: 3d'),
      expect: 'game.dimension: 3d 与 type: web 不匹配',
    },
    {
      name: 'duplicate-path',
      yaml: base.replace(
        '    script_paths:\n      - name: main-route\n        waypoints: [[0,0],[0,3],[4,3],[4,1]]',
        '    script_paths:\n      - name: main-route\n        waypoints: [[0,0],[0,3]]\n      - name: main-route\n        waypoints: [[1,1],[2,2]]',
      ),
      expect: '脚本路径名重复：main-route',
    },
    {
      name: 'waypoint-range',
      yaml: base.replace('[[0,0],[0,3],[4,3],[4,1]]', '[[0,0],[-1,2]]'),
      expect: 'game.traversal.script_paths[0].waypoints[1][0] 必须是 0~10000 之间的整数',
    },
    {
      name: 'path-missing',
      yaml: base.replace('      - traverse: 5', '      - traverse:\n          mode: path'),
      expect: 'traverse.mode=path 时必须指定 path',
    },
    {
      name: 'steps-range',
      yaml: base.replace('      - traverse: 5', '      - traverse: 0'),
      expect: 'scenes.actions[2].traverse 必须是 1~500 之间的整数',
    },
    {
      name: 'probe-false',
      yaml: base.replace('      - traverse: 5', '      - probe: false'),
      expect: 'scenes.actions[2].probe 不能为 false',
    },
    {
      name: 'endpoint-invalid',
      yaml: base.replace('  kind: custom\n', '  kind: custom\n  probe_endpoint: ftp://127.0.0.1/probe\n'),
      expect: 'engine.probe_endpoint 必须是合法的 http(s) URL',
    },
    {
      name: 'probe-timeout-range',
      yaml: base.replace('  probe_timeout_ms: 2000\n', '  probe_timeout_ms: 50\n'),
      expect: 'engine.probe_timeout_ms 必须是 100~30000 之间的整数',
    },
    {
      name: 'step-timeout-range',
      yaml: base.replace('    step_timeout_ms: 600', '    step_timeout_ms: 50'),
      expect: 'game.traversal.step_timeout_ms 必须是 100~10000 之间的整数',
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
  const config = await writeConfig('mcp.yaml', gameConfigYaml({
    project: 'p2e-mcp',
    actions: [
      '      - goto: /',
      '      - wait_ms: 200',
      '      - traverse: 8',
      '      - probe: final',
      '      - screenshot: final',
    ],
  }));
  const before = new Set(await listRunDirs());
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [cli, 'mcp', '--config', config],
    cwd: root,
    env: { ...process.env },
    stderr: 'pipe',
  });
  const client = new Client({ name: 'eyeguard-acceptance-p2e', version: '1.0.0' });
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
      { name: 'run_check', arguments: { scene: 'home' } },
      undefined,
      { timeout: 600000 },
    );
    const payload = JSON.parse(response.content?.[0]?.text ?? '{}');
    record('MCP run_check 结论', payload.verdict === 'pass', String(payload.verdict));
    record('MCP 探针摘要', payload.probes?.checks === 3
      && payload.probes?.failures === 0
      && payload.probes?.scenes === 1, JSON.stringify(payload.probes?.checks));
    const probeDetail = payload.probes?.details?.[0];
    record('MCP 探针明细', probeDetail?.status === 'sampled'
      && probeDetail?.source === 'page'
      && Array.isArray(probeDetail?.keys)
      && probeDetail.keys.includes('player'), JSON.stringify(probeDetail ?? null));
    record('MCP 探针产物路径', typeof probeDetail?.artifact === 'string'
      && path.isAbsolute(probeDetail.artifact)
      && await exists(probeDetail.artifact), String(probeDetail?.artifact));
    record('MCP 游历摘要', payload.traversals?.steps === 8
      && payload.traversals?.findings === 0
      && typeof payload.traversals?.coverage === 'number', JSON.stringify({
      steps: payload.traversals?.steps,
      findings: payload.traversals?.findings,
      coverage: payload.traversals?.coverage,
    }));
    const traversalDetail = payload.traversals?.details?.[0];
    record('MCP 游历明细', traversalDetail?.mode === 'random'
      && traversalDetail?.status === 'completed'
      && traversalDetail?.steps === 8
      && Array.isArray(traversalDetail?.findings)
      && traversalDetail.findings.length === 0, JSON.stringify({
      mode: traversalDetail?.mode, status: traversalDetail?.status, steps: traversalDetail?.steps,
    }));
    record('MCP 游历产物路径', typeof traversalDetail?.artifact === 'string'
      && path.isAbsolute(traversalDetail.artifact)
      && await exists(traversalDetail.artifact), String(traversalDetail?.artifact));

    const reportResponse = await client.callTool({
      name: 'get_report',
      arguments: { run_id: payload.run_id },
    });
    const reportPayload = JSON.parse(reportResponse.content?.[0]?.text ?? '{}');
    record('MCP get_report 含探针', reportPayload.probes?.checks === 3
      && reportPayload.traversals?.steps === 8, JSON.stringify({
      checks: reportPayload.probes?.checks, steps: reportPayload.traversals?.steps,
    }));

    const projects = await client.callTool({ name: 'list_projects', arguments: {} });
    const project = JSON.parse(projects.content?.[0]?.text ?? '{}').projects?.[0] ?? {};
    record('MCP list_projects 引擎配置', project.engine?.kind === 'custom'
      && project.engine?.probe_expr === 'window.__EYEGUARD_PROBE__'
      && project.engine?.probe_endpoint === null
      && project.engine?.probe_timeout_ms === 2000, JSON.stringify(project.engine));
    record('MCP list_projects 游戏配置', project.game?.dimension === '2d'
      && (project.game?.probe_checks ?? []).length === 2
      && project.game?.traversal?.script_paths?.join(',') === 'main-route'
      && project.game?.traversal?.step_timeout_ms === 600
      && project.game?.traversal?.keys?.down === 'ArrowDown', JSON.stringify(project.game));

    const after = await listRunDirs();
    record('MCP run_check 产生运行', after.filter((name) => !before.has(name)).length === 1);
  } finally {
    await client.close().catch(() => undefined);
    await sleep(800);
  }
}

async function scenarioCleanup() {
  record('演示站点已停止', (await isPortOpen(sitePort)) === false);
  record('mock 探针服务已停止', (await isPortOpen(probePort)) === false);
  for (const port of otherPorts) {
    record(`端口 ${port} 未残留`, (await isPortOpen(port)) === false);
  }
}

async function main() {
  await rm(tempDir, { recursive: true, force: true });
  await mkdir(tempDir, { recursive: true });
  for (const port of [sitePort, probePort, ...otherPorts]) {
    if (await isPortOpen(port)) {
      throw new Error(`端口 ${port} 已被占用；请先停止相关服务再跑验收`);
    }
  }
  const version = runCli(['--version'], 30000);
  record('CLI 版本', String(version.stdout).trim() === '0.24.0', String(version.stdout).trim());
  await startProbeMock();

  try {
    await scenarioRandomPass();
    await scenarioPathRoute();
    await scenarioScreenshots();
    await scenarioStuck();
    await scenarioOutOfMap();
    await scenarioInsideWall();
    await scenarioProbeFailure();
    await scenarioProbeMissing();
    await scenarioEndpointProbe();
    await scenarioConfigErrors();
    await scenarioMcp();
    await stopProbeMock();
    await scenarioCleanup();
  } finally {
    await stopProbeMock();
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
  await stopProbeMock();
  process.exitCode = 2;
});
