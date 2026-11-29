import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { add, clamp, normalize, referenceUnique } from './lib.mjs';

const bugMode = process.argv.includes('--bug');
const failures = [];

function check(kind, condition, message) {
  if (!condition) failures.push({ kind, message });
}

function buggyClamp(value, min, max) {
  if (bugMode && value > max) return max + 1;
  return clamp(value, min, max);
}

let seed = 20261117;
function random() {
  seed = (seed * 1664525 + 1013904223) % 4294967296;
  return seed / 4294967296;
}

for (let i = 0; i < 40; i += 1) {
  const a = Math.floor(random() * 2000) - 1000;
  const b = Math.floor(random() * 2000) - 1000;
  check('unit', add(a, b) === a + b, `add(${a}, ${b})`);
}

for (const [values, expectedLength] of [
  [[1, 2, 2, 3, 1], 3],
  [[], 0],
  [['a', 'b', 'a', 'c'], 3],
]) {
  check('unit', normalize(values).length === expectedLength, `normalize(${JSON.stringify(values)})`);
}

for (let i = 0; i < 300; i += 1) {
  const min = Math.floor(random() * 100) - 50;
  const max = min + Math.floor(random() * 100);
  const value = Math.floor(random() * 400) - 200;
  const result = buggyClamp(value, min, max);
  check(
    'property',
    result >= min && result <= max,
    `clamp(${value}, ${min}, ${max}) = ${result} 越界`,
  );
}

for (let i = 0; i < 200; i += 1) {
  const length = Math.floor(random() * 30);
  const values = Array.from({ length }, () => Math.floor(random() * 8));
  const result = normalize(values);
  check(
    'fuzz',
    result.length === new Set(values).size && new Set(result).size === result.length,
    `normalize 结果去重失败：${JSON.stringify(values)}`,
  );
}

for (let i = 0; i < 300; i += 1) {
  const length = Math.floor(random() * 30);
  const values = Array.from({ length }, () => Math.floor(random() * 8));
  const actual = normalize(values);
  const expected = referenceUnique(values);
  check(
    'differential',
    JSON.stringify(actual) === JSON.stringify(expected),
    `差分不一致：${JSON.stringify(values)}`,
  );
}

const iterations = 50000;
const benchStart = process.hrtime.bigint();
let sink = 0;
for (let i = 0; i < iterations; i += 1) sink += buggyClamp(i, 0, iterations);
const benchMs = Number(process.hrtime.bigint() - benchStart) / 1e6;
const opsPerSec = Math.round(iterations / (benchMs / 1000));
check('benchmark', opsPerSec >= 10000, `clamp 吞吐 ${opsPerSec} ops/s 低于 10000`);

const kinds = ['unit', 'property', 'fuzz', 'differential'];
const report = {
  suite: 'library-demo',
  bug_mode: bugMode,
  total: 40 + 3 + 300 + 200 + 300,
  passed: 0,
  failed: failures.length,
  unit: { cases: 43, failures: failures.filter((item) => item.kind === 'unit').length },
  property: { cases: 300, failures: failures.filter((item) => item.kind === 'property').length },
  fuzz: { cases: 200, failures: failures.filter((item) => item.kind === 'fuzz').length },
  differential: { cases: 300, failures: failures.filter((item) => item.kind === 'differential').length },
  benchmark: { iterations, ops_per_sec: opsPerSec, threshold: 10000 },
  failures: failures.slice(0, 20),
  kinds,
  generated_at: new Date().toISOString(),
};
report.passed = report.total - report.failed;

const reportPath = process.env.EYEGUARD_LIBRARY_REPORT_PATH ?? path.join(process.cwd(), 'reports/library-report.json');
if (process.argv.includes('--no-report')) {
  console.log('library-demo: 故意跳过报告写入（报告契约测试）');
  process.exit(0);
}
await mkdir(path.dirname(reportPath), { recursive: true });
await writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');

console.log(`library-demo: ${report.passed}/${report.total} 通过，失败 ${report.failed}，benchmark ${opsPerSec} ops/s，sink=${sink > 0}`);
if (report.failed > 0) process.exitCode = 1;
