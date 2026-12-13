// Markdown 报告场景级区块：采集、检查、视觉、录屏、探针。拆分自 report/markdown.ts，输出必须逐字节稳定（见 test/report-golden.test.ts）。
import type {
  SceneResult,
} from '../../../types.js';
import path from 'node:path';
import { formatPercent, truncate } from '../../../util.js';
import { engineBridgeLabel } from '../../../probe/engines.js';
import { EVIDENCE_SOURCE_LABELS } from '../../../record/video-evidence.js';
import { CHECK_STATUS_LABEL, VISION_LABEL, formatCost, describePerfBaseline, markdownCell } from './common.js';

export function renderChecks(scene: SceneResult): string {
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

export function desktopRetryLine(scene: SceneResult): string | null {
  const failed = (scene.desktop?.attempts ?? []).filter((attempt) => !attempt.ok);
  if (failed.length === 0) return null;
  const detail = failed.map((item) => `第 ${item.attempt} 次 ${item.code ?? '失败'}（${item.durationMs}ms）`).join('；');
  return `- 重试：${detail}，后续尝试成功`;
}

export function renderCapture(scene: SceneResult): string {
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

export function renderDiff(scene: SceneResult): string {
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

export function renderEvidence(scene: SceneResult): string {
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

export function renderDesktop(scene: SceneResult): string {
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

export function renderAdapterEvidence(scene: SceneResult): string {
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

export function renderVision(scene: SceneResult): string {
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

export function renderCritic(scene: SceneResult): string {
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

export function renderRecordingAndTemporal(scene: SceneResult): string {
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

export function renderProbesAndTraversals(scene: SceneResult): string {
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

