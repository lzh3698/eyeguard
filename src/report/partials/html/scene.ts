// HTML 报告场景级区块：采集、检查、视觉、录屏、探针。拆分自 report/html.ts，输出必须逐字节稳定（见 test/report-golden.test.ts）。
import type {
  SceneResult,
} from '../../../types.js';
import path from 'node:path';
import { escapeHtml, formatPercent, truncate } from '../../../util.js';
import { engineBridgeLabel } from '../../../probe/engines.js';
import { EVIDENCE_SOURCE_LABELS } from '../../../record/video-evidence.js';
import { STATUS_LABEL, VISION_LABEL, VISION_CLASS, formatCost, describePerfBaseline, STATUS_CLASS, SEVERITY_LABEL, SEVERITY_CLASS } from './common.js';

export function renderGallery(scene: SceneResult): string {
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

export function renderDesktop(scene: SceneResult): string {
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

export function renderCapture(scene: SceneResult): string {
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

export function renderChecks(scene: SceneResult): string {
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

export function renderActions(scene: SceneResult): string {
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

export function renderAdapterEvidence(scene: SceneResult): string {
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

export function renderVision(scene: SceneResult): string {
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

export function renderCritic(scene: SceneResult): string {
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

export function renderRecordingAndTemporal(scene: SceneResult): string {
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

export function renderProbesAndTraversals(scene: SceneResult): string {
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

