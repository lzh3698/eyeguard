import { spawnSync } from 'node:child_process';
import { access, copyFile, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { PNG } from 'pngjs';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const cli = path.join(root, 'dist', 'cli', 'index.js');
const tempDir = path.join(root, '.tmp', 'acceptance-p3d');
const configPath = path.join(tempDir, 'eyeguard.yaml');
const stateFile = path.join(tempDir, '.state');
const runsDir = path.join(tempDir, '.eyeguard', 'runs');
const baselineRoot = path.join(tempDir, '.eyeguard', 'baselines', 'baseline-gov');
const homeBaselineDir = path.join(baselineRoot, 'home');
const brokenBaselineDir = path.join(baselineRoot, 'broken');
const approvalLog = path.join(tempDir, '.eyeguard', 'baselines', 'approvals.jsonl');
const port = 5380;

const checks = [];
let failed = 0;

function record(name, ok, detail = '') {
  checks.push({ name, ok, detail });
  if (!ok) failed += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function runCli(args, timeout = 300000) {
  return spawnSync(process.execPath, [cli, ...args], {
    cwd: root,
    encoding: 'utf8',
    timeout,
    windowsHide: true,
  });
}

function tail(text, limit = 600) {
  const value = String(text ?? '').trim();
  return value.length <= limit ? value : value.slice(-limit);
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

async function writeState(state) {
  await writeFile(stateFile, state, 'utf8');
}

function isPortOpen(targetPort) {
  return new Promise((resolve) => {
    const socket = net.connect({ host: '127.0.0.1', port: targetPort });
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

function configYaml(width, height) {
  return `project: baseline-gov
type: web
base_url: http://127.0.0.1:${port}
start_command: node ../../scripts/mock-baseline-site.mjs ${port} .state
ready_wait_ms: 10000
browser: msedge
headless: true
viewport:
  width: ${width}
  height: ${height}
baseline:
  dir: .eyeguard/baselines
  require_approval: true
  drift_alert_runs: 2
diff:
  pixel_threshold: 0.05
  pixelmatch_threshold: 0.1
  ignore_regions: []
capture:
  console_errors: true
  network_failures: true
  ignore_network_patterns: []
  full_page: false
  stabilize: true
  timeout_ms: 15000
gate:
  allow_unknown: false
  require_all_checks_compiled: true
scenes:
  - name: home
    actions:
      - goto: /
      - wait_ms: 300
      - screenshot: home
    checks:
      - type: deterministic
        expr: "document.querySelector('#box') !== null"
        description: "色块存在"
  - name: broken
    actions:
      - goto: /
      - wait_ms: 300
      - screenshot: broken
    checks:
      - type: deterministic
        expr: "document.querySelector('#missing') !== null"
        description: "故意失败的检查"
`;
}

async function newestRun(scene) {
  const entries = await readdir(runsDir, { withFileTypes: true });
  const loaded = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    try {
      const result = await readJson(path.join(runsDir, entry.name, 'result.json'));
      if (scene && !result.scenes.some((item) => item.name === scene)) continue;
      loaded.push({ runDir: path.join(runsDir, entry.name), result });
    } catch {
      // 跳过不完整运行
    }
  }
  loaded.sort((a, b) => String(a.result.createdAt).localeCompare(String(b.result.createdAt)));
  const latest = loaded[loaded.length - 1];
  if (!latest) throw new Error('没有可读取的运行结果');
  return latest;
}

async function sceneOf(runId, scene) {
  const result = await readJson(path.join(runsDir, runId, 'result.json'));
  return result.scenes.find((item) => item.name === scene);
}

async function readMeta(sceneDir) {
  return readJson(path.join(sceneDir, 'meta.json'));
}

async function readLog() {
  if (!(await exists(approvalLog))) return [];
  const text = await readFile(approvalLog, 'utf8');
  return text.split(/\r?\n/).filter((line) => line.trim()).map((line) => JSON.parse(line));
}

async function impactArtifact(runId, scene) {
  return readJson(path.join(runsDir, runId, 'scenes', scene, 'baseline-impact.json'));
}

async function countHistory(sceneDir) {
  const dir = path.join(sceneDir, 'history');
  if (!(await exists(dir))) return 0;
  const entries = await readdir(dir);
  return entries.filter((name) => name.endsWith('.png')).length;
}

async function sha256Text(target) {
  const { createHash } = await import('node:crypto');
  return createHash('sha256').update(await readFile(target)).digest('hex');
}

async function runScene(scene) {
  await sleep(400);
  return runCli(['run', 'baseline-gov', '--config', configPath, '--scene', scene]);
}

async function scenarioFirstBaseline() {
  await writeState('a');
  const run = await runScene('home');
  const first = await newestRun('home');
  record('首次运行生成候选基线', run.status === 1 && first.result.verdict === 'needs_review'
    && first.result.scenes[0].baseline.status === 'candidate', `exit=${run.status}, verdict=${first.result.verdict}`);

  const dry = runCli(['approve', first.result.runId, 'home', '--config', configPath, '--dry-run']);
  const out = `${dry.stdout ?? ''}\n${dry.stderr ?? ''}`;
  record('dry-run 新建基线退出码', dry.status === 0, String(dry.status));
  record('dry-run 提示新建与旧基线为空', out.includes('基线影响：新建基线') && out.includes('旧基线：无'), tail(out));
  record('dry-run 警告与产物', out.includes('[first_baseline]') && out.includes('影响产物：')
    && out.includes('未写入：dry-run'), tail(out, 500));
  const impact = await impactArtifact(first.result.runId, 'home');
  record('影响产物 schema 与动作', impact.schema === 'eyeguard.baseline-impact/1'
    && impact.action === 'create' && impact.previous.exists === false
    && impact.diff.status === 'no_baseline', JSON.stringify({
    schema: impact.schema,
    action: impact.action,
    diff: impact.diff.status,
  }));
  record('影响产物候选信息', impact.candidate.viewport?.[0] === 1280
    && impact.candidate.viewport?.[1] === 720
    && typeof impact.candidate.sha256 === 'string'
    && impact.candidate.sha256.length === 64, JSON.stringify(impact.candidate.viewport));
  record('影响产物计数与警告', impact.previous.approvals === 0
    && impact.previous.historyVersions === 0
    && impact.warnings.some((item) => item.code === 'first_baseline')
    && impact.blocking.length === 0, JSON.stringify(impact.warnings));
  record('影响范围与结论口径', impact.scope.includes('仅影响场景「home」')
    && impact.futureRuns.includes('比对基准')
    && impact.verdictImpact.includes('需复核'), impact.scope);
  record('dry-run 不写入基线', !(await exists(path.join(homeBaselineDir, 'baseline.png'))));
  record('dry-run 不写审批记录', (await readLog()).length === 0);

  const approve = runCli(['approve', first.result.runId, 'home', '--config', configPath]);
  const approveOut = `${approve.stdout ?? ''}\n${approve.stderr ?? ''}`;
  record('人工批准基线成功', approve.status === 0
    && approveOut.includes('已批准基线：baseline-gov / home')
    && approveOut.includes('基线影响：新建基线')
    && approveOut.includes('最新影响：'), tail(approveOut, 500));
  const meta = await readMeta(homeBaselineDir);
  const actualSha = await sha256Text(path.join(homeBaselineDir, 'baseline.png'));
  record('meta 记录批准人与哈希', meta.runId === first.result.runId
    && meta.sha256 === actualSha
    && meta.viewport[0] === 1280 && meta.viewport[1] === 720
    && Boolean(meta.approvedBy), JSON.stringify({ runId: meta.runId, viewport: meta.viewport }));
  const log = await readLog();
  record('审批日志记录影响', log.length === 1 && log[0].impact?.action === 'create'
    && log[0].impact?.warnings?.includes('first_baseline'), JSON.stringify(log[0]?.impact));
  record('最新影响文件落盘', await exists(path.join(homeBaselineDir, 'impact.json')));

  return first.result.runId;
}

async function scenarioUnchanged(firstRunId) {
  const run = await runScene('home');
  const second = await newestRun('home');
  record('无变化运行可发布', run.status === 0 && second.result.verdict === 'pass'
    && second.result.scenes[0].diff.ratio === 0, `exit=${run.status}, ratio=${second.result.scenes[0].diff.ratio}`);
  const drift = second.result.scenes[0].baseline.drift;
  record('无漂移状态', drift?.status === 'ok' && drift.consecutive === 0
    && drift.ratios.length === 0, JSON.stringify(drift));

  const metaBefore = await readMeta(homeBaselineDir);
  const dry = runCli(['approve', second.result.runId, 'home', '--config', configPath, '--dry-run']);
  const impact = await impactArtifact(second.result.runId, 'home');
  record('无变化影响为不变', impact.action === 'unchanged'
    && impact.diff.status === 'compared' && impact.diff.ratio === 0
    && impact.warnings.some((item) => item.code === 'no_visual_change'), JSON.stringify({
    action: impact.action,
    ratio: impact.diff.ratio,
    warnings: impact.warnings.map((item) => item.code),
  }));
  record('无变化影响读取旧审批', impact.previous.exists === true
    && impact.previous.runId === firstRunId
    && impact.previous.approvals === 1
    && impact.previous.historyVersions === 0, JSON.stringify(impact.previous));
  record('dry-run 输出基线不变', dry.status === 0 && String(dry.stdout).includes('基线影响：基线不变'), tail(dry.stdout, 300));
  const metaAfter = await readMeta(homeBaselineDir);
  record('dry-run 不改 meta 与基线', metaAfter.approvedAt === metaBefore.approvedAt
    && metaAfter.sha256 === metaBefore.sha256);

  const approve = runCli(['approve', second.result.runId, 'home', '--config', configPath]);
  record('无变化再次批准成功', approve.status === 0 && String(approve.stdout).includes('基线影响：基线不变'), tail(approve.stdout, 300));
  record('无变化批准归档历史', await countHistory(homeBaselineDir) === 1);
  const log = await readLog();
  record('无变化审批记录', log.length === 2 && log[1].impact?.action === 'unchanged', JSON.stringify(log[1]?.impact));
  return second.result.runId;
}

async function scenarioReplaceAndDrift(secondRunId) {
  await writeState('b');
  const run3 = await runScene('home');
  const third = await newestRun('home');
  const scene3 = third.result.scenes[0];
  record('小改动未超阈值可发布', run3.status === 0 && third.result.verdict === 'pass'
    && scene3.diff.ratio > 0.025 && scene3.diff.ratio < 0.05, `ratio=${scene3.diff.ratio}`);
  record('小改动首次漂移为无', scene3.baseline.drift?.status === 'ok', JSON.stringify(scene3.baseline.drift));

  const metaBefore = await readMeta(homeBaselineDir);
  const dry = runCli(['approve', third.result.runId, 'home', '--config', configPath, '--dry-run']);
  const impact = await impactArtifact(third.result.runId, 'home');
  record('替换影响动作与差异', impact.action === 'replace'
    && impact.diff.status === 'compared'
    && impact.diff.ratio === scene3.diff.ratio
    && impact.diff.ratio < impact.diff.threshold, JSON.stringify({
    action: impact.action,
    ratio: impact.diff.ratio,
  }));
  record('替换影响记录旧基线', impact.previous.approvedBy === metaBefore.approvedBy
    && impact.previous.runId === metaBefore.runId
    && impact.previous.historyVersions === 1
    && impact.previous.approvals === 2, JSON.stringify(impact.previous));
  record('未超阈值不报大改动', !impact.warnings.some((item) => item.code === 'large_change')
    && !impact.warnings.some((item) => item.code === 'first_baseline'), JSON.stringify(impact.warnings.map((item) => item.code)));
  record('dry-run 替换输出', dry.status === 0 && String(dry.stdout).includes('基线影响：替换基线')
    && String(dry.stdout).includes('像素差异：'), tail(dry.stdout, 400));

  const run4 = await runScene('home');
  const fourth = await newestRun('home');
  const drift4 = fourth.result.scenes[0].baseline.drift;
  record('连续一次接近阈值为关注', run4.status === 0
    && drift4?.status === 'watch' && drift4.consecutive === 1
    && drift4.ratios.length === 1, JSON.stringify(drift4));

  const run5 = await runScene('home');
  const fifth = await newestRun('home');
  const drift5 = fifth.result.scenes[0].baseline.drift;
  record('连续两次接近阈值为告警', run5.status === 1
    && drift5?.status === 'alert' && drift5.consecutive === 2
    && drift5.alertRuns === 2, JSON.stringify(drift5));
  record('漂移告警升级为需复核', fifth.result.verdict === 'needs_review', fifth.result.verdict);
  record('控制台显示基线治理', String(run5.stdout).includes('基线治理：1 个场景差异接近阈值')
    && String(run5.stdout).includes('home（连续 2 次）'), tail(run5.stdout, 700));

  const md = await readFile(path.join(fifth.runDir, 'report.md'), 'utf8');
  const html = await readFile(path.join(fifth.runDir, 'report.html'), 'utf8');
  record('Markdown 漂移告警', md.includes('基线漂移告警')
    && md.includes('建议治理基线') && md.includes('approve --dry-run'), 'report.md');
  record('HTML 漂移告警', html.includes('基线漂移告警')
    && html.includes('建议治理基线') && html.includes('approve --dry-run'), 'report.html');
  record('结果 JSON 记录漂移', JSON.parse(await readFile(path.join(fifth.runDir, 'result.json'), 'utf8'))
    .scenes[0].baseline.drift.status === 'alert');

  const approve = runCli(['approve', fifth.result.runId, 'home', '--config', configPath]);
  record('告警后替换批准成功', approve.status === 0, tail(approve.stdout + approve.stderr, 300));
  record('替换归档历史', await countHistory(homeBaselineDir) === 2);
  const log = await readLog();
  const last = log[log.length - 1];
  record('审批日志记录替换影响', log.length === 3
    && last.impact?.action === 'replace'
    && last.impact?.previousSha256 === metaBefore.sha256
    && last.impact?.diffRatio === scene3.diff.ratio, JSON.stringify(last.impact));

  return { thirdRunId: third.result.runId, fifthRunId: fifth.result.runId };
}

async function scenarioLargeChange() {
  await writeState('big');
  const run = await runScene('home');
  const sixth = await newestRun('home');
  const scene6 = sixth.result.scenes[0];
  record('大改动超阈值需复核', run.status === 1 && sixth.result.verdict === 'needs_review'
    && scene6.diff.ratio > scene6.diff.threshold, `ratio=${scene6.diff.ratio}, threshold=${scene6.diff.threshold}`);
  const metaBefore = await readMeta(homeBaselineDir);
  const dry = runCli(['approve', sixth.result.runId, 'home', '--config', configPath, '--dry-run']);
  const impact = await impactArtifact(sixth.result.runId, 'home');
  record('大改动影响警告', impact.action === 'replace'
    && impact.warnings.some((item) => item.code === 'large_change')
    && impact.warnings.some((item) => item.code === 'drift_alert'), JSON.stringify(impact.warnings.map((item) => item.code)));
  record('大改动影响说明', impact.verdictImpact.includes('需复核')
    && impact.futureRuns.includes('不再触发基线告警'), impact.futureRuns);
  record('大改动 dry-run 不落盘', dry.status === 0
    && (await readMeta(homeBaselineDir)).sha256 === metaBefore.sha256);
  await writeState('a');
}

async function scenarioBlocked() {
  const run = await runScene('broken');
  const seventh = await newestRun('broken');
  record('失败场景被阻断', run.status === 2 && seventh.result.verdict === 'blocked'
    && seventh.result.scenes[0].verdict === 'blocked', `exit=${run.status}`);

  const dry = runCli(['approve', seventh.result.runId, 'broken', '--config', configPath, '--dry-run']);
  const impact = await impactArtifact(seventh.result.runId, 'broken');
  record('阻断场景影响列出阻断', impact.action === 'create'
    && impact.blocking.length === 1
    && impact.warnings.some((item) => item.code === 'scene_blocked'), JSON.stringify(impact.blocking));
  record('阻断场景 dry-run 放行预览', dry.status === 0
    && String(dry.stdout).includes('阻断：该场景当前为「阻断」'), tail(dry.stdout, 400));

  const denied = runCli(['approve', seventh.result.runId, 'broken', '--config', configPath]);
  record('阻断场景默认拒绝批准', denied.status === 2
    && String(denied.stderr).includes('拒绝批准基线')
    && !(await exists(path.join(brokenBaselineDir, 'baseline.png'))), tail(denied.stderr, 300));

  const forced = runCli(['approve', seventh.result.runId, 'broken', '--config', configPath, '--force']);
  const log = await readLog();
  const last = log[log.length - 1];
  record('force 批准成功并留痕', forced.status === 0
    && String(forced.stdout).includes('已批准基线：baseline-gov / broken')
    && last.scene === 'broken' && last.forced === true
    && last.impact?.action === 'create', JSON.stringify({ forced: last.forced, scene: last.scene }));
  return { runId: seventh.result.runId };
}

async function scenarioViewport() {
  await writeFile(configPath, configYaml(640, 360), 'utf8');
  const run = await runScene('home');
  const eighth = await newestRun('home');
  const scene8 = eighth.result.scenes[0];
  record('视口变化触发尺寸不一致', run.status === 1
    && eighth.result.verdict === 'needs_review'
    && scene8.diff.status === 'size_mismatch'
    && scene8.baseline.status === 'mismatch'
    && String(scene8.baseline.message ?? '').includes('不一致'), JSON.stringify({
    diff: scene8.diff.status,
    baseline: scene8.baseline.status,
  }));

  const dry = runCli(['approve', eighth.result.runId, 'home', '--config', configPath, '--dry-run']);
  const impact = await impactArtifact(eighth.result.runId, 'home');
  record('视口影响尺寸与警告', impact.diff.status === 'size_mismatch'
    && impact.diff.previousSize?.[0] === 1280 && impact.diff.previousSize?.[1] === 720
    && impact.diff.candidateSize?.[0] === 640 && impact.diff.candidateSize?.[1] === 360
    && impact.warnings.some((item) => item.code === 'viewport_changed')
    && impact.warnings.some((item) => item.code === 'size_mismatch'), JSON.stringify({
    diff: impact.diff,
    warnings: impact.warnings.map((item) => item.code),
  }));
  record('视口影响输出尺寸变化', dry.status === 0 && String(dry.stdout).includes('尺寸变化：1280x720 → 640x360'), tail(dry.stdout, 500));

  const approve = runCli(['approve', eighth.result.runId, 'home', '--config', configPath]);
  const meta = await readMeta(homeBaselineDir);
  record('视口变化可重新批准', approve.status === 0
    && meta.viewport[0] === 640 && meta.viewport[1] === 360, JSON.stringify(meta.viewport));
  record('视口变化归档历史', await countHistory(homeBaselineDir) === 3);

  const run9 = await runScene('home');
  const ninth = await newestRun('home');
  record('新视口运行可发布', run9.status === 0 && ninth.result.verdict === 'pass'
    && ninth.result.scenes[0].diff.ratio === 0, `ratio=${ninth.result.scenes[0].diff.ratio}`);
  return { runId: eighth.result.runId, nextRunId: ninth.result.runId };
}

async function tamperBaseline() {
  const target = path.join(homeBaselineDir, 'baseline.png');
  const png = PNG.sync.read(await readFile(target));
  const offset = ((100 * png.width) + 100) * 4;
  png.data[offset] = 255;
  png.data[offset + 1] = 255;
  png.data[offset + 2] = 255;
  await writeFile(target, PNG.sync.write(png));
}

async function scenarioIntegrityAndAudit() {
  await tamperBaseline();
  const legacyDir = path.join(baselineRoot, 'legacy');
  await mkdir(legacyDir, { recursive: true });
  await copyFile(path.join(homeBaselineDir, 'baseline.png'), path.join(legacyDir, 'baseline.png'));

  const audit = runCli(['baseline', '--config', configPath]);
  const text = `${audit.stdout ?? ''}\n${audit.stderr ?? ''}`;
  record('CLI 基线审计退出码', audit.status === 0, String(audit.status));
  record('CLI 基线审计摘要', text.includes('基线治理：baseline-gov')
    && text.includes('摘要：共 2 个场景 · 已批准 1 · 缺失 0 · 异常 1 · 漂移告警 0'), tail(text, 700));
  record('CLI 审计哈希不一致', text.includes('[哈希不一致] home')
    && text.includes('baseline_sha_mismatch'), tail(text, 700));
  record('CLI 审计孤儿基线', text.includes('孤儿基线（配置中已无该场景）：1 个')
    && text.includes('legacy'), tail(text, 500));
  record('CLI 审计口径', text.includes('哈希按 meta.json 的 sha256 核对')
    && text.includes('alert 级会把场景升级为需复核'));

  const run = await runScene('home');
  const tenth = await newestRun('home');
  const scene10 = tenth.result.scenes[0];
  record('运行期发现基线被篡改', run.status === 1
    && scene10.baseline.status === 'mismatch'
    && String(scene10.baseline.message ?? '').includes('哈希'), String(scene10.baseline.message));

  const dry = runCli(['approve', tenth.result.runId, 'home', '--config', configPath, '--dry-run']);
  const impact = await impactArtifact(tenth.result.runId, 'home');
  record('影响分析识别哈希不一致', impact.previous.integrity === 'sha_mismatch'
    && impact.action === 'replace'
    && impact.warnings.some((item) => item.code === 'baseline_sha_mismatch'), JSON.stringify({
    integrity: impact.previous.integrity,
    action: impact.action,
  }));
  record('哈希不一致 dry-run 输出', dry.status === 0
    && String(dry.stdout).includes('[baseline_sha_mismatch]'), tail(dry.stdout, 500));

  const approve = runCli(['approve', tenth.result.runId, 'home', '--config', configPath]);
  record('重新批准修复完整性', approve.status === 0, tail(approve.stdout + approve.stderr, 300));
  const auditFixed = runCli(['baseline', 'home', '--config', configPath]);
  const fixedText = String(auditFixed.stdout ?? '');
  record('审计恢复已批准', auditFixed.status === 0
    && fixedText.includes('[已批准] home')
    && fixedText.includes('摘要：共 2 个场景 · 已批准 2 · 缺失 0 · 异常 0'), tail(fixedText, 500));

  const run11 = await runScene('home');
  const eleventh = await newestRun('home');
  record('修复后运行可发布', run11.status === 0 && eleventh.result.verdict === 'pass'
    && eleventh.result.scenes[0].baseline.status === 'approved'
    && eleventh.result.scenes[0].baseline.drift?.status === 'ok', JSON.stringify(eleventh.result.scenes[0].baseline));
  return { tenthRunId: tenth.result.runId, eleventhRunId: eleventh.result.runId };
}

async function scenarioMcp(context) {
  const metaBefore = await readMeta(homeBaselineDir);
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [cli, 'mcp', '--config', configPath],
    cwd: root,
    env: { ...process.env },
    stderr: 'pipe',
  });
  const client = new Client({ name: 'eyeguard-acceptance-p3d', version: '1.0.0' });
  try {
    await Promise.race([
      client.connect(transport),
      sleep(30000).then(() => { throw new Error('MCP 连接超时'); }),
    ]);
    const tools = await client.listTools();
    const names = tools.tools.map((tool) => tool.name);
    record('MCP 暴露基线治理工具', names.includes('baseline_impact')
      && names.includes('list_baselines')
      && names.includes('approve_baseline'), names.join(', '));

    const impactResponse = await client.callTool({
      name: 'baseline_impact',
      arguments: { scene: 'home', run_id: context.eleventhRunId },
    });
    const impact = JSON.parse(impactResponse.content?.[0]?.text ?? '{}');
    record('MCP 影响分析动作与差异', impact.ok === true
      && impact.action === 'unchanged'
      && impact.diff.status === 'compared'
      && impact.diff.ratio === 0, JSON.stringify({ action: impact.action, diff: impact.diff }));
    record('MCP 影响分析旧基线与计数', impact.previous.integrity === 'ok'
      && impact.previous.approvals === 5
      && impact.previous.history_versions === 4, JSON.stringify(impact.previous));
    record('MCP 影响分析产物', typeof impact.artifact === 'string'
      && path.isAbsolute(impact.artifact) && await exists(impact.artifact), String(impact.artifact));
    record('MCP 影响分析口径', String(impact.note ?? '').includes('不修改基线')
      && String(impact.note ?? '').includes('alert 级会把场景升级为需复核'), String(impact.note));

    const auditResponse = await client.callTool({ name: 'list_baselines', arguments: {} });
    const audit = JSON.parse(auditResponse.content?.[0]?.text ?? '{}');
    record('MCP 审计摘要与场景', audit.summary?.total === 2
      && audit.summary?.approved === 2
      && audit.scenes?.find((item) => item.scene === 'home')?.status === 'approved'
      && audit.scenes?.find((item) => item.scene === 'broken')?.status === 'approved', JSON.stringify(audit.summary));
    record('MCP 审计孤儿', audit.orphans?.length === 1
      && audit.orphans[0]?.scene === 'legacy'
      && audit.orphans[0]?.status === 'meta_missing', JSON.stringify(audit.orphans));
    record('MCP 审计根目录与口径', path.isAbsolute(String(audit.root ?? ''))
      && String(audit.note ?? '').includes('sha256'), String(audit.root));

    const dryResponse = await client.callTool({
      name: 'approve_baseline',
      arguments: { scene: 'home', run_id: context.eleventhRunId, dry_run: true },
    });
    const dry = JSON.parse(dryResponse.content?.[0]?.text ?? '{}');
    const metaAfter = await readMeta(homeBaselineDir);
    record('MCP approve dry_run 返回影响', dry.ok === true && dry.dry_run === true
      && dry.action === 'unchanged', JSON.stringify({ action: dry.action }));
    record('MCP approve dry_run 不写基线', metaAfter.approvedAt === metaBefore.approvedAt
      && metaAfter.sha256 === metaBefore.sha256);

    const reportResponse = await client.callTool({
      name: 'get_report',
      arguments: { run_id: context.fifthRunId },
    });
    const report = JSON.parse(reportResponse.content?.[0]?.text ?? '{}');
    const homeEvidence = report.evidence?.find((item) => item.scene === 'home');
    record('MCP 运行摘要含漂移', homeEvidence?.baseline_status === 'approved'
      && homeEvidence?.baseline_drift?.status === 'alert'
      && homeEvidence?.baseline_drift?.consecutive === 2, JSON.stringify(homeEvidence?.baseline_drift));
  } finally {
    await client.close().catch(() => undefined);
    await sleep(800);
  }
}

async function scenarioCleanup() {
  record('演示端口已释放', !(await isPortOpen(port)), String(port));
  const log = await readLog();
  record('审批日志完整', log.length === 6
    && log.filter((entry) => entry.scene === 'home').length === 5
    && log.filter((entry) => entry.forced).length === 1, `entries=${log.length}`);
}

async function main() {
  await rm(tempDir, { recursive: true, force: true });
  await mkdir(tempDir, { recursive: true });
  await writeFile(configPath, configYaml(1280, 720), 'utf8');
  await writeState('a');

  try {
    const firstRunId = await scenarioFirstBaseline();
    const secondRunId = await scenarioUnchanged(firstRunId);
    const { thirdRunId, fifthRunId } = await scenarioReplaceAndDrift(secondRunId);
    await scenarioLargeChange();
    await scenarioBlocked();
    await scenarioViewport();
    const { tenthRunId, eleventhRunId } = await scenarioIntegrityAndAudit();
    await scenarioMcp({ thirdRunId, fifthRunId, tenthRunId, eleventhRunId });
    await scenarioCleanup();
  } finally {
    await writeState('a');
  }

  console.log('');
  console.log(`验收结果：${checks.length - failed}/${checks.length} 通过`);
  if (failed > 0) {
    console.log(`失败项：${checks.filter((check) => !check.ok).map((check) => check.name).join('；')}`);
    process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error(`验收脚本异常：${error.stack ?? error.message}`);
  process.exitCode = 1;
});
