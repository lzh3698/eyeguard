#!/usr/bin/env node
// D-505 性能回归门禁：对核心纯逻辑/报告路径采样 p95，超过基线 20% 即失败。
//
// 用法：
//   node scripts/perf-gate.mjs                 # 按 docs/perf-baseline.json 比较
//   node scripts/perf-gate.mjs --update        # 重建基线（仅基线平台）
//   node scripts/perf-gate.mjs --self-test     # 注入 25% 退化，验证门禁确实会失败
//   node scripts/perf-gate.mjs --samples 40    # 调整采样数
//
// 口径：
// - 每个操作在独立子进程中采样，避免互相污染 JIT/GC；
// - 先热身 2 次，再采 N 次，报告 p95 与中位数；
// - 只在录制基线的平台（Windows）执行比较；其他平台明确跳过，不伪造成通过；
// - 基线缺失的操作按失败处理（零静默），不允许「没测过就算通过」。
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { performance } from 'node:perf_hooks';
import os from 'node:os';

const require = createRequire(import.meta.url);
const root = fileURLToPath(new URL('..', import.meta.url));
const args = parseArgs(process.argv.slice(2));
const outDir = path.resolve(root, args.out ?? '.tmp/perf-gate');
const baselinePath = path.resolve(root, args.baseline ?? 'docs/perf-baseline.json');
const platform = `${process.platform}-${process.arch}`;
const cpuModel = os.cpus()[0]?.model ?? 'unknown';

function parseArgs(argv) {
  const parsed = {
    samples: 25,
    op: undefined,
    out: undefined,
    baseline: undefined,
    update: false,
    selfTest: false,
    threshold: undefined,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i];
    if (key === '--samples') { parsed.samples = Number(argv[i + 1]); i += 1; }
    else if (key === '--op') { parsed.op = argv[i + 1]; i += 1; }
    else if (key === '--out') { parsed.out = argv[i + 1]; i += 1; }
    else if (key === '--baseline') { parsed.baseline = argv[i + 1]; i += 1; }
    else if (key === '--update') { parsed.update = true; }
    else if (key === '--self-test') { parsed.selfTest = true; }
    else if (key === '--threshold') { parsed.threshold = Number(argv[i + 1]); i += 1; }
    else throw new Error(`未知参数：${key}`);
  }
  if (!Number.isSafeInteger(parsed.samples) || parsed.samples < 5 || parsed.samples > 200) {
    throw new Error(`--samples 必须是 5..200 的整数，收到 ${parsed.samples}`);
  }
  if (parsed.threshold !== undefined && (!Number.isFinite(parsed.threshold) || parsed.threshold < 0)) {
    throw new Error(`--threshold 必须是非负数，收到 ${parsed.threshold}`);
  }
  return parsed;
}

