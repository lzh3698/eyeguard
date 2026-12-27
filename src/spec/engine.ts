import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type {
  Config,
  ProjectType,
  SecurityConfig,
  SpecApproval,
  SpecBaselineBindings,
  SpecRunResult,
  SpecSection,
  SpecSnapshot,
  VisionProviderConfig,
} from '../types.js';
import { fileExists, isPathInside, safeSegment } from '../util.js';
import { VISION_PROMPT_VERSION as visionPromptVersion, visionPromptHash } from '../vision/prompt.js';
import {
  baselineBindingSections,
  collectBaselineBindings,
  damagedBaselineBindings,
  summarizeBaselineBindings,
} from './baselines.js';

export const SPEC_BOUNDARY = '规格审批覆盖验证规则本身：场景动作与检查项、模板、门禁/覆盖率/风险预算、差异与采集阈值、时序阈值、视觉/Critic/探索配置、安全策略与外置扫描策略、适配器检查参数，并绑定审批时刻的截图基线与性能基线版本（图片/元数据/指标文件哈希与审批元数据）。它不覆盖 base_url、启动命令、密钥与环境变量、机器资源或外部服务可用性。规则或已绑定基线变化后必须重新审批；运行期只比对规则与基线哈希，不重新执行历史证据。';

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined)
      .sort(([a], [b]) => a.localeCompare(b));
    return Object.fromEntries(entries.map(([key, item]) => [key, canonical(item)]));
  }
  return value;
}

function sha256(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(canonical(value)), 'utf8').digest('hex');
}

function providers(list: VisionProviderConfig[]): Array<Record<string, unknown>> {
  return list.map((provider) => ({
    name: provider.name, kind: provider.kind, model: provider.model, baseUrl: provider.baseUrl,
    timeoutMs: provider.timeoutMs, maxTokens: provider.maxTokens, temperature: provider.temperature,
    modelVersion: provider.modelVersion ?? null, local: provider.local ?? false,
  }));
}

function securityPolicy(security: SecurityConfig): unknown {
  return {
    enabled: security.enabled,
    mode: security.mode,
    failClosed: security.failClosed,
    blockSeverities: security.blockSeverities,
    reviewSeverities: security.reviewSeverities,
    requiredScanners: security.requiredScanners,
    redactEvidence: security.redactEvidence,
    licensePolicy: security.licensePolicy,
    sandbox: security.sandbox,
    dependencyDatabase: security.dependencyDatabase,
    authorization: {
      enabled: security.authorization.enabled,
      allowedHosts: security.authorization.allowedHosts,
      allowProduction: security.authorization.allowProduction,
      maxRequests: security.authorization.maxRequests,
      ratePerSecond: security.authorization.ratePerSecond,
    },
    externalScanners: security.externalScanners.map((scanner) => ({
      name: scanner.name,
      enabled: scanner.enabled,
      required: scanner.required,
      image: scanner.image,
      command: scanner.command,
      format: scanner.format,
      network: scanner.network,
      timeoutMs: scanner.timeoutMs,
      reportPath: scanner.reportPath,
    })),
    dast: {
      enabled: security.dast.enabled,
      active: security.dast.active,
      timeoutMs: security.dast.timeoutMs,
      protectedPaths: security.dast.protectedPaths,
      objects: security.dast.objects,
      upload: security.dast.upload,
      fuzz: security.dast.fuzz,
    },
  };
}

async function contractSpecFiles(config: Config): Promise<unknown[]> {
  const items: unknown[] = [];
  const addScene = async (label: string, scene: Config['scenes'][number]): Promise<void> => {
    for (const [index, template] of (scene.templates ?? []).entries()) {
      const specPath = template.kind === 'contract'
        ? template.spec
        : template.kind === 'grpc_contract' ? template.proto : null;
      if (!specPath) continue;
      const file = path.resolve(config.configDir, specPath);
      let digest: string;
      try {
        digest = createHash('sha256').update(await readFile(file)).digest('hex');
      } catch (error) {
        digest = `missing:${(error as NodeJS.ErrnoException).code ?? 'error'}`;
      }
      items.push({ scene: label, template: index + 1, spec: specPath, sha256: digest });
    }
  };
  for (const scene of config.scenes) await addScene(scene.name, scene);
  for (const scenario of config.joint.scenarios) {
    for (const channel of scenario.channels) {
      for (const scene of channel.scenes) {
        await addScene(`${scenario.name}/${channel.name}/${scene.name}`, scene);
      }
    }
  }
  return items;
}

