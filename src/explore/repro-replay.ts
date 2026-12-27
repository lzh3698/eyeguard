import type { BrowserContext, Page, Request } from 'playwright';
import type { Config, ExplorerAction } from '../types.js';
import { truncate } from '../util.js';
import { attachActivity, type ActivityMark, type ActivityMonitor } from './activity.js';
import { describeExplorerAction, executeExplorerAction } from './actions.js';
import { evaluateInvariants } from './invariants.js';
import { prepareExplorerPage, screenshotBuffer, settle } from './page.js';
import { bufferHash, snapshotPage } from './snapshot.js';
import type {
  FindingTrigger,
  ReplayAttempt,
  ReproBudget,
  ReproResult,
} from './repro-types.js';

export const MAX_PATH = 12;
export const MAX_SEQUENCE = 20;
const MAX_REQUESTS = 200;

export interface ReplayRouting {
  config: Config;
  context: BrowserContext;
  trigger: FindingTrigger;
}

export interface ReplayAttemptInput extends ReplayRouting {
  run: number;
  phase: ReplayAttempt['phase'];
  mode: ReplayAttempt['mode'];
  prefix?: ExplorerAction[];
  probe?: ExplorerAction;
  sequence?: ExplorerAction[];
  budget: ReproBudget;
  captureScreenshot: boolean;
}

interface DeadContext {
  beforeMark: ActivityMark;
  beforeUrl: string;
  beforeShot: Buffer;
  beforeSnapshot: Awaited<ReturnType<typeof snapshotPage>>;
  pageCountBefore: number;
}

interface EvaluableContext {
  config: Config;
  context: BrowserContext;
  page: Page;
  monitor: ActivityMonitor;
  trigger: FindingTrigger;
  dead?: DeadContext;
}

async function evaluateSignal(input: EvaluableContext): Promise<ReproResult> {
  const { config, context, page, monitor, trigger, dead } = input;
  if (trigger.signal === 'dead_button') {
    if (!dead) return 'not_reproduced';
    const afterShot = await screenshotBuffer(page);
    const afterSnapshot = await snapshotPage(page, config.explorer.maxElements);
    const delta = monitor.since(dead.beforeMark);
    const newPage = context.pages().filter((item) => !item.isClosed()).length > dead.pageCountBefore;
    const changed = page.url() !== dead.beforeUrl
      || afterSnapshot.fingerprint !== dead.beforeSnapshot.fingerprint
      || bufferHash(afterShot) !== bufferHash(dead.beforeShot)
      || delta.requests > 0
      || delta.networkFailures.length > 0
      || delta.consoleErrors.length > 0
      || delta.pageErrors.length > 0
      || delta.dialogs.length > 0
      || newPage;
    return changed ? 'not_reproduced' : 'reproduced';
  }
  if (trigger.signal === 'console_error') {
    const match = trigger.matchText ?? '';
    return monitor.result().consoleErrors.some((item) => item.text.includes(match))
      ? 'reproduced'
      : 'not_reproduced';
  }
  if (trigger.signal === 'page_error') {
    const match = trigger.matchText ?? '';
    return monitor.result().pageErrors.some((item) => item.text.includes(match))
      ? 'reproduced'
      : 'not_reproduced';
  }
  if (trigger.signal === 'network_failure') {
    const match = trigger.matchText ?? '';
    return monitor.result().networkFailures.some((item) => item.url.includes(match))
      ? 'reproduced'
      : 'not_reproduced';
  }
  if (trigger.signal === 'dialog') {
    const match = trigger.matchText ?? '';
    return monitor.dialogs().some((item) => item.message.includes(match))
      ? 'reproduced'
      : 'not_reproduced';
  }
  if (trigger.signal === 'invariant' && trigger.check) {
    const violations = await evaluateInvariants(page, [trigger.check]);
    return violations.length > 0 ? 'reproduced' : 'not_reproduced';
  }
  return 'not_reproduced';
}