function runGate() {
  if (!existsSync(path.join(root, 'dist/perf/gate.js'))) {
    throw new Error('缺少 dist/perf/gate.js，请先运行 node node_modules/typescript/bin/tsc -p tsconfig.json');
  }
  mkdirSync(outDir, { recursive: true });

  const baseline = args.update ? null : loadBaseline();
  const currentEnv = {
    platform,
    arch: process.arch,
    cpuModel,
    cpuCount: os.cpus().length,
    memoryBucketGb: Math.max(1, Math.round(os.totalmem() / (1024 ** 3))),
    node: process.version,
  };
  const gate = require(path.join(root, 'dist/perf/gate.js'));
  const hardwareFingerprint = gate.environmentFingerprint(currentEnv);
  if (baseline) {
    const compatibility = gate.evaluateBaselineEnvironment(baseline, currentEnv);
    if (!compatibility.compatible) {
      console.log(`[perf-gate] 跳过：运行环境与基线指纹不一致（当前 ${compatibility.fingerprint}；${compatibility.reasons.join('；')}）——只做同平台/同硬件基线比较，不伪造成通过或失败`);
      return;
    }
  }

  const measurements = [];
  for (const name of Object.keys(OPERATIONS)) {
    const child = spawnSync(
      process.execPath,
      [
        fileURLToPath(import.meta.url),
        '--op', name,
        '--samples', String(args.samples),
        '--out', outDir,
      ],
      { cwd: root, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 },
    );
    const line = (child.stdout ?? '').split(/\r?\n/).find((item) => item.startsWith('RESULT '));
    if (child.status !== 0 || !line) {
      console.error(`[perf-gate] 操作 ${name} 采样失败（exit=${child.status}）`);
      if (child.stdout) console.error(child.stdout);
      if (child.stderr) console.error(child.stderr);
      process.exitCode = 1;
      return;
    }
    measurements.push(JSON.parse(line.slice('RESULT '.length)));
  }

  if (args.update) {
    const payload = {
      schemaVersion: 'eyeguard.perf/1',
      recordedAt: new Date().toISOString(),
      node: process.version,
      platform,
      cpuModel,
      cpuCount: currentEnv.cpuCount,
      memoryBucketGb: currentEnv.memoryBucketGb,
      hardwareFingerprint,
      thresholdPct: 20,
      operations: Object.fromEntries(measurements.map((item) => [
        item.name,
        {
          p95Ms: item.p95Ms,
          medianMs: item.medianMs,
          samples: item.samples,
          workload: OPERATIONS[item.name].workload,
        },
      ])),
    };
    writeFileSync(baselinePath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
    console.log(`[perf-gate] 基线已写入 ${path.relative(root, baselinePath).replace(/\\/g, '/')}`);
    printTable(measurements, Object.fromEntries(measurements.map((item) => [item.name, item.p95Ms])));
    return;
  }

  const thresholdPct = args.threshold ?? baseline.thresholdPct;
  // 自检不依赖当前机器快慢：直接用基线 p95 × 1.25 造一个确定性 25% 退化，
  // 保证「门禁能否拦截」这件事本身可复现，而不是碰运气。
  const actualForCompare = args.selfTest
    ? Object.entries(baseline.operations).map(([name, item]) => ({
      name,
      p95Ms: round(item.p95Ms * 1.25),
      medianMs: round((item.medianMs ?? item.p95Ms) * 1.25),
      samples: item.samples,
    }))
    : measurements;
  const comparison = compare(actualForCompare, baseline, thresholdPct);
  const decision = gate.classifyPerfGate({
    baseline,
    measurements: actualForCompare,
    currentEnvironment: currentEnv,
    thresholdPct,
    hostLoadRatio: os.loadavg ? undefined : undefined,
  });

  printTable(measurements, Object.fromEntries(
    Object.entries(baseline.operations).map(([name, item]) => [name, item.p95Ms]),
  ));

  if (args.selfTest) {
    const expected = Object.keys(baseline.operations).length;
    if (comparison.ok || comparison.violations.length !== expected || decision.status !== 'regression') {
      console.error(
        `[perf-gate] 自检失败：期望拦截 ${expected} 项并判定 regression，实际 ${comparison.violations.length} 项/status=${decision.status}`,
      );
      process.exitCode = 1;
      return;
    }
    console.log(`[perf-gate] 自检通过：确定性注入 25% 退化被拦截（${comparison.violations.length}/${expected} 项）`);
    return;
  }

  if (decision.status === 'missing_baseline') {
    console.error(`[perf-gate] 缺少基线：${comparison.missingBaseline.join(', ')}`);
    for (const line of decision.explanation) console.error(`[perf-gate] ${line}`);
    process.exitCode = 1;
    return;
  }
  if (decision.status === 'skipped_environment') {
    console.log(`[perf-gate] 跳过：${decision.environment.reasons.join('；')}`);
    return;
  }
  if (decision.status === 'host_noise_suspected') {
    console.warn(`[perf-gate] 疑似主机噪声（不作为代码回归阻断）：${decision.explanation.join('；')}`);
    for (const violation of comparison.violations) {
      console.warn(`[perf-gate] 越界项：${violation.name} p95 ${fmt(violation.actualP95Ms)} > 允许 ${fmt(violation.allowedP95Ms)}`);
    }
    return;
  }
  for (const violation of comparison.violations) {
    console.error(
      `[perf-gate] 回归：${violation.name} p95 ${fmt(violation.actualP95Ms)} > ` +
      `允许 ${fmt(violation.allowedP95Ms)}（基线 ${fmt(violation.baselineP95Ms)}，` +
      `+${((violation.ratio - 1) * 100).toFixed(1)}%）`,
    );
  }
  if (!decision.ok) {
    for (const line of decision.explanation) console.error(`[perf-gate] ${line}`);
    process.exitCode = 1;
    return;
  }
  console.log(`[perf-gate] 通过：${measurements.length} 项均未超过基线 ${thresholdPct}%`);
}

function compare(measurements, baseline, thresholdPct) {
  const { comparePerf } = require(path.join(root, 'dist/perf/gate.js'));
  return comparePerf(baseline, measurements, thresholdPct);
}

function loadBaseline() {
  if (!existsSync(baselinePath)) {
    throw new Error(`缺少性能基线 ${path.relative(root, baselinePath)}；先运行 --update`);
  }
  return JSON.parse(readFileSync(baselinePath, 'utf8'));
}

function printTable(measurements, baselineP95) {
  console.log('[perf-gate] 操作          p95        中位数     基线p95    比例');
  for (const item of measurements) {
    const base = baselineP95[item.name];
    const ratio = typeof base === 'number' && base > 0 ? `${(item.p95Ms / base).toFixed(2)}x` : '-';
    console.log(
      `[perf-gate] ${item.name.padEnd(13)} ${fmt(item.p95Ms).padEnd(10)} ${fmt(item.medianMs).padEnd(9)} ` +
      `${(typeof base === 'number' ? fmt(base) : '-').padEnd(10)} ${ratio}`,
    );
  }
}

async function runOperation(name) {
  const operation = OPERATIONS[name];
  if (!operation) throw new Error(`未知操作：${name}`);
  mkdirSync(outDir, { recursive: true });

  const prepared = await operation.prepare();
  const repeat = operation.repeat ?? 1;
  const runOnce = async () => {
    for (let r = 0; r < repeat; r += 1) await operation.run(prepared);
  };
  for (let i = 0; i < 2; i += 1) await runOnce();

  const samples = [];
  for (let i = 0; i < args.samples; i += 1) {
    if (global.gc) global.gc();
    const started = performance.now();
    await runOnce();
    samples.push(performance.now() - started);
  }
  const sorted = [...samples].sort((a, b) => a - b);
  const result = {
    name,
    samples: samples.length,
    minMs: round(sorted[0]),
    medianMs: round(median(sorted)),
    p95Ms: round(sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1)]),
    maxMs: round(sorted[sorted.length - 1]),
  };
  console.log(`RESULT ${JSON.stringify(result)}`);
}

