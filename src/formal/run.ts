import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

import type { Config, StateMachineTemplateConfig } from '../types.js';
import { createRunDirectory, nowIso, relativeTo, safeSegment, truncate } from '../util.js';
import { renderFormalMarkdown, renderFormalConsole } from './report.js';
import { generateStateMachineTla } from './tla.js';
import { repositoryRootFromModule, resolveToolchain, runTlc } from './tlc.js';
import {
  FORMAL_BOUNDARY,
  FORMAL_SCHEMA,
  type FormalCheck,
  type FormalReport,
  type FormalStateMachineModel,
  type FormalToolchain,
} from './types.js';

export interface FormalRunOptions {
  specPaths?: string[];
  builtin?: boolean;
  stateMachine?: boolean;
  only?: string;
  timeoutMs?: number;
  javaPath?: string;
  jarPath?: string;
}

interface StateMachineEntry {
  id: string;
  title: string;
  scene: string;
  model: FormalStateMachineModel;
}

function collectStateMachines(config: Config): StateMachineEntry[] {
  const entries: StateMachineEntry[] = [];
  const pushScene = (scene: { name: string; templates?: unknown }): void => {
    const templates = (scene.templates ?? []) as StateMachineTemplateConfig[];
    for (const [index, template] of templates.entries()) {
      if (template.kind !== 'state_machine') continue;
      const title = `状态机 ${scene.name}/${index + 1}${template.description ? `：${template.description}` : ''}`;
      entries.push({
        id: `sm-${safeSegment(scene.name)}-${index + 1}`,
        title,
        scene: scene.name,
        model: {
          name: title,
          transitions: template.transitions,
          ...(template.initial ? { initial: template.initial } : {}),
          ...(template.terminal ? { terminal: template.terminal } : {}),
        },
      });
    }
  };

  for (const scene of config.scenes) pushScene(scene);
  for (const scenario of config.joint?.scenarios ?? []) {
    for (const channel of scenario.channels) {
      for (const scene of channel.scenes) pushScene(scene);
    }
  }
  return entries;
}

type FormalCheckStatusValue = FormalCheck['status'];

function combineChecks(checks: FormalCheck[]): FormalReport['verdict'] {
  if (checks.some((check) => check.status === 'blocked')) return 'blocked';
  if (checks.some((check) => check.status === 'needs_review')) return 'needs_review';
  return 'pass';
}

export function formalExitCode(report: FormalReport): number {
  if (report.verdict === 'pass') return 0;
  if (report.verdict === 'needs_review') return 1;
  return 2;
}

async function copyBuiltinSpec(root: string, targetDir: string): Promise<{ specPath: string; configPath: string }> {
  const sourceSpec = path.join(root, 'formal', 'VerdictAggregation.tla');
  const sourceConfig = path.join(root, 'formal', 'VerdictAggregation.cfg');
  const spec = await readFile(sourceSpec, 'utf8');
  const config = await readFile(sourceConfig, 'utf8');
  const specPath = path.join(targetDir, 'VerdictAggregation.tla');
  const configPath = path.join(targetDir, 'VerdictAggregation.cfg');
  await writeFile(specPath, spec, 'utf8');
  await writeFile(configPath, config, 'utf8');
  return { specPath, configPath };
}

async function runOneTla(
  toolchain: FormalToolchain,
  checkDir: string,
  specPath: string,
  configPath: string,
  timeoutMs: number,
): Promise<Awaited<ReturnType<typeof runTlc>>> {
  if (!toolchain.javaPath || !toolchain.jarPath) {
    throw new Error(toolchain.missing ?? 'TLC 工具链不可用');
  }
  const metaDir = path.join(checkDir, 'states');
  await mkdir(metaDir, { recursive: true });
  return runTlc({
    javaPath: toolchain.javaPath,
    jarPath: toolchain.jarPath,
    specPath,
    configPath,
    metaDir,
    cwd: checkDir,
    timeoutMs,
  });
}

