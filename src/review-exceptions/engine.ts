import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { mkdir, open, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type {
  AppliedReviewException,
  Config,
  ExploreResult,
  JointScenarioResult,
  ReviewExceptionEntry,
  ReviewExceptionFile,
  ReviewExceptionReport,
  SceneResult,
} from '../types.js';
import { classifyReviewReason } from '../report/review.js';
import { isPathInside, nowIso } from '../util.js';

export const EXCEPTION_BOUNDARY = '签名例外只在 review_exceptions.enabled=true 时生效，且必须同时满足：项目匹配、未过期、HMAC 校验通过、单元与原因类别匹配；只有该复核单元的全部 needs_review 原因都被有效例外覆盖时才自动改为可发布。阻断单元、未归因原因、规格审批单元、共识与安全等运行级门禁不可被例外关闭。例外默认 auto_close=true；关闭后只审计不改变三态。例外不是缺陷修复，仍需到期复核。';

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined)
      .sort(([a], [b]) => a.localeCompare(b));
    return Object.fromEntries(entries.map(([key, item]) => [key, canonical(item)]));
  }
  return value;
}

export function exceptionFilePath(config: Config): string {
  const file = path.resolve(config.configDir, config.reviewExceptions.path);
  if (!isPathInside(config.configDir, file)) {
    throw new Error(`review_exceptions.path 越出配置目录：${config.reviewExceptions.path}`);
  }
  return file;
}

function keyPath(config: Config): string {
  return `${exceptionFilePath(config)}.key`;
}

const LOCK_RETRY_MS = 15;
const LOCK_STALE_MS = 5_000;
const LOCK_TIMEOUT_MS = 30_000;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

const RENAME_RETRY_CODES = new Set(['EPERM', 'EACCES', 'EBUSY', 'ENOTEMPTY']);
const LOCK_BUSY_CODES = new Set(['EEXIST', 'EPERM', 'EACCES', 'EBUSY']);

async function renameWithRetry(from: string, to: string): Promise<void> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      await rename(from, to);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      // Windows 上目标文件被占用/杀软扫描时 rename 会短暂失败，重试即可。
      if (!code || !RENAME_RETRY_CODES.has(code) || attempt >= 20) throw error;
      await sleep(LOCK_RETRY_MS * (attempt + 1));
    }
  }
}

async function writeFileAtomic(file: string, content: string): Promise<void> {
  const temp = `${file}.tmp-${process.pid}-${randomBytes(6).toString('hex')}`;
  await writeFile(temp, content, 'utf8');
  try {
    await renameWithRetry(temp, file);
  } catch (error) {
    await unlink(temp).catch(() => undefined);
    throw error;
  }
}

async function stealStaleLock(lockPath: string): Promise<boolean> {
  const grave = `${lockPath}.stale-${process.pid}-${randomBytes(4).toString('hex')}`;
  try {
    // rename 对同一个锁文件只有一个进程能成功，避免多个进程同时“偷锁”后互相覆盖。
    await rename(lockPath, grave);
  } catch {
    return false;
  }
  await unlink(grave).catch(() => undefined);
  return true;
}

/**
 * 例外的读改写必须跨进程互斥：CLI 是短进程，两个 `exception-add` 并发时
 * read-modify-write 会丢更新，甚至把 JSON 写成半截。
 */
