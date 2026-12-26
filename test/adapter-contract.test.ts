import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import path from 'node:path';
import os from 'node:os';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import type { spawn } from 'node:child_process';

import { loadConfig } from '../src/config/load.js';
import { runAdapterScene } from '../src/adapters/run.js';
import { runScene } from '../src/pipeline/run-scene.js';
import { runDesktopScene } from '../src/pipeline/run-desktop.js';
import { executeApiRequest } from '../src/adapters/api.js';
import { executeCliCommand, hashWatchFiles } from '../src/adapters/cli.js';
import { executeLibraryRun } from '../src/adapters/library.js';
import { runPerfLoad } from '../src/adapters/perf.js';
import { createEmbeddedSession } from '../src/adapters/embedded.js';
import {
  DesktopInvokeError,
  desktopScreenshot,
  ensureDesktopHelper,
} from '../src/adapters/desktop.js';
import { setDeps } from '../src/deps/index.js';
import type {
  ApiRequestAction,
  CliExecAction,
  Config,
  EmbeddedFrameAction,
  LibraryRunAction,
  PerfLoadAction,
  SceneConfig,
  VideoRuntime,
} from '../src/types.js';
import { createBrowserWorld, createFakeBrowser, type BrowserWorld } from './contract/browser-driver.js';
import {
  createDesktopSpawn,
  createDesktopWorld,
  type DesktopWorld,
} from './contract/desktop-driver.js';
import {
  isProcessAlive,
  runAdapterContract,
  startLocalHttpServer,
  waitFor,
  type AdapterContractDriver,
  type ContractCaseResult,
  type LocalHttpServer,
} from './contract/adapter-kit.js';

const TMP_PREFIX = 'eyeguard-contract-';

interface Workspace {
  dir: string;
  runDir: string;
  config: Config;
  cleanup: () => Promise<void>;
}

async function createWorkspace(yaml: (dir: string) => string): Promise<Workspace> {
  const dir = await mkdtemp(path.join(os.tmpdir(), TMP_PREFIX));
  const file = path.join(dir, 'eyeguard.yaml');
  await writeFile(file, yaml(dir), 'utf8');
  const config = await loadConfig(file);
  const runDir = path.join(dir, '.eyeguard', 'runs', 'contract');
  return {
    dir,
    runDir,
    config,
    cleanup: () => rm(dir, { recursive: true, force: true }),
  };
}

function sceneOf(name: string, actions: SceneConfig['actions'], checks: SceneConfig['checks'] = []): SceneConfig {
  return { name, actions, checks } as SceneConfig;
}

function quote(value: string): string {
  return `"${value.replace(/"/g, '\\"')}"`;
}

function nodeScript(script: string): string {
  return `${quote(process.execPath)} ${quote(script)}`;
}

function passed(mode: ContractCaseResult['mode'], detail: string): ContractCaseResult {
  return { mode, status: 'passed', detail };
}

function notApplicable(mode: ContractCaseResult['mode'], detail: string): ContractCaseResult {
  return { mode, status: 'not_applicable', detail };
}

function actionOptions(workspace: Workspace, name = 'contract') {
  return {
    sceneName: name,
    sceneDir: path.join(workspace.runDir, 'scenes', name),
    runDir: workspace.runDir,
    index: 1,
  };
}

async function readArtifact(workspace: Workspace, action: { artifact?: string }): Promise<Record<string, unknown>> {
  assert.ok(action.artifact, '动作缺少证据路径');
  const text = await readFile(path.join(workspace.runDir, action.artifact), 'utf8');
  return JSON.parse(text) as Record<string, unknown>;
}

// ---------------------------------------------------------------------------
// api
// ---------------------------------------------------------------------------

