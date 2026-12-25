import test from 'node:test';
import assert from 'node:assert/strict';

import {
  DOMAIN_ORACLES_BOUNDARY,
  buildDesktopOracle,
  buildEmbeddedOracle,
  buildProbeOracle,
  desktopControlState,
  desktopFocusTargets,
  desktopInputSequence,
  desktopResourcesPresent,
  desktopWindowLifecycle,
  embeddedProtocolSequence,
  embeddedRecoveryInvariant,
  embeddedTimingInvariant,
  gameProbeEvidence,
  navigationReachability,
} from '../src/oracles/domain.js';
import { GAME_ORACLES_BOUNDARY, GAME_ORACLES_SOURCE } from '../src/assertions/game-oracles.js';
import type {
  DesktopControlInfo,
  DesktopLogInfo,
  DesktopProcessInfo,
  DesktopWindowInfo,
  EmbeddedFrameRecord,
  EmbeddedHilRecord,
} from '../src/types.js';

function windowInfo(overrides: Partial<DesktopWindowInfo> = {}): DesktopWindowInfo {
  return {
    title: '火眼桌面验收演示',
    bounds: { x: 80, y: 60, width: 640, height: 420 },
    enabled: true,
    offscreen: false,
    ...overrides,
  } as DesktopWindowInfo;
}

function processInfo(overrides: Partial<DesktopProcessInfo> = {}): DesktopProcessInfo {
  return { name: 'powershell', pid: 1234, responding: true, alive: true, ...overrides } as DesktopProcessInfo;
}

function control(name: string, overrides: Partial<DesktopControlInfo> = {}): DesktopControlInfo {
  return {
    name,
    type: 'Button',
    bounds: { x: 10, y: 10, width: 120, height: 36 },
    enabled: true,
    offscreen: false,
    patterns: ['Invoke'],
    ...overrides,
  } as DesktopControlInfo;
}

function frame(name: string, overrides: Partial<EmbeddedFrameRecord> = {}): EmbeddedFrameRecord {
  return {
    name,
    sent: JSON.stringify({ cmd: name }),
    response: JSON.stringify({ ok: true }),
    status: 'ok',
    rttMs: 20,
    ...overrides,
  } as EmbeddedFrameRecord;
}

function hil(name: string, overrides: Partial<EmbeddedHilRecord> = {}): EmbeddedHilRecord {
  return { name, action: name, status: 'ok', durationMs: 20, ...overrides } as EmbeddedHilRecord;
}

function log(text: string): DesktopLogInfo {
  return { path: 'device.log', exists: true, text } as DesktopLogInfo;
}

