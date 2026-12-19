import { spawn, spawnSync } from 'node:child_process';
import { access, appendFile, mkdir, readFile, readdir, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';
import { stringify } from 'yaml';
import { PACKAGE_VERSION } from './lib/package-version.mjs';

const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const cli = path.join(root, 'dist', 'cli', 'index.js');
const tempDir = path.join(root, '.tmp', 'acceptance-p3m');
const soakDir = path.join(tempDir, '.eyeguard', 'soak');
const externalPort = 5234;
const coldPort = 5235;
const externalBase = `http://127.0.0.1:${externalPort}`;
const coldBase = `http://127.0.0.1:${coldPort}`;
const { runSoak, soakExitCode, parseSoakDuration, parseSoakInterval, parseSoakRunCount, loadSoakReport } =
  await import(pathToFileURL(path.join(root, 'dist', 'soak', 'run.js')).href);
const { renderSoakHtml } = await import(pathToFileURL(path.join(root, 'dist', 'soak', 'report.js')).href);
const { loadConfig } = await import(pathToFileURL(path.join(root, 'dist', 'config', 'load.js')).href);

const checks = [];
let failed = 0;
let stableReport;
let stableConfigPath;
const servers = [];
const sockets = new Set();
const stats = { stable: 0, sequence: 0, cold: 0 };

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
        child.kill('SIGKILL');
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

async function listSoakIds() {
  if (!(await exists(soakDir))) return [];
  const entries = await readdir(soakDir, { withFileTypes: true });
  return entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name);
}

async function writeConfig(name, config) {
  const file = path.join(tempDir, `${name}.yaml`);
  await writeFile(file, stringify(config), 'utf8');
  return file;
}

function apiScene(name, route, checks = [{ type: 'deterministic', expr: 'status === 200', description: 'HTTP 状态必须为 200' }]) {
  return {
    name,
    actions: [{ request: { name, url: route } }],
    checks,
  };
}

function configFor(project, baseUrl, scenes, extra = {}) {
  return {
    project,
    type: 'api',
    ready_wait_ms: 5000,
    api: { base_url: baseUrl, timeout_ms: 3000 },
    gate: {
      allow_unknown: false,
      require_all_checks_compiled: true,
      coverage: {},
    },
    scenes,
    ...extra,
  };
}

async function runSoakCase(label, config, args) {
  const file = await writeConfig(label, config);
  const before = new Set(await listSoakIds());
  const proc = await runCli(['soak', config.project, '--config', file, ...args]);
  const created = (await listSoakIds()).filter((id) => !before.has(id));
  if (created.length !== 1) {
    throw new Error(`新增 soak 目录 ${created.length} 个；${tail(proc.output)}`);
  }
  const report = await readJson(path.join(soakDir, created[0], 'soak.json'));
  return { proc, report, configPath: file, soakId: created[0] };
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

async function startExternalServer() {
  const server = trackServer(http.createServer((req, res) => {
    const route = new URL(req.url ?? '/', externalBase).pathname;
    if (route === '/stats') {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ ...stats, pid: process.pid }));
      return;
    }
    if (route === '/stable') {
      stats.stable += 1;
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ ok: true, stable: true }));
      return;
    }
    if (route === '/sequence') {
      stats.sequence += 1;
      res.statusCode = stats.sequence === 2 || stats.sequence === 3 ? 500 : 200;
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ ok: res.statusCode === 200, sequence: stats.sequence }));
      return;
    }
    if (route === '/slow') {
      setTimeout(() => {
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ ok: true, slow: true }));
      }, 800);
      return;
    }
    if (route === '/favicon.ico') {
      res.statusCode = 204;
      res.end();
      return;
    }
    if (route === '/') {
      res.setHeader('content-type', 'text/html; charset=utf-8');
      res.end('<!doctype html><html><head><title>soak baseline</title></head><body><h1>soak baseline</h1></body></html>');
      return;
    }
    res.statusCode = 404;
    res.end('not found');
  }));
  await listen(server, externalPort);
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

