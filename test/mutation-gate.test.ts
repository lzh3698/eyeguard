import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

interface MutationGateModule {
  MODULES: Record<string, { config: string; sources: string[]; tests: string[] }>;
  dependencyClosure: (entries: string[]) => Set<string>;
  selectModules: (files: string[] | null | undefined) => {
    modules: string[];
    full: boolean;
    reason: string;
  };
  validateRegistry: () => string[];
}

async function loadGate(): Promise<MutationGateModule> {
  const url = pathToFileURL(path.resolve('scripts', 'mutation-gate.mjs')).href;
  return await import(url) as MutationGateModule;
}

function runGate(args: string[]) {
  return spawnSync(process.execPath, [path.resolve('scripts', 'mutation-gate.mjs'), ...args], {
    cwd: process.cwd(),
    encoding: 'utf8',
  });
}

test('D-404 变异门禁：按模块依赖闭包选择受影响模块', async () => {
  const gate = await loadGate();
  const all = Object.keys(gate.MODULES).sort();
  assert.deepEqual(all, ['baseline', 'config', 'diff-adapter', 'diff-compare', 'evaluate', 'matrices', 'report', 'run', 'spec', 'verdict-engine']);

  // combination.test.ts 同时导入 verdict/engine 与报告渲染；报告门禁区块经 visibility/zero-silence 依赖 verdict/engine，
  // 因此 engine 变更会保守地带出 matrices、report、run。
  assert.deepEqual(gate.selectModules(['src/verdict/engine.ts']).modules, ['verdict-engine', 'matrices', 'report', 'run']);
  assert.deepEqual(gate.selectModules(['test/adapter-evaluate-branches.test.ts']).modules, ['evaluate']);
  assert.deepEqual(gate.selectModules(['src/diff/adapter.ts']).modules, ['diff-adapter', 'report', 'run']);
  assert.deepEqual(gate.selectModules(['test/diff-adapter-redaction.test.ts']).modules, ['diff-adapter']);
  assert.deepEqual(gate.selectModules(['src/coverage/matrix.ts']).modules, ['matrices', 'run']);
  assert.deepEqual(gate.selectModules(['src/adapters/web.ts']).modules, []);
  assert.equal(gate.selectModules(['src/coverage/matrix.ts']).full, false);
});

test('D-404 变异门禁：共享依赖、全局文件与缺失清单按全量 fail-closed', async () => {
  const gate = await loadGate();

  // src/util.ts 被 engine、evaluate、baseline 与 spec 直接/间接导入；今 matrices 也经测试闭包引用。
  const util = gate.selectModules(['src/util.ts']);
  assert.deepEqual(util.modules, ['verdict-engine', 'matrices', 'evaluate', 'diff-adapter', 'baseline', 'spec', 'report', 'config', 'run']);
  assert.equal(util.full, false);

  // 构建/依赖/配置/门禁脚本变更必须重跑全部模块。
  for (const file of ['package.json', 'package-lock.json', 'tsconfig.test.json', 'stryker.conf.json', 'scripts/mutation-gate.mjs']) {
    const result = gate.selectModules([file]);
    assert.deepEqual(result.modules, ['verdict-engine', 'matrices', 'evaluate', 'diff-compare', 'diff-adapter', 'baseline', 'spec', 'report', 'config', 'run'], file);
    assert.equal(result.full, true, file);
  }

  // 空清单/缺失清单不能当成「无受影响模块」。
  for (const files of [[], null, undefined]) {
    const result = gate.selectModules(files);
    assert.deepEqual(result.modules, ['verdict-engine', 'matrices', 'evaluate', 'diff-compare', 'diff-adapter', 'baseline', 'spec', 'report', 'config', 'run']);
    assert.equal(result.full, true);
    assert.match(result.reason, /fail-closed/);
  }

  // 报告产物变更命中 report；run.ts 依赖报告渲染，因此保守带出 run。
  assert.deepEqual(gate.selectModules(['src/report/partials/html/scene.ts']).modules, ['report', 'run']);
  assert.deepEqual(gate.selectModules(['test/report-review-rules.test.ts']).modules, ['report']);
  assert.deepEqual(gate.selectModules(['src/run.ts']).modules, ['run']);
  assert.deepEqual(gate.selectModules(['src/config/load.ts']).modules, ['baseline', 'spec', 'config', 'run']);

  // 仅文档变更显式跳过并说明原因。
  const docs = gate.selectModules(['docs/README.md', 'README.md', 'CHANGELOG.md']);
  assert.deepEqual(docs.modules, []);
  assert.equal(docs.full, false);
  assert.match(docs.reason, /仅文档变更/);

  // 反斜杠路径归一化；组合测试导入 evaluate，因此同时保守带出 run。
  assert.deepEqual(gate.selectModules(['src\\adapters\\evaluate.ts']).modules, ['evaluate', 'run']);
});

test('D-404 变异门禁：依赖闭包包含传递依赖且注册表与 Stryker 配置一致', async () => {
  const gate = await loadGate();
  const engineClosure = gate.dependencyClosure(['src/verdict/engine.ts']);
  assert.ok(engineClosure.has('src/verdict/engine.ts'));
  assert.ok(engineClosure.has('src/util.ts'));
  assert.ok(engineClosure.has('src/types.ts'));
  const evaluateClosure = gate.dependencyClosure(['src/adapters/evaluate.ts']);
  assert.ok(evaluateClosure.has('src/util.ts'));
  assert.equal(evaluateClosure.has('src/types.ts'), false);

  assert.deepEqual(gate.validateRegistry(), []);
  const checked = runGate(['--check']);
  assert.equal(checked.status, 0, checked.stderr);
  assert.match(checked.stdout, /配置校验通过：10 个模块/);
});

test('D-404 变异门禁 CLI：--affected 支持增量、docs 跳过与缺失清单回退全量', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'eyeguard-mutation-gate-'));
  try {
    const changed = path.join(dir, 'changed.txt');
    await writeFile(changed, 'test/combination.test.ts\r\n', 'utf8');
    const incremental = runGate(['--affected', changed, '--dry-run']);
    assert.equal(incremental.status, 0, incremental.stderr);
    assert.match(incremental.stdout, /选择结果（增量）：matrices, run；/);
    assert.match(incremental.stdout, /dry-run：将运行 matrices, run/);

    const docs = path.join(dir, 'docs.txt');
    await writeFile(docs, 'docs/depth-backlog.md\n', 'utf8');
    const skipped = runGate(['--affected', docs, '--dry-run']);
    assert.equal(skipped.status, 0, skipped.stderr);
    assert.match(skipped.stdout, /选择结果（增量）：无；原因：仅文档变更，跳过变异门禁/);

    const missing = runGate(['--affected', path.join(dir, 'missing.txt'), '--dry-run']);
    assert.equal(missing.status, 0, missing.stderr);
    assert.match(missing.stderr, /变更清单文件不存在/);
    assert.match(missing.stdout, /选择结果（全量）：verdict-engine, matrices, evaluate, diff-compare, diff-adapter, baseline, spec, report, config, run/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
