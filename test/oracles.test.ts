import test from 'node:test';
import assert from 'node:assert/strict';

import { parseTemplate } from '../src/config/actions.js';
import { executeOracleRelation } from '../src/oracles/execute.js';
import { evaluateOracleRelation } from '../src/oracles/evaluate.js';
import type { ApiRequestOutcome } from '../src/adapters/api.js';
import type { MetamorphicRelationConfig, MetamorphicRequestSpec } from '../src/types.js';
import type { OracleExecutionDeps } from '../src/oracles/types.js';

function apiOutcome(status: number, body: unknown = {}): ApiRequestOutcome {
  return {
    status,
    body,
    text: JSON.stringify(body),
    headers: { 'content-type': 'application/json' },
    latencyMs: 2,
    record: { name: 'req', method: 'GET', url: 'http://127.0.0.1/test' },
  } as unknown as ApiRequestOutcome;
}

function makeDeps(handler: (spec: MetamorphicRequestSpec) => ApiRequestOutcome | Promise<ApiRequestOutcome>): OracleExecutionDeps {
  return {
    runSpec: async (_label, spec) => handler(spec),
    reset: async () => undefined,
  };
}

function parseRelation(relation: unknown): MetamorphicRelationConfig {
  const template = parseTemplate({ kind: 'metamorphic', relations: [relation] }, 0) as { relations: MetamorphicRelationConfig[] };
  return template.relations[0]!;
}

function oracleTemplate(oracle: Record<string, unknown>): MetamorphicRelationConfig {
  return parseRelation({ type: 'permission_escalation', oracle });
}

test('E-103 配置解析：五类预言机关系解析并拒绝缺失 oracle/非法状态码/空集合/非法时序', () => {
  const parsed = parseTemplate({
    kind: 'metamorphic',
    relations: [{
      type: 'permission_escalation',
      description: '低权限不可读管理端',
      reset: { url: '/reset' },
      oracle: { control: { url: '/api/admin' }, attempt: { url: '/api/admin', headers: { Authorization: 'Bearer user' } } },
    }, {
      type: 'error_contract',
      oracle: { cases: [{ name: '零数量', request: { method: 'POST', url: '/orders', json: { qty: 0 } }, expected_status: [400, 422], expected_error_path: 'error', expected_error_value: 'invalid_quantity' }] },
    }, {
      type: 'pagination_order',
      oracle: { pages: [{ request: { url: '/items?page=1' } }, { request: { url: '/items?page=2' } }], items_path: 'items', id_path: 'id', sort_path: 'id', order: 'asc', max_page_size: 2, expected_total: 3, unique: true },
    }, {
      type: 'concurrency_race',
      oracle: { requests: [{ method: 'POST', url: '/orders' }, { method: 'POST', url: '/orders' }], state: { url: '/orders' }, state_path: 'orders', unique_path: 'ids', max_items_path: 'items', max_items: 2 },
    }, {
      type: 'retry_timeout',
      oracle: { steps: [{ name: '首次', request: { url: '/flaky' }, expected_status: [503, 200], min_ms: 1, max_ms: 5000, body_path: 'state', body_value: 'ok' }] },
    }],
  }, 0) as { kind: string; relations: MetamorphicRelationConfig[] };
  assert.equal(parsed.kind, 'metamorphic');
  assert.equal(parsed.relations.length, 5);
  assert.deepEqual((parsed.relations[0]!.oracle as { deniedStatuses: number[] }).deniedStatuses, [401, 403]);
  assert.equal((parsed.relations[0]!.reset as MetamorphicRequestSpec).url, '/reset');
  assert.equal((parsed.relations[3]!.oracle as { statePath?: string }).statePath, 'orders');

  assert.throws(() => parseTemplate({ kind: 'metamorphic', relations: [{ type: 'permission_escalation' }] }, 0), /oracle 必须提供/);
  assert.throws(() => parseTemplate({ kind: 'metamorphic', relations: [{ type: 'error_contract', oracle: { cases: [] } }] }, 0), /cases 必须是 1~50/);
  assert.throws(() => parseTemplate({ kind: 'metamorphic', relations: [{ type: 'error_contract', oracle: { cases: [{ request: { url: '/x' }, expected_status: 999 }] } }] }, 0), /expected_status\[0\]/);
  assert.throws(() => parseTemplate({ kind: 'metamorphic', relations: [{ type: 'pagination_order', oracle: { pages: [], items_path: 'items' } }] }, 0), /pages 必须是 1~50/);
  assert.throws(() => parseTemplate({ kind: 'metamorphic', relations: [{ type: 'pagination_order', oracle: { pages: [{ request: { url: '/x' } }], items_path: 'items', order: 'asc' } }] }, 0), /order 需要同时提供 sort_path/);
  assert.throws(() => parseTemplate({ kind: 'metamorphic', relations: [{ type: 'pagination_order', oracle: { pages: [{ request: { url: '/x' } }], items_path: 'items', max_page_size: 0 } }] }, 0), /max_page_size 必须 >= 1/);
  assert.throws(() => parseTemplate({ kind: 'metamorphic', relations: [{ type: 'concurrency_race', oracle: { requests: [{ url: '/x' }], state: { url: '/x' }, max_items: 2 } }] }, 0), /max_items_path 与 max_items 必须成对提供/);
  assert.throws(() => parseTemplate({ kind: 'metamorphic', relations: [{ type: 'retry_timeout', oracle: { steps: [{ request: { url: '/x' }, expected_status: 200, min_ms: 100, max_ms: 10 }] } }] }, 0), /min_ms 不能大于 max_ms/);
  assert.throws(() => parseTemplate({ kind: 'metamorphic', relations: [{ type: 'retry_timeout', oracle: { steps: [] } }] }, 0), /steps 必须是 1~50/);
  assert.throws(() => parseTemplate({ kind: 'metamorphic', relations: [{ type: 'business_unknown', oracle: {} }] }, 0), /type 不支持/);
  assert.throws(() => oracleTemplate({ attempt: { url: '/a' } }), /oracle\.control/);
});

