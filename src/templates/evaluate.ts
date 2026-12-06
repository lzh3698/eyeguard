import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import type {
  CheckResult,
  CliExecRecord,
  ContractTemplateConfig,
  IdempotentTemplateConfig,
  MetamorphicRelationConfig,
  MetamorphicRelationType,
  MetamorphicTemplateConfig,
  StateMachineTemplateConfig,
  SumConservationTemplateConfig,
  TemplateConfig,
} from '../types.js';
import type { ApiRequestOutcome } from '../adapters/api.js';
import type { MetamorphicRelationRun, MetamorphicTemplateRun } from '../adapters/metamorphic.js';
import { getPath, schemaError } from '../adapters/evaluate.js';
import { safeSegment, truncate } from '../util.js';

export interface TemplateEvaluationInput {
  type: 'api' | 'cli';
  configDir: string;
  requests: ApiRequestOutcome[];
  executions: CliExecRecord[];
  metamorphic?: MetamorphicTemplateRun[];
}

type TemplateStatus = 'pass' | 'fail' | 'unknown' | 'not_run';

function templateResult(
  id: string,
  type: 'deterministic' | 'protocol',
  kind: 'contract' | 'invariant' | 'state_machine' | 'metamorphic',
  description: string,
  status: TemplateStatus,
  detail: string,
): CheckResult {
  return { id, source: 'template', type, kind, description, status, detail };
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function formatNumber(value: number): string {
  return String(Math.round(value * 1e6) / 1e6);
}

function defaultDescription(template: TemplateConfig): string {
  if (template.description) return template.description;
  switch (template.kind) {
    case 'contract':
      return `契约：OpenAPI ${template.spec} 校验全部请求`;
    case 'sum_conservation':
      return `不变量：${template.array_path}[].${template.field_path} 之和等于 ${template.total_path ?? `期望值 ${template.expected}`}`;
    case 'idempotent':
      return '幂等：重复请求的状态与响应体一致';
    case 'state_machine':
      return `状态机：${template.transitions.length} 条合法转移`;
    case 'metamorphic':
      return `变形关系：${template.relations.length} 条（${template.relations.map((relation) => METAMORPHIC_TYPE_LABELS[relation.type]).join('、')}）`;
  }
}

const METAMORPHIC_TYPE_LABELS: Record<MetamorphicRelationType, string> = {
  order_independence: '顺序无关',
  round_trip: '往返一致',
  scale_invariance: '缩放不变',
};

function metamorphicRelationDescription(relation: MetamorphicRelationConfig): string {
  if (relation.description) return relation.description;
  switch (relation.type) {
    case 'order_independence':
      return `顺序无关：${relation.requests?.length ?? 0} 个请求按两种顺序执行后终态一致`;
    case 'round_trip':
      return '往返一致：produce → consume（consume 以 produce 响应为载荷）→ 二次 produce 结果一致';
    case 'scale_invariance': {
      const scales = relation.scales ?? [];
      return `缩放不变：计划重复 ${scales[0] ?? '?'} 次与 ${scales[1] ?? '?'} 次终态一致`;
    }
  }
}

function previewValue(value: unknown): string {
  if (value === undefined) return '(缺失)';
  try {
    return truncate(typeof value === 'string' ? value : JSON.stringify(value), 260);
  } catch {
    return truncate(String(value), 260);
  }
}

function jsonEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== typeof b || a === null || b === null) return false;
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false;
    return a.every((item, index) => jsonEqual(item, b[index]));
  }
  if (isObject(a) && isObject(b)) {
    const keysA = Object.keys(a).sort();
    const keysB = Object.keys(b).sort();
    if (keysA.length !== keysB.length || keysA.some((key, index) => key !== keysB[index])) return false;
    return keysA.every((key) => jsonEqual(a[key], b[key]));
  }
  return normalizeBodyKey(a) === normalizeBodyKey(b);
}

interface ValueDiff {
  path: string;
  a: unknown;
  b: unknown;
}

