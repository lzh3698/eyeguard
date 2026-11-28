import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, readFileSync } from 'node:fs';
import {
  access,
  copyFile,
  cp,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const packageJson = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
const { parseSoakDuration } = await import(pathToFileURL(path.join(root, 'dist', 'soak', 'run.js')).href);
const assetDir = path.join(root, '.tools', 'vm-assets');
const evidenceDir = await mkdtemp(path.join(root, '.tmp', 'isolated-wsl-acceptance-'));
const distroName = `EyeGuard-Isolated-${Date.now().toString(36)}-${createHash('sha256').update(evidenceDir).digest('hex').slice(0, 6)}`;
const installDir = path.join(evidenceDir, 'wsl-install');
const overlayDir = path.join(evidenceDir, 'overlay');
const overlayTar = path.join(evidenceDir, 'overlay.tar');
const nodeExtractDir = path.join(evidenceDir, 'node-extract');
const duration = process.env.EYEGUARD_WSL_DURATION ?? '10m';
const durationMs = parseSoakDuration(duration);
const minRounds = Number(process.env.EYEGUARD_WSL_MIN_ROUNDS ?? 10);
const alpineRootfs = path.join(assetDir, 'alpine-minirootfs-3.24.4-x86_64.tar.gz');
const nodeArchive = path.join(assetDir, 'node-v24.22.3-linux-x64-musl.tar.xz');
const alpineRootfsSha256 = 'cdaa38cb8de3537967ee5b6c9b6cd00cc962da2b018e6eea48696bb274923012';
const nodeArchiveSha256 = '601b3e1930a593f3d44af2d0dca978dad4bd8b4594c4f8268b67a33553b04c30';
const hostEnv = process.platform === 'win32'
  ? Object.fromEntries(['PATH', 'SystemRoot', 'WINDIR', 'TEMP', 'TMP'].map((key) => [key, process.env[key]]).filter(([, value]) => value))
  : { ...process.env };
const cases = [];
let activeCase;
let failed = false;
let importAttempted = false;
let cleaned = false;
let originalWslList = '';
let nodePackageDir = '';
let hostNodeSha256 = '';
let hostCliSha256 = '';
let hostPackageLockSha256 = '';
let environment;
let soakReport;
let performanceBoundary;
let fatalError;

console.log(`证据目录：${evidenceDir}`);
console.log(`隔离发行版：${distroName}`);
console.log(`压测时长：${duration}（${durationMs}ms），最少轮数：${minRounds}`);

if (!Number.isSafeInteger(minRounds) || minRounds < 1 || minRounds > 100000) {
  throw new Error('EYEGUARD_WSL_MIN_ROUNDS 必须是 1～100000 的整数');
}

function verify(condition, message) {
  activeCase.assertions += 1;
  if (!condition) throw new Error(message);
}

async function exists(target) {
  try {
    await access(target);
    return true;
  } catch {
    return false;
  }
}

function sha256File(filePath) {
  return createHash('sha256').update(readFileSync(filePath)).digest('hex');
}

function tail(text, limit = 1200) {
  const value = String(text ?? '').trim();
  return value.length <= limit ? value : value.slice(-limit);
}

function decodeWsl(buffer) {
  if (!buffer || buffer.length === 0) return '';
  let zeros = 0;
  for (let index = 1; index < Math.min(buffer.length, 256); index += 2) {
    if (buffer[index] === 0) zeros += 1;
  }
  return zeros > 32 ? buffer.toString('utf16le').replace(/^\uFEFF/, '') : buffer.toString('utf8');
}

function runProcess(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd ?? root,
      env: options.env ?? hostEnv,
      windowsHide: true,
      stdio: [options.inputFile ? 'pipe' : 'ignore', 'pipe', 'pipe'],
    });
    if (options.inputFile) {
      const input = createReadStream(options.inputFile);
      child.stdin.on('error', () => undefined);
      input.on('error', (error) => child.stdin.destroy(error));
      input.pipe(child.stdin);
    }
    const stdoutChunks = [];
    const stderrChunks = [];
    let timedOut = false;
    child.stdout.on('data', (chunk) => {
      stdoutChunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      if (options.echo) process.stdout.write(chunk);
    });
    child.stderr.on('data', (chunk) => {
      stderrChunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      if (options.echo) process.stderr.write(chunk);
    });
    const timer = setTimeout(() => {
      timedOut = true;
      if (process.platform === 'win32' && child.pid) {
        spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore', env: hostEnv });
      } else {
        child.kill('SIGKILL');
      }
    }, options.timeout ?? 120000);
    child.once('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once('close', (status, signal) => {
      clearTimeout(timer);
      const stdoutBuffer = Buffer.concat(stdoutChunks);
      const stderrBuffer = Buffer.concat(stderrChunks);
      resolve({
        status,
        signal,
        timedOut,
        stdoutBuffer,
        stderrBuffer,
        stdout: decodeWsl(stdoutBuffer),
        stderr: decodeWsl(stderrBuffer),
        output: `${decodeWsl(stdoutBuffer)}${decodeWsl(stderrBuffer)}`,
      });
    });
  });
}

