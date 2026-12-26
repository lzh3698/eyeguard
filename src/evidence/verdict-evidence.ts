// E-401 证据携带结论（Proof-carrying verdict）：
// 运行结束时为结果与全部原始证据文件生成 SHA-256 清单，并为每个 pass 检查绑定规则版本、证据哈希、
// 工具版本、环境指纹、时间与复现命令；独立 verifier 只读取运行目录即可离线复核，缺失/篡改/绑定不一致一律 needs_review。
import { createHash } from 'node:crypto';
import { readdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { CheckResult, Config, RunResult, SceneResult } from '../types.js';
import { VERSION } from '../version.js';

export const EVIDENCE_BUNDLE_BOUNDARY = '证据包只覆盖运行目录内生成时刻的全部文件与 pass 检查绑定；它证明证据在生成后未被删除或修改、规则/环境/工具版本与运行结果一致，不证明结论本身业务正确，也不替代重新运行或人工判断。';
export const EVIDENCE_VERIFY_BOUNDARY = '独立 verifier 仅基于运行目录内的 evidence.json 与原始证据文件离线复核；任何证据文件缺失、哈希/大小不一致、规则或环境指纹不匹配、pass 检查缺少绑定，均降级为 needs_review，不静默通过。';

export interface EvidenceFileEntry {
  path: string;
  sha256: string;
  size: number;
  role: string;
}

export interface EvidenceCheckBinding {
  scene: string;
  checkId: string;
  type: CheckResult['type'];
  kind: CheckResult['kind'];
  description: string;
  status: 'pass';
  ruleVersion: string;
  evidenceHash: string;
  toolVersion: string;
  environmentFingerprint: string;
  recordedAt: string;
  reproCommand: string;
}

export interface EvidenceBundle {
  schema: 'eyeguard.evidence/1';
  runId: string;
  project: string;
  verdict: RunResult['verdict'];
  createdAt: string;
  toolVersion: string;
  rulesVersion: string;
  environmentFingerprint: string;
  reproCommand: string;
  capturedAt: string;
  files: EvidenceFileEntry[];
  checks: EvidenceCheckBinding[];
  boundary: string;
}

export interface EvidenceIssue {
  code:
    | 'missing_bundle'
    | 'invalid_bundle'
    | 'missing_result'
    | 'missing_file'
    | 'tampered_file'
    | 'missing_manifest_entry'
    | 'missing_binding'
    | 'binding_mismatch'
    | 'environment_mismatch'
    | 'rule_version_mismatch'
    | 'tool_version_mismatch';
  detail: string;
  path?: string;
  scene?: string;
  checkId?: string;
}

export interface EvidenceVerificationReport {
  schema: 'eyeguard.evidence-verification/1';
  runId?: string;
  passed: boolean;
  status: 'passed' | 'needs_review';
  verdictImpact: 'none' | 'needs_review';
  checkedFiles: number;
  checkedChecks: number;
  issues: EvidenceIssue[];
  boundary: string;
}

function canonicalValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((item) => canonicalValue(item));
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .filter(([, item]) => item !== undefined)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, item]) => [key, canonicalValue(item)]),
    );
  }
  return value;
}

export function stableStringify(value: unknown): string {
  return JSON.stringify(canonicalValue(value));
}

export function sha256Hex(input: string | Buffer): string {
  return createHash('sha256').update(input).digest('hex');
}

export function environmentFingerprint(environment: RunResult['environment']): string {
  return sha256Hex(stableStringify(environment));
}

export function ruleVersionForCheck(check: CheckResult): string {
  return sha256Hex(stableStringify({
    id: check.id,
    source: check.source,
    type: check.type,
    kind: check.kind,
    description: check.description,
    expr: check.expr ?? null,
  }));
}

export function checkEvidenceHash(scene: string, check: CheckResult): string {
  return sha256Hex(stableStringify({
    scene,
    id: check.id,
    source: check.source,
    type: check.type,
    kind: check.kind,
    description: check.description,
    status: check.status,
    detail: check.detail ?? null,
    expr: check.expr ?? null,
    evaluated: check.evaluated ?? null,
    issues: check.issues ?? null,
  }));
}

