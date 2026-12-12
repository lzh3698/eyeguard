import type {
  AdapterDiffReport,
  CheckStatus,
  ExplorerStepChange,
  PerfBaselineComparison,
  RunResult,
  SceneResult,
  VisionVerdict,
} from '../types.js';
import { ADAPTER_MATURITY_LABELS } from '../adapters/maturity.js';
import { escapeHtml, formatPercent, truncate, verdictLabel } from '../util.js';
import { SEAM_LABELS, systemLabel } from '../causal/evidence.js';
import { engineBridgeLabel } from '../probe/engines.js';
import { adapterDiffKindLabel, adapterDiffStatusLabel } from '../diff/adapter.js';
import { EVIDENCE_SOURCE_LABELS } from '../record/video-evidence.js';

const CHECK_STATUS_LABEL: Record<CheckStatus, string> = {
  pass: '通过',
  fail: '失败',
  unknown: '未知',
  manual: '人工',
  uncompiled: '未编译',
  not_run: '未执行',
  not_applicable: '不适用',
};

const VISION_LABEL: Record<VisionVerdict, string> = {
  pass: '通过',
  fail: '失败',
  unknown: '未知',
};

function formatCost(value: number | undefined): string {
  return value === undefined ? '未配置单价' : `$${value.toFixed(6)}`;
}

