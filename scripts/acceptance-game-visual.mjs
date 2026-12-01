import { spawnSync } from 'node:child_process';
import { access, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const cli = path.join(root, 'dist', 'cli', 'index.js');
const tempDir = path.join(root, '.tmp', 'acceptance-game-visual');
const sitePort = 5222;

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

function baseConfigYaml(project) {
  return `project: ${project}
type: game3d
base_url: http://127.0.0.1:${sitePort}
start_command: node ../../examples/game-visual-site/server.mjs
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
temporal:
  timeline:
    mode: raf
    fps: 60
    duration_ms: 2000
    block_cols: 10
    block_rows: 6
    selector: canvas
    flicker_min_hz: 3
    flicker_max_hz: 50
    flicker_min_amplitude: 4
    flicker_min_cycles: 2
    jitter_std: 4
engine:
  kind: custom
  probe_timeout_ms: 2000
game:
  dimension: 3d
  probe_checks: []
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
  - name: normal
    actions:
      - goto: /
      - wait_ms: 500
      - timeline: { duration_ms: 2000 }
      - screenshot: final
    checks:
      - type: deterministic
        expr: "document.title.includes('视觉')"
        description: "视觉演示页已渲染"
      - type: deterministic
        text: "无控制台 error"
      - type: deterministic
        text: "无资源 404"
  - name: flicker-8hz
    actions:
      - goto: /?bug=flicker
      - wait_ms: 500
      - timeline: { duration_ms: 2000 }
      - screenshot: final
    checks:
      - type: deterministic
        expr: "document.title.includes('视觉')"
        description: "视觉演示页已渲染"
      - type: deterministic
        text: "无控制台 error"
      - type: deterministic
        text: "无资源 404"
  - name: shadow-single-frame
    actions:
      - goto: /?bug=shadow
      - wait_ms: 500
      - timeline: { duration_ms: 2500 }
      - screenshot: final
    checks:
      - type: deterministic
        expr: "document.title.includes('视觉')"
        description: "视觉演示页已渲染"
      - type: deterministic
        text: "无控制台 error"
      - type: deterministic
        text: "无资源 404"
  - name: flicker-step-120
    actions:
      - goto: /?bug=flicker
      - wait_ms: 500
      - timeline: { duration_ms: 2000, fps: 120, mode: step }
      - screenshot: final
    checks:
      - type: deterministic
        expr: "document.title.includes('视觉')"
        description: "视觉演示页已渲染"
      - type: deterministic
        text: "无控制台 error"
      - type: deterministic
        text: "无资源 404"
  - name: no-timeline
    actions:
      - goto: /
      - wait_ms: 300
      - screenshot: final
    checks:
      - type: deterministic
        expr: "document.title.includes('视觉')"
        description: "视觉演示页已渲染"
      - type: deterministic
        text: "无控制台 error"
      - type: deterministic
        text: "无资源 404"
`;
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

async function runProject(label, project, yaml) {
  const config = path.join(tempDir, `${label}.yaml`);
  await writeFile(config, yaml, 'utf8');
  const before = new Set(await listRunDirs());
  const proc = runCli(['run', project, '--config', config], 300000);
  const after = await listRunDirs();
  const created = after.filter((name) => !before.has(name));
  if (created.length !== 1) {
    record(`${label} 运行目录`, false, `新增 ${created.length} 个目录；stderr=${tail(proc.stderr)}`);
    return null;
  }
  const loaded = await loadRun(created[0]);
  return { ...loaded, config, proc, output: `${proc.stdout ?? ''}\n${proc.stderr ?? ''}` };
}

function sceneByName(result, name) {
  return (result.scenes ?? []).find((scene) => scene.name === name);
}

async function scenarioFullRun() {
  const run = await runProject('game-visual', 'acceptance-game-visual', baseConfigYaml('acceptance-game-visual'));
  if (!run) return;
  const { result, runDir, proc, output } = run;

  record('运行退出码', proc.status === 1, `实际 ${proc.status}；${tail(proc.stderr, 200)}`);
  record('总结论需复核', result.verdict === 'needs_review', String(result.verdict));
  record('场景数 5', (result.scenes ?? []).length === 5, String((result.scenes ?? []).length));

  const normal = sceneByName(result, 'normal');
  record('normal 通过', normal?.verdict === 'pass', String(normal?.verdict));
  record('normal 时序状态', normal?.visualTimeline?.status === 'checked', String(normal?.visualTimeline?.status));
  record('normal 采样帧数', (normal?.visualTimeline?.frames ?? 0) >= 90, String(normal?.visualTimeline?.frames));
  record('normal 模式与网格', normal?.visualTimeline?.mode === 'raf'
    && normal?.visualTimeline?.fps === 60
    && normal?.visualTimeline?.blocks?.cols === 10
    && normal?.visualTimeline?.blocks?.rows === 6, JSON.stringify({
    mode: normal?.visualTimeline?.mode,
    fps: normal?.visualTimeline?.fps,
    blocks: normal?.visualTimeline?.blocks,
  }));
  const normalAnomalies = normal?.visualTimeline?.anomalies ?? [];
  record('normal 无闪烁/抖动', normalAnomalies.filter((item) => item.kind !== 'stutter').length === 0,
    JSON.stringify(normalAnomalies.map((item) => item.kind)));
  record('normal 结论不涉时序', !(normal?.reasons ?? []).some((reason) => reason.includes('视觉时序')),
    tail((normal?.reasons ?? []).join('；'), 200));

  const flicker = sceneByName(result, 'flicker-8hz');
  const flickerTimeline = flicker?.visualTimeline;
  const flickerAnomalies = (flickerTimeline?.anomalies ?? []).filter((item) => item.kind === 'flicker');
  record('flicker 场景需复核', flicker?.verdict === 'needs_review', String(flicker?.verdict));
  record('flicker 抓到周期性闪烁', flickerAnomalies.length >= 1, String(flickerAnomalies.length));
  record('flicker 频率约 8Hz', flickerAnomalies.length > 0
    && flickerAnomalies.every((item) => (item.frequencyHz ?? 0) >= 7 && (item.frequencyHz ?? 0) <= 9),
  JSON.stringify(flickerAnomalies.map((item) => item.frequencyHz)));
  record('flicker 高严重度', flickerAnomalies.some((item) => item.severity === 'high'),
    JSON.stringify(flickerAnomalies.map((item) => item.severity)));
  record('flicker 区域在顶部', flickerAnomalies.length > 0
    && flickerAnomalies.every((item) => (item.region?.row ?? 9) <= 1),
  JSON.stringify(flickerAnomalies.map((item) => item.region)));
  record('flicker 幅度超过阈值', flickerAnomalies.length > 0
    && flickerAnomalies.every((item) => (item.amplitude ?? 0) >= 8),
  JSON.stringify(flickerAnomalies.map((item) => item.amplitude)));
  record('flicker 结论原因', (flicker?.reasons ?? []).some((reason) => reason.includes('视觉时序异常')),
    tail((flicker?.reasons ?? []).join('；'), 200));

  const shadow = sceneByName(result, 'shadow-single-frame');
  const shadowAnomalies = (shadow?.visualTimeline?.anomalies ?? []).filter((item) => item.kind === 'jitter');
  record('shadow 场景需复核', shadow?.verdict === 'needs_review', String(shadow?.verdict));
  record('shadow 抓到单帧阴影', shadowAnomalies.length >= 1, String(shadowAnomalies.length));
  record('shadow 命中区域 (7,3)', shadowAnomalies.some((item) => item.region?.col === 7 && item.region?.row === 3),
    JSON.stringify(shadowAnomalies.map((item) => item.region)));
  record('shadow 高严重度', shadowAnomalies.some((item) => item.severity === 'high'),
    JSON.stringify(shadowAnomalies.map((item) => item.severity)));
  record('shadow 判定为非周期抖动', shadowAnomalies.some((item) => item.description.includes('非周期性')),
    tail(shadowAnomalies.map((item) => item.description).join('；'), 200));
  record('shadow 幅度足够大', shadowAnomalies.some((item) => (item.amplitude ?? 0) >= 10),
    JSON.stringify(shadowAnomalies.map((item) => item.amplitude)));

  const step = sceneByName(result, 'flicker-step-120');
  const stepTimeline = step?.visualTimeline;
  const stepAnomalies = (stepTimeline?.anomalies ?? []).filter((item) => item.kind === 'flicker');
  record('step 场景需复核', step?.verdict === 'needs_review', String(step?.verdict));
  record('step 模式与帧率', stepTimeline?.mode === 'step' && stepTimeline?.fps === 120,
    `${stepTimeline?.mode}/${stepTimeline?.fps}`);
  record('step 采样帧数', (stepTimeline?.frames ?? 0) >= 220, String(stepTimeline?.frames));
  record('step 抓到周期性闪烁', stepAnomalies.length >= 1, String(stepAnomalies.length));
  record('step 频率约 8Hz', stepAnomalies.length > 0
    && stepAnomalies.every((item) => (item.frequencyHz ?? 0) >= 7 && (item.frequencyHz ?? 0) <= 9),
  JSON.stringify(stepAnomalies.map((item) => item.frequencyHz)));

  const noTimeline = sceneByName(result, 'no-timeline');
  record('no-timeline 无时序字段', noTimeline?.visualTimeline === undefined, JSON.stringify(noTimeline?.visualTimeline ?? null));
  record('no-timeline 通过', noTimeline?.verdict === 'pass', String(noTimeline?.verdict));

  record('时序异常只进需复核', result.verdict === 'needs_review'
    && result.risk?.passed === true
    && (result.scenes ?? []).every((scene) => scene.verdict !== 'blocked'),
  `verdict=${result.verdict} risk=${result.risk?.passed}`);

  const withTimeline = (result.scenes ?? []).filter((scene) => scene.visualTimeline);
  record('时序场景计数', withTimeline.length === 4, String(withTimeline.length));
  record('控制台时序摘要', output.includes('视觉时序：异常') && output.includes('最高只进需复核'),
    tail(output, 300));

  const normalTimelinePath = normal?.visualTimeline?.artifact;
  record('timeline 产物路径', normalTimelinePath === 'scenes/normal/timeline.json', String(normalTimelinePath));
  const artifact = JSON.parse(await readFile(path.join(runDir, normalTimelinePath ?? 'missing'), 'utf8'));
  record('timeline 产物 schema', artifact.schema_version === 'eyeguard.timeline/1', String(artifact.schema_version));
  record('timeline 产物网格与阈值', artifact.blocks?.cols === 10
    && artifact.blocks?.rows === 6
    && artifact.thresholds?.flicker_min_hz === 3
    && artifact.thresholds?.jitter_std === 4, JSON.stringify(artifact.thresholds ?? null));
  record('timeline 产物运行段', Array.isArray(artifact.runs)
    && artifact.runs.length === 1
    && artifact.runs[0].mode === 'raf'
    && artifact.runs[0].fps === 60, JSON.stringify(artifact.runs?.map((item) => `${item.mode}/${item.fps}`)));

  const flickerArtifact = JSON.parse(
    await readFile(path.join(runDir, flicker?.visualTimeline?.artifact ?? 'missing'), 'utf8'),
  );
  record('timeline 产物异常落盘', (flickerArtifact.runs?.[0]?.anomalies ?? []).some((item) => item.kind === 'flicker'),
    String(flickerArtifact.runs?.[0]?.anomalies?.length));

  const md = await readFile(path.join(runDir, 'report.md'), 'utf8');
  const html = await readFile(path.join(runDir, 'report.html'), 'utf8');
  record('Markdown 时序小节', md.includes('视觉时序') && md.includes('scenes/normal/timeline.json'),
    '');
  record('HTML 时序小节', html.includes('视觉时序') && html.includes('timeline.json'), '');
}

async function scenarioConfigErrors() {
  const base = baseConfigYaml('acceptance-game-visual-invalid');
  const cases = [
    {
      name: 'timeline-mode',
      yaml: base.replace('      - timeline: { duration_ms: 2000, fps: 120, mode: step }',
        '      - timeline: { duration_ms: 2000, fps: 120, mode: fast }'),
      expect: 'scenes.actions[2].timeline.mode 仅支持 raf、step 或 screencast',
    },
    {
      name: 'timeline-fps',
      yaml: base.replace('      - timeline: { duration_ms: 2000, fps: 120, mode: step }',
        '      - timeline: { duration_ms: 2000, fps: 10 }'),
      expect: 'scenes.actions[2].timeline.fps 必须是 24~240 之间的整数',
    },
    {
      name: 'timeline-duration',
      yaml: base.replace('      - timeline: { duration_ms: 2000 }',
        '      - timeline: { duration_ms: 100 }'),
      expect: 'scenes.actions[2].timeline.duration_ms 必须是 200~120000 之间的整数',
    },
    {
      name: 'timeline-region',
      yaml: base.replace('    block_rows: 6', '    block_rows: 6\n    region: { x: 0, y: 0, w: 1.5, h: 1 }'),
      expect: 'temporal.timeline.region 必须是 0~1 的归一化区域且不越界',
    },
    {
      name: 'timeline-frequency',
      yaml: base.replace('    flicker_max_hz: 50', '    flicker_max_hz: 2'),
      expect: 'temporal.timeline 频率范围无效',
    },
    {
      name: 'timeline-config-fps',
      yaml: base.replace('    fps: 60', '    fps: 10'),
      expect: 'temporal.timeline.fps 必须是 24~240 之间的整数',
    },
    {
      name: 'timeline-config-mode',
      yaml: base.replace('    mode: raf', '    mode: fast'),
      expect: 'temporal.timeline.mode 只支持 raf、step 或 screencast',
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

async function scenarioCleanup() {
  record('演示站点已停止', (await isPortOpen(sitePort)) === false);
}

async function main() {
  await rm(tempDir, { recursive: true, force: true });
  await mkdir(tempDir, { recursive: true });
  if (await isPortOpen(sitePort)) {
    throw new Error(`端口 ${sitePort} 已被占用；请先停止相关服务再跑验收`);
  }

  await scenarioFullRun();
  await scenarioConfigErrors();
  await sleep(500);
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
  process.exitCode = 2;
});