function firstDiff(a: unknown, b: unknown, path = '$'): ValueDiff | undefined {
  if (jsonEqual(a, b)) return undefined;
  if (Array.isArray(a) && Array.isArray(b)) {
    const length = Math.max(a.length, b.length);
    for (let index = 0; index < length; index += 1) {
      const diff = firstDiff(a[index], b[index], `${path}[${index}]`);
      if (diff) return diff;
    }
    return undefined;
  }
  if (isObject(a) && isObject(b)) {
    const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])].sort();
    for (const key of keys) {
      const diff = firstDiff(a[key], b[key], `${path}.${key}`);
      if (diff) return diff;
    }
    return undefined;
  }
  return { path, a, b };
}

function diffDetail(diff: ValueDiff | undefined): string {
  if (!diff) return '';
  return `首个差异 ${diff.path}：${previewValue(diff.a)} vs ${previewValue(diff.b)}`;
}

function extractState(outcome: ApiRequestOutcome, path: string | undefined): unknown | string {
  if (outcome.body === undefined || outcome.body === null) {
    return '响应体为空或不可解析，无法提取终态';
  }
  if (path === undefined || path === '') return outcome.body;
  const value = getPath(outcome.body, path);
  if (value === undefined) {
    return `状态路径 ${path} 在响应中不存在`;
  }
  return value;
}

function evaluateMetamorphicRelation(
  run: MetamorphicRelationRun,
  templateIndex: number,
): CheckResult {
  const description = metamorphicRelationDescription(run.relation);
  const id = `tpl-${templateIndex}-metamorphic-${run.relationIndex}-${run.type}`;
  if (run.error) {
    return templateResult(id, 'deterministic', 'metamorphic', description, 'unknown', run.error);
  }
  if (run.type === 'order_independence' || run.type === 'scale_invariance') {
    const branchA = run.branches[0];
    const branchB = run.branches[1];
    if (!branchA || !branchB) {
      return templateResult(id, 'deterministic', 'metamorphic', description, 'unknown',
        `变形关系只完成了 ${run.branches.length}/2 个分支，结果不完整`);
    }
    const stateA = extractState(branchA.state, run.relation.state_path);
    const stateB = extractState(branchB.state, run.relation.state_path);
    if (typeof stateA === 'string') {
      return templateResult(id, 'deterministic', 'metamorphic', description, 'unknown', stateA);
    }
    if (typeof stateB === 'string') {
      return templateResult(id, 'deterministic', 'metamorphic', description, 'unknown', stateB);
    }
    const diff = firstDiff(stateA, stateB, run.relation.state_path ? `$.${run.relation.state_path}` : `$`);
    if (diff) {
      return templateResult(id, 'deterministic', 'metamorphic', description, 'fail',
        `${branchA.label || '分支 A'} 终态 ${previewValue(stateA)}；${branchB.label || '分支 B'} 终态 ${previewValue(stateB)}；${diffDetail(diff)}（最小反例）`);
    }
    return templateResult(id, 'deterministic', 'metamorphic', description, 'pass',
      `${branchA.label || '分支 A'} 与 ${branchB.label || '分支 B'} 终态一致${run.relation.state_path ? `（${run.relation.state_path}）` : ''}`);
  }
  const produce = run.produce;
  const produceAgain = run.produceAgain;
  if (!produce || !produceAgain) {
    return templateResult(id, 'deterministic', 'metamorphic', description, 'unknown',
      '变形关系没有完成完整的 produce → consume → produce 链路，结果不完整');
  }
  const valueA = extractState(produce, run.relation.state_path);
  const valueB = extractState(produceAgain, run.relation.state_path);
  if (typeof valueA === 'string') {
    return templateResult(id, 'deterministic', 'metamorphic', description, 'unknown', valueA);
  }
  if (typeof valueB === 'string') {
    return templateResult(id, 'deterministic', 'metamorphic', description, 'unknown', valueB);
  }
  if (produce.status !== produceAgain.status) {
    return templateResult(id, 'deterministic', 'metamorphic', description, 'fail',
      `往返前后状态码不一致（${produce.status ?? 'null'} vs ${produceAgain.status ?? 'null'}）`);
  }
  const diff = firstDiff(valueA, valueB, run.relation.state_path ? `$.${run.relation.state_path}` : `$`);
  if (diff) {
    return templateResult(id, 'deterministic', 'metamorphic', description, 'fail',
      `往返前 ${previewValue(valueA)}；往返后 ${previewValue(valueB)}；${diffDetail(diff)}（最小反例）`);
  }
  return templateResult(id, 'deterministic', 'metamorphic', description, 'pass',
    '往返前后结果一致');
}

