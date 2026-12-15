import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { loadConfig } from '../src/config/load.js';
import { runProject } from '../src/run.js';
import { buildTrend, saveTrendReport } from '../src/trend/trend.js';
import { readVisionCache, visionCacheDir, writeVisionCache } from '../src/vision/cache.js';
import type { VisionCheckOutput, VisionProviderConfig } from '../src/types.js';

// D-504：8 个并发 run 同时写 `.eyeguard`。CLI 通道不分配端口，这里覆盖
// 交付物目录、视觉缓存与 trend 聚合；端口回收归真实 web 启动链路（D-302）。
const YAML = `project: concurrent-cli
type: cli
cli:
  cwd: .
gate:
  allow_unknown: false
  require_all_checks_compiled: true
scenes:
  - name: smoke
    actions:
      - exec:
          name: echo
          command: node -e "console.log('concurrent-ok')"
    checks:
      - type: deterministic
        expr: "exitCode === 0 && stdout.includes('concurrent-ok')"
        description: "命令执行成功"
`;

const PROVIDER: VisionProviderConfig = {
  name: 'concurrency-mock',
  kind: 'openai-compatible',
  model: 'mock-vision',
  baseUrl: 'http://127.0.0.1:1',
  timeoutMs: 1000,
  maxTokens: 128,
  temperature: 0,
};

function visionCheck(index: number): VisionCheckOutput {
  return {
    checkId: `check-${index}`,
    verdict: 'pass',
    confidence: 1,
    issues: [],
    summary: `并发缓存条目 ${index}`,
  };
}

async function withProject(run: (config: Awaited<ReturnType<typeof loadConfig>>) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'eyeguard-concurrency-'));
  const file = path.join(dir, 'eyeguard.yaml');
  await writeFile(file, YAML, 'utf8');
  try {
    await run(await loadConfig(file));
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

test('D-504：8 个 run 并发写 .eyeguard 不丢交付物、不交叉污染', async () => {
  await withProject(async (config) => {
    const total = 8;
    const outputs = await Promise.all(
      Array.from({ length: total }, () => runProject(config)),
    );

    const runIds = new Set(outputs.map((output) => output.result.runId));
    assert.equal(runIds.size, total, '并发运行出现重复 runId');
    const dirs = new Set(outputs.map((output) => output.runDir));
    assert.equal(dirs.size, total, '并发运行复用了同一个运行目录');

    for (const { result, runDir } of outputs) {
      assert.equal(path.basename(runDir), result.runId, '运行目录名与 runId 不一致');
      for (const relative of [
        result.artifacts.resultJson,
        result.artifacts.reportMd,
        result.artifacts.reportHtml,
        result.artifacts.configSnapshot,
      ]) {
        const text = await readFile(path.join(runDir, relative), 'utf8');
        assert.ok(text.length > 0, `${result.runId} 的 ${relative} 为空`);
      }
      const persisted = JSON.parse(await readFile(path.join(runDir, 'result.json'), 'utf8')) as { runId: string; project: string };
      assert.equal(persisted.runId, result.runId, 'result.json 与返回值 runId 不一致');
      assert.equal(persisted.project, 'concurrent-cli');
    }

    const firstRun = outputs[0];
    assert.ok(firstRun, '并发运行没有返回结果');
    const runsRoot = path.dirname(firstRun.runDir);
    const entries = (await readdir(runsRoot, { withFileTypes: true }))
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name);
    assert.equal(entries.length, total, `.eyeguard/runs 目录数应为 ${total}，实际 ${entries.length}`);
    assert.deepEqual(new Set(entries), runIds, '.eyeguard/runs 与返回的 runId 集合不一致');
  });
});

test('D-504：8 个并发视觉缓存写入全部可读，清理后文件仍可解析', async () => {
  await withProject(async (config) => {
    const total = 8;
    await Promise.all(
      Array.from({ length: total }, (_, index) => writeVisionCache(
        config,
        `concurrent-key-${index}`,
        PROVIDER,
        [visionCheck(index)],
      )),
    );

    for (let index = 0; index < total; index += 1) {
      const cached = await readVisionCache(config, `concurrent-key-${index}`);
      assert.ok(cached, `缓存键 concurrent-key-${index} 丢失`);
      assert.equal(cached.length, 1);
      const entry = cached[0];
      assert.ok(entry, '缓存条目为空');
      assert.equal(entry.checkId, `check-${index}`, '缓存条目发生交叉污染');
      assert.equal(entry.summary, `并发缓存条目 ${index}`);
    }

    const files = (await readdir(visionCacheDir(config))).filter((name) => name.endsWith('.json'));
    assert.equal(files.length, total, `缓存文件数应为 ${total}，实际 ${files.length}`);
    for (const file of files) {
      JSON.parse(await readFile(path.join(visionCacheDir(config), file), 'utf8'));
    }
  });
});

test('D-504：8 个趋势构建覆盖全部运行，趋势产物并发保存后仍可解析', async () => {
  await withProject(async (config) => {
    const total = 8;
    await Promise.all(Array.from({ length: total }, () => runProject(config)));

    const reports = await Promise.all(Array.from({ length: total }, () => buildTrend(config)));
    for (const report of reports) {
      assert.equal(report.window.scanned, total, `趋势扫描运行数应为 ${total}，实际 ${report.window.scanned}`);
      assert.equal(report.window.runs, total, `趋势窗口运行数应为 ${total}，实际 ${report.window.runs}`);
      assert.equal(report.summary.passedRuns, total, '全部通过的运行应计入 passedRuns');
    }

    await Promise.all(reports.map((report) => saveTrendReport(config, report)));
    const trendFile = path.join(config.configDir, '.eyeguard', 'trends', `${config.project}.json`);
    const persisted = JSON.parse(await readFile(trendFile, 'utf8')) as {
      window: { runs: number; scanned: number };
      summary: { passedRuns: number };
    };
    assert.equal(persisted.window.runs, total, '并发保存后的趋势报告丢运行记录');
    assert.equal(persisted.window.scanned, total);
    assert.equal(persisted.summary.passedRuns, total);
    const markdown = await readFile(path.join(config.configDir, '.eyeguard', 'trends', `${config.project}.md`), 'utf8');
    assert.match(markdown, /concurrent-cli/);
    assert.ok(markdown.includes(`最近 ${total} 次运行`), '趋势 Markdown 未反映全部运行');
  });
});
