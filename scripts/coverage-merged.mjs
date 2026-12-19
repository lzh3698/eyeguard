#!/usr/bin/env node
/**
 * 合并覆盖率（D-004）
 *
 * 现有 `scripts/coverage-gate.mjs` 只统计单测（node --test 的插桩）；
 * 验收套件 spawn 真实 CLI，跑的是 `dist/`，此前完全没有计入覆盖率。
 *
 * 本脚本用 NODE_V8_COVERAGE 采集三份原始覆盖：
 *   1. 单测（.tmp/test-build）
 *   2. 验收套件（dist）
 *   3. 两者合并
 * 再用 c8 依据 source map 映射回 `src` 下的 TypeScript 源文件，输出三列对照。
 *
 * 用法：
 *   node scripts/coverage-merged.mjs                     # 默认 p0 + adapters
 *   node scripts/coverage-merged.mjs --suites=p0,p1,p2a  # 指定验收套件
 *   node scripts/coverage-merged.mjs --skip-unit         # 只跑验收
 *   node scripts/coverage-merged.mjs --skip-build         # 复用已有 dist/.tmp/test-build
 *   node scripts/coverage-merged.mjs --update             # 写入 merged 基线
 */
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = path.join(root, '.tmp');
const dirs = {
  unit: path.join(tmp, 'v8cov-unit'),
  acceptance: path.join(tmp, 'v8cov-acceptance'),
  merged: path.join(tmp, 'v8cov-merged'),
};
const reports = {
  unit: path.join(tmp, 'cov-report-unit'),
  acceptance: path.join(tmp, 'cov-report-acceptance'),
  merged: path.join(tmp, 'cov-report-merged'),
};
const c8bin = path.join(root, 'node_modules', 'c8', 'bin', 'c8.js');
const mergedBaselinePath = path.join(root, 'docs', 'coverage-baseline.merged.json');

const focusFiles = [
  'src/run.ts',
  'src/cli/index.ts',
  'src/mcp/server.ts',
  'src/report/html.ts',
  'src/report/markdown.ts',
  'src/adapters/evaluate.ts',
  'src/config/load.ts',
  'src/verdict/engine.ts',
];

function parseArgs(argv) {
  const options = {
    suites: ['p0', 'adapters'],
    skipUnit: false,
    skipBuild: false,
    update: false,
    keep: false,
    reuse: false,
  };
  for (const arg of argv) {
    if (arg.startsWith('--suites=')) {
      options.suites = arg
        .slice('--suites='.length)
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean);
    } else if (arg === '--skip-unit') options.skipUnit = true;
    else if (arg === '--skip-build') options.skipBuild = true;
    else if (arg === '--update') options.update = true;
    else if (arg === '--keep') options.keep = true;
    else if (arg === '--reuse') options.reuse = true;
    else if (arg === '--help' || arg === '-h') {
      console.log('用法: node scripts/coverage-merged.mjs [--suites=p0,adapters] [--skip-unit] [--skip-build] [--update] [--keep] [--reuse]');
      process.exit(0);
    } else {
      console.error(`[coverage-merged] 未知参数：${arg}`);
      process.exit(2);
    }
  }
  return options;
}

function step(label) {
  console.log(`\n=== ${label} ===`);
}

