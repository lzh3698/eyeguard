import { spawnSync } from 'node:child_process';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { resolveToolchain } from '../dist/formal/tlc.js';

const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const cli = path.join(root, 'dist', 'cli', 'index.js');
const setup = path.join(root, 'scripts', 'setup-tla.mjs');
const tempDir = path.join(root, '.tmp', 'acceptance-formal');
const projectDir = path.join(tempDir, 'project');
const configName = 'eyguard.yaml';

const checks = [];
let failed = 0;

function record(name, ok, detail = '') {
  checks.push({ name, ok, detail });
  if (!ok) failed += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
}

function runCli(args, timeout = 180000) {
  return spawnSync(process.execPath, [cli, ...args], {
    cwd: projectDir,
    encoding: 'utf8',
    timeout,
    env: { ...process.env, NO_COLOR: '1' },
  });
}

function output(result) {
  return `${result.stdout ?? ''}${result.stderr ?? ''}`;
}

function tail(text, limit = 600) {
  const value = (text ?? '').trim();
  return value.length <= limit ? value : value.slice(-limit);
}

async function jsonRun(args) {
  const result = runCli([...args, '--json']);
  let parsed = null;
  try {
    parsed = JSON.parse(result.stdout);
  } catch {
    parsed = null;
  }
  return { result, parsed };
}

async function writeFixture() {
  await mkdir(projectDir, { recursive: true });
  await writeFile(path.join(projectDir, configName), `project: acceptance-formal
type: api
api:
  base_url: http://127.0.0.1:9/
  timeout_ms: 1000
gate:
  allow_unknown: false
  require_all_checks_compiled: false
scenes:
  - name: healthy
    actions:
      - request:
          name: ping
          url: /ping
    templates:
      - kind: state_machine
        description: healthy order flow
        state_path: status
        initial: created
        terminal: [delivered]
        transitions:
          - [created, paid]
          - [paid, shipped]
          - [shipped, delivered]
  - name: broken
    actions:
      - request:
          name: ping
          url: /ping
    templates:
      - kind: state_machine
        description: non-terminal sink
        state_path: status
        initial: a
        terminal: [c]
        transitions:
          - [a, b]
          - [a, c]
  - name: branch
    actions:
      - request:
          name: ping
          url: /ping
    templates:
      - kind: state_machine
        description: nondeterministic branch
        state_path: status
        initial: a
        terminal: [b, c]
        transitions:
          - [a, b]
          - [a, c]
  - name: loop
    actions:
      - request:
          name: ping
          url: /ping
    templates:
      - kind: state_machine
        description: livelock without terminal
        state_path: status
        initial: a
        terminal: [c]
        transitions:
          - [a, b]
          - [b, a]
          - [x, c]
  - name: stale
    actions:
      - request:
          name: ping
          url: /ping
    templates:
      - kind: state_machine
        description: unreachable state
        state_path: status
        initial: a
        terminal: [b]
        transitions:
          - [a, b]
          - [x, y]
`, 'utf8');

  await writeFile(path.join(projectDir, 'bad-terminal.yaml'), `project: acceptance-formal
type: api
api:
  base_url: http://127.0.0.1:9/
scenes:
  - name: bad
    actions:
      - request:
          name: ping
          url: /ping
    templates:
      - kind: state_machine
        state_path: status
        initial: a
        terminal: [missing]
        transitions:
          - [a, b]
`, 'utf8');

  await writeFile(path.join(projectDir, 'external-good.tla'), `---- MODULE ExternalGood ----
EXTENDS Naturals
VARIABLES x
Init == x = 0
Next == \\/ x < 2 /\\ x' = x + 1
        \\/ x = 2 /\\ UNCHANGED x
Spec == Init /\\ [][Next]_x
Inv == x <= 2
====
`, 'utf8');
  await writeFile(path.join(projectDir, 'external-good.cfg'), 'SPECIFICATION Spec\nINVARIANT Inv\n', 'utf8');

  await writeFile(path.join(projectDir, 'external-bad.tla'), `---- MODULE ExternalBad ----
EXTENDS Naturals
VARIABLES x
Init == x = 0
Next == \\/ x < 2 /\\ x' = x + 1
        \\/ x = 2 /\\ UNCHANGED x
Spec == Init /\\ [][Next]_x
Inv == x < 1
====
`, 'utf8');
  await writeFile(path.join(projectDir, 'external-bad.cfg'), 'SPECIFICATION Spec\nINVARIANT Inv\n', 'utf8');
}

async function ensureToolchain() {
  const toolchain = resolveToolchain();
  if (toolchain.available) return toolchain;
  console.log('本地 TLA+ 工具链缺失，尝试执行 scripts/setup-tla.mjs ...');
  const result = spawnSync(process.execPath, [setup], { stdio: 'inherit', cwd: root });
  if (result.status !== 0) return toolchain;
  return resolveToolchain();
}

