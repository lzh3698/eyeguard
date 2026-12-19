/**
 * Linux AT-SPI 桌面适配器验收（OPT-L4-2）。
 *
 * 只可在 Linux 运行；在 WSL2 / 原生 X11 上启动 Xvfb、dbus、at-spi-bus-launcher
 * 与一个 GTK3 演示窗口，然后直接走 EyeGuard 的 desktop 适配器分支：
 * ensureDesktopHelper -> snapshot / fill / click / screenshot。
 *
 * 它证明的是「Linux 上的 AT-SPI 控件采集、EditableText 填写、点击与截图可用」，
 * 不证明 Wayland 原生、macOS AXUIElement 或 Windows WGC；这些仍明确不在本脚本范围。
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, unlinkSync } from 'node:fs';
import { mkdir, readFile, rm, stat } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  desktopClick,
  desktopFill,
  desktopScreenshot,
  desktopSnapshot,
  ensureDesktopHelper,
} from '../dist/adapters/desktop.js';

const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const work = path.join(root, '.tmp', 'acceptance-desktop-linux');
const demoScript = path.join(root, 'scripts', 'linux-desktop-demo.py');

const checks = [];
let failed = 0;

function record(name, ok, detail = '') {
  checks.push({ name, ok, detail });
  if (!ok) failed += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function xSocketAlive(displayNumber) {
  return new Promise((resolve) => {
    const socket = net.connect({ path: `/tmp/.X11-unix/X${displayNumber}` });
    let settled = false;
    const finish = (ok) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(ok);
    };
    socket.once('connect', () => finish(true));
    socket.once('error', () => finish(false));
    socket.once('timeout', () => finish(false));
    socket.setTimeout(500);
  });
}

async function waitFor(description, callback, timeoutMs = 20000, intervalMs = 250) {
  const deadline = Date.now() + timeoutMs;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const value = await callback();
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    await sleep(intervalMs);
  }
  throw new Error(`${description}（最后错误：${lastError?.message ?? '无'}）`);
}

function spawnChild(command, args, env) {
  const child = spawn(command, args, {
    env,
    detached: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  child.stdout?.on('data', (chunk) => { log += chunk.toString('utf8'); });
  child.stderr?.on('data', (chunk) => { log += chunk.toString('utf8'); });
  child.on('error', (error) => { log += `\n[spawn error] ${error.message}`; });
  child.getLog = () => log;
  return child;
}

function killGroup(child) {
  if (!child) return;
  try {
    process.kill(-child.pid, 'SIGTERM');
  } catch {
    try { child.kill('SIGTERM'); } catch { /* 已退出 */ }
  }
}

