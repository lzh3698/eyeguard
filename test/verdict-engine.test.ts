import test from 'node:test';
import assert from 'node:assert/strict';

import { combineVerdicts, evaluateSceneVerdict, type SceneVerdictInput } from '../src/verdict/engine.js';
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

test('verdict：无问题时通过，combineVerdicts 取最差结论', () => {
  assert.deepEqual(evaluateSceneVerdict(input()), { verdict: 'pass', reasons: [] });
  assert.equal(combineVerdicts([], []), 'pass');
  assert.equal(combineVerdicts(['pass', 'needs_review'], []), 'needs_review');
  assert.equal(combineVerdicts(['pass', 'blocked'], []), 'blocked');
  assert.equal(combineVerdicts(['needs_review'], ['致命']), 'blocked');
});

test('verdict：场景异常与未编译检查', () => {
  const failed = evaluateSceneVerdict(input({ error: '浏览器崩溃' }));
  assert.equal(failed.verdict, 'blocked');
  assert.match(failed.reasons[0]!, /场景执行失败/);

  const strict = evaluateSceneVerdict(input({
    checks: [check({ status: 'uncompiled', description: '缺表达式' })],
  }));
  assert.equal(strict.verdict, 'blocked');
  assert.match(strict.reasons[0]!, /无法编译/);

  const relaxed = evaluateSceneVerdict(input({
    gate: { allowUnknown: true, requireAllChecksCompiled: false } as never,
    checks: [check({ status: 'uncompiled' })],
  }));
  assert.equal(relaxed.verdict, 'needs_review');
});

test('verdict：确定性 / 协议 / 指标 / 探针失败标签', () => {
  const deterministic = evaluateSceneVerdict(input({
    checks: [check({ type: 'deterministic', status: 'fail', detail: 'false' })],
  }));
  assert.equal(deterministic.verdict, 'blocked');
  assert.deepEqual(deterministic.reasons, ['确定性检查失败 1 项：示例检查（false）']);

  const protocol = evaluateSceneVerdict(input({
    checks: [check({ type: 'protocol', status: 'fail' })],
  }));
  assert.match(protocol.reasons[0]!, /协议\/指标\/确定性检查失败/);

  const probe = evaluateSceneVerdict(input({
    checks: [check({ type: 'probe', status: 'fail' })],
  }));
  assert.match(probe.reasons[0]!, /确定性\/探针检查失败/);

  const metric = evaluateSceneVerdict(input({
    checks: [check({ type: 'metric', status: 'fail' })],
  }));
  assert.match(metric.reasons[0]!, /协议\/指标\/确定性检查失败/);
});

test('verdict：视觉失败按严重度区分', () => {
  const medium = evaluateSceneVerdict(input({
    checks: [check({ type: 'vision', status: 'fail', severity: 'medium', detail: '偏移' })],
  }));
  assert.equal(medium.verdict, 'needs_review');
  assert.match(medium.reasons[0]!, /视觉检查失败 1 项/);

  const high = evaluateSceneVerdict(input({
    checks: [check({ type: 'vision', status: 'fail', severity: 'high' })],
  }));
  assert.equal(high.verdict, 'blocked');
  assert.match(high.reasons[0]!, /含高严重度缺陷/);
});

test('verdict：控制台与网络失败开关', () => {
  const consoleIssue = { text: 'boom' } as never;
  const enabled = evaluateSceneVerdict(input({
    capture: { consoleErrors: [consoleIssue], pageErrors: [consoleIssue], networkFailures: [] } as never,
  }));
  assert.equal(enabled.verdict, 'blocked');
  assert.match(enabled.reasons[0]!, /控制台错误/);

  const disabled = evaluateSceneVerdict(input({
    consoleErrorsEnabled: false,
    capture: { consoleErrors: [consoleIssue], pageErrors: [], networkFailures: [] } as never,
  }));
  assert.equal(disabled.verdict, 'pass');

  const network = evaluateSceneVerdict(input({
    capture: { consoleErrors: [], pageErrors: [], networkFailures: [consoleIssue] } as never,
  }));
  assert.equal(network.verdict, 'blocked');
  assert.match(network.reasons[0]!, /网络失败/);

  const networkIgnored = evaluateSceneVerdict(input({
    networkFailuresEnabled: false,
    capture: { consoleErrors: [], pageErrors: [], networkFailures: [consoleIssue] } as never,
  }));
  assert.equal(networkIgnored.verdict, 'pass');
});

