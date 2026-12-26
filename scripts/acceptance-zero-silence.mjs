import { spawnSync } from 'node:child_process';
import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const cli = path.join(root, 'dist', 'cli', 'index.js');
const tempDir = path.join(root, '.tmp', 'acceptance-zero-silence');
const checks = [];
let failed = 0;

function record(name, ok, detail = '') {
  checks.push({ name, ok, detail });
  if (!ok) failed += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
}

function runCli(args, cwd = tempDir, timeout = 120000) {
  return spawnSync(process.execPath, [cli, ...args], {
    cwd,
    encoding: 'utf8',
    timeout,
    env: { ...process.env, NO_COLOR: '1' },
  });
}

function tail(text, limit = 400) {
  const value = (text ?? '').trim();
  return value.length <= limit ? value : value.slice(-limit);
}

function parseJson(result) {
  try {
    return JSON.parse(result.stdout);
  } catch {
    return null;
  }
}

function baseResult(overrides = {}) {
  return {
    schemaVersion: 'eyeguard.p2-adapters/11',
    runId: 'run-zero-silence',
    project: 'zero-silence-acceptance',
    type: 'cli',
    createdAt: '2026-12-26T00:00:00.000Z',
    verdict: 'pass',
    verdictLabel: '通过',
    reasons: [],
    scenes: [{
      name: 'home',
      verdict: 'pass',
      reasons: [],
      checks: [{ id: 'home-check', status: 'pass', type: 'deterministic', source: 'check', description: '首页检查' }],
      actions: [],
      capture: {},
      diff: { status: 'no_baseline', threshold: 0.01 },
      baseline: { status: 'candidate' },
      screenshots: [],
    }],
    summary: {
      sceneCount: 1,
      passed: 1,
      needsReview: 0,
      blocked: 0,
      unknown: 0,
      uncompiled: 0,
      manualChecks: 0,
      providerErrors: 0,
      traversalVlmErrors: 0,
    },
    vision: { enabled: false, providerErrors: 0, checks: 0 },
    coverage: {
      passed: true,
      requiredScenes: ['home'],
      requiredCheckTypes: ['deterministic'],
      requiredStates: [],
      missingScenes: [],
      missingCheckTypes: [],
      missingStates: [],
      notes: [],
    },
    risk: { passed: true, exceeded: false, limits: { maxUnknown: 0 }, reasons: [], usage: {} },
    cost: { unpricedCalls: 0 },
    review: { unmatchedHits: 0, unmatchedSamples: [] },
    environment: { node: process.version, platform: process.platform, browser: 'chromium', viewport: [1280, 720] },
    artifacts: {},
    ...overrides,
  };
}

async function writeRun(name, result) {
  const dir = path.join(tempDir, name);
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, 'result.json'), JSON.stringify(result, null, 2), 'utf8');
  return dir;
}

async function caseReport(name, result, extraArgs = []) {
  const dir = await writeRun(name, result);
  const run = runCli(['zero-silence', '--run-dir', dir, '--json', ...extraArgs]);
  return { dir, run, parsed: parseJson(run) };
}

function entryMap(parsed) {
  return new Map((parsed?.entries ?? []).map((entry) => [entry.path, entry]));
}