async function withExceptionLock<T>(file: string, run: () => Promise<T>): Promise<T> {
  const lockPath = `${file}.lock`;
  // token 用来在释放时确认锁仍属于自己：若锁已被判定过期并被别的进程接管，
  // 原持有者不能删掉新持有者的锁。
  const token = `${process.pid}-${randomBytes(6).toString('hex')}`;
  await mkdir(path.dirname(lockPath), { recursive: true });
  const deadline = Date.now() + LOCK_TIMEOUT_MS;
  for (;;) {
    try {
      const handle = await open(lockPath, 'wx');
      await handle.writeFile(`${token}\n`, 'utf8').catch(() => undefined);
      await handle.close();
      break;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      // Windows 上锁文件处于删除中（delete pending）时 open('wx') 可能返回 EPERM/EACCES，
      // 与“已被占用”等价，按重试处理。
      if (!code || !LOCK_BUSY_CODES.has(code)) throw error;
      const info = await stat(lockPath).catch(() => null);
      if (info && Date.now() - info.mtimeMs > LOCK_STALE_MS && (await stealStaleLock(lockPath))) continue;
      if (Date.now() > deadline) throw new Error(`等待例外文件锁超时：${lockPath}`);
      await sleep(LOCK_RETRY_MS);
    }
  }
  try {
    return await run();
  } finally {
    const holder = (await readFile(lockPath, 'utf8').catch(() => '')).trim();
    if (holder === token) await unlink(lockPath).catch(() => undefined);
  }
}

function envKey(config: Config): string | undefined {
  const key = process.env[config.reviewExceptions.keyEnv];
  return key && key.length >= 32 ? key : undefined;
}

async function localKey(config: Config, create: boolean): Promise<string | undefined> {
  try {
    const key = (await readFile(keyPath(config), 'utf8')).trim();
    return key.length >= 32 ? key : undefined;
  } catch {
    if (!create) return undefined;
    await mkdir(path.dirname(keyPath(config)), { recursive: true });
    const key = randomBytes(32).toString('hex');
    try {
      // 并发首次创建时只允许一个进程落地密钥，其余进程复用同一把密钥，
      // 否则先写入的条目会因为密钥被覆盖而全部验签失败。
      await writeFile(keyPath(config), `${key}\n`, { encoding: 'utf8', flag: 'wx' });
      return key;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      const existing = (await readFile(keyPath(config), 'utf8').catch(() => '')).trim();
      return existing.length >= 32 ? existing : undefined;
    }
  }
}

async function signingKey(config: Config, create: boolean): Promise<{ key?: string; source?: 'env' | 'local' }> {
  const fromEnv = envKey(config);
  if (fromEnv) return { key: fromEnv, source: 'env' };
  const local = await localKey(config, create);
  return local ? { key: local, source: 'local' } : {};
}

function signaturePayload(entry: Omit<ReviewExceptionEntry, 'signature'>): string {
  return JSON.stringify(canonical({
    version: 1,
    id: entry.id,
    unit: entry.unit,
    code: entry.code,
    match: entry.match ?? null,
    reason: entry.reason,
    approvedBy: entry.approvedBy,
    approvedAt: entry.approvedAt,
    expiresAt: entry.expiresAt,
    note: entry.note ?? null,
  }));
}

function sign(entry: Omit<ReviewExceptionEntry, 'signature'>, key: string): string {
  return createHmac('sha256', key).update(signaturePayload(entry), 'utf8').digest('hex');
}

function verify(entry: ReviewExceptionEntry, key: string): boolean {
  if (!/^[a-f0-9]{64}$/i.test(entry.signature ?? '')) return false;
  const expected = Buffer.from(sign(entry, key), 'hex');
  const supplied = Buffer.from(entry.signature, 'hex');
  return expected.length === supplied.length && timingSafeEqual(expected, supplied);
}

export function newExceptionId(input: { unit: string; code: string; match?: string; approvedAt: string }): string {
  return `exc-${createHash('sha256').update(JSON.stringify(canonical(input)), 'utf8').digest('hex').slice(0, 16)}`;
}

export interface ValidationResult {
  entries: ReviewExceptionEntry[];
  ignored: Array<{ id?: string; reason: string }>;
  missing: boolean;
  invalid: boolean;
  reason?: string;
}

