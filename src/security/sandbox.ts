import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { chmod, mkdir } from 'node:fs/promises';
import { StringDecoder } from 'node:string_decoder';
import path from 'node:path';
import type { Config, SecuritySandboxConfig } from '../types.js';
import { assertContainerImageReference } from '../util.js';
import { safeHostEnvironment } from './redact.js';

export interface SandboxInvocation {
  command: string;
  args: string[];
  env: Record<string, string>;
  cwd: string;
  shell: boolean;
  containerName?: string;
  runtime?: 'docker' | 'podman';
}

export interface SandboxRunResult {
  code: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  outputTruncated?: boolean;
  error?: string;
}

function normalizeHostname(hostname: string): string {
  return hostname.trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
}

function hostMatches(hostname: string, pattern: string): boolean {
  const normalized = normalizeHostname(pattern);
  const host = normalizeHostname(hostname);
  if (normalized.startsWith('*.')) return host.endsWith(normalized.slice(1)) && host !== normalized.slice(2);
  return host === normalized;
}

export function authorizeSecurityTarget(config: Config, target: string): { ok: boolean; reason?: string } {
  let parsed: URL;
  try {
    parsed = new URL(target);
  } catch {
    return { ok: false, reason: '安全目标不是合法 URL' };
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) return { ok: false, reason: '安全目标只允许 http/https' };
  if (parsed.username || parsed.password) return { ok: false, reason: '安全目标 URL 不得内嵌账号密码' };
  const auth = config.security.authorization;
  if (!auth.enabled || !auth.reference) return { ok: false, reason: '动态安全测试需要显式授权引用' };
  const local = ['localhost', '127.0.0.1', '::1', '0.0.0.0'].includes(normalizeHostname(parsed.hostname));
  if (!local && !auth.allowProduction) return { ok: false, reason: '非本机目标默认禁止动态安全测试' };
  if (!auth.allowedHosts.some((pattern) => hostMatches(parsed.hostname, pattern))) {
    return { ok: false, reason: `目标主机 ${parsed.hostname} 不在 security.authorization.allowed_hosts 中` };
  }
  return { ok: true };
}

export function sandboxRuntimeAvailable(config: SecuritySandboxConfig): { available: boolean; reason?: string } {
  if (config.mode === 'host') {
    return config.allowHostExecution
      ? { available: true }
      : { available: false, reason: '宿主机执行未显式授权' };
  }
  const runtime = config.mode;
  const result = spawnSync(runtime, ['--version'], { windowsHide: true, encoding: 'utf8', timeout: 10000 });
  if (result.error) return { available: false, reason: `${runtime} 不可用：${result.error.message}` };
  if (result.status !== 0) return { available: false, reason: `${runtime} --version 退出码 ${result.status}` };
  return { available: true };
}

export async function prepareSandboxOutputDir(outputDir: string): Promise<void> {
  await mkdir(outputDir, { recursive: true });
  if (process.platform !== 'win32') {
    // The unprivileged container UID must be able to create report subdirectories.
    await chmod(outputDir, 0o733);
  }
}