export async function runReplayAttempt(input: ReplayAttemptInput): Promise<ReplayAttempt> {
  const sequence = input.mode === 'sequence' ? input.sequence ?? [] : undefined;
  const prefix = input.mode === 'path' ? input.prefix ?? [] : undefined;
  const actions = input.mode === 'sequence' ? [...sequence!] : [...prefix!];
  if (input.probe) actions.push(input.probe);
  const attempt: ReplayAttempt = {
    run: input.run,
    phase: input.phase,
    mode: input.mode,
    actions: actions.map((action) => describeExplorerAction(action)),
    result: 'not_reproduced',
    durationMs: 0,
    stepsExecuted: 0,
    consoleErrors: [],
    pageErrors: [],
    networkFailures: [],
    dialogs: [],
    requests: [],
    warnings: [],
  };
  if (input.budget.remaining <= 0) {
    attempt.result = 'budget';
    return attempt;
  }
  input.budget.remaining -= 1;
  const started = Date.now();
  const { config, context, trigger } = input;
  const replaySettle = Math.min(config.explorer.settleMs, 300);
  let page: Page | null = null;
  let monitor: ActivityMonitor | null = null;
  const pagesBefore = new Set<Page>();
  let pageCountBefore = 0;
  let result: ReproResult = 'not_reproduced';
  const requestHandler = (request: Request): void => {
    if (attempt.requests.length >= MAX_REQUESTS) return;
    try {
      attempt.requests.push({
        method: request.method(),
        url: truncate(request.url(), 500),
        resourceType: request.resourceType(),
      });
    } catch {
      // 页面关闭过程中请求对象可能不可用，忽略单条请求日志
    }
  };

  try {
    page = await context.newPage();
    for (const item of context.pages()) pagesBefore.add(item);
    pageCountBefore = pagesBefore.size;
    page.setDefaultTimeout(config.capture.timeoutMs);
    await prepareExplorerPage(page);
    monitor = attachActivity(page, config.capture);
    page.on('request', requestHandler);

    await page.goto(config.baseUrl, { waitUntil: 'load', timeout: config.capture.timeoutMs });
    await settle(page, 150);

    if (input.mode === 'sequence') {
      if (!sequence || sequence.length === 0 || sequence.length > MAX_SEQUENCE) {
        result = 'not_reproduced';
      } else {
        let failed = false;
        for (const action of sequence) {
          if (action.kind === 'finish') continue;
          try {
            await executeExplorerAction(page, action, config.capture.timeoutMs);
            attempt.stepsExecuted += 1;
          } catch (error) {
            attempt.error = truncate((error as Error).message, 400);
            failed = true;
            break;
          }
          await settle(page, replaySettle);
        }
        if (!failed) result = await evaluateSignal({ config, context, page, monitor, trigger });
      }
    } else {
      let failed = false;
      for (const action of prefix!) {
        if (action.kind === 'finish') continue;
        try {
          await executeExplorerAction(page, action, config.capture.timeoutMs);
          attempt.stepsExecuted += 1;
        } catch (error) {
          attempt.error = truncate((error as Error).message, 400);
          failed = true;
          break;
        }
        await settle(page, replaySettle);
      }
      if (!failed) {
        if (input.probe && trigger.signal === 'dead_button' && input.probe.selector) {
          const target = page.locator(input.probe.selector).first();
          await target.focus({ timeout: 1000 }).catch(() => undefined);
          const box = await target.boundingBox().catch(() => null);
          if (box) {
            await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
            await settle(page, 50);
          }
        }
        const beforeMark = monitor.mark();
        const beforeUrl = page.url();
        const beforeShot = await screenshotBuffer(page);
        const beforeSnapshot = await snapshotPage(page, config.explorer.maxElements);
        const dead: DeadContext = {
          beforeMark,
          beforeUrl,
          beforeShot,
          beforeSnapshot,
          pageCountBefore,
        };
        if (input.probe) {
          let probeError: string | undefined;
          try {
            await executeExplorerAction(page, input.probe, config.capture.timeoutMs);
            attempt.stepsExecuted += 1;
          } catch (error) {
            probeError = truncate((error as Error).message, 400);
            attempt.error = probeError;
          }
          await settle(page, replaySettle);
          if (trigger.signal === 'action_failed') {
            result = probeError ? 'reproduced' : 'not_reproduced';
          } else if (probeError) {
            result = 'not_reproduced';
          } else {
            result = await evaluateSignal({ config, context, page, monitor, trigger, dead });
          }
        } else {
          result = await evaluateSignal({ config, context, page, monitor, trigger, dead });
        }
      }
    }
  } catch (error) {
    attempt.error = truncate((error as Error).message, 400);
    result = 'not_reproduced';
  } finally {
    if (monitor) {
      try {
        const final = monitor.result();
        attempt.consoleErrors = [...final.consoleErrors];
        attempt.pageErrors = [...final.pageErrors];
        attempt.networkFailures = [...final.networkFailures];
        attempt.warnings = [...final.warnings];
        attempt.dialogs = monitor.dialogs();
      } catch {
        // 采集器清理异常不影响复现结论
      }
      try {
        monitor.dispose();
      } catch {
        // 清理失败不影响复现结论
      }
    }
    if (page) {
      try {
        attempt.url = page.url();
      } catch {
        // 页面可能已关闭
      }
      if (input.captureScreenshot) {
        try {
          attempt.screenshot = await screenshotBuffer(page);
        } catch {
          // 截图失败时保留其余证据
        }
      }
      try {
        page.off('request', requestHandler);
      } catch {
        // 页面已关闭时监听器自动释放
      }
    }
    try {
      for (const item of context.pages()) {
        if (!pagesBefore.has(item)) await item.close().catch(() => undefined);
      }
      if (page) await page.close().catch(() => undefined);
    } catch {
      // 浏览器上下文可能已关闭，清理失败不影响复现结论
    }
    attempt.durationMs = Date.now() - started;
  }
  attempt.result = result;
  return attempt;
}
