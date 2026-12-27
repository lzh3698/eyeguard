// Markdown 报告运行级区块：安全、共识、规格、门禁、适配器差异。拆分自 report/markdown.ts，输出必须逐字节稳定（见 test/report-golden.test.ts）。
import type {
  AdapterDiffReport,
  RunResult,
} from '../../../types.js';
import path from 'node:path';
import { formatPercent } from '../../../util.js';
import { adapterDiffKindLabel, adapterDiffStatusLabel } from '../../../diff/adapter.js';
import { markdownCell } from './common.js';
import { analyzeZeroSilence } from '../../../visibility/zero-silence.js';

export function renderSecurity(result: RunResult): string {
  const security = result.security;
  if (!security) return '';
  const lines: string[] = [];
  lines.push('## 项目安全审查');
  lines.push('');
  lines.push(`- 状态：${security.status} · 模式：${security.mode} · 门禁影响：${security.verdictImpact}`);
  lines.push(`- 目标：${security.target ? `\`${markdownCell(security.target)}\`` : '未指定动态目标'}`);
  lines.push(`- 沙箱：${security.sandbox.mode} · ${security.sandbox.available ? '可用' : '不可用'}${security.sandbox.reason ? `（${markdownCell(security.sandbox.reason)}）` : ''}`);
  lines.push(`- 发现：开放 ${security.summary.open} / 已接受 ${security.summary.accepted} / 误报 ${security.summary.falsePositive} · critical ${security.summary.critical} / high ${security.summary.high} / medium ${security.summary.medium} / low ${security.summary.low} / info ${security.summary.info}`);
  lines.push(`- 执行健康：扫描错误 ${security.summary.scannerErrors} · 必需扫描缺失 ${security.summary.requiredMissing}`);
  lines.push('- 能力边界：扫描通过不代表项目没有漏洞，也不能保证发现未知漏洞；内置依赖基线不是实时完整漏洞库，SAST 与有限 DAST 不替代人工渗透测试；SSRF 回调必须人工核对服务端日志。');
  for (const reason of security.reasons) lines.push(`- 门禁原因：${markdownCell(reason)}`);
  lines.push('');
  lines.push('| 扫描器 | 状态 | 必需 | 发现数 | 耗时 ms | 说明 |');
  lines.push('| --- | --- | --- | ---: | ---: | --- |');
  for (const scanner of security.scanners) {
    lines.push(`| ${markdownCell(scanner.id)} | ${scanner.status} | ${scanner.required ? '是' : '否'} | ${scanner.findingCount} | ${scanner.durationMs} | ${markdownCell(scanner.reason ?? scanner.toolVersion ?? '-')} |`);
  }
  if (security.findings.length > 0) {
    lines.push('');
    lines.push('| 严重度 | 状态 | 扫描器 / 规则 | 位置 | 发现 | 修复建议 |');
    lines.push('| --- | --- | --- | --- | --- | --- |');
    for (const item of security.findings) {
      const location = item.file
        ? `${item.file}${item.line ? `:${item.line}` : ''}`
        : item.url
          ? `${item.method ?? 'GET'} ${item.url}`
          : '-';
      lines.push(`| ${item.severity} | ${item.status} | ${markdownCell(`${item.scanner} / ${item.ruleId}`)} | ${markdownCell(location)} | ${markdownCell(`${item.title}：${item.description}`)} | ${markdownCell(item.remediation ?? '-')} |`);
    }
  }
  lines.push('');
  lines.push(`- JSON：\`${result.artifacts.securityJson ?? security.artifacts.json}\``);
  lines.push(`- SARIF：\`${result.artifacts.securitySarif ?? security.artifacts.sarif}\``);
  if (result.artifacts.sbomJson ?? security.artifacts.sbom) {
    lines.push(`- SBOM：\`${result.artifacts.sbomJson ?? security.artifacts.sbom}\``);
  }
  lines.push('');
  return lines.join('\n');
}

