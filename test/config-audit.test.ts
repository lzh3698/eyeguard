import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import {
  ConfigError,
  asObject,
  asString,
  optionalString,
  asNumber,
  asInt,
  asFloatRange,
  asBool,
  asStringArray,
  parseStringMap,
  optionalRawString,
  assertHttpUrl,
  sceneDirectoryKey,
  isObject,
} from '../src/config/primitives.js';
import {
  parsePricing,
  parseOpenAiProvider,
} from '../src/config/vision-provider.js';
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
  parseScene,
  projectTypeFromString,
  validateTemplateScenes,
  validateAdapterScenes,
} from '../src/config/scenes.js';
import {
  HTTP_METHODS,
  parseRequestAction,
  parseExecAction,
  parseLibraryRunAction,
  parsePerfLoadAction,
  parseEmbeddedProbe,
  parseHilPowerAction,
  parseHilFirmwareAction,
  parseEmbeddedFrameAction,
  parseAction,
  parseCheck,
  parseTemplate,
  parseMetamorphicSpec,
  parseMetamorphicRelation,
} from '../src/config/actions.js';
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
  parseApi,
  parseCli,
  parseLibrary,
  parsePerf,
  parseEmbedded,
  parseDesktop,
  parseGame,
} from '../src/config/adapters.js';
import {
  assertDigestPinnedImage,
  optionalCount,
  parseRiskBudget,
  parseCoverage,
  parseGate,
  parseSecuritySeverities,
  parseContainerImage,
  parseSecuritySandbox,
  parseSecurityAuthorization,
  parseSecurityIdentities,
  parseSecurityObjects,
  parseSecurityFuzz,
  parseSecurityDast,
  parseSecurityUpload,
  parseSecurityLicensePolicy,
  parseExternalScanner,
  parseSecurityDependencyDatabase,
  parseSecurity,
  STANDARD_REQUIRED_SCANNERS,
  DEFAULT_SANDBOX_IMAGE,
  GITLEAKS_TRUSTED_CONFIG,
} from '../src/config/security.js';
import { supportedEngineKinds } from '../src/probe/engines.js';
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
import {
  loadConfig,
  CONFIG_TEMPLATE,
  configTemplateForProfile,
  RELEASE_EXTERNAL_SCANNER_PRESETS,
  RELEASE_REQUIRED_SCANNERS,
} from '../src/config/load.js';
import type { Config, SceneConfig, TemplateConfig } from '../src/types.js';

function expectConfigError(fn: () => unknown, pattern?: RegExp): ConfigError {
  let captured: ConfigError | undefined;
  assert.throws(fn, (error: unknown) => {
    assert.ok(error instanceof ConfigError, `期望 ConfigError，实际为 ${String(error)}`);
    captured = error;
    if (pattern) assert.match(error.message, pattern);
    return true;
  });
  return captured as ConfigError;
}

function withPlatform<T>(platform: NodeJS.Platform, fn: () => T): T {
  const descriptor = Object.getOwnPropertyDescriptor(process, 'platform');
  assert.ok(descriptor, 'process.platform 必须可配置');
  Object.defineProperty(process, 'platform', { value: platform });
  try {
    return fn();
  } finally {
    Object.defineProperty(process, 'platform', descriptor);
  }
}

