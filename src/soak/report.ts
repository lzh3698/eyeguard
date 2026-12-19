import type { Verdict } from '../types.js';
import { escapeHtml, verdictLabel } from '../util.js';
import type { SoakReport, SoakRound, SoakStatus, SoakStopReason } from './types.js';

const MAX_REPORT_ROUNDS = 200;

const STATUS_LABELS: Record<SoakStatus, string> = {
  running: '进行中',
  completed: '已完成',
  stopped: '提前停止',
  interrupted: '已中断',
  paused: '分段暂停（可续跑）',
  failed: '失败',
};

const STOP_LABELS: Record<SoakStopReason, string> = {
  max_runs: '达到最大轮数',
  duration: '达到时间预算',
  stop_on_verdict: '触发结论停止条件',
  signal: '收到 SIGINT/SIGTERM',
  segment: '达到本段运行时长，等待 --resume 续跑',
  run_error: '单轮执行异常',
  internal_error: '编排内部异常',
};

function formatCost(value: number | undefined): string {
  return value === undefined ? '未计价' : `$${value.toFixed(6)}`;
}

function formatVerdict(value: Verdict | null | undefined): string {
  return value ? verdictLabel(value) : '-';
}

function roundIssueCount(round: SoakRound): string {
  return round.execution === 'error' ? `执行异常：${round.error ?? '未知错误'}` : String(round.issues);
}

export function renderSoakConsole(report: SoakReport): string {
  const lines: string[] = [];
  lines.push('');
  lines.push('=== 火眼 EyeGuard · 长时浸泡 ===');
  lines.push(`项目：${report.project} · 浸泡编号：${report.soakId}`);
  lines.push(`状态：${STATUS_LABELS[report.status]}${report.stopReason ? `（${STOP_LABELS[report.stopReason]}）` : ''}`);
  lines.push(`聚合结论：${formatVerdict(report.verdict)} · 不改写任何单次运行结论或批准基线`);
  lines.push(
    `轮次：${report.summary.totalRounds}（可发布 ${report.summary.pass} / 需复核 ${report.summary.needsReview} / 阻断 ${report.summary.blocked} / 执行异常 ${report.summary.errors}）`,
  );
  lines.push(
    `趋势：结论切换 ${report.summary.verdictChanges} 次 · 恢复 ${report.summary.recoveredRuns} 次 · 最长连续非通过 ${report.summary.maxNonPassStreak} 轮`,
  );
  if (report.summary.runDurationMs) {
    const stats = report.summary.runDurationMs;
    lines.push(`单轮耗时：平均 ${stats.avg}ms · p95 ${stats.p95}ms · 最大 ${stats.max}ms`);
  }
  if (report.summary.runnerRssMb) {
    const stats = report.summary.runnerRssMb;
    const growth = report.summary.runnerRssGrowthMb;
    lines.push(
      `编排进程 RSS：平均 ${stats.avg}MB · 最大 ${stats.max}MB${growth === undefined ? '' : ` · 首末变化 ${growth >= 0 ? '+' : ''}${growth}MB`}（不含目标服务与浏览器子进程）`,
    );
  }
  if (report.summary.perfP95MaxMs !== undefined) {
    lines.push(`性能 p95：各轮最高 ${report.summary.perfP95MaxMs}ms`);
  }
  lines.push(
    `成本：${formatCost(report.summary.costUsd)} · 未计价调用 ${report.summary.unpricedCalls}${report.summary.costComplete ? '' : '（合计不完整）'}`,
  );
  lines.push(`生命周期：${report.plan.lifecycle === 'per_run' ? '每轮启动并回收 start_command' : '使用外部常驻服务，本工具不启动/停止目标'}`);
  lines.push('基线策略：仅候选，不自动建立或替换批准基线');
  for (const round of report.rounds.slice(0, 20)) {
    lines.push(
      `#${round.index} ${round.runId ?? '执行异常'} · ${formatVerdict(round.verdict)} · ${round.durationMs}ms · 问题 ${roundIssueCount(round)}`,
    );
  }
  if (report.rounds.length > 20) lines.push(`… 其余 ${report.rounds.length - 20} 轮见报告`);
  if (report.error) lines.push(`错误：${report.error}`);
  lines.push(`数据：${report.artifacts.json}`);
  lines.push(`Markdown：${report.artifacts.markdown}`);
  lines.push(`HTML：${report.artifacts.html}`);
  lines.push('');
  return lines.join('\n');
}

function markdownCell(value: string): string {
  return value.replace(/\|/g, '\\|').replace(/\r?\n/g, '<br>');
}

