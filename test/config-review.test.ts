import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CONFIG_REVIEW_BOUNDARY,
  classifyConfigFile,
  scanConfigContent,
} from '../src/config-review/engine.js';

test('config-review：文件类型分类与干净配置零误报', () => {
  assert.equal(classifyConfigFile('deploy/k8s.yaml'), 'yaml');
  assert.equal(classifyConfigFile('Dockerfile'), 'dockerfile');
  assert.equal(classifyConfigFile('infra/main.tf'), 'terraform');
  assert.equal(classifyConfigFile('migrations/001.sql'), 'sql');
  assert.equal(classifyConfigFile('README.md'), undefined);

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
          securityContext:
            runAsNonRoot: true
          env:
            - name: DB_PASSWORD
              value: "\${DB_PASSWORD}"
`;
  assert.deepEqual(scanConfigContent('deploy/k8s.yaml', cleanK8s), []);

  const cleanDocker = `FROM node:24.0.0-alpine
USER node
`;
  assert.deepEqual(scanConfigContent('Dockerfile', cleanDocker), []);

  const cleanSql = `-- rollback: ALTER TABLE users DROP COLUMN email;
ALTER TABLE users ADD COLUMN email TEXT;
`;
  assert.deepEqual(scanConfigContent('migrations/001.sql', cleanSql), []);
  assert.deepEqual(scanConfigContent('service.yaml', 'timeout_ms: 5000\nmax_retries: 3\npassword: "\${DB_PASSWORD}"\n'), []);
});

test('config-review：Kubernetes 部署缺陷逐项检出并升级结论', () => {
  const k8s = `apiVersion: apps/v1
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
              value: super-secret-token-123
`;
  const findings = scanConfigContent('deploy/bad.yaml', k8s);
  const rules = findings.map((finding) => finding.ruleId);
  for (const rule of [
    'CFG-K8S-HOSTPATH',
    'CFG-K8S-HOST-NAMESPACE',
    'CFG-K8S-LATEST-TAG',
    'CFG-K8S-RESOURCES',
    'CFG-K8S-PROBES',
    'CFG-K8S-PRIVILEGED',
    'CFG-SECRET-LITERAL',
  ]) {
    assert.ok(rules.includes(rule), `缺少规则 ${rule}`);
  }
  const secret = findings.find((finding) => finding.ruleId === 'CFG-SECRET-LITERAL')!;
  assert.equal(secret.verdictImpact, 'blocked');
  assert.equal(secret.material, true);
  assert.match(secret.evidence, /\[REDACTED/);
  assert.equal(JSON.stringify(findings).includes('super-secret-token-123'), false);
  assert.equal(CONFIG_REVIEW_BOUNDARY.includes('脱敏'), true);
});

test('config-review：Dockerfile/Terraform/SQL/超时重试与密钥脱敏', () => {
  const docker = `FROM ubuntu:latest
ENV DB_PASSWORD=super-secret-docker
ADD https://example.com/a.tgz /tmp/a.tgz
`;
  const dockerRules = scanConfigContent('Dockerfile', docker).map((finding) => finding.ruleId);
  assert.ok(dockerRules.includes('CFG-DOCKER-LATEST'));
  assert.ok(dockerRules.includes('CFG-DOCKER-ROOT'));
  assert.ok(dockerRules.includes('CFG-SECRET-LITERAL'));
  assert.ok(dockerRules.includes('CFG-DOCKER-ADD-REMOTE'));

  const tf = `resource "aws_security_group_rule" "bad" {
  cidr_blocks = ["0.0.0.0/0"]
  actions = ["*"]
}
`;
  const tfFindings = scanConfigContent('infra/main.tf', tf);
  assert.ok(tfFindings.some((finding) => finding.ruleId === 'CFG-TF-PUBLIC-CIDR'));
  assert.ok(tfFindings.some((finding) => finding.ruleId === 'CFG-TF-WILDCARD-ACTION'));
  assert.equal(JSON.stringify(tfFindings).includes('0.0.0.0/0'), true);

  const sql = `DROP TABLE users;
`;
  const sqlFindings = scanConfigContent('migrations/002.sql', sql);
  assert.ok(sqlFindings.some((finding) => finding.ruleId === 'CFG-SQL-DESTRUCTIVE'));
  assert.ok(sqlFindings.some((finding) => finding.ruleId === 'CFG-SQL-NO-ROLLBACK'));

  const serviceRules = scanConfigContent('service.yaml', 'timeout_ms: 0\nmax_retries: 0\napi_key: my-api-key-value\n').map((finding) => finding.ruleId);
  assert.ok(serviceRules.includes('CFG-TIMEOUT-ZERO'));
  assert.ok(serviceRules.includes('CFG-RETRY-DISABLED'));
  assert.ok(serviceRules.includes('CFG-SECRET-LITERAL'));
});

test('config-review：坏 YAML/JSON 解析失败闭合且不静默通过', () => {
  const badYaml = scanConfigContent('broken.yaml', 'apiVersion: [');
  assert.ok(badYaml.some((finding) => finding.ruleId === 'CFG-PARSE-ERROR' && finding.verdictImpact === 'blocked'));
  const badJson = scanConfigContent('broken.json', '{not-json');
  assert.ok(badJson.some((finding) => finding.ruleId === 'CFG-PARSE-ERROR' && finding.verdictImpact === 'blocked'));
});
