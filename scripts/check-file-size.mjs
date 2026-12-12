#!/usr/bin/env node
/**
 * 文件规模门禁（D-107）
 *
 * 现存大文件太多，不能一刀切要求「全部 ≤800 行」——那只会逼人拆分或造假。
 * 本门禁做两件事：
 *   1. 新增文件：核心目录 >800 行、非核心 >1200 行直接失败；
 *   2. 存量文件：以 docs/file-size-baseline.json 为上限，只许缩不许涨。
 * 存量债务先入账，再靠 P1 重构逐项消除；豁免必须登记在 docs/waivers.md。
 *
 * 用法：
 *   node scripts/check-file-size.mjs            # 校验
 *   node scripts/check-file-size.mjs --update   # 把当前行数写入基线（需人工确认）
 *   node scripts/check-file-size.mjs --list     # 只打印债务清单
 */
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const srcDir = path.join(root, 'src');
const baselinePath = path.join(root, 'docs', 'file-size-baseline.json');
const CORE_CAP = 800;
const OTHER_CAP = 1200;

const CORE_PREFIXES = [
  'src/run.ts',
  'src/config/',
  'src/report/',
  'src/adapters/',
  'src/verdict/',
  'src/baseline/',
  'src/spec/',
  'src/diff/',
  'src/cli/',
  'src/mcp/',
];

function isCore(rel) {
  return CORE_PREFIXES.some((prefix) => (prefix.endsWith('/') ? rel.startsWith(prefix) : rel === prefix));
}

function walk(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    const stat = statSync(full);
    if (stat.isDirectory()) out.push(...walk(full));
    else if (name.endsWith('.ts')) out.push(full);
  }
  return out;
}

/** 统计非空行，与既有台账（PowerShell Measure-Object -Line）保持同一口径。 */
function countLines(file) {
  const text = readFileSync(file, 'utf8');
  return text.split(/\r?\n/).filter((line) => line.trim().length > 0).length;
}

function collect() {
  const files = new Map();
  for (const file of walk(srcDir)) {
    const rel = path.relative(root, file).split(path.sep).join('/');
    files.set(rel, countLines(file));
  }
  return files;
}

function readBaseline() {
  if (!existsSync(baselinePath)) return null;
  return JSON.parse(readFileSync(baselinePath, 'utf8'));
}

function main() {
  const args = process.argv.slice(2);
  const update = args.includes('--update');
  const list = args.includes('--list');

  const files = collect();
  const baseline = readBaseline();

  if (update) {
    const entries = [...files.entries()]
      .filter(([, lines]) => lines > 400)
      .sort(([, a], [, b]) => b - a);
    const payload = {
      schema: 'eyeguard.file-size-baseline/1',
      measuredAt: new Date().toISOString(),
      rule: `新增文件：核心 >${CORE_CAP} 行失败，非核心 >${OTHER_CAP} 行失败；存量文件不超过本基线（均按非空行统计）`,
      files: Object.fromEntries(entries),
    };
    writeFileSync(baselinePath, `${JSON.stringify(payload, null, 2)}\n`);
    console.log(`[file-size] 已写入 ${path.relative(root, baselinePath)}（${entries.length} 个文件）`);
    return;
  }

  const debt = [...files.entries()].filter(([, lines]) => lines > CORE_CAP).sort(([, a], [, b]) => b - a);

  if (list) {
    console.log(`超过 ${CORE_CAP} 行的文件（${debt.length} 个）：`);
    for (const [file, lines] of debt) {
      console.log(`  ${String(lines).padStart(5)}  ${file}${isCore(file) ? '' : '（非核心）'}`);
    }
    return;
  }

  if (!baseline) {
    console.error('[file-size] 缺少 docs/file-size-baseline.json；先人工确认后运行 npm run size:update');
    process.exit(2);
  }

  const failures = [];
  for (const [file, lines] of files) {
    const floor = baseline.files?.[file];
    const cap = isCore(file) ? CORE_CAP : OTHER_CAP;
    if (typeof floor === 'number') {
      if (lines > floor) failures.push(`${file}：${lines} 行 > 基线 ${floor} 行（存量只许缩）`);
      continue;
    }
    if (lines > cap) {
      failures.push(`${file}：${lines} 行 > 新增文件上限 ${cap} 行（${isCore(file) ? '核心' : '非核心'}）`);
    }
  }

  for (const file of Object.keys(baseline.files ?? {})) {
    if (!files.has(file)) console.log(`[file-size] 基线中的文件已删除：${file}（可运行 --update 清理）`);
  }

  console.log('');
  console.log(`=== 文件规模门禁（核心 ≤${CORE_CAP} / 非核心 ≤${OTHER_CAP}，存量只缩不涨） ===`);
  console.log(`扫描 ${files.size} 个 src 文件；存量债务 ${debt.length} 个 >${CORE_CAP} 行`);

  if (failures.length > 0) {
    console.error('');
    console.error('文件规模门禁未通过：');
    for (const failure of failures.slice(0, 20)) console.error(`  - ${failure}`);
    if (failures.length > 20) console.error(`  … 共 ${failures.length} 项`);
    console.error('如需先拆文件，见 docs/depth-backlog.md 的 D-101/D-102/D-104。');
    process.exit(1);
  }

  console.log('文件规模门禁通过（无新增超限文件，存量未增长）。');
}

main();