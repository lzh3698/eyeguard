#!/usr/bin/env node
import { Command } from 'commander';
import { mkdir, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { configTemplateForProfile, ConfigError, loadConfig } from '../config/load.js';
import { runProject } from '../run.js';
import { runSecurityReview } from '../security/runner.js';
import { approveSceneBaseline } from '../baseline/approve.js';
import { approvePerfBaseline } from '../baseline/perf.js';
import { approveSpec, specStatus } from '../spec/engine.js';
import { summarizeBaselineBindings } from '../spec/baselines.js';
import { addException, exceptionFilePath, revokeException, validateExceptions } from '../review-exceptions/engine.js';
import {
  analyzeBaselineImpact,
  auditBaselines,
  type BaselineImpact,
} from '../baseline/governance.js';
import { baselineImagePath } from '../baseline/store.js';
import { renderConsoleSummary } from '../report/summary.js';
import { adapterDiffKindLabel, adapterDiffStatusLabel } from '../diff/adapter.js';
import { renderAdapterTable } from '../adapters/registry.js';
import {
  ENGINE_BRIDGE_CONTRACT,
  getEngineAdapter,
  listEngineAdapters,
  supportedEngineKinds,
} from '../probe/engines.js';
import { bugHistoryPath, readBugHistory } from '../history/bugs.js';
import { parseBudgetDuration } from '../explore/budget.js';
import { chaosSafetyError } from '../explore/safety.js';
import { buildTrend, renderTrendConsole, saveTrendReport } from '../trend/trend.js';
import { recordTriage, TRIAGE_LABELS, TRIAGE_OUTCOMES, triagePath, type TriageOutcome } from '../report/triage.js';
import { resolveRunDir } from '../baseline/run-store.js';
import {
  loadSoakReport,
  parseSoakDuration,
  parseSoakInterval,
  parseSoakRunCount,
  runSoak,
  soakExitCode,
} from '../soak/run.js';
import { renderSoakConsole } from '../soak/report.js';
import { monitorExitCode, parseMonitorAlertOn, runMonitor } from '../monitor/run.js';
import { renderMonitorConsole } from '../monitor/report.js';
import { governanceExitCode, governanceStatus, signGovernanceItem } from '../governance/ledger.js';
import { formalExitCode, renderFormalConsole, runFormalCheck } from '../formal/run.js';
import { renderGovernanceStatus } from '../governance/report.js';
import {
  exportStrategyProfile,
  importStrategyProfile,
  loadStrategyProfiles,
  prepareStrategy,
  profileTopTargets,
  readStrategyProfile,
  strategyProfilePath,
} from '../strategy/strategy.js';
import type { AdapterDiffReport, ExplorerBudgetConfig, GateProfile, RunResult, StrategyMigration } from '../types.js';
import { createRunDirectory, ensureDir, fileExists, readJson } from '../util.js';
import { VERSION } from '../version.js';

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
  const result = await readJson<RunResult>(resultPath);
  // 损坏或旧版本的 result.json 可能缺字段；list/report 等命令会直接读取并排序，
  // 这里统一拒绝结构不完整的记录，避免 undefined.localeCompare 之类的运行时异常。
  if (!result || typeof result !== 'object'
    || typeof result.runId !== 'string'
    || typeof result.createdAt !== 'string'
    || typeof result.project !== 'string'
    || !result.summary
    || !Array.isArray(result.scenes)) {
    throw new Error(`运行结果结构不完整：${resultPath}`);
  }
  return result;
}

function formatRatio(value: number | undefined): string {
  return typeof value === 'number' && Number.isFinite(value) ? `${(value * 100).toFixed(2)}%` : '未知';
}

const INTEGRITY_LABELS: Record<string, string> = {
  ok: '正常',
  missing_meta: '缺少 meta.json',
  missing_image: '图片缺失',
  sha_mismatch: '哈希不一致',
};

const DRIFT_LABELS: Record<string, string> = {
  ok: '无漂移',
  watch: '接近阈值',
  alert: '漂移告警',
};

function printBaselineImpact(impact: BaselineImpact): void {
  const actionLabel = { create: '新建基线', replace: '替换基线', unchanged: '基线不变' }[impact.action];
  console.log(`基线影响：${actionLabel}`);
  if (impact.diff.status === 'compared') {
    console.log(`像素差异：${formatRatio(impact.diff.ratio)}（阈值 ${formatRatio(impact.diff.threshold)}，差异像素 ${impact.diff.diffPixels ?? 0}/${impact.diff.totalPixels ?? 0}）`);
  } else if (impact.diff.status === 'size_mismatch') {
    console.log(`尺寸变化：${impact.diff.previousSize?.join('x') ?? '?'} → ${impact.diff.candidateSize?.join('x') ?? '?'}`);
  } else {
    console.log(`像素差异：${impact.diff.message ?? impact.diff.status}`);
  }
  if (impact.previous.exists) {
    console.log(`旧基线：${impact.previous.approvedAt ?? '未知时间'} · ${impact.previous.approvedBy ?? '未知审批人'} · 运行 ${impact.previous.runId ?? '-'}`);
    console.log(`旧基线状态：${INTEGRITY_LABELS[impact.previous.integrity] ?? impact.previous.integrity} · 历史 ${impact.previous.historyVersions} 版 · 已审批 ${impact.previous.approvals} 次`);
  } else {
    console.log('旧基线：无');
  }
  console.log(`漂移：${DRIFT_LABELS[impact.drift.status] ?? impact.drift.status}${impact.drift.consecutive > 0 ? `（最近连续 ${impact.drift.consecutive} 次接近阈值：${impact.drift.ratios.map((ratio) => formatRatio(ratio)).join('、')}）` : ''}`);
  if (impact.warnings.length > 0) {
    console.log('影响警告：');
    for (const warning of impact.warnings) {
      console.log(`- [${warning.code}] ${warning.message}`);
    }
  }
  if (impact.blocking.length > 0) {
    console.log(`阻断：${impact.blocking.join('；')}`);
  }
  console.log(`影响范围：${impact.scope}`);
  console.log(`后续运行：${impact.futureRuns}`);
  console.log(`本次结论：${impact.verdictImpact}`);
  console.log(`影响产物：${impact.artifact}`);
}

