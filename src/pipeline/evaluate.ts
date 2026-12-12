// 场景级评估：基线比对、视觉汇总与成本汇总（D-102 从 run.ts 拆出）。
import { copyFile } from 'node:fs/promises';
import path from 'node:path';
import type {
  BaselineInfo,
  CausalResult,
  Config,
  DiffResult,
  ExploreResult,
  RunCostReport,
  SceneResult,
  VisionRunSummary,
} from '../types.js';
import {
  baselineImagePath,
  installBaseline,
  readBaselineMeta,
} from '../baseline/store.js';
import { evaluateSceneDrift } from '../baseline/governance.js';
import { compareImages, ImageSizeMismatchError } from '../diff/compare.js';
import { fileExists, relativeTo, sha256File, truncate } from '../util.js';

export async function evaluateBaselineAndDiff(
  config: Config,
  sceneName: string,
  sceneDir: string,
  runDir: string,
  currentAbs: string | null,
  runId: string,
  viewport: [number, number] = [config.viewport.width, config.viewport.height],
  sceneFailed = false,
): Promise<{ baseline: BaselineInfo; diff: DiffResult }> {
  const threshold = config.diff.pixelThreshold;
  if (sceneFailed) {
    // 失败现场（弹窗、报错页、loading 态）不能成为基线，否则后续真实缺陷会被“基线一致”掩盖。
    return {
      baseline: { status: 'missing', message: '场景执行失败，未生成或更新基线' },
      diff: { status: 'no_screenshot', threshold, message: '场景执行失败，跳过基线比对' },
    };
  }
  const baselineAbs = baselineImagePath(config, sceneName);
  const meta = await readBaselineMeta(config, sceneName);
  const hasBaseline = await fileExists(baselineAbs);

  if (!currentAbs) {
    return {
      baseline: hasBaseline && meta
        ? {
            status: 'approved',
            approvedAt: meta.approvedAt,
            approvedBy: meta.approvedBy,
            runId: meta.runId,
            viewport: meta.viewport,
            message: '已有基线，但本场景未采集截图',
          }
        : { status: 'missing', message: '未采集截图，无法建立或比对基线' },
      diff: { status: 'no_screenshot', threshold, message: '未采集截图' },
    };
  }

  const currentImage = relativeTo(runDir, currentAbs);

  if (!hasBaseline) {
    if (config.baseline.requireApproval) {
      return {
        baseline: {
          status: 'candidate',
          message: `首次运行，已生成候选基线；确认截图无误后执行：eyeguard approve ${runId} ${sceneName}`,
        },
        diff: { status: 'no_baseline', threshold, currentImage },
      };
    }
    const installed = await installBaseline(config, sceneName, {
      sourceImage: currentAbs,
      runId,
      viewport,
      approvedBy: 'auto (require_approval=false)',
    });
    const baselineCopy = path.join(sceneDir, 'baseline.png');
    await copyFile(baselineAbs, baselineCopy);
    const stats = await compareImages({
      baselinePath: baselineAbs,
      currentPath: currentAbs,
      diffPath: path.join(sceneDir, 'diff.png'),
      pixelmatchThreshold: config.diff.pixelmatchThreshold,
      ignoreRegions: config.diff.ignoreRegions,
    });
    return {
      baseline: {
        status: 'approved',
        approvedAt: installed.approvedAt,
        approvedBy: installed.approvedBy,
        runId: installed.runId,
        viewport: installed.viewport,
        message: '已按配置自动批准基线（require_approval=false）',
      },
      diff: {
        status: 'compared',
        threshold,
        ratio: stats.ratio,
        diffPixels: stats.diffPixels,
        totalPixels: stats.totalPixels,
        ignoredPixels: stats.ignoredPixels,
        width: stats.width,
        height: stats.height,
        baselineImage: relativeTo(runDir, baselineCopy),
        currentImage,
        diffImage: relativeTo(runDir, path.join(sceneDir, 'diff.png')),
      },
    };
  }

  const baselineCopy = path.join(sceneDir, 'baseline.png');
  await copyFile(baselineAbs, baselineCopy);
  const baselineImage = relativeTo(runDir, baselineCopy);

  let baselineInfo: BaselineInfo;
  if (!meta) {
    baselineInfo = {
      status: 'mismatch',
      message: '基线图片存在但缺少 meta.json，无法确认已经过人工批准',
    };
  } else if (
    meta.viewport[0] !== viewport[0]
    || meta.viewport[1] !== viewport[1]
  ) {
    baselineInfo = {
      status: 'mismatch',
      approvedAt: meta.approvedAt,
      approvedBy: meta.approvedBy,
      runId: meta.runId,
      viewport: meta.viewport,
      message: `基线分辨率 ${meta.viewport[0]}x${meta.viewport[1]} 与当前视口 ${viewport[0]}x${viewport[1]} 不一致`,
    };
  } else {
    const actualSha = meta.sha256 ? await sha256File(baselineAbs) : '';
    if (meta.sha256 && actualSha !== meta.sha256) {
      baselineInfo = {
        status: 'mismatch',
        approvedAt: meta.approvedAt,
        approvedBy: meta.approvedBy,
        runId: meta.runId,
        viewport: meta.viewport,
        message: `基线文件哈希与审批记录不一致（记录 ${meta.sha256.slice(0, 12)}…，实际 ${actualSha.slice(0, 12)}…），可能被外部修改；请重新批准基线`,
      };
    } else {
      baselineInfo = {
        status: 'approved',
        approvedAt: meta.approvedAt,
        approvedBy: meta.approvedBy,
        runId: meta.runId,
        viewport: meta.viewport,
      };
    }
  }

  try {
    const stats = await compareImages({
      baselinePath: baselineAbs,
      currentPath: currentAbs,
      diffPath: path.join(sceneDir, 'diff.png'),
      pixelmatchThreshold: config.diff.pixelmatchThreshold,
      ignoreRegions: config.diff.ignoreRegions,
    });
    const drift = await evaluateSceneDrift(config, sceneName, runId);
    return {
      baseline: { ...baselineInfo, drift },
      diff: {
        status: 'compared',
        threshold,
        ratio: stats.ratio,
        diffPixels: stats.diffPixels,
        totalPixels: stats.totalPixels,
        ignoredPixels: stats.ignoredPixels,
        width: stats.width,
        height: stats.height,
        baselineImage,
        currentImage,
        diffImage: relativeTo(runDir, path.join(sceneDir, 'diff.png')),
      },
    };
  } catch (error) {
    if (error instanceof ImageSizeMismatchError) {
      return {
        baseline: {
          ...baselineInfo,
          status: 'mismatch',
          message: `${error.message}；请重新采集并批准基线`,
        },
        diff: {
          status: 'size_mismatch',
          threshold,
          baselineImage,
          currentImage,
          message: error.message,
        },
      };
    }
    return {
      baseline: baselineInfo,
      diff: {
        status: 'error',
        threshold,
        baselineImage,
        currentImage,
        message: truncate((error as Error).message, 500),
      },
    };
  }
}