export function renderConsensus(result: RunResult): string {
  const consensus = result.consensus;
  if (!consensus || !consensus.enabled) return '';
  const lines: string[] = [];
  lines.push('## 多检测器共识');
  lines.push('');
  lines.push(`- 分组：${consensus.groups.length}（通过 ${consensus.passed} / 失败 ${consensus.failed} / 冲突 ${consensus.conflicts} / 证据不完整 ${consensus.incomplete}）· 门禁影响：${consensus.verdictImpact}`);
  lines.push(`- 边界：${consensus.boundary}`);
  for (const reason of consensus.reasons) lines.push(`- 原因：${markdownCell(reason)}`);
  lines.push('');
  lines.push('| 分组 | 检测器结论 | 状态 | 门禁影响 |');
  lines.push('| --- | --- | --- | --- |');
  for (const group of consensus.groups) {
    const label = group.description ? `${group.id}（${group.description}）` : group.id;
    const detectors = group.detectors
      .map((item) => markdownCell(`${item.kind}${item.scene ? `@${item.scene}` : ''}:${item.ref}=${item.status}`))
      .join('<br>');
    lines.push(`| ${markdownCell(label)} | ${detectors} | ${group.status} | ${group.verdictImpact} |`);
  }
  lines.push('');
  lines.push(`- JSON：\`${result.artifacts.consensusJson ?? 'consensus.json'}\``);
  lines.push('');
  return lines.join('\n');
}

export function renderSpec(result: RunResult): string {
  const spec = result.spec;
  if (!spec || !spec.enabled) return '';
  const lines: string[] = [];
  lines.push('## 验证规格审批（L3-3）');
  lines.push('');
  lines.push(`- 状态：${spec.status}${spec.status === 'approved' ? '（规则与已批准规格一致）' : '（未通过，需复核）'}`);
  lines.push(`- 规则哈希：${spec.rulesHash ? `\`${spec.rulesHash}\`` : '-'}${spec.approvedHash ? ` · 已批准 \`${spec.approvedHash}\`` : ''}`);
  if (spec.approvedBy) lines.push(`- 审批：${markdownCell(spec.approvedBy)} · ${spec.approvedAt ?? '-'}${spec.expiresAt ? ` · 过期 ${spec.expiresAt}` : ''}`);
  if (spec.baselineBinding) {
    lines.push(`- 基线绑定：截图 ${spec.baselineBinding.screenshots} 个（已验证 ${spec.baselineBinding.verifiedScreenshots}）· 性能 ${spec.baselineBinding.perf} 个`);
    if (spec.baselineBinding.scenes.length > 0) lines.push(`  - 截图场景：${spec.baselineBinding.scenes.map((name) => markdownCell(name)).join('、')}`);
    if (spec.baselineBinding.perfRefs.length > 0) lines.push(`  - 性能基线：${spec.baselineBinding.perfRefs.map((name) => markdownCell(name)).join('、')}`);
  }
  if (spec.changedSections.length > 0) lines.push(`- 变更 section：${spec.changedSections.join('、')}`);
  if (spec.reason) lines.push(`- 原因：${markdownCell(spec.reason)}`);
  lines.push(`- 边界：${markdownCell(spec.boundary)}`);
  lines.push(`- 审批命令：\`eyeguard spec-approve <project> --config <配置> --by <审批人>\``);
  lines.push(`- JSON：\`${result.artifacts.specJson ?? 'spec.json'}\``);
  lines.push('');
  return lines.join('\n');
}

export function renderReviewExceptions(result: RunResult): string {
  const exceptions = result.reviewExceptions;
  if (!exceptions || !exceptions.enabled) return '';
  const lines: string[] = [];
  lines.push('## 签名例外（L3-4）');
  lines.push('');
  lines.push(`- 状态：${exceptions.status} · 自动关闭：${exceptions.autoClose ? '开启' : '关闭（只审计）'} · 已关闭复核单元：${exceptions.applied.length}`);
  if (exceptions.file) lines.push(`- 例外文件：\`${exceptions.file}\``);
  if (exceptions.reason) lines.push(`- 说明：${markdownCell(exceptions.reason)}`);
  for (const item of exceptions.applied) {
    lines.push(`- 已关闭：${markdownCell(item.unit)} / ${item.code}${item.match ? `（match=${markdownCell(item.match)}）` : ''} · ${markdownCell(item.approvedBy)} · 到期 ${item.expiresAt} · id ${item.id}`);
  }
  for (const item of exceptions.ignored) {
    lines.push(`- 忽略 ${item.id ?? '-'}：${markdownCell(item.reason)}`);
  }
  lines.push(`- 边界：${markdownCell(exceptions.boundary)}`);
  lines.push(`- JSON：\`${result.artifacts.exceptionsJson ?? 'exceptions.json'}\``);
  lines.push('');
  return lines.join('\n');
}

