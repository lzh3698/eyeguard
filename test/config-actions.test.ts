import test from 'node:test';
import assert from 'node:assert/strict';

import { ConfigError } from '../src/config/primitives.js';
import {
  parseRequestAction,
  parseExecAction,
  parseLibraryRunAction,
  parsePerfLoadAction,
  parseHilPowerAction,
  parseHilFirmwareAction,
  parseEmbeddedFrameAction,
  parseEmbeddedProbe,
  parseAction,
  parseCheck,
  parseTemplate,
  parseMetamorphicSpec,
  parseMetamorphicRelation,
} from '../src/config/actions.js';
import type { ActionConfig, TemplateConfig } from '../src/types.js';

function expectConfigError(fn: () => unknown, pattern: RegExp): void {
  assert.throws(fn, (err: unknown) => {
    assert.ok(err instanceof ConfigError, `应抛出 ConfigError，实际为 ${String(err)}`);
    assert.match((err as Error).message, pattern);
    return true;
  });
}

const longText = 'x'.repeat(65537);

test('配置动作：request 字符串/对象与 body/json 互斥', () => {
  assert.deepEqual(parseRequestAction('https://example.com/a', 'r'), { kind: 'request', method: 'GET', url: 'https://example.com/a' });
  assert.deepEqual(parseRequestAction('post https://example.com/a', 'r'), { kind: 'request', method: 'POST', url: 'https://example.com/a' });
  expectConfigError(() => parseRequestAction('trace https://example.com/a', 'r'), /不支持 HTTP 方法 TRACE/);
  assert.deepEqual(parseRequestAction({ url: '/a' }, 'r'), { kind: 'request', name: undefined, method: 'GET', url: '/a' });
  assert.deepEqual(parseRequestAction({
    name: 'n',
    method: 'put',
    url: '/a',
    headers: { 'X-A': '1' },
    body: 'raw',
    timeout_ms: 100,
  }, 'r'), {
    kind: 'request',
    name: 'n',
    method: 'PUT',
    url: '/a',
    headers: { 'X-A': '1' },
    body: 'raw',
    timeoutMs: 100,
  });
  assert.deepEqual(parseRequestAction({ url: '/a', json: { a: 1 } }, 'r'), {
    kind: 'request',
    name: undefined,
    method: 'GET',
    url: '/a',
    json: { a: 1 },
  });
  expectConfigError(() => parseRequestAction({ url: '/a', method: 'TRACE' }, 'r'), /method 不支持 TRACE/);
  expectConfigError(() => parseRequestAction({ url: '/a', headers: [] }, 'r'), /headers 必须是对象/);
  expectConfigError(() => parseRequestAction({ url: '/a', headers: { x: 1 } }, 'r'), /headers.x 必须是字符串/);
  expectConfigError(() => parseRequestAction({ url: '/a', body: 'b', json: {} }, 'r'), /只能二选一/);
  expectConfigError(() => parseRequestAction({ url: '/a', body: 1 }, 'r'), /body 必须是字符串/);
  expectConfigError(() => parseRequestAction({ url: '/a', timeout_ms: 99 }, 'r'), /timeout_ms 必须是/);
  expectConfigError(() => parseRequestAction({}, 'r'), /url 必须是非空字符串/);
  expectConfigError(() => parseRequestAction(1, 'r'), /r 必须是对象/);
});