export function summarizeVision(config: Config, scenes: SceneResult[]): VisionRunSummary {
  const outputs = scenes.flatMap((scene) => scene.vision?.outputs ?? []);
  const votes = scenes.flatMap((scene) => scene.vision?.votes ?? []);
  const costValues = outputs
    .map((output) => output.costUsd)
    .filter((value): value is number => typeof value === 'number');
  const inputTokens = outputs.reduce((sum, output) => sum + (output.usage?.inputTokens ?? 0), 0);
  const outputTokens = outputs.reduce((sum, output) => sum + (output.usage?.outputTokens ?? 0), 0);
  return {
    enabled: config.vision.enabled,
    providers: config.vision.providers.map((provider) => provider.name),
    checks: votes.length,
    passed: votes.filter((vote) => vote.verdict === 'pass').length,
    failed: votes.filter((vote) => vote.verdict === 'fail').length,
    unknown: votes.filter((vote) => vote.verdict === 'unknown').length,
    conflicts: votes.filter((vote) => vote.conflict).length,
    highIssues: votes.filter((vote) => vote.verdict === 'fail' && vote.highSeverity).length,
    providerCalls: outputs.length,
    providerErrors: outputs.filter((output) => output.status === 'error').length,
    cachedCalls: outputs.filter((output) => output.cached).length,
    inputTokens,
    outputTokens,
    costUsd: costValues.length > 0 ? costValues.reduce((sum, value) => sum + value, 0) : undefined,
  };
}

