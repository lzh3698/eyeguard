import { spawn, spawnSync } from 'node:child_process';
import { access, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createThreeProbe } from '../bridges/three/eyeguard-probe.js';
import { createPhaserProbe } from '../bridges/phaser/eyeguard-probe.js';
import { createPixiProbe } from '../bridges/pixi/eyeguard-probe.js';
import { createCocosProbe } from '../bridges/cocos/eyeguard-probe.js';

const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const cli = path.join(root, 'dist', 'cli', 'index.js');
const mockServer = path.join(root, 'scripts', 'mock-engine-server.mjs');
const tempDir = path.join(root, '.tmp', 'acceptance-p3k');
const runsDir = path.join(tempDir, '.eyeguard', 'runs');
const mockPort = 5217;
const mockBase = `http://127.0.0.1:${mockPort}`;
const packageJson = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
const engineModule = await import(pathToFileURL(path.join(root, 'dist', 'probe', 'engines.js')).href);
const {
  listEngineAdapters,
  inspectEngineSnapshot,
  normalizeEngineKind,
  ENGINE_BRIDGE_CONTRACT,
  ENGINE_BRIDGE_MARKER,
} = engineModule;

const checks = [];
let failed = 0;
let mockProcess = null;

function record(name, ok, detail = '') {
  checks.push({ name, ok, detail });
  if (!ok) failed += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function runCli(args, timeout = 300000) {
  return spawnSync(process.execPath, [cli, ...args], {
    cwd: root,
    encoding: 'utf8',
    timeout,
    windowsHide: true,
  });
}

function tail(text, limit = 700) {
  const value = String(text ?? '').trim();
  return value.length <= limit ? value : value.slice(-limit);
}

async function exists(target) {
  try {
    await access(target);
    return true;
  } catch {
    return false;
  }
}

async function fileSize(target) {
  try {
    return (await stat(target)).size;
  } catch {
    return 0;
  }
}

async function readJson(target) {
  return JSON.parse(await readFile(target, 'utf8'));
}

async function listRunNames() {
  if (!(await exists(runsDir))) return [];
  const entries = await readdir(runsDir, { withFileTypes: true });
  return entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name);
}

async function writeConfig(name, yaml) {
  await mkdir(tempDir, { recursive: true });
  const file = path.join(tempDir, name);
  await writeFile(file, yaml, 'utf8');
  return file;
}

function engineConfigYaml(options) {
  const {
    project,
    kind,
    endpoint,
    dimension = '2d',
    page = '/app',
    probeCheck = 'player.visible === true',
  } = options;
  const engineLines = [
    'engine:',
    `  kind: ${kind}`,
    ...(endpoint ? [`  probe_endpoint: ${endpoint}`] : []),
    '  probe_timeout_ms: 2000',
  ].join('\n');
  return `project: ${project}
type: ${dimension === '3d' ? 'game3d' : 'game2d'}
base_url: ${mockBase}
ready_wait_ms: 500
browser: msedge
headless: true
viewport:
  width: 1280
  height: 720
baseline:
  dir: .eyeguard/baselines
  require_approval: false
  drift_alert_runs: 3
diff:
  pixel_threshold: 0.001
  pixelmatch_threshold: 0.1
  ignore_regions: []
capture:
  console_errors: true
  network_failures: true
  ignore_network_patterns: []
  full_page: false
  stabilize: true
  timeout_ms: 30000
${engineLines}
game:
  dimension: ${dimension}
  probe_checks:
    - ${JSON.stringify(probeCheck)}
gate:
  allow_unknown: false
  require_all_checks_compiled: true
  coverage: {}
vision:
  enabled: false
  providers: []
scenes:
  - name: main
    actions:
      - goto: ${page}
      - wait_ms: 150
      - probe: final
      - screenshot: final
    checks:
      - type: deterministic
        expr: ${JSON.stringify("document.title.includes('EyeGuard')")}
        description: "引擎页面已加载"
      - type: probe
        expr: ${JSON.stringify(probeCheck)}
        description: "探针字段满足适配包契约"
`;
}

