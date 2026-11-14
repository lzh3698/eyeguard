#!/usr/bin/env node
import { Command } from 'commander';
import { mkdir, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { CONFIG_TEMPLATE, ConfigError, loadConfig } from '../config/load.js';
import { runProject } from '../run.js';
import { installBaseline } from '../baseline/store.js';
import { renderConsoleSummary } from '../report/summary.js';
import type { RunResult } from '../types.js';
import { ensureDir, fileExists, readJson, safeSegment } from '../util.js';

const VERSION = '0.1.0';

async function guard(action: () => Promise<void>): Promise<void> {
  try {
    await action();
  } catch (error) {
    if (error instanceof ConfigError) {
      console.error(`配置错误：${error.message}`);
    } else {
      console.error(`错误：${(error as Error).message}`);
    }
    process.exitCode = 2;
  }
}

async function readRunResult(runDir: string): Promise<RunResult> {
  const resultPath = path.join(runDir, 'result.json');
  if (!(await fileExists(resultPath))) {
    throw new Error(`找不到运行结果：${resultPath}`);
  }
  return readJson<RunResult>(resultPath);
}

async function main(): Promise<void> {
  const program = new Command();
  program
    .name('eyeguard')
    .description('火眼 EyeGuard · P0 确定性基线闭环')
    .version(VERSION);

  program
    .command('init')
    .description('在当前目录生成 eyeguard.yaml 与 .eyeguard 目录')
    .option('-d, --dir <dir>', '目标目录，默认当前目录')
    .option('-f, --force', '覆盖已存在的配置')
    .action(async (options: { dir?: string; force?: boolean }) => {
      await guard(async () => {
        const targetDir = path.resolve(options.dir ?? process.cwd());
        await mkdir(targetDir, { recursive: true });
        const configPath = path.join(targetDir, 'eyeguard.yaml');
        if ((await fileExists(configPath)) && !options.force) {
          throw new Error(`配置文件已存在：${configPath}（使用 --force 覆盖）`);
        }
        await writeFile(configPath, CONFIG_TEMPLATE, 'utf8');
        await ensureDir(path.join(targetDir, '.eyeguard', 'baselines'));
        await ensureDir(path.join(targetDir, '.eyeguard', 'runs'));
        console.log(`已创建配置：${configPath}`);
        console.log('');
        console.log('下一步：');
        console.log('1. 修改 base_url、start_command 与 scenes');
        console.log('2. 运行：eyeguard run <project> --config <配置文件>');
        console.log('3. 首次运行后人工确认截图，再执行：eyeguard approve <run_id> <scene>');
        console.log('4. 查看报告：eyeguard report <run_id>');
      });
    });

  program
    .command('run <project>')
    .description('运行场景检查并生成三态结论与报告')
    .option('-c, --config <path>', '配置文件路径', 'eyeguard.yaml')
    .option('-s, --scene <name>', '只运行指定场景')
    .action(async (project: string, options: { config: string; scene?: string }) => {
      await guard(async () => {
        const config = await loadConfig(options.config);
        if (project !== config.project) {
          throw new Error(`配置中的 project 是「${config.project}」，与命令参数「${project}」不一致`);
        }
        const { result, runDir } = await runProject(config, {
          sceneName: options.scene,
          onProgress: (message) => console.log(`· ${message}`),
        });
        console.log(renderConsoleSummary(result, runDir));
        process.exitCode = result.verdict === 'pass' ? 0 : result.verdict === 'needs_review' ? 1 : 2;
      });
    });

  program
    .command('approve <run_id> <scene>')
    .description('人工批准某次运行的截图作为新基线')
    .option('-c, --config <path>', '配置文件路径', 'eyeguard.yaml')
    .option('-f, --force', '即使场景被阻断也批准（不推荐）')
    .action(async (runId: string, sceneName: string, options: { config: string; force?: boolean }) => {
      await guard(async () => {
        const config = await loadConfig(options.config);
        const runDir = path.resolve(config.configDir, '.eyeguard', 'runs', runId);
        const result = await readRunResult(runDir);
        if (result.project !== config.project) {
          throw new Error(`该运行属于项目「${result.project}」，与配置项目「${config.project}」不一致`);
        }
        const scene = result.scenes.find((item) => item.name === sceneName);
        if (!scene) throw new Error(`运行 ${runId} 中没有场景「${sceneName}」`);
        if (scene.verdict === 'blocked' && !options.force) {
          throw new Error('该场景当前为「阻断」，拒绝批准基线；确认截图无误可加 --force');
        }
        const currentAbs = path.join(runDir, 'scenes', safeSegment(sceneName), 'current.png');
        if (!(await fileExists(currentAbs))) {
          throw new Error(`该运行没有场景「${sceneName}」的 current.png 截图`);
        }
        const meta = await installBaseline(config, sceneName, {
          sourceImage: currentAbs,
          runId,
          viewport: [config.viewport.width, config.viewport.height],
        });
        console.log(`已批准基线：${config.project} / ${sceneName}`);
        console.log(`批准人：${meta.approvedBy}`);
        console.log(`批准时间：${meta.approvedAt}`);
        console.log(`基线文件：${path.join(config.configDir, config.baseline.dir, config.project, sceneName, 'baseline.png')}`);
      });
    });

  program
    .command('report <run_id>')
    .description('查看指定运行的报告路径与摘要')
    .option('-c, --config <path>', '配置文件路径', 'eyeguard.yaml')
    .action(async (runId: string, options: { config: string }) => {
      await guard(async () => {
        const config = await loadConfig(options.config);
        const runDir = path.resolve(config.configDir, '.eyeguard', 'runs', runId);
        const result = await readRunResult(runDir);
        console.log(renderConsoleSummary(result, runDir));
      });
    });

  program
    .command('list')
    .description('列出最近的运行记录')
    .option('-c, --config <path>', '配置文件路径', 'eyeguard.yaml')
    .action(async (options: { config: string }) => {
      await guard(async () => {
        const config = await loadConfig(options.config);
        const runsDir = path.resolve(config.configDir, '.eyeguard', 'runs');
        if (!(await fileExists(runsDir))) {
          console.log('暂无运行记录。');
          return;
        }
        const entries = await readdir(runsDir, { withFileTypes: true });
        const rows: Array<{ runId: string; verdict: string; project: string; createdAt: string; scenes: number }> = [];
        for (const entry of entries) {
          if (!entry.isDirectory()) continue;
          try {
            const result = await readRunResult(path.join(runsDir, entry.name));
            rows.push({
              runId: result.runId,
              verdict: result.verdictLabel,
              project: result.project,
              createdAt: result.createdAt,
              scenes: result.summary.sceneCount,
            });
          } catch {
            // 跳过不完整或损坏的运行目录
          }
        }
        if (rows.length === 0) {
          console.log('暂无运行记录。');
          return;
        }
        rows.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
        console.log(`运行记录（${rows.length} 条，最多显示 30 条）：`);
        for (const row of rows.slice(0, 30)) {
          console.log(`${row.runId}  ${row.verdict}  ${row.project}  场景 ${row.scenes}  ${row.createdAt}`);
        }
      });
    });

  await program.parseAsync(process.argv);
}

main().catch((error) => {
  console.error(`错误：${(error as Error).message}`);
  process.exit(2);
});