async function main() {
  await rm(tempDir, { recursive: true, force: true });
  await writeFixture();

  const toolchain = await ensureToolchain();
  if (!toolchain.available) {
    record('TLA+ 工具链接入', false, toolchain.missing ?? '工具链不可用');
    return;
  }
  record('TLA+ 工具链接入', true, `${toolchain.javaPath} + ${toolchain.jarPath}`);

  const builtin = runCli(['formal-check', 'acceptance-formal', '-c', configName, '--no-state-machine']);
  // TLC 版本号格式随发行版变化（2.19 → 2026.12.06.053005），只校验确实报告了版本号。
  record('内置三态聚合模型通过并报告 TLC 版本', builtin.status === 0
    && /TLC\s+\d/.test(output(builtin))
    && output(builtin).includes('不证明 TypeScript 实现与模型逐行一致'),
  `exit=${builtin.status} ${tail(output(builtin), 300)}`);

  const builtinModels = await jsonRun(['formal-check', 'acceptance-formal', '-c', configName, '--no-state-machine']);
  const verdictModel = builtinModels.parsed?.checks?.find((check) => check.id === 'builtin-verdict');
  const permissionModel = builtinModels.parsed?.checks?.find((check) => check.id === 'builtin-permission');
  record('E-205 内置权限模型通过：默认拒绝且无匿名越权放行', builtinModels.result.status === 0
    && builtinModels.parsed?.verdict === 'pass'
    && verdictModel?.status === 'pass'
    && permissionModel?.status === 'pass'
    && permissionModel?.moduleName === 'PermissionGate'
    && permissionModel?.source === 'builtin'
    && (permissionModel?.stats?.distinctStates ?? 0) >= 18,
  `exit=${builtinModels.result.status} verdict=${verdictModel?.status} permission=${permissionModel?.status} distinct=${permissionModel?.stats?.distinctStates}`);

  const permissionSource = await readFile(path.join(root, 'formal', 'PermissionGate.tla'), 'utf8');
  await writeFile(path.join(projectDir, 'permission-bad.tla'), permissionSource
    .replace('MODULE PermissionGate', 'MODULE PermissionBad')
    .replace(/ALLOWED ==[\s\S]*?VARIABLES/, 'ALLOWED == ROLES \\X OPS\n\nVARIABLES'), 'utf8');
  await writeFile(path.join(projectDir, 'permission-bad.cfg'), 'SPECIFICATION Spec\nINVARIANT TypeOK\nINVARIANT NoPrivilegeEscalation\nINVARIANT AnonymousReadOnly\nINVARIANT NoDeleteByNonAdmin\n', 'utf8');
  const permissionBad = await jsonRun(['formal-check', 'acceptance-formal', '-c', configName, '--no-builtin', '--no-state-machine', '--spec', 'permission-bad.tla']);
  const permissionBadCheck = permissionBad.parsed?.checks?.[0];
  record('E-205 权限模型反例可复现：匿名越权放行被不变量阻断并给出轨迹', permissionBad.result.status === 2
    && permissionBad.parsed?.verdict === 'blocked'
    && permissionBadCheck?.status === 'blocked'
    && String(permissionBadCheck?.reason).includes('AnonymousReadOnly')
    && Array.isArray(permissionBadCheck?.trace)
    && permissionBadCheck.trace.some((line) => line.includes('role = "anonymous"'))
    && permissionBadCheck.trace.some((line) => line.includes('granted = TRUE')),
  `exit=${permissionBad.result.status} reason=${tail(String(permissionBadCheck?.reason), 200)}`);

  const healthy = await jsonRun(['formal-check', 'acceptance-formal', '-c', configName, '--no-builtin', '--only', 'healthy']);
  const healthyCheck = healthy.parsed?.checks?.find((check) => check.source === 'state_machine');
  record('健康状态机通过且 TLC 可达状态数等于声明状态数', healthy.result.status === 0
    && healthy.parsed?.verdict === 'pass'
    && healthyCheck?.status === 'pass'
    && healthyCheck?.declaredStates === 4
    && healthyCheck?.stats?.distinctStates === 4,
  `exit=${healthy.result.status} ${JSON.stringify(healthyCheck ? {
    status: healthyCheck.status,
    declared: healthyCheck.declaredStates,
    distinct: healthyCheck.stats?.distinctStates,
  } : null)}`);

  const artifactJson = healthy.parsed?.artifacts?.json;
  const artifactMarkdown = healthy.parsed?.artifacts?.markdown;
  const artifactJsonExists = artifactJson
    ? await readFile(path.join(projectDir, artifactJson), 'utf8').then(() => true).catch(() => false)
    : false;
  const artifactMarkdownExists = artifactMarkdown
    ? await readFile(path.join(projectDir, artifactMarkdown), 'utf8').then(() => true).catch(() => false)
    : false;
  record('形式化报告与 Markdown 产物落盘', artifactJsonExists && artifactMarkdownExists,
  `json=${artifactJson} markdown=${artifactMarkdown}`);

  record('报告 JSON schema 与边界字段完整', healthy.parsed?.schema === 'eyguard.formal/1'
    && typeof healthy.parsed?.boundary === 'string'
    && healthy.parsed.boundary.includes('不证明 TypeScript 实现与模型逐行一致')
    && healthy.parsed?.toolchain?.available === true,
  `schema=${healthy.parsed?.schema} toolchain=${healthy.parsed?.toolchain?.available}`);

  const broken = await jsonRun(['formal-check', 'acceptance-formal', '-c', configName, '--no-builtin', '--only', 'broken']);
  const brokenCheck = broken.parsed?.checks?.[0];
  record('可达非终态死锁被 TLC 判为阻塞并给出反例轨迹', broken.result.status === 2
    && broken.parsed?.verdict === 'blocked'
    && brokenCheck?.status === 'blocked'
    && String(brokenCheck?.reason).includes('死锁')
    && Array.isArray(brokenCheck?.trace)
    && brokenCheck.trace.some((line) => line.includes('state = "b"')),
  `exit=${broken.result.status} ${tail(JSON.stringify(brokenCheck), 400)}`);

  const branch = await jsonRun(['formal-check', 'acceptance-formal', '-c', configName, '--no-builtin', '--only', 'branch']);
  const branchCheck = branch.parsed?.checks?.[0];
  record('同一状态多目标进入需复核而非静默通过', branch.result.status === 1
    && branch.parsed?.verdict === 'needs_review'
    && Array.isArray(branchCheck?.findings)
    && branchCheck.findings.some((finding) => finding.includes('多目标转移')),
  `exit=${branch.result.status} ${JSON.stringify(branchCheck?.findings)}`);

  const loop = await jsonRun(['formal-check', 'acceptance-formal', '-c', configName, '--no-builtin', '--only', 'loop']);
  const loopFindings = loop.parsed?.checks?.[0]?.findings ?? [];
  record('无法到达终态的活锁进入需复核', loop.result.status === 1
    && loopFindings.some((finding) => finding.includes('活锁')),
  `exit=${loop.result.status} ${JSON.stringify(loopFindings)}`);

  const stale = await jsonRun(['formal-check', 'acceptance-formal', '-c', configName, '--no-builtin', '--only', 'stale']);
  const staleFindings = stale.parsed?.checks?.[0]?.findings ?? [];
  record('不可达声明状态进入需复核', stale.result.status === 1
    && staleFindings.some((finding) => finding.includes('不可达')),
  `exit=${stale.result.status} ${JSON.stringify(staleFindings)}`);

  const externalGood = runCli([
    'formal-check', 'acceptance-formal', '-c', configName,
    '--no-builtin', '--no-state-machine', '--spec', 'external-good.tla',
  ]);
  record('外部 TLA+ 安全模型通过', externalGood.status === 0
    && output(externalGood).includes('未找到反例'),
  `exit=${externalGood.status} ${tail(output(externalGood), 300)}`);

  const externalBad = runCli([
    'formal-check', 'acceptance-formal', '-c', configName,
    '--no-builtin', '--no-state-machine', '--spec', 'external-bad.tla',
  ]);
  record('外部 TLA+ 不变量反例被阻塞且不伪装通过', externalBad.status === 2
    && output(externalBad).includes('不变量 Inv 的反例'),
  `exit=${externalBad.status} ${tail(output(externalBad), 300)}`);

  const missingTool = runCli([
    'formal-check', 'acceptance-formal', '-c', configName,
    '--no-builtin', '--no-state-machine',
    '--java', path.join(projectDir, 'missing-java.exe'),
    '--spec', 'external-good.tla',
  ]);
  record('工具链缺失时明确退出 2 且不伪造通过', missingTool.status === 2
    && output(missingTool).includes('缺少运行 TLC'),
  `exit=${missingTool.status} ${tail(output(missingTool), 300)}`);

  const nothing = runCli(['formal-check', 'acceptance-formal', '-c', configName, '--no-builtin', '--no-state-machine']);
  record('关闭全部模型时明确阻塞', nothing.status === 2
    && output(nothing).includes('没有可运行的模型'),
  `exit=${nothing.status} ${tail(output(nothing), 200)}`);

  const noMatch = runCli(['formal-check', 'acceptance-formal', '-c', configName, '--no-builtin', '--only', 'does-not-exist']);
  record('--only 无匹配时不静默通过', noMatch.status === 2
    && output(noMatch).includes('没有可运行的模型'),
  `exit=${noMatch.status} ${tail(output(noMatch), 200)}`);

  const badTerminal = runCli(['formal-check', 'acceptance-formal', '-c', 'bad-terminal.yaml', '--no-builtin']);
  record('非法 terminal 在配置加载阶段被拒绝', badTerminal.status === 2
    && output(badTerminal).includes('terminal 包含未声明的状态'),
  `exit=${badTerminal.status} ${tail(output(badTerminal), 300)}`);
}

main()
  .catch((error) => {
    record('验收执行', false, error instanceof Error ? error.stack ?? error.message : String(error));
  })
  .finally(() => {
    console.log('');
    console.log(`验收结果：${checks.length - failed}/${checks.length} 通过`);
    process.exitCode = failed === 0 ? 0 : 1;
  });
