import { createHash } from 'node:crypto';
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
): string {
  const hash = createHash('sha256');
  hash.update(provider.name);
  hash.update('\0');
  hash.update(provider.model);
  hash.update('\0');
  hash.update(imageHash);
  hash.update('\0');
  hash.update(systemPrompt);
  hash.update('\0');
  hash.update(userPrompt);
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
}
