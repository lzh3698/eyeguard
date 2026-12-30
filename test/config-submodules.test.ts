import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { ConfigError } from '../src/config/primitives.js';
import { loadConfig } from '../src/config/load.js';
import { parsePricing, parseOpenAiProvider } from '../src/config/vision-provider.js';
import {
  parseViewport,
  parseIgnoreRegions,
  parseBaseline,
  parseDiff,
  parseCapture,
  parseRecord,
  parseTemporal,
  parseTemporalTimeline,
  parseEngine,
} from '../src/config/web.js';
import {
  validateSceneName,
  parseScene,
  projectTypeFromString,
  rawSection,
  validateTemplateScenes,
  validateAdapterScenes,
} from '../src/config/scenes.js';
import {
  parseVision,
  parseCriticDesignRules,
  parseCritic,
  parseChaos,
  parseStrategyMigration,
  parseExplorer,
  parseCausal,
} from '../src/config/vision.js';
import {
  emptyJoint,
  parseConsensus,
  parseSpec,
  parseReviewExceptions,
  parseJointExtracts,
  validatePageBaseUrl,
  buildJointChannelConfig,
  collectTemplateNames,
  parseJoint,
} from '../src/config/joint.js';
import type {
  ActionConfig,
  CheckConfig,
  Config,
  ProjectType,
  SceneConfig,
  TemplateConfig,
  VisionProviderConfig,
} from '../src/types.js';

function expectConfigError(fn: () => unknown, pattern: RegExp): void {
  assert.throws(fn, (err: unknown) => {
    assert.ok(err instanceof ConfigError, `应抛出 ConfigError，实际为 ${String(err)}`);
    assert.match((err as Error).message, pattern);
    return true;
  });
}

function scene(over: Partial<SceneConfig> = {}): SceneConfig {
  return { name: 'sample', actions: [], checks: [], ...over };
}

const act = (action: Record<string, unknown>): ActionConfig => action as unknown as ActionConfig;
const chk = (check: Record<string, unknown>): CheckConfig => check as CheckConfig;
const tpl = (template: Record<string, unknown>): TemplateConfig => template as unknown as TemplateConfig;

test('配置子模块 vision-provider：价格缺省、合法与非法输入', () => {
  assert.equal(parsePricing(undefined, 'p'), undefined);
  assert.equal(parsePricing(null, 'p'), undefined);
  assert.deepEqual(parsePricing({ input_per_million: 1, output_per_million: 2 }, 'p'), {
    inputPerMillion: 1,
    outputPerMillion: 2,
  });
  expectConfigError(() => parsePricing([], 'p'), /p 必须是对象/);
  expectConfigError(() => parsePricing({ input_per_million: 'x', output_per_million: 1 }, 'p'), /input_per_million 必须是数字/);
  expectConfigError(() => parsePricing({ input_per_million: 1 }, 'p'), /output_per_million 必须是数字/);
  expectConfigError(() => parsePricing({ input_per_million: -1, output_per_million: 1 }, 'p'), /单价不能为负数/);
});

test('配置子模块 vision-provider：OpenAI 兼容端点缺省与全字段', () => {
  const minimal = parseOpenAiProvider({ name: 'm', model: 'gpt' }, 'provider');
  assert.deepEqual(minimal, {
    name: 'm',
    kind: 'openai-compatible',
    model: 'gpt',
    baseUrl: 'https://openrouter.ai/api/v1',
    apiKeyEnv: undefined,
    timeoutMs: 60000,
    maxTokens: 1200,
    temperature: 0,
    pricing: undefined,
  });
  const full = parseOpenAiProvider({
    kind: 'openai-compatible',
    name: 'm',
    model: 'gpt',
    base_url: 'http://127.0.0.1:8080/v1',
    api_key_env: 'KEY',
    timeout_ms: 1000,
    max_tokens: 1,
    temperature: 2,
    pricing: { input_per_million: 0, output_per_million: 0 },
  }, 'provider');
  assert.equal(full.baseUrl, 'http://127.0.0.1:8080/v1');
  assert.equal(full.apiKeyEnv, 'KEY');
  assert.equal(full.timeoutMs, 1000);
  assert.equal(full.maxTokens, 1);
  assert.equal(full.temperature, 2);
  assert.deepEqual(full.pricing, { inputPerMillion: 0, outputPerMillion: 0 });
});

test('配置子模块 vision-provider：非法 kind、URL、温度与范围', () => {
  expectConfigError(() => parseOpenAiProvider({ kind: 'anthropic', name: 'm', model: 'm' }, 'p'), /kind 目前只支持/);
  expectConfigError(() => parseOpenAiProvider({ name: 'm', model: 'm', base_url: 'ftp://x' }, 'p'), /必须是合法的 http\(s\) URL/);
  expectConfigError(() => parseOpenAiProvider({ name: 'm', model: 'm', base_url: 'not a url' }, 'p'), /必须是合法的 http\(s\) URL/);
  expectConfigError(() => parseOpenAiProvider({ name: 'm', model: 'm', temperature: -0.1 }, 'p'), /temperature 必须在 0~2/);
  expectConfigError(() => parseOpenAiProvider({ name: 'm', model: 'm', temperature: 2.1 }, 'p'), /temperature 必须在 0~2/);
  expectConfigError(() => parseOpenAiProvider({ name: 'm', model: 'm', timeout_ms: 999 }, 'p'), /timeout_ms 必须是/);
  expectConfigError(() => parseOpenAiProvider({ name: 'm', model: 'm', timeout_ms: 300001 }, 'p'), /timeout_ms 必须是/);
  expectConfigError(() => parseOpenAiProvider({ name: 'm', model: 'm', max_tokens: 0 }, 'p'), /max_tokens 必须是/);
  expectConfigError(() => parseOpenAiProvider({ name: 'm', model: 'm', max_tokens: 64001 }, 'p'), /max_tokens 必须是/);
  expectConfigError(() => parseOpenAiProvider({ name: '', model: 'm' }, 'p'), /name 必须是非空字符串/);
  expectConfigError(() => parseOpenAiProvider({ name: 'm' }, 'p'), /model 必须是非空字符串/);
});

test('配置子模块 web：viewport 与忽略区域', () => {
  assert.deepEqual(parseViewport(undefined), { width: 1280, height: 720 });
  assert.deepEqual(parseViewport(null), { width: 1280, height: 720 });
  assert.deepEqual(parseViewport({}), { width: 1280, height: 720 });
  assert.deepEqual(parseViewport({ width: 320, height: 240 }), { width: 320, height: 240 });
  expectConfigError(() => parseViewport(8), /viewport 必须是对象/);
  expectConfigError(() => parseViewport({ width: 319 }), /viewport.width 必须是/);
  expectConfigError(() => parseViewport({ height: 10001 }), /viewport.height 必须是/);

  assert.deepEqual(parseIgnoreRegions(undefined), []);
  assert.deepEqual(parseIgnoreRegions(null), []);
  assert.deepEqual(parseIgnoreRegions([{ name: 'n', x: 0, y: 0, width: 1, height: 1 }]), [
    { name: 'n', x: 0, y: 0, width: 1, height: 1 },
  ]);
  assert.deepEqual(parseIgnoreRegions([{ width: 2, height: 3 }]), [
    { name: undefined, x: 0, y: 0, width: 2, height: 3 },
  ]);
  expectConfigError(() => parseIgnoreRegions({}), /必须是数组/);
  expectConfigError(() => parseIgnoreRegions([1]), /diff.ignore_regions\[0\] 必须是对象/);
  expectConfigError(() => parseIgnoreRegions([{ width: 0, height: 1 }]), /width/);
});

test('配置子模块 web：baseline 与 diff 缺省/自定义/越界', () => {
  assert.deepEqual(parseBaseline(undefined), { dir: '.eyeguard/baselines', requireApproval: true, driftAlertRuns: 3 });
  assert.deepEqual(parseBaseline({ dir: 'd', require_approval: false, drift_alert_runs: 1 }), {
    dir: 'd',
    requireApproval: false,
    driftAlertRuns: 1,
  });
  expectConfigError(() => parseBaseline({ require_approval: 'yes' }), /require_approval 必须是 true 或 false/);
  expectConfigError(() => parseBaseline({ drift_alert_runs: 0 }), /drift_alert_runs 必须是/);

  assert.deepEqual(parseDiff(undefined), {
    pixelThreshold: 0.001,
    pixelmatchThreshold: 0.1,
    ignoreRegions: [],
  });
  assert.deepEqual(parseDiff({ pixel_threshold: 0, pixelmatch_threshold: 1, ignore_regions: [] }), {
    pixelThreshold: 0,
    pixelmatchThreshold: 1,
    ignoreRegions: [],
  });
  expectConfigError(() => parseDiff({ pixel_threshold: -0.1 }), /pixel_threshold 必须是 0~1/);
  expectConfigError(() => parseDiff({ pixel_threshold: 1.1 }), /pixel_threshold 必须是 0~1/);
  expectConfigError(() => parseDiff({ pixelmatch_threshold: -1 }), /pixelmatch_threshold 必须是 0~1/);
  expectConfigError(() => parseDiff({ pixelmatch_threshold: 2 }), /pixelmatch_threshold 必须是 0~1/);
});

