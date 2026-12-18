import test from 'node:test';
import assert from 'node:assert/strict';

import { evaluateSceneVerdict, type SceneVerdictInput } from '../src/verdict/engine.js';
import type { CheckResult } from '../src/types.js';

function check(overrides: Partial<CheckResult> = {}): CheckResult {
  return {
    id: 'c1',
    source: 'check',
    type: 'deterministic',
    kind: 'expr',
    description: '示例检查',
    status: 'pass',
    ...overrides,
  };
}

function input(overrides: Partial<SceneVerdictInput> = {}): SceneVerdictInput {
  return {
    checks: [],
    capture: { consoleErrors: [], pageErrors: [], networkFailures: [] } as never,
    diff: { status: 'not_applicable', threshold: 0.001 } as never,
    baseline: { status: 'not_applicable' } as never,
    gate: { allowUnknown: false, requireAllChecksCompiled: true } as never,
    consoleErrorsEnabled: true,
    networkFailuresEnabled: true,
    ...overrides,
  };
}

test('verdict 精确输出：未编译与确定性失败只列前 3 项并保留缺省详情', () => {
  const uncompiled = ['缺 a', '缺 b', '缺 c', '缺 d'].map((description) =>
    check({ description, status: 'uncompiled' }));
  const strict = evaluateSceneVerdict(input({ checks: uncompiled }));
  assert.equal(strict.verdict, 'blocked');
  assert.deepEqual(strict.reasons, ['存在 4 个无法编译的检查项：缺 a；缺 b；缺 c']);

  const relaxed = evaluateSceneVerdict(input({
    checks: uncompiled,
    gate: { allowUnknown: false, requireAllChecksCompiled: false } as never,
  }));
  assert.equal(relaxed.verdict, 'needs_review');
  assert.deepEqual(relaxed.reasons, ['存在 4 个无法编译的检查项：缺 a；缺 b；缺 c']);

  const mixed = evaluateSceneVerdict(input({
    checks: [
      check({ type: 'deterministic', status: 'fail', description: 'd1' }),
      check({ type: 'protocol', status: 'fail', description: 'p2', detail: 'x' }),
      check({ type: 'metric', status: 'fail', description: 'm3', detail: '' }),
      check({ type: 'probe', status: 'fail', description: 'pr4', detail: 'z' }),
    ],
  }));
  assert.equal(mixed.verdict, 'blocked');
  assert.deepEqual(mixed.reasons, ['确定性/探针检查失败 4 项：d1（无详情）；p2（x）；m3（）']);

  const protocolOnly = evaluateSceneVerdict(input({
    checks: [check({ type: 'protocol', status: 'fail', description: 'p' })],
  }));
  assert.deepEqual(protocolOnly.reasons, ['协议/指标/确定性检查失败 1 项：p（无详情）']);
});

test('verdict 精确输出：视觉失败按任一项高严重度升级并截取前 3 项样本', () => {
  const blocked = evaluateSceneVerdict(input({
    checks: [
      check({ type: 'vision', status: 'fail', severity: 'low', description: 'v1' }),
      check({ type: 'vision', status: 'fail', severity: 'medium', description: 'v2', detail: 'b' }),
      check({ type: 'vision', status: 'fail', severity: 'high', description: 'v3', detail: 'c' }),
      check({ type: 'vision', status: 'fail', severity: 'low', description: 'v4', detail: 'd' }),
    ],
  }));
  assert.equal(blocked.verdict, 'blocked');
  assert.deepEqual(blocked.reasons, ['视觉检查失败 4 项（含高严重度缺陷）：v1（无详情）；v2（b）；v3（c）']);

  const review = evaluateSceneVerdict(input({
    checks: [
      check({ type: 'vision', status: 'fail', severity: 'low', description: 'v1' }),
      check({ type: 'vision', status: 'fail', severity: 'medium', description: 'v2' }),
    ],
  }));
  assert.equal(review.verdict, 'needs_review');
  assert.deepEqual(review.reasons, ['视觉检查失败 2 项：v1（无详情）；v2（无详情）']);
});

