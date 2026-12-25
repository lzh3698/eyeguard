import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { loadConfig } from '../src/config/load.js';
import { parseReviewCoverage } from '../src/config/review-coverage.js';
import { evaluateReviewCoverage } from '../src/review-coverage/engine.js';
import { validateReviewCoverageCandidates } from '../src/review-coverage/candidates.js';
import { parseGherkinRequirements } from '../src/review-coverage/importers.js';
import type { ReviewCoverageApprovalReport, ReviewCoverageConfig } from '../src/review-coverage/types.js';
import { approveSpec, buildSpecSnapshot, compareSpecApproval } from '../src/spec/engine.js';
import { runProject } from '../src/run.js';
import type { CheckConfig, CheckResult, JointConfig, SceneConfig, SceneResult } from '../src/types.js';

function check(overrides: Partial<CheckResult> = {}): CheckResult {
  return {
    id: 'c1',
    source: 'check',
    type: 'deterministic',
    kind: 'expr',
    description: '页面存在主标题',
    status: 'pass',
    ...overrides,
  };
}

function scene(name: string, checks: CheckResult[]): SceneResult {
  return { name, checks } as unknown as SceneResult;
}

async function withTempDir(run: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'eyeguard-review-candidates-'));
  try {
    await run(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function startHealthServer(): Promise<{ url: string; close: () => Promise<void> }> {
  const server = http.createServer((request, response) => {
    if (request.url === '/health') {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ ok: true }));
      return;
    }
    response.writeHead(404);
    response.end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('server address unavailable');
  return {
    url: `http://127.0.0.1:${address.port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

function sectionHash(snapshot: Awaited<ReturnType<typeof buildSpecSnapshot>>, name: string): string {
  return snapshot.sections.find((section) => section.name === name)?.hash ?? '';
}

test('E-002 配置与来源：require_spec_approval / candidates_path 校验，模板与导入标记 origin', () => {
  assert.throws(() => parseReviewCoverage({ require_spec_approval: 'yes' }), /require_spec_approval 必须是 true 或 false/);
  assert.throws(() => parseReviewCoverage({ candidates: {} }), /candidates 必须是数组/);
  assert.throws(() => parseReviewCoverage({ candidates_path: '/abs/candidates.yaml' }), /必须是配置目录内的相对路径/);
  assert.throws(() => parseReviewCoverage({ candidates_path: '../candidates.yaml' }), /必须是配置目录内的相对路径/);
  const parsed = parseReviewCoverage({
    enabled: true,
    template: true,
    require_spec_approval: true,
    candidates_path: 'candidates.yaml',
    requirements: [
      {
        id: 'TPL-API-CONTRACT',
        description: '自定义覆盖内置契约项',
        scenes: ['health'],
        check_types: ['protocol'],
        checks: ['健康检查 200'],
      },
      {
        id: 'REQ-CUSTOM',
        description: '自定义人工项',
        not_applicable: true,
        not_applicable_reason: '人工确认',
      },
    ],
  }, 'api');
  assert.equal(parsed.requireSpecApproval, true);
  assert.equal(parsed.candidatesPath, 'candidates.yaml');
  const override = parsed.requirements.find((item) => item.id === 'TPL-API-CONTRACT');
  assert.equal(override?.origin, undefined);
  const template = parsed.requirements.find((item) => item.id === 'TPL-API-BEHAVIOR');
  assert.equal(template?.origin, 'template');
  assert.equal(parsed.requirements.find((item) => item.id === 'REQ-CUSTOM')?.origin, undefined);

  const imported = parseGherkinRequirements('Feature: 登录\n  Scenario: 登录成功\n    Given 已打开登录页\n', 'login.feature');
  assert.equal(imported[0]?.origin, 'import');
});

test('E-002 模型候选内联：确定性校验器接受合法项并记录拒绝理由，拒绝项不生效', async () => {
  await withTempDir(async (dir) => {
    const file = path.join(dir, 'eyeguard.yaml');
    await writeFile(file, `project: review-candidates-inline
type: api
api:
  base_url: http://127.0.0.1:1
review_coverage:
  enabled: true
  template: false
  require_spec_approval: true
  candidates:
    - id: CAND-OK
      description: 健康检查必须返回 200
      category: contract
      source: model#health
      model: stub-model
      rationale: 需求候选绑定既有协议检查
      scenes: [health]
      check_types: [protocol]
      checks: ["健康检查 200"]
    - id: CAND-ASSERT
      description: 响应体 ok 标记为新断言
      scenes: [health]
      assertion:
        type: deterministic
        expr: "body.ok === true"
        description: "响应体 ok 标记"
    - description: 品牌文案审美人工确认
      not_applicable: true
      not_applicable_reason: 审美判断由人工确认
    - id: CAND-OK
      description: 重复 id
      scenes: [health]
      check_types: [protocol]
      checks: ["健康检查 200"]
    - id: CAND-SCENE
      description: 场景不存在
      scenes: [missing]
      check_types: [protocol]
    - id: CAND-TYPE
      description: 未知检查类型
      scenes: [health]
      check_types: [unknown]
    - id: CAND-CHECK
      description: 检查项不存在
      scenes: [health]
      checks: ["不存在的检查"]
    - id: CAND-PATH
      description: 路径越界
      scenes: [health]
      check_types: [protocol]
      paths: ["../secret/**"]
    - id: CAND-NA
      description: 不适用缺理由
      not_applicable: true
    - id: CAND-NA-CONFLICT
      description: 不适用却绑定检查
      not_applicable: true
      not_applicable_reason: 人工确认
      checks: ["健康检查 200"]
    - id: CAND-ASSERT-TEXT
      description: 断言无法编译
      assertion:
        type: deterministic
        text: "随便写个断言"
    - id: CAND-ASSERT-EXPR
      description: 断言语法错误
      assertion:
        type: deterministic
        expr: "body.ok ==="
        description: "语法坏"
    - id: CAND-ASSERT-TYPE
      description: 断言类型未知
      assertion:
        type: unknown
        text: "x"
    - id: CAND-NO-DESC
      description: ""
      scenes: [health]
      check_types: [protocol]
    - 只是一个字符串
scenes:
  - name: health
    actions: []
    checks:
      - type: protocol
        expr: "request('health').status === 200"
        description: "健康检查 200"
      - type: deterministic
        expr: "body.ok === true"
        description: "响应体 ok 为 true"
`, 'utf8');
    const config = await loadConfig(file);
    const coverage = config.reviewCoverage!;
    assert.equal(coverage.requireSpecApproval, true);
    assert.equal(coverage.requirements.length, 3);
    assert.deepEqual(coverage.requirements.map((item) => item.id), ['CAND-OK', 'CAND-ASSERT', 'CANDIDATE-3']);
    const accepted = coverage.requirements[0]!;
    assert.equal(accepted.origin, 'candidate');
    assert.equal(accepted.description, '健康检查必须返回 200');
    assert.equal(accepted.category, 'contract');
    assert.equal(accepted.source, 'model#health');
    assert.deepEqual(accepted.checkTypes, ['protocol']);
    assert.deepEqual(accepted.checks, ['健康检查 200']);
    const assertionRequirement = coverage.requirements[1]!;
    assert.equal(assertionRequirement.origin, 'candidate');
    assert.deepEqual(assertionRequirement.checks, ['响应体 ok 标记']);
    assert.deepEqual(assertionRequirement.assertion, {
      type: 'deterministic',
      expr: 'body.ok === true',
      description: '响应体 ok 标记',
    });
    const notApplicable = coverage.requirements[2]!;
    assert.equal(notApplicable.id, 'CANDIDATE-3');
    assert.equal(notApplicable.notApplicable, true);
    assert.equal(notApplicable.notApplicableReason, '审美判断由人工确认');

    const report = coverage.candidateReport!;
    assert.equal(report.schema, 'eyeguard.review-candidates/1');
    assert.equal(report.total, 15);
    assert.equal(report.acceptedCount, 3);
    assert.equal(report.rejectedCount, 12);
    assert.deepEqual(report.accepted.map((item) => [item.index, item.requirementId]), [
      [1, 'CAND-OK'],
      [2, 'CAND-ASSERT'],
      [3, 'CANDIDATE-3'],
    ]);
    assert.equal(report.accepted[0]!.model, 'stub-model');
    assert.equal(report.accepted[0]!.rationale, '需求候选绑定既有协议检查');
    assert.ok(report.notes.some((note) => note.includes('通过 3 / 拒绝 12')));
    const reasonFor = (index: number): string => report.rejected.find((item) => item.index === index)?.reasons.join('；') ?? '';
    assert.match(reasonFor(4), /重复或与既有需求冲突：CAND-OK/);
    assert.match(reasonFor(5), /场景不存在：missing/);
    assert.match(reasonFor(6), /未知检查类型「unknown」/);
    assert.match(reasonFor(7), /未命中声明场景/);
    assert.match(reasonFor(8), /相对 glob/);
    assert.match(reasonFor(9), /not_applicable=true 时必须提供 not_applicable_reason/);
    assert.match(reasonFor(10), /冲突/);
    assert.match(reasonFor(11), /assertion 无法编译/);
    assert.match(reasonFor(12), /assertion\.expr 语法错误/);
    assert.match(reasonFor(13), /assertion\.type 未知检查类型「unknown」/);
    assert.match(reasonFor(14), /description 必须是非空字符串/);
    assert.match(reasonFor(15), /候选必须是对象/);
    assert.ok(report.notes.some((note) => note.includes('候选 #15') && note.includes('拒绝')));
  });
});

test('E-002 模型候选文件：candidates_path 读取 JSON/YAML，坏文件/缺失/越界失败闭合', async () => {
  await withTempDir(async (dir) => {
    const file = path.join(dir, 'eyeguard.yaml');
    const yaml = (candidatesPath: string): string => `project: review-candidates-file
type: api
api:
  base_url: http://127.0.0.1:1
review_coverage:
  enabled: true
  template: false
  candidates_path: ${candidatesPath}
scenes:
  - name: health
    actions: []
    checks:
      - type: protocol
        expr: "request('health').status === 200"
        description: "健康检查 200"
`;
    await writeFile(path.join(dir, 'candidates.json'), JSON.stringify([
      {
        id: 'FILE-OK',
        description: '文件候选',
        scenes: ['health'],
        check_types: ['protocol'],
        checks: ['健康检查 200'],
      },
      {
        id: 'FILE-BAD',
        description: '文件坏候选',
        scenes: ['health'],
        checks: ['缺失检查'],
      },
    ]), 'utf8');
    await writeFile(file, yaml('candidates.json'), 'utf8');
    const config = await loadConfig(file);
    const coverage = config.reviewCoverage!;
    assert.deepEqual(coverage.requirements.map((item) => item.id), ['FILE-OK']);
    assert.equal(coverage.candidateReport?.total, 2);
    assert.equal(coverage.candidateReport?.acceptedCount, 1);
    assert.equal(coverage.candidateReport?.rejectedCount, 1);
    assert.equal(coverage.candidateReport?.rejected[0]?.input, 'candidates.json');
    assert.match(coverage.candidateReport?.rejected[0]?.reasons.join('；') ?? '', /未命中声明场景/);

    await writeFile(path.join(dir, 'candidates.yaml'), `candidates:\n  - id: YAML-OK\n    description: YAML 候选\n    scenes: [health]\n    check_types: [protocol]\n    checks: ["健康检查 200"]\n`, 'utf8');
    await writeFile(file, yaml('candidates.yaml'), 'utf8');
    const yamlConfig = await loadConfig(file);
    assert.deepEqual(yamlConfig.reviewCoverage?.requirements.map((item) => item.id), ['YAML-OK']);
    assert.equal(yamlConfig.reviewCoverage?.requirements[0]?.origin, 'candidate');

    await writeFile(file, yaml('missing.json'), 'utf8');
    await assert.rejects(() => loadConfig(file), /candidates_path 文件不可读：missing\.json/);

    await writeFile(path.join(dir, 'broken.yaml'), 'candidates: [unclosed', 'utf8');
    await writeFile(file, yaml('broken.yaml'), 'utf8');
    await assert.rejects(() => loadConfig(file), /candidates_path 解析失败：broken\.yaml/);

    await writeFile(path.join(dir, 'root.yaml'), 'foo: bar\n', 'utf8');
    await writeFile(file, yaml('root.yaml'), 'utf8');
    await assert.rejects(() => loadConfig(file), /根节点必须是候选数组或含 candidates 数组的对象/);

    await writeFile(file, yaml('../candidates.json'), 'utf8');
    await assert.rejects(() => loadConfig(file), /必须是配置目录内的相对路径/);
  });
});

test('E-002 模型候选：联合检查项可被引用，既有需求 id 冲突被拒绝', () => {
  const scenes = [{
    name: 'health',
    actions: [],
    checks: [{ type: 'protocol', expr: "request('health').status === 200", description: '健康检查 200' }],
  }] as unknown as SceneConfig[];
  const joint = {
    enabled: true,
    scenarios: [{
      name: 'login',
      channels: [],
      checks: [{ type: 'deterministic', expr: 'true', description: '联合检查 1' } as unknown as CheckConfig],
    }],
  } as unknown as JointConfig;
  const result = validateReviewCoverageCandidates([
    {
      input: 'inline',
      value: {
        id: 'CUSTOM-1',
        description: '与既有需求冲突',
        scenes: ['health'],
        check_types: ['protocol'],
      },
    },
    {
      input: 'inline',
      value: {
        id: 'JOINT-1',
        description: '引用联合检查 id',
        scenes: ['health'],
        checks: ['joint-login-1'],
      },
    },
    {
      input: 'inline',
      value: {
        id: 'JOINT-2',
        description: '联合检查不在声明场景内',
        scenes: ['health'],
        checks: ['联合检查 1'],
      },
    },
    {
      input: 'inline',
      value: {
        id: 'JOINT-3',
        description: '无场景约束可引用联合检查描述',
        checks: ['联合检查 1'],
      },
    },
    {
      input: 'inline',
      value: {
        id: 'JOINT-4',
        description: '无场景约束可引用联合检查 id',
        checks: ['joint-login-1'],
      },
    },
  ], { scenes, joint, existingIds: new Set(['CUSTOM-1']) });
  assert.deepEqual(result.requirements.map((item) => item.id), ['JOINT-3', 'JOINT-4']);
  assert.equal(result.report.acceptedCount, 2);
  assert.equal(result.report.rejectedCount, 3);
  const rejectedByIndex = (index: number) => result.report.rejected.find((item) => item.index === index);
  assert.match(rejectedByIndex(1)?.reasons.join('；') ?? '', /id 重复或与既有需求冲突：CUSTOM-1/);
  assert.match(rejectedByIndex(2)?.reasons.join('；') ?? '', /检查项「joint-login-1」未命中声明场景/);
  assert.match(rejectedByIndex(3)?.reasons.join('；') ?? '', /检查项「联合检查 1」未命中声明场景/);
});

test('E-002 未审批自动生成规格独立门禁：模板/导入/候选不生效，自定义项不受影响', () => {
  const base: ReviewCoverageConfig = {
    enabled: true,
    onGap: 'blocked',
    template: false,
    sources: [],
    requireSpecApproval: true,
    requirements: [
      {
        id: 'TPL-1',
        description: '模板项',
        category: 'functional',
        scenes: ['home'],
        checkTypes: ['deterministic'],
        checks: ['页面存在主标题'],
        notApplicable: false,
        origin: 'template',
      },
      {
        id: 'IMP-1',
        description: '导入人工项',
        category: 'functional',
        scenes: [],
        checkTypes: [],
        checks: [],
        notApplicable: true,
        notApplicableReason: '人工确认',
        origin: 'import',
      },
      {
        id: 'CAND-1',
        description: '候选断言项',
        category: 'functional',
        scenes: ['home'],
        checkTypes: ['deterministic'],
        checks: ['页面存在主标题'],
        notApplicable: false,
        origin: 'candidate',
      },
      {
        id: 'CUSTOM-1',
        description: '自定义显式项',
        category: 'functional',
        scenes: ['home'],
        checkTypes: ['deterministic'],
        checks: ['页面存在主标题'],
        notApplicable: false,
      },
    ],
  };
  const scenes = [scene('home', [check()])];

  const unchecked = evaluateReviewCoverage(base, scenes);
  assert.equal(unchecked.passed, false);
  assert.equal(unchecked.covered, 1);
  assert.equal(unchecked.notApplicable, 0);
  assert.equal(uncoveredCount(unchecked), 3);
  assert.equal(unchecked.verdictImpact, 'blocked');
  assert.equal(unchecked.approval?.required, true);
  assert.equal(unchecked.approval?.passed, false);
  assert.equal(unchecked.approval?.status, 'unchecked');
  assert.equal(unchecked.missing.includes('CUSTOM-1'), false);
  for (const id of ['TPL-1', 'IMP-1', 'CAND-1']) {
    const item = unchecked.items.find((entry) => entry.id === id);
    assert.equal(item?.status, 'uncovered');
    assert.match(item?.reason ?? '', /未经规格审批，尚未生效/);
  }
  assert.equal(unchecked.items.find((entry) => entry.id === 'CUSTOM-1')?.status, 'covered');
  assert.ok(unchecked.notes.some((note) => note.includes('require_spec_approval=true：规格审批未通过')));

  const unchanged = evaluateReviewCoverage(base, scenes, [], {
    required: true,
    passed: true,
    status: 'approved',
    changedSections: [],
  });
  assert.equal(unchanged.passed, true);
  assert.equal(unchanged.covered, 3);
  assert.equal(unchanged.notApplicable, 1);
  assert.equal(unchanged.uncovered, 0);
  assert.equal(unchanged.coverageRate, 100);
  assert.equal(unchanged.approval?.passed, true);
  assert.equal(unchanged.items.find((entry) => entry.id === 'TPL-1')?.origin, 'template');
  assert.ok(unchanged.notes.some((note) => note.includes('规格审批已通过')));

  const stale: ReviewCoverageApprovalReport = {
    required: true,
    passed: false,
    status: 'changed',
    reason: '规格规则已变更',
    changedSections: ['review_coverage'],
  };
  const blocked = evaluateReviewCoverage(base, scenes, [], stale);
  assert.equal(blocked.passed, false);
  assert.match(blocked.items.find((entry) => entry.id === 'TPL-1')?.reason ?? '', /未经规格审批，尚未生效（changed）：规格规则已变更/);
  assert.deepEqual(blocked.missing, ['TPL-1', 'IMP-1', 'CAND-1']);

  const disabled = evaluateReviewCoverage({ ...base, requireSpecApproval: false }, scenes, [], stale);
  assert.equal(disabled.passed, true);
  assert.equal(disabled.approval, undefined);
  assert.equal(disabled.covered, 3);
  assert.equal(disabled.notApplicable, 1);
});

function uncoveredCount(report: ReturnType<typeof evaluateReviewCoverage>): number {
  return report.items.filter((item) => item.status === 'uncovered').length;
}

function e2eYaml(port: string, candidateDescription: string): string {
  return `project: review-candidates-e2e
type: api
api:
  base_url: http://127.0.0.1:${port}
review_coverage:
  enabled: true
  template: false
  on_gap: blocked
  require_spec_approval: true
  candidates:
    - id: CAND-HEALTH
      description: ${candidateDescription}
      category: contract
      scenes: [health]
      check_types: [protocol]
      checks: ["健康检查 200"]
      model: stub-model
      rationale: 候选需求绑定健康检查
    - id: CAND-BAD
      description: 引用不存在的检查项
      scenes: [health]
      checks: ["没有这个检查"]
scenes:
  - name: health
    actions:
      - request:
          name: health
          url: /health
    checks:
      - type: protocol
        expr: "request('health').status === 200"
        description: "健康检查 200"
`;
}

test('E-002 端到端：未审批独立阻断且证据可见，spec-approve 后生效，候选变更使审批失效', async () => {
  const server = await startHealthServer();
  try {
    const port = new URL(server.url).port;
    await withTempDir(async (dir) => {
      const file = path.join(dir, 'eyeguard.yaml');
      await writeFile(file, e2eYaml(port, '健康检查必须返回 200'), 'utf8');
      const config = await loadConfig(file);
      const runtime = {
        launchBrowser: async () => { throw new Error('api 场景不应启动浏览器'); },
      };

      const first = await runProject(config, { runtime });
      assert.equal(first.result.spec, undefined);
      assert.equal(first.result.verdict, 'blocked');
      const firstCoverage = first.result.reviewCoverage!;
      assert.equal(firstCoverage.passed, false);
      assert.equal(firstCoverage.approval?.required, true);
      assert.equal(firstCoverage.approval?.passed, false);
      assert.equal(firstCoverage.approval?.status, 'missing');
      assert.equal(firstCoverage.candidates?.acceptedCount, 1);
      assert.equal(firstCoverage.candidates?.rejectedCount, 1);
      assert.equal(firstCoverage.items.find((item) => item.id === 'CAND-HEALTH')?.origin, 'candidate');
      assert.equal(firstCoverage.items.find((item) => item.id === 'CAND-HEALTH')?.status, 'uncovered');
      assert.match(firstCoverage.items.find((item) => item.id === 'CAND-HEALTH')?.reason ?? '', /未经规格审批，尚未生效（missing）/);
      assert.ok(first.result.reasons.some((reason) => reason.includes('审查覆盖矩阵未通过') && reason.includes('规格未审批')));
      const artifact = JSON.parse(await readFile(path.join(first.runDir, 'review-coverage.json'), 'utf8')) as {
        approval?: { status?: string };
        candidates?: { schema?: string; rejected?: Array<{ id?: string }> };
      };
      assert.equal(artifact.approval?.status, 'missing');
      assert.equal(artifact.candidates?.schema, 'eyeguard.review-candidates/1');
      assert.equal(artifact.candidates?.rejected?.[0]?.id, 'CAND-BAD');
      const markdown1 = await readFile(path.join(first.runDir, 'report.md'), 'utf8');
      const html1 = await readFile(path.join(first.runDir, 'report.html'), 'utf8');
      assert.match(markdown1, /规格审批：未通过/);
      assert.match(markdown1, /候选校验：通过 1 \/ 拒绝 1/);
      assert.match(markdown1, /CAND-BAD/);
      assert.match(html1, /规格审批/);
      assert.match(html1, /候选校验/);

      const approval = await approveSpec(config, { approvedBy: 'alice' });
      assert.equal(approval.unchanged, false);
      const approvedSnapshot = (await compareSpecApproval(config)).snapshot;
      const second = await runProject(config, { runtime });
      assert.equal(second.result.verdict, 'pass');
      const secondCoverage = second.result.reviewCoverage!;
      assert.equal(secondCoverage.passed, true);
      assert.equal(secondCoverage.covered, 1);
      assert.equal(secondCoverage.uncovered, 0);
      assert.equal(secondCoverage.approval?.status, 'approved');
      assert.equal(secondCoverage.approval?.passed, true);
      assert.equal(second.result.reviewCompleteness?.passed, true);
      assert.match(await readFile(path.join(second.runDir, 'report.md'), 'utf8'), /规格审批：已通过/);

      await writeFile(file, e2eYaml(port, '健康检查必须返回 200（修订）'), 'utf8');
      const changedConfig = await loadConfig(file);
      const changedComparison = await compareSpecApproval(changedConfig);
      assert.equal(changedComparison.status, 'changed');
      assert.ok(changedComparison.changedSections.includes('review_coverage'));
      assert.notEqual(sectionHash(approvedSnapshot, 'review_coverage'), sectionHash(changedComparison.snapshot, 'review_coverage'));
      const third = await runProject(changedConfig, { runtime });
      assert.equal(third.result.verdict, 'blocked');
      assert.equal(third.result.reviewCoverage?.passed, false);
      assert.equal(third.result.reviewCoverage?.approval?.status, 'changed');
      assert.ok(third.result.reviewCoverage?.approval?.changedSections.includes('review_coverage'));
      assert.match(third.result.reviewCoverage?.items.find((item) => item.id === 'CAND-HEALTH')?.reason ?? '', /未经规格审批，尚未生效（changed）/);
    });
  } finally {
    await server.close();
  }
});

test('E-002 规格 section：require_spec_approval 与候选报告变化均改变 review_coverage 哈希', async () => {
  await withTempDir(async (dir) => {
    const file = path.join(dir, 'eyeguard.yaml');
    const yaml = (extra: string): string => `project: review-spec-hash
type: api
api:
  base_url: http://127.0.0.1:1
review_coverage:
  enabled: true
  template: false
${extra}scenes:
  - name: health
    actions: []
    checks:
      - type: protocol
        expr: "request('health').status === 200"
        description: "健康检查 200"
`;
    await writeFile(file, yaml(''), 'utf8');
    const base = await buildSpecSnapshot(await loadConfig(file));
    await writeFile(file, yaml('  require_spec_approval: true\n'), 'utf8');
    const flagged = await buildSpecSnapshot(await loadConfig(file));
    await writeFile(file, yaml('  candidates:\n    - id: SPEC-CAND\n      description: 候选项改变规格\n      scenes: [health]\n      check_types: [protocol]\n      checks: ["健康检查 200"]\n'), 'utf8');
    const candidate = await buildSpecSnapshot(await loadConfig(file));
    await writeFile(file, yaml('  candidates:\n    - id: SPEC-CAND\n      description: 候选项改变规格（修订）\n      scenes: [health]\n      check_types: [protocol]\n      checks: ["健康检查 200"]\n'), 'utf8');
    const revised = await buildSpecSnapshot(await loadConfig(file));
    const hashes = [base, flagged, candidate, revised].map((snapshot) => sectionHash(snapshot, 'review_coverage'));
    assert.ok(hashes.every((hash) => hash.length === 64));
    assert.equal(new Set(hashes).size, 4);
    assert.equal(sectionHash(base, 'review_coverage'), sectionHash(base, 'review_coverage'));
  });
});
