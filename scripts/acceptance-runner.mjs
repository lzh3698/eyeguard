#!/usr/bin/env node
// CI 验收运行器：全量分片、PR 受影响套件选择、已知环境抖动一次重试。
// 只做“跑哪些套件”和“失败后是否重试一次”，不改任何验收断言与判定口径。
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// 套件名 → 脚本。与 package.json 中 acceptance 链保持一致；security 单独由
// security-smoke job 执行，避免把容器/真仓扫描塞进普通分片。
export const SUITES = {
  p0: 'acceptance-p0.mjs',
  p1: 'acceptance-p1.mjs',
  p2a: 'acceptance-p2a.mjs',
  p2b: 'acceptance-p2b.mjs',
  p2c: 'acceptance-p2c.mjs',
  p2d: 'acceptance-p2d.mjs',
  p2e: 'acceptance-p2e.mjs',
  adapters: 'acceptance-adapters.mjs',
  consensus: 'acceptance-consensus.mjs',
  spec: 'acceptance-spec.mjs',
  exceptions: 'acceptance-exceptions.mjs',
  'desktop-game3d': 'acceptance-desktop-game3d.mjs',
  'desktop-notepad': 'acceptance-desktop-notepad.mjs',
  p2f: 'acceptance-p2f.mjs',
  p2g: 'acceptance-p2g.mjs',
  p2h: 'acceptance-p2h.mjs',
  p2i: 'acceptance-p2i.mjs',
  p3a: 'acceptance-p3a.mjs',
  p3b: 'acceptance-p3b.mjs',
  p3c: 'acceptance-p3c.mjs',
  p3d: 'acceptance-p3d.mjs',
  p3e: 'acceptance-p3e.mjs',
  p3f: 'acceptance-p3f.mjs',
  p3g: 'acceptance-p3g.mjs',
  p3h: 'acceptance-p3h.mjs',
  p3i: 'acceptance-p3i.mjs',
  p3j: 'acceptance-p3j.mjs',
  p3k: 'acceptance-p3k.mjs',
  p3l: 'acceptance-p3l.mjs',
  p3m: 'acceptance-p3m.mjs',
  'game-visual': 'acceptance-game-visual.mjs',
  screencast: 'acceptance-screencast.mjs',
  calibration: 'acceptance-calibration.mjs',
  'probe-series': 'acceptance-probe-series.mjs',
  monitor: 'acceptance-monitor.mjs',
  governance: 'acceptance-governance.mjs',
  formal: 'acceptance-formal.mjs',
  security: 'acceptance-security.mjs',
  'video-evidence': 'acceptance-video-evidence.mjs',
  'replay-evidence': 'acceptance-replay-evidence.mjs',
  'review-coverage': 'acceptance-review-coverage.mjs',
  benchmark: 'acceptance-benchmark.mjs',
  'ui-oracles': 'acceptance-ui-oracles.mjs',
  oracles: 'acceptance-oracles.mjs',
  'domain-oracles': 'acceptance-domain-oracles.mjs',
  'review-determinization': 'acceptance-review-determinization.mjs',
  'checker-self': 'acceptance-checker-self.mjs',
  'diff-review': 'acceptance-diff-review.mjs',
  'proof-evidence': 'acceptance-proof-evidence.mjs',
  'review-clusters': 'acceptance-review-clusters.mjs',
  metrics: 'acceptance-metrics.mjs',
  'config-review': 'acceptance-config-review.mjs',
  'code-review': 'acceptance-code-review.mjs',
  'mutation-exemptions': 'acceptance-mutation-exemptions.mjs',
  matrix: 'acceptance-matrix.mjs',
};

// 分片只放兼容 Windows runner 的套件；security 由 security-smoke 执行。
// 每个分片内部严格串行（固定端口、桌面 UIA 与浏览器冷启动不能并发）。
export const SHARDS = {
  '1': ['p0', 'p1', 'adapters', 'consensus', 'spec', 'exceptions', 'review-coverage', 'checker-self', 'diff-review', 'proof-evidence', 'mutation-exemptions', 'matrix'],
  '2': ['p2a', 'p2b', 'p2c', 'p2d', 'p2e', 'desktop-game3d', 'desktop-notepad', 'domain-oracles'],
  '3': ['p2f', 'p2g', 'p2h', 'p2i', 'p3a', 'p3b', 'p3c'],
  '4': ['p3d', 'p3e', 'p3f', 'p3g', 'p3h', 'p3i', 'p3j', 'p3k'],
  '5': ['p3l', 'p3m', 'game-visual', 'screencast', 'calibration', 'probe-series', 'monitor', 'governance', 'formal', 'video-evidence', 'replay-evidence', 'benchmark', 'ui-oracles', 'oracles', 'review-determinization', 'review-clusters', 'metrics', 'config-review', 'code-review'],
};

