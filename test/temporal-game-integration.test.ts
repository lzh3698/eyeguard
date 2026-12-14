import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { PNG } from 'pngjs';

import type { Page } from 'playwright';
import type { EngineConfig, GameConfig, ScriptedExpectationConfig } from '../src/types.js';
import { decodeFrame } from '../src/temporal/frame-decode.js';
import { captureTimeline, type TimelineRecord } from '../src/temporal/timeline.js';
import { compareReplayRuns, type ReplayRunOutput } from '../src/temporal/replay.js';
import { captureScreencast } from '../src/temporal/screencast.js';
import { evaluateScriptedExpectations } from '../src/temporal/scripted.js';
import { runGridTraversal } from '../src/game/traverse.js';
import { runNavmeshTraversal } from '../src/game/navmesh.js';

function makePng(
  width: number,
  height: number,
  pixel: (x: number, y: number) => [number, number, number],
): string {
  const png = new PNG({ width, height });
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const index = (y * width + x) * 4;
      const [r, g, b] = pixel(x, y);
      png.data[index] = r;
      png.data[index + 1] = g;
      png.data[index + 2] = b;
      png.data[index + 3] = 255;
    }
  }
  return PNG.sync.write(png).toString('base64');
}

async function withTempDir(run: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'eyeguard-temporal-game-'));
  try {
    await run(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test('T-D-212b-01 decodeFrame 按块输出亮度/色度/子块极值并支持区域裁剪', () => {
  const half = makePng(4, 4, (x) => (x < 2 ? [255, 0, 0] : [0, 255, 0]));
  const full = decodeFrame({
    data: half,
    t: 12,
    cols: 2,
    rows: 1,
    region: { x: 0, y: 0, w: 1, h: 1 },
    channels: 'luma_chroma',
    subBlocks: 2,
  });
  assert.equal(full.t, 12);
  assert.deepEqual(full.blocks, [76.25, 149.69]);
  assert.deepEqual(full.chroma?.cb, [84.97, 43.53]);
  assert.deepEqual(full.chroma?.cr, [255.5, 21.23]);
  assert.deepEqual(full.sub?.min, [76.25, 149.69]);
  assert.deepEqual(full.sub?.max, [76.25, 149.69]);

  const cropped = decodeFrame({
    data: half,
    t: 0,
    cols: 1,
    rows: 1,
    region: { x: 0.5, y: 0, w: 0.5, h: 1 },
  });
  assert.deepEqual(cropped.blocks, [149.69]);

  assert.throws(
    () => decodeFrame({ data: 'not-a-png', t: 0, cols: 1, rows: 1, region: { x: 0, y: 0, w: 1, h: 1 } }),
    /read requests|PNG|png|invalid|Invalid/,
  );
});

function replayRun(index: number, records: TimelineRecord[], error?: string): ReplayRunOutput {
  return {
    index,
    url: 'http://example.test',
    startedAt: 0,
    finishedAt: 1,
    frames: records.length,
    records,
    ...(error ? { error } : {}),
  };
}

test('T-D-212b-02 compareReplayRuns 覆盖基准失败/帧数不一致/块数不一致/阈值与异常上限', () => {
  const noBaseline = compareReplayRuns({
    runs: [replayRun(1, [], '页面崩溃')],
    cols: 2,
    rows: 1,
    blockTolerance: 2,
    mismatchRatio: 0.25,
  });
  assert.equal(noBaseline.comparisons.length, 0);
  assert.deepEqual(noBaseline.errors, ['第 1 次重放失败：页面崩溃']);

  const runError = compareReplayRuns({
    runs: [replayRun(1, [{ t: 0, blocks: [10, 10] }]), replayRun(2, [], '重放失败')],
    cols: 2,
    rows: 1,
    blockTolerance: 2,
    mismatchRatio: 0.25,
  });
  assert.deepEqual(runError.errors, ['第 2 次重放失败：重放失败']);

  const basic = compareReplayRuns({
    runs: [
      replayRun(1, [{ t: 0, blocks: [10, 10] }, { t: 1, blocks: [10, 10] }]),
      replayRun(2, [{ t: 0, blocks: [11, 10] }, { t: 1, blocks: [40, 10] }]),
    ],
    cols: 2,
    rows: 1,
    blockTolerance: 2,
    mismatchRatio: 0.25,
  });
  assert.equal(basic.comparisons.length, 1);
  assert.equal(basic.comparisons[0]!.mismatchedFrames, 1);
  assert.equal(basic.comparisons[0]!.maxRatio, 0.5);
  assert.equal(basic.anomalies.length, 1);
  assert.equal(basic.anomalies[0]!.kind, 'replay_mismatch');
  assert.equal(basic.anomalies[0]!.severity, 'high');
  assert.deepEqual(basic.anomalies[0]!.region, { col: 0, row: 0 });

  const blockCount = compareReplayRuns({
    runs: [replayRun(1, [{ t: 0, blocks: [10, 10] }]), replayRun(2, [{ t: 0, blocks: [10] }])],
    cols: 2,
    rows: 1,
    blockTolerance: 0,
    mismatchRatio: 0.1,
  });
  assert.deepEqual(blockCount.errors, ['第 1 帧采样块数与网格不一致']);

  const cappedRuns = [replayRun(1, [{ t: 0, blocks: [0, 0] }])];
  for (let run = 2; run <= 12; run += 1) {
    cappedRuns.push(replayRun(run, [{ t: 0, blocks: [100, 100] }]));
  }
  const capped = compareReplayRuns({
    runs: cappedRuns,
    cols: 2,
    rows: 1,
    blockTolerance: 0,
    mismatchRatio: 0.1,
  });
  assert.equal(capped.anomalies.length, 8);
  assert.equal(capped.comparisons.length, 11);
});

function fakeTimelinePage(
  behaviour: { done: boolean; records?: TimelineRecord[]; error?: string | null; runError?: string },
): Page {
  return {
    evaluate: async (fn: unknown) => {
      if (typeof fn === 'string') return undefined;
      const source = String(fn);
      if (source.includes('__eyeguardTimeline.done')) return behaviour.done;
      if (source.includes('__eyeguardTimeline.snapshot')) {
        return { records: behaviour.records ?? [], error: behaviour.error ?? null, finished: behaviour.done };
      }
      if (source.includes('__eyeguardTimeline.run')) {
        if (behaviour.runError) throw new Error(behaviour.runError);
        return undefined;
      }
      return undefined;
    },
  } as unknown as Page;
}

const timelineInput = {
  mode: 'step' as const,
  fps: 120,
  durationMs: 1000,
  cols: 2,
  rows: 1,
  region: { x: 0, y: 0, w: 1, h: 1 },
  selector: '#game',
};

test('T-D-212b-03 captureTimeline 完成/错误/超时三条收尾路径可注入', async () => {
  const records: TimelineRecord[] = [{ t: 0, blocks: [10, 20] }];
  const ok = await captureTimeline({
    page: fakeTimelinePage({ done: true, records }),
    ...timelineInput,
    deadlineMs: 50,
    pollIntervalMs: 5,
  });
  assert.deepEqual(ok.records, records);
  assert.equal(ok.error, undefined);

  const withError = await captureTimeline({
    page: fakeTimelinePage({ done: true, records: [], error: '采样失败' }),
    ...timelineInput,
    deadlineMs: 50,
    pollIntervalMs: 5,
  });
  assert.equal(withError.error, '采样失败');

  const timeout = await captureTimeline({
    page: fakeTimelinePage({ done: false }),
    ...timelineInput,
    deadlineMs: 30,
    pollIntervalMs: 5,
  });
  assert.deepEqual(timeout.records, []);
  assert.match(timeout.error ?? '', /未完成/);

  await assert.rejects(
    () => captureTimeline({
      page: fakeTimelinePage({ done: true, runError: '没有 canvas' }),
      ...timelineInput,
      deadlineMs: 30,
      pollIntervalMs: 5,
    }),
    /没有 canvas/,
  );
});

class FakeCdpSession extends EventEmitter {
  sent: Array<{ method: string; params?: Record<string, unknown> }> = [];
  frames: Array<{ data: string; sessionId: number; metadata?: { timestamp?: number } }> = [];
  failFrames = false;

  async send(method: string, params?: Record<string, unknown>): Promise<Record<string, unknown>> {
    this.sent.push({ method, ...(params ? { params } : {}) });
    if (method === 'Page.startScreencast') {
      for (const frame of this.frames) this.emit('Page.screencastFrame', frame);
    }
    if (method === 'Page.screencastFrameAck' && this.failFrames) {
      throw new Error('ack 失败');
    }
    return { identifier: 'script-1' };
  }

  async detach(): Promise<void> {}
}

function fakeScreencastPage(session: FakeCdpSession, viewport: { width: number; height: number } | null): Page {
  return {
    context: () => ({ newCDPSession: async () => session }),
    viewportSize: () => viewport,
  } as unknown as Page;
}

test('T-D-212b-04 captureScreencast 解码多帧、归一化时间并传递宽度上限', async () => {
  const session = new FakeCdpSession();
  session.frames = [
    { data: makePng(2, 2, () => [255, 0, 0]), sessionId: 1, metadata: { timestamp: 1000 } },
    { data: makePng(2, 2, () => [0, 255, 0]), sessionId: 2, metadata: { timestamp: 1100 } },
  ];
  const output = await captureScreencast({
    page: fakeScreencastPage(session, { width: 1920, height: 1080 }),
    durationMs: 150,
    cols: 1,
    rows: 1,
    region: { x: 0, y: 0, w: 1, h: 1 },
    maxWidth: 960,
  });
  assert.equal(output.error, undefined);
  assert.equal(output.records.length, 2);
  assert.deepEqual(output.records.map((record) => record.t), [0, 100000]);
  assert.deepEqual(output.records.map((record) => record.blocks[0]), [76.25, 149.69]);
  const start = session.sent.find((item) => item.method === 'Page.startScreencast');
  assert.deepEqual(start?.params, { format: 'png', everyNthFrame: 1, maxWidth: 960, maxHeight: 540 });
  const acks = session.sent.filter((item) => item.method === 'Page.screencastFrameAck');
  assert.deepEqual(acks.map((item) => item.params), [{ sessionId: 1 }, { sessionId: 2 }]);
  assert.ok(session.sent.some((item) => item.method === 'Page.stopScreencast'));
});

test('T-D-212b-05 captureScreencast 零帧与坏帧明确失败闭合', async () => {
  const empty = await captureScreencast({
    page: fakeScreencastPage(new FakeCdpSession(), null),
    durationMs: 30,
    cols: 1,
    rows: 1,
    region: { x: 0, y: 0, w: 1, h: 1 },
  });
  assert.deepEqual(empty.records, []);
  assert.match(empty.error ?? '', /未收到任何帧/);

  const session = new FakeCdpSession();
  session.frames = [{ data: 'not-a-png', sessionId: 3 }];
  const bad = await captureScreencast({
    page: fakeScreencastPage(session, { width: 800, height: 600 }),
    durationMs: 80,
    cols: 1,
    rows: 1,
    region: { x: 0, y: 0, w: 1, h: 1 },
  });
  assert.deepEqual(bad.records, []);
  assert.match(bad.error ?? '', /帧解码失败/);
});

type ProbeController = {
  snapshot: () => Record<string, unknown>;
  press?: (key: string) => Promise<void> | void;
  down?: (key: string) => Promise<void> | void;
  up?: (key: string) => Promise<void> | void;
  failAfter?: number;
};

function fakeProbePage(controller: ProbeController): Page {
  let evaluations = 0;
  return {
    isClosed: () => false,
    evaluate: async () => {
      evaluations += 1;
      if (controller.failAfter !== undefined && evaluations > controller.failAfter) {
        throw new Error('探针读取失败');
      }
      return { ok: true, data: controller.snapshot() };
    },
    keyboard: {
      press: async (key: string) => { await controller.press?.(key); },
      down: async (key: string) => { await controller.down?.(key); },
      up: async (key: string) => { await controller.up?.(key); },
    },
    screenshot: async () => Buffer.alloc(0),
  } as unknown as Page;
}

const engine = {
  kind: 'custom',
  probeExpr: 'window.__probe()',
  probeTimeoutMs: 300,
} as unknown as EngineConfig;

function game2d(paths: Array<{ name: string; waypoints: number[][] }> = []): GameConfig {
  return {
    traversal: {
      keys: { up: 'w', down: 's', left: 'a', right: 'd' },
      stepTimeoutMs: 150,
      scriptPaths: paths,
    },
  } as unknown as GameConfig;
}

function traverseInput(
  dir: string,
  page: Page,
  game: GameConfig,
  mode: 'path' | 'random',
  overrides: Record<string, unknown> = {},
): Parameters<typeof runGridTraversal>[0] {
  return {
    page,
    engine,
    game,
    mode,
    steps: 10,
    pathName: mode === 'path' ? 'main' : undefined,
    screenshots: false,
    sceneName: 'demo',
    sceneDir: path.join(dir, 'scene'),
    runDir: dir,
    fullPage: false,
    artifactAbs: path.join(dir, 'traverse.json'),
    ...overrides,
  };
}

test('T-D-212b-06 runGridTraversal 脚本路径走通并落盘产物', async () => {
  await withTempDir(async (dir) => {
    let col = 0;
    const page = fakeProbePage({
      snapshot: () => ({
        tiles: { walkable: [[true, true, true]] },
        player: { col, row: 0 },
      }),
      press: (key) => {
        if (key === 'd') col += 1;
        if (key === 'a') col -= 1;
      },
    });
    const result = await runGridTraversal(traverseInput(
      dir,
      page,
      game2d([{ name: 'main', waypoints: [[1, 0], [2, 0]] }]),
      'path',
    ));
    assert.equal(result.status, 'completed');
    assert.equal(result.steps.length, 2);
    assert.equal(result.visited, 3);
    assert.equal(result.coverage, 1);
    const artifact = JSON.parse(await readFile(path.join(dir, 'traverse.json'), 'utf8')) as Record<string, unknown>;
    assert.equal(artifact.schema_version, 'eyeguard.traverse/2');
    assert.equal(artifact.status, 'completed');
  });
});

test('T-D-212b-07 runGridTraversal 覆盖出界/穿墙/卡住/探针异常/合法航点校验', async () => {
  await withTempDir(async (dir) => {
    let col = 0;
    const outPage = fakeProbePage({
      snapshot: () => ({ tiles: { walkable: [[true, true]] }, player: { col, row: 0 } }),
      press: (key) => { if (key === 'd') col = 5; },
    });
    const out = await runGridTraversal(traverseInput(
      dir,
      outPage,
      game2d([{ name: 'main', waypoints: [[1, 0]] }]),
      'path',
    ));
    assert.equal(out.status, 'failed');
    assert.equal(out.findings[0]?.kind, 'out_of_map');

    col = 0;
    let wallCol = 0;
    const wall = await runGridTraversal(traverseInput(
      dir,
      fakeProbePage({
        snapshot: () => ({ tiles: { walkable: [[true, true, false]] }, player: { col: wallCol, row: 0 } }),
        press: (key) => { if (key === 'd') wallCol = 2; },
      }),
      game2d([{ name: 'main', waypoints: [[1, 0]] }]),
      'path',
    ));
    assert.equal(wall.status, 'failed');
    assert.equal(wall.findings[0]?.kind, 'inside_wall');

    const startWall = await runGridTraversal(traverseInput(
      dir,
      fakeProbePage({ snapshot: () => ({ tiles: { walkable: [[false]] }, player: { col: 0, row: 0 } }) }),
      game2d(),
      'random',
    ));
    assert.equal(startWall.status, 'failed');
    assert.equal(startWall.findings[0]?.kind, 'inside_wall');

    const blockedWaypoint = await runGridTraversal(traverseInput(
      dir,
      fakeProbePage({ snapshot: () => ({ tiles: { walkable: [[true, false]] }, player: { col: 0, row: 0 } }) }),
      game2d([{ name: 'main', waypoints: [[1, 0]] }]),
      'path',
    ));
    assert.equal(blockedWaypoint.findings[0]?.kind, 'waypoint_blocked');

    const probeError = await runGridTraversal(traverseInput(
      dir,
      fakeProbePage({
        snapshot: () => ({ tiles: { walkable: [[true, true]] }, player: { col: 0, row: 0 } }),
        failAfter: 1,
      }),
      game2d([{ name: 'main', waypoints: [[1, 0]] }]),
      'path',
      { steps: 5 },
    ));
    assert.equal(probeError.status, 'failed');
    assert.equal(probeError.findings[0]?.kind, 'probe_error');

    await assert.rejects(
      () => runGridTraversal(traverseInput(
        dir,
        fakeProbePage({ snapshot: () => ({ tiles: { walkable: [[true]] }, player: { col: 0, row: 0 } }) }),
        game2d(),
        'path',
        { pathName: 'missing' },
      )),
      /找不到脚本路径/,
    );
  });
});

function navmeshGame(): GameConfig {
  return {
    traversal: {
      keys: { up: 'w', down: 's', left: 'a', right: 'd' },
      stepTimeoutMs: 1500,
      scriptPaths: [{ name: 'main', nodes: ['A', 'B', 'C'] }],
      navmesh: { corridorWidth: 2, arriveRadius: 0.25, fallThreshold: 1 },
    },
  } as unknown as GameConfig;
}

function navmeshSnapshot(x: number, z: number, y = 0): Record<string, unknown> {
  return {
    navmesh: {
      nodes: [
        { id: 'A', x: 0, z: 0 },
        { id: 'B', x: 1, z: 0 },
        { id: 'C', x: 2, z: 0 },
      ],
      edges: [['A', 'B'], ['B', 'C']],
      floor_y: 0,
    },
    player: { x, y, z },
  };
}

function fakeNavmeshPage(controller: {
  position: () => { x: number; y: number; z: number };
  down: (key: string) => void;
  up?: (key: string) => void;
  failAfter?: number;
}): Page {
  let evaluations = 0;
  return {
    isClosed: () => false,
    evaluate: async () => {
      evaluations += 1;
      if (controller.failAfter !== undefined && evaluations > controller.failAfter) {
        throw new Error('探针读取失败');
      }
      const pos = controller.position();
      return { ok: true, data: navmeshSnapshot(pos.x, pos.z, pos.y) };
    },
    keyboard: {
      down: async (key: string) => { controller.down(key); },
      up: async (key: string) => { controller.up?.(key); },
      press: async () => undefined,
    },
    screenshot: async () => Buffer.alloc(0),
  } as unknown as Page;
}

function navmeshInput(
  dir: string,
  page: Page,
  mode: 'path' | 'random',
  overrides: Record<string, unknown> = {},
): Parameters<typeof runNavmeshTraversal>[0] {
  return {
    page,
    engine,
    game: navmeshGame(),
    mode,
    steps: 10,
    pathName: mode === 'path' ? 'main' : undefined,
    screenshots: false,
    sceneName: 'demo3d',
    sceneDir: path.join(dir, 'scene'),
    runDir: dir,
    fullPage: false,
    artifactAbs: path.join(dir, 'navmesh.json'),
    ...overrides,
  };
}

test('T-D-212b-08 runNavmeshTraversal 路径走通并落盘导航网格产物', async () => {
  await withTempDir(async (dir) => {
    const pos = { x: 0, y: 0, z: 0 };
    const result = await runNavmeshTraversal(navmeshInput(
      dir,
      fakeNavmeshPage({
        position: () => pos,
        down: (key) => {
          if (key === 'd') pos.x += 1;
          if (key === 'a') pos.x -= 1;
          if (key === 'w') pos.z -= 1;
          if (key === 's') pos.z += 1;
        },
      }),
      'path',
    ));
    assert.equal(result.status, 'completed');
    assert.equal(result.steps.length, 2);
    assert.equal(result.visited, 3);
    assert.equal(result.coverage, 1);
    const artifact = JSON.parse(await readFile(path.join(dir, 'navmesh.json'), 'utf8')) as Record<string, unknown>;
    assert.equal(artifact.schema_version, 'eyeguard.traverse/2');
    assert.equal(artifact.dimension, '3d');
  });
});

test('T-D-212b-09 runNavmeshTraversal 覆盖坠落/探针异常/节点不存在/无边/超步数', async () => {
  await withTempDir(async (dir) => {
    const fell = await runNavmeshTraversal(navmeshInput(
      dir,
      fakeNavmeshPage({ position: () => ({ x: 0, y: -5, z: 0 }), down: () => undefined }),
      'path',
    ));
    assert.equal(fell.status, 'failed');
    assert.equal(fell.findings[0]?.kind, 'fell_out');

    const probeError = await runNavmeshTraversal(navmeshInput(
      dir,
      fakeNavmeshPage({ position: () => ({ x: 0, y: 0, z: 0 }), down: () => undefined, failAfter: 1 }),
      'path',
    ));
    assert.equal(probeError.status, 'failed');
    assert.equal(probeError.findings[0]?.kind, 'probe_error');

    const missingNode = navmeshGame();
    (missingNode.traversal.scriptPaths[0] as { nodes: string[] }).nodes = ['A', 'Z'];
    const missing = await runNavmeshTraversal(navmeshInput(
      dir,
      fakeNavmeshPage({ position: () => ({ x: 0, y: 0, z: 0 }), down: () => undefined }),
      'path',
      { game: missingNode },
    ));
    assert.equal(missing.findings[0]?.kind, 'waypoint_blocked');

    const extraNode = navmeshGame();
    (extraNode.traversal.scriptPaths[0] as { nodes: string[] }).nodes = ['A', 'C'];
    const noEdge = await runNavmeshTraversal(navmeshInput(
      dir,
      fakeNavmeshPage({ position: () => ({ x: 0, y: 0, z: 0 }), down: () => undefined }),
      'path',
      { game: extraNode },
    ));
    assert.equal(noEdge.findings[0]?.kind, 'waypoint_blocked');

    const limitedPos = { x: 0, y: 0, z: 0 };
    const limited = await runNavmeshTraversal(navmeshInput(
      dir,
      fakeNavmeshPage({
        position: () => limitedPos,
        down: (key) => { if (key === 'd') limitedPos.x += 1; },
      }),
      'path',
      { steps: 1 },
    ));
    assert.equal(limited.status, 'failed');
    assert.match(limited.reason ?? '', /超过上限/);

    await assert.rejects(
      () => runNavmeshTraversal(navmeshInput(
        dir,
        fakeNavmeshPage({ position: () => ({ x: 0, y: 0, z: 0 }), down: () => undefined }),
        'path',
        { pathName: 'missing' },
      )),
      /找不到脚本路径/,
    );
  });
});

function blockRecords(cols: number, frames: number, fn: (frame: number) => number[]): TimelineRecord[] {
  return Array.from({ length: frames }, (_, index) => ({ t: index, blocks: fn(index) }));
}

const scriptedInput = {
  cols: 2,
  rows: 1,
  frames: 40,
  expectations: [] as ScriptedExpectationConfig[],
  probes: [],
};

test('T-D-212b-10 evaluateScriptedExpectations 覆盖命中/缺失/多余/越界/探针与采样失败', () => {
  const records = blockRecords(2, 40, (frame) => (frame >= 19 && frame <= 24 ? [80, 50] : [50, 50]));
  const hit = evaluateScriptedExpectations({
    ...scriptedInput,
    records,
    expectations: [
      { kind: 'block_change', col: 0, row: 0, from: 20, to: 25, delta: 20 },
      { kind: 'probe', at: 20, path: 'player.hp', equals: 10, tolerance: 1 },
    ],
    probes: [{ frame: 20, data: { player: { hp: 10.5 } } }],
  });
  assert.deepEqual(hit.results.map((item) => item.status), ['pass', 'pass']);
  assert.equal(hit.anomalies.length, 0);
  assert.equal(hit.errors.length, 0);

  const missing = evaluateScriptedExpectations({
    ...scriptedInput,
    records: blockRecords(2, 40, () => [50, 50]),
    expectations: [{ kind: 'block_change', col: 0, row: 0, from: 20, to: 25, delta: 20 }],
  });
  assert.equal(missing.results[0]?.status, 'fail');
  assert.equal(missing.anomalies[0]?.kind, 'script_missing');

  const unexpected = evaluateScriptedExpectations({
    ...scriptedInput,
    records: blockRecords(2, 40, (frame) => (frame === 5 ? [90, 50] : [50, 50])),
    expectations: [{ kind: 'block_change', col: 0, row: 0, from: 20, to: 25, delta: 20 }],
  });
  assert.equal(unexpected.results[0]?.status, 'fail');
  assert.ok(unexpected.anomalies.some((item) => item.kind === 'script_unexpected'));

  const outOfGrid = evaluateScriptedExpectations({
    ...scriptedInput,
    records: blockRecords(2, 40, () => [50, 50]),
    expectations: [{ kind: 'block_change', col: 5, row: 0, from: 20, to: 25, delta: 20 }],
  });
  assert.equal(outOfGrid.results[0]?.status, 'error');
  assert.match(outOfGrid.errors[0] ?? '', /超出采样网格/);

  const badBlocks = evaluateScriptedExpectations({
    ...scriptedInput,
    records: blockRecords(2, 40, () => [50]),
    expectations: [{ kind: 'block_change', col: 0, row: 0, from: 20, to: 25, delta: 20 }],
  });
  assert.equal(badBlocks.results[0]?.status, 'error');

  const probeCases = evaluateScriptedExpectations({
    ...scriptedInput,
    records: blockRecords(2, 40, () => [50, 50]),
    expectations: [
      { kind: 'probe', at: 10, path: 'a.b', equals: 1, tolerance: 0 },
      { kind: 'probe', at: 11, path: 'a.b', equals: 1, tolerance: 0 },
      { kind: 'probe', at: 12, path: 'a.b', equals: 1, tolerance: 0 },
      { kind: 'probe', at: 13, path: 'a.b', equals: 5, tolerance: 0 },
    ],
    probes: [
      { frame: 10, error: '读取失败' },
      { frame: 11, data: {} },
      { frame: 12, data: { a: { b: 2 } } },
      { frame: 13, data: { a: { b: 5 } } },
    ],
  });
  assert.deepEqual(probeCases.results.map((item) => item.status), ['error', 'error', 'fail', 'pass']);

  const captureError = evaluateScriptedExpectations({
    ...scriptedInput,
    records,
    captureError: '页面崩溃',
    expectations: [
      { kind: 'block_change', col: 0, row: 0, from: 20, to: 25, delta: 20 },
      { kind: 'probe', at: 20, path: 'a.b', equals: 1, tolerance: 0 },
    ],
  });
  assert.deepEqual(captureError.results.map((item) => item.status), ['error', 'error']);
  assert.match(captureError.results[0]?.detail ?? '', /页面崩溃/);
});
