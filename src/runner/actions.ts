import type { Page } from 'playwright';
import path from 'node:path';
import type { ActionConfig, Config, TraversalDimension } from '../types.js';
import { relativeTo, safeSegment, toPosix } from '../util.js';

export interface ActionContext {
  config: Config;
  sceneDir: string;
  runDir: string;
  screenshotCounts: Map<string, number>;
}

export interface ActionOutcome {
  screenshot?: string;
  screenshotAbs?: string;
}

export function describeAction(action: ActionConfig, dimension?: TraversalDimension): string {
  switch (action.kind) {
    case 'goto':
      return `打开 ${action.url}`;
    case 'wait':
      return `等待 ${action.ms}ms`;
    case 'screenshot':
      return `截图 ${action.name}`;
    case 'click':
      return `点击 ${action.selector}`;
    case 'fill':
      return `填写 ${action.selector}`;
    case 'press':
      return `按键 ${action.key}`;
    case 'scroll':
      return action.selector ? `滚动到 ${action.selector}` : `滚动 ${action.x},${action.y}`;
    case 'assert':
      return `断言动作：${action.text}`;
    case 'frames':
      return `采样 ${action.count ?? '默认'} 帧（间隔 ${action.intervalMs ?? '默认'}ms）`;
    case 'timeline':
      if (action.mode === 'screencast') {
        return `CDP screencast 时序采样 ${action.durationMs ?? '默认'}ms`;
      }
      return `时序采样 ${action.durationMs ?? '默认'}ms（${action.mode ?? '默认模式'} ${action.fps ?? '默认'}fps）`;
    case 'probe':
      return dimension === '3d'
        ? `采集 3D 引擎探针${action.name ? ` ${action.name}` : ''}`
        : `采集引擎探针${action.name ? ` ${action.name}` : ''}`;
    case 'probe_series':
      return `探针数值序列 ${action.durationMs}ms / 间隔 ${action.intervalMs}ms（${action.watch.length} 条路径）`;
    case 'replay_consistency':
      return `重放一致性检验 ${action.runs} 次 × ${action.frames} 帧（${action.fps}fps，种子 ${action.seed}）`;
    case 'scripted_check':
      return `剧本断言 ${action.expectations.length} 项（${action.frames} 帧 ${action.fps}fps）`;
    case 'traverse':
      if (dimension === '3d') {
        if (action.mode === 'vlm') return `3D VLM 目标驱动游历（最多 ${action.steps} 步）`;
        return action.mode === 'path'
          ? `3D 导航网格路径游历 ${action.path ?? ''}（最多 ${action.steps} 步）`
          : `3D 导航网格随机游历 ${action.steps} 步`;
      }
      return action.mode === 'path'
        ? `脚本路径游历 ${action.path ?? ''}（最多 ${action.steps} 步）`
        : `2D 网格随机游历 ${action.steps} 步`;
    case 'request':
      return `request ${action.method} ${action.url}`;
    case 'exec':
      return `exec ${action.command}`;
    case 'library_run':
      return `library_run ${action.command ?? '（默认测试命令）'}`;
    case 'load':
      return `load ${action.method ?? '默认方法'} ${action.path ?? '默认路径'}`;
    case 'frame':
      return `frame ${action.send}`;
    case 'hil_power':
      return `HIL 掉电 ${action.offMs}ms`;
    case 'hil_firmware':
      return `HIL 固件 ${action.action} ${action.version}`;
    case 'unsupported':
      return `不支持的动作：${action.reason}`;
  }
}

function resolveUrl(baseUrl: string, target: string): string {
  if (/^(https?|file):/i.test(target)) return target;
  return new URL(target, baseUrl).toString();
}

