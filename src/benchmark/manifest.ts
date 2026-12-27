// E-101 基准清单解析与确定性缺陷注入；清单坏输入/非法路径一律失败闭合。
import { parse as parseYaml } from 'yaml';
import { isObject } from '../config/primitives.js';
import {
  BENCHMARK_DOMAINS,
  type BenchmarkCase,
  type BenchmarkDomain,
  type BenchmarkFilePatch,
  type BenchmarkInjection,
  type BenchmarkManifest,
  type BenchmarkVariant,
} from './types.js';

const VERDICTS = new Set(['pass', 'needs_review', 'blocked']);
const DOMAINS = new Set<string>(BENCHMARK_DOMAINS);

function fail(message: string): never {
  throw new Error(`benchmark manifest：${message}`);
}

function parseInjection(value: unknown, label: string): BenchmarkInjection {
  if (!isObject(value)) return fail(`${label} 必须是对象`);
  const op = value.op;
  if (op !== 'set' && op !== 'append' && op !== 'delete') {
    return fail(`${label}.op 只支持 set / append / delete`);
  }
  const path = value.path;
  if (typeof path !== 'string' || !path.trim()) fail(`${label}.path 必须是非空字符串`);
  if (op === 'delete') return { op, path: path.trim() };
  if (!('value' in value)) fail(`${label}.value 缺失`);
  return { op, path: path.trim(), value: value.value };
}

