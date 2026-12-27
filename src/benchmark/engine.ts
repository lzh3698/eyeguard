// E-101 基准统计引擎：从真实运行观测计算 recall / false pass / false positive /
// 定位准确率 / 证据完整率；任何核心缺陷 false pass 或核心基准未验证时门禁不得通过。
import type {
  BenchmarkCase,
  BenchmarkCategoryMetrics,
  BenchmarkManifest,
  BenchmarkMetrics,
  BenchmarkObservation,
  BenchmarkReport,
  BenchmarkVariant,
  BenchmarkVariantResult,
} from './types.js';

export const BENCHMARK_BOUNDARY = '缺陷基准统计只基于清单中实际执行的观测结果：blocked/error 不计为通过，mock/示例结果不得冒充真实环境通过；未覆盖的域或缺陷类别不会被宣称为已证明。';

function round2(value: number): number {
  return Math.round(value * 10000) / 100;
}

function ratio(numerator: number, denominator: number): number {
  if (denominator === 0) return 0;
  return round2(numerator / denominator);
}

function expectedCheckMatches(variant: BenchmarkVariant, observation: BenchmarkObservation): {
  matched: boolean;
  scene?: string;
  check?: string;
  failed: boolean;
} {
  if (!variant.expectedScene && !variant.expectedCheck) return { matched: false, failed: false };
  const scenes = observation.scenes ?? [];
  for (const scene of scenes) {
    if (variant.expectedScene && scene.name !== variant.expectedScene) continue;
    for (const check of scene.checks) {
      if (variant.expectedCheck && check.id !== variant.expectedCheck && check.description !== variant.expectedCheck) {
        continue;
      }
      const matched = true;
      const failed = check.status === 'fail';
      if (!variant.expectedCheck) {
        if (failed) return { matched, scene: scene.name, check: check.id, failed };
        continue;
      }
      return { matched, scene: scene.name, check: check.id, failed };
    }
  }
  return { matched: false, failed: false };
}

function evidenceCompleteFor(
  observation: BenchmarkObservation,
  executed: boolean,
  requireRefs: boolean,
): boolean {
  if (!executed) return false;
  const evidence = observation.evidence;
  if (!evidence) return false;
  if (!evidence.resultJson || !evidence.reportMarkdown || !evidence.reportHtml) return false;
  if (requireRefs && (evidence.missingRefs ?? []).length > 0) return false;
  if (!Array.isArray(evidence.artifacts)) return false;
  return true;
}

function evaluateVariant(
  benchmarkCase: BenchmarkCase,
  variant: BenchmarkVariant,
  observation: BenchmarkObservation | undefined,
): BenchmarkVariantResult {
  const base = {
    caseId: benchmarkCase.id,
    variantId: variant.id,
    domain: benchmarkCase.domain,
    environment: benchmarkCase.environment,
    kind: variant.kind,
    ...(variant.defectCategory ? { defectCategory: variant.defectCategory } : {}),
    core: variant.core !== false,
    expectedVerdict: variant.expectedVerdict,
    ...(variant.expectedRootCause ? { expectedRootCause: variant.expectedRootCause } : {}),
  };
  const reasons: string[] = [];
  if (!observation) {
    return {
      ...base,
      status: 'blocked',
      executed: false,
      detected: false,
      falsePass: false,
      falsePositive: false,
      localized: false,
      evidenceComplete: false,
      reasons: ['缺少该变体的执行观测'],
    };
  }
  if (observation.status !== 'executed') {
    return {
      ...base,
      status: observation.status,
      executed: false,
      detected: false,
      falsePass: false,
      falsePositive: false,
      localized: false,
      evidenceComplete: false,
      ...(observation.runId ? { runId: observation.runId } : {}),
      reasons: [observation.reason ?? (observation.status === 'blocked' ? '执行被阻塞（未验证）' : '执行异常')],
    };
  }
  const actualVerdict = observation.verdict;
  const evidenceComplete = evidenceCompleteFor(
    observation,
    true,
    variant.kind === 'defect' && actualVerdict !== 'pass',
  );
  if (!evidenceComplete) reasons.push('证据不完整（缺少结果/报告或存在证据引用缺失）');
  if (variant.kind === 'control') {
    const falsePositive = actualVerdict !== 'pass';
    if (falsePositive) reasons.push(`对照组未通过（实际 verdict=${actualVerdict ?? 'unknown'}）`);
    return {
      ...base,
      status: falsePositive ? 'false_positive' : 'clean',
      executed: true,
      detected: false,
      falsePass: false,
      falsePositive,
      localized: !falsePositive,
      evidenceComplete,
      ...(actualVerdict ? { actualVerdict } : {}),
      reasons,
    };
  }
  const verdictMatched = actualVerdict === variant.expectedVerdict;
  if (!verdictMatched) {
    reasons.push(`期望 verdict=${variant.expectedVerdict}，实际=${actualVerdict ?? 'unknown'}`);
  }
  const match = expectedCheckMatches(variant, observation);
  if ((variant.expectedScene || variant.expectedCheck) && !match.matched) {
    reasons.push('未在运行观测中命中期望的场景/检查项定位');
  } else if ((variant.expectedScene || variant.expectedCheck) && match.matched && !match.failed) {
    reasons.push(`期望检查项未失败（${match.scene}/${match.check}）`);
  }
  const falsePass = actualVerdict === 'pass';
  const detected = verdictMatched && !falsePass && ((variant.expectedScene || variant.expectedCheck) ? match.failed : true);
  const localized = detected && Boolean(match.matched);
  const rootCauseLocalized = variant.expectedRootCause
    ? detected && (observation.rootCauseCandidates ?? []).some((item) => item === variant.expectedRootCause || item.includes(variant.expectedRootCause!))
    : undefined;
  if (!detected && !falsePass) reasons.push('缺陷未达到期望结论（漏检）');
  if (falsePass) reasons.push('注入缺陷后运行仍判 pass（false pass）');
  if (variant.expectedRootCause && !rootCauseLocalized) reasons.push(`根因候选未命中期望目标：${variant.expectedRootCause}`);
  return {
    ...base,
    status: falsePass ? 'false_pass' : detected ? 'detected' : 'missed',
    executed: true,
    detected,
    falsePass,
    falsePositive: false,
    localized,
    ...(rootCauseLocalized !== undefined ? { rootCauseLocalized } : {}),
    evidenceComplete,
    ...(actualVerdict ? { actualVerdict } : {}),
    ...(match.matched && match.scene ? { matchedScene: match.scene } : {}),
    ...(match.matched && match.check ? { matchedCheck: match.check } : {}),
    reasons,
  };
}

