import type { FormalCheckStatus, FormalReport } from './types.js';

function label(status: FormalCheckStatus): string {
  if (status === 'pass') return '通过';
  if (status === 'needs_review') return '需复核';
  return '阻塞';
}

export function renderFormalConsole(report: FormalReport): string {
  const lines: string[] = [];
  lines.push(`形式化模型检查 · ${report.project}`);
  lines.push(`生成时间：${report.generatedAt}`);
  if (report.toolchain.available) {
    lines.push(`工具链：Java ${report.toolchain.javaPath ?? '未知'}`);
    lines.push(`TLA+：${report.toolchain.jarPath ?? '未知'}${report.toolchain.tlcVersion ? `（TLC ${report.toolchain.tlcVersion}）` : ''}`);
  } else {
    lines.push(`工具链：不可用${report.toolchain.missing ? ` —— ${report.toolchain.missing}` : ''}`);
  }
  lines.push('');
  lines.push(`模型检查：${report.checks.length} 项 · 通过 ${report.checks.filter((check) => check.status === 'pass').length} · 需复核 ${report.checks.filter((check) => check.status === 'needs_review').length} · 阻塞 ${report.checks.filter((check) => check.status === 'blocked').length}`);
  lines.push('');
  for (const check of report.checks) {
    lines.push(`[${label(check.status)}] ${check.title}（${check.source}）`);
    lines.push(`  ${check.reason}`);
    if (check.stats?.distinctStates !== undefined || check.stats?.depth !== undefined) {
      const parts: string[] = [];
      if (check.stats.distinctStates !== undefined) parts.push(`可达状态 ${check.stats.distinctStates}`);
      if (check.stats.generatedStates !== undefined) parts.push(`生成状态 ${check.stats.generatedStates}`);
      if (check.stats.depth !== undefined) parts.push(`深度 ${check.stats.depth}`);
      lines.push(`  ${parts.join(' · ')}`);
    }
    if (check.declaredStates !== undefined) {
      lines.push(`  声明状态 ${check.declaredStates}`);
    }
    if (check.findings && check.findings.length > 0) {
      for (const finding of check.findings.slice(0, 6)) lines.push(`  - ${finding}`);
    }
    if (check.trace && check.trace.length > 0) {
      lines.push('  反例轨迹：');
      for (const traceLine of check.trace.slice(0, 12)) lines.push(`    ${traceLine}`);
    }
    lines.push('');
  }
  if (report.reasons.length > 0) {
    lines.push('需要复核的原因：');
    for (const reason of report.reasons) lines.push(`  - ${reason}`);
    lines.push('');
  }
  lines.push(`边界：${report.boundary}`);
  lines.push(`结论：${label(report.verdict)}${report.verdict === 'pass' ? '：已声明的有限模型未找到反例，不等于实现代码已被证明' : ''}`);
  return lines.join('\n');
}

export function renderFormalMarkdown(report: FormalReport): string {
  const lines: string[] = [];
  lines.push(`# 形式化模型检查报告 · ${report.project}`);
  lines.push('');
  lines.push(`- 生成时间：${report.generatedAt}`);
  lines.push(`- 结论：**${label(report.verdict)}**`);
  lines.push(`- 工具链：${report.toolchain.available ? '可用' : '不可用'}${report.toolchain.tlcVersion ? `（TLC ${report.toolchain.tlcVersion}）` : ''}`);
  lines.push('');
  lines.push('| 状态 | 检查项 | 来源 | 说明 |');
  lines.push('| --- | --- | --- | --- |');
  for (const check of report.checks) {
    lines.push(`| ${label(check.status)} | ${check.title.replace(/\|/g, '\\|')} | ${check.source} | ${check.reason.replace(/\|/g, '\\|')} |`);
  }
  lines.push('');
  for (const check of report.checks) {
    if ((check.findings && check.findings.length > 0) || (check.trace && check.trace.length > 0)) {
      lines.push(`## ${check.title}`);
      lines.push('');
      for (const finding of check.findings ?? []) lines.push(`- ${finding}`);
      if (check.trace && check.trace.length > 0) {
        lines.push('');
        lines.push('```');
        for (const traceLine of check.trace.slice(0, 40)) lines.push(traceLine);
        lines.push('```');
      }
      lines.push('');
    }
  }
  if (report.reasons.length > 0) {
    lines.push('## 需要复核');
    lines.push('');
    for (const reason of report.reasons) lines.push(`- ${reason}`);
    lines.push('');
  }
  lines.push('## 边界');
  lines.push('');
  lines.push(report.boundary);
  lines.push('');
  return lines.join('\n');
}
