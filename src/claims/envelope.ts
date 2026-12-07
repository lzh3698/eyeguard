/**
 * 检测器包络声明（OPT-G1）。
 *
 * 这里只做机器可校验的「有界承诺」：
 * - 采样/平台条件不足时必须落到 `unknown`（沿用 L1-1 的采样充分性守卫）；
 * - 信号幅度/频率/噪声超出校准带时明确标注 `no_claim`，不把未覆盖说成已覆盖；
 * - 禁止把「万无一失」「零缺陷」等绝对声明写进清单或 README。
 */

export const CLAIMS_SCHEMA = 'eyeguard.claims/1' as const;

/** 当前已交付、必须出现在包络清单里的检测器。新增检测器时应同步扩展此列表。 */
export const REQUIRED_DETECTOR_IDS = [
  'sudden_change',
  'local_change',
  'flash_white',
  'flash_black',
  'solid_frame',
  'flicker',
  'color_flicker',
  'jitter',
  'drift',
  'stutter',
] as const;

export interface ClaimsEnvelope {
  amplitude: string;
  frequency: string;
  noise: string;
  frameRate: string;
  platform: string;
}

export interface DetectorOutsideEnvelope {
  /** 采样帧数/帧率/时长或平台不支持时的结论：必须显式未知。 */
  sampling: 'unknown';
  /** 信号幅度/频率/噪声超出校准带时的口径：不作检出承诺。 */
  signal: 'no_claim';
  note: string;
}

export interface DetectorClaim {
  id: string;
  name: string;
  channel: string;
  claim: string;
  envelope: ClaimsEnvelope;
  outsideEnvelope: DetectorOutsideEnvelope;
  notCovered: string[];
  acceptance: string[];
  reference: string;
}

export interface ClaimsPolicy {
  outsideEnvelope: 'unknown';
  forbiddenClaims: string[];
}

export interface ClaimsManifest {
  schema: typeof CLAIMS_SCHEMA;
  updated: string;
  policy: ClaimsPolicy;
  detectors: DetectorClaim[];
}

export interface ForbiddenClaimHit {
  phrase: string;
  line: number;
  text: string;
}

export class ClaimsError extends Error {
  readonly issues: string[];

  constructor(issues: string[]) {
    super(`声明清单校验失败：${issues.join('；')}`);
    this.name = 'ClaimsError';
    this.issues = issues;
  }
}

const ENVELOPE_KEYS = ['amplitude', 'frequency', 'noise', 'frameRate', 'platform'] as const;
const NEGATION = /(不能|不得|禁止|不承诺|不保证|无法|并非|不等于|避免|拒绝|不作|不会|不应|未覆盖)/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function requireString(value: unknown, label: string, issues: string[]): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    issues.push(`${label} 必须是非空字符串`);
    return '';
  }
  return value.trim();
}

function requireStringArray(value: unknown, label: string, issues: string[]): string[] {
  if (!Array.isArray(value) || value.length === 0) {
    issues.push(`${label} 必须是非空字符串数组`);
    return [];
  }
  const out: string[] = [];
  value.forEach((item, index) => {
    out.push(requireString(item, `${label}[${index}]`, issues));
  });
  return out;
}

/** 找出文本中的绝对声明；否定上下文（如「不能做到万无一失」）不算违规。 */
export function findForbiddenClaims(text: string, forbidden: readonly string[]): ForbiddenClaimHit[] {
  const phrases = forbidden.map((item) => item.trim()).filter((item) => item.length > 0);
  if (phrases.length === 0) return [];
  const hits: ForbiddenClaimHit[] = [];
  text.split(/\r?\n/).forEach((line, index) => {
    if (NEGATION.test(line)) return;
    for (const phrase of phrases) {
      if (line.includes(phrase)) {
        hits.push({ phrase, line: index + 1, text: line.trim() });
      }
    }
  });
  return hits;
}

/**
 * 校验清单结构与承诺边界。任何一项不合规都会抛出 `ClaimsError`，
 * 调用方（脚本 / 单测）据此让 CI 失败，而不是把缺声明当成通过。
 */
