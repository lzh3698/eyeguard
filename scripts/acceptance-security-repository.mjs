import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { stringify } from 'yaml';
import { configTemplateForProfile, loadConfig, RELEASE_EXTERNAL_SCANNER_PRESETS } from '../dist/config/load.js';
import { runExternalScanners } from '../dist/security/external.js';
import { sandboxRuntimeAvailable } from '../dist/security/sandbox.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const temp = await mkdtemp(path.join(os.tmpdir(), 'eyeguard-security-repository-'));
try {
  const configPath = path.join(temp, 'eyeguard.yaml');
  await writeFile(configPath, configTemplateForProfile('release'), 'utf8');
  const base = await loadConfig(configPath);
  const gitleaks = RELEASE_EXTERNAL_SCANNER_PRESETS.find((scanner) => scanner.name === 'gitleaks');
  assert.ok(gitleaks);
  const config = {
    ...base,
    project: 'eyeguard-repository',
    configDir: root,
    security: {
      ...base.security,
      externalScanners: [{
        name: 'gitleaks-history',
        enabled: true,
        required: true,
        image: gitleaks.image,
        command: ['git', '/workspace', '--report-format', 'json', '--report-path', '/output/gitleaks-history.json', '--redact', '--no-banner', '--config', '/workspace/.gitleaks.toml'],
        format: 'gitleaks',
        network: 'none',
        timeoutMs: 300000,
        reportPath: '/output/gitleaks-history.json',
      }],
    },
  };
  const runtime = sandboxRuntimeAvailable(config.security.sandbox);
  assert.ok(runtime.available, `Docker/Podman 不可用：${runtime.reason ?? 'unknown'}`);
  const runDir = path.join(temp, 'run');
  const outcomes = await runExternalScanners(config, { runDir, runtimeAvailable: true });
  assert.equal(outcomes.length, 1);
  assert.equal(outcomes[0].error, undefined, outcomes[0].error);
  assert.equal(outcomes[0].findings.length, 0, stringify(outcomes[0].findings));
  console.log(`PASS Gitleaks 真仓 Git 历史扫描：${outcomes[0].findings.length} 项发现`);
} finally {
  await rm(temp, { recursive: true, force: true });
}
