import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Browser, BrowserContext } from 'playwright';

import { loadConfig } from '../src/config/load.js';
import { runProject } from '../src/run.js';
import type { CausalResult, ExploreResult, SceneResult } from '../src/types.js';

async function withConfig(yaml: string, run: (file: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'eyeguard-run-'));
  const file = path.join(dir, 'eyeguard.yaml');
  await writeFile(file, yaml, 'utf8');
  try {
    await run(file);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

interface ApiYamlOptions {
  timeoutMs?: number;
  extraScenes?: string;
  gateExtra?: string;
  extra?: string;
}

function apiYaml(baseUrl: string, options: ApiYamlOptions = {}): string {
  const timeoutMs = options.timeoutMs ?? 2000;
  return `project: run-api
type: api
api:
  base_url: ${baseUrl}
  timeout_ms: ${timeoutMs}
gate:
  allow_unknown: false
  require_all_checks_compiled: true
  coverage: {}
${options.gateExtra ?? ''}scenes:
  - name: health
    actions:
      - request:
          name: health
          url: /health
    checks:
      - type: protocol
        expr: "request('health').status === 200"
        description: "健康检查 200"
${options.extraScenes ?? ''}${options.extra ?? ''}`;
}

const slowScene = `  - name: slow
    actions:
      - request:
          name: slow
          url: /slow
    checks:
      - type: deterministic
        expr: "request('slow').status === 200"
        description: "慢请求也应返回 200"
`;

function idleCliYaml(extra: string): string {
  return `project: run-idle
type: cli
cli:
  cwd: .
gate:
  allow_unknown: false
  require_all_checks_compiled: true
  coverage: {}
scenes:
  - name: idle
    actions: []
    checks: []
${extra}`;
}

function fakeScene(name: string, verdict: SceneResult['verdict']): SceneResult {
  return {
    name,
    verdict,
    reasons: [],
    startedAt: new Date(0).toISOString(),
    durationMs: 1,
    actions: [],
    checks: [],
    capture: { consoleErrors: [], pageErrors: [], networkFailures: [], warnings: [] },
    diff: { status: 'not_applicable', threshold: 0.01 },
    baseline: { status: 'not_applicable' },
    screenshots: [],
  } as unknown as SceneResult;
}

function fakeExplore(overrides: Partial<ExploreResult> = {}): ExploreResult {
  return {
    enabled: true,
    adapter: 'web',
    status: 'ran',
    startedAt: new Date(0).toISOString(),
    finishedAt: new Date(0).toISOString(),
    durationMs: 1,
    goal: 'demo',
    budget: { maxSteps: 1, maxMinutes: 1, maxTokens: 1000 },
    usage: { steps: 0, minutes: 0, tokens: 0 },
    states: [],
    edges: [],
    steps: [],
    findings: [],
    bugs: [],
    verdict: 'pass',
    reasons: [],
    plannerCalls: 0,
    plannerErrors: 0,
    plannerTokens: 0,
    ...overrides,
  } as unknown as ExploreResult;
}

function fakeBrowser(newContext: () => Promise<BrowserContext>): Browser {
  return {
    newContext,
    close: async () => undefined,
  } as unknown as Browser;
}

function fakeContext(): BrowserContext {
  return { close: async () => undefined } as unknown as BrowserContext;
}

function readResult(runDir: string): Promise<Record<string, unknown>> {
  return readFile(path.join(runDir, 'result.json'), 'utf8').then((text) => JSON.parse(text) as Record<string, unknown>);
}

async function startServer(handler: http.RequestListener): Promise<{ url: string; close: () => Promise<void> }> {
  const server = http.createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  return {
    url: `http://127.0.0.1:${address.port}`,
    close: () => new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    }),
  };
}

test('runProject：找不到指定场景时生成阻断结果且不执行场景', async () => {
  await withConfig(apiYaml('http://127.0.0.1:1'), async (file) => {
    const config = await loadConfig(file);
    const progress: string[] = [];
    const { result, runDir } = await runProject(config, {
      sceneName: 'missing',
      onProgress: (message) => progress.push(message),
    });

    assert.equal(result.verdict, 'blocked');
    assert.ok(result.reasons.includes('找不到场景：missing'));
    assert.equal(result.scenes.length, 0);
    assert.ok(progress.includes('配置存在致命错误，跳过场景执行'));
    assert.ok(!progress.some((message) => message.startsWith('运行场景：')));

    const saved = await readResult(runDir);
    assert.equal(saved.verdict, 'blocked');
    assert.ok(Array.isArray(saved.reasons));
    const copied = await readFile(path.join(runDir, 'config.snapshot.yaml'), 'utf8');
    assert.match(copied, /project: run-api/);
  });
});

