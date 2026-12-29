import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Browser, BrowserContext } from 'playwright';

import { loadConfig } from '../src/config/load.js';
import { addException } from '../src/review-exceptions/engine.js';
import { approveSpec } from '../src/spec/engine.js';
import { runProject } from '../src/run.js';
import type {
  AdapterDiffReport,
  CausalResult,
  CheckResult,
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

function checkResult(
  id: string,
  status: CheckResult['status'],
  type: CheckResult['type'] = 'deterministic',
): CheckResult {
  return {
    id,
    type,
    source: 'deterministic',
    status,
    description: `检查-${id}`,
  } as unknown as CheckResult;
}

function fakeSecurityResult(): SecurityRunResult {
  return {
    schemaVersion: 'eyeguard.security/1',
    status: 'checked',
    mode: 'enforce',
    startedAt: new Date(0).toISOString(),
    finishedAt: new Date(0).toISOString(),
    durationMs: 1,
    target: 'http://127.0.0.1:1',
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
    reasons: [],
    verdictImpact: 'none',
    artifacts: { json: 'security.json', sarif: 'security.sarif' },
  } as unknown as SecurityRunResult;
}

const JOINT_CLI_YAML = `project: run-targeted-joint
type: api
api:
  base_url: http://127.0.0.1:1
cli:
  cwd: .
gate:
  allow_unknown: false
  require_all_checks_compiled: true
  coverage: {}
scenes: []
joint:
  enabled: true
  scenarios:
    - name: s-one
      channels:
        - name: cli
          type: cli
          scenes:
            - name: cli-idle
              actions:
                - exec:
                    name: noop
                    command: node -e "process.exit(0)"
              checks:
                - type: deterministic
                  expr: "execution('noop').exitCode === 0"
                  description: "CLI 通道通过"
        - name: api
          type: api
          scenes:
            - name: api-idle
              actions:
                - request:
                    name: ping
                    url: /ping
              checks:
                - type: protocol
                  expr: "request('ping').status === 200"
                  description: "API 通道通过"
      checks:
        - type: deterministic
          expr: "channels.cli.verdict === 'pass'"
          description: "CLI 通道通过"
`;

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
    assert.ok(!progress.some((message) => message.startsWith('录屏不可用')));
    // 录屏运行时会在场景结束后只清理 videos 目录（见 run.ts 的 rm 分支），不能误删运行目录。
    assert.equal(existsSync(path.join(runDir, 'videos')), false);
    assert.equal(existsSync(path.join(runDir, 'config.snapshot.yaml')), true);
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
    const videoSeen: Array<Record<string, unknown>> = [];
    const progress: string[] = [];
    const { result } = await runProject(config, {
      onProgress: (message) => progress.push(message),
      runtime: {
        resolveFfmpeg: async () => ({ path: 'ffmpeg', source: 'config' }),
        launchBrowser: async () => browserWith(async (options) => {
          optionsSeen.push(options);
          if (optionsSeen.length === 1) throw new Error('video context failed');
          return fakeContext();
        }),
        runScene: async (_config, _context, scene, _runDir, _runId, video) => {
          videoSeen.push(video as unknown as Record<string, unknown>);
          return { result: fakeScene(scene.name, 'pass'), currentAbs: null };
        },
      },
    });

    assert.equal(result.verdict, 'pass');
    assert.equal(optionsSeen.length, 2);
    assert.ok(optionsSeen[0]?.recordVideo);
    assert.equal(optionsSeen[1]?.recordVideo, undefined);
    assert.deepEqual(optionsSeen[1]?.viewport, { width: config.viewport.width, height: config.viewport.height });
    assert.equal(optionsSeen[1]?.reducedMotion, 'reduce');
    assert.equal(optionsSeen[1]?.locale, 'zh-CN');
    assert.deepEqual(videoSeen, [{
      enabled: false,
      reason: '录屏上下文创建失败：video context failed',
    }]);
    assert.ok(!progress.some((message) => message.startsWith('录屏不可用')));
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
    assert.deepEqual(result.explore?.coverage, result.coverage);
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

test('runProject：覆盖率多项缺失时按场景/检查类型/状态顺序完整列出', async () => {
  await withConfig(`project: run-targeted-coverage-many
type: cli
cli:
  cwd: .
gate:
  allow_unknown: false
  require_all_checks_compiled: true
  coverage:
    required_scenes:
      - ghost
      - phantom
    required_check_types:
      - protocol
      - metric
    required_states:
      - loading
      - ready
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
    assert.deepEqual(result.coverage.missingScenes, ['ghost', 'phantom']);
    assert.deepEqual(result.coverage.missingCheckTypes, ['protocol', 'metric']);
    assert.deepEqual(result.coverage.missingStates, ['loading', 'ready']);
    assert.equal(result.verdict, 'blocked');
    assert.deepEqual(result.reasons, [
      '覆盖率门禁未满足：缺少场景：ghost、phantom；缺少检查类型：protocol、metric；缺少状态：loading、ready',
    ]);
  });
});

test('runProject：game2d/game3d 浏览器通道记录实际浏览器而非 none', async () => {
  for (const [type, dimension] of [['game2d', '2d'], ['game3d', '3d']] as const) {
    await withConfig(`project: run-targeted-${type}
type: ${type}
base_url: http://127.0.0.1:1
engine:
  kind: custom
game:
  dimension: ${dimension}
baseline:
  require_approval: false
capture:
  stabilize: false
${WEB_GATE}scenes:
  - name: board
    actions: []
`, async (file) => {
      const config = await loadConfig(file);
      const { result } = await runProject(config, {
        runtime: {
          launchBrowser: async () => browserWith(async () => fakeContext()),
          runScene: async (_config, _context, scene) => ({ result: fakeScene(scene.name, 'pass'), currentAbs: null }),
        },
      });

      assert.equal(result.verdict, 'pass');
      assert.equal(result.environment.browser, config.browser);
      assert.deepEqual(result.scenes.map((scene) => scene.verdict), ['pass']);
    });
  }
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
    assert.deepEqual(result.reasons, [`[规格] ${result.spec?.reason}`]);
    assert.match(result.spec?.reason ?? '', /^未找到规格审批（/);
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
    assert.equal(
      result.reviewExceptions?.reason,
      '签名例外检查失败：review_exceptions.path 越出配置目录：../outside.json',
    );
    assert.equal(result.verdict, 'needs_review');
    assert.deepEqual(result.reasons, [`[例外] ${result.reviewExceptions?.reason}`]);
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
    assert.deepEqual(result.reasons, ['因果假设内部错误：causal boom']);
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
          title: '第二个支持原因',
          seam: 'api_contract',
          status: 'supported',
          badEvidence: 1,
          confidence: 'medium',
          severity: 'medium',
          systems: ['api'],
          evidence: ['OBS-2'],
          cause: '接口返回空数据',
          prediction: '同场景出现空白',
        },
        {
          id: 'H-3',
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
    assert.deepEqual(result.reasons, ['跨系统因果假设需人工复核：已支持假设；第二个支持原因']);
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

test('runProject：普通 web 运行传递禁用视频运行时、保留 videos 目录并关闭浏览器', async () => {
  await withConfig(`project: run-targeted-no-video
type: web
base_url: http://127.0.0.1:1
${WEB_GATE}scenes:
  - name: home
    actions: []
`, async (file) => {
    const config = await loadConfig(file);
    let browserClosed = 0;
    let videoSeen: unknown;
    const browser = {
      newContext: async () => fakeContext(),
      close: async () => { browserClosed += 1; },
    } as unknown as Browser;
    const { result, runDir } = await runProject(config, {
      runtime: {
        launchBrowser: async () => browser,
        runScene: async (_config, _context, scene, sceneRunDir, _runId, video) => {
          videoSeen = video;
          await mkdir(path.join(sceneRunDir, 'videos'), { recursive: true });
          await writeFile(path.join(sceneRunDir, 'videos', 'keep.txt'), 'x', 'utf8');
          return { result: fakeScene(scene.name, 'pass'), currentAbs: null };
        },
      },
    });

    assert.equal(result.verdict, 'pass');
    assert.equal(browserClosed, 1);
    assert.deepEqual(videoSeen, { enabled: false });
    assert.equal(existsSync(path.join(runDir, 'config.snapshot.yaml')), true);
    assert.equal(existsSync(path.join(runDir, 'videos', 'keep.txt')), true);
    assert.ok(!result.reasons.some((reason) => reason.includes('运行中断')));
  });
});

test('runProject：普通 web 场景异常且未传 onProgress 时不发生二次异常', async () => {
  await withConfig(`project: run-targeted-web-catch-silent
type: web
base_url: http://127.0.0.1:1
${WEB_GATE}scenes:
  - name: home
    actions: []
`, async (file) => {
    const config = await loadConfig(file);
    const { result } = await runProject(config, {
      runtime: {
        launchBrowser: async () => browserWith(async () => fakeContext()),
        runScene: async () => { throw new Error('web scene boom'); },
      },
    });

    assert.equal(result.verdict, 'blocked');
    assert.equal(result.scenes.length, 1);
    assert.match(result.scenes[0]?.error ?? '', /web scene boom/);
    assert.ok(!result.reasons.some((reason) => reason.includes('运行中断')));
  });
});

test('runProject：CLI 场景异常且未传 onProgress 时不发生二次异常', async () => {
  await withConfig(`project: run-targeted-cli-catch-silent
type: cli
cli:
  cwd: .
${WEB_GATE}scenes:
  - name: home
    actions: []
`, async (file) => {
    const config = await loadConfig(file);
    const { result } = await runProject(config, {
      runtime: {
        runAdapterScene: async () => { throw new Error('adapter scene boom'); },
      },
    });

    assert.equal(result.verdict, 'blocked');
    assert.equal(result.scenes.length, 1);
    assert.match(result.scenes[0]?.error ?? '', /adapter scene boom/);
    assert.ok(!result.reasons.some((reason) => reason.includes('运行中断')));
  });
});

test('runProject：start_command 输出启动进度且未配置时不调用启动器', async () => {
  await withConfig(`project: run-targeted-start-progress
type: api
api:
  base_url: http://127.0.0.1:1
start_command: node server.mjs
${WEB_GATE}scenes:
  - name: idle
    actions: []
`, async (file) => {
    const config = await loadConfig(file);
    const progress: string[] = [];
    let started = 0;
    let stopped = 0;
    const { result } = await runProject(config, {
      onProgress: (message) => progress.push(message),
      runtime: {
        startProjectServer: async () => {
          started += 1;
          return {
            logPath: path.join(path.dirname(file), 'server.log'),
            stop: async () => { stopped += 1; },
          };
        },
        runAdapterScene: async (_config, scene) => fakeScene(scene.name, 'pass'),
      },
    });

    assert.equal(result.verdict, 'pass');
    assert.equal(started, 1);
    assert.equal(stopped, 1);
    assert.ok(progress.includes('启动项目：node server.mjs'));
  });

  await withConfig(`project: run-targeted-no-start
type: web
base_url: http://127.0.0.1:1
${WEB_GATE}scenes:
  - name: home
    actions: []
`, async (file) => {
    const config = await loadConfig(file);
    let starts = 0;
    let ffmpegResolves = 0;
    const { result } = await runProject(config, {
      runtime: {
        startProjectServer: async () => { starts += 1; throw new Error('must not start'); },
        resolveFfmpeg: async () => { ffmpegResolves += 1; throw new Error('must not resolve'); },
        launchBrowser: async () => browserWith(async () => fakeContext()),
        runScene: async (_config, _context, scene) => ({ result: fakeScene(scene.name, 'pass'), currentAbs: null }),
      },
    });

    assert.equal(result.verdict, 'pass');
    assert.equal(starts, 0);
    assert.equal(ffmpegResolves, 0);
  });
});

test('runProject：exploreOnly 且 record.video=true 但 explorer.record_video=false 时不探测 ffmpeg', async () => {
  await withConfig(`project: run-targeted-explore-video-flag
type: web
base_url: http://127.0.0.1:1
record:
  video: true
explorer:
  enabled: true
  provider:
    name: local
    model: demo-model
scenes: []
`, async (file) => {
    const config = await loadConfig(file);
    let ffmpegResolves = 0;
    const { result } = await runProject(config, {
      exploreOnly: true,
      runtime: {
        resolveFfmpeg: async () => { ffmpegResolves += 1; throw new Error('must not resolve'); },
        launchBrowser: async () => browserWith(async () => fakeContext()),
        runExplorer: async () => fakeExplore({ verdict: 'pass' }),
      },
    });

    assert.equal(result.verdict, 'pass');
    assert.equal(ffmpegResolves, 0);
  });
});

test('runProject：录屏缺失且未传 onProgress 时仍正常结束', async () => {
  await withConfig(`project: run-targeted-video-missing-silent
type: web
base_url: http://127.0.0.1:1
record:
  video: true
${WEB_GATE}scenes:
  - name: home
    actions: []
`, async (file) => {
    const config = await loadConfig(file);
    const { result } = await runProject(config, {
      runtime: {
        resolveFfmpeg: async () => ({ source: 'missing', reason: 'no ffmpeg' }),
        launchBrowser: async () => browserWith(async () => fakeContext()),
        runScene: async (_config, _context, scene) => ({ result: fakeScene(scene.name, 'pass'), currentAbs: null }),
      },
    });

    assert.equal(result.verdict, 'pass');
    assert.ok(!result.reasons.some((reason) => reason.includes('运行中断')));
  });
});

test('runProject：桌面录屏解析 ffmpeg 且桌面场景进度完整', async () => {
  await withConfig(`project: run-targeted-desktop-video
type: desktop
desktop:
  window_title: demo
record:
  video: true
${WEB_GATE}scenes:
  - name: home
    actions:
      - wait_ms: 1
`, async (file) => {
    const config = await loadConfig(file);
    const progress: string[] = [];
    let resolved = 0;
    let desktopExplorerCalls = 0;
    let videoSeen: unknown;
    const { result } = await runProject(config, {
      onProgress: (message) => progress.push(message),
      runtime: {
        resolveFfmpeg: async () => {
          resolved += 1;
          return { path: 'ffmpeg', source: 'config' };
        },
        runDesktopExplorer: async () => {
          desktopExplorerCalls += 1;
          throw new Error('must not run desktop explorer');
        },
        runDesktopScene: async (_config, scene, _runDir, _runId, video) => {
          videoSeen = video;
          return fakeScene(scene.name, 'pass');
        },
      },
    });

    assert.equal(result.verdict, 'pass');
    assert.equal(resolved, 1);
    assert.equal(desktopExplorerCalls, 0);
    assert.deepEqual(videoSeen, { enabled: true, ffmpegPath: 'ffmpeg' });
    assert.ok(progress.some((message) => message.startsWith('使用 ') && message.endsWith('（连接桌面窗口）')));
    assert.ok(progress.includes('运行场景：home'));
    assert.ok(progress.includes('场景 home：可发布'));
    assert.ok(!progress.some((message) => message.startsWith('录屏不可用')));
  });
});

test('runProject：桌面探索成功且未传 onProgress 不抛错并传递完整选项', async () => {
  await withConfig(`project: run-targeted-desktop-silent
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
    let desktopOptions: Record<string, unknown> | undefined;
    const { result } = await runProject(config, {
      exploreOnly: true,
      runtime: {
        runDesktopExplorer: async (_config, _runDir, options) => {
          desktopOptions = options as unknown as Record<string, unknown>;
          return fakeExplore({ adapter: 'desktop' });
        },
      },
    });

    assert.equal(result.verdict, 'pass');
    assert.equal(result.explore?.adapter, 'desktop');
    assert.equal(typeof desktopOptions?.runId, 'string');
    assert.equal(desktopOptions?.budgetOverride, undefined);
    assert.deepEqual(desktopOptions?.video, { enabled: false });
    assert.equal(desktopOptions?.onProgress, undefined);
  });
});

