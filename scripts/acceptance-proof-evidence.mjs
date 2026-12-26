// E-401 验收：真实运行生成证据包并离线通过复核；篡改/删除证据、缺失绑定、缺 evidence.json 均降级 needs_review。
import { spawnSync } from 'node:child_process';
import { access, cp, mkdir, readFile, readdir, rm, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cli = path.join(root, 'dist', 'cli', 'index.js');
const tempDir = path.join(root, '.tmp', 'acceptance-proof-evidence');
const sourceDir = path.join(root, 'examples', 'cli-demo');

const checks = [];
let failed = 0;

function record(name, ok, detail = '') {
  checks.push({ name, ok, detail });
  if (!ok) failed += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
}

function runCli(args) {
  return spawnSync(process.execPath, [cli, ...args], {
    cwd: root,
    encoding: 'utf8',
    timeout: 120000,
    windowsHide: true,
  });
}

function parseJson(text) {
  try { return JSON.parse(text); } catch { return {}; }
}

async function exists(target) {
  try { await access(target); return true; } catch { return false; }
}

async function newestRun() {
  const runsDir = path.join(tempDir, '.eyeguard', 'runs');
  const entries = await readdir(runsDir, { withFileTypes: true });
  const candidates = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const runDir = path.join(runsDir, entry.name);
    if (await exists(path.join(runDir, 'result.json'))) candidates.push(runDir);
  }
  if (candidates.length === 0) throw new Error('未找到运行目录');
  candidates.sort();
  return candidates[candidates.length - 1];
}

async function copyProject() {
  await mkdir(path.join(tempDir, 'tools'), { recursive: true });
  await mkdir(path.join(tempDir, 'data'), { recursive: true });
  await cp(path.join(sourceDir, 'eyeguard.yaml'), path.join(tempDir, 'eyeguard.yaml'));
  await cp(path.join(sourceDir, 'tools', 'task-cli.mjs'), path.join(tempDir, 'tools', 'task-cli.mjs'));
  await cp(path.join(sourceDir, 'data', 'tasks.json'), path.join(tempDir, 'data', 'tasks.json'));
}

