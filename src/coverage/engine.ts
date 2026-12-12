import type { CheckResult, Config, CoverageReport, ExploreResult, SceneResult } from '../types.js';

function coveredTypes(scenes: SceneResult[], extraChecks: CheckResult[] = []): string[] {
  const covered = new Set<string>();
  const addCheck = (check: CheckResult): void => {
    if (
      check.status === 'uncompiled'
      || check.status === 'not_run'
      || check.status === 'not_applicable'
    ) {
      return;
    }
    if (check.status === 'unknown' && check.evaluated !== true) return;
    if (
      check.type === 'deterministic' || check.type === 'protocol'
      || check.type === 'metric' || check.type === 'vision'
      || check.type === 'subjective' || check.type === 'probe'
    ) {
      covered.add(check.type);
    }
  };
  for (const scene of scenes) {
    for (const check of scene.checks) addCheck(check);
    if (scene.probes?.some((probe) => probe.status === 'sampled')
      || (scene.traversals?.some((traversal) => traversal.status !== 'failed') ?? false)) {
      covered.add('probe');
    }
    if (scene.critic?.status === 'evaluated' || scene.critic?.status === 'rules_only') {
      covered.add('critic');
    }
  }
  for (const check of extraChecks) addCheck(check);
  return [...covered].sort();
}

export function evaluateCoverage(
  config: Config,
  scenes: SceneResult[],
  explore?: Pick<ExploreResult, 'states'>,
  extraChecks: CheckResult[] = [],
): CoverageReport {
  const required = config.gate.coverage;
  // 场景内部错误（fallbackScene）或动作中断不能算“场景已覆盖”，否则全部崩溃时覆盖报告仍显示 100%。
  const coveredScenes = scenes.filter((scene) => scene.error === undefined).map((scene) => scene.name);
  const sceneSet = new Set(coveredScenes);
  const incompleteScenes = scenes.filter((scene) => scene.error !== undefined).map((scene) => scene.name);
  const missingScenes = required.requiredScenes.filter((name) => !sceneSet.has(name));

  const coveredCheckTypes = coveredTypes(scenes, extraChecks);
  const typeSet = new Set(coveredCheckTypes);
  const missingCheckTypes = required.requiredCheckTypes.filter((type) => !typeSet.has(type));

  const notes: string[] = [];
  if (
    required.requiredScenes.length === 0
    && required.requiredCheckTypes.length === 0
    && required.requiredStates.length === 0
  ) {
    notes.push('覆盖率门禁未配置 required_scenes / required_check_types / required_states，本次不检查覆盖门槛');
  }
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
  if (incompleteScenes.length > 0) {
    notes.push(`未完成场景不计入覆盖：${incompleteScenes.join('、')}`);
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
