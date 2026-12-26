// E-401 离线证据 verifier CLI：按运行目录校验 evidence.json、文件哈希与 pass 检查绑定；异常降级 needs_review。
import type { Command } from 'commander';
import path from 'node:path';
import { ConfigError, loadConfig } from '../config/load.js';
import { findLatestRunResult, readRunResult } from '../baseline/run-store.js';
import { verifyEvidenceBundle } from '../evidence/verdict-evidence.js';

interface VerifyEvidenceOptions {
  config?: string;
  run?: string;
  runDir?: string;
  json?: boolean;
}

export function registerVerifyEvidenceCommand(program: Command): void {
  program
    .command('verify-evidence')
    .description('离线复核运行证据包：删除/篡改/缺失证据或 pass 检查绑定不一致时降级 needs_review')
    .option('-c, --config <path>', '配置文件路径（与 --run 配合定位运行目录）', 'eyguard.yaml')
    .option('--run <run_id|latest>', '要复核的运行（默认 latest）', 'latest')
    .option('--run-dir <path>', '直接指定运行目录（离线复核可不读配置）')
    .option('--json', '输出 JSON 报告')
    .action(async (options: VerifyEvidenceOptions) => {
      try {
        let runDir: string;
        if (options.runDir) {
          runDir = path.resolve(options.runDir);
        } else {
          const config = await loadConfig(options.config ?? 'eyguard.yaml');
          const runId = options.run ?? 'latest';
          const loaded = runId === 'latest'
            ? await findLatestRunResult(config)
            : await readRunResult(config, runId);
          if (!loaded) {
            throw new ConfigError(`找不到项目 ${config.project} 的历史运行结果，无法复核证据`);
          }
          runDir = loaded.runDir;
        }
        const report = await verifyEvidenceBundle(runDir);
        if (options.json) {
          console.log(JSON.stringify(report, null, 2));
        } else {
          console.log(`证据复核：${report.passed ? '通过' : '需人工复核'} · 运行 ${report.runId ?? '未知'} · 文件 ${report.checkedFiles} · pass 绑定 ${report.checkedChecks} · 问题 ${report.issues.length}`);
          for (const issue of report.issues) console.log(`- [${issue.code}] ${issue.detail}`);
          console.log(`结论影响：${report.verdictImpact}`);
          console.log(`边界：${report.boundary}`);
        }
        process.exitCode = report.passed ? 0 : 1;
      } catch (error) {
        if (error instanceof ConfigError) console.error(`配置错误：${error.message}`);
        else console.error(`错误：${(error as Error).message}`);
        process.exitCode = 2;
      }
    });
}