test('runProject：桌面场景异常时输出精确进度', async () => {
  await withConfig(`project: run-targeted-desktop-progress
type: desktop
desktop:
  window_title: demo
${WEB_GATE}scenes:
  - name: home
    actions:
      - wait_ms: 1
  - name: broken
    actions:
      - wait_ms: 1
`, async (file) => {
    const config = await loadConfig(file);
    const progress: string[] = [];
    const { result } = await runProject(config, {
      onProgress: (message) => progress.push(message),
      runtime: {
        runDesktopScene: async (_config, scene) => {
          if (scene.name === 'broken') throw new Error('desktop progress boom');
          return fakeScene(scene.name, 'pass');
        },
      },
    });

    assert.equal(result.verdict, 'blocked');
    assert.ok(progress.includes('运行场景：broken'));
    assert.ok(progress.includes('场景 broken：阻断（内部错误）'));
  });
});

test('runProject：web 探索成功未传 onProgress 不抛错，异常时输出精确进度', async () => {
  await withConfig(`project: run-targeted-explore-silent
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
        runExplorer: async () => fakeExplore({ verdict: 'pass' }),
      },
    });

    assert.equal(result.verdict, 'pass');
    assert.deepEqual(result.explore?.coverage, result.coverage);
  });

  await withConfig(`project: run-targeted-explore-progress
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
    const progress: string[] = [];
    const { result } = await runProject(config, {
      exploreOnly: true,
      onProgress: (message) => progress.push(message),
      runtime: {
        launchBrowser: async () => browserWith(async () => fakeContext()),
        runExplorer: async () => { throw new Error('explore progress boom'); },
      },
    });

    assert.equal(result.verdict, 'needs_review');
    assert.ok(progress.includes('自主探索：内部错误'));
  });
});

