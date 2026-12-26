// E-403 CLI：读取运行目录中的 review.json / result.json（可选 triage.json），输出聚类后的最小人工决策清单。
import type { Command } from 'commander';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { existsSync } from 'node:fs';
import { ConfigError } from '../config/load.js';
import { buildDecisionClusters, type DecisionClusterInput } from '../report/decision-clusters.js';

interface ReviewClustersOptions {
  runs: string;
  json?: boolean;
  out?: string;
}

async function loadInputs(runsDir: string): Promise<DecisionClusterInput[]> {
  const resolved = path.resolve(runsDir);
  if (!existsSync(resolved)) throw new ConfigError(`运行目录不存在：${resolved}`);
  const entries = await readdir(resolved, { withFileTypes: true });
  const runDirs = entries.filter((entry) => entry.isDirectory()).map((entry) => path.join(resolved, entry.name)).sort();
  const inputs: DecisionClusterInput[] = [];
  for (const runDir of runDirs) {
    let review: DecisionClusterInput['review'] | undefined;
    let result: { project?: string; createdAt?: string } = {};
    const resultPath = path.join(runDir, 'result.json');
    const reviewPath = path.join(runDir, 'review.json');
    try {
      if (existsSync(resultPath)) result = JSON.parse(await readFile(resultPath, 'utf8'));
      if (existsSync(reviewPath)) review = JSON.parse(await readFile(reviewPath, 'utf8'));
      else if (result && typeof (result as { review?: DecisionClusterInput['review'] }).review === 'object') {
        review = (result as { review: DecisionClusterInput['review'] }).review;
      }
    } catch {
      continue;
    }
    if (!review || typeof review !== 'object' || !Array.isArray(review.clusters ?? [])) continue;
    let triage: DecisionClusterInput['triage'];
    const triagePath = path.join(runDir, 'triage.json');
    try {
      if (existsSync(triagePath)) {
        const parsed = JSON.parse(await readFile(triagePath, 'utf8')) as { entries?: DecisionClusterInput['triage'] };
        if (Array.isArray(parsed.entries)) triage = parsed.entries;
      }
    } catch {
      triage = undefined;
    }
    inputs.push({
      runId: path.basename(runDir),
      ...(typeof result.project === 'string' ? { project: result.project } : {}),
      ...(typeof result.createdAt === 'string' ? { createdAt: result.createdAt } : {}),
      review,
      ...(triage ? { triage } : {}),
    });
  }
  return inputs;
}

export function registerReviewClustersCommand(program: Command): void {
  program
    .command('review-clusters')
    .description('聚合多次运行 needs_review 原因，输出去重后的最小人工决策清单、证据摘要与人工复核率')
    .option('--runs <dir>', '运行目录（包含每次运行的 review.json/result.json）', '.eyeguard/runs')
    .option('--out <file>', '把 JSON 报告写入文件')
    .option('--json', '输出 JSON 报告')
    .action(async (options: ReviewClustersOptions) => {
      try {
        const inputs = await loadInputs(options.runs);
        if (inputs.length === 0) throw new ConfigError(`运行目录中没有可用的 review 报告：${path.resolve(options.runs)}`);
        const report = buildDecisionClusters(inputs);
        if (options.out) {
          await writeFile(path.resolve(options.out), `${JSON.stringify(report, null, 2)}\n`, 'utf8');
        }
        if (options.json) {
          console.log(JSON.stringify(report, null, 2));
        } else {
          console.log(`待复核聚类：${report.runs} 次运行 · 原始 needs_review ${report.rawNeedsReview} → 最小人工决策 ${report.clusterCount} 项（缩减 ${report.reductionRate}%）· 人工复核率 ${report.overall.reviewRate ?? '无样本'}%`);
          for (const cluster of report.clusters) {
            console.log(`- [${cluster.category}] ${cluster.code} ${cluster.label}（${cluster.hits} 次，涉及 ${cluster.runs.join('、')}）`);
            console.log(`  · 最小证据：${cluster.decision.minimalEvidence.join(' / ') || '-'}`);
            console.log(`  · 决策入口：${cluster.decision.command}`);
            console.log(`  · 建议：${cluster.decision.suggestedOutcome}`);
          }
          for (const note of report.notes) console.log(`说明：${note}`);
          console.log(`边界：${report.boundary}`);
        }
      } catch (error) {
        if (error instanceof ConfigError) console.error(`配置错误：${error.message}`);
        else console.error(`错误：${(error as Error).message}`);
        process.exitCode = 2;
      }
    });
}