export function renderReviewCoverage(result: RunResult): string {
  const coverage = result.reviewCoverage;
  if (!coverage || !coverage.enabled) return '';
  const labels: Record<string, string> = {
    covered: '已覆盖',
    not_applicable: '不适用',
    uncovered: '未覆盖',
  };
  const lines: string[] = [];
  lines.push('## 审查覆盖矩阵');
  lines.push('');
  lines.push(`- 状态：${coverage.passed ? '通过' : '未通过'} · 覆盖率 ${coverage.coverageRate}% · 审查项 ${coverage.total}（已覆盖 ${coverage.covered} / 不适用 ${coverage.notApplicable} / 未覆盖 ${coverage.uncovered}）`);
  lines.push(`- 缺口策略：${coverage.onGap} · 门禁影响：${coverage.verdictImpact}`);
  if (coverage.approval) {
    lines.push(`- 规格审批：${coverage.approval.passed ? '已通过' : '未通过'}（require_spec_approval=true${coverage.approval.status ? ` · ${coverage.approval.status}` : ''}${coverage.approval.reason ? ` · ${markdownCell(coverage.approval.reason)}` : ''}）；未审批的自动生成项不得生效`);
  }
  if (coverage.candidates) {
    lines.push(`- 候选校验：通过 ${coverage.candidates.acceptedCount} / 拒绝 ${coverage.candidates.rejectedCount}（总数 ${coverage.candidates.total}）；被拒候选不生效但保留理由`);
    for (const rejected of coverage.candidates.rejected) {
      lines.push(`  - 候选 #${rejected.index}${rejected.id ? `（${markdownCell(rejected.id)}）` : ''} 拒绝：${markdownCell(rejected.reasons.join('；'))}`);
    }
  }
  for (const note of coverage.notes) lines.push(`- 说明：${markdownCell(note)}`);
  lines.push(`- 能力边界：${markdownCell(coverage.boundary)}`);
  lines.push('');
  if (coverage.items.length > 0) {
    lines.push('| 审查项 | 分类 / 来源 | 状态 | 绑定场景 | 检查类型 | 匹配证据（场景/检查/状态） | 说明 |');
    lines.push('| --- | --- | --- | --- | --- | --- | --- |');
    for (const item of coverage.items) {
      const evidence = item.evidence.length === 0
        ? '-'
        : `${markdownCell(item.evidence.slice(0, 5).map((entry) => `${entry.scene}/${entry.id}(${entry.status})`).join('、'))}${item.evidence.length > 5 ? ` 等 ${item.evidence.length} 项` : ''}`;
      const source = item.source ? ` / ${markdownCell(item.source)}` : '';
      const origin = item.origin ? ` [${item.origin}]` : '';
      lines.push(`| ${markdownCell(item.id)} / ${markdownCell(item.description)} | ${markdownCell(item.category)}${source}${origin} | ${labels[item.status] ?? item.status} | ${markdownCell(item.scenes.join('、') || '-')} | ${markdownCell(item.checkTypes.join('、') || '-')} | ${evidence} | ${markdownCell(item.reason ?? '-')} |`);
    }
    lines.push('');
  }
  lines.push(`- JSON：\`${markdownCell(result.artifacts.reviewCoverageJson ?? 'review-coverage.json')}\``);
  lines.push('');
  return lines.join('\n');
}

export function renderReviewCompleteness(result: RunResult): string {
  const report = result.reviewCompleteness;
  if (!report || !report.enabled) return '';
  const kindLabels: Record<string, string> = {
    requirement_without_checks: '需求无检查项',
    check_uncompiled: '检查未编译',
    evidence_missing: '证据缺失',
    applicability_unexplained: '适用性未说明',
    change_impact_gap: '变更影响缺口',
  };
  const lines: string[] = [];
  lines.push('## 审查完备性门禁');
  lines.push('');
  lines.push(`- 状态：${report.passed ? '通过' : '未通过'} · 审查项 ${report.totalRequirements}（已覆盖 ${report.covered} / 不适用 ${report.notApplicable}）· 缺口 ${report.gaps.length} 项（${report.gapKinds.join('、') || '无'}）`);
  lines.push(`- 缺口策略：${report.onGap} · 门禁影响：${report.verdictImpact}`);
  for (const note of report.notes) lines.push(`- 说明：${markdownCell(note)}`);
  lines.push(`- 能力边界：${markdownCell(report.boundary)}`);
  lines.push('');
  if (report.gaps.length > 0) {
    lines.push('| 缺口类别 | 审查项 | 说明 | 引用 |');
    lines.push('| --- | --- | --- | --- |');
    for (const gap of report.gaps) {
      lines.push(`| ${kindLabels[gap.kind] ?? gap.kind} | ${markdownCell(gap.requirementId ?? '-')} | ${markdownCell(gap.detail)} | ${markdownCell(gap.refs.join('、') || '-')} |`);
    }
    lines.push('');
  }
  lines.push(`- JSON：\`${markdownCell(result.artifacts.reviewCompletenessJson ?? 'review-completeness.json')}\``);
  lines.push('');
  return lines.join('\n');
}

