// E-405 签署与例外治理 CLI：汇总不可消除项签署、复核例外与安全例外的到期/篡改/证据链状态。
import type { Command } from 'commander';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { ConfigError, loadConfig } from '../config/load.js';
import { governanceReview, renderGovernanceReview } from '../governance/review.js';

interface GovernanceReviewOptions {
  config?: string;
  ledger?: string;
  windowDays?: string;
  out?: string;
  json?: boolean;
}

export function registerGovernanceReviewCommand(program: Command): void {
  program
    .command('governance-review')
    .description('定期复核不可消除项签署、HMAC 例外与证据链绑定：未签署/过期/篡改/待复核项全部可见')
    .option('-c, --config <path>', '配置文件路径', 'eyeguard.yaml')
    .option('--ledger <path>', '不可消除项台账路径（相对当前工作目录）', 'docs/irreducible-items.json')
    .option('--window-days <days>', '复核窗口天数（窗口内到期的签署/例外列入待复核）', '30')
    .option('--out <file>', '把 JSON 复核报告写入文件')
    .option('--json', '输出 JSON 报告')
    .action(async (options: GovernanceReviewOptions) => {
      try {
        const windowDays = Number(options.windowDays ?? '30');
        if (!Number.isFinite(windowDays) || windowDays <= 0) {
          throw new ConfigError('--window-days 必须是正数');
        }
        const config = await loadConfig(options.config ?? 'eyeguard.yaml');
        const report = await governanceReview(config, {
          ledgerPath: options.ledger ?? 'docs/irreducible-items.json',
          windowDays,
        });
        if (options.out) {
          await writeFile(path.resolve(options.out), `${JSON.stringify(report, null, 2)}\n`, 'utf8');
        }
        if (options.json) console.log(JSON.stringify(report, null, 2));
        else console.log(renderGovernanceReview(report));
        process.exitCode = report.exitCode;
      } catch (error) {
        if (error instanceof ConfigError) console.error(`配置错误：${error.message}`);
        else console.error(`错误：${(error as Error).message}`);
        process.exitCode = 2;
      }
    });
}
