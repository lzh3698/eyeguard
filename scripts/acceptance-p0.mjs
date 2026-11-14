import { spawnSync } from 'node:child_process';
import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { PNG } from 'pngjs';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const cli = path.join(root, 'dist', 'cli', 'index.js');
const demoDir = path.join(root, 'examples', 'demo-site');
const stylesPath = path.join(demoDir, 'styles.css');
const tempDir = path.join(root, '.tmp', 'acceptance');
const configPath = path.join(tempDir, 'eyeguard.yaml');
const baselineUrl = 'http://127.0.0.1:5173';
const ACCENT_ORIGINAL = '--accent: #2f6f5e;';
const ACCENT_CHANGED = '--accent: #b45309;';

const checks = [];
let failed = 0;

function record(name, ok, detail = '') {
  checks.push({ name, ok, detail });
  if (!ok) failed += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
}

function runCli(args, timeout = 120000) {
  return spawnSync(process.execPath, [cli, ...args], {
    cwd: root,
    encoding: 'utf8',
    timeout,
    windowsHide: true,
  });
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function configYaml(project) {
  return `project: ${project}
type: web
base_url: ${baselineUrl}
start_command: node ../../examples/demo-site/server.mjs
ready_wait_ms: 10000
browser: msedge
headless: true
viewport:
  width: 1280
  height: 720
baseline:
  dir: .eyeguard/baselines
  require_approval: true
diff:
  pixel_threshold: 0.001
  pixelmatch_threshold: 0.1
  ignore_regions: []
capture:
  console_errors: true
  network_failures: true
  ignore_network_patterns: []
  full_page: false
  stabilize: true
  timeout_ms: 15000
gate:
  allow_unknown: false
  require_all_checks_compiled: true
scenes:
  - name: home
    actions:
      - goto: /
      - wait_ms: 500
      - screenshot: home
    checks:
      - type: deterministic
        expr: "document.querySelectorAll('nav a').length >= 3"
        description: "导航至少有 3 个入口"
      - type: deterministic
        expr: "document.querySelector('#cta') !== null"
        description: "主行动按钮存在"
      - type: deterministic
        text: "无控制台 error"
      - type: deterministic
        text: "无资源 404"
      - type: subjective
        text: "首页排版是否清爽、层次是否清楚"
  - name: console-error
    actions:
      - goto: "/?console=1"
      - wait_ms: 800
      - screenshot: console-error
    checks:
      - type: deterministic
        text: "无控制台 error"
  - name: missing-asset
    actions:
      - goto: "/?missing=1"
      - wait_ms: 1000
      - screenshot: missing-asset
    checks:
      - type: deterministic
        text: "无资源 404"
  - name: uncompiled-check
    actions:
      - goto: /
      - wait_ms: 500
      - screenshot: uncompiled
    checks:
      - type: deterministic
        text: "按钮看起来让人想点"
  - name: vision-unknown
    actions:
      - goto: /
      - wait_ms: 500
      - screenshot: vision
    checks:
      - type: vision
        text: "主按钮完整可见，没有重叠或溢出"
`;
}

async function newestRun() {
  const runsDir = path.join(tempDir, '.eyeguard', 'runs');
  const entries = await readdir(runsDir, { withFileTypes: true });
  const dirs = entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name);
  if (dirs.length === 0) throw new Error('没有运行目录');
  const loaded = [];
  for (const name of dirs) {
    const runDir = path.join(runsDir, name);
    try {
      const result = JSON.parse(await readFile(path.join(runDir, 'result.json'), 'utf8'));
      loaded.push({ runDir, result });
    } catch {
      // 跳过不完整目录
    }
  }
  loaded.sort((a, b) => String(a.result.createdAt).localeCompare(String(b.result.createdAt)));
  const latest = loaded[loaded.length - 1];
  if (!latest) throw new Error('没有可读取的运行结果');
  return latest;
}

