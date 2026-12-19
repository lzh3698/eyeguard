import type { Command } from 'commander';
import { loadConfig } from '../config/load.js';
import {
  loadSoakReport,
  parseSoakDuration,
  parseSoakInterval,
  parseSoakRunCount,
  runSoak,
  soakExitCode,
} from '../soak/run.js';
import { renderSoakConsole } from '../soak/report.js';

type Guard = (action: () => Promise<void>) => Promise<void>;

export function registerSoakCommand(program: Command, guard: Guard): void {
  program
    .command('soak <project>')
    .description('按轮数或时长重复运行，记录长稳趋势、逐轮证据与聚合报告')
    .option('-c, --config <path>', '配置文件路径', 'eyeguard.yaml')
    .option('--runs <n>', '最大运行轮数（1～100000）')
    .option('--duration <duration>', '时间上限，如 30s、10m、2h、250ms（1ms～30 天）')
    .option('--interval <duration>', '轮间间隔，如 0、5s、1m（0～24 小时）')
    .option('--stop-on <verdict>', '首次需复核或阻断时提前停止：needs_review | block')
    .option('-s, --scene <name>', '只浸泡指定场景（联合配置下为联合场景名）')
    .option('--segment <duration>', '本进程最多运行时长，到时分段暂停并退出 0（1ms～30 天，用于 CI 分片续跑）')
    .option('--resume <soak_id>', '续跑未完成的 soak（沿用原计划、编号与已有轮次）')
    .action(async (project: string, options: {
      config: string;
      runs?: string;
      duration?: string;
      interval?: string;
      stopOn?: string;
      scene?: string;
      segment?: string;
      resume?: string;
    }) => {
      await guard(async () => {
        const config = await loadConfig(options.config);
        if (project !== config.project) {
          throw new Error(`配置中的 project 是「${config.project}」，与命令参数「${project}」不一致`);
        }
        if (options.stopOn !== undefined && options.stopOn !== 'needs_review' && options.stopOn !== 'block') {
          throw new Error('--stop-on 只支持 needs_review 或 block');
        }
        const controller = new AbortController();
        const onSignal = (): void => {
          console.log('收到停止信号：完成当前轮后停止，并保留已有证据。');
          controller.abort();
        };
        process.once('SIGINT', onSignal);
        process.once('SIGTERM', onSignal);
        try {
          const report = await runSoak(config, {
            maxRuns: options.runs === undefined ? undefined : parseSoakRunCount(options.runs),
            durationMs: options.duration === undefined ? undefined : parseSoakDuration(options.duration),
            intervalMs: options.interval === undefined ? undefined : parseSoakInterval(options.interval),
            stopOnVerdict: options.stopOn as 'needs_review' | 'block' | undefined,
            scene: options.scene,
            segmentMs: options.segment === undefined ? undefined : parseSoakDuration(options.segment),
            resumeSoakId: options.resume,
            signal: controller.signal,
            onProgress: (message) => console.log(`· ${message}`),
          });
          console.log(renderSoakConsole(report));
          process.exitCode = soakExitCode(report);
        } finally {
          process.removeListener('SIGINT', onSignal);
          process.removeListener('SIGTERM', onSignal);
        }
      });
    });
}

export function registerSoakReportCommand(program: Command, guard: Guard): void {
  program
    .command('soak-report <soak_id>')
    .description('查看指定长时浸泡报告的摘要与产物路径')
    .option('-c, --config <path>', '配置文件路径', 'eyeguard.yaml')
    .action(async (soakId: string, options: { config: string }) => {
      await guard(async () => {
        const config = await loadConfig(options.config);
        const report = await loadSoakReport(config.configDir, soakId);
        console.log(renderSoakConsole(report));
      });
    });
}