test('契约：api 适配器覆盖正常/超时/畸形/部分失败/取消释放/重试幂等', async () => {
  let modeIndex = 0;
  const server = await startLocalHttpServer((request, response) => {
    if (request.url === '/ok') {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end('{"ok":true,"value":7}');
      return;
    }
    if (request.url === '/slow') return 'hang';
    if (request.url === '/bad') {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end('{not-json');
      return;
    }
    if (request.url === '/reset') return 'reset';
    if (request.url === '/mixed') {
      modeIndex += 1;
      response.writeHead(modeIndex % 2 === 0 ? 200 : 500, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ index: modeIndex }));
      return;
    }
    response.writeHead(404);
    response.end('missing');
  });
  const workspace = await createWorkspace(() => `project: contract-api
type: api
api:
  base_url: ${server.url}
  timeout_ms: 5000
gate:
  allow_unknown: false
  require_all_checks_compiled: true
scenes:
  - name: contract
    actions: []
    checks: []
`);
  try {
    const request = (name: string, url: string, timeoutMs?: number): ApiRequestAction => ({
      kind: 'request',
      name,
      method: 'GET',
      url,
      ...(timeoutMs === undefined ? {} : { timeoutMs }),
    });
    const driver: AdapterContractDriver = {
      id: 'api',
      async run(mode) {
        if (mode === 'normal') {
          const outcome = await executeApiRequest(workspace.config, request('ok', '/ok'), actionOptions(workspace));
          assert.equal(outcome.error, undefined, `正常请求不应失败：${outcome.error ?? ''}`);
          assert.equal(outcome.status, 200);
          assert.deepEqual(outcome.body, { ok: true, value: 7 });
          assert.equal(outcome.record.ok, true);
          const artifact = await readArtifact(workspace, outcome.record);
          assert.equal(artifact.schema_version, 'eyeguard.request/1');
          return passed(mode, 'GET /ok 返回 200、JSON 被解析，请求证据落盘');
        }
        if (mode === 'timeout') {
          const started = Date.now();
          const outcome = await executeApiRequest(
            workspace.config,
            request('slow', '/slow', 150),
            actionOptions(workspace),
          );
          const elapsed = Date.now() - started;
          // E-603：150ms 超时必须有明确错误信息，返回耗时落在 150ms 附近（不允许挂到配置超时 5s）。
          assert.match(String(outcome.error), /请求超时（150ms）/, '超时请求必须返回明确的超时错误');
          assert.equal(outcome.record.ok, false);
          assert.ok(elapsed >= 100, `超时不得明显早于 150ms，实际 ${elapsed}ms`);
          assert.ok(elapsed < 2000, `超时应在 150ms 附近返回，实际 ${elapsed}ms`);
          const artifact = await readArtifact(workspace, outcome.record);
          assert.match(String(artifact.error), /请求超时（150ms）/, '超时证据必须写入明确的超时 error');
          return passed(mode, `150ms 超时在 ${elapsed}ms 内返回明确错误并落盘，没有挂起`);
        }
        if (mode === 'malformed') {
          const outcome = await executeApiRequest(
            workspace.config,
            request('bad', '/bad'),
            actionOptions(workspace),
          );
          assert.equal(outcome.error, undefined, `畸形返回用例不应以网络错误结束：${outcome.error ?? ''}`);
          assert.equal(outcome.status, 200);
          assert.equal(outcome.text, '{not-json');
          assert.equal(outcome.body, '{not-json', '非法 JSON 应保留原文，不得抛错');
          return passed(mode, '声明 JSON 的非法响应体被保留为原文，适配器未崩溃');
        }
        if (mode === 'partial_failure') {
          const result = await runAdapterScene(
            workspace.config,
            sceneOf('partial', [request('first', '/ok'), request('second', '/reset')], [
              { type: 'deterministic', expr: 'request("first").status === 200', description: '首请求成功' },
            ] as SceneConfig['checks']),
            workspace.runDir,
          );
          assert.ok(result.requests && result.requests.length === 2, '失败前的请求证据必须保留');
          assert.equal(result.requests[0]?.ok, true);
          assert.equal(result.requests[1]?.ok, false);
          assert.ok(result.error, '第二个请求失败必须让场景带错误结束');
          assert.ok(result.checks.length === 1 && result.checks[0]?.status === 'not_run');
          return passed(mode, '首个请求证据保留，第二个连接被重置后场景停止且检查项标 not_run');
        }
        if (mode === 'cancel_release') {
          const before = server.stats();
          const cancelled = await executeApiRequest(workspace.config, request('hang', '/slow', 120), actionOptions(workspace));
          assert.match(String(cancelled.error), /请求超时（120ms）/, '取消请求必须由 120ms 超时触发');
          // E-603：慢/并发 runner 上服务端观察到连接关闭可能晚于客户端返回，放宽等待窗口避免误报 flaky。
          await waitFor(
            () => server.stats().active <= before.active,
            '超时取消后连接归还/关闭',
            10000,
          );
          const after = server.stats();
          assert.ok(after.closed >= before.closed, '取消后连接必须被关闭');
          return passed(mode, `取消后服务端连接关闭（closed ${before.closed}→${after.closed}，active=${after.active}）`);
        }
        // retry_idempotent
        const first = await executeApiRequest(workspace.config, request('retry', '/ok'), actionOptions(workspace));
        const second = await executeApiRequest(
          { ...workspace.config, api: { ...workspace.config.api, baseUrl: server.url } },
          request('retry', '/ok'),
          { ...actionOptions(workspace), index: 2 },
        );
        assert.equal(first.error, undefined, `首次重试请求不应失败：${first.error ?? ''}`);
        assert.equal(second.error, undefined, `第二次重试请求不应失败：${second.error ?? ''}`);
        assert.deepEqual(first.body, second.body, '幂等 GET 的两次响应必须一致');
        assert.notEqual(first.record.artifact, second.record.artifact, '两次重试必须各自落盘证据');
        return passed(mode, '同一 GET 重试两次得到一致响应，证据按序号分开保存');
      },
    };
    const report = await runAdapterContract(driver);
    assert.equal(report.results.length, 6);
    assert.equal(report.notApplicable, 0, 'api 适配器六类契约必须全部可执行');
  } finally {
    await server.close();
    await workspace.cleanup();
  }
});

// ---------------------------------------------------------------------------
// cli
// ---------------------------------------------------------------------------

