import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

import { renderHtml } from '../src/report/html.js';
import { renderMarkdown } from '../src/report/markdown.js';
import type { RunResult, SceneResult } from '../src/types.js';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const fixtureDir = path.join(root, 'test/fixtures/report');
const hashFile = path.join(fixtureDir, 'scene-variant-hashes.json');
const update = process.env.UPDATE_GOLDEN === '1';

interface Variant {
  name: string;
  scene: SceneResult;
}

function loadJson<T>(file: string): T {
  return JSON.parse(readFileSync(file, 'utf8')) as T;
}

const base = loadJson<RunResult>(path.join(fixtureDir, 'rich.json'));
const variants = loadJson<Variant[]>(path.join(fixtureDir, 'scene-variants.json'));

function variantResult(scene: SceneResult): RunResult {
  return { ...base, scenes: [scene] };
}

function digest(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

test('场景分支样例：每个变体的 Markdown/HTML 输出哈希稳定', () => {
  assert.ok(variants.length > 0, '缺少场景分支样例');
  const next: Record<string, { markdown: string; html: string }> = {};
  const mismatches: string[] = [];
  const known = existsSync(hashFile)
    ? loadJson<Record<string, { markdown: string; html: string }>>(hashFile)
    : {};

  for (const variant of variants) {
    const result = variantResult(variant.scene);
    const markdown = digest(renderMarkdown(result));
    const html = digest(renderHtml(result));
    next[variant.name] = { markdown, html };
    if (!update && known[variant.name]?.markdown !== markdown) mismatches.push(`${variant.name}:markdown`);
    if (!update && known[variant.name]?.html !== html) mismatches.push(`${variant.name}:html`);
  }

  if (update) {
    writeFileSync(hashFile, `${JSON.stringify(next, null, 2)}\n`, 'utf8');
    return;
  }
  assert.deepEqual(mismatches, [], `场景分支输出漂移（UPDATE_GOLDEN=1 可确认更新）：${mismatches.join('；')}`);
});

test('场景分支样例：渲染结果包含场景名且非空', () => {
  for (const variant of variants) {
    const result = variantResult(variant.scene);
    const markdown = renderMarkdown(result);
    const html = renderHtml(result);
    assert.ok(markdown.includes(variant.scene.name), `${variant.name} 的 Markdown 缺少场景名`);
    assert.ok(html.includes(variant.scene.name), `${variant.name} 的 HTML 缺少场景名`);
  }
});
