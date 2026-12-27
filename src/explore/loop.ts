import { getDeps } from '../deps/index.js';
import path from 'node:path';
import type { BrowserContext, Page } from 'playwright';
import type {
  ChaosResult, Config, ExplorerBudgetConfig, ExploreBug, ExploreEvidenceResult, ExplorerAction, ExploreBudgetUsage,
  ExplorerFinding, ExplorerStateEdge, ExplorerStateNode, ExplorerStep, ExploreResult, PlannerCallInfo, RecordingResult, VideoRuntime,
} from '../types.js';
import { evaluateCoverage } from '../coverage/engine.js';
import { ensureDir, nowIso, relativeTo, truncate } from '../util.js';
import { attachActivity, type ActivityMonitor } from './activity.js';
import { describeExplorerAction, executeExplorerAction } from './actions.js';
import { prepareExplorerPage, screenshotBuffer, settle } from './page.js';
import { planNextStep, type PlannerDecision, type PlannerHistoryItem } from './planner.js';
import { recordCaptureDeltaFindings, recordInvariantFindings } from './capture-findings.js';
import { writeExploreArtifacts } from './artifacts.js';
import { finalizeExploreRecording, finalizeStrategyMigration, runBugReproStage, runChaosStage } from './finalize.js';
import {
  actionKey, applyRoleSession, buildFlowQueue, computeStateCoverage, describePlannedAction, initializeStatefulDatabase,
  pickDeterministicAction, roleList, startUrlFor, validateModelTarget, type FlowQueueItem,
} from './stateful.js';
import type { ExplorerRoleConfig, ExplorerStateCoverageReport, ExplorerUnreachableReason } from './stateful-types.js';
import type { FindingTrigger, InternalFinding } from './repro.js';
import { bufferHash, snapshotPage } from './snapshot.js';
import { mergeBudget, verdictFor } from './verdict.js';
import {
  prepareStrategy,
  strategyHintTexts,
} from '../strategy/strategy.js';

export interface RunExplorerOptions {
  runId: string;
  budgetOverride?: Partial<ExplorerBudgetConfig>;
  chaos?: boolean;
  video?: VideoRuntime;
  onProgress?: (message: string) => void;
}

