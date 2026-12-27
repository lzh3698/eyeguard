import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import type { Config, ExplorerAction, ExplorerElement, ExplorerStateEdge, ExplorerStateNode, ExplorerStep } from '../src/types.js';
import { parseExplorer } from '../src/config/vision.js';
import {
  actionKey,
  computeStateCoverage,
  initializeStatefulDatabase,
  pickDeterministicAction,
  validateModelTarget,
} from '../src/explore/stateful.js';

test('E-301 配置解析：确定性模式可无 provider，model/hybrid 需要 provider，桌面拒绝 stateful', () => {
  const deterministic = parseExplorer({
    enabled: true,
    stateful: {
      crawl_mode: 'deterministic',
      start_path: '/admin',
      fill_values: { '#user': 'alice' },
      session: {
        cookies: [{ name: 'token', value: 'abc', url: 'http://127.0.0.1:5200/' }],
        local_storage: { theme: 'dark' },
      },
      roles: [{ name: 'admin', start_path: '/admin' }, { name: 'guest' }],
      database: { sqlite_path: '.data/app.sqlite', init_sql: ['CREATE TABLE t (id INTEGER)'] },
      flows: [{ name: 'login', steps: [{ type: 'fill', selector: '#user', value: 'alice' }, { type: 'click', selector: '#submit' }] }],
    },
  }, 'web');
  assert.equal(deterministic.provider, undefined);
  assert.equal(deterministic.stateful?.crawlMode, 'deterministic');
  assert.equal(deterministic.stateful?.startPath, '/admin');
  assert.equal(deterministic.stateful?.roles?.length, 2);
  assert.equal(deterministic.stateful?.flows?.[0]?.steps.length, 2);
  assert.equal(deterministic.stateful?.database?.initSql?.length, 1);
  assert.equal(deterministic.stateful?.session?.cookies?.[0]?.name, 'token');

  assert.throws(() => parseExplorer({ enabled: true, stateful: { crawl_mode: 'model' } }, 'web'), /必须配置 explorer\.provider/);
  assert.throws(() => parseExplorer({ enabled: true, stateful: { crawl_mode: 'hybrid' } }, 'web'), /必须配置 explorer\.provider/);
  assert.throws(() => parseExplorer({ enabled: true, stateful: { crawl_mode: 'deterministic' } }, 'desktop'), /桌面探索暂不支持/);
  assert.throws(() => parseExplorer({ enabled: false, stateful: { crawl_mode: 'bogus' } }, 'web'), /crawl_mode/);
  assert.throws(() => parseExplorer({ enabled: false, stateful: { session: { cookies: [{ name: 'a', value: 'b' }] } } }, 'web'), /url 或 domain/);
  assert.throws(() => parseExplorer({ enabled: false, stateful: { roles: [{ name: 'a' }, { name: 'a' }] } }, 'web'), /name 重复/);
  assert.throws(() => parseExplorer({ enabled: false, stateful: { flows: [{ name: 'f', steps: [{ type: 'click' }] }] } }, 'web'), /selector/);
  assert.throws(() => parseExplorer({ enabled: false, stateful: { database: { sqlite_path: '' } } }, 'web'), /sqlite_path/);
});

test('E-301 确定性动作选择与无效模型目标校验', () => {
  const elements: ExplorerElement[] = [
    { index: 1, tag: 'input', role: 'textbox', name: '用户名', selector: '#user', disabled: false },
    { index: 2, tag: 'button', role: 'button', name: '登录', selector: '#submit', disabled: false },
    { index: 3, tag: 'select', role: 'combobox', name: '角色', selector: '#role', disabled: false },
  ];
  const first = pickDeterministicAction(elements, new Set(), { '#user': 'alice' });
  assert.deepEqual(first?.action, { kind: 'fill', selector: '#user', value: 'alice' });
  assert.match(first?.thought ?? '', /填写/);
  const second = pickDeterministicAction(elements, new Set([actionKey(first!.action)]), { '#user': 'alice' });
  assert.deepEqual(second?.action, { kind: 'click', selector: '#submit' });
  const done = pickDeterministicAction(elements, new Set([actionKey(first!.action), actionKey(second!.action)]), { '#user': 'alice' });
  assert.equal(done, null, 'select 不产生确定性 fill 动作，已尝试项不再重复');

  assert.equal(validateModelTarget({ kind: 'click', selector: '#submit' }, elements), null);
  assert.match(validateModelTarget({ kind: 'click', selector: '#missing' }, elements) ?? '', /不在元素快照中/);
  assert.match(validateModelTarget({ kind: 'fill', selector: '#submit' }, elements) ?? '', /缺少 value/);
  assert.match(validateModelTarget({ kind: 'press' } as ExplorerAction, elements) ?? '', /缺少 key/);
  assert.match(validateModelTarget({ kind: 'goto' } as ExplorerAction, elements) ?? '', /缺少 url/);
});

