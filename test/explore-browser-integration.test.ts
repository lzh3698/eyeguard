import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import type { BrowserContext, Page } from 'playwright';
import type {
  Config,
  ExplorerAction,
  ExplorerElement,
  ExplorerFinding,
  VisionProviderConfig,
} from '../src/types.js';
import { runExplorer } from '../src/explore/loop.js';
import { buildBugs, type InternalFinding } from '../src/explore/repro.js';

interface UiState {
  key: string;
  url: string;
  title: string;
  text: string;
  elements: ExplorerElement[];
}

interface World {
  states: Record<string, UiState>;
  transitions: Record<string, string>;
  initialKey: string;
  gotoCalls: string[];
  gotoError?: string;
  gotoStates?: Record<string, string>;
  pressRules?: Record<string, { count: number; message: string; gotoCalls?: number[] }>;
}

type Handler = (...args: unknown[]) => void;

function uiState(
  key: string,
  text: string,
  elements: ExplorerElement[] = [],
  url = `http://example.test/${key}`,
): UiState {
  return { key, url, title: `页面 ${key}`, text, elements };
}

function button(selector: string, name: string): ExplorerElement {
  return { index: 1, tag: 'button', role: 'button', name, selector, disabled: false };
}

class FakePage {
  handlers = new Map<string, Set<Handler>>();
  currentKey: string;
  executedCount = 0;
  closed = false;

  constructor(private world: World) {
    this.currentKey = world.initialKey;
  }

  private state(): UiState {
    return this.world.states[this.currentKey]!;
  }

  setDefaultTimeout(): void {}

  async addInitScript(): Promise<void> {}

  async goto(url: string): Promise<void> {
    this.world.gotoCalls.push(url);
    if (this.world.gotoError) throw new Error(this.world.gotoError);
    this.currentKey = this.world.gotoStates?.[url] ?? this.world.initialKey;
    this.executedCount = 0;
  }

  url(): string {
    return this.state().url;
  }

  async waitForTimeout(): Promise<void> {}

  on(event: string, handler: Handler): void {
    const set = this.handlers.get(event) ?? new Set<Handler>();
    set.add(handler);
    this.handlers.set(event, set);
  }

  off(event: string, handler: Handler): void {
    this.handlers.get(event)?.delete(handler);
  }

  emit(event: string, payload: unknown): void {
    for (const handler of this.handlers.get(event) ?? []) handler(payload);
  }

  async evaluate(fn: unknown): Promise<unknown> {
    if (typeof fn === 'function') {
      const source = String(fn);
      if (source.includes('scrollWidth')) {
        return { scrollWidth: 1000, bodyWidth: 1000, innerWidth: 1000 };
      }
      const state = this.state();
      return {
        url: state.url,
        title: state.title,
        text: state.text,
        controls: `elements=${state.elements.length}`,
        nodeCount: state.elements.length + 10,
        elements: state.elements,
      };
    }
    return true;
  }

  async screenshot(): Promise<Buffer> {
    return Buffer.from(`png:${this.currentKey}`);
  }

  private async perform(selector: string): Promise<void> {
    this.executedCount += 1;
    const next = this.world.transitions[selector];
    if (next) this.currentKey = next;
    const key = selector.startsWith('key:') ? selector.slice(4) : selector;
    const rule = this.world.pressRules?.[key];
    if (rule && rule.count === this.executedCount
      && (!rule.gotoCalls || rule.gotoCalls.includes(this.world.gotoCalls.length))) {
      this.emit('console', {
        type: () => 'error',
        text: () => rule.message,
        location: () => ({ url: '', lineNumber: 0, columnNumber: 0 }),
      });
    }
  }

  locator(selector: string): {
    first: () => {
      focus: () => Promise<void>;
      boundingBox: () => Promise<{ x: number; y: number; width: number; height: number }>;
      click: () => Promise<void>;
      dblclick: () => Promise<void>;
      fill: () => Promise<void>;
    };
  } {
    return {
      first: () => ({
        focus: async () => undefined,
        boundingBox: async () => ({ x: 10, y: 20, width: 30, height: 40 }),
        click: async () => { await this.perform(selector); },
        dblclick: async () => { await this.perform(selector); },
        fill: async () => { await this.perform(selector); },
      }),
    };
  }

  mouse = {
    move: async (): Promise<void> => undefined,
    wheel: async (): Promise<void> => undefined,
  };