test('runProject：非 web/desktop 适配器拒绝 exploreOnly', async () => {
  await withConfig(apiYaml('http://127.0.0.1:1'), async (file) => {
    const config = await loadConfig(file);
    const { result } = await runProject(config, { exploreOnly: true });

    assert.equal(result.verdict, 'blocked');
    assert.ok(result.reasons.some((reason) => reason.includes('自主探索目前仅支持 web 与 desktop')));
    assert.equal(result.explore, undefined);
  });
});

test('runProject：web exploreOnly 但 explorer 未启用时阻断', async () => {
  await withConfig(`project: run-web
type: web
base_url: http://127.0.0.1:1
scenes:
  - name: home
    actions: []
    checks: []
`, async (file) => {
    const config = await loadConfig(file);
    const { result } = await runProject(config, { exploreOnly: true });

    assert.equal(result.verdict, 'blocked');
    assert.ok(result.reasons.some((reason) => reason.includes('explorer 未启用')));
  });
});

test('runProject：桌面探索拒绝 --chaos', async () => {
  await withConfig(`project: run-desktop
type: desktop
desktop:
  window_title: demo
explorer:
  enabled: true
  provider:
    name: local
    model: demo-model
scenes:
  - name: home
    actions: []
    checks: []
`, async (file) => {
    const config = await loadConfig(file);
    const { result } = await runProject(config, { exploreOnly: true, chaos: true });

    assert.equal(result.verdict, 'blocked');
    assert.ok(result.reasons.some((reason) => reason.includes('桌面探索暂不支持混沌探索')));
  });
});

function jointYaml(baseUrl = 'http://127.0.0.1:1', cwd = '.'): string {
  return `project: run-joint
type: api
api:
  base_url: ${baseUrl}
cli:
  cwd: ${cwd}
gate:
  allow_unknown: false
  require_all_checks_compiled: true
  coverage: {}
scenes: []
joint:
  enabled: true
  scenarios:
    - name: scenario-one
      channels:
        - name: api
          type: api
          scenes:
            - name: joint-api
              actions:
                - request:
                    name: ping
                    url: /ping
              checks:
                - type: protocol
                  expr: "request('ping').status === 200"
                  description: "API 通道通过"
        - name: cli
          type: cli
          scenes:
            - name: joint-cli
              actions:
                - exec:
                    name: noop
                    command: node -e "process.exit(0)"
              checks:
                - type: deterministic
                  expr: "execution('noop').exitCode === 0"
                  description: "CLI 通道通过"
      checks:
        - type: deterministic
          expr: "channels.api.verdict === 'pass' && channels.cli.verdict === 'pass'"
          description: "两个通道均通过"
`;
}

test('runProject：联合模式拒绝 exploreOnly', async () => {
  await withConfig(jointYaml(), async (file) => {
    const config = await loadConfig(file);
    const { result } = await runProject(config, { exploreOnly: true });

    assert.equal(result.verdict, 'blocked');
    assert.ok(result.reasons.includes('联合场景暂不支持自主探索；请移除 --explore'));
  });
});

test('runProject：联合模式找不到指定场景时阻断', async () => {
  await withConfig(jointYaml(), async (file) => {
    const config = await loadConfig(file);
    const { result } = await runProject(config, { sceneName: 'missing' });

    assert.equal(result.verdict, 'blocked');
    assert.ok(result.reasons.includes('找不到联合场景：missing'));
    assert.equal(result.joint, undefined);
  });
});

test('runProject：联合场景为空时阻断', async () => {
  await withConfig(jointYaml(), async (file) => {
    const config = await loadConfig(file);
    config.joint.scenarios = [];
    const { result } = await runProject(config);

    assert.equal(result.verdict, 'blocked');
    assert.ok(result.reasons.includes('没有可运行的联合场景'));
  });
});