test('配置动作：exec/library_run/perf load 字符串与对象分支', () => {
  assert.deepEqual(parseExecAction('node -v', 'e'), { kind: 'exec', command: 'node -v' });
  assert.deepEqual(parseExecAction({
    name: 'n',
    command: 'node',
    cwd: '/tmp',
    env: { A: '1' },
    timeout_ms: 100,
  }, 'e'), {
    kind: 'exec',
    name: 'n',
    command: 'node',
    cwd: '/tmp',
    env: { A: '1' },
    timeoutMs: 100,
  });
  expectConfigError(() => parseExecAction({}, 'e'), /command 必须是非空字符串/);
  expectConfigError(() => parseExecAction({ command: 'x', env: [] }, 'e'), /env 必须是对象/);
  expectConfigError(() => parseExecAction({ command: 'x', timeout_ms: 99 }, 'e'), /timeout_ms 必须是/);

  assert.deepEqual(parseLibraryRunAction('node test.js', 'l'), { kind: 'library_run', command: 'node test.js' });
  assert.deepEqual(parseLibraryRunAction({
    name: 'n',
    command: 'c',
    cwd: '/tmp',
    report_path: 'r.json',
    timeout_ms: 100,
  }, 'l'), {
    kind: 'library_run',
    name: 'n',
    command: 'c',
    cwd: '/tmp',
    reportPath: 'r.json',
    timeoutMs: 100,
  });
  assert.deepEqual(parseLibraryRunAction({}, 'l'), {
    kind: 'library_run',
    name: undefined,
    command: undefined,
    cwd: undefined,
    reportPath: undefined,
  });
  expectConfigError(() => parseLibraryRunAction(1, 'l'), /l 必须是对象/);
  expectConfigError(() => parseLibraryRunAction({ timeout_ms: 99 }, 'l'), /timeout_ms 必须是/);

  assert.deepEqual(parsePerfLoadAction('/x', 'p'), { kind: 'load', path: '/x' });
  assert.deepEqual(parsePerfLoadAction(100, 'p'), { kind: 'load', durationMs: 100 });
  assert.deepEqual(parsePerfLoadAction({}, 'p'), {
    kind: 'load',
    name: undefined,
    path: undefined,
  });
  assert.deepEqual(parsePerfLoadAction({
    name: 'n',
    path: '/x',
    method: 'publish',
    message: 'm',
    expect_reply: true,
    duration_ms: 100,
    concurrency: 1,
  }, 'p'), {
    kind: 'load',
    name: 'n',
    path: '/x',
    method: 'PUBLISH',
    message: 'm',
    expectReply: true,
    durationMs: 100,
    concurrency: 1,
  });
  expectConfigError(() => parsePerfLoadAction(99, 'p'), /必须是 100~300000/);
  expectConfigError(() => parsePerfLoadAction({ method: 'TRACE' }, 'p'), /method 不支持 TRACE/);
  expectConfigError(() => parsePerfLoadAction({ message: longText }, 'p'), /不能超过 65536 字节/);
  expectConfigError(() => parsePerfLoadAction({ expect_reply: 1 }, 'p'), /expect_reply 必须是 true 或 false/);
  expectConfigError(() => parsePerfLoadAction({ duration_ms: 99 }, 'p'), /duration_ms 必须是/);
  expectConfigError(() => parsePerfLoadAction({ concurrency: 0 }, 'p'), /concurrency 必须是/);
});

test('配置动作：HIL 电源/固件与帧探测', () => {
  assert.deepEqual(parseHilPowerAction({}, 'h'), { kind: 'hil_power', name: undefined, offMs: 300, waitReadyMs: 5000 });
  assert.deepEqual(parseHilPowerAction({
    name: 'n',
    off_ms: 50,
    wait_ready_ms: 100,
    frame: { send: 'PING' },
  }, 'h'), {
    kind: 'hil_power',
    name: 'n',
    offMs: 50,
    waitReadyMs: 100,
    frame: { send: 'PING' },
  });
  expectConfigError(() => parseHilPowerAction(1, 'h'), /h 必须是对象/);
  expectConfigError(() => parseHilPowerAction({ off_ms: 49 }, 'h'), /off_ms 必须是/);
  expectConfigError(() => parseHilPowerAction({ wait_ready_ms: 99 }, 'h'), /wait_ready_ms 必须是/);

  assert.deepEqual(parseHilFirmwareAction({ action: 'flash', version: '1.0' }, 'f'), {
    kind: 'hil_firmware',
    name: undefined,
    action: 'flash',
    version: '1.0',
  });
  assert.deepEqual(parseHilFirmwareAction({
    action: 'rollback',
    version: '1.0',
    frame: { send_json: { a: 1 } },
  }, 'f'), {
    kind: 'hil_firmware',
    name: undefined,
    action: 'rollback',
    version: '1.0',
    frame: { send: '{"a":1}' },
  });
  expectConfigError(() => parseHilFirmwareAction({ version: '1' }, 'f'), /action 只支持 flash 或 rollback/);
  expectConfigError(() => parseHilFirmwareAction({ action: 'boot', version: '1' }, 'f'), /action 只支持/);
  expectConfigError(() => parseHilFirmwareAction({ action: 'flash' }, 'f'), /version 必须是非空字符串/);

  assert.deepEqual(parseEmbeddedFrameAction('PING', 'e'), { kind: 'frame', send: 'PING' });
  assert.deepEqual(parseEmbeddedFrameAction({
    name: 'n',
    send: 's',
    expect_json: { ok: true },
    expect_text: 'ok',
    expect_within_ms: 1,
    timeout_ms: 100,
  }, 'e'), {
    kind: 'frame',
    name: 'n',
    send: 's',
    expectJson: { ok: true },
    expectText: 'ok',
    expectWithinMs: 1,
    timeoutMs: 100,
  });
  assert.deepEqual(parseEmbeddedFrameAction({ send_json: { a: 1 } }, 'e'), { kind: 'frame', name: undefined, send: '{"a":1}' });
  expectConfigError(() => parseEmbeddedFrameAction({ send: 'a', send_json: {} }, 'e'), /只能二选一/);
  expectConfigError(() => parseEmbeddedFrameAction({}, 'e'), /send 必须是非空字符串/);
  expectConfigError(() => parseEmbeddedFrameAction({ send: 's', expect_text: 1 }, 'e'), /expect_text 必须是非空字符串/);
  expectConfigError(() => parseEmbeddedFrameAction({ send: 's', expect_within_ms: 0 }, 'e'), /expect_within_ms 必须是/);
  expectConfigError(() => parseEmbeddedFrameAction({ send: 's', timeout_ms: 99 }, 'e'), /timeout_ms 必须是/);

  assert.deepEqual(parseEmbeddedProbe({
    send: 's',
    name: 'n',
    expect_json: 1,
    expect_text: 't',
    expect_within_ms: 2,
    timeout_ms: 100,
  }, 'probe'), {
    send: 's',
    name: 'n',
    expectJson: 1,
    expectText: 't',
    expectWithinMs: 2,
    timeoutMs: 100,
  });
});