async function main() {
  await rm(tempDir, { recursive: true, force: true });
  await mkdir(tempDir, { recursive: true });
  await copyProject();
  const configPath = path.join(tempDir, 'eyeguard.yaml');

  const run = runCli(['run', 'cli-demo', '--config', configPath]);
  const runDir = await newestRun();
  const result = parseJson(await readFile(path.join(runDir, 'result.json'), 'utf8'));
  const bundle = parseJson(await readFile(path.join(runDir, 'evidence.json'), 'utf8'));
  record(
    '真实运行生成证据包：文件清单与 pass 检查绑定包含规则/环境/工具/时间/复现命令',
    run.status === 0
      && result.verdict === 'pass'
      && bundle.schema === 'eyeguard.evidence/1'
      && bundle.runId === result.runId
      && bundle.files?.some((f) => f.path === 'result.json')
      && bundle.files?.some((f) => f.path === 'report.md')
      && bundle.files?.some((f) => f.path === 'report.html')
      && bundle.checks?.length > 0
      && bundle.checks.every((c) => /^[a-f0-9]{64}$/.test(c.evidenceHash)
        && /^[a-f0-9]{64}$/.test(c.ruleVersion)
        && c.toolVersion
        && /^[a-f0-9]{64}$/.test(c.environmentFingerprint)
        && Number.isFinite(Date.parse(c.recordedAt))
        && c.reproCommand?.startsWith('eyeguard run ')),
    `exit=${run.status}, files=${bundle.files?.length}, checks=${bundle.checks?.length}`,
  );

  const verified = runCli(['verify-evidence', '--run-dir', runDir, '--json']);
  const verifiedReport = parseJson(verified.stdout);
  record(
    '离线复核：完整证据包通过并返回退出码 0',
    verified.status === 0
      && verifiedReport.schema === 'eyeguard.evidence-verification/1'
      && verifiedReport.passed === true
      && verifiedReport.verdictImpact === 'none'
      && verifiedReport.checkedFiles === bundle.files.length
      && verifiedReport.checkedChecks === bundle.checks.length
      && verifiedReport.issues?.length === 0,
    `exit=${verified.status}, checkedFiles=${verifiedReport.checkedFiles}, checkedChecks=${verifiedReport.checkedChecks}`,
  );

  const byConfig = runCli(['verify-evidence', '--config', configPath, '--run', 'latest', '--json']);
  record(
    '离线复核：--config/--run latest 自动定位当前项目最近运行并校验通过',
    byConfig.status === 0 && parseJson(byConfig.stdout).passed === true,
    `exit=${byConfig.status}`,
  );

  const reportPath = path.join(runDir, 'report.md');
  const originalReport = await readFile(reportPath, 'utf8');
  await writeFile(reportPath, `${originalReport}\n篡改\n`, 'utf8');
  const tampered = runCli(['verify-evidence', '--run-dir', runDir, '--json']);
  const tamperedReport = parseJson(tampered.stdout);
  record(
    '篡改证据文件：verifier 降级 needs_review 且指出 tampered_file',
    tampered.status === 1
      && tamperedReport.passed === false
      && tamperedReport.verdictImpact === 'needs_review'
      && tamperedReport.issues?.some((issue) => issue.code === 'tampered_file' && issue.path === 'report.md'),
    `exit=${tampered.status}, issues=${tamperedReport.issues?.map((i) => i.code).join(',')}`,
  );
  await writeFile(reportPath, originalReport, 'utf8');

  const artifactPath = bundle.files.find((f) => f.path.startsWith('scenes/') && f.path.endsWith('.json'))?.path;
  if (!artifactPath) throw new Error('证据包缺少场景执行 JSON');
  const absoluteArtifact = path.join(runDir, artifactPath);
  const artifactContent = await readFile(absoluteArtifact);
  await unlink(absoluteArtifact);
  const missing = runCli(['verify-evidence', '--run-dir', runDir, '--json']);
  const missingReport = parseJson(missing.stdout);
  record(
    '删除证据文件：verifier 降级 needs_review 且指出 missing_file',
    missing.status === 1
      && missingReport.passed === false
      && missingReport.issues?.some((issue) => issue.code === 'missing_file' && issue.path === artifactPath),
    `exit=${missing.status}, artifact=${artifactPath}`,
  );
  await writeFile(absoluteArtifact, artifactContent);

  const evidencePath = path.join(runDir, 'evidence.json');
  const originalEvidence = await readFile(evidencePath, 'utf8');
  const evidenceObject = JSON.parse(originalEvidence);
  await writeFile(evidencePath, JSON.stringify({ ...evidenceObject, checks: [] }, null, 2), 'utf8');
  const missingBinding = runCli(['verify-evidence', '--run-dir', runDir, '--json']);
  const missingBindingReport = parseJson(missingBinding.stdout);
  record(
    'pass 检查缺少证据绑定：verifier 降级 needs_review 且指出 missing_binding',
    missingBinding.status === 1
      && missingBindingReport.passed === false
      && missingBindingReport.issues?.some((issue) => issue.code === 'missing_binding'),
    `exit=${missingBinding.status}, issues=${missingBindingReport.issues?.map((i) => i.code).join(',')}`,
  );
  await writeFile(evidencePath, JSON.stringify({
    ...evidenceObject,
    checks: evidenceObject.checks.map((check, index) => (
      index === 0 ? { ...check, evidenceHash: 'f'.repeat(64) } : check
    )),
  }, null, 2), 'utf8');
  const bindingMismatch = runCli(['verify-evidence', '--run-dir', runDir, '--json']);
  const bindingMismatchReport = parseJson(bindingMismatch.stdout);
  record(
    '篡改检查证据哈希：verifier 降级 needs_review 且指出 binding_mismatch',
    bindingMismatch.status === 1
      && bindingMismatchReport.passed === false
      && bindingMismatchReport.issues?.some((issue) => issue.code === 'binding_mismatch'),
    `exit=${bindingMismatch.status}, issues=${bindingMismatchReport.issues?.map((i) => i.code).join(',')}`,
  );
  await unlink(evidencePath);
  const noBundle = runCli(['verify-evidence', '--run-dir', runDir, '--json']);
  const noBundleReport = parseJson(noBundle.stdout);
  record(
    '缺失 evidence.json：verifier 降级 needs_review 且指出 missing_bundle',
    noBundle.status === 1
      && noBundleReport.passed === false
      && noBundleReport.issues?.some((issue) => issue.code === 'missing_bundle'),
    `exit=${noBundle.status}, issues=${noBundleReport.issues?.map((i) => i.code).join(',')}`,
  );

  console.log('');
  console.log(`验收结果：${checks.length - failed}/${checks.length} 通过`);
  if (failed > 0) process.exitCode = 1;
}

main().catch((error) => {
  console.error(`证据复核验收脚本异常：${error.stack ?? error.message}`);
  process.exitCode = 1;
});
