import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import type { FormalToolchain, TlcOutcome } from './types.js';

export function repositoryRootFromModule(): string {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
}

function findJavaUnder(dir: string): string | undefined {
  const executable = process.platform === 'win32' ? 'java.exe' : 'java';
  const stack = [dir];
  while (stack.length > 0) {
    const current = stack.pop()!;
    let entries: Array<{ name: string; isDirectory(): boolean }>;
    try {
      entries = readdirSync(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const child = path.join(current, entry.name);
      if (entry.name === 'bin') {
        const candidate = path.join(child, executable);
        if (existsSync(candidate)) return candidate;
      } else {
        stack.push(child);
      }
    }
  }
  return undefined;
}

function findOnPath(executable: string): string | undefined {
  const pathValue = process.env.PATH ?? '';
  const separator = process.platform === 'win32' ? ';' : ':';
  const names = process.platform === 'win32'
    ? [`${executable}.exe`, `${executable}.cmd`, executable]
    : [executable];
  for (const entry of pathValue.split(separator)) {
    if (!entry) continue;
    for (const name of names) {
      const candidate = path.join(entry, name);
      if (existsSync(candidate)) return candidate;
    }
  }
  return undefined;
}

export interface ToolchainOptions {
  javaPath?: string;
  jarPath?: string;
  root?: string;
}

export function resolveToolchain(options: ToolchainOptions = {}): FormalToolchain {
  const root = options.root ?? repositoryRootFromModule();
  const javaPath = options.javaPath
    ?? process.env.EYEGUARD_JAVA
    ?? findJavaUnder(path.join(root, '.tools', 'jre'))
    ?? findOnPath('java');
  const jarPath = options.jarPath
    ?? process.env.EYEGUARD_TLA_JAR
    ?? [path.join(root, '.tools', 'tla2tools.jar'), path.join(root, 'formal', 'tla2tools.jar')]
      .find((candidate) => existsSync(candidate));

  const missing: string[] = [];
  if (!javaPath || !existsSync(javaPath)) missing.push('Java（EYEGUARD_JAVA 或 .tools/jre）');
  if (!jarPath || !existsSync(jarPath)) missing.push('tla2tools.jar（EYEGUARD_TLA_JAR 或 .tools/tla2tools.jar）');

  return {
    available: missing.length === 0,
    ...(javaPath && existsSync(javaPath) ? { javaPath } : {}),
    ...(jarPath && existsSync(jarPath) ? { jarPath } : {}),
    ...(missing.length > 0
      ? { missing: `缺少运行 TLC 所需的 ${missing.join(' 与 ')}；可执行 node scripts/setup-tla.mjs，或设置环境变量。` }
      : {}),
  };
}

export interface RunTlcOptions {
  javaPath: string;
  jarPath: string;
  specPath: string;
  configPath: string;
  metaDir: string;
  cwd: string;
  timeoutMs: number;
}

export function parseTlcOutput(output: string, exitCode: number | null): TlcOutcome {
  const versionMatch = output.match(/TLC2 Version ([\d.]+)/);
  const statsMatch = output.match(/(\d+) states generated, (\d+) distinct states found/);
  const depthMatch = output.match(/depth of the complete state graph search is (\d+)/);
  const stats = {
    ...(statsMatch ? { generatedStates: Number(statsMatch[1]), distinctStates: Number(statsMatch[2]) } : {}),
    ...(depthMatch ? { depth: Number(depthMatch[1]) } : {}),
  };
  const common = {
    ...(versionMatch ? { version: versionMatch[1] } : {}),
    stats,
    exitCode,
  };

  const trace: string[] = [];
  const traceStart = output.indexOf('The behavior up to this point is:');
  if (traceStart >= 0) {
    const tail = output.slice(traceStart + 'The behavior up to this point is:'.length);
    for (const rawLine of tail.split(/\r?\n/)) {
      const line = rawLine.trimEnd();
      if (/^\d+ states generated/.test(line) || /^Finished in /.test(line)) break;
      if (line.trim().length > 0) trace.push(line);
      if (trace.length >= 40) break;
    }
  }

  if (/Model checking completed\. No error has been found\./.test(output)) {
    const count = stats.distinctStates !== undefined ? `，${stats.distinctStates} 个可达状态` : '';
    return { kind: 'pass', reason: `TLC 完成有限模型检查，未找到反例${count}`, trace: [], ...common };
  }

  if (/Error: Deadlock reached\./.test(output)) {
    const finalState = [...trace].reverse().find((line) => /^state = /.test(line.trim()));
    return {
      kind: 'deadlock',
      reason: `TLC 发现死锁：存在可达的非终态没有出边${finalState ? `（最终状态 ${finalState.trim()}）` : ''}`,
      trace,
      ...common,
    };
  }

  const invariantMatch = output.match(/Error: Invariant (\w+) is violated\./);
  if (invariantMatch) {
    return {
      kind: 'invariant_violation',
      reason: `TLC 发现不变量 ${invariantMatch[1]} 的反例`,
      invariant: invariantMatch[1],
      trace,
      ...common,
    };
  }

  if (/TLC threw an unexpected exception|ConfigFileException|Parsing error|Semantic error|Unknown operator|Error: Could not parse/.test(output)) {
    const errorLine = output.split(/\r?\n/).find((line) => /Error|Exception|error/.test(line));
    return {
      kind: 'error',
      reason: `TLC 无法完成模型检查${errorLine ? `：${errorLine.trim()}` : ''}`,
      trace,
      ...common,
    };
  }

  return {
    kind: 'error',
    reason: `TLC 未给出可识别的成功或反例结论（退出码 ${exitCode ?? '未知'}）`,
    trace,
    ...common,
  };
}

export function runTlc(options: RunTlcOptions): Promise<TlcOutcome> {
  return new Promise((resolve) => {
    const args = [
      '-XX:+UseParallelGC',
      '-cp',
      options.jarPath,
      'tlc2.TLC',
      '-cleanup',
      '-nowarning',
      '-metadir',
      options.metaDir,
      '-config',
      options.configPath,
      options.specPath,
    ];
    const child = spawn(options.javaPath, args, {
      cwd: options.cwd,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    let settled = false;
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      if (process.platform === 'win32' && child.pid) {
        spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
      } else {
        child.kill('SIGKILL');
      }
    }, options.timeoutMs);

    const collect = (chunk: Buffer): void => {
      output += chunk.toString('utf8');
      if (output.length > 2_000_000) output = output.slice(-2_000_000);
    };
    child.stdout?.on('data', collect);
    child.stderr?.on('data', collect);

    const finish = (code: number | null): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (timedOut) {
        resolve({
          kind: 'timeout',
          reason: `TLC 在 ${options.timeoutMs}ms 内未完成，状态空间可能过大；本次不视为通过`,
          stats: {},
          trace: [],
          exitCode: code,
        });
        return;
      }
      resolve(parseTlcOutput(output, code));
    };

    child.on('error', (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({
        kind: 'error',
        reason: `无法启动 Java/TLC：${error.message}`,
        stats: {},
        trace: [],
        exitCode: null,
      });
    });
    child.on('close', (code) => finish(code));
  });
}