async function saveLog(name, proc) {
  await writeFile(path.join(evidenceDir, name), `${proc.stdout}${proc.stderr}`, 'utf8');
}

function expectSuccess(proc, label) {
  verify(proc.status === 0 && !proc.timedOut, `${label}失败：status=${proc.status}, timedOut=${proc.timedOut}\n${tail(proc.output)}`);
}

async function ensureAsset(filePath, url, expectedSha256) {
  await mkdir(assetDir, { recursive: true });
  if (!(await exists(filePath))) {
    console.log(`下载运行资产：${url}`);
    const response = await fetch(url, { signal: AbortSignal.timeout(600000) });
    if (!response.ok) throw new Error(`下载失败：HTTP ${response.status} ${url}`);
    await writeFile(filePath, Buffer.from(await response.arrayBuffer()));
  }
  verify(sha256File(filePath) === expectedSha256, `运行资产 SHA-256 不匹配：${filePath}`);
}

function quotePosix(value) {
  return `'${String(value).replaceAll("'", `'"'"'`)}'`;
}

async function wslList(logName) {
  const proc = await runProcess('wsl', ['--list', '--verbose'], { timeout: 60000 });
  expectSuccess(proc, '读取 WSL 发行版列表');
  if (logName) await saveLog(logName, proc);
  return proc.stdout;
}

function parseWslVersions(output) {
  const versions = {};
  for (const rawLine of output.split(/\r?\n/)) {
    const line = rawLine.trim().replace(/^\*\s*/, '');
    if (!line || /^NAME\s+STATE\s+VERSION/i.test(line)) continue;
    const match = /^(.*?)\s+\S+\s+([12])$/.exec(line);
    if (match) versions[match[1].trim()] = match[2];
  }
  return versions;
}

function sameWslVersions(before, after) {
  const left = parseWslVersions(before);
  const right = parseWslVersions(after);
  return Object.entries(left).every(([name, version]) => right[name] === version);
}

async function wslScript(command, options = {}) {
  const proc = await runProcess('wsl', ['-d', distroName, '--', '/bin/sh', '-lc', command], {
    timeout: options.timeout ?? 120000,
    echo: options.echo,
  });
  if (options.logName) await saveLog(options.logName, proc);
  return proc;
}

async function cleanupDistro() {
  const logs = [];
  if (!importAttempted) return { skipped: true, logs, removed: true };
  for (const args of [
    ['--terminate', distroName],
    ['--unregister', distroName],
  ]) {
    const proc = await runProcess('wsl', args, { timeout: 120000 }).catch((error) => ({
      status: null,
      timedOut: false,
      stdout: '',
      stderr: error.message,
      output: error.message,
    }));
    logs.push(`$ wsl ${args.join(' ')}\nstatus=${proc.status}\n${proc.stdout}${proc.stderr}`);
  }
  await rm(installDir, { recursive: true, force: true }).catch(() => undefined);
  await rm(overlayDir, { recursive: true, force: true }).catch(() => undefined);
  await rm(overlayTar, { force: true }).catch(() => undefined);
  await rm(nodeExtractDir, { recursive: true, force: true }).catch(() => undefined);
  const listProc = await runProcess('wsl', ['--list', '--verbose'], { timeout: 60000 }).catch((error) => ({
    status: null,
    stdout: '',
    stderr: error.message,
    output: error.message,
  }));
  logs.push(`$ wsl --list --verbose\nstatus=${listProc.status}\n${listProc.stdout}${listProc.stderr}`);
  const afterList = listProc.stdout;
  const removed = listProc.status === 0 && !Object.hasOwn(parseWslVersions(afterList), distroName) && !(await exists(installDir));
  return { skipped: false, logs, afterList, removed };
}