test('verdict：视觉 unknown 与 allow_unknown', () => {
  const evaluated = evaluateSceneVerdict(input({
    checks: [check({ type: 'vision', status: 'unknown', evaluated: true, detail: '冲突' })],
    vision: { votes: [{ conflict: true }] } as never,
  }));
  assert.equal(evaluated.verdict, 'needs_review');
  assert.match(evaluated.reasons[0]!, /模型冲突/);

  const blocked = evaluateSceneVerdict(input({
    checks: [check({ type: 'vision', status: 'unknown', evaluated: false })],
  }));
  assert.equal(blocked.verdict, 'blocked');
  assert.match(blocked.reasons[0]!, /allow_unknown=false/);

  const relaxed = evaluateSceneVerdict(input({
    gate: { allowUnknown: true, requireAllChecksCompiled: true } as never,
    checks: [check({ type: 'vision', status: 'unknown', evaluated: false })],
  }));
  assert.equal(relaxed.verdict, 'needs_review');
  assert.match(relaxed.reasons[0]!, /allow_unknown=true/);
});

test('verdict：非视觉 unknown 与 allow_unknown', () => {
  const blocked = evaluateSceneVerdict(input({
    checks: [check({ status: 'unknown' })],
  }));
  assert.equal(blocked.verdict, 'blocked');
  assert.match(blocked.reasons[0]!, /unknown 检查项且 gate.allow_unknown=false/);

  const relaxed = evaluateSceneVerdict(input({
    gate: { allowUnknown: true, requireAllChecksCompiled: true } as never,
    checks: [check({ status: 'unknown' })],
  }));
  assert.equal(relaxed.verdict, 'needs_review');
  assert.match(relaxed.reasons[0]!, /存在 1 个 unknown 检查项$/);
});

test('verdict：Critic 未完成、冲突、严重问题与低分', () => {
  const error = evaluateSceneVerdict(input({
    critic: { enabled: true, status: 'error', reason: '模型异常', issues: [] } as never,
  }));
  assert.equal(error.verdict, 'needs_review');
  assert.match(error.reasons[0]!, /界面评审未完成/);

  const noShot = evaluateSceneVerdict(input({
    critic: { enabled: true, status: 'no_screenshot', issues: [] } as never,
  }));
  assert.match(noShot.reasons[0]!, /没有截图证据/);

  const rulesOnly = evaluateSceneVerdict(input({
    critic: { enabled: true, status: 'rules_only', issues: [] } as never,
  }));
  assert.match(rulesOnly.reasons[0]!, /仅完成规则层/);

  const conflict = evaluateSceneVerdict(input({
    critic: { enabled: true, status: 'checked', conflict: true, scoreGap: 2, layoutScore: 4, aestheticScore: 2, issues: [] } as never,
  }));
  assert.equal(conflict.verdict, 'needs_review');
  assert.match(conflict.reasons.join('；'), /评分分歧/);

  const issues = evaluateSceneVerdict(input({
    critic: {
      enabled: true,
      status: 'checked',
      layoutScore: 4,
      aestheticScore: 4,
      issues: [
        { severity: 'high', description: '按钮溢出' },
        { severity: 'low', description: '间距' },
      ],
    } as never,
  }));
  assert.equal(issues.verdict, 'needs_review');
  assert.match(issues.reasons[0]!, /中高严重度问题/);

  const low = evaluateSceneVerdict(input({
    critic: { enabled: true, status: 'checked', layoutScore: 2, aestheticScore: 4, issues: [] } as never,
  }));
  assert.match(low.reasons[0]!, /低于 3 分/);

  const disabled = evaluateSceneVerdict(input({
    critic: { enabled: false, status: 'disabled', issues: [] } as never,
  }));
  assert.equal(disabled.verdict, 'pass');
});

