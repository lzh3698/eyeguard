import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Config } from '../src/types.js';
import { executeApiRequest } from '../src/adapters/api.js';

async function loadFlake(): Promise<Record<string, any>> {
  const url = pathToFileURL(path.resolve('scripts', 'lib', 'flake-governance.mjs')).href;
  return await import(url) as Record<string, any>;
}

async function exists(file: string): Promise<boolean> {
  try {
    await access(file);
    return true;
  } catch {
    return false;
  }
}

function isAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

async function waitFor(check: () => boolean | Promise<boolean>, timeoutMs = 3000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return true;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return await check();
}

test('E-603 环境指纹确定性、仅含白名单字段且不含密钥', async () => {
  const flake = await loadFlake();
  const env = {
    CI: 'true',
    RUNNER_OS: 'Windows',
    RUNNER_ARCH: 'X64',
    SECRET_TOKEN: 'super-secret-value',
    GITHUB_TOKEN: 'ghp_should_not_appear',
  };
  const first = flake.environmentFingerprint(env, { platform: 'win32', arch: 'x64', release: '10.0', nodeVersion: 'v24.0.0', cpus: [{ model: 'test-cpu' }], totalMemory: 16 * 1024 ** 3 });
  const second = flake.environmentFingerprint({ ...env }, { platform: 'win32', arch: 'x64', release: '10.0', nodeVersion: 'v24.0.0', cpus: [{ model: 'test-cpu' }], totalMemory: 16 * 1024 ** 3 });
  const other = flake.environmentFingerprint(env, { platform: 'linux', arch: 'x64', release: '10.0', nodeVersion: 'v24.0.0', cpus: [{ model: 'test-cpu' }], totalMemory: 16 * 1024 ** 3 });
  assert.equal(first.hash, second.hash);
  assert.match(first.hash, /^[a-f0-9]{64}$/);
  assert.notEqual(first.hash, other.hash);
  assert.equal(first.env.CI, 'true');
  assert.equal(first.env.SECRET_TOKEN, undefined);
  assert.equal(first.env.GITHUB_TOKEN, undefined);
  assert.equal(JSON.stringify(first).includes('super-secret-value'), false);
  assert.equal(JSON.stringify(first).includes('ghp_should_not_appear'), false);
});

test('E-603 尝试分类与 flaky 率汇总确定性', async () => {
  const flake = await loadFlake();
  assert.equal(flake.classifyAttempts([]), 'not_run');
  assert.equal(flake.classifyAttempts([{ status: 0 }]), 'passed');
  assert.equal(flake.classifyAttempts([{ status: 3 }, { status: 0 }]), 'flaky');
  assert.equal(flake.classifyAttempts([{ status: 7 }, { status: 7 }]), 'failed');
  assert.equal(flake.classifyAttempts([{ status: 3 }, { status: 7 }]), 'failed');
  assert.equal(flake.resultsExitCode([]), 1);
  assert.equal(flake.resultsExitCode([{ status: 0 }]), 0);
  assert.equal(flake.resultsExitCode([{ status: 0 }, { status: 2 }]), 1);
  assert.equal(flake.parseSuiteTimeout('2500'), 2500);
  assert.throws(() => flake.parseSuiteTimeout('0'), /非法的套件超时时间/);
  assert.throws(() => flake.parseSuiteTimeout('-3'), /非法的套件超时时间/);
  const runs = [
    {
      schema: flake.FLAKE_SCHEMA,
      runId: 'r1',
      startedAt: '2026-12-26T01:00:00.000Z',
      environment: { hash: 'env-a' },
      suites: [
        { name: 'suite-a', classification: 'passed', retried: false, attempts: [{ status: 0 }] },
        { name: 'suite-b', classification: 'flaky', retried: true, attempts: [{ status: 2, timedOut: false }, { status: 0 }] },
      ],
    },
    {
      schema: flake.FLAKE_SCHEMA,
      runId: 'r2',
      startedAt: '2026-12-26T02:00:00.000Z',
      environment: { hash: 'env-b' },
      suites: [
        { name: 'suite-b', classification: 'failed', retried: true, attempts: [{ status: 1, timedOut: true }, { status: 1, timedOut: true }] },
      ],
    },
  ];
  const summary = flake.summarizeFlakeRuns(runs);
  assert.equal(summary.runs, 2);
  assert.equal(summary.suiteRuns, 3);
  assert.equal(summary.passedFirstAttempt, 1);
  assert.equal(summary.retried, 2);
  assert.equal(summary.flaky, 1);
  assert.equal(summary.failed, 1);
  assert.equal(summary.timedOut, 1);
  assert.equal(summary.flakyRate, 1 / 3);
  assert.equal(summary.retryRate, 2 / 3);
  assert.deepEqual(summary.bySuite['suite-b'], { executions: 2, firstPass: 0, flaky: 1, failed: 1, retried: 2, timedOut: 1 });
  assert.match(flake.formatFlakeSummary(summary), /flaky 率 33\.33%（1\/3）/);
  assert.match(summary.boundary, /首次失败样本与重试结果同时保留/);
});