// 已知受桌面 UIA / 浏览器冷启动 / 资源压力影响的套件：仅重试一次，且必须在日志与
// step summary 写明“首次失败”；重试仍失败时整体退出码保持非 0，绝不掩盖真实失败。
const RETRYABLE = new Set([
  'p2a', 'p2b', 'p2d', 'p2h', 'p2i', 'p3f', 'p3j', 'desktop-game3d', 'desktop-notepad',
  'game-visual', 'screencast', 'calibration',
]);

const CORE = ['p0', 'p1', 'adapters'];

// 文件路径 → 受影响套件。基础核心冒烟始终执行；依赖/类型/运行器等全局文件变化
// 直接退回全量，避免“只跑一部分”掩盖跨模块回归。
const AFFECTED_RULES = [
  {
    pattern: /^(?:package-lock\.json|package\.json|tsconfig[^/]*\.json)$|^(?:src\/(?:types|util|run|config\/load)\.ts)$|^scripts\/lib\//,
    suites: 'all',
  },
  {
    pattern: /^(?:src\/coverage\/|test\/combination\.test\.ts$|scripts\/acceptance-matrix\.mjs$|examples\/(?:api-demo|cli-demo|library-demo|joint-demo)\/)/,
    suites: ['matrix'],
  },
  {
    pattern: /^(?:src\/temporal\/|examples\/(?:game-visual-site|game2d-site|game3d-site|screencast-site|probe-series-site)\/|scripts\/acceptance-(?:calibration|game-visual|screencast|probe-series|video-evidence|replay-evidence)\.mjs$)/,
    suites: ['calibration', 'game-visual', 'screencast', 'probe-series', 'video-evidence', 'replay-evidence'],
  },
  {
    pattern: /^(?:src\/security\/|src\/verdict\/|examples\/security-demo\/|scripts\/acceptance-security\.mjs$)/,
    suites: ['security', 'p1', 'p2c', 'matrix'],
  },
  {
    pattern: /^(?:src\/templates\/|src\/probe\/|examples\/(?:api-demo|joint-demo)\/|scripts\/acceptance-(?:adapters|p3h)\.mjs$)/,
    suites: ['adapters', 'p3h', 'p2e'],
  },
  {
    pattern: /^(?:src\/spec\/|src\/baseline\/|scripts\/acceptance-(?:spec|exceptions)\.mjs$)/,
    suites: ['spec', 'exceptions', 'p3d'],
  },
  {
    pattern: /^(?:src\/report\/|src\/history\/|src\/triage\/|src\/trend\/|src\/diff\/|src\/monitor\/|src\/soak\/|scripts\/acceptance-(?:p3b|p3c|p3d|p3e|p3l|p3m|monitor|review-clusters|metrics)\.mjs$)/,
    suites: ['p3b', 'p3c', 'p3d', 'p3e', 'p3l', 'p3m', 'monitor', 'review-clusters', 'metrics'],
  },
  {
    pattern: /^(?:src\/evidence\/|src\/pipeline\/persist\.ts$|scripts\/acceptance-proof-evidence\.mjs$)/,
    suites: ['proof-evidence', 'p0'],
  },
  {
    pattern: /^(?:src\/config-review\/|scripts\/acceptance-config-review\.mjs$)/,
    suites: ['config-review'],
  },
  {
    pattern: /^(?:src\/code-review\/|scripts\/acceptance-code-review\.mjs$)/,
    suites: ['code-review'],
  },
  {
    pattern: /^(?:scripts\/lib\/mutation-exemptions\.mjs$|scripts\/(?:check-mutation-exemptions|acceptance-mutation-exemptions|mutation-gate)\.mjs$|docs\/(?:mutation-exemptions\.json|mutation-survivor-audit\.md)$|test\/mutation-gate\.test\.ts$)/,
    suites: ['mutation-exemptions'],
  },
  {
    pattern: /^(?:src\/critic\/|src\/vision\/|scripts\/(?:mock-vision-server|acceptance-p[12]c)\.mjs$)/,
    suites: ['p1', 'p2c'],
  },
  {
    pattern: /^(?:src\/adapters\/|scripts\/acceptance-(?:adapters|p2f|p3a)\.mjs$)/,
    suites: ['adapters', 'p2f', 'p3a'],
  },
  {
    pattern: /^(?:src\/governance\/|scripts\/acceptance-governance\.mjs$)/,
    suites: ['governance'],
  },
  {
    pattern: /^(?:src\/report\/determinization\.ts$|src\/verdict\/|scripts\/(?:review-determinization|acceptance-review-determinization)\.mjs$|test\/checker-self\.test\.ts$|scripts\/acceptance-checker-self\.mjs$)/,
    suites: ['review-determinization', 'checker-self', 'p0', 'p1', 'review-coverage'],
  },
  {
    pattern: /^(?:src\/oracles\/|src\/adapters\/metamorphic\.ts$|examples\/oracle-site\/|scripts\/acceptance-oracles\.mjs$)/,
    suites: ['oracles', 'p0', 'p1', 'review-coverage'],
  },
  {
    pattern: /^(?:src\/assertions\/(?:ui-oracles|game-oracles|deterministic)\.ts$|examples\/ui-oracle-site\/|scripts\/acceptance-ui-oracles\.mjs$)/,
    suites: ['ui-oracles', 'p0', 'p1', 'adapters', 'desktop-game3d', 'review-coverage'],
  },
  {
    pattern: /^(?:src\/oracles\/domain\.ts$|src\/adapters\/(?:desktop|run)\.ts$|src\/pipeline\/run-desktop\.ts$|src\/probe\/checks\.ts$|examples\/(?:domain-site|desktop-demo\/eyeguard\.oracle|embedded-demo\/eyeguard\.(?:hil\.)?oracle)|scripts\/acceptance-domain-oracles\.mjs$)/,
    suites: ['domain-oracles', 'p0', 'p1', 'adapters', 'desktop-game3d', 'review-coverage'],
  },
  {
    pattern: /^(?:src\/benchmark\/|benchmarks\/|scripts\/(?:run-benchmark|acceptance-benchmark)\.mjs$|examples\/(?:api-demo\/eyeguard\.benchmark-business\.yaml|demo-site\/eyeguard\.benchmark\.yaml|security-demo\/[^/]+\/eyeguard\.benchmark\.yaml)$)/,
    suites: ['benchmark'],
  },
  {
    pattern: /^(?:src\/review-coverage\/|src\/config\/review-coverage\.ts$|scripts\/acceptance-(?:review-coverage|diff-review)\.mjs$)/,
    suites: ['review-coverage', 'diff-review'],
  },
  {
    pattern: /^(?:src\/formal\/|formal\/|scripts\/(?:acceptance-formal|setup-tla)\.mjs$)/,
    suites: ['formal'],
  },
  {
    pattern: /^(?:src\/desktop\/|src\/explore\/|src\/game\/|src\/mcp\/|src\/cli\/|examples\/(?:desktop-demo|explorer-site|embedded-demo|perf-demo|library-demo)\/|scripts\/acceptance-(?:desktop-game3d|p2g|p2h|p2i|p3i|p3k|p3a)\.mjs$)/,
    suites: ['desktop-game3d', 'desktop-notepad', 'p2g', 'p2h', 'p2i', 'p3i', 'p3k', 'p3a', 'diff-review', 'proof-evidence', 'review-clusters', 'metrics', 'config-review', 'code-review'],
  },
  {
    pattern: /^(?:bridges\/|src\/adapter\/|examples\/(?:cocos-real|godot-real|unity-real|unreal-real)\/)/,
    suites: ['p3k', 'desktop-game3d', 'p2g'],
  },
];

