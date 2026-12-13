import { getDeps } from '../deps/index.js';
import path from 'node:path';
import type { BrowserContext, Page } from 'playwright';
import type {
  ChaosExperiment,
  ChaosExperimentKind,
  ChaosResult,
  ChaosStrategy,
  Config,
  ExplorerAction,
  ExplorerElement,
  ExplorerFinding,
  ExplorerStep,
  IssueSeverity,
} from '../types.js';
import { costOfProvider, requestChat, type ChatMessage } from '../vision/chat.js';
import { ensureDir, nowIso, relativeTo, truncate, writeJson } from '../util.js';
import { attachActivity, type ActivityMonitor } from './activity.js';
import { describeExplorerAction, executeExplorerAction } from './actions.js';
import { evaluateInvariants, type InvariantViolation } from './invariants.js';
import { prepareExplorerPage, screenshotBuffer, settle } from './page.js';
import type { FindingTrigger } from './repro.js';
import { chaosSafetyError } from './safety.js';
import { snapshotPage } from './snapshot.js';

export interface ChaosFindingDraft {
  finding: Omit<ExplorerFinding, 'id'>;
  trigger: FindingTrigger;
  sequence: ExplorerAction[];
  stateLabel: string;
  screenshot?: string;
  dedupeKey: string;
}

export interface RunChaosInput {
  config: Config;
  context: BrowserContext;
  runDir: string;
  enabled: boolean;
  steps: ExplorerStep[];
  onProgress?: (message: string) => void;
}

export interface RunChaosOutput {
  result: ChaosResult;
  drafts: ChaosFindingDraft[];
}

interface SessionSpec {
  prefix: ExplorerAction[];
  stateId?: string;
  stateLabel: string;
}

interface Session {
  page: Page;
  monitor: ActivityMonitor;
  spec: SessionSpec;
  sequence: ExplorerAction[];
  elements: ExplorerElement[];
  baselineChecks: Set<string>;
  lastScreenshot?: string;
}

interface ExperimentRun {
  kind: ChaosExperimentKind;
  title: string;
  actions: ExplorerAction[];
}

const SEAM_KEYWORDS = /(领取|优惠|券|加入|添加|提交|保存|切换|开启|关闭|展开|收起|关注|收藏|点赞|复制|删除|清空|结算|支付|确认|同意|勾选)/;
const PASSWORD_HINT = /(密码|password)/i;
const SETTLE_STEP_MS = 80;
const MAX_SESSION_PREFIX = 10;
const MAX_COMPOSER = 2;
const MAX_SEAM = 2;
const MAX_MUTATION = 2;
const MAX_CHAOS_MODE = 1;
const MAX_HYPOTHESIS_ACTIONS = 4;

interface Hypothesis {
  title: string;
  actions: ExplorerAction[];
}

function parseJsonObject(content: string): Record<string, unknown> {
  const fenced = content.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const text = (fenced?.[1] ?? content).trim();
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('响应中没有 JSON 对象');
  const parsed = JSON.parse(text.slice(start, end + 1));
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error('JSON 根节点必须是对象');
  }
  return parsed as Record<string, unknown>;
}

function elementLines(elements: ExplorerElement[]): string {
  return elements
    .map((element) => `- #${element.index} ${element.tag} name=${JSON.stringify(element.name || '(无文本)')} selector=${element.selector}`)
    .join('\n');
}

