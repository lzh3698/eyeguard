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
  return { result: await readJson<RunResult>(resultPath), runDir };
}
