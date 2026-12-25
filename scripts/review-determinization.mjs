#!/usr/bin/env node
// E-105 needs_review 确定性化输出：读取运行目录中的 review.json / result.json，汇总高频原因 Top N 与转化清单。
import { readFile, readdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const modulePath = path.join(root, 'dist', 'report', 'determinization.js');

function parseArgs(argv) {
  const args = { runs: path.join(root, '.eyeguard', 'runs'), top: 10, json: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--runs') args.runs = path.resolve(root, argv[++index]);
    else if (arg === '--top') args.top = Number(argv[++index]);
    else if (arg === '--json') args.json = true;
    else if (arg === '--help' || arg === '-h') {
      console.log('用法：node scripts/review-determinization.mjs [--runs <dir>] [--top <n>] [--json]');
      process.exit(0);
    } else throw new Error(`未知参数：${arg}`);
  }
  if (!Number.isInteger(args.top) || args.top <= 0) throw new Error('--top 必须是正整数');
  return args;
}

async function loadReviews(dir) {
  if (!existsSync(dir)) throw new Error(`运行目录不存在：${dir}`);
  const entries = await readdir(dir, { withFileTypes: true });
  const runDirs = entries.filter((entry) => entry.isDirectory()).map((entry) => path.join(dir, entry.name)).sort();
  const inputs = [];
  for (const runDir of runDirs) {
    const reviewPath = path.join(runDir, 'review.json');
    const resultPath = path.join(runDir, 'result.json');
    let review;
    if (existsSync(reviewPath)) {
      review = JSON.parse(await readFile(reviewPath, 'utf8'));
    } else if (existsSync(resultPath)) {
      const result = JSON.parse(await readFile(resultPath, 'utf8'));
      review = result.review;
    }
    if (review && typeof review === 'object' && Array.isArray(review.clusters)) {
      inputs.push({ runId: path.basename(runDir), review });
    }
  }
  return inputs;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const { analyzeReviewDeterminization } = await import(pathToFileURL(modulePath).href);
  const inputs = await loadReviews(args.runs);
  const report = analyzeReviewDeterminization(inputs, { topN: args.top });
  if (args.json) {
    console.log(JSON.stringify(report, null, 2));
    return;
  }
  console.log(`[review-determinization] 读取 ${report.reports} 份 review 报告，原因命中 ${report.totalHits}（未归因 ${report.unmatchedHits}）`);
  console.log('Top 原因：');
  for (const reason of report.topReasons) {
    console.log(`  ${reason.hits.toString().padStart(4)} (${reason.share}%) ${reason.code} · ${reason.label} → ${reason.mechanism}`);
  }
  console.log('转化清单：');
  for (const conversion of report.conversions) {
    console.log(`  - ${conversion.code} → ${conversion.mechanism}：${conversion.target}`);
  }
  console.log('保留人工项：');
  for (const item of report.manual) console.log(`  - ${item.code}（${item.hits}）：${item.reason}`);
  for (const note of report.notes) console.log(`说明：${note}`);
  console.log(`边界：${report.boundary}`);
}

main().catch((error) => {
  console.error(`[review-determinization] ${error.message}`);
  process.exitCode = 2;
});