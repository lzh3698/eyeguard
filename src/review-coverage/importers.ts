// E-002 需求来源导入：把 Gherkin / OpenAPI(Swagger) 确定性解析为待映射需求项；不做模型推断，未绑定检查项的需求会按缺口暴露。
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { ConfigError } from '../config/primitives.js';
import { isPathInside } from '../util.js';
import type {
  ReviewCoverageConfig,
  ReviewCoverageRequirementConfig,
} from './types.js';

function slug(value: string): string {
  const text = value
    .normalize('NFKC')
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '')
    .toUpperCase();
  return text || 'ITEM';
}

function uniqueId(base: string, seen: Set<string>): string {
  if (!seen.has(base)) {
    seen.add(base);
    return base;
  }
  let index = 2;
  while (seen.has(`${base}-${index}`)) index += 1;
  const id = `${base}-${index}`;
  seen.add(id);
  return id;
}

function singleLine(value: string, limit = 240): string {
  const text = value.replace(/\s+/g, ' ').trim();
  return text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
}

function isManualTag(tag: string): boolean {
  const value = tag.replace(/^@/, '').toLowerCase();
  return value === 'manual' || value === 'human';
}

export function parseGherkinRequirements(
  text: string,
  relativePath: string,
  seen: Set<string> = new Set(),
): ReviewCoverageRequirementConfig[] {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
  const source = relativePath.replace(/\\/g, '/');
  const baseName = path.basename(source).replace(/\.[^.]+$/, '');
  const scenarios: Array<{ name: string; line: number; feature: string; tags: string[] }> = [];
  let feature = '';
  let featureTags: string[] = [];
  let pendingTags: string[] = [];
  let current: { name: string; line: number; tags: string[] } | undefined;
  let inBackground = false;

  const flush = (): void => {
    if (!current) return;
    scenarios.push({
      name: current.name,
      line: current.line,
      feature: feature || baseName,
      tags: current.tags,
    });
    current = undefined;
  };

  for (let index = 0; index < lines.length; index += 1) {
    const raw = lines[index]!.trim();
    if (!raw || raw.startsWith('#')) continue;
    if (raw.startsWith('@')) {
      pendingTags = raw.split(/\s+/).filter((item) => item.startsWith('@'));
      continue;
    }
    if (/^Feature\s*:/i.test(raw)) {
      feature = raw.replace(/^Feature\s*:/i, '').trim();
      featureTags = pendingTags;
      pendingTags = [];
      continue;
    }
    const scenarioMatch = raw.match(/^(?:Scenario\s*Outline|Scenario\s*Template|Scenario|Example)\s*:\s*(.+)$/i);
    if (scenarioMatch) {
      flush();
      // Gherkin 语义：Feature 级标签由所有场景继承，场景自身标签再叠加。
      current = {
        name: scenarioMatch[1]!.trim(),
        line: index + 1,
        tags: [...featureTags, ...pendingTags],
      };
      pendingTags = [];
      inBackground = false;
      continue;
    }
    if (/^Background\s*:/i.test(raw)) {
      flush();
      pendingTags = [];
      inBackground = true;
    }
  }
  flush();

  if (scenarios.length === 0) {
    throw new ConfigError(`review_coverage Gherkin 源未找到 Scenario/Example：${source}`);
  }

  return scenarios.map((scenario) => {
    const manual = scenario.tags.some(isManualTag);
    const id = uniqueId(`GHERKIN-${slug(scenario.feature)}-${slug(scenario.name)}`, seen);
    return {
      id,
      description: singleLine(`${scenario.feature} / ${scenario.name}`),
      category: 'functional',
      source: `${source}#L${scenario.line}`,
      scenes: [],
      checkTypes: [],
      checks: [],
      notApplicable: manual,
      origin: 'import',
      ...(manual
        ? { notApplicableReason: 'Gherkin 场景带 @manual/@human 标签，标记为人工验证项' }
        : {}),
    };
  });
}

const OPENAPI_METHODS = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const;

