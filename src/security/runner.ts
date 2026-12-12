import path from 'node:path';
import type {
  Config,
  SecurityFinding,
  SecurityRunResult,
  SecurityScannerResult,
} from '../types.js';
import { ensureDir, nowIso, writeJson } from '../util.js';
import { inventoryProject, scannerResult, type ScannerOutcome } from './common.js';
import { createSecurityRequestBudget, scanDast, scanFuzz } from './dynamic.js';
import { scanDynamicInContainer } from './dynamic-container.js';
import { runExternalScanners, type ExternalScanOutcome } from './external.js';
import {
  applySecurityExceptions,
  evaluateSecurityGate,
  loadSecurityExceptions,
  securitySeverityRank,
  summarizeSecurityFindings,
} from './model.js';
import { redactText } from './redact.js';
import { sandboxRuntimeAvailable } from './sandbox.js';
import { securityFindingsToSarif } from './sarif.js';
import { scanContainer, scanIac, scanSast, scanSecrets } from './static.js';
import {
  generateSbom,
  inventoryDependencies,
  scanDependencies,
  scanLicenses,
} from './supply-chain.js';

export interface SecurityReviewOptions {
  runDir: string;
  target?: string;
  onProgress?: (message: string) => void;
}

interface ExecutedScanner {
  result: SecurityScannerResult;
  findings: SecurityFinding[];
  data?: unknown;
}

export function disabledSecurityResult(config: Config): SecurityRunResult {
  const timestamp = nowIso();
  return {
    schemaVersion: 'eyeguard.security/1',
    status: 'disabled',
    mode: config.security.mode,
    startedAt: timestamp,
    finishedAt: timestamp,
    durationMs: 0,
    sandbox: { mode: config.security.sandbox.mode, available: false },
    scanners: [],
    findings: [],
    summary: {
      critical: 0, high: 0, medium: 0, low: 0, info: 0,
      open: 0, accepted: 0, falsePositive: 0, scannerErrors: 0, requiredMissing: 0,
    },
    verdictImpact: 'none',
    reasons: [],
    artifacts: { json: 'security.json', sarif: 'security.sarif' },
  };
}

export function failedSecurityResult(config: Config, error: string): SecurityRunResult {
  const timestamp = nowIso();
  const impact = config.security.mode === 'enforce' && config.security.failClosed ? 'blocked' : 'needs_review';
  return {
    ...disabledSecurityResult(config),
    status: 'error',
    verdictImpact: impact,
    reasons: [`安全审查内部错误：${redactText(error)}`],
    summary: {
      critical: 0, high: 0, medium: 0, low: 0, info: 0,
      open: 0, accepted: 0, falsePositive: 0, scannerErrors: 1, requiredMissing: 0,
    },
    scanners: [scannerResult('governance', false, Date.now(), [], { error })],
  };
}

export function mergeSecurityFindings(findings: SecurityFinding[]): SecurityFinding[] {
  const uniqueFindings = new Map<string, SecurityFinding>();
  const statusRank = { fixed: 0, false_positive: 1, accepted: 2, open: 3 };
  for (const item of findings) {
    const existing = uniqueFindings.get(item.fingerprint);
    if (!existing) {
      uniqueFindings.set(item.fingerprint, item);
      continue;
    }
    const primary = securitySeverityRank(item.severity) > securitySeverityRank(existing.severity) ? item : existing;
    const secondary = primary === item ? existing : item;
    uniqueFindings.set(item.fingerprint, {
      ...primary,
      status: statusRank[item.status] > statusRank[existing.status] ? item.status : existing.status,
      confidence: Math.max(item.confidence, existing.confidence),
      cwe: [...new Set([...(item.cwe ?? []), ...(existing.cwe ?? [])])].sort(),
      cve: [...new Set([...(item.cve ?? []), ...(existing.cve ?? [])])].sort(),
      firstSeenAt: [item.firstSeenAt, existing.firstSeenAt].filter((value): value is string => Boolean(value)).sort()[0],
      lastSeenAt: [item.lastSeenAt, existing.lastSeenAt].filter((value): value is string => Boolean(value)).sort().at(-1),
      evidence: primary.evidence ?? secondary.evidence,
      remediation: primary.remediation ?? secondary.remediation,
    });
  }
  return [...uniqueFindings.values()].sort((a, b) => {
    const severityOrder = { critical: 0, high: 1, medium: 2, low: 3, info: 4 };
    return severityOrder[a.severity] - severityOrder[b.severity]
      || a.scanner.localeCompare(b.scanner)
      || a.ruleId.localeCompare(b.ruleId)
      || (a.file ?? '').localeCompare(b.file ?? '');
  });
}