test('配置子模块 web：capture 与 record', () => {
  assert.deepEqual(parseCapture(undefined), {
    consoleErrors: true,
    networkFailures: true,
    ignoreNetworkPatterns: [],
    fullPage: false,
    stabilize: true,
    timeoutMs: 15000,
  });
  assert.deepEqual(parseCapture({
    console_errors: false,
    network_failures: false,
    ignore_network_patterns: ['^https://cdn\\.'],
    full_page: true,
    stabilize: false,
    timeout_ms: 1000,
  }), {
    consoleErrors: false,
    networkFailures: false,
    ignoreNetworkPatterns: ['^https://cdn\\.'],
    fullPage: true,
    stabilize: false,
    timeoutMs: 1000,
  });
  expectConfigError(() => parseCapture({ ignore_network_patterns: 'x' }), /必须是字符串数组/);
  expectConfigError(() => parseCapture({ ignore_network_patterns: ['('] }), /无效的网络忽略正则/);
  expectConfigError(() => parseCapture({ console_errors: 1 }), /console_errors 必须是 true 或 false/);
  expectConfigError(() => parseCapture({ timeout_ms: 999 }), /capture.timeout_ms 必须是/);

  assert.deepEqual(parseRecord(undefined), {
    video: false,
    keyframes: 3,
    ffmpegPath: undefined,
    desktop: { intervalMs: 66, maxFrames: 1800, maxDurationMs: 120000 },
  });
  assert.deepEqual(parseRecord({
    video: true,
    keyframes: 0,
    ffmpeg_path: '/ffmpeg',
    desktop: { interval_ms: 16, max_frames: 2, max_duration_ms: 1000 },
  }), {
    video: true,
    keyframes: 0,
    ffmpegPath: '/ffmpeg',
    desktop: { intervalMs: 16, maxFrames: 2, maxDurationMs: 1000 },
  });
  expectConfigError(() => parseRecord({ video: 'x' }), /record.video 必须是 true 或 false/);
  expectConfigError(() => parseRecord({ keyframes: 13 }), /record.keyframes 必须是/);
  expectConfigError(() => parseRecord({ desktop: { interval_ms: 15 } }), /record.desktop.interval_ms 必须是/);
  expectConfigError(() => parseRecord({ desktop: { max_frames: 1 } }), /record.desktop.max_frames 必须是/);
  expectConfigError(() => parseRecord({ desktop: { max_duration_ms: 999 } }), /max_duration_ms 必须是/);
});

test('配置子模块 web：temporal 缺省/自定义/阈值越界', () => {
  assert.deepEqual(parseTemporal(undefined), {
    frameCount: 8,
    intervalMs: 150,
    changeThreshold: 0.45,
    vlmAdvisory: false,
    timeline: parseTemporalTimeline(undefined),
  });
  const custom = parseTemporal({
    frame_count: 2,
    interval_ms: 50,
    change_threshold: 0.01,
    vlm_advisory: true,
  });
  assert.equal(custom.frameCount, 2);
  assert.equal(custom.intervalMs, 50);
  assert.equal(custom.changeThreshold, 0.01);
  assert.equal(custom.vlmAdvisory, true);
  expectConfigError(() => parseTemporal({ change_threshold: 0 }), /change_threshold 必须是 0.01~1/);
  expectConfigError(() => parseTemporal({ change_threshold: 1.01 }), /change_threshold 必须是 0.01~1/);
  expectConfigError(() => parseTemporal({ frame_count: 1 }), /frame_count 必须是/);
  expectConfigError(() => parseTemporal({ frame_count: 11 }), /frame_count 必须是/);
  expectConfigError(() => parseTemporal({ interval_ms: 49 }), /interval_ms 必须是/);
});

test('配置子模块 web：timeline 全字段与非法规格', () => {
  const defaults = parseTemporalTimeline(undefined);
  assert.equal(defaults.mode, 'raf');
  assert.equal(defaults.fps, 60);
  assert.equal(defaults.durationMs, 3000);
  assert.equal(defaults.blockCols, 10);
  assert.equal(defaults.blockRows, 6);
  assert.deepEqual(defaults.region, { x: 0, y: 0, w: 1, h: 1 });
  assert.equal(defaults.selector, 'canvas');
  assert.equal(defaults.channels, 'luma');
  assert.equal(defaults.maxWidth, 960);
  assert.equal(defaults.flickerMinHz, 3);
  assert.equal(defaults.flickerMaxHz, 50);
  assert.equal(defaults.flickerMinAmplitude, 4);
  assert.equal(defaults.flickerMinCycles, 2);
  assert.equal(defaults.jitterStd, 4);
  assert.equal(defaults.motionFilter, true);
  assert.equal(defaults.adaptiveThreshold, false);
  assert.equal(defaults.subBlock, false);
  assert.equal(defaults.subBlockMinAmplitude, 8);
  assert.equal(defaults.driftMinDelta, 10);
  assert.equal(defaults.driftMinRsquared, 0.6);
  assert.equal(defaults.driftScope, 'local');

  const full = parseTemporalTimeline({
    mode: 'step',
    fps: 24,
    duration_ms: 200,
    block_cols: 2,
    block_rows: 2,
    region: { x: 0.1, y: 0.2, w: 0.3, h: 0.4 },
    selector: '#canvas',
    channels: 'luma_chroma',
    max_width: 320,
    flicker_min_hz: 1,
    flicker_max_hz: 2,
    flicker_min_amplitude: 0,
    flicker_min_cycles: 1,
    jitter_std: 0,
    motion_filter: false,
    adaptive_threshold: true,
    sub_block: true,
    sub_block_min_amplitude: 1,
    drift_min_delta: 1,
    drift_min_r2: 1,
    drift_scope: 'all',
  });
  assert.equal(full.mode, 'step');
  assert.deepEqual(full.region, { x: 0.1, y: 0.2, w: 0.3, h: 0.4 });
  assert.equal(full.channels, 'luma_chroma');
  assert.equal(full.driftMinRsquared, 1);
  assert.equal(full.driftScope, 'all');

  assert.equal(parseTemporalTimeline({ mode: 'screencast' }).mode, 'screencast');
  expectConfigError(() => parseTemporalTimeline({ mode: 'video' }), /mode 只支持/);
  expectConfigError(() => parseTemporalTimeline({ flicker_min_hz: 0 }), /频率范围无效/);
  expectConfigError(() => parseTemporalTimeline({ flicker_min_hz: 5, flicker_max_hz: 5 }), /频率范围无效/);
  expectConfigError(() => parseTemporalTimeline({ region: { x: -0.1 } }), /归一化区域/);
  expectConfigError(() => parseTemporalTimeline({ region: { w: 0 } }), /归一化区域/);
  expectConfigError(() => parseTemporalTimeline({ region: { x: 0.9, w: 0.2 } }), /归一化区域/);
  expectConfigError(() => parseTemporalTimeline({ channels: 'rgb' }), /channels 只支持/);
  expectConfigError(() => parseTemporalTimeline({ fps: 23 }), /fps 必须是/);
  expectConfigError(() => parseTemporalTimeline({ duration_ms: 199 }), /duration_ms 必须是/);
  expectConfigError(() => parseTemporalTimeline({ block_cols: 65 }), /block_cols 必须是/);
  expectConfigError(() => parseTemporalTimeline({ block_rows: 1 }), /block_rows 必须是/);
  expectConfigError(() => parseTemporalTimeline({ max_width: 1930 }), /max_width 必须是/);
  expectConfigError(() => parseTemporalTimeline({ flicker_min_amplitude: -1 }), /flicker_min_amplitude 必须是/);
  expectConfigError(() => parseTemporalTimeline({ flicker_min_amplitude: 256 }), /flicker_min_amplitude 必须是/);
  expectConfigError(() => parseTemporalTimeline({ flicker_min_amplitude: Number.POSITIVE_INFINITY }), /flicker_min_amplitude 必须是/);
  expectConfigError(() => parseTemporalTimeline({ flicker_min_cycles: 0 }), /flicker_min_cycles 必须是/);
  expectConfigError(() => parseTemporalTimeline({ jitter_std: -1 }), /jitter_std 必须是/);
  expectConfigError(() => parseTemporalTimeline({ jitter_std: 256 }), /jitter_std 必须是/);
  expectConfigError(() => parseTemporalTimeline({ jitter_std: Number.NaN }), /jitter_std 必须是/);
  expectConfigError(() => parseTemporalTimeline({ sub_block_min_amplitude: 0 }), /sub_block_min_amplitude 必须是/);
  expectConfigError(() => parseTemporalTimeline({ sub_block_min_amplitude: 256 }), /sub_block_min_amplitude 必须是/);
  expectConfigError(() => parseTemporalTimeline({ drift_min_delta: 0 }), /drift_min_delta 必须是/);
  expectConfigError(() => parseTemporalTimeline({ drift_min_delta: 256 }), /drift_min_delta 必须是/);
  expectConfigError(() => parseTemporalTimeline({ drift_min_r2: 1.1 }), /drift_min_r2 必须在/);
  expectConfigError(() => parseTemporalTimeline({ drift_scope: 'global' }), /drift_scope 只支持/);
});