export function renderSoakMarkdown(report: SoakReport): string {
  const lines: string[] = [];
  lines.push('# 火眼 EyeGuard · 长时浸泡报告');
  lines.push('');
  lines.push(`- 项目：${report.project}`);
  lines.push(`- 浸泡编号：${report.soakId}`);
  lines.push(`- 状态：${STATUS_LABELS[report.status]}${report.stopReason ? `（${STOP_LABELS[report.stopReason]}）` : ''}`);
  lines.push(`- 聚合结论：${formatVerdict(report.verdict)}`);
  lines.push(`- 开始：${report.startedAt}`);
  lines.push(`- 结束：${report.endedAt ?? '进行中'}`);
  lines.push(`- 总耗时：${report.durationMs}ms`);
  lines.push('');
  lines.push('> 本报告只聚合逐轮运行证据，不回写单次三态结论、不建立或替换批准基线。');
  lines.push('');
  lines.push('## 执行计划');
  lines.push('');
  lines.push(`- 最大轮数：${report.plan.maxRuns ?? '不限'}`);
  lines.push(`- 时间上限：${report.plan.durationMs === null ? '不限' : `${report.plan.durationMs}ms`}`);
  lines.push(`- 轮间间隔：${report.plan.intervalMs}ms`);
  lines.push(`- 结论停止条件：${report.plan.stopOnVerdict ? (report.plan.stopOnVerdict === 'block' ? '阻断' : '需复核') : '无'}`);
  lines.push(`- 场景：${report.plan.scene ?? '全部'}`);
  lines.push(`- 生命周期：${report.plan.lifecycle === 'per_run' ? '每轮启动并回收 start_command（含冷启动）' : '外部常驻服务（本工具不管理目标生命周期）'}`);
  lines.push('- 基线策略：仅候选，不自动建立或替换批准基线');
  lines.push('');
  lines.push('## 汇总');
  lines.push('');
  lines.push('| 指标 | 值 |');
  lines.push('| --- | --- |');
  lines.push(`| 总轮数 | ${report.summary.totalRounds} |`);
  lines.push(`| 可发布 / 需复核 / 阻断 | ${report.summary.pass} / ${report.summary.needsReview} / ${report.summary.blocked} |`);
  lines.push(`| 执行异常 | ${report.summary.errors} |`);
  lines.push(`| 问题总数 | ${report.summary.issues} |`);
  lines.push(`| 结论切换 / 恢复 / 最长连续非通过 | ${report.summary.verdictChanges} / ${report.summary.recoveredRuns} / ${report.summary.maxNonPassStreak} |`);
  if (report.summary.runDurationMs) {
    const stats = report.summary.runDurationMs;
    lines.push(`| 单轮耗时 min / avg / p95 / max | ${stats.min} / ${stats.avg} / ${stats.p95} / ${stats.max} ms |`);
  }
  if (report.summary.runnerRssMb) {
    const stats = report.summary.runnerRssMb;
    lines.push(`| 编排进程 RSS min / avg / p95 / max | ${stats.min} / ${stats.avg} / ${stats.p95} / ${stats.max} MB |`);
    lines.push(`| 编排进程 RSS 首末变化 | ${report.summary.runnerRssGrowthMb ?? '-'} MB |`);
  }
  lines.push(`| 各轮性能 p95 最高值 | ${report.summary.perfP95MaxMs ?? '-'} ms |`);
  lines.push(`| 已计价成本 / 未计价调用 | ${formatCost(report.summary.costUsd)} / ${report.summary.unpricedCalls} |`);
  lines.push('');
  lines.push('RSS 仅统计 soak 编排进程，不包含目标服务、浏览器或设备子进程；未计价调用存在时成本合计不完整。');
  lines.push('');
  lines.push('## 逐轮证据');
  lines.push('');
  lines.push('| # | 运行编号 | 结论 | 场景 | 问题 | 耗时 | 成本 | RSS | 产物 |');
  lines.push('| --- | --- | --- | --- | --- | --- | --- | --- | --- |');
  for (const round of report.rounds.slice(0, MAX_REPORT_ROUNDS)) {
    const artifact = round.resultJson ? `\`${markdownCell(round.resultJson)}\`` : '-';
    lines.push(
      `| ${round.index} | ${markdownCell(round.runId ?? '执行异常')} | ${formatVerdict(round.verdict)} | ${round.sceneCount} | ${markdownCell(roundIssueCount(round))} | ${round.durationMs}ms | ${formatCost(round.costUsd)} | ${round.runnerRssMb}MB | ${artifact} |`,
    );
  }
  if (report.rounds.length > MAX_REPORT_ROUNDS) {
    lines.push('');
    lines.push(`仅展示前 ${MAX_REPORT_ROUNDS} 轮；完整 ${report.rounds.length} 轮见 soak.json。`);
  }
  if (report.error) {
    lines.push('');
    lines.push('## 错误');
    lines.push('');
    lines.push(report.error);
  }
  lines.push('');
  return lines.join('\n');
}

