import test from 'node:test';
import assert from 'node:assert/strict';

import {
  UI_ORACLES_BOUNDARY,
  UI_ORACLES_SOURCE,
  blendColor,
  contrastRatio,
  parseCssColor,
  rectOverlapArea,
  relativeLuminance,
} from '../src/assertions/ui-oracles.js';

test('E-102 UI 预言机纯函数：颜色解析、混合、相对亮度与 WCAG 对比度可复算', () => {
  assert.deepEqual(parseCssColor('rgb(0, 0, 0)'), { r: 0, g: 0, b: 0, a: 1 });
  assert.deepEqual(parseCssColor('rgba(255, 255, 255, 0.5)'), { r: 255, g: 255, b: 255, a: 0.5 });
  assert.deepEqual(parseCssColor('rgb(999, -1, 12, 3)'), { r: 255, g: 0, b: 12, a: 1 });
  assert.equal(parseCssColor('transparent'), null);
  assert.equal(parseCssColor('rgb(a, b, c)'), null);
  assert.deepEqual(blendColor({ r: 0, g: 0, b: 0, a: 0.5 }, { r: 255, g: 255, b: 255, a: 1 }), { r: 128, g: 128, b: 128, a: 1 });
  assert.equal(relativeLuminance({ r: 0, g: 0, b: 0, a: 1 }), 0);
  assert.equal(Number(relativeLuminance({ r: 255, g: 255, b: 255, a: 1 }).toFixed(6)), 1);
  assert.equal(Number(contrastRatio({ r: 0, g: 0, b: 0, a: 1 }, { r: 255, g: 255, b: 255, a: 1 }).toFixed(2)), 21);
  const gray = contrastRatio({ r: 153, g: 153, b: 153, a: 1 }, { r: 255, g: 255, b: 255, a: 1 });
  assert.ok(gray > 2.8 && gray < 2.9);
  assert.equal(rectOverlapArea(
    { left: 0, top: 0, right: 100, bottom: 100 },
    { left: 50, top: 40, right: 150, bottom: 70 },
  ), 50 * 30);
  assert.equal(rectOverlapArea(
    { left: 0, top: 0, right: 100, bottom: 100 },
    { left: 200, top: 200, right: 300, bottom: 300 },
  ), 0);
});

test('E-102 UI 预言机浏览器源码：仅注入客观规则集合，不包含审美评分器', () => {
  assert.match(UI_ORACLES_SOURCE, /globalThis/);
  for (const name of ['overflow', 'overlap', 'truncation', 'hitTargets', 'focusOrder', 'keyboardOperable', 'contrast', 'viewport', 'audit']) {
    assert.ok(UI_ORACLES_SOURCE.includes(`${name}`), `缺少 ${name}`);
  }
  assert.doesNotMatch(UI_ORACLES_SOURCE, /aesthetic|beauty|pretty/i);
  assert.match(UI_ORACLES_BOUNDARY, /不做审美/);
  assert.match(UI_ORACLES_BOUNDARY, /可客观测量/);
});
