import { getDeps } from '../deps/index.js';
import { createHash } from 'node:crypto';
import path from 'node:path';
import type {
  Config,
  DesktopControlInfo,
  ExplorerBudgetConfig,
  ExplorerElement,
  ExplorerFinding,
  ExplorerStateEdge,
  ExplorerStateNode,
  ExplorerStep,
  ExploreBudgetUsage,
  ExploreResult,
  RecordingResult,
  VideoRuntime,
} from '../types.js';
import {
  desktopClick,
  desktopFill,
  desktopKeys,
  desktopScreenshot,
  ensureDesktopHelper,
  readDesktopLogs,
  type DesktopActionOutcome,
  type DesktopSnapshot,
} from '../adapters/desktop.js';
import { evaluateCoverage } from '../coverage/engine.js';
import { startDesktopRecorder, type DesktopRecorder } from '../record/desktop.js';
import { ensureDir, nowIso, relativeTo, truncate, writeJson } from '../util.js';
import { describeExplorerAction } from './actions.js';
import { planNextStep } from './planner.js';
import { bufferHash } from './snapshot.js';
import { mergeBudget, verdictFor } from './verdict.js';
import {
  prepareStrategy,
  recordStrategyProfile,
  strategyHintTexts,
  writeStrategyArtifact,
} from '../strategy/strategy.js';

export interface RunDesktopExplorerOptions {
  runId: string;
  budgetOverride?: Partial<ExplorerBudgetConfig>;
  video?: VideoRuntime;
  onProgress?: (message: string) => void;
}

const LOG_ERROR_PATTERN = /(error|exception|fatal|panic|崩溃|异常|错误|失败)/i;

const INTERACTIVE_TYPES = new Set([
  'button',
  'checkbox',
  'combobox',
  'edit',
  'hyperlink',
  'listitem',
  'menuitem',
  'radiobutton',
  'slider',
  'spinner',
  'splitbutton',
  'tabitem',
  'treeitem',
]);

const ACTION_PATTERN_PREFIXES = [
  'InvokePattern',
  'ValuePattern',
  'TogglePattern',
  'SelectionItemPattern',
  'LegacyIAccessiblePattern',
];

const NO_EFFECT_TYPES = new Set([
  'button',
  'checkbox',
  'combobox',
  'hyperlink',
  'listitem',
  'menuitem',
  'radiobutton',
  'splitbutton',
  'tabitem',
  'treeitem',
]);

const NAMED_KEYS: Record<string, string> = {
  enter: '{ENTER}',
  return: '{ENTER}',
  tab: '{TAB}',
  esc: '{ESC}',
  escape: '{ESC}',
  space: ' ',
  backspace: '{BACKSPACE}',
  delete: '{DELETE}',
  insert: '{INSERT}',
  home: '{HOME}',
  end: '{END}',
  pageup: '{PGUP}',
  pagedown: '{PGDN}',
  up: '{UP}',
  down: '{DOWN}',
  left: '{LEFT}',
  right: '{RIGHT}',
};

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function sendKeysToken(key: string): string | null {
  const lower = key.toLowerCase();
  if (NAMED_KEYS[lower]) return NAMED_KEYS[lower];
  if (/^f([1-9]|1[0-2])$/.test(lower)) return `{${lower.toUpperCase()}}`;
  if (/^[a-z0-9]$/.test(lower)) return lower;
  return null;
}

export function toSendKeys(key: string): string | null {
  const parts = key.split('+').map((part) => part.trim()).filter(Boolean);
  if (parts.length === 0) return null;
  if (parts.length === 1) return sendKeysToken(parts[0]!);
  const base = sendKeysToken(parts[parts.length - 1]!);
  if (!base) return null;
  let prefix = '';
  for (const modifier of parts.slice(0, -1)) {
    const lower = modifier.toLowerCase();
    if (lower === 'ctrl' || lower === 'control') prefix += '^';
    else if (lower === 'shift') prefix += '+';
    else return null;
  }
  return `${prefix}${base}`;
}

