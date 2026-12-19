import path from 'node:path';
import type { Browser, BrowserContext } from 'playwright';
import type {
  CheckConfig,
  CheckResult,
  Config,
  JointChannelConfig,
  JointChannelResult,
  JointExtractResult,
  JointRunResult,
  JointScenarioConfig,
  JointScenarioResult,
  ProjectType,
  SceneConfig,
  SceneResult,
  Verdict,
} from '../types.js';
import { runAdapterScene } from '../adapters/run.js';
import { evaluateAdapterValue, getPath, p95 } from '../adapters/evaluate.js';
import { adapterDeclaration } from '../adapters/registry.js';
import { startProjectServer, type ServerHandle } from '../runner/start-command.js';
import { defaultLaunchBrowser } from '../pipeline/run-runtime.js';
import { combineVerdicts } from '../verdict/engine.js';
import { ensureDir, nowIso, readJson, safeSegment, truncate } from '../util.js';

const BROWSER_TYPES: ProjectType[] = ['web', 'game2d', 'game3d'];
const TEMPLATE_PATTERN = /\{\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\}\}/g;

export interface RunJointOptions {
  config: Config;
  runId: string;
  runDir: string;
  scenarioName?: string;
  onProgress?: (message: string) => void;
  runBrowserScene: (
    config: Config,
    context: BrowserContext,
    scene: SceneConfig,
  ) => Promise<SceneResult>;
  /** 测试注入点：未提供时回落到 chromium.launch。 */
  launchBrowser?: (config: Config) => Promise<Browser>;
}

export interface RunJointOutcome {
  scenes: SceneResult[];
  joint: JointRunResult;
  fatalReasons: string[];
}

type Dict = Record<string, unknown>;

function isObject(value: unknown): value is Dict {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function emptyCapture() {
  return { consoleErrors: [], pageErrors: [], networkFailures: [], warnings: [] };
}

function blockedScene(scene: SceneConfig, error: unknown, threshold: number): SceneResult {
  const message = truncate((error as Error)?.message ?? String(error), 1000);
  return {
    name: scene.name,
    verdict: 'blocked',
    reasons: [`场景内部错误：${message}`],
    startedAt: nowIso(),
    durationMs: 0,
    actions: [],
    checks: [],
    capture: emptyCapture(),
    diff: { status: 'error', threshold, message },
    baseline: { status: 'missing', message: '场景未完成，无法确认基线' },
    screenshots: [],
    error: message,
  };
}

function formatTemplateValue(value: unknown): string {
  if (value === undefined) return '';
  if (value === null) return 'null';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') {
    return String(value);
  }
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function renderTemplates(value: unknown, variables: Record<string, unknown>): unknown {
  if (typeof value === 'string') {
    return value.replace(TEMPLATE_PATTERN, (placeholder, name: string) => {
      if (!(name in variables)) return placeholder;
      return formatTemplateValue(variables[name]);
    });
  }
  if (Array.isArray(value)) {
    return value.map((item) => renderTemplates(item, variables));
  }
  if (isObject(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, renderTemplates(item, variables)]),
    );
  }
  return value;
}

function resolveScene(scene: SceneConfig, variables: Record<string, unknown>): SceneConfig {
  return renderTemplates(scene, variables) as SceneConfig;
}

function previewValue(value: unknown): string {
  try {
    const text = typeof value === 'string' ? value : JSON.stringify(value);
    return truncate(String(text), 240);
  } catch {
    return truncate(String(value), 240);
  }
}

function sensitiveNeedles(value: unknown): string[] {
  if (value === undefined || value === null) return [];
  const needles: string[] = [];
  if (typeof value === 'string') {
    if (value !== '') needles.push(value);
  } else if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') {
    needles.push(String(value));
  } else {
    try {
      const text = JSON.stringify(value);
      if (text !== undefined && text !== '') needles.push(text);
    } catch {
      // 不可序列化的敏感值无法在文本中匹配，跳过
    }
  }
  return needles;
}

