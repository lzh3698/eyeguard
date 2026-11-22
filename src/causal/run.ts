import path from 'node:path';
import type {
  CausalHypothesis,
  CausalObservation,
  CausalRejection,
  CausalResult,
  CausalSeam,
  CausalSeamCoverage,
  CausalSystem,
  Config,
  ExploreResult,
  IssueSeverity,
  SceneResult,
} from '../types.js';
import { costOfProvider, requestChat, type ChatMessage } from '../vision/chat.js';
import { nowIso, truncate } from '../util.js';
import { buildCausalEvidence, SEAM_LABELS, type SeamEvidence } from './evidence.js';

export interface CausalRunInput {
  config: Config;
  scenes: SceneResult[];
  explore?: ExploreResult;
  onProgress?: (message: string) => void;
}

const MAX_CAUSE = 400;
const MAX_PREDICTION = 300;

function parseJsonObject(content: string): Record<string, unknown> {
  const fenced = content.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const text = (fenced?.[1] ?? content).trim();
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('响应中没有 JSON 对象');
  const parsed = JSON.parse(text.slice(start, end + 1));
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error('JSON 根节点必须是对象');
  }
  return parsed as Record<string, unknown>;
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item): item is string => typeof item === 'string')
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

function confidenceOf(value: unknown): CausalHypothesis['confidence'] {
  return value === 'high' || value === 'medium' || value === 'low' ? value : 'low';
}

function severityOf(value: unknown): IssueSeverity {
  return value === 'high' || value === 'medium' || value === 'low' ? value : 'medium';
}

function evidenceLine(observation: CausalObservation): string {
  return `${observation.id} [${observation.bad ? '失败' : '正常'}] ${observation.system}${observation.scene ? ` @${observation.scene}` : ''} ${observation.kind}：${observation.summary}`;
}

function seamLine(seam: SeamEvidence, observations: Map<string, CausalObservation>): string {
  const groups = seam.systems
    .map((system) => {
      const ids = seam.ids[system] ?? [];
      const bad = ids.filter((id) => observations.get(id)?.bad).length;
      return `${system}(${ids.join('/') || '无'}，失败 ${bad})`;
    })
    .join('；');
  return `${seam.seam}（${seam.label}）：系统 ${groups}`;
}

function buildMessages(
  input: CausalRunInput,
  evidence: CausalObservation[],
  seams: SeamEvidence[],
): ChatMessage[] {
  const byId = new Map(evidence.map((item) => [item.id, item]));
  const seamText = seams.map((seam) => seamLine(seam, byId)).join('\n');
  const evidenceText = evidence.map(evidenceLine).join('\n');
  const max = input.config.causal.maxHypotheses;
  return [
    {
      role: 'system',
      content: `你是「火眼 EyeGuard」的跨系统因果假设分析器。根据一次验收运行的结构化证据，提出最多 ${max} 条“某个系统的失败由另一个系统的状态/时序引起”的因果假设。
只输出一个 JSON 对象，不要输出任何其他文字：
{"hypotheses":[{"title":"中文短标题","seam":"<下方列出的接缝 id>","cause":"因果链：为什么 A 导致 B","prediction":"如果假设成立，还应观察到什么（可选）","confidence":"low|medium|high","severity":"low|medium|high","evidence":["OBS-001","OBS-002"]}]}
规则：
1. 每条假设必须使用下方列出的接缝之一，且引用的证据必须来自该接缝允许的系统。
2. 每条假设至少引用 2 条证据、覆盖至少 2 个不同系统；禁止编造证据编号。
3. 至少引用 1 条“失败”证据才能被判定为 supported；只有“正常”证据的假设会被标记为 unverified。
4. cause 必须描述真实的跨系统传递链路，不要复述单条证据。
5. 无法提出有依据的假设时输出 {"hypotheses":[]}。`,
    },
    {
      role: 'user',
      content: `项目：${input.config.project}（类型 ${input.config.type}）
可用接缝：
${seamText || '（无）'}

证据清单：
${evidenceText || '（无）'}

请给出因果假设。`,
    },
  ];
}

interface ValidationOutcome {
  hypothesis?: CausalHypothesis;
  rejection?: CausalRejection;
}

