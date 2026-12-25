import { readdir } from 'node:fs/promises';
import path from 'node:path';
import type { Config, RunResult } from '../types.js';
import { fileExists, readJson } from '../util.js';

export function resolveRunDir(config: Config, runId: string): string {
  if (!/^[A-Za-z0-9._-]+$/.test(runId) || runId === '.' || runId === '..') {
    throw new Error(`运行 ID 不合法：${runId}`);
  }
  return path.resolve(config.configDir, '.eyeguard', 'runs', runId);
}

export async function readRunResult(config: Config, runId: string): Promise<{ result: RunResult; runDir: string }> {
  const runDir = resolveRunDir(config, runId);
  const resultPath = path.join(runDir, 'result.json');
  if (!(await fileExists(resultPath))) {
    throw new Error(`找不到运行结果：${resultPath}`);
  }
  const result = await readJson<RunResult>(resultPath);
  // 旧版本/损坏的 result.json 可能字段缺失；排序与聚合都依赖 runId/createdAt，
  // 这里统一拒绝结构不完整的记录，避免在按时间排序时抛出 undefined.localeCompare。
  if (!result || typeof result !== 'object'
    || typeof result.runId !== 'string'
    || typeof result.createdAt !== 'string'
    || typeof result.project !== 'string'
    || !result.summary
    || !Array.isArray(result.scenes)) {
    throw new Error(`运行结果结构不完整：${resultPath}`);
  }
  return { result, runDir };
}

/**
 * 查找当前项目最近一次运行结果：按 runs 目录内 result.json 的 createdAt 倒序（并列按 runId 倒序）。
 * 损坏/不完整或属于其它项目的记录会被跳过；没有可用运行返回 undefined。
 */
export async function findLatestRunResult(config: Config): Promise<{ result: RunResult; runDir: string } | undefined> {
  const runsDir = path.resolve(config.configDir, '.eyeguard', 'runs');
  let entries;
  try {
    entries = await readdir(runsDir, { withFileTypes: true });
  } catch {
    return undefined;
  }
  const candidates: Array<{ result: RunResult; runDir: string }> = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name === '.' || entry.name === '..') continue;
    try {
      const loaded = await readRunResult(config, entry.name);
      if (loaded.result.project === config.project) candidates.push(loaded);
    } catch {
      // 跳过损坏或不完整的运行目录，不把不可读记录当作最近运行
    }
  }
  candidates.sort((a, b) => b.result.createdAt.localeCompare(a.result.createdAt)
    || b.result.runId.localeCompare(a.result.runId));
  return candidates[0];
}
