import { spawn, spawnSync } from 'node:child_process';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const cli = path.join(root, 'dist', 'cli', 'index.js');
const tempDir = path.join(root, '.tmp', 'acceptance-monitor');
const projectDir = path.join(tempDir, 'project');
const basePort = 5391;
const targetPort = 5392;
const baseUrl = `http://127.0.0.1:${basePort}`;
const targetUrl = `http://127.0.0.1:${targetPort}`;
const webhookUrl = `${targetUrl}/webhook`;
let targetProcess = null;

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

function isPortOpen(port) {
  return new Promise((resolve) => {
    const socket = net.connect({ host: '127.0.0.1', port });
    socket.once('connect', () => { socket.destroy(); resolve(true); });
    socket.once('error', () => resolve(false));
    setTimeout(() => { socket.destroy(); resolve(false); }, 500);
  });
}

async function waitForPort(port, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await isPortOpen(port)) return true;
    await sleep(100);
  }
  return false;
}

function runCli(args, timeout = 240000) {
  const result = spawnSync(process.execPath, [cli, ...args], {
    cwd: projectDir,
    encoding: 'utf8',
    timeout,
    env: { ...process.env, NO_COLOR: '1' },
  });
  return result;
}

function tail(text, limit = 600) {
  const value = (text ?? '').trim();
  return value.length <= limit ? value : value.slice(-limit);
}

function configYaml() {
  const nodePath = process.execPath.replace(/\\/g, '/');
  return `project: acceptance-monitor
type: web
base_url: ${baseUrl}
start_command: '${nodePath.replace(/'/g, "''")} site.mjs ${basePort}'
ready_wait_ms: 15000
browser: msedge
headless: true
viewport:
  width: 800
  height: 600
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
    channels: luma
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
  - name: ok
    actions:
      - goto: /
      - screenshot: final
    checks:
      - type: deterministic
        expr: "document.title === 'monitor-ok'"
        description: "页面标题正常"
  - name: fail
    actions:
      - goto: /fail
      - screenshot: final
    checks:
      - type: deterministic
        expr: "document.querySelector('#must') !== null"
        description: "必须元素存在"
`;
}

const siteScript = `import http from 'node:http';

const port = Number(process.argv[2] || ${basePort});
const events = [];
const html = (title) => \`<!doctype html><html><head><title>\${title}</title></head><body><button id="must">ok</button></body></html>\`;

http.createServer((req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  if (req.method === 'POST' && url.pathname === '/webhook') {
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      try { events.push(JSON.parse(body)); } catch { events.push({ parseError: true, body }); }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"ok":true}');
    });
    return;
  }
  if (url.pathname === '/events') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(events));
    return;
  }
  const page = url.pathname === '/fail' ? html('monitor-ok').replace('id="must"', 'id="nope"') : html('monitor-ok');
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  res.end(page);
}).listen(port, '127.0.0.1');
`;

function readReport(monitorDir) {
  return readFile(path.join(projectDir, '.eyguard', 'monitor', monitorDir, 'monitor.json'), 'utf8')
    .then((text) => JSON.parse(text))
    .catch(() => null);
}

async function newestMonitorId() {
  const dir = path.join(projectDir, '.eyguard', 'monitor');
  try {
    const { readdir } = await import('node:fs/promises');
    const names = (await readdir(dir))
      .filter((name) => name.startsWith('monitor-'))
      .sort();
    return names[names.length - 1] ?? null;
  } catch {
    return null;
  }
}