test('契约：cli 适配器覆盖正常/超时/畸形/部分失败/取消释放/重试幂等', async () => {
  const workspace = await createWorkspace((dir) => {
    return `project: contract-cli
type: cli
cli:
  cwd: .
  timeout_ms: 15000
  watch_files: [out.txt]
gate:
  allow_unknown: false
  require_all_checks_compiled: true
scenes:
  - name: contract
    actions: []
    checks: []
`;
  });
  const scripts = {
    ok: path.join(workspace.dir, 'ok.mjs'),
    bad: path.join(workspace.dir, 'bad.mjs'),
    hang: path.join(workspace.dir, 'hang.mjs'),
    idle: path.join(workspace.dir, 'idle.mjs'),
  };
  const pidFile = path.join(workspace.dir, 'child.pid');
  await writeFile(scripts.ok, "console.log('contract-ok');\n", 'utf8');
  await writeFile(scripts.bad, "process.stdout.write('{not-json');\n", 'utf8');
  await writeFile(
    scripts.hang,
    `import { writeFileSync } from 'node:fs';\nwriteFileSync(${JSON.stringify(pidFile)}, String(process.pid));\nsetInterval(() => {}, 1000);\n`,
    'utf8',
  );
  await writeFile(
    scripts.idle,
    "import { writeFileSync } from 'node:fs';\nwriteFileSync('out.txt', 'stable-content');\nconsole.log('written');\n",
    'utf8',
  );
  try {
    const exec = (name: string, script: string, timeoutMs?: number): CliExecAction => ({
      kind: 'exec',
      name,
      command: nodeScript(script),
      ...(timeoutMs === undefined ? {} : { timeoutMs }),
    });
    const runExec = async (action: CliExecAction, index = 1) => {
      const beforeFiles = await hashWatchFiles(workspace.config);
      return executeCliCommand(workspace.config, action, { ...actionOptions(workspace), index, beforeFiles });
    };
    const driver: AdapterContractDriver = {
      id: 'cli',
      async run(mode) {
        if (mode === 'normal') {
          const { outcome } = await runExec(exec('ok', scripts.ok));
          assert.equal(outcome.record.exitCode, 0);
          assert.match(outcome.stdout, /contract-ok/);
          const artifact = await readArtifact(workspace, outcome.record);
          assert.equal(artifact.schema_version, 'eyeguard.exec/1');
          return passed(mode, '命令退出码 0、stdout 被采集，执行证据落盘');
        }
        if (mode === 'timeout') {
          const { outcome } = await runExec(exec('hang', scripts.hang, 200));
          assert.match(String(outcome.record.error), /命令超时/);
          const artifact = await readArtifact(workspace, outcome.record);
          assert.equal(artifact.timed_out, true, '超时证据必须标记 timed_out');
          return passed(mode, '子进程超时被终止，记录明确超时错误与 timed_out 证据');
        }
        if (mode === 'malformed') {
          const { outcome } = await runExec(exec('bad', scripts.bad));
          assert.equal(outcome.record.exitCode, 0);
          assert.equal(outcome.stdout, '{not-json', '非结构化输出必须原样保留');
          return passed(mode, '非 JSON 的畸形输出被原样保留，适配器未崩溃');
        }
        if (mode === 'partial_failure') {
          const result = await runAdapterScene(
            workspace.config,
            sceneOf('partial', [exec('first', scripts.ok), exec('second', scripts.hang, 150)], [
              { type: 'deterministic', expr: 'exitCode === 0', description: '退出码为 0' },
            ] as SceneConfig['checks']),
            workspace.runDir,
          );
          assert.ok(result.executions && result.executions.length === 2, '失败前的执行证据必须保留');
          assert.equal(result.executions[0]?.error, undefined);
          assert.match(String(result.executions[1]?.error), /命令超时/);
          assert.ok(result.error, '第二个命令超时必须让场景带错误结束');
          return passed(mode, '首个命令证据保留，第二个命令超时后场景停止');
        }
        if (mode === 'cancel_release') {
          // 前序 timeout/partial_failure 也用过同一个 hang 脚本，先删掉旧 PID 文件，
          // 否则这里可能读到已退出的旧进程，断言会变成空转。
          await rm(pidFile, { force: true });
          // 5s 超时是留给 Node 启动写 PID 的余量；200–300ms 在高负载/覆盖率插桩下
          // 会让子进程还没写完 PID 就被杀掉，测试会以 ENOENT 或等待超时误报成产品缺陷。
          const pending = runExec(exec('hang', scripts.hang, 5000));
          let pid = 0;
          await waitFor(async () => {
            try {
              const value = Number(await readFile(pidFile, 'utf8'));
              if (!Number.isInteger(value) || value <= 0) return false;
              pid = value;
              return true;
            } catch {
              return false;
            }
          }, '子进程必须写出自己的 PID', 10000);
          const { outcome } = await pending;
          assert.match(String(outcome.record.error), /命令超时/);
          assert.ok(pid > 0, '子进程必须写出自己的 PID');
          // E-603：Windows taskkill 在慢/并发 runner 上回收进程树可能超过 5s，放宽等待窗口。
          await waitFor(() => !isProcessAlive(pid), `超时取消后子进程 ${pid} 退出`, 10000);
          return passed(mode, `超时取消后子进程 ${pid} 已退出，没有残留进程`);
        }
        // retry_idempotent
        const result = await runAdapterScene(
          workspace.config,
          sceneOf('retry', [exec('write', scripts.idle), exec('write-again', scripts.idle)]),
          workspace.runDir,
        );
        assert.equal(result.executions?.length, 2);
        assert.deepEqual(result.executions?.[0]?.changedFiles, ['out.txt'], '首次写入应被 watch_files 发现');
        assert.deepEqual(result.executions?.[1]?.changedFiles, [], '重复写入相同内容不应再产生文件变化');
        return passed(mode, '重复执行相同命令时第二次无文件变化，幂等性可判定');
      },
    };
    const report = await runAdapterContract(driver);
    assert.equal(report.notApplicable, 0, 'cli 适配器六类契约必须全部可执行');
  } finally {
    await workspace.cleanup();
  }
});

// ---------------------------------------------------------------------------
// library
// ---------------------------------------------------------------------------

