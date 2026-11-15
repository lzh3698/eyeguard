import path from 'node:path';
import type {
  ActionTrace,
  ApiRequestRecord,
  CheckResult,
  CliExecRecord,
  CompiledCheck,
  Config,
  SceneConfig,
  SceneResult,
} from '../types.js';
import { compileScene } from '../checks/compiler.js';
import { evaluateSceneVerdict } from '../verdict/engine.js';
import { ensureDir, nowIso, safeSegment } from '../util.js';
import { describeApiRequest, executeApiRequest, type ApiRequestOutcome } from './api.js';
import {
  createCliHelpers,
  describeCliExec,
  executeCliCommand,
  hashWatchFiles,
} from './cli.js';
import { evaluateAdapterExpr, getPath, matchesSchema, p95 } from './evaluate.js';

function baseCheck(check: CompiledCheck): CheckResult {
  return {
    id: check.id,
    source: check.source,
    type: check.type,
    kind: check.kind,
    description: check.description,
    status: 'pass',
    expr: check.expr,
  };
}

function notApplicable(check: CompiledCheck, reason: string): CheckResult {
  return { ...baseCheck(check), status: 'not_applicable', detail: reason };
}

function buildApiContext(
  latest: ApiRequestOutcome | undefined,
  requests: ApiRequestRecord[],
): Record<string, unknown> {
  const headers = latest?.headers ?? {};
  const list = requests.map((record) => ({
    name: record.name,
    method: record.method,
    url: record.url,
    status: record.status ?? null,
    latencyMs: record.latencyMs,
    ok: record.ok,
    error: record.error ?? null,
  }));
  return {
    status: latest?.status,
    headers,
    body: latest?.body,
    text: latest?.text ?? '',
    latencyMs: latest?.latencyMs ?? 0,
    requests: list,
    header: (name: string): string | undefined => {
      const key = name.toLowerCase();
      for (const [headerName, value] of Object.entries(headers)) {
        if (headerName.toLowerCase() === key) return value;
      }
      return undefined;
    },
    request: (name: string): unknown => {
      for (let index = list.length - 1; index >= 0; index -= 1) {
        const item = list[index];
        if (item && item.name === name) return item;
      }
      return null;
    },
    get: getPath,
    matchesSchema,
    p95,
    latencyP95: (): number => p95(requests.map((record) => record.latencyMs)),
    allRequestsOk: (): boolean => requests.length > 0 && requests.every((record) => record.ok),
  };
}

function buildCliContext(
  config: Config,
  executions: CliExecRecord[],
  lastStdout: string,
  lastStderr: string,
): Record<string, unknown> {
  const last = executions[executions.length - 1];
  return {
    exitCode: last?.exitCode ?? null,
    stdout: lastStdout,
    stderr: lastStderr,
    durationMs: last?.durationMs ?? 0,
    executions: executions.map((record) => ({
      name: record.name,
      command: record.command,
      exitCode: record.exitCode,
      durationMs: record.durationMs,
      changedFiles: record.changedFiles,
      error: record.error ?? null,
    })),
    lastExec: last
      ? {
        name: last.name,
        command: last.command,
        exitCode: last.exitCode,
        durationMs: last.durationMs,
        changedFiles: last.changedFiles,
      }
      : null,
    ...createCliHelpers(config, executions),
    p95,
    get: getPath,
  };
}

function evaluateCheck(
  type: Config['type'],
  check: CompiledCheck,
  apiContext: Record<string, unknown>,
  cliContext: Record<string, unknown>,
): CheckResult {
  const result = baseCheck(check);
  if (check.type === 'uncompiled') {
    return { ...result, status: 'uncompiled', detail: check.reason ?? '无法编译' };
  }
  if (check.type === 'subjective') {
    return { ...result, status: 'manual', detail: '主观项，仅列入人工复核，不参与自动结论' };
  }
  if (check.type === 'vision') {
    return notApplicable(check, `${type} 适配器不采集截图，视觉检查不适用`);
  }
  if (check.type === 'probe') {
    return notApplicable(check, `需要页面或引擎探针，${type} 适配器不适用`);
  }
  if (check.kind === 'console_errors_absent') {
    return notApplicable(check, `${type} 适配器不采集控制台错误`);
  }
  if (check.kind === 'no_network_failures') {
    return notApplicable(check, `${type} 适配器不采集浏览器网络；请用 request 状态断言`);
  }
  if (check.expr) {
    const context = type === 'api' ? apiContext : cliContext;
    const evaluation = evaluateAdapterExpr(check.expr, context);
    return {
      ...result,
      status: evaluation.ok ? 'pass' : 'fail',
      detail: evaluation.detail,
    };
  }
  return { ...result, status: 'unknown', detail: '该检查项没有可执行的表达式' };
}