test('verdict：录屏与帧间异常', () => {
  const recording = evaluateSceneVerdict(input({
    recording: { status: 'error', reason: '磁盘满' } as never,
  }));
  assert.equal(recording.verdict, 'needs_review');
  assert.match(recording.reasons[0]!, /录屏证据不可用/);

  const temporalError = evaluateSceneVerdict(input({
    temporal: { status: 'error', samples: [], frames: 0, anomalies: [], summary: '', reason: '解码失败' } as never,
  }));
  assert.match(temporalError.reasons[0]!, /帧间检查未完成/);

  const temporalAnomaly = evaluateSceneVerdict(input({
    temporal: {
      status: 'checked',
      samples: [],
      frames: 2,
      anomalies: [{ kind: 'flash_white', severity: 'high', description: '闪白', frameIndex: 2 }],
      summary: '',
    } as never,
  }));
  assert.equal(temporalAnomaly.verdict, 'needs_review');
  assert.match(temporalAnomaly.reasons[0]!, /高严重度 1 项/);
});

test('verdict：视觉时序 unknown、错误、异常与抑制升级', () => {
  const unknown = evaluateSceneVerdict(input({
    visualTimeline: { status: 'unknown', anomalies: [], summary: '', reason: '帧数不足' } as never,
  }));
  assert.match(unknown.reasons[0]!, /采样不足/);

  const error = evaluateSceneVerdict(input({
    visualTimeline: { status: 'error', anomalies: [], summary: '', reason: '采样失败' } as never,
  }));
  assert.match(error.reasons[0]!, /视觉时序检查未完成/);

  const partial = evaluateSceneVerdict(input({
    visualTimeline: {
      status: 'error',
      anomalies: [{ kind: 'flicker', severity: 'high', description: '闪烁', frameIndex: 1 }],
      summary: '',
      reason: '部分失败',
    } as never,
  }));
  assert.equal(partial.verdict, 'needs_review');
  assert.ok(partial.reasons.some((reason) => reason.includes('部分时序采样失败')));

  const escalated = evaluateSceneVerdict(input({
    visualTimeline: {
      status: 'checked',
      anomalies: [],
      summary: '',
      suppression: {
        escalated: 1,
        candidates: [{ col: 1, row: 2, escalate: true, detail: '幅度高' }],
      },
    } as never,
  }));
  assert.match(escalated.reasons[0]!, /抑制升级/);
});

test('verdict：探针序列、重放一致性与剧本断言', () => {
  const probeError = evaluateSceneVerdict(input({
    probeSeries: { status: 'error', anomalies: [], reason: '路径不可用' } as never,
  }));
  assert.match(probeError.reasons[0]!, /探针序列检查未完成/);

  const probePartial = evaluateSceneVerdict(input({
    probeSeries: {
      status: 'error',
      anomalies: [{ severity: 'medium', description: '探针跳变' }],
      reason: '部分路径失败',
    } as never,
  }));
  assert.ok(probePartial.reasons.some((reason) => reason.includes('部分探针路径不可用')));

  const replayError = evaluateSceneVerdict(input({
    replayConsistency: { status: 'error', anomalies: [], reason: '重放失败' } as never,
  }));
  assert.match(replayError.reasons[0]!, /重放一致性检查未完成/);

  const replayAnomaly = evaluateSceneVerdict(input({
    replayConsistency: {
      status: 'error',
      anomalies: [{ severity: 'high', description: '帧差异' }],
      reason: '第二次失败',
    } as never,
  }));
  assert.ok(replayAnomaly.reasons.some((reason) => reason.includes('部分重放失败或不可比')));

  const scriptedError = evaluateSceneVerdict(input({
    scriptedCheck: { status: 'error', anomalies: [], reason: '采样失败' } as never,
  }));
  assert.match(scriptedError.reasons[0]!, /剧本断言检查未完成/);

  const scriptedAnomaly = evaluateSceneVerdict(input({
    scriptedCheck: {
      status: 'error',
      anomalies: [{ severity: 'low', description: '颜色不符' }],
      reason: '部分期望无法判定',
    } as never,
  }));
  assert.ok(scriptedAnomaly.reasons.some((reason) => reason.includes('部分剧本期望无法判定')));
});

