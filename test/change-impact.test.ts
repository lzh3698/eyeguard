import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { parseReviewCoverage } from '../src/config/review-coverage.js';
import { findLatestRunResult } from '../src/baseline/run-store.js';
import { extractRelativeImports, expandChangedByDependencies } from '../src/review-coverage/dependency-impact.js';
import { CHANGE_IMPACT_BOUNDARY, IMPACT_RUN_BOUNDARY, evaluateChangeImpact, evaluateProjectChangeImpact, globToRegExp, verifyImpactAgainstRun } from '../src/review-coverage/change-impact.js';
import type { Config } from '../src/types.js';
import type { ReviewCoverageConfig, ReviewCoverageRequirementConfig } from '../src/review-coverage/types.js';

function requirement(overrides: Partial<ReviewCoverageRequirementConfig> = {}): ReviewCoverageRequirementConfig {
  return {
    id: 'REQ-API',
    description: 'API 用户接口',
    category: 'functional',
    paths: ['src/api/**'],
    scenes: ['health'],
    checkTypes: ['protocol'],
    checks: ['健康检查 200'],
    notApplicable: false,
    ...overrides,
  };
}

function config(overrides: Partial<ReviewCoverageConfig> = {}): ReviewCoverageConfig {
  return {
    enabled: true,
    onGap: 'blocked',
    template: false,
    sources: [],
    requirements: [requirement()],
    ...overrides,
  };
}

test('change_impact glob：支持 **、*、? 且不跨目录误匹配', () => {
  const nested = globToRegExp('src/**/*.ts');
  assert.equal(nested.test('src/a.ts'), true);
  assert.equal(nested.test('src/a/b/c.ts'), true);
  assert.equal(nested.test('src/a.js'), false);
  const single = globToRegExp('docs/*.md');
  assert.equal(single.test('docs/a.md'), true);
  assert.equal(single.test('docs/sub/a.md'), false);
  const question = globToRegExp('a?.txt');
  assert.equal(question.test('ab.txt'), true);
  assert.equal(question.test('a/.txt'), false);
  const special = globToRegExp('src/a+b(1).ts');
  assert.equal(special.test('src/a+b(1).ts'), true);
  assert.equal(special.test('src/aab1.ts'), false);
});

test('review_coverage paths 配置解析：去重并拒绝非数组', () => {
  const parsed = parseReviewCoverage({
    template: false,
    requirements: [{
      id: 'REQ-PATH',
      description: '路径绑定',
      paths: ['src/api/**', 'src/api/**', 'src/web/*.ts'],
    }],
  }, 'api');
  assert.deepEqual(parsed.requirements[0]!.paths, ['src/api/**', 'src/web/*.ts']);
  assert.throws(
    () => parseReviewCoverage({ template: false, requirements: [{ id: 'R', description: 'd', paths: 'src/**' }] }),
    /paths 必须是字符串数组/,
  );
  assert.throws(
    () => parseReviewCoverage({ template: false, requirements: [{ id: 'R', description: 'd', paths: [''] }] }),
    /paths\[0\] 必须是非空字符串/,
  );
});

test('change_impact：未启用与空变更清单', () => {
  const disabled = evaluateChangeImpact(parseReviewCoverage(undefined), ['src/api/a.ts']);
  assert.equal(disabled.enabled, false);
  assert.equal(disabled.passed, false);
  assert.equal(disabled.verdictImpact, 'none');
  assert.match(disabled.notes.join('；'), /未启用/);
  assert.equal(disabled.boundary, CHANGE_IMPACT_BOUNDARY);

  const empty = evaluateChangeImpact(config(), []);
  assert.equal(empty.enabled, true);
  assert.equal(empty.passed, true);
  assert.equal(empty.verdictImpact, 'none');
  assert.equal(empty.items.length, 0);
  assert.match(empty.notes.join('；'), /未提供变更文件/);
});

