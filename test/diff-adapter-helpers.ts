import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import {
  buildAdapterDiffReport,
} from '../src/diff/adapter.js';
import type { AdapterDiffItem, AdapterDiffReport, Config, RunResult } from '../src/types.js';

export const PREV_TIME = '2026-12-13T00:00:00.000Z';
export const CUR_TIME = '2026-12-13T00:00:01.000Z';

export type Kind = 'api' | 'cli' | 'embedded';

export function apiArtifact(
  status: number,
  body: unknown,
  responseExtra: Record<string, unknown> = {},
  topExtra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    request: { method: 'GET', url: 'http://127.0.0.1/health' },
    response: {
      status,
      headers: { 'content-type': 'application/json' },
      body,
      ...responseExtra,
    },
    error: null,
    ...topExtra,
  };
}

export function cliArtifact(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    command: 'node task.mjs',
    exit_code: 0,
    signal: null,
    changed_files: [],
    stdout: '',
    stderr: '',
    error: null,
    ...overrides,
  };
}

export function frameArtifact(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { sent: 'ping', response: 'pong', expectation: null, status: 'ok', error: undefined, ...overrides };
}

export function scene(
  name: string,
  options: {
    requests?: Array<{ name: string; artifact: string }>;
    executions?: Array<{ name: string; artifact: string }>;
    frames?: Array<{ name: string; artifact: string }>;
  } = {},
): RunResult['scenes'][number] {
  return {
    name,
    ...(options.requests ? { requests: options.requests } : {}),
    ...(options.executions ? { executions: options.executions } : {}),
    ...(options.frames ? { embedded: { frames: options.frames } } : {}),
  } as unknown as RunResult['scenes'][number];
}

export function evidenceOptions(kind: Kind, name: string, artifact: string): {
  requests?: Array<{ name: string; artifact: string }>;
  executions?: Array<{ name: string; artifact: string }>;
  frames?: Array<{ name: string; artifact: string }>;
} {
  if (kind === 'api') return { requests: [{ name, artifact }] };
  if (kind === 'cli') return { executions: [{ name, artifact }] };
  return { frames: [{ name, artifact }] };
}

export function configFor(root: string): Config {
  return { configDir: root, project: 'p', type: 'api' } as unknown as Config;
}

export async function writeArtifact(runDir: string, relative: string, value: unknown): Promise<void> {
  const target = path.join(runDir, relative);
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, typeof value === 'string' ? value : JSON.stringify(value), 'utf8');
}

export async function writeResult(runDir: string, result: unknown): Promise<void> {
  await mkdir(runDir, { recursive: true });
  await writeFile(path.join(runDir, 'result.json'), JSON.stringify(result), 'utf8');
}

export function baseResult(
  runId: string,
  createdAt: string,
  scenes: RunResult['scenes'],
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return { runId, project: 'p', type: 'api', createdAt, scenes, ...overrides };
}

export async function withRoot(run: (root: string) => Promise<void>): Promise<void> {
  const root = await mkdtemp(path.join(os.tmpdir(), 'eyeguard-diffx-'));
  try {
    await run(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

export async function pairItem(
  before: { kind: Kind; artifact: unknown } | null,
  after: { kind: Kind; artifact: unknown },
): Promise<AdapterDiffItem> {
  let item!: AdapterDiffItem;
  await withRoot(async (root) => {
    if (before) {
      const prevDir = path.join(root, '.eyeguard', 'runs', 'previous');
      const prevScene = scene('s', evidenceOptions(before.kind, 'x', 'before.json'));
      await writeResult(prevDir, baseResult('previous', PREV_TIME, [prevScene]));
      await writeArtifact(prevDir, 'before.json', before.artifact);
    }
    const curDir = path.join(root, 'cur');
    const curScene = scene('s', evidenceOptions(after.kind, 'x', 'after.json'));
    await writeResult(curDir, baseResult('current', CUR_TIME, [curScene]));
    await writeArtifact(curDir, 'after.json', after.artifact);
    const report = await buildAdapterDiffReport(
      configFor(root),
      { runId: 'current', project: 'p', type: 'api', createdAt: CUR_TIME, scenes: [curScene] },
      curDir,
    );
    item = report!.items[0]!;
  });
  return item;
}

export function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record).sort().map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'undefined';
}

export function expectedHash(value: unknown): string {
  return createHash('sha256').update(stableStringify(value)).digest('hex');
}

export function previewHashSuffix(value: string): string {
  return expectedHash(value).slice(0, 12);
}

export async function redactedPreview(input: string): Promise<string> {
  const item = await pairItem(
    { kind: 'api', artifact: apiArtifact(200, { msg: input }) },
    { kind: 'api', artifact: apiArtifact(200, { msg: `${input}Z` }) },
  );
  return item.changes[0]?.before ?? '';
}

export async function currentReport(
  root: string,
  current: { runId: string; project: string; type: RunResult['type']; createdAt: string; scenes: RunResult['scenes'] },
  runDir: string,
): Promise<AdapterDiffReport | undefined> {
  return buildAdapterDiffReport(configFor(root), current, runDir);
}
