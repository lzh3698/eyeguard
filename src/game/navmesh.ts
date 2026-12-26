import type { Page } from 'playwright';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type {
  EngineConfig,
  GameConfig,
  GameScriptPath,
  TraversalFinding,
  TraversalResult,
  TraversalStep,
  TraversalVlmDecision,
  TraversalVlmSummary,
  VisionProviderConfig,
  VisionUsage,
} from '../types.js';
import { captureProbe } from '../probe/capture.js';
import { relativeTo, truncate } from '../util.js';
import { costOfProvider, requestChat, type ChatMessage } from '../vision/chat.js';

type Direction = 'up' | 'down' | 'left' | 'right';

interface NavNode {
  id: string;
  x: number;
  z: number;
}

interface Navmesh {
  nodes: Map<string, NavNode>;
  edges: Array<[string, string]>;
  adjacency: Map<string, string[]>;
  floorY: number;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

interface Position3 {
  x: number;
  y: number;
  z: number;
}

interface HopFailure {
  ok: false;
  finding: Omit<TraversalFinding, 'screenshot'>;
  step: TraversalStep;
}

type HopOutcome =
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

const HOLD_MS = 60;
const VLM_SYSTEM_PROMPT = `你是「火眼 EyeGuard」的 3D 游戏游历目标选择器。你会看到当前场景截图、玩家所在导航节点、已访问节点和导航网格。
探索目标：{goal}

每一步只输出一个 JSON 对象，不要输出 JSON 以外的任何文字。格式：
{"thought": "一句话推理", "target_node": "导航节点 id", "done": false}

规则：
1. target_node 必须是给定导航节点 id 之一，禁止编造；不能选择当前节点。
2. 优先选择尚未访问的节点，或能顺路扩大覆盖的区域。
3. 画面已充分覆盖、或没有值得继续探索的节点时，输出 {"thought": "说明", "done": true}，不要再给 target_node。
4. 引擎会拒绝不连通的节点并用导航网格寻路，你只需给出高层目标。`;

interface GoalDecision {
  thought: string;
  done: boolean;
  targetNode?: string;
}

class GoalParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GoalParseError';
  }
}

