import { readdir } from 'node:fs/promises';
import path from 'node:path';
import type {
  Config,
  PerfBaselineBinding,
  PerfBaselineEntry,
  PerfBaselineMetrics,
  ScreenshotBaselineBinding,
  SpecBaselineBindings,
  SpecBaselineBindingSummary,
} from '../types.js';
import { baselineImagePath, baselineMetaPath } from '../baseline/store.js';
import { perfBaselineDir } from '../baseline/perf.js';
import { fileExists, readJson, sha256File } from '../util.js';

interface BaselineMetaShape {
  project?: string;
  scene?: string;
  viewport?: unknown;
  approvedAt?: string;
  approvedBy?: string;
  runId?: string;
  sha256?: string;
}

function configuredScenes(config: Config): string[] {
  const names = new Set<string>();
  for (const scene of config.scenes) names.add(scene.name);
  for (const scenario of config.joint.scenarios) {
    for (const channel of scenario.channels) {
      for (const scene of channel.scenes) names.add(scene.name);
    }
  }
  return [...names].sort((a, b) => a.localeCompare(b));
}

function isViewport(value: unknown): value is [number, number] {
  return Array.isArray(value) && value.length === 2
    && Number.isFinite(value[0]) && Number.isFinite(value[1]);
}

function isMetrics(value: unknown): value is PerfBaselineMetrics {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const obj = value as Record<string, unknown>;
  return ['avgMs', 'p95Ms', 'p99Ms', 'errorRate', 'rps'].every((key) => {
    const metric = obj[key];
    return typeof metric === 'number' && Number.isFinite(metric);
  });
}

async function digestOrNull(file: string): Promise<string | null> {
  try {
    return await sha256File(file);
  } catch {
    return null;
  }
}

async function readMeta(file: string): Promise<BaselineMetaShape | null> {
  try {
    const value = await readJson<BaselineMetaShape>(file);
    return value && typeof value === 'object' ? value : null;
  } catch {
    return null;
  }
}

async function screenshotBinding(config: Config, scene: string): Promise<ScreenshotBaselineBinding> {
  const image = baselineImagePath(config, scene);
  const metaFile = baselineMetaPath(config, scene);
  const [imageExists, metaExists] = await Promise.all([fileExists(image), fileExists(metaFile)]);
  const meta = metaExists ? await readMeta(metaFile) : null;
  const imageSha256 = imageExists ? await digestOrNull(image) : null;
  const metaSha256 = metaExists ? await digestOrNull(metaFile) : null;

  let status: ScreenshotBaselineBinding['status'];
  if (!imageExists && !metaExists) status = 'missing';
  else if (!metaExists) status = 'missing_meta';
  else if (!imageExists) status = 'missing_image';
  else if (imageSha256 === null) status = 'unreadable';
  else if (!meta
    || meta.project !== config.project
    || meta.scene !== scene
    || typeof meta.sha256 !== 'string'
    || !/^[a-f0-9]{64}$/i.test(meta.sha256)
    || !isViewport(meta.viewport)
    || typeof meta.approvedAt !== 'string') {
    status = 'invalid_meta';
  } else if (imageSha256 !== meta.sha256.toLowerCase()) {
    status = 'sha_mismatch';
  } else {
    status = 'approved';
  }

  return {
    scene,
    status,
    imageSha256,
    metaSha256,
    approvedAt: meta?.approvedAt ?? null,
    approvedBy: meta?.approvedBy ?? null,
    runId: meta?.runId ?? null,
    viewport: isViewport(meta?.viewport) ? meta.viewport : null,
  };
}

async function perfBindings(config: Config, scene: string): Promise<PerfBaselineBinding[]> {
  const dir = perfBaselineDir(config, scene);
  let names: string[];
  try {
    const entries = await readdir(dir, { withFileTypes: true });
    names = entries
      .filter((entry) => entry.isFile() && entry.name.endsWith('.json'))
      .map((entry) => entry.name)
      .sort((a, b) => a.localeCompare(b));
  } catch {
    return [];
  }

  const bindings: PerfBaselineBinding[] = [];
  for (const name of names) {
    const load = name.slice(0, -'.json'.length);
    const file = path.join(dir, name);
    const sha256 = await digestOrNull(file);
    let entry: PerfBaselineEntry | null = null;
    try {
      entry = await readJson<PerfBaselineEntry>(file);
    } catch {
      entry = null;
    }
    const valid = entry !== null
      && entry.schema === 'eyguard.perf-baseline/1'
      && entry.project === config.project
      && entry.scene === scene
      && entry.load === load
      && isMetrics(entry.metrics);
    const validEntry = valid ? entry : null;
    bindings.push({
      scene,
      load,
      status: sha256 === null ? 'unreadable' : validEntry ? 'present' : 'invalid',
      sha256,
      approvedAt: validEntry?.approvedAt ?? null,
      approvedBy: validEntry?.approvedBy ?? null,
      runId: validEntry?.runId ?? null,
      metrics: validEntry?.metrics ?? null,
    });
  }
  return bindings;
}

export async function collectBaselineBindings(config: Config): Promise<SpecBaselineBindings> {
  const scenes = configuredScenes(config);
  const screenshots: ScreenshotBaselineBinding[] = [];
  for (const scene of scenes) screenshots.push(await screenshotBinding(config, scene));

  const perf: PerfBaselineBinding[] = [];
  if (config.type === 'perf') {
    for (const scene of scenes) perf.push(...await perfBindings(config, scene));
  }
  perf.sort((a, b) => a.scene.localeCompare(b.scene) || a.load.localeCompare(b.load));
  return { screenshots, perf };
}

export function baselineBindingSections(bindings: SpecBaselineBindings): Array<[string, unknown]> {
  return [
    ['screenshot_baselines', bindings.screenshots],
    ['perf_baselines', bindings.perf],
  ];
}

export function damagedBaselineBindings(bindings: SpecBaselineBindings): string[] {
  const damaged: string[] = [];
  for (const item of bindings.screenshots) {
    if (item.status !== 'approved' && item.status !== 'missing') {
      damaged.push(`截图 ${item.scene}：${item.status}`);
    }
  }
  for (const item of bindings.perf) {
    if (item.status !== 'present') damaged.push(`性能 ${item.scene}/${item.load}：${item.status}`);
  }
  return damaged;
}

export function summarizeBaselineBindings(bindings: SpecBaselineBindings): SpecBaselineBindingSummary {
  return {
    screenshots: bindings.screenshots.length,
    verifiedScreenshots: bindings.screenshots.filter((item) => item.status === 'approved').length,
    perf: bindings.perf.length,
    scenes: bindings.screenshots.map((item) => item.scene),
    perfRefs: bindings.perf.map((item) => `${item.scene}/${item.load}`),
  };
}