function sceneChecks(result: Pick<RunResult, 'scenes' | 'joint'>): Array<{ scene: string; check: CheckResult }> {
  const entries: Array<{ scene: string; check: CheckResult }> = [];
  for (const scene of result.scenes as SceneResult[]) {
    for (const check of scene.checks ?? []) entries.push({ scene: scene.name, check });
  }
  for (const scenario of result.joint?.scenarios ?? []) {
    for (const check of scenario.checks ?? []) entries.push({ scene: `joint:${scenario.name}`, check });
  }
  return entries;
}

export function computeRulesVersion(result: Pick<RunResult, 'scenes' | 'joint'>): string {
  const versions = [...new Set(sceneChecks(result).map((entry) => ruleVersionForCheck(entry.check)))].sort();
  return sha256Hex(stableStringify(versions));
}

function reproCommandFor(config: Config, scene: string): string {
  const configPath = path.relative(config.configDir, config.configPath).replace(/\\/g, '/') || 'eyeguard.yaml';
  return `eyeguard run ${scene} --config ${configPath}`;
}

function roleForFile(rel: string): string {
  const base = path.posix.basename(rel);
  if (base === 'result.json') return 'result';
  if (base === 'report.md' || base === 'report.html') return 'report';
  if (base === 'review.json' || base === 'coverage.json' || base === 'risk.json') return 'result-detail';
  if (base === 'config.snapshot.yaml') return 'config-snapshot';
  if (rel.includes('/')) return 'artifact';
  return 'artifact-json';
}

async function listFilesRecursive(dir: string, prefix = ''): Promise<string[]> {
  const entries = await readdir(path.join(dir, prefix), { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) files.push(...await listFilesRecursive(dir, rel));
    else if (entry.isFile() && rel !== 'evidence.json' && rel !== 'evidence-verification.json') files.push(rel);
  }
  return files.sort();
}