async function runConfig(label, yaml, timeout = 240000) {
  const file = await writeConfig(`${label}.yaml`, yaml);
  const before = new Set(await listRunNames());
  const proc = runCli(['run', label, '--config', file], timeout);
  const created = (await listRunNames()).filter((name) => !before.has(name));
  const output = `${proc.stdout ?? ''}\n${proc.stderr ?? ''}`;
  if (created.length !== 1) {
    record(`${label} 运行目录`, false, `新增 ${created.length} 个；${tail(output)}`);
    return null;
  }
  const runDir = path.join(runsDir, created[0]);
  let result;
  try {
    result = await readJson(path.join(runDir, 'result.json'));
  } catch (error) {
    record(`${label} result.json`, false, error.message);
    return null;
  }
  return { proc, output, runDir, result, config: file };
}

function isPortOpen(port) {
  return new Promise((resolve) => {
    const socket = net.connect({ host: '127.0.0.1', port });
    socket.setTimeout(1200);
    socket.on('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.on('timeout', () => {
      socket.destroy();
      resolve(false);
    });
    socket.on('error', () => resolve(false));
  });
}

async function waitForMock() {
  for (let i = 0; i < 80; i += 1) {
    try {
      const response = await fetch(`${mockBase}/health`);
      if (response.ok) return await response.json();
    } catch {
      // 继续等待
    }
    await sleep(200);
  }
  throw new Error('mock 引擎服务未就绪');
}

async function startMock() {
  if (await isPortOpen(mockPort)) {
    throw new Error(`端口 ${mockPort} 已被占用，无法启动 mock 引擎服务`);
  }
  mockProcess = spawn(process.execPath, [mockServer], {
    cwd: root,
    env: { ...process.env, MOCK_ENGINE_PORT: String(mockPort) },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  mockProcess.stdout.on('data', (chunk) => process.stdout.write(`[mock] ${chunk}`));
  mockProcess.stderr.on('data', (chunk) => process.stderr.write(`[mock] ${chunk}`));
  return waitForMock();
}

async function stopMock() {
  if (!mockProcess) return;
  const pid = mockProcess.pid;
  mockProcess.kill();
  mockProcess = null;
  await sleep(500);
  if (pid && await isPortOpen(mockPort)) {
    spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true });
    await sleep(300);
  }
}

function scenarioCli() {
  const version = runCli(['--version'], 30000);
  record('CLI 版本', String(version.stdout).trim() === packageJson.version, String(version.stdout).trim());

  const list = runCli(['engines'], 60000);
  const text = `${list.stdout ?? ''}\n${list.stderr ?? ''}`;
  const canonical = listEngineAdapters().filter((adapter) => adapter.id !== 'custom').map((adapter) => adapter.id);
  record('CLI engines 总览', list.status === 0
    && text.includes(ENGINE_BRIDGE_CONTRACT)
    && canonical.every((id) => text.includes(`● ${id} ·`))
    && text.includes('bridges/three/eyeguard-probe.js'), tail(text, 500));

  const unreal = runCli(['engines', 'ue5'], 60000);
  const unrealText = `${unreal.stdout ?? ''}\n${unreal.stderr ?? ''}`;
  record('CLI 引擎别名与端点说明', unreal.status === 0
    && unrealText.includes('Unreal Engine（unreal）')
    && unrealText.includes('HTTP 端点')
    && unrealText.includes('probe_endpoint')
    && unrealText.includes('EyeGuardProbeComponent'), tail(unrealText, 500));

  const three = runCli(['engines', 'three.js'], 60000);
  const threeText = `${three.stdout ?? ''}\n${three.stderr ?? ''}`;
  record('CLI Three.js 别名', three.status === 0
    && threeText.includes('Three.js（three）')
    && threeText.includes('页面表达式')
    && threeText.includes('createThreeProbe'), tail(threeText, 400));

  const unknown = runCli(['engines', 'unity5'], 60000);
  record('CLI 未知引擎拒绝', unknown.status === 2
    && String(unknown.stderr).includes('不支持的引擎'), tail(unknown.stderr, 300));

  const adapters = runCli(['adapters'], 60000);
  const adaptersText = `${adapters.stdout ?? ''}\n${adapters.stderr ?? ''}`;
  record('CLI adapters 含引擎包', adapters.status === 0
    && adaptersText.includes('引擎探针适配')
    && adaptersText.includes('Three.js')
    && adaptersText.includes('PixiJS'), tail(adaptersText, 400));
}