function validateHypothesis(
  raw: unknown,
  index: number,
  byId: Map<string, CausalObservation>,
  seamMap: Map<string, SeamEvidence>,
): ValidationOutcome {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return { rejection: { title: `第 ${index + 1} 条`, evidence: [], reason: '假设不是对象' } };
  }
  const record = raw as Record<string, unknown>;
  const title = typeof record.title === 'string' && record.title.trim()
    ? truncate(record.title.trim(), 100)
    : `第 ${index + 1} 条假设`;
  const evidenceIds = asStringArray(record.evidence);
  const seamRaw = typeof record.seam === 'string' ? record.seam : '';
  const reject = (reason: string): ValidationOutcome => ({
    rejection: { title, seam: seamRaw || undefined, evidence: evidenceIds, reason },
  });

  if (evidenceIds.length < 2) return reject('至少需要引用 2 条证据');
  const unique = [...new Set(evidenceIds)];
  const unknown = unique.filter((id) => !byId.has(id));
  if (unknown.length > 0) return reject(`引用了不存在的证据：${unknown.join('、')}`);

  const seam = seamMap.get(seamRaw);
  if (!seam) return reject(`接缝不可用或不在清单中：${seamRaw || '(空)'}`);
  const observations = unique.map((id) => byId.get(id)!);
  const outside = observations.filter((item) => !seam.systems.includes(item.system));
  if (outside.length > 0) {
    return reject(`证据不属于接缝 ${seam.seam} 允许的系统：${outside.map((item) => item.id).join('、')}`);
  }
  const systems = [...new Set(observations.map((item) => item.system))] as CausalSystem[];
  if (systems.length < 2) return reject(`证据只覆盖 ${systems[0] ?? '0'} 一个系统，无法构成跨系统假设`);

  const badEvidence = observations.filter((item) => item.bad).length;
  if (typeof record.cause !== 'string' || !record.cause.trim()) return reject('缺少 cause 因果说明');

  return {
    hypothesis: {
      id: `CAU-${String(index + 1).padStart(3, '0')}`,
      title,
      seam: seam.seam as CausalSeam,
      cause: truncate(record.cause.trim(), MAX_CAUSE),
      prediction: typeof record.prediction === 'string' && record.prediction.trim()
        ? truncate(record.prediction.trim(), MAX_PREDICTION)
        : undefined,
      confidence: confidenceOf(record.confidence),
      severity: severityOf(record.severity),
      evidence: unique,
      systems,
      status: badEvidence > 0 ? 'supported' : 'unverified',
      badEvidence,
    },
  };
}

function emptyResult(config: Config, status: CausalResult['status'], reason?: string): CausalResult {
  const at = nowIso();
  return {
    enabled: config.causal.enabled,
    status,
    reason,
    startedAt: at,
    finishedAt: at,
    durationMs: 0,
    evidence: [],
    seams: [],
    hypotheses: [],
    rejected: [],
    calls: 0,
    errors: 0,
    inputTokens: 0,
    outputTokens: 0,
    totalTokens: 0,
    verdictImpact: 'none',
  };
}

