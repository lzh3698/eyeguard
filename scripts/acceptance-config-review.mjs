// E-202 验收：干净配置零误报；逐类注入部署/权限/资源/健康检查/密钥/超时重试/迁移缺陷可检出；
// 密钥不进入报告；材料性问题升级结论；空目录/坏配置 fail-closed。
import { spawnSync } from 'node:child_process';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cli = path.join(root, 'dist', 'cli', 'index.js');
const tempDir = path.join(root, '.tmp', 'acceptance-config-review');

const checks = [];
let failed = 0;

function record(name, ok, detail = '') {
  checks.push({ name, ok, detail });
  if (!ok) failed += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
}

function runCli(args) {
  return spawnSync(process.execPath, [cli, ...args], {
    cwd: root,
    encoding: 'utf8',
    timeout: 60000,
    windowsHide: true,
  });
}

function parseJson(text) {
  try { return JSON.parse(text); } catch { return {}; }
}

async function writeFiles(base, files) {
  for (const [rel, content] of Object.entries(files)) {
    const target = path.join(base, rel);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, content, 'utf8');
  }
}

const cleanK8s = `apiVersion: apps/v1
kind: Deployment
metadata:
  name: api
spec:
  template:
    spec:
      containers:
        - name: api
          image: registry.example.com/api:1.2.3
          resources:
            requests: { cpu: 100m, memory: 128Mi }
            limits: { cpu: 500m, memory: 512Mi }
          livenessProbe: { httpGet: { path: /health, port: 8080 } }
          readinessProbe: { httpGet: { path: /health, port: 8080 } }
          env:
            - name: DB_PASSWORD
              value: "\${DB_PASSWORD}"
`;

const cleanService = `timeout_ms: 3000
max_retries: 3
api_key: "\${API_KEY}"
`;

