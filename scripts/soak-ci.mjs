#!/usr/bin/env node
/**
 * CI 长稳入口（D-501）：
 * - 自动发现本项目可续跑的 soak（paused / interrupted / running），用 `--resume` 续跑；
 * - 若没有历史报告，则按 `--duration` 新建 soak；
 * - 若已有终态报告（completed / stopped / failed），默认不再新建，按需检查是否完成。
 *
 * 分段续跑不修改 soak 判定语义：每段仍是同一个 soakId、同一份计划、连续轮次与累计活跃时长。
 * 该脚本只负责发现/编排，不伪造任何轮次或结果。
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cli = path.join(root, 'dist', 'cli', 'index.js');

function parseArgs(argv) {
  const options = {
    config: 'eyeguard.yaml',
    duration: null,
    interval: null,
    segment: null,
    requireCompleted: false,
    newSoak: false,
    help: false,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--config') options.config = argv[++index];
    else if (arg === '--duration') options.duration = argv[++index];
    else if (arg === '--interval') options.interval = argv[++index];
    else if (arg === '--segment') options.segment = argv[++index];
    else if (arg === '--require-completed') options.requireCompleted = true;
    else if (arg === '--new') options.newSoak = true;
    else if (arg === '--help' || arg === '-h') options.help = true;
    else {
      console.error(`[soak-ci] 未知参数：${arg}`);
      process.exit(2);
    }
  }
  return options;
}

function usage() {
  console.log('用法: node scripts/soak-ci.mjs --config <eyeguard.yaml> [--duration 24h] [--interval 1m] '
    + '[--segment 330m] [--require-completed] [--new]');
}

const options = parseArgs(process.argv.slice(2));
if (options.help) {
  usage();
  process.exit(0);
}
if (!existsSync(cli)) {
  console.error('[soak-ci] 找不到 dist/cli/index.js，请先执行 npm run build');
  process.exit(2);
}

const { loadConfig } = await import(pathToFileURL(path.join(root, 'dist', 'config', 'load.js')).href);
const { loadSoakReport, soakExitCode } = await import(pathToFileURL(path.join(root, 'dist', 'soak', 'run.js')).href);
const configPath = path.resolve(root, options.config);
const config = await loadConfig(configPath);
const soakRoot = path.join(path.resolve(config.configDir), '.eyeguard', 'soak');

async function scanReports() {
  if (!existsSync(soakRoot)) return [];
  const reports = [];
  for (const entry of readdirSync(soakRoot, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    try {
      const report = await loadSoakReport(config.configDir, entry.name);
      if (report.project === config.project) reports.push(report);
    } catch (error) {
      // 损坏/越界的目录不参与续跑选择，但显式提示，避免静默忽略
      console.error(`[soak-ci] 跳过无法读取的 soak 目录 ${entry.name}：${error.message}`);
    }
  }
  reports.sort((a, b) => a.startedAt.localeCompare(b.startedAt) || a.soakId.localeCompare(b.soakId));
  return reports;
}

const resumableStatuses = new Set(['running', 'interrupted', 'paused']);
const reports = await scanReports();
const resumable = reports.filter((report) => resumableStatuses.has(report.status));
const terminal = reports.filter((report) => !resumableStatuses.has(report.status));

function finishWithReport(report, label) {
  const code = report.status === 'completed' ? soakExitCode(report) : (report.status === 'paused' ? 0 : soakExitCode(report));
  console.log(`[soak-ci] ${label}：${report.soakId} 状态=${report.status}${report.stopReason ? `（${report.stopReason}）` : ''}`
    + ` 轮次=${report.rounds.length} 时长=${report.durationMs}ms 结论=${report.verdict ?? '-'}`);
  console.log(`[soak-ci] 数据：${report.artifacts.json}`);
  if (options.requireCompleted && report.status !== 'completed') {
    console.error(`[soak-ci] 要求本段结束时 soak 已 completed，实际为 ${report.status}`);
    process.exit(1);
  }
  process.exit(code);
}

if (resumable.length > 0 && !options.newSoak) {
  const target = resumable[resumable.length - 1];
  console.log(`[soak-ci] 续跑 ${target.soakId}（已有 ${target.rounds.length} 轮 / ${target.durationMs}ms / 状态 ${target.status}）`);
  const args = [cli, 'soak', config.project, '--config', configPath, '--resume', target.soakId];
  if (options.segment) args.push('--segment', options.segment);
  const result = spawnSync(process.execPath, args, { cwd: root, stdio: 'inherit', windowsHide: true });
  if (result.error) {
    console.error(`[soak-ci] 续跑启动失败：${result.error.message}`);
    process.exit(2);
  }
  const report = await loadSoakReport(config.configDir, target.soakId);
  finishWithReport(report, '续跑结束');
} else if (terminal.length > 0 && !options.newSoak) {
  const latest = terminal[terminal.length - 1];
  if (latest.status === 'completed') {
    finishWithReport(latest, '已有 completed soak，无需再续跑');
  }
  console.error(`[soak-ci] 最近一次 soak ${latest.soakId} 状态为 ${latest.status}（${latest.stopReason ?? '无停止原因'}），不能自动续跑；如需重新开始请加 --new`);
  process.exit(soakExitCode(latest) || 2);
} else {
  if (!options.duration) {
    console.error('[soak-ci] 没有可续跑的 soak，且未提供 --duration，拒绝无界运行');
    process.exit(2);
  }
  const args = [cli, 'soak', config.project, '--config', configPath, '--duration', options.duration];
  if (options.interval) args.push('--interval', options.interval);
  if (options.segment) args.push('--segment', options.segment);
  console.log(`[soak-ci] 新建 soak：project=${config.project} duration=${options.duration}`
    + `${options.interval ? ` interval=${options.interval}` : ''}${options.segment ? ` segment=${options.segment}` : ''}`);
  const result = spawnSync(process.execPath, args, { cwd: root, stdio: 'inherit', windowsHide: true });
  if (result.error) {
    console.error(`[soak-ci] 新建 soak 启动失败：${result.error.message}`);
    process.exit(2);
  }
  const after = (await scanReports()).filter((report) => report.project === config.project);
  const created = after[after.length - 1];
  if (!created) {
    console.error('[soak-ci] soak 退出后未找到报告');
    process.exit(2);
  }
  finishWithReport(created, '本段结束');
}
