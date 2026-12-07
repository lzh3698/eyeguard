import type {
  ExploreResult,
  JointScenarioResult,
  ProjectType,
  ReviewCategory,
  ReviewCluster,
  ReviewReport,
  SceneResult,
  SpecRunResult,
  Verdict,
} from '../types.js';
import { truncate } from '../util.js';

const REVIEW_BOUNDARY = '归因统计只基于本次运行内的原因文本与场景证据；不推断业务语义，也不替代人工判断。未归因原因必须保持可见，不得静默丢弃。';

interface RuleContext {
  scene?: SceneResult;
}

interface ReviewRule {
  code: string;
  label: string;
  category: ReviewCategory;
  deterministicizable: boolean;
  suggestion?: string;
  test: (reason: string, context: RuleContext) => boolean;
}

const RULES: ReviewRule[] = [
  {
    code: 'checks-uncompiled',
    label: '检查项无法编译',
    category: 'checks',
    deterministicizable: true,
    suggestion: '补齐表达式/参数或改为未启用声明，消除编译歧义',
    test: (reason) => reason.includes('无法编译的检查项'),
  },
  {
    code: 'vision-fail',
    label: '视觉检查失败（非高严重度）',
    category: 'vision',
    deterministicizable: false,
    suggestion: '核对截图证据，修复缺陷或确认可接受',
    test: (reason) => reason.includes('视觉检查失败'),
  },
  {
    code: 'vision-unknown',
    label: '视觉结论需人工复核（模型未知/冲突）',
    category: 'vision',
    deterministicizable: false,
    suggestion: '补充确定性规则或多检测器共识（OPT-L2-4）以减少逐次复核',
    test: (reason) => reason.includes('视觉结论需要人工复核'),
  },
  {
    code: 'vision-unavailable',
    label: '视觉检查无法评估',
    category: 'vision',
    deterministicizable: false,
    suggestion: '配置可用视觉模型或改写成确定性断言',
    test: (reason) => reason.includes('无法评估的视觉检查项'),
  },
  {
    code: 'check-unknown',
    label: '检查项结果未知（unknown）',
    category: 'checks',
    deterministicizable: false,
    suggestion: '确认证据边界；可稳定判定的业务规则用模板固化（OPT-L2-1）',
    test: (reason) => reason.includes('个 unknown 检查项'),
  },
  {
    code: 'critic-incomplete',
    label: '界面评审未完成',
    category: 'critic',
    deterministicizable: false,
    suggestion: '检查评审模型可用性后重跑',
    test: (reason) => reason.includes('界面评审未完成'),
  },
  {
    code: 'critic-no-screenshot',
    label: '界面评审缺少截图',
    category: 'critic',
    deterministicizable: true,
    suggestion: '为该场景配置截图动作',
    test: (reason) => reason.includes('界面评审没有截图证据'),
  },
  {
    code: 'critic-rules-only',
    label: '界面评审仅完成规则层',
    category: 'critic',
    deterministicizable: false,
    test: (reason) => reason.includes('界面评审仅完成规则层'),
  },
  {
    code: 'critic-conflict',
    label: '界面评审评分分歧',
    category: 'critic',
    deterministicizable: false,
    suggestion: '人工抽看截图；多检测器共识可降低分歧（OPT-L2-4）',
    test: (reason) => reason.includes('界面评审模型评分分歧'),
  },
  {
    code: 'critic-issues',
    label: '界面评审发现中高严重度问题',
    category: 'critic',
    deterministicizable: false,
    test: (reason) => reason.includes('界面评审发现'),
  },
  {
    code: 'critic-low-score',
    label: '界面评审低分',
    category: 'critic',
    deterministicizable: false,
    test: (reason) => reason.includes('界面评审低分'),
  },
  {
    code: 'recording-unavailable',
    label: '录屏证据不可用',
    category: 'recording',
    deterministicizable: true,
    suggestion: '配置 record.ffmpeg_path 或安装 ffmpeg；录屏不可用已自动降级为需复核',
    test: (reason) => reason.includes('录屏证据不可用') || reason.includes('探索录屏失败'),
  },
  {
    code: 'temporal-incomplete',
    label: '帧间检查未完成',
    category: 'temporal',
    deterministicizable: false,
    test: (reason) => reason.includes('帧间检查未完成'),
  },
  {
    code: 'temporal-anomalies',
    label: '帧间异常',
    category: 'temporal',
    deterministicizable: false,
    suggestion: '人工核对关键帧；误报高时调整帧间阈值',
    test: (reason) => reason.includes('帧间异常'),
  },
  {
    code: 'timeline-sampling-insufficient',
    label: '视觉时序采样不足',
    category: 'timeline',
    deterministicizable: false,
    suggestion: '按采样守卫建议调整通道/参数（OPT-L1-1）后重跑',
    test: (reason) => reason.includes('视觉时序采样不足'),
  },
  {
    code: 'timeline-incomplete',
    label: '视觉时序检查未完成',
    category: 'timeline',
    deterministicizable: false,
    test: (reason) => reason.includes('视觉时序检查未完成'),
  },
  {
    code: 'timeline-partial-failure',
    label: '部分时序采样失败',
    category: 'timeline',
    deterministicizable: false,
    test: (reason) => reason.includes('部分时序采样失败'),
  },
  {
    code: 'timeline-suppression-escalation',
    label: '抑制升级疑似真实缺陷',
    category: 'timeline',
    deterministicizable: false,
    suggestion: '优先人工核对升级候选（块坐标与帧区间已记录）',
    test: (reason) => reason.includes('视觉时序抑制升级'),
  },
  {
    code: 'timeline-anomalies',
    label: '视觉时序异常',
    category: 'timeline',
    deterministicizable: false,
    test: (reason) => reason.includes('视觉时序异常'),
  },
  {
    code: 'probe-incomplete',
    label: '探针序列检查未完成',
    category: 'probe',
    deterministicizable: false,
    test: (reason) => reason.includes('探针序列检查未完成'),
  },
  {
    code: 'probe-partial-failure',
    label: '部分探针路径不可用',
    category: 'probe',
    deterministicizable: false,
    test: (reason) => reason.includes('部分探针路径不可用'),
  },
  {
    code: 'probe-anomalies',
    label: '探针序列异常',
    category: 'probe',
    deterministicizable: false,
    test: (reason) => reason.includes('探针序列异常'),
  },
  {
    code: 'replay-incomplete',
    label: '重放一致性检查未完成',
    category: 'replay',
    deterministicizable: false,
    test: (reason) => reason.includes('重放一致性检查未完成'),
  },
  {
    code: 'replay-partial-failure',
    label: '部分重放失败或不可比',
    category: 'replay',
    deterministicizable: false,
    test: (reason) => reason.includes('部分重放失败或不可比'),
  },
  {
    code: 'replay-anomalies',
    label: '重放一致性异常',
    category: 'replay',
    deterministicizable: false,
    test: (reason) => reason.includes('重放一致性异常'),
  },
  {
    code: 'script-incomplete',
    label: '剧本断言检查未完成',
    category: 'scripted',
    deterministicizable: false,
    test: (reason) => reason.includes('剧本断言检查未完成'),
  },
  {
    code: 'script-partial-unknown',
    label: '部分剧本期望无法判定',
    category: 'scripted',
    deterministicizable: false,
    test: (reason) => reason.includes('部分剧本期望无法判定'),
  },
  {
    code: 'script-anomalies',
    label: '剧本断言异常',
    category: 'scripted',
    deterministicizable: false,
    test: (reason) => reason.includes('剧本断言异常'),
  },
  {
    code: 'traversal-incomplete',
    label: '游历未完成',
    category: 'traversal',
    deterministicizable: false,
    test: (reason) => reason.includes('游历未完成'),
  },
  {
    code: 'traversal-findings',
    label: '游历发现问题',
    category: 'traversal',
    deterministicizable: false,
    test: (reason) => reason.includes('游历发现') && reason.includes('个问题'),
  },
  {
    code: 'diff-no-screenshot',
    label: '场景没有截图，无法比对基线',
    category: 'diff',
    deterministicizable: true,
    suggestion: '为该场景配置截图动作，或调整核验方式',
    test: (reason) => reason.includes('本场景没有截图'),
  },
  {
    code: 'diff-no-baseline',
    label: '没有可用基线',
    category: 'diff',
    deterministicizable: true,
    suggestion: '建立并批准截图基线（OPT-L3-3 一次性审批后不再逐次确认）',
    test: (reason) => reason.includes('没有可用基线'),
  },
  {
    code: 'diff-threshold',
    label: '像素差异超过阈值',
    category: 'diff',
    deterministicizable: false,
    suggestion: '核对 UI 变更并更新基线，或调整 diff 阈值',
    test: (reason) => reason.includes('像素差异') && reason.includes('超过阈值'),
  },
  {
    code: 'diff-error',
    label: '像素比对失败',
    category: 'diff',
    deterministicizable: false,
    test: (reason, context) => Boolean(context.scene)
      && (context.scene?.diff.status === 'size_mismatch' || context.scene?.diff.status === 'error')
      && reason === (context.scene?.diff.message ?? ''),
  },
  {
    code: 'baseline-candidate',
    label: '首次基线待人工批准',
    category: 'baseline',
    deterministicizable: true,
    suggestion: '一次性基线审批（OPT-L3-3）后不再逐次确认',
    test: (reason, context) => Boolean(context.scene)
      && context.scene?.baseline.status === 'candidate'
      && reason.includes('基线'),
  },
  {
    code: 'baseline-mismatch',
    label: '基线信息不一致',
    category: 'baseline',
    deterministicizable: true,
    suggestion: '核对视口/审批记录并重新批准基线',
    test: (reason, context) => Boolean(context.scene)
      && context.scene?.baseline.status === 'mismatch'
      && reason.includes('基线'),
  },
  {
    code: 'baseline-missing',
    label: '缺少基线',
    category: 'baseline',
    deterministicizable: true,
    suggestion: '建立并批准基线',
    test: (reason, context) => Boolean(context.scene)
      && context.scene?.baseline.status === 'missing'
      && reason.includes('基线'),
  },
  {
    code: 'consensus-conflict',
    label: '多检测器共识冲突',
    category: 'consensus',
    deterministicizable: false,
    suggestion: '核对该分组内各检测器的证据，确认哪个检测器结论失真；不得按多数通过',
    test: (reason) => reason.includes('多检测器共识冲突'),
  },
  {
    code: 'consensus-incomplete',
    label: '多检测器共识证据不完整',
    category: 'consensus',
    deterministicizable: true,
    suggestion: '补齐缺失检测器或修复执行失败后重跑；缺证据按 fail-closed 处理',
    test: (reason) => reason.includes('多检测器共识证据不完整'),
  },
  {
    code: 'consensus-fail',
    label: '多检测器共识失败',
    category: 'consensus',
    deterministicizable: false,
    test: (reason) => reason.includes('多检测器共识失败'),
  },
  {
    code: 'spec-missing',
    label: '验证规格未审批',
    category: 'spec',
    deterministicizable: true,
    suggestion: '执行 eyeguard spec-approve <project> --config <配置> --by <审批人>（OPT-L3-3）',
    test: (reason) => reason.includes('未找到规格审批'),
  },
  {
    code: 'spec-baseline-changed',
    label: '已绑定基线变更未重新审批',
    category: 'spec',
    deterministicizable: true,
    suggestion: '先核对基线审批记录（eyeguard baseline / approve-perf），再执行 eyeguard spec-approve <project> --config <配置> --by <审批人> 重新绑定',
    test: (reason) => reason.includes('已绑定基线已变更'),
  },
  {
    code: 'spec-changed',
    label: '验证规格已变更',
    category: 'spec',
    deterministicizable: true,
    suggestion: '核对外置规则变更后重新审批；变更 section 已列出',
    test: (reason) => reason.includes('验证规格已变更'),
  },
  {
    code: 'spec-expired',
    label: '验证规格审批过期',
    category: 'spec',
    deterministicizable: true,
    suggestion: '重新审批并设置新的过期时间',
    test: (reason) => reason.includes('规格审批已过期'),
  },
  {
    code: 'spec-invalid',
    label: '验证规格审批无效',
    category: 'spec',
    deterministicizable: false,
    suggestion: '检查审批文件完整性与签名密钥后重新审批',
    test: (reason) => (reason.includes('规格审批') || reason.includes('规格签名密钥')) && (
      reason.includes('签名') || reason.includes('不是合法 JSON') || reason.includes('schema')
      || reason.includes('密钥') || reason.includes('检查失败')
    ),
  },
  {
    code: 'explore-chaos-budget',
    label: '混沌探索预算耗尽',
    category: 'explore',
    deterministicizable: false,
    test: (reason) => reason.includes('混沌探索预算耗尽'),
  },
  {
    code: 'explore-chaos-incomplete',
    label: '混沌探索未正常执行',
    category: 'explore',
    deterministicizable: false,
    test: (reason) => reason.includes('混沌探索未正常执行'),
  },
  {
    code: 'explore-chaos-findings',
    label: '混沌探索发现异常',
    category: 'explore',
    deterministicizable: false,
    test: (reason) => reason.includes('混沌探索发现'),
  },
  {
    code: 'explore-budget-exhausted',
    label: '探索预算耗尽',
    category: 'explore',
    deterministicizable: false,
    test: (reason) => reason.includes('探索预算耗尽'),
  },
  {
    code: 'explore-incomplete',
    label: '探索未能正常完成',
    category: 'explore',
    deterministicizable: false,
    test: (reason) => reason.includes('探索未能正常完成'),
  },
  {
    code: 'explore-deterministic',
    label: '探索发现确定性异常',
    category: 'explore',
    deterministicizable: false,
    test: (reason) => reason.includes('探索发现') && reason.includes('确定性异常'),
  },
  {
    code: 'explore-autonomous-findings',
    label: '自主探索发现异常',
    category: 'explore',
    deterministicizable: false,
    test: (reason) => reason.includes('自主探索发现'),
  },
];

