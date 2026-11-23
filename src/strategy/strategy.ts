import { readdir, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type {
  Config,
  ExploreResult,
  ExplorerStep,
  ProjectType,
  StrategyActionStats,
  StrategyConfidence,
  StrategyHint,
  StrategyHintKind,
  StrategyMigration,
  StrategyProfile,
  StrategyProfileUpdate,
  StrategySequenceStats,
  StrategySourceInfo,
  StrategyTargetStats,
} from '../types.js';
import {
  ensureDir,
  fileExists,
  nowIso,
  readJson,
  safeSegment,
  toPosix,
  truncate,
} from '../util.js';

export const STRATEGY_PROFILE_SCHEMA = 'eyeguard.strategy-profile/1';
export const STRATEGY_MIGRATION_SCHEMA = 'eyeguard.strategy-migration/1';
const MAX_SEEN_RUNS = 100;
const MAX_TARGETS = 60;
const MAX_SEQUENCES = 40;
const PROFILE_ACTIONS = ['click', 'dblclick', 'fill', 'press', 'scroll', 'goto'] as const;

const PROJECT_TYPES: ProjectType[] = [
  'web',
  'api',
  'cli',
  'desktop',
  'game2d',
  'game3d',
  'library',
  'perf',
  'embedded',
];

const ACTION_LABELS: Record<string, string> = {
  click: '点击',
  dblclick: '双击',
  fill: '填写',
  press: '按键',
  scroll: '滚动',
  goto: '打开',
};

interface IntentEntry {
  key: string;
  label: string;
  terms: string[];
}

const INTENTS: IntentEntry[] = [
  { key: 'login', label: '登录', terms: ['登录', '登陆', 'login', 'sign in', 'log in'] },
  { key: 'register', label: '注册', terms: ['注册', 'register', 'sign up', 'signup'] },
  { key: 'search', label: '搜索', terms: ['搜索', '查找', 'search', 'query'] },
  { key: 'filter', label: '筛选', terms: ['筛选', '过滤', 'filter'] },
  { key: 'sort', label: '排序', terms: ['排序', 'sort'] },
  { key: 'save', label: '保存', terms: ['保存', 'save'] },
  { key: 'submit', label: '提交', terms: ['提交', 'submit'] },
  { key: 'confirm', label: '确认', terms: ['确认', '确定', 'confirm'] },
  { key: 'cancel', label: '取消', terms: ['取消', 'cancel'] },
  { key: 'close', label: '关闭', terms: ['关闭', 'close'] },
  { key: 'back', label: '返回', terms: ['返回', 'back'] },
  { key: 'next', label: '下一步', terms: ['下一步', 'next'] },
  { key: 'delete', label: '删除', terms: ['删除', '移除', 'delete', 'remove'] },
  { key: 'checkout', label: '结算', terms: ['结算', 'checkout'] },
  { key: 'pay', label: '支付', terms: ['支付', '付款', 'pay'] },
  { key: 'add', label: '新增', terms: ['新增', '添加', 'add', 'create'] },
  { key: 'edit', label: '编辑', terms: ['编辑', '修改', 'edit'] },
  { key: 'export', label: '导出', terms: ['导出', 'export'] },
  { key: 'import', label: '导入', terms: ['导入', 'import'] },
  { key: 'upload', label: '上传', terms: ['上传', 'upload'] },
  { key: 'download', label: '下载', terms: ['下载', 'download'] },
  { key: 'share', label: '分享', terms: ['分享', 'share'] },
  { key: 'settings', label: '设置', terms: ['设置', 'settings', 'preferences'] },
  { key: 'menu', label: '菜单', terms: ['菜单', 'menu'] },
  { key: 'tab', label: '标签页', terms: ['标签页', '标签', 'tab'] },
  { key: 'reset', label: '重置', terms: ['重置', 'reset'] },
  { key: 'help', label: '帮助', terms: ['帮助', '关于', 'help', 'about'] },
  { key: 'home', label: '首页', terms: ['首页', '主页', 'home'] },
  { key: 'cart', label: '购物车', terms: ['购物车', 'cart'] },
  { key: 'add_to_cart', label: '加入购物车', terms: ['加入购物车', 'add to cart'] },
  { key: 'products', label: '商品列表', terms: ['商品列表', '商品', 'products'] },
  { key: 'detail', label: '详情', terms: ['查看详情', '详情', 'detail'] },
];

const INTENT_BY_KEY = new Map(INTENTS.map((entry) => [entry.key, entry]));

interface RoleBucket {
  key: string;
  label: string;
  terms: string[];
}

const ROLE_BUCKETS: RoleBucket[] = [
  { key: 'button', label: '按钮', terms: ['button', 'pushbutton'] },
  { key: 'link', label: '链接', terms: ['link', 'hyperlink', 'a'] },
  { key: 'input', label: '输入框', terms: ['input', 'textarea', 'edit', 'textbox', 'document'] },
  { key: 'tab', label: '标签页', terms: ['tab', 'tabitem'] },
  { key: 'menuitem', label: '菜单项', terms: ['menuitem', 'menuitemcontroltype'] },
  { key: 'checkbox', label: '复选框', terms: ['checkbox', 'check'] },
  { key: 'select', label: '下拉框', terms: ['select', 'combo', 'combobox', 'list'] },
  { key: 'summary', label: '折叠项', terms: ['summary', 'details'] },
];

const ROLE_BY_KEY = new Map(ROLE_BUCKETS.map((entry) => [entry.key, entry]));
const HINT_PRIORITY: Record<StrategyHintKind, number> = {
  dead: 0,
  failure: 1,
  success: 2,
  input: 3,
  sequence: 4,
};

const PROFILE_NOTES = [
  '档案只保存聚合计数与语义关键词，不保存 selector、URL、截图、输入值或原始控件文本。',
  '档案由自主探索自动累积；同一次运行重复写入会被 seen_runs 去重。',
  '迁移提示只是启发式参考，不改变任何三态结论；selector 仍必须来自当前页面的元素快照。',
];

function emptyActions(): Record<string, StrategyActionStats> {
  return {
    click: { attempts: 0, ok: 0, failed: 0, newStates: 0, dead: 0 },
    dblclick: { attempts: 0, ok: 0, failed: 0, newStates: 0, dead: 0 },
    fill: { attempts: 0, ok: 0, failed: 0, newStates: 0, dead: 0 },
    press: { attempts: 0, ok: 0, failed: 0, newStates: 0, dead: 0 },
    scroll: { attempts: 0, ok: 0, failed: 0, newStates: 0, dead: 0 },
    goto: { attempts: 0, ok: 0, failed: 0, newStates: 0, dead: 0 },
  };
}

function clampCount(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0;
  return Math.min(1_000_000_000, Math.max(0, Math.round(value)));
}

function normalizeWhitespace(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

function normalizeName(value: string): string {
  return normalizeWhitespace(
    value
      .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
      .toLowerCase(),
  );
}

function isAsciiTerm(term: string): boolean {
  return /^[a-z0-9 ]+$/.test(term);
}

function containsTerm(name: string, term: string): boolean {
  if (isAsciiTerm(term)) {
    const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`(^|[^a-z0-9])${escaped}([^a-z0-9]|$)`).test(name);
  }
  return name.includes(term);
}

function matchIntent(name: string): IntentEntry | undefined {
  const normalized = normalizeName(name);
  if (!normalized) return undefined;
  let best: { entry: IntentEntry; length: number } | undefined;
  for (const entry of INTENTS) {
    for (const term of entry.terms) {
      if (containsTerm(normalized, term) && (!best || term.length > best.length)) {
        best = { entry, length: term.length };
      }
    }
  }
  return best?.entry;
}

function matchRole(role: string | undefined, tag: string | undefined): RoleBucket | undefined {
  const values = [role, tag]
    .filter((value): value is string => typeof value === 'string')
    .map((value) => value.toLowerCase());
  for (const value of values) {
    for (const bucket of ROLE_BUCKETS) {
      if (bucket.terms.some((term) => value === term)) return bucket;
    }
  }
  for (const value of values) {
    for (const bucket of ROLE_BUCKETS) {
      if (bucket.terms.some((term) => term.length >= 4 && value.includes(term))) return bucket;
    }
  }
  return undefined;
}

export function strategyDir(config: Config): string {
  return path.join(config.configDir, '.eyeguard', 'strategies');
}

export function strategyProfilePath(config: Config, project = config.project): string {
  return path.join(strategyDir(config), `${safeSegment(project)}.json`);
}

function displayPath(config: Config, file: string): string {
  return toPosix(path.relative(config.configDir, file));
}

function targetForKey(key: string): { action: string; target: string } | undefined {
  const separator = key.indexOf(':');
  if (separator <= 0) return undefined;
  const action = key.slice(0, separator);
  const target = key.slice(separator + 1);
  if (!(PROFILE_ACTIONS as readonly string[]).includes(action)) return undefined;
  return { action, target };
}

function targetLabel(key: string): string | undefined {
  const parts = targetForKey(key);
  if (!parts) return undefined;
  if (parts.target.startsWith('role:')) {
    return ROLE_BY_KEY.get(parts.target.slice(5))?.label;
  }
  return INTENT_BY_KEY.get(parts.target)?.label;
}

function isKnownTarget(key: string): boolean {
  const parts = targetForKey(key);
  if (!parts) return false;
  if (parts.target.startsWith('role:')) {
    return ROLE_BY_KEY.has(parts.target.slice(5));
  }
  return INTENT_BY_KEY.has(parts.target);
}

function sequencePatternOf(pattern: string): { from: string; to: string } | undefined {
  const [from, to] = pattern.split('>');
  if (!from || !to) return undefined;
  if (!(PROFILE_ACTIONS as readonly string[]).includes(from)) return undefined;
  if (!(PROFILE_ACTIONS as readonly string[]).includes(to)) return undefined;
  return { from, to };
}

function normalizeActionStats(raw: unknown): StrategyActionStats {
  const obj = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
  return {
    attempts: clampCount(obj.attempts),
    ok: clampCount(obj.ok),
    failed: clampCount(obj.failed),
    newStates: clampCount(obj.newStates),
    dead: clampCount(obj.dead),
  };
}

export function normalizeStrategyProfile(raw: unknown): {
  profile?: StrategyProfile;
  warnings: string[];
} {
  const warnings: string[] = [];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { warnings: ['策略档案根节点必须是对象'] };
  }
  const obj = raw as Record<string, unknown>;
  if (obj.schema !== STRATEGY_PROFILE_SCHEMA) {
    return { warnings: [`策略档案 schema 不匹配：${String(obj.schema ?? '缺失')}`] };
  }
  const rawProject = typeof obj.project === 'string' ? normalizeWhitespace(obj.project) : '';
  if (!rawProject) return { warnings: ['策略档案缺少 project'] };
  if (rawProject.length > 80) return { warnings: ['策略档案 project 过长'] };
  const type = obj.type as ProjectType;
  if (!PROJECT_TYPES.includes(type)) {
    return { warnings: [`策略档案 type 不受支持：${String(obj.type ?? '缺失')}`] };
  }
  const adapter = obj.adapter === 'desktop' ? 'desktop' : obj.adapter === 'web' ? 'web' : undefined;
  if (!adapter) return { warnings: ['策略档案 adapter 必须是 web 或 desktop'] };
  const updatedAt = typeof obj.updatedAt === 'string' && obj.updatedAt ? obj.updatedAt : nowIso();
  const seenRuns = Array.isArray(obj.seenRuns)
    ? Array.from(new Set(obj.seenRuns
      .filter((item): item is string => typeof item === 'string' && item.trim() !== '')
      .map((item) => truncate(item, 120))))
      .slice(-MAX_SEEN_RUNS)
    : [];

  const rawTotals = obj.totals && typeof obj.totals === 'object'
    ? obj.totals as Record<string, unknown>
    : {};
  const totals = {
    runs: clampCount(rawTotals.runs),
    steps: clampCount(rawTotals.steps),
    ok: clampCount(rawTotals.ok),
    failed: clampCount(rawTotals.failed),
    deadButtons: clampCount(rawTotals.deadButtons),
    newStates: clampCount(rawTotals.newStates),
    states: clampCount(rawTotals.states),
    findings: clampCount(rawTotals.findings),
  };

  const actions = emptyActions();
  if (obj.actions && typeof obj.actions === 'object') {
    const rawActions = obj.actions as Record<string, unknown>;
    for (const action of PROFILE_ACTIONS) {
      actions[action] = normalizeActionStats(rawActions[action]);
    }
  }

  const targetMap = new Map<string, StrategyTargetStats>();
  if (Array.isArray(obj.targets)) {
    for (const item of obj.targets) {
      if (!item || typeof item !== 'object') continue;
      const entry = item as Record<string, unknown>;
      const key = typeof entry.key === 'string' ? entry.key : '';
      if (!isKnownTarget(key)) continue;
      const label = targetLabel(key);
      if (!label) continue;
      const stats: StrategyTargetStats = {
        key,
        label,
        attempts: clampCount(entry.attempts),
        ok: clampCount(entry.ok),
        failed: clampCount(entry.failed),
        newStates: clampCount(entry.newStates),
        dead: clampCount(entry.dead),
      };
      const existing = targetMap.get(key);
      if (existing) {
        existing.attempts += stats.attempts;
        existing.ok += stats.ok;
        existing.failed += stats.failed;
        existing.newStates += stats.newStates;
        existing.dead += stats.dead;
      } else {
        targetMap.set(key, stats);
      }
    }
  }

  const sequenceMap = new Map<string, StrategySequenceStats>();
  if (Array.isArray(obj.sequences)) {
    for (const item of obj.sequences) {
      if (!item || typeof item !== 'object') continue;
      const entry = item as Record<string, unknown>;
      const pattern = typeof entry.pattern === 'string' ? entry.pattern : '';
      if (!sequencePatternOf(pattern)) continue;
      const stats: StrategySequenceStats = {
        pattern,
        attempts: clampCount(entry.attempts),
        newStates: clampCount(entry.newStates),
      };
      const existing = sequenceMap.get(pattern);
      if (existing) {
        existing.attempts += stats.attempts;
        existing.newStates += stats.newStates;
      } else {
        sequenceMap.set(pattern, stats);
      }
    }
  }

  return {
    warnings,
    profile: {
      schema: STRATEGY_PROFILE_SCHEMA,
      project: rawProject,
      type,
      adapter,
      updatedAt,
      ...(typeof obj.lastRunId === 'string' && obj.lastRunId
        ? { lastRunId: truncate(obj.lastRunId, 120) }
        : {}),
      ...(typeof obj.lastRunAt === 'string' && obj.lastRunAt
        ? { lastRunAt: obj.lastRunAt }
        : {}),
      seenRuns,
      totals,
      actions,
      targets: [...targetMap.values()]
        .sort((a, b) => b.attempts - a.attempts || a.key.localeCompare(b.key))
        .slice(0, MAX_TARGETS),
      sequences: [...sequenceMap.values()]
        .sort((a, b) => b.attempts - a.attempts || a.pattern.localeCompare(b.pattern))
        .slice(0, MAX_SEQUENCES),
      notes: [...PROFILE_NOTES],
    },
  };
}