test('E-103 权限越权预言机：拒绝为通过，2xx 为 fail 最小反例，对照失败/网络错误为 unknown', async () => {
  const relation = parseRelation({
      type: 'permission_escalation',
      oracle: { control: { name: 'admin', url: '/api/admin' }, attempt: { name: 'user', url: '/api/admin', headers: { Authorization: 'Bearer user' } } },
    });
  const pass = await executeOracleRelation(relation, makeDeps((spec) => (
    spec.url === '/api/admin' && spec.headers?.Authorization === 'Bearer user' ? apiOutcome(403, { error: 'forbidden' }) : apiOutcome(200, { ok: true })
  )));
  assert.equal(pass.status, 'pass');
  assert.match(pass.detail, /低权限尝试被拒绝（status=403）/);

  const fail = await executeOracleRelation(relation, makeDeps((spec) => (
    spec.headers?.Authorization ? apiOutcome(200, { secret: true }) : apiOutcome(200, { ok: true })
  )));
  assert.equal(fail.status, 'fail');
  assert.equal(fail.counterexample?.actual, 200);
  assert.deepEqual(fail.counterexample?.expected, [401, 403]);
  assert.match(fail.counterexample?.responsePreview ?? '', /secret/);

  const odd = await executeOracleRelation(relation, makeDeps((spec) => (
    spec.headers?.Authorization ? apiOutcome(500, { error: 'boom' }) : apiOutcome(200, { ok: true })
  )));
  assert.equal(odd.status, 'fail');
  assert.match(odd.detail, /权限错误码不符合约定/);

  const controlDown = await executeOracleRelation(relation, makeDeps(() => apiOutcome(500, { error: 'down' })));
  assert.equal(controlDown.status, 'unknown');
  assert.match(controlDown.detail, /高权限对照请求未成功/);

  const network = await executeOracleRelation(relation, {
    runSpec: async (label, spec) => {
      if (label.includes('对照')) return apiOutcome(200, { ok: true });
      return { ...apiOutcome(0), status: undefined, error: 'timeout' } as ApiRequestOutcome;
    },
    reset: async () => undefined,
  });
  assert.equal(network.status, 'unknown');
  assert.match(network.detail, /低权限尝试请求执行失败/);
});