function printStrategyMigration(migration: StrategyMigration, preview: boolean): void {
  const statusLabel = {
    applied: '已生成迁移提示',
    disabled: '未启用',
    no_sources: '无其它项目档案',
    no_hints: '档案不足以生成提示',
  }[migration.status];
  console.log(`迁移${preview && !migration.enabled ? '预览' : ''}：${statusLabel}${migration.reason ? `（${migration.reason}）` : ''}`);
  if (migration.sources.length > 0) {
    console.log('参考来源：');
    for (const source of migration.sources) {
      console.log(`- ${source.project} [${source.type}/${source.adapter}] · 相关度 ${source.relevance} · ${source.steps} 步 · ${source.sameAdapter ? '同适配器' : '跨适配器'}`);
    }
  }
  if (migration.hints.length > 0) {
    console.log('迁移提示：');
    for (const hint of migration.hints) {
      console.log(`- ${hint.id} [${hint.kind}/${hint.confidence}] ${hint.text}（来源 ${hint.sourceProjects.join('、')}）`);
    }
  }
  if (migration.warnings.length > 0) {
    console.log('迁移警告：');
    for (const warning of migration.warnings) console.log(`- ${warning}`);
  }
}

function printAdapterDiff(report: AdapterDiffReport, runDir: string): void {
  console.log(`适配器差异：${report.summary.total} 项 · 相同 ${report.summary.same} · 有变化 ${report.summary.changed} · 新增 ${report.summary.added} · 移除 ${report.summary.removed} · 无参考 ${report.summary.noReference} · 读取失败 ${report.summary.errors}`);
  console.log(`参考运行：${report.reference.runId ?? '无'}`);
  console.log('结论影响：无；差异报告只用于人工复核，不改变三态门禁。');
  for (const item of report.items.slice(0, 100)) {
    console.log(`- [${adapterDiffKindLabel(item.kind)}] ${item.scene} / ${item.name}：${adapterDiffStatusLabel(item.status)}（${item.changes.length} 处${item.truncated ? '，已截断' : ''}）`);
    for (const change of item.changes.slice(0, 12)) {
      console.log(`  · ${change.kind} ${change.path}：${change.before ?? '-'} → ${change.after ?? '-'}`);
    }
    if (item.changes.length > 12) console.log(`  · … 其余 ${item.changes.length - 12} 处见 JSON`);
    if (item.error) console.log(`  · 读取失败：${item.error}`);
  }
  if (report.items.length > 100) console.log(`- … 其余 ${report.items.length - 100} 项见 JSON`);
  console.log(`数据：${path.join(runDir, 'adapter-diffs.json')}`);
}

function renderEngineList(): string {
  const lines: string[] = [];
  lines.push(`引擎探针适配（${listEngineAdapters().length} 个，桥契约 ${ENGINE_BRIDGE_CONTRACT}）：`);
  lines.push('');
  for (const adapter of listEngineAdapters()) {
    const transports = adapter.transports
      .map((transport) => (transport === 'page' ? '页面' : 'HTTP 端点'))
      .join('+');
    lines.push(`● ${adapter.id} · ${adapter.name} · ${adapter.dimension} · ${transports}`);
    lines.push(`  ${adapter.summary}`);
    lines.push(`  桥文件：${adapter.bridgeFiles.map((file) => file.path).join('、')}`);
  }
  lines.push('');
  lines.push('查看接入方式与配置：eyeguard engines <kind>');
  return lines.join('\n');
}

