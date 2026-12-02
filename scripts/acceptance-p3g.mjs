import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { access, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { recordStrategyProfile } from '../dist/strategy/strategy.js';

import { PACKAGE_VERSION } from './lib/package-version.mjs';
const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const cli = path.join(root, 'dist', 'cli', 'index.js');
const siteServer = path.join(root, 'examples', 'explorer-site', 'server.mjs');
const mockServer = path.join(root, 'scripts', 'mock-explorer-server.mjs');
const tempDir = path.join(root, '.tmp', 'acceptance-p3g');
const configDir = path.join(tempDir, 'configs');
const exportDir = path.join(tempDir, 'exports');
const sitePort = 5188;
const siteUrl = `http://127.0.0.1:${sitePort}`;
const mockPort = 5221;
const mockBase = `http://127.0.0.1:${mockPort}`;
const runsRoot = path.join(configDir, '.eyeguard', 'runs');
const strategiesRoot = path.join(configDir, '.eyeguard', 'strategies');

const configs = {
  source: path.join(configDir, 'source.yaml'),
  target: path.join(configDir, 'target.yaml'),
  disabled: path.join(configDir, 'disabled.yaml'),
  limited: path.join(configDir, 'limited.yaml'),
  badMaxHints: path.join(configDir, 'bad-max-hints.yaml'),
  badEnabled: path.join(configDir, 'bad-enabled.yaml'),
};

const checks = [];
let failed = 0;
let siteProcess = null;
let mockProcess = null;

function record(name, ok, detail = '') {
  checks.push({ name, ok, detail });
  if (!ok) failed += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function runCli(args, timeout = 600000) {
  return spawnSync(process.execPath, [cli, ...args], {
    cwd: root,
    encoding: 'utf8',
    timeout,
    windowsHide: true,
  });
}

function tail(text, limit = 700) {
  const value = String(text ?? '').trim();
  return value.length <= limit ? value : value.slice(-limit);
}

function cliOutput(proc) {
  return `${proc.stdout ?? ''}\n${proc.stderr ?? ''}`;
}

async function exists(target) {
  try {
    await access(target);
    return true;
  } catch {
    return false;
  }
}

async function readJson(target) {
  return JSON.parse(await readFile(target, 'utf8'));
}

async function isPortOpen(port) {
  return new Promise((resolve) => {
    const socket = net.connect({ host: '127.0.0.1', port });
    socket.setTimeout(1200);
    socket.on('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.on('timeout', () => {
      socket.destroy();
      resolve(false);
    });
    socket.on('error', () => resolve(false));
  });
}

async function waitForHttp(url, label) {
  for (let index = 0; index < 120; index += 1) {
    try {
      const response = await fetch(url);
      if (response.ok) return;
    } catch {
      // 继续等待
    }
    await sleep(200);
  }
  throw new Error(`${label}未就绪：${url}`);
}

async function stopService(procRef, port, label) {
  if (!procRef) return;
  const pid = procRef.pid;
  procRef.kill();
  await sleep(500);
  if (pid && await isPortOpen(port)) {
    spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true });
    await sleep(300);
  }
  record(`${label}已停止`, (await isPortOpen(port)) === false);
}

function migrationBlock(enabled, maxSources, maxHints) {
  return `  strategy_migration:
    enabled: ${enabled}
    max_sources: ${maxSources}
    max_hints: ${maxHints}
`;
}

function webConfig(project, migration = '') {
  return `project: ${project}
type: web
base_url: ${siteUrl}
browser: msedge
headless: true
viewport:
  width: 1280
  height: 720
baseline:
  dir: .eyeguard/baselines
  require_approval: false
  drift_alert_runs: 3
diff:
  pixel_threshold: 0.001
  pixelmatch_threshold: 0.1
  ignore_regions: []
capture:
  console_errors: true
  network_failures: true
  ignore_network_patterns: []
  full_page: false
  stabilize: true
  timeout_ms: 45000
gate:
  allow_unknown: false
  require_all_checks_compiled: true
  coverage: {}
explorer:
  enabled: true
  goal: P3-G 跨项目策略迁移验收
  strategy: state-machine
  allow_combinations: false
  record_video: false
  settle_ms: 250
  max_elements: 40
  verify_repro: false
  invariant_checks: []
  budget:
    max_steps: 14
    max_minutes: 5
    max_tokens: 100000
${migration}  provider:
    name: explorer-mock
    kind: openai-compatible
    model: mock-explorer
    base_url: ${mockBase}
    timeout_ms: 30000
    max_tokens: 800
    temperature: 0
scenes: []
`;
}

