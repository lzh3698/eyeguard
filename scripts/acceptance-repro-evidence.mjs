// E-302 自动复现与最小化验收：真实 Edge 多次重放、稳定/不稳定/未复现分类、
// 最小复现步骤、trace/console/network/run.log/截图/视频证据与报告展示。
import { spawn } from 'node:child_process';
import http from 'node:http';
import { access, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const cli = path.join(root, 'dist', 'cli', 'index.js');
const tempDir = path.join(root, '.tmp', 'acceptance-repro-evidence');
const sitePort = Number(process.env.EYEGUARD_REPRO_SITE_PORT ?? '5371');
const mockPort = Number(process.env.EYEGUARD_REPRO_MOCK_PORT ?? '5372');
const baseUrl = `http://127.0.0.1:${sitePort}`;
const mockBase = `http://127.0.0.1:${mockPort}`;
const checks = [];
let failed = 0;
let siteServer;
let mockServer;
const hits = new Map();
let mockConfig = { selector: '#stable', step: 0 };

function record(name, ok, detail = '') {
  checks.push({ name, ok, detail });
  if (!ok) failed += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` - ${detail}` : ''}`);
}

function bugCardOf(html) {
  const start = html.indexOf('<article class="bug');
  if (start < 0) return '';
  const end = html.indexOf('</article>', start);
  return end < 0 ? html.slice(start) : html.slice(start, end + '</article>'.length);
}

function tail(text, limit = 500) {
  const value = String(text ?? '').trim();
  return value.length <= limit ? value : value.slice(-limit);
}

function parseJsonFile(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

async function exists(target) {
  try {
    await access(target);
    return true;
  } catch {
    return false;
  }
}

function runCli(args, cwd = tempDir, timeout = 240000) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [cli, ...args], {
      cwd,
      env: { ...process.env, NO_COLOR: '1' },
      windowsHide: true,
    });
    let stdout = '';
    let stderr = '';
    let timer;
    child.stdout.on('data', (chunk) => { stdout += chunk.toString(); });
    child.stderr.on('data', (chunk) => { stderr += chunk.toString(); });
    timer = setTimeout(() => {
      child.kill('SIGKILL');
      resolve({ status: 124, stdout, stderr: `${stderr}\n超时 ${timeout}ms` });
    }, timeout);
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ status: code ?? 1, stdout, stderr });
    });
    child.on('error', (error) => {
      clearTimeout(timer);
      resolve({ status: 1, stdout, stderr: `${stderr}\n${error.message}` });
    });
  });
}

function failFor(key, count) {
  if (key === 'stable') return true;
  if (key === 'flaky') return count === 1 || count === 2 || count === 4;
  if (key === 'never') return count === 1;
  return false;
}

function startSite() {
  return new Promise((resolve) => {
    const server = http.createServer((request, response) => {
      const url = new URL(request.url ?? '/', baseUrl);
      if (url.pathname === '/favicon.ico') {
        response.writeHead(204);
        response.end();
        return;
      }
      if (url.pathname === '/reset') {
        hits.clear();
        response.writeHead(200, { 'content-type': 'text/plain' });
        response.end('ok');
        return;
      }
      if (url.pathname === '/hit') {
        const key = url.searchParams.get('key') ?? '';
        const count = (hits.get(key) ?? 0) + 1;
        hits.set(key, count);
        response.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
        response.end(JSON.stringify({ key, count, fail: failFor(key, count) }));
        return;
      }
      if (url.pathname === '/') {
        const body = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>复现证据按钮页</title></head><body>
<button id="stable" onclick="hit('stable')">稳定按钮</button>
<button id="flaky" onclick="hit('flaky')">偶发按钮</button>
<button id="never" onclick="hit('never')">瞬时按钮</button>
<script>
function hit(key) {
  var xhr = new XMLHttpRequest();
  xhr.open('GET', '/hit?key=' + key, false);
  xhr.send();
  var data = JSON.parse(xhr.responseText);
  if (data.fail) console.error(key + '-error');
}
</script></body></html>`;
        response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
        response.end(body);
        return;
      }
      response.writeHead(404, { 'content-type': 'text/plain' });
      response.end('not found');
    });
    server.listen(sitePort, '127.0.0.1', () => resolve(server));
  });
}

