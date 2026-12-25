import { spawn, spawnSync } from 'node:child_process';
import { access, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cli = path.join(root, 'dist', 'cli', 'index.js');
const tempDir = path.join(root, '.tmp', 'acceptance-review-coverage');
const runsDir = path.join(tempDir, '.eyeguard', 'runs');
const serverPath = path.join(tempDir, 'server.mjs');
const portFile = path.join(tempDir, 'port.txt');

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

function runCli(args, timeout = 120000) {
  return spawnSync(process.execPath, [cli, ...args], {
    cwd: root,
    encoding: 'utf8',
    timeout,
    windowsHide: true,
  });
}

function output(proc) {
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

async function newestRun() {
  const { readdir, stat } = await import('node:fs/promises');
  for (let round = 0; round < 50; round += 1) {
    if (!(await exists(runsDir))) {
      await sleep(100);
      continue;
    }
    const entries = await readdir(runsDir, { withFileTypes: true });
    const candidates = [];
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name === 'baselines') continue;
      const runDir = path.join(runsDir, entry.name);
      const resultPath = path.join(runDir, 'result.json');
      if (!(await exists(resultPath))) continue;
      const info = await stat(resultPath);
      candidates.push({ runDir, mtimeMs: info.mtimeMs });
    }
    if (candidates.length > 0) {
      candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
      const { runDir } = candidates[0];
      return { runDir, result: await readJson(path.join(runDir, 'result.json')) };
    }
    await sleep(100);
  }
  throw new Error('未找到新的运行目录');
}

function configYaml(port, options) {
  return `project: review-coverage-acceptance
type: api
api:
  base_url: http://127.0.0.1:${port}
gate:
  allow_unknown: false
  require_all_checks_compiled: true
  coverage: {}
review_coverage:
  enabled: ${options.enabled ?? true}
  on_gap: ${options.onGap ?? 'blocked'}
  template: ${options.template ?? true}
  requirements:
${options.requirements ?? '    []'}
scenes:
  - name: health
    actions:
      - request:
          name: health
          url: /health
    checks:
      - type: protocol
        expr: "request('health').status === 200"
        description: "健康检查 200"
${options.extraChecks ?? ''}`;
}

