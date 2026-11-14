import type { CheckStatus, RunResult, SceneResult, VisionVerdict } from '../types.js';
import { formatPercent, truncate, verdictLabel } from '../util.js';

const CHECK_STATUS_LABEL: Record<CheckStatus, string> = {
  pass: '通过',
  fail: '失败',
  unknown: '未知',
  manual: '人工',
  uncompiled: '未编译',
  not_run: '未执行',
};

const VISION_LABEL: Record<VisionVerdict, string> = {
  pass: '通过',
  fail: '失败',
  unknown: '未知',
};

function formatCost(value: number | undefined): string {
  return value === undefined ? '未配置单价' : `$${value.toFixed(6)}`;
}

function sceneHeading(scene: SceneResult): string {
  return `## 场景：${scene.name} — ${verdictLabel(scene.verdict)}`;
}

function renderChecks(scene: SceneResult): string {
  if (scene.checks.length === 0) return '（无检查项）';
  const lines = [
    '| ID | 来源 | 类型 | 状态 | 检查项 | 详情 |',
    '| --- | --- | --- | --- | --- | --- |',
  ];
  for (const check of scene.checks) {
    const detail = (check.detail ?? '').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
    lines.push(
      `| ${check.id} | ${check.source} | ${check.type} | ${CHECK_STATUS_LABEL[check.status]} | ${check.description.replace(/\|/g, '\\|')} | ${detail} |`,
    );
  }
  return lines.join('\n');
}

function renderCapture(scene: SceneResult): string {
  const parts: string[] = [];
  parts.push(`- 控制台错误：${scene.capture.consoleErrors.length} 条`);
  parts.push(`- 未捕获异常：${scene.capture.pageErrors.length} 条`);
  parts.push(`- 网络失败/异常响应：${scene.capture.networkFailures.length} 条`);
  const items = [
    ...scene.capture.consoleErrors.map((item) => `  - 控制台：${item.text}`),
    ...scene.capture.pageErrors.map((item) => `  - 页面异常：${item.text}`),
    ...scene.capture.networkFailures.map(
      (item) => `  - 网络：${item.status ?? item.errorText ?? '失败'} ${item.url}`,
    ),
  ];
  if (items.length > 0) parts.push(...items.slice(0, 6));
  if (scene.capture.warnings.length > 0) {
    parts.push(...scene.capture.warnings.map((item) => `  - 提示：${item}`));
  }
  return parts.join('\n');
}

function renderDiff(scene: SceneResult): string {
  const lines: string[] = [];
  lines.push(`- 基线状态：${scene.baseline.status}${scene.baseline.approvedAt ? `（批准于 ${scene.baseline.approvedAt}）` : ''}`);
  if (scene.baseline.message) lines.push(`- 基线说明：${scene.baseline.message}`);
  if (scene.diff.status === 'compared') {
    lines.push(`- 像素差异：${formatPercent(scene.diff.ratio)}（阈值 ${formatPercent(scene.diff.threshold)}）`);
    lines.push(`- 差异像素：${scene.diff.diffPixels ?? 0} / ${scene.diff.totalPixels ?? 0}，忽略像素：${scene.diff.ignoredPixels ?? 0}`);
  } else {
    lines.push(`- 差异比对：${scene.diff.status}${scene.diff.message ? `（${scene.diff.message}）` : ''}`);
  }
  return lines.join('\n');
}

function renderEvidence(scene: SceneResult): string {
  const images: string[] = [];
  if (scene.diff.baselineImage) images.push(`- [基线截图](${scene.diff.baselineImage})`);
  if (scene.currentImage) images.push(`- [当前截图](${scene.currentImage})`);
  if (scene.diff.diffImage) images.push(`- [差异图](${scene.diff.diffImage})`);
  for (const shot of scene.screenshots) {
    if (shot === scene.currentImage) continue;
    images.push(`- [截图](${shot})`);
  }
  return images.length > 0 ? images.join('\n') : '（无截图证据）';
}

