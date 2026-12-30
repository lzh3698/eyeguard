import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

import { renderHtml } from '../src/report/html.js';
import { renderMarkdown } from '../src/report/markdown.js';
import {
  renderGates as renderMarkdownGates,
  renderReviewCompleteness as renderMarkdownReviewCompleteness,
  renderReviewCoverage as renderMarkdownReviewCoverage,
  renderSecurity as renderMarkdownSecurity,
} from '../src/report/partials/markdown/run.js';
import { renderExplore as renderMarkdownExplore } from '../src/report/partials/markdown/explore.js';
import { renderExplore as renderHtmlExplore } from '../src/report/partials/html/explore.js';
import {
  renderGates as renderHtmlGates,
  renderReviewCompleteness as renderHtmlReviewCompleteness,
  renderReviewCoverage as renderHtmlReviewCoverage,
  renderSecurity as renderHtmlSecurity,
} from '../src/report/partials/html/run.js';
import { renderConsoleSummary } from '../src/report/summary.js';
import { buildReviewReport } from '../src/report/review.js';
import type { RunResult } from '../src/types.js';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const fixtureDir = path.join(root, 'test/fixtures/report');
const hashFile = path.join(fixtureDir, 'result-variant-hashes.json');
const update = process.env.UPDATE_GOLDEN === '1';

interface Op {
  op: 'set' | 'del';
  path: string;
  value?: unknown;
}

interface Variant {
  name: string;
  ops: Op[];
}

type Hashes = Record<string, { markdown: string; html: string; summary: string; review: string }>;

const base = JSON.parse(readFileSync(path.join(fixtureDir, 'rich.json'), 'utf8')) as RunResult;
const variants = JSON.parse(readFileSync(path.join(fixtureDir, 'result-variants.json'), 'utf8')) as Variant[];

function applyOps(source: RunResult, ops: Op[]): RunResult {
  const clone = JSON.parse(JSON.stringify(source)) as Record<string, unknown>;
  for (const op of ops) {
    const parts = op.path.split('.');
    let target = clone;
    for (let index = 0; index < parts.length - 1; index += 1) {
      const key = parts[index]!;
      if (target[key] === undefined || target[key] === null) target[key] = {};
      target = target[key] as Record<string, unknown>;
    }
    const last = parts[parts.length - 1]!;
    if (op.op === 'del') delete target[last];
    else target[last] = op.value;
  }
  return clone as unknown as RunResult;
}

