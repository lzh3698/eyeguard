import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type {
  BugHistoryEntry,
  BugHistoryFile,
  BugHistoryScope,
  BugHistorySummary,
  Config,
  ExploreBug,
  ExploreResult,
  ProjectType,
} from '../types.js';
import { nowIso } from '../util.js';

export const BUG_HISTORY_SCHEMA = 'eyeguard.bug-history/1';
const MAX_EXAMPLES = 5;
const MAX_NOT_SEEN = 10;

export function bugHistoryPath(config: Config): string {
  return path.join(config.configDir, '.eyeguard', 'bug-history.json');
}

export function bugFingerprint(
  project: string,
  type: ProjectType,
  bug: Pick<ExploreBug, 'source' | 'type' | 'description'>,
): string {
  const description = bug.description.replace(/\s+/g, ' ').trim();
  return createHash('sha256')
    .update(`${project}\u0000${type}\u0000${bug.source}\u0000${bug.type}\u0000${description}`)
    .digest('hex')
    .slice(0, 16);
}

function emptyHistory(): BugHistoryFile {
  return {
    schemaVersion: BUG_HISTORY_SCHEMA,
    updatedAt: nowIso(),
    scopes: [],
  };
}

function isEntry(value: unknown): value is BugHistoryEntry {
  if (!value || typeof value !== 'object') return false;
  const entry = value as Record<string, unknown>;
  return typeof entry.fingerprint === 'string'
    && typeof entry.title === 'string'
    && typeof entry.description === 'string'
    && typeof entry.type === 'string'
    && (entry.status === 'open' || entry.status === 'not_seen')
    && typeof entry.occurrences === 'number'
    && typeof entry.firstSeen === 'object'
    && typeof entry.lastSeen === 'object'
    && Array.isArray(entry.examples);
}

function parseHistory(text: string): BugHistoryFile {
  const parsed = JSON.parse(text) as Record<string, unknown>;
  if (parsed.schemaVersion !== BUG_HISTORY_SCHEMA || !Array.isArray(parsed.scopes)) {
    throw new Error('历史 Bug 文件结构不匹配');
  }
  const scopes: BugHistoryScope[] = [];
  for (const raw of parsed.scopes) {
    if (!raw || typeof raw !== 'object') continue;
    const scope = raw as Record<string, unknown>;
    if (typeof scope.project !== 'string' || typeof scope.type !== 'string') continue;
    const bugs = Array.isArray(scope.bugs) ? scope.bugs.filter(isEntry) : [];
    scopes.push({
      project: scope.project,
      type: scope.type as ProjectType,
      lastRunId: typeof scope.lastRunId === 'string' ? scope.lastRunId : undefined,
      lastRunAt: typeof scope.lastRunAt === 'string' ? scope.lastRunAt : undefined,
      bugs,
    });
  }
  return {
    schemaVersion: BUG_HISTORY_SCHEMA,
    updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : nowIso(),
    scopes,
  };
}

export async function readBugHistory(
  file: string,
): Promise<{ history: BugHistoryFile; exists: boolean; warning?: string }> {
  try {
    const text = await readFile(file, 'utf8');
    return { history: parseHistory(text), exists: true };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { history: emptyHistory(), exists: false };
    }
    return {
      history: emptyHistory(),
      exists: true,
      warning: `历史 Bug 文件损坏，已按空历史处理：${(error as Error).message}`,
    };
  }
}

async function loadForUpdate(
  file: string,
): Promise<{ history: BugHistoryFile; warning?: string }> {
  try {
    return { history: parseHistory(await readFile(file, 'utf8')) };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      const backup = `${file}.corrupt-${Date.now()}.json`;
      try {
        await rename(file, backup);
      } catch {
        // 无法保留损坏文件时仍继续，避免历史索引阻塞验收
      }
      return {
        history: emptyHistory(),
        warning: `历史 Bug 文件损坏，已另存为 ${path.basename(backup)} 并重建：${(error as Error).message}`,
      };
    }
    return { history: emptyHistory() };
  }
}

function scopeOf(
  history: BugHistoryFile,
  project: string,
  type: ProjectType,
): BugHistoryScope {
  let scope = history.scopes.find((item) => item.project === project && item.type === type);
  if (!scope) {
    scope = { project, type, bugs: [] };
    history.scopes.push(scope);
  }
  return scope;
}

function displayPath(config: Config, file: string): string {
  return path.relative(config.configDir, file).split(path.sep).join('/');
}

