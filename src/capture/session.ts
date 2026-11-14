import type { ConsoleMessage, Page, Request, Response } from 'playwright';
import type { CaptureConfig, CaptureResult } from '../types.js';
import { truncate } from '../util.js';

const MAX_ITEMS = 100;

export interface CaptureCollector {
  result: CaptureResult;
  dispose(): void;
}

function isIgnored(url: string, patterns: string[]): boolean {
  for (const pattern of patterns) {
    try {
      if (new RegExp(pattern).test(url)) return true;
    } catch {
      if (url.includes(pattern)) return true;
    }
  }
  return false;
}

export function attachCapture(page: Page, config: CaptureConfig): CaptureCollector {
  const result: CaptureResult = {
    consoleErrors: [],
    pageErrors: [],
    networkFailures: [],
    warnings: [],
  };
  const consoleKeys = new Set<string>();
  const pageErrorKeys = new Set<string>();
  const networkKeys = new Set<string>();
  let ignoredNetworkCount = 0;

  const onConsole = (message: ConsoleMessage): void => {
    if (message.type() !== 'error') return;
    const text = message.text();
    const location = message.location();
    const locationText = location.url ? `${location.url}:${location.lineNumber ?? 0}` : undefined;
    const key = `${text}\u0000${locationText ?? ''}`;
    if (consoleKeys.has(key)) return;
    if (result.consoleErrors.length >= MAX_ITEMS) {
      result.warnings.push(`控制台错误超过 ${MAX_ITEMS} 条，已截断`);
      consoleKeys.add(key);
      return;
    }
    consoleKeys.add(key);
    result.consoleErrors.push({ text: truncate(text, 2000), location: locationText });
  };

  const onPageError = (error: Error): void => {
    const key = error.message;
    if (pageErrorKeys.has(key)) return;
    if (result.pageErrors.length >= MAX_ITEMS) {
      result.warnings.push(`未捕获异常超过 ${MAX_ITEMS} 条，已截断`);
      pageErrorKeys.add(key);
      return;
    }
    pageErrorKeys.add(key);
    result.pageErrors.push({
      text: truncate(error.message, 2000),
      stack: error.stack ? truncate(error.stack, 4000) : undefined,
    });
  };

  const onResponse = (response: Response): void => {
    const status = response.status();
    if (status < 400) return;
    const url = response.url();
    if (isIgnored(url, config.ignoreNetworkPatterns)) {
      ignoredNetworkCount += 1;
      return;
    }
    const key = `${status}\u0000${url}`;
    if (networkKeys.has(key)) return;
    if (result.networkFailures.length >= MAX_ITEMS) {
      result.warnings.push(`网络异常超过 ${MAX_ITEMS} 条，已截断`);
      networkKeys.add(key);
      return;
    }
    networkKeys.add(key);
    result.networkFailures.push({
      url: truncate(url, 2000),
      kind: 'http_error',
      status,
      resourceType: response.request().resourceType(),
    });
  };

  const onRequestFailed = (request: Request): void => {
    const url = request.url();
    if (isIgnored(url, config.ignoreNetworkPatterns)) {
      ignoredNetworkCount += 1;
      return;
    }
    const errorText = request.failure()?.errorText ?? 'request failed';
    const key = `${errorText}\u0000${url}`;
    if (networkKeys.has(key)) return;
    if (result.networkFailures.length >= MAX_ITEMS) {
      result.warnings.push(`网络异常超过 ${MAX_ITEMS} 条，已截断`);
      networkKeys.add(key);
      return;
    }
    networkKeys.add(key);
    result.networkFailures.push({
      url: truncate(url, 2000),
      kind: 'request_failed',
      errorText,
      resourceType: request.resourceType(),
    });
  };

  page.on('console', onConsole);
  page.on('pageerror', onPageError);
  page.on('response', onResponse);
  page.on('requestfailed', onRequestFailed);

  return {
    result,
    dispose(): void {
      page.off('console', onConsole);
      page.off('pageerror', onPageError);
      page.off('response', onResponse);
      page.off('requestfailed', onRequestFailed);
      if (ignoredNetworkCount > 0) {
        result.warnings.push(`按忽略规则跳过 ${ignoredNetworkCount} 条网络事件`);
      }
    },
  };
}