test('配置动作：parseAction 基础动作与 scroll/fill 变体', () => {
  const cases: Array<[unknown, ActionConfig]> = [
    [{ goto: 'http://x' }, { kind: 'goto', url: 'http://x' }],
    [{ wait_ms: 0 }, { kind: 'wait', ms: 0 }],
    [{ screenshot: 's' }, { kind: 'screenshot', name: 's' }],
    [{ click: '#a' }, { kind: 'click', selector: '#a' }],
    [{ press: 'Enter' }, { kind: 'press', key: 'Enter' }],
    [{ assert: 'ok' }, { kind: 'assert', text: 'ok' }],
    [{ fill: { selector: '#a', value: 'v' } }, { kind: 'fill', selector: '#a', value: 'v' }],
    [{ fill: { selector: '#a', value: 7 } }, { kind: 'fill', selector: '#a', value: '7' }],
    [{ fill: { selector: '#a' } }, { kind: 'fill', selector: '#a', value: '' }],
    [{ scroll: 10 }, { kind: 'scroll', x: 0, y: 10 }],
    [{ scroll: {} }, { kind: 'scroll', x: 0, y: 0, selector: undefined }],
    [{ scroll: { x: 1, y: 2, selector: '#a' } }, { kind: 'scroll', x: 1, y: 2, selector: '#a' }],
    [{ frames: 2 }, { kind: 'frames', count: 2 }],
    [{ frames: {} }, { kind: 'frames', count: undefined, intervalMs: undefined }],
    [{ frames: { count: 3, interval_ms: 50 } }, { kind: 'frames', count: 3, intervalMs: 50 }],
    [{ timeline: 200 }, { kind: 'timeline', durationMs: 200 }],
    [{ timeline: {} }, { kind: 'timeline', durationMs: undefined, fps: undefined, mode: undefined }],
    [{ timeline: { duration_ms: 200, fps: 24, mode: 'screencast' } }, { kind: 'timeline', durationMs: 200, fps: 24, mode: 'screencast' }],
    [{ probe: true }, { kind: 'probe' }],
    [{ probe: null }, { kind: 'probe' }],
    [{ probe: 'name' }, { kind: 'probe', name: 'name' }],
    [{ probe: { name: 'n' } }, { kind: 'probe', name: 'n' }],
    [{ probe: {} }, { kind: 'probe', name: undefined }],
    [{ traverse: 10 }, { kind: 'traverse', mode: 'random', steps: 10, screenshots: false }],
    [{ traverse: 'p.json' }, { kind: 'traverse', mode: 'path', path: 'p.json', steps: 500, screenshots: false }],
    [{ traverse: {} }, { kind: 'traverse', mode: 'random', path: undefined, steps: 20, screenshots: false }],
    [{ traverse: { path: 'p', screenshots: true } }, { kind: 'traverse', mode: 'path', path: 'p', steps: 500, screenshots: true }],
    [{ traverse: { mode: 'vlm' } }, { kind: 'traverse', mode: 'vlm', path: undefined, steps: 40, screenshots: false }],
    [{ traverse: { mode: 'random', steps: 5 } }, { kind: 'traverse', mode: 'random', path: undefined, steps: 5, screenshots: false }],
    [{ unknown: true }, { kind: 'unsupported', raw: { unknown: true }, reason: '不支持该动作' }],
  ];
  for (const [raw, expected] of cases) {
    assert.deepEqual(parseAction(raw, 0), expected);
  }
  expectConfigError(() => parseAction(1, 0), /scenes.actions\[0\] 必须是对象/);
  expectConfigError(() => parseAction({ goto: '' }, 0), /goto 必须是非空字符串/);
  expectConfigError(() => parseAction({ wait_ms: 600001 }, 0), /wait_ms 必须是/);
  expectConfigError(() => parseAction({ fill: {} }, 0), /fill.selector 必须是非空字符串/);
  expectConfigError(() => parseAction({ scroll: -1 }, 0), /scroll 必须是/);
  expectConfigError(() => parseAction({ scroll: { x: -1 } }, 0), /scroll.x 必须是/);
  expectConfigError(() => parseAction({ frames: 1 }, 0), /frames 必须是/);
  expectConfigError(() => parseAction({ frames: { count: 11 } }, 0), /frames.count 必须是/);
  expectConfigError(() => parseAction({ frames: { interval_ms: 49 } }, 0), /frames.interval_ms 必须是/);
  expectConfigError(() => parseAction({ timeline: 199 }, 0), /timeline 必须是/);
  expectConfigError(() => parseAction({ timeline: { mode: 'video' } }, 0), /mode 仅支持/);
  expectConfigError(() => parseAction({ timeline: { duration_ms: 199 } }, 0), /duration_ms 必须是/);
  expectConfigError(() => parseAction({ timeline: { fps: 23 } }, 0), /fps 必须是/);
  expectConfigError(() => parseAction({ probe: false }, 0), /probe 不能为 false/);
  expectConfigError(() => parseAction({ traverse: { mode: 'video' } }, 0), /mode 只支持/);
  expectConfigError(() => parseAction({ traverse: { mode: 'path' } }, 0), /必须指定 path/);
  expectConfigError(() => parseAction({ traverse: { mode: 'vlm', path: 'p' } }, 0), /vlm 不接受 path/);
  expectConfigError(() => parseAction({ traverse: { steps: 0 } }, 0), /steps 必须是/);
  expectConfigError(() => parseAction({ traverse: { screenshots: 1 } }, 0), /screenshots 必须是 true 或 false/);
});