export async function buildSpecSections(
  config: Config,
  bindings?: SpecBaselineBindings,
): Promise<SpecSection[]> {
  const baselineBindings = bindings ?? await collectBaselineBindings(config);
  const values: Array<[string, unknown]> = [
    ['project', { project: config.project, type: config.type, profile: config.profile, viewport: config.viewport }],
    ['scenes', config.scenes],
    ['joint', config.joint.scenarios.map((scenario) => ({
      name: scenario.name,
      checks: scenario.checks,
      channels: scenario.channels.map((channel) => ({
        name: channel.name,
        type: channel.type,
        scenes: channel.scenes,
        extracts: channel.extracts,
      })),
    }))],
    ['consensus', config.consensus],
    ['gate', config.gate],
    ['baseline', {
      dir: config.baseline.dir,
      requireApproval: config.baseline.requireApproval,
      driftAlertRuns: config.baseline.driftAlertRuns,
    }],
    ['diff', config.diff],
    ['capture', config.capture],
    ['record', { video: config.record.video, keyframes: config.record.keyframes, desktop: config.record.desktop }],
    ['temporal', config.temporal],
    ['engine', config.engine],
    ['game', config.game],
    ['api', { timeoutMs: config.api.timeoutMs }],
    ['cli', { timeoutMs: config.cli.timeoutMs, watchFiles: config.cli.watchFiles }],
    ['library', { timeoutMs: config.library.timeoutMs, testCommand: config.library.testCommand, reportPath: config.library.reportPath }],
    ['perf', {
      ...config.perf,
      headers: undefined,
      // 密码轮换不应让规格审批失效；哈希本就不保存明文，排除后仍能约束其余参数。
      mqtt: config.perf.mqtt ? { ...config.perf.mqtt, password: undefined } : undefined,
    }],
    ['embedded', {
      mode: config.embedded.mode,
      transport: config.embedded.transport,
      timeoutMs: config.embedded.timeoutMs,
      logs: config.embedded.logs,
      maxLogBytes: config.embedded.maxLogBytes,
      hil: config.embedded.hil ? { timeoutMs: config.embedded.hil.timeoutMs } : undefined,
    }],
    ['desktop', config.desktop],
    ['vision', {
      enabled: config.vision.enabled, onlyOnDiff: config.vision.onlyOnDiff, requireAgreement: config.vision.requireAgreement,
      providers: providers(config.vision.providers),
      fallback: config.vision.fallback ? providers([config.vision.fallback])[0] : null,
      promptVersion: visionPromptVersion, promptHash: visionPromptHash(),
      healthCheck: config.vision.healthCheck ?? false, healthPath: config.vision.healthPath ?? '/models', healthTimeoutMs: config.vision.healthTimeoutMs ?? 2000,
      retry: config.vision.retry ?? { maxAttempts: 3, baseDelayMs: 1000 },
      circuit: config.vision.circuit ?? { failureThreshold: 2, cooldownMs: 60000 },
    }],
    ['critic', {
      enabled: config.critic.enabled,
      requireAgreement: config.critic.requireAgreement,
      designRules: config.critic.designRules,
      providers: config.critic.providers,
    }],
    ['explorer', {
      ...config.explorer,
      provider: config.explorer.provider ? providers([config.explorer.provider])[0] : undefined,
    }],
    ['causal', {
      enabled: config.causal.enabled,
      maxHypotheses: config.causal.maxHypotheses,
      maxEvidence: config.causal.maxEvidence,
      provider: config.causal.provider ? providers([config.causal.provider])[0] : undefined,
    }],
    ['security', securityPolicy(config.security)],
    ['review_exceptions', { enabled: config.reviewExceptions.enabled, autoClose: config.reviewExceptions.autoClose }],
    ['review_coverage', config.reviewCoverage ?? { enabled: false, onGap: 'blocked', template: false, sources: [], requirements: [] }],
    ['contracts', await contractSpecFiles(config)],
    ...baselineBindingSections(baselineBindings),
  ];
  return values.map(([name, value]) => ({ name, hash: sha256(value) }));
}

export async function buildSpecSnapshot(config: Config): Promise<SpecSnapshot> {
  const baselines = await collectBaselineBindings(config);
  const sections = await buildSpecSections(config, baselines);
  return {
    schema: 'eyeguard.spec/1',
    project: config.project,
    type: config.type as ProjectType,
    rulesHash: sha256(sections),
    sections,
    baselines,
  };
}

