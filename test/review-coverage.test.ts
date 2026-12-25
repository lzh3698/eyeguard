import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { loadConfig } from '../src/config/load.js';
import { evaluateReviewCoverage, REVIEW_COVERAGE_BOUNDARY } from '../src/review-coverage/engine.js';
import { parseReviewCoverage } from '../src/config/review-coverage.js';
import { listReviewCoverageTemplates } from '../src/review-coverage/templates.js';
import type { ReviewCoverageConfig } from '../src/review-coverage/types.js';
import { runProject } from '../src/run.js';
import { buildSpecSections } from '../src/spec/engine.js';
import type { CheckResult, SceneResult } from '../src/types.js';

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

function scene(
  name: string,
  checks: CheckResult[],
  error?: string,
): SceneResult {
  return {
    name,
    checks,
    ...(error ? { error } : {}),
  } as unknown as SceneResult;
}

function config(overrides: Partial<ReviewCoverageConfig> = {}): ReviewCoverageConfig {
  return {
    enabled: true,
    onGap: 'blocked',
    template: false,
    sources: [],
    requirements: [
      {
        id: 'REQ-HOME',
        description: '首页主标题可见',
        category: 'functional',
        scenes: ['home'],
        checkTypes: ['deterministic'],
        checks: ['页面存在主标题'],
        notApplicable: false,
      },
    ],
    ...overrides,
  };
}

test('review_coverage 配置解析：默认关闭且保持旧口径', () => {
  assert.deepEqual(parseReviewCoverage(undefined), {
    enabled: false,
    onGap: 'blocked',
    template: true,
    templateType: 'web',
    sources: [],
    requirements: [],
    requireSpecApproval: false,
  });
});

test('review_coverage 配置解析：完整字段、未启用也做结构校验与去重', () => {
  const parsed = parseReviewCoverage({
    enabled: true,
    template: false,
    on_gap: 'needs_review',
    requirements: [{
      id: 'REQ-1',
      title: '首页主标题',
      category: 'functional',
      source: 'PRD#HOME',
      scenes: ['home', 'home'],
      check_types: ['deterministic', 'deterministic'],
      checks: ['页面存在主标题', '页面存在主标题'],
      not_applicable: false,
    }, {
      id: 'REQ-2',
      description: '纯审美',
      not_applicable: true,
      not_applicable_reason: '审美不纳入自动化',
    }],
  });
  assert.equal(parsed.enabled, true);
  assert.equal(parsed.onGap, 'needs_review');
  assert.deepEqual(parsed.requirements[0], {
    id: 'REQ-1',
    description: '首页主标题',
    category: 'functional',
    source: 'PRD#HOME',
    scenes: ['home'],
    checkTypes: ['deterministic'],
    checks: ['页面存在主标题'],
    notApplicable: false,
  });
  assert.equal(parsed.requirements[1]!.category, 'general');
  assert.equal(parsed.requirements[1]!.notApplicableReason, '审美不纳入自动化');
});

test('review_coverage 配置解析：非法配置失败闭合', () => {
  assert.throws(() => parseReviewCoverage('bad' as unknown), /review_coverage 必须是对象/);
  assert.throws(() => parseReviewCoverage({ sources: [{ format: 'gherkin' }] }), /path 必须是非空字符串/);
  assert.throws(() => parseReviewCoverage({ enabled: 'yes' }), /enabled 必须是 true 或 false/);
  assert.throws(() => parseReviewCoverage({ on_gap: 'ignore' }), /on_gap 只支持 blocked \/ needs_review/);
  assert.throws(() => parseReviewCoverage({ requirements: {} }), /requirements 必须是数组/);
  assert.throws(
    () => parseReviewCoverage({ requirements: [{ id: 'R', description: 'd', check_types: ['unknown'] }] }),
    /未知检查类型/,
  );
  assert.throws(
    () => parseReviewCoverage({ requirements: [{ id: 'R', description: 'd', check_types: ['uncompiled'] }] }),
    /未知检查类型/,
  );
  assert.throws(
    () => parseReviewCoverage({ requirements: [{ id: 'R', description: 'd' }, { id: 'R', description: 'e' }] }),
    /id 重复：R/,
  );
  assert.throws(
    () => parseReviewCoverage({ requirements: [{ id: 'R' }] }),
    /description 必须是非空字符串/,
  );
  assert.throws(
    () => parseReviewCoverage({ requirements: [{ id: 'R', description: 'd', not_applicable: true }] }),
    /必须提供 not_applicable_reason/,
  );
  assert.throws(
    () => parseReviewCoverage({ requirements: [{ id: 'R', description: 'd', not_applicable_reason: 'x' }] }),
    /仅在 not_applicable=true 时允许填写/,
  );
});