function renderVision(scene: SceneResult): string {
  const vision = scene.vision;
  if (!vision) return '（本场景没有视觉检查项）';
  if (vision.status !== 'evaluated') {
    return `- 状态：${vision.status}${vision.reason ? `（${vision.reason}）` : ''}`;
  }

  const lines: string[] = [];
  const providers = vision.outputs.map((output) => output.provider);
  lines.push('#### 多模型对照');
  lines.push('');
  lines.push(`| 检查项 | ${providers.join(' | ')} | 合成结论 |`);
  lines.push(`| --- | ${providers.map(() => '---').join(' | ')} | --- |`);
  for (const vote of vision.votes) {
    const cells = providers.map((provider) => {
      const item = vote.providerVerdicts.find((entry) => entry.provider === provider);
      if (!item) return '-';
      return `${VISION_LABEL[item.verdict]}${item.confidence !== undefined ? `（${item.confidence.toFixed(2)}）` : ''}`;
    });
    lines.push(`| ${vote.checkId} ${vote.description.replace(/\|/g, '\\|')} | ${cells.join(' | ')} | ${VISION_LABEL[vote.verdict]}${vote.conflict ? '（冲突）' : ''} |`);
  }
  lines.push('');
  lines.push('#### 合成说明');
  lines.push('');
  for (const vote of vision.votes) {
    lines.push(`- ${vote.checkId}：${vote.reason}`);
  }
  const issues = vision.votes.flatMap((vote) => vote.issues);
  if (issues.length > 0) {
    lines.push('');
    lines.push('#### 视觉缺陷');
    lines.push('');
    for (const issue of issues) {
      lines.push(`- [${issue.severity}] ${issue.type}：${issue.description}${issue.evidenceRegion ? `（区域：${issue.evidenceRegion}）` : ''}${issue.suggestion ? `；建议：${issue.suggestion}` : ''}`);
    }
  }
  lines.push('');
  lines.push('#### 提供方调用');
  lines.push('');
  lines.push('| 提供方 | 模型 | 状态 | 缓存 | 尝试 | 耗时 | tokens | 成本 |');
  lines.push('| --- | --- | --- | --- | --- | --- | --- | --- |');
  for (const output of vision.outputs) {
    const tokens = output.usage ? `${output.usage.inputTokens}/${output.usage.outputTokens}` : '-';
    lines.push(
      `| ${output.provider} | ${output.model} | ${output.status}${output.error ? `（${truncate(output.error, 160)}）` : ''} | ${output.cached ? '是' : '否'} | ${output.attempts} | ${output.durationMs}ms | ${tokens} | ${formatCost(output.costUsd)} |`,
    );
  }
  return lines.join('\n');
}

function renderGates(result: RunResult): string {
  const lines: string[] = [];
  lines.push('## 覆盖率与风险预算');
  lines.push('');
  lines.push(`- 覆盖率门禁：${result.coverage.passed ? '通过' : '未通过'}`);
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
  lines.push('');
  return lines.join('\n');
}

