import test from 'node:test';
import assert from 'node:assert/strict';

import { evaluateSceneVerdict, type SceneVerdictInput } from '../src/verdict/engine.js';

function input(overrides: Partial<SceneVerdictInput> = {}): SceneVerdictInput {
  return {
    checks: [],
    capture: { consoleErrors: [], pageErrors: [], networkFailures: [], warnings: [] } as never,
    diff: { status: 'not_applicable', threshold: 0.001 } as never,
    baseline: { status: 'not_applicable' } as never,
    gate: { allowUnknown: false, requireAllChecksCompiled: true } as never,
    consoleErrorsEnabled: true,
    networkFailuresEnabled: true,
    ...overrides,
  };
}

test('verdict 边界：视觉 unknown 的冲突计数与缺省详情', () => {
  const noVotes = evaluateSceneVerdict(input({
    checks: [{ type: 'vision', status: 'unknown', evaluated: true } as never],
  }));
  assert.match(noVotes.reasons[0]!, /1 项 unknown；无详情/);
  assert.doesNotMatch(noVotes.reasons[0]!, /模型冲突/);

  const conflict = evaluateSceneVerdict(input({
    checks: [{ type: 'vision', status: 'unknown', evaluated: true } as never],
    vision: { votes: [{ conflict: true }, { conflict: true }] } as never,
  }));
  assert.match(conflict.reasons[0]!, /其中 2 项模型冲突/);
  assert.match(conflict.reasons[0]!, /无详情/);
});

test('verdict 边界：Critic 缺省原因/分数/严重度组合', () => {
  const error = evaluateSceneVerdict(input({
    critic: { enabled: true, status: 'error', issues: [] } as never,
  }));
  assert.match(error.reasons[0]!, /界面评审未完成：error/);

  const conflict = evaluateSceneVerdict(input({
    critic: { enabled: true, status: 'ok', conflict: true, issues: [] } as never,
  }));
  assert.match(conflict.reasons[0]!, /评分分歧 \? 分（布局 - \/ 美观 -）/);

  const low = evaluateSceneVerdict(input({
    critic: { enabled: true, status: 'ok', aestheticScore: 2, issues: [] } as never,
  }));
  assert.match(low.reasons[0]!, /布局 - \/ 美观 2/);

  const lowLayout = evaluateSceneVerdict(input({
    critic: { enabled: true, status: 'ok', layoutScore: 2, issues: [] } as never,
  }));
  assert.match(lowLayout.reasons[0]!, /布局 2 \/ 美观 -/);

  const issues = evaluateSceneVerdict(input({
    critic: {
      enabled: true,
      status: 'ok',
      issues: [
        { severity: 'high', description: '溢出' },
        { severity: 'medium', description: '对齐' },
        { severity: 'low', description: '忽略' },
      ],
    } as never,
  }));
  assert.match(issues.reasons[0]!, /2 个中高严重度问题：溢出；对齐/);
});

