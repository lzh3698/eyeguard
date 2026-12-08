/**
 * 在 WSL2 Alpine 中安装 Linux AT-SPI 桌面验收依赖（OPT-L4-2）。
 * 默认发行版 EyeGuard-Container，可用 EYEGUARD_WSL_DISTRO 覆盖。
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
  const command = `cd "${linuxRoot.replace(/"/g, '\\"')}" && sh scripts/setup-desktop-linux-wsl.sh`;
  console.log(`在 WSL（${distro}）中执行：${command}`);
  const result = spawnSync('wsl.exe', ['-d', distro, '--', 'sh', '-lc', command], { stdio: 'inherit' });
  if (result.error) {
    console.error(`WSL 执行失败：${result.error.message}`);
    process.exitCode = 2;
  } else {
    process.exitCode = result.status ?? 1;
  }
}