export function specDirectory(config: Config): string {
  const directory = path.resolve(config.configDir, config.spec.dir);
  if (!isPathInside(config.configDir, directory)) {
    throw new Error(`spec.dir 越出配置目录：${config.spec.dir}`);
  }
  return directory;
}

function specBaseName(config: Config): string {
  return safeSegment(config.project);
}

export function specApprovalPath(config: Config): string {
  return path.join(specDirectory(config), `${specBaseName(config)}.spec.json`);
}

export function specKeyPath(config: Config): string {
  return path.join(specDirectory(config), `${specBaseName(config)}.key`);
}

export function specLogPath(config: Config): string {
  return path.join(specDirectory(config), `${specBaseName(config)}.approvals.jsonl`);
}

function envKey(config: Config): string | undefined {
  const key = process.env[config.spec.keyEnv];
  return key && key.length >= 32 ? key : undefined;
}

async function localKey(config: Config, create: boolean): Promise<string | undefined> {
  const file = specKeyPath(config);
  try {
    const key = (await readFile(file, 'utf8')).trim();
    return key.length >= 32 ? key : undefined;
  } catch {
    if (!create) return undefined;
    await mkdir(path.dirname(file), { recursive: true });
    const key = randomBytes(32).toString('hex');
    await writeFile(file, `${key}\n`, 'utf8');
    return key;
  }
}

export async function signingKey(config: Config, create: boolean): Promise<{ key?: string; source?: 'env' | 'local' }> {
  const fromEnv = envKey(config);
  if (fromEnv) return { key: fromEnv, source: 'env' };
  const local = await localKey(config, create);
  return local ? { key: local, source: 'local' } : {};
}

function signaturePayload(approval: Omit<SpecApproval, 'signature'>): string {
  const payload: Record<string, unknown> = {
    version: 1,
    schema: approval.schema,
    project: approval.project,
    rulesHash: approval.rulesHash,
    sections: [...approval.sections].sort((a, b) => a.name.localeCompare(b.name)),
    approvedBy: approval.approvedBy,
    approvedAt: approval.approvedAt,
    expiresAt: approval.expiresAt ?? null,
    note: approval.note ?? null,
    approvalReference: approval.approvalReference ?? null,
    keySource: approval.keySource,
  };
  // 旧审批文件没有 baselines 字段；保持旧载荷可验证，新审批才纳入签名。
  if (approval.baselines !== undefined) payload.baselines = approval.baselines;
  return JSON.stringify(canonical(payload));
}

function sign(approval: Omit<SpecApproval, 'signature'>, key: string): string {
  return createHmac('sha256', key).update(signaturePayload(approval), 'utf8').digest('hex');
}

function verifySignature(approval: SpecApproval, key: string): boolean {
  if (!/^[a-f0-9]{64}$/i.test(approval.signature)) return false;
  const expected = Buffer.from(sign(approval, key), 'hex');
  const supplied = Buffer.from(approval.signature, 'hex');
  return expected.length === supplied.length && timingSafeEqual(expected, supplied);
}

export interface SpecComparison {
  status: SpecRunResult['status'];
  snapshot: SpecSnapshot;
  approval?: SpecApproval;
  changedSections: string[];
  reason?: string;
}