function digest(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function renderAll(result: RunResult): Hashes[string] {
  const review = buildReviewReport({
    project: result.project,
    type: result.type,
    scenes: result.scenes,
    jointScenarios: result.joint?.scenarios,
    explore: result.explore,
    spec: result.spec,
  });
  return {
    markdown: digest(renderMarkdown(result)),
    html: digest(renderHtml(result)),
    // 摘要包含 path.join(runDir, ...)，Windows 为反斜杠、Linux 为斜杠；哈希前统一为 POSIX 分隔符。
    summary: digest(renderConsoleSummary(result, '<workspace>/.eyeguard/runs/rich').replace(/\\/g, '/')),
    review: digest(JSON.stringify(review)),
  };
}

test('结果分支样例：每个变体的 Markdown/HTML/摘要/复核输出哈希稳定', () => {
  assert.ok(variants.length > 0, '缺少结果分支样例');
  const next: Hashes = {};
  const known = existsSync(hashFile) ? (JSON.parse(readFileSync(hashFile, 'utf8')) as Hashes) : {};
  const mismatches: string[] = [];

  for (const variant of variants) {
    const hashes = renderAll(applyOps(base, variant.ops));
    next[variant.name] = hashes;
    if (update) continue;
    for (const key of ['markdown', 'html', 'summary', 'review'] as const) {
      if (known[variant.name]?.[key] !== hashes[key]) mismatches.push(`${variant.name}:${key}`);
    }
  }

  if (update) {
    writeFileSync(hashFile, `${JSON.stringify(next, null, 2)}\n`, 'utf8');
    return;
  }
  assert.deepEqual(mismatches, [], `结果分支输出漂移（UPDATE_GOLDEN=1 可确认更新）：${mismatches.join('；')}`);
});

test('结果分支样例：摘要包含项目名且变体名唯一', () => {
  const names = new Set(variants.map((variant) => variant.name));
  assert.equal(names.size, variants.length, '变体名必须唯一');
  for (const variant of variants) {
    const result = applyOps(base, variant.ops);
    const summary = renderConsoleSummary(result, '<workspace>/.eyeguard/runs/rich');
    assert.ok(summary.includes('火眼 EyeGuard'), `${variant.name} 的摘要缺少标题`);
  }
});

interface ReviewSectionSnapshotCase {
  name: string;
  ops: Op[];
  expected: {
    mdSecurity: string;
    mdCoverage: string;
    mdCompleteness: string;
    mdGates: string;
    htmlSecurity: string;
    htmlCoverage: string;
    htmlCompleteness: string;
    htmlGates: string;
  };
}

test('E-602 报告部分片段：审查覆盖/完备性/安全发现全部字段与默认/禁用分支快照', () => {
  const snapshotFile = path.join(fixtureDir, 'review-sections-snapshots.json');
  const { cases } = JSON.parse(readFileSync(snapshotFile, 'utf8')) as { cases: ReviewSectionSnapshotCase[] };
  assert.ok(cases.length >= 4);
  for (const entry of cases) {
    const result = applyOps(base, entry.ops);
    assert.deepEqual({
      mdSecurity: renderMarkdownSecurity(result),
      mdCoverage: renderMarkdownReviewCoverage(result),
      mdCompleteness: renderMarkdownReviewCompleteness(result),
      mdGates: renderMarkdownGates(result),
      htmlSecurity: renderHtmlSecurity(result),
      htmlCoverage: renderHtmlReviewCoverage(result),
      htmlCompleteness: renderHtmlReviewCompleteness(result),
      htmlGates: renderHtmlGates(result),
    }, entry.expected, `${entry.name} 的审查覆盖/完备性/安全片段输出漂移`);
  }
  const fullResult = applyOps(base, cases.find((item) => item.name === 'full')!.ops);
  const fullMarkdown = renderMarkdown(fullResult);
  const fullHtml = renderHtml(fullResult);
  assert.ok(fullMarkdown.includes('## 审查覆盖矩阵') && fullMarkdown.includes('## 审查完备性门禁'));
  assert.ok(fullHtml.includes('审查覆盖矩阵') && fullHtml.includes('审查完备性门禁'));
  const disabledResult = applyOps(base, cases.find((item) => item.name === 'disabled')!.ops);
  assert.ok(!renderMarkdown(disabledResult).includes('## 审查覆盖矩阵'));
  assert.ok(!renderMarkdown(disabledResult).includes('## 审查完备性门禁'));
  assert.ok(!renderHtml(disabledResult).includes('审查完备性门禁'));
});

test('E-602 报告部分片段：探索状态覆盖/混沌/Bug/历史/策略与录屏分支快照', () => {
  const snapshotFile = path.join(fixtureDir, 'explore-sections-snapshots.json');
  const { cases } = JSON.parse(readFileSync(snapshotFile, 'utf8')) as {
    cases: Array<{ name: string; ops: Op[]; expected: { mdExplore: string; htmlExplore: string } }>;
  };
  assert.ok(cases.length >= 4);
  for (const entry of cases) {
    const result = applyOps(base, entry.ops);
    assert.deepEqual({
      mdExplore: renderMarkdownExplore(result),
      htmlExplore: renderHtmlExplore(result),
    }, entry.expected, `${entry.name} 的探索片段输出漂移`);
  }
});