test('runProject：探索录屏缺失且 blocked 结论保持阻断', async () => {
  await withConfig(`project: run-targeted-explore-blocked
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
    const { result } = await runProject(config, {
      exploreOnly: true,
      runtime: {
        resolveFfmpeg: async () => ({ path: 'ffmpeg', source: 'config' }),
        launchBrowser: async () => browserWith(async () => fakeContext()),
        runExplorer: async () => fakeExplore({ verdict: 'blocked' }),
      },
    });

    assert.equal(result.explore?.verdict, 'blocked');
    assert.equal(result.explore?.recording?.status, 'error');
    assert.equal(result.explore?.recording?.reason, '探索未产出录屏');
    assert.equal(result.verdict, 'blocked');
  });
});

test('runProject：安全审查非 api 使用顶层 base_url 且未传 onProgress 不抛错', async () => {
  await withConfig(`project: run-targeted-security-target
type: web
base_url: http://127.0.0.1:1
security:
  enabled: true
  required_scanners: []
${WEB_GATE}scenes:
  - name: home
    actions: []
`, async (file) => {
    const config = await loadConfig(file);
    (config as unknown as { api: { baseUrl?: string } }).api.baseUrl = 'http://wrong.example:9';
    let targetSeen: unknown;
    const { result } = await runProject(config, {
      runtime: {
        launchBrowser: async () => browserWith(async () => fakeContext()),
        runScene: async (_config, _context, scene) => ({ result: fakeScene(scene.name, 'pass'), currentAbs: null }),
        runSecurityReview: async (_config, options) => {
          targetSeen = (options as unknown as Record<string, unknown>).target;
          return fakeSecurityResult();
        },
      },
    });

    assert.equal(targetSeen, 'http://127.0.0.1:1');
    assert.equal(result.verdict, 'pass');
    assert.ok(result.security);
  });
});

test('runProject：规格审批通过时保持可发布并输出精确进度', async () => {
  await withConfig(`project: run-targeted-spec-approved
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
    await approveSpec(config, { approvedBy: 'alice' });
    const progress: string[] = [];
    const { result } = await runProject(config, {
      onProgress: (message) => progress.push(message),
      runtime: {
        runAdapterScene: async (_config, scene) => fakeScene(scene.name, 'pass'),
      },
    });

    assert.equal(result.verdict, 'pass');
    assert.equal(result.spec?.status, 'approved');
    assert.ok(progress.includes('验证规格：approved'));
  });
});

