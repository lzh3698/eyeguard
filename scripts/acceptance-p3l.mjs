import { spawn, spawnSync } from 'node:child_process';
import { access, mkdir, readFile, readdir, rename, rm, symlink, writeFile } from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';
import { stringify } from 'yaml';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const cli = path.join(root, 'dist', 'cli', 'index.js');
const tempDir = path.join(root, '.tmp', 'acceptance-p3l');
const runsDir = path.join(tempDir, '.eyeguard', 'runs');
const apiPort = 5231;
const tcpPort = 5232;
const apiBase = `http://127.0.0.1:${apiPort}`;
const packageJson = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
const { buildAdapterDiffReport, serializeAdapterDiffReport, adapterDiffKindLabel, adapterDiffStatusLabel } =
  await import(pathToFileURL(path.join(root, 'dist', 'diff', 'adapter.js')).href);

const checks = [];
let failed = 0;
let apiVariant = 'one';
let tcpVariant = 'one';
const servers = [];
const sockets = new Set();

function record(name, ok, detail = '') {
  checks.push({ name, ok, detail });
  if (!ok) failed += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
}

async function withCheck(name, action) {
  try {
    const detail = await action();
    record(name, true, detail === undefined ? '' : String(detail));
  } catch (error) {
    record(name, false, error.stack ?? error.message);
  }
}

function tail(text, limit = 700) {
  const value = String(text ?? '').trim();
  return value.length <= limit ? value : value.slice(-limit);
}

function runCli(args, timeout = 120000) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [cli, ...args], {
      cwd: root,
      encoding: 'utf8',
      windowsHide: true,
    });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    const timer = setTimeout(() => {
      timedOut = true;
      if (process.platform === 'win32' && child.pid) {
        spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
      } else {
        child.kill();
      }
    }, timeout);
    child.once('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once('close', (status, signal) => {
      clearTimeout(timer);
      resolve({ status, signal, stdout, stderr, timedOut, output: `${stdout}\n${stderr}` });
    });
  });
}

async function exists(target) {
  try {
    await access(target);
    return true;
  } catch {
    return false;
  }
}

async function readJson(target) {
  return JSON.parse(await readFile(target, 'utf8'));
}

async function listRunNames() {
  if (!(await exists(runsDir))) return [];
  const entries = await readdir(runsDir, { withFileTypes: true });
  return entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name);
}

async function writeConfig(name, config) {
  const file = path.join(tempDir, `${name}.yaml`);
  await writeFile(file, stringify(config), 'utf8');
  return file;
}

async function runConfig(label, config) {
  const file = await writeConfig(label, config);
  const before = new Set(await listRunNames());
  const proc = await runCli(['run', config.project, '--config', file]);
  const created = (await listRunNames()).filter((name) => !before.has(name));
  if (created.length !== 1) {
    record(`${label} 运行目录`, false, `新增 ${created.length} 个；${tail(proc.output)}`);
    return null;
  }
  const runDir = path.join(runsDir, created[0]);
  let result;
  try {
    result = await readJson(path.join(runDir, 'result.json'));
  } catch (error) {
    record(`${label} result.json`, false, error.message);
    return null;
  }
  record(`${label} 运行产物`, !proc.timedOut && (await exists(path.join(runDir, 'adapter-diffs.json'))), tail(proc.output, 260));
  return { proc, output: proc.output, runDir, result, config: file, runId: created[0] };
}

function isPortOpen(port) {
  return new Promise((resolve) => {
    const socket = net.connect({ host: '127.0.0.1', port });
    let done = false;
    const finish = (ok) => {
      if (done) return;
      done = true;
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(1000);
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false));
    socket.once('error', () => finish(false));
  });
}

function trackServer(server) {
  servers.push(server);
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
  });
  return server;
}

async function listen(server, port) {
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });
}

async function startServers() {
  const api = trackServer(http.createServer((req, res) => {
    const route = new URL(req.url ?? '/', apiBase).pathname;
    if (route === '/same') {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ stable: true, nested: { a: 1, b: 2 } }));
      return;
    }
    if (route === '/json') {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify(apiVariant === 'one'
        ? { ok: true, nested: { count: 1, keep: 'yes' }, items: [1, 2] }
        : { ok: true, nested: { count: 2, keep: 'yes', added: 'x' }, items: [1, 3, 4] }));
      return;
    }
    if (route === '/text') {
      res.setHeader('content-type', 'text/plain');
      res.end(apiVariant === 'one' ? 'alpha\nsame\nomega\n' : 'alpha\nsame\nOMEGA\n');
      return;
    }
    if (route === '/status') {
      res.statusCode = apiVariant === 'one' ? 200 : 503;
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify(apiVariant === 'one' ? { version: 1 } : { version: 2, error: 'maintenance' }));
      return;
    }
    if (route === '/secret') {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({
        access_token: apiVariant === 'one' ? 'p3l-alpha-secret' : 'p3l-beta-secret',
        note: apiVariant === 'one' ? 'Authorization: Bearer alpha.token.value' : 'Authorization: Bearer beta.token.value',
      }));
      return;
    }
    if (route === '/removed' && apiVariant === 'one') {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ legacy: true }));
      return;
    }
    if (route === '/added' && apiVariant === 'two') {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ fresh: true }));
      return;
    }
    res.statusCode = 404;
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ error: 'not_found' }));
  }));
  await listen(api, apiPort);

  const tcp = trackServer(net.createServer((socket) => {
    let buffer = '';
    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      let index = buffer.indexOf('\n');
      while (index >= 0) {
        const line = buffer.slice(0, index).replace(/\r$/, '');
        buffer = buffer.slice(index + 1);
        let payload;
        try {
          const request = JSON.parse(line);
          if (request.cmd === 'ping') payload = { ok: true, pong: true };
          else if (request.cmd === 'echo') payload = { ok: true, echo: request, revision: tcpVariant };
          else if (request.cmd === 'legacy') payload = { ok: true, legacy: true };
          else if (request.cmd === 'fresh') payload = { ok: true, fresh: true };
          else payload = { ok: false, error: 'unknown_command' };
        } catch {
          payload = { ok: false, error: 'invalid_json' };
        }
        socket.write(`${JSON.stringify(payload)}\n`);
        index = buffer.indexOf('\n');
      }
    });
  }));
  await listen(tcp, tcpPort);
}

