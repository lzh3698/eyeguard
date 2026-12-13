// 运行级降级结果（D-201 从 run.ts 拆出）：场景/探索内部异常时的 fail-closed 产物。
import type { Config, DiffResult, ExploreResult, SceneConfig, SceneResult } from '../types.js';
import { nowIso, truncate } from '../util.js';
import { emptyCapture } from './scene-common.js';

/** 探索启动失败：保留预算与门禁输入，结论至少需复核。 */
export function fallbackExplore(config: Config, error: unknown): ExploreResult {
  const message = truncate((error as Error)?.message ?? String(error), 1000);
  const required = config.gate.coverage;
  return {
    enabled: true,
    adapter: config.type === 'desktop' ? 'desktop' : 'web',
    status: 'failed',
    reason: message,
    startedAt: nowIso(),
    finishedAt: nowIso(),
    durationMs: 0,
    goal: config.explorer.goal,
    budget: config.explorer.budget,
    usage: { steps: 0, minutes: 0, tokens: 0 },
    states: [],
    edges: [],
    steps: [],
    findings: [],
    bugs: [],
    plannerCalls: 0,
    plannerErrors: 1,
    plannerTokens: 0,
    coverage: {
      passed: required.requiredScenes.length === 0
        && required.requiredCheckTypes.length === 0
        && required.requiredStates.length === 0,
      requiredScenes: required.requiredScenes,
      missingScenes: required.requiredScenes,
      requiredCheckTypes: required.requiredCheckTypes,
      missingCheckTypes: required.requiredCheckTypes,
      requiredStates: required.requiredStates,
      missingStates: required.requiredStates,
      notes: ['探索启动失败，无法计算状态覆盖'],
      coveredScenes: [],
      coveredCheckTypes: [],
      coveredStates: [],
    },
    verdict: 'needs_review',
    reasons: [`探索启动失败：${message}`],
  };
}

function emptyDiff(threshold: number, message: string): DiffResult {
  return { status: 'error', threshold, message };
}

/** 场景内部异常：不伪造通过证据，直接阻断该场景。 */
export function fallbackScene(scene: SceneConfig, error: unknown, threshold: number): SceneResult {
  const message = truncate((error as Error)?.message ?? String(error), 1000);
  return {
    name: scene.name,
    verdict: 'blocked',
    reasons: [`场景内部错误：${message}`],
    startedAt: nowIso(),
    durationMs: 0,
    actions: [],
    checks: [],
    capture: emptyCapture(),
    diff: emptyDiff(threshold, message),
    baseline: { status: 'missing', message: '场景未完成，无法确认基线' },
    screenshots: [],
    error: message,
  };
}