export async function readStrategyProfile(
  file: string,
): Promise<{ profile?: StrategyProfile; warning?: string }> {
  try {
    const raw = await readJson<unknown>(file);
    const { profile, warnings } = normalizeStrategyProfile(raw);
    if (!profile) {
      return { warning: `策略档案无效：${warnings.join('；') || '未知原因'}` };
    }
    return warnings.length > 0
      ? { profile, warning: warnings.join('；') }
      : { profile };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {};
    return { warning: `读取策略档案失败：${truncate((error as Error).message, 300)}` };
  }
}

export async function loadStrategyProfiles(config: Config): Promise<{
  profiles: StrategyProfile[];
  warnings: string[];
}> {
  const dir = strategyDir(config);
  if (!(await fileExists(dir))) return { profiles: [], warnings: [] };
  const warnings: string[] = [];
  const profiles: StrategyProfile[] = [];
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch (error) {
    return {
      profiles: [],
      warnings: [`读取策略档案目录失败：${truncate((error as Error).message, 300)}`],
    };
  }
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
    const file = path.join(dir, entry.name);
    const { profile, warning } = await readStrategyProfile(file);
    if (warning) warnings.push(`${entry.name}：${warning}`);
    if (profile) profiles.push(profile);
  }
  profiles.sort((a, b) => a.project.localeCompare(b.project));
  return { profiles, warnings };
}