test('runProject：场景内部异常降级为阻断场景并保留原因', async () => {
  await withConfig(`project: run-cli
type: cli
cli:
  cwd: .
  timeout_ms: 1000
  watch_files:
    - ../outside.txt
gate:
  allow_unknown: false
  require_all_checks_compiled: true
  coverage: {}
scenes:
  - name: lifecycle
    actions: []
    checks: []
`, async (file) => {
    const config = await loadConfig(file);
    const progress: string[] = [];
    const { result } = await runProject(config, {
      onProgress: (message) => progress.push(message),
    });

    assert.equal(result.verdict, 'blocked');
    assert.equal(result.scenes.length, 1);
    const [scene] = result.scenes;
    assert.ok(scene);
    assert.equal(scene.name, 'lifecycle');
    assert.equal(scene.verdict, 'blocked');
    assert.match(scene.error ?? '', /CLI 监听文件越出项目目录/);
    assert.ok(result.reasons.some((reason) => reason.startsWith('[lifecycle] 场景内部错误')));
    assert.ok(progress.includes('场景 lifecycle：阻断（内部错误）'));
  });
});

test('runProject：API 场景全部通过时产出 pass 与完整产物', async () => {
  const server = await startServer((request, response) => {
    if (request.url === '/health') {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ ok: true }));
      return;
    }
    response.writeHead(404);
    response.end();
  });
  try {
    await withConfig(apiYaml(server.url), async (file) => {
      const config = await loadConfig(file);
      const progress: string[] = [];
      const { result, runDir } = await runProject(config, {
        onProgress: (message) => progress.push(message),
      });

      assert.equal(result.verdict, 'pass');
      assert.equal(result.scenes.length, 1);
      assert.equal(result.scenes[0]?.verdict, 'pass');
      assert.ok(progress.some((message) => message.includes('运行场景：health')));
      assert.ok(progress.some((message) => message.includes('场景 health：可发布')));
      assert.equal(result.coverage.passed, true);
      assert.ok(await readFile(path.join(runDir, 'report.md'), 'utf8'));

      const saved = await readResult(runDir);
      assert.equal(saved.verdict, 'pass');
      assert.equal(saved.schemaVersion, 'eyeguard.p2-adapters/11');
    });
  } finally {
    await server.close();
  }
});

test('runProject：部分成功保留各场景判定，超时场景阻断整体', async () => {
  const server = await startServer((request, response) => {
    if (request.url === '/health') {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ ok: true }));
      return;
    }
    if (request.url === '/slow') {
      setTimeout(() => {
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ ok: true }));
      }, 500);
      return;
    }
    response.writeHead(404);
    response.end();
  });
  try {
    const extra = slowScene;
    await withConfig(apiYaml(server.url, {
      timeoutMs: 100,
      extraScenes: extra,
    }), async (file) => {
      const config = await loadConfig(file);
      const { result } = await runProject(config);

      assert.equal(result.verdict, 'blocked');
      assert.deepEqual(result.scenes.map((scene) => scene.verdict), ['pass', 'blocked']);
      assert.ok(result.reasons.some((reason) => reason.startsWith('[slow]')));
      assert.ok((result.scenes[1]?.durationMs ?? -1) >= 0);
    });
  } finally {
    await server.close();
  }
});

test('runProject：确定性失败超过风险预算时熔断为阻断', async () => {
  const server = await startServer((request, response) => {
    if (request.url === '/health') {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ ok: true }));
      return;
    }
    response.writeHead(404);
    response.end();
  });
  try {
    const extraScenes = `  - name: failing
    actions: []
    checks:
      - type: deterministic
        expr: "1 === 2"
        description: "必然失败的确定性检查"
`;
    await withConfig(apiYaml(server.url, {
      extraScenes,
      gateExtra: '  risk_budget:\n    max_deterministic_failures: 0\n',
    }), async (file) => {
      const config = await loadConfig(file);
      const { result } = await runProject(config);

      assert.equal(result.verdict, 'blocked');
      assert.deepEqual(result.scenes.map((scene) => scene.verdict), ['pass', 'blocked']);
      assert.equal(result.risk.passed, false);
      assert.equal(result.risk.usage.deterministicFailures, 1);
      assert.ok(result.reasons.some((reason) => reason.includes('风险预算熔断')));
    });
  } finally {
    await server.close();
  }
});