function describePerfBaseline(baseline: PerfBaselineComparison): string {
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

function sceneHeading(scene: SceneResult): string {
  const joint = scene.jointScenario
    ? `（联合 ${scene.jointScenario} / ${scene.jointChannel ?? '-'}）`
    : '';
  return `## 场景：${scene.name}${joint} — ${verdictLabel(scene.verdict)}`;
}

function formatJointValue(value: unknown): string {
  try {
    const text = typeof value === 'string' ? value : JSON.stringify(value);
    return truncate(String(text), 160).replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
  } catch {
    return truncate(String(value), 160).replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
  }
}

function renderJoint(result: RunResult): string {
  const joint = result.joint;
  if (!joint) return '';
  const lines = [
    '## 多适配器联合场景',
    '',
    `- 场景数：${joint.scenarios.length}`,
    `- 提取变量：${joint.extracted} 个（失败 ${joint.extractionFailures}）`,
    '',
  ];
  for (const scenario of joint.scenarios) {
    lines.push(`### 联合场景：${scenario.name} — ${verdictLabel(scenario.verdict)}`);
    lines.push('');
    lines.push(`- 耗时：${scenario.durationMs}ms`);
    if (scenario.error) lines.push(`- 执行错误：${scenario.error}`);
    if (scenario.reasons.length > 0) {
      lines.push('- 场景原因：');
      for (const reason of scenario.reasons) lines.push(`  - ${reason}`);
    }
    lines.push('');
    lines.push('| 通道 | 适配器 | 判定 | 场景 | 提取变量 |');
    lines.push('| --- | --- | --- | --- | --- |');
    for (const channel of scenario.channels) {
      const extracts = channel.extracts.length === 0
        ? '-'
        : channel.extracts.map((extract) => (
          extract.status === 'ok'
            ? `${extract.name}${extract.sensitive ? '（脱敏）' : `=${formatJointValue(extract.value)}`}`
            : `${extract.name}（失败）`
        )).join('<br>');
      lines.push(
        `| ${channel.name} | ${channel.adapter.name}（${channel.type}） | ${verdictLabel(channel.verdict)} | ${channel.sceneNames.join('、')} | ${extracts} |`,
      );
    }
    lines.push('');
    const variables = Object.entries(scenario.variables);
    if (variables.length > 0) {
      lines.push('| 变量 | 值 |');
      lines.push('| --- | --- |');
      for (const [name, value] of variables) {
        lines.push(`| ${name} | ${formatJointValue(value)} |`);
      }
      lines.push('');
    }
    if (scenario.checks.length > 0) {
      lines.push('| ID | 类型 | 状态 | 检查项 | 详情 |');
      lines.push('| --- | --- | --- | --- | --- |');
      for (const check of scenario.checks) {
        lines.push(
          `| ${check.id} | ${check.type} | ${CHECK_STATUS_LABEL[check.status]} | ${check.description.replace(/\|/g, '\\|')} | ${(check.detail ?? '').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ')} |`,
        );
      }
      lines.push('');
    }
  }
  return lines.join('\n');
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

function desktopRetryLine(scene: SceneResult): string | null {
  const failed = (scene.desktop?.attempts ?? []).filter((attempt) => !attempt.ok);
  if (failed.length === 0) return null;
  const detail = failed.map((item) => `第 ${item.attempt} 次 ${item.code ?? '失败'}（${item.durationMs}ms）`).join('；');
  return `- 重试：${detail}，后续尝试成功`;
}

function renderCapture(scene: SceneResult): string {
  if (scene.desktop) {
    const { window, process, controls, logs } = scene.desktop;
    const lines = [
      `- 窗口：${window.title}（${window.bounds.width}x${window.bounds.height}，${window.enabled ? '可用' : '不可用'}）`,
      `- 进程：${process.name || '-'}（PID ${process.pid}）· ${process.alive && process.responding ? '存活且响应' : '已退出或无响应'}`,
      `- 控件：${controls.length} 个`,
      `- 日志：${logs.length} 个文件${logs.some((log) => log.error) ? '（存在读取失败）' : ''}`,
    ];
    lines.push(`- 快照：\`${scene.desktop.snapshot}\``);
    const retry = desktopRetryLine(scene);
    if (retry) lines.push(retry);
    return lines.join('\n');
  }
  if (scene.requests || scene.executions || scene.libraryRuns || scene.perfLoads || scene.embedded) {
    return '（该适配器不采集浏览器控制台与网络，协议/指标结果见场景检查项与适配器证据）';
  }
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
  if (scene.baseline.status === 'not_applicable' || scene.diff.status === 'not_applicable') {
    return `- 截图基线与像素差异：不适用（${scene.diff.message ?? scene.baseline.message ?? '适配器不采集截图'}）`;
  }
  const lines: string[] = [];
  lines.push(`- 基线状态：${scene.baseline.status}${scene.baseline.approvedAt ? `（批准于 ${scene.baseline.approvedAt}）` : ''}`);
  if (scene.baseline.message) lines.push(`- 基线说明：${scene.baseline.message}`);
  if (scene.diff.status === 'compared') {
    lines.push(`- 像素差异：${formatPercent(scene.diff.ratio)}（阈值 ${formatPercent(scene.diff.threshold)}）`);
    lines.push(`- 差异像素：${scene.diff.diffPixels ?? 0} / ${scene.diff.totalPixels ?? 0}，忽略像素：${scene.diff.ignoredPixels ?? 0}`);
  } else {
    lines.push(`- 差异比对：${scene.diff.status}${scene.diff.message ? `（${scene.diff.message}）` : ''}`);
  }
  if (scene.baseline.drift && scene.baseline.drift.status !== 'ok') {
    const label = scene.baseline.drift.status === 'alert' ? '基线漂移告警' : '基线漂移提示';
    const ratios = scene.baseline.drift.ratios.map((ratio) => formatPercent(ratio)).join('、');
    lines.push(`- ${label}：最近连续 ${scene.baseline.drift.consecutive} 次差异接近阈值（${ratios}，阈值 ${formatPercent(scene.baseline.drift.threshold)}），建议治理基线`);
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

function renderDesktop(scene: SceneResult): string {
  if (!scene.desktop) return '（本场景没有桌面快照）';
  const { window, process, controls, logs } = scene.desktop;
  const lines: string[] = [];
  lines.push(`- 窗口：${window.title} · 类名 ${window.className ?? '-'} · 位置 ${window.bounds.x},${window.bounds.y} · 尺寸 ${window.bounds.width}x${window.bounds.height}`);
  lines.push(`- 进程：${process.name || '-'}（PID ${process.pid}）· 响应：${process.responding ? '是' : '否'} · 存活：${process.alive ? '是' : '否'}`);
  lines.push(`- 快照文件：\`${scene.desktop.snapshot}\``);
  const retry = desktopRetryLine(scene);
  if (retry) lines.push(retry);
  lines.push('');
  lines.push('| # | 控件名称 | 类型 | 启用 | 可见 | 边界 | 模式 |');
  lines.push('| --- | --- | --- | --- | --- | --- | --- |');
  controls.slice(0, 40).forEach((control, index) => {
    lines.push(
      `| ${index + 1} | ${markdownCell(control.name || '-')} | ${control.type} | ${control.enabled ? '是' : '否'} | ${control.offscreen ? '否' : '是'} | ${control.bounds.x},${control.bounds.y} ${control.bounds.width}x${control.bounds.height} | ${markdownCell(control.patterns.slice(0, 3).join('、') || '-')} |`,
    );
  });
  if (controls.length > 40) lines.push(`| ... | 其余 ${controls.length - 40} 个控件见快照 | | | | | |`);
  if (logs.length > 0) {
    lines.push('');
    lines.push('#### 日志');
    for (const log of logs) {
      lines.push(`- ${log.path}：${log.error ? log.error : `${log.text.length} 字符${log.truncated ? '（已截断）' : ''}`}`);
    }
  }
  return lines.join('\n');
}

function renderAdapterEvidence(scene: SceneResult): string {
  const lines: string[] = [];
  if (scene.requests && scene.requests.length > 0) {
    lines.push('#### API 请求序列');
    lines.push('');
    lines.push('| # | 名称 | 方法 | URL | 状态 | 耗时 | 数据 |');
    lines.push('| --- | --- | --- | --- | --- | --- | --- |');
    for (const request of scene.requests) {
      const status = request.ok
        ? String(request.status ?? '-')
        : truncate(request.error ?? '失败', 80);
      lines.push(
        `| ${request.index} | ${markdownCell(request.name)} | ${request.method} | ${markdownCell(truncate(request.url, 100))} | ${markdownCell(status)} | ${request.latencyMs}ms | \`${request.artifact}\` |`,
      );
    }
    lines.push('');
  }
  if (scene.executions && scene.executions.length > 0) {
    lines.push('#### CLI 执行序列');
    lines.push('');
    lines.push('| # | 名称 | 命令 | 退出码 | 耗时 | 变更文件 | 数据 |');
    lines.push('| --- | --- | --- | --- | --- | --- | --- |');
    for (const exec of scene.executions) {
      const changed = exec.changedFiles.length > 0
        ? markdownCell(truncate(exec.changedFiles.join('、'), 120))
        : '-';
      lines.push(
        `| ${exec.index} | ${markdownCell(exec.name)} | ${markdownCell(truncate(exec.command, 100))} | ${exec.exitCode ?? 'null'}${exec.signal ? `（${exec.signal}）` : ''} | ${exec.durationMs}ms | ${changed} | \`${exec.artifact}\` |`,
      );
    }
    lines.push('');
  }
  if (scene.libraryRuns && scene.libraryRuns.length > 0) {
    lines.push('#### 库测试运行序列');
    lines.push('');
    lines.push('| # | 名称 | 命令 | 退出码 | 耗时 | 报告 | 数据 |');
    lines.push('| --- | --- | --- | --- | --- | --- | --- |');
    for (const run of scene.libraryRuns) {
      const report = run.reportError
        ? markdownCell(run.reportError)
        : run.report !== undefined ? '已解析' : '-';
      lines.push(
        `| ${run.index} | ${markdownCell(run.name)} | ${markdownCell(truncate(run.command, 100))} | ${run.exitCode ?? 'null'} | ${run.durationMs}ms | ${report} | \`${run.artifact}\` |`,
      );
    }
    lines.push('');
  }
  if (scene.perfLoads && scene.perfLoads.length > 0) {
    lines.push('#### 性能压测序列');
    lines.push('');
    lines.push('| # | 名称 | 方法 | URL | 请求 | 失败 | 错误率 | RPS | p50 | p95 | p99 | 数据 |');
    lines.push('| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |');
    for (const load of scene.perfLoads) {
      lines.push(
        `| ${load.index} | ${markdownCell(load.name)} | ${load.method} | ${markdownCell(truncate(load.url, 100))} | ${load.total} | ${load.failure} | ${formatPercent(load.errorRate)} | ${load.rps} | ${load.p50Ms}ms | ${load.p95Ms}ms | ${load.p99Ms}ms | \`${load.artifact}\` |`,
      );
    }
    const metricErrors = scene.perfLoads.filter((load) => load.metricError);
    for (const load of metricErrors) {
      lines.push('');
      lines.push(`- 指标端点失败（${load.name}）：${load.metricError}`);
    }
    const baselineLoads = scene.perfLoads.filter((load) => load.baseline);
    if (baselineLoads.length > 0) {
      lines.push('');
      lines.push('性能基线：');
      for (const load of baselineLoads) {
        lines.push(`- ${load.name}：${describePerfBaseline(load.baseline!)}`);
        if (load.baseline?.artifact) {
          lines.push(`  - 基线文件：\`${load.baseline.artifact}\``);
        }
      }
    }
    lines.push('');
  }
  if (scene.embedded) {
    lines.push('#### 嵌入式证据');
    lines.push('');
    lines.push(`- 模式：${scene.embedded.mode}${scene.embedded.transport ? ` · ${scene.embedded.transport}` : ''}`);
    lines.push(`- 摘要：${scene.embedded.summary}`);
    lines.push(`- 数据：\`${scene.embedded.artifact}\``);
    if (scene.embedded.frames.length > 0) {
      lines.push('');
      lines.push('| # | 名称 | 发送 | 状态 | 往返 | 预期时限 | 数据 |');
      lines.push('| --- | --- | --- | --- | --- | --- | --- |');
      for (const frame of scene.embedded.frames) {
        lines.push(
          `| ${frame.index} | ${markdownCell(frame.name)} | ${markdownCell(truncate(frame.sent, 80))} | ${frame.status}${frame.error ? `：${markdownCell(truncate(frame.error, 120))}` : ''} | ${frame.rttMs ?? '-'}ms | ${frame.expectWithinMs ?? '-'}ms | \`${frame.artifact}\` |`,
        );
      }
    }
    if (scene.embedded.hil) {
      const hil = scene.embedded.hil;
      const timing = hil.timing;
      lines.push('');
      lines.push('#### HIL 控制与时序');
      lines.push('');
      lines.push(`- 控制接口：${hil.controlUrl} · 可靠度：${hil.reliability}`);
      lines.push(
        `- 时序：${timing.count} 帧 · min ${timing.minRttMs}ms · p50 ${timing.p50RttMs}ms · p95 ${timing.p95RttMs}ms · max ${timing.maxRttMs}ms · 抖动 ${timing.jitterMs}ms`,
      );
      if (hil.actions.length > 0) {
        lines.push('');
        lines.push('| # | 类型 | 名称 | 状态 | HTTP | 耗时 | 验证帧 | 数据 |');
        lines.push('| --- | --- | --- | --- | --- | --- | --- | --- |');
        for (const action of hil.actions) {
          const frame = action.frame
            ? `${action.frame.status}（${action.frame.rttMs ?? '-'}ms）`
            : '-';
          lines.push(
            `| ${action.index} | ${action.kind} | ${markdownCell(action.name)} | ${action.status}${action.error ? `：${markdownCell(truncate(action.error, 120))}` : ''} | ${action.httpStatus ?? '-'} | ${action.durationMs}ms | ${frame} | \`${action.artifact}\` |`,
          );
        }
      }
    }
    if (scene.embedded.logs.length > 0) {
      lines.push('');
      lines.push('#### 嵌入式日志');
      for (const log of scene.embedded.logs) {
        lines.push(`- ${log.path}：${log.error ? log.error : `${log.text.length} 字符${log.truncated ? '（已截断）' : ''}`}`);
      }
    }
    lines.push('');
  }
  return lines.length > 0 ? lines.join('\n') : '（无请求或执行记录）';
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

function renderCritic(scene: SceneResult): string {
  const critic = scene.critic;
  if (!critic) return '（本场景未启用界面评审）';
  const statusLabel = {
    evaluated: '已完成',
    rules_only: '仅规则层',
    all_failed: '模型全部失败',
    no_screenshot: '无截图',
    disabled: '未启用',
    error: '内部错误',
  }[critic.status] ?? critic.status;
  if (critic.status === 'disabled') return '（界面评审未启用）';
  const lines: string[] = [];
  lines.push(`- 状态：${statusLabel}${critic.reason ? `（${critic.reason}）` : ''}`);
  if (critic.layoutScore !== undefined || critic.aestheticScore !== undefined) {
    lines.push(`- 模型评分：布局 ${critic.layoutScore ?? '-'} / 5 · 美观 ${critic.aestheticScore ?? '-'} / 5${critic.scoreGap !== undefined ? ` · 最大分歧 ${critic.scoreGap} 分` : ''}${critic.conflict ? '（冲突，需复核）' : ''}`);
  }
  if (critic.ruleScore !== undefined) {
    lines.push(`- 规则层评分：${critic.ruleScore} / 5 · 规则问题 ${critic.ruleIssues.length} 项`);
  }
  lines.push(`- 结论上限：界面评审低分与模型分歧只进入需复核，不直接阻断发布`);
  if (critic.outputs.length > 0) {
    lines.push('');
    lines.push('| 模型 | 布局 | 美观 | 置信度 | 状态 | 缓存 | tokens | 成本 |');
    lines.push('| --- | --- | --- | --- | --- | --- | --- | --- |');
    for (const output of critic.outputs) {
      const tokens = output.usage ? `${output.usage.inputTokens}/${output.usage.outputTokens}` : '-';
      lines.push(
        `| ${output.provider} | ${output.layoutScore ?? '-'} | ${output.aestheticScore ?? '-'} | ${output.confidence !== undefined ? output.confidence.toFixed(2) : '-'} | ${output.status}${output.error ? `（${truncate(output.error, 120)}）` : ''} | ${output.cached ? '是' : '否'} | ${tokens} | ${formatCost(output.costUsd)} |`,
      );
    }
  }
  if (critic.issues.length > 0) {
    lines.push('');
    lines.push('| 来源 | 类型 | 严重度 | 问题 | 建议 |');
    lines.push('| --- | --- | --- | --- | --- |');
    for (const issue of critic.issues) {
      lines.push(
        `| ${issue.source === 'rule' ? '规则' : '模型'} | ${markdownCell(issue.type)} | ${issue.severity} | ${markdownCell(issue.description)} | ${markdownCell(issue.suggestion ?? '-')} |`,
      );
    }
  }
  return lines.join('\n');
}

function renderSecurity(result: RunResult): string {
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

function renderConsensus(result: RunResult): string {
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

function renderSpec(result: RunResult): string {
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

function renderReviewExceptions(result: RunResult): string {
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

function renderGates(result: RunResult): string {  const lines: string[] = [];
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
  lines.push('');
  return lines.join('\n');
}

const EXPLORE_STATUS_LABEL: Record<string, string> = {
  explored: '已完成',
  budget_exhausted: '预算耗尽',
  failed: '失败',
  disabled: '未启用',
};

const FINDING_SOURCE_LABEL: Record<string, string> = {
  autonomous: '自主发现',
  deterministic: '确定性',
  invariant: '不变式',
  chaos: '混沌发现',
};

const CHAOS_STRATEGY_LABEL: Record<string, string> = {
  composer: '组合动作',
  mutation: '输入变异',
  chaos_mode: '混沌模式',
  seam_probe: '接缝探测',
  llm_hypothesis: 'LLM 假设',
};

const STRATEGY_STATUS_LABEL: Record<string, string> = {
  applied: '已应用',
  disabled: '未启用',
  no_sources: '无其它项目档案',
  no_hints: '档案不足以生成提示',
};

const STRATEGY_HINT_LABEL: Record<string, string> = {
  dead: '死控件提醒',
  failure: '失败提醒',
  success: '成功经验',
  input: '表单组合',
  sequence: '点击组合',
};

const VERIFICATION_LABEL: Record<string, string> = {
  reproduced: '重放通过',
  not_reproduced: '重放未复现',
  visual_only: '仅视觉证据',
  disabled: '未开启验证',
  no_trigger: '无可重放路径',
  path_truncated: '路径过长未验证',
  verification_capped: '超出验证上限',
  budget_exhausted: '重放预算耗尽',
};

function markdownCell(value: string): string {
  return escapeHtml(value).replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
}

function changeSummary(change: ExplorerStepChange, desktop = false): string {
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

function renderExplore(result: RunResult): string {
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
  const autonomous = explore.findings.filter((finding) => finding.source === 'autonomous').length;
  const deterministic = explore.findings.filter((finding) => finding.source === 'deterministic').length;
  const invariant = explore.findings.filter((finding) => finding.source === 'invariant').length;
  const chaosFindings = explore.findings.filter((finding) => finding.source === 'chaos').length;
  const reproducible = explore.bugs.filter((bug) => bug.reproducible).length;
  lines.push(`- 发现：${explore.findings.length} 个（自主 ${autonomous} / 确定性 ${deterministic} / 不变式 ${invariant} / 混沌 ${chaosFindings}）· bug 单 ${explore.bugs.length} 个（可复现 ${reproducible}）`);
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
      const evidence = bug.videoClip
        ? `\`${bug.artifact}\` · [片段](${bug.videoClip})`
        : `\`${bug.artifact}\``;
      lines.push(
        `| ${bug.id} | ${markdownCell(bug.title)} | ${bug.severity} | ${bug.reproducible ? '是' : '否'}（${VERIFICATION_LABEL[bug.verification] ?? bug.verification}，${bug.attempts} 次） | ${markdownCell(history)} | ${minimized} | ${evidence} |`,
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

const CAUSAL_STATUS_LABEL: Record<string, string> = {
  ran: '已完成',
  error: '生成异常',
  disabled: '未启用',
  no_evidence: '无可用证据',
};

function renderCausal(result: RunResult): string {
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

function renderRecordingAndTemporal(scene: SceneResult): string {
  const lines: string[] = [];
  if (scene.recording) {
    if (scene.recording.status === 'recorded') {
      lines.push(`- 录屏：\`${scene.recording.video ?? '-'}\`${scene.recording.warning ? `（${scene.recording.warning}）` : ''}`);
      if (scene.recording.keyframes.length > 0) {
        lines.push(`- 关键帧：${scene.recording.keyframes.map((item) => `\`${item}\``).join('、')}`);
      }
    } else {
      lines.push(`- 录屏失败：${scene.recording.reason ?? '未知原因'}`);
    }
  }
  if (scene.temporal) {
    const temporal = scene.temporal;
    lines.push(`- 帧间：${temporal.summary}${temporal.reason ? `（${temporal.reason}）` : ''}`);
    for (const sample of temporal.samples) {
      for (const frame of sample.frames) {
        lines.push(`  - 帧 ${frame.index}：\`${frame.image}\`（+${frame.timestampMs}ms）`);
      }
      for (const anomaly of sample.anomalies) {
        lines.push(`  - [${anomaly.severity}] ${anomaly.description}`);
      }
    }
    if (temporal.artifact) lines.push(`- 帧间数据：\`${temporal.artifact}\``);
  }
  if (scene.visualTimeline) {
    const timeline = scene.visualTimeline;
    lines.push(`- 视觉时序：${timeline.summary}${timeline.reason ? `（${timeline.reason}）` : ''}`);
    for (const anomaly of timeline.anomalies) {
      lines.push(`  - [${anomaly.severity}] ${anomaly.description}`);
    }
    if (timeline.artifact) lines.push(`- 时序数据：\`${timeline.artifact}\``);
  }
  if (scene.videoEvidence && (scene.videoEvidence.clips.length > 0 || scene.videoEvidence.warning)) {
    const evidence = scene.videoEvidence;
    lines.push(`- 视频证据：${evidence.clips.length} 个片段${evidence.warning ? `（${evidence.warning}）` : ''}`);
    for (const clip of evidence.clips) {
      const mapping = clip.anomalies
        .map((item) => `${item.kind}/${item.severity} 第 ${item.frameIndex} 帧（${(item.atMs / 1000).toFixed(2)}s）`)
        .join('、');
      lines.push(
        `  - ${clip.id}：\`${clip.video}\`（${EVIDENCE_SOURCE_LABELS[clip.source]} ${clip.timelineRun} 第 ${clip.frameIndex} 帧，视频 ${(clip.startMs / 1000).toFixed(1)}s 起，时长 ${(clip.durationMs / 1000).toFixed(1)}s）对齐异常：${mapping}`,
      );
    }
    if (evidence.sheetFrames.length > 0) {
      lines.push(
        `  - 多帧拼图：\`${evidence.contactSheet ?? '-'}\`（${evidence.sheetFrames
          .map((frame) => `第 ${frame.tile} 格=${EVIDENCE_SOURCE_LABELS[frame.source]} ${frame.timelineRun} 第 ${frame.frameIndex} 帧 @${(frame.atMs / 1000).toFixed(2)}s`)
          .join('；')}）`,
      );
    }
    if (evidence.artifact) lines.push(`- 视频证据数据：\`${evidence.artifact}\``);
  }
  if (scene.temporalVlmAdvisory) {
    const advisory = scene.temporalVlmAdvisory;
    lines.push(`- 时序模型观察：${advisory.status}${advisory.reason ? `（${advisory.reason}）` : ''}；${advisory.note}`);
    for (const provider of advisory.providers) {
      if (provider.status === 'ok') {
        lines.push(`  - ${provider.provider}/${provider.model}：${provider.summary ?? '（无观察结论）'}`);
        for (const issue of provider.issues ?? []) {
          lines.push(`    - [${issue.severity}] ${issue.description}${issue.evidenceRegion ? `（${issue.evidenceRegion}）` : ''}`);
        }
      } else {
        lines.push(`  - ${provider.provider}/${provider.model}：调用失败（${provider.error ?? '未知错误'}）`);
      }
    }
    if (advisory.artifact) lines.push(`- 时序观察数据：\`${advisory.artifact}\``);
  }
  if (scene.probeSeries) {
    const series = scene.probeSeries;
    lines.push(`- 探针序列：${series.summary}${series.reason ? `（${series.reason}）` : ''}`);
    for (const anomaly of series.anomalies) {
      lines.push(`  - [${anomaly.severity}] ${anomaly.description}`);
    }
    if (series.artifact) lines.push(`- 序列数据：\`${series.artifact}\``);
  }
  if (scene.replayConsistency) {
    const replay = scene.replayConsistency;
    lines.push(`- 重放一致性：${replay.summary}${replay.reason ? `（${replay.reason}）` : ''}`);
    for (const anomaly of replay.anomalies) {
      lines.push(`  - [${anomaly.severity}] ${anomaly.description}`);
    }
    if (replay.artifact) lines.push(`- 重放数据：\`${replay.artifact}\``);
  }
  if (scene.scriptedCheck) {
    const scripted = scene.scriptedCheck;
    lines.push(`- 剧本断言：${scripted.summary}${scripted.reason ? `（${scripted.reason}）` : ''}`);
    for (const expectation of scripted.expectations) {
      if (expectation.status === 'pass') continue;
      lines.push(`  - [${expectation.status}] ${expectation.description}${expectation.detail ? `：${expectation.detail}` : ''}`);
    }
    for (const anomaly of scripted.anomalies) {
      lines.push(`  - [${anomaly.severity}] ${anomaly.description}`);
    }
    if (scripted.artifact) lines.push(`- 剧本数据：\`${scripted.artifact}\``);
  }
  return lines.length > 0 ? lines.join('\n') : '（本场景未开启录屏或帧间检查）';
}

function renderProbesAndTraversals(scene: SceneResult): string {
  const lines: string[] = [];
  for (const probe of scene.probes ?? []) {
    if (probe.status === 'sampled') {
      const bridge = probe.engine
        ? ` · 桥：${probe.engine.name} ${engineBridgeLabel(probe.engine.bridge)}`
        : '';
      lines.push(`- 探针 \`${probe.name}\`：${probe.summary}${bridge}${probe.artifact ? ` · 数据：\`${probe.artifact}\`` : ''}`);
      if (probe.preview) lines.push(`  - 预览：\`${truncate(probe.preview, 300)}\``);
      for (const warning of probe.engine?.warnings ?? []) {
        lines.push(`  - 桥提示：${warning}`);
      }
    } else {
      lines.push(`- 探针 \`${probe.name}\` 失败：${probe.error ?? '未知原因'}`);
    }
  }
  for (const traversal of scene.traversals ?? []) {
    const label = traversal.dimension === '3d'
      ? (traversal.mode === 'vlm'
        ? '3D VLM 目标驱动游历'
        : traversal.mode === 'path'
          ? `3D 导航网格路径「${traversal.pathName ?? '-'}」`
          : '3D 导航网格随机游历')
      : (traversal.mode === 'path'
        ? `脚本路径「${traversal.pathName ?? '-'}」`
        : '随机游历');
    lines.push(`- ${label}：${traversal.status === 'completed' ? '完成' : '失败'} · ${traversal.summary}`);
    if (traversal.artifact) lines.push(`  - 数据：\`${traversal.artifact}\``);
    if (traversal.vlm) {
      const vlm = traversal.vlm;
      const cost = vlm.costUsd === undefined ? '未计价' : `$${vlm.costUsd.toFixed(4)}`;
      lines.push(
        `  - VLM 决策：目标「${vlm.goal}」· ${vlm.provider}/${vlm.model} · ${vlm.decisions.length} 次决策 / ${vlm.calls} 次调用（失败 ${vlm.errors}）· tokens ${vlm.inputTokens}/${vlm.outputTokens} · 成本 ${cost}`,
      );
      for (const decision of vlm.decisions) {
        const outcome = decision.done
          ? '结束探索'
          : decision.ok
            ? `目标 ${decision.target}（${decision.route?.join(' → ') ?? decision.target}，${decision.hops} 步）`
            : `目标 ${decision.target ?? '-'} 失败：${decision.error ?? '未知原因'}`;
        lines.push(`    - 决策 ${decision.index}：${outcome} · ${decision.thought}${decision.screenshot ? `（证据：\`${decision.screenshot}\`）` : ''}`);
      }
    }
    for (const finding of traversal.findings) {
      lines.push(
        `  - [${finding.severity}] ${finding.kind}：${finding.description}${finding.screenshot ? `（证据：\`${finding.screenshot}\`）` : ''}`,
      );
    }
  }
  return lines.length > 0 ? lines.join('\n') : '（本场景没有探针或游历数据）';
}

const RELIABILITY_LABEL: Record<string, string> = {
  high: '高',
  'medium-high': '中高',
  medium: '中',
  low: '低',
};

function renderAdapterDiffs(result: RunResult): string {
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

function renderReview(result: RunResult): string {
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

export function renderMarkdown(result: RunResult): string {
  const lines: string[] = [];
  lines.push(`# 火眼验收报告：${result.project}`);
  lines.push('');
  lines.push(`**结论：${result.verdictLabel}**`);
  lines.push('');
  lines.push(`- 运行 ID：\`${result.runId}\``);
  lines.push(`- 开始时间：${result.createdAt}`);
  lines.push(`- 结束时间：${result.finishedAt ?? '-'}`);
  lines.push(`- 适配器：${result.adapter.name}（${result.type}）· 成熟度：${ADAPTER_MATURITY_LABELS[result.adapter.maturity] ?? result.adapter.maturity}（${result.adapter.maturity}）· 判定可靠性：${RELIABILITY_LABEL[result.adapter.reliability] ?? result.adapter.reliability}`);
  for (const note of result.adapter.reliability_notes) lines.push(`  - 可靠性说明：${note}`);
  for (const point of result.adapter.human_in_loop) lines.push(`  - 人工介入点：${point}`);
  lines.push(`- 配置快照：\`${result.artifacts.configSnapshot}\``);
  lines.push(`- 环境：Node ${result.environment.node} · ${result.environment.platform} · ${result.environment.browser} · ${result.environment.viewport[0]}x${result.environment.viewport[1]}`);
  lines.push('');
  lines.push('## 汇总');
  lines.push('');
  lines.push(`- 场景：${result.summary.sceneCount}（通过 ${result.summary.passed} / 需复核 ${result.summary.needsReview} / 阻断 ${result.summary.blocked}）`);
  lines.push(`- 确定性失败：${result.summary.deterministicFailures}`);
  if (result.summary.protocolChecks > 0 || result.summary.metricChecks > 0) {
    lines.push(`- 协议/指标检查：协议 ${result.summary.protocolChecks}（失败 ${result.summary.protocolFailures}）/ 指标 ${result.summary.metricChecks}（失败 ${result.summary.metricFailures}）`);
  }
  if (result.summary.apiRequests > 0) {
    lines.push(`- API 请求：${result.summary.apiRequests} 次（失败 ${result.summary.apiRequestFailures}）`);
  }
  if (result.summary.cliExecs > 0) {
    lines.push(`- CLI 执行：${result.summary.cliExecs} 次（失败 ${result.summary.cliFailures}）`);
  }
  if (result.summary.libraryRuns > 0) {
    lines.push(`- 库运行：${result.summary.libraryRuns} 次（失败 ${result.summary.libraryFailures}）`);
  }
  if (result.security) {
    lines.push(`- 安全审查：${result.security.status} · 开放发现 ${result.security.summary.open} · 已接受 ${result.security.summary.accepted} · 扫描错误 ${result.security.summary.scannerErrors} · 门禁 ${result.security.verdictImpact}`);
  }
  if (result.consensus) {
    lines.push(`- 多检测器共识：${result.consensus.groups.length} 组（通过 ${result.consensus.passed} / 失败 ${result.consensus.failed} / 冲突 ${result.consensus.conflicts} / 证据不完整 ${result.consensus.incomplete}）· 门禁 ${result.consensus.verdictImpact}`);
  }
  if (result.spec) {
    lines.push(`- 验证规格：${result.spec.status}${result.spec.changedSections.length > 0 ? `（变更 ${result.spec.changedSections.join('、')}）` : ''}`);
  }
  if (result.reviewExceptions) {
    lines.push(`- 签名例外：${result.reviewExceptions.status} · 自动关闭 ${result.reviewExceptions.applied.length} 个复核单元 · 忽略 ${result.reviewExceptions.ignored.length}`);
  }
  if (result.summary.perfLoads > 0) {
    const baselineNotes: string[] = [];
    if (result.summary.perfBaselineMissing > 0) {
      baselineNotes.push(`缺基线 ${result.summary.perfBaselineMissing}`);
    }
    if (result.summary.perfBaselineRegressions > 0) {
      baselineNotes.push(`基线回退 ${result.summary.perfBaselineRegressions}`);
    }
    lines.push(
      `- 性能压测：${result.summary.perfLoads} 轮（失败请求 ${result.summary.perfErrors}，最高 p95 ${result.summary.perfP95Ms ?? '-'}ms${baselineNotes.length > 0 ? `，${baselineNotes.join('，')}` : ''}）`,
    );
  }
  if (result.summary.embeddedFrames > 0) {
    lines.push(`- 嵌入式帧：${result.summary.embeddedFrames} 帧（失败 ${result.summary.embeddedFailures}）`);
  }
  if (result.summary.embeddedHilActions > 0) {
    lines.push(`- HIL 控制：${result.summary.embeddedHilActions} 次（失败 ${result.summary.embeddedHilFailures}）`);
  }
  if (result.adapterDiff) {
    lines.push(`- 适配器差异：${result.adapterDiff.summary.total} 项（有变化 ${result.adapterDiff.summary.changed} / 新增 ${result.adapterDiff.summary.added} / 移除 ${result.adapterDiff.summary.removed} / 无参考 ${result.adapterDiff.summary.noReference}）`);
  }
  lines.push(`- 控制台错误：${result.summary.consoleErrors}`);
  lines.push(`- 网络失败：${result.summary.networkFailures}`);
  lines.push(`- 未编译检查项：${result.summary.uncompiled}`);
  lines.push(`- unknown：${result.summary.unknown}`);
  lines.push(`- 差异超阈值场景：${result.summary.diffExceeded}`);
  lines.push(`- 视觉检查：${result.summary.visionChecks}（通过 ${result.vision.passed} / 失败 ${result.vision.failed} / 未知 ${result.vision.unknown} / 冲突 ${result.vision.conflicts}）`);
  lines.push(`- 视觉提供方调用：${result.vision.providerCalls}（错误 ${result.vision.providerErrors} / 缓存命中 ${result.vision.cachedCalls}）`);
  lines.push(`- 视觉成本：${formatCost(result.vision.costUsd)}（tokens ${result.vision.inputTokens}/${result.vision.outputTokens}）`);
  if (result.cost?.totalUsd !== undefined) {
    const detail = result.cost.sources
      .filter((source) => source.costUsd !== undefined)
      .map((source) => `${source.label} ${formatCost(source.costUsd)}`)
      .join(' · ');
    lines.push(
      `- 模型成本合计：$${result.cost.totalUsd.toFixed(6)}${detail ? `（${detail}）` : ''}${(result.cost.unpricedCalls ?? 0) > 0 ? ` · ${(result.cost.unpricedCalls ?? 0)} 次未计价（未计入合计）` : ''}${result.cost.limitUsd !== undefined ? ` · 预算 $${result.cost.limitUsd.toFixed(6)}${result.cost.exceeded ? '（已超限）' : ''}` : ''}`,
    );
  } else if (result.cost?.limitUsd !== undefined) {
    lines.push(`- 模型成本合计：未配置单价（${(result.cost.unpricedCalls ?? 0)} 次调用未计价），预算 $${result.cost.limitUsd.toFixed(6)} 无法核对`);
  } else if (result.cost && (result.cost.unpricedCalls ?? 0) > 0) {
    lines.push(`- 模型成本合计：${(result.cost.unpricedCalls ?? 0)} 次模型调用未配置单价，未计入合计`);
  }
  if (result.summary.criticScenes > 0 || result.scenes.some((scene) => scene.critic?.enabled)) {
    lines.push(`- 界面评审：${result.summary.criticScenes} 个场景 / ${result.summary.criticIssues} 个问题（高 ${result.summary.criticHighIssues}）/ 评分冲突 ${result.summary.criticConflicts}（最高只进需复核）`);
  }
  if (result.summary.recordedScenes > 0
    || result.scenes.some((scene) => scene.temporal)
    || result.scenes.some((scene) => scene.visualTimeline)) {
    const timelineAnomalies = result.scenes.reduce(
      (sum, scene) => sum + (scene.visualTimeline?.anomalies.length ?? 0),
      0,
    );
    const timelinePart = result.scenes.some((scene) => scene.visualTimeline)
      ? ` / 视觉时序异常 ${timelineAnomalies} 个（最高只进需复核）`
      : '';
    lines.push(`- 录屏与帧间：${result.summary.recordedScenes} 个场景录屏 / ${result.summary.keyframes} 张关键帧 / 帧间异常 ${result.summary.temporalAnomalies} 个（高 ${result.summary.temporalHighAnomalies}，最高只进需复核）${timelinePart}`);
  }
  if (result.summary.probeChecks > 0 || result.summary.probeScenes > 0) {
    lines.push(`- 引擎探针：${result.summary.probeChecks} 个检查（失败 ${result.summary.probeFailures}）/ ${result.summary.probeScenes} 个场景采样成功`);
  }
  if (result.scenes.some((scene) => scene.probeSeries)) {
    const seriesSamples = result.scenes.reduce(
      (sum, scene) => sum + (scene.probeSeries?.samples ?? 0),
      0,
    );
    const seriesAnomalies = result.scenes.reduce(
      (sum, scene) => sum + (scene.probeSeries?.anomalies.length ?? 0),
      0,
    );
    const seriesHigh = result.scenes.reduce(
      (sum, scene) => sum
        + (scene.probeSeries?.anomalies.filter((item) => item.severity === 'high').length ?? 0),
      0,
    );
    lines.push(`- 探针序列：${seriesSamples} 次采样 / 参数异常 ${seriesAnomalies} 个（高 ${seriesHigh}，最高只进需复核）`);
  }
  if (result.scenes.some((scene) => scene.replayConsistency)) {
    const replayScenes = result.scenes.filter((scene) => scene.replayConsistency);
    const replayRuns = replayScenes.reduce(
      (sum, scene) => sum + (scene.replayConsistency?.runs.length ?? 0),
      0,
    );
    const replayMismatches = replayScenes.reduce(
      (sum, scene) => sum + (scene.replayConsistency?.comparisons.reduce(
        (acc, item) => acc + item.mismatchedFrames,
        0,
      ) ?? 0),
      0,
    );
    const replayHigh = replayScenes.reduce(
      (sum, scene) => sum
        + (scene.replayConsistency?.anomalies.filter((item) => item.severity === 'high').length ?? 0),
      0,
    );
    lines.push(`- 重放一致性：${replayRuns} 次重放 / 不一致 ${replayMismatches} 帧（高 ${replayHigh}，最高只进需复核）`);
  }
  if (result.scenes.some((scene) => scene.scriptedCheck)) {
    const scriptedScenes = result.scenes.filter((scene) => scene.scriptedCheck);
    const scriptedTotal = scriptedScenes.reduce(
      (sum, scene) => sum + (scene.scriptedCheck?.expectations.length ?? 0),
      0,
    );
    const scriptedFailed = scriptedScenes.reduce(
      (sum, scene) => sum + (scene.scriptedCheck?.failed ?? 0),
      0,
    );
    const scriptedErrored = scriptedScenes.reduce(
      (sum, scene) => sum + (scene.scriptedCheck?.errored ?? 0),
      0,
    );
    const scriptedHigh = scriptedScenes.reduce(
      (sum, scene) => sum
        + (scene.scriptedCheck?.anomalies.filter((item) => item.severity === 'high').length ?? 0),
      0,
    );
    lines.push(`- 剧本断言：${scriptedTotal} 项期望 / 不符 ${scriptedFailed} 项（高 ${scriptedHigh}，最高只进需复核）${scriptedErrored > 0 ? ` / 无法判定 ${scriptedErrored} 项` : ''}`);
  }
  if (result.scenes.some((scene) => scene.traversals)) {
    const coverage = result.summary.traversalCoverage;
    const traversalLabel = result.type === 'game3d' ? '3D 游历' : '2D 游历';
    lines.push(
      `- ${traversalLabel}：${result.summary.traversalSteps} 步 / 发现问题 ${result.summary.traversalFindings} 个${coverage === undefined ? '' : ` / 平均覆盖 ${formatPercent(coverage)}`}（高严重度直接阻断）`,
    );
  }
  if (result.summary.traversalVlmDecisions > 0) {
    const cost = result.summary.traversalVlmCostUsd === undefined
      ? '未计价'
      : formatCost(result.summary.traversalVlmCostUsd);
    lines.push(
      `- VLM 游历决策：${result.summary.traversalVlmDecisions} 次 / 模型调用 ${result.summary.traversalVlmCalls}（失败 ${result.summary.traversalVlmErrors}）· 成本 ${cost}`,
    );
  }
  lines.push(`- 待人工主观项：${result.summary.manualChecks}`);
  if (result.explore) {
    lines.push(`- 自主探索：${result.summary.exploreSteps} 步 / ${result.summary.exploreStates} 个状态 / ${result.summary.exploreBugs} 个 bug 单 / 自主发现 ${result.summary.autonomousFindings} 项`);
    if (result.explore.chaos) {
      lines.push(`- 混沌探索：${result.summary.chaosExperiments} 个实验 / ${result.summary.chaosFindings} 个发现（最高需复核）`);
    }
  }
  if (result.causal) {
    const causal = result.causal;
    lines.push(
      `- 跨系统因果假设：${CAUSAL_STATUS_LABEL[causal.status] ?? causal.status} / 证据 ${causal.evidence.length} 条 / 假设 ${causal.hypotheses.length} 条（有据 ${result.summary.causalSupported}，待验证 ${result.summary.causalUnverified}）/ 拒绝 ${causal.rejected.length} 条 / 接缝 ${result.summary.causalSeamTypes} 类（有据假设最高需复核）`,
    );
  }
  if (result.joint) {
    const joint = result.joint;
    const channels = joint.scenarios.reduce((sum, scenario) => sum + scenario.channels.length, 0);
    const failures = joint.scenarios.reduce(
      (sum, scenario) => sum + scenario.checks.filter((check) => check.status === 'fail').length,
      0,
    );
    lines.push(
      `- 多适配器联合场景：${joint.scenarios.length} 个 / 通道 ${channels} 个 / 提取变量 ${joint.extracted} 个（失败 ${joint.extractionFailures}）/ 联合检查失败 ${failures} 个`,
    );
  }
  lines.push('');

  if (result.reasons.length > 0) {
    lines.push('## 结论原因');
    lines.push('');
    for (const reason of result.reasons) lines.push(`- ${reason}`);
    lines.push('');
  }

  const reviewSection = renderReview(result);
  if (reviewSection) lines.push(reviewSection);

  const securitySection = renderSecurity(result);
  if (securitySection) lines.push(securitySection);
  const consensusSection = renderConsensus(result);
  if (consensusSection) lines.push(consensusSection);
  const specSection = renderSpec(result);
  if (specSection) lines.push(specSection);
  const exceptionSection = renderReviewExceptions(result);
  if (exceptionSection) lines.push(exceptionSection);
  lines.push(renderGates(result));
  const exploreSection = renderExplore(result);
  if (exploreSection) lines.push(exploreSection);
  const causalSection = renderCausal(result);
  if (causalSection) lines.push(causalSection);
  const adapterDiffSection = renderAdapterDiffs(result);
  if (adapterDiffSection) lines.push(adapterDiffSection);
  const jointSection = renderJoint(result);
  if (jointSection) lines.push(jointSection);
  lines.push('## 场景详情');
  lines.push('');
  const isVisualScene = (scene: SceneResult): boolean => {
    const type = scene.jointChannelType ?? result.type;
    return type === 'web'
      || type === 'game2d'
      || type === 'game3d'
      || type === 'desktop';
  };
  for (const scene of result.scenes) {
    const isVisual = isVisualScene(scene);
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
    if (isVisual) {
      lines.push('### 视觉交叉投票');
      lines.push('');
      lines.push(renderVision(scene));
      lines.push('');
    }
    if (scene.critic) {
      lines.push('### 布局与美观评审');
      lines.push('');
      lines.push(renderCritic(scene));
      lines.push('');
    }
    if (scene.recording || scene.temporal || scene.visualTimeline || scene.probeSeries || scene.replayConsistency || scene.scriptedCheck) {
      lines.push('### 录屏与帧间检查');
      lines.push('');
      lines.push(renderRecordingAndTemporal(scene));
      lines.push('');
    }
    if (scene.probes || scene.traversals) {
      const sectionTitle = (scene.jointChannelType ?? result.type) === 'game3d'
        ? (scene.traversals?.some((item) => item.dimension === '3d') ? '引擎探针与 3D 游历' : '引擎探针')
        : '引擎探针与 2D 游历';
      lines.push(`### ${sectionTitle}`);
      lines.push('');
      lines.push(renderProbesAndTraversals(scene));
      lines.push('');
    }
    if (scene.desktop) {
      lines.push('### 桌面窗口与控件树');
      lines.push('');
      lines.push(renderDesktop(scene));
      lines.push('');
    }
    lines.push('### 采集');
    lines.push('');
    lines.push(renderCapture(scene));
    lines.push('');
    lines.push('### 基线与差异');
    lines.push('');
    lines.push(renderDiff(scene));
    lines.push('');
    if (isVisual) {
      lines.push('### 证据');
      lines.push('');
      lines.push(renderEvidence(scene));
      lines.push('');
    } else {
      lines.push('### 请求/执行证据');
      lines.push('');
      lines.push(renderAdapterEvidence(scene));
      lines.push('');
    }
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
  lines.push('适配器范围：统一门禁内核 + Web / API / CLI / 2D 游戏 / 3D 游戏 / 桌面 / 库 / 性能 / 嵌入式适配器。Web 与游戏走浏览器与视觉链路；API / CLI / 库 / 性能 / 嵌入式不启动浏览器，以协议、指标、请求与执行产物取证；桌面走 Windows UI Automation。视觉、控制台、截图类检查在不适用时标记为不适用。');
  lines.push('');
  lines.push('可发布 = 确定性/协议/指标检查全过 + Web 无控制台/网络错误 + 基线已批准且差异未超阈值 + 视觉一致通过 + 界面评审无中高严重度问题且评分不冲突 + 录屏成功且无帧间异常 + 覆盖率达标 + 风险预算内 + 探索无确定性异常、无自主发现 + 因果假设无有据项；需复核 = 基线候选、差异超阈值、视觉冲突/unknown、界面评审低分或评分冲突、录屏失败、帧间异常、比对异常、自主发现异常、混沌发现、混沌预算耗尽或执行异常、探索预算耗尽或未完成、跨系统因果假设有据或生成异常；阻断 = 断言失败、协议/指标失败、请求/执行动作失败、Web 控制台/网络错误、未编译检查项、视觉一致高严重度失败、探索确定性异常/不变式失败、Bug 历史索引写入失败、覆盖率不达标、风险预算熔断、运行失败。');
  lines.push('Bug 历史中的「未再出现」只表示该次探索已完成且未复现，不等于已修复；EyeGuard 不会自动把历史 Bug 标记为已修复。');
  lines.push('跨项目策略迁移只注入聚合后的语义提示，不包含 selector、URL、截图、输入值或原始控件文本；提示不改变三态结论，selector 仍必须来自当前页面快照。');
  lines.push('跨系统因果假设由模型生成、经证据编号与接缝系统校验；「有据」只代表引用了失败证据，仍需人工确认因果链，EyeGuard 不自动归因。');
  lines.push('基线漂移提示只说明最近连续运行接近阈值：watch 级仅提示治理，连续次数达到 baseline.drift_alert_runs 的 alert 级会把场景升级为需复核；批准前可用 approve --dry-run 查看基线影响分析。');
  lines.push('');
  return lines.join('\n');
}