async function scenarioConfigValidation() {
  const cases = [
    {
      name: 'unknown-kind',
      yaml: engineConfigYaml({ project: 'p3k-invalid-kind', kind: 'unity5' }),
      expect: 'engine.kind 不支持',
    },
    {
      name: 'unreal-without-endpoint',
      yaml: engineConfigYaml({ project: 'p3k-unreal-no-endpoint', kind: 'unreal' }),
      expect: 'unreal 需要配置 engine.probe_endpoint',
    },
    {
      name: 'bad-endpoint',
      yaml: engineConfigYaml({
        project: 'p3k-bad-endpoint',
        kind: 'unity',
        endpoint: 'ftp://127.0.0.1/probe',
      }),
      expect: '必须是合法的 http(s) URL',
    },
  ];
  for (const item of cases) {
    const file = await writeConfig(`invalid-${item.name}.yaml`, item.yaml);
    const proc = runCli(['list', '--config', file], 60000);
    record(`配置拒绝 ${item.name}`, proc.status === 2
      && String(proc.stderr).includes(item.expect), tail(proc.stderr, 260));
  }
}

async function scenarioContract() {
  const contract = await readJson(path.join(root, 'bridges', 'contract', 'eyeguard-probe.contract.json'));
  record('桥契约文件', contract.schema_version === 'eyeguard.probe-contract/1'
    && contract.bridge_contract === ENGINE_BRIDGE_CONTRACT
    && contract.bridge_version === '1.0.0'
    && contract.marker_key === ENGINE_BRIDGE_MARKER
    && contract.marker.contract === ENGINE_BRIDGE_CONTRACT, contract.schema_version);

  const adapters = listEngineAdapters();
  const canonical = adapters.filter((adapter) => adapter.id !== 'custom').map((adapter) => adapter.id);
  record('引擎注册表', canonical.join(',') === 'unity,unreal,godot,cocos,three,phaser,pixi'
    && adapters.some((adapter) => adapter.id === 'custom')
    && normalizeEngineKind('ue5') === 'unreal'
    && normalizeEngineKind(' THREE.JS ') === 'three'
    && normalizeEngineKind('cocos-creator') === 'cocos', canonical.join(','));

  const contractEngines = contract.engines ?? [];
  const declaredOk = contractEngines.map((item) => item.id).join(',') === canonical.join(',')
    && contractEngines.every((item) => {
      const adapter = adapters.find((entry) => entry.id === item.id);
      return adapter
        && adapter.dimension === item.dimension
        && adapter.transports.join(',') === item.transports.join(',');
    });
  record('契约与注册表一致', declaredOk, contractEngines.map((item) => item.id).join(','));

  let filesOk = true;
  let sourcesOk = true;
  const failures = [];
  for (const adapter of adapters) {
    const texts = [];
    for (const file of adapter.bridgeFiles) {
      const abs = path.join(root, file.path);
      const size = await fileSize(abs);
      if (!(await exists(abs)) || size < 80) {
        filesOk = false;
        failures.push(`${file.path} 缺失或过小 (${size})`);
        continue;
      }
      texts.push({ file, text: await readFile(abs, 'utf8') });
    }
    if (adapter.id === 'custom') continue;
    const code = texts.filter((entry) => entry.file.language !== 'text');
    if (!code.some((entry) => entry.text.includes(ENGINE_BRIDGE_CONTRACT))
      || !code.some((entry) => entry.text.includes(ENGINE_BRIDGE_MARKER))) {
      sourcesOk = false;
      failures.push(`${adapter.id} 桥源码未内嵌契约/标记`);
    }
  }
  record('桥文件齐全', filesOk, failures.join('；') || `${adapters.reduce((sum, item) => sum + item.bridgeFiles.length, 0)} 个文件`);
  record('桥源码内嵌契约与标记', sourcesOk, failures.join('；') || 'contract + marker');

  let fixturesOk = true;
  const fixtureFailures = [];
  for (const adapter of adapters.filter((item) => item.id !== 'custom')) {
    const file = path.join(root, 'bridges', 'contract', 'fixtures', `${adapter.id}.json`);
    try {
      const fixture = await readJson(file);
      const inspection = inspectEngineSnapshot(adapter.id, fixture);
      if (inspection.bridgeStatus !== 'verified'
        || inspection.contract !== ENGINE_BRIDGE_CONTRACT
        || inspection.bridgeEngine !== adapter.id
        || fixture.eyeguard_bridge.engine !== adapter.id) {
        fixturesOk = false;
        fixtureFailures.push(`${adapter.id}:${inspection.bridgeStatus}`);
      }
    } catch (error) {
      fixturesOk = false;
      fixtureFailures.push(`${adapter.id}:${error.message}`);
    }
  }
  record('引擎样例快照通过桥校验', fixturesOk, fixtureFailures.join('；') || '7 个 fixture');

  const unityFixture = await readJson(path.join(root, 'bridges', 'contract', 'fixtures', 'unity.json'));
  const absent = structuredClone(unityFixture);
  delete absent.eyeguard_bridge;
  const absentResult = inspectEngineSnapshot('unity', absent);
  record('缺失桥标记只告警', absentResult.bridgeStatus === 'absent'
    && absentResult.error === undefined
    && absentResult.warnings.some((warning) => warning.includes(ENGINE_BRIDGE_MARKER)),
  JSON.stringify(absentResult));

  const mismatch = structuredClone(unityFixture);
  mismatch.eyeguard_bridge.engine = 'phaser';
  const mismatchResult = inspectEngineSnapshot('unity', mismatch);
  record('桥引擎不一致报错', mismatchResult.bridgeStatus === 'invalid'
    && String(mismatchResult.error).includes('不一致'), String(mismatchResult.error));

  const badContract = structuredClone(unityFixture);
  badContract.eyeguard_bridge.contract = 'eyeguard.probe-bridge/0';
  const badContractResult = inspectEngineSnapshot('unity', badContract);
  record('桥契约版本不支持报错', badContractResult.bridgeStatus === 'invalid'
    && String(badContractResult.error).includes('不受支持'), String(badContractResult.error));

  const customResult = inspectEngineSnapshot('custom', unityFixture);
  record('自定义引擎不校验桥', customResult.bridgeStatus === 'not_applicable'
    && customResult.warnings.length === 0, customResult.bridgeStatus);
}

