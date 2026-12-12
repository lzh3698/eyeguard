// 组合覆盖阵列生成器：把“功能×输入×状态×配置×依赖×入口”等多维组合压缩成
// 可执行的最小集合。默认两两（pairwise），strength=3 时生成三三组合。
//
// 算法：先枚举全部满足约束的完整组合，再把每个组合拆成 strength 元组；
// 然后按“最稀缺元组优先 + 单行新增覆盖最大”的贪心策略选行，直到所有合法元组
// 至少出现一次。组合数上限内可证明覆盖完整，verifyCoverage 可独立复核。
//
// 约束返回 false 的组合视为“物理上不存在”，不进入覆盖统计，也不允许出现在结果中；
// 台账里应把这些非法组合登记为豁免，而不是静默当成已覆盖。

export interface MatrixDimension {
  id: string;
  values: readonly string[];
}

export type MatrixAssignment = Record<string, string>;

export interface MatrixRow {
  id: string;
  values: MatrixAssignment;
}

export interface GenerateOptions {
  /** 组合强度；2 = 两两，3 = 三三。默认 2。 */
  strength?: number;
  /** 返回 false 表示该完整组合不合法。 */
  constraints?: (values: Readonly<MatrixAssignment>) => boolean;
  /** 组合 ID 前缀，例如 C-P-VERDICT，最终 ID 为 C-P-VERDICT-001。 */
  idPrefix?: string;
  /** 枚举保护上限，超过时直接报错而不是悄悄降级。默认 250000。 */
  maxAssignments?: number;
}

export interface CoverageReport {
  strength: number;
  rows: number;
  totalTuples: number;
  coveredTuples: number;
  missingTuples: string[];
  invalidRows: number;
}

const DEFAULT_MAX_ASSIGNMENTS = 250_000;

function assertMaxAssignments(maxAssignments: number): void {
  if (!Number.isInteger(maxAssignments) || maxAssignments < 1) {
    throw new Error(`组合空间上限必须是正整数：${maxAssignments}`);
  }
}

function assertDimensions(dimensions: readonly MatrixDimension[], strength: number): void {
  if (dimensions.length === 0) throw new Error('组合矩阵至少需要一个维度');
  if (!Number.isInteger(strength) || strength < 1) {
    throw new Error(`组合强度必须是正整数：${strength}`);
  }
  if (strength > dimensions.length) {
    throw new Error(`组合强度 ${strength} 超过维度数 ${dimensions.length}`);
  }
  const ids = new Set<string>();
  for (const dimension of dimensions) {
    if (!dimension.id) throw new Error('维度 id 不能为空');
    if (ids.has(dimension.id)) throw new Error(`维度 id 重复：${dimension.id}`);
    ids.add(dimension.id);
    if (dimension.values.length === 0) throw new Error(`维度 ${dimension.id} 没有取值`);
    if (new Set(dimension.values).size !== dimension.values.length) {
      throw new Error(`维度 ${dimension.id} 存在重复取值`);
    }
  }
}

function enumerateAssignments(
  dimensions: readonly MatrixDimension[],
  constraints: GenerateOptions['constraints'],
  maxAssignments: number,
): MatrixAssignment[] {
  const total = dimensions.reduce((count, dimension) => count * dimension.values.length, 1);
  if (total > maxAssignments) {
    throw new Error(`组合空间 ${total} 超过上限 ${maxAssignments}；请拆分矩阵或提高上限`);
  }
  const result: MatrixAssignment[] = [];
  const current: MatrixAssignment = {};
  const walk = (index: number): void => {
    if (index === dimensions.length) {
      if (!constraints || constraints(current)) result.push({ ...current });
      return;
    }
    const dimension = dimensions[index]!;
    for (const value of dimension.values) {
      current[dimension.id] = value;
      walk(index + 1);
    }
  };
  walk(0);
  return result;
}

function dimensionCombinations(count: number, strength: number): number[][] {
  const result: number[][] = [];
  const chosen: number[] = [];
  const pick = (start: number): void => {
    if (chosen.length === strength) {
      result.push([...chosen]);
      return;
    }
    for (let index = start; index < count; index += 1) {
      chosen.push(index);
      pick(index + 1);
      chosen.pop();
    }
  };
  pick(0);
  return result;
}

function tupleLabel(
  combination: readonly number[],
  dimensions: readonly MatrixDimension[],
  values: Readonly<MatrixAssignment>,
): string {
  // id/value 都做 JSON 转义：取值里出现 "|"、"=" 等分隔符时，标签仍然唯一。
  // 直接用 `${id}=${value}` 拼接会让不同元组产生同一标签，导致 verifyCoverage
  // 误报“已覆盖”（见 test/combination.test.ts 的 C-P-MATRIX 分隔符用例）。
  return combination
    .map((index) => `${JSON.stringify(dimensions[index]!.id)}=${JSON.stringify(values[dimensions[index]!.id])}`)
    .join('|');
}

