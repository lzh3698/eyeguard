import test from 'node:test';
import assert from 'node:assert/strict';

import {
  CONFIG_TEMPLATE,
  configTemplateForProfile,
  RELEASE_EXTERNAL_SCANNER_PRESETS,
  RELEASE_REQUIRED_SCANNERS,
} from '../src/config/load.js';

test('configTemplateForProfile：非 release 原样返回标准模板', () => {
  assert.equal(configTemplateForProfile('standard'), CONFIG_TEMPLATE);
});

test('configTemplateForProfile：release 写入强制安全、覆盖与零预算', () => {
  const release = configTemplateForProfile('release');
  assert.notEqual(release, CONFIG_TEMPLATE);
  assert.match(release, /profile: release/);
  assert.match(release, /security:[\s\S]*enabled: true[\s\S]*mode: enforce/);
  assert.ok(release.includes(`required_scanners: [${RELEASE_REQUIRED_SCANNERS.join(', ')}]`));
  assert.match(release, /external_scanners:/);
  assert.ok(release.includes(`exceptions_path: .eyeguard/security-exceptions.json`));
  assert.match(release, /memory_mb: 2048[\s\S]*cpus: 2[\s\S]*pids_limit: 256/);
  assert.match(release, /max_deterministic_failures: 0[\s\S]*max_cost_usd: 0/);
  for (const preset of Object.keys(RELEASE_EXTERNAL_SCANNER_PRESETS)) {
    assert.ok(release.includes(preset), `release 模板缺少外置扫描器：${preset}`);
  }
  assert.ok(!release.includes('security:                     # 默认关闭'));
});