test('verdict 精确输出：视觉 unknown 冲突计数与样本截断', () => {
  const unknown = [1, 2, 3, 4].map((index) =>
    check({
      type: 'vision',
      status: 'unknown',
      evaluated: true,
      description: `u${index}`,
      ...(index === 2 ? { detail: 'd2' } : {}),
    }));
  const conflict = evaluateSceneVerdict(input({
    checks: unknown,
    vision: { votes: [{ conflict: true }, { conflict: true }, { conflict: false }] } as never,
  }));
  assert.equal(conflict.verdict, 'needs_review');
  assert.deepEqual(conflict.reasons, [
    '视觉结论需要人工复核：4 项 unknown（其中 2 项模型冲突）；无详情；d2；无详情',
  ]);

  const noConflict = evaluateSceneVerdict(input({
    checks: unknown,
    vision: { votes: [{ conflict: false }] } as never,
  }));
  assert.deepEqual(noConflict.reasons, [
    '视觉结论需要人工复核：4 项 unknown；无详情；d2；无详情',
  ]);
});

test('verdict 精确输出：Critic 缺省文案、0 分与 3 分边界', () => {
  const allFailed = evaluateSceneVerdict(input({
    critic: { enabled: true, status: 'all_failed', issues: [] } as never,
  }));
  assert.deepEqual(allFailed.reasons, ['界面评审未完成：all_failed']);

  const noShot = evaluateSceneVerdict(input({
    critic: { enabled: true, status: 'no_screenshot', issues: [] } as never,
  }));
  assert.deepEqual(noShot.reasons, ['界面评审没有截图证据：未采集截图']);

  const rulesOnly = evaluateSceneVerdict(input({
    critic: { enabled: true, status: 'rules_only', issues: [] } as never,
  }));
  assert.deepEqual(rulesOnly.reasons, ['界面评审仅完成规则层：评分模型不足']);

  const zeroScores = evaluateSceneVerdict(input({
    critic: {
      enabled: true,
      status: 'ok',
      conflict: true,
      scoreGap: 0,
      layoutScore: 0,
      aestheticScore: 0,
      issues: [],
    } as never,
  }));
  assert.equal(zeroScores.verdict, 'needs_review');
  assert.deepEqual(zeroScores.reasons, [
    '界面评审模型评分分歧 0 分（布局 0 / 美观 0）',
    '界面评审低分（布局 0 / 美观 0，低于 3 分）',
  ]);

  const missingScores = evaluateSceneVerdict(input({
    critic: { enabled: true, status: 'ok', conflict: true, issues: [] } as never,
  }));
  assert.equal(missingScores.verdict, 'needs_review');
  assert.deepEqual(missingScores.reasons, ['界面评审模型评分分歧 ? 分（布局 - / 美观 -）']);

  const highScoresConflict = evaluateSceneVerdict(input({
    critic: {
      enabled: true,
      status: 'ok',
      conflict: true,
      scoreGap: 3,
      layoutScore: 4,
      aestheticScore: 4,
      issues: [],
    } as never,
  }));
  assert.equal(highScoresConflict.verdict, 'needs_review');
  assert.deepEqual(highScoresConflict.reasons, ['界面评审模型评分分歧 3 分（布局 4 / 美观 4）']);

  const issues = evaluateSceneVerdict(input({
    critic: {
      enabled: true,
      status: 'ok',
      issues: [
        { severity: 'high', description: 'h' },
        { severity: 'medium', description: 'm' },
        { severity: 'low', description: 'l' },
        { severity: 'medium', description: 'm2' },
        { severity: 'high', description: 'h2' },
      ],
    } as never,
  }));
  assert.equal(issues.verdict, 'needs_review');
  assert.deepEqual(issues.reasons, ['界面评审发现 4 个中高严重度问题：h；m；m2']);

  const exactlyThree = evaluateSceneVerdict(input({
    critic: { enabled: true, status: 'ok', layoutScore: 3, aestheticScore: 4, issues: [] } as never,
  }));
  assert.deepEqual(exactlyThree.reasons, []);
  assert.equal(exactlyThree.verdict, 'pass');

  const belowThree = evaluateSceneVerdict(input({
    critic: { enabled: true, status: 'ok', aestheticScore: 2.9, issues: [] } as never,
  }));
  assert.equal(belowThree.verdict, 'needs_review');
  assert.deepEqual(belowThree.reasons, ['界面评审低分（布局 - / 美观 2.9，低于 3 分）']);
});