async function stopServers() {
  for (const socket of sockets) socket.destroy();
  sockets.clear();
  await Promise.all(servers.splice(0).map((server) => new Promise((resolve) => {
    if (!server.listening) {
      resolve();
      return;
    }
    server.close(() => resolve());
  })));
}

function gateConfig(project, type, extra = {}) {
  return {
    project,
    type,
    gate: {
      allow_unknown: false,
      require_all_checks_compiled: true,
      coverage: {},
    },
    ...extra,
  };
}

function apiConfig(variant) {
  const names = variant === 'one'
    ? ['same', 'json', 'text', 'status', 'secret', 'removed']
    : ['same', 'json', 'text', 'status', 'secret', 'added'];
  return gateConfig('p3l-api', 'api', {
    api: { base_url: apiBase, timeout_ms: 5000 },
    scenes: [{
      name: 'api-diff',
      actions: names.map((name) => ({ request: { name, url: `/${name}` } })),
      checks: [{ type: 'deterministic', expr: 'true', description: '差异报告不参与门禁' }],
    }],
  });
}

async function scenarioCliSurface() {
  const version = await runCli(['--version'], 30000);
  record('CLI 版本保持同步', version.status === 0 && version.stdout.trim() === packageJson.version, version.stdout.trim());

  const init = await runCli(['init', '--dir', path.join(tempDir, 'init')], 30000);
  record('CLI 初始化指引包含 diff', init.status === 0 && init.output.includes('eyeguard diff <run_id>'), tail(init.output, 300));

  const adapters = await runCli(['adapters'], 60000);
  record('适配器声明包含跨运行能力与边界', adapters.status === 0
    && adapters.output.includes('跨运行比较状态码')
    && adapters.output.includes('跨运行差异不比较耗时')
    && adapters.output.includes('跨运行比较发送帧'), tail(adapters.output, 300));
}

async function scenarioApi() {
  apiVariant = 'one';
  const first = await runConfig('p3l-api-one', apiConfig('one'));
  apiVariant = 'two';
  const second = await runConfig('p3l-api-two', apiConfig('two'));
  if (!first || !second) return null;

  const firstDiff = first.result.adapterDiff;
  const secondDiff = second.result.adapterDiff;
  record('API 首次运行无参考', first.proc.status === 0
    && first.result.verdict === 'pass'
    && firstDiff?.schema === 'eyeguard.adapter-diff/1'
    && firstDiff.reference.status === 'none'
    && firstDiff.summary.total === 6
    && firstDiff.summary.noReference === 6
    && firstDiff.summary.added === 0
    && firstDiff.summary.removed === 0, JSON.stringify(firstDiff?.summary));

  record('API 二次运行分类准确', second.proc.status === 0
    && second.result.verdict === 'pass'
    && secondDiff?.reference.runId === first.runId
    && secondDiff.verdictImpact === 'none'
    && secondDiff.summary.total === 7
    && secondDiff.summary.same === 1
    && secondDiff.summary.changed === 4
    && secondDiff.summary.added === 1
    && secondDiff.summary.removed === 1
    && secondDiff.summary.errors === 0, JSON.stringify(secondDiff?.summary));

  const byName = new Map(secondDiff.items.map((item) => [item.name, item]));
  record('API JSON 递归差异', byName.get('json')?.status === 'changed'
    && byName.get('json').changes.some((change) => change.path === '$.nested.count')
    && byName.get('json').changes.some((change) => change.path === '$.nested.added' && change.kind === 'added')
    && byName.get('json').changes.some((change) => change.path === '$.items[1]'), JSON.stringify(byName.get('json')?.changes));

  record('API 文本与状态码差异', byName.get('text')?.changes.some((change) => change.path.includes('line 3'))
    && byName.get('status')?.changes.some((change) => change.path === '$.status')
    && byName.get('status')?.changes.some((change) => change.path === '$.error'), JSON.stringify({
      text: byName.get('text')?.changes,
      status: byName.get('status')?.changes,
    }));

  const artifactText = await readFile(path.join(second.runDir, 'adapter-diffs.json'), 'utf8');
  const artifact = JSON.parse(artifactText);
  record('API 秘密脱敏且保留变化路径', byName.get('secret')?.status === 'changed'
    && byName.get('secret').changes.some((change) => change.path === '$.access_token')
    && artifactText.includes('[REDACTED]')
    && !artifactText.includes('p3l-alpha-secret')
    && !artifactText.includes('p3l-beta-secret')
    && !artifactText.includes('alpha.token.value')
    && !artifactText.includes('beta.token.value'), JSON.stringify(byName.get('secret')?.changes));

  record('API 专用 JSON 契约', artifact.schema_version === 'eyeguard.adapter-diff/1'
    && artifact.run_id === second.runId
    && artifact.reference.run_id === first.runId
    && artifact.verdict_impact === 'none'
    && artifact.summary.by_kind.api.changed === 4
    && artifact.items.every((item) => Object.hasOwn(item, 'after_hash')), artifact.schema_version);

  const md = await readFile(path.join(second.runDir, 'report.md'), 'utf8');
  const html = await readFile(path.join(second.runDir, 'report.html'), 'utf8');
  record('Markdown 与 HTML 展示差异', md.includes('## 适配器差异（对比上次运行）')
    && md.includes(`参考运行：${first.runId}`)
    && md.includes('结论影响：无')
    && html.includes('适配器差异')
    && html.includes('只报告，不改变三态结论')
    && html.includes('adapter-diffs.json'), `${md.length}/${html.length}`);

  record('控制台摘要包含差异且不改判', second.output.includes('适配器差异：7 项')
    && second.output.includes('读取失败 0')
    && second.output.includes('不改判')
    && second.output.includes('adapter-diffs.json'), tail(second.output, 420));

  const diffCli = await runCli(['diff', second.runId, '--config', second.config], 60000);
  record('CLI diff 命令一致', diffCli.status === 0
    && diffCli.output.includes(`参考运行：${first.runId}`)
    && diffCli.output.includes('结论影响：无')
    && diffCli.output.includes('[API] api-diff / json：有变化'), tail(diffCli.output, 420));

  const firstCli = await runCli(['diff', first.runId, '--config', first.config], 60000);
  record('CLI diff 首次无参考', firstCli.status === 0
    && firstCli.output.includes('无参考 6')
    && firstCli.output.includes('参考运行：无'), tail(firstCli.output, 260));
  return { first, second };
}

