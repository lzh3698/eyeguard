import test from 'node:test';
import assert from 'node:assert/strict';
import { access, mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { analyzeStateMachine } from '../src/formal/graph.js';
import { BUILTIN_MODELS, copyBuiltinSpec, runBuiltinModels, type BuiltinTlcOutcome } from '../src/formal/builtin.js';
import { generateStateMachineTla, sanitizeModuleName } from '../src/formal/tla.js';
import { parseTlcOutput } from '../src/formal/tlc.js';
import { formalExitCode } from '../src/formal/run.js';
import type { FormalReport, FormalStateMachineModel, FormalToolchain } from '../src/formal/types.js';

function model(overrides: Partial<FormalStateMachineModel> = {}): FormalStateMachineModel {
  return {
    name: 'orders',
    initial: 'created',
    terminal: ['delivered'],
    transitions: [
      ['created', 'paid'],
      ['paid', 'shipped'],
      ['shipped', 'delivered'],
    ],
    ...overrides,
  };
}

test('状态机分析：显式终态的健康链路没有需复核项', () => {
  const analysis = analyzeStateMachine(model());
  assert.equal(analysis.initial, 'created');
  assert.equal(analysis.initialInferred, false);
  assert.equal(analysis.terminalInferred, false);
  assert.deepEqual(analysis.terminals, ['delivered']);
  assert.deepEqual(analysis.reachable, ['created', 'delivered', 'paid', 'shipped']);
  assert.deepEqual(analysis.unreachable, []);
  assert.deepEqual(analysis.deadlocks, []);
  assert.deepEqual(analysis.nondeterministic, []);
  assert.deepEqual(analysis.livelocks, []);
  assert.deepEqual(analysis.reviewReasons, []);
});

test('状态机分析：未声明终态时按无出边状态推断并提示复核', () => {
  const analysis = analyzeStateMachine(model({ terminal: undefined }));
  assert.equal(analysis.terminalInferred, true);
  assert.deepEqual(analysis.terminals, ['delivered']);
  assert.equal(analysis.reviewReasons.some((reason) => reason.includes('未声明 terminal')), true);
});

test('状态机分析：未声明初始状态时按首条转移推断并提示复核', () => {
  const analysis = analyzeStateMachine(model({ initial: undefined }));
  assert.equal(analysis.initialInferred, true);
  assert.equal(analysis.initial, 'created');
  assert.equal(analysis.reviewReasons.some((reason) => reason.includes('未声明 initial')), true);
});

test('状态机分析：可达非终态没有出边时报告死锁', () => {
  const analysis = analyzeStateMachine(model({
    initial: 'a',
    terminal: ['c'],
    transitions: [['a', 'b'], ['b', 'c'], ['a', 'd']],
  }));
  assert.deepEqual(analysis.deadlocks, ['d']);
  assert.deepEqual(analysis.reachable, ['a', 'b', 'c', 'd']);
});

test('状态机分析：同一状态多个目标时报告非确定性', () => {
  const analysis = analyzeStateMachine(model({
    initial: 'a',
    terminal: ['b', 'c'],
    transitions: [['a', 'b'], ['a', 'c']],
  }));
  assert.deepEqual(analysis.nondeterministic, [{ state: 'a', targets: ['b', 'c'] }]);
  assert.equal(analysis.reviewReasons.some((reason) => reason.includes('多目标转移')), true);
});

test('状态机分析：不可达状态与无法到达终态的活锁都被列出', () => {
  const analysis = analyzeStateMachine(model({
    initial: 'a',
    terminal: ['c'],
    transitions: [['a', 'b'], ['b', 'a'], ['x', 'y'], ['y', 'c']],
  }));
  assert.deepEqual(analysis.unreachable, ['c', 'x', 'y']);
  assert.deepEqual(analysis.livelocks, ['a', 'b']);
  assert.equal(analysis.reviewReasons.some((reason) => reason.includes('不可达')), true);
  assert.equal(analysis.reviewReasons.some((reason) => reason.includes('活锁')), true);
});

test('状态机分析：没有转移时拒绝生成模型', () => {
  assert.throws(
    () => analyzeStateMachine(model({ transitions: [] })),
    /没有声明任何转移/,
  );
});

test('TLA+ 生成包含状态、初始、终态与转移，并允许终态停驻', () => {
  const generated = generateStateMachineTla(model(), 'EyeGuard_orders');
  assert.equal(generated.moduleName, 'EyeGuard_orders');
  assert.match(generated.spec, /States == \{"created", "delivered", "paid", "shipped"\}/);
  assert.match(generated.spec, /Initial == "created"/);
  assert.match(generated.spec, /Terminal == \{"delivered"\}/);
  assert.match(generated.spec, /state = "created" \/\\ state' = "paid"/);
  assert.match(generated.spec, /state \\in Terminal \/\\ UNCHANGED state/);
  assert.match(generated.config, /SPECIFICATION Spec/);
  assert.match(generated.config, /INVARIANT TypeOK/);
});

test('TLA+ 生成拒绝包含双引号或反斜杠的状态名', () => {
  assert.throws(
    () => generateStateMachineTla(model({ transitions: [['a"b', 'c']] }), 'EyeGuard_bad'),
    /不支持/,
  );
  assert.throws(
    () => generateStateMachineTla(model({ transitions: [['a\\b', 'c']] }), 'EyeGuard_bad'),
    /不支持/,
  );
});

test('模块名会清理成合法 TLA+ 标识符', () => {
  assert.equal(sanitizeModuleName('order-flow/1'), 'order_flow_1');
  assert.equal(sanitizeModuleName('1 bad name'), 'M_1_bad_name');
  assert.equal(sanitizeModuleName('///'), 'StateMachine');
});

test('TLC 输出解析：成功、死锁、不变量反例与错误', () => {
  const success = parseTlcOutput([
    'TLC2 Version 2.19 of 08 August 2024',
    'Model checking completed. No error has been found.',
    '4 states generated, 3 distinct states found, 0 states left on queue.',
    'The depth of the complete state graph search is 3.',
  ].join('\n'), 0);
  assert.equal(success.kind, 'pass');
  assert.equal(success.version, '2.19');
  assert.equal(success.stats.distinctStates, 3);
  assert.equal(success.stats.depth, 3);

  const deadlock = parseTlcOutput([
    'TLC2 Version 2.19 of 08 August 2024',
    'Error: Deadlock reached.',
    'Error: The behavior up to this point is:',
    'State 1: <Initial predicate>',
    'state = "a"',
    'State 2: <Next line 5>',
    'state = "b"',
    '2 states generated, 2 distinct states found, 0 states left on queue.',
  ].join('\n'), 11);
  assert.equal(deadlock.kind, 'deadlock');
  assert.match(deadlock.reason, /死锁/);
  assert.equal(deadlock.trace.some((line) => line.includes('state = "b"')), true);

  const invariant = parseTlcOutput([
    'TLC2 Version 2.19',
    'Error: Invariant NoFalsePass is violated.',
    '2 states generated, 2 distinct states found, 0 states left on queue.',
  ].join('\n'), 12);
  assert.equal(invariant.kind, 'invariant_violation');
  assert.equal(invariant.invariant, 'NoFalsePass');

  const error = parseTlcOutput('TLC2 Version 2.19\nTLC threw an unexpected exception.\nError: Parsing error', 255);
  assert.equal(error.kind, 'error');
  assert.match(error.reason, /无法完成模型检查/);
});

test('E-205 内置模型：三态聚合与权限门禁通过/反例/异常降级均显式记录', async () => {
  assert.deepEqual(BUILTIN_MODELS.map((item) => item.moduleName), ['VerdictAggregation', 'PermissionGate']);
  const dir = await mkdtemp(path.join(os.tmpdir(), 'eyeguard-formal-builtin-'));
  try {
    const root = path.resolve('.');
    const toolchain: FormalToolchain = { available: true };
    const seen: string[] = [];
    const passRun = async (_tc: FormalToolchain, checkDir: string, specPath: string): Promise<BuiltinTlcOutcome> => {
      seen.push(path.basename(specPath));
      await access(specPath);
      assert.match(checkDir, /builtin-(verdict|permission)/);
      return { kind: 'pass', reason: '完成', version: '2.19', stats: { distinctStates: 18 }, trace: [] };
    };
    const passed = await runBuiltinModels({ root, dir, timeoutMs: 1000, toolchain, runOneTla: passRun });
    assert.deepEqual(passed.checks.map((check) => check.id), ['builtin-verdict', 'builtin-permission']);
    assert.ok(passed.checks.every((check) => check.status === 'pass' && check.source === 'builtin'));
    assert.equal(passed.checks[1]!.moduleName, 'PermissionGate');
    assert.equal(toolchain.tlcVersion, '2.19');
    assert.deepEqual(seen.sort(), ['PermissionGate.tla', 'VerdictAggregation.tla']);
    assert.deepEqual(passed.reasons, []);

    const failRun = async (_tc: FormalToolchain, _dir: string, specPath: string): Promise<BuiltinTlcOutcome> => (
      path.basename(specPath) === 'VerdictAggregation.tla'
        ? { kind: 'invariant_violation', reason: '发现反例', stats: { distinctStates: 3 }, trace: ['state = "x"'] }
        : { kind: 'pass', reason: '完成', stats: {}, trace: [] }
    );
    const failed = await runBuiltinModels({ root, dir, timeoutMs: 1000, toolchain, runOneTla: failRun });
    assert.equal(failed.checks[0]!.status, 'blocked');
    assert.deepEqual(failed.checks[0]!.trace, ['state = "x"']);
    assert.equal(failed.reasons.length, 1);
    assert.match(failed.reasons[0]!, /三态聚合模型/);

    const throwRun = async () => { throw new Error('boom'); };
    const thrown = await runBuiltinModels({ root, dir, timeoutMs: 1000, toolchain, runOneTla: throwRun });
    assert.ok(thrown.checks.every((check) => check.status === 'blocked'));
    assert.ok(thrown.reasons.some((reason) => reason.includes('内置模型不可用：boom')));
    assert.ok(thrown.reasons.some((reason) => reason.includes('内置权限模型不可用：boom')));

    const copied = await copyBuiltinSpec(root, dir);
    assert.match(copied.specPath, /VerdictAggregation\.tla$/);
    await assert.rejects(() => copyBuiltinSpec(root, dir, 'MissingModel'));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('形式化结论退出码：pass=0、needs_review=1、blocked=2', () => {
  const base: FormalReport = {
    schema: 'eyguard.formal/1',
    version: 1,
    project: 'p',
    generatedAt: '2026-12-07T00:00:00.000Z',
    toolchain: { available: true },
    boundary: 'b',
    checks: [],
    verdict: 'pass',
    reasons: [],
  };
  assert.equal(formalExitCode(base), 0);
  assert.equal(formalExitCode({ ...base, verdict: 'needs_review' }), 1);
  assert.equal(formalExitCode({ ...base, verdict: 'blocked' }), 2);
});