interface Contribution {
  actions: Record<string, StrategyActionStats>;
  targets: Map<string, StrategyTargetStats>;
  sequences: Map<string, StrategySequenceStats>;
  totals: {
    steps: number;
    ok: number;
    failed: number;
    deadButtons: number;
    newStates: number;
    states: number;
    findings: number;
  };
}

function targetOfStep(step: ExplorerStep): { key: string; label: string } | undefined {
  if (!step.target) return undefined;
  const action = step.actionJson.kind;
  if (!(PROFILE_ACTIONS as readonly string[]).includes(action)) return undefined;
  const intent = matchIntent(step.target.name ?? '');
  if (intent) return { key: `${action}:${intent.key}`, label: intent.label };
  const role = matchRole(step.target.role, step.target.tag);
  if (role) return { key: `${action}:role:${role.key}`, label: role.label };
  return undefined;
}

function contributionOf(explore: ExploreResult): Contribution {
  const actions = emptyActions();
  const targets = new Map<string, StrategyTargetStats>();
  const sequences = new Map<string, StrategySequenceStats>();
  const deadSteps = new Set(
    explore.findings
      .filter((finding) => finding.type === 'dead_button' || finding.type === 'dead_control')
      .map((finding) => finding.stepIndex),
  );

  let steps = 0;
  let ok = 0;
  let failed = 0;
  let newStates = 0;
  const flow: ExplorerStep[] = [];

  for (const step of explore.steps) {
    const kind = step.actionJson.kind;
    if (kind === 'finish') continue;
    steps += 1;
    if (step.ok) ok += 1;
    else failed += 1;
    const productive = step.ok && step.newState;
    if (productive) newStates += 1;

    const actionStats = actions[kind];
    if (actionStats) {
      actionStats.attempts += 1;
      if (step.ok) actionStats.ok += 1;
      else actionStats.failed += 1;
      if (productive) actionStats.newStates += 1;
      if (deadSteps.has(step.index)) actionStats.dead += 1;
    }

    const target = targetOfStep(step);
    if (target) {
      const stats = targets.get(target.key) ?? {
        key: target.key,
        label: target.label,
        attempts: 0,
        ok: 0,
        failed: 0,
        newStates: 0,
        dead: 0,
      };
      stats.attempts += 1;
      if (step.ok) stats.ok += 1;
      else stats.failed += 1;
      if (productive) stats.newStates += 1;
      if (deadSteps.has(step.index)) stats.dead += 1;
      targets.set(target.key, stats);
    }

    if (kind !== 'wait') flow.push(step);
  }

  for (let index = 1; index < flow.length; index += 1) {
    const previous = flow[index - 1]!;
    const current = flow[index]!;
    const pattern = `${previous.actionJson.kind}>${current.actionJson.kind}`;
    if (!sequencePatternOf(pattern)) continue;
    const stats = sequences.get(pattern) ?? { pattern, attempts: 0, newStates: 0 };
    stats.attempts += 1;
    if (current.ok && current.newState) stats.newStates += 1;
    sequences.set(pattern, stats);
  }

  return {
    actions,
    targets,
    sequences,
    totals: {
      steps,
      ok,
      failed,
      deadButtons: deadSteps.size,
      newStates,
      states: explore.states.length,
      findings: explore.findings.length,
    },
  };
}