async function scenarioBridgeRuntime() {
  await withCheck('Three.js 场景图快照', async () => {
    const skinned = {
      isMesh: true,
      isSkinnedMesh: true,
      name: 'hero',
      visible: true,
      material: { name: 'skin' },
      skeleton: { bones: [{ name: 'root' }] },
      children: [],
    };
    const hidden = {
      isMesh: true,
      name: 'hidden',
      visible: false,
      material: null,
      children: [],
    };
    const scene = {
      name: 'three-level',
      children: [skinned, hidden],
      traverse(visitor) {
        visitor(this);
        for (const child of this.children) visitor(child);
      },
    };
    const probe = createThreeProbe({
      scene,
      camera: { position: { x: 0, y: 2, z: 7 }, fov: 55, near: 0.1, far: 200, visible: true },
      renderer: { info: { render: { frame: 12, calls: 2, triangles: 64 } }, getSize: () => ({ width: 800, height: 600 }) },
      player: { position: { x: 1, y: 0, z: -2 }, visible: true },
      navmesh: { nodes: [{ id: 'n0' }], edges: [] },
    });
    const snapshot = probe.snapshot();
    assert.equal(snapshot.eyeguard_bridge.contract, ENGINE_BRIDGE_CONTRACT);
    assert.equal(snapshot.eyeguard_bridge.engine, 'three');
    assert.equal(snapshot.scene.dimension, '3d');
    assert.deepEqual(snapshot.player, { x: 1, y: 0, z: -2, visible: true });
    assert.equal(snapshot.render.meshes, 2);
    assert.equal(snapshot.render.visibleMeshes, 1);
    assert.equal(snapshot.skeleton.boneCount, 1);
    assert.equal(snapshot.materials.status, 'missing');
    assert.deepEqual(snapshot.materials.loaded, ['skin']);
    assert.deepEqual(snapshot.render.resolution, [800, 600]);
    assert.equal(inspectEngineSnapshot('three', snapshot).bridgeStatus, 'verified');
    return `${snapshot.render.meshes} 网格 / ${snapshot.skeleton.boneCount} 骨骼`;
  });

  await withCheck('Three.js 缺玩家不伪造可见性', async () => {
    const snapshot = createThreeProbe({
      scene: { name: 'empty', traverse: (visitor) => visitor({ name: 'empty' }) },
      player: undefined,
    }).snapshot();
    assert.equal(snapshot.player.visible, false);
    assert.equal(snapshot.player.x, 0);
    return JSON.stringify(snapshot.player);
  });

  await withCheck('Phaser 瓦片/行列/场景', async () => {
    const player = { x: 40, y: 32, visible: true, active: true };
    const layer = {
      data: [
        [{ index: 0 }, { index: 0 }],
        [{ index: 0 }, { index: -1 }],
      ],
      worldToTileXY(x, y, _snap, point) {
        point.x = Math.floor(x / 32);
        point.y = Math.floor(y / 32);
        return point;
      },
    };
    const scene = {
      sys: { settings: { key: 'level-1' }, isActive: () => true },
      cameras: { main: { scrollX: 10, scrollY: 20, zoom: 2, visible: true } },
    };
    const game = {
      scene: { scenes: [scene], getScenes: () => [scene] },
      scale: { width: 800, height: 600 },
      loop: { frame: 42, actualFps: 60 },
    };
    const snapshot = createPhaserProbe({ game, scene, player, tilemap: { layer } }).snapshot();
    assert.equal(snapshot.eyeguard_bridge.engine, 'phaser');
    assert.equal(snapshot.scene.name, 'level-1');
    assert.equal(snapshot.scene.active, true);
    assert.deepEqual(snapshot.tiles, {
      cols: 2,
      rows: 2,
      walkable: [[true, true], [true, false]],
    });
    assert.equal(snapshot.player.col, 1);
    assert.equal(snapshot.player.row, 1);
    assert.equal(snapshot.player.visible, true);
    assert.equal(inspectEngineSnapshot('phaser', snapshot).bridgeStatus, 'verified');
    return `grid ${snapshot.player.col},${snapshot.player.row}`;
  });

  await withCheck('Phaser 直接瓦片补维度/缺场景', async () => {
    const direct = createPhaserProbe({
      game: {},
      tiles: { walkable: [[true, false]] },
    }).snapshot();
    assert.deepEqual(direct.tiles, { cols: 2, rows: 1, walkable: [[true, false]] });
    assert.equal(direct.scene.active, false);
    assert.equal(direct.player.visible, false);
    return JSON.stringify({ tiles: direct.tiles, active: direct.scene.active });
  });

  await withCheck('PixiJS stage/玩家/瓦片', async () => {
    const app = {
      stage: { name: 'pixi-root', position: { x: 2, y: 3 }, scale: { x: 1.5 }, visible: true, children: [{}, {}] },
      ticker: { count: 60, FPS: 60 },
      renderer: { width: 800, height: 600 },
    };
    const snapshot = createPixiProbe({
      app,
      player: { position: { x: 64, y: 32 }, visible: true, renderable: true },
      tiles: { walkable: [[true, false], [true, true]] },
      tileSize: 32,
    }).snapshot();
    assert.equal(snapshot.eyeguard_bridge.engine, 'pixi');
    assert.equal(snapshot.scene.active, true);
    assert.equal(snapshot.player.x, 64);
    assert.equal(snapshot.player.col, 2);
    assert.equal(snapshot.player.row, 1);
    assert.equal(snapshot.render.stageChildren, 2);
    assert.equal(inspectEngineSnapshot('pixi', snapshot).bridgeStatus, 'verified');
    assert.throws(() => createPixiProbe({}), /需要传入 app/);
    return `stage ${snapshot.render.stageChildren} / grid ${snapshot.player.col},${snapshot.player.row}`;
  });

  await withCheck('Cocos 场景/2D 行列/缺玩家', async () => {
    const scene = { name: 'cocos-level', children: [{}, {}] };
    const cc = {
      director: { getScene: () => scene, getTotalFrames: () => 100 },
      view: { getVisibleSize: () => ({ width: 960, height: 640 }) },
      game: { frameRate: 60 },
    };
    const player = {
      position: { x: 100, y: 200, z: 0 },
      activeInHierarchy: true,
      visible: true,
    };
    const snapshot = createCocosProbe({
      cc,
      player,
      tiles: { walkable: [[true, false]] },
      tileSize: 32,
      originY: 224,
    }).snapshot();
    assert.equal(snapshot.eyeguard_bridge.engine, 'cocos');
    assert.equal(snapshot.scene.name, 'cocos-level');
    assert.equal(snapshot.player.col, 3);
    assert.equal(snapshot.player.row, 0);
    assert.equal(inspectEngineSnapshot('cocos', snapshot).bridgeStatus, 'verified');
    const missing = createCocosProbe({ cc, scene }).snapshot();
    assert.equal(missing.player.visible, false);
    return `grid ${snapshot.player.col},${snapshot.player.row}`;
  });

  await withCheck('页面安装与卸载', async () => {
    const target = {};
    const probe = createThreeProbe({ scene: { name: 'install', traverse: () => undefined } });
    const installed = probe.install(target);
    assert.equal(typeof target.__EYEGUARD_PROBE__, 'function');
    assert.equal(target.__EYEGUARD_PROBE__().eyeguard_bridge.engine, 'three');
    installed.uninstall();
    assert.equal(target.__EYEGUARD_PROBE__, undefined);
    return probe.contract;
  });
}

