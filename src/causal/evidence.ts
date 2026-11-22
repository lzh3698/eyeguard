import type {
  CausalObservation,
  CausalSeam,
  CausalSystem,
  ExploreResult,
  ProjectType,
  SceneResult,
} from '../types.js';
import { truncate } from '../util.js';

export interface SeamDef {
  seam: CausalSeam;
  label: string;
  core: CausalSystem[];
  allowed: CausalSystem[];
}

export const SEAM_DEFS: SeamDef[] = [
  { seam: 'ui_network', label: '页面 ↔ 网络层', core: ['ui', 'network'], allowed: ['ui', 'network', 'check'] },
  { seam: 'ui_state', label: '页面显示 ↔ 断言状态', core: ['ui', 'check'], allowed: ['ui', 'check', 'desktop'] },
  { seam: 'api_contract', label: '接口响应 ↔ 契约断言', core: ['api', 'check'], allowed: ['api', 'check', 'network'] },
  { seam: 'cli_filesystem', label: '命令输出 ↔ 文件落盘', core: ['cli', 'filesystem'], allowed: ['cli', 'filesystem', 'check'] },
  { seam: 'perf_metric', label: '压测指标 ↔ 性能断言', core: ['perf', 'check'], allowed: ['perf', 'check', 'api'] },
  { seam: 'embedded_timing', label: '设备时序 ↔ 夹具/协议断言', core: ['embedded', 'check'], allowed: ['embedded', 'fixture', 'check'] },
  { seam: 'probe_visual', label: '引擎探针 ↔ 画面/游历', core: ['probe', 'ui'], allowed: ['probe', 'ui', 'check'] },
  { seam: 'desktop_state', label: '桌面控件 ↔ 断言状态', core: ['desktop', 'check'], allowed: ['desktop', 'check', 'ui'] },
];

export const SEAM_LABELS: Record<CausalSeam, string> = Object.fromEntries(
  SEAM_DEFS.map((def) => [def.seam, def.label]),
) as Record<CausalSeam, string>;

export function seamDef(seam: CausalSeam): SeamDef {
  const found = SEAM_DEFS.find((def) => def.seam === seam);
  if (!found) throw new Error(`未知接缝：${seam}`);
  return found;
}

export interface SeamEvidence {
  seam: CausalSeam;
  label: string;
  systems: CausalSystem[];
  ids: Partial<Record<CausalSystem, string[]>>;
}

export interface EvidencePack {
  observations: CausalObservation[];
  seams: SeamEvidence[];
}

const SYSTEM_LABELS: Record<CausalSystem, string> = {
  ui: '页面/视觉',
  network: '网络',
  api: '接口',
  check: '断言',
  cli: '命令',
  filesystem: '文件',
  library: '库测试',
  perf: '压测',
  embedded: '设备',
  fixture: 'HIL 夹具',
  probe: '引擎探针',
  desktop: '桌面',
};

export function systemLabel(system: CausalSystem): string {
  return SYSTEM_LABELS[system] ?? system;
}

interface Draft {
  system: CausalSystem;
  scene?: string;
  kind: string;
  bad: boolean;
  summary: string;
  artifact?: string;
}

const MAX_CHECKS = 30;
const MAX_CONSOLE = 5;
const MAX_PAGE_ERRORS = 5;
const MAX_NETWORK = 5;
const MAX_REQUESTS = 15;
const MAX_EXECS = 10;
const MAX_LIBRARY = 8;
const MAX_PERF = 8;
const MAX_FRAMES = 12;
const MAX_HIL = 10;
const MAX_PROBES = 8;
const MAX_TRAVERSALS = 6;
const MAX_TEMPORAL = 6;
const MAX_FINDINGS = 15;
const MAX_DESKTOP_CONTROLS = 6;

function sceneSystem(type: ProjectType): CausalSystem {
  if (type === 'web') return 'ui';
  if (type === 'game2d' || type === 'game3d') return 'probe';
  if (type === 'desktop') return 'desktop';
  if (type === 'library') return 'library';
  return type;
}

