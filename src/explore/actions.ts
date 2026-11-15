import type { Page } from 'playwright';
import type { ExplorerAction } from '../types.js';
import { truncate } from '../util.js';

export async function executeExplorerAction(
  page: Page,
  action: ExplorerAction,
  timeoutMs: number,
): Promise<void> {
  switch (action.kind) {
    case 'click':
      await page.locator(action.selector!).first().click({ timeout: timeoutMs });
      return;
    case 'dblclick':
      await page.locator(action.selector!).first().dblclick({ timeout: timeoutMs });
      return;
    case 'fill':
      await page.locator(action.selector!).first().fill(action.value ?? '', { timeout: timeoutMs });
      return;
    case 'press':
      await page.keyboard.press(action.key!);
      return;
    case 'scroll': {
      const amount = action.amount ?? 600;
      await page.mouse.wheel(0, action.direction === 'up' ? -amount : amount);
      return;
    }
    case 'wait':
      await page.waitForTimeout(action.ms ?? 500);
      return;
    case 'goto':
      await page.goto(action.url!, { waitUntil: 'load', timeout: timeoutMs });
      return;
    case 'finish':
      return;
  }
}

export function describeExplorerAction(action: ExplorerAction): string {
  switch (action.kind) {
    case 'click':
      return `点击 ${action.selector}`;
    case 'dblclick':
      return `双击 ${action.selector}`;
    case 'fill':
      return `填写 ${action.selector} = "${truncate(action.value ?? '', 40)}"`;
    case 'press':
      return `按键 ${action.key}`;
    case 'scroll':
      return `滚动 ${action.direction ?? 'down'} ${action.amount ?? 600}px`;
    case 'wait':
      return `等待 ${action.ms ?? 500}ms`;
    case 'goto':
      return `打开 ${action.url}`;
    case 'finish':
      return '结束探索';
  }
}