test('runProject：规格变更时进度列出全部变更分区', async () => {
  await withConfig(`project: run-targeted-spec-changed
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
    await approveSpec(config, { approvedBy: 'alice' });
    config.viewport = { ...config.viewport, width: config.viewport.width - 1 };
    config.diff = { ...config.diff, pixelThreshold: config.diff.pixelThreshold + 0.01 };
    const progress: string[] = [];
    const { result } = await runProject(config, {
      onProgress: (message) => progress.push(message),
      runtime: {
        runAdapterScene: async (_config, scene) => fakeScene(scene.name, 'pass'),
      },
    });

    assert.equal(result.verdict, 'needs_review');
    assert.ok((result.spec?.changedSections.length ?? 0) >= 2);
    assert.ok(result.spec?.changedSections.includes('project'));
    assert.ok(result.spec?.changedSections.includes('diff'));
    const expected = `验证规格：${result.spec?.status}（变更：${result.spec?.changedSections.join('、')}）`;
    assert.ok(progress.includes(expected));
  });
});

test('runProject：未配置例外文件时输出精确进度且无联合场景不提前抛错', async () => {
  await withConfig(`project: run-targeted-exception-none
type: cli
cli:
  cwd: .
review_exceptions:
  enabled: true
${WEB_GATE}scenes:
  - name: idle
    actions: []
`, async (file) => {
    const config = await loadConfig(file);
    const progress: string[] = [];
    const { result } = await runProject(config, {
      onProgress: (message) => progress.push(message),
      runtime: {
        runAdapterScene: async (_config, scene) => fakeScene(scene.name, 'pass'),
      },
    });

    assert.equal(result.verdict, 'pass');
    assert.equal(result.reviewExceptions?.status, 'none');
    assert.deepEqual(result.reviewExceptions?.applied, []);
    assert.ok(progress.includes('签名例外：none'));
  });
});

test('runProject：有效签名例外关闭场景时输出关闭数量且保持可发布', async () => {
  await withConfig(`project: run-targeted-exception-applied
type: cli
cli:
  cwd: .
review_exceptions:
  enabled: true
${WEB_GATE}scenes:
  - name: home
    actions: []
`, async (file) => {
    const config = await loadConfig(file);
    await addException(config, {
      unit: 'home',
      code: 'vision-unavailable',
      reason: '测试例外',
      approvedBy: 'alice',
      expiresAt: new Date(Date.now() + 60000).toISOString(),
    });
    const progress: string[] = [];
    const { result } = await runProject(config, {
      onProgress: (message) => progress.push(message),
      runtime: {
        runAdapterScene: async (_config, scene) => ({
          ...fakeScene(scene.name, 'needs_review'),
          reasons: ['存在 1 个无法评估的视觉检查项且 gate.allow_unknown=false'],
        }),
      },
    });

    assert.equal(result.verdict, 'pass');
    assert.equal(result.scenes[0]?.verdict, 'pass');
    assert.equal(result.reviewExceptions?.status, 'applied');
    assert.equal(result.reviewExceptions?.applied.length, 1);
    assert.ok(progress.includes('签名例外：applied（关闭 1 项）'));
  });
});

test('runProject：共识冲突按场景回写判定与原因且进度统计准确', async () => {
  await withConfig(`project: run-targeted-consensus-multi
type: cli
cli:
  cwd: .
${WEB_GATE}consensus:
  enabled: true
  on_conflict: needs_review
  groups:
    - id: g
      detectors:
        - scene: one
          check: c1
        - scene: two
          check: c2
scenes:
  - name: one
    actions: []
  - name: two
    actions: []
`, async (file) => {
    const config = await loadConfig(file);
    const conflictReason = '多检测器共识冲突「g」：check@one:one#c1=pass，check@two:two#c2=fail';
    const progress: string[] = [];
    const { result } = await runProject(config, {
      onProgress: (message) => progress.push(message),
      runtime: {
        runAdapterScene: async (_config, scene) => {
          if (scene.name === 'one') {
            const first = fakeScene('one', 'pass');
            first.checks.push(checkResult('c1', 'pass'));
            first.reasons = [conflictReason];
            return first;
          }
          const second = fakeScene('two', 'pass');
          second.checks.push(checkResult('c2', 'fail'));
          return second;
        },
      },
    });

    assert.ok(progress.includes('多检测器共识：0 通过 / 0 失败 / 1 冲突 / 0 证据不完整'));
    assert.equal(result.consensus?.verdictImpact, 'needs_review');
    assert.equal(result.verdict, 'needs_review');
    assert.equal(result.scenes[0]?.verdict, 'needs_review');
    assert.equal(result.scenes[1]?.verdict, 'needs_review');
    assert.equal(result.scenes[0]?.reasons.filter((reason) => reason === conflictReason).length, 1);
    assert.ok(result.scenes[1]?.reasons.includes(conflictReason));
  });
});

test('runProject：联合检查失败写入结果原因并计入覆盖率', async () => {
  await withConfig(`project: run-targeted-joint-check
type: api
api:
  base_url: http://127.0.0.1:1
cli:
  cwd: .
gate:
  allow_unknown: false
  require_all_checks_compiled: true
  coverage:
    required_check_types:
      - deterministic
scenes: []
joint:
  enabled: true
  scenarios:
    - name: s-one
      channels:
        - name: cli
          type: cli
          scenes:
            - name: cli-idle
              actions:
                - exec:
                    name: noop
                    command: node -e "process.exit(0)"
              checks:
                - type: deterministic
                  expr: "execution('noop').exitCode === 0"
                  description: "CLI 通道通过"
        - name: api
          type: api
          scenes:
            - name: api-idle
              actions:
                - request:
                    name: ping
                    url: /ping
              checks:
                - type: protocol
                  expr: "request('ping').status === 200"
                  description: "API 通道通过"
      checks:
        - type: deterministic
          expr: "channels.cli.verdict === 'blocked'"
          description: "故意失败"
`, async (file) => {
    const config = await loadConfig(file);
    const { result } = await runProject(config);

    assert.equal(result.verdict, 'blocked');
    assert.equal(result.coverage.passed, true);
    assert.deepEqual(result.coverage.coveredCheckTypes, ['deterministic']);
    assert.equal(result.summary.jointChecks, 1);
    assert.ok(result.joint?.scenarios[0]?.reasons.some((reason) => reason.startsWith('联合检查「故意失败」失败')));
    assert.ok(result.reasons.some((reason) => reason.startsWith('[联合 s-one] 联合检查')));
  });
});

test('runProject：联合模式按名称筛选场景、透传内部错误并按通道类型计算环境浏览器', async () => {
  await withConfig(JOINT_CLI_YAML, async (file) => {
    const config = await loadConfig(file);
    const { result } = await runProject(config, { exploreOnly: true, sceneName: 's-one' });

    assert.ok(result.reasons.includes('联合场景暂不支持自主探索；请移除 --explore'));
    assert.ok(!result.reasons.includes('找不到联合场景：s-one'));
    assert.ok(!result.reasons.includes('没有可运行的联合场景'));
  });

  await withConfig(JOINT_CLI_YAML, async (file) => {
    const config = await loadConfig(file);
    config.joint.scenarios = [
      { name: 'bad', channels: [{ name: 'cli', type: 'cli', scenes: null }], checks: [] },
    ] as unknown as typeof config.joint.scenarios;
    const { result } = await runProject(config);

    assert.equal(result.verdict, 'blocked');
    assert.ok(result.reasons.some((reason) => reason.startsWith('联合场景「bad」内部错误')));
  });

  await withConfig(JOINT_CLI_YAML, async (file) => {
    const baseConfig = await loadConfig(file);
    const cases: Array<{ scenarios: unknown[]; expected: string | null }> = [
      { scenarios: [{ name: 's', channels: [{ type: 'web' }, { type: 'api' }] }], expected: baseConfig.browser },
      { scenarios: [{ name: 's', channels: [{ type: 'game2d' }, { type: 'api' }] }], expected: baseConfig.browser },
      { scenarios: [{ name: 's', channels: [{ type: 'game3d' }, { type: 'api' }] }], expected: baseConfig.browser },
      { scenarios: [{ name: 's', channels: [{ type: 'api' }] }], expected: 'none' },
      {
        scenarios: [
          { name: 'a', channels: [{ type: 'web' }] },
          { name: 'b', channels: [{ type: 'api' }] },
        ],
        expected: baseConfig.browser,
      },
    ];
    for (const testCase of cases) {
      const config = {
        ...baseConfig,
        joint: {
          ...baseConfig.joint,
          scenarios: testCase.scenarios,
        },
      } as unknown as typeof baseConfig;
      const { result } = await runProject(config, { exploreOnly: true });
      assert.equal(result.environment.browser, testCase.expected);
    }
  });
});

test('runProject：因果假设未启用不调用运行器，运行无影响分支不改变判定', async () => {
  await withConfig(`project: run-targeted-causal-disabled
type: cli
cli:
  cwd: .
${WEB_GATE}scenes:
  - name: idle
    actions: []
`, async (file) => {
    const config = await loadConfig(file);
    let causalCalls = 0;
    const { result } = await runProject(config, {
      runtime: {
        runAdapterScene: async (_config, scene) => fakeScene(scene.name, 'pass'),
        runCausal: async () => {
          causalCalls += 1;
          throw new Error('causal must not run');
        },
      },
    });

    assert.equal(causalCalls, 0);
    assert.equal(result.verdict, 'pass');
  });

  await withConfig(`project: run-targeted-causal-none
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
    const progress: string[] = [];
    const causal = {
      enabled: true,
      status: 'ran',
      startedAt: new Date(0).toISOString(),
      finishedAt: new Date(0).toISOString(),
      durationMs: 1,
      evidence: [],
      seams: [],
      hypotheses: [],
      rejected: [],
      calls: 0,
      errors: 0,
      inputTokens: 0,
      outputTokens: 0,
      totalTokens: 0,
      verdictImpact: 'none',
      reasons: [],
    } as unknown as CausalResult;
    const { result } = await runProject(config, {
      onProgress: (message) => progress.push(message),
      runtime: {
        runAdapterScene: async (_config, scene) => fakeScene(scene.name, 'pass'),
        runCausal: async () => causal,
      },
    });

    assert.equal(result.verdict, 'pass');
    assert.ok(progress.includes('开始跨系统因果假设'));
  });
});