function collectScene(drafts: Draft[], scene: SceneResult, errorSystem: CausalSystem): void {
  if (scene.error) {
    drafts.push({
      system: errorSystem,
      scene: scene.name,
      kind: 'scene_error',
      bad: true,
      summary: `场景执行失败：${truncate(scene.error, 200)}`,
    });
  }

  let checks = 0;
  for (const check of scene.checks) {
    if (checks >= MAX_CHECKS) break;
    if (check.status === 'not_run' || check.status === 'not_applicable' || check.status === 'manual') {
      continue;
    }
    if (check.type === 'subjective') continue;
    let system: CausalSystem = 'check';
    if (check.type === 'vision') system = 'ui';
    else if (check.type === 'probe') system = 'probe';
    drafts.push({
      system,
      scene: scene.name,
      kind: `${check.type}_check`,
      bad: check.status === 'fail' || check.status === 'uncompiled',
      summary: `[${check.status}] ${check.description}${check.detail ? `：${truncate(check.detail, 160)}` : ''}`,
    });
    checks += 1;
  }

  scene.capture.consoleErrors.slice(0, MAX_CONSOLE).forEach((item) => {
    drafts.push({
      system: 'ui',
      scene: scene.name,
      kind: 'console_error',
      bad: true,
      summary: `控制台错误：${truncate(item.text, 200)}`,
    });
  });
  scene.capture.pageErrors.slice(0, MAX_PAGE_ERRORS).forEach((item) => {
    drafts.push({
      system: 'ui',
      scene: scene.name,
      kind: 'page_error',
      bad: true,
      summary: `页面异常：${truncate(item.text, 200)}`,
    });
  });
  scene.capture.networkFailures.slice(0, MAX_NETWORK).forEach((item) => {
    drafts.push({
      system: 'network',
      scene: scene.name,
      kind: 'network_failure',
      bad: true,
      summary: `${item.status ?? item.errorText ?? '失败'} ${truncate(item.url, 160)}`,
    });
  });

  if (scene.baseline.status === 'mismatch' || scene.baseline.status === 'missing') {
    drafts.push({
      system: 'ui',
      scene: scene.name,
      kind: 'baseline',
      bad: scene.baseline.status === 'mismatch',
      summary: scene.baseline.message ?? `基线${scene.baseline.status === 'missing' ? '缺失' : '不一致'}`,
    });
  } else if (scene.baseline.status === 'candidate') {
    drafts.push({
      system: 'ui',
      scene: scene.name,
      kind: 'baseline',
      bad: false,
      summary: scene.baseline.message ?? '首次运行生成候选基线，等待人工批准',
    });
  }
  if (scene.diff.status === 'compared' && (scene.diff.ratio ?? 0) > scene.diff.threshold) {
    drafts.push({
      system: 'ui',
      scene: scene.name,
      kind: 'diff',
      bad: true,
      summary: `像素差异 ${((scene.diff.ratio ?? 0) * 100).toFixed(3)}% 超过阈值 ${(scene.diff.threshold * 100).toFixed(3)}%`,
    });
  } else if (scene.diff.status === 'size_mismatch' || scene.diff.status === 'error') {
    drafts.push({
      system: 'ui',
      scene: scene.name,
      kind: 'diff',
      bad: true,
      summary: scene.diff.message ?? '像素比对失败',
    });
  }

  scene.recording?.status === 'error' && drafts.push({
    system: 'ui',
    scene: scene.name,
    kind: 'recording_error',
    bad: true,
    summary: `录屏失败：${truncate(scene.recording.reason ?? '未知原因', 200)}`,
  });

  if (scene.temporal) {
    const temporal = scene.temporal;
    if (temporal.status === 'error') {
      drafts.push({
        system: 'ui',
        scene: scene.name,
        kind: 'temporal_error',
        bad: true,
        summary: `帧间检查失败：${truncate(temporal.reason ?? '未知原因', 200)}`,
      });
    }
    for (const anomaly of temporal.anomalies.slice(0, MAX_TEMPORAL)) {
      drafts.push({
        system: 'ui',
        scene: scene.name,
        kind: 'temporal_anomaly',
        bad: true,
        summary: `[${anomaly.severity}] ${truncate(anomaly.description, 200)}`,
      });
    }
  }

  for (const request of (scene.requests ?? []).slice(0, MAX_REQUESTS)) {
    drafts.push({
      system: 'api',
      scene: scene.name,
      kind: 'api_request',
      bad: !request.ok || (request.status ?? 0) >= 400,
      summary: `${request.method} ${truncate(request.url, 120)} → ${request.status ?? request.error ?? '无响应'}（${request.latencyMs}ms）${request.bodyPreview ? `：${truncate(request.bodyPreview.replace(/\s+/g, ' '), 120)}` : ''}`,
      artifact: request.artifact,
    });
  }

  for (const exec of (scene.executions ?? []).slice(0, MAX_EXECS)) {
    drafts.push({
      system: 'cli',
      scene: scene.name,
      kind: 'cli_exec',
      bad: exec.error !== undefined,
      summary: `${truncate(exec.command, 140)} → 退出码 ${exec.exitCode ?? 'null'}${exec.error ? `，${truncate(exec.error, 120)}` : ''}${exec.stdoutPreview ? `；stdout：${truncate(exec.stdoutPreview.replace(/\s+/g, ' '), 100)}` : ''}`,
      artifact: exec.artifact,
    });
    drafts.push({
      system: 'filesystem',
      scene: scene.name,
      kind: 'file_change',
      bad: false,
      summary: exec.changedFiles.length > 0
        ? `检测到 ${exec.changedFiles.length} 个文件变化：${truncate(exec.changedFiles.slice(0, 3).join('、'), 160)}`
        : `未检测到监视文件变化（${truncate(exec.command, 100)}）`,
      artifact: exec.artifact,
    });
  }

  for (const record of (scene.libraryRuns ?? []).slice(0, MAX_LIBRARY)) {
    drafts.push({
      system: 'library',
      scene: scene.name,
      kind: 'library_run',
      bad: record.error !== undefined || record.exitCode !== 0,
      summary: `${truncate(record.command, 140)} → 退出码 ${record.exitCode ?? 'null'}${record.reportError ? `；报告错误：${truncate(record.reportError, 120)}` : ''}`,
      artifact: record.artifact,
    });
  }

  for (const load of (scene.perfLoads ?? []).slice(0, MAX_PERF)) {
    drafts.push({
      system: 'perf',
      scene: scene.name,
      kind: 'perf_load',
      bad: load.error !== undefined || load.failure > 0,
      summary: `${load.name}：${load.rps} rps · p95 ${load.p95Ms}ms · 失败 ${load.failure}/${load.total}${load.error ? `；${truncate(load.error, 120)}` : ''}`,
      artifact: load.artifact,
    });
  }

  if (scene.embedded) {
    for (const frame of scene.embedded.frames.slice(0, MAX_FRAMES)) {
      drafts.push({
        system: 'embedded',
        scene: scene.name,
        kind: 'embedded_frame',
        bad: frame.status !== 'ok',
        summary: `${frame.name} → ${frame.status}${frame.rttMs === undefined ? '' : `（RTT ${frame.rttMs}ms`}${frame.expectWithinMs === undefined ? '' : ` / 期望 ${frame.expectWithinMs}ms`}${frame.rttMs === undefined ? '' : '）'}${frame.error ? `：${truncate(frame.error, 120)}` : ''}`,
        artifact: frame.artifact,
      });
    }
    if (scene.embedded.hil) {
      for (const action of scene.embedded.hil.actions.slice(0, MAX_HIL)) {
        drafts.push({
          system: 'fixture',
          scene: scene.name,
          kind: 'hil_control',
          bad: action.status !== 'ok',
          summary: `${action.kind}/${action.name} → ${action.status}（HTTP ${action.httpStatus ?? '-'}）${action.frame ? `｜验证帧 ${action.frame.status}` : ''}${action.error ? `：${truncate(action.error, 120)}` : ''}`,
          artifact: action.artifact,
        });
      }
      const timing = scene.embedded.hil.timing;
      if (timing.count > 0) {
        drafts.push({
          system: 'embedded',
          scene: scene.name,
          kind: 'hil_timing',
          bad: false,
          summary: `RTT 时序：min ${timing.minRttMs} / p50 ${timing.p50RttMs} / p95 ${timing.p95RttMs} / max ${timing.maxRttMs} ms，抖动 ${timing.jitterMs}ms`,
        });
      }
    }
  }

  for (const probe of (scene.probes ?? []).slice(0, MAX_PROBES)) {
    drafts.push({
      system: 'probe',
      scene: scene.name,
      kind: 'probe_snapshot',
      bad: probe.status !== 'sampled',
      summary: `探针 ${probe.name}：${probe.status}${probe.error ? `，${truncate(probe.error, 160)}` : ''}`,
      artifact: probe.artifact,
    });
  }

  for (const traversal of (scene.traversals ?? []).slice(0, MAX_TRAVERSALS)) {
    const high = traversal.findings.filter((finding) => finding.severity === 'high').length;
    drafts.push({
      system: 'probe',
      scene: scene.name,
      kind: 'traversal',
      bad: traversal.findings.length > 0 || traversal.status === 'failed',
      summary: `${traversal.dimension} 游历 ${traversal.pathName ?? '(随机)'}：${traversal.status}，发现 ${traversal.findings.length} 个（高 ${high}），覆盖 ${(traversal.coverage * 100).toFixed(1)}%${traversal.summary ? `；${truncate(traversal.summary, 120)}` : ''}`,
      artifact: traversal.artifact,
    });
  }

  if (scene.desktop) {
    const desktop = scene.desktop;
    drafts.push({
      system: 'desktop',
      scene: scene.name,
      kind: 'desktop_window',
      bad: !desktop.window.enabled || desktop.window.offscreen,
      summary: `窗口「${desktop.window.title}」${desktop.window.enabled ? '' : '不可用'}${desktop.window.offscreen ? ' 已移出屏幕' : ''}；进程 ${desktop.process.name}(${desktop.process.pid}) ${desktop.process.responding ? '响应' : '无响应'}${desktop.process.alive ? '' : '，已退出'}`,
    });
    for (const control of desktop.controls.filter((item) => !item.enabled).slice(0, MAX_DESKTOP_CONTROLS)) {
      drafts.push({
        system: 'desktop',
        scene: scene.name,
        kind: 'desktop_control',
        bad: true,
        summary: `控件「${control.name}」不可用（type=${control.type}，offscreen=${control.offscreen}）`,
      });
    }
    for (const log of desktop.logs) {
      if (!log.exists || log.error) {
        drafts.push({
          system: 'desktop',
          scene: scene.name,
          kind: 'desktop_log',
          bad: true,
          summary: `日志不可读：${log.path}${log.error ? `（${truncate(log.error, 120)}）` : '（文件不存在）'}`,
        });
      }
    }
  }
}

