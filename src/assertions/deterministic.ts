import type { Page } from 'playwright';
import type { CaptureResult, CheckResult, CompiledCheck } from '../types.js';
import { evaluateProbeExpr } from '../probe/checks.js';
import { UI_ORACLES_SOURCE } from './ui-oracles.js';
import { GAME_ORACLES_SOURCE } from './game-oracles.js';
import { truncate } from '../util.js';

function baseResult(check: CompiledCheck): CheckResult {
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

export async function executeCheck(
  page: Page | null,
  check: CompiledCheck,
  capture: CaptureResult,
  probeSnapshot?: unknown,
): Promise<CheckResult> {
  const result = baseResult(check);

  if (check.type === 'uncompiled') {
    return { ...result, status: 'uncompiled', detail: check.reason ?? '无法编译' };
  }
  if (check.type === 'subjective') {
    return { ...result, status: 'manual', detail: '主观项，仅列入人工复核，不参与自动结论' };
  }

  if (check.kind === 'probe_expr') {
    const evaluation = evaluateProbeExpr(check.expr ?? '', probeSnapshot);
    return { ...result, status: evaluation.ok ? 'pass' : 'fail', detail: evaluation.detail };
  }

  if (check.kind === 'console_errors_absent') {
    const items = [...capture.consoleErrors, ...capture.pageErrors];
    if (!capture.consoleErrors.length && !capture.pageErrors.length) {
      return { ...result, status: 'pass', detail: '未捕获控制台错误或未捕获异常' };
    }
    const sample = items.slice(0, 3).map((item) => truncate(item.text, 160)).join('；');
    return {
      ...result,
      status: 'fail',
      detail: `${items.length} 条控制台错误/未捕获异常：${sample}`,
    };
  }

  if (check.kind === 'no_network_failures') {
    if (capture.networkFailures.length === 0) {
      return { ...result, status: 'pass', detail: '未捕获网络失败或 4xx/5xx 响应' };
    }
    const sample = capture.networkFailures
      .slice(0, 3)
      .map((item) => `${item.status ?? item.errorText ?? '失败'} ${truncate(item.url, 120)}`)
      .join('；');
    return {
      ...result,
      status: 'fail',
      detail: `${capture.networkFailures.length} 条网络失败/异常响应：${sample}`,
    };
  }

  if (check.kind === 'expr') {
    if (!page || page.isClosed()) {
      return { ...result, status: 'fail', detail: '页面不可用，无法执行断言表达式' };
    }
    try {
      // 回调必须是 async 并 await 表达式结果：页面表达式返回 Promise（如 fetch / 异步 IIFE）时，
      // 同步 Boolean(Promise) 恒为 true，会把真实失败判成通过。
      const evaluation = await page.evaluate(async (input: { source: string; helpers: string; gameHelpers: string }) => {
        const scope = globalThis as unknown as { __eyeguardDomainOraclesReady?: boolean };
        if (!scope.__eyeguardDomainOraclesReady) {
          (0, eval)(input.helpers);
          (0, eval)(input.gameHelpers);
          scope.__eyeguardDomainOraclesReady = true;
        }
        const value = await (0, eval)(input.source);
        let preview: string;
        try {
          preview = typeof value === 'string' ? value : JSON.stringify(value);
        } catch {
          preview = String(value);
        }
        return { ok: Boolean(value), preview: preview ?? String(value) };
      }, { source: check.expr ?? '', helpers: UI_ORACLES_SOURCE, gameHelpers: GAME_ORACLES_SOURCE });
      return {
        ...result,
        status: evaluation.ok ? 'pass' : 'fail',
        detail: `${evaluation.ok ? '通过' : '失败'}，返回值：${truncate(String(evaluation.preview), 240)}`,
      };
    } catch (error) {
      return {
        ...result,
        status: 'fail',
        detail: `断言执行出错：${truncate((error as Error).message, 240)}`,
      };
    }
  }

  return { ...result, status: 'unknown', detail: '未知检查项类型' };
}
