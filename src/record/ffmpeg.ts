import os from 'node:os';
import path from 'node:path';
import { getDeps } from '../deps/index.js';

export type FfmpegSource = 'config' | 'path' | 'playwright' | 'missing';

export interface FfmpegResolution {
  path?: string;
  source: FfmpegSource;
  reason?: string;
}

async function isExecutable(target: string): Promise<boolean> {
  try {
    await getDeps().fs.access(target, getDeps().fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

async function findOnPath(): Promise<string | undefined> {
  const names = process.platform === 'win32'
    ? ['ffmpeg.exe', 'ffmpeg.cmd', 'ffmpeg']
    : ['ffmpeg'];
  for (const rawDir of (process.env.PATH ?? '').split(path.delimiter)) {
    const dir = rawDir.trim().replace(/^"(.*)"$/, '$1');
    if (!dir) continue;
    for (const name of names) {
      const candidate = path.join(dir, name);
      if (await isExecutable(candidate)) return candidate;
    }
  }
  return undefined;
}

function playwrightCacheDirs(): string[] {
  const custom = process.env.PLAYWRIGHT_BROWSERS_PATH;
  if (custom && custom !== '0') return [custom];
  if (process.platform === 'win32') {
    const local = process.env.LOCALAPPDATA ?? path.join(os.homedir(), 'AppData', 'Local');
    return [path.join(local, 'ms-playwright')];
  }
  if (process.platform === 'darwin') {
    return [path.join(os.homedir(), 'Library', 'Caches', 'ms-playwright')];
  }
  return [path.join(os.homedir(), '.cache', 'ms-playwright')];
}

async function findPlaywrightFfmpeg(): Promise<string | undefined> {
  for (const base of playwrightCacheDirs()) {
    let entries;
    try {
      entries = await getDeps().fs.readdir(base, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || !entry.name.startsWith('ffmpeg-')) continue;
      const dir = path.join(base, entry.name);
      let files;
      try {
        files = await getDeps().fs.readdir(dir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const file of files) {
        if (!file.isFile() || !/^ffmpeg(?:-[^.]+)?(?:\.exe)?$/i.test(file.name)) continue;
        const candidate = path.join(dir, file.name);
        if (await isExecutable(candidate)) return candidate;
      }
    }
  }
  return undefined;
}

export async function resolveFfmpeg(explicitPath?: string): Promise<FfmpegResolution> {
  if (explicitPath) {
    const absolute = path.resolve(explicitPath);
    if (await isExecutable(absolute)) return { path: absolute, source: 'config' };
    return {
      source: 'missing',
      reason: `record.ffmpeg_path 指向的文件不存在或不可执行：${absolute}`,
    };
  }
  const onPath = await findOnPath();
  if (onPath) return { path: onPath, source: 'path' };
  const fromPlaywright = await findPlaywrightFfmpeg();
  if (fromPlaywright) return { path: fromPlaywright, source: 'playwright' };
  return {
    source: 'missing',
    reason: '找不到 ffmpeg：请安装到 PATH、运行 npx playwright install ffmpeg，或设置 record.ffmpeg_path',
  };
}