function evaluateMetamorphicTemplate(
  run: MetamorphicTemplateRun,
  templateIndex: number,
): CheckResult[] {
  return run.relations.map((relationRun) => evaluateMetamorphicRelation(relationRun, templateIndex));
}

const UNSUPPORTED_SCHEMA_KEYWORDS = new Set([
  'oneOf',
  'anyOf',
  'allOf',
  'not',
  'additionalProperties',
  'multipleOf',
  'exclusiveMinimum',
  'exclusiveMaximum',
  'minProperties',
  'maxProperties',
  'patternProperties',
  'dependencies',
  'dependentSchemas',
  'if',
  'then',
  'else',
  'prefixItems',
  'contains',
]);

interface SchemaScan {
  unsupported: string[];
  formats: string[];
}

function scanSchema(schema: unknown, at: string, scan: SchemaScan): void {
  if (Array.isArray(schema)) {
    schema.forEach((item, index) => scanSchema(item, `${at}[${index}]`, scan));
    return;
  }
  if (!isObject(schema)) return;
  for (const [key, value] of Object.entries(schema)) {
    if (UNSUPPORTED_SCHEMA_KEYWORDS.has(key)) {
      scan.unsupported.push(`${at}.${key}`);
      continue;
    }
    if (key === 'pattern') {
      try {
        new RegExp(String(value));
      } catch {
        scan.unsupported.push(`${at}.pattern（正则非法）`);
      }
      continue;
    }
    if (key === 'format' && typeof value === 'string') {
      scan.formats.push(value);
      continue;
    }
    if (key === 'properties' && isObject(value)) {
      for (const [name, child] of Object.entries(value)) {
        scanSchema(child, `${at}.properties.${name}`, scan);
      }
      continue;
    }
    if (key === 'items') {
      scanSchema(value, `${at}.items`, scan);
    }
  }
}

function resolvePointer(doc: Record<string, unknown>, ref: string): unknown {
  if (!ref.startsWith('#/')) return undefined;
  const parts = ref
    .slice(2)
    .split('/')
    .map((part) => part.replace(/~1/g, '/').replace(/~0/g, '~'));
  let current: unknown = doc;
  for (const part of parts) {
    if (!isObject(current)) {
      if (Array.isArray(current)) {
        const index = Number(part);
        if (!Number.isInteger(index)) return undefined;
        current = current[index];
        continue;
      }
      return undefined;
    }
    current = current[part];
  }
  return current;
}

function resolveRefs(
  doc: Record<string, unknown>,
  node: unknown,
  seen: Set<string>,
): { value?: unknown; error?: string } {
  if (Array.isArray(node)) {
    const out: unknown[] = [];
    for (const item of node) {
      const resolved = resolveRefs(doc, item, seen);
      if (resolved.error) return resolved;
      out.push(resolved.value);
    }
    return { value: out };
  }
  if (!isObject(node)) return { value: node };
  if (typeof node.$ref === 'string') {
    const ref = node.$ref;
    if (seen.has(ref)) return { error: `契约 $ref 存在循环：${ref}` };
    const target = resolvePointer(doc, ref);
    if (target === undefined) return { error: `契约 $ref 无法解析：${ref}` };
    const next = new Set(seen);
    next.add(ref);
    return resolveRefs(doc, target, next);
  }
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(node)) {
    const resolved = resolveRefs(doc, value, seen);
    if (resolved.error) return resolved;
    out[key] = resolved.value;
  }
  return { value: out };
}

