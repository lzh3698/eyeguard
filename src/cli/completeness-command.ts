// E-004 审查完备性统一门禁 CLI：读取指定/最近运行产物 → 重算 E-001 覆盖矩阵并审计证据文件 → 可选核对 E-003 变更影响与历史运行。
import type { Command } from 'commander';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { ConfigError, loadConfig } from '../config/load.js';
import { findLatestRunResult, readRunResult } from '../baseline/run-store.js';
import { evaluateReviewCoverage } from '../review-coverage/engine.js';
import { resolveReviewCoverageApproval } from '../review-coverage/approval.js';
import { evaluateReviewCompleteness, type ReviewCompletenessEvidenceState } from '../review-coverage/completeness.js';
import { evaluateProjectChangeImpact, verifyImpactAgainstRun } from '../review-coverage/change-impact.js';
import { expandChangedByDependencies } from '../review-coverage/dependency-impact.js';
import type { ReviewCompletenessReport, ReviewCoverageReport } from '../review-coverage/types.js';
import { collectChangedFiles, type ImpactFileOptions } from './impact-command.js';

interface CompletenessOptions extends ImpactFileOptions {
  config: string;
  run: string;
  followImports?: boolean;
  json?: boolean;
}

async function readCoverageArtifact(
  coveragePath: string,
): Promise<{ state: 'present' | 'missing' | 'invalid'; stored?: ReviewCoverageReport }> {
  let raw: string;
  try {
    raw = await readFile(coveragePath, 'utf8');
  } catch {
    return { state: 'missing' };
  }
  try {
    const parsed = JSON.parse(raw) as ReviewCoverageReport;
    if (parsed && typeof parsed === 'object'
      && parsed.schema === 'eyeguard.review-coverage/1'
      && Array.isArray(parsed.items)) {
      return { state: 'present', stored: parsed };
    }
  } catch {
    // 非法的覆盖矩阵证据按 invalid 失败闭合
  }
  return { state: 'invalid' };
}

export function registerCompletenessCommand(program: Command): void {
  program
    .command('completeness')
    .description('审查完备性统一门禁：汇总覆盖矩阵、检查编译状态、执行证据与 E-003 变更影响/历史运行核对')
    .option('-c, --config <path>', '配置文件路径', 'eyeguard.yaml')
    .option('--run <run_id|latest>', '要审计的历史运行（默认 latest 自动选取当前项目最近运行）', 'latest')
    .option('--base <ref>', 'Git 基线 ref（与 --run 一同核对变更影响）')
    .option('--head <ref>', 'Git 目标 ref（默认 HEAD）', 'HEAD')
    .option('--working-tree', '比较工作区/暂存区与 base')
    .option('--files <file>', '从换行分隔文件读取变更文件清单')
    .option('--no-follow-imports', '不展开相对 import 依赖闭包')
    .option('--json', '输出 JSON 报告')
    .action(async (options: CompletenessOptions) => {
      try {
        const config = await loadConfig(options.config);
        if (!config.reviewCoverage?.enabled) {
          throw new ConfigError('review_coverage.enabled 必须为 true 才能执行 completeness 完备性门禁');
        }
        const loaded = options.run === 'latest'
          ? await findLatestRunResult(config)
          : await readRunResult(config, options.run);
        if (!loaded) {
          throw new ConfigError(`找不到项目 ${config.project} 的历史运行结果，无法执行完备性门禁`);
        }
        const { result, runDir } = loaded;
        const extraChecks = result.joint?.scenarios.flatMap((scenario) => scenario.checks) ?? [];
        const coverageApproval = await resolveReviewCoverageApproval(config);
        const coverage = evaluateReviewCoverage(config.reviewCoverage, result.scenes, extraChecks, coverageApproval);
        const artifact = await readCoverageArtifact(path.join(runDir, 'review-coverage.json'));
        const missingFiles: string[] = [];
        if (!result.reviewCoverage) missingFiles.push('result.json#reviewCoverage');
        const evidence: ReviewCompletenessEvidenceState = {
          coverageArtifact: artifact.state,
          ...(artifact.stored ? { storedCoverage: artifact.stored } : {}),
          ...(result.reviewCoverage ? { resultCoverage: result.reviewCoverage } : {}),
          ...(missingFiles.length > 0 ? { missingFiles } : {}),
        };
        let changeImpact;
        let runVerification;
        if (options.files || options.base) {
          const changedFiles = await collectChangedFiles(options, config.configDir);
          let dependencyMatches: Record<string, string[]> = {};
          if (options.followImports !== false) {
            const expansion = await expandChangedByDependencies(config.reviewCoverage, config.configDir, changedFiles);
            dependencyMatches = expansion.dependencyMatches;
          }
          changeImpact = evaluateProjectChangeImpact(config, changedFiles, dependencyMatches);
          runVerification = verifyImpactAgainstRun(changeImpact, result);
        }
        const report: ReviewCompletenessReport = evaluateReviewCompleteness({
          config: config.reviewCoverage,
          coverage,
          scenes: result.scenes,
          extraChecks,
          evidence,
          ...(changeImpact ? { changeImpact } : {}),
          ...(runVerification ? { runVerification } : {}),
        });
        if (options.json) {
          console.log(JSON.stringify({
            ...report,
            runId: result.runId,
            runSelection: options.run === 'latest' ? 'latest' : 'explicit',
          }, null, 2));
        } else {
          const labels: Record<string, string> = {
            requirement_without_checks: '需求无检查项',
            check_uncompiled: '检查未编译',
            evidence_missing: '证据缺失',
            applicability_unexplained: '适用性未说明',
            change_impact_gap: '变更影响缺口',
          };
          console.log(`审查完备性门禁：${report.passed ? '通过' : '未通过'} · 运行 ${result.runId} · 审查项 ${report.totalRequirements}（已覆盖 ${report.covered} / 不适用 ${report.notApplicable}）· 缺口 ${report.gaps.length} · 结论影响 ${report.verdictImpact}`);
          for (const gap of report.gaps) {
            console.log(`- [${labels[gap.kind] ?? gap.kind}]${gap.requirementId ? ` ${gap.requirementId}` : ''} ${gap.detail}（引用：${gap.refs.join('、') || '-'}）`);
          }
          for (const note of report.notes) console.log(`说明：${note}`);
          console.log(`边界：${report.boundary}`);
        }
        process.exitCode = report.passed ? 0 : report.verdictImpact === 'blocked' ? 2 : 1;
      } catch (error) {
        if (error instanceof ConfigError) console.error(`配置错误：${error.message}`);
        else console.error(`错误：${(error as Error).message}`);
        process.exitCode = 2;
      }
    });
}
