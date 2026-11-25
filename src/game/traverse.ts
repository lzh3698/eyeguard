import type { Page } from 'playwright';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type {
  EngineConfig,
  GameConfig,
  TraversalFinding,
  TraversalResult,
  TraversalStep,
} from '../types.js';
import { captureProbe } from '../probe/capture.js';
import { relativeTo } from '../util.js';

type Direction = 'up' | 'down' | 'left' | 'right';

interface Grid {
  cols: number;
  rows: number;
  walkable: boolean[][];
}

interface Position {
  col: number;
  row: number;
}

export interface TraverseInput {
  page: Page;
  engine: EngineConfig;
  game: GameConfig;
  mode: 'random' | 'path' | 'vlm';
  steps: number;
  pathName?: string;
  screenshots: boolean;
  sceneName: string;
  sceneDir: string;
  runDir: string;
  fullPage: boolean;
  artifactAbs: string;
}

const DELTA: Record<Direction, [number, number]> = {
  up: [0, -1],
  down: [0, 1],
  left: [-1, 0],
  right: [1, 0],
};

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function hashString(value: string): number {
  let hash = 2166136261 >>> 0;
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  return hash;
}

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function readGrid(data: Record<string, unknown>): Grid {
  const tiles = data.tiles;
  if (typeof tiles !== 'object' || tiles === null || Array.isArray(tiles)) {
    throw new Error('探针缺少 tiles 对象：2D 游历需要 tiles.walkable 与 player.col/row');
  }
  const raw = (tiles as Record<string, unknown>).walkable;
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new Error('探针缺少 tiles.walkable：需要二维数组，true/1 表示可走');
  }
  const walkable = raw.map((row, rowIndex) => {
    if (!Array.isArray(row) || row.length === 0) {
      throw new Error(`tiles.walkable[${rowIndex}] 必须是非空数组`);
    }
    return row.map((cell, colIndex) => {
      if (cell === true || cell === 1 || cell === '1') return true;
      if (cell === false || cell === 0 || cell === '0') return false;
      throw new Error(`tiles.walkable[${rowIndex}][${colIndex}] 只能是 true/false 或 1/0`);
    });
  });
  const cols = walkable[0]!.length;
  for (const [index, row] of walkable.entries()) {
    if (row.length !== cols) {
      throw new Error(`tiles.walkable 第 ${index} 行长度与首行不一致`);
    }
  }
  const declaredCols = (tiles as Record<string, unknown>).cols;
  const declaredRows = (tiles as Record<string, unknown>).rows;
  if (typeof declaredCols === 'number' && declaredCols !== cols) {
    throw new Error(`tiles.cols=${declaredCols} 与 walkable 列数 ${cols} 不一致`);
  }
  if (typeof declaredRows === 'number' && declaredRows !== walkable.length) {
    throw new Error(`tiles.rows=${declaredRows} 与 walkable 行数 ${walkable.length} 不一致`);
  }
  return { cols, rows: walkable.length, walkable };
}

function readPosition(data: Record<string, unknown>): Position {
  const player = data.player;
  if (typeof player !== 'object' || player === null || Array.isArray(player)) {
    throw new Error('探针缺少 player 对象：2D 游历需要 player.col 与 player.row');
  }
  const col = (player as Record<string, unknown>).col;
  const row = (player as Record<string, unknown>).row;
  if (
    typeof col !== 'number' || !Number.isInteger(col)
    || typeof row !== 'number' || !Number.isInteger(row)
  ) {
    throw new Error('player.col 与 player.row 必须是整数');
  }
  return { col, row };
}

function insideGrid(grid: Grid, pos: Position): boolean {
  return pos.col >= 0 && pos.row >= 0 && pos.col < grid.cols && pos.row < grid.rows;
}

function walkableAt(grid: Grid, pos: Position): boolean {
  return insideGrid(grid, pos) && grid.walkable[pos.row]![pos.col] === true;
}

function describePosition(pos: Position): string {
  return `(${pos.col}, ${pos.row})`;
}

function walkableCount(grid: Grid): number {
  let count = 0;
  for (const row of grid.walkable) for (const cell of row) if (cell) count += 1;
  return count;
}

function coverageOf(visited: Set<string>, grid: Grid): number {
  const total = walkableCount(grid);
  if (total === 0) return 0;
  return Math.min(1, visited.size / total);
}