function mergeActionStats(target: StrategyActionStats, source: StrategyActionStats): void {
  target.attempts += source.attempts;
  target.ok += source.ok;
  target.failed += source.failed;
  target.newStates += source.newStates;
  target.dead += source.dead;
}

async function writeProfileAtomic(file: string, profile: StrategyProfile): Promise<void> {
  await ensureDir(path.dirname(file));
  const temp = `${file}.tmp-${process.pid}`;
  await writeFile(temp, `${JSON.stringify(profile, null, 2)}\n`, 'utf8');
  await rename(temp, file);
}

export async function recordStrategyProfile(input: {
  config: Config;
  runId: string;
  explore: ExploreResult;
}): Promise<StrategyProfileUpdate> {
  const { config, runId, explore } = input;
  const file = strategyProfilePath(config);
  const basePath = displayPath(config, file);
  if (!explore.enabled || explore.status === 'disabled') {
    return { status: 'skipped', path: basePath, reason: '本次没有执行自主探索' };
  }
  if (explore.steps.length === 0) {
    return { status: 'skipped', path: basePath, reason: '本次探索没有执行任何动作' };
  }

  const contribution = contributionOf(explore);
  const { profile: existing, warning } = await readStrategyProfile(file);
  const createdAt = nowIso();
  let profile: StrategyProfile;
  if (existing && existing.adapter === explore.adapter) {
    if (existing.seenRuns.includes(runId)) {
      return {
        status: 'skipped',
        path: basePath,
        runs: existing.totals.runs,
        steps: existing.totals.steps,
        reason: '本次运行已记录到策略档案',
      };
    }
    profile = existing;
  } else {
    profile = {
      schema: STRATEGY_PROFILE_SCHEMA,
      project: config.project,
      type: config.type,
      adapter: explore.adapter,
      updatedAt: createdAt,
      seenRuns: [],
      totals: {
        runs: 0,
        steps: 0,
        ok: 0,
        failed: 0,
        deadButtons: 0,
        newStates: 0,
        states: 0,
        findings: 0,
      },
      actions: emptyActions(),
      targets: [],
      sequences: [],
      notes: [...PROFILE_NOTES],
    };
    if (existing && existing.adapter !== explore.adapter) {
      profile.notes.push(`原档案适配器为 ${existing.adapter}，本次探索为 ${explore.adapter}，已按新适配器重建。`);
    }
  }

  profile.totals.runs += 1;
  profile.totals.steps += contribution.totals.steps;
  profile.totals.ok += contribution.totals.ok;
  profile.totals.failed += contribution.totals.failed;
  profile.totals.deadButtons += contribution.totals.deadButtons;
  profile.totals.newStates += contribution.totals.newStates;
  profile.totals.states += contribution.totals.states;
  profile.totals.findings += contribution.totals.findings;
  for (const action of PROFILE_ACTIONS) {
    const source = contribution.actions[action];
    if (source) mergeActionStats(profile.actions[action]!, source);
  }

  const mergedTargets = new Map(profile.targets.map((target) => [target.key, target]));
  for (const [key, source] of contribution.targets) {
    const target = mergedTargets.get(key);
    if (target) {
      target.attempts += source.attempts;
      target.ok += source.ok;
      target.failed += source.failed;
      target.newStates += source.newStates;
      target.dead += source.dead;
    } else {
      mergedTargets.set(key, { ...source });
    }
  }
  profile.targets = [...mergedTargets.values()]
    .sort((a, b) => b.attempts - a.attempts || a.key.localeCompare(b.key))
    .slice(0, MAX_TARGETS);

  const mergedSequences = new Map(profile.sequences.map((sequence) => [sequence.pattern, sequence]));
  for (const [pattern, source] of contribution.sequences) {
    const sequence = mergedSequences.get(pattern);
    if (sequence) {
      sequence.attempts += source.attempts;
      sequence.newStates += source.newStates;
    } else {
      mergedSequences.set(pattern, { ...source });
    }
  }
  profile.sequences = [...mergedSequences.values()]
    .sort((a, b) => b.attempts - a.attempts || a.pattern.localeCompare(b.pattern))
    .slice(0, MAX_SEQUENCES);

  profile.updatedAt = createdAt;
  profile.lastRunId = runId;
  profile.lastRunAt = createdAt;
  profile.seenRuns = [...profile.seenRuns, runId].slice(-MAX_SEEN_RUNS);

  try {
    await writeProfileAtomic(file, profile);
  } catch (error) {
    return {
      status: 'error',
      path: basePath,
      reason: `策略档案写入失败：${truncate((error as Error).message, 300)}`,
    };
  }
  return {
    status: 'written',
    path: basePath,
    runs: profile.totals.runs,
    steps: profile.totals.steps,
    ...(warning ? { reason: warning } : {}),
  };
}