export async function validateExceptions(config: Config, options: { now?: number } = {}): Promise<ValidationResult> {
  const now = options.now ?? Date.now();
  let raw: string;
  try {
    raw = await readFile(exceptionFilePath(config), 'utf8');
  } catch {
    return { entries: [], ignored: [], missing: true, invalid: false };
  }
  let file: ReviewExceptionFile;
  try {
    file = JSON.parse(raw) as ReviewExceptionFile;
  } catch (error) {
    return {
      entries: [],
      ignored: [],
      missing: false,
      invalid: true,
      reason: `例外文件不是合法 JSON：${(error as Error).message}`,
    };
  }
  if (file.schema !== 'eyeguard.review-exceptions/1' || file.project !== config.project) {
    return {
      entries: [],
      ignored: [],
      missing: false,
      invalid: true,
      reason: `例外文件 schema 或项目不匹配（schema=${file.schema ?? '缺失'}，project=${file.project ?? '缺失'}）`,
    };
  }
  if (!Array.isArray(file.exceptions)) {
    return { entries: [], ignored: [], missing: false, invalid: true, reason: '例外文件 exceptions 必须是数组' };
  }
  const keyCandidates: string[] = [];
  const fromEnv = envKey(config);
  if (fromEnv) keyCandidates.push(fromEnv);
  const local = await localKey(config, false);
  if (local && !keyCandidates.includes(local)) keyCandidates.push(local);
  if (file.exceptions.length > 0 && keyCandidates.length === 0) {
    return {
      entries: [],
      ignored: [],
      missing: false,
      invalid: true,
      reason: `缺少例外签名密钥：请设置 ${config.reviewExceptions.keyEnv}（至少 32 字节）或保留本地密钥文件 ${keyPath(config)}`,
    };
  }
  const entries: ReviewExceptionEntry[] = [];
  const ignored: Array<{ id?: string; reason: string }> = [];
  file.exceptions.forEach((entry, index) => {
    const label = `例外[${index}]`;
    if (!entry || typeof entry !== 'object') {
      ignored.push({ reason: `${label} 不是对象` });
      return;
    }
    for (const field of ['id', 'unit', 'code', 'reason', 'approvedBy', 'approvedAt', 'expiresAt'] as const) {
      if (typeof entry[field] !== 'string' || entry[field].trim() === '') {
        ignored.push({ ...(entry.id ? { id: entry.id } : {}), reason: `${label}.${field} 必须是非空字符串` });
        return;
      }
    }
    if (entry.match !== undefined && typeof entry.match !== 'string') {
      ignored.push({ id: entry.id, reason: `${label}.match 必须是字符串` });
      return;
    }
    if (entry.match !== undefined && entry.match.trim() === '') {
      ignored.push({ id: entry.id, reason: `${label}.match 不能为空字符串` });
      return;
    }
    if (entry.unit === '规格审批') {
      ignored.push({ id: entry.id, reason: '不允许对规格审批设置例外（规格必须走 spec-approve）' });
      return;
    }
    if (entry.code.startsWith('spec-') || entry.code.startsWith('consensus-')) {
      ignored.push({ id: entry.id, reason: `运行级门禁类别「${entry.code}」不可设置例外` });
      return;
    }
    const approvedAt = Date.parse(entry.approvedAt);
    const expiresAt = Date.parse(entry.expiresAt);
    if (!Number.isFinite(approvedAt) || !Number.isFinite(expiresAt)) {
      ignored.push({ id: entry.id, reason: `${label} 审批/过期时间不合法` });
      return;
    }
    if (approvedAt > now + 5 * 60 * 1000) {
      ignored.push({ id: entry.id, reason: `${label}.approvedAt 不能是未来时间` });
      return;
    }
    if (expiresAt <= approvedAt) {
      ignored.push({ id: entry.id, reason: `${label}.expiresAt 必须晚于 approvedAt` });
      return;
    }
    if (expiresAt <= now) {
      ignored.push({ id: entry.id, reason: `${label} 已过期（${entry.expiresAt}）` });
      return;
    }
    if (!keyCandidates.some((key) => verify(entry, key))) {
      ignored.push({ id: entry.id, reason: `${label} 签名校验失败` });
      return;
    }
    entries.push(entry);
  });
  const invalid = ignored.some((item) => item.reason.includes('签名校验失败')
    || item.reason.includes('不是合法 JSON')
    || item.reason.includes('schema')
    || item.reason.includes('不是对象')
    || item.reason.includes('必须是非空字符串')
    || item.reason.includes('时间不合法')
    || item.reason.includes('未来时间')
    || item.reason.includes('必须晚于')
    || item.reason.includes('不能为空字符串')
    || item.reason.includes('不可设置例外')
    || item.reason.includes('不允许对规格审批'));
  return { entries, ignored, missing: false, invalid };
}