test('配置动作：probe_series 采样、watch 与字段路径', () => {
  assert.deepEqual(parseAction({
    probe_series: { duration_ms: 200, interval_ms: 20, watch: [{ path: 'a.b', max_delta: 1 }] },
  }, 0), {
    kind: 'probe_series',
    durationMs: 200,
    intervalMs: 20,
    watch: [{ path: 'a.b', maxDelta: 1 }],
  });
  assert.deepEqual(parseAction({
    probe_series: { watch: [{ path: 'a', max_delta: 2 }] },
  }, 0), {
    kind: 'probe_series',
    durationMs: 2000,
    intervalMs: 100,
    watch: [{ path: 'a', maxDelta: 2 }],
  });
  expectConfigError(() => parseAction({ probe_series: {} }, 0), /watch 必须是 1~16 项的数组/);
  expectConfigError(() => parseAction({ probe_series: { watch: [] } }, 0), /watch 必须是 1~16 项的数组/);
  expectConfigError(
    () => parseAction({ probe_series: { watch: Array.from({ length: 17 }, () => ({ path: 'a', max_delta: 1 })) } }, 0),
    /watch 必须是 1~16 项的数组/,
  );
  expectConfigError(() => parseAction({ probe_series: { duration_ms: 200, interval_ms: 120, watch: [{ path: 'a', max_delta: 1 }] } }, 0), /至少 3 个采样点/);
  expectConfigError(() => parseAction({ probe_series: { interval_ms: 19, watch: [] } }, 0), /interval_ms 必须是/);
  expectConfigError(() => parseAction({ probe_series: { watch: [{ path: 'a..b', max_delta: 1 }] } }, 0), /点分字段路径/);
  expectConfigError(() => parseAction({ probe_series: { watch: [{ path: 'a', max_delta: 0 }] } }, 0), /max_delta 必须是正数/);
  expectConfigError(() => parseAction({ probe_series: { watch: [{ path: 'a', max_delta: 'x' }] } }, 0), /max_delta 必须是数字/);
  expectConfigError(() => parseAction({ probe_series: { watch: [1] } }, 0), /watch\[0\] 必须是对象/);
});

test('配置动作：replay_consistency 缺省/全字段/边界', () => {
  assert.deepEqual(parseAction({ replay_consistency: {} }, 0), {
    kind: 'replay_consistency',
    runs: 2,
    frames: 120,
    fps: 60,
    seed: 42,
    blockTolerance: 2,
    mismatchRatio: 0.02,
  });
  assert.deepEqual(parseAction({
    replay_consistency: {
      runs: 4,
      frames: 2,
      fps: 240,
      seed: 0,
      block_tolerance: 64,
      mismatch_ratio: 1,
    },
  }, 0), {
    kind: 'replay_consistency',
    runs: 4,
    frames: 2,
    fps: 240,
    seed: 0,
    blockTolerance: 64,
    mismatchRatio: 1,
  });
  expectConfigError(() => parseAction({ replay_consistency: { block_tolerance: -1 } }, 0), /block_tolerance 必须是 0~64/);
  expectConfigError(() => parseAction({ replay_consistency: { block_tolerance: 65 } }, 0), /block_tolerance 必须是 0~64/);
  expectConfigError(() => parseAction({ replay_consistency: { mismatch_ratio: 0 } }, 0), /mismatch_ratio 必须是 0.001~1/);
  expectConfigError(() => parseAction({ replay_consistency: { mismatch_ratio: 2 } }, 0), /mismatch_ratio 必须是 0.001~1/);
  expectConfigError(() => parseAction({ replay_consistency: { runs: 1 } }, 0), /runs 必须是/);
  expectConfigError(() => parseAction({ replay_consistency: { frames: 1 } }, 0), /frames 必须是/);
  expectConfigError(() => parseAction({ replay_consistency: { fps: 23 } }, 0), /fps 必须是/);
  expectConfigError(() => parseAction({ replay_consistency: { seed: -1 } }, 0), /seed 必须是/);
});