test('review_coverage 内置模板：按项目类型加载、同 id 覆盖、额外追加、可关闭', () => {
  const api = parseReviewCoverage({ enabled: true }, 'api');
  assert.equal(api.template, true);
  assert.equal(api.templateType, 'api');
  assert.deepEqual(api.requirements.map((item) => item.id), [
    'TPL-API-CONTRACT',
    'TPL-API-BEHAVIOR',
    'TPL-API-PERFORMANCE',
  ]);
  assert.deepEqual(api.requirements[0]!.checkTypes, ['protocol']);
  assert.equal(api.requirements[0]!.source, 'builtin:api');

  const overridden = parseReviewCoverage({
    enabled: true,
    requirements: [{
      id: 'TPL-API-PERFORMANCE',
      description: '本项目不要求性能指标',
      not_applicable: true,
      not_applicable_reason: '纯功能验收，无性能 SLA',
    }, {
      id: 'CUSTOM-API',
      description: '追加的自定义审查项',
      category: 'custom',
      check_types: ['deterministic'],
    }],
  }, 'api');
  assert.deepEqual(overridden.requirements.map((item) => item.id), [
    'TPL-API-CONTRACT',
    'TPL-API-BEHAVIOR',
    'TPL-API-PERFORMANCE',
    'CUSTOM-API',
  ]);
  const perf = overridden.requirements.find((item) => item.id === 'TPL-API-PERFORMANCE')!;
  assert.equal(perf.notApplicable, true);
  assert.equal(perf.description, '本项目不要求性能指标');
  assert.equal(overridden.requirements[3]!.category, 'custom');

  const disabledTemplate = parseReviewCoverage({
    enabled: true,
    template: false,
    requirements: [],
  }, 'web');
  assert.equal(disabledTemplate.template, false);
  assert.equal(disabledTemplate.templateType, undefined);
  assert.deepEqual(disabledTemplate.requirements, []);

  const all = listReviewCoverageTemplates();
  for (const type of ['web', 'api', 'cli', 'desktop', 'game2d', 'game3d', 'library', 'perf', 'embedded'] as const) {
    assert.ok(all[type].length > 0, `${type} 缺少内置审查清单模板`);
    const ids = all[type].map((item) => item.id);
    assert.equal(new Set(ids).size, ids.length, `${type} 模板 id 重复`);
    assert.ok(all[type].every((item) => item.checkTypes.length > 0 && !item.notApplicable));
  }
});

test('review_coverage 引擎：未启用时不改变判定', () => {
  const report = evaluateReviewCoverage(parseReviewCoverage(undefined), [scene('home', [check()])]);
  assert.equal(report.enabled, false);
  assert.equal(report.passed, true);
  assert.equal(report.verdictImpact, 'none');
  assert.equal(report.total, 0);
  assert.equal(report.boundary, REVIEW_COVERAGE_BOUNDARY);
});

test('review_coverage 引擎：已声明场景/类型/检查项均绑定执行证据才算已覆盖', () => {
  const report = evaluateReviewCoverage(config(), [
    scene('home', [check({ status: 'fail', description: '页面存在主标题' })]),
  ]);
  assert.equal(report.passed, true);
  assert.equal(report.covered, 1);
  assert.equal(report.uncovered, 0);
  assert.equal(report.coverageRate, 100);
  assert.deepEqual(report.items[0]!.matchedScenes, ['home']);
  assert.deepEqual(report.items[0]!.matchedCheckIds, ['home/c1']);
  assert.equal(report.items[0]!.status, 'covered');
  assert.equal(report.verdictImpact, 'none');
});