function parseVariant(value: unknown, label: string): BenchmarkVariant {
  if (!isObject(value)) return fail(`${label} 必须是对象`);
  const id = typeof value.id === 'string' ? value.id.trim() : '';
  if (!id) fail(`${label}.id 必须是非空字符串`);
  const kind = value.kind;
  if (kind !== 'defect' && kind !== 'control') fail(`${label}.kind 只支持 defect / control`);
  const expectedVerdict = value.expected_verdict ?? value.expectedVerdict;
  if (typeof expectedVerdict !== 'string' || !VERDICTS.has(expectedVerdict)) {
    fail(`${label}.expected_verdict 必须是 pass / needs_review / blocked`);
  }
  if (kind === 'defect' && expectedVerdict === 'pass') {
    fail(`${label} defect 变体的 expected_verdict 不能为 pass`);
  }
  if (kind === 'control' && expectedVerdict !== 'pass') {
    fail(`${label} control 变体的 expected_verdict 必须是 pass`);
  }
  const defectCategoryRaw = value.defect_category ?? value.defectCategory;
  const defectCategory = defectCategoryRaw === undefined
    ? undefined
    : typeof defectCategoryRaw === 'string' && defectCategoryRaw.trim()
      ? defectCategoryRaw.trim()
      : fail(`${label}.defect_category 必须是非空字符串`);
  if (kind === 'defect' && !defectCategory) fail(`${label} defect 变体必须提供 defect_category`);
  if (kind === 'control' && defectCategory) fail(`${label} control 变体不允许提供 defect_category`);
  const core = value.core === undefined ? true : value.core;
  if (typeof core !== 'boolean') fail(`${label}.core 必须是布尔值`);
  const readSelector = (field: 'expected_scene' | 'expected_check', alias: 'expectedScene' | 'expectedCheck'): string | undefined => {
    const raw = value[field] ?? value[alias];
    if (raw === undefined) return undefined;
    if (typeof raw !== 'string' || !raw.trim()) fail(`${label}.${field} 必须是非空字符串`);
    return raw.trim();
  };
  const expectedScene = readSelector('expected_scene', 'expectedScene');
  const expectedCheck = readSelector('expected_check', 'expectedCheck');
  const rootCauseRaw = value.expected_root_cause ?? value.expectedRootCause;
  let expectedRootCause: string | undefined;
  if (rootCauseRaw !== undefined) {
    if (typeof rootCauseRaw !== 'string' || !rootCauseRaw.trim()) fail(`${label}.expected_root_cause 必须是非空字符串`);
    expectedRootCause = rootCauseRaw.trim();
  }
  const sourceRaw = value.source;
  let source: string | undefined;
  if (sourceRaw !== undefined) {
    if (typeof sourceRaw !== 'string' || !sourceRaw.trim()) fail(`${label}.source 必须是非空字符串`);
    source = sourceRaw.trim();
    if (source.includes('..') || /^[\\/]/.test(source)) fail(`${label}.source 必须是仓库内相对路径`);
  }
  const injectRaw = value.inject === undefined ? [] : value.inject;
  if (!Array.isArray(injectRaw)) fail(`${label}.inject 必须是数组`);
  const inject = injectRaw.map((item, index) => parseInjection(item, `${label}.inject[${index}]`));
  const filePatchesRaw = value.file_patches ?? value.filePatches ?? [];
  if (!Array.isArray(filePatchesRaw)) fail(`${label}.file_patches 必须是数组`);
  const filePatches = filePatchesRaw.map((item, index): BenchmarkFilePatch => {
    const patchLabel = `${label}.file_patches[${index}]`;
    if (!isObject(item)) return fail(`${patchLabel} 必须是对象`);
    const patchPath = typeof item.path === 'string' ? item.path.trim() : '';
    if (!patchPath) fail(`${patchLabel}.path 必须是非空字符串`);
    if (patchPath.includes('..') || /^[\\/]/.test(patchPath)) fail(`${patchLabel}.path 必须是相对路径`);
    const search = item.search === undefined ? undefined : typeof item.search === 'string' && item.search.length > 0
      ? item.search : fail(`${patchLabel}.search 必须是非空字符串`);
    const replace = item.replace === undefined ? undefined : typeof item.replace === 'string'
      ? item.replace : fail(`${patchLabel}.replace 必须是字符串`);
    const append = item.append === undefined ? undefined : typeof item.append === 'string' && item.append.length > 0
      ? item.append : fail(`${patchLabel}.append 必须是非空字符串`);
    if (replace !== undefined && search === undefined) fail(`${patchLabel}.replace 仅在提供 search 时允许`);
    if (search === undefined && append === undefined) fail(`${patchLabel} 必须提供 search 或 append`);
    return {
      path: patchPath,
      ...(search !== undefined ? { search } : {}),
      ...(replace !== undefined ? { replace } : {}),
      ...(append !== undefined ? { append } : {}),
    };
  });
  if (kind === 'control' && (inject.length > 0 || filePatches.length > 0)) {
    fail(`${label} control 变体不应注入缺陷补丁（必须保持基线对照）`);
  }
  const envRaw = value.env === undefined ? {} : value.env;
  if (!isObject(envRaw)) fail(`${label}.env 必须是对象`);
  const env: Record<string, string> = {};
  for (const [key, item] of Object.entries(envRaw)) {
    if (typeof item !== 'string') fail(`${label}.env.${key} 必须是字符串`);
    env[key] = item;
  }
  const notes = value.notes === undefined ? undefined : typeof value.notes === 'string' && value.notes.trim()
    ? value.notes.trim()
    : fail(`${label}.notes 必须是非空字符串`);
  return {
    id,
    kind,
    ...(defectCategory ? { defectCategory } : {}),
    core,
    expectedVerdict: expectedVerdict as BenchmarkVariant['expectedVerdict'],
    ...(expectedScene ? { expectedScene } : {}),
    ...(expectedCheck ? { expectedCheck } : {}),
    ...(expectedRootCause ? { expectedRootCause } : {}),
    ...(source ? { source } : {}),
    ...(inject.length > 0 ? { inject } : {}),
    ...(filePatches.length > 0 ? { filePatches } : {}),
    ...(Object.keys(env).length > 0 ? { env } : {}),
    ...(notes ? { notes } : {}),
  };
}