function startMock() {
  return new Promise((resolve) => {
    const server = http.createServer((request, response) => {
      if (request.method === 'POST' && request.url === '/mock-config') {
        let raw = '';
        request.on('data', (chunk) => { raw += chunk.toString(); });
        request.on('end', () => {
          const parsed = parseJsonFile(raw) ?? {};
          mockConfig = { selector: parsed.selector ?? '#stable', step: 0 };
          response.writeHead(200, { 'content-type': 'application/json' });
          response.end('{"ok":true}');
        });
        return;
      }
      if (request.method === 'POST' && /\/chat\/completions$/.test(request.url ?? '')) {
        let raw = '';
        request.on('data', (chunk) => { raw += chunk.toString(); });
        request.on('end', () => {
          mockConfig.step += 1;
          const content = mockConfig.step === 1
            ? JSON.stringify({
              thought: `点击 ${mockConfig.selector}`,
              state_label: '按钮页',
              action: { type: 'click', selector: mockConfig.selector },
              findings: [],
            })
            : JSON.stringify({ thought: '结束', state_label: '按钮页', action: { type: 'finish' }, findings: [] });
          response.writeHead(200, { 'content-type': 'application/json' });
          response.end(JSON.stringify({
            choices: [{ message: { role: 'assistant', content } }],
            usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
          }));
        });
        return;
      }
      response.writeHead(404, { 'content-type': 'application/json' });
      response.end('{}');
    });
    server.listen(mockPort, '127.0.0.1', () => resolve(server));
  });
}

function configYaml(project, recordVideo) {
  return `project: ${project}
type: web
base_url: ${baseUrl}
browser: msedge
headless: true
viewport:
  width: 1280
  height: 720
record:
  video: false
  keyframes: 0
capture:
  console_errors: true
  network_failures: true
  ignore_network_patterns: []
  full_page: false
  stabilize: false
  timeout_ms: 30000
gate:
  allow_unknown: false
  require_all_checks_compiled: true
  coverage: {}
explorer:
  enabled: true
  goal: 自动复现与证据验收
  strategy: state-machine
  allow_combinations: false
  record_video: ${recordVideo}
  settle_ms: 250
  max_elements: 40
  invariant_checks: []
  verify_repro: true
  chaos:
    enabled: false
  budget:
    max_steps: 5
    max_minutes: 5
    max_tokens: 200000
  provider:
    name: repro-mock
    kind: openai-compatible
    model: mock-repro
    base_url: ${mockBase}
    timeout_ms: 5000
    max_tokens: 200
    temperature: 0
scenes: []
`;
}

async function resetScenario(selector) {
  const reset = await fetch(`${baseUrl}/reset`);
  if (!reset.ok) throw new Error(`站点重置失败：${reset.status}`);
  const configured = await fetch(`${mockBase}/mock-config`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ selector }),
  });
  if (!configured.ok) throw new Error(`mock 配置失败：${configured.status}`);
}

async function readRunArtifacts(project) {
  const runsDir = path.join(tempDir, '.eyeguard', 'runs');
  const entries = await readdir(runsDir, { withFileTypes: true }).catch(() => []);
  const dirs = entries
    .filter((entry) => entry.isDirectory() && entry.name.startsWith(`${project}-`))
    .map((entry) => entry.name)
    .sort();
  const runId = dirs[dirs.length - 1];
  if (!runId) return null;
  const runDir = path.join(runsDir, runId);
  const result = parseJsonFile(await readFile(path.join(runDir, 'result.json'), 'utf8').catch(() => ''));
  const md = await readFile(path.join(runDir, 'report.md'), 'utf8').catch(() => '');
  const html = await readFile(path.join(runDir, 'report.html'), 'utf8').catch(() => '');
  return { runId, runDir, result, md, html };
}

async function runScenario(project, selector, recordVideo = false) {
  const configPath = path.join(tempDir, `${project}.yaml`);
  await writeFile(configPath, configYaml(project, recordVideo), 'utf8');
  await resetScenario(selector);
  const proc = await runCli(['explore', project, '--config', configPath]);
  const artifacts = await readRunArtifacts(project);
  return { proc, ...artifacts };
}

