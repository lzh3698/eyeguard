// HTML 报告文档骨架与场景/复核编排。拆分自 report/html.ts，输出必须逐字节稳定（见 test/report-golden.test.ts）。
import type {
  RunResult,
  SceneResult,
} from '../../../types.js';
import { ADAPTER_MATURITY_LABELS } from '../../../adapters/maturity.js';
import { escapeHtml, formatPercent, truncate, verdictLabel } from '../../../util.js';
import { formatCost, verdictClass } from './common.js';
import { renderGallery, renderCapture, renderChecks, renderActions, renderAdapterEvidence, renderVision, renderCritic, renderRecordingAndTemporal, renderProbesAndTraversals } from './scene.js';
import { renderReviewExceptions, renderSpec, renderConsensus, renderSecurity, renderGates, renderAdapterDiffSection, renderJointSection } from './run.js';
import { renderExplore, renderCausal } from './explore.js';

export function renderScene(scene: SceneResult, isVisual: boolean, projectType: string): string {
  const reasons = scene.reasons.length > 0
    ? `<ul class="reasons">${scene.reasons.map((reason) => `<li>${escapeHtml(reason)}</li>`).join('')}</ul>`
    : '';
  const jointTag = scene.jointScenario
    ? `<p class="muted"><span class="chip note">联合 ${escapeHtml(scene.jointScenario)} / ${escapeHtml(scene.jointChannel ?? '-')}</span></p>`
    : '';
  const probeSectionTitle = projectType === 'game3d'
    ? (scene.traversals?.some((item) => item.dimension === '3d') ? '引擎探针与 3D 游历' : '引擎探针')
    : '引擎探针与 2D 游历';
  const baselineText = scene.baseline.status === 'not_applicable'
    ? '不适用'
    : scene.baseline.approvedAt
      ? `已批准 · ${escapeHtml(scene.baseline.approvedAt)}${scene.baseline.approvedBy ? ` · ${escapeHtml(scene.baseline.approvedBy)}` : ''}`
      : escapeHtml(scene.baseline.status);
  const diffText = scene.diff.status === 'not_applicable'
    ? '不适用'
    : scene.diff.status === 'compared'
      ? `${formatPercent(scene.diff.ratio)} <span class="muted">/ 阈值 ${formatPercent(scene.diff.threshold)}</span>`
      : escapeHtml(scene.diff.message ?? scene.diff.status);
  const driftNote = scene.baseline.drift && scene.baseline.drift.status !== 'ok'
    ? `<p class="muted">${scene.baseline.drift.status === 'alert' ? '基线漂移告警' : '基线漂移提示'}：最近连续 ${scene.baseline.drift.consecutive} 次差异接近阈值（${scene.baseline.drift.ratios.map((ratio) => formatPercent(ratio)).join('、')}，阈值 ${formatPercent(scene.baseline.drift.threshold)}），建议治理基线。</p>`
    : '';

  return `
  <article class="scene ${verdictClass(scene.verdict)}">
    <header class="scene-head">
      <div>
        <h2>${escapeHtml(scene.name)}</h2>
        <p class="muted">${escapeHtml(scene.startedAt)} · ${scene.durationMs}ms${scene.error ? ` · ${escapeHtml(truncate(scene.error, 200))}` : ''}</p>
        ${jointTag}
      </div>
      <span class="badge ${verdictClass(scene.verdict)}">${verdictLabel(scene.verdict)}</span>
    </header>
    ${reasons}
    <div class="facts">
      <div><span class="label">基线</span><span>${baselineText}</span></div>
      <div><span class="label">像素差异</span><span>${diffText}</span></div>
      <div><span class="label">检查项</span><span>${scene.checks.length} 项</span></div>
    </div>
    ${driftNote}
    <h3>检查项</h3>
    ${renderChecks(scene)}
    ${isVisual ? `<h3>视觉交叉投票</h3>${renderVision(scene)}` : ''}
    ${scene.critic ? `<h3>布局与美观评审</h3>${renderCritic(scene)}` : ''}
    ${scene.recording || scene.temporal || scene.visualTimeline || scene.probeSeries || scene.replayConsistency || scene.scriptedCheck ? `<h3>录屏与帧间检查</h3>${renderRecordingAndTemporal(scene)}` : ''}
    ${scene.probes || scene.traversals ? `<h3>${probeSectionTitle}</h3>${renderProbesAndTraversals(scene)}` : ''}
    <h3>采集</h3>
    ${renderCapture(scene)}
    ${isVisual ? `<h3>三图对比</h3>${renderGallery(scene)}` : renderAdapterEvidence(scene)}
    <details class="actions-wrap">
      <summary>动作序列（${scene.actions.length} 步）</summary>
      ${renderActions(scene)}
    </details>
  </article>`;
}