test('E-104 桌面预言机：控件状态、输入序列、焦点目标、窗口生命周期与资源证据', () => {
  const controls = [
    control('nameBox', { type: 'Edit', value: 'E104 输入序列' }),
    control('saveButton'),
  ];
  assert.equal(desktopControlState(controls, 'saveButton', { enabled: true, offscreen: false }).ok, true);
  assert.equal(desktopControlState(controls, 'nameBox', { valueIncludes: 'E104' }).ok, true);
  assert.equal(desktopControlState(controls, 'nameBox', { value: 'exact' }).ok, false);
  assert.equal(desktopControlState(controls, 'saveButton', { enabled: false }).issues[0]?.includes('期望 false'), true);
  assert.equal(desktopControlState(controls, 'saveButton', { offscreen: true }).ok, false);
  assert.equal(desktopControlState([control('saveButton', { offscreen: true })], 'saveButton').ok, false);
  assert.equal(desktopControlState([], 'missingButton').ok, false);
  assert.match(desktopControlState([], 'missingButton').issues[0] ?? '', /控件不存在/);

  const actions = [
    { action: 'fill 控件 nameBox（uia）', ok: true, index: 1, durationMs: 5 },
    { action: 'click 控件 saveButton（uia）', ok: true, index: 2, durationMs: 5 },
    { action: 'screenshot saved', ok: true, index: 3, durationMs: 5 },
  ];
  assert.equal(desktopInputSequence(actions, ['fill 控件 nameBox', 'click 控件 saveButton']).ok, true);
  const wrongOrder = desktopInputSequence(actions, ['click 控件 saveButton', 'fill 控件 nameBox']);
  assert.equal(wrongOrder.ok, false);
  assert.match(wrongOrder.issues[0] ?? '', /缺少或顺序不符/);
  const failedAction = desktopInputSequence([{ action: 'fill 控件 nameBox', ok: false, error: '权限不足' }], ['fill 控件 nameBox']);
  assert.equal(failedAction.ok, false);
  assert.match(failedAction.issues[0] ?? '', /未成功/);
  assert.equal(desktopInputSequence(actions, []).ok, false);

  assert.equal(desktopFocusTargets(controls, ['nameBox', 'saveButton']).ok, true);
  const focusFail = desktopFocusTargets([control('nameBox', { enabled: false }), control('saveButton', { offscreen: true })], ['nameBox', 'saveButton', 'missing']);
  assert.equal(focusFail.ok, false);
  assert.equal(focusFail.issues.length, 3);
  assert.equal(desktopFocusTargets(controls, []).ok, false);

  assert.equal(desktopWindowLifecycle(windowInfo(), processInfo(), { minWidth: 600, minHeight: 400, titleIncludes: '演示' }).ok, true);
  const lifecycleIssues = desktopWindowLifecycle(
    windowInfo({ title: '', bounds: { x: 0, y: 0, width: 0, height: 10 }, offscreen: true }),
    processInfo({ alive: false, pid: 0, responding: false }),
    { minWidth: 100, minHeight: 100, maxWidth: 50, maxHeight: 5, titleIncludes: '标题' },
  );
  assert.equal(lifecycleIssues.ok, false);
  assert.ok(lifecycleIssues.issues.length >= 7);
  assert.ok(desktopWindowLifecycle(windowInfo({ bounds: { x: 0, y: 0, width: 100, height: 100 } }), processInfo(), { maxWidth: 50, maxHeight: 50 }).issues.some((issue) => issue.includes('> 上限')));

  assert.equal(desktopResourcesPresent((file) => file === 'app.ps1', ['app.ps1']).ok, true);
  const resourceFail = desktopResourcesPresent((file) => {
    if (file === 'boom') throw new Error('EACCES');
    return false;
  }, ['missing.log', 'boom']);
  assert.equal(resourceFail.ok, false);
  assert.ok(resourceFail.issues.some((issue) => issue.includes('资源检查失败')));
  assert.equal(desktopResourcesPresent(() => true, []).ok, false);

  const oracle = buildDesktopOracle({
    window: windowInfo(),
    process: processInfo(),
    controls,
    logs: [log('ok')],
    actions,
    fileExists: () => true,
  });
  const api = oracle as Record<string, (...args: unknown[]) => { ok: boolean }>;
  assert.equal(api.windowLifecycle!({ minWidth: 500 }).ok, true);
  assert.equal(api.controlState!('saveButton').ok, true);
  assert.equal(api.inputSequence!(['fill 控件 nameBox']).ok, true);
  assert.equal(api.focusTargets!(['saveButton']).ok, true);
  assert.equal(api.resourcesPresent!(['app.ps1']).ok, true);
});