async function main() {
  await rm(tempDir, { recursive: true, force: true });
  await mkdir(tempDir, { recursive: true });
  await writeFile(serverPath, [
    "import { createServer } from 'node:http';",
    "import { writeFileSync } from 'node:fs';",
    'const server = createServer((request, response) => {',
    '  if (request.url === "/health") {',
    '    response.writeHead(200, { "content-type": "application/json" });',
    '    response.end(JSON.stringify({ ok: true }));',
    '    return;',
    '  }',
    '  response.writeHead(404); response.end();',
    '});',
    'server.listen(0, "127.0.0.1", () => writeFileSync(process.argv[2], String(server.address().port)));',
  ].join('\n'), 'utf8');
  const server = spawn(process.execPath, [serverPath, portFile], { stdio: 'ignore', windowsHide: true });
  try {
    for (let i = 0; i < 100; i += 1) {
      if (await exists(portFile)) break;
      await sleep(100);
    }
    const port = (await readFile(portFile, 'utf8')).trim();
    if (!port) throw new Error('临时 API 服务未写出端口');

    const templateChecks = `      - type: deterministic
        expr: "body.ok === true"
        description: "响应体 ok 为 true"
      - type: metric
        expr: "latencyMs < 1000"
        description: "健康检查延迟低于 1 秒"
`;
    const templateConfig = path.join(tempDir, 'template.yaml');
    await writeFile(templateConfig, configYaml(port, { extraChecks: templateChecks }), 'utf8');
    const templateRun = runCli(['run', 'review-coverage-acceptance', '--config', templateConfig]);
    const templateResult = await newestRun();
    record(
      '内置 API 模板：协议/行为/性能均匹配时通过',
      templateRun.status === 0
        && templateResult.result.verdict === 'pass'
        && templateResult.result.reviewCoverage?.covered === 3
        && templateResult.result.reviewCoverage?.uncovered === 0
        && templateResult.result.reviewCoverage?.items.map((item) => item.id).join(',') === 'TPL-API-CONTRACT,TPL-API-BEHAVIOR,TPL-API-PERFORMANCE'
        && templateResult.result.reviewCoverage?.notes.some((note) => note.includes('已叠加内置审查清单模板：api'))
        && templateResult.result.reviewCompleteness?.schema === 'eyeguard.review-completeness/1'
        && templateResult.result.reviewCompleteness?.passed === true
        && templateResult.result.reviewCompleteness?.gaps.length === 0,
      `exit=${templateRun.status}, verdict=${templateResult.result.verdict}, covered=${templateResult.result.reviewCoverage?.covered}`,
    );
    const templateJsonPath = path.join(templateResult.runDir, 'review-coverage.json');
    const templateJson = (await exists(templateJsonPath)) ? await readJson(templateJsonPath) : {};
    const completenessJsonPath = path.join(templateResult.runDir, 'review-completeness.json');
    const completenessJson = (await exists(completenessJsonPath)) ? await readJson(completenessJsonPath) : {};
    const templateMd = await readFile(path.join(templateResult.runDir, 'report.md'), 'utf8');
    const templateHtml = await readFile(path.join(templateResult.runDir, 'report.html'), 'utf8');
    record(
      '审查覆盖产物 review-coverage.json / review-completeness.json 与 Markdown/HTML 报告可审计',
      templateJson.schema === 'eyeguard.review-coverage/1'
        && templateJson.covered === 3
        && completenessJson.schema === 'eyeguard.review-completeness/1'
        && completenessJson.passed === true
        && templateMd.includes('## 审查覆盖矩阵')
        && templateMd.includes('## 审查完备性门禁')
        && templateMd.includes('TPL-API-CONTRACT')
        && templateHtml.includes('审查覆盖矩阵')
        && templateHtml.includes('审查完备性门禁')
        && templateHtml.includes('TPL-API-CONTRACT'),
    );

    const gapConfig = path.join(tempDir, 'gap.yaml');
    await writeFile(gapConfig, configYaml(port, {}), 'utf8');
    const gapRun = runCli(['run', 'review-coverage-acceptance', '--config', gapConfig]);
    const gapResult = await newestRun();
    record(
      '内置 API 模板：缺失行为/性能证据时阻断并列出缺口',
      gapRun.status === 2
        && gapResult.result.verdict === 'blocked'
        && gapResult.result.reviewCoverage?.passed === false
        && gapResult.result.reviewCoverage?.uncovered === 2
        && gapResult.result.reviewCoverage?.missing.join(',') === 'TPL-API-BEHAVIOR,TPL-API-PERFORMANCE'
        && gapResult.result.reviewCompleteness?.passed === false
        && gapResult.result.reasons.some((reason) => reason.includes('审查覆盖矩阵未通过'))
        && gapResult.result.reasons.some((reason) => reason.includes('审查完备性门禁未通过')),
      `exit=${gapRun.status}, verdict=${gapResult.result.verdict}, missing=${gapResult.result.reviewCoverage?.missing?.join(',')}`,
    );

    const overrideConfig = path.join(tempDir, 'override.yaml');
    await writeFile(overrideConfig, configYaml(port, {
      requirements: `    - id: TPL-API-BEHAVIOR
      description: 本项目行为检查不适用
      not_applicable: true
      not_applicable_reason: "仅提供健康检查接口，无业务行为可验证"
    - id: TPL-API-PERFORMANCE
      description: 本项目性能检查不适用
      not_applicable: true
      not_applicable_reason: "无性能 SLA"
    - id: REQ-HEALTH-CUSTOM
      description: 健康检查返回 200
      category: functional
      source: "PRD#HEALTH"
      scenes: [health]
      check_types: [protocol]
      checks: ["健康检查 200"]`,
    }), 'utf8');
    const overrideRun = runCli(['run', 'review-coverage-acceptance', '--config', overrideConfig]);
    const overrideResult = await newestRun();
    record(
      '内置模板可按 id 覆盖为不适用并追加自定义审查项',
      overrideRun.status === 0
        && overrideResult.result.verdict === 'pass'
        && overrideResult.result.reviewCoverage?.total === 4
        && overrideResult.result.reviewCoverage?.covered === 2
        && overrideResult.result.reviewCoverage?.notApplicable === 2
        && overrideResult.result.reviewCoverage?.coverageRate === 100
        && overrideResult.result.reviewCoverage?.items.find((item) => item.id === 'REQ-HEALTH-CUSTOM')?.source === 'PRD#HEALTH'
        && overrideResult.result.reviewCoverage?.items.find((item) => item.id === 'REQ-HEALTH-CUSTOM')?.evidence?.[0]?.description === '健康检查 200',
      `exit=${overrideRun.status}, verdict=${overrideResult.result.verdict}, items=${overrideResult.result.reviewCoverage?.items?.map((item) => `${item.id}:${item.status}`).join(',')}`,
    );

    await writeFile(path.join(tempDir, 'login.feature'), `@manual
Feature: 登录
  Scenario: 品牌文案人工确认
    Given 已打开首页
`, 'utf8');
    const importConfig = path.join(tempDir, 'import.yaml');
    await writeFile(importConfig, `project: review-coverage-import-acceptance
type: api
api:
  base_url: http://127.0.0.1:${port}
review_coverage:
  enabled: true
  template: false
  sources:
    - format: gherkin
      path: login.feature
  requirements: []
scenes:
  - name: health
    actions:
      - request:
          name: health
          url: /health
    checks:
      - type: protocol
        expr: "request('health').status === 200"
        description: "健康检查 200"
`, 'utf8');
    const importRun = runCli(['run', 'review-coverage-import-acceptance', '--config', importConfig]);
    const importResult = await newestRun();
    record(
      '需求来源导入：Gherkin @manual 场景生成人工项并可按来源追溯',
      importRun.status === 0
        && importResult.result.verdict === 'pass'
        && importResult.result.reviewCoverage?.total === 1
        && importResult.result.reviewCoverage?.notApplicable === 1
        && importResult.result.reviewCoverage?.items?.[0]?.id === 'GHERKIN-登录-品牌文案人工确认'
        && importResult.result.reviewCoverage?.items?.[0]?.source === 'login.feature#L3'
        && importResult.result.reviewCoverage?.items?.[0]?.status === 'not_applicable',
      `exit=${importRun.status}, verdict=${importResult.result.verdict}, items=${importResult.result.reviewCoverage?.items?.map((item) => `${item.id}:${item.status}:${item.source ?? '-'}`).join(',')}`,
    );

    const impactConfig = path.join(tempDir, 'impact.yaml');
    await writeFile(impactConfig, `project: review-coverage-impact
type: api
api:
  base_url: http://127.0.0.1:${port}
review_coverage:
  enabled: true
  template: false
  requirements:
    - id: REQ-API
      description: API 用户接口
      category: functional
      paths: ["src/api/**"]
      scenes: [health]
      check_types: [protocol]
      checks: ["健康检查 200"]
scenes:
  - name: health
    actions: []
    checks: []
    templates:
      - kind: contract
        spec: contracts/health.yaml
`, 'utf8');
    const changedMatched = path.join(tempDir, 'changed-matched.txt');
    await writeFile(changedMatched, 'src/api/users.ts\n', 'utf8');
    const impactOkRun = runCli(['impact', '--config', impactConfig, '--files', changedMatched, '--json']);
    let impactOk = {};
    try { impactOk = JSON.parse(impactOkRun.stdout); } catch { impactOk = {}; }
    record(
      '变更影响：命中 paths 推导必须重跑场景/检查项并退出 0',
      impactOkRun.status === 0
        && impactOk.schema === 'eyeguard.change-impact/1'
        && impactOk.passed === true
        && impactOk.items?.[0]?.status === 'impacted'
        && impactOk.requiredScenes?.join(',') === 'health'
        && impactOk.requiredCheckTypes?.join(',') === 'protocol',
      `exit=${impactOkRun.status}, verdict=${impactOk.verdictImpact}, scenes=${impactOk.requiredScenes?.join(',')}`,
    );
    await mkdir(path.join(tempDir, 'src/api'), { recursive: true });
    await mkdir(path.join(tempDir, 'src/core'), { recursive: true });
    await writeFile(path.join(tempDir, 'src/api/entry.ts'), "import { util } from '../core/util.js';\nexport const entry = util;\n", 'utf8');
    await writeFile(path.join(tempDir, 'src/core/util.ts'), 'export const util = 1;\n', 'utf8');
    const changedDependency = path.join(tempDir, 'changed-dependency.txt');
    await writeFile(changedDependency, 'src/core/util.ts\n', 'utf8');
    const impactDepRun = runCli(['impact', '--config', impactConfig, '--files', changedDependency, '--json']);
    let impactDep = {};
    try { impactDep = JSON.parse(impactDepRun.stdout); } catch { impactDep = {}; }
    const impactNoFollowRun = runCli(['impact', '--config', impactConfig, '--files', changedDependency, '--no-follow-imports', '--json']);
    let impactNoFollow = {};
    try { impactNoFollow = JSON.parse(impactNoFollowRun.stdout); } catch { impactNoFollow = {}; }
    record(
      '变更影响：底层文件通过相对 import 闭包命中 paths，--no-follow-imports 可关闭',
      impactDepRun.status === 0
        && impactDep.passed === true
        && impactDep.items?.[0]?.requirementId === 'REQ-API'
        && impactDep.items?.[0]?.matchedFiles?.join(',') === 'src/core/util.ts'
        && impactDep.items?.[0]?.viaDependencies?.join(',') === 'src/core/util.ts'
        && impactNoFollowRun.status === 2
        && impactNoFollow.verdictImpact === 'blocked'
        && impactNoFollow.uncoveredFiles?.join(',') === 'src/core/util.ts',
      `exit=${impactDepRun.status}/${impactNoFollowRun.status}, matched=${impactDep.items?.[0]?.viaDependencies?.join(',')}, noFollow=${impactNoFollow.verdictImpact}`,
    );
    const changedUnmapped = path.join(tempDir, 'changed-unmapped.txt');
    await writeFile(changedUnmapped, 'README.md\n', 'utf8');
    const impactBadRun = runCli(['impact', '--config', impactConfig, '--files', changedUnmapped, '--json']);
    let impactBad = {};
    try { impactBad = JSON.parse(impactBadRun.stdout); } catch { impactBad = {}; }
    record(
      '变更影响：未映射文件按缺口阻断并退出 2',
      impactBadRun.status === 2
        && impactBad.passed === false
        && impactBad.verdictImpact === 'blocked'
        && impactBad.uncoveredFiles?.join(',') === 'README.md',
      `exit=${impactBadRun.status}, verdict=${impactBad.verdictImpact}, uncovered=${impactBad.uncoveredFiles?.join(',')}`,
    );
    const changedContract = path.join(tempDir, 'changed-contract.txt');
    await writeFile(changedContract, 'contracts/health.yaml\n', 'utf8');
    const impactContractRun = runCli(['impact', '--config', impactConfig, '--files', changedContract, '--json']);
    let impactContract = {};
    try { impactContract = JSON.parse(impactContractRun.stdout); } catch { impactContract = {}; }
    record(
      '变更影响：契约文件变更映射场景并输出需复核',
      impactContractRun.status === 1
        && impactContract.verdictImpact === 'needs_review'
        && impactContract.contracts?.[0]?.path === 'contracts/health.yaml'
        && impactContract.contracts?.[0]?.scenes?.join(',') === 'health'
        && impactContract.uncoveredFiles?.length === 0,
      `exit=${impactContractRun.status}, verdict=${impactContract.verdictImpact}, contracts=${impactContract.contracts?.map((item) => `${item.path}->${item.scenes?.join('、')}`).join(';')}`,
    );

    const impactRunConfig = path.join(tempDir, 'impact-run.yaml');
    await writeFile(impactRunConfig, `project: review-coverage-impact
type: api
api:
  base_url: http://127.0.0.1:${port}
gate:
  allow_unknown: false
  require_all_checks_compiled: true
review_coverage:
  enabled: true
  template: false
  requirements:
    - id: REQ-API
      description: API 用户接口
      category: functional
      paths: ["src/api/**"]
      scenes: [health]
      check_types: [protocol]
      checks: ["健康检查 200"]
scenes:
  - name: health
    actions: []
    checks:
      - type: protocol
        expr: "true"
        description: "健康检查 200"
`, 'utf8');
    const impactRun = runCli(['run', 'review-coverage-impact', '--config', impactRunConfig]);
    const impactRunResult = await newestRun();
    const impactVerifiedRun = runCli([
      'impact', '--config', impactConfig, '--files', changedMatched,
      '--run', impactRunResult.result.runId, '--json',
    ]);
    let impactVerified = {};
    try { impactVerified = JSON.parse(impactVerifiedRun.stdout); } catch { impactVerified = {}; }
    record(
      '变更影响：指定历史运行已覆盖必须重跑项时通过',
      impactRun.status === 0
        && impactVerifiedRun.status === 0
        && impactVerified.runVerification?.schema === 'eyeguard.impact-run/1'
        && impactVerified.runVerification?.passed === true
        && impactVerified.runVerification?.runId === impactRunResult.result.runId
        && impactVerified.runVerification?.missingScenes?.length === 0,
      `runExit=${impactRun.status}, impactExit=${impactVerifiedRun.status}, verify=${impactVerified.runVerification?.passed}`,
    );

    const impactLatestRun = runCli([
      'impact', '--config', impactConfig, '--files', changedMatched,
      '--run', 'latest', '--json',
    ]);
    let impactLatest = {};
    try { impactLatest = JSON.parse(impactLatestRun.stdout); } catch { impactLatest = {}; }
    record(
      '变更影响：--run latest 自动选取当前项目最近运行并核对通过',
      impactLatestRun.status === 0
        && impactLatest.runSelection === 'latest'
        && impactLatest.runVerification?.runId === impactRunResult.result.runId
        && impactLatest.runVerification?.passed === true,
      `latestExit=${impactLatestRun.status}, selection=${impactLatest.runSelection}, runId=${impactLatest.runVerification?.runId}`,
    );

    const completenessPassRun = runCli([
      'completeness', '--config', impactRunConfig, '--run', impactRunResult.result.runId, '--json',
    ]);
    let completenessPass = {};
    try { completenessPass = JSON.parse(completenessPassRun.stdout); } catch { completenessPass = {}; }
    const completenessArtifactExists = await exists(path.join(impactRunResult.runDir, 'review-completeness.json'));
    record(
      '审查完备性门禁：E-001 覆盖与证据完整时通过并落盘 review-completeness.json',
      completenessPassRun.status === 0
        && completenessPass.schema === 'eyeguard.review-completeness/1'
        && completenessPass.passed === true
        && completenessPass.gapKinds?.length === 0
        && impactRunResult.result.reviewCompleteness?.passed === true
        && completenessArtifactExists,
      `exit=${completenessPassRun.status}, pass=${completenessPass.passed}, artifact=${completenessArtifactExists}`,
    );

    const completenessImpactRun = runCli([
      'completeness', '--config', impactRunConfig, '--run', impactRunResult.result.runId,
      '--files', changedMatched, '--json',
    ]);
    let completenessImpact = {};
    try { completenessImpact = JSON.parse(completenessImpactRun.stdout); } catch { completenessImpact = {}; }
    record(
      '审查完备性门禁：汇总 E-003 变更影响与历史运行核对',
      completenessImpactRun.status === 0
        && completenessImpact.passed === true
        && completenessImpact.changeImpact?.evaluated === true
        && completenessImpact.changeImpact?.runVerificationPassed === true,
      `exit=${completenessImpactRun.status}, pass=${completenessImpact.passed}, changeImpact=${JSON.stringify(completenessImpact.changeImpact)}`,
    );

    const missingCheckConfig = path.join(tempDir, 'completeness-missing-check.yaml');
    await writeFile(missingCheckConfig, `project: review-coverage-completeness-missing-check
type: api
api:
  base_url: http://127.0.0.1:${port}
review_coverage:
  enabled: true
  template: false
  requirements:
    - id: REQ-API
      description: API 用户接口
      category: functional
      scenes: [health]
      check_types: [protocol]
      checks: ["健康检查 200"]
scenes:
  - name: health
    actions: []
    checks: []
`, 'utf8');
    const missingCheckRun = runCli(['run', 'review-coverage-completeness-missing-check', '--config', missingCheckConfig]);
    const missingCheckResult = await newestRun();
    record(
      '审查完备性门禁：删除检查项后失败闭合并指出缺口',
      missingCheckRun.status === 2
        && missingCheckResult.result.verdict === 'blocked'
        && missingCheckResult.result.reviewCompleteness?.passed === false
        && missingCheckResult.result.reviewCompleteness?.gapKinds?.includes('requirement_without_checks')
        && missingCheckResult.result.reviewCompleteness?.gaps?.some((gap) => gap.kind === 'requirement_without_checks' && gap.detail.includes('健康检查 200')),
      `exit=${missingCheckRun.status}, verdict=${missingCheckResult.result.verdict}, kinds=${missingCheckResult.result.reviewCompleteness?.gapKinds?.join(',')}`,
    );

    const missingMappingConfig = path.join(tempDir, 'completeness-missing-mapping.yaml');
    await writeFile(missingMappingConfig, `project: review-coverage-completeness-missing-mapping
type: api
api:
  base_url: http://127.0.0.1:${port}
review_coverage:
  enabled: true
  template: false
  requirements:
    - id: REQ-API
      description: API 用户接口
      category: functional
      paths: ["src/api/**"]
scenes:
  - name: health
    actions: []
    checks:
      - type: protocol
        expr: "true"
        description: "健康检查 200"
`, 'utf8');
    const missingMappingRun = runCli(['run', 'review-coverage-completeness-missing-mapping', '--config', missingMappingConfig]);
    const missingMappingResult = await newestRun();
    record(
      '审查完备性门禁：删除需求映射（未绑定选择器）后失败闭合',
      missingMappingRun.status === 2
        && missingMappingResult.result.reviewCompleteness?.passed === false
        && missingMappingResult.result.reviewCompleteness?.gapKinds?.includes('requirement_without_checks')
        && missingMappingResult.result.reviewCompleteness?.gaps?.some((gap) => gap.kind === 'requirement_without_checks' && gap.detail.includes('未绑定任何')),
      `exit=${missingMappingRun.status}, kinds=${missingMappingResult.result.reviewCompleteness?.gapKinds?.join(',')}`,
    );

    const impactResultPath = path.join(impactRunResult.runDir, 'result.json');
    const tamperedResult = JSON.parse(await readFile(impactResultPath, 'utf8'));
    const tamperedCheck = tamperedResult.scenes?.[0]?.checks?.[0];
    if (tamperedCheck) {
      delete tamperedCheck.detail;
      delete tamperedCheck.expr;
    }
    await writeFile(impactResultPath, `${JSON.stringify(tamperedResult, null, 2)}\n`, 'utf8');
    const completenessEvidenceRun = runCli([
      'completeness', '--config', impactRunConfig, '--run', impactRunResult.result.runId, '--json',
    ]);
    let completenessEvidence = {};
    try { completenessEvidence = JSON.parse(completenessEvidenceRun.stdout); } catch { completenessEvidence = {}; }
    record(
      '审查完备性门禁：删除运行结果中的检查证据内容后失败闭合',
      completenessEvidenceRun.status === 2
        && completenessEvidence.passed === false
        && completenessEvidence.gaps?.some((gap) => gap.kind === 'evidence_missing' && gap.detail.includes('缺少证据内容')),
      `exit=${completenessEvidenceRun.status}, gaps=${completenessEvidence.gaps?.map((gap) => gap.detail).join(';')}`,
    );

    await rm(path.join(impactRunResult.runDir, 'review-coverage.json'));
    const completenessMissingArtifactRun = runCli([
      'completeness', '--config', impactRunConfig, '--run', impactRunResult.result.runId, '--json',
    ]);
    let completenessMissingArtifact = {};
    try { completenessMissingArtifact = JSON.parse(completenessMissingArtifactRun.stdout); } catch { completenessMissingArtifact = {}; }
    record(
      '审查完备性门禁：删除证据产物 review-coverage.json 后失败闭合并指出缺口',
      completenessMissingArtifactRun.status === 2
        && completenessMissingArtifact.passed === false
        && completenessMissingArtifact.gaps?.some((gap) => gap.kind === 'evidence_missing' && gap.detail.includes('review-coverage.json')),
      `exit=${completenessMissingArtifactRun.status}, gaps=${completenessMissingArtifact.gaps?.map((gap) => gap.detail).join(';')}`,
    );

    const candidatesConfig = path.join(tempDir, 'candidates.yaml');
    const candidatesYaml = (description) => `project: review-coverage-acceptance-candidates
type: api
api:
  base_url: http://127.0.0.1:${port}
review_coverage:
  enabled: true
  template: false
  on_gap: blocked
  require_spec_approval: true
  candidates:
    - id: CAND-ACCEPT
      description: ${description}
      scenes: [health]
      check_types: [protocol]
      checks: ["健康检查 200"]
      model: acceptance-model
    - id: CAND-REJECT
      description: 引用不存在检查项
      scenes: [health]
      checks: ["不存在的检查"]
scenes:
  - name: health
    actions:
      - request:
          name: health
          url: /health
    checks:
      - type: protocol
        expr: "request('health').status === 200"
        description: "健康检查 200"
`;
    await writeFile(candidatesConfig, candidatesYaml('候选健康检查必须通过'), 'utf8');
    const candidateGateRun = runCli(['run', 'review-coverage-acceptance-candidates', '--config', candidatesConfig]);
    const candidateGateResult = await newestRun();
    const candidateMarkdown = await readFile(path.join(candidateGateResult.runDir, 'report.md'), 'utf8');
    const candidateArtifactExists = await exists(path.join(candidateGateResult.runDir, 'review-coverage.json'));
    record(
      '模型候选确定性校验与未审批自动规格独立门禁',
      candidateGateRun.status === 2
        && candidateGateResult.result.verdict === 'blocked'
        && candidateGateResult.result.spec === undefined
        && candidateGateResult.result.reviewCoverage?.approval?.required === true
        && candidateGateResult.result.reviewCoverage?.approval?.passed === false
        && candidateGateResult.result.reviewCoverage?.approval?.status === 'missing'
        && candidateGateResult.result.reviewCoverage?.candidates?.acceptedCount === 1
        && candidateGateResult.result.reviewCoverage?.candidates?.rejectedCount === 1
        && candidateGateResult.result.reviewCoverage?.items?.some((item) => item.id === 'CAND-ACCEPT' && item.origin === 'candidate' && item.status === 'uncovered' && item.reason?.includes('未经规格审批'))
        && candidateArtifactExists
        && candidateMarkdown.includes('候选校验：通过 1 / 拒绝 1')
        && candidateMarkdown.includes('规格审批：未通过'),
      `exit=${candidateGateRun.status}, verdict=${candidateGateResult.result.verdict}, approval=${candidateGateResult.result.reviewCoverage?.approval?.status}, accepted=${candidateGateResult.result.reviewCoverage?.candidates?.acceptedCount}`,
    );

    const candidateApproveRun = runCli(['spec-approve', '--config', candidatesConfig, '--by', 'tester', '--note', '候选规格审批']);
    const candidateApprovedRun = runCli(['run', 'review-coverage-acceptance-candidates', '--config', candidatesConfig]);
    const candidateApprovedResult = await newestRun();
    record(
      '规格审批通过后自动生成候选项生效',
      candidateApproveRun.status === 0
        && candidateApprovedRun.status === 0
        && candidateApprovedResult.result.verdict === 'pass'
        && candidateApprovedResult.result.reviewCoverage?.passed === true
        && candidateApprovedResult.result.reviewCoverage?.covered === 1
        && candidateApprovedResult.result.reviewCoverage?.uncovered === 0
        && candidateApprovedResult.result.reviewCoverage?.approval?.passed === true
        && candidateApprovedResult.result.reviewCoverage?.approval?.status === 'approved'
        && candidateApprovedResult.result.reviewCoverage?.items?.some((item) => item.id === 'CAND-ACCEPT' && item.status === 'covered'),
      `approve=${candidateApproveRun.status}, exit=${candidateApprovedRun.status}, verdict=${candidateApprovedResult.result.verdict}, approval=${candidateApprovedResult.result.reviewCoverage?.approval?.status}`,
    );

    await writeFile(candidatesConfig, candidatesYaml('候选健康检查必须通过（修订）'), 'utf8');
    const candidateChangedRun = runCli(['run', 'review-coverage-acceptance-candidates', '--config', candidatesConfig]);
    const candidateChangedResult = await newestRun();
    record(
      '候选变更后规格审批失效并重新阻断',
      candidateChangedRun.status === 2
        && candidateChangedResult.result.verdict === 'blocked'
        && candidateChangedResult.result.reviewCoverage?.approval?.passed === false
        && candidateChangedResult.result.reviewCoverage?.approval?.status === 'changed'
        && candidateChangedResult.result.reviewCoverage?.approval?.changedSections?.includes('review_coverage')
        && candidateChangedResult.result.reviewCoverage?.items?.some((item) => item.id === 'CAND-ACCEPT' && item.status === 'uncovered' && item.reason?.includes('尚未生效（changed）')),
      `exit=${candidateChangedRun.status}, approval=${candidateChangedResult.result.reviewCoverage?.approval?.status}, changed=${candidateChangedResult.result.reviewCoverage?.approval?.changedSections?.join(',')}`,
    );

    const invalidConfig = path.join(tempDir, 'invalid.yaml');
    await writeFile(invalidConfig, `project: review-coverage-invalid
type: api
api:
  base_url: http://127.0.0.1:${port}
review_coverage:
  enabled: true
  requirements:
    - id: REQ-BAD
      description: 标记不适用却不写理由
      not_applicable: true
scenes:
  - name: health
    actions: []
    checks: []
`, 'utf8');
    const invalidRun = runCli(['run', 'review-coverage-invalid', '--config', invalidConfig]);
    record(
      '非法 review_coverage 配置失败闭合',
      invalidRun.status !== 0 && output(invalidRun).includes('not_applicable_reason'),
      `exit=${invalidRun.status}`,
    );

    const disabledConfig = path.join(tempDir, 'disabled.yaml');
    await writeFile(disabledConfig, configYaml(port, {
      enabled: false,
      extraChecks: templateChecks,
    }), 'utf8');
    const disabledRun = runCli(['run', 'review-coverage-acceptance', '--config', disabledConfig]);
    const disabledResult = await newestRun();
    record(
      '默认未启用 review_coverage 不影响既有通过路径',
      disabledRun.status === 0
        && disabledResult.result.verdict === 'pass'
        && disabledResult.result.reviewCoverage === undefined
        && disabledResult.result.reviewCompleteness === undefined
        && !(await exists(path.join(disabledResult.runDir, 'review-coverage.json')))
        && !(await exists(path.join(disabledResult.runDir, 'review-completeness.json'))),
      `exit=${disabledRun.status}, verdict=${disabledResult.result.verdict}`,
    );
  } finally {
    server.kill();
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
