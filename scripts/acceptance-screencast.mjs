import { spawnSync } from 'node:child_process';
import { access, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const cli = path.join(root, 'dist', 'cli', 'index.js');
const tempDir = path.join(root, '.tmp', 'acceptance-screencast');
const sitePort = 5223;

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
type: web
base_url: http://127.0.0.1:${sitePort}
start_command: node ../../examples/screencast-site/server.mjs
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
    mode: screencast
    duration_ms: 2500
    block_cols: 10
    block_rows: 6
    channels: luma_chroma
    flicker_min_hz: 3
    flicker_max_hz: 50
    flicker_min_amplitude: 4
    flicker_min_cycles: 2
    jitter_std: 4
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
        expr: "document.title.includes('网页')"
        description: "通用网页已渲染"
      - type: deterministic
        text: "无控制台 error"
      - type: deterministic
        text: "无资源 404"
  # CI 虚拟化 runner 的 screencast 实测约 20~29fps；4Hz 保证 ≥5 样本/周期（20fps），
  # 6Hz 在 20.3fps 实测仅 3.4 样本/周期，FFT 功率占比不足会被误分 jitter 并遭运动过滤，12Hz 更会触碰 Nyquist
  # 演示横幅为高对比度 ±60 亮度正弦，块均值在任意行切分下都应远超 flicker_min_amplitude
  # P5-4 起解码移入 worker 线程，有效帧率≈合成器上限；帧率档位 ≥16fps 为回归锚点（解码解耦前本地中位约 43~57fps）
  - name: flicker-4hz
    actions:
      - goto: /?bug=flicker&hz=4
      - wait_ms: 500
      - timeline: { duration_ms: 2500 }
      - screenshot: final
    checks:
      - type: deterministic
        expr: "document.title.includes('网页')"
        description: "通用网页已渲染"
      - type: deterministic
        text: "无控制台 error"
      - type: deterministic
        text: "无资源 404"
  - name: color-flicker-4hz
    actions:
      - goto: /?bug=chroma&hz=4
      - wait_ms: 500
      - timeline: { duration_ms: 2500 }
      - screenshot: final
    checks:
      - type: deterministic
        expr: "document.title.includes('网页')"
        description: "通用网页已渲染"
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

// 亚块专项复用同一演示站：sub_block 关闭时主链三场景验证块均值通道，这里单独开 sub_block
// 验证 screencast 解码路径的子块极值通路（小块 12×12、3Hz，块均值约 2.9、子块极值约 11.5）
function subBlockConfigYaml(project) {
  const base = baseConfigYaml(project);
  const cut = base.indexOf('scenes:');
  const header = base.slice(0, cut).replace('    jitter_std: 4\n', '    jitter_std: 4\n    sub_block: true\n');
  return `${header}scenes:
  - name: normal
    actions:
      - goto: /
      - wait_ms: 500
      - timeline: { duration_ms: 2000 }
      - screenshot: final
    checks:
      - type: deterministic
        expr: "document.title.includes('网页')"
        description: "通用网页已渲染"
      - type: deterministic
        text: "无控制台 error"
      - type: deterministic
        text: "无资源 404"
  - name: subflicker-3hz
    actions:
      - goto: /?bug=subflicker&hz=3
      - wait_ms: 500
      - timeline: { duration_ms: 2500 }
      - screenshot: final
    checks:
      - type: deterministic
        expr: "document.title.includes('网页')"
        description: "通用网页已渲染"
      - type: deterministic
        text: "无控制台 error"
      - type: deterministic
        text: "无资源 404"
`;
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
  const run = await runProject('screencast', 'acceptance-screencast', baseConfigYaml('acceptance-screencast'));
  if (!run) return;
  const { result, runDir, proc, output } = run;

  record('运行退出码', proc.status === 1, `实际 ${proc.status}；${tail(proc.stderr, 200)}`);
  record('总结论需复核', result.verdict === 'needs_review', String(result.verdict));
  record('场景数 3', (result.scenes ?? []).length === 3, String((result.scenes ?? []).length));

  const normal = sceneByName(result, 'normal');
  record('normal 静态页采样不足需复核', normal?.verdict === 'needs_review', String(normal?.verdict));
  record('normal 时序状态 unknown', normal?.visualTimeline?.status === 'unknown', String(normal?.visualTimeline?.status));
  record('normal 模式 screencast', normal?.visualTimeline?.mode === 'screencast',
    String(normal?.visualTimeline?.mode));
  record('normal 无闪烁/抖动', (normal?.visualTimeline?.anomalies ?? []).length === 0,
    JSON.stringify((normal?.visualTimeline?.anomalies ?? []).map((item) => item.kind)));
  record('normal 静态页帧数少', (normal?.visualTimeline?.frames ?? 99) <= 5,
    String(normal?.visualTimeline?.frames));
  record('normal 实际帧率低', (normal?.visualTimeline?.fps ?? 99) <= 5,
    String(normal?.visualTimeline?.fps));
  record('normal 采样不足原因可见', String(normal?.visualTimeline?.reason ?? '').includes('静态页')
    && String(normal?.visualTimeline?.reason ?? '').includes('无法形成时序结论'),
  tail(normal?.visualTimeline?.reason ?? '', 200));
  record('normal 结论含采样不足', (normal?.reasons ?? []).some((reason) => reason.includes('视觉时序采样不足')),
    tail((normal?.reasons ?? []).join('；'), 200));

  const flicker = sceneByName(result, 'flicker-4hz');
  const flickerTimeline = flicker?.visualTimeline;
  const flickerAnomalies = (flickerTimeline?.anomalies ?? []).filter((item) => item.kind === 'flicker');
  record('flicker 场景需复核', flicker?.verdict === 'needs_review', String(flicker?.verdict));
  record('flicker 模式 screencast', flickerTimeline?.mode === 'screencast', String(flickerTimeline?.mode));
  record('flicker 有效帧率', (flickerTimeline?.fps ?? 0) >= 16, String(flickerTimeline?.fps));
  record('flicker 采样帧数', (flickerTimeline?.frames ?? 0) >= 35, String(flickerTimeline?.frames));
  record('flicker 抓到周期性闪烁', flickerAnomalies.length >= 1,
    `anomalies=${flickerAnomalies.length} frames=${flickerTimeline?.frames} fps=${flickerTimeline?.fps} suppressed=${flickerTimeline?.suppressed}`);
  record('flicker 频率约 4Hz', flickerAnomalies.length > 0
    && flickerAnomalies.every((item) => (item.frequencyHz ?? 0) >= 3 && (item.frequencyHz ?? 0) <= 5),
  JSON.stringify(flickerAnomalies.map((item) => item.frequencyHz)));
  record('flicker 幅度超过阈值', flickerAnomalies.length > 0
    && flickerAnomalies.every((item) => (item.amplitude ?? 0) >= 20),
  JSON.stringify(flickerAnomalies.map((item) => item.amplitude)));
  record('flicker 高严重度', flickerAnomalies.some((item) => item.severity === 'high'),
    JSON.stringify(flickerAnomalies.map((item) => item.severity)));
  record('flicker 区域在横幅行', flickerAnomalies.length > 0
    && flickerAnomalies.every((item) => (item.region?.row ?? 9) <= 2),
  JSON.stringify(flickerAnomalies.map((item) => item.region)));
  record('flicker 结论原因', (flicker?.reasons ?? []).some((reason) => reason.includes('视觉时序异常')),
    tail((flicker?.reasons ?? []).join('；'), 200));

  const chroma = sceneByName(result, 'color-flicker-4hz');
  const chromaTimeline = chroma?.visualTimeline;
  const chromaAnomalies = (chromaTimeline?.anomalies ?? []).filter((item) => item.kind === 'color_flicker');
  record('color-flicker 场景需复核', chroma?.verdict === 'needs_review', String(chroma?.verdict));
  record('color-flicker 有效帧率', (chromaTimeline?.fps ?? 0) >= 12, String(chromaTimeline?.fps));
  record('color-flicker 抓到色度闪烁', chromaAnomalies.length >= 1,
    `anomalies=${chromaAnomalies.length} frames=${chromaTimeline?.frames} fps=${chromaTimeline?.fps} suppressed=${chromaTimeline?.suppressed}`);
  record('color-flicker 频率约 4Hz', chromaAnomalies.length > 0
    && chromaAnomalies.every((item) => (item.frequencyHz ?? 0) >= 3 && (item.frequencyHz ?? 0) <= 5),
  JSON.stringify(chromaAnomalies.map((item) => item.frequencyHz)));
  record('color-flicker 幅度超过阈值', chromaAnomalies.length > 0
    && chromaAnomalies.every((item) => (item.amplitude ?? 0) >= 40),
  JSON.stringify(chromaAnomalies.map((item) => item.amplitude)));
  record('color-flicker 高严重度', chromaAnomalies.some((item) => item.severity === 'high'),
    JSON.stringify(chromaAnomalies.map((item) => item.severity)));
  record('color-flicker 区域在横幅行', chromaAnomalies.length > 0
    && chromaAnomalies.every((item) => (item.region?.row ?? 9) <= 2),
  JSON.stringify(chromaAnomalies.map((item) => item.region)));
  record('color-flicker 亮度通道不误报', (chromaTimeline?.anomalies ?? []).filter((item) => item.kind === 'flicker').length === 0,
    JSON.stringify((chromaTimeline?.anomalies ?? []).map((item) => item.kind)));
  record('color-flicker 结论原因', (chroma?.reasons ?? []).some((reason) => reason.includes('视觉时序异常')),
    tail((chroma?.reasons ?? []).join('；'), 200));
  const otherChromaHits = (result.scenes ?? []).filter((scene) => scene.name !== 'color-flicker-4hz')
    .flatMap((scene) => (scene.visualTimeline?.anomalies ?? []).filter((item) => item.kind === 'color_flicker'));
  record('其它场景无色闪误报', otherChromaHits.length === 0,
    JSON.stringify(otherChromaHits.map((item) => item.region)));

  record('时序异常只进需复核', result.verdict === 'needs_review'
    && result.risk?.passed === true
    && (result.scenes ?? []).every((scene) => scene.verdict !== 'blocked'),
  `verdict=${result.verdict} risk=${result.risk?.passed}`);
  record('控制台时序摘要', output.includes('视觉时序：异常') && output.includes('最高只进需复核'),
    tail(output, 300));

  const normalTimelinePath = normal?.visualTimeline?.artifact;
  record('timeline 产物路径', normalTimelinePath === 'scenes/normal/timeline.json', String(normalTimelinePath));
  const artifact = JSON.parse(await readFile(path.join(runDir, normalTimelinePath ?? 'missing'), 'utf8'));
  record('timeline 产物 schema', artifact.schema_version === 'eyeguard.timeline/1', String(artifact.schema_version));
  record('timeline 产物网格与阈值', artifact.blocks?.cols === 10
    && artifact.blocks?.rows === 6
    && artifact.thresholds?.flicker_min_hz === 3
    && artifact.thresholds?.jitter_std === 4
    && artifact.thresholds?.screencast_max_width === 960
    && artifact.thresholds?.channels === 'luma_chroma', JSON.stringify(artifact.thresholds ?? null));
  record('timeline 产物运行段', Array.isArray(artifact.runs)
    && artifact.runs.length === 1
    && artifact.runs[0].mode === 'screencast'
    && artifact.runs[0].fps <= 5, JSON.stringify(artifact.runs?.map((item) => `${item.mode}/${item.fps}`)));
  record('timeline 产物采样守卫', artifact.coverage?.insufficientRuns === 1
    && artifact.runs?.[0]?.sampling?.sufficient === false
    && String(artifact.runs?.[0]?.sampling?.reason ?? '').includes('静态页'),
  JSON.stringify({ coverage: artifact.coverage, sampling: artifact.runs?.[0]?.sampling }));

  const flickerArtifact = JSON.parse(
    await readFile(path.join(runDir, flicker?.visualTimeline?.artifact ?? 'missing'), 'utf8'),
  );
  record('timeline 产物异常落盘', (flickerArtifact.runs?.[0]?.anomalies ?? []).some((item) => item.kind === 'flicker'),
    String(flickerArtifact.runs?.[0]?.anomalies?.length));
  record('timeline 产物运行段帧率', flickerArtifact.runs?.[0]?.mode === 'screencast'
    && (flickerArtifact.runs?.[0]?.fps ?? 0) >= 16,
  JSON.stringify(flickerArtifact.runs?.map((item) => `${item.mode}/${item.fps}`)));

  const md = await readFile(path.join(runDir, 'report.md'), 'utf8');
  const html = await readFile(path.join(runDir, 'report.html'), 'utf8');
  record('Markdown 时序小节', md.includes('视觉时序') && md.includes('screencast'), '');
  record('HTML 时序小节', html.includes('视觉时序') && html.includes('timeline.json'), '');
}

async function scenarioSubBlock() {
  const label = 'screencast-sub-block';
  const run = await runProject(label, 'acceptance-screencast-sub-block', subBlockConfigYaml('acceptance-screencast-sub-block'));
  if (!run) return;
  const { result, runDir, proc } = run;

  record('亚块运行退出码', proc.status === 1, `实际 ${proc.status}；${tail(proc.stderr, 200)}`);
  record('亚块场景数 2', (result.scenes ?? []).length === 2, String((result.scenes ?? []).length));

  const normal = sceneByName(result, 'normal');
  record('亚块 normal 零误报但采样不足需复核', normal?.verdict === 'needs_review'
    && (normal?.visualTimeline?.anomalies ?? []).length === 0
    && normal?.visualTimeline?.status === 'unknown',
  `${normal?.verdict}/${normal?.visualTimeline?.status}`);

  const sub = sceneByName(result, 'subflicker-3hz');
  const anomalies = sub?.visualTimeline?.anomalies ?? [];
  const subFlickers = anomalies.filter((item) => item.kind === 'flicker'
    && String(item.description ?? '').includes('子块极值'));
  const meanFlickers = anomalies.filter((item) => item.kind === 'flicker'
    && !String(item.description ?? '').includes('子块极值'));
  record('screencast 子块极值检出', subFlickers.length >= 1
    && subFlickers.some((item) => item.region?.col === 1 && item.region?.row === 3),
  JSON.stringify(subFlickers.map((item) => ({ region: item.region, frequencyHz: item.frequencyHz, amplitude: item.amplitude }))));
  record('screencast 子块频率约 3Hz', subFlickers.length > 0
    && subFlickers.every((item) => (item.frequencyHz ?? 0) >= 2 && (item.frequencyHz ?? 0) <= 4),
  JSON.stringify(subFlickers.map((item) => item.frequencyHz)));
  record('screencast 子块幅度超过亚块门限', subFlickers.length > 0
    && subFlickers.every((item) => (item.amplitude ?? 0) >= 8),
  JSON.stringify(subFlickers.map((item) => item.amplitude)));
  record('screencast 块均值通道保持静默', meanFlickers.length === 0,
    JSON.stringify(meanFlickers.map((item) => item.description)));
  record('screencast 子块场景需复核', sub?.verdict === 'needs_review', String(sub?.verdict));
  record('screencast 子块有效帧率', (sub?.visualTimeline?.fps ?? 0) >= 16, String(sub?.visualTimeline?.fps));
  record('screencast 子块采样帧数', (sub?.visualTimeline?.frames ?? 0) >= 35, String(sub?.visualTimeline?.frames));

  const artifact = JSON.parse(
    await readFile(path.join(runDir, sub?.visualTimeline?.artifact ?? 'missing'), 'utf8'),
  );
  record('screencast 亚块产物门限', artifact.thresholds?.sub_block === true
    && artifact.thresholds?.sub_block_min_amplitude === 8,
  JSON.stringify({ sub_block: artifact.thresholds?.sub_block, sub_block_min_amplitude: artifact.thresholds?.sub_block_min_amplitude }));
}

async function scenarioConfigErrors() {
  const base = baseConfigYaml('acceptance-screencast-invalid');
  const cases = [
    {
      name: 'timeline-mode',
      yaml: base.replace('      - timeline: { duration_ms: 2500 }',
        '      - timeline: { duration_ms: 2500, mode: video }'),
      expect: 'scenes.actions[2].timeline.mode 仅支持 raf、step 或 screencast',
    },
    {
      name: 'timeline-config-mode',
      yaml: base.replace('    mode: screencast', '    mode: video'),
      expect: 'temporal.timeline.mode 只支持 raf、step 或 screencast',
    },
    {
      name: 'timeline-channels',
      yaml: base.replace('    channels: luma_chroma', '    channels: hue'),
      expect: 'temporal.timeline.channels 只支持 luma 或 luma_chroma',
    },
    {
      name: 'timeline-max-width',
      yaml: base.replace('    channels: luma_chroma', '    channels: luma_chroma\n    max_width: 300'),
      expect: 'temporal.timeline.max_width 必须是 320~1920 之间的整数',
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
  await sleep(500);
  await scenarioSubBlock();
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
