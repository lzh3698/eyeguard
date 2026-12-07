import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { access, copyFile, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const cli = path.join(root, 'dist', 'cli', 'index.js');
const tempDir = path.join(root, '.tmp', 'acceptance-spec');
const runsDir = path.join(tempDir, '.eyeguard', 'runs');
const specDir = path.join(tempDir, '.eyeguard', 'specs');
const { loadConfig } = await import(pathToFileURL(path.join(root, 'dist', 'config', 'load.js')).href);
const {
  approveSpec,
  buildSpecSnapshot,
  compareSpecApproval,
  specApprovalPath,
  specKeyPath,
} = await import(pathToFileURL(path.join(root, 'dist', 'spec', 'engine.js')).href);

const checks = [];
let failed = 0;

await rm(tempDir, { recursive: true, force: true });

function record(name, ok, detail = '') {
  checks.push({ name, ok, detail });
  if (!ok) failed += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
}

function runCli(args, options = {}) {
  return spawnSync(process.execPath, [cli, ...args], {
    cwd: root,
    encoding: 'utf8',
    timeout: options.timeout ?? 240000,
    windowsHide: true,
    env: options.env ?? process.env,
  });
}

function tail(text, limit = 500) {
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

async function listRunNames() {
  if (!(await exists(runsDir))) return [];
  const entries = await readdir(runsDir, { withFileTypes: true });
  return entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name);
}

async function writeConfig(name, yaml) {
  await mkdir(tempDir, { recursive: true });
  const file = path.join(tempDir, name);
  await writeFile(file, yaml, 'utf8');
  return file;
}

async function runConfig(project, config, timeout = 240000) {
  const before = new Set(await listRunNames());
  const proc = runCli(['run', project, '--config', config], { timeout });
  const after = await listRunNames();
  const created = after.filter((name) => !before.has(name));
  const output = `${proc.stdout ?? ''}\n${proc.stderr ?? ''}`;
  if (created.length !== 1) {
    record(`${project} 运行目录`, false, `新增 ${created.length} 个；${tail(output)}`);
    return { proc, output };
  }
  const runDir = path.join(runsDir, created[0]);
  let result;
  try {
    result = await readJson(path.join(runDir, 'result.json'));
  } catch (error) {
    record(`${project} result.json`, false, String(error.message));
    return { proc, output, runDir };
  }
  return { proc, output, runDir, result };
}

function baseYaml(project, enabled, extraGate = '', specDirName = '.eyeguard/specs') {
  return `project: ${project}
type: api
api:
  base_url: http://127.0.0.1:5204
  timeout_ms: 10000
start_command: node ../../examples/api-demo/server.mjs
ready_wait_ms: 15000
gate:
  allow_unknown: true
  require_all_checks_compiled: true
${extraGate}  coverage: {}
spec:
  enabled: ${enabled}
  dir: ${specDirName}
scenes:
  - name: catalog
    actions:
      - request:
          name: health
          url: /health
    checks:
      - type: protocol
        expr: "status === 200"
        description: "健康检查 200"
`;
}

// ---------- 禁用：不产生 spec 结果 ----------
{
  const file = await writeConfig('disabled.yaml', baseYaml('spec-disabled', false));
  const run = await runConfig('spec-disabled', file);
  record('禁用 spec：退出码 0 且通过', run.proc.status === 0 && run.result?.verdict === 'pass',
    `${run.proc.status}/${run.result?.verdict}`);
  record('禁用 spec：结果无 spec 字段且无产物', run.result?.spec === undefined
    && run.result?.artifacts?.specJson === undefined
    && !(await exists(path.join(run.runDir ?? '', 'spec.json'))));
}

// ---------- 未审批 → 需复核 ----------
const mainConfigPath = await writeConfig('main.yaml', baseYaml('spec-main', true));
{
  const loaded = await loadConfig(mainConfigPath);
  const comparison = await compareSpecApproval(loaded);
  record('未审批状态为 missing', comparison.status === 'missing'
    && comparison.reason.includes('未找到规格审批'));
  const run = await runConfig('spec-main', mainConfigPath);
  const result = run.result;
  record('未审批运行退出码 1（需复核）', run.proc.status === 1, String(run.proc.status));
  record('未审批运行结论与 spec 状态', result?.verdict === 'needs_review'
    && result?.spec?.status === 'missing'
    && result?.summary?.specStatus === 'missing',
  JSON.stringify({ verdict: result?.verdict, spec: result?.spec?.status }));
  record('未审批运行原因可见', (result?.reasons ?? []).some((reason) => reason.includes('[规格]') && reason.includes('未找到规格审批')));
  record('未审批写入 spec.json 与报告', await exists(path.join(run.runDir, 'spec.json'))
    && (await readFile(path.join(run.runDir, 'report.md'), 'utf8')).includes('## 验证规格审批（L3-3）')
    && (await readFile(path.join(run.runDir, 'report.html'), 'utf8')).includes('验证规格审批'));
  record('复核归因命中 spec-missing', (result?.review?.clusters ?? [])
    .some((cluster) => cluster.code === 'spec-missing'),
  JSON.stringify((result?.review?.clusters ?? []).map((cluster) => cluster.code)));
}

// ---------- 审批 → 通过 ----------
{
  const proc = runCli(['spec-approve', '--config', mainConfigPath, '--by', 'tester', '--note', '初次审批']);
  const output = `${proc.stdout ?? ''}\n${proc.stderr ?? ''}`;
  record('spec-approve 退出码 0', proc.status === 0, tail(output));
  record('spec-approve 输出哈希与审批人', output.includes('已批准验证规格：spec-main')
    && output.includes('审批人：tester')
    && output.includes('密钥来源：local'), tail(output, 600));
  const approval = await readJson(specApprovalPath(await loadConfig(mainConfigPath)));
  record('审批文件 schema/签名/日志', approval.schema === 'eyeguard.spec-approval/1'
    && /^[a-f0-9]{64}$/.test(approval.signature)
    && approval.approvedBy === 'tester'
    && approval.sections.length >= 20,
  JSON.stringify({ schema: approval.schema, sections: approval.sections.length }));
  const log = await readFile(path.join(specDir, 'spec-main.approvals.jsonl'), 'utf8');
  record('审批日志追加记录', log.trim().split('\n').length === 1
    && log.includes('"schema":"eyeguard.spec-approval-log/1"'));
  const statusProc = runCli(['spec-status', '--config', mainConfigPath]);
  record('spec-status 显示 approved', String(statusProc.stdout).includes('审批状态：approved')
    && String(statusProc.stdout).includes('规则哈希：'));

  const run = await runConfig('spec-main', mainConfigPath);
  record('已审批运行通过且 spec approved', run.proc.status === 0
    && run.result?.verdict === 'pass'
    && run.result?.spec?.status === 'approved'
    && run.result?.spec?.changedSections.length === 0,
  JSON.stringify({ verdict: run.result?.verdict, spec: run.result?.spec?.status }));
  record('已审批运行控制台显示规格行', run.output.includes('验证规格：approved'));
  record('已审批运行 Markdown/HTML 含审批元数据', (await readFile(path.join(run.runDir, 'report.md'), 'utf8')).includes('tester')
    && (await readFile(path.join(run.runDir, 'report.md'), 'utf8')).includes('规则哈希')
    && (await readFile(path.join(run.runDir, 'report.html'), 'utf8')).includes('已批准哈希'));

  const again = runCli(['spec-approve', '--config', mainConfigPath, '--by', 'tester']);
  record('规则未变化时沿用现有审批', String(again.stdout).includes('规格未变化，沿用现有审批'));
  const logAfter = await readFile(path.join(specDir, 'spec-main.approvals.jsonl'), 'utf8');
  record('未变化不重复写审批日志', logAfter.trim().split('\n').length === 1);

  const approvalFile = specApprovalPath(await loadConfig(mainConfigPath));
  const storedApproval = await readJson(approvalFile);
  const reordered = { ...Object.fromEntries(Object.entries(storedApproval).reverse()), sections: [...storedApproval.sections].reverse() };
  await writeFile(approvalFile, `${JSON.stringify(reordered, null, 2)}\n`, 'utf8');
  const reorderedStatus = await compareSpecApproval(await loadConfig(mainConfigPath));
  record('审批 JSON 键顺序/ section 顺序重排不误判篡改', reorderedStatus.status === 'approved',
    String(reorderedStatus.status));

  const expiry = new Date(Date.now() + 86400000).toISOString();
  const extend = runCli(['spec-approve', '--config', mainConfigPath, '--by', 'tester', '--expires', expiry]);
  const extended = await readJson(specApprovalPath(await loadConfig(mainConfigPath)));
  record('显式改过期时间会重新签名并保留备注', extend.status === 0
    && !String(extend.stdout).includes('规格未变化')
    && extended.expiresAt === expiry
    && extended.note === '初次审批', JSON.stringify({ expiresAt: extended.expiresAt, note: extended.note }));
}

// ---------- 哈希稳定性：等价配置重排/改注释 ----------
{
  const yaml = `# 重新排版，语义不变
spec:
  dir: .eyeguard/specs
  enabled: true
project: spec-main
type: api
scenes:
  - checks:
      - description: "健康检查 200"
        expr: "status === 200"
        type: protocol
    actions:
      - request:
          url: /health
          name: health
    name: catalog
gate:
  coverage: {}
  require_all_checks_compiled: true
  allow_unknown: true
api:
  timeout_ms: 10000
  base_url: http://127.0.0.1:5204
start_command: node ../../examples/api-demo/server.mjs
ready_wait_ms: 15000
`;
  const file = await writeConfig('equivalent.yaml', yaml);
  const loaded = await loadConfig(file);
  const comparison = await compareSpecApproval(loaded);
  record('等价配置（键顺序/注释）哈希稳定', comparison.status === 'approved',
    JSON.stringify({ status: comparison.status, changed: comparison.changedSections }));
}

// ---------- 规则变更 → 漂移需复核 ----------
{
  const file = await writeConfig('changed.yaml', baseYaml('spec-main', true, '  risk_budget:\n    max_deterministic_failures: 5\n'));
  const loaded = await loadConfig(file);
  const comparison = await compareSpecApproval(loaded);
  record('门禁变更定位到 gate', comparison.status === 'changed'
    && comparison.changedSections.includes('gate')
    && comparison.reason.includes('验证规格已变更'),
  JSON.stringify(comparison.changedSections));
  const run = await runConfig('spec-main', file);
  record('规则变更运行需复核（退出码 1）', run.proc.status === 1
    && run.result?.verdict === 'needs_review'
    && run.result?.spec?.status === 'changed'
    && run.result?.spec?.changedSections.includes('gate'),
  JSON.stringify({ verdict: run.result?.verdict, status: run.result?.spec?.status }));
  record('规则变更复核归因 spec-changed', (run.result?.review?.clusters ?? [])
    .some((cluster) => cluster.code === 'spec-changed'));

  const reapprove = runCli(['spec-approve', '--config', file, '--by', 'tester']);
  record('变更后重新审批成功', reapprove.status === 0
    && String(reapprove.stdout).includes('已批准验证规格：spec-main'));
  const after = await compareSpecApproval(await loadConfig(file));
  record('重新审批后恢复 approved', after.status === 'approved');
}

// ---------- 签名篡改 ----------
{
  const loaded = await loadConfig(mainConfigPath);
  const file = specApprovalPath(loaded);
  const approval = await readJson(file);
  await writeFile(file, `${JSON.stringify({ ...approval, approvedBy: 'attacker' }, null, 2)}\n`, 'utf8');
  const comparison = await compareSpecApproval(loaded);
  record('篡改审批人后签名校验失败', comparison.status === 'invalid'
    && comparison.reason.includes('签名校验失败'), String(comparison.reason));
  const restored = await approveSpec(loaded, { approvedBy: 'tester', force: true });
  record('重新签名恢复', !restored.unchanged
    && (await compareSpecApproval(loaded)).status === 'approved');
}

// ---------- 过期 ----------
{
  const file = await writeConfig('expiry.yaml', baseYaml('spec-expiry', true));
  const loaded = await loadConfig(file);
  await approveSpec(loaded, {
    approvedBy: 'tester',
    expiresAt: new Date(Date.now() + 1500).toISOString(),
    force: true,
  });
  record('过期前 approved', (await compareSpecApproval(loaded)).status === 'approved');
  await new Promise((resolve) => setTimeout(resolve, 1800));
  const expired = await compareSpecApproval(loaded);
  record('过期后为 expired 且原因可见', expired.status === 'expired'
    && expired.reason.includes('规格审批已过期'), String(expired.status));
  const run = await runConfig('spec-expiry', file);
  record('过期运行需复核并归因 spec-expired', run.result?.verdict === 'needs_review'
    && (run.result?.review?.clusters ?? []).some((cluster) => cluster.code === 'spec-expired'));
}

// ---------- 环境变量密钥 ----------
{
  const file = await writeConfig('envkey.yaml', baseYaml('spec-env', true, '', '.eyeguard/specs-env'));
  const key = 'k'.repeat(40);
  const approve = runCli(['spec-approve', '--config', file, '--by', 'env-tester'], {
    env: { ...process.env, EYEGUARD_SPEC_KEY: key },
  });
  record('环境密钥审批成功', approve.status === 0
    && String(approve.stdout).includes('密钥来源：env'), tail(approve.stdout));
  const loaded = await loadConfig(file);
  const approval = await readJson(specApprovalPath(loaded));
  record('审批记录 keySource=env 且无本地密钥', approval.keySource === 'env'
    && !(await exists(specKeyPath(loaded))));
  process.env.EYEGUARD_SPEC_KEY = key;
  const withEnv = await compareSpecApproval(loaded);
  delete process.env.EYEGUARD_SPEC_KEY;
  record('有环境密钥时状态 approved', withEnv.status === 'approved', withEnv.status);
  const status = runCli(['spec-status', '--config', file]);
  record('无环境密钥 + 无本地密钥 → invalid 提示', String(status.stdout).includes('审批状态：invalid')
    && String(status.stdout).includes('缺少规格签名密钥'), tail(status.stdout));
}

// ---------- 契约文件内容纳入规格 ----------
{
  const specCopy = path.join(tempDir, 'openapi.spec.yaml');
  await copyFile(path.join(root, 'examples', 'api-demo', 'openapi.yaml'), specCopy);
  const yaml = `project: spec-contract
type: api
api:
  base_url: http://127.0.0.1:5204
scenes:
  - name: contract
    actions:
      - request:
          name: list
          url: /api/products
    checks: []
    templates:
      - kind: contract
        spec: openapi.spec.yaml
`;
  const file = await writeConfig('contract.yaml', yaml);
  const loaded = await loadConfig(file);
  const before = await buildSpecSnapshot(loaded);
  const beforeContracts = before.sections.find((section) => section.name === 'contracts')?.hash;
  const beforeScenes = before.sections.find((section) => section.name === 'scenes')?.hash;
  const text = await readFile(specCopy, 'utf8');
  await writeFile(specCopy, text.replace('openapi: 3.0.3', 'openapi: 3.0.3 # changed'), 'utf8');
  const after = await buildSpecSnapshot(loaded);
  const afterContracts = after.sections.find((section) => section.name === 'contracts')?.hash;
  const afterScenes = after.sections.find((section) => section.name === 'scenes')?.hash;
  record('契约 spec 文件内容变化只影响 contracts section', beforeContracts !== afterContracts
    && beforeScenes === afterScenes
    && after.sections.find((section) => section.name === 'contracts') !== undefined,
  JSON.stringify({ beforeContracts, afterContracts, beforeScenes, afterScenes }));
}

// ---------- 截图基线绑定（L3-3 阶段二） ----------
{
  const file = await writeConfig('baseline-bind.yaml', baseYaml('spec-baseline', true));
  const loaded = await loadConfig(file);
  await approveSpec(loaded, { approvedBy: 'baseline-tester', force: true });
  record('基线绑定：无基线时审批通过', (await compareSpecApproval(loaded)).status === 'approved');

  const sceneDir = path.join(tempDir, '.eyeguard', 'baselines', 'spec-baseline', 'catalog');
  const imagePath = path.join(sceneDir, 'baseline.png');
  const metaPath = path.join(sceneDir, 'meta.json');
  const imageV1 = Buffer.from('eyeguard-baseline-v1', 'utf8');
  const imageV2 = Buffer.from('eyeguard-baseline-v2', 'utf8');
  const shaV1 = createHash('sha256').update(imageV1).digest('hex');
  await mkdir(sceneDir, { recursive: true });
  await writeFile(imagePath, imageV1);
  const meta = {
    project: 'spec-baseline',
    scene: 'catalog',
    viewport: [800, 600],
    approvedAt: new Date().toISOString(),
    approvedBy: 'qa',
    runId: 'run-1',
    sha256: shaV1,
  };
  await writeFile(metaPath, `${JSON.stringify(meta, null, 2)}\n`, 'utf8');

  const added = await compareSpecApproval(loaded);
  record('新增截图基线 → changed 且定位 screenshot_baselines', added.status === 'changed'
    && added.changedSections.includes('screenshot_baselines')
    && added.reason.includes('已绑定基线已变更'), JSON.stringify({ status: added.status, changed: added.changedSections }));

  const reapprove = runCli(['spec-approve', '--config', file, '--by', 'baseline-tester']);
  record('基线变更后重新审批并输出绑定计数', reapprove.status === 0
    && String(reapprove.stdout).includes('基线绑定：截图 1 个（已验证 1）· 性能 0 个'), tail(reapprove.stdout, 700));
  const approval = await readJson(specApprovalPath(loaded));
  record('审批文件签名记录基线明细', approval.baselines?.screenshots?.[0]?.status === 'approved'
    && approval.baselines.screenshots[0].imageSha256 === shaV1
    && approval.baselines.screenshots[0].approvedBy === 'qa'
    && /^[a-f0-9]{64}$/.test(approval.signature),
  JSON.stringify(approval.baselines?.screenshots?.[0]));

  await mkdir(path.join(sceneDir, 'history'), { recursive: true });
  await writeFile(path.join(sceneDir, 'history', 'old.png'), 'old-version');
  record('基线历史版本不计入绑定哈希', (await compareSpecApproval(loaded)).status === 'approved');

  await writeFile(imagePath, imageV2);
  const tampered = await compareSpecApproval(loaded);
  record('基线图片被外部修改 → 需重新审批', tampered.status === 'changed'
    && tampered.changedSections.includes('screenshot_baselines')
    && tampered.reason.includes('已绑定基线已变更'), String(tampered.reason));

  const run = await runConfig('spec-baseline', file);
  const runReviewCodes = (run.result?.review?.clusters ?? []).map((cluster) => cluster.code);
  record('基线漂移运行需复核并归因 spec-baseline-changed', run.proc.status === 1
    && run.result?.verdict === 'needs_review'
    && run.result?.spec?.status === 'changed'
    && run.result?.spec?.changedSections.includes('screenshot_baselines')
    && runReviewCodes.includes('spec-baseline-changed'),
  JSON.stringify({ status: run.proc.status, spec: run.result?.spec?.status, codes: runReviewCodes }));
  record('报告展示基线绑定与变更 section', (await readFile(path.join(run.runDir, 'report.md'), 'utf8')).includes('基线绑定：截图 1 个')
    && (await readFile(path.join(run.runDir, 'report.md'), 'utf8')).includes('screenshot_baselines')
    && (await readFile(path.join(run.runDir, 'report.html'), 'utf8')).includes('基线绑定'));

  await writeFile(imagePath, imageV1);
  const restored = runCli(['spec-approve', '--config', file, '--by', 'baseline-tester']);
  record('恢复基线并重新审批 → approved', restored.status === 0
    && (await compareSpecApproval(loaded)).status === 'approved');

  const stored = await readJson(specApprovalPath(loaded));
  await writeFile(specApprovalPath(loaded), `${JSON.stringify({
    ...stored,
    baselines: { ...stored.baselines, screenshots: [] },
  }, null, 2)}\n`, 'utf8');
  const forged = await compareSpecApproval(loaded);
  record('篡改审批中的基线明细 → 签名无效', forged.status === 'invalid'
    && forged.reason.includes('签名校验失败'), String(forged.reason));
  await approveSpec(loaded, { approvedBy: 'baseline-tester', force: true });
  record('重新签名后恢复 approved', (await compareSpecApproval(loaded)).status === 'approved');

  await rm(metaPath);
  const damaged = runCli(['spec-approve', '--config', file, '--by', 'baseline-tester']);
  record('基线元数据缺失时拒绝批准规格', damaged.status !== 0
    && `${damaged.stdout}\n${damaged.stderr}`.includes('已绑定基线存在损坏'), tail(`${damaged.stdout}\n${damaged.stderr}`, 500));
  const forced = runCli(['spec-approve', '--config', file, '--by', 'baseline-tester', '--force']);
  record('--force 明确接受损坏基线并记录', forced.status === 0
    && (await readJson(specApprovalPath(loaded))).baselines.screenshots[0].status === 'missing_meta',
  tail(forced.stdout, 500));
  await writeFile(metaPath, `${JSON.stringify(meta, null, 2)}\n`, 'utf8');
  await approveSpec(loaded, { approvedBy: 'baseline-tester', force: true });
}

// ---------- 性能基线绑定（L3-3 阶段二） ----------
{
  const yaml = `project: spec-perf
type: perf
api:
  timeout_ms: 5000
base_url: http://127.0.0.1:5299
perf:
  isolated: true
spec:
  enabled: true
  dir: .eyeguard/specs-perf
scenes:
  - name: fast-load
    actions: []
    checks: []
`;
  const file = await writeConfig('perf-baseline.yaml', yaml);
  const loaded = await loadConfig(file);
  await approveSpec(loaded, { approvedBy: 'perf-tester', force: true });

  const dir = path.join(tempDir, '.eyeguard', 'perf-baselines', 'spec-perf', 'fast-load');
  const basePath = path.join(dir, 'fast.json');
  await mkdir(dir, { recursive: true });
  const entry = {
    schema: 'eyguard.perf-baseline/1',
    project: 'spec-perf',
    scene: 'fast-load',
    load: 'fast',
    approvedAt: new Date().toISOString(),
    approvedBy: 'perf-qa',
    runId: 'perf-run-1',
    isolated: true,
    tolerancePct: 10,
    metrics: { avgMs: 10, p95Ms: 12, p99Ms: 15, errorRate: 0, rps: 100 },
  };
  await writeFile(basePath, `${JSON.stringify(entry, null, 2)}\n`, 'utf8');

  const added = await compareSpecApproval(loaded);
  record('新增性能基线 → changed 且定位 perf_baselines', added.status === 'changed'
    && added.changedSections.includes('perf_baselines')
    && added.reason.includes('已绑定基线已变更'), JSON.stringify({ status: added.status, changed: added.changedSections }));

  const reapprove = runCli(['spec-approve', '--config', file, '--by', 'perf-tester']);
  record('性能基线重新审批并记录指标', reapprove.status === 0
    && String(reapprove.stdout).includes('基线绑定：截图 1 个（已验证 0）· 性能 1 个'), tail(reapprove.stdout, 700));
  const approval = await readJson(specApprovalPath(loaded));
  record('审批文件签名记录性能基线指标', approval.baselines?.perf?.[0]?.status === 'present'
    && approval.baselines.perf[0].load === 'fast'
    && approval.baselines.perf[0].metrics?.p95Ms === 12
    && approval.baselines.perf[0].approvedBy === 'perf-qa',
  JSON.stringify(approval.baselines?.perf?.[0]));

  await mkdir(path.join(dir, 'history'), { recursive: true });
  await writeFile(path.join(dir, 'history', 'old.json'), '{"legacy":true}\n', 'utf8');
  record('性能基线历史版本不计入绑定哈希', (await compareSpecApproval(loaded)).status === 'approved');

  await writeFile(basePath, `${JSON.stringify({ ...entry, metrics: { ...entry.metrics, p95Ms: 99 } }, null, 2)}\n`, 'utf8');
  const changedMetrics = await compareSpecApproval(loaded);
  record('性能基线指标变化 → 需重新审批', changedMetrics.status === 'changed'
    && changedMetrics.changedSections.includes('perf_baselines'), String(changedMetrics.reason));

  await writeFile(basePath, '{not-json\n', 'utf8');
  const corrupt = runCli(['spec-approve', '--config', file, '--by', 'perf-tester']);
  record('性能基线文件损坏时拒绝批准规格', corrupt.status !== 0
    && `${corrupt.stdout}\n${corrupt.stderr}`.includes('已绑定基线存在损坏'), tail(`${corrupt.stdout}\n${corrupt.stderr}`, 500));
  const forced = runCli(['spec-approve', '--config', file, '--by', 'perf-tester', '--force']);
  record('--force 明确接受损坏性能基线并记录', forced.status === 0
    && (await readJson(specApprovalPath(loaded))).baselines.perf[0].status === 'invalid');

  await writeFile(basePath, `${JSON.stringify(entry, null, 2)}\n`, 'utf8');
  const final = runCli(['spec-approve', '--config', file, '--by', 'perf-tester']);
  record('恢复性能基线并重新审批 → approved', final.status === 0
    && (await compareSpecApproval(loaded)).status === 'approved'
    && (await readJson(specApprovalPath(loaded))).baselines.perf[0].status === 'present');
}

// ---------- 汇总 ----------
console.log('');
console.log(`acceptance-spec: ${checks.length - failed}/${checks.length} 通过（${checks.length} 断言）`);
if (failed > 0) process.exitCode = 1;