async function scenarioCliDiff() {
  const fixture = path.join(tempDir, 'cli-fixture.mjs');
  await writeFile(fixture, `import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const [mode] = process.argv.slice(2);
const variant = process.env.P3L_VARIANT;
const watched = path.join(path.dirname(fileURLToPath(import.meta.url)), 'watched');
const clean = () => { rmSync(watched, { recursive: true, force: true }); mkdirSync(watched, { recursive: true }); };
if (mode === 'reset' || mode === 'cleanup') { clean(); console.log(mode); }
else if (mode === 'same') { console.log('stable'); console.error('steady'); }
else if (mode === 'output') { console.log('stdout-' + variant); console.error('stderr-' + variant); }
else if (mode === 'failure') { console.error('failure-' + variant); process.exit(variant === 'one' ? 1 : 2); }
else if (mode === 'files') { writeFileSync(path.join(watched, variant === 'one' ? 'a.txt' : 'b.txt'), variant); console.log('files'); }
else { console.log('extra-' + mode); }
`, 'utf8');

  const command = `"${process.execPath}" "${fixture}"`;
  const configFor = (variant) => gateConfig('p3l-cli', 'cli', {
    cli: {
      cwd: '.',
      env: { P3L_VARIANT: variant },
      timeout_ms: 15000,
      watch_files: ['watched'],
    },
    scenes: [{
      name: 'cli-diff',
      actions: ['reset', 'same', 'output', 'failure', 'files', variant === 'one' ? 'removed' : 'added', 'cleanup']
        .map((mode) => ({ exec: { name: mode, command: `${command} ${mode}` } })),
      checks: [{ type: 'deterministic', expr: 'true', description: '差异报告不参与门禁' }],
    }],
  });
  const first = await runConfig('p3l-cli-one', configFor('one'));
  const second = await runConfig('p3l-cli-two', configFor('two'));
  if (!first || !second) return;

  record('CLI 两轮门禁结论一致', first.proc.status === 0 && second.proc.status === 0
    && first.result.verdict === 'pass' && second.result.verdict === 'pass'
    && first.result.adapterDiff.summary.noReference === 7
    && second.result.adapterDiff.reference.runId === first.runId, JSON.stringify({
      first: first.result.verdict,
      second: second.result.verdict,
    }));

  const summary = second.result.adapterDiff.summary;
  record('CLI 差异分类与新增移除', summary.total === 8
    && summary.same === 2
    && summary.changed === 4
    && summary.added === 1
    && summary.removed === 1
    && summary.byKind.cli.changed === 4, JSON.stringify(summary));

  const byName = new Map(second.result.adapterDiff.items.map((item) => [item.name, item]));
  record('CLI 输出退出码与文件集合差异', byName.get('output')?.changes.some((change) => change.path === '$.stdout:line 1')
    && byName.get('output')?.changes.some((change) => change.path === '$.stderr:line 1')
    && byName.get('failure')?.changes.some((change) => change.path === '$.exitCode')
    && byName.get('files')?.changes.some((change) => change.kind === 'added' && change.after?.includes('b.txt'))
    && byName.get('files')?.changes.some((change) => change.kind === 'removed' && change.before?.includes('a.txt')), JSON.stringify(byName.get('files')?.changes));

  record('CLI 命令本身不变', byName.get('output')?.changes.every((change) => !change.path.startsWith('$.command'))
    && byName.get('same')?.status === 'same', byName.get('same')?.status);
}

function embeddedConfig(variant) {
  const echo = variant === 'one' ? { cmd: 'echo', value: 'one' } : { cmd: 'echo', value: 'two' };
  const response = { ok: true, echo, revision: variant };
  const actions = [
    { frame: { name: 'same', send_json: { cmd: 'ping' }, expect_json: { ok: true, pong: true } } },
    { frame: { name: 'changed', send_json: echo, expect_json: response } },
    variant === 'one'
      ? { frame: { name: 'removed', send_json: { cmd: 'legacy' }, expect_json: { ok: true, legacy: true } } }
      : { frame: { name: 'added', send_json: { cmd: 'fresh' }, expect_json: { ok: true, fresh: true } } },
  ];
  return gateConfig('p3l-embedded', 'embedded', {
    embedded: {
      mode: 'simulation',
      transport: 'tcp',
      host: '127.0.0.1',
      port: tcpPort,
      timeout_ms: 2000,
    },
    scenes: [{
      name: 'frame-diff',
      actions,
      checks: [{ type: 'deterministic', expr: 'true', description: '差异报告不参与门禁' }],
    }],
  });
}

async function scenarioEmbedded() {
  tcpVariant = 'one';
  const first = await runConfig('p3l-embedded-one', embeddedConfig('one'));
  tcpVariant = 'two';
  const second = await runConfig('p3l-embedded-two', embeddedConfig('two'));
  if (!first || !second) return;

  record('协议帧两轮门禁结论一致', first.proc.status === 0 && second.proc.status === 0
    && first.result.verdict === 'pass' && second.result.verdict === 'pass'
    && first.result.adapterDiff.summary.noReference === 3
    && second.result.adapterDiff.reference.runId === first.runId, JSON.stringify({
      first: first.result.verdict,
      second: second.result.verdict,
    }));

  const summary = second.result.adapterDiff.summary;
  record('协议帧差异分类', summary.total === 4
    && summary.same === 1
    && summary.changed === 1
    && summary.added === 1
    && summary.removed === 1
    && summary.byKind.embedded.changed === 1, JSON.stringify(summary));

  const changed = second.result.adapterDiff.items.find((item) => item.name === 'changed');
  record('协议发送响应期望逐项比较', changed?.status === 'changed'
    && changed.changes.some((change) => change.path === '$.sent:line 1')
    && changed.changes.some((change) => change.path === '$.response:line 1')
    && changed.changes.some((change) => change.path === '$.revision'), JSON.stringify(changed?.changes));

  const artifact = await readJson(path.join(second.runDir, 'adapter-diffs.json'));
  record('协议帧证据路径可追溯', artifact.items.every((item) => item.after_artifact?.includes('embedded/frames/')
    || item.before_artifact?.includes('embedded/frames/')), JSON.stringify(artifact.items.map((item) => item.after_artifact ?? item.before_artifact)));
}

