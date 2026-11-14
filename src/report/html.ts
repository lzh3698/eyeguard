import type { CheckStatus, RunResult, SceneResult, Verdict } from '../types.js';
import { escapeHtml, formatPercent, truncate, verdictLabel } from '../util.js';

const STATUS_LABEL: Record<CheckStatus, string> = {
  pass: '通过',
  fail: '失败',
  unknown: '未知',
  manual: '人工',
  uncompiled: '未编译',
  not_run: '未执行',
};

const STATUS_CLASS: Record<CheckStatus, string> = {
  pass: 'ok',
  fail: 'bad',
  unknown: 'warn',
  manual: 'note',
  uncompiled: 'bad',
  not_run: 'muted',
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

function renderCapture(scene: SceneResult): string {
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

function renderScene(scene: SceneResult): string {
  const reasons = scene.reasons.length > 0
    ? `<ul class="reasons">${scene.reasons.map((reason) => `<li>${escapeHtml(reason)}</li>`).join('')}</ul>`
    : '';
  const baselineText = scene.baseline.approvedAt
    ? `已批准 · ${escapeHtml(scene.baseline.approvedAt)}${scene.baseline.approvedBy ? ` · ${escapeHtml(scene.baseline.approvedBy)}` : ''}`
    : escapeHtml(scene.baseline.status);
  const diffText = scene.diff.status === 'compared'
    ? `${formatPercent(scene.diff.ratio)} <span class="muted">/ 阈值 ${formatPercent(scene.diff.threshold)}</span>`
    : escapeHtml(scene.diff.message ?? scene.diff.status);

  return `
  <article class="scene ${verdictClass(scene.verdict)}">
    <header class="scene-head">
      <div>
        <h2>${escapeHtml(scene.name)}</h2>
        <p class="muted">${escapeHtml(scene.startedAt)} · ${scene.durationMs}ms${scene.error ? ` · ${escapeHtml(truncate(scene.error, 200))}` : ''}</p>
      </div>
      <span class="badge ${verdictClass(scene.verdict)}">${verdictLabel(scene.verdict)}</span>
    </header>
    ${reasons}
    <div class="facts">
      <div><span class="label">基线</span><span>${baselineText}</span></div>
      <div><span class="label">像素差异</span><span>${diffText}</span></div>
      <div><span class="label">检查项</span><span>${scene.checks.length} 项</span></div>
    </div>
    <h3>检查项</h3>
    ${renderChecks(scene)}
    <h3>采集</h3>
    ${renderCapture(scene)}
    <h3>三图对比</h3>
    ${renderGallery(scene)}
    <details class="actions-wrap">
      <summary>动作序列（${scene.actions.length} 步）</summary>
      ${renderActions(scene)}
    </details>
  </article>`;
}

export function renderHtml(result: RunResult): string {
  const reasons = result.reasons.length > 0
    ? `<section class="reasons-panel"><h2>${result.verdict === 'pass' ? '说明' : '结论原因'}</h2><ul class="reasons">${result.reasons.map((reason) => `<li>${escapeHtml(reason)}</li>`).join('')}</ul></section>`
    : '';
  const stats = [
    { label: '场景', value: `${result.summary.passed} / ${result.summary.needsReview} / ${result.summary.blocked}`, hint: '通过 / 需复核 / 阻断' },
    { label: '确定性失败', value: String(result.summary.deterministicFailures) },
    { label: '控制台错误', value: String(result.summary.consoleErrors) },
    { label: '网络失败', value: String(result.summary.networkFailures) },
    { label: '差异超阈值', value: String(result.summary.diffExceeded) },
    { label: '未编译 / unknown', value: `${result.summary.uncompiled} / ${result.summary.unknown}` },
    { label: '待人工主观项', value: String(result.summary.manualChecks) },
  ];
  const statCards = stats.map((stat) => `
    <div class="stat">
      <div class="stat-value">${escapeHtml(stat.value)}</div>
      <div class="stat-label">${escapeHtml(stat.label)}</div>
      ${stat.hint ? `<div class="stat-hint">${escapeHtml(stat.hint)}</div>` : ''}
    </div>`).join('');

  const sceneHtml = result.scenes.length > 0
    ? result.scenes.map(renderScene).join('')
    : '<section class="scene"><p class="muted">本次运行没有完成任何场景。</p></section>';

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>火眼 P0 报告 · ${escapeHtml(result.project)} · ${result.verdictLabel}</title>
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
footer{border-top:1px solid var(--line);color:var(--muted);font-size:12px;padding:22px 0 40px}
footer p{margin:6px 0}
.muted{color:var(--muted)}
@media (max-width:640px){
  .wrap{padding:0 14px}
  .hero{padding:20px}
  .scene{padding:18px 16px}
  .scene-head{flex-direction:column}
}
</style>
</head>
<body>
<header class="top">
  <div class="wrap">
    <div class="brand">火眼 <span>EyeGuard · P0</span></div>
    <div class="run" title="${escapeHtml(result.runId)}">${escapeHtml(result.runId)}</div>
  </div>
</header>
<main class="wrap">
  <section class="hero ${verdictClass(result.verdict)}">
    <div class="kicker">确定性基线验收报告</div>
    <h1>${escapeHtml(result.project)}</h1>
    <div class="verdict ${verdictClass(result.verdict)}">${result.verdictLabel}</div>
    <p class="meta">
      ${escapeHtml(result.createdAt)} ·
      Node ${escapeHtml(result.environment.node)} · ${escapeHtml(result.environment.platform)} ·
      ${escapeHtml(result.environment.browser)} · ${result.environment.viewport[0]}x${result.environment.viewport[1]} ·
      配置快照 <code>${escapeHtml(result.artifacts.configSnapshot)}</code>
    </p>
  </section>
  <section class="stats">${statCards}</section>
  ${reasons}
  ${sceneHtml}
</main>
<footer>
  <div class="wrap">
    <p>可发布 = 确定性检查全过 + 无控制台/网络错误 + 基线已批准且差异未超阈值 + 无 unknown/uncompiled。</p>
    <p>需复核 = 候选基线、差异超阈值、unknown、比对异常；阻断 = 断言失败、控制台/网络错误、未编译检查项、运行失败。</p>
    <p>P0 未包含视觉模型投票、AI 自主探索、混沌探索、游戏探针与 MCP。报告中的「人工」项不参与自动结论，需人工终审。</p>
  </div>
</footer>
</body>
</html>`;
}
