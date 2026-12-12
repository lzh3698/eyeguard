import { copyFile, mkdir, appendFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Config } from '../types.js';
import { ensureDir, readJson, sha256File, writeJson } from '../util.js';

export interface BaselineMeta {
  project: string;
  scene: string;
  viewport: [number, number];
  approvedAt: string;
  approvedBy: string;
  runId: string;
  sourceImage: string;
  sha256: string;
}

export interface InstallBaselineOptions {
  sourceImage: string;
  runId: string;
  viewport: [number, number];
  approvedBy?: string;
  audit?: {
    forced?: boolean;
    impact?: Record<string, unknown>;
  };
}

function timestampForFile(): string {
  return new Date().toISOString().replace(/[:.]/g, '-');
}

export function baselineRoot(config: Config): string {
  return path.resolve(config.configDir, config.baseline.dir);
}

export function baselineSceneDir(config: Config, scene: string): string {
  return path.join(baselineRoot(config), config.project, scene);
}

export function baselineImagePath(config: Config, scene: string): string {
  return path.join(baselineSceneDir(config, scene), 'baseline.png');
}

export function baselineMetaPath(config: Config, scene: string): string {
  return path.join(baselineSceneDir(config, scene), 'meta.json');
}

export async function readBaselineMeta(config: Config, scene: string): Promise<BaselineMeta | null> {
  try {
    const meta = await readJson<unknown>(baselineMetaPath(config, scene));
    // 手工编辑或旧版本可能写出缺字段的 meta；调用方会直接读取 viewport/sha256，
    // 这里统一拒绝畸形结构，让上层按「缺少审批记录」给出告警而不是抛 TypeError。
    if (!meta || typeof meta !== 'object' || Array.isArray(meta)) return null;
    const record = meta as Record<string, unknown>;
    const validViewport = Array.isArray(record.viewport)
      && record.viewport.length === 2
      && record.viewport.every((value) => typeof value === 'number' && Number.isFinite(value));
    if (typeof record.project !== 'string'
      || typeof record.scene !== 'string'
      || !validViewport
      || typeof record.approvedAt !== 'string'
      || typeof record.approvedBy !== 'string'
      || typeof record.runId !== 'string'
      || typeof record.sourceImage !== 'string'
      || typeof record.sha256 !== 'string') {
      return null;
    }
    return meta as BaselineMeta;
  } catch {
    return null;
  }
}

async function appendApprovalLog(config: Config, entry: Record<string, unknown>): Promise<void> {
  const logPath = path.join(baselineRoot(config), 'approvals.jsonl');
  await ensureDir(path.dirname(logPath));
  await appendFile(logPath, `${JSON.stringify(entry)}\n`, 'utf8');
}

export async function installBaseline(
  config: Config,
  scene: string,
  options: InstallBaselineOptions,
): Promise<BaselineMeta> {
  const sceneDir = baselineSceneDir(config, scene);
  await ensureDir(sceneDir);

  const target = baselineImagePath(config, scene);
  await mkdir(path.join(sceneDir, 'history'), { recursive: true });
  try {
    await copyFile(target, path.join(sceneDir, 'history', `${timestampForFile()}.png`));
  } catch {
    // 首次批准时没有旧基线，无需归档
  }
  await copyFile(options.sourceImage, target);

  const meta: BaselineMeta = {
    project: config.project,
    scene,
    viewport: options.viewport,
    approvedAt: new Date().toISOString(),
    approvedBy: options.approvedBy ?? (os.userInfo().username || 'unknown'),
    runId: options.runId,
    sourceImage: options.sourceImage,
    sha256: await sha256File(target),
  };
  await writeJson(baselineMetaPath(config, scene), meta);
  await appendApprovalLog(config, {
    action: 'approve',
    ...meta,
    ...(options.audit?.forced ? { forced: true } : {}),
    ...(options.audit?.impact ? { impact: options.audit.impact } : {}),
  });
  return meta;
}
