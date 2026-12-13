import { getDeps } from '../deps/index.js';
import type { SpawnedChild } from '../deps/index.js';
import path from 'node:path';
import { PNG } from 'pngjs';
import type {
  TemporalAnomaly,
  VideoClip,
  VideoEvidenceResult,
  VideoEvidenceSheetFrame,
  VideoEvidenceSource,
} from '../types.js';
import { ensureDir, relativeTo, truncate, writeJson } from '../util.js';

export interface TimelineEvidenceRun {
  run: number;
  source: VideoEvidenceSource;
  fps: number;
  startOffsetMs: number;
  durationMs?: number;
  anomalies: TemporalAnomaly[];
}

export interface EvidenceSheet {
  buffer: Buffer;
  legend: string;
}

export interface SceneVideoEvidence extends VideoEvidenceResult {
  sheet?: EvidenceSheet;
}

const CLIP_PADDING_MS = 2000;
const MAX_CLIPS = 3;
const MAX_SHEET_FRAMES = 6;
const TILE_WIDTH = 320;
const TILE_HEIGHT = 180;
const SHEET_GAP = 4;
const PNG_OUTPUT_CAP = 40 * 1024 * 1024;

interface AnomalyEntry {
  run: number;
  source: VideoEvidenceSource;
  fps: number;
  anomaly: TemporalAnomaly;
  atMs: number;
}

interface ClipWindow {
  startMs: number;
  endMs: number;
  anchor: AnomalyEntry;
  entries: AnomalyEntry[];
}

interface FfmpegResult {
  code: number | null;
  stdout: Buffer;
  stderr: string;
}

function killProcess(child: SpawnedChild): void {
  if (child.pid === undefined) return;
  if (process.platform === 'win32') {
    getDeps().spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], {
      stdio: 'ignore',
      windowsHide: true,
    });
    return;
  }
  child.kill('SIGKILL');
}

