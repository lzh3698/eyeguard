import path from 'node:path';
import type {
  ActionTrace,
  ApiRequestRecord,
  CheckResult,
  CliExecRecord,
  CompiledCheck,
  Config,
  DesktopLogInfo,
  EmbeddedFrameRecord,
  EmbeddedHilRecord,
  EmbeddedResult,
  EmbeddedTimingStats,
  LibraryRunRecord,
  MetamorphicTemplateConfig,
  PerfLoadRecord,
  SceneConfig,
  SceneResult,
} from '../types.js';
import { runMetamorphicTemplate, type MetamorphicTemplateRun } from './metamorphic.js';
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
import { describeLibraryRun, executeLibraryRun } from './library.js';
import { comparePerfBaseline, readPerfBaseline } from '../baseline/perf.js';
import { describePerfLoad, runPerfLoad } from './perf.js';
import {
  computeEmbeddedTiming,
  createEmbeddedSession,
  describeEmbeddedFrame,
  describeEmbeddedHilAction,
  executeEmbeddedFrame,
  executeEmbeddedHilFirmware,
  executeEmbeddedHilPower,
  readEmbeddedLogs,
  writeEmbeddedResult,
  type EmbeddedSession,
} from './embedded.js';
import { evaluateAdapterExpr, getPath, matchesSchema, p95 } from './evaluate.js'; import { buildEmbeddedOracle } from '../oracles/domain.js';
import { describeTemplateChecks, evaluateTemplates } from '../templates/evaluate.js';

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