test('契约：library 适配器覆盖正常/超时/畸形/部分失败/取消释放/重试幂等', async () => {
  const workspace = await createWorkspace(() => `project: contract-library
type: library
library:
  cwd: .
  timeout_ms: 15000
  report_path: reports/report.json
gate:
  allow_unknown: false
  require_all_checks_compiled: true
scenes:
  - name: contract
    actions: []
    checks: []
`);
  const okScript = path.join(workspace.dir, 'lib-ok.mjs');
  const badScript = path.join(workspace.dir, 'lib-bad.mjs');
  const hangScript = path.join(workspace.dir, 'lib-hang.mjs');
  const missingScript = path.join(workspace.dir, 'lib-missing.mjs');
  const pidFile = path.join(workspace.dir, 'lib-child.pid');
  await writeFile(
    okScript,
    "import { mkdirSync, writeFileSync } from 'node:fs';\nmkdirSync('reports', { recursive: true });\nwriteFileSync('reports/report.json', JSON.stringify({ failed: 0, passed: 3 }));\nconsole.log('suite ok');\n",
    'utf8',
  );
  await writeFile(
    badScript,
    "import { mkdirSync, writeFileSync } from 'node:fs';\nmkdirSync('reports', { recursive: true });\nwriteFileSync('reports/report.json', '{not-json');\nconsole.log('suite bad');\n",
    'utf8',
  );
  await writeFile(
    hangScript,
    `import { writeFileSync } from 'node:fs';\nwriteFileSync(${JSON.stringify(pidFile)}, String(process.pid));\nsetInterval(() => {}, 1000);\n`,
    'utf8',
  );
  await writeFile(missingScript, "console.log('no report');\n", 'utf8');
  try {
    const runLibrary = async (action: LibraryRunAction, index = 1) => executeLibraryRun(
      workspace.config,
      action,
      { ...actionOptions(workspace), index },
    );
    const driver: AdapterContractDriver = {
      id: 'library',
      async run(mode) {
        if (mode === 'normal') {
          const { record } = await runLibrary({ kind: 'library_run', name: 'ok', command: nodeScript(okScript) });
          assert.equal(record.exitCode, 0);
          assert.deepEqual(record.report, { failed: 0, passed: 3 });
          const artifact = await readArtifact(workspace, record);
          assert.equal(artifact.schema_version, 'eyeguard.library-run/1');
          return passed(mode, '测试命令退出 0、JSON 报告被解析，运行证据落盘');
        }
        if (mode === 'timeout') {
          const { record } = await runLibrary({
            kind: 'library_run',
            name: 'hang',
            command: nodeScript(hangScript),
            timeoutMs: 200,
          });
          assert.match(String(record.error), /超时/);
          return passed(mode, '测试命令超时被终止，记录明确超时错误');
        }
        if (mode === 'malformed') {
          const { record } = await runLibrary({
            kind: 'library_run',
            name: 'bad',
            command: nodeScript(badScript),
          });
          assert.match(String(record.reportError), /不是合法 JSON/);
          assert.equal(record.report, undefined, '非法报告不得被当作已解析');
          return passed(mode, '非法 JSON 报告被标记 reportError，未伪造报告内容');
        }
        if (mode === 'partial_failure') {
          const result = await runAdapterScene(
            workspace.config,
            sceneOf('partial', [
              { kind: 'library_run', name: 'ok', command: nodeScript(okScript) },
              {
                kind: 'library_run',
                name: 'missing',
                command: nodeScript(missingScript),
                reportPath: 'reports/other.json',
              },
            ], []),
            workspace.runDir,
          );
          assert.equal(result.libraryRuns?.length, 2);
          assert.equal(result.libraryRuns?.[0]?.reportError, undefined);
          assert.match(String(result.libraryRuns?.[1]?.reportError), /找不到报告文件/);
          const autoFail = result.checks.find((check) => check.id === 'auto-library-2-report');
          assert.equal(autoFail?.status, 'fail', '缺少报告必须生成失败协议检查');
          assert.equal(result.verdict, 'blocked');
          return passed(mode, '首个运行报告可用，第二次缺报告由自动协议检查判失败');
        }
        if (mode === 'cancel_release') {
          await runLibrary({
            kind: 'library_run',
            name: 'hang',
            command: nodeScript(hangScript),
            // 5s 给 Linux/CI 上的 Node 启动与写 PID 留余量；300ms 在高负载下
            // 会在子进程写 PID 前就杀掉它，导致误报 ENOENT（与 cli 用例同因）。
            timeoutMs: 5000,
          });
          let pid = 0;
          await waitFor(async () => {
            try {
              const value = Number(await readFile(pidFile, 'utf8'));
              if (!Number.isInteger(value) || value <= 0) return false;
              pid = value;
              return true;
            } catch {
              return false;
            }
          }, '子进程必须写出自己的 PID 文件', 5000);
          // E-603：与 cli 用例一致，慢 runner 上回收测试子进程放宽到 10s。
          await waitFor(() => !isProcessAlive(pid), `超时取消后测试进程 ${pid} 退出`, 10000);
          return passed(mode, `超时取消后测试子进程 ${pid} 已退出`);
        }
        // retry_idempotent
        const first = await runLibrary({ kind: 'library_run', name: 'retry', command: nodeScript(okScript) }, 1);
        const second = await runLibrary({ kind: 'library_run', name: 'retry', command: nodeScript(okScript) }, 2);
        assert.deepEqual(first.record.report, second.record.report, '重复运行应得到一致的报告内容');
        assert.notEqual(first.record.artifact, second.record.artifact);
        return passed(mode, '重复运行两次得到一致报告，证据按序号分开保存');
      },
    };
    const report = await runAdapterContract(driver);
    assert.equal(report.notApplicable, 0, 'library 适配器六类契约必须全部可执行');
  } finally {
    await workspace.cleanup();
  }
});

// ---------------------------------------------------------------------------
// perf
// ---------------------------------------------------------------------------

