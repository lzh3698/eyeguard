// E-202 配置 / IaC / 部署 / 迁移审查 CLI：确定性扫描目标目录，材料性问题升级结论，密钥脱敏。
import type { Command } from 'commander';
import { stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { ConfigError } from '../config/load.js';
import { reviewConfigTarget } from '../config-review/engine.js';

interface ConfigReviewOptions {
  target: string;
  out?: string;
  json?: boolean;
}

export function registerConfigReviewCommand(program: Command): void {
  program
    .command('config-review')
    .description('配置 / IaC / 部署 / 数据迁移审查：资源限制、健康检查、权限、密钥脱敏、超时重试与回滚路径')
    .option('--target <dir>', '要审查的项目目录', '.')
    .option('--out <file>', '把 JSON 报告写入文件')
    .option('--json', '输出 JSON 报告')
    .action(async (options: ConfigReviewOptions) => {
      try {
        const target = path.resolve(options.target);
        let info;
        try { info = await stat(target); } catch { throw new ConfigError(`目标目录不存在：${target}`); }
        if (!info.isDirectory()) throw new ConfigError(`目标不是目录：${target}`);
        const report = await reviewConfigTarget(target);
        if (options.out) await writeFile(path.resolve(options.out), `${JSON.stringify(report, null, 2)}\n`, 'utf8');
        if (options.json) {
          console.log(JSON.stringify(report, null, 2));
        } else {
          console.log(`配置审查：${report.passed ? '通过' : '未通过'} · 扫描 ${report.scannedFiles} 个配置 · 发现 ${report.findings.length} 项 · 结论影响 ${report.verdictImpact}`);
          for (const finding of report.findings) {
            console.log(`- [${finding.severity}/${finding.ruleId}] ${finding.file}${finding.line ? `:${finding.line}` : ''} ${finding.message}（${finding.evidence}）`);
          }
          for (const note of report.notes) console.log(`说明：${note}`);
          console.log(`边界：${report.boundary}`);
        }
        process.exitCode = report.verdictImpact === 'blocked' ? 2 : report.verdictImpact === 'needs_review' ? 1 : 0;
      } catch (error) {
        if (error instanceof ConfigError) console.error(`配置错误：${error.message}`);
        else console.error(`错误：${(error as Error).message}`);
        process.exitCode = 2;
      }
    });
}