  keyboard = {
    press: async (key: string): Promise<void> => { await this.perform(`key:${key}`); },
    down: async (): Promise<void> => undefined,
    up: async (): Promise<void> => undefined,
  };

  isClosed(): boolean {
    return this.closed;
  }

  async close(): Promise<void> {
    this.closed = true;
    this.handlers.clear();
  }
}

class FakeContext {
  pagesList: FakePage[] = [];
  cookies: unknown[] = [];
  clearCookieCalls = 0;
  localStorageWrites: Array<Record<string, string>> = [];

  constructor(private world: World) {}

  pages(): FakePage[] {
    return this.pagesList;
  }

  async newPage(): Promise<FakePage> {
    const page = new FakePage(this.world);
    this.pagesList.push(page);
    return page;
  }

  async clearCookies(): Promise<void> {
    this.clearCookieCalls += 1;
    this.cookies = [];
  }

  async addCookies(items: unknown[]): Promise<void> {
    this.cookies.push(...items);
  }
}

const provider: VisionProviderConfig = {
  name: 'local',
  kind: 'openai-compatible',
  model: 'demo',
  baseUrl: 'http://127.0.0.1:1',
  timeoutMs: 1000,
  maxTokens: 100,
  temperature: 0,
};

function exploreConfig(dir: string, overrides: Record<string, unknown> = {}): Config {
  return {
    project: 'explore-integration',
    type: 'web',
    baseUrl: 'http://example.test/',
    configDir: dir,
    capture: {
      consoleErrors: true,
      networkFailures: true,
      ignoreNetworkPatterns: [],
      fullPage: false,
      stabilize: false,
      timeoutMs: 500,
    },
    record: {
      video: false,
      keyframes: 0,
      desktop: { intervalMs: 100, maxFrames: 1, maxDurationMs: 1000 },
    },
    gate: { coverage: { requiredScenes: [], requiredCheckTypes: [], requiredStates: [] } },
    explorer: {
      enabled: true,
      goal: '集成测试',
      provider,
      budget: { maxSteps: 3, maxMinutes: 5, maxTokens: 1000 },
      strategy: 'state-machine',
      allowCombinations: false,
      recordVideo: false,
      settleMs: 0,
      maxElements: 20,
      invariantChecks: [],
      verifyRepro: true,
      chaos: {
        enabled: false,
        budget: { maxSteps: 10, maxMinutes: 5, maxTokens: 100 },
        strategies: [],
        maxHypotheses: 0,
        allowOnProduction: false,
      },
      strategyMigration: { enabled: false, maxSources: 2, maxHints: 3 },
    },
    ...overrides,
  } as unknown as Config;
}

