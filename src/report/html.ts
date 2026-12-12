import type {
  CheckStatus,
  ExplorerStepChange,
  IssueSeverity,
  PerfBaselineComparison,
  RunResult,
  SceneResult,
  Verdict,
  VisionVerdict,
} from '../types.js';
import { ADAPTER_MATURITY_LABELS } from '../adapters/maturity.js';
import path from 'node:path';
import { escapeHtml, formatPercent, truncate, verdictLabel } from '../util.js';
import { SEAM_LABELS, systemLabel } from '../causal/evidence.js';
import { engineBridgeLabel } from '../probe/engines.js';
import { adapterDiffKindLabel, adapterDiffStatusLabel } from '../diff/adapter.js';
import { EVIDENCE_SOURCE_LABELS } from '../record/video-evidence.js';

const STATUS_LABEL: Record<CheckStatus, string> = {
  pass: '通过',
  fail: '失败',
  unknown: '未知',
  manual: '人工',
  uncompiled: '未编译',
  not_run: '未执行',
  not_applicable: '不适用',
};

const VISION_LABEL: Record<VisionVerdict, string> = {
  pass: '通过',
  fail: '失败',
  unknown: '未知',
};

const VISION_CLASS: Record<VisionVerdict, string> = {
  pass: 'ok',
  fail: 'bad',
  unknown: 'warn',
};

function formatCost(value: number | undefined): string {
  return value === undefined ? '未配置单价' : `$${value.toFixed(6)}`;
}

function describePerfBaseline(baseline: PerfBaselineComparison): string {
  const p95 = baseline.baseline
    ? `p95 ${baseline.baseline.p95Ms}ms → ${baseline.current.p95Ms}ms`
    : '';
  if (baseline.status === 'missing') {
    return '缺少已批准的性能基线（结论最高需复核）';
  }
  if (baseline.status === 'environment_mismatch') {
    return `环境不一致（基线 perf.isolated=${baseline.baselineIsolated}，当前 ${baseline.currentIsolated}）${p95 ? ` · ${p95}` : ''}`;
  }
  if (baseline.status === 'regressed') {
    return `回退：${baseline.regressions.join('；')}`;
  }
  return `在容差 ${baseline.tolerancePct}% 内${p95 ? `（${p95}）` : ''}`;
}

const STATUS_CLASS: Record<CheckStatus, string> = {
  pass: 'ok',
  fail: 'bad',
  unknown: 'warn',
  manual: 'note',
  uncompiled: 'bad',
  not_run: 'muted',
  not_applicable: 'muted',
};

function verdictClass(verdict: Verdict): string {
  return verdict === 'pass' ? 'pass' : verdict === 'needs_review' ? 'review' : 'blocked';
}

function renderGallery(scene: SceneResult): string {
  const items: Array<{ label: string; path?: string }> = [
    { label: '基线', path: scene.diff.baselineImage },
    { label: '当前', path: scene.currentImage },
    { label: '差异', path: scene.diff.diffImage },
  ];
  const figures = items.map((item) => {
    if (!item.path) {
      return `<figure class="empty"><div class="placeholder">无${escapeHtml(item.label)}图</div><figcaption>${escapeHtml(item.label)}</figcaption></figure>`;
    }
    return `<figure><a href="${escapeHtml(item.path)}" target="_blank"><img src="${escapeHtml(item.path)}" alt="${escapeHtml(item.label)}截图"></a><figcaption>${escapeHtml(item.label)}</figcaption></figure>`;
  });
  return `<div class="gallery">${figures.join('')}</div>`;
}

function renderDesktop(scene: SceneResult): string {
  if (!scene.desktop) return '<p class="muted">本场景没有桌面快照。</p>';
  const { window, process, controls, logs } = scene.desktop;
  const rows = controls.slice(0, 40).map((control, index) => `
    <tr>
      <td class="mono">${index + 1}</td>
      <td>${escapeHtml(control.name || '-')}</td>
      <td>${escapeHtml(control.type)}</td>
      <td>${control.enabled ? '是' : '否'}</td>
      <td>${control.offscreen ? '否' : '是'}</td>
      <td class="mono">${control.bounds.x},${control.bounds.y} ${control.bounds.width}x${control.bounds.height}</td>
      <td>${escapeHtml(control.patterns.slice(0, 3).join('、') || '-')}</td>
    </tr>`).join('');
  const logItems = logs.map((log) => `<li>${escapeHtml(log.path)}：${log.error ? escapeHtml(log.error) : `${log.text.length} 字符${log.truncated ? '（已截断）' : ''}`}</li>`).join('');
  const failedAttempts = (scene.desktop.attempts ?? []).filter((attempt) => !attempt.ok);
  const retryNote = failedAttempts.length > 0
    ? `<p class="muted">重试：${failedAttempts.map((item) => `第 ${item.attempt} 次 ${escapeHtml(item.code ?? '失败')}（${item.durationMs}ms）`).join('；')}，后续尝试成功</p>`
    : '';
  return `
    <div class="capture">
      <div class="counts">
        <span>窗口 <b>${escapeHtml(window.title)}</b></span>
        <span>尺寸 <b>${window.bounds.width}x${window.bounds.height}</b></span>
        <span>进程 <b>${escapeHtml(process.name || '-')} · PID ${process.pid}</b></span>
        <span>控件 <b>${controls.length}</b></span>
      </div>
      <p class="muted">进程${process.alive && process.responding ? '存活且响应' : '已退出或无响应'} · 快照 <a href="${escapeHtml(scene.desktop.snapshot)}">desktop.json</a></p>
      ${retryNote}
      <table class="checks">
        <thead><tr><th>#</th><th>控件名称</th><th>类型</th><th>启用</th><th>可见</th><th>边界</th><th>模式</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
      ${logs.length > 0 ? `<ul class="issues">${logItems}</ul>` : ''}
    </div>`;
}

function renderCapture(scene: SceneResult): string {
  if (scene.desktop) return renderDesktop(scene);
  if (scene.requests || scene.executions || scene.libraryRuns || scene.perfLoads || scene.embedded) {
    return '<p class="muted">该适配器不采集浏览器控制台与网络；协议/指标结果见检查项与适配器证据。</p>';
  }
  const entries: string[] = [];
  for (const item of scene.capture.consoleErrors) {
    entries.push(`<li><span class="tag console">控制台</span>${escapeHtml(item.text)}${item.location ? `<span class="loc">${escapeHtml(item.location)}</span>` : ''}</li>`);
  }
  for (const item of scene.capture.pageErrors) {
    entries.push(`<li><span class="tag console">页面异常</span>${escapeHtml(item.text)}</li>`);
  }
  for (const item of scene.capture.networkFailures) {
    entries.push(`<li><span class="tag network">网络</span>${escapeHtml(String(item.status ?? item.errorText ?? '失败'))} ${escapeHtml(item.url)}</li>`);
  }
  for (const warning of scene.capture.warnings) {
    entries.push(`<li><span class="tag note">提示</span>${escapeHtml(warning)}</li>`);
  }
  const issues = entries.length > 0 ? `<ul class="issues">${entries.join('')}</ul>` : '<p class="muted">未捕获控制台错误、页面异常或网络失败。</p>';
  return `
    <div class="capture">
      <div class="counts">
        <span>控制台错误 <b>${scene.capture.consoleErrors.length}</b></span>
        <span>页面异常 <b>${scene.capture.pageErrors.length}</b></span>
        <span>网络失败 <b>${scene.capture.networkFailures.length}</b></span>
      </div>
      ${issues}
    </div>`;
}

function renderChecks(scene: SceneResult): string {
  if (scene.checks.length === 0) return '<p class="muted">本场景没有检查项。</p>';
  const rows = scene.checks.map((check) => `
    <tr>
      <td class="mono">${escapeHtml(check.id)}</td>
      <td>${escapeHtml(check.type)}</td>
      <td><span class="chip ${STATUS_CLASS[check.status]}">${STATUS_LABEL[check.status]}</span></td>
      <td>${escapeHtml(check.description)}${check.detail ? `<div class="detail">${escapeHtml(truncate(check.detail, 400))}</div>` : ''}</td>
    </tr>`).join('');
  return `
    <table class="checks">
      <thead><tr><th>ID</th><th>类型</th><th>状态</th><th>检查项</th></tr></thead>
      <tbody>${rows}</tbody>
    </table>`;
}