async function writeConfigs() {
  await mkdir(configDir, { recursive: true });
  await mkdir(exportDir, { recursive: true });
  await writeFile(configs.source, webConfig('p3g-source'), 'utf8');
  await writeFile(configs.target, webConfig('p3g-target', migrationBlock(true, 3, 8)), 'utf8');
  await writeFile(configs.disabled, webConfig('p3g-disabled', migrationBlock(false, 3, 6)), 'utf8');
  await writeFile(configs.limited, webConfig('p3g-limited', migrationBlock(true, 1, 3)), 'utf8');
  await writeFile(configs.badMaxHints, webConfig('p3g-bad-max-hints', migrationBlock(true, 3, 11)), 'utf8');
  await writeFile(configs.badEnabled, webConfig('p3g-bad-enabled', migrationBlock('"yes"', 3, 6)), 'utf8');
}

async function control(mode) {
  const response = await fetch(`${mockBase}/control`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ mode }),
  });
  if (!response.ok) throw new Error(`mock control 失败：${response.status}`);
}

async function mockStats() {
  const response = await fetch(`${mockBase}/stats`);
  return response.json();
}

async function listRunNames() {
  if (!(await exists(runsRoot))) return [];
  const entries = await readdir(runsRoot, { withFileTypes: true });
  return entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name);
}

async function runExplore(label, project, configPath, mode) {
  await control(mode);
  const before = new Set(await listRunNames());
  const proc = runCli(['explore', project, '--config', configPath]);
  const after = await listRunNames();
  const created = after.filter((name) => !before.has(name));
  const output = `${cliOutput(proc)}${proc.error ? `\n${proc.error.message}` : ''}`;
  if (created.length !== 1) {
    record(`${label}运行目录`, false, `新增 ${created.length} 个；${tail(output)}`);
    return { proc, output };
  }
  const runDir = path.join(runsRoot, created[0]);
  let result;
  try {
    result = await readJson(path.join(runDir, 'result.json'));
  } catch (error) {
    record(`${label} result.json`, false, String(error.message));
    return { proc, output, runDir };
  }
  return { proc, output, runDir, result };
}

function exploreOf(run) {
  return run?.result?.explore;
}

function strategyOf(run) {
  return exploreOf(run)?.strategy;
}

function profilePath(project) {
  return path.join(strategiesRoot, `${project}.json`);
}

async function hashStrategies() {
  if (!(await exists(strategiesRoot))) return '';
  const entries = (await readdir(strategiesRoot))
    .filter((name) => name.endsWith('.json'))
    .sort();
  const parts = [];
  for (const name of entries) {
    const hash = createHash('sha256')
      .update(await readFile(path.join(strategiesRoot, name)))
      .digest('hex');
    parts.push(`${name}:${hash}`);
  }
  return parts.join('|');
}

function rawMarkers() {
  return ['张三', '13800000000', '#input', 'receiver', 'phone', '127.0.0.1'];
}

function assertNoRaw(label, text) {
  const hits = rawMarkers().filter((marker) => text.includes(marker));
  record(`${label}不含原始 selector/URL/输入值`, hits.length === 0, hits.join(', '));
}