function runNode(args, coverageDir, { quiet = false } = {}) {
  const env = { ...process.env, NODE_V8_COVERAGE: coverageDir };
  delete env.NODE_OPTIONS;
  const result = spawnSync(process.execPath, args, {
    cwd: root,
    env,
    stdio: quiet ? ['ignore', 'pipe', 'pipe'] : 'inherit',
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  if (quiet) {
    const text = `${result.stdout ?? ''}${result.stderr ?? ''}`;
    const lines = text.split(/\r?\n/).filter((line) => /^ℹ (tests|pass|fail|cancelled|skipped)/.test(line));
    for (const line of lines) console.log(line);
  }
  return result.status ?? 1;
}

function runNpm(script, args = []) {
  const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  const result = spawnSync(npm, ['run', script, ...args], {
    cwd: root,
    stdio: 'inherit',
    shell: process.platform === 'win32',
  });
  return result.status ?? 1;
}

function resetDir(dir) {
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
}

function copyCoverage(from, to) {
  if (!existsSync(from)) return 0;
  mkdirSync(to, { recursive: true });
  let count = 0;
  for (const name of readdirSync(from)) {
    if (!name.endsWith('.json')) continue;
    cpSync(path.join(from, name), path.join(to, name));
    count += 1;
  }
  return count;
}

function c8Report(tempDir, reportDir, label) {
  if (!existsSync(c8bin)) {
    console.error('[coverage-merged] 未安装 c8，请先 npm install -D c8');
    process.exit(2);
  }
  rmSync(reportDir, { recursive: true, force: true });
  const result = spawnSync(
    process.execPath,
    [
      `--max-old-space-size=${process.env.EYEGUARD_COVERAGE_HEAP_MB ?? '8192'}`,
      c8bin,
      'report',
      `--temp-directory=${tempDir}`,
      '--reporter=json-summary',
      '--reporter=json',
      `--report-dir=${reportDir}`,
      '--all',
      '--src=src',
    ],
    { cwd: root, stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
  );
  if (result.status !== 0) {
    console.error(`[coverage-merged] c8 report 失败（${label}）：`);
    console.error(result.stderr ?? '');
    process.exit(2);
  }
  const summaryPath = path.join(reportDir, 'coverage-summary.json');
  if (!existsSync(summaryPath)) {
    console.error(`[coverage-merged] c8 未生成 ${summaryPath}`);
    process.exit(2);
  }
  return JSON.parse(readFileSync(summaryPath, 'utf8'));
}

function pct(value) {
  return typeof value === 'number' ? Number(value.toFixed(2)) : null;
}

/** 把 coverage-summary.json 归一成 {total, files:Map} 结构，路径统一为 src/... */
function normalize(summary) {
  const files = new Map();
  const totals = {
    line: { covered: 0, total: 0 },
    branch: { covered: 0, total: 0 },
    function: { covered: 0, total: 0 },
    statements: { covered: 0, total: 0 },
  };
  const add = (bucket, data) => {
    bucket.covered += data?.covered ?? 0;
    bucket.total += data?.total ?? 0;
  };
  for (const [file, data] of Object.entries(summary)) {
    if (file === 'total') continue;
    const abs = path.resolve(file);
    const rel = path.relative(root, abs).split(path.sep).join('/');
    if (!rel.startsWith('src/')) continue;
    files.set(rel, {
      line: pct(data.lines?.pct),
      branch: pct(data.branches?.pct),
      function: pct(data.functions?.pct),
      statements: pct(data.statements?.pct),
    });
    add(totals.line, data.lines);
    add(totals.branch, data.branches);
    add(totals.function, data.functions);
    add(totals.statements, data.statements);
  }
  const ratio = (bucket) =>
    bucket.total === 0 ? null : Number(((bucket.covered / bucket.total) * 100).toFixed(2));
  return {
    total: {
      line: ratio(totals.line),
      branch: ratio(totals.branch),
      function: ratio(totals.function),
      statements: ratio(totals.statements),
    },
    files,
  };
}

function column(report, file, key) {
  const value = report.files.get(file)?.[key];
  return value === undefined || value === null ? '-' : `${value.toFixed(2)}%`;
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  let unitFiles = 0;
  let accFiles = 0;

  if (options.reuse) {
    step('复用已有 V8 覆盖文件（--reuse，不重跑构建/单测/验收）');
    resetDir(dirs.merged);
    unitFiles = copyCoverage(dirs.unit, dirs.merged);
    accFiles = copyCoverage(dirs.acceptance, dirs.merged);
    if (unitFiles + accFiles === 0) {
      console.error('[coverage-merged] 没有可复用的覆盖文件（.tmp/v8cov-unit 与 .tmp/v8cov-acceptance 为空）。');
      process.exit(2);
    }
  } else {
    if (!options.skipBuild) {
      step('构建（dist + .tmp/test-build）');
      if (runNpm('build') !== 0) process.exit(1);
      if (runNpm('build:test') !== 0) process.exit(1);
    }

    resetDir(dirs.unit);
    resetDir(dirs.acceptance);
    resetDir(dirs.merged);

    if (!options.skipUnit) {
      step('采集单测覆盖（node --test）');
      const status = runNode(
        ['--test', '--test-reporter=dot', '.tmp/test-build/test/*.test.js'],
        dirs.unit,
        { quiet: true },
      );
      if (status !== 0) {
        console.error('[coverage-merged] 单测未通过，停止合并。');
        process.exit(status);
      }
    } else {
      console.log('[coverage-merged] 跳过单测采集（--skip-unit）');
    }

    step(`采集验收覆盖（${options.suites.join(', ')}）`);
    for (const suite of options.suites) {
      const script = path.join('scripts', `acceptance-${suite}.mjs`);
      if (!existsSync(path.join(root, script))) {
        console.error(`[coverage-merged] 找不到 ${script}`);
        process.exit(2);
      }
      console.log(`\n--- acceptance-${suite} ---`);
      const status = runNode([script], dirs.acceptance);
      if (status !== 0) {
        console.error(`[coverage-merged] 验收套件 ${suite} 失败（exit ${status}），停止合并。`);
        process.exit(status);
      }
    }

    unitFiles = copyCoverage(dirs.unit, dirs.merged);
    accFiles = copyCoverage(dirs.acceptance, dirs.merged);
  }
  if (unitFiles + accFiles === 0) {
    console.error('[coverage-merged] 没有采集到任何 V8 覆盖文件。');
    process.exit(2);
  }
  console.log(`\n[coverage-merged] 原始覆盖文件：单测 ${unitFiles}，验收 ${accFiles}`);

  step('生成三份覆盖率报告（c8，source map 映射回 src）');
  const unitReport = unitFiles > 0 ? normalize(c8Report(dirs.unit, reports.unit, 'unit')) : null;
  const accReport = accFiles > 0 ? normalize(c8Report(dirs.acceptance, reports.acceptance, 'acceptance')) : null;
  const mergedReport = normalize(c8Report(dirs.merged, reports.merged, 'merged'));

  console.log('\n=== 覆盖率对照（行覆盖） ===');
  console.log('| 范围 | 单测 | 验收 | 合并 | 分支（合并） | 函数（合并） |');
  console.log('| --- | --- | --- | --- | --- | --- |');
  const totalRow = (label, target) =>
    `| ${label} | ${unitReport ? `${target(unitReport).toFixed(2)}%` : '-'} | ${
      accReport ? `${target(accReport).toFixed(2)}%` : '-'
    } | ${target(mergedReport).toFixed(2)}% | ${mergedReport.total.branch?.toFixed(2) ?? '-'}% | ${
      mergedReport.total.function?.toFixed(2) ?? '-'
    }% |`;
  console.log(totalRow('全部 src', (report) => report.total.line ?? 0));

  console.log('\n| 文件 | 单测 | 验收 | 合并 |');
  console.log('| --- | --- | --- | --- |');
  for (const file of focusFiles) {
    if (!mergedReport.files.has(file) && !unitReport?.files.has(file) && !accReport?.files.has(file)) continue;
    console.log(
      `| \`${file}\` | ${unitReport ? column(unitReport, file, 'line') : '-'} | ${
        accReport ? column(accReport, file, 'line') : '-'
      } | ${column(mergedReport, file, 'line')} |`,
    );
  }

  const payload = {
    schema: 'eyeguard.coverage-merged/1',
    measuredAt: new Date().toISOString(),
    node: process.version,
    suites: options.suites,
    unit: unitReport?.total ?? null,
    acceptance: accReport?.total ?? null,
    merged: mergedReport.total,
    files: Object.fromEntries([...mergedReport.files.entries()].sort(([a], [b]) => a.localeCompare(b))),
  };

  const outPath = path.join(tmp, 'coverage-merged.json');
  writeFileSync(outPath, `${JSON.stringify(payload, null, 2)}\n`);
  console.log(`\n[coverage-merged] 明细写入 ${path.relative(root, outPath)}`);

  if (options.update) {
    writeFileSync(mergedBaselinePath, `${JSON.stringify(payload, null, 2)}\n`);
    console.log(`[coverage-merged] 已更新基线 ${path.relative(root, mergedBaselinePath)}`);
  } else if (existsSync(mergedBaselinePath)) {
    const baseline = JSON.parse(readFileSync(mergedBaselinePath, 'utf8'));
    const floor = baseline.merged?.line;
    if (typeof floor === 'number' && mergedReport.total.line !== null && mergedReport.total.line + 0.5 < floor) {
      console.error(
        `[coverage-merged] 合并行覆盖 ${mergedReport.total.line.toFixed(2)}% 低于基线 ${floor.toFixed(2)}%，ratchet 未通过。`,
      );
      process.exit(1);
    }
    console.log('[coverage-merged] ratchet 通过（不低于 merged 基线）。');
  } else {
    console.log('[coverage-merged] 尚未建立 merged 基线；人工确认后运行 --update。');
  }

  if (!options.keep) {
    for (const dir of [dirs.unit, dirs.acceptance, dirs.merged]) {
      if (path.resolve(dir).startsWith(path.resolve(tmp))) rmSync(dir, { recursive: true, force: true });
    }
  }
}

main();