async function withConfigDir(run: (file: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'eyeguard-config-audit-'));
  try {
    await run(path.join(dir, 'eyeguard.yaml'));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function loadText(file: string, yaml: string): Promise<Config> {
  await writeFile(file, yaml, 'utf8');
  return loadConfig(file);
}

async function expectLoadError(file: string, yaml: string, pattern?: RegExp): Promise<void> {
  await assert.rejects(
    () => loadText(file, yaml),
    (error: unknown) => {
      assert.ok(error instanceof ConfigError, `期望 ConfigError，实际为 ${String(error)}`);
      if (pattern) assert.match(error.message, pattern);
      return true;
    },
  );
}

const WEB = `project: p
type: web
base_url: http://127.0.0.1:1
scenes:
  - name: s
    actions: []
`;

const API = `project: p
type: api
api:
  base_url: http://127.0.0.1:1
scenes:
  - name: s
    actions: []
`;

const CLI = `project: p
type: cli
cli:
  cwd: .
scenes:
  - name: s
    actions: []
`;

const DESKTOP = `project: p
type: desktop
desktop:
  window_title: demo
scenes:
  - name: s
    actions: []
`;

const EMBEDDED = `project: p
type: embedded
embedded:
  mode: simulation
  port: 5311
scenes:
  - name: s
    actions: []
`;

const JOINT = `project: p
type: api
api:
  base_url: http://127.0.0.1:1
scenes: []
joint:
  enabled: true
  scenarios:
    - name: one
      channels:
        - name: api
          type: api
          scenes:
            - name: j-api
              actions:
                - request: { name: ping, url: /ping }
        - name: cli
          type: cli
          scenes:
            - name: j-cli
              actions:
                - exec: { name: noop, command: node -e "0" }
      checks:
        - type: deterministic
          expr: "channels.api.verdict === 'pass'"
          description: "api"
`;

test('W-005 config 第 1 批：标量原语、平台目录键与错误文案', () => {
  assert.equal(withPlatform('win32', () => sceneDirectoryKey('Home')), 'home');
  assert.equal(withPlatform('win32', () => sceneDirectoryKey('Home..')), 'home');
  assert.equal(withPlatform('win32', () => sceneDirectoryKey('A.B')), 'a.b');
  assert.equal(withPlatform('darwin', () => sceneDirectoryKey('Home')), 'home');
  assert.equal(withPlatform('linux', () => sceneDirectoryKey('Home.')), 'Home.');

  assert.equal(isObject({ a: 1 }), true);
  assert.equal(isObject([]), false);
  assert.equal(isObject(null), false);
  assert.equal(isObject('x'), false);

  expectConfigError(() => asObject(null, 'obj'), /^obj 必须是对象$/);
  expectConfigError(() => asObject([], 'obj'), /^obj 必须是对象$/);
  assert.equal(asString('  abc  ', 'str'), 'abc');
  expectConfigError(() => asString('   ', 'str'), /^str 必须是非空字符串$/);
  expectConfigError(() => asString(1, 'str'), /^str 必须是非空字符串$/);
  assert.equal(optionalString(undefined, 'opt'), undefined);
  assert.equal(optionalString(null, 'opt'), undefined);
  assert.equal(optionalString(' x ', 'opt'), 'x');
  expectConfigError(() => optionalString('', 'opt'), /^opt 必须是非空字符串$/);

  assert.equal(asNumber(2.5, 'num'), 2.5);
  expectConfigError(() => asNumber('2', 'num'), /^num 必须是数字$/);
  expectConfigError(() => asNumber(Infinity, 'num'), /^num 必须是数字$/);
  expectConfigError(() => asNumber(Number.NaN, 'num'), /^num 必须是数字$/);
  assert.equal(asInt(2, 'int', 0, 2), 2);
  expectConfigError(() => asInt(3, 'int', 0, 2), /^int 必须是 0~2 之间的整数$/);
  expectConfigError(() => asInt(1.5, 'int', 0, 2), /^int 必须是 0~2 之间的整数$/);
  assert.equal(asFloatRange(1.5, 'float', 0, 2), 1.5);
  expectConfigError(() => asFloatRange(3, 'float', 0, 2), /^float 必须在 0~2 之间$/);
  assert.equal(asBool(false, 'bool'), false);
  expectConfigError(() => asBool('true', 'bool'), /^bool 必须是 true 或 false$/);
  assert.deepEqual(asStringArray(['a', ' b '], 'arr'), ['a', 'b']);
  expectConfigError(() => asStringArray('x', 'arr'), /^arr 必须是字符串数组$/);
  expectConfigError(() => asStringArray(['a', ''], 'arr'), /^arr\[1\] 必须是非空字符串$/);

  assert.deepEqual(parseStringMap(undefined, 'map'), {});
  assert.deepEqual(parseStringMap(null, 'map'), {});
  assert.deepEqual(parseStringMap({ a: '1' }, 'map'), { a: '1' });
  expectConfigError(() => parseStringMap({ a: '1', b: 2 }, 'map'), /^map\.b 必须是字符串$/);
  assert.equal(optionalRawString(undefined, 'raw'), undefined);
  assert.equal(optionalRawString(null, 'raw'), undefined);
  assert.equal(optionalRawString(' keep ', 'raw'), ' keep ');
  expectConfigError(() => optionalRawString(1, 'raw'), /^raw 必须是字符串$/);

  assertHttpUrl(undefined, 'url');
  assertHttpUrl('https://example.test/a', 'url');
  assertHttpUrl('http://127.0.0.1:1', 'url');
  expectConfigError(() => assertHttpUrl('ftp://example.test', 'url'), /^url 必须是合法的 http\(s\) URL$/);
});

test('W-005 config 第 1 批：场景/模板/适配器校验边界', () => {
  assert.equal(projectTypeFromString('web', 'type'), 'web');
  assert.equal(projectTypeFromString('GAME2D', 'type'), 'game2d');
  assert.equal(projectTypeFromString('game-2d', 'type'), 'game2d');
  assert.equal(projectTypeFromString('game3d', 'type'), 'game3d');
  assert.equal(projectTypeFromString('game-3d', 'type'), 'game3d');
  expectConfigError(() => projectTypeFromString('unknown', 'type'), /type 只支持 web/);

  expectConfigError(
    () => parseScene({ name: 's', actions: [], checks: [1] }, 0),
    /^scenes\.checks\[0\] 必须是对象$/,
  );
  expectConfigError(
    () => parseScene({ name: 's', actions: [], templates: [1] }, 0),
    /^scenes\.templates\[0\] 必须是对象$/,
  );
  assert.deepEqual(parseScene({ name: 's', actions: [], checks: [{ type: 'deterministic', expr: '1' }] }, 0).checks.length, 1);

  const template = (kind: string, extra: Record<string, unknown> = {}): TemplateConfig => ({
    kind,
    ...extra,
  }) as TemplateConfig;
  const sceneWith = (over: Partial<SceneConfig>): SceneConfig => ({
    name: 's',
    actions: [],
    checks: [],
    ...over,
  });
  expectConfigError(
    () => validateTemplateScenes('web', [sceneWith({ name: 'w', templates: [template('state_machine', { source: 'body' })] })]),
    /场景「w」声明了 templates，仅 api \/ cli 适配器支持/,
  );
  expectConfigError(
    () => validateTemplateScenes('cli', [sceneWith({ name: 'c', templates: [template('contract', { spec: 'x' })] })]),
    /^场景「c」的模板 1（contract）不支持 cli 适配器/,
  );
  expectConfigError(
    () => validateTemplateScenes('cli', [sceneWith({ name: 'c', templates: [template('state_machine', { source: 'body' })] })]),
    /^场景「c」的模板 1 的 state_machine\.source 在 cli 适配器只能是 stdout$/,
  );
  expectConfigError(
    () => validateTemplateScenes('api', [sceneWith({ name: 'a', templates: [template('state_machine', { source: 'stdout' })] })]),
    /^场景「a」的模板 1 的 state_machine\.source 在 api 适配器只能是 body$/,
  );

  for (const type of ['web', 'game2d', 'game3d'] as const) {
    expectConfigError(
      () => validateAdapterScenes(type, [sceneWith({
        name: 'w',
        actions: [{ kind: 'request', method: 'GET', url: '/' }],
      })]),
      new RegExp(`仅 api 适配器支持`),
    );
    expectConfigError(
      () => validateAdapterScenes(type, [sceneWith({
        name: 'w',
        checks: [{ type: 'protocol', expr: 'x' }],
      })]),
      /使用 protocol 检查，仅 api\/cli\/library\/perf\/embedded 适配器支持/,
    );
  }
  expectConfigError(
    () => validateAdapterScenes('web', [sceneWith({
      name: 'w',
      actions: [{ kind: 'exec', command: 'x' }],
    })]),
    /^场景「w」的动作 1 是 exec 动作，仅 cli 适配器支持/,
  );
  expectConfigError(
    () => validateAdapterScenes('cli', [sceneWith({
      name: 'c',
      templates: [template('contract', { spec: 'x' })],
    })]),
    /^场景「c」的模板 1（contract）不支持 cli 适配器；cli 仅支持 state_machine（source: stdout）$/,
  );
  validateAdapterScenes('web', [sceneWith({
    name: 'w',
    actions: [{ kind: 'click', selector: '#a' }],
    checks: [{ type: 'deterministic' }],
  })]);
  expectConfigError(
    () => validateAdapterScenes('api', [sceneWith({
      name: 'w',
      checks: [{ type: 'deterministic' }],
    })]),
    /^场景「w」的检查项 1 的 deterministic 检查必须提供 expr 表达式$/,
  );
});

test('W-005 config 第 1 批：视觉供应商/评审/混沌/探索/因果解析边界', () => {
  assert.equal(parsePricing(undefined, 'p'), undefined);
  assert.equal(parsePricing(null, 'p'), undefined);
  assert.deepEqual(parsePricing({ input_per_million: 1, output_per_million: 2 }, 'p'), {
    inputPerMillion: 1,
    outputPerMillion: 2,
  });
  expectConfigError(
    () => parsePricing({ input_per_million: -1, output_per_million: 0 }, 'p'),
    /^p 单价不能为负数$/,
  );
  expectConfigError(
    () => parsePricing({ input_per_million: 0, output_per_million: -1 }, 'p'),
    /^p 单价不能为负数$/,
  );

  assert.deepEqual(
    parseOpenAiProvider({ name: 'n', model: 'm' }, 'vp'),
    {
      name: 'n',
      kind: 'openai-compatible',
      model: 'm',
      baseUrl: 'https://openrouter.ai/api/v1',
      apiKeyEnv: undefined,
      timeoutMs: 60000,
      maxTokens: 1200,
      temperature: 0,
      pricing: undefined,
    },
  );
  expectConfigError(() => parseOpenAiProvider({ kind: 1, name: 'n', model: 'm' }, 'vp'), /^vp\.kind 必须是非空字符串$/);
  expectConfigError(() => parseOpenAiProvider({ kind: 'other', name: 'n', model: 'm' }, 'vp'), /^vp\.kind 目前只支持 openai-compatible$/);
  expectConfigError(() => parseOpenAiProvider({ base_url: 'ftp://x', name: 'n', model: 'm' }, 'vp'), /^vp\.base_url 必须是合法的 http\(s\) URL$/);
  expectConfigError(() => parseOpenAiProvider({ temperature: 'x', name: 'n', model: 'm' }, 'vp'), /^vp\.temperature 必须是数字$/);
  expectConfigError(() => parseOpenAiProvider({ temperature: 3, name: 'n', model: 'm' }, 'vp'), /^vp\.temperature 必须在 0~2 之间$/);
  expectConfigError(() => parseOpenAiProvider({ name: 1, model: 'm' }, 'vp'), /^vp\.name 必须是非空字符串$/);
  expectConfigError(() => parseOpenAiProvider({ name: 'n', model: 1 }, 'vp'), /^vp\.model 必须是非空字符串$/);
  expectConfigError(() => parseOpenAiProvider({ name: 'n', model: 'm', api_key_env: 1 }, 'vp'), /^vp\.api_key_env 必须是非空字符串$/);
  expectConfigError(() => parseOpenAiProvider({ name: 'n', model: 'm', timeout_ms: 1 }, 'vp'), /^vp\.timeout_ms 必须是 1000~300000 之间的整数$/);
  expectConfigError(() => parseOpenAiProvider({ name: 'n', model: 'm', max_tokens: 0 }, 'vp'), /^vp\.max_tokens 必须是 1~64000 之间的整数$/);
  expectConfigError(() => parseOpenAiProvider({ name: 'n', model: 'm', pricing: [] }, 'vp'), /^vp\.pricing 必须是对象$/);
  expectConfigError(() => parseOpenAiProvider({ name: 'n', model: 'm', base_url: 'ftp://x' }, 'vp'), /^vp\.base_url 必须是合法/);

  assert.equal(parseVision(undefined).enabled, false);
  expectConfigError(() => parseVision({ providers: 1 }), /^vision\.providers 必须是数组$/);
  expectConfigError(
    () => parseVision({ providers: [{ name: 'a', model: 'm', kind: 1 }] }),
    /^vision\.providers\[0\]\.kind 必须是非空字符串$/,
  );
  expectConfigError(() => parseVision({ providers: [{ name: 'a', model: 'm' }, { name: 'a', model: 'm' }] }), /名称重复/);
  expectConfigError(() => parseVision({ enabled: true, providers: [{ name: 'a', model: 'm' }] }), /至少需要配置两个 provider/);
  expectConfigError(() => parseVision({ cache: { dir: 1 } }), /^vision\.cache\.dir 必须是非空字符串$/);
  assert.equal(parseVision({ cache: { dir: 'custom' } }).cache.dir, 'custom');

  assert.equal(parseCriticDesignRules(undefined).contrastMin, 4.5);
  expectConfigError(() => parseCriticDesignRules({ contrast_min: 'x' }), /^critic\.design_rules\.contrast_min 必须是数字$/);
  assert.equal(parseCriticDesignRules({ contrast_min: 21 }).contrastMin, 21);
  expectConfigError(() => parseCriticDesignRules({ contrast_min: 21.1 }), /^critic\.design_rules\.contrast_min 必须在 1~21 之间$/);
  expectConfigError(() => parseCriticDesignRules({ min_spacing_px: 201 }), /^critic\.design_rules\.min_spacing_px 必须是 0~200 之间的整数$/);
  expectConfigError(() => parseCritic({ providers: 1 }, []), /^critic\.providers 必须是字符串数组$/);
  expectConfigError(() => parseCritic({ providers: ['a', 'a'] }, [{ name: 'a' } as never]), /存在重复名称/);
  expectConfigError(() => parseCritic({ providers: ['missing'] }, [{ name: 'a' } as never]), /未定义的视觉 provider：missing/);
  expectConfigError(() => parseCritic({ enabled: true, providers: ['a'] }, [{ name: 'a' } as never]), /至少需要两个视觉 provider/);
  assert.deepEqual(parseCritic(undefined, []), {
    enabled: false,
    providers: [],
    requireAgreement: true,
    designRules: { contrastMin: 4.5, minSpacingPx: 8, disallowOverlap: true, disallowOverflow: true },
  });

  assert.equal(parseChaos(undefined).enabled, false);
  expectConfigError(() => parseChaos({ strategies: 1 }), /^explorer\.chaos\.strategies 必须是字符串数组$/);
  expectConfigError(
    () => parseChaos({ strategies: ['bad'] }),
    /^不支持的混沌策略：bad（可用：mutation、chaos_mode、seam_probe、llm_hypothesis）$/,
  );
  expectConfigError(() => parseChaos({ budget: { max_steps: 0 } }), /^explorer\.chaos\.budget\.max_steps 必须是 1~200 之间的整数$/);

  assert.equal(parseStrategyMigration(undefined).enabled, false);
  expectConfigError(() => parseStrategyMigration({ max_sources: 0 }), /^explorer\.strategy_migration\.max_sources 必须是 1~5 之间的整数$/);
  expectConfigError(() => parseStrategyMigration({ max_hints: 11 }), /^explorer\.strategy_migration\.max_hints 必须是 0~10 之间的整数$/);

  assert.equal(parseExplorer(undefined, 'web').enabled, false);
  assert.equal(parseExplorer(undefined, 'web').recordVideo, false);
  assert.equal(parseExplorer({ provider: null }, 'web').provider, undefined);
  expectConfigError(() => parseExplorer({ enabled: true }, 'web'), /^explorer\.enabled=true 时必须配置 explorer\.provider/);
  expectConfigError(() => parseExplorer({ strategy: 1 }, 'web'), /^explorer\.strategy 必须是非空字符串$/);
  expectConfigError(() => parseExplorer({ strategy: 'other' }, 'web'), /^explorer\.strategy 目前只支持 state-machine$/);
  expectConfigError(() => parseExplorer({ invariant_checks: 1 }, 'web'), /^explorer\.invariant_checks 必须是字符串数组$/);
  expectConfigError(() => parseExplorer({ invariant_checks: ['expr:'] }, 'web'), /^explorer\.invariant_checks\[0\] 的 expr 不能为空$/);
  expectConfigError(() => parseExplorer({ invariant_checks: ['expr:   '] }, 'web'), /^explorer\.invariant_checks\[0\] 的 expr 不能为空$/);
  expectConfigError(() => parseExplorer({ invariant_checks: ['bad'] }, 'web'), /^不支持的不变式：bad/);
  expectConfigError(() => parseExplorer({ invariant_checks: ['no_horizontal_overflow'] }, 'desktop'), /^桌面适配器不支持 explorer\.invariant_checks/);
  expectConfigError(() => parseExplorer({ provider: { name: 'p', model: 'm' }, goal: 1 }, 'web'), /^explorer\.goal 必须是非空字符串$/);
  expectConfigError(() => parseExplorer({ budget: { max_steps: 0 } }, 'web'), /^explorer\.budget\.max_steps 必须是 1~1000 之间的整数$/);
  expectConfigError(() => parseExplorer({ settle_ms: -1 }, 'web'), /^explorer\.settle_ms 必须是 0~10000 之间的整数$/);
  expectConfigError(() => parseExplorer({ max_elements: 0 }, 'web'), /^explorer\.max_elements 必须是 1~200 之间的整数$/);
  assert.equal(parseExplorer({ enabled: true, provider: { name: 'p', model: 'm' } }, 'web').enabled, true);
  assert.match(parseExplorer(undefined, 'desktop').goal, /桌面应用/);
  assert.match(parseExplorer(undefined, 'web').goal, /页面主要交互/);

  assert.equal(parseCausal(undefined).enabled, false);
  assert.equal(parseCausal({ provider: null }).provider, undefined);
  assert.equal(parseCausal(undefined).maxEvidence, 60);
  expectConfigError(() => parseCausal({ enabled: true }), /^causal\.enabled=true 时必须配置 causal\.provider/);
  expectConfigError(() => parseCausal({ provider: { name: 'p', model: 'm', kind: 1 } }), /^causal\.provider\.kind 必须是非空字符串$/);
  expectConfigError(() => parseCausal({ max_hypotheses: 0 }), /^causal\.max_hypotheses 必须是 1~10 之间的整数$/);
  expectConfigError(() => parseCausal({ max_evidence: 9 }), /^causal\.max_evidence 必须是 10~200 之间的整数$/);
});

test('W-005 config 第 1 批：release 模板替换不得保留旧片段', () => {
  const standard = configTemplateForProfile('standard');
  assert.equal(standard, CONFIG_TEMPLATE);
  const release = configTemplateForProfile('release');
  assert.equal(release.includes('profile: standard           # standard 保持辅助审查默认'), false);
  assert.equal(release.includes('security:                     # 默认关闭'), false);
  assert.equal(release.includes('  enabled: false\n  mode: audit'), false);
  assert.equal(release.includes('required_scanners: [secrets, sast, dependencies, sbom, licenses]'), false);
  assert.equal(release.includes('memory_mb: 1024\n    cpus: 1\n    pids_limit: 128'), false);
  assert.equal(release.includes('# 风险预算省略 = 不熔断'), false);
  assert.ok(release.includes(`required_scanners: [${RELEASE_REQUIRED_SCANNERS.join(', ')}]`));
  assert.ok(release.includes('external_scanners:'));
  for (const [name, preset] of Object.entries(RELEASE_EXTERNAL_SCANNER_PRESETS)) {
    assert.ok(release.includes(name), `缺少外置扫描器 ${name}`);
    assert.ok(release.includes(preset.image), `缺少镜像 ${preset.image}`);
  }
  assert.match(release, /\n  external_scanners:\n    - name: osv/);
  assert.match(release, /memory_mb: 2048\n    cpus: 2\n    pids_limit: 256/);
  assert.match(release, /risk_budget:[\s\S]*max_cost_usd: 0/);
  assert.match(release, /coverage: \{\}/);
});

test('W-005 config 第 1 批：loadConfig 类型/适配器/URL/联合/嵌入式/perf 分支', async () => {
  await withConfigDir(async (file) => {
    const web = await loadText(file, WEB);
    assert.equal(web.type, 'web');
    assert.equal(web.profile, 'standard');
    assert.equal(web.browser, 'msedge');
    assert.equal((await loadText(file, `${WEB}profile: release\n`)).profile, 'release');
    assert.equal((await loadText(file, WEB.replace('type: web', 'type: game-2d').replace('base_url: http://127.0.0.1:1', 'base_url: http://127.0.0.1:1'))).type, 'game2d');
    assert.equal((await loadText(file, WEB.replace('type: web', 'adapter: web'))).type, 'web');

    await expectLoadError(file, WEB.replace('type: web', 'adapter: api'), /^adapter「api」与 type「web」不一致/);
    await expectLoadError(
      file,
      WEB.replace('base_url: http://127.0.0.1:1', 'base_url: ftp://x'),
      /^base_url 必须是合法的 http\(s\) 或 file URL$/,
    );
    await expectLoadError(file, WEB.replace('base_url: http://127.0.0.1:1\n', ''), /^type: web 时必须提供 base_url$/);

    for (const [yaml, text] of [
      [`${CLI}base_url: http://127.0.0.1:1\n`, /^type: cli 不使用 base_url；命令请在 exec 动作中指定$/],
      [`${DESKTOP}base_url: http://127.0.0.1:1\n`, /^type: desktop 不使用 base_url；请通过 start_command 启动应用/],
      [`project: p\ntype: library\nbase_url: http://127.0.0.1:1\nscenes:\n  - name: s\n    actions: []\n`, /^type: library 不使用 base_url；测试命令请在 library_run 动作中指定$/],
      [`${EMBEDDED}base_url: http://127.0.0.1:1\n`, /^type: embedded 不使用 base_url；仿真地址请在 embedded\.host/],
    ] as Array<[string, RegExp]>) {
      await expectLoadError(file, yaml, text);
    }
    await expectLoadError(file, `${CLI}start_command: node x\n`, /^type: cli 不支持 start_command/);

    const api = await loadText(file, API);
    assert.equal(api.api?.baseUrl, 'http://127.0.0.1:1');
    assert.equal((await loadText(file, API.replace('  base_url: http://127.0.0.1:1\n', '').replace('scenes:\n  - name: s\n    actions: []\n', 'scenes:\n  - name: s\n    actions:\n      - request: https://example.test/\n'))).type, 'api');
    await expectLoadError(
      file,
      API.replace('  base_url: http://127.0.0.1:1\n', '').replace('scenes:\n  - name: s\n    actions: []\n', 'scenes:\n  - name: s\n    actions:\n      - request: /rel\n'),
      /^场景「s」的动作 1 使用相对 URL「\/rel」/,
    );

    await expectLoadError(
      file,
      WEB.replace('base_url: http://127.0.0.1:1', 'base_url: https://example.com').replace('actions: []', 'actions: []\nexplorer:\n  enabled: true\n  chaos:\n    enabled: true\n  provider: { name: x, model: m }'),
      /不是本机地址/,
    );

    const embeddedLogYaml = EMBEDDED.replace('mode: simulation', 'mode: log\n  logs: [app.log]');
    const embeddedLog = await loadText(file, embeddedLogYaml);
    assert.equal(embeddedLog.type, 'embedded');
    await expectLoadError(
      file,
      `${embeddedLogYaml}  - name: s2\n    actions:\n      - frame: PING\n`,
      /^场景「s2」的动作 1 是 frame，但 embedded\.mode=log 不建立协议连接/,
    );
    await expectLoadError(
      file,
      `${EMBEDDED}  - name: s2\n    actions:\n      - hil_power: {}\n`,
      /^场景「s2」的动作 1 是 hil_power，仅 embedded\.mode=hil 支持$/,
    );
    await expectLoadError(
      file,
      `${EMBEDDED}  - name: s2\n    actions:\n      - hil_firmware: { action: flash, version: '1' }\n`,
      /^场景「s2」的动作 1 是 hil_firmware，仅 embedded\.mode=hil 支持$/,
    );

    const joint = await loadText(file, JOINT);
    assert.equal(joint.joint?.enabled, true);
    assert.equal(joint.joint?.scenarios?.length, 1);

    const game3d = `project: p\ntype: game3d\nbase_url: http://127.0.0.1:1\nscenes:\n  - name: s\n    actions:\n      - traverse: { mode: vlm }\n`;
    await expectLoadError(
      file,
      game3d,
      /^traverse\.mode=vlm 需要设置 game\.traversal\.vlm\.enabled=true 并配置 provider$/,
    );
    const game3dEnabled = await loadText(file, `${game3d}game:\n  traversal:\n    vlm:\n      enabled: true\n      provider: { name: x, model: m }\n`);
    assert.equal(game3dEnabled.type, 'game3d');
  });
});

test('W-005 config 第 2 批：动作解析错误文案与边界', () => {
  for (const method of HTTP_METHODS) {
    assert.equal(
      (parseRequestAction({ method, url: '/' }, 'req') as { method: string }).method,
      method,
    );
  }
  assert.deepEqual(parseRequestAction('GET https://example.test/a', 'req'), {
    kind: 'request',
    method: 'GET',
    url: 'https://example.test/a',
  });
  assert.deepEqual(parseRequestAction('/relative', 'req'), {
    kind: 'request',
    method: 'GET',
    url: '/relative',
  });
  expectConfigError(() => parseRequestAction('TRACE /a', 'req'), /^req 不支持 HTTP 方法 TRACE$/);
  expectConfigError(() => parseRequestAction({ method: 1, url: '/' }, 'req'), /^req\.method 必须是非空字符串$/);
  expectConfigError(() => parseRequestAction({ method: 'TRACE', url: '/' }, 'req'), /^req\.method 不支持 TRACE（可用：GET、POST、PUT、PATCH、DELETE、HEAD、OPTIONS）$/);
  expectConfigError(() => parseRequestAction({ name: 1, url: '/' }, 'req'), /^req\.name 必须是非空字符串$/);
  expectConfigError(() => parseRequestAction({ url: '' }, 'req'), /^req\.url 必须是非空字符串$/);

  assert.deepEqual(parseExecAction('echo hi', 'exec'), { kind: 'exec', command: 'echo hi' });
  assert.deepEqual(parseExecAction({ command: 'x' }, 'exec'), {
    kind: 'exec',
    name: undefined,
    command: 'x',
    cwd: undefined,
  });
  assert.deepEqual(parseExecAction({ command: 'x', env: { A: '1' }, timeout_ms: 100 }, 'exec'), {
    kind: 'exec',
    name: undefined,
    command: 'x',
    cwd: undefined,
    env: { A: '1' },
    timeoutMs: 100,
  });
  expectConfigError(() => parseExecAction({}, 'exec'), /^exec\.command 必须是非空字符串$/);
  expectConfigError(() => parseExecAction({ command: 'x', name: 1 }, 'exec'), /^exec\.name 必须是非空字符串$/);
  expectConfigError(() => parseExecAction({ command: 'x', cwd: 1 }, 'exec'), /^exec\.cwd 必须是非空字符串$/);

  assert.deepEqual(parseLibraryRunAction('node test.js', 'lib'), { kind: 'library_run', command: 'node test.js' });
  assert.deepEqual(parseLibraryRunAction({}, 'lib'), {
    kind: 'library_run',
    name: undefined,
    command: undefined,
    cwd: undefined,
    reportPath: undefined,
  });
  expectConfigError(() => parseLibraryRunAction({ command: 'x', name: 1 }, 'lib'), /^lib\.name 必须是非空字符串$/);
  expectConfigError(() => parseLibraryRunAction({ command: 'x', cwd: 1 }, 'lib'), /^lib\.cwd 必须是非空字符串$/);
  expectConfigError(() => parseLibraryRunAction({ command: 'x', report_path: 1 }, 'lib'), /^lib\.report_path 必须是非空字符串$/);

  assert.deepEqual(parsePerfLoadAction(100, 'load'), { kind: 'load', durationMs: 100 });
  assert.deepEqual(parsePerfLoadAction({ path: '/', method: 'publish', message: 'm' }, 'load'), {
    kind: 'load',
    name: undefined,
    path: '/',
    method: 'PUBLISH',
    message: 'm',
  });
  expectConfigError(() => parsePerfLoadAction({ method: 1 }, 'load'), /^load\.method 必须是非空字符串$/);
  expectConfigError(() => parsePerfLoadAction({ method: 'TRACE' }, 'load'), /^load\.method 不支持 TRACE（可用：GET、POST、PUT、PATCH、DELETE、HEAD、OPTIONS、PUBLISH）$/);
  expectConfigError(() => parsePerfLoadAction({ message: '' }, 'load'), /^load\.message 必须是非空字符串$/);
  expectConfigError(() => parsePerfLoadAction({ message: 'x'.repeat(65537) }, 'load'), /^load\.message 不能超过 65536 字节$/);
  expectConfigError(() => parsePerfLoadAction({ name: 1 }, 'load'), /^load\.name 必须是非空字符串$/);
  expectConfigError(() => parsePerfLoadAction({ path: 1 }, 'load'), /^load\.path 必须是非空字符串$/);

  expectConfigError(() => parseEmbeddedProbe({}, 'probe'), /^probe\.send 必须是非空字符串$/);
  expectConfigError(() => parseEmbeddedProbe({ send: '' }, 'probe'), /^probe\.send 必须是非空字符串$/);
  assert.deepEqual(parseEmbeddedProbe({ send: 'PING' }, 'probe'), { send: 'PING' });
  expectConfigError(() => parseHilPowerAction({ name: 1, off_ms: 50, wait_ready_ms: 100 }, 'hp'), /^hp\.name 必须是非空字符串$/);
  assert.deepEqual(parseHilPowerAction({}, 'hp'), { kind: 'hil_power', name: undefined, offMs: 300, waitReadyMs: 5000 });
  expectConfigError(() => parseHilFirmwareAction({ action: 'flash' }, 'hf'), /^hf\.version 必须是非空字符串$/);
  expectConfigError(() => parseHilFirmwareAction({ action: 'flash', version: '   ' }, 'hf'), /^hf\.version 必须是非空字符串$/);
  expectConfigError(() => parseHilFirmwareAction({ action: 'bad', version: '1' }, 'hf'), /^hf\.action 只支持 flash 或 rollback$/);
  expectConfigError(() => parseHilFirmwareAction({ action: 1, version: '1' }, 'hf'), /^hf\.action 必须是非空字符串$/);
  expectConfigError(() => parseHilFirmwareAction({ action: 'flash', version: '1', name: 1 }, 'hf'), /^hf\.name 必须是非空字符串$/);
  assert.deepEqual(parseHilFirmwareAction({ action: 'rollback', version: ' 1 ' }, 'hf'), {
    kind: 'hil_firmware',
    name: undefined,
    action: 'rollback',
    version: '1',
  });
  expectConfigError(() => parseEmbeddedFrameAction({}, 'frame'), /^frame\.send 必须是非空字符串$/);
  expectConfigError(() => parseEmbeddedFrameAction({ name: 1, send: 'x' }, 'frame'), /^frame\.name 必须是非空字符串$/);

  assert.deepEqual(parseAction({ screenshot: 'home' }, 0), { kind: 'screenshot', name: 'home' });
  assert.deepEqual(parseAction({ click: '#a' }, 0), { kind: 'click', selector: '#a' });
  assert.deepEqual(parseAction({ press: 'Enter' }, 0), { kind: 'press', key: 'Enter' });
  assert.deepEqual(parseAction({ assert: 'ok' }, 0), { kind: 'assert', text: 'ok' });
  assert.deepEqual(parseAction({ fill: { selector: '#a', value: 1 } }, 0), { kind: 'fill', selector: '#a', value: '1' });
  assert.deepEqual(parseAction({ fill: { selector: '#a' } }, 0), { kind: 'fill', selector: '#a', value: '' });
  assert.deepEqual(parseAction({ scroll: { x: 1, y: 2, selector: '#a' } }, 0), { kind: 'scroll', x: 1, y: 2, selector: '#a' });
  expectConfigError(() => parseAction({ screenshot: '' }, 0), /^scenes\.actions\[0\]\.screenshot 必须是非空字符串$/);
  expectConfigError(() => parseAction({ click: '' }, 0), /^scenes\.actions\[0\]\.click 必须是非空字符串$/);
  expectConfigError(() => parseAction({ press: '' }, 0), /^scenes\.actions\[0\]\.press 必须是非空字符串$/);
  expectConfigError(() => parseAction({ assert: '' }, 0), /^scenes\.actions\[0\]\.assert 必须是非空字符串$/);
  expectConfigError(() => parseAction({ fill: 1 }, 0), /^scenes\.actions\[0\]\.fill 必须是对象$/);
  expectConfigError(() => parseAction({ scroll: 1.5 }, 0), /^scenes\.actions\[0\]\.scroll 必须是 0~100000 之间的整数$/);
  expectConfigError(() => parseAction({ scroll: { x: 'x' } }, 0), /^scenes\.actions\[0\]\.scroll\.x 必须是数字$/);
  expectConfigError(() => parseAction({ scroll: { y: 'y' } }, 0), /^scenes\.actions\[0\]\.scroll\.y 必须是数字$/);
  expectConfigError(() => parseAction({ scroll: { selector: 1 } }, 0), /^scenes\.actions\[0\]\.scroll\.selector 必须是非空字符串$/);
  expectConfigError(() => parseAction({ timeline: { mode: 'bad' } }, 0), /^scenes\.actions\[0\]\.timeline\.mode 仅支持 raf、step 或 screencast$/);
  expectConfigError(() => parseAction({ timeline: { mode: '' } }, 0), /^scenes\.actions\[0\]\.timeline\.mode 必须是非空字符串$/);
  expectConfigError(() => parseAction({ request: { method: 'BAD', url: '/' } }, 0), /^scenes\.actions\[0\]\.request\.method 不支持/);
  expectConfigError(() => parseAction({ hil_firmware: 'x' }, 0), /^scenes\.actions\[0\]\.hil_firmware 必须是对象$/);
  expectConfigError(() => parseAction({ probe: false }, 0), /^scenes\.actions\[0\]\.probe 不能为 false/);
  expectConfigError(() => parseAction({ probe: '' }, 0), /^scenes\.actions\[0\]\.probe 必须是非空字符串$/);
  assert.deepEqual(parseAction({ probe: true }, 0), { kind: 'probe' });
  assert.deepEqual(parseAction({ probe: null }, 0), { kind: 'probe' });
  assert.deepEqual(parseAction({ probe: { name: 'p' } }, 0), { kind: 'probe', name: 'p' });
  expectConfigError(() => parseAction({ probe_series: { duration_ms: 200, interval_ms: 101, watch: [] } }, 0), /^scenes\.actions\[0\]\.probe_series 需要至少 3 个采样点/);
  expectConfigError(() => parseAction({ probe_series: { watch: 'x' } }, 0), /^scenes\.actions\[0\]\.probe_series\.watch 必须是 1~16 项的数组$/);
  expectConfigError(() => parseAction({ probe_series: { watch: [{ path: '1bad', max_delta: 1 }] } }, 0), /^scenes\.actions\[0\]\.probe_series\.watch\[0\]\.path 必须是点分字段路径/);
  assert.deepEqual(parseAction({ replay_consistency: { block_tolerance: 0, mismatch_ratio: 0.001 } }, 0), {
    kind: 'replay_consistency',
    runs: 2,
    frames: 120,
    fps: 60,
    seed: 42,
    blockTolerance: 0,
    mismatchRatio: 0.001,
  });
  expectConfigError(() => parseAction({ replay_consistency: { block_tolerance: -1 } }, 0), /^scenes\.actions\[0\]\.replay_consistency\.block_tolerance 必须是 0~64 之间的数字$/);
  expectConfigError(() => parseAction({ replay_consistency: { mismatch_ratio: 0.0001 } }, 0), /^scenes\.actions\[0\]\.replay_consistency\.mismatch_ratio 必须是 0\.001~1 之间的数字$/);

  assert.deepEqual(parseCheck({ type: 'deterministic' }, 0), {
    type: 'deterministic',
    expr: undefined,
    text: undefined,
    description: undefined,
  });
  expectConfigError(() => parseCheck({ expr: 1 }, 0), /^scenes\.checks\[0\]\.expr 必须是非空字符串$/);
  expectConfigError(() => parseCheck({ text: 1 }, 0), /^scenes\.checks\[0\]\.text 必须是非空字符串$/);
  expectConfigError(() => parseCheck({ description: 1 }, 0), /^scenes\.checks\[0\]\.description 必须是非空字符串$/);
  assert.deepEqual(parseTemplate({ kind: 'contract', spec: 's' }, 0), { kind: 'contract', spec: 's' });
  expectConfigError(() => parseTemplate({ kind: 'contract', spec: 's', description: 1 }, 0), /^scenes\.templates\[0\]\.description 必须是非空字符串$/);
  expectConfigError(() => parseTemplate({ kind: 'grpc_contract', proto: '', service: 's', method: 'm', url: 'http://x' }, 0), /^scenes\.templates\[0\]\.proto 必须是非空字符串$/);
  expectConfigError(() => parseTemplate({ kind: 'grpc_contract', proto: 'p', service: '', method: 'm', url: 'http://x' }, 0), /^scenes\.templates\[0\]\.service 必须是非空字符串$/);
  expectConfigError(() => parseTemplate({ kind: 'grpc_contract', proto: 'p', service: 's', method: '', url: 'http://x' }, 0), /^scenes\.templates\[0\]\.method 必须是非空字符串$/);
  expectConfigError(() => parseTemplate({ kind: 'grpc_contract', proto: 'p', service: 's', method: 'm', url: 'ftp://x' }, 0), /^scenes\.templates\[0\]\.url 只支持 http 或 https/);
  expectConfigError(() => parseTemplate({ kind: 'grpc_contract', proto: 'p', service: 's', method: 'm', url: 'http://x', request: [] }, 0), /^scenes\.templates\[0\]\.request 必须是 JSON 对象$/);
  expectConfigError(() => parseTemplate({ kind: 'grpc_contract', proto: 'p', service: 's', method: 'm', url: 'http://x', headers: { ':path': 'x' } }, 0), /^scenes\.templates\[0\]\.headers 不能覆盖 gRPC 强制头/);
  assert.deepEqual(parseTemplate({ kind: 'state_machine', state_path: 's', transitions: [['a', 'b']] }, 0), {
    kind: 'state_machine',
    state_path: 's',
    transitions: [['a', 'b']],
  });
  expectConfigError(() => parseTemplate({ kind: 'state_machine', state_path: 's', transitions: [['', 'b']] }, 0), /^scenes\.templates\[0\]\.transitions\[0\]\[0\] 必须是非空字符串$/);
  expectConfigError(() => parseTemplate({ kind: 'state_machine', state_path: 's', transitions: [['a', 'b']], source: 'bad' }, 0), /^scenes\.templates\[0\]\.source 仅支持 body 或 stdout$/);
});

test('W-005 config 第 2 批：Web/适配器配置段默认值与校验文案', () => {
  assert.deepEqual(parseViewport(undefined), { width: 1280, height: 720 });
  assert.deepEqual(parseIgnoreRegions(undefined), []);
  expectConfigError(() => parseIgnoreRegions(1), /^diff\.ignore_regions 必须是数组$/);
  assert.deepEqual(parseIgnoreRegions([{ name: 'n', width: 1, height: 1 }]), [{ name: 'n', x: 0, y: 0, width: 1, height: 1 }]);
  expectConfigError(() => parseIgnoreRegions([{ name: 1, width: 1, height: 1 }]), /^diff\.ignore_regions\[0\]\.name 必须是非空字符串$/);
  expectConfigError(() => parseIgnoreRegions([{ x: 'x', width: 1, height: 1 }]), /^diff\.ignore_regions\[0\]\.x 必须是数字$/);
  expectConfigError(() => parseIgnoreRegions([{ y: 'y', width: 1, height: 1 }]), /^diff\.ignore_regions\[0\]\.y 必须是数字$/);
  expectConfigError(() => parseIgnoreRegions([{ width: 'w', height: 1 }]), /^diff\.ignore_regions\[0\]\.width 必须是数字$/);
  expectConfigError(() => parseIgnoreRegions([{ width: 1, height: 'h' }]), /^diff\.ignore_regions\[0\]\.height 必须是数字$/);

  assert.equal(parseBaseline(undefined).dir, '.eyeguard/baselines');
  expectConfigError(() => parseBaseline({ dir: 1 }), /^baseline\.dir 必须是非空字符串$/);
  assert.equal(parseDiff(undefined).pixelThreshold, 0.001);
  assert.equal(parseDiff({ pixel_threshold: 1 }).pixelThreshold, 1);
  expectConfigError(() => parseDiff({ pixel_threshold: 'x' }), /^diff\.pixel_threshold 必须是数字$/);
  assert.equal(parseDiff({ pixelmatch_threshold: 0 }).pixelmatchThreshold, 0);
  expectConfigError(() => parseDiff({ pixelmatch_threshold: 'x' }), /^diff\.pixelmatch_threshold 必须是数字$/);

  assert.deepEqual(parseCapture(undefined).ignoreNetworkPatterns, []);
  expectConfigError(() => parseCapture({ ignore_network_patterns: 'x' }), /^capture\.ignore_network_patterns 必须是字符串数组$/);
  assert.equal(parseCapture({ network_failures: false }).networkFailures, false);
  expectConfigError(() => parseCapture({ network_failures: 1 }), /^capture\.network_failures 必须是 true 或 false$/);
  assert.equal(parseCapture({ full_page: true }).fullPage, true);
  expectConfigError(() => parseCapture({ full_page: 1 }), /^capture\.full_page 必须是 true 或 false$/);
  assert.equal(parseCapture({ stabilize: false }).stabilize, false);
  expectConfigError(() => parseCapture({ stabilize: 1 }), /^capture\.stabilize 必须是 true 或 false$/);

  assert.equal(parseRecord(undefined).video, false);
  expectConfigError(() => parseRecord({ ffmpeg_path: 1 }), /^record\.ffmpeg_path 必须是非空字符串$/);
  assert.equal(parseTemporal(undefined).frameCount, 8);
  assert.equal(parseTemporal({ change_threshold: 1 }).changeThreshold, 1);
  expectConfigError(() => parseTemporal({ change_threshold: 0 }), /^temporal\.change_threshold 必须是 0\.01~1 的比例$/);
  assert.equal(parseTemporal({ vlm_advisory: true }).vlmAdvisory, true);
  expectConfigError(() => parseTemporal({ vlm_advisory: 1 }), /^temporal\.vlm_advisory 必须是 true 或 false$/);
  assert.equal(parseTemporalTimeline(undefined).mode, 'raf');
  expectConfigError(() => parseTemporalTimeline({ mode: 1 }), /^temporal\.timeline\.mode 必须是非空字符串$/);
  assert.equal(parseTemporalTimeline({ flicker_min_hz: 5 }).flickerMinHz, 5);
  expectConfigError(() => parseTemporalTimeline({ flicker_min_hz: 'x' }), /^temporal\.timeline\.flicker_min_hz 必须是数字$/);
  expectConfigError(() => parseTemporalTimeline({ flicker_max_hz: 'x' }), /^temporal\.timeline\.flicker_max_hz 必须是数字$/);
  expectConfigError(() => parseTemporalTimeline({ region: { x: 'x' } }), /^temporal\.timeline\.region\.x 必须是数字$/);
  for (const region of [
    { x: -0.1 }, { y: -0.1 }, { w: 0 }, { h: 0 }, { x: 0.6, w: 0.5 }, { y: 0.6, h: 0.5 },
  ]) {
    expectConfigError(() => parseTemporalTimeline({ region }), /^temporal\.timeline\.region 必须是 0~1 的归一化区域且不越界$/);
  }
  assert.equal(parseTemporalTimeline(undefined).selector, 'canvas');
  expectConfigError(() => parseTemporalTimeline({ selector: 1 }), /^temporal\.timeline\.selector 必须是非空字符串$/);
  assert.equal(parseTemporalTimeline(undefined).channels, 'luma');
  expectConfigError(() => parseTemporalTimeline({ channels: 1 }), /^temporal\.timeline\.channels 必须是非空字符串$/);
  expectConfigError(() => parseTemporalTimeline({ flicker_min_amplitude: 256 }), /^temporal\.timeline\.flicker_min_amplitude 必须是 0~255 之间的数$/);
  expectConfigError(() => parseTemporalTimeline({ jitter_std: 256 }), /^temporal\.timeline\.jitter_std 必须是 0~255 之间的数$/);
  assert.equal(parseTemporalTimeline(undefined).motionFilter, true);
  expectConfigError(() => parseTemporalTimeline({ motion_filter: 1 }), /^temporal\.timeline\.motion_filter 必须是 true 或 false$/);
  assert.equal(parseTemporalTimeline(undefined).adaptiveThreshold, false);
  expectConfigError(() => parseTemporalTimeline({ adaptive_threshold: 1 }), /^temporal\.timeline\.adaptive_threshold 必须是 true 或 false$/);
  assert.equal(parseTemporalTimeline(undefined).subBlock, false);
  expectConfigError(() => parseTemporalTimeline({ sub_block: 1 }), /^temporal\.timeline\.sub_block 必须是 true 或 false$/);
  expectConfigError(() => parseTemporalTimeline({ sub_block_min_amplitude: 'x' }), /^temporal\.timeline\.sub_block_min_amplitude 必须是数字$/);
  expectConfigError(() => parseTemporalTimeline({ sub_block_min_amplitude: 256 }), /^temporal\.timeline\.sub_block_min_amplitude 必须是 0~255 之间的正数$/);
  expectConfigError(() => parseTemporalTimeline({ drift_min_delta: 'x' }), /^temporal\.timeline\.drift_min_delta 必须是数字$/);
  expectConfigError(() => parseTemporalTimeline({ drift_min_delta: 256 }), /^temporal\.timeline\.drift_min_delta 必须是 0~255 之间的正数$/);
  expectConfigError(() => parseTemporalTimeline({ drift_scope: 1 }), /^temporal\.timeline\.drift_scope 必须是非空字符串$/);
  assert.equal(parseEngine(undefined).kind, 'custom');
  expectConfigError(() => parseEngine({ kind: 1 }), /^engine\.kind 必须是非空字符串$/);
  expectConfigError(() => parseEngine({ kind: 'no-such-engine' }), /^engine\.kind 不支持：no-such-engine/);
  expectConfigError(() => parseEngine({ probe_endpoint: 1 }), /^engine\.probe_endpoint 必须是非空字符串$/);
  expectConfigError(() => parseEngine({ probe_expr: 1 }), /^engine\.probe_expr 必须是非空字符串$/);

  assert.deepEqual(parseApi(undefined).headers, {});
  expectConfigError(() => parseApi({ base_url: 1 }), /^api\.base_url 必须是非空字符串$/);
  assert.equal(parseCli(undefined).watchFiles.length, 0);
  expectConfigError(() => parseCli({ watch_files: Array.from({ length: 21 }, (_, i) => `f${i}`) }), /^cli\.watch_files 最多 20 项$/);
  expectConfigError(() => parseCli({ cwd: 1 }), /^cli\.cwd 必须是非空字符串$/);
  expectConfigError(() => parseLibrary({ cwd: 1 }), /^library\.cwd 必须是非空字符串$/);
  expectConfigError(() => parseLibrary({ test_command: 1 }), /^library\.test_command 必须是非空字符串$/);
  expectConfigError(() => parseLibrary({ report_path: 1 }), /^library\.report_path 必须是非空字符串$/);

  assert.equal(parsePerf(undefined, false).transport, 'http');
  expectConfigError(() => parsePerf({ transport: 1 }, false), /^perf\.transport 必须是非空字符串$/);
  expectConfigError(() => parsePerf({ transport: 'bad' }, false), /^perf\.transport 不支持 bad/);
  expectConfigError(() => parsePerf({ method: 1 }, false), /^perf\.method 必须是非空字符串$/);
  expectConfigError(() => parsePerf({ method: 'TRACE' }, false), /^perf\.method 不支持 TRACE（可用：GET、POST、PUT、PATCH、DELETE、HEAD、OPTIONS）$/);
  expectConfigError(() => parsePerf({ transport: 'websocket', websocket: { message: 'x'.repeat(65537) } }, false), /^perf\.websocket\.message 不能超过 65536 字节$/);
  expectConfigError(() => parsePerf({ transport: 'websocket', websocket: { message: 1 } }, false), /^perf\.websocket\.message 必须是非空字符串$/);
  expectConfigError(() => parsePerf({ transport: 'mqtt', mqtt: { topic: 1, message: 'm' } }, false), /^perf\.mqtt\.topic 必须是非空字符串$/);
  expectConfigError(() => parsePerf({ transport: 'mqtt', mqtt: { topic: 't', message: 1 } }, false), /^perf\.mqtt\.message 必须是非空字符串$/);
  expectConfigError(() => parsePerf({ transport: 'mqtt', mqtt: { topic: 't', message: 'x'.repeat(65537) } }, false), /^perf\.mqtt\.message 不能超过 65536 字节$/);
  expectConfigError(() => parsePerf({ transport: 'mqtt', mqtt: { topic: 't', message: 'm', client_id_prefix: 1 } }, false), /^perf\.mqtt\.client_id_prefix 必须是非空字符串$/);
  expectConfigError(() => parsePerf({ transport: 'mqtt', mqtt: { topic: 't', message: 'm', client_id_prefix: 'x'.repeat(65001) } }, false), /^perf\.mqtt\.client_id_prefix 过长/);
  expectConfigError(() => parsePerf({ transport: 'mqtt', mqtt: { topic: 't', message: 'm', username: 1 } }, false), /^perf\.mqtt\.username 必须是非空字符串$/);
  expectConfigError(() => parsePerf({ transport: 'mqtt', mqtt: { topic: 't', message: 'm', username: 'u', password: 1 } }, false), /^perf\.mqtt\.password 必须是非空字符串$/);
  expectConfigError(() => parsePerf({ transport: 'grpc', grpc: { proto: 1, service: 's', method: 'm' } }, false), /^perf\.grpc\.proto 必须是非空字符串$/);
  expectConfigError(() => parsePerf({ transport: 'grpc', grpc: { proto: 'p', service: 1, method: 'm' } }, false), /^perf\.grpc\.service 必须是非空字符串$/);
  expectConfigError(() => parsePerf({ transport: 'grpc', grpc: { proto: 'p', service: 's', method: 1 } }, false), /^perf\.grpc\.method 必须是非空字符串$/);
  expectConfigError(() => parsePerf({ transport: 'grpc', grpc: { proto: 'p', service: 's', method: 'm', authority: 1 } }, false), /^perf\.grpc\.authority 必须是非空字符串$/);
  expectConfigError(() => parsePerf({ path: 1 }, false), /^perf\.path 必须是非空字符串$/);
  expectConfigError(() => parsePerf({ metrics_path: 1 }, false), /^perf\.metrics_path 必须是非空字符串$/);
  assert.deepEqual(parsePerf({ transport: 'http' }, false).websocket, { expectReply: false, replyTimeoutMs: 3000 });
  assert.equal(parsePerf({ transport: 'http' }, false).mqtt, undefined);
  assert.equal(parsePerf({ transport: 'http' }, false).grpc, undefined);
  expectConfigError(() => parsePerf({ transport: 'grpc', headers: { ':path': '/' }, grpc: { proto: 'p', service: 's', method: 'm' } }, false), /^perf\.headers 不能覆盖 gRPC 强制头/);
  expectConfigError(() => parsePerf({ transport: 'grpc', headers: { te: '1' }, grpc: { proto: 'p', service: 's', method: 'm' } }, false), /^perf\.headers 不能覆盖 gRPC 强制头/);

  expectConfigError(() => parseEmbedded({ transport: 'serial', serial: { bridge_command: '' } }, false), /^embedded\.serial\.bridge_command 必须是非空字符串$/);
  expectConfigError(() => parseEmbedded({ transport: 'serial', serial: { bridge_command: 1 } }, false), /^embedded\.serial\.bridge_command 必须是非空字符串$/);
  expectConfigError(() => parseEmbedded({ transport: 'serial', serial: { bridge_command: 'x'.repeat(1025) } }, false), /^embedded\.serial\.bridge_command 最长 1024 字符$/);
  expectConfigError(() => parseEmbedded({ transport: 'serial', serial: { bridge_command: 'x', bridge_args: Array.from({ length: 33 }, () => 'a') } }, false), /^embedded\.serial\.bridge_args 最多 32 项$/);
  expectConfigError(() => parseEmbedded({ transport: 'serial', serial: { bridge_command: 'x', device: 1 } }, false), /^embedded\.serial\.device 必须是非空字符串$/);
  expectConfigError(() => parseEmbedded({ mode: 1 }, false), /^embedded\.mode 必须是非空字符串$/);
  expectConfigError(() => parseEmbedded({ transport: 1 }, false), /^embedded\.transport 必须是非空字符串$/);
  expectConfigError(() => parseEmbedded({ mode: 'log', logs: [] }, true), /^embedded\.mode=log 时必须配置至少一个 embedded\.logs 文件$/);
  expectConfigError(() => parseEmbedded({ mode: 'log', logs: Array.from({ length: 21 }, (_, i) => `f${i}.log`) }, false), /^embedded\.logs 最多 20 项$/);
  expectConfigError(() => parseEmbedded({ mode: 'simulation', host: 1 }, false), /^embedded\.host 必须是非空字符串$/);
  expectConfigError(() => parseEmbedded({ mode: 'hil', hil: { control_url: 'http://127.0.0.1:1', token: 1 } }, false), /^embedded\.hil\.token 必须是非空字符串$/);
  assert.equal(parseEmbedded({ mode: 'hil', hil: { control_url: 'http://127.0.0.1:1///' } }, false).hil?.controlUrl, 'http://127.0.0.1:1');
  expectConfigError(() => parseEmbedded({ mode: 'hil', hil: { control_url: 1 } }, false), /^embedded\.hil\.control_url 必须是非空字符串$/);
  expectConfigError(() => parseDesktop({ window_title: 1 }, false), /^desktop\.window_title 必须是非空字符串$/);
  expectConfigError(() => parseDesktop({ process_name: 1 }, false), /^desktop\.process_name 必须是非空字符串$/);
  expectConfigError(() => parseDesktop({ logs: Array.from({ length: 21 }, (_, i) => `f${i}.log`) }, false), /^desktop\.logs 最多 20 项$/);
  expectConfigError(() => parseGame({ dimension: 1 }, 'game2d'), /^game\.dimension 必须是非空字符串$/);
  expectConfigError(() => parseGame({ traversal: { navmesh: 1 } }, 'game3d'), /^game\.traversal\.navmesh 必须是对象$/);
  expectConfigError(() => parseGame({ traversal: { vlm: 1 } }, 'game3d'), /^game\.traversal\.vlm 必须是对象$/);
  expectConfigError(() => parseGame({ traversal: { vlm: { enabled: true, provider: 1 } } }, 'game3d'), /^game\.traversal\.vlm\.provider 必须是对象$/);
  expectConfigError(() => parseGame({ traversal: { vlm: { goal: 1 } } }, 'game3d'), /^game\.traversal\.vlm\.goal 必须是非空字符串$/);
  expectConfigError(() => parseGame({ traversal: { script_paths: [{ name: 'p', nodes: Array.from({ length: 101 }, (_, i) => `n${i}`) }] } }, 'game3d'), /^game\.traversal\.script_paths\[0\]\.nodes 最多 100 个节点$/);
  expectConfigError(() => parseGame({ traversal: { script_paths: [{ name: 'p', waypoints: Array.from({ length: 101 }, () => [0, 0]) }] } }, 'game2d'), /^game\.traversal\.script_paths\[0\]\.waypoints 最多 100 个坐标$/);
  expectConfigError(() => parseGame({ traversal: { keys: { down: 1 } } }, 'game2d'), /^game\.traversal\.keys\.down 必须是非空字符串$/);
  expectConfigError(() => parseGame({ traversal: { keys: { left: 1 } } }, 'game2d'), /^game\.traversal\.keys\.left 必须是非空字符串$/);
  expectConfigError(() => parseGame({ traversal: { keys: { right: 1 } } }, 'game2d'), /^game\.traversal\.keys\.right 必须是非空字符串$/);
});

test('W-005 config 第 3 批：安全与门禁配置段默认值与校验文案', () => {
  const digest = `demo:1@sha256:${'a'.repeat(64)}`;
  assertDigestPinnedImage(digest, 'img');
  expectConfigError(() => assertDigestPinnedImage('demo:1', 'img'), /^img 必须固定到 sha256 digest/);
  assert.equal(optionalCount(undefined, 'c'), undefined);
  assert.equal(optionalCount(null, 'c'), undefined);
  assert.equal(optionalCount(3, 'c'), 3);
  expectConfigError(() => optionalCount(-1, 'c'), /^c 必须是数字|^c 必须是 0~1000000/);

  assert.deepEqual(parseRiskBudget(undefined), {});
  assert.deepEqual(parseRiskBudget(null), {});
  assert.deepEqual(parseRiskBudget({
    max_deterministic_failures: 1,
    max_unknown: 2,
    max_visual_conflicts: 3,
    max_autonomous_high_issues: 4,
    max_chaos_high_issues: 5,
    max_cost_usd: 0.5,
  }), {
    maxDeterministicFailures: 1,
    maxUnknown: 2,
    maxVisualConflicts: 3,
    maxAutonomousHighIssues: 4,
    maxChaosHighIssues: 5,
    maxCostUsd: 0.5,
  });
  expectConfigError(() => parseRiskBudget({ max_visual_conflicts: 'x' }), /^gate\.risk_budget\.max_visual_conflicts 必须是数字$/);
  expectConfigError(() => parseRiskBudget({ max_autonomous_high_issues: 'x' }), /^gate\.risk_budget\.max_autonomous_high_issues 必须是数字$/);
  expectConfigError(() => parseRiskBudget({ max_chaos_high_issues: 'x' }), /^gate\.risk_budget\.max_chaos_high_issues 必须是数字$/);
  expectConfigError(() => parseRiskBudget({ max_cost_usd: 1000001 }), /^gate\.risk_budget\.max_cost_usd 必须在 0~1000000 之间$/);

  assert.deepEqual(parseCoverage(undefined), { requiredScenes: [], requiredCheckTypes: [], requiredStates: [] });
  assert.deepEqual(parseCoverage({ required_scenes: ['s'], required_check_types: ['deterministic'], required_states: ['done'] }), {
    requiredScenes: ['s'], requiredCheckTypes: ['deterministic'], requiredStates: ['done'],
  });
  const releaseGate = parseGate({ coverage: { required_scenes: ['extra'], required_states: ['done'] } }, 'release', ['s']);
  assert.equal(releaseGate.allowUnknown, false);
  assert.equal(releaseGate.requireAllChecksCompiled, true);
  assert.equal(releaseGate.riskBudget.maxCostUsd, 0);
  assert.deepEqual(releaseGate.coverage.requiredScenes, ['s', 'extra']);
  assert.deepEqual(releaseGate.coverage.requiredCheckTypes, ['deterministic']);
  const standardGate = parseGate({ allow_unknown: true, risk_budget: { max_unknown: 1 } }, 'standard', ['s']);
  assert.equal(standardGate.allowUnknown, true);
  assert.equal(standardGate.riskBudget.maxUnknown, 1);

  assert.deepEqual(parseSecuritySeverities(['critical', 'low'], 'sev'), ['critical', 'low']);
  expectConfigError(() => parseSecuritySeverities(['bad'], 'sev'), /^sev 包含未知严重度：bad$/);
  expectConfigError(() => parseSecuritySeverities(['high', 'high'], 'sev'), /^sev 存在重复严重度$/);
  assert.equal(parseContainerImage(undefined, 'img'), DEFAULT_SANDBOX_IMAGE);
  assert.equal(parseContainerImage(digest, 'img'), digest);
  expectConfigError(() => parseContainerImage('bad image', 'img'), /^img/);

  const sandbox = parseSecuritySandbox(undefined, 'standard');
  assert.equal(sandbox.mode, 'docker');
  assert.equal(sandbox.network, 'none');
  assert.equal(sandbox.memoryMb, 1024);
  assert.equal(sandbox.cpus, 1);
  assert.equal(sandbox.pidsLimit, 128);
  assert.equal(sandbox.user, '65534:65534');
  const releaseSandbox = parseSecuritySandbox({}, 'release');
  assert.equal(releaseSandbox.memoryMb, 2048);
  assert.equal(releaseSandbox.cpus, 2);
  assert.equal(releaseSandbox.pidsLimit, 256);
  expectConfigError(() => parseSecuritySandbox({ mode: 'bad' }), /^security\.sandbox\.mode 只支持 docker \/ podman \/ host$/);
  expectConfigError(() => parseSecuritySandbox({ network: 'bad' }), /^security\.sandbox\.network 只支持 none \/ bridge \/ host$/);
  expectConfigError(() => parseSecuritySandbox({ image: 'bad image' }), /^security\.sandbox\.image/);
  expectConfigError(() => parseSecuritySandbox({ allow_host_execution: 1 }), /^security\.sandbox\.allow_host_execution 必须是 true 或 false$/);
  expectConfigError(() => parseSecuritySandbox({ user: 1 }), /^security\.sandbox\.user 必须是非空字符串$/);
  expectConfigError(() => parseSecuritySandbox({ cpus: 'x' }), /^security\.sandbox\.cpus 必须是数字$/);

  const auth = parseSecurityAuthorization(undefined);
  assert.equal(auth.ratePerSecond, 5);
  assert.equal(auth.maxRequests, 200);
  assert.equal(auth.allowProduction, false);
  assert.deepEqual(auth.allowedHosts, []);
  expectConfigError(() => parseSecurityAuthorization({ rate_per_second: 'x' }), /^security\.authorization\.rate_per_second 必须是数字$/);
  expectConfigError(() => parseSecurityAuthorization({ rate_per_second: 0 }), /^security\.authorization\.rate_per_second 必须大于 0 且不超过 1000$/);
  expectConfigError(() => parseSecurityAuthorization({ reference: 1 }), /^security\.authorization\.reference 必须是非空字符串$/);
  expectConfigError(() => parseSecurityAuthorization({ allowed_hosts: 1 }), /^security\.authorization\.allowed_hosts 必须是字符串数组$/);
  expectConfigError(() => parseSecurityAuthorization({ allow_production: 1 }), /^security\.authorization\.allow_production 必须是 true 或 false$/);
  expectConfigError(() => parseSecurityAuthorization({ max_requests: 0 }), /^security\.authorization\.max_requests 必须是 1~10000 之间的整数$/);

  assert.deepEqual(parseSecurityIdentities(undefined), []);
  assert.deepEqual(parseSecurityIdentities(null), []);
  expectConfigError(() => parseSecurityIdentities(1), /^security\.dast\.identities 必须是数组$/);
  expectConfigError(() => parseSecurityIdentities([{ name: 'a', cookies: 1 }]), /^security\.dast\.identities\[0\]\.cookies 必须是对象$/);
  expectConfigError(() => parseSecurityIdentities([{ name: 'a' }, { name: 'a' }]), /^security\.dast\.identities 名称重复：a$/);
  assert.deepEqual(parseSecurityObjects(undefined), []);
  expectConfigError(() => parseSecurityObjects(1), /^security\.dast\.objects 必须是数组$/);
  expectConfigError(() => parseSecurityObjects([{ name: 'o', path: '/o', owner_identity: 'a', other_identity: 'b', owner_id: '1', other_id: '' }]), /^security\.dast\.objects\[0\]\.other_id 必须是非空字符串$/);

  const fuzz = parseSecurityFuzz(undefined);
  assert.equal(fuzz.method, 'POST');
  assert.equal(fuzz.path, '/');
  assert.equal(fuzz.maxRequests, 40);
  expectConfigError(() => parseSecurityFuzz({ method: 1 }), /^security\.dast\.fuzz\.method 必须是非空字符串$/);
  expectConfigError(() => parseSecurityFuzz({ method: 'DELETE' }), /^security\.dast\.fuzz\.method 只支持 GET \/ POST \/ PUT \/ PATCH$/);
  expectConfigError(() => parseSecurityFuzz({ path: 1 }), /^security\.dast\.fuzz\.path 必须是非空字符串$/);
  const upload = parseSecurityUpload(undefined);
  assert.equal(upload.path, '/upload');
  assert.equal(upload.field, 'file');
  assert.equal(upload.filename, 'eyeguard-canary.txt');
  expectConfigError(() => parseSecurityUpload({ path: 1 }), /^security\.dast\.upload\.path 必须是非空字符串$/);
  expectConfigError(() => parseSecurityUpload({ field: 1 }), /^security\.dast\.upload\.field 必须是非空字符串$/);
  expectConfigError(() => parseSecurityUpload({ filename: 1 }), /^security\.dast\.upload\.filename 必须是非空字符串$/);
  expectConfigError(() => parseSecurityDast({ ssrf_callback_url: 1 }), /^security\.dast\.ssrf_callback_url 必须是非空字符串$/);

  const license = parseSecurityLicensePolicy(undefined);
  assert.ok(license.allowed.includes('MIT'));
  assert.ok(license.allowed.includes('Unlicense'));
  assert.ok(license.review.includes('AGPL-3.0-only'));
  assert.ok(license.review.includes('Commons-Clause'));
  assert.equal(license.failOnUnknown, false);
  const customLicense = parseSecurityLicensePolicy({ allowed: ['MIT'], review: [], fail_on_unknown: true });
  assert.deepEqual(customLicense, { allowed: ['MIT'], denied: [], review: [], failOnUnknown: true });
  expectConfigError(() => parseSecurityLicensePolicy({ allowed: 1 }), /^security\.license_policy\.allowed 必须是字符串数组$/);
  expectConfigError(() => parseSecurityLicensePolicy({ review: 1 }), /^security\.license_policy\.review 必须是字符串数组$/);

  assert.equal(parseExternalScanner({ name: 's', command: ['x'] }, 'ext').format, 'sarif');
  expectConfigError(() => parseExternalScanner({ name: 'con', command: ['x'] }, 'ext'), /^ext\.name 必须是 1~64 位/);
  expectConfigError(() => parseExternalScanner({ name: 'ok', command: [] }, 'ext'), /^ext\.command 不能为空$/);
  expectConfigError(() => parseExternalScanner({ name: 'ok', command: ['x'], format: 'bad' }, 'ext'), /^ext\.format 不支持：bad$/);
  expectConfigError(() => parseExternalScanner({ name: 'ok', command: ['x'], network: 'bad' }, 'ext'), /^ext\.network 只支持 none \/ bridge \/ host$/);
  expectConfigError(() => parseExternalScanner({ name: 'ok', command: ['x'], env: { '1BAD': 'v' } }, 'ext'), /^ext\.env 包含非法环境变量名：1BAD$/);
  for (const reportPath of ['/output/', '/output/a\\b', '/output/../x', '/output/a//b', '/output/a.', '/output/con']) {
    expectConfigError(() => parseExternalScanner({ name: 'ok', command: ['x'], report_path: reportPath }, 'ext'), /^ext\.report_path 必须是 \/output 下的规范绝对路径$/);
  }
  assert.equal(parseExternalScanner({ name: 'ok', command: ['x'], report_path: '/output/a.json' }, 'ext').reportPath, '/output/a.json');
  expectConfigError(() => parseExternalScanner({ name: 'ok', command: ['x'], image: 'bad image' }, 'ext'), /^ext\.image/);

  const db = parseSecurityDependencyDatabase(undefined);
  assert.equal(db.mode, 'builtin');
  assert.equal(db.endpoint, 'https://api.osv.dev');
  assert.equal(db.timeoutMs, 15000);
  assert.equal(parseSecurityDependencyDatabase({ endpoint: 'http://127.0.0.1:8080///' }).endpoint, 'http://127.0.0.1:8080');
  expectConfigError(() => parseSecurityDependencyDatabase({ mode: 'bad' }), /^security\.dependency_database\.mode 只支持 builtin \/ osv$/);
  expectConfigError(() => parseSecurityDependencyDatabase({ endpoint: 'not a url' }), /^security\.dependency_database\.endpoint 不是合法 URL$/);
  expectConfigError(() => parseSecurityDependencyDatabase({ endpoint: 'ftp://x' }), /^security\.dependency_database\.endpoint 只允许无内嵌凭据的 http\/https URL$/);
  expectConfigError(() => parseSecurityDependencyDatabase({ endpoint: 'http://example.com' }), /^security\.dependency_database\.endpoint 的 http 协议只允许本机地址$/);

  const sec = parseSecurity(undefined, 'standard');
  assert.equal(sec.enabled, false);
  assert.equal(sec.mode, 'audit');
  assert.deepEqual(sec.requiredScanners, STANDARD_REQUIRED_SCANNERS);
  assert.deepEqual(sec.blockSeverities, ['critical', 'high']);
  assert.deepEqual(sec.reviewSeverities, ['medium']);
  assert.equal(sec.exceptionsPath, '.eyeguard/security-exceptions.json');
  const releaseSec = parseSecurity(undefined, 'release');
  assert.equal(releaseSec.enabled, true);
  assert.equal(releaseSec.mode, 'enforce');
  assert.equal(releaseSec.failClosed, true);
  assert.deepEqual(releaseSec.requiredScanners, RELEASE_REQUIRED_SCANNERS);
  assert.equal(releaseSec.licensePolicy.failOnUnknown, true);
  assert.equal(releaseSec.externalScanners.length, RELEASE_EXTERNAL_SCANNER_PRESETS.length);
  assert.ok(releaseSec.externalScanners.every((scanner) => scanner.enabled && scanner.required));
  assert.equal(parseSecurity({ mode: 'enforce' }, 'standard').mode, 'enforce');
  expectConfigError(() => parseSecurity({ mode: 'bad' }, 'standard'), /^security\.mode 只支持 audit \/ enforce$/);
  expectConfigError(() => parseSecurity({ required_scanners: ['bad'] }, 'standard'), /^security\.required_scanners 包含未知扫描器：bad$/);
  expectConfigError(() => parseSecurity({ required_scanners: ['secrets', 'secrets'] }, 'standard'), /^security\.required_scanners 存在重复项$/);
  expectConfigError(() => parseSecurity({ external_scanners: 1 }, 'standard'), /^security\.external_scanners 必须是数组$/);
  expectConfigError(() => parseSecurity({ external_scanners: [{ name: 'a', command: ['x'] }, { name: 'A', command: ['x'] }] }, 'standard'), /^security\.external_scanners 名称重复：A$/);
  expectConfigError(() => parseSecurity({ sandbox: { cpus: 65 } }, 'standard'), /^security\.sandbox\.cpus 必须大于 0 且不超过 64$/);
  expectConfigError(() => parseSecurity({ sandbox: { mode: 'host', image: digest }, external_scanners: [{ name: 'a', command: ['x'], report_path: '/output/a.json' }] }, 'standard'), /^security\.external_scanners\.report_path 只能用于 docker\/podman 沙箱$/);
  expectConfigError(() => parseSecurity({ dast: { protected_paths: ['rel'] } }, 'standard'), /^security\.dast 的受保护路径、对象、模糊测试和上传路径必须是同源绝对路径$/);
  expectConfigError(() => parseSecurity({ dast: { objects: [{ name: 'o', path: '/o', owner_identity: 'a', other_identity: 'b', owner_id: '1', other_id: '2' }] } }, 'standard'), /^security\.dast\.objects\.o 引用了不存在的身份$/);
  expectConfigError(() => parseSecurity({ dast: { ssrf_callback_url: 'ftp://x' } }, 'standard'), /^security\.dast\.ssrf_callback_url 只允许无内嵌凭据的 http\/https URL$/);
  expectConfigError(() => parseSecurity({ dast: { enabled: true } }, 'standard'), /^security\.dast\.enabled=true 时必须显式启用 security\.authorization\.enabled$/);
  expectConfigError(() => parseSecurity({ dast: { enabled: true }, authorization: { enabled: true } }, 'standard'), /^security\.dast\.enabled=true 时必须填写 security\.authorization\.reference$/);
  expectConfigError(() => parseSecurity({ dast: { active: true } }, 'standard'), /^security\.dast\.active=true 时必须先启用 security\.dast\.enabled$/);
  expectConfigError(() => parseSecurity({ dast: { fuzz: { enabled: true } } }, 'standard'), /^security\.dast\.fuzz\.enabled=true 时必须先启用 security\.dast\.enabled$/);
  expectConfigError(() => parseSecurity({ dast: { upload: { enabled: true } } }, 'standard'), /^security\.dast\.upload\.enabled=true 时必须先启用 security\.dast\.enabled$/);
  expectConfigError(() => parseSecurity({ sandbox: { mode: 'host' } }, 'release'), /^发布预设要求 security\.sandbox\.mode 使用 docker 或 podman/);
  expectConfigError(() => parseSecurity({ external_scanners: [{ ...RELEASE_EXTERNAL_SCANNER_PRESETS[0], enabled: false }] }, 'release'), /^发布预设要求外部扫描器 osv 必须启用且 required=true$/);
  expectConfigError(() => parseSecurity({ external_scanners: [{ ...RELEASE_EXTERNAL_SCANNER_PRESETS[0], timeout_ms: 300001 }] }, 'release'), /^发布预设要求外部扫描器 osv 使用内置镜像/);
});

test('W-005 config 第 4 批：边界值、默认值与 loadConfig 校验分支', async () => {
  // 视觉供应商 base_url label 与剩余 web/template 边界。
  expectConfigError(() => parseOpenAiProvider({ name: 'n', model: 'm', base_url: 1 }, 'vp'), /^vp\.base_url 必须是非空字符串$/);
  expectConfigError(() => parseTemporal({ change_threshold: 'x' }), /^temporal\.change_threshold 必须是数字$/);
  assert.equal(parseTemporalTimeline({ region: { x: 0.0001, w: 1 } }).region.x, 0.0001);
  assert.equal(parseTemporalTimeline({ region: { y: 0.0001, h: 1 } }).region.y, 0.0001);
  assert.equal(parseTemporalTimeline({ flicker_min_amplitude: 255 }).flickerMinAmplitude, 255);
  assert.equal(parseTemporalTimeline({ jitter_std: 255 }).jitterStd, 255);
  assert.equal(parseTemporalTimeline({ sub_block_min_amplitude: 255 }).subBlockMinAmplitude, 255);
  assert.equal(parseTemporalTimeline({ drift_min_delta: 255 }).driftMinDelta, 255);
  expectConfigError(
    () => parseEngine({ kind: 'no-such-engine' }),
    new RegExp(`^engine\\.kind 不支持：no-such-engine（支持 ${supportedEngineKinds().join(' / ')} 及其常见别名）$`),
  );
  const releaseTemplate = configTemplateForProfile('release');
  assert.equal(releaseTemplate.includes('\n\n  exceptions_path:'), false);
  validateAdapterScenes('api', [{
    name: 'w',
    actions: [],
    checks: [{ type: 'subjective' }],
  }]);

  // adapters 边界值与默认属性。
  assert.equal(parseCli({ watch_files: Array.from({ length: 20 }, (_, i) => `f${i}`) }).watchFiles.length, 20);
  assert.equal(parsePerf({ transport: 'websocket', websocket: { message: 'a'.repeat(65536) } }, false).websocket.message?.length, 65536);
  expectConfigError(() => parsePerf({ transport: 'websocket', websocket: { message: 'a'.repeat(65537) } }, false), /^perf\.websocket\.message 不能超过 65536 字节$/);
  expectConfigError(() => parsePerf({ transport: 'mqtt', mqtt: { topic: 't', message: 'a'.repeat(65537) } }, false), /^perf\.mqtt\.message 不能超过 65536 字节$/);
  const mqttDefault = parsePerf({ transport: 'mqtt', mqtt: { topic: 't', message: 'm' } }, false).mqtt;
  assert.equal(mqttDefault?.clientIdPrefix, 'eyeguard');
  assert.equal(Object.prototype.hasOwnProperty.call(mqttDefault, 'username'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(mqttDefault, 'password'), false);
  assert.equal(parsePerf({ transport: 'mqtt', mqtt: { topic: 't', message: 'm', client_id_prefix: 'a'.repeat(65000) } }, false).mqtt?.clientIdPrefix?.length, 65000);
  expectConfigError(() => parsePerf({ transport: 'mqtt', mqtt: { topic: 't', message: 'm', client_id_prefix: 'a'.repeat(65001) } }, false), /^perf\.mqtt\.client_id_prefix 过长/);
  const httpPerf = parsePerf({ transport: 'http' }, false);
  assert.equal(Object.prototype.hasOwnProperty.call(httpPerf, 'mqtt'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(httpPerf, 'grpc'), false);
  assert.equal(parsePerf({ transport: 'http', headers: { te: 'x' } }, false).headers.te, 'x');
  for (const header of [':method', 'content-type', 'te', 'grpc-timeout', 'user-agent']) {
    expectConfigError(
      () => parsePerf({ transport: 'grpc', headers: { [header]: 'x' }, grpc: { proto: 'p', service: 's', method: 'm' } }, false),
      /^perf\.headers 不能覆盖 gRPC 强制头/,
    );
  }
  assert.equal(parseEmbedded({ transport: 'serial', serial: { bridge_command: '  node  ' } }, false).serial?.bridgeCommand, 'node');
  assert.equal(parseEmbedded({ transport: 'serial', serial: { bridge_command: 'a'.repeat(1024) } }, false).serial?.bridgeCommand?.length, 1024);
  assert.equal(parseEmbedded({ transport: 'serial', serial: { bridge_command: 'node', bridge_args: Array.from({ length: 32 }, () => 'a') } }, false).serial?.bridgeArgs?.length, 32);
  expectConfigError(
    () => parseEmbedded({ transport: 'serial', host: '127.0.0.1', serial: { bridge_command: 'node' } }, false),
    /^embedded\.transport=serial 时不使用 embedded\.host\/port/,
  );
  assert.equal(
    parseEmbedded({ transport: 'serial', mode: 'log', logs: ['app.log'], serial: { bridge_command: 'node' } }, true).mode,
    'log',
  );
  expectConfigError(() => parseEmbedded({ timeout_ms: 1 }, false), /^embedded\.timeout_ms 必须是 100~60000 之间的整数$/);
  expectConfigError(() => parseEmbedded({ max_log_bytes: 1 }, false), /^embedded\.max_log_bytes 必须是 1024~10485760 之间的整数$/);
  assert.equal(parseDesktop({ window_title: 'demo', logs: Array.from({ length: 20 }, (_, i) => `f${i}.log`) }, false).logs.length, 20);
  assert.equal(parseGame({ traversal: { script_paths: [{ name: 'p', nodes: Array.from({ length: 100 }, (_, i) => `n${i}`) }] } }, 'game3d').traversal.scriptPaths[0]?.nodes?.length, 100);
  assert.equal(parseGame({ traversal: { script_paths: [{ name: 'p', waypoints: Array.from({ length: 100 }, () => [0, 0]) }] } }, 'game2d').traversal.scriptPaths[0]?.waypoints.length, 100);
  assert.deepEqual(parseGame({}, 'game3d').traversal.keys, { up: 'KeyW', down: 'KeyS', left: 'KeyA', right: 'KeyD' });
  assert.equal(parseGame({}, 'game2d').traversal.stepTimeoutMs, 1200);
  assert.equal(parseGame({}, 'game3d').traversal.stepTimeoutMs, 4000);

  await withConfigDir(async (file) => {
    const missing = path.join(path.dirname(file), 'missing.yaml');
    await assert.rejects(
      () => loadConfig(missing),
      (error: unknown) => {
        assert.ok(error instanceof ConfigError);
        assert.equal(error.message, `找不到配置文件：${missing}`);
        return true;
      },
    );
    await expectLoadError(file, `${WEB}profile: 1\n`, /^profile 必须是非空字符串$/);
    await expectLoadError(file, WEB.replace('type: web', 'type: 1'), /^type 必须是非空字符串$/);
    await expectLoadError(file, `${WEB}adapter: 1\n`, /^adapter 必须是非空字符串$/);
    await expectLoadError(file, WEB.replace('base_url: http://127.0.0.1:1', 'base_url: 1'), /^base_url 必须是非空字符串$/);
    await expectLoadError(file, `${API}explorer:\n  enabled: false\n  provider: 1\n`, /^explorer\.provider 必须是对象$/);
    await expectLoadError(file, `${WEB}start_command: 1\n`, /^start_command 必须是非空字符串$/);
    await expectLoadError(file, `${API}base_url: ftp://example.test\n`, /^base_url 必须是合法的 http\(s\) URL$/);

    const cli = await loadText(file, CLI);
    assert.equal(cli.baseUrl, '');
    await expectLoadError(file, `${CLI}start_command: "   "\n`, /^start_command 必须是非空字符串$/);
    assert.equal((await loadText(file, 'project: p\ntype: web\nbase_url: file:///tmp/index.html\nscenes:\n  - name: s\n    actions: []\n')).type, 'web');
    assert.equal((await loadText(file, `${WEB}start_command: "  node x  "\n`)).startCommand, 'node x');
    const apiNoScenes = await loadText(file, 'project: p\ntype: web\nbase_url: http://127.0.0.1:1\nexplorer:\n  enabled: true\n  provider: { name: x, model: m }\n');
    assert.equal(apiNoScenes.scenes.length, 0);
    assert.equal((await loadText(file, `${API}vision: {}\ncritic: {}\nrecord: {}\n`)).type, 'api');
    assert.equal((await loadText(file, `${JOINT}vision: {}\ncritic: {}\nrecord: {}\n`)).joint?.enabled, true);
    assert.equal((await loadText(file, `${EMBEDDED}  - name: s2\n    actions:\n      - frame: PING\n`)).type, 'embedded');
    assert.equal((await loadText(file, `${DESKTOP}vision:\n  enabled: true\n  providers:\n    - { name: a, model: m }\n    - { name: b, model: m }\ncritic:\n  enabled: true\n  providers: [a, b]\n`)).type, 'desktop');
    assert.equal((await loadText(file, `${DESKTOP}record:\n  video: true\n`)).type, 'desktop');
    assert.equal((await loadText(file, WEB.replace('type: web', 'type: web\nbrowser: chromium'))).browser, 'chromium');
    await expectLoadError(file, `${WEB}browser: 1\n`, /^browser 必须是非空字符串$/);
    await expectLoadError(
      file,
      WEB.replace('scenes:\n  - name: s\n    actions: []\n', 'scenes:\n  - name: s\n    actions:\n      - request: { method: GET, url: /x }\n'),
      /^场景「s」的动作 1 是 request 动作，仅 api 适配器支持/,
    );
    await expectLoadError(file, `${CLI}vision:\n  enabled: true\n`, /^vision 不支持当前适配器/);
    await expectLoadError(file, `${CLI}critic:\n  enabled: true\n`, /^critic 不支持当前适配器/);
    await expectLoadError(file, `${CLI}record:\n  video: true\n`, /^record\.video 不支持当前适配器（type: cli）；请移除相关配置$/);
    await expectLoadError(file, 'project: p\ntype: embedded\nembedded:\n  mode: simulation\nscenes:\n  - name: s\n    actions: []\n', /^embedded\.mode=simulation 时必须配置 embedded\.port$/);
    await expectLoadError(file, 'project: p\ntype: desktop\ndesktop: {}\nscenes:\n  - name: s\n    actions: []\n', /^desktop 适配器需要 desktop\.window_title 或 desktop\.process_name 至少一项$/);
    await expectLoadError(file, 'project: p\ntype: perf\nbase_url: http://127.0.0.1:1\nscenes:\n  - name: s\n    actions:\n      - load: { path: /, message: hi }\n', /动作 1 使用 message\/expect_reply，但 perf\.transport 不是 websocket\/mqtt$/);
    await expectLoadError(file, 'project: p\ntype: perf\nbase_url: http://127.0.0.1:1\nperf:\n  transport: mqtt\n  mqtt: { topic: t, message: m }\nscenes:\n  - name: s\n    actions:\n      - load: { path: /, expect_reply: true }\n', /动作 1 在 MQTT 传输下不支持 expect_reply/);
    await expectLoadError(file, 'project: p\ntype: perf\nbase_url: http://127.0.0.1:1\nperf:\n  transport: grpc\n  grpc: { proto: p, service: s, method: m }\nscenes:\n  - name: s\n    actions:\n      - load: { path: /, message: hi }\n', /动作 1 在 gRPC 传输下不支持 message\/expect_reply/);
    await expectLoadError(file, 'project: p\ntype: perf\nbase_url: http://127.0.0.1:1\nperf:\n  transport: http\nscenes:\n  - name: s\n    actions:\n      - load: { path: /, method: PUBLISH }\n', /动作 1 在 HTTP 传输下不支持 PUBLISH 方法$/);
    await expectLoadError(file, 'project: p\ntype: perf\nbase_url: http://127.0.0.1:1\nperf:\n  transport: websocket\nscenes:\n  - name: s\n    actions:\n      - load: { path: /, method: POST }\n', /动作 1 在 WebSocket 传输下只能使用 GET 握手$/);
    await expectLoadError(file, 'project: p\ntype: perf\nbase_url: http://127.0.0.1:1\nperf:\n  transport: mqtt\n  mqtt: { topic: t, message: m }\nscenes:\n  - name: s\n    actions:\n      - load: { path: /, method: GET }\n', /动作 1 在 MQTT 传输下只能使用 PUBLISH$/);
    await expectLoadError(file, 'project: p\ntype: perf\nbase_url: http://127.0.0.1:1\nperf:\n  transport: grpc\n  grpc: { proto: p, service: s, method: m }\nscenes:\n  - name: s\n    actions:\n      - load: { path: /, method: GET }\n', /动作 1 在 gRPC 传输下只能使用 POST$/);
    await expectLoadError(file, 'project: p\ntype: library\nscenes:\n  - name: s\n    actions:\n      - library_run: {}\n', /^场景「s」的动作 1 是 library_run，但没有 command/);
    assert.equal((await loadText(file, 'project: p\ntype: library\nlibrary:\n  test_command: node test.js\nscenes:\n  - name: s\n    actions:\n      - library_run: {}\n')).type, 'library');
    assert.equal((await loadText(file, 'project: p\ntype: library\nscenes:\n  - name: s\n    actions:\n      - wait_ms: 1\n')).type, 'library');
    // 联合场景与 VLM 非命中分支。
    assert.equal((await loadText(file, 'project: p\ntype: game2d\nbase_url: http://127.0.0.1:1\nscenes:\n  - name: s\n    actions:\n      - traverse: { mode: random, steps: 1 }\n')).type, 'game2d');
    assert.equal((await loadText(file, 'project: p\ntype: game2d\nbase_url: http://127.0.0.1:1\nscenes:\n  - name: s\n    actions:\n      - wait_ms: 1\n')).type, 'game2d');
    // 联合场景基础配置有效且不触发非 web 不支持项。
    assert.equal((await loadText(file, JOINT)).joint?.enabled, true);
  });
});

test('W-005 config 第 5 批：联合场景/共识/spec/审查例外边界', async () => {
  assert.deepEqual(emptyJoint(), { enabled: false, scenarios: [] });
  assert.deepEqual(parseConsensus(undefined, new Set(), false), {
    enabled: false, onConflict: 'needs_review', groups: [],
  });
  assert.deepEqual(parseConsensus(null, new Set(), false), {
    enabled: false, onConflict: 'needs_review', groups: [],
  });
  expectConfigError(() => parseConsensus({ on_conflict: 1 }, new Set(), false), /^consensus\.on_conflict 必须是非空字符串$/);
  expectConfigError(() => parseConsensus({ on_conflict: 'bad' }, new Set(), false), /^consensus\.on_conflict 只支持 needs_review \/ blocked$/);
  expectConfigError(() => parseConsensus({ enabled: 1 }, new Set(), false), /^consensus\.enabled 必须是 true 或 false$/);
  expectConfigError(() => parseConsensus({ enabled: true }, new Set(), true), /^联合场景暂不支持 consensus/);
  expectConfigError(() => parseConsensus({ enabled: true }, new Set(), false), /^consensus\.groups 必须是非空数组/);
  expectConfigError(() => parseConsensus({ enabled: true, groups: 1 }, new Set(), false), /^consensus\.groups 必须是非空数组/);
  expectConfigError(() => parseConsensus({ enabled: true, groups: Array.from({ length: 21 }, () => ({})) }, new Set(), false), /^consensus\.groups 最多 20 个分组$/);
  const validDetector = (over: Record<string, unknown> = {}) => ({ scene: 's', check: 'c1', ...over });
  expectConfigError(() => parseConsensus({ enabled: true, groups: [1] }, new Set(), false), /^consensus\.groups\[0\] 必须是对象$/);
  expectConfigError(() => parseConsensus({ enabled: true, groups: [{ id: '', detectors: [] }] }, new Set(), false), /^consensus\.groups\[0\]\.id 必须是非空字符串$/);
  expectConfigError(() => parseConsensus({ enabled: true, groups: [{ id: 'bad id', detectors: [] }] }, new Set(), false), /^consensus\.groups\[0\]\.id 只允许 1~64 位/);
  expectConfigError(() => parseConsensus({ enabled: true, groups: [{ id: 'g', detectors: [validDetector(), validDetector()] }, { id: 'g', detectors: [validDetector(), validDetector()] }] }, new Set(['s']), false), /^consensus 分组 id 重复：g$/);
  expectConfigError(() => parseConsensus({ enabled: true, groups: [{ id: 'g', description: 1, detectors: [validDetector(), validDetector()] }] }, new Set(['s']), false), /^consensus\.groups\[0\]\.description 必须是非空字符串$/);
  expectConfigError(() => parseConsensus({ enabled: true, groups: [{ id: 'g', detectors: [validDetector()] }] }, new Set(['s']), false), /^consensus\.groups\[0\]\.detectors 必须是 2~8 个检测器/);
  expectConfigError(() => parseConsensus({ enabled: true, groups: [{ id: 'g', detectors: Array.from({ length: 9 }, () => validDetector()) }] }, new Set(['s']), false), /^consensus\.groups\[0\]\.detectors 必须是 2~8 个检测器/);
  expectConfigError(() => parseConsensus({ enabled: true, groups: [{ id: 'g', detectors: [1, validDetector()] }] }, new Set(['s']), false), /^consensus\.groups\[0\]\.detectors\[0\] 必须是对象$/);
  expectConfigError(() => parseConsensus({ enabled: true, groups: [{ id: 'g', detectors: [{ scene: 's' }, { scene: 's', check: 'c' }] }] }, new Set(['s']), false), /必须且只能声明/);
  expectConfigError(() => parseConsensus({ enabled: true, groups: [{ id: 'g', detectors: [{ scene: 's', check: 'c', critic: true }, { scene: 's', check: 'c' }] }] }, new Set(['s']), false), /必须且只能声明/);
  expectConfigError(() => parseConsensus({ enabled: true, groups: [{ id: 'g', detectors: [{ security: 'x', scene: 's' }, validDetector()] }] }, new Set(['s']), false), /security 检测器不接受 scene/);
  expectConfigError(() => parseConsensus({ enabled: true, groups: [{ id: 'g', detectors: [{ security: 1 }, validDetector()] }] }, new Set(['s']), false), /detectors\[0\]\.security 必须是非空字符串$/);
  expectConfigError(() => parseConsensus({ enabled: true, groups: [{ id: 'g', detectors: [{ scene: 'missing', check: 'c' }, validDetector()] }] }, new Set(['s']), false), /detectors\[0\]\.scene 引用了不存在的场景「missing」/);
  expectConfigError(() => parseConsensus({ enabled: true, groups: [{ id: 'g', detectors: [{ scene: 's', critic: 1 }, validDetector()] }] }, new Set(['s']), false), /critic 只能为 true/);
  assert.deepEqual(parseConsensus({
    enabled: true,
    on_conflict: 'blocked',
    groups: [{
      id: 'g',
      description: 'd',
      detectors: [{ security: 'sem.eval' }, { scene: 's', critic: true }, { scene: 's', check: 'c1' }],
    }],
  }, new Set(['s']), false), {
    enabled: true,
    onConflict: 'blocked',
    groups: [{
      id: 'g',
      description: 'd',
      detectors: [{ security: 'sem.eval' }, { scene: 's', critic: true }, { scene: 's', check: 'c1' }],
    }],
  });

  assert.deepEqual(parseSpec(undefined), { enabled: false, dir: '.eyeguard/specs', keyEnv: 'EYEGUARD_SPEC_KEY' });
  assert.deepEqual(parseSpec({ enabled: true, dir: 'custom', key_env: 'K' }), { enabled: true, dir: 'custom', keyEnv: 'K' });
  expectConfigError(() => parseSpec({ dir: 1 }), /^spec\.dir 必须是非空字符串$/);
  expectConfigError(() => parseSpec({ key_env: 1 }), /^spec\.key_env 必须是非空字符串$/);
  expectConfigError(() => parseSpec({ dir: path.resolve('abs') }), /^spec\.dir 必须是相对配置目录的路径$/);
  expectConfigError(() => parseSpec({ enabled: 1 }), /^spec\.enabled 必须是 true 或 false$/);
  assert.deepEqual(parseReviewExceptions(undefined), {
    enabled: false,
    autoClose: true,
    path: '.eyeguard/review-exceptions.json',
    keyEnv: 'EYEGUARD_REVIEW_EXCEPTION_KEY',
  });
  assert.deepEqual(parseReviewExceptions({ enabled: true, auto_close: false, path: 'p.json', key_env: 'K' }), {
    enabled: true, autoClose: false, path: 'p.json', keyEnv: 'K',
  });
  expectConfigError(() => parseReviewExceptions({ path: 1 }), /^review_exceptions\.path 必须是非空字符串$/);
  expectConfigError(() => parseReviewExceptions({ key_env: 1 }), /^review_exceptions\.key_env 必须是非空字符串$/);
  expectConfigError(() => parseReviewExceptions({ path: path.resolve('abs') }), /^review_exceptions\.path 必须是相对配置目录的路径$/);
  expectConfigError(() => parseReviewExceptions({ enabled: 1 }), /^review_exceptions\.enabled 必须是 true 或 false$/);
  expectConfigError(() => parseReviewExceptions({ auto_close: 1 }), /^review_exceptions\.auto_close 必须是 true 或 false$/);

  assert.deepEqual(parseJointExtracts(undefined, 'ex', false), []);
  assert.deepEqual(parseJointExtracts(null, 'ex', true), []);
  expectConfigError(() => parseJointExtracts(1, 'ex', false), /^ex 必须是数组$/);
  expectConfigError(() => parseJointExtracts(Array.from({ length: 21 }, () => ({ name: 'a', expr: '1' })), 'ex', false), /^ex 最多 20 项$/);
  expectConfigError(() => parseJointExtracts([{ name: 'a', expr: '1' }], 'ex', true), /浏览器通道暂不支持变量提取/);
  expectConfigError(() => parseJointExtracts([1], 'ex', false), /^ex\[0\] 必须是对象$/);
  expectConfigError(() => parseJointExtracts([{ name: '1bad', expr: '1' }], 'ex', false), /^ex\[0\]\.name 必须是合法标识符/);
  expectConfigError(() => parseJointExtracts([{ name: 'a', expr: '1' }, { name: 'a', expr: '2' }], 'ex', false), /^ex 变量名重复：a$/);
  const extracts = parseJointExtracts([
    { name: 'token', expr: 'body.token' },
    { name: 'secret', expr: 'body.secret', sensitive: true },
  ], 'ex', false);
  assert.deepEqual(extracts, [
    { name: 'token', expr: 'body.token', sensitive: false },
    { name: 'secret', expr: 'body.secret', sensitive: true },
  ]);
  expectConfigError(() => parseJointExtracts([{ name: 'a', expr: 1 }], 'ex', false), /^ex\[0\]\.expr 必须是非空字符串$/);

  validatePageBaseUrl('http://127.0.0.1:1', 'u');
  validatePageBaseUrl('file:///tmp/index.html', 'u');
  expectConfigError(() => validatePageBaseUrl('ftp://example.test', 'u'), /^u 必须是合法的 http\(s\) 或 file URL$/);
  expectConfigError(() => validatePageBaseUrl('not a url', 'u'), /^u 必须是合法的 http\(s\) 或 file URL$/);

  const names = new Set<string>();
  collectTemplateNames('{{ a }} x {{b}}', names);
  collectTemplateNames(['{{ c }}', { nested: '{{ d }}' }], names);
  collectTemplateNames(123, names);
  assert.deepEqual([...names].sort(), ['a', 'b', 'c', 'd']);

  await withConfigDir(async (file) => {
    const base = await loadText(file, WEB);
    const scenes = [{ name: 's', actions: [] }];
    expectConfigError(() => buildJointChannelConfig(base, 1, 0, 0), /^joint\.scenarios\[0\]\.channels\[0\] 必须是对象$/);
    expectConfigError(() => buildJointChannelConfig(base, { name: '', type: 'web', scenes }, 0, 0), /^joint\.scenarios\[0\]\.channels\[0\]\.name 必须是非空字符串$/);
    expectConfigError(() => buildJointChannelConfig(base, { name: '1bad', type: 'web', scenes }, 0, 0), /\.name 必须是合法标识符/);
    expectConfigError(() => buildJointChannelConfig(base, { name: 'c', type: 'web', start_command: 'x', scenes }, 0, 0), /\.start_command 不支持/);
    expectConfigError(() => buildJointChannelConfig(base, { name: 'c', type: 1, scenes }, 0, 0), /\.type 必须是非空字符串$/);
    expectConfigError(() => buildJointChannelConfig(base, { name: 'c', type: 'desktop', scenes }, 0, 0), /桌面通道暂不支持联合场景/);
    expectConfigError(() => buildJointChannelConfig(base, { name: 'c', type: 'web', scenes: [] }, 0, 0), /^joint\.scenarios\[0\]\.channels\[0\]\.scenes 必须是非空数组$/);
    expectConfigError(() => buildJointChannelConfig(base, { name: 'c', type: 'web', scenes: [1] }, 0, 0), /^joint\.scenarios\[0\]\.channels\[0\]：scenes\.checks|^joint\.scenarios\[0\]\.channels\[0\]：scenes/);
    expectConfigError(() => buildJointChannelConfig(base, { name: 'c', type: 'web', scenes: [{ name: 's', actions: [] }, { name: 's', actions: [] }] }, 0, 0), /场景名重复：s$/);
    expectConfigError(() => buildJointChannelConfig(base, { name: 'c', type: 'api', base_url: 'ftp://x', scenes }, 0, 0), /合法的 http\(s\) URL$/);
    expectConfigError(() => buildJointChannelConfig(base, { name: 'c', type: 'cli', base_url: 'http://127.0.0.1:1', scenes }, 0, 0), /base_url 不适用于 cli 通道/);
    const cliBase = await loadText(file, CLI);
    expectConfigError(() => buildJointChannelConfig(cliBase, { name: 'c', type: 'web', scenes }, 0, 0), /^joint\.scenarios\[0\]\.channels\[0\] 的 web 通道需要 base_url/);
    expectConfigError(() => buildJointChannelConfig(cliBase, { name: 'c', type: 'perf', scenes }, 0, 0), /^joint\.scenarios\[0\]\.channels\[0\] 的 perf 通道需要 base_url/);
    expectConfigError(() => buildJointChannelConfig(base, { name: 'c', type: 'perf', base_url: 'https://example.com', scenes }, 0, 0), /perf base_url「https:\/\/example\.com」不是本机地址/);
    expectConfigError(() => buildJointChannelConfig(base, { name: 'c', type: 'perf', base_url: 'http://127.0.0.1:1', scenes: [{ name: 's', actions: [{ load: { path: '/', message: 'hi' } }] }] }, 0, 0), /动作 1 使用 message\/expect_reply/);
    expectConfigError(() => buildJointChannelConfig(base, { name: 'c', type: 'perf', base_url: 'http://127.0.0.1:1', scenes: [{ name: 's', actions: [{ load: { path: '/', method: 'PUBLISH' } }] }] }, 0, 0), /动作 1 在 HTTP 传输下不支持 PUBLISH 方法/);
    expectConfigError(() => buildJointChannelConfig(base, { name: 'c', type: 'library', scenes: [{ name: 's', actions: [{ library_run: {} }] }] }, 0, 0), /动作 1 是 library_run，但没有 command/);
    expectConfigError(() => buildJointChannelConfig(base, { name: 'c', type: 'embedded', embedded: { mode: 'log', logs: ['a.log'] }, scenes: [{ name: 's', actions: [{ frame: 'x' }] }] }, 0, 0), /动作 1 是 frame，但 embedded\.mode=log/);
    expectConfigError(() => buildJointChannelConfig(base, { name: 'c', type: 'embedded', embedded: { mode: 'simulation', port: 1 }, scenes: [{ name: 's', actions: [{ hil_power: {} }] }] }, 0, 0), /动作 1 是 hil_power，仅 embedded\.mode=hil 支持/);
    const built = buildJointChannelConfig(base, { name: 'web', type: 'web', scenes }, 0, 0);
    assert.equal(built.type, 'web');
    assert.equal(built.baseUrl, 'http://127.0.0.1:1');
    assert.deepEqual(built.config.consensus, { enabled: false, onConflict: 'needs_review', groups: [] });
    assert.deepEqual(built.config.spec, { enabled: false, dir: '.eyeguard/specs', keyEnv: 'EYEGUARD_SPEC_KEY' });
    assert.deepEqual(built.config.reviewExceptions, {
      enabled: false,
      autoClose: true,
      path: '.eyeguard/review-exceptions.json',
      keyEnv: 'EYEGUARD_REVIEW_EXCEPTION_KEY',
    });
    const builtApi = buildJointChannelConfig(base, { name: 'api', type: 'api', base_url: 'http://127.0.0.1:1', scenes }, 0, 1);
    assert.equal(builtApi.baseUrl, 'http://127.0.0.1:1');
    assert.equal(builtApi.config.api.baseUrl, 'http://127.0.0.1:1');

    expectConfigError(() => buildJointChannelConfig(cliBase, { name: 'c', type: 'api', scenes: [{ name: 's', actions: [{ request: { method: 'GET', url: '/rel' } }] }] }, 0, 0), /使用相对 URL「\/rel」/);
    assert.deepEqual(parseJoint(undefined, base), { enabled: false, scenarios: [] });
    assert.deepEqual(parseJoint(null, base), { enabled: false, scenarios: [] });
    assert.deepEqual(parseJoint({ enabled: false }, base), { enabled: false, scenarios: [] });
    assert.deepEqual(parseJoint({ enabled: false, scenarios: [] }, base), { enabled: false, scenarios: [] });
    expectConfigError(() => parseJoint(1, base), /^joint 必须是对象$/);
    expectConfigError(() => parseJoint({ enabled: 1 }, base), /^joint\.enabled 必须是 true 或 false$/);
    expectConfigError(() => parseJoint({ enabled: true }, base), /^joint\.enabled=true 时顶层 scenes 必须为空/);
  });
});

test('W-005 config 第 6 批：安全配置补充边界、允许列表与发布预设分支', () => {
  const digest = `demo:1@sha256:${'a'.repeat(64)}`;
  assert.ok(GITLEAKS_TRUSTED_CONFIG.includes('eyeguard-aws-access-key-id'));
  assert.ok(GITLEAKS_TRUSTED_CONFIG.includes('(AKIA|ASIA)'));
  const trivyPreset = RELEASE_EXTERNAL_SCANNER_PRESETS.find((item) => item.name === 'trivy')!;
  const gitleaksPreset = RELEASE_EXTERNAL_SCANNER_PRESETS.find((item) => item.name === 'gitleaks')!;
  assert.equal((trivyPreset as any).env.TRIVY_DB_REPOSITORY, 'ghcr.io/aquasecurity/trivy-db');
  assert.equal((trivyPreset as any).env.TRIVY_JAVA_DB_REPOSITORY, 'ghcr.io/aquasecurity/trivy-java-db');
  assert.equal((gitleaksPreset as any).env.GITLEAKS_CONFIG_TOML, GITLEAKS_TRUSTED_CONFIG);
  expectConfigError(() => assertDigestPinnedImage(`${digest}x`, 'img'), /^img 必须固定到 sha256 digest/);
  expectConfigError(() => assertDigestPinnedImage(`${digest}:tag`, 'img'), /^img 必须固定到 sha256 digest/);
  expectConfigError(() => parseRiskBudget({ max_deterministic_failures: 'x' }), /^gate\.risk_budget\.max_deterministic_failures 必须是数字$/);
  for (const severity of ['critical', 'high', 'medium', 'low', 'info'] as const) {
    assert.deepEqual(parseSecuritySeverities([severity], 'sev'), [severity]);
  }
  expectConfigError(() => parseSecuritySandbox({ mode: 1 }), /^security\.sandbox\.mode 必须是非空字符串$/);
  expectConfigError(() => parseSecuritySandbox({ network: 1 }), /^security\.sandbox\.network 必须是非空字符串$/);
  expectConfigError(() => parseSecurityObjects([{ path: '/o', owner_identity: 'a', other_identity: 'b', owner_id: '1', other_id: '2' }]), /^security\.dast\.objects\[0\]\.name 必须是非空字符串$/);
  for (const method of ['GET', 'POST', 'PUT', 'PATCH']) {
    assert.equal(parseSecurityFuzz({ method }).method, method);
  }
  const license = parseSecurityLicensePolicy(undefined);
  assert.deepEqual(license.allowed, ['MIT', 'ISC', 'Apache-2.0', 'BSD-2-Clause', 'BSD-3-Clause', 'MPL-2.0', 'CC0-1.0', 'Unlicense']);
  assert.deepEqual(license.review, ['AGPL-3.0-only', 'AGPL-3.0-or-later', 'GPL-2.0-only', 'GPL-3.0-only', 'SSPL-1.0', 'BUSL-1.1', 'Commons-Clause']);
  expectConfigError(() => parseExternalScanner({ name: 1, command: ['x'] }, 'ext'), /^ext\.name 必须是非空字符串$/);
  for (const reserved of ['con', 'prn', 'aux', 'nul', 'com1', 'lpt9', 'con.txt', 'lpt1.log']) {
    expectConfigError(() => parseExternalScanner({ name: reserved, command: ['x'] }, 'ext'), /^ext\.name 必须是 1~64 位/);
  }
  expectConfigError(() => parseExternalScanner({ name: 'ok', command: ['x'], format: 1 }, 'ext'), /^ext\.format 必须是非空字符串$/);
  expectConfigError(() => parseExternalScanner({ name: 'ok', command: ['x'], network: 1 }, 'ext'), /^ext\.network 必须是非空字符串$/);
  expectConfigError(() => parseExternalScanner({ name: 'ok', command: ['x'], report_path: 1 }, 'ext'), /^ext\.report_path 必须是非空字符串$/);
  expectConfigError(() => parseExternalScanner({ name: 'ok', command: ['x'], env: { 'A-B': 'x' } }, 'ext'), /^ext\.env 包含非法环境变量名：A-B$/);
  for (const reportPath of ['/output/a<b', '/output/a>b', '/output/a:b', '/output/a"b', '/output/a|b', '/output/a?b', '/output/a*b', '/output/a\u0001b', '/output/a./b']) {
    expectConfigError(() => parseExternalScanner({ name: 'ok', command: ['x'], report_path: reportPath }, 'ext'), /^ext\.report_path 必须是 \/output 下的规范绝对路径$/);
  }
  expectConfigError(() => parseSecurityDependencyDatabase({ mode: 1 }), /^security\.dependency_database\.mode 必须是非空字符串$/);
  expectConfigError(() => parseSecurityDependencyDatabase({ endpoint: 1 }), /^security\.dependency_database\.endpoint 必须是非空字符串$/);
  for (const endpoint of ['http://127.0.0.1:1', 'http://localhost:1', 'http://[::1]:1']) {
    assert.equal(parseSecurityDependencyDatabase({ endpoint }).mode, 'builtin');
  }
  assert.equal(parseSecurity(null, 'standard').enabled, false);
  const stdExplicit = parseSecurity({ enabled: false, mode: 'audit', fail_closed: false, redact_evidence: false }, 'standard');
  assert.equal(stdExplicit.failClosed, false);
  assert.equal(stdExplicit.redactEvidence, false);
  expectConfigError(() => parseSecurity({ enabled: 1 }, 'standard'), /^security\.enabled 必须是 true 或 false$/);
  expectConfigError(() => parseSecurity({ fail_closed: 1 }, 'standard'), /^security\.fail_closed 必须是 true 或 false$/);
  expectConfigError(() => parseSecurity({ redact_evidence: 1 }, 'standard'), /^security\.redact_evidence 必须是 true 或 false$/);
  expectConfigError(() => parseSecurity({ required_scanners: 1 }, 'standard'), /^security\.required_scanners 必须是字符串数组$/);
  for (const id of ['secrets', 'sast', 'dependencies', 'sbom', 'licenses', 'container', 'iac', 'dast', 'fuzz', 'external']) {
    assert.deepEqual(parseSecurity({ required_scanners: [id] }, 'standard').requiredScanners, [id]);
  }
  expectConfigError(() => parseSecurity({ block_severities: 1 }, 'standard'), /^security\.block_severities 必须是字符串数组$/);
  expectConfigError(() => parseSecurity({ review_severities: 1 }, 'standard'), /^security\.review_severities 必须是字符串数组$/);
  expectConfigError(() => parseSecurity({ exceptions_path: 1 }, 'standard'), /^security\.exceptions_path 必须是非空字符串$/);
  expectConfigError(() => parseSecurity({ external_scanners: [1] }, 'standard'), /^security\.external_scanners\[0\] 必须是对象$/);
  const releaseInput = parseSecurity({ external_scanners: [], block_severities: ['low'], redact_evidence: false }, 'release');
  assert.equal(releaseInput.externalScanners.length, RELEASE_EXTERNAL_SCANNER_PRESETS.length);
  assert.equal(releaseInput.redactEvidence, true);
  assert.ok(releaseInput.blockSeverities.includes('low'));
  assert.ok(releaseInput.blockSeverities.includes('critical'));
  assert.ok(releaseInput.blockSeverities.includes('high'));
  expectConfigError(
    () => parseSecurity({ external_scanners: [{ ...RELEASE_EXTERNAL_SCANNER_PRESETS[0], name: 'OSV', image: RELEASE_EXTERNAL_SCANNER_PRESETS[0].image }] }, 'release'),
    /^security\.external_scanners 名称重复：osv$/,
  );
  for (const [field, value] of [
    ['format', 'text'],
    ['network', 'host'],
    ['image', digest],
    ['command', ['scan']],
    ['report_path', '/output/other.json'],
  ] as Array<[string, unknown]>) {
    const mutated = { ...RELEASE_EXTERNAL_SCANNER_PRESETS[0], [field]: value } as Record<string, unknown>;
    expectConfigError(
      () => parseSecurity({ external_scanners: [mutated] }, 'release'),
      /^发布预设要求外部扫描器 osv 使用内置镜像/,
    );
  }
  expectConfigError(
    () => parseSecurity({
      external_scanners: [{
        ...trivyPreset,
        env: { ...(trivyPreset as any).env, TRIVY_DB_REPOSITORY: 'changed' },
      }],
    }, 'release'),
    /^发布预设要求外部扫描器 trivy 使用内置镜像/,
  );
  expectConfigError(
    () => parseSecurity({ sandbox: { mode: 'host' }, external_scanners: [{ name: 'a', command: ['x'], image: digest, report_path: '/output/a.json' }, { name: 'b', command: ['x'], image: digest }] }, 'standard'),
    /^security\.external_scanners\.report_path 只能用于 docker\/podman 沙箱$/,
  );
  expectConfigError(
    () => parseSecurity({ sandbox: { cpus: 65 } }, 'standard'),
    /^security\.sandbox\.cpus 必须大于 0 且不超过 64$/,
  );
  assert.equal(parseSecurity({ sandbox: { cpus: 64 } }, 'standard').sandbox.cpus, 64);
  for (const user of ['0', '65534:0', '65534:65534:1', '01']) {
    expectConfigError(() => parseSecurity({ sandbox: { user } }, 'release'), /^发布预设要求 security\.sandbox\.user 使用非 root 的数字 UID 或 UID:GID$/);
  }
  assert.equal(parseSecurity({ sandbox: { user: '65534' } }, 'release').sandbox.user, '65534');
  expectConfigError(
    () => parseSecurity({ dast: { upload: { enabled: true, path: 'rel' } } }, 'standard'),
    /^security\.dast 的受保护路径、对象、模糊测试和上传路径必须是同源绝对路径$/,
  );
  expectConfigError(
    () => parseSecurity({ dast: { ssrf_callback_url: 'http://user:pass@example.test' } }, 'standard'),
    /^security\.dast\.ssrf_callback_url 只允许无内嵌凭据的 http\/https URL$/,
  );
});

test('W-005 config 第 7 批：动作剩余分支、模板/变形关系与请求解析', () => {
  assert.deepEqual(parseRequestAction('GET /a\nx', 'req'), { kind: 'request', method: 'GET', url: 'GET /a\nx' });
  assert.deepEqual(parseRequestAction('1 GET /a', 'req'), { kind: 'request', method: 'GET', url: '1 GET /a' });
  expectConfigError(() => parseLibraryRunAction({ command: 1 }, 'lib'), /^lib\.command 必须是非空字符串$/);
  expectConfigError(() => parseAction({ exec: { command: 1 } }, 0), /^scenes\.actions\[0\]\.exec\.command 必须是非空字符串$/);
  expectConfigError(() => parseAction({ library_run: { command: 1 } }, 0), /^scenes\.actions\[0\]\.library_run\.command 必须是非空字符串$/);
  expectConfigError(() => parseAction({ load: { path: 1 } }, 0), /^scenes\.actions\[0\]\.load\.path 必须是非空字符串$/);
  expectConfigError(() => parseAction({ hil_power: { name: 1 } }, 0), /^scenes\.actions\[0\]\.hil_power\.name 必须是非空字符串$/);
  expectConfigError(() => parseAction({ frame: { name: 1, send: 'x' } }, 0), /^scenes\.actions\[0\]\.frame\.name 必须是非空字符串$/);
  expectConfigError(() => parseAction({ frames: [] }, 0), /^scenes\.actions\[0\]\.frames 必须是对象$/);
  expectConfigError(() => parseAction({ timeline: [] }, 0), /^scenes\.actions\[0\]\.timeline 必须是对象$/);
  expectConfigError(() => parseAction({ timeline: 1 }, 0), /^scenes\.actions\[0\]\.timeline 必须是 200~120000 之间的整数$/);
  expectConfigError(() => parseAction({ probe: 1 }, 0), /^scenes\.actions\[0\]\.probe 必须是对象$/);
  expectConfigError(() => parseAction({ probe: { name: 1 } }, 0), /^scenes\.actions\[0\]\.probe\.name 必须是非空字符串$/);
  expectConfigError(() => parseAction({ probe_series: [] }, 0), /^scenes\.actions\[0\]\.probe_series 必须是对象$/);
  expectConfigError(() => parseAction({ probe_series: { duration_ms: 'x' } }, 0), /^scenes\.actions\[0\]\.probe_series\.duration_ms 必须是数字$/);
  const watchEntry = { path: 'a.b', max_delta: 1 };
  assert.equal(parseAction({ probe_series: { watch: Array.from({ length: 16 }, () => watchEntry) } }, 0).kind, 'probe_series');
  expectConfigError(() => parseAction({ probe_series: { watch: Array.from({ length: 17 }, () => watchEntry) } }, 0), /^scenes\.actions\[0\]\.probe_series\.watch 必须是 1~16 项的数组$/);
  expectConfigError(() => parseAction({ probe_series: { watch: [{ path: 1, max_delta: 1 }] } }, 0), /^scenes\.actions\[0\]\.probe_series\.watch\[0\]\.path 必须是非空字符串$/);
  expectConfigError(() => parseAction({ probe_series: { watch: [{ path: 'a', max_delta: 'x' }] } }, 0), /^scenes\.actions\[0\]\.probe_series\.watch\[0\]\.max_delta 必须是数字$/);
  expectConfigError(() => parseAction({ probe_series: { watch: [{ path: 'a', max_delta: 0 }] } }, 0), /^scenes\.actions\[0\]\.probe_series\.watch\[0\]\.max_delta 必须是正数$/);
  expectConfigError(() => parseAction({ replay_consistency: [] }, 0), /^scenes\.actions\[0\]\.replay_consistency 必须是对象$/);
  expectConfigError(() => parseAction({ replay_consistency: { block_tolerance: 'x' } }, 0), /^scenes\.actions\[0\]\.replay_consistency\.block_tolerance 必须是数字$/);
  expectConfigError(() => parseAction({ replay_consistency: { mismatch_ratio: 'x' } }, 0), /^scenes\.actions\[0\]\.replay_consistency\.mismatch_ratio 必须是数字$/);
  expectConfigError(() => parseAction({ replay_consistency: { runs: 1 } }, 0), /^scenes\.actions\[0\]\.replay_consistency\.runs 必须是 2~4 之间的整数$/);
  expectConfigError(() => parseAction({ replay_consistency: { frames: 1 } }, 0), /^scenes\.actions\[0\]\.replay_consistency\.frames 必须是 2~600 之间的整数$/);
  expectConfigError(() => parseAction({ replay_consistency: { fps: 1 } }, 0), /^scenes\.actions\[0\]\.replay_consistency\.fps 必须是 24~240 之间的整数$/);
  expectConfigError(() => parseAction({ replay_consistency: { seed: -1 } }, 0), /^scenes\.actions\[0\]\.replay_consistency\.seed 必须是 0~2147483647 之间的整数$/);
  expectConfigError(() => parseAction({ scripted_check: [] }, 0), /^scenes\.actions\[0\]\.scripted_check 必须是对象$/);
  expectConfigError(() => parseAction({ scripted_check: { frames: 'x' } }, 0), /^scenes\.actions\[0\]\.scripted_check\.frames 必须是数字$/);
  expectConfigError(() => parseAction({ scripted_check: { fps: 'x' } }, 0), /^scenes\.actions\[0\]\.scripted_check\.fps 必须是数字$/);
  expectConfigError(() => parseAction({ scripted_check: { expectations: [] } }, 0), /^scenes\.actions\[0\]\.scripted_check\.expectations 必须是 1~16 项的数组$/);
  expectConfigError(() => parseAction({ scripted_check: { expectations: Array.from({ length: 17 }, () => ({ kind: 'probe', at: 1, path: 'a', equals: 1 })) } }, 0), /^scenes\.actions\[0\]\.scripted_check\.expectations 必须是 1~16 项的数组$/);
  expectConfigError(() => parseAction({ scripted_check: { expectations: [{ kind: 'bad' }] } }, 0), /^scenes\.actions\[0\]\.scripted_check\.expectations\[0\]\.kind 仅支持 block_change 或 probe$/);
  expectConfigError(() => parseAction({ scripted_check: { expectations: [{ kind: 'block_change', col: -1, row: 0, from: 2, to: 2, delta: 1 }] } }, 0), /^scenes\.actions\[0\]\.scripted_check\.expectations\[0\]\.col 必须是 0~63 之间的整数$/);
  expectConfigError(() => parseAction({ scripted_check: { expectations: [{ kind: 'block_change', col: 0, row: 0, from: 2, to: 2, delta: 0 }] } }, 0), /delta 必须是非零数字/);
  expectConfigError(() => parseAction({ scripted_check: { expectations: [{ kind: 'probe', at: 1, path: '1bad', equals: 1 }] } }, 0), /path 必须是点分字段路径/);
  expectConfigError(() => parseAction({ scripted_check: { expectations: [{ kind: 'probe', at: 1, path: 'a', equals: 1, tolerance: -1 }] } }, 0), /tolerance 必须是非负数字/);
  expectConfigError(() => parseAction({ traverse: 0 }, 0), /^scenes\.actions\[0\]\.traverse 必须是 1~500 之间的整数$/);
  expectConfigError(() => parseAction({ traverse: '' }, 0), /^scenes\.actions\[0\]\.traverse 必须是非空字符串$/);
  expectConfigError(() => parseAction({ traverse: [] }, 0), /^scenes\.actions\[0\]\.traverse 必须是对象$/);
  expectConfigError(() => parseAction({ traverse: { mode: 1 } }, 0), /^scenes\.actions\[0\]\.traverse\.mode 必须是非空字符串$/);
  expectConfigError(() => parseAction({ traverse: { mode: 'bad' } }, 0), /^scenes\.actions\[0\]\.traverse\.mode 只支持/);
  expectConfigError(() => parseAction({ traverse: { mode: 'path' } }, 0), /\.traverse\.mode=path 时必须指定 path$/);
  expectConfigError(() => parseAction({ traverse: { mode: 'vlm', path: 'p' } }, 0), /vlm 不接受 path/);
  expectConfigError(() => parseAction({ traverse: { steps: 1, screenshots: 1 } }, 0), /^scenes\.actions\[0\]\.traverse\.screenshots 必须是 true 或 false$/);

  assert.deepEqual(parseTemplate({ kind: 'sum_conservation', array_path: 'a', field_path: 'f', total_path: 't' }, 0), {
    kind: 'sum_conservation', array_path: 'a', field_path: 'f', total_path: 't',
  });
  assert.throws(() => parseTemplate({ kind: 'sum_conservation', array_path: 'a', field_path: 'f' }, 0), /必须且只能提供 total_path 或 expected 之一/);
  assert.throws(() => parseTemplate({ kind: 'sum_conservation', array_path: 'a', field_path: 'f', total_path: 't', expected: 1 }, 0), /必须且只能提供 total_path 或 expected 之一/);
  assert.throws(() => parseTemplate({ kind: 'sum_conservation', array_path: 'a', field_path: 'f', expected: 'x' }, 0), /expected 必须是数字/);
  assert.throws(() => parseTemplate({ kind: 'sum_conservation', array_path: 'a', field_path: 'f', expected: 1, tolerance: -1 }, 0), /tolerance 不能为负数/);
  assert.deepEqual(parseTemplate({ kind: 'idempotent', method: 'post', url: '/x' }, 0), { kind: 'idempotent', method: 'POST', url: '/x' });
  assert.throws(() => parseTemplate({ kind: 'state_machine', state_path: 's' }, 0), /transitions 必须是非空数组/);
  assert.throws(() => parseTemplate({ kind: 'state_machine', state_path: 's', transitions: [[]] }, 0), /必须是 \[from, to\]/);
  assert.throws(() => parseTemplate({ kind: 'state_machine', state_path: 's', transitions: [['a', 'b']], terminal: [] }, 0), /terminal 必须是非空数组/);
  assert.throws(() => parseTemplate({ kind: 'state_machine', state_path: 's', transitions: [['a', 'b']], terminal: ['c'] }, 0), /terminal 包含未声明的状态：c/);
  assert.equal(parseTemplate({ kind: 'state_machine', state_path: 's', transitions: [['a', 'b']], terminal: ['a'] }, 0).kind, 'state_machine');
  assert.equal(parseTemplate({ kind: 'state_machine', state_path: 's', transitions: [['a', 'b']], terminal: ['b'] }, 0).kind, 'state_machine');
  assert.equal(parseTemplate({ kind: 'state_machine', state_path: 's', transitions: [['a', 'b']], initial: 'i', terminal: ['i'] }, 0).kind, 'state_machine');
  assert.throws(() => parseTemplate({ kind: 'metamorphic', relations: [] }, 0), /relations 必须是非空数组/);
  assert.throws(() => parseTemplate({ kind: 'metamorphic', relations: Array.from({ length: 11 }, () => ({})) }, 0), /relations 最多 10 条变形关系/);
  assert.throws(() => parseTemplate({ kind: 'unknown' }, 0), /kind 不支持：unknown/);
  assert.deepEqual(parseMetamorphicSpec({ url: '/x', body: 'b' }, 'spec'), { url: '/x', body: 'b' });
  assert.deepEqual(parseMetamorphicSpec({ url: '/x', headers: { A: '1' }, json: { a: 1 }, method: 'post', name: 'n' }, 'spec'), {
    name: 'n', method: 'POST', url: '/x', headers: { A: '1' }, json: { a: 1 },
  });
  assert.throws(() => parseMetamorphicSpec({ url: '/x', body: 1 }, 'spec'), /spec\.body 必须是字符串/);
  assert.throws(() => parseMetamorphicSpec({ url: '/x', body: 'b', json: {} }, 'spec'), /spec 不能同时提供 json 与 body/);
  assert.throws(() => parseMetamorphicSpec({ url: 1 }, 'spec'), /spec\.url 必须是非空字符串/);
  assert.throws(() => parseMetamorphicSpec({ url: '/x', name: 1 }, 'spec'), /spec\.name 必须是非空字符串/);
  assert.throws(() => parseMetamorphicSpec({ url: '/x', method: 1 }, 'spec'), /spec\.method 必须是非空字符串/);
  assert.throws(() => parseMetamorphicSpec({ url: '/x', headers: { A: 1 } }, 'spec'), /spec\.headers\.A 必须是非空字符串/);
  assert.throws(() => parseMetamorphicRelation({ type: 'bad' }, 'rel'), /rel\.type 不支持：bad/);
  assert.throws(() => parseMetamorphicRelation({ type: 'order_independence', requests: [] }, 'rel'), /rel\.requests 必须是 2~20/);
  assert.throws(() => parseMetamorphicRelation({ type: 'order_independence', requests: [{ url: '/a' }, { url: '/b' }] }, 'rel'), /缺少 state 请求/);
  assert.deepEqual(parseMetamorphicRelation({ type: 'order_independence', requests: [{ url: '/a' }, { url: '/b' }], state: { url: '/s' } }, 'rel'), {
    type: 'order_independence', requests: [{ url: '/a' }, { url: '/b' }], state: { url: '/s' },
  });
  assert.throws(() => parseMetamorphicRelation({ type: 'round_trip' }, 'rel'), /缺少 produce 请求/);
  assert.throws(() => parseMetamorphicRelation({ type: 'round_trip', produce: { url: '/p' } }, 'rel'), /缺少 consume 请求/);
  assert.throws(() => parseMetamorphicRelation({ type: 'round_trip', produce: { url: '/p' }, consume: { url: '/c' } }, 'rel'), /consume 必须显式声明 method/);
  assert.throws(() => parseMetamorphicRelation({ type: 'round_trip', produce: { url: '/p' }, consume: { url: '/c', method: 'POST', body: 'x' } }, 'rel'), /consume 不能自带 json 或 body/);
  assert.deepEqual(parseMetamorphicRelation({ type: 'round_trip', produce: { url: '/p' }, consume: { url: '/c', method: 'POST' } }, 'rel'), {
    type: 'round_trip', produce: { url: '/p' }, consume: { url: '/c', method: 'POST' },
  });
  assert.throws(() => parseMetamorphicRelation({ type: 'scale_invariance', requests: [] }, 'rel'), /requests 必须是 1~20/);
  assert.throws(() => parseMetamorphicRelation({ type: 'scale_invariance', requests: [{ url: '/a' }], scales: [1] }, 'rel'), /scales 必须是恰好两个规模值的数组/);
  assert.throws(() => parseMetamorphicRelation({ type: 'scale_invariance', requests: [{ url: '/a' }], scales: [0, 2] }, 'rel'), /scales\[0\] 必须是 1~1000 的整数/);
  assert.throws(() => parseMetamorphicRelation({ type: 'scale_invariance', requests: [{ url: '/a' }], scales: [1, 1] }, 'rel'), /scales 两个规模值必须不同/);
  assert.throws(() => parseMetamorphicRelation({ type: 'scale_invariance', requests: [{ url: '/a' }], scales: [1, 2] }, 'rel'), /缺少 state 请求/);
  assert.deepEqual(parseMetamorphicRelation({ type: 'scale_invariance', requests: [{ url: '/a' }], scales: [1, 2], state: { url: '/s' } }, 'rel'), {
    type: 'scale_invariance', requests: [{ url: '/a' }], scales: [1, 2], state: { url: '/s' },
  });
});

test('W-005 config 第 8 批：剩余边界、模板标签、联合规则与发布门禁', async () => {
  const trivyPreset = RELEASE_EXTERNAL_SCANNER_PRESETS.find((item) => item.name === 'trivy')!;
  assert.equal(parsePerfLoadAction({ message: 'a'.repeat(65536) }, 'load').kind, 'load');
  expectConfigError(() => parseHilPowerAction({ frame: {} }, 'hp'), /^hp\.frame\.send 必须是非空字符串$/);
  expectConfigError(() => parseHilFirmwareAction({ action: 'flash', version: '1', frame: {} }, 'hf'), /^hf\.frame\.send 必须是非空字符串$/);
  assert.equal((parseAction({ fill: { selector: '#a', value: null } }, 0) as { value: string }).value, '');
  assert.equal((parseAction({ fill: { selector: '#a', value: 0 } }, 0) as { value: string }).value, '0');
  assert.equal((parseAction({ fill: { selector: '#a', value: false } }, 0) as { value: string }).value, 'false');
  expectConfigError(() => parseAction({ scroll: [] }, 0), /^scenes\.actions\[0\]\.scroll 必须是对象$/);
  for (const mode of ['raf', 'step', 'screencast']) {
    assert.equal((parseAction({ timeline: { mode } }, 0) as { mode: string }).mode, mode);
  }
  assert.deepEqual(parseAction({ probe: undefined }, 0), { kind: 'probe' });
  assert.equal(parseAction({ probe_series: { duration_ms: 200, interval_ms: 100, watch: [{ path: 'a', max_delta: 1 }] } }, 0).kind, 'probe_series');
  expectConfigError(() => parseAction({ probe_series: { watch: [{ path: 'a.b-', max_delta: 1 }] } }, 0), /\.path 必须是点分字段路径/);
  assert.equal(parseAction({ scripted_check: { expectations: Array.from({ length: 16 }, () => ({ kind: 'probe', at: 1, path: 'a', equals: 1 })) } }, 0).kind, 'scripted_check');
  expectConfigError(() => parseAction({ scripted_check: { expectations: [{}] } }, 0), /^scenes\.actions\[0\]\.scripted_check\.expectations\[0\]\.kind 必须是非空字符串$/);
  assert.equal(parseAction({ scripted_check: { expectations: [{ kind: 'block_change', col: 0, row: 0, from: 2, to: 2, delta: 255 }] } }, 0).kind, 'scripted_check');
  assert.equal(parseAction({ scripted_check: { expectations: [{ kind: 'block_change', col: 0, row: 0, from: 2, to: 2, delta: -255 }] } }, 0).kind, 'scripted_check');
  expectConfigError(() => parseAction({ scripted_check: { expectations: [{ kind: 'block_change', col: 0, row: -1, from: 2, to: 2, delta: 1 }] } }, 0), /expectations\[0\]\.row 必须是 0~63 之间的整数$/);
  expectConfigError(() => parseAction({ scripted_check: { expectations: [{ kind: 'block_change', col: 0, row: 0, from: 1, to: 2, delta: 1 }] } }, 0), /expectations\[0\]\.from 必须是 2~180 之间的整数$/);
  expectConfigError(() => parseAction({ scripted_check: { expectations: [{ kind: 'block_change', col: 0, row: 0, from: 2, to: 1, delta: 1 }] } }, 0), /expectations\[0\]\.to 必须是 2~180 之间的整数$/);
  expectConfigError(() => parseAction({ scripted_check: { expectations: [{ kind: 'block_change', col: 0, row: 0, from: 2, to: 2, delta: 'x' }] } }, 0), /expectations\[0\]\.delta 必须是数字/);
  expectConfigError(() => parseAction({ scripted_check: { expectations: [{ kind: 'probe', at: 'x', path: 'a', equals: 1 }] } }, 0), /expectations\[0\]\.at 必须是数字/);
  expectConfigError(() => parseAction({ scripted_check: { expectations: [{ kind: 'probe', at: 1, path: 1, equals: 1 }] } }, 0), /expectations\[0\]\.path 必须是非空字符串/);
  expectConfigError(() => parseAction({ scripted_check: { expectations: [{ kind: 'probe', at: 1, path: 'a.b-', equals: 1 }] } }, 0), /path 必须是点分字段路径/);
  expectConfigError(() => parseAction({ scripted_check: { expectations: [{ kind: 'probe', at: 1, path: 'a', equals: 'x' }] } }, 0), /expectations\[0\]\.equals 必须是数字/);
  expectConfigError(() => parseAction({ scripted_check: { expectations: [{ kind: 'probe', at: 1, path: 'a', equals: 1, tolerance: 'x' }] } }, 0), /expectations\[0\]\.tolerance 必须是数字/);
  expectConfigError(() => parseAction({ traverse: { mode: 'path', path: 1 } }, 0), /^scenes\.actions\[0\]\.traverse\.path 必须是非空字符串$/);
  expectConfigError(() => parseTemplate({ kind: 'contract', spec: 's', request: 1 }, 0), /^scenes\.templates\[0\]\.request 必须是非空字符串$/);
  expectConfigError(() => parseTemplate({ kind: 'grpc_contract', proto: 'p', service: 's', method: 'm', url: 1 }, 0), /^scenes\.templates\[0\]\.url 必须是非空字符串$/);
  expectConfigError(() => parseTemplate({ kind: 'grpc_contract', proto: 'p', service: 's', method: 'm', url: 'http://x', request: null }, 0), /request 必须是 JSON 对象/);
  expectConfigError(() => parseTemplate({ kind: 'grpc_contract', proto: 'p', service: 's', method: 'm', url: 'http://x', request: 's' }, 0), /request 必须是 JSON 对象/);
  expectConfigError(() => parseTemplate({ kind: 'grpc_contract', proto: 'p', service: 's', method: 'm', url: 'http://x', headers: 1 }, 0), /^scenes\.templates\[0\]\.headers 必须是对象$/);
  for (const header of ['content-type', 'te', 'grpc-timeout', 'user-agent']) {
    expectConfigError(() => parseTemplate({ kind: 'grpc_contract', proto: 'p', service: 's', method: 'm', url: 'http://x', headers: { [header]: '1' } }, 0), /^scenes\.templates\[0\]\.headers 不能覆盖 gRPC 强制头/);
  }
  expectConfigError(() => parseTemplate({ kind: 'sum_conservation', array_path: 'a', total_path: 't' }, 0), /^scenes\.templates\[0\]\.field_path 必须是非空字符串$/);
  expectConfigError(() => parseTemplate({ kind: 'sum_conservation', array_path: 'a', field_path: 'f', total_path: 1 }, 0), /^scenes\.templates\[0\]\.total_path 必须是非空字符串$/);
  expectConfigError(() => parseTemplate({ kind: 'sum_conservation', array_path: 'a', field_path: 'f', expected: 'x' }, 0), /^scenes\.templates\[0\]\.expected 必须是数字$/);
  expectConfigError(() => parseTemplate({ kind: 'sum_conservation', array_path: 'a', field_path: 'f', expected: 1, tolerance: 'x' }, 0), /^scenes\.templates\[0\]\.tolerance 必须是数字$/);
  expectConfigError(() => parseTemplate({ kind: 'idempotent', url: 1 }, 0), /^scenes\.templates\[0\]\.url 必须是非空字符串$/);
  assert.equal(parseTemplate({ kind: 'state_machine', state_path: 's', transitions: [['a', 'b']], source: 'body' }, 0).kind, 'state_machine');
  assert.equal(parseTemplate({ kind: 'state_machine', state_path: 's', transitions: [['a', 'b']], source: 'stdout' }, 0).kind, 'state_machine');
  expectConfigError(() => parseTemplate({ kind: 'state_machine', state_path: 's', transitions: [['a', 'b']], initial: 1 }, 0), /^scenes\.templates\[0\]\.initial 必须是非空字符串$/);
  expectConfigError(() => parseTemplate({ kind: 'state_machine', state_path: 's', transitions: [['a', 'b']], terminal: [1] }, 0), /^scenes\.templates\[0\]\.terminal\[0\] 必须是非空字符串$/);
  const rels = Array.from({ length: 10 }, () => ({ type: 'order_independence', requests: [{ url: '/a' }, { url: '/b' }], state: { url: '/s' } }));
  assert.equal(parseTemplate({ kind: 'metamorphic', relations: rels }, 0).kind, 'metamorphic');
  expectConfigError(() => parseTemplate({ kind: 'metamorphic', relations: [{}] }, 0), /relations\[0\]\.type 必须是非空字符串/);
  expectConfigError(() => parseMetamorphicRelation({ type: 1 }, 'rel'), /^rel\.type 必须是非空字符串$/);
  expectConfigError(() => parseMetamorphicRelation({ type: 'order_independence', description: 1, requests: [] }, 'rel'), /^rel\.description 必须是非空字符串$/);
  expectConfigError(() => parseMetamorphicRelation({ type: 'order_independence', state_path: 1, requests: [] }, 'rel'), /^rel\.state_path 必须是非空字符串$/);
  expectConfigError(() => parseMetamorphicRelation({ type: 'order_independence', reset: {}, requests: [] }, 'rel'), /^rel\.reset\.url 必须是非空字符串$/);
  const many = Array.from({ length: 20 }, () => ({ url: '/a' }));
  expectConfigError(() => parseMetamorphicRelation({ type: 'order_independence', requests: Array.from({ length: 21 }, () => ({ url: '/a' })), state: { url: '/s' } }, 'rel'), /requests 必须是 2~20/);
  expectConfigError(() => parseMetamorphicRelation({ type: 'order_independence', requests: [{ url: '/a' }] , state: { url: '/s' } }, 'rel'), /requests 必须是 2~20/);
  expectConfigError(() => parseMetamorphicRelation({ type: 'order_independence', requests: [{ url: '/a' }, { url: '/b' }], state: 1 }, 'rel'), /^rel\.state 必须是对象$/);
  expectConfigError(() => parseMetamorphicRelation({ type: 'scale_invariance', requests: Array.from({ length: 21 }, () => ({ url: '/a' })), scales: [1, 2], state: { url: '/s' } }, 'rel'), /requests 必须是 1~20/);
  expectConfigError(() => parseMetamorphicRelation({ type: 'scale_invariance', requests: many, scales: [1.5, 2], state: { url: '/s' } }, 'rel'), /scales\[0\] 必须是 1~1000 的整数/);

  // 安全配置补充：显式反向值、路径与预设标签。
  assert.equal(parseSecurity({ enabled: true, fail_closed: false, redact_evidence: false }, 'standard').enabled, true);
  const relExplicit = parseSecurity({ enabled: false, mode: 'audit', fail_closed: false, redact_evidence: false, required_scanners: ['secrets'], external_scanners: [] }, 'release');
  assert.equal(relExplicit.enabled, true);
  assert.equal(relExplicit.mode, 'enforce');
  assert.equal(relExplicit.failClosed, true);
  assert.equal(relExplicit.redactEvidence, true);
  assert.deepEqual(relExplicit.requiredScanners, RELEASE_REQUIRED_SCANNERS);
  assert.equal(relExplicit.externalScanners.length, RELEASE_EXTERNAL_SCANNER_PRESETS.length);
  for (const name of ['xcon']) {
    assert.equal(parseExternalScanner({ name, command: ['x'] }, 'ext').name, name);
  }
  for (const name of ['com9', 'lpt9']) {
    expectConfigError(() => parseExternalScanner({ name, command: ['x'] }, 'ext'), /^ext\.name 必须是 1~64 位/);
  }
  for (const name of ['com0', 'lpt0']) {
    assert.equal(parseExternalScanner({ name, command: ['x'] }, 'ext').name, name);
  }
  for (const reportPath of ['/output', '/output/com9', '/output/lpt9']) {
    expectConfigError(() => parseExternalScanner({ name: 'ok', command: ['x'], report_path: reportPath }, 'ext'), /^ext\.report_path 必须是 \/output 下的规范绝对路径$/);
  }
  for (const reportPath of ['/output/a/b.json', '/output/com0', '/output/lpt0']) {
    assert.equal(parseExternalScanner({ name: 'ok', command: ['x'], report_path: reportPath }, 'ext').reportPath, reportPath);
  }
  expectConfigError(
    () => parseSecurity({ external_scanners: [{ ...trivyPreset, env: { ...(trivyPreset as any).env, EXTRA: 'x' } }] }, 'release'),
    /^发布预设要求外部扫描器 trivy 使用内置镜像/,
  );
  expectConfigError(
    () => parseSecurity({ external_scanners: [{ name: 'custom', command: ['x'], image: 'demo:1', enabled: true, required: true }] }, 'release'),
    /^security\.external_scanners\.custom\.image 必须固定到 sha256 digest/,
  );
  expectConfigError(() => parseSecurity({ sandbox: { image: 'demo:1' } }, 'release'), /^security\.sandbox\.image 必须固定到 sha256 digest/);
  assert.equal(parseSecurity({ dast: { ssrf_callback_url: 'http://example.test/cb' } }, 'standard').dast.ssrfCallbackUrl, 'http://example.test/cb');
  assert.equal(parseSecurity({ dast: { ssrf_callback_url: 'https://example.test/cb' } }, 'standard').dast.ssrfCallbackUrl, 'https://example.test/cb');
  assert.equal(parseSecurityDependencyDatabase({ endpoint: 'http://127.0.0.1:1' }).mode, 'builtin');

  // 适配器与 web 剩余边界。
  assert.equal(parseEmbedded({ logs: Array.from({ length: 20 }, (_, i) => `f${i}.log`) }, false).logs.length, 20);
  expectConfigError(() => parseEmbedded({ logs: Array.from({ length: 21 }, (_, i) => `f${i}.log`) }, false), /^embedded\.logs 最多 20 项$/);

  await withConfigDir(async (file) => {
    // 默认 type=web；joint:{} 视为未启用。
    const defaultType = await loadText(file, 'project: p\nbase_url: http://127.0.0.1:1\nscenes:\n  - name: s\n    actions: []\n');
    assert.equal(defaultType.type, 'web');
    assert.equal((await loadText(file, `${WEB}joint: {}\n`)).joint?.enabled, false);
    await expectLoadError(file, `${JOINT.replace('scenes: []', 'scenes:\n  - name: top\n    actions: []')}`, /^joint\.enabled=true 时顶层 scenes 必须为空；请把场景放到 joint\.scenarios\[\]\.channels\[\]\.scenes$/);
    const desktopExplorer = await loadText(file, 'project: p\ntype: desktop\ndesktop:\n  window_title: demo\nexplorer:\n  enabled: true\n  provider: { name: x, model: m }\nscenes:\n  - name: s\n    actions:\n      - wait_ms: 1\n');
    assert.equal(desktopExplorer.explorer.enabled, true);
    assert.equal((await loadText(file, `${API}vision: null\ncritic: null\nrecord: null\n`)).type, 'api');
    assert.equal((await loadText(file, `${WEB}vision: null\ncritic: null\nrecord: null\n`)).type, 'web');
    const game2dVideo = await loadText(file, 'project: p\ntype: game2d\nbase_url: http://127.0.0.1:1\nrecord:\n  video: true\nscenes:\n  - name: s\n    actions: []\n');
    assert.equal(game2dVideo.record.video, true);
    await expectLoadError(file, `${CLI}vision:\n  enabled: true\ncritic:\n  enabled: true\n`, /^vision、critic 不支持当前适配器（type: cli）；请移除相关配置$/);
    assert.equal((await loadText(file, `${WEB}embedded:\n  mode: log\nperf: {}\ndesktop: {}\n`)).type, 'web');
    const perfHttpValid = await loadText(file, 'project: p\ntype: perf\nbase_url: http://127.0.0.1:1\nperf:\n  transport: http\nscenes:\n  - name: s\n    actions:\n      - load: { path: / }\n');
    assert.equal(perfHttpValid.perf.transport, 'http');
    const perfWsValid = await loadText(file, 'project: p\ntype: perf\nbase_url: http://127.0.0.1:1\nperf:\n  transport: websocket\nscenes:\n  - name: s\n    actions:\n      - load: { path: /, method: GET }\n');
    assert.equal(perfWsValid.perf.transport, 'websocket');
    const perfMqttValid = await loadText(file, 'project: p\ntype: perf\nbase_url: http://127.0.0.1:1\nperf:\n  transport: mqtt\n  mqtt: { topic: t, message: m }\nscenes:\n  - name: s\n    actions:\n      - load: { path: /, method: PUBLISH }\n');
    assert.equal(perfMqttValid.perf.transport, 'mqtt');
    const perfGrpcValid = await loadText(file, 'project: p\ntype: perf\nbase_url: http://127.0.0.1:1\nperf:\n  transport: grpc\n  grpc: { proto: p, service: s, method: m }\nscenes:\n  - name: s\n    actions:\n      - load: { path: /, method: POST }\n');
    assert.equal(perfGrpcValid.perf.transport, 'grpc');
    await expectLoadError(file, 'project: p\ntype: perf\nbase_url: http://127.0.0.1:1\nperf:\n  transport: http\nscenes:\n  - name: s\n    actions:\n      - wait_ms: 1\n      - load: { path: /, message: hi }\n', /动作 2 使用 message\/expect_reply/);
    assert.equal((await loadText(file, 'project: p\ntype: library\nscenes:\n  - name: s\n    actions:\n      - library_run: { command: node -e 0 }\n')).type, 'library');
    const embeddedHil = await loadText(file, 'project: p\ntype: embedded\nembedded:\n  mode: hil\n  port: 5311\n  hil: { control_url: http://127.0.0.1:7777 }\nscenes:\n  - name: s\n    actions:\n      - hil_power: {}\n');
    assert.equal(embeddedHil.type, 'embedded');
    const apiTopBase = await loadText(file, 'project: p\ntype: api\nbase_url: http://127.0.0.1:1\nscenes:\n  - name: s\n    actions:\n      - request: { name: r, url: /rel }\n');
    assert.equal(apiTopBase.type, 'api');
    const apiSectionBase = await loadText(file, `${API}  - name: s2\n    actions:\n      - request: { name: r, url: /rel }\n`);
    assert.equal(apiSectionBase.type, 'api');
    const apiUpperScheme = await loadText(file, 'project: p\ntype: api\nscenes:\n  - name: s\n    actions:\n      - request: { name: r, url: "HTTP://EXAMPLE.COM/" }\n');
    assert.equal(apiUpperScheme.type, 'api');
    await expectLoadError(file, 'project: p\ntype: api\nscenes:\n  - name: s\n    actions:\n      - request: { name: r, url: "xxhttp://a" }\n', /使用相对 URL「xxhttp:\/\/a」/);
    const relWeb = await loadText(file, `${WEB}profile: release\n`);
    assert.deepEqual(relWeb.gate.coverage.requiredScenes, ['s']);
    const relJoint = await loadText(file, `${JOINT}profile: release\n`);
    assert.deepEqual(relJoint.gate.coverage.requiredScenes.sort(), ['j-api', 'j-cli']);
    const relGame = await loadText(file, 'project: p\ntype: game3d\nprofile: release\nbase_url: http://127.0.0.1:1\nscenes:\n  - name: s\n    actions: []\n');
    assert.deepEqual(relGame.gate.coverage.requiredScenes, ['s']);

    // 联合通道补充：名称/类型/性能/模板校验。
    const base = await loadText(file, WEB);
    const scenes = [{ name: 's', actions: [] }];
    expectConfigError(() => buildJointChannelConfig(base, { name: 'a-b', type: 'web', scenes }, 0, 0), /^joint\.scenarios\[0\]\.channels\[0\]\.name 必须是合法标识符/);
    expectConfigError(() => buildJointChannelConfig(base, { name: 'c', type: 'bad', scenes }, 0, 0), /^joint\.scenarios\[0\]\.channels\[0\]\.type 只支持 web/);
    assert.equal(buildJointChannelConfig(base, { name: 'c', type: 'web', scenes, engine: { kind: 'custom' }, game: {} }, 0, 0).type, 'web');
    assert.equal(buildJointChannelConfig(base, { name: 'c', type: 'api', base_url: 'http://127.0.0.1:1', scenes, engine: { kind: 'custom' } }, 0, 0).type, 'api');
    for (const [perfCfg, action, pattern] of [
      [{ transport: 'mqtt', mqtt: { topic: 't', message: 'm' } }, { load: { path: '/', expect_reply: true } }, /在 MQTT 传输下不支持 expect_reply/],
      [{ transport: 'grpc', grpc: { proto: 'p', service: 's', method: 'm' } }, { load: { path: '/', message: 'hi' } }, /在 gRPC 传输下不支持 message\/expect_reply/],
      [{ transport: 'websocket' }, { load: { path: '/', method: 'POST' } }, /在 WebSocket 传输下只能使用 GET 握手/],
      [{ transport: 'mqtt', mqtt: { topic: 't', message: 'm' } }, { load: { path: '/', method: 'GET' } }, /在 MQTT 传输下只能使用 PUBLISH/],
      [{ transport: 'grpc', grpc: { proto: 'p', service: 's', method: 'm' } }, { load: { path: '/', method: 'GET' } }, /在 gRPC 传输下只能使用 POST/],
    ] as Array<[Record<string, unknown>, Record<string, unknown>, RegExp]>) {
      expectConfigError(
        () => buildJointChannelConfig(base, { name: 'c', type: 'perf', base_url: 'http://127.0.0.1:1', perf: perfCfg, scenes: [{ name: 's', actions: [action] }] }, 0, 2),
        new RegExp(`^joint\\.scenarios\\[0\\]\\.channels\\[2\\] 场景「s」的动作 1 `),
      );
    }
    expectConfigError(
      () => buildJointChannelConfig(base, { name: 'c', type: 'api', scenes: [], extracts: [] }, 0, 0),
      /^joint\.scenarios\[0\]\.channels\[0\]\.scenes 必须是非空数组$/,
    );
    assert.deepEqual(parseJointExtracts(Array.from({ length: 20 }, (_, i) => ({ name: `v${i}`, expr: '1' })), 'ex', false).length, 20);
    assert.deepEqual(parseJointExtracts([], 'ex', true), []);
    expectConfigError(() => parseJointExtracts([{ name: 'a-b', expr: '1' }], 'ex', false), /\.name 必须是合法标识符/);
    assert.equal(parseConsensus({ enabled: false, on_conflict: 'needs_review' }, new Set(), false).onConflict, 'needs_review');
    assert.equal(parseConsensus({ enabled: false, on_conflict: 'blocked' }, new Set(), false).onConflict, 'blocked');
    assert.equal(parseConsensus({ enabled: true, groups: [{ id: 'g', detectors: Array.from({ length: 8 }, (_, i) => ({ scene: 's', check: `c${i}` })) }] }, new Set(['s']), false).groups[0]!.detectors.length, 8);
    expectConfigError(() => parseConsensus({ enabled: true, groups: [{ id: 'g', detectors: [{ scene: 1, check: 'c' }, { scene: 's', check: 'c' }] }] }, new Set(['s']), false), /detectors\[0\]\.scene 必须是非空字符串$/);
    expectConfigError(() => parseConsensus({ enabled: true, groups: [{ id: 'g', detectors: [{ scene: 's', check: 1 }, { scene: 's', check: 'c' }] }] }, new Set(['s']), false), /detectors\[0\]\.check 必须是非空字符串$/);
    const jointBase = { ...base, scenes: [] };
    const detCheck = { type: 'deterministic', expr: '1' };
    expectConfigError(() => parseJoint({ enabled: true, scenarios: [{ name: 'sc', channels: [{ name: 'w', type: 'web', scenes }, { name: 'c', type: 'cli', scenes: [{ name: 's', actions: [] }] }], checks: [{ type: 'subjective' }] }] }, jointBase), /checks\[0\]\.type 只支持 deterministic/);
    const manyChannels = Array.from({ length: 10 }, (_, i) => ({
      name: `ch${i}`,
      type: i % 2 === 0 ? 'web' : 'api',
      scenes: [{ name: `s${i}`, actions: [] }],
    }));
    assert.equal(parseJoint({ enabled: true, scenarios: [{ name: 'many', channels: manyChannels, checks: [detCheck] }] }, jointBase).scenarios.length, 1);
    expectConfigError(() => parseJoint({ enabled: true, scenarios: [{ name: 'many', channels: [...manyChannels, { name: 'ch10', type: 'web', scenes: [{ name: 's10', actions: [] }] }], checks: [detCheck] }] }, jointBase), /channels 最多 10 个通道/);
    const webOnlyChannels = [{ name: 'w', type: 'web', scenes: [{ name: 's', actions: [] }] }, { name: 'a', type: 'api', scenes: [{ name: 'a', actions: [] }] }];
    assert.equal(parseJoint({ enabled: true, scenarios: [{ name: 'one', channels: webOnlyChannels, checks: [detCheck] }, { name: 'two', channels: [{ name: 'c2', type: 'cli', scenes: [{ name: 'c', actions: [] }] }, { name: 'a2', type: 'api', scenes: [{ name: 'a2', actions: [] }] }], checks: [detCheck] }] }, jointBase).scenarios.length, 2);
  });
});

test('W-005 config 第 9 批：最后一批边界与标签收敛', async () => {
  // 动作/模板/变形关系剩余标签与边界。
  assert.equal(parseAction({ scripted_check: { expectations: [{ kind: 'probe', at: 1, path: 'player.hp', equals: 1 }] } }, 0).kind, 'scripted_check');
  const rels20 = Array.from({ length: 20 }, () => ({ url: '/a' }));
  assert.equal(parseMetamorphicRelation({ type: 'order_independence', requests: rels20, state: { url: '/s' } }, 'rel').type, 'order_independence');
  expectConfigError(() => parseMetamorphicRelation({ type: 'order_independence', requests: [{ url: '/a' }, { url: 1 }], state: { url: '/s' } }, 'rel'), /^rel\.requests\[1\]\.url 必须是非空字符串$/);
  expectConfigError(() => parseMetamorphicRelation({ type: 'round_trip', produce: { url: '/p' }, consume: { url: 1, method: 'POST' } }, 'rel'), /^rel\.consume\.url 必须是非空字符串$/);
  expectConfigError(() => parseMetamorphicRelation({ type: 'round_trip', produce: { url: 1 }, consume: { url: '/c', method: 'POST' } }, 'rel'), /^rel\.produce\.url 必须是非空字符串$/);
  expectConfigError(() => parseMetamorphicRelation({ type: 'scale_invariance', requests: [{ url: 1 }], scales: [1, 2], state: { url: '/s' } }, 'rel'), /^rel\.requests\[0\]\.url 必须是非空字符串$/);
  expectConfigError(() => parseMetamorphicRelation({ type: 'scale_invariance', requests: [{ url: '/a' }], scales: [1, 2], state: { url: 1 } }, 'rel'), /^rel\.state\.url 必须是非空字符串$/);
  const releaseTpl = configTemplateForProfile('release');
  assert.equal(releaseTpl.includes('\n  \n  exceptions_path:'), false);
  assert.equal(parsePerfLoadAction({ message: 'a'.repeat(65536) }, 'load').kind, 'load');
  assert.equal(parsePerfLoadAction({ message: 'a'.repeat(65535) }, 'load').kind, 'load');

  // 安全配置剩余分支：路径/标签/预设。
  const trivyPreset = RELEASE_EXTERNAL_SCANNER_PRESETS.find((item) => item.name === 'trivy')!;
  expectConfigError(() => parseSecurity({ external_scanners: [{ ...trivyPreset, env: { ...(trivyPreset as any).env, EXTRA: 'x' } }] }, 'release'), /^发布预设要求外部扫描器 trivy/);
  assert.equal(parseSecurity({ external_scanners: [] }, 'release').externalScanners.length, 4);
  assert.equal(parseSecurity({ external_scanners: [{ name: 'custom', command: ['x'], image: `demo:1@sha256:${'b'.repeat(64)}`, enabled: true, required: true }] }, 'release').externalScanners.length, 5);
  expectConfigError(() => parseSecurity({ external_scanners: [{ name: 'custom', command: ['x'], image: 'demo:1', enabled: true, required: true }] }, 'release'), /^security\.external_scanners\.custom\.image 必须固定到 sha256 digest/);
  assert.equal(parseSecurity({ sandbox: { image: `demo:1@sha256:${'b'.repeat(64)}` } }, 'release').sandbox.image.startsWith('demo:1@'), true);
  expectConfigError(() => parseSecurity({ sandbox: { image: 'demo:1' } }, 'release'), /^security\.sandbox\.image 必须固定到 sha256 digest/);
  assert.equal(parseSecurity({ dast: { ssrf_callback_url: 'https://example.test/cb' } }, 'standard').dast.ssrfCallbackUrl, 'https://example.test/cb');

  // 适配器边界补充。
  assert.equal(parsePerf({ transport: 'mqtt', mqtt: { topic: 't', message: 'a'.repeat(65536) } }, false).mqtt?.message?.length, 65536);
  const mqttAuth = parsePerf({ transport: 'mqtt', mqtt: { topic: 't', message: 'm', username: 'u', password: 'p' } }, false).mqtt;
  assert.equal(mqttAuth?.username, 'u');
  assert.equal(mqttAuth?.password, 'p');
  expectConfigError(
    () => parsePerf({ transport: 'grpc', headers: { 'Content-Type': 'x' }, grpc: { proto: 'p', service: 's', method: 'm' } }, false),
    /^perf\.headers 不能覆盖 gRPC 强制头/,
  );
  assert.equal(parseDesktop({ process_name: 'notepad' }, false).windowTitle, undefined);

  // loadConfig 剩余校验分支。
  await withConfigDir(async (file) => {
    const base = await loadText(file, WEB);
    await expectLoadError(file, WEB.replace('type: web', 'type: unknown'), /^type 只支持 web/);
    assert.equal((await loadText(file, `${WEB}profile: release\n`)).gate.coverage.requiredScenes.length, 1);
    const webVisionNull = await loadText(file, `${API}vision: null\ncritic: null\nrecord: null\n`);
    assert.equal(webVisionNull.type, 'api');
    const webVisionPrimitive = await loadText(file, `${API}vision: 1\ncritic: 1\nrecord: 1\n`);
    assert.equal(webVisionPrimitive.type, 'api');
    const game2dRecord = await loadText(file, 'project: p\ntype: game2d\nbase_url: http://127.0.0.1:1\nrecord:\n  video: true\nscenes:\n  - name: s\n    actions: []\n');
    assert.equal(game2dRecord.record.video, true);
    const cliRecordBlocked = 'project: p\ntype: cli\nrecord:\n  video: true\nscenes:\n  - name: s\n    actions: []\n';
    await expectLoadError(file, cliRecordBlocked, /^record\.video 不支持当前适配器（type: cli）；请移除相关配置$/);
    const webNonBrowserSections = await loadText(file, `${WEB}embedded:\n  mode: log\nperf: {}\ndesktop: {}\n`);
    assert.equal(webNonBrowserSections.type, 'web');
    const webWithRawVlm = await loadText(file, 'project: p\ntype: web\nbase_url: http://127.0.0.1:1\nscenes:\n  - name: s\n    actions:\n      - traverse: { mode: random, steps: 2 }\n');
    assert.equal(webWithRawVlm.scenes[0]!.actions[0]!.kind, 'traverse');
    const waitApi = await loadText(file, 'project: p\ntype: api\napi:\n  base_url: http://127.0.0.1:1\nscenes:\n  - name: s\n    actions:\n      - wait_ms: 1\n');
    assert.equal(waitApi.type, 'api');
    await expectLoadError(file, `${CLI}start_command: "   "\n`, /^start_command 必须是非空字符串$/);
    const perfWsNoMethod = await loadText(file, 'project: p\ntype: perf\nbase_url: http://127.0.0.1:1\nperf:\n  transport: websocket\nscenes:\n  - name: s\n    actions:\n      - load: { path: / }\n');
    assert.equal(perfWsNoMethod.perf.transport, 'websocket');
    const perfMqttNoMethod = await loadText(file, 'project: p\ntype: perf\nbase_url: http://127.0.0.1:1\nperf:\n  transport: mqtt\n  mqtt: { topic: t, message: m }\nscenes:\n  - name: s\n    actions:\n      - load: { path: / }\n');
    assert.equal(perfMqttNoMethod.perf.transport, 'mqtt');
    const perfGrpcNoMethod = await loadText(file, 'project: p\ntype: perf\nbase_url: http://127.0.0.1:1\nperf:\n  transport: grpc\n  grpc: { proto: p, service: s, method: m }\nscenes:\n  - name: s\n    actions:\n      - load: { path: / }\n');
    assert.equal(perfGrpcNoMethod.perf.transport, 'grpc');
    const libRunCommand = await loadText(file, 'project: p\ntype: library\nscenes:\n  - name: s\n    actions:\n      - library_run: { command: node -e 0 }\n');
    assert.equal(libRunCommand.type, 'library');
    const libWait = await loadText(file, 'project: p\ntype: library\nlibrary: {}\nscenes:\n  - name: s\n    actions:\n      - wait_ms: 1\n');
    assert.equal(libWait.type, 'library');
    const embLogWait = await loadText(file, 'project: p\ntype: embedded\nembedded:\n  mode: log\n  logs: [a.log]\nscenes:\n  - name: s\n    actions:\n      - wait_ms: 1\n');
    assert.equal(embLogWait.type, 'embedded');
    const embSimFrame = await loadText(file, 'project: p\ntype: embedded\nembedded:\n  mode: simulation\n  port: 1\nscenes:\n  - name: s\n    actions:\n      - frame: PING\n');
    assert.equal(embSimFrame.type, 'embedded');
    const embHil = await loadText(file, 'project: p\ntype: embedded\nembedded:\n  mode: hil\n  port: 1\n  hil: { control_url: http://127.0.0.1:1 }\nscenes:\n  - name: s\n    actions:\n      - hil_power: {}\n');
    assert.equal(embHil.type, 'embedded');
    const apiRelValid = await loadText(file, 'project: p\ntype: api\napi:\n  base_url: http://127.0.0.1:1\nscenes:\n  - name: s\n    actions:\n      - request: { name: r, url: /rel }\n');
    assert.equal(apiRelValid.type, 'api');

    // 联合通道补充。
    const cliBase = await loadText(file, CLI);
    const apiBase = await loadText(file, API);
    const scenes = [{ name: 's', actions: [] }];
    expectConfigError(() => buildJointChannelConfig(base, { name: 'c', type: 'web', base_url: 1, scenes }, 0, 0), /^joint\.scenarios\[0\]\.channels\[0\]\.base_url 必须是非空字符串$/);
    expectConfigError(() => buildJointChannelConfig(base, { name: 'c', type: 'web', base_url: 'ftp://x', scenes }, 0, 0), /^joint\.scenarios\[0\]\.channels\[0\]\.base_url 必须是合法的 http\(s\) 或 file URL$/);
    expectConfigError(() => buildJointChannelConfig(base, { name: 'c', type: 'cli', scenes, extracts: [{ name: 1, expr: '1' }] }, 0, 0), /\.extracts\[0\]\.name 必须是非空字符串$/);
    const builtApiInherited = buildJointChannelConfig(apiBase, { name: 'c', type: 'api', scenes }, 0, 0);
    assert.equal(builtApiInherited.baseUrl, 'http://127.0.0.1:1');
    const builtCli = buildJointChannelConfig(cliBase, { name: 'c', type: 'cli', scenes }, 0, 0);
    assert.equal('baseUrl' in builtCli, false);
    const builtPerfHttp = buildJointChannelConfig(base, { name: 'c', type: 'perf', base_url: 'http://127.0.0.1:1', perf: { transport: 'http' }, scenes: [{ name: 's', actions: [{ load: { path: '/' } }] }] }, 0, 0);
    assert.equal(builtPerfHttp.type, 'perf');
    const builtPerfWs = buildJointChannelConfig(base, { name: 'c', type: 'perf', base_url: 'http://127.0.0.1:1', perf: { transport: 'websocket' }, scenes: [{ name: 's', actions: [{ load: { path: '/', message: 'm' } }] }] }, 0, 0);
    assert.equal(builtPerfWs.type, 'perf');
    const builtPerfMqtt = buildJointChannelConfig(base, { name: 'c', type: 'perf', base_url: 'http://127.0.0.1:1', perf: { transport: 'mqtt', mqtt: { topic: 't', message: 'm' } }, scenes }, 0, 0);
    assert.equal(builtPerfMqtt.type, 'perf');
    const builtPerfGrpc = buildJointChannelConfig(base, { name: 'c', type: 'perf', base_url: 'http://127.0.0.1:1', perf: { transport: 'grpc', grpc: { proto: 'p', service: 's', method: 'm' } }, scenes }, 0, 0);
    assert.equal(builtPerfGrpc.type, 'perf');
    const builtPerfWait = buildJointChannelConfig(base, { name: 'c', type: 'perf', base_url: 'http://127.0.0.1:1', scenes: [{ name: 's', actions: [{ wait_ms: 1 }] }] }, 0, 0);
    assert.equal(builtPerfWait.type, 'perf');
    const builtLibCmd = buildJointChannelConfig(base, { name: 'c', type: 'library', scenes: [{ name: 's', actions: [{ library_run: { command: 'node -e 0' } }] }] }, 0, 0);
    assert.equal(builtLibCmd.type, 'library');
    const builtLibTest = buildJointChannelConfig(base, { name: 'c', type: 'library', library: { test_command: 'npm test' }, scenes: [{ name: 's', actions: [{ library_run: {} }] }] }, 0, 0);
    assert.equal(builtLibTest.type, 'library');
    const builtLibWait = buildJointChannelConfig(base, { name: 'c', type: 'library', scenes: [{ name: 's', actions: [{ wait_ms: 1 }] }] }, 0, 0);
    assert.equal(builtLibWait.type, 'library');
    const builtEmbLogWait = buildJointChannelConfig(base, { name: 'c', type: 'embedded', embedded: { mode: 'log', logs: ['a.log'] }, scenes: [{ name: 's', actions: [{ wait_ms: 1 }] }] }, 0, 0);
    assert.equal(builtEmbLogWait.type, 'embedded');
    const builtEmbSimFrame = buildJointChannelConfig(base, { name: 'c', type: 'embedded', embedded: { mode: 'simulation', port: 1 }, scenes: [{ name: 's', actions: [{ frame: 'x' }] }] }, 0, 0);
    assert.equal(builtEmbSimFrame.type, 'embedded');
    const builtEmbHil = buildJointChannelConfig(base, { name: 'c', type: 'embedded', embedded: { mode: 'hil', port: 1, hil: { control_url: 'http://127.0.0.1:1' } }, scenes: [{ name: 's', actions: [{ hil_power: {} }] }] }, 0, 0);
    assert.equal(builtEmbHil.type, 'embedded');
    expectConfigError(() => buildJointChannelConfig(base, { name: 'c', type: 'embedded', embedded: { mode: 'simulation', port: 1 }, scenes: [{ name: 's', actions: [{ hil_firmware: { action: 'flash', version: '1' } }] }] }, 0, 0), /动作 1 是 hil_firmware，仅 embedded\.mode=hil 支持$/);
    const builtApiRel = buildJointChannelConfig(base, { name: 'c', type: 'api', base_url: 'http://127.0.0.1:1', scenes }, 0, 0);
    assert.equal(builtApiRel.type, 'api');
    const cliRelBase = cliBase;
    expectConfigError(() => buildJointChannelConfig(cliRelBase, { name: 'c', type: 'api', scenes: [{ name: 's', actions: [{ wait_ms: 1 }, { request: { method: 'GET', url: '/rel' } }] }] }, 0, 0), /^joint\.scenarios\[0\]\.channels\[0\] 场景「s」的动作 2 使用相对 URL「\/rel」/);
    expectConfigError(() => buildJointChannelConfig(base, { name: 'c', type: 'cli', scenes: [{ name: 's', actions: [], templates: [{ kind: 'contract', spec: 'x' }] }] }, 0, 0), /模板 1（contract）不支持 cli 适配器/);
    const manyGroups = Array.from({ length: 20 }, (_, i) => ({ id: `g${i}`, detectors: [{ scene: 's', check: 'c' }, { scene: 's', critic: true }] }));
    assert.equal(parseConsensus({ enabled: true, groups: manyGroups }, new Set(['s']), false).groups.length, 20);
    expectConfigError(() => parseJointExtracts([{ name: 1, expr: '1' }], 'ex', false), /^ex\[0\]\.name 必须是非空字符串$/);

    const jointBase = { ...base, scenes: [] };
    const detCheck = { type: 'deterministic', expr: '1' };
    const validChecks = [
      { type: 'deterministic', expr: '1' },
      { type: 'protocol', expr: '1' },
      { type: 'metric', expr: '1' },
    ];
    assert.equal(parseJoint({
      enabled: true,
      scenarios: [{
        name: 'checks',
        channels: [
          { name: 'w', type: 'web', scenes: [{ name: 's', actions: [] }] },
          { name: 'c', type: 'cli', scenes: [{ name: 'c', actions: [] }] },
        ],
        checks: validChecks,
      }],
    }, jointBase).scenarios[0]!.checks.length, 3);
  });
});

test('W-005 config 第 10 批：继承/必需标志/载荷与路径的最后一轮收敛', async () => {
  assert.equal(parseAction({ scripted_check: { expectations: [{ kind: 'probe', at: 1, path: 'a.b', equals: 1 }] } }, 0).kind, 'scripted_check');
  assert.equal(parsePerf({ transport: 'grpc', headers: { 'x-ok': '1' }, grpc: { proto: 'p', service: 's', method: 'm' } }, false).headers['x-ok'], '1');
  assert.equal(parseEmbedded({ transport: 'serial', serial: { bridge_command: 'Stryker was here!' } }, false).serial?.bridgeCommand, 'Stryker was here!');
  expectConfigError(() => parseSecurity({ mode: 1 }, 'standard'), /^security\.mode 必须是非空字符串$/);
  for (const reportPath of ['/outputx/a.bin', '/bad/long.bin']) {
    expectConfigError(() => parseExternalScanner({ name: 'ok', command: ['x'], report_path: reportPath }, 'ext'), /^ext\.report_path 必须是 \/output 下的规范绝对路径$/);
  }
  assert.equal(parseExternalScanner({ name: 'ok', command: ['x'], report_path: '/output/xcon' }, 'ext').reportPath, '/output/xcon');

  await withConfigDir(async (file) => {
    const base = await loadText(file, WEB);
    const cliBase = await loadText(file, CLI);
    const apiBase = await loadText(file, API);
    const scenes = [{ name: 's', actions: [] }];

    // loadConfig：start_command 非 cli、perf required 标志、relative/expect_reply 分支。
    assert.equal((await loadText(file, `${API}start_command: "  node x  "\n`)).startCommand, 'node x');
    const webPerfRequired = await loadText(file, 'project: p\ntype: web\nbase_url: http://127.0.0.1:1\nperf:\n  isolated: true\n  allow_on_production: true\nscenes:\n  - name: s\n    actions: []\n');
    assert.equal(webPerfRequired.type, 'web');
    await expectLoadError(file, 'project: p\ntype: perf\nbase_url: http://127.0.0.1:1\nperf:\n  isolated: true\n  allow_on_production: true\nscenes:\n  - name: s\n    actions: []\n', /^perf\.isolated=true 与 perf\.allow_on_production=true 不应同时设置/);
    assert.equal((await loadText(file, 'project: p\ntype: perf\nbase_url: http://127.0.0.1:1\nperf:\n  transport: websocket\nscenes:\n  - name: s\n    actions:\n      - load: { path: /, expect_reply: true }\n')).type, 'perf');
    await expectLoadError(file, 'project: p\ntype: perf\nbase_url: http://127.0.0.1:1\nperf:\n  transport: http\nscenes:\n  - name: s\n    actions:\n      - load: { path: /, expect_reply: true }\n', /动作 1 使用 message\/expect_reply/);
    await expectLoadError(file, 'project: p\ntype: perf\nbase_url: http://127.0.0.1:1\nperf:\n  transport: grpc\n  grpc: { proto: p, service: s, method: m }\nscenes:\n  - name: s\n    actions:\n      - load: { path: /, expect_reply: true }\n', /动作 1 在 gRPC 传输下不支持 message\/expect_reply/);
    const apiWaitNoBase = await loadText(file, 'project: p\ntype: api\nscenes:\n  - name: s\n    actions:\n      - wait_ms: 1\n');
    assert.equal(apiWaitNoBase.type, 'api');

    // 发布门禁不应读取已禁用 joint 的 scenarios。
    const releaseDisabledJoint = await loadText(file, `${WEB}profile: release\njoint:\n  enabled: false\n  scenarios:\n    - name: sc\n      channels:\n        - { name: x, type: web, scenes: [{ name: wrong, actions: [] }] }\n        - { name: y, type: cli, scenes: [{ name: other, actions: [] }] }\n      checks: []\n`);
    assert.deepEqual(releaseDisabledJoint.gate.coverage.requiredScenes, ['s']);

    // 联合通道继承 base.raw 各段配置；显式段应覆盖。
    const inheritBase = await loadText(file, `project: p
type: web
base_url: http://127.0.0.1:1
api:
  headers: { X: '1' }
cli:
  watch_files: [a.txt]
library:
  test_command: npm test
perf:
  timeout_ms: 4321
embedded:
  mode: simulation
game:
  probe_checks: ['x === 1']
engine:
  probe_timeout_ms: 1234
scenes:
  - name: s
    actions: []
`);
    const inherited = buildJointChannelConfig(inheritBase, { name: 'w', type: 'web', scenes }, 0, 0);
    assert.equal(inherited.config.api.headers.X, '1');
    assert.deepEqual(inherited.config.cli.watchFiles, ['a.txt']);
    assert.equal(inherited.config.library.testCommand, 'npm test');
    assert.equal(inherited.config.perf.timeoutMs, 4321);
    assert.equal(inherited.config.embedded.mode, 'simulation');
    assert.deepEqual(inherited.config.game.probeChecks, ['x === 1']);
    assert.equal(inherited.config.engine.probeTimeoutMs, 1234);
    const explicitCli = buildJointChannelConfig(inheritBase, { name: 'w', type: 'web', cli: { watch_files: ['b.txt'] }, scenes }, 0, 0);
    assert.deepEqual(explicitCli.config.cli.watchFiles, ['b.txt']);
    const explicitEngine = buildJointChannelConfig(inheritBase, { name: 'w', type: 'web', engine: { probe_timeout_ms: 2222 }, scenes }, 0, 0);
    assert.equal(explicitEngine.config.engine.probeTimeoutMs, 2222);
    const apiCrossType = buildJointChannelConfig(inheritBase, { name: 'a', type: 'api', base_url: 'http://127.0.0.1:1', scenes }, 0, 0);
    assert.equal(apiCrossType.type, 'api');
    assert.deepEqual(apiCrossType.config.game.probeChecks, []);

    const perfRequiredBase = await loadText(file, 'project: p\ntype: web\nbase_url: http://127.0.0.1:1\nperf:\n  isolated: true\n  allow_on_production: true\nscenes:\n  - name: s\n    actions: []\n');
    const webPerfInherited = buildJointChannelConfig(perfRequiredBase, { name: 'w', type: 'web', scenes }, 0, 0);
    assert.equal(webPerfInherited.type, 'web');
    expectConfigError(() => buildJointChannelConfig(perfRequiredBase, { name: 'p', type: 'perf', base_url: 'http://127.0.0.1:1', scenes }, 0, 0), /^perf\.isolated=true 与 perf\.allow_on_production=true 不应同时设置/);
    const embBase = await loadText(file, 'project: p\ntype: web\nbase_url: http://127.0.0.1:1\nembedded:\n  mode: simulation\nscenes:\n  - name: s\n    actions: []\n');
    const webEmbInherited = buildJointChannelConfig(embBase, { name: 'w', type: 'web', scenes }, 0, 0);
    assert.equal(webEmbInherited.type, 'web');
    expectConfigError(() => buildJointChannelConfig(embBase, { name: 'e', type: 'embedded', scenes }, 0, 0), /^embedded\.mode=simulation 时必须配置 embedded\.port$/);

    const emptyApi = buildJointChannelConfig(cliBase, { name: 'a', type: 'api', scenes: [{ name: 's', actions: [{ request: { name: 'r', url: 'https://example.test/' } }] }] }, 0, 0);
    assert.equal(emptyApi.baseUrl, undefined);
    assert.equal(emptyApi.config.api.baseUrl, undefined);
    const passthroughApi = buildJointChannelConfig(apiBase, { name: 'a', type: 'api', api: {}, scenes: [{ name: 's', actions: [{ request: { name: 'r', url: 'https://example.test/' } }] }] }, 0, 0);
    assert.equal(passthroughApi.baseUrl, undefined);
    expectConfigError(() => buildJointChannelConfig(cliBase, { name: 'a', type: 'api', scenes: [{ name: 's', actions: [{ request: { name: 'r', url: 'xxhttp://a' } }] }] }, 0, 0), /使用相对 URL「xxhttp:\/\/a」/);

    // 联合 perf 的 expect_reply/method 分支。
    for (const [perfCfg, action, pattern] of [
      [{ transport: 'websocket' }, { load: { path: '/', expect_reply: true } }, /^$|/],
      [{ transport: 'http' }, { load: { path: '/', expect_reply: true } }, /使用 message\/expect_reply/],
      [{ transport: 'grpc', grpc: { proto: 'p', service: 's', method: 'm' } }, { load: { path: '/', expect_reply: true } }, /在 gRPC 传输下不支持 message\/expect_reply/],
      [{ transport: 'websocket' }, { load: { path: '/', method: 'GET' } }, /^$|/],
      [{ transport: 'mqtt', mqtt: { topic: 't', message: 'm' } }, { load: { path: '/' } }, /^$|/],
      [{ transport: 'grpc', grpc: { proto: 'p', service: 's', method: 'm' } }, { load: { path: '/', method: 'POST' } }, /^$|/],
    ] as Array<[Record<string, unknown>, Record<string, unknown>, RegExp]>) {
      const run = () => buildJointChannelConfig(base, { name: 'c', type: 'perf', base_url: 'http://127.0.0.1:1', perf: perfCfg, scenes: [{ name: 's', actions: [action] }] }, 0, 0);
      if (pattern.source === '^$|') assert.equal(run().type, 'perf');
      else expectConfigError(run, pattern);
    }
    const badScene = { name: 's', actions: [], get checks(): never { throw new Error('boom'); } };
    assert.throws(
      () => buildJointChannelConfig(base, { name: 'w', type: 'web', scenes: [badScene] }, 0, 0),
      (error: unknown) => error instanceof Error && !(error instanceof ConfigError) && error.message === 'boom',
    );
    const jointBase = { ...base, scenes: [] };
    const badCheck = { get type(): never { throw new Error('boom-check'); } };
    assert.throws(
      () => parseJoint({ enabled: true, scenarios: [{ name: 'sc', channels: [{ name: 'w', type: 'web', scenes }, { name: 'c', type: 'cli', scenes: [{ name: 'c', actions: [] }] }], checks: [badCheck] }] }, jointBase),
      (error: unknown) => error instanceof Error && !(error instanceof ConfigError) && error.message === 'boom-check',
    );
  });
});

test('W-005 config 第 11 批：embedded 继承、grpc 默认方法与联合顶层非法场景', async () => {
  await withConfigDir(async (file) => {
    const base = await loadText(file, WEB);
    const scenes = [{ name: 's', actions: [] }];
    const embBase = await loadText(file, 'project: p\ntype: web\nbase_url: http://127.0.0.1:1\nembedded:\n  mode: simulation\n  port: 5555\nscenes:\n  - name: s\n    actions: []\n');
    const inherited = buildJointChannelConfig(embBase, { name: 'w', type: 'web', scenes }, 0, 0);
    assert.equal(inherited.config.embedded.port, 5555);
    const grpcNoMethod = buildJointChannelConfig(base, { name: 'p', type: 'perf', base_url: 'http://127.0.0.1:1', perf: { transport: 'grpc', grpc: { proto: 'p', service: 's', method: 'm' } }, scenes: [{ name: 's', actions: [{ load: { path: '/' } }] }] }, 0, 0);
    assert.equal(grpcNoMethod.type, 'perf');
    const jointBadScenes = JOINT.replace('scenes: []', 'scenes: [1]');
    await expectLoadError(file, jointBadScenes, /^joint\.enabled=true 时顶层 scenes 必须为空；请把场景放到 joint\.scenarios\[\]\.channels\[\]\.scenes$/);
  });
});