test('runProject：因果假设 error 缺少原因时使用默认说明，且不降低已阻断结论', async () => {
  await withConfig(`project: run-targeted-causal-error-no-reason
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
      status: 'error',
      provider: { name: 'local', model: 'demo-model' },
      startedAt: new Date(0).toISOString(),
      finishedAt: new Date(0).toISOString(),
      durationMs: 0,
      evidence: [],
      seams: [],
      hypotheses: [],
      rejected: [],
      calls: 0,
      errors: 1,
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
    assert.ok(result.reasons.includes('因果假设生成失败'));
  });

  await withConfig(`project: run-targeted-causal-blocked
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
      provider: { name: 'local', model: 'demo-model' },
      startedAt: new Date(0).toISOString(),
      finishedAt: new Date(0).toISOString(),
      durationMs: 1,
      evidence: [],
      seams: [],
      hypotheses: [{
        id: 'H-001',
        status: 'supported',
        title: '根因假设',
        seam: 'api_contract',
        badEvidence: 1,
        confidence: 'medium',
        severity: 'medium',
        systems: ['api'],
        evidence: ['OBS-001'],
        cause: '根因',
        prediction: '预测',
      }],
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
        runAdapterScene: async (_config, scene) => fakeScene(scene.name, 'blocked'),
        runCausal: async () => causal,
      },
    });

    assert.equal(result.verdict, 'blocked');
    assert.ok(result.reasons.includes('跨系统因果假设需人工复核：根因假设'));
  });
});

