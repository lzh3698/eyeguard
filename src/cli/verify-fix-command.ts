// E-303 修复验证闭环 CLI：对比修复前后运行，输出原复现步骤覆盖、问题消失、回归与基线变化；证据不足不自动关闭。
import type { Command } from 'commander';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { ConfigError, loadConfig } from '../config/load.js';
import { findLatestRunResult, readRunResult } from '../baseline/run-store.js';
import { verifyFix, type FixDecision, type FixVerificationReport } from '../history/fix-verification.js';

interface VerifyFixOptions {
  config?: string;
  before: string;
  after: string;
  bug?: string;
  out?: string;
  json?: boolean;
}

const DECISION_LABEL: Record<FixDecision, string> = {
  verified_fixed: '已验证修复',
  not_fixed: '仍未修复',
  insufficient_evidence: '证据不足，需复核',
  regressed: '存在新增回归，需复核',
};

function renderReport(report: FixVerificationReport): string {
  const lines: string[] = [];
  lines.push(`修复验证：${report.decision}（${DECISION_LABEL[report.decision]}）`);
  lines.push(`修复前运行：${report.beforeRunId}`);
  lines.push(`修复后运行：${report.afterRunId}`);
  lines.push(`Bug 单：共 ${report.summary.total} · 已验证修复 ${report.summary.verifiedFixed} · 仍未修复 ${report.summary.notFixed} · 证据不足 ${report.summary.insufficientEvidence} · 回归 ${report.summary.regressed}`);
  lines.push(`回归检查：${report.regression.passed ? '通过（无新增 Bug/发现/场景失败/结论恶化/覆盖下降）' : `未通过（${report.regression.issues.join('；')}）`}`);
  lines.push(`基线变化：${report.baseline.passed ? '通过（无阻断性基线变化）' : `存在阻断变化（${report.baseline.changes.filter((item) => item.blocking).map((item) => `[${item.code}] ${item.scene}`).join('、')}）`}`);
  for (const bug of report.bugs) {
    lines.push(`- ${bug.bugId} [${bug.decision}] ${bug.title}`);
    lines.push(`  指纹：${bug.fingerprint} · 修复前：${bug.beforeVerification}/${bug.beforeStability ?? '未记录'}`);
    lines.push(`  原复现步骤覆盖：${bug.stepCoverage.length === 0 ? '无' : bug.stepCoverage.map((item) => `${item.covered ? '✓' : '✗'} ${item.step}${item.covered ? `（第 ${item.matchedStepIndex! + 1} 步）` : ''}`).join('；')}`);
    lines.push(`  修复后仍出现：${bug.stillPresent ? `是${bug.afterBugId ? `（${bug.afterBugId}）` : ''}` : '否'}`);
    for (const issue of bug.issues) lines.push(`  - [${issue.code}] ${issue.detail}`);
    lines.push(`  可进入受控自动关闭候选：${bug.eligibleForAutoClose ? '是（仍需按 E-305/人工流程执行）' : '否'}`);
  }
  lines.push(`结论影响：${report.verdictImpact}`);
  lines.push(`边界：${report.boundary}`);
  return lines.join('\n');
}

export function registerVerifyFixCommand(program: Command): void {
  program
    .command('verify-fix')
    .description('修复验证闭环：对比修复前后运行，验证原复现步骤覆盖、问题消失、无新增回归与基线变化；不自动关闭历史 Bug')
    .option('-c, --config <path>', '配置文件路径', 'eyguard.yaml')
    .requiredOption('--before <run_id|latest>', '修复前运行（包含待验证 Bug 单）')
    .option('--after <run_id|latest>', '修复后运行（默认 latest）', 'latest')
    .option('--bug <bug_id|fingerprint>', '只验证指定 Bug 单或指纹（默认全部修复前 Bug 单）')
    .option('--out <file>', '把 JSON 修复验证报告写入文件')
    .option('--json', '输出 JSON 报告')
    .action(async (options: VerifyFixOptions) => {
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
        const report = await verifyFix({
          before,
          after,
          ...(options.bug ? { bugId: options.bug } : {}),
        });
        if (options.out) {
          await writeFile(path.resolve(options.out), `${JSON.stringify(report, null, 2)}\n`, 'utf8');
        }
        if (options.json) console.log(JSON.stringify(report, null, 2));
        else console.log(renderReport(report));
        process.exitCode = report.decision === 'verified_fixed' ? 0 : 1;
      } catch (error) {
        if (error instanceof ConfigError) console.error(`配置错误：${error.message}`);
        else console.error(`错误：${(error as Error).message}`);
        process.exitCode = 2;
      }
    });
}