async function scenarioVersionAndSource() {
  const version = runCli(['--version'], 30000);
  record('CLI 版本', version.status === 0 && version.stdout.trim() === PACKAGE_VERSION, version.stdout.trim());

  const run = await runExplore('源项目', 'p3g-source', configs.source, 'form');
  if (!run?.result) return null;
  record('源项目退出码', run.proc.status === 0, String(run.proc.status));
  record('源项目 schema', run.result.schemaVersion === 'eyeguard.p2-adapters/10', String(run.result.schemaVersion));
  record('源项目探索状态', exploreOf(run)?.status === 'explored', String(exploreOf(run)?.status));

  const strategy = strategyOf(run);
  record('源项目迁移默认未启用', strategy?.enabled === false && strategy?.status === 'disabled',
    `${strategy?.enabled}/${strategy?.status}`);
  record('源项目档案已写入', strategy?.profileUpdate?.status === 'written'
    && strategy.profileUpdate.runs === 1 && strategy.profileUpdate.steps === 8,
  JSON.stringify(strategy?.profileUpdate));
  record('源项目摘要无迁移', run.result.summary?.strategySources === 0
    && run.result.summary?.strategyHints === 0,
  JSON.stringify({ sources: run.result.summary?.strategySources, hints: run.result.summary?.strategyHints }));
  const artifactPath = path.join(run.runDir, 'explore', 'strategy.json');
  record('源项目策略产物登记', run.result.artifacts?.strategyJson === 'explore/strategy.json'
    && await exists(artifactPath));
  const artifact = await readJson(artifactPath);
  record('源项目策略产物口径', artifact.schema === 'eyeguard.strategy-migration/1'
    && artifact.verdict_impact === 'none' && artifact.enabled === false
    && artifact.sources.length === 0 && artifact.hints.length === 0,
  `${artifact.schema}/${artifact.status}/来源${artifact.sources.length}/提示${artifact.hints.length}`);

  const stats = await mockStats();
  record('源项目未注入迁移提示', stats.strategy_hints === 0 && stats.strategy_requests === 0
    && stats.requests > 0, JSON.stringify(stats));

  const file = profilePath('p3g-source');
  record('源项目档案文件存在', await exists(file));
  const profile = await readJson(file);
  record('源项目档案 schema', profile.schema === 'eyeguard.strategy-profile/1', profile.schema);
  record('源项目档案累计', profile.totals.runs === 1 && profile.totals.steps === 8
    && profile.totals.ok === 8 && profile.totals.states === 9,
  JSON.stringify(profile.totals));
  record('源项目档案填写动作', profile.actions.fill.attempts === 2 && profile.actions.fill.ok === 2,
    JSON.stringify(profile.actions.fill));
  record('源项目档案语义目标', profile.targets.some((target) => target.key === 'click:add_to_cart'
    && target.label === '加入购物车')
    && profile.targets.some((target) => target.key === 'fill:role:input'), JSON.stringify(profile.targets.map((item) => item.key)));
  record('源项目档案动作组合', profile.sequences.some((item) => item.pattern === 'click>click'
    && item.attempts === 4 && item.newStates === 4), JSON.stringify(profile.sequences));
  assertNoRaw('源项目档案', await readFile(file, 'utf8'));

  const md = await readFile(path.join(run.runDir, 'report.md'), 'utf8');
  record('源项目报告含策略章节', md.includes('### 跨项目策略迁移') && md.includes('未启用')
    && md.includes('已写入') && md.includes('explore/strategy.json'));
  return run;
}

