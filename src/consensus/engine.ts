import type {
  CheckResult,
  Config,
  ConsensusDetectorConfig,
  ConsensusDetectorResult,
  ConsensusGroupConfig,
  ConsensusGroupResult,
  ConsensusReport,
  SceneResult,
  SecurityFinding,
  SecurityRunResult,
  Verdict,
} from '../types.js';
import { truncate } from '../util.js';

const CONSENSUS_BOUNDARY = '共识分组只比对显式引用的检测器结论（检查项 / 界面评审 / 安全发现），不自动推断检测器是否针对同一属性，也不做多数表决：任一检测器失败即不通过，缺证据一律不通过。共识结论只影响本次运行的三态判定，不替代各检测器自身的包络声明。';

export interface ConsensusSceneImpact {
  scene: string;
  verdict: Exclude<Verdict, 'pass'>;
  reason: string;
}

export interface ConsensusOutcome {
  report: ConsensusReport;
  sceneImpacts: ConsensusSceneImpact[];
}

function disabledReport(): ConsensusReport {
  return {
    schema: 'eyeguard.consensus/1',
    enabled: false,
    status: 'disabled',
    groups: [],
    passed: 0,
    failed: 0,
    conflicts: 0,
    incomplete: 0,
    verdictImpact: 'none',
    reasons: [],
    boundary: CONSENSUS_BOUNDARY,
  };
}

function result(
  kind: ConsensusDetectorResult['kind'],
  ref: string,
  status: ConsensusDetectorResult['status'],
  detail: string,
  scene?: string,
): ConsensusDetectorResult {
  return {
    kind,
    ...(scene ? { scene } : {}),
    ref,
    status,
    detail: truncate(detail, 300),
  };
}

function checkStatus(status: CheckResult['status']): ConsensusDetectorResult['status'] | 'absent' {
  if (status === 'pass') return 'pass';
  if (status === 'fail') return 'fail';
  if (status === 'unknown' || status === 'manual') return 'unknown';
  return 'absent';
}

function claimFromCheck(scene: SceneResult, checkId: string): ConsensusDetectorResult {
  const ref = `${scene.name}#${checkId}`;
  const check = scene.checks.find((item) => item.id === checkId);
  if (!check) {
    return result(
      'check',
      ref,
      'absent',
      `场景「${scene.name}」找不到检查项「${checkId}」：检查项可能未配置、未执行或 id 已变化`,
      scene.name,
    );
  }
  const status = checkStatus(check.status);
  const detail = `${check.description}（${check.type}/${check.source}，status=${check.status}）${check.detail ? `：${check.detail}` : ''}`;
  return result('check', ref, status, detail, scene.name);
}

function claimFromCritic(scene: SceneResult): ConsensusDetectorResult {
  const ref = `${scene.name}#critic`;
  const critic = scene.critic;
  if (!critic || !critic.enabled || critic.status === 'disabled') {
    return result('critic', ref, 'absent', `场景「${scene.name}」未启用界面评审`, scene.name);
  }
  if (critic.status === 'all_failed' || critic.status === 'error') {
    return result(
      'critic',
      ref,
      'unknown',
      `界面评审未完成：${critic.reason ?? critic.status}`,
      scene.name,
    );
  }
  if (critic.status === 'no_screenshot') {
    return result('critic', ref, 'unknown', '界面评审缺少截图证据', scene.name);
  }
  if (critic.status === 'rules_only') {
    return result('critic', ref, 'unknown', `界面评审仅完成规则层：${critic.reason ?? '评分模型不足'}`, scene.name);
  }
  if (critic.conflict) {
    return result(
      'critic',
      ref,
      'unknown',
      `界面评审模型评分分歧 ${critic.scoreGap ?? '?'} 分（布局 ${critic.layoutScore ?? '-'} / 美观 ${critic.aestheticScore ?? '-'}）`,
      scene.name,
    );
  }
  const serious = critic.issues.filter(
    (issue) => issue.severity === 'high' || issue.severity === 'medium',
  );
  const lowScore = (critic.layoutScore !== undefined && critic.layoutScore < 3)
    || (critic.aestheticScore !== undefined && critic.aestheticScore < 3);
  if (serious.length > 0 || lowScore) {
    const samples = serious.slice(0, 2).map((issue) => issue.description).join('；');
    return result(
      'critic',
      ref,
      'fail',
      `界面评审发现 ${serious.length} 个中高严重度问题${lowScore ? '且存在低分' : ''}${samples ? `：${samples}` : ''}`,
      scene.name,
    );
  }
  return result(
    'critic',
    ref,
    'pass',
    `界面评审完成且未发现中高严重度问题（布局 ${critic.layoutScore ?? '-'} / 美观 ${critic.aestheticScore ?? '-'}）`,
    scene.name,
  );
}