async function withCheck(name, action) {
  try {
    const detail = await action();
    record(name, true, detail === undefined ? '' : String(detail));
  } catch (error) {
    record(name, false, error.message);
  }
}

async function scenarioBrowserThree() {
  const run = await runConfig('p3k-three-browser', engineConfigYaml({
    project: 'p3k-three-browser',
    kind: 'three',
    dimension: '3d',
    page: '/three',
    probeCheck: 'render.meshes >= 1 && navmesh.nodes.length === 3',
  }));
  if (!run) return;
  const scene = run.result.scenes?.[0];
  const probe = scene?.probes?.[0];
  record('Three.js 浏览器页面探针', run.proc.status === 0
    && run.result.verdict === 'pass'
    && probe?.status === 'sampled'
    && probe?.source === 'page'
    && probe?.engine?.bridge === 'verified'
    && probe?.engine?.kind === 'three', JSON.stringify({
    exit: run.proc.status,
    verdict: run.result.verdict,
    source: probe?.source,
    bridge: probe?.engine?.bridge,
  }));
  const artifact = probe?.artifact
    ? await readJson(path.join(run.runDir, probe.artifact))
    : null;
  record('Three.js 浏览器产物', artifact?.engine?.bridge_status === 'verified'
    && artifact?.snapshot?.eyeguard_bridge?.engine === 'three'
    && artifact?.snapshot?.render?.meshes === 1
    && artifact?.snapshot?.player?.x === 1
    && artifact?.snapshot?.navmesh?.nodes?.length === 3, JSON.stringify({
    bridge: artifact?.engine?.bridge_status,
    meshes: artifact?.snapshot?.render?.meshes,
    player: artifact?.snapshot?.player,
  }));
  record('Three.js 浏览器控制台桥摘要', run.output.includes('引擎探针桥：1/1 已验证'),
    tail(run.output, 320));
}

