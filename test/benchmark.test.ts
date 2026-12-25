import test from 'node:test';
import assert from 'node:assert/strict';

import { applyBenchmarkFilePatches, applyBenchmarkInjections, parseBenchmarkManifest, parseBenchmarkManifestText } from '../src/benchmark/manifest.js';
import { evaluateBenchmark } from '../src/benchmark/engine.js';
import type { BenchmarkManifest, BenchmarkObservation } from '../src/benchmark/types.js';

const DOMAINS = ['web', 'api', 'cli', 'desktop', 'game2d', 'game3d', 'library', 'perf', 'embedded', 'security', 'business'] as const;

function baseManifest(overrides: Partial<BenchmarkManifest> = {}): BenchmarkManifest {
  return {
    schema: 'eyeguard.benchmark-manifest/1',
    name: 'unit',
    cases: DOMAINS.map((domain) => ({
      id: `case-${domain}`,
      domain,
      environment: 'local-fixture',
      source: 'examples/demo/eyeguard.yaml',
      variants: [
        {
          id: 'clean',
          kind: 'control' as const,
          core: true,
          expectedVerdict: 'pass' as const,
        },
        {
          id: 'seeded',
          kind: 'defect' as const,
          defectCategory: `${domain}-core`,
          core: true,
          expectedVerdict: 'blocked' as const,
          expectedScene: 'main',
          expectedCheck: 'seed check',
          inject: [{ op: 'set' as const, path: 'scenes[0].actions[0]', value: { broken: true } }],
        },
      ],
    })),
    ...overrides,
  };
}

function observation(
  caseId: string,
  variantId: string,
  overrides: Partial<BenchmarkObservation> = {},
): BenchmarkObservation {
  const clean = variantId === 'clean';
  return {
    caseId,
    variantId,
    status: 'executed',
    runId: `run-${caseId}-${variantId}`,
    verdict: clean ? 'pass' : 'blocked',
    scenes: [{
      name: 'main',
      checks: [{
        id: 'c1',
        description: 'seed check',
        status: clean ? 'pass' : 'fail',
      }],
    }],
    evidence: {
      resultJson: true,
      reportMarkdown: true,
      reportHtml: true,
      artifacts: ['result.json', 'report.md', 'report.html'],
      missingRefs: [],
    },
    ...overrides,
  };
}

function allObservations(manifest: BenchmarkManifest): BenchmarkObservation[] {
  const result: BenchmarkObservation[] = [];
  for (const benchmarkCase of manifest.cases) {
    for (const variant of benchmarkCase.variants) {
      result.push(observation(benchmarkCase.id, variant.id));
    }
  }
  return result;
}