test('review_coverage 需求追溯：source 与执行证据明细可追溯', () => {
  const report = evaluateReviewCoverage(config({
    template: false,
    requirements: [{
      id: 'REQ-TRACE',
      description: '首页主标题可追溯',
      category: 'functional',
      source: 'PRD#3.2 / docs/spec.md#REQ-7',
      scenes: ['home'],
      checkTypes: ['deterministic'],
      checks: ['页面存在主标题'],
      notApplicable: false,
    }],
  }), [scene('home', [check({ id: 'c1', description: '页面存在主标题', status: 'fail' })])]);
  assert.equal(report.passed, true);
  assert.equal(report.items[0]!.source, 'PRD#3.2 / docs/spec.md#REQ-7');
  assert.deepEqual(report.items[0]!.evidence, [{
    scene: 'home',
    id: 'c1',
    type: 'deterministic',
    description: '页面存在主标题',
    status: 'fail',
  }]);
  assert.deepEqual(report.items[0]!.matchedCheckIds, ['home/c1']);
});

test('review_coverage 引擎：未绑定任何选择器、缺失场景、场景失败、缺类型与缺检查项都算缺口', () => {
  const requirements: ReviewCoverageConfig['requirements'] = [
    { id: 'R-NO-SELECTOR', description: '无绑定', category: 'general', scenes: [], checkTypes: [], checks: [], notApplicable: false },
    { id: 'R-SCENE', description: '场景缺失', category: 'general', scenes: ['missing'], checkTypes: ['deterministic'], checks: [], notApplicable: false },
    { id: 'R-ERROR', description: '场景失败', category: 'general', scenes: ['broken'], checkTypes: ['deterministic'], checks: [], notApplicable: false },
    { id: 'R-TYPE', description: '缺类型', category: 'general', scenes: ['home'], checkTypes: ['vision'], checks: [], notApplicable: false },
    { id: 'R-CHECK', description: '缺检查项', category: 'general', scenes: ['home'], checkTypes: ['deterministic'], checks: ['不存在的检查'], notApplicable: false },
    { id: 'R-EMPTY-SCENE', description: '场景无检查', category: 'general', scenes: ['empty'], checkTypes: [], checks: [], notApplicable: false },
  ];
  const report = evaluateReviewCoverage(config({ requirements, onGap: 'needs_review' }), [
    scene('home', [check()]),
    scene('broken', [check()], '启动失败'),
    scene('empty', []),
  ]);
  assert.equal(report.enabled, true);
  assert.equal(report.passed, false);
  assert.equal(report.total, 6);
  assert.equal(report.covered, 0);
  assert.equal(report.uncovered, 6);
  assert.equal(report.coverageRate, 0);
  assert.equal(report.verdictImpact, 'needs_review');
  assert.deepEqual(report.missing, ['R-NO-SELECTOR', 'R-SCENE', 'R-ERROR', 'R-TYPE', 'R-CHECK', 'R-EMPTY-SCENE']);
  const reasonOf = (id: string): string => report.items.find((item) => item.id === id)?.reason ?? '';
  assert.match(reasonOf('R-NO-SELECTOR'), /未绑定任何场景、检查类型或检查项/);
  assert.match(reasonOf('R-SCENE'), /缺少或未完成场景：missing/);
  assert.match(reasonOf('R-ERROR'), /缺少或未完成场景：broken/);
  assert.match(reasonOf('R-TYPE'), /缺少检查类型：vision/);
  assert.match(reasonOf('R-CHECK'), /缺少检查项：不存在的检查/);
  assert.match(reasonOf('R-EMPTY-SCENE'), /未匹配到任何已执行检查项/);
});

