import type {
  BaselineInfo,
  CaptureResult,
  CheckResult,
  CriticResult,
  DiffResult,
  GateConfig,
  ProbeCapture,
  ProbeSeriesResult,
  RecordingResult,
  ReplayConsistencyResult,
  SceneVisionResult,
  ScriptedCheckResult,
  TemporalResult,
  TimelineResult,
  TraversalResult,
  Verdict,
} from '../types.js';
import { formatPercent, truncate } from '../util.js';

export interface SceneVerdictInput {
  checks: CheckResult[];
  capture: CaptureResult;
  diff: DiffResult;
  baseline: BaselineInfo;
  error?: string;
  gate: GateConfig;
  consoleErrorsEnabled: boolean;
  networkFailuresEnabled: boolean;
  vision?: SceneVisionResult;
  critic?: CriticResult;
  temporal?: TemporalResult;
  visualTimeline?: TimelineResult;
  probeSeries?: ProbeSeriesResult;
  replayConsistency?: ReplayConsistencyResult;
  scriptedCheck?: ScriptedCheckResult;
  recording?: RecordingResult;
  probes?: ProbeCapture[];
  traversals?: TraversalResult[];
}

export interface SceneVerdict {
  verdict: Verdict;
  reasons: string[];
}

function worst(a: Verdict, b: Verdict): Verdict {
  const rank: Record<Verdict, number> = { pass: 0, needs_review: 1, blocked: 2 };
  return rank[a] >= rank[b] ? a : b;
}

