// Markdown 报告文档骨架与联合场景编排。拆分自 report/markdown.ts，输出必须逐字节稳定（见 test/report-golden.test.ts）。
import type {
  RunResult,
  SceneResult,
} from '../../../types.js';
import { ADAPTER_MATURITY_LABELS } from '../../../adapters/maturity.js';
import { formatPercent, stripControlChars, verdictLabel } from '../../../util.js';
import { CHECK_STATUS_LABEL, formatCost, sceneHeading, formatJointValue } from './common.js';
import { renderChecks, renderCapture, renderDiff, renderEvidence, renderDesktop, renderAdapterEvidence, renderVision, renderCritic, renderRecordingAndTemporal, renderProbesAndTraversals } from './scene.js';
import { renderSecurity, renderConsensus, renderSpec, renderReviewExceptions, renderReviewCoverage, renderReviewCompleteness, renderGates, RELIABILITY_LABEL, renderAdapterDiffs, renderReview } from './run.js';
import { renderExplore, CAUSAL_STATUS_LABEL, renderCausal } from './explore.js';

export function renderJoint(result: RunResult): string {
  const joint = result.joint;
  if (!joint) return '';
  const lines = [
    '## 多适配器联合场景',
    '',
    `- 场景数：${joint.scenarios.length}`,
    `- 提取变量：${joint.extracted} 个（失败 ${joint.extractionFailures}）`,
    '',
  ];
  for (const scenario of joint.scenarios) {
    lines.push(`### 联合场景：${scenario.name} — ${verdictLabel(scenario.verdict)}`);
    lines.push('');
    lines.push(`- 耗时：${scenario.durationMs}ms`);
    if (scenario.error) lines.push(`- 执行错误：${scenario.error}`);
    if (scenario.reasons.length > 0) {
      lines.push('- 场景原因：');
      for (const reason of scenario.reasons) lines.push(`  - ${reason}`);
    }
    lines.push('');
    lines.push('| 通道 | 适配器 | 判定 | 场景 | 提取变量 |');
    lines.push('| --- | --- | --- | --- | --- |');
    for (const channel of scenario.channels) {
      const extracts = channel.extracts.length === 0
        ? '-'
        : channel.extracts.map((extract) => (
          extract.status === 'ok'
            ? `${extract.name}${extract.sensitive ? '（脱敏）' : `=${formatJointValue(extract.value)}`}`
            : `${extract.name}（失败）`
        )).join('<br>');
      lines.push(
        `| ${channel.name} | ${channel.adapter.name}（${channel.type}） | ${verdictLabel(channel.verdict)} | ${channel.sceneNames.join('、')} | ${extracts} |`,
      );
    }
    lines.push('');
    const variables = Object.entries(scenario.variables);
    if (variables.length > 0) {
      lines.push('| 变量 | 值 |');
      lines.push('| --- | --- |');
      for (const [name, value] of variables) {
        lines.push(`| ${name} | ${formatJointValue(value)} |`);
      }
      lines.push('');
    }
    if (scenario.checks.length > 0) {
      lines.push('| ID | 类型 | 状态 | 检查项 | 详情 |');
      lines.push('| --- | --- | --- | --- | --- |');
      for (const check of scenario.checks) {
        lines.push(
          `| ${check.id} | ${check.type} | ${CHECK_STATUS_LABEL[check.status]} | ${check.description.replace(/\|/g, '\\|')} | ${(check.detail ?? '').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ')} |`,
        );
      }
      lines.push('');
    }
  }
  return lines.join('\n');
}

function neutralizeMarkdownHtml(markdown: string): string {
  // Markdown 预览器可能执行原始 HTML；除有意输出的 <br> 外，统一转义左尖括号。
  const br = '\u0000BR\u0000';
  return stripControlChars(markdown)
    .replace(/<br\s*\/?>/gi, br)
    .replace(/</g, '&lt;')
    .split(br).join('<br>');
}

