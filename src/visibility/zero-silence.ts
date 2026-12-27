// E-402 零静默全覆盖：汇总运行结果中已记录的降级/跳过/失败/部分丢弃/采样不足/模型输出异常，
// 按材料性显式升级；存在材料性降级时 pass 不得保持 pass（由落盘前统一调用升级）。
import type { Config, RunResult, Verdict } from '../types.js';
import { combineVerdicts } from '../verdict/engine.js';
import { verdictLabel } from '../util.js';

export const ZERO_SILENCE_SCHEMA = 'eyguard.zero-silence/1';
export const ZERO_SILENCE_BOUNDARY = '零静默视图只汇总运行结果与产物中已记录或可推导的降级、跳过、失败、部分丢弃、采样不足、未配置阈值与模型输出异常；材料性降级（needs_review/blocked）会把原本的 pass 显式升级并写入原因，不静默通过；信息级条目仅说明可选能力未启用或显式配置跳过，不改变三态。未记录在运行结果中的异常无法被事后推导，本视图不证明不存在未观测故障。';

export type ZeroSilenceMateriality = 'info' | 'needs_review' | 'blocked';

export type ZeroSilenceCategory =
  | 'scanner_disabled'
  | 'scanner_error'
  | 'provider_failure'
  | 'model_output_error'
  | 'partial_result'
  | 'threshold_missing'
  | 'scene_skipped'
  | 'scene_error'
  | 'sampling_insufficient'
  | 'unknown_result'
  | 'uncompiled_check'
  | 'manual_check'
  | 'not_run_check'
  | 'invalid_exception'
  | 'gate_degraded'
  | 'degraded_fallback';

export interface ZeroSilenceEntry {
  path: string;
  category: ZeroSilenceCategory;
  materiality: ZeroSilenceMateriality;
  visible: true;
  detail: string;
}

export interface ZeroSilenceReport {
  schema: typeof ZERO_SILENCE_SCHEMA;
  runId?: string;
  project?: string;
  generatedAt: string;
  boundary: string;
  verdict: Verdict;
  verdictImpact: 'none' | 'needs_review' | 'blocked';
  silentPass: boolean;
  entries: ZeroSilenceEntry[];
  counts: { info: number; needs_review: number; blocked: number };
  reasons: string[];
}

const MATERIALITY_LABEL: Record<ZeroSilenceMateriality, string> = {
  info: '信息',
  needs_review: '需复核',
  blocked: '阻断',
};

const CATEGORY_LABEL: Record<ZeroSilenceCategory, string> = {
  scanner_disabled: '扫描器未启用/跳过',
  scanner_error: '扫描器失败',
  provider_failure: '提供方失败',
  model_output_error: '模型输出异常',
  partial_result: '部分结果丢弃/未匹配',
  threshold_missing: '未配置阈值/上限',
  scene_skipped: '场景/步骤跳过',
  scene_error: '场景错误',
  sampling_insufficient: '采样不足',
  unknown_result: '无法判定',
  uncompiled_check: '检查未编译',
  manual_check: '人工检查',
  not_run_check: '检查跳过',
  invalid_exception: '例外/审批/规格失效',
  gate_degraded: '门禁降级',
  degraded_fallback: '降级回退',
};

function signalText(value: unknown): string {
  if (typeof value !== 'string') return '';
  return value.replace(/\s+/g, ' ').trim().slice(0, 280);
}

