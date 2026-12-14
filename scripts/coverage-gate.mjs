#!/usr/bin/env node
/**
 * 全量覆盖率门禁（D-002 / D-003）
 *
 * 口径：以 `src` 下所有 TypeScript 源文件为分母（含从未被加载的文件，按 0% 计），
 * 用 NODE_V8_COVERAGE 采集单测真实执行覆盖，再用 c8 依据 source map 映射回源码。
 * 阈值来自 docs/coverage-baseline.json，只许升不许降（ratchet）。
 *
 * 为什么不用 node --experimental-test-coverage 的文本表：
 *   文本表按行计数包含空行/注释行，且无法与验收套件的覆盖合并；
 *   c8 的 istanbul 行口径只统计有语句的行，unit / acceptance / merged 三列同源可比。
 *
 * 用法：
 *   node scripts/coverage-gate.mjs               # 跑单测 + 校验 ratchet
 *   node scripts/coverage-gate.mjs --update      # 人工确认后重写基线
 *   node scripts/coverage-gate.mjs --allow-drop=1.5
 *   node scripts/coverage-gate.mjs --keep        # 保留 .tmp/v8cov-unit 原始数据
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const baselinePath = path.join(root, 'docs', 'coverage-baseline.json');
const rawDir = path.join(root, '.tmp', 'v8cov-unit');
const reportDir = path.join(root, '.tmp', 'cov-report-unit');
const c8bin = path.join(root, 'node_modules', 'c8', 'bin', 'c8.js');
const testGlob = '.tmp/test-build/test/*.test.js';

function parseArgs(argv) {
  const options = { update: false, allowDrop: 0.5, quiet: false, keep: false };
  for (const arg of argv) {
    if (arg === '--update') options.update = true;
    else if (arg === '--quiet') options.quiet = true;
    else if (arg === '--keep') options.keep = true;
    else if (arg.startsWith('--allow-drop=')) {
      const value = Number(arg.slice('--allow-drop='.length));
      if (!Number.isFinite(value) || value < 0) {
        console.error(`[coverage-gate] 非法 --allow-drop 值：${arg}`);
        process.exit(2);
      }
      options.allowDrop = value;
    } else if (arg === '--help' || arg === '-h') {
      console.log('用法: node scripts/coverage-gate.mjs [--update] [--allow-drop=0.5] [--quiet] [--keep]');
      process.exit(0);
    } else {
      console.error(`[coverage-gate] 未知参数：${arg}`);
      process.exit(2);
    }
  }
  return options;
}

function pct(covered, total) {
  if (!total) return null;
  return Number(((covered / total) * 100).toFixed(2));
}

/** 汇总 coverage-summary.json：只保留 src/ 下文件，并按 covered/total 求和。 */
function summarize(summary) {
  const totals = {
    line: { covered: 0, total: 0 },
    branch: { covered: 0, total: 0 },
    function: { covered: 0, total: 0 },
  };
  const files = new Map();

  for (const [file, data] of Object.entries(summary)) {
    if (file === 'total') continue;
    const rel = path.relative(root, path.resolve(file)).split(path.sep).join('/');
    if (!rel.startsWith('src/')) continue;
    const entry = {
      line: pct(data.lines?.covered ?? 0, data.lines?.total ?? 0),
      branch: pct(data.branches?.covered ?? 0, data.branches?.total ?? 0),
      function: pct(data.functions?.covered ?? 0, data.functions?.total ?? 0),
    };
    files.set(rel, entry);
    totals.line.covered += data.lines?.covered ?? 0;
    totals.line.total += data.lines?.total ?? 0;
    totals.branch.covered += data.branches?.covered ?? 0;
    totals.branch.total += data.branches?.total ?? 0;
    totals.function.covered += data.functions?.covered ?? 0;
    totals.function.total += data.functions?.total ?? 0;
  }

  return {
    overall: {
      line: pct(totals.line.covered, totals.line.total),
      branch: pct(totals.branch.covered, totals.branch.total),
      function: pct(totals.function.covered, totals.function.total),
    },
    files,
  };
}