function directScene({ requests = [], executions = [], frames = [] }) {
  return {
    name: 'direct',
    requests: requests.map((item) => ({ name: item.name, artifact: item.artifact })),
    executions: executions.map((item) => ({ name: item.name, artifact: item.artifact })),
    embedded: { frames: frames.map((item) => ({ name: item.name, artifact: item.artifact })) },
  };
}

async function writeEvidence(runDir, files) {
  for (const [relative, data] of Object.entries(files)) {
    const target = path.join(runDir, relative);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, JSON.stringify(data), 'utf8');
  }
}

async function directCase(name, options = {}) {
  const configDir = path.join(tempDir, 'direct', name);
  const caseRuns = path.join(configDir, '.eyeguard', 'runs');
  const previousId = `${name}-previous`;
  const currentId = `${name}-current`;
  const previousDir = path.join(caseRuns, previousId);
  const currentDir = path.join(caseRuns, currentId);
  await mkdir(currentDir, { recursive: true });
  if (options.previous !== false) {
    await mkdir(previousDir, { recursive: true });
    await writeEvidence(previousDir, options.beforeFiles ?? {});
    await writeFile(path.join(previousDir, 'result.json'), JSON.stringify({
      runId: previousId,
      project: options.project ?? 'p3l-direct',
      type: options.previousType ?? options.type ?? 'api',
      createdAt: options.previousCreatedAt ?? '2026-01-01T00:00:00.000Z',
      scenes: options.beforeScenes ?? [directScene({
        requests: Object.keys(options.beforeFiles ?? {}).filter((key) => key.startsWith('requests/')).map((key) => ({ name: path.basename(key, '.json'), artifact: key })),
        executions: Object.keys(options.beforeFiles ?? {}).filter((key) => key.startsWith('execs/')).map((key) => ({ name: path.basename(key, '.json'), artifact: key })),
        frames: Object.keys(options.beforeFiles ?? {}).filter((key) => key.startsWith('embedded/')).map((key) => ({ name: path.basename(key, '.json'), artifact: key })),
      })],
    }), 'utf8');
  }
  await writeEvidence(currentDir, options.afterFiles ?? {});
  for (const [relative, text] of Object.entries(options.afterRawFiles ?? {})) {
    const target = path.join(currentDir, relative);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, text, 'utf8');
  }
  if (options.corrupt) {
    const corruptDir = path.join(caseRuns, 'zz-corrupt');
    await mkdir(corruptDir, { recursive: true });
    await writeFile(path.join(corruptDir, 'result.json'), '{not-json', 'utf8');
    const malformedDir = path.join(caseRuns, 'zz-malformed');
    await mkdir(malformedDir, { recursive: true });
    await writeFile(path.join(malformedDir, 'result.json'), JSON.stringify({ runId: 'bad', project: 'p3l-direct' }), 'utf8');
  }
  if (options.prepare) await options.prepare({ previousDir, currentDir, configDir });
  const report = await buildAdapterDiffReport({ configDir }, {
    runId: currentId,
    project: options.project ?? 'p3l-direct',
    type: options.type ?? 'api',
    createdAt: options.currentCreatedAt ?? '2026-01-02T00:00:00.000Z',
    scenes: options.afterScenes ?? [directScene({
      requests: Object.keys(options.afterFiles ?? {}).filter((key) => key.startsWith('requests/')).map((key) => ({ name: path.basename(key, '.json'), artifact: key })),
      executions: Object.keys(options.afterFiles ?? {}).filter((key) => key.startsWith('execs/')).map((key) => ({ name: path.basename(key, '.json'), artifact: key })),
      frames: Object.keys(options.afterFiles ?? {}).filter((key) => key.startsWith('embedded/')).map((key) => ({ name: path.basename(key, '.json'), artifact: key })),
    })],
  }, currentDir);
  return { report, configDir, previousId, currentId };
}