interface ReviewUnit {
  name: string;
  verdict: Verdict;
  reasons: string[];
  scene?: SceneResult;
  evidence: string[];
}

export interface ReviewUnitRef {
  name: string;
  verdict: Verdict;
}

// 与 buildReviewReport 的单元命名保持一致：场景名 / 联合:<名称> / 探索 / 规格审批
export function reviewUnitRefs(
  scenes: SceneResult[],
  jointScenarios?: JointScenarioResult[],
  explore?: ExploreResult,
  spec?: SpecRunResult,
): ReviewUnitRef[] {
  const refs: ReviewUnitRef[] = scenes.map((scene) => ({ name: scene.name, verdict: scene.verdict }));
  for (const scenario of jointScenarios ?? []) {
    refs.push({ name: `联合:${scenario.name}`, verdict: scenario.verdict });
  }
  if (explore) refs.push({ name: '探索', verdict: explore.verdict });
  if (spec?.enabled && spec.status !== 'approved') refs.push({ name: '规格审批', verdict: 'needs_review' });
  return refs;
}

function pushEvidence(target: string[], items: Array<string | undefined>): void {
  for (const item of items) {
    if (!item) continue;
    if (!target.includes(item)) target.push(item);
  }
}

function sceneEvidence(scene: SceneResult): string[] {
  const evidence: string[] = [];
  pushEvidence(evidence, scene.screenshots ?? []);
  pushEvidence(evidence, [
    scene.currentImage,
    scene.diff.baselineImage,
    scene.diff.currentImage,
    scene.diff.diffImage,
    scene.recording?.video,
  ]);
  pushEvidence(evidence, (scene.requests ?? []).map((request) => request.artifact));
  pushEvidence(evidence, (scene.executions ?? []).map((execution) => execution.artifact));
  pushEvidence(evidence, (scene.videoEvidence?.clips ?? []).map((clip) => clip.video));
  return evidence.slice(0, 20);
}