export async function compareSpecApproval(config: Config): Promise<SpecComparison> {
  const snapshot = await buildSpecSnapshot(config);
  let raw: string;
  try {
    raw = await readFile(specApprovalPath(config), 'utf8');
  } catch {
    return {
      status: 'missing',
      snapshot,
      changedSections: [],
      reason: `未找到规格审批（${specApprovalPath(config)}）；请执行 eyeguard spec-approve ${config.project} --config <配置> --by <审批人>`,
    };
  }
  let approval: SpecApproval;
  try {
    approval = JSON.parse(raw) as SpecApproval;
  } catch (error) {
    return {
      status: 'invalid',
      snapshot,
      changedSections: [],
      reason: `规格审批文件不是合法 JSON：${(error as Error).message}`,
    };
  }
  // JSON.parse('null'|'[]'|'"x"') 都能成功；根节点不是对象时先拒绝，
  // 否则下面的 approval.schema 会抛 TypeError，绕过可控的 invalid 结论。
  if (approval === null || typeof approval !== 'object' || Array.isArray(approval)) {
    return {
      status: 'invalid',
      snapshot,
      changedSections: [],
      reason: '规格审批文件根节点必须是对象',
    };
  }
  if (approval.schema !== 'eyeguard.spec-approval/1' || approval.project !== config.project) {
    return {
      status: 'invalid',
      snapshot,
      changedSections: [],
      reason: `规格审批 schema 或项目不匹配（schema=${approval.schema ?? '缺失'}，project=${approval.project ?? '缺失'}）`,
    };
  }
  // 结构校验必须先于验签：signaturePayload 会展开 sections，
  // 若字段类型被破坏（例如 sections 为 null），直接展开会抛异常而不是给出可控的 invalid 结论。
  const sectionsValid = Array.isArray(approval.sections)
    && approval.sections.every((section) => section !== null
      && typeof section === 'object'
      && typeof (section as { name?: unknown }).name === 'string'
      && typeof (section as { hash?: unknown }).hash === 'string');
  if (typeof approval.rulesHash !== 'string'
    || !sectionsValid
    || typeof approval.signature !== 'string'
    || typeof approval.approvedBy !== 'string'
    || typeof approval.approvedAt !== 'string') {
    return {
      status: 'invalid',
      snapshot,
      approval,
      changedSections: [],
      reason: '规格审批文件结构不完整（rulesHash/sections/signature/approvedBy/approvedAt 缺失或类型错误）',
    };
  }
  const candidates: string[] = [];
  const fromEnv = envKey(config);
  if (fromEnv) candidates.push(fromEnv);
  const local = await localKey(config, false);
  if (local && !candidates.includes(local)) candidates.push(local);
  if (candidates.length === 0) {
    return {
      status: 'invalid',
      snapshot,
      approval,
      changedSections: [],
      reason: `缺少规格签名密钥：请设置 ${config.spec.keyEnv}（至少 32 字节）或保留本地密钥文件 ${specKeyPath(config)}`,
    };
  }
  if (!candidates.some((key) => verifySignature(approval, key))) {
    return {
      status: 'invalid',
      snapshot,
      approval,
      changedSections: [],
      reason: '规格审批签名校验失败：审批文件可能被修改，或签名密钥已更换；请重新审批',
    };
  }
  const expiresAt = approval.expiresAt ? Date.parse(approval.expiresAt) : Number.NaN;
  if (approval.expiresAt && (!Number.isFinite(expiresAt) || expiresAt <= Date.now())) {
    return {
      status: 'expired',
      snapshot,
      approval,
      changedSections: [],
      reason: `规格审批已过期（${approval.expiresAt}）；请重新审批`,
    };
  }
  const changed: string[] = [];
  const current = new Map(snapshot.sections.map((section) => [section.name, section.hash]));
  const approved = new Map(approval.sections.map((section) => [section.name, section.hash]));
  for (const name of new Set([...current.keys(), ...approved.keys()])) {
    if (current.get(name) !== approved.get(name)) changed.push(name);
  }
  if (approval.rulesHash !== snapshot.rulesHash || changed.length > 0) {
    const baselineOnly = changed.length > 0
      && changed.every((name) => name === 'screenshot_baselines' || name === 'perf_baselines');
    return {
      status: 'changed',
      snapshot,
      approval,
      changedSections: changed,
      reason: baselineOnly
        ? `已绑定基线已变更（${approval.rulesHash.slice(0, 12)} → ${snapshot.rulesHash.slice(0, 12)}），涉及：${changed.join('、')}；请确认基线审批记录后重新执行 spec-approve`
        : `验证规格已变更（${approval.rulesHash.slice(0, 12)} → ${snapshot.rulesHash.slice(0, 12)}），涉及：${changed.join('、') || '未知'}；请重新审批`,
    };
  }
  return { status: 'approved', snapshot, approval, changedSections: [] };
}

export interface ApproveSpecOptions {
  approvedBy: string;
  expiresAt?: string;
  note?: string;
  approvalReference?: string;
  force?: boolean;
}

export interface ApproveSpecResult {
  approval: SpecApproval;
  path: string;
  log: string;
  unchanged: boolean;
}

