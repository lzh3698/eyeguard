import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { PNG } from 'pngjs';
import type { BaselineDriftInfo, Config } from '../types.js';
import { compareImages, ImageSizeMismatchError } from '../diff/compare.js';
import {
  baselineImagePath,
  baselineMetaPath,
  baselineRoot,
  baselineSceneDir,
  readBaselineMeta,
  type BaselineMeta,
} from './store.js';
import { readRunResult } from './run-store.js';
import { fileExists, readJson, safeSegment, sha256File, truncate, writeJson } from '../util.js';

const STALE_BASELINE_DAYS = 30;
const DRIFT_SCAN_LIMIT = 60;

export type ImpactAction = 'create' | 'replace' | 'unchanged';
export type BaselineIntegrity = 'ok' | 'missing_meta' | 'missing_image' | 'sha_mismatch';

export interface BaselineImpactWarning {
  code: string;
  message: string;
}

export interface BaselineImpact {
  schema: 'eyeguard.baseline-impact/1';
  project: string;
  scene: string;
  runId: string;
  checkedAt: string;
  action: ImpactAction;
  candidate: {
    image: string;
    sha256: string;
    viewport: [number, number];
  };
  previous: {
    exists: boolean;
    image?: string;
    metaPath?: string;
    approvedAt?: string;
    approvedBy?: string;
    runId?: string;
    viewport?: [number, number];
    metaSha256?: string;
    actualSha256?: string;
    integrity: BaselineIntegrity;
    historyVersions: number;
    approvals: number;
  };
  diff: {
    status: 'no_baseline' | 'compared' | 'size_mismatch' | 'error';
    threshold: number;
    ratio?: number;
    diffPixels?: number;
    totalPixels?: number;
    width?: number;
    height?: number;
    previousSize?: [number, number];
    candidateSize?: [number, number];
    diffImage?: string;
    message?: string;
  };
  drift: BaselineDriftInfo;
  scope: string;
  futureRuns: string;
  verdictImpact: string;
  warnings: BaselineImpactWarning[];
  blocking: string[];
  artifact: string;
}

export interface ApprovalLogEntry extends Partial<BaselineMeta> {
  action?: string;
  forced?: boolean;
  impact?: Record<string, unknown>;
}

export interface BaselineAuditEntry {
  scene: string;
  configured: boolean;
  status: 'approved' | 'missing' | 'meta_missing' | 'image_missing' | 'sha_mismatch';
  image?: string;
  metaPath?: string;
  approvedAt?: string;
  approvedBy?: string;
  runId?: string;
  viewport?: [number, number];
  historyVersions: number;
  approvals: number;
  drift?: BaselineDriftInfo;
  warnings: string[];
}

export interface BaselineAudit {
  schema: 'eyeguard.baseline-audit/1';
  project: string;
  root: string;
  checkedAt: string;
  scenes: BaselineAuditEntry[];
  orphans: BaselineAuditEntry[];
  summary: {
    total: number;
    approved: number;
    missing: number;
    damaged: number;
    driftAlerts: number;
  };
}

function formatPercent(value: number | undefined): string {
  if (typeof value !== 'number' || Number.isNaN(value)) return '未知';
  return `${(value * 100).toFixed(2)}%`;
}

export async function readApprovalLog(config: Config): Promise<ApprovalLogEntry[]> {
  const logPath = path.join(baselineRoot(config), 'approvals.jsonl');
  if (!(await fileExists(logPath))) return [];
  let text: string;
  try {
    text = await readFile(logPath, 'utf8');
  } catch {
    return [];
  }
  const entries: ApprovalLogEntry[] = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const parsed = JSON.parse(line) as unknown;
      // jsonl 里的 null / 数组 / 标量不是审批记录，跳过而不是让后续 entry.action 抛异常。
      if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) continue;
      entries.push(parsed as ApprovalLogEntry);
    } catch {
      // 单行损坏不影响其余审批记录
    }
  }
  return entries;
}