export function renderMarkdown(result: RunResult): string {
  const lines: string[] = [];
  lines.push(`# 火眼验收报告：${result.project}`);
  lines.push('');
  lines.push(`**结论：${result.verdictLabel}**`);
  lines.push('');
  lines.push(`- 运行 ID：\`${result.runId}\``);
  lines.push(`- 开始时间：${result.createdAt}`);
  lines.push(`- 结束时间：${result.finishedAt ?? '-'}`);
  lines.push(`- 适配器：${result.adapter.name}（${result.type}）· 成熟度：${ADAPTER_MATURITY_LABELS[result.adapter.maturity] ?? result.adapter.maturity}（${result.adapter.maturity}）· 判定可靠性：${RELIABILITY_LABEL[result.adapter.reliability] ?? result.adapter.reliability}`);
  for (const note of result.adapter.reliability_notes) lines.push(`  - 可靠性说明：${note}`);
  for (const point of result.adapter.human_in_loop) lines.push(`  - 人工介入点：${point}`);
  lines.push(`- 配置快照：\`${result.artifacts.configSnapshot}\``);
  lines.push(`- 环境：Node ${result.environment.node} · ${result.environment.platform} · ${result.environment.browser} · ${result.environment.viewport[0]}x${result.environment.viewport[1]}`);
  lines.push('');
  lines.push('## 汇总');
  lines.push('');
  lines.push(`- 场景：${result.summary.sceneCount}（通过 ${result.summary.passed} / 需复核 ${result.summary.needsReview} / 阻断 ${result.summary.blocked}）`);
  lines.push(`- 确定性失败：${result.summary.deterministicFailures}`);
  if (result.summary.protocolChecks > 0 || result.summary.metricChecks > 0) {
    lines.push(`- 协议/指标检查：协议 ${result.summary.protocolChecks}（失败 ${result.summary.protocolFailures}）/ 指标 ${result.summary.metricChecks}（失败 ${result.summary.metricFailures}）`);
  }
  if (result.summary.apiRequests > 0) {
    lines.push(`- API 请求：${result.summary.apiRequests} 次（失败 ${result.summary.apiRequestFailures}）`);
  }
  if (result.summary.cliExecs > 0) {
    lines.push(`- CLI 执行：${result.summary.cliExecs} 次（失败 ${result.summary.cliFailures}）`);
  }
  if (result.summary.libraryRuns > 0) {
    lines.push(`- 库运行：${result.summary.libraryRuns} 次（失败 ${result.summary.libraryFailures}）`);
  }
  if (result.security) {
    lines.push(`- 安全审查：${result.security.status} · 开放发现 ${result.security.summary.open} · 已接受 ${result.security.summary.accepted} · 扫描错误 ${result.security.summary.scannerErrors} · 门禁 ${result.security.verdictImpact}`);
  }
  if (result.consensus) {
    lines.push(`- 多检测器共识：${result.consensus.groups.length} 组（通过 ${result.consensus.passed} / 失败 ${result.consensus.failed} / 冲突 ${result.consensus.conflicts} / 证据不完整 ${result.consensus.incomplete}）· 门禁 ${result.consensus.verdictImpact}`);
  }
  if (result.spec) {
    lines.push(`- 验证规格：${result.spec.status}${result.spec.changedSections.length > 0 ? `（变更 ${result.spec.changedSections.join('、')}）` : ''}`);
  }
  if (result.reviewExceptions) {
    lines.push(`- 签名例外：${result.reviewExceptions.status} · 自动关闭 ${result.reviewExceptions.applied.length} 个复核单元 · 忽略 ${result.reviewExceptions.ignored.length}`);
  }
  if (result.summary.perfLoads > 0) {
    const baselineNotes: string[] = [];
    if (result.summary.perfBaselineMissing > 0) {
      baselineNotes.push(`缺基线 ${result.summary.perfBaselineMissing}`);
    }
    if (result.summary.perfBaselineRegressions > 0) {
      baselineNotes.push(`基线回退 ${result.summary.perfBaselineRegressions}`);
    }
    lines.push(
      `- 性能压测：${result.summary.perfLoads} 轮（失败请求 ${result.summary.perfErrors}，最高 p95 ${result.summary.perfP95Ms ?? '-'}ms${baselineNotes.length > 0 ? `，${baselineNotes.join('，')}` : ''}）`,
    );
  }
  if (result.summary.embeddedFrames > 0) {
    lines.push(`- 嵌入式帧：${result.summary.embeddedFrames} 帧（失败 ${result.summary.embeddedFailures}）`);
  }
  if (result.summary.embeddedHilActions > 0) {
    lines.push(`- HIL 控制：${result.summary.embeddedHilActions} 次（失败 ${result.summary.embeddedHilFailures}）`);
  }
  if (result.adapterDiff) {
    lines.push(`- 适配器差异：${result.adapterDiff.summary.total} 项（有变化 ${result.adapterDiff.summary.changed} / 新增 ${result.adapterDiff.summary.added} / 移除 ${result.adapterDiff.summary.removed} / 无参考 ${result.adapterDiff.summary.noReference}）`);
  }
  lines.push(`- 控制台错误：${result.summary.consoleErrors}`);
  lines.push(`- 网络失败：${result.summary.networkFailures}`);
  lines.push(`- 未编译检查项：${result.summary.uncompiled}`);
  lines.push(`- unknown：${result.summary.unknown}`);
  lines.push(`- 差异超阈值场景：${result.summary.diffExceeded}`);
  lines.push(`- 视觉检查：${result.summary.visionChecks}（通过 ${result.vision.passed} / 失败 ${result.vision.failed} / 未知 ${result.vision.unknown} / 冲突 ${result.vision.conflicts}）`);
  lines.push(`- 视觉提供方调用：${result.vision.providerCalls}（错误 ${result.vision.providerErrors} / 缓存命中 ${result.vision.cachedCalls}）`);
  lines.push(`- 视觉成本：${formatCost(result.vision.costUsd)}（tokens ${result.vision.inputTokens}/${result.vision.outputTokens}）`);
  if (result.cost?.totalUsd !== undefined) {
    const detail = result.cost.sources
      .filter((source) => source.costUsd !== undefined)
      .map((source) => `${source.label} ${formatCost(source.costUsd)}`)
      .join(' · ');
    lines.push(
      `- 模型成本合计：$${result.cost.totalUsd.toFixed(6)}${detail ? `（${detail}）` : ''}${(result.cost.unpricedCalls ?? 0) > 0 ? ` · ${(result.cost.unpricedCalls ?? 0)} 次未计价（未计入合计）` : ''}${result.cost.limitUsd !== undefined ? ` · 预算 $${result.cost.limitUsd.toFixed(6)}${result.cost.exceeded ? '（已超限）' : ''}` : ''}`,
    );
  } else if (result.cost?.limitUsd !== undefined) {
    lines.push(`- 模型成本合计：未配置单价（${(result.cost.unpricedCalls ?? 0)} 次调用未计价），预算 $${result.cost.limitUsd.toFixed(6)} 无法核对`);
  } else if (result.cost && (result.cost.unpricedCalls ?? 0) > 0) {
    lines.push(`- 模型成本合计：${(result.cost.unpricedCalls ?? 0)} 次模型调用未配置单价，未计入合计`);
  }
  if (result.summary.criticScenes > 0 || result.scenes.some((scene) => scene.critic?.enabled)) {
    lines.push(`- 界面评审：${result.summary.criticScenes} 个场景 / ${result.summary.criticIssues} 个问题（高 ${result.summary.criticHighIssues}）/ 评分冲突 ${result.summary.criticConflicts}（最高只进需复核）`);
  }
  if (result.summary.recordedScenes > 0
    || result.scenes.some((scene) => scene.temporal)
    || result.scenes.some((scene) => scene.visualTimeline)) {
    const timelineAnomalies = result.scenes.reduce(
      (sum, scene) => sum + (scene.visualTimeline?.anomalies.length ?? 0),
      0,
    );
    const timelinePart = result.scenes.some((scene) => scene.visualTimeline)
      ? ` / 视觉时序异常 ${timelineAnomalies} 个（最高只进需复核）`
      : '';
    lines.push(`- 录屏与帧间：${result.summary.recordedScenes} 个场景录屏 / ${result.summary.keyframes} 张关键帧 / 帧间异常 ${result.summary.temporalAnomalies} 个（高 ${result.summary.temporalHighAnomalies}，最高只进需复核）${timelinePart}`);
  }
  if (result.summary.probeChecks > 0 || result.summary.probeScenes > 0) {
    lines.push(`- 引擎探针：${result.summary.probeChecks} 个检查（失败 ${result.summary.probeFailures}）/ ${result.summary.probeScenes} 个场景采样成功`);
  }
  if (result.scenes.some((scene) => scene.probeSeries)) {
    const seriesSamples = result.scenes.reduce(
      (sum, scene) => sum + (scene.probeSeries?.samples ?? 0),
      0,
    );
    const seriesAnomalies = result.scenes.reduce(
      (sum, scene) => sum + (scene.probeSeries?.anomalies.length ?? 0),
      0,
    );
    const seriesHigh = result.scenes.reduce(
      (sum, scene) => sum
        + (scene.probeSeries?.anomalies.filter((item) => item.severity === 'high').length ?? 0),
      0,
    );
    lines.push(`- 探针序列：${seriesSamples} 次采样 / 参数异常 ${seriesAnomalies} 个（高 ${seriesHigh}，最高只进需复核）`);
  }
  if (result.scenes.some((scene) => scene.replayConsistency)) {
    const replayScenes = result.scenes.filter((scene) => scene.replayConsistency);
    const replayRuns = replayScenes.reduce(
      (sum, scene) => sum + (scene.replayConsistency?.runs.length ?? 0),
      0,
    );
    const replayMismatches = replayScenes.reduce(
      (sum, scene) => sum + (scene.replayConsistency?.comparisons.reduce(
        (acc, item) => acc + item.mismatchedFrames,
        0,
      ) ?? 0),
      0,
    );
    const replayHigh = replayScenes.reduce(
      (sum, scene) => sum
        + (scene.replayConsistency?.anomalies.filter((item) => item.severity === 'high').length ?? 0),
      0,
    );
    lines.push(`- 重放一致性：${replayRuns} 次重放 / 不一致 ${replayMismatches} 帧（高 ${replayHigh}，最高只进需复核）`);
  }
  if (result.scenes.some((scene) => scene.scriptedCheck)) {
    const scriptedScenes = result.scenes.filter((scene) => scene.scriptedCheck);
    const scriptedTotal = scriptedScenes.reduce(
      (sum, scene) => sum + (scene.scriptedCheck?.expectations.length ?? 0),
      0,
    );
    const scriptedFailed = scriptedScenes.reduce(
      (sum, scene) => sum + (scene.scriptedCheck?.failed ?? 0),
      0,
    );
    const scriptedErrored = scriptedScenes.reduce(
      (sum, scene) => sum + (scene.scriptedCheck?.errored ?? 0),
      0,
    );
    const scriptedHigh = scriptedScenes.reduce(
      (sum, scene) => sum
        + (scene.scriptedCheck?.anomalies.filter((item) => item.severity === 'high').length ?? 0),
      0,
    );
    lines.push(`- 剧本断言：${scriptedTotal} 项期望 / 不符 ${scriptedFailed} 项（高 ${scriptedHigh}，最高只进需复核）${scriptedErrored > 0 ? ` / 无法判定 ${scriptedErrored} 项` : ''}`);
  }
  if (result.scenes.some((scene) => scene.traversals)) {
    const coverage = result.summary.traversalCoverage;
    const traversalLabel = result.type === 'game3d' ? '3D 游历' : '2D 游历';
    lines.push(
      `- ${traversalLabel}：${result.summary.traversalSteps} 步 / 发现问题 ${result.summary.traversalFindings} 个${coverage === undefined ? '' : ` / 平均覆盖 ${formatPercent(coverage)}`}（高严重度直接阻断）`,
    );
  }
  if (result.summary.traversalVlmDecisions > 0) {
    const cost = result.summary.traversalVlmCostUsd === undefined
      ? '未计价'
      : formatCost(result.summary.traversalVlmCostUsd);
    lines.push(
      `- VLM 游历决策：${result.summary.traversalVlmDecisions} 次 / 模型调用 ${result.summary.traversalVlmCalls}（失败 ${result.summary.traversalVlmErrors}）· 成本 ${cost}`,
    );
  }
  lines.push(`- 待人工主观项：${result.summary.manualChecks}`);
  if (result.explore) {
    lines.push(`- 自主探索：${result.summary.exploreSteps} 步 / ${result.summary.exploreStates} 个状态 / ${result.summary.exploreBugs} 个 bug 单 / 自主发现 ${result.summary.autonomousFindings} 项`);
    if (result.explore.chaos) {
      lines.push(`- 混沌探索：${result.summary.chaosExperiments} 个实验 / ${result.summary.chaosFindings} 个发现（最高需复核）`);
    }
  }
  if (result.causal) {
    const causal = result.causal;
    lines.push(
      `- 跨系统因果假设：${CAUSAL_STATUS_LABEL[causal.status] ?? causal.status} / 证据 ${causal.evidence.length} 条 / 假设 ${causal.hypotheses.length} 条（有据 ${result.summary.causalSupported}，待验证 ${result.summary.causalUnverified}）/ 拒绝 ${causal.rejected.length} 条 / 接缝 ${result.summary.causalSeamTypes} 类（有据假设最高需复核）`,
    );
  }
  if (result.joint) {
    const joint = result.joint;
    const channels = joint.scenarios.reduce((sum, scenario) => sum + scenario.channels.length, 0);
    const failures = joint.scenarios.reduce(
      (sum, scenario) => sum + scenario.checks.filter((check) => check.status === 'fail').length,
      0,
    );
    lines.push(
      `- 多适配器联合场景：${joint.scenarios.length} 个 / 通道 ${channels} 个 / 提取变量 ${joint.extracted} 个（失败 ${joint.extractionFailures}）/ 联合检查失败 ${failures} 个`,
    );
  }
  lines.push('');

  if (result.reasons.length > 0) {
    lines.push('## 结论原因');
    lines.push('');
    for (const reason of result.reasons) lines.push(`- ${reason}`);
    lines.push('');
  }

  const reviewSection = renderReview(result);
  if (reviewSection) lines.push(reviewSection);

  const securitySection = renderSecurity(result);
  if (securitySection) lines.push(securitySection);
  const consensusSection = renderConsensus(result);
  if (consensusSection) lines.push(consensusSection);
  const specSection = renderSpec(result);
  if (specSection) lines.push(specSection);
  const exceptionSection = renderReviewExceptions(result);
  if (exceptionSection) lines.push(exceptionSection);
  const reviewCoverageSection = [renderReviewCoverage(result), renderReviewCompleteness(result)].filter(Boolean).join('\n'); if (reviewCoverageSection) lines.push(reviewCoverageSection);
  lines.push(renderGates(result));
  const exploreSection = renderExplore(result);
  if (exploreSection) lines.push(exploreSection);
  const causalSection = renderCausal(result);
  if (causalSection) lines.push(causalSection);
  const adapterDiffSection = renderAdapterDiffs(result);
  if (adapterDiffSection) lines.push(adapterDiffSection);
  const jointSection = renderJoint(result);
  if (jointSection) lines.push(jointSection);
  lines.push('## 场景详情');
  lines.push('');
  const isVisualScene = (scene: SceneResult): boolean => {
    const type = scene.jointChannelType ?? result.type;
    return type === 'web'
      || type === 'game2d'
      || type === 'game3d'
      || type === 'desktop';
  };
  for (const scene of result.scenes) {
    const isVisual = isVisualScene(scene);
    lines.push(sceneHeading(scene));
    lines.push('');
    lines.push(`- 耗时：${scene.durationMs}ms`);
    if (scene.error) lines.push(`- 执行错误：${scene.error}`);
    if (scene.reasons.length > 0) {
      lines.push('- 场景原因：');
      for (const reason of scene.reasons) lines.push(`  - ${reason}`);
    }
    lines.push('');
    lines.push('### 检查项');
    lines.push('');
    lines.push(renderChecks(scene));
    lines.push('');
    if (isVisual) {
      lines.push('### 视觉交叉投票');
      lines.push('');
      lines.push(renderVision(scene));
      lines.push('');
    }
    if (scene.critic) {
      lines.push('### 布局与美观评审');
      lines.push('');
      lines.push(renderCritic(scene));
      lines.push('');
    }
    if (scene.recording || scene.temporal || scene.visualTimeline || scene.probeSeries || scene.replayConsistency || scene.scriptedCheck) {
      lines.push('### 录屏与帧间检查');
      lines.push('');
      lines.push(renderRecordingAndTemporal(scene));
      lines.push('');
    }
    if (scene.probes || scene.traversals) {
      const sectionTitle = (scene.jointChannelType ?? result.type) === 'game3d'
        ? (scene.traversals?.some((item) => item.dimension === '3d') ? '引擎探针与 3D 游历' : '引擎探针')
        : '引擎探针与 2D 游历';
      lines.push(`### ${sectionTitle}`);
      lines.push('');
      lines.push(renderProbesAndTraversals(scene));
      lines.push('');
    }
    if (scene.desktop) {
      lines.push('### 桌面窗口与控件树');
      lines.push('');
      lines.push(renderDesktop(scene));
      lines.push('');
    }
    lines.push('### 采集');
    lines.push('');
    lines.push(renderCapture(scene));
    lines.push('');
    lines.push('### 基线与差异');
    lines.push('');
    lines.push(renderDiff(scene));
    lines.push('');
    if (isVisual) {
      lines.push('### 证据');
      lines.push('');
      lines.push(renderEvidence(scene));
      lines.push('');
    } else {
      lines.push('### 请求/执行证据');
      lines.push('');
      lines.push(renderAdapterEvidence(scene));
      lines.push('');
    }
    lines.push('### 动作序列');
    lines.push('');
    if (scene.actions.length === 0) {
      lines.push('（无动作）');
    } else {
      for (const action of scene.actions) {
        const mark = action.ok ? '成功' : '失败';
        const error = action.error ? ` — ${action.error}` : '';
        lines.push(`${action.index}. ${action.action} — ${mark}（${action.durationMs}ms）${error}`);
      }
    }
    lines.push('');
  }

  lines.push('---');
  lines.push('');
  lines.push('适配器范围：统一门禁内核 + Web / API / CLI / 2D 游戏 / 3D 游戏 / 桌面 / 库 / 性能 / 嵌入式适配器。Web 与游戏走浏览器与视觉链路；API / CLI / 库 / 性能 / 嵌入式不启动浏览器，以协议、指标、请求与执行产物取证；桌面走 Windows UI Automation。视觉、控制台、截图类检查在不适用时标记为不适用。');
  lines.push('');
  lines.push('可发布 = 确定性/协议/指标检查全过 + Web 无控制台/网络错误 + 基线已批准且差异未超阈值 + 视觉一致通过 + 界面评审无中高严重度问题且评分不冲突 + 录屏成功且无帧间异常 + 覆盖率达标 + 风险预算内 + 探索无确定性异常、无自主发现 + 因果假设无有据项；需复核 = 基线候选、差异超阈值、视觉冲突/unknown、界面评审低分或评分冲突、录屏失败、帧间异常、比对异常、自主发现异常、混沌发现、混沌预算耗尽或执行异常、探索预算耗尽或未完成、跨系统因果假设有据或生成异常；阻断 = 断言失败、协议/指标失败、请求/执行动作失败、Web 控制台/网络错误、未编译检查项、视觉一致高严重度失败、探索确定性异常/不变式失败、Bug 历史索引写入失败、覆盖率不达标、风险预算熔断、运行失败。');
  lines.push('Bug 历史中的「未再出现」只表示该次探索已完成且未复现，不等于已修复；EyeGuard 不会自动把历史 Bug 标记为已修复。');
  lines.push('跨项目策略迁移只注入聚合后的语义提示，不包含 selector、URL、截图、输入值或原始控件文本；提示不改变三态结论，selector 仍必须来自当前页面快照。');
  lines.push('跨系统因果假设由模型生成、经证据编号与接缝系统校验；「有据」只代表引用了失败证据，仍需人工确认因果链，EyeGuard 不自动归因。');
  lines.push('基线漂移提示只说明最近连续运行接近阈值：watch 级仅提示治理，连续次数达到 baseline.drift_alert_runs 的 alert 级会把场景升级为需复核；批准前可用 approve --dry-run 查看基线影响分析。');
  lines.push('');
  return neutralizeMarkdownHtml(lines.join('\n'));
}