function isInside(root: string, target: string): boolean {
  const rel = path.relative(path.resolve(root), path.resolve(target));
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

/** 生成并落盘 evidence.json（应在报告与全部运行产物写入之后调用）。 */
export async function writeEvidenceBundle(input: {
  runDir: string;
  result: RunResult;
  config: Config;
}): Promise<EvidenceBundle> {
  const { runDir, result, config } = input;
  const capturedAt = new Date().toISOString();
  const toolVersion = VERSION;
  const envFingerprint = environmentFingerprint(result.environment);
  const files: EvidenceFileEntry[] = [];
  for (const rel of await listFilesRecursive(runDir)) {
    const absolute = path.join(runDir, rel);
    const content = await readFile(absolute);
    files.push({
      path: rel,
      sha256: sha256Hex(content),
      size: content.length,
      role: roleForFile(rel),
    });
  }
  const checks: EvidenceCheckBinding[] = sceneChecks(result)
    .filter((entry) => entry.check.status === 'pass')
    .map((entry) => ({
      scene: entry.scene,
      checkId: entry.check.id,
      type: entry.check.type,
      kind: entry.check.kind,
      description: entry.check.description,
      status: 'pass' as const,
      ruleVersion: ruleVersionForCheck(entry.check),
      evidenceHash: checkEvidenceHash(entry.scene, entry.check),
      toolVersion,
      environmentFingerprint: envFingerprint,
      recordedAt: capturedAt,
      reproCommand: reproCommandFor(config, entry.scene),
    }));
  const bundle: EvidenceBundle = {
    schema: 'eyeguard.evidence/1',
    runId: result.runId,
    project: result.project,
    verdict: result.verdict,
    createdAt: result.finishedAt ?? result.createdAt,
    toolVersion,
    rulesVersion: computeRulesVersion(result),
    environmentFingerprint: envFingerprint,
    reproCommand: `eyeguard run --config ${path.relative(config.configDir, config.configPath).replace(/\\/g, '/') || 'eyeguard.yaml'}`,
    capturedAt,
    files,
    checks,
    boundary: EVIDENCE_BUNDLE_BOUNDARY,
  };
  await writeFile(path.join(runDir, 'evidence.json'), `${JSON.stringify(bundle, null, 2)}\n`, 'utf8');
  return bundle;
}

function issueReport(issues: EvidenceIssue[], checkedFiles = 0, checkedChecks = 0, runId?: string): EvidenceVerificationReport {
  const passed = issues.length === 0;
  return {
    schema: 'eyeguard.evidence-verification/1',
    ...(runId ? { runId } : {}),
    passed,
    status: passed ? 'passed' : 'needs_review',
    verdictImpact: passed ? 'none' : 'needs_review',
    checkedFiles,
    checkedChecks,
    issues,
    boundary: EVIDENCE_VERIFY_BOUNDARY,
  };
}

function validBundleShape(value: unknown): value is EvidenceBundle {
  if (!value || typeof value !== 'object') return false;
  const bundle = value as Partial<EvidenceBundle>;
  return bundle.schema === 'eyeguard.evidence/1'
    && typeof bundle.runId === 'string'
    && typeof bundle.project === 'string'
    && typeof bundle.toolVersion === 'string'
    && typeof bundle.rulesVersion === 'string'
    && typeof bundle.environmentFingerprint === 'string'
    && typeof bundle.reproCommand === 'string'
    && typeof bundle.createdAt === 'string'
    && Array.isArray(bundle.files)
    && bundle.files.every((file) => file && typeof file === 'object'
      && typeof (file as EvidenceFileEntry).path === 'string'
      && typeof (file as EvidenceFileEntry).sha256 === 'string'
      && typeof (file as EvidenceFileEntry).size === 'number')
    && Array.isArray(bundle.checks)
    && bundle.checks.every((check) => check && typeof check === 'object'
      && typeof (check as EvidenceCheckBinding).scene === 'string'
      && typeof (check as EvidenceCheckBinding).checkId === 'string'
      && typeof (check as EvidenceCheckBinding).evidenceHash === 'string'
      && typeof (check as EvidenceCheckBinding).ruleVersion === 'string');
}

/** 独立离线复核：只读取运行目录，不信任 result.json 自报的结论。 */
export async function verifyEvidenceBundle(
  runDir: string,
  options: { expectedToolVersion?: string } = {},
): Promise<EvidenceVerificationReport> {
  let bundleRaw: string;
  try {
    bundleRaw = await readFile(path.join(runDir, 'evidence.json'), 'utf8');
  } catch {
    return issueReport([{ code: 'missing_bundle', detail: '缺少 evidence.json，无法复核证据完整性', path: 'evidence.json' }]);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(bundleRaw);
  } catch (error) {
    return issueReport([{ code: 'invalid_bundle', detail: `evidence.json 不是合法 JSON：${(error as Error).message}`, path: 'evidence.json' }]);
  }
  if (!validBundleShape(parsed)) {
    return issueReport([{ code: 'invalid_bundle', detail: 'evidence.json 结构不完整或 schema 不匹配', path: 'evidence.json' }]);
  }
  const bundle = parsed;
  const issues: EvidenceIssue[] = [];
  let checkedFiles = 0;
  for (const entry of bundle.files) {
    const absolute = path.resolve(runDir, entry.path);
    if (!isInside(runDir, absolute)) {
      issues.push({ code: 'invalid_bundle', detail: `证据清单包含越界路径：${entry.path}`, path: entry.path });
      continue;
    }
    try {
      const info = await stat(absolute);
      const content = await readFile(absolute);
      checkedFiles += 1;
      if (!info.isFile() || content.length !== entry.size || sha256Hex(content) !== entry.sha256) {
        issues.push({ code: 'tampered_file', detail: `证据文件内容/大小与清单不一致：${entry.path}`, path: entry.path });
      }
    } catch {
      issues.push({ code: 'missing_file', detail: `证据文件缺失：${entry.path}`, path: entry.path });
    }
  }
  if (!bundle.files.some((entry) => entry.path === 'result.json')) {
    issues.push({ code: 'missing_manifest_entry', detail: '证据清单未登记 result.json', path: 'result.json' });
  }
  let result: RunResult;
  try {
    result = JSON.parse(await readFile(path.join(runDir, 'result.json'), 'utf8')) as RunResult;
  } catch {
    issues.push({ code: 'missing_result', detail: '缺少或无法解析 result.json', path: 'result.json' });
    return issueReport(issues, checkedFiles, 0, bundle.runId);
  }
  if (bundle.runId !== result.runId || bundle.project !== result.project || bundle.verdict !== result.verdict) {
    issues.push({ code: 'binding_mismatch', detail: `证据包与 result.json 的运行身份/结论不一致（${bundle.runId}/${bundle.project}/${bundle.verdict} vs ${result.runId}/${result.project}/${result.verdict}）` });
  }
  if (bundle.environmentFingerprint !== environmentFingerprint(result.environment)) {
    issues.push({ code: 'environment_mismatch', detail: '环境指纹与 result.json#environment 不一致' });
  }
  if (bundle.rulesVersion !== computeRulesVersion(result)) {
    issues.push({ code: 'rule_version_mismatch', detail: '规则版本哈希与 result.json 中检查定义不一致' });
  }
  const expectedTool = options.expectedToolVersion ?? VERSION;
  if (bundle.toolVersion !== expectedTool) {
    issues.push({ code: 'tool_version_mismatch', detail: `证据包工具版本 ${bundle.toolVersion} 与当前 verifier ${expectedTool} 不一致` });
  }
  const expectedChecks = sceneChecks(result).filter((entry) => entry.check.status === 'pass');
  const expectedByKey = new Map<string, { scene: string; check: CheckResult }>();
  for (const entry of expectedChecks) expectedByKey.set(`${entry.scene}\u0000${entry.check.id}`, entry);
  const seen = new Set<string>();
  let checkedChecks = 0;
  for (const binding of bundle.checks) {
    const key = `${binding.scene}\u0000${binding.checkId}`;
    const expected = expectedByKey.get(key);
    if (!expected) {
      issues.push({ code: 'binding_mismatch', detail: `证据绑定指向非 pass 或不存在检查：${binding.scene}/${binding.checkId}`, scene: binding.scene, checkId: binding.checkId });
      continue;
    }
    if (seen.has(key)) {
      issues.push({ code: 'binding_mismatch', detail: `检查存在重复绑定：${binding.scene}/${binding.checkId}`, scene: binding.scene, checkId: binding.checkId });
      continue;
    }
    seen.add(key);
    checkedChecks += 1;
    if (binding.evidenceHash !== checkEvidenceHash(expected.scene, expected.check)) {
      issues.push({ code: 'binding_mismatch', detail: `检查证据哈希不匹配：${binding.scene}/${binding.checkId}`, scene: binding.scene, checkId: binding.checkId });
    }
    if (binding.ruleVersion !== ruleVersionForCheck(expected.check)) {
      issues.push({ code: 'rule_version_mismatch', detail: `检查规则版本不匹配：${binding.scene}/${binding.checkId}`, scene: binding.scene, checkId: binding.checkId });
    }
    if (binding.environmentFingerprint !== bundle.environmentFingerprint) {
      issues.push({ code: 'environment_mismatch', detail: `检查绑定环境指纹不匹配：${binding.scene}/${binding.checkId}`, scene: binding.scene, checkId: binding.checkId });
    }
    if (binding.toolVersion !== expectedTool) {
      issues.push({ code: 'tool_version_mismatch', detail: `检查绑定工具版本不匹配：${binding.scene}/${binding.checkId}`, scene: binding.scene, checkId: binding.checkId });
    }
    if (!binding.reproCommand || !Number.isFinite(Date.parse(binding.recordedAt)) || !binding.description) {
      issues.push({ code: 'binding_mismatch', detail: `检查绑定缺少复现命令/时间/描述：${binding.scene}/${binding.checkId}`, scene: binding.scene, checkId: binding.checkId });
    }
  }
  for (const [key, entry] of expectedByKey) {
    if (!seen.has(key)) {
      issues.push({ code: 'missing_binding', detail: `pass 检查缺少证据绑定：${entry.scene}/${entry.check.id}`, scene: entry.scene, checkId: entry.check.id });
    }
  }
  return issueReport(issues, checkedFiles, checkedChecks, result.runId);
}