async function cleanupColdServers() {
  if (!(await isPortOpen(coldPort))) return;
  const pidFile = path.join(tempDir, 'cold-server.pids');
  if (!(await exists(pidFile))) return;
  const pids = (await readFile(pidFile, 'utf8')).split(/\r?\n/).filter((value) => /^\d+$/.test(value));
  for (const pid of pids) {
    if (process.platform === 'win32') {
      spawnSync('taskkill', ['/pid', pid, '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    } else {
      try { process.kill(Number(pid), 'SIGKILL'); } catch { /* 进程已退出 */ }
    }
  }
}

async function scenarioCliAndValidation() {
  await withCheck('CLI 版本与 soak 命令面', async () => {
    const version = await runCli(['--version'], 30000);
    const help = await runCli(['soak', '--help'], 30000);
    const reportHelp = await runCli(['soak-report', '--help'], 30000);
    const init = await runCli(['init', '--dir', path.join(tempDir, 'init')], 30000);
    assert.equal(version.status, 0);
    assert.equal(version.stdout.trim(), PACKAGE_VERSION);
    assert.match(help.output, /--runs/);
    assert.match(help.output, /--duration/);
    assert.match(help.output, /--stop-on/);
    assert.match(help.output, /--segment/);
    assert.match(help.output, /--resume/);
    assert.equal(reportHelp.status, 0);
    assert.match(init.output, /eyeguard soak <project>/);
    return `版本 ${version.stdout.trim()}，soak 与 soak-report 可用`;
  });

  await withCheck('soak 参数解析边界', async () => {
    assert.equal(parseSoakDuration('250ms'), 250);
    assert.equal(parseSoakDuration('1.5s'), 1500);
    assert.equal(parseSoakDuration('2m'), 120000);
    assert.equal(parseSoakDuration('1h'), 3600000);
    assert.equal(parseSoakDuration('1d'), 86400000);
    assert.equal(parseSoakInterval('0'), 0);
    assert.equal(parseSoakInterval('5s'), 5000);
    assert.equal(parseSoakRunCount('100000'), 100000);
    assert.throws(() => parseSoakDuration('0ms'), /1ms/);
    assert.throws(() => parseSoakDuration('31d'), /30 天/);
    assert.throws(() => parseSoakInterval('-1s'), /无效/);
    assert.throws(() => parseSoakRunCount('0'), /1～100000/);
    return 'ms/s/m/h/d 与 0 间隔边界正确';
  });

  await withCheck('soak 缺少上限拒绝', async () => {
    const file = await writeConfig('p3m-no-bound', configFor('p3m-no-bound', externalBase, [apiScene('stable', '/stable')]));
    const before = new Set(await listSoakIds());
    const proc = await runCli(['soak', 'p3m-no-bound', '--config', file], 30000);
    assert.equal(proc.status, 2);
    assert.match(proc.output, /至少需要 --runs 或 --duration/);
    assert.deepEqual((await listSoakIds()).filter((id) => !before.has(id)), []);
    return '未生成伪造报告';
  });

  await withCheck('soak 非法参数拒绝', async () => {
    const file = await writeConfig('p3m-invalid', configFor('p3m-invalid', externalBase, [apiScene('stable', '/stable')]));
    for (const args of [
      ['--runs', '0'],
      ['--duration', '0ms'],
      ['--runs', '1', '--interval', '-1s'],
      ['--runs', '1', '--stop-on', 'pass'],
    ]) {
      const proc = await runCli(['soak', 'p3m-invalid', '--config', file, ...args], 30000);
      assert.equal(proc.status, 2, proc.output);
    }
    const mismatch = await runCli(['soak', 'wrong-project', '--config', file, '--runs', '1'], 30000);
    assert.equal(mismatch.status, 2);
    assert.match(mismatch.output, /不一致/);
    return '轮数、时长、间隔、停止条件与项目名校验生效';
  });
}

async function scenarioMainSoak() {
  const config = configFor('p3m-stable', externalBase, [apiScene('stable', '/stable')]);
  stableConfigPath = await writeConfig('p3m-stable', config);
  const beforeStable = stats.stable;
  const result = await runSoakCase('p3m-stable', config, ['--runs', '3']);
  stableReport = result.report;

  await withCheck('稳定服务三轮运行与契约', async () => {
    assert.equal(result.proc.status, 0, result.proc.output);
    assert.equal(result.proc.timedOut, false);
    assert.equal(stableReport.schemaVersion, 'eyeguard.soak/1');
    assert.equal(stableReport.status, 'completed');
    assert.equal(stableReport.stopReason, 'max_runs');
    assert.equal(stableReport.verdict, 'pass');
    assert.equal(stableReport.plan.maxRuns, 3);
    assert.equal(stableReport.plan.lifecycle, 'external');
    assert.equal(stableReport.plan.baselinePolicy, 'candidate_only');
    assert.equal(stableReport.summary.totalRounds, 3);
    assert.equal(stableReport.summary.pass, 3);
    assert.equal(stats.stable - beforeStable, 3);
    assert.ok(await exists(stableReport.artifacts.json));
    assert.ok(await exists(stableReport.artifacts.markdown));
    assert.ok(await exists(stableReport.artifacts.html));
    return '3 轮可发布，schema eyeguard.soak/1';
  });

  await withCheck('逐轮证据与原始门禁隔离', async () => {
    assert.equal(stableReport.rounds.length, 3);
    for (const [index, round] of stableReport.rounds.entries()) {
      assert.equal(round.index, index + 1);
      assert.equal(round.execution, 'completed');
      assert.equal(round.verdict, 'pass');
      assert.equal(round.sceneCount, 1);
      assert.ok(round.durationMs >= 0);
      assert.ok(round.runnerRssMb > 0);
      assert.ok(await exists(round.resultJson));
      assert.ok(await exists(round.reportMarkdown));
      assert.ok(await exists(round.reportHtml));
      const original = await readJson(round.resultJson);
      assert.equal(original.verdict, 'pass');
      assert.equal(original.verdictLabel, '可发布');
    }
    return '每轮 result/report 路径可追溯，原结论未改写';
  });

  await withCheck('soak 汇总趋势统计', async () => {
    const summary = stableReport.summary;
    assert.equal(summary.completedRuns, 3);
    assert.equal(summary.errors, 0);
    assert.equal(summary.issues, 0);
    assert.equal(summary.unpricedCalls, 0);
    assert.equal(summary.costComplete, true);
    assert.equal(summary.verdictChanges, 0);
    assert.equal(summary.recoveredRuns, 0);
    assert.equal(summary.maxNonPassStreak, 0);
    assert.ok(summary.runDurationMs.min <= summary.runDurationMs.avg);
    assert.ok(summary.runDurationMs.avg <= summary.runDurationMs.max);
    assert.ok(summary.runDurationMs.p95 >= summary.runDurationMs.min);
    assert.ok(summary.runDurationMs.p95 <= summary.runDurationMs.max);
    assert.ok(Number.isFinite(summary.runnerRssGrowthMb));
    return `耗时 avg ${summary.runDurationMs.avg}ms / p95 ${summary.runDurationMs.p95}ms`;
  });

  await withCheck('soak 与跨运行差异链一致', async () => {
    const diffs = [];
    for (const round of stableReport.rounds) {
      const original = await readJson(round.resultJson);
      diffs.push(original.adapterDiff);
      assert.equal(original.adapterDiff.verdictImpact, 'none');
    }
    assert.equal(diffs[0].reference.status, 'none');
    assert.equal(diffs[1].reference.runId, stableReport.rounds[0].runId);
    assert.equal(diffs[2].reference.runId, stableReport.rounds[1].runId);
    return '首次无参考，后续指向上轮且 verdictImpact=none';
  });

  await withCheck('Markdown HTML 控制台报告一致', async () => {
    const markdown = await readFile(stableReport.artifacts.markdown, 'utf8');
    const html = await readFile(stableReport.artifacts.html, 'utf8');
    assert.match(markdown, /不回写单次三态结论/);
    assert.match(markdown, /基线策略：仅候选/);
    assert.match(markdown, /p3m-stable/);
    assert.match(html, /<html lang="zh-CN">/);
    assert.match(html, /长时浸泡报告/);
    assert.match(html, /p3m-stable/);
    const viewed = await runCli(['soak-report', stableReport.soakId, '--config', stableConfigPath], 30000);
    assert.equal(viewed.status, 0, viewed.output);
    assert.match(viewed.output, /不改写任何单次运行结论/);
    assert.match(viewed.output, /总轮数|轮次：3/);
    return '三种展示与 soak-report 回读一致';
  });

  await withCheck('soak-report 可回读', async () => {
    const proc = await runCli(['soak-report', stableReport.soakId, '--config', stableConfigPath], 30000);
    assert.equal(proc.status, 0, proc.output);
    assert.match(proc.output, new RegExp(stableReport.soakId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    assert.ok(proc.output.includes(stableReport.artifacts.json));
    assert.equal(soakExitCode(stableReport), 0);
    return stableReport.soakId;
  });

  await withCheck('soak 不自动建立 Web 批准基线', async () => {
    const config = {
      project: 'p3m-baseline',
      type: 'web',
      base_url: externalBase,
      ready_wait_ms: 5000,
      browser: 'msedge',
      headless: true,
      baseline: { require_approval: false },
      scenes: [{
        name: 'page',
        actions: [{ goto: '/' }, { wait_ms: 100 }, { screenshot: 'page' }],
        checks: [{ type: 'deterministic', expr: "document.title === 'soak baseline'", description: '页面标题正确' }],
      }],
    };
    const result = await runSoakCase('p3m-baseline', config, ['--runs', '1']);
    assert.equal(result.proc.status, 1, result.proc.output);
    assert.equal(result.report.status, 'completed');
    assert.equal(result.report.verdict, 'needs_review');
    const original = await readJson(result.report.rounds[0].resultJson);
    assert.equal(original.scenes[0].baseline.status, 'candidate');
    assert.equal(await exists(path.join(tempDir, '.eyeguard', 'baselines', 'p3m-baseline', 'page', 'baseline.png')), false);
    assert.equal(await exists(path.join(tempDir, '.eyeguard', 'baselines', 'approvals.jsonl')), false);
    return 'require_approval=false 仍只生成候选，未写基线或审批日志';
  });
}

async function scenarioControls() {
  await withCheck('场景筛选只运行目标场景', async () => {
    const config = configFor('p3m-scene', externalBase, [
      apiScene('stable', '/stable'),
      apiScene('sequence', '/sequence'),
    ]);
    const result = await runSoakCase('p3m-scene', config, ['--runs', '2', '--scene', 'stable']);
    assert.equal(result.proc.status, 0, result.proc.output);
    assert.equal(result.report.plan.scene, 'stable');
    assert.deepEqual(result.report.rounds.map((round) => round.sceneCount), [1, 1]);
    assert.deepEqual(result.report.rounds.map((round) => round.verdict), ['pass', 'pass']);
    return '仅 stable 场景执行两轮';
  });

  await withCheck('结论切换与恢复统计', async () => {
    stats.sequence = 0;
    const config = configFor('p3m-sequence', externalBase, [apiScene('sequence', '/sequence')]);
    const result = await runSoakCase('p3m-sequence', config, ['--runs', '4']);
    assert.equal(result.proc.status, 2, result.proc.output);
    assert.equal(result.report.status, 'completed');
    assert.equal(result.report.verdict, 'blocked');
    assert.deepEqual(result.report.rounds.map((round) => round.verdict), ['pass', 'blocked', 'blocked', 'pass']);
    assert.equal(result.report.summary.pass, 2);
    assert.equal(result.report.summary.blocked, 2);
    assert.equal(result.report.summary.verdictChanges, 2);
    assert.equal(result.report.summary.recoveredRuns, 1);
    assert.equal(result.report.summary.maxNonPassStreak, 2);
    return 'pass→blocked→blocked→pass，切换 2 / 恢复 1 / 最长非通过 2';
  });

  await withCheck('stop-on block 提前停止', async () => {
    stats.sequence = 0;
    const config = configFor('p3m-stop', externalBase, [apiScene('sequence', '/sequence')]);
    const result = await runSoakCase('p3m-stop', config, ['--runs', '10', '--stop-on', 'block']);
    assert.equal(result.proc.status, 2, result.proc.output);
    assert.equal(result.report.status, 'stopped');
    assert.equal(result.report.stopReason, 'stop_on_verdict');
    assert.equal(result.report.summary.totalRounds, 2);
    assert.equal(soakExitCode(result.report), 2);
    return '第 2 轮阻断后停止，未继续后续轮次';
  });

  await withCheck('duration 到点停止', async () => {
    const config = configFor('p3m-duration', externalBase, [apiScene('stable', '/stable')]);
    const result = await runSoakCase('p3m-duration', config, ['--duration', '500ms', '--interval', '5s']);
    assert.equal(result.proc.status, 0, result.proc.output);
    assert.equal(result.report.status, 'completed');
    assert.equal(result.report.stopReason, 'duration');
    assert.ok(result.report.summary.totalRounds >= 1);
    assert.ok(result.report.durationMs >= 500);
    return `${result.report.summary.totalRounds} 轮 / ${result.report.durationMs}ms`;
  });

  await withCheck('慢轮耗尽 duration 时明确提前停止', async () => {
    const config = configFor('p3m-slow-duration', externalBase, [apiScene('slow', '/slow')]);
    const result = await runSoakCase('p3m-slow-duration', config, ['--duration', '100ms']);
    assert.equal(result.proc.status, 2, result.proc.output);
    assert.equal(result.report.status, 'stopped');
    assert.equal(result.report.stopReason, 'duration');
    assert.equal(result.report.summary.totalRounds, 1);
    assert.equal(result.report.rounds[0].verdict, 'pass');
    assert.ok(result.report.durationMs >= 700);
    assert.match(result.report.error, /当前轮执行期间耗尽/);
    assert.equal(soakExitCode(result.report), 2);
    return `慢轮完整保留，实际 ${result.report.durationMs}ms，未伪装为按时完成`;
  });
}

async function scenarioSegmentedResume() {
  await withCheck('分段暂停与 --resume 续跑同一 soak', async () => {
    const config = configFor('p3m-resume', externalBase, [apiScene('stable', '/stable')]);
    const file = await writeConfig('p3m-resume', config);
    const before = new Set(await listSoakIds());
    const first = await runCli([
      'soak', config.project, '--config', file, '--runs', '3', '--interval', '20ms', '--segment', '1ms',
    ]);
    assert.equal(first.status, 0, first.output);
    const created = (await listSoakIds()).filter((id) => !before.has(id));
    assert.equal(created.length, 1);
    const soakId = created[0];
    const paused = await readJson(path.join(soakDir, soakId, 'soak.json'));
    assert.equal(paused.status, 'paused');
    assert.equal(paused.stopReason, 'segment');
    assert.equal(paused.rounds.length, 1);
    assert.equal(paused.verdict, 'pass');

    const mismatch = await runCli(['soak', config.project, '--config', file, '--resume', soakId, '--runs', '99']);
    assert.equal(mismatch.status, 2, mismatch.output);
    assert.match(mismatch.output, /沿用原计划/);

    const second = await runCli(['soak', config.project, '--config', file, '--resume', soakId, '--runs', '3']);
    assert.equal(second.status, 0, second.output);
    const done = await readJson(path.join(soakDir, soakId, 'soak.json'));
    assert.equal(done.status, 'completed');
    assert.equal(done.stopReason, 'max_runs');
    assert.equal(done.summary.totalRounds, 3);
    assert.deepEqual(done.rounds.map((round) => round.index), [1, 2, 3]);
    assert.equal(done.soakId, soakId);
    const after = (await listSoakIds()).filter((id) => !before.has(id));
    assert.deepEqual(after, [soakId]);
    return `${soakId} 分段暂停 1 轮后续跑到 3 轮，未新建第二个 soak`;
  });
}

async function scenarioLifecycle() {
  await withCheck('冷启动生命周期逐轮回收', async () => {
    const coldScript = path.join(tempDir, 'cold-server.mjs');
    const pidFile = path.join(tempDir, 'cold-server.pids');
    await writeFile(coldScript, `import http from 'node:http';
import { appendFileSync } from 'node:fs';
appendFileSync(${JSON.stringify(pidFile)}, process.pid + '\\n');
http.createServer((req, res) => {
  res.setHeader('content-type', 'application/json');
  res.end(JSON.stringify({ ok: true, cold: true, pid: process.pid }));
}).listen(${coldPort}, '127.0.0.1');
`, 'utf8');
    await rm(pidFile, { force: true });
    const command = `"${process.execPath}" "${coldScript}"`;
    const config = configFor('p3m-cold', coldBase, [apiScene('stable', '/stable')], { start_command: command });
    const result = await runSoakCase('p3m-cold', config, ['--runs', '2']);
    assert.equal(result.proc.status, 0, result.proc.output);
    assert.equal(result.report.plan.lifecycle, 'per_run');
    assert.deepEqual(result.report.rounds.map((round) => round.verdict), ['pass', 'pass']);
    const pids = (await readFile(pidFile, 'utf8')).split(/\r?\n/).filter(Boolean);
    assert.equal(pids.length, 2);
    assert.notEqual(pids[0], pids[1]);
    assert.equal(await isPortOpen(coldPort), false);
    return `两次冷启动 PID ${pids.join(' / ')}，端口已回收`;
  });

  await withCheck('外部常驻生命周期不重启目标', async () => {
    const before = stats.stable;
    const config = configFor('p3m-external', externalBase, [apiScene('stable', '/stable')]);
    const result = await runSoakCase('p3m-external', config, ['--runs', '2']);
    assert.equal(result.proc.status, 0, result.proc.output);
    assert.equal(result.report.plan.lifecycle, 'external');
    assert.equal(stats.stable - before, 2);
    assert.equal(await isPortOpen(externalPort), true);
    const response = await fetch(`${externalBase}/stats`);
    const current = await response.json();
    assert.equal(current.pid, process.pid);
    return '同一外部服务连续接收两轮请求，PID 未变化';
  });
}

async function scenarioInterruption() {
  await withCheck('AbortSignal 轮间中断保留报告', async () => {
    const config = await loadConfig(stableConfigPath);
    const controller = new AbortController();
    let timer;
    const report = await runSoak(config, {
      maxRuns: 10,
      intervalMs: 5000,
      signal: controller.signal,
      onProgress: (message) => {
        if (message.includes('第 1 轮完成')) timer = setTimeout(() => controller.abort(), 50);
      },
    });
    clearTimeout(timer);
    assert.equal(report.status, 'interrupted');
    assert.equal(report.stopReason, 'signal');
    assert.equal(report.summary.totalRounds, 1);
    assert.equal(report.rounds[0].verdict, 'pass');
    assert.equal(soakExitCode(report), 2);
    assert.ok(await exists(report.artifacts.json));
    const saved = await readJson(report.artifacts.json);
    assert.equal(saved.status, 'interrupted');
    assert.equal(saved.rounds.length, 1);
    return '当前轮完成后停止，检查点未丢失';
  });

  await withCheck('预中止不伪造零轮通过', async () => {
    const config = await loadConfig(stableConfigPath);
    const controller = new AbortController();
    controller.abort();
    const report = await runSoak(config, { maxRuns: 1, signal: controller.signal });
    assert.equal(report.status, 'interrupted');
    assert.equal(report.stopReason, 'signal');
    assert.equal(report.summary.totalRounds, 0);
    assert.equal(report.verdict, null);
    assert.equal(soakExitCode(report), 2);
    return '0 轮 / 中断 / 退出码 2';
  });
}

async function scenarioReportSecurity() {
  await withCheck('报告读取拒绝损坏与缺失', async () => {
    const missing = await runCli(['soak-report', 'does-not-exist', '--config', stableConfigPath], 30000);
    assert.equal(missing.status, 2);
    assert.match(missing.output, /找不到 soak 报告/);
    const brokenDir = path.join(soakDir, 'broken');
    await mkdir(brokenDir, { recursive: true });
    await writeFile(path.join(brokenDir, 'soak.json'), JSON.stringify({ schemaVersion: 'wrong', rounds: [] }), 'utf8');
    const broken = await runCli(['soak-report', 'broken', '--config', stableConfigPath], 30000);
    assert.equal(broken.status, 2);
    assert.match(broken.output, /格式错误/);
    return '缺失与错形证据均不伪造可读报告';
  });

  await withCheck('报告路径拒绝穿越与 junction', async () => {
    const traversal = await runCli(['soak-report', '../outside', '--config', stableConfigPath], 30000);
    assert.equal(traversal.status, 2);
    assert.match(traversal.output, /无效的 soak 编号/);
    const outside = path.join(tempDir, 'outside-soak');
    const linked = path.join(soakDir, 'linked');
    await mkdir(outside, { recursive: true });
    await writeFile(path.join(outside, 'soak.json'), JSON.stringify(stableReport), 'utf8');
    await symlink(outside, linked, process.platform === 'win32' ? 'junction' : 'dir');
    try {
      const proc = await runCli(['soak-report', 'linked', '--config', stableConfigPath], 30000);
      assert.equal(proc.status, 2);
      assert.match(proc.output, /越出项目目录/);
    } finally {
      await unlink(linked);
    }
    return '词法穿越与真实路径越界均拒绝';
  });

  await withCheck('soak 根 junction 不得越界读写', async () => {
    const projectDir = path.join(tempDir, 'junction-project');
    const outside = path.join(tempDir, 'outside-root');
    const linkedRoot = path.join(projectDir, '.eyeguard', 'soak');
    await mkdir(path.join(projectDir, '.eyeguard'), { recursive: true });
    await mkdir(outside, { recursive: true });
    await symlink(outside, linkedRoot, process.platform === 'win32' ? 'junction' : 'dir');
    try {
      const configPath = path.join(projectDir, 'eyeguard.yaml');
      await writeFile(configPath, stringify(configFor('p3m-root-junction', externalBase, [apiScene('stable', '/stable')])), 'utf8');
      const config = await loadConfig(configPath);
      await assert.rejects(runSoak(config, { maxRuns: 1 }), /越出项目目录|符号链接/);
      await assert.rejects(loadSoakReport(projectDir, 'any'), /越出项目目录|符号链接/);
      assert.deepEqual(await readdir(outside), []);
    } finally {
      await unlink(linkedRoot);
    }
    const parentProjectDir = path.join(tempDir, 'junction-parent-project');
    const parentOutside = path.join(tempDir, 'outside-parent');
    const linkedState = path.join(parentProjectDir, '.eyeguard');
    await mkdir(parentProjectDir, { recursive: true });
    await mkdir(parentOutside, { recursive: true });
    await symlink(parentOutside, linkedState, process.platform === 'win32' ? 'junction' : 'dir');
    try {
      const configPath = path.join(parentProjectDir, 'eyeguard.yaml');
      await writeFile(configPath, stringify(configFor('p3m-parent-junction', externalBase, [apiScene('stable', '/stable')])), 'utf8');
      const config = await loadConfig(configPath);
      await assert.rejects(runSoak(config, { maxRuns: 1 }), /越出项目目录|符号链接/);
      assert.deepEqual(await readdir(parentOutside), []);
    } finally {
      await unlink(linkedState);
    }
    return '项目外 soak 根在写入与回读两侧均拒绝，项目外状态根不会先落盘';
  });

  await withCheck('HTML 报告转义错误文本', async () => {
    const injected = structuredClone(stableReport);
    injected.error = '<script>alert("soak")</script>';
    const html = renderSoakHtml(injected);
    assert.ok(!html.includes('<script>alert("soak")</script>'));
    assert.ok(html.includes('&lt;script&gt;alert(&quot;soak&quot;)&lt;/script&gt;'));
    return '错误文本按 HTML 实体转义';
  });
}

async function scenarioCleanup() {
  await stopServers();
  await withCheck('端口与进程回收', async () => {
    assert.equal(await isPortOpen(externalPort), false);
    assert.equal(await isPortOpen(coldPort), false);
    return '5234/5235 均已释放';
  });
}

await rm(tempDir, { recursive: true, force: true });
await mkdir(tempDir, { recursive: true });
try {
  await startExternalServer();
  await scenarioCliAndValidation();
  await scenarioMainSoak();
  await scenarioControls();
  await scenarioSegmentedResume();
  await scenarioLifecycle();
  await scenarioInterruption();
  await scenarioReportSecurity();
  await scenarioCleanup();
} finally {
  await stopServers();
  await cleanupColdServers();
}

console.log('');
console.log(`验收结果：${checks.length - failed}/${checks.length} 通过`);
console.log(`不重复用例：${checks.length} 项；完整检查：${checks.length} 项（每项为一个完整验收点）`);
process.exitCode = failed === 0 ? 0 : 1;