async function stabilize(page: Page): Promise<void> {
  await page.evaluate(() => {
    const id = '__eyeguard_stabilize__';
    if (!document.getElementById(id)) {
      const style = document.createElement('style');
      style.id = id;
      style.textContent = `*,*::before,*::after{animation:none!important;transition:none!important;caret-color:transparent!important}`;
      document.head.appendChild(style);
    }
  });
  await page.evaluate(async () => {
    if (document.fonts?.ready) await document.fonts.ready;
    await new Promise<void>((resolve) => {
      // rAF 被剧本/重放钩子接管或页面被节流时不再回调，超时兜底避免截图永久挂起
      const timer = setTimeout(() => resolve(), 800);
      requestAnimationFrame(() => requestAnimationFrame(() => {
        clearTimeout(timer);
        resolve();
      }));
    });
  });
  await page.waitForTimeout(50);
}

function uniqueScreenshotName(rawName: string, counts: Map<string, number>): string {
  let base = safeSegment(rawName);
  if (base === 'current') base = 'current-shot';
  // 记录的是“最终文件名”而不是基准名：否则显式写 a-2 时会与自动生成的 a-2 撞名，
  // 后者覆盖前者且 screenshots 数组出现重复路径，证据链缺图。
  let name = base;
  let suffix = 1;
  while (counts.has(name)) {
    suffix += 1;
    name = `${base}-${suffix}`;
  }
  counts.set(name, 1);
  return name;
}

export async function executeAction(page: Page, action: ActionConfig, context: ActionContext): Promise<ActionOutcome> {
  const timeout = context.config.capture.timeoutMs;

  switch (action.kind) {
    case 'goto':
      await page.goto(resolveUrl(context.config.baseUrl, action.url), {
        waitUntil: 'load',
        timeout,
      });
      return {};
    case 'wait':
      await page.waitForTimeout(action.ms);
      return {};
    case 'screenshot': {
      if (context.config.capture.stabilize) await stabilize(page);
      const name = uniqueScreenshotName(action.name, context.screenshotCounts);
      const absolute = path.join(context.sceneDir, `${name}.png`);
      await page.screenshot({
        path: absolute,
        fullPage: context.config.capture.fullPage,
        animations: 'disabled',
        caret: 'hide',
      });
      return {
        screenshot: toPosix(relativeTo(context.runDir, absolute)),
        screenshotAbs: absolute,
      };
    }
    case 'click':
      await page.locator(action.selector).first().click({ timeout });
      return {};
    case 'fill':
      await page.locator(action.selector).first().fill(action.value, { timeout });
      return {};
    case 'press':
      await page.keyboard.press(action.key);
      return {};
    case 'scroll':
      if (action.selector) {
        await page.locator(action.selector).first().scrollIntoViewIfNeeded({ timeout });
      } else {
        await page.mouse.wheel(action.x, action.y);
        await page.waitForTimeout(200);
      }
      return {};
    case 'assert':
      return {};
    case 'frames':
      throw new Error('frames 动作由场景运行器直接处理');
    case 'timeline':
      throw new Error('timeline 动作由场景运行器直接处理');
    case 'probe':
      throw new Error('probe 动作由场景运行器直接处理');
    case 'probe_series':
      throw new Error('probe_series 动作由场景运行器直接处理');
    case 'replay_consistency':
      throw new Error('replay_consistency 动作由场景运行器直接处理');
    case 'scripted_check':
      throw new Error('scripted_check 动作由场景运行器直接处理');
    case 'traverse':
      throw new Error('traverse 动作由场景运行器直接处理');
    case 'request':
      throw new Error('request 动作仅 api 适配器支持');
    case 'exec':
      throw new Error('exec 动作仅 cli 适配器支持');
    case 'library_run':
      throw new Error('library_run 动作仅 library 适配器支持');
    case 'load':
      throw new Error('load 动作仅 perf 适配器支持');
    case 'frame':
      throw new Error('frame 动作仅 embedded 适配器支持');
    case 'hil_power':
    case 'hil_firmware':
      throw new Error('HIL 动作仅 embedded 适配器支持');
    case 'unsupported':
      throw new Error(action.reason);
  }
}