test('runProject：联合场景按通道执行并汇总联合判定', async () => {
  const server = await startServer((request, response) => {
    if (request.url === '/ping') {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ ok: true }));
      return;
    }
    response.writeHead(404);
    response.end();
  });
  try {
    await withConfig(jointYaml(server.url), async (file) => {
      const config = await loadConfig(file);
      const { result, runDir } = await runProject(config);

      assert.equal(result.verdict, 'pass');
      assert.ok(result.joint);
      assert.equal(result.joint?.scenarios.length, 1);
      assert.equal(result.joint?.scenarios[0]?.verdict, 'pass');
      assert.deepEqual(result.scenes.map((scene) => scene.verdict), ['pass', 'pass']);
      assert.equal(result.environment.browser, 'none');
      const saved = await readResult(runDir);
      assert.ok(saved.joint);
    });
  } finally {
    await server.close();
  }
});

test('runProject：共识分组全部通过时不改变整体判定', async () => {
  const server = await startServer((request, response) => {
    if (request.url === '/health') {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ ok: true }));
      return;
    }
    response.writeHead(404);
    response.end();
  });
  try {
    const extra = `consensus:
  enabled: true
  groups:
    - id: health-consistency
      detectors:
        - scene: health
          check: c1
        - scene: health
          check: c1
`;
    await withConfig(apiYaml(server.url, { extra }), async (file) => {
      const config = await loadConfig(file);
      const { result } = await runProject(config);

      assert.equal(result.verdict, 'pass');
      assert.equal(result.consensus?.enabled, true);
      assert.equal(result.consensus?.passed, 1);
      assert.equal(result.consensus?.failed, 0);
    });
  } finally {
    await server.close();
  }
});

test('runProject：规格审批缺失时升级为需复核并写入规格产物', async () => {
  await withConfig(idleCliYaml('spec:\n  enabled: true\n'), async (file) => {
    const config = await loadConfig(file);
    const { result } = await runProject(config);

    assert.equal(result.verdict, 'needs_review');
    assert.equal(result.spec?.status, 'missing');
    assert.ok(result.reasons.some((reason) => reason.startsWith('[规格]')));
  });
});

test('runProject：例外文件无效时升级为需复核并保留原因', async () => {
  await withConfig(idleCliYaml('review_exceptions:\n  enabled: true\n  path: exceptions.json\n'), async (file) => {
    await writeFile(path.join(path.dirname(file), 'exceptions.json'), '{ not json', 'utf8');
    const config = await loadConfig(file);
    const { result } = await runProject(config);

    assert.equal(result.verdict, 'needs_review');
    assert.equal(result.reviewExceptions?.status, 'invalid');
    assert.ok(result.reasons.some((reason) => reason.startsWith('[例外]')));
  });
});

test('runProject：启用安全审查时执行扫描并写入安全产物', async () => {
  await withConfig(apiYaml('http://127.0.0.1:1', {
    extra: 'security:\n  enabled: true\n  required_scanners: []\n',
  }), async (file) => {
    const config = await loadConfig(file);
    const progress: string[] = [];
    const { result, runDir } = await runProject(config, {
      onProgress: (message) => progress.push(message),
    });

    assert.ok(result.security);
    assert.ok(progress.some((message) => message.startsWith('安全审查：')));
    const saved = await readResult(runDir);
    assert.ok(saved.security);
    assert.ok(await readFile(path.join(runDir, 'security.json'), 'utf8'));
  });
});

test('runProject：因果假设模型不可用时降级为需复核', async () => {
  const server = await startServer((request, response) => {
    if (request.url === '/health') {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ ok: true }));
      return;
    }
    if (request.url === '/slow') {
      setTimeout(() => {
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ ok: true }));
      }, 500);
      return;
    }
    response.writeHead(404);
    response.end();
  });
  try {
    await withConfig(apiYaml(server.url, {
      timeoutMs: 100,
      extraScenes: slowScene,
      extra: `causal:
  enabled: true
  provider:
    name: local
    model: demo-model
    base_url: http://127.0.0.1:1
    timeout_ms: 1000
`,
    }), async (file) => {
      const config = await loadConfig(file);
      const { result } = await runProject(config);

      assert.equal(result.verdict, 'blocked');
      assert.equal(result.causal?.status, 'error');
      assert.ok(result.reasons.some((reason) => reason.includes('因果假设生成失败')));
    });
  } finally {
    await server.close();
  }
});