export function renderReview(result: RunResult): string {
  const review = result.review;
  if (!review || review.unitCount === 0) return '';
  const rows = review.clusters.map((cluster) => `
    <tr>
      <td>${escapeHtml(cluster.label)}<div class="muted">${escapeHtml(cluster.code)} · ${escapeHtml(cluster.category)}</div></td>
      <td>${cluster.units.length}</td>
      <td>${cluster.hits}</td>
      <td>${cluster.deterministicizable ? '是' : '否'}</td>
      <td>${cluster.evidence.slice(0, 3).map((item) => `<code>${escapeHtml(item)}</code>`).join('<br>') || '-'}${cluster.evidence.length > 3 ? `<div class="muted">共 ${cluster.evidence.length} 条</div>` : ''}</td>
    </tr>`).join('');
  const table = review.clusters.length > 0
    ? `<table><thead><tr><th>原因</th><th>涉及单元</th><th>命中</th><th>可自动化</th><th>证据（前 3）</th></tr></thead><tbody>${rows}</tbody></table>`
    : '<p class="muted">本次没有需要人工复核的单元。</p>';
  const suggestions = review.clusters
    .filter((cluster) => cluster.suggestion)
    .map((cluster) => `<li><strong>${escapeHtml(cluster.label)}</strong>：${escapeHtml(cluster.suggestion ?? '')}</li>`)
    .join('');
  const unmatched = review.unmatchedHits > 0
    ? `<p class="muted">未归因原因 ${review.unmatchedHits} 条（需扩展归因规则，不得静默丢弃）：${review.unmatchedSamples.map((sample) => escapeHtml(sample)).join('；')}</p>`
    : '';
  return `<section class="reasons-panel"><h2>人工复核归因</h2>
    <p>复核率：${review.needsReview}/${review.unitCount} 个单元（${formatPercent(review.reviewRate)}）· 阻断 ${review.blocked} · 通过 ${review.passed}</p>
    ${table}
    ${suggestions ? `<h3>可自动化建议</h3><ul class="reasons">${suggestions}</ul>` : ''}
    ${unmatched}
    <p class="muted">边界：${escapeHtml(review.boundary)}</p>
  </section>`;
}

