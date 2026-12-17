import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Browser, BrowserContext } from 'playwright';

import { loadConfig } from '../src/config/load.js';
import { runProject } from '../src/run.js';
import type {
  AdapterDiffReport,
  CausalResult,
  ExploreResult,
  RunResult,
  SceneResult,
  SecurityRunResult,
} from '../src/types.js';

async function withConfig(yaml: string, run: (file: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'eyeguard-run-targeted-'));
  const file = path.join(dir, 'eyeguard.yaml');
  await writeFile(file, yaml, 'utf8');
  try {
    await run(file);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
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

function fakeContext(): BrowserContext {
  return { close: async () => undefined } as unknown as BrowserContext;
}

function browserWith(
  newContext: (options: Record<string, unknown>) => Promise<BrowserContext>,
): Browser {
  return { newContext, close: async () => undefined } as unknown as Browser;
}

const WEB_GATE = `gate:
  allow_unknown: false
  require_all_checks_compiled: true
  coverage: {}
`;

test('runProject：web 录屏成功时偶数化视口、过滤场景并清理录屏目录', async () => {
  await withConfig(`project: run-targeted-video
type: web
base_url: http://127.0.0.1:1
viewport:
  width: 1279
  height: 721
record:
  video: true
${WEB_GATE}scenes:
  - name: home
    actions: []
  - name: detail
    actions: []
`, async (file) => {
    const config = await loadConfig(file);
    const progress: string[] = [];
    const ran: string[] = [];
    let captured: Record<string, unknown> | undefined;
    const { result, runDir } = await runProject(config, {
      sceneName: 'detail',
      onProgress: (message) => progress.push(message),
      runtime: {
        resolveFfmpeg: async () => ({ path: 'ffmpeg', source: 'config' }),
        launchBrowser: async () => browserWith(async (options) => {
          captured = options;
          return fakeContext();
        }),
        runScene: async (_config, _context, scene, sceneRunDir) => {
          ran.push(scene.name);
          await mkdir(path.join(sceneRunDir, 'videos'), { recursive: true });
          await writeFile(path.join(sceneRunDir, 'videos', 'probe.webm'), 'x', 'utf8');
          return { result: fakeScene(scene.name, 'pass'), currentAbs: null };
        },
      },
    });

    assert.deepEqual(ran, ['detail']);
    assert.deepEqual(result.scenes.map((scene) => scene.name), ['detail']);
    assert.equal(result.verdict, 'pass');
    assert.deepEqual(captured?.viewport, { width: 1278, height: 720 });
    assert.equal(captured?.reducedMotion, 'reduce');
    assert.equal(captured?.locale, 'zh-CN');
    assert.equal(captured?.deviceScaleFactor, 1);
    assert.deepEqual(captured?.recordVideo, {
      dir: path.join(runDir, 'videos'),
      size: { width: 1278, height: 720 },
    });
    assert.ok(progress.includes('启动浏览器：msedge'));
    assert.ok(progress.includes('运行场景：detail'));
    assert.ok(progress.includes('场景 detail：可发布'));
    assert.ok(!progress.includes('运行场景：home'));
    // 录屏运行时会在场景结束后清理 videos 目录（见 run.ts 的 rm 分支）。
    assert.equal(existsSync(path.join(runDir, 'videos')), false);
  });
});

test('runProject：录屏上下文首次创建失败时回退为不录屏并继续执行', async () => {
  await withConfig(`project: run-targeted-video-fallback
type: web
base_url: http://127.0.0.1:1
record:
  video: true
${WEB_GATE}scenes:
  - name: home
    actions: []
`, async (file) => {
    const config = await loadConfig(file);
    const optionsSeen: Array<Record<string, unknown>> = [];
    const { result } = await runProject(config, {
      runtime: {
        resolveFfmpeg: async () => ({ path: 'ffmpeg', source: 'config' }),
        launchBrowser: async () => browserWith(async (options) => {
          optionsSeen.push(options);
          if (optionsSeen.length === 1) throw new Error('video context failed');
          return fakeContext();
        }),
        runScene: async (_config, _context, scene) => ({ result: fakeScene(scene.name, 'pass'), currentAbs: null }),
      },
    });

    assert.equal(result.verdict, 'pass');
    assert.equal(optionsSeen.length, 2);
    assert.ok(optionsSeen[0]?.recordVideo);
    assert.equal(optionsSeen[1]?.recordVideo, undefined);
    assert.deepEqual(optionsSeen[1]?.viewport, { width: config.viewport.width, height: config.viewport.height });
  });
});

test('runProject：探索缺 ffmpeg 时录屏降级并输出精确进度与降级原因', async () => {
  await withConfig(`project: run-targeted-explore-video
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
    let exploreOptions: Record<string, unknown> | undefined;
    const { result } = await runProject(config, {
      exploreOnly: true,
      onProgress: (message) => progress.push(message),
      runtime: {
        resolveFfmpeg: async () => ({ source: 'missing', reason: 'no ffmpeg' }),
        launchBrowser: async () => browserWith(async () => fakeContext()),
        runExplorer: async (_config, _context, _runDir, options) => {
          exploreOptions = options as unknown as Record<string, unknown>;
          return fakeExplore({ verdict: 'pass' });
        },
      },
    });

    assert.ok(progress.includes('录屏不可用：no ffmpeg'));
    assert.ok(progress.includes('启动浏览器：msedge'));
    assert.ok(progress.includes('开始自主探索'));
    assert.ok(progress.includes('自主探索：可发布（0 步 / 0 个问题）'));
    assert.equal(result.explore?.recording?.status, 'error');
    assert.equal(result.explore?.recording?.reason, 'no ffmpeg');
    assert.deepEqual(result.explore?.recording?.keyframes, []);
    assert.equal(result.explore?.verdict, 'needs_review');
    assert.equal(result.verdict, 'needs_review');
    assert.ok(result.reasons.some((reason) => reason.includes('探索录屏失败：no ffmpeg')));
    assert.equal(typeof exploreOptions?.runId, 'string');
    assert.equal(exploreOptions?.chaos, undefined);
    assert.equal(exploreOptions?.budgetOverride, undefined);
    assert.deepEqual(exploreOptions?.video, { enabled: false, reason: 'no ffmpeg' });
    assert.equal(typeof exploreOptions?.onProgress, 'function');
  });
});

test('runProject：不传 onProgress 时 web 分支与启动命令不抛错', async () => {
  await withConfig(`project: run-targeted-silent
type: web
base_url: http://127.0.0.1:1
start_command: node server.mjs
${WEB_GATE}scenes:
  - name: home
    actions: []
`, async (file) => {
    const config = await loadConfig(file);
    let started = 0;
    let stopped = 0;
    let adapterDiffInput: Record<string, unknown> | undefined;
    const { result } = await runProject(config, {
      runtime: {
        startProjectServer: async () => {
          started += 1;
          return {
            logPath: path.join(path.dirname(file), 'server.log'),
            stop: async () => { stopped += 1; },
          };
        },
        launchBrowser: async () => browserWith(async () => fakeContext()),
        runScene: async (_config, _context, scene) => ({ result: fakeScene(scene.name, 'pass'), currentAbs: null }),
        buildAdapterDiffReport: async (_config, input) => {
          adapterDiffInput = input as unknown as Record<string, unknown>;
          return undefined as unknown as AdapterDiffReport;
        },
      },
    });

    assert.equal(result.verdict, 'pass');
    assert.equal(started, 1);
    assert.equal(stopped, 1);
    assert.equal(result.consensus, undefined);
    assert.equal(result.spec, undefined);
    assert.equal(result.reviewExceptions, undefined);
    assert.equal(adapterDiffInput?.runId, result.runId);
    assert.equal(adapterDiffInput?.project, 'run-targeted-silent');
    assert.equal(adapterDiffInput?.type, 'web');
    assert.equal(typeof adapterDiffInput?.createdAt, 'string');
    assert.deepEqual((adapterDiffInput?.scenes as SceneResult[]).map((scene) => scene.name), ['home']);
  });
});

test('runProject：不传 onProgress 且探索抛错时按失败原因降级', async () => {
  await withConfig(`project: run-targeted-explore-fail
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
        launchBrowser: async () => browserWith(async () => fakeContext()),
        runExplorer: async () => { throw new Error('explorer boom'); },
      },
    });

    assert.equal(result.verdict, 'needs_review');
    assert.equal(result.explore?.status, 'failed');
    assert.match(result.explore?.reason ?? '', /explorer boom/);
  });
});

