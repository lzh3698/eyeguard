import test from 'node:test';
import assert from 'node:assert/strict';

import { parseBudgetDuration } from '../src/explore/budget.js';
import { mergeBudget, verdictFor } from '../src/explore/verdict.js';
import { evaluateInvariants } from '../src/explore/invariants.js';
import { bufferHash, snapshotPage } from '../src/explore/snapshot.js';
import { planNextStep } from '../src/explore/planner.js';
import type { ExplorerFinding, VisionProviderConfig } from '../src/types.js';

test('探索预算：单位、默认分钟、向上取整与边界', () => {
  assert.equal(parseBudgetDuration('90s'), 2);
  assert.equal(parseBudgetDuration('10m'), 10);
  assert.equal(parseBudgetDuration('0.5h'), 30);
  assert.equal(parseBudgetDuration('5'), 5);
  assert.equal(parseBudgetDuration(' 1.1s '), 1);
  assert.equal(parseBudgetDuration('600m'), 600);
  assert.throws(() => parseBudgetDuration('abc'), /无效的时间预算/);
  assert.throws(() => parseBudgetDuration('0s'), /1 秒到 600 分钟/);
  assert.throws(() => parseBudgetDuration('601m'), /1 秒到 600 分钟/);
});

test('探索预算合并与三态结论：确定性异常优先阻断', () => {
  assert.deepEqual(mergeBudget({ maxSteps: 10, maxMinutes: 5, maxTokens: 100 }, { maxSteps: 3 }), {
    maxSteps: 3,
    maxMinutes: 5,
    maxTokens: 100,
  });
  assert.deepEqual(mergeBudget({ maxSteps: 10, maxMinutes: 5, maxTokens: 100 }), {
    maxSteps: 10,
    maxMinutes: 5,
    maxTokens: 100,
  });

  const finding = (source: ExplorerFinding['source']): ExplorerFinding => ({
    id: 'f',
    source,
    type: 't',
    severity: 'high',
    description: 'd',
    artifact: 'a',
    reproducible: true,
  }) as unknown as ExplorerFinding;

  assert.deepEqual(verdictFor('explored', []), { verdict: 'pass', reasons: [] });
  assert.equal(verdictFor('explored', [finding('deterministic')]).verdict, 'blocked');
  assert.equal(verdictFor('explored', [finding('invariant')]).verdict, 'blocked');

  const budget = verdictFor('budget_exhausted', [], '步数用尽');
  assert.equal(budget.verdict, 'needs_review');
  assert.ok(budget.reasons.some((reason) => reason.includes('预算耗尽：步数用尽')));

  const failed = verdictFor('failed', [], '页面崩溃');
  assert.ok(failed.reasons.some((reason) => reason.includes('未能正常完成：页面崩溃')));

  const autonomous = verdictFor('explored', [finding('autonomous')]);
  assert.equal(autonomous.verdict, 'needs_review');

  const chaos = verdictFor('explored', [finding('chaos')], undefined, {
    status: 'budget_exhausted',
    reason: '时间用尽',
  } as never);
  assert.ok(chaos.reasons.some((reason) => reason.includes('混沌探索预算耗尽：时间用尽')));

  const chaosError = verdictFor('explored', [], undefined, { status: 'error', reason: '模型失败' } as never);
  assert.ok(chaosError.reasons.some((reason) => reason.includes('混沌探索未正常执行：模型失败')));
});

test('不变式：横向溢出、表达式失败、执行异常与全部通过', async () => {
  const fakePage = (result: unknown) => ({
    evaluate: async (arg: unknown) => {
      if (typeof arg === 'function') return { scrollWidth: 1200, bodyWidth: 1100, innerWidth: 1000 };
      if (String(arg).includes('throw')) throw new Error('eval boom');
      if (String(arg).includes('false')) return false;
      return true;
    },
  }) as never;

  const violations = await evaluateInvariants(fakePage(null), [
    'no_horizontal_overflow',
    'expr:true',
    'expr:false',
    'expr:throw',
  ]);
  assert.equal(violations.length, 3);
  assert.ok(violations.some((item) => item.type === 'horizontal_overflow' && item.severity === 'high'));
  assert.ok(violations.some((item) => item.type === 'invariant_failed' && item.description.includes('false')));
  assert.ok(violations.some((item) => item.type === 'invariant_error' && item.source === 'autonomous'));

  const passing = await evaluateInvariants(({
    evaluate: async (arg: unknown) => {
      if (typeof arg === 'function') return { scrollWidth: 1000, bodyWidth: 900, innerWidth: 1000 };
      return true;
    },
  }) as never, ['no_horizontal_overflow', 'expr:true']);
  assert.deepEqual(passing, []);
});

test('快照：bufferHash 稳定，snapshotPage 生成指纹并保留元素', async () => {
  assert.equal(bufferHash(Buffer.from('abc')), bufferHash(Buffer.from('abc')));
  assert.notEqual(bufferHash(Buffer.from('abc')), bufferHash(Buffer.from('abd')));

  const page = {
    evaluate: async () => ({
      url: 'http://127.0.0.1/',
      title: 'demo',
      text: 'hello',
      controls: 'button=go',
      nodeCount: 12,
      elements: [{ selector: '#go', label: 'go', role: 'button', tag: 'button' }],
    }),
  } as never;
  const snapshot = await snapshotPage(page, 10);
  assert.equal(snapshot.url, 'http://127.0.0.1/');
  assert.equal(snapshot.title, 'demo');
  assert.equal(snapshot.elements.length, 1);
  assert.match(snapshot.fingerprint, /^[a-f0-9]{16}$/);

  const again = await snapshotPage(page, 10);
  assert.equal(again.fingerprint, snapshot.fingerprint);
});

function plannerInput(provider: VisionProviderConfig) {
  return {
    provider,
    baseUrl: 'http://127.0.0.1:1',
    goal: '探索',
    stepIndex: 1,
    budget: { maxSteps: 10, maxMinutes: 5, maxTokens: 1000 },
    usage: { steps: 0, minutes: 0, tokens: 0 },
    url: 'http://127.0.0.1:1/',
    title: 'demo',
    stateLabel: 'state',
    elements: [{ selector: '#go', label: 'go', role: 'button', tag: 'button' }],
    history: [],
    findings: [],
    screenshotDataUrl: 'data:image/png;base64,AA==',
  } as never;
}

const provider = {
  name: 'local',
  kind: 'openai-compatible',
  model: 'demo',
  baseUrl: 'http://127.0.0.1:1',
  timeoutMs: 1000,
  maxTokens: 100,
  temperature: 0,
} as VisionProviderConfig;

test('探索规划：模型失败、解析重试与成功动作', async () => {
  const originalFetch = globalThis.fetch;
  try {
    let calls = 0;
    globalThis.fetch = (async () => {
      calls += 1;
      return new Response(JSON.stringify({
        choices: [{ message: { content: 'not json' } }],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }) as typeof fetch;
    const failed = await planNextStep(plannerInput(provider));
    assert.equal(failed.status, 'error');
    assert.match(failed.error ?? '', /JSON/);
    assert.ok(calls >= 2);

    calls = 0;
    globalThis.fetch = (async () => {
      calls += 1;
      const content = calls === 1
        ? 'not json'
        : JSON.stringify({ thought: '等待', action: { type: 'wait', ms: 10 } });
      return new Response(JSON.stringify({
        choices: [{ message: { content } }],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }) as typeof fetch;
    const retried = await planNextStep(plannerInput(provider));
    assert.equal(retried.status, 'ok');
    assert.equal(retried.decision?.action.kind, 'wait');
    assert.equal(retried.call.attempts, 2);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