export async function approveSpec(config: Config, options: ApproveSpecOptions): Promise<ApproveSpecResult> {
  const approvedBy = options.approvedBy.trim();
  if (!approvedBy) throw new Error('审批人不能为空');
  if (options.expiresAt !== undefined) {
    const expiry = Date.parse(options.expiresAt);
    if (!Number.isFinite(expiry)) throw new Error('expiresAt 必须是合法时间');
    if (expiry <= Date.now()) throw new Error('expiresAt 必须晚于当前时间');
  }
  const comparison = await compareSpecApproval(config);
  const damaged = damagedBaselineBindings(comparison.snapshot.baselines);
  if (damaged.length > 0 && !options.force) {
    throw new Error(`已绑定基线存在损坏或未完成审批的条目，拒绝批准规格（可用 --force 明确接受并记录）：${damaged.join('；')}`);
  }
  const existing = comparison.approval;
  if (!options.force && comparison.status === 'approved' && existing) {
    const requestedExpiry = options.expiresAt ? new Date(options.expiresAt).toISOString() : undefined;
    const changesExpiry = requestedExpiry !== undefined && requestedExpiry !== existing.expiresAt;
    const changesNote = options.note !== undefined && options.note !== existing.note;
    const changesReference = options.approvalReference !== undefined
      && options.approvalReference !== existing.approvalReference;
    if (!changesExpiry && !changesNote && !changesReference) {
      return {
        approval: existing,
        path: specApprovalPath(config),
        log: specLogPath(config),
        unchanged: true,
      };
    }
  }
  const signing = await signingKey(config, true);
  if (!signing.key || !signing.source) throw new Error('无法创建规格签名密钥');
  const retainedExpiry = options.expiresAt
    ? new Date(options.expiresAt).toISOString()
    : existing?.expiresAt && Date.parse(existing.expiresAt) > Date.now()
      ? existing.expiresAt
      : undefined;
  const nowMs = Date.now(), lastMs = existing?.approvedAt ? Date.parse(existing.approvedAt) : Number.NaN;
  const approvedAt = new Date(Number.isFinite(lastMs) && nowMs <= lastMs ? lastMs + 1 : nowMs).toISOString();
  const base: Omit<SpecApproval, 'signature'> = {
    schema: 'eyeguard.spec-approval/1',
    project: config.project,
    rulesHash: comparison.snapshot.rulesHash,
    sections: comparison.snapshot.sections,
    baselines: comparison.snapshot.baselines,
    approvedBy,
    approvedAt,
    ...(retainedExpiry ? { expiresAt: retainedExpiry } : {}),
    ...(options.note !== undefined ? { note: options.note } : existing?.note ? { note: existing.note } : {}),
    ...(options.approvalReference !== undefined
      ? { approvalReference: options.approvalReference }
      : existing?.approvalReference
        ? { approvalReference: existing.approvalReference }
        : {}),
    keySource: signing.source,
  };
  const approval: SpecApproval = { ...base, signature: sign(base, signing.key) };
  const file = specApprovalPath(config);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, `${JSON.stringify(approval, null, 2)}\n`, 'utf8');
  await appendFile(specLogPath(config), `${JSON.stringify({
    ...approval,
    schema: 'eyeguard.spec-approval-log/1',
  })}\n`, 'utf8');
  return { approval, path: file, log: specLogPath(config), unchanged: false };
}

export async function evaluateSpec(config: Config): Promise<SpecRunResult | undefined> {
  if (!config.spec.enabled) return undefined;
  const comparison = await compareSpecApproval(config);
  const approval = comparison.approval;
  return {
    enabled: true,
    status: comparison.status,
    ...(comparison.reason ? { reason: comparison.reason } : {}),
    rulesHash: comparison.snapshot.rulesHash,
    ...(approval ? { approvedHash: approval.rulesHash } : {}),
    baselineBinding: summarizeBaselineBindings(comparison.snapshot.baselines),
    changedSections: comparison.changedSections,
    ...(approval ? { approvedBy: approval.approvedBy, approvedAt: approval.approvedAt } : {}),
    ...(approval?.expiresAt ? { expiresAt: approval.expiresAt } : {}),
    artifact: specApprovalPath(config),
    boundary: SPEC_BOUNDARY,
  };
}

export async function specStatus(config: Config): Promise<{
  snapshot: SpecSnapshot;
  comparison: SpecComparison;
  approvalPath: string;
  keyPath: string;
  logPath: string;
  hasKey: boolean;
}> {
  const comparison = await compareSpecApproval(config);
  const signing = await signingKey(config, false);
  return {
    snapshot: comparison.snapshot,
    comparison,
    approvalPath: specApprovalPath(config),
    keyPath: specKeyPath(config),
    logPath: specLogPath(config),
    hasKey: Boolean(signing.key),
  };
}

export function specArtifactExists(config: Config): Promise<boolean> {
  return fileExists(specApprovalPath(config));
}
