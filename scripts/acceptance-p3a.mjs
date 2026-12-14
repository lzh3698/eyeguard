import { spawnSync } from 'node:child_process';
import { access, cp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { PACKAGE_VERSION } from './lib/package-version.mjs';
const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const cli = path.join(root, 'dist', 'cli', 'index.js');
const tempDir = path.join(root, '.tmp', 'acceptance-p3a');
const hilDir = path.join(tempDir, 'hil');
const configDir = path.join(tempDir, 'configs');
const devicePort = 5311;
const controlPort = 5312;
const deadControlPort = 5319;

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

async function listRunNames(runsDir) {
  if (!(await exists(runsDir))) return [];
  const entries = await readdir(runsDir, { withFileTypes: true });
  return entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name);
}

function isPortOpen(port) {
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

function listeningPid(port) {
  const result = spawnSync('netstat', ['-ano', '-p', 'tcp'], {
    encoding: 'utf8',
    windowsHide: true,
  });
  for (const line of String(result.stdout ?? '').split(/\r?\n/)) {
    if (line.includes(`127.0.0.1:${port}`) && line.includes('LISTENING')) {
      const parts = line.trim().split(/\s+/);
      return Number(parts[parts.length - 1]) || 0;
    }
  }
  return 0;
}

function killPort(port) {
  const pid = listeningPid(port);
  if (pid === 0) return;
  spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], {
    stdio: 'ignore',
    windowsHide: true,
  });
}

async function writeFileIn(dir, name, yaml) {
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, name);
  await writeFile(file, yaml, 'utf8');
  return file;
}

async function writeConfig(name, yaml) {
  return writeFileIn(configDir, name, yaml);
}

async function writeHilConfig(name, yaml) {
  return writeFileIn(hilDir, name, yaml);
}

function runsRootOf(configPath) {
  return path.join(path.dirname(configPath), '.eyeguard', 'runs');
}

async function runConfig(project, config, timeout = 240000) {
  const runsDir = runsRootOf(config);
  const before = new Set(await listRunNames(runsDir));
  const proc = runCli(['run', project, '--config', config], timeout);
  const after = await listRunNames(runsDir);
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
  return { proc, output, runDir, result, config };
}

function sceneOf(run, name) {
  return run?.result?.scenes?.find((scene) => scene.name === name);
}

function checkOf(scene, description) {
  return scene?.checks?.find((check) => check.description === description);
}

function recordBasics(label, run, expected) {
  if (!run?.result) return false;
  record(`${label} 退出码`, run.proc.status === expected.exit, `实际 ${run.proc.status}`);
  record(`${label} 总结论`, run.result.verdict === expected.verdict, String(run.result.verdict));
  record(`${label} schema`, run.result.schemaVersion === 'eyeguard.p2-adapters/11',
    String(run.result.schemaVersion));
  return true;
}

function replaceDemoPorts(yaml) {
  return yaml
    .replaceAll('5212', String(controlPort))
    .replaceAll('5211', String(devicePort))
    // 夹具要先拉起设备进程再监听，低内存机器冷启动可达数秒
    .replace(/^ready_wait_ms: 800$/m, 'ready_wait_ms: 10000');
}