test('verdict 精确输出：非视觉 unknown 与帧间/视觉时序异常样本', () => {
  const unknownChecks = [1, 2, 3, 4].map((index) =>
    check({ id: `u${index}`, status: 'unknown', description: `u${index}` }));
  const blocked = evaluateSceneVerdict(input({ checks: unknownChecks }));
  assert.deepEqual(blocked.reasons, ['存在 4 个 unknown 检查项且 gate.allow_unknown=false']);

  const relaxed = evaluateSceneVerdict(input({
    checks: unknownChecks,
    gate: { allowUnknown: true, requireAllChecksCompiled: true } as never,
  }));
  assert.deepEqual(relaxed.reasons, ['存在 4 个 unknown 检查项']);

  const temporal = evaluateSceneVerdict(input({
    temporal: {
      status: 'checked',
      anomalies: [
        { severity: 'low', description: 'a' },
        { severity: 'low', description: 'b' },
        { severity: 'low', description: 'c' },
        { severity: 'high', description: 'd' },
      ],
    } as never,
  }));
  assert.deepEqual(temporal.reasons, ['帧间异常 4 项（高严重度 1 项）：a；b；c']);

  const timeline = evaluateSceneVerdict(input({
    visualTimeline: {
      status: 'error',
      anomalies: [
        { severity: 'low', description: 'a' },
        { severity: 'low', description: 'b' },
        { severity: 'low', description: 'c' },
        { severity: 'high', description: 'd' },
      ],
    } as never,
  }));
  assert.deepEqual(timeline.reasons, [
    '视觉时序异常 4 项（高严重度 1 项）：a；b；c',
    '部分时序采样失败：未知原因',
  ]);
});

test('verdict 精确输出：探针/重放/剧本异常样本与部分失败提示', () => {
  const anomalies = [
    { severity: 'low', description: 'a' },
    { severity: 'low', description: 'b' },
    { severity: 'low', description: 'c' },
    { severity: 'high', description: 'd' },
  ];
  const probe = evaluateSceneVerdict(input({
    probeSeries: { status: 'error', anomalies } as never,
  }));
  assert.deepEqual(probe.reasons, ['探针序列异常 4 项（高严重度 1 项）：a；b；c', '部分探针路径不可用：未知原因']);

  const replay = evaluateSceneVerdict(input({
    replayConsistency: { status: 'error', anomalies } as never,
  }));
  assert.deepEqual(replay.reasons, ['重放一致性异常 4 项（高严重度 1 项）：a；b；c', '部分重放失败或不可比：未知原因']);

  const scripted = evaluateSceneVerdict(input({
    scriptedCheck: { status: 'error', anomalies } as never,
  }));
  assert.deepEqual(scripted.reasons, ['剧本断言异常 4 项（高严重度 1 项）：a；b；c', '部分剧本期望无法判定：未知原因']);
});

test('verdict 精确输出：Critic 分支结论与标签区分', () => {
  const allFailed = evaluateSceneVerdict(input({
    critic: { enabled: true, status: 'all_failed', issues: [] } as never,
  }));
  assert.equal(allFailed.verdict, 'needs_review');
  const noShot = evaluateSceneVerdict(input({
    critic: { enabled: true, status: 'no_screenshot', issues: [] } as never,
  }));
  assert.equal(noShot.verdict, 'needs_review');
  const rulesOnly = evaluateSceneVerdict(input({
    critic: { enabled: true, status: 'rules_only', issues: [] } as never,
  }));
  assert.equal(rulesOnly.verdict, 'needs_review');

  const mixedChecks = evaluateSceneVerdict(input({
    checks: [
      check({ type: 'deterministic', status: 'fail', description: 'd' }),
      check({ type: 'protocol', status: 'fail', description: 'p' }),
    ],
  }));
  assert.equal(mixedChecks.verdict, 'blocked');
  assert.deepEqual(mixedChecks.reasons, ['协议/指标/确定性检查失败 2 项：d（无详情）；p（无详情）']);
});