test('E-101 清单解析：11 域清单通过，非法域/缺域/重复/非法注入失败闭合', () => {
  const parsed = parseBenchmarkManifest(baseManifest());
  assert.equal(parsed.cases.length, 11);
  assert.equal(new Set(parsed.cases.map((item) => item.domain)).size, 11);
  assert.equal(parsed.cases[0]!.variants[1]!.core, true);
  assert.equal(parsed.cases[1]!.variants[0]!.core, true);
  assert.equal(parsed.cases[0]!.variants[1]!.inject?.[0]?.op, 'set');

  assert.throws(() => parseBenchmarkManifest('bad'), /根节点必须是对象/);
  assert.throws(() => parseBenchmarkManifest({ schema: 'x' }), /schema 必须是/);
  const missingDomain = baseManifest();
  missingDomain.cases = missingDomain.cases.filter((item) => item.domain !== 'security');
  assert.throws(() => parseBenchmarkManifest(missingDomain), /缺少域覆盖：security/);
  assert.throws(() => parseBenchmarkManifest({
    ...baseManifest(),
    cases: [{ ...baseManifest().cases[0]!, id: '' }],
  }), /cases\[0\]\.id 必须是非空字符串/);
  assert.throws(() => parseBenchmarkManifest({
    ...baseManifest(),
    cases: [baseManifest().cases[0]!, baseManifest().cases[0]!],
  }), /cases id 重复/);
  const baseCase = baseManifest().cases[0]!;
  const withVariant = (variant: Record<string, unknown>) => ({
    schema: 'eyeguard.benchmark-manifest/1',
    name: 'bad',
    cases: DOMAINS.map((domain, index) => (index === 0 ? {
      ...baseCase,
      variants: [baseCase.variants[0], variant],
    } : baseManifest().cases[index])),
  });
  assert.throws(() => parseBenchmarkManifest(withVariant({ id: 'x', kind: 'defect', expected_verdict: 'blocked' })), /defect 变体必须提供 defect_category/);
  assert.throws(() => parseBenchmarkManifest(withVariant({ id: 'x', kind: 'defect', defect_category: 'c', expected_verdict: 'pass' })), /expected_verdict 不能为 pass/);
  const noSelector = parseBenchmarkManifest(withVariant({ id: 'x', kind: 'defect', defect_category: 'c', expected_verdict: 'blocked' }));
  assert.equal(noSelector.cases[0]!.variants[1]!.expectedScene, undefined);
  const patched = parseBenchmarkManifest(withVariant({
    id: 'x',
    kind: 'defect',
    defect_category: 'c',
    expected_verdict: 'blocked',
    expected_scene: 'main',
    source: 'examples/other/eyeguard.yaml',
    file_patches: [{ path: 'index.html', search: '</body>', replace: '<div></div></body>' }, { path: 'extra.txt', append: 'x' }],
  }));
  assert.equal(patched.cases[0]!.variants[1]!.source, 'examples/other/eyeguard.yaml');
  assert.equal(patched.cases[0]!.variants[1]!.filePatches?.[0]?.path, 'index.html');
  assert.equal(patched.cases[0]!.variants[1]!.filePatches?.[1]?.append, 'x');
  assert.throws(() => parseBenchmarkManifest(withVariant({ id: 'x', kind: 'defect', defect_category: 'c', expected_verdict: 'blocked', source: '../x.yaml' })), /source 必须是仓库内相对路径/);
  assert.throws(() => parseBenchmarkManifest(withVariant({ id: 'x', kind: 'defect', defect_category: 'c', expected_verdict: 'blocked', file_patches: [{ path: '../x' }] })), /path 必须是相对路径/);
  assert.throws(() => parseBenchmarkManifest(withVariant({ id: 'x', kind: 'defect', defect_category: 'c', expected_verdict: 'blocked', file_patches: [{ path: 'a', replace: 'x' }] })), /replace 仅在提供 search 时允许/);
  assert.throws(() => parseBenchmarkManifest(withVariant({ id: 'x', kind: 'defect', defect_category: 'c', expected_verdict: 'blocked', file_patches: [{ path: 'a', append: '' }] })), /append 必须是非空字符串/);
  assert.throws(() => parseBenchmarkManifest(withVariant({ id: 'x', kind: 'defect', defect_category: 'c', expected_verdict: 'blocked', file_patches: {} })), /file_patches 必须是数组/);
  assert.throws(() => parseBenchmarkManifest(withVariant({ id: 'x', kind: 'x', defect_category: 'c', expected_verdict: 'blocked' })), /kind 只支持/);
  assert.throws(() => parseBenchmarkManifest(withVariant({ id: 'x', kind: 'control', expected_verdict: 'pass', inject: [{ op: 'set', path: 'a', value: 1 }] })), /control 变体不应注入/);
  assert.throws(() => parseBenchmarkManifest(withVariant({ id: 'x', kind: 'control', expected_verdict: 'pass', file_patches: [{ path: 'a', append: 'x' }] })), /control 变体不应注入/);
  assert.throws(() => parseBenchmarkManifest(withVariant({ id: 'x', kind: 'control', expected_verdict: 'blocked' })), /control 变体的 expected_verdict 必须是 pass/);
  assert.throws(() => parseBenchmarkManifest({
    ...baseManifest(),
    cases: [{ ...baseCase, environment: 'mock' }, ...baseManifest().cases.slice(1)],
  }), /不得把 mock\/fake\/stub 冒充真实环境/);
  assert.throws(() => parseBenchmarkManifest({
    ...baseManifest(),
    cases: [{ ...baseCase, source: '../escape.yaml' }, ...baseManifest().cases.slice(1)],
  }), /source 必须是仓库内相对路径/);
  assert.throws(() => parseBenchmarkManifest(withVariant({
    id: 'x', kind: 'defect', defect_category: 'c', expected_verdict: 'blocked', expected_scene: 'main',
    inject: [{ op: 'drop', path: 'a' }],
  })), /inject\[0\]\.op 只支持/);
  assert.throws(() => parseBenchmarkManifest(withVariant({
    id: 'x', kind: 'defect', defect_category: 'c', expected_verdict: 'blocked', expected_scene: 'main',
    inject: [{ op: 'set', path: 'a' }],
  })), /inject\[0\]\.value 缺失/);
  assert.throws(() => parseBenchmarkManifestText('schema: ['), /解析失败/);
  const yaml = parseBenchmarkManifestText(`
schema: eyeguard.benchmark-manifest/1
name: yaml
cases:
${DOMAINS.map((domain) => `  - id: y-${domain}
    domain: ${domain}
    environment: local-http
    source: examples/demo/eyeguard.yaml
    variants:
      - id: clean
        kind: control
        expected_verdict: pass
      - id: seeded
        kind: defect
        defect_category: ${domain}-seeded
        expected_verdict: blocked
        expected_scene: main
        inject:
          - op: set
            path: scenes[0].checks[0].expr
            value: "false"
`).join('')}`);
  assert.equal(yaml.cases.length, 11);
});

