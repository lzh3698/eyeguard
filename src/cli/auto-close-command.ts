// E-305 自动归并与受控自动关闭 CLI：仅已知复发模式 + verified_fixed + 完整证据链可关闭；未知/证据不足升级人工。
import type { Command } from 'commander';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { ConfigError, loadConfig } from '../config/load.js';
import { findLatestRunResult, readRunResult } from '../baseline/run-store.js';
import { autoCloseBugs, type AutoClosureReport } from '../history/auto-closure.js';

interface AutoCloseOptions {
  config?: string;
  before: string;
  after: string;
  bug?: string;
  apply?: boolean;
  out?: string;
  json?: boolean;
}

const ACTION_LABEL: Record<string, string> = {
  auto_closed: '已自动关闭',
  planned_close: '计划关闭（未 --apply）',
  escalated: '未知新模式升级人工',
  kept_open: '保持开放（证据不足/未修复/回归）',
  already_closed: '已在关闭台账中',
};

function renderReport(report: AutoClosureReport): string {
  const lines: string[] = [];
  lines.push(`自动归并与受控自动关闭：${report.applied ? '已应用' : '预演（未 --apply）'} · 共 ${report.summary.total} 个 Bug`);
  lines.push(`运行：${report.beforeRunId} → ${report.afterRunId}`);
  lines.push(`结果：自动关闭 ${report.summary.autoClosed} · 计划关闭 ${report.summary.plannedClose} · 升级人工 ${report.summary.escalated} · 保持开放 ${report.summary.keptOpen} · 已关闭 ${report.summary.alreadyClosed} · 自动关闭准确率 ${report.summary.autoCloseAccuracy === null ? '无样本' : `${report.summary.autoCloseAccuracy}%`}`);
  lines.push(`台账：${report.ledgerPath}`);
  for (const record of report.records) {
    lines.push(`- ${record.bugId} [${ACTION_LABEL[record.action] ?? record.action}] ${record.title}`);
    lines.push(`  指纹：${record.fingerprint} · 已知模式：${record.patternKnown ? '是' : '否'} · 历史出现 ${record.historyOccurrences} 次 · 修复验证 ${record.verifyDecision}`);
    lines.push(`  原因：${record.reason}`);
    lines.push(`  证据链：${record.evidenceChain.beforeRunId}/${record.evidenceChain.beforeTrace} → ${record.evidenceChain.afterRunId}/${record.evidenceChain.afterEvidence} · fix ${record.evidenceChain.fixVerificationHash}`);
    if (record.reviewBy) lines.push(`  复核到期：${record.reviewBy} · 重开条件：${record.reopenCondition ?? '-'}`);
  }
  lines.push(`结论影响：${report.verdictImpact}`);
  lines.push(`边界：${report.boundary}`);
  return lines.join('\n');
}

export function registerAutoCloseCommand(program: Command): void {
  program
    .command('auto-close')
    .description('E-305 自动归并与受控自动关闭：已知复发模式 + E-303 verified_fixed + 完整证据链才关闭；未知/证据不足升级人工')
    .option('-c, --config <path>', '配置文件路径', 'eyguard.yaml')
    .requiredOption('--before <run_id|latest>', '修复前运行（包含待验证 Bug 单）')
    .option('--after <run_id|latest>', '修复后运行（默认 latest）', 'latest')
    .option('--bug <bug_id|fingerprint>', '只处理指定 Bug 单或指纹')
    .option('--apply', '把关闭/升级记录写入 .eyeguard/bug-closures.json（默认仅预演）')
    .option('--out <file>', '把 JSON 报告写入文件')
    .option('--json', '输出 JSON 报告')
    .action(async (options: AutoCloseOptions) => {
      try {
        const config = await loadConfig(options.config ?? 'eyguard.yaml');
        const load = async (value: string): Promise<{ result: Awaited<ReturnType<typeof readRunResult>>['result']; runDir: string }> => {
          const loaded = value === 'latest'
            ? await findLatestRunResult(config)
            : await readRunResult(config, value);
          if (!loaded) throw new ConfigError(`找不到项目 ${config.project} 的历史运行结果：${value}`);
          return loaded;
        };
        const before = await load(options.before ?? 'latest');
        const after = await load(options.after ?? 'latest');
        const report = await autoCloseBugs({
          config,
          before,
          after,
          apply: Boolean(options.apply),
          ...(options.bug ? { bugId: options.bug } : {}),
        });
        if (options.out) {
          await writeFile(path.resolve(options.out), `${JSON.stringify(report, null, 2)}\n`, 'utf8');
        }
        if (options.json) console.log(JSON.stringify(report, null, 2));
        else console.log(renderReport(report));
        process.exitCode = report.summary.escalated > 0 || report.summary.keptOpen > 0 ? 1 : 0;
      } catch (error) {
        if (error instanceof ConfigError) console.error(`配置错误：${error.message}`);
        else console.error(`错误：${(error as Error).message}`);
        process.exitCode = 2;
      }
    });
}