function renderEngineDetail(kind: string): string {
  const adapter = getEngineAdapter(kind);
  if (!adapter) {
    throw new Error(
      `不支持的引擎：${kind}。可用：${supportedEngineKinds().join(' / ')}（也接受常见别名）`,
    );
  }
  const lines: string[] = [];
  lines.push(`引擎探针适配：${adapter.name}（${adapter.id}）`);
  lines.push(`别名：${adapter.aliases.join('、')}`);
  lines.push(`维度：${adapter.dimension}`);
  lines.push(`传输：${adapter.transports.map((transport) => (transport === 'page' ? '页面表达式' : 'HTTP 端点')).join(' / ')}`);
  lines.push(`摘要：${adapter.summary}`);
  lines.push('');
  lines.push('能力：');
  for (const item of adapter.capabilities) lines.push(`- ${item}`);
  lines.push('限制：');
  for (const item of adapter.limitations) lines.push(`- ${item}`);
  lines.push('');
  lines.push(`接入：${adapter.install}`);
  lines.push(`推荐字段：${adapter.recommendedFields.join('、')}`);
  lines.push('');
  lines.push('配置示例：');
  lines.push(`engine:
  kind: ${adapter.id}`);
  if (adapter.id === 'unreal') {
    lines.push('  probe_endpoint: http://127.0.0.1:5203/probe');
  } else if (adapter.transports.includes('endpoint')) {
    lines.push('  probe_expr: "window.__EYEGUARD_PROBE__"');
    lines.push('  # 原生构建或跨进程引擎改用：');
    lines.push('  # probe_endpoint: http://127.0.0.1:5203/probe');
  } else {
    lines.push('  probe_expr: "window.__EYEGUARD_PROBE__"');
  }
  lines.push('  probe_timeout_ms: 2000');
  lines.push('');
  lines.push('桥文件：');
  for (const file of adapter.bridgeFiles) {
    lines.push(`- ${file.path}（${file.role}）`);
  }
  lines.push('');
  lines.push(`桥标记：eyeguard_bridge = { contract: "${ENGINE_BRIDGE_CONTRACT}", engine: "${adapter.id}", version: "1.0.0" }`);
  lines.push('口径：缺少桥标记只提示；桥契约或 engine 归属不一致会阻断探针动作。');
  return lines.join('\n');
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
    .option('-p, --profile <profile>', '配置预设：standard / release', 'standard')
    .option('-f, --force', '覆盖已存在的配置')
    .action(async (options: { dir?: string; profile: string; force?: boolean }) => {
      await guard(async () => {
        if (options.profile !== 'standard' && options.profile !== 'release') {
          throw new Error('--profile 只支持 standard / release');
        }
        const targetDir = path.resolve(options.dir ?? process.cwd());
        await mkdir(targetDir, { recursive: true });
        const configPath = path.join(targetDir, 'eyeguard.yaml');
        if ((await fileExists(configPath)) && !options.force) {
          throw new Error(`配置文件已存在：${configPath}（使用 --force 覆盖）`);
        }
        await writeFile(configPath, configTemplateForProfile(options.profile as GateProfile), 'utf8');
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
        console.log('6. 查看 API/CLI/协议帧差异：eyeguard diff <run_id>');
        console.log('7. 长时浸泡：eyeguard soak <project> --config <配置文件> --runs 10 --interval 5s');
      });
    });

  program
    .command('run <project>')
    .description('运行场景检查并生成三态结论与报告')
    .option('-c, --config <path>', '配置文件路径', 'eyeguard.yaml')
    .option('-s, --scene <name>', '只运行指定场景（联合配置下为联合场景名）')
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
    .command('security <project>')
    .description('独立运行已配置的项目安全审查，输出发现、门禁影响和证据路径')
    .option('-c, --config <path>', '配置文件路径', 'eyeguard.yaml')
    .option('-t, --target <url>', 'DAST 目标；省略则使用配置中的 base_url')
    .action(async (project: string, options: { config: string; target?: string }) => {
      await guard(async () => {
        const config = await loadConfig(options.config);
        if (project !== config.project) {
          throw new Error(`配置中的 project 是「${config.project}」，与命令参数「${project}」不一致`);
        }
        if (!config.security.enabled) {
          throw new Error('当前项目未启用安全审查：请在 eyeguard.yaml 中设置 security.enabled: true');
        }
        const { dir: runDir } = await createRunDirectory(config.configDir, path.join('.eyeguard', 'security-runs'), `security-${config.project}`);
        const security = await runSecurityReview(config, {
          runDir,
          target: options.target,
          onProgress: (message) => console.log(`· ${message}`),
        });
        console.log(`安全审查：${security.status}`);
        console.log(`门禁影响：${security.verdictImpact}`);
        console.log(`发现：${security.summary.open} 开放 / ${security.summary.accepted} 已接受 / ${security.summary.falsePositive} 误报 / ${security.summary.scannerErrors} 扫描错误`);
        for (const item of security.findings.slice(0, 20)) {
          console.log(`- [${item.severity}] ${item.ruleId}：${item.title}${item.file ? `（${item.file}${item.line ? `:${item.line}` : ''}）` : ''}`);
        }
        if (security.findings.length > 20) console.log(`另有 ${security.findings.length - 20} 项发现，详见安全报告。`);
        for (const reason of security.reasons) console.log(`原因：${reason}`);
        console.log(`产物：${runDir}`);
        process.exitCode = security.verdictImpact === 'blocked' ? 2 : security.verdictImpact === 'needs_review' ? 1 : 0;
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
        if (config.joint.enabled) {
          throw new Error('联合场景不支持自主探索；请改用 eyeguard run');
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
    .command('soak <project>')
    .description('按轮数或时长重复运行，记录长稳趋势、逐轮证据与聚合报告')
    .option('-c, --config <path>', '配置文件路径', 'eyeguard.yaml')
    .option('--runs <n>', '最大运行轮数（1～100000）')
    .option('--duration <duration>', '时间上限，如 30s、10m、2h、250ms（1ms～30 天）')
    .option('--interval <duration>', '轮间间隔，如 0、5s、1m（0～24 小时）')
    .option('--stop-on <verdict>', '首次需复核或阻断时提前停止：needs_review | block')
    .option('-s, --scene <name>', '只浸泡指定场景（联合配置下为联合场景名）')
    .action(async (project: string, options: {
      config: string;
      runs?: string;
      duration?: string;
      interval?: string;
      stopOn?: string;
      scene?: string;
    }) => {
      await guard(async () => {
        const config = await loadConfig(options.config);
        if (project !== config.project) {
          throw new Error(`配置中的 project 是「${config.project}」，与命令参数「${project}」不一致`);
        }
        if (options.stopOn !== undefined && options.stopOn !== 'needs_review' && options.stopOn !== 'block') {
          throw new Error('--stop-on 只支持 needs_review 或 block');
        }
        const controller = new AbortController();
        const onSignal = (): void => {
          console.log('收到停止信号：完成当前轮后停止，并保留已有证据。');
          controller.abort();
        };
        process.once('SIGINT', onSignal);
        process.once('SIGTERM', onSignal);
        try {
          const report = await runSoak(config, {
            maxRuns: options.runs === undefined ? undefined : parseSoakRunCount(options.runs),
            durationMs: options.duration === undefined ? undefined : parseSoakDuration(options.duration),
            intervalMs: options.interval === undefined ? 0 : parseSoakInterval(options.interval),
            stopOnVerdict: options.stopOn as 'needs_review' | 'block' | undefined,
            scene: options.scene,
            signal: controller.signal,
            onProgress: (message) => console.log(`· ${message}`),
          });
          console.log(renderSoakConsole(report));
          process.exitCode = soakExitCode(report);
        } finally {
          process.removeListener('SIGINT', onSignal);
          process.removeListener('SIGTERM', onSignal);
        }
      });
    });

  program
    .command('monitor <project>')
    .description('对已部署环境做运行时合成监控：重复运行、告警与回归种子回灌')
    .option('-c, --config <path>', '配置文件路径', 'eyeguard.yaml')
    .option('--target <url>', '覆盖 base_url 的已部署目标（http/https）')
    .option('--runs <n>', '监控轮数（1～1000）', '1')
    .option('--interval <duration>', '轮间间隔，如 0、30s、5m（0～24 小时）', '0')
    .option('--alert-on <list>', '触发告警的结论：needs_review,blocked 或 none', 'needs_review,blocked')
    .option('--slo-p95 <ms>', '性能 p95 超过该毫秒数时告警')
    .option('--webhook <url>', '告警 Webhook（POST JSON，http/https）')
    .option('--no-regression', '不写入项目级回归种子')
    .option('-s, --scene <name>', '只监控指定场景（联合配置下为联合场景名）')
    .action(async (project: string, options: {
      config: string;
      target?: string;
      runs?: string;
      interval?: string;
      alertOn?: string;
      sloP95?: string;
      webhook?: string;
      regression?: boolean;
      scene?: string;
    }) => {
      await guard(async () => {
        const config = await loadConfig(options.config);
        if (project !== config.project) {
          throw new Error(`配置中的 project 是「${config.project}」，与命令参数「${project}」不一致`);
        }
        const runs = Number(options.runs ?? '1');
        if (!Number.isInteger(runs) || runs < 1 || runs > 1000) {
          throw new Error('--runs 必须是 1~1000 的整数');
        }
        const sloP95Ms = options.sloP95 === undefined ? undefined : Number(options.sloP95);
        if (sloP95Ms !== undefined && (!Number.isFinite(sloP95Ms) || sloP95Ms <= 0)) {
          throw new Error('--slo-p95 必须是正数毫秒');
        }
        const controller = new AbortController();
        const onSignal = (): void => {
          console.log('收到停止信号：完成当前轮后停止，并保留已有监控证据。');
          controller.abort();
        };
        process.once('SIGINT', onSignal);
        process.once('SIGTERM', onSignal);
        try {
          const report = await runMonitor(config, {
            target: options.target,
            maxRuns: runs,
            intervalMs: parseSoakInterval(options.interval ?? '0'),
            alertOn: parseMonitorAlertOn(options.alertOn ?? 'needs_review,blocked'),
            sloP95Ms,
            webhook: options.webhook,
            scene: options.scene,
            writeRegressionSeeds: options.regression !== false,
            signal: controller.signal,
            onProgress: (message) => console.log(`· ${message}`),
          });
          console.log(renderMonitorConsole(report));
          process.exitCode = monitorExitCode(report);
        } finally {
          process.removeListener('SIGINT', onSignal);
          process.removeListener('SIGTERM', onSignal);
        }
      });
    });

  program
    .command('formal-check <project>')
    .description('对三态聚合与 state_machine 契约运行 TLA+/TLC 有限模型检查（OPT-L2-3）')
    .option('-c, --config <path>', '配置文件路径', 'eyeguard.yaml')
    .option('--spec <path...>', '额外 TLA+ 模型路径（需要同名 .cfg）')
    .option('--no-builtin', '不运行内置三态聚合模型')
    .option('--no-state-machine', '不从配置生成状态机模型')
    .option('--only <text>', '只运行标题或场景包含该文本的状态机')
    .option('--timeout <ms>', '单项 TLC 超时（毫秒）', '120000')
    .option('--java <path>', 'Java 可执行文件（默认 EYEGUARD_JAVA 或 .tools/jre）')
    .option('--tla-jar <path>', 'tla2tools.jar（默认 EYEGUARD_TLA_JAR 或 .tools/tla2tools.jar）')
    .option('--json', '输出机器可读 JSON')
    .action(async (project: string, options: {
      config: string;
      spec?: string[];
      builtin?: boolean;
      stateMachine?: boolean;
      only?: string;
      timeout?: string;
      java?: string;
      tlaJar?: string;
      json?: boolean;
    }) => {
      await guard(async () => {
        const config = await loadConfig(options.config);
        if (project !== config.project) {
          throw new Error(`配置中的 project 是「${config.project}」，与命令参数「${project}」不一致`);
        }
        const timeoutMs = Number(options.timeout ?? '120000');
        if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
          throw new Error('--timeout 必须是正数毫秒');
        }
        const report = await runFormalCheck(config, {
          specPaths: options.spec,
          builtin: options.builtin !== false,
          stateMachine: options.stateMachine !== false,
          only: options.only,
          timeoutMs,
          javaPath: options.java,
          jarPath: options.tlaJar,
        });
        if (options.json) console.log(JSON.stringify(report, null, 2));
        else console.log(renderFormalConsole(report));
        process.exitCode = formalExitCode(report);
      });
    });

  program
    .command('governance-status')
    .description('查看不可消除项的人工签署、到期与失效状态（OPT-G3）')
    .option('-c, --config <path>', '配置文件路径', 'eyeguard.yaml')
    .option('--ledger <path>', '不可消除项台账路径（相对当前工作目录）', 'docs/irreducible-items.json')
    .option('--json', '输出机器可读 JSON')
    .action(async (options: { config: string; ledger: string; json?: boolean }) => {
      await guard(async () => {
        const config = await loadConfig(options.config);
        const status = await governanceStatus(config, { ledgerPath: options.ledger });
        if (options.json) console.log(JSON.stringify(status, null, 2));
        else console.log(renderGovernanceStatus(status));
        process.exitCode = governanceExitCode(status);
      });
    });

  program
    .command('governance-sign <item>')
    .description('人工签署某个不可消除项的残余风险，并写入可审计的签署记录（OPT-G3）')
    .requiredOption('--by <name>', '签署人')
    .option('--role <role>', '签署人角色（默认使用台账中的责任角色）')
    .requiredOption('--expires <time>', '签署到期时间（如 2027-12-31 或 ISO 时间）')
    .option('-n, --note <text>', '签署备注')
    .option('-c, --config <path>', '配置文件路径', 'eyeguard.yaml')
    .option('--ledger <path>', '不可消除项台账路径（相对当前工作目录）', 'docs/irreducible-items.json')
    .action(async (item: string, options: {
      by: string;
      role?: string;
      expires: string;
      note?: string;
      config: string;
      ledger: string;
    }) => {
      await guard(async () => {
        const config = await loadConfig(options.config);
        const signed = await signGovernanceItem(config, item, {
          signer: options.by,
          ...(options.role ? { role: options.role } : {}),
          expiresAt: options.expires,
          ...(options.note ? { note: options.note } : {}),
          ledgerPath: options.ledger,
        });
        console.log(`已签署不可消除项：${signed.item.id} · ${signed.item.title}`);
        console.log(`签署人：${signed.signoff.signer}（${signed.signoff.role}）`);
        console.log(`签署时间：${signed.signoff.signedAt}`);
        console.log(`到期时间：${signed.signoff.expiresAt}`);
        console.log(`台账条目哈希：${signed.signoff.itemHash}`);
        console.log(`密钥来源：${signed.keySource}${signed.keySource === 'local' ? '（请勿把本地密钥文件提交到仓库）' : ''}`);
        console.log(`签署记录：${signed.signoffsPath}`);
        if (signed.signoff.role !== signed.item.requiredRole) {
          console.log(`注意：签署角色「${signed.signoff.role}」与台账责任角色「${signed.item.requiredRole}」不一致，审计时应确认授权。`);
        }
        const status = await governanceStatus(config, { ledgerPath: options.ledger });
        console.log(`当前进度：${status.valid}/${status.items.length} 有效 · 未签署 ${status.unsigned} · 到期 ${status.expired} · 变更 ${status.changed} · 无效 ${status.invalid}`);
        process.exitCode = governanceExitCode(status);
      });
    });

  program
    .command('approve <run_id> <scene>')
    .description('人工批准某次运行的截图作为新基线（先做影响分析）')
    .option('-c, --config <path>', '配置文件路径', 'eyeguard.yaml')
    .option('-f, --force', '即使场景被阻断也批准（不推荐）')
    .option('-n, --dry-run', '只分析影响，不修改基线')
    .action(async (runId: string, sceneName: string, options: { config: string; force?: boolean; dryRun?: boolean }) => {
      await guard(async () => {
        const config = await loadConfig(options.config);
        if (options.dryRun) {
          const impact = await analyzeBaselineImpact({
            config,
            runId,
            scene: sceneName,
            force: options.force,
          });
          printBaselineImpact(impact);
          console.log('');
          console.log('未写入：dry-run 只做影响分析，不修改基线。');
          return;
        }
        const approved = await approveSceneBaseline({
          config,
          runId,
          scene: sceneName,
          force: options.force,
        });
        printBaselineImpact(approved.impact);
        console.log('');
        console.log(`已批准基线：${config.project} / ${sceneName}`);
        console.log(`批准人：${approved.meta.approvedBy}`);
        console.log(`批准时间：${approved.meta.approvedAt}`);
        console.log(`基线文件：${baselineImagePath(config, sceneName)}`);
        console.log(`最新影响：${approved.latestImpactArtifact}`);
        if (config.spec.enabled) {
          console.log('');
          console.log(`注意：规格绑定已启用，截图基线已变更；请执行 eyeguard spec-approve ${config.project} --config ${options.config} --by <审批人> 重新绑定，否则后续运行会因规格变更进入需复核。`);
        }
      });
    });

  program
    .command('spec-approve')
    .description('一次性批准当前验证规则规格（场景/阈值/门禁/安全策略等），规则变更后需重新审批（L3-3）')
    .requiredOption('--by <name>', '审批人')
    .option('-c, --config <path>', '配置文件路径', 'eyeguard.yaml')
    .option('--expires <time>', '审批过期时间（如 2027-01-31 或 ISO 时间）')
    .option('-n, --note <text>', '审批备注')
    .option('--reference <text>', '审批依据/工单引用')
    .option('-f, --force', '规则未变化时也重新签名；并允许在基线绑定损坏时明确接受')
    .option('--dry-run', '只显示当前状态与规则哈希，不写入审批')
    .action(async (options: {
      by: string;
      config: string;
      expires?: string;
      note?: string;
      reference?: string;
      force?: boolean;
      dryRun?: boolean;
    }) => {
      await guard(async () => {
        const config = await loadConfig(options.config);
        if (options.dryRun) {
          const status = await specStatus(config);
          console.log(`项目：${config.project}`);
          console.log(`规则哈希：${status.snapshot.rulesHash}`);
          console.log(`审批状态：${status.comparison.status}${status.comparison.reason ? `（${status.comparison.reason}）` : ''}`);
          if (status.comparison.changedSections.length > 0) {
            console.log(`变更 section：${status.comparison.changedSections.join('、')}`);
          }
          console.log(`审批文件：${status.approvalPath}`);
          console.log('未写入：dry-run 只显示状态。');
          return;
        }
        const approved = await approveSpec(config, {
          approvedBy: options.by,
          ...(options.expires ? { expiresAt: options.expires } : {}),
          ...(options.note ? { note: options.note } : {}),
          ...(options.reference ? { approvalReference: options.reference } : {}),
          ...(options.force ? { force: true } : {}),
        });
        if (approved.unchanged) {
          console.log(`规格未变化，沿用现有审批：${approved.path}`);
          console.log(`审批人：${approved.approval.approvedBy} · ${approved.approval.approvedAt}`);
          return;
        }
        console.log(`已批准验证规格：${config.project}`);
        console.log(`规则哈希：${approved.approval.rulesHash}`);
        console.log(`覆盖 section：${approved.approval.sections.map((section) => section.name).join('、')}`);
        if (approved.approval.baselines) {
          const binding = summarizeBaselineBindings(approved.approval.baselines);
          console.log(`基线绑定：截图 ${binding.screenshots} 个（已验证 ${binding.verifiedScreenshots}）· 性能 ${binding.perf} 个`);
        }
        console.log(`审批人：${approved.approval.approvedBy}`);
        console.log(`审批时间：${approved.approval.approvedAt}`);
        if (approved.approval.expiresAt) console.log(`过期时间：${approved.approval.expiresAt}`);
        console.log(`密钥来源：${approved.approval.keySource}${approved.approval.keySource === 'local' ? '（请勿把本地密钥文件提交到仓库）' : ''}`);
        console.log(`审批文件：${approved.path}`);
        console.log(`审批日志：${approved.log}`);
      });
    });

  program
    .command('spec-status')
    .description('查看验证规则规格的审批状态与变更 section（L3-3）')
    .option('-c, --config <path>', '配置文件路径', 'eyeguard.yaml')
    .action(async (options: { config: string }) => {
      await guard(async () => {
        const config = await loadConfig(options.config);
        const status = await specStatus(config);
        console.log(`项目：${config.project}（${config.type}/${config.profile}）`);
        console.log(`规则哈希：${status.snapshot.rulesHash}`);
        const binding = summarizeBaselineBindings(status.snapshot.baselines);
        console.log(`基线绑定：截图 ${binding.screenshots} 个（已验证 ${binding.verifiedScreenshots}）· 性能 ${binding.perf} 个`);
        if (binding.scenes.length > 0) console.log(`  截图场景：${binding.scenes.join('、')}`);
        if (binding.perfRefs.length > 0) console.log(`  性能基线：${binding.perfRefs.join('、')}`);
        console.log(`审批状态：${status.comparison.status}`);
        if (status.comparison.reason) console.log(`原因：${status.comparison.reason}`);
        if (status.comparison.changedSections.length > 0) {
          console.log(`变更 section：${status.comparison.changedSections.join('、')}`);
        }
        const approval = status.comparison.approval;
        if (approval) {
          console.log(`审批人：${approval.approvedBy} · ${approval.approvedAt}${approval.expiresAt ? ` · 过期 ${approval.expiresAt}` : ''}`);
        }
        console.log(`审批文件：${status.approvalPath}`);
        console.log(`密钥文件：${status.keyPath}${status.hasKey ? '' : '（不存在）'}`);
        console.log(`审批日志：${status.logPath}`);
        console.log(`启用运行期检查：${config.spec.enabled ? '是' : '否（spec.enabled=false）'}`);
      });
    });

  program
    .command('exception-add')
    .description('为已知复核模式添加签名例外（未过期且覆盖全部原因时可自动关闭复核单元，L3-4）')
    .requiredOption('--unit <name>', '复核单元：场景名 / 联合:<名称> / 探索')
    .requiredOption('--code <code>', '复核原因类别 code（如 check-unknown）')
    .requiredOption('--by <name>', '审批人')
    .requiredOption('--expires <time>', '过期时间（必须晚于当前时间）')
    .requiredOption('--reason <text>', '接受例外的原因')
    .option('--match <text>', '仅匹配包含该子串的原因')
    .option('--note <text>', '备注')
    .option('-c, --config <path>', '配置文件路径', 'eyeguard.yaml')
    .action(async (options: {
      unit: string;
      code: string;
      by: string;
      expires: string;
      reason: string;
      match?: string;
      note?: string;
      config: string;
    }) => {
      await guard(async () => {
        const config = await loadConfig(options.config);
        const entry = await addException(config, {
          unit: options.unit,
          code: options.code,
          ...(options.match !== undefined ? { match: options.match } : {}),
          reason: options.reason,
          approvedBy: options.by,
          expiresAt: options.expires,
          ...(options.note ? { note: options.note } : {}),
        });
        console.log(`已添加签名例外：${entry.id}`);
        console.log(`单元：${entry.unit} · 类别：${entry.code}${entry.match ? ` · 匹配：${entry.match}` : ''}`);
        console.log(`审批人：${entry.approvedBy} · 过期：${entry.expiresAt}`);
        console.log(`例外文件：${exceptionFilePath(config)}`);
        console.log(`启用状态：${config.reviewExceptions.enabled ? '是' : '否（review_exceptions.enabled=false）'} · 自动关闭：${config.reviewExceptions.autoClose ? '是' : '否'}`);
      });
    });

  program
    .command('exception-list')
    .description('列出签名例外并校验签名/过期状态（L3-4）')
    .option('-c, --config <path>', '配置文件路径', 'eyeguard.yaml')
    .action(async (options: { config: string }) => {
      await guard(async () => {
        const config = await loadConfig(options.config);
        const validation = await validateExceptions(config);
        console.log(`例外文件：${exceptionFilePath(config)}`);
        console.log(`启用：${config.reviewExceptions.enabled ? '是' : '否'} · 自动关闭：${config.reviewExceptions.autoClose ? '是' : '否'}`);
        if (validation.missing) {
          console.log('未配置例外文件。');
          return;
        }
        console.log(`有效例外：${validation.entries.length} · 忽略：${validation.ignored.length}${validation.invalid ? ' · 文件/条目无效' : ''}`);
        for (const entry of validation.entries) {
          console.log(`  ${entry.id} · ${entry.unit} / ${entry.code}${entry.match ? ` / match=${entry.match}` : ''} · ${entry.approvedBy} · 到期 ${entry.expiresAt}`);
        }
        for (const item of validation.ignored) {
          console.log(`  忽略 ${item.id ?? '-'}：${item.reason}`);
        }
        if (validation.reason) console.log(`原因：${validation.reason}`);
      });
    });

  program
    .command('exception-revoke <id>')
    .description('撤销签名例外（按 id）')
    .option('-c, --config <path>', '配置文件路径', 'eyeguard.yaml')
    .action(async (id: string, options: { config: string }) => {
      await guard(async () => {
        const config = await loadConfig(options.config);
        const removed = await revokeException(config, id);
        if (!removed) {
          console.log(`未找到例外：${id}`);
          process.exitCode = 1;
          return;
        }
        console.log(`已撤销例外：${id}`);
        console.log(`例外文件：${exceptionFilePath(config)}`);
      });
    });

  program
    .command('approve-perf <run_id> <scene> [load]')
    .description('人工批准某次运行的性能压测指标作为基线（归档旧基线并记录审批）')
    .option('-c, --config <path>', '配置文件路径', 'eyeguard.yaml')
    .option('-f, --force', '即使场景被阻断也批准（不推荐）')
    .action(async (
      runId: string,
      sceneName: string,
      loadName: string | undefined,
      options: { config: string; force?: boolean },
    ) => {
      await guard(async () => {
        const config = await loadConfig(options.config);
        const approved = await approvePerfBaseline({
          config,
          runId,
          scene: sceneName,
          load: loadName,
          force: options.force,
        });
        console.log(`已批准性能基线：${config.project} / ${approved.scene} / ${approved.load}`);
        console.log(`批准人：${approved.entry.approvedBy}`);
        console.log(`批准时间：${approved.entry.approvedAt}`);
        console.log(`隔离环境：${approved.entry.isolated ? '是' : '否'} · 容差 ${approved.entry.tolerancePct}%`);
        console.log(
          `指标：avg ${approved.entry.metrics.avgMs}ms · p95 ${approved.entry.metrics.p95Ms}ms · p99 ${approved.entry.metrics.p99Ms}ms · 错误率 ${(approved.entry.metrics.errorRate * 100).toFixed(2)}% · RPS ${approved.entry.metrics.rps}`,
        );
        console.log(`基线文件：${approved.path}`);
        console.log(`审批记录：${approved.approvalsLog}`);
        if (approved.archivedTo) console.log(`归档旧基线：${approved.archivedTo}`);
        if (config.spec.enabled) {
          console.log(`注意：规格绑定已启用，性能基线已变更；请执行 eyeguard spec-approve ${config.project} --config ${options.config} --by <审批人> 重新绑定，否则后续运行会因规格变更进入需复核。`);
        }
        console.log('');
        console.log('口径：新运行按容差比较 p95/p99 与错误率；回退、缺基线或环境不一致只降到需复核，不直接阻断。');
      });
    });

  program
    .command('baseline [scene]')
    .description('查看基线治理状态：批准信息、完整性、历史版本、审批次数、漂移与孤儿基线')
    .option('-c, --config <path>', '配置文件路径', 'eyguard.yaml')
    .action(async (sceneName: string | undefined, options: { config: string }) => {
      await guard(async () => {
        const config = await loadConfig(options.config);
        const audit = await auditBaselines(config);
        const scenes = sceneName
          ? audit.scenes.filter((entry) => entry.scene === sceneName)
          : audit.scenes;
        if (sceneName && scenes.length === 0) {
          console.log(`配置中没有场景「${sceneName}」。`);
          return;
        }
        console.log(`基线治理：${audit.project}`);
        console.log(`根目录：${audit.root}`);
        console.log(`摘要：共 ${audit.summary.total} 个场景 · 已批准 ${audit.summary.approved} · 缺失 ${audit.summary.missing} · 异常 ${audit.summary.damaged} · 漂移告警 ${audit.summary.driftAlerts}`);
        for (const entry of scenes) {
          const statusLabel = {
            approved: '已批准',
            missing: '缺失',
            meta_missing: '缺少 meta',
            image_missing: '图片缺失',
            sha_mismatch: '哈希不一致',
          }[entry.status];
          const driftLabel = entry.drift
            ? ` · 漂移 ${DRIFT_LABELS[entry.drift.status] ?? entry.drift.status}${entry.drift.consecutive > 0 ? `(${entry.drift.consecutive} 次接近阈值)` : ''}`
            : '';
          console.log('');
          console.log(`- [${statusLabel}] ${entry.scene} · 历史 ${entry.historyVersions} 版 · 审批 ${entry.approvals} 次${driftLabel}`);
          if (entry.approvedAt) {
            console.log(`  批准：${entry.approvedAt} · ${entry.approvedBy ?? '未知审批人'} · 运行 ${entry.runId ?? '-'} · 视口 ${entry.viewport?.join('x') ?? '-'}`);
          }
          if (entry.warnings.length > 0) {
            console.log(`  提示：${entry.warnings.join('、')}`);
          }
        }
        if (audit.orphans.length > 0) {
          console.log('');
          console.log(`孤儿基线（配置中已无该场景）：${audit.orphans.length} 个`);
          for (const entry of audit.orphans) {
            console.log(`- ${entry.scene} · ${entry.status} · 历史 ${entry.historyVersions} 版 · 审批 ${entry.approvals} 次`);
          }
        }
        console.log('');
        console.log('口径：哈希按 meta.json 的 sha256 核对；漂移只统计最近连续接近阈值的运行：watch 级提示治理，alert 级会把场景升级为需复核；影响分析不会修改基线。');
      });
    });

  program
    .command('report <run_id>')
    .description('查看指定运行的报告路径与摘要')
    .option('-c, --config <path>', '配置文件路径', 'eyeguard.yaml')
    .action(async (runId: string, options: { config: string }) => {
      await guard(async () => {
        const config = await loadConfig(options.config);
        const runDir = resolveRunDir(config, runId);
        const result = await readRunResult(runDir);
        console.log(renderConsoleSummary(result, runDir));
      });
    });

  program
    .command('diff <run_id>')
    .description('查看某次运行的 API 响应、CLI 输出与协议帧跨运行差异')
    .option('-c, --config <path>', '配置文件路径', 'eyeguard.yaml')
    .action(async (runId: string, options: { config: string }) => {
      await guard(async () => {
        const config = await loadConfig(options.config);
        const runDir = resolveRunDir(config, runId);
        const result = await readRunResult(runDir);
        if (!result.adapterDiff) {
          console.log('该运行没有 API、CLI 或协议帧差异报告。');
          return;
        }
        printAdapterDiff(result.adapterDiff, runDir);
      });
    });

  program
    .command('soak-report <soak_id>')
    .description('查看指定长时浸泡报告的摘要与产物路径')
    .option('-c, --config <path>', '配置文件路径', 'eyeguard.yaml')
    .action(async (soakId: string, options: { config: string }) => {
      await guard(async () => {
        const config = await loadConfig(options.config);
        const report = await loadSoakReport(config.configDir, soakId);
        console.log(renderSoakConsole(report));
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
    .command('trend [project]')
    .description('聚合最近运行的结论、问题、性能、Bug 与成本趋势，并写入 .eyeguard/trends')
    .option('-c, --config <path>', '配置文件路径', 'eyguard.yaml')
    .option('-n, --limit <n>', '分析最近多少次运行（1-100）', '10')
    .option('--no-write', '只输出趋势，不写入产物')
    .action(async (projectName: string | undefined, options: { config: string; limit: string; write: boolean }) => {
      await guard(async () => {
        const config = await loadConfig(options.config);
        const limit = Number.parseInt(options.limit, 10);
        if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
          throw new Error('--limit 需要是 1-100 的整数。');
        }
        const report = await buildTrend(config, { project: projectName, limit });
        console.log(renderTrendConsole(report));
        if (report.emptyReason) return;
        if (options.write) {
          const artifacts = await saveTrendReport(config, report);
          console.log('');
          console.log(`数据：${artifacts.json}`);
          console.log(`报告：${artifacts.markdown}`);
        }
      });
    });

  program
    .command('triage <runId> [unit]')
    .description('为需复核单元录入人工处置结论，或为 pass 运行录入抽检结论；写入 runs/<run_id>/triage.json，供 trend 复核指标计算')
    .option('-c, --config <path>', '配置文件路径', 'eyguard.yaml')
    .option('-o, --outcome <outcome>', `处置结论：${TRIAGE_OUTCOMES.join(' | ')}`)
    .option('-n, --note <text>', '备注（可选）')
    .action(async (runId: string, unit: string | undefined, options: { config: string; outcome?: string; note?: string }) => {
      await guard(async () => {
        const config = await loadConfig(options.config);
        if (!options.outcome) {
          throw new Error(`缺少 --outcome（可用：${TRIAGE_OUTCOMES.join(' / ')}）。`);
        }
        const runDir = resolveRunDir(config, runId);
        const result = await readRunResult(runDir);
        const file = await recordTriage(runDir, result, { unit, outcome: options.outcome, note: options.note });
        const label = TRIAGE_LABELS[options.outcome as TriageOutcome] ?? options.outcome;
        console.log(`已记录处置：${result.runId}${unit ? ` · ${unit}` : ''} → ${label}`);
        console.log(`处置记录：${triagePath(runDir)}（共 ${file.entries.length} 条）`);
        console.log('口径：处置只记录人工判断，不改变本次运行的三态结论；复核指标在 eyeguard trend 中汇总。');
      });
    });

  program
    .command('engines [kind]')
    .description('列出 Unity / Unreal / Godot / Cocos / Three.js / Phaser / PixiJS 引擎探针适配包与桥契约')
    .action(async (kind: string | undefined) => {
      await guard(async () => {
        console.log(kind ? renderEngineDetail(kind) : renderEngineList());
      });
    });

  program
    .command('adapters')
    .description('列出适配器能力、限制、判定可靠性与人工介入点')
    .action(async () => {
      await guard(async () => {
        console.log(renderAdapterTable());
        console.log(renderEngineList());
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
    .command('strategy')
    .description('查看、导出或导入跨项目探索策略档案，并预览迁移提示（不影响任何结论）')
    .option('-c, --config <path>', '配置文件路径', 'eyguard.yaml')
    .option('--export <file>', '把当前项目的策略档案导出到指定文件')
    .option('--import <file>', '从文件导入策略档案（严格校验并清洗未知字段）')
    .option('--preview', '即使配置未启用也生成迁移提示预览')
    .option('--json', '以 JSON 输出')
    .action(async (options: {
      config: string;
      export?: string;
      import?: string;
      preview?: boolean;
      json?: boolean;
    }) => {
      await guard(async () => {
        if (options.export && options.import) {
          throw new Error('--export 与 --import 不能同时使用');
        }
        const config = await loadConfig(options.config);
        if (options.import) {
          const output = await importStrategyProfile(config, path.resolve(options.import));
          if (options.json) {
            console.log(JSON.stringify({
              action: 'import',
              file: output.file,
              warnings: output.warnings,
              profile: output.profile,
            }, null, 2));
            return;
          }
          console.log(`已导入策略档案：${output.file}`);
          console.log(`项目：${output.profile.project} [${output.profile.type}/${output.profile.adapter}] · ${output.profile.totals.runs} 次运行 / ${output.profile.totals.steps} 步`);
          if (output.warnings.length > 0) {
            console.log('清洗提示：');
            for (const warning of output.warnings) console.log(`- ${warning}`);
          }
          console.log('口径：导入只接受聚合计数与语义关键词，未知字段会被丢弃，不写入任何原始 selector/URL/截图/输入值。');
          return;
        }
        if (options.export) {
          const output = await exportStrategyProfile(config, path.resolve(options.export));
          if (options.json) {
            console.log(JSON.stringify({
              action: 'export',
              file: output.file,
              profile: output.profile,
            }, null, 2));
            return;
          }
          console.log(`已导出策略档案：${output.file}`);
          console.log(`项目：${output.profile.project} [${output.profile.type}/${output.profile.adapter}] · ${output.profile.totals.runs} 次运行 / ${output.profile.totals.steps} 步`);
          return;
        }

        const profilePath = strategyProfilePath(config);
        const local = await readStrategyProfile(profilePath);
        const { profiles, warnings } = await loadStrategyProfiles(config);
        const forcePreview = options.preview === true;
        const migration = forcePreview || config.explorer.strategyMigration.enabled
          ? await prepareStrategy(config, forcePreview)
          : undefined;

        if (options.json) {
          console.log(JSON.stringify({
            schema: 'eyeguard.strategy-cli/1',
            profile_path: profilePath,
            local: local.profile ?? null,
            local_warning: local.warning ?? null,
            profiles,
            warnings,
            enabled_in_config: config.explorer.strategyMigration.enabled,
            migration: migration ?? null,
          }, null, 2));
          return;
        }

        console.log(`策略档案：${profilePath}`);
        if (local.warning) console.log(`提示：${local.warning}`);
        if (!local.profile) {
          console.log('当前项目暂无档案。完成一次带动作的自主探索后会自动建立。');
        } else {
          const profile = local.profile;
          console.log(`当前项目：${profile.project} [${profile.type}/${profile.adapter}] · 更新 ${profile.updatedAt}`);
          console.log(`累计：${profile.totals.runs} 次运行 / ${profile.totals.steps} 步 · 成功 ${profile.totals.ok} / 失败 ${profile.totals.failed} · 死控件 ${profile.totals.deadButtons} · 新状态 ${profile.totals.newStates}`);
          const targets = profileTopTargets(profile, 6);
          if (targets.length > 0) {
            console.log('高频语义目标：');
            for (const target of targets) {
              console.log(`- ${target.label}（${target.key}）· 尝试 ${target.attempts} / 新状态 ${target.newStates} / 死控件 ${target.dead}`);
            }
          }
          if (profile.sequences.length > 0) {
            console.log(`动作组合：${profile.sequences.slice(0, 5).map((item) => `${item.pattern}（${item.attempts} 次 / 新状态 ${item.newStates}）`).join('、')}`);
          }
        }

        const others = profiles.filter(
          (profile) => profile.project !== config.project && profile.totals.steps > 0,
        );
        console.log('');
        console.log(`其它项目档案：${others.length} 个`);
        for (const profile of others) {
          console.log(`- ${profile.project} [${profile.type}/${profile.adapter}] · ${profile.totals.runs} 次运行 / ${profile.totals.steps} 步 · 更新 ${profile.updatedAt}`);
        }
        if (warnings.length > 0) {
          console.log('档案提示：');
          for (const warning of warnings) console.log(`- ${warning}`);
        }

        console.log('');
        if (!migration) {
          console.log('迁移：未启用（explorer.strategy_migration.enabled=false）。使用 --preview 可预览提示。');
        } else {
          printStrategyMigration(migration, forcePreview);
        }
        console.log('口径：档案只含聚合计数与固定语义关键词；迁移提示只是启发式参考，不改变可发布/需复核/阻断三态结论。');
      });
    });

  program
    .command('causal <run_id>')
    .description('查看跨系统因果假设：证据清单、接缝覆盖、采纳与拒绝原因')
    .option('-c, --config <path>', '配置文件路径', 'eyguard.yaml')
    .action(async (runId: string, options: { config: string }) => {
      await guard(async () => {
        const config = await loadConfig(options.config);
        const runDir = resolveRunDir(config, runId);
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
    .description('以 MCP Server（stdio）运行，供 Agent 调用 run_check/run_explore/get_report/approve_baseline/approve_perf_baseline/baseline_impact/list_baselines/list_projects/list_adapters/list_bug_history/list_causal_hypotheses/get_trend/get_strategy')
    .option('-c, --config <path>', '配置文件路径', 'eyeguard.yaml')
    .option('--mcp-config-root <path...>', '额外可信配置根目录；可空格分隔或重复传入')
    .action(async (options: { config: string; mcpConfigRoot?: string[] }) => {
      await guard(async () => {
        const { startMcpServer } = await import('../mcp/server.js');
        await startMcpServer({ configPath: options.config, allowedConfigRoots: options.mcpConfigRoot });
      });
    });

  await program.parseAsync(process.argv);
}

main().catch((error) => {
  console.error(`错误：${(error as Error).message}`);
  process.exit(2);
});
