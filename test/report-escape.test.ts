import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

import { renderHtml } from '../src/report/html.js';
import { renderMarkdown } from '../src/report/markdown.js';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const fixtureDir = path.join(root, 'test/fixtures/report');
const samples = ['api', 'cli', 'web'];

const PAYLOAD = '<script>alert("pwn")</script><img src=x onerror=alert(1)>"\'&\u202E\u0000';

function loadSample(sample = 'web'): any {
  return JSON.parse(readFileSync(path.join(fixtureDir, `${sample}.json`), 'utf8')) as any;
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/** 将所有字符串替换为攻击载荷，验证任何自由文本出口都经过转义。 */
function mapStrings(value: unknown, replace: (text: string) => string): unknown {
  if (typeof value === 'string') return replace(value);
  if (Array.isArray(value)) return value.map((item) => mapStrings(item, replace));
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) out[key] = mapStrings(item, replace);
    return out;
  }
  return value;
}

function assertEscapedHtml(html: string): void {
  assert.ok(!html.toLowerCase().includes('<script'), 'HTML 不应包含原始 <script>');
  assert.ok(!html.toLowerCase().includes('<img src=x'), 'HTML 不应包含注入的 <img>');
  assert.ok(html.includes('&lt;script'), 'HTML 应保留转义后的载荷文本');
  assert.ok(!html.includes('\u202E'), 'HTML 不应保留双向文本控制符');
  assert.ok(!html.includes('\u0000'), 'HTML 不应保留 NUL 字符');
}

function assertEscapedMarkdown(markdown: string): void {
  assert.ok(!markdown.toLowerCase().includes('<script'), 'Markdown 预览不应包含原始 <script>');
  assert.ok(!markdown.toLowerCase().includes('<img src=x'), 'Markdown 预览不应包含注入的 <img>');
  assert.ok(markdown.includes('&lt;script'), 'Markdown 应保留转义后的载荷文本');
  assert.ok(!markdown.includes('\u202E'), 'Markdown 不应保留双向文本控制符');
  assert.ok(!markdown.includes('\u0000'), 'Markdown 不应保留 NUL 字符');
}

test('报告转义：所有字符串字段注入 HTML/控制符载荷后不产生可执行标签', () => {
  const result = mapStrings(loadSample('web'), () => PAYLOAD);
  const html = renderHtml(result as never);
  const markdown = renderMarkdown(result as never);

  assertEscapedHtml(html);
  assertEscapedMarkdown(markdown);
});

test('报告转义：自由文本与属性上下文都按实体转义', () => {
  const result = clone(loadSample('web')) as any;
  result.project = PAYLOAD;
  result.verdictLabel = PAYLOAD;
  result.reasons = [PAYLOAD];
  result.adapter.name = PAYLOAD;
  result.adapter.reliability_notes = [PAYLOAD];
  result.adapter.human_in_loop = [PAYLOAD];
  result.review.boundary = PAYLOAD;
  result.review.unmatchedSamples = [PAYLOAD];
  result.coverage.notes = [PAYLOAD];
  result.scenes[0].name = PAYLOAD;
  result.scenes[0].reasons = [PAYLOAD];
  result.scenes[0].error = PAYLOAD;
  result.scenes[0].checks[0].description = PAYLOAD;
  result.scenes[0].checks[0].detail = PAYLOAD;
  result.scenes[0].actions[0].action = PAYLOAD;
  result.scenes[0].diff.message = PAYLOAD;
  result.scenes[0].baseline.message = PAYLOAD;
  result.scenes[0].screenshots = [`x" onmouseover="alert(1)`];
  result.scenes[0].currentImage = `x" onmouseover="alert(1)`;

  const html = renderHtml(result);
  const markdown = renderMarkdown(result);

  assertEscapedHtml(html);
  assertEscapedMarkdown(markdown);
  assert.ok(html.includes('&quot; onmouseover=&quot;alert(1)'), '属性值应被实体转义');
  assert.ok(!html.includes('" onmouseover="alert(1)"'), '属性值不应突破引号');
});

test('报告转义：超长文本可渲染且不截断为无效结构', () => {
  const result = clone(loadSample('web')) as any;
  const longText = `${'A'.repeat(50_000)}<script>alert(1)</script>`;
  result.project = longText;
  result.reasons = [longText];
  result.scenes[0].reasons = [longText];
  result.scenes[0].checks[0].description = longText;

  const html = renderHtml(result);
  const markdown = renderMarkdown(result);

  assert.ok(html.length > 50_000);
  assert.ok(markdown.length > 50_000);
  assertEscapedHtml(html);
  assertEscapedMarkdown(markdown);
});

test('报告兼容：空字段不抛错且不输出 undefined', () => {
  const result = clone(loadSample('web')) as any;
  result.project = '';
  result.runId = '';
  result.reasons = [];
  result.adapter.reliability_notes = [];
  result.adapter.human_in_loop = [];
  result.review.unmatchedSamples = [];
  result.coverage.notes = [];
  result.scenes[0].reasons = [];
  result.scenes[0].screenshots = [];

  const html = renderHtml(result);
  const markdown = renderMarkdown(result);

  assert.ok(html.length > 0);
  assert.ok(markdown.length > 0);
  assert.ok(!html.includes('undefined'), 'HTML 不应把空字段渲染成 undefined');
  assert.ok(!markdown.includes('undefined'), 'Markdown 不应把空字段渲染成 undefined');
});

test('报告兼容：旧 schema 缺少 cost.unpricedCalls 时输出与当前 schema 一致', () => {
  for (const sample of samples) {
    const current = loadSample(sample);
    const legacy = clone(current) as any;
    delete legacy.cost.unpricedCalls;

    assert.equal(renderHtml(legacy), renderHtml(current), `${sample}.html 旧 schema 输出漂移`);
    assert.equal(renderMarkdown(legacy), renderMarkdown(current), `${sample}.md 旧 schema 输出漂移`);
    assert.ok(!renderHtml(legacy).includes('undefined'), `${sample}.html 不应出现 undefined`);
    assert.ok(!renderMarkdown(legacy).includes('undefined'), `${sample}.md 不应出现 undefined`);
  }
});

test('报告一致性：HTML 与 Markdown 都包含项目、运行 ID、场景与判定', () => {
  for (const sample of samples) {
    const result = loadSample(sample) as any;
    const html = renderHtml(result);
    const markdown = renderMarkdown(result);

    assert.ok(html.includes(result.project), `${sample}.html 缺少项目名`);
    assert.ok(markdown.includes(result.project), `${sample}.md 缺少项目名`);
    assert.ok(html.includes(result.runId), `${sample}.html 缺少运行 ID`);
    assert.ok(markdown.includes(result.runId), `${sample}.md 缺少运行 ID`);
    assert.ok(html.includes(result.verdictLabel), `${sample}.html 缺少判定标签`);
    assert.ok(markdown.includes(result.verdictLabel), `${sample}.md 缺少判定标签`);
    for (const scene of result.scenes) {
      assert.ok(html.includes(scene.name), `${sample}.html 缺少场景 ${scene.name}`);
      assert.ok(markdown.includes(scene.name), `${sample}.md 缺少场景 ${scene.name}`);
    }
  }
});