test('runProject：web 场景失败降级，录屏上下文失败时回退为无录屏', async () => {
  await withConfig(`project: run-web
type: web
base_url: http://127.0.0.1:1
record:
  video: true
gate:
  allow_unknown: false
  require_all_checks_compiled: true
  coverage: {}
scenes:
  - name: home
    actions: []
  - name: broken
    actions: []
`, async (file) => {
    const config = await loadConfig(file);
    const progress: string[] = [];
    let contextAttempts = 0;
    const { result } = await runProject(config, {
      onProgress: (message) => progress.push(message),
      runtime: {
        resolveFfmpeg: async () => ({ path: 'ffmpeg', source: 'config' }),
        launchBrowser: async () => fakeBrowser(async () => {
          contextAttempts += 1;
          if (contextAttempts === 1) throw new Error('video context failed');
          return fakeContext();
        }),
        runScene: async (_config, _context, scene) => {
          if (scene.name === 'broken') throw new Error('scene boom');
          return { result: fakeScene(scene.name, 'pass'), currentAbs: null };
        },
      },
    });

    assert.equal(contextAttempts, 2);
    assert.equal(result.verdict, 'blocked');
    assert.deepEqual(result.scenes.map((scene) => scene.verdict), ['pass', 'blocked']);
    assert.match(result.scenes[1]?.error ?? '', /scene boom/);
    assert.ok(progress.includes('启动浏览器：msedge'));
    assert.ok(progress.includes('场景 broken：阻断（内部错误）'));
  });
});

test('runProject：web 探索未产出录屏时降级为需复核', async () => {
  await withConfig(`project: run-web
type: web
base_url: http://127.0.0.1:1
explorer:
  enabled: true
  record_video: true
  provider:
    name: local
    model: demo-model
scenes: []
`, async (file) => {
    const config = await loadConfig(file);
    const progress: string[] = [];
    const { result } = await runProject(config, {
      exploreOnly: true,
      onProgress: (message) => progress.push(message),
      runtime: {
        resolveFfmpeg: async () => ({ path: 'ffmpeg', source: 'config' }),
        launchBrowser: async () => fakeBrowser(async () => fakeContext()),
        runExplorer: async () => fakeExplore(),
      },
    });

    assert.equal(result.verdict, 'needs_review');
    assert.equal(result.explore?.status, 'ran');
    assert.equal(result.explore?.recording?.status, 'error');
    assert.equal(result.explore?.recording?.reason, '探索未产出录屏');
    assert.deepEqual(result.explore?.recording?.keyframes, []);
    assert.ok(progress.some((message) => message.startsWith('自主探索：可发布')));
    assert.ok(result.reasons.some((reason) => reason.includes('探索录屏失败：探索未产出录屏')));
  });
});

test('runProject：探索内部异常降级为需复核并保留原因', async () => {
  await withConfig(`project: run-web
type: web
base_url: http://127.0.0.1:1
explorer:
  enabled: true
  provider:
    name: local
    model: demo-model
scenes: []
`, async (file) => {
    const config = await loadConfig(file);
    const { result } = await runProject(config, {
      exploreOnly: true,
      runtime: {
        launchBrowser: async () => fakeBrowser(async () => fakeContext()),
        runExplorer: async () => { throw new Error('explorer boom'); },
      },
    });

    assert.equal(result.verdict, 'needs_review');
    assert.equal(result.explore?.status, 'failed');
    assert.equal(result.explore?.plannerErrors, 1);
    assert.match(result.explore?.reason ?? '', /explorer boom/);
  });
});

test('runProject：desktop 场景失败降级为阻断场景', async () => {
  await withConfig(`project: run-desktop
type: desktop
desktop:
  window_title: demo
gate:
  allow_unknown: false
  require_all_checks_compiled: true
  coverage: {}
scenes:
  - name: home
    actions:
      - wait_ms: 10
  - name: broken
    actions:
      - wait_ms: 10
`, async (file) => {
    const config = await loadConfig(file);
    let desktopExplorerCalls = 0;
    const { result } = await runProject(config, {
      runtime: {
        runDesktopExplorer: async () => {
          desktopExplorerCalls += 1;
          throw new Error('desktop explorer must not run');
        },
        runDesktopScene: async (_config, scene) => {
          if (scene.name === 'broken') throw new Error('desktop boom');
          return fakeScene(scene.name, 'pass');
        },
      },
    });

    assert.equal(desktopExplorerCalls, 0);
    assert.equal(result.explore, undefined);
    assert.equal(result.verdict, 'blocked');
    assert.deepEqual(result.scenes.map((scene) => scene.verdict), ['pass', 'blocked']);
    assert.match(result.scenes[1]?.error ?? '', /desktop boom/);
    assert.ok(!result.reasons.some((reason) => reason.includes('运行中断')));
  });
});

