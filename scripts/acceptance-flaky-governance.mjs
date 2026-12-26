// E-603 Flaky 与稳定性治理验收：环境指纹、隔离重跑、首次失败样本、硬超时终止进程树、
// flaky 率统计与重试仍失败保持非 0。全部用受控夹具脚本，不依赖真实桌面/浏览器环境。
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  FLAKE_SCHEMA,
  FLAKE_SUMMARY_SCHEMA,
  environmentFingerprint,
  parseSuiteTimeout,
  readFlakeRuns,
  resultsExitCode,
  runSuiteSequence,
  summarizeFlakeRuns,
} from './lib/flake-governance.mjs';
import { affectedSuites } from './acceptance-runner.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const checks = [];
let failed = 0;
function record(name, ok, detail = '') {
  checks.push({ name, ok, detail });
  if (!ok) failed += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
}

function isAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === 'EPERM';
  }
}

async function waitFor(check, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (await check()) return true;
    if (Date.now() >= deadline) return false;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

function runCli(script, args, timeout = 60000) {
  return spawnSync(process.execPath, [path.join(root, 'scripts', script), ...args], {
    cwd: root,
    encoding: 'utf8',
    timeout,
    windowsHide: true,
  });
}

async function main() {
  // 1. 运行器注册与受影响选择：新套件进入分片 1 且默认全量校验通过。
  const checkResult = runCli('acceptance-runner.mjs', ['--check']);
  record(
    '验收运行器分片校验通过并注册 flaky-governance 套件',
    checkResult.status === 0 && checkResult.stdout.includes('分片校验通过'),
    `exit=${checkResult.status} ${String(checkResult.stdout).trim()}`,
  );
  const listResult = runCli('acceptance-runner.mjs', ['--list']);
  const shardOne = String(listResult.stdout).split(/\r?\n/).find((line) => line.startsWith('shard 1:')) ?? '';
  record(
    'flaky-governance 位于分片 1，security 仍由 security-smoke 独立执行',
    listResult.status === 0 && shardOne.includes('flaky-governance') && !shardOne.includes('security'),
    shardOne.slice(0, 200),
  );
  const affected = affectedSuites(['scripts/flake-report.mjs', 'test/flake-governance.test.ts']);
  record(
    '受影响套件选择包含 flaky-governance 与核心冒烟',
    ['flaky-governance', 'p0', 'p1', 'adapters'].every((name) => affected.includes(name)),
    affected.join(', '),
  );

  // 2. 环境指纹：确定性、白名单字段、不采集密钥。
  const fakeEnv = {
    CI: 'true',
    RUNNER_OS: 'Windows',
    RUNNER_ARCH: 'X64',
    GITHUB_ACTIONS: 'true',
    SECRET_TOKEN: 'must-not-leak',
    GITHUB_TOKEN: 'ghp_must_not_leak',
  };
  const runtime = {
    platform: 'win32',
    arch: 'x64',
    release: '10.0',
    nodeVersion: 'v24.0.0',
    cpus: [{ model: 'test-cpu' }],
    totalMemory: 16 * 1024 ** 3,
  };
  const fp1 = environmentFingerprint(fakeEnv, runtime);
  const fp2 = environmentFingerprint({ ...fakeEnv }, runtime);
  const fpOther = environmentFingerprint(fakeEnv, { ...runtime, platform: 'linux' });
  const fpJson = JSON.stringify(fp1);
  record(
    '环境指纹确定性且随平台变化',
    fp1.hash === fp2.hash && /^[a-f0-9]{64}$/.test(fp1.hash) && fp1.hash !== fpOther.hash,
    `hash=${fp1.hash.slice(0, 16)}…`,
  );
  record(
    '环境指纹只含白名单字段，不泄露令牌',
    fp1.env.CI === 'true'
      && fp1.env.SECRET_TOKEN === undefined
      && fp1.env.GITHUB_TOKEN === undefined
      && !fpJson.includes('must-not-leak')
      && !fpJson.includes('ghp_must_not_leak'),
    `env keys=${Object.keys(fp1.env).join(',')}`,
  );

  // 3. 套件超时参数与结果退出码边界。
  let invalidTimeoutRejected = false;
  try {
    parseSuiteTimeout('-5');
  } catch {
    invalidTimeoutRejected = true;
  }
  record(
    '非法套件超时被拒绝，结果退出码在重试仍失败时保持非 0',
    invalidTimeoutRejected
      && parseSuiteTimeout('1234') === 1234
      && resultsExitCode([]) === 1
      && resultsExitCode([{ status: 0 }]) === 0
      && resultsExitCode([{ status: 7 }]) === 1,
  );

  const temp = await mkdtemp(path.join(os.tmpdir(), 'eyeguard-flake-acceptance-'));
  try {
    const scriptsDir = path.join(temp, 'scripts');
    await mkdir(scriptsDir, { recursive: true });
    const stateFile = path.join(temp, 'flaky-state.txt');
    const pidFile = path.join(temp, 'hang-pids.json');

    await writeFile(
      path.join(scriptsDir, 'pass.mjs'),
      "console.log('fixture-pass');\n",
      'utf8',
    );
    await writeFile(
      path.join(scriptsDir, 'flaky.mjs'),
      `import { existsSync, writeFileSync } from 'node:fs';
const state = ${JSON.stringify(stateFile)};
const attempt = existsSync(state) ? 2 : 1;
writeFileSync(state, String(attempt), 'utf8');
if (attempt === 1) {
  if (process.env.EYEGUARD_CI_RETRY || process.env.EYEGUARD_CI_ISOLATED) {
    console.error('首次尝试不得带重试/隔离标记');
    process.exit(8);
  }
  console.error('E-603-flaky-first-failure-sample');
  process.exit(5);
}
if (process.env.EYEGUARD_CI_RETRY !== '1' || process.env.EYEGUARD_CI_ISOLATED !== '1') {
  console.error('隔离重试缺少 EYEGUARD_CI_RETRY=1 或 EYEGUARD_CI_ISOLATED=1');
  process.exit(9);
}
console.log('E-603-flaky-retry-passed');
`,
      'utf8',
    );
    await writeFile(
      path.join(scriptsDir, 'always-fail.mjs'),
      `console.error('E-603-persistent-failure-sample:' + (process.env.EYEGUARD_CI_RETRY ? 'retry' : 'first'));
process.exit(7);
`,
      'utf8',
    );
    await writeFile(
      path.join(scriptsDir, 'isolate-check.mjs'),
      `if (process.env.EYEGUARD_CI_ISOLATED !== '1') {
  console.error('隔离单跑缺少 EYEGUARD_CI_ISOLATED=1');
  process.exit(6);
}
console.log('isolated-pass');
`,
      'utf8',
    );
    await writeFile(
      path.join(scriptsDir, 'hang.mjs'),
      `import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
const grandchild = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
  stdio: 'ignore',
  windowsHide: true,
});
writeFileSync(${JSON.stringify(pidFile)}, JSON.stringify({ pid: process.pid, childPid: grandchild.pid }), 'utf8');
console.log('E-603-hang-started');
setInterval(() => {}, 1000);
`,
      'utf8',
    );

    const recordDir = path.join(temp, 'records');
    const environment = environmentFingerprint(process.env, runtime);
    const suites = {
      pass: 'pass.mjs',
      flaky: 'flaky.mjs',
      'always-fail': 'always-fail.mjs',
      'isolate-check': 'isolate-check.mjs',
      hang: 'hang.mjs',
    };
    const baseOptions = (runId, extra = {}) => ({
      suites,
      scriptsDir,
      root: temp,
      retryable: new Set(['flaky', 'always-fail']),
      retries: 1,
      timeoutMs: 5000,
      recordDir,
      // 故意注入外层遗留的重试/隔离标记，验证治理循环不会让夹具误继承。
      env: { ...process.env, EYEGUARD_CI_RETRY: 'stale-outer', EYEGUARD_CI_ISOLATED: 'stale-outer' },
      environment,
      runId,
      log: () => undefined,
      annotate: () => undefined,
      echo: false,
      ...extra,
    });

    // 4. 三次受控 flaky 序列：首次失败留样本、隔离重试通过并记为 flaky，重复稳定。
    const repeatResults = [];
    for (let index = 1; index <= 3; index += 1) {
      await rm(stateFile, { force: true });
      const results = await runSuiteSequence(['pass', 'flaky'], baseOptions(`repeat-${index}`));
      repeatResults.push(results);
    }
    const flakyStable = repeatResults.every((results) => results.length === 2
      && results[0].classification === 'passed'
      && results[0].status === 0
      && results[1].classification === 'flaky'
      && results[1].flaky === true
      && results[1].status === 0
      && results[1].retried === true
      && results[1].firstFailureSample?.logPath);
    record(
      '三次重复运行均稳定识别首次失败→隔离重试通过（flaky），首跑无重试标记',
      flakyStable,
      repeatResults.map((results) => `${results[1]?.classification}/${results[1]?.status}`).join(' | '),
    );
    const firstFlakeLog = await readFile(
      path.join(recordDir, repeatResults[0][1].firstFailureSample.logPath),
      'utf8',
    );
    record(
      'flaky 首次失败样本落盘，含失败输出、环境指纹与未超时标记',
      firstFlakeLog.includes('E-603-flaky-first-failure-sample')
        && firstFlakeLog.includes(`environment_hash: ${environment.hash}`)
        && firstFlakeLog.includes('timed_out: false')
        && firstFlakeLog.includes('suite: flaky'),
      repeatResults[0][1].firstFailureSample.logPath,
    );
    const flakyRecord = JSON.parse(await readFile(path.join(recordDir, 'repeat-1.json'), 'utf8'));
    record(
      '运行记录保留每次尝试明细与环境指纹',
      flakyRecord.schema === FLAKE_SCHEMA
        && flakyRecord.environment.hash === environment.hash
        && flakyRecord.suites.length === 2
        && flakyRecord.suites[1].attempts.length === 2
        && flakyRecord.suites[1].attempts[0].isolated === false
        && flakyRecord.suites[1].attempts[1].isolated === true
        && flakyRecord.suites[1].attempts[1].retry === true
        && flakyRecord.suites[0].attempts.length === 1,
      `schema=${flakyRecord.schema}, attempts=${flakyRecord.suites[1].attempts.length}`,
    );

    // 5. 重试仍失败：退出码非 0、停止后续套件、首次与重试失败样本都保留。
    const persistentResults = await runSuiteSequence(
      ['always-fail', 'pass'],
      baseOptions('persistent-1'),
    );
    const persistentRecord = JSON.parse(await readFile(path.join(recordDir, 'persistent-1.json'), 'utf8'));
    const persistentLog = await readFile(
      path.join(recordDir, persistentResults[0].firstFailureSample.logPath),
      'utf8',
    );
    record(
      '重试仍失败保持非 0、终止后续套件且保留两次失败样本',
      persistentResults.length === 1
        && persistentResults[0].classification === 'failed'
        && persistentResults[0].status === 7
        && resultsExitCode(persistentResults) === 1
        && persistentRecord.stoppedEarly === true
        && persistentRecord.suites[0].attempts.length === 2
        && persistentRecord.suites[0].failureSamples.length === 2
        && persistentLog.includes('E-603-persistent-failure-sample:first'),
      `status=${persistentResults[0].status}, attempts=${persistentRecord.suites[0].attempts.length}`,
    );
    const secondSamplePath = persistentRecord.suites[0].failureSamples[1].logPath;
    const secondSampleText = await readFile(path.join(recordDir, secondSamplePath), 'utf8');
    record(
      '重试失败样本与首次失败样本分开保存且可区分',
      secondSamplePath !== persistentRecord.suites[0].failureSamples[0].logPath
        && secondSampleText.includes('E-603-persistent-failure-sample:retry'),
      secondSamplePath,
    );

    // 6. 不可重试套件只跑一次；隔离单跑首跑即带 EYEGUARD_CI_ISOLATED=1。
    const nonRetryable = await runSuiteSequence(
      ['always-fail'],
      baseOptions('non-retryable-1', { retryable: new Set() }),
    );
    const isolated = await runSuiteSequence(
      ['isolate-check'],
      baseOptions('isolate-1', {
        retryable: new Set(),
        isolateFirst: true,
        kind: 'isolated-rerun',
      }),
    );
    record(
      '未登记套件不重试；隔离单跑首尝试即设置隔离标记',
      nonRetryable[0].status === 7
        && nonRetryable[0].retried === false
        && isolated[0].status === 0
        && isolated[0].classification === 'passed'
        && isolated[0].retried === false,
      `nonRetryable status=${nonRetryable[0].status}, isolated status=${isolated[0].status}`,
    );

    // 7. 硬超时：终止整个进程树（含孙进程），记录 timed_out 并保留失败样本。
    const hangResults = await runSuiteSequence(
      ['hang'],
      baseOptions('hang-1', { timeoutMs: 2500, retryable: new Set() }),
    );
    const hangRecord = JSON.parse(await readFile(path.join(recordDir, 'hang-1.json'), 'utf8'));
    const hangAttempt = hangRecord.suites[0].attempts[0];
    const hangLog = await readFile(
      path.join(recordDir, hangRecord.suites[0].firstFailureSample.logPath),
      'utf8',
    );
    let hangPids = null;
    let hangPidsDead = false;
    if (existsSync(pidFile)) {
      hangPids = JSON.parse(await readFile(pidFile, 'utf8'));
      hangPidsDead = await waitFor(
        () => !isAlive(hangPids.pid) && !isAlive(hangPids.childPid),
        5000,
      );
    }
    record(
      '套件硬超时终止子进程树并落盘超时样本',
      hangResults.length === 1
        && hangResults[0].classification === 'failed'
        && hangResults[0].timedOut === true
        && resultsExitCode(hangResults) === 1
        && hangAttempt.timedOut === true
        && hangAttempt.durationMs < 15000
        && hangPids
        && hangPidsDead
        && hangLog.includes('timed_out: true')
        && hangLog.includes('超过硬超时'),
      `duration=${hangAttempt.durationMs}ms, pids=${hangPids ? `${hangPids.pid}/${hangPids.childPid}` : 'missing'}, dead=${hangPidsDead}`,
    );

    // 8. flaky 率统计：确定性复算并按套件/环境指纹分布。
    const runsOnDisk = readFlakeRuns(recordDir);
    const expectedSuiteRuns = 10;
    const expectedFlaky = 3;
    record(
      '运行记录落盘 7 次且无损坏记录',
      runsOnDisk.runs.length === 7 && runsOnDisk.invalidFiles.length === 0,
      `runs=${runsOnDisk.runs.length}, invalid=${runsOnDisk.invalidFiles.length}`,
    );
    const summary = summarizeFlakeRuns(runsOnDisk.runs);
    const textReport = runCli('flake-report.mjs', ['--dir', recordDir]);
    const jsonReport = runCli('flake-report.mjs', ['--dir', recordDir, '--json']);
    const jsonReportAgain = runCli('flake-report.mjs', ['--dir', recordDir, '--json']);
    let parsedReport = {};
    try {
      parsedReport = JSON.parse(jsonReport.stdout);
    } catch {
      parsedReport = {};
    }
    const expectedFlakyRate = expectedFlaky / expectedSuiteRuns;
    const expectedRetryRate = 4 / expectedSuiteRuns;
    record(
      'flaky 率统计确定性：3/10=30.00%，重试率 4/10，失败 3 次、超时 1 次',
      summary.runs === 7
        && summary.suiteRuns === expectedSuiteRuns
        && summary.passedFirstAttempt === 4
        && summary.retried === 4
        && summary.flaky === expectedFlaky
        && summary.failed === 3
        && summary.timedOut === 1
        && summary.flakyRate === expectedFlakyRate
        && summary.retryRate === expectedRetryRate
        && summary.bySuite.flaky?.flaky === 3
        && summary.bySuite['always-fail']?.failed === 2,
      `flaky=${summary.flaky}/${summary.suiteRuns}, retried=${summary.retried}, failed=${summary.failed}, timedOut=${summary.timedOut}`,
    );
    record(
      'flake-report CLI JSON/文本输出与复算一致且可重复',
      jsonReport.status === 0
        && jsonReportAgain.status === 0
        && jsonReport.stdout === jsonReportAgain.stdout
        && parsedReport.schema === FLAKE_SUMMARY_SCHEMA
        && parsedReport.flaky === expectedFlaky
        && parsedReport.flakyRate === expectedFlakyRate
        && parsedReport.environments?.[environment.hash] === 7
        && textReport.status === 0
        && textReport.stdout.includes('flaky 率 30.00%（3/10）')
        && textReport.stdout.includes('重试率 40.00%（4/10）')
        && textReport.stdout.includes('环境指纹：')
        && textReport.stdout.includes('边界：'),
      `json exit=${jsonReport.status}, text exit=${textReport.status}`,
    );

    // 9. 报告输出文件与损坏记录可见性（不静默吞掉坏记录）。
    const outFile = path.join(temp, 'summary.json');
    const outReport = runCli('flake-report.mjs', ['--dir', recordDir, '--out', outFile]);
    const outJson = existsSync(outFile) ? JSON.parse(await readFile(outFile, 'utf8')) : {};
    await writeFile(path.join(recordDir, 'corrupted.json'), '{broken', 'utf8');
    const invalidReport = runCli('flake-report.mjs', ['--dir', recordDir, '--json']);
    let invalidParsed = {};
    try {
      invalidParsed = JSON.parse(invalidReport.stdout);
    } catch {
      invalidParsed = {};
    }
    const failureFiles = await readdir(path.join(recordDir, 'failures'));
    record(
      '报告可落盘，损坏记录被显式列为 invalidFiles 而非静默忽略',
      outReport.status === 0
        && outJson.schema === FLAKE_SUMMARY_SCHEMA
        && outJson.runs === 7
        && invalidReport.status === 0
        && Array.isArray(invalidParsed.invalidFiles)
        && invalidParsed.invalidFiles.some((item) => item.file === 'corrupted.json')
        && failureFiles.length === 7,
      `out runs=${outJson.runs}, failures=${failureFiles.length}, invalid=${invalidParsed.invalidFiles?.length ?? 0}`,
    );
  } finally {
    await rm(temp, { recursive: true, force: true });
  }

  record(
    '边界声明包含首次失败/重试同时保留与人工复核提醒',
    summarizeFlakeRuns([]).boundary.includes('首次失败样本与重试结果同时保留')
      && summarizeFlakeRuns([]).boundary.includes('人工复核'),
  );

  console.log(`\n=== E-603 flaky 治理验收：${checks.length - failed}/${checks.length} 通过 ===`);
  if (failed > 0) {
    console.error(`E-603 验收失败 ${failed} 项`);
    process.exit(1);
  }
}

main().catch((error) => {
  console.error(`E-603 验收异常：${error instanceof Error ? error.stack ?? error.message : String(error)}`);
  process.exit(1);
});