async function isPortOpen(port) {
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

async function compareIgnoreRegionTest() {
  const mod = await import(pathToFileURL(path.join(root, 'dist', 'diff', 'compare.js')).href);
  const dir = path.join(tempDir, 'ignore-test');
  await mkdir(dir, { recursive: true });
  const make = (withBlock) => {
    const png = new PNG({ width: 100, height: 100 });
    png.data.fill(255);
    if (withBlock) {
      for (let y = 10; y < 30; y += 1) {
        for (let x = 10; x < 30; x += 1) {
          const offset = (y * 100 + x) * 4;
          png.data[offset] = 0;
          png.data[offset + 1] = 0;
          png.data[offset + 2] = 0;
          png.data[offset + 3] = 255;
        }
      }
    }
    return png;
  };
  const a = path.join(dir, 'a.png');
  const b = path.join(dir, 'b.png');
  await writeFile(a, PNG.sync.write(make(false)));
  await writeFile(b, PNG.sync.write(make(true)));

  const plain = await mod.compareImages({
    baselinePath: a,
    currentPath: b,
    diffPath: path.join(dir, 'plain-diff.png'),
    pixelmatchThreshold: 0.1,
    ignoreRegions: [],
  });
  const ignored = await mod.compareImages({
    baselinePath: a,
    currentPath: b,
    diffPath: path.join(dir, 'ignored-diff.png'),
    pixelmatchThreshold: 0.1,
    ignoreRegions: [{ name: 'block', x: 10, y: 10, width: 20, height: 20 }],
  });
  record('忽略区域生效：差异归零', plain.ratio === 0.04 && ignored.ratio === 0, `无忽略=${plain.ratio}, 有忽略=${ignored.ratio}, 忽略像素=${ignored.ignoredPixels}`);
}

async function main() {
  await rm(tempDir, { recursive: true, force: true });
  await mkdir(tempDir, { recursive: true });
  const styleOriginal = await readFile(stylesPath, 'utf8');

  try {
    const initDir = path.join(tempDir, 'init-sandbox');
    const init1 = runCli(['init', '--dir', initDir]);
    record('eyeguard init 生成配置', init1.status === 0 && (await readFile(path.join(initDir, 'eyeguard.yaml'), 'utf8')).includes('project: my-project'));
    const init2 = runCli(['init', '--dir', initDir]);
    record('eyeguard init 不覆盖已有配置', init2.status === 2);
    const init3 = runCli(['init', '--dir', initDir, '--force']);
    record('eyeguard init --force 覆盖', init3.status === 0);

    await writeFile(configPath, configYaml('acceptance'), 'utf8');

    const run1 = runCli(['run', 'acceptance', '--config', configPath, '--scene', 'home']);
    const first = await newestRun();
    record(
      '首次运行生成候选基线（需复核）',
      run1.status === 1 && first.result.verdict === 'needs_review' && first.result.scenes[0].baseline.status === 'candidate',
      `exit=${run1.status}, verdict=${first.result.verdict}`,
    );

    const approve = runCli(['approve', first.result.runId, 'home', '--config', configPath]);
    record('approve 人工批准基线', approve.status === 0, approve.stdout.trim().split('\n')[0]);

    await sleep(400);
    const run2 = runCli(['run', 'acceptance', '--config', configPath, '--scene', 'home']);
    const second = await newestRun();
    record(
      '页面无变化不误报（差异 0，可发布）',
      run2.status === 0 && second.result.verdict === 'pass' && second.result.scenes[0].diff.ratio === 0,
      `exit=${run2.status}, verdict=${second.result.verdict}, ratio=${second.result.scenes[0].diff.ratio}`,
    );
    record(
      '结果为三图对比并引用差异图',
      ['baseline.png', 'current.png', 'diff.png'].every((name) => JSON.stringify(second.result.scenes[0]).includes(name)),
    );

    const html = await readFile(path.join(second.runDir, 'report.html'), 'utf8');
    const md = await readFile(path.join(second.runDir, 'report.md'), 'utf8');
    record(
      '报告 HTML/Markdown/result.json 齐全',
      html.includes('三图对比') && html.includes('baseline.png') && html.includes('diff.png') && md.includes('## 场景详情'),
    );

    await writeFile(stylesPath, styleOriginal.replace(ACCENT_ORIGINAL, ACCENT_CHANGED), 'utf8');
    await sleep(200);
    const run3 = runCli(['run', 'acceptance', '--config', configPath, '--scene', 'home']);
    const third = await newestRun();
    record(
      '修改颜色后差异超阈值（需复核）',
      run3.status === 1 && third.result.verdict === 'needs_review' && third.result.scenes[0].diff.status === 'compared' && third.result.scenes[0].diff.ratio > third.result.scenes[0].diff.threshold,
      `exit=${run3.status}, verdict=${third.result.verdict}, ratio=${third.result.scenes[0].diff.ratio}`,
    );
    await writeFile(stylesPath, styleOriginal, 'utf8');

    await sleep(400);
    const runConsole = runCli(['run', 'acceptance', '--config', configPath, '--scene', 'console-error']);
    const consoleResult = await newestRun();
    record(
      '控制台报错能阻断',
      runConsole.status === 2 && consoleResult.result.verdict === 'blocked' && consoleResult.result.scenes[0].capture.consoleErrors.length > 0,
      `exit=${runConsole.status}, verdict=${consoleResult.result.verdict}`,
    );

    await sleep(400);
    const run404 = runCli(['run', 'acceptance', '--config', configPath, '--scene', 'missing-asset']);
    const missingResult = await newestRun();
    record(
      '资源 404 能阻断',
      run404.status === 2 && missingResult.result.verdict === 'blocked' && missingResult.result.scenes[0].capture.networkFailures.some((item) => item.status === 404),
      `exit=${run404.status}, verdict=${missingResult.result.verdict}`,
    );

    await sleep(400);
    const runUncompiled = runCli(['run', 'acceptance', '--config', configPath, '--scene', 'uncompiled-check']);
    const uncompiledResult = await newestRun();
    record(
      '存在 uncompiled 检查项能阻断',
      runUncompiled.status === 2 && uncompiledResult.result.scenes[0].checks.some((check) => check.status === 'uncompiled'),
      `exit=${runUncompiled.status}, verdict=${uncompiledResult.result.verdict}`,
    );

    await sleep(400);
    const runVision = runCli(['run', 'acceptance', '--config', configPath, '--scene', 'vision-unknown']);
    const visionResult = await newestRun();
    record(
      'unknown 在 allow_unknown=false 时阻断',
      runVision.status === 2 && visionResult.result.scenes[0].checks.some((check) => check.status === 'unknown'),
      `exit=${runVision.status}, verdict=${visionResult.result.verdict}`,
    );

    const list = runCli(['list', '--config', configPath]);
    record('eyeguard list 可列出运行记录', list.status === 0 && list.stdout.includes('acceptance'));
    const report = runCli(['report', visionResult.result.runId, '--config', configPath]);
    record('eyeguard report 可查看摘要与路径', report.status === 0 && report.stdout.includes('报告：'));

    await compareIgnoreRegionTest();

    const portOpen = await isPortOpen(5173);
    record('运行结束后演示服务已回收（端口释放）', !portOpen, portOpen ? '5173 仍在监听' : '5173 未监听');
  } finally {
    await writeFile(stylesPath, styleOriginal, 'utf8');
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