function jointEvidence(scenario: JointScenarioResult): string[] {
  const evidence: string[] = [];
  for (const channel of scenario.channels) {
    for (const sceneName of channel.sceneNames) {
      const anchor = `@scene:${sceneName}`;
      if (!evidence.includes(anchor)) evidence.push(anchor);
    }
  }
  return evidence.slice(0, 20);
}

function exploreEvidence(explore: ExploreResult): string[] {
  const evidence: string[] = ['@explore'];
  pushEvidence(evidence, [
    explore.recording?.video,
    ...(explore.videoEvidence?.clips ?? []).map((clip) => clip.video),
  ]);
  return evidence.slice(0, 20);
}

function classify(reason: string, context: RuleContext): ReviewRule | undefined {
  return RULES.find((rule) => rule.test(reason, context));
}

export function classifyReviewReason(
  reason: string,
  scene?: SceneResult,
): Pick<ReviewRule, 'code' | 'label' | 'category'> | undefined {
  const rule = classify(reason, { scene });
  return rule ? { code: rule.code, label: rule.label, category: rule.category } : undefined;
}

export interface ReviewAttributionInput {
  project: string;
  type: ProjectType;
  scenes: SceneResult[];
  jointScenarios?: JointScenarioResult[];
  explore?: ExploreResult;
  spec?: SpecRunResult;
}

