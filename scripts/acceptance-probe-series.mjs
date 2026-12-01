import { spawnSync } from 'node:child_process';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const cli = path.join(root, 'dist', 'cli', 'index.js');
const tempDir = path.join(root, '.tmp', 'acceptance-probe-series');
const sitePort = 5224;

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

const WATCH_BLOCK = `          watch:
            - path: lighting.intensity
              max_delta: 0.05
            - path: shadows.opacity
              max_delta: 0.02
`;

function sceneYaml(name, url, watchBlock = WATCH_BLOCK) {
  return `  - name: ${name}
    actions:
      - goto: ${url}
      - wait_ms: 300
      - probe_series:
          duration_ms: 2000
          interval_ms: 100
${watchBlock}
      - screenshot: final
    checks:
      - type: deterministic
        expr: "document.title.includes('光照')"
        description: "光照演示页已渲染"
      - type: deterministic
        text: "无控制台 error"
      - type: deterministic
        text: "无资源 404"
`;
}

const DEFAULT_SCENES = [
  { name: 'normal', url: '/' },
  { name: 'jitter', url: '/?bug=jitter' },
  { name: 'missing-path', url: '/?bug=jitter' },
  { name: 'missing-only', url: '/?bug=jitter' },
];

const KELVIN_WATCH_BLOCK = `          watch:
            - path: lighting.intensity
              max_delta: 0.05
            - path: lighting.kelvin
              max_delta: 0.5
`;

const KELVIN_ONLY_WATCH_BLOCK = `          watch:
            - path: lighting.kelvin
              max_delta: 0.5
`;

function baseConfigYaml(project, { scenes = DEFAULT_SCENES } = {}) {
  return `project: ${project}
type: game3d
base_url: http://127.0.0.1:${sitePort}
start_command: node ../../examples/probe-series-site/server.mjs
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
  probe_expr: "window.__EYEGUARD_PROBE__"
  probe_timeout_ms: 2000
game:
  dimension: 3d
  probe_checks:
    - "lighting.intensity > 0.5"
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
${scenes.map((scene) => sceneYaml(scene.name, scene.url, scene.watch)).join('')}`;
}

const missingPathConfigYaml = (project) => baseConfigYaml(project, {
  scenes: DEFAULT_SCENES.map((scene) => {
    if (scene.name === 'missing-path') return { ...scene, watch: KELVIN_WATCH_BLOCK };
    if (scene.name === 'missing-only') return { ...scene, watch: KELVIN_ONLY_WATCH_BLOCK };
    return scene;
  }),
});

async function runProject(label, project, yaml) {
  const config = path.join(tempDir, `${label}.yaml`);
  await writeFile(config, yaml, 'utf8');
  const proc = runCli(['run', project, '--config', config], 300000);
  const output = `${proc.stdout ?? ''}\n${proc.stderr ?? ''}`;
  // 本机偶发出现“父目录暂不可遍历但既存文件可直达”的文件系统现象，用 CLI 打印的产物路径定位运行目录
  const dataMatch = (proc.stdout ?? '').match(/数据：(.+result\.json)/);
  if (!dataMatch) {
    record(`${label} 运行产物`, false, `status=${proc.status} 未找到 result.json 路径；${tail(proc.stderr)}`);
    return null;
  }
  const resultPath = dataMatch[1].trim();
  let result;
  try {
    result = JSON.parse(await readFile(resultPath, 'utf8'));
  } catch (error) {
    record(`${label} 运行产物`, false, `读取 ${resultPath} 失败：${(error).message}`);
    return null;
  }
  return { result, runDir: path.dirname(resultPath), config, proc, output };
}

function sceneByName(result, name) {
  return (result.scenes ?? []).find((scene) => scene.name === name);
}

function anomalyFor(series, pathName) {
  return (series?.anomalies ?? []).find((item) => String(item.description).includes(pathName));
}

function probeCheckPassed(scene) {
  const probeChecks = (scene?.checks ?? []).filter((check) => check.type === 'probe');
  return probeChecks.length > 0 && probeChecks.every((check) => check.status === 'pass');
}