async function prepare() {
  await rm(tempDir, { recursive: true, force: true });
  await mkdir(hilDir, { recursive: true });
  await mkdir(configDir, { recursive: true });

  await cp(path.join(root, 'examples', 'embedded-demo', 'device-sim.mjs'),
    path.join(hilDir, 'device-sim.mjs'));
  await cp(path.join(root, 'examples', 'embedded-demo', 'hil-fixture.mjs'),
    path.join(hilDir, 'hil-fixture.mjs'));

  const source = await readFile(path.join(root, 'examples', 'embedded-demo', 'eyeguard.hil.yaml'), 'utf8');
  const passYaml = replaceDemoPorts(source).replace(/^project: .*$/m, 'project: acceptance-hil-pass');
  const pass = await writeHilConfig('hil-pass.yaml', passYaml);
  const mismatchYaml = passYaml
    .replace(/^project: .*$/m, 'project: acceptance-hil-mismatch')
    .replace('expect_json: { ok: true, version: "0.9.0" }',
      'expect_json: { ok: true, version: "9.9.9" }');
  const mismatch = await writeHilConfig('hil-mismatch.yaml', mismatchYaml);

  const noControl = await writeConfig('hil-no-control.yaml', `project: acceptance-hil-no-control
type: embedded
embedded:
  mode: hil
  port: ${devicePort}
scenes:
  - name: sample
    actions:
      - hil_power: { off_ms: 100 }
    checks: []
`);

  const simulationConflict = await writeConfig('hil-simulation-conflict.yaml', `project: acceptance-hil-simulation-conflict
type: embedded
embedded:
  mode: simulation
  port: ${devicePort}
  hil:
    control_url: http://127.0.0.1:${controlPort}
scenes:
  - name: sample
    actions:
      - hil_power: { off_ms: 100 }
    checks: []
`);

  const badProtocol = await writeConfig('hil-bad-protocol.yaml', `project: acceptance-hil-bad-protocol
type: embedded
embedded:
  mode: hil
  port: ${devicePort}
  hil:
    control_url: ftp://127.0.0.1:${controlPort}
scenes:
  - name: sample
    actions: []
    checks: []
`);

  const actionConflict = await writeConfig('hil-action-conflict.yaml', `project: acceptance-hil-action-conflict
type: embedded
embedded:
  mode: simulation
  port: ${devicePort}
scenes:
  - name: sample
    actions:
      - hil_firmware: { action: rollback, version: "0.9.0" }
    checks: []
`);

  const controlDown = await writeHilConfig('hil-control-down.yaml', `project: acceptance-hil-control-down
type: embedded
embedded:
  mode: hil
  host: 127.0.0.1
  port: ${devicePort}
  timeout_ms: 1000
  hil:
    control_url: http://127.0.0.1:${deadControlPort}
    timeout_ms: 1500
scenes:
  - name: control-down
    actions:
      - hil_power:
          name: power-cycle
          off_ms: 100
          wait_ready_ms: 1000
    checks: []
`);

  const noHilAction = await writeHilConfig('hil-without-control.yaml', `project: acceptance-hil-without-control
type: embedded
start_command: node device-sim.mjs ${devicePort}
ready_wait_ms: 5000
embedded:
  mode: hil
  host: 127.0.0.1
  port: ${devicePort}
  timeout_ms: 2000
  hil:
    control_url: http://127.0.0.1:${controlPort}
    timeout_ms: 1500
scenes:
  - name: frames-only
    actions:
      - frame:
          name: ping
          send_json: { cmd: ping }
          expect_json: { ok: true, pong: true }
          expect_within_ms: 1000
    checks: []
`);

  return { pass, mismatch, noControl, simulationConflict, badProtocol, actionConflict, controlDown, noHilAction };
}

async function scenarioRegistry() {
  const version = runCli(['--version'], 30000);
  record('CLI 版本', String(version.stdout).trim() === PACKAGE_VERSION, String(version.stdout).trim());
  const adapters = runCli(['adapters'], 60000);
  const text = `${adapters.stdout ?? ''}\n${adapters.stderr ?? ''}`;
  record('adapters 命令退出码', adapters.status === 0, String(adapters.status));
  record('adapters 嵌入式 HIL 声明', text.includes('embedded · 嵌入式适配器（可用）· 成熟度 测试中（beta）· 可靠性 medium-high')
    && text.includes('hil_power 掉电恢复')
    && text.includes('hil_firmware 烧录/回滚')
    && text.includes('HIL 需要外部夹具')
    && text.includes('HIL 控制接口失败按执行错误阻断')
    && !text.includes('HIL 模式在 P3 提供'), tail(text, 500));
}

async function scenarioConfig(configs) {
  const noControl = runCli(['list', '--config', configs.noControl], 60000);
  record('配置拒绝 HIL 缺控制接口', noControl.status === 2
    && String(noControl.stderr).includes('control_url'), tail(noControl.stderr, 200));

  const simulation = runCli(['list', '--config', configs.simulationConflict], 60000);
  record('配置拒绝仿真模式声明 HIL', simulation.status === 2
    && String(simulation.stderr).includes('embedded.hil 仅在 embedded.mode=hil 时可用'),
  tail(simulation.stderr, 200));

  const protocol = runCli(['list', '--config', configs.badProtocol], 60000);
  record('配置拒绝非 HTTP 控制地址', protocol.status === 2
    && String(protocol.stderr).includes('只支持 http 或 https'), tail(protocol.stderr, 200));

  const action = runCli(['list', '--config', configs.actionConflict], 60000);
  record('配置拒绝仿真模式 HIL 动作', action.status === 2
    && String(action.stderr).includes('仅 embedded.mode=hil 支持'), tail(action.stderr, 200));

  const valid = runCli(['list', '--config', configs.pass], 60000);
  record('HIL 演示配置可加载', valid.status === 0
    && !String(valid.stderr).includes('配置错误'), tail(valid.stderr, 200));
}

