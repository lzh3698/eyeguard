import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

import {
  generateSbom,
  inventoryDependencies,
  scanDependencies,
  scanLicenses,
  versionLessThan,
} from '../src/security/supply-chain.js';
import type { Config, SecurityDependencyDatabaseConfig } from '../src/types.js';

function inventory(files: Array<[string, string]>) {
  return {
    files: files.map(([relativePath, content]) => ({ relativePath, absolutePath: `/tmp/${relativePath}`, content })),
    errors: [],
    truncated: false,
  };
}

function dep(overrides: Record<string, unknown> = {}) {
  return {
    ecosystem: 'npm',
    name: 'pkg',
    version: '1.0.0',
    sourceFile: 'package-lock.json',
    direct: true,
    purl: 'pkg:npm/pkg@1.0.0',
    ...overrides,
  } as never;
}

function configWithLicensePolicy(policy: Partial<Config['security']['licensePolicy']>): Config {
  return {
    project: 'p',
    security: {
      licensePolicy: {
        allowed: [],
        denied: [],
        review: [],
        failOnUnknown: false,
        ...policy,
      },
    },
  } as unknown as Config;
}

const MANIFESTS: Array<[string, string]> = [
  ['package-lock.json', JSON.stringify({
    name: 'app',
    lockfileVersion: 3,
    packages: {
      '': { name: 'app', version: '1.0.0', dependencies: { 'left-pad': '^1.3.0', '@scope/pkg': '2.0.0' } },
      'node_modules/left-pad': { version: '1.3.0', license: 'MIT' },
      'node_modules/@scope/pkg': { version: '2.0.0', license: 'Apache-2.0' },
    },
  })],
  ['requirements.txt', 'Flask==2.0.0\n'],
  ['Cargo.lock', '[[package]]\nname = "serde"\nversion = "1.0.0"\n'],
  ['go.mod', 'module example.com/app\n\ngo 1.22\n\nrequire github.com/foo/bar v1.2.3\n'],
  ['packages.lock.json', JSON.stringify({
    version: 1,
    dependencies: {
      'net8.0': {
        'Newtonsoft.Json': { type: 'Direct', requested: '[13.0.1, )', resolved: '13.0.1', contentHash: 'abc' },
      },
    },
  })],
  ['composer.lock', JSON.stringify({
    packages: [{ name: 'vendor/package', version: '1.0.0', license: ['MIT'] }],
    'packages-dev': [],
  })],
  ['Gemfile.lock', 'GEM\n  remote: https://rubygems.org/\n  specs:\n    rails (7.0.0)\n\nPLATFORMS\n  ruby\n'],
  ['pom.xml', '<project><modelVersion>4.0.0</modelVersion><groupId>g</groupId><artifactId>a</artifactId><version>1.0.0</version><dependencies><dependency><groupId>org.example</groupId><artifactId>lib</artifactId><version>2.0.0</version></dependency></dependencies></project>'],
];

test('依赖清单：8 个生态都生成规范 purl，并保留许可证与直接依赖标记', () => {
  const result = inventoryDependencies('p', inventory(MANIFESTS));
  const byEcosystem = new Map(result.dependencies.map((item) => [item.ecosystem, item]));

  assert.equal(result.supported, true);
  assert.equal(result.errors.length, 0);
  assert.deepEqual([...byEcosystem.keys()].sort(), ['cargo', 'composer', 'gem', 'go', 'maven', 'npm', 'nuget', 'pypi']);

  const scoped = result.dependencies.find((item) => item.ecosystem === 'npm' && item.name === '@scope/pkg');
  assert.equal(scoped?.purl, 'pkg:npm/%40scope/pkg@2.0.0');
  assert.equal(scoped?.license, 'Apache-2.0');
  assert.equal(byEcosystem.get('pypi')?.purl, 'pkg:pypi/Flask@2.0.0');
  assert.equal(byEcosystem.get('cargo')?.purl, 'pkg:cargo/serde@1.0.0');
  assert.equal(byEcosystem.get('go')?.purl, 'pkg:golang/github.com/foo/bar@1.2.3');
  assert.equal(byEcosystem.get('go')?.version, '1.2.3');
  assert.equal(byEcosystem.get('nuget')?.purl, 'pkg:nuget/Newtonsoft.Json@13.0.1');
  assert.equal(byEcosystem.get('nuget')?.direct, true);
  assert.equal(byEcosystem.get('composer')?.purl, 'pkg:composer/vendor/package@1.0.0');
  assert.equal(byEcosystem.get('gem')?.purl, 'pkg:gem/rails@7.0.0');
  assert.equal(byEcosystem.get('maven')?.purl, 'pkg:maven/org.example/lib@2.0.0');
});