const endpointCases = [
  { label: 'p3k-unity', alias: 'unity3d', canonical: 'unity', dimension: '3d', check: 'camera.valid === true' },
  { label: 'p3k-unreal', alias: 'ue5', canonical: 'unreal', dimension: '3d', check: 'camera.valid === true' },
  { label: 'p3k-godot', alias: 'godot4', canonical: 'godot', dimension: '3d', check: 'camera.valid === true' },
  { label: 'p3k-cocos', alias: 'cocos-creator', canonical: 'cocos', dimension: '2d', check: 'tiles.walkable[0][0] === true' },
  { label: 'p3k-three', alias: 'three.js', canonical: 'three', dimension: '3d', check: 'camera.valid === true' },
  { label: 'p3k-phaser', alias: 'phaser3', canonical: 'phaser', dimension: '2d', check: 'tiles.walkable[0][0] === true' },
  { label: 'p3k-pixi', alias: 'pixi.js', canonical: 'pixi', dimension: '2d', check: 'tiles.walkable[0][0] === true' },
];

async function scenarioEndpointEngines() {
  const verifiedRuns = [];
  for (const item of endpointCases) {
    const run = await runConfig(item.label, engineConfigYaml({
      project: item.label,
      kind: item.alias,
      endpoint: `${mockBase}/probe/${item.canonical}`,
      dimension: item.dimension,
      probeCheck: item.check,
    }));
    if (!run) continue;
    const scene = run.result.scenes?.[0];
    const probe = scene?.probes?.[0];
    record(`${item.canonical} 端点探针结论`, run.proc.status === 0
      && run.result.verdict === 'pass'
      && probe?.status === 'sampled'
      && probe?.source === 'endpoint'
      && probe?.engine?.bridge === 'verified'
      && probe?.engine?.kind === item.canonical
      && probe?.engine?.contract === ENGINE_BRIDGE_CONTRACT
      && probe?.engine?.bridgeEngine === item.canonical, JSON.stringify({
      exit: run.proc.status,
      verdict: run.result.verdict,
      source: probe?.source,
      bridge: probe?.engine?.bridge,
      kind: probe?.engine?.kind,
    }));
    const artifact = probe?.artifact
      ? await readJson(path.join(run.runDir, probe.artifact))
      : null;
    record(`${item.canonical} 探针产物`, artifact?.engine?.bridge_status === 'verified'
      && artifact?.engine?.kind === item.canonical
      && artifact?.engine?.contract === ENGINE_BRIDGE_CONTRACT
      && artifact?.snapshot?.player?.visible === true, JSON.stringify({
      bridge: artifact?.engine?.bridge_status,
      kind: artifact?.engine?.kind,
      version: artifact?.engine?.version,
    }));
    record(`${item.canonical} 桥摘要`, run.output.includes('引擎探针桥：1/1 已验证'),
      tail(run.output, 260));
    if (item.canonical === 'unity') verifiedRuns.push(run);
  }
  if (verifiedRuns.length > 0) {
    const run = verifiedRuns[0];
    const md = await readFile(path.join(run.runDir, 'report.md'), 'utf8');
    const html = await readFile(path.join(run.runDir, 'report.html'), 'utf8');
    record('桥验证写入 Markdown/HTML', md.includes('桥：Unity 桥已验证')
      && md.includes('桥已验证')
      && html.includes('桥：Unity 桥已验证')
      && html.includes('snapshot.json'), tail(md, 300));
  }
}

