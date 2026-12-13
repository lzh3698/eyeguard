import { getDeps } from '../deps/index.js';
import type { SpawnedChild } from '../deps/index.js';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { Config, RecordingResult, VideoRuntime } from '../types.js';
import { ensureDir, fileExists, relativeTo, truncate } from '../util.js';
import { DESKTOP_RECORDER_SCRIPT } from '../adapters/desktop-record-script.js';

const ENCODE_BASE_TIMEOUT_MS = 60000;

interface RecorderMeta {
  ok: boolean;
  frames: number;
  width: number;
  height: number;
  interval_ms: number;
  duration_ms: number;
  truncated: boolean;
  truncated_by?: 'max_frames' | 'max_duration';
  error?: string;
}

export interface DesktopRecorderInput {
  config: Config;
  runDir: string;
  outputDirAbs: string;
  keyframeCount: number;
  video?: VideoRuntime;
  onProgress?: (message: string) => void;
}

export interface DesktopRecorder {
  stop(): Promise<RecordingResult>;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fileSize(target: string): Promise<number> {
  try {
    return (await getDeps().fs.stat(target)).size;
  } catch {
    return 0;
  }
}

async function ensureDesktopRecorderHelper(runDir: string): Promise<string> {
  const scriptPath = path.join(runDir, 'desktop-recorder.ps1');
  // Windows PowerShell 5.1 needs a BOM to read UTF-8 scripts reliably.
  await getDeps().fs.writeFile(scriptPath, `\uFEFF${DESKTOP_RECORDER_SCRIPT}`, 'utf8');
  return scriptPath;
}

function frameFiles(names: string[]): string[] {
  return names
    .filter((name) => /^frame-\d+\.jpg$/i.test(name))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
}

async function readMeta(target: string, fallbackIntervalMs: number): Promise<RecorderMeta | undefined> {
  try {
    const text = await getDeps().fs.readFile(target, 'utf8');
    const parsed = JSON.parse(text) as Partial<RecorderMeta>;
    return {
      ok: parsed.ok === true,
      frames: typeof parsed.frames === 'number' ? parsed.frames : 0,
      width: typeof parsed.width === 'number' ? parsed.width : 0,
      height: typeof parsed.height === 'number' ? parsed.height : 0,
      interval_ms: typeof parsed.interval_ms === 'number' ? parsed.interval_ms : fallbackIntervalMs,
      duration_ms: typeof parsed.duration_ms === 'number' ? parsed.duration_ms : 0,
      truncated: parsed.truncated === true,
      truncated_by: parsed.truncated_by === 'max_frames' || parsed.truncated_by === 'max_duration'
        ? parsed.truncated_by
        : undefined,
      error: typeof parsed.error === 'string' && parsed.error ? parsed.error : undefined,
    };
  } catch {
    return undefined;
  }
}

async function killTree(child: SpawnedChild): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null || child.pid === undefined) return;
  if (process.platform === 'win32') {
    await new Promise<void>((resolve) => {
      const killer = getDeps().spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], {
        stdio: 'ignore',
        windowsHide: true,
      });
      const timer = setTimeout(resolve, 4000);
      killer.on('exit', () => {
        clearTimeout(timer);
        resolve();
      });
      killer.on('error', () => {
        clearTimeout(timer);
        resolve();
      });
    });
    return;
  }
  child.kill('SIGTERM');
  await delay(400);
  if (child.exitCode === null) child.kill('SIGKILL');
}

function encodeFramerate(
  meta: RecorderMeta | undefined,
  frameCount: number,
  nominalIntervalMs: number,
): number {
  const durationMs = meta?.duration_ms ?? 0;
  if (durationMs > 0 && frameCount >= 2) {
    // Playback rate follows the measured pacing, not the nominal interval:
    // slow windows/loaded machines capture fewer frames than requested.
    const measured = frameCount / (durationMs / 1000);
    if (Number.isFinite(measured) && measured >= 1 && measured <= 120) return measured;
  }
  return 1000 / nominalIntervalMs;
}