function parseCase(value: unknown, index: number): BenchmarkCase {
  const label = `cases[${index}]`;
  if (!isObject(value)) return fail(`${label} 必须是对象`);
  const id = typeof value.id === 'string' ? value.id.trim() : '';
  if (!id) fail(`${label}.id 必须是非空字符串`);
  const domainRaw = value.domain;
  if (typeof domainRaw !== 'string' || !DOMAINS.has(domainRaw)) {
    fail(`${label}.domain 必须是 ${BENCHMARK_DOMAINS.join(' / ')} 之一`);
  }
  const environment = typeof value.environment === 'string' ? value.environment.trim() : '';
  if (!environment) fail(`${label}.environment 必须是非空字符串`);
  if (/^(?:mock|fake|stub)$/i.test(environment)) {
    fail(`${label}.environment 不得把 mock/fake/stub 冒充真实环境基线；请如实标注本地/真实环境`);
  }
  const source = typeof value.source === 'string' ? value.source.trim() : '';
  if (!source) fail(`${label}.source 必须是非空字符串`);
  if (source.includes('..') || /^[\\/]/.test(source)) fail(`${label}.source 必须是仓库内相对路径`);
  const variantsRaw = value.variants;
  if (!Array.isArray(variantsRaw) || variantsRaw.length === 0) fail(`${label}.variants 必须是非空数组`);
  const variants = variantsRaw.map((item, variantIndex) => parseVariant(item, `${label}.variants[${variantIndex}]`));
  const variantIds = new Set<string>();
  for (const variant of variants) {
    if (variantIds.has(variant.id)) fail(`${label}.variants id 重复：${variant.id}`);
    variantIds.add(variant.id);
  }
  if (!variants.some((variant) => variant.kind === 'control')) {
    fail(`${label} 必须至少包含一个 control 变体用于统计 false positive`);
  }
  const description = value.description === undefined ? undefined : typeof value.description === 'string' && value.description.trim()
    ? value.description.trim()
    : fail(`${label}.description 必须是非空字符串`);
  return {
    id,
    domain: domainRaw as BenchmarkDomain,
    environment,
    source,
    ...(description ? { description } : {}),
    variants,
  };
}

export function parseBenchmarkManifest(value: unknown): BenchmarkManifest {
  if (!isObject(value)) return fail('根节点必须是对象');
  if (value.schema !== 'eyeguard.benchmark-manifest/1') {
    fail('schema 必须是 eyeguard.benchmark-manifest/1');
  }
  const name = typeof value.name === 'string' && value.name.trim() ? value.name.trim() : fail('name 必须是非空字符串');
  if (!Array.isArray(value.cases) || value.cases.length === 0) fail('cases 必须是非空数组');
  const cases = value.cases.map((item, index) => parseCase(item, index));
  const caseIds = new Set<string>();
  for (const item of cases) {
    if (caseIds.has(item.id)) fail(`cases id 重复：${item.id}`);
    caseIds.add(item.id);
  }
  const domains = new Set(cases.map((item) => item.domain));
  const missing = BENCHMARK_DOMAINS.filter((domain) => !domains.has(domain));
  if (missing.length > 0) fail(`缺少域覆盖：${missing.join('、')}`);
  return { schema: 'eyeguard.benchmark-manifest/1', name, cases };
}

export function parseBenchmarkManifestText(text: string): BenchmarkManifest {
  let parsed: unknown;
  try {
    parsed = parseYaml(text);
  } catch (error) {
    throw new Error(`benchmark manifest 解析失败：${(error as Error).message}`);
  }
  return parseBenchmarkManifest(parsed);
}

interface PathToken {
  key: string | number;
}

function parsePath(path: string): PathToken[] {
  const tokens: PathToken[] = [];
  const pattern = /([^.[\]]+)|\[(\d+)\]/g;
  let match: RegExpExecArray | null;
  let consumed = 0;
  while ((match = pattern.exec(path)) !== null) {
    const gap = path.slice(consumed, match.index);
    if (gap !== '' && gap !== '.') fail(`注入路径无法解析：${path}`);
    if (match[1] !== undefined) tokens.push({ key: match[1] });
    else tokens.push({ key: Number(match[2]) });
    consumed = match.index + match[0].length;
  }
  if (consumed !== path.length || tokens.length === 0) fail(`注入路径无法解析：${path}`);
  return tokens;
}

