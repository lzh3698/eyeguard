import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import type {
  CheckResult,
  CompiledCheck,
  Config,
  DiffResult,
  SceneVisionResult,
  VisionCheckOutput,
  VisionCheckVote,
  VisionIssue,
  VisionProviderOutput,
  VisionProviderVerdict,
} from '../types.js';
import { safeSegment, sha256File, truncate, writeJson } from '../util.js';
import { readVisionCache, visionCacheKey, writeVisionCache } from './cache.js';
import { callVisionProviderRouted } from './routing.js';
import { buildVisionUserPrompt, VISION_PROMPT_VERSION, VISION_SYSTEM_PROMPT, visionPromptHash } from './prompt.js';
import type { VisionRuntimeReport } from './routing-types.js';

export interface VisionJudgeInput {
  config: Config;
  sceneName: string;
  checks: CompiledCheck[];
  currentAbs: string | null;
  diff: DiffResult;
  sceneDir: string;
  evidenceSheet?: { image: Buffer; legend: string };
}

export interface VisionJudgeOutput {
  results: CheckResult[];
  vision: SceneVisionResult;
}

const MAX_IMAGE_BYTES = 20 * 1024 * 1024;

function visionResults(
  checks: CompiledCheck[],
  status: CheckResult['status'],
  detail: string,
  evaluated: boolean,
): CheckResult[] {
  return checks.map((check) => ({
    id: check.id,
    source: check.source,
    type: check.type,
    kind: check.kind,
    description: check.description,
    status,
    detail,
    evaluated,
  }));
}

function uniqueIssues(issues: VisionIssue[]): VisionIssue[] {
  const seen = new Set<string>();
  const result: VisionIssue[] = [];
  for (const issue of issues) {
    const key = `${issue.type}\0${issue.description}`;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(issue);
  }
  return result.slice(0, 10);
}

function voteForCheck(
  check: CompiledCheck,
  outputs: VisionProviderOutput[],
  requireAgreement: boolean,
): VisionCheckVote {
  const providerVerdicts: VisionProviderVerdict[] = [];
  const available: Array<{ provider: string; output: VisionCheckOutput }> = [];
  for (const output of outputs) {
    if (output.status !== 'ok' || !output.checks) continue;
    const item = output.checks.find((entry) => entry.checkId === check.id);
    if (!item) continue;
    available.push({ provider: output.provider, output: item });
    providerVerdicts.push({
      provider: output.provider,
      verdict: item.verdict,
      confidence: item.confidence,
      summary: item.summary,
    });
  }

  const providerLine = providerVerdicts.length > 0
    ? providerVerdicts.map((item) => `${item.provider}=${item.verdict}`).join('，')
    : '无可用模型结果';

  if (available.length === 0) {
    return {
      checkId: check.id,
      description: check.description,
      verdict: 'unknown',
      reason: '所有视觉模型调用失败，无法评估',
      conflict: false,
      highSeverity: false,
      availableProviders: 0,
      issues: [],
      providerVerdicts,
    };
  }

  if (available.length < 2) {
    return {
      checkId: check.id,
      description: check.description,
      verdict: 'unknown',
      reason: `可用视觉模型不足 2 个（${available.length}）`,
      conflict: false,
      highSeverity: false,
      availableProviders: available.length,
      issues: uniqueIssues(available.flatMap((item) => item.output.issues)),
      providerVerdicts,
    };
  }

  const verdicts = new Set(available.map((item) => item.output.verdict));
  const hasPass = verdicts.has('pass');
  const hasFail = verdicts.has('fail');
  const hasUnknown = verdicts.has('unknown');

  if (hasPass && hasFail) {
    return {
      checkId: check.id,
      description: check.description,
      verdict: 'unknown',
      reason: `视觉模型结论冲突（${providerLine}）`,
      conflict: true,
      highSeverity: false,
      availableProviders: available.length,
      issues: uniqueIssues(available.flatMap((item) => item.output.issues)),
      providerVerdicts,
    };
  }

  if (hasUnknown) {
    return {
      checkId: check.id,
      description: check.description,
      verdict: 'unknown',
      reason: `视觉模型返回 unknown（${providerLine}）`,
      conflict: false,
      highSeverity: false,
      availableProviders: available.length,
      issues: uniqueIssues(available.flatMap((item) => item.output.issues)),
      providerVerdicts,
    };
  }

  if (hasFail) {
    const issues = uniqueIssues(available.flatMap((item) => item.output.issues));
    const highSeverity = issues.some((issue) => issue.severity === 'high');
    const summaries = available
      .map((item) => item.output.summary)
      .filter((summary) => summary.length > 0)
      .slice(0, 2)
      .join('；');
    return {
      checkId: check.id,
      description: check.description,
      verdict: 'fail',
      reason: `视觉模型一致判定失败（${providerLine}）${summaries ? `：${truncate(summaries, 300)}` : ''}`,
      conflict: false,
      highSeverity,
      availableProviders: available.length,
      issues,
      providerVerdicts,
    };
  }

  const failedCount = outputs.filter((output) => output.status === 'error').length;
  const fallbackRestored = outputs.some((output) => output.status === 'ok' && output.routing?.role === 'fallback');
  if (failedCount > 0 && requireAgreement && !fallbackRestored) {
    return {
      checkId: check.id,
      description: check.description,
      verdict: 'unknown',
      reason: `有 ${failedCount} 个视觉模型调用失败，无法完成交叉验证`,
      conflict: false,
      highSeverity: false,
      availableProviders: available.length,
      issues: [],
      providerVerdicts,
    };
  }

  return {
    checkId: check.id,
    description: check.description,
    verdict: 'pass',
    reason: `视觉模型一致通过（${providerLine}）`,
    conflict: false,
    highSeverity: false,
    availableProviders: available.length,
    issues: [],
    providerVerdicts,
  };
}