test('E-104 嵌入式预言机：协议帧序列、设备时序、HIL 掉电/回滚恢复与证据缺失失败闭合', () => {
  const frames = [
    frame('before', { sent: '{"cmd":"version"}', response: '{"version":"1.0.0"}' }),
    frame('slow-probe'),
    frame('after-power', { response: '{"ok":true,"temp":23.5}' }),
    frame('after-rollback', { response: '{"version":"0.9.0"}' }),
  ];
  assert.equal(embeddedProtocolSequence(frames, [
    { name: 'before', requestIncludes: 'version', responseIncludes: '1.0.0' },
    { name: 'slow-probe' },
    { name: 'after-power', responseIncludes: '23.5' },
    { name: 'after-rollback', responseIncludes: '0.9.0' },
  ]).ok, true);
  const sequenceFail = embeddedProtocolSequence([frame('before'), frame('after-power', { status: 'timeout' })], [
    { name: 'before' },
    { name: 'after-power', requestIncludes: 'read', responseIncludes: '23.5' },
    { name: 'after-rollback' },
  ]);
  assert.equal(sequenceFail.ok, false);
  assert.ok(sequenceFail.issues.some((issue) => issue.includes('数量不足')));
  assert.ok(sequenceFail.issues.some((issue) => issue.includes('状态非 ok')));
  assert.ok(sequenceFail.issues.some((issue) => issue.includes('请求缺少')));
  assert.ok(sequenceFail.issues.some((issue) => issue.includes('响应缺少')));
  assert.ok(sequenceFail.issues.some((issue) => issue.includes('缺少协议帧')));
  assert.equal(embeddedProtocolSequence([frame('wrong-name')], [{ name: 'expected' }]).ok, false);
  assert.equal(embeddedProtocolSequence(frames, []).ok, false);

  const timing = { count: 4, minRttMs: 10, p50RttMs: 20, p95RttMs: 320, maxRttMs: 320, jitterMs: 300 };
  assert.equal(embeddedTimingInvariant(timing, { minFrames: 4, maxRttMs: 500, maxJitterMs: 350, minJitterMs: 250 }).ok, true);
  const timingFail = embeddedTimingInvariant({ ...timing, count: 0, maxRttMs: 600, jitterMs: 500 }, { minFrames: 2, maxRttMs: 500, maxJitterMs: 400, minJitterMs: 600 });
  assert.equal(timingFail.ok, false);
  assert.ok(timingFail.issues.some((issue) => issue.includes('缺少可用')));
  assert.ok(timingFail.issues.some((issue) => issue.includes('> 上限')));
  assert.ok(timingFail.issues.some((issue) => issue.includes('< 下界')));
  assert.equal(embeddedTimingInvariant({ ...timing, maxRttMs: Number.NaN }, {}).ok, false);

  const hilActions = [hil('power-cycle'), hil('rollback')];
  const recovery = embeddedRecoveryInvariant(
    { frames, hilActions, logText: 'boot ok\nversion 0.9.0\n', mode: 'hil' },
    { powerCycleName: 'power-cycle', firmwareActionName: 'rollback', recoveryFrames: ['after-power', 'after-rollback'], logMarkers: ['boot ok', 'version 0.9.0'] },
  );
  assert.equal(recovery.ok, true);
  const recoveryFail = embeddedRecoveryInvariant(
    { frames: [frame('after-power', { status: 'error' })], hilActions: [hil('power-cycle', { status: 'error', error: 'timeout' }), hil('rollback', { status: 'error' })], logText: 'no marker', mode: 'simulation' },
    { powerCycleName: 'power-cycle', firmwareActionName: 'rollback', recoveryFrames: ['after-power', 'after-rollback'], logMarkers: ['boot ok'] },
  );
  assert.equal(recoveryFail.ok, false);
  assert.ok(recoveryFail.issues.some((issue) => issue.includes('未成功')));
  assert.ok(recoveryFail.issues.some((issue) => issue.includes('缺少恢复后协议帧')));
  assert.ok(recoveryFail.issues.some((issue) => issue.includes('恢复日志缺少')));
  const missingEvidence = embeddedRecoveryInvariant({ frames: [], hilActions: [], logText: '', mode: 'simulation' }, { recoveryFrames: [] });
  assert.equal(missingEvidence.ok, false);
  assert.ok(missingEvidence.issues.some((issue) => issue.includes('缺少 HIL 掉电恢复动作证据')));
  assert.ok(missingEvidence.issues.some((issue) => issue.includes('未声明恢复后协议帧')));
  const firmwareMissing = embeddedRecoveryInvariant({ frames: [frame('f')], hilActions: [hil('power-cycle')], logText: '', mode: 'hil' }, { firmwareActionName: 'rollback', recoveryFrames: ['f'] });
  assert.ok(firmwareMissing.issues.some((issue) => issue.includes('缺少 HIL 固件动作证据')));

  const oracle = buildEmbeddedOracle({ mode: 'hil', frames, timing, hilActions, logs: [log('boot ok')], logText: 'boot ok' }) as Record<string, (...args: unknown[]) => { ok: boolean }>;
  assert.equal(oracle.protocolSequence!([{ name: 'before' }]).ok, true);
  assert.equal(oracle.timing!({ minFrames: 4, maxRttMs: 500 }).ok, true);
  assert.equal(oracle.recovery!({ recoveryFrames: ['after-power'], logMarkers: ['boot ok'] }).ok, true);
});