async function main() {
  await rm(tempDir, { recursive: true, force: true });
  await mkdir(tempDir, { recursive: true });

  const optionalScanner = await caseReport('scanner-optional-info', baseResult({
    security: {
      status: 'checked',
      mode: 'audit',
      sandbox: { mode: 'host', available: true },
      scanners: [
        { id: 'secrets', status: 'pass', required: true, findingCount: 0, durationMs: 1 },
        { id: 'dast', status: 'skipped', required: false, findingCount: 0, durationMs: 0, reason: 'DAST 未启用' },
      ],
      summary: { scannerErrors: 0, requiredMissing: 0 },
      verdictImpact: 'none',
      reasons: [],
    },
  }));
  const optionalMap = entryMap(optionalScanner.parsed);
  record('扫描器可选 disabled/跳过显式可见且不升级 pass', optionalScanner.run.status === 0
    && optionalScanner.parsed?.verdictImpact === 'none'
    && optionalScanner.parsed?.silentPass === false
    && optionalMap.get('security.scanners[dast]')?.category === 'scanner_disabled'
    && optionalMap.get('security.scanners[dast]')?.materiality === 'info',
  `exit=${optionalScanner.run.status} impact=${optionalScanner.parsed?.verdictImpact} entries=${optionalScanner.parsed?.entries?.length}`);

  const requiredScanner = await caseReport('scanner-required-silent-pass', baseResult({
    security: {
      status: 'checked',
      mode: 'enforce',
      sandbox: { mode: 'docker', available: false, reason: '容器不可用' },
      scanners: [
        { id: 'external', status: 'skipped', required: true, findingCount: 0, durationMs: 0, reason: '未配置或未启用外部扫描器' },
      ],
      summary: { scannerErrors: 0, requiredMissing: 1 },
      verdictImpact: 'blocked',
      reasons: ['必需扫描器缺失'],
    },
  }));
  const requiredMap = entryMap(requiredScanner.parsed);
  record('必需扫描器 disabled 升级阻断且无静默 pass', requiredScanner.run.status === 1
    && requiredScanner.parsed?.verdictImpact === 'blocked'
    && requiredScanner.parsed?.silentPass === true
    && requiredMap.get('security.scanners[external]')?.materiality === 'blocked'
    && requiredMap.get('security.summary.requiredMissing')?.materiality === 'blocked'
    && requiredScanner.parsed?.reasons?.some((line) => line.includes('[零静默] security.scanners[external]')),
  `exit=${requiredScanner.run.status} impact=${requiredScanner.parsed?.verdictImpact} blocked=${requiredScanner.parsed?.counts?.blocked}`);
  const requiredText = runCli(['zero-silence', '--run-dir', requiredScanner.dir]);
  record('文本输出展示阻断条目与占位边界', requiredText.status === 1
    && requiredText.stdout.includes('[阻断] security.scanners[external]')
    && requiredText.stdout.includes('零静默视图只汇总运行结果与产物中已记录或可推导的降级'),
  tail(requiredText.stdout));

  const scannerError = await caseReport('scanner-error', baseResult({
    verdict: 'needs_review',
    verdictLabel: '需复核',
    security: {
      status: 'error',
      mode: 'standard',
      sandbox: { mode: 'host', available: true },
      scanners: [
        { id: 'governance', status: 'error', required: false, findingCount: 0, durationMs: 2, reason: '例外治理失败' },
      ],
      summary: { scannerErrors: 1, requiredMissing: 0 },
      verdictImpact: 'needs_review',
      reasons: ['安全审查内部错误：例外治理失败'],
    },
  }));
  const scannerErrorMap = entryMap(scannerError.parsed);
  record('扫描器错误路径逐项可见', scannerError.run.status === 1
    && scannerErrorMap.get('security.status')?.category === 'scanner_error'
    && scannerErrorMap.get('security.status')?.materiality === 'needs_review'
    && scannerErrorMap.get('security.scanners[governance]')?.category === 'scanner_error',
  `entries=${scannerError.parsed?.entries?.length}`);

  const providerFailure = await caseReport('provider-failure', baseResult({
    vision: { enabled: true, providerErrors: 2, checks: 1 },
  }));
  const providerMap = entryMap(providerFailure.parsed);
  record('provider 失败在 pass 结论下触发静默通过升级', providerFailure.run.status === 1
    && providerFailure.parsed?.verdictImpact === 'needs_review'
    && providerFailure.parsed?.silentPass === true
    && providerMap.get('vision.providerErrors')?.category === 'provider_failure'
    && providerMap.get('vision.providerErrors')?.materiality === 'needs_review',
  `impact=${providerFailure.parsed?.verdictImpact} reasons=${requiredText.status}`);

  const modelOutput = await caseReport('model-output-error', baseResult({
    verdict: 'needs_review',
    verdictLabel: '需复核',
    explore: {
      enabled: true,
      status: 'explored',
      plannerErrors: 1,
      chaos: {
        enabled: true,
        status: 'ran',
        hypothesisErrors: 2,
        reason: undefined,
      },
    },
    scenes: [{
      name: 'home',
      verdict: 'needs_review',
      reasons: [],
      checks: [{ id: 'home-check', status: 'pass', type: 'deterministic', source: 'check', description: '首页检查' }],
      temporalVlmAdvisory: {
        status: 'all_failed',
        note: '时序模型全部失败',
        providers: [{ provider: 'local-mock', model: 'm1', status: 'error', error: '返回非法 JSON' }],
      },
      actions: [],
      capture: {},
      diff: { status: 'no_baseline', threshold: 0.01 },
      baseline: { status: 'candidate' },
      screenshots: [],
    }],
  }));
  const modelMap = entryMap(modelOutput.parsed);
  record('模型输出异常/规划异常/混沌假设异常显式可见', modelOutput.run.status === 1
    && modelMap.get('scenes[home].temporalVlmAdvisory')?.category === 'model_output_error'
    && modelMap.get('scenes[home].temporalVlmAdvisory.providers[0]')?.category === 'model_output_error'
    && modelMap.get('explore.plannerErrors')?.category === 'model_output_error'
    && modelMap.get('explore.chaos.hypothesisErrors')?.category === 'model_output_error',
  `entries=${modelOutput.parsed?.entries?.length}`);

  const partial = await caseReport('partial-result', baseResult({
    verdict: 'needs_review',
    verdictLabel: '需复核',
    joint: { extractionFailures: 1, scenarios: [] },
    review: { unmatchedHits: 2, unmatchedSamples: ['原因A', '原因B'] },
  }));
  const partialMap = entryMap(partial.parsed);
  record('部分结果丢弃/未匹配显式可见并按需复核升级', partial.run.status === 1
    && partialMap.get('joint.extractionFailures')?.category === 'partial_result'
    && partialMap.get('joint.extractionFailures')?.materiality === 'needs_review'
    && partialMap.get('review.unmatchedHits')?.category === 'partial_result',
  `entries=${partial.parsed?.entries?.length}`);

  const thresholdStandard = await caseReport('threshold-missing-standard', baseResult({
    coverage: {
      passed: true,
      requiredScenes: [],
      requiredCheckTypes: [],
      requiredStates: [],
      missingScenes: [],
      missingCheckTypes: [],
      missingStates: [],
      notes: [],
    },
    risk: { passed: true, exceeded: false, limits: {}, reasons: [], usage: {} },
    cost: { unpricedCalls: 1 },
  }));
  const thresholdMap = entryMap(thresholdStandard.parsed);
  record('standard 未配置阈值/上限显式可见但仅信息级', thresholdStandard.run.status === 0
    && thresholdStandard.parsed?.verdictImpact === 'none'
    && thresholdStandard.parsed?.silentPass === false
    && thresholdMap.get('coverage.requirements')?.category === 'threshold_missing'
    && thresholdMap.get('coverage.requirements')?.materiality === 'info'
    && thresholdMap.get('risk.limits')?.category === 'threshold_missing'
    && thresholdMap.get('cost.unpricedCalls')?.materiality === 'info',
  `exit=${thresholdStandard.run.status} entries=${thresholdStandard.parsed?.entries?.length}`);

  const projectDir = path.join(tempDir, 'config-project');
  const runId = 'run-release-check';
  await mkdir(path.join(projectDir, '.eyeguard', 'runs', runId), { recursive: true });
  const configPath = path.join(projectDir, 'eyeguard.yaml');
  await writeFile(configPath, `project: zero-silence-acceptance
profile: release
type: cli
cli:
  cwd: .
  timeout_ms: 15000
scenes:
  - name: home
    actions:
      - exec:
          name: node-version
          command: node --version
    checks:
      - type: deterministic
        expr: "execution('node-version').exitCode === 0"
        description: 本地 node 可执行
  - name: skipped-scene
    actions:
      - exec:
          name: node-version
          command: node --version
    checks:
      - type: deterministic
        expr: "execution('node-version').exitCode === 0"
        description: 本地 node 可执行
`, 'utf8');
  const releaseResult = baseResult({
    project: 'zero-silence-acceptance',
    coverage: {
      passed: true,
      requiredScenes: [],
      requiredCheckTypes: [],
      requiredStates: [],
      missingScenes: [],
      missingCheckTypes: [],
      missingStates: [],
      notes: [],
    },
    risk: { passed: true, exceeded: false, limits: {}, reasons: [], usage: {} },
  });
  await writeFile(path.join(projectDir, '.eyeguard', 'runs', runId, 'result.json'), JSON.stringify(releaseResult, null, 2), 'utf8');
  const releaseRun = runCli(['zero-silence', '--config', configPath, '--run', runId, '--json'], projectDir);
  const releaseParsed = parseJson(releaseRun);
  const releaseMap = entryMap(releaseParsed);
  record('release 未配置阈值与跳过场景升级为需复核并声明静默通过风险', releaseRun.status === 1
    && releaseParsed?.verdictImpact === 'needs_review'
    && releaseParsed?.silentPass === true
    && releaseMap.get('config.scenes[skipped-scene]')?.category === 'scene_skipped'
    && releaseMap.get('config.scenes[skipped-scene]')?.materiality === 'needs_review'
    && releaseMap.get('coverage.requirements')?.materiality === 'needs_review'
    && releaseMap.get('risk.limits')?.materiality === 'needs_review',
  `exit=${releaseRun.status} impact=${releaseParsed?.verdictImpact} ${tail(releaseRun.stderr, 160)}`);

  const filteredConfigPath = path.join(projectDir, 'eyeguard-standard.yaml');
  await writeFile(filteredConfigPath, (await readFile(configPath, 'utf8')).replace('profile: release\n', ''), 'utf8');
  const filteredRunId = 'run-filtered-check';
  await mkdir(path.join(projectDir, '.eyeguard', 'runs', filteredRunId), { recursive: true });
  const filteredResult = baseResult({ project: 'zero-silence-acceptance', sceneFilter: 'home' });
  await writeFile(path.join(projectDir, '.eyeguard', 'runs', filteredRunId, 'result.json'), JSON.stringify(filteredResult, null, 2), 'utf8');
  const filteredRun = runCli(['zero-silence', '--config', filteredConfigPath, '--run', filteredRunId, '--json'], projectDir);
  const filteredParsed = parseJson(filteredRun);
  const filteredMap = entryMap(filteredParsed);
  record('显式 --scene 过滤场景仅信息可见且不误报静默跳过', filteredRun.status === 0
    && filteredParsed?.verdictImpact === 'none'
    && filteredParsed?.silentPass === false
    && filteredMap.get('config.scenes[skipped-scene]')?.category === 'scene_skipped'
    && filteredMap.get('config.scenes[skipped-scene]')?.materiality === 'info',
  `exit=${filteredRun.status} impact=${filteredParsed?.verdictImpact} ${tail(filteredRun.stderr, 160)}`);

  const sampling = await caseReport('sampling-insufficient', baseResult({
    verdict: 'needs_review',
    verdictLabel: '需复核',
    scenes: [{
      name: 'home',
      verdict: 'needs_review',
      reasons: [],
      checks: [{ id: 'home-check', status: 'pass', type: 'deterministic', source: 'check', description: '首页检查' }],
      visualTimeline: {
        status: 'unknown',
        summary: '未形成有效结论（采样不足）',
        reason: '采样不足',
        coverage: { incomplete: true, insufficientRuns: 1, partialRuns: 0, note: '采样不足 1 段，覆盖能力最低至 0Hz' },
      },
      probeSeries: { status: 'error', reason: '有效采样不足 2 帧', summary: '' },
      temporal: { status: 'insufficient_frames', reason: '采样帧数不足', summary: '' },
      replayConsistency: { status: 'error', reason: '重放采样不足', summary: '' },
      scriptedCheck: { status: 'error', reason: '脚本采样不足', summary: '' },
      actions: [],
      capture: {},
      diff: { status: 'no_baseline', threshold: 0.01 },
      baseline: { status: 'candidate' },
      screenshots: [],
    }],
  }));
  const samplingMap = entryMap(sampling.parsed);
  record('采样不足路径全部显式可见并升级', sampling.run.status === 1
    && samplingMap.get('scenes[home].visualTimeline.sampling')?.category === 'sampling_insufficient'
    && samplingMap.get('scenes[home].visualTimeline.sampling')?.materiality === 'needs_review'
    && samplingMap.get('scenes[home].probeSeries')?.category === 'sampling_insufficient'
    && samplingMap.get('scenes[home].temporal')?.category === 'sampling_insufficient'
    && samplingMap.get('scenes[home].replayConsistency')?.category === 'sampling_insufficient'
    && samplingMap.get('scenes[home].scriptedCheck')?.category === 'sampling_insufficient',
  `entries=${sampling.parsed?.entries?.length}`);

  const checksAndExceptions = await caseReport('checks-exceptions', baseResult({
    verdict: 'needs_review',
    verdictLabel: '需复核',
    summary: {
      sceneCount: 1,
      passed: 0,
      needsReview: 1,
      blocked: 0,
      unknown: 1,
      uncompiled: 1,
      manualChecks: 1,
      providerErrors: 0,
      traversalVlmErrors: 0,
    },
    reviewExceptions: {
      enabled: true,
      status: 'invalid',
      reason: '例外文件无效',
      ignored: [{ id: 'exc-1', reason: '已过期' }],
    },
    spec: { enabled: true, status: 'expired', reason: '规格审批已过期' },
    consensus: { enabled: true, incomplete: 1, conflicts: 1, reasons: ['共识不完整'] },
    scenes: [{
      name: 'home',
      verdict: 'needs_review',
      reasons: [],
      checks: [
        { id: 'unknown-check', status: 'unknown', type: 'deterministic', source: 'check', description: '未知' },
        { id: 'uncompiled-check', status: 'uncompiled', type: 'deterministic', source: 'check', description: '未编译' },
        { id: 'manual-check', status: 'manual', type: 'vision', source: 'check', description: '人工' },
        { id: 'not-run-check', status: 'not_run', type: 'vision', source: 'check', description: '跳过', detail: '按配置跳过' },
      ],
      actions: [],
      capture: {},
      diff: { status: 'no_baseline', threshold: 0.01 },
      baseline: { status: 'candidate' },
      screenshots: [],
    }],
  }));
  const checksMap = entryMap(checksAndExceptions.parsed);
  record('未知/未编译检查与例外/规格/共识失效可见，人工与跳过为信息', checksAndExceptions.run.status === 1
    && checksMap.get('scenes[home].checks[unknown-check]')?.category === 'unknown_result'
    && checksMap.get('scenes[home].checks[uncompiled-check]')?.category === 'uncompiled_check'
    && checksMap.get('scenes[home].checks[manual-check]')?.materiality === 'info'
    && checksMap.get('scenes[home].checks[not-run-check]')?.materiality === 'info'
    && checksMap.get('reviewExceptions.status')?.category === 'invalid_exception'
    && checksMap.get('reviewExceptions.ignored[0]')?.materiality === 'info'
    && checksMap.get('spec.status')?.category === 'invalid_exception'
    && checksMap.get('consensus.status')?.category === 'gate_degraded',
  `entries=${checksAndExceptions.parsed?.entries?.length}`);

  const healthyDir = await writeRun('healthy', baseResult());
  const outPath = path.join(tempDir, 'healthy-out.json');
  const healthy = runCli(['zero-silence', '--run-dir', healthyDir, '--json', '--out', outPath]);
  const healthyParsed = parseJson(healthy);
  record('健康运行零条目且不触发静默通过，--out 落盘与 stdout 一致', healthy.status === 0
    && healthyParsed?.verdictImpact === 'none'
    && healthyParsed?.silentPass === false
    && healthyParsed?.entries?.length === 0
    && JSON.stringify(JSON.parse(await readFile(outPath, 'utf8'))) === JSON.stringify(healthyParsed),
  `exit=${healthy.status} entries=${healthyParsed?.entries?.length}`);
  const healthyText = runCli(['zero-silence', '--run-dir', healthyDir]);
  record('健康运行文本输出包含边界与零条目说明', healthyText.status === 0
    && healthyText.stdout.includes('静默通过风险：否')
    && healthyText.stdout.includes('未发现已记录的降级/跳过/失败/采样不足/模型异常项'),
  tail(healthyText.stdout));

  const badDir = runCli(['zero-silence', '--run-dir', path.join(tempDir, 'missing-run')]);
  record('缺失运行目录失败闭合退出 2', badDir.status === 2 && /配置错误.*无法读取运行结果/.test(badDir.stderr),
    `exit=${badDir.status} ${tail(badDir.stderr, 160)}`);

  const integrationDir = path.join(tempDir, 'integration');
  await mkdir(integrationDir, { recursive: true });
  await writeFile(path.join(integrationDir, 'eyeguard.yaml'), `project: zero-silence-integration
type: cli
cli:
  cwd: .
  timeout_ms: 15000
scenes:
  - name: smoke
    actions:
      - exec:
          name: node-version
          command: node --version
    checks:
      - type: deterministic
        expr: "execution('node-version').exitCode === 0"
        description: 本地 node 可执行
`, 'utf8');
  const realRun = runCli(['run', 'zero-silence-integration', '--config', 'eyeguard.yaml'], integrationDir);
  const runsDir = path.join(integrationDir, '.eyeguard', 'runs');
  const runEntries = (await readdir(runsDir, { withFileTypes: true }).catch(() => []))
    .filter((entry) => entry.isDirectory())
    .map((entry) => path.join(runsDir, entry.name));
  const realRunDir = runEntries[0] ?? '';
  const artifact = realRunDir ? JSON.parse(await readFile(path.join(realRunDir, 'zero-silence.json'), 'utf8').catch(() => 'null')) : null;
  const realResult = realRunDir ? JSON.parse(await readFile(path.join(realRunDir, 'result.json'), 'utf8').catch(() => 'null')) : null;
  const md = realRunDir ? await readFile(path.join(realRunDir, 'report.md'), 'utf8').catch(() => '') : '';
  const html = realRunDir ? await readFile(path.join(realRunDir, 'report.html'), 'utf8').catch(() => '') : '';
  record('真实运行落盘 zero-silence.json 且报告展示零静默覆盖（信息级不改变 pass）', realRun.status === 0
    && artifact?.schema === 'eyguard.zero-silence/1'
    && artifact?.verdictImpact === 'none'
    && artifact?.silentPass === false
    && (artifact?.entries ?? []).some((entry) => entry.path === 'coverage.requirements' && entry.materiality === 'info')
    && realResult?.verdict === 'pass'
    && md.includes('## 零静默覆盖')
    && html.includes('零静默覆盖'),
  `run_exit=${realRun.status} artifact=${artifact?.schema ?? 'missing'} entries=${artifact?.entries?.length ?? 0} ${tail(realRun.stderr, 160)}`);

  console.log(`\n验收结果：${checks.length - failed}/${checks.length} 通过`);
  if (failed > 0) process.exitCode = 1;
}

await main();