export function buildSandboxInvocation(
  config: Config,
  command: string | string[],
  options: { cwd: string; env?: Record<string, string>; outputDir?: string; network?: SecuritySandboxConfig['network']; ports?: number[]; containerName?: string; image?: string; extraHosts?: string[] },
): SandboxInvocation {
  const sandbox = config.security.sandbox;
  const extra = options.env ?? {};
  if (sandbox.mode === 'host') {
    if (!sandbox.allowHostExecution) throw new Error('安全模式禁止宿主机执行，请配置 docker/podman 或显式授权 allow_host_execution');
    return {
      command: Array.isArray(command) ? command[0]! : command,
      args: Array.isArray(command) ? command.slice(1) : [],
      env: safeHostEnvironment(extra),
      cwd: options.cwd,
      shell: !Array.isArray(command),
    };
  }

  const runtime = sandbox.mode;
  const workspace = path.resolve(options.cwd);
  const containerPath = (value: string): string => path.resolve(value).replace(/\\/g, '/');
  const args = ['run', '--rm', '--init', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges'];
  if (options.containerName) args.push('--name', options.containerName);
  args.push('--memory', `${sandbox.memoryMb}m`, '--cpus', String(sandbox.cpus), '--pids-limit', String(sandbox.pidsLimit));
  args.push('--user', sandbox.user, '--network', options.network ?? sandbox.network, '--workdir', '/workspace');
  for (const port of options.ports ?? []) {
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(`沙箱端口必须在 1~65535 之间：${port}`);
    args.push('--publish', `127.0.0.1:${port}:${port}`);
  }
  args.push('--volume', `${containerPath(workspace)}:/workspace:ro`);
  args.push('--tmpfs', '/tmp:rw,noexec,nosuid,size=512m');
  for (const entry of options.extraHosts ?? []) {
    if (!/^[A-Za-z0-9.-]+:(?:[A-Za-z0-9.-]+|host-gateway)$/.test(entry)) {
      throw new Error(`沙箱附加主机映射格式非法：${entry}`);
    }
    args.push('--add-host', entry);
  }
  if (options.outputDir) {
    const resolvedOutput = path.resolve(options.outputDir);
    const workspaceFromOutput = path.relative(resolvedOutput, workspace);
    if (workspaceFromOutput === '' || (workspaceFromOutput !== '..'
      && !workspaceFromOutput.startsWith(`..${path.sep}`) && !path.isAbsolute(workspaceFromOutput))) {
      throw new Error('沙箱输出目录不得等于或包含工作目录');
    }
    const relativeOutput = path.relative(workspace, resolvedOutput);
    if (relativeOutput && relativeOutput !== '..' && !relativeOutput.startsWith(`..${path.sep}`) && !path.isAbsolute(relativeOutput)) {
      args.push('--tmpfs', `/workspace/${relativeOutput.replace(/\\/g, '/')}:rw,noexec,nosuid,size=512m`);
    }
    args.push('--volume', `${containerPath(resolvedOutput)}:/output:rw`);
  }
  args.push('--env', 'PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin');
  args.push('--env', 'HOME=/tmp', '--env', 'npm_config_cache=/tmp/.npm', '--env', 'XDG_CACHE_HOME=/tmp/.cache');
  const hostOnlyEnv = /^(?:PATH|HOME|USERPROFILE|LANG|LC_ALL|TZ|SystemRoot|COMSPEC|PATHEXT)$/i;
  for (const key of Object.keys(extra)) {
    if (!hostOnlyEnv.test(key)) args.push('--env', key);
  }
  const image = options.image ?? sandbox.image;
  assertContainerImageReference(image, 'security.sandbox.image');
  args.push(image);
  if (Array.isArray(command)) args.push(...command);
  else args.push('/bin/sh', '-lc', command);

  const env = safeHostEnvironment(extra);
  return {
    command: runtime,
    args,
    env,
    cwd: options.cwd,
    shell: false,
    runtime,
    ...(options.containerName ? { containerName: options.containerName } : {}),
  };
}

function killTree(child: ChildProcess): void {
  if (!child.pid) return;
  if (process.platform === 'win32') {
    spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
      .on('error', () => undefined);
  } else {
    child.kill('SIGKILL');
  }
}

export async function stopSandbox(invocation: SandboxInvocation): Promise<void> {
  if (!invocation.runtime || !invocation.containerName) return;
  await new Promise<void>((resolve) => {
    const cleanup = spawn(invocation.runtime!, ['rm', '--force', invocation.containerName!], {
      windowsHide: true,
      stdio: 'ignore',
    });
    const timer = setTimeout(() => {
      killTree(cleanup);
      resolve();
    }, 10000);
    cleanup.once('error', () => {
      clearTimeout(timer);
      resolve();
    });
    cleanup.once('close', () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

export async function runSandboxCommand(
  config: Config,
  command: string | string[],
  options: { cwd: string; env?: Record<string, string>; outputDir?: string; network?: SecuritySandboxConfig['network']; timeoutMs?: number; maxOutputBytes?: number; image?: string; extraHosts?: string[] },
): Promise<SandboxRunResult> {
  if (options.outputDir && config.security.sandbox.mode !== 'host') {
    await prepareSandboxOutputDir(options.outputDir);
  }
  const invocation = buildSandboxInvocation(config, command, {
    ...options,
    ...(config.security.sandbox.mode === 'host'
      ? {}
      : { containerName: `eyeguard-scan-${randomBytes(6).toString('hex')}` }),
  });
  const timeoutMs = options.timeoutMs ?? 120000;
  const maxOutput = options.maxOutputBytes ?? 4 * 1024 * 1024;
  const child = spawn(invocation.command, invocation.args, {
    cwd: invocation.cwd,
    env: invocation.env,
    shell: invocation.shell,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  let bytes = 0;
  let truncated = false;
  const stdoutDecoder = new StringDecoder('utf8');
  const stderrDecoder = new StringDecoder('utf8');
  const collect = (chunk: Buffer, target: 'stdout' | 'stderr'): void => {
    if (bytes >= maxOutput) {
      truncated = true;
      return;
    }
    const remaining = maxOutput - bytes;
    const piece = chunk.subarray(0, Math.min(chunk.length, remaining));
    bytes += piece.length;
    if (target === 'stdout') stdout += stdoutDecoder.write(piece);
    else stderr += stderrDecoder.write(piece);
    if (piece.length < chunk.length) truncated = true;
  };
  child.stdout?.on('data', (chunk: Buffer) => collect(chunk, 'stdout'));
  child.stderr?.on('data', (chunk: Buffer) => collect(chunk, 'stderr'));
  // 管道错误（taskkill 后 Windows 上常见的 EIO/ECONNRESET）不能让整个审查进程崩溃。
  child.stdout?.on('error', (error: Error) => {
    truncated = true;
    stderr += `\n<stdout 读取失败：${error.message}>`;
  });
  child.stderr?.on('error', (error: Error) => {
    truncated = true;
    stderr += `\n<stderr 读取失败：${error.message}>`;
  });
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    killTree(child);
  }, timeoutMs);
  const closed = await new Promise<{ code: number | null; signal: NodeJS.Signals | null; error?: Error }>((resolve) => {
    child.once('error', (error) => resolve({ code: null, signal: null, error }));
    child.once('close', (code, signal) => resolve({ code, signal }));
  });
  clearTimeout(timer);
  await stopSandbox(invocation);
  stdout += stdoutDecoder.end();
  stderr += stderrDecoder.end();
  return {
    code: closed.code,
    signal: closed.signal,
    stdout,
    stderr: stderr + (truncated ? '\n<输出已截断>' : ''),
    timedOut,
    outputTruncated: truncated,
    ...(closed.error ? { error: closed.error.message } : {}),
  };
}