async function scenarioMarkerPolicies() {
  const absent = await runConfig('p3k-marker-absent', engineConfigYaml({
    project: 'p3k-marker-absent',
    kind: 'cocos-creator',
    endpoint: `${mockBase}/probe/cocos/absent`,
    dimension: '2d',
    probeCheck: 'tiles.walkable[0][0] === true',
  }));
  if (absent) {
    const scene = absent.result.scenes?.[0];
    const probe = scene?.probes?.[0];
    const md = await readFile(path.join(absent.runDir, 'report.md'), 'utf8');
    record('缺失桥标记不改变结论', absent.proc.status === 0
      && absent.result.verdict === 'pass'
      && probe?.status === 'sampled'
      && probe?.engine?.bridge === 'absent'
      && (probe?.engine?.warnings?.length ?? 0) > 0, JSON.stringify({
      exit: absent.proc.status,
      verdict: absent.result.verdict,
      bridge: probe?.engine?.bridge,
      warnings: probe?.engine?.warnings,
    }));
    record('缺失桥标记提示', absent.output.includes('引擎探针桥：0/1 已验证 · 桥提示')
      && md.includes('未检测到桥标记')
      && md.includes('桥提示：'), tail(md, 300));
  }

  const mismatch = await runConfig('p3k-marker-mismatch', engineConfigYaml({
    project: 'p3k-marker-mismatch',
    kind: 'unity',
    endpoint: `${mockBase}/probe/unity/mismatch`,
    dimension: '3d',
    probeCheck: 'camera.valid === true',
  }));
  if (mismatch) {
    const scene = mismatch.result.scenes?.[0];
    const md = await readFile(path.join(mismatch.runDir, 'report.md'), 'utf8');
    record('桥引擎不一致阻断', mismatch.proc.status === 2
      && mismatch.result.verdict === 'blocked'
      && String(scene?.error).includes('不一致')
      && (scene?.actions ?? []).some((action) => !action.ok)
      && !(scene?.probes ?? []).some((probe) => probe.status === 'sampled'), JSON.stringify({
      exit: mismatch.proc.status,
      verdict: mismatch.result.verdict,
      error: scene?.error,
    }));
    record('阻断原因写入报告', md.includes('与 engine.kind=unity 不一致')
      && mismatch.output.includes('与 engine.kind=unity 不一致'), tail(md, 300));
  }
}

