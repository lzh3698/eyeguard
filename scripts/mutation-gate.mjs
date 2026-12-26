#!/usr/bin/env node
// D-404 变异测试 CI 门禁：
//   - PR / 非 master push：只跑受影响模块（按源文件依赖闭包与测试文件变更选择）
//   - 夜间 schedule / workflow_dispatch / 本地 --all：跑全部已登记模块
//
// 用法：
//   node scripts/mutation-gate.mjs --check                    # 校验模块注册表与 Stryker 配置一致
//   node scripts/mutation-gate.mjs --list                     # 列出已登记模块
//   node scripts/mutation-gate.mjs --all [--dry-run]          # 跑全部模块
//   node scripts/mutation-gate.mjs --affected <changed.txt>   # 只跑受影响模块
//
// 口径：
// - 模块清单、源码、测试、Stryker 配置是唯一事实来源，CI 与本机共用；
// - 依赖闭包通过静态扫描相对 import 计算，共享文件（如 src/util.ts）变更会命中所有
//   引用它的模块；
// - 变更清单缺失/为空、或构建/配置/门禁脚本变更时按全量执行（fail-closed），
//   不把「没拿到变更」当成「没有受影响模块」；
// - 仅 docs/README/CHANGELOG 变更时显式跳过并打印原因（零静默）；
// - 单个模块低于 Stryker thresholds.break 时退出非零，不吞失败。
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { validateExemptionManifest, verifyStrykerReport } from './lib/mutation-exemptions.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const EXEMPTIONS_MANIFEST = path.join(root, 'docs', 'mutation-exemptions.json');

// 源码/测试用 TS 路径登记，配置里的编译产物路径必须与之一一对应。
export const MODULES = {
  'verdict-engine': {
    config: 'stryker.conf.json',
    sources: ['src/verdict/engine.ts'],
    tests: [
      'test/verdict-engine.test.ts',
      'test/verdict-engine-boundaries.test.ts',
      'test/verdict-engine-targeted.test.ts',
    ],
  },
  matrices: {
    config: 'stryker.matrices.json',
    sources: ['src/coverage/matrices.ts'],
    tests: ['test/combination.test.ts', 'test/matrices-contract.test.ts'],
  },
  evaluate: {
    config: 'stryker.evaluate.json',
    sources: ['src/adapters/evaluate.ts'],
    tests: ['test/adapter-evaluate.test.ts', 'test/adapter-evaluate-branches.test.ts'],
  },
  'diff-compare': {
    config: 'stryker.diff.json',
    sources: ['src/diff/compare.ts'],
    tests: ['test/diff-compare.test.ts'],
  },
  'diff-adapter': {
    config: 'stryker.diff-adapter.json',
    sources: ['src/diff/adapter.ts'],
    tests: [
      'test/diff-adapter.test.ts',
      'test/diff-adapter-redaction.test.ts',
      'test/diff-adapter-json.test.ts',
      'test/diff-adapter-compare.test.ts',
      'test/diff-adapter-evidence.test.ts',
      'test/diff-adapter-history.test.ts',
      'test/diff-adapter-report.test.ts',
      'test/diff-adapter-audit.test.ts',
    ],
  },
  baseline: {
    config: 'stryker.baseline.json',
    sources: [
      'src/baseline/approve.ts',
      'src/baseline/governance.ts',
      'src/baseline/perf.ts',
      'src/baseline/run-store.ts',
      'src/baseline/store.ts',
    ],
    tests: [
      'test/baseline-store.test.ts',
      'test/state-machines.test.ts',
      'test/baseline-governance-targeted.test.ts',
      'test/baseline-audit.test.ts',
      'test/change-impact.test.ts',
    ],
  },
  spec: {
    config: 'stryker.spec.json',
    sources: ['src/spec/baselines.ts', 'src/spec/engine.ts'],
    tests: [
      'test/spec-engine.test.ts',
      'test/spec-approval-null.test.ts',
      'test/state-machines.test.ts',
      'test/spec-targeted.test.ts',
      'test/spec-audit.test.ts',
    ],
  },
  report: {
    config: 'stryker.report.json',
    sources: [
      'src/report/html.ts',
      'src/report/markdown.ts',
      'src/report/metrics.ts',
      'src/report/review.ts',
      'src/report/summary.ts',
      'src/report/triage.ts',
      'src/report/partials/html/common.ts',
      'src/report/partials/html/document.ts',
      'src/report/partials/html/explore.ts',
      'src/report/partials/html/run.ts',
      'src/report/partials/html/scene.ts',
      'src/report/partials/markdown/common.ts',
      'src/report/partials/markdown/document.ts',
      'src/report/partials/markdown/explore.ts',
      'src/report/partials/markdown/run.ts',
      'src/report/partials/markdown/scene.ts',
    ],
    tests: [
      'test/report-golden.test.ts',
      'test/report-escape.test.ts',
      'test/report-targeted.test.ts',
      'test/report-variants.test.ts',
      'test/report-result-variants.test.ts',
      'test/report-review-rules.test.ts',
      'test/report-audit.test.ts',
    ],
  },
  config: {
    config: 'stryker.config.json',
    sources: [
      'src/config/actions.ts',
      'src/config/adapters.ts',
      'src/config/joint.ts',
      'src/config/load.ts',
      'src/config/primitives.ts',
      'src/config/scenes.ts',
      'src/config/security.ts',
      'src/config/template.ts',
      'src/config/vision-provider.ts',
      'src/config/vision.ts',
      'src/config/web.ts',
    ],
    tests: [
      'test/config-actions.test.ts',
      'test/config-adapters.test.ts',
      'test/config-load-branches.test.ts',
      'test/config-load.test.ts',
      'test/config-security.test.ts',
      'test/config-submodules.test.ts',
      'test/config-template.test.ts',
      'test/config-audit.test.ts',
    ],
  },
  run: {
    config: 'stryker.run.json',
    sources: ['src/run.ts'],
    tests: [
      'test/run-project.test.ts',
      'test/run-concurrency.test.ts',
      'test/combination.test.ts',
      'test/run-targeted.test.ts',
    ],
  },
};

