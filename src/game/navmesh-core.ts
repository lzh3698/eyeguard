// E-604 拆分自 game/navmesh.ts：导航网格解析、寻路、几何/随机/目标解析等纯逻辑。
import type { Page } from 'playwright';
import type { EngineConfig, GameConfig, TraversalFinding, TraversalStep } from '../types.js';
import { truncate } from '../util.js';

export type Direction = 'up' | 'down' | 'left' | 'right';

export interface NavNode {
  id: string;
  x: number;
  z: number;
}

export interface Navmesh {
  nodes: Map<string, NavNode>;
  edges: Array<[string, string]>;
  adjacency: Map<string, string[]>;
  floorY: number;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

export interface Position3 {
  x: number;
  y: number;
  z: number;
}

export interface HopFailure {
  ok: false;
  finding: Omit<TraversalFinding, 'screenshot'>;
  step: TraversalStep;
}

export type HopOutcome =
  | { ok: true; position: Position3; step: TraversalStep }
  | HopFailure;

export interface NavmeshTraverseInput {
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

export const HOLD_MS = 60;
export const VLM_SYSTEM_PROMPT = `你是「火眼 EyeGuard」的 3D 游戏游历目标选择器。你会看到当前场景截图、玩家所在导航节点、已访问节点和导航网格。
探索目标：{goal}

每一步只输出一个 JSON 对象，不要输出 JSON 以外的任何文字。格式：
{"thought": "一句话推理", "target_node": "导航节点 id", "done": false}

规则：
1. target_node 必须是给定导航节点 id 之一，禁止编造；不能选择当前节点。
2. 优先选择尚未访问的节点，或能顺路扩大覆盖的区域。
3. 画面已充分覆盖、或没有值得继续探索的节点时，输出 {"thought": "说明", "done": true}，不要再给 target_node。
4. 引擎会拒绝不连通的节点并用导航网格寻路，你只需给出高层目标。`;

export interface GoalDecision {
  thought: string;
  done: boolean;
  targetNode?: string;
}

export class GoalParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GoalParseError';
  }
}

export function parseGoalDecision(content: string, nodeIds: Set<string>): GoalDecision {
  const fenced = content.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const text = (fenced?.[1] ?? content).trim();
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) {
    throw new GoalParseError('响应中没有 JSON 对象');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.slice(start, end + 1));
  } catch (error) {
    throw new GoalParseError(`JSON 解析失败：${truncate((error as Error).message, 200)}`);
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new GoalParseError('JSON 根节点必须是对象');
  }
  const obj = parsed as Record<string, unknown>;
  const thought = typeof obj.thought === 'string' && obj.thought.trim() !== ''
    ? truncate(obj.thought.trim(), 500)
    : '(模型未给出推理)';
  if (obj.done === true) return { thought, done: true };
  const rawTarget = obj.target_node ?? obj.targetNode;
  if (typeof rawTarget !== 'string' || rawTarget.trim() === '') {
    throw new GoalParseError('done=false 时必须给出 target_node');
  }
  const target = rawTarget.trim();
  if (!nodeIds.has(target)) {
    throw new GoalParseError(`target_node 不在导航网格中：${target}`);
  }
  return { thought, done: false, targetNode: target };
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function hashString(value: string): number {
  let hash = 2166136261 >>> 0;
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  return hash;
}

export function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

