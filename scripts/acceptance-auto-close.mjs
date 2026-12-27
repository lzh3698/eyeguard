// E-305 自动归并与受控自动关闭验收：真实 Edge 复现已知模式 → 修复后仅已知复发模式自动关闭；
// 未覆盖原步骤不关闭；未知新模式升级人工；台账保留证据链/复核到期/幂等；不把未再出现写成已修复。
import { spawn } from 'node:child_process';
import http from 'node:http';
import { access, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const cli = path.join(root, 'dist', 'cli', 'index.js');
const tempDir = path.join(root, '.tmp', 'acceptance-auto-close');
const sitePort = Number(process.env.EYEGUARD_AUTOCLOSE_SITE_PORT ?? '5401');
const mockPort = Number(process.env.EYEGUARD_AUTOCLOSE_MOCK_PORT ?? '5402');
const baseUrl = `http://127.0.0.1:${sitePort}`;
const mockBase = `http://127.0.0.1:${mockPort}`;
const checks = [];
let failed = 0;
let siteServer;
let mockServer;
let fixedMode = false;
let mockConfig = { actions: [], step: 0 };

function record(name, ok, detail = '') {
  checks.push({ name, ok, detail });
  if (!ok) failed += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` - ${detail}` : ''}`);
}

function tail(text, limit = 500) {
  const value = String(text ?? '').trim();
  return value.length <= limit ? value : value.slice(-limit);
}

function parseJson(text) {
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

function runCli(args, timeout = 240000) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [cli, ...args], {
      cwd: tempDir,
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
      resolve({ status: code ?? 0, stdout, stderr });
    });
    child.on('error', (error) => {
      clearTimeout(timer);
      resolve({ status: 1, stdout, stderr: `${stderr}\n${error.message}` });
    });
  });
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
        response.writeHead(200, { 'content-type': 'text/plain' });
        response.end('ok');
        return;
      }
      if (url.pathname === '/mode') {
        fixedMode = url.searchParams.get('fixed') === '1';
        response.writeHead(200, { 'content-type': 'text/plain' });
        response.end('ok');
        return;
      }
      if (url.pathname === '/') {
        const body = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>自动关闭按钮页</title></head><body>
<button id="stable" onclick="hitStable(this)">稳定按钮</button>
<button id="other" onclick="hitOther(this)">其它按钮</button>
<script>
function hitStable(el) {
  if (${fixedMode ? 'true' : 'false'}) { el.textContent = '已结算'; document.body.dataset.fixed = '1'; }
  else { console.error('stable-error'); }
}
function hitOther(el) { el.textContent = '已点击'; document.body.dataset.other = '1'; }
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
          const parsed = parseJson(raw) ?? {};
          mockConfig = { actions: Array.isArray(parsed.actions) ? parsed.actions : [], step: 0 };
          response.writeHead(200, { 'content-type': 'application/json' });
          response.end('{"ok":true}');
        });
        return;
      }
      if (request.method === 'POST' && /\/chat\/completions$/.test(request.url ?? '')) {
        let raw = '';
        request.on('data', (chunk) => { raw += chunk.toString(); });
        request.on('end', () => {
          const selector = mockConfig.actions[mockConfig.step];
          mockConfig.step += 1;
          const content = selector
            ? JSON.stringify({ thought: `点击 ${selector}`, state_label: '按钮页', action: { type: 'click', selector }, findings: [] })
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

function configYaml(project) {
  return `project: ${project}
type: web
base_url: ${baseUrl}
browser: msedge
headless: true
viewport:
  width: 1280
  height: 720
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
  goal: 自动关闭验收
  strategy: state-machine
  allow_combinations: false
  record_video: false
  settle_ms: 250
  max_elements: 40
  invariant_checks: []
  verify_repro: true
  chaos:
    enabled: false
  budget:
    max_steps: 6
    max_minutes: 5
    max_tokens: 200000
  provider:
    name: close-mock
    kind: openai-compatible
    model: mock-close
    base_url: ${mockBase}
    timeout_ms: 5000
    max_tokens: 200
    temperature: 0
scenes: []
`;
}

async function configure(actions, fixed) {
  const mode = await fetch(`${baseUrl}/mode?fixed=${fixed ? '1' : '0'}`);
  if (!mode.ok) throw new Error(`站点模式配置失败：${mode.status}`);
  await fetch(`${baseUrl}/reset`);
  const configured = await fetch(`${mockBase}/mock-config`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ actions }),
  });
  if (!configured.ok) throw new Error(`mock 配置失败：${configured.status}`);
}

async function runDirList(project) {
  const runsDir = path.join(tempDir, '.eyeguard', 'runs');
  const entries = await readdir(runsDir, { withFileTypes: true }).catch(() => []);
  return entries.filter((entry) => entry.isDirectory() && entry.name.startsWith(`${project}-`)).map((entry) => entry.name).sort();
}

async function runExplore(project, configPath) {
  const before = new Set(await runDirList(project));
  const proc = await runCli(['explore', project, '--config', configPath]);
  const after = await runDirList(project);
  const created = after.filter((name) => !before.has(name));
  const runId = created[0] ?? null;
  const runDir = runId ? path.join(tempDir, '.eyeguard', 'runs', runId) : null;
  const result = runDir ? parseJson(await readFile(path.join(runDir, 'result.json'), 'utf8').catch(() => '')) : null;
  return { proc, runId, runDir, result };
}

async function runAutoClose(configPath, beforeRun, afterRun, extra = []) {
  const proc = await runCli(['auto-close', '--config', configPath, '--before', beforeRun, '--after', afterRun, ...extra]);
  return { proc, report: parseJson(proc.stdout) };
}

async function main() {
  await rm(tempDir, { recursive: true, force: true });
  await mkdir(tempDir, { recursive: true });
  siteServer = await startSite();
  mockServer = await startMock();
  const project = 'acceptance-auto-close';
  const configPath = path.join(tempDir, `${project}.yaml`);
  await writeFile(configPath, configYaml(project), 'utf8');

  // 第一次、第二次都复现 -> 已知复发模式
  await configure(['#stable'], false);
  const first = await runExplore(project, configPath);
  await configure(['#stable'], false);
  const second = await runExplore(project, configPath);
  const beforeBug = second.result?.explore?.bugs?.[0];
  record('E-305 连续两次复现形成已知复发模式 Bug', first.proc.status === 2
    && second.proc.status === 2
    && beforeBug?.verification === 'reproduced'
    && beforeBug?.stability === 'stable'
    && beforeBug?.historyStatus === 'recurring'
    && (beforeBug?.historyOccurrences ?? 0) >= 2,
  `exit=${first.proc.status}/${second.proc.status} history=${beforeBug?.historyStatus}/${beforeBug?.historyOccurrences}`);
  await configure(['#other'], true);
  const afterMissing = await runExplore(project, configPath);
  await configure(['#stable'], true);
  const afterFixed = await runExplore(project, configPath);

  // 证据不足（未覆盖原步骤）不得关闭
  const historyPath = path.join(tempDir, '.eyeguard', 'bug-history.json');
  const historyBefore = await readFile(historyPath, 'utf8');
  const kept = await runAutoClose(configPath, second.runId, afterMissing.runId, ['--apply', '--json']);
  record('E-305 未覆盖原复现步骤保持开放且不写关闭台账', kept.proc.status === 1
    && kept.report?.summary?.keptOpen === 1
    && kept.report?.summary?.autoClosed === 0
    && kept.report?.records?.[0]?.verifyDecision === 'insufficient_evidence'
    && kept.report?.records?.[0]?.action === 'kept_open'
    && kept.report?.verdictImpact === 'needs_review'
    && !(await exists(path.join(tempDir, '.eyeguard', 'bug-closures.json'))),
  `exit=${kept.proc.status} verify=${kept.report?.records?.[0]?.verifyDecision} ${tail(kept.proc.stderr, 160)}`);

  // 预演不写台账
  const preview = await runAutoClose(configPath, second.runId, afterFixed.runId, ['--json']);
  record('E-305 预演仅输出计划关闭不写台账', preview.proc.status === 0
    && preview.report?.applied === false
    && preview.report?.summary?.plannedClose === 1
    && preview.report?.summary?.autoClosed === 0
    && !(await exists(path.join(tempDir, '.eyeguard', 'bug-closures.json'))),
  `exit=${preview.proc.status} planned=${preview.report?.summary?.plannedClose}`);
  const textPreview = await runAutoClose(configPath, second.runId, afterFixed.runId);
  record('E-305 文本输出说明自动归并/边界', textPreview.proc.status === 0
    && textPreview.proc.stdout.includes('自动归并与受控自动关闭')
    && textPreview.proc.stdout.includes('计划关闭')
    && textPreview.proc.stdout.includes('绝不把“未再出现”写成“已修复”'),
  tail(textPreview.proc.stdout, 200));

  // 正式应用：已知复发模式 + verified_fixed + 完整证据链 -> 自动关闭
  const applied = await runAutoClose(configPath, second.runId, afterFixed.runId, ['--apply', '--json']);
  const ledgerPath = path.join(tempDir, '.eyeguard', 'bug-closures.json');
  const ledger = parseJson(await readFile(ledgerPath, 'utf8').catch(() => ''));
  const rec = applied.report?.records?.[0];
  const historyAfter = await readFile(historyPath, 'utf8');
  record('E-305 已知复发模式 + verified_fixed 自动关闭并保存证据链/复核到期', applied.proc.status === 0
    && applied.report?.summary?.autoClosed === 1
    && applied.report?.summary?.autoCloseAccuracy === 100
    && rec?.action === 'auto_closed'
    && rec?.status === 'closed'
    && rec?.patternKnown === true
    && rec?.verifyDecision === 'verified_fixed'
    && rec?.evidenceChain?.beforeTrace === beforeBug?.evidence?.trace
    && rec?.evidenceChain?.afterEvidence === 'evidence.json'
    && /^[a-f0-9]{32}$/.test(rec?.evidenceChain?.fixVerificationHash ?? '')
    && Boolean(rec?.reviewBy)
    && Date.parse(rec.reviewBy) - Date.parse(rec.closedAt) === 30 * 24 * 60 * 60 * 1000
    && ledger?.schema === 'eyguard.auto-closures/1'
    && ledger?.records?.length === 1
    && ledger?.records?.[0]?.status === 'closed',
  `exit=${applied.proc.status} summary=${JSON.stringify(applied.report?.summary ?? null)} ledger=${ledger?.records?.length ?? 0} ${tail(applied.proc.stderr, 140)}`);
  record('E-305 自动关闭不修改 Bug 历史且不把未再出现写成已修复', historyBefore === historyAfter
    && applied.report?.boundary?.includes('绝不把“未再出现”写成“已修复”'),
  `historyUnchanged=${historyBefore === historyAfter}`);
  const again = await runAutoClose(configPath, second.runId, afterFixed.runId, ['--apply', '--json']);
  const ledgerAgain = parseJson(await readFile(ledgerPath, 'utf8').catch(() => ''));
  record('E-305 重复自动关闭幂等且不重复写台账', again.proc.status === 0
    && again.report?.summary?.alreadyClosed === 1
    && again.report?.summary?.autoClosed === 0
    && again.report?.records?.[0]?.action === 'already_closed'
    && ledgerAgain?.records?.length === 1,
  `exit=${again.proc.status} already=${again.report?.summary?.alreadyClosed} ledger=${ledgerAgain?.records?.length ?? 0}`);

  // 未知新模式（首次出现即修复）升级人工
  const newProject = 'acceptance-auto-close-new';
  const newConfig = path.join(tempDir, `${newProject}.yaml`);
  await writeFile(newConfig, configYaml(newProject), 'utf8');
  await configure(['#stable'], false);
  const newBefore = await runExplore(newProject, newConfig);
  await configure(['#stable'], true);
  const newAfter = await runExplore(newProject, newConfig);
  const escalated = await runAutoClose(newConfig, newBefore.runId, newAfter.runId, ['--apply', '--json']);
  const newLedger = parseJson(await readFile(path.join(tempDir, '.eyeguard', 'bug-closures.json'), 'utf8').catch(() => ''));
  record('E-305 未知新模式升级人工不自动关闭', newBefore.result?.explore?.bugs?.[0]?.historyStatus === 'new'
    && escalated.proc.status === 1
    && escalated.report?.summary?.escalated === 1
    && escalated.report?.summary?.autoClosed === 0
    && escalated.report?.records?.[0]?.action === 'escalated'
    && escalated.report?.records?.[0]?.status === 'needs_review'
    && escalated.report?.records?.[0]?.patternKnown === false
    && escalated.report?.records?.[0]?.reason?.includes('未知新模式')
    && newLedger?.records?.some((item) => item.fingerprint === escalated.report?.records?.[0]?.fingerprint && item.status === 'needs_review'),
  `exit=${escalated.proc.status} summary=${JSON.stringify(escalated.report?.summary ?? null)} ${tail(escalated.proc.stderr, 140)}`);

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