test('change_impact：命中 paths 推导必须重跑场景/类型/检查项并去重', () => {
  const report = evaluateChangeImpact(config({
    requirements: [
      requirement({ paths: ['src/api/**'] }),
      requirement({ id: 'REQ-WEB', description: 'Web 页面', paths: ['src/api/**', 'src/web/**'], scenes: ['home'], checkTypes: ['deterministic'], checks: ['页面存在主标题'] }),
    ],
  }), ['src\\api\\users.ts', './src/web/home.ts', 'src/api/users.ts', '  ']);
  assert.equal(report.passed, true);
  assert.equal(report.verdictImpact, 'none');
  assert.deepEqual(report.changedFiles, ['src/api/users.ts', 'src/web/home.ts']);
  assert.deepEqual(report.items.map((item) => [item.requirementId, item.status, item.matchedFiles]), [
    ['REQ-API', 'impacted', ['src/api/users.ts']],
    ['REQ-WEB', 'impacted', ['src/api/users.ts', 'src/web/home.ts']],
  ]);
  assert.deepEqual(report.requiredScenes, ['health', 'home']);
  assert.deepEqual(report.requiredCheckTypes, ['protocol', 'deterministic']);
  assert.deepEqual(report.requiredChecks, ['健康检查 200', '页面存在主标题']);
  assert.deepEqual(report.uncoveredFiles, []);
});

test('change_impact：未映射文件按 on_gap 失败闭合，未绑定需求与人工项分别处理', () => {
  const uncovered = evaluateChangeImpact(config(), ['README.md']);
  assert.equal(uncovered.passed, false);
  assert.equal(uncovered.verdictImpact, 'blocked');
  assert.deepEqual(uncovered.uncoveredFiles, ['README.md']);
  assert.match(uncovered.notes.join('；'), /未映射到任何审查需求/);

  const needsReview = evaluateChangeImpact(config({ onGap: 'needs_review' }), ['README.md']);
  assert.equal(needsReview.passed, false);
  assert.equal(needsReview.verdictImpact, 'needs_review');

  const human = evaluateChangeImpact(config({
    requirements: [requirement({ notApplicable: true, notApplicableReason: '纯审美人工确认', scenes: [], checkTypes: [], checks: [] })],
  }), ['src/api/a.ts']);
  assert.equal(human.passed, false);
  assert.equal(human.verdictImpact, 'needs_review');
  assert.equal(human.items[0]!.status, 'human');
  assert.equal(human.items[0]!.reason, '纯审美人工确认');

  const unbound = evaluateChangeImpact(config({
    requirements: [requirement({ scenes: [], checkTypes: [], checks: [] })],
  }), ['src/api/a.ts']);
  assert.equal(unbound.passed, false);
  assert.equal(unbound.verdictImpact, 'blocked');
  assert.equal(unbound.items[0]!.status, 'unbound');
  assert.match(unbound.items[0]!.reason ?? '', /未绑定场景\/检查类型\/检查项/);

  const noPaths = evaluateChangeImpact(config({
    requirements: [requirement({ id: 'REQ-NO-PATH', paths: [] })],
  }), ['src/api/a.ts']);
  assert.equal(noPaths.passed, false);
  assert.equal(noPaths.verdictImpact, 'blocked');
  assert.deepEqual(noPaths.requirementsWithoutPaths, ['REQ-NO-PATH']);
  assert.match(noPaths.notes.join('；'), /未声明 paths/);
});