export function renderSoakHtml(report: SoakReport): string {
  const rows = report.rounds.slice(0, MAX_REPORT_ROUNDS).map((round) => `
    <tr>
      <td>${round.index}</td>
      <td class="mono">${escapeHtml(round.runId ?? '执行异常')}</td>
      <td>${escapeHtml(formatVerdict(round.verdict))}</td>
      <td>${round.sceneCount}</td>
      <td>${escapeHtml(roundIssueCount(round))}</td>
      <td>${round.durationMs}ms</td>
      <td>${escapeHtml(formatCost(round.costUsd))}</td>
      <td>${round.runnerRssMb}MB</td>
      <td class="mono">${escapeHtml(round.resultJson ?? '-')}</td>
    </tr>`).join('');
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>火眼 EyeGuard · 长时浸泡 · ${escapeHtml(report.project)}</title>
  <style>
    body{font-family:system-ui,"Microsoft YaHei",sans-serif;margin:32px;color:#172033;background:#f6f8fc}
    main{max-width:1280px;margin:auto;background:white;padding:28px;border-radius:12px;box-shadow:0 8px 30px #1e293b14}
    h1{margin-top:0}.muted{color:#64748b}.notice{padding:12px 16px;background:#eef2ff;border-left:4px solid #6366f1}
    .cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:12px;margin:20px 0}
    .card{border:1px solid #e2e8f0;border-radius:8px;padding:14px}.card b{display:block;font-size:22px;margin-top:6px}
    table{width:100%;border-collapse:collapse;font-size:13px}th,td{text-align:left;padding:9px;border-bottom:1px solid #e2e8f0;vertical-align:top}
    th{background:#f8fafc}.mono{font-family:ui-monospace,Consolas,monospace;word-break:break-all}.scroll{overflow:auto}
  </style>
</head>
<body>
<main>
  <h1>火眼 EyeGuard · 长时浸泡报告</h1>
  <p class="muted">${escapeHtml(report.project)} · ${escapeHtml(report.soakId)} · ${escapeHtml(report.startedAt)}</p>
  <p class="notice">本报告只聚合逐轮证据，不回写单次三态结论，不建立或替换批准基线。</p>
  <div class="cards">
    <div class="card">状态<b>${escapeHtml(STATUS_LABELS[report.status])}</b></div>
    <div class="card">聚合结论<b>${escapeHtml(formatVerdict(report.verdict))}</b></div>
    <div class="card">总轮数<b>${report.summary.totalRounds}</b></div>
    <div class="card">阻断 / 异常<b>${report.summary.blocked} / ${report.summary.errors}</b></div>
    <div class="card">结论切换<b>${report.summary.verdictChanges}</b></div>
    <div class="card">最长连续非通过<b>${report.summary.maxNonPassStreak}</b></div>
  </div>
  <h2>执行计划与趋势</h2>
  <ul>
    <li>停止原因：${escapeHtml(report.stopReason ? STOP_LABELS[report.stopReason] : '进行中')}</li>
    <li>轮数 / 时间上限：${report.plan.maxRuns ?? '不限'} / ${report.plan.durationMs === null ? '不限' : `${report.plan.durationMs}ms`}；间隔 ${report.plan.intervalMs}ms</li>
    <li>生命周期：${report.plan.lifecycle === 'per_run' ? '每轮启动并回收 start_command' : '外部常驻服务'}</li>
    <li>基线策略：仅候选，不自动建立或替换批准基线</li>
    <li>单轮耗时：${report.summary.runDurationMs ? `平均 ${report.summary.runDurationMs.avg}ms，p95 ${report.summary.runDurationMs.p95}ms，最大 ${report.summary.runDurationMs.max}ms` : '-'}</li>
    <li>编排进程 RSS：${report.summary.runnerRssMb ? `平均 ${report.summary.runnerRssMb.avg}MB，最大 ${report.summary.runnerRssMb.max}MB，首末变化 ${report.summary.runnerRssGrowthMb ?? '-'}MB` : '-'}（不含子进程）</li>
    <li>成本：${escapeHtml(formatCost(report.summary.costUsd))}；未计价调用 ${report.summary.unpricedCalls}</li>
  </ul>
  <h2>逐轮证据</h2>
  <div class="scroll"><table>
    <thead><tr><th>#</th><th>运行编号</th><th>结论</th><th>场景</th><th>问题</th><th>耗时</th><th>成本</th><th>RSS</th><th>结果产物</th></tr></thead>
    <tbody>${rows}</tbody>
  </table></div>
  ${report.rounds.length > MAX_REPORT_ROUNDS ? `<p class="muted">仅展示前 ${MAX_REPORT_ROUNDS} 轮，完整数据见 soak.json。</p>` : ''}
  ${report.error ? `<h2>错误</h2><pre>${escapeHtml(report.error)}</pre>` : ''}
  <p class="muted mono">${escapeHtml(report.artifacts.json)}</p>
</main>
</body>
</html>`;
}