test('runProject：风险预算多项超限时完整列出原因', async () => {
  await withConfig(`project: run-targeted-risk-multi
type: cli
cli:
  cwd: .
gate:
  allow_unknown: false
  require_all_checks_compiled: true
  coverage: {}
  risk_budget:
    max_deterministic_failures: 0
    max_unknown: 0
scenes:
  - name: idle
    actions: []
`, async (file) => {
    const config = await loadConfig(file);
    const { result } = await runProject(config, {
      runtime: {
        runAdapterScene: async (_config, scene) => {
          const value = fakeScene(scene.name, 'pass');
          value.checks.push(checkResult('c1', 'fail'), checkResult('c2', 'unknown'));
          return value;
        },
      },
    });

    assert.equal(result.verdict, 'blocked');
    assert.ok(result.reasons.includes('风险预算熔断：确定性失败 1 超过风险预算 0；unknown 1 超过风险预算 0'));
  });
});

test('runProject：覆盖率仅缺少场景时原因不包含状态项', async () => {
  await withConfig(`project: run-targeted-coverage-scenes-only
type: cli
cli:
  cwd: .
gate:
  allow_unknown: false
  require_all_checks_compiled: true
  coverage:
    required_scenes:
      - ghost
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

    assert.equal(result.verdict, 'blocked');
    assert.deepEqual(result.coverage.missingScenes, ['ghost']);
    assert.deepEqual(result.coverage.missingStates, []);
    assert.deepEqual(result.reasons, ['覆盖率门禁未满足：缺少场景：ghost']);
  });
});

test('runProject：web 探索允许混沌且不触发桌面混沌限制', async () => {
  await withConfig(`project: run-targeted-web-chaos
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
    const progress: string[] = [];
    const { result } = await runProject(config, {
      exploreOnly: true,
      chaos: true,
      onProgress: (message) => progress.push(message),
      runtime: {
        launchBrowser: async () => browserWith(async () => fakeContext()),
        runExplorer: async () => fakeExplore(),
      },
    });

    assert.equal(result.verdict, 'pass');
    assert.equal(result.explore?.status, 'ran');
    assert.ok(!result.reasons.some((reason) => reason.includes('桌面探索暂不支持混沌探索')));
    assert.ok(!progress.includes('配置存在致命错误，跳过场景执行'));
  });
});

