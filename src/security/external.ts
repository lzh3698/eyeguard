import path from 'node:path';
import type { Config, ExternalSecurityScannerConfig, SecurityFinding } from '../types.js';
import { ensureDir, safeSegment, truncate, writeJson } from '../util.js';
import { finding, severityFromText } from './common.js';
import { redactObject, redactText } from './redact.js';
import { runSandboxCommand } from './sandbox.js';

export interface ExternalScanOutcome {
  scanner: ExternalSecurityScannerConfig;
  findings: SecurityFinding[];
  durationMs: number;
  error?: string;
  reason?: string;
}

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function number(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function cvssVectorScore(value: string): number | undefined {
  const vector = value.trim();
  const match = vector.match(/^CVSS:(2\.0|3\.0|3\.1)\/(.+)$/i);
  if (!match?.[1] || !match[2]) return undefined;
  const metrics = new Map(match[2].split('/').map((part) => {
    const [key, metric] = part.split(':');
    return [key?.toUpperCase(), metric?.toUpperCase()];
  }));
  const pick = (key: string, values: Record<string, number>): number | undefined => values[metrics.get(key) ?? ''];
  const version = match[1];
  const impactMetrics = [pick('C', { H: 0.56, L: 0.22, N: 0 }), pick('I', { H: 0.56, L: 0.22, N: 0 }), pick('A', { H: 0.56, L: 0.22, N: 0 })];
  const exploitability = [pick('AV', { N: 0.85, A: 0.62, L: 0.55, P: 0.2 }), pick('AC', { L: 0.77, H: 0.44 }), pick('PR', { N: 0.85, L: 0.62 }), pick('UI', { N: 0.85, R: 0.62 })];
  if (version === '2.0') {
    const v2Impact = [pick('C', { H: 0.66, L: 0.275, N: 0 }), pick('I', { H: 0.66, L: 0.275, N: 0 }), pick('A', { H: 0.66, L: 0.275, N: 0 })];
    const v2Exploit = [pick('AV', { L: 0.395, A: 0.646, N: 1 }), pick('AC', { H: 0.35, M: 0.61, L: 0.71 }), pick('Au', { M: 0.45, S: 0.56, N: 0.704 })];
    if (v2Impact.some((item) => item === undefined) || v2Exploit.some((item) => item === undefined)) return undefined;
    const impact = 10.41 * (1 - (1 - v2Impact[0]!) * (1 - v2Impact[1]!) * (1 - v2Impact[2]!));
    const exploit = 20 * v2Exploit[0]! * v2Exploit[1]! * v2Exploit[2]!;
    return Math.round(((0.6 * impact) + (0.4 * exploit) - 1.5) * (impact === 0 ? -1.04 : 1.8)) / 10;
  }
  if (impactMetrics.some((item) => item === undefined) || exploitability.some((item) => item === undefined)) return undefined;
  const scopeChanged = metrics.get('S') === 'C';
  if (metrics.get('S') !== 'U' && !scopeChanged) return undefined;
  if (scopeChanged) {
    const privileged = pick('PR', { L: 0.68, H: 0.27, N: 0.85 });
    if (privileged === undefined) return undefined;
    exploitability[2] = privileged;
  }
  const impactBase = 1 - (1 - impactMetrics[0]!) * (1 - impactMetrics[1]!) * (1 - impactMetrics[2]!);
  const impact = scopeChanged
    ? 7.52 * (impactBase - 0.029) - 3.25 * (impactBase - 0.02) ** 15
    : 6.42 * impactBase;
  if (impact <= 0) return 0;
  const base = impact + 8.22 * exploitability[0]! * exploitability[1]! * exploitability[2]! * exploitability[3]!;
  return Math.ceil(Math.min(scopeChanged ? 1.08 * base : base, 10) * 10) / 10;
}

function parseCvssScore(value: unknown): number | undefined {
  if (typeof value === 'number') return Number.isFinite(value) && value >= 0 && value <= 10 ? value : undefined;
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (/^CVSS:/i.test(trimmed)) return cvssVectorScore(trimmed);
  const numeric = Number(trimmed);
  return trimmed !== '' && Number.isFinite(numeric) && numeric >= 0 && numeric <= 10 ? numeric : undefined;
}

function array(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function parseJson(content: string): unknown {
  return JSON.parse(content) as unknown;
}

function tags(...values: unknown[]): { cwe: string[]; cve: string[] } {
  const joined = values.filter((value): value is string => typeof value === 'string').join(' ');
  return {
    cwe: [...new Set(joined.match(/CWE-\d+/gi)?.map((item) => item.toUpperCase()) ?? [])],
    cve: [...new Set(joined.match(/CVE-\d{4}-\d+/gi)?.map((item) => item.toUpperCase()) ?? [])],
  };
}

function normalizedFile(value: unknown): string | undefined {
  const file = text(value);
  if (!file) return undefined;
  return file.replace(/^file:\/\/\//i, '').replace(/^\.\//, '').slice(0, 1000);
}

function parseSarif(value: unknown): SecurityFinding[] {
  if (!object(value) || !Array.isArray(value.runs)) throw new Error('SARIF 缺少 runs 数组');
  const findings: SecurityFinding[] = [];
  let count = 0;
  for (const run of value.runs) {
    if (!object(run) || !Array.isArray(run.results)) continue;
    const driver = object(run.tool) && object(run.tool.driver) ? run.tool.driver : {};
    const rules = new Map<string, Record<string, unknown>>();
    for (const rule of array(driver.rules)) {
      if (object(rule) && typeof rule.id === 'string') rules.set(rule.id, rule);
    }
    for (const result of run.results) {
      if (!object(result) || count >= 5000) continue;
      count += 1;
      const ruleId = text(result.ruleId) ?? (object(result.rule) ? text(result.rule.id) : undefined) ?? 'external.sarif.rule';
      const rule = rules.get(ruleId) ?? {};
      const message = object(result.message) ? text(result.message.text) ?? text(result.message.markdown) : undefined;
      const location = array(result.locations)[0];
      const physical = object(location) && object(location.physicalLocation) ? location.physicalLocation : {};
      const artifact = object(physical.artifactLocation) ? physical.artifactLocation : {};
      const region = object(physical.region) ? physical.region : {};
      const taxonomy = object(rule.properties) ? array(rule.properties.tags) : [];
      const properties = object(rule.properties) ? rule.properties : {};
      const identified = tags(...taxonomy, ...array(properties.cwe), ...array(properties.cve), ruleId);
      findings.push(finding({
        scanner: 'external', ruleId: `sarif.${ruleId}`.slice(0, 300),
        title: truncate(message ?? `外部 SARIF 发现：${ruleId}`, 300),
        description: truncate(message ?? `扫描器 ${text(driver.name) ?? 'unknown'} 报告了 ${ruleId}。`, 2000),
        severity: severityFromText(text(result.level) ?? text(result.kind), 'medium'),
        confidence: number(result.rank) !== undefined ? Math.min(1, number(result.rank)!) : 0.8,
        ...identified,
        file: normalizedFile(artifact.uri), line: number(region.startLine),
        evidence: object(result.properties) ? text(result.properties.evidence) : undefined,
        remediation: object(rule.properties) ? text(rule.properties.remediation) : undefined,
      }));
    }
  }
  return findings;
}

function parseSemgrep(value: unknown): SecurityFinding[] {
  if (!object(value) || !Array.isArray(value.results)) throw new Error('Semgrep JSON 缺少 results 数组');
  const findings: SecurityFinding[] = [];
  for (const result of value.results.slice(0, 5000)) {
    if (!object(result)) continue;
    const extra = object(result.extra) ? result.extra : {};
    const metadata = object(extra.metadata) ? extra.metadata : {};
    const start = object(result.start) ? result.start : {};
    const identified = tags(...array(metadata.cwe), ...array(metadata.cve), text(extra.metavars));
    findings.push(finding({
      scanner: 'external', ruleId: `semgrep.${text(extra.check_id) ?? text(result.check_id) ?? 'rule'}`.slice(0, 300),
      title: truncate(text(extra.message) ?? 'Semgrep 安全发现', 300),
      description: truncate(text(extra.message) ?? 'Semgrep 报告了匹配代码模式。', 2000),
      severity: severityFromText(text(extra.severity), 'medium'), confidence: 0.8, ...identified,
      file: normalizedFile(result.path), line: number(start.line),
      evidence: text(extra.lines), remediation: text(metadata.remediation),
    }));
  }
  return findings;
}

function parseTrivy(value: unknown): SecurityFinding[] {
  if (!object(value) || !Array.isArray(value.Results)) throw new Error('Trivy JSON 缺少 Results 数组');
  const findings: SecurityFinding[] = [];
  for (const entry of value.Results.slice(0, 5000)) {
    if (!object(entry)) continue;
    const target = text(entry.Target);
    for (const kind of ['Vulnerabilities', 'Misconfigurations', 'Secrets']) {
      for (const item of array(entry[kind]).slice(0, 5000 - findings.length)) {
        if (!object(item)) continue;
        const id = text(item.VulnerabilityID) ?? text(item.ID) ?? text(item.RuleID) ?? `trivy.${kind.toLowerCase()}`;
        const fixed = text(item.FixedVersion);
        const primaryUrl = text(item.PrimaryURL) ?? text(item.References);
        const title = text(item.Title) ?? text(item.Description) ?? `Trivy ${kind} 发现`;
        const description = text(item.Description) ?? title;
        const location = object(item.CauseMetadata) && object(item.CauseMetadata.Resource) ? item.CauseMetadata.Resource : {};
        const start = object(location.start) ? location.start : {};
        const pkgPath = text(item.PkgPath) ?? target;
        const identified = tags(...array(item.CweIDs), id);
        findings.push(finding({
          scanner: 'external', ruleId: `trivy.${id}`.slice(0, 300), title: truncate(title, 300),
          description: truncate(description, 2000), severity: severityFromText(text(item.Severity), 'medium'),
          confidence: kind === 'Secrets' ? 0.95 : 0.85, ...identified,
          file: normalizedFile(pkgPath), line: number(start.line) ?? number(item.StartLine),
          evidence: kind === 'Secrets' ? '<已脱敏：外部密钥扫描匹配>' : text(item.Match),
          remediation: fixed ? `升级到 ${fixed}。${text(item.Resolution) ?? ''}` : text(item.Resolution) ?? primaryUrl,
        }));
      }
    }
  }
  return findings;
}

function parseOsv(value: unknown): SecurityFinding[] {
  if (!object(value) || !Array.isArray(value.results)) throw new Error('OSV JSON 缺少 results 数组');
  const findings: SecurityFinding[] = [];
  for (const result of value.results.slice(0, 5000)) {
    if (!object(result)) continue;
    const pkg = object(result.package) ? result.package : {};
    for (const vuln of array(result.vulns).slice(0, 5000 - findings.length)) {
      if (!object(vuln)) continue;
      const id = text(vuln.id) ?? 'osv.unknown';
      const database = object(vuln.database_specific) ? vuln.database_specific : {};
      const severityValue = text(database.severity) ?? text(vuln.severity);
      const cvssScore = array(vuln.severity).map((item) => object(item) ? parseCvssScore(item.score) : undefined).find((item) => item !== undefined)
        ?? parseCvssScore(severityValue);
      const severity = severityValue && !/^CVSS:/i.test(severityValue)
        ? severityFromText(severityValue)
        : cvssScore !== undefined
          ? cvssScore >= 9 ? 'critical' : cvssScore >= 7 ? 'high' : cvssScore >= 4 ? 'medium' : cvssScore > 0 ? 'low' : 'info'
          : 'medium';
      const fixedVersions: string[] = [];
      for (const affected of array(vuln.affected)) {
        if (!object(affected)) continue;
        for (const range of array(affected.ranges)) {
          if (!object(range)) continue;
          for (const event of array(range.events)) {
            if (object(event) && typeof event.fixed === 'string') fixedVersions.push(event.fixed);
          }
        }
      }
      const aliases = array(vuln.aliases).filter((item): item is string => typeof item === 'string');
      const identified = tags(...aliases, id, ...array(database.cwe));
      findings.push(finding({
        scanner: 'external', ruleId: `osv.${id}`.slice(0, 300),
        title: truncate(text(vuln.summary) ?? `OSV 漏洞 ${id}`, 300),
        description: truncate(text(vuln.details) ?? text(vuln.summary) ?? `${text(pkg.name) ?? '依赖'} 存在已知漏洞。`, 2000),
        severity, confidence: 0.9, ...identified,
        evidence: `${text(pkg.ecosystem) ?? ''} ${text(pkg.name) ?? ''}@${text(pkg.version) ?? ''}`.trim(),
        remediation: fixedVersions.length > 0 ? `升级到 ${[...new Set(fixedVersions)].join(' / ')} 或更高版本。` : text(database.remediation),
      }));
    }
  }
  return findings;
}

function parseGitleaks(value: unknown): SecurityFinding[] {
  const entries = Array.isArray(value) ? value : object(value) && Array.isArray(value.findings) ? value.findings : undefined;
  if (!entries) throw new Error('Gitleaks 输出不是发现数组');
  return entries.slice(0, 5000).flatMap((item) => {
    if (!object(item)) return [];
    const ruleId = text(item.RuleID) ?? text(item.RuleId) ?? 'gitleaks.rule';
    return [finding({
      scanner: 'external', ruleId: `gitleaks.${ruleId}`.slice(0, 300),
      title: `Gitleaks 密钥发现：${text(item.Description) ?? ruleId}`,
      description: '外部密钥扫描器在项目文件中发现了疑似凭据。', severity: 'high', confidence: 0.95,
      cwe: ['CWE-798'], file: normalizedFile(item.File), line: number(item.StartLine),
      evidence: '<已脱敏：外部密钥扫描匹配>', remediation: '轮换凭据、移除源码并清理版本历史。',
    })];
  });
}

function parseText(content: string): SecurityFinding[] {
  const findings: SecurityFinding[] = [];
  for (const line of content.split(/\r?\n/).slice(0, 5000)) {
    const value = line.trim();
    if (!value) continue;
    const match = value.match(/^(.+?):(\d+)(?::\d+)?:\s*(?:(critical|high|medium|low|info)\s*[:\-]\s*)?(.+)$/i);
    if (!match?.[1] || !match[2] || !match[4]) {
      findings.push(finding({
        scanner: 'external', ruleId: 'external.text.unparsed', title: '外部扫描器文本发现',
        description: truncate(value, 1000), severity: 'info', confidence: 0.5,
        evidence: '<需人工复核外部扫描输出>',
      }));
      continue;
    }
    findings.push(finding({
      scanner: 'external', ruleId: `text.${truncate(match[4], 120)}`, title: truncate(match[4], 300),
      description: truncate(match[4], 2000), severity: severityFromText(match[3], 'medium'),
      confidence: 0.6, file: normalizedFile(match[1]), line: Number(match[2]), evidence: '<文本规则匹配>',
    }));
  }
  return findings;
}

export function parseExternalReport(format: ExternalSecurityScannerConfig['format'], content: string): SecurityFinding[] {
  switch (format) {
    case 'sarif': return parseSarif(parseJson(content));
    case 'semgrep': return parseSemgrep(parseJson(content));
    case 'trivy': return parseTrivy(parseJson(content));
    case 'osv': return parseOsv(parseJson(content));
    case 'gitleaks': return parseGitleaks(parseJson(content));
    case 'text': return parseText(content);
  }
}

export function isExternalExitAcceptable(code: number | null, stdout: string): boolean {
  return code === 0 || (code === 1 && stdout.trim().length > 0);
}

export async function runExternalScanners(
  config: Config,
  options: { runDir: string; runtimeAvailable: boolean; runtimeReason?: string },
): Promise<ExternalScanOutcome[]> {
  const outcomes: ExternalScanOutcome[] = [];
  for (const scanner of config.security.externalScanners) {
    if (!scanner.enabled) {
      if (!scanner.required) continue;
      const startedAt = Date.now();
      const artifactDir = path.join(options.runDir, 'security', 'external');
      await ensureDir(artifactDir);
      const error = `必需外部扫描器 ${scanner.name} 已禁用`;
      await writeJson(path.join(artifactDir, `${safeSegment(scanner.name)}.json`), redactObject({ scanner: scanner.name, error, duration_ms: 0 }));
      outcomes.push({ scanner, findings: [], durationMs: 0, error });
      continue;
    }
    const startedAt = Date.now();
    const artifactDir = path.join(options.runDir, 'security', 'external');
    await ensureDir(artifactDir);
    const scannerName = safeSegment(scanner.name);
    const artifact = path.join(artifactDir, `${scannerName}.json`);
    if (!options.runtimeAvailable) {
      const error = `外部扫描器 ${scanner.name} 无法在沙箱运行：${options.runtimeReason ?? '运行时不可用'}`;
      await writeJson(artifact, redactObject({ scanner: scanner.name, error, duration_ms: Date.now() - startedAt }));
      outcomes.push({ scanner, findings: [], durationMs: Date.now() - startedAt, error });
      continue;
    }
    const execution = await runSandboxCommand(config, scanner.command, {
      cwd: config.configDir,
      outputDir: path.join(artifactDir, `${scannerName}-output`),
      network: scanner.network,
      image: scanner.image,
      timeoutMs: scanner.timeoutMs,
      maxOutputBytes: 4 * 1024 * 1024,
    }).catch((error: Error) => ({
      code: null, signal: null, stdout: '', stderr: '', timedOut: false, error: error.message,
    }));
    let findings: SecurityFinding[] = [];
    let error: string | undefined;
    let reason: string | undefined;
    const acceptableCode = isExternalExitAcceptable(execution.code, execution.stdout);
    if (execution.error) error = execution.error;
    else if (execution.timedOut) error = `外部扫描器 ${scanner.name} 超时`;
    else if (!acceptableCode) error = `外部扫描器 ${scanner.name} 退出码 ${execution.code ?? 'null'}`;
    else {
      try {
        findings = parseExternalReport(scanner.format, execution.stdout);
        reason = `${scanner.format} 报告已解析；发现 ${findings.length} 项。`;
      } catch (parseError) {
        error = `外部扫描器 ${scanner.name} 输出无法解析：${(parseError as Error).message}`;
      }
    }
    await writeJson(artifact, redactObject({
      scanner: scanner.name,
      format: scanner.format,
      image: scanner.image,
      exit_code: execution.code,
      signal: execution.signal,
      timed_out: execution.timedOut,
      duration_ms: Date.now() - startedAt,
      finding_count: findings.length,
      error: error ?? null,
      stdout: truncate(execution.stdout, 100 * 1024),
      stderr: truncate(execution.stderr, 20 * 1024),
      findings,
    }));
    outcomes.push({ scanner, findings, durationMs: Date.now() - startedAt, ...(error ? { error } : {}), ...(reason ? { reason } : {}) });
  }
  return outcomes;
}