export function generateCoveringArray(
  dimensions: readonly MatrixDimension[],
  options: GenerateOptions = {},
): MatrixRow[] {
  const strength = options.strength ?? 2;
  assertDimensions(dimensions, strength);
  const maxAssignments = options.maxAssignments ?? DEFAULT_MAX_ASSIGNMENTS;
  assertMaxAssignments(maxAssignments);
  const validRows = enumerateAssignments(dimensions, options.constraints, maxAssignments);
  if (validRows.length === 0) throw new Error('约束过滤后没有任何合法组合');

  const combinations = dimensionCombinations(dimensions.length, strength);
  const tupleIds = new Map<string, number>();
  const rowTuples: number[][] = [];

  for (const row of validRows) {
    const list: number[] = [];
    for (const combination of combinations) {
      const label = tupleLabel(combination, dimensions, row);
      let id = tupleIds.get(label);
      if (id === undefined) {
        id = tupleIds.size;
        tupleIds.set(label, id);
      }
      list.push(id);
    }
    rowTuples.push(list);
  }

  const tupleRows: number[][] = Array.from({ length: tupleIds.size }, () => []);
  rowTuples.forEach((list, rowIndex) => {
    for (const tuple of list) tupleRows[tuple]!.push(rowIndex);
  });

  const uncovered = new Set<number>(tupleIds.values());
  const chosenRows: number[] = [];
  let guard = 0;
  while (uncovered.size > 0) {
    guard += 1;
    if (guard > validRows.length + tupleIds.size) {
      throw new Error('组合覆盖选择未收敛');
    }
    let selectedTuple = -1;
    let selectedCandidates: number[] | null = null;
    for (const tuple of Array.from(uncovered).sort((left, right) => left - right)) {
      const candidates = tupleRows[tuple]!;
      if (selectedCandidates === null || candidates.length < selectedCandidates.length) {
        selectedTuple = tuple;
        selectedCandidates = candidates;
      }
    }
    if (!selectedCandidates || selectedCandidates.length === 0 || selectedTuple < 0) {
      throw new Error('存在无法被任何合法行覆盖的元组');
    }
    let selectedRow = selectedCandidates[0]!;
    let selectedGain = -1;
    for (const candidate of selectedCandidates) {
      let gain = 0;
      for (const tuple of rowTuples[candidate]!) {
        if (uncovered.has(tuple)) gain += 1;
      }
      if (gain > selectedGain) {
        selectedGain = gain;
        selectedRow = candidate;
      }
    }
    chosenRows.push(selectedRow);
    for (const tuple of rowTuples[selectedRow]!) uncovered.delete(tuple);
  }

  const uniqueRows = [...new Set(chosenRows)].map((index) => validRows[index]!);
  const signature = (row: MatrixAssignment): string =>
    dimensions.map((dimension) => row[dimension.id]).join('\u0000');
  uniqueRows.sort((left, right) => {
    const leftKey = signature(left);
    const rightKey = signature(right);
    return leftKey < rightKey ? -1 : leftKey > rightKey ? 1 : 0;
  });

  const idPrefix = options.idPrefix ?? 'C';
  return uniqueRows.map((values, index) => ({
    id: `${idPrefix}-${String(index + 1).padStart(3, '0')}`,
    values,
  }));
}

export function verifyCoverage(
  dimensions: readonly MatrixDimension[],
  rows: readonly { values: Readonly<MatrixAssignment> }[],
  options: Pick<GenerateOptions, 'strength' | 'constraints' | 'maxAssignments'> = {},
): CoverageReport {
  const strength = options.strength ?? 2;
  assertDimensions(dimensions, strength);
  const maxAssignments = options.maxAssignments ?? DEFAULT_MAX_ASSIGNMENTS;
  assertMaxAssignments(maxAssignments);
  const validRows = enumerateAssignments(dimensions, options.constraints, maxAssignments);
  const combinations = dimensionCombinations(dimensions.length, strength);

  const legalTuples = new Set<string>();
  for (const row of validRows) {
    for (const combination of combinations) {
      legalTuples.add(tupleLabel(combination, dimensions, row));
    }
  }

  const coveredTuples = new Set<string>();
  let invalidRows = 0;
  for (const row of rows) {
    const values = row.values;
    let valid = true;
    for (const dimension of dimensions) {
      const value = values[dimension.id];
      if (value === undefined || !dimension.values.includes(value)) {
        valid = false;
        break;
      }
    }
    if (valid && options.constraints && !options.constraints(values)) valid = false;
    if (!valid) {
      invalidRows += 1;
      continue;
    }
    for (const combination of combinations) {
      coveredTuples.add(tupleLabel(combination, dimensions, values));
    }
  }

  const missingTuples = [...legalTuples]
    .filter((label) => !coveredTuples.has(label))
    // 用码点排序，避免 localeCompare 受运行环境语言/ICU 差异影响导致报告不稳定。
    .sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));

  return {
    strength,
    rows: rows.length,
    totalTuples: legalTuples.size,
    coveredTuples: legalTuples.size - missingTuples.length,
    missingTuples,
    invalidRows,
  };
}

export function describeRow(row: MatrixRow): string {
  return Object.entries(row.values).map(([key, value]) => `${key}=${value}`).join(' ');
}