function reportCategories(variants: BenchmarkVariantResult[]): BenchmarkCategoryMetrics[] {
  const map = new Map<string, BenchmarkCategoryMetrics>();
  for (const variant of variants) {
    if (variant.kind !== 'defect') continue;
    const category = variant.defectCategory ?? 'general';
    const existing = map.get(category) ?? {
      defectCategory: category,
      core: false,
      total: 0,
      detected: 0,
      falsePass: 0,
      missed: 0,
      blocked: 0,
    };
    existing.total += 1;
    if (variant.core) existing.core = true;
    if (variant.status === 'detected') existing.detected += 1;
    if (variant.falsePass) existing.falsePass += 1;
    if (variant.status === 'missed') existing.missed += 1;
    if (variant.status === 'blocked' || variant.status === 'error') existing.blocked += 1;
    map.set(category, existing);
  }
  return [...map.values()].sort((a, b) => a.defectCategory.localeCompare(b.defectCategory));
}

/**
 * 评估基准清单：观测按 caseId+variantId 对齐；缺失观测按 blocked 失败闭合。
 * 核心缺陷类别任一 false pass、核心基准漏检/独立未验证/证据不完整或对照组误报均使门禁不通过。
 */
export function evaluateBenchmark(
  manifest: BenchmarkManifest,
  observations: readonly BenchmarkObservation[],
): BenchmarkReport {
  const obsByKey = new Map<string, BenchmarkObservation>();
  const duplicateKeys = new Set<string>();
  for (const observation of observations) {
    const key = `${observation.caseId}/${observation.variantId}`;
    if (obsByKey.has(key)) duplicateKeys.add(key);
    else obsByKey.set(key, observation);
  }
  const variants: BenchmarkVariantResult[] = [];
  for (const benchmarkCase of manifest.cases) {
    for (const variant of benchmarkCase.variants) {
      const key = `${benchmarkCase.id}/${variant.id}`;
      const observation = obsByKey.get(key);
      if (duplicateKeys.has(key)) {
        variants.push({
          caseId: benchmarkCase.id,
          variantId: variant.id,
          domain: benchmarkCase.domain,
          environment: benchmarkCase.environment,
          kind: variant.kind,
          ...(variant.defectCategory ? { defectCategory: variant.defectCategory } : {}),
          core: variant.core !== false,
          status: 'error',
          executed: false,
          detected: false,
          falsePass: false,
          falsePositive: false,
          localized: false,
          evidenceComplete: false,
          expectedVerdict: variant.expectedVerdict,
          reasons: ['同一 case/variant 存在重复观测'],
        });
        continue;
      }
      variants.push(evaluateVariant(benchmarkCase, variant, observation));
    }
  }
  const expectedKeys = new Set(variants.map((variant) => `${variant.caseId}/${variant.variantId}`));
  const extraObservations = [...obsByKey.keys()].filter((key) => !expectedKeys.has(key));

  const defects = variants.filter((variant) => variant.kind === 'defect');
  const controls = variants.filter((variant) => variant.kind === 'control');
  const detected = defects.filter((variant) => variant.detected).length;
  const falsePass = defects.filter((variant) => variant.falsePass).length;
  const falsePositive = controls.filter((variant) => variant.falsePositive).length;
  const blocked = variants.filter((variant) => variant.status === 'blocked').length;
  const errors = variants.filter((variant) => variant.status === 'error').length + extraObservations.length;
  const executed = variants.filter((variant) => variant.executed).length;
  const evidenceComplete = variants.filter((variant) => variant.evidenceComplete).length;
  const localized = defects.filter((variant) => variant.localized).length;
  const rootCauseExpected = defects.filter((variant) => variant.expectedRootCause).length;
  const rootCauseLocalized = defects.filter((variant) => variant.rootCauseLocalized).length;
  const metrics: BenchmarkMetrics = {
    totalVariants: variants.length,
    executed,
    blocked,
    errors,
    defects: defects.length,
    controls: controls.length,
    detected,
    missed: defects.length - detected - falsePass - defects.filter((v) => !v.executed).length,
    falsePass,
    falsePositive,
    recall: ratio(detected, defects.length),
    falsePassRate: ratio(falsePass, defects.length),
    falsePositiveRate: ratio(falsePositive, controls.length),
    localizationAccuracy: ratio(localized, detected),
    rootCauseExpected,
    rootCauseAccuracy: ratio(rootCauseLocalized, rootCauseExpected),
    evidenceCompleteness: ratio(evidenceComplete, variants.length),
  };
  const categories = reportCategories(variants);
  const domains: BenchmarkReport['domains'] = {};
  for (const benchmarkCase of manifest.cases) {
    const domainEntry = domains[benchmarkCase.domain] ?? {
      total: 0,
      detected: 0,
      falsePass: 0,
      falsePositive: 0,
      blocked: 0,
    };
    domains[benchmarkCase.domain] = domainEntry;
  }
  for (const variant of variants) {
    const entry = domains[variant.domain]!;
    entry.total += 1;
    if (variant.detected) entry.detected += 1;
    if (variant.falsePass) entry.falsePass += 1;
    if (variant.falsePositive) entry.falsePositive += 1;
    if (variant.status === 'blocked' || variant.status === 'error') entry.blocked += 1;
  }
  const coreFalsePassCategories = [...new Set(
    defects.filter((variant) => variant.core && variant.falsePass).map((variant) => variant.defectCategory ?? 'general'),
  )].sort();
  const reasons: string[] = [];
  for (const category of coreFalsePassCategories) {
    reasons.push(`核心缺陷类别 false pass：${category}`);
  }
  const coreMissed = defects.filter((variant) => variant.core && variant.status === 'missed');
  for (const variant of coreMissed) {
    reasons.push(`核心缺陷漏检：${variant.caseId}/${variant.variantId}（${variant.reasons.join('；')}）`);
  }
  const coreBlocked = variants.filter((variant) => variant.core && (variant.status === 'blocked' || variant.status === 'error'));
  for (const variant of coreBlocked) {
    reasons.push(`核心基准未验证：${variant.caseId}/${variant.variantId}（${variant.reasons.join('；')}）`);
  }
  const coreEvidenceIncomplete = variants.filter((variant) => variant.core && variant.executed && !variant.evidenceComplete);
  for (const variant of coreEvidenceIncomplete) {
    reasons.push(`核心基准证据不完整：${variant.caseId}/${variant.variantId}`);
  }
  for (const variant of controls.filter((entry) => entry.core && entry.falsePositive)) {
    reasons.push(`核心对照变体误报：${variant.caseId}/${variant.variantId}`);
  }
  for (const key of extraObservations) reasons.push(`多余观测未在清单中声明：${key}`);
  if (errors > 0) reasons.push(`存在 ${errors} 个执行/观测错误`);
  const passed = reasons.length === 0;
  const notes = [
    `变体总数 ${metrics.totalVariants}（缺陷 ${metrics.defects} / 对照 ${metrics.controls}），实际执行 ${executed}，阻塞 ${blocked}，错误 ${errors}`,
    `recall ${metrics.recall}% / false pass ${metrics.falsePass}（${metrics.falsePassRate}%） / false positive ${metrics.falsePositive}（${metrics.falsePositiveRate}%）`,
    `定位准确率 ${metrics.localizationAccuracy}% / 证据完整率 ${metrics.evidenceCompleteness}%`,
    ...(rootCauseExpected > 0 ? [`根因定位准确率 ${metrics.rootCauseAccuracy}%（标准样本 ${rootCauseExpected} 个）`] : []),
  ];
  return {
    schema: 'eyeguard.benchmark/1',
    name: manifest.name,
    gate: { passed, reasons, coreFalsePassCategories },
    metrics,
    categories,
    domains,
    variants,
    notes,
    boundary: BENCHMARK_BOUNDARY,
  };
}
