import path from 'node:path';
import type { RunResult } from '../types.js';

export function renderConsoleSummary(result: RunResult, runDir: string): string {
  const lines: string[] = [];
  lines.push('');
  lines.push('=== 火眼 EyeGuard · P1 ===');
  lines.push(`项目：${result.project}`);
  lines.push(`结论：${result.verdictLabel}`);
  lines.push(
    `场景：${result.summary.sceneCount}（通过 ${result.summary.passed} / 需复核 ${result.summary.needsReview} / 阻断 ${result.summary.blocked}）`,
  );
  const issueCount = result.summary.deterministicFailures
    + result.summary.consoleErrors
    + result.summary.networkFailures
    + result.summary.uncompiled
    + result.summary.diffExceeded;
  lines.push(`问题：${issueCount} 项 · 待人工主观项 ${result.summary.manualChecks} 项`);
  if (result.vision.enabled || result.summary.visionChecks > 0) {
    const cost = result.vision.costUsd === undefined ? '未配置单价' : `$${result.vision.costUsd.toFixed(6)}`;
    lines.push(
      `视觉：${result.summary.visionChecks} 项检查（通过 ${result.vision.passed} / 失败 ${result.vision.failed} / 未知 ${result.vision.unknown} / 冲突 ${result.vision.conflicts}）· 调用 ${result.vision.providerCalls}（缓存 ${result.vision.cachedCalls} / 错误 ${result.vision.providerErrors}）· 成本 ${cost}`,
    );
  }
  lines.push(`覆盖率门禁：${result.coverage.passed ? '通过' : '未通过'} · 风险预算：${result.risk.passed ? '未超限' : '熔断'}`);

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
