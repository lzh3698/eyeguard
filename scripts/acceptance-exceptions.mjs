import { spawnSync } from 'node:child_process';
import { access, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const cli = path.join(root, 'dist', 'cli', 'index.js');
const tempDir = path.join(root, '.tmp', 'acceptance-exceptions');
const runsDir = path.join(tempDir, '.eyeguard', 'runs');
const { loadConfig } = await import(pathToFileURL(path.join(root, 'dist', 'config', 'load.js')).href);
const { applyReviewExceptions, validateExceptions } = await import(
  pathToFileURL(path.join(root, 'dist', 'review-exceptions', 'engine.js')).href
);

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

async function runConfig(project, config) {
  const before = new Set(await listRunNames());
  const proc = runCli(['run', project, '--config', config]);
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

function baseYaml(project, autoClose, file, extra = '') {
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
  coverage: {}
review_exceptions:
  enabled: true
  auto_close: ${autoClose}
  path: ${file}
scenes:
  - name: metamorphic-unknown
    actions:
      - request:
          name: health
          url: /health
    templates:
      - kind: metamorphic
        description: 终态不可读的变形关系
        relations:
          - type: order_independence
            description: 终态端点缺失
            reset:
              method: POST
              url: /api/reset
            requests:
              - method: POST
                url: /api/metamorphic/cart/items
                json: { sku: p-1 }
              - method: POST
                url: /api/metamorphic/cart/items
                json: { sku: p-2 }
            state:
              url: /api/metamorphic/missing
${extra}`;
}

function addException(config, args) {
  return runCli(['exception-add', '--config', config, ...args]);
}

// ---------- 无例外 → 需复核 ----------
const mainPath = await writeConfig('main.yaml', baseYaml('exc-main', true, '.eyeguard/exc.json'));
{
  const run = await runConfig('exc-main', mainPath);
  record('无例外运行需复核', run.proc.status === 1
    && run.result?.verdict === 'needs_review'
    && run.result?.scenes?.[0]?.reasons?.includes('存在 1 个 unknown 检查项'),
  JSON.stringify({ verdict: run.result?.verdict, reasons: run.result?.scenes?.[0]?.reasons }));
  record('无例外时状态 none 且无产物字段', run.result?.reviewExceptions?.status === 'none'
    && run.result?.reviewExceptions?.applied.length === 0
    && run.result?.artifacts?.exceptionsJson === 'exceptions.json',
  JSON.stringify(run.result?.reviewExceptions));
  record('无例外 Markdown 含签名例外段', (await readFile(path.join(run.runDir, 'report.md'), 'utf8'))
    .includes('## 签名例外（L3-4）'));
}

// ---------- 添加签名例外 → 自动关闭 ----------
{
  const added = addException(mainPath, [
    '--unit', 'metamorphic-unknown',
    '--code', 'check-unknown',
    '--by', 'tester',
    '--expires', '2027-01-31',
    '--reason', '终态端点未实现，已知并接受',
  ]);
  record('exception-add 退出码 0 并输出 id', added.status === 0 && String(added.stdout).includes('已添加签名例外：exc-'),
    tail(added.stdout, 300));
  const file = path.join(tempDir, '.eyeguard', 'exc.json');
  const stored = await readJson(file);
  record('例外文件 schema/签名', stored.schema === 'eyeguard.review-exceptions/1'
    && stored.exceptions.length === 1
    && /^[a-f0-9]{64}$/.test(stored.exceptions[0].signature));
  const list = runCli(['exception-list', '--config', mainPath]);
  record('exception-list 显示有效例外', list.status === 0
    && String(list.stdout).includes('有效例外：1')
    && String(list.stdout).includes('check-unknown'));

  const run = await runConfig('exc-main', mainPath);
  record('覆盖全部原因后自动改为可发布', run.proc.status === 0
    && run.result?.verdict === 'pass'
    && run.result?.scenes?.[0]?.verdict === 'pass'
    && run.result?.reviewExceptions?.status === 'applied',
  JSON.stringify({ verdict: run.result?.verdict, status: run.result?.reviewExceptions?.status }));
  record('关闭原因与审批信息可见', (run.result?.scenes?.[0]?.reasons ?? [])
    .some((reason) => reason.includes('已按签名例外关闭') && reason.includes('tester'))
  && run.result?.reviewExceptions?.applied[0]?.approvedBy === 'tester');
  record('复核率归零（单元已关闭）', run.result?.review?.needsReview === 0
    && run.result?.review?.unitCount === 1
    && (run.result?.review?.clusters ?? []).length === 0,
  JSON.stringify({ needsReview: run.result?.review?.needsReview, units: run.result?.review?.unitCount }));
  record('控制台与报告包含例外摘要', run.output.includes('签名例外：applied')
    && (await readFile(path.join(run.runDir, 'report.md'), 'utf8')).includes('已关闭：metamorphic-unknown / check-unknown')
    && (await readFile(path.join(run.runDir, 'report.html'), 'utf8')).includes('签名例外'));
  const artifact = await readJson(path.join(run.runDir, 'exceptions.json'));
  record('exceptions.json 落盘与应用计数', artifact.status === 'applied'
    && artifact.applied.length === 1
    && run.result?.summary?.exceptionsApplied === 1,
  JSON.stringify({ status: artifact.status, applied: artifact.applied.length }));

  const revoke = runCli(['exception-revoke', stored.exceptions[0].id, '--config', mainPath]);
  record('exception-revoke 撤销例外', revoke.status === 0 && String(revoke.stdout).includes('已撤销例外'));
  const afterRevoke = await readJson(file);
  record('撤销后文件为空', afterRevoke.exceptions.length === 0);
  const rerun = await runConfig('exc-main', mainPath);
  record('撤销后恢复需复核', rerun.result?.verdict === 'needs_review');
}

// ---------- auto_close=false：只审计不关闭 ----------
{
  const file = await writeConfig('noauto.yaml', baseYaml('exc-noauto', false, '.eyeguard/exc-noauto.json'));
  addException(file, ['--unit', 'metamorphic-unknown', '--code', 'check-unknown', '--by', 'tester',
    '--expires', '2027-01-31', '--reason', '审计用']);
  const run = await runConfig('exc-noauto', file);
  record('auto_close=false 不改变三态', run.result?.verdict === 'needs_review'
    && run.result?.reviewExceptions?.status === 'none'
    && run.result?.reviewExceptions?.applied.length === 0,
  JSON.stringify(run.result?.reviewExceptions));
  record('auto_close=false 忽略项说明可见', (run.result?.reviewExceptions?.ignored ?? [])
    .some((item) => item.reason.includes('auto_close=false')));
}

// ---------- 过期例外 ----------
{
  const file = await writeConfig('expired.yaml', baseYaml('exc-expired', true, '.eyeguard/exc-expired.json'));
  // 预留充足窗口：慢 runner/高负载下 `exception-add` 子进程可能耗时 >1.5s，
  // 原 1500ms 窗口会在断言“过期前仍有效”前就过期，导致与代码无关的抖动失败。
  const expires = new Date(Date.now() + 5000).toISOString();
  addException(file, ['--unit', 'metamorphic-unknown', '--code', 'check-unknown', '--by', 'tester',
    '--expires', expires, '--reason', '短时例外']);
  const loaded = await loadConfig(file);
  record('过期前例外有效', (await validateExceptions(loaded)).entries.length === 1);
  await new Promise((resolve) => setTimeout(resolve, 5200));
  const validation = await validateExceptions(loaded);
  record('过期后例外被忽略', validation.entries.length === 0
    && validation.ignored.some((item) => item.reason.includes('已过期')),
  JSON.stringify(validation.ignored));
  const run = await runConfig('exc-expired', file);
  record('过期例外不自动关闭', run.result?.verdict === 'needs_review'
    && run.result?.reviewExceptions?.status === 'none'
    && run.result?.reviewExceptions?.ignored.some((item) => item.reason.includes('已过期')) === true);
}

// ---------- 篡改签名 ----------
{
  const file = await writeConfig('tamper.yaml', baseYaml('exc-tamper', true, '.eyeguard/exc-tamper.json'));
  addException(file, ['--unit', 'metamorphic-unknown', '--code', 'check-unknown', '--by', 'tester',
    '--expires', '2027-01-31', '--reason', '正常例外']);
  const exceptionFile = path.join(tempDir, '.eyeguard', 'exc-tamper.json');
  const stored = await readJson(exceptionFile);
  stored.exceptions[0].reason = '被篡改的原因';
  await writeFile(exceptionFile, `${JSON.stringify(stored, null, 2)}\n`, 'utf8');
  const run = await runConfig('exc-tamper', file);
  record('篡改例外后不关闭且需复核', run.result?.verdict === 'needs_review'
    && run.result?.reviewExceptions?.status === 'invalid'
    && run.result?.reviewExceptions?.ignored.some((item) => item.reason.includes('签名校验失败')) === true,
  JSON.stringify(run.result?.reviewExceptions));
  record('篡改原因进入结论原因', (run.result?.reasons ?? []).some((reason) => reason.includes('[例外]') && reason.includes('签名')));
}

// ---------- 单元/类别不匹配与阻断单元 ----------
{
  const file = await writeConfig('mismatch.yaml', baseYaml('exc-mismatch', true, '.eyeguard/exc-mismatch.json'));
  addException(file, ['--unit', 'other-scene', '--code', 'check-unknown', '--by', 'tester',
    '--expires', '2027-01-31', '--reason', '错误单元']);
  const run = await runConfig('exc-mismatch', file);
  record('单元不匹配不关闭', run.result?.verdict === 'needs_review'
    && run.result?.reviewExceptions?.applied.length === 0);

  const blockedYaml = `project: exc-blocked
type: api
api:
  base_url: http://127.0.0.1:5204
  timeout_ms: 10000
start_command: node ../../examples/api-demo/server.mjs
ready_wait_ms: 15000
gate:
  allow_unknown: true
  require_all_checks_compiled: true
  coverage: {}
review_exceptions:
  enabled: true
  auto_close: true
  path: .eyeguard/exc-blocked.json
scenes:
  - name: catalog
    actions:
      - request:
          name: health
          url: /health
    checks:
      - type: protocol
        expr: "status === 500"
        description: "故意失败"
`;
  const blockedFile = await writeConfig('blocked.yaml', blockedYaml);
  addException(blockedFile, ['--unit', 'catalog', '--code', 'check-unknown', '--by', 'tester',
    '--expires', '2027-01-31', '--reason', '阻断不可关闭']);
  const blockedRun = await runConfig('exc-blocked', blockedFile);
  record('阻断单元不可被例外关闭', blockedRun.proc.status === 2
    && blockedRun.result?.verdict === 'blocked'
    && blockedRun.result?.reviewExceptions?.applied.length === 0,
  JSON.stringify({ verdict: blockedRun.result?.verdict, applied: blockedRun.result?.reviewExceptions?.applied.length }));
}

// ---------- 部分覆盖不关闭（合成单元） ----------
{
  const loaded = await loadConfig(mainPath);
  addException(mainPath, ['--unit', 'partial-unit', '--code', 'check-unknown', '--by', 'tester',
    '--expires', '2027-01-31', '--reason', '只覆盖其中一个原因']);
  const scene = {
    name: 'partial-unit',
    verdict: 'needs_review',
    reasons: ['存在 1 个 unknown 检查项', '录屏证据不可用：找不到 ffmpeg'],
    startedAt: new Date(0).toISOString(),
    durationMs: 1,
    actions: [],
    checks: [],
    capture: { consoleErrors: [], pageErrors: [], networkFailures: [], warnings: [] },
    diff: { status: 'not_applicable', threshold: 0.001 },
    baseline: { status: 'not_applicable' },
    screenshots: [],
  };
  const report = await applyReviewExceptions(loaded, [scene], undefined, undefined);
  record('部分原因被覆盖时不自动关闭', scene.verdict === 'needs_review'
    && report?.status === 'none'
    && report?.applied.length === 0,
  JSON.stringify({ verdict: scene.verdict, status: report?.status }));
}

// ---------- 规格审批单元不可例外 ----------
{
  const file = await writeConfig('specunit.yaml', baseYaml('exc-specunit', true, '.eyeguard/exc-specunit.json'));
  const proc = addException(file, ['--unit', '规格审批', '--code', 'spec-changed', '--by', 'tester',
    '--expires', '2027-01-31', '--reason', '试图绕过规格']);
  record('拒绝为规格审批设置例外', proc.status !== 0
    && String(proc.stderr ?? proc.stdout).includes('规格审批'), tail(`${proc.stdout}${proc.stderr}`, 300));

  const consensus = addException(file, ['--unit', 'metamorphic-unknown', '--code', 'consensus-conflict', '--by', 'tester',
    '--expires', '2027-01-31', '--reason', '试图关闭共识冲突']);
  record('拒绝为共识运行级门禁设置例外', consensus.status !== 0
    && String(consensus.stderr ?? consensus.stdout).includes('不可设置例外'), tail(`${consensus.stdout}${consensus.stderr}`, 300));

  const emptyMatch = addException(file, ['--unit', 'metamorphic-unknown', '--code', 'check-unknown', '--by', 'tester',
    '--expires', '2027-01-31', '--reason', '空 match', '--match', '']);
  record('拒绝空 match', emptyMatch.status !== 0
    && String(emptyMatch.stderr ?? emptyMatch.stdout).includes('match'), tail(`${emptyMatch.stdout}${emptyMatch.stderr}`, 300));
}

// ---------- 汇总 ----------
console.log('');
console.log(`acceptance-exceptions: ${checks.length - failed}/${checks.length} 通过（${checks.length} 断言）`);
if (failed > 0) process.exitCode = 1;