test('runProject：非浏览器类型即使 record.video=true 也不解析 ffmpeg', async () => {
  await withConfig(`project: run-targeted-api-video
type: api
api:
  base_url: http://127.0.0.1:1
${WEB_GATE}scenes:
  - name: idle
    actions: []
`, async (file) => {
    const config = await loadConfig(file);
    // 绕过配置加载器的适配器限制，验证 runProject 自身的防御性判断。
    config.record = { ...config.record, video: true };
    let resolveCalls = 0;
    let runCalls = 0;
    const { result } = await runProject(config, {
      runtime: {
        resolveFfmpeg: async () => {
          resolveCalls += 1;
          throw new Error('ffmpeg should not resolve');
        },
        runAdapterScene: async (_config, scene) => {
          runCalls += 1;
          return fakeScene(scene.name, 'pass');
        },
      },
    });

    assert.equal(resolveCalls, 0);
    assert.equal(runCalls, 1);
    assert.equal(result.verdict, 'pass');
  });
});

test('runProject：联合检查失败即使通道场景通过也影响总体判定', async () => {
  const server = createServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ ok: true }));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  try {
    await withConfig(`project: run-targeted-joint-check-isolated
type: api
api:
  base_url: http://127.0.0.1:${port}
cli:
  cwd: .
${WEB_GATE}scenes: []
joint:
  enabled: true
  scenarios:
    - name: s-one
      channels:
        - name: api
          type: api
          scenes:
            - name: api-idle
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
            - name: cli-idle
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
          expr: "channels.api.verdict === 'blocked'"
          description: "故意失败"
`, async (file) => {
      const config = await loadConfig(file);
      const { result } = await runProject(config);

      assert.equal(result.scenes.length, 2);
      assert.ok(result.scenes.every((scene) => scene.verdict === 'pass'));
      assert.equal(result.joint?.scenarios[0]?.verdict, 'blocked');
      assert.equal(result.verdict, 'blocked');
      assert.ok(result.reasons.some((reason) => reason.startsWith('[联合 s-one]')));
      assert.ok(result.reasons.some((reason) => reason.includes('联合检查「故意失败」失败')));
    });
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  }
});

