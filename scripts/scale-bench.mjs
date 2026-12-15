#!/usr/bin/env node
// 规模基准（D-502 / D-503）：在单一进程内生成确定性负载，测量真实产物的生成耗时与内存峰值。
//
// 用法：
//   node scripts/scale-bench.mjs --suite artifacts --findings 100000
//   node scripts/scale-bench.mjs --suite artifacts --findings 100000 --repeat 3
//   node scripts/scale-bench.mjs --suite artifacts --stage html   # 内部使用：单阶段子进程
//
// 设计约束（零静默）：
// - 每个阶段在独立子进程中执行，`process.resourceUsage().maxRSS` 才是该阶段的独立峰值；
// - 数据集构造时间单独记录，不计入渲染耗时；但 RSS 峰值包含数据集本身，报告里写清楚；
// - 输出必须落到磁盘并回读校验，不把「函数返回了字符串」当成产物生成成功；
// - Stage 失败以非 0 退出，汇总表不会把缺失阶段当成 0ms。
import { readFileSync, writeFileSync, mkdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { performance } from 'node:perf_hooks';

const require = createRequire(import.meta.url);
const root = fileURLToPath(new URL('..', import.meta.url));
const args = parseArgs(process.argv.slice(2));
const outDir = path.resolve(root, args.out ?? '.tmp/scale-bench');

if (args.stage) {
  await runStage(args.stage);
} else {
  runSuite();
}

function parseArgs(argv) {
  const parsed = {
    suite: 'artifacts',
    findings: 100000,
    scenes: 1000,
    repeat: 3,
    stage: undefined,
    out: undefined,
    json: undefined,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i];
    const value = argv[i + 1];
    if (key === '--suite') { parsed.suite = value; i += 1; }
    else if (key === '--findings') { parsed.findings = Number(value); i += 1; }
    else if (key === '--scenes') { parsed.scenes = Number(value); i += 1; }
    else if (key === '--repeat') { parsed.repeat = Number(value); i += 1; }
    else if (key === '--stage') { parsed.stage = value; i += 1; }
    else if (key === '--out') { parsed.out = value; i += 1; }
    else if (key === '--json') { parsed.json = value; i += 1; }
    else throw new Error(`未知参数：${key}`);
  }
  if (!Number.isSafeInteger(parsed.findings) || parsed.findings < 1 || parsed.findings > 200000) {
    throw new Error(`--findings 必须是 1..200000 的整数，收到 ${parsed.findings}`);
  }
  if (!Number.isSafeInteger(parsed.scenes) || parsed.scenes < 1 || parsed.scenes > 5000) {
    throw new Error(`--scenes 必须是 1..5000 的整数，收到 ${parsed.scenes}`);
  }
  if (!Number.isSafeInteger(parsed.repeat) || parsed.repeat < 1 || parsed.repeat > 10) {
    throw new Error(`--repeat 必须是 1..10 的整数，收到 ${parsed.repeat}`);
  }
  if (parsed.suite !== 'artifacts' && parsed.suite !== 'config') {
    throw new Error(`--suite 只支持 artifacts / config，收到 ${parsed.suite}`);
  }
  return parsed;
}

