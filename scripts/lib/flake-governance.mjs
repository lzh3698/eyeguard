// E-603 Flaky 与稳定性治理库：环境指纹、隔离重跑、首次失败样本保留、超时终止与 flaky 率汇总。
// 边界：只治理验收/测试执行器的可复现性与可见性，不修改任何验收断言或三态判定口径；
// 重试仅针对已登记的已知环境抖动套件且最多一次，首次失败样本与重试结果必须同时保留，绝不静默掩盖真实失败。
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

export const FLAKE_SCHEMA = 'eyguard.flake-governance/1';
export const FLAKE_SUMMARY_SCHEMA = 'eyguard.flake-summary/1';
export const FLAKE_BOUNDARY = 'flaky 统计只基于验收运行器持久化的尝试记录：首次失败样本与重试结果同时保留，重试仍失败保持非 0；环境指纹只含平台/Node/CPU/CI 白名单字段，不采集密钥或完整环境变量；重试只针对已登记已知抖动套件且不改变断言本身，仍可能让真实间歇性缺陷在第二次通过，需按记录中首次失败样本人工复核。';
export const DEFAULT_SUITE_TIMEOUT_MS = 30 * 60 * 1000;
const MAX_CAPTURE_BYTES = 4 * 1024 * 1024;
const ENV_WHITELIST = [
  'CI',
  'GITHUB_ACTIONS',
  'GITHUB_WORKFLOW',
  'GITHUB_JOB',
  'GITHUB_RUN_ID',
  'GITHUB_RUN_ATTEMPT',
  'RUNNER_OS',
  'RUNNER_ARCH',
  'RUNNER_NAME',
  'RUNNER_ENVIRONMENT',
  'ImageOS',
  'ImageVersion',
];

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([, item]) => item !== undefined)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, item]) => [key, canonical(item)]),
    );
  }
  return value;
}

function stableJson(value) {
  return JSON.stringify(canonical(value));
}

function safePart(value) {
  return String(value ?? 'unknown').replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 80) || 'unknown';
}

export function newRunId(now = Date.now(), random = randomBytes(4).toString('hex')) {
  const stamp = new Date(now).toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
  return `${stamp}-${safePart(random)}`;
}

/** 环境指纹：白名单环境字段 + 运行时平台信息，哈希确定性且不含任何密钥。 */
export function environmentFingerprint(env = process.env, runtime = {}) {
  const platform = runtime.platform ?? process.platform;
  const arch = runtime.arch ?? process.arch;
  const release = runtime.release ?? os.release();
  const node = runtime.nodeVersion ?? process.version;
  const cpus = runtime.cpus ?? os.cpus();
  const totalMemoryBytes = runtime.totalMemory ?? os.totalmem();
  const selectedEnv = {};
  for (const key of ENV_WHITELIST) {
    const value = env?.[key];
    if (typeof value === 'string' && value.length > 0) selectedEnv[key] = value;
  }
  const components = {
    platform,
    arch,
    release,
    node,
    cpuModel: cpus?.[0]?.model ?? 'unknown',
    cpuCount: Array.isArray(cpus) ? cpus.length : 0,
    totalMemoryGb: Number((totalMemoryBytes / (1024 ** 3)).toFixed(2)),
    env: selectedEnv,
  };
  const hash = createHash('sha256').update(stableJson(components), 'utf8').digest('hex');
  return { algorithm: 'sha256', hash, ...components };
}

export function classifyAttempts(attempts) {
  if (!Array.isArray(attempts) || attempts.length === 0) return 'not_run';
  const failed = attempts.filter((attempt) => (attempt?.status ?? 0) !== 0);
  if (failed.length === 0) return 'passed';
  const final = attempts[attempts.length - 1];
  return (final?.status ?? 1) === 0 ? 'flaky' : 'failed';
}

export function resultsExitCode(results) {
  return Array.isArray(results) && results.length > 0 && results.every((item) => item?.status === 0) ? 0 : 1;
}

export function parseSuiteTimeout(raw, fallback = DEFAULT_SUITE_TIMEOUT_MS) {
  if (raw === undefined || raw === null || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) throw new Error(`非法的套件超时时间：${raw}`);
  return Math.floor(value);
}

function killProcessTree(pid) {
  if (!pid) return;
  if (process.platform === 'win32') {
    spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
      .on('error', () => undefined);
    return;
  }
  try {
    process.kill(-pid, 'SIGKILL');
  } catch {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // 进程已退出
    }
  }
}

