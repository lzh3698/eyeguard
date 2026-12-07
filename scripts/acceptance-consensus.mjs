import { spawnSync } from 'node:child_process';
import { access, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const cli = path.join(root, 'dist', 'cli', 'index.js');
const tempDir = path.join(root, '.tmp', 'acceptance-consensus');
const runsDir = path.join(tempDir, '.eyeguard', 'runs');
const { evaluateConsensus } = await import(pathToFileURL(path.join(root, 'dist', 'consensus', 'engine.js')).href);

const checks = [];
let failed = 0;

function record(name, ok, detail = '') {
  checks.push({ name, ok, detail });
  if (!ok) failed += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
}

function runCli(args, timeout = 240000) {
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
  const proc = runCli(['run', project, '--config', config], timeout);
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

function check(id, status, extra = {}) {
  return {
    id,
    source: extra.source ?? 'check',
    type: extra.type ?? 'deterministic',
    kind: extra.kind ?? 'expr',
    description: extra.description ?? `检查 ${id}`,
    status,
    ...(extra.detail ? { detail: extra.detail } : {}),
  };
}

function critic(status, overrides = {}) {
  return {
    enabled: true,
    status,
    providers: ['p1', 'p2'],
    outputs: [],
    ruleIssues: [],
    issues: [],
    conflict: false,
    summary: '测试',
    tokens: 0,
    ...overrides,
  };
}

function scene(name, checksList, criticResult) {
  return {
    name,
    verdict: 'pass',
    reasons: [],
    startedAt: new Date(0).toISOString(),
    durationMs: 1,
    actions: [],
    checks: checksList,
    capture: { consoleErrors: [], pageErrors: [], networkFailures: [], warnings: [] },
    diff: { status: 'not_applicable', threshold: 0.001 },
    baseline: { status: 'not_applicable' },
    screenshots: [],
    ...(criticResult ? { critic: criticResult } : {}),
  };
}

function config(consensus, allowUnknown = true) {
  return {
    consensus,
    gate: { allowUnknown },
  };
}

function group(id, detectors) {
  return { id, description: `${id} 描述`, detectors };
}

// ---------- 引擎级：禁用与全通过 ----------
{
  const outcome = evaluateConsensus(
    config({ enabled: false, onConflict: 'needs_review', groups: [] }),
    [scene('s', [check('c1', 'pass')])],
    undefined,
  );
  record('禁用时报告为 disabled', outcome.report.enabled === false
    && outcome.report.status === 'disabled'
    && outcome.report.groups.length === 0
    && outcome.report.verdictImpact === 'none'
    && outcome.sceneImpacts.length === 0,
  JSON.stringify({ status: outcome.report.status, impact: outcome.report.verdictImpact }));
}

{
  const s = scene('s', [check('c1', 'pass')], critic('evaluated', {
    layoutScore: 4,
    aestheticScore: 4,
  }));
  const outcome = evaluateConsensus(
    config({ enabled: true, onConflict: 'needs_review', groups: [group('g1', [
      { scene: 's', check: 'c1' },
      { scene: 's', critic: true },
    ])] }),
    [s],
    undefined,
  );
  const g = outcome.report.groups[0];
  record('全通过：分组 pass 且无门禁影响', g.status === 'pass'
    && g.verdictImpact === 'none'
    && outcome.report.verdictImpact === 'none'
    && g.detectors.every((item) => item.status === 'pass'),
  JSON.stringify(g.detectors.map((item) => `${item.ref}=${item.status}`)));
}

// ---------- 引擎级：冲突与多数表决不放行 ----------
{
  const s = scene('s', [check('c1', 'pass'), check('c2', 'pass')], critic('evaluated', {
    issues: [{ type: 'overlap', severity: 'medium', description: '按钮重叠' }],
    layoutScore: 4,
    aestheticScore: 4,
  }));
  const outcome = evaluateConsensus(
    config({ enabled: true, onConflict: 'needs_review', groups: [group('mixed', [
      { scene: 's', check: 'c1' },
      { scene: 's', check: 'c2' },
      { scene: 's', critic: true },
    ])] }),
    [s],
    undefined,
  );
  const g = outcome.report.groups[0];
  record('2 通过 1 失败：判为冲突而非多数通过', g.status === 'conflict'
    && outcome.report.conflicts === 1
    && outcome.report.verdictImpact === 'needs_review',
  JSON.stringify({ status: g.status, impact: g.verdictImpact }));
  record('冲突按场景升级并写入原因', outcome.sceneImpacts.length === 1
    && outcome.sceneImpacts[0].scene === 's'
    && outcome.sceneImpacts[0].verdict === 'needs_review'
    && outcome.sceneImpacts[0].reason.includes('多检测器共识冲突'),
  JSON.stringify(outcome.sceneImpacts));
}

{
  const s = scene('s', [check('c1', 'pass')]);
  const outcome = evaluateConsensus(
    config({ enabled: true, onConflict: 'blocked', groups: [group('g', [
      { scene: 's', check: 'c1' },
      { scene: 's', check: 'c404' },
    ])] }),
    [s],
    undefined,
  );
  record('缺失检测器：冲突策略无关，证据不完整不放行', outcome.report.groups[0].status === 'unknown'
    && outcome.report.incomplete === 1
    && outcome.report.verdictImpact === 'needs_review'
    && outcome.report.groups[0].detectors[1].status === 'absent',
  JSON.stringify(outcome.report.groups[0]));
}

{
  const s = scene('s', [check('c1', 'pass')]);
  const outcome = evaluateConsensus(
    config({ enabled: true, onConflict: 'needs_review', groups: [group('g', [
      { scene: 's', check: 'c1' },
      { scene: 's', check: 'c404' },
    ])] }, false),
    [s],
    undefined,
  );
  record('证据不完整 + allow_unknown=false → blocked', outcome.report.verdictImpact === 'blocked'
    && outcome.sceneImpacts[0].verdict === 'blocked',
  JSON.stringify(outcome.report.verdictImpact));
}

{
  const s = scene('s', [check('c1', 'fail'), check('c2', 'fail')]);
  const outcome = evaluateConsensus(
    config({ enabled: true, onConflict: 'needs_review', groups: [group('g', [
      { scene: 's', check: 'c1' },
      { scene: 's', check: 'c2' },
    ])] }),
    [s],
    undefined,
  );
  record('全员失败：判为 fail 并升级需复核', outcome.report.groups[0].status === 'fail'
    && outcome.report.failed === 1
    && outcome.report.verdictImpact === 'needs_review'
    && outcome.report.reasons[0].includes('多检测器共识失败'),
  JSON.stringify(outcome.report.groups[0].status));
}

{
  const s = scene('s', [check('c1', 'unknown'), check('c2', 'manual')]);
  const outcome = evaluateConsensus(
    config({ enabled: true, onConflict: 'needs_review', groups: [group('g', [
      { scene: 's', check: 'c1' },
      { scene: 's', check: 'c2' },
    ])] }),
    [s],
    undefined,
  );
  record('unknown / manual 均视为证据不完整', outcome.report.groups[0].status === 'unknown'
    && outcome.report.groups[0].detectors[0].status === 'unknown'
    && outcome.report.groups[0].detectors[1].status === 'unknown',
  JSON.stringify(outcome.report.groups[0].detectors.map((item) => item.status)));
}

// ---------- 引擎级：Critic 与安全检测器 ----------
{
  const s = scene('s', [check('c1', 'pass')], critic('all_failed', { reason: '模型全部失败' }));
  const outcome = evaluateConsensus(
    config({ enabled: true, onConflict: 'needs_review', groups: [group('g', [
      { scene: 's', check: 'c1' },
      { scene: 's', critic: true },
    ])] }),
    [s],
    undefined,
  );
  record('Critic 未完成 → 证据不完整', outcome.report.groups[0].status === 'unknown'
    && outcome.report.groups[0].detectors[1].status === 'unknown',
  JSON.stringify(outcome.report.groups[0].detectors[1]));
}

{
  const s = scene('s', [check('c1', 'pass')]);
  const security = {
    status: 'checked',
    findings: [{
      id: 'f1',
      scanner: 'secrets',
      ruleId: 'secrets.aws-key',
      title: '硬编码密钥',
      description: '发现密钥',
      severity: 'high',
      confidence: 0.9,
      status: 'open',
      fingerprint: 'fp-1',
    }],
    summary: { scannerErrors: 0 },
  };
  const openOutcome = evaluateConsensus(
    config({ enabled: true, onConflict: 'needs_review', groups: [group('g', [
      { scene: 's', check: 'c1' },
      { security: 'secrets.aws-key' },
    ])] }),
    [s],
    security,
  );
  record('安全发现开放 → 冲突（检查通过但安全命中）', openOutcome.report.groups[0].status === 'conflict'
    && openOutcome.report.groups[0].detectors[1].status === 'fail',
  JSON.stringify(openOutcome.report.groups[0].detectors[1]));

  security.findings[0].status = 'false_positive';
  const acceptedOutcome = evaluateConsensus(
    config({ enabled: true, onConflict: 'needs_review', groups: [group('g', [
      { scene: 's', check: 'c1' },
      { security: 'fp-1' },
    ])] }),
    [s],
    security,
  );
  record('已标记误报的发现按 pass 计', acceptedOutcome.report.groups[0].status === 'pass'
    && acceptedOutcome.report.groups[0].detectors[1].status === 'pass',
  JSON.stringify(acceptedOutcome.report.groups[0].detectors[1]));

  const disabledOutcome = evaluateConsensus(
    config({ enabled: true, onConflict: 'needs_review', groups: [group('g', [
      { scene: 's', check: 'c1' },
      { security: 'secrets.aws-key' },
    ])] }),
    [s],
    undefined,
  );
  record('安全未启用 → 证据不完整', disabledOutcome.report.groups[0].status === 'unknown'
    && disabledOutcome.report.groups[0].detectors[1].status === 'absent',
  JSON.stringify(disabledOutcome.report.groups[0].detectors[1]));
}

// ---------- 配置校验（不启动服务） ----------
async function expectConfigError(name, yaml, needle) {
  const file = await writeConfig(name, yaml);
  const proc = runCli(['run', 'consensus-bad', '--config', file], 60000);
  const output = `${proc.stdout ?? ''}\n${proc.stderr ?? ''}`;
  record(`配置拒绝：${name}`, proc.status !== 0 && output.includes(needle), tail(output, 300));
}

const baseApi = `project: consensus-bad
type: api
api:
  base_url: http://127.0.0.1:5204
scenes:
  - name: catalog
    actions:
      - request:
          name: health
          url: /health
    checks:
      - type: protocol
        expr: "status === 200"
        description: "健康检查"
`;

await expectConfigError('empty-groups.yaml', `${baseApi}consensus:
  enabled: true
  groups: []
`, 'consensus.groups 必须是非空数组');

await expectConfigError('one-detector.yaml', `${baseApi}consensus:
  enabled: true
  groups:
    - id: g1
      detectors:
        - scene: catalog
          check: c1
`, 'detectors 必须是 2~8 个检测器');

await expectConfigError('duplicate-id.yaml', `${baseApi}consensus:
  enabled: true
  groups:
    - id: g1
      detectors:
        - scene: catalog
          check: c1
        - scene: catalog
          check: c2
    - id: g1
      detectors:
        - scene: catalog
          check: c1
        - scene: catalog
          check: c2
`, '分组 id 重复');

await expectConfigError('unknown-scene.yaml', `${baseApi}consensus:
  enabled: true
  groups:
    - id: g1
      detectors:
        - scene: missing
          check: c1
        - scene: catalog
          check: c1
`, '不存在的场景');

await expectConfigError('multi-selector.yaml', `${baseApi}consensus:
  enabled: true
  groups:
    - id: g1
      detectors:
        - scene: catalog
          check: c1
          critic: true
        - scene: catalog
          check: c1
`, '必须且只能声明');

await expectConfigError('security-with-scene.yaml', `${baseApi}consensus:
  enabled: true
  groups:
    - id: g1
      detectors:
        - scene: catalog
          security: rule-1
        - scene: catalog
          check: c1
`, 'security 检测器不接受 scene');

await expectConfigError('critic-false.yaml', `${baseApi}consensus:
  enabled: true
  groups:
    - id: g1
      detectors:
        - scene: catalog
          critic: false
        - scene: catalog
          check: c1
`, 'critic 只能为 true');

await expectConfigError('bad-on-conflict.yaml', `${baseApi}consensus:
  enabled: true
  on_conflict: ignore
  groups:
    - id: g1
      detectors:
        - scene: catalog
          check: c1
        - scene: catalog
          check: c2
`, 'on_conflict 只支持');

await expectConfigError('bad-on-conflict-disabled.yaml', `${baseApi}consensus:
  enabled: false
  on_conflict: ignore
`, 'on_conflict 只支持');

// ---------- 端到端：证据不完整 → needs_review / blocked ----------
const e2eHead = `project: %PROJECT%
type: api
api:
  base_url: http://127.0.0.1:5204
  timeout_ms: 10000
start_command: node ../../examples/api-demo/server.mjs
ready_wait_ms: 15000
gate:
  allow_unknown: %ALLOW_UNKNOWN%
  require_all_checks_compiled: true
  coverage: {}
consensus:
  enabled: true
  groups:
    - id: catalog-health
      description: 健康检查双检测器
      detectors:
        - scene: catalog
          check: c1
        - scene: catalog
          check: c99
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

{
  const file = await writeConfig('e2e-review.yaml', e2eHead
    .replace('%PROJECT%', 'consensus-e2e')
    .replace('%ALLOW_UNKNOWN%', 'true'));
  const run = await runConfig('consensus-e2e', file);
  record('E2E 退出码 1（需复核不是执行失败）', run.proc.status === 1, String(run.proc.status));
  const result = run.result;
  if (result) {
    record('E2E 总结论 needs_review', result.verdict === 'needs_review', String(result.verdict));
    record('E2E 共识报告计数', result.consensus?.enabled === true
      && result.consensus.groups.length === 1
      && result.consensus.incomplete === 1
      && result.consensus.conflicts === 0
      && result.consensus.verdictImpact === 'needs_review', JSON.stringify(result.consensus));
    const catalog = result.scenes?.find((item) => item.name === 'catalog');
    record('E2E 场景升级并带共识原因', catalog?.verdict === 'needs_review'
      && (catalog?.reasons ?? []).some((reason) => reason.includes('多检测器共识证据不完整')),
    JSON.stringify(catalog?.reasons));
    const consensusJson = await exists(path.join(run.runDir, 'consensus.json'))
      ? await readJson(path.join(run.runDir, 'consensus.json'))
      : null;
    record('E2E consensus.json 落盘且字段一致', consensusJson?.schema === 'eyeguard.consensus/1'
      && consensusJson.groups[0].detectors[1].status === 'absent'
      && consensusJson.groups[0].verdictImpact === 'needs_review',
    JSON.stringify(consensusJson?.groups?.[0]));
    const report = await readFile(path.join(run.runDir, 'report.md'), 'utf8');
    record('E2E Markdown 含共识章节与原因', report.includes('## 多检测器共识')
      && report.includes('多检测器共识证据不完整')
      && report.includes('consensus.json'));
    const html = await readFile(path.join(run.runDir, 'report.html'), 'utf8');
    record('E2E HTML 含共识章节与产物链接', html.includes('多检测器共识')
      && html.includes('consensus.json')
      && html.includes('证据不完整'));
    record('E2E 复核归因命中 consensus-incomplete', (result.review?.clusters ?? [])
      .some((cluster) => cluster.code === 'consensus-incomplete'),
    JSON.stringify((result.review?.clusters ?? []).map((cluster) => cluster.code)));
    const output = run.output;
    record('E2E 控制台摘要含共识行', output.includes('共识：1 组')
      && output.includes('证据不完整 1'), tail(output, 300));
  }
}

{
  const file = await writeConfig('e2e-blocked.yaml', e2eHead
    .replace('%PROJECT%', 'consensus-e2e-blocked')
    .replace('%ALLOW_UNKNOWN%', 'false'));
  const run = await runConfig('consensus-e2e-blocked', file);
  record('E2E blocked 退出码 2', run.proc.status === 2, String(run.proc.status));
  const result = run.result;
  if (result) {
    record('E2E allow_unknown=false → blocked', result.verdict === 'blocked'
      && result.consensus?.verdictImpact === 'blocked',
    JSON.stringify({ verdict: result.verdict, impact: result.consensus?.verdictImpact }));
  }
}

// ---------- 端到端：冲突不被多数表决放行 ----------
const conflictYaml = `project: consensus-conflict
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
consensus:
  enabled: true
  on_conflict: needs_review
  groups:
    - id: mixed
      description: 两个通过一个失败
      detectors:
        - scene: catalog
          check: c1
        - scene: catalog
          check: c2
        - scene: catalog
          check: c3
    - id: unanimous-fail
      detectors:
        - scene: catalog
          check: c2
        - scene: catalog
          check: c3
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
      - type: deterministic
        expr: "false"
        description: "故意失败 1"
      - type: deterministic
        expr: "false"
        description: "故意失败 2"
`;

{
  const file = await writeConfig('e2e-conflict.yaml', conflictYaml);
  const run = await runConfig('consensus-conflict', file);
  record('E2E 冲突运行退出码 2（阻断）', run.proc.status === 2, String(run.proc.status));
  const result = run.result;
  if (result) {
    record('E2E 冲突计数与失败计数', result.consensus?.conflicts === 1
      && result.consensus?.failed === 1
      && result.consensus?.passed === 0, JSON.stringify({
      conflicts: result.consensus?.conflicts,
      failed: result.consensus?.failed,
      passed: result.consensus?.passed,
    }));
    record('E2E 冲突不放行（结论 blocked）', result.verdict === 'blocked', String(result.verdict));
    record('E2E 摘要计数同步', result.summary.consensusGroups === 2
      && result.summary.consensusConflicts === 1
      && result.summary.consensusIncomplete === 0, JSON.stringify({
      groups: result.summary.consensusGroups,
      conflicts: result.summary.consensusConflicts,
    }));
  }
}

// ---------- 汇总 ----------
const assertions = checks.length;
console.log('');
console.log(`acceptance-consensus: ${checks.length - failed}/${checks.length} 通过（${assertions} 断言）`);
if (failed > 0) {
  process.exitCode = 1;
}
