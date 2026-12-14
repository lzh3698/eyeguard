// D-213 断言质量抽查：对编译后的实现做单点变异（删除一条校验的 throw），
// 运行对应测试文件；测试必须失败（变异被杀）。变异只作用于 .tmp/test-build，
// 每个用例前后恢复原文件。用法：npm run build:test && node scripts/assertion-audit.mjs [数量] [种子]
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const root = path.resolve(import.meta.dirname, '..');
const buildDir = path.join(root, '.tmp', 'test-build');
const testDir = path.join(buildDir, 'test');
const count = Number(process.argv[2] ?? 50);
const seed = Number(process.argv[3] ?? 20261214);

const targets = [
  { src: 'src/config/actions.js', tests: ['config-actions.test.js'] },
  { src: 'src/config/template.js', tests: ['config-actions.test.js'] },
  { src: 'src/config/primitives.js', tests: ['config-actions.test.js', 'config-adapters.test.js', 'config-security.test.js'] },
  { src: 'src/config/adapters.js', tests: ['config-adapters.test.js'] },
  { src: 'src/config/security.js', tests: ['config-security.test.js'] },
  { src: 'src/config/joint.js', tests: ['config-submodules.test.js'] },
  { src: 'src/config/web.js', tests: ['config-submodules.test.js'] },
  { src: 'src/config/scenes.js', tests: ['config-submodules.test.js'] },
  { src: 'src/config/vision.js', tests: ['config-submodules.test.js'] },
  { src: 'src/config/vision-provider.js', tests: ['config-submodules.test.js'] },
  { src: 'src/config/load.js', tests: ['config-load-branches.test.js'] },
];

if (!existsSync(buildDir)) {
  console.error('缺少 .tmp/test-build，请先运行 npm run build:test');
  process.exit(2);
}

const candidates = [];
for (const target of targets) {
  const abs = path.join(buildDir, target.src);
  const lines = readFileSync(abs, 'utf8').split('\n');
  lines.forEach((line, index) => {
    if (!/^\s*throw new ConfigError\(/.test(line)) return;
    candidates.push({ ...target, abs, index, line: line.trim() });
  });
}

function mulberry32(a) {
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const random = mulberry32(seed);
for (let i = candidates.length - 1; i > 0; i -= 1) {
  const j = Math.floor(random() * (i + 1));
  [candidates[i], candidates[j]] = [candidates[j], candidates[i]];
}
const sample = candidates.slice(0, Math.min(count, candidates.length));

const rows = [];
let killed = 0;
for (const [i, item] of sample.entries()) {
  const original = readFileSync(item.abs, 'utf8');
  const lines = original.split('\n');
  lines[item.index] = lines[item.index].replace('throw new ConfigError(', 'new ConfigError(');
  try {
    writeFileSync(item.abs, lines.join('\n'));
    let dead = false;
    let killer;
    for (const test of item.tests) {
      const result = spawnSync(
        process.execPath,
        ['--test', '--test-reporter=dot', path.join(testDir, test)],
        { cwd: root, encoding: 'utf8', timeout: 120000, maxBuffer: 16 * 1024 * 1024 },
      );
      if (result.status !== 0) {
        dead = true;
        killer = test;
        break;
      }
    }
    if (dead) killed += 1;
    rows.push({
      id: i + 1,
      file: item.src,
      line: item.index + 1,
      validation: item.line.slice(0, 110),
      tests: item.tests,
      killer,
      dead,
      detail: dead ? '测试失败（变异被杀）' : '测试仍通过（存活）',
    });
  } finally {
    writeFileSync(item.abs, original);
  }
}

const survivors = rows.filter((row) => !row.dead);
const summary = `样本 ${rows.length} 个，变异被杀 ${killed} 个，存活 ${survivors.length} 个，存活率 ${((survivors.length / rows.length) * 100).toFixed(1)}%`;
const reportLines = [
  summary,
  '',
  '| # | 文件:行 | 被删除的校验（截断） | 测试文件 | 结果 |',
  '| --- | --- | --- | --- | --- |',
];
for (const row of rows) {
  const test = row.killer ?? row.tests[0];
  reportLines.push(`| ${row.id} | \`${row.file}:${row.line}\` | ${row.validation.replaceAll('|', '\\|')} | \`${test}\` | ${row.dead ? '被杀' : '**存活**'} |`);
}
writeFileSync(path.join(root, '.tmp', 'assertion-audit.md'), `${reportLines.join('\n')}\n`, 'utf8');
console.log(summary);
for (const row of survivors) {
  console.log(`存活 #${row.id} ${row.file}:${row.line} ${row.validation}`);
}
