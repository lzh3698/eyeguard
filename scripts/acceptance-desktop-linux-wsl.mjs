/**
 * 在 WSL2 中运行 Linux AT-SPI 桌面验收（OPT-L4-2）。
 *
 * 用法（Windows）：
 *   node scripts/acceptance-desktop-linux-wsl.mjs
 *   set EYEGUARD_WSL_DISTRO=EyeGuard-Container
 *
 * 默认发行版 EyeGuard-Container 需已安装 nodejs、xvfb、at-spi2-core、
 * py3-atspi、py3-gobject3、gtk+3.0、dbus、xdotool、scrot 等依赖。
 * 本包装器只负责路径转换与在 WSL 中执行，不改判定口径；依赖缺失会明确失败。
 */
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const distro = process.env.EYEGUARD_WSL_DISTRO ?? 'EyeGuard-Container';

const converted = spawnSync('wsl.exe', ['-d', distro, '--', 'wslpath', '-a', root.replace(/\\/g, '/')], {
  encoding: 'utf8',
});
if (converted.error || converted.status !== 0) {
  console.error(`无法在 WSL 发行版 ${distro} 中解析仓库路径：${converted.error?.message ?? converted.stderr ?? ''}`);
  process.exitCode = 2;
} else {
  const linuxRoot = `${converted.stdout ?? ''}`.trim();
  if (!linuxRoot) {
    console.error('WSL 返回了空路径。');
    process.exitCode = 2;
  } else {
    const command = `cd "${linuxRoot.replace(/"/g, '\\"')}" && node scripts/acceptance-desktop-linux.mjs`;
    console.log(`在 WSL（${distro}）中执行：${command}`);
    const result = spawnSync('wsl.exe', ['-d', distro, '--', 'sh', '-lc', command], {
      stdio: 'inherit',
    });
    if (result.error) {
      console.error(`WSL 执行失败：${result.error.message}`);
      process.exitCode = 2;
    } else {
      process.exitCode = result.status ?? 1;
    }
  }
}