export function parseOpenApiRequirements(
  text: string,
  relativePath: string,
  seen: Set<string> = new Set(),
): ReviewCoverageRequirementConfig[] {
  const source = relativePath.replace(/\\/g, '/');
  let doc: unknown;
  try {
    doc = parseYaml(text);
  } catch (error) {
    throw new ConfigError(`review_coverage OpenAPI 源解析失败：${source}（${(error as Error).message}）`);
  }
  if (typeof doc !== 'object' || doc === null || Array.isArray(doc)) {
    throw new ConfigError(`review_coverage OpenAPI 源根节点必须是对象：${source}`);
  }
  const record = doc as Record<string, unknown>;
  if (record.openapi === undefined && record.swagger === undefined && record.paths === undefined) {
    throw new ConfigError(`review_coverage OpenAPI 源缺少 openapi/swagger/paths：${source}`);
  }
  const paths = record.paths;
  if (typeof paths !== 'object' || paths === null || Array.isArray(paths)) {
    throw new ConfigError(`review_coverage OpenAPI 源缺少合法 paths 对象：${source}`);
  }

  const requirements: ReviewCoverageRequirementConfig[] = [];
  for (const [apiPath, pathItem] of Object.entries(paths as Record<string, unknown>)) {
    if (apiPath.startsWith('x-') || typeof pathItem !== 'object' || pathItem === null || Array.isArray(pathItem)) {
      continue;
    }
    for (const method of OPENAPI_METHODS) {
      const operation = (pathItem as Record<string, unknown>)[method];
      if (typeof operation !== 'object' || operation === null || Array.isArray(operation)) continue;
      const op = operation as Record<string, unknown>;
      const summary = typeof op.summary === 'string' && op.summary.trim()
        ? op.summary
        : typeof op.description === 'string' && op.description.trim()
          ? op.description
          : `${method.toUpperCase()} ${apiPath}`;
      const tags = Array.isArray(op.tags)
        ? op.tags.filter((tag): tag is string => typeof tag === 'string')
        : [];
      const manual = op['x-eyeguard-manual'] === true
        || op['x-manual'] === true
        || tags.some((tag) => tag.toLowerCase() === 'manual' || tag.toLowerCase() === 'human');
      const id = uniqueId(`OPENAPI-${method.toUpperCase()}-${slug(apiPath)}`, seen);
      requirements.push({
        id,
        description: singleLine(summary),
        category: 'contract',
        source: `${source}#${method.toUpperCase()} ${apiPath}`,
        scenes: [],
        checkTypes: [],
        checks: [],
        notApplicable: manual,
        origin: 'import',
        ...(manual
          ? { notApplicableReason: 'OpenAPI 操作标记 x-eyeguard-manual / x-manual 或 manual/human 标签，标记为人工验证项' }
          : {}),
      });
    }
  }
  if (requirements.length === 0) {
    throw new ConfigError(`review_coverage OpenAPI 源未找到可用 path 操作：${source}`);
  }
  return requirements;
}

export function parseProtoRequirements(
  text: string,
  relativePath: string,
  seen: Set<string> = new Set(),
): ReviewCoverageRequirementConfig[] {
  const source = relativePath.replace(/\\/g, '/');
  const baseName = path.basename(source).replace(/\.[^.]+$/, '');
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
  const requirements: ReviewCoverageRequirementConfig[] = [];
  let service = '';
  let pendingManual = false;

  for (let index = 0; index < lines.length; index += 1) {
    const raw = lines[index]!;
    const comment = raw.match(/\/\/.*$/)?.[0] ?? '';
    if (/@manual\b|@human\b/i.test(comment)) pendingManual = true;
    const line = raw.replace(/\/\/.*$/, '').trim();
    if (!line) continue;
    const serviceMatch = line.match(/\bservice\s+([A-Za-z_]\w*)/);
    if (serviceMatch) {
      service = serviceMatch[1]!;
      continue;
    }
    const rpcMatch = line.match(/\brpc\s+([A-Za-z_]\w*)\s*\(\s*([^)]*)\)\s*returns\s*\(\s*([^)]*)\)/);
    if (!rpcMatch) continue;
    const method = rpcMatch[1]!;
    const requestType = rpcMatch[2]!.trim();
    const responseType = rpcMatch[3]!.trim();
    let block = line;
    if (!/;\s*$/.test(line)) {
      let depth = (line.match(/\{/g)?.length ?? 0) - (line.match(/\}/g)?.length ?? 0);
      for (let next = index + 1; next < lines.length && next <= index + 30 && (depth > 0 || !block.includes(';')); next += 1) {
        const follow = lines[next]!;
        block += `\n${follow}`;
        depth += (follow.match(/\{/g)?.length ?? 0) - (follow.match(/\}/g)?.length ?? 0);
        if (depth <= 0 && (follow.includes(';') || follow.includes('}'))) break;
      }
    }
    const manual = pendingManual
      || /@manual\b|@human\b/i.test(comment)
      || /\boption\s*\(\s*eyeguard\.manual\s*\)\s*=\s*true\s*;/.test(block);
    pendingManual = false;
    const owner = service || baseName;
    requirements.push({
      id: uniqueId(`PROTO-${slug(owner)}-${slug(method)}`, seen),
      description: singleLine(`${owner}.${method}: ${requestType} -> ${responseType}`),
      category: 'contract',
      source: `${source}#L${index + 1}`,
      scenes: [],
      checkTypes: [],
      checks: [],
      notApplicable: manual,
      origin: 'import',
      ...(manual
        ? { notApplicableReason: 'Protobuf rpc 带 @manual/@human 注释或 option (eyeguard.manual)=true，标记为人工验证项' }
        : {}),
    });
  }
  if (requirements.length === 0) {
    throw new ConfigError(`review_coverage Protobuf 源未找到 service rpc：${source}`);
  }
  return requirements;
}