interface ContractOperation {
  method: string;
  pathPattern: string;
  regex: RegExp;
  operation: Record<string, unknown>;
}

async function loadOpenApi(
  configDir: string,
  spec: string,
): Promise<{ doc?: Record<string, unknown>; error?: string }> {
  const abs = path.resolve(configDir, spec);
  let text: string;
  try {
    text = await readFile(abs, 'utf8');
  } catch (error) {
    return { error: `契约文件无法读取：${spec}（${truncate((error as Error).message, 200)}）` };
  }
  let doc: unknown;
  try {
    doc = /\.json$/i.test(abs) ? JSON.parse(text) : parseYaml(text);
  } catch (error) {
    return { error: `契约文件解析失败：${spec}（${truncate((error as Error).message, 200)}）` };
  }
  if (!isObject(doc)) return { error: `契约根节点必须是对象：${spec}` };
  if (typeof doc.openapi !== 'string' || !doc.openapi.startsWith('3.')) {
    return { error: `仅支持 OpenAPI 3.x 契约（当前 openapi=${String(doc.openapi)}）：${spec}` };
  }
  return { doc };
}

function compileOperations(doc: Record<string, unknown>): { operations: ContractOperation[]; error?: string } {
  if (!isObject(doc.paths)) return { operations: [], error: '契约缺少 paths 对象' };
  const methods = ['get', 'post', 'put', 'patch', 'delete', 'head', 'options'];
  const operations: ContractOperation[] = [];
  for (const [pathPattern, item] of Object.entries(doc.paths)) {
    if (!pathPattern.startsWith('/') || !isObject(item)) continue;
    const regexSource = pathPattern
      .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      .replace(/\\\{[^/]+?\\\}/g, '[^/]+');
    const regex = new RegExp(`^${regexSource}$`);
    for (const method of methods) {
      const operation = item[method];
      if (!isObject(operation)) continue;
      operations.push({ method: method.toUpperCase(), pathPattern, regex, operation });
    }
  }
  if (operations.length === 0) return { operations, error: '契约没有声明任何操作' };
  return { operations };
}

function pickJsonMediaKey(content: Record<string, unknown>): string | undefined {
  if ('application/json' in content) return 'application/json';
  const keys = Object.keys(content);
  return keys.find((key) => key.toLowerCase().endsWith('+json')) ?? (keys.includes('*/*') ? '*/*' : undefined);
}

function responsePathname(outcome: ApiRequestOutcome): string | undefined {
  try {
    return new URL(outcome.record.url).pathname;
  } catch {
    return undefined;
  }
}