test('SBOM：同一 purl 多来源合并，许可证冲突显式标记', () => {
  const sbom = generateSbom({ project: 'p' } as Config, [
    dep({ sourceFile: 'a/package-lock.json', license: 'MIT', direct: false }),
    dep({ sourceFile: 'b/package-lock.json', license: 'Apache-2.0', direct: true }),
    dep({ sourceFile: 'a/package-lock.json', license: 'MIT', direct: false }),
  ]);
  const components = sbom.components as Array<Record<string, unknown>>;

  assert.equal(components.length, 1);
  const component = components[0]!;
  assert.equal(component.purl, 'pkg:npm/pkg@1.0.0');
  assert.equal((component.licenses as unknown[]).length, 2);
  const properties = component.properties as Array<{ name: string; value: string }>;
  assert.equal(properties.filter((item) => item.name === 'eyeguard:source').length, 2);
  assert.equal(properties.find((item) => item.name === 'eyeguard:direct')?.value, 'true');
  const conflict = properties.find((item) => item.name === 'eyeguard:license-conflict');
  assert.ok(conflict);
  assert.match(conflict.value, /Apache-2\.0/);
  assert.match(conflict.value, /MIT/);
});

test('许可证扫描：允许/禁止/复核/未知与失败闭合', () => {
  const config = configWithLicensePolicy({
    allowed: ['MIT', 'Apache-2.0'],
    denied: ['GPL-3.0'],
    review: ['MPL-2.0'],
  });
  const dependencies = [
    dep({ name: 'mit', license: 'MIT' }),
    dep({ name: 'apache', license: 'Apache-2.0' }),
    dep({ name: 'gpl', license: 'GPL-3.0' }),
    dep({ name: 'mpl', license: 'MPL-2.0' }),
    dep({ name: 'mixed', license: 'MIT OR GPL-3.0' }),
    dep({ name: 'unknown', license: 'Custom-1.0' }),
    dep({ name: 'broken', license: '(MIT' }),
  ];
  const outcome = scanLicenses(config, inventory([]), dependencies);
  const rules = outcome.findings.map((item) => item.ruleId).sort();

  assert.ok(rules.includes('license.denied'));
  assert.ok(rules.includes('license.review-required'));
  assert.ok(rules.includes('license.unknown'));
  assert.equal(rules.filter((item) => item === 'license.denied').length, 2);

  const failing = scanLicenses(configWithLicensePolicy({ failOnUnknown: true }), inventory([]), [
    dep({ name: 'unknown', license: 'Custom-1.0' }),
  ]);
  assert.match(failing.error ?? '', /未知许可证/);
  assert.equal(failing.findings.some((item) => item.ruleId === 'license.unknown'), false);
});

test('许可证扫描：package.json 根许可证缺失时形成 unknown 条目', () => {
  const config = configWithLicensePolicy({ allowed: ['MIT'] });
  const withLicense = scanLicenses(config, inventory([['package.json', JSON.stringify({ license: 'MIT' })]]), []);
  assert.equal(withLicense.findings.length, 0);

  const missing = scanLicenses(configWithLicensePolicy({ failOnUnknown: true }), inventory([['package.json', '{}']]), []);
  assert.match(missing.error ?? '', /未知许可证/);
});