function runFfmpeg(ffmpegPath: string, args: string[], timeoutMs: number): Promise<FfmpegResult> {
  return new Promise((resolve) => {
    const child = getDeps().spawn(ffmpegPath, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    const chunks: Buffer[] = [];
    let size = 0;
    let stderr = '';
    let settled = false;
    const finish = (code: number | null): void => {
      if (settled) return;
      settled = true;
      resolve({ code, stdout: Buffer.concat(chunks), stderr });
    };
    const timer = setTimeout(() => {
      killProcess(child);
      stderr += `（ffmpeg 超时 ${timeoutMs}ms）`;
      finish(-1);
    }, timeoutMs);
    child.stdout?.on('data', (chunk: Buffer) => {
      if (size >= PNG_OUTPUT_CAP) return;
      chunks.push(chunk);
      size += chunk.length;
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      if (stderr.length < 4000) stderr += chunk.toString();
    });
    child.on('error', (error) => {
      clearTimeout(timer);
      stderr += error.message;
      finish(-1);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      finish(code);
    });
  });
}

async function extractClip(
  ffmpegPath: string,
  videoAbs: string,
  startSec: string,
  durationSec: string,
  targetAbs: string,
): Promise<{ ok: boolean; error?: string }> {
  const result = await runFfmpeg(ffmpegPath, [
    '-hide_banner',
    '-loglevel', 'error',
    '-y',
    '-ss', startSec,
    '-i', videoAbs,
    '-t', durationSec,
    '-c:v', 'libvpx-vp9',
    '-crf', '45',
    '-deadline', 'realtime',
    '-cpu-used', '8',
    '-pix_fmt', 'yuv420p',
    '-an',
    targetAbs,
  ], 120000);
  if (result.code !== 0) {
    return { ok: false, error: truncate(result.stderr.trim() || `ffmpeg 退出码 ${result.code}`, 400) };
  }
  const info = await getDeps().fs.stat(targetAbs).catch(() => undefined);
  if (!info || info.size <= 0) return { ok: false, error: '片段文件为空' };
  return { ok: true };
}

export { extractClip as extractVideoClip };

async function extractFramePng(
  ffmpegPath: string,
  videoAbs: string,
  atMs: number,
  targetAbs: string,
): Promise<PNG | undefined> {
  const sec = (Math.max(0, atMs) / 1000).toFixed(3);
  // Playwright 自带的精简 ffmpeg 没有 image2pipe muxer，只能先落盘再读。
  const result = await runFfmpeg(ffmpegPath, [
    '-hide_banner',
    '-loglevel', 'error',
    '-y',
    '-ss', sec,
    '-i', videoAbs,
    '-frames:v', '1',
    targetAbs,
  ], 30000);
  if (result.code !== 0) {
    await getDeps().fs.unlink(targetAbs).catch(() => undefined);
    return undefined;
  }
  try {
    const buffer = await getDeps().fs.readFile(targetAbs);
    return buffer.length > 0 ? PNG.sync.read(buffer) : undefined;
  } catch {
    return undefined;
  } finally {
    await getDeps().fs.unlink(targetAbs).catch(() => undefined);
  }
}

function composeSheet(pngs: PNG[]): PNG {
  const cols = Math.min(3, pngs.length);
  const rows = Math.ceil(pngs.length / cols);
  const width = cols * TILE_WIDTH + (cols + 1) * SHEET_GAP;
  const height = rows * TILE_HEIGHT + (rows + 1) * SHEET_GAP;
  const sheet = new PNG({ width, height });
  for (let pixel = 0; pixel < width * height; pixel += 1) {
    const offset = pixel * 4;
    sheet.data[offset] = 32;
    sheet.data[offset + 1] = 32;
    sheet.data[offset + 2] = 32;
    sheet.data[offset + 3] = 255;
  }
  pngs.forEach((png, index) => {
    const col = index % cols;
    const row = Math.floor(index / cols);
    const scale = Math.min(TILE_WIDTH / png.width, TILE_HEIGHT / png.height);
    const destWidth = Math.max(1, Math.round(png.width * scale));
    const destHeight = Math.max(1, Math.round(png.height * scale));
    const baseX = SHEET_GAP + col * (TILE_WIDTH + SHEET_GAP)
      + Math.floor((TILE_WIDTH - destWidth) / 2);
    const baseY = SHEET_GAP + row * (TILE_HEIGHT + SHEET_GAP)
      + Math.floor((TILE_HEIGHT - destHeight) / 2);
    for (let dy = 0; dy < destHeight; dy += 1) {
      const sy = Math.min(png.height - 1, Math.floor((dy * png.height) / destHeight));
      for (let dx = 0; dx < destWidth; dx += 1) {
        const sx = Math.min(png.width - 1, Math.floor((dx * png.width) / destWidth));
        const src = (png.width * sy + sx) * 4;
        const dst = (width * (baseY + dy) + (baseX + dx)) * 4;
        sheet.data[dst] = png.data[src] ?? 0;
        sheet.data[dst + 1] = png.data[src + 1] ?? 0;
        sheet.data[dst + 2] = png.data[src + 2] ?? 0;
        sheet.data[dst + 3] = 255;
      }
    }
  });
  return sheet;
}

function pickSheetEntries(entries: AnomalyEntry[]): AnomalyEntry[] {
  const seen = new Set<string>();
  const unique: AnomalyEntry[] = [];
  for (const entry of entries) {
    const key = `${entry.source}\0${entry.run}\0${entry.anomaly.frameIndex}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(entry);
  }
  if (unique.length <= MAX_SHEET_FRAMES) return unique;
  const step = unique.length / MAX_SHEET_FRAMES;
  const picks: AnomalyEntry[] = [];
  for (let index = 0; index < MAX_SHEET_FRAMES; index += 1) {
    const entry = unique[Math.floor((index + 0.5) * step)];
    if (entry) picks.push(entry);
  }
  return picks;
}

export const EVIDENCE_SOURCE_LABELS: Record<VideoEvidenceSource, string> = {
  timeline: '时序段',
  replay: '重放段',
  scripted: '剧本段',
};

function buildSheetLegend(frames: VideoEvidenceSheetFrame[]): string {
  const parts = frames.map((frame) => (
    `第 ${frame.tile} 格=${EVIDENCE_SOURCE_LABELS[frame.source]} ${frame.timelineRun} 第 ${frame.frameIndex} 帧`
    + `（视频 ${(frame.atMs / 1000).toFixed(2)}s，${frame.kinds.join('/')}）`
  ));
  return [
    '图像顺序：第 1 张为当前最终截图；第 2 张为异常时刻多帧拼图（按行优先，从左到右、从上到下）。',
    `拼图帧：${parts.join('；')}。`,
    '拼图只展示过程片段，不能替代第 1 张当前截图判断最终界面状态；检查项针对最终界面时以第 1 张为准。',
  ].join('\n');
}

function buildWindows(entries: AnomalyEntry[], sceneDurationMs: number): ClipWindow[] {
  const windows: ClipWindow[] = [];
  for (const entry of entries) {
    const existing = windows.find((window) => (
      entry.atMs >= window.startMs && entry.atMs <= window.endMs
    ));
    if (existing) {
      existing.entries.push(entry);
      continue;
    }
    if (windows.length >= MAX_CLIPS) continue;
    const startMs = Math.max(0, entry.atMs - CLIP_PADDING_MS);
    const endMs = Math.min(
      Math.max(sceneDurationMs, entry.atMs + 500),
      entry.atMs + CLIP_PADDING_MS,
    );
    windows.push({ startMs, endMs, anchor: entry, entries: [entry] });
  }
  return windows;
}

function dedupeClipAnomalies(items: VideoClip['anomalies']): VideoClip['anomalies'] {
  const seen = new Set<string>();
  const result: VideoClip['anomalies'] = [];
  for (const item of items) {
    const key = `${item.kind}\0${item.frameIndex}\0${item.atMs}`;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(item);
  }
  return result;
}

export interface BuildVideoEvidenceInput {
  ffmpegPath: string;
  videoAbs: string;
  sourceRelative: string;
  runDir: string;
  sceneDirAbs: string;
  sceneDurationMs: number;
  runs: TimelineEvidenceRun[];
}

export async function buildVideoEvidence(input: BuildVideoEvidenceInput): Promise<SceneVideoEvidence> {
  const entries: AnomalyEntry[] = [];
  for (const run of input.runs) {
    if (!(run.fps > 0) || !Number.isFinite(run.startOffsetMs)) continue;
    for (const anomaly of run.anomalies) {
      const frameOffsetMs = ((anomaly.frameIndex - 1) / run.fps) * 1000;
      const clampedOffsetMs = run.durationMs === undefined
        ? frameOffsetMs
        : Math.min(frameOffsetMs, Math.max(0, run.durationMs));
      const atMs = Math.max(0, Math.round(run.startOffsetMs + clampedOffsetMs));
      entries.push({
        run: run.run,
        source: run.source,
        fps: run.fps,
        anomaly,
        atMs,
      });
    }
  }
  entries.sort((left, right) => left.atMs - right.atMs || left.anomaly.frameIndex - right.anomaly.frameIndex);
  if (entries.length === 0) return { clips: [], sheetFrames: [] };

  const evidenceDirAbs = path.join(input.sceneDirAbs, 'evidence');
  await ensureDir(evidenceDirAbs);
  const warnings: string[] = [];
  const clips: VideoClip[] = [];

  const windows = buildWindows(entries, input.sceneDurationMs);
  for (let index = 0; index < windows.length; index += 1) {
    const window = windows[index]!;
    const id = `clip-${String(index + 1).padStart(2, '0')}`;
    const targetAbs = path.join(evidenceDirAbs, `${id}.webm`);
    const result = await extractClip(
      input.ffmpegPath,
      input.videoAbs,
      (window.startMs / 1000).toFixed(3),
      ((window.endMs - window.startMs) / 1000).toFixed(3),
      targetAbs,
    );
    if (!result.ok) {
      warnings.push(`片段 ${index + 1} 裁剪失败：${result.error ?? '未知原因'}`);
      continue;
    }
    clips.push({
      id,
      video: relativeTo(input.runDir, targetAbs),
      startMs: window.startMs,
      durationMs: window.endMs - window.startMs,
      source: window.anchor.source,
      timelineRun: window.anchor.run,
      frameIndex: window.anchor.anomaly.frameIndex,
      fps: window.anchor.fps,
      anomalies: dedupeClipAnomalies(window.entries.map((entry) => ({
        kind: entry.anomaly.kind,
        severity: entry.anomaly.severity,
        frameIndex: entry.anomaly.frameIndex,
        atMs: entry.atMs,
      }))),
    });
  }

  const picks = pickSheetEntries(entries);
  const sheetFrames: VideoEvidenceSheetFrame[] = [];
  const sheetPngs: PNG[] = [];
  for (const [index, pick] of picks.entries()) {
    const png = await extractFramePng(
      input.ffmpegPath,
      input.videoAbs,
      pick.atMs,
      path.join(evidenceDirAbs, `sheet-frame-${index + 1}.png`),
    );
    if (!png) {
      warnings.push(`拼图帧（时序段 ${pick.run} 第 ${pick.anomaly.frameIndex} 帧）提取失败`);
      continue;
    }
    sheetPngs.push(png);
    sheetFrames.push({
      tile: sheetFrames.length + 1,
      source: pick.source,
      timelineRun: pick.run,
      frameIndex: pick.anomaly.frameIndex,
      atMs: pick.atMs,
      kinds: [pick.anomaly.kind],
    });
  }

  let sheet: EvidenceSheet | undefined;
  let contactSheet: string | undefined;
  if (sheetPngs.length > 0) {
    const sheetPng = composeSheet(sheetPngs);
    const buffer = PNG.sync.write(sheetPng);
    const sheetAbs = path.join(evidenceDirAbs, 'contact-sheet.png');
    await getDeps().fs.writeFile(sheetAbs, buffer);
    contactSheet = relativeTo(input.runDir, sheetAbs);
    sheet = { buffer, legend: buildSheetLegend(sheetFrames) };
  }

  const artifactAbs = path.join(evidenceDirAbs, 'clips.json');
  const warning = warnings.length > 0 ? warnings.join('；') : undefined;
  await writeJson(artifactAbs, {
    schema_version: 'eyguard.video-evidence/1',
    source: input.sourceRelative,
    scene_duration_ms: input.sceneDurationMs,
    clips,
    sheet_frames: sheetFrames,
    warning: warning ?? null,
  });

  return {
    clips,
    source: input.sourceRelative,
    ...(contactSheet ? { contactSheet } : {}),
    sheetFrames,
    artifact: relativeTo(input.runDir, artifactAbs),
    ...(warning ? { warning } : {}),
    ...(sheet ? { sheet } : {}),
  };
}
