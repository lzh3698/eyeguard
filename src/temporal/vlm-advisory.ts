import { createHash } from 'node:crypto';
import path from 'node:path';
import type {
  Config,
  TemporalVlmAdvisory,
  TemporalVlmAdvisoryProvider,
} from '../types.js';
import { writeJson } from '../util.js';
import { readVisionCache, visionCacheKey, writeVisionCache } from '../vision/cache.js';
import { callVisionProvider } from '../vision/provider.js';

export const TEMPORAL_ADVISORY_NOTE = '仅作人工复核参考，不参与通过/失败判定、投票或退出码';

const ADVISORY_CHECK_ID = 'temporal-advisory';

const SYMPTOM_TYPES = 'missing_limb、clipping、ui_overlap、layout_break、missing_asset、animation_artifact、sprite_glitch、tile_gap、other';

const ADVISORY_SYSTEM_PROMPT = `你是「火眼 EyeGuard」的视觉时序观察员。用户提供一张由录屏异常时刻多帧组成的过程拼图，并附带确定性检测器已发现的异常列表。
你的任务只是描述拼图中确实可见的时序现象，帮助人工复核。

硬性规则：
1. 你没有判定权：不参与通过/失败、投票或退出码，禁止输出 pass 或 fail，verdict 固定为 unknown。
2. 只描述图像中确实可见的内容；看不清或拼图无法支持判断时，在 summary 中说明证据不足，禁止猜测。
3. 拼图按时间顺序排列（从左到右、从上到下），每格标注来源帧与时间；不要把不同帧的差异误当作同一时刻的缺陷。
4. 不要评价主观审美；只关注闪烁、抖动、漂移、局部突变、撕裂、残影、错帧等时序现象。
5. issues[].type 只能是：${SYMPTOM_TYPES}。
6. issues[].severity 只能是 low、medium、high。
7. 只输出一个 JSON 对象，不要 Markdown 代码块，不要额外解释。

JSON 结构：
{"checks":[{"check_id":"temporal-advisory","verdict":"unknown","confidence":0.0,"issues":[{"type":"other","severity":"low","description":"人话描述","evidence_region":"可选区域","suggestion":"可选建议"}],"summary":"一句话观察结论"}],"summary":"整体观察"} `;

export interface TemporalAdvisoryAnomaly {
  run: number;
  kind: string;
  severity: string;
  atMs: number;
  frameIndex?: number;
  description: string;
}

export interface TemporalAdvisoryInput {
  config: Config;
  sceneName: string;
  sceneDir: string;
  sheet: { image: Buffer; legend: string };
  anomalies: TemporalAdvisoryAnomaly[];
  relative: (absolute: string) => string;
}

export function buildTemporalAdvisoryPrompt(
  sceneName: string,
  legend: string,
  anomalies: TemporalAdvisoryAnomaly[],
): string {
  const lines = [
    `场景：${sceneName}`,
    '',
    anomalies.length > 0
      ? '确定性检测器已发现以下时序异常（仅作对照，不需要你重新判定）：'
      : '本次没有确定性时序异常（拼图来自重放/剧本等视频证据），请独立观察。',
  ];
  for (const anomaly of anomalies.slice(0, 12)) {
    const frame = anomaly.frameIndex ? ` 第 ${anomaly.frameIndex} 帧` : '';
    lines.push(`- 时序段 ${anomaly.run}：${anomaly.kind}/${anomaly.severity}${frame} @${(anomaly.atMs / 1000).toFixed(2)}s ${anomaly.description}`);
  }
  if (anomalies.length > 12) lines.push(`- 另有 ${anomalies.length - 12} 项异常未列出`);
  lines.push('');
  lines.push('图像证据：1 张异常时刻多帧拼图（按时间顺序从左到右、从上到下）。');
  lines.push(legend);
  lines.push('');
  lines.push('请描述你在拼图中实际看到的时序现象（出现区域、可见幅度、是否与检测器一致）；无法判断时说明证据不足。只输出 JSON。');
  return lines.join('\n');
}

