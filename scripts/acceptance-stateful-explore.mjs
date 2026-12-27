import { spawn } from 'node:child_process';
import http from 'node:http';
import { createRequire } from 'node:module';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const cli = path.join(root, 'dist', 'cli', 'index.js');
const tempDir = path.join(root, '.tmp', 'acceptance-stateful-explore');
const sitePort = Number(process.env.EYEGUARD_STATEFUL_SITE_PORT ?? '5361');
const mockPort = Number(process.env.EYEGUARD_STATEFUL_MOCK_PORT ?? '5362');
const baseUrl = `http://127.0.0.1:${sitePort}`;
const checks = [];
let failed = 0;
let siteServer;
let mockServer;
let mockCalls = 0;

function record(name, ok, detail = '') {
  checks.push({ name, ok, detail });
  if (!ok) failed += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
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

function html(title, body, script = '') {
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>${title}</title></head>
<body><span id="theme"></span>${body}
<script>
try {
  var theme = localStorage.getItem('theme');
  if (theme) {
    var el = document.getElementById('theme');
    if (el) el.textContent = '主题:' + theme;
    document.title = document.title + '|' + theme;
  }
} catch (e) {}
${script}
</script></body></html>`;
}

function cookieRole(request) {
  const header = request.headers.cookie ?? '';
  for (const part of header.split(';')) {
    const [name, ...value] = part.trim().split('=');
    if (name === 'role') return value.join('=');
  }
  return '';
}

function readTaskTitle() {
  try {
    const require = createRequire(import.meta.url);
    const { DatabaseSync } = require('node:sqlite');
    const db = new DatabaseSync(path.join(tempDir, '.data', 'explore.sqlite'));
    try {
      const row = db.prepare('SELECT title FROM tasks ORDER BY id LIMIT 1').get();
      return row?.title ? `任务:${row.title}` : '任务:空';
    } finally {
      db.close();
    }
  } catch {
    return '任务:未初始化';
  }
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
      const role = cookieRole(request);
      let body;
      if (url.pathname === '/') {
        if (role === 'admin') {
          body = `<a id="admin-link" href="/admin-detail">管理员入口</a><a id="tasks-link" href="/tasks">任务列表</a>`;
        } else if (role === 'guest') {
          body = `<a id="guest-link" href="/guest-detail">访客入口</a>`;
        } else {
          body = `<input id="user" name="user"><input id="pass" name="pass"><button id="submit" type="button">登录</button>`;
        }
      } else if (url.pathname === '/admin-detail') {
        body = `<a id="admin-back" href="/">返回</a>`;
      } else if (url.pathname === '/guest-detail') {
        body = `<a id="guest-back" href="/">返回</a>`;
      } else if (url.pathname === '/tasks') {
        body = `<p id="task-title">${readTaskTitle()}</p><a id="tasks-back" href="/">返回</a>`;
      } else if (url.pathname === '/flow-login') {
        body = `<input id="user" name="user"><input id="pass" name="pass"><button id="submit" type="button" onclick="document.cookie='role=admin; path=/'; location.href='/';">登录</button>`;
      } else {
        response.writeHead(404, { 'content-type': 'text/html; charset=utf-8' });
        response.end(html('未找到', '').replace('<!doctype html>', '<!doctype html>'));
        return;
      }
      const titles = {
        '/': role === 'admin' ? '管理员首页' : role === 'guest' ? '访客首页' : '登录页',
        '/admin-detail': '管理员详情',
        '/guest-detail': '访客详情',
        '/tasks': readTaskTitle(),
        '/flow-login': '流程登录页',
      };
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
      response.end(html(titles[url.pathname] ?? '页面', body));
    });
    server.listen(sitePort, '127.0.0.1', () => resolve(server));
  });
}

function startMock() {
  return new Promise((resolve) => {
    const server = http.createServer((request, response) => {
      if (request.method === 'POST' && /\/chat\/completions$/.test(request.url ?? '')) {
        let raw = '';
        request.on('data', (chunk) => { raw += chunk.toString(); });
        request.on('end', () => {
          mockCalls += 1;
          const content = JSON.stringify({
            thought: '模型尝试点击不存在的目标',
            state_label: '管理员首页',
            action: { type: 'click', selector: '#missing-target' },
            findings: [{ type: 'fake', severity: 'high', description: '模型编造的问题' }],
          });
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

function explorerYaml(extra) {
  return `project: ${extra.project}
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
  goal: 状态化探索验收
  strategy: state-machine
  allow_combinations: false
  record_video: false
  settle_ms: 200
  max_elements: 40
  invariant_checks: []
  verify_repro: false
  chaos:
    enabled: false
  budget:
    max_steps: ${extra.maxSteps ?? 30}
    max_minutes: 5
    max_tokens: 200000
  ${extra.provider ?? ''}
  stateful:
${extra.stateful}
scenes: []
`;
}

async function readRunArtifacts(project) {
  const runsDir = path.join(tempDir, '.eyeguard', 'runs');
  const { readdir } = await import('node:fs/promises');
  const entries = await readdir(runsDir, { withFileTypes: true }).catch(() => []);
  const dirs = entries
    .filter((entry) => entry.isDirectory() && entry.name.startsWith(`${project}-`))
    .map((entry) => entry.name)
    .sort();
  const runId = dirs[dirs.length - 1];
  if (!runId) return null;
  const runDir = path.join(runsDir, runId);
  const result = parseJsonFile(await readFile(path.join(runDir, 'result.json'), 'utf8').catch(() => ''));
  const coverage = parseJsonFile(await readFile(path.join(runDir, 'explore', 'state-coverage.json'), 'utf8').catch(() => ''));
  const graph = parseJsonFile(await readFile(path.join(runDir, 'explore', 'state-graph.json'), 'utf8').catch(() => ''));
  const md = await readFile(path.join(runDir, 'report.md'), 'utf8').catch(() => '');
  const htmlReport = await readFile(path.join(runDir, 'report.html'), 'utf8').catch(() => '');
  return { runId, runDir, result, coverage, graph, md, html: htmlReport };
}

async function main() {
  await rm(tempDir, { recursive: true, force: true });
  await mkdir(path.join(tempDir, '.data'), { recursive: true });
  await writeFile(path.join(tempDir, 'admin-state.json'), JSON.stringify({
    cookies: [{ name: 'role', value: 'admin', url: `${baseUrl}/` }],
    origins: [],
  }), 'utf8');
  siteServer = await startSite();
  mockServer = await startMock();

  // 1) 确定性爬取 + 登录态 Cookie/storageState + localStorage + SQLite + 多角色
  const deterministicConfig = path.join(tempDir, 'deterministic.yaml');
  await writeFile(deterministicConfig, explorerYaml({
    project: 'acceptance-stateful-explore',
    stateful: `    crawl_mode: deterministic
    session:
      local_storage:
        theme: dark
    database:
      sqlite_path: .data/explore.sqlite
      init_sql:
        - "CREATE TABLE tasks (id INTEGER PRIMARY KEY, title TEXT)"
        - "INSERT INTO tasks (title) VALUES ('DB任务')"
    roles:
      - name: admin
        start_path: /
        storage_state: admin-state.json
      - name: guest
        start_path: /
        cookies:
          - name: role
            value: guest
            url: ${baseUrl}/`,
  }), 'utf8');
  const deterministicRun = await runCli(['explore', 'acceptance-stateful-explore', '--config', deterministicConfig]);
  const detArtifacts = await readRunArtifacts('acceptance-stateful-explore');
  const detExplore = detArtifacts?.result?.explore;
  const detTitles = (detExplore?.states ?? []).map((state) => state.title);
  record('E-301 确定性爬取真实浏览器运行通过（无模型调用）', deterministicRun.status === 0
    && detExplore?.status === 'explored'
    && detExplore?.plannerCalls === 0
    && detExplore?.stateCoverage?.crawlMode === 'deterministic'
    && detExplore?.stateCoverage?.modelSteps === 0
    && detExplore?.stateCoverage?.deterministicSteps === detExplore?.steps?.length,
  `exit=${deterministicRun.status} status=${detExplore?.status} steps=${detExplore?.steps?.length} ${tail(deterministicRun.stderr, 160)}`);
  record('E-301 登录态 Cookie/storageState 与 localStorage 生效（管理员/访客/主题状态可见）', detTitles.some((title) => title.includes('管理员首页|dark'))
    && detTitles.some((title) => title.includes('访客首页|dark'))
    && detTitles.some((title) => title.startsWith('任务:DB任务')),
  JSON.stringify(detTitles));
  const detRoles = detExplore?.stateCoverage?.roleCoverage ?? [];
  record('E-301 多角色覆盖与状态/转移覆盖产物落盘', detRoles.some((role) => role.role === 'admin' && role.states >= 2)
    && detRoles.some((role) => role.role === 'guest' && role.states >= 2)
    && (detExplore?.stateCoverage?.transitionsDiscovered ?? 0) >= 2
    && detExplore?.stateCoverage?.database?.initialized === true
    && detExplore?.stateCoverage?.database?.statements === 2
    && detArtifacts?.coverage?.schema === 'eyguard.explore-coverage/1'
    && detArtifacts?.graph?.state_coverage?.schema === 'eyguard.explore-coverage/1'
    && typeof detExplore?.stateCoverage?.transitionCoverage === 'number'
    && Array.isArray(detExplore?.stateCoverage?.unreachableReasons)
    && String(detExplore?.stateCoverage?.boundary ?? '').includes('状态/转移覆盖率'),
  JSON.stringify(detRoles));
  record('E-301 Markdown/HTML 报告展示状态转移覆盖、角色覆盖、数据库、不可达原因与边界', detArtifacts?.md.includes('状态/转移覆盖：')
    && detArtifacts?.md.includes('角色覆盖：')
    && detArtifacts?.md.includes('数据库初始化：')
    && detArtifacts?.md.includes('不可达原因')
    && detArtifacts?.md.includes('覆盖边界：')
    && detArtifacts?.html.includes('状态/转移覆盖')
    && detArtifacts?.html.includes('不可达原因'),
  `md=${detArtifacts?.md.length ?? 0} html=${detArtifacts?.html.length ?? 0}`);

  // 2) 多步骤流程（流程脚本在真实浏览器中执行并产生状态/流向边）
  const flowConfig = path.join(tempDir, 'flow.yaml');
  await writeFile(flowConfig, explorerYaml({
    project: 'acceptance-stateful-flow',
    maxSteps: 20,
    stateful: `    crawl_mode: deterministic
    start_path: /flow-login
    fill_values:
      "#user": alice
      "#pass": secret
    flows:
      - name: 登录流程
        steps:
          - type: fill
            selector: "#user"
            value: alice
          - type: fill
            selector: "#pass"
            value: secret
          - type: click
            selector: "#submit"`,
  }), 'utf8');
  const flowRun = await runCli(['explore', 'acceptance-stateful-flow', '--config', flowConfig]);
  const flowArtifacts = await readRunArtifacts('acceptance-stateful-flow');
  const flowExplore = flowArtifacts?.result?.explore;
  record('E-301 多步骤流程执行：流程步骤标记 source=flow 并到达登录后状态', flowRun.status === 0
    && flowExplore?.stateCoverage?.crawlMode === 'deterministic'
    && (flowExplore?.steps ?? []).some((step) => step.source === 'flow' && step.thought.includes('登录流程'))
    && (flowExplore?.edges ?? []).some((edge) => edge.action.includes('点击 #submit'))
    && (flowExplore?.states ?? []).some((state) => state.title.includes('管理员首页') || state.title.includes('任务:DB任务')),
  `exit=${flowRun.status} steps=${flowExplore?.steps?.length} titles=${JSON.stringify((flowExplore?.states ?? []).map((state) => state.title))}`);

  // 3) 预算耗尽：不可达原因可见，旧 Bug 不被标记为未再出现
  const budgetProject = 'acceptance-stateful-budget';
  const oldHistory = {
    schemaVersion: 'eyeguard.bug-history/1',
    updatedAt: '2026-12-26T00:00:00.000Z',
    scopes: [{
      project: budgetProject,
      type: 'web',
      lastRunId: 'old-run',
      lastRunAt: '2026-12-26T00:00:00.000Z',
      bugs: [{
        fingerprint: 'legacy-bug-0001',
        title: '旧 Bug',
        severity: 'medium',
        source: 'autonomous',
        type: 'dead_button',
        description: '旧 bug 描述',
        status: 'open',
        occurrences: 1,
        missedRuns: 0,
        firstSeen: { runId: 'old-run', at: '2026-12-25T00:00:00.000Z' },
        lastSeen: { runId: 'old-run', at: '2026-12-25T00:00:00.000Z' },
        examples: [],
      }],
    }],
  };
  await mkdir(path.join(tempDir, '.eyeguard'), { recursive: true });
  await writeFile(path.join(tempDir, '.eyeguard', 'bug-history.json'), JSON.stringify(oldHistory), 'utf8');
  const budgetConfig = path.join(tempDir, 'budget.yaml');
  await writeFile(budgetConfig, explorerYaml({
    project: budgetProject,
    maxSteps: 1,
    stateful: '    crawl_mode: deterministic',
  }), 'utf8');
  // 预算设置需位于项目段之后单独替换（explorerYaml 已使用 maxSteps=1 写入预算）
  const budgetRun = await runCli(['explore', budgetProject, '--config', budgetConfig]);
  const budgetArtifacts = await readRunArtifacts(budgetProject);
  const budgetExplore = budgetArtifacts?.result?.explore;
  const savedHistory = parseJsonFile(await readFile(path.join(tempDir, '.eyeguard', 'bug-history.json'), 'utf8').catch(() => ''));
  const legacy = savedHistory?.scopes?.find((scope) => scope.project === budgetProject)?.bugs?.find((bug) => bug.fingerprint === 'legacy-bug-0001');
  record('E-301 预算耗尽：不可达原因与未尝试元素可见，退出码标明需复核', budgetRun.status === 1
    && budgetExplore?.status === 'budget_exhausted'
    && (budgetExplore?.stateCoverage?.unreachableReasons ?? []).some((item) => item.kind === 'budget_steps')
    && (budgetExplore?.stateCoverage?.unreachableReasons ?? []).some((item) => item.kind === 'unattempted_action')
    && budgetArtifacts?.md.includes('不可达原因（'),
  `exit=${budgetRun.status} status=${budgetExplore?.status} reasons=${JSON.stringify((budgetExplore?.stateCoverage?.unreachableReasons ?? []).map((item) => item.kind))}`);
  record('E-301 预算耗尽不把旧 Bug 标记为未再出现', legacy?.status === 'open'
    && legacy?.missedRuns === 0
    && budgetArtifacts?.result?.bugHistory?.notSeenBugs === 0,
  JSON.stringify({ legacyStatus: legacy?.status, missedRuns: legacy?.missedRuns, notSeenBugs: budgetArtifacts?.result?.bugHistory?.notSeenBugs }));

  // 4) 无效模型目标：不移动页面、不伪造 findings、显式失败并列入不可达原因
  const invalidConfig = path.join(tempDir, 'invalid-model.yaml');
  await writeFile(invalidConfig, explorerYaml({
    project: 'acceptance-stateful-invalid-target',
    maxSteps: 2,
    provider: `provider:
    name: explorer-mock
    kind: openai-compatible
    model: mock-invalid
    base_url: http://127.0.0.1:${mockPort}
    timeout_ms: 5000
    max_tokens: 200
    temperature: 0`,
    stateful: '    crawl_mode: model',
  }).replace('project: acceptance-stateful-explore', 'project: acceptance-stateful-invalid-target'), 'utf8');
  const invalidRun = await runCli(['explore', 'acceptance-stateful-invalid-target', '--config', invalidConfig]);
  const invalidArtifacts = await readRunArtifacts('acceptance-stateful-invalid-target');
  const invalidExplore = invalidArtifacts?.result?.explore;
  record('E-301 无效模型目标：不执行动作、不移动页面、不伪造问题、显式失败可见', invalidRun.status === 1
    && mockCalls >= 1
    && invalidExplore?.status === 'failed'
    && /不在当前元素快照中|无效目标/.test(invalidExplore?.reason ?? '')
    && (invalidExplore?.steps?.length ?? -1) === 0
    && (invalidExplore?.findings?.length ?? -1) === 0
    && (invalidExplore?.edges?.length ?? -1) === 0
    && (invalidExplore?.states?.length ?? 0) === 1
    && (invalidExplore?.stateCoverage?.unreachableReasons ?? []).some((item) => item.kind === 'invalid_model_target')
    && invalidArtifacts?.md.includes('invalid_model_target'),
  `exit=${invalidRun.status} mockCalls=${mockCalls} status=${invalidExplore?.status} steps=${invalidExplore?.steps?.length} findings=${invalidExplore?.findings?.length} ${tail(invalidRun.stderr, 160)}`);

  console.log(`\n验收结果：${checks.length - failed}/${checks.length} 通过`);
  if (failed > 0) process.exitCode = 1;
}

try {
  await main();
} finally {
  await new Promise((resolve) => siteServer ? siteServer.close(() => resolve()) : resolve());
  await new Promise((resolve) => mockServer ? mockServer.close(() => resolve()) : resolve());
}
