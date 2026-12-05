import path from 'node:path';
import type { ExploreEvidenceClip, ExploreEvidenceResult } from '../types.js';
import { extractVideoClip } from '../record/video-evidence.js';
import { ensureDir, relativeTo, writeJson } from '../util.js';

export interface ExploreEvidenceAnchor {
  bugId: string;
  atMs: number;
}

export interface BuildExploreEvidenceInput {
  ffmpegPath: string;
  videoAbs: string;
  videoDurationMs: number;
  runDir: string;
  exploreDirAbs: string;
  anchors: ExploreEvidenceAnchor[];
}

const CLIP_PADDING_MS = 2000;
const MAX_CLIPS = 3;

interface ClipWindow {
  startMs: number;
  endMs: number;
  bugIds: string[];
}

export async function buildExploreVideoEvidence(
  input: BuildExploreEvidenceInput,
): Promise<ExploreEvidenceResult> {
  const evidenceDirAbs = path.join(input.exploreDirAbs, 'evidence');
  await ensureDir(evidenceDirAbs);
  const sorted = [...input.anchors].sort((left, right) => left.atMs - right.atMs);
  const windows: ClipWindow[] = [];
  for (const anchor of sorted) {
    const existing = windows.find((window) => (
      anchor.atMs >= window.startMs && anchor.atMs <= window.endMs
    ));
    if (existing) {
      if (!existing.bugIds.includes(anchor.bugId)) existing.bugIds.push(anchor.bugId);
      continue;
    }
    if (windows.length >= MAX_CLIPS) continue;
    windows.push({
      startMs: Math.max(0, anchor.atMs - CLIP_PADDING_MS),
      endMs: Math.min(
        Math.max(input.videoDurationMs, anchor.atMs + 500),
        anchor.atMs + CLIP_PADDING_MS,
      ),
      bugIds: [anchor.bugId],
    });
  }

  const warnings: string[] = [];
  const clips: ExploreEvidenceClip[] = [];
  for (let index = 0; index < windows.length; index += 1) {
    const window = windows[index]!;
    const id = `clip-${String(index + 1).padStart(2, '0')}`;
    const targetAbs = path.join(evidenceDirAbs, `${id}.webm`);
    const result = await extractVideoClip(
      input.ffmpegPath,
      input.videoAbs,
      (window.startMs / 1000).toFixed(3),
      ((window.endMs - window.startMs) / 1000).toFixed(3),
      targetAbs,
    );
    if (!result.ok) {
      warnings.push(`探索片段 ${index + 1} 裁剪失败：${result.error ?? '未知原因'}`);
      continue;
    }
    clips.push({
      id,
      video: relativeTo(input.runDir, targetAbs),
      startMs: window.startMs,
      durationMs: window.endMs - window.startMs,
      bugIds: window.bugIds,
    });
  }

  const artifactAbs = path.join(evidenceDirAbs, 'clips.json');
  await writeJson(artifactAbs, {
    schema_version: 'eyguard.explore-evidence/1',
    video: relativeTo(input.runDir, input.videoAbs),
    duration_ms: input.videoDurationMs,
    padding_ms: CLIP_PADDING_MS,
    max_clips: MAX_CLIPS,
    anchors: sorted.map((anchor) => ({ bug_id: anchor.bugId, at_ms: anchor.atMs })),
    clips: clips.map((clip) => ({
      id: clip.id,
      video: clip.video,
      start_ms: clip.startMs,
      duration_ms: clip.durationMs,
      bug_ids: clip.bugIds,
    })),
    ...(warnings.length > 0 ? { warnings } : {}),
  });
  return {
    clips,
    artifact: relativeTo(input.runDir, artifactAbs),
    ...(warnings.length > 0 ? { warning: warnings.join('；') } : {}),
  };
}