test('配置子模块 web：engine 缺省、别名、端点与探针表达式', () => {
  assert.deepEqual(parseEngine(undefined), {
    kind: 'custom',
    probeEndpoint: undefined,
    probeExpr: undefined,
    probeTimeoutMs: 2000,
  });
  assert.deepEqual(parseEngine({}), {
    kind: 'custom',
    probeEndpoint: undefined,
    probeExpr: 'window.__EYEGUARD_PROBE__',
    probeTimeoutMs: 2000,
  });
  const unity = parseEngine({ kind: 'Unity3D', probe_timeout_ms: 100, probe_expr: 'window.x' });
  assert.equal(unity.kind, 'unity');
  assert.equal(unity.probeExpr, 'window.x');
  assert.equal(unity.probeTimeoutMs, 100);
  const unreal = parseEngine({ kind: 'ue5', probe_endpoint: 'https://127.0.0.1:9000/probe', probe_expr: 'ignored' });
  assert.equal(unreal.kind, 'unreal');
  assert.equal(unreal.probeEndpoint, 'https://127.0.0.1:9000/probe');
  assert.equal(unreal.probeExpr, 'ignored');
  assert.equal(parseEngine({ kind: 'custom', probe_endpoint: 'http://127.0.0.1/probe' }).probeExpr, undefined);
  expectConfigError(() => parseEngine({ kind: 'dotnet' }), /engine.kind 不支持/);
  expectConfigError(() => parseEngine({ kind: 'unreal' }), /需要配置 engine.probe_endpoint/);
  expectConfigError(() => parseEngine({ probe_endpoint: 'ftp://x' }), /probe_endpoint 必须是合法的 http\(s\) URL/);
  expectConfigError(() => parseEngine({ probe_endpoint: 'not a url' }), /probe_endpoint 必须是合法的 http\(s\) URL/);
  expectConfigError(() => parseEngine({ probe_timeout_ms: 99 }), /probe_timeout_ms 必须是/);
});

test('配置子模块 scenes：场景名与项目类型别名', () => {
  validateSceneName('home');
  for (const bad of ['', '.', '..', 'a/b', 'a\\b']) {
    expectConfigError(() => validateSceneName(bad), /场景名不合法/);
  }
  assert.equal(projectTypeFromString('Web', 'type'), 'web');
  assert.equal(projectTypeFromString('GAME-2D', 'type'), 'game2d');
  assert.equal(projectTypeFromString('game-3d', 'type'), 'game3d');
  assert.equal(projectTypeFromString('EMBEDDED', 'type'), 'embedded');
  expectConfigError(() => projectTypeFromString('mobile', 'project.type'), /project.type 只支持/);

  assert.equal(rawSection({ a: 1 }, 'a'), 1);
  assert.equal(rawSection([], 'a'), undefined);
  assert.equal(rawSection(null, 'a'), undefined);
});

test('配置子模块 scenes：parseScene 缺省与数组校验', () => {
  assert.deepEqual(parseScene({ name: ' s ' }, 0), { name: 's', actions: [], checks: [] });
  const parsed = parseScene({
    name: 's',
    actions: [{ kind: 'wait', ms: 1 }],
    checks: [{ type: 'vision', text: 'x' }],
    templates: [],
  }, 1);
  assert.equal(parsed.name, 's');
  assert.equal(parsed.actions.length, 1);
  assert.equal(parsed.checks.length, 1);
  assert.equal(parsed.templates, undefined);
  expectConfigError(() => parseScene([], 0), /scenes\[0\] 必须是对象/);
  expectConfigError(() => parseScene({}, 0), /scenes\[0\].name 必须是非空字符串/);
  expectConfigError(() => parseScene({ name: 'a/b' }, 0), /场景名不合法/);
  expectConfigError(() => parseScene({ name: 's', actions: {} }, 0), /scenes\[0\].actions 必须是数组/);
  expectConfigError(() => parseScene({ name: 's', checks: {} }, 0), /scenes\[0\].checks 必须是数组/);
  expectConfigError(() => parseScene({ name: 's', templates: {} }, 0), /scenes\[0\].templates 必须是数组/);
});

test('配置子模块 scenes：模板适配器约束', () => {
  validateTemplateScenes('web', [scene()]);
  validateTemplateScenes('api', [scene({ templates: [] })]);
  expectConfigError(
    () => validateTemplateScenes('web', [scene({ name: 'w', templates: [tpl({ kind: 'state_machine', source: 'body' })] })]),
    /仅 api \/ cli 适配器支持/,
  );
  expectConfigError(
    () => validateTemplateScenes('cli', [scene({ name: 'c', templates: [tpl({ kind: 'contract', spec: 'x' })] })]),
    /不支持 cli 适配器/,
  );
  expectConfigError(
    () => validateTemplateScenes('cli', [scene({ name: 'c', templates: [tpl({ kind: 'state_machine', source: 'body' })] })]),
    /state_machine.source 在 cli 适配器只能是 stdout/,
  );
  expectConfigError(
    () => validateTemplateScenes('api', [scene({ name: 'a', templates: [tpl({ kind: 'state_machine', source: 'stdout' })] })]),
    /state_machine.source 在 api 适配器只能是 body/,
  );
  validateTemplateScenes('api', [scene({ name: 'a', templates: [tpl({ kind: 'state_machine', source: 'body' })] })]);
  validateTemplateScenes('cli', [scene({ name: 'c', templates: [tpl({ kind: 'state_machine', source: 'stdout' })] })]);
});

test('配置子模块 scenes：浏览器适配器拒绝动作与协议检查', () => {
  const forbidden: Array<[ActionConfig, RegExp]> = [
    [act({ kind: 'request', method: 'GET', url: '/' }), /仅 api 适配器支持/],
    [act({ kind: 'exec', command: 'x' }), /仅 cli 适配器支持/],
    [act({ kind: 'library_run' }), /仅 library 适配器支持/],
    [act({ kind: 'load' }), /仅 perf 适配器支持/],
    [act({ kind: 'frame', send: 'x' }), /仅 embedded 适配器支持/],
    [act({ kind: 'hil_power', offMs: 1, waitReadyMs: 1 }), /仅 embedded.mode=hil 支持/],
    [act({ kind: 'hil_firmware', action: 'flash', version: '1' }), /仅 embedded.mode=hil 支持/],
  ];
  for (const [action, pattern] of forbidden) {
    expectConfigError(
      () => validateAdapterScenes('web', [scene({ name: 'w', actions: [action] })]),
      pattern,
    );
  }
  validateAdapterScenes('web', [scene({ name: 'w', actions: [act({ kind: 'click', selector: '#a' })], checks: [chk({ type: 'vision', text: 'x' })] })]);
  validateAdapterScenes('game2d', [scene({ name: 'g', actions: [act({ kind: 'wait', ms: 1 })] })]);
  for (const type of ['protocol', 'metric']) {
    expectConfigError(
      () => validateAdapterScenes('web', [scene({ name: 'w', checks: [chk({ type, expr: 'x' })] })]),
      /仅 api\/cli\/library\/perf\/embedded 适配器支持/,
    );
  }
});

test('配置子模块 scenes：desktop 动作与检查白名单', () => {
  for (const kind of ['wait', 'screenshot', 'click', 'fill', 'press']) {
    const action = kind === 'wait'
      ? act({ kind, ms: 1 })
      : kind === 'screenshot'
        ? act({ kind, name: 'n' })
        : kind === 'click'
          ? act({ kind, selector: '#a' })
          : kind === 'fill'
            ? act({ kind, selector: '#a', value: 'v' })
            : act({ kind, key: 'Enter' });
    validateAdapterScenes('desktop', [scene({ name: 'd', actions: [action] })]);
  }
  expectConfigError(
    () => validateAdapterScenes('desktop', [scene({ name: 'd', actions: [act({ kind: 'goto', url: 'http://x' })] })]),
    /desktop 适配器仅支持/,
  );
  for (const type of ['probe', 'protocol', 'metric']) {
    expectConfigError(
      () => validateAdapterScenes('desktop', [scene({ name: 'd', checks: [chk({ type, expr: 'x' })] })]),
      /desktop 适配器不支持/,
    );
  }
  expectConfigError(
    () => validateAdapterScenes('desktop', [scene({ name: 'd', checks: [chk({ type: 'deterministic' })] })]),
    /必须提供 expr 表达式/,
  );
  validateAdapterScenes('desktop', [scene({ name: 'd', checks: [chk({ type: 'deterministic', expr: 'x' })] })]);
  validateAdapterScenes('desktop', [scene({ name: 'd', checks: [chk({ type: 'vision', text: 'x' })] })]);
});