test('runProject：未录屏时上下文创建失败直接中断而不是静默重试', async () => {
  await withConfig(`project: run-targeted-context-fail
type: web
base_url: http://127.0.0.1:1
${WEB_GATE}scenes:
  - name: home
    actions: []
`, async (file) => {
    const config = await loadConfig(file);
    let attempts = 0;
    const { result } = await runProject(config, {
      runtime: {
        launchBrowser: async () => browserWith(async () => {
          attempts += 1;
          if (attempts === 1) throw new Error('context boom');
          return fakeContext();
        }),
      },
    });

    assert.equal(attempts, 1);
    assert.equal(result.verdict, 'blocked');
    assert.ok(result.reasons.includes('运行中断：context boom'));
    assert.equal(result.scenes.length, 0);
  });
});

test('runProject：安全审查目标取 api.base_url 并输出精确进度与阻断原因', async () => {
  await withConfig(`project: run-targeted-security
type: api
base_url: http://top.example:9999
api:
  base_url: http://api.example:1234
security:
  enabled: true
  required_scanners: []
${WEB_GATE}scenes:
  - name: health
    actions: []
`, async (file) => {
    const config = await loadConfig(file);
    const progress: string[] = [];
    let securityOptions: Record<string, unknown> | undefined;
    const securityResult = {
      schemaVersion: 'eyeguard.security/1',
      status: 'checked',
      mode: 'enforce',
      startedAt: new Date(0).toISOString(),
      finishedAt: new Date(0).toISOString(),
      durationMs: 1,
      target: 'http://api.example:1234',
      sandbox: { mode: 'host', available: true },
      scanners: [],
      findings: [],
      summary: {
        critical: 0,
        high: 0,
        medium: 0,
        low: 0,
        info: 0,
        open: 0,
        accepted: 0,
        falsePositive: 0,
        scannerErrors: 0,
        requiredMissing: 0,
      },
      reasons: ['模拟扫描致命'],
      verdictImpact: 'blocked',
      artifacts: { json: 'security.json', sarif: 'security.sarif' },
    } as unknown as SecurityRunResult;
    const { result } = await runProject(config, {
      onProgress: (message) => progress.push(message),
      runtime: {
        runAdapterScene: async (_config, scene) => fakeScene(scene.name, 'pass'),
        runSecurityReview: async (_config, options) => {
          securityOptions = options as unknown as Record<string, unknown>;
          return securityResult;
        },
      },
    });

    assert.equal(securityOptions?.target, 'http://api.example:1234');
    assert.ok(progress.some((message) => message.startsWith('使用 ')));
    assert.ok(progress.some((message) => message.includes('（不启动浏览器）')));
    assert.ok(progress.includes('开始项目安全审查'));
    assert.ok(progress.includes('安全审查：checked（0 项发现 / 0 项扫描错误）'));
    assert.equal(result.verdict, 'blocked');
    assert.ok(result.reasons.includes('[安全] 模拟扫描致命'));
  });
});