async function main() {
  await rm(tempDir, { recursive: true, force: true });
  await mkdir(projectDir, { recursive: true });
  await writeFile(path.join(tempDir, 'site.mjs'), siteScript, 'utf8');
  await writeFile(path.join(projectDir, 'site.mjs'), siteScript, 'utf8');
  await writeFile(path.join(projectDir, 'eyeguard.yaml'), configYaml(), 'utf8');

  if (await isPortOpen(basePort)) throw new Error(`端口 ${basePort} 已被占用`);
  if (await isPortOpen(targetPort)) throw new Error(`端口 ${targetPort} 已被占用`);

  try {
    targetProcess = spawn(process.execPath, [path.join(tempDir, 'site.mjs'), String(targetPort)], {
      cwd: tempDir,
      stdio: 'ignore',
      windowsHide: true,
    });
    if (!(await waitForPort(targetPort))) throw new Error(`目标监控站点 ${targetPort} 未就绪`);

    const healthy = runCli([
      'monitor', 'acceptance-monitor',
      '--runs', '2',
      '--interval', '0',
      '--scene', 'ok',
      '--target', targetUrl,
      '--webhook', webhookUrl,
    ]);
    record('健康监控退出码 0', healthy.status === 0, `实际 ${healthy.status}；${tail(healthy.stderr)}`);

    const healthyId = await newestMonitorId();
    const healthyReport = healthyId ? await readReport(healthyId) : null;
    record('健康监控写入 monitor.json', healthyReport?.schemaVersion === 'eyeguard.monitor/1', healthyReport?.schemaVersion ?? 'missing');
    record('健康监控目标覆盖可见', healthyReport?.target === `${targetUrl}/` && healthyReport?.targetOverridden === true,
      JSON.stringify({ target: healthyReport?.target, overridden: healthyReport?.targetOverridden }));
    record('健康监控两轮均通过', healthyReport?.summary?.runs === 2 && healthyReport?.summary?.pass === 2
      && healthyReport?.summary?.alerts === 0,
    JSON.stringify(healthyReport?.summary ?? null));
    record('健康监控无回归种子', healthyReport?.summary?.regressionScenes === 0,
      String(healthyReport?.summary?.regressionScenes));

    const healthyMd = healthyId
      ? await readFile(path.join(projectDir, '.eyguard', 'monitor', healthyId, 'monitor.md'), 'utf8')
      : '';
    record('监控报告写明预发不等于生产', healthyMd.includes('预发通过 ≠ 生产无问题'), '');
    record('健康监控未发送 Webhook', (await (await fetch(`${targetUrl}/events`)).json()).length === 0, '');

    const broken = runCli([
      'monitor', 'acceptance-monitor',
      '--runs', '1',
      '--scene', 'fail',
      '--target', targetUrl,
      '--webhook', webhookUrl,
    ]);
    record('失败监控退出码 2', broken.status === 2, `实际 ${broken.status}；${tail(broken.stderr)}`);

    const brokenId = await newestMonitorId();
    const brokenReport = brokenId ? await readReport(brokenId) : null;
    record('失败监控触发阻断告警', brokenReport?.summary?.blocked === 1 && (brokenReport?.summary?.alerts ?? 0) >= 1,
      JSON.stringify(brokenReport?.summary ?? null));
    record('失败监控 Webhook 已送达', (brokenReport?.alerts ?? []).some((item) => item.delivered === 'ok'),
      JSON.stringify((brokenReport?.alerts ?? []).map((item) => item.delivered)));
    const events = await (await fetch(`${targetUrl}/events`)).json();
    record('Webhook 收到结构化告警', events.length >= 1
      && events[0]?.schema === 'eyeguard.monitor.alert/1'
      && events[0]?.project === 'acceptance-monitor'
      && events[0]?.target === `${targetUrl}/`,
    JSON.stringify(events[0] ?? null));

    record('失败场景写入回归种子', brokenReport?.summary?.regressionScenes === 1
      && (brokenReport?.regressionSeeds ?? []).some((seed) => seed.scene === 'fail'),
    JSON.stringify(brokenReport?.regressionSeeds ?? null));
    const seeds = await readFile(path.join(projectDir, '.eyguard', 'monitor', 'regression-seeds.json'), 'utf8')
      .then((text) => JSON.parse(text))
      .catch(() => null);
    record('项目级回归种子可复用', seeds?.schema === 'eyeguard.monitor.regression/1'
      && seeds?.seeds?.some((seed) => seed.scene === 'fail' && seed.occurrences >= 1),
    JSON.stringify(seeds?.seeds ?? null));

    const suppressed = runCli([
      'monitor', 'acceptance-monitor',
      '--runs', '1',
      '--scene', 'fail',
      '--target', targetUrl,
      '--alert-on', 'none',
      '--no-regression',
    ]);
    const suppressedId = await newestMonitorId();
    const suppressedReport = suppressedId ? await readReport(suppressedId) : null;
    record('关闭告警仍保持阻断退出码', suppressed.status === 2
      && suppressedReport?.summary?.alerts === 0
      && suppressedReport?.summary?.blocked === 1,
    `exit=${suppressed.status} summary=${JSON.stringify(suppressedReport?.summary ?? null)}`);
    record('关闭回灌不写项目回归种子', suppressedReport?.artifacts?.regressionSeeds === undefined
      && suppressedReport?.summary?.regressionScenes === 1,
    `artifacts=${JSON.stringify(suppressedReport?.artifacts ?? null)}`);
  } finally {
    if (targetProcess) {
      targetProcess.kill();
      targetProcess = null;
    }
  }

  console.log(`\n验收结果：${checks.length - failed}/${checks.length} 通过`);
  if (failed > 0) process.exitCode = 1;
}

await main();
