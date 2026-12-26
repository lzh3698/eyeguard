// E-602 等价变异豁免审计库：机器校验豁免清单字段、唯一性与审计来源，并把 Stryker 报告中的存活/无覆盖变异与登记清单比对。
export const EXEMPTIONS_SCHEMA = 'eyeguard.mutation-exemptions/1';
export const EXEMPTION_REVIEW_METHOD = '人工逐条对照编译产物替换算子与运行时语义（见 docs/mutation-survivor-audit.md §3 逐条理由）';
export const EXEMPTION_BOUNDARY = '豁免清单只声明已登记等价/不可达变异的位置、判定、理由、审计人与复核方式；未登记的存活/无覆盖变异一律门禁失败，不调整 mutation score 也不跳过门禁；等价性判断仍由审计记录与复核承担。';

function splitCells(line) {
  const cells = [];
  let cur = '';
  let inCode = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '\\' && line[i + 1] === '|') { cur += '\\|'; i += 1; continue; }
    if (ch === '`') { inCode = !inCode; cur += ch; continue; }
    if (ch === '|' && !inCode) { cells.push(cur.trim()); cur = ''; continue; }
    cur += ch;
  }
  cells.push(cur.trim());
  if (cells[0] === '') cells.shift();
  if (cells[cells.length - 1] === '') cells.pop();
  return cells;
}

function stripCode(value) {
  return value.trim().replace(/^`|`$/g, '').trim();
}

/** 解析 docs/mutation-survivor-audit.md §3 表格（返回含行号的原始行）。 */
export function parseMutationAuditMarkdown(text) {
  const start = text.indexOf('## 3. 等价豁免逐条登记');
  if (start < 0) return [];
  const rest = text.slice(start);
  const next = rest.slice(1).search(/\n## /);
  const section = next >= 0 ? rest.slice(0, next + 1) : rest;
  const baseLine = text.slice(0, start).split(/\r?\n/).length;
  const lines = section.split(/\r?\n/);
  const rows = [];
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (!line.trim().startsWith('|')) continue;
    const cells = splitCells(line);
    if (cells[0] === '模块' || /^---/.test(cells[0] ?? '')) continue;
    rows.push({ lineNumber: baseLine + index, cells });
  }
  return rows.map(({ lineNumber, cells }) => {
    const [moduleCell = '', idCell = '', status = '', locationCell = '', mutator = '', replacement = '', verdict = '', reason = '', auditDate = ''] = cells;
    const location = stripCode(locationCell);
    const locMatch = /^(.*):(\d+)$/.exec(location);
    return {
      lineNumber,
      module: stripCode(moduleCell),
      id: /^\d+$/.test(idCell) ? Number(idCell) : Number.NaN,
      status,
      file: locMatch?.[1] ?? location,
      line: locMatch?.[2] ? Number(locMatch[2]) : undefined,
      mutator: mutator.trim(),
      replacement: replacement.trim(),
      verdict: verdict.trim(),
      reason: reason.trim(),
      auditDate: auditDate.trim(),
      cells,
    };
  });
}

export function validateEntryFields(entry, knownModules) {
  const errors = [];
  const label = `${entry.module || '?'}#${Number.isFinite(entry.id) ? entry.id : '?'}`;
  if (!knownModules.includes(entry.module)) errors.push(`${label} 未登记的模块：${entry.module}`);
  if (!Number.isInteger(entry.id) || entry.id < 0) errors.push(`${label} 变异 ID 必须是非负整数`);
  if (!['Survived', 'NoCoverage'].includes(entry.status)) errors.push(`${label} 状态必须是 Survived 或 NoCoverage（实际 ${entry.status}）`);
  if (typeof entry.file !== 'string' || !/^src\/.+\.js$/.test(entry.file)) errors.push(`${label} 缺少合法编译产物位置（src/*.js:line）`);
  if (!Number.isInteger(entry.line) || entry.line <= 0) errors.push(`${label} 缺少合法行号`);
  if (!entry.mutator || typeof entry.mutator !== 'string') errors.push(`${label} 缺少变异算子`);
  if (!entry.replacement || typeof entry.replacement !== 'string') errors.push(`${label} 缺少替换内容`);
  if (!entry.verdict || /未审计|待审计|未知|TODO/i.test(entry.verdict)) errors.push(`${label} 判定无效或未审计：${entry.verdict}`);
  if (typeof entry.reason !== 'string' || entry.reason.replace(/\s+/g, '').length < 8) errors.push(`${label} 逐条理由缺失或过短`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(entry.auditDate ?? '') || !Number.isFinite(Date.parse(`${entry.auditDate}T00:00:00Z`))) {
    errors.push(`${label} 审计日期必须是 YYYY-MM-DD`);
  }
  if (typeof entry.auditor !== 'string' || !entry.auditor.trim()) errors.push(`${label} 缺少审计人`);
  if (typeof entry.reviewMethod !== 'string' || entry.reviewMethod.trim().length < 8) errors.push(`${label} 缺少复核方式`);
  if (typeof entry.signature !== 'string' || !entry.signature.includes('|')) errors.push(`${label} 缺少机器签名 signature`);
  return errors;
}