export function renderGates(result: RunResult): string {  const lines: string[] = [];
  lines.push('## 覆盖率与风险预算');
  lines.push('');
  const coverageConfigured = result.coverage.requiredScenes.length > 0
    || result.coverage.requiredCheckTypes.length > 0
    || result.coverage.requiredStates.length > 0;
  lines.push(`- 覆盖率门禁：${coverageConfigured ? (result.coverage.passed ? '通过' : '未通过') : '未配置（仅记录）'}`);
  if (result.coverage.requiredScenes.length > 0) {
    lines.push(`  - 必需场景：${result.coverage.requiredScenes.join('、')}${result.coverage.missingScenes.length > 0 ? `（缺少：${result.coverage.missingScenes.join('、')}）` : ''}`);
  }
  if (result.coverage.requiredCheckTypes.length > 0) {
    lines.push(`  - 必需检查类型：${result.coverage.requiredCheckTypes.join('、')}${result.coverage.missingCheckTypes.length > 0 ? `（缺少：${result.coverage.missingCheckTypes.join('、')}）` : ''}`);
  }
  if (result.coverage.requiredStates.length > 0) {
    lines.push(`  - 必需状态：${result.coverage.requiredStates.join('、')}（缺少：${result.coverage.missingStates.join('、')}）`);
  }
  for (const note of result.coverage.notes) lines.push(`  - 说明：${note}`);
  const limits = result.risk.limits;
  const configured = Object.values(limits).some((value) => value !== undefined);
  lines.push(`- 风险预算：${configured ? (result.risk.passed ? '未超限' : '已熔断') : '未配置上限（仅统计）'}`);
  lines.push(`  - 确定性失败 ${result.risk.usage.deterministicFailures} / unknown ${result.risk.usage.unknown} / 视觉冲突 ${result.risk.usage.visualConflicts}`);
  if (result.risk.usage.autonomousHighIssues > 0 || result.risk.usage.chaosHighIssues > 0) {
    lines.push(`  - 自主发现高严重度 ${result.risk.usage.autonomousHighIssues} / 混沌发现高严重度 ${result.risk.usage.chaosHighIssues}`);
  }
  for (const reason of result.risk.reasons) lines.push(`  - 熔断原因：${reason}`);
  const zeroSilence = analyzeZeroSilence(result);
  lines.push('');
  lines.push('## 零静默覆盖');
  lines.push('');
  lines.push(`- 条目：信息 ${zeroSilence.counts.info} · 需复核 ${zeroSilence.counts.needs_review} · 阻断 ${zeroSilence.counts.blocked} · 材料性影响：${zeroSilence.verdictImpact} · 静默通过风险：${zeroSilence.silentPass ? '是' : '否'}`);
  for (const entry of zeroSilence.entries.slice(0, 40)) {
    lines.push(`  - [${entry.materiality}] ${markdownCell(entry.path)}（${entry.category}）：${markdownCell(entry.detail)}`);
  }
  if (zeroSilence.entries.length === 0) lines.push('  - 未发现已记录的降级/跳过/失败/采样不足/模型异常项。');
  lines.push(`- 边界：${markdownCell(zeroSilence.boundary)}`);
  lines.push('');
  return lines.join('\n');
}

export const RELIABILITY_LABEL: Record<string, string> = {
  high: '高',
  'medium-high': '中高',
  medium: '中',
  low: '低',
};