async function countHistoryVersions(config: Config, scene: string): Promise<number> {
  const historyDir = path.join(baselineSceneDir(config, scene), 'history');
  if (!(await fileExists(historyDir))) return 0;
  try {
    const entries = await readdir(historyDir, { withFileTypes: true });
    return entries.filter((entry) => entry.isFile() && entry.name.endsWith('.png')).length;
  } catch {
    return 0;
  }
}

async function countApprovals(config: Config, scene: string): Promise<number> {
  const entries = await readApprovalLog(config);
  return entries.filter((entry) => entry.action === 'approve' && entry.project === config.project && entry.scene === scene).length;
}

export async function pngSize(filePath: string): Promise<[number, number]> {
  const buffer = await readFile(filePath);
  const png = PNG.sync.read(buffer);
  return [png.width, png.height];
}

export async function evaluateSceneDrift(
  config: Config,
  scene: string,
  excludeRunId?: string,
): Promise<BaselineDriftInfo> {
  const alertRuns = config.baseline.driftAlertRuns;
  const threshold = config.diff.pixelThreshold;
  const drift: BaselineDriftInfo = {
    status: 'ok',
    consecutive: 0,
    alertRuns,
    threshold,
    ratios: [],
  };
  const runsDir = path.resolve(config.configDir, '.eyeguard', 'runs');
  if (!(await fileExists(runsDir))) return drift;

  let names: string[];
  try {
    const entries = await readdir(runsDir, { withFileTypes: true });
    names = entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort().reverse().slice(0, DRIFT_SCAN_LIMIT);
  } catch {
    return drift;
  }

  for (const name of names) {
    if (excludeRunId && name === excludeRunId) continue;
    let parsed: unknown;
    try {
      parsed = await readJson<unknown>(path.join(runsDir, name, 'result.json'));
    } catch {
      continue;
    }
    // 合法 JSON 也可能是 null/数组；直接读 parsed.project 会抛 TypeError 让整个基线审计失败。
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) continue;
    const run = parsed as {
      project?: string;
      scenes?: Array<{ name?: string; diff?: { status?: string; ratio?: number } }>;
    };
    if (run.project !== config.project) continue;
    const sceneResult = run.scenes?.find((item) => item.name === scene);
    if (!sceneResult) continue;
    const ratio = sceneResult.diff?.status === 'compared' ? sceneResult.diff.ratio : undefined;
    if (typeof ratio !== 'number') break;
    const nearThreshold = ratio >= threshold * 0.5 && ratio <= threshold;
    if (!nearThreshold) break;
    drift.ratios.push(ratio);
    if (drift.ratios.length >= alertRuns) break;
  }

  drift.consecutive = drift.ratios.length;
  drift.status = drift.consecutive >= alertRuns ? 'alert' : drift.consecutive > 0 ? 'watch' : 'ok';
  return drift;
}

export interface AnalyzeImpactInput {
  config: Config;
  runId: string;
  scene: string;
  force?: boolean;
}

