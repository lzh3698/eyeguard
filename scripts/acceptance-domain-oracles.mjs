// E-104 桌面/游戏/嵌入式客观预言机验收：真实桌面 UIA、浏览器 rAF/性能条目/导航图、TCP 协议帧与 HIL 恢复。
import { spawnSync } from 'node:child_process';
import { cp, mkdir, readFile, readdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cli = path.join(root, 'dist', 'cli', 'index.js');
const tempDir = path.join(root, '.tmp', 'acceptance-domain-oracles');
const desktopDir = path.join(tempDir, 'desktop');
const gameDir = path.join(tempDir, 'game');
const embeddedDir = path.join(tempDir, 'embedded');

const checks = [];
let failed = 0;

function record(name, ok, detail = '') {
  checks.push({ name, ok, detail });
  if (!ok) failed += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
}

async function exists(target) {
  try {
    const { access } = await import('node:fs/promises');
    await access(target);
    return true;
  } catch {
    return false;
  }
}

async function copyExample(name, target) {
  await mkdir(target, { recursive: true });
  await cp(path.join(root, 'examples', name), target, {
    recursive: true,
    filter: (source) => !path.relative(path.join(root, 'examples', name), source).replace(/\\/g, '/').startsWith('.eyeguard'),
  });
}

async function runConfig(dir, configName, project) {
  const proc = spawnSync(process.execPath, [cli, 'run', project, '--config', path.join(dir, configName)], {
    cwd: root,
    encoding: 'utf8',
    timeout: 180000,
    windowsHide: true,
  });
  const rd = path.join(dir, '.eyeguard', 'runs');
  let runDir;
  if (await exists(rd)) {
    for (const entry of await readdir(rd, { withFileTypes: true })) {
      if (!entry.isDirectory() || !entry.name.startsWith(`${project}-`)) continue;
      const candidate = path.join(rd, entry.name);
      if (await exists(path.join(candidate, 'result.json'))) runDir = candidate;
    }
  }
  if (!runDir) throw new Error(`${project} 未生成结果：${(proc.stdout ?? '').slice(-250)} ${(proc.stderr ?? '').slice(-250)}`);
  return { proc, runDir, result: JSON.parse(await readFile(path.join(runDir, 'result.json'), 'utf8')) };
}

function flatChecks(result) {
  return result.scenes.flatMap((scene) => (scene.checks ?? []).map((check) => ({ ...check, scene: scene.name })));
}

async function main() {
  await rm(tempDir, { recursive: true, force: true });
  await mkdir(tempDir, { recursive: true });
  await copyExample('desktop-demo', desktopDir);
  await copyExample('domain-site', gameDir);
  await copyExample('embedded-demo', embeddedDir);

  const desktopPass = await runConfig(desktopDir, 'eyeguard.oracle.yaml', 'desktop-oracle');
  const desktopPassChecks = flatChecks(desktopPass.result);
  record(
    '桌面预言机：窗口生命周期/控件状态/输入序列/焦点目标/资源证据正例通过',
    desktopPass.proc.status === 0
      && desktopPass.result.verdict === 'pass'
      && desktopPassChecks.length === 5
      && desktopPassChecks.every((check) => check.status === 'pass'),
    `exit=${desktopPass.proc.status}, verdict=${desktopPass.result.verdict}, checks=${desktopPassChecks.map((c) => c.status).join(',')}`,
  );
  const desktopFail = await runConfig(desktopDir, 'eyeguard.oracle-bug.yaml', 'desktop-oracle-bug');
  const desktopFailChecks = flatChecks(desktopFail.result);
  const desktopFailDetail = desktopFailChecks.map((check) => check.detail ?? '').join(' | ');
  record(
    '桌面预言机：缺失控件/错误输入顺序/窗口尺寸/焦点/资源缺陷均检出',
    desktopFail.proc.status === 2
      && desktopFail.result.verdict === 'blocked'
      && desktopFailChecks.length === 5
      && desktopFailChecks.every((check) => check.status === 'fail')
      && desktopFailDetail.includes('控件不存在：missingButton')
      && desktopFailDetail.includes('动作序列缺少或顺序不符')
      && desktopFailDetail.includes('< 下限 3000')
      && desktopFailDetail.includes('焦点目标控件不存在：missingButton')
      && desktopFailDetail.includes('资源/产物不存在：missing-resource.bin'),
    `exit=${desktopFail.proc.status}, checks=${desktopFailChecks.map((c) => c.status).join(',')}`,
  );

  const gamePass = await runConfig(gameDir, 'eyeguard.game.pass.yaml', 'domain-game-pass');
  const gamePassChecks = flatChecks(gamePass.result);
  record(
    '游戏预言机：rAF 帧时序/资源加载/导航可达性正例通过',
    gamePass.proc.status === 0
      && gamePass.result.verdict === 'pass'
      && gamePassChecks.length === 4
      && gamePassChecks.every((check) => check.status === 'pass'),
    `exit=${gamePass.proc.status}, verdict=${gamePass.result.verdict}, checks=${gamePassChecks.map((c) => c.status).join(',')}`,
  );
  const gameFail = await runConfig(gameDir, 'eyeguard.game.fail.yaml', 'domain-game-fail');
  const gameFailChecks = flatChecks(gameFail.result);
  const jankCheck = gameFailChecks.find((check) => check.scene === 'jank-frames' && check.description.includes('卡顿缺陷'));
  const resourceCheck = gameFailChecks.find((check) => check.scene === 'missing-resource' && check.description.includes('资源缺失缺陷'));
  const navCheck = gameFailChecks.find((check) => check.scene === 'navblocked' && check.description.includes('导航断边缺陷'));
  record(
    '游戏预言机：帧卡顿/资源缺失/导航断边缺陷均检出并给出证据',
    gameFail.proc.status === 2
      && gameFail.result.verdict === 'blocked'
      && jankCheck?.status === 'fail'
      && String(jankCheck.detail).includes('最大帧间隔')
      && resourceCheck?.status === 'fail'
      && String(resourceCheck.detail).includes('资源未加载：asset.svg')
      && navCheck?.status === 'fail'
      && String(navCheck.detail).includes('目标不可达：goal'),
    `jank=${String(jankCheck?.detail).slice(0, 70)} | resource=${resourceCheck?.status} | nav=${navCheck?.status}`,
  );

  const embeddedPass = await runConfig(embeddedDir, 'eyeguard.oracle.yaml', 'embedded-oracle');
  const embeddedPassChecks = flatChecks(embeddedPass.result);
  const embeddedOracleChecks = embeddedPassChecks.filter((check) => (
    check.description.includes('协议帧序列与载荷满足不变量')
    || check.description.includes('设备往返时序满足上界与样本数要求')
    || check.description.includes('设备日志包含启动记录')
  ));
  record(
    '嵌入式预言机：协议帧序列/载荷/设备时序正例通过',
    embeddedPass.proc.status === 0
      && embeddedPass.result.verdict === 'pass'
      && embeddedOracleChecks.length === 3
      && embeddedOracleChecks.every((check) => check.status === 'pass')
      && embeddedPassChecks.every((check) => check.status === 'pass'),
    `exit=${embeddedPass.proc.status}, verdict=${embeddedPass.result.verdict}, oracle=${embeddedOracleChecks.map((c) => c.status).join(',')}`,
  );
  const embeddedFail = await runConfig(embeddedDir, 'eyeguard.oracle-bug.yaml', 'embedded-oracle-bug');
  const embeddedFailChecks = flatChecks(embeddedFail.result);
  const embeddedBugChecks = embeddedFailChecks.filter((check) => check.description.startsWith('缺陷：'));
  record(
    '嵌入式预言机：慢响应超时导致协议序列与时序不变量失败',
    embeddedFail.proc.status === 2
      && embeddedFail.result.verdict === 'blocked'
      && embeddedBugChecks.length === 2
      && embeddedBugChecks.every((check) => check.status === 'fail')
      && embeddedBugChecks.some((check) => String(check.detail).includes('状态非 ok：') && String(check.detail).includes('slow-response'))
      && embeddedBugChecks.some((check) => String(check.detail).includes('最大往返')),
    `checks=${embeddedBugChecks.map((c) => `${c.status}:${String(c.detail).slice(-90)}`).join(' | ')}`,
  );
  const hil = await runConfig(embeddedDir, 'eyeguard.hil.oracle.yaml', 'embedded-hil-oracle');
  const hilChecks = flatChecks(hil.result);
  const hilOracleChecks = hilChecks.filter((check) => (
    check.description.includes('协议帧序列满足不变量')
    || check.description.includes('时序满足统计不变量')
    || check.description.includes('恢复具备 HIL 动作')
  ));
  record(
    '嵌入式 HIL：掉电/固件回滚恢复具备动作、恢复帧与日志证据并通过',
    hil.proc.status === 0
      && hil.result.verdict === 'pass'
      && hilOracleChecks.length === 3
      && hilOracleChecks.every((check) => check.status === 'pass')
      && hilChecks.every((check) => check.status === 'pass'),
    `exit=${hil.proc.status}, verdict=${hil.result.verdict}, oracle=${hilOracleChecks.map((c) => c.status).join(',')}`,
  );

  console.log('');
  console.log(`验收结果：${checks.length - failed}/${checks.length} 通过`);
  if (failed > 0) {
    console.log(`失败项：${checks.filter((item) => !item.ok).map((item) => item.name).join('；')}`);
    process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error(`域预言机验收脚本异常：${error.stack ?? error.message}`);
  process.exitCode = 1;
});