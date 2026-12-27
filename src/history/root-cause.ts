// E-304 根因与归因：只从运行结果/证据字段与变更文件可核对内容归因，输出候选与证据强度；
// 无证据关联的变更文件、引用不存在证据的因果假设一律进入 rejected，拒绝编造证据与无依据结论。
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { RunResult } from '../types.js';
import { fileExists } from '../util.js';

export const ROOT_CAUSE_SCHEMA = 'eyeguard.root-cause/1';
export const ROOT_CAUSE_BOUNDARY = '根因归因只基于指定运行结果、可读变更文件内容与运行内证据引用生成候选及证据强度，属于辅助定位建议，不改变运行三态结论、不证明候选为唯一根因；无直接证据关联的变更文件与引用缺失/无支持的因果假设会被规则拒绝，不输出无依据结论。';

export type RootCauseKind = 'change' | 'interface' | 'component' | 'config';
export type EvidenceStrength = 'high' | 'medium' | 'low';

export interface RootCauseEvidenceRef {
  type: 'finding' | 'bug' | 'check' | 'console' | 'network' | 'baseline' | 'causal' | 'history' | 'changed';
  ref: string;
  summary: string;
  weight: number;
}

export interface RootCauseCandidate {
  id: string;
  kind: RootCauseKind;
  target: string;
  reason: string;
  evidence: RootCauseEvidenceRef[];
  score: number;
  evidenceStrength: EvidenceStrength;
  conclusionAllowed: boolean;
}

export interface RejectedCandidate {
  kind: RootCauseKind | 'causal_hypothesis';
  target: string;
  reason: string;
}

export interface RootCauseReport {
  schema: typeof ROOT_CAUSE_SCHEMA;
  runId: string;
  project: string;
  status: 'located' | 'candidates_only' | 'no_evidence';
  primaryCandidateId?: string;
  summary: {
    candidates: number;
    high: number;
    medium: number;
    low: number;
    rejected: number;
    changedFiles: number;
    evidenceRefs: number;
  };
  candidates: RootCauseCandidate[];
  rejected: RejectedCandidate[];
  changedFiles: string[];
  verdictImpact: 'none';
  boundary: string;
}

export interface AnalyzeRootCauseInput {
  result: RunResult;
  configDir?: string;
  changedFiles?: string[];
  before?: RunResult;
}

interface EvidenceSeed {
  kind: RootCauseKind;
  target: string;
  reason?: string;
  evidence: RootCauseEvidenceRef;
  text: string;
}