export async function analyzeBaselineImpact(input: AnalyzeImpactInput): Promise<BaselineImpact> {
  const { config, runId, scene, force } = input;
  const run = await readRunResult(config, runId);
  if (run.result.project !== config.project) {
    throw new Error(`该运行属于项目「${run.result.project}」，与配置项目「${config.project}」不一致`);
  }
  const sceneResult = run.result.scenes.find((item) => item.name === scene);
  if (!sceneResult) throw new Error(`运行 ${runId} 中没有场景「${scene}」`);
  const runSceneDir = path.join(run.runDir, 'scenes', safeSegment(scene));
  const candidateAbs = path.join(runSceneDir, 'current.png');
  if (!(await fileExists(candidateAbs))) {
    throw new Error(`该运行没有场景「${scene}」的 current.png 截图`);
  }

  const candidateSha = await sha256File(candidateAbs);
  const candidateSize = await pngSize(candidateAbs);
  const baselineAbs = baselineImagePath(config, scene);
  const metaAbs = baselineMetaPath(config, scene);
  const meta = await readBaselineMeta(config, scene);
  const hasImage = await fileExists(baselineAbs);
  const previousExists = hasImage || meta !== null;

  let integrity: BaselineIntegrity = 'ok';
  let actualSha: string | undefined;
  if (previousExists) {
    if (!meta) integrity = 'missing_meta';
    if (!hasImage) integrity = 'missing_image';
    if (meta && hasImage) {
      actualSha = await sha256File(baselineAbs);
      if (actualSha !== meta.sha256) integrity = 'sha_mismatch';
    }
  }

  const threshold = config.diff.pixelThreshold;
  let diff: BaselineImpact['diff'];
  if (!hasImage) {
    diff = { status: 'no_baseline', threshold };
  } else {
    try {
      const stats = await compareImages({
        baselinePath: baselineAbs,
        currentPath: candidateAbs,
        diffPath: path.join(runSceneDir, 'approval-diff.png'),
        pixelmatchThreshold: config.diff.pixelmatchThreshold,
        ignoreRegions: config.diff.ignoreRegions,
      });
      diff = {
        status: 'compared',
        threshold,
        ratio: stats.ratio,
        diffPixels: stats.diffPixels,
        totalPixels: stats.totalPixels,
        width: stats.width,
        height: stats.height,
        diffImage: path.join(runSceneDir, 'approval-diff.png'),
      };
    } catch (error) {
      if (error instanceof ImageSizeMismatchError) {
        diff = {
          status: 'size_mismatch',
          threshold,
          previousSize: error.baselineSize,
          candidateSize: error.currentSize,
          message: error.message,
        };
      } else {
        diff = {
          status: 'error',
          threshold,
          message: truncate((error as Error).message, 500),
        };
      }
    }
  }

  let action: ImpactAction;
  if (!previousExists) {
    action = 'create';
  } else if (diff.status === 'compared' && diff.diffPixels === 0 && integrity === 'ok') {
    action = 'unchanged';
  } else {
    action = 'replace';
  }

  const drift = await evaluateSceneDrift(config, scene, runId);
  const historyVersions = await countHistoryVersions(config, scene);
  const approvals = await countApprovals(config, scene);

  const warnings: BaselineImpactWarning[] = [];
  if (action === 'create') {
    warnings.push({ code: 'first_baseline', message: '首次建立基线：没有旧基线可比对' });
  }
  if (integrity === 'missing_meta') {
    warnings.push({ code: 'baseline_meta_missing', message: '基线图片存在但缺少 meta.json，无法确认审批记录' });
  }
  if (integrity === 'missing_image') {
    warnings.push({ code: 'baseline_image_missing', message: 'meta.json 存在但 baseline.png 缺失' });
  }
  if (integrity === 'sha_mismatch') {
    warnings.push({ code: 'baseline_sha_mismatch', message: '基线图片哈希与 meta.json 不一致，可能被外部修改；本次批准可修复' });
  }
  if (meta && (meta.viewport[0] !== config.viewport.width || meta.viewport[1] !== config.viewport.height)) {
    warnings.push({
      code: 'viewport_changed',
      message: `基线视口 ${meta.viewport[0]}x${meta.viewport[1]} 与当前配置视口 ${config.viewport.width}x${config.viewport.height} 不一致`,
    });
  }
  if (diff.status === 'size_mismatch') {
    warnings.push({ code: 'size_mismatch', message: diff.message ?? '基线截图与候选截图尺寸不一致' });
  }
  if (diff.status === 'error') {
    warnings.push({ code: 'diff_error', message: diff.message ?? '基线比对失败' });
  }
  if (diff.status === 'compared' && typeof diff.ratio === 'number' && diff.ratio > threshold) {
    warnings.push({
      code: 'large_change',
      message: `候选截图与现有基线差异 ${formatPercent(diff.ratio)}，超过阈值 ${formatPercent(threshold)}；批准后这些变化将成为新基准`,
    });
  }
  if (action === 'unchanged') {
    warnings.push({ code: 'no_visual_change', message: '候选截图与现有基线完全一致，批准只刷新审批记录' });
  }
  if (sceneResult.verdict === 'blocked') {
    warnings.push({ code: 'scene_blocked', message: '该场景当前为「阻断」，默认拒绝批准' });
  }
  if (drift.status === 'alert') {
    warnings.push({
      code: 'drift_alert',
      message: `最近连续 ${drift.consecutive} 次差异接近阈值（${drift.ratios.map(formatPercent).join('、')}），建议治理基线`,
    });
  } else if (drift.status === 'watch') {
    warnings.push({
      code: 'drift_watch',
      message: `最近连续 ${drift.consecutive} 次差异接近阈值（${drift.ratios.map(formatPercent).join('、')}），请关注基线漂移`,
    });
  }
  if (meta?.approvedAt) {
    const ageDays = (Date.now() - Date.parse(meta.approvedAt)) / 86400000;
    if (Number.isFinite(ageDays) && ageDays > STALE_BASELINE_DAYS) {
      warnings.push({
        code: 'stale_baseline',
        message: `现有基线已批准 ${Math.floor(ageDays)} 天，超过 ${STALE_BASELINE_DAYS} 天，建议重新确认`,
      });
    }
  }

  const blocking: string[] = [];
  if (sceneResult.verdict === 'blocked' && !force) {
    blocking.push('该场景当前为「阻断」，拒绝批准基线；确认截图无误可显式使用 force');
  }

  const verdictImpact = sceneResult.verdict === 'blocked'
    ? '当前运行该场景为阻断；批准只清除基线与差异相关的复核原因，断言、探针等其它阻断原因仍会保留。'
    : sceneResult.verdict === 'needs_review'
      ? '当前运行该场景为需复核；批准后基线相关的复核原因会消失，其它原因仍会保留。'
      : '当前运行该场景已可发布；批准不改变本次结论，只影响后续运行的比对基准。';

  const futureRuns = action === 'create'
    ? `下一次运行将以本次截图作为「${scene}」的比对基准（差异阈值 ${formatPercent(threshold)}）。`
    : action === 'unchanged'
      ? '截图与现有基线一致；批准只刷新审批记录，不改变比对基准。'
      : `下一次运行将用本次截图替换旧基线；与旧基线的 ${formatPercent(diff.ratio)} 差异不再触发基线告警。`;

  const artifact = path.join(runSceneDir, 'baseline-impact.json');
  const impact: BaselineImpact = {
    schema: 'eyeguard.baseline-impact/1',
    project: config.project,
    scene,
    runId,
    checkedAt: new Date().toISOString(),
    action,
    candidate: {
      image: candidateAbs,
      sha256: candidateSha,
      viewport: candidateSize,
    },
    previous: {
      exists: previousExists,
      image: hasImage ? baselineAbs : undefined,
      metaPath: meta ? metaAbs : undefined,
      approvedAt: meta?.approvedAt,
      approvedBy: meta?.approvedBy,
      runId: meta?.runId,
      viewport: meta?.viewport,
      metaSha256: meta?.sha256,
      actualSha256: actualSha,
      integrity,
      historyVersions,
      approvals,
    },
    diff,
    drift,
    scope: `仅影响场景「${scene}」后续运行的基线比对；项目「${config.project}」内其它场景基线不受影响。`,
    futureRuns,
    verdictImpact,
    warnings,
    blocking,
    artifact,
  };
  await writeJson(artifact, impact);
  return impact;
}

