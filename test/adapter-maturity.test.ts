import test from 'node:test';
import assert from 'node:assert/strict';

import {
  ADAPTER_MATURITY,
  adapterDeclaration,
  adapterMaturityLabel,
  listAdapters,
  renderAdapterTable,
} from '../src/adapters/registry.js';
import type { AdapterId } from '../src/types.js';

test('每个适配器都声明成熟度，stable 集合固定为 web/api/cli/library', () => {
  const adapters = listAdapters();
  assert.equal(adapters.length, 9);

  for (const adapter of adapters) {
    assert.ok(
      ['stable', 'beta', 'experimental'].includes(adapter.maturity),
      `${adapter.id} 缺少合法成熟度：${String(adapter.maturity)}`,
    );
  }

  const stable = adapters
    .filter((adapter) => adapter.maturity === 'stable')
    .map((adapter) => adapter.id)
    .sort();
  assert.deepEqual(stable, ['api', 'cli', 'library', 'web']);

  const experimental = adapters
    .filter((adapter) => adapter.maturity === 'experimental')
    .map((adapter) => adapter.id)
    .sort();
  assert.deepEqual(experimental, ['game2d', 'game3d']);
});

test('adapterDeclaration 带 maturity，且与注册表一致', () => {
  for (const adapter of listAdapters()) {
    const declaration = adapterDeclaration(adapter.id as AdapterId);
    assert.equal(declaration.maturity, adapter.maturity, `${adapter.id} maturity 不一致`);
    assert.equal(declaration.reliability, adapter.reliability, `${adapter.id} reliability 不一致`);
    assert.ok(declaration.reliability_notes.length > 0, `${adapter.id} 缺可靠性说明`);
  }
});

test('成熟度标签固定：stable=稳定 / beta=测试中 / experimental=实验性', () => {
  assert.equal(adapterMaturityLabel('stable'), '稳定');
  assert.equal(adapterMaturityLabel('beta'), '测试中');
  assert.equal(adapterMaturityLabel('experimental'), '实验性');
  assert.deepEqual(ADAPTER_MATURITY.embedded, 'beta');
  assert.deepEqual(ADAPTER_MATURITY.perf, 'beta');
  assert.deepEqual(ADAPTER_MATURITY.desktop, 'beta');
});

test('适配器清单渲染成熟度与可靠性，不丢字段', () => {
  const table = renderAdapterTable();
  for (const adapter of listAdapters()) {
    assert.ok(table.includes(`${adapter.id} ·`), `清单缺少适配器 ${adapter.id}`);
    assert.ok(
      table.includes(`成熟度 ${adapterMaturityLabel(adapter.maturity)}（${adapter.maturity}）`),
      `${adapter.id} 未渲染成熟度`,
    );
    assert.ok(table.includes(`可靠性 ${adapter.reliability}`), `${adapter.id} 未渲染可靠性`);
  }
});