function renderActions(scene: SceneResult): string {
  if (scene.actions.length === 0) return '<p class="muted">无动作。</p>';
  const rows = scene.actions.map((action) => `
    <li class="${action.ok ? '' : 'failed'}">
      <span class="mono">${action.index}</span>
      ${escapeHtml(action.action)}
      <span class="muted">${action.ok ? '成功' : '失败'} · ${action.durationMs}ms</span>
      ${action.error ? `<div class="detail">${escapeHtml(action.error)}</div>` : ''}
    </li>`).join('');
  return `<ol class="actions">${rows}</ol>`;
}

function renderAdapterEvidence(scene: SceneResult): string {
  const blocks: string[] = [];
  if (scene.requests && scene.requests.length > 0) {
    const rows = scene.requests.map((request) => `
      <tr>
        <td class="mono">${request.index}</td>
        <td>${escapeHtml(request.name)}</td>
        <td class="mono">${escapeHtml(request.method)}</td>
        <td class="mono">${escapeHtml(truncate(request.url, 120))}</td>
        <td>${request.ok ? escapeHtml(String(request.status ?? '-')) : `<span class="chip bad">失败</span>${request.error ? `<div class="detail">${escapeHtml(truncate(request.error, 200))}</div>` : ''}`}</td>
        <td>${request.latencyMs}ms</td>
        <td><a href="${escapeHtml(request.artifact)}">请求 JSON</a></td>
      </tr>`).join('');
    blocks.push(`
      <h3>API 请求序列</h3>
      <table class="checks">
        <thead><tr><th>#</th><th>名称</th><th>方法</th><th>URL</th><th>状态</th><th>耗时</th><th>数据</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>`);
  }
  if (scene.executions && scene.executions.length > 0) {
    const rows = scene.executions.map((exec) => `
      <tr>
        <td class="mono">${exec.index}</td>
        <td>${escapeHtml(exec.name)}</td>
        <td class="mono">${escapeHtml(truncate(exec.command, 120))}</td>
        <td>${exec.exitCode ?? 'null'}${exec.signal ? `（${escapeHtml(exec.signal)}）` : ''}</td>
        <td>${exec.durationMs}ms</td>
        <td>${exec.changedFiles.length > 0 ? escapeHtml(truncate(exec.changedFiles.join('、'), 160)) : '-'}</td>
        <td><a href="${escapeHtml(exec.artifact)}">执行 JSON</a></td>
      </tr>`).join('');
    blocks.push(`
      <h3>CLI 执行序列</h3>
      <table class="checks">
        <thead><tr><th>#</th><th>名称</th><th>命令</th><th>退出码</th><th>耗时</th><th>变更文件</th><th>数据</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>`);
  }
  if (scene.libraryRuns && scene.libraryRuns.length > 0) {
    const rows = scene.libraryRuns.map((run) => `
      <tr>
        <td class="mono">${run.index}</td>
        <td>${escapeHtml(run.name)}</td>
        <td class="mono">${escapeHtml(truncate(run.command, 120))}</td>
        <td>${run.exitCode ?? 'null'}</td>
        <td>${run.durationMs}ms</td>
        <td>${run.reportError ? `<span class="chip bad">报告异常</span><div class="detail">${escapeHtml(truncate(run.reportError, 200))}</div>` : run.report !== undefined ? '已解析' : '-'}</td>
        <td><a href="${escapeHtml(run.artifact)}">库运行 JSON</a></td>
      </tr>`).join('');
    blocks.push(`
      <h3>库测试运行序列</h3>
      <table class="checks">
        <thead><tr><th>#</th><th>名称</th><th>命令</th><th>退出码</th><th>耗时</th><th>报告</th><th>数据</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>`);
  }
  if (scene.perfLoads && scene.perfLoads.length > 0) {
    const rows = scene.perfLoads.map((load) => `
      <tr>
        <td class="mono">${load.index}</td>
        <td>${escapeHtml(load.name)}</td>
        <td class="mono">${escapeHtml(load.method)}</td>
        <td class="mono">${escapeHtml(truncate(load.url, 120))}</td>
        <td>${load.total}</td>
        <td>${load.failure}</td>
        <td>${(load.errorRate * 100).toFixed(2)}%</td>
        <td>${load.rps}</td>
        <td>${load.p50Ms}ms</td>
        <td>${load.p95Ms}ms</td>
        <td>${load.p99Ms}ms</td>
        <td>${load.baseline ? escapeHtml(describePerfBaseline(load.baseline)) : '-'}${load.baseline?.artifact ? `<div class="detail mono">${escapeHtml(load.baseline.artifact)}</div>` : ''}</td>
        <td><a href="${escapeHtml(load.artifact)}">压测 JSON</a></td>
      </tr>`).join('');
    blocks.push(`
      <h3>性能压测序列</h3>
      <table class="checks">
        <thead><tr><th>#</th><th>名称</th><th>方法</th><th>URL</th><th>请求</th><th>失败</th><th>错误率</th><th>RPS</th><th>p50</th><th>p95</th><th>p99</th><th>性能基线</th><th>数据</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>`);
  }
  if (scene.embedded) {
    const frameRows = scene.embedded.frames.map((frame) => `
      <tr>
        <td class="mono">${frame.index}</td>
        <td>${escapeHtml(frame.name)}</td>
        <td class="mono">${escapeHtml(truncate(frame.sent, 100))}</td>
        <td>${frame.status === 'ok' ? '<span class="chip ok">通过</span>' : `<span class="chip bad">${escapeHtml(frame.status)}</span>${frame.error ? `<div class="detail">${escapeHtml(truncate(frame.error, 200))}</div>` : ''}`}</td>
        <td>${frame.rttMs ?? '-'}ms</td>
        <td>${frame.expectWithinMs ?? '-'}ms</td>
        <td><a href="${escapeHtml(frame.artifact)}">帧 JSON</a></td>
      </tr>`).join('');
    const logRows = scene.embedded.logs.map((log) => `
      <li><span class="mono">${escapeHtml(log.path)}</span> · ${log.error ? escapeHtml(log.error) : `${log.text.length} 字符${log.truncated ? '（已截断）' : ''}`}</li>`).join('');
    const hil = scene.embedded.hil;
    const hilRows = hil?.actions.map((action) => `
      <tr>
        <td class="mono">${action.index}</td>
        <td>${action.kind === 'power' ? '掉电' : '固件'}</td>
        <td>${escapeHtml(action.name)}</td>
        <td>${action.status === 'ok' ? '<span class="chip ok">通过</span>' : `<span class="chip bad">${escapeHtml(action.status)}</span>${action.error ? `<div class="detail">${escapeHtml(truncate(action.error, 200))}</div>` : ''}`}</td>
        <td>${action.httpStatus ?? '-'}</td>
        <td>${action.durationMs}ms</td>
        <td>${action.frame ? `${escapeHtml(action.frame.status)}（${action.frame.rttMs ?? '-'}ms）` : '-'}</td>
        <td><a href="${escapeHtml(action.artifact)}">HIL JSON</a></td>
      </tr>`).join('') ?? '';
    blocks.push(`
      <h3>嵌入式证据</h3>
      <p class="muted">模式 ${escapeHtml(scene.embedded.mode)}${scene.embedded.transport ? ` · ${escapeHtml(scene.embedded.transport)}` : ''} · ${escapeHtml(scene.embedded.summary)} · <a href="${escapeHtml(scene.embedded.artifact)}">场景 JSON</a></p>
      ${scene.embedded.frames.length > 0 ? `<table class="checks">
        <thead><tr><th>#</th><th>名称</th><th>发送</th><th>状态</th><th>往返</th><th>预期时限</th><th>数据</th></tr></thead>
        <tbody>${frameRows}</tbody>
      </table>` : ''}
      ${hil ? `<h3>HIL 控制与时序</h3>
        <p class="muted">控制接口 <span class="mono">${escapeHtml(hil.controlUrl)}</span> · 可靠度 ${escapeHtml(hil.reliability)}</p>
        <p class="muted">时序：${hil.timing.count} 帧 · min ${hil.timing.minRttMs}ms · p50 ${hil.timing.p50RttMs}ms · p95 ${hil.timing.p95RttMs}ms · max ${hil.timing.maxRttMs}ms · 抖动 ${hil.timing.jitterMs}ms</p>
        ${hil.actions.length > 0 ? `<table class="checks">
          <thead><tr><th>#</th><th>类型</th><th>名称</th><th>状态</th><th>HTTP</th><th>耗时</th><th>验证帧</th><th>数据</th></tr></thead>
          <tbody>${hilRows}</tbody>
        </table>` : ''}` : ''}
      ${scene.embedded.logs.length > 0 ? `<h3>嵌入式日志</h3><ul class="logs">${logRows}</ul>` : ''}`);
  }
  return blocks.length > 0 ? blocks.join('') : '<p class="muted">无请求或执行记录。</p>';
}

