import { getDeps } from '../deps/index.js';
import path from 'node:path';
import type { BrowserContext, Page } from 'playwright';
import type {
  ChaosResult,
  Config,
  ExplorerBudgetConfig,
  ExploreBug,
  ExploreEvidenceResult,
  ExplorerAction,
  ExploreBudgetUsage,
  ExplorerFinding,
  ExplorerStateEdge,
  ExplorerStateNode,
  ExplorerStep,
  ExploreResult,
  RecordingResult,
  VideoRuntime,
} from '../types.js';
import { evaluateCoverage } from '../coverage/engine.js';
import { ensureDir, nowIso, relativeTo, truncate, writeJson } from '../util.js';
import { attachActivity, type ActivityMonitor } from './activity.js';
import { describeExplorerAction, executeExplorerAction } from './actions.js';
import { runChaos } from './chaos.js';
import { evaluateInvariants } from './invariants.js';
import { prepareExplorerPage, screenshotBuffer, settle } from './page.js';
import { planNextStep, type PlannerHistoryItem } from './planner.js';
import { buildBugs, type FindingTrigger, type InternalFinding } from './repro.js';
import { bufferHash, snapshotPage } from './snapshot.js';
import { finalizePageVideo } from '../record/video.js';
import { mergeBudget, verdictFor } from './verdict.js';
import {
  prepareStrategy,
  recordStrategyProfile,
  strategyHintTexts,
  writeStrategyArtifact,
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
  ): { state: ExplorerStateNode; created: boolean } => {
    const existing = stateByFingerprint.get(snapshot.fingerprint);
    if (existing) return { state: existing, created: false };
    const state: ExplorerStateNode = {
      id: `S${states.length + 1}`,
      label: '',
      fingerprint: snapshot.fingerprint,
      url: snapshot.url,
      title: snapshot.title,
      firstStep: stepIndex,
      visits: 0,
      screenshot: screenshotRel,
      elements: snapshot.elements.length,
    };
    states.push(state);
    stateByFingerprint.set(snapshot.fingerprint, state);
    return { state, created: true };
  };

  const recordInvariants = async (
    page: Page,
    state: ExplorerStateNode,
    stepIndex: number,
    actionDepth: number,
  ): Promise<void> => {
    const violations = await evaluateInvariants(page, explorer.invariantChecks);
    for (const violation of violations) {
      const key = `inv|${violation.check}|${state.id}`;
      if (invariantKeys.has(key)) continue;
      invariantKeys.add(key);
      addFinding(
        {
          source: violation.source,
          type: violation.type,
          severity: violation.severity,
          description: violation.description,
          suggestion: violation.suggestion,
          stepIndex,
          stateId: state.id,
        },
        violation.source === 'invariant'
          ? {
            signal: 'invariant',
            actionDepth,
            check: violation.check,
          }
          : undefined,
        key,
      );
    }
  };

  const recordCaptureDelta = (
    delta: ReturnType<ActivityMonitor['since']>,
    stateId: string,
    stepIndex: number,
  ): void => {
    for (const item of delta.consoleErrors) {
      addFinding(
        {
          source: 'deterministic',
          type: 'console_error',
          severity: 'high',
          description: `控制台错误：${truncate(item.text, 400)}`,
          stepIndex,
          stateId,
        },
        { signal: 'console_error', actionDepth: stepIndex, matchText: item.text },
        `det|console|${item.text}`,
      );
    }
    for (const item of delta.pageErrors) {
      addFinding(
        {
          source: 'deterministic',
          type: 'page_error',
          severity: 'high',
          description: `页面异常：${truncate(item.text, 400)}`,
          stepIndex,
          stateId,
        },
        { signal: 'page_error', actionDepth: stepIndex, matchText: item.text },
        `det|pageerror|${item.text}`,
      );
    }
    for (const item of delta.networkFailures) {
      addFinding(
        {
          source: 'deterministic',
          type: 'network_failure',
          severity: 'high',
          description: `网络失败：${String(item.status ?? item.errorText ?? '失败')} ${item.url}`,
          stepIndex,
          stateId,
        },
        { signal: 'network_failure', actionDepth: stepIndex, matchText: item.url },
        `det|network|${item.url}|${item.status ?? item.errorText ?? ''}`,
      );
    }
    for (const item of delta.dialogs) {
      addFinding(
        {
          source: 'autonomous',
          type: 'unexpected_dialog',
          severity: 'medium',
          description: `交互触发意外弹窗（${item.type}）：${truncate(item.message, 300)}`,
          suggestion: '确认该弹窗是否为用户预期行为，避免打断流程',
          stepIndex,
          stateId,
        },
        { signal: 'dialog', actionDepth: stepIndex, matchText: item.message },
        `auto|dialog|${item.message}`,
      );
    }
  };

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
    if (!provider) {
      status = 'failed';
      reason = 'explorer.provider 未配置';
    } else {
      page = await context.newPage();
      page.setDefaultTimeout(config.capture.timeoutMs);
      await prepareExplorerPage(page);
      monitor = attachActivity(page, config.capture);

      try {
        options.onProgress?.(`打开探索起点：${config.baseUrl}`);
        await page.goto(config.baseUrl, {
          waitUntil: 'load',
          timeout: config.capture.timeoutMs,
        });
      } catch (error) {
        status = 'failed';
        reason = `打开 base_url 失败：${truncate((error as Error).message, 500)}`;
      }

      if (status !== 'failed' && page && monitor) {
        await settle(page, explorer.settleMs);
        const firstShot = await screenshotBuffer(page);
        const firstSnapshot = await snapshotPage(page, explorer.maxElements);
        const firstRel = await saveScreenshot(firstShot, 1, 'before');
        const initial = ensureState(firstSnapshot, 1, firstRel);
        initial.state.visits += 1;
        await recordInvariants(page, initial.state, 1, 0);

        while (steps.length < budget.maxSteps) {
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
          let beforeShot = await screenshotBuffer(page);
          const beforeSnapshot = await snapshotPage(page, explorer.maxElements);
          let beforeRel = await saveScreenshot(beforeShot, stepIndex, 'before');
          const current = ensureState(beforeSnapshot, stepIndex, beforeRel);
          const currentState = current.state;
          if (!current.created) currentState.visits += 1;
          if (currentState.screenshot === undefined) currentState.screenshot = beforeRel;

          if (beforeSnapshot.elements.length === 0) {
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
              planner: { model: provider.model, durationMs: 0, attempts: 0 },
            });
            finishRequested = true;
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
            status = 'failed';
            reason = `决策模型失败：${decision.error ?? '未知错误'}`;
            break;
          }

          const plan = decision.decision;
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
            const target = page.locator(action.selector).first();
            await target.focus({ timeout: 1000 }).catch(() => undefined);
            const box = await target.boundingBox().catch(() => null);
            if (box) {
              await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
              await settle(page, 50);
            }
            // 预聚焦/悬停后再取基线图，避免把焦点环或 hover 样式误判为点击效果
            beforeShot = await screenshotBuffer(page);
            beforeRel = await saveScreenshot(beforeShot, stepIndex, 'before');
          }
          const beforeUrl = page.url();
          const beforeHash = bufferHash(beforeShot);
          const beforeMark = monitor.mark();
          const pageCountBefore = context.pages().filter((item) => !item.isClosed()).length;

          let actionError: string | undefined;
          let afterShot: Buffer;
          let afterSnapshot: Awaited<ReturnType<typeof snapshotPage>>;
          let delta: ReturnType<ActivityMonitor['since']>;
          try {
            await executeExplorerAction(page, action, config.capture.timeoutMs);
            await settle(page, explorer.settleMs);
            afterShot = await screenshotBuffer(page);
            afterSnapshot = await snapshotPage(page, explorer.maxElements);
            delta = monitor.since(beforeMark);
          } catch (error) {
            const message = truncate((error as Error).message, 500);
            await settle(page, Math.min(explorer.settleMs, 300));
            afterShot = await screenshotBuffer(page).catch(() => beforeShot);
            afterSnapshot = await snapshotPage(page, explorer.maxElements).catch(() => beforeSnapshot);
            delta = monitor.since(beforeMark);
            // 导航已发生说明点击实际生效，忽略 Playwright 等待导航时的超时
            actionError = page.url() !== beforeUrl ? undefined : message;
          }

          const afterRel = await saveScreenshot(afterShot, stepIndex, 'after');
          const afterHash = bufferHash(afterShot);
          const newPage = context.pages().filter((item) => !item.isClosed()).length > pageCountBefore;
          const change = {
            urlChanged: page.url() !== beforeUrl,
            domChanged: afterSnapshot.fingerprint !== beforeSnapshot.fingerprint,
            visualChanged: afterHash !== beforeHash,
            networkDelta: delta.requests + delta.networkFailures.length,
            consoleDelta: delta.consoleErrors.length + delta.pageErrors.length,
            dialog: delta.dialogs.length > 0
              ? truncate(delta.dialogs.map((item) => item.message).join(' | '), 200)
              : undefined,
            newPage,
          };

          const target = ensureState(afterSnapshot, stepIndex + 1, afterRel);
          if (currentState.id !== target.state.id) {
            edges.push({
              from: currentState.id,
              to: target.state.id,
              action: plan.action.kind === 'finish' ? '结束探索' : describeExplorerAction(action),
              stepIndex,
            });
          }
          await recordInvariants(page, target.state, stepIndex, stepIndex);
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
            planner: decision.call,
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
            finishRequested = true;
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
      }
    }
  } finally {
    monitor?.dispose();
    await page?.close().catch(() => undefined);
  }

  usage.steps = steps.length;
  usage.minutes = Number(((Date.now() - startedMs) / 60000).toFixed(2));
  usage.tokens = plannerTokens;

  let recording: RecordingResult | undefined;
  let recordingDurationMs = 0;
  if (explorer.recordVideo) {
    const video = options.video;
    if (!page || !video?.enabled) {
      recording = {
        status: 'error',
        keyframes: [],
        reason: video?.reason ?? '探索未创建页面，无录屏',
      };
    } else {
      try {
        recordingDurationMs = Date.now() - startedMs;
        recording = await finalizePageVideo({
          page,
          targetAbs: path.join(exploreDir, 'video.webm'),
          durationMs: recordingDurationMs,
          ffmpegPath: video.ffmpegPath,
          keyframeCount: config.record.keyframes,
          keyframeDirAbs: path.join(exploreDir, 'keyframes'),
          relative: (absolute) => relativeTo(runDir, absolute),
          blockedReason: video.reason,
        });
      } catch (error) {
        recording = {
          status: 'error',
          keyframes: [],
          reason: `探索录屏保存失败：${truncate((error as Error).message, 400)}`,
        };
      }
    }
  }

  if (finishRequested && status === 'explored') {
    reason = reason ?? '决策模型主动结束探索';
  }

  const chaosRequested = options.chaos ?? explorer.chaos.enabled;
  const chaosActive = (chaosRequested || explorer.allowCombinations) && status !== 'failed';
  let chaos: ChaosResult | undefined;
  if (chaosActive) {
    try {
      const output = await runChaos({
        config,
        context,
        runDir,
        enabled: chaosRequested,
        steps,
        onProgress: options.onProgress,
      });
      chaos = output.result;
      for (const draft of output.drafts) {
        addFinding(draft.finding, draft.trigger, draft.dedupeKey, {
          sequence: draft.sequence,
          stateLabel: draft.stateLabel,
          screenshot: draft.screenshot,
        });
      }
      options.onProgress?.(
        `混沌探索：${output.result.experiments.length} 个实验 / ${output.result.findings} 个发现 / 状态 ${output.result.status}`,
      );
    } catch (error) {
      chaos = {
        enabled: true,
        status: 'error',
        reason: `混沌探索内部错误：${truncate((error as Error).message, 300)}`,
        budget: explorer.chaos.budget,
        usage: { steps: 0, minutes: 0, tokens: 0 },
        strategies: explorer.chaos.strategies,
        composer: explorer.allowCombinations,
        hypotheses: 0,
        hypothesisErrors: 1,
        tokens: 0,
        experiments: [],
        findings: 0,
      };
    }
  }

  const findings = internalFindings.map((item) => item.finding);
  let bugs: ExploreBug[] = [];
  let exploreEvidence: ExploreEvidenceResult | undefined;
  if (internalFindings.length > 0) {
    try {
      const bugOutput = await buildBugs({
        config,
        context,
        runDir,
        runId: options.runId,
        steps,
        findings: internalFindings,
        ...(recording?.status === 'recorded' && recording.video && options.video?.ffmpegPath
          ? {
            video: {
              ffmpegPath: options.video.ffmpegPath,
              videoAbs: path.join(runDir, recording.video),
              durationMs: recordingDurationMs,
            },
          }
          : {}),
        onProgress: options.onProgress,
      });
      bugs = bugOutput.bugs;
      exploreEvidence = bugOutput.videoEvidence;
    } catch (error) {
      options.onProgress?.(`bug 复现验证失败：${truncate((error as Error).message, 200)}`);
    }
  }

  const { verdict: baseVerdict, reasons } = verdictFor(status, findings, reason, chaos);
  let verdict = baseVerdict;
  if (recording?.status === 'error') {
    reasons.push(`录屏证据不可用：${truncate(recording.reason ?? '未知原因', 400)}`);
    if (verdict !== 'blocked') verdict = 'needs_review';
  }
  const coverage = evaluateCoverage(config, [], { states });
  const finishedAt = nowIso();

  await writeJson(path.join(exploreDir, 'state-graph.json'), {
    schema_version: 'eyeguard.explore-graph/1',
    adapter: 'web',
    run_id: options.runId,
    goal: explorer.goal,
    status,
    reason: reason ?? null,
    states,
    edges,
  });
  await writeJson(path.join(exploreDir, 'action-traces.json'), {
    schema_version: 'eyeguard.explore-traces/1',
    run_id: options.runId,
    steps,
  });
  await writeJson(path.join(exploreDir, 'findings.json'), findings);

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
    verdict,
    reasons,
  };

  const migration = { ...strategy };
  try {
    migration.profileUpdate = await recordStrategyProfile({
      config,
      runId: options.runId,
      explore: result,
    });
  } catch (error) {
    migration.profileUpdate = {
      status: 'error',
      reason: `策略档案更新异常：${truncate((error as Error).message, 300)}`,
    };
  }
  try {
    await writeStrategyArtifact({
      exploreDir,
      runId: options.runId,
      migration,
    });
  } catch (error) {
    migration.warnings.push(`策略迁移产物写入失败：${truncate((error as Error).message, 300)}`);
  }
  result.strategy = migration;
  return result;
}