async function scenarioMcp() {
  const config = await writeConfig('mcp-three-alias.yaml', engineConfigYaml({
    project: 'p3k-mcp',
    kind: 'three.js',
    dimension: '3d',
    probeCheck: 'player.visible === true',
  }));
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [cli, 'mcp', '--config', config],
    cwd: root,
    env: { ...process.env },
    stderr: 'pipe',
  });
  const client = new Client({ name: 'eyeguard-acceptance-p3k', version: '1.0.0' });
  try {
    await Promise.race([
      client.connect(transport),
      sleep(30000).then(() => { throw new Error('MCP 连接超时'); }),
    ]);
    const tools = await client.listTools();
    const names = tools.tools.map((tool) => tool.name).sort();
    record('MCP 工具清单包含安全审查', names.join(',') === 'approve_baseline,approve_perf_baseline,baseline_impact,get_report,get_strategy,get_trend,list_adapters,list_baselines,list_bug_history,list_causal_hypotheses,list_projects,run_check,run_explore,run_security_review',
      names.join(','));

    const adaptersResponse = await client.callTool({ name: 'list_adapters', arguments: {} });
    const adapters = JSON.parse(adaptersResponse.content?.[0]?.text ?? '{}');
    record('MCP 引擎适配包', (adapters.engines ?? []).length === 8
      && adapters.engines?.some((engine) => engine.id === 'three'
        && engine.transports.join(',') === 'page'
        && engine.bridge_files?.length > 0)
      && adapters.engines?.some((engine) => engine.id === 'unreal'
        && engine.transports.join(',') === 'endpoint')
      && adapters.engine_bridge?.contract === ENGINE_BRIDGE_CONTRACT
      && adapters.engine_bridge?.marker_key === ENGINE_BRIDGE_MARKER, JSON.stringify({
      engines: adapters.engines?.length,
      bridge: adapters.engine_bridge,
    }));

    const projectsResponse = await client.callTool({ name: 'list_projects', arguments: {} });
    const project = JSON.parse(projectsResponse.content?.[0]?.text ?? '{}').projects?.[0] ?? {};
    record('MCP 别名归一与默认页面桥', project.engine?.kind === 'three'
      && project.engine?.adapter?.id === 'three'
      && project.engine?.probe_expr === 'window.__EYEGUARD_PROBE__'
      && project.engine?.adapter?.bridge_files?.length > 0
      && project.engine?.adapter?.transports?.join(',') === 'page', JSON.stringify({
      kind: project.engine?.kind,
      adapter: project.engine?.adapter?.id,
      expr: project.engine?.probe_expr,
    }));
  } finally {
    await client.close().catch(() => undefined);
    await sleep(500);
  }
}

async function scenarioCleanup() {
  record('mock 端口释放', (await isPortOpen(mockPort)) === false);
}

async function main() {
  await rm(tempDir, { recursive: true, force: true });
  await mkdir(tempDir, { recursive: true });
  if (await isPortOpen(mockPort)) {
    throw new Error(`端口 ${mockPort} 已被占用；请先停止相关服务再跑验收`);
  }
  await startMock();
  try {
    scenarioCli();
    await scenarioConfigValidation();
    await scenarioContract();
    await scenarioBridgeRuntime();
    await scenarioBrowserThree();
    await scenarioEndpointEngines();
    await scenarioMarkerPolicies();
    await scenarioMcp();
    await stopMock();
    await scenarioCleanup();
  } finally {
    await stopMock();
  }

  console.log('');
  console.log(`验收结果：${checks.length - failed}/${checks.length} 通过`);
  if (failed > 0) {
    console.log('失败项：');
    for (const check of checks.filter((item) => !item.ok)) {
      console.log(`- ${check.name}${check.detail ? `：${check.detail}` : ''}`);
    }
    process.exitCode = 1;
  }
}

main().catch(async (error) => {
  console.error(`验收中断：${error.stack ?? error.message}`);
  await stopMock();
  process.exitCode = 2;
});