function projectConfig(overrides: Record<string, unknown> = {}): Config {
  return {
    project: 'impact-project',
    configDir: '/tmp/impact',
    configPath: '/tmp/impact/eyguard.yaml',
    baseline: { dir: '.eyeguard/baselines' },
    scenes: [
      {
        name: 'home',
        actions: [],
        checks: [],
        templates: [{ kind: 'contract', spec: 'contracts/api.yaml' }],
      },
      {
        name: 'checkout',
        actions: [],
        checks: [],
        templates: [{ kind: 'grpc_contract', proto: 'proto/order.proto' }],
      },
    ],
    joint: {
      enabled: true,
      scenarios: [{
        name: 'sc',
        checks: [],
        channels: [{
          name: 'api',
          type: 'api',
          scenes: [{ name: 'js', actions: [], checks: [], templates: [{ kind: 'contract', spec: 'contracts/joint.yaml' }] }],
          extracts: [],
          config: {},
        }],
      }],
    },
    reviewCoverage: config({ requirements: [requirement({ paths: ['src/api/**'] })] }),
    ...overrides,
  } as unknown as Config;
}

test('change_impact 项目级：契约/配置文件变更映射到场景并触发复核，不误报未映射', () => {
  const project = projectConfig();
  const contract = evaluateProjectChangeImpact(project, ['contracts/api.yaml']);
  assert.equal(contract.passed, false);
  assert.equal(contract.verdictImpact, 'needs_review');
  assert.deepEqual(contract.contracts, [{ path: 'contracts/api.yaml', kind: 'contract', scenes: ['home'] }]);
  assert.deepEqual(contract.requiredScenes, ['home']);
  assert.deepEqual(contract.uncoveredFiles, []);
  assert.match(contract.notes.join('；'), /契约文件变更/);

  const grpc = evaluateProjectChangeImpact(project, ['proto/order.proto']);
  assert.deepEqual(grpc.contracts, [{ path: 'proto/order.proto', kind: 'grpc_contract', scenes: ['checkout'] }]);
  assert.deepEqual(grpc.requiredScenes, ['checkout']);

  const joint = evaluateProjectChangeImpact(project, ['contracts/joint.yaml']);
  assert.deepEqual(joint.contracts, [{ path: 'contracts/joint.yaml', kind: 'contract', scenes: ['sc/api/js'] }]);
  assert.deepEqual(joint.requiredScenes, ['sc/api/js']);

  const configChanged = evaluateProjectChangeImpact(project, ['eyguard.yaml']);
  assert.equal(configChanged.configChanged, true);
  assert.equal(configChanged.verdictImpact, 'needs_review');
  assert.deepEqual(configChanged.uncoveredFiles, []);
  assert.deepEqual(configChanged.requiredScenes, ['home', 'checkout', 'sc/api/js']);
  assert.match(configChanged.notes.join('；'), /配置文件变更/);
});

test('change_impact 项目级：基线目录文件变更映射场景；未识别场景仍保留复核提示', () => {
  const project = projectConfig();
  const baseline = evaluateProjectChangeImpact(project, [
    '.eyeguard/baselines/impact-project/home/current.png',
  ]);
  assert.equal(baseline.verdictImpact, 'needs_review');
  assert.deepEqual(baseline.baselines, [{
    scene: 'home',
    files: ['.eyeguard/baselines/impact-project/home/current.png'],
  }]);
  assert.deepEqual(baseline.requiredScenes, ['home']);
  assert.deepEqual(baseline.uncoveredFiles, []);
  assert.match(baseline.notes.join('；'), /基线文件变更/);

  const unknown = evaluateProjectChangeImpact(project, [
    '.eyeguard/baselines/impact-project/unknown-scene/diff.png',
  ]);
  assert.deepEqual(unknown.baselines, [{
    scene: 'unknown',
    files: ['.eyeguard/baselines/impact-project/unknown-scene/diff.png'],
  }]);
  assert.equal(unknown.verdictImpact, 'needs_review');
  assert.deepEqual(unknown.uncoveredFiles, []);

  const disabled = evaluateProjectChangeImpact(projectConfig({
    reviewCoverage: parseReviewCoverage(undefined),
  }), ['contracts/api.yaml']);
  assert.equal(disabled.enabled, false);
  assert.deepEqual(disabled.contracts, [{ path: 'contracts/api.yaml', kind: 'contract', scenes: ['home'] }]);
  assert.match(disabled.notes.join('；'), /契约文件变更/);
});

