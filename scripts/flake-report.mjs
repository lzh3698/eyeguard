#!/usr/bin/env node
// E-603 flaky 率统计报告：读取验收运行器持久化的运行记录，确定性复算 flaky 率/重试率/失败与超时分布。
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  FLAKE_SUMMARY_SCHEMA,
  formatFlakeSummary,
  readFlakeRuns,
  summarizeFlakeRuns,
} from './lib/flake-governance.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function parseArgs(argv) {
  const args = {
    dir: path.join(root, '.tmp', 'flake-records'),
    out: undefined,
    json: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--dir') args.dir = path.resolve(argv[++i]);
    else if (arg === '--out') args.out = path.resolve(argv[++i]);
    else if (arg === '--json') args.json = true;
    else if (arg === '--help' || arg === '-h') {
      console.log('用法：node scripts/flake-report.mjs [--dir <flake-records>] [--out <file>] [--json]');
      process.exit(0);
    } else throw new Error(`未知参数：${arg}`);
  }
  return args;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const { runs, invalidFiles } = readFlakeRuns(args.dir);
  const summary = {
    schema: FLAKE_SUMMARY_SCHEMA,
    ...summarizeFlakeRuns(runs),
    invalidFiles,
  };
  if (args.out) {
    await mkdir(path.dirname(args.out), { recursive: true });
    await writeFile(args.out, `${JSON.stringify(summary, null, 2)}\n`, 'utf8');
  }
  if (args.json) {
    console.log(JSON.stringify(summary, null, 2));
  } else {
    console.log(formatFlakeSummary(summary));
    if (invalidFiles.length > 0) {
      console.log(`[flake-governance] 忽略 ${invalidFiles.length} 个无效记录：${invalidFiles.map((item) => item.file).join('、')}`);
    }
  }
  return 0;
}

main().then((code) => {
  process.exitCode = code;
}).catch((error) => {
  console.error(`[flake-report] ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