test('E-104 游戏/探针预言机：导航可达性、探针证据校验、缺失证据不通过', () => {
  const graph = { nodes: ['start', 'mid', 'goal'], edges: [['start', 'mid'], ['mid', 'goal']], start: 'start', targets: ['goal'] };
  assert.equal(navigationReachability(graph).ok, true);
  assert.equal(navigationReachability(graph, { targets: ['mid', 'goal'] }).ok, true);
  const blocked = navigationReachability({ ...graph, edges: [['start', 'mid']] });
  assert.equal(blocked.ok, false);
  assert.match(blocked.issues.join('；'), /目标不可达：goal/);
  assert.equal(navigationReachability(undefined).ok, false);
  assert.match(navigationReachability(undefined).issues[0] ?? '', /缺少导航图证据/);
  assert.equal(navigationReachability({ nodes: ['a'], edges: [] }).ok, false);
  assert.equal(navigationReachability({ nodes: ['a'], edges: [['a']] }).ok, false);
  assert.equal(navigationReachability({ nodes: ['a'], edges: [['a', 'b']] }).ok, false);
  assert.equal(navigationReachability({ nodes: [{ id: 'a' }], edges: [], start: 'missing' }, { targets: ['a'] }).ok, false);
  assert.equal(navigationReachability({ nodes: ['a', 'b'], edges: [['a', 'b']] }, { start: 'a', targets: ['b'] }).ok, true);

  const snapshot = {
    player: { visible: true, state: 'idle' },
    camera: { valid: true, visible: true },
    skeleton: { mounted: true, bones: ['root'] },
    navmesh: graph,
  };
  assert.equal(gameProbeEvidence(snapshot, {
    visiblePaths: ['player.visible', 'camera.visible'],
    requiredPaths: ['skeleton.bones'],
    equals: { 'player.state': 'idle', 'camera.valid': true },
  }).ok, true);
  assert.equal(gameProbeEvidence(undefined).ok, false);
  assert.match(gameProbeEvidence(undefined).issues[0] ?? '', /缺少引擎探针快照/);
  const probeFail = gameProbeEvidence(snapshot, {
    visiblePaths: ['player.visible', 'skeleton.missing'],
    requiredPaths: ['missing.path'],
    equals: { 'player.state': 'run', 'camera.valid': false },
  });
  assert.equal(probeFail.ok, false);
  assert.ok(probeFail.issues.some((issue) => issue.includes('可见性')));
  assert.ok(probeFail.issues.some((issue) => issue.includes('必需路径')));
  assert.ok(probeFail.issues.some((issue) => issue.includes('探针路径 player.state')));
  assert.ok(probeFail.issues.some((issue) => issue.includes('探针路径 camera.valid')));

  const probeOracle = buildProbeOracle(snapshot) as Record<string, (...args: unknown[]) => { ok: boolean }>;
  assert.equal(probeOracle.evidence!({ visiblePaths: ['player.visible'] }).ok, true);
  assert.equal(probeOracle.navigationReachable!({ targets: ['goal'] }).ok, true);
  assert.equal(probeOracle.navigationReachable!({ targets: ['ghost'] }).ok, false);
  const missingProbe = buildProbeOracle(undefined) as Record<string, (...args: unknown[]) => { ok: boolean }>;
  assert.equal(missingProbe.evidence!({ visiblePaths: ['player.visible'] }).ok, false);
  assert.equal(missingProbe.navigationReachable!({ targets: ['goal'] }).ok, false);
  assert.match(DOMAIN_ORACLES_BOUNDARY, /缺少证据/);
});

test('E-104 游戏浏览器预言机源码：注入帧时序/资源加载/导航可达性且边界明确', () => {
  assert.match(GAME_ORACLES_SOURCE, /gameOracle/);
  assert.match(GAME_ORACLES_SOURCE, /frameTiming/);
  assert.match(GAME_ORACLES_SOURCE, /resourceLoaded/);
  assert.match(GAME_ORACLES_SOURCE, /navigationReachable/);
  assert.match(GAME_ORACLES_SOURCE, /requestAnimationFrame/);
  assert.match(GAME_ORACLES_SOURCE, /getEntriesByType\('resource'\)/);
  assert.doesNotMatch(GAME_ORACLES_SOURCE, /aesthetic|beauty|pretty/i);
  assert.match(GAME_ORACLES_BOUNDARY, /缺少 rAF\/资源条目\/导航图证据/);
});