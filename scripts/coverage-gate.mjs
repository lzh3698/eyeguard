#!/usr/bin/env node
/**
 * 全量覆盖率门禁（D-002 / D-003）
 *
 * 口径：只统计 `.tmp/test-build/src/**\/*.js`（即全部产品代码），
 * 不再使用硬编码的 13 个文件白名单；阈值以 docs/coverage-baseline.json 为下限，
 * 只许升不许降（ratchet）。
 *
 * 用法：
 *   node scripts/coverage-gate.mjs            # 跑测试 + 校验 ratchet
 *   node scripts/coverage-gate.mjs --update   # 重写基线（人工确认后）
 *   node scripts/coverage-gate.mjs --allow-drop=1.5
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const baselinePath = path.join(root, 'docs', 'coverage-baseline.json');
const include = '.tmp/test-build/src/**/*.js';
const testGlob = '.tmp/test-build/test/*.test.js';

function parseArgs(argv) {
  const options = { update: false, allowDrop: 0.5, quiet: false };
  for (const arg of argv) {
    if (arg === '--update') options.update = true;
    else if (arg === '--quiet') options.quiet = true;
    else if (arg.startsWith('--allow-drop=')) {
      const value = Number(arg.slice('--allow-drop='.length));
      if (!Number.isFinite(value) || value < 0) {
        console.error(`[coverage-gate] 非法 --allow-drop 值：${arg}`);
        process.exit(2);
      }
      options.allowDrop = value;
    } else if (arg === '--help' || arg === '-h') {
      console.log('用法: node scripts/coverage-gate.mjs [--update] [--allow-drop=0.5] [--quiet]');
      process.exit(0);
    } else {
      console.error(`[coverage-gate] 未知参数：${arg}`);
      process.exit(2);
    }
  }
  return options;
}

/** 去掉覆盖表格行首的 ℹ 标记，返回缩进与内容。 */
function splitIndent(raw) {
  const line = raw.replace(/^\u2139\s?/, '');
  const indent = line.length - line.trimStart().length;
  return { indent, text: line.trim() };
}

/**
 * 解析 node --experimental-test-coverage 的文本表格。
 * 目录行与文件行都存在 | 列；用 .js 后缀区分，用缩进重建层级。
 */
function parseCoverage(output) {
  const dirs = [];
  const files = new Map();
  let overall = null;

  for (const raw of output.split(/\r?\n/)) {
    if (!raw.includes('|')) continue;
    const { indent, text } = splitIndent(raw);
    const match = text.match(/^(.+?)\s*\|\s*([\d.]*)\s*\|\s*([\d.]*)\s*\|\s*([\d.]*)\s*\|/);
    if (!match) continue;
    const [, name, line, branch, funcs] = match;
    const trimmed = name.trim();
    if (!trimmed || /^-+$/.test(trimmed) || trimmed === 'file') continue;

    if (trimmed === 'all files') {
      overall = { line: Number(line), branch: Number(branch), function: Number(funcs) };
      continue;
    }

    if (!/\.js$/.test(trimmed)) {
      while (dirs.length && dirs[dirs.length - 1].indent >= indent) dirs.pop();
      dirs.push({ indent, name: trimmed });
      continue;
    }

    const parents = dirs.filter((dir) => dir.indent < indent).map((dir) => dir.name);
    const compiled = path.posix.join(...parents, trimmed);
    if (!compiled.startsWith('.tmp/test-build/src/')) continue;
    const source = compiled
      .slice('.tmp/test-build/'.length)
      .replace(/\.js$/, '.ts');
    files.set(source, {
      line: Number(line),
      branch: Number(branch),
      function: Number(funcs),
    });
  }

  return { overall, files };
}

function readBaseline() {
  if (!existsSync(baselinePath)) return null;
  try {
    return JSON.parse(readFileSync(baselinePath, 'utf8'));
  } catch (error) {
    console.error(`[coverage-gate] 基线文件无法解析：${error instanceof Error ? error.message : error}`);
    process.exit(2);
  }
}

