#!/usr/bin/env node
import { Command } from 'commander';
import { mkdir, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { CONFIG_TEMPLATE, ConfigError, loadConfig } from '../config/load.js';
import { runProject } from '../run.js';
import { approveSceneBaseline } from '../baseline/approve.js';
import { renderConsoleSummary } from '../report/summary.js';
import { renderAdapterTable } from '../adapters/registry.js';
import { bugHistoryPath, readBugHistory } from '../history/bugs.js';
import { parseBudgetDuration } from '../explore/budget.js';
import { chaosSafetyError } from '../explore/safety.js';
import type { ExplorerBudgetConfig, RunResult } from '../types.js';
import { ensureDir, fileExists, readJson } from '../util.js';

const VERSION = '0.16.0';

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
    .description('火眼 EyeGuard · 统一门禁内核 + 多适配器：Web/API/CLI/桌面/2D/3D 游戏/库/性能/嵌入式，确定性断言、视觉交叉投票、自主/混沌探索、界面评审、录屏与帧间、引擎探针、压测与协议仿真')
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
        console.log('4. 自主探索：配置 explorer.enabled=true 与 provider 后执行 eyeguard explore <project>');
        console.log('5. 查看报告：eyeguard report <run_id>');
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
    .command('explore <project>')
    .description('自主探索 Web 页面或桌面应用：看-想-做-评 + 组合动作与混沌探索，输出状态图、轨迹、finding 与 bug 单')
    .option('-c, --config <path>', '配置文件路径', 'eyeguard.yaml')
    .option('--budget <duration>', '时间预算，如 10m、90s、0.5h')
    .option('--max-steps <n>', '最大探索步数（1~1000）')
    .option('--max-tokens <n>', '决策模型 token 上限')
    .option('--chaos', '启用混沌探索（仅 Web；默认关闭；非本机 base_url 需 allow_on_production）')
    .action(async (project: string, options: {
      config: string;
      budget?: string;
      maxSteps?: string;
      maxTokens?: string;
      chaos?: boolean;
    }) => {
      await guard(async () => {
        const config = await loadConfig(options.config);
        if (project !== config.project) {
          throw new Error(`配置中的 project 是「${config.project}」，与命令参数「${project}」不一致`);
        }
        if (!config.explorer.enabled) {
          throw new Error('配置中 explorer.enabled 未开启');
        }
        if (options.chaos) {
          if (config.type === 'desktop') {
            throw new Error('桌面探索暂不支持混沌探索；请移除 --chaos');
          }
          const safety = chaosSafetyError(config, true);
          if (safety) throw new Error(safety);
        }
        const explorerBudget: Partial<ExplorerBudgetConfig> = {};
        if (options.budget) explorerBudget.maxMinutes = parseBudgetDuration(options.budget);
        if (options.maxSteps !== undefined) {
          const value = Number(options.maxSteps);
          if (!Number.isInteger(value) || value < 1 || value > 1000) {
            throw new Error('--max-steps 必须是 1~1000 的整数');
          }
          explorerBudget.maxSteps = value;
        }
        if (options.maxTokens !== undefined) {
          const value = Number(options.maxTokens);
          if (!Number.isInteger(value) || value < 1000 || value > 10000000) {
            throw new Error('--max-tokens 必须是 1000~10000000 的整数');
          }
          explorerBudget.maxTokens = value;
        }
        const { result, runDir } = await runProject(config, {
          exploreOnly: true,
          explorerBudget,
          chaos: options.chaos ? true : undefined,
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
        const approved = await approveSceneBaseline({
          config,
          runId,
          scene: sceneName,
          force: options.force,
        });
        console.log(`已批准基线：${config.project} / ${sceneName}`);
        console.log(`批准人：${approved.meta.approvedBy}`);
        console.log(`批准时间：${approved.meta.approvedAt}`);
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

  program
    .command('adapters')
    .description('列出适配器能力、限制、判定可靠性与人工介入点')
    .action(async () => {
      await guard(async () => {
        console.log(renderAdapterTable());
      });
    });

  program
    .command('bugs')
    .description('查看跨运行 Bug 历史索引：新增、复发、未再出现与证据链')
    .option('-c, --config <path>', '配置文件路径', 'eyguard.yaml')
    .action(async (options: { config: string }) => {
      await guard(async () => {
        const config = await loadConfig(options.config);
        const file = bugHistoryPath(config);
        const { history, exists, warning } = await readBugHistory(file);
        console.log(`Bug 历史索引：${file}`);
        if (warning) console.log(`提示：${warning}`);
        if (!exists) {
          console.log('暂无历史记录。完成一次自主探索后会自动建立。');
          return;
        }
        if (history.scopes.length === 0) {
          console.log('索引中没有项目记录。');
          return;
        }
        for (const scope of history.scopes) {
          const current = scope.project === config.project && scope.type === config.type
            ? '（当前项目）'
            : '';
          const open = scope.bugs.filter((entry) => entry.status === 'open').length;
          const notSeen = scope.bugs.length - open;
          console.log('');
          console.log(`项目：${scope.project} [${scope.type}]${current}`);
          console.log(`最后运行：${scope.lastRunId ?? '-'}（${scope.lastRunAt ?? '-'}）`);
          console.log(`追踪：${scope.bugs.length} 个（开放 ${open} / 未再出现 ${notSeen}）`);
          if (scope.bugs.length === 0) {
            console.log('（没有历史 Bug）');
            continue;
          }
          for (const entry of scope.bugs) {
            const latest = entry.examples[entry.examples.length - 1];
            const status = entry.status === 'open' ? '开放' : '未再出现';
            console.log(
              `- [${status}] ${entry.fingerprint} ${entry.title}（${entry.severity} / ${entry.source} / ${entry.type}）· 出现 ${entry.occurrences} 次 · 首见 ${entry.firstSeen.runId} · 最近 ${entry.lastSeen.runId}`
              + (entry.status === 'not_seen' ? ` · 连续未出现 ${entry.missedRuns} 次` : '')
              + (latest ? ` · 证据 ${latest.artifact}` : ''),
            );
          }
        }
        console.log('');
        console.log('口径：未再出现只表示该次探索已完成且未复现，不等同于已修复。');
      });
    });

  program
    .command('causal <run_id>')
    .description('查看跨系统因果假设：证据清单、接缝覆盖、采纳与拒绝原因')
    .option('-c, --config <path>', '配置文件路径', 'eyguard.yaml')
    .action(async (runId: string, options: { config: string }) => {
      await guard(async () => {
        const config = await loadConfig(options.config);
        const runDir = path.resolve(config.configDir, '.eyeguard', 'runs', runId);
        const result = await readRunResult(runDir);
        const causal = result.causal;
        if (!causal) {
          console.log('本次运行未启用跨系统因果假设（config.causal.enabled=true 且配置 provider 后生效）。');
          return;
        }
        const statusLabel = {
          ran: '已完成',
          error: '生成异常',
          disabled: '未启用',
          no_evidence: '无可用证据',
        }[causal.status];
        console.log(`跨系统因果假设：${result.project} / ${result.runId}`);
        console.log(`状态：${statusLabel}${causal.reason ? `（${causal.reason}）` : ''}`);
        if (causal.provider) console.log(`模型：${causal.provider.name} / ${causal.provider.model}`);
        console.log(`证据：${causal.evidence.length} 条 · 假设：${causal.hypotheses.length} 条（有据 ${causal.hypotheses.filter((item) => item.status === 'supported').length} / 待验证 ${causal.hypotheses.filter((item) => item.status === 'unverified').length}）· 拒绝 ${causal.rejected.length} 条`);
        const cost = causal.costUsd === undefined ? '未配置单价' : `$${causal.costUsd.toFixed(6)}`;
        console.log(`用量：${causal.calls} 次调用（错误 ${causal.errors}）· ${causal.totalTokens} tokens · 成本 ${cost}`);
        console.log(`接缝：${causal.seams.filter((seam) => seam.observations > 0).map((seam) => `${seam.seam}(${seam.observations} 证据 / ${seam.hypotheses} 假设)`).join('、') || '无'}`);
        if (causal.evidence.length > 0) {
          console.log('');
          console.log('证据清单：');
          for (const item of causal.evidence) {
            console.log(`- ${item.id} [${item.bad ? '失败' : '正常'}] ${item.system}${item.scene ? ` @${item.scene}` : ''} ${item.kind}：${item.summary}`);
            if (item.artifact) console.log(`  产物：${item.artifact}`);
          }
        }
        if (causal.hypotheses.length > 0) {
          console.log('');
          console.log('采纳的假设：');
          for (const item of causal.hypotheses) {
            console.log(`- ${item.id} [${item.status === 'supported' ? '有据' : '待验证'}] ${item.title}（${item.seam} / ${item.confidence} / ${item.severity}）`);
            console.log(`  系统：${item.systems.join('、')} · 证据：${item.evidence.join(' / ')}（失败 ${item.badEvidence}）`);
            console.log(`  因果链：${item.cause}`);
            if (item.prediction) console.log(`  预测：${item.prediction}`);
          }
        }
        if (causal.rejected.length > 0) {
          console.log('');
          console.log('被拒绝的候选：');
          for (const item of causal.rejected) {
            console.log(`- ${item.title}（${item.seam ?? '无接缝'}）· ${item.evidence.join(' / ') || '无证据'} · ${item.reason}`);
          }
        }
        if (result.artifacts.causalJson) {
          console.log('');
          console.log(`数据：${path.join(runDir, result.artifacts.causalJson)}`);
        }
        console.log('');
        console.log('口径：有据只代表引用了失败证据，仍需人工确认因果链；有据假设只把结论压到需复核，不直接阻断。');
      });
    });

  program
    .command('mcp')
    .description('以 MCP Server（stdio）运行，供 Agent 调用 run_check/run_explore/get_report/approve_baseline/list_projects/list_adapters/list_bug_history/list_causal_hypotheses')
    .option('-c, --config <path>', '配置文件路径', 'eyeguard.yaml')
    .action(async (options: { config: string }) => {
      await guard(async () => {
        const { startMcpServer } = await import('../mcp/server.js');
        await startMcpServer({ configPath: options.config });
      });
    });

  await program.parseAsync(process.argv);
}

main().catch((error) => {
  console.error(`错误：${(error as Error).message}`);
  process.exit(2);
});