/** 校验机器可读豁免清单（schema/字段/唯一性）。 */
export function validateExemptionManifest(manifest, knownModules) {
  const errors = [];
  if (!manifest || typeof manifest !== 'object' || manifest.schema !== EXEMPTIONS_SCHEMA) {
    return { passed: false, errors: [`豁免清单 schema 必须为 ${EXEMPTIONS_SCHEMA}`], warnings: [], total: 0, modules: {}, statuses: {} };
  }
  if (!Array.isArray(manifest.entries)) {
    return { passed: false, errors: ['豁免清单缺少 entries 数组'], warnings: [], total: 0, modules: {}, statuses: {} };
  }
  const seen = new Set();
  const modules = {};
  const statuses = {};
  for (const entry of manifest.entries) {
    errors.push(...validateEntryFields(entry, knownModules));
    const key = `${entry.module}#${entry.id}`;
    if (seen.has(key)) errors.push(`重复豁免条目：${key}`);
    seen.add(key);
    modules[entry.module] = (modules[entry.module] ?? 0) + 1;
    statuses[entry.status] = (statuses[entry.status] ?? 0) + 1;
  }
  return { passed: errors.length === 0, errors, warnings: [], total: manifest.entries.length, modules, statuses };
}

/** 交叉核对清单与审计 Markdown 表格：条目集合与位置必须一致，避免文档与机器清单漂移。 */
export function compareManifestToAudit(manifest, markdownRows) {
  const errors = [];
  const manifestMap = new Map((manifest.entries ?? []).map((entry) => [`${entry.module}#${entry.id}`, entry]));
  const auditMap = new Map(markdownRows.map((row) => [`${row.module}#${row.id}`, row]));
  for (const [key, row] of auditMap) {
    const entry = manifestMap.get(key);
    if (!entry) { errors.push(`审计表条目未进入机器清单：${key}`); continue; }
    if (entry.status !== row.status || entry.file !== row.file || entry.line !== row.line) {
      errors.push(`审计表与机器清单位置/状态不一致：${key}`);
    }
  }
  for (const key of manifestMap.keys()) {
    if (!auditMap.has(key)) errors.push(`机器清单条目不在审计表中：${key}`);
  }
  return { passed: errors.length === 0, errors };
}

/** 从 Stryker JSON 报告中提取存活/无覆盖变异，若未在豁免清单登记则门禁失败。 */
export function mutantSignature(file, mutator, replacement, status) {
  return `${String(file).replace(/\\/g, '/')}|${mutator}|${status}|${replacement}`;
}

/** 从 Stryker 报告提取当前存活/无覆盖变异（供签名比对与豁免清单维护）。 */
export function collectStrykerSurvivors(report) {
  const survivors = [];
  const files = report?.files && typeof report.files === 'object' ? Object.entries(report.files) : [];
  for (const [filePath, file] of files) {
    const normalizedPath = String(filePath).replace(/\\/g, '/').replace(/^\.tmp\/test-build\//, '').replace(/^\.\//, '');
    for (const mutant of file?.mutants ?? []) {
      if (mutant.status !== 'Survived' && mutant.status !== 'NoCoverage') continue;
      survivors.push({
        id: String(mutant.id),
        status: mutant.status,
        file: normalizedPath,
        line: mutant.location?.start?.line,
        mutator: mutant.mutatorName,
        replacement: mutant.replacement,
        signature: mutantSignature(normalizedPath, mutant.mutatorName, mutant.replacement, mutant.status),
      });
    }
  }
  return survivors;
}

/** 从 Stryker JSON 报告中提取存活/无覆盖变异，若未在豁免清单登记（按签名多重集比对，容忍 ID/行号漂移）则门禁失败。 */
export function verifyStrykerReport(report, moduleName, manifest) {
  const errors = [];
  const unregistered = [];
  const allowed = new Map();
  for (const entry of manifest.entries ?? []) {
    if (entry.module !== moduleName) continue;
    const sig = typeof entry.signature === 'string' && entry.signature
      ? entry.signature
      : mutantSignature(entry.file, entry.mutator, entry.replacement, entry.status);
    allowed.set(sig, (allowed.get(sig) ?? 0) + 1);
  }
  let survivors = 0;
  let registered = 0;
  for (const mutant of collectStrykerSurvivors(report)) {
    survivors += 1;
    const remaining = allowed.get(mutant.signature) ?? 0;
    if (remaining > 0) {
      allowed.set(mutant.signature, remaining - 1);
      registered += 1;
    } else {
      const location = mutant.line ? `${mutant.file}:${mutant.line}` : mutant.file;
      unregistered.push({
        module: moduleName,
        id: mutant.id,
        status: mutant.status,
        mutator: mutant.mutator,
        replacement: mutant.replacement,
        location,
        signature: mutant.signature,
      });
      errors.push(`${moduleName}#${mutant.id} ${mutant.status} 未登记等价豁免：${location} ${mutant.mutator} ${mutant.replacement}`);
    }
  }
  return { passed: errors.length === 0, errors, survivors, registered, unregistered };
}