export async function runFormalCheck(config: Config, options: FormalRunOptions = {}): Promise<FormalReport> {
  const timeoutMs = Math.min(Math.max(options.timeoutMs ?? 120_000, 1_000), 3_600_000);
  const root = repositoryRootFromModule();
  const toolchain = resolveToolchain({
    ...(options.javaPath ? { javaPath: options.javaPath } : {}),
    ...(options.jarPath ? { jarPath: options.jarPath } : {}),
    root,
  });
  const { dir } = await createRunDirectory(config.configDir, '.eyguard/formal', 'formal');
  const checks: FormalCheck[] = [];
  const reasons: string[] = [];

  if (!toolchain.available) {
    checks.push({
      id: 'toolchain',
      title: 'TLA+ / TLC 工具链',
      source: 'builtin',
      status: 'blocked',
      reason: toolchain.missing ?? 'TLC 工具链不可用',
    });
    reasons.push(checks[0]!.reason);
  } else {
    if (options.builtin !== false) {
      const builtinDir = path.join(dir, 'builtin-verdict');
      await mkdir(builtinDir, { recursive: true });
      try {
        const paths = await copyBuiltinSpec(root, builtinDir);
        const outcome = await runOneTla(toolchain, builtinDir, paths.specPath, paths.configPath, timeoutMs);
        toolchain.tlcVersion = outcome.version ?? toolchain.tlcVersion;
        const check: FormalCheck = {
          id: 'builtin-verdict',
          title: '三态聚合模型：不存在 blocked→pass 的假通过',
          source: 'builtin',
          status: outcome.kind === 'pass' ? 'pass' : 'blocked',
          reason: outcome.reason,
          moduleName: 'VerdictAggregation',
          stats: outcome.stats,
          ...(outcome.trace.length > 0 ? { trace: outcome.trace } : {}),
        };
        checks.push(check);
        if (check.status !== 'pass') reasons.push(`${check.title}：${check.reason}`);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        checks.push({
          id: 'builtin-verdict',
          title: '三态聚合模型：不存在 blocked→pass 的假通过',
          source: 'builtin',
          status: 'blocked',
          reason: `内置模型不可用：${truncate(message, 300)}`,
        });
        reasons.push(checks[checks.length - 1]!.reason);
      }
    }

    if (options.stateMachine !== false) {
      const entries = collectStateMachines(config).filter((entry) => (
        !options.only || entry.title.includes(options.only) || entry.scene.includes(options.only)
      ));
      for (const entry of entries) {
        const checkDir = path.join(dir, safeSegment(entry.id));
        await mkdir(checkDir, { recursive: true });
        try {
          const generated = generateStateMachineTla(entry.model, `EyeGuard_${safeSegment(entry.id).replace(/[^A-Za-z0-9_]/g, '_')}`);
          const specPath = path.join(checkDir, `${generated.moduleName}.tla`);
          const configPath = path.join(checkDir, `${generated.moduleName}.cfg`);
          await writeFile(specPath, generated.spec, 'utf8');
          await writeFile(configPath, generated.config, 'utf8');
          const outcome = await runOneTla(toolchain, checkDir, specPath, configPath, timeoutMs);
          const findings = [...generated.analysis.reviewReasons];
          let status: FormalCheckStatusValue = outcome.kind === 'pass' ? 'pass' : 'blocked';
          let reason = outcome.reason;
          if (outcome.kind === 'pass' && findings.length > 0) {
            status = 'needs_review';
            reason = `${outcome.reason}；但模型存在需确认项：${findings.join('；')}`;
          }
          if (outcome.kind === 'pass' && outcome.stats.distinctStates !== undefined
            && outcome.stats.distinctStates < generated.analysis.states.length) {
            status = 'needs_review';
            const gap = `TLC 仅到达 ${outcome.stats.distinctStates}/${generated.analysis.states.length} 个声明状态`;
            findings.push(gap);
            reason = `${outcome.reason}；${gap}`;
          }
          const check: FormalCheck = {
            id: entry.id,
            title: entry.title,
            source: 'state_machine',
            status,
            reason,
            moduleName: generated.moduleName,
            declaredStates: generated.analysis.states.length,
            stats: outcome.stats,
            ...(findings.length > 0 ? { findings } : {}),
            ...(outcome.trace.length > 0 ? { trace: outcome.trace } : {}),
          };
          checks.push(check);
          if (status !== 'pass') reasons.push(`${check.title}：${check.reason}`);
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          const check: FormalCheck = {
            id: entry.id,
            title: entry.title,
            source: 'state_machine',
            status: 'blocked',
            reason: `无法生成或运行状态机模型：${truncate(message, 300)}`,
          };
          checks.push(check);
          reasons.push(`${check.title}：${check.reason}`);
        }
      }
    }

    for (const specPathInput of options.specPaths ?? []) {
      const specPath = path.resolve(config.configDir, specPathInput);
      const configPath = specPath.replace(/\.tla$/i, '.cfg');
      const checkDir = path.join(dir, `spec-${safeSegment(path.basename(specPath, path.extname(specPath)))}`);
      await mkdir(checkDir, { recursive: true });
      const id = `spec-${safeSegment(path.basename(specPath, path.extname(specPath)))}`;
      try {
        const sourceSpec = await readFile(specPath, 'utf8');
        const sourceConfig = await readFile(configPath, 'utf8');
        const moduleMatch = sourceSpec.match(/^\s*----\s*MODULE\s+([A-Za-z0-9_]+)\s*----/m);
        const moduleName = moduleMatch?.[1]
          ?? path.basename(specPath, path.extname(specPath)).replace(/[^A-Za-z0-9_]/g, '_');
        const localSpec = path.join(checkDir, `${moduleName}.tla`);
        const localConfig = path.join(checkDir, `${moduleName}.cfg`);
        await writeFile(localSpec, sourceSpec, 'utf8');
        await writeFile(localConfig, sourceConfig, 'utf8');
        const outcome = await runOneTla(toolchain, checkDir, localSpec, localConfig, timeoutMs);
        const check: FormalCheck = {
          id,
          title: `外部 TLA+ 模型 ${path.basename(specPath)}`,
          source: 'tla_file',
          status: outcome.kind === 'pass' ? 'pass' : 'blocked',
          reason: outcome.reason,
          stats: outcome.stats,
          ...(outcome.trace.length > 0 ? { trace: outcome.trace } : {}),
        };
        checks.push(check);
        if (check.status !== 'pass') reasons.push(`${check.title}：${check.reason}`);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        const check: FormalCheck = {
          id,
          title: `外部 TLA+ 模型 ${path.basename(specPath)}`,
          source: 'tla_file',
          status: 'blocked',
          reason: `无法读取 .tla/.cfg 或运行 TLC：${truncate(message, 300)}`,
        };
        checks.push(check);
        reasons.push(`${check.title}：${check.reason}`);
      }
    }
  }

  if (checks.length === 0) {
    checks.push({
      id: 'nothing-to-check',
      title: '形式化检查',
      source: 'builtin',
      status: 'blocked',
      reason: '没有可运行的模型：内置模型与状态机生成均被关闭，且未提供 --spec',
    });
    reasons.push(checks[0]!.reason);
  }

  const verdict = combineChecks(checks);
  const report: FormalReport = {
    schema: FORMAL_SCHEMA,
    version: 1,
    project: config.project,
    generatedAt: nowIso(),
    toolchain,
    boundary: FORMAL_BOUNDARY,
    checks,
    verdict,
    reasons,
    artifacts: {
      dir: relativeTo(config.configDir, dir),
      json: relativeTo(config.configDir, path.join(dir, 'formal.json')),
      markdown: relativeTo(config.configDir, path.join(dir, 'formal.md')),
    },
  };
  await writeFile(path.join(dir, 'formal.json'), JSON.stringify(report, null, 2), 'utf8');
  await writeFile(path.join(dir, 'formal.md'), renderFormalMarkdown(report), 'utf8');
  return report;
}

export { renderFormalConsole };
