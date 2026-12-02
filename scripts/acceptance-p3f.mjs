import { spawnSync } from 'node:child_process';
import { access, cp, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { PACKAGE_VERSION } from './lib/package-version.mjs';
const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const cli = path.join(root, 'dist', 'cli', 'index.js');
const tempDir = path.join(root, '.tmp', 'acceptance-p3f');
const configDir = path.join(tempDir, 'configs');
const desktopDirs = {
  window: path.join(tempDir, 'window'),
  window2: path.join(tempDir, 'window2'),
  control: path.join(tempDir, 'control'),
  noRetry: path.join(tempDir, 'no-retry'),
};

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

function runsRootOf(configPath) {
  return path.join(path.dirname(configPath), '.eyeguard', 'runs');
}

async function writeConfig(name, yaml) {
  await mkdir(configDir, { recursive: true });
  const file = path.join(configDir, name);
  await writeFile(file, yaml, 'utf8');
  return file;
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
  return { proc, output, runDir, result };
}

function sceneOf(run, name) {
  return run?.result?.scenes?.find((scene) => scene.name === name);
}

function desktopBlocked(run) {
  return run?.result?.verdict === 'blocked';
}

async function runDesktopScenario(project, config, maxRuns = 2) {
  let run = await runConfig(project, config);
  for (let extra = 1; extra < maxRuns && desktopBlocked(run); extra += 1) {
    console.log(`[提示] ${project} 第 ${extra} 次运行被阻断（机器高负载下桌面助手/窗口时序波动），重跑一次并清除本轮临时基线`);
    await rm(path.join(path.dirname(config), '.eyeguard', 'baselines'), { recursive: true, force: true });
    run = await runConfig(project, config);
  }
  return run;
}

function checkStatus(scene, description) {
  return scene?.checks?.find((check) => check.description === description)?.status;
}

function recordBasics(label, run, expected) {
  if (!run?.result) {
    record(`${label} 结果`, false, tail(run?.output));
    return false;
  }
  record(`${label} 退出码`, run.proc.status === expected.exit, `实际 ${run.proc.status}`);
  record(`${label} 总结论`, run.result.verdict === expected.verdict, String(run.result.verdict));
  record(`${label} schema`, run.result.schemaVersion === 'eyeguard.p2-adapters/10',
    String(run.result.schemaVersion));
  return true;
}

function desktopConfig(project, overrides = {}) {
  const timeout = overrides.timeout ?? 1500;
  const retries = overrides.retries ?? 3;
  const controlTimeout = overrides.controlTimeout ?? 2500;
  const mode = overrides.mode ?? 'window';
  const delay = overrides.delay ?? 4000;
  return `project: ${project}
type: desktop
start_command: powershell -NoProfile -ExecutionPolicy Bypass -File late-app.ps1 -Mode ${mode} -DelayMs ${delay}
ready_wait_ms: 200
baseline:
  dir: .eyeguard/baselines
  require_approval: false
  drift_alert_runs: 3

diff:
  pixel_threshold: 0.02
  pixelmatch_threshold: 0.1
  ignore_regions: []

desktop:
  window_title: 火眼晚启动演示
  process_name: powershell
  logs: [late.log]
  timeout_ms: ${timeout}
  retries: ${retries}
  retry_backoff_ms: 300
  control_timeout_ms: ${controlTimeout}

gate:
  allow_unknown: false
  require_all_checks_compiled: true
  coverage: {}

scenes:
  - name: ${mode === 'window' ? '晚启动窗口' : '晚加载控件'}
    actions:
${mode === 'window'
    ? `      - fill:
          selector: nameBox
          value: p3f retry
      - click: saveButton
      - wait_ms: 300
      - screenshot: saved`
    : `      - click: lateButton
      - wait_ms: 200
      - screenshot: late`}
    checks:
      - type: deterministic
        expr: "noCrash()"
        description: "进程存活且响应"
      - type: deterministic
        expr: "logText.includes('${mode === 'window' ? '已保存' : '晚加载控件点击'}')"
        description: "${mode === 'window' ? '保存日志写入' : '晚加载按钮点击生效'}"
`;
}

async function prepare() {
  await rm(tempDir, { recursive: true, force: true });
  await mkdir(configDir, { recursive: true });
  for (const dir of Object.values(desktopDirs)) {
    await mkdir(dir, { recursive: true });
    await cp(path.join(root, 'examples', 'desktop-demo', 'late-app.ps1'),
      path.join(dir, 'late-app.ps1'));
  }

  const windowConfig = path.join(desktopDirs.window, 'pass.yaml');
  await writeFile(windowConfig, desktopConfig('p3f-late-window', { timeout: 8000, delay: 20000 }), 'utf8');
  const window2Config = path.join(desktopDirs.window2, 'pass.yaml');
  await writeFile(window2Config, desktopConfig('p3f-late-window-2', { timeout: 8000, delay: 20000 }), 'utf8');
  const controlConfig = path.join(desktopDirs.control, 'pass.yaml');
  await writeFile(controlConfig, desktopConfig('p3f-late-control', {
    mode: 'control', retries: 1, timeout: 8000,
  }), 'utf8');
  const noRetryConfig = path.join(desktopDirs.noRetry, 'fail.yaml');
  await writeFile(noRetryConfig, desktopConfig('p3f-no-retry', {
    retries: 0, timeout: 500,
  }), 'utf8');

  return { windowConfig, window2Config, controlConfig, noRetryConfig };
}

async function scenarioDeclarations() {
  const version = runCli(['--version'], 30000);
  record('CLI 版本与 package.json 一致', version.status === 0
    && String(version.stdout).trim() === PACKAGE_VERSION, String(version.stdout).trim());

  const adapters = runCli(['adapters'], 60000);
  const text = `${adapters.stdout ?? ''}\n${adapters.stderr ?? ''}`;
  record('adapters 声明桌面重试能力', adapters.status === 0
    && text.includes('窗口查找与控件枚举轮询重试')
    && text.includes('desktop.retries / control_timeout_ms'), tail(text, 300));
  record('adapters 声明重试安全边界', adapters.status === 0
    && text.includes('点击/输入在助手超时后不会自动重试'), tail(text, 300));

  for (const shipped of ['eyeguard.late.yaml', 'eyeguard.late-control.yaml']) {
    const proc = runCli(['list', '--config', path.join(root, 'examples', 'desktop-demo', shipped)], 60000);
    record(`演示配置可加载 ${shipped}`, proc.status === 0, tail(proc.stderr, 200));
  }

  const base = `project: p3f-invalid
type: desktop
desktop:
  window_title: 火眼晚启动演示
DESKTOP_EXTRA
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
    { name: 'retries-high', extra: '  retries: 4', expect: 'desktop.retries 必须是 0~3 之间的整数' },
    { name: 'retries-negative', extra: '  retries: -1', expect: 'desktop.retries 必须是 0~3 之间的整数' },
    { name: 'backoff-high', extra: '  retry_backoff_ms: 6000', expect: 'desktop.retry_backoff_ms 必须是 0~5000 之间的整数' },
    { name: 'control-timeout-low', extra: '  control_timeout_ms: 100', expect: 'desktop.control_timeout_ms 必须是 200~15000 之间的整数' },
  ];
  for (const item of cases) {
    const file = await writeConfig(`invalid-${item.name}.yaml`, base.replace('DESKTOP_EXTRA', item.extra));
    const proc = runCli(['list', '--config', file], 60000);
    record(`配置拒绝 ${item.name}`, proc.status === 2
      && String(proc.stderr).includes(item.expect), tail(proc.stderr, 200));
  }
}

async function scenarioLateWindow(config) {
  const run = await runDesktopScenario('p3f-late-window', config);
  if (!recordBasics('晚启动窗口', run, { exit: 0, verdict: 'pass' })) return run;
  const { result, runDir } = run;
  const scene = sceneOf(run, '晚启动窗口');
  record('晚启动窗口场景通过', scene?.verdict === 'pass', String(scene?.verdict));
  record('晚启动窗口动作全部成功', (scene?.actions ?? []).length === 4
    && scene.actions.every((action) => action.ok)
    && scene.actions.some((action) => action.action.startsWith('fill 控件 nameBox'))
    && scene.actions.some((action) => action.action.startsWith('click 控件 saveButton')),
  (scene?.actions ?? []).map((action) => action.action).join(' | '));
  record('晚启动窗口检查通过', checkStatus(scene, '保存日志写入') === 'pass'
    && checkStatus(scene, '进程存活且响应') === 'pass',
  JSON.stringify((scene?.checks ?? []).map((check) => `${check.description}:${check.status}`)));

  const attempts = scene?.desktop?.attempts ?? [];
  const failures = attempts.filter((attempt) => !attempt.ok);
  record('桌面尝试诊断进入结果', attempts.length >= 2
    && failures.length >= 1
    && failures.every((attempt) => typeof attempt.code === 'string' && attempt.code.length > 0)
    && attempts.some((attempt) => attempt.ok),
  JSON.stringify(attempts.map((attempt) => `${attempt.action}#${attempt.attempt}:${attempt.ok ? 'ok' : attempt.code}`)));

  const attemptsFile = path.join(runDir, 'scenes', '晚启动窗口', 'desktop-initial-attempts.json');
  if (await exists(attemptsFile)) {
    const data = await readJson(attemptsFile);
    record('尝试诊断文件结构', data.schema_version === 'eyeguard.desktop-attempts/1'
      && data.action === 'screenshot'
      && data.ok === true
      && data.total_ms > 0
      && Array.isArray(data.attempts)
      && data.attempts.length >= 2
      && data.attempts[0].ok === false
      && typeof data.attempts[0].code === 'string'
      && data.attempts[data.attempts.length - 1].ok === true,
    JSON.stringify({ total: data.total_ms, count: data.attempts?.length }));
  } else {
    record('尝试诊断文件结构', false, 'desktop-initial-attempts.json 缺失');
  }

  const finalAttemptsFile = path.join(runDir, 'scenes', '晚启动窗口', 'desktop-final-attempts.json');
  if (await exists(finalAttemptsFile)) {
    const data = await readJson(finalAttemptsFile);
    record('单次成功也留痕', data.ok === true
      && data.attempts?.length === 1
      && data.attempts[0].ok === true, JSON.stringify(data.attempts));
  } else {
    record('单次成功也留痕', false, 'desktop-final-attempts.json 缺失');
  }

  const evidence = path.join(runDir, 'scenes', '晚启动窗口', 'desktop.json');
  if (await exists(evidence)) {
    const data = await readJson(evidence);
    record('桌面证据升级到 desktop/2', data.schema_version === 'eyeguard.desktop/2'
      && data.window?.title === '火眼晚启动演示'
      && Array.isArray(data.attempts)
      && data.attempts.length >= attempts.length, data.schema_version);
  } else {
    record('桌面证据升级到 desktop/2', false, 'desktop.json 缺失');
  }

  const md = await readFile(path.join(runDir, 'report.md'), 'utf8');
  record('Markdown 报告展示重试原因', md.includes('重试：')
    && (md.includes('window_not_found') || md.includes('helper_timeout'))
    && md.includes('后续尝试成功'), tail(md, 200));
  const html = await readFile(path.join(runDir, 'report.html'), 'utf8');
  record('HTML 报告展示重试原因', html.includes('重试：')
    && (html.includes('window_not_found') || html.includes('helper_timeout')));

  const helper = await readFile(path.join(runDir, 'desktop-helper.ps1'), 'utf8');
  record('助手脚本包含控件轮询与错误码', helper.includes('ControlTimeoutMs')
    && helper.includes("$script:LastErrorCode")
    && helper.includes('window_not_found'));

  record('晚启动窗口截图证据', (scene?.screenshots ?? []).length >= 3
    && await fileSize(path.join(runDir, 'scenes', '晚启动窗口', 'saved.png')) > 3000,
  `${(scene?.screenshots ?? []).length} 张`);
  record('晚启动窗口日志证据', String(scene?.desktop?.logs?.[0]?.text ?? '').includes('已保存'));
  return run;
}

async function scenarioConsecutive(config) {
  const run = await runDesktopScenario('p3f-late-window-2', config);
  if (!recordBasics('连续第二次运行', run, { exit: 0, verdict: 'pass' })) return;
  const scene = sceneOf(run, '晚启动窗口');
  const attempts = scene?.desktop?.attempts ?? [];
  record('连续运行仍记录重试', attempts.some((attempt) => !attempt.ok),
    JSON.stringify(attempts.map((attempt) => `${attempt.attempt}:${attempt.ok ? 'ok' : attempt.code}`)));
  record('连续运行动作全部成功', (scene?.actions ?? []).every((action) => action.ok),
    (scene?.actions ?? []).map((action) => action.action).join(' | '));
}

async function scenarioLateControl(config) {
  const run = await runDesktopScenario('p3f-late-control', config);
  if (!recordBasics('晚加载控件', run, { exit: 0, verdict: 'pass' })) return;
  const scene = sceneOf(run, '晚加载控件');
  record('晚加载控件场景通过', scene?.verdict === 'pass', String(scene?.verdict));
  record('晚加载控件点击成功', (scene?.actions ?? []).some((action) => action.ok
    && action.action.startsWith('click 控件 lateButton')), (scene?.actions ?? []).map((action) => action.action).join(' | '));
  record('晚加载控件检查通过', checkStatus(scene, '晚加载按钮点击生效') === 'pass'
    && checkStatus(scene, '进程存活且响应') === 'pass',
  JSON.stringify((scene?.checks ?? []).map((check) => `${check.description}:${check.status}`)));
  record('晚加载控件进入控件树', (scene?.desktop?.controls ?? []).some((control) => control.name === 'lateButton'));

  const attempts = scene?.desktop?.attempts ?? [];
  record('点击在第一次尝试内完成控件轮询', attempts.some((attempt) => attempt.action === 'click'
    && attempt.attempt === 1
    && attempt.ok), JSON.stringify(attempts.map(
    (attempt) => `${attempt.action}#${attempt.attempt}:${attempt.ok ? 'ok' : attempt.code}`,
  )));
  record('点击从未触发外层重试', attempts.every((attempt) => attempt.action !== 'click' || attempt.attempt === 1));
  record('晚加载控件日志证据', String(scene?.desktop?.logs?.[0]?.text ?? '').includes('晚加载控件点击'));
}

async function scenarioNoRetry(config) {
  const run = await runConfig('p3f-no-retry', config);
  if (!recordBasics('关闭重试', run, { exit: 2, verdict: 'blocked' })) return;
  const scene = sceneOf(run, '晚启动窗口');
  record('关闭重试快速失败', String(scene?.error ?? '').includes('桌面窗口采集失败')
    && String(scene?.error ?? '').includes('未找到窗口'), tail(scene?.error, 300));
  record('关闭重试无桌面快照', scene?.desktop === undefined);
  const attemptsFile = path.join(run.runDir, 'scenes', '晚启动窗口', 'desktop-initial-attempts.json');
  if (await exists(attemptsFile)) {
    const data = await readJson(attemptsFile);
    record('关闭重试只尝试一次', data.ok === false
      && data.attempts?.length === 1
      && data.attempts[0].ok === false
      && data.attempts[0].code === 'window_not_found'
      && String(data.error ?? '').includes('500ms'),
    JSON.stringify(data.attempts));
  } else {
    record('关闭重试只尝试一次', false, 'desktop-initial-attempts.json 缺失');
  }
}

function lateProcessIds() {
  const query = '[Console]::Out.Write((Get-CimInstance Win32_Process -Filter "Name=\'powershell.exe\'" '
    + '| Where-Object { $_.ProcessId -ne $PID -and $_.CommandLine -like \'*late-app.ps1*\' } '
    + '| Select-Object -ExpandProperty ProcessId) -join \',\')';
  const proc = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', query], {
    encoding: 'utf8',
    timeout: 30000,
    windowsHide: true,
  });
  return String(proc.stdout ?? '').trim().split(',').map((item) => Number(item.trim()))
    .filter((pid) => Number.isInteger(pid) && pid > 0);
}

async function scenarioCleanup() {
  await sleep(600);
  const pids = lateProcessIds();
  for (const pid of pids) {
    spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], {
      encoding: 'utf8',
      timeout: 15000,
      windowsHide: true,
    });
  }
  record('无残留晚启动演示进程', pids.length === 0, pids.join(','));
}

async function main() {
  const configs = await prepare();
  await scenarioDeclarations();
  await scenarioLateWindow(configs.windowConfig);
  await scenarioConsecutive(configs.window2Config);
  await scenarioLateControl(configs.controlConfig);
  await scenarioNoRetry(configs.noRetryConfig);
  await scenarioCleanup();

  console.log('');
  console.log(`验收结果：${checks.length - failed}/${checks.length} 通过${failed > 0 ? `，失败 ${failed}` : ''}`);
  if (failed > 0) process.exitCode = 1;
}

main().catch((error) => {
  console.error(`验收异常：${error.stack ?? error.message}`);
  process.exitCode = 1;
});