export function buildReviewReport(input: ReviewAttributionInput): ReviewReport {
  const units: ReviewUnit[] = [];
  for (const scene of input.scenes) {
    units.push({
      name: scene.name,
      verdict: scene.verdict,
      reasons: scene.reasons,
      scene,
      evidence: sceneEvidence(scene),
    });
  }
  for (const scenario of input.jointScenarios ?? []) {
    units.push({
      name: `联合:${scenario.name}`,
      verdict: scenario.verdict,
      reasons: scenario.reasons,
      evidence: jointEvidence(scenario),
    });
  }
  if (input.explore) {
    units.push({
      name: '探索',
      verdict: input.explore.verdict,
      reasons: input.explore.reasons,
      evidence: exploreEvidence(input.explore),
    });
  }
  if (input.spec?.enabled && input.spec.status !== 'approved') {
    units.push({
      name: '规格审批',
      verdict: 'needs_review',
      reasons: [input.spec.reason ?? `验证规格审批状态：${input.spec.status}`],
      evidence: [
        `规格审批状态：${input.spec.status}`,
        ...(input.spec.changedSections.length > 0 ? [`变更 section：${input.spec.changedSections.join('、')}`] : []),
        ...(input.spec.artifact ? [`审批文件：${input.spec.artifact}`] : []),
      ],
    });
  }

  const clusters = new Map<string, ReviewCluster>();
  let unmatchedHits = 0;
  const unmatchedSamples: string[] = [];
  let passed = 0;
  let needsReview = 0;
  let blocked = 0;

  for (const unit of units) {
    if (unit.verdict === 'pass') passed += 1;
    else if (unit.verdict === 'needs_review') needsReview += 1;
    else blocked += 1;
    if (unit.verdict !== 'needs_review') continue;
    for (const reason of unit.reasons) {
      const rule = classify(reason, { scene: unit.scene });
      if (!rule) {
        unmatchedHits += 1;
        if (unmatchedSamples.length < 10) unmatchedSamples.push(truncate(reason, 300));
        continue;
      }
      let cluster = clusters.get(rule.code);
      if (!cluster) {
        cluster = {
          code: rule.code,
          label: rule.label,
          category: rule.category,
          hits: 0,
          units: [],
          repeated: false,
          deterministicizable: rule.deterministicizable,
          suggestion: rule.suggestion,
          samples: [],
          evidence: [],
        };
        clusters.set(rule.code, cluster);
      }
      cluster.hits += 1;
      if (!cluster.units.includes(unit.name)) cluster.units.push(unit.name);
      if (cluster.samples.length < 5) cluster.samples.push(truncate(reason, 300));
      pushEvidence(cluster.evidence, unit.evidence);
    }
  }

  const sorted = [...clusters.values()]
    .map((cluster) => ({ ...cluster, repeated: cluster.units.length > 1 }))
    .sort((left, right) => (right.units.length - left.units.length)
      || (right.hits - left.hits)
      || left.code.localeCompare(right.code));

  const unitCount = units.length;
  return {
    schema: 'eyeguard.review/1',
    project: input.project,
    type: input.type,
    unitCount,
    passed,
    needsReview,
    blocked,
    reviewRate: unitCount === 0 ? 0 : needsReview / unitCount,
    clusters: sorted,
    top: sorted.slice(0, 5).map((cluster) => cluster.code),
    unmatchedHits,
    unmatchedSamples,
    boundary: REVIEW_BOUNDARY,
  };
}