export function analyzeZeroSilence(
  result: RunResult,
  config?: Config,
  options: { nowMs?: number } = {},
): ZeroSilenceReport {
  const entries: ZeroSilenceEntry[] = [];
  const add = (
    pathLabel: string,
    category: ZeroSilenceCategory,
    materiality: ZeroSilenceMateriality,
    detail: string,
  ): void => {
    entries.push({ path: pathLabel, category, materiality, visible: true, detail: signalText(detail) || CATEGORY_LABEL[category] });
  };
  const releaseProfile = config?.profile === 'release';
  let unknownChecks = 0;
  let uncompiledChecks = 0;
  let manualChecks = 0;

  const security = result.security;
  if (security) {
    if (security.status === 'disabled') {
      add(
        'security.status',
        'scanner_disabled',
        security.mode === 'enforce' ? 'blocked' : 'info',
        `安全审查未启用（mode=${security.mode}）`,
      );
    } else if (security.status === 'error') {
      add(
        'security.status',
        'scanner_error',
        security.verdictImpact === 'blocked' ? 'blocked' : 'needs_review',
        security.reasons?.[0] ?? '安全审查内部错误',
      );
    }
    for (const scanner of security.scanners ?? []) {
      const base = `security.scanners[${scanner.id}]`;
      if (scanner.status === 'error') {
        add(base, 'scanner_error', scanner.required ? 'blocked' : 'needs_review', scanner.reason ?? '扫描器执行失败');
      } else if (scanner.status === 'skipped') {
        add(
          base,
          'scanner_disabled',
          scanner.required ? 'blocked' : 'info',
          scanner.reason ?? (scanner.required ? '必需扫描器被跳过' : '可选扫描器已跳过'),
        );
      }
    }
    if ((security.summary?.requiredMissing ?? 0) > 0) {
      add(
        'security.summary.requiredMissing',
        'scanner_error',
        'blocked',
        `必需扫描器缺失 ${security.summary.requiredMissing} 个`,
      );
    } else if ((security.summary?.scannerErrors ?? 0) > 0 && security.status !== 'error') {
      add(
        'security.summary.scannerErrors',
        'scanner_error',
        'needs_review',
        `扫描器错误 ${security.summary.scannerErrors} 个`,
      );
    }
    if (security.sandbox?.available === false && security.status === 'checked') {
      add(
        'security.sandbox',
        'degraded_fallback',
        'info',
        security.sandbox.reason ?? `安全沙箱不可用（mode=${security.sandbox.mode}）`,
      );
    }
  }

  for (const scene of result.scenes ?? []) {
    const base = `scenes[${scene.name}]`;
    if (scene.error) add(`${base}.error`, 'scene_error', 'needs_review', scene.error);
    let sceneUnknown = 0;
    let sceneUncompiled = 0;
    for (const check of scene.checks ?? []) {
      const pathLabel = `${base}.checks[${check.id}]`;
      if (check.status === 'unknown') {
        sceneUnknown += 1;
        unknownChecks += 1;
        add(pathLabel, 'unknown_result', 'needs_review', check.detail ?? `${check.type} 检查无法判定`);
      } else if (check.status === 'uncompiled') {
        sceneUncompiled += 1;
        uncompiledChecks += 1;
        add(pathLabel, 'uncompiled_check', 'needs_review', check.detail ?? `${check.type} 检查未编译`);
      } else if (check.status === 'manual') {
        manualChecks += 1;
        add(pathLabel, 'manual_check', 'info', check.detail ?? '人工检查项');
      } else if (check.status === 'not_run') {
        add(pathLabel, 'not_run_check', 'info', check.detail ?? '检查未执行（显式跳过）');
      }
    }
    if (sceneUnknown === 0 && sceneUncompiled === 0 && scene.checks?.length === 0 && scene.error) {
      add(`${base}.checks`, 'unknown_result', 'needs_review', '场景没有可评估的检查结果');
    }

    const vision = scene.vision;
    if (vision) {
      if (vision.status === 'disabled' || vision.status === 'no_screenshot' || vision.status === 'all_failed') {
        add(
          `${base}.vision`,
          vision.status === 'no_screenshot' ? 'scene_skipped' : 'provider_failure',
          'needs_review',
          vision.reason ?? `视觉检查状态：${vision.status}`,
        );
      } else if (vision.status === 'skipped') {
        add(`${base}.vision`, 'scene_skipped', 'info', vision.reason ?? '视觉检查已跳过');
      }
    }

    const critic = scene.critic;
    if (critic?.enabled) {
      if (critic.status === 'all_failed' || critic.status === 'error') {
        add(`${base}.critic`, 'provider_failure', 'needs_review', critic.reason ?? `界面评审状态：${critic.status}`);
      } else if (critic.status === 'no_screenshot') {
        add(`${base}.critic`, 'scene_skipped', 'needs_review', critic.reason ?? '没有截图，界面评审无法执行');
      } else if (critic.status === 'rules_only') {
        add(`${base}.critic`, 'degraded_fallback', 'info', critic.reason ?? '界面评审仅规则层（模型未参与）');
      } else if (critic.status === 'disabled') {
        add(`${base}.critic`, 'scene_skipped', 'info', critic.reason ?? '界面评审未启用');
      }
    }

    if (scene.recording?.status === 'error') {
      add(`${base}.recording`, 'provider_failure', 'needs_review', scene.recording.reason ?? scene.recording.warning ?? '录屏失败');
    }
    if (scene.videoEvidence?.warning) {
      add(`${base}.videoEvidence`, 'degraded_fallback', 'info', scene.videoEvidence.warning);
    }

    const advisory = scene.temporalVlmAdvisory;
    if (advisory) {
      if (advisory.status === 'all_failed') {
        add(
          `${base}.temporalVlmAdvisory`,
          'model_output_error',
          'needs_review',
          advisory.reason ?? advisory.note ?? '时序视觉模型复核全部失败',
        );
      } else if (advisory.status === 'skipped') {
        add(`${base}.temporalVlmAdvisory`, 'scene_skipped', 'info', advisory.reason ?? advisory.note ?? '时序视觉模型复核已跳过');
      }
      for (const [index, provider] of (advisory.providers ?? []).entries()) {
        if (provider.status === 'error') {
          add(
            `${base}.temporalVlmAdvisory.providers[${index}]`,
            'model_output_error',
            'needs_review',
            provider.error ?? `${provider.provider}/${provider.model} 输出异常`,
          );
        }
      }
    }

    if (scene.temporal && (scene.temporal.status === 'error' || scene.temporal.status === 'insufficient_frames')) {
      add(
        `${base}.temporal`,
        scene.temporal.status === 'insufficient_frames' ? 'sampling_insufficient' : 'provider_failure',
        'needs_review',
        scene.temporal.reason ?? scene.temporal.summary,
      );
    }

    const timeline = scene.visualTimeline;
    if (timeline) {
      if ((timeline.coverage?.insufficientRuns ?? 0) > 0) {
        add(
          `${base}.visualTimeline.sampling`,
          'sampling_insufficient',
          'needs_review',
          timeline.coverage?.note ?? `采样不足 ${timeline.coverage?.insufficientRuns ?? 0} 段`,
        );
      } else if ((timeline.coverage?.partialRuns ?? 0) > 0) {
        add(
          `${base}.visualTimeline.sampling`,
          'sampling_insufficient',
          'info',
          timeline.coverage?.note ?? `采样覆盖不完整 ${timeline.coverage?.partialRuns ?? 0} 段`,
        );
      } else if (timeline.status === 'unknown' || timeline.status === 'error') {
        add(`${base}.visualTimeline`, 'sampling_insufficient', 'needs_review', timeline.reason ?? timeline.summary);
      }
    }

    if (scene.probeSeries?.status === 'error') {
      const reason = scene.probeSeries.reason ?? scene.probeSeries.summary;
      add(
        `${base}.probeSeries`,
        /采样不足/.test(reason) ? 'sampling_insufficient' : 'provider_failure',
        'needs_review',
        reason,
      );
    }
    if (scene.replayConsistency?.status === 'error') {
      add(`${base}.replayConsistency`, 'sampling_insufficient', 'needs_review', scene.replayConsistency.reason ?? scene.replayConsistency.summary);
    }
    if (scene.scriptedCheck?.status === 'error') {
      add(`${base}.scriptedCheck`, 'sampling_insufficient', 'needs_review', scene.scriptedCheck.reason ?? scene.scriptedCheck.summary);
    }
    for (const [index, probe] of (scene.probes ?? []).entries()) {
      if (probe.status === 'error') {
        add(`${base}.probes[${index}]`, 'provider_failure', 'needs_review', probe.error ?? probe.summary);
      }
    }
    for (const [index, traversal] of (scene.traversals ?? []).entries()) {
      if (traversal.status === 'failed') {
        add(`${base}.traversals[${index}]`, 'scene_error', 'needs_review', traversal.reason ?? traversal.summary);
      }
      if (traversal.vlm && (traversal.vlm.errors > 0 || traversal.vlm.stopReason === 'error')) {
        add(
          `${base}.traversals[${index}].vlm`,
          'model_output_error',
          'needs_review',
          traversal.vlm.errors > 0 ? `游历模型调用异常 ${traversal.vlm.errors} 次` : '游历模型停止原因：error',
        );
      }
    }
  }

  if ((result.summary?.unknown ?? 0) > 0 && unknownChecks === 0) {
    add('summary.unknown', 'unknown_result', 'needs_review', `汇总存在 ${result.summary.unknown} 个未知结果`);
  }
  if ((result.summary?.uncompiled ?? 0) > 0 && uncompiledChecks === 0) {
    add('summary.uncompiled', 'uncompiled_check', 'needs_review', `汇总存在 ${result.summary.uncompiled} 个未编译检查`);
  }
  if ((result.summary?.manualChecks ?? 0) > 0 && manualChecks === 0) {
    add('summary.manualChecks', 'manual_check', 'info', `汇总存在 ${result.summary.manualChecks} 个人工检查项`);
  }
  const visionErrors = result.vision?.providerErrors ?? 0;
  if (visionErrors > 0) {
    add('vision.providerErrors', 'provider_failure', 'needs_review', `视觉模型提供方失败 ${visionErrors} 次`);
  }
  if ((result.summary?.providerErrors ?? 0) > visionErrors) {
    add(
      'summary.providerErrors',
      'provider_failure',
      'needs_review',
      `汇总提供方错误 ${result.summary.providerErrors} 次`,
    );
  }

  if (result.explore) {
    const explore = result.explore;
    if (explore.status === 'failed' || explore.status === 'budget_exhausted') {
      add('explore.status', 'scene_skipped', 'needs_review', explore.reason ?? `自主探索状态：${explore.status}`);
    } else if (explore.status === 'disabled') {
      add('explore.status', 'scanner_disabled', 'info', explore.reason ?? '自主探索未启用');
    }
    if (explore.plannerErrors > 0) {
      add('explore.plannerErrors', 'model_output_error', 'needs_review', `探索规划模型异常 ${explore.plannerErrors} 次`);
    }
    const chaos = explore.chaos;
    if (chaos?.enabled) {
      if (chaos.status === 'budget_exhausted' || chaos.status === 'refused' || chaos.status === 'error') {
        add('explore.chaos.status', 'scene_skipped', 'needs_review', chaos.reason ?? `混沌探索状态：${chaos.status}`);
      } else if (chaos.status === 'skipped') {
        add('explore.chaos.status', 'scene_skipped', 'info', chaos.reason ?? '混沌探索已跳过');
      }
      if (chaos.hypothesisErrors > 0) {
        add('explore.chaos.hypothesisErrors', 'model_output_error', 'needs_review', `混沌假设生成异常 ${chaos.hypothesisErrors} 次`);
      }
    }
  }

  if (result.joint && result.joint.extractionFailures > 0) {
    add('joint.extractionFailures', 'partial_result', 'needs_review', `联合变量提取失败 ${result.joint.extractionFailures} 次`);
  }
  if (result.causal) {
    const causal = result.causal;
    if (causal.status === 'error') {
      add('causal.status', 'provider_failure', 'needs_review', causal.reason ?? '因果假设生成失败');
    } else if (causal.status === 'no_evidence') {
      add('causal.status', 'partial_result', 'info', causal.reason ?? '因果假设缺少证据');
    } else if (causal.status === 'disabled') {
      add('causal.status', 'scanner_disabled', 'info', causal.reason ?? '因果假设未启用');
    }
    if (causal.errors > 0) {
      add('causal.errors', 'model_output_error', 'needs_review', `因果模型调用异常 ${causal.errors} 次`);
    }
  }

  if ((result.review?.unmatchedHits ?? 0) > 0) {
    add('review.unmatchedHits', 'partial_result', 'needs_review', `人工复核归因未匹配 ${result.review.unmatchedHits} 条`);
  }
  if (result.reviewExceptions?.enabled) {
    if (result.reviewExceptions.status === 'invalid') {
      add('reviewExceptions.status', 'invalid_exception', 'needs_review', result.reviewExceptions.reason ?? '复核例外文件无效');
    }
    for (const [index, ignored] of (result.reviewExceptions.ignored ?? []).entries()) {
      add(
        `reviewExceptions.ignored[${index}]`,
        'invalid_exception',
        'info',
        ignored.reason ?? `复核例外未生效（${ignored.id ?? '无 id'}）`,
      );
    }
  }
  if (result.spec?.enabled && result.spec.status !== 'approved') {
    add(
      'spec.status',
      'invalid_exception',
      'needs_review',
      result.spec.reason ?? `规格审批状态：${result.spec.status}`,
    );
  }
  if (result.consensus?.enabled && (result.consensus.incomplete > 0 || result.consensus.conflicts > 0)) {
    add(
      'consensus.status',
      'gate_degraded',
      'needs_review',
      result.consensus.reasons?.[0]
        ?? `共识不完整 ${result.consensus.incomplete} 组 / 冲突 ${result.consensus.conflicts} 组`,
    );
  }

  if (result.coverage) {
    const coverage = result.coverage;
    const coverageConfigured = (coverage.requiredScenes?.length ?? 0) > 0
      || (coverage.requiredCheckTypes?.length ?? 0) > 0
      || (coverage.requiredStates?.length ?? 0) > 0;
    if (!coverageConfigured) {
      add(
        'coverage.requirements',
        'threshold_missing',
        releaseProfile ? 'needs_review' : 'info',
        '未配置覆盖率门禁必需场景/检查类型/状态（仅记录，不检查覆盖门禁）',
      );
    }
    const missingCoverage = [
      ...(coverage.missingScenes ?? []),
      ...(coverage.missingCheckTypes ?? []),
      ...(coverage.missingStates ?? []),
    ];
    if (missingCoverage.length > 0) {
      add('coverage.missing', 'partial_result', 'needs_review', `覆盖率缺少：${missingCoverage.join('、')}`);
    }
    for (const note of coverage.notes ?? []) {
      if (!/未配置/.test(note)) add('coverage.notes', 'partial_result', 'info', note);
    }
  }

  if (result.risk) {
    const limits = result.risk.limits ?? {};
    const riskConfigured = Object.values(limits).some((value) => value !== undefined);
    if (!riskConfigured) {
      add(
        'risk.limits',
        'threshold_missing',
        releaseProfile ? 'needs_review' : 'info',
        '未配置风险预算上限（仅统计，不执行熔断）',
      );
    }
    if (result.risk.exceeded || (riskConfigured && !result.risk.passed)) {
      add('risk.exceeded', 'gate_degraded', 'needs_review', result.risk.reasons?.join('；') || '风险预算超限');
    }
  }
  if ((result.cost?.unpricedCalls ?? 0) > 0) {
    add(
      'cost.unpricedCalls',
      'threshold_missing',
      'info',
      `未配置模型单价，${result.cost.unpricedCalls} 次模型调用未计价`,
    );
  }

  if (config) {
    const actualScenes = new Set((result.scenes ?? []).map((scene) => scene.name));
    const explicitFilter = typeof result.sceneFilter === 'string' && result.sceneFilter.trim().length > 0
      ? result.sceneFilter.trim()
      : undefined;
    for (const scene of config.scenes ?? []) {
      if (!actualScenes.has(scene.name)) {
        const explicit = explicitFilter !== undefined && explicitFilter !== scene.name;
        add(
          `config.scenes[${scene.name}]`,
          'scene_skipped',
          explicit ? 'info' : 'needs_review',
          explicit
            ? `配置场景 ${scene.name} 未在本次显式 --scene=${explicitFilter} 运行中执行（显式过滤）`
            : `配置场景 ${scene.name} 未出现在运行结果中（被过滤/跳过）`,
        );
      }
    }
    if (config.joint?.enabled) {
      const actualJoint = new Set((result.joint?.scenarios ?? []).map((scenario) => scenario.name));
      for (const scenario of config.joint.scenarios ?? []) {
        if (!actualJoint.has(scenario.name)) {
          const explicit = explicitFilter !== undefined && explicitFilter !== scenario.name;
          add(
            `config.joint.scenarios[${scenario.name}]`,
            'scene_skipped',
            explicit ? 'info' : 'needs_review',
            explicit
              ? `配置联合场景 ${scenario.name} 未在本次显式 --scene=${explicitFilter} 运行中执行（显式过滤）`
              : `配置联合场景 ${scenario.name} 未出现在运行结果中（被过滤/跳过）`,
          );
        }
      }
    }
  }

  const reviewExceptions = result.reviewExceptions;
  if (
    reviewExceptions?.enabled
    && reviewExceptions.autoClose
    && reviewExceptions.status === 'applied'
    && (reviewExceptions.applied?.length ?? 0) > 0
  ) {
    for (const entry of entries) {
      if (entry.materiality === 'info') continue;
      const covered = (reviewExceptions.applied ?? []).find((applied) => {
        if (entry.path.startsWith(`scenes[${applied.unit}]`)) return true;
        if (applied.unit === '探索' && entry.path.startsWith('explore')) return true;
        if (applied.unit.startsWith('联合:') && entry.path.startsWith('joint')) return true;
        return false;
      });
      if (!covered) continue;
      entry.materiality = 'info';
      entry.detail = `${entry.detail}（已由签名例外 ${covered.id} 覆盖并自动关闭；例外不是缺陷修复，仍需到期复核）`;
    }
  }

  const counts = { info: 0, needs_review: 0, blocked: 0 };
  for (const entry of entries) counts[entry.materiality] += 1;
  const verdictImpact: ZeroSilenceReport['verdictImpact'] = counts.blocked > 0
    ? 'blocked'
    : counts.needs_review > 0
      ? 'needs_review'
      : 'none';
  const reasons = entries
    .filter((entry) => entry.materiality !== 'info')
    .map((entry) => `[零静默] ${entry.path}（${CATEGORY_LABEL[entry.category]}）：${entry.detail}`);
  const nowMs = options.nowMs ?? Date.now();
  return {
    schema: ZERO_SILENCE_SCHEMA,
    ...(result.runId ? { runId: result.runId } : {}),
    ...(result.project ? { project: result.project } : {}),
    generatedAt: new Date(nowMs).toISOString(),
    boundary: ZERO_SILENCE_BOUNDARY,
    verdict: result.verdict,
    verdictImpact,
    silentPass: result.verdict === 'pass' && verdictImpact !== 'none',
    entries,
    counts,
    reasons,
  };
}

