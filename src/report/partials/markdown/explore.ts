// Markdown 报告探索/因果区块。拆分自 report/markdown.ts，输出必须逐字节稳定（见 test/report-golden.test.ts）。
import type {
  RunResult,
} from '../../../types.js';
import path from 'node:path';
import { truncate } from '../../../util.js';
import { SEAM_LABELS, systemLabel } from '../../../causal/evidence.js';
import { formatCost, markdownCell, changeSummary } from './common.js';

export const EXPLORE_STATUS_LABEL: Record<string, string> = {
  explored: '已完成',
  budget_exhausted: '预算耗尽',
  failed: '失败',
  disabled: '未启用',
};

export const FINDING_SOURCE_LABEL: Record<string, string> = {
  autonomous: '自主发现',
  deterministic: '确定性',
  invariant: '不变式',
  chaos: '混沌发现',
};

export const CHAOS_STRATEGY_LABEL: Record<string, string> = {
  composer: '组合动作',
  mutation: '输入变异',
  chaos_mode: '混沌模式',
  seam_probe: '接缝探测',
  llm_hypothesis: 'LLM 假设',
};

export const STRATEGY_STATUS_LABEL: Record<string, string> = {
  applied: '已应用',
  disabled: '未启用',
  no_sources: '无其它项目档案',
  no_hints: '档案不足以生成提示',
};

export const STRATEGY_HINT_LABEL: Record<string, string> = {
  dead: '死控件提醒',
  failure: '失败提醒',
  success: '成功经验',
  input: '表单组合',
  sequence: '点击组合',
};

export const VERIFICATION_LABEL: Record<string, string> = {
  reproduced: '重放通过',
  unstable: '不稳定（需复核）',
  not_reproduced: '重放未复现',
  visual_only: '仅视觉证据',
  disabled: '未开启验证',
  no_trigger: '无可重放路径',
  path_truncated: '路径过长未验证',
  verification_capped: '超出验证上限',
  budget_exhausted: '重放预算耗尽',
};

export const STABILITY_LABEL: Record<string, string> = {
  stable: '稳定复现',
  unstable: '不稳定（需复核）',
  not_reproduced: '连续未复现',
  inconclusive: '预算未确认',
  unverified: '未验证',
};