test('runProject：配置存在致命错误时跳过安全审查且不传 onProgress', async () => {
  await withConfig(`project: run-targeted-security-skip
type: api
api:
  base_url: http://api.example:1234
security:
  enabled: true
  required_scanners: []
${WEB_GATE}scenes:
  - name: health
    actions: []
`, async (file) => {
    const config = await loadConfig(file);
    const { result } = await runProject(config, {
      sceneName: 'missing',
      runtime: {
        runSecurityReview: async () => { throw new Error('security must not run'); },
        runAdapterScene: async () => { throw new Error('scene must not run'); },
      },
    });

    assert.equal(result.verdict, 'blocked');
    assert.deepEqual(result.reasons, [
      '找不到场景：missing',
      '没有可运行的场景（自主探索请使用 eyeguard explore）',
    ]);
    assert.equal(result.security, undefined);
  });
});

test('runProject：覆盖率缺少场景与状态时阻断并逐项列出', async () => {
  await withConfig(`project: run-targeted-coverage
type: cli
cli:
  cwd: .
gate:
  allow_unknown: false
  require_all_checks_compiled: true
  coverage:
    required_scenes:
      - ghost
    required_states:
      - loading
scenes:
  - name: idle
    actions: []
`, async (file) => {
    const config = await loadConfig(file);
    const { result } = await runProject(config, {
      runtime: {
        runAdapterScene: async (_config, scene) => fakeScene(scene.name, 'pass'),
      },
    });

    assert.equal(result.coverage.passed, false);
    assert.deepEqual(result.coverage.missingScenes, ['ghost']);
    assert.deepEqual(result.coverage.missingStates, ['loading']);
    assert.equal(result.verdict, 'blocked');
    assert.ok(result.reasons.includes('覆盖率门禁未满足：缺少场景：ghost；缺少状态：loading'));
  });
});