async function scenarioFullRun() {
  const project = 'acceptance-probe-series';
  const run = await runProject('probe-series', project, missingPathConfigYaml(project));
  if (!run) return;
  const { result, runDir, proc, output } = run;

  record('运行退出码', proc.status === 1, `实际 ${proc.status}；${tail(proc.stderr, 200)}`);
  record('总结论需复核', result.verdict === 'needs_review', String(result.verdict));
  record('场景数 4', (result.scenes ?? []).length === 4, String((result.scenes ?? []).length));

  const normal = sceneByName(result, 'normal');
  const normalSeries = normal?.probeSeries;
  record('normal 通过', normal?.verdict === 'pass', String(normal?.verdict));
  record('normal 序列状态', normalSeries?.status === 'checked', String(normalSeries?.status));
  record('normal 采样段与来源', (normalSeries?.runs ?? []).length === 1
    && normalSeries?.runs?.[0]?.samples === 21
    && normalSeries?.runs?.[0]?.source === 'page',
  JSON.stringify((normalSeries?.runs ?? []).map((item) => `${item.samples}/${item.source}`)));
  record('normal 无参数抖动', (normalSeries?.anomalies ?? []).length === 0,
    String((normalSeries?.anomalies ?? []).length));
  record('normal 汇总无异常', String(normalSeries?.summary).includes('未发现参数抖动'), String(normalSeries?.summary));
  const normalPaths = normalSeries?.runs?.[0]?.paths ?? [];
  record('normal 路径全部受检', normalPaths.length === 2
    && normalPaths.every((item) => item.status === 'checked' && item.samples === 21),
  JSON.stringify(normalPaths.map((item) => `${item.path}/${item.status}/${item.samples}`)));
  record('normal 相邻变化为零', normalPaths.every((item) => item.observedDelta === 0),
    JSON.stringify(normalPaths.map((item) => item.observedDelta)));
  record('normal 数值序列落盘', normalPaths.every((item) => Array.isArray(item.values)
    && item.values.length === 21), JSON.stringify(normalPaths.map((item) => item.values?.length)));
  record('normal 序列产物路径', normalSeries?.artifact === 'scenes/normal/probe-series.json',
    String(normalSeries?.artifact));
  record('normal 探针检查取值', probeCheckPassed(normal),
    JSON.stringify((normal?.checks ?? []).filter((check) => check.type === 'probe').map((check) => check.status)));

  const jitter = sceneByName(result, 'jitter');
  const jitterSeries = jitter?.probeSeries;
  const intensityAnomaly = anomalyFor(jitterSeries, 'lighting.intensity');
  const shadowAnomaly = anomalyFor(jitterSeries, 'shadows.opacity');
  record('jitter 场景需复核', jitter?.verdict === 'needs_review', String(jitter?.verdict));
  record('jitter 序列状态', jitterSeries?.status === 'checked', String(jitterSeries?.status));
  record('jitter 异常数量', (jitterSeries?.anomalies ?? []).length === 2,
    JSON.stringify((jitterSeries?.anomalies ?? []).map((item) => item.description)));
  record('jitter 光照异常为高严重度', intensityAnomaly?.kind === 'param_jitter'
    && intensityAnomaly?.severity === 'high'
    && (intensityAnomaly?.amplitude ?? 0) >= 0.119 && (intensityAnomaly?.amplitude ?? 0) <= 0.121,
  JSON.stringify(intensityAnomaly ?? null));
  record('jitter 阴影异常为中严重度', shadowAnomaly?.kind === 'param_jitter'
    && shadowAnomaly?.severity === 'medium'
    && (shadowAnomaly?.amplitude ?? 0) >= 0.023 && (shadowAnomaly?.amplitude ?? 0) <= 0.025,
  JSON.stringify(shadowAnomaly ?? null));
  record('jitter 结论原因', (jitter?.reasons ?? []).some((reason) => reason.includes('探针序列异常')),
    tail((jitter?.reasons ?? []).join('；'), 200));
  record('jitter 探针检查取值', probeCheckPassed(jitter),
    JSON.stringify((jitter?.checks ?? []).filter((check) => check.type === 'probe').map((check) => check.status)));

  const missing = sceneByName(result, 'missing-path');
  const missingSeries = missing?.probeSeries;
  record('missing 场景需复核', missing?.verdict === 'needs_review', String(missing?.verdict));
  record('missing 序列状态', missingSeries?.status === 'error', String(missingSeries?.status));
  record('missing 路径不可用原因', String(missingSeries?.reason).includes('缺少字段 kelvin'),
    String(missingSeries?.reason));
  record('missing 路径明细', (missingSeries?.runs?.[0]?.paths ?? []).some((item) => item.path === 'lighting.kelvin'
    && item.status === 'error'), JSON.stringify((missingSeries?.runs?.[0]?.paths ?? []).map((item) => `${item.path}/${item.status}`)));
  record('missing 结论原因', (missing?.reasons ?? []).some((reason) => reason.includes('部分探针路径不可用')),
    tail((missing?.reasons ?? []).join('；'), 200));

  const missingOnly = sceneByName(result, 'missing-only');
  const missingOnlySeries = missingOnly?.probeSeries;
  record('missing-only 场景需复核', missingOnly?.verdict === 'needs_review', String(missingOnly?.verdict));
  record('missing-only 序列状态', missingOnlySeries?.status === 'error', String(missingOnlySeries?.status));
  record('missing-only 无抖动异常', (missingOnlySeries?.anomalies ?? []).length === 0,
    String((missingOnlySeries?.anomalies ?? []).length));
  record('missing-only 结论原因', (missingOnly?.reasons ?? []).some((reason) => reason.includes('探针序列检查未完成')),
    tail((missingOnly?.reasons ?? []).join('；'), 200));
  record('missing-only 探针检查取值', probeCheckPassed(missingOnly),
    JSON.stringify((missingOnly?.checks ?? []).filter((check) => check.type === 'probe').map((check) => check.status)));

  record('参数异常只进需复核', result.verdict === 'needs_review'
    && result.risk?.passed === true
    && (result.scenes ?? []).every((scene) => scene.verdict !== 'blocked'),
  `verdict=${result.verdict} risk=${result.risk?.passed}`);
  record('控制台序列摘要', output.includes('探针序列：异常') && output.includes('最高只进需复核'),
    tail(output, 300));

  const artifact = JSON.parse(await readFile(path.join(runDir, normalSeries?.artifact ?? 'missing'), 'utf8'));
  record('序列产物 schema', artifact.schema_version === 'eyguard.probe-series/1', String(artifact.schema_version));
  record('序列产物运行段', Array.isArray(artifact.runs)
    && artifact.runs.length === 1
    && artifact.runs[0].durationMs === 2000
    && artifact.runs[0].intervalMs === 100
    && artifact.runs[0].samples === 21, JSON.stringify(artifact.runs ? artifact.runs.length : null));
  record('序列产物数值', (artifact.runs?.[0]?.paths ?? []).every((item) => Array.isArray(item.values)
    && item.values.every((value) => typeof value === 'number')), '');

  const jitterArtifact = JSON.parse(
    await readFile(path.join(runDir, jitterSeries?.artifact ?? 'missing'), 'utf8'),
  );
  record('序列产物异常落盘', (jitterArtifact.runs?.[0]?.anomalies ?? []).some((item) => item.kind === 'param_jitter'),
    String((jitterArtifact.runs?.[0]?.anomalies ?? []).length));

  const missingArtifact = JSON.parse(
    await readFile(path.join(runDir, missingSeries?.artifact ?? 'missing'), 'utf8'),
  );
  record('序列产物错误落盘', missingArtifact.status === 'error'
    && String(missingArtifact.summary).includes('路径不可用'), String(missingArtifact.status));

  const md = await readFile(path.join(runDir, 'report.md'), 'utf8');
  const html = await readFile(path.join(runDir, 'report.html'), 'utf8');
  record('Markdown 序列小节', md.includes('探针序列') && md.includes('probe-series.json')
    && md.includes('相邻采样最大变化'), '');
  record('HTML 序列小节', html.includes('探针序列') && html.includes('probe-series.json'), '');
}