export interface ExceptionUnitRef {
  name: string;
  verdict: SceneResult['verdict'];
  reasons: string[];
  scene?: SceneResult;
  apply: (verdict: 'pass') => void;
}

export async function applyReviewExceptions(
  config: Config,
  scenes: SceneResult[],
  joint: JointScenarioResult[] | undefined,
  explore: ExploreResult | undefined,
): Promise<ReviewExceptionReport | undefined> {
  if (!config.reviewExceptions.enabled) return undefined;
  const validation = await validateExceptions(config);
  const base: Omit<ReviewExceptionReport, 'status' | 'applied' | 'ignored'> = {
    enabled: true,
    autoClose: config.reviewExceptions.autoClose,
    file: exceptionFilePath(config),
    boundary: EXCEPTION_BOUNDARY,
  };
  if (validation.missing) {
    return {
      ...base,
      status: 'none',
      applied: [],
      ignored: [],
      reason: '未配置例外文件；本次没有自动关闭任何复核项',
    };
  }
  if (validation.invalid) {
    const samples = validation.ignored.map((item) => item.reason).slice(0, 3).join('；');
    return {
      ...base,
      status: 'invalid',
      applied: [],
      ignored: validation.ignored,
      reason: validation.reason
        ?? `例外文件存在无效条目（${samples || '未知原因'}），本次不自动关闭任何复核项`,
    };
  }
  const units: ExceptionUnitRef[] = [];
  for (const scene of scenes) {
    if (scene.verdict !== 'needs_review') continue;
    units.push({
      name: scene.name,
      verdict: scene.verdict,
      reasons: scene.reasons,
      scene,
      apply: () => { scene.verdict = 'pass'; },
    });
  }
  for (const scenario of joint ?? []) {
    if (scenario.verdict !== 'needs_review') continue;
    units.push({
      name: `联合:${scenario.name}`,
      verdict: scenario.verdict,
      reasons: scenario.reasons,
      apply: () => { scenario.verdict = 'pass'; },
    });
  }
  if (explore?.verdict === 'needs_review') {
    units.push({
      name: '探索',
      verdict: explore.verdict,
      reasons: explore.reasons,
      apply: () => { explore.verdict = 'pass'; },
    });
  }

  const applied: AppliedReviewException[] = [];
  const ignored = [...validation.ignored];
  let closed = 0;
  for (const unit of units) {
    const matched: ReviewExceptionEntry[] = [];
    let covered = true;
    for (const reason of unit.reasons) {
      const classified = classifyReviewReason(reason, unit.scene);
      if (!classified) { covered = false; break; }
      const entry = validation.entries.find((item) => item.unit === unit.name
        && item.code === classified.code
        && (item.match === undefined || reason.includes(item.match)));
      if (!entry) { covered = false; break; }
      if (!matched.includes(entry)) matched.push(entry);
    }
    if (!covered || matched.length === 0) continue;
    if (!config.reviewExceptions.autoClose) {
      ignored.push({
        reason: `单元「${unit.name}」的 ${unit.reasons.length} 条原因均被有效例外覆盖，但 review_exceptions.auto_close=false，只审计不关闭`,
      });
      continue;
    }
    const stamp = matched.map((entry) => `${entry.code}（${entry.approvedBy}，到期 ${entry.expiresAt}）`).join('；');
    unit.reasons.push(`已按签名例外关闭：${stamp}`);
    unit.apply('pass');
    closed += 1;
    for (const entry of matched) {
      if (!applied.some((item) => item.id === entry.id)) {
        applied.push({
          id: entry.id,
          unit: entry.unit,
          code: entry.code,
          ...(entry.match ? { match: entry.match } : {}),
          approvedBy: entry.approvedBy,
          expiresAt: entry.expiresAt,
        });
      }
    }
  }
  return {
    ...base,
    status: closed > 0 ? 'applied' : 'none',
    applied,
    ignored,
  };
}