function runSuite() {
  mkdirSync(outDir, { recursive: true });
  const stages = args.suite === 'artifacts' ? ['sarif', 'markdown', 'html'] : ['config'];
  const results = [];
  let failed = 0;
  for (const stage of stages) {
    const child = spawnSync(
      process.execPath,
      [
        '--expose-gc',
        fileURLToPath(import.meta.url),
        '--suite', args.suite,
        '--findings', String(args.findings),
        '--scenes', String(args.scenes),
        '--repeat', String(args.repeat),
        '--stage', stage,
        '--out', outDir,
      ],
      { cwd: root, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 },
    );
    const line = (child.stdout ?? '').split(/\r?\n/).find((item) => item.startsWith('RESULT '));
    if (child.status !== 0 || !line) {
      failed += 1;
      console.error(`[scale-bench] ${stage} 失败（exit=${child.status}）`);
      if (child.stdout) console.error(child.stdout);
      if (child.stderr) console.error(child.stderr);
      continue;
    }
    results.push(JSON.parse(line.slice('RESULT '.length)));
  }

  const report = {
    schemaVersion: 'eyeguard.scale-bench/1',
    generatedAt: new Date().toISOString(),
    node: process.version,
    platform: `${process.platform}-${process.arch}`,
    suite: args.suite,
    inputs: { findings: args.findings, scenes: args.scenes, repeat: args.repeat },
    fixture: 'test/fixtures/report/api.json',
    stages: results,
    notes: [
      '每个阶段在独立子进程中执行；datasetRssMb 为数据集构造后（触发 GC）的峰值，maxRssMb 为含渲染与写盘的进程峰值。',
      '渲染耗时只统计产物生成与写盘，不含数据集构造（buildMs 单独记录）。',
      '输出文件已回读校验结构与条目数，未通过校验的阶段不会出现在本表中。',
    ],
  };

  const summaryPath = args.json ? path.resolve(root, args.json) : path.join(outDir, `${args.suite}-summary.json`);
  writeFileSync(summaryPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');

  console.log(`规模基准：suite=${args.suite} findings=${args.findings} scenes=${args.scenes} repeat=${args.repeat}`);
  console.log('阶段      中位耗时    最快    最慢    产物大小     数据集RSS    进程峰值RSS');
  for (const stage of results) {
    console.log(
      `${stage.stage.padEnd(9)} ${fmtMs(stage.medianMs).padEnd(10)} ${fmtMs(stage.minMs).padEnd(7)} ` +
      `${fmtMs(stage.maxMs).padEnd(7)} ${fmtBytes(stage.bytes).padEnd(12)} ` +
      `${stage.datasetRssMb.toFixed(1).padEnd(12)} ${stage.maxRssMb.toFixed(1)} MiB`,
    );
  }
  console.log(`汇总：${summaryPath}`);
  if (failed > 0) process.exitCode = 1;
}

function runStage(stage) {
  if (args.suite === 'artifacts') {
    return runArtifactsStage(stage);
  }
  return runConfigStage(stage);
}

function runArtifactsStage(stage) {
  const { securityFindingsToSarif } = requireDist('security/sarif.js');
  const { renderMarkdown } = requireDist('report/markdown.js');
  const { renderHtml } = requireDist('report/html.js');

  const fixturePath = path.join(root, 'test/fixtures/report/api.json');
  const base = JSON.parse(readFileSync(fixturePath, 'utf8'));
  const startedAt = performance.now();
  const findings = buildFindings(args.findings);
  const security = buildSecurity(findings);
  base.security = security;
  base.artifacts = mergeArtifacts(base.artifacts, security.artifacts);
  const buildMs = performance.now() - startedAt;

  mkdirSync(outDir, { recursive: true });
  if (global.gc) global.gc();
  const datasetRssMb = process.resourceUsage().maxRSS / 1024;
  const durations = [];
  let bytes = 0;
  let outputs = [];
  for (let i = 0; i < args.repeat; i += 1) {
    if (global.gc) global.gc();
    const started = performance.now();
    if (stage === 'sarif') {
      const sarif = securityFindingsToSarif(security.findings);
      const text = `${JSON.stringify(sarif, null, 2)}\n`;
      const file = path.join(outDir, `security-${args.findings}.sarif`);
      writeFileSync(file, text, 'utf8');
      bytes = statSync(file).size;
      outputs = [file];
    } else if (stage === 'markdown') {
      const text = renderMarkdown(base);
      const file = path.join(outDir, `report-${args.findings}.md`);
      writeFileSync(file, text, 'utf8');
      bytes = statSync(file).size;
      outputs = [file];
    } else if (stage === 'html') {
      const text = renderHtml(base);
      const file = path.join(outDir, `report-${args.findings}.html`);
      writeFileSync(file, text, 'utf8');
      bytes = statSync(file).size;
      outputs = [file];
    } else {
      throw new Error(`未知阶段：${stage}`);
    }
    durations.push(performance.now() - started);
  }

  // 在回读校验前取峰值：SARIF 校验要 JSON.parse 88 MiB 文本，会让 maxRSS
  // 把「验证成本」算进「生成成本」。
  const peakRssMb = process.resourceUsage().maxRSS / 1024;
  verifyArtifacts(stage, outputs, base);
  const usage = process.memoryUsage();
  emit({
    stage,
    buildMs: round(buildMs),
    runs: durations.map(round),
    minMs: round(Math.min(...durations)),
    medianMs: round(median(durations)),
    maxMs: round(Math.max(...durations)),
    bytes,
    files: outputs.map((file) => path.relative(root, file).replace(/\\/g, '/')),
    datasetRssMb,
    maxRssMb: peakRssMb,
    heapUsedMb: usage.heapUsed / 1024 / 1024,
  });
}

async function runConfigStage(stage) {
  // D-502：1,000 场景的配置生成 + 解析 + 校验 + 汇总。真实走 config 加载入口，
  // 不用手写对象绕过 zod 校验。
  const { loadConfig } = requireDist('config/load.js');
  const startedAt = performance.now();
  const yaml = buildConfigYaml(args.scenes);
  const configFile = path.join(outDir, `config-${args.scenes}.yaml`);
  mkdirSync(outDir, { recursive: true });
  writeFileSync(configFile, yaml, 'utf8');
  const buildMs = performance.now() - startedAt;

  if (global.gc) global.gc();
  const datasetRssMb = process.resourceUsage().maxRSS / 1024;
  const durations = [];
  let bytes = 0;
  let outputs = [];
  for (let i = 0; i < args.repeat; i += 1) {
    if (global.gc) global.gc();
    const started = performance.now();
    const config = await loadConfig(configFile);
    const summary = {
      scenes: config.scenes.length,
      checks: config.scenes.reduce((total, scene) => total + scene.checks.length, 0),
    };
    const file = path.join(outDir, `config-${args.scenes}-summary.json`);
    writeFileSync(file, `${JSON.stringify(summary, null, 2)}\n`, 'utf8');
    bytes = statSync(file).size;
    outputs = [file];
    durations.push(performance.now() - started);
    if (summary.scenes !== args.scenes) {
      throw new Error(`场景数不符：期望 ${args.scenes}，实际 ${summary.scenes}`);
    }
  }

  const usage = process.memoryUsage();
  emit({
    stage: 'config',
    buildMs: round(buildMs),
    runs: durations.map(round),
    minMs: round(Math.min(...durations)),
    medianMs: round(median(durations)),
    maxMs: round(Math.max(...durations)),
    bytes,
    files: outputs.map((file) => path.relative(root, file).replace(/\\/g, '/')),
    datasetRssMb,
    maxRssMb: process.resourceUsage().maxRSS / 1024,
    heapUsedMb: usage.heapUsed / 1024 / 1024,
  });
}

function buildFindings(count) {
  const severities = ['critical', 'high', 'medium', 'low', 'info'];
  const statuses = ['open', 'open', 'open', 'accepted', 'false_positive'];
  const scanners = ['secrets', 'sast', 'dependencies', 'dast', 'container'];
  const findings = new Array(count);
  for (let i = 0; i < count; i += 1) {
    const severity = severities[i % severities.length];
    findings[i] = {
      id: `SEC-${String(i + 1).padStart(7, '0')}`,
      scanner: scanners[i % scanners.length],
      ruleId: `RULE-${String(i % 200).padStart(3, '0')}`,
      title: `合成安全发现 #${i + 1}：硬编码凭据/注入模式示例`,
      description: `第 ${i + 1} 条合成发现，用于测量 10 万条量级下 SARIF / Markdown / HTML 产物的生成时间与内存峰值。`,
      severity,
      confidence: 0.5 + (i % 50) / 100,
      status: statuses[i % statuses.length],
      fingerprint: `fp-${(i * 2654435761 % 2 ** 32).toString(16).padStart(8, '0')}`,
      cwe: i % 7 === 0 ? [`CWE-${(i % 900) + 1}`] : undefined,
      cve: i % 97 === 0 ? [`CVE-2024-${String(i % 99999).padStart(5, '0')}`] : undefined,
      package: i % 11 === 0 ? `pkg-${i % 500}@1.${i % 20}.0` : undefined,
      file: `src/module-${i % 500}/handler-${i % 37}.ts`,
      line: (i % 5000) + 1,
      evidence: `const token = "redacted-${i}";`,
      remediation: '改为从环境变量或密钥管理服务读取，并补充回归用例。',
      firstSeenAt: '2026-12-01T00:00:00.000Z',
      lastSeenAt: '2026-12-14T00:00:00.000Z',
    };
  }
  return findings;
}

function buildSecurity(findings) {
  const summary = { critical: 0, high: 0, medium: 0, low: 0, info: 0, open: 0, accepted: 0, falsePositive: 0, scannerErrors: 0, requiredMissing: 0 };
  for (const finding of findings) {
    summary[finding.severity] += 1;
    if (finding.status === 'open') summary.open += 1;
    else if (finding.status === 'accepted') summary.accepted += 1;
    else if (finding.status === 'false_positive') summary.falsePositive += 1;
  }
  return {
    schemaVersion: 'eyeguard.security/1',
    status: 'checked',
    mode: 'audit',
    startedAt: '2026-12-14T00:00:00.000Z',
    finishedAt: '2026-12-14T00:00:01.000Z',
    durationMs: 1000,
    target: 'scale-bench',
    sandbox: { mode: 'none', available: true },
    scanners: [
      { id: 'sast', status: 'findings', required: true, findingCount: findings.length, durationMs: 1000, toolVersion: 'scale-bench' },
    ],
    findings,
    summary,
    verdictImpact: 'none',
    reasons: [],
    artifacts: { json: 'security.json', sarif: 'security.sarif' },
  };
}

function mergeArtifacts(artifacts, securityArtifacts) {
  const merged = { ...(artifacts ?? {}) };
  merged.securityJson = securityArtifacts.json;
  merged.securitySarif = securityArtifacts.sarif;
  return merged;
}

function verifyArtifacts(stage, outputs, result) {
  if (outputs.length === 0) throw new Error('没有生成任何产物');
  const file = outputs[0];
  const text = readFileSync(file, 'utf8');
  if (stage === 'sarif') {
    const sarif = JSON.parse(text);
    const count = sarif?.runs?.[0]?.results?.length;
    if (count !== args.findings) throw new Error(`SARIF 条目数不符：期望 ${args.findings}，实际 ${count}`);
  } else if (stage === 'markdown') {
    if (!text.includes('## 项目安全审查')) throw new Error('Markdown 缺少安全审查区块');
    if (!text.includes(`开放 ${result.security.summary.open}`)) throw new Error('Markdown 安全汇总未落盘');
  } else if (stage === 'html') {
    if (!text.includes('安全发现')) throw new Error('HTML 缺少安全发现区块');
    const first = `合成安全发现 #1：`;
    const last = `合成安全发现 #${args.findings}：`;
    if (!text.includes(first)) throw new Error('HTML 缺少首条安全发现');
    if (!text.includes(last)) throw new Error('HTML 缺少末条安全发现');
  } else if (stage === 'config') {
    const summary = JSON.parse(text);
    if (summary.scenes !== args.scenes) throw new Error(`配置汇总场景数不符：${summary.scenes}`);
  }
}

function buildConfigYaml(scenes) {
  const lines = [
    'project: scale-bench',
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
      `      - goto: /page-${i % 100}`,
      '    checks:',
      '      - type: deterministic',
      '        expr: "document.body !== null"',
      '        description: "页面已渲染"',
    );
  }
  return `${lines.join('\n')}\n`;
}

function requireDist(relative) {
  return require(path.join(root, 'dist', relative));
}

function emit(result) {
  console.log(`RESULT ${JSON.stringify(result)}`);
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[middle - 1] + sorted[middle]) / 2 : sorted[middle];
}

function round(value) {
  return Math.round(value * 10) / 10;
}

function fmtMs(ms) {
  return `${ms.toFixed(1)}ms`;
}

function fmtBytes(bytes) {
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(2)} MiB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${bytes} B`;
}