test('配置动作：scripted_check 的 block_change/probe 期望', () => {
  assert.deepEqual(parseAction({
    scripted_check: {
      frames: 2,
      fps: 24,
      expectations: [
        { kind: 'block_change', col: 0, row: 0, from: 2, to: 2, delta: -1 },
        { kind: 'probe', at: 1, path: 'player.hp', equals: 10, tolerance: 1 },
      ],
    },
  }, 0), {
    kind: 'scripted_check',
    frames: 2,
    fps: 24,
    expectations: [
      { kind: 'block_change', col: 0, row: 0, from: 2, to: 2, delta: -1 },
      { kind: 'probe', at: 1, path: 'player.hp', equals: 10, tolerance: 1 },
    ],
  });
  const defaults = parseAction({
    scripted_check: { expectations: [{ kind: 'probe', at: 1, path: 'a', equals: 1 }] },
  }, 0);
  assert.equal((defaults as { frames: number }).frames, 180);
  assert.equal((defaults as { fps: number }).fps, 60);
  assert.equal((defaults as { expectations: Array<{ tolerance: number }> }).expectations[0]!.tolerance, 0);
  expectConfigError(() => parseAction({ scripted_check: {} }, 0), /expectations 必须是 1~16 项的数组/);
  expectConfigError(
    () => parseAction({ scripted_check: { expectations: Array.from({ length: 17 }, () => ({ kind: 'probe' })) } }, 0),
    /expectations 必须是 1~16 项的数组/,
  );
  expectConfigError(
    () => parseAction({ scripted_check: { expectations: [{ kind: 'block_change', col: 0, row: 0, from: 2, to: 2, delta: 0 }] } }, 0),
    /delta 必须是非零数字/,
  );
  expectConfigError(
    () => parseAction({ scripted_check: { expectations: [{ kind: 'block_change', col: 0, row: 0, from: 2, to: 2, delta: 256 }] } }, 0),
    /delta 必须是非零数字/,
  );
  expectConfigError(
    () => parseAction({ scripted_check: { expectations: [{ kind: 'probe', at: 1, path: 'a..b', equals: 1 }] } }, 0),
    /点分字段路径/,
  );
  expectConfigError(
    () => parseAction({ scripted_check: { expectations: [{ kind: 'probe', at: 1, path: 'a', equals: 1, tolerance: -1 }] } }, 0),
    /tolerance 必须是非负数字/,
  );
  expectConfigError(
    () => parseAction({ scripted_check: { expectations: [{ kind: 'other' }] } }, 0),
    /kind 仅支持 block_change 或 probe/,
  );
});

test('配置动作：parseCheck 字段与类型校验', () => {
  assert.deepEqual(parseCheck({}, 0), {
    type: undefined,
    expr: undefined,
    text: undefined,
    description: undefined,
  });
  assert.deepEqual(parseCheck({ type: 'vision', expr: 'x', text: 't', description: 'd' }, 1), {
    type: 'vision',
    expr: 'x',
    text: 't',
    description: 'd',
  });
  expectConfigError(() => parseCheck(1, 0), /scenes.checks\[0\] 必须是对象/);
  expectConfigError(() => parseCheck({ type: '' }, 0), /type 必须是非空字符串/);
});