async function scenarioExportImport() {
  const exportFile = path.join(exportDir, 'source-profile.json');
  const exported = runCli(['strategy', '--config', configs.source, '--export', exportFile, '--json']);
  record('导出策略档案', exported.status === 0, exported.status === 0 ? '' : tail(cliOutput(exported)));
  if (exported.status !== 0) return null;
  const exportPayload = JSON.parse(exported.stdout);
  record('导出内容', exportPayload.action === 'export' && exportPayload.profile.project === 'p3g-source'
    && exportPayload.profile.totals.steps === 8, JSON.stringify({
    action: exportPayload.action,
    project: exportPayload.profile?.project,
    steps: exportPayload.profile?.totals?.steps,
  }));

  const base = JSON.parse(await readFile(exportFile, 'utf8'));
  const tamperedFile = path.join(exportDir, 'tampered-profile.json');
  const tampered = {
    ...base,
    project: 'p3g-source-2',
    updatedAt: new Date().toISOString(),
    evil: 'http://127.0.0.1:5188/#input-name 张三 13800000000',
    evil_selector: '#nav-products',
    totals: { ...base.totals, runs: 2, steps: 12, ok: 11, failed: 1 },
    targets: [
      ...base.targets,
      { key: 'click:scripts', label: '<script>alert(1)</script>', attempts: 9, ok: 9, failed: 0, newStates: 9, dead: 0 },
      { key: 'click:products', label: '#nav-products 原始文本', attempts: 2, ok: 2, failed: 0, newStates: 2, dead: 0 },
      { key: 'fill:role:input', label: '#input-name receiver', attempts: 2, ok: 2, failed: 0, newStates: 2, dead: 0 },
    ],
    sequences: [
      ...base.sequences.filter((item) => item.pattern !== 'fill>click'),
      { pattern: 'fill>click', attempts: 3, newStates: 2 },
      { pattern: '../../etc/passwd', attempts: 99, newStates: 99 },
    ],
    notes: ['#nav-products http://127.0.0.1:5188 张三 13800000000'],
  };
  await writeFile(tamperedFile, `${JSON.stringify(tampered, null, 2)}\n`, 'utf8');

  const imported = runCli(['strategy', '--config', configs.source, '--import', tamperedFile, '--json']);
  record('导入策略档案', imported.status === 0, imported.status === 0 ? '' : tail(cliOutput(imported)));
  if (imported.status !== 0) return null;
  const payload = JSON.parse(imported.stdout);
  const profile = payload.profile;
  record('导入项目与类型', payload.action === 'import' && profile.project === 'p3g-source-2'
    && profile.type === 'web' && profile.adapter === 'web', JSON.stringify({
    project: profile.project,
    type: profile.type,
    adapter: profile.adapter,
  }));
  record('导入重算语义标签', profile.targets.every((target) => !target.label.includes('#')
    && !target.label.includes('script') && !target.label.includes('receiver')),
  JSON.stringify(profile.targets.map((target) => target.label)));
  record('导入丢弃非法目标', !profile.targets.some((target) => target.key === 'click:scripts'));
  record('导入丢弃非法序列', !profile.sequences.some((item) => item.pattern.includes('passwd'))
    && profile.sequences.some((item) => item.pattern === 'fill>click' && item.attempts === 3),
  JSON.stringify(profile.sequences));
  record('导入固定说明', profile.notes.length === 3
    && profile.notes[0].includes('不保存 selector'), JSON.stringify(profile.notes));
  const importedFile = path.join(strategiesRoot, 'p3g-source-2.json');
  record('导入档案落盘', await exists(importedFile) && payload.file === importedFile, payload.file);
  assertNoRaw('导入档案', await readFile(importedFile, 'utf8'));
  return payload;
}

async function scenarioRoleFallback() {
  const roleDir = path.join(tempDir, 'role-check');
  const config = { project: 'p3g-role-check', type: 'web', configDir: roleDir };
  const update = await recordStrategyProfile({
    config,
    runId: 'role-check-run',
    explore: {
      enabled: true,
      status: 'explored',
      adapter: 'web',
      states: [{}, {}],
      findings: [],
      steps: [
        {
          index: 1,
          ok: true,
          newState: true,
          actionJson: { kind: 'click' },
          target: { tag: 'div', role: 'tab', name: '视图切换' },
        },
        {
          index: 2,
          ok: true,
          newState: true,
          actionJson: { kind: 'fill' },
          target: { tag: 'textarea', role: undefined, name: '' },
        },
      ],
    },
  });
  record('角色兜底档案写入', update.status === 'written', JSON.stringify(update));
  const profile = await readJson(path.join(roleDir, '.eyeguard', 'strategies', 'p3g-role-check.json'));
  const keys = profile.targets.map((target) => target.key);
  record('角色兜底 tab 不误判链接', keys.includes('click:role:tab') && !keys.includes('click:role:link'),
    keys.join(','));
  record('角色兜底 textarea 归入输入框', keys.includes('fill:role:input') && !keys.includes('fill:role:link'),
    keys.join(','));
}