async function scenarioConfigErrors() {
  const base = baseConfigYaml('acceptance-probe-series-invalid', { scenes: [{ name: 'normal', url: '/' }] });
  const watchEntry = (pathName, maxDelta, indent = '            ') =>
    `${indent}- path: ${pathName}\n${indent}  max_delta: ${maxDelta}\n`;
  const cases = [
    {
      name: 'watch-empty',
      yaml: base.replace(`      - probe_series:
          duration_ms: 2000
          interval_ms: 100
${WATCH_BLOCK}`, `      - probe_series:
          watch: []
`),
      expect: 'scenes.actions[2].probe_series.watch 必须是 1~16 项的数组',
    },
    {
      name: 'watch-too-many',
      yaml: base.replace(WATCH_BLOCK, `          watch:
${Array.from({ length: 17 }, (_, i) => watchEntry(`lighting.p${i}`, 0.1)).join('')}`),
      expect: 'scenes.actions[2].probe_series.watch 必须是 1~16 项的数组',
    },
    {
      name: 'path-invalid',
      yaml: base.replace(WATCH_BLOCK, `          watch:
${watchEntry('lighting..intensity', 0.05)}`),
      expect: 'scenes.actions[2].probe_series.watch[0].path 必须是点分字段路径',
    },
    {
      name: 'delta-zero',
      yaml: base.replace(WATCH_BLOCK, `          watch:
${watchEntry('lighting.intensity', 0)}`),
      expect: 'scenes.actions[2].probe_series.watch[0].max_delta 必须是正数',
    },
    {
      name: 'too-few-samples',
      yaml: base.replace('      - probe_series:\n          duration_ms: 2000\n          interval_ms: 100\n',
        '      - probe_series:\n          duration_ms: 2000\n          interval_ms: 2000\n'),
      expect: 'scenes.actions[2].probe_series 需要至少 3 个采样点',
    },
    {
      name: 'duration-range',
      yaml: base.replace('duration_ms: 2000', 'duration_ms: 100'),
      expect: 'scenes.actions[2].probe_series.duration_ms 必须是 200~120000 之间的整数',
    },
    {
      name: 'interval-range',
      yaml: base.replace('interval_ms: 100', 'interval_ms: 10'),
      expect: 'scenes.actions[2].probe_series.interval_ms 必须是 20~5000 之间的整数',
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
