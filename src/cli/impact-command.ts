// E-003 变更影响 CLI：git diff 或 --files 清单 → review_coverage.paths 映射 → 必须重跑的审查项/场景/检查项。
import type { Command } from 'commander';
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { ConfigError, loadConfig } from '../config/load.js';
import { findLatestRunResult, readRunResult } from '../baseline/run-store.js';
import { evaluateProjectChangeImpact, verifyImpactAgainstRun } from '../review-coverage/change-impact.js';
import { expandChangedByDependencies } from '../review-coverage/dependency-impact.js';

export interface ImpactFileOptions {
  files?: string;
  base?: string;
  head?: string;
  workingTree?: boolean;
}

interface ImpactOptions extends ImpactFileOptions {
  config: string;
  run?: string;
  followImports?: boolean;
  json?: boolean;
}

export async function collectChangedFiles(options: ImpactFileOptions, configDir: string): Promise<string[]> {
  if (options.files) {
    const file = path.resolve(options.files);
    const text = await readFile(file, 'utf8');
    return text.replace(/^\uFEFF/, '').split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  }
  if (!options.base) {
    throw new ConfigError('impact 需要 --base <ref>（Git 基线）或 --files <file>（变更文件清单）');
  }
  const range = options.workingTree ? [options.base] : [`${options.base}...${options.head ?? 'HEAD'}`];
  try {
    const output = execFileSync('git', ['diff', '--name-only', '--relative', ...range], {
      cwd: configDir,
      encoding: 'utf8',
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return output.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  } catch (error) {
    const detail = (error as { stderr?: string }).stderr?.trim()
      || (error as Error).message;
    throw new ConfigError(`Git 变更收集失败：${detail}`);
  }
}

export function registerImpactCommand(program: Command): void {
  program
    .command('impact')
    .description('基于 Git 变更与 review_coverage.paths 推导必须重跑的审查项、场景与检查项')
    .option('-c, --config <path>', '配置文件路径', 'eyguard.yaml')
    .option('--base <ref>', 'Git 基线 ref（默认使用 base...head 三点 diff）')
    .option('--head <ref>', 'Git 目标 ref（默认 HEAD）', 'HEAD')
    .option('--working-tree', '比较工作区/暂存区与 base（git diff base）')
    .option('--files <file>', '从换行分隔文件读取变更文件清单（替代 git diff，相对路径按配置目录匹配）')
    .option('--run <run_id|latest>', '核对指定历史运行（或 latest 自动选取当前项目最近一次运行）是否遗漏变更影响推导出的必须重跑项')
    .option('--no-follow-imports', '不展开相对 import 依赖闭包（默认按工程文件 import 关系扩大命中）')
    .option('--json', '输出 JSON 报告')
    .action(async (options: ImpactOptions) => {
      try {
        const config = await loadConfig(options.config);
        if (!config.reviewCoverage?.enabled) {
          throw new ConfigError('review_coverage.enabled 必须为 true 才能执行 impact');
        }
        const changedFiles = await collectChangedFiles(options, config.configDir);
        let dependencyMatches: Record<string, string[]> = {};
        let dependencyNotes: string[] = [];
        if (options.followImports !== false) {
          const expansion = await expandChangedByDependencies(config.reviewCoverage, config.configDir, changedFiles);
          dependencyMatches = expansion.dependencyMatches;
          dependencyNotes = expansion.notes;
        }
        const evaluated = evaluateProjectChangeImpact(config, changedFiles, dependencyMatches);
        const report = dependencyNotes.length > 0
          ? { ...evaluated, notes: [...evaluated.notes, ...dependencyNotes] }
          : evaluated;
        let verification: ReturnType<typeof verifyImpactAgainstRun> | undefined;
        let runSelection: 'explicit' | 'latest' | undefined;
        if (options.run) {
          if (options.run === 'latest') {
            const latest = await findLatestRunResult(config);
            if (!latest) {
              throw new ConfigError(`找不到项目 ${config.project} 的历史运行结果，无法自动核对最近运行`);
            }
            verification = verifyImpactAgainstRun(report, latest.result);
            runSelection = 'latest';
          } else {
            const { result: runResult } = await readRunResult(config, options.run);
            verification = verifyImpactAgainstRun(report, runResult);
            runSelection = 'explicit';
          }
        }
        const rank = { none: 0, needs_review: 1, blocked: 2 } as const;
        const overallImpact = verification && rank[verification.verdictImpact] > rank[report.verdictImpact]
          ? verification.verdictImpact
          : report.verdictImpact;
        const passed = overallImpact === 'none';
        if (options.json) {
          const output = verification
            ? { ...report, runSelection, runVerification: verification }
            : report;
          console.log(JSON.stringify(output, null, 2));
        } else {
          const count = (status: string): number => report.items.filter((item) => item.status === status).length;
          console.log(`变更影响：${passed ? '通过' : '未通过'} · 变更文件 ${report.changedFiles.length} 个 · 结论影响 ${overallImpact}`);
          console.log(`影响项：${report.items.length}（可自动重跑 ${count('impacted')} / 人工 ${count('human')} / 未绑定 ${count('unbound')}）`);
          for (const item of report.items) {
            const label = { impacted: '可自动重跑', human: '人工复核', unbound: '未绑定检查项' }[item.status];
            const bindings = [
              item.scenes.length > 0 ? `场景 ${item.scenes.join('、')}` : '',
              item.checkTypes.length > 0 ? `检查类型 ${item.checkTypes.join('、')}` : '',
              item.checks.length > 0 ? `检查项 ${item.checks.join('、')}` : '',
            ].filter(Boolean).join(' / ') || '-';
            console.log(`- [${label}] ${item.requirementId} ${item.description}（命中文件：${item.matchedFiles.join('、')}）→ ${bindings}${item.reason ? `；${item.reason}` : ''}`);
          }
          if (report.requiredScenes.length > 0) console.log(`必须重跑场景：${report.requiredScenes.join('、')}`);
          if (report.requiredCheckTypes.length > 0) console.log(`必须重跑检查类型：${report.requiredCheckTypes.join('、')}`);
          if (report.requiredChecks.length > 0) console.log(`必须重跑检查项：${report.requiredChecks.join('、')}`);
          if (report.configChanged) console.log('配置文件变更：必须重跑全部场景');
          for (const contract of report.contracts) {
            console.log(`受影响契约：[${contract.kind}] ${contract.path} → 场景 ${contract.scenes.join('、')}`);
          }
          for (const baseline of report.baselines) {
            console.log(`受影响基线：${baseline.scene}（${baseline.files.join('、')}）`);
          }
          if (report.uncoveredFiles.length > 0) console.log(`未映射文件：${report.uncoveredFiles.join('、')}`);
          if (verification) {
            console.log(`上次运行核对：${verification.runId} · ${verification.passed ? '通过' : '未通过'} · 结论影响 ${verification.verdictImpact}${runSelection === 'latest' ? '（自动选取最近运行）' : ''}`);
            if (verification.missingScenes.length > 0) console.log(`漏跑场景：${verification.missingScenes.join('、')}`);
            if (verification.missingCheckTypes.length > 0) console.log(`漏跑检查类型：${verification.missingCheckTypes.join('、')}`);
            if (verification.missingChecks.length > 0) console.log(`漏跑检查项：${verification.missingChecks.join('、')}`);
            for (const note of verification.notes) console.log(`核对说明：${note}`);
          }
          for (const note of report.notes) console.log(`说明：${note}`);
          console.log(`边界：${report.boundary}`);
        }
        process.exitCode = passed ? 0 : overallImpact === 'blocked' ? 2 : 1;
      } catch (error) {
        if (error instanceof ConfigError) console.error(`配置错误：${error.message}`);
        else console.error(`错误：${(error as Error).message}`);
        process.exitCode = 2;
      }
    });
}