const OPERATIONS = {
  verdict: {
    workload: '50 × [500 × evaluateSceneVerdict(50 checks)]',
    repeat: 50,
    prepare() {
      const { evaluateSceneVerdict } = require(path.join(root, 'dist/verdict/engine.js'));
      const checks = Array.from({ length: 50 }, (_, index) => ({
        id: `c-${index}`,
        source: 'check',
        type: 'deterministic',
        kind: 'expr',
        description: 'perf check',
        status: index % 7 === 0 ? 'fail' : 'pass',
      }));
      const input = {
        checks,
        capture: { consoleErrors: [], pageErrors: [], networkFailures: [] },
        diff: { status: 'not_applicable', threshold: 0.001 },
        baseline: { status: 'not_applicable' },
        gate: { allowUnknown: false, requireAllChecksCompiled: true },
        consoleErrorsEnabled: true,
        networkFailuresEnabled: true,
      };
      return { evaluateSceneVerdict, input };
    },
    run({ evaluateSceneVerdict, input }) {
      for (let i = 0; i < 500; i += 1) evaluateSceneVerdict(input);
    },
  },
  'sarif-1k': {
    workload: '20 × [1,000 findings → SARIF + 2-space JSON]',
    repeat: 20,
    prepare() {
      const { securityFindingsToSarif } = require(path.join(root, 'dist/security/sarif.js'));
      const findings = buildFindings(1000);
      return { securityFindingsToSarif, findings };
    },
    run({ securityFindingsToSarif, findings }) {
      const sarif = securityFindingsToSarif(findings);
      return JSON.stringify(sarif, null, 2);
    },
  },
  'markdown-1k': {
    workload: '20 × [1,000 findings → renderMarkdown]',
    repeat: 20,
    prepare() {
      const { renderMarkdown } = require(path.join(root, 'dist/report/markdown.js'));
      return { renderMarkdown, result: fixtureWithFindings(1000) };
    },
    run({ renderMarkdown, result }) {
      return renderMarkdown(result);
    },
  },
  'html-1k': {
    workload: '20 × [1,000 findings → renderHtml]',
    repeat: 20,
    prepare() {
      const { renderHtml } = require(path.join(root, 'dist/report/html.js'));
      return { renderHtml, result: fixtureWithFindings(1000) };
    },
    run({ renderHtml, result }) {
      return renderHtml(result);
    },
  },
  'config-100': {
    workload: '8 × [100 scenes → loadConfig（YAML + zod）]',
    repeat: 8,
    async prepare() {
      const { loadConfig } = require(path.join(root, 'dist/config/load.js'));
      const file = path.join(outDir, 'config-100.yaml');
      writeFileSync(file, buildConfigYaml(100), 'utf8');
      return { loadConfig, file };
    },
    async run({ loadConfig, file }) {
      const config = await loadConfig(file);
      if (config.scenes.length !== 100) throw new Error('配置加载场景数不符');
    },
  },
};