async function main() {
  await rm(tempDir, { recursive: true, force: true });
  const cleanDir = path.join(tempDir, 'clean');
  await writeFiles(cleanDir, {
    'deploy/deployment.yaml': cleanK8s,
    'Dockerfile': 'FROM node:24.0.0-alpine\nUSER node\n',
    'infra/main.tf': 'resource "aws_s3_bucket" "data" {\n  bucket = "demo"\n}\n',
    'migrations/001-add.sql': '-- rollback: ALTER TABLE users DROP COLUMN email;\nALTER TABLE users ADD COLUMN email TEXT;\n',
    'service.yaml': cleanService,
    'README.md': 'not a config\n',
  });
  const clean = runCli(['config-review', '--target', cleanDir, '--json']);
  const cleanReport = parseJson(clean.stdout);
  record(
    '干净配置零误报：Kubernetes/Dockerfile/Terraform/SQL/服务配置全部通过',
    clean.status === 0
      && cleanReport.schema === 'eyeguard.config-review/1'
      && cleanReport.passed === true
      && cleanReport.verdictImpact === 'none'
      && cleanReport.findings?.length === 0
      && cleanReport.scannedFiles === 5
      && cleanReport.unsupportedFiles?.includes('README.md'),
    `exit=${clean.status}, findings=${cleanReport.findings?.length}, scanned=${cleanReport.scannedFiles}`,
  );

  const defectDir = path.join(tempDir, 'defects');
  const secret = 'super-secret-token-123';
  await writeFiles(defectDir, {
    'deploy/bad.yaml': `apiVersion: apps/v1
kind: Deployment
metadata:
  name: bad
spec:
  template:
    spec:
      hostNetwork: true
      volumes:
        - name: host
          hostPath:
            path: /etc
      containers:
        - name: app
          image: nginx:latest
          securityContext:
            privileged: true
          env:
            - name: API_TOKEN
              value: ${secret}
`,
    'Dockerfile': 'FROM ubuntu:latest\nENV DB_PASSWORD=another-secret-value\n',
    'infra/main.tf': 'resource "aws_security_group_rule" "bad" {\n  cidr_blocks = ["0.0.0.0/0"]\n  actions = ["*"]\n}\n',
    'migrations/002-drop.sql': 'DROP TABLE users;\n',
    'service.yaml': 'timeout_ms: 0\nmax_retries: 0\n',
  });
  const outFile = path.join(tempDir, 'config-report.json');
  const defect = runCli(['config-review', '--target', defectDir, '--out', outFile, '--json']);
  const defectReport = parseJson(defect.stdout);
  const savedText = await readFile(outFile, 'utf8');
  const rules = new Set((defectReport.findings ?? []).map((finding) => finding.ruleId));
  const expectedRules = [
    'CFG-K8S-HOSTPATH', 'CFG-K8S-HOST-NAMESPACE', 'CFG-K8S-LATEST-TAG', 'CFG-K8S-RESOURCES',
    'CFG-K8S-PROBES', 'CFG-K8S-PRIVILEGED', 'CFG-SECRET-LITERAL', 'CFG-DOCKER-LATEST',
    'CFG-DOCKER-ROOT', 'CFG-TF-PUBLIC-CIDR', 'CFG-TF-WILDCARD-ACTION', 'CFG-SQL-DESTRUCTIVE',
    'CFG-SQL-NO-ROLLBACK', 'CFG-TIMEOUT-ZERO', 'CFG-RETRY-DISABLED',
  ];
  record(
    '分域缺陷基准：部署清单/权限/资源/健康检查/Dockerfile/Terraform/SQL/超时重试全部检出',
    defect.status === 2
      && defectReport.passed === false
      && defectReport.verdictImpact === 'blocked'
      && expectedRules.every((rule) => rules.has(rule)),
    `exit=${defect.status}, rules=${[...rules].length}/${expectedRules.length}`,
  );
  record(
    '材料性结论升级：critical/high 阻断、medium 需复核，而非仅提示',
    defectReport.counts?.critical > 0
      && defectReport.counts?.high > 0
      && defectReport.counts?.medium > 0
      && defectReport.findings?.filter((f) => f.severity === 'critical' || f.severity === 'high').every((f) => f.verdictImpact === 'blocked' && f.material === true)
      && defectReport.findings?.filter((f) => f.severity === 'medium').every((f) => f.verdictImpact === 'needs_review' && f.material === true),
    `counts=${JSON.stringify(defectReport.counts)}`,
  );
  record(
    '密钥不进入报告：明文密钥不出现在 stdout/JSON 落盘，仅保留脱敏占位',
    !defect.stdout.includes(secret)
      && !savedText.includes(secret)
      && !defect.stdout.includes('another-secret-value')
      && (defectReport.findings ?? []).filter((f) => f.ruleId === 'CFG-SECRET-LITERAL').every((f) => f.evidence.includes('[REDACTED')),
    `secretLeak=${defect.stdout.includes(secret) || savedText.includes(secret)}`,
  );

  const brokenDir = path.join(tempDir, 'broken');
  await writeFiles(brokenDir, { 'broken.yaml': 'apiVersion: [' });
  const broken = runCli(['config-review', '--target', brokenDir, '--json']);
  const brokenReport = parseJson(broken.stdout);
  record(
    '坏 YAML/JSON：解析失败闭合为 blocked 且返回退出码 2（不静默 pass）',
    broken.status === 2
      && brokenReport.passed === false
      && brokenReport.findings?.some((finding) => finding.ruleId === 'CFG-PARSE-ERROR' && finding.verdictImpact === 'blocked'),
    `exit=${broken.status}, rule=${brokenReport.findings?.[0]?.ruleId}`,
  );

  const emptyDir = path.join(tempDir, 'empty');
  await mkdir(emptyDir, { recursive: true });
  await writeFile(path.join(emptyDir, 'notes.txt'), 'nothing', 'utf8');
  const empty = runCli(['config-review', '--target', emptyDir, '--json']);
  const emptyReport = parseJson(empty.stdout);
  const missing = runCli(['config-review', '--target', path.join(tempDir, 'missing')]);
  record(
    '空目标目录需人工复核且缺失目录返回配置错误码 2',
    empty.status === 1
      && emptyReport.passed === false
      && emptyReport.findings?.some((finding) => finding.ruleId === 'CFG-NO-FILES')
      && missing.status === 2,
    `emptyExit=${empty.status}, missingExit=${missing.status}`,
  );

  console.log('');
  console.log(`验收结果：${checks.length - failed}/${checks.length} 通过`);
  if (failed > 0) process.exitCode = 1;
}

main().catch((error) => {
  console.error(`配置审查验收脚本异常：${error.stack ?? error.message}`);
  process.exitCode = 1;
});
