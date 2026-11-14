import path from 'node:path';
import type { Config, RunResult } from '../types.js';
import { fileExists, readJson, safeSegment } from '../util.js';
import { installBaseline, type BaselineMeta } from './store.js';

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

export interface ApproveSceneInput {
  config: Config;
  runId: string;
  scene: string;
  force?: boolean;
}

export interface ApproveSceneOutput {
  runId: string;
  scene: string;
  meta: BaselineMeta;
}

export async function approveSceneBaseline(input: ApproveSceneInput): Promise<ApproveSceneOutput> {
  const { config, runId, scene } = input;
  const run = await readRunResult(config, runId);
  if (run.result.project !== config.project) {
    throw new Error(`该运行属于项目「${run.result.project}」，与配置项目「${config.project}」不一致`);
  }
  const sceneResult = run.result.scenes.find((item) => item.name === scene);
  if (!sceneResult) throw new Error(`运行 ${runId} 中没有场景「${scene}」`);
  if (sceneResult.verdict === 'blocked' && !input.force) {
    throw new Error('该场景当前为「阻断」，拒绝批准基线；确认截图无误可显式使用 force');
  }
  const currentAbs = path.join(run.runDir, 'scenes', safeSegment(scene), 'current.png');
  if (!(await fileExists(currentAbs))) {
    throw new Error(`该运行没有场景「${scene}」的 current.png 截图`);
  }
  const meta = await installBaseline(config, scene, {
    sourceImage: currentAbs,
    runId,
    viewport: [config.viewport.width, config.viewport.height],
  });
  return { runId, scene, meta };
}