async function scenarioDirectContracts() {
  await withCheck('规范运行目录按创建时间选择同秒最新历史', async () => {
    const { report } = await directCase('canonical-same-second', {
      previousCreatedAt: '2026-01-01T00:00:00.100Z',
      prepare: async ({ previousDir, currentDir, configDir }) => {
        const runs = path.join(configDir, '.eyeguard', 'runs');
        await rename(previousDir, path.join(runs, 'p3l-direct-20260101-000000-ffff'));
        await rename(currentDir, path.join(runs, 'p3l-direct-20260102-000000-0000'));
        const newerDir = path.join(runs, 'p3l-direct-20260101-000000-aaaa');
        await mkdir(newerDir, { recursive: true });
        await writeFile(path.join(newerDir, 'result.json'), JSON.stringify({
          runId: 'canonical-newer',
          project: 'p3l-direct',
          type: 'api',
          createdAt: '2026-01-01T00:00:00.900Z',
          scenes: [],
        }), 'utf8');
      },
    });
    assert.equal(report.reference.runId, 'canonical-newer');
    return report.reference.runId;
  });

  await withCheck('稳定哈希忽略对象键序与耗时', async () => {
    const beforeScene = directScene({
      requests: [{ name: 'same', artifact: 'requests/same.json' }],
      executions: [{ name: 'same', artifact: 'execs/same.json' }],
      frames: [{ name: 'same', artifact: 'embedded/same.json' }],
    });
    const { report, previousId } = await directCase('same', {
      beforeScenes: [beforeScene],
      afterScenes: [beforeScene],
      beforeFiles: {
        'requests/same.json': { response: { status: 200, headers: { 'Content-Type': 'application/json' }, body: { b: 2, a: 1, text: 'a\r\nb' } }, latency_ms: 10 },
        'execs/same.json': { command: 'fixture', exit_code: 0, changed_files: ['b.txt', 'a.txt'], stdout: 'ok\r\n', stderr: '', duration_ms: 10 },
        'embedded/same.json': { sent: '{"cmd":"ping"}', response: '{"ok":true}', expectation: { ok: true }, status: 'ok', rtt_ms: 10 },
      },
      afterFiles: {
        'requests/same.json': { response: { status: 200, headers: { 'content-type': 'application/json' }, body: { text: 'a\nb', a: 1, b: 2 } }, latency_ms: 999 },
        'execs/same.json': { command: 'fixture', exit_code: 0, changed_files: ['a.txt', 'b.txt'], stdout: 'ok\n', stderr: '', duration_ms: 999 },
        'embedded/same.json': { sent: '{"cmd":"ping"}', response: '{"ok":true}', expectation: { ok: true }, status: 'ok', rtt_ms: 999 },
      },
    });
    assert.equal(report.reference.runId, previousId);
    assert.equal(report.summary.total, 3);
    assert.equal(report.summary.same, 3);
    assert.equal(report.summary.changed, 0);
    return JSON.stringify(report.summary.byKind);
  });

  await withCheck('旧 API 证据缺少变更指纹不产生升级误报', async () => {
    const { report } = await directCase('api-legacy-fingerprints', {
      beforeFiles: {
        'requests/plain.json': { response: { status: 200, body: { value: 1 } } },
        'requests/redacted.json': { response: { status: 200, body: { access_token: '[REDACTED]' } } },
      },
      afterFiles: {
        'requests/plain.json': { response: { status: 200, body: { value: 1 }, body_hash: 'plain-body-hash', redacted_hashes: [] } },
        'requests/redacted.json': {
          response: {
            status: 200,
            body: { access_token: '[REDACTED]' },
            body_hash: 'redacted-body-hash',
            redacted_hashes: [{ path: '$.access_token', hash: 'secret-value-hash' }],
          },
        },
      },
    });
    assert.equal(report.summary.total, 2);
    assert.equal(report.summary.same, 2);
    assert.equal(report.summary.changed, 0);
    return 'legacy → fingerprinted / same=2 changed=0';
  });

  await withCheck('Embedded 空响应与空错误证据契约', async () => {
    const beforeFiles = {
      'embedded/error.json': { sent: '{"cmd":"read"}', response: null, expectation: { ok: true }, status: 'error', error: null },
    };
    const afterFiles = {
      'embedded/error.json': { sent: '{"cmd":"read"}', response: null, expectation: { ok: true }, status: 'error' },
    };
    const { report } = await directCase('embedded-null', { beforeFiles, afterFiles });
    assert.equal(report.summary.total, 1);
    assert.equal(report.summary.same, 1);
    assert.equal(report.summary.errors, 0);
    return 'response:null, error:null/omitted';
  });

  await withCheck('API body 类型变化产生显式差异', async () => {
    const { report } = await directCase('api-body-type', {
      beforeFiles: { 'requests/type.json': { response: { status: 200, body: null } } },
      afterFiles: { 'requests/type.json': { response: { status: 200, body: '' } } },
    });
    assert.equal(report.summary.changed, 1);
    assert.equal(report.items[0]?.changes.length, 1);
    assert.equal(report.items[0]?.changes[0]?.path, '$.body');
    assert.equal(report.items[0]?.changes[0]?.before, 'null');
    assert.equal(report.items[0]?.changes[0]?.after, '');
    return 'null → empty string';
  });

  await withCheck('长值预览截断带指纹且标记截断', async () => {
    const prefix = 'a'.repeat(400);
    const { report } = await directCase('long-preview', {
      beforeFiles: {
        'requests/long.json': { response: { status: 200, body: { value: `${prefix}X` } } },
        'execs/long.json': { command: 'fixture', exit_code: 0, changed_files: [], stdout: `${prefix}X`, stderr: '' },
      },
      afterFiles: {
        'requests/long.json': { response: { status: 200, body: { value: `${prefix}Y` } } },
        'execs/long.json': { command: 'fixture', exit_code: 0, changed_files: [], stdout: `${prefix}Y`, stderr: '' },
      },
    });
    assert.equal(report.summary.changed, 2);
    for (const item of report.items) {
      assert.equal(item.truncated, true);
      assert.equal(item.changes.length, 1);
      assert.notEqual(item.changes[0]?.before, item.changes[0]?.after);
      assert.ok((item.changes[0]?.before.length ?? 0) <= 320);
      assert.ok((item.changes[0]?.after.length ?? 0) <= 320);
      assert.ok(item.changes[0]?.before.includes('…'));
      assert.ok(item.changes[0]?.after.includes('…'));
    }
    return 'JSON + text / fingerprint / <=320';
  });

  await withCheck('差异深度与文本上限截断', async () => {
    let deepBefore = { leaf: 'before' };
    let deepAfter = { leaf: 'after' };
    for (let index = 0; index < 16; index += 1) {
      deepBefore = { nested: deepBefore };
      deepAfter = { nested: deepAfter };
    }
    const beforeText = Array.from({ length: 600 }, (_, index) => `line-${index}`).join('\n');
    const afterText = Array.from({ length: 600 }, (_, index) => `changed-${index}`).join('\n');
    const { report } = await directCase('limits', {
      beforeFiles: {
        'requests/many.json': { response: { status: 200, body: { values: Array.from({ length: 250 }, (_, index) => index) } } },
        'requests/text.json': { response: { status: 200, body: beforeText } },
        'requests/deep.json': { response: { status: 200, body: deepBefore } },
      },
      afterFiles: {
        'requests/many.json': { response: { status: 200, body: { values: Array.from({ length: 250 }, (_, index) => index + 1000) } } },
        'requests/text.json': { response: { status: 200, body: afterText } },
        'requests/deep.json': { response: { status: 200, body: deepAfter } },
      },
    });
    const byName = new Map(report.items.map((item) => [item.name, item]));
    assert.equal(byName.get('many').changes.length, 200);
    assert.equal(byName.get('many').truncated, true);
    assert.equal(byName.get('text').truncated, true);
    assert.equal(byName.get('deep').truncated, true);
    assert.ok(report.items.every((item) => item.status === 'changed'));
    return `200 changes / depth / 600 lines`;
  });

  await withCheck('损坏历史跳过且证据失败不伪造通过', async () => {
    const beforeScene = directScene({
      requests: ['ok', 'missing', 'escape', 'old-missing'].map((name) => ({
        name,
        artifact: name === 'escape' ? '../outside.json' : `requests/${name}.json`,
      })),
    });
    const afterScene = directScene({
      requests: ['ok', 'missing', 'escape'].map((name) => ({
        name,
        artifact: name === 'escape' ? '../outside.json' : `requests/${name}.json`,
      })),
    });
    const { report, previousId } = await directCase('errors', {
      beforeScenes: [beforeScene],
      afterScenes: [afterScene],
      beforeFiles: { 'requests/ok.json': { response: { status: 200, body: { ok: true } } } },
      afterFiles: { 'requests/ok.json': { response: { status: 200, body: { ok: true } } } },
      corrupt: true,
    });
    assert.equal(report.reference.runId, previousId);
    assert.equal(report.summary.total, 4);
    assert.equal(report.summary.same, 1);
    assert.equal(report.summary.errors, 3);
    assert.ok(report.items.find((item) => item.name === 'escape').error.includes('越出运行目录'));
    assert.ok(report.items.find((item) => item.name === 'old-missing').error.includes('读取失败'));
    return JSON.stringify(report.summary);
  });

  await withCheck('项目与类型隔离', async () => {
    const { report } = await directCase('isolation', {
      previous: false,
      afterFiles: { 'requests/only.json': { response: { status: 200, body: 'ok' } } },
    });
    const other = await directCase('other-type', {
      previousType: 'cli',
      afterFiles: { 'requests/only.json': { response: { status: 200, body: 'ok' } } },
    });
    assert.equal(report.reference.status, 'none');
    assert.equal(report.summary.noReference, 1);
    assert.equal(other.report.reference.status, 'none');
    assert.equal(other.report.summary.noReference, 1);
    return 'none';
  });

  await withCheck('标签与序列化字段稳定', async () => {
    assert.equal(adapterDiffKindLabel('embedded'), '协议帧');
    assert.equal(adapterDiffStatusLabel('no_reference'), '无参考');
    const { report } = await directCase('serialize', {
      previous: false,
      afterFiles: { 'requests/only.json': { response: { status: 200, body: 'ok' } } },
    });
    const serialized = serializeAdapterDiffReport(report);
    assert.equal(serialized.schema_version, 'eyeguard.adapter-diff/1');
    assert.equal(serialized.summary.no_reference, 1);
    assert.equal(serialized.items[0].after_artifact, 'requests/only.json');
    return serialized.schema_version;
  });

  await withCheck('敏感文本与嵌套字段脱敏', async () => {
    const jwtBefore = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJiZWZvcmUifQ.signature_before_123';
    const jwtAfter = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJhZnRlciJ9.signature_after_456';
    const multilineBefore = '"tokens": [\n"before-multiline-one",\n"before-multiline-two"\n]';
    const multilineAfter = '"tokens": [\n"after-multiline-one",\n"after-multiline-two"\n]';
    const escapedBefore = '"access\\u005ftoken": "before-escaped-secret"';
    const escapedAfter = '"access\\u005ftoken": "after-escaped-secret"';
    const yamlBefore = 'password: | # note\n  before-yaml-secret\n  before-yaml-second\nnext: before-visible';
    const yamlAfter = 'password: | # note\n  after-yaml-secret\n  after-yaml-second\nnext: after-visible';
    const headerBefore = 'headers["Authorization"]="before-header-secret"';
    const headerAfter = 'headers["Authorization"]="after-header-secret"';
    const embeddedBefore = '{"note":"password: before-embedded-secret"}';
    const embeddedAfter = '{"note":"password: after-embedded-secret"}';
    const yamlCommentBefore = 'password: # note\n  before-comment-secret\nnext: before-visible';
    const yamlCommentAfter = 'password: # note\n  after-comment-secret\nnext: after-visible';
    const yamlListBefore = 'tokens:\n  - before-list-one\n  - before-list-two\nnext: before-visible';
    const yamlListAfter = 'tokens:\n  - after-list-one\n  - after-list-two\nnext: after-visible';
    const dynamicKeyBefore = 'session-abcdefghijklmnopqrstuvwxyz123456';
    const dynamicKeyAfter = 'session-zyxwvutsrqponmlkjihgfedcba654321';
    const { report } = await directCase('redaction', {
      beforeFiles: {
        'requests/redact.json': {
          response: {
            status: 200,
            body: {
              auth: { tokens: ['before-token-secret'], nested: { password: 'before-password-secret' } },
              sessions: { [dynamicKeyBefore]: { password: 'before-dynamic-secret' } },
              note: `Bearer ${jwtBefore}`,
            },
          },
        },
        'execs/redact.json': {
          command: 'tool --token before-command-secret',
          exit_code: 0,
          changed_files: [],
          stdout: `tokens:["before-text-secret"]\n${jwtBefore}\n{"password":"before-json-secret"}\n${multilineBefore}\n${escapedBefore}\n${yamlBefore}\n${headerBefore}\n${embeddedBefore}\n${yamlCommentBefore}\n${yamlListBefore}`,
          stderr: '',
          error: 'token=before-error-secret',
        },
      },
      afterFiles: {
        'requests/redact.json': {
          response: {
            status: 200,
            body: {
              auth: { tokens: ['after-token-secret'], nested: { password: 'after-password-secret' } },
              sessions: { [dynamicKeyAfter]: { password: 'after-dynamic-secret' } },
              note: `Bearer ${jwtAfter}`,
            },
          },
        },
        'execs/redact.json': {
          command: 'tool --token after-command-secret',
          exit_code: 0,
          changed_files: [],
          stdout: `tokens:["after-text-secret"]\n${jwtAfter}\n{"password":"after-json-secret"}\n${multilineAfter}\n${escapedAfter}\n${yamlAfter}\n${headerAfter}\n${embeddedAfter}\n${yamlCommentAfter}\n${yamlListAfter}`,
          stderr: '',
          error: 'token=after-error-secret',
        },
      },
    });
    assert.equal(report.summary.changed, 2);
    const serialized = JSON.stringify(serializeAdapterDiffReport(report));
    for (const secret of [
      'before-token-secret', 'after-token-secret', 'before-password-secret', 'after-password-secret',
      'before-command-secret', 'after-command-secret', 'before-text-secret', 'after-text-secret',
      'before-json-secret', 'after-json-secret', 'before-error-secret', 'after-error-secret', jwtBefore, jwtAfter,
      'before-multiline-one', 'before-multiline-two', 'after-multiline-one', 'after-multiline-two',
      'before-escaped-secret', 'after-escaped-secret',
      'before-yaml-secret', 'before-yaml-second', 'after-yaml-secret', 'after-yaml-second',
      'before-header-secret', 'after-header-secret', 'before-embedded-secret', 'after-embedded-secret',
      'before-comment-secret', 'after-comment-secret', 'before-list-one', 'before-list-two',
      'after-list-one', 'after-list-two', 'before-dynamic-secret', 'after-dynamic-secret',
      dynamicKeyBefore, dynamicKeyAfter,
    ]) assert.ok(!serialized.includes(secret), `泄漏 ${secret}`);
    assert.ok(serialized.includes('[REDACTED]'));
    return 'nested tokens/password + flags + JSON text + JWT + YAML blocks + bracket keys + dynamic paths';
  });

  await withCheck('Bearer 跨行脱敏保持原始行号', async () => {
    const { report } = await directCase('redaction-lines', {
      beforeFiles: {
        'execs/folded.json': {
          command: 'fixture', exit_code: 0, changed_files: [],
          stdout: 'Bearer\nbefore-folded-secret\nbefore-footer', stderr: '',
        },
      },
      afterFiles: {
        'execs/folded.json': {
          command: 'fixture', exit_code: 0, changed_files: [],
          stdout: 'Bearer\nafter-folded-secret\nafter-footer', stderr: '',
        },
      },
    });
    const changes = report.items[0]?.changes ?? [];
    assert.ok(changes.some((change) => change.path === '$.stdout:line 2' && change.before === '[REDACTED]' && change.after === '[REDACTED]'));
    assert.ok(changes.some((change) => change.path === '$.stdout:line 3' && change.before === 'before-footer' && change.after === 'after-footer'));
    const serialized = JSON.stringify(serializeAdapterDiffReport(report));
    assert.ok(!serialized.includes('before-folded-secret'));
    assert.ok(!serialized.includes('after-folded-secret'));
    return 'line 2 redacted / line 3 preserved';
  });

  await withCheck('裸敏感词不跨行误脱敏', async () => {
    const { report } = await directCase('redaction-bare-word', {
      beforeFiles: {
        'execs/bare.json': {
          command: 'fixture', exit_code: 0, changed_files: [],
          stdout: 'token\nvalue=before-visible\nfooter', stderr: '',
        },
      },
      afterFiles: {
        'execs/bare.json': {
          command: 'fixture', exit_code: 0, changed_files: [],
          stdout: 'token\nvalue=after-visible\nfooter', stderr: '',
        },
      },
    });
    const change = report.items[0]?.changes.find((item) => item.path === '$.stdout:line 2');
    assert.equal(change?.before, 'value=before-visible');
    assert.equal(change?.after, 'value=after-visible');
    return 'next line preserved';
  });

  await withCheck('YAML 多行脱敏保持后续行号', async () => {
    const { report } = await directCase('redaction-yaml-lines', {
      beforeFiles: {
        'execs/block.json': {
          command: 'fixture', exit_code: 0, changed_files: [],
          stdout: 'password: |\n  before-block-secret\nnext: before-visible', stderr: '',
        },
        'execs/list.json': {
          command: 'fixture', exit_code: 0, changed_files: [],
          stdout: 'tokens:\n  - before-list-one\n  - before-list-two\nnext: before-visible', stderr: '',
        },
      },
      afterFiles: {
        'execs/block.json': {
          command: 'fixture', exit_code: 0, changed_files: [],
          stdout: 'password: |\n  after-block-secret\nnext: after-visible', stderr: '',
        },
        'execs/list.json': {
          command: 'fixture', exit_code: 0, changed_files: [],
          stdout: 'tokens:\n  - after-list-one\n  - after-list-two\nnext: after-visible', stderr: '',
        },
      },
    });
    const block = report.items.find((item) => item.name === 'block');
    const list = report.items.find((item) => item.name === 'list');
    assert.ok(block?.changes.some((change) => change.path === '$.stdout:line 3'
      && change.before === 'next: before-visible' && change.after === 'next: after-visible'));
    assert.ok(list?.changes.some((change) => change.path === '$.stdout:line 4'
      && change.before === 'next: before-visible' && change.after === 'next: after-visible'));
    return 'block line 3 / list line 4 preserved';
  });

  await withCheck('错形证据与解析错误不伪造相同', async () => {
    const { report } = await directCase('malformed-evidence', {
      beforeFiles: {
        'requests/bad.json': { unexpected: true },
        'requests/no-body.json': { response: { status: 200 } },
        'requests/parse.json': { response: { status: 200, body: 'before' } },
      },
      afterFiles: {
        'requests/bad.json': { unexpected: true },
        'requests/no-body.json': { response: { status: 200 } },
        'requests/parse.json': { response: { status: 200, body: 'after' } },
      },
      afterRawFiles: {
        'requests/parse.json': '{"access_token":"parse-error-secret", broken',
      },
    });
    assert.equal(report.summary.total, 3);
    assert.equal(report.summary.same, 0);
    assert.equal(report.summary.errors, 3);
    assert.ok(report.items.find((item) => item.name === 'bad')?.error.includes('结构无效'));
    assert.ok(report.items.find((item) => item.name === 'no-body')?.error.includes('结构无效'));
    assert.ok(report.items.find((item) => item.name === 'parse')?.error.includes('不是有效 JSON'));
    const serialized = JSON.stringify(serializeAdapterDiffReport(report));
    assert.ok(!serialized.includes('parse-error-secret'));
    return JSON.stringify(report.summary);
  });

  await withCheck('符号链接证据路径拒绝', async () => {
    const outsideDir = path.join(tempDir, 'outside-evidence');
    await mkdir(outsideDir, { recursive: true });
    await writeFile(path.join(outsideDir, 'outside.json'), JSON.stringify({
      response: { status: 200, body: 'outside-secret' },
    }), 'utf8');
    const { report } = await directCase('symlink', {
      beforeScenes: [directScene({ requests: [{ name: 'linked', artifact: 'requests/linked.json' }] })],
      afterScenes: [directScene({ requests: [{ name: 'linked', artifact: 'evidence-link/outside.json' }] })],
      beforeFiles: { 'requests/linked.json': { response: { status: 200, body: 'before' } } },
      prepare: async ({ currentDir }) => {
        await symlink(outsideDir, path.join(currentDir, 'evidence-link'), process.platform === 'win32' ? 'junction' : 'dir');
      },
    });
    assert.equal(report.summary.errors, 1);
    assert.ok(report.items[0]?.error.includes('越出运行目录'));
    assert.ok(!JSON.stringify(serializeAdapterDiffReport(report)).includes('outside-secret'));
    return report.items[0]?.error;
  });

  await withCheck('损坏场景历史回退', async () => {
    const { report, previousId } = await directCase('history-shape', {
      corrupt: true,
      beforeFiles: { 'requests/only.json': { response: { status: 200, body: 'ok' } } },
      afterFiles: { 'requests/only.json': { response: { status: 200, body: 'ok' } } },
      prepare: async ({ configDir }) => {
        const malformedDir = path.join(configDir, '.eyeguard', 'runs', 'zz-malformed-scene');
        await mkdir(malformedDir, { recursive: true });
        await writeFile(path.join(malformedDir, 'result.json'), JSON.stringify({
          runId: 'bad-scene', project: 'p3l-direct', type: 'api',
          createdAt: '2026-01-01T12:00:00.000Z', scenes: [null],
        }), 'utf8');
      },
    });
    assert.equal(report.reference.runId, previousId);
    assert.equal(report.summary.same, 1);
    return report.reference.runId;
  });

  await withCheck('本轮零证据报告全部移除', async () => {
    const { report, previousId } = await directCase('all-removed', {
      afterScenes: [],
      beforeFiles: { 'requests/only.json': { response: { status: 200, body: 'ok' } } },
    });
    assert.equal(report.reference.runId, previousId);
    assert.equal(report.summary.total, 1);
    assert.equal(report.summary.removed, 1);
    assert.equal(report.items[0]?.beforeArtifact, 'requests/only.json');
    return JSON.stringify(report.summary);
  });
}