export function renderMarkdown(result: RunResult): string {
  const lines: string[] = [];
  lines.push(`# 火眼 P1 报告：${result.project}`);
  lines.push('');
  lines.push(`**结论：${result.verdictLabel}**`);
  lines.push('');
  lines.push(`- 运行 ID：\`${result.runId}\``);
  lines.push(`- 开始时间：${result.createdAt}`);
  lines.push(`- 结束时间：${result.finishedAt ?? '-'}`);
  lines.push(`- 配置快照：\`${result.artifacts.configSnapshot}\``);
  lines.push(`- 环境：Node ${result.environment.node} · ${result.environment.platform} · ${result.environment.browser} · ${result.environment.viewport[0]}x${result.environment.viewport[1]}`);
  lines.push('');
  lines.push('## 汇总');
  lines.push('');
  lines.push(`- 场景：${result.summary.sceneCount}（通过 ${result.summary.passed} / 需复核 ${result.summary.needsReview} / 阻断 ${result.summary.blocked}）`);
  lines.push(`- 确定性失败：${result.summary.deterministicFailures}`);
  lines.push(`- 控制台错误：${result.summary.consoleErrors}`);
  lines.push(`- 网络失败：${result.summary.networkFailures}`);
  lines.push(`- 未编译检查项：${result.summary.uncompiled}`);
  lines.push(`- unknown：${result.summary.unknown}`);
  lines.push(`- 差异超阈值场景：${result.summary.diffExceeded}`);
  lines.push(`- 视觉检查：${result.summary.visionChecks}（通过 ${result.vision.passed} / 失败 ${result.vision.failed} / 未知 ${result.vision.unknown} / 冲突 ${result.vision.conflicts}）`);
  lines.push(`- 视觉提供方调用：${result.vision.providerCalls}（错误 ${result.vision.providerErrors} / 缓存命中 ${result.vision.cachedCalls}）`);
  lines.push(`- 视觉成本：${formatCost(result.vision.costUsd)}（tokens ${result.vision.inputTokens}/${result.vision.outputTokens}）`);
  lines.push(`- 待人工主观项：${result.summary.manualChecks}`);
  lines.push('');

  if (result.reasons.length > 0) {
    lines.push('## 结论原因');
    lines.push('');
    for (const reason of result.reasons) lines.push(`- ${reason}`);
    lines.push('');
  }

  lines.push(renderGates(result));
  lines.push('## 场景详情');
  lines.push('');
  for (const scene of result.scenes) {
    lines.push(sceneHeading(scene));
    lines.push('');
    lines.push(`- 耗时：${scene.durationMs}ms`);
    if (scene.error) lines.push(`- 执行错误：${scene.error}`);
    if (scene.reasons.length > 0) {
      lines.push('- 场景原因：');
      for (const reason of scene.reasons) lines.push(`  - ${reason}`);
    }
    lines.push('');
    lines.push('### 检查项');
    lines.push('');
    lines.push(renderChecks(scene));
    lines.push('');
    lines.push('### 视觉交叉投票');
    lines.push('');
    lines.push(renderVision(scene));
    lines.push('');
    lines.push('### 采集');
    lines.push('');
    lines.push(renderCapture(scene));
    lines.push('');
    lines.push('### 基线与差异');
    lines.push('');
    lines.push(renderDiff(scene));
    lines.push('');
    lines.push('### 证据');
    lines.push('');
    lines.push(renderEvidence(scene));
    lines.push('');
    lines.push('### 动作序列');
    lines.push('');
    if (scene.actions.length === 0) {
      lines.push('（无动作）');
    } else {
      for (const action of scene.actions) {
        const mark = action.ok ? '成功' : '失败';
        const error = action.error ? ` — ${action.error}` : '';
        lines.push(`${action.index}. ${action.action} — ${mark}（${action.durationMs}ms）${error}`);
      }
    }
    lines.push('');
  }

  lines.push('---');
  lines.push('');
  lines.push('P1 范围：确定性断言、控制台/网络采集、基线人工批准、像素差异、多视觉模型交叉投票、覆盖率门禁、风险预算、MCP。AI 自主探索、混沌探索、Critic、游戏探针尚未实现。');
  lines.push('');
  lines.push('可发布 = 确定性检查全过 + 无控制台/网络错误 + 基线已批准且差异未超阈值 + 视觉一致通过 + 覆盖率达标 + 风险预算内；需复核 = 基线候选、差异超阈值、视觉冲突/unknown、比对异常；阻断 = 断言失败、控制台/网络错误、未编译检查项、视觉一致高严重度失败、覆盖率不达标、风险预算熔断、运行失败。');
  lines.push('');
  return lines.join('\n');
}