test('E-103 错误码契约预言机：状态与错误字段匹配为通过，首个反例最小化，证据缺失为 unknown', async () => {
  const relation = parseRelation({
      type: 'error_contract',
      oracle: {
        cases: [
          { name: '零数量', request: { method: 'POST', url: '/orders', json: { qty: 0 } }, expected_status: [400, 422], expected_error_path: 'error', expected_error_value: 'invalid_quantity' },
          { name: '未知商品', request: { method: 'POST', url: '/orders', json: { sku: 'none' } }, expected_status: 404, expected_error_path: 'error' },
        ],
      },
    });
  const pass = await executeOracleRelation(relation, makeDeps((spec) => (
    spec.url === '/orders' && (spec.json as { qty?: number })?.qty === 0
      ? apiOutcome(400, { error: 'invalid_quantity' })
      : apiOutcome(404, { error: 'sku_not_found' })
  )));
  assert.equal(pass.status, 'pass');
  assert.match(pass.detail, /2 个错误码契约用例全部满足/);

  const statusFail = await executeOracleRelation(relation, makeDeps(() => apiOutcome(200, { error: 'invalid_quantity' })));
  assert.equal(statusFail.status, 'fail');
  assert.equal(statusFail.counterexample?.step, '零数量');
  assert.equal(statusFail.counterexample?.actual, 200);

  const valueFail = await executeOracleRelation(relation, makeDeps((spec) => (
    (spec.json as { qty?: number })?.qty === 0
      ? apiOutcome(400, { error: 'wrong_code' })
      : apiOutcome(404, { error: 'sku_not_found' })
  )));
  assert.equal(valueFail.status, 'fail');
  assert.equal(valueFail.counterexample?.path, 'error');
  assert.equal(valueFail.counterexample?.expected, 'invalid_quantity');
  assert.equal(valueFail.counterexample?.actual, 'wrong_code');

  const missingField = await executeOracleRelation(relation, makeDeps((spec) => (
    (spec.json as { qty?: number })?.qty === 0
      ? apiOutcome(400, {})
      : apiOutcome(404, { error: 'sku_not_found' })
  )));
  assert.equal(missingField.status, 'fail');
  assert.match(missingField.detail, /错误字段 error 不匹配：期望 invalid_quantity，实际 \(缺失\)/);

  const emptyBody = await executeOracleRelation(relation, makeDeps((spec) => (
    (spec.json as { qty?: number })?.qty === 0
      ? { ...apiOutcome(400), body: undefined, text: '' } as ApiRequestOutcome
      : apiOutcome(404, { error: 'sku_not_found' })
  )));
  assert.equal(emptyBody.status, 'fail');
  assert.match(emptyBody.detail, /错误响应体为空/);

  const unknown = await executeOracleRelation(relation, makeDeps(() => ({ ...apiOutcome(0), status: undefined, error: 'ECONNRESET' } as ApiRequestOutcome)));
  assert.equal(unknown.status, 'unknown');
  assert.match(unknown.detail, /请求执行失败/);
});