function writeBaseline(parsed) {
  const payload = {
    schema: 'eyeguard.coverage-baseline/1',
    measuredAt: new Date().toISOString(),
    node: process.version,
    include,
    overall: parsed.overall,
    files: Object.fromEntries([...parsed.files.entries()].sort(([a], [b]) => a.localeCompare(b))),
  };
  writeFileSync(baselinePath, `${JSON.stringify(payload, null, 2)}\n`);
  console.log(`[coverage-gate] 已写入基线 ${path.relative(root, baselinePath)}（${Object.keys(payload.files).length} 个文件）`);
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  const args = [
    '--test',
    '--experimental-test-coverage',
    `--test-coverage-include=${include}`,
    '--test-reporter=spec',
    testGlob,
  ];

  console.log(`[coverage-gate] ${process.execPath} ${args.join(' ')}`);
  const result = spawnSync(process.execPath, args, {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    env: { ...process.env, NODE_OPTIONS: '' },
  });

  if (result.error) {
    console.error(`[coverage-gate] 无法启动测试：${result.error.message}`);
    process.exit(2);
  }
  if (!options.quiet) {
    process.stdout.write(result.stdout ?? '');
    process.stderr.write(result.stderr ?? '');
  } else {
    const summary = (result.stdout ?? '').split(/\r?\n/).filter((line) => /ℹ (tests|pass|fail)/.test(line));
    for (const line of summary) console.log(line);
  }

  if (result.status !== 0) {
    console.error('[coverage-gate] 测试未通过，覆盖率门禁不通过。');
    process.exit(result.status ?? 1);
  }

  const parsed = parseCoverage(result.stdout ?? '');
  if (!parsed.overall || Number.isNaN(parsed.overall.line)) {
    console.error('[coverage-gate] 未能从输出中解析覆盖率，请确认 Node 版本支持 --experimental-test-coverage。');
    process.exit(2);
  }
  if (parsed.files.size === 0) {
    console.error('[coverage-gate] 覆盖率为空：先运行 npm run build:test。');
    process.exit(2);
  }

  if (options.update) {
    writeBaseline(parsed);
    return;
  }

  const baseline = readBaseline();
  if (!baseline) {
    console.error('[coverage-gate] 缺少 docs/coverage-baseline.json；先人工确认后运行 npm run test:update-coverage。');
    process.exit(2);
  }

  const failures = [];
  const epsilon = 0.011;
  // 覆盖率在两次运行间会有约 0.1pp 抖动（V8 函数计数），总体阈值给 0.5pp 容差；
  // 单文件仍按 --allow-drop（默认 0.5pp）约束。
  const overallTolerance = Math.max(options.allowDrop, 0.5);

  for (const key of ['line', 'branch', 'function']) {
    const now = parsed.overall[key];
    const floor = baseline.overall?.[key];
    if (typeof floor !== 'number' || Number.isNaN(floor)) continue;
    if (now + overallTolerance + epsilon < floor) {
      failures.push(`总体${key === 'line' ? '行' : key === 'branch' ? '分支' : '函数'}覆盖 ${now.toFixed(2)}% 低于基线 ${floor.toFixed(2)}%`);
    }
  }

  const drops = [];
  for (const [file, floor] of Object.entries(baseline.files ?? {})) {
    if (!existsSync(path.join(root, file))) continue;
    const now = parsed.files.get(file) ?? { line: 0, branch: 0, function: 0 };
    const drop = floor.line - now.line;
    if (drop > options.allowDrop + epsilon) {
      drops.push({ file, from: floor.line, to: now.line, drop });
    }
  }
  if (drops.length > 0) {
    drops.sort((a, b) => b.drop - a.drop);
    failures.push(`${drops.length} 个文件行覆盖下降超过 ${options.allowDrop}pp`);
  }

  const overall = parsed.overall;
  console.log('');
  console.log('=== 覆盖率门禁（全 src 口径） ===');
  console.log(
    `总体：行 ${overall.line.toFixed(2)}% / 分支 ${overall.branch.toFixed(2)}% / 函数 ${overall.function.toFixed(2)}%` +
      `（基线 ${baseline.overall?.line?.toFixed?.(2) ?? '?'}% / ${baseline.overall?.branch?.toFixed?.(2) ?? '?'}% / ${baseline.overall?.function?.toFixed?.(2) ?? '?'}%）`,
  );
  console.log(`文件：${parsed.files.size} 个；基线 ${Object.keys(baseline.files ?? {}).length} 个`);

  if (drops.length > 0) {
    console.log('下降最多的文件：');
    for (const item of drops.slice(0, 10)) {
      console.log(`  - ${item.file}: ${item.from.toFixed(2)}% → ${item.to.toFixed(2)}%（-${item.drop.toFixed(2)}pp）`);
    }
  }

  if (failures.length > 0) {
    console.error('');
    console.error('覆盖率 ratchet 未通过：');
    for (const failure of failures) console.error(`  - ${failure}`);
    console.error('如确属预期（例如重构后有等价覆盖迁移），人工确认后运行 npm run test:update-coverage 更新基线。');
    process.exit(1);
  }

  console.log('覆盖率 ratchet 通过（不低于基线）。');
}

main();
