import assert from 'node:assert/strict';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { stringify } from 'yaml';
import { loadConfig, RELEASE_EXTERNAL_SCANNER_PRESETS } from '../dist/config/load.js';
import { runSecurityReview } from '../dist/security/runner.js';
import { sandboxRuntimeAvailable } from '../dist/security/sandbox.js';

const temp = await mkdtemp(path.join(os.tmpdir(), 'eyeguard-security-containers-'));
await chmod(temp, 0o755);
try {
  const manifest = {
    name: 'eyeguard-container-fixture',
    version: '1.0.0',
    dependencies: { lodash: '4.17.20' },
  };
  const lock = {
    name: manifest.name,
    version: manifest.version,
    lockfileVersion: 3,
    requires: true,
    packages: {
      '': { name: manifest.name, version: manifest.version, dependencies: manifest.dependencies },
      'node_modules/lodash': {
        version: '4.17.20',
        resolved: 'https://registry.npmjs.org/lodash/-/lodash-4.17.20.tgz',
      },
    },
  };
  await writeFile(path.join(temp, 'package.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  await writeFile(path.join(temp, 'package-lock.json'), `${JSON.stringify(lock, null, 2)}\n`, 'utf8');
  await writeFile(path.join(temp, 'fixture.js'), 'eval(process.argv[2]);\nconst awsAccessKeyId = "AKIAQ7W2E9R4T6Y8U3I1";\n', 'utf8');
  await writeFile(path.join(temp, '.gitleaks.toml'), '[[rules]]\nid = "target-controlled-noop"\nregex = "THIS_RULE_MUST_NOT_DISABLE_TRUSTED_SCANNING"\n', 'utf8');
  const configPath = path.join(temp, 'eyeguard.yaml');
  await writeFile(configPath, stringify({
    project: 'security-container-smoke',
    profile: 'standard',
    type: 'cli',
    scenes: [{
      name: 'smoke',
      actions: [{ exec: { name: 'node-version', command: 'node --version' } }],
      checks: [{ type: 'deterministic', expr: 'exitCode === 0', description: 'Node executable' }],
    }],
    security: {
      enabled: true,
      mode: 'enforce',
      fail_closed: true,
      required_scanners: ['external'],
      sandbox: { memory_mb: 2048, cpus: 2, pids_limit: 256 },
      external_scanners: RELEASE_EXTERNAL_SCANNER_PRESETS.map((scanner) => scanner.name === 'trivy' ? {
        ...scanner,
        env: {
          ...scanner.env,
          TRIVY_DB_REPOSITORY: process.env.EYEGUARD_TEST_TRIVY_DB_REPOSITORY ?? scanner.env.TRIVY_DB_REPOSITORY,
          TRIVY_JAVA_DB_REPOSITORY: process.env.EYEGUARD_TEST_TRIVY_JAVA_DB_REPOSITORY ?? scanner.env.TRIVY_JAVA_DB_REPOSITORY,
        },
      } : scanner),
    },
  }), 'utf8');
  const config = await loadConfig(configPath);
  const runtime = sandboxRuntimeAvailable(config.security.sandbox);
  assert.ok(runtime.available, `Docker/Podman 不可用：${runtime.reason ?? 'unknown'}`);

  const runDir = path.join(temp, '.eyeguard', 'security-runs', 'containers');
  const result = await runSecurityReview(config, { runDir });
  const external = result.scanners.filter((scanner) => scanner.id.startsWith('external:'));
  assert.deepEqual(external.map((scanner) => scanner.id).sort(), ['external:gitleaks', 'external:osv', 'external:semgrep', 'external:trivy'], JSON.stringify({
    status: result.status,
    reasons: result.reasons,
    sandbox: result.sandbox,
    scanners: result.scanners.map((scanner) => `${scanner.id}:${scanner.status}${scanner.reason ? `(${scanner.reason})` : ''}`),
  }));
  for (const scanner of external) {
    assert.equal(scanner.required, true, scanner.id);
    const artifact = await readFile(path.join(runDir, 'security', 'external', `${scanner.id.slice('external:'.length)}.json`), 'utf8')
      .then((content) => JSON.parse(content))
      .catch((error) => ({ error: `读取扫描产物失败：${error.message}` }));
    assert.ok(scanner.status === 'pass' || scanner.status === 'findings', `${scanner.id}: ${scanner.status} ${scanner.reason ?? ''}\n${JSON.stringify({
      exit_code: artifact.exit_code,
      finding_count: artifact.finding_count,
      stdout: typeof artifact.stdout === 'string' ? artifact.stdout.slice(0, 2000) : artifact.stdout,
      stderr: artifact.stderr,
    })}`);
  }
  const matches = (prefix, pattern) => result.findings.some((item) => (
    item.ruleId.startsWith(prefix) && pattern.test(`${item.title}\n${item.description}\n${item.evidence ?? ''}\n${(item.cve ?? []).join(' ')}`)
  ));
  assert.equal(result.summary.scannerErrors, 0, JSON.stringify(result.scanners));
  assert.ok(matches('osv.', /lodash|CVE-2021-23337/i), 'OSV 未命中 lodash 已知漏洞');
  assert.ok(matches('trivy.', /lodash|CVE-2021-23337/i), 'Trivy 未命中 lodash 已知漏洞');
  assert.ok(matches('semgrep.', /eval|fixture\.js/i), 'Semgrep 未命中 eval 测试代码');
  assert.ok(result.findings.some((item) => item.ruleId.startsWith('gitleaks.') && item.file === 'fixture.js'), 'Gitleaks 未命中测试密钥');
  const security = JSON.parse(await readFile(path.join(runDir, 'security.json'), 'utf8'));
  assert.equal(security.sandbox.available, true);
  console.log(`PASS Docker 外置扫描器 smoke：${external.map((scanner) => `${scanner.id}=${scanner.status}/${scanner.findingCount}`).join('、')}`);
  console.log(`发现合计：${result.findings.length}；扫描错误：${result.summary.scannerErrors}`);
} finally {
  await rm(temp, { recursive: true, force: true });
}