test('配置子模块 scenes：api/cli/library/perf/embedded 动作白名单', () => {
  const cases: Array<[Parameters<typeof validateAdapterScenes>[0], ActionConfig, ActionConfig]> = [
    ['api', act({ kind: 'request', method: 'GET', url: '/' }), act({ kind: 'click', selector: '#a' })],
    ['cli', act({ kind: 'exec', command: 'x' }), act({ kind: 'request', method: 'GET', url: '/' })],
    ['library', act({ kind: 'library_run' }), act({ kind: 'exec', command: 'x' })],
    ['perf', act({ kind: 'load' }), act({ kind: 'library_run' })],
    ['embedded', act({ kind: 'frame', send: 'x' }), act({ kind: 'load' })],
  ];
  for (const [type, allowed, forbidden] of cases) {
    validateAdapterScenes(type, [scene({ name: 's', actions: [allowed, act({ kind: 'wait', ms: 1 })] })]);
    expectConfigError(
      () => validateAdapterScenes(type, [scene({ name: 's', actions: [forbidden] })]),
      new RegExp(`不属于 ${type} 适配器`),
    );
  }
  validateAdapterScenes('embedded', [scene({
    name: 'e',
    actions: [
      act({ kind: 'hil_power', offMs: 1, waitReadyMs: 1 }),
      act({ kind: 'hil_firmware', action: 'flash', version: '1' }),
    ],
  })]);
});

const provider = (name: string): VisionProviderConfig => parseOpenAiProvider({ name, model: 'm' }, 'p');

test('配置子模块 vision：providers 缺省/自定义/重复/数量约束', () => {
  assert.deepEqual(parseVision(undefined), {
    enabled: false,
    providers: [],
    onlyOnDiff: true,
    requireAgreement: true,
    cache: { enabled: true, maxEntries: 1000, dir: '.eyeguard/cache/vision' },
    healthCheck: false,
    healthPath: '/models',
    healthTimeoutMs: 2000,
    retry: { maxAttempts: 3, baseDelayMs: 1000 },
    circuit: { failureThreshold: 2, cooldownMs: 60000 },
  });
  const full = parseVision({
    enabled: true,
    providers: [
      { name: 'a', model: 'm' },
      { name: 'b', model: 'm' },
    ],
    only_on_diff: false,
    require_agreement: false,
    cache: { enabled: false, max_entries: 1, dir: 'c' },
  });
  assert.equal(full.enabled, true);
  assert.equal(full.providers.length, 2);
  assert.equal(full.onlyOnDiff, false);
  assert.equal(full.requireAgreement, false);
  assert.deepEqual(full.cache, { enabled: false, maxEntries: 1, dir: 'c' });
  expectConfigError(() => parseVision({ providers: {} }), /vision.providers 必须是数组/);
  expectConfigError(() => parseVision({ providers: [{ name: 'a', model: 'm' }, { name: 'a', model: 'm' }] }), /视觉 provider 名称重复/);
  expectConfigError(() => parseVision({ enabled: true, providers: [{ name: 'a', model: 'm' }] }), /至少需要配置两个 provider/);
  expectConfigError(() => parseVision({ enabled: 'yes' }), /vision.enabled 必须是 true 或 false/);
  expectConfigError(() => parseVision({ only_on_diff: 1 }), /only_on_diff 必须是 true 或 false/);
  expectConfigError(() => parseVision({ require_agreement: 1 }), /require_agreement 必须是 true 或 false/);
  expectConfigError(() => parseVision({ cache: { enabled: 1 } }), /vision.cache.enabled 必须是 true 或 false/);
  expectConfigError(() => parseVision({ cache: { max_entries: 0 } }), /vision.cache.max_entries 必须是/);
  expectConfigError(() => parseVision({ cache: { max_entries: 100001 } }), /vision.cache.max_entries 必须是/);
});

test('配置子模块 vision：critic 设计规则与 provider 引用', () => {
  assert.deepEqual(parseCriticDesignRules(undefined), {
    contrastMin: 4.5,
    minSpacingPx: 8,
    disallowOverlap: true,
    disallowOverflow: true,
  });
  assert.deepEqual(parseCriticDesignRules({
    contrast_min: 1,
    min_spacing_px: 0,
    disallow_overlap: false,
    disallow_overflow: false,
  }), { contrastMin: 1, minSpacingPx: 0, disallowOverlap: false, disallowOverflow: false });
  expectConfigError(() => parseCriticDesignRules({ contrast_min: 0.9 }), /contrast_min 必须在 1~21/);
  expectConfigError(() => parseCriticDesignRules({ contrast_min: 21.1 }), /contrast_min 必须在 1~21/);
  expectConfigError(() => parseCriticDesignRules({ min_spacing_px: -1 }), /min_spacing_px 必须是/);
  expectConfigError(() => parseCriticDesignRules({ min_spacing_px: 201 }), /min_spacing_px 必须是/);
  expectConfigError(() => parseCriticDesignRules({ disallow_overlap: 1 }), /disallow_overlap 必须是 true 或 false/);
  expectConfigError(() => parseCriticDesignRules({ disallow_overflow: 1 }), /disallow_overflow 必须是 true 或 false/);

  const providers = [provider('a'), provider('b')];
  assert.deepEqual(parseCritic(undefined, providers), {
    enabled: false,
    providers: ['a', 'b'],
    requireAgreement: true,
    designRules: parseCriticDesignRules(undefined),
  });
  const explicit = parseCritic({
    enabled: true,
    providers: ['b', 'a'],
    require_agreement: false,
    design_rules: { contrast_min: 7 },
  }, providers);
  assert.deepEqual(explicit.providers, ['b', 'a']);
  assert.equal(explicit.requireAgreement, false);
  assert.equal(explicit.designRules.contrastMin, 7);
  assert.deepEqual(parseCritic({ providers: null }, providers).providers, ['a', 'b']);
  expectConfigError(() => parseCritic({ enabled: 'x' }, providers), /critic.enabled 必须是 true 或 false/);
  expectConfigError(() => parseCritic({ providers: ['a', 'a'] }, providers), /critic.providers 存在重复名称/);
  expectConfigError(() => parseCritic({ providers: ['missing'] }, providers), /引用了未定义的视觉 provider/);
  expectConfigError(() => parseCritic({ enabled: true, providers: ['a'] }, providers), /至少需要两个视觉 provider/);
  expectConfigError(() => parseCritic({ require_agreement: 1 }, providers), /critic.require_agreement 必须是 true 或 false/);
});

test('配置子模块 vision：chaos 缺省/去重/非法策略与预算', () => {
  const defaults = parseChaos(undefined);
  assert.deepEqual(defaults, {
    enabled: false,
    budget: { maxSteps: 20, maxMinutes: 3, maxTokens: 60000 },
    strategies: ['mutation', 'chaos_mode', 'seam_probe', 'llm_hypothesis'],
    maxHypotheses: 2,
    allowOnProduction: false,
  });
  assert.deepEqual(parseChaos(null), defaults);
  assert.deepEqual(parseChaos({}), defaults);
  const custom = parseChaos({
    enabled: true,
    budget: { max_steps: 1, max_minutes: 1, max_tokens: 1000 },
    strategies: ['mutation', 'mutation', 'seam_probe'],
    max_hypotheses: 0,
    allow_on_production: true,
  });
  assert.equal(custom.enabled, true);
  assert.deepEqual(custom.budget, { maxSteps: 1, maxMinutes: 1, maxTokens: 1000 });
  assert.deepEqual(custom.strategies, ['mutation', 'seam_probe']);
  assert.equal(custom.maxHypotheses, 0);
  assert.equal(custom.allowOnProduction, true);
  expectConfigError(() => parseChaos(1), /explorer.chaos 必须是对象/);
  expectConfigError(() => parseChaos({ strategies: {} }), /strategies 必须是字符串数组/);
  expectConfigError(() => parseChaos({ strategies: ['nope'] }), /不支持的混沌策略/);
  expectConfigError(() => parseChaos({ strategies: [1] }), /strategies\[0\] 必须是非空字符串/);
  expectConfigError(() => parseChaos({ enabled: 1 }), /chaos.enabled 必须是 true 或 false/);
  expectConfigError(() => parseChaos({ budget: { max_steps: 0 } }), /budget.max_steps 必须是/);
  expectConfigError(() => parseChaos({ budget: { max_steps: 201 } }), /budget.max_steps 必须是/);
  expectConfigError(() => parseChaos({ budget: { max_minutes: 0 } }), /budget.max_minutes 必须是/);
  expectConfigError(() => parseChaos({ budget: { max_minutes: 31 } }), /budget.max_minutes 必须是/);
  expectConfigError(() => parseChaos({ budget: { max_tokens: 999 } }), /budget.max_tokens 必须是/);
  expectConfigError(() => parseChaos({ budget: { max_tokens: 2000001 } }), /budget.max_tokens 必须是/);
  expectConfigError(() => parseChaos({ max_hypotheses: 6 }), /max_hypotheses 必须是/);
  expectConfigError(() => parseChaos({ allow_on_production: 1 }), /allow_on_production 必须是 true 或 false/);
});

test('配置子模块 vision：策略迁移缺省/自定义/边界', () => {
  assert.deepEqual(parseStrategyMigration(undefined), { enabled: false, maxSources: 3, maxHints: 6 });
  assert.deepEqual(parseStrategyMigration(null), { enabled: false, maxSources: 3, maxHints: 6 });
  assert.deepEqual(parseStrategyMigration({}), { enabled: false, maxSources: 3, maxHints: 6 });
  assert.deepEqual(parseStrategyMigration({ enabled: true, max_sources: 5, max_hints: 0 }), {
    enabled: true,
    maxSources: 5,
    maxHints: 0,
  });
  expectConfigError(() => parseStrategyMigration(1), /explorer.strategy_migration 必须是对象/);
  expectConfigError(() => parseStrategyMigration({ enabled: 1 }), /strategy_migration.enabled 必须是 true 或 false/);
  expectConfigError(() => parseStrategyMigration({ max_sources: 0 }), /max_sources 必须是/);
  expectConfigError(() => parseStrategyMigration({ max_sources: 6 }), /max_sources 必须是/);
  expectConfigError(() => parseStrategyMigration({ max_hints: -1 }), /max_hints 必须是/);
  expectConfigError(() => parseStrategyMigration({ max_hints: 11 }), /max_hints 必须是/);
});