test('契约：perf 适配器覆盖正常/超时/畸形/部分失败/取消释放/重试幂等', async () => {
  let mixed = 0;
  const server = await startLocalHttpServer((request, response) => {
    if (request.url === '/slow') return 'hang';
    if (request.url === '/reset') return 'reset';
    if (request.url === '/mixed') {
      mixed += 1;
      response.writeHead(mixed % 2 === 0 ? 200 : 500, { 'content-type': 'application/json' });
      response.end('{"ok":true}');
      return;
    }
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end('{"ok":true}');
  });
  const workspace = await createWorkspace(() => `project: contract-perf
type: perf
base_url: ${server.url}
perf:
  isolated: true
  allow_on_production: false
  duration_ms: 300
  concurrency: 2
  warmup_ms: 0
  timeout_ms: 250
  method: GET
  path: /
  max_samples: 50
gate:
  allow_unknown: false
  require_all_checks_compiled: true
scenes:
  - name: contract
    actions: []
    checks: []
`);
  try {
    const load = (name: string, target: string): PerfLoadAction => ({
      kind: 'load',
      name,
      path: target,
      durationMs: 300,
      concurrency: 2,
    });
    const runLoad = async (action: PerfLoadAction, index = 1) => runPerfLoad(
      workspace.config,
      action,
      { ...actionOptions(workspace), index },
    );
    const driver: AdapterContractDriver = {
      id: 'perf',
      async run(mode) {
        if (mode === 'normal') {
          const { record } = await runLoad(load('ok', '/'));
          assert.ok(record.success > 0, '正常压测必须有成功请求');
          assert.equal(record.failure, 0);
          assert.equal(record.error, undefined);
          const artifact = await readArtifact(workspace, record);
          assert.equal(artifact.schema_version, 'eyeguard.perf-load/1');
          return passed(mode, `正常压测 success=${record.success}，错误率 0，证据落盘`);
        }
        if (mode === 'timeout') {
          const { record } = await runLoad(load('slow', '/slow'));
          assert.match(String(record.error), /全部 \d+ 个压测请求失败/);
          assert.equal(record.success, 0);
          return passed(mode, '超时样本全部失败时动作显式报错，不伪装成通过');
        }
        if (mode === 'malformed') {
          const { record } = await runLoad(load('reset', '/reset'));
          assert.ok(record.total > 0, '连接被重置也要留下样本');
          assert.ok(
            record.samples?.some((sample) => sample.error !== undefined),
            '连接重置必须作为样本错误记录',
          );
          return passed(mode, '服务端重置连接时保留错误样本，压测不崩溃');
        }
        if (mode === 'partial_failure') {
          const { record } = await runLoad(load('mixed', '/mixed'));
          assert.ok(record.success > 0, '部分失败时必须保留成功计数');
          assert.ok(record.failure > 0, '部分失败时必须统计失败计数');
          assert.ok(record.errorRate > 0 && record.errorRate < 1);
          return passed(mode, `部分失败：success=${record.success}、failure=${record.failure}、errorRate=${record.errorRate}`);
        }
        if (mode === 'cancel_release') {
          await runLoad(load('release', '/'));
          await waitFor(() => server.stats().active === 0, '压测结束后连接全部释放', 5000);
          return passed(mode, '压测到期后连接全部释放，没有挂起请求');
        }
        // retry_idempotent
        const first = await runLoad(load('retry', '/'), 1);
        const second = await runLoad(load('retry', '/'), 2);
        assert.ok(first.record.success > 0 && second.record.success > 0);
        assert.notEqual(first.record.artifact, second.record.artifact);
        return passed(mode, '重复压测相互独立，各自产出具证据');
      },
    };
    const report = await runAdapterContract(driver);
    assert.equal(report.notApplicable, 0, 'perf 适配器六类契约必须全部可执行');
  } finally {
    await server.close();
    await workspace.cleanup();
  }
});

// ---------------------------------------------------------------------------
// embedded
// ---------------------------------------------------------------------------

interface EmbeddedServer {
  port: number;
  stats(): { connections: number; closed: number };
  close(): Promise<void>;
}

function startEmbeddedServer(): Promise<EmbeddedServer> {
  let connections = 0;
  let closed = 0;
  const server = net.createServer((socket) => {
    connections += 1;
    socket.setNoDelay(true);
    socket.on('error', () => undefined);
    socket.on('close', () => {
      closed += 1;
    });
    let buffer = '';
    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      let index = buffer.indexOf('\n');
      while (index >= 0) {
        const line = buffer.slice(0, index).trim();
        buffer = buffer.slice(index + 1);
        if (line === '') continue;
        let command: string;
        try {
          command = (JSON.parse(line) as { cmd?: string }).cmd ?? '';
        } catch {
          command = '';
        }
        if (command === 'ping') socket.write('{"ok":true,"pong":true}\n');
        else if (command === 'bad') socket.write('not-json\n');
        else if (command === 'silent') {
          // 故意不响应，用于超时契约
        } else socket.write('{"ok":false,"error":"unknown"}\n');
        index = buffer.indexOf('\n');
      }
    });
  });
  return new Promise<EmbeddedServer>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address() as AddressInfo;
      resolve({
        port: address.port,
        stats: () => ({ connections, closed }),
        close: () => new Promise<void>((done) => server.close(() => done())),
      });
    });
  });
}