test('runProject：桌面探索抛错时不传 onProgress 仍保留真实失败原因', async () => {
  await withConfig(`project: run-targeted-desktop-fail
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
    const { result } = await runProject(config, {
      exploreOnly: true,
      runtime: {
        runDesktopExplorer: async () => { throw new Error('desktop explorer boom'); },
      },
    });

    assert.equal(result.verdict, 'needs_review');
    assert.equal(result.explore?.status, 'failed');
    assert.match(result.explore?.reason ?? '', /desktop explorer boom/);
  });
});

test('runProject：规格缺失且不传 onProgress 时仍升级为需复核', async () => {
  await withConfig(`project: run-targeted-spec
type: cli
cli:
  cwd: .
spec:
  enabled: true
${WEB_GATE}scenes:
  - name: idle
    actions: []
`, async (file) => {
    const config = await loadConfig(file);
    const { result } = await runProject(config, {
      runtime: {
        runAdapterScene: async (_config, scene) => fakeScene(scene.name, 'pass'),
      },
    });

    assert.equal(result.spec?.status, 'missing');
    assert.equal(result.spec?.enabled, true);
    assert.equal(result.verdict, 'needs_review');
    assert.ok(result.reasons.some((reason) => reason.startsWith('[规格]')));
  });
});

test('runProject：例外文件越界且不传 onProgress 时降级为 invalid', async () => {
  await withConfig(`project: run-targeted-exceptions
type: cli
cli:
  cwd: .
review_exceptions:
  enabled: true
  path: ../outside.json
${WEB_GATE}scenes:
  - name: idle
    actions: []
`, async (file) => {
    const config = await loadConfig(file);
    const { result } = await runProject(config, {
      runtime: {
        runAdapterScene: async (_config, scene) => fakeScene(scene.name, 'pass'),
      },
    });

    assert.equal(result.reviewExceptions?.status, 'invalid');
    assert.equal(result.reviewExceptions?.enabled, true);
    assert.match(result.reviewExceptions?.reason ?? '', /签名例外检查失败/);
    assert.equal(result.verdict, 'needs_review');
    assert.ok(result.reasons.some((reason) => reason.startsWith('[例外]')));
  });
});

test('runProject：因果假设抛错且不传 onProgress 时写全 error 结论', async () => {
  await withConfig(`project: run-targeted-causal-error
type: cli
cli:
  cwd: .
causal:
  enabled: true
  provider:
    name: local
    model: demo-model
${WEB_GATE}scenes:
  - name: idle
    actions: []
`, async (file) => {
    const config = await loadConfig(file);
    const { result } = await runProject(config, {
      runtime: {
        runAdapterScene: async (_config, scene) => fakeScene(scene.name, 'pass'),
        runCausal: async () => { throw new Error('causal boom'); },
      },
    });

    assert.equal(result.causal?.enabled, true);
    assert.equal(result.causal?.status, 'error');
    assert.equal(result.causal?.verdictImpact, 'needs_review');
    assert.equal(result.causal?.errors, 1);
    assert.match(result.causal?.reason ?? '', /因果假设内部错误：causal boom/);
    assert.equal(result.verdict, 'needs_review');
    assert.ok(result.reasons.includes('因果假设内部错误：causal boom'));
  });
});

test('runProject：因果假设仅列出 supported 假设标题', async () => {
  await withConfig(`project: run-targeted-causal-supported
type: cli
cli:
  cwd: .
causal:
  enabled: true
  provider:
    name: local
    model: demo-model
${WEB_GATE}scenes:
  - name: idle
    actions: []
`, async (file) => {
    const config = await loadConfig(file);
    const causal = {
      enabled: true,
      status: 'ran',
      startedAt: new Date(0).toISOString(),
      finishedAt: new Date(0).toISOString(),
      durationMs: 1,
      evidence: [],
      seams: [],
      hypotheses: [
        {
          id: 'H-1',
          title: '已支持假设',
          seam: 'api_contract',
          status: 'supported',
          badEvidence: 1,
          confidence: 'medium',
          severity: 'medium',
          systems: ['api'],
          evidence: ['OBS-1'],
          cause: '接口超时',
          prediction: '同场景出现空白',
        },
        {
          id: 'H-2',
          title: '已拒绝假设',
          seam: 'api_contract',
          status: 'unverified',
          badEvidence: 0,
          confidence: 'low',
          severity: 'low',
          systems: ['api'],
          evidence: [],
          cause: '无',
          prediction: '无',
        },
      ],
      rejected: [],
      calls: 0,
      errors: 0,
      inputTokens: 0,
      outputTokens: 0,
      totalTokens: 0,
      verdictImpact: 'needs_review',
      reasons: [],
    } as unknown as CausalResult;
    const { result } = await runProject(config, {
      runtime: {
        runAdapterScene: async (_config, scene) => fakeScene(scene.name, 'pass'),
        runCausal: async () => causal,
      },
    });

    assert.equal(result.verdict, 'needs_review');
    assert.ok(result.reasons.includes('跨系统因果假设需人工复核：已支持假设'));
    assert.ok(!result.reasons.some((reason) => reason.includes('已拒绝假设')));
  });
});

test('runProject：历史 Bug 写入失败且无原因时使用默认说明', async () => {
  await withConfig(`project: run-targeted-history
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
        launchBrowser: async () => browserWith(async () => fakeContext()),
        runExplorer: async () => fakeExplore(),
        updateBugHistory: async () => ({ status: 'error' } as unknown as NonNullable<RunResult['bugHistory']>),
      },
    });

    assert.equal(result.bugHistory?.status, 'error');
    assert.equal(result.verdict, 'blocked');
    assert.ok(result.reasons.includes('历史 Bug 写入失败'));
  });
});

test('runProject：适配器差异报告失败时打印固定告警且不影响结论', async () => {
  await withConfig(`project: run-targeted-diff-warn
type: cli
cli:
  cwd: .
${WEB_GATE}scenes:
  - name: idle
    actions: []
`, async (file) => {
    const config = await loadConfig(file);
    const warnings: string[] = [];
    const original = console.warn;
    console.warn = (message?: unknown) => { warnings.push(String(message)); };
    try {
      const { result } = await runProject(config, {
        runtime: {
          runAdapterScene: async (_config, scene) => fakeScene(scene.name, 'pass'),
          buildAdapterDiffReport: async () => { throw new Error('diff boom'); },
        },
      });

      assert.equal(result.verdict, 'pass');
      assert.equal(result.adapterDiff, undefined);
      assert.deepEqual(warnings, ['[适配器差异] 报告生成失败；本次运行结论不变。']);
    } finally {
      console.warn = original;
    }
  });
});