test('verdict 精确输出：异常但非 error 状态不追加部分失败提示', () => {
  const timeline = evaluateSceneVerdict(input({
    visualTimeline: { status: 'checked', anomalies: [{ severity: 'low', description: 't' }] } as never,
  }));
  assert.equal(timeline.verdict, 'needs_review');
  assert.deepEqual(timeline.reasons, ['视觉时序异常 1 项：t']);

  const probe = evaluateSceneVerdict(input({
    probeSeries: { status: 'checked', anomalies: [{ severity: 'low', description: 'p' }] } as never,
  }));
  assert.equal(probe.verdict, 'needs_review');
  assert.deepEqual(probe.reasons, ['探针序列异常 1 项：p']);

  const replay = evaluateSceneVerdict(input({
    replayConsistency: { status: 'checked', anomalies: [{ severity: 'low', description: 'r' }] } as never,
  }));
  assert.equal(replay.verdict, 'needs_review');
  assert.deepEqual(replay.reasons, ['重放一致性异常 1 项：r']);

  const scripted = evaluateSceneVerdict(input({
    scriptedCheck: { status: 'checked', anomalies: [{ severity: 'low', description: 's' }] } as never,
  }));
  assert.equal(scripted.verdict, 'needs_review');
  assert.deepEqual(scripted.reasons, ['剧本断言异常 1 项：s']);
});

test('verdict 精确输出：抑制升级候选过滤、缺省详情与多候选分隔', () => {
  const filtered = evaluateSceneVerdict(input({
    visualTimeline: {
      status: 'checked',
      anomalies: [],
      suppression: {
        escalated: 2,
        candidates: [
          { col: 1, row: 2, escalate: true },
          { col: 3, row: 4, escalate: false, detail: '不应出现' },
        ],
      },
    } as never,
  }));
  assert.equal(filtered.verdict, 'needs_review');
  assert.deepEqual(filtered.reasons, [
    '视觉时序抑制升级：2 项被过滤候选的幅度显著高于周边运动/慢变证据，疑似真实缺陷：(1,2) ',
  ]);

  const noCandidates = evaluateSceneVerdict(input({
    visualTimeline: {
      status: 'checked',
      anomalies: [],
      suppression: { escalated: 1 },
    } as never,
  }));
  assert.equal(noCandidates.verdict, 'needs_review');
  assert.deepEqual(noCandidates.reasons, [
    '视觉时序抑制升级：1 项被过滤候选的幅度显著高于周边运动/慢变证据，疑似真实缺陷：',
  ]);

  const twoCandidates = evaluateSceneVerdict(input({
    visualTimeline: {
      status: 'checked',
      anomalies: [],
      suppression: {
        escalated: 2,
        candidates: [
          { col: 1, row: 1, escalate: true, detail: 'a' },
          { col: 2, row: 2, escalate: true, detail: 'b' },
        ],
      },
    } as never,
  }));
  assert.deepEqual(twoCandidates.reasons, [
    '视觉时序抑制升级：2 项被过滤候选的幅度显著高于周边运动/慢变证据，疑似真实缺陷：(1,1) a；(2,2) b',
  ]);
});