test('配置子模块 vision：explorer 缺省目标与桌面差异', () => {
  const web = parseExplorer(undefined, 'web');
  assert.equal(web.enabled, false);
  assert.equal(web.goal, '探索页面主要交互，发现死按钮、交互异常与界面缺陷');
  assert.deepEqual(web.invariantChecks, ['no_horizontal_overflow']);
  assert.deepEqual(web.budget, { maxSteps: 30, maxMinutes: 10, maxTokens: 200000 });
  assert.equal(web.settleMs, 600);
  assert.equal(web.maxElements, 40);
  assert.equal(web.verifyRepro, true);
  assert.equal(web.chaos.enabled, false);
  assert.deepEqual(web.strategyMigration, { enabled: false, maxSources: 3, maxHints: 6 });

  const desktop = parseExplorer({}, 'desktop');
  assert.equal(desktop.goal, '探索桌面应用主要功能，发现死控件、交互异常与界面缺陷');
  assert.deepEqual(desktop.invariantChecks, []);

  const custom = parseExplorer({
    enabled: true,
    provider: { name: 'p', model: 'm' },
    goal: 'g',
    strategy: 'state-machine',
    allow_combinations: true,
    record_video: true,
    budget: { max_steps: 1, max_minutes: 1, max_tokens: 1000 },
    invariant_checks: ['no_horizontal_overflow', 'expr: document.title'],
    settle_ms: 0,
    max_elements: 1,
    verify_repro: false,
    chaos: { enabled: true },
    strategy_migration: { enabled: true },
  }, 'web');
  assert.equal(custom.enabled, true);
  assert.equal(custom.goal, 'g');
  assert.equal(custom.allowCombinations, true);
  assert.equal(custom.recordVideo, true);
  assert.deepEqual(custom.budget, { maxSteps: 1, maxMinutes: 1, maxTokens: 1000 });
  assert.deepEqual(custom.invariantChecks, ['no_horizontal_overflow', 'expr: document.title']);
  assert.equal(custom.settleMs, 0);
  assert.equal(custom.maxElements, 1);
  assert.equal(custom.verifyRepro, false);
  assert.equal(custom.chaos.enabled, true);
  assert.equal(custom.strategyMigration.enabled, true);

  for (const type of ['api', 'cli', 'desktop'] as ProjectType[]) {
    assert.equal(parseExplorer({}, type).strategy, 'state-machine');
  }
});

test('配置子模块 vision：explorer 失败闭合与边界', () => {
  expectConfigError(() => parseExplorer({ enabled: true }, 'web'), /必须配置 explorer.provider/);
  expectConfigError(() => parseExplorer({ enabled: 1 }, 'web'), /explorer.enabled 必须是 true 或 false/);
  expectConfigError(() => parseExplorer({ strategy: 'random' }, 'web'), /strategy 目前只支持 state-machine/);
  expectConfigError(() => parseExplorer({ invariant_checks: {} }, 'web'), /invariant_checks 必须是字符串数组/);
  expectConfigError(() => parseExplorer({ invariant_checks: ['expr: '] }, 'web'), /expr 不能为空/);
  expectConfigError(() => parseExplorer({ invariant_checks: ['no_vertical_overflow'] }, 'web'), /不支持的不变式/);
  expectConfigError(() => parseExplorer({ invariant_checks: [1] }, 'web'), /invariant_checks\[0\] 必须是非空字符串/);
  expectConfigError(() => parseExplorer({ invariant_checks: ['no_horizontal_overflow'] }, 'desktop'), /桌面适配器不支持/);
  expectConfigError(() => parseExplorer({ chaos: { enabled: true } }, 'desktop'), /桌面探索暂不支持混沌探索/);
  expectConfigError(() => parseExplorer({ allow_combinations: true }, 'desktop'), /桌面探索暂不支持组合动作/);
  expectConfigError(() => parseExplorer({ allow_combinations: 1 }, 'web'), /allow_combinations 必须是 true 或 false/);
  expectConfigError(() => parseExplorer({ record_video: 1 }, 'web'), /record_video 必须是 true 或 false/);
  expectConfigError(() => parseExplorer({ budget: { max_steps: 0 } }, 'web'), /budget.max_steps 必须是/);
  expectConfigError(() => parseExplorer({ budget: { max_steps: 1001 } }, 'web'), /budget.max_steps 必须是/);
  expectConfigError(() => parseExplorer({ budget: { max_minutes: 0 } }, 'web'), /budget.max_minutes 必须是/);
  expectConfigError(() => parseExplorer({ budget: { max_minutes: 601 } }, 'web'), /budget.max_minutes 必须是/);
  expectConfigError(() => parseExplorer({ budget: { max_tokens: 999 } }, 'web'), /budget.max_tokens 必须是/);
  expectConfigError(() => parseExplorer({ budget: { max_tokens: 10000001 } }, 'web'), /budget.max_tokens 必须是/);
  expectConfigError(() => parseExplorer({ settle_ms: 10001 }, 'web'), /settle_ms 必须是/);
  expectConfigError(() => parseExplorer({ max_elements: 0 }, 'web'), /max_elements 必须是/);
  expectConfigError(() => parseExplorer({ max_elements: 201 }, 'web'), /max_elements 必须是/);
  expectConfigError(() => parseExplorer({ verify_repro: 1 }, 'web'), /verify_repro 必须是 true 或 false/);
  expectConfigError(() => parseExplorer({ provider: {} }, 'web'), /provider.name 必须是非空字符串/);
});

test('配置子模块 vision：causal 缺省/自定义/失败闭合', () => {
  assert.deepEqual(parseCausal(undefined), { enabled: false, maxHypotheses: 5, maxEvidence: 60 });
  assert.deepEqual(parseCausal(null), { enabled: false, maxHypotheses: 5, maxEvidence: 60 });
  const custom = parseCausal({
    enabled: true,
    provider: { name: 'p', model: 'm' },
    max_hypotheses: 10,
    max_evidence: 200,
  });
  assert.equal(custom.enabled, true);
  assert.equal(custom.maxHypotheses, 10);
  assert.equal(custom.maxEvidence, 200);
  assert.equal(parseCausal({ max_hypotheses: 1, max_evidence: 10 }).enabled, false);
  expectConfigError(() => parseCausal(1), /causal 必须是对象/);
  expectConfigError(() => parseCausal({ enabled: true }), /必须配置 causal.provider/);
  expectConfigError(() => parseCausal({ enabled: 1 }), /causal.enabled 必须是 true 或 false/);
  expectConfigError(() => parseCausal({ max_hypotheses: 0 }), /max_hypotheses 必须是/);
  expectConfigError(() => parseCausal({ max_hypotheses: 11 }), /max_hypotheses 必须是/);
  expectConfigError(() => parseCausal({ max_evidence: 9 }), /max_evidence 必须是/);
  expectConfigError(() => parseCausal({ max_evidence: 201 }), /max_evidence 必须是/);
});