async function main() {
  if (process.platform !== 'linux') {
    record('Linux 平台检查', false, `当前平台 ${process.platform}；请在 Linux/WSL 中运行本脚本`);
    return;
  }

  await rm(work, { recursive: true, force: true });
  await mkdir(work, { recursive: true });

  const missing = ['Xvfb', 'python3', 'xdotool', 'scrot', 'dbus-daemon', 'gdbus']
    .map((binary) => ({ binary, found: spawnSync('sh', ['-lc', `command -v ${binary}`]).status === 0 }))
    .filter((entry) => !entry.found);
  if (missing.length > 0) {
    record('Linux 依赖检查', false, `缺少：${missing.map((entry) => entry.binary).join(', ')}；请先在发行版中安装`);
    return;
  }
  record('Linux 依赖检查', true, 'Xvfb / python3 / xdotool / scrot / dbus-daemon 均可用');

  const pyatspi = spawnSync('python3', ['-c', 'import pyatspi; print("ok")'], { encoding: 'utf8' });
  if (pyatspi.status !== 0) {
    record('pyatspi 可用', false, `${pyatspi.stderr ?? ''}`.trim());
    return;
  }
  record('pyatspi 可用', true, 'AT-SPI Python 绑定已安装');

  const display = process.env.EYEGUARD_DISPLAY ?? ':99';
  const displayNumber = display.replace(/^:/, '');
  const runtimeDir = path.join(work, 'runtime');
  await mkdir(runtimeDir, { recursive: true, mode: 0o700 });
  process.env.DISPLAY = display;
  process.env.NO_AT_BRIDGE = '0';
  process.env.GTK_MODULES = 'atk-bridge';
  process.env.XDG_RUNTIME_DIR = runtimeDir;
  const env = process.env;
  let xvfb;
  let demo;
  let dbusAddressSeen = false;
  let dbusPid = 0;

  try {
    const displaySocket = `/tmp/.X11-unix/X${displayNumber}`;
    // WSL2 关机后 /tmp/.X11-unix/X99 可能残留旧 socket；仅按文件存在会跳过启动 Xvfb，
    // 导致演示窗口无法连接显示、AT-SPI 看不到应用。先探测 socket 是否真的可连接，死 socket 清理后重启。
    if (existsSync(displaySocket) && !(await xSocketAlive(displayNumber))) {
      try { unlinkSync(displaySocket); } catch { /* 清理失败则下面 Xvfb 会明确报错 */ }
    }
    if (!existsSync(displaySocket)) {
      const lockFile = `/tmp/.X${displayNumber}-lock`;
      if (existsSync(lockFile)) {
        try { unlinkSync(lockFile); } catch { /* 清理失败则下面 Xvfb 会明确报错 */ }
      }
      xvfb = spawnChild('Xvfb', [display, '-screen', '0', '1024x768x24', '-nolisten', 'tcp'], env);
      await waitFor('Xvfb 未就绪', async () => (
        existsSync(displaySocket) && await xSocketAlive(displayNumber)
      ), 10000, 200);
    }

    const dbus = spawnSync('dbus-daemon', ['--session', '--fork', '--print-address=1', '--print-pid=1'], {
      encoding: 'utf8',
      env,
    });
    const lines = `${dbus.stdout ?? ''}`.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
    const address = lines.find((line) => line.includes(':'));
    const pidLine = lines.find((line) => /^\d+$/.test(line));
    if (address) {
      env.DBUS_SESSION_BUS_ADDRESS = address;
      dbusAddressSeen = true;
    }
    if (pidLine) dbusPid = Number(pidLine);

    const a11y = spawnSync('gdbus', [
      'call', '--session', '--dest', 'org.a11y.Bus',
      '--object-path', '/org/a11y/bus',
      '--method', 'org.a11y.Bus.GetAddress',
    ], { encoding: 'utf8', env });
    const a11yMatch = `${a11y.stdout ?? ''}`.match(/'(unix:[^']*)'/);
    if (a11yMatch) env.AT_SPI_BUS_ADDRESS = a11yMatch[1];

    demo = spawnChild('python3', [demoScript], env);

    const helper = await ensureDesktopHelper(work);
    record('desktop 适配器选择 Linux AT-SPI 助手', helper.endsWith('desktop-helper.py'), helper);
    record('Linux 会话建立', dbusAddressSeen, env.DBUS_SESSION_BUS_ADDRESS ? '已获得 DBus 地址' : '未获得 DBus 地址');
    record('AT-SPI 无障碍总线可用', Boolean(a11yMatch),
      a11yMatch ? a11yMatch[1] : `${a11y.stderr ?? ''}`.trim());

    const config = {
      project: 'acceptance-desktop-linux',
      configDir: work,
      desktop: {
        windowTitle: 'EyeGuard Linux Demo',
        processName: '',
        timeoutMs: 10000,
        controlTimeoutMs: 10000,
        retries: 1,
        retryBackoffMs: 200,
        logs: [],
      },
    };

    const first = await waitFor('AT-SPI 未发现演示窗口或控件', async () => {
      const outcome = await desktopSnapshot(config, helper, path.join(work, 'snapshot-initial.json'));
      return outcome.snapshot.controls.length > 0 ? outcome : null;
    }, 25000, 500);

    const names = first.snapshot.controls.map((control) => control.name);
    record('AT-SPI 采集到窗口', first.snapshot.window.title.includes('EyeGuard Linux Demo'),
      JSON.stringify({ title: first.snapshot.window.title, pid: first.snapshot.process.pid }));
    record('AT-SPI 采集到控件', names.includes('note-entry') && names.includes('submit-button'),
      `${first.snapshot.controls.length} 个控件：${names.slice(0, 12).join(' / ')}`);

    const fill = await desktopFill(
      config, helper, path.join(work, 'action-fill.json'), 'note-entry', 'hello',
    );
    record('EditableText 填写返回成功', fill.method === 'atspi-editable-text' || fill.method === 'xdotool-type',
      `method=${fill.method}`);

    const click = await desktopClick(
      config, helper, path.join(work, 'action-click.json'), 'submit-button',
    );
    record('点击提交后窗口标题反映填写值', click.snapshot.window.title.includes('clicked:hello'),
      click.snapshot.window.title);

    const final = await desktopSnapshot(config, helper, path.join(work, 'snapshot-final.json'));
    record('动作后快照仍可采集', final.snapshot.controls.length > 0,
      `${final.snapshot.controls.length} 个控件`);

    const screenshotPath = path.join(work, 'final.png');
    await desktopScreenshot(config, helper, path.join(work, 'action-screenshot.json'), screenshotPath);
    const image = await readFile(screenshotPath);
    const png = image.length > 8
      && image[0] === 0x89 && image[1] === 0x50 && image[2] === 0x4e && image[3] === 0x47;
    record('scrot 截图落盘且为 PNG', png && image.length > 1000,
      `${image.length} 字节`);
  } finally {
    killGroup(demo);
    killGroup(xvfb);
    if (dbusPid > 0) {
      try { process.kill(dbusPid, 'SIGTERM'); } catch { /* 已退出 */ }
    }
  }
}

main()
  .catch((error) => {
    record('Linux 桌面验收执行', false, error instanceof Error ? error.stack ?? error.message : String(error));
  })
  .finally(() => {
    console.log('');
    console.log(`验收结果：${checks.length - failed}/${checks.length} 通过`);
    process.exitCode = failed === 0 ? 0 : 1;
  });
