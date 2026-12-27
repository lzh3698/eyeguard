// E-304 根因与归因验收：真实 Edge 运行生成证据，CLI root-cause 结合变更文件输出候选/强度，
// 规则拒绝无关联变更文件；验证基准统计 rootCauseAccuracy 可复算与非法运行失败闭合。
import { spawn } from 'node:child_process';
import http from 'node:http';
import { access, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const cli = path.join(root, 'dist', 'cli', 'index.js');
const tempDir = path.join(root, '.tmp', 'acceptance-root-cause');
const sitePort = Number(process.env.EYEGUARD_ROOT_CAUSE_SITE_PORT ?? '5391');
const mockPort = Number(process.env.EYEGUARD_ROOT_CAUSE_MOCK_PORT ?? '5392');
const baseUrl = `http://127.0.0.1:${sitePort}`;
const mockBase = `http://127.0.0.1:${mockPort}`;
const checks = [];
let failed = 0;
let siteServer;
let mockServer;
let mockStep = 0;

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
      if (url.pathname === '/') {
        const body = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>归因按钮页</title></head><body>
<button id="checkout" onclick="console.error('checkout-error')">结算</button>
<button id="other" onclick="void 0">其它</button>
</body></html>`;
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
      if (request.method === 'POST' && /\/chat\/completions$/.test(request.url ?? '')) {
        let raw = '';
        request.on('data', (chunk) => { raw += chunk.toString(); });
        request.on('end', () => {
          mockStep += 1;
          const content = mockStep === 1
            ? JSON.stringify({ thought: '点击结算', state_label: '按钮页', action: { type: 'click', selector: '#checkout' }, findings: [] })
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
  goal: 根因归因验收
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
    max_steps: 5
    max_minutes: 5
    max_tokens: 200000
  provider:
    name: root-mock
    kind: openai-compatible
    model: mock-root
    base_url: ${mockBase}
    timeout_ms: 5000
    max_tokens: 200
    temperature: 0
scenes: []
`;
}

async function main() {
  await rm(tempDir, { recursive: true, force: true });
  await mkdir(path.join(tempDir, 'src'), { recursive: true });
  siteServer = await startSite();
  mockServer = await startMock();
  const project = 'acceptance-root-cause';
  const configPath = path.join(tempDir, `${project}.yaml`);
  await writeFile(configPath, configYaml(project), 'utf8');
  await writeFile(path.join(tempDir, 'src', 'cart.ts'), "export const endpoint = '/api/cart';\nexport function checkout() { console.error('checkout-error'); }\n", 'utf8');
  await writeFile(path.join(tempDir, 'src', 'unrelated.ts'), 'export const unrelatedHelper = 42;\n', 'utf8');
  const changedFile = path.join(tempDir, 'changed-files.txt');
  await writeFile(changedFile, 'src/cart.ts\nsrc/unrelated.ts\n', 'utf8');

  const runProc = await runCli(['explore', project, '--config', configPath]);
  const runsDir = path.join(tempDir, '.eyeguard', 'runs');
  const runs = (await readdir(runsDir, { withFileTypes: true }).catch(() => []))
    .filter((entry) => entry.isDirectory() && entry.name.startsWith(`${project}-`))
    .map((entry) => entry.name)
    .sort();
  const runId = runs[runs.length - 1];
  const runDir = path.join(runsDir, runId ?? '');
  const result = parseJson(await readFile(path.join(runDir, 'result.json'), 'utf8').catch(() => ''));
  const bug = result?.explore?.bugs?.[0];
  record('E-304 真实 Edge 运行生成可归因 Bug 证据', runProc.status === 2
    && result?.explore?.status === 'explored'
    && result?.explore?.bugs?.length === 1
    && bug?.verification === 'reproduced'
    && bug?.stability === 'stable'
    && await exists(path.join(runDir, bug?.evidence?.trace ?? 'missing')),
  `exit=${runProc.status} run=${runId} bug=${bug?.verification}/${bug?.stability} ${tail(runProc.stderr, 160)}`);

  const outPath = path.join(tempDir, 'root-cause.json');
  const cliProc = await runCli(['root-cause', '--config', configPath, '--run', runId, '--changed-files', changedFile, '--out', outPath, '--json']);
  const report = parseJson(cliProc.stdout);
  const saved = parseJson(await readFile(outPath, 'utf8').catch(() => ''));
  record('E-304 根因归因输出候选/证据强度并与落盘一致', cliProc.status === 0
    && report?.schema === 'eyeguard.root-cause/1'
    && report?.status === 'located'
    && report?.verdictImpact === 'none'
    && report?.summary?.candidates >= 1
    && report?.summary?.high >= 1
    && report?.candidates?.some((item) => item.evidenceStrength === 'high' && item.conclusionAllowed === true)
    && report?.candidates?.every((item) => Array.isArray(item.evidence) && item.evidence.length > 0)
    && saved?.primaryCandidateId === report?.primaryCandidateId
    && report?.boundary?.includes('规则拒绝'),
  `exit=${cliProc.status} status=${report?.status} summary=${JSON.stringify(report?.summary ?? null)} ${tail(cliProc.stderr, 160)}`);
  const componentCandidate = report?.candidates?.find((item) => item.kind === 'component' && item.target.includes('console_error'));
  record('E-304 候选引用真实运行证据（finding/bug）且强度可解释', Boolean(componentCandidate)
    && componentCandidate.evidenceStrength === 'high'
    && componentCandidate.conclusionAllowed === true
    && componentCandidate.evidence.some((item) => item.type === 'finding' && item.ref.startsWith('explore.findings['))
    && componentCandidate.evidence.some((item) => item.type === 'bug' && item.ref.startsWith('explore.bugs[')),
  JSON.stringify(componentCandidate?.evidence?.map((item) => item.ref) ?? []));
  const changedCandidate = report?.candidates?.find((item) => item.target === 'src/cart.ts');
  record('E-304 变更文件命中证据才作为候选，未关联文件被规则拒绝', Boolean(changedCandidate)
    && changedCandidate.evidence.some((item) => item.type === 'changed' && item.ref === 'changed:src/cart.ts')
    && report?.rejected?.some((item) => item.kind === 'change' && item.target === 'src/unrelated.ts' && item.reason.includes('拒绝')),
  `changed=${JSON.stringify(changedCandidate?.evidence?.map((item) => item.ref) ?? [])} rejected=${JSON.stringify(report?.rejected ?? [])}`);
  const textProc = await runCli(['root-cause', '--config', configPath, '--run', runId, '--changed-files', changedFile]);
  record('E-304 根因归因文本输出可审计', textProc.status === 0
    && textProc.stdout.includes('根因归因：located')
    && textProc.stdout.includes('被拒绝的候选')
    && textProc.stdout.includes('边界：'),
  tail(textProc.stdout, 220));
  const badProc = await runCli(['root-cause', '--config', configPath, '--run', 'run-not-exist', '--json']);
  record('E-304 未知运行失败闭合退出 2', badProc.status === 2 && badProc.stderr.includes('找不到运行结果') && !badProc.stdout.trim(),
  `exit=${badProc.status} ${tail(badProc.stderr, 120)}`);

  const engineModule = await import(pathToFileURL(path.join(root, 'dist', 'benchmark', 'engine.js')).href);
  const manifest = {
    schema: 'eyeguard.benchmark-manifest/1',
    name: 'root-cause-acceptance',
    cases: [{
      id: 'web',
      domain: 'web',
      environment: 'local-fixture',
      source: 'examples/demo-site/eyeguard.yaml',
      variants: [
        { id: 'clean', kind: 'control', expectedVerdict: 'pass', core: true },
        { id: 'checkout-error', kind: 'defect', defectCategory: 'web-console', expectedVerdict: 'blocked', expectedScene: 'home', expectedCheck: 'c1', expectedRootCause: 'console_error', core: true },
      ],
    }],
  };
  const observation = {
    caseId: 'web',
    variantId: 'checkout-error',
    status: 'executed',
    verdict: 'blocked',
    scenes: [{ name: 'home', checks: [{ id: 'c1', description: '控制台错误', status: 'fail' }] }],
    evidence: { resultJson: true, reportMarkdown: true, reportHtml: true, artifacts: [] },
    rootCauseCandidates: report?.candidates?.map((item) => item.target) ?? [],
  };
  const benchmark = engineModule.evaluateBenchmark(manifest, [observation]);
  const matched = benchmark.metrics?.rootCauseExpected === 1 && benchmark.metrics?.rootCauseAccuracy === 100;
  const missBenchmark = engineModule.evaluateBenchmark(manifest, [{ ...observation, rootCauseCandidates: ['/api/other'] }]);
  record('E-304 根因定位准确率进入缺陷基准统计', matched
    && benchmark.variants?.find((item) => item.variantId === 'checkout-error')?.rootCauseLocalized === true
    && missBenchmark.metrics?.rootCauseAccuracy === 0
    && missBenchmark.variants?.find((item) => item.variantId === 'checkout-error')?.reasons?.some((reason) => reason.includes('根因候选未命中期望目标')),
  `metrics=${JSON.stringify(benchmark.metrics ?? null)}`);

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