export async function runGridTraversal(input: TraverseInput): Promise<TraversalResult> {
  const { page, engine, game } = input;
  const steps: TraversalStep[] = [];
  const findings: TraversalFinding[] = [];
  let screenshotIndex = 0;

  const captureEvidence = async (label: string): Promise<string | undefined> => {
    screenshotIndex += 1;
    const dir = path.join(input.sceneDir, 'traverse');
    try {
      await mkdir(dir, { recursive: true });
      const absolute = path.join(dir, `evidence-${String(screenshotIndex).padStart(2, '0')}-${label}.png`);
      await page.screenshot({ path: absolute, fullPage: input.fullPage, animations: 'allow', caret: 'hide' });
      return relativeTo(input.runDir, absolute);
    } catch {
      return undefined;
    }
  };

  const initial = await captureProbe(page, engine);
  const grid = readGrid(initial.data);
  let current = readPosition(initial.data);
  const visited = new Set<string>();
  visited.add(`${current.col},${current.row}`);

  const persist = async (result: TraversalResult): Promise<void> => {
    try {
      await mkdir(path.dirname(input.artifactAbs), { recursive: true });
      await writeFile(input.artifactAbs, JSON.stringify({
        schema_version: 'eyeguard.traverse/2',
        scene: input.sceneName,
        dimension: result.dimension,
        mode: result.mode,
        path: result.pathName ?? null,
        status: result.status,
        grid: { cols: grid.cols, rows: grid.rows },
        coverage: result.coverage,
        visited: result.visited,
        steps: result.steps,
        findings: result.findings,
        summary: result.summary,
        reason: result.reason ?? null,
      }, null, 2), 'utf8');
      result.artifact = relativeTo(input.runDir, input.artifactAbs);
    } catch {
      // 产物写入失败不应覆盖游历结论
    }
  };

  const fail = async (finding: TraversalFinding, reason: string): Promise<TraversalResult> => {
    finding.screenshot = await captureEvidence(finding.kind);
    findings.push(finding);
    const result: TraversalResult = {
      dimension: '2d',
      mode: input.mode,
      pathName: input.pathName,
      status: 'failed',
      steps,
      visited: visited.size,
      coverage: coverageOf(visited, grid),
      findings,
      summary: `${reason}；已走 ${steps.length} 步，访问 ${visited.size} 个可走瓦片（覆盖 ${(coverageOf(visited, grid) * 100).toFixed(1)}%）`,
      reason,
    };
    await persist(result);
    return result;
  };

  const move = async (
    direction: Direction,
    stepIndex: number,
  ): Promise<{ ok: true; pos: Position } | { ok: false; kind: 'stuck' | 'probe_error'; message: string; target: Position }> => {
    const [dx, dy] = DELTA[direction];
    const target: Position = { col: current.col + dx, row: current.row + dy };
    const before = { ...current };
    const pressed = Date.now();
    let key: string;
    try {
      key = game.traversal.keys[direction];
      await page.keyboard.press(key);
    } catch (error) {
      return {
        ok: false,
        kind: 'probe_error',
        message: `按键 ${game.traversal.keys[direction]} 失败：${(error as Error).message}`,
        target,
      };
    }
    const deadline = Date.now() + game.traversal.stepTimeoutMs;
    let lastProbeError = '';
    while (Date.now() <= deadline) {
      try {
        const snapshot = await captureProbe(page, engine);
        const pos = readPosition(snapshot.data);
        if (pos.col !== before.col || pos.row !== before.row) {
          steps.push({
            index: stepIndex,
            direction,
            from: [before.col, before.row],
            to: [pos.col, pos.row],
            ok: true,
            durationMs: Date.now() - pressed,
          });
          if (input.screenshots) await captureEvidence(`step-${String(stepIndex).padStart(2, '0')}`);
          return { ok: true, pos };
        }
      } catch (error) {
        lastProbeError = (error as Error).message;
      }
      await sleep(60);
    }
    steps.push({
      index: stepIndex,
      direction,
      from: [before.col, before.row],
      to: null,
      ok: false,
      durationMs: Date.now() - pressed,
      note: lastProbeError ? `探针读取失败：${lastProbeError}` : `等待 ${game.traversal.stepTimeoutMs}ms 未移动`,
    });
    return {
      ok: false,
      kind: lastProbeError ? 'probe_error' : 'stuck',
      message: lastProbeError
        ? `探针读取失败：${lastProbeError}`
        : `按 ${key} 后 ${game.traversal.stepTimeoutMs}ms 内角色未从 ${describePosition(before)} 移动到 ${describePosition(target)}`,
      target,
    };
  };

  const validatePosition = async (pos: Position, stepIndex: number): Promise<TraversalResult | null> => {
    if (!insideGrid(grid, pos)) {
      return fail({
        kind: 'out_of_map',
        severity: 'high',
        description: `第 ${stepIndex} 步后角色出了地图：${describePosition(pos)}（地图 ${grid.cols}x${grid.rows}）`,
        stepIndex,
        tile: [pos.col, pos.row],
      }, `角色出界于 ${describePosition(pos)}`);
    }
    if (!walkableAt(grid, pos)) {
      return fail({
        kind: 'inside_wall',
        severity: 'high',
        description: `第 ${stepIndex} 步后角色进入不可走瓦片 ${describePosition(pos)}（碰撞失效）`,
        stepIndex,
        tile: [pos.col, pos.row],
      }, `角色穿墙到 ${describePosition(pos)}`);
    }
    return null;
  };

  if (!insideGrid(grid, current) || !walkableAt(grid, current)) {
    return fail({
      kind: insideGrid(grid, current) ? 'inside_wall' : 'out_of_map',
      severity: 'high',
      description: `起始位置 ${describePosition(current)} 不在可走瓦片内`,
      tile: [current.col, current.row],
    }, '起始位置不合法');
  }

  if (input.mode === 'path') {
    const scriptPath = game.traversal.scriptPaths.find((item) => item.name === input.pathName);
    if (!scriptPath) {
      throw new Error(`找不到脚本路径：${input.pathName ?? '(未指定)'}（可用：${game.traversal.scriptPaths.map((item) => item.name).join('、') || '无'}）`);
    }
    const blocked = scriptPath.waypoints.find(([col, row]) => !walkableAt(grid, { col, row }));
    if (blocked) {
      const pos = { col: blocked[0], row: blocked[1] };
      return fail({
        kind: 'waypoint_blocked',
        severity: 'high',
        description: `脚本路径「${scriptPath.name}」的航点 ${describePosition(pos)} 不可走`,
        tile: [pos.col, pos.row],
      }, `脚本路径航点不可走：${describePosition(pos)}`);
    }
    let stepIndex = 0;
    const targetReached = (target: Position): boolean => current.col === target.col && current.row === target.row;
    for (const [col, row] of scriptPath.waypoints) {
      const target = { col, row };
      while (!targetReached(target)) {
        if (stepIndex >= input.steps) {
          const result: TraversalResult = {
            dimension: '2d',
            mode: 'path',
            pathName: scriptPath.name,
            status: 'failed',
            steps,
            visited: visited.size,
            coverage: coverageOf(visited, grid),
            findings,
            summary: `脚本路径「${scriptPath.name}」超过 ${input.steps} 步上限，未走完全程`,
            reason: `路径步数超过上限 ${input.steps}`,
          };
          await persist(result);
          return result;
        }
        stepIndex += 1;
        const direction: Direction = current.col !== target.col
          ? (target.col > current.col ? 'right' : 'left')
          : (target.row > current.row ? 'down' : 'up');
        const outcome = await move(direction, stepIndex);
        if (!outcome.ok) {
          return fail({
            kind: outcome.kind,
            severity: 'high',
            description: outcome.kind === 'stuck'
              ? `脚本路径第 ${stepIndex} 步卡住：${outcome.message}`
              : `脚本路径第 ${stepIndex} 步探针异常：${outcome.message}`,
            stepIndex,
            tile: [outcome.target.col, outcome.target.row],
          }, outcome.message);
        }
        current = outcome.pos;
        visited.add(`${current.col},${current.row}`);
        const invalid = await validatePosition(current, stepIndex);
        if (invalid) return invalid;
      }
    }
    const result: TraversalResult = {
      dimension: '2d',
      mode: 'path',
      pathName: scriptPath.name,
      status: 'completed',
      steps,
      visited: visited.size,
      coverage: coverageOf(visited, grid),
      findings,
      summary: `脚本路径「${scriptPath.name}」走通：${steps.length} 步，访问 ${visited.size} 个可走瓦片（覆盖 ${(coverageOf(visited, grid) * 100).toFixed(1)}%）`,
    };
    await persist(result);
    return result;
  }

  const rng = mulberry32(hashString(`${input.sceneName}:random`));
  let stepIndex = 0;
  while (stepIndex < input.steps) {
    const candidates = (Object.keys(DELTA) as Direction[])
      .map((direction) => {
        const [dx, dy] = DELTA[direction];
        return { direction, pos: { col: current.col + dx, row: current.row + dy } };
      })
      .filter((item) => walkableAt(grid, item.pos));
    if (candidates.length === 0) break;
    const fresh = candidates.filter((item) => !visited.has(`${item.pos.col},${item.pos.row}`));
    const pool = fresh.length > 0 ? fresh : candidates;
    const picked = pool[Math.floor(rng() * pool.length)]!;
    stepIndex += 1;
    const outcome = await move(picked.direction, stepIndex);
    if (!outcome.ok) {
      return fail({
        kind: outcome.kind,
        severity: 'high',
        description: outcome.kind === 'stuck'
          ? `随机游历第 ${stepIndex} 步卡住：${outcome.message}`
          : `随机游历第 ${stepIndex} 步探针异常：${outcome.message}`,
        stepIndex,
        tile: [outcome.target.col, outcome.target.row],
      }, outcome.message);
    }
    current = outcome.pos;
    visited.add(`${current.col},${current.row}`);
    const invalid = await validatePosition(current, stepIndex);
    if (invalid) return invalid;
  }
  const deadEnd = stepIndex < input.steps;
  const result: TraversalResult = {
    dimension: '2d',
    mode: 'random',
    status: 'completed',
    steps,
    visited: visited.size,
    coverage: coverageOf(visited, grid),
    findings,
    summary: `随机游历 ${steps.length} 步：访问 ${visited.size} 个可走瓦片（覆盖 ${(coverageOf(visited, grid) * 100).toFixed(1)}%）${deadEnd ? '；无可走邻居，提前结束' : ''}`,
  };
  await persist(result);
  return result;
}