export function summarizeImpactForLog(impact: BaselineImpact): Record<string, unknown> {
  return {
    action: impact.action,
    diffStatus: impact.diff.status,
    diffRatio: impact.diff.ratio ?? null,
    diffPixels: impact.diff.diffPixels ?? null,
    threshold: impact.diff.threshold,
    previousSha256: impact.previous.metaSha256 ?? impact.previous.actualSha256 ?? null,
    previousApprovedAt: impact.previous.approvedAt ?? null,
    previousRunId: impact.previous.runId ?? null,
    integrity: impact.previous.integrity,
    historyVersions: impact.previous.historyVersions,
    approvals: impact.previous.approvals,
    driftStatus: impact.drift.status,
    driftConsecutive: impact.drift.consecutive,
    warnings: impact.warnings.map((item) => item.code),
    blocking: impact.blocking,
  };
}

async function auditScene(config: Config, scene: string, configured: boolean): Promise<BaselineAuditEntry> {
  const imageAbs = baselineImagePath(config, scene);
  const meta = await readBaselineMeta(config, scene);
  const hasImage = await fileExists(imageAbs);
  const historyVersions = await countHistoryVersions(config, scene);
  const approvals = await countApprovals(config, scene);
  const warnings: string[] = [];
  let status: BaselineAuditEntry['status'];
  let actualSha: string | undefined;

  if (!hasImage && !meta) {
    status = 'missing';
    if (configured) warnings.push('missing_baseline');
  } else if (!meta) {
    status = 'meta_missing';
    warnings.push('baseline_meta_missing');
  } else if (!hasImage) {
    status = 'image_missing';
    warnings.push('baseline_image_missing');
  } else {
    actualSha = await sha256File(imageAbs);
    if (actualSha !== meta.sha256) {
      status = 'sha_mismatch';
      warnings.push('baseline_sha_mismatch');
    } else {
      status = 'approved';
    }
  }

  let drift: BaselineDriftInfo | undefined;
  if (hasImage) {
    drift = await evaluateSceneDrift(config, scene);
    if (drift.status === 'alert') warnings.push('drift_alert');
    else if (drift.status === 'watch') warnings.push('drift_watch');
  }

  return {
    scene,
    configured,
    status,
    image: hasImage ? imageAbs : undefined,
    metaPath: meta ? baselineMetaPath(config, scene) : undefined,
    approvedAt: meta?.approvedAt,
    approvedBy: meta?.approvedBy,
    runId: meta?.runId,
    viewport: meta?.viewport,
    historyVersions,
    approvals,
    drift,
    warnings,
  };
}

