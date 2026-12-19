import { spawnSync } from 'node:child_process';
import { access, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const cli = path.join(root, 'dist', 'cli', 'index.js');
const tempDir = path.join(root, '.tmp', 'acceptance-desktop-notepad');

const checks = [];
let failed = 0;

function record(name, ok, detail = '') {
  checks.push({ name, ok, detail });
  if (!ok) failed += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
}

function tail(text, limit = 500) {
  const value = String(text ?? '').trim();
  return value.length <= limit ? value : value.slice(-limit);
}

function runCli(args, timeout = 120000) {
  return spawnSync(process.execPath, [cli, ...args], {
    cwd: root,
    encoding: 'utf8',
    timeout,
    windowsHide: true,
  });
}

async function exists(target) {
  try {
    await access(target);
    return true;
  } catch {
    return false;
  }
}

async function main() {
  // D-304 只要求 Windows UIA 最小链路进 Windows CI；Linux AT-SPI 由 WSL 专项覆盖，macOS 明确 unsupported。
  if (process.platform !== 'win32') {
    console.log(`SKIP  desktop-notepad 仅支持 Windows UIA（当前平台 ${process.platform}；Linux 走 acceptance:desktop-linux，macOS unsupported）`);
    return;
  }
  await rm(tempDir, { recursive: true, force: true });
  await mkdir(tempDir, { recursive: true });
  await writeFile(path.join(tempDir, 'sample.txt'), 'EyeGuard desktop UIA minimal link.\r\n', 'utf8');
  const configPath = path.join(tempDir, 'eyeguard.yaml');
  await writeFile(configPath, `project: desktop-notepad
type: desktop
start_command: notepad.exe sample.txt
ready_wait_ms: 1500
desktop:
  window_title: 'sample[.]txt'
  process_name: notepad
  retries: 2
  retry_backoff_ms: 500
  timeout_ms: 15000
baseline:
  dir: .eyeguard/baselines
  require_approval: false
gate:
  allow_unknown: false
  require_all_checks_compiled: true
  coverage: {}
scenes:
  - name: minimal-uia
    actions:
      - wait_ms: 300
      - screenshot: notepad
    checks:
      - type: deterministic
        expr: "windowSize().width >= 200 && windowSize().height >= 100"
        description: "记事本窗口尺寸有效"
      - type: deterministic
        expr: "noCrash()"
        description: "记事本进程存活且响应"
      - type: deterministic
        expr: "controlCount() >= 1"
        description: "UIA 控件树可读取"
`, 'utf8');

  const proc = runCli(['run', 'desktop-notepad', '--config', configPath], 120000);
  const output = `${proc.stdout ?? ''}\n${proc.stderr ?? ''}`;
  record('退出码 0', proc.status === 0, `${proc.status}；${tail(output)}`);

  const runsDir = path.join(tempDir, '.eyeguard', 'runs');
  let runs = [];
  try {
    runs = (await readdir(runsDir, { withFileTypes: true }))
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name);
  } catch {
    // 运行目录缺失在下面的断言中显式失败
  }
  record('生成运行目录', runs.length === 1, `新增 ${runs.length} 个目录`);
  if (runs.length !== 1) return;
  const runDir = path.join(runsDir, runs[0]);
  let result;
  try {
    result = JSON.parse(await readFile(path.join(runDir, 'result.json'), 'utf8'));
  } catch (error) {
    record('result.json 可解析', false, String(error.message));
    return;
  }
  const scene = result.scenes?.[0];
  record('总结论可发布', result.verdict === 'pass', String(result.verdict));
  record('适配器为 desktop', result.adapter?.id === 'desktop', JSON.stringify(result.adapter ?? null));
  record('附着记事本窗口', Boolean(scene?.desktop?.window?.title)
    && scene.desktop.process?.alive === true
    && String(scene.desktop.process?.name ?? '').toLowerCase() === 'notepad',
  JSON.stringify({
    title: scene?.desktop?.window?.title,
    process: scene?.desktop?.process?.name,
    alive: scene?.desktop?.process?.alive,
  }));
  record('UIA 控件树读取', (scene?.desktop?.controls?.length ?? 0) >= 1, `${scene?.desktop?.controls?.length ?? 0} 个控件`);
  record('确定性检查全部通过', Array.isArray(scene?.checks)
    && scene.checks.length === 3
    && scene.checks.every((check) => check.status === 'pass'),
  JSON.stringify((scene?.checks ?? []).map((check) => `${check.description}:${check.status}`)));
  const screenshots = Array.isArray(scene?.screenshots) ? scene.screenshots : [];
  const shotPath = screenshots[0] ? path.resolve(runDir, screenshots[0]) : '';
  record('截图落盘', screenshots.length >= 1 && Boolean(shotPath) && await exists(shotPath),
    String(screenshots[0] ?? '无截图记录'));
}

try {
  await main();
} catch (error) {
  record('验收未中断', false, error.stack ?? error.message);
} finally {
  console.log('');
  console.log(`验收结果：${checks.length - failed}/${checks.length} 通过`);
  if (failed > 0) {
    process.exitCode = 1;
  }
}