export function parseStateMachineRequirements(
  text: string,
  relativePath: string,
  seen: Set<string> = new Set(),
): ReviewCoverageRequirementConfig[] {
  const source = relativePath.replace(/\\/g, '/');
  let doc: unknown;
  try {
    doc = parseYaml(text);
  } catch (error) {
    throw new ConfigError(`review_coverage 状态机源解析失败：${source}（${(error as Error).message}）`);
  }
  if (typeof doc !== 'object' || doc === null || Array.isArray(doc)) {
    throw new ConfigError(`review_coverage 状态机源根节点必须是对象：${source}`);
  }
  const record = doc as Record<string, unknown>;
  if (record.initial !== undefined && (typeof record.initial !== 'string' || !record.initial.trim())) {
    throw new ConfigError(`review_coverage 状态机源 initial 必须是非空字符串：${source}`);
  }
  if (record.terminal !== undefined && (!Array.isArray(record.terminal) || record.terminal.some((item) => typeof item !== 'string' || !item.trim()))) {
    throw new ConfigError(`review_coverage 状态机源 terminal 必须是字符串数组：${source}`);
  }
  const transitions = record.transitions;
  if (!Array.isArray(transitions) || transitions.length === 0) {
    throw new ConfigError(`review_coverage 状态机源缺少非空 transitions：${source}`);
  }
  return transitions.map((value, index) => {
    let from = '';
    let to = '';
    let event = '';
    let manual = false;
    if (Array.isArray(value)) {
      if (typeof value[0] !== 'string' || typeof value[1] !== 'string' || !value[0].trim() || !value[1].trim()) {
        throw new ConfigError(`review_coverage 状态机源 transitions[${index}] 必须是 [from, to] 字符串对：${source}`);
      }
      from = value[0].trim();
      to = value[1].trim();
    } else if (typeof value === 'object' && value !== null) {
      const item = value as Record<string, unknown>;
      if (typeof item.from !== 'string' || typeof item.to !== 'string' || !item.from.trim() || !item.to.trim()) {
        throw new ConfigError(`review_coverage 状态机源 transitions[${index}] 缺少 from/to 字符串：${source}`);
      }
      from = item.from.trim();
      to = item.to.trim();
      if (item.event !== undefined) {
        if (typeof item.event !== 'string') {
          throw new ConfigError(`review_coverage 状态机源 transitions[${index}].event 必须是字符串：${source}`);
        }
        event = item.event.trim();
      }
      manual = item.manual === true || item.not_applicable === true;
    } else {
      throw new ConfigError(`review_coverage 状态机源 transitions[${index}] 必须是对象或字符串对：${source}`);
    }
    return {
      id: uniqueId(`STATE-${slug(from)}-TO-${slug(to)}`, seen),
      description: singleLine(`状态机转换 ${from} -> ${to}${event ? `（${event}）` : ''}`),
      category: 'state_machine',
      source: `${source}#transitions[${index}]`,
      scenes: [],
      checkTypes: [],
      checks: [],
      notApplicable: manual,
      origin: 'import',
      ...(manual ? { notApplicableReason: '状态机转换标记 manual/not_applicable，标记为人工验证项' } : {}),
    };
  });
}

