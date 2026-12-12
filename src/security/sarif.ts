import type { SecurityFinding, SecuritySeverity } from '../types.js';

const LEVEL: Record<SecuritySeverity, 'error' | 'warning' | 'note' | 'none'> = {
  critical: 'error',
  high: 'error',
  medium: 'warning',
  low: 'note',
  info: 'none',
};

export function securityFindingsToSarif(findings: SecurityFinding[]): Record<string, unknown> {
  const rules = new Map<string, Record<string, unknown>>();
  const results = findings.map((finding) => {
    const ruleId = `${finding.scanner}:${finding.ruleId}`;
    if (!rules.has(ruleId)) {
      rules.set(ruleId, {
        id: ruleId,
        name: finding.ruleId,
        shortDescription: { text: finding.title },
        fullDescription: { text: finding.description },
        help: { text: finding.remediation ?? '按安全基线修复并重新扫描。' },
        properties: {
          tags: finding.cwe ?? [],
          cwe: finding.cwe ?? [],
          cve: finding.cve ?? [],
          severity: finding.severity,
        },
      });
    }
    const region = Number.isSafeInteger(finding.line) && (finding.line ?? 0) >= 1
      ? { region: { startLine: finding.line } }
      : {};
    const location = finding.file
      ? {
          locations: [{
            physicalLocation: {
              // SARIF 要求合法 URI 引用：逐段编码，避免空格、#、?、% 被解释成片段/查询。
              artifactLocation: { uri: finding.file.replace(/\\/g, '/').split('/').map((segment) => encodeURIComponent(segment)).join('/') },
              ...region,
            },
          }],
        }
      : {};
    return {
      ruleId,
      level: LEVEL[finding.severity],
      message: { text: finding.description },
      ...location,
      partialFingerprints: {
        eyeguardFingerprint: finding.fingerprint,
      },
      properties: {
        severity: finding.severity,
        confidence: finding.confidence,
        status: finding.status,
        fingerprint: finding.fingerprint,
        url: finding.url,
        method: finding.method,
        package: finding.package,
        evidence: finding.evidence,
      },
    };
  });
  return {
    version: '2.1.0',
    $schema: 'https://json.schemastore.org/sarif-2.1.0.json',
    runs: [
      {
        tool: {
          driver: {
            name: 'EyeGuard Security',
            version: '1',
            rules: [...rules.values()],
          },
        },
        invocations: [
          {
            executionSuccessful: true,
            toolExecutionNotifications: [],
          },
        ],
        results,
      },
    ],
  };
}