function parseGoalDecision(content: string, nodeIds: Set<string>): GoalDecision {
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

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function asObject(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function readNavmesh(data: Record<string, unknown>): Navmesh {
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

function readPosition(data: Record<string, unknown>): Position3 {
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

function segmentDistance(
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

function distanceToNavmesh(mesh: Navmesh, pos: Position3): number {
  let best = Number.POSITIVE_INFINITY;
  for (const [fromId, toId] of mesh.edges) {
    const from = mesh.nodes.get(fromId)!;
    const to = mesh.nodes.get(toId)!;
    const distance = segmentDistance(pos.x, pos.z, from.x, from.z, to.x, to.z);
    if (distance < best) best = distance;
  }
  return best;
}

function nearestNode(mesh: Navmesh, pos: Position3): NavNode {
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

function shortestPath(mesh: Navmesh, fromId: string, toId: string): string[] | null {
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

function dominantDirection(from: NavNode, to: NavNode): Direction {
  const dx = to.x - from.x;
  const dz = to.z - from.z;
  if (Math.abs(dx) >= Math.abs(dz)) return dx >= 0 ? 'right' : 'left';
  return dz <= 0 ? 'up' : 'down';
}

function coverageOf(visited: Set<string>, mesh: Navmesh): number {
  if (mesh.nodes.size === 0) return 0;
  return Math.min(1, visited.size / mesh.nodes.size);
}

function describePosition(pos: Position3): string {
  return `(${round2(pos.x)}, ${round2(pos.z)})`;
}

export async function runNavmeshTraversal(input: NavmeshTraverseInput): Promise<TraversalResult> {
  const { page, engine, game } = input;
  const steps: TraversalStep[] = [];
  const findings: TraversalFinding[] = [];
  let screenshotIndex = 0;
  let vlmSummary: TraversalVlmSummary | undefined;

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
  const mesh = readNavmesh(initial.data);
  let current = readPosition(initial.data);
  const startNode = nearestNode(mesh, current);
  let currentNodeId = startNode.id;
  const visited = new Set<string>([currentNodeId]);
  const halfCorridor = game.traversal.navmesh.corridorWidth / 2;
  const arriveRadius = game.traversal.navmesh.arriveRadius;
  const fallThreshold = game.traversal.navmesh.fallThreshold;

  const persist = async (result: TraversalResult): Promise<void> => {
    try {
      await mkdir(path.dirname(input.artifactAbs), { recursive: true });
      await writeFile(input.artifactAbs, JSON.stringify({
        schema_version: 'eyeguard.traverse/2',
        scene: input.sceneName,
        dimension: '3d',
        mode: result.mode,
        path: result.pathName ?? null,
        status: result.status,
        navmesh: {
          nodes: [...mesh.nodes.values()],
          edges: mesh.edges,
          corridor_width: game.traversal.navmesh.corridorWidth,
          arrive_radius: arriveRadius,
          fall_threshold: fallThreshold,
          floor_y: mesh.floorY,
        },
        coverage: result.coverage,
        visited: result.visited,
        visited_nodes: [...visited],
        steps: result.steps,
        findings: result.findings,
        vlm: result.vlm ? {
          goal: result.vlm.goal,
          provider: result.vlm.provider,
          model: result.vlm.model,
          max_goals: result.vlm.maxGoals,
          stop_reason: result.vlm.stopReason,
          calls: result.vlm.calls,
          errors: result.vlm.errors,
          input_tokens: result.vlm.inputTokens,
          output_tokens: result.vlm.outputTokens,
          cost_usd: result.vlm.costUsd ?? null,
          decisions: result.vlm.decisions.map((decision) => ({
            index: decision.index,
            thought: decision.thought,
            target: decision.target ?? null,
            from: decision.from,
            route: decision.route,
            hops: decision.hops,
            ok: decision.ok,
            done: decision.done,
            duration_ms: decision.durationMs,
            attempts: decision.attempts,
            screenshot: decision.screenshot ?? null,
            error: decision.error ?? null,
            usage: decision.usage ?? null,
            cost_usd: decision.costUsd ?? null,
          })),
        } : null,
        summary: result.summary,
        reason: result.reason ?? null,
      }, null, 2), 'utf8');
      result.artifact = relativeTo(input.runDir, input.artifactAbs);
    } catch {
      // 产物写入失败不应覆盖游历结论
    }
  };

  const fail = async (
    finding: Omit<TraversalFinding, 'screenshot'>,
    reason: string,
  ): Promise<TraversalResult> => {
    const withEvidence: TraversalFinding = { ...finding, screenshot: await captureEvidence(finding.kind) };
    findings.push(withEvidence);
    const result: TraversalResult = {
      dimension: '3d',
      mode: input.mode,
      pathName: input.pathName,
      status: 'failed',
      steps,
      visited: visited.size,
      coverage: coverageOf(visited, mesh),
      navmesh: { nodes: mesh.nodes.size, edges: mesh.edges.length },
      findings,
      summary: `${reason}；已走 ${steps.length} 步，访问 ${visited.size} 个导航节点（覆盖 ${(coverageOf(visited, mesh) * 100).toFixed(1)}%）`,
      reason,
      ...(vlmSummary ? { vlm: vlmSummary } : {}),
    };
    await persist(result);
    return result;
  };

  const checkPosition = (
    pos: Position3,
    stepIndex: number,
    phase: string,
  ): Omit<TraversalFinding, 'screenshot'> | null => {
    if (pos.y < mesh.floorY - fallThreshold) {
      return {
        kind: 'fell_out',
        severity: 'high',
        description: `${phase}角色坠出地图：y=${round2(pos.y)}，低于地面 ${mesh.floorY} 超过 ${fallThreshold}（位置 ${describePosition(pos)}）`,
        stepIndex,
        position: [round2(pos.x), round2(pos.y), round2(pos.z)],
      };
    }
    if (
      pos.x < mesh.minX - halfCorridor
      || pos.x > mesh.maxX + halfCorridor
      || pos.z < mesh.minZ - halfCorridor
      || pos.z > mesh.maxZ + halfCorridor
    ) {
      return {
        kind: 'out_of_map',
        severity: 'high',
        description: `${phase}角色出了导航网格范围 ${describePosition(pos)}（节点范围 x ${mesh.minX}~${mesh.maxX} / z ${mesh.minZ}~${mesh.maxZ}）`,
        stepIndex,
        position: [round2(pos.x), round2(pos.y), round2(pos.z)],
      };
    }
    const distance = distanceToNavmesh(mesh, pos);
    if (distance > halfCorridor) {
      return {
        kind: 'off_navmesh',
        severity: 'high',
        description: `${phase}角色偏离导航网格 ${distance.toFixed(2)}，超过通道半宽 ${halfCorridor.toFixed(2)}（位置 ${describePosition(pos)}，碰撞或寻路契约失效）`,
        stepIndex,
        position: [round2(pos.x), round2(pos.y), round2(pos.z)],
      };
    }
    return null;
  };

  const initialInvalid = checkPosition(current, 0, '起始');
  if (initialInvalid) return fail(initialInvalid, initialInvalid.description);

  const moveHop = async (
    fromId: string,
    toId: string,
    stepIndex: number,
  ): Promise<HopOutcome> => {
    const fromNode = mesh.nodes.get(fromId)!;
    const toNode = mesh.nodes.get(toId)!;
    const direction = dominantDirection(fromNode, toNode);
    const startedAt = Date.now();
    const before = { ...current };
    const pressed = new Set<string>();
    const desired = new Set<string>();

    const release = async (): Promise<void> => {
      for (const key of [...pressed]) {
        try {
          await page.keyboard.up(key);
        } catch {
          // 页面关闭或按键释放失败不应覆盖游历结论
        }
        pressed.delete(key);
      }
    };

    const syncKeys = async (): Promise<void> => {
      for (const key of [...pressed]) {
        if (!desired.has(key)) {
          await page.keyboard.up(key);
          pressed.delete(key);
        }
      }
      for (const key of desired) {
        if (!pressed.has(key)) {
          await page.keyboard.down(key);
          pressed.add(key);
        }
      }
    };

    const failure = (finding: Omit<TraversalFinding, 'screenshot'>, keyLabel: string): HopFailure => {
      const step: TraversalStep = {
        index: stepIndex,
        direction,
        from: [round2(before.x), round2(before.z)],
        to: null,
        ok: false,
        durationMs: Date.now() - startedAt,
        fromNode: fromId,
        toNode: toId,
        note: finding.description,
      };
      steps.push(step);
      return { ok: false, finding, step };
    };

    try {
      let lastProgress = Date.now();
      let bestDistance = Number.POSITIVE_INFINITY;
      let probeErrors = 0;
      while (Date.now() - startedAt <= game.traversal.stepTimeoutMs) {
        // 先松开按键再读探针：避免探针响应慢时角色持续移动而冲过目标节点
        await release();
        let pos: Position3;
        try {
          const snapshot = await captureProbe(page, engine);
          pos = readPosition(snapshot.data);
          probeErrors = 0;
        } catch (error) {
          probeErrors += 1;
          if (probeErrors >= 3) {
            return failure({
              kind: 'probe_error',
              severity: 'high',
              description: `第 ${stepIndex} 步读取探针失败：${(error as Error).message}`,
              stepIndex,
              position: [round2(current.x), round2(current.y), round2(current.z)],
            }, 'probe');
          }
          await sleep(HOLD_MS);
          continue;
        }

        const invalid = checkPosition(pos, stepIndex, `第 ${stepIndex} 步`);
        if (invalid) return failure(invalid, 'move');

        const dx = toNode.x - pos.x;
        const dz = toNode.z - pos.z;
        const distance = Math.hypot(dx, dz);
        if (distance <= arriveRadius) {
          await release();
          current = pos;
          const step: TraversalStep = {
            index: stepIndex,
            direction,
            from: [round2(before.x), round2(before.z)],
            to: [round2(pos.x), round2(pos.z)],
            ok: true,
            durationMs: Date.now() - startedAt,
            fromNode: fromId,
            toNode: toId,
          };
          steps.push(step);
          if (input.screenshots) await captureEvidence(`step-${String(stepIndex).padStart(2, '0')}`);
          return { ok: true, position: pos, step };
        }

        if (distance < bestDistance - 0.01) {
          bestDistance = distance;
          lastProgress = Date.now();
        } else if (Date.now() - lastProgress > Math.max(700, HOLD_MS * 10)) {
          await release();
          return failure({
            kind: 'stuck',
            severity: 'high',
            description: `第 ${stepIndex} 步卡住：角色停在 ${describePosition(pos)}，无法从节点 ${fromId} 移动到 ${toId}（目标 (${round2(toNode.x)}, ${round2(toNode.z)})，等待超过 ${Date.now() - lastProgress}ms 无进展）`,
            stepIndex,
            node: fromId,
            position: [round2(pos.x), round2(pos.y), round2(pos.z)],
          }, 'stuck');
        }

        const threshold = arriveRadius / 2;
        let pressX = Math.abs(dx) > threshold;
        let pressZ = Math.abs(dz) > threshold;
        if (pressX && pressZ) {
          if (Math.abs(dx) <= Math.abs(dz) && Math.abs(dx) <= arriveRadius) pressX = false;
          else if (Math.abs(dz) <= Math.abs(dx) && Math.abs(dz) <= arriveRadius) pressZ = false;
        }
        desired.clear();
        if (pressX) desired.add(dx > 0 ? game.traversal.keys.right : game.traversal.keys.left);
        if (pressZ) desired.add(dz < 0 ? game.traversal.keys.up : game.traversal.keys.down);
        if (desired.size === 0) {
          await release();
          return failure({ kind: 'stuck', severity: 'high', description: `第 ${stepIndex} 步卡住：角色在 ${describePosition(pos)} 无法继续靠近 ${toId}`, stepIndex, node: fromId, position: [round2(pos.x), round2(pos.y), round2(pos.z)] }, 'stuck');
        }
        await syncKeys();
        await sleep(HOLD_MS);
      }
      await release();
      return failure({
        kind: 'stuck',
        severity: 'high',
        description: `第 ${stepIndex} 步超时：从节点 ${fromId} 移动到 ${toId} 超过 ${game.traversal.stepTimeoutMs}ms（停在 ${describePosition(current)}）`,
        stepIndex,
        node: fromId,
        position: [round2(current.x), round2(current.y), round2(current.z)],
      }, 'timeout');
    } finally {
      await release();
    }
  };

  const walkHops = async (route: string[]): Promise<{ ok: true } | { ok: false; result: TraversalResult }> => {
    for (let index = 1; index < route.length; index += 1) {
      if (steps.length >= input.steps) {
        return {
          ok: false,
          result: {
            dimension: '3d',
            mode: input.mode,
            pathName: input.pathName,
            status: 'failed',
            steps,
            visited: visited.size,
            coverage: coverageOf(visited, mesh),
            navmesh: { nodes: mesh.nodes.size, edges: mesh.edges.length },
            findings,
            summary: `3D 游历超过 ${input.steps} 步上限，未走完全程`,
            reason: `路径步数超过上限 ${input.steps}`,
            ...(vlmSummary ? { vlm: vlmSummary } : {}),
          },
        };
      }
      const fromId = route[index - 1]!;
      const toId = route[index]!;
      const outcome = await moveHop(fromId, toId, steps.length + 1);
      if (!outcome.ok) {
        return { ok: false, result: await fail(outcome.finding, outcome.finding.description) };
      }
      currentNodeId = toId;
      current = outcome.position;
      visited.add(toId);
    }
    return { ok: true };
  };

  if (input.mode === 'path') {
    const scriptPath: GameScriptPath | undefined = game.traversal.scriptPaths
      .find((item) => item.name === input.pathName);
    if (!scriptPath) {
      throw new Error(`找不到脚本路径：${input.pathName ?? '(未指定)'}（可用：${game.traversal.scriptPaths.map((item) => item.name).join('、') || '无'}）`);
    }
    if (scriptPath.nodes.length === 0) {
      throw new Error(`脚本路径「${scriptPath.name}」没有节点：3D 脚本路径请使用 nodes`);
    }
    for (const id of scriptPath.nodes) {
      if (!mesh.nodes.has(id)) {
        return fail({
          kind: 'waypoint_blocked',
          severity: 'high',
          description: `脚本路径「${scriptPath.name}」的节点 ${id} 不在导航网格中`,
          node: id,
        }, `脚本路径节点不存在：${id}`);
      }
    }
    for (let index = 1; index < scriptPath.nodes.length; index += 1) {
      const from = scriptPath.nodes[index - 1]!;
      const to = scriptPath.nodes[index]!;
      if (!(mesh.adjacency.get(from) ?? []).includes(to)) {
        return fail({
          kind: 'waypoint_blocked',
          severity: 'high',
          description: `脚本路径「${scriptPath.name}」的节点 ${from} 与 ${to} 之间没有导航边`,
          node: from,
        }, `脚本路径相邻节点没有导航边：${from} → ${to}`);
      }
    }

    const firstId = scriptPath.nodes[0]!;
    if (currentNodeId !== firstId) {
      const approach = shortestPath(mesh, currentNodeId, firstId);
      if (!approach) {
        return fail({
          kind: 'waypoint_blocked',
          severity: 'high',
          description: `当前节点 ${currentNodeId} 无法到达脚本路径首节点 ${firstId}`,
          node: currentNodeId,
        }, `导航网格不连通：${currentNodeId} → ${firstId}`);
      }
      const approached = await walkHops(approach);
      if (!approached.ok) {
        await persist(approached.result);
        return approached.result;
      }
      visited.add(firstId);
    }

    const walked = await walkHops(scriptPath.nodes);
    if (!walked.ok) {
      await persist(walked.result);
      return walked.result;
    }
    const result: TraversalResult = {
      dimension: '3d',
      mode: 'path',
      pathName: scriptPath.name,
      status: 'completed',
      steps,
      visited: visited.size,
      coverage: coverageOf(visited, mesh),
      navmesh: { nodes: mesh.nodes.size, edges: mesh.edges.length },
      findings,
      summary: `3D 脚本路径「${scriptPath.name}」走通：${steps.length} 步，访问 ${visited.size} 个导航节点（覆盖 ${(coverageOf(visited, mesh) * 100).toFixed(1)}%）`,
    };
    await persist(result);
    return result;
  }

  if (input.mode === 'vlm') {
    const vlmConfig = game.traversal.vlm;
    const provider: VisionProviderConfig | undefined = vlmConfig.provider;
    if (!vlmConfig.enabled || !provider) {
      throw new Error('game.traversal.vlm 未启用或缺少 provider');
    }
    const decisions: TraversalVlmDecision[] = [];
    let calls = 0;
    let errors = 0;
    let inputTokens = 0;
    let outputTokens = 0;
    let costTotal: number | undefined;
    let stopReason: TraversalVlmSummary['stopReason'] = 'max_goals';
    let done = false;

    const refreshSummary = (): void => {
      vlmSummary = {
        goal: vlmConfig.goal,
        provider: provider.name,
        model: provider.model,
        maxGoals: vlmConfig.maxGoals,
        stopReason,
        decisions,
        calls,
        errors,
        inputTokens,
        outputTokens,
        ...(costTotal !== undefined ? { costUsd: costTotal } : {}),
      };
    };

    const captureGoalEvidence = async (
      index: number,
    ): Promise<{ rel: string; dataUrl: string } | undefined> => {
      const dir = path.join(input.sceneDir, 'traverse');
      try {
        await mkdir(dir, { recursive: true });
        const absolute = path.join(dir, `vlm-goal-${String(index).padStart(2, '0')}.png`);
        const buffer = await page.screenshot({
          path: absolute,
          fullPage: input.fullPage,
          animations: 'allow',
          caret: 'hide',
        });
        return {
          rel: relativeTo(input.runDir, absolute),
          dataUrl: `data:image/png;base64,${buffer.toString('base64')}`,
        };
      } catch {
        return undefined;
      }
    };

    const buildUserPrompt = (goalIndex: number): string => {
      const nodeLines = [...mesh.nodes.values()]
        .map((node) => {
          const markers = [
            node.id === currentNodeId ? '当前' : '',
            visited.has(node.id) ? '已访问' : '',
          ].filter(Boolean);
          return `- ${node.id}: (${round2(node.x)}, ${round2(node.z)})${markers.length > 0 ? ` [${markers.join(' / ')}]` : ''}`;
        })
        .join('\n');
      const edgeLines = mesh.edges.map(([from, to]) => `${from}-${to}`).join(', ');
      const history = decisions.length === 0
        ? '（这是第一次决策）'
        : decisions.slice(-8).map((decision) => {
          if (decision.done) return `- 第 ${decision.index} 次：结束探索（${decision.thought}）`;
          return `- 第 ${decision.index} 次：目标 ${decision.target}，${decision.ok ? `走通 ${decision.hops} 步` : `失败：${decision.error ?? '未知'}`}（${decision.thought}）`;
        }).join('\n');
      return `第 ${goalIndex} 次目标决策。
探索目标：${vlmConfig.goal}
当前节点：${currentNodeId}
当前位置：${describePosition(current)}
已访问节点：${[...visited].join('、')}
剩余步数预算：约 ${Math.max(0, input.steps - steps.length)} 步

导航节点：
${nodeLines}

导航边：${edgeLines}

历史决策：
${history}

请决定下一个目标节点；如果探索已完成，输出 done=true。`;
    };

    const requestGoal = async (
      goalIndex: number,
      screenshotDataUrl: string,
    ): Promise<{
      status: 'ok' | 'error';
      decision?: GoalDecision;
      error?: string;
      attempts: number;
      usage?: VisionUsage;
      costUsd?: number;
    }> => {
      const messages: ChatMessage[] = [
        { role: 'system', content: VLM_SYSTEM_PROMPT.replace('{goal}', vlmConfig.goal) },
        {
          role: 'user',
          content: [
            { type: 'text', text: buildUserPrompt(goalIndex) },
            { type: 'image_url', image_url: { url: screenshotDataUrl } },
          ],
        },
      ];
      let attempts = 0;
      let decisionInput = 0;
      let decisionOutput = 0;
      let decisionCost: number | undefined;
      let lastError = '';
      while (attempts < 2) {
        attempts += 1;
        try {
          const raw = await requestChat(provider, messages, provider.timeoutMs, '游历决策模型');
          if (raw.usage) {
            decisionInput += raw.usage.inputTokens;
            decisionOutput += raw.usage.outputTokens;
          }
          const cost = costOfProvider(provider, raw.usage);
          if (cost !== undefined) decisionCost = (decisionCost ?? 0) + cost;
          const decision = parseGoalDecision(raw.content, new Set(mesh.nodes.keys()));
          if (!decision.done && decision.targetNode === currentNodeId) {
            throw new GoalParseError('target_node 不能是当前节点');
          }
          return {
            status: 'ok',
            decision,
            attempts,
            ...(decisionInput + decisionOutput > 0
              ? {
                usage: {
                  inputTokens: decisionInput,
                  outputTokens: decisionOutput,
                  totalTokens: decisionInput + decisionOutput,
                },
              }
              : {}),
            ...(decisionCost !== undefined ? { costUsd: decisionCost } : {}),
          };
        } catch (error) {
          lastError = truncate((error as Error).message, 500);
          if (error instanceof GoalParseError && attempts === 1) {
            messages.push({
              role: 'assistant',
              content: truncate((error as GoalParseError).message, 200),
            });
            messages.push({
              role: 'user',
              content: `上一次输出不符合要求：${lastError}。请严格输出 JSON 对象，target_node 必须来自导航节点列表且不等于当前节点。`,
            });
            continue;
          }
          break;
        }
      }
      return {
        status: 'error',
        error: lastError,
        attempts,
        ...(decisionInput + decisionOutput > 0
          ? {
            usage: {
              inputTokens: decisionInput,
              outputTokens: decisionOutput,
              totalTokens: decisionInput + decisionOutput,
            },
          }
          : {}),
        ...(decisionCost !== undefined ? { costUsd: decisionCost } : {}),
      };
    };

    while (decisions.length < vlmConfig.maxGoals && !done) {
      if (steps.length >= input.steps) {
        stopReason = 'step_limit';
        break;
      }
      const goalIndex = decisions.length + 1;
      const goalStarted = Date.now();
      const evidence = await captureGoalEvidence(goalIndex);
      if (!evidence) {
        errors += 1;
        stopReason = 'error';
        decisions.push({
          index: goalIndex,
          thought: '(截图采集失败)',
          from: currentNodeId,
          route: null,
          hops: 0,
          ok: false,
          done: false,
          durationMs: Date.now() - goalStarted,
          attempts: 0,
          error: '无法采集 VLM 决策截图',
        });
        findings.push({
          kind: 'vlm_error',
          severity: 'medium',
          description: `VLM 第 ${goalIndex} 次决策前无法采集截图，已停止并回退到人工复核`,
          stepIndex: steps.length + 1,
        });
        refreshSummary();
        break;
      }
      const goalFrom = currentNodeId;
      const outcome = await requestGoal(goalIndex, evidence.dataUrl);
      calls += outcome.attempts;
      if (outcome.usage) {
        inputTokens += outcome.usage.inputTokens;
        outputTokens += outcome.usage.outputTokens;
      }
      if (outcome.costUsd !== undefined) costTotal = (costTotal ?? 0) + outcome.costUsd;

      if (outcome.status === 'error' || !outcome.decision) {
        errors += 1;
        stopReason = 'error';
        decisions.push({
          index: goalIndex,
          thought: '(决策失败)',
          from: goalFrom,
          route: null,
          hops: 0,
          ok: false,
          done: false,
          durationMs: Date.now() - goalStarted,
          attempts: outcome.attempts,
          screenshot: evidence.rel,
          error: outcome.error,
          usage: outcome.usage,
          costUsd: outcome.costUsd,
        });
        findings.push({
          kind: 'vlm_error',
          severity: 'medium',
          description: `VLM 第 ${goalIndex} 次决策失败（${outcome.attempts} 次尝试）：${outcome.error ?? '未知错误'}`,
          stepIndex: steps.length + 1,
          screenshot: evidence.rel,
        });
        refreshSummary();
        break;
      }

      const decision = outcome.decision;
      if (decision.done) {
        done = true;
        stopReason = 'done';
        decisions.push({
          index: goalIndex,
          thought: decision.thought,
          from: goalFrom,
          route: null,
          hops: 0,
          ok: true,
          done: true,
          durationMs: Date.now() - goalStarted,
          attempts: outcome.attempts,
          screenshot: evidence.rel,
          usage: outcome.usage,
          costUsd: outcome.costUsd,
        });
        refreshSummary();
        break;
      }

      const target = decision.targetNode!;
      const route = shortestPath(mesh, currentNodeId, target);
      if (!route) {
        errors += 1;
        stopReason = 'error';
        const unreachable = `导航网格无法从 ${currentNodeId} 到达 ${target}`;
        decisions.push({
          index: goalIndex,
          thought: decision.thought,
          target,
          from: goalFrom,
          route: null,
          hops: 0,
          ok: false,
          done: false,
          durationMs: Date.now() - goalStarted,
          attempts: outcome.attempts,
          screenshot: evidence.rel,
          error: unreachable,
          usage: outcome.usage,
          costUsd: outcome.costUsd,
        });
        findings.push({
          kind: 'goal_unreachable',
          severity: 'medium',
          description: `VLM 目标 ${target} 与当前节点 ${currentNodeId} 不连通；导航网格拒绝穿越，已停止该目标`,
          stepIndex: steps.length + 1,
          node: target,
          screenshot: evidence.rel,
        });
        refreshSummary();
        break;
      }

      const pending: TraversalVlmDecision = {
        index: goalIndex,
        thought: decision.thought,
        target,
        from: goalFrom,
        route,
        hops: route.length - 1,
        ok: false,
        done: false,
        durationMs: Date.now() - goalStarted,
        attempts: outcome.attempts,
        screenshot: evidence.rel,
        error: '目标行走未完成，详见 findings',
        usage: outcome.usage,
        costUsd: outcome.costUsd,
      };
      decisions.push(pending);
      refreshSummary();
      const walked = await walkHops(route);
      if (!walked.ok) {
        errors += 1;
        stopReason = 'error';
        pending.error = walked.result.reason ?? '目标行走失败';
        refreshSummary();
        walked.result.vlm = vlmSummary;
        await persist(walked.result);
        return walked.result;
      }
      pending.ok = true;
      pending.error = undefined;
      pending.durationMs = Date.now() - goalStarted;
      refreshSummary();
    }

    refreshSummary();
    const goalCount = decisions.filter((decision) => !decision.done).length;
    const stopText = stopReason === 'done'
      ? '；模型判断探索完成'
      : stopReason === 'max_goals'
        ? '；达到目标上限'
        : stopReason === 'step_limit'
          ? '；达到步数上限'
          : '；决策中断';
    const status = stopReason === 'error' ? 'failed' : 'completed';
    const result: TraversalResult = {
      dimension: '3d',
      mode: 'vlm',
      status,
      steps,
      visited: visited.size,
      coverage: coverageOf(visited, mesh),
      navmesh: { nodes: mesh.nodes.size, edges: mesh.edges.length },
      findings,
      summary: `3D VLM 目标驱动游历：${goalCount} 个目标 / ${calls} 次模型调用，走 ${steps.length} 步，访问 ${visited.size} 个导航节点（覆盖 ${(coverageOf(visited, mesh) * 100).toFixed(1)}%）${stopText}`,
      ...(status === 'failed'
        ? { reason: findings[findings.length - 1]?.description ?? 'VLM 游历中断' }
        : {}),
      vlm: vlmSummary,
    };
    await persist(result);
    return result;
  }

  const rng = mulberry32(hashString(`${input.sceneName}:navmesh`));
  let stepIndex = 0;
  while (stepIndex < input.steps) {
    const neighbors = mesh.adjacency.get(currentNodeId) ?? [];
    if (neighbors.length === 0) break;
    const fresh = neighbors.filter((id) => !visited.has(id));
    const pool = fresh.length > 0 ? fresh : neighbors;
    const nextId = pool[Math.floor(rng() * pool.length)]!;
    stepIndex += 1;
    const outcome = await moveHop(currentNodeId, nextId, stepIndex);
    if (!outcome.ok) {
      return fail(outcome.finding, outcome.finding.description);
    }
    currentNodeId = nextId;
    current = outcome.position;
    visited.add(nextId);
  }
  const deadEnd = stepIndex < input.steps;
  const result: TraversalResult = {
    dimension: '3d',
    mode: 'random',
    status: 'completed',
    steps,
    visited: visited.size,
    coverage: coverageOf(visited, mesh),
    navmesh: { nodes: mesh.nodes.size, edges: mesh.edges.length },
    findings,
    summary: `3D 导航网格随机游历 ${steps.length} 步：访问 ${visited.size} 个导航节点（覆盖 ${(coverageOf(visited, mesh) * 100).toFixed(1)}%）${deadEnd ? '；无相邻节点，提前结束' : ''}`,
  };
  await persist(result);
  return result;
}
