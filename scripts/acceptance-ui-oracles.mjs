// E-102 客观 UI 预言机验收：真实浏览器运行桌面/移动视口，核对 clean 零误报与每类客观缺陷检出。
import { spawnSync } from 'node:child_process';
import { cp, mkdir, readFile, readdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cli = path.join(root, 'dist', 'cli', 'index.js');
const tempDir = path.join(root, '.tmp', 'acceptance-ui-oracles');
const siteDir = path.join(tempDir, 'site');

const checks = [];
let failed = 0;

function record(name, ok, detail = '') {
  checks.push({ name, ok, detail });
  if (!ok) failed += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
}

async function exists(target) {
  try {
    await access(target);
    return true;
  } catch {
    return false;
  }
}

async function access(target) {
  try {
    const { access: fsAccess } = await import('node:fs/promises');
    await fsAccess(target);
    return true;
  } catch {
    return false;
  }
}

async function newestRun(dir) {
  const rd = path.join(dir, '.eyeguard', 'runs');
  const entries = await readdir(rd, { withFileTypes: true });
  const dirs = entries.filter((entry) => entry.isDirectory()).map((entry) => path.join(rd, entry.name));
  let latest;
  for (const runDir of dirs) {
    if (await exists(path.join(runDir, 'result.json'))) latest = runDir;
  }
  if (!latest) throw new Error('未找到运行结果');
  return { runDir: latest, result: JSON.parse(await readFile(path.join(latest, 'result.json'), 'utf8')) };
}

function sceneCheckMap(result, sceneName) {
  const scene = result.scenes.find((item) => item.name === sceneName);
  if (!scene) return { scene: undefined, map: new Map() };
  return {
    scene,
    map: new Map((scene.checks ?? []).map((check) => [check.description, check.status])),
  };
}

function failedDescriptions(result, sceneName) {
  const { map } = sceneCheckMap(result, sceneName);
  return [...map.entries()].filter(([, status]) => status !== 'pass').map(([description]) => description);
}

async function main() {
  await rm(tempDir, { recursive: true, force: true });
  await mkdir(siteDir, { recursive: true });
  await cp(path.join(root, 'examples', 'ui-oracle-site'), siteDir, {
    recursive: true,
    filter: (source) => !path.relative(path.join(root, 'examples', 'ui-oracle-site'), source).replace(/\\/g, '/').startsWith('.eyeguard'),
  });
  const desktopConfig = path.join(siteDir, 'eyeguard.yaml');
  const mobileConfig = path.join(siteDir, 'eyeguard.mobile.yaml');
  const desktopProc = spawnSync(process.execPath, [cli, 'run', 'ui-oracle-desktop', '--config', desktopConfig], {
    cwd: root,
    encoding: 'utf8',
    timeout: 240000,
    windowsHide: true,
  });
  const desktop = await newestRun(siteDir);
  const desktopOut = `${desktopProc.stdout ?? ''}\n${desktopProc.stderr ?? ''}`;
  const clean = sceneCheckMap(desktop.result, 'clean');
  record(
    '客观 UI 预言机：正常页面零误报且无审美自动评分器',
    desktopProc.status === 2
      && clean.scene?.verdict === 'pass'
      && clean.map.size === 9
      && [...clean.map.values()].every((status) => status === 'pass')
      && clean.map.get('仅客观规则且无审美自动评分器') === 'pass',
    `exit=${desktopProc.status}, clean=${clean.scene?.verdict}, checks=${clean.map.size}`,
  );
  const desktopMobile = sceneCheckMap(desktop.result, 'mobile-overflow-desktop-viewport');
  record(
    '响应式断点：宽视口下移动溢出页零误报（对照）',
    desktopMobile.scene?.verdict === 'pass' && [...desktopMobile.map.values()].every((status) => status === 'pass'),
    `verdict=${desktopMobile.scene?.verdict}, failed=${failedDescriptions(desktop.result, 'mobile-overflow-desktop-viewport').join('|')}`,
  );
  const rules = [
    ['overlap', '交互元素无相互遮挡'],
    ['overflow', '无元素溢出或超出视口'],
    ['overflow', '当前视口无横向滚动溢出'],
    ['truncation', '文本无意外截断'],
    ['hit-target', '交互控件点击热区不小于 24px'],
    ['focus-order', '焦点顺序符合自然 DOM 且无正 tabindex'],
    ['keyboard', '目标控件可通过键盘聚焦操作'],
    ['contrast', '文本对比度满足 WCAG AA'],
  ];
  const ruleNames = [
    ['交互元素无相互遮挡', '遮挡'],
    ['无元素溢出或超出视口', '元素溢出'],
    ['当前视口无横向滚动溢出', '视口横向溢出'],
    ['文本无意外截断', '文本截断'],
    ['交互控件点击热区不小于 24px', '点击热区'],
    ['焦点顺序符合自然 DOM 且无正 tabindex', '焦点顺序'],
    ['目标控件可通过键盘聚焦操作', '键盘操作'],
    ['文本对比度满足 WCAG AA', '对比度'],
  ];
  for (const [description, label] of ruleNames) {
    const targets = rules.filter(([, desc]) => desc === description).map(([scene]) => scene);
    const ok = targets.every((scene) => sceneCheckMap(desktop.result, scene).map.get(description) === 'fail');
    record(
      `客观 UI 缺陷注入可检出：${label}`,
      ok,
      targets.map((scene) => `${scene}=${sceneCheckMap(desktop.result, scene).map.get(description)}`).join(', '),
    );
  }

  const mobileProc = spawnSync(process.execPath, [cli, 'run', 'ui-oracle-mobile', '--config', mobileConfig], {
    cwd: root,
    encoding: 'utf8',
    timeout: 240000,
    windowsHide: true,
  });
  const mobile = await newestRun(siteDir);
  const mobileClean = sceneCheckMap(mobile.result, 'clean-mobile');
  record(
    '响应式断点：375px 正常页面零误报',
    mobileProc.status === 2
      && mobileClean.scene?.verdict === 'pass'
      && mobileClean.map.size === 9
      && [...mobileClean.map.values()].every((status) => status === 'pass'),
    `exit=${mobileProc.status}, verdict=${mobileClean.scene?.verdict}, failed=${failedDescriptions(mobile.result, 'clean-mobile').join('|')}`,
  );
  const mobileOverflow = sceneCheckMap(mobile.result, 'mobile-overflow');
  record(
    '响应式断点：375px 注入横向溢出缺陷可检出',
    mobile.result.verdict === 'blocked'
      && mobileOverflow.scene?.verdict !== 'pass'
      && mobileOverflow.map.get('无元素溢出或超出视口') === 'fail'
      && mobileOverflow.map.get('当前视口无横向滚动溢出') === 'fail',
    `verdict=${mobileOverflow.scene?.verdict}, failed=${failedDescriptions(mobile.result, 'mobile-overflow').join('|')}`,
  );
  const markdown = await readFile(path.join(desktop.runDir, 'report.md'), 'utf8');
  record(
    '客观 UI 断言证据写入报告',
    markdown.includes('交互元素无相互遮挡') && markdown.includes('文本对比度满足 WCAG AA') && markdown.includes('仅客观规则且无审美自动评分器'),
    `report=${path.relative(root, path.join(desktop.runDir, 'report.md')).replace(/\\/g, '/')}`,
  );

  console.log('');
  console.log(`验收结果：${checks.length - failed}/${checks.length} 通过`);
  if (failed > 0) {
    console.log(`失败项：${checks.filter((item) => !item.ok).map((item) => item.name).join('；')}`);
    process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error(`UI 预言机验收脚本异常：${error.stack ?? error.message}`);
  process.exitCode = 1;
});