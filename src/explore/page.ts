import type { Page } from 'playwright';

const FREEZE_CSS = `*,*::before,*::after{animation-duration:0s!important;animation-delay:0s!important;transition-duration:0s!important;transition-delay:0s!important;caret-color:transparent!important}`;

export async function prepareExplorerPage(page: Page): Promise<void> {
  await page.addInitScript((css: string) => {
    const apply = () => {
      const style = document.createElement('style');
      style.textContent = css;
      document.documentElement.appendChild(style);
    };
    if (document.documentElement) apply();
    else document.addEventListener('DOMContentLoaded', apply, { once: true });
  }, FREEZE_CSS);
}

export async function settle(page: Page, ms: number): Promise<void> {
  if (ms > 0) await page.waitForTimeout(ms);
}

export async function screenshotBuffer(page: Page): Promise<Buffer> {
  return page.screenshot({ animations: 'disabled', caret: 'hide' });
}
