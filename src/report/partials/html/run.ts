// HTML 报告运行级区块：安全、共识、规格、门禁、适配器差异、联合场景。拆分自 report/html.ts，输出必须逐字节稳定（见 test/report-golden.test.ts）。
import type {
  RunResult,
} from '../../../types.js';
import path from 'node:path';
import { escapeHtml, truncate, verdictLabel } from '../../../util.js';
import { adapterDiffKindLabel, adapterDiffStatusLabel } from '../../../diff/adapter.js';
import { verdictClass } from './common.js';
import { analyzeZeroSilence } from '../../../visibility/zero-silence.js';

export function renderReviewExceptions(result: RunResult): string {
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

export function renderSpec(result: RunResult): string {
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

export function renderConsensus(result: RunResult): string {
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

export function renderSecurity(result: RunResult): string {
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

export function renderReviewCoverage(result: RunResult): string {
  const coverage = result.reviewCoverage;
  if (!coverage || !coverage.enabled) return '';
  const labels: Record<string, string> = {
    covered: '已覆盖',
    not_applicable: '不适用',
    uncovered: '未覆盖',
  };
  const rows = coverage.items.map((item) => {
    const chip = item.status === 'covered' ? 'ok' : item.status === 'uncovered' ? 'bad' : 'note';
    const evidence = item.evidence.length === 0
      ? '-'
      : `${escapeHtml(item.evidence.slice(0, 5).map((entry) => `${entry.scene}/${entry.id}(${entry.status})`).join('、'))}${item.evidence.length > 5 ? ` 等 ${item.evidence.length} 项` : ''}`;
    return `<tr>
      <td><code>${escapeHtml(item.id)}</code> ${escapeHtml(item.description)}</td>
      <td>${escapeHtml(item.category)}${item.source ? ` / ${escapeHtml(item.source)}` : ''}${item.origin ? ` [${escapeHtml(item.origin)}]` : ''}</td>
      <td><span class="chip ${chip}">${escapeHtml(labels[item.status] ?? item.status)}</span></td>
      <td>${escapeHtml(item.scenes.join('、') || '-')}</td>
      <td>${escapeHtml(item.checkTypes.join('、') || '-')}</td>
      <td>${evidence}</td>
      <td>${escapeHtml(item.reason ?? '-')}</td>
    </tr>`;
  }).join('');
  const notes = coverage.notes.map((note) => `<li>${escapeHtml(note)}</li>`).join('');
  const approvalBlock = coverage.approval
    ? `<p class="muted">规格审批：<span class="chip ${coverage.approval.passed ? 'ok' : 'bad'}">${coverage.approval.passed ? '已通过' : '未通过'}</span> require_spec_approval=true${coverage.approval.status ? ` · ${escapeHtml(coverage.approval.status)}` : ''}${coverage.approval.reason ? ` · ${escapeHtml(coverage.approval.reason)}` : ''}；未审批的自动生成项不得生效</p>`
    : '';
  const candidateBlock = coverage.candidates
    ? `<p class="muted">候选校验：通过 ${coverage.candidates.acceptedCount} / 拒绝 ${coverage.candidates.rejectedCount}（总数 ${coverage.candidates.total}）；被拒候选不生效但保留理由</p>${coverage.candidates.rejected.length > 0 ? `<ul class="reasons">${coverage.candidates.rejected.map((rejected) => `<li>候选 #${rejected.index}${rejected.id ? `（${escapeHtml(rejected.id)}）` : ''} 拒绝：${escapeHtml(rejected.reasons.join('；'))}</li>`).join('')}</ul>` : ''}`
    : '';
  return `<section class="scene">
    <div class="scene-head"><div><h2>审查覆盖矩阵</h2><p>${escapeHtml(coverage.boundary)}</p></div><span class="chip ${coverage.passed ? 'ok' : 'bad'}">${coverage.passed ? '通过' : '未通过'}</span></div>
    <div class="facts">
      <div><span class="label">覆盖率</span><span>${coverage.coverageRate}%</span></div>
      <div><span class="label">审查项</span><span>${coverage.total}（已覆盖 ${coverage.covered} / 不适用 ${coverage.notApplicable} / 未覆盖 ${coverage.uncovered}）</span></div>
      <div><span class="label">缺口策略</span><span>${escapeHtml(coverage.onGap)} · ${escapeHtml(coverage.verdictImpact)}</span></div>
    </div>
    ${approvalBlock}${candidateBlock}${notes ? `<ul class="reasons">${notes}</ul>` : ''}
    ${coverage.items.length > 0 ? `<table class="checks"><thead><tr><th>审查项</th><th>分类</th><th>状态</th><th>绑定场景</th><th>检查类型</th><th>匹配证据</th><th>说明</th></tr></thead><tbody>${rows}</tbody></table>` : ''}
    <p class="muted">产物：<a href="${escapeHtml(result.artifacts.reviewCoverageJson ?? 'review-coverage.json')}">${escapeHtml(result.artifacts.reviewCoverageJson ?? 'review-coverage.json')}</a></p>
  </section>`;
}

export function renderReviewCompleteness(result: RunResult): string {
  const report = result.reviewCompleteness;
  if (!report || !report.enabled) return '';
  const rows = report.gaps.map((gap) => `<tr>
      <td><code>${escapeHtml(gap.kind)}</code></td>
      <td>${escapeHtml(gap.requirementId ?? '-')}</td>
      <td>${escapeHtml(gap.detail)}</td>
      <td>${escapeHtml(gap.refs.join('、') || '-')}</td>
    </tr>`).join('');
  const notes = report.notes.map((note) => `<li>${escapeHtml(note)}</li>`).join('');
  return `<section class="scene">
    <div class="scene-head"><div><h2>审查完备性门禁</h2><p>${escapeHtml(report.boundary)}</p></div><span class="chip ${report.passed ? 'ok' : 'bad'}">${report.passed ? '通过' : '未通过'}</span></div>
    <div class="facts">
      <div><span class="label">缺口</span><span>${report.gaps.length}（${escapeHtml(report.gapKinds.join('、') || '无')}）</span></div>
      <div><span class="label">审查项</span><span>${report.totalRequirements}（已覆盖 ${report.covered} / 不适用 ${report.notApplicable}）</span></div>
      <div><span class="label">缺口策略</span><span>${escapeHtml(report.onGap)} · ${escapeHtml(report.verdictImpact)}</span></div>
    </div>
    ${notes ? `<ul class="reasons">${notes}</ul>` : ''}
    ${report.gaps.length > 0 ? `<table class="checks"><thead><tr><th>缺口类别</th><th>审查项</th><th>说明</th><th>引用</th></tr></thead><tbody>${rows}</tbody></table>` : ''}
    <p class="muted">产物：<a href="${escapeHtml(result.artifacts.reviewCompletenessJson ?? 'review-completeness.json')}">${escapeHtml(result.artifacts.reviewCompletenessJson ?? 'review-completeness.json')}</a></p>
  </section>`;
}

export function renderGates(result: RunResult): string {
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
  const zeroSilence = analyzeZeroSilence(result);
  const zeroSilenceDetails = [
    `条目：信息 ${zeroSilence.counts.info} · 需复核 ${zeroSilence.counts.needs_review} · 阻断 ${zeroSilence.counts.blocked} · 材料性影响：${zeroSilence.verdictImpact} · 静默通过风险：${zeroSilence.silentPass ? '是' : '否'}`,
    ...zeroSilence.entries.slice(0, 40).map((entry) => `[${entry.materiality}] ${entry.path}（${entry.category}）：${entry.detail}`),
    ...(zeroSilence.entries.length === 0 ? ['未发现已记录的降级/跳过/失败/采样不足/模型异常项。'] : []),
    `边界：${zeroSilence.boundary}`,
  ];

  return `${renderReviewCoverage(result)}${renderReviewCompleteness(result)}
    <section class="gates">
      <div class="gate-card">
        <h2>覆盖率门禁 <span class="chip ${coverageConfigured ? (result.coverage.passed ? 'ok' : 'bad') : 'note'}">${coverageConfigured ? (result.coverage.passed ? '通过' : '未通过') : '未配置（仅记录）'}</span></h2>
        <ul class="gate-list">${coverageDetails.map((item) => `<li>${escapeHtml(item)}</li>`).join('')}</ul>
      </div>
      <div class="gate-card">
        <h2>风险预算 <span class="chip ${result.risk.passed ? 'ok' : 'bad'}">${configured ? (result.risk.passed ? '未超限' : '熔断') : '仅统计'}</span></h2>
        <ul class="gate-list">${riskDetails.map((item) => `<li>${escapeHtml(item)}</li>`).join('')}</ul>
      </div>
      <div class="gate-card">
        <h2>零静默覆盖 <span class="chip ${zeroSilence.verdictImpact === 'none' ? 'ok' : zeroSilence.verdictImpact === 'blocked' ? 'bad' : 'warn'}">${zeroSilence.verdictImpact === 'none' ? '无材料性降级' : zeroSilence.verdictImpact === 'blocked' ? '阻断' : '需复核'}</span></h2>
        <ul class="gate-list">${zeroSilenceDetails.map((item) => `<li>${escapeHtml(item)}</li>`).join('')}</ul>
      </div>
    </section>`;
}

export function renderAdapterDiffSection(result: RunResult): string {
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

export function renderJointSection(result: RunResult): string {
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

