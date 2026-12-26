// E-201 代码审查适配器 CLI：静态分析/污点/复杂度/重复/死代码/API 兼容/依赖可达性 + 外部工具失败可见。
import type { Command } from 'commander';
import { stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { ConfigError } from '../config/load.js';
import { reviewCodeTarget } from '../code-review/engine.js';

interface CodeReviewOptions {
  target: string;
  baseline?: string;
  complexity: string;
  duplication: string;
  tool?: string[];
  out?: string;
  json?: boolean;
}

export function registerCodeReviewCommand(program: Command): void {
  program
    .command('code-review')
    .description('代码审查适配器：危险模式/注入/密钥/复杂度/重复/死代码/API 兼容/依赖可达性与外部工具状态')
    .option('--target <dir>', '要审查的项目目录', '.')
    .option('--baseline <dir>', 'API 兼容基线目录（对比同名文件导出符号，删除导出为阻断）')
    .option('--complexity <n>', '圈复杂度阈值', '10')
    .option('--duplication <n>', '重复代码窗口最小行数', '5')
    .option('--tool <name=command>', '外部审查工具（可重复；失败/不可用显式阻断）', (value: string, previous: string[] = []) => [...previous, value])
    .option('--out <file>', '把 JSON 报告写入文件')
    .option('--json', '输出 JSON 报告')
    .action(async (options: CodeReviewOptions) => {
      try {
        const target = path.resolve(options.target);
        try {
          const info = await stat(target);
          if (!info.isDirectory()) throw new ConfigError(`目标不是目录：${target}`);
        } catch (error) {
          if (error instanceof ConfigError) throw error;
          throw new ConfigError(`目标目录不存在：${target}`);
        }
        const complexity = Number(options.complexity);
        const duplication = Number(options.duplication);
        if (!Number.isInteger(complexity) || complexity <= 0) throw new ConfigError('--complexity 必须是正整数');
        if (!Number.isInteger(duplication) || duplication <= 0) throw new ConfigError('--duplication 必须是正整数');
        const externalTools: Array<{ name: string; command: string }> = [];
        for (const raw of options.tool ?? []) {
          const index = raw.indexOf('=');
          if (index <= 0 || index === raw.length - 1) throw new ConfigError(`--tool 需要 name=command 格式：${raw}`);
          externalTools.push({ name: raw.slice(0, index).trim(), command: raw.slice(index + 1).trim() });
        }
        const report = await reviewCodeTarget(target, {
          ...(options.baseline ? { baselineDir: path.resolve(options.baseline) } : {}),
          complexityThreshold: complexity,
          duplicationMinLines: duplication,
          ...(externalTools.length > 0 ? { externalTools } : {}),
        });
        if (options.out) await writeFile(path.resolve(options.out), `${JSON.stringify(report, null, 2)}\n`, 'utf8');
        if (options.json) {
          console.log(JSON.stringify(report, null, 2));
        } else {
          console.log(`代码审查：${report.passed ? '通过' : '未通过'} · 扫描 ${report.scannedFiles} 个文件 · 发现 ${report.findings.length} 项 · 结论影响 ${report.verdictImpact}`);
          for (const finding of report.findings) {
            console.log(`- [${finding.severity}/${finding.ruleId}] ${finding.file}${finding.line ? `:${finding.line}` : ''} ${finding.message}（${finding.evidence}）`);
          }
          for (const tool of report.tools) console.log(`外部工具 ${tool.name}：${tool.status}（${tool.detail}）`);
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
