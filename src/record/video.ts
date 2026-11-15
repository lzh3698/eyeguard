import type { Page } from 'playwright';
import { stat } from 'node:fs/promises';
import path from 'node:path';
import type { RecordingResult } from '../types.js';
import { extractKeyframes, moveVideo } from './keyframes.js';

async function fileSize(target: string): Promise<number> {
  try {
    return (await stat(target)).size;
  } catch {
    return 0;
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export interface FinalizeVideoInput {
  page: Page;
  targetAbs: string;
  durationMs: number;
  ffmpegPath?: string;
  keyframeCount: number;
  keyframeDirAbs: string;
  relative: (absolute: string) => string;
  blockedReason?: string;
}

export async function finalizePageVideo(input: FinalizeVideoInput): Promise<RecordingResult> {
  const video = input.page.video();
  if (!video) {
    return {
      status: 'error',
      keyframes: [],
      reason: input.blockedReason ?? '页面未开启录屏（浏览器上下文缺少 recordVideo）',
    };
  }

  let source: string;
  try {
    source = await video.path();
  } catch (error) {
    return {
      status: 'error',
      keyframes: [],
      reason: `录屏文件不可用：${(error as Error).message}`,
    };
  }

  let saved = false;
  for (let attempt = 0; attempt < 5 && !saved; attempt += 1) {
    if (await fileSize(source) > 0) {
      try {
        await moveVideo(source, input.targetAbs);
        saved = await fileSize(input.targetAbs) > 0;
      } catch {
        saved = false;
      }
    }
    if (!saved) await sleep(200);
  }
  if (!saved) {
    return { status: 'error', keyframes: [], reason: '录屏文件为空或无法保存' };
  }

  if (!input.ffmpegPath || input.keyframeCount <= 0) {
    return {
      status: 'recorded',
      video: input.relative(input.targetAbs),
      keyframes: [],
      warning: input.ffmpegPath ? undefined : '未找到 ffmpeg，已保留录屏但未抽取关键帧',
    };
  }

  const extracted = await extractKeyframes({
    ffmpegPath: input.ffmpegPath,
    videoPath: input.targetAbs,
    outDir: input.keyframeDirAbs,
    count: input.keyframeCount,
    durationMs: input.durationMs,
  });
  const warning = extracted.errors.length > 0
    ? `关键帧抽取不完整：${extracted.errors.slice(0, 2).join('；')}`
    : undefined;
  return {
    status: 'recorded',
    video: input.relative(input.targetAbs),
    keyframes: extracted.keyframes.map((item) => input.relative(path.resolve(item))),
    warning,
  };
}