function evaluateContract(
  template: ContractTemplateConfig,
  doc: Record<string, unknown>,
  operations: ContractOperation[],
  input: TemplateEvaluationInput,
  templateIndex: number,
): CheckResult[] {
  const description = defaultDescription(template);
  const requestOutcomes = input.requests;
  if (requestOutcomes.length === 0) {
    return [templateResult(
      `tpl-${templateIndex}-contract`,
      'protocol',
      'contract',
      description,
      'unknown',
      '场景没有执行任何 API 请求，契约未校验',
    )];
  }
  return requestOutcomes.map((outcome, index) => {
    const id = `tpl-${templateIndex}-${safeSegment(outcome.record.name || `request-${index + 1}`)}`;
    const method = outcome.record.method.toUpperCase();
    const pathname = responsePathname(outcome);
    if (pathname === undefined) {
      return templateResult(id, 'protocol', 'contract', description, 'unknown',
        `请求 ${outcome.record.name} 的 URL 无法解析，契约未校验`);
    }
    if (outcome.error) {
      return templateResult(id, 'protocol', 'contract', description, 'unknown',
        `请求 ${outcome.record.name}（${method} ${pathname}）未得到响应：${truncate(outcome.error, 200)}`);
    }
    const matched = operations
      .filter((operation) => operation.method === method && operation.regex.test(pathname))
      .sort((a, b) => b.pathPattern.length - a.pathPattern.length)[0];
    if (!matched) {
      return templateResult(id, 'protocol', 'contract', description, 'unknown',
        `${method} ${pathname} 未在契约中声明（契约范围外，不下结论）`);
    }
    const responses = isObject(matched.operation.responses) ? matched.operation.responses : undefined;
    if (!responses) {
      return templateResult(id, 'protocol', 'contract', description, 'unknown',
        `契约操作 ${method} ${matched.pathPattern} 未声明 responses`);
    }
    const status = outcome.status;
    if (status === undefined) {
      return templateResult(id, 'protocol', 'contract', description, 'unknown',
        `请求 ${outcome.record.name} 没有状态码，无法比对契约`);
    }
    const declaredKeys = Object.keys(responses);
    const entry = responses[String(status)] ?? responses.default;
    if (entry === undefined) {
      return templateResult(id, 'protocol', 'contract', description, 'fail',
        `${method} ${pathname} 返回 ${status}，未在契约中声明（已声明：${declaredKeys.join('、') || '无'}）`);
    }
    if (!isObject(entry)) {
      return templateResult(id, 'protocol', 'contract', description, 'unknown',
        `契约 ${method} ${matched.pathPattern} 的 ${status} 响应声明不是对象`);
    }
    const content = isObject(entry.content) ? entry.content : undefined;
    let schemaNode: unknown;
    let declaredJson = false;
    if (content) {
      const mediaKey = pickJsonMediaKey(content);
      if (mediaKey) {
        declaredJson = true;
        const media = content[mediaKey];
        if (isObject(media) && media.schema !== undefined) schemaNode = media.schema;
      }
    }
    if (schemaNode === undefined) {
      if (declaredJson) {
        return templateResult(id, 'protocol', 'contract', description, 'unknown',
          `${method} ${pathname} 的 ${status} 响应声明为 JSON，但契约没有 schema，未校验结构`);
      }
      return templateResult(id, 'protocol', 'contract', description, 'pass',
        `${method} ${pathname} 返回 ${status}，状态码在契约内（未声明响应体结构）`);
    }
    const resolved = resolveRefs(doc, schemaNode, new Set());
    if (resolved.error) {
      return templateResult(id, 'protocol', 'contract', description, 'unknown', resolved.error);
    }
    const scan: SchemaScan = { unsupported: [], formats: [] };
    scanSchema(resolved.value, '$', scan);
    if (scan.unsupported.length > 0) {
      return templateResult(id, 'protocol', 'contract', description, 'unknown',
        `契约包含暂不支持的校验关键字：${scan.unsupported.slice(0, 5).join('、')}${scan.unsupported.length > 5 ? ' 等' : ''}`);
    }
    const error = schemaError(outcome.body, resolved.value, '$');
    const formatNote = scan.formats.length > 0
      ? `（契约含 format 标注但未强制：${[...new Set(scan.formats)].join('、')}）`
      : '';
    if (error) {
      return templateResult(id, 'protocol', 'contract', description, 'fail',
        `${method} ${pathname} 响应不符合契约：${truncate(error, 300)}${formatNote}`);
    }
    return templateResult(id, 'protocol', 'contract', description, 'pass',
      `${method} ${pathname} 返回 ${status}，状态码与响应结构符合契约${formatNote}`);
  });
}