test('E-103 分页/排序/边界预言机：唯一、排序、页大小与总数不变量及反例', async () => {
  const relation = parseRelation({
      type: 'pagination_order',
      oracle: {
        pages: [{ name: '第一页', request: { url: '/items?page=1' } }, { name: '第二页', request: { url: '/items?page=2' } }],
        items_path: 'items', id_path: 'id', sort_path: 'id', order: 'asc', max_page_size: 2, expected_total: 3, unique: true,
      },
    });
  const page1 = [1, 2].map((id) => ({ id, name: `item-${id}` }));
  const page2 = [{ id: 3, name: 'item-3' }];
  const pass = await executeOracleRelation(relation, makeDeps((spec) => (
    spec.url.endsWith('page=1') ? apiOutcome(200, { items: page1 }) : apiOutcome(200, { items: page2 })
  )));
  assert.equal(pass.status, 'pass');
  assert.match(pass.detail, /2 页共 3 项/);

  const duplicate = await executeOracleRelation(relation, makeDeps((spec) => (
    spec.url.endsWith('page=1') ? apiOutcome(200, { items: page1 }) : apiOutcome(200, { items: [{ id: 2, name: 'dup' }] })
  )));
  assert.equal(duplicate.status, 'fail');
  assert.match(duplicate.detail, /分页出现重复条目/);
  assert.equal(duplicate.counterexample?.actual, 2);

  const unsorted = await executeOracleRelation(relation, makeDeps((spec) => (
    spec.url.endsWith('page=1') ? apiOutcome(200, { items: [{ id: 2 }, { id: 1 }] }) : apiOutcome(200, { items: page2 })
  )));
  assert.equal(unsorted.status, 'fail');
  assert.match(unsorted.detail, /分页排序违反 asc/);

  const oversized = await executeOracleRelation(relation, makeDeps((spec) => (
    spec.url.endsWith('page=1') ? apiOutcome(200, { items: [{ id: 1 }, { id: 2 }, { id: 3 }] }) : apiOutcome(200, { items: [] })
  )));
  assert.equal(oversized.status, 'fail');
  assert.match(oversized.detail, /超过上界 2/);

  const total = await executeOracleRelation(relation, makeDeps((spec) => (
    spec.url.endsWith('page=1') ? apiOutcome(200, { items: [{ id: 1 }] }) : apiOutcome(200, { items: [{ id: 2 }] })
  )));
  assert.equal(total.status, 'fail');
  assert.match(total.detail, /分页条目总数 2 不等于期望 3/);

  const missingSort = await executeOracleRelation(relation, makeDeps((spec) => (
    spec.url.endsWith('page=1') ? apiOutcome(200, { items: [{ id: 1 }, { name: 'no-id' }] }) : apiOutcome(200, { items: [{ id: 3 }] })
  )));
  assert.equal(missingSort.status, 'fail');
  assert.match(missingSort.detail, /缺少唯一键路径 id/);

  const badShape = await executeOracleRelation(relation, makeDeps((spec) => (
    spec.url.endsWith('page=1') ? apiOutcome(200, { items: 'oops' }) : apiOutcome(200, { items: [] })
  )));
  assert.equal(badShape.status, 'unknown');
  assert.match(badShape.detail, /不是数组/);

  const down = await executeOracleRelation(relation, makeDeps(() => apiOutcome(503, { error: 'down' })));
  assert.equal(down.status, 'unknown');
  assert.match(down.detail, /分页观测不完整/);

  const idLess = parseRelation({ type: 'pagination_order', oracle: { pages: [{ request: { url: '/items?page=1' } }], items_path: 'items', unique: false, sort_path: 'id', order: 'desc', id_path: 'id' } });
  const missingId = await executeOracleRelation(idLess, makeDeps(() => apiOutcome(200, { items: [{ id: 1 }, {}] })));
  assert.equal(missingId.status, 'fail');
  assert.match(missingId.detail, /缺少排序字段 id/);
  const nonComparable = parseRelation({ type: 'pagination_order', oracle: { pages: [{ request: { url: '/items?page=1' } }], items_path: 'items', sort_path: 'value', order: 'asc', unique: false } });
  const noCompare = await executeOracleRelation(nonComparable, makeDeps(() => apiOutcome(200, { items: [{ value: { a: 1 } }, { value: { b: 2 } }] })));
  assert.equal(noCompare.status, 'fail');
  assert.match(noCompare.detail, /排序字段类型不可比较/);
  const missingIdValue = await executeOracleRelation(nonComparable, makeDeps(() => apiOutcome(200, { items: [{}, { value: 'x' }] })));
  assert.equal(missingIdValue.status, 'fail');
  assert.match(missingIdValue.detail, /缺少排序字段 value/);
});