function allSuites() {
  return Object.keys(SUITES);
}

export function shardSuites(shard) {
  const list = SHARDS[shard];
  if (!list) throw new Error(`未知分片：${shard}`);
  return list;
}

export function affectedSuites(files) {
  if (!files || files.length === 0) return [...CORE];
  const selected = new Set(CORE);
  let full = false;
  for (const file of files) {
    const normalized = file.replace(/\\/g, '/');
    if (/^(?:docs\/|README(?:\.|$)|CHANGELOG(?:\.|$)|\.github\/)/.test(normalized)) continue;
    for (const rule of AFFECTED_RULES) {
      if (!rule.pattern.test(normalized)) continue;
      if (rule.suites === 'all') {
        full = true;
        break;
      }
      for (const suite of rule.suites) selected.add(suite);
    }
    if (full) break;
  }
  return full ? allSuites() : [...selected];
}

function assertValidShards() {
  const seen = new Set();
  for (const [shard, list] of Object.entries(SHARDS)) {
    for (const suite of list) {
      if (!SUITES[suite]) throw new Error(`分片 ${shard} 含未知套件：${suite}`);
      if (seen.has(suite)) throw new Error(`套件重复分片：${suite}`);
      seen.add(suite);
    }
  }
  const expected = allSuites().filter((suite) => suite !== 'security');
  const missing = expected.filter((suite) => !seen.has(suite));
  if (missing.length > 0) throw new Error(`分片未覆盖套件：${missing.join(',')}`);
}

