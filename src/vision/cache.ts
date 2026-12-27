import { createHash } from 'node:crypto';
import { readdir, stat, unlink } from 'node:fs/promises';
import path from 'node:path';
import type { Config, VisionCheckOutput, VisionProviderConfig } from '../types.js';
import { ensureDir, fileExists, readJson, writeJson } from '../util.js';

interface CacheEntry {
  version: 1;
  provider: string;
  model: string;
  createdAt: string;
  checks: VisionCheckOutput[];
}

export function visionCacheDir(config: Config): string {
  return path.resolve(config.configDir, config.vision.cache.dir);
}

export function visionCacheKey(
  provider: VisionProviderConfig,
  imageHash: string,
  systemPrompt: string,
  userPrompt: string,
  extraImageHashes: string[] = [],
): string {
  const hash = createHash('sha256');
  hash.update(provider.name);
  hash.update('\0');
  hash.update(provider.model);
  hash.update('\0');
  hash.update(provider.modelVersion ?? '');
  hash.update('\0');
  hash.update(String(provider.temperature));
  hash.update('\0');
  hash.update(String(provider.maxTokens));
  hash.update('\0');
  hash.update(provider.local ? 'local' : 'remote');
  hash.update('\0');
  hash.update(imageHash);
  hash.update('\0');
  hash.update(systemPrompt);
  hash.update('\0');
  hash.update(userPrompt);
  for (const extra of extraImageHashes) {
    hash.update('\0');
    hash.update(extra);
  }
  return hash.digest('hex');
}

export async function readVisionCache(config: Config, key: string): Promise<VisionCheckOutput[] | null> {
  if (!config.vision.cache.enabled) return null;
  const filePath = path.join(visionCacheDir(config), `${key}.json`);
  if (!(await fileExists(filePath))) return null;
  try {
    const entry = await readJson<CacheEntry>(filePath);
    if (entry.version !== 1 || !Array.isArray(entry.checks)) return null;
    return entry.checks;
  } catch {
    return null;
  }
}

export async function writeVisionCache(
  config: Config,
  key: string,
  provider: VisionProviderConfig,
  checks: VisionCheckOutput[],
): Promise<void> {
  if (!config.vision.cache.enabled) return;
  const dir = visionCacheDir(config);
  await ensureDir(dir);
  const entry: CacheEntry = {
    version: 1,
    provider: provider.name,
    model: provider.model,
    createdAt: new Date().toISOString(),
    checks,
  };
  await writeJson(path.join(dir, `${key}.json`), entry);
  await pruneVisionCache(config);
}

export interface CachePruneResult {
  scanned: number;
  removed: number;
}

let pruneQueue: Promise<unknown> = Promise.resolve();

export function pruneVisionCache(config: Config): Promise<CachePruneResult> {
  // 并发写入后的清理必须串行，否则两次 prune 可能各自基于旧列表把条目删空。
  const run = pruneQueue.then(() => pruneVisionCacheNow(config), () => pruneVisionCacheNow(config));
  pruneQueue = run.catch(() => undefined);
  return run;
}

async function pruneVisionCacheNow(config: Config): Promise<CachePruneResult> {
  const empty = { scanned: 0, removed: 0 };
  if (!config.vision.cache.enabled) return empty;
  const dir = visionCacheDir(config);
  let names: string[];
  try {
    names = (await readdir(dir)).filter((name) => name.endsWith('.json'));
  } catch {
    return empty;
  }
  if (names.length <= config.vision.cache.maxEntries) return { scanned: names.length, removed: 0 };

  const entries = await Promise.all(names.map(async (name) => {
    const filePath = path.join(dir, name);
    try {
      const info = await stat(filePath);
      return { filePath, mtimeMs: info.mtimeMs };
    } catch {
      return null;
    }
  }));
  const sortable = entries.filter((entry): entry is { filePath: string; mtimeMs: number } => entry !== null);
  sortable.sort((a, b) => a.mtimeMs - b.mtimeMs);
  const excess = names.length - config.vision.cache.maxEntries;
  let removed = 0;
  for (const entry of sortable.slice(0, excess)) {
    try {
      await unlink(entry.filePath);
      removed += 1;
    } catch {
      // 缓存清理是尽力而为，失败不影响本次运行
    }
  }
  return { scanned: names.length, removed };
}