interface HintAccumulator {
  kind: StrategyHintKind;
  key: string;
  sources: Set<string>;
  attempts: number;
  newStates: number;
  dead: number;
  failed: number;
  actionKind?: string;
  label?: string;
  pattern?: string;
}

function rate(numerator: number, denominator: number): number {
  return denominator > 0 ? numerator / denominator : 0;
}

function confidenceOf(kind: StrategyHintKind, samples: number): StrategyConfidence {
  if (kind === 'dead') return samples >= 3 ? 'high' : samples >= 2 ? 'medium' : 'low';
  if (kind === 'failure') return samples >= 4 ? 'high' : samples >= 2 ? 'medium' : 'low';
  return samples >= 4 ? 'high' : samples >= 2 ? 'medium' : 'low';
}

function addCandidate(
  map: Map<string, HintAccumulator>,
  kind: StrategyHintKind,
  key: string,
  source: string,
  values: Omit<HintAccumulator, 'kind' | 'key' | 'sources'>,
): void {
  const existing = map.get(key) ?? {
    kind,
    key,
    sources: new Set<string>(),
    attempts: 0,
    newStates: 0,
    dead: 0,
    failed: 0,
  };
  existing.sources.add(source);
  existing.attempts += values.attempts;
  existing.newStates += values.newStates;
  existing.dead += values.dead;
  existing.failed += values.failed;
  if (values.actionKind) existing.actionKind = values.actionKind;
  if (values.label) existing.label = values.label;
  if (values.pattern) existing.pattern = values.pattern;
  map.set(key, existing);
}