function fakeRun(runId: string, scenes: unknown[]): Parameters<typeof verifyImpactAgainstRun>[1] {
  return { runId, scenes } as unknown as Parameters<typeof verifyImpactAgainstRun>[1];
}

function fakeCheck(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'c1',
    source: 'check',
    type: 'protocol',
    kind: 'protocol',
    description: '健康检查 200',
    status: 'pass',
    ...overrides,
  };
}

test('change_impact 历史运行核对：完整执行通过，漏跑场景/类型/检查项失败闭合', () => {
  const report = evaluateChangeImpact(config(), ['src/api/a.ts']);
  assert.equal(report.onGap, 'blocked');

  const complete = verifyImpactAgainstRun(report, fakeRun('run-ok', [
    { name: 'health', checks: [fakeCheck()] },
  ]));
  assert.equal(complete.schema, 'eyeguard.impact-run/1');
  assert.equal(complete.passed, true);
  assert.equal(complete.verdictImpact, 'none');
  assert.deepEqual(complete.requiredScenes, [{ scene: 'health', present: true, completed: true }]);
  assert.deepEqual(complete.missingScenes, []);
  assert.deepEqual(complete.missingCheckTypes, []);
  assert.deepEqual(complete.missingChecks, []);
  assert.equal(complete.boundary, IMPACT_RUN_BOUNDARY);
  assert.match(complete.notes.join('；'), /已覆盖/);

  const missing = verifyImpactAgainstRun(report, fakeRun('run-missing', []));
  assert.equal(missing.passed, false);
  assert.equal(missing.verdictImpact, 'blocked');
  assert.deepEqual(missing.requiredScenes, [{ scene: 'health', present: false, completed: false }]);
  assert.deepEqual(missing.missingScenes, ['health']);
  assert.deepEqual(missing.missingCheckTypes, ['protocol']);
  assert.deepEqual(missing.missingChecks, ['健康检查 200']);
  assert.match(missing.notes.join('；'), /未完成必须重跑场景/);
  assert.match(missing.notes.join('；'), /未执行必须重跑检查类型/);
  assert.match(missing.notes.join('；'), /未执行必须重跑检查项/);

  const errored = verifyImpactAgainstRun(report, fakeRun('run-error', [
    { name: 'health', error: 'boom', checks: [fakeCheck()] },
  ]));
  assert.equal(errored.passed, false);
  assert.deepEqual(errored.requiredScenes, [{ scene: 'health', present: true, completed: false }]);
  assert.deepEqual(errored.missingScenes, ['health']);
  assert.deepEqual(errored.missingCheckTypes, ['protocol']);
  assert.deepEqual(errored.missingChecks, ['健康检查 200']);

  const unexecuted = verifyImpactAgainstRun(report, fakeRun('run-uncompiled', [
    { name: 'health', checks: [fakeCheck({ status: 'uncompiled' })] },
  ]));
  assert.equal(unexecuted.passed, false);
  assert.deepEqual(unexecuted.missingCheckTypes, ['protocol']);
  assert.deepEqual(unexecuted.missingChecks, ['健康检查 200']);

  const unknownEvaluated = verifyImpactAgainstRun(report, fakeRun('run-unknown', [
    { name: 'health', checks: [fakeCheck({ status: 'unknown', evaluated: true })] },
  ]));
  assert.equal(unknownEvaluated.passed, true);

  const unknownNoEvidence = verifyImpactAgainstRun(report, fakeRun('run-unknown-noeval', [
    { name: 'health', checks: [fakeCheck({ status: 'unknown' })] },
  ]));
  assert.equal(unknownNoEvidence.passed, false);
});

