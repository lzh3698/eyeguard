import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import type {
  Config,
  CriticIssue,
  CriticProviderOutput,
  CriticResult,
  VisionProviderConfig,
} from '../types.js';
import { relativeTo, sha256File, truncate, writeJson } from '../util.js';
import { costOfProvider, requestChat, type ChatMessage } from '../vision/chat.js';
import { visionCacheKey } from '../vision/cache.js';
import { VisionParseError } from '../vision/schema.js';
import { readCriticCache, writeCriticCache } from './cache.js';
import {
  buildCriticRetryPrompt,
  buildCriticUserPrompt,
  CRITIC_SYSTEM_PROMPT,
} from './prompt.js';
import { parseCriticResponse } from './schema.js';

const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
const SCORE_GAP_LIMIT = 2;

export interface CriticJudgeInput {
  config: Config;
  sceneName: string;
  currentAbs: string | null;
  ruleIssues: CriticIssue[];
  ruleScore?: number;
  ruleError?: string;
  sceneDir: string;
  runDir: string;
}

function average(values: number[]): number | undefined {
  if (values.length === 0) return undefined;
  return Math.round((values.reduce((sum, value) => sum + value, 0) / values.length) * 10) / 10;
}

function uniqueIssues(issues: CriticIssue[]): CriticIssue[] {
  const seen = new Set<string>();
  const result: CriticIssue[] = [];
  for (const issue of issues) {
    const key = `${issue.source}\0${issue.type}\0${issue.description}`;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(issue);
  }
  return result.slice(0, 24);
}

function failedResult(
  config: Config,
  status: CriticResult['status'],
  reason: string,
  ruleIssues: CriticIssue[],
  ruleScore: number | undefined,
  sceneDir: string,
  runDir: string,
  outputs: CriticProviderOutput[] = [],
): CriticResult {
  return {
    enabled: config.critic.enabled,
    status,
    reason,
    providers: config.critic.providers,
    outputs,
    ruleIssues,
    issues: uniqueIssues(ruleIssues),
    ruleScore,
    conflict: false,
    summary: reason,
    artifact: relativeTo(runDir, path.join(sceneDir, 'critic.json')),
    tokens: outputs.reduce((sum, output) => sum + (output.usage?.totalTokens ?? 0), 0),
    costUsd: undefined,
  };
}

async function callCriticProvider(input: {
  provider: VisionProviderConfig;
  userPrompt: string;
  imageDataUrl: string;
  imageHash: string;
  config: Config;
}): Promise<CriticProviderOutput> {
  const { provider, userPrompt, imageDataUrl, imageHash, config } = input;
  const started = Date.now();
  const key = visionCacheKey(provider, imageHash, CRITIC_SYSTEM_PROMPT, userPrompt);
  const cached = await readCriticCache(config, key);
  if (cached) return cached;

  const messages: ChatMessage[] = [
    { role: 'system', content: CRITIC_SYSTEM_PROMPT },
    {
      role: 'user',
      content: [
        { type: 'text', text: userPrompt },
        { type: 'image_url', image_url: { url: imageDataUrl } },
      ],
    },
  ];

  let attempts = 0;
  let lastError = '';
  while (attempts < 2) {
    attempts += 1;
    try {
      const raw = await requestChat(provider, messages, provider.timeoutMs, '评审模型');
      const score = parseCriticResponse(raw.content);
      const output: CriticProviderOutput = {
        provider: provider.name,
        model: provider.model,
        status: 'ok',
        cached: false,
        attempts,
        durationMs: Date.now() - started,
        layoutScore: score.layoutScore,
        aestheticScore: score.aestheticScore,
        confidence: score.confidence,
        issues: score.issues.map((issue) => ({ ...issue, provider: provider.name })),
        summary: score.summary,
        usage: raw.usage,
        costUsd: costOfProvider(provider, raw.usage),
      };
      await writeCriticCache(config, key, output);
      return output;
    } catch (error) {
      lastError = truncate((error as Error).message, 500);
      if (error instanceof VisionParseError && attempts === 1) {
        messages.push({ role: 'assistant', content: truncate((error as Error).message, 100) });
        messages.push({ role: 'user', content: buildCriticRetryPrompt(lastError) });
        continue;
      }
      break;
    }
  }

  return {
    provider: provider.name,
    model: provider.model,
    status: 'error',
    error: lastError,
    cached: false,
    attempts,
    durationMs: Date.now() - started,
    issues: [],
  };
}