function candidatesOf(profile: StrategyProfile): HintAccumulator[] {
  const map = new Map<string, HintAccumulator>();
  for (const target of profile.targets) {
    const parts = targetForKey(target.key);
    if (!parts) continue;
    const actionLabel = ACTION_LABELS[parts.action] ?? parts.action;
    const roleTarget = parts.target.startsWith('role:');
    if (
      !roleTarget
      && target.attempts >= 1
      && target.newStates >= 1
      && rate(target.ok, target.attempts) >= 0.5
    ) {
      addCandidate(map, 'success', `success:${target.key}`, profile.project, {
        attempts: target.attempts,
        newStates: target.newStates,
        dead: 0,
        failed: 0,
        actionKind: parts.action,
        label: target.label,
      });
    }
    if (!roleTarget && target.dead >= 1) {
      addCandidate(map, 'dead', `dead:${target.key}`, profile.project, {
        attempts: target.attempts,
        newStates: target.newStates,
        dead: target.dead,
        failed: 0,
        actionKind: parts.action,
        label: target.label,
      });
    }
    if (roleTarget && actionLabel) {
      // 角色兜底只参与失败与死控件统计，不单独生成成功提示
    }
  }
  for (const action of PROFILE_ACTIONS) {
    const stats = profile.actions[action];
    if (!stats) continue;
    if (stats.failed >= 2 && rate(stats.failed, stats.attempts) >= 0.4) {
      addCandidate(map, 'failure', `failure:${action}`, profile.project, {
        attempts: stats.attempts,
        newStates: stats.newStates,
        dead: 0,
        failed: stats.failed,
        actionKind: action,
      });
    }
  }
  for (const sequence of profile.sequences) {
    if (sequence.pattern === 'fill>click' && sequence.attempts >= 2 && sequence.newStates >= 1) {
      addCandidate(map, 'input', `sequence:${sequence.pattern}`, profile.project, {
        attempts: sequence.attempts,
        newStates: sequence.newStates,
        dead: 0,
        failed: 0,
        pattern: sequence.pattern,
      });
    }
    if (sequence.pattern === 'click>click' && sequence.attempts >= 3 && sequence.newStates >= 2) {
      addCandidate(map, 'sequence', `sequence:${sequence.pattern}`, profile.project, {
        attempts: sequence.attempts,
        newStates: sequence.newStates,
        dead: 0,
        failed: 0,
        pattern: sequence.pattern,
      });
    }
  }
  return [...map.values()];
}