function isActionable(control: DesktopControlInfo): boolean {
  if (!control.enabled || control.offscreen) return false;
  if (control.bounds.width < 1 || control.bounds.height < 1) return false;
  if (INTERACTIVE_TYPES.has(control.type.toLowerCase())) return true;
  return control.patterns.some((pattern) => ACTION_PATTERN_PREFIXES.some(
    (prefix) => pattern.startsWith(prefix),
  ));
}

export function buildDesktopElements(snapshot: DesktopSnapshot, max: number): ExplorerElement[] {
  const seen = new Set<string>();
  const elements: ExplorerElement[] = [];
  for (const control of snapshot.controls) {
    if (!isActionable(control)) continue;
    const selector = control.name.trim();
    if (!selector || selector.length > 120) continue;
    if (selector.includes('\n') || selector.includes('\r')) continue;
    if (seen.has(selector)) continue;
    seen.add(selector);
    elements.push({
      index: elements.length + 1,
      tag: control.type.toLowerCase(),
      role: control.type,
      name: selector.replace(/\s+/g, ' ').slice(0, 80),
      selector,
      disabled: false,
      value: control.value ? truncate(control.value, 80) : undefined,
    });
    if (elements.length >= max) break;
  }
  return elements;
}

export function desktopFingerprint(snapshot: DesktopSnapshot): string {
  const controls = snapshot.controls.map((control) => [
    control.type,
    control.name,
    control.automationId ?? '',
    control.enabled ? '1' : '0',
    control.offscreen ? '1' : '0',
    control.value ?? '',
  ].join('\u0001'));
  return createHash('sha256')
    .update([snapshot.window.title, ...controls].join('\n'))
    .digest('hex')
    .slice(0, 16);
}

function controlTypeOf(snapshot: DesktopSnapshot, selector: string): string | undefined {
  return snapshot.controls.find((control) => control.name.trim() === selector)?.type.toLowerCase();
}