function parseHypotheses(
  content: string,
  elements: ExplorerElement[],
  limit: number,
): Hypothesis[] {
  const obj = parseJsonObject(content);
  const raw = obj.hypotheses;
  if (!Array.isArray(raw)) throw new Error('hypotheses 必须是数组');
  const allowed = new Set(elements.map((element) => element.selector));
  const hypotheses: Hypothesis[] = [];
  for (const item of raw.slice(0, limit)) {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) continue;
    const record = item as Record<string, unknown>;
    const title = typeof record.title === 'string' && record.title.trim()
      ? truncate(record.title.trim(), 80)
      : '未命名假设';
    const rawActions = Array.isArray(record.actions) ? record.actions : [];
    const actions: ExplorerAction[] = [];
    for (const actionRaw of rawActions.slice(0, MAX_HYPOTHESIS_ACTIONS)) {
      if (typeof actionRaw !== 'object' || actionRaw === null || Array.isArray(actionRaw)) continue;
      const action = actionRaw as Record<string, unknown>;
      const kind = action.type ?? action.kind;
      const selector = typeof action.selector === 'string' ? action.selector : undefined;
      if (kind === 'click' || kind === 'dblclick') {
        if (selector && allowed.has(selector)) actions.push({ kind, selector });
        continue;
      }
      if (kind === 'fill') {
        if (selector && allowed.has(selector)) {
          actions.push({
            kind: 'fill',
            selector,
            value: typeof action.value === 'string' ? truncate(action.value, 200) : '',
          });
        }
        continue;
      }
      if (kind === 'press') {
        if (typeof action.key === 'string') actions.push({ kind: 'press', key: truncate(action.key, 40) });
        continue;
      }
      if (kind === 'wait') {
        const ms = typeof action.ms === 'number' ? action.ms : 300;
        actions.push({ kind: 'wait', ms: Math.min(3000, Math.max(0, Math.round(ms))) });
        continue;
      }
      if (kind === 'scroll') {
        const amount = typeof action.amount === 'number' ? action.amount : 600;
        actions.push({
          kind: 'scroll',
          direction: action.direction === 'up' ? 'up' : 'down',
          amount: Math.min(3000, Math.max(50, Math.round(amount))),
        });
      }
    }
    if (actions.length > 0) hypotheses.push({ title, actions });
  }
  return hypotheses;
}

function experimentActionCount(actions: ExplorerAction[]): number {
  return actions.filter((action) => action.kind !== 'finish').length;
}

function severityForViolation(violation: InvariantViolation): IssueSeverity {
  return violation.type === 'invariant_error' ? 'medium' : 'high';
}