test('verdict 边界：录屏/帧间/视觉时序/探针/重放/剧本的缺省原因', () => {
  const recording = evaluateSceneVerdict(input({
    recording: { status: 'error' } as never,
  }));
  assert.match(recording.reasons[0]!, /未知原因/);

  const temporal = evaluateSceneVerdict(input({
    temporal: { status: 'error', anomalies: [] } as never,
  }));
  assert.match(temporal.reasons[0]!, /分析失败/);

  const temporalLow = evaluateSceneVerdict(input({
    temporal: { status: 'checked', anomalies: [{ severity: 'low', description: '轻微' }] } as never,
  }));
  assert.match(temporalLow.reasons[0]!, /帧间异常 1 项：轻微/);
  assert.doesNotMatch(temporalLow.reasons[0]!, /高严重度/);

  const timelineUnknown = evaluateSceneVerdict(input({
    visualTimeline: { status: 'unknown', anomalies: [] } as never,
  }));
  assert.match(timelineUnknown.reasons[0]!, /采样不足/);

  const timelinePartial = evaluateSceneVerdict(input({
    visualTimeline: {
      status: 'error',
      anomalies: [{ severity: 'low', description: '轻微闪烁' }],
    } as never,
  }));
  assert.match(timelinePartial.reasons[0]!, /视觉时序异常 1 项：轻微闪烁/);
  assert.ok(timelinePartial.reasons.some((reason) => reason.includes('部分时序采样失败：未知原因')));

  const escalated = evaluateSceneVerdict(input({
    visualTimeline: {
      status: 'checked',
      anomalies: [],
      suppression: { escalated: 1, candidates: [{ col: 1, row: 2, escalate: true }] },
    } as never,
  }));
  assert.match(escalated.reasons[0]!, /\(1,2\)/);

  const escalatedNoCandidates = evaluateSceneVerdict(input({
    visualTimeline: { status: 'checked', anomalies: [], suppression: { escalated: 1 } } as never,
  }));
  assert.match(escalatedNoCandidates.reasons[0]!, /抑制升级/);

  const timelineError = evaluateSceneVerdict(input({
    visualTimeline: { status: 'error', anomalies: [] } as never,
  }));
  assert.match(timelineError.reasons[0]!, /采样失败/);

  const probe = evaluateSceneVerdict(input({
    probeSeries: { status: 'error', anomalies: [] } as never,
  }));
  assert.match(probe.reasons[0]!, /采样失败/);

  const probePartial = evaluateSceneVerdict(input({
    probeSeries: { status: 'error', anomalies: [{ severity: 'low', description: '低差异' }] } as never,
  }));
  assert.match(probePartial.reasons[0]!, /探针序列异常 1 项：低差异/);
  assert.ok(probePartial.reasons.some((reason) => reason.includes('部分探针路径不可用：未知原因')));

  const probeHigh = evaluateSceneVerdict(input({
    probeSeries: { status: 'error', anomalies: [{ severity: 'high', description: '高差异' }] } as never,
  }));
  assert.match(probeHigh.reasons[0]!, /高严重度 1 项/);

  const replay = evaluateSceneVerdict(input({
    replayConsistency: {
      status: 'error',
      anomalies: [{ severity: 'low', description: '低差异' }],
    } as never,
  }));
  assert.match(replay.reasons[0]!, /重放一致性异常 1 项：低差异/);
  assert.ok(replay.reasons.some((reason) => reason.includes('部分重放失败或不可比：未知原因')));

  const replayError = evaluateSceneVerdict(input({
    replayConsistency: { status: 'error', anomalies: [] } as never,
  }));
  assert.match(replayError.reasons[0]!, /采样失败/);

  const scripted = evaluateSceneVerdict(input({
    scriptedCheck: {
      status: 'error',
      anomalies: [{ severity: 'high', description: '高差异' }],
    } as never,
  }));
  assert.match(scripted.reasons[0]!, /剧本断言异常 1 项（高严重度 1 项）：高差异/);
  assert.ok(scripted.reasons.some((reason) => reason.includes('部分剧本期望无法判定：未知原因')));

  const scriptedError = evaluateSceneVerdict(input({
    scriptedCheck: { status: 'error', anomalies: [] } as never,
  }));
  assert.match(scriptedError.reasons[0]!, /采样失败/);
});

test('verdict 边界：游历未完成缺省原因、基线与差异缺省消息', () => {
  const traversal = evaluateSceneVerdict(input({
    traversals: [{ dimension: '3d', status: 'failed', findings: [] }] as never,
  }));
  assert.match(traversal.reasons[0]!, /3D 游历未完成/);

  // 已完成且无发现的游历不得被误判为「未完成」（防 status === 'failed' 变异为恒真）
  const completedNoFindings = evaluateSceneVerdict(input({
    traversals: [{ dimension: '3d', status: 'completed', findings: [] }] as never,
  }));
  assert.deepEqual(completedNoFindings.reasons, []);
  assert.equal(completedNoFindings.verdict, 'pass');

  const baselineMismatch = evaluateSceneVerdict(input({
    baseline: { status: 'mismatch' } as never,
    diff: { status: 'not_applicable', threshold: 0.001 } as never,
  }));
  assert.ok(baselineMismatch.reasons.includes('基线信息不一致'));

  const baselineMissing = evaluateSceneVerdict(input({
    baseline: { status: 'missing' } as never,
    diff: { status: 'not_applicable', threshold: 0.001 } as never,
  }));
  assert.ok(baselineMissing.reasons.includes('缺少基线'));

  const diffError = evaluateSceneVerdict(input({
    diff: { status: 'error', threshold: 0.001 } as never,
  }));
  assert.ok(diffError.reasons.includes('像素比对失败'));

  const diffNoRatio = evaluateSceneVerdict(input({
    diff: { status: 'compared', threshold: 0.001 } as never,
  }));
  assert.deepEqual(diffNoRatio.reasons, []);
  assert.equal(diffNoRatio.verdict, 'pass');
});