test('内置漏洞库：低于修复版本命中，非标准版本失败闭合', async () => {
  const result = inventoryDependencies('p', inventory([['package-lock.json', JSON.stringify({
    name: 'app',
    lockfileVersion: 3,
    packages: {
      '': { name: 'app', version: '1.0.0' },
      'node_modules/lodash': { version: '4.17.20' },
      'node_modules/express': { version: '4.19.3' },
    },
  })]]));
  const outcome = await scanDependencies(result);
  assert.ok(outcome.findings.some((item) => item.ruleId === 'dependency.cve-2021-23337'));
  assert.equal(outcome.error, undefined);

  const unparsed = await scanDependencies({
    dependencies: [dep({ name: 'lodash', version: 'latest', purl: 'pkg:npm/lodash@latest' })],
    supported: true,
    errors: [],
  } as never);
  assert.match(unparsed.error ?? '', /无法与已修复版本/);
});

function startServer(handler: http.RequestListener): Promise<{ url: string; close: () => Promise<void> }> {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = address && typeof address === 'object' ? address.port : 0;
      resolve({
        url: `http://127.0.0.1:${port}`,
        close: () => new Promise<void>((done) => server.close(() => done())),
      });
    });
  });
}

function osvConfig(url: string, overrides: Partial<SecurityDependencyDatabaseConfig> = {}): SecurityDependencyDatabaseConfig {
  return { mode: 'osv', endpoint: url, timeoutMs: 2000, maxQueries: 50, ...overrides };
}

function osvInventory(versions: string[]) {
  return {
    dependencies: versions.map((version, index) => dep({
      name: `pkg-${index}`,
      version,
      purl: `pkg:npm/pkg-${index}@${version}`,
    })),
    supported: true,
    errors: [],
  } as never;
}

test('OSV：详情查询失败时仍按漏洞 ID 闭合，不静默丢弃', async () => {
  const server = await startServer((request, response) => {
    if (request.url === '/v1/querybatch') {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ results: [{ vulns: [{ id: 'OSV-TEST-1' }] }] }));
      return;
    }
    response.writeHead(500);
    response.end('detail failed');
  });
  try {
    const outcome = await scanDependencies(osvInventory(['4.17.20']), osvConfig(server.url));
    assert.ok(outcome.findings.some((item) => item.ruleId === 'dependency.osv.osv-test-1'));
    assert.match(outcome.error ?? '', /部分查询失败/);
    assert.equal((outcome.data as Record<string, unknown>).database, 'osv');
  } finally {
    await server.close();
  }
});

test('OSV：批量查询全部失败、预算截断与不可查询版本都显式报错', async () => {
  const failing = await startServer((_request, response) => {
    response.writeHead(500);
    response.end('batch failed');
  });
  try {
    const outcome = await scanDependencies(osvInventory(['1.0.0']), osvConfig(failing.url));
    assert.match(outcome.error ?? '', /HTTP 500/);
    assert.equal((outcome.data as Record<string, unknown>).failedBatches, 1);
  } finally {
    await failing.close();
  }

  const empty = await startServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ results: [] }));
  });
  try {
    const budget = await scanDependencies(osvInventory(['1.0.0', '2.0.0']), osvConfig(empty.url, { maxQueries: 1 }));
    assert.match(budget.error ?? '', /max_queries=1/);
    assert.equal((budget.data as Record<string, unknown>).budgetSkipped, 1);
  } finally {
    await empty.close();
  }

  const unparseable = await scanDependencies(osvInventory(['latest']), osvConfig('http://127.0.0.1:1'));
  assert.match(unparseable.error ?? '', /均无法用于 OSV 实时查询/);
  assert.ok(versionLessThan('latest', '1.0.0') === null);
});