function claimFromSecurity(security: SecurityRunResult | undefined, selector: string): ConsensusDetectorResult {
  const ref = `security:${selector}`;
  if (!security || security.status === 'disabled') {
    return result('security', ref, 'absent', `安全审查未启用或没有结果（selector=${selector}）`);
  }
  const matches = security.findings.filter(
    (finding: SecurityFinding) => finding.ruleId === selector || finding.fingerprint === selector,
  );
  const open = matches.filter((finding) => finding.status === 'open');
  if (open.length > 0) {
    const severities = [...new Set(open.map((finding) => finding.severity))].join('/');
    return result(
      'security',
      ref,
      'fail',
      `安全发现 ${open.length} 项仍为开放状态（severity=${severities}）`,
    );
  }
  // 扫描器错误必须先于“命中项都已接受/误报”的通过分支：错误意味着覆盖不完整，
  // 即使旧的 accepted 命中存在也不能宣称该检测器通过。
  if (security.status === 'error') {
    return result('security', ref, 'unknown', '安全审查未完成，无法确认该检测器结论');
  }
  if (security.summary.scannerErrors > 0) {
    return result(
      'security',
      ref,
      'unknown',
      `安全扫描存在 ${security.summary.scannerErrors} 个扫描器错误，未发现问题不代表覆盖完整`,
    );
  }
  if (matches.length > 0) {
    return result(
      'security',
      ref,
      'pass',
      `${matches.length} 项匹配发现已标记为已接受或误报`,
    );
  }
  return result('security', ref, 'pass', '安全审查完成且未发现匹配规则/指纹的开放问题');
}

function claimForDetector(
  detector: ConsensusDetectorConfig,
  scenes: Map<string, SceneResult>,
  security: SecurityRunResult | undefined,
): ConsensusDetectorResult {
  if ('security' in detector) {
    return claimFromSecurity(security, detector.security);
  }
  const scene = scenes.get(detector.scene);
  if (!scene) {
    const ref = 'check' in detector ? `${detector.scene}#${detector.check}` : `${detector.scene}#critic`;
    return result(
      'check' in detector ? 'check' : 'critic',
      ref,
      'absent',
      `找不到场景「${detector.scene}」（可能未运行或名称拼写错误）`,
    );
  }
  return 'critic' in detector && detector.critic
    ? claimFromCritic(scene)
    : claimFromCheck(scene, (detector as { check: string }).check);
}

function worstImpact(
  a: ConsensusGroupResult['verdictImpact'],
  b: ConsensusGroupResult['verdictImpact'],
): ConsensusGroupResult['verdictImpact'] {
  const rank = { none: 0, needs_review: 1, blocked: 2 } as const;
  return rank[a] >= rank[b] ? a : b;
}

function groupImpact(
  status: ConsensusGroupResult['status'],
  config: Config,
): ConsensusGroupResult['verdictImpact'] {
  if (status === 'pass') return 'none';
  if (status === 'conflict') return config.consensus.onConflict;
  if (status === 'fail') return 'needs_review';
  return config.gate.allowUnknown ? 'needs_review' : 'blocked';
}

function evaluateGroup(
  group: ConsensusGroupConfig,
  scenes: Map<string, SceneResult>,
  security: SecurityRunResult | undefined,
  config: Config,
): ConsensusGroupResult {
  const detectors = group.detectors.map((detector) => claimForDetector(detector, scenes, security));
  const failed = detectors.filter((item) => item.status === 'fail');
  const passed = detectors.filter((item) => item.status === 'pass');
  const missing = detectors.filter(
    (item) => item.status === 'unknown' || item.status === 'absent',
  );
  let status: ConsensusGroupResult['status'];
  if (failed.length > 0 && passed.length > 0) status = 'conflict';
  else if (failed.length > 0) status = 'fail';
  else if (missing.length > 0) status = 'unknown';
  else status = 'pass';

  const impact = groupImpact(status, config);
  const summary = detectors
    .map((item) => `${item.kind}${item.scene ? `@${item.scene}` : ''}:${item.ref}=${item.status}`)
    .join('，');
  const prefix = status === 'conflict'
    ? '多检测器共识冲突'
    : status === 'fail'
      ? '多检测器共识失败'
      : status === 'unknown'
        ? '多检测器共识证据不完整'
        : '多检测器共识一致通过';
  const label = group.description ? `${group.id}（${group.description}）` : group.id;
  const reason = `${prefix}「${label}」：${summary}`;
  return {
    id: group.id,
    ...(group.description ? { description: group.description } : {}),
    status,
    verdictImpact: impact,
    detectors,
    reason,
  };
}

export function evaluateConsensus(
  config: Config,
  sceneResults: SceneResult[],
  security: SecurityRunResult | undefined,
): ConsensusOutcome {
  if (!config.consensus.enabled) {
    return { report: disabledReport(), sceneImpacts: [] };
  }
  const scenes = new Map(sceneResults.map((scene) => [scene.name, scene]));
  const groups = config.consensus.groups.map((group) => evaluateGroup(group, scenes, security, config));
  const reasons = groups
    .filter((group) => group.status !== 'pass')
    .map((group) => group.reason);
  let verdictImpact: ConsensusGroupResult['verdictImpact'] = 'none';
  for (const group of groups) verdictImpact = worstImpact(verdictImpact, group.verdictImpact);

  const sceneImpacts: ConsensusSceneImpact[] = [];
  for (const group of groups) {
    if (group.verdictImpact === 'none') continue;
    const involved = new Set(
      group.detectors
        .map((detector) => detector.scene)
        .filter((name): name is string => typeof name === 'string'),
    );
    for (const sceneName of involved) {
      sceneImpacts.push({
        scene: sceneName,
        verdict: group.verdictImpact,
        reason: group.reason,
      });
    }
  }

  return {
    report: {
      schema: 'eyeguard.consensus/1',
      enabled: true,
      status: 'evaluated',
      groups,
      passed: groups.filter((group) => group.status === 'pass').length,
      failed: groups.filter((group) => group.status === 'fail').length,
      conflicts: groups.filter((group) => group.status === 'conflict').length,
      incomplete: groups.filter((group) => group.status === 'unknown').length,
      verdictImpact,
      reasons,
      boundary: CONSENSUS_BOUNDARY,
    },
    sceneImpacts,
  };
}