export async function runSecurityReview(
  config: Config,
  options: SecurityReviewOptions,
): Promise<SecurityRunResult> {
  try {
    return await executeSecurityReview(config, options);
  } catch (caught) {
    const result = failedSecurityResult(config, (caught as Error).message ?? String(caught));
    const runDir = path.resolve(options.runDir);
    await ensureDir(runDir);
    await writeJson(path.join(runDir, 'security.json'), result);
    await writeJson(path.join(runDir, 'security.sarif'), securityFindingsToSarif(result.findings));
    return result;
  }
}

async function executeSecurityReview(
  config: Config,
  options: SecurityReviewOptions,
): Promise<SecurityRunResult> {
  const started = Date.now();
  const startedAt = nowIso();
  const runDir = path.resolve(options.runDir);
  await ensureDir(path.join(runDir, 'security'));
  if (!config.security.enabled) {
    // disabled 结果也声明了 security.json / security.sarif；写出来才能让报告链接不指向不存在的文件。
    const result = disabledSecurityResult(config);
    await writeJson(path.join(runDir, 'security.json'), result);
    await writeJson(path.join(runDir, 'security.sarif'), securityFindingsToSarif([]));
    return result;
  }

  const required = new Set(config.security.requiredScanners);
  const scanners: SecurityScannerResult[] = [];
  const findings: SecurityFinding[] = [];
  let sbom: Record<string, unknown> | undefined;
  const runtime = sandboxRuntimeAvailable(config.security.sandbox);
  const dependencyDatabase = config.security.dependencyDatabase;
  const inventory = await inventoryProject(config.configDir);
  const inventoryError = inventory.errors.length > 0 || inventory.truncated
    ? `项目扫描不完整：${inventory.errors.slice(0, 3).join('；') || '达到文件/字节预算上限'}`
    : undefined;

  const execute = async (
    id: string,
    isRequired: boolean,
    action: () => Promise<ScannerOutcome> | ScannerOutcome,
    toolVersion?: string,
  ): Promise<ExecutedScanner> => {
    const scannerStarted = Date.now();
    options.onProgress?.(`安全扫描：${id}`);
    let outcome: ScannerOutcome = { findings: [] };
    let error: string | undefined;
    try {
      outcome = await action();
      error = outcome.error;
    } catch (caught) {
      error = (caught as Error).message ?? String(caught);
      outcome = { findings: (caught as Error & { findings?: SecurityFinding[] }).findings ?? [] };
    }
    const result = scannerResult(id, isRequired, scannerStarted, outcome.findings, {
      ...(error ?? inventoryError ? { error: error ?? inventoryError } : {}),
      reason: outcome.reason,
      toolVersion: toolVersion ?? (id === 'dependencies'
        ? (dependencyDatabase.mode === 'osv' ? `osv-live (${dependencyDatabase.endpoint})` : 'eyeguard-builtin')
        : id === 'sbom' || id === 'licenses' ? 'eyeguard-builtin' : undefined),
    });
    scanners.push(result);
    findings.push(...outcome.findings);
    return { result, findings: outcome.findings, data: outcome.data };
  };

  await execute('secrets', required.has('secrets'), () => scanSecrets(inventory));
  await execute('sast', required.has('sast'), () => scanSast(inventory));
  await execute('container', required.has('container'), () => scanContainer(inventory));
  await execute('iac', required.has('iac'), () => scanIac(inventory));

  const dependencyInventory = inventoryDependencies(config.project, inventory);
  await execute('dependencies', required.has('dependencies'), async () => {
    if (!dependencyInventory.supported) throw new Error(dependencyInventory.reason ?? '没有受支持的依赖清单');
    if (dependencyInventory.errors.length > 0) throw new Error(dependencyInventory.errors.join('；'));
    return await scanDependencies(dependencyInventory, dependencyDatabase);
  });
  await execute('sbom', required.has('sbom'), () => {
    if (!dependencyInventory.supported) throw new Error(dependencyInventory.reason ?? '无法生成完整 SBOM');
    if (dependencyInventory.errors.length > 0) throw new Error(dependencyInventory.errors.join('；'));
    sbom = generateSbom(config, dependencyInventory.dependencies);
    return { findings: [], reason: `CycloneDX SBOM 包含 ${dependencyInventory.dependencies.length} 个依赖条目。` };
  });
  await execute('licenses', required.has('licenses'), () => {
    if (!dependencyInventory.supported) throw new Error(dependencyInventory.reason ?? '没有可审查的许可证清单');
    if (dependencyInventory.errors.length > 0) throw new Error(dependencyInventory.errors.join('；'));
    return scanLicenses(config, inventory, dependencyInventory.dependencies);
  });

  const externalOutcomes: ExternalScanOutcome[] = [];
  try {
    externalOutcomes.push(...await runExternalScanners(config, {
      runDir,
      runtimeAvailable: runtime.available,
      runtimeReason: runtime.reason,
    }));
  } catch (caught) {
    // 调度层异常不能吞掉已完成的内置扫描结果，按 external 错误结果暴露真实原因
    scanners.push(scannerResult('external', required.has('external'), Date.now(), [], {
      error: `外部扫描器调度失败：${(caught as Error).message ?? String(caught)}`,
    }));
  }
  for (const outcome of externalOutcomes) {
    // 显式禁用/可选的扫描器即使处于 release 也不能被标记为必需，
    // 否则“禁用可选扫描器”会被误报成必需扫描缺失并阻断发布。
    scanners.push(scannerResult(`external:${outcome.scanner.name}`, outcome.scanner.required, Date.now() - outcome.durationMs, outcome.findings, {
      ...(outcome.error ? { error: outcome.error } : {}),
      ...(outcome.skipped ? { skipped: outcome.skipped } : {}),
      reason: outcome.reason,
      toolVersion: outcome.scanner.image,
    }));
    findings.push(...outcome.findings);
  }
  if (required.has('external') && externalOutcomes.length === 0 && !scanners.some((scanner) => scanner.id === 'external')) {
    scanners.push(scannerResult('external', true, Date.now(), [], { skipped: '未配置或未启用外部扫描器' }));
  }

  const target = options.target ?? (config.type === 'api' ? config.api.baseUrl ?? config.baseUrl : config.baseUrl);
  const budget = createSecurityRequestBudget();
  const containerDynamic = config.security.sandbox.mode !== 'host';
  const dynamicToolVersion = containerDynamic ? `dast-container (${config.security.sandbox.image})` : undefined;
  const requireHostDynamic = (): void => {
    if (!config.security.sandbox.allowHostExecution) {
      throw new Error('DAST 宿主机执行未显式授权（security.sandbox.allow_host_execution）；请配置 docker/podman 或显式允许');
    }
  };
  if (!config.security.dast.enabled) {
    scanners.push(scannerResult('dast', required.has('dast'), Date.now(), [], { skipped: 'DAST 未启用；动态测试需要显式授权' }));
  } else if (containerDynamic) {
    await execute('dast', required.has('dast'), () => scanDynamicInContainer(config, target, 'dast', budget, {
      runDir,
      runtimeAvailable: runtime.available,
      runtimeReason: runtime.reason,
    }), dynamicToolVersion);
  } else {
    await execute('dast', required.has('dast'), () => {
      requireHostDynamic();
      return scanDast(config, target, budget);
    });
  }
  if (!config.security.dast.fuzz.enabled) {
    scanners.push(scannerResult('fuzz', required.has('fuzz'), Date.now(), [], { skipped: '有界模糊测试未启用' }));
  } else if (containerDynamic) {
    await execute('fuzz', required.has('fuzz'), () => scanDynamicInContainer(config, target, 'fuzz', budget, {
      runDir,
      runtimeAvailable: runtime.available,
      runtimeReason: runtime.reason,
    }), dynamicToolVersion);
  } else {
    await execute('fuzz', required.has('fuzz'), () => {
      requireHostDynamic();
      return scanFuzz(config, target, budget);
    });
  }

  let exceptionsError: string | undefined;
  let activeFindings = findings;
  try {
    const exceptions = await loadSecurityExceptions(config, config.configDir);
    activeFindings = applySecurityExceptions(findings, exceptions);
  } catch (error) {
    exceptionsError = (error as Error).message;
    scanners.push(scannerResult('governance', false, Date.now(), [], { error: exceptionsError }));
  }
  const finalFindings = mergeSecurityFindings(activeFindings);
  const summary = summarizeSecurityFindings(finalFindings, scanners);
  const gate = evaluateSecurityGate(config.security, scanners, finalFindings);
  if (exceptionsError) gate.reasons.push(`安全例外治理失败：${exceptionsError}`);
  const finishedAt = nowIso();
  const result: SecurityRunResult = {
    schemaVersion: 'eyeguard.security/1',
    status: summary.scannerErrors > 0 ? 'error' : 'checked',
    mode: config.security.mode,
    startedAt,
    finishedAt,
    durationMs: Date.now() - started,
    target: redactText(target),
    sandbox: {
      mode: config.security.sandbox.mode,
      available: runtime.available,
      ...(runtime.reason ? { reason: redactText(runtime.reason) } : {}),
    },
    scanners,
    findings: finalFindings,
    summary,
    verdictImpact: gate.verdictImpact,
    reasons: gate.reasons,
    artifacts: {
      json: 'security.json',
      sarif: 'security.sarif',
      ...(sbom ? { sbom: 'sbom.json' } : {}),
    },
  };

  await writeJson(path.join(runDir, 'security.json'), result);
  await writeJson(path.join(runDir, 'security.sarif'), securityFindingsToSarif(finalFindings));
  if (sbom) await writeJson(path.join(runDir, 'sbom.json'), sbom);
  return result;
}
