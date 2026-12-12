import path from 'node:path';
import type { RunResult } from '../types.js';
import { formatPercent } from '../util.js';

export function renderConsoleSummary(result: RunResult, runDir: string): string {
  const lines: string[] = [];
  lines.push('');
  lines.push('=== 火眼 EyeGuard · 统一门禁内核 ===');
  lines.push(`项目：${result.project}`);
  lines.push(`适配器：${result.adapter.name}（${result.type}）· 判定可靠性 ${result.adapter.reliability}`);
  lines.push(`人工介入点：${result.adapter.human_in_loop.join('；') || '无'}`);
  lines.push(`结论：${result.verdictLabel}`);
  if (result.summary.sceneCount > 0) {
    lines.push(
      `场景：${result.summary.sceneCount}（通过 ${result.summary.passed} / 需复核 ${result.summary.needsReview} / 阻断 ${result.summary.blocked}）`,
    );
  } else if (result.joint) {
    lines.push('场景：由联合通道提供');
  } else if (result.explore) {
    lines.push('场景：未配置（仅自主探索）');
  }
  if (result.joint) {
    const jointFailures = result.joint.scenarios.reduce(
      (sum, scenario) => sum + scenario.checks.filter((check) => check.status === 'fail').length,
      0,
    );
    lines.push(
      `联合场景：${result.joint.scenarios.length} 个 · 通道 ${result.summary.jointChannels ?? 0} 个 · 提取变量 ${result.joint.extracted} 个（失败 ${result.joint.extractionFailures}）· 联合检查失败 ${jointFailures} 个`,
    );
    for (const scenario of result.joint.scenarios) {
      lines.push(
        `联合 ${scenario.name}：${scenario.verdict} · ${scenario.channels.map((channel) => `${channel.name}(${channel.type})=${channel.verdict}`).join(' / ')}`,
      );
    }
  }
  const issueCount = result.summary.deterministicFailures
    + result.summary.visionFailures
    + (result.summary.jointFailures ?? 0)
    + result.summary.apiRequestFailures
    + result.summary.cliFailures
    + result.summary.libraryFailures
    + result.summary.embeddedFailures
    + result.summary.embeddedHilFailures
    + result.summary.consoleErrors
    + result.summary.networkFailures
    + result.summary.uncompiled
    + result.summary.diffExceeded
    + result.summary.traversalFindings;
  lines.push(`问题：${issueCount} 项 · 待人工主观项 ${result.summary.manualChecks} 项`);
  if (result.review && result.review.needsReview > 0) {
    const top = result.review.clusters.slice(0, 2)
      .map((cluster) => `${cluster.label}×${cluster.units.length}`)
      .join('、');
    lines.push(
      `人工复核：${result.review.needsReview}/${result.review.unitCount} 个单元（复核率 ${formatPercent(result.review.reviewRate)}）${top ? ` · Top：${top}` : ''}${result.review.unmatchedHits > 0 ? ` · 未归因 ${result.review.unmatchedHits} 条` : ''}`,
    );
  }
  if (result.summary.protocolChecks > 0 || result.summary.metricChecks > 0) {
    lines.push(
      `协议/指标：协议 ${result.summary.protocolChecks} 项（失败 ${result.summary.protocolFailures}）· 指标 ${result.summary.metricChecks} 项（失败 ${result.summary.metricFailures}）`,
    );
  }
  if (result.summary.apiRequests > 0) {
    lines.push(`API 请求：${result.summary.apiRequests} 次（失败 ${result.summary.apiRequestFailures}）`);
  }
  if (result.summary.cliExecs > 0) {
    lines.push(`CLI 执行：${result.summary.cliExecs} 次（失败 ${result.summary.cliFailures}）`);
  }
  if (result.summary.libraryRuns > 0) {
    lines.push(`库运行：${result.summary.libraryRuns} 次（失败 ${result.summary.libraryFailures}）`);
  }
  if (result.security) {
    const security = result.security;
    lines.push(
      `安全：${security.status} · 门禁 ${security.verdictImpact} · 发现 ${security.summary.open} 开放 / ${security.summary.accepted} 已接受 / ${security.summary.falsePositive} 误报 · 扫描错误 ${security.summary.scannerErrors} · 必需缺失 ${security.summary.requiredMissing}`,
    );
    lines.push(
      `安全严重度：critical ${security.summary.critical} / high ${security.summary.high} / medium ${security.summary.medium} / low ${security.summary.low} / info ${security.summary.info}`,
    );
    lines.push('安全边界：扫描通过不代表没有漏洞；内置依赖基线、SAST 与有限 DAST 均不替代完整人工审计。');
    if (result.artifacts.securityJson) lines.push(`安全产物：${path.join(runDir, result.artifacts.securityJson)}`);
    if (result.artifacts.securitySarif) lines.push(`安全 SARIF：${path.join(runDir, result.artifacts.securitySarif)}`);
    if (result.artifacts.sbomJson) lines.push(`SBOM：${path.join(runDir, result.artifacts.sbomJson)}`);
  }
  if (result.consensus) {
    lines.push(
      `共识：${result.consensus.groups.length} 组 · 通过 ${result.consensus.passed} / 失败 ${result.consensus.failed} / 冲突 ${result.consensus.conflicts} / 证据不完整 ${result.consensus.incomplete} · 门禁 ${result.consensus.verdictImpact}`,
    );
  }
  if (result.spec) {
    lines.push(
      `验证规格：${result.spec.status}${result.spec.changedSections.length > 0 ? ` · 变更 ${result.spec.changedSections.join('、')}` : ''}${result.spec.baselineBinding ? ` · 基线 截图 ${result.spec.baselineBinding.screenshots}/性能 ${result.spec.baselineBinding.perf}` : ''}`,
    );
  }
  if (result.reviewExceptions) {
    lines.push(
      `签名例外：${result.reviewExceptions.status} · 自动关闭 ${result.reviewExceptions.applied.length} 个复核单元 · 忽略 ${result.reviewExceptions.ignored.length}`,
    );
  }
  if (result.summary.perfLoads > 0) {
    const p95 = result.summary.perfP95Ms === undefined ? '-' : `${result.summary.perfP95Ms}ms`;
    const baselineNotes: string[] = [];
    if (result.summary.perfBaselineMissing > 0) {
      baselineNotes.push(`缺基线 ${result.summary.perfBaselineMissing}`);
    }
    if (result.summary.perfBaselineRegressions > 0) {
      baselineNotes.push(`基线回退 ${result.summary.perfBaselineRegressions}`);
    }
    lines.push(
      `压测：${result.summary.perfLoads} 轮 · 失败请求 ${result.summary.perfErrors} · 最高 p95 ${p95}${baselineNotes.length > 0 ? ` · ${baselineNotes.join(' · ')}` : ''}`,
    );
  }
  if (result.summary.embeddedFrames > 0) {
    lines.push(
      `嵌入式帧：${result.summary.embeddedFrames} 帧（失败 ${result.summary.embeddedFailures}）`,
    );
  }
  if (result.summary.embeddedHilActions > 0) {
    lines.push(
      `HIL 控制：${result.summary.embeddedHilActions} 次（失败 ${result.summary.embeddedHilFailures}）`,
    );
  }
  if (result.cost?.totalUsd !== undefined) {
    const detail = result.cost.sources
      .filter((source) => source.costUsd !== undefined)
      .map((source) => `${source.label} $${(source.costUsd ?? 0).toFixed(6)}`)
      .join(' · ');
    lines.push(
      `成本：合计 $${result.cost.totalUsd.toFixed(6)}${detail ? `（${detail}）` : ''}${(result.cost.unpricedCalls ?? 0) > 0 ? ` · ${(result.cost.unpricedCalls ?? 0)} 次未计价（未计入合计）` : ''}${result.cost.limitUsd !== undefined ? ` · 预算 $${result.cost.limitUsd.toFixed(6)}${result.cost.exceeded ? ' 已超限' : ''}` : ''}`,
    );
  } else if (result.cost?.limitUsd !== undefined) {
    lines.push(`成本：未配置模型单价（${(result.cost.unpricedCalls ?? 0)} 次调用未计价），预算 $${result.cost.limitUsd.toFixed(6)} 无法核对`);
  } else if (result.cost && (result.cost.unpricedCalls ?? 0) > 0) {
    lines.push(`成本：${(result.cost.unpricedCalls ?? 0)} 次模型调用未配置单价，未计入合计`);
  }
  if (result.explore) {
    const statusLabel = {
      explored: '完成',
      budget_exhausted: '预算耗尽',
      failed: '失败',
      disabled: '未启用',
    }[result.explore.status];
    const reproducible = result.explore.bugs.filter((bug) => bug.reproducible).length;
    lines.push(
      `探索：${statusLabel} · ${result.explore.steps.length} 步 · ${result.explore.states.length} 个状态 · ${result.explore.findings.length} 个问题 · ${result.explore.bugs.length} 个 bug 单（可复现 ${reproducible}）`,
    );
    const cost = result.explore.plannerCostUsd === undefined
      ? '未配置单价'
      : `$${result.explore.plannerCostUsd.toFixed(6)}`;
    lines.push(
      `探索决策：${result.explore.plannerCalls} 次调用（错误 ${result.explore.plannerErrors}）· ${result.explore.plannerTokens} tokens · 成本 ${cost}`,
    );
    const strategy = result.explore.strategy;
    const strategyUpdate = strategy?.profileUpdate;
    if (strategy && (strategy.enabled || strategyUpdate?.status === 'error')) {
      const strategyStatus = {
        applied: '已应用',
        disabled: '未启用',
        no_sources: '无其它项目档案',
        no_hints: '档案不足以生成提示',
      }[strategy.status];
      const updateText = strategyUpdate
        ? {
          written: `档案已更新（${strategyUpdate.runs ?? 0} 次运行 / ${strategyUpdate.steps ?? 0} 步）`,
          skipped: '档案未更新',
          error: `档案更新失败（${strategyUpdate.reason ?? '未知原因'}）`,
        }[strategyUpdate.status]
        : '';
      lines.push(
        `策略迁移：${strategyStatus} · 来源 ${strategy.sources.length} · 提示 ${strategy.hints.length}${strategyUpdate?.path ? ` · ${updateText} · ${strategyUpdate.path}` : ''}`,
      );
      for (const warning of strategy.warnings.slice(0, 2)) {
        lines.push(`策略提示：${warning}`);
      }
    }
    if (result.explore.chaos) {
      const chaos = result.explore.chaos;
      const chaosStatus = {
        ran: '完成',
        budget_exhausted: '预算耗尽',
        skipped: '跳过',
        refused: '拒绝执行',
        error: '执行异常',
      }[chaos.status];
      const costText = chaos.costUsd === undefined ? '未配置单价' : `$${chaos.costUsd.toFixed(6)}`;
      lines.push(
        `混沌：${chaosStatus} · ${chaos.experiments.length} 个实验 · ${chaos.findings} 个发现 · 组合动作 ${chaos.composer ? '开' : '关'} · 假设 ${chaos.hypotheses}（错误 ${chaos.hypothesisErrors}）· ${chaos.tokens} tokens · 成本 ${costText}`,
      );
      lines.push(`混沌产物：${path.join(runDir, 'explore', 'chaos-traces.json')}`);
    }
    lines.push(`探索产物：${path.join(runDir, 'explore')} · bug 单：${path.join(runDir, 'bugs')}`);
    const history = result.bugHistory;
    if (history && history.status !== 'skipped') {
      if (history.status === 'error') {
        lines.push(`Bug 历史：写入失败（${history.reason ?? '未知原因'}），本次结论已阻断`);
      } else {
        lines.push(
          `Bug 历史：追踪 ${history.tracked} 个（开放 ${history.open}）· 新增 ${history.newBugs} / 复发 ${history.recurringBugs} / 未再出现 ${history.notSeenBugs} · 索引 ${history.path}`,
        );
        for (const item of history.notSeen.slice(0, 3)) {
          lines.push(`未再出现：${item.title.slice(0, 40)}（上次 ${item.lastSeenRun}，连续 ${item.missedRuns} 次）`);
        }
        if (history.notSeen.length > 3) {
          lines.push(`未再出现：… 其余 ${history.notSeen.length - 3} 个见报告`);
        }
        if (history.warning) lines.push(`Bug 历史提示：${history.warning}`);
      }
    }
  }
  const causal = result.causal;
  if (causal) {
    const causalStatus = {
      ran: '完成',
      error: '生成异常',
      disabled: '未启用',
      no_evidence: '无可用证据',
    }[causal.status];
    const cost = causal.costUsd === undefined ? '未配置单价' : `$${causal.costUsd.toFixed(6)}`;
    lines.push(
      `因果假设：${causalStatus} · 证据 ${causal.evidence.length} 条 · 假设 ${causal.hypotheses.length} 条（有据 ${result.summary.causalSupported} / 待验证 ${result.summary.causalUnverified} / 拒绝 ${causal.rejected.length}）· 接缝 ${result.summary.causalSeamTypes} 类 · 调用 ${causal.calls}（错误 ${causal.errors}）· ${causal.totalTokens} tokens · 成本 ${cost}`,
    );
    for (const item of causal.hypotheses.filter((hypothesis) => hypothesis.status === 'supported').slice(0, 3)) {
      lines.push(`有据假设：${item.title}（${item.seam}：${item.evidence.join(' / ')}）`);
    }
    if (causal.status === 'error' || causal.status === 'no_evidence') {
      lines.push(`因果提示：${causal.reason ?? '无可用证据'}`);
    }
    if (result.artifacts.causalJson) {
      lines.push(`因果产物：${path.join(runDir, result.artifacts.causalJson)}`);
    }
  }
  if (result.vision.enabled || result.summary.visionChecks > 0) {
    const cost = result.vision.costUsd === undefined ? '未配置单价' : `$${result.vision.costUsd.toFixed(6)}`;
    lines.push(
      `视觉：${result.summary.visionChecks} 项检查（通过 ${result.vision.passed} / 失败 ${result.vision.failed} / 未知 ${result.vision.unknown} / 冲突 ${result.vision.conflicts}）· 调用 ${result.vision.providerCalls}（缓存 ${result.vision.cachedCalls} / 错误 ${result.vision.providerErrors}）· 成本 ${cost}`,
    );
  }
  if (result.summary.criticScenes > 0 || result.scenes.some((scene) => scene.critic?.enabled)) {
    const criticOutputs = result.scenes.flatMap((scene) => scene.critic?.outputs ?? []);
    const criticCosts = criticOutputs
      .map((output) => output.costUsd)
      .filter((value): value is number => typeof value === 'number');
    const cost = criticCosts.length > 0
      ? `$${criticCosts.reduce((sum, value) => sum + value, 0).toFixed(6)}`
      : '未配置单价';
    lines.push(
      `界面评审：${result.summary.criticScenes} 个场景 · 问题 ${result.summary.criticIssues} 项（高 ${result.summary.criticHighIssues}）· 评分冲突 ${result.summary.criticConflicts} · 调用 ${criticOutputs.length}（缓存 ${criticOutputs.filter((output) => output.cached).length}）· 成本 ${cost} · 最高只进需复核`,
    );
    if (result.artifacts.criticJson) {
      lines.push(`界面评审产物：${path.join(runDir, result.artifacts.criticJson)}`);
    }
  }
  if (result.summary.probeChecks > 0 || result.summary.probeScenes > 0) {
    lines.push(
      `引擎探针：${result.summary.probeChecks} 个检查（失败 ${result.summary.probeFailures}）· ${result.summary.probeScenes} 个场景采样成功`,
    );
    const engineProbes = result.scenes
      .flatMap((scene) => scene.probes ?? [])
      .filter((probe) => probe.status === 'sampled' && probe.engine);
    if (engineProbes.length > 0) {
      const verified = engineProbes.filter((probe) => probe.engine?.bridge === 'verified').length;
      const warningCount = engineProbes.reduce((sum, probe) => sum + (probe.engine?.warnings.length ?? 0), 0);
      lines.push(
        `引擎探针桥：${verified}/${engineProbes.length} 已验证${warningCount > 0 ? ` · 桥提示 ${warningCount} 条` : ''}`,
      );
    }
  }
  if (result.scenes.some((scene) => scene.traversals)) {
    const coverage = result.summary.traversalCoverage;
    const traversalItems = result.scenes.flatMap((scene) => scene.traversals ?? []);
    const traversalLabel = traversalItems.length > 0 && traversalItems.every((item) => item.dimension === '3d')
      ? '3D 游历'
      : '2D 游历';
    lines.push(
      `${traversalLabel}：${result.summary.traversalSteps} 步 · 问题 ${result.summary.traversalFindings} 个${coverage === undefined ? '' : ` · 平均覆盖 ${(coverage * 100).toFixed(1)}%`} · 高严重度直接阻断`,
    );
    for (const traversal of result.artifacts.traversals ?? []) {
      lines.push(`游历产物：${path.join(runDir, traversal)}`);
    }
  }
  if (result.summary.traversalVlmDecisions > 0) {
    const cost = result.summary.traversalVlmCostUsd === undefined
      ? '未计价'
      : `$${result.summary.traversalVlmCostUsd.toFixed(4)}`;
    lines.push(
      `VLM 游历：${result.summary.traversalVlmDecisions} 次决策 · 模型调用 ${result.summary.traversalVlmCalls}（失败 ${result.summary.traversalVlmErrors}）· 成本 ${cost}`,
    );
  }
  for (const probe of result.artifacts.probes ?? []) {
    lines.push(`探针产物：${path.join(runDir, probe)}`);
  }
  for (const request of result.artifacts.requests ?? []) {
    lines.push(`请求产物：${path.join(runDir, request)}`);
  }
  for (const exec of result.artifacts.executions ?? []) {
    lines.push(`执行产物：${path.join(runDir, exec)}`);
  }
  for (const report of result.artifacts.libraryReports ?? []) {
    lines.push(`库报告：${path.join(runDir, report)}`);
  }
  for (const load of result.artifacts.perfLoads ?? []) {
    lines.push(`压测产物：${path.join(runDir, load)}`);
  }
  for (const embedded of result.artifacts.embedded ?? []) {
    lines.push(`嵌入式产物：${path.join(runDir, embedded)}`);
  }
  if (result.adapterDiff) {
    const diff = result.adapterDiff;
    lines.push(
      `适配器差异：${diff.summary.total} 项 · 有变化 ${diff.summary.changed} · 新增 ${diff.summary.added} · 移除 ${diff.summary.removed} · 无参考 ${diff.summary.noReference} · 读取失败 ${diff.summary.errors} · 不改判`,
    );
    lines.push(`适配器差异参考：${diff.reference.runId ?? '无'}`);
    if (result.artifacts.adapterDiffJson) {
      lines.push(`适配器差异产物：${path.join(runDir, result.artifacts.adapterDiffJson)}`);
    }
  }
  if (result.artifacts.jointJson) {
    lines.push(`联合场景产物：${path.join(runDir, result.artifacts.jointJson)}`);
  }
  const hasTemporal = result.scenes.some((scene) => scene.temporal);
  const hasTimeline = result.scenes.some((scene) => scene.visualTimeline);
  const recordingErrors = result.scenes.filter((scene) => scene.recording?.status === 'error').length
    + (result.explore?.recording?.status === 'error' ? 1 : 0);
  const exploreRecording = result.explore?.recording?.status === 'recorded' ? 1 : 0;
  const hasProbeSeries = result.scenes.some((scene) => scene.probeSeries);
  const hasReplay = result.scenes.some((scene) => scene.replayConsistency);
  const hasScripted = result.scenes.some((scene) => scene.scriptedCheck);
  if (result.summary.recordedScenes > 0 || exploreRecording > 0 || recordingErrors > 0 || hasTemporal || hasTimeline || hasProbeSeries || hasReplay || hasScripted) {
    const videos = result.summary.recordedScenes + exploreRecording;
    lines.push(
      `录屏：${videos} 段 · 关键帧 ${result.summary.keyframes} 张${recordingErrors > 0 ? ` · 失败 ${recordingErrors}` : ''}`,
    );
    if (hasTemporal) {
      lines.push(
        `帧间：异常 ${result.summary.temporalAnomalies} 项（高 ${result.summary.temporalHighAnomalies}）· 最高只进需复核`,
      );
    }
    if (hasTimeline) {
      const timelineAnomalies = result.scenes.reduce(
        (sum, scene) => sum + (scene.visualTimeline?.anomalies.length ?? 0),
        0,
      );
      const timelineHigh = result.scenes.reduce(
        (sum, scene) => sum
          + (scene.visualTimeline?.anomalies.filter((item) => item.severity === 'high').length ?? 0),
        0,
      );
      lines.push(`视觉时序：异常 ${timelineAnomalies} 项（高 ${timelineHigh}）· 最高只进需复核`);
    }
    if (hasReplay) {
      const replayScenes = result.scenes.filter((scene) => scene.replayConsistency);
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
      const replayRuns = replayScenes.reduce(
        (sum, scene) => sum + (scene.replayConsistency?.runs.length ?? 0),
        0,
      );
      if (replayMismatches > 0) {
        lines.push(`重放一致性：不一致 ${replayMismatches} 帧（高 ${replayHigh}）· 最高只进需复核`);
      } else {
        lines.push(`重放一致性：${replayRuns} 次重放 · 未发现不一致`);
      }
    }
    if (hasScripted) {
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
      if (scriptedFailed > 0 || scriptedErrored > 0) {
        lines.push(
          `剧本断言：不符 ${scriptedFailed} 项${scriptedErrored > 0 ? ` · 无法判定 ${scriptedErrored}` : ''}（高 ${scriptedHigh}）· 最高只进需复核`,
        );
      } else {
        lines.push(`剧本断言：${scriptedScenes.length} 个场景 ${scriptedTotal} 项期望全部符合`);
      }
    }
    const seriesScenes = result.scenes.filter((scene) => scene.probeSeries);
    if (seriesScenes.length > 0) {
      const seriesAnomalies = seriesScenes.reduce(
        (sum, scene) => sum + (scene.probeSeries?.anomalies.length ?? 0),
        0,
      );
      const seriesHigh = seriesScenes.reduce(
        (sum, scene) => sum
          + (scene.probeSeries?.anomalies.filter((item) => item.severity === 'high').length ?? 0),
        0,
      );
      if (seriesAnomalies > 0) {
        lines.push(`探针序列：异常 ${seriesAnomalies} 项（高 ${seriesHigh}）· 最高只进需复核`);
      } else {
        const seriesSamples = seriesScenes.reduce(
          (sum, scene) => sum + (scene.probeSeries?.samples ?? 0),
          0,
        );
        lines.push(`探针序列：${seriesScenes.length} 个场景 ${seriesSamples} 次采样 · 未发现参数抖动`);
      }
    }
    for (const video of result.artifacts.videos ?? []) {
      lines.push(`录屏产物：${path.join(runDir, video)}`);
    }
  }
  const driftScenes = result.scenes.filter((scene) => scene.baseline.drift && scene.baseline.drift.status !== 'ok');
  if (driftScenes.length > 0) {
    const alerts = driftScenes.filter((scene) => scene.baseline.drift?.status === 'alert').length;
    lines.push(
      `基线治理：${driftScenes.length} 个场景差异接近阈值${alerts > 0 ? `（其中 ${alerts} 个告警）` : ''} · ${driftScenes.map((scene) => `${scene.name}（连续 ${scene.baseline.drift?.consecutive ?? 0} 次）`).join('、')} · 建议核对后重新批准`,
    );
  }
  const coverageConfigured = result.coverage.requiredScenes.length > 0
    || result.coverage.requiredCheckTypes.length > 0
    || result.coverage.requiredStates.length > 0;
  const riskConfigured = Object.values(result.risk.limits).some((value) => value !== undefined);
  lines.push(
    `覆盖率门禁：${coverageConfigured ? (result.coverage.passed ? '通过' : '未通过') : '未配置（仅记录）'}`
    + ` · 风险预算：${riskConfigured ? (result.risk.passed ? '未超限' : '熔断') : '未配置上限（仅统计）'}`,
  );

  if (result.reasons.length > 0) {
    lines.push('结论原因：');
    for (const reason of result.reasons.slice(0, 6)) lines.push(`- ${reason}`);
    if (result.reasons.length > 6) lines.push(`- … 其余 ${result.reasons.length - 6} 条见报告`);
  }

  lines.push(`报告：${path.join(runDir, 'report.html')}`);
  lines.push(`摘要：${path.join(runDir, 'report.md')}`);
  lines.push(`数据：${path.join(runDir, 'result.json')}`);
  lines.push('');
  return lines.join('\n');
}