function renderVision(scene: SceneResult): string {
  const vision = scene.vision;
  if (!vision) return '<p class="muted">本场景没有视觉检查项。</p>';
  if (vision.status !== 'evaluated') {
    return `<p class="muted">视觉投票未执行：${escapeHtml(vision.status)}${vision.reason ? `（${escapeHtml(vision.reason)}）` : ''}</p>`;
  }

  const providers = vision.outputs.map((output) => output.provider);
  const head = providers.map((provider) => `<th>${escapeHtml(provider)}</th>`).join('');
  const rows = vision.votes.map((vote) => {
    const cells = providers.map((provider) => {
      const item = vote.providerVerdicts.find((entry) => entry.provider === provider);
      if (!item) return '<td class="muted">-</td>';
      return `<td><span class="chip ${VISION_CLASS[item.verdict]}">${VISION_LABEL[item.verdict]}</span>${item.confidence !== undefined ? ` <span class="muted">${item.confidence.toFixed(2)}</span>` : ''}</td>`;
    }).join('');
    return `<tr><td><span class="mono">${escapeHtml(vote.checkId)}</span> ${escapeHtml(vote.description)}${vote.conflict ? ' <span class="chip warn">冲突</span>' : ''}<div class="detail">${escapeHtml(truncate(vote.reason, 300))}</div></td>${cells}<td><span class="chip ${VISION_CLASS[vote.verdict]}">${VISION_LABEL[vote.verdict]}</span></td></tr>`;
  }).join('');

  const issues = vision.votes.flatMap((vote) => vote.issues);
  const issueHtml = issues.length > 0
    ? `<ul class="issues">${issues.map((issue) => `<li><span class="tag vision">${escapeHtml(issue.severity)}</span>${escapeHtml(issue.type)}：${escapeHtml(issue.description)}${issue.suggestion ? `<span class="loc">建议：${escapeHtml(issue.suggestion)}</span>` : ''}</li>`).join('')}</ul>`
    : '<p class="muted">没有视觉缺陷记录。</p>';

  const callRows = vision.outputs.map((output) => `
    <tr>
      <td>${escapeHtml(output.provider)}</td>
      <td class="mono">${escapeHtml(output.model)}</td>
      <td><span class="chip ${output.status === 'ok' ? 'ok' : 'bad'}">${output.status}</span>${output.error ? `<div class="detail">${escapeHtml(truncate(output.error, 200))}</div>` : ''}</td>
      <td>${output.cached ? '命中' : '未命中'}</td>
      <td>${output.attempts}</td>
      <td>${output.durationMs}ms</td>
      <td>${output.usage ? `${output.usage.inputTokens} / ${output.usage.outputTokens}` : '-'}</td>
      <td>${formatCost(output.costUsd)}</td>
    </tr>`).join('');

  return `
    <table class="checks vision-table">
      <thead><tr><th>检查项</th>${head}<th>合成</th></tr></thead>
      <tbody>${rows}</tbody>
    </table>
    <div class="vision-issues">${issueHtml}</div>
    <details class="actions-wrap">
      <summary>提供方调用（${vision.outputs.length} 次）</summary>
      <table class="checks">
        <thead><tr><th>提供方</th><th>模型</th><th>状态</th><th>缓存</th><th>尝试</th><th>耗时</th><th>输入/输出 tokens</th><th>成本</th></tr></thead>
        <tbody>${callRows}</tbody>
      </table>
    </details>`;
}

function renderCritic(scene: SceneResult): string {
  const critic = scene.critic;
  if (!critic) return '<p class="muted">本场景未启用界面评审。</p>';
  if (critic.status === 'disabled') return '<p class="muted">界面评审未启用。</p>';
  const statusLabel = {
    evaluated: '已完成',
    rules_only: '仅规则层',
    all_failed: '模型全部失败',
    no_screenshot: '无截图',
    disabled: '未启用',
    error: '内部错误',
  }[critic.status] ?? critic.status;
  const statusClass = critic.status === 'evaluated'
    ? 'ok'
    : critic.status === 'rules_only' || critic.status === 'all_failed' || critic.status === 'no_screenshot'
      ? 'warn'
      : 'bad';

  const scores = [
    { label: '规则分', value: critic.ruleScore === undefined ? '-' : `${critic.ruleScore} / 5` },
    { label: '布局分', value: critic.layoutScore === undefined ? '-' : `${critic.layoutScore} / 5` },
    { label: '美观分', value: critic.aestheticScore === undefined ? '-' : `${critic.aestheticScore} / 5` },
    { label: '评分分歧', value: critic.scoreGap === undefined ? '-' : `${critic.scoreGap} 分` },
  ].map((item) => `<div class="stat"><div class="stat-value">${escapeHtml(item.value)}</div><div class="stat-label">${escapeHtml(item.label)}</div></div>`).join('');

  const providerRows = critic.outputs.length > 0
    ? critic.outputs.map((output) => `
      <tr>
        <td>${escapeHtml(output.provider)}</td>
        <td class="mono">${escapeHtml(output.model)}</td>
        <td>${output.layoutScore ?? '-'}</td>
        <td>${output.aestheticScore ?? '-'}</td>
        <td>${output.confidence !== undefined ? output.confidence.toFixed(2) : '-'}</td>
        <td><span class="chip ${output.status === 'ok' ? 'ok' : 'bad'}">${output.status}</span>${output.error ? `<div class="detail">${escapeHtml(truncate(output.error, 200))}</div>` : ''}</td>
        <td>${output.cached ? '命中' : '未命中'}</td>
        <td>${output.usage ? `${output.usage.inputTokens} / ${output.usage.outputTokens}` : '-'}</td>
        <td>${formatCost(output.costUsd)}</td>
      </tr>`).join('')
    : '<tr><td colspan="9" class="muted">没有评分模型输出。</td></tr>';

  const issueRows = critic.issues.length > 0
    ? critic.issues.map((issue) => `
      <tr>
        <td>${issue.source === 'rule' ? '规则' : '模型'}</td>
        <td>${escapeHtml(issue.type)}</td>
        <td><span class="chip ${SEVERITY_CLASS[issue.severity]}">${SEVERITY_LABEL[issue.severity]}</span></td>
        <td>${escapeHtml(issue.description)}${issue.suggestion ? `<div class="detail">建议：${escapeHtml(issue.suggestion)}</div>` : ''}</td>
      </tr>`).join('')
    : '<tr><td colspan="4" class="muted">没有界面评审问题。</td></tr>';

  return `
    <div class="explore-facts">
      <div><span class="label">状态</span><span><span class="chip ${statusClass}">${escapeHtml(statusLabel)}</span>${critic.reason ? ` ${escapeHtml(critic.reason)}` : ''}</span></div>
      <div><span class="label">模型</span><span>${escapeHtml(critic.providers.join('、') || '无')} · 冲突 ${critic.conflict ? '是' : '否'} · 最高只进需复核</span></div>
      <div><span class="label">成本</span><span>${critic.tokens} tokens · ${formatCost(critic.costUsd)}</span></div>
      <div><span class="label">产物</span><span><a href="${escapeHtml(critic.artifact ?? '')}">critic.json</a></span></div>
    </div>
    <div class="stats critic-stats">${scores}</div>
    <table class="checks">
      <thead><tr><th>模型</th><th>模型名</th><th>布局</th><th>美观</th><th>置信度</th><th>状态</th><th>缓存</th><th>输入/输出 tokens</th><th>成本</th></tr></thead>
      <tbody>${providerRows}</tbody>
    </table>
    <h3>界面评审问题</h3>
    <table class="checks">
      <thead><tr><th>来源</th><th>类型</th><th>严重度</th><th>问题</th></tr></thead>
      <tbody>${issueRows}</tbody>
    </table>`;
}