async function encodeFrames(
  ffmpegPath: string,
  framesAbs: string[],
  targetAbs: string,
  framerate: number,
): Promise<{ ok: boolean; error?: string }> {
  if (framesAbs.length === 0) return { ok: false, error: '没有录制到任何画面' };
  const args = [
    '-hide_banner',
    '-loglevel', 'error',
    '-y',
    '-f', 'image2pipe',
    '-vcodec', 'mjpeg',
    '-framerate', framerate.toFixed(3),
    '-i', 'pipe:0',
    '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2',
    '-c:v', 'libvpx-vp9',
    '-pix_fmt', 'yuv420p',
    '-crf', '40',
    '-deadline', 'realtime',
    '-cpu-used', '8',
    '-an',
    targetAbs,
  ];
  const child = getDeps().spawn(ffmpegPath, args, {
    stdio: ['pipe', 'ignore', 'pipe'],
    windowsHide: true,
  });
  let stderr = '';
  child.stderr?.on('data', (chunk: Buffer) => {
    if (stderr.length < 4000) stderr += chunk.toString();
  });
  const settled = new Promise<{ code: number | null; error?: string }>((resolve) => {
    child.on('error', (error) => resolve({ code: -1, error: error.message }));
    child.on('close', (code) => resolve({ code }));
  });
  const input = child.stdin;
  const io = input
    ? pipeline(
      Readable.from((async function* streamFrames() {
        for (const frame of framesAbs) {
          yield await getDeps().fs.readFile(frame);
        }
      })(), { objectMode: false }),
      input,
    ).catch((error: Error) => error)
    : Promise.resolve(new Error('ffmpeg stdin 不可用'));
  const timeoutMs = ENCODE_BASE_TIMEOUT_MS + framesAbs.length * 200;
  const result = await Promise.race([
    settled,
    delay(timeoutMs).then(() => ({ code: -1, error: `视频编码超时（${timeoutMs}ms）` })),
  ]);
  if (result.code === -1) {
    await killTree(child);
    await io;
    return { ok: false, error: result.error ?? truncate(stderr, 500) };
  }
  await io;
  if (result.code !== 0) {
    return {
      ok: false,
      error: truncate(stderr || `ffmpeg 退出码 ${result.code ?? 'null'}`, 600),
    };
  }
  if (await fileSize(targetAbs) <= 0) {
    return { ok: false, error: '视频文件为空' };
  }
  return { ok: true };
}

async function copyKeyframes(
  framesAbs: string[],
  keyframeCount: number,
  keyframeDirAbs: string,
  runDir: string,
): Promise<{ keyframes: string[]; error?: string }> {
  const count = Math.max(0, Math.min(keyframeCount, framesAbs.length));
  if (count === 0) return { keyframes: [] };
  try {
    await ensureDir(keyframeDirAbs);
    const keyframes: string[] = [];
    for (let index = 0; index < count; index += 1) {
      const sourceIndex = Math.min(
        framesAbs.length - 1,
        Math.floor(((index + 0.5) * framesAbs.length) / count),
      );
      const target = path.join(keyframeDirAbs, `key-${String(index + 1).padStart(2, '0')}.jpg`);
      await getDeps().fs.copyFile(framesAbs[sourceIndex]!, target);
      keyframes.push(relativeTo(runDir, target));
    }
    return { keyframes };
  } catch (error) {
    return { keyframes: [], error: `关键帧保存失败：${(error as Error).message}` };
  }
}

