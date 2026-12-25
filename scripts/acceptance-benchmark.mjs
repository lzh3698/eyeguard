// E-101 分域缺陷基准验收：真实执行 11 域基准工程与自动注入变体，核对统计指标、证据完整率与 false pass 门禁。
import { spawnSync } from 'node:child_process';
import { mkdir, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tempDir = path.join(root, '.tmp', 'acceptance-benchmark');
const reportPath = path.join(tempDir, 'report.json');
const engineModule = await import(pathToFileURL(path.join(root, 'dist', 'benchmark', 'engine.js')).href);
const manifestModule = await import(pathToFileURL(path.join(root, 'dist', 'benchmark', 'manifest.js')).href);
const { evaluateBenchmark } = engineModule;
const { parseBenchmarkManifest } = manifestModule;

const checks = [];
let failed = 0;

function record(name, ok, detail = '') {
  checks.push({ name, ok, detail });
  if (!ok) failed += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
}

function output(proc) {
  return `${proc.stdout ?? ''}\n${proc.stderr ?? ''}`;
}

async function main() {
  await rm(tempDir, { recursive: true, force: true });
  await mkdir(tempDir, { recursive: true });
  const proc = spawnSync(process.execPath, [
    path.join(root, 'scripts', 'run-benchmark.mjs'),
    '--manifest', path.join(root, 'benchmarks', 'seeded-defects.yaml'),
    '--out', reportPath,
  ], {
    cwd: root,
    encoding: 'utf8',
    timeout: 600000,
    windowsHide: true,
  });
  let report = {};
  try {
    report = JSON.parse(await readFile(reportPath, 'utf8'));
  } catch {
    report = {};
  }
  const out = output(proc);
  const domains = Object.keys(report.domains ?? {}).sort();
  record(
    '分域缺陷基准：真实运行 11 域 22 变体且门禁通过',
    proc.status === 0
      && report.schema === 'eyeguard.benchmark/1'
      && report.gate?.passed === true
      && report.metrics?.totalVariants === 22
      && report.metrics?.executed === 22
      && report.metrics?.blocked === 0
      && report.metrics?.errors === 0
      && report.metrics?.defects === 11
      && report.metrics?.controls === 11
      && domains.length === 11
      && report.metrics?.detected === 11
      && report.metrics?.falsePass === 0
      && report.metrics?.falsePositive === 0
      && report.gate?.reasons?.length === 0
      && out.includes('web/clean')
      && out.includes('web/home-overflow')
      && out.includes('security/vulnerable')
      && out.includes('verdict=blocked'),
    `exit=${proc.status}, pass=${report.gate?.passed}, total=${report.metrics?.totalVariants}, domains=${domains.length}, recall=${report.metrics?.recall}`,
  );
  record(
    '基准统计：recall / false pass / false positive / 定位准确率 / 证据完整率均可复算',
    report.metrics?.recall === 100
      && report.metrics?.falsePassRate === 0
      && report.metrics?.falsePositiveRate === 0
      && report.metrics?.evidenceCompleteness === 100
      && typeof report.metrics?.localizationAccuracy === 'number'
      && report.metrics.localizationAccuracy >= 90
      && report.metrics.localizationAccuracy <= 100
      && report.categories?.length === 11
      && report.variants?.filter((item) => item.evidenceComplete).length === 22
      && report.variants?.filter((item) => item.classification === undefined).length === 22,
    `recall=${report.metrics?.recall}, fpRate=${report.metrics?.falsePositiveRate}, locate=${report.metrics?.localizationAccuracy}, evidence=${report.metrics?.evidenceCompleteness}`,
  );
  record(
    '统计口径：证据/定位/核心缺陷 false pass 门禁反例失败闭合',
    report.gate?.passed === true
      && report.variants?.every((item) => item.kind === 'control'
        ? item.status === 'clean'
        : item.status === 'detected' && item.actualVerdict === item.expectedVerdict),
    `variants=${report.variants?.length}`,
  );

  const domains11 = ['web', 'api', 'cli', 'desktop', 'game2d', 'game3d', 'library', 'perf', 'embedded', 'security', 'business'];
  const synthetic = parseBenchmarkManifest({
    schema: 'eyeguard.benchmark-manifest/1',
    name: 'false-pass-counterexample',
    cases: domains11.map((domain) => ({
      id: `c-${domain}`,
      domain,
      environment: 'local-test',
      source: 'examples/demo/eyeguard.yaml',
      variants: [
        { id: 'clean', kind: 'control', core: true, expected_verdict: 'pass' },
        {
          id: 'seeded',
          kind: 'defect',
          defect_category: `${domain}-core`,
          core: true,
          expected_verdict: 'blocked',
          expected_scene: 'main',
          expected_check: 'c1',
        },
      ],
    })),
  });
  const positive = synthetic.cases.flatMap((entry) => entry.variants.map((variant) => ({
    caseId: entry.id,
    variantId: variant.id,
    status: 'executed',
    verdict: variant.kind === 'control' ? 'pass' : 'blocked',
    scenes: [{ name: 'main', checks: [{ id: 'c1', description: 'check', status: variant.kind === 'control' ? 'pass' : 'fail' }] }],
    evidence: { resultJson: true, reportMarkdown: true, reportHtml: true, artifacts: [], missingRefs: [] },
  })));
  const falsePassReport = evaluateBenchmark(synthetic, positive.map((item) => (
    item.caseId === 'c-api' && item.variantId === 'seeded'
      ? { ...item, verdict: 'pass', scenes: [{ name: 'main', checks: [{ id: 'c1', description: 'check', status: 'pass' }] }] }
      : item
  )));
  record(
    '门禁反例：核心缺陷类别出现 false pass 时门禁不通过并指出类别',
    falsePassReport.gate.passed === false
      && falsePassReport.gate.coreFalsePassCategories.includes('api-core')
      && falsePassReport.metrics.falsePass === 1
      && falsePassReport.gate.reasons.some((reason) => reason.includes('api-core')),
    `categories=${falsePassReport.gate.coreFalsePassCategories.join(',')}, falsePass=${falsePassReport.metrics.falsePass}`,
  );
  let mockRejected = false;
  try {
    parseBenchmarkManifest({
      schema: 'eyeguard.benchmark-manifest/1',
      name: 'mock-reject',
      cases: domains11.map((domain) => ({
        id: `m-${domain}`,
        domain,
        environment: domain === 'api' ? 'mock' : 'local-test',
        source: 'examples/demo/eyeguard.yaml',
        variants: [
          { id: 'clean', kind: 'control', expected_verdict: 'pass' },
          { id: 'seeded', kind: 'defect', defect_category: 'c', expected_verdict: 'blocked' },
        ],
      })),
    });
  } catch (error) {
    mockRejected = String(error.message).includes('mock/fake/stub');
  }
  record(
    '边界：清单不得用 mock/fake/stub 冒充真实环境基线',
    mockRejected,
    `rejected=${mockRejected}`,
  );

  console.log('');
  console.log(`验收结果：${checks.length - failed}/${checks.length} 通过`);
  if (failed > 0) {
    console.log(`失败项：${checks.filter((item) => !item.ok).map((item) => item.name).join('；')}`);
    process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error(`基准验收脚本异常：${error.stack ?? error.message}`);
  process.exitCode = 1;
});