function hintTextOf(candidate: HintAccumulator): string | undefined {
  const actionLabel = candidate.actionKind
    ? ACTION_LABELS[candidate.actionKind] ?? candidate.actionKind
    : '';
  switch (candidate.kind) {
    case 'success':
      return `${actionLabel}「${candidate.label ?? '目标'}」类操作在其它项目 ${candidate.attempts} 次中 ${candidate.newStates} 次进入新状态。`;
    case 'dead':
      return `「${candidate.label ?? '目标'}」类控件在其它项目出现 ${candidate.dead} 次死按钮/无响应，操作后先确认界面是否真的变化。`;
    case 'failure':
      return `${actionLabel}动作在其它项目失败 ${candidate.failed} 次（共 ${candidate.attempts} 次），执行前先确认目标可见、可用且未被遮挡。`;
    case 'input':
      return `「填写 → 点击」表单组合在其它项目 ${candidate.attempts} 次中 ${candidate.newStates} 次推进状态，可优先尝试完整表单流程。`;
    case 'sequence':
      return `「点击 → 点击」连续操作在其它项目 ${candidate.attempts} 次中 ${candidate.newStates} 次推进状态。`;
    default:
      return undefined;
  }
}

function buildHints(profiles: StrategyProfile[], maxHints: number): StrategyHint[] {
  const merged = new Map<string, HintAccumulator>();
  for (const profile of profiles) {
    for (const candidate of candidatesOf(profile)) {
      const existing = merged.get(candidate.key) ?? {
        ...candidate,
        sources: new Set<string>(),
      };
      existing.sources.add(profile.project);
      existing.attempts += candidate.attempts;
      existing.newStates += candidate.newStates;
      existing.dead += candidate.dead;
      existing.failed += candidate.failed;
      if (!existing.actionKind) existing.actionKind = candidate.actionKind;
      if (!existing.label) existing.label = candidate.label;
      if (!existing.pattern) existing.pattern = candidate.pattern;
      merged.set(candidate.key, existing);
    }
  }
  const hints: StrategyHint[] = [];
  for (const candidate of merged.values()) {
    const text = hintTextOf(candidate);
    if (!text) continue;
    const samples = candidate.kind === 'dead'
      ? candidate.dead
      : candidate.kind === 'failure'
        ? candidate.failed
        : candidate.attempts;
    hints.push({
      id: '',
      kind: candidate.kind,
      key: candidate.key,
      text,
      sourceProjects: [...candidate.sources].sort((a, b) => a.localeCompare(b)),
      samples,
      confidence: confidenceOf(candidate.kind, samples),
    });
  }
  hints.sort((a, b) => {
    const priority = HINT_PRIORITY[a.kind] - HINT_PRIORITY[b.kind];
    if (priority !== 0) return priority;
    if (b.samples !== a.samples) return b.samples - a.samples;
    if (b.sourceProjects.length !== a.sourceProjects.length) {
      return b.sourceProjects.length - a.sourceProjects.length;
    }
    return a.key.localeCompare(b.key);
  });
  return hints.slice(0, maxHints).map((hint, index) => ({
    ...hint,
    id: `H-${String(index + 1).padStart(2, '0')}`,
  }));
}

function relevanceOf(profile: StrategyProfile, config: Config, now: number): number {
  const currentAdapter = config.type === 'desktop' ? 'desktop' : 'web';
  let score = 0.3;
  if (profile.adapter === currentAdapter) score += 0.35;
  if (profile.type === config.type) score += 0.1;
  score += Math.min(0.2, (profile.totals.steps / 80) * 0.2);
  const updated = Date.parse(profile.updatedAt);
  if (Number.isFinite(updated)) {
    const days = (now - updated) / 86_400_000;
    if (days <= 14) score += 0.2;
    else if (days <= 60) score += 0.1;
  }
  return Math.round(Math.min(1, Math.max(0, score)) * 100) / 100;
}