test('E-101 确定性注入：set/append/delete 不改原文档，越界/非法路径失败闭合', () => {
  const source = {
    scenes: [{ name: 'main', actions: [{ request: { url: '/api/products' } }] }],
    tags: ['a'],
    nested: { obj: { keep: true } },
  };
  const injected = applyBenchmarkInjections(source, [
    { op: 'set', path: 'scenes[0].actions[0].request.url', value: '/api/products?bug=error' },
    { op: 'set', path: 'scenes[0].actions[0].request.timeout_ms', value: 100 },
    { op: 'append', path: 'tags', value: 'b' },
    { op: 'delete', path: 'nested.obj.keep' },
    { op: 'append', path: 'scenes[0].actions[0].request.headers', value: { name: 'X-Bug', value: '1' } },
  ]);
  assert.deepEqual(injected, {
    scenes: [{ name: 'main', actions: [{ request: {
      url: '/api/products?bug=error',
      timeout_ms: 100,
      headers: [{ name: 'X-Bug', value: '1' }],
    } }] }],
    tags: ['a', 'b'],
    nested: { obj: {} },
  });
  assert.equal(source.scenes[0]!.actions[0]!.request.url, '/api/products');
  assert.deepEqual(source.tags, ['a']);
  assert.equal(source.nested.obj.keep, true);
  assert.throws(() => applyBenchmarkInjections(source, [{ op: 'set', path: 'scenes[9]', value: {} }]), /数组索引越界/);
  assert.throws(() => applyBenchmarkInjections(source, [{ op: 'delete', path: 'missing.key' }]), /路径不存在|父节点/);
  assert.throws(() => applyBenchmarkInjections(source, [{ op: 'append', path: 'nested', value: 1 }]), /append 目标不是数组/);
  assert.throws(() => applyBenchmarkInjections(source, [{ op: 'set', path: 'a..b', value: 1 }]), /注入路径无法解析/);

  const html = '<html><body><main>ok</main></body></html>';
  const patched = applyBenchmarkFilePatches(html, [
    { path: 'index.html', search: '</body>', replace: '<div style="width:4000px"></div></body>' },
    { path: 'index.html', append: '\n<!-- seeded -->' },
  ]);
  assert.equal(patched, '<html><body><main>ok</main><div style="width:4000px"></div></body></html>\n<!-- seeded -->');
  assert.equal(applyBenchmarkFilePatches(html, [{ path: 'index.html', search: '<main>ok</main>' }]), '<html><body></body></html>');
  assert.throws(() => applyBenchmarkFilePatches(html, [{ path: 'index.html', search: 'missing' }]), /未找到 search 片段/);
  assert.throws(() => applyBenchmarkFilePatches('<b></b><b></b>', [{ path: 'index.html', search: '<b>' }]), /search 片段不唯一/);
});

