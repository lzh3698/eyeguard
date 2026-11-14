import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { loadConfig } from '../config/load.js';
import { runProject } from '../run.js';
import { approveSceneBaseline, readRunResult } from '../baseline/approve.js';
import type { Config, RunResult } from '../types.js';
import { fileExists, truncate } from '../util.js';

const VERSION = '0.2.0';

function toolText(payload: unknown): { content: Array<{ type: 'text'; text: string }> } {
  return { content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }] };
}

function toolError(error: unknown): { content: Array<{ type: 'text'; text: string }>; isError: true } {
  return {
    content: [{ type: 'text', text: `错误：${(error as Error).message}` }],
    isError: true,
  };
}

function summarizeRun(result: RunResult, runDir: string): Record<string, unknown> {
  const issues = result.scenes.flatMap((scene) => scene.checks
    .filter((check) => check.status === 'fail')
    .map((check) => ({
      scene: scene.name,
      check_id: check.id,
      type: check.type,
      description: check.description,
      detail: truncate(check.detail ?? '', 300),
      severity: check.severity ?? null,
    })))
    .slice(0, 10);

  const evidence = result.scenes.map((scene) => ({
    scene: scene.name,
    verdict: scene.verdict,
    current: scene.currentImage ? path.join(runDir, scene.currentImage) : null,
    baseline: scene.diff.baselineImage ? path.join(runDir, scene.diff.baselineImage) : null,
    diff: scene.diff.diffImage ? path.join(runDir, scene.diff.diffImage) : null,
  }));

  return {
    run_id: result.runId,
    project: result.project,
    verdict: result.verdict,
    verdict_label: result.verdictLabel,
    summary: {
      scenes: {
        total: result.summary.sceneCount,
        passed: result.summary.passed,
        needs_review: result.summary.needsReview,
        blocked: result.summary.blocked,
      },
      deterministic_failures: result.summary.deterministicFailures,
      vision_failures: result.summary.visionFailures,
      visual_conflicts: result.summary.visualConflicts,
      unknown: result.summary.unknown,
      uncompiled: result.summary.uncompiled,
    },
    reasons: result.reasons.slice(0, 8).map((reason) => truncate(reason, 400)),
    top_issues: issues,
    coverage: {
      passed: result.coverage.passed,
      missing_scenes: result.coverage.missingScenes,
      missing_check_types: result.coverage.missingCheckTypes,
      missing_states: result.coverage.missingStates,
    },
    risk: {
      passed: result.risk.passed,
      reasons: result.risk.reasons,
    },
    vision: {
      enabled: result.vision.enabled,
      checks: result.summary.visionChecks,
      conflicts: result.vision.conflicts,
      cached_calls: result.vision.cachedCalls,
      cost_usd: result.vision.costUsd ?? null,
    },
    artifacts: {
      report_html: path.join(runDir, 'report.html'),
      report_md: path.join(runDir, 'report.md'),
      result_json: path.join(runDir, 'result.json'),
    },
    evidence,
  };
}

async function resolveConfig(defaultConfig: Config, project?: string): Promise<Config> {
  if (!project || project === defaultConfig.project) return defaultConfig;
  const hasPathHint = /[\\/]/.test(project) || /\.ya?ml$/i.test(project);
  if (hasPathHint) {
    return loadConfig(path.resolve(process.cwd(), project));
  }
  const nested = path.resolve(process.cwd(), project, 'eyeguard.yaml');
  if (await fileExists(nested)) return loadConfig(nested);
  throw new Error(
    `找不到项目「${project}」：请传 eyeguard.yaml 路径，或当前配置中的项目名「${defaultConfig.project}」`,
  );
}

async function latestRunForScene(config: Config, scene: string): Promise<string> {
  const runsDir = path.resolve(config.configDir, '.eyeguard', 'runs');
  if (!(await fileExists(runsDir))) throw new Error('还没有任何运行记录');
  const entries = await readdir(runsDir, { withFileTypes: true });
  const candidates: Array<{ runId: string; createdAt: string }> = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    try {
      const { result } = await readRunResult(config, entry.name);
      if (result.scenes.some((item) => item.name === scene)) {
        candidates.push({ runId: result.runId, createdAt: result.createdAt });
      }
    } catch {
      // 跳过损坏或不完整的运行目录
    }
  }
  candidates.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const latest = candidates[0];
  if (!latest) throw new Error(`找不到包含场景「${scene}」的运行记录`);
  return latest.runId;
}