function renderRecordingAndTemporal(scene: SceneResult): string {
  const parts: string[] = [];
  if (scene.recording) {
    if (scene.recording.status === 'recorded' && scene.recording.video) {
      const keyframes = scene.recording.keyframes;
      parts.push(`
    <div class="facts">
      <div><span class="label">录屏</span><span><a href="${escapeHtml(scene.recording.video)}">video.webm</a>${scene.recording.warning ? ` <span class="muted">${escapeHtml(scene.recording.warning)}</span>` : ''}</span></div>
      <div><span class="label">关键帧</span><span>${keyframes.length} 张</span></div>
    </div>
    <video class="recording-video" controls preload="metadata" src="${escapeHtml(scene.recording.video)}"></video>`);
      if (keyframes.length > 0) {
        parts.push(`<div class="gallery keyframes">${keyframes.map((item, index) => `
      <figure><a href="${escapeHtml(item)}" target="_blank"><img src="${escapeHtml(item)}" alt="关键帧 ${index + 1}"></a><figcaption>关键帧 ${index + 1}</figcaption></figure>`).join('')}
    </div>`);
      }
    } else {
      parts.push(`<p class="muted">录屏失败：${escapeHtml(scene.recording.reason ?? '未知原因')}</p>`);
    }
  }
  if (scene.temporal) {
    const temporal = scene.temporal;
    parts.push(`
    <div class="facts">
      <div><span class="label">帧间检查</span><span>${escapeHtml(temporal.summary)}</span></div>
      <div><span class="label">异常</span><span>${temporal.anomalies.length} 项（高 ${temporal.anomalies.filter((item) => item.severity === 'high').length}）</span></div>
    </div>`);
    if (temporal.reason) parts.push(`<p class="muted">${escapeHtml(temporal.reason)}</p>`);
    if (temporal.anomalies.length > 0) {
      parts.push(`<ul class="reasons temporal-anomalies">${temporal.anomalies.map((item) => `<li><span class="tag ${item.severity === 'high' ? 'fail' : 'warn'}">${item.severity}</span>${escapeHtml(item.description)}</li>`).join('')}</ul>`);
    }
    if (temporal.samples.length > 0) {
      const frames = temporal.samples.flatMap((sample) => sample.frames);
      parts.push(`<details class="frames-wrap"><summary>帧序列（${frames.length} 帧）</summary><div class="gallery">${frames.map((frame) => `
        <figure><a href="${escapeHtml(frame.image)}" target="_blank"><img src="${escapeHtml(frame.image)}" alt="帧 ${frame.index}"></a><figcaption>帧 ${frame.index} · +${frame.timestampMs}ms</figcaption></figure>`).join('')}
      </div></details>`);
    }
    if (temporal.artifact) {
      parts.push(`<p class="muted">帧间数据：<a href="${escapeHtml(temporal.artifact)}">temporal.json</a></p>`);
    }
  }
  if (scene.visualTimeline) {
    const timeline = scene.visualTimeline;
    parts.push(`
    <div class="facts">
      <div><span class="label">视觉时序</span><span>${escapeHtml(timeline.summary)}</span></div>
      <div><span class="label">异常</span><span>${timeline.anomalies.length} 项（高 ${timeline.anomalies.filter((item) => item.severity === 'high').length}）</span></div>
    </div>`);
    if (timeline.reason) parts.push(`<p class="muted">${escapeHtml(timeline.reason)}</p>`);
    if (timeline.anomalies.length > 0) {
      parts.push(`<ul class="reasons timeline-anomalies">${timeline.anomalies.map((item) => `<li><span class="tag ${item.severity === 'high' ? 'fail' : 'warn'}">${item.severity}</span>${escapeHtml(item.description)}</li>`).join('')}</ul>`);
    }
    if (timeline.artifact) {
      parts.push(`<p class="muted">时序数据：<a href="${escapeHtml(timeline.artifact)}">timeline.json</a></p>`);
    }
  }
  if (scene.videoEvidence && (scene.videoEvidence.clips.length > 0 || scene.videoEvidence.warning)) {
    const evidence = scene.videoEvidence;
    const clipRows = evidence.clips.map((clip) => `
      <tr>
        <td>${escapeHtml(clip.id)}</td>
        <td><a href="${escapeHtml(clip.video)}">${escapeHtml(clip.video)}</a></td>
        <td>${EVIDENCE_SOURCE_LABELS[clip.source]} ${clip.timelineRun} 第 ${clip.frameIndex} 帧</td>
        <td>${(clip.startMs / 1000).toFixed(1)}s 起 · ${(clip.durationMs / 1000).toFixed(1)}s</td>
        <td>${escapeHtml(clip.anomalies.map((item) => `${item.kind}/${item.severity} 第 ${item.frameIndex} 帧（${(item.atMs / 1000).toFixed(2)}s）`).join('、'))}</td>
      </tr>`).join('');
    parts.push(`
    <div class="facts">
      <div><span class="label">视频证据</span><span>${evidence.clips.length} 个片段${evidence.warning ? ` <span class="muted">${escapeHtml(evidence.warning)}</span>` : ''}</span></div>
      <div><span class="label">拼图帧</span><span>${evidence.sheetFrames.length} 格</span></div>
    </div>`);
    if (clipRows) {
      parts.push(`<table class="checks"><thead><tr><th>片段</th><th>视频</th><th>对齐帧</th><th>时间窗</th><th>异常</th></tr></thead><tbody>${clipRows}</tbody></table>`);
    }
    if (evidence.contactSheet && evidence.sheetFrames.length > 0) {
      parts.push(`<figure class="video-evidence-sheet"><a href="${escapeHtml(evidence.contactSheet)}" target="_blank"><img src="${escapeHtml(evidence.contactSheet)}" alt="异常时刻多帧拼图"></a><figcaption>多帧拼图：${escapeHtml(evidence.sheetFrames.map((frame) => `第 ${frame.tile} 格=${EVIDENCE_SOURCE_LABELS[frame.source]} ${frame.timelineRun} 第 ${frame.frameIndex} 帧 @${(frame.atMs / 1000).toFixed(2)}s`).join('；'))}</figcaption></figure>`);
    }
    if (evidence.artifact) {
      parts.push(`<p class="muted">视频证据数据：<a href="${escapeHtml(evidence.artifact)}">clips.json</a></p>`);
    }
  }
  if (scene.temporalVlmAdvisory) {
    const advisory = scene.temporalVlmAdvisory;
    const providerRows = advisory.providers.map((provider) => (provider.status === 'ok'
      ? `<li><strong>${escapeHtml(provider.provider)}/${escapeHtml(provider.model)}</strong>：${escapeHtml(provider.summary ?? '（无观察结论）')}${(provider.issues ?? []).length > 0
        ? `<ul>${(provider.issues ?? []).map((issue) => `<li><span class="tag warn">${issue.severity}</span>${escapeHtml(issue.description)}</li>`).join('')}</ul>`
        : ''}</li>`
      : `<li><strong>${escapeHtml(provider.provider)}/${escapeHtml(provider.model)}</strong>：调用失败（${escapeHtml(provider.error ?? '未知错误')}）</li>`)).join('');
    parts.push(`
    <div class="facts">
      <div><span class="label">时序模型观察</span><span>${escapeHtml(advisory.status)}${advisory.reason ? ` · ${escapeHtml(advisory.reason)}` : ''}</span></div>
      <div><span class="label">定位</span><span>${escapeHtml(advisory.note)}</span></div>
    </div>`);
    if (providerRows) parts.push(`<ul class="reasons temporal-vlm-advisory">${providerRows}</ul>`);
    if (advisory.artifact) {
      parts.push(`<p class="muted">时序观察数据：<a href="${escapeHtml(advisory.artifact)}">temporal-vlm-advisory.json</a></p>`);
    }
  }
  if (scene.probeSeries) {
    const series = scene.probeSeries;
    parts.push(`
    <div class="facts">
      <div><span class="label">探针序列</span><span>${escapeHtml(series.summary)}</span></div>
      <div><span class="label">异常</span><span>${series.anomalies.length} 项（高 ${series.anomalies.filter((item) => item.severity === 'high').length}）</span></div>
    </div>`);
    if (series.reason) parts.push(`<p class="muted">${escapeHtml(series.reason)}</p>`);
    if (series.anomalies.length > 0) {
      parts.push(`<ul class="reasons timeline-anomalies">${series.anomalies.map((item) => `<li><span class="tag ${item.severity === 'high' ? 'fail' : 'warn'}">${item.severity}</span>${escapeHtml(item.description)}</li>`).join('')}</ul>`);
    }
    if (series.artifact) {
      parts.push(`<p class="muted">序列数据：<a href="${escapeHtml(series.artifact)}">probe-series.json</a></p>`);
    }
  }
  if (scene.replayConsistency) {
    const replay = scene.replayConsistency;
    parts.push(`
    <div class="facts">
      <div><span class="label">重放一致性</span><span>${escapeHtml(replay.summary)}</span></div>
      <div><span class="label">不一致</span><span>${replay.anomalies.length} 项（高 ${replay.anomalies.filter((item) => item.severity === 'high').length}）</span></div>
    </div>`);
    if (replay.reason) parts.push(`<p class="muted">${escapeHtml(replay.reason)}</p>`);
    if (replay.anomalies.length > 0) {
      parts.push(`<ul class="reasons timeline-anomalies">${replay.anomalies.map((item) => `<li><span class="tag ${item.severity === 'high' ? 'fail' : 'warn'}">${item.severity}</span>${escapeHtml(item.description)}</li>`).join('')}</ul>`);
    }
    if (replay.artifact) {
      parts.push(`<p class="muted">重放数据：<a href="${escapeHtml(replay.artifact)}">replay.json</a></p>`);
    }
  }
  if (scene.scriptedCheck) {
    const scripted = scene.scriptedCheck;
    const failedExpectations = scripted.expectations.filter((item) => item.status !== 'pass');
    parts.push(`
    <div class="facts">
      <div><span class="label">剧本断言</span><span>${escapeHtml(scripted.summary)}</span></div>
      <div><span class="label">不符合</span><span>${scripted.failed} 项（无法判定 ${scripted.errored}）· 异常 ${scripted.anomalies.length} 项（高 ${scripted.anomalies.filter((item) => item.severity === 'high').length}）</span></div>
    </div>`);
    if (scripted.reason) parts.push(`<p class="muted">${escapeHtml(scripted.reason)}</p>`);
    if (failedExpectations.length > 0) {
      parts.push(`<ul class="reasons timeline-anomalies">${failedExpectations.map((item) => `<li><span class="tag ${item.status === 'fail' ? 'fail' : 'warn'}">${item.status}</span>${escapeHtml(item.description)}${item.detail ? `：${escapeHtml(item.detail)}` : ''}</li>`).join('')}</ul>`);
    }
    if (scripted.anomalies.length > 0) {
      parts.push(`<ul class="reasons timeline-anomalies">${scripted.anomalies.map((item) => `<li><span class="tag ${item.severity === 'high' ? 'fail' : 'warn'}">${item.severity}</span>${escapeHtml(item.description)}</li>`).join('')}</ul>`);
    }
    if (scripted.artifact) {
      parts.push(`<p class="muted">剧本数据：<a href="${escapeHtml(scripted.artifact)}">scripted.json</a></p>`);
    }
  }
  return parts.length > 0 ? parts.join('') : '<p class="muted">本场景未开启录屏或帧间检查。</p>';
}