test('E-101 统计与门禁：全部检出且对照通过时 recall/定位/证据完整率 100%，门禁通过', () => {
  const manifest = baseManifest();
  const report = evaluateBenchmark(manifest, allObservations(manifest));
  assert.equal(report.schema, 'eyeguard.benchmark/1');
  assert.equal(report.gate.passed, true);
  assert.deepEqual(report.gate.reasons, []);
  assert.deepEqual(report.gate.coreFalsePassCategories, []);
  assert.equal(report.metrics.totalVariants, 22);
  assert.equal(report.metrics.executed, 22);
  assert.equal(report.metrics.defects, 11);
  assert.equal(report.metrics.controls, 11);
  assert.equal(report.metrics.detected, 11);
  assert.equal(report.metrics.falsePass, 0);
  assert.equal(report.metrics.falsePositive, 0);
  assert.equal(report.metrics.recall, 100);
  assert.equal(report.metrics.falsePassRate, 0);
  assert.equal(report.metrics.falsePositiveRate, 0);
  assert.equal(report.metrics.localizationAccuracy, 100);
  assert.equal(report.metrics.evidenceCompleteness, 100);
  assert.equal(report.categories.length, 11);
  assert.equal(report.domains.web!.total, 2);
  assert.equal(report.domains.business!.detected, 1);
  assert.equal(report.variants.find((item) => item.variantId === 'seeded' && item.domain === 'api')?.matchedScene, 'main');
  assert.ok(report.notes.some((note) => note.includes('recall 100%')));
  assert.match(report.boundary, /mock\/示例结果不得冒充真实环境通过/);
});

test('E-101 门禁反例：核心缺陷 false pass 直接失败并列出类别', () => {
  const manifest = baseManifest();
  const observations = allObservations(manifest).map((item) => (
    item.caseId === 'case-api' && item.variantId === 'seeded'
      ? { ...item, verdict: 'pass' as const, scenes: [{ name: 'main', checks: [{ id: 'c1', description: 'seed check', status: 'pass' }] }] }
      : item
  ));
  const report = evaluateBenchmark(manifest, observations);
  assert.equal(report.gate.passed, false);
  assert.deepEqual(report.gate.coreFalsePassCategories, ['api-core']);
  assert.ok(report.gate.reasons.some((reason) => reason.includes('核心缺陷类别 false pass：api-core')));
  assert.equal(report.metrics.falsePass, 1);
  assert.equal(report.metrics.detected, 10);
  assert.equal(report.metrics.recall, 90.91);
  assert.equal(report.metrics.falsePassRate, 9.09);
  const variant = report.variants.find((item) => item.caseId === 'case-api' && item.variantId === 'seeded');
  assert.equal(variant?.status, 'false_pass');
  assert.equal(variant?.falsePass, true);
  assert.ok(variant?.reasons.some((reason) => reason.includes('false pass')));
  assert.equal(report.domains.api!.falsePass, 1);
});

