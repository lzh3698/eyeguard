import { createHash, randomBytes } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { access, lstat, mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import path from 'node:path';

export async function fileExists(filePath: string): Promise<boolean> {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

export async function ensureDir(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true });
}

export async function ensureSafeDir(root: string, target: string): Promise<string> {
  const canonicalRoot = await realpath(path.resolve(root));
  const resolvedTarget = path.resolve(canonicalRoot, target);
  if (!isPathInside(canonicalRoot, resolvedTarget)) throw new Error('目录路径越出可信根目录');
  const relative = path.relative(canonicalRoot, resolvedTarget);
  let current = canonicalRoot;
  if (relative === '') return current;
  for (const segment of relative.split(path.sep)) {
    current = path.join(current, segment);
    let info;
    try {
      info = await lstat(current);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      try {
        await mkdir(current);
      } catch (mkdirError) {
        // 多个 run 同时首次创建 .eyguard 时，另一个进程/协程可能已经建好目录；
        // EEXIST 不是错误，后面仍要 lstat 校验它确实是目录而不是符号链接。
        if ((mkdirError as NodeJS.ErrnoException).code !== 'EEXIST') throw mkdirError;
      }
      info = await lstat(current);
    }
    if (info.isSymbolicLink() || !info.isDirectory()) throw new Error(`目录路径包含符号链接或非目录：${current}`);
  }
  return current;
}

export async function createRunDirectory(
  root: string,
  parentRelativePath: string,
  namePrefix: string,
): Promise<{ id: string; dir: string }> {
  const parent = await ensureSafeDir(root, parentRelativePath);
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const id = makeRunId(namePrefix);
    const dir = path.join(parent, id);
    try {
      await mkdir(dir);
      return { id, dir };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
  }
  throw new Error('无法分配唯一运行目录');
}

export async function readJson<T>(filePath: string): Promise<T> {
  const text = await readFile(filePath, 'utf8');
  return JSON.parse(text) as T;
}

export async function writeJson(filePath: string, value: unknown): Promise<void> {
  await ensureDir(path.dirname(filePath));
  await writeFile(filePath, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

export function nowIso(): string {
  return new Date().toISOString();
}

export function safeSegment(value: string): string {
  const cleaned = value
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '-')
    .replace(/\s+/g, '-')
    .replace(/^\.+$/, '')
    .trim();
  return cleaned.length > 0 ? cleaned : 'unnamed';
}

export function assertContainerImageReference(value: string, label = '容器镜像'): void {
  if (!value || value.length > 255 || value !== value.trim() || /\s/.test(value) || value.startsWith('-')) {
    throw new Error(`${label}不是合法镜像引用`);
  }
  const digestParts = value.split('@');
  if (digestParts.length > 2) throw new Error(`${label}不是合法镜像引用`);
  const reference = digestParts[0]!;
  if (digestParts[1] !== undefined && !/^sha256:[a-fA-F0-9]{64}$/.test(digestParts[1])) {
    throw new Error(`${label}的 digest 必须是 sha256 加 64 位十六进制`);
  }
  const slash = reference.lastIndexOf('/');
  const colon = reference.lastIndexOf(':');
  const tagged = colon > slash;
  const name = tagged ? reference.slice(0, colon) : reference;
  const tag = tagged ? reference.slice(colon + 1) : undefined;
  if (tag !== undefined && !/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/.test(tag)) {
    throw new Error(`${label}不是合法镜像引用`);
  }
  const segments = name.split('/');
  if (segments.length > 1) {
    const registry = segments.shift()!;
    if (!/^(?:[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?)(?::\d{1,5})?$/.test(registry)) {
      throw new Error(`${label}的 registry 不合法`);
    }
    const port = registry.match(/:(\d{1,5})$/)?.[1];
    if (port && Number(port) > 65535) throw new Error(`${label}的 registry 端口不合法`);
  }
  if (segments.length === 0 || segments.some((part) => !/^[a-z0-9]+(?:(?:[._]|__|-+)[a-z0-9]+)*$/.test(part))) {
    throw new Error(`${label}不是合法镜像引用`);
  }
}

export function makeRunId(project: string): string {
  const d = new Date();
  const pad = (n: number): string => String(n).padStart(2, '0');
  const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
  const suffix = randomBytes(16).toString('hex');
  return `${safeSegment(project)}-${stamp}-${suffix}`;
}

export function toPosix(value: string): string {
  return value.split(path.sep).join('/');
}

export function relativeTo(base: string, target: string): string {
  return toPosix(path.relative(base, target));
}

export function isPathInside(root: string, target: string): boolean {
  const relative = path.relative(path.resolve(root), path.resolve(target));
  return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

export async function resolveProjectPath(projectDir: string, input: string, label = '项目路径'): Promise<string> {
  const target = path.resolve(projectDir, input);
  let resolvedTarget: string;
  try {
    resolvedTarget = await realpath(target);
  } catch (error) {
    // 目标不存在时无法做规范路径比较；原始拼写越界仍按越界处理，避免越界输入被静默跳过
    if ((error as NodeJS.ErrnoException).code === 'ENOENT' && !isPathInside(projectDir, target)) {
      throw new Error(`${label}越出项目目录：${input}`);
    }
    throw error;
  }
  // 两侧都取规范路径再比较：fs/promises.realpath 会展开 8.3 短名与 subst 盘符，
  // 若只比较原始字符串，短拼写 TEMP（如 CI runner）下的合法路径会被误判越界
  const resolvedRoot = await realpath(projectDir);
  if (!isPathInside(resolvedRoot, resolvedTarget)) throw new Error(`${label}解析后越出项目目录：${input}`);
  return resolvedTarget;
}

export function truncate(value: string, max = 300): string {
  if (value.length <= max) return value;
  return `${value.slice(0, max)}…`;
}

export async function sha256File(filePath: string): Promise<string> {
  const hash = createHash('sha256');
  await new Promise<void>((resolve, reject) => {
    const stream = createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', () => resolve());
  });
  return hash.digest('hex');
}

const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u206F\uFEFF]/g;

/** 去除不可见控制符与双向文本控制符，避免报告被视觉伪装。 */
export function stripControlChars(value: string): string {
  return value.replace(CONTROL_CHARS, '');
}

export function escapeHtml(value: string): string {
  return stripControlChars(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function formatPercent(ratio: number | undefined): string {
  if (ratio === undefined || Number.isNaN(ratio)) return '-';
  return `${(ratio * 100).toFixed(3)}%`;
}

export function verdictLabel(verdict: string): string {
  if (verdict === 'pass') return '可发布';
  if (verdict === 'needs_review') return '需复核';
  return '阻断';
}
