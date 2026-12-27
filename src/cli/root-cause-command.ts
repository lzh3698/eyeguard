// E-304 根因与归因 CLI：结合运行证据、变更文件与因果假设输出候选/证据强度；无依据结论进入 rejected。
import type { Command } from 'commander';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { ConfigError, loadConfig } from '../config/load.js';
import { findLatestRunResult, readRunResult } from '../baseline/run-store.js';
import { analyzeRootCause, type RootCauseReport } from '../history/root-cause.js';
import type { RunResult } from '../types.js';

interface RootCauseOptions {
  config?: string;
  run?: string;
  runDir?: string;
  before?: string;
  changedFiles?: string;
  out?: string;
  json?: boolean;
}

function renderReport(report: RootCauseReport): string {
  const lines: string[] = [];
  lines.push(`根因归因：${report.status}（候选 ${report.summary.candidates} / 高 ${report.summary.high} / 中 ${report.summary.medium} / 低 ${report.summary.low} / 拒绝 ${report.summary.rejected}）`);
  lines.push(`运行：${report.project} / ${report.runId} · 变更文件 ${report.summary.changedFiles} · 证据引用 ${report.summary.evidenceRefs}`);
  if (report.primaryCandidateId) lines.push(`首要候选：${report.primaryCandidateId}`);
  if (report.candidates.length === 0) {
    lines.push('（没有具备证据关联的候选；无依据结论已拒绝，需人工复核）');
  } else {
    for (const candidate of report.candidates) {
      lines.push(`- ${candidate.id} [${candidate.evidenceStrength}] ${candidate.kind} ${candidate.target} · 分数 ${candidate.score} · 可下结论 ${candidate.conclusionAllowed ? '是' : '否（仅线索）'}`);
      lines.push(`  原因：${candidate.reason}`);
      for (const evidence of candidate.evidence.slice(0, 6)) {
        lines.push(`  · [${evidence.type}] ${evidence.ref}：${evidence.summary}`);
      }
    }
  }
  if (report.rejected.length > 0) {
    lines.push(`被拒绝的候选（${report.rejected.length}）：`);
    for (const item of report.rejected) lines.push(`- [${item.kind}] ${item.target}：${item.reason}`);
  }
  lines.push(`结论影响：${report.verdictImpact}`);
  lines.push(`边界：${report.boundary}`);
  return lines.join('\n');
}

async function readChangedFiles(file: string | undefined): Promise<string[]> {
  if (!file) return [];
  try {
    const text = await readFile(path.resolve(file), 'utf8');
    return text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  } catch (error) {
    throw new ConfigError(`无法读取变更文件清单 ${file}：${(error as Error).message}`);
  }
}

export function registerRootCauseCommand(program: Command): void {
  program
    .command('root-cause')
    .description('E-304 根因与归因：结合运行证据、变更文件、基线与因果假设输出候选及证据强度，拒绝无依据结论')
    .option('-c, --config <path>', '配置文件路径', 'eyguard.yaml')
    .option('--run <run_id|latest>', '要归因的运行（默认 latest）', 'latest')
    .option('--run-dir <path>', '直接指定运行目录（离线归因可不读配置）')
    .option('--before <run_id|latest>', '修复前/上一次运行（用于历史对比证据）')
    .option('--changed-files <file>', '变更文件清单（每行一个路径）')
    .option('--out <file>', '把 JSON 归因报告写入文件')
    .option('--json', '输出 JSON 报告')
    .action(async (options: RootCauseOptions) => {
      try {
        let result: RunResult;
        let configDir: string | undefined;
        let before: RunResult | undefined;
        if (options.runDir) {
          const runDir = path.resolve(options.runDir);
          try {
            result = JSON.parse(await readFile(path.join(runDir, 'result.json'), 'utf8')) as RunResult;
          } catch (error) {
            throw new ConfigError(`无法读取运行结果 ${path.join(runDir, 'result.json')}：${(error as Error).message}`);
          }
        } else {
          const config = await loadConfig(options.config ?? 'eyguard.yaml');
          configDir = config.configDir;
          const runId = options.run ?? 'latest';
          const loaded = runId === 'latest'
            ? await findLatestRunResult(config)
            : await readRunResult(config, runId);
          if (!loaded) throw new ConfigError(`找不到项目 ${config.project} 的运行结果：${runId}`);
          result = loaded.result;
          if (options.before) {
            const loadedBefore = options.before === 'latest'
              ? await findLatestRunResult(config)
              : await readRunResult(config, options.before);
            if (!loadedBefore) throw new ConfigError(`找不到历史运行：${options.before}`);
            before = loadedBefore.result;
          }
        }
        const changedFiles = await readChangedFiles(options.changedFiles);
        const report = await analyzeRootCause({
          result,
          ...(configDir ? { configDir } : {}),
          ...(changedFiles.length > 0 ? { changedFiles } : {}),
          ...(before ? { before } : {}),
        });
        if (options.out) {
          await writeFile(path.resolve(options.out), `${JSON.stringify(report, null, 2)}\n`, 'utf8');
        }
        if (options.json) console.log(JSON.stringify(report, null, 2));
        else console.log(renderReport(report));
        process.exitCode = report.status === 'located' ? 0 : 1;
      } catch (error) {
        if (error instanceof ConfigError) console.error(`配置错误：${error.message}`);
        else console.error(`错误：${(error as Error).message}`);
        process.exitCode = 2;
      }
    });
}