test('E-101 门禁反例：漏检、定位未命中、对照误报、证据不完整、阻塞与多余/重复观测', () => {
  const manifest = baseManifest();
  const baseObservations = allObservations(manifest);

  const missed = baseObservations.map((item) => (
    item.caseId === 'case-web' && item.variantId === 'seeded'
      ? { ...item, verdict: 'needs_review' as const }
      : item
  ));
  const missedReport = evaluateBenchmark(manifest, missed);
  assert.equal(missedReport.gate.passed, false);
  assert.ok(missedReport.gate.reasons.some((reason) => reason.includes('核心缺陷漏检：case-web/seeded')));
  assert.equal(missedReport.variants.find((item) => item.caseId === 'case-web' && item.variantId === 'seeded')?.status, 'missed');
  assert.equal(missedReport.metrics.recall, 90.91);

  const misplaced = baseObservations.map((item) => (
    item.caseId === 'case-cli' && item.variantId === 'seeded'
      ? { ...item, scenes: [{ name: 'other', checks: [{ id: 'c1', description: 'seed check', status: 'fail' }] }] }
      : item
  ));
  const misplacedReport = evaluateBenchmark(manifest, misplaced);
  assert.equal(misplacedReport.gate.passed, false);
  assert.ok(misplacedReport.gate.reasons.some((reason) => reason.includes('核心缺陷漏检：case-cli/seeded')));
  assert.ok(misplacedReport.variants.find((item) => item.caseId === 'case-cli' && item.variantId === 'seeded')?.reasons.some((reason) => reason.includes('未在运行观测中命中期望的场景/检查项定位')));
  const expectedCheckNotFailed = baseObservations.map((item) => (
    item.caseId === 'case-cli' && item.variantId === 'seeded'
      ? { ...item, scenes: [{ name: 'main', checks: [{ id: 'c1', description: 'seed check', status: 'pass' }] }] }
      : item
  ));
  assert.ok(evaluateBenchmark(manifest, expectedCheckNotFailed).variants.find((item) => item.caseId === 'case-cli' && item.variantId === 'seeded')?.reasons.some((reason) => reason.includes('期望检查项未失败')));

  const noisyControl = baseObservations.map((item) => (
    item.caseId === 'case-desktop' && item.variantId === 'clean'
      ? { ...item, verdict: 'blocked' as const }
      : item
  ));
  const noisyReport = evaluateBenchmark(manifest, noisyControl);
  assert.equal(noisyReport.gate.passed, false);
  assert.ok(noisyReport.gate.reasons.some((reason) => reason.includes('核心对照变体误报：case-desktop/clean')));
  assert.equal(noisyReport.metrics.falsePositive, 1);
  assert.equal(noisyReport.metrics.falsePositiveRate, 9.09);

  const missingEvidence = baseObservations.map((item) => (
    item.caseId === 'case-game2d' && item.variantId === 'seeded'
      ? { ...item, evidence: { resultJson: true, reportMarkdown: false, reportHtml: true, artifacts: [], missingRefs: ['health/c1'] } }
      : item
  ));
  const evidenceReport = evaluateBenchmark(manifest, missingEvidence);
  assert.equal(evidenceReport.gate.passed, false);
  assert.ok(evidenceReport.gate.reasons.some((reason) => reason.includes('核心基准证据不完整：case-game2d/seeded')));
  assert.equal(evidenceReport.metrics.evidenceCompleteness, 95.45);

  const blockedObservation = baseObservations.map((item) => (
    item.caseId === 'case-embedded' && item.variantId === 'seeded'
      ? { caseId: 'case-embedded', variantId: 'seeded', status: 'blocked' as const, runId: 'run-x', reason: '缺少串口设备' }
      : item
  ));
  const blockedReport = evaluateBenchmark(manifest, blockedObservation);
  assert.equal(blockedReport.gate.passed, false);
  assert.equal(blockedReport.metrics.blocked, 1);
  assert.equal(blockedReport.metrics.executed, 21);
  assert.ok(blockedReport.gate.reasons.some((reason) => reason.includes('核心基准未验证：case-embedded/seeded')));
  assert.equal(blockedReport.notes.length, 3);

  const missingObservation = baseObservations.filter((item) => !(item.caseId === 'case-perf' && item.variantId === 'clean'));
  const missingReport = evaluateBenchmark(manifest, missingObservation);
  assert.equal(missingReport.gate.passed, false);
  assert.ok(missingReport.gate.reasons.some((reason) => reason.includes('缺少该变体的执行观测')));

  const duplicateReport = evaluateBenchmark(manifest, [...baseObservations, baseObservations[0]!]);
  assert.equal(duplicateReport.gate.passed, false);
  assert.ok(duplicateReport.gate.reasons.some((reason) => reason.includes('重复观测')));
  assert.equal(duplicateReport.metrics.errors, 1);

  const swapped = baseObservations.map((item) => (
    item.caseId === 'case-api' && item.variantId === 'seeded'
      ? { ...item, caseId: 'case-ghost' }
      : item
  ));
  const extraReport = evaluateBenchmark(manifest, swapped);
  assert.equal(extraReport.gate.passed, false);
  assert.ok(extraReport.gate.reasons.some((reason) => reason.includes('多余观测未在清单中声明：case-ghost/seeded')));
  assert.ok(extraReport.gate.reasons.some((reason) => reason.includes('核心基准未验证：case-api/seeded')));
});

test('E-101 非核心缺陷不计入核心门禁但保留在指标与类别中', () => {
  const manifest = baseManifest();
  for (const benchmarkCase of manifest.cases) {
    if (benchmarkCase.domain !== 'business') continue;
    benchmarkCase.variants[1]!.core = false;
  }
  const observations = allObservations(manifest).map((item) => (
    item.caseId === 'case-business' && item.variantId === 'seeded'
      ? { ...item, verdict: 'pass' as const, scenes: [{ name: 'main', checks: [{ id: 'c1', description: 'seed check', status: 'pass' }] }] }
      : item
  ));
  const report = evaluateBenchmark(manifest, observations);
  assert.equal(report.gate.passed, true);
  assert.equal(report.metrics.falsePass, 1);
  assert.deepEqual(report.gate.coreFalsePassCategories, []);
  const category = report.categories.find((item) => item.defectCategory === 'business-core');
  assert.equal(category?.core, false);
  assert.equal(category?.falsePass, 1);
  assert.equal(report.metrics.recall, 90.91);
});