async function scenarioTargetRun() {
  const run = await runExplore('目标项目', 'p3g-target', configs.target, 'happy');
  if (!run?.result) return null;
  record('目标项目退出码', run.proc.status === 0, String(run.proc.status));
  record('目标项目 schema', run.result.schemaVersion === 'eyeguard.p2-adapters/10', String(run.result.schemaVersion));

  const strategy = strategyOf(run);
  record('目标项目迁移已应用', strategy?.enabled === true && strategy?.status === 'applied',
    `${strategy?.enabled}/${strategy?.status}`);
  const sourceProjects = (strategy?.sources ?? []).map((source) => source.project).sort();
  record('目标项目参考两个来源', sourceProjects.join(',') === 'p3g-source,p3g-source-2',
    sourceProjects.join(','));
  record('目标项目来源相关度', (strategy?.sources ?? []).every((source) => source.relevance > 0
    && source.sameAdapter === true && source.steps > 0), JSON.stringify(strategy?.sources));
  const kinds = (strategy?.hints ?? []).map((hint) => hint.kind);
  record('目标项目迁移提示矩阵', strategy?.hints.length === 8
    && kinds.filter((kind) => kind === 'success').length === 6
    && kinds.includes('input') && kinds.includes('sequence'), JSON.stringify(kinds));
  record('目标项目档案已写入', strategy?.profileUpdate?.status === 'written'
    && strategy.profileUpdate.runs === 1 && strategy.profileUpdate.steps === 5,
  JSON.stringify(strategy?.profileUpdate));
  record('目标项目摘要计数', run.result.summary?.strategySources === 2
    && run.result.summary?.strategyHints === 8,
  JSON.stringify({ sources: run.result.summary?.strategySources, hints: run.result.summary?.strategyHints }));

  const stats = await mockStats();
  record('目标项目提示已注入决策请求', stats.strategy_hints === 8 && stats.strategy_requests > 0
    && stats.strategy_hint_texts.length === 8, JSON.stringify({
    hints: stats.strategy_hints,
    requests: stats.strategy_requests,
  }));
  record('目标项目提示内容', stats.strategy_hint_texts.some((text) => text.includes('商品列表'))
    && stats.strategy_hint_texts.some((text) => text.includes('填写 → 点击'))
    && stats.strategy_hint_texts.some((text) => text.includes('点击 → 点击')),
  JSON.stringify(stats.strategy_hint_texts.slice(0, 2)));
  assertNoRaw('注入提示', stats.strategy_hint_texts.join('\n'));

  const artifactPath = path.join(run.runDir, 'explore', 'strategy.json');
  const artifact = await readJson(artifactPath);
  record('目标项目策略产物', artifact.schema === 'eyeguard.strategy-migration/1'
    && artifact.status === 'applied' && artifact.sources.length === 2
    && artifact.hints.length === 8 && artifact.verdict_impact === 'none'
    && artifact.profile_update?.status === 'written'
    && artifact.privacy.includes('不含 selector'), JSON.stringify({
    schema: artifact.schema,
    status: artifact.status,
    sources: artifact.sources?.length,
    hints: artifact.hints?.length,
    update: artifact.profile_update?.status,
  }));
  assertNoRaw('目标项目策略产物', await readFile(artifactPath, 'utf8'));

  const md = await readFile(path.join(run.runDir, 'report.md'), 'utf8');
  record('Markdown 报告含迁移明细', md.includes('### 跨项目策略迁移')
    && md.includes('已应用') && md.includes('p3g-source-2')
    && md.includes('表单组合') && md.includes('点击组合')
    && md.includes('不改变可发布/需复核/阻断结论'));
  const html = await readFile(path.join(run.runDir, 'report.html'), 'utf8');
  record('HTML 报告含迁移明细', html.includes('跨项目策略迁移')
    && html.includes('p3g-source-2') && html.includes('H-08')
    && html.includes('不改变可发布/需复核/阻断结论')
    && html.includes('不包含 selector、URL、截图、输入值'));
  return run;
}

async function scenarioCliPreview() {
  const limited = runCli(['strategy', '--config', configs.limited, '--preview', '--json']);
  record('CLI 预览退出码', limited.status === 0, limited.status === 0 ? '' : tail(cliOutput(limited)));
  if (limited.status !== 0) return;
  const payload = JSON.parse(limited.stdout);
  record('CLI 预览结构', payload.schema === 'eyeguard.strategy-cli/1' && payload.local === null
    && payload.enabled_in_config === true && payload.profiles.length === 3);
  record('CLI 预览数量限制', payload.migration?.sources.length === 1
    && payload.migration?.hints.length === 3 && payload.migration?.status === 'applied',
  JSON.stringify({
    sources: payload.migration?.sources?.length,
    hints: payload.migration?.hints?.length,
    status: payload.migration?.status,
  }));
  record('CLI 预览不落盘', (await exists(profilePath('p3g-limited'))) === false);

  const conflict = runCli(['strategy', '--config', configs.source,
    '--export', path.join(exportDir, 'conflict.json'),
    '--import', path.join(exportDir, 'source-profile.json')]);
  record('导出与导入互斥', conflict.status !== 0 && tail(cliOutput(conflict)).includes('不能同时使用'),
    tail(cliOutput(conflict)));
}