export async function runCausal(input: CausalRunInput): Promise<CausalResult> {
  const config = input.config;
  if (!config.causal.enabled) return emptyResult(config, 'disabled', '未启用跨系统因果假设');

  const startedAt = nowIso();
  const startedMs = Date.now();
  const provider = config.causal.provider;
  if (!provider) {
    return {
      ...emptyResult(config, 'error', 'causal.enabled=true 但缺少 causal.provider'),
      startedAt,
      finishedAt: nowIso(),
      errors: 1,
      verdictImpact: 'needs_review',
    };
  }

  const pack = buildCausalEvidence({
    scenes: input.scenes,
    explore: input.explore,
    type: config.type,
    maxEvidence: config.causal.maxEvidence,
  });
  const byId = new Map(pack.observations.map((item) => [item.id, item]));
  const badIds = new Set(pack.observations.filter((item) => item.bad).map((item) => item.id));
  const seams = pack.seams.filter((seam) => seam.systems.some((system) =>
    (seam.ids[system] ?? []).some((id) => badIds.has(id))));
  const seamMap = new Map(seams.map((seam) => [seam.seam, seam]));

  const base = (): CausalResult => ({
    enabled: true,
    status: 'ran',
    provider: { name: provider.name, model: provider.model },
    startedAt,
    finishedAt: nowIso(),
    durationMs: Date.now() - startedMs,
    evidence: pack.observations,
    seams: pack.seams.map((seam) => coverageOf(seam, [], byId)),
    hypotheses: [],
    rejected: [],
    calls: 0,
    errors: 0,
    inputTokens: 0,
    outputTokens: 0,
    totalTokens: 0,
    verdictImpact: 'none',
  });

  if (pack.observations.length === 0 || seams.length === 0) {
    return {
      ...base(),
      status: 'no_evidence',
      reason: pack.observations.length === 0
        ? '本次运行没有收集到可分析的证据'
        : '没有同时包含失败证据的可用接缝，跨系统因果假设已跳过',
    };
  }

  input.onProgress?.(`因果假设：${pack.observations.length} 条证据，${seams.length} 个候选接缝`);

  let content: string;
  let usage: { inputTokens: number; outputTokens: number; totalTokens: number } | undefined;
  let costUsd: number | undefined;
  try {
    const raw = await requestChat(provider, buildMessages(input, pack.observations, seams), provider.timeoutMs, '因果假设模型');
    content = raw.content;
    usage = raw.usage;
    costUsd = costOfProvider(provider, raw.usage);
  } catch (error) {
    const message = truncate((error as Error).message, 400);
    input.onProgress?.(`因果假设生成失败：${message}`);
    return {
      ...base(),
      status: 'error',
      reason: `因果假设生成失败：${message}`,
      calls: 1,
      errors: 1,
      verdictImpact: 'needs_review',
    };
  }

  const hypotheses: CausalHypothesis[] = [];
  const rejected: CausalRejection[] = [];
  try {
    const parsed = parseJsonObject(content);
    const rawItems = Array.isArray(parsed.hypotheses) ? parsed.hypotheses : [];
    let accepted = 0;
    rawItems.forEach((item, index) => {
      if (accepted >= config.causal.maxHypotheses) return;
      const outcome = validateHypothesis(item, hypotheses.length + rejected.length, byId, seamMap);
      if (outcome.hypothesis) {
        const duplicate = hypotheses.some(
          (existing) => existing.title === outcome.hypothesis!.title && existing.seam === outcome.hypothesis!.seam,
        );
        if (duplicate) {
          rejected.push({ title: outcome.hypothesis.title, seam: outcome.hypothesis.seam, evidence: outcome.hypothesis.evidence, reason: '与已采纳假设重复' });
          return;
        }
        hypotheses.push(outcome.hypothesis);
        accepted += 1;
      } else if (outcome.rejection) {
        rejected.push(outcome.rejection);
      }
    });
    if (rawItems.length > 0 && hypotheses.length === 0) {
      input.onProgress?.('因果假设：所有候选均未通过证据校验');
    }
  } catch (error) {
    input.onProgress?.(`因果假设解析失败：${truncate((error as Error).message, 300)}`);
    return {
      ...base(),
      status: 'error',
      reason: `因果假设解析失败：${truncate((error as Error).message, 300)}`,
      calls: 1,
      errors: 1,
      inputTokens: usage?.inputTokens ?? 0,
      outputTokens: usage?.outputTokens ?? 0,
      totalTokens: usage?.totalTokens ?? 0,
      costUsd,
      verdictImpact: 'needs_review',
    };
  }

  const supported = hypotheses.filter((item) => item.status === 'supported');
  const result: CausalResult = {
    ...base(),
    hypotheses,
    rejected,
    calls: 1,
    inputTokens: usage?.inputTokens ?? 0,
    outputTokens: usage?.outputTokens ?? 0,
    totalTokens: usage?.totalTokens ?? 0,
    costUsd,
    seams: pack.seams.map((seam) => coverageOf(seam, hypotheses, byId)),
    verdictImpact: supported.length > 0 ? 'needs_review' : 'none',
  };
  input.onProgress?.(
    `因果假设：采纳 ${hypotheses.length} 条（有据 ${supported.length}、待验证 ${hypotheses.length - supported.length}），拒绝 ${rejected.length} 条`,
  );
  return result;
}

function coverageOf(
  seam: SeamEvidence,
  hypotheses: CausalHypothesis[],
  byId: Map<string, CausalObservation>,
): CausalSeamCoverage {
  const systems = seam.systems.filter((system) => (seam.ids[system] ?? []).some((id) => byId.has(id)));
  const observations = [...new Set(systems.flatMap((system) => seam.ids[system] ?? []))].length;
  return {
    seam: seam.seam,
    label: SEAM_LABELS[seam.seam],
    systems,
    observations,
    hypotheses: hypotheses.filter((item) => item.seam === seam.seam).length,
  };
}

export function causalArtifactPath(runDir: string): string {
  return path.join(runDir, 'causal.json');
}