async function runCase(name, action) {
  activeCase = { name, passed: false, assertions: 0 };
  let passed = false;
  console.log(`\nCASE ${name}`);
  try {
    const detail = await action();
    passed = true;
    activeCase.passed = true;
    activeCase.detail = detail === undefined ? '' : String(detail);
    console.log(`PASS  ${name} — ${activeCase.assertions} 条断言${activeCase.detail ? ` — ${activeCase.detail}` : ''}`);
  } catch (error) {
    failed = true;
    fatalError = error;
    activeCase.error = error.stack ?? error.message;
    console.error(`FAIL  ${name} — ${activeCase.assertions} 条已执行断言\n${activeCase.error}`);
  } finally {
    cases.push(activeCase);
    activeCase = undefined;
  }
  return passed;
}

function soakYaml(version) {
  return `project: eyeguard-wsl-isolated-real
type: cli
cli:
  cwd: /opt/eyeguard
  timeout_ms: 30000
gate:
  allow_unknown: false
  require_all_checks_compiled: true
  coverage: {}
scenes:
  - name: cli-self-check
    actions:
      - exec:
          name: version
          command: node dist/cli/index.js --version
      - exec:
          name: help
          command: node dist/cli/index.js --help
    checks:
      - type: deterministic
        expr: "execution('version').exitCode === 0 && execution('version').stdoutPreview.includes('${version}')"
        description: "真实 EyeGuard CLI 版本命令成功"
      - type: deterministic
        expr: "execution('help').exitCode === 0 && execution('help').stdoutPreview.includes('Usage')"
        description: "真实 EyeGuard CLI 帮助命令成功"
      - type: metric
        expr: "durationMs < 30000"
        description: "单轮真实 CLI 检查低于 30 秒"
`;
}

function environmentScript() {
  return `import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, realpathSync } from 'node:fs';

function hash(file) {
  return createHash('sha256').update(readFileSync(file)).digest('hex');
}

const rootMount = readFileSync('/proc/self/mountinfo', 'utf8').split('\\n').find((line) => line.includes(' / '));
const rootFs = rootMount?.split(' - ')[1]?.split(/\\s+/)[0] ?? null;
const packageJson = JSON.parse(readFileSync('/opt/eyeguard/package.json', 'utf8'));
const busybox = spawnSync('/bin/busybox', [], { encoding: 'utf8' });
const output = {
  kernel: readFileSync('/proc/sys/kernel/osrelease', 'utf8').trim(),
  procVersion: readFileSync('/proc/version', 'utf8').trim(),
  osRelease: readFileSync('/etc/os-release', 'utf8').trim(),
  rootFs,
  platform: process.platform,
  arch: process.arch,
  nodeVersion: process.version,
  uid: process.getuid(),
  cwd: process.cwd(),
  project: packageJson.name,
  projectVersion: packageJson.version,
  projectExists: existsSync('/opt/eyeguard/dist/cli/index.js'),
  projectRealPath: realpathSync('/opt/eyeguard'),
  automountDisabled: readFileSync('/etc/wsl.conf', 'utf8').includes('enabled=false'),
  windowsMountPresent: existsSync('/mnt/f'),
  windowsMountEntries: existsSync('/mnt') ? readdirSync('/mnt').filter((name) => /^[a-z]$/i.test(name)) : [],
  busyboxVersion: busybox.stdout.split('\\n')[0],
  packageLockSha256: hash('/opt/eyeguard/package-lock.json'),
  cliSha256: hash('/opt/eyeguard/dist/cli/index.js'),
  nodeSha256: hash(process.execPath),
  dependencies: {
    sdk: existsSync('/opt/eyeguard/node_modules/@modelcontextprotocol/sdk/package.json'),
    commander: existsSync('/opt/eyeguard/node_modules/commander/package.json'),
    pixelmatch: existsSync('/opt/eyeguard/node_modules/pixelmatch/package.json'),
    playwright: existsSync('/opt/eyeguard/node_modules/playwright/package.json'),
    pngjs: existsSync('/opt/eyeguard/node_modules/pngjs/package.json'),
    yaml: existsSync('/opt/eyeguard/node_modules/yaml/package.json'),
    zod: existsSync('/opt/eyeguard/node_modules/zod/package.json'),
  },
};
console.log(JSON.stringify(output, null, 2));
`;
}