async function withJointBase(run: (base: Config) => Promise<void> | void): Promise<void> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'eyeguard-joint-'));
  const file = path.join(dir, 'eyeguard.yaml');
  await writeFile(
    file,
    'project: joint-test\ntype: web\nbase_url: http://127.0.0.1:1\nscenes:\n  - name: home\n    actions: []\n',
    'utf8',
  );
  try {
    const base = await loadConfig(file);
    base.scenes = [];
    await run(base);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test('配置子模块 joint：consensus 缺省、投票分组与非法组合', () => {
  assert.deepEqual(parseConsensus(undefined, new Set(), false), {
    enabled: false,
    onConflict: 'needs_review',
    groups: [],
  });
  assert.deepEqual(parseConsensus({ on_conflict: 'blocked' }, new Set(), false), {
    enabled: false,
    onConflict: 'blocked',
    groups: [],
  });
  assert.deepEqual(parseConsensus(null, new Set(), false).enabled, false);
  expectConfigError(() => parseConsensus([], new Set(), false), /consensus 必须是对象/);
  expectConfigError(() => parseConsensus({ on_conflict: 'ignore' }, new Set(), false), /on_conflict 只支持/);
  expectConfigError(() => parseConsensus({ enabled: 1 }, new Set(), false), /consensus.enabled 必须是 true 或 false/);
  expectConfigError(() => parseConsensus({ enabled: true }, new Set(), true), /联合场景暂不支持 consensus/);

  const sceneNames = new Set(['home']);
  const groups = (detectors: unknown[], over: Record<string, unknown> = {}) => ({
    enabled: true,
    groups: [{ id: 'g1', ...over, detectors }],
  });
  expectConfigError(() => parseConsensus({ enabled: true }, sceneNames, false), /groups 必须是非空数组/);
  expectConfigError(() => parseConsensus({ enabled: true, groups: [] }, sceneNames, false), /groups 必须是非空数组/);
  expectConfigError(
    () => parseConsensus({ enabled: true, groups: Array.from({ length: 21 }, (_, i) => ({ id: `g${i}` })) }, sceneNames, false),
    /最多 20 个分组/,
  );
  expectConfigError(() => parseConsensus(groups([{ security: 'secrets' }], { id: 'bad id' }), sceneNames, false), /只允许 1~64 位/);
  expectConfigError(
    () => parseConsensus({ enabled: true, groups: [{ id: 'g', detectors: [{ security: 's' }, { security: 's' }] }, { id: 'g', detectors: [] }] }, sceneNames, false),
    /分组 id 重复/,
  );
  expectConfigError(() => parseConsensus(groups([{ security: 'secrets' }]), sceneNames, false), /detectors 必须是 2~8 个/);
  expectConfigError(
    () => parseConsensus(groups(Array.from({ length: 9 }, () => ({ security: 's' }))), sceneNames, false),
    /detectors 必须是 2~8 个/,
  );
  expectConfigError(() => parseConsensus(groups([{}, { security: 's' }]), sceneNames, false), /必须且只能声明/);
  expectConfigError(
    () => parseConsensus(groups([{ security: 's', check: 'x' }, { security: 's' }]), sceneNames, false),
    /必须且只能声明/,
  );
  expectConfigError(
    () => parseConsensus(groups([{ security: 's', scene: 'home' }, { security: 's' }]), sceneNames, false),
    /security 检测器不接受 scene/,
  );
  expectConfigError(
    () => parseConsensus(groups([{ scene: 'missing', check: 'x' }, { security: 's' }]), sceneNames, false),
    /引用了不存在的场景/,
  );
  expectConfigError(
    () => parseConsensus(groups([{ scene: 'home', critic: 'yes' }, { security: 's' }]), sceneNames, false),
    /critic 只能为 true/,
  );
  const valid = parseConsensus(groups([
    { security: 'secrets' },
    { scene: 'home', critic: true },
    { scene: 'home', check: 'vision' },
  ], { description: 'd' }), sceneNames, false);
  assert.equal(valid.enabled, true);
  assert.equal(valid.groups[0]!.description, 'd');
  assert.equal(valid.groups[0]!.detectors.length, 3);
});

test('配置子模块 joint：spec 与 review_exceptions 缺省/自定义/绝对路径', () => {
  assert.deepEqual(parseSpec(undefined), { enabled: false, dir: '.eyeguard/specs', keyEnv: 'EYEGUARD_SPEC_KEY' });
  assert.deepEqual(parseSpec(null), { enabled: false, dir: '.eyeguard/specs', keyEnv: 'EYEGUARD_SPEC_KEY' });
  assert.deepEqual(parseSpec({ enabled: true, dir: 'specs', key_env: 'K' }), { enabled: true, dir: 'specs', keyEnv: 'K' });
  expectConfigError(() => parseSpec(1), /spec 必须是对象/);
  expectConfigError(() => parseSpec({ enabled: 1 }), /spec.enabled 必须是 true 或 false/);
  expectConfigError(() => parseSpec({ dir: path.resolve('abs') }), /spec.dir 必须是相对配置目录的路径/);

  assert.deepEqual(parseReviewExceptions(undefined), {
    enabled: false,
    autoClose: true,
    path: '.eyeguard/review-exceptions.json',
    keyEnv: 'EYEGUARD_REVIEW_EXCEPTION_KEY',
  });
  assert.deepEqual(parseReviewExceptions(null), {
    enabled: false,
    autoClose: true,
    path: '.eyeguard/review-exceptions.json',
    keyEnv: 'EYEGUARD_REVIEW_EXCEPTION_KEY',
  });
  assert.deepEqual(parseReviewExceptions({ enabled: true, auto_close: false, path: 'r.json', key_env: 'K' }), {
    enabled: true,
    autoClose: false,
    path: 'r.json',
    keyEnv: 'K',
  });
  expectConfigError(() => parseReviewExceptions(1), /review_exceptions 必须是对象/);
  expectConfigError(() => parseReviewExceptions({ enabled: 1 }), /review_exceptions.enabled 必须是 true 或 false/);
  expectConfigError(() => parseReviewExceptions({ auto_close: 1 }), /review_exceptions.auto_close 必须是 true 或 false/);
  expectConfigError(
    () => parseReviewExceptions({ path: path.resolve('r.json') }),
    /review_exceptions.path 必须是相对配置目录的路径/,
  );
});

test('配置子模块 joint：extracts 缺省/浏览器限制/标识符与重复', () => {
  assert.deepEqual(parseJointExtracts(undefined, 'x', false), []);
  assert.deepEqual(parseJointExtracts(null, 'x', false), []);
  assert.deepEqual(parseJointExtracts([{ name: 'token', expr: 'body.token' }], 'x', false), [
    { name: 'token', expr: 'body.token', sensitive: false },
  ]);
  assert.deepEqual(parseJointExtracts([{ name: 'token', expr: 'b', sensitive: true }], 'x', false), [
    { name: 'token', expr: 'b', sensitive: true },
  ]);
  expectConfigError(() => parseJointExtracts({}, 'x', false), /必须是数组/);
  expectConfigError(() => parseJointExtracts(Array.from({ length: 21 }, () => ({ name: 'a', expr: 'b' })), 'x', false), /最多 20 项/);
  expectConfigError(() => parseJointExtracts([{ name: 'a', expr: 'b' }], 'x', true), /浏览器通道暂不支持变量提取/);
  expectConfigError(() => parseJointExtracts([{ name: '1bad', expr: 'b' }], 'x', false), /必须是合法标识符/);
  expectConfigError(
    () => parseJointExtracts([{ name: 'a', expr: 'b' }, { name: 'a', expr: 'c' }], 'x', false),
    /变量名重复/,
  );
  expectConfigError(() => parseJointExtracts([{ name: 'a' }], 'x', false), /expr 必须是非空字符串/);
  expectConfigError(() => parseJointExtracts([{ name: 'a', expr: 'b', sensitive: 1 }], 'x', false), /sensitive 必须是 true 或 false/);
});

test('配置子模块 joint：页面 base_url 协议校验', () => {
  validatePageBaseUrl('http://127.0.0.1/', 'x');
  validatePageBaseUrl('https://example.com', 'x');
  validatePageBaseUrl('file:///tmp/index.html', 'x');
  expectConfigError(() => validatePageBaseUrl('ftp://example.com', 'x'), /必须是合法的 http\(s\) 或 file URL/);
  expectConfigError(() => validatePageBaseUrl('not a url', 'x'), /必须是合法的 http\(s\) 或 file URL/);
});

test('配置子模块 joint：通道名/场景/提取的校验路径', async () => {
  await withJointBase(async (base) => {
    const channel = (over: Record<string, unknown>) => ({
      name: 'web',
      type: 'web',
      scenes: [{ name: 'webScene', actions: [] }],
      ...over,
    });
    const build = (value: unknown) => buildJointChannelConfig(base, value, 0, 0);
    expectConfigError(() => build('x'), /必须.*对象/);
    expectConfigError(() => build({ type: 'web' }), /name 必须是非空字符串/);
    expectConfigError(() => build({ name: '1bad', type: 'web' }), /必须是合法标识符/);
    expectConfigError(() => build({ name: 'n', type: 'web', start_command: 'npm' }), /start_command 不支持/);
    expectConfigError(() => build({ name: 'n', type: 'desktop' }), /桌面通道暂不支持联合场景/);
    expectConfigError(() => build({ name: 'n', type: 'web', scenes: [] }), /scenes 必须是非空数组/);
    expectConfigError(() => build({ name: 'n', type: 'web', scenes: {} }), /scenes 必须是非空数组/);
    expectConfigError(
      () => build({ name: 'n', type: 'web', scenes: [{ name: 's', actions: [{ goto: 1 }] }] }),
      /：scenes.actions\[0\].goto 必须是非空字符串/,
    );
    expectConfigError(
      () => build({ name: 'n', type: 'web', scenes: [{ name: 's', actions: [] }, { name: 's', actions: [] }] }),
      /场景名重复/,
    );
    expectConfigError(
      () => build({ name: 'n', type: 'web', scenes: [{ name: 's', actions: [{ request: { url: '/' } }] }] }),
      /仅 api 适配器支持/,
    );
    expectConfigError(
      () => build({ name: 'n', type: 'web', scenes: [{ name: 's', actions: [] }], extracts: [{ name: 'a', expr: 'b' }] }),
      /浏览器通道暂不支持变量提取/,
    );
    const noBase = { ...base, baseUrl: '' };
    expectConfigError(
      () => buildJointChannelConfig(noBase, { name: 'n', type: 'web', scenes: [{ name: 's', actions: [] }] }, 0, 0),
      /的 web 通道需要 base_url/,
    );
    expectConfigError(
      () => build({ name: 'n', type: 'web', base_url: 'ftp://x', scenes: [{ name: 's', actions: [] }] }),
      /必须是合法的 http\(s\) 或 file URL/,
    );
    expectConfigError(
      () => build({ name: 'n', type: 'cli', base_url: 'http://x', scenes: [{ name: 's', actions: [] }] }),
      /base_url 不适用于 cli 通道/,
    );
    const cli = build({ name: 'n', type: 'cli', scenes: [{ name: 's', actions: [] }] });
    assert.equal(cli.type, 'cli');
    assert.equal(cli.baseUrl, undefined);
  });
});

test('配置子模块 joint：api 继承、相对 URL 与 base_url 覆盖', async () => {
  await withJointBase(async (base) => {
    const apiScene = (actions: unknown[] = []) => [{ name: 'apiScene', actions }];
    const build = (over: Record<string, unknown>, b = base) => buildJointChannelConfig(
      b,
      { name: 'api', type: 'api', scenes: apiScene(), api: { base_url: 'http://127.0.0.1:2' }, ...over },
      0,
      0,
    );
    const inherited = build({});
    assert.equal(inherited.baseUrl, 'http://127.0.0.1:2');
    assert.equal(inherited.config.api.baseUrl, 'http://127.0.0.1:2');
    assert.equal(build({ base_url: 'http://127.0.0.1:3' }).baseUrl, 'http://127.0.0.1:3');
    assert.equal(build({ api: {} }).baseUrl, base.baseUrl);
    assert.equal(build({ api: {}, base_url: undefined }, { ...base, baseUrl: '' }).baseUrl, undefined);

    const noBase = { ...base, baseUrl: '' };
    expectConfigError(
      () => build({ api: {}, scenes: apiScene([{ request: { url: '/relative' } }]), base_url: undefined }, noBase),
      /使用相对 URL/,
    );
    const absolute = build({
      api: {},
      base_url: undefined,
      scenes: apiScene([{ request: { url: 'HTTP://example.com/x' } }]),
    }, noBase);
    assert.equal(absolute.baseUrl, undefined);
    expectConfigError(() => build({ base_url: 'ftp://x' }), /base_url 必须是合法的 http\(s\) URL/);
  });
});

test('配置子模块 joint：perf 传输与动作组合校验', async () => {
  await withJointBase(async (base) => {
    const perfChannel = (over: Record<string, unknown>) => ({
      name: 'perf',
      type: 'perf',
      scenes: [{ name: 'perfScene', actions: [{ load: { path: '/x' } }] }],
      ...over,
    });
    const build = (over: Record<string, unknown>, b = base) => buildJointChannelConfig(b, perfChannel(over), 0, 0);
    assert.equal(build({}).baseUrl, base.baseUrl);
    expectConfigError(() => build({}, { ...base, baseUrl: '' }), /perf 通道需要 base_url/);
    expectConfigError(() => build({ base_url: 'ftp://x' }), /base_url 必须是合法的 http\(s\) URL/);
    expectConfigError(
      () => build({ base_url: 'http://10.0.0.1:80' }),
      /不是本机地址/,
    );
    assert.equal(build({ base_url: 'http://10.0.0.1:80', perf: { allow_on_production: true } }).baseUrl, 'http://10.0.0.1:80');

    const loadScene = (action: Record<string, unknown>) => ({
      scenes: [{ name: 'perfScene', actions: [{ load: action }] }],
    });
    expectConfigError(
      () => build({ ...loadScene({ method: 'GET', message: 'x' }) }),
      /使用 message\/expect_reply/,
    );
    expectConfigError(
      () => build({ perf: { transport: 'mqtt', mqtt: { topic: 't', message: 'm' } }, ...loadScene({ method: 'PUBLISH', expect_reply: true }) }),
      /MQTT 传输下不支持 expect_reply/,
    );
    expectConfigError(
      () => build({ perf: { transport: 'grpc', grpc: { proto: 'p.proto', service: 'S', method: 'M' } }, ...loadScene({ method: 'POST', message: 'x' }) }),
      /gRPC 传输下不支持 message\/expect_reply/,
    );
    expectConfigError(
      () => build({ ...loadScene({ method: 'PUBLISH' }) }),
      /HTTP 传输下不支持 PUBLISH/,
    );
    expectConfigError(
      () => build({ perf: { transport: 'websocket', websocket: { message: 'm' } }, ...loadScene({ method: 'POST' }) }),
      /WebSocket 传输下只能使用 GET/,
    );
    expectConfigError(
      () => build({ perf: { transport: 'mqtt', mqtt: { topic: 't', message: 'm' } }, ...loadScene({ method: 'GET' }) }),
      /MQTT 传输下只能使用 PUBLISH/,
    );
    expectConfigError(
      () => build({ perf: { transport: 'grpc', grpc: { proto: 'p.proto', service: 'S', method: 'M' } }, ...loadScene({ method: 'GET' }) }),
      /gRPC 传输下只能使用 POST/,
    );
    assert.equal(
      build({ perf: { transport: 'mqtt', mqtt: { topic: 't', message: 'm' } }, ...loadScene({ method: 'PUBLISH' }) }).type,
      'perf',
    );
  });
});

test('配置子模块 joint：library/embedded 跨动作约束', async () => {
  await withJointBase(async (base) => {
    const build = (type: string, over: Record<string, unknown>) => buildJointChannelConfig(
      base,
      { name: type, type, scenes: [{ name: `${type}Scene`, actions: [] }], ...over },
      0,
      0,
    );
    expectConfigError(
      () => build('library', { scenes: [{ name: 's', actions: [{ library_run: {} }] }] }),
      /没有 command/,
    );
    assert.equal(
      build('library', { library: { test_command: 'node test.js' }, scenes: [{ name: 's', actions: [{ library_run: {} }] }] }).type,
      'library',
    );
    expectConfigError(
      () => build('embedded', { embedded: { mode: 'log', logs: ['app.log'] }, scenes: [{ name: 's', actions: [{ frame: 'PING' }] }] }),
      /mode=log 不建立协议连接/,
    );
    expectConfigError(
      () => build('embedded', { embedded: { mode: 'simulation', port: 9001 }, scenes: [{ name: 's', actions: [{ hil_power: {} }] }] }),
      /仅 embedded.mode=hil 支持/,
    );
    assert.equal(
      build('embedded', {
        embedded: { mode: 'hil', port: 9001, hil: { control_url: 'http://127.0.0.1:7777' } },
        scenes: [{ name: 's', actions: [{ hil_power: {}, hil_firmware: { action: 'flash', version: '1' } }] }],
      }).type,
      'embedded',
    );
    expectConfigError(
      () => build('cli', { scenes: [{ name: 's', actions: [] }], game: { probe_checks: ['x'] } }),
      /probe_checks 仅 web \/ game2d \/ game3d 通道支持/,
    );
  });
});

test('配置子模块 joint：scenario 结构、检查项与重复场景', async () => {
  await withJointBase(async (base) => {
    const webChannel = { name: 'web', type: 'web', scenes: [{ name: 'w', actions: [] }] };
    const apiChannel = { name: 'api', type: 'api', scenes: [{ name: 'a', actions: [] }] };
    const scenario = (over: Record<string, unknown> = {}) => ({ name: 's', channels: [apiChannel, webChannel], checks: [{ type: 'deterministic', expr: '1' }], ...over });
    const parse = (value: unknown) => parseJoint(value, base);

    assert.deepEqual(parse(undefined), emptyJoint());
    assert.deepEqual(parse(null), emptyJoint());
    assert.deepEqual(parse({ enabled: false }), emptyJoint());
    expectConfigError(() => parse(1), /joint 必须是对象/);
    expectConfigError(() => parse({ enabled: 1 }), /joint.enabled 必须是 true 或 false/);
    expectConfigError(() => parseJoint({ enabled: true }, { ...base, scenes: [scene()] }), /顶层 scenes 必须为空/);
    expectConfigError(() => parse({ enabled: true }), /scenarios 必须是非空数组/);
    expectConfigError(() => parse({ enabled: true, scenarios: [] }), /scenarios 必须是非空数组/);
    expectConfigError(() => parse({ enabled: true, scenarios: [1] }), /joint.scenarios\[0\] 必须是对象/);
    expectConfigError(() => parse({ enabled: true, scenarios: [scenario({ name: '' })] }), /name 必须是非空字符串/);
    expectConfigError(() => parse({ enabled: true, scenarios: [scenario({ name: 'a/b' })] }), /场景名不合法/);
    expectConfigError(
      () => parse({ enabled: true, scenarios: [scenario(), scenario()] }),
      /联合场景名重复/,
    );
    expectConfigError(
      () => parse({ enabled: true, scenarios: [scenario({ channels: [webChannel] })] }),
      /至少需要两个通道/,
    );
    expectConfigError(
      () => parse({ enabled: true, scenarios: [scenario({ channels: {} })] }),
      /至少需要两个通道/,
    );
    expectConfigError(
      () => parse({ enabled: true, scenarios: [scenario({ channels: Array.from({ length: 11 }, (_, i) => ({ ...webChannel, name: `w${i}` })) })] }),
      /最多 10 个通道/,
    );
    expectConfigError(
      () => parse({ enabled: true, scenarios: [scenario({ channels: [apiChannel, { ...webChannel, name: 'api' }] })] }),
      /通道名重复/,
    );
    expectConfigError(
      () => parse({ enabled: true, scenarios: [scenario({ channels: [{ ...apiChannel, type: 'web' }, webChannel] })] }),
      /至少需要两种不同适配器类型/,
    );
    expectConfigError(
      () => parse({ enabled: true, scenarios: [scenario({ checks: [] })] }),
      /checks 至少需要一个跨通道检查/,
    );
    expectConfigError(
      () => parse({ enabled: true, scenarios: [scenario({ checks: {} })] }),
      /checks 至少需要一个跨通道检查/,
    );
    expectConfigError(
      () => parse({ enabled: true, scenarios: [scenario({ checks: [{ type: 1 }] })] }),
      /：scenes.checks\[0\].type 必须是非空字符串/,
    );
    expectConfigError(
      () => parse({ enabled: true, scenarios: [scenario({ checks: [{ type: 'vision' }] })] }),
      /只支持 deterministic \/ protocol \/ metric/,
    );
    expectConfigError(
      () => parse({ enabled: true, scenarios: [scenario({ checks: [{ type: 'deterministic' }] })] }),
      /必须提供 expr 表达式/,
    );
    expectConfigError(
      () => parse({
        enabled: true,
        scenarios: [scenario({ channels: [apiChannel, { ...webChannel, scenes: [{ name: 'a', actions: [] }] }] })],
      }),
      /场景名.*在联合场景中重复/,
    );
    const ok = parse({ enabled: true, scenarios: [scenario()] });
    assert.equal(ok.enabled, true);
    assert.equal(ok.scenarios[0]!.channels.length, 2);

    if (process.platform === 'win32') {
      expectConfigError(
        () => parse({
          enabled: true,
          scenarios: [scenario({ channels: [
            apiChannel,
            { ...webChannel, scenes: [{ name: 'Home', actions: [] }, { name: 'home', actions: [] }] },
          ] })],
        }),
        /规范化后都指向目录/,
      );
    }

    // 跨平台目录折叠：safeSegment 在所有平台都会把 : 与 ? 变成 -，与文件系统大小写语义无关
    expectConfigError(
      () => parse({
        enabled: true,
        scenarios: [scenario({ channels: [
          apiChannel,
          { ...webChannel, scenes: [{ name: 'a:b', actions: [] }, { name: 'a?b', actions: [] }] },
        ] })],
      }),
      /规范化后都指向目录/,
    );
  });
});

test('配置子模块 joint：顶层 type 必须出现与变量作用域', async () => {
  await withJointBase(async (base) => {
    const scenario = (channels: unknown[], checks: unknown[] = [{ type: 'deterministic', expr: '1' }]) => ({
      enabled: true,
      scenarios: [{ name: 's', channels, checks }],
    });
    expectConfigError(
      () => parseJoint(scenario([
        { name: 'api', type: 'api', scenes: [{ name: 'a', actions: [] }] },
        { name: 'cli', type: 'cli', scenes: [{ name: 'c', actions: [] }] },
      ]), base),
      /至少有一个场景必须包含顶层 type「web」的通道/,
    );

    expectConfigError(
      () => parseJoint(scenario([
        { name: 'api', type: 'api', scenes: [{ name: 'a', actions: [] }], extracts: [{ name: 'token', expr: 'body.token' }] },
        { name: 'web', type: 'web', scenes: [{ name: 'w', actions: [{ click: '#{{missing}}' }] }] },
      ]), base),
      /引用了未定义的变量 \{\{missing\}\}/,
    );
    const ok = parseJoint(scenario([
      { name: 'api', type: 'api', scenes: [{ name: 'a', actions: [] }], extracts: [{ name: 'token', expr: 'body.token' }] },
      { name: 'web', type: 'web', scenes: [{ name: 'w', actions: [{ click: '#{{ token }}' }] }] },
    ]), base);
    assert.equal(ok.enabled, true);
    expectConfigError(
      () => parseJoint(scenario([
        { name: 'api', type: 'api', scenes: [{ name: 'a', actions: [] }], extracts: [{ name: 'token', expr: 'b' }] },
        { name: 'cli', type: 'cli', scenes: [{ name: 'c', actions: [] }], extracts: [{ name: 'token', expr: 'c' }] },
        { name: 'web', type: 'web', scenes: [{ name: 'w', actions: [] }] },
      ]), base),
      /变量「token」重复/,
    );

    const names = new Set<string>();
    collectTemplateNames('{{a}} {{b}}', names);
    collectTemplateNames(['{{c}}', { d: '{{d}}', e: ['{{e}}'] }], names);
    collectTemplateNames(1, names);
    assert.deepEqual([...names].sort(), ['a', 'b', 'c', 'd', 'e']);
  });
});

test('配置子模块 scenes：非浏览器检查项要求 expr', () => {
  for (const type of ['api', 'cli', 'library', 'perf', 'embedded'] as const) {
    for (const checkType of ['vision', 'probe']) {
      expectConfigError(
        () => validateAdapterScenes(type, [scene({ name: 's', checks: [chk({ type: checkType, expr: 'x' })] })]),
        /适配器不支持（需要页面或引擎探针）/,
      );
    }
    for (const checkType of ['deterministic', 'protocol', 'metric']) {
      expectConfigError(
        () => validateAdapterScenes(type, [scene({ name: 's', checks: [chk({ type: checkType })] })]),
        /必须提供 expr 表达式/,
      );
      validateAdapterScenes(type, [scene({ name: 's', checks: [chk({ type: checkType, expr: 'x' })] })]);
    }
  }
});

test('配置子模块 vision/explorer：fallback、provider 可选字段、健康/重试/熔断与 stateful 分支', () => {
  const defaults = parseOpenAiProvider({ name: 'a', model: 'm' }, 'p');
  assert.equal(defaults.baseUrl, 'https://openrouter.ai/api/v1');
  assert.equal(defaults.temperature, 0);
  assert.equal(defaults.modelVersion, undefined);
  assert.equal(defaults.local, undefined);
  assert.equal(defaults.apiKeyEnv, undefined);
  assert.equal(defaults.pricing, undefined);
  const full = parseOpenAiProvider({
    name: 'local',
    kind: 'openai-compatible',
    model: 'm',
    base_url: 'http://127.0.0.1:11434/v1',
    api_key_env: 'LOCAL_KEY',
    model_version: 'v1',
    local: true,
    timeout_ms: 1000,
    max_tokens: 64,
    temperature: 0.5,
    pricing: { input_per_million: 1, output_per_million: 2 },
  }, 'p');
  assert.equal(full.modelVersion, 'v1');
  assert.equal(full.local, true);
  assert.equal(full.apiKeyEnv, 'LOCAL_KEY');
  assert.deepEqual(full.pricing, { inputPerMillion: 1, outputPerMillion: 2 });
  const nonLocal = parseOpenAiProvider({ name: 'n', model: 'm', local: false }, 'p');
  assert.equal(nonLocal.local, false);
  assert.equal(nonLocal.modelVersion, undefined);
  expectConfigError(() => parseOpenAiProvider({ name: 'n', model: 'm', model_version: '' }, 'p'), /model_version/);
  expectConfigError(() => parseOpenAiProvider({ name: 'a', model: 'm', kind: 'other' }, 'p'), /kind 目前只支持 openai-compatible/);
  expectConfigError(() => parseOpenAiProvider({ name: 'a', model: 'm', base_url: 'ftp://x' }, 'p'), /base_url 必须是合法/);
  expectConfigError(() => parseOpenAiProvider({ name: 'a', model: 'm', temperature: 3 }, 'p'), /temperature 必须在 0~2/);

  const withFallback = parseVision({
    providers: [{ name: 'a', model: 'm' }, { name: 'b', model: 'm' }],
    fallback: { name: 'local-vlm', model: 'local', local: true, model_version: 'local-v1' },
    health_check: true,
    health_path: '/health',
    health_timeout_ms: 500,
    retry: { max_attempts: 2, base_delay_ms: 10 },
    circuit: { failure_threshold: 1, cooldown_ms: 100 },
  });
  assert.equal(withFallback.fallback?.name, 'local-vlm');
  assert.equal(withFallback.fallback?.local, true);
  assert.equal(withFallback.fallback?.modelVersion, 'local-v1');
  assert.equal(withFallback.healthCheck, true);
  assert.equal(withFallback.healthPath, '/health');
  assert.equal(withFallback.healthTimeoutMs, 500);
  assert.deepEqual(withFallback.retry, { maxAttempts: 2, baseDelayMs: 10 });
  assert.deepEqual(withFallback.circuit, { failureThreshold: 1, cooldownMs: 100 });
  assert.equal(parseVision({ providers: [], fallback: null }).fallback, undefined);
  expectConfigError(() => parseVision({ providers: [{ name: 'a', model: 'm' }], fallback: { name: 'a', model: 'm' } }), /fallback provider 名称与主 provider 重复/);
  expectConfigError(() => parseVision({ providers: [], fallback: 'bad' as never }), /必须是对象/);

  const deterministic = parseExplorer({ enabled: true, stateful: { crawl_mode: 'deterministic' } }, 'web');
  assert.equal(deterministic.stateful?.crawlMode, 'deterministic');
  expectConfigError(() => parseExplorer({ stateful: { crawl_mode: 'deterministic' } }, 'desktop'), /桌面探索暂不支持 explorer.stateful/);
  expectConfigError(() => parseExplorer({ enabled: true }, 'web'), /必须配置 explorer.provider/);
});