test('change_impact 历史运行核对：on_gap / 既有 blocked / 联合场景标签语义', () => {
  const needsReviewReport = evaluateChangeImpact(config({ onGap: 'needs_review' }), ['src/api/a.ts']);
  const needsReview = verifyImpactAgainstRun(needsReviewReport, fakeRun('r', []));
  assert.equal(needsReview.verdictImpact, 'needs_review');
  assert.equal(needsReview.passed, false);

  const blockedReport = { ...evaluateChangeImpact(config({ onGap: 'needs_review' }), ['src/api/a.ts']), verdictImpact: 'blocked' as const };
  const blocked = verifyImpactAgainstRun(blockedReport, fakeRun('r', []));
  assert.equal(blocked.verdictImpact, 'blocked');

  const jointReport = {
    ...evaluateChangeImpact(config({ requirements: [requirement({ scenes: ['sc/api/js'], checkTypes: ['protocol'], checks: [] })] }), ['src/api/a.ts']),
  };
  const joint = verifyImpactAgainstRun(jointReport, fakeRun('r-joint', [
    { name: 'js', jointScenario: 'sc', jointChannel: 'api', checks: [fakeCheck()] },
  ]));
  assert.equal(joint.passed, true);
  assert.deepEqual(joint.requiredScenes, [{ scene: 'sc/api/js', present: true, completed: true }]);
});

test('change_impact 相对 import 提取：静态/再导出/动态 import/require，忽略裸包与非相对路径', () => {
  const specs = extractRelativeImports(`
    import { a } from './a.js';
    import type { B } from "../b";
    export { c } from './c';
    export * from './d';
    const e = await import('./e');
    const f = require('./f');
    import pkg from 'node:fs';
    import other from '@scope/pkg';
    import outside from '../../../outside';
  `);
  assert.deepEqual(specs.sort(), ['../b', './a.js', './c', './d', './e', './f', '../../../outside'].sort());
});