export async function startDesktopRecorder(input: DesktopRecorderInput): Promise<DesktopRecorder> {
  const video = input.video;
  if (!video?.enabled || !video.ffmpegPath) {
    throw new Error(video?.reason ?? '录屏未启用或找不到 ffmpeg');
  }
  const ffmpegPath = video.ffmpegPath;
  const desktopRecord = input.config.record.desktop;
  const intervalMs = desktopRecord.intervalMs;
  const maxFrames = desktopRecord.maxFrames;
  const maxDurationMs = desktopRecord.maxDurationMs;
  const outputDirAbs = input.outputDirAbs;
  const framesDirAbs = path.join(outputDirAbs, 'record-frames');
  const targetAbs = path.join(outputDirAbs, 'video.webm');
  const keyframeDirAbs = path.join(outputDirAbs, 'keyframes');
  const stopFile = path.join(outputDirAbs, 'record.stop');
  const readyFile = path.join(outputDirAbs, 'record.ready');
  const metaFile = path.join(outputDirAbs, 'record-meta.json');

  await ensureDir(outputDirAbs);
  await getDeps().fs.rm(framesDirAbs, { recursive: true, force: true });
  await ensureDir(framesDirAbs);
  await getDeps().fs.rm(stopFile, { force: true });
  await getDeps().fs.rm(readyFile, { force: true });
  await getDeps().fs.rm(metaFile, { force: true });

  const helper = await ensureDesktopRecorderHelper(input.runDir);
  const child = getDeps().spawn('powershell', [
    '-NoProfile',
    '-NonInteractive',
    '-ExecutionPolicy', 'Bypass',
    '-File', helper,
    '-OutDir', framesDirAbs,
    '-StopFile', stopFile,
    '-MetaOut', metaFile,
    '-ReadyFile', readyFile,
    '-WindowTitle', input.config.desktop.windowTitle ?? '',
    '-ProcessName', input.config.desktop.processName ?? '',
    '-IntervalMs', String(intervalMs),
    '-MaxFrames', String(maxFrames),
    '-MaxDurationMs', String(maxDurationMs),
    '-TimeoutMs', String(input.config.desktop.timeoutMs),
  ], {
    cwd: input.config.configDir,
    windowsHide: true,
    stdio: ['ignore', 'ignore', 'pipe'],
  });

  let stderr = '';
  let closed = false;
  const done = new Promise<void>((resolve) => {
    child.on('error', (error) => {
      closed = true;
      stderr += error.message;
      resolve();
    });
    child.on('exit', () => {
      closed = true;
      resolve();
    });
  });
  child.stderr?.on('data', (chunk: Buffer) => {
    if (stderr.length < 4000) stderr += chunk.toString();
  });

  const deadline = Date.now() + input.config.desktop.timeoutMs + 5000;
  let ready = false;
  while (Date.now() < deadline) {
    if (await fileExists(readyFile)) {
      ready = true;
      break;
    }
    if (closed) break;
    await delay(120);
  }
  if (!ready) {
    await getDeps().fs.writeFile(stopFile, 'stop', 'utf8').catch(() => undefined);
    await Promise.race([done, delay(1500)]);
    await killTree(child);
    throw new Error(`桌面录屏启动失败：${truncate(stderr.trim() || '未产生首帧（窗口可能不可见或被遮挡）', 500)}`);
  }

  let stopped: Promise<RecordingResult> | undefined;
  const stop = (): Promise<RecordingResult> => {
    if (!stopped) {
      stopped = (async () => {
        await getDeps().fs.writeFile(stopFile, 'stop', 'utf8').catch(() => undefined);
        const finished = await Promise.race([done.then(() => true), delay(10000).then(() => false)]);
        if (!finished) await killTree(child);
        const meta = await readMeta(metaFile, intervalMs);
        let names: string[] = [];
        try {
          names = frameFiles(await getDeps().fs.readdir(framesDirAbs));
        } catch {
          names = [];
        }
        if (names.length === 0) {
          return {
            status: 'error',
            keyframes: [],
            reason: truncate(
              meta?.error || stderr.trim() || '桌面录屏没有产生任何画面',
              500,
            ),
          };
        }
        if (meta && meta.ok === false && meta.frames === 0) {
          return {
            status: 'error',
            keyframes: [],
            reason: truncate(meta.error ?? '桌面录屏失败', 500),
          };
        }
        const encoded = await encodeFrames(
          ffmpegPath,
          names.map((name) => path.join(framesDirAbs, name)),
          targetAbs,
          encodeFramerate(meta, names.length, intervalMs),
        );
        if (!encoded.ok) {
          return {
            status: 'error',
            keyframes: [],
            reason: truncate(encoded.error ?? '视频编码失败', 500),
          };
        }
        const keyframes = await copyKeyframes(
          names.map((name) => path.join(framesDirAbs, name)),
          input.keyframeCount,
          keyframeDirAbs,
          input.runDir,
        );
        let warning: string | undefined;
        if (meta?.truncated) {
          warning = meta.truncated_by === 'max_duration'
            ? `达到最大录制时长 ${Math.round(maxDurationMs / 1000)}s，录屏已截断`
            : `达到最大帧数 ${maxFrames}，录屏已截断`;
        }
        if (meta && !meta.ok && meta.error) {
          warning = [warning, `录屏提前结束：${meta.error}`].filter(Boolean).join('；');
        }
        if (keyframes.error) warning = [warning, keyframes.error].filter(Boolean).join('；');
        try {
          await getDeps().fs.rm(framesDirAbs, { recursive: true, force: true });
          await getDeps().fs.rm(stopFile, { force: true });
          await getDeps().fs.rm(readyFile, { force: true });
        } catch {
          warning = [warning, '录屏临时文件清理失败'].filter(Boolean).join('；');
        }
        return {
          status: 'recorded',
          video: relativeTo(input.runDir, targetAbs),
          keyframes: keyframes.keyframes,
          warning,
        };
      })();
    }
    return stopped;
  };

  input.onProgress?.(`桌面录屏已启动（${intervalMs}ms 一帧）`);
  return { stop };
}