export async function startMcpServer(options: { configPath: string }): Promise<void> {
  const defaultConfig = await loadConfig(options.configPath);
  const server = new McpServer({ name: 'eyeguard', version: VERSION });

  let queue: Promise<unknown> = Promise.resolve();
  const serialize = <T>(task: () => Promise<T>): Promise<T> => {
    const next = queue.then(task, task);
    queue = next.then(() => undefined, () => undefined);
    return next;
  };

  server.registerTool(
    'run_check',
    {
      title: '运行预设场景检查',
      description: '运行 EyeGuard 预设场景，返回三态结论、阻断原因、问题摘要和报告路径。不返回完整日志。',
      inputSchema: {
        project: z.string().optional().describe('项目名或 eyeguard.yaml 路径；省略则使用 MCP 启动时的配置'),
        scene: z.string().optional().describe('只运行指定场景'),
      },
    },
    async ({ project, scene }) => {
      try {
        const config = await resolveConfig(defaultConfig, project);
        const { result, runDir } = await serialize(() => runProject(config, {
          sceneName: scene,
          onProgress: (message) => console.error(`[eyeguard] ${message}`),
        }));
        return toolText(summarizeRun(result, runDir));
      } catch (error) {
        return toolError(error);
      }
    },
  );

  server.registerTool(
    'get_report',
    {
      title: '读取运行报告摘要',
      description: '按 run_id 返回人话摘要、三态结论、阻断原因、覆盖率、风险预算和证据路径。',
      inputSchema: {
        run_id: z.string().describe('运行 ID（eyeguard list 可查看）'),
      },
    },
    async ({ run_id }) => {
      try {
        const { result, runDir } = await readRunResult(defaultConfig, run_id);
        return toolText(summarizeRun(result, runDir));
      } catch (error) {
        return toolError(error);
      }
    },
  );

  server.registerTool(
    'approve_baseline',
    {
      title: '人工批准基线',
      description: '把指定运行（默认最近一次包含该场景的运行）的截图批准为新基线。被阻断的场景默认拒绝。',
      inputSchema: {
        scene: z.string().describe('场景名'),
        run_id: z.string().optional().describe('运行 ID；省略则使用最近一次包含该场景的运行'),
        project: z.string().optional().describe('项目名或配置路径；省略则使用 MCP 启动时的配置'),
        force: z.boolean().optional().describe('即使场景被阻断也批准（不推荐）'),
      },
    },
    async ({ scene, run_id, project, force }) => {
      try {
        const config = await resolveConfig(defaultConfig, project);
        const resolvedRunId = run_id ?? await latestRunForScene(config, scene);
        const approved = await approveSceneBaseline({ config, runId: resolvedRunId, scene, force });
        return toolText({
          ok: true,
          run_id: approved.runId,
          scene: approved.scene,
          approved_at: approved.meta.approvedAt,
          approved_by: approved.meta.approvedBy,
          baseline: path.join(config.configDir, config.baseline.dir, config.project, scene, 'baseline.png'),
        });
      } catch (error) {
        return toolError(error);
      }
    },
  );

  server.registerTool(
    'list_projects',
    {
      title: '列出已配置项目',
      description: '列出当前 MCP 配置对应的项目、场景、视觉支持状态和最近运行数。',
      inputSchema: {},
    },
    async () => {
      try {
        const runsDir = path.resolve(defaultConfig.configDir, '.eyeguard', 'runs');
        let runCount = 0;
        if (await fileExists(runsDir)) {
          const entries = await readdir(runsDir, { withFileTypes: true });
          runCount = entries.filter((entry) => entry.isDirectory()).length;
        }
        return toolText({
          projects: [{
            project: defaultConfig.project,
            config_path: defaultConfig.configPath,
            base_url: defaultConfig.baseUrl,
            scenes: defaultConfig.scenes.map((scene) => scene.name),
            vision_enabled: defaultConfig.vision.enabled,
            vision_providers: defaultConfig.vision.providers.map((provider) => provider.name),
            runs: runCount,
          }],
        });
      } catch (error) {
        return toolError(error);
      }
    },
  );

  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error(`EyeGuard MCP 已启动：${defaultConfig.project}（${defaultConfig.configPath}）`);
}
