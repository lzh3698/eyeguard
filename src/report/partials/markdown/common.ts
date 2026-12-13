// Markdown 报告共享标签与格式化工具。拆分自 report/markdown.ts，输出必须逐字节稳定（见 test/report-golden.test.ts）。
import type {
  CheckStatus,
  ExplorerStepChange,
  PerfBaselineComparison,
  SceneResult,
  VisionVerdict,
} from '../../../types.js';
import { escapeHtml, truncate, verdictLabel } from '../../../util.js';

export const CHECK_STATUS_LABEL: Record<CheckStatus, string> = {
  pass: '通过',
  fail: '失败',
  unknown: '未知',
  manual: '人工',
  uncompiled: '未编译',
  not_run: '未执行',
  not_applicable: '不适用',
};

export const VISION_LABEL: Record<VisionVerdict, string> = {
  pass: '通过',
  fail: '失败',
  unknown: '未知',
};

export function formatCost(value: number | undefined): string {
  return value === undefined ? '未配置单价' : `$${value.toFixed(6)}`;
}

export function describePerfBaseline(baseline: PerfBaselineComparison): string {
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

export function sceneHeading(scene: SceneResult): string {
  const joint = scene.jointScenario
    ? `（联合 ${scene.jointScenario} / ${scene.jointChannel ?? '-'}）`
    : '';
  return `## 场景：${scene.name}${joint} — ${verdictLabel(scene.verdict)}`;
}

export function formatJointValue(value: unknown): string {
  try {
    const text = typeof value === 'string' ? value : JSON.stringify(value);
    return truncate(String(text), 160).replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
  } catch {
    return truncate(String(value), 160).replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
  }
}

export function markdownCell(value: string): string {
  return escapeHtml(value).replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
}

export function changeSummary(change: ExplorerStepChange, desktop = false): string {
  const parts: string[] = [];
  if (change.urlChanged) parts.push(desktop ? '窗口' : 'URL');
  if (change.domChanged) parts.push(desktop ? '控件树' : 'DOM');
  if (change.visualChanged) parts.push('视觉');
  if (change.networkDelta > 0) parts.push(`网络 ${change.networkDelta}`);
  if (change.consoleDelta > 0) parts.push(`${desktop ? '日志' : '控制台'} ${change.consoleDelta}`);
  if (change.dialog) parts.push('弹窗');
  if (change.newPage) parts.push('新页面');
  return parts.length > 0 ? parts.join(' / ') : '无变化';
}

