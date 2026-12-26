// E-404 审查效能指标 CLI：读取运行目录/缺陷基准 JSON/真实试点 JSON 并确定性复算指标。
import type { Command } from 'commander';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { existsSync } from 'node:fs';
import { ConfigError } from '../config/load.js';
import { computeEffectivenessMetrics, type MetricsRunInput, type PilotRecordInput } from '../report/effectiveness-metrics.js';
import type { BenchmarkReport } from '../benchmark/types.js';

interface MetricsOptions {
  runs?: string;
  benchmark?: string;
  pilot?: string;
  out?: string;
  json?: boolean;
}

async function readJsonFile<T>(file: string, label: string): Promise<T> {
  try {
    return JSON.parse(await readFile(path.resolve(file), 'utf8')) as T;
  } catch (error) {
    throw new ConfigError(`${label} 无法读取或不是合法 JSON：${file}（${(error as Error).message}）`);
  }
}

async function loadRuns(runsDir: string): Promise<MetricsRunInput[]> {
  const resolved = path.resolve(runsDir);
  if (!existsSync(resolved)) throw new ConfigError(`运行目录不存在：${resolved}`);
  const entries = await readdir(resolved, { withFileTypes: true });
  const runDirs = entries.filter((entry) => entry.isDirectory()).map((entry) => path.join(resolved, entry.name)).sort();
  const runs: MetricsRunInput[] = [];
  for (const runDir of runDirs) {
    const resultPath = path.join(runDir, 'result.json');
    const reviewPath = path.join(runDir, 'review.json');
    const triagePath = path.join(runDir, 'triage.json');
    let result: Record<string, unknown> = {};
    let review: MetricsRunInput['review'] | undefined;
    try {
      if (existsSync(resultPath)) result = JSON.parse(await readFile(resultPath, 'utf8')) as Record<string, unknown>;
      if (existsSync(reviewPath)) review = JSON.parse(await readFile(reviewPath, 'utf8')) as MetricsRunInput['review'];
      else if (result && typeof result.review === 'object') review = result.review as MetricsRunInput['review'];
    } catch {
      continue;
    }
    if (!result.runId && !review) continue;
    let triage: MetricsRunInput['triage'];
    try {
      if (existsSync(triagePath)) {
        const parsed = JSON.parse(await readFile(triagePath, 'utf8')) as { entries?: Array<{ unit?: string; outcome: string }> };
        if (Array.isArray(parsed.entries)) triage = { entries: parsed.entries };
      }
    } catch {
      triage = undefined;
    }
    runs.push({
      ...(typeof result.runId === 'string' ? { runId: result.runId } : {}),
      ...(typeof result.project === 'string' ? { project: result.project } : {}),
      ...(typeof result.createdAt === 'string' ? { createdAt: result.createdAt } : {}),
      ...(typeof result.verdict === 'string' ? { verdict: result.verdict } : {}),
      ...(result.summary && typeof result.summary === 'object' ? { summary: result.summary as MetricsRunInput['summary'] } : {}),
      ...(review ? { review } : {}),
      ...(triage ? { triage } : {}),
    });
  }
  return runs;
}

function parsePilotRecords(parsed: unknown, file: string): PilotRecordInput[] {
  if (Array.isArray(parsed)) return parsed as PilotRecordInput[];
  if (parsed && typeof parsed === 'object' && Array.isArray((parsed as { records?: unknown[] }).records)) {
    return (parsed as { records: PilotRecordInput[] }).records;
  }
  throw new ConfigError(`真实试点文件必须是记录数组或 { records: [...] }：${file}`);
}

export function registerMetricsCommand(program: Command): void {
  program
    .command('metrics')
    .description('复算审查效能指标：人工复核率、误报率/漏报率、假通过率、每千次运行人工工单数、自动关闭准确率')
    .option('--runs <dir>', '运行目录（包含 result.json/review.json/triage.json）')
    .option('--benchmark <file>', 'E-101 缺陷基准报告 JSON（eyeguard.benchmark/1）')
    .option('--pilot <file>', '真实试点记录 JSON（显式 source=real_pilot、nonExample=true、authorized=true）')
    .option('--out <file>', '把 JSON 报告写入文件')
    .option('--json', '输出 JSON 报告')
    .action(async (options: MetricsOptions) => {
      try {
        const runs = options.runs ? await loadRuns(options.runs) : [];
        let benchmark: BenchmarkReport | undefined;
        if (options.benchmark) {
          const parsed = await readJsonFile<BenchmarkReport>(options.benchmark, '缺陷基准报告');
          if (parsed?.schema !== 'eyeguard.benchmark/1' || !parsed.metrics) {
            throw new ConfigError(`缺陷基准报告 schema 必须为 eyeguard.benchmark/1 且包含 metrics：${options.benchmark}`);
          }
          benchmark = parsed;
        }
        let pilots: PilotRecordInput[] = [];
        if (options.pilot) {
          const file = path.resolve(options.pilot);
          pilots = parsePilotRecords(await readJsonFile<unknown>(file, '真实试点记录'), file);
        }
        const report = computeEffectivenessMetrics({
          runs,
          ...(benchmark ? { benchmark, benchmarkLabel: path.basename(options.benchmark ?? 'benchmark') } : {}),
          pilots,
        });
        if (options.out) await writeFile(path.resolve(options.out), `${JSON.stringify(report, null, 2)}\n`, 'utf8');
        if (options.json) {
          console.log(JSON.stringify(report, null, 2));
        } else {
          console.log(`审查效能指标：运行 ${report.runs.count} 次 · 人工复核率 ${report.runs.reviewRate ?? '无样本'}% · 每千次运行人工工单 ${report.runs.manualTicketsPer1000Runs ?? '无样本'}`);
          console.log(`triage：${report.triage.entries} 条 · 误报率 ${report.triage.falsePositiveRate ?? '无样本'}%`);
          if (report.benchmark.present) {
            console.log(`缺陷基准：recall ${report.benchmark.recall}% · falsePass ${report.benchmark.falsePassRate}% · falsePositive ${report.benchmark.falsePositiveRate}%`);
          } else {
            console.log('缺陷基准：未提供');
          }
          console.log(`真实试点：接受 ${report.realPilot.accepted} / 拒绝 ${report.realPilot.rejected} · 误报率 ${report.realPilot.falsePositiveRate ?? '无样本'} · 漏报率 ${report.realPilot.missedDefectRate ?? '无样本'} · 人工复核率 ${report.realPilot.manualReviewRate ?? '无样本'} · 自动关闭准确率 ${report.realPilot.autoCloseAccuracy ?? '无样本'}`);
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
