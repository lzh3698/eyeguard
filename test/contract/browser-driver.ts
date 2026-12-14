import { writeFile } from 'node:fs/promises';
import type { BrowserContext, Page } from 'playwright';

/**
 * 浏览器适配器契约用假驱动（D-301b）。
 *
 * 只实现 runScene 在契约场景中实际用到的页面能力：事件订阅、打开页面、
 * 定位器点击/填写、键盘/滚轮、截图、evaluate 与关闭。所有失败都通过
 * `world.fail` 显式注入，便于验证适配器的错误闭合与资源释放。
 *
 * 这里不模拟真实渲染：截图固定为 1×1 PNG，用于基线安装/比对路径；
 * 视觉、探针、时域等能力由各自专项套件覆盖。
 */

export type BrowserFailure =
  | null
  | 'goto-timeout'
  | 'goto-malformed'
  | 'goto-closed'
  | 'click-timeout'
  | 'click-malformed'
  | 'screenshot-error';

export interface BrowserWorld {
  fail: BrowserFailure;
  url: string;
  clicks: string[];
  keys: string[];
  pageClosed: boolean;
  contextClosed: boolean;
  evaluate: (fn: unknown, arg?: unknown) => unknown;
}

export const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

export function createBrowserWorld(
  overrides: Partial<BrowserWorld> = {},
): BrowserWorld {
  return {
    fail: null,
    url: '',
    clicks: [],
    keys: [],
    pageClosed: false,
    contextClosed: false,
    evaluate: () => undefined,
    ...overrides,
  };
}

class FakeLocator {
  constructor(
    private readonly world: BrowserWorld,
    private readonly selector: string,
  ) {}

  private maybeFail(): void {
    if (this.world.fail === 'click-timeout') {
      throw new Error(`locator.click: Timeout 30000ms exceeded（${this.selector}）`);
    }
    if (this.world.fail === 'click-malformed') {
      // 故意抛非 Error，验证适配器不会因错误对象畸形而崩溃。
      throw { code: 'E_MALFORMED', selector: this.selector };
    }
    if (this.world.fail === 'goto-closed') {
      throw new Error('Target page, context or browser has been closed');
    }
  }

  async click(): Promise<void> {
    this.maybeFail();
    this.world.clicks.push(this.selector);
  }

  async fill(): Promise<void> {
    this.maybeFail();
  }

  async scrollIntoViewIfNeeded(): Promise<void> {
    this.maybeFail();
  }
}

class FakePage {
  private readonly listeners = new Map<string, Set<(payload: unknown) => void>>();

  constructor(
    private readonly world: BrowserWorld,
    private readonly browserContext: BrowserContext,
  ) {}

  setDefaultTimeout(): void {
    // 假驱动不关心超时值，超时由 world.fail 注入。
  }

  on(event: string, listener: (payload: unknown) => void): this {
    const set = this.listeners.get(event) ?? new Set();
    set.add(listener);
    this.listeners.set(event, set);
    return this;
  }

  off(event: string, listener: (payload: unknown) => void): this {
    this.listeners.get(event)?.delete(listener);
    return this;
  }

  async goto(url: string): Promise<void> {
    if (this.world.fail === 'goto-timeout') {
      throw new Error('page.goto: Timeout 30000ms exceeded.');
    }
    if (this.world.fail === 'goto-malformed') {
      throw 'not-an-error';
    }
    if (this.world.fail === 'goto-closed') {
      throw new Error('Target page, context or browser has been closed');
    }
    this.world.url = url;
  }

  async waitForTimeout(ms: number): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve, Math.min(ms, 5)));
  }

  locator(selector: string): { first: () => FakeLocator } {
    const locator = new FakeLocator(this.world, selector);
    return { first: () => locator };
  }

  keyboard = {
    press: async (key: string): Promise<void> => {
      this.world.keys.push(key);
    },
  };

  mouse = {
    wheel: async (): Promise<void> => undefined,
  };

  async screenshot(options?: { path?: string }): Promise<Buffer> {
    if (this.world.fail === 'screenshot-error') {
      throw new Error('screenshot: Target page closed');
    }
    if (options?.path) await writeFile(options.path, PNG_1X1);
    return PNG_1X1;
  }

  async evaluate(fn: unknown, arg?: unknown): Promise<unknown> {
    return this.world.evaluate(fn, arg);
  }

  context(): BrowserContext {
    return this.browserContext;
  }

  async close(): Promise<void> {
    this.world.pageClosed = true;
  }
}

export interface FakeBrowser {
  context: BrowserContext;
  world: BrowserWorld;
}

export function createFakeBrowser(world: BrowserWorld): FakeBrowser {
  let page: FakePage;
  const context = {
    newPage: async (): Promise<Page> => page as unknown as Page,
    close: async (): Promise<void> => {
      world.contextClosed = true;
    },
  } as unknown as BrowserContext;
  page = new FakePage(world, context);
  return { context, world };
}