async function scenarioMcp() {
  const before = await hashStrategies();
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [cli, 'mcp', '--config', configs.target],
    cwd: root,
    env: { ...process.env },
    stderr: 'pipe',
  });
  const client = new Client({ name: 'eyeguard-acceptance-p3g', version: '1.0.0' });
  try {
    await Promise.race([
      client.connect(transport),
      sleep(30000).then(() => { throw new Error('MCP 连接超时'); }),
    ]);
    const tools = await client.listTools();
    record('MCP 暴露 get_strategy', tools.tools.some((tool) => tool.name === 'get_strategy'),
      tools.tools.map((tool) => tool.name).sort().join(', '));

    const response = await client.callTool({ name: 'get_strategy', arguments: {} }, undefined, { timeout: 60000 });
    const payload = JSON.parse(response.content?.[0]?.text ?? '{}');
    record('MCP 策略视图结构', payload.schema === 'eyeguard.strategy-view/1'
      && payload.project === 'p3g-target' && payload.exists === true
      && payload.preview === false && payload.enabled_in_config === true
      && payload.verdict_impact === 'none');
    record('MCP 策略视图内容', payload.local?.totals?.steps === 5
      && payload.profiles?.length === 3
      && payload.migration?.sources?.length === 2
      && payload.migration?.hints?.length === 8
      && payload.migration?.status === 'applied', JSON.stringify({
      steps: payload.local?.totals?.steps,
      profiles: payload.profiles?.length,
      sources: payload.migration?.sources?.length,
      hints: payload.migration?.hints?.length,
    }));
    const text = response.content?.[0]?.text ?? '';
    assertNoRaw('MCP 策略视图', text);
    record('MCP 策略视图不写档案', (await hashStrategies()) === before);
  } finally {
    await client.close().catch(() => undefined);
    await sleep(600);
  }
}

async function scenarioDisabledRun() {
  const run = await runExplore('禁用项目', 'p3g-disabled', configs.disabled, 'happy');
  if (!run?.result) return;
  record('禁用项目退出码', run.proc.status === 0, String(run.proc.status));
  const strategy = strategyOf(run);
  record('禁用项目不迁移', strategy?.enabled === false && strategy?.status === 'disabled'
    && strategy.sources.length === 0 && strategy.hints.length === 0,
  `${strategy?.status}/来源${strategy?.sources.length}/提示${strategy?.hints.length}`);
  record('禁用项目仍记档案', strategy?.profileUpdate?.status === 'written'
    && strategy.profileUpdate.steps === 5, JSON.stringify(strategy?.profileUpdate));
  const stats = await mockStats();
  record('禁用项目未注入提示', stats.strategy_hints === 0 && stats.strategy_requests === 0,
    JSON.stringify({ hints: stats.strategy_hints, requests: stats.strategy_requests }));

  const preview = runCli(['strategy', '--config', configs.disabled, '--preview', '--json']);
  record('禁用项目手动预览', preview.status === 0, preview.status === 0 ? '' : tail(cliOutput(preview)));
  if (preview.status === 0) {
    const payload = JSON.parse(preview.stdout);
    record('禁用项目预览内容', payload.enabled_in_config === false
      && payload.local?.totals?.steps === 5
      && payload.migration?.status === 'applied'
      && payload.migration?.sources.length === 3
      && payload.migration?.hints.length === 6, JSON.stringify({
      enabled: payload.enabled_in_config,
      local: payload.local?.totals?.steps,
      sources: payload.migration?.sources?.length,
      hints: payload.migration?.hints?.length,
    }));
  }
}