function redactSecrets(value: unknown, needles: string[]): unknown {
  if (needles.length === 0) return value;
  if (typeof value === 'string') {
    let result = value;
    for (const needle of needles) {
      if (needle !== '') result = result.split(needle).join('<已脱敏>');
    }
    return result;
  }
  if (Array.isArray(value)) return value.map((item) => redactSecrets(item, needles));
  if (isObject(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, redactSecrets(item, needles)]),
    );
  }
  return value;
}

function buildCommonContext(
  channel: JointChannelConfig,
  scenes: SceneResult[],
  variables: Record<string, unknown>,
): Dict {
  return {
    channel: { name: channel.name, type: channel.type },
    scenes: Object.fromEntries(scenes.map((scene) => [scene.name, scene])),
    variables,
    get: getPath,
    p95,
  };
}

async function readArtifact(runDir: string, relative: string): Promise<Dict | null> {
  try {
    const parsed = await readJson(path.resolve(runDir, relative));
    return isObject(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

async function buildExtractionContext(
  channel: JointChannelConfig,
  scenes: SceneResult[],
  runDir: string,
  variables: Record<string, unknown>,
): Promise<Dict> {
  const base = buildCommonContext(channel, scenes, variables);
  if (channel.type === 'api') {
    const requests: Dict[] = [];
    for (const scene of scenes) {
      for (const record of scene.requests ?? []) {
        const artifact = await readArtifact(runDir, record.artifact);
        const response = artifact?.response;
        const responseObj = isObject(response) ? response : {};
        const body = responseObj.body;
        requests.push({
          name: record.name,
          method: record.method,
          url: record.url,
          status: record.status ?? responseObj.status ?? null,
          ok: record.ok,
          latencyMs: record.latencyMs,
          headers: record.responseHeaders ?? responseObj.headers ?? {},
          body,
          text: typeof body === 'string' ? body : (body === undefined ? '' : JSON.stringify(body)),
          artifact: record.artifact,
          error: record.error ?? artifact?.error ?? null,
        });
      }
    }
    const last = requests[requests.length - 1];
    return {
      ...base,
      requests,
      lastRequest: last ?? null,
      request: (name: string): unknown => {
        for (let index = requests.length - 1; index >= 0; index -= 1) {
          if (requests[index]?.name === name) return requests[index];
        }
        return null;
      },
      body: last?.body,
      status: last?.status ?? null,
      headers: last?.headers ?? {},
      text: last?.text ?? '',
      ok: last?.ok ?? false,
    };
  }
  if (channel.type === 'cli') {
    const executions: Dict[] = [];
    for (const scene of scenes) {
      for (const record of scene.executions ?? []) {
        const artifact = await readArtifact(runDir, record.artifact);
        executions.push({
          name: record.name,
          command: record.command,
          cwd: record.cwd,
          exitCode: record.exitCode ?? artifact?.exit_code ?? null,
          durationMs: record.durationMs,
          stdout: artifact?.stdout ?? record.stdoutPreview ?? '',
          stderr: artifact?.stderr ?? record.stderrPreview ?? '',
          changedFiles: record.changedFiles,
          artifact: record.artifact,
          error: record.error ?? artifact?.error ?? null,
        });
      }
    }
    const last = executions[executions.length - 1];
    return {
      ...base,
      executions,
      lastExec: last ?? null,
      execution: (name: string): unknown => {
        for (let index = executions.length - 1; index >= 0; index -= 1) {
          if (executions[index]?.name === name) return executions[index];
        }
        return null;
      },
      stdout: last?.stdout ?? '',
      stderr: last?.stderr ?? '',
      exitCode: last?.exitCode ?? null,
      durationMs: last?.durationMs ?? 0,
    };
  }
  if (channel.type === 'library') {
    const runs = scenes.flatMap((scene) => scene.libraryRuns ?? []).map((record) => ({
      name: record.name,
      command: record.command,
      exitCode: record.exitCode,
      durationMs: record.durationMs,
      report: record.report,
      reportError: record.reportError ?? null,
      error: record.error ?? null,
      artifact: record.artifact,
    }));
    const last = runs[runs.length - 1];
    return {
      ...base,
      runs,
      lastRun: last ?? null,
      run: (name: string): unknown => {
        for (let index = runs.length - 1; index >= 0; index -= 1) {
          if (runs[index]?.name === name) return runs[index];
        }
        return null;
      },
      report: last?.report,
      reportError: last?.reportError ?? null,
      exitCode: last?.exitCode ?? null,
      stdout: last?.report === undefined ? '' : JSON.stringify(last.report),
    };
  }
  if (channel.type === 'perf') {
    const loads = scenes.flatMap((scene) => scene.perfLoads ?? []).map((record) => ({
      name: record.name,
      url: record.url,
      method: record.method,
      total: record.total,
      success: record.success,
      failure: record.failure,
      errorRate: record.errorRate,
      rps: record.rps,
      p50Ms: record.p50Ms,
      p95Ms: record.p95Ms,
      p99Ms: record.p99Ms,
      maxMs: record.maxMs,
      metrics: record.metrics,
      metricError: record.metricError ?? null,
      artifact: record.artifact,
    }));
    const last = loads[loads.length - 1];
    return {
      ...base,
      loads,
      lastLoad: last ?? null,
      load: (name: string): unknown => {
        for (let index = loads.length - 1; index >= 0; index -= 1) {
          if (loads[index]?.name === name) return loads[index];
        }
        return null;
      },
      total: last?.total ?? 0,
      success: last?.success ?? 0,
      failure: last?.failure ?? 0,
      errorRate: last?.errorRate ?? 0,
      rps: last?.rps ?? 0,
      p95Ms: last?.p95Ms ?? 0,
      metrics: last?.metrics,
    };
  }
  if (channel.type === 'embedded') {
    const frames = scenes.flatMap((scene) => scene.embedded?.frames ?? []);
    const hilActions = scenes.flatMap((scene) => scene.embedded?.hil?.actions ?? []);
    const lastFrame = frames[frames.length - 1];
    return {
      ...base,
      frames,
      lastFrame: lastFrame ?? null,
      frame: (name: string): unknown => {
        for (let index = frames.length - 1; index >= 0; index -= 1) {
          if (frames[index]?.name === name) return frames[index];
        }
        return null;
      },
      sent: lastFrame?.sent ?? '',
      response: lastFrame?.response ?? '',
      status: lastFrame?.status ?? null,
      rttMs: lastFrame?.rttMs ?? 0,
      framesOk: frames.filter((frame) => frame.status === 'ok').length,
      framesFailed: frames.filter((frame) => frame.status !== 'ok').length,
      hilActions,
      hilOk: hilActions.filter((action) => action.status === 'ok').length,
      hilFailed: hilActions.filter((action) => action.status !== 'ok').length,
    };
  }
  return base;
}

function evaluateJointCheck(
  scenarioName: string,
  check: CheckConfig,
  index: number,
  context: Dict,
): CheckResult {
  const expr = check.expr ?? '';
  const type = (check.type ?? 'deterministic') as CheckResult['type'];
  const evaluation = evaluateAdapterValue(expr, context);
  const passed = evaluation.ok && Boolean(evaluation.value);
  return {
    id: `joint-${safeSegment(scenarioName)}-${index + 1}`,
    source: 'check',
    type,
    kind: 'expr',
    description: check.description ?? expr,
    status: passed ? 'pass' : 'fail',
    detail: evaluation.ok
      ? `${passed ? '通过' : '失败'}，返回值：${previewValue(evaluation.value)}`
      : `联合检查表达式执行出错：${evaluation.error}`,
    expr,
    evaluated: true,
  };
}

function buildJointCheckContext(
  scenario: JointScenarioConfig,
  channelResults: JointChannelResult[],
  channelsActual: Record<string, Record<string, unknown>>,
  variables: Record<string, unknown>,
  sceneMap: Record<string, SceneResult>,
): Dict {
  const channels = Object.fromEntries(
    channelResults.map((channel) => [
      channel.name,
      {
        name: channel.name,
        type: channel.type,
        verdict: channel.verdict,
        reasons: channel.reasons,
        scenes: channel.sceneNames.map((name) => sceneMap[name]).filter((scene) => scene !== undefined),
        extracted: channelsActual[channel.name] ?? {},
      },
    ]),
  );
  return {
    scenario: scenario.name,
    channels,
    variables,
    channel: (name: string): unknown => channels[name] ?? null,
    scene: (channelName: string, sceneName: string): unknown => {
      const channel = channels[channelName];
      if (!isObject(channel) || !Array.isArray(channel.scenes)) return null;
      return channel.scenes.find((scene) => isObject(scene) && scene.name === sceneName) ?? null;
    },
    passed: (name: string): boolean => isObject(channels[name]) && channels[name].verdict === 'pass',
    blocked: (name: string): boolean => isObject(channels[name]) && channels[name].verdict === 'blocked',
    get: getPath,
    p95,
  };
}

async function runScenario(
  scenario: JointScenarioConfig,
  options: RunJointOptions,
  context: BrowserContext | null,
  allScenes: SceneResult[],
  secretNeedles: string[],
): Promise<{ result: JointScenarioResult; sceneMap: Record<string, SceneResult> }> {
  const startedAt = nowIso();
  const start = Date.now();
  const variables: Record<string, unknown> = {};
  const publicVariables: Record<string, unknown> = {};
  const channelResults: JointChannelResult[] = [];
  const channelsActual: Record<string, Record<string, unknown>> = {};
  const sceneMap: Record<string, SceneResult> = {};
  const scenarioSceneStart = allScenes.length;
  let extractionFailures = 0;
  let extracted = 0;

  for (const channel of scenario.channels) {
    options.onProgress?.(`联合通道：${scenario.name} / ${channel.name}（${channel.type}）`);
    const channelScenes: SceneResult[] = [];
    for (const scene of channel.scenes) {
      let resolved: SceneConfig;
      try {
        resolved = resolveScene(scene, variables);
      } catch (error) {
        const failed = blockedScene(scene, error, channel.config.diff.pixelThreshold);
        failed.jointScenario = scenario.name;
        failed.jointChannel = channel.name;
        failed.jointChannelType = channel.type;
        channelScenes.push(failed);
        sceneMap[scene.name] = failed;
        allScenes.push(failed);
        continue;
      }
      options.onProgress?.(`运行场景：${resolved.name}`);
      let result: SceneResult;
      try {
        if (BROWSER_TYPES.includes(channel.type)) {
          if (!context) throw new Error('浏览器上下文未初始化');
          result = await options.runBrowserScene(channel.config, context, resolved);
        } else {
          result = await runAdapterScene(channel.config, resolved, options.runDir);
        }
      } catch (error) {
        result = blockedScene(resolved, error, channel.config.diff.pixelThreshold);
      }
      result.jointScenario = scenario.name;
      result.jointChannel = channel.name;
      result.jointChannelType = channel.type;
      channelScenes.push(result);
      sceneMap[resolved.name] = result;
      allScenes.push(result);
      options.onProgress?.(`场景 ${resolved.name}：${result.verdict}`);
    }

    const contextData = await buildExtractionContext(channel, channelScenes, options.runDir, variables);
    const extracts: JointExtractResult[] = [];
    const channelActual: Record<string, unknown> = {};
    const extractionErrors: string[] = [];
    for (const extract of channel.extracts) {
      const evaluation = evaluateAdapterValue(extract.expr, contextData);
      if (!evaluation.ok) {
        extractionFailures += 1;
        extractionErrors.push(`${extract.name}: ${evaluation.error ?? '表达式执行失败'}`);
        extracts.push({
          name: extract.name,
          expr: extract.expr,
          sensitive: extract.sensitive,
          status: 'error',
          error: evaluation.error ?? '表达式执行失败',
        });
        continue;
      }
      extracted += 1;
      variables[extract.name] = evaluation.value;
      channelActual[extract.name] = evaluation.value;
      if (extract.sensitive) secretNeedles.push(...sensitiveNeedles(evaluation.value));
      const publicValue = extract.sensitive ? '<已脱敏>' : evaluation.value;
      publicVariables[extract.name] = publicValue;
      extracts.push({
        name: extract.name,
        expr: extract.expr,
        sensitive: extract.sensitive,
        status: 'ok',
        value: publicValue,
        valueLength: typeof evaluation.value === 'string' ? evaluation.value.length : undefined,
      });
    }
    channelsActual[channel.name] = channelActual;

    const channelVerdict = combineVerdicts(
      channelScenes.map((scene) => scene.verdict),
      extractionErrors.map((error) => `变量提取失败：${error}`),
    );
    const channelReasons = [
      ...channelScenes.flatMap((scene) => scene.reasons.map((reason) => `[${scene.name}] ${reason}`)),
      ...extractionErrors.map((error) => `变量提取失败：${error}`),
    ];
    channelResults.push({
      name: channel.name,
      type: channel.type,
      adapter: adapterDeclaration(channel.type),
      verdict: channelVerdict,
      reasons: channelReasons,
      sceneNames: channelScenes.map((scene) => scene.name),
      extracts,
    });
    options.onProgress?.(`联合通道 ${channel.name}：${channelVerdict}`);
  }

  const checkContext = buildJointCheckContext(
    scenario,
    channelResults,
    channelsActual,
    variables,
    sceneMap,
  );
  const checks = scenario.checks.map((check, index) =>
    evaluateJointCheck(scenario.name, check, index, checkContext));
  const failedChecks = checks.filter((check) => check.status === 'fail');
  const extractionErrors = channelResults.flatMap((channel) =>
    channel.reasons.filter((reason) => reason.startsWith('变量提取失败：')));
  const fatalReasons = [
    ...extractionErrors,
    ...failedChecks.map((check) => `联合检查「${check.description}」失败：${check.detail ?? ''}`),
  ];
  const verdict = combineVerdicts(
    channelResults.map((channel) => channel.verdict),
    fatalReasons,
  );
  const reasons = [
    ...channelResults
      .filter((channel) => channel.verdict !== 'pass')
      .flatMap((channel) => channel.reasons.map((reason) => `[通道 ${channel.name}] ${reason}`)),
    ...failedChecks.map((check) => `联合检查「${check.description}」失败：${check.detail ?? ''}`),
  ];

  let publicChannels = channelResults;
  let publicChecks = checks;
  let publicReasons = reasons;
  if (secretNeedles.length > 0) {
    for (let index = scenarioSceneStart; index < allScenes.length; index += 1) {
      const scene = allScenes[index];
      if (!scene) continue;
      const sanitized = redactSecrets(scene, secretNeedles) as SceneResult;
      allScenes[index] = sanitized;
      sceneMap[sanitized.name] = sanitized;
    }
    publicChannels = redactSecrets(channelResults, secretNeedles) as JointChannelResult[];
    publicChecks = redactSecrets(checks, secretNeedles) as CheckResult[];
    publicReasons = redactSecrets(reasons, secretNeedles) as string[];
  }

  return {
    result: {
      name: scenario.name,
      verdict,
      reasons: publicReasons,
      startedAt,
      durationMs: Date.now() - start,
      channels: publicChannels,
      checks: publicChecks,
      variables: publicVariables,
    },
    sceneMap,
  };
}

export async function runJointScenarios(options: RunJointOptions): Promise<RunJointOutcome> {
  const { config, runDir } = options;
  const selected = options.scenarioName
    ? config.joint.scenarios.filter((scenario) => scenario.name === options.scenarioName)
    : config.joint.scenarios;
  const joint: JointRunResult = {
    schema: 'eyeguard.joint/1',
    scenarios: [],
    variables: {},
    extracted: 0,
    extractionFailures: 0,
  };
  const scenes: SceneResult[] = [];
  const fatalReasons: string[] = [];
  const secretNeedles: string[] = [];
  if (selected.length === 0) {
    fatalReasons.push(`找不到联合场景：${options.scenarioName ?? '（未配置）'}`);
    return { scenes, joint, fatalReasons };
  }

  await ensureDir(runDir);
  let server: ServerHandle | null = null;
  let browser: Browser | null = null;
  let context: BrowserContext | null = null;
  try {
    if (config.startCommand) {
      options.onProgress?.(`启动项目：${config.startCommand}`);
      server = await startProjectServer(config, runDir);
    }
    const needsBrowser = selected.some((scenario) =>
      scenario.channels.some((channel) => BROWSER_TYPES.includes(channel.type)));
    if (needsBrowser) {
      options.onProgress?.(`启动浏览器：${config.browser}`);
      browser = await (options.launchBrowser ?? defaultLaunchBrowser)(config);
      const viewport = {
        width: config.viewport.width - (config.viewport.width % 2),
        height: config.viewport.height - (config.viewport.height % 2),
      };
      context = await browser.newContext({
        viewport,
        deviceScaleFactor: 1,
        reducedMotion: 'reduce',
        locale: 'zh-CN',
      });
    }

    for (const scenario of selected) {
      options.onProgress?.(`联合场景：${scenario.name}`);
      try {
        const outcome = await runScenario(scenario, options, context, scenes, secretNeedles);
        joint.scenarios.push(outcome.result);
        joint.variables[scenario.name] = outcome.result.variables;
        for (const channel of outcome.result.channels) {
          for (const extract of channel.extracts) {
            if (extract.status === 'ok') joint.extracted += 1;
            else joint.extractionFailures += 1;
          }
        }
      } catch (error) {
        const message = truncate((error as Error).message ?? String(error), 1500);
        joint.scenarios.push({
          name: scenario.name,
          verdict: 'blocked',
          reasons: [`联合场景内部错误：${message}`],
          startedAt: nowIso(),
          durationMs: 0,
          channels: [],
          checks: [],
          variables: {},
          error: message,
        });
        fatalReasons.push(`联合场景「${scenario.name}」内部错误：${message}`);
      }
    }
  } catch (error) {
    fatalReasons.push(`联合场景运行中断：${truncate((error as Error).message ?? String(error), 1500)}`);
  } finally {
    try {
      await context?.close();
    } catch {
      // 上下文已关闭或浏览器崩溃，忽略清理错误
    }
    try {
      await browser?.close();
    } catch {
      // 浏览器已关闭，忽略清理错误
    }
    try {
      await server?.stop();
    } catch {
      // 启动命令退出失败不应覆盖联合场景结果
    }
  }

  if (secretNeedles.length > 0) {
    for (let index = 0; index < scenes.length; index += 1) {
      const scene = scenes[index];
      if (!scene) continue;
      scenes[index] = redactSecrets(scene, secretNeedles) as SceneResult;
    }
    joint.scenarios = redactSecrets(joint.scenarios, secretNeedles) as JointScenarioResult[];
    joint.variables = redactSecrets(joint.variables, secretNeedles) as Record<string, Record<string, unknown>>;
  }

  return { scenes, joint, fatalReasons };
}