export async function runExplorer(
  config: Config,
  context: BrowserContext,
  runDir: string,
  options: RunExplorerOptions,
): Promise<ExploreResult> {
  const explorer = config.explorer;
  const provider = explorer.provider;
  const stateful = explorer.stateful;
  const crawlMode = stateful?.crawlMode ?? 'model';
  const rolePasses: Array<ExplorerRoleConfig | undefined> = stateful ? roleList(stateful) : [undefined];
  const attemptedByState = new Map<string, Set<string>>();
  const extraUnreachable: ExplorerUnreachableReason[] = [];
  let databaseStatus: ExplorerStateCoverageReport['database'] | undefined;
  let stateCoverage: ExplorerStateCoverageReport | undefined;
  const startedMs = Date.now();
  const startedAt = nowIso();
  const exploreDir = path.join(runDir, 'explore');
  const stepDir = path.join(exploreDir, 'steps');
  await ensureDir(stepDir);
  const budget = mergeBudget(explorer.budget, options.budgetOverride);

  const states: ExplorerStateNode[] = [];
  const edges: ExplorerStateEdge[] = [];
  const steps: ExplorerStep[] = [];
  const internalFindings: InternalFinding[] = [];
  const findingKeys = new Set<string>();
  const invariantKeys = new Set<string>();
  const stateByFingerprint = new Map<string, ExplorerStateNode>();
  let plannerCalls = 0;
  let plannerErrors = 0;
  let plannerTokens = 0;
  let plannerCostUsd: number | undefined;
  let status: ExploreResult['status'] = 'explored';
  let reason: string | undefined;
  let finishRequested = false;
  let actionFailureStreak = 0;

  const usage: ExploreBudgetUsage = { steps: 0, minutes: 0, tokens: 0 };
  const strategy = await prepareStrategy(config);
  const strategyHints = strategyHintTexts(strategy);

  const addFinding = (
    finding: Omit<ExplorerFinding, 'id'>,
    trigger: FindingTrigger | undefined,
    dedupeKey: string,
    extra?: Pick<InternalFinding, 'sequence' | 'stateLabel' | 'screenshot'>,
  ): void => {
    if (findingKeys.has(dedupeKey)) return;
    findingKeys.add(dedupeKey);
    internalFindings.push({
      finding: { ...finding, id: `F-${String(internalFindings.length + 1).padStart(3, '0')}` },
      trigger,
      ...extra,
    });
  };

  const ensureState = (
    snapshot: Awaited<ReturnType<typeof snapshotPage>>,
    stepIndex: number,
    screenshotRel?: string,
    role?: string,
  ): { state: ExplorerStateNode; created: boolean } => {
    const key = role ? `${role}|${snapshot.fingerprint}` : snapshot.fingerprint;
    const existing = stateByFingerprint.get(key);
    if (existing) return { state: existing, created: false };
    const state: ExplorerStateNode = {
      id: `S${states.length + 1}`,
      label: role && role !== 'default' ? `${role}：${snapshot.title || snapshot.url}` : '',
      fingerprint: snapshot.fingerprint,
      url: snapshot.url,
      title: snapshot.title,
      firstStep: stepIndex,
      visits: 0,
      screenshot: screenshotRel,
      elements: snapshot.elements.length,
      ...(role ? { role } : {}),
    };
    states.push(state);
    stateByFingerprint.set(key, state);
    return { state, created: true };
  };

  const recordInvariants = async (p: Page, s: ExplorerStateNode, i: number, d: number): Promise<void> =>
    recordInvariantFindings(p, explorer.invariantChecks, s, i, d, addFinding, invariantKeys);

  const recordCaptureDelta = (d: ReturnType<ActivityMonitor['since']>, stateId: string, stepIndex: number): void =>
    recordCaptureDeltaFindings(d, stateId, stepIndex, addFinding);

  const saveScreenshot = async (
    buffer: Buffer,
    stepIndex: number,
    phase: 'before' | 'after',
  ): Promise<string> => {
    const name = `step-${String(stepIndex).padStart(3, '0')}-${phase}.png`;
    await getDeps().fs.writeFile(path.join(stepDir, name), buffer);
    return relativeTo(runDir, path.join(stepDir, name));
  };
  let page: Page | null = null;
  let monitor: ActivityMonitor | null = null;

  try {
    if (!provider && crawlMode !== 'deterministic') {
      status = 'failed';
      reason = 'explorer.provider 未配置';
    } else {
      databaseStatus = await initializeStatefulDatabase(config, stateful);
      if (databaseStatus && !databaseStatus.initialized) {
        status = 'failed';
        reason = `数据库初始化失败：${databaseStatus.error ?? '未知原因'}`;
        extraUnreachable.push({ kind: 'database_error', detail: reason });
      } else {
        page = await context.newPage();
        page.setDefaultTimeout(config.capture.timeoutMs);
        await prepareExplorerPage(page);
        monitor = attachActivity(page, config.capture);
        const activePage = page;
        const activeMonitor = monitor;
        for (const role of rolePasses) {
          if (status !== 'explored') break;
          const roleName = role?.name;
          let startUrl = config.baseUrl;
          if (stateful) {
            try {
              startUrl = startUrlFor(config, stateful, role);
              options.onProgress?.(`应用角色会话：${roleName ?? 'default'} · 起点 ${startUrl}`);
              await applyRoleSession(config, context, activePage, stateful, role);
            } catch (error) {
              status = 'failed';
              reason = `角色会话应用失败：${truncate((error as Error).message, 400)}`;
              extraUnreachable.push({ kind: 'session_error', detail: reason });
              break;
            }
          } else {
            try {
              options.onProgress?.(`打开探索起点：${config.baseUrl}`);
              await activePage.goto(config.baseUrl, { waitUntil: 'load', timeout: config.capture.timeoutMs });
            } catch (error) {
              status = 'failed';
              reason = `打开 base_url 失败：${truncate((error as Error).message, 500)}`;
              break;
            }
          }
          if (status !== 'explored') break;
          const flowQueue: FlowQueueItem[] = buildFlowQueue(stateful?.flows, startUrl);
          const roleFrontier: string[] = [startUrl];
          const drainedUrls = new Set<string>();
          let finishRequestedRole = false;
          await settle(activePage, explorer.settleMs);
          const firstShot = await screenshotBuffer(activePage);
          const firstSnapshot = await snapshotPage(activePage, explorer.maxElements);
          const firstRel = await saveScreenshot(firstShot, 1, 'before');
          const initial = ensureState(firstSnapshot, 1, firstRel, roleName);
          initial.state.visits += 1;
          await recordInvariants(activePage, initial.state, 1, 0);

          while (steps.length < budget.maxSteps && status === 'explored') {
            const elapsedMinutes = (Date.now() - startedMs) / 60000;
            if (elapsedMinutes >= budget.maxMinutes) {
              status = 'budget_exhausted';
              reason = `达到 ${budget.maxMinutes} 分钟上限`;
              break;
            }
            if (usage.tokens >= budget.maxTokens) {
              status = 'budget_exhausted';
              reason = `达到 ${budget.maxTokens} tokens 上限`;
              break;
            }
            const stepIndex = steps.length + 1;
            const stepStart = Date.now();
            let beforeShot = await screenshotBuffer(activePage);
            const beforeSnapshot = await snapshotPage(activePage, explorer.maxElements);
            let beforeRel = await saveScreenshot(beforeShot, stepIndex, 'before');
            const current = ensureState(beforeSnapshot, stepIndex, beforeRel, roleName);
            const currentState = current.state;
            if (!current.created) currentState.visits += 1;
            if (currentState.screenshot === undefined) currentState.screenshot = beforeRel;

            if (
              beforeSnapshot.elements.length === 0
              && flowQueue.length === 0
              && crawlMode !== 'deterministic'
              && crawlMode !== 'hybrid'
            ) {
              steps.push({
                index: stepIndex,
                stateId: currentState.id,
                stateLabel: currentState.label || '初始页面',
                action: '结束探索（无可交互元素）',
                actionJson: { kind: 'finish' },
                thought: '页面没有可见可交互元素，无法继续探索',
                ok: true,
                durationMs: 0,
                startedAtMs: stepStart - startedMs,
                url: beforeSnapshot.url,
                screenshot: beforeRel,
                beforeScreenshot: beforeRel,
                domFingerprint: beforeSnapshot.fingerprint,
                change: {
                  urlChanged: false,
                  domChanged: false,
                  visualChanged: false,
                  networkDelta: 0,
                  consoleDelta: 0,
                  newPage: false,
                },
                newState: false,
                planner: { model: provider?.model ?? 'deterministic', durationMs: 0, attempts: 0 },
                ...(roleName ? { role: roleName } : {}),
              });
              finishRequestedRole = true;
              break;
            }

            let plan: PlannerDecision;
            let source: 'model' | 'deterministic' | 'flow' = 'model';
            let planCall: PlannerCallInfo = { model: provider?.model ?? 'deterministic', durationMs: 0, attempts: 0 };
            const flowItem = flowQueue.shift();
            if (flowItem) {
              source = 'flow';
              plan = {
                thought: `多步骤流程「${flowItem.flow}」：${describePlannedAction(flowItem.action)}`,
                stateLabel: currentState.label || beforeSnapshot.title || beforeSnapshot.url || '未命名状态',
                action: flowItem.action,
                findings: [],
              };
            } else {
              const attempted = attemptedByState.get(currentState.id) ?? new Set<string>();
              const deterministic = stateful
                ? pickDeterministicAction(beforeSnapshot.elements, attempted, stateful.fillValues ?? {})
                : null;
              const useDeterministic = crawlMode === 'deterministic'
                || (crawlMode === 'hybrid' && deterministic !== null);
              if (useDeterministic) {
                if (deterministic) {
                  source = 'deterministic';
                  plan = {
                    thought: deterministic.thought,
                    stateLabel: currentState.label || beforeSnapshot.title || '未命名状态',
                    action: deterministic.action,
                    findings: [],
                  };
                } else {
                  const nextUrl = roleFrontier.find((item) => item !== beforeSnapshot.url && !drainedUrls.has(item));
                  drainedUrls.add(beforeSnapshot.url);
                  if (nextUrl) {
                    source = 'deterministic';
                    drainedUrls.add(nextUrl);
                    plan = {
                      thought: '确定性爬取：回到已发现入口继续探索',
                      stateLabel: currentState.label || beforeSnapshot.title || '未命名状态',
                      action: { kind: 'goto', url: nextUrl },
                      findings: [],
                    };
                  } else {
                    if (!finishRequested) reason = reason ?? '确定性爬取没有剩余未尝试元素或可回访入口';
                    finishRequestedRole = true;
                    break;
                  }
                }
              } else {
                if (!provider) {
                  status = 'failed';
                  reason = 'explorer.provider 未配置';
                  break;
                }
                const decision = await planNextStep({
                  provider,
                  baseUrl: config.baseUrl,
                  goal: explorer.goal,
                  stepIndex,
                  budget,
                  usage: { steps: steps.length, minutes: Number(elapsedMinutes.toFixed(2)), tokens: usage.tokens },
                  url: beforeSnapshot.url,
                  title: beforeSnapshot.title,
                  stateLabel: currentState.label,
                  elements: beforeSnapshot.elements,
                  history: steps.slice(-10).map((step) => ({
                    step: step.index,
                    state: step.stateLabel,
                    action: step.action,
                    outcome: step.error ? `失败：${truncate(step.error, 80)}` : '成功',
                  })),
                  findings: internalFindings.map((item) => item.finding),
                  strategyHints,
                  screenshotDataUrl: `data:image/png;base64,${beforeShot.toString('base64')}`,
                });
                plannerCalls += 1;
                plannerTokens += decision.call.usage?.totalTokens ?? 0;
                if (decision.call.costUsd !== undefined) {
                  plannerCostUsd = (plannerCostUsd ?? 0) + decision.call.costUsd;
                }
                if (decision.status === 'error' || !decision.decision) {
                  plannerErrors += 1;
                  const errorText = decision.error ?? '未知错误';
                  if (/selector 不在当前元素快照中|不在当前元素快照中/.test(errorText)) {
                    extraUnreachable.push({
                      kind: 'invalid_model_target',
                      stateId: currentState.id,
                      detail: `模型返回无效目标：${errorText}（未执行，页面未移动）`,
                    });
                  }
                  status = 'failed';
                  reason = `决策模型失败：${errorText}`;
                  break;
                }
                plan = decision.decision;
                source = 'model';
                planCall = decision.call;
              }
            }

            if (source === 'model') {
              const targetError = validateModelTarget(plan.action, beforeSnapshot.elements);
              if (targetError) {
                plannerErrors += 1;
                const message = `模型返回无效目标：${targetError}（未执行，页面未移动）`;
                steps.push({
                  index: stepIndex,
                  stateId: currentState.id,
                  stateLabel: currentState.label || plan.stateLabel || '未命名状态',
                  action: `拒绝无效模型目标：${describePlannedAction(plan.action)}`,
                  actionJson: plan.action,
                  thought: plan.thought,
                  expectation: plan.expectation,
                  ok: false,
                  durationMs: Date.now() - stepStart,
                  startedAtMs: stepStart - startedMs,
                  url: beforeSnapshot.url,
                  screenshot: beforeRel,
                  beforeScreenshot: beforeRel,
                  domFingerprint: beforeSnapshot.fingerprint,
                  change: {
                    urlChanged: false,
                    domChanged: false,
                    visualChanged: false,
                    networkDelta: 0,
                    consoleDelta: 0,
                    newPage: false,
                  },
                  newState: false,
                  error: message,
                  planner: planCall,
                  ...(roleName ? { role: roleName } : {}),
                });
                usage.steps = steps.length;
                usage.minutes = Number(((Date.now() - startedMs) / 60000).toFixed(2));
                extraUnreachable.push({ kind: 'invalid_model_target', stateId: currentState.id, action: plan.action.selector ?? plan.action.kind, detail: message });
                status = 'failed';
                reason = message;
                break;
              }
            }

            if (!currentState.label) currentState.label = plan.stateLabel || '未命名状态';

            for (const finding of plan.findings) {
              addFinding(
                {
                  source: 'autonomous',
                  type: finding.type,
                  severity: finding.severity,
                  description: finding.description,
                  evidenceRegion: finding.evidenceRegion,
                  suggestion: finding.suggestion,
                  stepIndex,
                  stateId: currentState.id,
                },
                { signal: 'visual', actionDepth: stepIndex - 1 },
                `auto|${currentState.id}|${finding.type}|${finding.description}`,
              );
            }

            const action = plan.action;
            if (action.kind === 'click' && action.selector) {
              const target = activePage.locator(action.selector).first();
              await target.focus({ timeout: 1000 }).catch(() => undefined);
              const box = await target.boundingBox().catch(() => null);
              if (box) {
                await activePage.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
                await settle(activePage, 50);
              }
              // 预聚焦/悬停后再取基线图，避免把焦点环或 hover 样式误判为点击效果
              beforeShot = await screenshotBuffer(activePage);
              beforeRel = await saveScreenshot(beforeShot, stepIndex, 'before');
            }
            const beforeUrl = activePage.url();
            const beforeHash = bufferHash(beforeShot);
            const beforeMark = activeMonitor.mark();
            const pageCountBefore = context.pages().filter((item) => !item.isClosed()).length;

            let actionError: string | undefined;
            let afterShot: Buffer;
            let afterSnapshot: Awaited<ReturnType<typeof snapshotPage>>;
            let delta: ReturnType<ActivityMonitor['since']>;
            try {
              await executeExplorerAction(activePage, action, config.capture.timeoutMs);
              await settle(activePage, explorer.settleMs);
              afterShot = await screenshotBuffer(activePage);
              afterSnapshot = await snapshotPage(activePage, explorer.maxElements);
              delta = activeMonitor.since(beforeMark);
            } catch (error) {
              const message = truncate((error as Error).message, 500);
              await settle(activePage, Math.min(explorer.settleMs, 300));
              afterShot = await screenshotBuffer(activePage).catch(() => beforeShot);
              afterSnapshot = await snapshotPage(activePage, explorer.maxElements).catch(() => beforeSnapshot);
              delta = activeMonitor.since(beforeMark);
              // 导航已发生说明点击实际生效，忽略 Playwright 等待导航时的超时
              actionError = activePage.url() !== beforeUrl ? undefined : message;
            }

            const afterRel = await saveScreenshot(afterShot, stepIndex, 'after');
            const afterHash = bufferHash(afterShot);
            const newPage = context.pages().filter((item) => !item.isClosed()).length > pageCountBefore;
            const change = {
              urlChanged: activePage.url() !== beforeUrl,
              domChanged: afterSnapshot.fingerprint !== beforeSnapshot.fingerprint,
              visualChanged: afterHash !== beforeHash,
              networkDelta: delta.requests + delta.networkFailures.length,
              consoleDelta: delta.consoleErrors.length + delta.pageErrors.length,
              dialog: delta.dialogs.length > 0
                ? truncate(delta.dialogs.map((item) => item.message).join(' | '), 200)
                : undefined,
              newPage,
            };

            const target = ensureState(afterSnapshot, stepIndex + 1, afterRel, roleName);
            if (currentState.id !== target.state.id) {
              edges.push({
                from: currentState.id,
                to: target.state.id,
                action: plan.action.kind === 'finish' ? '结束探索' : describeExplorerAction(action),
                stepIndex,
              });
            }
            if (afterSnapshot.url && !roleFrontier.includes(afterSnapshot.url)) roleFrontier.push(afterSnapshot.url);
            await recordInvariants(activePage, target.state, stepIndex, stepIndex);
            recordCaptureDelta(delta, target.state.id, stepIndex);

            if (
              action.kind === 'click'
              && !actionError
              && beforeSnapshot.elements.some(
                (element) => element.selector === action.selector
                  && ['a', 'button', 'summary'].includes(element.tag),
              )
              && !change.urlChanged
              && !change.domChanged
              && !change.visualChanged
              && change.networkDelta === 0
              && change.consoleDelta === 0
              && !change.dialog
              && !change.newPage
            ) {
              const element = beforeSnapshot.elements.find(
                (item) => item.selector === action.selector,
              );
              addFinding(
                {
                  source: 'autonomous',
                  type: 'dead_button',
                  severity: 'medium',
                  description: `死按钮：「${element?.name || action.selector}」点击后无跳转、DOM、网络或视觉变化`,
                  evidenceRegion: action.selector,
                  suggestion: '检查点击事件绑定、按钮是否被遮挡或事件是否被阻止',
                  stepIndex,
                  stateId: currentState.id,
                },
                { signal: 'dead_button', actionDepth: stepIndex - 1, selector: action.selector },
                `auto|dead|${currentState.id}|${action.selector}`,
              );
            }

            if (actionError) {
              actionFailureStreak += 1;
              addFinding(
                {
                  source: 'autonomous',
                  type: 'action_failed',
                  severity: 'medium',
                  description: `动作执行失败：${plan.action.kind === 'click' ? `点击 ${action.selector}` : describeExplorerAction(action)}（${actionError}）`,
                  evidenceRegion: action.selector,
                  suggestion: '检查元素是否被遮挡、禁用或页面卡死',
                  stepIndex,
                  stateId: currentState.id,
                },
                { signal: 'action_failed', actionDepth: stepIndex - 1, selector: action.selector },
                `auto|action|${currentState.id}|${action.selector ?? action.kind}`,
              );
            } else {
              actionFailureStreak = 0;
            }

            if (action.kind !== 'finish' && action.kind !== 'goto' && action.kind !== 'wait') {
              const attempted = attemptedByState.get(currentState.id) ?? new Set<string>();
              attempted.add(actionKey(action));
              attemptedByState.set(currentState.id, attempted);
            }
            const actedSelector = action.kind === 'click' || action.kind === 'dblclick' || action.kind === 'fill'
              ? action.selector
              : undefined;
            const actedElement = actedSelector
              ? beforeSnapshot.elements.find((element) => element.selector === actedSelector)
              : undefined;

            steps.push({
              index: stepIndex,
              stateId: currentState.id,
              stateLabel: currentState.label || plan.stateLabel || '未命名状态',
              action: action.kind === 'finish' ? '结束探索' : describeExplorerAction(action),
              actionJson: action,
              thought: plan.thought,
              expectation: plan.expectation,
              ok: !actionError,
              durationMs: Date.now() - stepStart,
              startedAtMs: stepStart - startedMs,
              url: afterSnapshot.url,
              screenshot: afterRel,
              beforeScreenshot: beforeRel,
              domFingerprint: afterSnapshot.fingerprint,
              change,
              newState: target.created,
              error: actionError,
              planner: planCall,
              ...(source !== 'model' ? { source } : {}),
              ...(roleName ? { role: roleName } : {}),
              ...(actedElement
                ? { target: { tag: actedElement.tag, role: actedElement.role, name: actedElement.name } }
                : {}),
            });

            usage.steps = steps.length;
            usage.minutes = Number(((Date.now() - startedMs) / 60000).toFixed(2));
            usage.tokens = plannerTokens;
            options.onProgress?.(
              `探索第 ${stepIndex} 步：${steps[stepIndex - 1]!.action}（状态 ${currentState.id} → ${target.state.id}）`,
            );

            if (action.kind === 'finish') {
              finishRequestedRole = true;
              break;
            }
            if (actionFailureStreak >= 3) {
              status = 'failed';
              reason = '连续 3 个动作执行失败，停止探索';
              break;
            }
            if (steps.length >= budget.maxSteps) {
              status = 'budget_exhausted';
              reason = `达到 ${budget.maxSteps} 步上限`;
              break;
            }
          }
          if (finishRequestedRole && status === 'explored') finishRequested = true;
        }
      }
    }
  } finally {
    monitor?.dispose();
    await page?.close().catch(() => undefined);
  }

  if (stateful) {
    stateCoverage = computeStateCoverage({
      config,
      stateful,
      states,
      steps,
      edges,
      status,
      reason,
      finishRequested,
      database: databaseStatus,
      extraUnreachable,
    });
  }

  usage.steps = steps.length;
  usage.minutes = Number(((Date.now() - startedMs) / 60000).toFixed(2));
  usage.tokens = plannerTokens;

  const { recording, recordingDurationMs } = await finalizeExploreRecording({
    config,
    ...(options.video ? { optionsVideo: options.video } : {}),
    recordVideo: explorer.recordVideo,
    page,
    exploreDir,
    runDir,
    startedMs,
  });

  if (finishRequested && status === 'explored') {
    reason = reason ?? '决策模型主动结束探索';
  }

  const chaosRequested = options.chaos ?? explorer.chaos.enabled;
  const chaosActive = (chaosRequested || explorer.allowCombinations) && status !== 'failed';
  const chaos = await runChaosStage({
    config,
    context,
    runDir,
    chaosRequested,
    chaosActive,
    steps,
    addFinding,
    ...(options.onProgress ? { onProgress: options.onProgress } : {}),
  });

  const findings = internalFindings.map((item) => item.finding);
  const { bugs, exploreEvidence } = await runBugReproStage({
    config,
    context,
    runDir,
    runId: options.runId,
    steps,
    internalFindings,
    ...(recording ? { recording } : {}),
    recordingDurationMs,
    ...(options.video?.ffmpegPath ? { ffmpegPath: options.video.ffmpegPath } : {}),
    ...(options.onProgress ? { onProgress: options.onProgress } : {}),
  });

  const { verdict: baseVerdict, reasons } = verdictFor(status, findings, reason, chaos);
  let verdict = baseVerdict;
  if (recording?.status === 'error') {
    reasons.push(`录屏证据不可用：${truncate(recording.reason ?? '未知原因', 400)}`);
    if (verdict !== 'blocked') verdict = 'needs_review';
  }
  if (stateCoverage) {
    const faultKinds = new Set(['session_error', 'flow_error', 'database_error', 'invalid_model_target']);
    const faults = stateCoverage.unreachableReasons.filter((item) => faultKinds.has(item.kind));
    for (const fault of faults.slice(0, 5)) reasons.push(`状态化探索异常（${fault.kind}）：${fault.detail}`);
    if (faults.length > 0 && verdict !== 'blocked') verdict = 'needs_review';
  }
  const unconfirmedBugs = bugs.filter((bug) => bug.verification === 'unstable' || bug.verification === 'not_reproduced');
  if (unconfirmedBugs.length > 0) {
    const unstableCount = unconfirmedBugs.filter((bug) => bug.verification === 'unstable').length;
    reasons.push(`发现 ${unconfirmedBugs.length} 个未稳定复现的问题（不稳定 ${unstableCount} / 未复现 ${unconfirmedBugs.length - unstableCount}），需人工复核，不冒充确定缺陷`);
    const deterministicBugs = bugs.filter((bug) => bug.source === 'deterministic' || bug.source === 'invariant');
    if (verdict === 'blocked' && deterministicBugs.length > 0
      && deterministicBugs.every((bug) => bug.verification === 'unstable' || bug.verification === 'not_reproduced')) {
      verdict = 'needs_review';
    }
  }
  const coverage = evaluateCoverage(config, [], { states });
  const finishedAt = nowIso();

  await writeExploreArtifacts({
    exploreDir,
    runId: options.runId,
    goal: explorer.goal,
    status,
    ...(reason !== undefined ? { reason } : {}),
    states,
    edges,
    steps,
    findings,
    ...(stateCoverage ? { stateCoverage } : {}),
  });

  const result: ExploreResult = {
    enabled: true,
    adapter: 'web',
    status,
    reason,
    startedAt,
    finishedAt,
    durationMs: Date.now() - startedMs,
    goal: explorer.goal,
    budget,
    usage,
    states,
    edges,
    steps,
    findings,
    bugs,
    plannerCalls,
    plannerErrors,
    plannerTokens,
    plannerCostUsd,
    chaos,
    recording,
    videoEvidence: exploreEvidence,
    coverage,
    ...(stateCoverage ? { stateCoverage } : {}),
    verdict,
    reasons,
  };

  await finalizeStrategyMigration({ config, runId: options.runId, exploreDir, strategy, result });
  return result;
}

