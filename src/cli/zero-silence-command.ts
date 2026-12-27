// E-402 零静默 CLI：对当前运行结果复核降级/跳过/失败/部分丢弃/采样不足/模型异常并按材料性报告。
import type { Command } from 'commander';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { ConfigError, loadConfig } from '../config/load.js';
import { findLatestRunResult, readRunResult } from '../baseline/run-store.js';
import type { Config, RunResult } from '../types.js';
import { analyzeZeroSilence, renderZeroSilenceReport } from '../visibility/zero-silence.js';

interface ZeroSilenceOptions {
  config?: string;
  run?: string;
  runDir?: string;
  out?: string;
  json?: boolean;
}

export function registerZeroSilenceCommand(program: Command): void {
  program
    .command('zero-silence')
    .description('零静默复核：显式列出运行结果中的降级/跳过/失败/部分丢弃/采样不足/模型异常并按材料性升级')
    .option('-c, --config <path>', '配置文件路径（与 --run 配合定位运行目录）', 'eyguard.yaml')
    .option('--run <run_id|latest>', '要复核的运行（默认 latest）', 'latest')
    .option('--run-dir <path>', '直接指定运行目录（离线复核可不读配置）')
    .option('--out <file>', '把 JSON 复核报告写入文件')
    .option('--json', '输出 JSON 报告')
    .action(async (options: ZeroSilenceOptions) => {
      try {
        let result: RunResult;
        let config: Config | undefined;
        if (options.runDir) {
          const runDir = path.resolve(options.runDir);
          let raw: string;
          try {
            raw = await readFile(path.join(runDir, 'result.json'), 'utf8');
          } catch (error) {
            throw new ConfigError(`无法读取运行结果 ${path.join(runDir, 'result.json')}：${(error as Error).message}`);
          }
          try {
            result = JSON.parse(raw) as RunResult;
          } catch (error) {
            throw new ConfigError(`运行结果不是合法 JSON：${(error as Error).message}`);
          }
        } else {
          config = await loadConfig(options.config ?? 'eyguard.yaml');
          const runId = options.run ?? 'latest';
          const loaded = runId === 'latest'
            ? await findLatestRunResult(config)
            : await readRunResult(config, runId);
          if (!loaded) {
            throw new ConfigError(`找不到项目 ${config.project} 的历史运行结果，无法复核零静默`);
          }
          result = loaded.result;
        }
        const report = analyzeZeroSilence(result, config);
        if (options.out) {
          await writeFile(path.resolve(options.out), `${JSON.stringify(report, null, 2)}\n`, 'utf8');
        }
        if (options.json) console.log(JSON.stringify(report, null, 2));
        else console.log(renderZeroSilenceReport(report));
        process.exitCode = report.verdictImpact === 'none' ? 0 : 1;
      } catch (error) {
        if (error instanceof ConfigError) console.error(`配置错误：${error.message}`);
        else console.error(`错误：${(error as Error).message}`);
        process.exitCode = 2;
      }
    });
}