test('配置模板：contract 与 grpc_contract', () => {
  assert.deepEqual(parseTemplate({ kind: 'contract', spec: 'openapi.yaml' }, 0), {
    kind: 'contract',
    spec: 'openapi.yaml',
  });
  assert.deepEqual(parseTemplate({ kind: 'contract', spec: 's', description: 'd' }, 0), {
    kind: 'contract',
    description: 'd',
    spec: 's',
  });
  assert.deepEqual(parseTemplate({
    kind: 'grpc_contract',
    proto: 'p.proto',
    service: 'S',
    method: 'M',
    url: 'https://127.0.0.1:50051',
    request: { a: 1 },
    headers: { 'x-a': '1' },
    min_messages: 1,
    timeout_ms: 100,
  }, 0), {
    kind: 'grpc_contract',
    proto: 'p.proto',
    service: 'S',
    method: 'M',
    url: 'https://127.0.0.1:50051',
    request: { a: 1 },
    headers: { 'x-a': '1' },
    min_messages: 1,
    timeout_ms: 100,
  });
  assert.deepEqual(parseTemplate({
    kind: 'grpc_contract',
    proto: 'p.proto',
    service: 'S',
    method: 'M',
    url: 'http://127.0.0.1:50051',
  }, 0), {
    kind: 'grpc_contract',
    proto: 'p.proto',
    service: 'S',
    method: 'M',
    url: 'http://127.0.0.1:50051',
  });
  expectConfigError(() => parseTemplate({ kind: 'contract' }, 0), /spec 必须是非空字符串/);
  expectConfigError(() => parseTemplate({}, 0), /kind 必须是非空字符串/);
  expectConfigError(() => parseTemplate({ kind: 'grpc_contract', proto: 'p', service: 's', method: 'm', url: 'not a url' }, 0), /不是合法 URL/);
  expectConfigError(() => parseTemplate({ kind: 'grpc_contract', proto: 'p', service: 's', method: 'm', url: 'ftp://x' }, 0), /只支持 http 或 https/);
  expectConfigError(
    () => parseTemplate({ kind: 'grpc_contract', proto: 'p', service: 's', method: 'm', url: 'http://x', request: [] }, 0),
    /request 必须是 JSON 对象/,
  );
  expectConfigError(
    () => parseTemplate({ kind: 'grpc_contract', proto: 'p', service: 's', method: 'm', url: 'http://x', request: null }, 0),
    /request 必须是 JSON 对象/,
  );
  expectConfigError(
    () => parseTemplate({ kind: 'grpc_contract', proto: 'p', service: 's', method: 'm', url: 'http://x', headers: { ':authority': 'x' } }, 0),
    /不能覆盖 gRPC 强制头/,
  );
  expectConfigError(
    () => parseTemplate({ kind: 'grpc_contract', proto: 'p', service: 's', method: 'm', url: 'http://x', headers: { 'Content-Type': 'x' } }, 0),
    /不能覆盖 gRPC 强制头/,
  );
  expectConfigError(
    () => parseTemplate({ kind: 'grpc_contract', proto: 'p', service: 's', method: 'm', url: 'http://x', min_messages: 0 }, 0),
    /min_messages 必须是/,
  );
  expectConfigError(
    () => parseTemplate({ kind: 'grpc_contract', proto: 'p', service: 's', method: 'm', url: 'http://x', timeout_ms: 99 }, 0),
    /timeout_ms 必须是/,
  );
});

test('配置模板：sum_conservation 与 idempotent', () => {
  assert.deepEqual(parseTemplate({
    kind: 'sum_conservation',
    array_path: 'items',
    field_path: 'amount',
    total_path: 'total',
    request: 'r.json',
    tolerance: 0,
  }, 0), {
    kind: 'sum_conservation',
    request: 'r.json',
    array_path: 'items',
    field_path: 'amount',
    total_path: 'total',
    tolerance: 0,
  });
  assert.deepEqual(parseTemplate({
    kind: 'sum_conservation',
    array_path: 'items',
    field_path: 'amount',
    expected: 10,
  }, 0), {
    kind: 'sum_conservation',
    array_path: 'items',
    field_path: 'amount',
    expected: 10,
  });
  expectConfigError(
    () => parseTemplate({ kind: 'sum_conservation', array_path: 'a', field_path: 'b' }, 0),
    /必须且只能提供 total_path 或 expected 之一/,
  );
  expectConfigError(
    () => parseTemplate({ kind: 'sum_conservation', array_path: 'a', field_path: 'b', total_path: 't', expected: 1 }, 0),
    /必须且只能提供 total_path 或 expected 之一/,
  );
  expectConfigError(
    () => parseTemplate({ kind: 'sum_conservation', array_path: 'a', field_path: 'b', total_path: 't', tolerance: -1 }, 0),
    /tolerance 不能为负数/,
  );
  expectConfigError(() => parseTemplate({ kind: 'sum_conservation' }, 0), /array_path 必须是非空字符串/);

  assert.deepEqual(parseTemplate({ kind: 'idempotent' }, 0), { kind: 'idempotent' });
  assert.deepEqual(parseTemplate({
    kind: 'idempotent',
    request: 'r.json',
    method: 'put',
    url: 'http://x',
    description: 'd',
  }, 0), {
    kind: 'idempotent',
    description: 'd',
    request: 'r.json',
    method: 'PUT',
    url: 'http://x',
  });
  expectConfigError(() => parseTemplate({ kind: 'idempotent', method: 1 }, 0), /method 必须是非空字符串/);
});

test('配置模板：state_machine transitions/source/terminal', () => {
  const base = { kind: 'state_machine', state_path: 'state', transitions: [['a', 'b'], ['b', 'c']] };
  assert.deepEqual(parseTemplate(base, 0), {
    kind: 'state_machine',
    state_path: 'state',
    transitions: [['a', 'b'], ['b', 'c']],
  });
  assert.deepEqual(parseTemplate({
    ...base,
    source: 'body',
    initial: 'a',
    terminal: ['c'],
    request: 'r.json',
    description: 'd',
  }, 0), {
    kind: 'state_machine',
    description: 'd',
    request: 'r.json',
    source: 'body',
    state_path: 'state',
    transitions: [['a', 'b'], ['b', 'c']],
    initial: 'a',
    terminal: ['c'],
  });
  expectConfigError(() => parseTemplate({ kind: 'state_machine' }, 0), /state_path 必须是非空字符串/);
  expectConfigError(() => parseTemplate({ ...base, transitions: [] }, 0), /transitions 必须是非空数组/);
  expectConfigError(() => parseTemplate({ ...base, transitions: [['a']] }, 0), /必须是 \[from, to\]/);
  expectConfigError(() => parseTemplate({ ...base, transitions: [['a', 1]] }, 0), /transitions\[0\]\[1\] 必须是非空字符串/);
  expectConfigError(() => parseTemplate({ ...base, source: 'file' }, 0), /source 仅支持 body 或 stdout/);
  expectConfigError(() => parseTemplate({ ...base, source: 1 }, 0), /source 必须是非空字符串/);
  expectConfigError(() => parseTemplate({ ...base, terminal: [] }, 0), /terminal 必须是非空数组/);
  expectConfigError(() => parseTemplate({ ...base, terminal: ['missing'] }, 0), /terminal 包含未声明的状态/);
  expectConfigError(() => parseTemplate({ ...base, terminal: ['a', 1] }, 0), /terminal\[1\] 必须是非空字符串/);
});