async function scenarioHilPass(config) {
  const run = await runConfig('acceptance-hil-pass', config);
  if (!recordBasics('HIL 通过', run, { exit: 0, verdict: 'pass' })) return;
  const { result, runDir, output } = run;

  record('HIL 适配器声明', result.type === 'embedded'
    && result.adapter?.id === 'embedded'
    && result.adapter?.reliability === 'medium-high'
    && (result.adapter?.reliability_notes ?? []).some((note) => note.includes('HIL 掉电/回滚 + 恢复验证帧：高'))
    && (result.adapter?.human_in_loop ?? []).some((item) => item.includes('HIL 安全操作')),
  JSON.stringify(result.adapter));
  record('HIL 汇总计数', result.summary.embeddedFrames === 4
    && result.summary.embeddedFailures === 0
    && result.summary.embeddedHilActions === 2
    && result.summary.embeddedHilFailures === 0, JSON.stringify(result.summary));

  const scene = sceneOf(run, 'hil-recovery');
  const embedded = scene?.embedded;
  record('HIL 场景模式', embedded?.mode === 'hil'
    && embedded?.transport === 'tcp'
    && embedded?.frames.length === 4, JSON.stringify({
    mode: embedded?.mode,
    frames: embedded?.frames?.map((frame) => frame.name),
  }));
  record('HIL 帧全部通过', embedded?.frames.every((frame) => frame.status === 'ok'
    && typeof frame.rttMs === 'number') === true,
  JSON.stringify(embedded?.frames.map((frame) => [frame.name, frame.status, frame.rttMs])));

  const hil = embedded?.hil;
  record('HIL 汇总结构', hil?.controlUrl === `http://127.0.0.1:${controlPort}`
    && hil?.reliability === 'high'
    && hil?.actions.length === 2, JSON.stringify(hil));
  const power = hil?.actions.find((item) => item.kind === 'power');
  const firmware = hil?.actions.find((item) => item.kind === 'firmware');
  if (!embedded || !hil || !power || !firmware) {
    record('HIL 证据结构完整', false, JSON.stringify(hil));
    return;
  }
  record('HIL 掉电记录', power?.status === 'ok'
    && power?.httpStatus === 200
    && power?.frame?.name === 'after-power'
    && power?.frame?.status === 'ok'
    && power?.response?.ready === true, JSON.stringify(power));
  record('HIL 固件回滚记录', firmware?.status === 'ok'
    && firmware?.httpStatus === 200
    && firmware?.request?.action === 'rollback'
    && firmware?.request?.version === '0.9.0'
    && firmware?.frame?.status === 'ok'
    && firmware?.response?.previous_version === '1.0.0'
    && firmware?.response?.version === '0.9.0', JSON.stringify(firmware));

  const timing = hil?.timing;
  record('HIL 时序统计', timing?.count === 4
    && timing.minRttMs <= timing.p50RttMs
    && timing.p50RttMs <= timing.p95RttMs
    && timing.p95RttMs <= timing.maxRttMs
    && timing.jitterMs === timing.maxRttMs - timing.minRttMs
    && timing.p95RttMs >= 250
    && timing.jitterMs >= 200, JSON.stringify(timing));

  record('HIL 自动检查', [
    'HIL 掉电「power-cycle」执行成功',
    'HIL 固件「rollback」执行成功',
    'HIL 场景至少执行一次掉电或固件控制',
    'HIL 控制后至少有一个成功的设备验证帧',
    'HIL 帧往返时序可统计',
  ].every((description) => checkOf(scene, description)?.status === 'pass'),
  JSON.stringify(scene?.checks?.map((check) => [check.description, check.status])));
  record('HIL 显式检查', [
    '掉电与回滚前后四帧全部通过',
    '掉电与固件回滚两次 HIL 控制全部成功',
    'RTT 时序统计覆盖四帧并捕捉慢帧抖动',
    '设备日志记录回滚后的固件版本',
  ].every((description) => checkOf(scene, description)?.status === 'pass'),
  JSON.stringify(scene?.checks?.map((check) => [check.description, check.status])));

  const summaryPath = path.join(runDir, embedded.artifact);
  const summaryJson = await readJson(summaryPath);
  record('HIL 场景证据 schema', summaryJson.schema_version === 'eyeguard.embedded/2'
    && summaryJson.mode === 'hil'
    && summaryJson.frames.length === 4
    && summaryJson.hil?.actions.length === 2
    && summaryJson.hil?.reliability === 'high', JSON.stringify({
    schema: summaryJson.schema_version,
    mode: summaryJson.mode,
    frames: summaryJson.frames?.length,
    reliability: summaryJson.hil?.reliability,
  }));
  record('HIL 场景证据时序', summaryJson.hil?.timing?.count === 4
    && summaryJson.hil?.timing?.jitterMs >= 200,
  JSON.stringify(summaryJson.hil?.timing));

  const sceneDir = path.dirname(summaryPath);
  const frameFiles = (await readdir(path.join(sceneDir, 'frames')))
    .filter((file) => file.endsWith('.json'));
  const hilFiles = (await readdir(path.join(sceneDir, 'hil')))
    .filter((file) => file.endsWith('.json'));
  record('HIL 证据文件数量', frameFiles.length === 4 && hilFiles.length === 2,
    `frames=${frameFiles.length}, hil=${hilFiles.length}`);
  record('HIL 证据文件可读取', await exists(path.join(runDir, power.artifact))
    && await exists(path.join(runDir, firmware.artifact))
    && await exists(path.join(runDir, embedded.frames[0].artifact)),
  `${power.artifact} / ${firmware.artifact}`);
  const powerArtifact = await readJson(path.join(runDir, power.artifact));
  record('HIL 掉电证据内容', powerArtifact.schema_version === 'eyeguard.embedded-hil/1'
    && powerArtifact.status === 'ok'
    && powerArtifact.http_status === 200
    && powerArtifact.frame?.status === 'ok', JSON.stringify(powerArtifact));

  const md = await readFile(path.join(runDir, 'report.md'), 'utf8');
  record('HIL Markdown 报告', md.includes('#### HIL 控制与时序')
    && md.includes(`控制接口：http://127.0.0.1:${controlPort}`)
    && md.includes('抖动')
    && md.includes('power-cycle')
    && md.includes('rollback'));
  const html = await readFile(path.join(runDir, 'report.html'), 'utf8');
  record('HIL HTML 报告', html.includes('HIL 控制与时序')
    && html.includes(`http://127.0.0.1:${controlPort}`)
    && html.includes('power-cycle')
    && html.includes('HIL 控制'));
  record('HIL 控制台摘要', output.includes('嵌入式帧：4 帧（失败 0）')
    && output.includes('HIL 控制：2 次（失败 0）'), tail(output, 500));

  const startLog = await readFile(path.join(runDir, 'logs', 'start-command.log'), 'utf8');
  record('HIL 夹具启动日志', startLog.includes('hil fixture listening')
    && startLog.includes(`device ${devicePort}`), tail(startLog, 300));
  const deviceLog = await readFile(path.join(hilDir, 'device.log'), 'utf8');
  record('HIL 设备日志版本', deviceLog.includes('version 0.9.0'), tail(deviceLog, 300));

  record(`HIL 设备端口 ${devicePort} 回收`, (await isPortOpen(devicePort)) === false);
  record(`HIL 控制端口 ${controlPort} 回收`, (await isPortOpen(controlPort)) === false);
}