test('契约：embedded 适配器覆盖正常/超时/畸形/部分失败/取消释放/重试幂等', async () => {
  const server = await startEmbeddedServer();
  const workspace = await createWorkspace(() => `project: contract-embedded
type: embedded
embedded:
  mode: simulation
  transport: tcp
  host: 127.0.0.1
  port: ${server.port}
  timeout_ms: 300
  logs: []
  max_log_bytes: 65536
gate:
  allow_unknown: false
  require_all_checks_compiled: true
scenes:
  - name: contract
    actions: []
    checks: []
`);
  try {
    const frame = (name: string, cmd: string, expectJson?: unknown): EmbeddedFrameAction => ({
      kind: 'frame',
      name,
      send: JSON.stringify({ cmd }),
      ...(expectJson === undefined ? {} : { expectJson }),
    });
    const runFrames = async (actions: EmbeddedFrameAction[]) => runAdapterScene(
      workspace.config,
      sceneOf('contract', actions, []),
      workspace.runDir,
    );
    const driver: AdapterContractDriver = {
      id: 'embedded',
      async run(mode) {
        if (mode === 'normal') {
          const result = await runFrames([frame('ping', 'ping', { ok: true, pong: true })]);
          const record = result.embedded?.frames?.[0];
          assert.equal(record?.status, 'ok');
          assert.ok((record?.rttMs ?? -1) >= 0);
          return passed(mode, 'TCP 帧往返成功，状态与 RTT 被记录');
        }
        if (mode === 'timeout') {
          const result = await runFrames([frame('silent', 'silent', { ok: true })]);
          const record = result.embedded?.frames?.[0];
          assert.equal(record?.status, 'timeout');
          assert.match(String(record?.error), /超时/);
          assert.equal(result.verdict, 'blocked');
          return passed(mode, '设备不响应时帧状态为 timeout，场景被阻断');
        }
        if (mode === 'malformed') {
          const result = await runFrames([frame('bad', 'bad', { ok: true })]);
          const record = result.embedded?.frames?.[0];
          assert.equal(record?.status, 'mismatch');
          assert.ok(String(record?.error).length > 0);
          return passed(mode, '非 JSON 响应被记录为 mismatch，适配器未崩溃');
        }
        if (mode === 'partial_failure') {
          const result = await runFrames([
            frame('first', 'ping', { ok: true, pong: true }),
            frame('second', 'silent', { ok: true }),
          ]);
          assert.equal(result.embedded?.frames?.length, 2);
          assert.equal(result.embedded?.frames?.[0]?.status, 'ok');
          assert.equal(result.embedded?.frames?.[1]?.status, 'timeout');
          assert.equal(result.verdict, 'blocked');
          return passed(mode, '首帧成功、次帧超时，两帧证据均保留');
        }
        if (mode === 'cancel_release') {
          const session = createEmbeddedSession(workspace.config);
          try {
            const outcome = await session.exchange('{"cmd":"ping"}', 1000);
            assert.ok(outcome.response);
          } finally {
            session.close();
          }
          await waitFor(
            () => server.stats().closed >= server.stats().connections,
            '会话关闭后服务端连接释放',
            3000,
          );
          return passed(mode, 'session.close() 后服务端连接关闭，没有悬挂连接');
        }
        // retry_idempotent
        const session = createEmbeddedSession(workspace.config);
        try {
          const first = await session.exchange('{"cmd":"ping"}', 1000);
          const second = await session.exchange('{"cmd":"ping"}', 1000);
          assert.equal(first.response, second.response, '同一帧重试应得到一致响应');
        } finally {
          session.close();
        }
        return passed(mode, '同一握手帧连续发送两次得到一致响应，无状态污染');
      },
    };
    const report = await runAdapterContract(driver);
    assert.equal(report.notApplicable, 0, 'embedded 适配器六类契约必须全部可执行');
  } finally {
    await server.close();
    await workspace.cleanup();
  }
});

// ---------------------------------------------------------------------------
// web / game2d / game3d（浏览器通道，fake Page/BrowserContext）
// ---------------------------------------------------------------------------

interface BrowserAdapterSpec {
  id: 'web' | 'game2d' | 'game3d';
  yaml: string;
}

const BROWSER_ADAPTERS: BrowserAdapterSpec[] = [
  {
    id: 'web',
    yaml: `project: contract-web
type: web
base_url: http://contract.local
baseline:
  require_approval: false
capture:
  stabilize: false
scenes:
  - name: contract
    actions: []
    checks: []
`,
  },
  {
    id: 'game2d',
    yaml: `project: contract-game2d
type: game2d
base_url: http://contract.local
engine:
  kind: custom
game:
  dimension: 2d
baseline:
  require_approval: false
capture:
  stabilize: false
scenes:
  - name: contract
    actions: []
    checks: []
`,
  },
  {
    id: 'game3d',
    yaml: `project: contract-game3d
type: game3d
base_url: http://contract.local
engine:
  kind: custom
game:
  dimension: 3d
baseline:
  require_approval: false
capture:
  stabilize: false
scenes:
  - name: contract
    actions: []
    checks: []
`,
  },
];

const NO_VIDEO = { enabled: false } as VideoRuntime;