test('配置模板：metamorphic 关系分派与非法类型', () => {
  assert.deepEqual(parseTemplate({
    kind: 'metamorphic',
    relations: [{ type: 'order_independence', requests: [{ url: '/a' }, { url: '/b' }], state: { url: '/state' } }],
  }, 0), {
    kind: 'metamorphic',
    relations: [{
      type: 'order_independence',
      requests: [{ url: '/a' }, { url: '/b' }],
      state: { url: '/state' },
    }],
  });
  expectConfigError(() => parseTemplate({ kind: 'metamorphic' }, 0), /relations 必须是非空数组/);
  expectConfigError(
    () => parseTemplate({ kind: 'metamorphic', relations: Array.from({ length: 11 }, () => ({ type: 'order_independence' })) }, 0),
    /最多 10 条变形关系/,
  );
  expectConfigError(() => parseTemplate({ kind: 'nope' }, 0), /kind 不支持：nope/);
});

test('配置蜕变：请求规格 name/method/headers/json/body', () => {
  assert.deepEqual(parseMetamorphicSpec({ url: '/a' }, 's'), { url: '/a' });
  assert.deepEqual(parseMetamorphicSpec({
    name: 'n',
    method: 'post',
    url: '/a',
    headers: { A: '1' },
    json: { x: 1 },
  }, 's'), { name: 'n', method: 'POST', url: '/a', headers: { A: '1' }, json: { x: 1 } });
  assert.deepEqual(parseMetamorphicSpec({ url: '/a', body: 'b' }, 's'), { url: '/a', body: 'b' });
  expectConfigError(() => parseMetamorphicSpec({}, 's'), /url 必须是非空字符串/);
  expectConfigError(() => parseMetamorphicSpec({ url: '/a', method: 1 }, 's'), /method 必须是非空字符串/);
  expectConfigError(() => parseMetamorphicSpec({ url: '/a', headers: [] }, 's'), /headers 必须是对象/);
  expectConfigError(() => parseMetamorphicSpec({ url: '/a', headers: { A: 1 } }, 's'), /headers.A 必须是非空字符串/);
  expectConfigError(() => parseMetamorphicSpec({ url: '/a', body: 1 }, 's'), /body 必须是字符串/);
  expectConfigError(() => parseMetamorphicSpec({ url: '/a', body: 'b', json: {} }, 's'), /不能同时提供 json 与 body/);
});

test('配置蜕变：order_independence 请求数量/state/可选字段', () => {
  assert.deepEqual(parseMetamorphicRelation({
    type: 'order_independence',
    description: 'd',
    reset: { url: '/reset' },
    requests: [{ url: '/a' }, { url: '/b' }],
    state: { url: '/state' },
    state_path: 'x.y',
  }, 'r'), {
    type: 'order_independence',
    description: 'd',
    reset: { url: '/reset' },
    requests: [{ url: '/a' }, { url: '/b' }],
    state: { url: '/state' },
    state_path: 'x.y',
  });
  expectConfigError(() => parseMetamorphicRelation({ type: 'nope' }, 'r'), /type 不支持/);
  expectConfigError(() => parseMetamorphicRelation({ type: 'order_independence', requests: [{ url: '/a' }], state: { url: '/s' } }, 'r'), /requests 必须是 2~20/);
  expectConfigError(() => parseMetamorphicRelation({ type: 'order_independence', requests: Array.from({ length: 21 }, () => ({ url: '/a' })), state: { url: '/s' } }, 'r'), /requests 必须是 2~20/);
  expectConfigError(() => parseMetamorphicRelation({ type: 'order_independence', requests: [{ url: '/a' }, { url: '/b' }] }, 'r'), /缺少 state 请求/);
  expectConfigError(() => parseMetamorphicRelation({ type: 'order_independence', reset: { url: 1 }, requests: [{ url: '/a' }, { url: '/b' }], state: { url: '/s' } }, 'r'), /url 必须是非空字符串/);
});