test('runProject：联合 web 通道通过注入运行器执行并传递关闭录屏选项', async () => {
  await withConfig(`project: run-targeted-joint-web
type: web
base_url: http://127.0.0.1:1
cli:
  cwd: .
${WEB_GATE}scenes: []
joint:
  enabled: true
  scenarios:
    - name: s-web
      channels:
        - name: web
          type: web
          scenes:
            - name: web-idle
              actions: []
        - name: cli
          type: cli
          scenes:
            - name: cli-idle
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
          expr: "channels.web.verdict === 'pass'"
          description: "Web 通道通过"
`, async (file) => {
    const config = await loadConfig(file);
    const context = fakeContext();
    const seen: Array<{
      channelType: string;
      scene: string;
      context: unknown;
      runDir: string;
      runId: string;
      video: unknown;
    }> = [];
    const { result } = await runProject(config, {
      runtime: {
        launchBrowser: async () => browserWith(async () => context),
        runScene: async (channelConfig, sceneContext, scene, runDir, runId, video) => {
          seen.push({
            channelType: channelConfig.type,
            scene: scene.name,
            context: sceneContext,
            runDir,
            runId,
            video,
          });
          return { result: fakeScene(scene.name, 'pass'), currentAbs: null };
        },
      },
    });

    assert.equal(seen.length, 1);
    assert.equal(seen[0]?.channelType, 'web');
    assert.equal(seen[0]?.scene, 'web-idle');
    assert.equal(seen[0]?.context, context);
    assert.equal(typeof seen[0]?.runId, 'string');
    assert.equal(typeof seen[0]?.runDir, 'string');
    assert.deepEqual(seen[0]?.video, { enabled: false });
    assert.equal(result.verdict, 'pass');
    assert.equal(result.joint?.scenarios[0]?.verdict, 'pass');
  });
});

function reviewCoverageYaml(input: { check: string; onGap: 'blocked' | 'needs_review'; requireApproval?: boolean }): string {
  return `project: run-targeted-review-coverage
type: web
base_url: http://127.0.0.1:1
${WEB_GATE}review_coverage:
  enabled: true
  template: false
  on_gap: ${input.onGap}
${input.requireApproval ? '  require_spec_approval: true\n' : ''}  requirements:
    - id: REQ-ONE
      description: 审查项一
      category: functional
      scenes: [home]
      check_types: [protocol]
      checks: ["${input.check}"]
scenes:
  - name: home
    actions: []
`;
}

test('runProject：审查覆盖与完备性门禁通过/未通过、规格审批未通过原因与进度可见', async () => {
  const runWithChecks = async (
    yaml: string,
    checks: CheckResult[],
  ): Promise<{ result: RunResult; progress: string[] }> => {
    let captured: { result: RunResult; progress: string[] } | undefined;
    await withConfig(yaml, async (file) => {
      const config = await loadConfig(file);
      const progress: string[] = [];
      const { result } = await runProject(config, {
        onProgress: (message) => progress.push(message),
        runtime: {
          launchBrowser: async () => browserWith(async () => fakeContext()),
          runScene: async (_config, _context, scene) => ({
            result: { ...fakeScene(scene.name, 'pass'), checks },
            currentAbs: null,
          }),
        },
      });
      captured = { result, progress };
    });
    assert.ok(captured);
    return captured!;
  };

  const coveredCheck = { ...checkResult('c1', 'pass', 'protocol'), expr: 'true', evaluated: true, detail: 'evaluated' } as CheckResult;
  const covered = await runWithChecks(reviewCoverageYaml({ check: 'c1', onGap: 'blocked' }), [coveredCheck]);
  assert.equal(covered.result.verdict, 'pass');
  assert.equal(covered.result.reviewCoverage?.passed, true);
  assert.equal(covered.result.reviewCompleteness?.passed, true);
  assert.ok(covered.progress.some((line) => line.includes('审查覆盖矩阵：覆盖 1/1')));
  assert.ok(!covered.result.reasons.some((line) => line.includes('审查覆盖矩阵未通过')));

  const gap = await runWithChecks(reviewCoverageYaml({ check: 'missing-check', onGap: 'needs_review' }), [coveredCheck]);
  assert.equal(gap.result.verdict, 'needs_review');
  assert.equal(gap.result.reviewCoverage?.passed, false);
  assert.equal(gap.result.reviewCompleteness?.passed, false);
  assert.ok(gap.progress.some((line) => line.includes('审查覆盖矩阵：覆盖 0/1') && line.includes('缺口') && line.includes('REQ-ONE')));
  assert.ok(gap.progress.some((line) => line.includes('审查完备性门禁：未通过')));
  assert.ok(gap.result.reasons.some((line) => line.includes('审查覆盖矩阵未通过') && line.includes('REQ-ONE')));
  assert.ok(gap.result.reasons.some((line) => line.includes('审查完备性门禁未通过')));

  const approval = await runWithChecks(`project: run-targeted-review-coverage
type: web
base_url: http://127.0.0.1:1
${WEB_GATE}review_coverage:
  enabled: true
  template: false
  on_gap: needs_review
  require_spec_approval: true
  requirements: []
scenes:
  - name: home
    actions: []
`, [coveredCheck]);
  assert.equal(approval.result.verdict, 'needs_review');
  assert.equal(approval.result.reviewCoverage?.passed, false);
  assert.equal(approval.result.reviewCoverage?.missing.length, 0);
  assert.equal(approval.result.reviewCoverage?.approval?.passed, false);
  assert.ok(approval.result.reasons.some((line) => line.includes('审查覆盖矩阵未通过') && line.includes('未声明任何审查项') && line.includes('规格未审批（missing）')));
});