async function scenarioMismatch(config) {
  const run = await runConfig('acceptance-hil-mismatch', config);
  if (!recordBasics('HIL 版本不符', run, { exit: 2, verdict: 'blocked' })) return;
  const { result, runDir } = run;
  const scene = sceneOf(run, 'hil-recovery');
  if (!scene?.embedded) {
    record('HIL 不一致证据结构', false, JSON.stringify(scene));
    return;
  }
  const rollbackFrame = scene?.embedded?.frames.find((frame) => frame.name === 'after-rollback');
  const rollbackAction = scene?.embedded?.hil?.actions.find((action) => action.name === 'rollback');
  record('HIL 验证帧不一致', rollbackFrame?.status === 'mismatch'
    && String(rollbackFrame.error).includes('9.9.9')
    && rollbackAction?.status === 'mismatch', JSON.stringify({
    frame: rollbackFrame?.status,
    action: rollbackAction?.status,
    error: rollbackFrame?.error,
  }));
  record('HIL 失败计数', result.summary.embeddedFrames === 4
    && result.summary.embeddedFailures === 1
    && result.summary.embeddedHilActions === 2
    && result.summary.embeddedHilFailures === 1, JSON.stringify(result.summary));
  record('HIL 不一致降为低可靠', scene?.embedded?.hil?.reliability === 'low',
    String(scene?.embedded?.hil?.reliability));
  record('HIL 不一致自动检查失败',
    checkOf(scene, 'HIL 固件「rollback」执行成功')?.status === 'fail'
    && checkOf(scene, '掉电与回滚前后四帧全部通过')?.status === 'fail',
    JSON.stringify(scene?.checks?.map((check) => [check.description, check.status])));
  const summary = await readJson(path.join(runDir, scene.embedded.artifact));
  record('HIL 不一致证据', summary.hil?.reliability === 'low'
    && summary.hil?.actions.find((action) => action.kind === 'firmware')?.status === 'mismatch');
  record(`HIL 不一致后设备端口回收`, (await isPortOpen(devicePort)) === false);
  record(`HIL 不一致后控制端口回收`, (await isPortOpen(controlPort)) === false);
}

