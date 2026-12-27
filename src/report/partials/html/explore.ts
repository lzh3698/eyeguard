// HTML 报告探索/混沌/因果区块。拆分自 report/html.ts，输出必须逐字节稳定（见 test/report-golden.test.ts）。
import type {
  ExplorerStepChange,
  RunResult,
} from '../../../types.js';
import path from 'node:path';
import { escapeHtml, truncate, verdictLabel } from '../../../util.js';
import { SEAM_LABELS, systemLabel } from '../../../causal/evidence.js';
import { formatCost, verdictClass, SEVERITY_LABEL, SEVERITY_CLASS } from './common.js';

export const SOURCE_LABEL: Record<string, string> = {
  autonomous: '自主发现',
  deterministic: '确定性',
  invariant: '不变式',
  chaos: '混沌发现',
};

export const CHAOS_STRATEGY_LABEL: Record<string, string> = {
  composer: '组合动作',
  mutation: '输入变异',
  chaos_mode: '混沌模式',
  seam_probe: '接缝探测',
  llm_hypothesis: 'LLM 假设',
};

export const CHAOS_STATUS_LABEL: Record<string, string> = {
  ran: '已完成',
  budget_exhausted: '预算耗尽',
  skipped: '跳过',
  refused: '拒绝执行',
  error: '执行异常',
};

export const STRATEGY_STATUS_LABEL: Record<string, string> = {
  applied: '已应用',
  disabled: '未启用',
  no_sources: '无其它项目档案',
  no_hints: '档案不足以生成提示',
};

export const STRATEGY_HINT_LABEL: Record<string, string> = {
  dead: '死控件提醒',
  failure: '失败提醒',
  success: '成功经验',
  input: '表单组合',
  sequence: '点击组合',
};

export const EXPLORE_STATUS_LABEL: Record<string, string> = {
  explored: '已完成',
  budget_exhausted: '预算耗尽',
  failed: '失败',
  disabled: '未启用',
};

export const STABILITY_LABEL: Record<string, string> = {
  stable: '稳定复现',
  unstable: '不稳定（需复核）',
  not_reproduced: '连续未复现',
  inconclusive: '预算未确认',
  unverified: '未验证',
};

export function renderExploreChange(change: ExplorerStepChange): string {
  const parts: string[] = [];
  if (change.urlChanged) parts.push('URL');
  if (change.domChanged) parts.push('DOM');
  if (change.visualChanged) parts.push('视觉');
  if (change.networkDelta > 0) parts.push(`网络 ${change.networkDelta}`);
  if (change.consoleDelta > 0) parts.push(`控制台 ${change.consoleDelta}`);
  if (change.dialog) parts.push('弹窗');
  if (change.newPage) parts.push('新页面');
  return parts.length > 0 ? parts.join(' / ') : '无变化';
}

function renderStateCoverageFacts(coverage: NonNullable<RunResult['explore']>['stateCoverage']): string {
  if (!coverage) return '';
  const reasons = coverage.unreachableReasons.length === 0
    ? '无'
    : coverage.unreachableReasons.slice(0, 10).map((item) => `[${item.kind}]${item.stateId ? ` ${item.stateId}` : ''}：${item.detail}`).join('；');
  const roles = coverage.roleCoverage.map((role) => `${role.role}（状态 ${role.states} / 步骤 ${role.steps} / 迁移 ${role.transitions} / 不可达 ${role.unreachable}）`).join('；');
  const database = coverage.database
    ? `<div><span class="label">数据库初始化</span><span>${escapeHtml(coverage.database.path)} · ${coverage.database.initialized ? `已执行 ${coverage.database.statements} 条语句` : `失败：${escapeHtml(coverage.database.error ?? '未知原因')}`}</span></div>`
    : '';
  return `<div><span class="label">状态/转移覆盖</span><span>可达状态 ${coverage.statesReached} · 转移覆盖 ${(coverage.transitionCoverage * 100).toFixed(1)}%（已尝试动作 ${coverage.attemptedActions}/${coverage.availableActions}，发现迁移 ${coverage.transitionsDiscovered}）· 爬取模式 ${escapeHtml(coverage.crawlMode)}（确定性 ${coverage.deterministicSteps} / 模型 ${coverage.modelSteps}）</span></div>
      <div><span class="label">角色覆盖</span><span>${escapeHtml(roles)}</span></div>
      ${database}
      <div><span class="label">不可达原因</span><span>${escapeHtml(reasons)}</span></div>
      <div><span class="label">覆盖边界</span><span>${escapeHtml(coverage.boundary)}</span></div>`;
}

