import path from 'node:path';
import type { SecurityFinding, SecuritySeverity } from '../types.js';
import { finding, linesMatching, type ScannerOutcome, type SourceInventory } from './common.js';

const PRIVATE_KEY = /-----BEGIN (?:[A-Z0-9][A-Z0-9 ]* )?PRIVATE KEY(?: BLOCK)?-----/;
const NAMED_SECRET = /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b|\bgh[pousr]_[A-Za-z0-9]{20,}\b|\bgithub_pat_[A-Za-z0-9_]{20,}\b|\bsk-(?:ant-)?[A-Za-z0-9_-]{16,}\b|\bglpat-[A-Za-z0-9_-]{16,}\b|\bxox[baprs]-[A-Za-z0-9-]{16,}\b|\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/;
const GENERIC_SECRET = /\b(password|passwd|pwd|secret|token|api[_-]?key|access[_-]?key|client[_-]?secret|auth[_-]?key)\b\s*["']?\s*[:=]\s*["']([^"'\r\n]{8,})["']/gi;
const CONNECTION_SECRET = /\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis|amqp):\/\/[^\s/@:"']+:([^@\r\n"']+)@/gi;
const PLACEHOLDER = /^(?:x+|\*+|\.+|<.*>|\$\{.*\}|process\.env|import\.meta\.env|os\.environ|your[_-].*|example.*|sample.*|dummy.*|test[_-]?secret.*|changeme.*|replace[_-]?me.*|redacted.*|todo|null|undefined|true|false)$/i;

export function scanSecrets(inventory: SourceInventory): ScannerOutcome {
  const findings: SecurityFinding[] = [];
  for (const file of inventory.files) {
    if (PRIVATE_KEY.test(file.content)) {
      const keyOffset = file.content.search(/PRIVATE KEY(?: BLOCK)?-----/);
      const line = keyOffset >= 0
        ? file.content.slice(0, keyOffset).split(/\r?\n/).length
        : 1;
      findings.push(finding({
        scanner: 'secrets', ruleId: 'secret.private-key', title: '项目包含私钥材料',
        description: '私钥不应提交到项目仓库；轮换后应从历史记录中彻底移除。',
        severity: 'critical', confidence: 0.99, cwe: ['CWE-798'], file: file.relativePath, line,
        evidence: '<已脱敏：私钥>', remediation: '立即轮换凭据，改用密钥管理服务或环境变量。',
      }));
    }
    const lines = file.content.split(/\r?\n/);
    for (let index = 0; index < lines.length; index += 1) {
      const text = lines[index]!;
      if (PRIVATE_KEY.test(text)) continue;
      if (NAMED_SECRET.test(text)) {
        findings.push(finding({
          scanner: 'secrets', ruleId: 'secret.provider-token', title: '发现疑似服务商访问令牌',
          description: '源码中出现了云服务商、代码托管或模型服务的访问令牌格式。',
          severity: 'high', confidence: 0.95, cwe: ['CWE-798'], file: file.relativePath, line: index + 1,
          evidence: '<已脱敏：访问令牌>', remediation: '轮换令牌并改用受控环境变量或密钥管理服务。',
        }));
      }
      for (const match of text.matchAll(CONNECTION_SECRET)) {
        if (PLACEHOLDER.test(match[1] ?? '')) continue;
        findings.push(finding({
          scanner: 'secrets', ruleId: 'secret.connection-string', title: '数据库连接串包含明文密码',
          description: '连接 URI 中内嵌了账号密码，可能随源码和日志泄露。',
          severity: 'high', confidence: 0.98, cwe: ['CWE-798'], file: file.relativePath, line: index + 1,
          evidence: '<已脱敏：连接串密码>', remediation: '移除 URI 中的密码，运行时从密钥存储注入。',
        }));
      }
      GENERIC_SECRET.lastIndex = 0;
      for (const match of text.matchAll(GENERIC_SECRET)) {
        const key = (match[1] ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '-');
        const value = match[2] ?? '';
        if (PLACEHOLDER.test(value) || /^(?:sk-|ghp_|github_pat_)/i.test(value)
          || /^(?:process\.env|import\.meta\.env|os\.environ)(?:\.|\[)/.test(value)) continue;
        findings.push(finding({
          scanner: 'secrets', ruleId: `secret.hardcoded.${key}`, title: `疑似硬编码凭据：${key}`,
          description: '配置或源码中直接写入了敏感值；也可能是测试占位值，需要人工确认。',
          severity: 'high', confidence: 0.82, cwe: ['CWE-798'], file: file.relativePath, line: index + 1,
          evidence: '<已脱敏：硬编码凭据>', remediation: '将敏感值移至环境变量或密钥管理服务，并轮换已暴露凭据。',
        }));
      }
    }
  }
  const unique = new Map(findings.map((item) => [`${item.ruleId}:${item.file}:${item.line}`, item]));
  return { findings: [...unique.values()] };
}

interface SastRule {
  id: string;
  title: string;
  severity: SecuritySeverity;
  confidence: number;
  cwe: string[];
  test: RegExp;
  files: RegExp;
  remediation: string;
}

const SAST_RULES: SastRule[] = [
  {
    id: ' injection.dynamic-eval', title: '动态执行不可信代码', severity: 'high', confidence: 0.78, cwe: ['CWE-95'],
    test: /\b(?:eval|new\s+Function)\s*\(/g, files: /\.(?:[cm]?js|jsx|ts|tsx|py|php|rb)$/i,
    remediation: '避免将用户输入交给 eval/Function；使用结构化解析或明确允许的操作。',
  },
  {
    id: 'injection.os-command', title: '疑似命令注入入口', severity: 'high', confidence: 0.72, cwe: ['CWE-78'],
    test: /\b(?:exec|execSync|system|popen|shell_exec|Runtime\.getRuntime\(\)\.exec)\s*\([^\n]*(?:\$\{|`[^`]*\$\{|["'][^"']*["']\s*\+|\w+\s*\+)/g,
    files: /\.(?:[cm]?js|jsx|ts|tsx|py|php|rb|java)$/i,
    remediation: '使用参数数组调用固定程序，禁止 shell 拼接；对输入实施严格允许列表。',
  },
  {
    id: 'injection.shell-true', title: '子进程启用 shell 解释', severity: 'high', confidence: 0.85, cwe: ['CWE-78'],
    test: /\bshell\s*=\s*True\b|\bshell\s*:\s*true\b/g, files: /\.(?:py|js|ts)$/i,
    remediation: '默认关闭 shell，将命令和参数分开传递。',
  },
  {
    id: 'injection.sql', title: '疑似 SQL 字符串拼接', severity: 'high', confidence: 0.76, cwe: ['CWE-89'],
    test: /(?:execute|exec|query|raw)\s*\([^\n]*(?:f["'][^"']*\{|`[^`]*\$\{|["'][^"']*["']\s*\+)/gi,
    files: /\.(?:[cm]?js|jsx|ts|tsx|py|java|kt|cs|php|rb|go|rs)$/i,
    remediation: '使用预编译语句和参数绑定，不要拼接 SQL 文本。',
  },
  {
    id: 'xss.dangerous-html', title: '动态 HTML 注入面', severity: 'high', confidence: 0.72, cwe: ['CWE-79'],
    test: /dangerouslySetInnerHTML|\.innerHTML\s*=|document\.write\s*\(|\binsertAdjacentHTML\s*\(/g,
    files: /\.(?:[cm]?js|jsx|ts|tsx|vue|svelte|html)$/i,
    remediation: '优先使用文本节点或可靠净化器，并限定允许的 HTML 标签和属性。',
  },
  {
    id: 'deserialization.unsafe', title: '不安全的对象反序列化', severity: 'high', confidence: 0.88, cwe: ['CWE-502'],
    test: /\b(?:pickle\.loads?|marshal\.loads?|unserialize|ObjectInputStream)\s*\(|\breadObject\s*\(/g,
    files: /\.(?:py|php|java|kt)$/i,
    remediation: '只反序列化受信任数据；使用 JSON 等无代码执行能力的格式并校验结构。',
  },
  {
    id: 'tls.verification-disabled', title: 'TLS 证书校验被关闭', severity: 'high', confidence: 0.96, cwe: ['CWE-295'],
    test: /InsecureSkipVerify\s*:\s*true|rejectUnauthorized\s*:\s*false|NODE_TLS_REJECT_UNAUTHORIZED\s*[:=]\s*["']?0|verify\s*=\s*False/g,
    files: /\.(?:[cm]?js|ts|tsx|py|go|rs|java|kt|env|ya?ml|ini|conf|properties)$/i,
    remediation: '恢复证书链和主机名校验，使用私有 CA 而不是关闭校验。',
  },
  {
    id: 'config.debug-enabled', title: '生产配置启用调试模式', severity: 'medium', confidence: 0.86, cwe: ['CWE-489'],
    test: /\bDEBUG\s*=\s*True\b|\bdebug\s*[:=]\s*true\b|\bapp\.run\s*\([^\n]*debug\s*=\s*True/g,
    files: /\.(?:py|js|ts|ya?ml|env|ini|properties)$/i,
    remediation: '生产环境关闭调试与详细错误页，开发配置不得随发布启用。',
  },
  {
    id: 'cors.wildcard', title: 'CORS 允许任意来源', severity: 'medium', confidence: 0.7, cwe: ['CWE-942'],
    test: /(?:origin\s*[:=]\s*["']\*["']|Access-Control-Allow-Origin["']?\s*[:=]\s*["']\*["'])/gi,
    files: /\.(?:[cm]?js|ts|tsx|py|java|kt|cs|php|go|rs|ya?ml|env|json)$/i,
    remediation: '按环境维护来源允许列表；携带凭据时不要反射任意 Origin。',
  },
  {
    id: 'crypto.weak-hash', title: '使用弱散列算法', severity: 'medium', confidence: 0.65, cwe: ['CWE-328'],
    test: /\b(?:md5|sha1)\s*\(/gi, files: /\.(?:[cm]?js|ts|tsx|py|java|kt|cs|php|rb|go|rs)$/i,
    remediation: '密码使用 Argon2id/bcrypt/scrypt；完整性校验使用 SHA-256 或更强算法。',
  },
];

export function scanSast(inventory: SourceInventory): ScannerOutcome {
  const findings: SecurityFinding[] = [];
  for (const file of inventory.files) {
    for (const rule of SAST_RULES) {
      const id = rule.id.trim();
      if (!rule.files.test(path.basename(file.relativePath))) continue;
      for (const match of linesMatching(file.content, rule.test)) {
        findings.push(finding({
          scanner: 'sast', ruleId: id, title: rule.title,
          description: `静态规则在 ${file.relativePath}:${match.line} 发现可疑模式；需要结合数据流人工确认。`,
          severity: rule.severity, confidence: rule.confidence, cwe: rule.cwe,
          file: file.relativePath, line: match.line, evidence: match.text, remediation: rule.remediation,
        }));
      }
    }
  }
  return { findings };
}

interface ConfigRule {
  id: string;
  title: string;
  severity: SecuritySeverity;
  confidence: number;
  cwe: string[];
  pattern: RegExp;
  applies: (file: string) => boolean;
  remediation: string;
}

const CONFIG_RULES: ConfigRule[] = [
  {
    id: 'container.privileged', title: '容器启用特权模式', severity: 'critical', confidence: 0.98, cwe: ['CWE-250'],
    pattern: /--privileged\b|\bprivileged\s*:\s*true/i, applies: (file) => /(?:Dockerfile|Containerfile|compose[^/]*\.ya?ml|\.ya?ml$)/i.test(file),
    remediation: '移除特权模式，逐项授予所需能力并限制系统调用。',
  },
  {
    id: 'container.root-user', title: '容器显式使用 root 用户', severity: 'medium', confidence: 0.9, cwe: ['CWE-250'],
    pattern: /^\s*USER\s+(?:root|0)(?:\s|$)/i, applies: (file) => /(?:Dockerfile|Containerfile)$/i.test(file),
    remediation: '使用非特权 UID/GID 运行容器，并禁止提权。',
  },
  {
    id: 'container.latest-tag', title: '容器镜像使用浮动 latest 标签', severity: 'low', confidence: 0.9, cwe: ['CWE-1104'],
    pattern: /^\s*FROM\s+[^\s#]+:latest(?:\s|$)/i, applies: (file) => /(?:Dockerfile|Containerfile)$/i.test(file),
    remediation: '固定镜像版本或摘要，确保构建可复现。',
  },
  {
    id: 'container.remote-pipe-shell', title: '下载内容直接交给 shell 执行', severity: 'high', confidence: 0.9, cwe: ['CWE-494'],
    pattern: /(?:curl|wget)\b[^\n|]*\|\s*(?:ba)?sh\b/i, applies: (file) => /(?:Dockerfile|Containerfile|\.sh$|\.ya?ml$)/i.test(file),
    remediation: '下载后校验签名或摘要，再执行固定安装步骤。',
  },
  {
    id: 'container.world-writable', title: '文件或目录被设置为完全可写', severity: 'medium', confidence: 0.82, cwe: ['CWE-732'],
    pattern: /chmod\s+(?:-R\s+)?0?777\b|permissions?\s*[:=]\s*["']?0?777/i, applies: (file) => /(?:Dockerfile|Containerfile|\.sh$|\.ya?ml$)/i.test(file),
    remediation: '仅授予必要用户最小写权限。',
  },
  {
    id: 'iac.public-ingress', title: '网络规则对全网开放', severity: 'high', confidence: 0.88, cwe: ['CWE-284'],
    pattern: /["']?0\.0\.0\.0\/0["']?|["']?::\/0["']?/g, applies: (file) => /\.(?:tf|tfvars|ya?ml)$/i.test(file),
    remediation: '按来源网段或安全组收缩入口，管理面不要暴露到公网。',
  },
  {
    id: 'iac.public-storage', title: '对象存储允许公共读取', severity: 'high', confidence: 0.92, cwe: ['CWE-284'],
    pattern: /acl\s*=\s*["']public-read["']|set_public_acl\s*\(\s*true\s*\)/gi, applies: (file) => /\.(?:tf|tfvars|ya?ml)$/i.test(file),
    remediation: '关闭公共 ACL，通过身份策略授权访问。',
  },
  {
    id: 'iac.encryption-disabled', title: '存储或传输加密被关闭', severity: 'high', confidence: 0.9, cwe: ['CWE-311'],
    pattern: /(?:encrypted|enable_encryption|storage_encrypted|ssl_enabled)\s*[:=]\s*(?:false|["']false["'])/gi,
    applies: (file) => /\.(?:tf|tfvars|ya?ml|json)$/i.test(file),
    remediation: '启用静态加密和传输加密，并妥善管理密钥。',
  },
  {
    id: 'iac.host-network', title: '工作负载共享宿主机网络', severity: 'high', confidence: 0.88, cwe: ['CWE-284'],
    pattern: /hostNetwork\s*:\s*true|network_mode\s*:\s*["']?host["']?/g, applies: (file) => /\.ya?ml$/i.test(file),
    remediation: '使用隔离网络和显式端口映射。',
  },
  {
    id: 'iac.admin-capability', title: '容器添加高权限系统能力', severity: 'critical', confidence: 0.96, cwe: ['CWE-250'],
    pattern: /^\s*-\s*(?:ALL|SYS_ADMIN|NET_ADMIN|SYS_PTRACE)\s*$/gm, applies: (file) => /\.ya?ml$/i.test(file),
    remediation: '删除高权限能力，遵循默认拒绝和最小权限原则。',
  },
  {
    id: 'ci.excessive-permissions', title: 'CI 工作流授予写权限', severity: 'high', confidence: 0.86, cwe: ['CWE-250'],
    pattern: /^\s*permissions\s*:\s*write-all\s*$/gm, applies: (file) => /^\.github\/workflows\/[^/]+\.ya?ml$/i.test(file),
    remediation: '默认权限设为 none，并按作业授予最小权限。',
  },
];

export function scanContainer(inventory: SourceInventory): ScannerOutcome {
  const findings = configFindings(inventory, 'container', (rule) => rule.id.startsWith('container.'));
  return { findings };
}

export function scanIac(inventory: SourceInventory): ScannerOutcome {
  const findings = configFindings(inventory, 'iac', (rule) => rule.id.startsWith('iac.') || rule.id.startsWith('ci.'));
  return { findings };
}

function configFindings(inventory: SourceInventory, scanner: 'container' | 'iac', filter: (rule: ConfigRule) => boolean): SecurityFinding[] {
  const findings: SecurityFinding[] = [];
  for (const file of inventory.files) {
    for (const rule of CONFIG_RULES) {
      if (!filter(rule) || !rule.applies(file.relativePath)) continue;
      for (const match of linesMatching(file.content, rule.pattern)) {
        findings.push(finding({
          scanner, ruleId: rule.id, title: rule.title,
          description: `在 ${file.relativePath}:${match.line} 发现基础设施或容器配置风险。`,
          severity: rule.severity, confidence: rule.confidence, cwe: rule.cwe,
          file: file.relativePath, line: match.line, evidence: match.text, remediation: rule.remediation,
        }));
      }
    }
  }
  return findings;
}