export function parseMarkdownRequirements(
  text: string,
  relativePath: string,
  seen: Set<string> = new Set(),
): ReviewCoverageRequirementConfig[] {
  const source = relativePath.replace(/\\/g, '/');
  const baseName = path.basename(source).replace(/\.[^.]+$/, '');
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
  const requirements: ReviewCoverageRequirementConfig[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    const raw = lines[index]!.trim();
    if (!raw) continue;
    let id = '';
    let description = '';
    const heading = raw.match(/^#{2,6}\s+([A-Z][A-Z0-9_-]*\d[A-Z0-9_-]*)\b[\s:：-]*(.*)$/);
    if (heading) {
      id = heading[1]!;
      description = heading[2]!.trim() || id;
    } else {
      const task = raw.match(/^[-*]\s+\[[ xX]\]\s+(.+)$/);
      if (task) {
        const content = task[1]!.trim();
        const explicit = content.match(/^([A-Z][A-Z0-9_-]*-[A-Za-z0-9_-]+)\s*[:：]\s*(.+)$/);
        if (explicit) {
          id = explicit[1]!;
          description = explicit[2]!.trim();
        } else {
          id = `MD-${slug(baseName)}-L${index + 1}`;
          description = content;
        }
      }
    }
    if (!description) continue;
    const manual = /@manual\b|@human\b|\[manual\]/i.test(description);
    description = description.replace(/@manual\b|@human\b|\[manual\]/gi, '').replace(/\s+/g, ' ').trim();
    if (!description) description = id;
    requirements.push({
      id: uniqueId(id, seen),
      description: singleLine(description),
      category: 'requirement',
      source: `${source}#L${index + 1}`,
      scenes: [],
      checkTypes: [],
      checks: [],
      notApplicable: manual,
      origin: 'import',
      ...(manual
        ? { notApplicableReason: 'Markdown 需求带 @manual/@human/[manual] 标记，标记为人工验证项' }
        : {}),
    });
  }
  if (requirements.length === 0) {
    throw new ConfigError(`review_coverage Markdown 源未找到需求条目（带编号标题或 - [ ] 检查项）：${source}`);
  }
  return requirements;
}

export function parseSqlSchemaRequirements(
  text: string,
  relativePath: string,
  seen: Set<string> = new Set(),
): ReviewCoverageRequirementConfig[] {
  const source = relativePath.replace(/\\/g, '/');
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
  const requirements: ReviewCoverageRequirementConfig[] = [];
  let pendingManual = false;
  for (let index = 0; index < lines.length; index += 1) {
    const raw = lines[index]!;
    const comment = raw.match(/--.*$/)?.[0] ?? '';
    if (/@manual\b|@human\b/i.test(comment)) pendingManual = true;
    const line = raw.replace(/--.*$/, '').trim();
    if (!line) continue;
    const match = line.match(/\bCREATE\s+(?:TEMP(?:ORARY)?\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?[`"']?([A-Za-z_][\w.]*)[`"']?/i);
    if (!match) continue;
    const table = match[1]!;
    const manual = pendingManual || /@manual\b|@human\b/i.test(comment);
    pendingManual = false;
    requirements.push({
      id: uniqueId(`DB-TABLE-${slug(table)}`, seen),
      description: singleLine(`数据表 ${table} 结构与约束`),
      category: 'data',
      source: `${source}#L${index + 1}`,
      scenes: [],
      checkTypes: [],
      checks: [],
      notApplicable: manual,
      origin: 'import',
      ...(manual ? { notApplicableReason: 'SQL 建表语句带 @manual/@human 注释，标记为人工验证项' } : {}),
    });
  }
  if (requirements.length === 0) {
    throw new ConfigError(`review_coverage SQL 源未找到 CREATE TABLE：${source}`);
  }
  return requirements;
}

export async function loadReviewCoverageSources(
  config: ReviewCoverageConfig,
  configDir: string,
): Promise<ReviewCoverageConfig> {
  if (config.sources.length === 0) return config;
  const existingIds = new Set(config.requirements.map((requirement) => requirement.id));
  const importedSeen = new Set<string>();
  const imported: ReviewCoverageRequirementConfig[] = [];
  for (const source of config.sources) {
    const target = path.resolve(configDir, source.path);
    if (!isPathInside(configDir, target)) {
      throw new ConfigError(`review_coverage.sources 路径越出配置目录：${source.path}`);
    }
    let text: string;
    try {
      text = await readFile(target, 'utf8');
    } catch (error) {
      throw new ConfigError(
        `review_coverage.sources 文件不可读：${source.path}（${(error as NodeJS.ErrnoException).code ?? (error as Error).message}）`,
      );
    }
    const parsed = source.format === 'gherkin'
      ? parseGherkinRequirements(text, source.path, importedSeen)
      : source.format === 'openapi'
        ? parseOpenApiRequirements(text, source.path, importedSeen)
        : source.format === 'protobuf'
          ? parseProtoRequirements(text, source.path, importedSeen)
          : source.format === 'state_machine'
            ? parseStateMachineRequirements(text, source.path, importedSeen)
            : source.format === 'markdown'
              ? parseMarkdownRequirements(text, source.path, importedSeen)
              : parseSqlSchemaRequirements(text, source.path, importedSeen);
    for (const requirement of parsed) {
      if (existingIds.has(requirement.id)) continue;
      existingIds.add(requirement.id);
      imported.push(requirement);
    }
  }
  return {
    ...config,
    requirements: [...config.requirements, ...imported],
  };
}
