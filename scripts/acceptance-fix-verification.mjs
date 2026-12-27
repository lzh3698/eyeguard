// E-303 修复验证闭环验收：真实 Edge 生成修复前 Bug 运行与修复后运行，
// 验证原步骤覆盖、问题消失、无回归、证据不足不判定修复、基线/回归通过且不自动关闭历史。
import { spawn } from 'node:child_process';
import http from 'node:http';
import { access, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const cli = path.join(root, 'dist', 'cli', 'index.js');
const tempDir = path.join(root, '.tmp', 'acceptance-fix-verification');
const sitePort = Number(process.env.EYEGUARD_FIX_SITE_PORT ?? '5381');
const mockPort = Number(process.env.EYEGUARD_FIX_MOCK_PORT ?? '5382');
const baseUrl = `http://127.0.0.1:${sitePort}`;
const mockBase = `http://127.0.0.1:${mockPort}`;
const checks = [];
let failed = 0;
let siteServer;
let mockServer;
const hits = new Map();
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
      if (url.pathname === '/mode') {
        fixedMode = url.searchParams.get('fixed') === '1';
        response.writeHead(200, { 'content-type': 'text/plain' });
        response.end('ok');
        return;
      }
      if (url.pathname === '/hit') {
        const key = url.searchParams.get('key') ?? '';
        hits.set(key, (hits.get(key) ?? 0) + 1);
        const fail = key === 'stable' ? !fixedMode : key === 'regress';
        response.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
        response.end(JSON.stringify({ key, fail }));
        return;
      }
      if (url.pathname === '/') {
        const body = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>修复验证按钮页</title></head><body>
<button id="stable" onclick="hit('stable')">稳定按钮</button>
<button id="other" onclick="hit('other')">其它按钮</button>
<button id="regress" onclick="hit('regress')">回归按钮</button>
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
            ? JSON.stringify({
              thought: `点击 ${selector}`,
              state_label: '按钮页',
              action: { type: 'click', selector },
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
  goal: 修复验证闭环验收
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
    name: fix-mock
    kind: openai-compatible
    model: mock-fix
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
  const reset = await fetch(`${baseUrl}/reset`);
  if (!reset.ok) throw new Error(`站点重置失败：${reset.status}`);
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
  return entries
    .filter((entry) => entry.isDirectory() && entry.name.startsWith(`${project}-`))
    .map((entry) => entry.name)
    .sort();
}

async function runExplore(project, configPath) {
  const before = new Set(await runDirList(project));
  const proc = await runCli(['explore', project, '--config', configPath]);
  const after = await runDirList(project);
  const created = after.filter((name) => !before.has(name));
  if (created.length !== 1) {
    return { proc, runId: null, runDir: null, result: null };
  }
  const runId = created[0];
  const runDir = path.join(tempDir, '.eyeguard', 'runs', runId);
  const result = parseJson(await readFile(path.join(runDir, 'result.json'), 'utf8').catch(() => ''));
  return { proc, runId, runDir, result };
}

async function runVerifyFix(configPath, beforeRunId, afterRunId, extra = []) {
  const proc = await runCli([
    'verify-fix',
    '--config', configPath,
    '--before', beforeRunId,
    '--after', afterRunId,
    ...extra,
  ]);
  return { proc, report: parseJson(proc.stdout) };
}

async function main() {
  await rm(tempDir, { recursive: true, force: true });
  await mkdir(tempDir, { recursive: true });
  siteServer = await startSite();
  mockServer = await startMock();

  const project = 'acceptance-fix-verify';
  const configPath = path.join(tempDir, `${project}.yaml`);
  await writeFile(configPath, configYaml(project), 'utf8');

  // 1) 修复前稳定缺陷
  await configure(['#stable'], false);
  const before = await runExplore(project, configPath);
  const beforeBug = before.result?.explore?.bugs?.[0];
  record('E-303 修复前运行稳定重现 Bug', before.proc.status === 2
    && before.result?.explore?.status === 'explored'
    && before.result?.verdict === 'blocked'
    && before.result?.explore?.bugs?.length === 1
    && beforeBug?.verification === 'reproduced'
    && beforeBug?.stability === 'stable'
    && await exists(path.join(before.runDir, beforeBug?.evidence?.trace ?? 'missing')),
  `exit=${before.proc.status} run=${before.runId} bug=${beforeBug?.verification}/${beforeBug?.stability} ${tail(before.proc.stderr, 160)}`);

  // 2) 修复后运行未覆盖原复现步骤：证据不足，不得判定修复
  await configure(['#other'], true);
  const afterMissing = await runExplore(project, configPath);
  record('E-303 修复后运行完成但未点击原步骤', afterMissing.proc.status === 0
    && afterMissing.result?.verdict === 'pass'
    && afterMissing.result?.explore?.bugs?.length === 0
    && (afterMissing.result?.explore?.steps ?? []).some((step) => step.action.includes('#other'))
    && !(afterMissing.result?.explore?.steps ?? []).some((step) => step.action.includes('#stable')),
  `exit=${afterMissing.proc.status} steps=${JSON.stringify((afterMissing.result?.explore?.steps ?? []).map((step) => step.action))}`);
  const missing = await runVerifyFix(configPath, before.runId, afterMissing.runId, ['--json']);
  record('E-303 原复现步骤未覆盖判定 insufficient_evidence', missing.proc.status === 1
    && missing.report?.schema === 'eyeguard.fix-verification/1'
    && missing.report?.decision === 'insufficient_evidence'
    && missing.report?.eligibleForAutoClose === false
    && missing.report?.bugs?.[0]?.stepsCovered === false
    && missing.report?.bugs?.[0]?.issues?.some((item) => item.code === 'original_step_not_covered'),
  `exit=${missing.proc.status} decision=${missing.report?.decision} issues=${JSON.stringify(missing.report?.bugs?.[0]?.issues ?? [])} ${tail(missing.proc.stderr, 160)}`);

  // 3) 修复后运行覆盖原步骤且缺陷消失、无回归、无基线变化：verified_fixed
  await configure(['#stable'], true);
  const afterFixed = await runExplore(project, configPath);
  record('E-303 修复后运行覆盖原最小步骤且问题消失', afterFixed.proc.status === 0
    && afterFixed.result?.verdict === 'pass'
    && afterFixed.result?.explore?.status === 'explored'
    && afterFixed.result?.explore?.bugs?.length === 0
    && (afterFixed.result?.explore?.steps ?? []).some((step) => step.action === '点击 #stable')
    && await exists(path.join(afterFixed.runDir, 'evidence.json')),
  `exit=${afterFixed.proc.status} steps=${JSON.stringify((afterFixed.result?.explore?.steps ?? []).map((step) => step.action))}`);
  const historyPath = path.join(tempDir, '.eyeguard', 'bug-history.json');
  const historyBefore = await readFile(historyPath, 'utf8');
  const outFile = path.join(tempDir, 'fix-verification.json');
  const fixed = await runVerifyFix(configPath, before.runId, afterFixed.runId, ['--json', '--out', outFile]);
  const historyAfter = await readFile(historyPath, 'utf8');
  const saved = parseJson(await readFile(outFile, 'utf8').catch(() => ''));
  record('E-303 修复验证判定 verified_fixed 且覆盖步骤/回归/基线', fixed.proc.status === 0
    && fixed.report?.decision === 'verified_fixed'
    && fixed.report?.eligibleForAutoClose === true
    && fixed.report?.summary?.verifiedFixed === 1
    && fixed.report?.bugs?.[0]?.stepsCovered === true
    && fixed.report?.bugs?.[0]?.stepCoverage?.[0]?.matchedAction === '点击 #stable'
    && fixed.report?.bugs?.[0]?.stillPresent === false
    && fixed.report?.regression?.passed === true
    && fixed.report?.baseline?.passed === true
    && saved?.decision === 'verified_fixed',
  `exit=${fixed.proc.status} decision=${fixed.report?.decision} summary=${JSON.stringify(fixed.report?.summary ?? null)} ${tail(fixed.proc.stderr, 160)}`);
  record('E-303 修复验证不修改 Bug 历史、不自动关闭', historyBefore === historyAfter
    && fixed.report?.boundary?.includes('不自动关闭')
    && fixed.report?.bugs?.[0]?.eligibleForAutoClose === true,
  `historyUnchanged=${historyBefore === historyAfter}`);
  const textProc = await runVerifyFix(configPath, before.runId, afterFixed.runId);
  record('E-303 修复验证文本输出包含结论与边界', textProc.proc.status === 0
    && textProc.proc.stdout.includes('已验证修复')
    && textProc.proc.stdout.includes('原复现步骤覆盖')
    && textProc.proc.stdout.includes('不自动关闭'),
  tail(textProc.proc.stdout, 260));

  // 4) 修复后引入新回归：判定 regressed，不判定修复
  const regProject = 'acceptance-fix-regression';
  const regConfig = path.join(tempDir, `${regProject}.yaml`);
  await writeFile(regConfig, configYaml(regProject), 'utf8');
  await configure(['#stable'], false);
  const regBefore = await runExplore(regProject, regConfig);
  await configure(['#stable', '#regress'], true);
  const regAfter = await runExplore(regProject, regConfig);
  const regVerify = await runVerifyFix(regConfig, regBefore.runId, regAfter.runId, ['--json']);
  record('E-303 修复后新增 Bug 判定 regressed 并列出回归证据', regAfter.result?.explore?.bugs?.length === 1
    && regAfter.result?.explore?.bugs?.[0]?.description?.includes('regress-error')
    && regVerify.proc.status === 1
    && regVerify.report?.decision === 'regressed'
    && regVerify.report?.summary?.regressed === 1
    && regVerify.report?.bugs?.[0]?.decision === 'regressed'
    && regVerify.report?.bugs?.[0]?.stepsCovered === true
    && regVerify.report?.bugs?.[0]?.stillPresent === false
    && regVerify.report?.regression?.passed === false
    && (regVerify.report?.regression?.newBugs ?? []).length >= 1
    && regVerify.report?.eligibleForAutoClose === false,
  `exit=${regVerify.proc.status} decision=${regVerify.report?.decision} newBugs=${JSON.stringify(regVerify.report?.regression?.newBugs ?? [])} ${tail(regVerify.proc.stderr, 160)}`);

  // 5) CLI 非法输入：同一运行 / 未知运行失败闭合退出 2
  const sameRun = await runVerifyFix(configPath, afterFixed.runId, afterFixed.runId, ['--json']);
  const unknownRun = await runVerifyFix(configPath, before.runId, 'run-not-exist', ['--json']);
  record('E-303 同一运行或未知运行失败闭合退出 2', sameRun.proc.status === 2
    && sameRun.proc.stderr.includes('不能是同一个运行目录')
    && unknownRun.proc.status === 2
    && (unknownRun.proc.stderr.includes('找不到项目') || unknownRun.proc.stderr.includes('找不到运行结果'))
    && !unknownRun.proc.stdout.trim(),
  `same=${sameRun.proc.status}:${tail(sameRun.proc.stderr, 80)} unknown=${unknownRun.proc.status}:${tail(unknownRun.proc.stderr, 80)}`);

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