function actionCheck(
  id: string,
  type: 'deterministic' | 'protocol' | 'metric',
  description: string,
  ok: boolean,
  detail: string,
): CheckResult {
  return {
    id,
    source: 'action',
    type,
    kind: 'expr',
    description,
    status: ok ? 'pass' : 'fail',
    detail,
    evaluated: true,
  };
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

function buildLibraryContext(runs: LibraryRunRecord[]): Record<string, unknown> {
  const last = runs[runs.length - 1];
  return {
    exitCode: last?.exitCode ?? null,
    stdout: last?.stdoutPreview ?? '',
    stderr: last?.stderrPreview ?? '',
    durationMs: last?.durationMs ?? 0,
    report: last?.report,
    reportError: last?.reportError ?? null,
    runs: runs.map((record) => ({
      name: record.name,
      command: record.command,
      exitCode: record.exitCode,
      durationMs: record.durationMs,
      report: record.report,
      reportError: record.reportError ?? null,
      error: record.error ?? null,
    })),
    lastRun: last
      ? {
        name: last.name,
        command: last.command,
        exitCode: last.exitCode,
        durationMs: last.durationMs,
        report: last.report,
        reportError: last.reportError ?? null,
      }
      : null,
    run: (name: string): unknown => {
      for (let index = runs.length - 1; index >= 0; index -= 1) {
        const item = runs[index];
        if (item && item.name === name) return item;
      }
      return null;
    },
    p95,
    get: getPath,
  };
}

function buildPerfContext(loads: PerfLoadRecord[]): Record<string, unknown> {
  const last = loads[loads.length - 1];
  return {
    total: last?.total ?? 0,
    success: last?.success ?? 0,
    failure: last?.failure ?? 0,
    errorRate: last?.errorRate ?? 0,
    rps: last?.rps ?? 0,
    transport: last?.transport ?? 'http',
    replyBytes: last?.replyBytes ?? 0,
    minMs: last?.minMs ?? 0,
    avgMs: last?.avgMs ?? 0,
    p50Ms: last?.p50Ms ?? 0,
    p95Ms: last?.p95Ms ?? 0,
    p99Ms: last?.p99Ms ?? 0,
    maxMs: last?.maxMs ?? 0,
    windows: last?.windows ?? [],
    metrics: last?.metrics,
    metricError: last?.metricError ?? null,
    loads: loads.map((record) => ({
      name: record.name,
      url: record.url,
      method: record.method,
      transport: record.transport,
      total: record.total,
      success: record.success,
      failure: record.failure,
      errorRate: record.errorRate,
      rps: record.rps,
      p50Ms: record.p50Ms,
      p95Ms: record.p95Ms,
      p99Ms: record.p99Ms,
      maxMs: record.maxMs,
      metricError: record.metricError ?? null,
    })),
    lastLoad: last
      ? {
        name: last.name,
        transport: last.transport,
        total: last.total,
        success: last.success,
        failure: last.failure,
        errorRate: last.errorRate,
        rps: last.rps,
        p95Ms: last.p95Ms,
        metrics: last.metrics,
      }
      : null,
    load: (name: string): unknown => {
      for (let index = loads.length - 1; index >= 0; index -= 1) {
        const item = loads[index];
        if (item && item.name === name) return item;
      }
      return null;
    },
    windowP95Max: (): number => Math.max(0, ...(last?.windows.map((item) => item.p95Ms) ?? [])),
    windowP95Last: (): number => last?.windows[last.windows.length - 1]?.p95Ms ?? 0,
    windowFailureTotal: (): number => (last?.windows.reduce((sum, item) => sum + item.failures, 0) ?? 0),
    p95,
    get: getPath,
  };
}

function buildEmbeddedContext(
  config: Config,
  frames: EmbeddedFrameRecord[],
  logs: DesktopLogInfo[],
  hilActions: EmbeddedHilRecord[],
  timing: EmbeddedTimingStats,
): Record<string, unknown> {
  const last = frames[frames.length - 1];
  const logText = logs.map((log) => log.text).filter((text) => text !== '').join('\n');
  return {
    mode: config.embedded.mode,
    frames,
    embeddedOracle: buildEmbeddedOracle({ mode: config.embedded.mode, frames, timing, hilActions, logs, logText }),
    sent: last?.sent ?? '',
    response: last?.response ?? '',
    status: last?.status ?? null,
    rttMs: last?.rttMs ?? 0,
    framesOk: frames.filter((frame) => frame.status === 'ok').length,
    framesFailed: frames.filter((frame) => frame.status !== 'ok').length,
    minRttMs: timing.minRttMs,
    p50RttMs: timing.p50RttMs,
    p95RttMs: timing.p95RttMs,
    maxRttMs: timing.maxRttMs,
    jitterMs: timing.jitterMs,
    timing,
    hilActions,
    hilOk: hilActions.filter((action) => action.status === 'ok').length,
    hilFailed: hilActions.filter((action) => action.status !== 'ok').length,
    hil: (name: string): unknown => {
      for (let index = hilActions.length - 1; index >= 0; index -= 1) {
        const item = hilActions[index];
        if (item && item.name === name) return item;
      }
      return null;
    },
    logs, logText,
    frame: (name: string): unknown => {
      for (let index = frames.length - 1; index >= 0; index -= 1) {
        const item = frames[index];
        if (item && item.name === name) return item;
      }
      return null;
    },
    p95,
    get: getPath,
  };
}

function evaluateCheck(
  type: Config['type'],
  check: CompiledCheck,
  apiContext: Record<string, unknown>,
  cliContext: Record<string, unknown>,
  libraryContext: Record<string, unknown>,
  perfContext: Record<string, unknown>,
  embeddedContext: Record<string, unknown>,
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
    let context: Record<string, unknown>;
    if (type === 'api') context = apiContext;
    else if (type === 'library') context = libraryContext;
    else if (type === 'perf') context = perfContext;
    else if (type === 'embedded') context = embeddedContext;
    else context = cliContext;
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
  const apiOutcomes: ApiRequestOutcome[] = [];
  const executions: CliExecRecord[] = [];
  const libraryRuns: LibraryRunRecord[] = [];
  const perfLoads: PerfLoadRecord[] = [];
  const embeddedFrames: EmbeddedFrameRecord[] = [];
  const embeddedHilActions: EmbeddedHilRecord[] = [];
  let embeddedSession: EmbeddedSession | null = null;
  let embeddedLogs: DesktopLogInfo[] = [];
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
        apiOutcomes.push(outcome);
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
    if (config.type === 'library' && action.kind === 'library_run') {
      try {
        const outcome = await executeLibraryRun(config, action, {
          sceneName: scene.name,
          sceneDir,
          runDir,
          index: index + 1,
        });
        libraryRuns.push(outcome.record);
        actions.push({
          index: index + 1,
          action: describeLibraryRun(action),
          ok: !outcome.record.error,
          durationMs: Date.now() - actionStart,
          ...(outcome.record.error ? { error: outcome.record.error } : {}),
        });
        if (outcome.record.error) {
          sceneError = `动作 ${index + 1}（${describeLibraryRun(action)}）失败：${outcome.record.error}`;
          break;
        }
      } catch (error) {
        const message = (error as Error).message ?? String(error);
        actions.push({
          index: index + 1,
          action: describeLibraryRun(action),
          ok: false,
          durationMs: Date.now() - actionStart,
          error: message,
        });
        sceneError = `动作 ${index + 1}（${describeLibraryRun(action)}）失败：${message}`;
        break;
      }
      continue;
    }
    if (config.type === 'perf' && action.kind === 'load') {
      const actionLabel = describePerfLoad(action, config.perf.transport, {
        message: config.perf.transport === 'mqtt'
          ? config.perf.mqtt?.message
          : config.perf.websocket.message,
        expectReply: config.perf.websocket.expectReply,
      });
      try {
        const outcome = await runPerfLoad(config, action, {
          sceneName: scene.name,
          sceneDir,
          runDir,
          index: index + 1,
        });
        perfLoads.push(outcome.record);
        actions.push({
          index: index + 1,
          action: actionLabel,
          ok: !outcome.record.error,
          durationMs: Date.now() - actionStart,
          ...(outcome.record.error ? { error: outcome.record.error } : {}),
        });
        if (outcome.record.error) {
          sceneError = `动作 ${index + 1}（${actionLabel}）失败：${outcome.record.error}`;
          break;
        }
      } catch (error) {
        const message = (error as Error).message ?? String(error);
        actions.push({
          index: index + 1,
          action: actionLabel,
          ok: false,
          durationMs: Date.now() - actionStart,
          error: message,
        });
        sceneError = `动作 ${index + 1}（${actionLabel}）失败：${message}`;
        break;
      }
      continue;
    }
    if (config.type === 'embedded' && action.kind === 'frame') {
      if (config.embedded.mode === 'log') {
        const message = 'embedded.mode=log 不建立协议连接，不能使用 frame 动作';
        actions.push({
          index: index + 1,
          action: describeEmbeddedFrame(action),
          ok: false,
          durationMs: Date.now() - actionStart,
          error: message,
        });
        sceneError = `动作 ${index + 1} 与 embedded.log 模式不匹配：${message}`;
        break;
      }
      try {
        embeddedSession ??= createEmbeddedSession(config);
        const record = await executeEmbeddedFrame(config, action, embeddedSession, {
          sceneName: scene.name,
          sceneDir,
          runDir,
          index: index + 1,
        });
        embeddedFrames.push(record);
        actions.push({
          index: index + 1,
          action: describeEmbeddedFrame(action),
          ok: record.status === 'ok',
          durationMs: Date.now() - actionStart,
          ...(record.error ? { error: record.error } : {}),
        });
      } catch (error) {
        const message = (error as Error).message ?? String(error);
        actions.push({
          index: index + 1,
          action: describeEmbeddedFrame(action),
          ok: false,
          durationMs: Date.now() - actionStart,
          error: message,
        });
        sceneError = `动作 ${index + 1}（${describeEmbeddedFrame(action)}）失败：${message}`;
        break;
      }
      continue;
    }
    if (
      config.type === 'embedded'
      && (action.kind === 'hil_power' || action.kind === 'hil_firmware')
    ) {
      const label = describeEmbeddedHilAction(action);
      if (config.embedded.mode !== 'hil') {
        const message = 'hil_power / hil_firmware 动作只在 embedded.mode=hil 下可用';
        actions.push({
          index: index + 1,
          action: label,
          ok: false,
          durationMs: Date.now() - actionStart,
          error: message,
        });
        sceneError = `动作 ${index + 1} 与 ${config.embedded.mode} 模式不匹配：${message}`;
        break;
      }
      try {
        embeddedSession?.close();
        embeddedSession = null;
        const options = {
          sceneName: scene.name,
          sceneDir,
          runDir,
          index: index + 1,
        };
        const outcome = action.kind === 'hil_power'
          ? await executeEmbeddedHilPower(config, action, options)
          : await executeEmbeddedHilFirmware(config, action, options);
        embeddedHilActions.push(outcome.record);
        if (outcome.frame) embeddedFrames.push(outcome.frame);
        if (outcome.session) embeddedSession = outcome.session;
        actions.push({
          index: index + 1,
          action: label,
          ok: outcome.record.status === 'ok',
          durationMs: Date.now() - actionStart,
          ...(outcome.record.error ? { error: outcome.record.error } : {}),
        });
        if (outcome.record.status === 'error') {
          sceneError = `动作 ${index + 1}（${label}）HIL 控制失败：${outcome.record.error ?? '未知错误'}`;
          break;
        }
      } catch (error) {
        const message = (error as Error).message ?? String(error);
        actions.push({
          index: index + 1,
          action: label,
          ok: false,
          durationMs: Date.now() - actionStart,
          error: message,
        });
        sceneError = `动作 ${index + 1}（${label}）失败：${message}`;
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

  embeddedSession?.close();
  if (config.type === 'embedded') {
    embeddedLogs = await readEmbeddedLogs(config);
  }
  const embeddedResult = config.type === 'embedded'
    ? await writeEmbeddedResult(
      config,
      scene.name,
      embeddedFrames,
      embeddedLogs,
      sceneDir,
      runDir,
      embeddedHilActions,
    )
    : undefined;

  const compiled = compileScene(scene);
  const checks: CheckResult[] = [];
  const templates = scene.templates ?? [];
  const templateType: 'api' | 'cli' = config.type === 'cli' ? 'cli' : 'api';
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
    if (templates.length > 0) {
      checks.push(...describeTemplateChecks(templates, templateType));
    }
  } else {
    const apiContext = buildApiContext(latestApi, requests);
    const cliContext = buildCliContext(config, executions, lastStdout, lastStderr);
    const libraryContext = buildLibraryContext(libraryRuns);
    const perfContext = buildPerfContext(perfLoads);
    const embeddedContext = buildEmbeddedContext(
      config,
      embeddedFrames,
      embeddedLogs,
      embeddedHilActions,
      computeEmbeddedTiming(embeddedFrames),
    );
    for (const check of compiled) {
      checks.push(evaluateCheck(
        config.type,
        check,
        apiContext,
        cliContext,
        libraryContext,
        perfContext,
        embeddedContext,
      ));
    }
    if (config.type === 'library') {
      for (const record of libraryRuns) {
        const exitOk = record.error === undefined && record.exitCode === 0;
        checks.push(actionCheck(
          `auto-library-${record.index}-exit`,
          'deterministic',
          `库运行「${record.name}」退出码为 0`,
          exitOk,
          record.error ?? `exitCode=${record.exitCode ?? 'null'}，耗时 ${record.durationMs}ms`,
        ));
        if (record.reportError) {
          checks.push(actionCheck(
            `auto-library-${record.index}-report`,
            'protocol',
            `库运行「${record.name}」测试报告可解析`,
            false,
            record.reportError,
          ));
        } else if (record.report !== undefined) {
          checks.push(actionCheck(
            `auto-library-${record.index}-report`,
            'protocol',
            `库运行「${record.name}」测试报告可解析`,
            true,
            '已读取并解析 JSON 报告',
          ));
        }
      }
    }
    if (config.type === 'perf') {
      for (const record of perfLoads) {
        const firstError = record.samples?.find((sample) => sample.error !== undefined)?.error;
        checks.push(actionCheck(
          `auto-perf-${record.index}-alive`,
          'metric',
          `压测「${record.name}」至少有一个成功请求`,
          record.total > 0 && record.success > 0,
          `total=${record.total}，success=${record.success}，failure=${record.failure}`
            + (firstError ? `，首个错误：${firstError}` : ''),
        ));
      }
    }
    if (
      config.type === 'embedded'
      && (config.embedded.mode === 'simulation' || config.embedded.mode === 'hil')
    ) {
      for (const frame of embeddedFrames) {
        const hasExpectation = frame.expectation !== undefined || frame.expectWithinMs !== undefined;
        checks.push(actionCheck(
          `auto-embedded-${frame.index}-frame`,
          'protocol',
          hasExpectation
            ? `帧 #${frame.index}「${frame.name}」符合协议与时限预期`
            : `帧 #${frame.index}「${frame.name}」收到响应`,
          frame.status === 'ok',
          frame.error
            ?? `status=${frame.status}，rtt=${frame.rttMs ?? '-'}ms`,
        ));
      }
      if (config.embedded.mode === 'hil') {
        for (const action of embeddedHilActions) {
          checks.push(actionCheck(
            `auto-embedded-hil-${action.index}-${action.name}`,
            'protocol',
            `HIL ${action.kind === 'power' ? '掉电' : '固件'}「${action.name}」执行成功`,
            action.status === 'ok',
            action.error
              ?? `status=${action.status}，http=${action.httpStatus ?? '-'}，${action.durationMs}ms`,
          ));
        }
        checks.push(actionCheck(
          'auto-embedded-hil-actions',
          'protocol',
          'HIL 场景至少执行一次掉电或固件控制',
          embeddedHilActions.length > 0,
          `hil_actions=${embeddedHilActions.length}`,
        ));
        checks.push(actionCheck(
          'auto-embedded-hil-evidence',
          'protocol',
          'HIL 控制后至少有一个成功的设备验证帧',
          embeddedHilActions.some((action) => action.frame?.status === 'ok'),
          `verified_frames=${embeddedHilActions.filter((action) => action.frame?.status === 'ok').length}`,
        ));
        const timing = computeEmbeddedTiming(embeddedFrames);
        checks.push(actionCheck(
          'auto-embedded-timing',
          'protocol',
          'HIL 帧往返时序可统计',
          timing.count > 0,
          `count=${timing.count}，min=${timing.minRttMs}ms，p50=${timing.p50RttMs}ms，p95=${timing.p95RttMs}ms，max=${timing.maxRttMs}ms，jitter=${timing.jitterMs}ms`,
        ));
      }
    }
    if (templates.length > 0) {
      const metamorphicRuns: MetamorphicTemplateRun[] = [];
      if (config.type === 'api') {
        let replayIndex = scene.actions.length;
        let replayOrdinal = 0;
        for (const [templateOffset, template] of templates.entries()) {
          if (template.kind !== 'metamorphic') continue;
          const templateIndex = templateOffset + 1;
          try {
            const executed = await runMetamorphicTemplate(config, template, {
              sceneName: scene.name,
              sceneDir,
              runDir,
              startIndex: replayIndex,
            });
            replayIndex += executed.steps.length;
            for (const step of executed.steps) {
              replayOrdinal += 1;
              requests.push(step.outcome.record);
              actions.push({
                index: scene.actions.length + replayOrdinal,
                action: `变形 tpl-${templateIndex}：${step.label} ${step.outcome.record.method} ${step.outcome.record.url}`,
                ok: !step.outcome.error,
                durationMs: step.outcome.latencyMs,
                ...(step.outcome.error ? { error: step.outcome.error } : {}),
              });
            }
            metamorphicRuns.push({ ...executed.run, templateIndex });
          } catch (error) {
            metamorphicRuns.push({
              templateIndex,
              relations: (template as MetamorphicTemplateConfig).relations.map((relation, relationOffset) => ({
                relationIndex: relationOffset + 1,
                type: relation.type,
                relation,
                error: `变形关系执行异常：${(error as Error).message ?? String(error)}`,
                branches: [],
              })),
            });
          }
        }
      }
      try {
        checks.push(...await evaluateTemplates(templates, {
          type: templateType,
          configDir: config.configDir,
          requests: apiOutcomes,
          executions,
          metamorphic: metamorphicRuns,
        }));
      } catch (error) {
        checks.push({
          id: 'tpl-error',
          source: 'template',
          type: 'deterministic',
          kind: 'invariant',
          description: '模板断言评估异常',
          status: 'unknown',
          detail: `模板评估异常：${(error as Error).message ?? String(error)}`,
        });
      }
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

  let finalVerdict = verdict.verdict;
  const reasons = [...verdict.reasons];
  const downgrade = (): void => {
    if (finalVerdict !== 'blocked') finalVerdict = 'needs_review';
  };
  if (config.type === 'perf' && perfLoads.length > 0) {
    if (!config.perf.isolated) {
      reasons.push('压测未标记 perf.isolated=true，三态门禁最高只能到需复核');
      downgrade();
    }
    const metricError = perfLoads.find((record) => record.metricError !== undefined)?.metricError;
    if (metricError) {
      reasons.push(`压测指标端点读取失败，性能趋势缺乏证据：${metricError}`);
      downgrade();
    }
    if (config.perf.baseline.enabled) {
      for (const record of perfLoads) {
        try {
          const entry = await readPerfBaseline(config, scene.name, record.name);
          const comparison = comparePerfBaseline(config, scene.name, record, entry);
          record.baseline = comparison;
          if (comparison.status === 'missing') {
            reasons.push(
              `压测「${record.name}」缺少已批准的性能基线，结论最高只能到需复核；审批命令：eyeguard approve-perf <run_id> ${scene.name} ${record.name}`,
            );
            downgrade();
          } else if (comparison.status === 'environment_mismatch') {
            reasons.push(
              `压测「${record.name}」性能基线环境不一致（基线 perf.isolated=${comparison.baselineIsolated}，当前 ${comparison.currentIsolated}），不能直接比较`,
            );
            downgrade();
          } else if (comparison.status === 'regressed') {
            reasons.push(
              `压测「${record.name}」性能回退：${comparison.regressions.join('；')}（容差 ${comparison.tolerancePct}%，最小增量 ${comparison.minDeltaMs}ms）`,
            );
            downgrade();
          }
        } catch (error) {
          reasons.push(
            `压测「${record.name}」性能基线读取失败：${(error as Error).message ?? String(error)}`,
          );
          downgrade();
        }
      }
    }
  }
  if (config.type === 'embedded') {
    if (config.embedded.mode === 'log') {
      reasons.push('embedded.log 模式只保留日志证据，未验证协议与帧时序，不能作为可发布结论');
      downgrade();
      const missing = embeddedLogs.filter((log) => !log.exists);
      if (missing.length > 0) {
        reasons.push(`日志文件缺失：${missing.map((log) => log.path).join('、')}`);
      }
    } else if (embeddedFrames.length === 0 && !sceneError) {
      const label = config.embedded.mode === 'hil' ? 'embedded.hil' : 'embedded.simulation';
      reasons.push(`${label} 模式没有发送任何帧，协议与时序未被验证`);
      downgrade();
    }
    if (config.embedded.mode === 'hil' && !sceneError) {
      if (embeddedHilActions.length === 0) {
        reasons.push('HIL 模式未执行掉电或固件控制，不能声明高可靠 HIL 结论');
        downgrade();
      } else if (!embeddedHilActions.some((action) => action.frame?.status === 'ok')) {
        reasons.push('HIL 控制缺少成功的设备验证帧，恢复过程未被证明');
        downgrade();
      }
    }
  }

  return {
    name: scene.name,
    verdict: finalVerdict,
    reasons,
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
    ...(libraryRuns.length > 0 ? { libraryRuns } : {}),
    ...(perfLoads.length > 0 ? { perfLoads } : {}),
    ...(embeddedResult ? { embedded: embeddedResult } : {}),
    error: sceneError,
  };
}