const BUILD_DIR = '.tmp/test-build';
const GLOBAL_TRIGGERS = /^(?:package(?:-lock)?\.json|tsconfig(?:\.[^/]+)?\.json|stryker(?:\.[^/]+)?\.json|scripts\/mutation-gate\.mjs|\.github\/workflows\/security\.yml)$/;
const DOC_ONLY = /^(?:docs\/|README(?:\.|$)|CHANGELOG(?:\.|$))/;

function normalize(file) {
  return String(file).replace(/\\/g, '/').replace(/^\.\//, '').trim();
}

function compiledPath(tsPath) {
  return `${BUILD_DIR}/${tsPath.replace(/\.ts$/, '.js')}`;
}

function resolveRelative(fromFile, spec) {
  const base = path.posix.normalize(path.posix.join(path.posix.dirname(fromFile), spec));
  const candidates = [];
  if (base.endsWith('.js')) candidates.push(`${base.slice(0, -3)}.ts`);
  else if (base.endsWith('.ts')) candidates.push(base);
  else {
    candidates.push(`${base}.ts`, `${base}/index.ts`);
  }
  for (const candidate of candidates) {
    if (existsSync(path.join(root, candidate))) return candidate;
  }
  return null;
}

function relativeImports(file) {
  const text = readFileSync(path.join(root, file), 'utf8');
  const specs = new Set();
  const pattern = /\b(?:from|import)\s*\(?\s*['"](\.[^'"]+)['"]\s*\)?/g;
  for (const match of text.matchAll(pattern)) specs.add(match[1]);
  return [...specs];
}

const importCache = new Map();

/** 返回某个 TS 文件及其递归相对依赖的集合（仓库内路径）。 */
export function dependencyClosure(entryFiles) {
  const seen = new Set();
  const stack = [...entryFiles].map(normalize);
  while (stack.length > 0) {
    const file = stack.pop();
    if (seen.has(file)) continue;
    seen.add(file);
    if (!existsSync(path.join(root, file))) continue;
    const cached = importCache.get(file);
    const specs = cached ?? relativeImports(file);
    importCache.set(file, specs);
    for (const spec of specs) {
      const resolved = resolveRelative(file, spec);
      if (resolved && !seen.has(resolved)) stack.push(resolved);
    }
  }
  return seen;
}

const closureCache = new Map();

function moduleClosure(name) {
  if (!closureCache.has(name)) {
    const mod = MODULES[name];
    closureCache.set(name, dependencyClosure([...mod.sources, ...mod.tests]));
  }
  return closureCache.get(name);
}

/**
 * 根据变更文件选择要跑的变异模块。
 * files 为 null/undefined/[] 时按全量处理（fail-closed）。
 */
export function selectModules(files) {
  if (!Array.isArray(files) || files.length === 0) {
    return {
      modules: Object.keys(MODULES),
      full: true,
      reason: '变更清单缺失或为空，按全量执行（fail-closed）',
    };
  }
  const changed = files.map(normalize).filter(Boolean);
  const selected = new Set();
  let docsOnly = true;
  for (const file of changed) {
    if (!DOC_ONLY.test(file)) docsOnly = false;
    if (DOC_ONLY.test(file)) continue;
    if (GLOBAL_TRIGGERS.test(file)) {
      return {
        modules: Object.keys(MODULES),
        full: true,
        reason: `命中全局触发文件 ${file}，按全量执行`,
      };
    }
    for (const name of Object.keys(MODULES)) {
      const closure = moduleClosure(name);
      if (closure.has(file)) selected.add(name);
      // 编译产物路径同样视为该模块变更
      const mod = MODULES[name];
      if (mod.sources.some((source) => compiledPath(source) === file)) selected.add(name);
    }
  }
  if (docsOnly) {
    return { modules: [], full: false, reason: '仅文档变更，跳过变异门禁' };
  }
  if (selected.size === 0) {
    return { modules: [], full: false, reason: '无受影响的已登记变异模块' };
  }
  const list = Object.keys(MODULES).filter((name) => selected.has(name));
  return {
    modules: list,
    full: list.length === Object.keys(MODULES).length,
    reason: `命中 ${changed.length} 个变更文件中的模块依赖闭包`,
  };
}

function readChangedFiles(file) {
  if (!file || !existsSync(file)) return null;
  return readFileSync(file, 'utf8')
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

export function validateRegistry() {
  const errors = [];
  for (const [name, mod] of Object.entries(MODULES)) {
    if (!existsSync(path.join(root, mod.config))) {
      errors.push(`${name}: 缺少配置 ${mod.config}`);
      continue;
    }
    let config;
    try {
      config = JSON.parse(readFileSync(path.join(root, mod.config), 'utf8'));
    } catch (error) {
      errors.push(`${name}: 配置 ${mod.config} 不是合法 JSON：${error.message}`);
      continue;
    }
    const expectedMutate = mod.sources.map(compiledPath);
    const actualMutate = Array.isArray(config.mutate) ? config.mutate : [];
    if (JSON.stringify(actualMutate) !== JSON.stringify(expectedMutate)) {
      errors.push(`${name}: ${mod.config} mutate 应为 ${expectedMutate.join(',')}，实际 ${actualMutate.join(',') || '空'}`);
    }
    const expectedTests = mod.tests.map(compiledPath);
    const actualTests = config.tap?.testFiles ?? [];
    if (JSON.stringify(actualTests) !== JSON.stringify(expectedTests)) {
      errors.push(`${name}: ${mod.config} tap.testFiles 应为 ${expectedTests.join(',')}，实际 ${actualTests.join(',') || '空'}`);
    }
    if (!Number.isFinite(config.thresholds?.break) || config.thresholds.break < 60) {
      errors.push(`${name}: ${mod.config} thresholds.break 必须是不低于 60 的数字`);
    }
    for (const file of [...mod.sources, ...mod.tests]) {
      if (!existsSync(path.join(root, file))) errors.push(`${name}: 缺少登记文件 ${file}`);
    }
  }
  if (Object.keys(MODULES).length === 0) errors.push('模块注册表为空');
  return errors;
}

function buildTests() {
  const tsc = path.join(root, 'node_modules', 'typescript', 'bin', 'tsc');
  if (!existsSync(tsc)) {
    console.error('[mutation-gate] 缺少 typescript，请先运行 npm ci');
    return 1;
  }
  console.log('[mutation-gate] 编译测试构建：tsc -p tsconfig.test.json');
  const result = spawnSync(process.execPath, [tsc, '-p', 'tsconfig.test.json'], {
    cwd: root,
    stdio: 'inherit',
  });
  return result.status ?? 1;
}

function runModule(name) {
  const mod = MODULES[name];
  for (const file of [...mod.sources, ...mod.tests]) {
    if (!existsSync(path.join(root, compiledPath(file)))) {
      console.error(`[mutation-gate] ${name} 缺少编译产物 ${compiledPath(file)}，请先编译测试构建`);
      return 1;
    }
  }
  const stryker = path.join(root, 'node_modules', '@stryker-mutator', 'core', 'bin', 'stryker.js');
  if (!existsSync(stryker)) {
    console.error('[mutation-gate] 缺少 @stryker-mutator/core，请先运行 npm ci');
    return 1;
  }
  const started = Date.now();
  console.log(`[mutation-gate] 运行模块 ${name}（${mod.config}）`);
  const result = spawnSync(process.execPath, [stryker, 'run', mod.config], {
    cwd: root,
    stdio: 'inherit',
  });
  const status = result.status ?? 1;
  if (status === 0) {
    let config;
    let reportPath;
    let manifest;
    try {
      config = JSON.parse(readFileSync(path.join(root, mod.config), 'utf8'));
      const reportRel = config.jsonReporter?.fileName;
      if (typeof reportRel !== 'string' || !reportRel.trim()) {
        console.error(`[mutation-gate] ${name} 配置缺少 jsonReporter.fileName，无法核对等价豁免清单`);
        return 1;
      }
      reportPath = path.resolve(root, reportRel);
      manifest = JSON.parse(readFileSync(EXEMPTIONS_MANIFEST, 'utf8'));
    } catch (error) {
      console.error(`[mutation-gate] ${name} 读取豁免清单/Stryker 配置失败：${error instanceof Error ? error.message : String(error)}`);
      return 1;
    }
    if (!existsSync(reportPath)) {
      console.error(`[mutation-gate] ${name} Stryker 未生成 JSON 报告：${reportPath}`);
      return 1;
    }
    try {
      const manifestValidation = validateExemptionManifest(manifest, Object.keys(MODULES));
      if (!manifestValidation.passed) {
        for (const error of manifestValidation.errors) console.error(`  - ${error}`);
        console.error(`[mutation-gate] ${name} 等价豁免清单校验失败`);
        return 1;
      }
      const verified = verifyStrykerReport(JSON.parse(readFileSync(reportPath, 'utf8')), name, manifest);
      if (!verified.passed) {
        for (const error of verified.errors) console.error(`  - ${error}`);
        console.error(`[mutation-gate] ${name} 存在未登记的存活/无覆盖变异，等价豁免门禁失败`);
        return 1;
      }
      console.log(`[mutation-gate] ${name} 等价豁免校验 PASS（存活/无覆盖 ${verified.survivors}，已登记 ${verified.registered}）`);
    } catch (error) {
      console.error(`[mutation-gate] ${name} 豁免校验异常：${error instanceof Error ? error.message : String(error)}`);
      return 1;
    }
  }
  const seconds = ((Date.now() - started) / 1000).toFixed(1);
  console.log(`[mutation-gate] 模块 ${name} ${status === 0 ? 'PASS' : 'FAIL'} ${seconds}s`);
  return status;
}

function parseArgs(argv) {
  const args = {
    mode: undefined,
    affected: undefined,
    dryRun: false,
    noBuild: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--check' || arg === '--list' || arg === '--all' || arg === '--affected') {
      if (args.mode) throw new Error(`只能指定一个模式，收到 ${args.mode} 与 ${arg}`);
      args.mode = arg;
      if (arg === '--affected') {
        args.affected = argv[i + 1];
        if (!args.affected) throw new Error('--affected 需要变更清单文件路径');
        i += 1;
      }
    } else if (arg === '--dry-run') {
      args.dryRun = true;
    } else if (arg === '--no-build') {
      args.noBuild = true;
    } else {
      throw new Error(`未知参数：${arg}`);
    }
  }
  if (!args.mode) {
    throw new Error('用法：--check | --list | --all [--dry-run] | --affected <changed-files.txt> [--dry-run]');
  }
  return args;
}

function main(argv) {
  const args = parseArgs(argv);
  const errors = validateRegistry();
  if (args.mode === '--check') {
    if (errors.length > 0) {
      for (const error of errors) console.error(`[mutation-gate] ${error}`);
      return 1;
    }
    console.log(`[mutation-gate] 配置校验通过：${Object.keys(MODULES).length} 个模块，源码/测试/Stryker 配置一致`);
    return 0;
  }
  if (args.mode === '--list') {
    for (const [name, mod] of Object.entries(MODULES)) {
      console.log(`${name}: config=${mod.config} sources=${mod.sources.join(',')} tests=${mod.tests.join(',')}`);
    }
    return 0;
  }
  if (errors.length > 0) {
    for (const error of errors) console.error(`[mutation-gate] ${error}`);
    return 1;
  }

  let selection;
  if (args.mode === '--all') {
    selection = { modules: Object.keys(MODULES), full: true, reason: '显式 --all' };
  } else {
    const files = readChangedFiles(args.affected);
    selection = selectModules(files);
    if (files === null) {
      console.warn(`[mutation-gate] 变更清单文件不存在：${args.affected}，按全量执行（fail-closed）`);
    }
  }

  console.log(`[mutation-gate] 选择结果（${selection.full ? '全量' : '增量'}）：${selection.modules.join(', ') || '无'}；原因：${selection.reason}`);
  if (selection.modules.length === 0) return 0;
  if (args.dryRun) {
    console.log(`[mutation-gate] dry-run：将运行 ${selection.modules.join(', ')}`);
    return 0;
  }
  if (!args.noBuild) {
    const buildStatus = buildTests();
    if (buildStatus !== 0) {
      console.error(`[mutation-gate] 测试构建失败，退出码 ${buildStatus}`);
      return buildStatus;
    }
  }
  const results = [];
  for (const name of selection.modules) {
    const status = runModule(name);
    results.push({ name, status });
    if (status !== 0) {
      console.error(`[mutation-gate] 模块 ${name} 未通过门禁，终止后续模块`);
      return status;
    }
  }
  console.log(`[mutation-gate] 全部通过：${results.map((item) => item.name).join(', ')}`);
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    console.error(`[mutation-gate] ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
