// E-203 Diff 级审查 CLI：变更文件清单/依赖闭包 → 规则命中、证据与未覆盖路径，可选联动 E-003 历史运行核对。
import type { Command } from 'commander';
import { ConfigError, loadConfig } from '../config/load.js';
import { findLatestRunResult, readRunResult } from '../baseline/run-store.js';
import { verifyImpactAgainstRun } from '../review-coverage/change-impact.js';
import { expandChangedByDependencies } from '../review-coverage/dependency-impact.js';
import { attachDiffReviewRunVerification, evaluateDiffReview } from '../review-coverage/diff-review.js';
import { collectChangedFiles, type ImpactFileOptions } from './impact-command.js';

interface DiffReviewOptions extends ImpactFileOptions {
  config: string;
  run?: string;
  followImports?: boolean;
  json?: boolean;
}

export function registerDiffReviewCommand(program: Command): void {
  program
    .command('diff-review')
    .description('Diff 级审查：只对变更路径与依赖闭包触发 review_coverage 规则，输出规则命中、证据与未覆盖路径')
    .option('-c, --config <path>', '配置文件路径', 'eyguard.yaml')
    .option('--base <ref>', 'Git 基线 ref（默认使用 base...head 三点 diff）')
    .option('--head <ref>', 'Git 目标 ref（默认 HEAD）', 'HEAD')
    .option('--working-tree', '比较工作区/暂存区与 base（git diff base）')
    .option('--files <file>', '从换行分隔文件读取变更文件清单（替代 git diff，相对路径按配置目录匹配）')
    .option('--run <run_id|latest>', '核对指定历史运行（或 latest 自动选取当前项目最近运行）是否覆盖必须重跑项')
    .option('--no-follow-imports', '不展开相对 import 依赖闭包（默认按工程文件 import 关系扩大命中）')
    .option('--json', '输出 JSON 报告')
    .action(async (options: DiffReviewOptions) => {
      try {
        const config = await loadConfig(options.config);
        if (!config.reviewCoverage?.enabled) {
          throw new ConfigError('review_coverage.enabled 必须为 true 才能执行 diff-review');
        }
        const changedFiles = await collectChangedFiles(options, config.configDir);
        let dependencyMatches: Record<string, string[]> = {};
        if (options.followImports !== false) {
          const expansion = await expandChangedByDependencies(config.reviewCoverage, config.configDir, changedFiles);
          dependencyMatches = expansion.dependencyMatches;
        }
        let report = evaluateDiffReview(config, changedFiles, dependencyMatches);
        if (options.run) {
          if (options.run === 'latest') {
            const latest = await findLatestRunResult(config);
            if (!latest) {
              throw new ConfigError(`找不到项目 ${config.project} 的历史运行结果，无法自动核对最近运行`);
            }
            report = attachDiffReviewRunVerification(report, verifyImpactAgainstRun(report.impact, latest.result), 'latest');
          } else {
            const { result } = await readRunResult(config, options.run);
            report = attachDiffReviewRunVerification(report, verifyImpactAgainstRun(report.impact, result), 'explicit');
          }
        }
        if (options.json) {
          console.log(JSON.stringify(report, null, 2));
        } else {
          const labels = { hit: '规则命中', manual: '人工复核', unbound: '未绑定检查项' } as const;
          console.log(`Diff 级审查：${report.passed ? '通过' : '未通过'} · 变更文件 ${report.changedFiles.length} 个 · 规则命中 ${report.rules.length} 条 · 缺口 ${report.gaps.length} 个 · 结论影响 ${report.verdictImpact}`);
          for (const rule of report.rules) {
            console.log(`- [${labels[rule.status]}] ${rule.ruleId} ${rule.description}（命中文件：${rule.matchedFiles.join('、')}）`);
            for (const evidence of rule.evidence) console.log(`  · 证据[${evidence.kind}] ${evidence.detail}`);
          }
          for (const item of report.impactMappedFiles) console.log(`- [项目级映射/${item.kind}] ${item.file}：${item.detail}`);
          if (report.uncoveredPaths.length > 0) console.log(`未覆盖路径：${report.uncoveredPaths.join('、')}`);
          for (const gap of report.gaps) console.log(`- [缺口/${gap.kind}] ${gap.detail}`);
          if (report.requiredScenes.length > 0) console.log(`必须重跑场景：${report.requiredScenes.join('、')}`);
          if (report.requiredCheckTypes.length > 0) console.log(`必须重跑检查类型：${report.requiredCheckTypes.join('、')}`);
          if (report.requiredChecks.length > 0) console.log(`必须重跑检查项：${report.requiredChecks.join('、')}`);
          if (report.runVerification) {
            console.log(`上次运行核对：${report.runVerification.runId} · ${report.runVerification.passed ? '通过' : '未通过'}${report.runSelection === 'latest' ? '（自动选取最近运行）' : ''}`);
            if (report.runVerification.missingScenes.length > 0) console.log(`漏跑场景：${report.runVerification.missingScenes.join('、')}`);
            if (report.runVerification.missingCheckTypes.length > 0) console.log(`漏跑检查类型：${report.runVerification.missingCheckTypes.join('、')}`);
            if (report.runVerification.missingChecks.length > 0) console.log(`漏跑检查项：${report.runVerification.missingChecks.join('、')}`);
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