function checkResultFromVote(vote: VisionCheckVote, check: CompiledCheck): CheckResult {
  return {
    id: check.id,
    source: check.source,
    type: check.type,
    kind: check.kind,
    description: check.description,
    status: vote.verdict,
    detail: vote.reason,
    evaluated: vote.availableProviders > 0,
    severity: vote.highSeverity ? 'high' : undefined,
    issues: vote.issues.length > 0 ? vote.issues : undefined,
  };
}

export async function judgeSceneVision(input: VisionJudgeInput): Promise<VisionJudgeOutput> {
  const { config, checks, currentAbs, diff, sceneDir } = input;
  if (checks.length === 0) {
    return {
      results: [],
      vision: { status: 'skipped', reason: '本场景没有 vision 检查项', outputs: [], votes: [] },
    };
  }

  if (!config.vision.enabled) {
    const detail = '视觉引擎未启用（vision.enabled=false）';
    return {
      results: visionResults(checks, 'unknown', detail, false),
      vision: { status: 'disabled', reason: detail, outputs: [], votes: [] },
    };
  }

  if (!currentAbs) {
    const detail = '本场景没有截图，视觉检查无法执行';
    return {
      results: visionResults(checks, 'unknown', detail, false),
      vision: { status: 'no_screenshot', reason: detail, outputs: [], votes: [] },
    };
  }

  if (config.vision.onlyOnDiff && diff.status === 'compared' && (diff.ratio ?? 0) <= diff.threshold) {
    const detail = '像素差异未超阈值，按 vision.only_on_diff 跳过视觉调用';
    return {
      results: visionResults(checks, 'not_run', detail, false),
      vision: { status: 'skipped', reason: detail, outputs: [], votes: [] },
    };
  }

  let imageDataUrl: string;
  let imageHash: string;
  try {
    const info = await stat(currentAbs);
    if (info.size > MAX_IMAGE_BYTES) {
      const detail = `截图过大（${info.size} 字节），超过视觉调用上限`;
      return {
        results: visionResults(checks, 'unknown', detail, false),
        vision: { status: 'no_screenshot', reason: detail, outputs: [], votes: [] },
      };
    }
    const buffer = await readFile(currentAbs);
    imageHash = await sha256File(currentAbs);
    imageDataUrl = `data:image/png;base64,${buffer.toString('base64')}`;
  } catch (error) {
    const detail = `读取截图失败：${truncate((error as Error).message, 300)}`;
    return {
      results: visionResults(checks, 'unknown', detail, false),
      vision: { status: 'no_screenshot', reason: detail, outputs: [], votes: [] },
    };
  }

  const checkInputs = checks.map((check) => ({ id: check.id, text: check.description }));
  const evidence = input.evidenceSheet;
  const imageDataUrls = [imageDataUrl];
  const extraImageHashes: string[] = [];
  let evidencePrompt: { legend: string; imageCount: number } | undefined;
  if (evidence) {
    const sheetHash = createHash('sha256').update(evidence.image).digest('hex');
    extraImageHashes.push(sheetHash);
    imageDataUrls.push(`data:image/png;base64,${evidence.image.toString('base64')}`);
    evidencePrompt = { legend: evidence.legend, imageCount: imageDataUrls.length };
  }
  const userPrompt = buildVisionUserPrompt(input.sceneName, checkInputs, evidencePrompt);
  const expectedIds = checkInputs.map((check) => check.id);
  const promptHash = visionPromptHash();
  const routeProvider = async (
    provider: Config['vision']['providers'][number],
    role: 'primary' | 'fallback',
  ): Promise<VisionProviderOutput> => {
    const key = visionCacheKey(provider, imageHash, VISION_SYSTEM_PROMPT, userPrompt, extraImageHashes);
    const cached = await readVisionCache(config, key);
    if (cached) {
      return {
        provider: provider.name,
        model: provider.model,
        ...(provider.modelVersion ? { modelVersion: provider.modelVersion } : {}),
        promptHash,
        status: 'ok',
        cached: true,
        attempts: 0,
        durationMs: 0,
        costUsd: 0,
        checks: cached,
        routing: { role, health: 'skipped', circuit: 'closed' },
      };
    }
    const output = await callVisionProviderRouted({
      provider,
      config,
      systemPrompt: VISION_SYSTEM_PROMPT,
      userPrompt,
      imageDataUrls,
      expectedIds,
      role,
      promptHash,
    });
    if (output.status === 'ok' && output.checks) {
      await writeVisionCache(config, key, provider, output.checks);
    }
    return output;
  };

  const outputs = await Promise.all(config.vision.providers.map((provider) => routeProvider(provider, 'primary')));
  const okPrimary = outputs.filter((output) => output.status === 'ok').length;
  if (okPrimary < 2 && config.vision.fallback) {
    const fallbackOutput = await routeProvider(config.vision.fallback, 'fallback');
    outputs.push(fallbackOutput);
  }

  for (const output of outputs) {
    await writeJson(path.join(sceneDir, `vision-${safeSegment(output.provider)}.json`), output);
  }

  const votes = checks.map((check) => voteForCheck(check, outputs, config.vision.requireAgreement));
  const results = checks.map((check, index) => checkResultFromVote(votes[index]!, check));
  const allFailed = outputs.length > 0 && outputs.every((output) => output.status === 'error');
  const routing: VisionRuntimeReport = {
    promptVersion: VISION_PROMPT_VERSION,
    promptHash,
    healthCheck: Boolean(config.vision.healthCheck),
    fallbackConfigured: Boolean(config.vision.fallback),
    providers: outputs.map((output) => ({
      provider: output.provider,
      model: output.model,
      ...(output.modelVersion ? { modelVersion: output.modelVersion } : {}),
      role: output.routing?.role ?? 'primary',
      health: output.routing?.health ?? 'skipped',
      circuit: output.routing?.circuit ?? 'closed',
      status: output.status,
      cached: output.cached,
      attempts: output.attempts,
      ...(output.error ? { error: output.error } : {}),
    })),
  };
  const vision: SceneVisionResult = {
    status: allFailed ? 'all_failed' : 'evaluated',
    reason: allFailed
      ? outputs.map((output) => `${output.provider}: ${output.error ?? '调用失败'}`).join('；')
      : undefined,
    outputs,
    votes,
    routing,
  };
  await writeJson(path.join(sceneDir, 'vision-routing.json'), routing);
  await writeJson(path.join(sceneDir, 'vision.json'), vision);
  return { results, vision };
}
