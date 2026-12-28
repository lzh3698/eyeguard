import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Config, ExplorerAction, ExplorerElement, ExplorerStateEdge, ExplorerStateNode, ExplorerStep } from '../src/types.js';
import {
  actionKey,
  applyRoleSession,
  buildFlowQueue,
  computeStateCoverage,
  describePlannedAction,
  initializeStatefulDatabase,
  pickDeterministicAction,
  roleList,
  roleName,
  startUrlFor,
  validateModelTarget,
} from '../src/explore/stateful.js';

async function withTempDir(run: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'eyeguard-stateful-branches-'));
  try {
    await run(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function configFor(dir: string): Config {
  return {
    project: 'stateful-branch',
    type: 'web',
    baseUrl: 'http://example.test/app',
    configDir: dir,
    capture: { timeoutMs: 100 },
  } as unknown as Config;
}

test('E-301 状态化探索纯函数分支：动作键/角色/流程队列/动作描述/确定性选择/目标校验', () => {
  assert.equal(actionKey({ kind: 'click' } as ExplorerAction), 'click|');
  assert.equal(actionKey({ kind: 'dblclick', selector: '#a' } as ExplorerAction), 'dblclick|#a');
  assert.equal(actionKey({ kind: 'fill' } as ExplorerAction), 'fill|');
  assert.equal(actionKey({ kind: 'press' } as ExplorerAction), 'press|');
  assert.equal(actionKey({ kind: 'scroll' } as ExplorerAction), 'scroll|down|600');
  assert.equal(actionKey({ kind: 'scroll', direction: 'up', amount: 10 } as ExplorerAction), 'scroll|up|10');
  assert.equal(actionKey({ kind: 'wait' } as ExplorerAction), 'wait|500');
  assert.equal(actionKey({ kind: 'wait', ms: 10 } as ExplorerAction), 'wait|10');
  assert.equal(actionKey({ kind: 'goto' } as ExplorerAction), 'goto|');
  assert.equal(actionKey({ kind: 'goto', url: '/x' } as ExplorerAction), 'goto|/x');
  assert.equal(actionKey({ kind: 'finish' } as ExplorerAction), 'finish');

  assert.deepEqual(roleList(undefined), []);
  assert.deepEqual(roleList({ crawlMode: 'model' }), [{ name: 'default' }]);
  assert.deepEqual(roleList({ crawlMode: 'model', roles: [{ name: 'admin' }] }), [{ name: 'admin' }]);
  assert.equal(roleName(undefined), undefined);
  assert.equal(roleName({ name: 'admin' }), 'admin');

  assert.deepEqual(buildFlowQueue(undefined, 'http://example.test/app'), []);
  const queue = buildFlowQueue([{
    name: 'login',
    steps: [{ kind: 'fill', selector: '#u', value: 'a' }, { kind: 'finish' }],
  }], 'http://example.test/app');
  assert.equal(queue.length, 2);
  assert.equal(queue[0]!.action.kind, 'goto');
  assert.equal(queue[1]!.action.kind, 'fill');

  assert.equal(describePlannedAction({ kind: 'finish' }), '结束探索');
  assert.match(describePlannedAction({ kind: 'click', selector: '#a' }), /点击/);

  const elements: ExplorerElement[] = [
    { index: 1, tag: 'button', role: 'button', name: '', selector: '#disabled', disabled: true },
    { index: 2, tag: 'input', role: 'textbox', name: '密码', selector: '#password', disabled: false },
    { index: 3, tag: 'button', role: 'button', name: '', selector: '#blank', disabled: false },
  ];
  const disabledSkipped = pickDeterministicAction(elements, new Set(), {});
  assert.deepEqual(disabledSkipped?.action, { kind: 'fill', selector: '#password', value: 'test-password' });
  const namedFallback = pickDeterministicAction([elements[2]!], new Set(), {});
  assert.equal(namedFallback?.label, '#blank');
  assert.match(namedFallback?.thought ?? '', /#blank/);

  assert.match(validateModelTarget({ kind: 'click' } as ExplorerAction, elements) ?? '', /缺少 selector/);
});

test('E-301 状态化探索会话应用分支：无 stateful 早退、路径越界、非对象 JSON、storage_state 字段解析与 Cookie 映射', async () => {
  await withTempDir(async (dir) => {
    const config = configFor(dir);
    const calls: string[] = [];
    const added: unknown[] = [];
    const page = {
      goto: async (url: string) => { calls.push(`goto:${url}`); },
      evaluate: async () => undefined,
    };
    const context = { clearCookies: async () => { calls.push('clear'); }, addCookies: async (cookies: unknown[]) => { added.push(...cookies); } };
    await applyRoleSession(config, context as any, page as any, undefined);
    assert.equal(calls.length, 0);

    const stateful = {
      crawlMode: 'deterministic' as const,
      session: { storageState: 'state.json', localStorage: { base: 'yes' } },
      roles: [{
        name: 'admin',
        startPath: '/app/admin',
        localStorage: { role: 'admin' },
      }],
    };
    await assert.rejects(
      applyRoleSession(config, context as any, page as any, { crawlMode: 'model', session: { storageState: '../outside.json' } }),
      /越出配置目录/,
    );
    await writeFile(path.join(dir, 'array.json'), '[]', 'utf8');
    await assert.rejects(
      applyRoleSession(config, context as any, page as any, { crawlMode: 'model', session: { storageState: 'array.json' } }),
      /必须是 JSON 对象/,
    );
    await writeFile(path.join(dir, 'state.json'), JSON.stringify({
      cookies: [
        null,
        { name: 1, value: 'x' },
        { name: 'url-cookie', value: 'u', url: 'http://example.test/app', httpOnly: true, secure: true, sameSite: 'Lax' },
        { name: 'domain-cookie', value: 'd', domain: 'example.test', path: '/app' },
        { name: 'default-url', value: 'x' },
        { name: 'bad-same-site', value: 'x', url: 'http://example.test/app', sameSite: 'Bad' },
      ],
      origins: [
        null,
        { origin: 42 },
        { origin: 'http://other.test', localStorage: [{ name: 'k', value: 'v' }, null, { name: 1, value: 'x' }] },
        { origin: 'http://example.test', localStorage: { a: '1', b: 2 } },
        { origin: 'http://third.test', localStorage: 'bad' },
      ],
    }), 'utf8');
    await applyRoleSession(config, context as any, page as any, stateful, stateful.roles[0]);
    assert.ok(calls.includes('clear'));
    assert.ok(calls.some((item) => item.startsWith('goto:http://example.test/app/admin')));
    assert.equal(added.length, 4);
    assert.deepEqual(added[0], {
      name: 'url-cookie', value: 'u', url: 'http://example.test/app', httpOnly: true, secure: true, sameSite: 'Lax',
    });
    assert.deepEqual(added[1], {
      name: 'domain-cookie', value: 'd', domain: 'example.test', path: '/app',
    });
    assert.deepEqual(added[2], {
      name: 'default-url', value: 'x', url: 'http://example.test/app',
    });
    assert.deepEqual(added[3], {
      name: 'bad-same-site', value: 'x', url: 'http://example.test/app',
    });
  });
});

test('E-301 状态化探索起始地址与数据库初始化分支：默认地址、跨源拒绝、缺省 SQL、越界与错误 SQL', async () => {
  await withTempDir(async (dir) => {
    const config = configFor(dir);
    assert.equal(startUrlFor(config, undefined), 'http://example.test/app');
    assert.equal(startUrlFor(config, undefined, { name: 'r', startPath: '/other' }), 'http://example.test/other');
    assert.throws(() => startUrlFor(config, undefined, { name: 'r', startPath: 'http://evil.test/x' }), /不能跨源/);
    assert.equal(await initializeStatefulDatabase(config, undefined), undefined);
    await assert.rejects(
      initializeStatefulDatabase(config, { crawlMode: 'model', database: { sqlitePath: '../outside.sqlite' } }),
      /越出配置目录/,
    );
    const noSql = await initializeStatefulDatabase(config, { crawlMode: 'model', database: { sqlitePath: '.data/empty.sqlite' } });
    assert.equal(noSql?.initialized, true);
    assert.equal(noSql?.statements, 0);
    const badSql = await initializeStatefulDatabase(config, {
      crawlMode: 'model',
      database: { sqlitePath: '.data/bad.sqlite', initSql: ['NOT VALID SQL'] },
    });
    assert.equal(badSql?.initialized, false);
    assert.ok((badSql?.error ?? '').length > 0);
  });
});

test('E-301 状态化覆盖统计分支：缺省角色/模式、失败步骤、预算原因分类与流程结束', () => {
  const config = configFor('/virtual');
  const states: ExplorerStateNode[] = [
    { id: 'S1', label: '首页', fingerprint: 'a', url: 'http://example.test/app', title: '首页', firstStep: 1, visits: 1, elements: 2 },
    { id: 'S2', label: '后台', fingerprint: 'b', url: 'http://example.test/app/admin', title: '后台', firstStep: 2, visits: 1, elements: 2, role: 'admin' },
  ];
  const edges: ExplorerStateEdge[] = [{ from: 'S1', to: 'S2', action: '点击', stepIndex: 1 }];
  const steps: ExplorerStep[] = [
    { index: 1, stateId: 'S1', action: '点击 #a', ok: true, source: 'deterministic', actionJson: { kind: 'click', selector: '#a' } } as unknown as ExplorerStep,
    { index: 2, stateId: 'S1', action: '等待', ok: true, source: 'model', actionJson: { kind: 'wait', ms: 10 } } as unknown as ExplorerStep,
    { index: 3, stateId: 'S1', action: '结束', ok: true, source: 'other', actionJson: { kind: 'goto', url: '/x' } } as unknown as ExplorerStep,
    { index: 4, stateId: 'S1', action: '模型动作', ok: false, error: '模型返回无效目标 missing', source: 'model' } as unknown as ExplorerStep,
    { index: 5, stateId: 'S2', action: '点击 #bad', ok: false, error: '点击失败', source: 'deterministic', actionJson: { kind: 'click', selector: '#bad' } } as unknown as ExplorerStep,
    { index: 6, stateId: 'S2', action: '无错误失败', ok: false, source: 'model' } as unknown as ExplorerStep,
  ];
  const baseInput = {
    config,
    stateful: undefined,
    states,
    steps,
    edges,
    status: 'explored' as const,
    finishRequested: false,
    extraUnreachable: [],
  };
  const modelFinished = computeStateCoverage({ ...baseInput, finishRequested: true });
  assert.equal(modelFinished.crawlMode, 'model');
  assert.equal(modelFinished.roleCoverage.length, 1);
  assert.equal(modelFinished.roleCoverage[0]!.role, 'default');
  assert.equal(modelFinished.deterministicSteps, 2);
  assert.equal(modelFinished.modelSteps, 3);
  assert.equal(modelFinished.transitionsAttempted, 2);
  assert.ok(modelFinished.unreachableReasons.some((item) => item.kind === 'invalid_model_target'));
  assert.ok(modelFinished.unreachableReasons.some((item) => item.kind === 'action_failed' && item.detail.includes('点击失败')));
  assert.ok(modelFinished.unreachableReasons.some((item) => item.kind === 'model_finished' && item.detail.includes('决策模型')));
  assert.ok(modelFinished.unreachableReasons.some((item) => item.kind === 'unattempted_action' && item.detail.includes('角色 admin')));

  const deterministicFinished = computeStateCoverage({
    ...baseInput,
    stateful: { crawlMode: 'deterministic', roles: [{ name: 'admin' }] },
    finishRequested: true,
  });
  assert.equal(deterministicFinished.unreachableReasons[0]!.kind, 'no_elements');
  assert.ok(deterministicFinished.unreachableReasons[0]!.detail.includes('确定性爬取'));
  assert.equal(deterministicFinished.roleCoverage[0]!.role, 'admin');
  assert.equal(deterministicFinished.roleCoverage[0]!.states, 1);

  const budgetSteps = computeStateCoverage({ ...baseInput, status: 'budget_exhausted' });
  assert.equal(budgetSteps.unreachableReasons[0]!.kind, 'budget_steps');
  assert.ok(budgetSteps.unreachableReasons[0]!.detail.includes('达到预算上限'));
  const budgetMinutes = computeStateCoverage({ ...baseInput, status: 'budget_exhausted', reason: '超过 5 分钟' });
  assert.equal(budgetMinutes.unreachableReasons[0]!.kind, 'budget_minutes');
  const budgetTokens = computeStateCoverage({ ...baseInput, status: 'budget_exhausted', reason: 'tokens 超限' });
  assert.equal(budgetTokens.unreachableReasons[0]!.kind, 'budget_tokens');
  const failed = computeStateCoverage({ ...baseInput, status: 'failed' });
  assert.equal(failed.unreachableReasons[0]!.kind, 'action_failed');
  assert.ok(failed.unreachableReasons[0]!.detail.includes('未知原因'));

  const noStates = computeStateCoverage({
    config,
    stateful: { crawlMode: 'model' },
    states: [],
    steps: [],
    edges: [],
    status: 'explored',
    finishRequested: false,
    extraUnreachable: [],
  });
  assert.equal(noStates.transitionCoverage, 1);
});