test('E-103 并发竞态预言机：并发请求后验证期望/上限/唯一不变量，无 oracle 自动 unknown 转人工', async () => {
  const relation = parseRelation({
      type: 'concurrency_race',
      oracle: {
        requests: [{ method: 'POST', url: '/orders', json: { sku: 'p-1' } }, { method: 'POST', url: '/orders', json: { sku: 'p-1' } }],
        state: { url: '/orders' },
        state_path: 'orders',
        unique_path: 'orders',
        max_items_path: 'orders',
        max_items: 2,
      },
    });
  let active = 0;
  let maxActive = 0;
  const pass = await executeOracleRelation(relation, {
    runSpec: async (_label, spec) => {
      if (spec.url === '/orders' && spec.method === 'POST') {
        active += 1;
        maxActive = Math.max(maxActive, active);
        await new Promise((resolve) => setTimeout(resolve, 5));
        active -= 1;
        return apiOutcome(201, { id: 'created' });
      }
      return apiOutcome(200, { orders: [{ id: 1, sku: 'p-1' }] });
    },
    reset: async () => undefined,
  });
  assert.equal(pass.status, 'pass');
  assert.equal(maxActive, 2);

  const duplicate = await executeOracleRelation(relation, makeDeps((spec) => (
    spec.method === 'POST' ? apiOutcome(201, {}) : apiOutcome(200, { orders: [{ id: 1 }, { id: 1 }] })
  )));
  assert.equal(duplicate.status, 'fail');
  assert.match(duplicate.detail, /出现重复项/);
  assert.equal(duplicate.counterexample?.path, 'orders[1]');

  const tooMany = await executeOracleRelation(relation, makeDeps((spec) => (
    spec.method === 'POST' ? apiOutcome(201, {}) : apiOutcome(200, { orders: [{ id: 1 }, { id: 2 }, { id: 3 }] })
  )));
  assert.equal(tooMany.status, 'fail');
  assert.match(tooMany.detail, /数量 3 超过上限 2/);

  const expectedRelation = parseRelation({ type: 'concurrency_race', oracle: { requests: [{ url: '/run' }, { url: '/run' }], state: { url: '/state' }, expected: { count: 2, status: 'ok' } } });
  const expectedPass = await executeOracleRelation(expectedRelation, makeDeps((spec) => (
    spec.url === '/state' ? apiOutcome(200, { count: 2, status: 'ok' }) : apiOutcome(200, { ok: true })
  )));
  assert.equal(expectedPass.status, 'pass');
  const expectedFail = await executeOracleRelation(expectedRelation, makeDeps((spec) => (
    spec.url === '/state' ? apiOutcome(200, { count: 1, status: 'ok' }) : apiOutcome(200, { ok: true })
  )));
  assert.equal(expectedFail.status, 'fail');
  assert.equal(expectedFail.counterexample?.path, '$.count');
  assert.equal(expectedFail.counterexample?.expected, 2);
  assert.equal(expectedFail.counterexample?.actual, 1);
  const expectedShape = await executeOracleRelation(expectedRelation, makeDeps((spec) => (
    spec.url === '/state' ? apiOutcome(200, [1, 2]) : apiOutcome(200, { ok: true })
  )));
  assert.equal(expectedShape.status, 'fail');
  assert.match(expectedShape.detail, /并发终态违反期望不变量/);
  assert.deepEqual(expectedShape.counterexample?.actual, [1, 2]);

  const noOracleRelation = parseRelation({ type: 'concurrency_race', oracle: { requests: [{ url: '/run' }, { url: '/run' }], state: { url: '/state' } } });
  const unknown = await executeOracleRelation(noOracleRelation, makeDeps(() => apiOutcome(200, { anything: true })));
  assert.equal(unknown.status, 'unknown');
  assert.match(unknown.detail, /未声明任何不变量/);

  const statusFail = await executeOracleRelation(noOracleRelation, makeDeps((spec) => (
    spec.url === '/run' ? apiOutcome(500, {}) : apiOutcome(200, {})
  )));
  assert.equal(statusFail.status, 'fail');
  assert.match(statusFail.detail, /返回非 2xx 状态 500/);

  const allowedRelation = parseRelation({ type: 'concurrency_race', oracle: { requests: [{ url: '/run' }], state: { url: '/state' }, request_statuses: [200, 409], expected: { ok: true } } });
  const allowedFail = await executeOracleRelation(allowedRelation, makeDeps((spec) => (
    spec.url === '/state' ? apiOutcome(200, { ok: true }) : apiOutcome(500, {})
  )));
  assert.equal(allowedFail.status, 'fail');
  assert.match(allowedFail.detail, /不在允许集合 200\/409/);
  const requestError = await executeOracleRelation(allowedRelation, makeDeps((spec) => (
    spec.url === '/state' ? apiOutcome(200, { ok: true }) : ({ ...apiOutcome(0), status: undefined, error: 'reset' } as ApiRequestOutcome)
  )));
  assert.equal(requestError.status, 'unknown');
  const stateDown = await executeOracleRelation(allowedRelation, makeDeps((spec) => (
    spec.url === '/state' ? apiOutcome(503, {}) : apiOutcome(200, {})
  )));
  assert.equal(stateDown.status, 'unknown');
  const badMaxShape = await executeOracleRelation(relation, makeDeps((spec) => (
    spec.method === 'POST' ? apiOutcome(201, {}) : apiOutcome(200, { orders: 'bad' })
  )));
  assert.equal(badMaxShape.status, 'unknown');
});