test('runProject：desktop 探索走桌面探索入口', async () => {
  await withConfig(`project: run-desktop
type: desktop
desktop:
  window_title: demo
explorer:
  enabled: true
  provider:
    name: local
    model: demo-model
scenes: []
`, async (file) => {
    const config = await loadConfig(file);
    let desktopExplorerCalls = 0;
    let desktopOptions: Record<string, unknown> | undefined;
    const progress: string[] = [];
    const { result } = await runProject(config, {
      exploreOnly: true,
      onProgress: (message) => progress.push(message),
      runtime: {
        runDesktopExplorer: async (_config, _runDir, options) => {
          desktopExplorerCalls += 1;
          desktopOptions = options as unknown as Record<string, unknown>;
          return fakeExplore({ adapter: 'desktop' });
        },
      },
    });

    assert.equal(desktopExplorerCalls, 1);
    assert.equal(typeof desktopOptions?.runId, 'string');
    assert.equal(desktopOptions?.budgetOverride, undefined);
    assert.deepEqual(desktopOptions?.video, { enabled: false });
    assert.equal(typeof desktopOptions?.onProgress, 'function');
    assert.equal(result.explore?.adapter, 'desktop');
    assert.equal(result.verdict, 'pass');
    assert.ok(progress.includes('开始桌面自主探索'));
    assert.ok(progress.some((message) => message.startsWith('使用 ') && message.endsWith('（连接桌面窗口）')));
    assert.ok(progress.some((message) => message.startsWith('桌面自主探索：可发布')));
  });
});

test('runProject：安全审查抛错时记录为致命原因', async () => {
  const server = await startServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ ok: true }));
  });
  try {
    await withConfig(apiYaml(server.url, {
      extra: 'security:\n  enabled: true\n  required_scanners: []\n',
    }), async (file) => {
      const config = await loadConfig(file);
      const { result } = await runProject(config, {
        runtime: {
          runSecurityReview: async () => { throw new Error('security boom'); },
        },
      });

      assert.equal(result.verdict, 'blocked');
      assert.ok(result.reasons.some((reason) => reason.includes('安全审查执行失败：security boom')));
    });
  } finally {
    await server.close();
  }
});

test('runProject：start_command 启动与停止在 finally 中执行', async () => {
  await withConfig(`project: run-server
type: api
api:
  base_url: http://127.0.0.1:1
start_command: node server.mjs
gate:
  allow_unknown: false
  require_all_checks_compiled: true
  coverage: {}
scenes:
  - name: idle
    actions: []
`, async (file) => {
    const config = await loadConfig(file);
    let started = 0;
    let stopped = 0;
    const { result } = await runProject(config, {
      runtime: {
        startProjectServer: async () => {
          started += 1;
          return {
            logPath: path.join(path.dirname(file), 'server.log'),
            stop: async () => { stopped += 1; throw new Error('stop boom'); },
          };
        },
        runAdapterScene: async (_config, scene) => fakeScene(scene.name, 'pass'),
      },
    });

    assert.equal(started, 1);
    assert.equal(stopped, 1);
    assert.equal(result.verdict, 'pass');
  });
});

test('runProject：start_command 启动失败时中断并阻断', async () => {
  await withConfig(`project: run-server
type: api
api:
  base_url: http://127.0.0.1:1
start_command: node server.mjs
gate:
  allow_unknown: false
  require_all_checks_compiled: true
  coverage: {}
scenes:
  - name: idle
    actions: []
`, async (file) => {
    const config = await loadConfig(file);
    const { result } = await runProject(config, {
      runtime: {
        startProjectServer: async () => { throw new Error('server boom'); },
      },
    });

    assert.equal(result.verdict, 'blocked');
    assert.ok(result.reasons.some((reason) => reason.includes('运行中断：server boom')));
  });
});