export async function runDesktopExplorer(
  config: Config,
  runDir: string,
  options: RunDesktopExplorerOptions,
): Promise<ExploreResult> {
  const explorer = config.explorer;
  const provider = explorer.provider;
  const startedMs = Date.now();
  const startedAt = nowIso();
  const exploreDir = path.join(runDir, 'explore');
  const stepDir = path.join(exploreDir, 'steps');
  await ensureDir(stepDir);
  const budget = mergeBudget(explorer.budget, options.budgetOverride);
  const helper = await ensureDesktopHelper(runDir);

  const states: ExplorerStateNode[] = [];
  const edges: ExplorerStateEdge[] = [];
  const steps: ExplorerStep[] = [];
  const findings: ExplorerFinding[] = [];
  const findingKeys = new Set<string>();
  const seenLogErrors = new Set<string>();
  const stateByFingerprint = new Map<string, ExplorerStateNode>();
  let plannerCalls = 0;
  let plannerErrors = 0;
  let plannerTokens = 0;
  let plannerCostUsd: number | undefined;
  let status: ExploreResult['status'] = 'explored';
  let reason: string | undefined;
  let finishRequested = false;
  let actionFailureStreak = 0;
  let recorder: DesktopRecorder | undefined;
  let recording: RecordingResult | undefined;

  const usage: ExploreBudgetUsage = { steps: 0, minutes: 0, tokens: 0 };
  const strategy = await prepareStrategy(config);
  const strategyHints = strategyHintTexts(strategy);

  const addFinding = (finding: Omit<ExplorerFinding, 'id'>, dedupeKey: string): void => {
    if (findingKeys.has(dedupeKey)) return;
    findingKeys.add(dedupeKey);
    findings.push({ ...finding, id: `F-${String(findings.length + 1).padStart(3, '0')}` });
  };

  const collectLogErrors = async (): Promise<string[]> => {
    const logs = await readDesktopLogs(config);
    const fresh: string[] = [];
    for (const log of logs) {
      for (const line of log.text.split(/\r?\n/)) {
        const text = line.trim();
        if (!text || !LOG_ERROR_PATTERN.test(text)) continue;
        if (seenLogErrors.has(text)) continue;
        seenLogErrors.add(text);
        fresh.push(text);
      }
    }
    return fresh;
  };

  const recordLogErrors = (lines: string[], state: ExplorerStateNode, stepIndex: number): void => {
    for (const line of lines) {
      addFinding(
        {
          source: 'deterministic',
          type: 'log_error',
          severity: 'high',
          description: `应用日志错误：${truncate(line, 400)}`,
          stepIndex,
          stateId: state.id,
        },
        `det|log|${line}`,
      );
    }
  };

  const ensureState = (
    snapshot: DesktopSnapshot,
    stepIndex: number,
    screenshotRel?: string,
  ): { state: ExplorerStateNode; created: boolean } => {
    const fingerprint = desktopFingerprint(snapshot);
    const existing = stateByFingerprint.get(fingerprint);
    if (existing) return { state: existing, created: false };
    const state: ExplorerStateNode = {
      id: `S${states.length + 1}`,
      label: '',
      fingerprint,
      url: snapshot.window.title,
      title: snapshot.window.title,
      firstStep: stepIndex,
      visits: 0,
      screenshot: screenshotRel,
      elements: buildDesktopElements(snapshot, explorer.maxElements).length,
    };
    states.push(state);
    stateByFingerprint.set(fingerprint, state);
    return { state, created: true };
  };

  const recordProcessState = (
    snapshot: DesktopSnapshot,
    state: ExplorerStateNode,
    stepIndex: number,
  ): boolean => {
    if (!snapshot.process.alive || snapshot.process.pid <= 0) {
      addFinding(
        {
          source: 'deterministic',
          type: 'app_crashed',
          severity: 'high',
          description: `应用进程已退出（第 ${stepIndex} 步后未找到 pid）`,
          suggestion: '查看应用日志与系统事件，确认崩溃或异常退出原因',
          stepIndex,
          stateId: state.id,
        },
        'det|process|crashed',
      );
      status = 'failed';
      reason = '应用进程在探索过程中退出';
      return false;
    }
    if (!snapshot.process.responding) {
      addFinding(
        {
          source: 'deterministic',
          type: 'app_unresponsive',
          severity: 'high',
          description: `应用主线程无响应（${snapshot.process.name || '未知进程'} pid ${snapshot.process.pid}）`,
          suggestion: '检查是否发生死锁、长任务阻塞或未处理的异常对话框',
          stepIndex,
          stateId: state.id,
        },
        'det|process|unresponsive',
      );
      status = 'failed';
      reason = '应用主线程无响应';
      return false;
    }
    return true;
  };

  if (!provider) {
    status = 'failed';
    reason = 'explorer.provider 未配置';
  } else {
    try {
      options.onProgress?.('采集桌面窗口初始状态');
      const initialAbs = path.join(stepDir, 'step-001-before.png');
      const initial = await desktopScreenshot(
        config,
        helper,
        path.join(stepDir, 'desktop-000.json'),
        initialAbs,
      );
      let currentSnapshot = initial.snapshot;
      let currentShot = await getDeps().fs.readFile(initialAbs);
      let currentRel = relativeTo(runDir, initialAbs);
      const initialResult = ensureState(currentSnapshot, 1, currentRel);
      let currentState = initialResult.state;
      currentState.visits += 1;
      recordLogErrors(await collectLogErrors(), currentState, 1);

      if (!recordProcessState(currentSnapshot, currentState, 0)) {
        throw new Error(reason ?? '应用进程状态异常');
      }

      if (explorer.recordVideo) {
        if (!options.video?.enabled) {
          recording = {
            status: 'error',
            keyframes: [],
            reason: options.video?.reason ?? '录屏未启用',
          };
        } else {
          try {
            recorder = await startDesktopRecorder({
              config,
              runDir,
              outputDirAbs: path.join(exploreDir, 'recording'),
              keyframeCount: config.record.keyframes,
              video: options.video,
              onProgress: options.onProgress,
            });
          } catch (error) {
            recording = {
              status: 'error',
              keyframes: [],
              reason: `桌面探索录屏启动失败：${truncate((error as Error).message, 400)}`,
            };
          }
        }
      }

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
        const elements = buildDesktopElements(currentSnapshot, explorer.maxElements);
        const beforeFingerprint = desktopFingerprint(currentSnapshot);

        if (elements.length === 0) {
          steps.push({
            index: stepIndex,
            stateId: currentState.id,
            stateLabel: currentState.label || '初始窗口',
            action: '结束探索（没有可交互控件）',
            actionJson: { kind: 'finish' },
            thought: '当前窗口没有可交互控件，无法继续探索',
            ok: true,
            durationMs: 0,
            url: currentSnapshot.window.title,
            screenshot: currentRel,
            beforeScreenshot: currentRel,
            domFingerprint: beforeFingerprint,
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
          mode: 'desktop',
          baseUrl: '',
          goal: explorer.goal,
          stepIndex,
          budget,
          usage: { steps: steps.length, minutes: Number(elapsedMinutes.toFixed(2)), tokens: usage.tokens },
          url: currentSnapshot.window.title,
          title: currentSnapshot.window.title,
          stateLabel: currentState.label,
          elements,
          desktop: {
            processName: currentSnapshot.process.name,
            pid: currentSnapshot.process.pid,
            responding: currentSnapshot.process.responding,
          },
          history: steps.slice(-10).map((step) => ({
            step: step.index,
            state: step.stateLabel,
            action: step.action,
            outcome: step.error ? `失败：${truncate(step.error, 80)}` : '成功',
          })),
          findings,
          strategyHints,
          screenshotDataUrl: `data:image/png;base64,${currentShot.toString('base64')}`,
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
        if (!currentState.label) currentState.label = plan.stateLabel || '未命名窗口状态';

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
            `auto|${currentState.id}|${finding.type}|${finding.description}`,
          );
        }

        const action = plan.action;
        if (action.kind === 'finish') {
          steps.push({
            index: stepIndex,
            stateId: currentState.id,
            stateLabel: currentState.label || plan.stateLabel || '未命名窗口状态',
            action: '结束探索',
            actionJson: action,
            thought: plan.thought,
            expectation: plan.expectation,
            ok: true,
            durationMs: Date.now() - stepStart,
            url: currentSnapshot.window.title,
            screenshot: currentRel,
            beforeScreenshot: currentRel,
            domFingerprint: beforeFingerprint,
            change: {
              urlChanged: false,
              domChanged: false,
              visualChanged: false,
              networkDelta: 0,
              consoleDelta: 0,
              newPage: false,
            },
            newState: false,
            planner: decision.call,
          });
          finishRequested = true;
          break;
        }

        const beforeStepAbs = path.join(stepDir, `step-${String(stepIndex).padStart(3, '0')}-before.png`);
        await getDeps().fs.writeFile(beforeStepAbs, currentShot);
        const beforeRel = relativeTo(runDir, beforeStepAbs);

        let actionError: string | undefined;
        let windowLost = false;
        let afterSnapshot: DesktopSnapshot = currentSnapshot;
        let afterShot = currentShot;
        let afterRel = currentRel;
        let outcome: DesktopActionOutcome | null = null;

        const afterAbs = path.join(stepDir, `step-${String(stepIndex).padStart(3, '0')}-after.png`);
        const outcomeAbs = path.join(stepDir, `desktop-${String(stepIndex).padStart(3, '0')}-after.json`);

        try {
          if (action.kind === 'wait') {
            await sleep(action.ms ?? 500);
            outcome = await desktopScreenshot(config, helper, outcomeAbs, afterAbs);
          } else if (action.kind === 'click' && action.selector) {
            outcome = await desktopClick(
              config,
              helper,
              outcomeAbs,
              action.selector,
              afterAbs,
              explorer.settleMs,
            );
          } else if (action.kind === 'fill' && action.selector) {
            outcome = await desktopFill(
              config,
              helper,
              outcomeAbs,
              action.selector,
              action.value ?? '',
              afterAbs,
              explorer.settleMs,
            );
          } else if (action.kind === 'press' && action.key) {
            const keys = toSendKeys(action.key);
            if (!keys) throw new Error(`不支持的按键：${action.key}`);
            outcome = await desktopKeys(
              config,
              helper,
              outcomeAbs,
              keys,
              afterAbs,
              explorer.settleMs,
            );
          } else {
            throw new Error(`桌面探索不支持动作：${action.kind}`);
          }
          afterSnapshot = outcome.snapshot;
          afterShot = await getDeps().fs.readFile(afterAbs);
          afterRel = relativeTo(runDir, afterAbs);
        } catch (error) {
          actionError = truncate((error as Error).message, 500);
          try {
            const recovered = await desktopScreenshot(config, helper, outcomeAbs, afterAbs);
            afterSnapshot = recovered.snapshot;
            afterShot = await getDeps().fs.readFile(afterAbs);
            afterRel = relativeTo(runDir, afterAbs);
          } catch (second) {
            windowLost = true;
            const message = truncate((second as Error).message, 500);
            addFinding(
              {
                source: 'deterministic',
                type: 'app_lost',
                severity: 'high',
                description: `第 ${stepIndex} 步动作后无法找到应用窗口：${message}`,
                suggestion: '检查应用是否崩溃、退出或被系统对话框阻断',
                stepIndex,
                stateId: currentState.id,
              },
              `det|app_lost|${stepIndex}`,
            );
            status = 'failed';
            reason = '应用窗口在探索过程中消失';
          }
        }

        const afterFingerprint = desktopFingerprint(afterSnapshot);
        const target = ensureState(afterSnapshot, stepIndex + 1, afterRel);
        if (!windowLost) target.state.visits += 1;
        if (target.state.id !== currentState.id) {
          edges.push({
            from: currentState.id,
            to: target.state.id,
            action: describeExplorerAction(action),
            stepIndex,
          });
        }

        const newLogErrors = await collectLogErrors();
        recordLogErrors(newLogErrors, target.state, stepIndex);

        const change = {
          urlChanged: afterSnapshot.window.title !== currentSnapshot.window.title,
          domChanged: afterFingerprint !== beforeFingerprint,
          visualChanged: bufferHash(afterShot) !== bufferHash(currentShot),
          networkDelta: 0,
          consoleDelta: newLogErrors.length,
          newPage: false,
        };

        if (
          action.kind === 'click'
          && action.selector
          && !actionError
          && !windowLost
          && !change.urlChanged
          && !change.domChanged
        ) {
          const type = controlTypeOf(currentSnapshot, action.selector);
          if (type && NO_EFFECT_TYPES.has(type)) {
            addFinding(
              {
                source: 'autonomous',
                type: 'dead_control',
                severity: 'medium',
                description: `死控件：「${action.selector}」点击后窗口标题与控件树均无变化`,
                evidenceRegion: action.selector,
                suggestion: '检查控件的事件绑定、是否被遮挡或事件是否被阻止；纯视觉反馈无法自动判定',
                stepIndex,
                stateId: currentState.id,
              },
              `auto|dead|${currentState.id}|${action.selector}`,
            );
          }
        }

        if (actionError) {
          actionFailureStreak += 1;
          addFinding(
            {
              source: 'autonomous',
              type: 'action_failed',
              severity: 'medium',
              description: `动作执行失败：${describeExplorerAction(action)}（${actionError}）`,
              evidenceRegion: action.selector,
              suggestion: '检查控件是否已消失、被遮挡或应用是否卡死',
              stepIndex,
              stateId: currentState.id,
            },
            `auto|action|${currentState.id}|${action.selector ?? action.kind}`,
          );
        } else {
          actionFailureStreak = 0;
        }

        const actedElement = action.kind === 'click' || action.kind === 'fill'
          ? elements.find((element) => element.selector === action.selector)
          : undefined;

        steps.push({
          index: stepIndex,
          stateId: currentState.id,
          stateLabel: currentState.label || plan.stateLabel || '未命名窗口状态',
          action: describeExplorerAction(action),
          actionJson: action,
          thought: plan.thought,
          expectation: plan.expectation,
          ok: !actionError,
          durationMs: Date.now() - stepStart,
          url: afterSnapshot.window.title,
          screenshot: afterRel,
          beforeScreenshot: beforeRel,
          domFingerprint: afterFingerprint,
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
          `桌面探索第 ${stepIndex} 步：${steps[stepIndex - 1]!.action}（状态 ${currentState.id} → ${target.state.id}）`,
        );

        if (windowLost) break;
        if (!recordProcessState(afterSnapshot, target.state, stepIndex)) break;
        if (actionFailureStreak >= 3) {
          status = 'failed';
          reason = '连续 3 个动作执行失败，停止探索';
          break;
        }

        currentSnapshot = afterSnapshot;
        currentShot = afterShot;
        currentRel = afterRel;
        if (target.state.id !== currentState.id) {
          currentState = target.state;
        }

        if (steps.length >= budget.maxSteps) {
          status = 'budget_exhausted';
          reason = `达到 ${budget.maxSteps} 步上限`;
          break;
        }
      }
    } catch (error) {
      status = 'failed';
      const message = truncate((error as Error).message ?? String(error), 800);
      if (!reason) reason = message;
      if (states.length === 0) {
        addFinding(
          {
            source: 'deterministic',
            type: 'app_unreachable',
            severity: 'high',
            description: `无法连接桌面应用：${message}`,
            suggestion: '确认应用已启动、窗口标题/进程名匹配，且桌面会话可交互',
          },
          'det|app_unreachable',
        );
      }
    }
  }

  if (recorder) {
    try {
      recording = await recorder.stop();
    } catch (error) {
      recording = {
        status: 'error',
        keyframes: [],
        reason: `桌面探索录屏结束失败：${truncate((error as Error).message, 400)}`,
      };
    }
  }
  if (explorer.recordVideo && !recording) {
    recording = {
      status: 'error',
      keyframes: [],
      reason: reason ?? '桌面探索未进入录屏阶段',
    };
  }

  usage.steps = steps.length;
  usage.minutes = Number(((Date.now() - startedMs) / 60000).toFixed(2));
  usage.tokens = plannerTokens;

  if (finishRequested && status === 'explored') {
    reason = reason ?? '决策模型主动结束探索';
  }

  const outcome = verdictFor(status, findings, reason);
  const reasons = outcome.reasons;
  let baseVerdict = outcome.verdict;
  if (recording?.status === 'error') {
    reasons.push(`探索录屏失败：${recording.reason ?? '未知原因'}`);
    if (baseVerdict !== 'blocked') baseVerdict = 'needs_review';
  }
  const coverage = evaluateCoverage(config, [], { states });
  const finishedAt = nowIso();

  await writeJson(path.join(exploreDir, 'state-graph.json'), {
    schema_version: 'eyeguard.explore-graph/1',
    adapter: 'desktop',
    run_id: options.runId,
    goal: explorer.goal,
    status,
    reason: reason ?? null,
    states,
    edges,
  });
  await writeJson(path.join(exploreDir, 'action-traces.json'), {
    schema_version: 'eyeguard.explore-traces/1',
    adapter: 'desktop',
    run_id: options.runId,
    steps,
  });
  await writeJson(path.join(exploreDir, 'findings.json'), findings);

  const result: ExploreResult = {
    enabled: true,
    adapter: 'desktop',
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
    bugs: [],
    plannerCalls,
    plannerErrors,
    plannerTokens,
    plannerCostUsd,
    coverage,
    recording,
    verdict: baseVerdict,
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