export async function auditBaselines(config: Config): Promise<BaselineAudit> {
  const projectDir = path.join(baselineRoot(config), config.project);
  const jointScenes = config.joint.scenarios.flatMap((scenario) =>
    scenario.channels.flatMap((channel) => channel.scenes));
  const configuredScenes = [...config.scenes, ...jointScenes];
  const scenes: BaselineAuditEntry[] = [];
  for (const scene of configuredScenes) {
    scenes.push(await auditScene(config, scene.name, true));
  }

  const configured = new Set(configuredScenes.map((scene) => scene.name));
  const orphans: BaselineAuditEntry[] = [];
  if (await fileExists(projectDir)) {
    try {
      const entries = await readdir(projectDir, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isDirectory() || configured.has(entry.name)) continue;
        orphans.push(await auditScene(config, entry.name, false));
      }
    } catch {
      // 基线目录不可读时按无孤儿处理
    }
  }

  return {
    schema: 'eyeguard.baseline-audit/1',
    project: config.project,
    root: baselineRoot(config),
    checkedAt: new Date().toISOString(),
    scenes,
    orphans,
    summary: {
      total: scenes.length,
      approved: scenes.filter((entry) => entry.status === 'approved').length,
      missing: scenes.filter((entry) => entry.status === 'missing').length,
      damaged: scenes.filter((entry) => entry.status !== 'approved' && entry.status !== 'missing').length,
      driftAlerts: scenes.filter((entry) => entry.drift?.status === 'alert').length,
    },
  };
}