async function evidenceFilesExist(runDir, bug) {
  const evidence = bug?.evidence;
  if (!evidence) return false;
  const files = [evidence.trace, evidence.console, evidence.network, evidence.runLog, ...evidence.screenshots];
  for (const file of files) {
    if (!(await exists(path.join(runDir, file)))) return false;
  }
  return evidence.screenshots.length >= 3;
}

async function main() {
  await rm(tempDir, { recursive: true, force: true });
  await mkdir(tempDir, { recursive: true });
  siteServer = await startSite();
  mockServer = await startMock();

  // 1) 稳定复现：真实缺陷，3 次重放一致，最小化并可复现视频/截图/日志证据
  const stable = await runScenario('acceptance-repro-stable', '#stable', true);
  const stableExplore = stable?.result?.explore;
  const stableBug = stableExplore?.bugs?.[0];
  record('E-302 稳定缺陷：3 次重放一致并阻断', stable?.proc?.status === 2
    && stableExplore?.status === 'explored'
    && stableExplore?.verdict === 'blocked'
    && stableExplore?.findings?.length === 1
    && stableExplore?.findings?.[0]?.source === 'deterministic'
    && stableExplore?.bugs?.length === 1
    && stableBug?.verification === 'reproduced'
    && stableBug?.reproducible === true
    && stableBug?.stability === 'stable'
    && stableBug?.attempts >= 3
    && stableBug?.replayResults?.length === 3
    && stableBug?.replayResults?.every((item) => item.result === 'reproduced'),
  `exit=${stable?.proc?.status} verdict=${stableExplore?.verdict} stability=${stableBug?.stability} attempts=${stableBug?.attempts} ${tail(stable?.proc?.stderr, 160)}`);
  record('E-302 稳定缺陷保存最小复现步骤与完整证据文件', Array.isArray(stableBug?.minimizedSteps)
    && stableBug.minimizedSteps.length >= 1
    && await evidenceFilesExist(stable.runDir, stableBug),
  `steps=${JSON.stringify(stableBug?.minimizedSteps)} evidence=${JSON.stringify(stableBug?.evidence ?? null)}`);
  const stableTrace = parseJsonFile(await readFile(path.join(stable.runDir, stableBug?.evidence?.trace ?? 'missing'), 'utf8').catch(() => ''));
  const stableConsole = parseJsonFile(await readFile(path.join(stable.runDir, stableBug?.evidence?.console ?? 'missing'), 'utf8').catch(() => ''));
  const stableNetwork = parseJsonFile(await readFile(path.join(stable.runDir, stableBug?.evidence?.network ?? 'missing'), 'utf8').catch(() => ''));
  const stableLog = await readFile(path.join(stable.runDir, stableBug?.evidence?.runLog ?? 'missing'), 'utf8').catch(() => '');
  const stableBugJson = parseJsonFile(await readFile(path.join(stable.runDir, `bugs/${stableBug?.id}.json`), 'utf8').catch(() => ''));
  record('E-302 trace/控制台/网络/运行日志内容可复核', stableTrace?.schema_version === 'eyeguard.bug-trace/1'
    && stableTrace?.attempts === stableBug?.attempts
    && stableTrace?.attempts_log?.length === stableBug?.attempts
    && stableTrace?.attempts_log?.[0]?.result === 'reproduced'
    && stableConsole?.schema_version === 'eyeguard.bug-console/1'
    && stableConsole?.attempts?.[0]?.console_errors?.some((item) => item.text.includes('stable-error'))
    && stableConsole?.attempts?.[0]?.page_errors?.length === 0
    && stableNetwork?.schema_version === 'eyeguard.bug-network/1'
    && stableNetwork?.attempts?.[0]?.network_failures?.length === 0
    && stableNetwork?.attempts?.[0]?.requests?.some((item) => item.url.includes('/hit?key=stable'))
    && stableLog.includes('verification=reproduced')
    && stableLog.includes('result=reproduced'),
  `trace=${stableTrace?.attempts_log?.length} console=${stableConsole?.attempts?.[0]?.console_errors?.length} requests=${stableNetwork?.attempts?.[0]?.requests?.length}`);
  record('E-302 Bug 单回写 stability/replay_runs/证据路径', stableBugJson?.schema_version === 'eyeguard.bug/2'
    && stableBugJson?.reproducible === true
    && stableBugJson?.verification === 'reproduced'
    && stableBugJson?.stability === 'stable'
    && stableBugJson?.replay_runs?.length === 3
    && stableBugJson?.evidence?.trace === stableBug?.evidence?.trace
    && stableBugJson?.evidence?.replay_screenshots?.length >= 3,
  JSON.stringify(stableBugJson?.evidence ?? null));
  const stableVideo = stableBug?.evidence?.video ?? stableBug?.videoClip;
  record('E-302 探索视频作为 Bug 证据保存', stableExplore?.recording?.status === 'recorded'
    && Boolean(stableVideo)
    && /\.webm$/.test(stableVideo)
    && await exists(path.join(stable.runDir, stableVideo)),
  `recording=${stableExplore?.recording?.status} video=${stableVideo}`);
  record('E-302 稳定缺陷报告展示最小步骤、稳定性与证据路径', stable.md.includes('重放通过')
    && stable.md.includes('稳定性 稳定复现')
    && stable.md.includes('trace.json')
    && stable.md.includes(stableBug?.evidence?.trace)
    && stable.html.includes('稳定性：稳定复现')
    && stable.html.includes('Trace：')
    && stable.html.includes('重放截图：')
    && bugCardOf(stable.html).includes('ok-text'),
  `md=${stable.md.length} html=${stable.html.length}`);

  // 2) 环境 flaky：重放结果不一致，显式降级为需复核，不冒充确定缺陷阻断
  const flaky = await runScenario('acceptance-repro-flaky', '#flaky');
  const flakyExplore = flaky?.result?.explore;
  const flakyBug = flakyExplore?.bugs?.[0];
  const flakyResults = flakyBug?.replayResults?.map((item) => item.result) ?? [];
  record('E-302 不稳定复现：结果不一致并降级需复核而非阻断', flaky?.proc?.status === 1
    && flakyExplore?.status === 'explored'
    && flakyExplore?.verdict === 'needs_review'
    && flakyExplore?.findings?.[0]?.source === 'deterministic'
    && flakyExplore?.bugs?.length === 1
    && flakyBug?.verification === 'unstable'
    && flakyBug?.reproducible === false
    && flakyBug?.stability === 'unstable'
    && flakyBug?.attempts === 3
    && flakyResults.includes('reproduced')
    && flakyResults.includes('not_reproduced')
    && flakyExplore?.reasons?.some((reason) => reason.includes('未稳定复现') && reason.includes('不稳定 1')),
  `exit=${flaky?.proc?.status} verdict=${flakyExplore?.verdict} stability=${flakyBug?.stability} results=${JSON.stringify(flakyResults)} ${tail(flaky?.proc?.stderr, 160)}`);
  record('E-302 不稳定缺陷不冒充最小化/确定缺陷且证据完整', flakyBug?.minimizedSteps === undefined
    && await evidenceFilesExist(flaky.runDir, flakyBug)
    && !bugCardOf(flaky?.html ?? '').includes('ok-text'),
  `minimized=${JSON.stringify(flakyBug?.minimizedSteps)} card=${bugCardOf(flaky?.html ?? '').slice(0, 160)}`);
  const flakyTrace = parseJsonFile(await readFile(path.join(flaky.runDir, flakyBug?.evidence?.trace ?? 'missing'), 'utf8').catch(() => ''));
  const flakyConsole = parseJsonFile(await readFile(path.join(flaky.runDir, flakyBug?.evidence?.console ?? 'missing'), 'utf8').catch(() => ''));
  const flakyLog = await readFile(path.join(flaky.runDir, flakyBug?.evidence?.runLog ?? 'missing'), 'utf8').catch(() => '');
  const flakyBugJson = parseJsonFile(await readFile(path.join(flaky.runDir, `bugs/${flakyBug?.id}.json`), 'utf8').catch(() => ''));
  record('E-302 不稳定证据 trace/控制台/日志逐次记录差异', flakyTrace?.stability === 'unstable'
    && flakyTrace?.attempts_log?.length === 3
    && flakyTrace?.attempts_log?.some((item) => item.result === 'reproduced')
    && flakyTrace?.attempts_log?.some((item) => item.result !== 'reproduced')
    && flakyConsole?.attempts?.some((item) => item.result === 'reproduced' && item.console_errors?.some((entry) => entry.text.includes('flaky-error')))
    && flakyConsole?.attempts?.some((item) => item.result === 'not_reproduced' && item.console_errors?.length === 0)
    && flakyLog.includes('verification=unstable')
    && flakyBugJson?.verification === 'unstable'
    && flakyBugJson?.reproducible === false
    && flakyBugJson?.stability === 'unstable',
  `results=${JSON.stringify(flakyTrace?.attempts_log?.map((item) => item.result) ?? [])}`);
  record('E-302 不稳定报告显式标注需复核并保留证据路径', flaky.md.includes('不稳定（需复核）')
    && flaky.md.includes('稳定性 不稳定（需复核）')
    && flaky.md.includes(flakyBug?.evidence?.trace)
    && flaky.html.includes('不稳定（需复核）')
    && flaky.html.includes('需人工复核')
    && flaky.html.includes('Trace：'),
  `md=${flaky.md.length} html=${flaky.html.length}`);

  // 3) 连续未复现：首轮发现后 3 次重放均未复现，显式 not_reproduced/需复核
  const never = await runScenario('acceptance-repro-never', '#never');
  const neverExplore = never?.result?.explore;
  const neverBug = neverExplore?.bugs?.[0];
  record('E-302 连续未复现：显式 not_reproduced 并降级需复核', never?.proc?.status === 1
    && neverExplore?.status === 'explored'
    && neverExplore?.verdict === 'needs_review'
    && neverExplore?.bugs?.length === 1
    && neverBug?.verification === 'not_reproduced'
    && neverBug?.reproducible === false
    && neverBug?.stability === 'not_reproduced'
    && neverBug?.attempts === 3
    && neverBug?.replayResults?.every((item) => item.result === 'not_reproduced'),
  `exit=${never?.proc?.status} verdict=${neverExplore?.verdict} verification=${neverBug?.verification} attempts=${neverBug?.attempts} ${tail(never?.proc?.stderr, 160)}`);
  const neverLog = await readFile(path.join(never.runDir, neverBug?.evidence?.runLog ?? 'missing'), 'utf8').catch(() => '');
  const neverBugJson = parseJsonFile(await readFile(path.join(never.runDir, `bugs/${neverBug?.id}.json`), 'utf8').catch(() => ''));
  record('E-302 连续未复现仍保存完整证据与日志', await evidenceFilesExist(never.runDir, neverBug)
    && neverLog.includes('verification=not_reproduced')
    && neverBugJson?.verification === 'not_reproduced'
    && neverBugJson?.stability === 'not_reproduced'
    && neverBugJson?.evidence?.replay_screenshots?.length === 3,
  `evidence=${JSON.stringify(neverBug?.evidence ?? null)}`);
  record('E-302 连续未复现报告区分“重放未复现/连续未复现”与需复核', never.md.includes('重放未复现')
    && never.md.includes('连续未复现')
    && never.md.includes(neverBug?.evidence?.trace)
    && never.html.includes('稳定性：连续未复现')
    && never.html.includes('需人工复核')
    && !bugCardOf(never.html).includes('ok-text'),
  `md=${never.md.length} html=${never.html.length}`);

  console.log(`\n验收结果：${checks.length - failed}/${checks.length} 通过`);
  if (failed > 0) {
    console.log('失败项：');
    for (const check of checks.filter((item) => !item.ok)) {
      console.log(`- ${check.name}${check.detail ? `：${check.detail}` : ''}`);
    }
    process.exitCode = 1;
  }
}

try {
  await main();
} finally {
  await new Promise((resolve) => siteServer ? siteServer.close(() => resolve()) : resolve());
  await new Promise((resolve) => mockServer ? mockServer.close(() => resolve()) : resolve());
}