function parentOf(root: unknown, tokens: PathToken[], path: string): { parent: Record<string, unknown> | unknown[]; last: PathToken } {
  let current: unknown = root;
  for (let index = 0; index < tokens.length - 1; index += 1) {
    const token = tokens[index]!;
    if (typeof token.key === 'number') {
      if (!Array.isArray(current)) fail(`注入路径的数组索引无效：${path}`);
      current = current[token.key];
    } else {
      if (!isObject(current)) fail(`注入路径的父节点不是对象：${path}`);
      if (!(token.key in current)) {
        const next = tokens[index + 1]!;
        if (typeof next.key === 'number') fail(`注入路径缺少数组：${path}`);
        current[token.key] = {};
      }
      current = (current as Record<string, unknown>)[token.key];
    }
    if (current === undefined || current === null) fail(`注入路径不存在：${path}`);
  }
  if (!isObject(current) && !Array.isArray(current)) fail(`注入路径的父节点不可写：${path}`);
  return { parent: current as Record<string, unknown> | unknown[], last: tokens[tokens.length - 1]! };
}

/** 对配置文档深拷贝后应用注入补丁；set 可创建缺失的中间对象，但禁止越界数组索引。 */
export function applyBenchmarkInjections<T>(document: T, injections: readonly BenchmarkInjection[] = []): T {
  const root = structuredClone(document);
  for (const injection of injections) {
    const tokens = parsePath(injection.path);
    const { parent: container, last } = parentOf(root, tokens, injection.path);
    if (typeof last.key === 'number') {
      if (!Array.isArray(container)) fail(`注入路径不是数组：${injection.path}`);
      if (injection.op === 'set') {
        if (last.key < 0 || last.key >= container.length) fail(`数组索引越界：${injection.path}`);
        container[last.key] = structuredClone(injection.value);
      } else if (injection.op === 'append') {
        if (last.key !== container.length) fail(`append 路径必须指向数组末尾：${injection.path}`);
        container.push(structuredClone(injection.value));
      } else {
        if (last.key < 0 || last.key >= container.length) fail(`数组索引越界：${injection.path}`);
        container.splice(last.key, 1);
      }
      continue;
    }
    if (Array.isArray(container)) fail(`注入路径不是对象：${injection.path}`);
    if (injection.op === 'set') {
      container[last.key] = structuredClone(injection.value);
    } else if (injection.op === 'append') {
      let existing = container[last.key];
      if (existing === undefined) {
        existing = [];
        container[last.key] = existing;
      }
      if (!Array.isArray(existing)) fail(`append 目标不是数组：${injection.path}`);
      existing.push(structuredClone(injection.value));
    } else {
      if (!(last.key in container)) fail(`删除路径不存在：${injection.path}`);
      delete container[last.key];
    }
  }
  return root;
}

/** 对源文件文本应用注入补丁：search/replace 必须命中一次，append 追加到末尾；不改原文件。 */
export function applyBenchmarkFilePatches(content: string, patches: readonly BenchmarkFilePatch[] = []): string {
  let result = content;
  for (const patch of patches) {
    if (patch.search !== undefined) {
      const first = result.indexOf(patch.search);
      if (first < 0) throw new Error(`benchmark 文件补丁未找到 search 片段：${patch.path}`);
      if (result.indexOf(patch.search, first + patch.search.length) >= 0) {
        throw new Error(`benchmark 文件补丁 search 片段不唯一：${patch.path}`);
      }
      result = patch.replace !== undefined
        ? `${result.slice(0, first)}${patch.replace}${result.slice(first + patch.search.length)}`
        : `${result.slice(0, first)}${result.slice(first + patch.search.length)}`;
    }
    if (patch.append !== undefined) result += patch.append;
  }
  return result;
}