/** 执行一次套件子进程；可选硬超时并终止整棵进程树，输出实时透传同时截断保留样本。 */
export function spawnSuiteAttempt(options) {
  const { name, scriptPath, root, env = process.env, timeoutMs = DEFAULT_SUITE_TIMEOUT_MS, echo = true, maxCaptureBytes = MAX_CAPTURE_BYTES } = options;
  return new Promise((resolve) => {
    const startedMs = Date.now();
    const startedAt = new Date(startedMs).toISOString();
    const chunks = [];
    let capturedBytes = 0;
    let outputTruncated = false;
    let timedOut = false;
    let finished = false;
    let spawnError;
    let timer;
    let settleTimer;

    const append = (chunk) => {
      if (capturedBytes >= maxCaptureBytes) {
        outputTruncated = true;
        return;
      }
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8');
      const remaining = maxCaptureBytes - capturedBytes;
      const kept = buffer.length > remaining ? buffer.subarray(0, remaining) : buffer;
      if (buffer.length > remaining) outputTruncated = true;
      chunks.push(kept);
      capturedBytes += kept.length;
    };

    let child;
    const finish = (code, signal) => {
      if (finished) return;
      finished = true;
      if (timer) clearTimeout(timer);
      if (settleTimer) clearTimeout(settleTimer);
      const finishedMs = Date.now();
      resolve({
        status: code,
        signal: signal ?? null,
        timedOut,
        durationMs: finishedMs - startedMs,
        startedAt,
        finishedAt: new Date(finishedMs).toISOString(),
        output: Buffer.concat(chunks).toString('utf8'),
        outputTruncated,
        ...(spawnError ? { error: spawnError } : {}),
      });
    };

    try {
      child = spawn(process.execPath, [scriptPath], {
        cwd: root,
        env,
        windowsHide: true,
        detached: process.platform !== 'win32',
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (error) {
      spawnError = error instanceof Error ? error.message : String(error);
      finish(1, null);
      return;
    }

    child.stdout?.on('data', (chunk) => {
      if (echo) process.stdout.write(chunk);
      append(chunk);
    });
    child.stderr?.on('data', (chunk) => {
      if (echo) process.stderr.write(chunk);
      append(chunk);
    });
    child.once('error', (error) => {
      spawnError = error instanceof Error ? error.message : String(error);
      append(`\n[spawn error] ${spawnError}\n`);
    });
    child.once('close', (code, signal) => finish(code, signal));

    if (Number.isFinite(timeoutMs) && timeoutMs > 0) {
      timer = setTimeout(() => {
        if (finished) return;
        timedOut = true;
        append(`\n[acceptance-runner] 套件 ${name} 超过硬超时 ${timeoutMs}ms，终止子进程树\n`);
        killProcessTree(child.pid);
        // 兜底：若进程树未在 5s 内关闭，仍以超时失败结束，避免验收运行器永久挂起。
        settleTimer = setTimeout(() => finish(null, 'SIGKILL'), 5000);
      }, timeoutMs);
    }
  });
}

export async function saveFailureSample(recordDir, sample) {
  const { runId, suite, attempt, result, environment } = sample;
  const failuresDir = path.join(recordDir, 'failures');
  await mkdir(failuresDir, { recursive: true });
  const fileName = `${safePart(runId)}-${safePart(suite)}-attempt${attempt}.log`;
  const file = path.join(failuresDir, fileName);
  const output = result.output ?? '';
  const header = [
    `schema: ${FLAKE_SCHEMA}`,
    `run_id: ${runId}`,
    `suite: ${suite}`,
    `attempt: ${attempt}`,
    `status: ${result.status}`,
    `signal: ${result.signal ?? ''}`,
    `timed_out: ${result.timedOut}`,
    `duration_ms: ${result.durationMs}`,
    `started_at: ${result.startedAt}`,
    `finished_at: ${result.finishedAt}`,
    `environment_hash: ${environment?.hash ?? ''}`,
    `output_truncated: ${result.outputTruncated}`,
    '--- output ---',
    '',
  ].join('\n');
  await writeFile(file, `${header}${output}${output.endsWith('\n') ? '' : '\n'}`, 'utf8');
  return {
    logPath: path.relative(recordDir, file).replace(/\\/g, '/'),
    bytes: Buffer.byteLength(output, 'utf8'),
    outputTruncated: Boolean(result.outputTruncated),
    savedAt: new Date().toISOString(),
    status: result.status,
    signal: result.signal ?? null,
    timedOut: Boolean(result.timedOut),
    durationMs: result.durationMs,
  };
}

/** 执行单个套件：首次失败先保留样本，登记抖动套件再做一次隔离重跑；重试仍失败保持非 0。 */
export async function executeSuiteWithGovernance(options) {
  const {
    name,
    scriptPath,
    root,
    env = process.env,
    retryable = false,
    retries = 1,
    timeoutMs = DEFAULT_SUITE_TIMEOUT_MS,
    recordDir,
    runId = newRunId(),
    environment,
    isolateFirst = false,
    log = console.log,
    annotate = () => undefined,
    echo = true,
  } = options;
  const maxAttempts = retryable ? Math.max(1, 1 + Math.max(0, retries)) : 1;
  const attempts = [];
  const failureSamples = [];
  let firstFailureSample = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    // 嵌套调用（如隔离单跑的验收套件再启动治理夹具）不得继承外层的重试/隔离标记，
    // 每次尝试的标记只反映本次治理循环的真实状态。
    const attemptEnv = { ...env, EYEGUARD_CI_SUITE: name };
    delete attemptEnv.EYEGUARD_CI_ISOLATED;
    delete attemptEnv.EYEGUARD_CI_RETRY;
    if (isolateFirst || attempt > 1) attemptEnv.EYEGUARD_CI_ISOLATED = '1';
    if (attempt > 1) attemptEnv.EYEGUARD_CI_RETRY = String(attempt - 1);
    const result = await spawnSuiteAttempt({ name, scriptPath, root, env: attemptEnv, timeoutMs, echo });
    const status = result.status === 0 ? 0 : (typeof result.status === 'number' ? result.status : (result.timedOut ? 124 : 1));
    attempts.push({
      attempt,
      status,
      exitCode: result.status,
      signal: result.signal ?? null,
      timedOut: Boolean(result.timedOut),
      durationMs: result.durationMs,
      startedAt: result.startedAt,
      finishedAt: result.finishedAt,
      isolated: Boolean(attemptEnv.EYEGUARD_CI_ISOLATED),
      retry: attempt > 1,
      ...(result.error ? { error: result.error } : {}),
    });
    if (status !== 0) {
      const sample = recordDir
        ? await saveFailureSample(recordDir, { runId, suite: name, attempt, result, environment })
        : {
          logPath: null,
          bytes: Buffer.byteLength(result.output ?? '', 'utf8'),
          outputTruncated: Boolean(result.outputTruncated),
          savedAt: new Date().toISOString(),
          status: result.status,
          signal: result.signal ?? null,
          timedOut: Boolean(result.timedOut),
          durationMs: result.durationMs,
        };
      failureSamples.push({ attempt, ...sample });
      if (!firstFailureSample) firstFailureSample = failureSamples[failureSamples.length - 1];
      if (attempt < maxAttempts) {
        const reason = result.timedOut ? `超时（${timeoutMs}ms）` : `退出码 ${status}`;
        annotate(`${name} 首次失败（${reason}），已保留失败样本${sample.logPath ? ` ${sample.logPath}` : ''}；按已知环境抖动隔离重跑第 ${attempt} 次；重试仍失败将保持 FAIL`, 'warning');
        log(`[acceptance-runner] ${name} 首次失败（${reason}），保留失败样本${sample.logPath ? `：${sample.logPath}` : ''}，隔离重跑第 ${attempt} 次`);
      }
    } else {
      break;
    }
  }

  const finalAttempt = attempts[attempts.length - 1];
  const classification = classifyAttempts(attempts);
  return {
    name,
    script: path.relative(root, scriptPath).replace(/\\/g, '/'),
    classification,
    passed: finalAttempt?.status === 0,
    flaky: classification === 'flaky',
    retried: attempts.length > 1,
    status: finalAttempt?.status ?? 1,
    attempts,
    firstFailureSample,
    failureSamples,
    timeoutMs,
    retryable: Boolean(retryable),
    ...(environment?.hash ? { environmentHash: environment.hash } : {}),
  };
}

async function writeJsonAtomic(file, value) {
  await mkdir(path.dirname(file), { recursive: true });
  const temp = `${file}.tmp-${process.pid}-${randomBytes(4).toString('hex')}`;
  await writeFile(temp, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  try {
    await rename(temp, file);
  } catch (error) {
    // Windows 覆盖已存在文件时 rename 偶发 EPERM，退化为直接写入。
    if (error?.code !== 'EPERM' && error?.code !== 'EACCES') throw error;
    await writeFile(file, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  }
}

export async function writeFlakeRun(recordDir, runRecord) {
  const file = path.join(recordDir, `${safePart(runRecord.runId)}.json`);
  await writeJsonAtomic(file, runRecord);
  return file;
}

export function readFlakeRuns(recordDir) {
  const runs = [];
  const invalidFiles = [];
  if (!existsSync(recordDir)) return { runs, invalidFiles };
  for (const entry of readdirSync(recordDir, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
    const file = path.join(recordDir, entry.name);
    try {
      const value = JSON.parse(readFileSync(file, 'utf8'));
      if (value?.schema !== FLAKE_SCHEMA || !Array.isArray(value.suites)) {
        invalidFiles.push({ file: entry.name, reason: 'schema 或 suites 不合法' });
        continue;
      }
      runs.push(value);
    } catch (error) {
      invalidFiles.push({ file: entry.name, reason: error instanceof Error ? error.message : String(error) });
    }
  }
  runs.sort((a, b) => String(a.startedAt ?? '').localeCompare(String(b.startedAt ?? '')) || String(a.runId ?? '').localeCompare(String(b.runId ?? '')));
  invalidFiles.sort((a, b) => a.file.localeCompare(b.file));
  return { runs, invalidFiles };
}

/** 汇总多次验收运行的 flaky 率、重试率、失败/超时与按套件/环境指纹分布。 */
export function summarizeFlakeRuns(runs) {
  const summary = {
    schema: FLAKE_SUMMARY_SCHEMA,
    boundary: FLAKE_BOUNDARY,
    runs: 0,
    suiteRuns: 0,
    passedFirstAttempt: 0,
    retried: 0,
    flaky: 0,
    failed: 0,
    timedOut: 0,
    flakyRate: 0,
    retryRate: 0,
    rateUnit: 'fraction',
    bySuite: {},
    environments: {},
  };
  for (const run of Array.isArray(runs) ? runs : []) {
    summary.runs += 1;
    const envHash = run.environment?.hash ?? 'unknown';
    summary.environments[envHash] = (summary.environments[envHash] ?? 0) + 1;
    for (const suite of Array.isArray(run.suites) ? run.suites : []) {
      if (!suite || typeof suite.name !== 'string') continue;
      const classification = suite.classification ?? classifyAttempts(suite.attempts ?? []);
      summary.suiteRuns += 1;
      if (classification === 'passed' && (suite.attempts?.length ?? 1) === 1) summary.passedFirstAttempt += 1;
      if (suite.retried) summary.retried += 1;
      if (classification === 'flaky') summary.flaky += 1;
      if (classification === 'failed') summary.failed += 1;
      if ((suite.attempts ?? []).some((attempt) => attempt?.timedOut)) summary.timedOut += 1;
      const item = summary.bySuite[suite.name] ?? {
        executions: 0,
        firstPass: 0,
        flaky: 0,
        failed: 0,
        retried: 0,
        timedOut: 0,
      };
      item.executions += 1;
      if (classification === 'passed' && (suite.attempts?.length ?? 1) === 1) item.firstPass += 1;
      if (classification === 'flaky') item.flaky += 1;
      if (classification === 'failed') item.failed += 1;
      if (suite.retried) item.retried += 1;
      if ((suite.attempts ?? []).some((attempt) => attempt?.timedOut)) item.timedOut += 1;
      summary.bySuite[suite.name] = item;
    }
  }
  summary.flakyRate = summary.suiteRuns > 0 ? summary.flaky / summary.suiteRuns : 0;
  summary.retryRate = summary.suiteRuns > 0 ? summary.retried / summary.suiteRuns : 0;
  return summary;
}

export function formatFlakeSummary(summary) {
  const pct = (value) => `${(Number(value ?? 0) * 100).toFixed(2)}%`;
  const lines = [
    `[flake-governance] 运行 ${summary.runs} 次 / 套件执行 ${summary.suiteRuns} 次；首跑通过 ${summary.passedFirstAttempt}，重试 ${summary.retried}，flaky ${summary.flaky}，失败 ${summary.failed}，超时 ${summary.timedOut}`,
    `[flake-governance] flaky 率 ${pct(summary.flakyRate)}（${summary.flaky}/${summary.suiteRuns}）；重试率 ${pct(summary.retryRate)}（${summary.retried}/${summary.suiteRuns}）`,
  ];
  const suites = Object.entries(summary.bySuite ?? {}).sort(([a], [b]) => a.localeCompare(b));
  if (suites.length === 0) {
    lines.push('[flake-governance] 尚无持久化验收尝试记录');
  } else {
    for (const [name, item] of suites) {
      lines.push(`  - ${name}：执行 ${item.executions}，首跑通过 ${item.firstPass}，flaky ${item.flaky}，失败 ${item.failed}，重试 ${item.retried}，超时 ${item.timedOut}`);
    }
  }
  const envs = Object.entries(summary.environments ?? {}).sort(([a], [b]) => a.localeCompare(b));
  if (envs.length > 0) lines.push(`[flake-governance] 环境指纹：${envs.map(([hash, count]) => `${hash.slice(0, 12)}×${count}`).join('、')}`);
  lines.push(`[flake-governance] 边界：${summary.boundary}`);
  return lines.join('\n');
}

/**
 * 按顺序执行套件并持久化运行记录（供 acceptance-runner 与验收夹具共用）。
 * 首次失败且属可重试套件时自动隔离重跑；重试仍失败立即停止当前序列并返回非 0 退出码依据。
 */
export async function runSuiteSequence(names, options = {}) {
  const {
    suites,
    root = process.cwd(),
    scriptsDir = path.join(root, 'scripts'),
    retryable = new Set(),
    retries = 1,
    timeoutMs = DEFAULT_SUITE_TIMEOUT_MS,
    recordDir,
    env = process.env,
    environment,
    runId = newRunId(),
    kind = 'acceptance-shard',
    log = console.log,
    annotate = () => undefined,
    echo = true,
    writeRecord = true,
  } = options;
  const envFingerprint = environment ?? environmentFingerprint(env);
  const runRecord = {
    schema: FLAKE_SCHEMA,
    kind,
    runId,
    startedAt: new Date().toISOString(),
    environment: envFingerprint,
    suites: [],
    stoppedEarly: false,
  };
  const results = [];
  for (const name of names) {
    const script = suites?.[name];
    if (!script) throw new Error(`未知套件：${name}`);
    const scriptPath = path.isAbsolute(script) ? script : path.join(scriptsDir, script);
    const startedMs = Date.now();
    const suiteRecord = await executeSuiteWithGovernance({
      name,
      scriptPath,
      root,
      env,
      retryable: retryable instanceof Set ? retryable.has(name) : Array.from(retryable ?? []).includes(name),
      retries,
      timeoutMs,
      recordDir,
      runId,
      environment: envFingerprint,
      isolateFirst: options.isolateFirst,
      log,
      annotate,
      echo,
    });
    const durationMs = Date.now() - startedMs;
    runRecord.suites.push(suiteRecord);
    results.push({
      name,
      status: suiteRecord.status,
      classification: suiteRecord.classification,
      flaky: suiteRecord.flaky,
      retried: suiteRecord.retried,
      timedOut: suiteRecord.attempts.some((attempt) => attempt.timedOut),
      durationMs,
      firstFailureSample: suiteRecord.firstFailureSample,
    });
    if (recordDir && writeRecord) await writeFlakeRun(recordDir, runRecord);
    const label = suiteRecord.classification === 'flaky'
      ? 'PASS（首次失败，隔离重试后通过，已记为 flaky）'
      : (suiteRecord.status === 0 ? 'PASS' : `FAIL${suiteRecord.attempts.some((attempt) => attempt.timedOut) ? '（超时）' : ''}`);
    log(`[acceptance-runner] ${name} ${label} ${(durationMs / 1000).toFixed(1)}s`);
    if (suiteRecord.status !== 0) {
      runRecord.stoppedEarly = true;
      log(`[acceptance-runner] ${name} 失败，终止当前分片；不继续执行后续套件`);
      break;
    }
  }
  runRecord.finishedAt = new Date().toISOString();
  if (recordDir && writeRecord) await writeFlakeRun(recordDir, runRecord);
  return results;
}

export async function readFlakeRunFile(file) {
  return JSON.parse(await readFile(file, 'utf8'));
}
