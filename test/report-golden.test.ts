import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

import { renderHtml } from '../src/report/html.js';
import { renderMarkdown } from '../src/report/markdown.js';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const fixtureDir = path.join(root, 'test/fixtures/report');
const goldenDir = path.join(root, 'test/golden/report');
  const samples = ['api', 'cli', 'web', 'rich'];
const update = process.env.UPDATE_GOLDEN === '1';

function nonEmptyLines(file: string): number {
  return readFileSync(file, 'utf8')
    .split(/\r?\n/)
    .filter((line) => line.trim().length > 0).length;
}

test('报告样例的 Markdown/HTML 输出逐字节可复现', () => {
  const mismatches: string[] = [];

  for (const sample of samples) {
    const fixture = path.join(fixtureDir, `${sample}.json`);
    assert.ok(existsSync(fixture), `缺少报告样例：${fixture}`);
    const result = JSON.parse(readFileSync(fixture, 'utf8'));

    for (const [extension, render] of [
      ['html', renderHtml],
      ['md', renderMarkdown],
    ] as const) {
      const golden = path.join(goldenDir, `${sample}.${extension}`);
      const actual = render(result);
      if (update) {
        writeFileSync(golden, actual);
        continue;
      }
      assert.ok(existsSync(golden), `缺少 golden 文件：${golden}`);
      // Git 在 Windows 上可能按 core.autocrlf 检出 CRLF，而渲染结果固定用 LF；
      // 逐字节比对前统一换行，避免把检出设置当成报告漂移。
      const expected = readFileSync(golden, 'utf8').replace(/\r\n/g, '\n');
      const actualNormalized = actual.replace(/\r\n/g, '\n');
      if (expected !== actualNormalized) {
        let offset = 0;
        while (offset < expected.length && expected[offset] === actualNormalized[offset]) offset += 1;
        mismatches.push(
          `${sample}.${extension}: 第 ${offset} 个字符起不一致，` +
            `期望 ${JSON.stringify(expected.slice(offset, offset + 60))}，` +
            `实际 ${JSON.stringify(actualNormalized.slice(offset, offset + 60))}`,
        );
      }
    }
  }

  assert.deepEqual(mismatches, [], `报告输出漂移（设置 UPDATE_GOLDEN=1 可确认更新）：\n${mismatches.join('\n')}`);
});

test('报告模板已拆入 partials，入口文件保持薄壳', () => {
  for (const flavor of ['html', 'markdown']) {
    const directory = path.join(root, 'src/report/partials', flavor);
    assert.ok(existsSync(directory), `缺少 partials 目录：${directory}`);
    const files = readdirSync(directory)
      .filter((name) => name.endsWith('.ts'))
      .sort();
    assert.deepEqual(files, ['common.ts', 'document.ts', 'explore.ts', 'run.ts', 'scene.ts']);

    const shell = path.join(root, 'src/report', `${flavor}.ts`);
    assert.ok(nonEmptyLines(shell) <= 3, `${flavor}.ts 应保持薄壳，当前 ${nonEmptyLines(shell)} 行`);

    for (const file of files) {
      assert.ok(
        nonEmptyLines(path.join(directory, file)) <= 700,
        `partials/${flavor}/${file} 超过 700 行，应继续拆分`,
      );
    }
  }
});