export function applyZeroSilenceEscalation(result: RunResult, config?: Config): ZeroSilenceReport {
  const report = analyzeZeroSilence(result, config);
  const impact = report.verdictImpact;
  if (report.silentPass && impact !== 'none') {
    const escalated = combineVerdicts([result.verdict, impact], []);
    result.verdict = escalated;
    result.verdictLabel = verdictLabel(escalated);
    result.reasons.push(...report.reasons);
  }
  return report;
}

export function renderZeroSilenceReport(report: ZeroSilenceReport): string {
  const lines: string[] = [];
  lines.push(`零静默覆盖 · ${report.project ?? '未知项目'} · 运行 ${report.runId ?? '未知'}`);
  lines.push(`运行结论：${report.verdict} · 材料性影响：${report.verdictImpact} · 静默通过风险：${report.silentPass ? '是（已升级）' : '否'}`);
  lines.push(`条目：信息 ${report.counts.info} · 需复核 ${report.counts.needs_review} · 阻断 ${report.counts.blocked}`);
  for (const entry of report.entries) {
    lines.push(`  [${MATERIALITY_LABEL[entry.materiality]}] ${entry.path}（${CATEGORY_LABEL[entry.category]}）：${entry.detail}`);
  }
  if (report.entries.length === 0) lines.push('  未发现已记录的降级/跳过/失败/采样不足/模型异常项。');
  if (report.reasons.length > 0) {
    lines.push('材料性升级原因：');
    for (const reason of report.reasons) lines.push(`  - ${reason}`);
  }
  lines.push(`边界：${report.boundary}`);
  return lines.join('\n');
}
