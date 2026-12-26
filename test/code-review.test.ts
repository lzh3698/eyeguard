import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  CODE_REVIEW_BOUNDARY,
  reviewCodeTarget,
} from '../src/code-review/engine.js';

async function withTemp(files: Record<string, string>, run: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'eyeguard-code-review-'));
  try {
    for (const [rel, content] of Object.entries(files)) {
      const target = path.join(dir, rel);
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, content, 'utf8');
    }
    await run(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test('code-review：干净代码零误报并返回 schema/边界', async () => {
  await withTemp({
    'package.json': JSON.stringify({ name: 'clean', dependencies: { 'used-pkg': '1.0.0' } }),
    'src/index.ts': `import { helper } from './helper.js';
import { run } from 'used-pkg';
export function main(value: number): number {
  return helper(value) + run();
}
`,
    'src/helper.ts': `export function helper(value: number): number {
  return value + 1;
}
`,
  }, async (dir) => {
    const report = await reviewCodeTarget(dir);
    assert.equal(report.schema, 'eyeguard.code-review/1');
    assert.equal(report.passed, true);
    assert.equal(report.verdictImpact, 'none');
    assert.equal(report.findings.length, 0);
    assert.equal(report.scannedFiles, 2);
    assert.equal(report.boundary, CODE_REVIEW_BOUNDARY);
  });
});

test('code-review：静态分析/污点/密钥脱敏/复杂度/重复/死代码全部检出', async () => {
  const complex = Array.from({ length: 12 }, (_, index) => `  if (x === ${index}) return ${index};`).join('\n');
  const duplicated = `export function a() {
  const one = 1;
  const two = 2;
  const three = 3;
  const four = 4;
  const five = 5;
  return one + two + three + four + five;
}
export function b() {
  const one = 1;
  const two = 2;
  const three = 3;
  const four = 4;
  const five = 5;
  return one + two + three + four + five;
}
`;
  await withTemp({
    'src/bad.ts': `export function run(db: any, input: string, id: string) {
  eval(input);
  db.query(\`SELECT * FROM users WHERE id = \${id}\`);
  return document.body.innerHTML;
}
export function render(el: any, name: string) {
  el.innerHTML = \`<b>\${name}</b>\`;
}
`,
    'src/secret.ts': "export const API_TOKEN = 'super-secret-code-value';\n",
    'src/catch.ts': 'export function parse(x: string) { try { return JSON.parse(x); } catch {} }\n',
    'src/complex.ts': `export function complex(x: number) {\n${complex}\n  return -1;\n}\n`,
    'src/duplicate.ts': duplicated,
    'src/dead.ts': "export function stop() {\n  return 1;\n  console.log('never');\n}\n",
    'src/unused.ts': "import { something } from './other.js';\nexport const value = 1;\n",
  }, async (dir) => {
    const report = await reviewCodeTarget(dir, { complexityThreshold: 10, duplicationMinLines: 5 });
    const rules = new Set(report.findings.map((finding) => finding.ruleId));
    for (const rule of [
      'CODE-DANGEROUS-EVAL',
      'CODE-SQL-INJECTION',
      'CODE-XSS-SINK',
      'CODE-HARDCODED-SECRET',
      'CODE-EMPTY-CATCH',
      'CODE-COMPLEXITY',
      'CODE-DUPLICATION',
      'CODE-DEAD-CODE',
    ]) {
      assert.ok(rules.has(rule), `缺少规则 ${rule}`);
    }
    const deadCount = report.findings.filter((finding) => finding.ruleId === 'CODE-DEAD-CODE').length;
    assert.ok(deadCount >= 2);
    const serialized = JSON.stringify(report);
    assert.equal(serialized.includes('super-secret-code-value'), false);
    assert.ok(report.findings.filter((finding) => finding.ruleId === 'CODE-HARDCODED-SECRET').every((finding) => finding.evidence.includes('[REDACTED')));
    assert.equal(report.verdictImpact, 'blocked');
  });
});

test('code-review：API 兼容基线删除导出、依赖可达性与外部工具失败可见', async () => {
  await withTemp({
    'package.json': JSON.stringify({ name: 'deps', dependencies: { 'unused-dep': '1.0.0' } }),
    'src/index.ts': "import { x } from 'missing-pkg';\nexport const kept = 1;\nexport const y = x;\n",
  }, async (dir) => {
    const baseline = await mkdtemp(path.join(os.tmpdir(), 'eyeguard-code-baseline-'));
    try {
      await mkdir(path.join(baseline, 'src'), { recursive: true });
      await writeFile(path.join(baseline, 'src', 'index.ts'), 'export const kept = 1;\nexport function removedFn() {}\n', 'utf8');
      const report = await reviewCodeTarget(dir, {
        baselineDir: baseline,
        externalTools: [{ name: 'missing-tool', command: 'definitely-missing-tool-xyz --check' }],
      });
      const rules = new Set(report.findings.map((finding) => finding.ruleId));
      assert.ok(rules.has('CODE-API-REMOVED'));
      assert.ok(rules.has('CODE-DEP-MISSING'));
      assert.ok(rules.has('CODE-DEP-UNUSED'));
      assert.ok(rules.has('CODE-TOOL-FAILED'));
      assert.equal(report.tools.length, 1);
      assert.equal(report.tools[0]!.status, 'unavailable');
      assert.equal(report.verdictImpact, 'blocked');
    } finally {
      await rm(baseline, { recursive: true, force: true });
    }
  });
});