export function renderHtml(result: RunResult): string {
  const isVisual = result.type === 'web'
    || result.type === 'game2d'
    || result.type === 'game3d'
    || result.type === 'desktop';
  const reasons = result.reasons.length > 0
    ? `<section class="reasons-panel"><h2>${result.verdict === 'pass' ? '说明' : '结论原因'}</h2><ul class="reasons">${result.reasons.map((reason) => `<li>${escapeHtml(reason)}</li>`).join('')}</ul></section>`
    : '';
  const stats: Array<{ label: string; value: string; hint?: string }> = [
    { label: '场景', value: `${result.summary.passed} / ${result.summary.needsReview} / ${result.summary.blocked}`, hint: '通过 / 需复核 / 阻断' },
    { label: '确定性失败', value: String(result.summary.deterministicFailures) },
    { label: '未编译 / unknown', value: `${result.summary.uncompiled} / ${result.summary.unknown}` },
    { label: '待人工主观项', value: String(result.summary.manualChecks) },
  ];
  if (result.review && result.review.unitCount > 0) {
    stats.push({
      label: '人工复核率',
      value: formatPercent(result.review.reviewRate),
      hint: `${result.review.needsReview}/${result.review.unitCount} 个单元${result.review.clusters[0] ? ` · Top：${result.review.clusters[0].label}` : ''}`,
    });
  }
  if (isVisual) {
    stats.splice(2, 0,
      { label: '控制台错误', value: String(result.summary.consoleErrors) },
      { label: '网络失败', value: String(result.summary.networkFailures) },
      { label: '差异超阈值', value: String(result.summary.diffExceeded) },
      { label: '视觉检查', value: `${result.vision.passed} / ${result.vision.failed} / ${result.vision.unknown}`, hint: '通过 / 失败 / 未知' },
      { label: '视觉冲突', value: String(result.vision.conflicts) },
      { label: '视觉成本', value: formatCost(result.vision.costUsd) },
    );
  } else {
    stats.splice(2, 0,
      { label: '协议 / 指标检查', value: `${result.summary.protocolChecks} / ${result.summary.metricChecks}`, hint: `失败 ${result.summary.protocolFailures} / ${result.summary.metricFailures}` },
      { label: 'API 请求', value: String(result.summary.apiRequests), hint: `失败 ${result.summary.apiRequestFailures}` },
      { label: 'CLI 执行', value: String(result.summary.cliExecs), hint: `失败 ${result.summary.cliFailures}` },
      { label: '库运行', value: String(result.summary.libraryRuns), hint: `失败 ${result.summary.libraryFailures}` },
      { label: '性能压测', value: String(result.summary.perfLoads), hint: `失败请求 ${result.summary.perfErrors}` },
      { label: '嵌入式帧', value: String(result.summary.embeddedFrames), hint: `失败 ${result.summary.embeddedFailures}` },
    );
    if (result.summary.embeddedHilActions > 0) {
      stats.push({
        label: 'HIL 控制',
        value: String(result.summary.embeddedHilActions),
        hint: `失败 ${result.summary.embeddedHilFailures}`,
      });
    }
  }
  if (result.summary.criticScenes > 0 || result.scenes.some((scene) => scene.critic?.enabled)) {
    stats.push(
      { label: '界面评审场景', value: String(result.summary.criticScenes) },
      { label: '界面评审问题', value: `${result.summary.criticIssues}（高 ${result.summary.criticHighIssues}）`, hint: '最高只进需复核' },
      { label: '评分冲突', value: String(result.summary.criticConflicts) },
    );
  }
  if (result.security) {
    stats.push(
      { label: '安全发现', value: String(result.security.summary.open), hint: `已接受 ${result.security.summary.accepted} · 误报 ${result.security.summary.falsePositive}` },
      { label: '安全扫描错误', value: String(result.security.summary.scannerErrors), hint: `门禁 ${result.security.verdictImpact}` },
    );
  }
  const recordingErrors = result.scenes.filter((scene) => scene.recording?.status === 'error').length
    + (result.explore?.recording?.status === 'error' ? 1 : 0);
  const exploreRecording = result.explore?.recording?.status === 'recorded' ? 1 : 0;
  const hasTemporal = result.scenes.some((scene) => scene.temporal);
  if (result.summary.recordedScenes > 0 || recordingErrors > 0 || exploreRecording > 0) {
    stats.push(
      { label: '录屏', value: `${result.summary.recordedScenes + exploreRecording} 段`, hint: recordingErrors > 0 ? `失败 ${recordingErrors}` : 'WebM' },
      { label: '关键帧', value: `${result.summary.keyframes} 张`, hint: 'ffmpeg 抽帧' },
    );
  }
  if (hasTemporal) {
    stats.push({
      label: '帧间异常',
      value: `${result.summary.temporalAnomalies}（高 ${result.summary.temporalHighAnomalies}）`,
      hint: '最高只进需复核',
    });
  }
  if (result.scenes.some((scene) => scene.visualTimeline)) {
    const timelineAnomalies = result.scenes.reduce(
      (sum, scene) => sum + (scene.visualTimeline?.anomalies.length ?? 0),
      0,
    );
    const timelineHigh = result.scenes.reduce(
      (sum, scene) => sum
        + (scene.visualTimeline?.anomalies.filter((item) => item.severity === 'high').length ?? 0),
      0,
    );
    stats.push({
      label: '视觉时序异常',
      value: `${timelineAnomalies}（高 ${timelineHigh}）`,
      hint: '最高只进需复核',
    });
  }
  if (result.scenes.some((scene) => scene.probeSeries)) {
    const seriesAnomalies = result.scenes.reduce(
      (sum, scene) => sum + (scene.probeSeries?.anomalies.length ?? 0),
      0,
    );
    const seriesHigh = result.scenes.reduce(
      (sum, scene) => sum
        + (scene.probeSeries?.anomalies.filter((item) => item.severity === 'high').length ?? 0),
      0,
    );
    stats.push({
      label: '探针序列异常',
      value: `${seriesAnomalies}（高 ${seriesHigh}）`,
      hint: '最高只进需复核',
    });
  }
  if (result.scenes.some((scene) => scene.replayConsistency)) {
    const replayMismatches = result.scenes.reduce(
      (sum, scene) => sum + (scene.replayConsistency?.comparisons.reduce(
        (acc, item) => acc + item.mismatchedFrames,
        0,
      ) ?? 0),
      0,
    );
    const replayHigh = result.scenes.reduce(
      (sum, scene) => sum
        + (scene.replayConsistency?.anomalies.filter((item) => item.severity === 'high').length ?? 0),
      0,
    );
    stats.push({
      label: '重放不一致',
      value: `${replayMismatches} 帧（高 ${replayHigh}）`,
      hint: '最高只进需复核',
    });
  }
  if (result.scenes.some((scene) => scene.scriptedCheck)) {
    const scriptedTotal = result.scenes.reduce(
      (sum, scene) => sum + (scene.scriptedCheck?.expectations.length ?? 0),
      0,
    );
    const scriptedFailed = result.scenes.reduce(
      (sum, scene) => sum + (scene.scriptedCheck?.failed ?? 0),
      0,
    );
    const scriptedHigh = result.scenes.reduce(
      (sum, scene) => sum
        + (scene.scriptedCheck?.anomalies.filter((item) => item.severity === 'high').length ?? 0),
      0,
    );
    stats.push({
      label: '剧本断言不符',
      value: `${scriptedFailed} / ${scriptedTotal} 项`,
      hint: `高 ${scriptedHigh} · 最高只进需复核`,
    });
  }
  if (result.summary.probeChecks > 0 || result.summary.probeScenes > 0) {
    stats.push({
      label: '引擎探针',
      value: `${result.summary.probeChecks}（失败 ${result.summary.probeFailures}）`,
      hint: `${result.summary.probeScenes} 个场景采样`,
    });
  }
  if (result.scenes.some((scene) => scene.traversals)) {
    stats.push(
      { label: result.type === 'game3d' ? '3D 游历步数' : '2D 游历步数', value: String(result.summary.traversalSteps) },
      {
        label: '游历问题',
        value: `${result.summary.traversalFindings}${result.summary.traversalCoverage === undefined ? '' : ` · 覆盖 ${formatPercent(result.summary.traversalCoverage)}`}`,
        hint: '高严重度直接阻断',
      },
    );
  }
  if (result.summary.traversalVlmDecisions > 0) {
    stats.push({
      label: 'VLM 游历决策',
      value: `${result.summary.traversalVlmDecisions} 次 · 调用 ${result.summary.traversalVlmCalls}`,
      hint: `${result.summary.traversalVlmErrors} 次失败${result.summary.traversalVlmCostUsd === undefined ? '' : ` · 成本 ${formatCost(result.summary.traversalVlmCostUsd)}`}`,
    });
  }
  if (result.summary.perfBaselineMissing > 0 || result.summary.perfBaselineRegressions > 0) {
    stats.push({
      label: '性能基线',
      value: `${result.summary.perfBaselineMissing} 缺 / ${result.summary.perfBaselineRegressions} 回退`,
      hint: '需人工确认基线',
    });
  }
  if (result.adapterDiff) {
    stats.push({
      label: '适配器差异',
      value: `${result.adapterDiff.summary.changed} 变 / ${result.adapterDiff.summary.added} 增 / ${result.adapterDiff.summary.removed} 减`,
      hint: `无参考 ${result.adapterDiff.summary.noReference} · 不改判`,
    });
  }
  if (result.cost?.totalUsd !== undefined) {
    stats.push({
      label: '模型成本合计',
      value: formatCost(result.cost.totalUsd),
      hint: [
        (result.cost.unpricedCalls ?? 0) > 0 ? `${(result.cost.unpricedCalls ?? 0)} 次未计价（未计入合计）` : '',
        result.cost.limitUsd !== undefined
          ? `预算 ${formatCost(result.cost.limitUsd)}${result.cost.exceeded ? ' · 已超限' : ''}`
          : '',
      ].filter((item) => item.length > 0).join(' · ') || undefined,
    });
  } else if (result.cost?.limitUsd !== undefined) {
    stats.push({
      label: '模型成本合计',
      value: '未配置单价',
      hint: `${(result.cost.unpricedCalls ?? 0)} 次调用未计价 · 预算 ${formatCost(result.cost.limitUsd)} 无法核对`,
    });
  } else if (result.cost && (result.cost.unpricedCalls ?? 0) > 0) {
    stats.push({
      label: '模型成本合计',
      value: '未配置单价',
      hint: `${(result.cost.unpricedCalls ?? 0)} 次模型调用未计价，未计入合计`,
    });
  }
  if (result.explore) {
    stats.push(
      { label: '探索步数', value: `${result.explore.usage.steps} / ${result.explore.budget.maxSteps}`, hint: '已用 / 预算' },
      { label: '探索状态 / 迁移', value: `${result.explore.states.length} / ${result.explore.edges.length}` },
      { label: '探索 Bug', value: `${result.explore.bugs.length}（可复现 ${result.explore.bugs.filter((bug) => bug.reproducible).length}）` },
      { label: '自主发现', value: String(result.explore.findings.length) },
    );
    if (result.bugHistory && result.bugHistory.status !== 'skipped') {
      stats.push({
        label: 'Bug 历史',
        value: result.bugHistory.status === 'error'
          ? '写入失败'
          : `${result.bugHistory.tracked} 追踪 · ${result.bugHistory.newBugs} 新增 / ${result.bugHistory.recurringBugs} 复发`,
        hint: result.bugHistory.status === 'error'
          ? '本次结论已阻断'
          : `未再出现 ${result.bugHistory.notSeenBugs}（不等于已修复）`,
      });
    }
    if (result.explore.chaos) {
      stats.push({
        label: '混沌实验 / 发现',
        value: `${result.summary.chaosExperiments} / ${result.summary.chaosFindings}`,
        hint: '混沌发现最高需复核',
      });
    }
  }
  if (result.causal) {
    stats.push({
      label: '因果假设',
      value: `${result.summary.causalSupported} 有据 / ${result.summary.causalUnverified} 待验证`,
      hint: `${result.summary.causalSeamTypes} 类接缝 · 拒绝 ${result.summary.causalRejected}`,
    });
  }
  if (result.joint) {
    const jointChecks = result.joint.scenarios.reduce(
      (sum, scenario) => sum + scenario.checks.length,
      0,
    );
    const jointFailures = result.joint.scenarios.reduce(
      (sum, scenario) => sum + scenario.checks.filter((check) => check.status === 'fail').length,
      0,
    );
    stats.push({
      label: '联合场景',
      value: String(result.joint.scenarios.length),
      hint: `通道 ${result.summary.jointChannels ?? 0} · 检查失败 ${jointFailures}/${jointChecks}`,
    });
    stats.push({
      label: '联合变量',
      value: String(result.joint.extracted),
      hint: `提取失败 ${result.joint.extractionFailures}`,
    });
  }
  const statCards = stats.map((stat) => `
    <div class="stat">
      <div class="stat-value">${escapeHtml(stat.value)}</div>
      <div class="stat-label">${escapeHtml(stat.label)}</div>
      ${stat.hint ? `<div class="stat-hint">${escapeHtml(stat.hint)}</div>` : ''}
    </div>`).join('');

  const sceneHtml = result.scenes.length > 0
    ? result.scenes.map((scene) => {
      const sceneType = scene.jointChannelType ?? result.type;
      const sceneIsVisual = sceneType === 'web'
        || sceneType === 'game2d'
        || sceneType === 'game3d'
        || sceneType === 'desktop';
      return renderScene(scene, sceneIsVisual, sceneType);
    }).join('')
    : result.explore
      ? ''
      : '<section class="scene"><p class="muted">本次运行没有完成任何场景。</p></section>';

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>火眼验收报告 · ${escapeHtml(result.project)} · ${escapeHtml(result.verdictLabel)}</title>
<style>
:root{
  --bg:#f5f6f7;--card:#ffffff;--ink:#1f2933;--muted:#6b7280;--line:#e4e7eb;
  --accent:#0f766e;--pass:#047857;--pass-bg:#ecfdf5;--review:#a16207;--review-bg:#fffbeb;
  --blocked:#b91c1c;--blocked-bg:#fef2f2;--chip:#f3f4f6;
}
*{box-sizing:border-box}
html,body{margin:0;padding:0}
body{background:var(--bg);color:var(--ink);font:15px/1.65 system-ui,-apple-system,"Segoe UI","Microsoft YaHei",sans-serif}
a{color:var(--accent)}
.wrap{max-width:1120px;margin:0 auto;padding:0 24px}
.top{background:var(--card);border-bottom:1px solid var(--line)}
.top .wrap{display:flex;justify-content:space-between;align-items:center;height:62px;gap:16px}
.brand{font-weight:700;font-size:18px;letter-spacing:.02em}
.brand span{color:var(--muted);font-weight:500;font-size:13px;margin-left:8px}
.run{font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:12px;color:var(--muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
main{padding-bottom:56px}
.hero{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:28px 30px;margin:28px 0 20px}
.hero.pass{border-left:5px solid var(--pass)}
.hero.review{border-left:5px solid var(--review)}
.hero.blocked{border-left:5px solid var(--blocked)}
.kicker{font-size:12px;letter-spacing:.16em;text-transform:uppercase;color:var(--muted)}
.hero h1{margin:6px 0 10px;font-size:28px;letter-spacing:-.01em}
.verdict{display:inline-block;font-weight:700;font-size:15px;padding:4px 12px;border-radius:999px;margin-bottom:12px}
.verdict.pass{color:var(--pass);background:var(--pass-bg)}
.verdict.review{color:var(--review);background:var(--review-bg)}
.verdict.blocked{color:var(--blocked);background:var(--blocked-bg)}
.meta{color:var(--muted);font-size:13px;margin:0}
.meta code{font-family:ui-monospace,SFMono-Regular,Consolas,monospace;background:#f1f3f5;padding:1px 6px;border-radius:5px}
.stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:12px;margin-bottom:22px}
.stat{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:14px 16px}
.stat-value{font-size:22px;font-weight:700;letter-spacing:-.02em}
.stat-label{font-size:12px;color:var(--muted);margin-top:2px}
.stat-hint{font-size:11px;color:var(--muted);margin-top:2px}
.reasons-panel{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:18px 22px;margin-bottom:22px}
.reasons-panel h2{font-size:15px;margin:0 0 10px}
.gates{display:grid;grid-template-columns:repeat(auto-fit,minmax(320px,1fr));gap:14px;margin-bottom:22px}
.gate-card{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:16px 20px}
.gate-card h2{font-size:14px;margin:0 0 10px;display:flex;align-items:center;gap:8px}
.gate-list{margin:0;padding-left:18px;font-size:13px;color:var(--muted)}
.gate-list li{margin:4px 0;word-break:break-word}
.vision-table{margin-bottom:10px}
.vision-issues{margin:10px 0}
.critic-stats{grid-template-columns:repeat(auto-fit,minmax(120px,1fr));margin:12px 0}
.tag.vision{background:var(--review-bg);color:var(--review)}
.reasons{margin:0;padding-left:20px}
.reasons li{margin:6px 0}
.scene{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:22px 24px;margin-bottom:20px}
.scene.blocked{border-top:4px solid var(--blocked)}
.scene.review{border-top:4px solid var(--review)}
.scene.pass{border-top:4px solid var(--pass)}
.scene-head{display:flex;justify-content:space-between;align-items:flex-start;gap:16px;margin-bottom:12px}
.scene-head h2{font-size:19px;margin:0}
.scene-head p{margin:2px 0 0;font-size:12px}
.badge{font-size:12px;font-weight:700;padding:4px 10px;border-radius:999px;white-space:nowrap}
.badge.pass{color:var(--pass);background:var(--pass-bg)}
.badge.review{color:var(--review);background:var(--review-bg)}
.badge.blocked{color:var(--blocked);background:var(--blocked-bg)}
.scene h3{font-size:13px;letter-spacing:.04em;text-transform:uppercase;color:var(--muted);margin:22px 0 10px}
.facts{display:grid;grid-template-columns:repeat(auto-fit,minmax(190px,1fr));gap:10px 24px;padding:12px 0;border-top:1px dashed var(--line);border-bottom:1px dashed var(--line)}
.facts>div{display:flex;gap:8px;font-size:13px}
.label{color:var(--muted);min-width:64px}
table.checks{width:100%;border-collapse:collapse;font-size:13px}
table.checks th{text-align:left;font-weight:600;color:var(--muted);font-size:12px;padding:8px 10px;border-bottom:1px solid var(--line);white-space:nowrap}
table.checks td{padding:9px 10px;border-bottom:1px solid var(--line);vertical-align:top}
table.checks tr:last-child td{border-bottom:0}
.detail{color:var(--muted);font-size:12px;margin-top:3px;word-break:break-word}
.mono{font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:12px}
.chip{display:inline-block;font-size:11px;font-weight:600;padding:2px 8px;border-radius:999px;background:var(--chip);white-space:nowrap}
.chip.ok{color:var(--pass);background:var(--pass-bg)}
.chip.bad{color:var(--blocked);background:var(--blocked-bg)}
.chip.warn{color:var(--review);background:var(--review-bg)}
.chip.note{color:#4338ca;background:#eef2ff}
.chip.muted{color:var(--muted)}
.capture .counts{display:flex;flex-wrap:wrap;gap:18px;font-size:13px;color:var(--muted);margin-bottom:8px}
.capture .counts b{color:var(--ink)}
.issues{margin:0;padding-left:18px;font-size:13px}
.issues li{margin:5px 0;word-break:break-word}
.tag{display:inline-block;font-size:10px;font-weight:700;letter-spacing:.04em;padding:1px 6px;border-radius:4px;margin-right:8px;background:var(--chip);color:var(--muted)}
.tag.console{background:var(--blocked-bg);color:var(--blocked)}
.tag.network{background:var(--review-bg);color:var(--review)}
.tag.note{background:#eef2ff;color:#4338ca}
.tag.fail{background:var(--blocked-bg);color:var(--blocked)}
.tag.warn{background:var(--review-bg);color:var(--review)}
.recording-video{display:block;width:100%;max-width:640px;margin:12px 0;border:1px solid var(--line);border-radius:10px;background:#111}
.gallery.keyframes{grid-template-columns:repeat(auto-fit,minmax(180px,1fr));margin-top:12px}
.frames-wrap{margin-top:14px;font-size:13px}
.frames-wrap summary{cursor:pointer;color:var(--muted)}
.frames-wrap .gallery{margin-top:10px;grid-template-columns:repeat(auto-fit,minmax(160px,1fr))}
.temporal-anomalies{margin-top:10px}
.loc{color:var(--muted);font-size:11px;margin-left:8px}
.gallery{display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:14px}
.gallery figure{margin:0;background:#fafbfc;border:1px solid var(--line);border-radius:10px;overflow:hidden}
.gallery img{display:block;width:100%;height:auto;background:#fff}
.gallery figcaption{font-size:12px;color:var(--muted);padding:7px 10px;border-top:1px solid var(--line)}
.gallery .placeholder{display:flex;align-items:center;justify-content:center;height:140px;color:var(--muted);font-size:12px;background:#f3f4f6}
.actions-wrap{margin-top:18px;font-size:13px}
.actions-wrap summary{cursor:pointer;color:var(--muted)}
.actions{margin:10px 0 0;padding-left:20px}
.actions li{margin:6px 0}
.actions li.failed{color:var(--blocked)}
.explore{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:22px 24px;margin-bottom:20px}
.explore-head{display:flex;justify-content:space-between;align-items:flex-start;gap:16px;margin-bottom:12px}
.explore-head h2{font-size:19px;margin:0;display:flex;align-items:center;gap:10px;flex-wrap:wrap}
.explore-head p{margin:4px 0 0;font-size:12px}
.explore h3{font-size:13px;letter-spacing:.04em;text-transform:uppercase;color:var(--muted);margin:22px 0 10px}
.explore-facts{display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:8px 24px;padding:12px 0;border-top:1px dashed var(--line);border-bottom:1px dashed var(--line);font-size:13px}
.explore-facts>div{display:flex;gap:8px;word-break:break-word}
.bugs{display:grid;gap:12px}
.bug{border:1px solid var(--line);border-radius:12px;padding:14px 16px;background:#fafbfc}
.bug.bad{border-left:4px solid var(--blocked)}
.bug.warn{border-left:4px solid var(--review)}
.bug.note{border-left:4px solid #4338ca}
.bug-head{display:flex;justify-content:space-between;align-items:center;gap:12px;font-size:14px}
.bug-desc{margin:6px 0;font-size:13px;word-break:break-word}
.bug-meta{display:flex;flex-wrap:wrap;gap:6px 18px;font-size:12px;color:var(--muted)}
.bug-shot img{display:block;max-width:320px;width:100%;height:auto;border:1px solid var(--line);border-radius:8px;margin-top:10px;background:#fff}
.ok-text{color:var(--pass)}
footer{border-top:1px solid var(--line);color:var(--muted);font-size:12px;padding:22px 0 40px}
footer p{margin:6px 0}
.muted{color:var(--muted)}
@media (max-width:640px){
  .wrap{padding:0 14px}
  .hero{padding:20px}
  .scene{padding:18px 16px}
  .scene-head{flex-direction:column}
  .explore{padding:18px 16px}
  .explore-head{flex-direction:column}
}
</style>
</head>
<body>
<header class="top">
  <div class="wrap">
    <div class="brand">火眼 <span>EyeGuard · 统一门禁内核 + 多适配器</span></div>
    <div class="run" title="${escapeHtml(result.runId)}">${escapeHtml(result.runId)}</div>
  </div>
</header>
<main class="wrap">
  <section class="hero ${verdictClass(result.verdict)}">
    <div class="kicker">${escapeHtml(result.adapter.name)} 适配器 · 判定可靠性 ${escapeHtml(result.adapter.reliability)}</div>
    <h1>${escapeHtml(result.project)}</h1>
    <div class="verdict ${verdictClass(result.verdict)}">${escapeHtml(result.verdictLabel)}</div>
    <p class="meta">
      ${escapeHtml(result.createdAt)} ·
      Node ${escapeHtml(result.environment.node)} · ${escapeHtml(result.environment.platform)} ·
      ${escapeHtml(result.environment.browser)} · ${result.environment.viewport[0]}x${result.environment.viewport[1]} ·
      配置快照 <code>${escapeHtml(result.artifacts.configSnapshot)}</code>
    </p>
    <p class="meta">
      人工介入点：${result.adapter.human_in_loop.map((point) => escapeHtml(point)).join('；') || '无'}
    </p>
    <p class="meta">成熟度：${escapeHtml(ADAPTER_MATURITY_LABELS[result.adapter.maturity] ?? result.adapter.maturity)}（${escapeHtml(result.adapter.maturity)}）</p>
    ${result.adapter.reliability_notes.map((note) => `<p class="meta">可靠性说明：${escapeHtml(note)}</p>`).join('')}
  </section>
  <section class="stats">${statCards}</section>
  ${renderSecurity(result)}
  ${renderConsensus(result)}
  ${renderSpec(result)}
  ${renderReviewExceptions(result)}
  ${renderGates(result)}
  ${reasons}
  ${renderReview(result)}
  ${renderExplore(result)}
  ${renderCausal(result)}
  ${renderAdapterDiffSection(result)}
  ${renderJointSection(result)}
  ${sceneHtml}
</main>
<footer>
  <div class="wrap">
    <p>适配器范围：统一门禁内核 + Web / API / CLI / 2D 游戏 / 3D 游戏 / 桌面 / 库 / 性能 / 嵌入式适配器。Web 与游戏走浏览器与视觉链路；API / CLI / 库 / 性能 / 嵌入式不启动浏览器，以协议、指标、请求与执行产物取证；桌面走 Windows UI Automation。视觉、控制台、截图类检查在不适用时标记为不适用。</p>
    <p>可发布 = 确定性/协议/指标检查全过 + Web 无控制台/网络错误 + 基线已批准且差异未超阈值 + 视觉一致通过 + 界面评审无中高严重度问题且评分不冲突 + 录屏成功且无帧间异常 + 引擎探针检查全过且 2D/3D 游历无异常 + 覆盖率达标 + 风险预算内 + 自主探索无确定性/不变式问题且未超预算。</p>
    <p>需复核 = 候选基线、差异超阈值、视觉冲突/unknown、界面评审低分或评分冲突、录屏失败、帧间异常、2D/3D 游历未完成、比对异常、自主发现、混沌发现、混沌/探索预算耗尽或执行异常、跨系统因果假设有据或生成异常；阻断 = 断言失败、协议/指标失败、请求/执行动作失败、控制台/网络错误、未编译检查项、视觉一致高严重度失败、2D/3D 游历卡地形/穿墙/出界/坠落/偏离网格/航点不可走、探索确定性/不变式问题、Bug 历史索引写入失败、覆盖率不达标、风险预算熔断、运行失败。</p>
    <p>Bug 历史中的「未再出现」只表示该次探索已完成且未复现，不等于已修复；EyeGuard 不会自动把历史 Bug 标记为已修复。</p>
    <p>跨系统因果假设由模型生成、经证据编号与接缝系统校验；「有据」只代表引用了失败证据，仍需人工确认因果链，EyeGuard 不自动归因。</p>
    <p>基线漂移提示只说明最近连续运行接近阈值：watch 级仅提示治理，连续次数达到 baseline.drift_alert_runs 的 alert 级会把场景升级为需复核；批准前可用 approve --dry-run 查看基线影响分析。</p>
    <p>跨项目策略迁移只注入聚合后的语义提示，不包含 selector、URL、截图、输入值或原始控件文本；提示不改变三态结论，selector 仍必须来自当前页面快照。</p>
    <p>视觉模型只做筛查，不参与主观审美终审；报告中的「人工」项需人工终审。</p>
    <p>安全审查按配置执行静态、供应链与有限动态测试；扫描通过不等于零漏洞。enforce 模式可因阻断级发现、扫描错误或必需扫描缺失而阻断，audit 模式至少进入需复核。</p>
  </div>
</footer>
</body>
</html>`;
}