async function scenarioInvalid() {
  const badMaxHints = runCli(['strategy', '--config', configs.badMaxHints, '--json'], 30000);
  record('非法 max_hints 被拒绝', badMaxHints.status !== 0
    && cliOutput(badMaxHints).includes('explorer.strategy_migration.max_hints'),
  tail(cliOutput(badMaxHints)));

  const badEnabled = runCli(['strategy', '--config', configs.badEnabled, '--json'], 30000);
  record('非法 enabled 被拒绝', badEnabled.status !== 0
    && cliOutput(badEnabled).includes('explorer.strategy_migration.enabled'),
  tail(cliOutput(badEnabled)));

  const base = JSON.parse(await readFile(path.join(exportDir, 'source-profile.json'), 'utf8'));
  const zeroFile = path.join(exportDir, 'zero-step.json');
  await writeFile(zeroFile, JSON.stringify({
    ...base,
    project: 'p3g-zero',
    totals: { ...base.totals, steps: 0 },
  }, null, 2), 'utf8');
  const zero = runCli(['strategy', '--config', configs.source, '--import', zeroFile, '--json']);
  record('零步档案拒绝导入', zero.status !== 0 && tail(cliOutput(zero)).includes('没有任何探索步骤'),
    tail(cliOutput(zero)));
  record('零步档案未落盘', (await exists(profilePath('p3g-zero'))) === false);

  const malformedFile = path.join(exportDir, 'malformed.json');
  await writeFile(malformedFile, '{"schema":"wrong"}\n', 'utf8');
  const malformed = runCli(['strategy', '--config', configs.source, '--import', malformedFile, '--json']);
  record('非法 schema 拒绝导入', malformed.status !== 0
    && tail(cliOutput(malformed)).includes('schema 不匹配'), tail(cliOutput(malformed)));
}

async function scenarioCleanup() {
  record('演示站点端口已释放', (await isPortOpen(sitePort)) === false);
  record('mock 决策端口已释放', (await isPortOpen(mockPort)) === false);
}

async function main() {
  await rm(tempDir, { recursive: true, force: true });
  await writeConfigs();

  if (await isPortOpen(sitePort)) {
    throw new Error(`端口 ${sitePort} 已被占用；请先停止示例站点再跑验收`);
  }
  if (await isPortOpen(mockPort)) {
    throw new Error(`端口 ${mockPort} 已被占用；请先停止 mock 决策服务再跑验收`);
  }

  siteProcess = spawn(process.execPath, [siteServer], {
    cwd: root,
    env: { ...process.env, PORT: String(sitePort) },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  siteProcess.stdout.on('data', (chunk) => process.stdout.write(`[site] ${chunk}`));
  siteProcess.stderr.on('data', (chunk) => process.stderr.write(`[site] ${chunk}`));
  mockProcess = spawn(process.execPath, [mockServer], {
    cwd: root,
    env: { ...process.env, MOCK_EXPLORER_PORT: String(mockPort) },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  mockProcess.stdout.on('data', (chunk) => process.stdout.write(`[mock] ${chunk}`));
  mockProcess.stderr.on('data', (chunk) => process.stderr.write(`[mock] ${chunk}`));
  await waitForHttp(`${siteUrl}/`, '演示站点');
  await waitForHttp(`${mockBase}/health`, 'mock 决策服务');

  try {
    await scenarioVersionAndSource();
    await scenarioRoleFallback();
    await scenarioExportImport();
    await scenarioTargetRun();
    await scenarioCliPreview();
    await scenarioMcp();
    await scenarioDisabledRun();
    await scenarioInvalid();
    await stopService(mockProcess, mockPort, 'mock 决策服务');
    mockProcess = null;
    await stopService(siteProcess, sitePort, '演示站点');
    siteProcess = null;
    await scenarioCleanup();
  } finally {
    await stopService(mockProcess, mockPort, 'mock 决策服务');
    mockProcess = null;
    await stopService(siteProcess, sitePort, '演示站点');
    siteProcess = null;
  }

  console.log('');
  console.log(`验收结果：${checks.length - failed}/${checks.length} 通过`);
  if (failed > 0) {
    console.log('失败项：');
    for (const check of checks.filter((item) => !item.ok)) {
      console.log(`- ${check.name}${check.detail ? `：${check.detail}` : ''}`);
    }
    process.exitCode = 1;
  }
}

main().catch(async (error) => {
  console.error(`验收中断：${error.stack ?? error.message}`);
  await stopService(mockProcess, mockPort, 'mock 决策服务');
  mockProcess = null;
  await stopService(siteProcess, sitePort, '演示站点');
  siteProcess = null;
  process.exitCode = 2;
});