function runTests() {
  rmSync(rawDir, { recursive: true, force: true });
  mkdirSync(rawDir, { recursive: true });
  const env = { ...process.env, NODE_V8_COVERAGE: rawDir };
  delete env.NODE_OPTIONS;
  const result = spawnSync(process.execPath, ['--test', '--test-reporter=dot', testGlob], {
    cwd: root,
    env,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  const text = `${result.stdout ?? ''}${result.stderr ?? ''}`;
  if (result.status !== 0) {
    process.stdout.write(text);
    console.error(`[coverage-gate] 单测未通过（exit ${result.status ?? 1}）。`);
    process.exit(result.status ?? 1);
  }
  return text
    .split(/\r?\n/)
    .filter((line) => /^ℹ (tests|pass|fail|cancelled|skipped|duration_ms)/.test(line));
}

function runC8(quiet) {
  if (!existsSync(c8bin)) {
    console.error('[coverage-gate] 未安装 c8：请运行 npm install -D c8');
    process.exit(2);
  }
  rmSync(reportDir, { recursive: true, force: true });
  const result = spawnSync(
    process.execPath,
    [
      c8bin,
      'report',
      `--temp-directory=${rawDir}`,
      '--reporter=json-summary',
      `--report-dir=${reportDir}`,
      '--all',
      '--src=src',
    ],
    { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
  );
  if (result.status !== 0) {
    console.error('[coverage-gate] c8 report 失败：');
    console.error(`${result.stdout ?? ''}${result.stderr ?? ''}`);
    process.exit(2);
  }
  const summaryPath = path.join(reportDir, 'coverage-summary.json');
  if (!existsSync(summaryPath)) {
    console.error(`[coverage-gate] 未生成 ${summaryPath}`);
    process.exit(2);
  }
  if (!quiet) {
    const { overall } = summarize(JSON.parse(readFileSync(summaryPath, 'utf8')));
    console.log(
      `[coverage-gate] 全 src 口径：行 ${overall.line?.toFixed(2)}% / 分支 ${overall.branch?.toFixed(2)}% / 函数 ${overall.function?.toFixed(2)}%`,
    );
  }
  return JSON.parse(readFileSync(summaryPath, 'utf8'));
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
    schema: 'eyeguard.coverage-baseline/2',
    measuredAt: new Date().toISOString(),
    platform: process.platform,
    node: process.version,
    tool: 'c8@12 (NODE_V8_COVERAGE)',
    scope: 'src/**/*.ts（含未加载文件，按 0% 计）',
    overall: parsed.overall,
    files: Object.fromEntries([...parsed.files.entries()].sort(([a], [b]) => a.localeCompare(b))),
  };
  writeFileSync(baselinePath, `${JSON.stringify(payload, null, 2)}\n`);
  console.log(`[coverage-gate] 已写入基线 ${path.relative(root, baselinePath)}（${parsed.files.size} 个文件）`);
}

function main() {
  const options = parseArgs(process.argv.slice(2));

  console.log('[coverage-gate] 采集单测覆盖（NODE_V8_COVERAGE + c8）');
  const testSummary = runTests();
  for (const line of testSummary) console.log(line);

  const parsed = summarize(runC8(options.quiet));

  if (parsed.files.size === 0) {
    console.error('[coverage-gate] 覆盖率为空：先运行 npm run build:test。');
    process.exit(2);
  }
  if (parsed.overall.line === null) {
    console.error('[coverage-gate] 未能计算行覆盖，请检查 c8 输出。');
    process.exit(2);
  }

  if (options.update) {
    writeBaseline(parsed);
    if (!options.keep) rmSync(rawDir, { recursive: true, force: true });
    return;
  }

  const baseline = readBaseline();
  if (!baseline) {
    console.error('[coverage-gate] 缺少 docs/coverage-baseline.json；先人工确认后运行 npm run test:update-coverage。');
    process.exit(2);
  }

  const epsilon = 0.011;
  const failures = [];
  for (const key of ['line', 'branch', 'function']) {
    const now = parsed.overall[key];
    const floor = baseline.overall?.[key];
    if (typeof floor !== 'number' || Number.isNaN(floor) || now === null) continue;
    if (now + options.allowDrop + epsilon < floor) {
      const label = key === 'line' ? '行' : key === 'branch' ? '分支' : '函数';
      failures.push(`总体${label}覆盖 ${now.toFixed(2)}% 低于基线 ${floor.toFixed(2)}%`);
    }
  }

  // 平台专用分支（process.platform）无法跨平台互相覆盖：基线在哪个平台录制，就只在该平台
  // 做单文件 ratchet；其他平台只校验总体覆盖率，避免把平台差异误判为覆盖率回退。
  const baselinePlatform = typeof baseline.platform === 'string' ? baseline.platform : null;
  const enforceFileRatchet = baselinePlatform === null || baselinePlatform === process.platform;
  const drops = [];
  if (enforceFileRatchet) {
    for (const [file, floor] of Object.entries(baseline.files ?? {})) {
      if (!existsSync(path.join(root, file))) continue;
      const now = parsed.files.get(file)?.line ?? 0;
      const drop = (floor.line ?? 0) - now;
      if (drop > options.allowDrop + epsilon) {
        drops.push({ file, from: floor.line, to: now, drop });
      }
    }
  }
  if (drops.length > 0) {
    drops.sort((a, b) => b.drop - a.drop);
    failures.push(`${drops.length} 个文件行覆盖下降超过 ${options.allowDrop}pp`);
  }

  const overall = parsed.overall;
  console.log('');
  console.log('=== 覆盖率门禁（全 src 口径，c8） ===');
  console.log(
    `总体：行 ${overall.line.toFixed(2)}% / 分支 ${overall.branch?.toFixed(2) ?? '?'}% / 函数 ${overall.function?.toFixed(2) ?? '?'}%` +
      `（基线 ${baseline.overall?.line?.toFixed?.(2) ?? '?'}% / ${baseline.overall?.branch?.toFixed?.(2) ?? '?'}% / ${baseline.overall?.function?.toFixed?.(2) ?? '?'}%）`,
  );
  console.log(`文件：${parsed.files.size} 个；基线 ${Object.keys(baseline.files ?? {}).length} 个`);
  if (!enforceFileRatchet) {
    console.log(`当前平台 ${process.platform} 与基线平台 ${baselinePlatform} 不同：只校验总体覆盖率，跳过单文件 ratchet（平台专用分支无法跨平台互相比对）。`);
  }

  if (drops.length > 0) {
    console.log('下降最多的文件：');
    for (const item of drops.slice(0, 10)) {
      console.log(`  - ${item.file}: ${item.from.toFixed(2)}% → ${item.to.toFixed(2)}%（-${item.drop.toFixed(2)}pp）`);
    }
  }

  if (!options.keep) rmSync(rawDir, { recursive: true, force: true });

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