export async function prepareStrategy(config: Config, force = false): Promise<StrategyMigration> {
  const settings = config.explorer.strategyMigration;
  const base: StrategyMigration = {
    enabled: settings.enabled,
    status: 'disabled',
    sources: [],
    hints: [],
    warnings: [],
  };
  if (!settings.enabled && !force) {
    return {
      ...base,
      reason: '未启用 explorer.strategy_migration；本地档案仍会自动记录',
    };
  }
  if (force && !settings.enabled) {
    base.enabled = false;
  }
  const { profiles, warnings } = await loadStrategyProfiles(config);
  const candidates = profiles.filter(
    (profile) => profile.project !== config.project && profile.totals.steps > 0,
  );
  if (candidates.length === 0) {
    return {
      ...base,
      status: 'no_sources',
      reason: '未找到其它项目的策略档案',
      warnings,
    };
  }
  const now = Date.now();
  const scored = candidates
    .map((profile) => ({ profile, relevance: relevanceOf(profile, config, now) }))
    .sort((a, b) => b.relevance - a.relevance
      || b.profile.totals.steps - a.profile.totals.steps
      || a.profile.project.localeCompare(b.profile.project));
  const selected = scored.slice(0, settings.maxSources);
  const hints = buildHints(selected.map((entry) => entry.profile), settings.maxHints);
  const sources: StrategySourceInfo[] = selected.map(({ profile, relevance }) => ({
    project: profile.project,
    type: profile.type,
    adapter: profile.adapter,
    relevance,
    steps: profile.totals.steps,
    updatedAt: profile.updatedAt,
    sameAdapter: profile.adapter === (config.type === 'desktop' ? 'desktop' : 'web'),
  }));
  return {
    enabled: settings.enabled,
    status: hints.length > 0 ? 'applied' : 'no_hints',
    ...(hints.length === 0 ? { reason: '其它项目的档案尚不足以形成迁移提示' } : {}),
    sources,
    hints,
    warnings,
  };
}

export function strategyHintTexts(migration: StrategyMigration): string[] {
  return migration.hints.map((hint) => hint.text);
}

export async function writeStrategyArtifact(input: {
  exploreDir: string;
  runId: string;
  migration: StrategyMigration;
}): Promise<string> {
  const file = path.join(input.exploreDir, 'strategy.json');
  await ensureDir(input.exploreDir);
  await writeProfileLikeJson(file, {
    schema: STRATEGY_MIGRATION_SCHEMA,
    run_id: input.runId,
    generated_at: nowIso(),
    enabled: input.migration.enabled,
    status: input.migration.status,
    reason: input.migration.reason ?? null,
    sources: input.migration.sources,
    hints: input.migration.hints,
    warnings: input.migration.warnings,
    profile_update: input.migration.profileUpdate
      ? {
        status: input.migration.profileUpdate.status,
        path: input.migration.profileUpdate.path ?? null,
        runs: input.migration.profileUpdate.runs ?? null,
        steps: input.migration.profileUpdate.steps ?? null,
        reason: input.migration.profileUpdate.reason ?? null,
      }
      : null,
    verdict_impact: 'none',
    privacy: '只含聚合计数与语义关键词，不含 selector、URL、截图、输入值或原始控件文本。',
  });
  return file;
}

async function writeProfileLikeJson(file: string, value: unknown): Promise<void> {
  await ensureDir(path.dirname(file));
  const temp = `${file}.tmp-${process.pid}`;
  await writeFile(temp, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  await rename(temp, file);
}

export async function exportStrategyProfile(
  config: Config,
  targetFile: string,
): Promise<{ profile: StrategyProfile; file: string }> {
  const source = strategyProfilePath(config);
  const { profile, warning } = await readStrategyProfile(source);
  if (!profile) {
    throw new Error(`找不到当前项目的策略档案：${displayPath(config, source)}${warning ? `（${warning}）` : ''}`);
  }
  await writeProfileAtomic(targetFile, profile);
  return { profile, file: targetFile };
}

export async function importStrategyProfile(
  config: Config,
  sourceFile: string,
): Promise<{ profile: StrategyProfile; file: string; warnings: string[] }> {
  let raw: unknown;
  try {
    raw = await readJson<unknown>(sourceFile);
  } catch (error) {
    throw new Error(`读取导入文件失败：${truncate((error as Error).message, 300)}`);
  }
  const { profile, warnings } = normalizeStrategyProfile(raw);
  if (!profile) {
    throw new Error(`策略档案不合法：${warnings.join('；') || '未知原因'}`);
  }
  if (profile.totals.steps === 0) {
    throw new Error('策略档案没有任何探索步骤，拒绝导入');
  }
  const file = strategyProfilePath(config, profile.project);
  await writeProfileAtomic(file, profile);
  return { profile, file, warnings };
}

export function profileTopTargets(profile: StrategyProfile, limit = 5): StrategyTargetStats[] {
  return profile.targets
    .filter((target) => target.attempts > 0)
    .slice(0, limit);
}
