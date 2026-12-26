// E-202 配置 / IaC / 部署 / 迁移审查：确定性规则扫描 Kubernetes/部署清单、Dockerfile、Terraform、SQL 迁移与通用
// 超时/重试配置，标准化 finding 并脱敏密钥；材料性配置问题升级结论而非仅提示，坏输入失败闭合。
import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { LineCounter, parseAllDocuments } from 'yaml';

export const CONFIG_REVIEW_BOUNDARY = '配置审查仅对目标目录内可解析的 YAML/JSON/Dockerfile/Terraform/SQL 文本执行确定性规则；密钥只输出键名与脱敏占位，不进入报告；规则不替代人工安全架构评审，也不覆盖未识别的 IaC 方言或运行时实际生效配置。';

export type ConfigSeverity = 'critical' | 'high' | 'medium' | 'low';
export type ConfigVerdictImpact = 'none' | 'needs_review' | 'blocked';

export interface ConfigFinding {
  ruleId: string;
  category: 'secrets' | 'permissions' | 'resources' | 'health' | 'deployment' | 'migration' | 'timeouts' | 'supply-chain' | 'parse';
  severity: ConfigSeverity;
  material: boolean;
  verdictImpact: Exclude<ConfigVerdictImpact, 'none'> | 'none';
  file: string;
  line?: number;
  message: string;
  evidence: string;
  segment?: string;
}

export interface ConfigReviewReport {
  schema: 'eyeguard.config-review/1';
  target: string;
  scannedFiles: number;
  unsupportedFiles: string[];
  findings: ConfigFinding[];
  summary: Record<string, number>;
  counts: Record<ConfigSeverity, number>;
  passed: boolean;
  verdictImpact: ConfigVerdictImpact;
  notes: string[];
  boundary: string;
}

const IGNORE_DIRS = new Set(['node_modules', '.git', '.eyeguard', '.tmp', 'dist', 'build', 'coverage']);
const SECRET_KEY = /(?:password|passwd|pwd|secret|token|api[_-]?key|private[_-]?key|access[_-]?key|credential)/i;
const SECRET_PLACEHOLDER = /^(?:\$\{?[A-Za-z_][A-Za-z0-9_]*\}?|\$[A-Za-z_][A-Za-z0-9_]*|<[^>]+>|\{\{[^}]+\}\}|\[REDACTED\]|\*+|null|~|)$/;

function severityToImpact(severity: ConfigSeverity): Exclude<ConfigVerdictImpact, 'none'> | 'none' {
  if (severity === 'critical' || severity === 'high') return 'blocked';
  if (severity === 'medium') return 'needs_review';
  return 'none';
}

function redactedEvidence(key: string, value: string): string {
  return `${key}=[REDACTED len=${value.length}]`;
}

