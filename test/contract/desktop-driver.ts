import { EventEmitter } from 'node:events';
import { writeFile } from 'node:fs/promises';
import type { ChildProcess } from 'node:child_process';
import { PNG_1X1 } from './fixtures.js';

/**
 * 桌面适配器契约用假助手（D-301c）。
 *
 * 桌面通道的真实链路是「spawn PowerShell/AT-SPI 助手 → 助手把结果写进
 * `--out` JSON 文件 → 适配器读取并映射」。这里注入 `Deps.spawn` 的假实现，
 * 只伪造助手进程与结果文件，不伪造适配器本身的解析、重试和错误闭合逻辑。
 *
 * 失败模式通过 `mode` 显式选择，避免用例之间互相污染；每个子进程的
 * `settled` 状态用于验证超时/中止后没有残留句柄。
 */

export type DesktopHelperMode = 'normal' | 'hang' | 'malformed';

export interface DesktopWorld {
  mode: DesktopHelperMode;
  spawned: number;
  settled: number;
  kills: number;
  actions: string[];
  /** 第 N 次 spawn（从 1 起）返回 control_not_found；用于部分失败/取消用例。 */
  failAt: number;
}

export function createDesktopWorld(overrides: Partial<DesktopWorld> = {}): DesktopWorld {
  return {
    mode: 'normal',
    spawned: 0,
    settled: 0,
    kills: 0,
    actions: [],
    failAt: 0,
    ...overrides,
  };
}

function argValue(args: string[], ...flags: string[]): string {
  for (const flag of flags) {
    const index = args.indexOf(flag);
    if (index >= 0) return args[index + 1] ?? '';
  }
  return '';
}

export function desktopPayload(action: string): Record<string, unknown> {
  return {
    ok: true,
    method: action === 'screenshot' ? 'uia-screenshot' : 'invoke',
    window: {
      title: 'contract-window',
      class_name: 'ContractWindow',
      process_id: 4242,
      bounds: { x: 0, y: 0, width: 320, height: 240 },
      enabled: true,
      offscreen: false,
    },
    process: {
      name: 'contract.exe',
      pid: 4242,
      responding: true,
      alive: true,
      main_window_title: 'contract-window',
    },
    controls: [
      {
        name: 'Go',
        type: 'Button',
        automation_id: 'go',
        class_name: 'Button',
        bounds: { x: 10, y: 10, width: 80, height: 24 },
        enabled: true,
        offscreen: false,
        patterns: ['Invoke'],
      },
      {
        name: 'Input',
        type: 'Edit',
        automation_id: 'input',
        class_name: 'Edit',
        bounds: { x: 10, y: 44, width: 180, height: 24 },
        enabled: true,
        offscreen: false,
        patterns: ['Value'],
      },
    ],
  };
}

export function desktopFailurePayload(): Record<string, unknown> {
  return { ok: false, code: 'control_not_found', error: '找不到控件 Go' };
}
/**
 * 生成可注入的假 spawn。返回值还必须与真实 `spawn` 的函数类型兼容，
 * 调用方用 `as unknown as typeof spawn` 收窄。
 */
export function createDesktopSpawn(world: DesktopWorld): (...args: unknown[]) => ChildProcess {
  return (...args: unknown[]): ChildProcess => {
    const argv = Array.isArray(args[1]) ? (args[1] as string[]) : [];
    // Windows 走 PowerShell 的 `-Out/-Action/-ScreenshotOut`，Linux 走 AT-SPI
    // Python 助手的 `--out/--action/--screenshot-out`；假助手两种都要认，
    // 否则同一份契约在 Linux 上会因读不到输出路径而误报 exit=1。
    const outPath = argValue(argv, '-Out', '--out');
    const action = argValue(argv, '-Action', '--action');
    const screenshotPath = argValue(argv, '-ScreenshotOut', '--screenshot-out');
    const child = new EventEmitter() as unknown as ChildProcess & {
      stderr: EventEmitter;
      kill: () => boolean;
    };
    const stderr = new EventEmitter();
    Object.defineProperty(child, 'stderr', { value: stderr, enumerable: true });
    child.kill = (): boolean => {
      world.kills += 1;
      if (world.settled < world.spawned) {
        world.settled += 1;
        setImmediate(() => child.emit('close', null));
      }
      return true;
    };
    world.spawned += 1;
    world.actions.push(action);

    const finish = (code: number | null): void => {
      world.settled += 1;
      child.emit('close', code);
    };

    setImmediate(() => {
      if (world.mode === 'hang') return;
      if (world.mode === 'malformed') {
        void writeFile(outPath, '{not-json', 'utf8').then(() => finish(0), () => finish(1));
        return;
      }
      if (world.failAt === world.spawned) {
        void writeFile(outPath, JSON.stringify(desktopFailurePayload()), 'utf8')
          .then(() => finish(1), () => finish(1));
        return;
      }
      void writeFile(outPath, JSON.stringify(desktopPayload(action)), 'utf8')
        .then(async () => {
          if (action === 'screenshot' && screenshotPath) {
            await writeFile(screenshotPath, PNG_1X1);
          }
          finish(0);
        }, () => finish(1));
    });

    return child;
  };
}