export function summarizeCost(
  config: Config,
  scenes: SceneResult[],
  vision: VisionRunSummary,
  explore: ExploreResult | undefined,
  causal: CausalResult | undefined,
): RunCostReport {
  const sources: RunCostReport['sources'] = [];
  const push = (source: RunCostReport['sources'][number]): void => {
    if ((source.calls ?? 0) === 0 && (source.tokens ?? 0) === 0 && source.costUsd === undefined) {
      return;
    }
    sources.push(source);
  };

  push({
    kind: 'vision',
    label: '视觉交叉投票',
    costUsd: vision.costUsd,
    tokens: vision.inputTokens + vision.outputTokens,
    calls: vision.providerCalls,
    cachedCalls: vision.cachedCalls,
  });

  const criticOutputs = scenes.flatMap((scene) => scene.critic?.outputs ?? []);
  const criticCosts = criticOutputs
    .map((output) => output.costUsd)
    .filter((value): value is number => typeof value === 'number');
  push({
    kind: 'critic',
    label: '界面评审',
    costUsd: criticCosts.length > 0 ? criticCosts.reduce((sum, value) => sum + value, 0) : undefined,
    tokens: criticOutputs.reduce((sum, output) => sum + (output.usage?.totalTokens ?? 0), 0),
    calls: criticOutputs.length,
    cachedCalls: criticOutputs.filter((output) => output.cached).length,
  });

  if (explore) {
    push({
      kind: 'explorer',
      label: '自主探索决策',
      costUsd: explore.plannerCostUsd,
      tokens: explore.plannerTokens,
      calls: explore.plannerCalls,
    });
    if (explore.chaos) {
      push({
        kind: 'chaos',
        label: '混沌探索',
        costUsd: explore.chaos.costUsd,
        tokens: explore.chaos.tokens,
      });
    }
  }

  if (causal) {
    push({
      kind: 'causal',
      label: '跨系统因果假设',
      costUsd: causal.costUsd,
      tokens: causal.totalTokens,
      calls: causal.calls,
    });
  }

  const vlmSummaries = scenes.flatMap(
    (scene) => (scene.traversals ?? []).map((traversal) => traversal.vlm).filter(
      (vlm): vlm is NonNullable<typeof vlm> => vlm !== undefined,
    ),
  );
  const traversalCosts = vlmSummaries
    .map((vlm) => vlm.costUsd)
    .filter((value): value is number => typeof value === 'number');
  push({
    kind: 'traversal_vlm',
    label: '3D VLM 目标决策',
    costUsd: traversalCosts.length > 0
      ? traversalCosts.reduce((sum, value) => sum + value, 0)
      : undefined,
    tokens: vlmSummaries.reduce((sum, vlm) => sum + vlm.inputTokens + vlm.outputTokens, 0),
    calls: vlmSummaries.reduce((sum, vlm) => sum + vlm.calls, 0),
  });

  const costValues = sources
    .map((source) => source.costUsd)
    .filter((value): value is number => value !== undefined);
  const totalUsd = costValues.length > 0
    ? costValues.reduce((sum, value) => sum + value, 0)
    : undefined;
  const limitUsd = config.gate.riskBudget.maxCostUsd;
  const unpricedCalls = sources.reduce(
    (sum, source) => sum
      + (source.costUsd === undefined
        ? Math.max(0, (source.calls ?? 0) - (source.cachedCalls ?? 0))
        : 0),
    0,
  );
  return {
    sources,
    ...(totalUsd !== undefined ? { totalUsd } : {}),
    ...(limitUsd !== undefined ? { limitUsd } : {}),
    exceeded: limitUsd !== undefined && totalUsd !== undefined && totalUsd > limitUsd,
    unpricedCalls,
  };
}