export function evaluateSceneVerdict(input: SceneVerdictInput): SceneVerdict {
  const reasons: string[] = [];
  let verdict: Verdict = 'pass';

  if (input.error) {
    verdict = 'blocked';
    reasons.push(`场景执行失败：${truncate(input.error, 400)}`);
  }

  const uncompiled = input.checks.filter((check) => check.status === 'uncompiled');
  if (uncompiled.length > 0) {
    const sample = uncompiled.slice(0, 3).map((check) => check.description).join('；');
    reasons.push(`存在 ${uncompiled.length} 个无法编译的检查项：${truncate(sample, 300)}`);
    verdict = worst(verdict, input.gate.requireAllChecksCompiled ? 'blocked' : 'needs_review');
  }

  const deterministicFailed = input.checks.filter(
    (check) => (
      check.type === 'deterministic'
      || check.type === 'protocol'
      || check.type === 'metric'
      || check.type === 'probe'
    ) && check.status === 'fail',
  );
  if (deterministicFailed.length > 0) {
    const sample = deterministicFailed.slice(0, 3)
      .map((check) => `${check.description}（${check.detail ?? '无详情'}）`)
      .join('；');
    const label = deterministicFailed.some((check) => check.type === 'probe')
      ? '确定性/探针检查失败'
      : deterministicFailed.some((check) => check.type === 'protocol' || check.type === 'metric')
        ? '协议/指标/确定性检查失败'
        : '确定性检查失败';
    reasons.push(`${label} ${deterministicFailed.length} 项：${truncate(sample, 500)}`);
    verdict = 'blocked';
  }

  const visionFailed = input.checks.filter(
    (check) => check.type === 'vision' && check.status === 'fail',
  );
  if (visionFailed.length > 0) {
    const sample = visionFailed.slice(0, 3)
      .map((check) => `${check.description}（${check.detail ?? '无详情'}）`)
      .join('；');
    const highSeverity = visionFailed.some((check) => check.severity === 'high');
    reasons.push(
      `视觉检查失败 ${visionFailed.length} 项${highSeverity ? '（含高严重度缺陷）' : ''}：${truncate(sample, 500)}`,
    );
    verdict = worst(verdict, highSeverity ? 'blocked' : 'needs_review');
  }

  const consoleCount = input.capture.consoleErrors.length + input.capture.pageErrors.length;
  if (input.consoleErrorsEnabled && consoleCount > 0) {
    reasons.push(`控制台错误/未捕获异常 ${consoleCount} 条`);
    verdict = 'blocked';
  }

  if (input.networkFailuresEnabled && input.capture.networkFailures.length > 0) {
    reasons.push(`网络失败或异常响应 ${input.capture.networkFailures.length} 条`);
    verdict = 'blocked';
  }

  const visionUnknown = input.checks.filter(
    (check) => check.type === 'vision' && check.status === 'unknown',
  );
  const visionEvaluatedUnknown = visionUnknown.filter((check) => check.evaluated === true);
  if (visionEvaluatedUnknown.length > 0) {
    const conflicts = input.vision?.votes.filter((vote) => vote.conflict).length ?? 0;
    const sample = visionEvaluatedUnknown.slice(0, 3).map((check) => check.detail ?? '无详情').join('；');
    reasons.push(
      `视觉结论需要人工复核：${visionEvaluatedUnknown.length} 项 unknown${conflicts > 0 ? `（其中 ${conflicts} 项模型冲突）` : ''}；${truncate(sample, 400)}`,
    );
    verdict = worst(verdict, 'needs_review');
  }
  const visionNotEvaluated = visionUnknown.filter((check) => check.evaluated !== true);
  if (visionNotEvaluated.length > 0) {
    if (input.gate.allowUnknown) {
      reasons.push(`存在 ${visionNotEvaluated.length} 个无法评估的视觉检查项（allow_unknown=true，降为需复核）`);
      verdict = worst(verdict, 'needs_review');
    } else {
      reasons.push(`存在 ${visionNotEvaluated.length} 个无法评估的视觉检查项且 gate.allow_unknown=false`);
      verdict = 'blocked';
    }
  }

  const unknown = input.checks.filter(
    (check) => check.type !== 'vision' && check.status === 'unknown',
  );
  if (unknown.length > 0) {
    if (input.gate.allowUnknown) {
      reasons.push(`存在 ${unknown.length} 个 unknown 检查项`);
      verdict = worst(verdict, 'needs_review');
    } else {
      reasons.push(`存在 ${unknown.length} 个 unknown 检查项且 gate.allow_unknown=false`);
      verdict = 'blocked';
    }
  }

  const critic = input.critic;
  if (critic && critic.enabled && critic.status !== 'disabled') {
    if (critic.status === 'all_failed' || critic.status === 'error') {
      reasons.push(`界面评审未完成：${critic.reason ?? critic.status}`);
      verdict = worst(verdict, 'needs_review');
    } else if (critic.status === 'no_screenshot') {
      reasons.push(`界面评审没有截图证据：${critic.reason ?? '未采集截图'}`);
      verdict = worst(verdict, 'needs_review');
    } else if (critic.status === 'rules_only') {
      reasons.push(`界面评审仅完成规则层：${critic.reason ?? '评分模型不足'}`);
      verdict = worst(verdict, 'needs_review');
    }
    if (critic.conflict) {
      reasons.push(
        `界面评审模型评分分歧 ${critic.scoreGap ?? '?'} 分（布局 ${critic.layoutScore ?? '-'} / 美观 ${critic.aestheticScore ?? '-'}）`,
      );
      verdict = worst(verdict, 'needs_review');
    }
    const seriousIssues = critic.issues.filter(
      (issue) => issue.severity === 'high' || issue.severity === 'medium',
    );
    if (seriousIssues.length > 0) {
      const samples = seriousIssues.slice(0, 3).map((issue) => issue.description).join('；');
      reasons.push(
        `界面评审发现 ${seriousIssues.length} 个中高严重度问题：${truncate(samples, 400)}`,
      );
      verdict = worst(verdict, 'needs_review');
    }
    if (
      (critic.layoutScore !== undefined && critic.layoutScore < 3)
      || (critic.aestheticScore !== undefined && critic.aestheticScore < 3)
    ) {
      reasons.push(
        `界面评审低分（布局 ${critic.layoutScore ?? '-'} / 美观 ${critic.aestheticScore ?? '-'}，低于 3 分）`,
      );
      verdict = worst(verdict, 'needs_review');
    }
  }

  if (input.recording?.status === 'error') {
    reasons.push(`录屏证据不可用：${truncate(input.recording.reason ?? '未知原因', 400)}`);
    verdict = worst(verdict, 'needs_review');
  }

  if (input.temporal) {
    if (input.temporal.status === 'error') {
      reasons.push(`帧间检查未完成：${truncate(input.temporal.reason ?? '分析失败', 400)}`);
      verdict = worst(verdict, 'needs_review');
    } else if (input.temporal.anomalies.length > 0) {
      const high = input.temporal.anomalies.filter((item) => item.severity === 'high').length;
      const sample = input.temporal.anomalies.slice(0, 3).map((item) => item.description).join('；');
      reasons.push(
        `帧间异常 ${input.temporal.anomalies.length} 项${high > 0 ? `（高严重度 ${high} 项）` : ''}：${truncate(sample, 400)}`,
      );
      verdict = worst(verdict, 'needs_review');
    }
  }

  if (input.visualTimeline) {
    if (input.visualTimeline.status === 'unknown') {
      reasons.push(
        `视觉时序采样不足，未形成有效结论：${truncate(input.visualTimeline.reason ?? '采样不足', 400)}`,
      );
      verdict = worst(verdict, 'needs_review');
    } else if (input.visualTimeline.status === 'error' && input.visualTimeline.anomalies.length === 0) {
      reasons.push(`视觉时序检查未完成：${truncate(input.visualTimeline.reason ?? '采样失败', 400)}`);
      verdict = worst(verdict, 'needs_review');
    }
    if (input.visualTimeline.anomalies.length > 0) {
      const anomalies = input.visualTimeline.anomalies;
      const high = anomalies.filter((item) => item.severity === 'high').length;
      const sample = anomalies.slice(0, 3).map((item) => item.description).join('；');
      reasons.push(
        `视觉时序异常 ${anomalies.length} 项${high > 0 ? `（高严重度 ${high} 项）` : ''}：${truncate(sample, 500)}`,
      );
      verdict = worst(verdict, 'needs_review');
      if (input.visualTimeline.status === 'error') {
        reasons.push(`部分时序采样失败：${truncate(input.visualTimeline.reason ?? '未知原因', 300)}`);
      }
    }
    const escalated = input.visualTimeline.suppression?.escalated ?? 0;
    if (escalated > 0) {
      const sample = (input.visualTimeline.suppression?.candidates ?? [])
        .filter((item) => item.escalate)
        .slice(0, 2)
        .map((item) => `(${item.col},${item.row}) ${item.detail ?? ''}`)
        .join('；');
      reasons.push(
        `视觉时序抑制升级：${escalated} 项被过滤候选的幅度显著高于周边运动/慢变证据，疑似真实缺陷：${truncate(sample, 400)}`,
      );
      verdict = worst(verdict, 'needs_review');
    }
  }

  if (input.probeSeries) {
    if (input.probeSeries.status === 'error' && input.probeSeries.anomalies.length === 0) {
      reasons.push(`探针序列检查未完成：${truncate(input.probeSeries.reason ?? '采样失败', 400)}`);
      verdict = worst(verdict, 'needs_review');
    } else if (input.probeSeries.anomalies.length > 0) {
      const anomalies = input.probeSeries.anomalies;
      const high = anomalies.filter((item) => item.severity === 'high').length;
      const sample = anomalies.slice(0, 3).map((item) => item.description).join('；');
      reasons.push(
        `探针序列异常 ${anomalies.length} 项${high > 0 ? `（高严重度 ${high} 项）` : ''}：${truncate(sample, 500)}`,
      );
      verdict = worst(verdict, 'needs_review');
      if (input.probeSeries.status === 'error') {
        reasons.push(`部分探针路径不可用：${truncate(input.probeSeries.reason ?? '未知原因', 300)}`);
      }
    }
  }

  if (input.replayConsistency) {
    if (input.replayConsistency.status === 'error' && input.replayConsistency.anomalies.length === 0) {
      reasons.push(`重放一致性检查未完成：${truncate(input.replayConsistency.reason ?? '采样失败', 400)}`);
      verdict = worst(verdict, 'needs_review');
    } else if (input.replayConsistency.anomalies.length > 0) {
      const anomalies = input.replayConsistency.anomalies;
      const high = anomalies.filter((item) => item.severity === 'high').length;
      const sample = anomalies.slice(0, 3).map((item) => item.description).join('；');
      reasons.push(
        `重放一致性异常 ${anomalies.length} 项${high > 0 ? `（高严重度 ${high} 项）` : ''}：${truncate(sample, 500)}`,
      );
      verdict = worst(verdict, 'needs_review');
      if (input.replayConsistency.status === 'error') {
        reasons.push(`部分重放失败或不可比：${truncate(input.replayConsistency.reason ?? '未知原因', 300)}`);
      }
    }
  }

  if (input.scriptedCheck) {
    if (input.scriptedCheck.status === 'error' && input.scriptedCheck.anomalies.length === 0) {
      reasons.push(`剧本断言检查未完成：${truncate(input.scriptedCheck.reason ?? '采样失败', 400)}`);
      verdict = worst(verdict, 'needs_review');
    } else if (input.scriptedCheck.anomalies.length > 0) {
      const anomalies = input.scriptedCheck.anomalies;
      const high = anomalies.filter((item) => item.severity === 'high').length;
      const sample = anomalies.slice(0, 3).map((item) => item.description).join('；');
      reasons.push(
        `剧本断言异常 ${anomalies.length} 项${high > 0 ? `（高严重度 ${high} 项）` : ''}：${truncate(sample, 500)}`,
      );
      verdict = worst(verdict, 'needs_review');
      if (input.scriptedCheck.status === 'error') {
        reasons.push(`部分剧本期望无法判定：${truncate(input.scriptedCheck.reason ?? '未知原因', 300)}`);
      }
    }
  }

  if (input.traversals && input.traversals.length > 0) {
    const traversalLabel = input.traversals.every((item) => item.dimension === '3d') ? '3D 游历' : '2D 游历';
    const findings = input.traversals.flatMap((traversal) => traversal.findings);
    if (findings.length > 0) {
      const high = findings.filter((finding) => finding.severity === 'high').length;
      const sample = findings.slice(0, 3).map((finding) => finding.description).join('；');
      reasons.push(
        `${traversalLabel}发现 ${findings.length} 个问题${high > 0 ? `（高严重度 ${high} 个）` : ''}：${truncate(sample, 500)}`,
      );
      verdict = worst(verdict, high > 0 ? 'blocked' : 'needs_review');
    }
    const incomplete = input.traversals.filter(
      (traversal) => traversal.status === 'failed' && traversal.findings.length === 0,
    );
    if (incomplete.length > 0) {
      reasons.push(
        `${traversalLabel}未完成：${truncate(incomplete.map((item) => item.reason ?? item.summary).join('；'), 400)}`,
      );
      verdict = worst(verdict, 'needs_review');
    }
  }

  if (input.baseline.status === 'not_applicable') {
    // 非 web 适配器不使用截图基线
  } else if (input.baseline.status === 'candidate') {
    reasons.push(input.baseline.message ?? '首次运行已生成候选基线，等待人工批准');
    verdict = worst(verdict, 'needs_review');
  } else if (input.baseline.status === 'mismatch') {
    reasons.push(input.baseline.message ?? '基线信息不一致');
    verdict = worst(verdict, 'needs_review');
  } else if (input.baseline.status === 'missing') {
    reasons.push(input.baseline.message ?? '缺少基线');
    verdict = worst(verdict, 'needs_review');
  }
  if (input.baseline.drift?.status === 'alert') {
    // 连续多次差异逼近阈值说明基线本身在漂移；只写进报告不升级结论会让
    // “基线漂移告警”对发布门禁完全无效。
    reasons.push(
      `基线漂移告警：最近连续 ${input.baseline.drift.consecutive} 次差异接近阈值（${input.baseline.drift.ratios.map((ratio) => formatPercent(ratio)).join('、')}），建议治理基线`,
    );
    verdict = worst(verdict, 'needs_review');
  }

  if (input.diff.status === 'not_applicable') {
    // 非 web 适配器不采集截图，跳过基线比对结论
  } else if (input.diff.status === 'no_screenshot') {
    reasons.push('本场景没有截图，无法进行基线比对');
    verdict = worst(verdict, 'needs_review');
  } else if (input.diff.status === 'no_baseline') {
    if (input.baseline.status !== 'candidate') {
      reasons.push('没有可用基线，无法比对');
      verdict = worst(verdict, 'needs_review');
    }
  } else if (input.diff.status === 'size_mismatch' || input.diff.status === 'error') {
    reasons.push(input.diff.message ?? '像素比对失败');
    verdict = worst(verdict, 'needs_review');
  } else if (input.diff.status === 'compared') {
    const ratio = input.diff.ratio ?? 0;
    if (ratio > input.diff.threshold) {
      reasons.push(
        `像素差异 ${formatPercent(ratio)} 超过阈值 ${formatPercent(input.diff.threshold)}`,
      );
      verdict = worst(verdict, 'needs_review');
    }
  }

  return { verdict, reasons };
}

export function combineVerdicts(verdicts: Verdict[], fatalReasons: string[]): Verdict {
  let verdict: Verdict = fatalReasons.length > 0 ? 'blocked' : 'pass';
  for (const item of verdicts) verdict = worst(verdict, item);
  return verdict;
}