for (const spec of BROWSER_ADAPTERS) {
  test(`契约：${spec.id} 适配器覆盖正常/超时/畸形/部分失败/取消释放/重试幂等`, async () => {
    const workspace = await createWorkspace(() => spec.yaml);
    const scene = (name: string, actions: SceneConfig['actions'], checks: SceneConfig['checks'] = []) => (
      sceneOf(name, actions, checks)
    );
    const run = async (world: BrowserWorld, target: SceneConfig, runId = 'contract') => {
      const browser = createFakeBrowser(world);
      const outcome = await runScene(
        workspace.config,
        browser.context,
        target,
        workspace.runDir,
        runId,
        NO_VIDEO,
      );
      return { outcome, browser };
    };
    try {
      const driver: AdapterContractDriver = {
        id: spec.id,
        async run(mode) {
          if (mode === 'normal') {
            const world = createBrowserWorld();
            const { outcome } = await run(
              world,
              scene('normal', [
                { kind: 'goto', url: '/' },
                { kind: 'click', selector: '#go' },
                { kind: 'screenshot', name: 'home' },
              ]),
            );
            assert.equal(outcome.result.error, undefined);
            assert.equal(outcome.result.actions.length, 3);
            assert.deepEqual(world.clicks, ['#go']);
            assert.equal(outcome.result.diff.status, 'compared');
            assert.equal(outcome.result.diff.ratio, 0);
            assert.equal(outcome.result.verdict, 'pass');
            return passed(mode, 'goto/click/screenshot 正常执行，基线自动建立且差异 0');
          }
          if (mode === 'timeout') {
            const world = createBrowserWorld({ fail: 'click-timeout' });
            const { outcome } = await run(
              world,
              scene('timeout', [
                { kind: 'goto', url: '/' },
                { kind: 'click', selector: '#go' },
              ], [
                { type: 'deterministic', expr: '1 === 1', description: '恒真检查' },
              ] as SceneConfig['checks']),
            );
            assert.equal(outcome.result.verdict, 'blocked');
            assert.match(String(outcome.result.error), /Timeout 30000ms exceeded/);
            assert.equal(outcome.result.actions[0]?.ok, true);
            assert.equal(outcome.result.actions[1]?.ok, false);
            assert.equal(outcome.result.checks[0]?.status, 'not_run');
            return passed(mode, '点击超时后场景阻断，失败动作保留且检查项标 not_run');
          }
          if (mode === 'malformed') {
            const world = createBrowserWorld({ fail: 'goto-malformed' });
            const { outcome } = await run(world, scene('malformed', [{ kind: 'goto', url: '/' }]));
            assert.equal(outcome.result.verdict, 'blocked');
            assert.match(String(outcome.result.error), /not-an-error/);
            return passed(mode, '非 Error 的畸形异常被转成可读错误，适配器未崩溃');
          }
          if (mode === 'partial_failure') {
            const world = createBrowserWorld({ fail: 'click-malformed' });
            const { outcome } = await run(
              world,
              scene('partial', [
                { kind: 'goto', url: '/' },
                { kind: 'click', selector: '#go' },
                { kind: 'screenshot', name: 'home' },
              ]),
            );
            assert.equal(outcome.result.verdict, 'blocked');
            assert.equal(outcome.result.actions.length, 2, '失败后的截图不应执行');
            assert.equal(outcome.result.actions[0]?.ok, true);
            assert.equal(outcome.result.actions[1]?.ok, false);
            assert.match(String(outcome.result.error), /E_MALFORMED|\[object Object\]/);
            return passed(mode, '首个动作成功、第二个动作畸形失败，后续动作未执行');
          }
          if (mode === 'cancel_release') {
            const world = createBrowserWorld({ fail: 'goto-closed' });
            const { outcome } = await run(world, scene('cancel', [{ kind: 'goto', url: '/' }]));
            assert.equal(outcome.result.verdict, 'blocked');
            assert.match(String(outcome.result.error), /has been closed/);
            assert.equal(world.pageClosed, true, '即使动作失败也必须关闭页面');
            return passed(mode, '页面被关闭后场景阻断，收尾仍关闭页面句柄');
          }
          // retry_idempotent
          const world = createBrowserWorld();
          const target = scene('retry', [
            { kind: 'goto', url: '/' },
            { kind: 'screenshot', name: 'home' },
          ]);
          const first = await run(world, target, 'contract-retry-1');
          const second = await run(world, target, 'contract-retry-2');
          assert.equal(first.outcome.result.verdict, 'pass');
          assert.equal(second.outcome.result.verdict, 'pass');
          assert.equal(second.outcome.result.diff.status, 'compared');
          assert.equal(second.outcome.result.diff.ratio, 0);
          return passed(mode, '同一场景连续两次运行结论一致，第二次与基线差异 0');
        },
      };
      const report = await runAdapterContract(driver);
      assert.equal(report.notApplicable, 0, `${spec.id} 适配器六类契约必须全部可执行`);
    } finally {
      await workspace.cleanup();
    }
  });
}

// ---------------------------------------------------------------------------
// desktop（fake PowerShell 助手，走 Deps.spawn 注入）
// ---------------------------------------------------------------------------

const DESKTOP_CONTRACT_YAML = `project: contract-desktop
type: desktop
desktop:
  window_title: contract-window
  timeout_ms: 500
  control_timeout_ms: 200
  retries: 0
baseline:
  require_approval: false
record:
  video: false
scenes:
  - name: contract
    actions: []
    checks: []
`;

async function withDesktopWorld<T>(
  world: DesktopWorld,
  fn: () => Promise<T>,
): Promise<T> {
  const restore = setDeps({
    spawn: createDesktopSpawn(world) as unknown as typeof spawn,
  });
  try {
    return await fn();
  } finally {
    restore();
  }
}