function annotate(message, level = 'warning') {
  // GitHub Actions 注解；本地运行时也只是普通输出。
  console.log(`::${level}::${message}`);
  const summary = process.env.GITHUB_STEP_SUMMARY;
  if (summary) {
    try {
      appendFileSync(summary, `- ${message}\n`, 'utf8');
    } catch {
      // 摘要写入失败不影响验收本身。
    }
  }
}

export function runSuites(names, options = {}) {
  const results = [];
  for (const name of names) {
    const script = SUITES[name];
    if (!script) throw new Error(`未知套件：${name}`);
    const started = Date.now();
    let attempt = spawnSync(process.execPath, [path.join(root, 'scripts', script)], {
      cwd: root,
      stdio: 'inherit',
      env: { ...process.env, EYEGUARD_CI_SUITE: name },
    });
    let retried = false;
    if (attempt.status !== 0 && RETRYABLE.has(name) && options.retry !== false) {
      retried = true;
      annotate(`${name} 首次失败（退出码 ${attempt.status}），按已知环境抖动重试一次；重试仍失败将保持 FAIL`);
      attempt = spawnSync(process.execPath, [path.join(root, 'scripts', script)], {
        cwd: root,
        stdio: 'inherit',
        env: { ...process.env, EYEGUARD_CI_SUITE: name, EYEGUARD_CI_RETRY: '1' },
      });
    }
    const status = attempt.status ?? 1;
    const durationMs = Date.now() - started;
    results.push({ name, status, retried, durationMs });
    console.log(`[acceptance-runner] ${name} ${status === 0 ? 'PASS' : 'FAIL'}${retried ? '（重试后）' : ''} ${(durationMs / 1000).toFixed(1)}s`);
    if (status !== 0) {
      console.log(`[acceptance-runner] ${name} 失败，终止当前分片；不继续执行后续套件`);
      return results;
    }
  }
  return results;
}

function readChangedFiles(file) {
  if (!file || !existsSync(file)) return [];
  return readFileSync(file, 'utf8')
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

function main(argv) {
  const args = [...argv];
  if (args.includes('--check')) {
    assertValidShards();
    console.log(`[acceptance-runner] 分片校验通过：${Object.keys(SHARDS).length} 个分片覆盖 ${allSuites().length - 1} 个套件（security 由 security-smoke 执行）`);
    return 0;
  }
  if (args.includes('--list')) {
    for (const [shard, list] of Object.entries(SHARDS)) console.log(`shard ${shard}: ${list.join(',')}`);
    return 0;
  }
  const shardIndex = args.indexOf('--shard');
  if (shardIndex >= 0) {
    assertValidShards();
    const shard = args[shardIndex + 1];
    if (!shard) throw new Error('--shard 需要分片编号');
    const list = shardSuites(shard);
    console.log(`[acceptance-runner] 分片 ${shard}：${list.join(', ')}`);
    const results = runSuites(list);
    return results.every((item) => item.status === 0) ? 0 : 1;
  }
  const affectedIndex = args.indexOf('--affected');
  if (affectedIndex >= 0) {
    const file = args[affectedIndex + 1];
    const files = readChangedFiles(file);
    const list = affectedSuites(files);
    console.log(`[acceptance-runner] 受影响套件（${files.length} 个变更文件）：${list.join(', ')}`);
    const results = runSuites(list);
    return results.every((item) => item.status === 0) ? 0 : 1;
  }
  throw new Error('用法： --check | --list | --shard <n> | --affected <changed-files.txt>');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    console.error(`[acceptance-runner] ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