test('runProject：共识冲突升级为需复核并回写场景原因', async () => {
  const server = await startServer((request, response) => {
    if (request.url === '/health') {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ ok: true }));
      return;
    }
    response.writeHead(404);
    response.end();
  });
  try {
    await withConfig(`project: run-api
type: api
api:
  base_url: ${server.url}
gate:
  allow_unknown: false
  require_all_checks_compiled: true
  coverage: {}
consensus:
  enabled: true
  on_conflict: needs_review
  groups:
    - id: health-consistency
      detectors:
        - scene: health
          check: c1
        - scene: health
          check: c2
scenes:
  - name: health
    actions:
      - request:
          name: health
          url: /health
    checks:
      - type: protocol
        expr: "request('health').status === 200"
        description: "健康检查 200"
      - type: deterministic
        expr: "1 === 2"
        description: "必然失败"
`, async (file) => {
      const config = await loadConfig(file);
      const { result } = await runProject(config);

      assert.equal(result.verdict, 'blocked');
      assert.equal(result.consensus?.conflicts, 1);
      assert.equal(result.consensus?.verdictImpact, 'needs_review');
      assert.ok(result.reasons.some((reason) => reason.startsWith('[共识]')));
      assert.ok(result.scenes[0]?.reasons.some((reason) => reason.includes('共识')));
    });
  } finally {
    await server.close();
  }
});

test('runProject：规格检查内部异常降级为 invalid 规格结论', async () => {
  await withConfig(idleCliYaml('spec:\n  enabled: true\n  dir: ../outside\n'), async (file) => {
    const config = await loadConfig(file);
    const { result } = await runProject(config);

    assert.equal(result.verdict, 'needs_review');
    assert.equal(result.spec?.status, 'invalid');
    assert.equal(result.spec?.enabled, true);
    assert.equal(result.spec?.reason, '规格审批检查失败：spec.dir 越出配置目录：../outside');
    assert.deepEqual(result.spec?.changedSections, []);
    assert.ok(result.reasons.some((reason) => reason.startsWith('[规格] 规格审批检查失败')));
  });
});

test('runProject：例外检查内部异常降级为 invalid 例外结论', async () => {
  await withConfig(idleCliYaml('review_exceptions:\n  enabled: true\n  path: ../outside.json\n'), async (file) => {
    const config = await loadConfig(file);
    const { result } = await runProject(config);

    assert.equal(result.verdict, 'needs_review');
    assert.equal(result.reviewExceptions?.status, 'invalid');
    assert.match(result.reviewExceptions?.reason ?? '', /签名例外检查失败/);
    assert.ok(result.reasons.some((reason) => reason.startsWith('[例外] 签名例外检查失败')));
  });
});

test('runProject：覆盖率门禁未满足时阻断并列出缺失项', async () => {
  await withConfig(`project: run-coverage
type: cli
cli:
  cwd: .
gate:
  allow_unknown: false
  require_all_checks_compiled: true
  coverage:
    required_check_types:
      - deterministic
scenes:
  - name: idle
    actions: []
`, async (file) => {
    const config = await loadConfig(file);
    const { result } = await runProject(config);

    assert.equal(result.verdict, 'blocked');
    assert.equal(result.coverage.passed, false);
    assert.deepEqual(result.coverage.missingCheckTypes, ['deterministic']);
    assert.ok(result.reasons.some((reason) => reason.includes('覆盖率门禁未满足：缺少检查类型：deterministic')));
  });
});

test('runProject：历史 Bug 写入失败时阻断并保留原因', async () => {
  await withConfig(`project: run-web
type: web
base_url: http://127.0.0.1:1
explorer:
  enabled: true
  provider:
    name: local
    model: demo-model
scenes: []
`, async (file) => {
    const config = await loadConfig(file);
    const { result } = await runProject(config, {
      exploreOnly: true,
      runtime: {
        launchBrowser: async () => fakeBrowser(async () => fakeContext()),
        runExplorer: async () => fakeExplore(),
        updateBugHistory: async () => { throw new Error('history boom'); },
      },
    });

    assert.equal(result.verdict, 'blocked');
    assert.equal(result.bugHistory?.status, 'error');
    assert.match(result.bugHistory?.reason ?? '', /历史 Bug 写入失败：history boom/);
    assert.ok(result.reasons.some((reason) => reason.includes('历史 Bug 写入失败')));
  });
});