export function renderExplore(result: RunResult): string {
  const explore = result.explore;
  if (!explore) return '';

  const lines: string[] = [];
  lines.push('## 自主探索');
  lines.push('');
  lines.push(`- 适配器：${explore.adapter === 'desktop' ? '桌面应用（UI Automation）' : 'Web 页面'}`);
  lines.push(`- 目标：${explore.goal}`);
  lines.push(`- 状态：${EXPLORE_STATUS_LABEL[explore.status] ?? explore.status}${explore.reason ? `（${explore.reason}）` : ''}`);
  lines.push(`- 预算用量：${explore.usage.steps} / ${explore.budget.maxSteps} 步 · ${explore.usage.minutes} / ${explore.budget.maxMinutes} 分钟 · ${explore.usage.tokens} / ${explore.budget.maxTokens} tokens`);
  lines.push(`- 决策模型：${explore.plannerCalls} 次调用（失败 ${explore.plannerErrors}）· ${explore.plannerTokens} tokens · 成本 ${formatCost(explore.plannerCostUsd)}`);
  lines.push(`- 状态图：${explore.states.length} 个节点 / ${explore.edges.length} 条迁移 · 动作轨迹 ${explore.steps.length} 步`);
  if (explore.stateCoverage) {
    const coverage = explore.stateCoverage;
    lines.push(`- 状态/转移覆盖：可达状态 ${coverage.statesReached} · 转移覆盖 ${(coverage.transitionCoverage * 100).toFixed(1)}%（已尝试动作 ${coverage.attemptedActions}/${coverage.availableActions}，发现迁移 ${coverage.transitionsDiscovered}）· 爬取模式 ${coverage.crawlMode}（确定性 ${coverage.deterministicSteps} 步 / 模型 ${coverage.modelSteps} 步）`);
    if (coverage.roleCoverage.length > 0) {
      lines.push(`- 角色覆盖：${coverage.roleCoverage.map((role) => `${role.role}（状态 ${role.states} / 步骤 ${role.steps} / 迁移 ${role.transitions} / 不可达 ${role.unreachable}）`).join('；')}`);
    }
    if (coverage.database) {
      lines.push(`- 数据库初始化：${coverage.database.path} · ${coverage.database.initialized ? `已执行 ${coverage.database.statements} 条语句` : `失败：${coverage.database.error ?? '未知原因'}`}`);
    }
    lines.push(`- 不可达原因（${coverage.unreachableReasons.length} 项）：${coverage.unreachableReasons.length === 0 ? '无' : ''}`);
    for (const item of coverage.unreachableReasons.slice(0, 20)) {
      lines.push(`  - [${item.kind}]${item.stateId ? ` ${item.stateId}` : ''}：${item.detail}`);
    }
    lines.push(`- 覆盖边界：${coverage.boundary}`);
    lines.push('- 覆盖产物：`explore/state-coverage.json`');
  }
  const autonomous = explore.findings.filter((finding) => finding.source === 'autonomous').length;
  const deterministic = explore.findings.filter((finding) => finding.source === 'deterministic').length;
  const invariant = explore.findings.filter((finding) => finding.source === 'invariant').length;
  const chaosFindings = explore.findings.filter((finding) => finding.source === 'chaos').length;
  const reproducible = explore.bugs.filter((bug) => bug.reproducible).length;
  const unstableBugs = explore.bugs.filter((bug) => bug.verification === 'unstable').length;
  lines.push(`- 发现：${explore.findings.length} 个（自主 ${autonomous} / 确定性 ${deterministic} / 不变式 ${invariant} / 混沌 ${chaosFindings}）· bug 单 ${explore.bugs.length} 个（可复现 ${reproducible}${unstableBugs > 0 ? `，不稳定 ${unstableBugs}` : ''}）`);
  lines.push(`- 产物：\`explore/state-graph.json\` · \`explore/action-traces.json\` · \`explore/findings.json\`${explore.chaos ? ' · `explore/chaos-traces.json`' : ''}${explore.strategy ? ' · `explore/strategy.json`' : ''} · \`bugs/\``);
  if (explore.strategy) {
    const strategy = explore.strategy;
    const update = strategy.profileUpdate;
    const updateText = update
      ? {
        written: `档案已更新（${update.runs ?? 0} 次运行 / ${update.steps ?? 0} 步）`,
        skipped: '档案未更新',
        error: `档案更新失败（${update.reason ?? '未知原因'}）`,
      }[update.status]
      : '档案未记录';
    if (strategy.enabled || update) {
      lines.push(`- 策略迁移：${STRATEGY_STATUS_LABEL[strategy.status] ?? strategy.status} · 来源 ${strategy.sources.length} 个项目 · 提示 ${strategy.hints.length} 条 · ${updateText}${update?.path ? `（\`${update.path}\`）` : ''}`);
    }
  }
  if (result.bugHistory && result.bugHistory.status !== 'skipped') {
    const history = result.bugHistory;
    lines.push(`- Bug 历史：${history.status === 'updated'
      ? `追踪 ${history.tracked} 个（开放 ${history.open}）· 本次新增 ${history.newBugs} / 复发 ${history.recurringBugs} / 未再出现 ${history.notSeenBugs}`
      : `写入失败（${history.reason ?? '未知原因'}）`}`);
    if (history.warning) lines.push(`- Bug 历史提示：${history.warning}`);
  }
  if (explore.recording) {
    if (explore.recording.status === 'recorded') {
      lines.push(`- 探索录屏：\`${explore.recording.video ?? '-'}\` · 关键帧 ${explore.recording.keyframes.length} 张`);
    } else {
      lines.push(`- 探索录屏失败：${explore.recording.reason ?? '未知原因'}`);
    }
  }
  if (explore.reasons.length > 0) {
    lines.push('- 探索结论原因：');
    for (const reason of explore.reasons) lines.push(`  - ${reason}`);
  }
  lines.push('');

  lines.push('### 状态图');
  lines.push('');
  if (explore.states.length === 0) {
    lines.push('（没有记录到状态节点）');
  } else {
    lines.push('| ID | 标签 | URL | 首次步 | 访问 | 元素 | 截图 |');
    lines.push('| --- | --- | --- | --- | --- | --- | --- |');
    for (const state of explore.states) {
      lines.push(
        `| ${state.id} | ${markdownCell(state.label || '未命名')} | ${markdownCell(truncate(state.url, 80))} | ${state.firstStep} | ${state.visits} | ${state.elements} | ${state.screenshot ? `[截图](${state.screenshot})` : '-'} |`,
      );
    }
    if (explore.edges.length > 0) {
      lines.push('');
      for (const edge of explore.edges) {
        lines.push(`- ${edge.from} → ${edge.to}：${markdownCell(edge.action)}（第 ${edge.stepIndex} 步）`);
      }
    }
  }
  lines.push('');

  lines.push('### 动作轨迹');
  lines.push('');
  if (explore.steps.length === 0) {
    lines.push('（没有执行任何动作）');
  } else {
    lines.push('| 步 | 状态 | 动作 | 结果 | 变化 | 思考 |');
    lines.push('| --- | --- | --- | --- | --- | --- |');
    for (const step of explore.steps) {
      const resultText = step.ok ? '成功' : `失败：${markdownCell(truncate(step.error ?? '', 120))}`;
      lines.push(
        `| ${step.index} | ${step.stateId} ${markdownCell(step.stateLabel)} | ${markdownCell(step.action)} | ${resultText} | ${changeSummary(step.change, explore.adapter === 'desktop')} | ${markdownCell(truncate(step.thought, 100))} |`,
      );
    }
    const screenshots = explore.steps.filter((step) => step.screenshot);
    if (screenshots.length > 0) {
      lines.push('');
      lines.push(`截图证据：${screenshots.slice(0, 12).map((step) => `[第 ${step.index} 步](${step.screenshot})`).join(' · ')}`);
    }
  }
  lines.push('');

  if (explore.chaos) {
    const chaos = explore.chaos;
    const statusLabel = {
      ran: '已完成',
      budget_exhausted: '预算耗尽',
      skipped: '跳过',
      refused: '拒绝执行',
      error: '执行异常',
    }[chaos.status] ?? chaos.status;
    lines.push('### 混沌探索');
    lines.push('');
    lines.push(`- 状态：${statusLabel}${chaos.reason ? `（${chaos.reason}）` : ''}`);
    lines.push(`- 预算用量：${chaos.usage.steps} / ${chaos.budget.maxSteps} 个动作 · ${chaos.usage.minutes} / ${chaos.budget.maxMinutes} 分钟 · ${chaos.usage.tokens} / ${chaos.budget.maxTokens} tokens`);
    lines.push(`- 策略：${chaos.strategies.map((strategy) => CHAOS_STRATEGY_LABEL[strategy] ?? strategy).join('、') || '无'}${chaos.composer ? ' · 组合动作已开启' : ''}`);
    lines.push(`- LLM 假设：${chaos.hypotheses} 条（生成失败 ${chaos.hypothesisErrors}）· ${chaos.tokens} tokens · 成本 ${formatCost(chaos.costUsd)}`);
    lines.push(`- 结论上限：混沌发现只进入需复核，不直接阻断`);
    lines.push('');
    if (chaos.experiments.length === 0) {
      lines.push('（没有执行混沌实验）');
    } else {
      lines.push('| ID | 策略 | 实验 | 状态 | 动作 | 新发现 | 截图 |');
      lines.push('| --- | --- | --- | --- | --- | --- | --- |');
      for (const experiment of chaos.experiments) {
        lines.push(
          `| ${experiment.id} | ${CHAOS_STRATEGY_LABEL[experiment.strategy] ?? experiment.strategy} | ${markdownCell(experiment.title)} | ${experiment.ok ? `${experiment.stateLabel}` : `失败：${markdownCell(truncate(experiment.error ?? '', 120))}`} | ${experiment.actions.map(markdownCell).join(' → ') || '-'} | ${experiment.findingCount} | ${experiment.screenshot ? `[截图](${experiment.screenshot})` : '-'} |`,
        );
      }
    }
    lines.push('');
  }

  lines.push('### 探索发现');
  lines.push('');
  if (explore.findings.length === 0) {
    lines.push('（没有发现问题）');
  } else {
    lines.push('| ID | 来源 | 类型 | 严重度 | 描述 | 建议 |');
    lines.push('| --- | --- | --- | --- | --- | --- |');
    for (const finding of explore.findings) {
      lines.push(
        `| ${finding.id} | ${FINDING_SOURCE_LABEL[finding.source] ?? finding.source} | ${markdownCell(finding.type)} | ${finding.severity} | ${markdownCell(finding.description)} | ${markdownCell(finding.suggestion ?? '-')} |`,
      );
    }
  }
  lines.push('');

  lines.push('### Bug 单');
  lines.push('');
  if (explore.bugs.length === 0) {
    lines.push(explore.adapter === 'desktop'
      ? '（桌面探索暂不生成自动复现 bug 单，发现见上表）'
      : '（没有生成 bug 单）');
  } else {
    lines.push('| ID | 标题 | 严重度 | 复现 | 历史 | 最小步骤 | 证据 |');
    lines.push('| --- | --- | --- | --- | --- | --- | --- |');
    for (const bug of explore.bugs) {
      const minimized = bug.minimizedSteps && bug.minimizedSteps.length > 0
        ? bug.minimizedSteps.map(markdownCell).join(' → ')
        : '-';
      const history = bug.historyStatus === 'recurring'
        ? `复发（首见 ${bug.historyFirstSeenRun ?? '-'}，第 ${bug.historyOccurrences ?? '-'} 次）`
        : bug.historyStatus === 'new'
          ? '新增'
          : '-';
      const links = [`\`${bug.artifact}\``];
      if (bug.evidence) {
        links.push(`[trace](${bug.evidence.trace})`, `[console](${bug.evidence.console})`, `[network](${bug.evidence.network})`, `[log](${bug.evidence.runLog})`);
        links.push(...bug.evidence.screenshots.map((shot, index) => `[截图 ${index + 1}](${shot})`));
      }
      if (bug.videoClip) links.push(`[片段](${bug.videoClip})`);
      const evidence = links.join(' · ');
      const stability = bug.stability ? `，稳定性 ${STABILITY_LABEL[bug.stability] ?? bug.stability}` : '';
      lines.push(
        `| ${bug.id} | ${markdownCell(bug.title)} | ${bug.severity} | ${bug.reproducible ? '是' : '否'}（${VERIFICATION_LABEL[bug.verification] ?? bug.verification}，${bug.attempts} 次${stability}） | ${markdownCell(history)} | ${minimized} | ${evidence} |`,
      );
    }
  }
  lines.push('');

  const history = result.bugHistory;
  if (history && history.status !== 'skipped') {
    lines.push('### Bug 历史追踪');
    lines.push('');
    if (history.status === 'error') {
      lines.push(`历史索引写入失败：${history.reason ?? '未知原因'}（本次结论已阻断）`);
    } else {
      lines.push(`- 索引文件：\`${history.path}\``);
      lines.push(`- 追踪：${history.tracked} 个 · 开放 ${history.open} 个 · 本次新增 ${history.newBugs} / 复发 ${history.recurringBugs} / 未再出现 ${history.notSeenBugs}`);
      lines.push('- 口径：未再出现只表示本次探索已完成且未复现，不等同于已修复；状态保留至再次观察或人工复核');
      if (history.warning) lines.push(`- 提示：${history.warning}`);
      if (history.notSeen.length > 0) {
        lines.push('');
        lines.push('| 指纹 | 标题 | 严重度 | 上次出现运行 | 连续未出现 |');
        lines.push('| --- | --- | --- | --- | --- |');
        for (const item of history.notSeen) {
          lines.push(`| \`${item.fingerprint}\` | ${markdownCell(item.title)} | ${item.severity} | ${item.lastSeenRun} | ${item.missedRuns} |`);
        }
      }
    }
    lines.push('');
  }

  if (explore.strategy) {
    const strategy = explore.strategy;
    lines.push('### 跨项目策略迁移');
    lines.push('');
    lines.push(`- 状态：${STRATEGY_STATUS_LABEL[strategy.status] ?? strategy.status}${strategy.reason ? `（${strategy.reason}）` : ''}`);
    const update = strategy.profileUpdate;
    if (update) {
      const updateText = {
        written: `已写入（${update.runs ?? 0} 次运行 / ${update.steps ?? 0} 步）`,
        skipped: '跳过',
        error: `失败（${update.reason ?? '未知原因'}）`,
      }[update.status];
      lines.push(`- 本地档案：${updateText}${update.path ? ` · \`${update.path}\`` : ''}`);
    }
    if (strategy.sources.length > 0) {
      lines.push('');
      lines.push('| 来源项目 | 类型 | 适配器 | 相关度 | 步数 | 更新时间 |');
      lines.push('| --- | --- | --- | --- | --- | --- |');
      for (const source of strategy.sources) {
        lines.push(`| ${markdownCell(source.project)} | ${source.type} | ${source.adapter}${source.sameAdapter ? '' : '（跨适配器）'} | ${source.relevance} | ${source.steps} | ${source.updatedAt} |`);
      }
    }
    lines.push('');
    if (strategy.hints.length === 0) {
      lines.push('（没有生成迁移提示）');
    } else {
      lines.push('| ID | 类型 | 置信度 | 提示 | 来源项目 |');
      lines.push('| --- | --- | --- | --- | --- |');
      for (const hint of strategy.hints) {
        lines.push(`| ${hint.id} | ${STRATEGY_HINT_LABEL[hint.kind] ?? hint.kind} | ${hint.confidence} | ${markdownCell(hint.text)} | ${markdownCell(hint.sourceProjects.join('、'))} |`);
      }
    }
    if (strategy.warnings.length > 0) {
      lines.push('');
      for (const warning of strategy.warnings) lines.push(`- 警告：${warning}`);
    }
    lines.push('');
    lines.push('- 隐私：档案只含聚合计数与固定语义关键词，不保存 selector、URL、截图、输入值或原始控件文本');
    lines.push('- 口径：迁移提示只是启发式参考，selector 仍必须来自当前页面快照；不改变可发布/需复核/阻断结论');
    lines.push('');
  }

  return `${lines.join('\n')}\n`;
}

export const CAUSAL_STATUS_LABEL: Record<string, string> = {
  ran: '已完成',
  error: '生成异常',
  disabled: '未启用',
  no_evidence: '无可用证据',
};

export function renderCausal(result: RunResult): string {
  const causal = result.causal;
  if (!causal) return '';
  const lines: string[] = [];
  lines.push('## 跨系统因果假设');
  lines.push('');
  lines.push(`- 状态：${CAUSAL_STATUS_LABEL[causal.status] ?? causal.status}${causal.reason ? `（${causal.reason}）` : ''}`);
  if (causal.provider) lines.push(`- 模型：${causal.provider.name} / ${causal.provider.model}`);
  lines.push(`- 证据：${causal.evidence.length} 条 · 候选接缝 ${causal.seams.filter((seam) => seam.observations > 0).length} 类`);
  const supported = causal.hypotheses.filter((item) => item.status === 'supported').length;
  const unverified = causal.hypotheses.length - supported;
  lines.push(`- 假设：采纳 ${causal.hypotheses.length} 条（有据 ${supported} / 待验证 ${unverified}）· 拒绝 ${causal.rejected.length} 条 · 覆盖接缝 ${result.summary.causalSeamTypes} 类`);
  lines.push(`- 用量：${causal.calls} 次调用（错误 ${causal.errors}）· ${causal.totalTokens} tokens · 成本 ${formatCost(causal.costUsd)}`);
  lines.push(`- 结论下限：有据假设与生成异常只把结论压到「需复核」，不会直接阻断；待验证假设只作线索`);
  if (causal.evidence.length > 0) {
    lines.push('');
    lines.push('### 证据清单');
    lines.push('');
    lines.push('| ID | 系统 | 场景 | 类型 | 状态 | 摘要 | 产物 |');
    lines.push('| --- | --- | --- | --- | --- | --- | --- |');
    for (const item of causal.evidence) {
      lines.push(
        `| ${item.id} | ${systemLabel(item.system)} | ${markdownCell(item.scene ?? '-')} | ${markdownCell(item.kind)} | ${item.bad ? '失败' : '正常'} | ${markdownCell(truncate(item.summary, 160))} | ${item.artifact ? `\`${item.artifact}\`` : '-'} |`,
      );
    }
  }
  if (causal.seams.length > 0) {
    lines.push('');
    lines.push('### 接缝覆盖');
    lines.push('');
    lines.push('| 接缝 | 名称 | 涉及系统 | 证据 | 假设 |');
    lines.push('| --- | --- | --- | --- | --- |');
    for (const seam of causal.seams) {
      lines.push(
        `| ${seam.seam} | ${markdownCell(seam.label)} | ${seam.systems.map((system) => systemLabel(system)).join('、') || '-'} | ${seam.observations} | ${seam.hypotheses} |`,
      );
    }
  }
  lines.push('');
  lines.push('### 假设');
  lines.push('');
  if (causal.hypotheses.length === 0) {
    lines.push('（本次没有采纳任何因果假设）');
  } else {
    lines.push('| ID | 标题 | 接缝 | 状态 | 置信度 | 严重度 | 系统 | 证据 | 因果链 | 预测 |');
    lines.push('| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |');
    for (const item of causal.hypotheses) {
      lines.push(
        `| ${item.id} | ${markdownCell(item.title)} | ${SEAM_LABELS[item.seam] ?? item.seam} | ${item.status === 'supported' ? `有据（失败证据 ${item.badEvidence}）` : '待验证'} | ${item.confidence} | ${item.severity} | ${item.systems.map((system) => systemLabel(system)).join('、')} | ${item.evidence.join(' / ')} | ${markdownCell(truncate(item.cause, 240))} | ${markdownCell(truncate(item.prediction ?? '-', 160))} |`,
      );
    }
  }
  if (causal.rejected.length > 0) {
    lines.push('');
    lines.push('### 被拒绝的候选');
    lines.push('');
    lines.push('| 标题 | 接缝 | 引用证据 | 拒绝原因 |');
    lines.push('| --- | --- | --- | --- |');
    for (const item of causal.rejected) {
      lines.push(
        `| ${markdownCell(item.title)} | ${markdownCell(item.seam ?? '-')} | ${item.evidence.join(' / ') || '-'} | ${markdownCell(item.reason)} |`,
      );
    }
  }
  lines.push('');
  if (result.artifacts.causalJson) {
    lines.push(`数据：\`${result.artifacts.causalJson}\``);
    lines.push('');
  }
  return lines.join('\n');
}