function summaryOf(
  config: Config,
  file: string,
  scope: BugHistoryScope,
  runId: string,
  counts: Pick<BugHistorySummary, 'newBugs' | 'recurringBugs' | 'notSeenBugs' | 'runBugs'>,
  warning?: string,
): BugHistorySummary {
  const notSeen = scope.bugs
    .filter((entry) => entry.status === 'not_seen' && entry.lastMissed?.runId === runId)
    .slice(0, MAX_NOT_SEEN)
    .map((entry) => ({
      fingerprint: entry.fingerprint,
      title: entry.title,
      severity: entry.severity,
      lastSeenRun: entry.lastSeen.runId,
      missedRuns: entry.missedRuns,
    }));
  return {
    status: 'updated',
    warning,
    path: displayPath(config, file),
    tracked: scope.bugs.length,
    open: scope.bugs.filter((entry) => entry.status === 'open').length,
    ...counts,
    notSeen,
  };
}

export function emptyBugHistorySummary(config: Config, status: 'skipped' | 'error', reason: string): BugHistorySummary {
  return {
    status,
    reason,
    path: displayPath(config, bugHistoryPath(config)),
    tracked: 0,
    open: 0,
    newBugs: 0,
    recurringBugs: 0,
    notSeenBugs: 0,
    runBugs: 0,
    notSeen: [],
  };
}

export async function updateBugHistory(input: {
  config: Config;
  runId: string;
  explore: ExploreResult;
}): Promise<BugHistorySummary> {
  const { config, runId, explore } = input;
  if (!explore.enabled || explore.status === 'disabled') {
    return emptyBugHistorySummary(config, 'skipped', '本次没有执行自主探索，历史 Bug 未更新');
  }

  const file = bugHistoryPath(config);
  const { history, warning } = await loadForUpdate(file);
  const at = nowIso();
  const scope = scopeOf(history, config.project, config.type);
  const seen = new Set<string>();
  let newBugs = 0;
  let recurringBugs = 0;

  const tagBug = (bug: ExploreBug, entry: BugHistoryEntry): void => {
    bug.historyStatus = entry.firstSeen.runId === runId ? 'new' : 'recurring';
    bug.historyFirstSeenRun = entry.firstSeen.runId;
    bug.historyOccurrences = entry.occurrences;
  };

  for (const bug of explore.bugs) {
    if (seen.has(bug.fingerprint)) {
      const entry = scope.bugs.find((item) => item.fingerprint === bug.fingerprint);
      if (entry) tagBug(bug, entry);
      continue;
    }
    seen.add(bug.fingerprint);
    const existing = scope.bugs.find((entry) => entry.fingerprint === bug.fingerprint);
    if (existing) {
      recurringBugs += 1;
      existing.title = bug.title;
      existing.severity = bug.severity;
      existing.source = bug.source;
      existing.type = bug.type;
      existing.description = bug.description;
      existing.status = 'open';
      existing.occurrences += 1;
      existing.missedRuns = 0;
      existing.lastSeen = { runId, at };
      existing.examples.push({ runId, bugId: bug.id, artifact: bug.artifact, at });
      existing.examples = existing.examples.slice(-MAX_EXAMPLES);
      tagBug(bug, existing);
    } else {
      newBugs += 1;
      const entry: BugHistoryEntry = {
        fingerprint: bug.fingerprint,
        title: bug.title,
        severity: bug.severity,
        source: bug.source,
        type: bug.type,
        description: bug.description,
        status: 'open',
        occurrences: 1,
        missedRuns: 0,
        firstSeen: { runId, at },
        lastSeen: { runId, at },
        examples: [{ runId, bugId: bug.id, artifact: bug.artifact, at }],
      };
      scope.bugs.push(entry);
      tagBug(bug, entry);
    }
  }

  let notSeenBugs = 0;
  if (explore.status === 'explored') {
    for (const entry of scope.bugs) {
      if (seen.has(entry.fingerprint)) continue;
      notSeenBugs += 1;
      entry.status = 'not_seen';
      entry.missedRuns += 1;
      entry.lastMissed = { runId, at };
    }
  }

  scope.lastRunId = runId;
  scope.lastRunAt = at;
  history.updatedAt = at;

  await mkdir(path.dirname(file), { recursive: true });
  const temp = `${file}.tmp-${process.pid}`;
  await writeFile(temp, `${JSON.stringify(history, null, 2)}\n`, 'utf8');
  await rename(temp, file);

  return summaryOf(config, file, scope, runId, {
    newBugs,
    recurringBugs,
    notSeenBugs,
    runBugs: seen.size,
  }, warning);
}