function collectExplore(drafts: Draft[], explore: ExploreResult): void {
  const system: CausalSystem = explore.adapter === 'desktop' ? 'desktop' : 'ui';
  for (const finding of explore.findings.slice(0, MAX_FINDINGS)) {
    drafts.push({
      system,
      kind: `explore_${finding.source}`,
      bad: true,
      summary: `[${finding.severity}] ${finding.type}：${truncate(finding.description, 200)}`,
    });
  }
  if (explore.recording?.status === 'error') {
    drafts.push({
      system,
      kind: 'explore_recording_error',
      bad: true,
      summary: `探索录屏失败：${truncate(explore.recording.reason ?? '未知原因', 200)}`,
    });
  }
  if (explore.chaos && explore.chaos.status === 'refused') {
    drafts.push({
      system,
      kind: 'chaos_refused',
      bad: true,
      summary: `混沌探索被拒绝：${truncate(explore.chaos.reason ?? '安全策略', 200)}`,
    });
  }
}

function availableSeamsOf(observations: CausalObservation[]): SeamDef[] {
  const systems = new Set(observations.map((item) => item.system));
  const seams: SeamDef[] = [];
  for (const def of SEAM_DEFS) {
    let core = def.core;
    if (def.seam === 'embedded_timing' && systems.has('fixture')) {
      core = ['embedded', 'fixture'];
    }
    if (core.every((system) => systems.has(system))) seams.push(def);
  }
  return seams;
}