function normalizeSpace(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

function normalizeUrlPath(value: string): string {
  const raw = value.trim();
  try {
    const parsed = new URL(raw);
    return parsed.pathname || '/';
  } catch {
    const match = raw.match(/^([A-Za-z0-9._~!$&'()*+,;=:@%/-]+)/);
    return match?.[1] ?? raw.slice(0, 80);
  }
}

function extractEndpoint(text: string): string | undefined {
  const match = text.match(/https?:\/\/[^\s"'<>]+|\/[A-Za-z0-9._?=&/:-]{2,}/);
  if (!match) return undefined;
  return normalizeUrlPath(match[0].replace(/[),.;]+$/, ''));
}

function sourceTokens(file: string, content: string): string[] {
  const tokens = new Set<string>();
  const base = path.posix.basename(file).replace(/\.[^.]+$/, '');
  for (const part of base.split(/[^A-Za-z0-9]+/)) {
    if (part.length >= 4) tokens.add(part.toLowerCase());
  }
  for (const part of file.replace(/\\/g, '/').split('/')) {
    const name = part.replace(/\.[^.]+$/, '').split(/[^A-Za-z0-9]+/).filter((item) => item.length >= 4);
    for (const item of name) tokens.add(item.toLowerCase());
  }
  for (const match of content.matchAll(/[A-Za-z_$][A-Za-z0-9_$]{3,}/g)) {
    if (match[0]) tokens.add(match[0].toLowerCase());
  }
  for (const match of content.matchAll(/["'`]([^"'`]{3,80})["'`]/g)) {
    if (match[1]) tokens.add(match[1].trim().toLowerCase());
  }
  return [...tokens].filter((token) => token.length >= 4 && !['true', 'false', 'null', 'const', 'return', 'function', 'import', 'export', 'string', 'number'].includes(token));
}

function isConfigFile(file: string): boolean {
  return /(?:^|\/)(?:eyguard[^/]*|[^/]*config[^/]*|package\.json)$/i.test(file)
    || /\.(?:ya?ml)$/i.test(file);
}

function collectEvidence(result: RunResult): { seeds: EvidenceSeed[]; rejected: RejectedCandidate[]; refs: Set<string> } {
  const seeds: EvidenceSeed[] = [];
  const rejected: RejectedCandidate[] = [];
  const refs = new Set<string>();
  const push = (seed: EvidenceSeed): void => {
    refs.add(seed.evidence.ref);
    seeds.push(seed);
  };
  const explore = result.explore;
  const causalEvidence = new Map((result.causal?.evidence ?? []).map((item) => [item.id, item]));
  if (explore) {
    for (const finding of explore.findings) {
      const text = normalizeSpace(`${finding.type} ${finding.description} ${finding.suggestion ?? ''} ${finding.evidenceRegion ?? ''}`);
      const isInterface = finding.type === 'network_failure';
      const endpoint = isInterface ? extractEndpoint(finding.description) : undefined;
      push({
        kind: isInterface ? 'interface' : 'component',
        target: endpoint ?? finding.type,
        reason: `${isInterface ? '接口' : '组件'}发现：${normalizeSpace(finding.description).slice(0, 160)}`,
        evidence: {
          type: 'finding',
          ref: `explore.findings[${finding.id}]`,
          summary: normalizeSpace(finding.description).slice(0, 200),
          weight: 2,
        },
        text,
      });
    }
    for (const bug of explore.bugs) {
      const onlyLead = bug.stability === 'unstable' || bug.stability === 'not_reproduced' || bug.stability === 'inconclusive'
        || bug.verification === 'visual_only' || bug.verification === 'budget_exhausted';
      const text = normalizeSpace(`${bug.type} ${bug.title} ${bug.description} ${bug.stateLabel}`);
      const isInterface = bug.type === 'network_failure';
      const endpoint = isInterface ? extractEndpoint(bug.description) : undefined;
      push({
        kind: isInterface ? 'interface' : 'component',
        target: endpoint ?? bug.type,
        reason: `${isInterface ? '接口' : '组件'}Bug ${bug.id}：${bug.title}`,
        evidence: {
          type: 'bug',
          ref: `explore.bugs[${bug.id}]`,
          summary: `${bug.verification}/${bug.stability ?? '未记录'} · ${bug.title}`,
          weight: onlyLead ? 1 : 3,
        },
        text,
      });
      if (bug.historyStatus === 'recurring' || (bug.historyOccurrences ?? 0) > 1) {
        push({
          kind: isInterface ? 'interface' : 'component',
          target: endpoint ?? bug.type,
          reason: `Bug ${bug.id} 历史复发（第 ${bug.historyOccurrences ?? '?'} 次）`,
          evidence: {
            type: 'history',
            ref: `explore.bugs[${bug.id}].history`,
            summary: `复发 · 首见 ${bug.historyFirstSeenRun ?? '-'} · 次数 ${bug.historyOccurrences ?? '?'}`,
            weight: 1,
          },
          text,
        });
      }
    }
    for (const step of explore.steps) {
      if (!step.ok) {
        push({
          kind: 'component',
          target: `step@${step.stateId}`,
          reason: `动作失败（第 ${step.index} 步）：${step.action}`,
          evidence: {
            type: 'check',
            ref: `explore.steps[${step.index}]`,
            summary: normalizeSpace(`${step.action} ${step.error ?? ''}`).slice(0, 200),
            weight: 1,
          },
          text: normalizeSpace(`${step.action} ${step.error ?? ''}`),
        });
      }
    }
  }
  for (const scene of result.scenes) {
    for (const check of scene.checks ?? []) {
      if (check.status !== 'fail' && check.status !== 'unknown' && check.status !== 'uncompiled') continue;
      const text = normalizeSpace(`${scene.name} ${check.id} ${check.description} ${check.detail ?? ''} ${check.expr ?? ''}`);
      const endpoint = extractEndpoint(text);
      const isInterface = Boolean(endpoint) && /api|http|url|network|request/i.test(`${check.description} ${check.expr ?? ''}`);
      push({
        kind: isInterface ? 'interface' : 'component',
        target: isInterface ? endpoint! : `scene:${scene.name}/${check.id}`,
        reason: `检查失败（${scene.name}/${check.id}）：${normalizeSpace(check.description).slice(0, 140)}`,
        evidence: {
          type: 'check',
          ref: `scene:${scene.name}/check:${check.id}`,
          summary: `${check.status} · ${normalizeSpace(check.description).slice(0, 180)}`,
          weight: 2,
        },
        text,
      });
    }
    const capture = scene.capture;
    for (const [index, item] of (capture?.consoleErrors ?? []).entries()) {
      push({
        kind: 'component',
        target: `scene:${scene.name}/console`,
        reason: `控制台错误：${normalizeSpace(item.text).slice(0, 140)}`,
        evidence: {
          type: 'console',
          ref: `scene:${scene.name}.capture.consoleErrors[${index}]`,
          summary: normalizeSpace(item.text).slice(0, 200),
          weight: 1,
        },
        text: normalizeSpace(`${item.text} ${item.location ?? ''}`),
      });
    }
    for (const [index, item] of (capture?.pageErrors ?? []).entries()) {
      push({
        kind: 'component',
        target: `scene:${scene.name}/pageerror`,
        reason: `页面异常：${normalizeSpace(item.text).slice(0, 140)}`,
        evidence: {
          type: 'console',
          ref: `scene:${scene.name}.capture.pageErrors[${index}]`,
          summary: normalizeSpace(item.text).slice(0, 200),
          weight: 1,
        },
        text: normalizeSpace(item.text),
      });
    }
    for (const [index, item] of (capture?.networkFailures ?? []).entries()) {
      const endpoint = normalizeUrlPath(item.url);
      push({
        kind: 'interface',
        target: endpoint,
        reason: `网络失败（${item.status ?? item.errorText ?? '失败'}）：${item.url}`,
        evidence: {
          type: 'network',
          ref: `scene:${scene.name}.capture.networkFailures[${index}]`,
          summary: `${item.kind ?? 'failure'} ${item.status ?? item.errorText ?? ''} ${item.url}`.slice(0, 200),
          weight: 2,
        },
        text: normalizeSpace(`${item.url} ${item.status ?? ''} ${item.errorText ?? ''}`),
      });
    }
    if (scene.baseline?.status === 'mismatch' || scene.baseline?.drift?.status === 'alert'
      || (scene.diff?.status === 'compared' && (scene.diff.ratio ?? 0) > scene.diff.threshold)) {
      push({
        kind: 'config',
        target: `baseline:${scene.name}`,
        reason: `基线变化/漂移：${scene.name}（${scene.baseline?.status ?? 'diff'}${scene.baseline?.drift ? `/${scene.baseline.drift.status}` : ''}）`,
        evidence: {
          type: 'baseline',
          ref: `scene:${scene.name}/baseline`,
          summary: `${scene.baseline?.status ?? '-'} · drift=${scene.baseline?.drift?.status ?? '-'} · diff=${scene.diff?.status ?? '-'}`,
          weight: 2,
        },
        text: normalizeSpace(`${scene.name} baseline ${scene.baseline?.status ?? ''} ${scene.baseline?.message ?? ''}`),
      });
    }
  }
  if (result.causal) {
    const existingIds = new Set(causalEvidence.keys());
    for (const hypothesis of result.causal.hypotheses) {
      const missing = hypothesis.evidence.filter((id) => !existingIds.has(id));
      if (hypothesis.status !== 'supported' || missing.length > 0 || hypothesis.evidence.length === 0) {
        rejected.push({
          kind: 'causal_hypothesis',
          target: hypothesis.id,
          reason: hypothesis.evidence.length === 0
            ? '因果假设未引用任何证据'
            : missing.length > 0
              ? `因果假设引用不存在的证据编号：${missing.join('、')}`
              : `因果假设状态为 ${hypothesis.status}（未达到 supported）`,
        });
        continue;
      }
      const cited = hypothesis.evidence
        .map((id) => causalEvidence.get(id))
        .filter((item): item is NonNullable<typeof item> => Boolean(item));
      if (cited.length === 0 || !cited.some((item) => item.bad)) {
        rejected.push({
          kind: 'causal_hypothesis',
          target: hypothesis.id,
          reason: '因果假设引用的证据均非失败证据或无可用摘要',
        });
        continue;
      }
      const summary = cited.map((item) => `${item.id}:${item.summary}`).join('；');
      const isInterface = /api|http|network|web-api|seam/i.test(`${hypothesis.seam} ${hypothesis.title}`);
      push({
        kind: isInterface ? 'interface' : 'component',
        target: `seam:${hypothesis.seam}`,
        reason: `有据因果假设 ${hypothesis.id}：${normalizeSpace(hypothesis.cause).slice(0, 160)}`,
        evidence: {
          type: 'causal',
          ref: `causal.hypotheses[${hypothesis.id}]`,
          summary: `${hypothesis.status} · 证据 ${hypothesis.evidence.join('/')} · ${summary.slice(0, 160)}`,
          weight: 5,
        },
        text: normalizeSpace(`${hypothesis.title} ${hypothesis.cause} ${hypothesis.seam} ${summary}`),
      });
    }
  }
  return { seeds, rejected, refs };
}

function strengthForScore(score: number): EvidenceStrength {
  if (score >= 5) return 'high';
  if (score >= 2) return 'medium';
  return 'low';
}

export async function analyzeRootCause(input: AnalyzeRootCauseInput): Promise<RootCauseReport> {
  const { seeds, rejected, refs } = collectEvidence(input.result);
  if (input.before) {
    const beforeBugs = new Map((input.before.explore?.bugs ?? []).map((bug) => [bug.fingerprint, bug]));
    const beforeFindings = new Set((input.before.explore?.findings ?? []).map((item) => `${item.source}|${item.type}|${normalizeSpace(item.description)}`));
    for (const bug of input.result.explore?.bugs ?? []) {
      const prior = beforeBugs.get(bug.fingerprint);
      const isInterface = bug.type === 'network_failure';
      const endpoint = isInterface ? extractEndpoint(bug.description) : undefined;
      const ref = `diff.before:${input.before.runId}:bug:${bug.id}`;
      refs.add(ref);
      seeds.push({
        kind: isInterface ? 'interface' : 'component',
        target: endpoint ?? bug.type,
        reason: prior
          ? `Bug ${bug.id} 在上一次运行 ${input.before.runId} 已出现（复发）`
          : `Bug ${bug.id} 为本次运行新增（上一次运行 ${input.before.runId} 未出现）`,
        evidence: {
          type: 'history',
          ref,
          summary: prior ? `对比上一次运行：已出现（${prior.id}）` : `对比上一次运行：新增（${input.before.runId} 无此指纹）`,
          weight: 1,
        },
        text: normalizeSpace(`${bug.type} ${bug.description}`),
      });
    }
    for (const finding of input.result.explore?.findings ?? []) {
      const key = `${finding.source}|${finding.type}|${normalizeSpace(finding.description)}`;
      if (beforeFindings.has(key)) continue;
      const isInterface = finding.type === 'network_failure';
      const endpoint = isInterface ? extractEndpoint(finding.description) : undefined;
      const ref = `diff.before:${input.before.runId}:finding:${finding.id}`;
      refs.add(ref);
      seeds.push({
        kind: isInterface ? 'interface' : 'component',
        target: endpoint ?? finding.type,
        reason: `发现 ${finding.id} 为本次运行新增（上一次运行 ${input.before.runId} 未出现）`,
        evidence: {
          type: 'history',
          ref,
          summary: `对比上一次运行：新增（${input.before.runId} 无同来源/类型/描述发现）`,
          weight: 1,
        },
        text: normalizeSpace(`${finding.type} ${finding.description}`),
      });
    }
  }
  const changedFiles = [...new Set((input.changedFiles ?? []).map((file) => file.trim().replace(/\\/g, '/')).filter(Boolean))];
  const corpus = seeds.map((seed) => seed.text.toLowerCase()).join('\n');
  for (const file of changedFiles) {
    const absolute = input.configDir ? path.resolve(input.configDir, file) : path.resolve(file);
    let content = '';
    let readable = false;
    try {
      readable = await fileExists(absolute);
      if (readable) content = await readFile(absolute, 'utf8');
    } catch {
      readable = false;
    }
    if (isConfigFile(file)) {
      seeds.push({
        kind: 'config',
        target: file,
        reason: `配置文件发生变更：${file}${readable ? '' : '（文件不可读/缺失，仅按变更路径记录）'}`,
        evidence: {
          type: 'changed',
          ref: `changed:${file}`,
          summary: `变更配置 ${file}${readable ? `（${content.length} 字节）` : ''}`,
          weight: 2,
        },
        text: normalizeSpace(file),
      });
      continue;
    }
    const tokens = sourceTokens(file, content);
    const matchedTokens = tokens.filter((token) => token.length >= 4 && corpus.includes(token));
    const matchedSeeds = seeds.filter((seed) => matchedTokens.some((token) => seed.text.toLowerCase().includes(token)));
    if (matchedSeeds.length > 0) {
      refs.add(`changed:${file}`);
      const evidenceRefs = [...new Set(matchedSeeds.map((seed) => seed.evidence.ref))];
      const matchedKind: RootCauseKind = matchedSeeds.some((seed) => seed.kind === 'interface') ? 'interface' : 'change';
      seeds.push({
        kind: matchedKind,
        target: file,
        reason: `变更文件 ${file} 与运行证据关联：${matchedTokens.slice(0, 5).join('、')}（引用 ${evidenceRefs.slice(0, 4).join('、')}）`,
        evidence: {
          type: 'changed',
          ref: `changed:${file}`,
          summary: `变更 ${file} 命中证据：${evidenceRefs.slice(0, 4).join(' / ')}`,
          weight: 2 + Math.min(3, matchedSeeds.length),
        },
        text: normalizeSpace(`${file} ${matchedTokens.join(' ')}`),
      });
    } else {
      rejected.push({
        kind: 'change',
        target: file,
        reason: readable
          ? '变更文件内容未命中运行证据中的任何可核对标识/文本，规则拒绝将其归因为根因'
          : '变更文件缺失或不可读且无运行证据引用，规则拒绝无依据归因',
      });
    }
  }
  const map = new Map<string, RootCauseCandidate>();
  for (const seed of seeds) {
    const key = `${seed.kind}|${seed.target}`;
    let candidate = map.get(key);
    if (!candidate) {
      candidate = {
        id: '',
        kind: seed.kind,
        target: seed.target,
        reason: seed.reason ?? seed.evidence.summary,
        evidence: [],
        score: 0,
        evidenceStrength: 'low',
        conclusionAllowed: false,
      };
      map.set(key, candidate);
    }
    if (seed.reason && !candidate.reason.includes(seed.reason)) {
      candidate.reason = `${candidate.reason}；${seed.reason}`;
    }
    if (!candidate.evidence.some((item) => item.ref === seed.evidence.ref)) {
      candidate.evidence.push(seed.evidence);
      candidate.score += seed.evidence.weight;
    }
  }
  const candidates = [...map.values()].map((candidate) => {
    const evidenceStrength = strengthForScore(candidate.score);
    return {
      ...candidate,
      evidenceStrength,
      conclusionAllowed: evidenceStrength === 'high',
      evidence: [...candidate.evidence].sort((a, b) => b.weight - a.weight || a.ref.localeCompare(b.ref)),
    };
  }).sort((a, b) => b.score - a.score
    || b.evidence.length - a.evidence.length
    || a.kind.localeCompare(b.kind)
    || a.target.localeCompare(b.target));
  candidates.forEach((candidate, index) => { candidate.id = `RC-${String(index + 1).padStart(2, '0')}`; });
  const high = candidates.filter((item) => item.evidenceStrength === 'high').length;
  const medium = candidates.filter((item) => item.evidenceStrength === 'medium').length;
  const low = candidates.filter((item) => item.evidenceStrength === 'low').length;
  const primary = candidates.find((item) => item.conclusionAllowed) ?? candidates[0];
  const status: RootCauseReport['status'] = high > 0 ? 'located' : candidates.length > 0 ? 'candidates_only' : 'no_evidence';
  return {
    schema: ROOT_CAUSE_SCHEMA,
    runId: input.result.runId,
    project: input.result.project,
    status,
    ...(primary ? { primaryCandidateId: primary.id } : {}),
    summary: {
      candidates: candidates.length,
      high,
      medium,
      low,
      rejected: rejected.length,
      changedFiles: changedFiles.length,
      evidenceRefs: refs.size,
    },
    candidates,
    rejected,
    changedFiles,
    verdictImpact: 'none',
    boundary: ROOT_CAUSE_BOUNDARY,
  };
}