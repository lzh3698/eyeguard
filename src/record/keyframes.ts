import { getDeps } from '../deps/index.js';
import path from 'node:path';

interface FfmpegRun {
  code: number | null;
  stderr: string;
}

function runFfmpeg(ffmpegPath: string, args: string[], timeoutMs = 30000): Promise<FfmpegRun> {
  return new Promise((resolve) => {
    const child = getDeps().spawn(ffmpegPath, args, { windowsHide: true });
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill();
    }, timeoutMs);
    child.stderr.on('data', (chunk: Buffer) => {
      if (stderr.length < 4000) stderr += chunk.toString();
    });
    child.on('error', (error) => {
      clearTimeout(timer);
      resolve({ code: -1, stderr: error.message });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, stderr: stderr.trim() });
    });
  });
}

async function fileSize(target: string): Promise<number> {
  try {
    return (await getDeps().fs.stat(target)).size;
  } catch {
    return 0;
  }
}

export interface KeyframeInput {
  ffmpegPath: string;
  videoPath: string;
  outDir: string;
  count: number;
  durationMs: number;
}

export interface KeyframeOutput {
  keyframes: string[];
  errors: string[];
}

export async function extractKeyframes(input: KeyframeInput): Promise<KeyframeOutput> {
  const count = Math.max(0, Math.min(12, input.count));
  if (count === 0) return { keyframes: [], errors: [] };
  await getDeps().fs.mkdir(input.outDir, { recursive: true });
  const durationSec = Math.max(0.3, input.durationMs / 1000);
  const keyframes: string[] = [];
  const errors: string[] = [];

  for (let index = 1; index <= count; index += 1) {
    const fraction = index / (count + 1);
    const target = path.join(input.outDir, `key-${String(index).padStart(2, '0')}.png`);
    const attempts = [
      Math.min(durationSec * fraction, Math.max(0.01, durationSec - 0.15)),
      0.05,
    ];
    let saved = false;
    for (const seconds of attempts) {
      const result = await runFfmpeg(input.ffmpegPath, [
        '-hide_banner',
        '-loglevel', 'error',
        '-y',
        '-ss', seconds.toFixed(3),
        '-i', input.videoPath,
        '-frames:v', '1',
        '-update', '1',
        target,
      ]);
      if (result.code === 0 && await fileSize(target) > 0) {
        saved = true;
        break;
      }
      if (!errors.includes(result.stderr) && result.stderr) errors.push(result.stderr.slice(0, 300));
    }
    if (saved) {
      keyframes.push(target);
    } else if (errors.length === 0) {
      errors.push(`第 ${index} 个关键帧未生成（时间点 ${attempts[0]!.toFixed(3)}s）`);
    }
  }

  return { keyframes, errors };
}

export async function moveVideo(source: string, target: string): Promise<void> {
  try {
    await getDeps().fs.rename(source, target);
    return;
  } catch {
    // 跨盘或文件仍被占用时退回复制，下面由调用方校验大小
  }
  await getDeps().fs.copyFile(source, target);
  await getDeps().fs.rm(source, { force: true });
}
