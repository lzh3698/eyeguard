import test from 'node:test';
import assert from 'node:assert/strict';
import { parseExplorerStateful } from '../src/config/explorer-stateful.js';
import { ConfigError } from '../src/config/primitives.js';

test('E-301 stateful 配置解析完整字段与驼峰别名', () => {
  const parsed = parseExplorerStateful({
    crawl_mode: 'hybrid',
    start_path: '/login',
    fill_values: { '#email': 'a@example.test' },
    session: {
      storage_state: 'state.json',
      cookies: [
        { name: 'sid', value: 'v1', domain: 'example.test', path: '/', httpOnly: true, secure: true, sameSite: 'Lax' },
        { name: 'theme', value: 'dark', url: 'http://example.test/', same_site: 'Strict' },
      ],
      localStorage: { theme: 'dark' },
    },
    roles: [
      { name: 'admin', start_path: '/admin', cookies: [{ name: 'role', value: 'admin', url: 'http://example.test/' }] },
      { name: 'guest', localStorage: { theme: 'light' } },
    ],
    database: { sqlite_path: 'app.db', init_sql: ['CREATE TABLE t (id INTEGER)'] },
    flows: [
      {
        name: 'login',
        steps: [
          { type: 'click', selector: '#submit' },
          { type: 'dblclick', selector: '#row' },
          { type: 'fill', selector: '#user' },
          { type: 'fill', selector: '#pass', value: 'secret' },
          { kind: 'press', key: 'Enter' },
          { type: 'scroll', direction: 'down', amount: 300 },
          { type: 'scroll' },
          { type: 'wait', ms: 0 },
          { type: 'goto', url: '/home' },
          { type: 'finish' },
        ],
      },
    ],
  });
  assert.ok(parsed);
  assert.equal(parsed!.crawlMode, 'hybrid');
  assert.equal(parsed!.startPath, '/login');
  assert.deepEqual(parsed!.fillValues, { '#email': 'a@example.test' });
  assert.equal(parsed!.session?.cookies?.[0]?.sameSite, 'Lax');
  assert.equal(parsed!.session?.cookies?.[0]?.httpOnly, true);
  assert.equal(parsed!.session?.cookies?.[0]?.secure, true);
  assert.equal(parsed!.session?.cookies?.[0]?.path, '/');
  assert.equal(parsed!.session?.cookies?.[1]?.sameSite, 'Strict');
  assert.deepEqual(parsed!.session?.localStorage, { theme: 'dark' });
  assert.equal(parsed!.roles?.[0]?.startPath, '/admin');
  assert.equal(parsed!.roles?.[1]?.name, 'guest');
  assert.deepEqual(parsed!.database, { sqlitePath: 'app.db', initSql: ['CREATE TABLE t (id INTEGER)'] });
  assert.equal(parsed!.flows?.[0]?.steps.length, 10);
  assert.deepEqual(parsed!.flows?.[0]?.steps[2], { kind: 'fill', selector: '#user', value: '' });
  assert.deepEqual(parsed!.flows?.[0]?.steps[4], { kind: 'press', key: 'Enter' });
  assert.deepEqual(parsed!.flows?.[0]?.steps[6], { kind: 'scroll', amount: 600 });
  assert.deepEqual(parsed!.flows?.[0]?.steps[7], { kind: 'wait', ms: 0 });
  assert.equal(parseExplorerStateful({ crawl_mode: 'deterministic', fillValues: { '#a': 'b' } })!.fillValues?.['#a'], 'b');
  assert.equal(parseExplorerStateful({ crawlMode: 'model', database: { sqlitePath: 'x.db', initSql: null } })!.database?.sqlitePath, 'x.db');
  assert.deepEqual(parseExplorerStateful({ fill_values: null })!.fillValues, {});
  assert.equal(parseExplorerStateful(undefined), undefined);
  assert.equal(parseExplorerStateful(null), undefined);
});

test('E-301 stateful 配置解析对非法字段失败闭合', () => {
  assert.throws(() => parseExplorerStateful('bad'), ConfigError);
  assert.throws(() => parseExplorerStateful({ crawl_mode: 'fast' }), /crawl_mode/);
  assert.throws(() => parseExplorerStateful({ start_path: '   ' }), /start_path/);
  assert.throws(() => parseExplorerStateful({ fill_values: 'bad' }), /fill_values 必须是对象/);
  assert.throws(() => parseExplorerStateful({ fill_values: { ' ': 'x' } }), /键不能为空/);
  assert.throws(() => parseExplorerStateful({ session: 'bad' }), /session 必须是对象/);
  assert.throws(() => parseExplorerStateful({ session: { storage_state: 'a\0b' } }), /storage_state 非法/);
  assert.throws(() => parseExplorerStateful({ session: { cookies: 'bad' } }), /cookies 必须是数组/);
  assert.throws(() => parseExplorerStateful({ session: { cookies: ['bad'] } }), /cookies\[0\] 必须是对象/);
  assert.throws(() => parseExplorerStateful({ session: { cookies: [{ name: 'a', value: 'b' }] } }), /url 或 domain/);
  assert.throws(
    () => parseExplorerStateful({ session: { cookies: [{ name: 'a', value: 'b', url: 'http://x.test', sameSite: 'Bad' }] } }),
    /sameSite/,
  );
  assert.throws(() => parseExplorerStateful({ roles: 'bad' }), /roles 必须是数组/);
  assert.throws(() => parseExplorerStateful({ roles: ['bad'] }), /roles\[0\] 必须是对象/);
  assert.throws(() => parseExplorerStateful({ roles: [{ name: 'a' }, { name: 'a' }] }), /重复/);
  assert.throws(() => parseExplorerStateful({ database: 'bad' }), /database 必须是对象/);
  assert.throws(() => parseExplorerStateful({ database: { sqlite_path: 'x.db', init_sql: 'bad' } }), /init_sql 必须是字符串数组/);
  assert.throws(() => parseExplorerStateful({ database: { sqlite_path: 'x.db', init_sql: ['  '] } }), /init_sql\[0\]/);
  assert.throws(() => parseExplorerStateful({ flows: 'bad' }), /flows 必须是数组/);
  assert.throws(() => parseExplorerStateful({ flows: ['bad'] }), /flows\[0\] 必须是对象/);
  assert.throws(() => parseExplorerStateful({ flows: [{ name: 'a', steps: [{ type: 'finish' }] }, { name: 'a', steps: [{ type: 'finish' }] }] }), /重复/);
  assert.throws(() => parseExplorerStateful({ flows: [{ name: 'a', steps: [] }] }), /steps 必须是非空数组/);
  assert.throws(() => parseExplorerStateful({ flows: [{ name: 'a', steps: ['bad'] }] }), /steps\[0\] 必须是对象/);
  assert.throws(() => parseExplorerStateful({ flows: [{ name: 'a', steps: [{ type: 'unknown' }] }] }), /不支持/);
  assert.throws(() => parseExplorerStateful({ flows: [{ name: 'a', steps: [{ type: 'scroll', direction: 'left' }] }] }), /direction/);
  assert.throws(() => parseExplorerStateful({ flows: [{ name: 'a', steps: [{ type: 'scroll', amount: 0 }] }] }), /amount 必须是正数/);
  assert.throws(() => parseExplorerStateful({ flows: [{ name: 'a', steps: [{ type: 'wait', ms: -1 }] }] }), /ms 必须是非负数/);
});