async function scenarioControlFailure(config) {
  const run = await runConfig('acceptance-hil-control-down', config);
  if (!recordBasics('HIL 控制不可达', run, { exit: 2, verdict: 'blocked' })) return;
  const { result, runDir, output } = run;
  const scene = sceneOf(run, 'control-down');
  if (!scene?.embedded) {
    record('HIL 控制失败证据结构', false, JSON.stringify(scene));
    return;
  }
  record('HIL 控制失败阻断', String(scene?.error).includes('HIL 控制失败'),
    String(scene?.error));
  record('HIL 控制失败计数', result.summary.embeddedFrames === 0
    && result.summary.embeddedHilActions === 1
    && result.summary.embeddedHilFailures === 1, JSON.stringify(result.summary));
  const action = scene?.embedded?.hil?.actions?.[0];
  record('HIL 控制失败记录', action?.status === 'error'
    && action?.httpStatus === undefined
    && typeof action?.error === 'string'
    && scene?.embedded?.hil?.reliability === 'low', JSON.stringify(action));
  const summary = await readJson(path.join(runDir, scene.embedded.artifact));
  record('HIL 控制失败证据', summary.schema_version === 'eyeguard.embedded/2'
    && summary.hil?.reliability === 'low'
    && summary.hil?.actions[0]?.status === 'error'
    && (summary.hil?.actions[0]?.http_status ?? null) === null, JSON.stringify(summary.hil));
  const md = await readFile(path.join(runDir, 'report.md'), 'utf8');
  record('HIL 控制失败报告', md.includes('HIL 控制与时序')
    && md.includes('error'));
  record('HIL 控制失败摘要', output.includes('HIL 控制：1 次（失败 1）')
    && output.includes('结论：阻断'), tail(output, 500));
  record('HIL 控制失败后控制端口仍空闲', (await isPortOpen(controlPort)) === false);
}

async function scenarioWithoutHilAction(config) {
  const run = await runConfig('acceptance-hil-without-control', config);
  if (!recordBasics('HIL 无控制动作', run, { exit: 2, verdict: 'blocked' })) return;
  const { result } = run;
  const scene = sceneOf(run, 'frames-only');
  record('HIL 无控制动作计数', result.summary.embeddedFrames === 1
    && result.summary.embeddedHilActions === 0
    && result.summary.embeddedHilFailures === 0, JSON.stringify(result.summary));
  record('HIL 无控制动作降级原因', (result.reasons ?? []).some((reason) =>
    reason.includes('HIL 模式未执行掉电或固件控制')), (result.reasons ?? []).join('；'));
  record('HIL 无控制动作自动检查失败',
    checkOf(scene, 'HIL 场景至少执行一次掉电或固件控制')?.status === 'fail'
    && checkOf(scene, 'HIL 控制后至少有一个成功的设备验证帧')?.status === 'fail',
    JSON.stringify(scene?.checks?.map((check) => [check.description, check.status])));
  record('HIL 无控制动作为低可靠', scene?.embedded?.hil?.reliability === 'low',
    String(scene?.embedded?.hil?.reliability));
  record(`HIL 无控制动作后设备端口回收`, (await isPortOpen(devicePort)) === false);
}

async function scenarioCleanup() {
  record(`端口 ${devicePort} 未残留`, (await isPortOpen(devicePort)) === false);
  record(`端口 ${controlPort} 未残留`, (await isPortOpen(controlPort)) === false);
  record(`端口 ${deadControlPort} 未残留`, (await isPortOpen(deadControlPort)) === false);
}

async function main() {
  if (await isPortOpen(devicePort)
    || await isPortOpen(controlPort)
    || await isPortOpen(deadControlPort)) {
    throw new Error(`端口 ${devicePort}/${controlPort}/${deadControlPort} 已被占用；请先停止相关服务再跑验收`);
  }
  let configs;
  try {
    configs = await prepare();
    await scenarioRegistry();
    await scenarioConfig(configs);
    await scenarioHilPass(configs.pass);
    await scenarioMismatch(configs.mismatch);
    await scenarioControlFailure(configs.controlDown);
    await scenarioWithoutHilAction(configs.noHilAction);
    await scenarioCleanup();
  } finally {
    await sleep(300);
    killPort(devicePort);
    killPort(controlPort);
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
  process.exitCode = 2;
});