function evaluateSumConservation(
  template: SumConservationTemplateConfig,
  input: TemplateEvaluationInput,
  templateIndex: number,
): CheckResult[] {
  const description = defaultDescription(template);
  const tolerance = template.tolerance ?? 1e-6;
  const candidates = input.requests.filter(
    (outcome) => !template.request || outcome.record.name === template.request,
  );
  if (candidates.length === 0) {
    return [templateResult(
      `tpl-${templateIndex}-sum`,
      'deterministic',
      'invariant',
      description,
      'unknown',
      template.request
        ? `场景没有名为 ${template.request} 的请求，不变量未校验`
        : '场景没有执行任何 API 请求，不变量未校验',
    )];
  }
  return candidates.map((outcome, index) => {
    const id = `tpl-${templateIndex}-${safeSegment(outcome.record.name || `request-${index + 1}`)}`;
    const body = outcome.body;
    if (outcome.error) {
      return templateResult(id, 'deterministic', 'invariant', description, 'unknown',
        `请求 ${outcome.record.name} 未得到响应：${truncate(outcome.error, 200)}`);
    }
    if (!isObject(body)) {
      return templateResult(id, 'deterministic', 'invariant', description, 'unknown',
        `请求 ${outcome.record.name} 的响应体不是对象，无法校验金额守恒`);
    }
    const items = getPath(body, template.array_path);
    if (!Array.isArray(items)) {
      return templateResult(id, 'deterministic', 'invariant', description, 'unknown',
        `路径 ${template.array_path} 缺失或不是数组`);
    }
    let sum = 0;
    for (const [itemIndex, item] of items.entries()) {
      const value = getPath(item, template.field_path);
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        return templateResult(id, 'deterministic', 'invariant', description, 'unknown',
          `第 ${itemIndex + 1} 项的 ${template.field_path} 不是有限数值`);
      }
      sum += value;
    }
    const total = template.total_path !== undefined
      ? getPath(body, template.total_path)
      : template.expected;
    if (typeof total !== 'number' || !Number.isFinite(total)) {
      return templateResult(id, 'deterministic', 'invariant', description, 'unknown',
        template.total_path !== undefined
          ? `路径 ${template.total_path} 不是有限数值`
          : '模板 expected 不是有限数值');
    }
    const diff = Math.abs(sum - total);
    const allow = tolerance * Math.max(1, Math.abs(total));
    const detail = `sum=${formatNumber(sum)} total=${formatNumber(total)} diff=${formatNumber(diff)}（容差 ${formatNumber(allow)}）`;
    return templateResult(
      id,
      'deterministic',
      'invariant',
      description,
      diff <= allow ? 'pass' : 'fail',
      diff <= allow ? detail : `金额守恒被破坏：${detail}`,
    );
  });
}

function normalizeBodyKey(body: unknown): string {
  try {
    return JSON.stringify(body) ?? String(body);
  } catch {
    return String(body);
  }
}

function evaluateIdempotent(
  template: IdempotentTemplateConfig,
  input: TemplateEvaluationInput,
  templateIndex: number,
): CheckResult[] {
  const description = defaultDescription(template);
  const candidates = input.requests.filter((outcome) => {
    if (template.request && outcome.record.name !== template.request) return false;
    if (template.method && outcome.record.method.toUpperCase() !== template.method) return false;
    if (template.url) {
      try {
        if (new URL(outcome.record.url).pathname !== template.url) return false;
      } catch {
        if (outcome.record.url !== template.url) return false;
      }
    }
    return true;
  });
  const groups = new Map<string, ApiRequestOutcome[]>();
  for (const outcome of candidates) {
    const key = `${outcome.record.method.toUpperCase()} ${outcome.record.url}`;
    const list = groups.get(key) ?? [];
    list.push(outcome);
    groups.set(key, list);
  }
  const repeated = [...groups.entries()].filter(([, list]) => list.length >= 2);
  if (repeated.length === 0) {
    return [templateResult(
      `tpl-${templateIndex}-idempotent`,
      'deterministic',
      'invariant',
      description,
      'unknown',
      '场景没有重复请求（同方法同 URL 至少 2 次），无法验证幂等',
    )];
  }
  return repeated.map(([key, list]) => {
    const id = `tpl-${templateIndex}-${safeSegment(key)}`;
    const first = list[0]!;
    if (first.error) {
      return templateResult(id, 'deterministic', 'invariant', description, 'unknown',
        `重复请求 ${key} 未能完整执行：${truncate(first.error, 200)}`);
    }
    for (let index = 1; index < list.length; index += 1) {
      const current = list[index]!;
      if (current.error) {
        return templateResult(id, 'deterministic', 'invariant', description, 'unknown',
          `重复请求 ${key} 第 ${index + 1} 次未能完整执行：${truncate(current.error, 200)}`);
      }
      if (current.status !== first.status || normalizeBodyKey(current.body) !== normalizeBodyKey(first.body)) {
        return templateResult(id, 'deterministic', 'invariant', description, 'fail',
          `重复请求 ${key} 第 ${index + 1} 次响应不一致（状态 ${first.status ?? 'null'} -> ${current.status ?? 'null'}，响应体${normalizeBodyKey(current.body) === normalizeBodyKey(first.body) ? '一致' : '不同'}）`);
      }
    }
    return templateResult(id, 'deterministic', 'invariant', description, 'pass',
      `重复请求 ${key} 共 ${list.length} 次，状态与响应体一致`);
  });
}

