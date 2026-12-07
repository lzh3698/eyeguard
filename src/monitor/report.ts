import type { MonitorReport } from './types.js';

function label(verdict: string | null | undefined): string {
  if (verdict === 'pass') return '可发布';
  if (verdict === 'needs_review') return '需复核';
  if (verdict === 'blocked') return '阻断';
  if (verdict === 'error') return '执行异常';
  return '未运行';
}

export function renderMonitorConsole(report: MonitorReport): string {
  const lines: string[] = [];
  lines.push(`运行时监控 ${report.monitorId} · ${report.project}`);
  lines.push(`目标：${report.target}${report.targetOverridden ? '（命令行覆盖）' : ''}`);
  lines.push(`结论：${label(report.verdict)} · ${report.summary.runs} 轮（可发布 ${report.summary.pass} / 需复核 ${report.summary.needsReview} / 阻断 ${report.summary.blocked} / 异常 ${report.summary.errors}）`);
  if (report.summary.alerts > 0) {
    lines.push(`告警：${report.summary.alerts} 条（送达 ${report.summary.deliveredAlerts} / 失败 ${report.summary.deliveryFailures} / 直接采样 ${report.summary.consecutiveAlerts} 轮连续异常）`);
  } else {
    lines.push('告警：0 条');
  }
  if (report.summary.regressionScenes > 0) {
    lines.push(report.artifacts.regressionSeeds
      ? `回归种子：${report.summary.regressionScenes} 个场景已写入 ${report.artifacts.regressionSeeds}`
      : `回归种子：${report.summary.regressionScenes} 个场景仅记录在本次监控，未写入项目文件（--no-regression）`);
  }
  for (const round of report.rounds) {
    lines.push(`  #${round.index} ${label(round.verdict)} · ${round.durationMs}ms${round.runId ? ` · ${round.runId}` : ''}${round.error ? ` · ${round.error}` : ''}`);
  }
  for (const alert of report.alerts) {
    const delivery = alert.delivered === 'ok' ? '已送达' : alert.delivered === 'failed' ? `送达失败：${alert.deliveryError ?? '未知'}` : '未配置 Webhook';
    lines.push(`  ! 第 ${alert.round} 轮 ${alert.severity} · ${alert.message} · ${delivery}`);
  }
  lines.push(`产物：${report.artifacts.json} · ${report.artifacts.markdown}`);
  lines.push(`边界：${report.boundary}`);
  return lines.join('\n');
}

export function renderMonitorMarkdown(report: MonitorReport): string {
  const lines: string[] = [];
  lines.push(`# 运行时监控 ${report.monitorId}`);
  lines.push('');
  lines.push(`- 项目：${report.project}（${report.type}）`);
  lines.push(`- 目标：${report.target}${report.targetOverridden ? '（命令行覆盖）' : ''}`);
  lines.push(`- 配置：${report.configPath}`);
  lines.push(`- 状态：${report.status} · 结论：${label(report.verdict)}`);
  lines.push(`- 时间：${report.startedAt} → ${report.endedAt ?? '-'}（${report.durationMs}ms）`);
  if (report.webhookHost) lines.push(`- Webhook：${report.webhookHost}（只记录主机名）`);
  lines.push('');
  lines.push('## 汇总');
  lines.push('');
  lines.push('| 轮数 | 可发布 | 需复核 | 阻断 | 执行异常 | 告警 | 回归场景 |');
  lines.push('| --- | --- | --- | --- | --- | --- | --- |');
  lines.push(`| ${report.summary.runs} | ${report.summary.pass} | ${report.summary.needsReview} | ${report.summary.blocked} | ${report.summary.errors} | ${report.summary.alerts} | ${report.summary.regressionScenes} |`);
  lines.push('');
  lines.push('## 逐轮');
  lines.push('');
  lines.push('| # | 结论 | 耗时 | 场景 | 问题 | run_id | 证据目录 |');
  lines.push('| --- | --- | --- | --- | --- | --- | --- |');
  for (const round of report.rounds) {
    lines.push(`| ${round.index} | ${label(round.verdict)} | ${round.durationMs}ms | ${round.sceneCount} | ${round.issues} | ${round.runId ?? '-'} | ${round.runDir ?? '-'}${round.error ? `（${round.error}）` : ''} |`);
  }
  if (report.rounds.length === 0) lines.push('| - | - | - | - | - | - | - |');
  lines.push('');
  lines.push('## 告警');
  lines.push('');
  if (report.alerts.length === 0) {
    lines.push('本次监控没有触发告警。');
  } else {
    lines.push('| 轮 | 类型 | 严重度 | 说明 | 送达 |');
    lines.push('| --- | --- | --- | --- | --- |');
    for (const alert of report.alerts) {
      const delivery = alert.delivered === 'ok' ? '已送达' : alert.delivered === 'failed' ? `失败：${alert.deliveryError ?? '未知'}` : '未配置';
      lines.push(`| ${alert.round} | ${alert.kind} | ${alert.severity} | ${alert.message} | ${delivery} |`);
    }
  }
  lines.push('');
  lines.push('## 回归种子');
  lines.push('');
  if (report.regressionSeeds.length === 0) {
    lines.push('本次没有新增非通过场景。');
  } else {
    lines.push('| 场景 | 结论 | 次数 | 最近原因 |');
    lines.push('| --- | --- | --- | --- |');
    for (const seed of report.regressionSeeds) {
      lines.push(`| ${seed.scene} | ${label(seed.verdict)} | ${seed.occurrences} | ${seed.reasons[0] ?? '-'} |`);
    }
    if (!report.artifacts.regressionSeeds) {
      lines.push('');
      lines.push('> `--no-regression` 已关闭写入：以上场景只记录在本次监控报告中，未写入项目级回归种子文件。');
    }
  }
  lines.push('');
  lines.push('## 边界');
  lines.push('');
  lines.push(report.boundary);
  lines.push('');
  lines.push('运行时发现只作为回灌输入，不自动修改基线、不自动关闭缺陷，也不改变单次运行的既有三态结论。');
  return `${lines.join('\n')}\n`;
}