test('change_impact 相对 import 闭包：底层依赖变更通过入口 paths 命中需求，JS 后缀与目录 index 可解析', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'eyeguard-dep-'));
  try {
    await mkdir(path.join(root, 'src/api'), { recursive: true });
    await mkdir(path.join(root, 'src/core/shared'), { recursive: true });
    await writeFile(path.join(root, 'src/api/routes.ts'), [
      "import { util } from '../core/util.js';",
      "import shared from '../core/shared';",
      "import type { Local } from './local';",
      "import outside from '../../outside';",
    ].join('\n'), 'utf8');
    await writeFile(path.join(root, 'src/api/local.ts'), 'export type Local = string;\n', 'utf8');
    await writeFile(path.join(root, 'src/core/util.ts'), "const helper = require('./helper');\nexport const util = helper;\n", 'utf8');
    await writeFile(path.join(root, 'src/core/helper.ts'), 'export const helper = 1;\n', 'utf8');
    await writeFile(path.join(root, 'src/core/shared/index.ts'), 'export default 1;\n', 'utf8');

    const coverage = config({ requirements: [requirement({ paths: ['src/api/**'] })] });
    const fromDeep = await expandChangedByDependencies(coverage, root, ['src\\core\\helper.ts', 'src/core/helper.ts']);
    assert.deepEqual(fromDeep.dependencyMatches, { 'REQ-API': ['src/core/helper.ts'] });
    assert.equal(fromDeep.scannedFiles, 5);
    assert.equal(fromDeep.truncated, false);
    assert.deepEqual(fromDeep.notes, []);

    const direct = await expandChangedByDependencies(coverage, root, ['src/api/routes.ts', 'src/core/shared/index.ts']);
    assert.deepEqual(direct.dependencyMatches, { 'REQ-API': ['src/api/routes.ts', 'src/core/shared/index.ts'] });

    const unrelated = await expandChangedByDependencies(coverage, root, ['src/web/home.ts']);
    assert.deepEqual(unrelated.dependencyMatches, {});

    const disabled = await expandChangedByDependencies(undefined, root, ['src/core/helper.ts']);
    assert.deepEqual(disabled, { dependencyMatches: {}, scannedFiles: 0, truncated: false, notes: [] });

    const noPatterns = await expandChangedByDependencies(
      config({ requirements: [requirement({ paths: [] })] }),
      root,
      ['src/core/helper.ts'],
    );
    assert.deepEqual(noPatterns.dependencyMatches, {});

    const report = evaluateChangeImpact(coverage, ['src/core/helper.ts'], [], fromDeep.dependencyMatches);
    assert.equal(report.passed, true);
    assert.deepEqual(report.uncoveredFiles, []);
    assert.equal(report.items[0]!.status, 'impacted');
    assert.deepEqual(report.items[0]!.matchedFiles, ['src/core/helper.ts']);
    assert.deepEqual(report.items[0]!.viaDependencies, ['src/core/helper.ts']);
    assert.match(report.notes.join('；'), /相对 import 依赖闭包命中/);
    assert.deepEqual(report.requiredScenes, ['health']);
    assert.deepEqual(report.requiredCheckTypes, ['protocol']);
    assert.deepEqual(report.requiredChecks, ['健康检查 200']);

    const withoutExpansion = evaluateChangeImpact(coverage, ['src/core/helper.ts'], [], {});
    assert.equal(withoutExpansion.passed, false);
    assert.equal(withoutExpansion.verdictImpact, 'blocked');
    assert.deepEqual(withoutExpansion.uncoveredFiles, ['src/core/helper.ts']);

    const staleMatch = evaluateChangeImpact(coverage, ['src/api/local.ts'], [], { 'REQ-API': ['src/core/helper.ts', 'src/api/local.ts'] });
    assert.deepEqual(staleMatch.items[0]!.viaDependencies, ['src/api/local.ts']);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('findLatestRunResult：按 createdAt 选择当前项目最近运行，跳过其它项目与损坏记录', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'eyeguard-latest-run-'));
  try {
    const cfg = { configDir: root, project: 'p1' } as Config;
    assert.equal(await findLatestRunResult(cfg), undefined);
    const runsDir = path.join(root, '.eyeguard', 'runs');
    await mkdir(path.join(runsDir, 'old'), { recursive: true });
    await mkdir(path.join(runsDir, 'other'), { recursive: true });
    await mkdir(path.join(runsDir, 'broken'), { recursive: true });
    await mkdir(path.join(runsDir, 'tie-b'), { recursive: true });
    await mkdir(path.join(runsDir, 'tie-a'), { recursive: true });
    const writeRun = async (dir: string, data: unknown): Promise<void> => {
      await writeFile(path.join(runsDir, dir, 'result.json'), JSON.stringify(data), 'utf8');
    };
    await writeRun('old', { runId: 'old', createdAt: '2026-01-01T00:00:00.000Z', project: 'p1', summary: {}, scenes: [] });
    await writeRun('other', { runId: 'other', createdAt: '2026-03-01T00:00:00.000Z', project: 'p2', summary: {}, scenes: [] });
    await writeRun('broken', { runId: 'broken', createdAt: '2026-04-01T00:00:00.000Z', project: 'p1', scenes: [] });
    await writeRun('tie-a', { runId: 'tie-a', createdAt: '2026-03-02T00:00:00.000Z', project: 'p1', summary: {}, scenes: [] });
    await writeRun('tie-b', { runId: 'tie-b', createdAt: '2026-03-02T00:00:00.000Z', project: 'p1', summary: {}, scenes: [] });
    await writeFile(path.join(runsDir, 'not-a-dir'), 'x', 'utf8');

    const latest = await findLatestRunResult(cfg);
    assert.equal(latest?.result.runId, 'tie-b');
    assert.equal(latest?.result.createdAt, '2026-03-02T00:00:00.000Z');
    assert.equal(path.basename(latest!.runDir), 'tie-b');

    const other = await findLatestRunResult({ configDir: root, project: 'p2' } as Config);
    assert.equal(other?.result.runId, 'other');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