function evaluateStateMachine(
  template: StateMachineTemplateConfig,
  input: TemplateEvaluationInput,
  templateIndex: number,
): CheckResult[] {
  const description = defaultDescription(template);
  const id = `tpl-${templateIndex}-statemachine`;
  const allowedStates = new Set<string>();
  for (const [from, to] of template.transitions) {
    allowedStates.add(from);
    allowedStates.add(to);
  }
  if (template.initial) allowedStates.add(template.initial);
  const legal = new Set(template.transitions.map(([from, to]) => `${from}->${to}`));

  const observations: Array<{ label: string; state?: unknown; error?: string }> = [];
  if (input.type === 'cli') {
    const executions = input.executions.filter(
      (record) => !template.request || record.name === template.request,
    );
    for (const record of executions) {
      if (record.error) {
        observations.push({ label: record.name, error: record.error });
        continue;
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(record.stdoutPreview);
      } catch {
        observations.push({
          label: record.name,
          error: record.stdoutTruncated
            ? 'stdout 已截断，无法解析 JSON 状态'
            : 'stdout 不是合法 JSON，无法解析状态',
        });
        continue;
      }
      observations.push({ label: record.name, state: getPath(parsed, template.state_path) });
    }
  } else {
    const outcomes = input.requests.filter(
      (outcome) => !template.request || outcome.record.name === template.request,
    );
    for (const outcome of outcomes) {
      if (outcome.error) {
        observations.push({ label: outcome.record.name, error: outcome.error });
        continue;
      }
      observations.push({ label: outcome.record.name, state: getPath(outcome.body, template.state_path) });
    }
  }

  if (observations.length === 0) {
    return [templateResult(id, 'protocol', 'state_machine', description, 'unknown',
      '场景没有可观测的状态序列，状态机未校验')];
  }
  for (const observation of observations) {
    if (observation.error !== undefined) {
      return [templateResult(id, 'protocol', 'state_machine', description, 'unknown',
        `观测「${observation.label}」失败：${truncate(observation.error, 200)}`)];
    }
    if (typeof observation.state !== 'string' || observation.state === '') {
      return [templateResult(id, 'protocol', 'state_machine', description, 'unknown',
        `观测「${observation.label}」的 ${template.state_path} 不是字符串状态`)];
    }
    if (!allowedStates.has(observation.state)) {
      return [templateResult(id, 'protocol', 'state_machine', description, 'unknown',
        `观测「${observation.label}」出现未声明状态 ${observation.state}（声明：${[...allowedStates].join('、')}）`)];
    }
  }
  if (observations.length < 2) {
    return [templateResult(id, 'protocol', 'state_machine', description, 'unknown',
      `至少需要 2 次状态观测，实际 ${observations.length} 次`)];
  }
  const states = observations.map((observation) => observation.state as string);
  if (template.initial && states[0] !== template.initial) {
    return [templateResult(id, 'protocol', 'state_machine', description, 'fail',
      `序列起始状态 ${states[0]} 与声明的初始状态 ${template.initial} 不符`)];
  }
  const illegal: string[] = [];
  for (let index = 1; index < states.length; index += 1) {
    const pair = `${states[index - 1]}->${states[index]}`;
    if (!legal.has(pair)) {
      illegal.push(`「${observations[index - 1]!.label}」→「${observations[index]!.label}」${pair}`);
    }
  }
  if (illegal.length > 0) {
    return [templateResult(id, 'protocol', 'state_machine', description, 'fail',
      `出现 ${illegal.length} 条非法状态转移：${truncate(illegal.join('；'), 400)}`)];
  }
  return [templateResult(id, 'protocol', 'state_machine', description, 'pass',
    `${states.length} 次观测（${states.join(' → ')}），全部转移合法`)];
}