export function renderExplore(result: RunResult): string {
  const explore = result.explore;
  if (!explore) return '';
  const statusClass = explore.status === 'explored' ? 'ok' : explore.status === 'failed' ? 'bad' : 'warn';
  const reproducible = explore.bugs.filter((bug) => bug.reproducible).length;

  const bugCards = explore.bugs.length > 0
    ? `<div class="bugs">${explore.bugs.map((bug) => `
      <article class="bug ${SEVERITY_CLASS[bug.severity]}">
        <header class="bug-head">
          <div><span class="mono">${escapeHtml(bug.id)}</span> <b>${escapeHtml(bug.title)}</b></div>
          <span class="chip ${SEVERITY_CLASS[bug.severity]}">${SEVERITY_LABEL[bug.severity]}</span>
        </header>
        <p class="bug-desc">${escapeHtml(bug.description)}</p>
        <div class="bug-meta">
          <span>复现：${bug.reproducible ? '<b class="ok-text">是</b>' : bug.verification === 'unstable' ? '<b>不稳定（需复核）</b>' : '否'}（${escapeHtml(bug.verification)}，${bug.attempts} 次重放）</span>${bug.stability ? `<span>稳定性：${escapeHtml(STABILITY_LABEL[bug.stability] ?? bug.stability)}</span>` : ''}${bug.replayResults && bug.replayResults.length > 0 ? `<span>重复运行：${bug.replayResults.map((run) => `#${run.run} ${escapeHtml(run.result)}`).join(' / ')}</span>` : ''}
          <span>状态：${escapeHtml(bug.stateLabel)}</span>
          <span>历史：${bug.historyStatus === 'recurring'
            ? `复发（首见 ${escapeHtml(bug.historyFirstSeenRun ?? '-')}，第 ${bug.historyOccurrences ?? '-'} 次）`
            : bug.historyStatus === 'new' ? '新增' : '未记录'}</span>
          <span>指纹：<span class="mono">${escapeHtml(bug.fingerprint)}</span></span>
          <span>证据：<a href="${escapeHtml(bug.artifact)}">${escapeHtml(bug.artifact)}</a></span>${bug.evidence ? `<span>Trace：<a href="${escapeHtml(bug.evidence.trace)}">${escapeHtml(bug.evidence.trace)}</a></span><span>控制台：<a href="${escapeHtml(bug.evidence.console)}">${escapeHtml(bug.evidence.console)}</a></span><span>网络：<a href="${escapeHtml(bug.evidence.network)}">${escapeHtml(bug.evidence.network)}</a></span><span>运行日志：<a href="${escapeHtml(bug.evidence.runLog)}">${escapeHtml(bug.evidence.runLog)}</a></span>${bug.evidence.screenshots.length > 0 ? `<span>重放截图：${bug.evidence.screenshots.map((shot) => `<a href="${escapeHtml(shot)}">${escapeHtml(path.basename(shot))}</a>`).join(' · ')}</span>` : ''}` : ''}
          ${bug.videoClip
            ? `<span>视频片段：<a href="${escapeHtml(bug.videoClip)}">${escapeHtml(bug.videoClip)}</a>${bug.videoTimeMs !== undefined ? `（@${(bug.videoTimeMs / 1000).toFixed(2)}s）` : ''}</span>`
            : ''}
        </div>
        ${bug.minimizedSteps && bug.minimizedSteps.length > 0
          ? `<details class="actions-wrap"><summary>最小复现步骤（${bug.minimizedSteps.length} 步）</summary><ol class="actions">${bug.minimizedSteps.map((step) => `<li>${escapeHtml(step)}</li>`).join('')}</ol></details>`
          : ''}
        ${bug.screenshot ? `<a class="bug-shot" href="${escapeHtml(bug.screenshot)}" target="_blank"><img src="${escapeHtml(bug.screenshot)}" alt="${escapeHtml(bug.id)} 截图"></a>` : ''}
      </article>`).join('')}</div>`
    : (explore.adapter === 'desktop'
      ? '<p class="muted">（桌面探索暂不生成自动复现 bug 单，发现见下表）</p>'
      : '<p class="muted">没有生成 bug 单。</p>');

  const bugHistory = result.bugHistory;
  const historyHtml = !bugHistory || bugHistory.status === 'skipped'
    ? ''
    : bugHistory.status === 'error'
      ? `<p class="muted">历史索引写入失败：${escapeHtml(bugHistory.reason ?? '未知原因')}（本次结论已阻断）</p>`
      : `<div class="explore-facts">
      <div><span class="label">索引文件</span><span><code>${escapeHtml(bugHistory.path)}</code></span></div>
      <div><span class="label">追踪</span><span>${bugHistory.tracked} 个 · 开放 ${bugHistory.open} 个 · 本次新增 ${bugHistory.newBugs} / 复发 ${bugHistory.recurringBugs} / 未再出现 ${bugHistory.notSeenBugs}</span></div>
      <div><span class="label">口径</span><span>未再出现只表示本次探索已完成且未复现，不等同于已修复；状态保留至再次观察或人工复核</span></div>
    </div>
    ${bugHistory.warning ? `<p class="muted">${escapeHtml(bugHistory.warning)}</p>` : ''}
    ${bugHistory.notSeen.length > 0
      ? `<table class="checks">
      <thead><tr><th>指纹</th><th>标题</th><th>严重度</th><th>上次出现运行</th><th>连续未出现</th></tr></thead>
      <tbody>${bugHistory.notSeen.map((item) => `
        <tr>
          <td class="mono">${escapeHtml(item.fingerprint)}</td>
          <td>${escapeHtml(item.title)}</td>
          <td><span class="chip ${SEVERITY_CLASS[item.severity]}">${SEVERITY_LABEL[item.severity]}</span></td>
          <td class="mono">${escapeHtml(item.lastSeenRun)}</td>
          <td>${item.missedRuns}</td>
        </tr>`).join('')}
      </tbody>
    </table>`
      : ''}`;

  const findingRows = explore.findings.length > 0
    ? explore.findings.map((finding) => `
      <tr>
        <td class="mono">${escapeHtml(finding.id)}</td>
        <td>${escapeHtml(SOURCE_LABEL[finding.source] ?? finding.source)}</td>
        <td>${escapeHtml(finding.type)}</td>
        <td><span class="chip ${SEVERITY_CLASS[finding.severity]}">${SEVERITY_LABEL[finding.severity]}</span></td>
        <td>${escapeHtml(finding.description)}${finding.suggestion ? `<div class="detail">建议：${escapeHtml(finding.suggestion)}</div>` : ''}</td>
      </tr>`).join('')
    : '<tr><td colspan="5" class="muted">没有发现问题。</td></tr>';

  const stateRows = explore.states.length > 0
    ? explore.states.map((state) => `
      <tr>
        <td class="mono">${escapeHtml(state.id)}</td>
        <td>${escapeHtml(state.label || '未命名')}</td>
        <td class="mono">${escapeHtml(truncate(state.url, 70))}</td>
        <td>${state.firstStep}</td>
        <td>${state.visits}</td>
        <td>${state.elements}</td>
        <td>${state.screenshot ? `<a href="${escapeHtml(state.screenshot)}" target="_blank">查看</a>` : '-'}</td>
      </tr>`).join('')
    : '<tr><td colspan="7" class="muted">没有记录到状态节点。</td></tr>';

  const edges = explore.edges.length > 0
    ? `<ul class="issues">${explore.edges.map((edge) => `<li><span class="mono">${escapeHtml(edge.from)} → ${escapeHtml(edge.to)}</span> ${escapeHtml(edge.action)} <span class="muted">第 ${edge.stepIndex} 步</span></li>`).join('')}</ul>`
    : '<p class="muted">没有状态迁移。</p>';

  const stepRows = explore.steps.length > 0
    ? explore.steps.map((step) => `
      <tr class="${step.ok ? '' : 'failed'}">
        <td>${step.index}</td>
        <td class="mono">${escapeHtml(step.stateId)}</td>
        <td>${escapeHtml(step.stateLabel)}</td>
        <td>${escapeHtml(step.action)}</td>
        <td><span class="chip ${step.ok ? 'ok' : 'bad'}">${step.ok ? '成功' : '失败'}</span>${step.error ? `<div class="detail">${escapeHtml(truncate(step.error, 160))}</div>` : ''}</td>
        <td>${escapeHtml(renderExploreChange(step.change))}</td>
        <td>${escapeHtml(truncate(step.thought, 120))}</td>
        <td>${step.screenshot ? `<a href="${escapeHtml(step.screenshot)}" target="_blank">截图</a>` : '-'}</td>
      </tr>`).join('')
    : '<tr><td colspan="8" class="muted">没有执行任何动作。</td></tr>';

  const shotLinks = explore.steps
    .filter((step) => step.screenshot)
    .slice(0, 12)
    .map((step) => `<a href="${escapeHtml(step.screenshot!)}" target="_blank">第 ${step.index} 步</a>`)
    .join(' · ');

  const chaosHtml = explore.chaos
    ? (() => {
      const chaos = explore.chaos;
      const chaosClass = chaos.status === 'ran'
        ? 'ok'
        : chaos.status === 'budget_exhausted' || chaos.status === 'skipped'
          ? 'warn'
          : 'bad';
      const experimentRows = chaos.experiments.length > 0
        ? chaos.experiments.map((experiment) => `
          <tr class="${experiment.ok ? '' : 'failed'}">
            <td class="mono">${escapeHtml(experiment.id)}</td>
            <td>${escapeHtml(CHAOS_STRATEGY_LABEL[experiment.strategy] ?? experiment.strategy)}</td>
            <td>${escapeHtml(experiment.title)}</td>
            <td>${experiment.ok ? escapeHtml(experiment.stateLabel) : `失败：${escapeHtml(truncate(experiment.error ?? '', 160))}`}</td>
            <td>${escapeHtml(experiment.actions.join(' → ') || '-')}</td>
            <td>${experiment.findingCount}</td>
            <td>${experiment.screenshot ? `<a href="${escapeHtml(experiment.screenshot)}" target="_blank">截图</a>` : '-'}</td>
          </tr>`).join('')
        : '<tr><td colspan="7" class="muted">没有执行混沌实验。</td></tr>';
      return `
    <h3>混沌探索 <span class="chip ${chaosClass}">${escapeHtml(CHAOS_STATUS_LABEL[chaos.status] ?? chaos.status)}</span></h3>
    ${chaos.reason ? `<p class="muted">${escapeHtml(chaos.reason)}</p>` : ''}
    <div class="explore-facts">
      <div><span class="label">预算</span><span>${chaos.usage.steps} / ${chaos.budget.maxSteps} 个动作 · ${chaos.usage.minutes} / ${chaos.budget.maxMinutes} 分钟 · ${chaos.usage.tokens} / ${chaos.budget.maxTokens} tokens</span></div>
      <div><span class="label">策略</span><span>${escapeHtml(chaos.strategies.map((strategy) => CHAOS_STRATEGY_LABEL[strategy] ?? strategy).join('、') || '无')}${chaos.composer ? ' · 组合动作' : ''}</span></div>
      <div><span class="label">假设</span><span>${chaos.hypotheses} 条（失败 ${chaos.hypothesisErrors}） · ${chaos.tokens} tokens · ${formatCost(chaos.costUsd)}</span></div>
      <div><span class="label">结论</span><span>混沌发现 ${chaos.findings} 项，最高只进入需复核</span></div>
    </div>
    <table class="checks">
      <thead><tr><th>ID</th><th>策略</th><th>实验</th><th>状态</th><th>动作</th><th>新发现</th><th>证据</th></tr></thead>
      <tbody>${experimentRows}</tbody>
    </table>`;
    })()
    : '';

  const strategyHtml = explore.strategy
    ? (() => {
      const strategy = explore.strategy;
      const strategyClass = strategy.status === 'applied'
        ? 'ok'
        : strategy.status === 'disabled'
          ? 'warn'
          : 'warn';
      const update = strategy.profileUpdate;
      const updateText = update
        ? {
          written: `已写入（${update.runs ?? 0} 次运行 / ${update.steps ?? 0} 步）`,
          skipped: '跳过',
          error: `失败（${escapeHtml(update.reason ?? '未知原因')}）`,
        }[update.status]
        : '未记录';
      const sourceRows = strategy.sources.length > 0
        ? strategy.sources.map((source) => `
          <tr>
            <td>${escapeHtml(source.project)}</td>
            <td>${escapeHtml(source.type)}</td>
            <td>${escapeHtml(source.adapter)}${source.sameAdapter ? '' : '（跨适配器）'}</td>
            <td>${source.relevance}</td>
            <td>${source.steps}</td>
            <td class="mono">${escapeHtml(source.updatedAt)}</td>
          </tr>`).join('')
        : '<tr><td colspan="6" class="muted">没有参考其它项目档案。</td></tr>';
      const hintRows = strategy.hints.length > 0
        ? strategy.hints.map((hint) => `
          <tr>
            <td class="mono">${escapeHtml(hint.id)}</td>
            <td>${escapeHtml(STRATEGY_HINT_LABEL[hint.kind] ?? hint.kind)}</td>
            <td>${escapeHtml(hint.confidence)}</td>
            <td>${escapeHtml(hint.text)}</td>
            <td>${escapeHtml(hint.sourceProjects.join('、'))}</td>
          </tr>`).join('')
        : '<tr><td colspan="5" class="muted">没有生成迁移提示。</td></tr>';
      return `
    <h3>跨项目策略迁移 <span class="chip ${strategyClass}">${escapeHtml(STRATEGY_STATUS_LABEL[strategy.status] ?? strategy.status)}</span></h3>
    ${strategy.reason ? `<p class="muted">${escapeHtml(strategy.reason)}</p>` : ''}
    <div class="explore-facts">
      <div><span class="label">本地档案</span><span>${updateText}${update?.path ? ` · <code>${escapeHtml(update.path)}</code>` : ''}</span></div>
      <div><span class="label">参考来源</span><span>${strategy.sources.length} 个项目 · ${strategy.hints.length} 条提示</span></div>
      <div><span class="label">隐私</span><span>只含聚合计数与固定语义关键词，不保存 selector、URL、截图、输入值或原始控件文本</span></div>
      <div><span class="label">口径</span><span>迁移提示只是启发式参考，selector 仍必须来自当前页面快照；不改变可发布/需复核/阻断结论</span></div>
    </div>
    ${strategy.warnings.length > 0 ? `<ul class="reasons">${strategy.warnings.map((warning) => `<li>${escapeHtml(warning)}</li>`).join('')}</ul>` : ''}
    <table class="checks">
      <thead><tr><th>来源项目</th><th>类型</th><th>适配器</th><th>相关度</th><th>步数</th><th>更新时间</th></tr></thead>
      <tbody>${sourceRows}</tbody>
    </table>
    <table class="checks">
      <thead><tr><th>ID</th><th>类型</th><th>置信度</th><th>提示</th><th>来源项目</th></tr></thead>
      <tbody>${hintRows}</tbody>
    </table>`;
    })()
    : '';

  return `
  <section class="explore">
    <header class="explore-head">
      <div>
        <h2>自主探索 <span class="chip ${statusClass}">${EXPLORE_STATUS_LABEL[explore.status] ?? escapeHtml(explore.status)}</span></h2>
        <p class="muted">${escapeHtml(explore.goal)}${explore.reason ? ` · ${escapeHtml(explore.reason)}` : ''}</p>
      </div>
      <span class="badge ${verdictClass(explore.verdict)}">${verdictLabel(explore.verdict)}</span>
    </header>
    <div class="explore-facts">
      <div><span class="label">适配器</span><span>${explore.adapter === 'desktop' ? '桌面应用（UI Automation）' : 'Web 页面'}</span></div>
      <div><span class="label">预算</span><span>${explore.usage.steps} / ${explore.budget.maxSteps} 步 · ${explore.usage.minutes} / ${explore.budget.maxMinutes} 分钟 · ${explore.usage.tokens} / ${explore.budget.maxTokens} tokens</span></div>
      <div><span class="label">状态图</span><span>${explore.states.length} 节点 · ${explore.edges.length} 迁移 · ${explore.steps.length} 步动作</span></div>${explore.stateCoverage ? renderStateCoverageFacts(explore.stateCoverage) : ''}
      <div><span class="label">决策</span><span>${explore.plannerCalls} 次调用（失败 ${explore.plannerErrors}） · ${formatCost(explore.plannerCostUsd)}</span></div>
      <div><span class="label">发现</span><span>${explore.findings.length} 项问题 · ${explore.bugs.length} 个 bug 单（可复现 ${reproducible}）</span></div>
      ${explore.chaos ? `<div><span class="label">混沌</span><span>${explore.chaos.experiments.length} 个实验 · ${explore.chaos.findings} 个发现 · 假设 ${explore.chaos.hypotheses}（失败 ${explore.chaos.hypothesisErrors}）</span></div>` : ''}
      ${explore.strategy ? `<div><span class="label">策略迁移</span><span>${escapeHtml(STRATEGY_STATUS_LABEL[explore.strategy.status] ?? explore.strategy.status)} · 来源 ${explore.strategy.sources.length} · 提示 ${explore.strategy.hints.length}${explore.strategy.profileUpdate ? ` · 档案${explore.strategy.profileUpdate.status === 'written' ? `已更新 ${explore.strategy.profileUpdate.runs ?? 0} 次` : explore.strategy.profileUpdate.status === 'error' ? '更新失败' : '未更新'}` : ''}</span></div>` : ''}
      ${explore.recording ? `<div><span class="label">探索录屏</span><span>${explore.recording.status === 'recorded' && explore.recording.video ? `<a href="${escapeHtml(explore.recording.video)}">video.webm</a> · 关键帧 ${explore.recording.keyframes.length} 张` : `失败：${escapeHtml(explore.recording.reason ?? '未知原因')}`}</span></div>` : ''}
      <div><span class="label">产物</span><span><code>explore/state-graph.json</code> · <code>explore/action-traces.json</code>${explore.chaos ? ' · <code>explore/chaos-traces.json</code>' : ''}${explore.strategy ? ' · <code>explore/strategy.json</code>' : ''} · <code>bugs/</code></span></div>
    </div>
    ${explore.recording?.status === 'recorded' && explore.recording.video ? `<video class="recording-video" controls preload="metadata" src="${escapeHtml(explore.recording.video)}"></video>` : ''}
    ${explore.reasons.length > 0 ? `<ul class="reasons">${explore.reasons.map((reason) => `<li>${escapeHtml(reason)}</li>`).join('')}</ul>` : ''}
    <h3>Bug 单</h3>
    ${bugCards}
    ${historyHtml ? `<h3>Bug 历史追踪</h3>${historyHtml}` : ''}
    ${strategyHtml}
    <h3>探索发现</h3>
    <table class="checks">
      <thead><tr><th>ID</th><th>来源</th><th>类型</th><th>严重度</th><th>描述</th></tr></thead>
      <tbody>${findingRows}</tbody>
    </table>
    <h3>状态图</h3>
    <table class="checks">
      <thead><tr><th>ID</th><th>标签</th><th>${explore.adapter === 'desktop' ? '窗口' : 'URL'}</th><th>首次步</th><th>访问</th><th>元素</th><th>截图</th></tr></thead>
      <tbody>${stateRows}</tbody>
    </table>
    ${edges}
    <details class="actions-wrap">
      <summary>动作轨迹（${explore.steps.length} 步）</summary>
      <table class="checks">
        <thead><tr><th>步</th><th>状态</th><th>标签</th><th>动作</th><th>结果</th><th>变化</th><th>思考</th><th>证据</th></tr></thead>
        <tbody>${stepRows}</tbody>
      </table>
      ${shotLinks ? `<p class="muted">截图：${shotLinks}</p>` : ''}
    </details>
    ${chaosHtml}
  </section>`;
}

export const CAUSAL_STATUS_LABEL: Record<string, string> = {
  ran: '已完成',
  error: '生成异常',
  disabled: '未启用',
  no_evidence: '无可用证据',
};

export function renderCausal(result: RunResult): string {
  const causal = result.causal;
  if (!causal) return '';
  const statusClass = causal.status === 'ran' ? 'ok' : causal.status === 'error' ? 'bad' : 'warn';
  const supported = causal.hypotheses.filter((item) => item.status === 'supported').length;
  const unverified = causal.hypotheses.length - supported;

  const evidenceRows = causal.evidence.length > 0
    ? causal.evidence.map((item) => `
      <tr class="${item.bad ? 'failed' : ''}">
        <td class="mono">${escapeHtml(item.id)}</td>
        <td>${escapeHtml(systemLabel(item.system))}</td>
        <td>${escapeHtml(item.scene ?? '-')}</td>
        <td>${escapeHtml(item.kind)}</td>
        <td><span class="chip ${item.bad ? 'bad' : 'ok'}">${item.bad ? '失败' : '正常'}</span></td>
        <td>${escapeHtml(truncate(item.summary, 200))}${item.artifact ? `<div class="detail"><code>${escapeHtml(item.artifact)}</code></div>` : ''}</td>
      </tr>`).join('')
    : '<tr><td colspan="6" class="muted">没有收集到证据。</td></tr>';

  const seamRows = causal.seams.length > 0
    ? causal.seams.map((seam) => `
      <tr>
        <td class="mono">${escapeHtml(seam.seam)}</td>
        <td>${escapeHtml(seam.label)}</td>
        <td>${escapeHtml(seam.systems.map((system) => systemLabel(system)).join('、') || '-')}</td>
        <td>${seam.observations}</td>
        <td>${seam.hypotheses}</td>
      </tr>`).join('')
    : '<tr><td colspan="5" class="muted">没有可用接缝。</td></tr>';

  const hypothesisCards = causal.hypotheses.length > 0
    ? `<div class="bugs">${causal.hypotheses.map((item) => `
      <article class="bug ${SEVERITY_CLASS[item.severity]}">
        <header class="bug-head">
          <div><span class="mono">${escapeHtml(item.id)}</span> <b>${escapeHtml(item.title)}</b></div>
          <span class="chip ${item.status === 'supported' ? 'warn' : ''}">${item.status === 'supported' ? '有据' : '待验证'}</span>
        </header>
        <p class="bug-desc">${escapeHtml(item.cause)}</p>
        <div class="bug-meta">
          <span>接缝：${escapeHtml(SEAM_LABELS[item.seam] ?? item.seam)}（<span class="mono">${escapeHtml(item.seam)}</span>）</span>
          <span>置信度：${escapeHtml(item.confidence)} · 严重度：<span class="chip ${SEVERITY_CLASS[item.severity]}">${SEVERITY_LABEL[item.severity]}</span></span>
          <span>系统：${escapeHtml(item.systems.map((system) => systemLabel(system)).join('、'))}</span>
          <span>证据：${escapeHtml(item.evidence.join(' / '))}（失败 ${item.badEvidence}）</span>
          ${item.prediction ? `<span>预测：${escapeHtml(item.prediction)}</span>` : ''}
        </div>
      </article>`).join('')}</div>`
    : '<p class="muted">本次没有采纳任何因果假设。</p>';

  const rejectedRows = causal.rejected.length > 0
    ? causal.rejected.map((item) => `
      <tr>
        <td>${escapeHtml(item.title)}</td>
        <td class="mono">${escapeHtml(item.seam ?? '-')}</td>
        <td>${escapeHtml(item.evidence.join(' / ') || '-')}</td>
        <td>${escapeHtml(item.reason)}</td>
      </tr>`).join('')
    : '';

  return `
  <section class="explore">
    <header class="explore-head">
      <div>
        <h2>跨系统因果假设 <span class="chip ${statusClass}">${escapeHtml(CAUSAL_STATUS_LABEL[causal.status] ?? causal.status)}</span></h2>
        <p class="muted">${causal.provider ? `${escapeHtml(causal.provider.name)} / ${escapeHtml(causal.provider.model)} · ` : ''}${escapeHtml(causal.reason ?? '证据编号与接缝系统均经内核校验')}</p>
      </div>
    </header>
    <div class="explore-facts">
      <div><span class="label">证据</span><span>${causal.evidence.length} 条 · 候选接缝 ${causal.seams.filter((seam) => seam.observations > 0).length} 类</span></div>
      <div><span class="label">假设</span><span>采纳 ${causal.hypotheses.length} 条（有据 ${supported} / 待验证 ${unverified}）· 拒绝 ${causal.rejected.length} 条 · 覆盖接缝 ${result.summary.causalSeamTypes} 类</span></div>
      <div><span class="label">用量</span><span>${causal.calls} 次调用（错误 ${causal.errors}）· ${causal.totalTokens} tokens · ${formatCost(causal.costUsd)}</span></div>
      <div><span class="label">结论</span><span>有据假设与生成异常只进「需复核」，不直接阻断；待验证假设只作线索</span></div>
      ${result.artifacts.causalJson ? `<div><span class="label">产物</span><span><code>${escapeHtml(result.artifacts.causalJson)}</code></span></div>` : ''}
    </div>
    <h3>证据清单</h3>
    <table class="checks">
      <thead><tr><th>ID</th><th>系统</th><th>场景</th><th>类型</th><th>状态</th><th>摘要</th></tr></thead>
      <tbody>${evidenceRows}</tbody>
    </table>
    <h3>接缝覆盖</h3>
    <table class="checks">
      <thead><tr><th>接缝</th><th>名称</th><th>涉及系统</th><th>证据</th><th>假设</th></tr></thead>
      <tbody>${seamRows}</tbody>
    </table>
    <h3>假设</h3>
    ${hypothesisCards}
    ${rejectedRows ? `<h3>被拒绝的候选</h3>
    <table class="checks">
      <thead><tr><th>标题</th><th>接缝</th><th>引用证据</th><th>拒绝原因</th></tr></thead>
      <tbody>${rejectedRows}</tbody>
    </table>` : ''}
  </section>`;
}