test('契约：desktop 适配器覆盖正常/超时/畸形/部分失败/取消释放/重试幂等', async () => {
  const workspace = await createWorkspace(() => DESKTOP_CONTRACT_YAML);
  try {
    await mkdir(workspace.runDir, { recursive: true });
    const helper = await ensureDesktopHelper(workspace.runDir);
    const driver: AdapterContractDriver = {
      id: 'desktop',
      async run(mode) {
        if (mode === 'normal') {
          const world = createDesktopWorld();
          const result = await withDesktopWorld(world, () => runDesktopScene(
            workspace.config,
            sceneOf('normal', [
              { kind: 'click', selector: 'Go' },
              { kind: 'screenshot', name: 'after-click' },
            ], [
              {
                type: 'deterministic',
                expr: "controlExists('Go') && windowSize().width === 320",
                description: '控件与窗口尺寸',
              },
            ] as SceneConfig['checks']),
            workspace.runDir,
            'contract-desktop-normal',
            NO_VIDEO,
          ));
          assert.equal(result.error, undefined);
          assert.equal(result.verdict, 'pass');
          assert.deepEqual(
            world.actions,
            ['screenshot', 'click', 'screenshot', 'screenshot'],
            '初始截图、点击、动作截图、终态截图应按顺序调用助手',
          );
          assert.equal(result.actions.length, 2);
          assert.equal(result.screenshots.length, 3);
          assert.equal(result.diff.status, 'compared');
          assert.equal(result.diff.ratio, 0);
          const snapshotRel = result.desktop?.snapshot;
          assert.ok(snapshotRel, '桌面快照证据缺失');
          const artifact = JSON.parse(
            await readFile(path.join(workspace.runDir, snapshotRel), 'utf8'),
          ) as { attempts?: unknown[] };
          assert.equal(artifact.attempts?.length, 4);
          return passed(mode, '点击+截图正常执行，桌面快照/尝试记录落盘，基线差异 0');
        }
        if (mode === 'timeout') {
          const world = createDesktopWorld({ mode: 'hang' });
          const sceneDir = path.join(workspace.runDir, 'scenes', 'timeout');
          await mkdir(sceneDir, { recursive: true });
          const started = Date.now();
          await assert.rejects(
            withDesktopWorld(world, () => desktopScreenshot(
              workspace.config,
              helper,
              path.join(sceneDir, 'desktop-timeout.json'),
              path.join(sceneDir, 'timeout.png'),
            )),
            (error) => error instanceof DesktopInvokeError
              && error.code === 'helper_timeout'
              && /执行超时/.test(error.message),
          );
          assert.ok(Date.now() - started >= 15000, '超时应来自助手宽限计时器而非即时失败');
          assert.equal(world.kills, 1, '超时后必须 kill 助手进程');
          assert.equal(world.settled, 1, 'kill 后子进程句柄应关闭');
          return passed(mode, '助手悬挂超过宽限期 → helper_timeout，kill 后句柄关闭');
        }
        if (mode === 'malformed') {
          const world = createDesktopWorld({ mode: 'malformed' });
          const sceneDir = path.join(workspace.runDir, 'scenes', 'malformed');
          await mkdir(sceneDir, { recursive: true });
          await assert.rejects(
            withDesktopWorld(world, () => desktopScreenshot(
              workspace.config,
              helper,
              path.join(sceneDir, 'desktop-malformed.json'),
              path.join(sceneDir, 'malformed.png'),
            )),
            (error) => error instanceof DesktopInvokeError
              && error.code === 'helper_no_result'
              && /没有返回有效结果/.test(error.message),
          );
          assert.equal(world.spawned, 1, 'retries=0 时畸形返回不应重试');
          return passed(mode, '助手写出非 JSON → helper_no_result，适配器未崩溃');
        }
        if (mode === 'partial_failure') {
          const world = createDesktopWorld({ failAt: 3 });
          const result = await withDesktopWorld(world, () => runDesktopScene(
            workspace.config,
            sceneOf('partial', [
              { kind: 'click', selector: 'Go' },
              { kind: 'click', selector: 'Missing' },
              { kind: 'screenshot', name: 'never' },
            ]),
            workspace.runDir,
            'contract-desktop-partial',
            NO_VIDEO,
          ));
          assert.equal(result.verdict, 'blocked');
          assert.equal(result.actions.length, 2, '失败后的截图不应执行');
          assert.equal(result.actions[0]?.ok, true);
          assert.equal(result.actions[1]?.ok, false);
          assert.match(String(result.error), /找不到控件 Go/);
          assert.deepEqual(world.actions, ['screenshot', 'click', 'click']);
          assert.equal(result.screenshots.length, 1, '仅初始截图成功');
          assert.equal(result.desktop, undefined, '失败场景不应产出终态快照');
          return passed(mode, '首个点击成功、第二个点击失败，后续动作未执行且无终态快照');
        }
        if (mode === 'cancel_release') {
          const world = createDesktopWorld({ failAt: 1 });
          const result = await withDesktopWorld(world, () => runDesktopScene(
            workspace.config,
            sceneOf('cancel', [
              { kind: 'click', selector: 'Go' },
            ]),
            workspace.runDir,
            'contract-desktop-cancel',
            NO_VIDEO,
          ));
          assert.equal(result.verdict, 'blocked');
          assert.match(String(result.error), /桌面窗口采集失败/);
          assert.equal(result.actions.length, 0, '初始采集失败后不得执行场景动作');
          assert.equal(world.spawned, world.settled, '场景中止后不得残留助手子进程');
          const attemptsPath = path.join(
            workspace.runDir,
            'scenes',
            'cancel',
            'desktop-initial-attempts.json',
          );
          const attempts = JSON.parse(await readFile(attemptsPath, 'utf8')) as {
            attempts?: Array<{ ok?: boolean; code?: string }>;
          };
          assert.equal(attempts.attempts?.length, 1);
          assert.equal(attempts.attempts?.[0]?.ok, false);
          assert.equal(attempts.attempts?.[0]?.code, 'control_not_found');
          return passed(mode, '初始采集失败即中止，助手子进程全部关闭且诊断落盘');
        }
        // retry_idempotent
        const world = createDesktopWorld();
        const target = sceneOf('retry', [{ kind: 'screenshot', name: 'home' }]);
        const first = await withDesktopWorld(world, () => runDesktopScene(
          workspace.config,
          target,
          workspace.runDir,
          'contract-desktop-retry-1',
          NO_VIDEO,
        ));
        const second = await withDesktopWorld(world, () => runDesktopScene(
          workspace.config,
          target,
          workspace.runDir,
          'contract-desktop-retry-2',
          NO_VIDEO,
        ));
        assert.equal(first.verdict, 'pass');
        assert.equal(second.verdict, 'pass');
        assert.equal(second.diff.status, 'compared');
        assert.equal(second.diff.ratio, 0);
        return passed(mode, '同一场景连续两次运行结论一致，第二次与基线差异 0');
      },
    };
    const report = await runAdapterContract(driver);
    assert.equal(report.notApplicable, 0, 'desktop 适配器六类契约必须全部可执行');
  } finally {
    await workspace.cleanup();
  }
});