test('runProject：因果假设内部异常降级为 error 结论', async () => {
  await withConfig(idleCliYaml(`causal:
  enabled: true
  provider:
    name: local
    model: demo-model
`), async (file) => {
    const config = await loadConfig(file);
    const { result } = await runProject(config, {
      runtime: {
        runCausal: async () => { throw new Error('causal boom'); },
      },
    });

    assert.equal(result.verdict, 'needs_review');
    assert.equal(result.causal?.status, 'error');
    assert.match(result.causal?.reason ?? '', /因果假设内部错误：causal boom/);
  });
});

test('runProject：因果假设 supported 时要求人工复核', async () => {
  await withConfig(idleCliYaml(`causal:
  enabled: true
  provider:
    name: local
    model: demo-model
`), async (file) => {
    const config = await loadConfig(file);
    const causal = {
      enabled: true,
      status: 'ran',
      provider: { name: 'local', model: 'demo-model' },
      startedAt: new Date(0).toISOString(),
      finishedAt: new Date(0).toISOString(),
      durationMs: 1,
      evidence: [],
      seams: [],
      hypotheses: [{
        id: 'H-001',
        title: 'API 超时导致页面空白',
        seam: 'api_contract',
        status: 'supported',
        badEvidence: 1,
        confidence: 'medium',
        severity: 'medium',
        systems: ['api', 'check'],
        evidence: ['OBS-001'],
        cause: 'API 超时使页面拿不到数据',
        prediction: '同场景应出现空白区域',
      }],
      rejected: [],
      calls: 0,
      errors: 0,
      inputTokens: 0,
      outputTokens: 0,
      totalTokens: 0,
      verdictImpact: 'needs_review',
      reasons: ['存在 supported 假设'],
    } as unknown as CausalResult;
    const { result } = await runProject(config, {
      runtime: {
        runCausal: async () => causal,
      },
    });

    assert.equal(result.verdict, 'needs_review');
    assert.equal(result.causal?.status, 'ran');
    assert.ok(result.reasons.some((reason) => reason.includes('跨系统因果假设需人工复核：API 超时导致页面空白')));
  });
});

test('runProject：适配器差异报告失败时不影响运行结论', async () => {
  await withConfig(idleCliYaml(''), async (file) => {
    const config = await loadConfig(file);
    const { result, runDir } = await runProject(config, {
      runtime: {
        buildAdapterDiffReport: async () => { throw new Error('diff boom'); },
      },
    });

    assert.equal(result.verdict, 'pass');
    assert.equal(result.adapterDiff, undefined);
    const saved = await readResult(runDir);
    assert.equal(saved.adapterDiff, undefined);
  });
});

test('runProject：desktop 探索内部异常降级并保留原因', async () => {
  await withConfig(`project: run-desktop
type: desktop
desktop:
  window_title: demo
explorer:
  enabled: true
  provider:
    name: local
    model: demo-model
scenes: []
`, async (file) => {
    const config = await loadConfig(file);
    const progress: string[] = [];
    const { result } = await runProject(config, {
      exploreOnly: true,
      onProgress: (message) => progress.push(message),
      runtime: {
        runDesktopExplorer: async () => { throw new Error('desktop explorer boom'); },
      },
    });

    assert.equal(result.verdict, 'needs_review');
    assert.equal(result.explore?.status, 'failed');
    assert.ok(progress.includes('桌面自主探索：内部错误'));
  });
});

test('runProject：ffmpeg 缺失时提示录屏不可用，浏览器关闭失败不覆盖结论', async () => {
  await withConfig(`project: run-web
type: web
base_url: http://127.0.0.1:1
record:
  video: true
gate:
  allow_unknown: false
  require_all_checks_compiled: true
  coverage: {}
scenes:
  - name: home
    actions: []
`, async (file) => {
    const config = await loadConfig(file);
    const progress: string[] = [];
    const browser = fakeBrowser(async () => fakeContext());
    browser.close = async () => { throw new Error('close boom'); };
    const { result } = await runProject(config, {
      onProgress: (message) => progress.push(message),
      runtime: {
        resolveFfmpeg: async () => ({ source: 'missing', reason: 'no ffmpeg' }),
        launchBrowser: async () => browser,
        runScene: async (_config, _context, scene) => ({ result: fakeScene(scene.name, 'pass'), currentAbs: null }),
      },
    });

    assert.equal(result.verdict, 'pass');
    assert.ok(progress.includes('录屏不可用：no ffmpeg'));
  });
});