test('review_coverage 引擎：未执行/未评估 unknown/manual 不算证据，已评估 unknown 与检查 id 匹配算证据', () => {
  const statuses: CheckResult['status'][] = ['uncompiled', 'not_run', 'not_applicable', 'manual', 'unknown'];
  const nonEvidence = statuses.map((status, index) => check({
    id: `c${index + 1}`,
    status,
    description: `非证据 ${status}`,
  }));
  const missing = evaluateReviewCoverage(config({
    requirements: [{
      id: 'R-EVIDENCE',
      description: '需要真实执行证据',
      category: 'general',
      scenes: ['home'],
      checkTypes: ['deterministic'],
      checks: ['c1', '非证据 manual'],
      notApplicable: false,
    }],
  }), [scene('home', nonEvidence)]);
  assert.equal(missing.passed, false);
  assert.match(missing.items[0]!.reason ?? '', /缺少检查项：c1、非证据 manual/);

  const covered = evaluateReviewCoverage(config({
    requirements: [{
      id: 'R-EVIDENCE-OK',
      description: 'unknown 已评估 + 检查 id',
      category: 'general',
      scenes: ['home'],
      checkTypes: ['deterministic'],
      checks: ['c1', '页面存在主标题'],
      notApplicable: false,
    }],
  }), [scene('home', [
    check({ id: 'c1', status: 'unknown', evaluated: true, description: '已评估未知' }),
    check({ id: 'c2', status: 'pass', description: '页面存在主标题' }),
  ])]);
  assert.equal(covered.passed, true);
  assert.equal(covered.covered, 1);
  assert.deepEqual(covered.items[0]!.matchedCheckIds, ['home/c1', 'home/c2']);
});

test('review_coverage 引擎：不适用项有理由时可关闭矩阵且不计入覆盖率分母', () => {
  const report = evaluateReviewCoverage(config({
    requirements: [{
      id: 'R-AESTHETIC',
      description: '纯审美品牌判断',
      category: 'aesthetic',
      scenes: [],
      checkTypes: [],
      checks: [],
      notApplicable: true,
      notApplicableReason: '审美不纳入自动化目标',
    }],
  }), []);
  assert.equal(report.passed, true);
  assert.equal(report.total, 1);
  assert.equal(report.notApplicable, 1);
  assert.equal(report.covered, 0);
  assert.equal(report.uncovered, 0);
  assert.equal(report.coverageRate, 100);
  assert.equal(report.items[0]!.status, 'not_applicable');
  assert.equal(report.items[0]!.reason, '审美不纳入自动化目标');
});

test('review_coverage 引擎：空需求声明失败闭合；无场景约束时可使用运行级检查', () => {
  const empty = evaluateReviewCoverage(config({ requirements: [] }), [scene('home', [check()])]);
  assert.equal(empty.enabled, true);
  assert.equal(empty.passed, false);
  assert.equal(empty.total, 0);
  assert.match(empty.notes.join('；'), /未声明任何审查项/);
  assert.equal(empty.verdictImpact, 'blocked');

  const global = evaluateReviewCoverage(config({
    requirements: [{
      id: 'R-GLOBAL',
      description: '接口协议检查',
      category: 'api',
      scenes: [],
      checkTypes: ['protocol'],
      checks: ['健康检查 200'],
      notApplicable: false,
    }],
  }), [scene('home', [])], [check({
    id: 'extra-1',
    type: 'protocol',
    description: '健康检查 200',
  })]);
  assert.equal(global.passed, true);
  assert.deepEqual(global.items[0]!.matchedScenes, ['(run)']);
  assert.deepEqual(global.items[0]!.matchedCheckIds, ['(run)/extra-1']);
});