export async function buildTemporalVlmAdvisory(input: TemporalAdvisoryInput): Promise<TemporalVlmAdvisory> {
  const { config, sceneName, sceneDir, sheet, anomalies } = input;
  const artifactAbs = path.join(sceneDir, 'temporal-vlm-advisory.json');
  const base = {
    note: TEMPORAL_ADVISORY_NOTE,
    providers: [] as TemporalVlmAdvisoryProvider[],
    artifact: input.relative(artifactAbs),
  };

  if (!config.vision.enabled) {
    const advisory: TemporalVlmAdvisory = {
      ...base,
      status: 'skipped',
      reason: '视觉引擎未启用（vision.enabled=false）',
    };
    await writeAdvisoryArtifact(artifactAbs, sceneName, advisory, anomalies, sheet.legend);
    return advisory;
  }
  if (config.vision.providers.length === 0) {
    const advisory: TemporalVlmAdvisory = {
      ...base,
      status: 'skipped',
      reason: '未配置视觉模型提供方',
    };
    await writeAdvisoryArtifact(artifactAbs, sceneName, advisory, anomalies, sheet.legend);
    return advisory;
  }

  const imageHash = createHash('sha256').update(sheet.image).digest('hex');
  const imageDataUrl = `data:image/png;base64,${sheet.image.toString('base64')}`;
  const userPrompt = buildTemporalAdvisoryPrompt(sceneName, sheet.legend, anomalies);

  const providers: TemporalVlmAdvisoryProvider[] = [];
  for (const provider of config.vision.providers) {
    const key = visionCacheKey(provider, imageHash, ADVISORY_SYSTEM_PROMPT, userPrompt);
    const cached = await readVisionCache(config, key);
    let output;
    if (cached) {
      output = { status: 'ok' as const, cached: true, durationMs: 0, checks: cached, error: undefined };
    } else {
      output = await callVisionProvider({
        provider,
        systemPrompt: ADVISORY_SYSTEM_PROMPT,
        userPrompt,
        imageDataUrls: [imageDataUrl],
        expectedIds: [ADVISORY_CHECK_ID],
      });
      if (output.status === 'ok' && output.checks) {
        await writeVisionCache(config, key, provider, output.checks);
      }
    }
    if (output.status === 'ok') {
      const check = output.checks?.find((item) => item.checkId === ADVISORY_CHECK_ID);
      providers.push({
        provider: provider.name,
        model: provider.model,
        status: 'ok',
        ...(check?.summary ? { summary: check.summary } : {}),
        ...(check && check.issues.length > 0 ? { issues: check.issues } : {}),
        cached: output.cached,
        durationMs: output.durationMs,
      });
    } else {
      providers.push({
        provider: provider.name,
        model: provider.model,
        status: 'error',
        error: output.error ?? '调用失败',
        durationMs: output.durationMs,
      });
    }
  }

  const okCount = providers.filter((provider) => provider.status === 'ok').length;
  const advisory: TemporalVlmAdvisory = okCount > 0
    ? { ...base, status: 'evaluated', providers }
    : {
      ...base,
      status: 'all_failed',
      reason: providers.map((provider) => `${provider.provider}: ${provider.error ?? '调用失败'}`).join('；'),
      providers,
    };
  await writeAdvisoryArtifact(artifactAbs, sceneName, advisory, anomalies, sheet.legend);
  return advisory;
}

async function writeAdvisoryArtifact(
  artifactAbs: string,
  sceneName: string,
  advisory: TemporalVlmAdvisory,
  anomalies: TemporalAdvisoryAnomaly[],
  legend: string,
): Promise<void> {
  await writeJson(artifactAbs, {
    schema_version: 'eyguard.temporal-vlm-advisory/1',
    scene: sceneName,
    created_at: new Date().toISOString(),
    note: advisory.note,
    status: advisory.status,
    ...(advisory.reason ? { reason: advisory.reason } : {}),
    deterministic_anomalies: anomalies,
    sheet_legend: legend,
    providers: advisory.providers,
  });
}