export async function runChaos(input: RunChaosInput): Promise<RunChaosOutput> {
  const config = input.config;
  const chaos = config.explorer.chaos;
  const composerEnabled = config.explorer.allowCombinations;
  const baseBudget = chaos.budget;
  const startedMs = Date.now();
  const experiments: ChaosExperiment[] = [];
  const drafts: ChaosFindingDraft[] = [];
  const dedupe = new Set<string>();
  const usage = { steps: 0, minutes: 0, tokens: 0 };
  let status: ChaosResult['status'] = 'ran';
  let reason: string | undefined;
  let tokens = 0;
  let costUsd: number | undefined;
  let hypotheses = 0;
  let hypothesisErrors = 0;
  let experimentSeq = 0;
  let composerCount = 0;
  let seamCount = 0;
  let mutationCount = 0;
  let chaosModeCount = 0;
  let hypothesisDone = false;

  const result = (extra?: Partial<ChaosResult>): RunChaosOutput => ({
    result: {
      enabled: true,
      status,
      reason,
      budget: baseBudget,
      usage,
      strategies: chaos.strategies,
      composer: composerEnabled,
      hypotheses,
      hypothesisErrors,
      tokens,
      costUsd,
      experiments,
      findings: drafts.length,
      ...extra,
    },
    drafts,
  });

  if (!input.enabled && !composerEnabled) {
    return {
      result: {
        enabled: false,
        status: 'skipped',
        budget: baseBudget,
        usage,
        strategies: chaos.strategies,
        composer: composerEnabled,
        hypotheses: 0,
        hypothesisErrors: 0,
        tokens: 0,
        experiments: [],
        findings: 0,
      },
      drafts: [],
    };
  }

  const safety = chaosSafetyError(config, input.enabled || composerEnabled);
  if (safety) {
    status = 'refused';
    reason = safety;
    return result();
  }

  const provider = config.explorer.provider;
  const chaosDir = path.join(input.runDir, 'explore', 'chaos');
  await ensureDir(chaosDir);
  const budgetExhausted = (message: string): void => {
    status = 'budget_exhausted';
    reason = message;
    input.onProgress?.(`混沌探索停止：${message}`);
  };
  const refreshUsage = (): void => {
    usage.minutes = Number(((Date.now() - startedMs) / 60000).toFixed(2));
    usage.tokens = tokens;
  };
  const overBudget = (actionCount: number): boolean => {
    refreshUsage();
    if (usage.steps + actionCount > baseBudget.maxSteps) {
      budgetExhausted(`达到 ${baseBudget.maxSteps} 个混沌动作上限`);
      return true;
    }
    if (usage.minutes >= baseBudget.maxMinutes) {
      budgetExhausted(`达到 ${baseBudget.maxMinutes} 分钟上限`);
      return true;
    }
    if (usage.tokens >= baseBudget.maxTokens) {
      budgetExhausted(`达到 ${baseBudget.maxTokens} tokens 上限`);
      return true;
    }
    return false;
  };

  const addFinding = (
    session: Session,
    finding: Omit<ExplorerFinding, 'id'>,
    trigger: FindingTrigger,
    dedupeKey: string,
  ): boolean => {
    if (dedupe.has(dedupeKey)) return false;
    dedupe.add(dedupeKey);
    drafts.push({
      finding: { ...finding, source: 'chaos' },
      trigger,
      sequence: [...session.spec.prefix, ...session.sequence],
      stateLabel: session.spec.stateLabel,
      screenshot: session.lastScreenshot,
      dedupeKey,
    });
    return true;
  };

  const executed = input.steps
    .filter((step) => step.actionJson.kind !== 'finish')
    .map((step) => step.actionJson);
  const sessions: SessionSpec[] = [{ prefix: [], stateLabel: '起始状态' }];
  if (executed.length > 0 && executed.length <= MAX_SESSION_PREFIX) {
    const last = input.steps[input.steps.length - 1];
    sessions.push({
      prefix: executed,
      stateLabel: last?.stateLabel ?? '探索结束状态',
    });
  }

  const openSession = async (spec: SessionSpec): Promise<Session | null> => {
    const page = await input.context.newPage();
    const pagesBefore = new Set(input.context.pages());
    page.setDefaultTimeout(config.capture.timeoutMs);
    await prepareExplorerPage(page);
    const monitor = attachActivity(page, config.capture);
    try {
      await page.goto(config.baseUrl, { waitUntil: 'load', timeout: config.capture.timeoutMs });
      await settle(page, Math.min(config.explorer.settleMs, 300));
      for (const action of spec.prefix) {
        await executeExplorerAction(page, action, config.capture.timeoutMs);
        usage.steps += 1;
        await settle(page, Math.min(config.explorer.settleMs, 300));
      }
      await settle(page, Math.min(config.explorer.settleMs, 300));
      const snapshot = await snapshotPage(page, config.explorer.maxElements);
      const baseline = await evaluateInvariants(page, config.explorer.invariantChecks);
      return {
        page,
        monitor,
        spec,
        sequence: [],
        elements: snapshot.elements,
        baselineChecks: new Set(baseline.map((violation) => violation.check)),
      };
    } catch (error) {
      monitor.dispose();
      for (const item of input.context.pages()) {
        if (!pagesBefore.has(item)) await item.close().catch(() => undefined);
      }
      await page.close().catch(() => undefined);
      status = 'error';
      reason = `打开混沌会话失败：${truncate((error as Error).message, 300)}`;
      return null;
    }
  };

  const closeSession = async (session: Session): Promise<void> => {
    session.monitor.dispose();
    await session.page.close().catch(() => undefined);
  };

  const recordExperiment = async (
    session: Session,
    run: ExperimentRun,
  ): Promise<void> => {
    const actionCount = experimentActionCount(run.actions);
    if (overBudget(actionCount)) return;
    experimentSeq += 1;
    const id = `CH-${String(experimentSeq).padStart(3, '0')}`;
    const started = Date.now();
    session.lastScreenshot = undefined;
    const mark = session.monitor.mark();
    const executedActions: ExplorerAction[] = [];
    let ok = true;
    let errorText: string | undefined;

    for (const action of run.actions) {
      if (action.kind === 'finish') continue;
      try {
        await executeExplorerAction(session.page, action, config.capture.timeoutMs);
        executedActions.push(action);
        session.sequence.push(action);
        usage.steps += 1;
        await settle(session.page, SETTLE_STEP_MS);
      } catch (error) {
        executedActions.push(action);
        session.sequence.push(action);
        usage.steps += 1;
        ok = false;
        errorText = truncate((error as Error).message, 300);
        break;
      }
    }

    await settle(session.page, Math.min(config.explorer.settleMs, 500));
    const shot = await screenshotBuffer(session.page).catch(() => null);
    let screenshotRel: string | undefined;
    if (shot) {
      const name = `${id.toLowerCase()}-after.png`;
      await getDeps().fs.writeFile(path.join(chaosDir, name), shot);
      screenshotRel = relativeTo(input.runDir, path.join(chaosDir, name));
      session.lastScreenshot = screenshotRel;
    }

    const delta = session.monitor.since(mark);
    let findingCount = 0;
    const location = `执行：${executedActions.map((action) => describeExplorerAction(action)).join(' → ')}`;

    for (const item of delta.consoleErrors) {
      const key = `chaos|console|${item.text}`;
      if (addFinding(session, {
        source: 'chaos',
        type: 'console_error',
        severity: 'high',
        description: `混沌交互触发控制台错误：${truncate(item.text, 400)}`,
        suggestion: '在异常输入或快速重复操作下补齐校验与错误处理',
        stateId: session.spec.stateId,
      }, { signal: 'console_error', actionDepth: 0, matchText: item.text }, key)) {
        findingCount += 1;
      }
    }
    for (const item of delta.pageErrors) {
      const key = `chaos|pageerror|${item.text}`;
      if (addFinding(session, {
        source: 'chaos',
        type: 'page_error',
        severity: 'high',
        description: `混沌交互触发页面异常：${truncate(item.text, 400)}`,
        suggestion: '为异步回调与快速重复操作增加防重入保护',
        stateId: session.spec.stateId,
      }, { signal: 'page_error', actionDepth: 0, matchText: item.text }, key)) {
        findingCount += 1;
      }
    }
    for (const item of delta.networkFailures) {
      const key = `chaos|network|${item.url}|${item.status ?? item.errorText ?? ''}`;
      if (addFinding(session, {
        source: 'chaos',
        type: 'network_failure',
        severity: 'high',
        description: `混沌交互触发网络失败：${String(item.status ?? item.errorText ?? '失败')} ${item.url}`,
        stateId: session.spec.stateId,
      }, { signal: 'network_failure', actionDepth: 0, matchText: item.url }, key)) {
        findingCount += 1;
      }
    }
    for (const item of delta.dialogs) {
      const key = `chaos|dialog|${item.message}`;
      if (addFinding(session, {
        source: 'chaos',
        type: 'unexpected_dialog',
        severity: 'medium',
        description: `混沌交互触发意外弹窗（${item.type}）：${truncate(item.message, 300)}`,
        suggestion: '确认弹窗是否应被快速重复操作触发',
        stateId: session.spec.stateId,
      }, { signal: 'dialog', actionDepth: 0, matchText: item.message }, key)) {
        findingCount += 1;
      }
    }

    const violations = await evaluateInvariants(session.page, config.explorer.invariantChecks);
    for (const violation of violations) {
      if (session.baselineChecks.has(violation.check)) continue;
      const key = `chaos|inv|${violation.check}|${violation.description}`;
      if (addFinding(session, {
        source: 'chaos',
        type: violation.type,
        severity: severityForViolation(violation),
        description: violation.description,
        suggestion: violation.suggestion,
        stateId: session.spec.stateId,
      }, { signal: 'invariant', actionDepth: 0, check: violation.check }, key)) {
        findingCount += 1;
      }
    }

    experiments.push({
      id,
      strategy: run.kind,
      title: run.title,
      stateId: session.spec.stateId,
      stateLabel: session.spec.stateLabel,
      actions: executedActions.map((action) => describeExplorerAction(action)),
      ok,
      error: ok ? undefined : `${location}（${errorText ?? '动作失败'}）`,
      durationMs: Date.now() - started,
      url: session.page.url(),
      screenshot: screenshotRel,
      findingCount,
    });
    refreshUsage();
    input.onProgress?.(
      `混沌实验 ${id}（${run.kind}）：${run.title}${findingCount > 0 ? ` · ${findingCount} 个新发现` : ''}`,
    );
  };

  for (const spec of sessions) {
    if (status !== 'ran') break;
    if (overBudget(0)) break;
    const session = await openSession(spec);    if (!session) break;
    try {
      const actionCandidates = session.elements.filter(
        (element) => ['button', 'a', 'summary'].includes(element.tag)
          || element.role === 'button'
          || element.role === 'link',
      );
      const seamCandidates = actionCandidates.filter((element) => SEAM_KEYWORDS.test(element.name));
      const inputs = session.elements.filter(
        (element) => (element.tag === 'input' || element.tag === 'textarea')
          && !PASSWORD_HINT.test(element.name),
      );

      if (composerEnabled && composerCount < MAX_COMPOSER) {
        const target = seamCandidates[0] ?? actionCandidates[0];
        if (target) {
          composerCount += 1;
          await recordExperiment(session, {
            kind: 'composer',
            title: `组合动作：快速双击「${target.name || target.selector}」`,
            actions: [
              { kind: 'dblclick', selector: target.selector },
              { kind: 'wait', ms: 400 },
            ],
          });
        }
      }
      if (composerEnabled && composerCount < MAX_COMPOSER) {
        const toggle = actionCandidates.find(
          (element) => element.tag === 'button'
            && !SEAM_KEYWORDS.test(element.name)
            && (!seamCandidates[0] || element.selector !== seamCandidates[0].selector),
        );
        if (toggle) {
          composerCount += 1;
          await recordExperiment(session, {
            kind: 'composer',
            title: `组合动作：开合切换「${toggle.name || toggle.selector}」`,
            actions: [
              { kind: 'click', selector: toggle.selector },
              { kind: 'wait', ms: 150 },
              { kind: 'click', selector: toggle.selector },
              { kind: 'wait', ms: 300 },
            ],
          });
        }
      }

      if (chaos.strategies.includes('seam_probe')) {
        for (const target of seamCandidates) {
          if (seamCount >= MAX_SEAM || status !== 'ran') break;
          seamCount += 1;
          await recordExperiment(session, {
            kind: 'seam_probe',
            title: `接缝探测：连续点击「${target.name || target.selector}」`,
            actions: [
              { kind: 'click', selector: target.selector },
              { kind: 'wait', ms: 120 },
              { kind: 'click', selector: target.selector },
              { kind: 'wait', ms: 350 },
            ],
          });
        }
      }

      if (chaos.strategies.includes('chaos_mode') && chaosModeCount < MAX_CHAOS_MODE) {
        const target = actionCandidates[actionCandidates.length - 1];
        if (target) {
          chaosModeCount += 1;
          await recordExperiment(session, {
            kind: 'chaos_mode',
            title: `混沌模式：对「${target.name || target.selector}」连续快速点击`,
            actions: [
              { kind: 'click', selector: target.selector },
              { kind: 'wait', ms: 80 },
              { kind: 'click', selector: target.selector },
              { kind: 'wait', ms: 80 },
              { kind: 'click', selector: target.selector },
              { kind: 'wait', ms: 300 },
            ],
          });
        }
      }

      if (chaos.strategies.includes('mutation')) {
        for (const target of inputs) {
          if (mutationCount >= MAX_MUTATION || status !== 'ran') break;
          mutationCount += 1;
          const boundary = target.name.includes('电话')
            ? '1'.repeat(240)
            : `${'长'.repeat(120)}<script>alert(1)</script>`;
          await recordExperiment(session, {
            kind: 'mutation',
            title: `输入变异：「${target.name || target.selector}」写入边界值`,
            actions: [
              { kind: 'fill', selector: target.selector, value: boundary },
              { kind: 'wait', ms: 300 },
            ],
          });
        }
      }

      if (
        chaos.strategies.includes('llm_hypothesis')
        && provider
        && !hypothesisDone
        && chaos.maxHypotheses > 0
        && status === 'ran'
      ) {
        hypothesisDone = true;
        refreshUsage();
        if (usage.tokens >= baseBudget.maxTokens) {
          budgetExhausted(`达到 ${baseBudget.maxTokens} tokens 上限`);
        } else {
          try {
            const snapshot = await snapshotPage(session.page, config.explorer.maxElements);
            const shot = await screenshotBuffer(session.page);
            const messages: ChatMessage[] = [
              {
                role: 'system',
                content: `你是「火眼 EyeGuard」的混沌假设生成器。基于当前页面截图、URL 与可见元素，提出最多 ${chaos.maxHypotheses} 条可安全执行的破坏性假设，用来暴露状态竞争、重复提交、边界输入等问题。
只输出一个 JSON 对象，不要输出任何其他文字：
{"hypotheses":[{"title":"中文短标题","reason":"为什么可疑","actions":[{"type":"click|dblclick|fill|press|scroll|wait","selector":"<快照中的 selector>","value":"可选","key":"可选","ms":300}]}]}
规则：
1. selector 必须来自元素快照，禁止编造。
2. 每条假设最多 ${MAX_HYPOTHESIS_ACTIONS} 个动作。
3. 禁止 goto、删除数据、支付、退出登录、上传文件，禁止离开当前站点。
4. 无法提出有效假设时输出 {"hypotheses":[]}。`,
              },
              {
                role: 'user',
                content: [
                  {
                    type: 'text',
                    text: `当前 URL：${snapshot.url}\n页面标题：${snapshot.title}\n可见交互元素：\n${elementLines(snapshot.elements) || '（没有可交互元素）'}\n\n请给出假设。`,
                  },
                  { type: 'image_url', image_url: { url: `data:image/png;base64,${shot.toString('base64')}` } },
                ],
              },
            ];
            const raw = await requestChat(provider, messages, provider.timeoutMs, '混沌假设模型');
            if (raw.usage) tokens += raw.usage.totalTokens;
            const cost = costOfProvider(provider, raw.usage);
            if (cost !== undefined) costUsd = (costUsd ?? 0) + cost;
            const parsed = parseHypotheses(raw.content, snapshot.elements, chaos.maxHypotheses);
            hypotheses = parsed.length;
            for (const hypothesis of parsed) {
              if (status !== 'ran') break;
              await recordExperiment(session, {
                kind: 'llm_hypothesis',
                title: `LLM 假设：${hypothesis.title}`,
                actions: hypothesis.actions,
              });
            }
            if (hypotheses === 0) {
              input.onProgress?.('混沌假设模型没有提出可执行假设');
            }
          } catch (error) {
            hypothesisErrors += 1;
            status = 'error';
            reason = `混沌假设生成失败：${truncate((error as Error).message, 300)}`;
            input.onProgress?.(`混沌假设生成失败：${truncate((error as Error).message, 200)}`);
          }
        }
      }
    } finally {
      await closeSession(session);
      refreshUsage();
    }
  }

  refreshUsage();
  await writeJson(path.join(input.runDir, 'explore', 'chaos-traces.json'), {
    schema_version: 'eyeguard.chaos-traces/1',
    generated_at: nowIso(),
    status,
    reason: reason ?? null,
    budget: baseBudget,
    usage,
    strategies: chaos.strategies,
    composer: composerEnabled,
    hypotheses,
    hypothesis_errors: hypothesisErrors,
    tokens,
    cost_usd: costUsd ?? null,
    experiments,
    findings: drafts.map((draft) => ({
      type: draft.finding.type,
      severity: draft.finding.severity,
      description: draft.finding.description,
      state: draft.stateLabel,
      sequence: draft.sequence.map((action) => describeExplorerAction(action)),
      trigger: draft.trigger.signal,
      check: draft.trigger.check ?? null,
    })),
  });

  const finalStatus: string = status;
  if (finalStatus === 'budget_exhausted' || finalStatus === 'error') {
    input.onProgress?.(`混沌探索未完整完成：${reason ?? finalStatus}`);
  }

  return result();
}

export const CHAOS_STRATEGY_LABELS: Record<ChaosStrategy, string> = {
  mutation: '输入变异',
  chaos_mode: '混沌模式',
  seam_probe: '接缝探测',
  llm_hypothesis: 'LLM 假设',
};