test('verdict 精确输出：可选证据为空/正常与各分支结论', () => {
  const clean = evaluateSceneVerdict(input({
    temporal: { status: 'checked', anomalies: [] } as never,
    visualTimeline: { status: 'ok', anomalies: [], suppression: { escalated: 0, candidates: [] } } as never,
    probeSeries: { status: 'ok', anomalies: [] } as never,
    replayConsistency: { status: 'ok', anomalies: [] } as never,
    scriptedCheck: { status: 'ok', anomalies: [] } as never,
    traversals: [],
    critic: { enabled: true, status: 'disabled', issues: [] } as never,
  }));
  assert.deepEqual(clean, { verdict: 'pass', reasons: [] });

  const probeEmpty = evaluateSceneVerdict(input({
    probeSeries: { status: 'error', anomalies: [] } as never,
  }));
  assert.equal(probeEmpty.verdict, 'needs_review');
  assert.deepEqual(probeEmpty.reasons, ['探针序列检查未完成：采样失败']);

  const probeLow = evaluateSceneVerdict(input({
    probeSeries: { status: 'error', anomalies: [{ severity: 'low', description: 'p' }], reason: 'r' } as never,
  }));
  assert.equal(probeLow.verdict, 'needs_review');
  assert.deepEqual(probeLow.reasons, ['探针序列异常 1 项：p', '部分探针路径不可用：r']);

  const replayEmpty = evaluateSceneVerdict(input({
    replayConsistency: { status: 'error', anomalies: [] } as never,
  }));
  assert.equal(replayEmpty.verdict, 'needs_review');
  assert.deepEqual(replayEmpty.reasons, ['重放一致性检查未完成：采样失败']);

  const replayLow = evaluateSceneVerdict(input({
    replayConsistency: { status: 'error', anomalies: [{ severity: 'low', description: 'r' }], reason: 'why' } as never,
  }));
  assert.equal(replayLow.verdict, 'needs_review');
  assert.deepEqual(replayLow.reasons, ['重放一致性异常 1 项：r', '部分重放失败或不可比：why']);

  const scriptedEmpty = evaluateSceneVerdict(input({
    scriptedCheck: { status: 'error', anomalies: [] } as never,
  }));
  assert.equal(scriptedEmpty.verdict, 'needs_review');
  assert.deepEqual(scriptedEmpty.reasons, ['剧本断言检查未完成：采样失败']);

  const scriptedLow = evaluateSceneVerdict(input({
    scriptedCheck: { status: 'error', anomalies: [{ severity: 'low', description: 's' }], reason: 'because' } as never,
  }));
  assert.equal(scriptedLow.verdict, 'needs_review');
  assert.deepEqual(scriptedLow.reasons, ['剧本断言异常 1 项：s', '部分剧本期望无法判定：because']);

  const timelineEmpty = evaluateSceneVerdict(input({
    visualTimeline: { status: 'error', anomalies: [] } as never,
  }));
  assert.equal(timelineEmpty.verdict, 'needs_review');
  assert.deepEqual(timelineEmpty.reasons, ['视觉时序检查未完成：采样失败']);

  const timelineUnknown = evaluateSceneVerdict(input({
    visualTimeline: { status: 'unknown', anomalies: [] } as never,
  }));
  assert.equal(timelineUnknown.verdict, 'needs_review');
  assert.deepEqual(timelineUnknown.reasons, ['视觉时序采样不足，未形成有效结论：采样不足']);

  const temporalEmpty = evaluateSceneVerdict(input({
    temporal: { status: 'checked', anomalies: [] } as never,
  }));
  assert.deepEqual(temporalEmpty, { verdict: 'pass', reasons: [] });

  const temporalError = evaluateSceneVerdict(input({
    temporal: { status: 'error', anomalies: [] } as never,
  }));
  assert.equal(temporalError.verdict, 'needs_review');
  assert.deepEqual(temporalError.reasons, ['帧间检查未完成：分析失败']);
});

