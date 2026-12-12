import { randomBytes } from 'node:crypto';
import { copyFile, mkdir, open, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type {
  Config,
  SecurityDastConfig,
  SecurityFinding,
  SecuritySandboxConfig,
} from '../types.js';
import { ensureDir, writeJson } from '../util.js';
import type { ScannerOutcome } from './common.js';
import type { SecurityRequestBudget } from './dynamic.js';
import { redactText } from './redact.js';
import { authorizeSecurityTarget, runSandboxCommand } from './sandbox.js';

const LOOPBACK = /^(?:localhost|127(?:\.\d{1,3}){3}|0\.0\.0\.0|::1)$/;

function normalizedHostname(hostname: string): string {
  return hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
}

export function containerHostAlias(mode: SecuritySandboxConfig['mode']): string | null {
  if (mode === 'docker') return 'host.docker.internal';
  if (mode === 'podman') return 'host.containers.internal';
  return null;
}

export function rewriteTargetForContainer(target: string, mode: SecuritySandboxConfig['mode']): {
  connectTarget: string;
  aliasHost: string | null;
  extraHosts: string[];
} {
  const aliasHost = containerHostAlias(mode);
  const url = new URL(target);
  const host = normalizedHostname(url.hostname);
  if (!aliasHost || !LOOPBACK.test(host)) {
    return { connectTarget: target, aliasHost: null, extraHosts: [] };
  }
  url.hostname = aliasHost;
  return {
    connectTarget: url.toString(),
    aliasHost,
    extraHosts: mode === 'docker' ? [`${aliasHost}:host-gateway`] : [],
  };
}

export interface ContainerDastJob {
  kind: 'dast' | 'fuzz';
  target: string;
  connectTarget: string;
  authorization: Config['security']['authorization'];
  dast: SecurityDastConfig;
  budgetStart: number;
}

export function buildContainerDastJob(
  config: Config,
  target: string,
  kind: 'dast' | 'fuzz',
  budget: SecurityRequestBudget,
): { job: ContainerDastJob; extraHosts: string[]; connectTarget: string } {
  const rewrite = rewriteTargetForContainer(target, config.security.sandbox.mode);
  const dast = structuredClone(config.security.dast);
  const extraHosts = [...rewrite.extraHosts];
  if (dast.ssrfCallbackUrl) {
    const callback = rewriteTargetForContainer(dast.ssrfCallbackUrl, config.security.sandbox.mode);
    dast.ssrfCallbackUrl = callback.connectTarget;
    extraHosts.push(...callback.extraHosts);
  }
  const allowedHosts = new Set(config.security.authorization.allowedHosts.map((item) => normalizedHostname(item)));
  if (rewrite.aliasHost) allowedHosts.add(rewrite.aliasHost);
  if (dast.ssrfCallbackUrl) allowedHosts.add(normalizedHostname(new URL(dast.ssrfCallbackUrl).hostname));
  return {
    job: {
      kind,
      target,
      connectTarget: rewrite.connectTarget,
      // 原始目标的授权校验已在宿主侧完成；worker 内只对容器可达别名做同一组请求约束
      authorization: { ...config.security.authorization, allowedHosts: [...allowedHosts], allowProduction: true },
      dast,
      budgetStart: budget.count,
    },
    extraHosts: [...new Set(extraHosts)],
    connectTarget: rewrite.connectTarget,
  };
}

async function stageWorker(root: string): Promise<void> {
  const moduleDir = path.dirname(fileURLToPath(import.meta.url));
  const securityDir = path.join(root, 'security');
  await ensureDir(securityDir);
  for (const entry of await readdir(moduleDir, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith('.js')) continue;
    await copyFile(path.join(moduleDir, entry.name), path.join(securityDir, entry.name));
  }
  await copyFile(path.resolve(moduleDir, '..', 'util.js'), path.join(root, 'util.js'));
  await writeFile(path.join(root, 'package.json'), '{"type":"module"}\n', 'utf8');
}

function estimatedTimeoutMs(config: Config): number {
  const auth = config.security.authorization;
  const perRequest = config.security.dast.timeoutMs;
  const estimate = (auth.maxRequests / Math.max(0.1, auth.ratePerSecond)) * 1000 + perRequest * 4;
  return Math.min(1800000, Math.max(120000, Math.ceil(estimate)));
}

interface WorkerResult {
  ok: boolean;
  findings?: SecurityFinding[];
  reason?: string;
  requests?: number;
  error?: string;
}

const MAX_WORKER_RESULT_BYTES = 8 * 1024 * 1024;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** 容器 worker 产出的 result.json 来自不可信容器，必须限制体积并校验结构。 */
function parseWorkerResult(content: string): WorkerResult {
  let value: unknown;
  try {
    value = JSON.parse(content) as unknown;
  } catch (error) {
    throw new Error(`结果不是合法 JSON：${(error as Error).message}`);
  }
  if (!isRecord(value)) throw new Error('结果不是 JSON 对象');
  if (typeof value.ok !== 'boolean') throw new Error('结果缺少布尔字段 ok');
  if (value.findings !== undefined) {
    if (!Array.isArray(value.findings)) throw new Error('findings 必须是数组');
    if (value.findings.some((item) => !isRecord(item))) throw new Error('findings 元素必须是对象');
  }
  if (value.requests !== undefined
    && (typeof value.requests !== 'number' || !Number.isFinite(value.requests) || value.requests < 0)) {
    throw new Error('requests 必须是非负数字');
  }
  if (value.reason !== undefined && typeof value.reason !== 'string') throw new Error('reason 必须是字符串');
  if (value.error !== undefined && typeof value.error !== 'string') throw new Error('error 必须是字符串');
  return {
    ok: value.ok,
    ...(value.findings === undefined ? {} : { findings: value.findings as SecurityFinding[] }),
    ...(value.reason === undefined ? {} : { reason: value.reason }),
    ...(value.requests === undefined ? {} : { requests: value.requests }),
    ...(value.error === undefined ? {} : { error: value.error }),
  };
}

async function readWorkerResult(resultPath: string): Promise<WorkerResult> {
  const handle = await open(resultPath, 'r');
  try {
    const info = await handle.stat();
    if (!info.isFile()) throw new Error('结果路径不是普通文件');
    if (info.size > MAX_WORKER_RESULT_BYTES) throw new Error('结果文件超过 8MB 上限');
    const buffer = Buffer.alloc(info.size);
    let offset = 0;
    while (offset < info.size) {
      const { bytesRead } = await handle.read(buffer, offset, info.size - offset, offset);
      if (bytesRead === 0) break;
      offset += bytesRead;
    }
    return parseWorkerResult(buffer.subarray(0, offset).toString('utf8'));
  } finally {
    await handle.close();
  }
}

export async function scanDynamicInContainer(
  config: Config,
  target: string,
  kind: 'dast' | 'fuzz',
  budget: SecurityRequestBudget,
  options: { runDir: string; runtimeAvailable: boolean; runtimeReason?: string },
): Promise<ScannerOutcome> {
  if (config.security.sandbox.mode === 'host') {
    throw new Error('容器 DAST 需要 docker 或 podman 沙箱');
  }
  if (!options.runtimeAvailable) {
    throw new Error(`DAST 容器不可用：${options.runtimeReason ?? '容器运行时不可用'}`);
  }
  const authorization = authorizeSecurityTarget(config, target);
  if (!authorization.ok) throw new Error(authorization.reason);
  const startedAt = Date.now();
  const { job, extraHosts } = buildContainerDastJob(config, target, kind, budget);
  const artifactDir = path.join(options.runDir, 'security', 'dast');
  await ensureDir(artifactDir);
  const staging = path.join(artifactDir, `.container-${kind}-${randomBytes(4).toString('hex')}`);
  const outputDir = path.join(staging, 'io');
  const workerDir = path.join(outputDir, 'worker');
  let error: string | undefined;
  let execution: Awaited<ReturnType<typeof runSandboxCommand>> | undefined;
  let results: WorkerResult | undefined;
  try {
    await mkdir(outputDir, { recursive: true });
    await stageWorker(workerDir);
    await writeFile(path.join(outputDir, 'job.json'), `${JSON.stringify(job)}\n`, 'utf8');
    execution = await runSandboxCommand(
      config,
      ['node', '/output/worker/security/dynamic-worker.js', '/output/job.json', '/output/result.json'],
      {
        cwd: config.configDir,
        outputDir,
        network: 'bridge',
        extraHosts,
        image: config.security.sandbox.image,
        timeoutMs: estimatedTimeoutMs(config),
        maxOutputBytes: 512 * 1024,
      },
    ).catch((caught: Error) => ({
      code: null,
      signal: null,
      stdout: '',
      stderr: '',
      timedOut: false,
      outputTruncated: false,
      error: caught.message,
    }));
    if (execution.error) error = `DAST 容器启动失败：${execution.error}`;
    else if (execution.timedOut) error = 'DAST 容器执行超时';
    else if (execution.outputTruncated) error = 'DAST 容器输出超过上限并被截断';
    else {
      try {
        results = await readWorkerResult(path.join(outputDir, 'result.json'));
      } catch (readError) {
        error = `DAST 容器未产出可解析结果（退出码 ${execution.code ?? 'null'}）：${(readError as Error).message}`;
      }
    }
    if (!error && results) {
      if (results.requests !== undefined) budget.count = results.requests;
      budget.lastStartedAt = Date.now();
      if (!results.ok) error = `DAST 容器执行失败：${results.error ?? '未知错误'}`;
    }
  } finally {
    await writeJson(path.join(artifactDir, `${kind}.json`), {
      kind,
      image: config.security.sandbox.image,
      connect_target: job.connectTarget,
      target,
      exit_code: execution?.code ?? null,
      timed_out: execution?.timedOut ?? false,
      requests: results?.requests ?? null,
      duration_ms: Date.now() - startedAt,
      error: error ?? null,
      stderr: redactText(execution?.stderr ?? '').slice(-20000),
      stdout: redactText(execution?.stdout ?? '').slice(-4000),
    }).catch(() => undefined);
    await rm(staging, { recursive: true, force: true }).catch(() => undefined);
  }
  if (error) throw new Error(error);
  return {
    findings: results!.findings ?? [],
    reason: `${results!.reason ?? 'DAST 完成'}（容器 worker：${config.security.sandbox.image}）`,
  };
}