test('E-301 状态/转移覆盖与不可达原因：预算、无效目标、未尝试元素与角色统计', () => {
  const dir = path.join(os.tmpdir(), 'eyguard-stateful-coverage');
  const config = { baseUrl: 'http://example.test/', configDir: dir } as unknown as Config;
  const states: ExplorerStateNode[] = [
    { id: 'S1', label: '首页', fingerprint: 'a', url: 'http://example.test/', title: '首页', firstStep: 1, visits: 2, elements: 2, role: 'admin' },
    { id: 'S2', label: '详情', fingerprint: 'b', url: 'http://example.test/detail', title: '详情', firstStep: 2, visits: 1, elements: 2, role: 'admin' },
  ];
  const edges: ExplorerStateEdge[] = [{ from: 'S1', to: 'S2', action: '点击 #go', stepIndex: 1 }];
  const steps: ExplorerStep[] = [
    {
      index: 1, stateId: 'S1', stateLabel: '首页', action: '点击 #go', actionJson: { kind: 'click', selector: '#go' },
      thought: '确定性', ok: true, durationMs: 1, url: 'http://example.test/detail', domFingerprint: 'b',
      change: { urlChanged: true, domChanged: true, visualChanged: true, networkDelta: 0, consoleDelta: 0, newPage: false },
      newState: true, planner: { model: 'deterministic', durationMs: 0, attempts: 0 }, role: 'admin', source: 'deterministic',
    },
    {
      index: 2, stateId: 'S2', stateLabel: '详情', action: '拒绝无效模型目标', actionJson: { kind: 'click', selector: '#ghost' },
      thought: '模型', ok: false, durationMs: 1, url: 'http://example.test/detail', domFingerprint: 'b',
      change: { urlChanged: false, domChanged: false, visualChanged: false, networkDelta: 0, consoleDelta: 0, newPage: false },
      newState: false, error: '模型返回无效目标：模型目标 selector 不在元素快照中：#ghost（未执行，页面未移动）',
      planner: { model: 'model-x', durationMs: 1, attempts: 1 }, role: 'admin',
    },
  ];
  const report = computeStateCoverage({
    config,
    stateful: {
      crawlMode: 'hybrid',
      roles: [{ name: 'admin' }, { name: 'guest' }],
    },
    states,
    steps,
    edges,
    status: 'budget_exhausted',
    reason: '达到 2 步上限',
    finishRequested: false,
    database: { path: '.data/app.sqlite', initialized: true, statements: 1 },
    extraUnreachable: [],
  });
  assert.equal(report.schema, 'eyguard.explore-coverage/1');
  assert.equal(report.crawlMode, 'hybrid');
  assert.equal(report.deterministicSteps, 1);
  assert.equal(report.modelSteps, 1);
  assert.equal(report.statesReached, 2);
  assert.equal(report.transitionsDiscovered, 1);
  assert.equal(report.transitionsAttempted, 2);
  assert.equal(report.availableActions, 4);
  assert.equal(report.attemptedActions, 2);
  assert.equal(report.transitionCoverage, 0.5);
  assert.equal(report.roleCoverage.find((role) => role.role === 'admin')?.states, 2);
  assert.equal(report.roleCoverage.find((role) => role.role === 'guest')?.states, 0);
  assert.ok(report.unreachableReasons.some((item) => item.kind === 'budget_steps'));
  assert.ok(report.unreachableReasons.some((item) => item.kind === 'invalid_model_target'));
  assert.ok(report.unreachableReasons.some((item) => item.kind === 'unattempted_action' && item.stateId === 'S2'));
  assert.equal(report.database?.initialized, true);
  assert.ok(report.boundary.includes('状态/转移覆盖率'));
});

test('E-301 数据库初始化：SQLite 建表/插入成功，坏 SQL 显式失败', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'eyguard-stateful-db-'));
  try {
    const config = { baseUrl: 'http://example.test/', configDir: dir } as unknown as Config;
    const ok = await initializeStatefulDatabase(config, {
      crawlMode: 'deterministic',
      database: {
        sqlitePath: '.data/app.sqlite',
        initSql: ['CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT)', "INSERT INTO users (name) VALUES ('alice')"],
      },
    });
    assert.equal(ok?.initialized, true);
    assert.equal(ok?.statements, 2);
    const require = createRequire(import.meta.url);
    const { DatabaseSync } = require('node:sqlite') as {
      DatabaseSync: new (file: string) => { prepare: (sql: string) => { get: () => { count: number } }; close: () => void };
    };
    const db = new DatabaseSync(path.join(dir, '.data', 'app.sqlite'));
    try {
      const row = db.prepare('SELECT COUNT(*) AS count FROM users').get();
      assert.equal(row.count, 1);
    } finally {
      db.close();
    }
    const bad = await initializeStatefulDatabase(config, {
      crawlMode: 'deterministic',
      database: { sqlitePath: '.data/app.sqlite', initSql: ['DROP TABLE missing_table'] },
    });
    assert.equal(bad?.initialized, false);
    assert.match(bad?.error ?? '', /missing_table/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