test('verdict 精确输出：游历、基线与差异分支结论', () => {
  const traversalMixedDims = evaluateSceneVerdict(input({
    traversals: [
      { dimension: '2d', status: 'checked', findings: [{ severity: 'low', description: 'a' }] },
      { dimension: '3d', status: 'checked', findings: [{ severity: 'low', description: 'b' }] },
    ] as never,
  }));
  assert.equal(traversalMixedDims.verdict, 'needs_review');
  assert.deepEqual(traversalMixedDims.reasons, ['2D 游历发现 2 个问题：a；b']);

  const traversalIncompleteWithFindings = evaluateSceneVerdict(input({
    traversals: [
      { dimension: '3d', status: 'failed', findings: [{ severity: 'low', description: 'a' }] },
      { dimension: '3d', status: 'failed', findings: [], reason: 'missing' },
    ] as never,
  }));
  assert.equal(traversalIncompleteWithFindings.verdict, 'needs_review');
  assert.deepEqual(traversalIncompleteWithFindings.reasons, [
    '3D 游历发现 1 个问题：a',
    '3D 游历未完成：missing',
  ]);

  const candidate = evaluateSceneVerdict(input({ baseline: { status: 'candidate' } as never }));
  assert.equal(candidate.verdict, 'needs_review');
  assert.deepEqual(candidate.reasons, ['首次运行已生成候选基线，等待人工批准']);

  const mismatch = evaluateSceneVerdict(input({ baseline: { status: 'mismatch' } as never }));
  assert.equal(mismatch.verdict, 'needs_review');
  assert.deepEqual(mismatch.reasons, ['基线信息不一致']);

  const missing = evaluateSceneVerdict(input({ baseline: { status: 'missing' } as never }));
  assert.equal(missing.verdict, 'needs_review');
  assert.deepEqual(missing.reasons, ['缺少基线']);

  const drift = evaluateSceneVerdict(input({
    baseline: { status: 'not_applicable', drift: { status: 'alert', consecutive: 2, ratios: [0.005] } } as never,
  }));
  assert.equal(drift.verdict, 'needs_review');
  assert.deepEqual(drift.reasons, ['基线漂移告警：最近连续 2 次差异接近阈值（0.500%），建议治理基线']);

  const noScreenshot = evaluateSceneVerdict(input({
    diff: { status: 'no_screenshot', threshold: 0.001 } as never,
  }));
  assert.equal(noScreenshot.verdict, 'needs_review');
  assert.deepEqual(noScreenshot.reasons, ['本场景没有截图，无法进行基线比对']);

  const noBaselineCandidate = evaluateSceneVerdict(input({
    baseline: { status: 'candidate' } as never,
    diff: { status: 'no_baseline', threshold: 0.001 } as never,
  }));
  assert.equal(noBaselineCandidate.verdict, 'needs_review');
  assert.deepEqual(noBaselineCandidate.reasons, ['首次运行已生成候选基线，等待人工批准']);

  const noBaseline = evaluateSceneVerdict(input({
    diff: { status: 'no_baseline', threshold: 0.001 } as never,
  }));
  assert.equal(noBaseline.verdict, 'needs_review');
  assert.deepEqual(noBaseline.reasons, ['没有可用基线，无法比对']);

  const sizeMismatch = evaluateSceneVerdict(input({
    diff: { status: 'size_mismatch', threshold: 0.001 } as never,
  }));
  assert.equal(sizeMismatch.verdict, 'needs_review');
  assert.deepEqual(sizeMismatch.reasons, ['像素比对失败']);

  const diffError = evaluateSceneVerdict(input({
    diff: { status: 'error', threshold: 0.001, message: '读图失败' } as never,
  }));
  assert.equal(diffError.verdict, 'needs_review');
  assert.deepEqual(diffError.reasons, ['读图失败']);

  const equalThreshold = evaluateSceneVerdict(input({
    diff: { status: 'compared', threshold: 0.005, ratio: 0.005 } as never,
  }));
  assert.deepEqual(equalThreshold, { verdict: 'pass', reasons: [] });

  const disabledCritic = evaluateSceneVerdict(input({
    critic: {
      enabled: true,
      status: 'disabled',
      conflict: true,
      layoutScore: 1,
      aestheticScore: 1,
      issues: [{ severity: 'high', description: '不应生效' }],
    } as never,
  }));
  assert.deepEqual(disabledCritic, { verdict: 'pass', reasons: [] });

  const aestheticBoundary = evaluateSceneVerdict(input({
    critic: { enabled: true, status: 'ok', aestheticScore: 3, issues: [] } as never,
  }));
  assert.deepEqual(aestheticBoundary, { verdict: 'pass', reasons: [] });
});

test('verdict 精确输出：游历样本截断、基线与差异消息', () => {
  const traversal = evaluateSceneVerdict(input({
    traversals: [{
      dimension: '2d',
      status: 'failed',
      findings: [
        { severity: 'low', description: 'f1' },
        { severity: 'low', description: 'f2' },
        { severity: 'low', description: 'f3' },
        { severity: 'high', description: 'f4' },
      ],
    }] as never,
  }));
  assert.equal(traversal.verdict, 'blocked');
  assert.deepEqual(traversal.reasons, ['2D 游历发现 4 个问题（高严重度 1 个）：f1；f2；f3']);

  const incomplete = evaluateSceneVerdict(input({
    traversals: [
      { dimension: '3d', status: 'failed', findings: [], reason: 'r1' },
      { dimension: '3d', status: 'failed', findings: [], summary: 's2' },
    ] as never,
  }));
  assert.deepEqual(incomplete.reasons, ['3D 游历未完成：r1；s2']);

  const candidate = evaluateSceneVerdict(input({
    baseline: { status: 'candidate', message: '自定义候选' } as never,
  }));
  assert.deepEqual(candidate.reasons, ['自定义候选']);

  const drift = evaluateSceneVerdict(input({
    baseline: {
      status: 'not_applicable',
      drift: { status: 'alert', consecutive: 3, ratios: [0.01, 0.025] },
    } as never,
  }));
  assert.deepEqual(drift.reasons, ['基线漂移告警：最近连续 3 次差异接近阈值（1.000%、2.500%），建议治理基线']);

  const diff = evaluateSceneVerdict(input({
    diff: { status: 'compared', threshold: 0.005, ratio: 0.015 } as never,
  }));
  assert.deepEqual(diff.reasons, ['像素差异 1.500% 超过阈值 0.500%']);
});