function renderProbesAndTraversals(scene: SceneResult): string {
  const parts: string[] = [];
  const probes = scene.probes ?? [];
  if (probes.length > 0) {
    parts.push(`<div class="facts">${probes.map((probe) => `
      <div><span class="label">探针 ${escapeHtml(probe.name)}</span><span>${probe.status === 'sampled'
        ? `${escapeHtml(probe.summary)}${probe.engine ? ` · 桥：${escapeHtml(probe.engine.name)} ${escapeHtml(engineBridgeLabel(probe.engine.bridge))}` : ''}${probe.artifact ? ` · <a href="${escapeHtml(probe.artifact)}">snapshot.json</a>` : ''}`
        : `失败：${escapeHtml(probe.error ?? '未知原因')}`}</span></div>${(probe.engine?.warnings ?? []).map((warning) => `
      <div><span class="label">桥提示</span><span>${escapeHtml(warning)}</span></div>`).join('')}`).join('')}
    </div>`);
  }
  for (const traversal of scene.traversals ?? []) {
    const is3d = traversal.dimension === '3d';
    const modeLabel = is3d
      ? (traversal.mode === 'vlm'
        ? 'VLM 目标驱动游历'
        : traversal.mode === 'path'
          ? `导航网格路径 ${escapeHtml(traversal.pathName ?? '-')}`
          : '导航网格随机游历')
      : (traversal.mode === 'path'
        ? `脚本路径 ${escapeHtml(traversal.pathName ?? '-')}`
        : '随机游历');
    parts.push(`
    <div class="facts">
      <div><span class="label">${is3d ? '3D 游历' : '2D 游历'}</span><span>${modeLabel} · ${traversal.status === 'completed' ? '完成' : '失败'}</span></div>
      <div><span class="label">步数 / 访问</span><span>${traversal.steps.length} 步 / ${traversal.visited} ${is3d ? '个导航节点' : '个可走瓦片'}</span></div>
      <div><span class="label">覆盖</span><span>${formatPercent(traversal.coverage)}</span></div>
    </div>
    <p class="muted">${escapeHtml(traversal.summary)}</p>`);
    if (traversal.vlm) {
      const vlm = traversal.vlm;
      const cost = vlm.costUsd === undefined ? '未计价' : `$${vlm.costUsd.toFixed(4)}`;
      parts.push(`<p class="muted">VLM 决策：目标「${escapeHtml(vlm.goal)}」· ${escapeHtml(vlm.provider)}/${escapeHtml(vlm.model)} · ${vlm.decisions.length} 次决策 / ${vlm.calls} 次调用（失败 ${vlm.errors}）· tokens ${vlm.inputTokens}/${vlm.outputTokens} · 成本 ${escapeHtml(cost)}</p>`);
      parts.push(`<ul class="reasons">${vlm.decisions.map((decision) => {
        const outcome = decision.done
          ? '结束探索'
          : decision.ok
            ? `目标 ${decision.target}（${(decision.route ?? []).join(' → ') || decision.target}，${decision.hops} 步）`
            : `目标 ${decision.target ?? '-'} 失败：${decision.error ?? '未知原因'}`;
        return `<li><span class="tag ${decision.ok ? 'ok' : 'warn'}">决策 ${decision.index}</span>${escapeHtml(outcome)} · ${escapeHtml(decision.thought)}${decision.screenshot ? ` · <a href="${escapeHtml(decision.screenshot)}">证据截图</a>` : ''}</li>`;
      }).join('')}</ul>`);
    }
    if (traversal.findings.length > 0) {
      parts.push(`<ul class="reasons traverse-findings">${traversal.findings.map((finding) => `<li><span class="tag ${finding.severity === 'high' ? 'fail' : 'warn'}">${finding.severity}</span>${escapeHtml(finding.kind)}：${escapeHtml(finding.description)}${finding.screenshot ? ` · <a href="${escapeHtml(finding.screenshot)}">证据截图</a>` : ''}</li>`).join('')}</ul>`);
    }
    if (traversal.artifact) {
      parts.push(`<p class="muted">游历数据：<a href="${escapeHtml(traversal.artifact)}">${escapeHtml(path.basename(traversal.artifact))}</a></p>`);
    }
  }
  return parts.length > 0 ? parts.join('') : '<p class="muted">本场景没有探针或游历数据。</p>';
}