export function validateClaimsManifest(input: unknown): ClaimsManifest {
  const issues: string[] = [];
  if (!isRecord(input)) {
    throw new ClaimsError(['根节点必须是对象']);
  }
  if (input.schema !== CLAIMS_SCHEMA) {
    issues.push(`schema 必须是 ${CLAIMS_SCHEMA}`);
  }
  const updated = requireString(input.updated, 'updated', issues);
  if (updated && !/^\d{4}-\d{2}-\d{2}$/.test(updated)) {
    issues.push('updated 必须是 YYYY-MM-DD');
  }

  if (!isRecord(input.policy)) {
    issues.push('policy 必须是对象');
  }
  const policyRaw = isRecord(input.policy) ? input.policy : {};
  if (policyRaw.outsideEnvelope !== 'unknown') {
    issues.push('policy.outsideEnvelope 必须是 unknown');
  }
  const forbiddenClaims = requireStringArray(policyRaw.forbiddenClaims, 'policy.forbiddenClaims', issues);
  if (forbiddenClaims.length === 0) {
    issues.push('policy.forbiddenClaims 至少要有一条');
  }

  if (!Array.isArray(input.detectors) || input.detectors.length === 0) {
    issues.push('detectors 必须是非空数组');
  }
  const detectorsRaw = Array.isArray(input.detectors) ? input.detectors : [];
  const detectors: DetectorClaim[] = [];
  const seen = new Set<string>();

  detectorsRaw.forEach((raw, index) => {
    const label = `detectors[${index}]`;
    if (!isRecord(raw)) {
      issues.push(`${label} 必须是对象`);
      return;
    }
    const id = requireString(raw.id, `${label}.id`, issues);
    if (id && !/^[a-z][a-z0-9_]*$/.test(id)) {
      issues.push(`${label}.id 只能使用小写字母、数字与下划线`);
    }
    if (id) {
      if (seen.has(id)) issues.push(`${label}.id 重复：${id}`);
      seen.add(id);
    }
    const name = requireString(raw.name, `${label}.name`, issues);
    const channel = requireString(raw.channel, `${label}.channel`, issues);
    const claim = requireString(raw.claim, `${label}.claim`, issues);
    const reference = requireString(raw.reference, `${label}.reference`, issues);

    const envelopeRaw = isRecord(raw.envelope) ? raw.envelope : {};
    if (!isRecord(raw.envelope)) issues.push(`${label}.envelope 必须是对象`);
    const envelope = {} as ClaimsEnvelope;
    for (const key of ENVELOPE_KEYS) {
      envelope[key] = requireString(envelopeRaw[key], `${label}.envelope.${key}`, issues);
    }

    const outsideRaw = isRecord(raw.outsideEnvelope) ? raw.outsideEnvelope : {};
    if (!isRecord(raw.outsideEnvelope)) issues.push(`${label}.outsideEnvelope 必须是对象`);
    if (outsideRaw.sampling !== 'unknown') {
      issues.push(`${label}.outsideEnvelope.sampling 必须是 unknown（采样不足不得静默通过）`);
    }
    if (outsideRaw.signal !== 'no_claim') {
      issues.push(`${label}.outsideEnvelope.signal 必须是 no_claim（信号超出校准带不作检出承诺）`);
    }
    const note = requireString(outsideRaw.note, `${label}.outsideEnvelope.note`, issues);

    const notCovered = requireStringArray(raw.notCovered, `${label}.notCovered`, issues);
    const acceptance = requireStringArray(raw.acceptance, `${label}.acceptance`, issues);
    acceptance.forEach((suite, suiteIndex) => {
      if (!/^acceptance-[a-z0-9][a-z0-9-]*$/.test(suite)) {
        issues.push(`${label}.acceptance[${suiteIndex}] 必须是 acceptance-* 套件名`);
      }
    });

    const forClaims = findForbiddenClaims(`${name}\n${claim}`, forbiddenClaims);
    for (const hit of forClaims) {
      issues.push(`${label} 含有绝对声明「${hit.phrase}」：${hit.text}`);
    }

    detectors.push({
      id,
      name,
      channel,
      claim,
      envelope,
      outsideEnvelope: { sampling: 'unknown', signal: 'no_claim', note },
      notCovered,
      acceptance,
      reference,
    });
  });

  if (issues.length > 0) throw new ClaimsError(issues);
  return {
    schema: CLAIMS_SCHEMA,
    updated,
    policy: { outsideEnvelope: 'unknown', forbiddenClaims },
    detectors,
  };
}

/** 返回缺失的已知检测器；空数组代表覆盖完整。 */
export function missingDetectorIds(
  manifest: ClaimsManifest,
  required: readonly string[] = REQUIRED_DETECTOR_IDS,
): string[] {
  const present = new Set(manifest.detectors.map((item) => item.id));
  return required.filter((id) => !present.has(id));
}