test('verdict：2D/3D 游历发现与未完成', () => {
  const high = evaluateSceneVerdict(input({
    traversals: [{
      dimension: '3d',
      status: 'checked',
      summary: 'ok',
      findings: [{ severity: 'high', description: '穿模' }],
    }] as never,
  }));
  assert.equal(high.verdict, 'blocked');
  assert.match(high.reasons[0]!, /3D 游历发现 1 个问题/);

  const medium = evaluateSceneVerdict(input({
    traversals: [{
      dimension: '2d',
      status: 'checked',
      summary: 'ok',
      findings: [{ severity: 'medium', description: '越界' }],
    }] as never,
  }));
  assert.equal(medium.verdict, 'needs_review');

  const incomplete = evaluateSceneVerdict(input({
    traversals: [{
      dimension: '2d',
      status: 'failed',
      summary: '未完成',
      reason: '点击失败',
      findings: [],
    }] as never,
  }));
  assert.equal(incomplete.verdict, 'needs_review');
  assert.match(incomplete.reasons[0]!, /2D 游历未完成/);
});

test('verdict：基线状态', () => {
  const candidate = evaluateSceneVerdict(input({ baseline: { status: 'candidate', message: '候选基线' } as never }));
  assert.match(candidate.reasons[0]!, /候选基线/);

  const mismatch = evaluateSceneVerdict(input({ baseline: { status: 'mismatch', message: '基线元数据不一致' } as never }));
  assert.match(mismatch.reasons[0]!, /基线元数据不一致/);

  const missing = evaluateSceneVerdict(input({ baseline: { status: 'missing', message: '缺少基线' } as never }));
  assert.match(missing.reasons[0]!, /缺少基线/);

  const notApplicable = evaluateSceneVerdict(input({ baseline: { status: 'not_applicable' } as never }));
  assert.equal(notApplicable.verdict, 'pass');

  const watch = evaluateSceneVerdict(input({
    baseline: {
      status: 'approved',
      drift: { status: 'watch', consecutive: 1, alertRuns: 3, ratios: [0.04], threshold: 0.05 },
    } as never,
  }));
  assert.equal(watch.verdict, 'pass');

  const alert = evaluateSceneVerdict(input({
    baseline: {
      status: 'approved',
      drift: { status: 'alert', consecutive: 3, alertRuns: 3, ratios: [0.04, 0.04, 0.04], threshold: 0.05 },
    } as never,
  }));
  assert.equal(alert.verdict, 'needs_review');
  assert.match(alert.reasons.join('\n'), /基线漂移告警/);
});

test('verdict：差异状态', () => {
  const noShot = evaluateSceneVerdict(input({ diff: { status: 'no_screenshot', threshold: 0.001 } as never }));
  assert.match(noShot.reasons[0]!, /没有截图/);

  const noBaseline = evaluateSceneVerdict(input({ diff: { status: 'no_baseline', threshold: 0.001 } as never }));
  assert.match(noBaseline.reasons[0]!, /没有可用基线/);

  const candidate = evaluateSceneVerdict(input({
    baseline: { status: 'candidate' } as never,
    diff: { status: 'no_baseline', threshold: 0.001 } as never,
  }));
  assert.equal(candidate.verdict, 'needs_review');

  const size = evaluateSceneVerdict(input({
    diff: { status: 'size_mismatch', threshold: 0.001, message: '尺寸不同' } as never,
  }));
  assert.match(size.reasons[0]!, /尺寸不同/);

  const compared = evaluateSceneVerdict(input({
    diff: { status: 'compared', threshold: 0.01, ratio: 0.5 } as never,
  }));
  assert.equal(compared.verdict, 'needs_review');
  assert.match(compared.reasons[0]!, /超过阈值/);

  const within = evaluateSceneVerdict(input({
    diff: { status: 'compared', threshold: 0.5, ratio: 0.5 } as never,
  }));
  assert.equal(within.verdict, 'pass');
});
