import path from 'node:path';
import type { Config, CriticProviderOutput } from '../types.js';
import { fileExists, readJson, writeJson } from '../util.js';
import { pruneVisionCache, visionCacheDir } from '../vision/cache.js';

interface CriticCacheEntry {
  version: 1;
  createdAt: string;
  output: CriticProviderOutput;
}

function cachePath(config: Config, key: string): string {
  return path.join(visionCacheDir(config), `critic-${key}.json`);
}

export async function readCriticCache(
  config: Config,
  key: string,
): Promise<CriticProviderOutput | null> {
  if (!config.vision.cache.enabled) return null;
  const filePath = cachePath(config, key);
  if (!(await fileExists(filePath))) return null;
  try {
    const entry = await readJson<CriticCacheEntry>(filePath);
    if (entry.version !== 1 || !entry.output || entry.output.status !== 'ok') return null;
    return { ...entry.output, cached: true, attempts: 0, durationMs: 0, costUsd: 0 };
  } catch {
    return null;
  }
}

export async function writeCriticCache(
  config: Config,
  key: string,
  output: CriticProviderOutput,
): Promise<void> {
  if (!config.vision.cache.enabled || output.status !== 'ok') return;
  const entry: CriticCacheEntry = {
    version: 1,
    createdAt: new Date().toISOString(),
    output,
  };
  await writeJson(cachePath(config, key), entry);
  await pruneVisionCache(config);
}