test('配置蜕变：round_trip produce/consume 约束', () => {
  assert.deepEqual(parseMetamorphicRelation({
    type: 'round_trip',
    produce: { url: '/p' },
    consume: { url: '/c', method: 'put' },
    state_path: 's',
    reset: { url: '/r' },
    description: 'd',
  }, 'r'), {
    type: 'round_trip',
    description: 'd',
    reset: { url: '/r' },
    produce: { url: '/p' },
    consume: { url: '/c', method: 'PUT' },
    state_path: 's',
  });
  expectConfigError(() => parseMetamorphicRelation({ type: 'round_trip', consume: { url: '/c', method: 'PUT' } }, 'r'), /缺少 produce/);
  expectConfigError(() => parseMetamorphicRelation({ type: 'round_trip', produce: { url: '/p' } }, 'r'), /缺少 consume/);
  expectConfigError(() => parseMetamorphicRelation({ type: 'round_trip', produce: { url: '/p' }, consume: { url: '/c' } }, 'r'), /consume 必须显式声明 method/);
  expectConfigError(() => parseMetamorphicRelation({ type: 'round_trip', produce: { url: '/p' }, consume: { url: '/c', method: 'PUT', json: {} } }, 'r'), /consume 不能自带 json 或 body/);
  expectConfigError(() => parseMetamorphicRelation({ type: 'round_trip', produce: { url: '/p' }, consume: { url: '/c', method: 'PUT', body: 'b' } }, 'r'), /consume 不能自带 json 或 body/);
});

test('配置蜕变：scale_invariance 请求/规模/终态', () => {
  assert.deepEqual(parseMetamorphicRelation({
    type: 'scale_invariance',
    requests: [{ url: '/a' }],
    scales: [1, 1000],
    state: { url: '/s' },
    description: 'd',
    reset: { url: '/r' },
    state_path: 'x',
  }, 'r'), {
    type: 'scale_invariance',
    description: 'd',
    reset: { url: '/r' },
    requests: [{ url: '/a' }],
    scales: [1, 1000],
    state: { url: '/s' },
    state_path: 'x',
  });
  expectConfigError(() => parseMetamorphicRelation({ type: 'scale_invariance', requests: [], scales: [1, 2], state: { url: '/s' } }, 'r'), /requests 必须是 1~20/);
  expectConfigError(() => parseMetamorphicRelation({ type: 'scale_invariance', requests: Array.from({ length: 21 }, () => ({ url: '/a' })), scales: [1, 2], state: { url: '/s' } }, 'r'), /requests 必须是 1~20/);
  expectConfigError(() => parseMetamorphicRelation({ type: 'scale_invariance', requests: [{ url: '/a' }], scales: [1], state: { url: '/s' } }, 'r'), /scales 必须是恰好两个/);
  expectConfigError(() => parseMetamorphicRelation({ type: 'scale_invariance', requests: [{ url: '/a' }], scales: [0, 1], state: { url: '/s' } }, 'r'), /scales\[0\] 必须是 1~1000/);
  expectConfigError(() => parseMetamorphicRelation({ type: 'scale_invariance', requests: [{ url: '/a' }], scales: [1, 1001], state: { url: '/s' } }, 'r'), /scales\[1\] 必须是 1~1000/);
  expectConfigError(() => parseMetamorphicRelation({ type: 'scale_invariance', requests: [{ url: '/a' }], scales: [1.5, 2], state: { url: '/s' } }, 'r'), /scales\[0\] 必须是 1~1000/);
  expectConfigError(() => parseMetamorphicRelation({ type: 'scale_invariance', requests: [{ url: '/a' }], scales: [1, 1], state: { url: '/s' } }, 'r'), /两个规模值必须不同/);
  expectConfigError(() => parseMetamorphicRelation({ type: 'scale_invariance', requests: [{ url: '/a' }], scales: [1, 2] }, 'r'), /缺少 state 请求/);
});

test('配置模板：返回类型覆盖 state_machine idempotent 等 union', () => {
  const templates: TemplateConfig[] = [
    parseTemplate({ kind: 'contract', spec: 's' }, 0),
    parseTemplate({ kind: 'idempotent' }, 0),
    parseTemplate({ kind: 'state_machine', state_path: 's', transitions: [['a', 'b']] }, 0),
  ];
  assert.equal(templates.length, 3);
});

test('配置蜕变：oracle 关系保留 description 与 reset 可选字段', () => {
  const withDescription = parseMetamorphicRelation({
    type: 'permission_escalation',
    description: '低权限不可读管理页',
    reset: { url: '/reset' },
    oracle: { control: { url: '/api/admin' }, attempt: { url: '/api/admin', headers: { Authorization: 'Bearer user' } } },
  }, 'r');
  assert.equal(withDescription.description, '低权限不可读管理页');
  assert.deepEqual(withDescription.reset, { url: '/reset' });
  const withoutDescription = parseMetamorphicRelation({
    type: 'permission_escalation',
    oracle: { control: { url: '/api/admin' }, attempt: { url: '/api/admin' } },
  }, 'r');
  assert.equal(withoutDescription.description, undefined);
  assert.equal(withoutDescription.reset, undefined);
});