test('E-103 重试/超时/取消语义预言机：状态序列、时间界与响应字段，失败最小反例', async () => {
  const relation = parseRelation({
      type: 'retry_timeout',
      oracle: {
        steps: [
          { name: '首次重试', request: { url: '/flaky' }, expected_status: 503, max_ms: 1000 },
          { name: '再次重试', request: { url: '/flaky' }, expected_status: 200, body_path: 'state', body_value: 'ok', min_ms: 0, max_ms: 1000 },
          { name: '取消', request: { method: 'POST', url: '/cancel' }, expected_status: [202, 409], body_path: 'status' },
        ],
      },
    });
  let calls = 0;
  const pass = await executeOracleRelation(relation, makeDeps((spec) => {
    calls += 1;
    if (spec.url === '/flaky') return apiOutcome(calls === 1 ? 503 : 200, { state: 'ok' });
    return apiOutcome(202, { status: 'cancelled' });
  }));
  assert.equal(pass.status, 'pass');
  assert.match(pass.detail, /3 个重试\/超时\/取消步骤状态码、时序与响应字段全部满足约定/);

  const statusFail = await executeOracleRelation(relation, makeDeps((spec) => (
    spec.url === '/flaky' ? apiOutcome(200, { state: 'ok' }) : apiOutcome(202, { status: 'cancelled' })
  )));
  assert.equal(statusFail.status, 'fail');
  assert.equal(statusFail.counterexample?.step, '首次重试');
  assert.deepEqual(statusFail.counterexample?.expected, [503]);

  calls = 0;
  const bodyFail = await executeOracleRelation(relation, makeDeps((spec) => {
    calls += 1;
    if (spec.url === '/flaky') return apiOutcome(calls % 2 === 1 ? 503 : 200, { state: 'wrong' });
    return apiOutcome(202, { status: 'cancelled' });
  }));
  assert.equal(bodyFail.status, 'fail');
  assert.equal(bodyFail.counterexample?.path, 'state');

  calls = 0;
  const missingBody = await executeOracleRelation(relation, makeDeps((spec) => {
    calls += 1;
    if (spec.url === '/flaky') return apiOutcome(calls % 2 === 1 ? 503 : 200, calls % 2 === 0 ? { state: 'ok' } : {});
    return apiOutcome(202, {});
  }));
  assert.equal(missingBody.status, 'fail');
  assert.match(missingBody.detail, /响应字段 status 缺失或为空/);

  const timeoutRelation = parseRelation({ type: 'retry_timeout', oracle: { steps: [{ name: '慢接口', request: { url: '/slow' }, expected_status: 200, max_ms: 5 }] } });
  const timeout = await executeOracleRelation(timeoutRelation, makeDeps(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
    return apiOutcome(200, {});
  }));
  assert.equal(timeout.status, 'fail');
  assert.match(timeout.detail, /超过上界 5ms/);

  const earlyRelation = parseRelation({ type: 'retry_timeout', oracle: { steps: [{ request: { url: '/x' }, expected_status: 200, min_ms: 200 }] } });
  const early = await executeOracleRelation(earlyRelation, makeDeps(() => apiOutcome(200, {})));
  assert.equal(early.status, 'fail');
  assert.match(early.detail, /早于下界 200ms/);

  const network = await executeOracleRelation(timeoutRelation, makeDeps(() => ({ ...apiOutcome(0), status: undefined, error: 'timeout' } as ApiRequestOutcome)));
  assert.equal(network.status, 'unknown');
  assert.match(network.detail, /请求执行失败/);
});

test('E-103 模板结果映射：fail 附最小反例，unknown/缺失 oracle 转人工 unknown，不伪造通过', async () => {
  const relation = parseRelation({ type: 'permission_escalation', oracle: { control: { url: '/admin' }, attempt: { url: '/admin', headers: { Authorization: 'user' } } } });
  const run = {
    relationIndex: 2,
    type: relation.type,
    relation,
    branches: [],
    oracle: {
      status: 'fail' as const,
      detail: '越权：低权限请求成功（status=200）',
      counterexample: { step: '权限尝试', expected: [401, 403], actual: 200 },
    },
  };
  const check = evaluateOracleRelation(run as never, 3);
  assert.equal(check?.id, 'tpl-3-oracle-2-permission_escalation');
  assert.equal(check?.status, 'fail');
  assert.equal(check?.kind, 'metamorphic');
  assert.match(check?.description ?? '', /权限越权预言机/);
  assert.match(check?.detail ?? '', /最小反例/);
  const unknown = evaluateOracleRelation({
    relationIndex: 1,
    type: 'concurrency_race',
    relation: { type: 'concurrency_race', oracle: { requests: [], state: { url: '/s' } } },
    branches: [],
  } as never, 0);
  assert.equal(unknown?.status, 'unknown');
  assert.match(unknown?.detail ?? '', /缺少 oracle 执行结果/);
  const zero = evaluateOracleRelation({ relationIndex: 1, type: 'concurrency_race', relation: { type: 'concurrency_race' }, branches: [], oracle: { status: 'unknown', detail: 'x' } } as never, 0);
  assert.equal(zero?.status, 'unknown');
  assert.equal(evaluateOracleRelation({ relationIndex: 1, type: 'order_independence', relation: { type: 'order_independence' }, branches: [] } as never, 0), undefined);
});