function stubChat(contents: string[]): () => void {
  const original = globalThis.fetch;
  let index = 0;
  globalThis.fetch = (async () => {
    const content = contents[Math.min(index, contents.length - 1)]!;
    index += 1;
    return new Response(JSON.stringify({
      choices: [{ message: { content } }],
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
    }), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  return () => {
    globalThis.fetch = original;
  };
}

async function withTempDir(run: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'eyeguard-explore-'));
  try {
    await run(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function explorationWorld(): World {
  return {
    states: {
      home: uiState('home', '首页内容', [button('#go', '下一步')]),
      detail: uiState('detail', '详情内容', [button('#back', '返回')]),
    },
    transitions: { '#go': 'detail', '#back': 'home' },
    initialKey: 'home',
    gotoCalls: [],
  };
}

function planner(...contents: string[]): string[] {
  return contents;
}

test('T-D-211b-01 runExplorer 打开 base_url 失败时失败闭合且保留产物', async () => {
  await withTempDir(async (dir) => {
    const world = explorationWorld();
    world.gotoError = '连接被拒绝';
    const context = new FakeContext(world);
    const restore = stubChat([]);
    try {
      const result = await runExplorer(
        exploreConfig(dir),
        context as unknown as BrowserContext,
        dir,
        { runId: 'run-goto-error' },
      );
      assert.equal(result.status, 'failed');
      assert.match(result.reason ?? '', /打开 base_url 失败：连接被拒绝/);
      assert.equal(result.steps.length, 0);
      assert.equal(result.states.length, 0);
      assert.equal(result.plannerCalls, 0);
      assert.deepEqual(world.gotoCalls, ['http://example.test/']);
      const graph = JSON.parse(await readFile(path.join(dir, 'explore', 'state-graph.json'), 'utf8')) as Record<string, unknown>;
      assert.equal(graph.status, 'failed');
      assert.deepEqual(graph.states, []);
    } finally {
      restore();
    }
  });
});

test('T-D-211b-02 runExplorer 状态图创建/回访、边记录与主动结束', async () => {
  await withTempDir(async (dir) => {
    const world = explorationWorld();
    const context = new FakeContext(world);
    const restore = stubChat(planner(
      JSON.stringify({ thought: '进入详情', state_label: '首页', action: { type: 'click', selector: '#go' }, findings: [] }),
      JSON.stringify({ thought: '返回首页', state_label: '详情', action: { type: 'click', selector: '#back' }, findings: [] }),
      JSON.stringify({ thought: '结束', state_label: '首页', action: { type: 'finish' }, findings: [] }),
    ));
    try {
      const result = await runExplorer(
        exploreConfig(dir),
        context as unknown as BrowserContext,
        dir,
        { runId: 'run-graph' },
      );
      assert.equal(result.status, 'explored');
      assert.equal(result.reason, '决策模型主动结束探索');
      assert.equal(result.states.length, 2, '回访已有指纹不应重复建状态');
      assert.equal(result.edges.length, 2);
      assert.deepEqual(result.edges.map((edge) => `${edge.from}->${edge.to}`), ['S1->S2', 'S2->S1']);
      assert.deepEqual(result.steps.map((step) => step.actionJson.kind), ['click', 'click', 'finish']);
      assert.equal(result.steps[0]!.newState, true);
      assert.equal(result.steps[1]!.newState, false);
      assert.equal(result.steps[1]!.change.newPage, false);
      assert.equal(result.states[0]!.visits, 3);
      assert.equal(result.states[1]!.visits, 1);
      assert.equal(result.chaos, undefined, '未开启混沌且不组合时不应运行混沌');
      assert.equal(result.coverage.passed, true);
      assert.equal(result.verdict, 'pass');

      const graph = JSON.parse(await readFile(path.join(dir, 'explore', 'state-graph.json'), 'utf8')) as Record<string, unknown>;
      assert.equal((graph.states as unknown[]).length, 2);
      assert.equal((graph.edges as unknown[]).length, 2);
      const traces = JSON.parse(await readFile(path.join(dir, 'explore', 'action-traces.json'), 'utf8')) as Record<string, unknown>;
      assert.equal((traces.steps as unknown[]).length, 3);
      const profile = JSON.parse(
        await readFile(path.join(dir, '.eyeguard', 'strategies', 'explore-integration.json'), 'utf8'),
      ) as Record<string, unknown>;
      assert.equal(profile.schema, 'eyeguard.strategy-profile/1');
    } finally {
      restore();
    }
  });
});

test('T-D-211b-03 runExplorer 无可交互元素时直接结束并跳过决策模型', async () => {
  await withTempDir(async (dir) => {
    const world: World = {
      states: { empty: uiState('empty', '空白页', []) },
      transitions: {},
      initialKey: 'empty',
      gotoCalls: [],
    };
    const context = new FakeContext(world);
    const restore = stubChat([]);
    try {
      const result = await runExplorer(
        exploreConfig(dir),
        context as unknown as BrowserContext,
        dir,
        { runId: 'run-empty' },
      );
      assert.equal(result.status, 'explored');
      assert.equal(result.steps.length, 1);
      assert.equal(result.steps[0]!.action, '结束探索（无可交互元素）');
      assert.equal(result.steps[0]!.actionJson.kind, 'finish');
      assert.equal(result.plannerCalls, 0);
      assert.equal(result.states.length, 1);
      assert.equal(result.reason, '决策模型主动结束探索');
    } finally {
      restore();
    }
  });
});

test('T-D-211b-04 runExplorer 步数/tokens 预算耗尽与决策失败均显式收尾', async () => {
  await withTempDir(async (dir) => {
    const click = JSON.stringify({ thought: '下一步', state_label: '首页', action: { type: 'click', selector: '#go' }, findings: [] });
    const stepWorld = explorationWorld();
    const stepRestore = stubChat([click, click]);
    try {
      const stepConfig = exploreConfig(dir);
      (stepConfig.explorer.budget as { maxSteps: number }).maxSteps = 1;
      const result = await runExplorer(
        stepConfig,
        new FakeContext(stepWorld) as unknown as BrowserContext,
        dir,
        { runId: 'run-step-budget' },
      );
      assert.equal(result.status, 'budget_exhausted');
      assert.match(result.reason ?? '', /达到 1 步上限/);
      assert.equal(result.steps.length, 1);
    } finally {
      stepRestore();
    }

    const tokenWorld = explorationWorld();
    const tokenRestore = stubChat([click, click]);
    try {
      const config = exploreConfig(dir);
      (config.explorer.budget as { maxSteps: number; maxTokens: number }).maxSteps = 5;
      (config.explorer.budget as { maxSteps: number; maxTokens: number }).maxTokens = 1;
      const result = await runExplorer(
        config,
        new FakeContext(tokenWorld) as unknown as BrowserContext,
        dir,
        { runId: 'run-token-budget' },
      );
      assert.equal(result.status, 'budget_exhausted');
      assert.match(result.reason ?? '', /达到 1 tokens 上限/);
      assert.equal(result.usage.tokens, 2);
    } finally {
      tokenRestore();
    }

    const badWorld = explorationWorld();
    const badRestore = stubChat(['not json', 'not json', 'not json']);
    try {
      const result = await runExplorer(
        exploreConfig(dir),
        new FakeContext(badWorld) as unknown as BrowserContext,
        dir,
        { runId: 'run-planner-error' },
      );
      assert.equal(result.status, 'failed');
      assert.match(result.reason ?? '', /决策模型失败：/);
      assert.equal(result.plannerCalls, 1);
      assert.equal(result.plannerErrors, 1);
    } finally {
      badRestore();
    }
  });
});

test('T-D-211b-05 runExplorer 识别死按钮并在 buildBugs 中复现为 BUG 产物', async () => {
  await withTempDir(async (dir) => {
    const world: World = {
      states: { home: uiState('home', '首页', [button('#dead', '立即领取')]) },
      transitions: {},
      initialKey: 'home',
      gotoCalls: [],
    };
    const restore = stubChat(planner(
      JSON.stringify({ thought: '点击领取', state_label: '首页', action: { type: 'click', selector: '#dead' }, findings: [] }),
      JSON.stringify({ thought: '结束', state_label: '首页', action: { type: 'finish' }, findings: [] }),
    ));
    try {
      const result = await runExplorer(
        exploreConfig(dir),
        new FakeContext(world) as unknown as BrowserContext,
        dir,
        { runId: 'run-dead-button' },
      );
      assert.equal(result.status, 'explored');
      assert.equal(result.findings.length, 1);
      assert.equal(result.findings[0]!.type, 'dead_button');
      assert.equal(result.findings[0]!.severity, 'medium');
      assert.equal(result.bugs.length, 1);
      assert.equal(result.bugs[0]!.verification, 'reproduced');
      assert.equal(result.bugs[0]!.reproducible, true);
      assert.equal(result.bugs[0]!.stability, 'stable');
      assert.equal(result.bugs[0]!.replayResults?.length, 3);
      assert.ok(result.bugs[0]!.replayResults?.every((item) => item.result === 'reproduced'));
      assert.deepEqual(result.bugs[0]!.minimizedSteps, ['点击 #dead']);
      assert.equal(result.verdict, 'needs_review', '自主发现必须进入人工复核，不得直接放行');
      assert.ok(result.bugs[0]!.evidence);
      assert.deepEqual(result.bugs[0]!.evidence!.trace, 'bugs/BUG-001/trace.json');
      const trace = JSON.parse(await readFile(path.join(dir, result.bugs[0]!.evidence!.trace), 'utf8')) as Record<string, unknown>;
      assert.equal(trace.schema_version, 'eyeguard.bug-trace/1');
      assert.equal((trace.attempts_log as unknown[]).length, result.bugs[0]!.attempts);

      const findings = JSON.parse(await readFile(path.join(dir, 'explore', 'findings.json'), 'utf8')) as unknown[];
      assert.equal(findings.length, 1);
      const bug = JSON.parse(await readFile(path.join(dir, 'bugs', 'BUG-001.json'), 'utf8')) as Record<string, unknown>;
      assert.equal(bug.verification, 'reproduced');
      assert.equal(bug.stability, 'stable');
      assert.deepEqual(bug.minimized_steps, ['点击 #dead']);
      assert.ok((bug.evidence as Record<string, unknown>).trace === 'bugs/BUG-001/trace.json');
      assert.ok(((bug.replay_runs as unknown[]).length) === 3);
    } finally {
      restore();
    }
  });
});

function findingsFor(keys: string[]): InternalFinding[] {
  return keys.map((key, index) => ({
    finding: {
      id: `F-${index + 1}`,
      source: 'deterministic',
      type: 'console_error',
      severity: 'high',
      description: `控制台错误 ${key}`,
      stateId: 'S1',
    } satisfies ExplorerFinding,
    trigger: { signal: 'console_error', actionDepth: 0, matchText: `err-${index + 1}` },
    sequence: [
      ...Array.from({ length: 19 }, () => ({ kind: 'click', selector: '#step' }) as ExplorerAction),
      { kind: 'press', key } as ExplorerAction,
    ],
    stateLabel: '首页',
  }));
}

test('T-D-211b-06 buildBugs 重放预算耗尽后显式标记 budget_exhausted', async () => {
  await withTempDir(async (dir) => {
    const world: World = {
      states: { home: uiState('home', '首页', [button('#go', '下一步')]) },
      transitions: {},
      initialKey: 'home',
      gotoCalls: [],
      pressRules: {
        F1: { count: 20, message: 'err-1' },
        F2: { count: 20, message: 'err-2' },
        F3: { count: 20, message: 'err-3' },
      },
    };
    const context = new FakeContext(world) as unknown as BrowserContext;
    const output = await buildBugs({
      config: exploreConfig(dir),
      context,
      runDir: dir,
      runId: 'run-replay-budget',
      steps: [],
      findings: findingsFor(['F1', 'F2', 'F3']),
    });
    assert.equal(output.bugs.length, 3);
    assert.equal(output.bugs[0]!.verification, 'reproduced');
    assert.equal(output.bugs[0]!.stability, 'stable');
    assert.equal(output.bugs[0]!.attempts, 23, '首次 1 + 稳定确认 2 + 20 个动作逐一删除，共 23 次');
    assert.equal(output.bugs[1]!.verification, 'reproduced');
    assert.equal(output.bugs[2]!.verification, 'budget_exhausted');
    assert.equal(output.bugs[2]!.attempts, 1, '预算耗尽仍记一次尝试，但不再打开页面');
    assert.equal(output.bugs[2]!.reproducible, false);
    assert.equal(output.bugs[2]!.stability, 'inconclusive');
    assert.ok(world.gotoCalls.length > 20);
    const bug = JSON.parse(await readFile(path.join(dir, 'bugs', 'BUG-003.json'), 'utf8')) as Record<string, unknown>;
    assert.equal(bug.verification, 'budget_exhausted');
    assert.equal(bug.stability, 'inconclusive');
  });
});

test('T-D-211b-07 buildBugs 多次重放结果不一致显式标记 unstable 并落盘证据包', async () => {
  await withTempDir(async (dir) => {
    const world: World = {
      states: { home: uiState('home', '首页', [button('#flaky', '偶发按钮')]) },
      transitions: {},
      initialKey: 'home',
      gotoCalls: [],
      pressRules: { F1: { count: 1, message: 'err-flaky', gotoCalls: [1, 2] } },
    };
    const output = await buildBugs({
      config: exploreConfig(dir),
      context: new FakeContext(world) as unknown as BrowserContext,
      runDir: dir,
      runId: 'run-unstable',
      steps: [],
      findings: [
        {
          finding: {
            id: 'F-1',
            source: 'deterministic',
            type: 'console_error',
            severity: 'high',
            description: '控制台错误 err-flaky',
            stateId: 'S1',
          } satisfies ExplorerFinding,
          trigger: { signal: 'console_error', actionDepth: 0, matchText: 'err-flaky' },
          sequence: [{ kind: 'press', key: 'F1' }],
          stateLabel: '首页',
        },
        {
          finding: {
            id: 'F-2',
            source: 'autonomous',
            type: 'visual_issue',
            severity: 'low',
            description: '视觉差异',
            stateId: 'S1',
          } satisfies ExplorerFinding,
          trigger: { signal: 'visual', actionDepth: 0 },
          stateLabel: '首页',
        },
      ],
    });
    assert.equal(output.bugs.length, 2);
    const bug = output.bugs[0]!;
    assert.equal(bug.verification, 'unstable');
    assert.equal(bug.reproducible, false);
    assert.equal(bug.stability, 'unstable');
    assert.equal(bug.attempts, 3);
    assert.equal(bug.minimizedSteps, undefined);
    assert.deepEqual(bug.replayResults?.map((item) => item.result), ['reproduced', 'reproduced', 'not_reproduced']);
    const evidence = bug.evidence!;
    assert.equal(evidence.trace, 'bugs/BUG-001/trace.json');
    assert.equal(evidence.console, 'bugs/BUG-001/console.json');
    assert.equal(evidence.network, 'bugs/BUG-001/network.json');
    assert.equal(evidence.runLog, 'bugs/BUG-001/run.log');
    assert.equal(evidence.screenshots.length, 3);
    const trace = JSON.parse(await readFile(path.join(dir, evidence.trace), 'utf8')) as Record<string, unknown>;
    assert.equal(trace.stability, 'unstable');
    assert.equal((trace.attempts_log as unknown[]).length, 3);
    const consoleJson = JSON.parse(await readFile(path.join(dir, evidence.console), 'utf8')) as { attempts: Array<{ console_errors: Array<{ text: string }> }> };
    assert.equal(consoleJson.attempts[0]?.console_errors[0]?.text, 'err-flaky');
    const networkJson = JSON.parse(await readFile(path.join(dir, evidence.network), 'utf8')) as Record<string, unknown>;
    assert.equal(networkJson.schema_version, 'eyeguard.bug-network/1');
    const runLog = await readFile(path.join(dir, evidence.runLog), 'utf8');
    assert.match(runLog, /verification=unstable/);
    for (const shot of evidence.screenshots) {
      assert.ok((await readFile(path.join(dir, shot))).length > 0);
    }
    const bugJson = JSON.parse(await readFile(path.join(dir, 'bugs', 'BUG-001.json'), 'utf8')) as Record<string, unknown>;
    assert.equal(bugJson.verification, 'unstable');
    assert.equal(bugJson.reproducible, false);
    assert.equal(bugJson.stability, 'unstable');
    assert.equal((bugJson.replay_runs as unknown[]).length, 3);
    assert.equal((bugJson.evidence as Record<string, unknown>).trace, 'bugs/BUG-001/trace.json');

    const visualBug = output.bugs[1]!;
    assert.equal(visualBug.verification, 'visual_only');
    assert.equal(visualBug.stability, 'unverified');
    assert.ok(visualBug.evidence);
    const visualTrace = JSON.parse(await readFile(path.join(dir, visualBug.evidence!.trace), 'utf8')) as Record<string, unknown>;
    assert.equal((visualTrace.attempts_log as unknown[]).length, 0);
    assert.match(await readFile(path.join(dir, visualBug.evidence!.runLog), 'utf8'), /verification=visual_only/);
  });
});

test('T-D-211b-08 runExplorer 确定性异常不稳定复现时降级需复核并保留证据', async () => {
  await withTempDir(async (dir) => {
    const world: World = {
      states: { home: uiState('home', '首页', [button('#flaky', '偶发按钮')]) },
      transitions: {},
      initialKey: 'home',
      gotoCalls: [],
      pressRules: { '#flaky': { count: 1, message: 'err-flaky', gotoCalls: [1, 2] } },
    };
    const restore = stubChat(planner(
      JSON.stringify({ thought: '点击偶发按钮', state_label: '首页', action: { type: 'click', selector: '#flaky' }, findings: [] }),
      JSON.stringify({ thought: '结束', state_label: '首页', action: { type: 'finish' }, findings: [] }),
    ));
    try {
      const result = await runExplorer(
        exploreConfig(dir),
        new FakeContext(world) as unknown as BrowserContext,
        dir,
        { runId: 'run-unstable-verdict' },
      );
      assert.equal(result.findings.length, 1);
      assert.equal(result.findings[0]!.source, 'deterministic');
      assert.equal(result.bugs.length, 1);
      assert.equal(result.bugs[0]!.verification, 'unstable');
      assert.equal(result.bugs[0]!.stability, 'unstable');
      assert.equal(result.verdict, 'needs_review', '不稳定复现不得冒充确定缺陷阻断');
      assert.ok(result.reasons.some((reason) => reason.includes('未稳定复现') && reason.includes('不稳定 1')));
      assert.ok(result.bugs[0]!.evidence?.trace);
      assert.ok((await readFile(path.join(dir, result.bugs[0]!.evidence!.trace))).length > 0);
    } finally {
      restore();
    }
  });
});

test('T-D-211b-09 buildBugs 连续重放均未复现显式标记 not_reproduced', async () => {
  await withTempDir(async (dir) => {
    const world: World = {
      states: { home: uiState('home', '首页', [button('#never', '瞬时按钮')]) },
      transitions: {},
      initialKey: 'home',
      gotoCalls: [],
      pressRules: { F1: { count: 1, message: 'err-never', gotoCalls: [] } },
    };
    const output = await buildBugs({
      config: exploreConfig(dir),
      context: new FakeContext(world) as unknown as BrowserContext,
      runDir: dir,
      runId: 'run-never',
      steps: [],
      findings: [{
        finding: {
          id: 'F-1',
          source: 'deterministic',
          type: 'console_error',
          severity: 'high',
          description: '控制台错误 err-never',
          stateId: 'S1',
        } satisfies ExplorerFinding,
        trigger: { signal: 'console_error', actionDepth: 0, matchText: 'err-never' },
        sequence: [{ kind: 'press', key: 'F1' }],
        stateLabel: '首页',
      }],
    });
    const bug = output.bugs[0]!;
    assert.equal(bug.verification, 'not_reproduced');
    assert.equal(bug.stability, 'not_reproduced');
    assert.equal(bug.reproducible, false);
    assert.equal(bug.attempts, 3);
    assert.deepEqual(bug.replayResults?.map((item) => item.result), ['not_reproduced', 'not_reproduced', 'not_reproduced']);
    assert.ok(bug.evidence);
  });
});

test('E-301 确定性爬取：无需模型、多步填表/点击并输出状态转移覆盖与不可达原因', async () => {
  await withTempDir(async (dir) => {
    const login = uiState('login', '登录页', [
      { index: 1, tag: 'input', role: 'textbox', name: '用户名', selector: '#user', disabled: false },
      { index: 2, tag: 'input', role: 'textbox', name: '密码', selector: '#pass', disabled: false },
      button('#submit', '登录'),
    ]);
    const dashboard = uiState('dashboard', '控制台', []);
    const world: World = {
      states: { login, dashboard },
      transitions: { '#user': 'login', '#pass': 'login', '#submit': 'dashboard' },
      initialKey: 'login',
      gotoCalls: [],
      gotoStates: {
        'http://example.test/': 'login',
        'http://example.test/dashboard': 'dashboard',
      },
    };
    const config = exploreConfig(dir);
    config.explorer.provider = undefined;
    config.explorer.budget = { maxSteps: 8, maxMinutes: 5, maxTokens: 1000 };
    config.explorer.stateful = {
      crawlMode: 'deterministic',
      fillValues: { '#user': 'alice', '#pass': 'secret' },
    };
    const context = new FakeContext(world);
    const result = await runExplorer(config, context as unknown as BrowserContext, dir, { runId: 'run-stateful-det' });
    assert.equal(result.status, 'explored');
    assert.equal(result.plannerCalls, 0);
    assert.equal(result.states.length, 2);
    assert.ok(result.edges.some((edge) => edge.action.includes('点击 #submit')));
    assert.ok(result.steps.some((step) => step.source === 'deterministic' && step.action.includes('填写 #user')));
    assert.equal(result.stateCoverage?.crawlMode, 'deterministic');
    assert.equal(result.stateCoverage?.modelSteps, 0);
    assert.equal(result.stateCoverage?.deterministicSteps, result.steps.length);
    assert.equal(result.stateCoverage?.statesReached, 2);
    assert.ok((result.stateCoverage?.transitionCoverage ?? 0) > 0);
    assert.equal(result.stateCoverage?.roleCoverage[0]?.role, 'default');
    assert.ok(result.stateCoverage?.boundary.includes('状态/转移覆盖率'));
    const artifact = JSON.parse(await readFile(path.join(dir, 'explore', 'state-coverage.json'), 'utf8')) as { schema: string };
    assert.equal(artifact.schema, 'eyguard.explore-coverage/1');
    const graph = JSON.parse(await readFile(path.join(dir, 'explore', 'state-graph.json'), 'utf8')) as { schema_version?: string; state_coverage?: { schema: string } };
    assert.equal(graph.schema_version, 'eyeguard.explore-graph/1');
    assert.equal(graph.state_coverage?.schema, 'eyguard.explore-coverage/1');
    const traces = JSON.parse(await readFile(path.join(dir, 'explore', 'action-traces.json'), 'utf8')) as { schema_version?: string };
    assert.equal(traces.schema_version, 'eyeguard.explore-traces/1');
  });
});

test('E-301 多角色 Cookie 会话与多步骤流程：角色覆盖逐项统计', async () => {
  await withTempDir(async (dir) => {
    const roleState = (key: string, title: string): UiState => uiState(key, title, [
      { index: 1, tag: 'input', role: 'textbox', name: '账号', selector: '#user', disabled: false },
      { index: 2, tag: 'input', role: 'textbox', name: '密码', selector: '#pass', disabled: false },
      button('#submit', '登录'),
    ]);
    const world: World = {
      states: {
        admin: roleState('admin', '管理员页'),
        guest: roleState('guest', '访客页'),
        dashboard: uiState('dashboard', '控制台', []),
      },
      transitions: { '#user': 'admin', '#pass': 'admin', '#submit': 'dashboard' },
      initialKey: 'guest',
      gotoCalls: [],
      gotoStates: {
        'http://example.test/admin': 'admin',
        'http://example.test/guest': 'guest',
        'http://example.test/dashboard': 'dashboard',
      },
    };
    const config = exploreConfig(dir);
    config.explorer.provider = undefined;
    config.explorer.budget = { maxSteps: 30, maxMinutes: 5, maxTokens: 1000 };
    config.explorer.stateful = {
      crawlMode: 'deterministic',
      flows: [{
        name: '登录流程',
        steps: [
          { kind: 'fill', selector: '#user', value: 'u' },
          { kind: 'fill', selector: '#pass', value: 'p' },
          { kind: 'click', selector: '#submit' },
        ],
      }],
      roles: [
        { name: 'admin', startPath: '/admin', cookies: [{ name: 'role', value: 'admin', url: 'http://example.test/' }] },
        { name: 'guest', startPath: '/guest', cookies: [{ name: 'role', value: 'guest', url: 'http://example.test/' }] },
      ],
    };
    const context = new FakeContext(world);
    const result = await runExplorer(config, context as unknown as BrowserContext, dir, { runId: 'run-stateful-roles' });
    assert.equal(result.status, 'explored');
    assert.equal(result.plannerCalls, 0);
    assert.equal(result.stateCoverage?.crawlMode, 'deterministic');
    assert.deepEqual(result.stateCoverage?.roleCoverage.map((role) => role.role), ['admin', 'guest']);
    assert.ok((result.stateCoverage?.roleCoverage[0]?.steps ?? 0) >= 4);
    assert.ok((result.stateCoverage?.roleCoverage[1]?.steps ?? 0) >= 4);
    assert.ok(result.steps.some((step) => step.role === 'admin' && step.source === 'flow' && step.thought.includes('登录流程')));
    assert.ok(result.steps.some((step) => step.role === 'guest' && step.source === 'flow'));
    assert.ok(result.states.some((state) => state.role === 'admin'));
    assert.ok(result.states.some((state) => state.role === 'guest'));
    assert.equal(context.clearCookieCalls, 2);
    assert.deepEqual(context.cookies.map((cookie) => (cookie as { value: string }).value), ['guest']);
  });
});

test('E-301 无效模型目标：不执行动作、不移动页面、不伪造问题且显式失败可见', async () => {
  await withTempDir(async (dir) => {
    const world = explorationWorld();
    const context = new FakeContext(world);
    const restore = stubChat(planner(
      JSON.stringify({
        thought: '点击不存在的目标',
        state_label: '首页',
        action: { type: 'click', selector: '#missing' },
        findings: [{ type: 'fake', severity: 'high', description: '模型编造的问题' }],
      }),
    ));
    try {
      const config = exploreConfig(dir);
      config.explorer.stateful = { crawlMode: 'model' };
      const result = await runExplorer(config, context as unknown as BrowserContext, dir, { runId: 'run-invalid-target' });
      assert.equal(result.status, 'failed');
      assert.match(result.reason ?? '', /无效目标|不在当前元素快照中/);
      assert.equal(result.plannerCalls, 1);
      assert.equal(result.plannerErrors, 1);
      assert.equal(result.states.length, 1);
      assert.equal(result.edges.length, 0);
      assert.equal(result.findings.length, 0, '无效模型目标不得把模型 findings 当作已证实问题');
      assert.equal(result.steps.length, 0, '无效模型目标在规划层被拒绝，不生成动作轨迹');
      assert.equal(result.verdict, 'needs_review');
      assert.ok(result.stateCoverage?.unreachableReasons.some((item) => item.kind === 'invalid_model_target'));
      assert.equal(context.pagesList[0]?.executedCount, 0, '无效模型目标不能触发页面动作');
    } finally {
      restore();
    }
  });
});