function withTimeout(promise, timeoutMs, label) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${label}超时`)), timeoutMs);
    }),
  ]).finally(() => clearTimeout(timer));
}

async function scenarioMcp(apiRuns) {
  if (!apiRuns) {
    record('MCP 差异摘要', false, 'API 运行缺失');
    return;
  }
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [cli, 'mcp', '--config', apiRuns.second.config],
    cwd: root,
    env: { ...process.env },
    stderr: 'pipe',
  });
  const client = new Client({ name: 'eyeguard-acceptance-p3l', version: '1.0.0' });
  try {
    await withTimeout(client.connect(transport), 30000, 'MCP 连接');
    const tools = await client.listTools();
    record('MCP 工具清单未扩张', tools.tools.map((tool) => tool.name).sort().join(',') ===
      'approve_baseline,approve_perf_baseline,baseline_impact,get_report,get_strategy,get_trend,list_adapters,list_baselines,list_bug_history,list_causal_hypotheses,list_projects,run_check,run_explore,run_security_review',
    tools.tools.map((tool) => tool.name).sort().join(','));

    const response = await client.callTool({ name: 'get_report', arguments: { run_id: apiRuns.second.runId } });
    const report = JSON.parse(response.content?.[0]?.text ?? '{}');
    record('MCP 差异摘要与产物路径', report.adapter_diff?.reference.run_id === apiRuns.first.runId
      && report.adapter_diff.verdict_impact === 'none'
      && report.adapter_diff.summary.changed === 4
      && report.adapter_diff.summary.no_reference === 0
      && report.adapter_diff.items.length === 7
      && report.adapter_diff.items.every((item) => item.changes.length <= 20)
      && report.artifacts.adapter_diff_json?.endsWith('adapter-diffs.json'), JSON.stringify(report.adapter_diff?.summary));
  } finally {
    await client.close().catch(() => undefined);
  }
}

async function main() {
  await rm(tempDir, { recursive: true, force: true });
  await mkdir(tempDir, { recursive: true });
  if (await isPortOpen(apiPort) || await isPortOpen(tcpPort)) {
    throw new Error(`端口 ${apiPort}/${tcpPort} 已被占用，无法启动 P3-L 本地夹具`);
  }
  await startServers();
  try {
    await scenarioCliSurface();
    const apiRuns = await scenarioApi();
    await scenarioCliDiff();
    await scenarioEmbedded();
    await scenarioDirectContracts();
    await scenarioMcp(apiRuns);
  } finally {
    await stopServers();
  }
  record('本地夹具端口释放', !(await isPortOpen(apiPort)) && !(await isPortOpen(tcpPort)));
  console.log('');
  console.log(`验收结果：${checks.length - failed}/${checks.length} 通过`);
  console.log(`不重复用例：${checks.length} 项；断言/检查：${checks.length} 项（本脚本每项为一个完整验收点）`);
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
  await stopServers();
  process.exitCode = 2;
});