function renderReviewExceptions(result: RunResult): string {
  const exceptions = result.reviewExceptions;
  if (!exceptions || !exceptions.enabled) return '';
  const chip = exceptions.status === 'applied' ? 'ok' : exceptions.status === 'invalid' ? 'bad' : 'muted';
  const applied = exceptions.applied.map((item) => `<li><strong>${escapeHtml(item.unit)}</strong> / ${escapeHtml(item.code)}${item.match ? `（match=${escapeHtml(item.match)}）` : ''} · ${escapeHtml(item.approvedBy)} · 到期 ${escapeHtml(item.expiresAt)} · <code>${escapeHtml(item.id)}</code></li>`).join('');
  const ignored = exceptions.ignored.map((item) => `<li>${escapeHtml(item.id ?? '-')}：${escapeHtml(item.reason)}</li>`).join('');
  return `<section class="scene">
    <div class="scene-head"><div><h2>签名例外</h2><p>只有未过期、签名有效且覆盖某复核单元全部 needs_review 原因的例外才会自动关闭；阻断与运行级门禁不可关闭。</p></div><span class="chip ${chip}">${escapeHtml(exceptions.status)}</span></div>
    <div class="facts">
      <div><span class="label">自动关闭</span><span>${exceptions.autoClose ? '开启' : '关闭（只审计）'}</span></div>
      <div><span class="label">已关闭单元</span><span>${exceptions.applied.length}</span></div>
      <div><span class="label">忽略条目</span><span>${exceptions.ignored.length}</span></div>
    </div>
    ${exceptions.reason ? `<p class="muted">说明：${escapeHtml(exceptions.reason)}</p>` : ''}
    ${applied ? `<h3>已关闭</h3><ul class="reasons">${applied}</ul>` : ''}
    ${ignored ? `<h3>忽略</h3><ul class="reasons">${ignored}</ul>` : ''}
    <p class="muted">边界：${escapeHtml(exceptions.boundary)}</p>
    <p class="muted">例外文件：<code>${escapeHtml(exceptions.file ?? '-')}</code> · 产物：<a href="${escapeHtml(result.artifacts.exceptionsJson ?? 'exceptions.json')}">exceptions.json</a></p>
  </section>`;
}

function renderSpec(result: RunResult): string {
  const spec = result.spec;
  if (!spec || !spec.enabled) return '';
  const chip = spec.status === 'approved' ? 'ok' : 'warn';
  const changed = spec.changedSections.length > 0
    ? `<p>变更 section：${spec.changedSections.map((name) => `<code>${escapeHtml(name)}</code>`).join('、')}</p>`
    : '';
  return `<section class="scene">
    <div class="scene-head"><div><h2>验证规格审批</h2><p>规则变更才需要重新审批；运行期只比对规则哈希，不重新执行历史证据。</p></div><span class="chip ${chip}">${escapeHtml(spec.status)}</span></div>
    <div class="facts">
      <div><span class="label">规则哈希</span><span class="mono">${escapeHtml(spec.rulesHash ?? '-')}</span></div>
      <div><span class="label">已批准哈希</span><span class="mono">${escapeHtml(spec.approvedHash ?? '-')}</span></div>
      <div><span class="label">审批</span><span>${escapeHtml(spec.approvedBy ?? '-')} · ${escapeHtml(spec.approvedAt ?? '-')}</span></div>
      <div><span class="label">过期</span><span>${escapeHtml(spec.expiresAt ?? '未设置')}</span></div>
      <div><span class="label">基线绑定</span><span>截图 ${spec.baselineBinding?.screenshots ?? 0} 个（已验证 ${spec.baselineBinding?.verifiedScreenshots ?? 0}）· 性能 ${spec.baselineBinding?.perf ?? 0} 个</span></div>
    </div>
    ${changed}
    ${spec.reason ? `<p class="muted">原因：${escapeHtml(spec.reason)}</p>` : ''}
    <p class="muted">边界：${escapeHtml(spec.boundary)}</p>
    <p class="muted">审批命令：<code>eyeguard spec-approve &lt;project&gt; --config &lt;配置&gt; --by &lt;审批人&gt;</code></p>
    <p class="muted">产物：<a href="${escapeHtml(result.artifacts.specJson ?? 'spec.json')}">spec.json</a></p>
  </section>`;
}

function renderConsensus(result: RunResult): string {
  const consensus = result.consensus;
  if (!consensus || !consensus.enabled) return '';
  const impactClass = consensus.verdictImpact === 'blocked' ? 'bad' : consensus.verdictImpact === 'needs_review' ? 'warn' : 'ok';
  const rows = consensus.groups.map((group) => {
    const label = group.description ? `${group.id}（${group.description}）` : group.id;
    const detectors = group.detectors.map((item) => `<div class="mono">${escapeHtml(`${item.kind}${item.scene ? `@${item.scene}` : ''}:${item.ref}`)} <span class="chip ${item.status === 'pass' ? 'ok' : item.status === 'fail' ? 'bad' : 'warn'}">${escapeHtml(item.status)}</span><div class="detail">${escapeHtml(item.detail)}</div></div>`).join('');
    return `<tr>
      <td>${escapeHtml(label)}</td>
      <td>${detectors}</td>
      <td><span class="chip ${group.status === 'pass' ? 'ok' : group.status === 'conflict' || group.status === 'fail' ? 'bad' : 'warn'}">${escapeHtml(group.status)}</span></td>
      <td>${escapeHtml(group.verdictImpact)}</td>
    </tr>`;
  }).join('');
  return `<section class="scene">
    <div class="scene-head"><div><h2>多检测器共识</h2><p>显式分组的检测器全员通过才通过；冲突或证据不完整一律不放行。</p></div><span class="chip ${impactClass}">门禁 ${escapeHtml(consensus.verdictImpact)}</span></div>
    <div class="facts">
      <div><span class="label">分组</span><span>${consensus.groups.length}</span></div>
      <div><span class="label">通过 / 失败 / 冲突 / 不完整</span><span>${consensus.passed} / ${consensus.failed} / ${consensus.conflicts} / ${consensus.incomplete}</span></div>
    </div>
    <p class="muted">边界：${escapeHtml(consensus.boundary)}</p>
    ${consensus.reasons.length > 0 ? `<ul class="reasons">${consensus.reasons.map((reason) => `<li>${escapeHtml(reason)}</li>`).join('')}</ul>` : ''}
    <table class="checks"><thead><tr><th>分组</th><th>检测器结论</th><th>状态</th><th>门禁影响</th></tr></thead><tbody>${rows}</tbody></table>
    <p class="muted">产物：<a href="${escapeHtml(result.artifacts.consensusJson ?? 'consensus.json')}">consensus.json</a></p>
  </section>`;
}