export interface AddExceptionOptions {
  unit: string;
  code: string;
  match?: string;
  reason: string;
  approvedBy: string;
  expiresAt: string;
  note?: string;
}

export async function addException(config: Config, options: AddExceptionOptions): Promise<ReviewExceptionEntry> {
  const unit = options.unit.trim();
  const code = options.code.trim();
  const reason = options.reason.trim();
  const approvedBy = options.approvedBy.trim();
  if (!unit || !code || !reason || !approvedBy) throw new Error('unit/code/reason/approvedBy 不能为空');
  if (unit === '规格审批') throw new Error('不允许对规格审批设置例外；请使用 spec-approve');
  if (code.startsWith('spec-') || code.startsWith('consensus-')) {
    throw new Error(`运行级门禁类别「${code}」不可设置例外`);
  }
  if (options.match !== undefined && options.match.trim() === '') {
    throw new Error('match 不能为空字符串；不需要收窄时省略该参数');
  }
  const expires = Date.parse(options.expiresAt);
  if (!Number.isFinite(expires)) throw new Error('expiresAt 必须是合法时间');
  if (expires <= Date.now()) throw new Error('expiresAt 必须晚于当前时间');
  const approvedAt = nowIso();
  const id = newExceptionId({ unit, code, match: options.match, approvedAt });
  const signing = await signingKey(config, true);
  if (!signing.key) throw new Error('无法创建例外签名密钥');
  const base: Omit<ReviewExceptionEntry, 'signature'> = {
    id,
    unit,
    code,
    ...(options.match ? { match: options.match } : {}),
    reason,
    approvedBy,
    approvedAt,
    expiresAt: new Date(expires).toISOString(),
    ...(options.note ? { note: options.note } : {}),
  };
  const entry: ReviewExceptionEntry = { ...base, signature: sign(base, signing.key) };
  const file = exceptionFilePath(config);
  await withExceptionLock(file, async () => {
    let existing: ReviewExceptionFile;
    try {
      existing = JSON.parse(await readFile(file, 'utf8')) as ReviewExceptionFile;
      if (existing.schema !== 'eyeguard.review-exceptions/1' || existing.project !== config.project) {
        throw new Error('现有例外文件 schema 或项目不匹配，拒绝追加');
      }
      if (!Array.isArray(existing.exceptions)) throw new Error('现有例外文件 exceptions 不是数组');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      existing = { schema: 'eyeguard.review-exceptions/1', project: config.project, exceptions: [] };
    }
    existing.exceptions.push(entry);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFileAtomic(file, `${JSON.stringify(existing, null, 2)}\n`);
  });
  return entry;
}

export async function revokeException(config: Config, id: string): Promise<boolean> {
  const file = exceptionFilePath(config);
  return withExceptionLock(file, async () => {
    let existing: ReviewExceptionFile;
    try {
      existing = JSON.parse(await readFile(file, 'utf8')) as ReviewExceptionFile;
    } catch {
      return false;
    }
    const before = existing.exceptions?.length ?? 0;
    existing.exceptions = (existing.exceptions ?? []).filter((entry) => entry.id !== id);
    if (existing.exceptions.length === before) return false;
    await writeFileAtomic(file, `${JSON.stringify(existing, null, 2)}\n`);
    return true;
  });
}
