import type { Config, CoverageReport, SceneResult } from '../types.js';

function coveredTypes(scenes: SceneResult[]): string[] {
  const covered = new Set<string>();
  for (const scene of scenes) {
    for (const check of scene.checks) {
      if (check.status === 'uncompiled' || check.status === 'not_run') continue;
      if (check.status === 'unknown' && check.evaluated !== true) continue;
      if (check.type === 'deterministic' || check.type === 'vision' || check.type === 'subjective') {
        covered.add(check.type);
      }
    }
  }
  return [...covered].sort();
}

export function evaluateCoverage(config: Config, scenes: SceneResult[]): CoverageReport {
  const required = config.gate.coverage;
  const coveredScenes = scenes.map((scene) => scene.name);
  const sceneSet = new Set(coveredScenes);
  const missingScenes = required.requiredScenes.filter((name) => !sceneSet.has(name));

  const coveredCheckTypes = coveredTypes(scenes);
  const typeSet = new Set(coveredCheckTypes);
  const missingCheckTypes = required.requiredCheckTypes.filter((type) => !typeSet.has(type));

  const notes: string[] = [];
  const missingStates = [...required.requiredStates];
  if (missingStates.length > 0) {
    notes.push('P1 尚未实现状态覆盖追踪，required_states 一律视为未覆盖（P2 Explorer 实现）');
  }

  return {
    passed: missingScenes.length === 0 && missingCheckTypes.length === 0 && missingStates.length === 0,
    requiredScenes: required.requiredScenes,
    missingScenes,
    requiredCheckTypes: required.requiredCheckTypes,
    missingCheckTypes,
    requiredStates: required.requiredStates,
    missingStates,
    notes,
    coveredScenes,
    coveredCheckTypes,
  };
}
