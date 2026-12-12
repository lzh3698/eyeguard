import test from 'node:test';
import assert from 'node:assert/strict';

import { compileScene } from '../src/checks/compiler.js';
import type { SceneConfig } from '../src/types.js';

function compileTexts(texts: string[]): ReturnType<typeof compileScene> {
  const scene = {
    name: 'phrase',
    actions: [],
    checks: texts.map((text) => ({ type: 'deterministic', text })),
  } as unknown as SceneConfig;
  return compileScene(scene);
}

test('内置短语：否定式“无资源 404”编译为网络失败检查', () => {
  const [check] = compileTexts(['无资源 404']);
  assert.equal(check?.kind, 'no_network_failures');
});

test('内置短语：肯定/容忍式“资源 404”不应被误编译为网络失败检查', () => {
  const [check] = compileTexts(['资源 404 可接受']);
  assert.equal(check?.kind, 'uncompiled');
  assert.match((check as { reason?: string }).reason ?? '', /无法|不在内置短语/);
});

test('内置短语：带前后文的否定式仍能识别', () => {
  const [check] = compileTexts(['页面不应出现资源 404']);
  assert.equal(check?.kind, 'no_network_failures');
});

test('内置短语：“no 404”仍编译为网络失败检查', () => {
  const [check] = compileTexts(['no 404']);
  assert.equal(check?.kind, 'no_network_failures');
});