export async function judgeSceneCritic(input: CriticJudgeInput): Promise<CriticResult> {
  const { config, sceneName, currentAbs, ruleIssues, ruleScore, ruleError, sceneDir, runDir } = input;
  const fail = async (
    status: CriticResult['status'],
    reason: string,
    issues: CriticIssue[] = [],
    score?: number,
    outputs: CriticProviderOutput[] = [],
  ): Promise<CriticResult> => {
    const result = failedResult(
      config,
      status,
      reason,
      issues,
      score,
      sceneDir,
      runDir,
      outputs,
    );
    await writeJson(path.join(sceneDir, 'critic.json'), result);
    return result;
  };
  if (!config.critic.enabled) {
    return fail('disabled', '界面评审未启用（critic.enabled=false）');
  }
  if (ruleError) {
    return fail('error', `界面评审规则层异常：${truncate(ruleError, 300)}`);
  }
  if (!currentAbs) {
    return fail('no_screenshot', '本场景没有截图，界面评审无法执行', ruleIssues, ruleScore);
  }

  let imageDataUrl: string;
  let imageHash: string;
  try {
    const info = await stat(currentAbs);
    if (info.size > MAX_IMAGE_BYTES) {
      return fail(
        'no_screenshot',
        `截图过大（${info.size} 字节），超过评审调用上限`,
        ruleIssues,
        ruleScore,
      );
    }
    const buffer = await readFile(currentAbs);
    imageHash = await sha256File(currentAbs);
    imageDataUrl = `data:image/png;base64,${buffer.toString('base64')}`;
  } catch (error) {
    return fail(
      'no_screenshot',
      `读取截图失败：${truncate((error as Error).message, 300)}`,
      ruleIssues,
      ruleScore,
    );
  }

  const providers = config.vision.providers.filter((provider) =>
    config.critic.providers.includes(provider.name));
  if (providers.length === 0) {
    return fail('rules_only', '没有可用的评分模型，仅执行规则层', ruleIssues, ruleScore);
  }

  const userPrompt = buildCriticUserPrompt(
    sceneName,
    config.viewport.width,
    config.viewport.height,
  );
  const outputs = await Promise.all(providers.map((provider) =>
    callCriticProvider({ provider, userPrompt, imageDataUrl, imageHash, config })));

  for (const output of outputs) {
    await writeJson(path.join(sceneDir, `critic-${output.provider}.json`), output);
  }

  const successful = outputs.filter(
    (output) => output.status === 'ok'
      && output.layoutScore !== undefined
      && output.aestheticScore !== undefined,
  );
  const providerIssues = successful.flatMap((output) => output.issues);
  const issues = uniqueIssues([...ruleIssues, ...providerIssues]);
  const layoutScores = successful.map((output) => output.layoutScore!);
  const aestheticScores = successful.map((output) => output.aestheticScore!);
  const layoutScore = average(layoutScores);
  const aestheticScore = average(aestheticScores);
  const scoreGap = successful.length >= 2
    ? Math.max(
      Math.max(...layoutScores) - Math.min(...layoutScores),
      Math.max(...aestheticScores) - Math.min(...aestheticScores),
    )
    : undefined;
  const conflict = (scoreGap ?? 0) >= SCORE_GAP_LIMIT;
  const tokens = outputs.reduce((sum, output) => sum + (output.usage?.totalTokens ?? 0), 0);
  const costs = outputs
    .map((output) => output.costUsd)
    .filter((value): value is number => typeof value === 'number');

  let status: CriticResult['status'] = 'evaluated';
  let reason: string | undefined;
  if (successful.length === 0) {
    status = 'all_failed';
    reason = `评分模型全部调用失败：${outputs.map((output) => `${output.provider}: ${output.error ?? '失败'}`).join('；')}`;
  } else if (successful.length < 2 && config.critic.requireAgreement) {
    status = 'rules_only';
    reason = `可用评分模型不足 2 个（${successful.length}），未完成交叉评分`;
  } else if (conflict) {
    reason = `评分模型分歧达到 ${scoreGap} 分（阈值 ${SCORE_GAP_LIMIT}）`;
  }

  const scoreText = layoutScore !== undefined && aestheticScore !== undefined
    ? `布局 ${layoutScore}/5 · 美观 ${aestheticScore}/5（${successful.length} 个模型${conflict ? '，评分分歧' : ''}）`
    : '无有效评分';
  const summary = `${scoreText}；规则问题 ${ruleIssues.length} 项${reason ? `；${reason}` : ''}`;

  const result: CriticResult = {
    enabled: true,
    status,
    reason,
    providers: providers.map((provider) => provider.name),
    outputs,
    ruleIssues,
    issues,
    layoutScore,
    aestheticScore,
    ruleScore,
    scoreGap,
    conflict,
    summary,
    artifact: relativeTo(runDir, path.join(sceneDir, 'critic.json')),
    tokens,
    costUsd: costs.length > 0 ? costs.reduce((sum, value) => sum + value, 0) : undefined,
  };
  await writeJson(path.join(sceneDir, 'critic.json'), result);
  return result;
}
