// E-205 内置形式化模型：三态聚合与权限门禁模型统一执行/降级处理（独立模块便于单测覆盖）。
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { FormalCheck, FormalToolchain, TlcOutcome, TlcOutcomeKind, TlcStats } from './types.js';
import { truncate } from '../util.js';

export interface BuiltinModelSpec {
  id: string;
  moduleName: string;
  title: string;
  unavailableLabel: string;
}

export const BUILTIN_MODELS: BuiltinModelSpec[] = [
  {
    id: 'builtin-verdict',
    moduleName: 'VerdictAggregation',
    title: '三态聚合模型：不存在 blocked→pass 的假通过',
    unavailableLabel: '内置模型不可用',
  },
  {
    id: 'builtin-permission',
    moduleName: 'PermissionGate',
    title: '权限模型：默认拒绝且不存在匿名越权放行',
    unavailableLabel: '内置权限模型不可用',
  },
];

export interface BuiltinTlcOutcome {
  kind: TlcOutcomeKind;
  reason: string;
  version?: string;
  stats: TlcStats;
  trace: string[];
}

export interface RunBuiltinModelsOptions {
  root: string;
  dir: string;
  timeoutMs: number;
  toolchain: FormalToolchain;
  runOneTla: (
    toolchain: FormalToolchain,
    checkDir: string,
    specPath: string,
    configPath: string,
    timeoutMs: number,
  ) => Promise<BuiltinTlcOutcome>;
}

export async function copyBuiltinSpec(root: string, targetDir: string, moduleName = 'VerdictAggregation'): Promise<{ specPath: string; configPath: string }> {
  const sourceSpec = path.join(root, 'formal', `${moduleName}.tla`);
  const sourceConfig = path.join(root, 'formal', `${moduleName}.cfg`);
  const spec = await readFile(sourceSpec, 'utf8');
  const config = await readFile(sourceConfig, 'utf8');
  const specPath = path.join(targetDir, `${moduleName}.tla`);
  const configPath = path.join(targetDir, `${moduleName}.cfg`);
  await writeFile(specPath, spec, 'utf8');
  await writeFile(configPath, config, 'utf8');
  return { specPath, configPath };
}

export async function runBuiltinModels(options: RunBuiltinModelsOptions): Promise<{ checks: FormalCheck[]; reasons: string[] }> {
  const checks: FormalCheck[] = [];
  const reasons: string[] = [];
  for (const spec of BUILTIN_MODELS) {
    const checkDir = path.join(options.dir, `builtin-${spec.moduleName === 'VerdictAggregation' ? 'verdict' : 'permission'}`);
    await mkdir(checkDir, { recursive: true });
    try {
      const paths = await copyBuiltinSpec(options.root, checkDir, spec.moduleName);
      const outcome = await options.runOneTla(options.toolchain, checkDir, paths.specPath, paths.configPath, options.timeoutMs);
      options.toolchain.tlcVersion = outcome.version ?? options.toolchain.tlcVersion;
      const check: FormalCheck = {
        id: spec.id,
        title: spec.title,
        source: 'builtin',
        status: outcome.kind === 'pass' ? 'pass' : 'blocked',
        reason: outcome.reason,
        moduleName: spec.moduleName,
        stats: outcome.stats,
        ...(outcome.trace.length > 0 ? { trace: outcome.trace } : {}),
      };
      checks.push(check);
      if (check.status !== 'pass') reasons.push(`${check.title}：${check.reason}`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const check: FormalCheck = {
        id: spec.id,
        title: spec.title,
        source: 'builtin',
        status: 'blocked',
        reason: `${spec.unavailableLabel}：${truncate(message, 300)}`,
      };
      checks.push(check);
      reasons.push(check.reason);
    }
  }
  return { checks, reasons };
}