test('E-603 套件治理：首次失败样本保留、隔离重跑通过记为 flaky、重复稳定', async () => {
  const flake = await loadFlake();
  const dir = await mkdtemp(path.join(os.tmpdir(), 'eyeguard-flake-unit-'));
  try {
    const stateFile = path.join(dir, 'flaky-state.txt');
    const scriptsDir = path.join(dir, 'scripts');
    await mkdir(scriptsDir, { recursive: true });
    await writeFile(path.join(scriptsDir, 'flaky.mjs'), `import { existsSync, writeFileSync } from 'node:fs';\nconst state = ${JSON.stringify(stateFile)};\nconst attempt = existsSync(state) ? 2 : 1;\nwriteFileSync(state, String(attempt), 'utf8');\nif (attempt === 1) {\n  if (process.env.EYEGUARD_CI_RETRY || process.env.EYEGUARD_CI_ISOLATED) { console.error('第一遍不得带重试标记'); process.exit(8); }\n  console.error('first-flake-sample');\n  process.exit(3);\n}\nif (process.env.EYEGUARD_CI_RETRY !== '1' || process.env.EYEGUARD_CI_ISOLATED !== '1') { console.error('隔离重试缺少环境标记'); process.exit(9); }\nconsole.log('retry-ok');\n`, 'utf8');
    await writeFile(path.join(scriptsDir, 'persistent.mjs'), "console.error('persistent-failure-sample');\nprocess.exit(7);\n", 'utf8');
    await writeFile(path.join(scriptsDir, 'pass.mjs'), "console.log('pass-ok');\n", 'utf8');
    const pidFile = path.join(dir, 'hang.pid');
    await writeFile(path.join(scriptsDir, 'hang.mjs'), `import { writeFileSync } from 'node:fs';\nwriteFileSync(${JSON.stringify(pidFile)}, String(process.pid), 'utf8');\nconsole.log('hang-start');\nsetInterval(() => {}, 1000);\n`, 'utf8');

    const recordDir = path.join(dir, 'records');
    const environment = flake.environmentFingerprint(process.env, { platform: 'win32', arch: 'x64', release: '10.0', nodeVersion: 'v24.0.0', cpus: [{ model: 'test-cpu' }], totalMemory: 16 * 1024 ** 3 });
    const runOne = async (runId: string) => {
      await rm(stateFile, { force: true });
      const result = await flake.executeSuiteWithGovernance({
        name: 'flaky-fixture',
        scriptPath: path.join(scriptsDir, 'flaky.mjs'),
        root: dir,
        env: { ...process.env },
        retryable: true,
        retries: 1,
        timeoutMs: 5000,
        recordDir,
        runId,
        environment,
        log: () => undefined,
        annotate: () => undefined,
        echo: false,
      });
      assert.equal(result.classification, 'flaky');
      assert.equal(result.flaky, true);
      assert.equal(result.passed, true);
      assert.equal(result.status, 0);
      assert.equal(result.attempts.length, 2);
      assert.equal(result.attempts[0].status, 3);
      assert.equal(result.attempts[0].isolated, false);
      assert.equal(result.attempts[1].status, 0);
      assert.equal(result.attempts[1].isolated, true);
      assert.equal(result.attempts[1].retry, true);
      assert.ok(result.firstFailureSample?.logPath);
      const logText = await readFile(path.join(recordDir, result.firstFailureSample.logPath), 'utf8');
      assert.match(logText, /first-flake-sample/);
      assert.match(logText, /timed_out: false/);
      assert.match(logText, new RegExp(environment.hash));
      return result;
    };
    for (let index = 1; index <= 3; index += 1) {
      await runOne(`repeat-${index}`);
    }

    const persistent = await flake.executeSuiteWithGovernance({
      name: 'persistent-fixture',
      scriptPath: path.join(scriptsDir, 'persistent.mjs'),
      root: dir,
      env: { ...process.env },
      retryable: true,
      retries: 1,
      timeoutMs: 5000,
      recordDir,
      runId: 'persistent-run',
      environment,
      log: () => undefined,
      annotate: () => undefined,
      echo: false,
    });
    assert.equal(persistent.classification, 'failed');
    assert.equal(persistent.flaky, false);
    assert.equal(persistent.passed, false);
    assert.equal(persistent.status, 7);
    assert.equal(persistent.attempts.length, 2);
    assert.equal(persistent.failureSamples.length, 2);
    const firstFailureText = await readFile(path.join(recordDir, persistent.firstFailureSample.logPath), 'utf8');
    assert.match(firstFailureText, /persistent-failure-sample/);
    assert.equal(flake.resultsExitCode([{ status: 0 }, { status: 7 }]), 1);

    const single = await flake.executeSuiteWithGovernance({
      name: 'non-retryable',
      scriptPath: path.join(scriptsDir, 'persistent.mjs'),
      root: dir,
      env: { ...process.env },
      retryable: false,
      timeoutMs: 5000,
      recordDir,
      runId: 'single-run',
      log: () => undefined,
      echo: false,
    });
    assert.equal(single.attempts.length, 1);
    assert.equal(single.classification, 'failed');
    assert.equal(single.status, 7);

    const hangPromise = flake.executeSuiteWithGovernance({
      name: 'hang-fixture',
      scriptPath: path.join(scriptsDir, 'hang.mjs'),
      root: dir,
      env: { ...process.env },
      retryable: false,
      timeoutMs: 2500,
      recordDir,
      runId: 'hang-run',
      environment,
      log: () => undefined,
      echo: false,
    });
    const pidWritten = await waitFor(() => existsSync(pidFile), 2000);
    const hangResult = await hangPromise;
    assert.equal(hangResult.classification, 'failed');
    assert.notEqual(hangResult.status, 0);
    assert.equal(hangResult.attempts[0].timedOut, true);
    assert.ok(hangResult.attempts[0].durationMs < 8000);
    assert.ok(hangResult.firstFailureSample?.logPath);
    if (pidWritten) {
      const pid = Number((await readFile(pidFile, 'utf8')).trim());
      const dead = await waitFor(() => !isAlive(pid), 3000);
      assert.equal(dead, true, `超时后子进程 ${pid} 应被终止`);
    }

    const sequenceDir = path.join(dir, 'sequence-records');
    await rm(stateFile, { force: true });
    const sequence = await flake.runSuiteSequence(['pass', 'flaky'], {
      suites: { pass: 'pass.mjs', flaky: 'flaky.mjs' },
      scriptsDir,
      root: dir,
      retryable: new Set(['flaky']),
      timeoutMs: 5000,
      recordDir: sequenceDir,
      env: { ...process.env },
      environment,
      runId: 'seq-pass',
      log: () => undefined,
      annotate: () => undefined,
      echo: false,
    });
    assert.equal(sequence.length, 2);
    assert.equal(sequence[0].status, 0);
    assert.equal(sequence[0].classification, 'passed');
    assert.equal(sequence[1].classification, 'flaky');
    assert.equal(flake.resultsExitCode(sequence), 0);

    const failedSequence = await flake.runSuiteSequence(['persistent', 'pass'], {
      suites: { persistent: 'persistent.mjs', pass: 'pass.mjs' },
      scriptsDir,
      root: dir,
      retryable: new Set(['persistent']),
      timeoutMs: 5000,
      recordDir: sequenceDir,
      env: { ...process.env },
      environment,
      runId: 'seq-fail',
      log: () => undefined,
      annotate: () => undefined,
      echo: false,
    });
    assert.equal(failedSequence.length, 1);
    assert.equal(failedSequence[0].status, 7);
    assert.equal(failedSequence[0].classification, 'failed');
    assert.equal(flake.resultsExitCode(failedSequence), 1);
    const failedRunRecord = JSON.parse(await readFile(path.join(sequenceDir, 'seq-fail.json'), 'utf8'));
    assert.equal(failedRunRecord.stoppedEarly, true);
    assert.equal(failedRunRecord.suites.length, 1);

    const reportArgs = [path.resolve('scripts', 'flake-report.mjs'), '--dir', sequenceDir, '--json'];
    const report = spawnSync(process.execPath, reportArgs, { encoding: 'utf8', cwd: process.cwd() });
    assert.equal(report.status, 0, report.stderr);
    const summary = JSON.parse(report.stdout);
    assert.equal(summary.schema, flake.FLAKE_SUMMARY_SCHEMA);
    assert.equal(summary.runs, 2);
    assert.equal(summary.suiteRuns, 3);
    assert.equal(summary.flaky, 1);
    assert.equal(summary.failed, 1);
    assert.equal(summary.flakyRate, 1 / 3);
    const reportAgain = spawnSync(process.execPath, reportArgs, { encoding: 'utf8', cwd: process.cwd() });
    assert.equal(reportAgain.stdout, report.stdout);
    const textReport = spawnSync(process.execPath, [path.resolve('scripts', 'flake-report.mjs'), '--dir', sequenceDir], { encoding: 'utf8', cwd: process.cwd() });
    assert.equal(textReport.status, 0, textReport.stderr);
    assert.match(textReport.stdout, /flaky 率 33\.33%（1\/3）/);
    assert.match(textReport.stdout, /边界：/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('E-603 本地 150ms 网络请求超时重复稳定且错误信息明确', async () => {
  const server = http.createServer((request, response) => {
    if (request.url === '/slow') return;
    response.writeHead(200);
    response.end('ok');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const port = (server.address() as AddressInfo).port;
  const baseUrl = `http://127.0.0.1:${port}`;
  const dir = await mkdtemp(path.join(os.tmpdir(), 'eyeguard-api-timeout-'));
  const config = {
    baseUrl,
    api: { baseUrl, timeoutMs: 150, headers: {} },
    security: { enabled: false },
  } as unknown as Config;
  try {
    const durations: number[] = [];
    for (let index = 1; index <= 5; index += 1) {
      const started = Date.now();
      const outcome = await executeApiRequest(config, {
        kind: 'request',
        name: 'slow',
        method: 'GET',
        url: '/slow',
        timeoutMs: 150,
      }, {
        sceneName: 'contract',
        sceneDir: path.join(dir, 'scenes', 'contract'),
        runDir: dir,
        index,
      });
      durations.push(Date.now() - started);
      assert.equal(outcome.record.ok, false);
      assert.match(String(outcome.error), /请求超时（150ms）/);
      assert.equal(outcome.status, undefined);
    }
    for (const elapsed of durations) {
      assert.ok(elapsed >= 100, `超时返回不得明显早于 150ms：${elapsed}ms`);
      assert.ok(elapsed < 2000, `超时应在 150ms 附近返回，实际 ${elapsed}ms`);
    }
  } finally {
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(dir, { recursive: true, force: true });
  }
});