function renderSecurity(result: RunResult): string {
  const security = result.security;
  if (!security) return '';
  const impactClass = security.verdictImpact === 'blocked' ? 'bad' : security.verdictImpact === 'needs_review' ? 'warn' : 'ok';
  const scannerRows = security.scanners.map((scanner) => `<tr>
    <td class="mono">${escapeHtml(scanner.id)}</td>
    <td><span class="chip ${scanner.status === 'error' ? 'bad' : scanner.status === 'findings' ? 'warn' : scanner.status === 'skipped' ? 'muted' : 'ok'}">${escapeHtml(scanner.status)}</span></td>
    <td>${scanner.required ? '是' : '否'}</td>
    <td>${scanner.findingCount}</td>
    <td>${scanner.durationMs}ms</td>
    <td>${escapeHtml(scanner.reason ?? scanner.toolVersion ?? '-')}</td>
  </tr>`).join('');
  const findingRows = security.findings.map((item) => {
    const location = item.file
      ? `${item.file}${item.line ? `:${item.line}` : ''}`
      : item.url
        ? `${item.method ?? 'GET'} ${item.url}`
        : '-';
    return `<tr>
      <td><span class="chip ${item.severity === 'critical' || item.severity === 'high' ? 'bad' : item.severity === 'medium' ? 'warn' : 'muted'}">${escapeHtml(item.severity)}</span></td>
      <td>${escapeHtml(item.status)}</td>
      <td class="mono">${escapeHtml(`${item.scanner} / ${item.ruleId}`)}</td>
      <td class="mono">${escapeHtml(location)}</td>
      <td>${escapeHtml(item.title)}<div class="detail">${escapeHtml(item.description)}</div>${item.evidence ? `<div class="detail">证据：${escapeHtml(item.evidence)}</div>` : ''}</td>
      <td>${escapeHtml(item.remediation ?? '-')}</td>
    </tr>`;
  }).join('');
  return `<section class="scene security">
    <div class="scene-head"><div><h2>项目安全审查</h2><p>有限安全扫描与有授权动态测试，不构成零漏洞保证。</p></div><span class="chip ${impactClass}">门禁 ${escapeHtml(security.verdictImpact)}</span></div>
    <div class="facts">
      <div><span class="label">状态</span><span>${escapeHtml(security.status)} · ${escapeHtml(security.mode)}</span></div>
      <div><span class="label">目标</span><span class="mono">${escapeHtml(security.target ?? '未指定动态目标')}</span></div>
      <div><span class="label">沙箱</span><span>${escapeHtml(security.sandbox.mode)} · ${security.sandbox.available ? '可用' : '不可用'}</span></div>
      <div><span class="label">发现</span><span>开放 ${security.summary.open} / 已接受 ${security.summary.accepted} / 误报 ${security.summary.falsePositive}</span></div>
      <div><span class="label">严重度</span><span>critical ${security.summary.critical} / high ${security.summary.high} / medium ${security.summary.medium} / low ${security.summary.low} / info ${security.summary.info}</span></div>
      <div><span class="label">执行健康</span><span>扫描错误 ${security.summary.scannerErrors} / 必需缺失 ${security.summary.requiredMissing}</span></div>
    </div>
    <p class="muted">能力边界：扫描通过不代表项目没有漏洞，也不能保证发现未知漏洞；内置依赖基线不是实时完整漏洞库，SAST 与有限 DAST 不替代人工渗透测试；SSRF 回调必须人工核对服务端日志。</p>
    ${security.reasons.length > 0 ? `<ul class="reasons">${security.reasons.map((reason) => `<li>${escapeHtml(reason)}</li>`).join('')}</ul>` : ''}
    <h3>扫描器</h3>
    <table class="checks"><thead><tr><th>扫描器</th><th>状态</th><th>必需</th><th>发现数</th><th>耗时</th><th>说明</th></tr></thead><tbody>${scannerRows}</tbody></table>
    ${security.findings.length > 0 ? `<h3>安全发现</h3><table class="checks"><thead><tr><th>严重度</th><th>状态</th><th>扫描器 / 规则</th><th>位置</th><th>发现</th><th>修复建议</th></tr></thead><tbody>${findingRows}</tbody></table>` : ''}
    <p class="muted">产物：<a href="${escapeHtml(result.artifacts.securityJson ?? security.artifacts.json)}">security.json</a> · <a href="${escapeHtml(result.artifacts.securitySarif ?? security.artifacts.sarif)}">security.sarif</a>${result.artifacts.sbomJson ?? security.artifacts.sbom ? ` · <a href="${escapeHtml(result.artifacts.sbomJson ?? security.artifacts.sbom!)}">sbom.json</a>` : ''}</p>
  </section>`;
}

function renderGates(result: RunResult): string {
  const coverageDetails: string[] = [];
  if (result.coverage.requiredScenes.length > 0) {
    coverageDetails.push(`必需场景：${result.coverage.requiredScenes.join('、')}${result.coverage.missingScenes.length > 0 ? `（缺少 ${result.coverage.missingScenes.join('、')}）` : ''}`);
  }
  if (result.coverage.requiredCheckTypes.length > 0) {
    coverageDetails.push(`必需类型：${result.coverage.requiredCheckTypes.join('、')}${result.coverage.missingCheckTypes.length > 0 ? `（缺少 ${result.coverage.missingCheckTypes.join('、')}）` : ''}`);
  }
  if (result.coverage.requiredStates.length > 0) {
    coverageDetails.push(`必需状态：${result.coverage.requiredStates.join('、')}（缺少 ${result.coverage.missingStates.join('、')}）`);
  }
  for (const note of result.coverage.notes) coverageDetails.push(note);
  if (coverageDetails.length === 0) coverageDetails.push('未配置覆盖率要求。');
  const coverageConfigured = result.coverage.requiredScenes.length > 0
    || result.coverage.requiredCheckTypes.length > 0
    || result.coverage.requiredStates.length > 0;

  const limits = result.risk.limits;
  const configured = Object.values(limits).some((value) => value !== undefined);
  const riskDetails = [
    `确定性失败 ${result.risk.usage.deterministicFailures} · unknown ${result.risk.usage.unknown} · 视觉冲突 ${result.risk.usage.visualConflicts}`,
    configured ? (result.risk.passed ? '未超限' : result.risk.reasons.join('；')) : '未配置预算上限（仅统计）',
  ];

  return `
    <section class="gates">
      <div class="gate-card">
        <h2>覆盖率门禁 <span class="chip ${coverageConfigured ? (result.coverage.passed ? 'ok' : 'bad') : 'note'}">${coverageConfigured ? (result.coverage.passed ? '通过' : '未通过') : '未配置（仅记录）'}</span></h2>
        <ul class="gate-list">${coverageDetails.map((item) => `<li>${escapeHtml(item)}</li>`).join('')}</ul>
      </div>
      <div class="gate-card">
        <h2>风险预算 <span class="chip ${result.risk.passed ? 'ok' : 'bad'}">${configured ? (result.risk.passed ? '未超限' : '熔断') : '仅统计'}</span></h2>
        <ul class="gate-list">${riskDetails.map((item) => `<li>${escapeHtml(item)}</li>`).join('')}</ul>
      </div>
    </section>`;
}

const SEVERITY_LABEL: Record<IssueSeverity, string> = {
  low: '低',
  medium: '中',
  high: '高',
};

const SEVERITY_CLASS: Record<IssueSeverity, string> = {
  low: 'note',
  medium: 'warn',
  high: 'bad',
};

const SOURCE_LABEL: Record<string, string> = {
  autonomous: '自主发现',
  deterministic: '确定性',
  invariant: '不变式',
  chaos: '混沌发现',
};

const CHAOS_STRATEGY_LABEL: Record<string, string> = {
  composer: '组合动作',
  mutation: '输入变异',
  chaos_mode: '混沌模式',
  seam_probe: '接缝探测',
  llm_hypothesis: 'LLM 假设',
};

const CHAOS_STATUS_LABEL: Record<string, string> = {
  ran: '已完成',
  budget_exhausted: '预算耗尽',
  skipped: '跳过',
  refused: '拒绝执行',
  error: '执行异常',
};

const STRATEGY_STATUS_LABEL: Record<string, string> = {
  applied: '已应用',
  disabled: '未启用',
  no_sources: '无其它项目档案',
  no_hints: '档案不足以生成提示',
};

const STRATEGY_HINT_LABEL: Record<string, string> = {
  dead: '死控件提醒',
  failure: '失败提醒',
  success: '成功经验',
  input: '表单组合',
  sequence: '点击组合',
};

const EXPLORE_STATUS_LABEL: Record<string, string> = {
  explored: '已完成',
  budget_exhausted: '预算耗尽',
  failed: '失败',
  disabled: '未启用',
};

