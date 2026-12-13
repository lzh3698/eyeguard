// 运行编排测试注入点（D-201）：集中声明可替换的外部执行入口。
// 生产调用不设置 runtime；缺少的字段一律回落到真实实现。
import { chromium, type Browser } from 'playwright';
import type { Config } from '../types.js';
import type { resolveFfmpeg } from '../record/ffmpeg.js';
import type { startProjectServer } from '../runner/start-command.js';
import type { runScene } from './run-scene.js';
import type { runDesktopScene } from './run-desktop.js';
import type { runAdapterScene } from '../adapters/run.js';
import type { runExplorer } from '../explore/loop.js';
import type { runDesktopExplorer } from '../explore/desktop-loop.js';
import type { runSecurityReview } from '../security/runner.js';
import type { updateBugHistory } from '../history/bugs.js';
import type { runCausal } from '../causal/run.js';
import type { buildAdapterDiffReport } from '../diff/adapter.js';

export interface RunProjectRuntime {
  startProjectServer?: typeof startProjectServer;
  resolveFfmpeg?: typeof resolveFfmpeg;
  launchBrowser?: (config: Config) => Promise<Browser>;
  runScene?: typeof runScene;
  runDesktopScene?: typeof runDesktopScene;
  runAdapterScene?: typeof runAdapterScene;
  runExplorer?: typeof runExplorer;
  runDesktopExplorer?: typeof runDesktopExplorer;
  runSecurityReview?: typeof runSecurityReview;
  updateBugHistory?: typeof updateBugHistory;
  runCausal?: typeof runCausal;
  buildAdapterDiffReport?: typeof buildAdapterDiffReport;
}

/** 默认浏览器启动：仅在未注入 runtime.launchBrowser 时使用。 */
export async function defaultLaunchBrowser(config: Config): Promise<Browser> {
  return chromium.launch({
    channel: config.browser === 'msedge' ? 'msedge' : undefined,
    headless: config.headless,
  });
}