try {
  if (!(await runCase('WSL2 与官方运行资产', async () => {
    await ensureAsset(alpineRootfs, 'https://dl-cdn.alpinelinux.org/alpine/v3.24/releases/x86_64/alpine-minirootfs-3.24.4-x86_64.tar.gz', alpineRootfsSha256);
    await ensureAsset(nodeArchive, 'https://nodejs.org/dist/v24.22.3/node-v24.22.3-linux-x64-musl.tar.xz', nodeArchiveSha256);
    const status = await runProcess('wsl', ['--status'], { timeout: 60000, logName: 'wsl-status.log' });
    expectSuccess(status, 'WSL 状态检查');
    originalWslList = await wslList('wsl-list-before.log');
    verify(!Object.hasOwn(parseWslVersions(originalWslList), distroName), '唯一 WSL 发行版名称已存在');
    verify((await stat(path.join(root, 'dist', 'cli', 'index.js'))).size > 0, '缺少 dist/cli/index.js，请先构建');
    hostCliSha256 = sha256File(path.join(root, 'dist', 'cli', 'index.js'));
    hostPackageLockSha256 = sha256File(path.join(root, 'package-lock.json'));

    await mkdir(nodeExtractDir, { recursive: true });
    const extract = await runProcess('tar', ['--force-local', '-xJf', nodeArchive.replaceAll('\\', '/'), '-C', nodeExtractDir.replaceAll('\\', '/')], { timeout: 180000 });
    expectSuccess(extract, '解压官方 musl Node');
    const entries = await readdir(nodeExtractDir, { withFileTypes: true });
    const nodeEntry = entries.find((entry) => entry.isDirectory() && entry.name.startsWith('node-v24.22.3-linux-x64-musl'));
    verify(Boolean(nodeEntry), 'Node 归档目录缺失');
    nodePackageDir = nodeEntry.name;
    hostNodeSha256 = sha256File(path.join(nodeExtractDir, nodePackageDir, 'bin', 'node'));

    for (const directory of ['opt', 'usr/local/bin', 'etc']) await mkdir(path.join(overlayDir, directory), { recursive: true });
    await cp(path.join(nodeExtractDir, nodePackageDir), path.join(overlayDir, 'opt', nodePackageDir), { recursive: true, dereference: true });
    await cp(path.join(root, 'dist'), path.join(overlayDir, 'opt', 'eyeguard', 'dist'), { recursive: true, dereference: true });
    await copyFile(path.join(root, 'package.json'), path.join(overlayDir, 'opt', 'eyeguard', 'package.json'));
    await copyFile(path.join(root, 'package-lock.json'), path.join(overlayDir, 'opt', 'eyeguard', 'package-lock.json'));
    await writeFile(path.join(overlayDir, 'opt', 'eyeguard', 'eyeguard-soak.yaml'), soakYaml(packageJson.version), 'utf8');
    await writeFile(path.join(overlayDir, 'opt', 'eyeguard', 'environment.mjs'), environmentScript(), 'utf8');
    await writeFile(path.join(overlayDir, 'etc', 'wsl.conf'), '[automount]\nenabled=false\n[network]\ngenerateResolvConf=true\n', 'utf8');
    await writeFile(path.join(overlayDir, 'etc', 'profile'), `export HOME=/root\nexport PATH=/opt/${nodePackageDir}/bin:/usr/local/bin:/bin:/usr/bin\n`, 'utf8');
    const wrappers = {
      node: `#!/bin/sh\nexec "/opt/${nodePackageDir}/bin/node" "$@"\n`,
      npm: `#!/bin/sh\nexec "/opt/${nodePackageDir}/bin/node" "/opt/${nodePackageDir}/lib/node_modules/npm/bin/npm-cli.js" "$@"\n`,
      npx: `#!/bin/sh\nexec "/opt/${nodePackageDir}/bin/node" "/opt/${nodePackageDir}/lib/node_modules/npm/bin/npx-cli.js" "$@"\n`,
    };
    for (const [name, content] of Object.entries(wrappers)) {
      await writeFile(path.join(overlayDir, 'usr', 'local', 'bin', name), content, 'utf8');
    }
    const archive = await runProcess('tar', [
      '--force-local', '--dereference', '--mode=0755', '--owner=0', '--group=0', '--numeric-owner', '-cf', overlayTar.replaceAll('\\', '/'), '-C', overlayDir.replaceAll('\\', '/'), '.',
    ], { timeout: 300000 });
    expectSuccess(archive, '打包 WSL 客体覆盖层');
    verify((await stat(overlayTar)).size > 1024 * 1024, 'WSL 覆盖层归档异常');
    return `Alpine ${alpineRootfsSha256.slice(0, 12)}，Node ${nodeArchiveSha256.slice(0, 12)}`;
  }))) {
    throw fatalError;
  }

  if (!(await runCase('独立 WSL2 导入与隔离边界', async () => {
    importAttempted = true;
    const imported = await runProcess('wsl', ['--import', distroName, installDir, alpineRootfs, '--version', '2'], {
      timeout: 300000,
      logName: 'wsl-import.log',
    });
    expectSuccess(imported, '导入官方 Alpine WSL2 发行版');
    const overlay = await runProcess('wsl', ['-d', distroName, '--', '/bin/sh', '-lc', '/bin/tar -xf - -C /'], {
      inputFile: overlayTar,
      timeout: 300000,
      logName: 'overlay-extract.log',
    });
    expectSuccess(overlay, '把 Node 与项目复制到客体 ext4');
    const restart = await runProcess('wsl', ['--terminate', distroName], { timeout: 120000, logName: 'wsl-restart.log' });
    expectSuccess(restart, '重启本次发行版以应用自动挂载设置');
    const runtime = await wslScript('/sbin/apk add --no-cache libstdc++ ca-certificates', { timeout: 300000, logName: 'apk-runtime.log' });
    expectSuccess(runtime, '安装 Alpine Node 运行时与 CA 证书');
    const proc = await wslScript(`/opt/${nodePackageDir}/bin/node /opt/eyeguard/environment.mjs`, { logName: 'boundary.log' });
    expectSuccess(proc, '读取客体环境');
    const boundary = JSON.parse(proc.stdout);
    await writeFile(path.join(evidenceDir, 'boundary.json'), `${JSON.stringify(boundary, null, 2)}\n`, 'utf8');
    verify(boundary.rootFs === 'ext4', `根文件系统不是 ext4：${boundary.rootFs}`);
    verify(/microsoft-standard-WSL2/i.test(boundary.kernel), `不是 WSL2 内核：${boundary.kernel}`);
    verify(boundary.platform === 'linux' && boundary.arch === 'x64', `客体平台异常：${boundary.platform}/${boundary.arch}`);
    verify(boundary.osRelease.includes('Alpine Linux') && boundary.osRelease.includes('3.24.4'), `客体不是官方 Alpine 3.24.4：${boundary.osRelease}`);
    verify(boundary.automountDisabled, '客体内未关闭 Windows 自动挂载配置');
    verify(boundary.projectRealPath === '/opt/eyeguard', `项目路径被重定向到宿主挂载：${boundary.projectRealPath}`);
    verify(boundary.projectExists, '项目未进入客体 ext4 根文件系统');
    verify(/^BusyBox v\d+\./i.test(boundary.busyboxVersion), `BusyBox 版本异常：${boundary.busyboxVersion}`);
    const afterList = await wslList('wsl-list-imported.log');
    verify(parseWslVersions(afterList)[distroName] === '2', '新发行版未注册为 WSL2');
    verify(sameWslVersions(originalWslList, afterList), '原有 WSL 发行版本被改变');
    await rm(overlayDir, { recursive: true, force: true });
    await rm(overlayTar, { force: true });
    await rm(nodeExtractDir, { recursive: true, force: true });
    return `${boundary.kernel}，root=${boundary.rootFs}`;
  }))) {
    throw fatalError;
  }

  if (!(await runCase('客体内生产依赖与真实 CLI', async () => {
    const nodeBin = `/opt/${nodePackageDir}/bin/node`;
    const npmCli = `/opt/${nodePackageDir}/lib/node_modules/npm/bin/npm-cli.js`;
    const prefix = `cd /opt/eyeguard && export HOME=/root && export PATH=/opt/${nodePackageDir}/bin:/usr/local/bin:/bin:/usr/bin`;
    const install = await wslScript(
      `${prefix} && PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 ${nodeBin} ${npmCli} ci --omit=dev --ignore-scripts --no-audit --no-fund`,
      { timeout: 900000, logName: 'npm-ci.log' },
    );
    expectSuccess(install, '客体 npm ci');
    const list = await wslScript(`${prefix} && ${nodeBin} ${npmCli} ls --omit=dev --depth=0`, {
      timeout: 120000,
      logName: 'npm-ls.log',
    });
    expectSuccess(list, '客体生产依赖核验');
    const envProc = await wslScript(`${nodeBin} /opt/eyeguard/environment.mjs`, { logName: 'environment.log' });
    expectSuccess(envProc, '读取客体内哈希与环境');
    environment = JSON.parse(envProc.stdout);
    await writeFile(path.join(evidenceDir, 'environment.json'), `${JSON.stringify(environment, null, 2)}\n`, 'utf8');
    verify(environment.nodeVersion === 'v24.22.3', `Node 版本异常：${environment.nodeVersion}`);
    verify(environment.nodeSha256 === hostNodeSha256, '客体内 Node 与官方归档哈希不一致');
    verify(environment.packageLockSha256 === hostPackageLockSha256, '客体内 package-lock 与宿主不一致');
    verify(environment.cliSha256 === hostCliSha256, '客体内 CLI 与宿主构建产物不一致');
    verify(Object.values(environment.dependencies).every(Boolean), '生产依赖未完整安装');
    const version = await wslScript(`${prefix} && node dist/cli/index.js --version`, { logName: 'cli-version.log' });
    expectSuccess(version, '客体 CLI --version');
    const help = await wslScript(`${prefix} && node dist/cli/index.js --help`, { logName: 'cli-help.log' });
    expectSuccess(help, '客体 CLI --help');
    verify(version.stdout.trim() === packageJson.version, `CLI 版本不匹配：${version.stdout.trim()}`);
    verify(help.stdout.includes('Usage'), 'CLI 帮助输出缺少 Usage');
    return `${environment.nodeVersion}，${Object.keys(environment.dependencies).length} 个生产依赖`;
  }))) {
    throw fatalError;
  }

  if (!(await runCase('隔离环境真实 EyeGuard 长时压测', async () => {
    const nodeBin = `/opt/${nodePackageDir}/bin/node`;
    const command = `cd /opt/eyeguard && export HOME=/root && export PATH=/opt/${nodePackageDir}/bin:/usr/local/bin:/bin:/usr/bin && ${nodeBin} dist/cli/index.js soak eyeguard-wsl-isolated-real --config /opt/eyeguard/eyeguard-soak.yaml --duration ${quotePosix(duration)} --interval 250ms`;
    const proc = await wslScript(command, {
      timeout: durationMs + 600000,
      logName: 'soak-console.log',
    });
    verify(!proc.timedOut && (proc.status === 0 || proc.status === 2), `隔离环境真实 soak 异常退出：status=${proc.status}, timedOut=${proc.timedOut}\n${tail(proc.output)}`);
    return `实际 ${duration}，CLI 退出码 ${proc.status}（0=按时完成，2=时长预算内停止）`;
  }))) {
    throw fatalError;
  }

  if (!(await runCase('压测证据与性能边界', async () => {
    const find = await wslScript('/usr/bin/find /opt/eyeguard/.eyeguard/soak -type f -name soak.json -print', {
      logName: 'soak-paths.log',
    });
    expectSuccess(find, '定位隔离 soak 报告');
    const reportPaths = find.stdout.split(/\r?\n/).filter((line) => line.startsWith('/opt/eyeguard/.eyeguard/soak/'));
    verify(reportPaths.length === 1, `隔离 soak 报告数量异常：${reportPaths.length}`);
    const reportPath = reportPaths[0];
    const reportDir = path.posix.dirname(reportPath);
    const reportProc = await wslScript(`/bin/cat ${quotePosix(reportPath)}`, { logName: 'soak-json-fetch.log' });
    expectSuccess(reportProc, '读取隔离 soak.json');
    soakReport = JSON.parse(reportProc.stdout);
    await writeFile(path.join(evidenceDir, 'soak.json'), `${JSON.stringify(soakReport, null, 2)}\n`, 'utf8');
    for (const [name, file] of [['soak.md', 'soak.md'], ['soak.html', 'soak.html']]) {
      const proc = await wslScript(`/bin/cat ${quotePosix(path.posix.join(reportDir, file))}`);
      expectSuccess(proc, `读取隔离 ${file}`);
      await writeFile(path.join(evidenceDir, name), proc.stdout, 'utf8');
    }

    verify(soakReport.schemaVersion === 'eyeguard.soak/1', 'soak schema 不匹配');
    verify((soakReport.status === 'completed' || soakReport.status === 'stopped') && soakReport.stopReason === 'duration', `soak 未按时长预算正常结束：${soakReport.status}/${soakReport.stopReason}`);
    verify(soakReport.verdict === 'pass', `soak 总结论不是 pass：${soakReport.verdict}`);
    verify(soakReport.plan.durationMs === durationMs, 'soak 实际时长预算不匹配');
    verify(soakReport.plan.lifecycle === 'external' && soakReport.plan.baselinePolicy === 'candidate_only', 'soak 生命周期或基线策略不匹配');
    verify(soakReport.durationMs >= durationMs, `soak 实际时长不足：${soakReport.durationMs}`);
    const summary = soakReport.summary;
    verify(summary.totalRounds >= minRounds, `soak 轮数不足：${summary.totalRounds}`);
    verify(summary.completedRuns === summary.totalRounds && summary.pass === summary.totalRounds, '存在未完成或非 pass 轮次');
    verify(summary.needsReview === 0 && summary.blocked === 0 && summary.errors === 0 && summary.issues === 0, 'soak 汇总含需复核、阻断、异常或问题');
    verify(summary.verdictChanges === 0 && summary.recoveredRuns === 0 && summary.maxNonPassStreak === 0, 'soak 结论发生切换或恢复');
    verify(summary.costComplete === true && summary.unpricedCalls === 0, 'soak 成本证据不完整');
    verify(summary.runDurationMs && summary.runDurationMs.p95 < 5000, `单轮 p95 超边界：${summary.runDurationMs?.p95}`);
    verify(summary.runDurationMs.max < 30000, `单轮最大耗时超边界：${summary.runDurationMs?.max}`);
    verify(summary.runnerRssMb && summary.runnerRssMb.max < 512, `编排 RSS 超边界：${summary.runnerRssMb?.max}`);
    verify(summary.runnerRssGrowthMb < 64, `编排 RSS 增长超边界：${summary.runnerRssGrowthMb}`);
    verify(soakReport.rounds.every((round) => round.execution === 'completed' && round.verdict === 'pass'
      && round.sceneCount === 1 && round.passedScenes === 1 && round.needsReviewScenes === 0
      && round.blockedScenes === 0 && round.issues === 0 && round.unpricedCalls === 0), '逐轮证据含非通过项');
    const runIds = soakReport.rounds.map((round) => round.runId);
    verify(runIds.every(Boolean) && new Set(runIds).size === runIds.length, 'runId 缺失或重复');
    verify(soakReport.rounds.every((round) => round.resultJson?.startsWith('/opt/eyeguard/.eyeguard/runs/')), '逐轮结果路径越出客体运行目录');

    const firstRound = soakReport.rounds[0];
    const lastRound = soakReport.rounds[soakReport.rounds.length - 1];
    for (const [name, round] of [['first-result.json', firstRound], ['last-result.json', lastRound]]) {
      const proc = await wslScript(`/bin/cat ${quotePosix(round.resultJson)}`);
      expectSuccess(proc, `读取${name}`);
      const result = JSON.parse(proc.stdout);
      await writeFile(path.join(evidenceDir, name), `${JSON.stringify(result, null, 2)}\n`, 'utf8');
      verify(result.runId === round.runId && result.verdict === 'pass', `${name} 与 soak 轮次不一致`);
      verify(result.summary.sceneCount === 1 && result.summary.passed === 1
        && result.summary.needsReview === 0 && result.summary.blocked === 0, `${name} 场景汇总不一致`);
    }
    verify(firstRound.runId !== lastRound.runId, '首末轮 runId 相同');
    performanceBoundary = {
      thresholds: {
        minRounds,
        runDurationP95Ms: 5000,
        runDurationMaxMs: 30000,
        runnerRssMaxMb: 512,
        runnerRssGrowthMb: 64,
      },
      observed: {
        totalRounds: summary.totalRounds,
        durationMs: soakReport.durationMs,
        runDurationMs: summary.runDurationMs,
        runnerRssMb: summary.runnerRssMb,
        runnerRssGrowthMb: summary.runnerRssGrowthMb,
        verdictChanges: summary.verdictChanges,
      },
    };
    await writeFile(path.join(evidenceDir, 'performance-boundary.json'), `${JSON.stringify(performanceBoundary, null, 2)}\n`, 'utf8');
    return `${summary.totalRounds} 轮全 pass，p95=${summary.runDurationMs.p95}ms，RSS 增长=${summary.runnerRssGrowthMb}MB`;
  }))) {
    throw fatalError;
  }

  if (!(await runCase('清理与证据落盘', async () => {
    const beforeCleanup = await wslList('wsl-list-before-cleanup.log');
    const cleanup = await cleanupDistro();
    cleaned = cleanup.removed;
    await writeFile(path.join(evidenceDir, 'cleanup.log'), cleanup.logs.join('\n'), 'utf8');
    verify(cleanup.removed, '本次 WSL 发行版或安装目录未清理');
    verify(!Object.hasOwn(parseWslVersions(cleanup.afterList), distroName), '本次 WSL 发行版仍注册');
    verify(sameWslVersions(originalWslList, cleanup.afterList), '清理过程改变了其他 WSL 发行版');
    return `仅注销 ${distroName}`;
  }))) {
    throw fatalError;
  }
} catch (error) {
  failed = true;
  fatalError ??= error;
} finally {
  if (!cleaned) {
    const cleanup = await cleanupDistro();
    cleaned = cleanup.removed;
    await writeFile(path.join(evidenceDir, 'cleanup.log'), cleanup.logs.join('\n'), 'utf8');
    if (!cleanup.removed) {
      failed = true;
      fatalError ??= new Error('本次 WSL 发行版清理失败');
    }
  }
  const assertions = cases.reduce((total, item) => total + item.assertions, 0);
  const verification = {
    schemaVersion: 'eyeguard.isolated-wsl-acceptance/1',
    status: failed ? 'failed' : 'passed',
    evidenceDir,
    distroName,
    duration,
    durationMs,
    minRounds,
    totalCases: cases.length,
    passedCases: cases.filter((item) => item.passed).length,
    assertions,
    cases,
    environment,
    performanceBoundary,
    soakSummary: soakReport?.summary,
    cleaned,
    ...(fatalError ? { error: fatalError.stack ?? fatalError.message } : {}),
  };
  await writeFile(path.join(evidenceDir, 'verification.json'), `${JSON.stringify(verification, null, 2)}\n`, 'utf8');
  console.log(`\n${failed ? 'FAIL' : 'PASS'}  ${verification.passedCases}/${verification.totalCases} 个不重复用例，${assertions} 条断言`);
  console.log(`验证报告：${path.join(evidenceDir, 'verification.json')}`);
  if (failed) process.exitCode = 1;
}
