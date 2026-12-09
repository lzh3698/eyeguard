#!/usr/bin/env node
/**
 * 下载 OPT-L2-3 所需的本地 TLA+ 工具链到 .tools/（该目录已被 .gitignore 忽略）。
 *
 * - Java：优先清华 Adoptium 镜像，失败后回退 Adoptium API。
 * - TLA+：优先 GitHub 代理镜像，失败后回退 GitHub 直连。
 *
 * 仓库不提交二进制；CI/开发者首次运行 formal-check 前执行本脚本，
 * 或通过 EYEGUARD_JAVA / EYEGUARD_TLA_JAR 指向已有工具链。
 */
import { spawnSync } from 'node:child_process';
import { createWriteStream, existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { mkdir, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';

const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const toolsDir = path.join(root, '.tools');
const jreDir = path.join(toolsDir, 'jre');
const jarPath = path.join(toolsDir, 'tla2tools.jar');
const force = process.argv.includes('--force');

const JRE_URLS = [
  'https://mirrors.tuna.tsinghua.edu.cn/Adoptium/17/jre/x64/windows/OpenJDK17U-jre_x64_windows_hotspot_17.0.21.1_2.zip',
  'https://api.adoptium.net/v3/binary/latest/17/ga/windows/x64/jre/hotspot/normal/eclipse',
];

const TLA_URLS = [
  'https://gh-proxy.com/https://github.com/tlaplus/tlaplus/releases/latest/download/tla2tools.jar',
  'https://ghfast.top/https://github.com/tlaplus/tlaplus/releases/latest/download/tla2tools.jar',
  'https://github.com/tlaplus/tlaplus/releases/latest/download/tla2tools.jar',
];

function findJavaUnder(dir) {
  const executable = process.platform === 'win32' ? 'java.exe' : 'java';
  const stack = [dir];
  while (stack.length > 0) {
    const current = stack.pop();
    let entries;
    try {
      entries = readdirSync(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const child = path.join(current, entry.name);
      if (entry.name === 'bin') {
        const candidate = path.join(child, executable);
        if (existsSync(candidate)) return candidate;
      } else {
        stack.push(child);
      }
    }
  }
  return undefined;
}

function run(command, args) {
  const result = spawnSync(command, args, { stdio: 'inherit', windowsHide: true });
  if (result.error || result.status !== 0) {
    throw new Error(`命令失败：${command} ${args.join(' ')}${result.error ? `（${result.error.message}）` : ''}`);
  }
}

async function fetchDownload(url, dest) {
  const response = await fetch(url, { redirect: 'follow' });
  if (!response.ok || !response.body) throw new Error(`HTTP ${response.status}`);
  await pipeline(Readable.fromWeb(response.body), createWriteStream(dest));
}

function curlDownload(url, dest) {
  const command = process.platform === 'win32' ? 'curl.exe' : 'curl';
  const args = process.platform === 'win32'
    ? ['-L', '--ssl-no-revoke', '--retry', '2', '--connect-timeout', '30', '--max-time', '900', '-o', dest, url]
    : ['-L', '--retry', '2', '--connect-timeout', '30', '--max-time', '900', '-o', dest, url];
  run(command, args);
}

async function downloadAny(urls, dest, label) {
  const errors = [];
  for (const url of urls) {
    try {
      console.log(`下载${label}：${url}`);
      try {
        curlDownload(url, dest);
      } catch {
        await fetchDownload(url, dest);
      }
      if (existsSync(dest) && (await stat(dest)).size > 0) {
        return;
      }
      throw new Error('下载文件为空');
    } catch (error) {
      errors.push(`${url} → ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  throw new Error(`无法下载${label}：\n${errors.join('\n')}`);
}

function extractZip(zip, destination) {
  // Expand-Archive 在部分 PowerShell 7 + .NET 组合下会因缺少
  // ZipFileExtensions.ExtractToDirectory 三参数重载而直接失败（CI shard 5 已复现），
  // 因此按 tar（Windows 10+ 自带 bsdtar，可解 zip）→ Windows PowerShell 5.1 →
  // PowerShell 7 的 .NET API 顺序尝试，每次失败都清空半成品再换下一种方式。
  const escaped = (value) => value.replace(/'/g, "''");
  const windowsPowerShell = path.join(
    process.env.SystemRoot ?? 'C:\\Windows',
    'System32',
    'WindowsPowerShell',
    'v1.0',
    'powershell.exe',
  );
  const attempts = process.platform === 'win32'
    ? [
        ['tar.exe', ['-xf', zip, '-C', destination]],
        [windowsPowerShell, [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          `Expand-Archive -LiteralPath '${escaped(zip)}' -DestinationPath '${escaped(destination)}' -Force`,
        ]],
        ['pwsh.exe', [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          `[System.IO.Compression.ZipFile]::ExtractToDirectory('${escaped(zip)}', '${escaped(destination)}', $true)`,
        ]],
      ]
    : [['unzip', ['-o', zip, '-d', destination]]];

  const errors = [];
  for (const [command, args] of attempts) {
    rmSync(destination, { recursive: true, force: true });
    mkdirSync(destination, { recursive: true });
    const result = spawnSync(command, args, { stdio: 'inherit', windowsHide: true });
    if (!result.error && result.status === 0) return;
    errors.push(`${command} → ${result.error ? result.error.message : `退出码 ${result.status}`}`);
  }
  throw new Error(`解压 ${path.basename(zip)} 失败：${errors.join('；')}`);
}

async function main() {
  await mkdir(toolsDir, { recursive: true });
  const existingJava = findJavaUnder(jreDir);
  if (force || !existingJava) {
    if (force) await rm(jreDir, { recursive: true, force: true });
    const zip = path.join(toolsDir, 'jre17.zip');
    await downloadAny(JRE_URLS, zip, ' Java 17 JRE');
    extractZip(zip, jreDir);
    await rm(zip, { force: true });
  }
  const java = findJavaUnder(jreDir);
  if (!java) throw new Error(`Java 解压后仍未找到可执行文件：${jreDir}`);

  if (force || !existsSync(jarPath)) {
    await downloadAny(TLA_URLS, jarPath, ' tla2tools.jar');
  }

  const version = spawnSync(java, ['-version'], { encoding: 'utf8' });
  const versionLine = `${version.stderr ?? ''}${version.stdout ?? ''}`.split(/\r?\n/).find((line) => line.trim().length > 0);
  console.log('');
  console.log(`Java：${java}${versionLine ? `（${versionLine.trim()}）` : ''}`);
  console.log(`TLA+：${jarPath}`);
  console.log('工具链已就绪。首次运行前也可设置 EYEGUARD_JAVA / EYEGUARD_TLA_JAR 指向其他安装。');
}

export { extractZip, findJavaUnder };

const invokedDirectly = process.argv[1] !== undefined
  && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (invokedDirectly) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
