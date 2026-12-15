#!/usr/bin/env node
// D-504 跨进程并发校验：N 个独立 CLI 进程同时运行同一项目，写同一个 .eyeguard。
// 单进程内的并发由 test/run-concurrency.test.ts 覆盖；本脚本补跨进程文件系统竞争。
//
// 用法：node scripts/check-concurrency.mjs --runs 8
// 前置：node node_modules/typescript/bin/tsc -p tsconfig.json
import { mkdtemp, writeFile, readdir, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

const runs = parseRuns(process.argv.slice(2));
const project = 'cross-cli';
const YAML = `project: ${project}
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
          command: node -e "console.log('cross-ok')"
    checks:
      - type: deterministic
        expr: "exitCode === 0 && stdout.includes('cross-ok')"
        description: "命令执行成功"
`;

const dir = await mkdtemp(path.join(os.tmpdir(), 'eyeguard-cross-'));
const configFile = path.join(dir, 'eyeguard.yaml');
await writeFile(configFile, YAML, 'utf8');
const cli = path.resolve('dist/cli/index.js');

const started = Date.now();
const results = await Promise.all(
  Array.from({ length: runs }, () => new Promise((resolve) => {
    const child = spawn(process.execPath, [cli, 'run', project, '--config', configFile], {
      cwd: dir,
      windowsHide: true,
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('close', (code) => resolve({ code, stdout, stderr }));
  })),
);

const runsDir = path.join(dir, '.eyeguard', 'runs');
const names = (await readdir(runsDir, { withFileTypes: true }))
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name);
let valid = 0;
for (const name of names) {
  try {
    const result = JSON.parse(await readFile(path.join(runsDir, name, 'result.json'), 'utf8'));
    if (result.runId === name && result.project === project && result.verdict === 'pass') valid += 1;
  } catch {
    // 解析失败计入无效结果，下面统一报错
  }
}

const failed = results.filter((item) => item.code !== 0);
const summary = {
  runs,
  elapsedMs: Date.now() - started,
  exitCodes: results.map((item) => item.code),
  failingStderr: failed.map((item) => item.stderr.slice(0, 300)),
  runDirs: names.length,
  uniqueRunDirs: new Set(names).size,
  validResults: valid,
};
console.log(JSON.stringify(summary, null, 2));

await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });

if (
  failed.length > 0
  || summary.uniqueRunDirs !== runs
  || summary.runDirs !== runs
  || summary.validResults !== runs
) {
  console.error(`[check-concurrency] 失败：期望 ${runs} 个有效运行，实际 ${summary.validResults}`);
  process.exitCode = 1;
}

function parseRuns(argv) {
  let value = 8;
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--runs') {
      value = Number(argv[i + 1]);
      i += 1;
    } else {
      throw new Error(`未知参数：${argv[i]}`);
    }
  }
  if (!Number.isSafeInteger(value) || value < 2 || value > 32) {
    throw new Error(`--runs 必须是 2..32 的整数，收到 ${value}`);
  }
  return value;
}
