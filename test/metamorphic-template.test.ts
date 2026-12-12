import test from 'node:test';
import assert from 'node:assert/strict';

import { evaluateTemplates } from '../src/templates/evaluate.js';
import type { ApiRequestOutcome } from '../src/adapters/api.js';
import type { MetamorphicRelationRun, MetamorphicTemplateRun } from '../src/adapters/metamorphic.js';
import type { MetamorphicRelationConfig, MetamorphicTemplateConfig } from '../src/types.js';

function outcome(body: unknown): ApiRequestOutcome {
  return {
    record: { name: 'request', method: 'POST', url: 'http://127.0.0.1/x' } as ApiRequestOutcome['record'],
    headers: {},
    body,
    text: typeof body === 'string' ? body : JSON.stringify(body),
    latencyMs: 1,
  };
}

function branch(label: string, body: unknown) {
  return { label, state: outcome(body) };
}

function template(relation: MetamorphicRelationConfig): MetamorphicTemplateConfig {
  return { kind: 'metamorphic', relations: [relation] };
}

function relationRun(
  relation: MetamorphicRelationConfig,
  overrides: Partial<MetamorphicRelationRun> = {},
): MetamorphicTemplateRun {
  return {
    templateIndex: 1,
    relations: [{
      relationIndex: 1,
      type: relation.type,
      relation,
      branches: [],
      ...overrides,
    }],
  };
}

test('变形关系 state_path 指向字符串状态时按正常值比较而不是误判 unknown', async () => {
  const relation: MetamorphicRelationConfig = {
    type: 'order_independence',
    requests: [],
    state_path: 'status',
  };
  const checks = await evaluateTemplates([template(relation)], {
    type: 'api',
    configDir: process.cwd(),
    requests: [],
    executions: [],
    metamorphic: [relationRun(relation, {
      branches: [branch('A', { status: 'paid', amount: 1 }), branch('B', { status: 'paid', amount: 1 })],
    })],
  });
  assert.equal(checks.length, 1);
  assert.equal(checks[0]!.status, 'pass', String(checks[0]!.detail ?? ''));
});

test('变形关系字符串状态不一致时判 fail', async () => {
  const relation: MetamorphicRelationConfig = {
    type: 'order_independence',
    requests: [],
    state_path: 'status',
  };
  const checks = await evaluateTemplates([template(relation)], {
    type: 'api',
    configDir: process.cwd(),
    requests: [],
    executions: [],
    metamorphic: [relationRun(relation, {
      branches: [branch('A', { status: 'paid' }), branch('B', { status: 'shipped' })],
    })],
  });
  assert.equal(checks[0]!.status, 'fail');
  assert.match(String(checks[0]!.detail), /status/);
});

test('变形关系未指定 state_path 且响应体本身是字符串时正常比较', async () => {
  const relation: MetamorphicRelationConfig = {
    type: 'scale_invariance',
    requests: [],
    scales: [1, 2],
  };
  const checks = await evaluateTemplates([template(relation)], {
    type: 'api',
    configDir: process.cwd(),
    requests: [],
    executions: [],
    metamorphic: [relationRun(relation, {
      branches: [branch('A', 'ok'), branch('B', 'ok')],
    })],
  });
  assert.equal(checks[0]!.status, 'pass', String(checks[0]!.detail ?? ''));
});

test('变形关系状态路径缺失时仍是 unknown 而不是 fail', async () => {
  const relation: MetamorphicRelationConfig = {
    type: 'order_independence',
    requests: [],
    state_path: 'missing',
  };
  const checks = await evaluateTemplates([template(relation)], {
    type: 'api',
    configDir: process.cwd(),
    requests: [],
    executions: [],
    metamorphic: [relationRun(relation, {
      branches: [branch('A', { status: 'paid' }), branch('B', { status: 'paid' })],
    })],
  });
  assert.equal(checks[0]!.status, 'unknown');
  assert.match(String(checks[0]!.detail), /missing/);
});