export function renderAdapterDiffs(result: RunResult): string {
  const report: AdapterDiffReport | undefined = result.adapterDiff;
  if (!report) return '';
  const lines: string[] = [
    '## 适配器差异（对比上次运行）',
    '',
    `- 参考运行：${report.reference.runId ?? '无（首次运行或没有同项目同类型记录）'}`,
    `- 汇总：${report.summary.total} 项 · 相同 ${report.summary.same} · 有变化 ${report.summary.changed} · 新增 ${report.summary.added} · 移除 ${report.summary.removed} · 无参考 ${report.summary.noReference} · 读取失败 ${report.summary.errors}`,
    '- 结论影响：无；差异报告只用于人工复核，不改变三态门禁。',
    `- 数据：\`${result.artifacts.adapterDiffJson ?? 'adapter-diffs.json'}\``,
    '',
  ];
  if (report.items.length === 0) {
    lines.push('（没有可比较的 API、CLI 或协议帧证据）', '');
    return lines.join('\n');
  }
  lines.push('| 类型 | 场景 | 名称 | 状态 | 变化数 | 当前证据 |');
  lines.push('| --- | --- | --- | --- | --- | --- |');
  for (const item of report.items.slice(0, 100)) {
    lines.push(
      `| ${adapterDiffKindLabel(item.kind)} | ${markdownCell(item.scene)} | ${markdownCell(item.name)} | ${adapterDiffStatusLabel(item.status)} | ${item.changes.length}${item.truncated ? '（已截断）' : ''} | ${item.afterArtifact ? `\`${markdownCell(item.afterArtifact)}\`` : '-'} |`,
    );
  }
  if (report.items.length > 100) lines.push(`| ... | 其余 ${report.items.length - 100} 项见 JSON | | | | |`);
  lines.push('');
  const changeLabel = { added: '新增', removed: '移除', changed: '修改' } as const;
  for (const item of report.items.filter((entry) => entry.status === 'changed' || entry.status === 'error').slice(0, 30)) {
    lines.push(`### ${adapterDiffKindLabel(item.kind)} / ${item.scene} / ${item.name}`);
    lines.push('');
    if (item.error) lines.push(`- 读取失败：${markdownCell(item.error)}`);
    for (const change of item.changes.slice(0, 20)) {
      const before = change.before === undefined ? '-' : markdownCell(change.before);
      const after = change.after === undefined ? '-' : markdownCell(change.after);
      lines.push(`- ${changeLabel[change.kind]} \`${markdownCell(change.path)}\`：${before} → ${after}`);
    }
    if (item.changes.length > 20) lines.push(`- … 其余 ${item.changes.length - 20} 处变化见 JSON`);
    if (item.truncated) lines.push('- 差异内容超过展示上限，已在 JSON 中标记 truncated。');
    lines.push('');
  }
  return lines.join('\n');
}

export function renderReview(result: RunResult): string {
  const review = result.review;
  if (!review || review.unitCount === 0) return '';
  const lines: string[] = [];
  lines.push('## 人工复核归因');
  lines.push('');
  lines.push(
    `- 复核率：${review.needsReview}/${review.unitCount} 个单元（${formatPercent(review.reviewRate)}）· 阻断 ${review.blocked} · 通过 ${review.passed}`,
  );
  if (review.clusters.length > 0) {
    const topText = review.clusters.slice(0, 3)
      .map((cluster) => `${cluster.label}（${cluster.units.length} 单元 / ${cluster.hits} 条）`)
      .join('、');
    lines.push(`- Top 原因：${topText}`);
  }
  if (review.clusters.length > 0) {
    lines.push('');
    lines.push('| 原因 | 类别 | 涉及单元 | 命中 | 可自动化 | 证据（前 3） |');
    lines.push('| --- | --- | --- | --- | --- | --- |');
    for (const cluster of review.clusters) {
      const evidence = cluster.evidence.slice(0, 3)
        .map((item) => `\`${markdownCell(item)}\``)
        .join(' / ') || '-';
      const extra = cluster.evidence.length > 3 ? `（共 ${cluster.evidence.length} 条）` : '';
      lines.push(
        `| ${markdownCell(cluster.label)}（${cluster.code}） | ${cluster.category} | ${cluster.units.length} | ${cluster.hits} | ${cluster.deterministicizable ? '是' : '否'} | ${evidence}${extra} |`,
      );
    }
    const suggestions = review.clusters.filter((cluster) => cluster.suggestion);
    if (suggestions.length > 0) {
      lines.push('');
      lines.push('可自动化建议：');
      for (const cluster of suggestions) {
        lines.push(`- ${cluster.label}：${cluster.suggestion}`);
      }
    }
  }
  if (review.unmatchedHits > 0) {
    lines.push('');
    lines.push(`- 未归因原因 ${review.unmatchedHits} 条（需扩展归因规则，不得静默丢弃）：`);
    for (const sample of review.unmatchedSamples) {
      lines.push(`  - ${markdownCell(sample)}`);
    }
  }
  lines.push(`- 边界：${review.boundary}`);
  lines.push('');
  return lines.join('\n');
}