async function withTempYaml(yaml: string, run: (dir: string, file: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'eyeguard-review-coverage-'));
  const file = path.join(dir, 'eyeguard.yaml');
  await writeFile(file, yaml, 'utf8');
  try {
    await run(dir, file);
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

interface ApiYamlOptions {
  template?: boolean;
  extraChecks?: string;
}

function apiYaml(port: string, requirement: string, options: ApiYamlOptions = {}): string {
  const extraChecks = options.extraChecks ?? '';
  return `project: review-coverage-api
type: api
api:
  base_url: http://127.0.0.1:${port}
gate:
  allow_unknown: false
  require_all_checks_compiled: true
  coverage: {}
review_coverage:
  enabled: true
  template: ${options.template ?? false}
  on_gap: blocked
  requirements:
${requirement}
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
${extraChecks}`;
}

test('review_coverage 端到端：内置 API 模板可覆盖协议/行为/性能并进入报告', async () => {
  const server = await startHealthServer();
  try {
    const port = new URL(server.url).port;
    await withTempYaml(apiYaml(port, '    []', {
      template: true,
      extraChecks: `      - type: deterministic
        expr: "body.ok === true"
        description: "响应体 ok 为 true"
      - type: metric
        expr: "latencyMs < 1000"
        description: "健康检查延迟低于 1 秒"
`,
    }), async (_dir, file) => {
      const config = await loadConfig(file);
      assert.equal(config.reviewCoverage?.template, true);
      assert.equal(config.reviewCoverage?.templateType, 'api');
      assert.deepEqual(config.reviewCoverage?.requirements.map((item) => item.id), [
        'TPL-API-CONTRACT',
        'TPL-API-BEHAVIOR',
        'TPL-API-PERFORMANCE',
      ]);
      const { result, runDir } = await runProject(config, {
        runtime: {
          launchBrowser: async () => { throw new Error('api 场景不应启动浏览器'); },
        },
      });
      assert.equal(result.verdict, 'pass');
      assert.equal(result.reviewCoverage?.passed, true);
      assert.equal(result.reviewCoverage?.covered, 3);
      assert.ok(result.reviewCoverage?.notes.some((note) => note.includes('已叠加内置审查清单模板：api')));
      assert.deepEqual(result.reviewCoverage?.items.map((item) => item.id), [
        'TPL-API-CONTRACT',
        'TPL-API-BEHAVIOR',
        'TPL-API-PERFORMANCE',
      ]);
      const artifact = JSON.parse(await readFile(path.join(runDir, 'review-coverage.json'), 'utf8')) as Record<string, unknown>;
      assert.equal(artifact.covered, 3);
      const markdown = await readFile(path.join(runDir, 'report.md'), 'utf8');
      assert.match(markdown, /TPL-API-CONTRACT/);
      assert.match(markdown, /已叠加内置审查清单模板：api/);
    });
  } finally {
    await server.close();
  }
});

test('review_coverage 端到端：覆盖项通过时落盘 review-coverage.json 并进入报告；缺口时阻断', async () => {
  const server = await startHealthServer();
  try {
    const port = new URL(server.url).port;
    await withTempYaml(apiYaml(port, `    - id: REQ-HEALTH
      description: 健康检查返回 200
      category: api
      scenes: [health]
      check_types: [protocol]
      checks: ["健康检查 200"]`), async (dir, file) => {
      const config = await loadConfig(file);
      assert.equal(config.reviewCoverage?.enabled, true);
      const { result, runDir } = await runProject(config, {
        runtime: {
          launchBrowser: async () => { throw new Error('api 场景不应启动浏览器'); },
        },
      });
      assert.equal(result.verdict, 'pass');
      assert.equal(result.reviewCoverage?.passed, true);
      assert.equal(result.reviewCoverage?.covered, 1);
      assert.equal(result.artifacts.reviewCoverageJson, 'review-coverage.json');
      const artifact = JSON.parse(await readFile(path.join(runDir, 'review-coverage.json'), 'utf8')) as Record<string, unknown>;
      assert.equal(artifact.schema, 'eyeguard.review-coverage/1');
      assert.equal(artifact.covered, 1);
      const markdown = await readFile(path.join(runDir, 'report.md'), 'utf8');
      const html = await readFile(path.join(runDir, 'report.html'), 'utf8');
      assert.match(markdown, /## 审查覆盖矩阵/);
      assert.match(markdown, /REQ-HEALTH/);
      assert.match(html, /审查覆盖矩阵/);
      assert.match(html, /REQ-HEALTH/);
      await rm(dir, { recursive: true, force: true });
    });

    await withTempYaml(apiYaml(port, `    - id: REQ-MISSING-CHECK
      description: 缺少声明检查项
      category: api
      scenes: [health]
      check_types: [protocol]
      checks: ["未声明的检查"]`), async (_dir, file) => {
      const config = await loadConfig(file);
      const { result, runDir } = await runProject(config, {
        runtime: {
          launchBrowser: async () => { throw new Error('api 场景不应启动浏览器'); },
        },
      });
      assert.equal(result.verdict, 'blocked');
      assert.equal(result.reviewCoverage?.passed, false);
      assert.deepEqual(result.reviewCoverage?.missing, ['REQ-MISSING-CHECK']);
      assert.ok(result.reasons.some((reason) => reason.includes('审查覆盖矩阵未通过')));
      const artifact = JSON.parse(await readFile(path.join(runDir, 'review-coverage.json'), 'utf8')) as Record<string, unknown>;
      assert.equal(artifact.uncovered, 1);
    });
  } finally {
    await server.close();
  }
});

test('review_coverage 需求来源导入：Gherkin @manual 与 OpenAPI 操作生成可覆盖的待映射/人工项', async () => {
  await withTempYaml(`project: review-coverage-import
type: api
api:
  base_url: http://127.0.0.1:1
review_coverage:
  enabled: true
  template: false
  sources:
    - format: gherkin
      path: features/login.feature
    - format: swagger
      path: openapi.yaml
  requirements:
    - id: GHERKIN-登录-登录成功
      description: 覆盖导入的登录场景
      category: functional
      source: PRD#LOGIN
      scenes: [health]
      check_types: [protocol]
      checks: ["健康检查 200"]
scenes:
  - name: health
    actions: []
    checks: []
`, async (dir, file) => {
    const { mkdir } = await import('node:fs/promises');
    await mkdir(path.join(dir, 'features'), { recursive: true });
    await writeFile(path.join(dir, 'features', 'login.feature'), `@manual
Feature: 登录
  Scenario: 登录成功
    Given 已打开登录页
    When 输入正确账号
    Then 进入首页
  @manual
  Scenario: 品牌文案人工确认
    Given 已打开首页
`, 'utf8');
    await writeFile(path.join(dir, 'openapi.yaml'), `openapi: 3.1.0
paths:
  /health:
    get:
      summary: 健康检查
      responses:
        '200': { description: ok }
  /admin:
    post:
      summary: 后台手工操作
      tags: [manual]
      responses:
        '200': { description: ok }
`, 'utf8');
    const config = await loadConfig(file);
    const requirements = config.reviewCoverage?.requirements ?? [];
    assert.deepEqual(requirements.map((item) => item.id), [
      'GHERKIN-登录-登录成功',
      'GHERKIN-登录-品牌文案人工确认',
      'OPENAPI-GET-HEALTH',
      'OPENAPI-POST-ADMIN',
    ]);
    assert.equal(requirements[0]!.description, '覆盖导入的登录场景');
    assert.equal(requirements[0]!.source, 'PRD#LOGIN');
    assert.deepEqual(requirements[0]!.checkTypes, ['protocol']);
    assert.equal(requirements[1]!.notApplicable, true);
    assert.match(requirements[1]!.notApplicableReason ?? '', /@manual/);
    assert.equal(requirements[1]!.source, 'features/login.feature#L8');
    assert.equal(requirements[2]!.notApplicable, false);
    assert.equal(requirements[2]!.source, 'openapi.yaml#GET /health');
    assert.equal(requirements[2]!.description, '健康检查');
    assert.equal(requirements[3]!.notApplicable, true);
    assert.match(requirements[3]!.notApplicableReason ?? '', /manual/);
    assert.equal(requirements[3]!.source, 'openapi.yaml#POST /admin');
  });
});

test('review_coverage 需求来源导入：非法 format/路径/文件内容失败闭合', async () => {
  assert.throws(
    () => parseReviewCoverage({ sources: [{ format: 'pdf', path: 'a.pdf' }] }),
    /format 只支持 gherkin \/ openapi/,
  );
  assert.throws(
    () => parseReviewCoverage({ sources: [{ format: 'gherkin', path: '/abs/a.feature' }] }),
    /必须是配置目录内的相对路径/,
  );
  assert.throws(
    () => parseReviewCoverage({ sources: [{ format: 'gherkin', path: '../a.feature' }] }),
    /必须是配置目录内的相对路径/,
  );
  assert.throws(
    () => parseReviewCoverage({ sources: {} }),
    /sources 必须是数组/,
  );
  const { parseGherkinRequirements, parseOpenApiRequirements } = await import('../src/review-coverage/importers.js');
  assert.throws(() => parseGherkinRequirements('Feature: 空\n', 'empty.feature'), /未找到 Scenario/);
  assert.throws(() => parseOpenApiRequirements('foo: bar\n', 'bad.yaml'), /缺少 openapi\/swagger\/paths/);
  assert.throws(() => parseOpenApiRequirements('openapi: 3.0.0\npaths: {}\n', 'empty.yaml'), /未找到可用 path/);
  assert.throws(() => parseOpenApiRequirements('openapi: [bad', 'bad.yaml'), /OpenAPI 源解析失败/);

  await withTempYaml(`project: review-coverage-import-error
type: api
api:
  base_url: http://127.0.0.1:1
review_coverage:
  enabled: true
  sources:
    - format: gherkin
      path: missing.feature
scenes:
  - name: health
    actions: []
    checks: []
`, async (_dir, file) => {
    await assert.rejects(() => loadConfig(file), /sources 文件不可读：missing\.feature/);
  });
});

test('review_coverage 需求来源导入：Protobuf rpc 与状态机转换确定性解析', async () => {
  await withTempYaml(`project: review-coverage-import-more
type: api
api:
  base_url: http://127.0.0.1:1
review_coverage:
  enabled: true
  template: false
  sources:
    - format: proto
      path: service.proto
    - format: state-machine
      path: state-machine.yaml
scenes:
  - name: health
    actions: []
    checks: []
`, async (dir, file) => {
    await writeFile(path.join(dir, 'service.proto'), `syntax = "proto3";
service UserService {
  rpc GetUser (GetUserRequest) returns (User);
  // @manual
  rpc DeleteUser (DeleteRequest) returns (DeleteResponse) {
    option (eyeguard.manual) = true;
  }
}
`, 'utf8');
    await writeFile(path.join(dir, 'state-machine.yaml'), `initial: draft
terminal: [done]
transitions:
  - from: draft
    to: submitted
    event: submit
  - [submitted, done]
  - from: done
    to: done
    manual: true
`, 'utf8');
    const config = await loadConfig(file);
    const requirements = config.reviewCoverage?.requirements ?? [];
    assert.deepEqual(requirements.map((item) => item.id), [
      'PROTO-USERSERVICE-GETUSER',
      'PROTO-USERSERVICE-DELETEUSER',
      'STATE-DRAFT-TO-SUBMITTED',
      'STATE-SUBMITTED-TO-DONE',
      'STATE-DONE-TO-DONE',
    ]);
    assert.equal(requirements[0]!.category, 'contract');
    assert.equal(requirements[0]!.source, 'service.proto#L3');
    assert.equal(requirements[0]!.description, 'UserService.GetUser: GetUserRequest -> User');
    assert.equal(requirements[0]!.notApplicable, false);
    assert.equal(requirements[1]!.notApplicable, true);
    assert.match(requirements[1]!.notApplicableReason ?? '', /eyeguard\.manual/);
    assert.equal(requirements[1]!.source, 'service.proto#L5');
    assert.equal(requirements[2]!.category, 'state_machine');
    assert.equal(requirements[2]!.source, 'state-machine.yaml#transitions[0]');
    assert.equal(requirements[2]!.description, '状态机转换 draft -> submitted（submit）');
    assert.equal(requirements[2]!.notApplicable, false);
    assert.equal(requirements[3]!.description, '状态机转换 submitted -> done');
    assert.equal(requirements[4]!.notApplicable, true);
    assert.match(requirements[4]!.notApplicableReason ?? '', /manual/);

    const { parseProtoRequirements, parseStateMachineRequirements } = await import('../src/review-coverage/importers.js');
    assert.throws(() => parseProtoRequirements('syntax = "proto3";\n', 'empty.proto'), /未找到 service rpc/);
    assert.throws(() => parseStateMachineRequirements('initial: a\n', 'empty.yaml'), /缺少非空 transitions/);
    assert.throws(() => parseStateMachineRequirements('transitions:\n  - from: a\n', 'bad.yaml'), /缺少 from\/to/);
    assert.throws(() => parseStateMachineRequirements('transitions:\n  - [a, 1]\n', 'bad.yaml'), /必须是 \[from, to\]/);
    assert.throws(() => parseStateMachineRequirements('initial: [bad]\ntransitions:\n  - [a, b]\n', 'bad.yaml'), /initial 必须是非空字符串/);
  });
});

test('review_coverage 纳入规格审批 section：需求变化会改变哈希', async () => {
  await withTempYaml(`project: review-coverage-spec
type: api
api:
  base_url: http://127.0.0.1:1
review_coverage:
  enabled: true
  template: false
  requirements:
    - id: REQ-SPEC
      description: 规格审批覆盖审查项
      category: functional
      source: PRD#SPEC
      scenes: [health]
      check_types: [protocol]
      checks: ["健康检查 200"]
scenes:
  - name: health
    actions: []
    checks: []
`, async (_dir, file) => {
    const config = await loadConfig(file);
    const sections = await buildSpecSections(config);
    const section = sections.find((item) => item.name === 'review_coverage');
    assert.ok(section);
    assert.match(section.hash, /^[a-f0-9]{64}$/);
    const changed = structuredClone(config);
    changed.reviewCoverage!.requirements[0]!.description = '变更后的审查项';
    const changedSections = await buildSpecSections(changed);
    assert.notEqual(
      changedSections.find((item) => item.name === 'review_coverage')!.hash,
      section.hash,
    );
  });
});

test('review_coverage 需求来源导入：Markdown PRD/验收标准与 SQL schema 确定性解析', async () => {
  await withTempYaml(`project: review-coverage-import-docs
type: api
api:
  base_url: http://127.0.0.1:1
review_coverage:
  enabled: true
  template: false
  sources:
    - format: prd
      path: docs/PRD.md
    - format: schema
      path: schema.sql
scenes:
  - name: health
    actions: []
    checks: []
`, async (dir, file) => {
    const { mkdir } = await import('node:fs/promises');
    await mkdir(path.join(dir, 'docs'), { recursive: true });
    await writeFile(path.join(dir, 'docs', 'PRD.md'), `# 需求说明
## REQ-001 登录能力
- [ ] REQ-EXPORT: 支持导出数据
- [ ] 无编号验收项 @manual
- [x] AC-1: 已勾选验收项
`, 'utf8');
    await writeFile(path.join(dir, 'schema.sql'), `-- @manual
CREATE TABLE users (
  id INTEGER PRIMARY KEY
);
CREATE TABLE IF NOT EXISTS \`orders\` (id INTEGER);
`, 'utf8');
    const config = await loadConfig(file);
    const requirements = config.reviewCoverage?.requirements ?? [];
    assert.deepEqual(requirements.map((item) => item.id), [
      'REQ-001',
      'REQ-EXPORT',
      'MD-PRD-L4',
      'AC-1',
      'DB-TABLE-USERS',
      'DB-TABLE-ORDERS',
    ]);
    assert.equal(requirements[0]!.description, '登录能力');
    assert.equal(requirements[0]!.source, 'docs/PRD.md#L2');
    assert.equal(requirements[0]!.notApplicable, false);
    assert.equal(requirements[1]!.source, 'docs/PRD.md#L3');
    assert.equal(requirements[2]!.source, 'docs/PRD.md#L4');
    assert.equal(requirements[2]!.notApplicable, true);
    assert.match(requirements[2]!.notApplicableReason ?? '', /@manual/);
    assert.equal(requirements[2]!.description, '无编号验收项');
    assert.equal(requirements[3]!.source, 'docs/PRD.md#L5');
    assert.equal(requirements[4]!.category, 'data');
    assert.equal(requirements[4]!.source, 'schema.sql#L2');
    assert.equal(requirements[4]!.notApplicable, true);
    assert.equal(requirements[5]!.description, '数据表 orders 结构与约束');
    assert.equal(requirements[5]!.notApplicable, false);

    const { parseMarkdownRequirements, parseSqlSchemaRequirements } = await import('../src/review-coverage/importers.js');
    const dup = parseMarkdownRequirements('- [ ] REQ-1: 第一条\n- [ ] REQ-1: 第二条\n', 'dup.md');
    assert.deepEqual(dup.map((item) => item.id), ['REQ-1', 'REQ-1-2']);
    assert.throws(() => parseMarkdownRequirements('# 无条目\n', 'empty.md'), /未找到需求条目/);
    assert.throws(() => parseSqlSchemaRequirements('SELECT 1;\n', 'empty.sql'), /未找到 CREATE TABLE/);
  });
});

test('review_coverage 端到端：配置加载默认 disabled 不产生 reviewCoverage 字段', async () => {
  await withTempYaml(`project: no-review-coverage
type: api
api:
  base_url: http://127.0.0.1:1
gate:
  coverage: {}
scenes:
  - name: health
    actions: []
    checks: []
`, async (_dir, file) => {
    const config = await loadConfig(file);
    assert.deepEqual(config.reviewCoverage, {
      enabled: false,
      onGap: 'blocked',
      template: true,
      templateType: 'api',
      sources: [],
      requirements: [],
      requireSpecApproval: false,
    });
  });
});



