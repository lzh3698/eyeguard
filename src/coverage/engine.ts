import type { Config, CoverageReport, ExploreResult, SceneResult } from '../types.js';

function coveredTypes(scenes: SceneResult[]): string[] {
  const covered = new Set<string>();
  for (const scene of scenes) {
    for (const check of scene.checks) {
      if (
        check.status === 'uncompiled'
        || check.status === 'not_run'
        || check.status === 'not_applicable'
      ) {
        continue;
      }
      if (check.status === 'unknown' && check.evaluated !== true) continue;
      if (
        check.type === 'deterministic' || check.type === 'protocol'
        || check.type === 'metric' || check.type === 'vision'
        || check.type === 'subjective' || check.type === 'probe'
      ) {
        covered.add(check.type);
      }
    }
    if (scene.probes?.some((probe) => probe.status === 'sampled') || (scene.traversals?.length ?? 0) > 0) {
      covered.add('probe');
    }
    if (scene.critic?.status === 'evaluated' || scene.critic?.status === 'rules_only') {
      covered.add('critic');
    }
  }
  return [...covered].sort();
}

export function evaluateCoverage(
  config: Config,
  scenes: SceneResult[],
  explore?: Pick<ExploreResult, 'states'>,
): CoverageReport {
  const required = config.gate.coverage;
  const coveredScenes = scenes.map((scene) => scene.name);
  const sceneSet = new Set(coveredScenes);
  const missingScenes = required.requiredScenes.filter((name) => !sceneSet.has(name));

  const coveredCheckTypes = coveredTypes(scenes);
  const typeSet = new Set(coveredCheckTypes);
  const missingCheckTypes = required.requiredCheckTypes.filter((type) => !typeSet.has(type));

  const notes: string[] = [];
  const coveredStates = explore
    ? [...new Set(explore.states.map((state) => state.label))].sort()
    : [];
  const stateSet = new Set(coveredStates);
  const missingStates = required.requiredStates.filter((name) => !stateSet.has(name));
  if (required.requiredStates.length > 0) {
    if (explore) {
      notes.push(`状态覆盖按探索得到的状态标签匹配（已覆盖：${coveredStates.join('、') || '无'}）`);
    } else {
      notes.push('未启用 explorer，暂无状态覆盖追踪，required_states 一律视为未覆盖');
    }
  }
  if (explore && missingScenes.length > 0) {
    notes.push('explorer 自主探索不计入 required_scenes，场景覆盖仅由 scenes 提供');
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
    coveredStates,
  };
}