export async function runAdapterScene(
  config: Config,
  scene: SceneConfig,
  runDir: string,
): Promise<SceneResult> {
  const sceneDir = path.join(runDir, 'scenes', safeSegment(scene.name));
  await ensureDir(sceneDir);
  const startedAt = nowIso();
  const start = Date.now();
  const actions: ActionTrace[] = [];
  const requests: ApiRequestRecord[] = [];
  const executions: CliExecRecord[] = [];
  let latestApi: ApiRequestOutcome | undefined;
  let lastStdout = '';
  let lastStderr = '';
  let sceneError: string | undefined;
  let beforeFiles = config.type === 'cli' ? await hashWatchFiles(config) : new Map<string, string>();

  for (let index = 0; index < scene.actions.length; index += 1) {
    const action = scene.actions[index]!;
    const actionStart = Date.now();
    if (action.kind === 'wait') {
      await new Promise((resolve) => setTimeout(resolve, action.ms));
      actions.push({
        index: index + 1,
        action: `wait ${action.ms}ms`,
        ok: true,
        durationMs: Date.now() - actionStart,
      });
      continue;
    }
    if (config.type === 'api' && action.kind === 'request') {
      try {
        const outcome = await executeApiRequest(config, action, {
          sceneName: scene.name,
          sceneDir,
          runDir,
          index: index + 1,
        });
        requests.push(outcome.record);
        latestApi = outcome;
        actions.push({
          index: index + 1,
          action: describeApiRequest(action),
          ok: !outcome.error,
          durationMs: Date.now() - actionStart,
          ...(outcome.error ? { error: outcome.error } : {}),
        });
        if (outcome.error) {
          sceneError = `动作 ${index + 1}（${describeApiRequest(action)}）失败：${outcome.error}`;
          break;
        }
      } catch (error) {
        const message = (error as Error).message ?? String(error);
        actions.push({
          index: index + 1,
          action: describeApiRequest(action),
          ok: false,
          durationMs: Date.now() - actionStart,
          error: message,
        });
        sceneError = `动作 ${index + 1}（${describeApiRequest(action)}）失败：${message}`;
        break;
      }
      continue;
    }
    if (config.type === 'cli' && action.kind === 'exec') {
      try {
        const { outcome, afterFiles } = await executeCliCommand(config, action, {
          sceneName: scene.name,
          sceneDir,
          runDir,
          index: index + 1,
          beforeFiles,
        });
        beforeFiles = afterFiles;
        executions.push(outcome.record);
        lastStdout = outcome.stdout;
        lastStderr = outcome.stderr;
        actions.push({
          index: index + 1,
          action: describeCliExec(action),
          ok: !outcome.record.error,
          durationMs: Date.now() - actionStart,
          ...(outcome.record.error ? { error: outcome.record.error } : {}),
        });
        if (outcome.record.error) {
          sceneError = `动作 ${index + 1}（${describeCliExec(action)}）失败：${outcome.record.error}`;
          break;
        }
      } catch (error) {
        const message = (error as Error).message ?? String(error);
        actions.push({
          index: index + 1,
          action: describeCliExec(action),
          ok: false,
          durationMs: Date.now() - actionStart,
          error: message,
        });
        sceneError = `动作 ${index + 1}（${describeCliExec(action)}）失败：${message}`;
        break;
      }
      continue;
    }
    actions.push({
      index: index + 1,
      action: `不支持的动作：${action.kind}`,
      ok: false,
      durationMs: Date.now() - actionStart,
      error: '动作与当前适配器不匹配',
    });
    sceneError = `动作 ${index + 1} 与 ${config.type} 适配器不匹配`;
    break;
  }

  const compiled = compileScene(scene);
  const checks: CheckResult[] = [];
  if (sceneError) {
    for (const check of compiled) {
      checks.push({
        ...baseCheck(check),
        status: check.type === 'uncompiled' ? 'uncompiled' : 'not_run',
        detail: check.type === 'uncompiled'
          ? (check.reason ?? '无法编译')
          : '场景执行失败，检查项未执行',
      });
    }
  } else {
    const apiContext = buildApiContext(latestApi, requests);
    const cliContext = buildCliContext(config, executions, lastStdout, lastStderr);
    for (const check of compiled) {
      checks.push(evaluateCheck(config.type, check, apiContext, cliContext));
    }
  }

  const verdict = evaluateSceneVerdict({
    checks,
    capture: { consoleErrors: [], pageErrors: [], networkFailures: [], warnings: [] },
    diff: {
      status: 'not_applicable',
      threshold: config.diff.pixelThreshold,
      message: `${config.type} 适配器不采集截图`,
    },
    baseline: {
      status: 'not_applicable',
      message: `${config.type} 适配器不使用截图基线`,
    },
    error: sceneError,
    gate: config.gate,
    consoleErrorsEnabled: false,
    networkFailuresEnabled: false,
  });

  return {
    name: scene.name,
    verdict: verdict.verdict,
    reasons: verdict.reasons,
    startedAt,
    durationMs: Date.now() - start,
    actions,
    checks,
    capture: { consoleErrors: [], pageErrors: [], networkFailures: [], warnings: [] },
    diff: {
      status: 'not_applicable',
      threshold: config.diff.pixelThreshold,
      message: `${config.type} 适配器不采集截图`,
    },
    baseline: {
      status: 'not_applicable',
      message: `${config.type} 适配器不使用截图基线`,
    },
    screenshots: [],
    ...(requests.length > 0 ? { requests } : {}),
    ...(executions.length > 0 ? { executions } : {}),
    error: sceneError,
  };
}