function selectEvidence(all: Draft[], maxEvidence: number): Draft[] {
  const present = new Set(all.map((item) => item.system));
  const candidates = SEAM_DEFS.map((def) => {
    const core = def.seam === 'embedded_timing' && present.has('fixture')
      ? (['embedded', 'fixture'] as CausalSystem[])
      : def.core;
    return { def, core };
  }).filter((item) => item.core.every((system) => present.has(system)));

  const selected = new Set<number>();
  const byIndex = all.map((item, index) => ({ item, index }));
  for (const { index } of byIndex.filter(({ item }) => item.bad)) {
    if (selected.size >= maxEvidence) break;
    selected.add(index);
  }
  for (const { core } of candidates) {
    for (const system of core) {
      if (selected.size >= maxEvidence) break;
      if (byIndex.some(({ item, index }) => item.system === system && selected.has(index))) continue;
      const found = byIndex.find(({ item }) => item.system === system);
      if (found) selected.add(found.index);
    }
  }
  for (const { index } of byIndex) {
    if (selected.size >= maxEvidence) break;
    selected.add(index);
  }
  return all.filter((_, index) => selected.has(index));
}

export function buildCausalEvidence(input: {
  scenes: SceneResult[];
  explore?: ExploreResult;
  type: ProjectType;
  maxEvidence: number;
}): EvidencePack {
  const drafts: Draft[] = [];
  const errorSystem = sceneSystem(input.type);
  for (const scene of input.scenes) collectScene(drafts, scene, errorSystem);
  if (input.explore) collectExplore(drafts, input.explore);
  const selected = selectEvidence(drafts, input.maxEvidence);
  const observations: CausalObservation[] = selected.map((draft, index) => ({
    id: `OBS-${String(index + 1).padStart(3, '0')}`,
    ...draft,
  }));
  const seams = availableSeamsOf(observations).map((def) => {
    const ids: Partial<Record<CausalSystem, string[]>> = {};
    for (const observation of observations) {
      if (!def.allowed.includes(observation.system)) continue;
      ids[observation.system] = [...(ids[observation.system] ?? []), observation.id];
    }
    return {
      seam: def.seam,
      label: def.label,
      systems: def.allowed.filter((system) => ids[system] !== undefined && ids[system]!.length > 0),
      ids,
    };
  });
  return { observations, seams };
}

export { sceneSystem };