function isSecretLiteral(value: string): boolean {
  const trimmed = value.trim().replace(/^['"]|['"]$/g, '');
  if (trimmed.length < 4) return false;
  if (SECRET_PLACEHOLDER.test(trimmed)) return false;
  if (/^(?:changeme|example|dummy|test)$/i.test(trimmed)) return false;
  if (/^(?:process\.env|env\(|os\.environ|ENV\[)/i.test(trimmed)) return false;
  return true;
}

export function classifyConfigFile(rel: string): 'yaml' | 'json' | 'dockerfile' | 'terraform' | 'sql' | undefined {
  const base = path.posix.basename(rel);
  const lower = base.toLowerCase();
  if (lower === 'dockerfile' || lower.startsWith('dockerfile.') || lower.endsWith('.dockerfile')) return 'dockerfile';
  if (lower.endsWith('.yaml') || lower.endsWith('.yml')) return 'yaml';
  if (lower.endsWith('.json')) return 'json';
  if (lower.endsWith('.tf')) return 'terraform';
  if (lower.endsWith('.sql')) return 'sql';
  return undefined;
}

function strippedSqlLines(text: string): Array<{ index: number; code: string; raw: string }> {
  const lines = text.split(/\r?\n/);
  const result: Array<{ index: number; code: string; raw: string }> = [];
  let inBlock = false;
  for (let index = 0; index < lines.length; index += 1) {
    const raw = lines[index]!;
    let code = raw;
    if (inBlock) {
      const end = code.indexOf('*/');
      if (end < 0) { result.push({ index: index + 1, code: '', raw }); continue; }
      code = code.slice(end + 2);
      inBlock = false;
    }
    code = code.replace(/\/\*.*?\*\//g, '');
    const open = code.indexOf('/*');
    if (open >= 0) { code = code.slice(0, open); inBlock = true; }
    code = code.replace(/--.*$/, '');
    result.push({ index: index + 1, code, raw });
  }
  return result;
}

function scanLineRules(
  rel: string,
  kind: 'yaml' | 'json' | 'dockerfile' | 'terraform' | 'sql',
  text: string,
  push: (finding: Omit<ConfigFinding, 'verdictImpact' | 'material'>) => void,
): void {
  const lines = text.split(/\r?\n/);
  for (let index = 0; index < lines.length; index += 1) {
    const raw = lines[index]!;
    const line = index + 1;
    if (kind !== 'sql') {
      if (kind === 'json') {
        const jsonSecret = /^\s*"([^"]+)"\s*:\s*"([^"]+)"\s*,?\s*$/.exec(raw);
        if (jsonSecret && SECRET_KEY.test(jsonSecret[1]!) && isSecretLiteral(jsonSecret[2]!)) {
          push({
            ruleId: 'CFG-SECRET-LITERAL',
            category: 'secrets',
            severity: 'critical',
            file: rel,
            line,
            message: `疑似硬编码密钥字段：${jsonSecret[1]}（值已脱敏）`,
            evidence: redactedEvidence(jsonSecret[1]!, jsonSecret[2]!),
          });
          continue;
        }
      }
      if (kind !== 'yaml') {
        const generic = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_.-]*)\s*[:=]\s*(.+?)\s*$/.exec(raw);
        if (generic && SECRET_KEY.test(generic[1]!) && isSecretLiteral(generic[2]!)) {
          push({
            ruleId: 'CFG-SECRET-LITERAL',
            category: 'secrets',
            severity: 'critical',
            file: rel,
            line,
            message: `疑似硬编码密钥：${generic[1]}（值已脱敏）`,
            evidence: redactedEvidence(generic[1]!, generic[2]!),
          });
          continue;
        }
      }
      const credentialsUrl = /([a-z][a-z0-9+.-]*:\/\/[^/\s:@]+):([^/\s@]+)@/i.exec(raw);
      if (credentialsUrl) {
        push({
          ruleId: 'CFG-SECRET-LITERAL',
          category: 'secrets',
          severity: 'critical',
          file: rel,
          line,
          message: '连接串包含明文凭据（凭据已脱敏）',
          evidence: `${credentialsUrl[1]}:[REDACTED]@`,
        });
        continue;
      }
      const timeoutZero = /^\s*["']?([A-Za-z0-9_.-]*(?:timeout|deadline)[A-Za-z0-9_.-]*)["']?\s*[:=]\s*["']?(-?\d+(?:\.\d+)?)\s*(?:ms|s)?["']?\s*,?\s*$/i.exec(raw);
      if (timeoutZero && Number(timeoutZero[2]) <= 0) {
        push({
          ruleId: 'CFG-TIMEOUT-ZERO',
          category: 'timeouts',
          severity: 'high',
          file: rel,
          line,
          message: `超时配置 ${timeoutZero[1]} 未设置正值（${timeoutZero[2]}），可能导致无限等待`,
          evidence: raw.trim(),
        });
        continue;
      }
      const retryDisabled = /^\s*["']?([A-Za-z0-9_.-]*(?:retries|retry[_-]?attempts|max[_-]?retries|max[_-]?attempts)[A-Za-z0-9_.-]*)["']?\s*[:=]\s*["']?(0|false)["']?\s*,?\s*$/i.exec(raw);
      if (retryDisabled) {
        push({
          ruleId: 'CFG-RETRY-DISABLED',
          category: 'timeouts',
          severity: 'medium',
          file: rel,
          line,
          message: `重试配置 ${retryDisabled[1]} 被禁用（${retryDisabled[2]}），失败路径无重试`,
          evidence: raw.trim(),
        });
        continue;
      }
    }
    if (kind === 'dockerfile') {
      const from = /^\s*FROM\s+(\S+)(?:\s+AS\s+\S+)?\s*$/i.exec(raw);
      if (from) {
        const image = from[1]!;
        if (image !== 'scratch' && (!image.includes(':') || image.endsWith(':latest'))) {
          push({
            ruleId: 'CFG-DOCKER-LATEST',
            category: 'deployment',
            severity: 'medium',
            file: rel,
            line,
            message: `Dockerfile FROM 未固定版本：${image}`,
            evidence: raw.trim(),
          });
        }
      }
      const envSecret = /^\s*(?:ENV|ARG)\s+([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.+?)\s*$/.exec(raw);
      if (envSecret && SECRET_KEY.test(envSecret[1]!) && isSecretLiteral(envSecret[2]!)) {
        push({
          ruleId: 'CFG-SECRET-LITERAL',
          category: 'secrets',
          severity: 'critical',
          file: rel,
          line,
          message: `Dockerfile 中疑似硬编码密钥：${envSecret[1]}（值已脱敏）`,
          evidence: redactedEvidence(envSecret[1]!, envSecret[2]!),
        });
      }
      if (/^\s*ADD\s+https?:\/\//i.test(raw)) {
        push({
          ruleId: 'CFG-DOCKER-ADD-REMOTE',
          category: 'supply-chain',
          severity: 'medium',
          file: rel,
          line,
          message: 'Dockerfile 使用 ADD 拉取远程 URL，未校验内容完整性',
          evidence: 'ADD <remote-url>',
        });
      }
    }
    if (kind === 'terraform') {
      if (/(?:cidr_blocks|cidr_block|ipv6_cidr_blocks)[^\n]*0\.0\.0\.0\/0|0\.0\.0\.0\/0/.test(raw)) {
        push({
          ruleId: 'CFG-TF-PUBLIC-CIDR',
          category: 'permissions',
          severity: 'high',
          file: rel,
          line,
          message: 'Terraform 网络规则对 0.0.0.0/0 开放',
          evidence: raw.trim(),
        });
      }
      if (/(?:"Action"|"actions"|Action|actions)\s*[:=]\s*\[?\s*"\*"/.test(raw)) {
        push({
          ruleId: 'CFG-TF-WILDCARD-ACTION',
          category: 'permissions',
          severity: 'critical',
          file: rel,
          line,
          message: 'Terraform IAM 策略包含通配 Action "*"',
          evidence: raw.trim(),
        });
      }
    }
  }
  if (kind === 'dockerfile') {
    const userLines = lines.map((raw, i) => ({ raw, line: i + 1 })).filter((item) => /^\s*USER\s+\S+/i.test(item.raw));
    const last = userLines[userLines.length - 1];
    if (!last) {
      push({
        ruleId: 'CFG-DOCKER-ROOT',
        category: 'permissions',
        severity: 'high',
        file: rel,
        message: 'Dockerfile 未声明 USER，容器默认以 root 运行',
        evidence: '缺少 USER 指令',
      });
    } else if (/^\s*USER\s+(?:root|0)(?::\d+)?\s*$/i.test(last.raw)) {
      push({
        ruleId: 'CFG-DOCKER-ROOT',
        category: 'permissions',
        severity: 'high',
        file: rel,
        line: last.line,
        message: 'Dockerfile 最终 USER 为 root',
        evidence: last.raw.trim(),
      });
    }
  }
  if (kind === 'sql') {
    const rawLines = text.split(/\r?\n/);
    const hasRollback = /^\s*(?:--|#|\/\*)\s*(?:rollback|down|revert|回滚)\b/im.test(text);
    let destructive: { line: number; statement: string } | undefined;
    for (const entry of strippedSqlLines(text)) {
      const match = /\b(DROP\s+(?:TABLE|COLUMN|DATABASE|SCHEMA|INDEX)|TRUNCATE\s+(?:TABLE\s+)?[\w."`]+|DELETE\s+FROM\s+[\w."`]+\s*;)/i.exec(entry.code);
      if (match) {
        destructive = { line: entry.index, statement: match[0].replace(/\s+/g, ' ') };
        break;
      }
    }
    if (destructive) {
      push({
        ruleId: 'CFG-SQL-DESTRUCTIVE',
        category: 'migration',
        severity: 'high',
        file: rel,
        line: destructive.line,
        message: `迁移脚本包含破坏性 DDL/DML：${destructive.statement}`,
        evidence: destructive.statement,
      });
      if (!hasRollback && !rawLines.some((line) => /^\s*(?:--|#)\s*(?:rollback|down|revert|回滚)\b/i.test(line))) {
        push({
          ruleId: 'CFG-SQL-NO-ROLLBACK',
          category: 'migration',
          severity: 'medium',
          file: rel,
          line: destructive.line,
          message: '破坏性迁移未声明回滚路径（缺少 rollback/down/revert 标记）',
          evidence: '未找到回滚声明',
        });
      }
    }
  }
}

function collectWorkloadContainers(doc: Record<string, unknown>): Array<Record<string, unknown>> {
  const containers: Array<Record<string, unknown>> = [];
  const addSpec = (spec: unknown): void => {
    if (!spec || typeof spec !== 'object') return;
    const podSpec = spec as Record<string, unknown>;
    for (const key of ['containers', 'initContainers']) {
      const list = podSpec[key];
      if (Array.isArray(list)) for (const item of list) if (item && typeof item === 'object') containers.push(item as Record<string, unknown>);
    }
  };
  const spec = doc.spec as Record<string, unknown> | undefined;
  if (!spec || typeof spec !== 'object') return containers;
  addSpec(spec);
  const template = spec.template as Record<string, unknown> | undefined;
  if (template && typeof template === 'object') addSpec((template as Record<string, unknown>).spec);
  const jobTemplate = spec.jobTemplate as Record<string, unknown> | undefined;
  if (jobTemplate && typeof jobTemplate === 'object') {
    const jobSpec = (jobTemplate as Record<string, unknown>).spec as Record<string, unknown> | undefined;
    const tpl = jobSpec?.template as Record<string, unknown> | undefined;
    if (tpl && typeof tpl === 'object') addSpec(tpl.spec);
  }
  return containers;
}

function scanKubernetesDocument(
  rel: string,
  doc: Record<string, unknown>,
  line: number | undefined,
  push: (finding: Omit<ConfigFinding, 'verdictImpact' | 'material'>) => void,
): void {
  const kind = typeof doc.kind === 'string' ? doc.kind : '';
  const containers = collectWorkloadContainers(doc);
  const podSpec = (() => {
    const spec = doc.spec as Record<string, unknown> | undefined;
    if (!spec) return undefined;
    const template = spec.template as Record<string, unknown> | undefined;
    if (template?.spec && typeof template.spec === 'object') return template.spec as Record<string, unknown>;
    if (spec.containers) return spec;
    const jobSpec = (spec.jobTemplate as Record<string, unknown> | undefined)?.spec as Record<string, unknown> | undefined;
    return (jobSpec?.template as Record<string, unknown> | undefined)?.spec as Record<string, unknown> | undefined;
  })();
  const volumes = Array.isArray(podSpec?.volumes) ? podSpec.volumes as Array<Record<string, unknown>> : [];
  for (const volume of volumes) {
    if (volume && typeof volume === 'object' && 'hostPath' in volume) {
      push({
        ruleId: 'CFG-K8S-HOSTPATH',
        category: 'permissions',
        severity: 'high',
        file: rel,
        ...(line ? { line } : {}),
        message: `Kubernetes ${kind || '资源'} 使用 hostPath 卷，可能挂载宿主机敏感路径`,
        evidence: 'volume.hostPath',
        ...(kind ? { segment: `${kind}/${String((doc.metadata as { name?: string } | undefined)?.name || 'unnamed')}` } : {}),
      });
    }
  }
  if (podSpec?.hostNetwork === true || podSpec?.hostPID === true || podSpec?.hostIPC === true) {
    push({
      ruleId: 'CFG-K8S-HOST-NAMESPACE',
      category: 'permissions',
      severity: 'high',
      file: rel,
      ...(line ? { line } : {}),
      message: 'Pod 使用宿主机命名空间（hostNetwork/hostPID/hostIPC）',
      evidence: 'hostNetwork/hostPID/hostIPC=true',
    });
  }
  for (const container of containers) {
    const name = typeof container.name === 'string' ? container.name : 'container';
    const image = typeof container.image === 'string' ? container.image : '';
    if (image && (!image.includes(':') || image.endsWith(':latest'))) {
      push({
        ruleId: 'CFG-K8S-LATEST-TAG',
        category: 'deployment',
        severity: 'medium',
        file: rel,
        ...(line ? { line } : {}),
        message: `容器 ${name} 镜像未固定版本（${image.endsWith(':latest') ? 'latest' : '无 tag'}）`,
        evidence: `image=${image}`,
        segment: `container/${name}`,
      });
    }
    const resources = container.resources as { limits?: Record<string, unknown>; requests?: Record<string, unknown> } | undefined;
    if (!resources || !resources.limits || Object.keys(resources.limits).length === 0
      || !resources.requests || Object.keys(resources.requests).length === 0) {
      push({
        ruleId: 'CFG-K8S-RESOURCES',
        category: 'resources',
        severity: 'medium',
        file: rel,
        ...(line ? { line } : {}),
        message: `容器 ${name} 缺少 resources.requests/limits 资源限制`,
        evidence: 'resources.requests/limits 缺失或为空',
        segment: `container/${name}`,
      });
    }
    if (!container.livenessProbe || !container.readinessProbe) {
      push({
        ruleId: 'CFG-K8S-PROBES',
        category: 'health',
        severity: 'high',
        file: rel,
        ...(line ? { line } : {}),
        message: `容器 ${name} 缺少 livenessProbe/readinessProbe 健康检查`,
        evidence: 'health probes 缺失',
        segment: `container/${name}`,
      });
    }
    const security = container.securityContext as Record<string, unknown> | undefined;
    if (security?.privileged === true || security?.allowPrivilegeEscalation === true) {
      push({
        ruleId: 'CFG-K8S-PRIVILEGED',
        category: 'permissions',
        severity: 'critical',
        file: rel,
        ...(line ? { line } : {}),
        message: `容器 ${name} 启用特权或允许权限提升`,
        evidence: 'privileged/allowPrivilegeEscalation=true',
        segment: `container/${name}`,
      });
    }
    const env = Array.isArray(container.env) ? container.env : [];
    for (const entry of env) {
      if (!entry || typeof entry !== 'object') continue;
      const item = entry as { name?: unknown; value?: unknown };
      if (typeof item.name === 'string' && typeof item.value === 'string' && SECRET_KEY.test(item.name) && isSecretLiteral(item.value)) {
        push({
          ruleId: 'CFG-SECRET-LITERAL',
          category: 'secrets',
          severity: 'critical',
          file: rel,
          ...(line ? { line } : {}),
          message: `Kubernetes 容器 ${name} 环境变量 ${item.name} 疑似硬编码密钥（值已脱敏）`,
          evidence: redactedEvidence(item.name, item.value),
          segment: `container/${name}`,
        });
      }
    }
  }
}

function scanYaml(rel: string, text: string, push: (finding: Omit<ConfigFinding, 'verdictImpact' | 'material'>) => void): void {
  const lineCounter = new LineCounter();
  let docs;
  try {
    docs = parseAllDocuments(text, { lineCounter });
  } catch (error) {
    push({
      ruleId: 'CFG-PARSE-ERROR',
      category: 'parse',
      severity: 'high',
      file: rel,
      message: `YAML 解析失败：${(error as Error).message}`,
      evidence: 'parse error',
    });
    return;
  }
  const firstError = docs.map((doc) => doc.errors[0]).find(Boolean);
  if (firstError) {
    push({
      ruleId: 'CFG-PARSE-ERROR',
      category: 'parse',
      severity: 'high',
      file: rel,
      line: firstError.linePos?.[0]?.line,
      message: `YAML 解析失败：${firstError.message}`,
      evidence: 'parse error',
    });
    return;
  }
  for (const doc of docs) {
    let value: unknown;
    try { value = doc.toJS(); } catch (error) {
      push({
        ruleId: 'CFG-PARSE-ERROR',
        category: 'parse',
        severity: 'high',
        file: rel,
        message: `YAML 转对象失败：${(error as Error).message}`,
        evidence: 'parse error',
      });
      continue;
    }
    if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
    const object = value as Record<string, unknown>;
    const line = doc.range ? lineCounter.linePos(doc.range[0]).line : undefined;
    if (typeof object.apiVersion === 'string' && typeof object.kind === 'string') {
      scanKubernetesDocument(rel, object, line, push);
    }
    // 泛化 YAML 密钥对象遍历（如 compose/secrets/service config）
    const walk = (node: unknown, keyPath: string): void => {
      if (Array.isArray(node)) { node.forEach((item, idx) => walk(item, `${keyPath}[${idx}]`)); return; }
      if (!node || typeof node !== 'object') return;
      for (const [key, item] of Object.entries(node as Record<string, unknown>)) {
        const nextPath = keyPath ? `${keyPath}.${key}` : key;
        if (typeof item === 'string' && SECRET_KEY.test(key) && isSecretLiteral(item) && !/^(?:image|command|args)$/i.test(key)) {
          // K8s env 已在结构扫描中报出；避免重复计数
          if (!/\.env\[\d+\]\.value$/.test(nextPath) && !/^env\[\d+\]\.value$/.test(nextPath)) {
            push({
              ruleId: 'CFG-SECRET-LITERAL',
              category: 'secrets',
              severity: 'critical',
              file: rel,
              ...(line ? { line } : {}),
              message: `疑似硬编码密钥：${nextPath}（值已脱敏）`,
              evidence: redactedEvidence(nextPath, item),
            });
          }
        } else if (typeof item === 'object') {
          walk(item, nextPath);
        }
      }
    };
    walk(object, '');
  }
}

function scanConfigText(rel: string, text: string, push: (finding: Omit<ConfigFinding, 'verdictImpact' | 'material'>) => void): void {
  const kind = classifyConfigFile(rel);
  if (!kind) return;
  scanLineRules(rel, kind, text, push);
  if (kind === 'yaml') {
    scanYaml(rel, text, push);
  } else if (kind === 'json') {
    try {
      JSON.parse(text);
    } catch (error) {
      push({
        ruleId: 'CFG-PARSE-ERROR',
        category: 'parse',
        severity: 'high',
        file: rel,
        message: `JSON 解析失败：${(error as Error).message}`,
        evidence: 'parse error',
      });
    }
  }
}

/** 纯内容扫描入口（测试与 CLI 共用），返回带 verdict 的 finding 列表。 */
export function scanConfigContent(rel: string, text: string): ConfigFinding[] {
  const findings: ConfigFinding[] = [];
  const push = (finding: Omit<ConfigFinding, 'verdictImpact' | 'material'>): void => {
    const verdictImpact = severityToImpact(finding.severity);
    findings.push({ ...finding, material: verdictImpact !== 'none', verdictImpact });
  };
  scanConfigText(rel.replace(/\\/g, '/'), text, push);
  return findings;
}

async function listTargetFiles(target: string, prefix = ''): Promise<string[]> {
  const entries = await readdir(path.join(target, prefix), { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      if (!IGNORE_DIRS.has(entry.name)) files.push(...await listTargetFiles(target, rel));
    } else if (entry.isFile()) files.push(rel);
  }
  return files.sort();
}

function buildReport(target: string, scannedFiles: number, unsupportedFiles: string[], findings: ConfigFinding[]): ConfigReviewReport {
  const rank: Record<ConfigVerdictImpact, number> = { none: 0, needs_review: 1, blocked: 2 };
  let verdictImpact: ConfigVerdictImpact = 'none';
  for (const finding of findings) {
    if (rank[finding.verdictImpact] > rank[verdictImpact]) verdictImpact = finding.verdictImpact;
  }
  const summary: Record<string, number> = {};
  const counts: Record<ConfigSeverity, number> = { critical: 0, high: 0, medium: 0, low: 0 };
  for (const finding of findings) {
    summary[finding.ruleId] = (summary[finding.ruleId] ?? 0) + 1;
    counts[finding.severity] += 1;
  }
  const materialCount = findings.filter((finding) => finding.material).length;
  const notes = [
    `扫描 ${scannedFiles} 个配置文件，发现 ${findings.length} 项问题（材料性 ${materialCount}：critical ${counts.critical} / high ${counts.high} / medium ${counts.medium} / low ${counts.low}）`,
    ...(unsupportedFiles.length > 0 ? [`忽略 ${unsupportedFiles.length} 个非配置/不支持文件`] : []),
    ...(scannedFiles === 0 ? ['目标目录内未发现可审查的配置文件，按 needs_review 失败闭合'] : []),
    '材料性 finding（critical/high）升级为 blocked，中等级升级为 needs_review；密钥只输出脱敏占位',
  ];
  return {
    schema: 'eyeguard.config-review/1',
    target,
    scannedFiles,
    unsupportedFiles,
    findings: findings.sort((a, b) => a.file.localeCompare(b.file) || (a.line ?? 0) - (b.line ?? 0) || a.ruleId.localeCompare(b.ruleId)),
    summary,
    counts,
    passed: verdictImpact === 'none',
    verdictImpact,
    notes,
    boundary: CONFIG_REVIEW_BOUNDARY,
  };
}

/** 扫描目标目录（含嵌套目录），忽略依赖/缓存/工具运行目录。 */
export async function reviewConfigTarget(targetDir: string): Promise<ConfigReviewReport> {
  const info = await stat(targetDir);
  if (!info.isDirectory()) throw new Error(`目标不是目录：${targetDir}`);
  const files = await listTargetFiles(targetDir);
  const supported: string[] = [];
  const unsupportedFiles: string[] = [];
  const findings: ConfigFinding[] = [];
  for (const rel of files) {
    const kind = classifyConfigFile(rel);
    if (!kind) { unsupportedFiles.push(rel); continue; }
    supported.push(rel);
    let text: string;
    try {
      text = await readFile(path.join(targetDir, rel), 'utf8');
    } catch (error) {
      const finding: Omit<ConfigFinding, 'verdictImpact' | 'material'> = {
        ruleId: 'CFG-PARSE-ERROR',
        category: 'parse',
        severity: 'high',
        file: rel,
        message: `无法读取配置文件：${(error as Error).message}`,
        evidence: 'read error',
      };
      findings.push({ ...finding, material: true, verdictImpact: 'blocked' });
      continue;
    }
    for (const finding of scanConfigContent(rel, text)) findings.push(finding);
  }
  if (supported.length === 0) {
    findings.push({
      ruleId: 'CFG-NO-FILES',
      category: 'parse',
      severity: 'medium',
      material: true,
      verdictImpact: 'needs_review',
      file: '.',
      message: '目标目录内未发现 YAML/JSON/Dockerfile/Terraform/SQL 配置文件',
      evidence: 'scannedFiles=0',
    });
  }
  const unique = new Map<string, ConfigFinding>();
  for (const finding of findings) {
    const key = `${finding.ruleId}|${finding.file}|${finding.line ?? 0}|${finding.message}|${finding.evidence}`;
    if (!unique.has(key)) unique.set(key, finding);
  }
  return buildReport(targetDir, supported.length, unsupportedFiles, [...unique.values()]);
}
