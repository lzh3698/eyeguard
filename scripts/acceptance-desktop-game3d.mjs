import { spawnSync } from 'node:child_process';
import { access, cp, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { PACKAGE_VERSION } from './lib/package-version.mjs';
const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const cli = path.join(root, 'dist', 'cli', 'index.js');
const tempDir = path.join(root, '.tmp', 'acceptance-desktop-game3d');
const desktopDir = path.join(tempDir, 'desktop');
const game3dDir = path.join(tempDir, 'game3d');
const game2dDir = path.join(tempDir, 'game2d');
const configDir = path.join(tempDir, 'configs');
const game3dPort = 5206;
const game2dPort = 5184;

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

async function fileSize(target) {
  try {
    return (await stat(target)).size;
  } catch {
    return 0;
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

async function writeConfig(name, yaml) {
  await mkdir(configDir, { recursive: true });
  const file = path.join(configDir, name);
  await writeFile(file, yaml, 'utf8');
  return file;
}

async function copyWithProject(sourceRel, project, targetDir, name, port) {
  let yaml = await readFile(path.join(root, sourceRel), 'utf8');
  yaml = yaml.replace(/^project: .*$/m, `project: ${project}`);
  if (port) {
    yaml = yaml.replace(/base_url: http:\/\/127\.0\.0\.1:\d+/, `base_url: http://127.0.0.1:${port}`);
  }
  await mkdir(targetDir, { recursive: true });
  const file = path.join(targetDir, name);
  await writeFile(file, yaml, 'utf8');
  return file;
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

function checkStatus(scene, description) {
  return scene?.checks?.find((check) => check.description === description)?.status;
}

function recordBasics(label, run, expected) {
  if (!run?.result) return false;
  record(`${label} 退出码`, run.proc.status === expected.exit, `实际 ${run.proc.status}`);
  record(`${label} 总结论`, run.result.verdict === expected.verdict, String(run.result.verdict));
  record(`${label} schema`, run.result.schemaVersion === 'eyeguard.p2-adapters/11',
    String(run.result.schemaVersion));
  return true;
}

async function prepare() {
  await rm(tempDir, { recursive: true, force: true });
  await mkdir(desktopDir, { recursive: true });
  await mkdir(game3dDir, { recursive: true });
  await mkdir(game2dDir, { recursive: true });
  await mkdir(configDir, { recursive: true });

  await cp(path.join(root, 'examples', 'desktop-demo', 'app.ps1'),
    path.join(desktopDir, 'app.ps1'));
  for (const file of ['server.mjs', 'index.html', 'styles.css', 'scene.js']) {
    await cp(path.join(root, 'examples', 'game3d-site', file), path.join(game3dDir, file));
  }
  for (const file of ['server.mjs', 'index.html', 'styles.css', 'game.js']) {
    await cp(path.join(root, 'examples', 'game2d-site', file), path.join(game2dDir, file));
  }

  const desktopPass = await copyWithProject(
    'examples/desktop-demo/eyeguard.yaml', 'acceptance-desktop', desktopDir, 'pass.yaml');
  const desktopBug = await copyWithProject(
    'examples/desktop-demo/eyeguard.bug.yaml', 'acceptance-desktop-bug', desktopDir, 'bug.yaml');
  const game3dPass = await copyWithProject(
    'examples/game3d-site/eyeguard.yaml', 'acceptance-game3d', game3dDir, 'pass.yaml', game3dPort);
  const game3dBug = await copyWithProject(
    'examples/game3d-site/eyeguard.bug.yaml', 'acceptance-game3d-bug', game3dDir, 'bug.yaml', game3dPort);
  const game2dPass = await copyWithProject(
    'examples/game2d-site/eyeguard.game2d.yaml', 'acceptance-game2d', game2dDir, 'pass.yaml', game2dPort);

  return { desktopPass, desktopBug, game3dPass, game3dBug, game2dPass };
}

async function scenarioRegistry() {
  const version = runCli(['--version'], 30000);
  record('CLI 版本', String(version.stdout).trim() === PACKAGE_VERSION, String(version.stdout).trim());
  const adapters = runCli(['adapters'], 60000);
  const text = `${adapters.stdout ?? ''}\n${adapters.stderr ?? ''}`;
  record('adapters 命令退出码', adapters.status === 0, String(adapters.status));
  record('adapters 九个可用适配器', ['web', 'api', 'cli', 'game2d', 'desktop', 'game3d', 'library', 'embedded', 'perf']
    .every((id) => text.includes(`● ${id} · `) && text.includes('（可用）')), tail(text, 300));
  record('adapters 无计划中条目', !text.includes('（计划中）')
    && !text.includes('○ desktop ·') && !text.includes('○ game3d ·'));
  record('adapters 可靠性声明', text.includes('desktop · 桌面应用适配器（可用）· 成熟度 测试中（beta）· 可靠性 medium-high')
    && text.includes('game2d · 2D 游戏适配器（可用）· 成熟度 实验性（experimental）· 可靠性 high')
    && text.includes('game3d · 3D 游戏适配器（可用）· 成熟度 实验性（experimental）· 可靠性 medium'));
  record('adapters 桌面能力与限制', text.includes('UI Automation / AT-SPI 控件树')
    && text.includes('Linux AT-SPI')
    && text.includes('Windows 使用 UI Automation；Linux 仅覆盖 X11 + AT-SPI；macOS 明确不支持'));
  record('adapters 3D 游历能力', text.includes('3D 导航网格随机游历与节点脚本路径（WASD 移动，检测卡住/偏离网格/坠落/出界）')
    && text.includes('导航网格游历依赖探针暴露 navmesh.nodes/edges 与 player.x/y/z'));
}

async function scenarioShippedDemos() {
  const demos = [
    'examples/desktop-demo/eyeguard.yaml',
    'examples/desktop-demo/eyeguard.bug.yaml',
    'examples/game2d-site/eyeguard.game2d.yaml',
    'examples/game3d-site/eyeguard.yaml',
    'examples/game3d-site/eyeguard.bug.yaml',
    'examples/game3d-site/eyeguard.navmesh.yaml',
    'examples/game3d-site/eyeguard.navmesh-bug.yaml',
  ];
  for (const config of demos) {
    const proc = runCli(['list', '--config', config], 60000);
    record(`演示配置可加载 ${config.split('/')[1]}/${path.basename(config)}`, proc.status === 0,
      tail(proc.stderr, 200));
  }
}

async function scenarioAliasAndRejections() {
  const alias = await writeConfig('alias-game3d.yaml', `project: alias-game3d
type: game-3d
base_url: http://127.0.0.1:${game3dPort}
scenes:
  - name: smoke
    actions:
      - goto: /
    checks: []
`);
  const aliasProc = runCli(['list', '--config', alias], 60000);
  record('game-3d 别名可加载', aliasProc.status === 0, tail(aliasProc.stderr, 200));

  const baseGame = `project: invalid-p1
type: game3d
base_url: http://127.0.0.1:${game3dPort}
game:
  dimension: 3d
scenes:
  - name: sample
    actions:
      - goto: /
    checks:
      - type: deterministic
        expr: "true"
        description: "ok"
`;
  const baseDesktop = `project: invalid-p1
type: desktop
desktop:
  window_title: Demo
scenes:
  - name: sample
    actions:
      - wait_ms: 10
    checks:
      - type: deterministic
        expr: "noCrash()"
        description: "ok"
`;
  const cases = [
    {
      name: 'game3d-action-traverse',
      yaml: baseGame.replace('      - goto: /', '      - goto: /\n      - traverse: 5'),
      accept: true,
    },
    {
      name: 'game3d-traversal-waypoints',
      yaml: baseGame.replace('game:\n  dimension: 3d\n', `game:\n  dimension: 3d\n  traversal:\n    script_paths:\n      - name: route\n        waypoints: [[0, 0], [1, 1]]\n`),
      expect: 'waypoints 仅 2D 游戏支持',
    },
    {
      name: 'game3d-dimension-2d',
      yaml: baseGame.replace('  dimension: 3d', '  dimension: 2d'),
      expect: 'game.dimension: 2d 与 type: game3d 不匹配',
    },
    {
      name: 'game2d-dimension-3d',
      yaml: baseGame.replace('type: game3d', 'type: game2d').replace('  dimension: 3d', '  dimension: 3d'),
      expect: 'game.dimension: 3d 与 type: game2d 不匹配',
    },
    {
      name: 'game3d-request-action',
      yaml: baseGame.replace('      - goto: /', '      - request: /health'),
      expect: '是 request 动作，仅 api 适配器支持',
    },
    {
      name: 'game3d-adapter-mismatch',
      yaml: baseGame.replace('type: game3d\n', 'type: game3d\nadapter: web\n'),
      expect: '与 type「game3d」不一致',
    },
    {
      name: 'desktop-no-target',
      yaml: baseDesktop.replace('desktop:\n  window_title: Demo\n', ''),
      expect: 'desktop.window_title 或 desktop.process_name',
    },
    {
      name: 'desktop-goto',
      yaml: baseDesktop.replace('      - wait_ms: 10', '      - goto: /'),
      expect: 'desktop 适配器仅支持 wait / screenshot / click / fill / press',
    },
    {
      name: 'desktop-base-url',
      yaml: baseDesktop.replace('type: desktop\n', `type: desktop\nbase_url: http://127.0.0.1:${game2dPort}\n`),
      expect: 'type: desktop 不使用 base_url',
    },
    {
      name: 'desktop-record-video',
      yaml: `${baseDesktop}record:\n  video: true\n`,
      accept: true,
    },
    {
      name: 'desktop-probe-check',
      yaml: baseDesktop.replace('      - type: deterministic', '      - type: probe\n        expr: "true"\n        description: "probe"\n      - type: deterministic'),
      expect: 'desktop 适配器不支持（可用 deterministic / vision / subjective）',
    },
  ];
  for (const item of cases) {
    const file = await writeConfig(`invalid-${item.name}.yaml`, item.yaml);
    const proc = runCli(['list', '--config', file], 60000);
    if (item.accept) {
      record(`配置接受 ${item.name}`, proc.status === 0, tail(proc.stderr, 200));
      continue;
    }
    record(`配置拒绝 ${item.name}`, proc.status === 2
      && String(proc.stderr).includes(item.expect), tail(proc.stderr, 200));
  }
}

async function scenarioDesktopPass(config) {
  const first = await runConfig('acceptance-desktop', config);
  if (!recordBasics('桌面通过', first, { exit: 0, verdict: 'pass' })) return first;
  const { result, runDir, output } = first;
  record('桌面适配器声明', result.type === 'desktop'
    && result.adapter?.id === 'desktop'
    && result.adapter?.name === '桌面应用适配器'
    && result.adapter?.reliability === 'medium-high'
    && (result.adapter?.human_in_loop ?? []).length >= 3, JSON.stringify(result.adapter));
  record('桌面场景通过', result.scenes?.length === 1
    && result.scenes.every((scene) => scene.verdict === 'pass'),
  (result.scenes ?? []).map((scene) => `${scene.name}:${scene.verdict}`).join(','));
  const scene = sceneOf(first, '保存流程') ?? result.scenes?.[0];
  record('桌面检查全通过', scene?.checks?.filter((check) => check.type === 'deterministic').length === 5
    && scene.checks.every((check) => check.type === 'subjective' || check.status === 'pass'),
  JSON.stringify((scene?.checks ?? []).map((check) => `${check.type}:${check.status}`)));
  record('桌面动作记录', (scene?.actions ?? []).some((action) => action.action.startsWith('fill 控件 nameBox'))
    && (scene?.actions ?? []).some((action) => action.action.startsWith('click 控件 saveButton'))
    && scene.actions.every((action) => action.ok),
  (scene?.actions ?? []).map((action) => action.action).join(' | '));
  record('桌面窗口与进程', scene?.desktop?.window?.title === '火眼桌面验收演示'
    && scene.desktop.window.bounds.width >= 500
    && scene.desktop.window.bounds.height >= 300
    && scene.desktop.process?.responding === true
    && scene.desktop.process?.alive === true, JSON.stringify({
    window: scene?.desktop?.window, process: scene?.desktop?.process,
  }));
  record('桌面控件树', (scene?.desktop?.controls ?? []).length >= 5
    && scene.desktop.controls.some((control) => control.name === 'nameBox' && control.type === 'Edit')
    && scene.desktop.controls.some((control) => control.name === 'saveButton' && control.type === 'Button'),
  `${(scene?.desktop?.controls ?? []).length} 个控件`);
  record('桌面日志采集', (scene?.desktop?.logs ?? []).length === 1
    && String(scene.desktop.logs[0].text).includes('已保存'),
  JSON.stringify(scene?.desktop?.logs?.map((log) => log.text?.trim())));
  record('桌面截图产物', (scene?.screenshots ?? []).length >= 3
    && await fileSize(path.join(runDir, 'scenes', '保存流程', 'current.png')) > 5000
    && await fileSize(path.join(runDir, 'scenes', '保存流程', 'saved.png')) > 5000,
  `${(scene?.screenshots ?? []).length} 张`);
  const evidence = path.join(runDir, 'scenes', '保存流程', 'desktop.json');
  record('桌面证据落盘', await exists(evidence) && await fileSize(evidence) > 1000,
    `${await fileSize(evidence)} 字节`);
  if (await exists(evidence)) {
    const data = await readJson(evidence);
    record('桌面证据结构', data.schema_version === 'eyeguard.desktop/2'
      && data.window?.title === '火眼桌面验收演示'
      && Array.isArray(data.controls) && data.controls.length >= 5
      && Array.isArray(data.logs) && data.logs.length === 1, data.schema_version);
  }
  const helper = path.join(runDir, 'desktop-helper.ps1');
  record('桌面辅助脚本落盘', await exists(helper) && await fileSize(helper) > 4000,
    `${await fileSize(helper)} 字节`);
  const md = await readFile(path.join(runDir, 'report.md'), 'utf8');
  record('桌面 Markdown 报告', md.includes('适配器：桌面应用适配器（desktop）· 成熟度：测试中（beta）· 判定可靠性：中高')
    && md.includes('### 桌面窗口与控件树')
    && md.includes('nameBox')
    && md.includes('保存日志写入且无错误'));
  const html = await readFile(path.join(runDir, 'report.html'), 'utf8');
  record('桌面 HTML 报告', html.includes('桌面应用适配器')
    && html.includes('火眼桌面验收演示')
    && html.includes('控件名称')
    && html.includes('nameBox'));
  record('桌面控制台摘要', output.includes('适配器：桌面应用适配器（desktop）')
    && output.includes('判定可靠性 medium-high'), tail(output, 400));

  const second = await runConfig('acceptance-desktop', config);
  if (!recordBasics('桌面基线复跑', second, { exit: 0, verdict: 'pass' })) return first;
  const secondScene = second.result.scenes?.[0];
  record('桌面基线自动批准', secondScene?.baseline?.status === 'approved'
    && secondScene?.baseline?.viewport?.[0] >= 500,
  JSON.stringify(secondScene?.baseline));
  record('桌面像素差异比对', secondScene?.diff?.status === 'compared'
    && secondScene.diff.ratio <= secondScene.diff.threshold
    && secondScene.diff.width >= 500 && secondScene.diff.height >= 300,
  JSON.stringify(secondScene?.diff));
  return first;
}

async function scenarioDesktopBug(config) {
  const run = await runConfig('acceptance-desktop-bug', config);
  if (!recordBasics('桌面 bug', run, { exit: 2, verdict: 'blocked' })) return;
  const { result, runDir, output } = run;
  record('桌面 bug 两个场景阻断', result.scenes?.length === 2
    && result.scenes.every((scene) => scene.verdict === 'blocked'),
  (result.scenes ?? []).map((scene) => `${scene.name}:${scene.verdict}`).join(','));
  const logScene = sceneOf(run, '错误日志');
  const missingScene = sceneOf(run, '缺失控件');
  record('桌面 bug 日志断言失败', checkStatus(logScene, '日志不应包含错误') === 'fail'
    && String(logScene?.checks?.find((check) => check.description === '日志不应包含错误')?.detail).includes('false'),
  String(logScene?.checks?.find((check) => check.description === '日志不应包含错误')?.detail));
  record('桌面 bug 缺失控件检出', checkStatus(missingScene, '不存在的控件应被检出') === 'fail',
    String(missingScene?.checks?.find((check) => check.description === '不存在的控件应被检出')?.detail));
  record('桌面 bug 原因', result.reasons.some((reason) => reason.includes('[错误日志]'))
    && result.reasons.some((reason) => reason.includes('[缺失控件]')), (result.reasons ?? []).join('；'));
  record('桌面 bug 证据落盘', await exists(path.join(runDir, 'scenes', '错误日志', 'desktop.json'))
    && await exists(path.join(runDir, 'scenes', '缺失控件', 'desktop.json')));
  record('桌面 bug 控制台摘要', output.includes('结论：阻断') && output.includes('阻断 2'),
    tail(output, 300));
}

async function scenarioGame3dPass(config) {
  const run = await runConfig('acceptance-game3d', config);
  if (!recordBasics('3D 通过', run, { exit: 0, verdict: 'pass' })) return;
  const { result, runDir } = run;
  record('3D 适配器声明', result.type === 'game3d'
    && result.adapter?.id === 'game3d'
    && result.adapter?.name === '3D 游戏适配器'
    && result.adapter?.reliability === 'medium'
    && (result.adapter?.human_in_loop ?? []).length >= 1, JSON.stringify(result.adapter));
  record('3D 探针检查计数', result.summary.probeChecks === 4
    && result.summary.probeFailures === 0
    && result.summary.probeScenes === 1, JSON.stringify({
    checks: result.summary.probeChecks,
    failures: result.summary.probeFailures,
    scenes: result.summary.probeScenes,
  }));
  record('3D 场景通过', result.scenes?.length === 1 && result.scenes[0].verdict === 'pass',
    (result.scenes ?? []).map((scene) => `${scene.name}:${scene.verdict}`).join(','));
  const scene = sceneOf(run, 'smoke-3d');
  record('3D 检查类型', (scene?.checks ?? []).filter((check) => check.type === 'probe').length === 4
    && (scene?.checks ?? []).filter((check) => check.type === 'deterministic').length === 3
    && (scene?.checks ?? []).every((check) => check.status === 'pass'),
  JSON.stringify((scene?.checks ?? []).map((check) => `${check.type}:${check.status}`)));
  const probe = scene?.probes?.find((item) => item.name === 'final');
  record('3D 探针采样', probe?.status === 'sampled'
    && probe.keys.join(',') === 'scene,player,camera,skeleton,materials,navmesh,render'
    && probe.artifact === 'scenes/smoke-3d/probes/final.json', JSON.stringify(probe?.keys));
  const probePath = path.join(runDir, 'scenes', 'smoke-3d', 'probes', 'final.json');
  record('3D 探针证据落盘', await exists(probePath) && await fileSize(probePath) > 200,
    `${await fileSize(probePath)} 字节`);
  if (await exists(probePath)) {
    const data = await readJson(probePath);
    record('3D 探针证据结构', data.schema_version === 'eyeguard.probe/1'
      && data.source === 'page'
      && data.snapshot?.camera?.valid === true
      && data.snapshot?.skeleton?.mounted === true
      && data.snapshot?.skeleton?.missing?.length === 0
      && data.snapshot?.materials?.status === 'ready'
      && data.snapshot?.player?.visible === true, data.schema_version);
  }
  record('3D 截图产物', await fileSize(path.join(runDir, 'scenes', 'smoke-3d', 'current.png')) > 5000,
    `${await fileSize(path.join(runDir, 'scenes', 'smoke-3d', 'current.png'))} 字节`);
  const md = await readFile(path.join(runDir, 'report.md'), 'utf8');
  record('3D Markdown 报告', md.includes('适配器：3D 游戏适配器（game3d）· 成熟度：实验性（experimental）· 判定可靠性：中')
    && md.includes('### 引擎探针')
    && md.includes('scenes/smoke-3d/probes/final.json'));
  const html = await readFile(path.join(runDir, 'report.html'), 'utf8');
  record('3D HTML 报告', html.includes('3D 游戏适配器') && html.includes('引擎探针'));
}

async function scenarioGame3dBug(config) {
  const run = await runConfig('acceptance-game3d-bug', config);
  if (!recordBasics('3D bug', run, { exit: 2, verdict: 'blocked' })) return;
  const { result, output } = run;
  record('3D bug 三个场景阻断', result.scenes?.length === 3
    && result.scenes.every((scene) => scene.verdict === 'blocked'),
  (result.scenes ?? []).map((scene) => `${scene.name}:${scene.verdict}`).join(','));
  record('3D bug 探针失败计数', result.summary.probeChecks === 9
    && result.summary.probeFailures === 3, JSON.stringify({
    checks: result.summary.probeChecks, failures: result.summary.probeFailures,
  }));
  const bone = sceneOf(run, 'bone-missing');
  const material = sceneOf(run, 'material-missing');
  const camera = sceneOf(run, 'camera-lost');
  record('3D 骨骼断言失败', checkStatus(bone, '引擎探针：skeleton.mounted === true && skeleton.missing.length === 0') === 'fail',
    String(bone?.checks?.find((check) => check.type === 'probe' && check.status === 'fail')?.description));
  record('3D 材质断言失败', checkStatus(material, "引擎探针：materials.status === 'ready' && materials.missing.length === 0") === 'fail',
    String(material?.checks?.find((check) => check.type === 'probe' && check.status === 'fail')?.description));
  record('3D 相机断言失败', checkStatus(camera, '引擎探针：camera.valid === true && camera.visible === true') === 'fail',
    String(camera?.checks?.find((check) => check.type === 'probe' && check.status === 'fail')?.description));
  record('3D bug 控制台摘要', output.includes('结论：阻断') && output.includes('阻断 3'),
    tail(output, 300));
}

async function scenarioGame2dType(config) {
  const run = await runConfig('acceptance-game2d', config);
  if (!recordBasics('2D 类型', run, { exit: 0, verdict: 'pass' })) return;
  const { result, runDir } = run;
  record('2D 适配器声明', result.type === 'game2d'
    && result.adapter?.id === 'game2d'
    && result.adapter?.name === '2D 游戏适配器'
    && result.adapter?.reliability === 'high', JSON.stringify(result.adapter));
  const scene = sceneOf(run, 'path-route');
  record('2D 游历执行', scene?.traversals?.length === 1
    && scene.traversals[0].status === 'completed'
    && scene.traversals[0].steps.length === 7
    && result.summary.traversalSteps === 7
    && result.summary.traversalCoverage > 0.3, JSON.stringify({
    steps: result.summary.traversalSteps,
    coverage: result.summary.traversalCoverage,
  }));
  record('2D 探针与检查', result.summary.probeChecks === 1
    && result.summary.probeFailures === 0
    && scene?.checks?.every((check) => check.status === 'pass'),
  JSON.stringify((scene?.checks ?? []).map((check) => `${check.type}:${check.status}`)));
  const md = await readFile(path.join(runDir, 'report.md'), 'utf8');
  record('2D 类型 Markdown 报告', md.includes('适配器：2D 游戏适配器（game2d）· 成熟度：实验性（experimental）· 判定可靠性：高')
    && md.includes('游历'));
}

async function scenarioCleanup() {
  record(`端口 ${game3dPort} 未残留`, (await isPortOpen(game3dPort)) === false);
  record(`端口 ${game2dPort} 未残留`, (await isPortOpen(game2dPort)) === false);
}

async function main() {
  if (await isPortOpen(game3dPort) || await isPortOpen(game2dPort)) {
    throw new Error(`端口 ${game3dPort}/${game2dPort} 已被占用；请先停止相关服务再跑验收`);
  }
  let configs;
  try {
    configs = await prepare();
    await scenarioRegistry();
    await scenarioShippedDemos();
    await scenarioAliasAndRejections();
    await scenarioDesktopPass(configs.desktopPass);
    await scenarioDesktopBug(configs.desktopBug);
    await scenarioGame3dPass(configs.game3dPass);
    await scenarioGame3dBug(configs.game3dBug);
    await scenarioGame2dType(configs.game2dPass);
    await scenarioCleanup();
  } finally {
    await sleep(300);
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