function renderExploreChange(change: ExplorerStepChange): string {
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

function renderExplore(result: RunResult): string {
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
          <span>复现：${bug.reproducible ? '<b class="ok-text">是</b>' : '否'}（${escapeHtml(bug.verification)}，${bug.attempts} 次重放）</span>
          <span>状态：${escapeHtml(bug.stateLabel)}</span>
          <span>历史：${bug.historyStatus === 'recurring'
            ? `复发（首见 ${escapeHtml(bug.historyFirstSeenRun ?? '-')}，第 ${bug.historyOccurrences ?? '-'} 次）`
            : bug.historyStatus === 'new' ? '新增' : '未记录'}</span>
          <span>指纹：<span class="mono">${escapeHtml(bug.fingerprint)}</span></span>
          <span>证据：<a href="${escapeHtml(bug.artifact)}">${escapeHtml(bug.artifact)}</a></span>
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
      <div><span class="label">状态图</span><span>${explore.states.length} 节点 · ${explore.edges.length} 迁移 · ${explore.steps.length} 步动作</span></div>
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

const CAUSAL_STATUS_LABEL: Record<string, string> = {
  ran: '已完成',
  error: '生成异常',
  disabled: '未启用',
  no_evidence: '无可用证据',
};

function renderCausal(result: RunResult): string {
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

function renderScene(scene: SceneResult, isVisual: boolean, projectType: string): string {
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

function renderAdapterDiffSection(result: RunResult): string {
  const report = result.adapterDiff;
  if (!report) return '';
  const rows = report.items.slice(0, 100).map((item) => `
    <tr>
      <td>${escapeHtml(adapterDiffKindLabel(item.kind))}</td>
      <td>${escapeHtml(item.scene)}</td>
      <td>${escapeHtml(item.name)}</td>
      <td><span class="chip ${item.status === 'same' ? 'ok' : item.status === 'error' ? 'bad' : 'warn'}">${escapeHtml(adapterDiffStatusLabel(item.status))}</span></td>
      <td class="mono">${item.changes.length}${item.truncated ? '（截断）' : ''}</td>
      <td>${item.afterArtifact ? `<a href="${escapeHtml(item.afterArtifact)}">${escapeHtml(item.afterArtifact)}</a>` : '-'}</td>
    </tr>`).join('');
  const details = report.items
    .filter((item) => item.status === 'changed' || item.status === 'error')
    .slice(0, 30)
    .map((item) => {
      const changes = item.changes.slice(0, 20).map((change) => {
        const label = { added: '新增', removed: '移除', changed: '修改' }[change.kind];
        return `<li><code>${escapeHtml(change.path)}</code> ${label}：${escapeHtml(change.before ?? '-')} → ${escapeHtml(change.after ?? '-')}</li>`;
      }).join('');
      return `<details><summary>${escapeHtml(adapterDiffKindLabel(item.kind))} / ${escapeHtml(item.scene)} / ${escapeHtml(item.name)}</summary>${item.error ? `<p>${escapeHtml(item.error)}</p>` : ''}<ul>${changes}</ul>${item.changes.length > 20 ? `<p class="muted">其余 ${item.changes.length - 20} 处变化见 JSON。</p>` : ''}${item.truncated ? '<p class="muted">差异内容超过展示上限，已在 JSON 中标记 truncated。</p>' : ''}</details>`;
    }).join('');
  return `
  <section class="explore">
    <header class="explore-head"><div><h2>适配器差异 <span class="chip note">对比上次运行</span></h2><p class="muted">参考运行：${escapeHtml(report.reference.runId ?? '无')} · 只报告，不改变三态结论</p></div></header>
    <div class="explore-facts">
      <div><span class="label">总计</span><span>${report.summary.total} 项</span></div>
      <div><span class="label">变化</span><span>相同 ${report.summary.same} · 有变化 ${report.summary.changed} · 新增 ${report.summary.added} · 移除 ${report.summary.removed}</span></div>
      <div><span class="label">边界</span><span>无参考 ${report.summary.noReference} · 读取失败 ${report.summary.errors}</span></div>
      <div><span class="label">产物</span><span><code>${escapeHtml(result.artifacts.adapterDiffJson ?? 'adapter-diffs.json')}</code></span></div>
    </div>
    <table class="checks">
      <thead><tr><th>类型</th><th>场景</th><th>名称</th><th>状态</th><th>变化数</th><th>当前证据</th></tr></thead>
      <tbody>${rows || '<tr><td colspan="6" class="muted">没有可比较的证据。</td></tr>'}</tbody>
    </table>
    ${details}
  </section>`;
}

function renderJointSection(result: RunResult): string {
  const joint = result.joint;
  if (!joint) return '';
  const scenarioHtml = joint.scenarios.map((scenario) => {
    const channelRows = scenario.channels.map((channel) => {
      const extracts = channel.extracts.length === 0
        ? '-'
        : channel.extracts.map((extract) => {
          if (extract.status !== 'ok') return `${escapeHtml(extract.name)}（失败）`;
          const value = extract.sensitive
            ? '已脱敏'
            : escapeHtml(truncate(
              typeof extract.value === 'string' ? extract.value : JSON.stringify(extract.value),
              120,
            ));
          return `${escapeHtml(extract.name)}=${value}`;
        }).join('<br>');
      return `<tr><td>${escapeHtml(channel.name)}</td><td>${escapeHtml(channel.adapter.name)}（${escapeHtml(channel.type)}）</td><td><span class="chip ${channel.verdict === 'pass' ? 'ok' : channel.verdict === 'blocked' ? 'bad' : 'warn'}">${verdictLabel(channel.verdict)}</span></td><td>${escapeHtml(channel.sceneNames.join('、'))}</td><td>${extracts}</td></tr>`;
    }).join('');
    const variableEntries = Object.entries(scenario.variables);
    const variableTable = variableEntries.length === 0 ? '' : `
      <h3>提取变量</h3>
      <table class="checks">
        <thead><tr><th>变量</th><th>值</th></tr></thead>
        <tbody>${variableEntries.map(([name, value]) => `<tr><td class="mono">${escapeHtml(name)}</td><td>${escapeHtml(truncate(typeof value === 'string' ? value : JSON.stringify(value), 200))}</td></tr>`).join('')}</tbody>
      </table>`;
    const checkRows = scenario.checks.map((check) => `
      <tr>
        <td class="mono">${escapeHtml(check.id)}</td>
        <td>${escapeHtml(check.type)}</td>
        <td><span class="chip ${check.status === 'pass' ? 'ok' : check.status === 'fail' ? 'bad' : 'muted'}">${check.status === 'pass' ? '通过' : check.status === 'fail' ? '失败' : escapeHtml(check.status)}</span></td>
        <td>${escapeHtml(check.description)}</td>
        <td class="detail">${escapeHtml(check.detail ?? '')}</td>
      </tr>`).join('');
    const checkTable = scenario.checks.length === 0 ? '' : `
      <h3>联合检查</h3>
      <table class="checks">
        <thead><tr><th>ID</th><th>类型</th><th>状态</th><th>检查项</th><th>详情</th></tr></thead>
        <tbody>${checkRows}</tbody>
      </table>`;
    const reasons = scenario.reasons.length > 0
      ? `<ul class="reasons">${scenario.reasons.map((reason) => `<li>${escapeHtml(reason)}</li>`).join('')}</ul>`
      : '';
    return `
      <section class="explore">
        <div class="explore-head">
          <div>
            <h2>联合场景：${escapeHtml(scenario.name)} <span class="badge ${verdictClass(scenario.verdict)}">${verdictLabel(scenario.verdict)}</span></h2>
            <p class="muted">${escapeHtml(scenario.startedAt)} · ${scenario.durationMs}ms</p>
          </div>
        </div>
        ${scenario.error ? `<p class="muted">执行错误：${escapeHtml(scenario.error)}</p>` : ''}
        ${reasons}
        <h3>通道</h3>
        <table class="checks">
          <thead><tr><th>通道</th><th>适配器</th><th>判定</th><th>场景</th><th>提取变量</th></tr></thead>
          <tbody>${channelRows}</tbody>
        </table>
        ${variableTable}
        ${checkTable}
      </section>`;
  }).join('');
  return `
  <section class="explore">
    <div class="explore-head">
      <div>
        <h2>多适配器联合场景</h2>
        <p class="muted">按顺序执行通道，后续通道可使用前序通道提取的变量；联合检查把通道与场景判定放在同一上下文中评估。</p>
      </div>
    </div>
    <div class="explore-facts">
      <div><span class="label">场景</span><span>${joint.scenarios.length}</span></div>
      <div><span class="label">提取变量</span><span>${joint.extracted}（失败 ${joint.extractionFailures}）</span></div>
    </div>
  </section>
  ${scenarioHtml}`;
}

function renderReview(result: RunResult): string {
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
<title>火眼验收报告 · ${escapeHtml(result.project)} · ${result.verdictLabel}</title>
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
    <div class="verdict ${verdictClass(result.verdict)}">${result.verdictLabel}</div>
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