function fixtureWithFindings(count) {
  const base = JSON.parse(readFileSync(path.join(root, 'test/fixtures/report/api.json'), 'utf8'));
  const findings = buildFindings(count);
  base.security = {
    schemaVersion: 'eyeguard.security/1',
    status: 'checked',
    mode: 'audit',
    startedAt: '2026-12-15T00:00:00.000Z',
    finishedAt: '2026-12-15T00:00:01.000Z',
    durationMs: 1000,
    target: 'perf-gate',
    sandbox: { mode: 'none', available: true },
    scanners: [
      { id: 'sast', status: 'findings', required: true, findingCount: count, durationMs: 1000, toolVersion: 'perf-gate' },
    ],
    findings,
    summary: {
      critical: findings.filter((item) => item.severity === 'critical').length,
      high: findings.filter((item) => item.severity === 'high').length,
      medium: findings.filter((item) => item.severity === 'medium').length,
      low: findings.filter((item) => item.severity === 'low').length,
      info: findings.filter((item) => item.severity === 'info').length,
      open: findings.filter((item) => item.status === 'open').length,
      accepted: findings.filter((item) => item.status === 'accepted').length,
      falsePositive: findings.filter((item) => item.status === 'false_positive').length,
      scannerErrors: 0,
      requiredMissing: 0,
    },
    verdictImpact: 'none',
    reasons: [],
    artifacts: { json: 'security.json', sarif: 'security.sarif' },
  };
  base.artifacts = {
    ...(base.artifacts ?? {}),
    securityJson: 'security.json',
    securitySarif: 'security.sarif',
  };
  return base;
}

function buildFindings(count) {
  const severities = ['critical', 'high', 'medium', 'low', 'info'];
  const statuses = ['open', 'open', 'open', 'accepted', 'false_positive'];
  return Array.from({ length: count }, (_, index) => ({
    id: `PERF-${String(index + 1).padStart(5, '0')}`,
    scanner: 'sast',
    ruleId: `RULE-${String(index % 200).padStart(3, '0')}`,
    title: `性能样本安全发现 #${index + 1}`,
    description: '用于 perf-gate 的确定性安全发现样本，不包含真实漏洞信息。',
    severity: severities[index % severities.length],
    confidence: 0.8,
    status: statuses[index % statuses.length],
    fingerprint: `perf-${index.toString(16).padStart(8, '0')}`,
    file: `src/module-${index % 100}.ts`,
    line: (index % 1000) + 1,
    cwe: index % 7 === 0 ? ['CWE-79'] : undefined,
    remediation: '按安全基线修复并重新扫描。',
  }));
}

function buildConfigYaml(scenes) {
  const lines = [
    'project: perf-config',
    'type: web',
    'base_url: http://127.0.0.1:5210',
    'browser: chromium',
    'headless: true',
    'scenes:',
  ];
  for (let i = 0; i < scenes; i += 1) {
    lines.push(
      `  - name: scene-${String(i + 1).padStart(4, '0')}`,
      '    actions:',
      `      - goto: /page-${i % 20}`,
      '    checks:',
      '      - type: deterministic',
      '        expr: "document.body !== null"',
      '        description: "页面已渲染"',
    );
  }
  return `${lines.join('\n')}\n`;
}

function median(sorted) {
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[middle - 1] + sorted[middle]) / 2 : sorted[middle];
}

function round(value) {
  return Math.round(value * 100) / 100;
}

function fmt(value) {
  return `${value.toFixed(2)}ms`;
}

if (args.op) {
  await runOperation(args.op);
} else {
  runGate();
}