export function asObject(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

export function readNavmesh(data: Record<string, unknown>): Navmesh {
  const raw = asObject(data.navmesh);
  if (!raw) {
    throw new Error(
      '探针缺少 navmesh 对象：3D 导航网格游历需要 navmesh.nodes（节点 id/x/z）与 navmesh.edges（节点对）',
    );
  }
  if (!Array.isArray(raw.nodes) || raw.nodes.length === 0) {
    throw new Error('navmesh.nodes 必须是非空数组，每项形如 { id, x, z }');
  }
  const nodes = new Map<string, NavNode>();
  for (const [index, item] of raw.nodes.entries()) {
    const node = asObject(item);
    if (!node) throw new Error(`navmesh.nodes[${index}] 必须是对象`);
    const id = node.id;
    if (typeof id !== 'string' || id.trim() === '') {
      throw new Error(`navmesh.nodes[${index}].id 必须是非空字符串`);
    }
    if (nodes.has(id)) throw new Error(`navmesh.nodes 的 id 重复：${id}`);
    const x = node.x;
    const z = node.z;
    if (typeof x !== 'number' || !Number.isFinite(x)) {
      throw new Error(`navmesh.nodes[${index}].x 必须是数字`);
    }
    if (typeof z !== 'number' || !Number.isFinite(z)) {
      throw new Error(`navmesh.nodes[${index}].z 必须是数字`);
    }
    nodes.set(id, { id, x, z });
  }
  if (!Array.isArray(raw.edges) || raw.edges.length === 0) {
    throw new Error('navmesh.edges 必须是非空数组，每项形如 ["from", "to"]');
  }
  const edges: Array<[string, string]> = [];
  const seenEdges = new Set<string>();
  const adjacency = new Map<string, string[]>();
  for (const id of nodes.keys()) adjacency.set(id, []);
  for (const [index, item] of raw.edges.entries()) {
    let from: unknown;
    let to: unknown;
    if (Array.isArray(item) && item.length === 2) {
      [from, to] = item;
    } else {
      const edge = asObject(item);
      if (edge) {
        from = edge.from;
        to = edge.to;
      }
    }
    if (typeof from !== 'string' || typeof to !== 'string') {
      throw new Error(`navmesh.edges[${index}] 必须是 [from, to] 或 { from, to }`);
    }
    if (!nodes.has(from)) throw new Error(`navmesh.edges[${index}] 引用了不存在的节点：${from}`);
    if (!nodes.has(to)) throw new Error(`navmesh.edges[${index}] 引用了不存在的节点：${to}`);
    if (from === to) throw new Error(`navmesh.edges[${index}] 不能是自环（${from}）`);
    const key = from < to ? `${from}\u0000${to}` : `${to}\u0000${from}`;
    if (seenEdges.has(key)) continue;
    seenEdges.add(key);
    edges.push([from, to]);
    adjacency.get(from)!.push(to);
    adjacency.get(to)!.push(from);
  }
  const xs = [...nodes.values()].map((node) => node.x);
  const zs = [...nodes.values()].map((node) => node.z);
  const floorY = typeof raw.floor_y === 'number' && Number.isFinite(raw.floor_y) ? raw.floor_y : 0;
  return {
    nodes,
    edges,
    adjacency,
    floorY,
    minX: Math.min(...xs),
    maxX: Math.max(...xs),
    minZ: Math.min(...zs),
    maxZ: Math.max(...zs),
  };
}

export function readPosition(data: Record<string, unknown>): Position3 {
  const player = asObject(data.player);
  if (!player) {
    throw new Error('探针缺少 player 对象：3D 游历需要 player.x / player.y / player.z');
  }
  const { x, y, z } = player;
  if (typeof x !== 'number' || !Number.isFinite(x)) {
    throw new Error('player.x 必须是数字');
  }
  if (typeof y !== 'number' || !Number.isFinite(y)) {
    throw new Error('player.y 必须是数字');
  }
  if (typeof z !== 'number' || !Number.isFinite(z)) {
    throw new Error('player.z 必须是数字');
  }
  return { x, y, z };
}

export function segmentDistance(
  px: number,
  pz: number,
  ax: number,
  az: number,
  bx: number,
  bz: number,
): number {
  const dx = bx - ax;
  const dz = bz - az;
  const lengthSquared = dx * dx + dz * dz;
  if (lengthSquared === 0) return Math.hypot(px - ax, pz - az);
  let t = ((px - ax) * dx + (pz - az) * dz) / lengthSquared;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (ax + t * dx), pz - (az + t * dz));
}

export function distanceToNavmesh(mesh: Navmesh, pos: Position3): number {
  let best = Number.POSITIVE_INFINITY;
  for (const [fromId, toId] of mesh.edges) {
    const from = mesh.nodes.get(fromId)!;
    const to = mesh.nodes.get(toId)!;
    const distance = segmentDistance(pos.x, pos.z, from.x, from.z, to.x, to.z);
    if (distance < best) best = distance;
  }
  return best;
}

export function nearestNode(mesh: Navmesh, pos: Position3): NavNode {
  let best: NavNode | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const node of mesh.nodes.values()) {
    const distance = Math.hypot(node.x - pos.x, node.z - pos.z);
    if (distance < bestDistance) {
      bestDistance = distance;
      best = node;
    }
  }
  return best!;
}

export function shortestPath(mesh: Navmesh, fromId: string, toId: string): string[] | null {
  if (fromId === toId) return [fromId];
  const distances = new Map<string, number>();
  const previous = new Map<string, string>();
  const pending = new Set<string>(mesh.nodes.keys());
  for (const id of pending) distances.set(id, Number.POSITIVE_INFINITY);
  distances.set(fromId, 0);
  while (pending.size > 0) {
    let current: string | null = null;
    let currentDistance = Number.POSITIVE_INFINITY;
    for (const id of pending) {
      const distance = distances.get(id) ?? Number.POSITIVE_INFINITY;
      if (distance < currentDistance) {
        current = id;
        currentDistance = distance;
      }
    }
    if (current === null || currentDistance === Number.POSITIVE_INFINITY) break;
    pending.delete(current);
    if (current === toId) break;
    const currentPos = mesh.nodes.get(current)!;
    for (const neighbor of mesh.adjacency.get(current) ?? []) {
      if (!pending.has(neighbor)) continue;
      const neighborPos = mesh.nodes.get(neighbor)!;
      const candidate = currentDistance
        + Math.hypot(neighborPos.x - currentPos.x, neighborPos.z - currentPos.z);
      if (candidate < (distances.get(neighbor) ?? Number.POSITIVE_INFINITY)) {
        distances.set(neighbor, candidate);
        previous.set(neighbor, current);
      }
    }
  }
  if (!previous.has(toId) && fromId !== toId) return null;
  const route: string[] = [];
  let cursor: string | undefined = toId;
  while (cursor !== undefined) {
    route.unshift(cursor);
    if (cursor === fromId) break;
    cursor = previous.get(cursor);
  }
  return route[0] === fromId ? route : null;
}

export function dominantDirection(from: NavNode, to: NavNode): Direction {
  const dx = to.x - from.x;
  const dz = to.z - from.z;
  if (Math.abs(dx) >= Math.abs(dz)) return dx >= 0 ? 'right' : 'left';
  return dz <= 0 ? 'up' : 'down';
}

export function coverageOf(visited: Set<string>, mesh: Navmesh): number {
  if (mesh.nodes.size === 0) return 0;
  return Math.min(1, visited.size / mesh.nodes.size);
}

export function describePosition(pos: Position3): string {
  return `(${round2(pos.x)}, ${round2(pos.z)})`;
}