export function describeTemplateChecks(templates: TemplateConfig[], type: 'api' | 'cli'): CheckResult[] {
  const results: CheckResult[] = [];
  for (const [index, template] of templates.entries()) {
    const templateIndex = index + 1;
    if (template.kind === 'metamorphic') {
      for (const relation of template.relations) {
        results.push(templateResult(
          `tpl-${templateIndex}-metamorphic-${template.relations.indexOf(relation) + 1}-${relation.type}`,
          'deterministic',
          'metamorphic',
          metamorphicRelationDescription(relation),
          'not_run',
          `${type} 适配器场景执行失败，模板未执行`,
        ));
      }
      continue;
    }
    results.push(templateResult(
      `tpl-${templateIndex}`,
      template.kind === 'contract' || template.kind === 'state_machine' ? 'protocol' : 'deterministic',
      template.kind === 'contract' ? 'contract' : template.kind === 'state_machine' ? 'state_machine' : 'invariant',
      defaultDescription(template),
      'not_run',
      `${type} 适配器场景执行失败，模板未执行`,
    ));
  }
  return results;
}

export async function evaluateTemplates(
  templates: TemplateConfig[],
  input: TemplateEvaluationInput,
): Promise<CheckResult[]> {
  const results: CheckResult[] = [];
  for (const [offset, template] of templates.entries()) {
    const templateIndex = offset + 1;
    if (template.kind === 'contract') {
      if (input.type !== 'api') {
        results.push(templateResult(
          `tpl-${templateIndex}-contract`,
          'protocol',
          'contract',
          defaultDescription(template),
          'unknown',
          'contract 模板仅支持 api 适配器',
        ));
        continue;
      }
      const loaded = await loadOpenApi(input.configDir, template.spec);
      if (loaded.error || !loaded.doc) {
        results.push(templateResult(
          `tpl-${templateIndex}-contract`,
          'protocol',
          'contract',
          defaultDescription(template),
          'unknown',
          loaded.error ?? '契约加载失败',
        ));
        continue;
      }
      const compiled = compileOperations(loaded.doc);
      if (compiled.error) {
        results.push(templateResult(
          `tpl-${templateIndex}-contract`,
          'protocol',
          'contract',
          defaultDescription(template),
          'unknown',
          compiled.error,
        ));
        continue;
      }
      results.push(...evaluateContract(template, loaded.doc, compiled.operations, input, templateIndex));
      continue;
    }
    if (template.kind === 'sum_conservation') {
      results.push(...evaluateSumConservation(template, input, templateIndex));
      continue;
    }
    if (template.kind === 'idempotent') {
      results.push(...evaluateIdempotent(template, input, templateIndex));
      continue;
    }
    if (template.kind === 'metamorphic') {
      const run = input.metamorphic?.find((item) => item.templateIndex === templateIndex);
      if (!run) {
        for (const [relationOffset, relation] of template.relations.entries()) {
          results.push(templateResult(
            `tpl-${templateIndex}-metamorphic-${relationOffset + 1}-${relation.type}`,
            'deterministic',
            'metamorphic',
            metamorphicRelationDescription(relation),
            'unknown',
            '变形关系没有执行记录（重放缺失），结果不完整',
          ));
        }
        continue;
      }
      results.push(...evaluateMetamorphicTemplate(run, templateIndex));
      continue;
    }
    results.push(...evaluateStateMachine(template, input, templateIndex));
  }
  return results;
}
