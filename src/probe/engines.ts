export type EngineAdapterId =
  | 'unity'
  | 'unreal'
  | 'godot'
  | 'cocos'
  | 'three'
  | 'phaser'
  | 'pixi'
  | 'custom';

export type EngineTransport = 'page' | 'endpoint';

export type EngineBridgeStatus = 'verified' | 'absent' | 'invalid' | 'not_applicable';

export interface EngineBridgeFile {
  path: string;
  role: string;
  language: 'javascript' | 'csharp' | 'gdscript' | 'cpp' | 'text';
}

export interface EngineAdapterDescriptor {
  id: EngineAdapterId;
  name: string;
  aliases: string[];
  dimension: '2d' | '3d' | '2d/3d';
  transports: EngineTransport[];
  summary: string;
  capabilities: string[];
  limitations: string[];
  recommendedFields: string[];
  install: string;
  bridgeFiles: EngineBridgeFile[];
}

export const ENGINE_BRIDGE_CONTRACT = 'eyeguard.probe-bridge/1';
export const ENGINE_BRIDGE_MARKER = 'eyeguard_bridge';

const ADAPTERS: EngineAdapterDescriptor[] = [
  {
    id: 'unity',
    name: 'Unity',
    aliases: ['unity', 'unity3d', 'unity-webgl', 'unitywebgl'],
    dimension: '2d/3d',
    transports: ['page', 'endpoint'],
    summary: 'C# 组件在 WebGL 构建中把快照推给页面探针，在原生构建中通过本机 HTTP 端点暴露同一份快照。',
    capabilities: [
      '场景名、维度、玩家 Transform、动画参数、主相机与渲染帧信息',
      'WebGL 通过 .jslib 写入 window.__EYEGUARD_PROBE__',
      '原生构建通过本机 TCP HTTP 端点提供 GET /probe',
      '快照类可按项目扩展骨骼、材质与导航字段',
    ],
    limitations: [
      '原生 HTTP 端点只监听回环地址，不提供鉴权与 TLS',
      'WebGL 路径依赖 Unity 的 DllImport("__Internal") 与 .jslib 桥',
      '默认快照不自动推断骨骼、材质与导航网格，需要项目自行扩展',
    ],
    recommendedFields: ['scene.name', 'player.x/y/z', 'player.visible', 'camera.*', 'render.*', 'lighting.*', 'shadows.*'],
    install: '把 EyeGuardProbe.cs 加入 Assets，按需在场景相机或玩家对象上挂载；WebGL 同时放入 EyeGuardProbe.jslib。',
    bridgeFiles: [
      { path: 'bridges/unity/EyeGuardProbe.cs', role: 'C# 探针组件与原生 HTTP 服务', language: 'csharp' },
      { path: 'bridges/unity/EyeGuardProbe.jslib', role: 'WebGL 页面探针桥', language: 'javascript' },
      { path: 'bridges/unity/README.md', role: '接入与配置说明', language: 'text' },
    ],
  },
  {
    id: 'unreal',
    name: 'Unreal Engine',
    aliases: ['unreal', 'unreal-engine', 'unrealengine', 'ue', 'ue4', 'ue5'],
    dimension: '2d/3d',
    transports: ['endpoint'],
    summary: 'UE5 组件通过 HTTPServer 模块暴露 GET /probe，返回场景、玩家、相机、视口与帧信息的 JSON 快照。',
    capabilities: [
      'UE5 开发/测试构建中的本机 HTTP 探针',
      '场景名、维度、玩家位置/可见性、相机位置/FOV、视口与帧信息',
      'JSON 标记与统一桥契约一致，可直接用 engine.probe_endpoint 接入',
    ],
    limitations: [
      '仅支持 HTTP 端点，不提供页面表达式桥',
      '依赖 HTTPServer 模块，打包发行版默认可能不包含，需在目标构建中显式保留',
      '端点无鉴权，只应绑定回环地址并用于本地验收环境',
    ],
    recommendedFields: ['scene.name', 'player.x/y/z', 'player.visible', 'camera.*', 'render.*', 'lighting.*', 'shadows.*'],
    install: '把 EyeGuardProbe 插件模块加入项目，启用 HTTPServer，挂载 UEyeGuardProbeComponent 并配置 engine.probe_endpoint。',
    bridgeFiles: [
      { path: 'bridges/unreal/EyeGuardProbeComponent.h', role: 'UE5 探针组件声明', language: 'cpp' },
      { path: 'bridges/unreal/EyeGuardProbeComponent.cpp', role: 'UE5 探针组件实现与 HTTP 路由', language: 'cpp' },
      { path: 'bridges/unreal/EyeGuardProbe.Build.cs', role: '插件模块依赖', language: 'cpp' },
      { path: 'bridges/unreal/README.md', role: '接入与配置说明', language: 'text' },
    ],
  },
  {
    id: 'godot',
    name: 'Godot',
    aliases: ['godot', 'godot3', 'godot4', 'godot-engine'],
    dimension: '2d/3d',
    transports: ['page', 'endpoint'],
    summary: 'GDScript 自动加载单例同时提供 Web 页面探针与原生 TCPServer HTTP 端点，项目通过 snapshot_provider 注入业务快照。',
    capabilities: [
      'Godot 4 Web 构建通过 JavaScriptBridge 周期性写入 window.__EYEGUARD_PROBE__',
      '原生构建通过 TCPServer 提供 GET /probe',
      'snapshot_provider 可返回玩家、瓦片、导航网格与任意自定义字段',
      '默认提供场景名、维度、player_path 位置与桥标记',
    ],
    limitations: [
      'HTTP 端点只监听回环地址，无鉴权与 TLS',
      'Web 路径按固定间隔刷新快照，不是逐帧实时值',
      '业务字段必须由项目通过 snapshot_provider 或脚本扩展提供',
    ],
    recommendedFields: ['eyeguard_bridge.*', 'scene.name', 'player.col/row', 'tiles.*', '或 player.x/y/z + navmesh.*', 'lighting.*', 'shadows.*'],
    install: '把 eyeguard_probe.gd 注册为 Autoload，设置 dimension、provider 与端口；Web 用页面探针，原生用 engine.probe_endpoint。',
    bridgeFiles: [
      { path: 'bridges/godot/eyeguard_probe.gd', role: 'Autoload 探针、Web 注入与本机 HTTP 端点', language: 'gdscript' },
      { path: 'bridges/godot/README.md', role: '接入与配置说明', language: 'text' },
    ],
  },
  {
    id: 'cocos',
    name: 'Cocos Creator',
    aliases: ['cocos', 'cocos-creator', 'cocoscreator', 'cocos2d', 'cocos3d'],
    dimension: '2d/3d',
    transports: ['page'],
    summary: 'Cocos Creator 3.x 探针从 director 场景与玩家节点生成快照，支持 2D 瓦片与 3D 位置字段。',
    capabilities: [
      '场景名、维度、玩家节点位置/可见性/激活状态',
      '2D 可选 tiles 契约，3D 输出 x/y/z',
      '自动安装 window.__EYEGUARD_PROBE__',
    ],
    limitations: [
      '仅支持页面内探针，不提供原生 HTTP 端点',
      'TiledMap 或自定义瓦片需要传入 tiles 或 tilemap 适配函数',
      'Cocos Creator 2.x 节点 API 与 3.x 不同，需要按 README 调整',
    ],
    recommendedFields: ['scene.name', 'player.x/y', 'player.col/row', 'tiles.*', '或 player.x/y/z', 'lighting.*', 'shadows.*'],
    install: '把 eyeguard-probe.js 加入 assets 脚本，创建探针时传入 scene、player 与可选 tiles/tilemap，然后调用 install()。',
    bridgeFiles: [
      { path: 'bridges/cocos/eyeguard-probe.js', role: 'Cocos Creator 页面探针', language: 'javascript' },
      { path: 'bridges/cocos/README.md', role: '接入与配置说明', language: 'text' },
    ],
  },
  {
    id: 'three',
    name: 'Three.js',
    aliases: ['three', 'threejs', 'three.js'],
    dimension: '3d',
    transports: ['page'],
    summary: 'Three.js 探针遍历场景图，输出相机、玩家、网格/材质/骨骼、渲染信息与可选导航网格。',
    capabilities: [
      'scene.traverse 统计网格、材质、SkinnedMesh 骨骼与可见性',
      '相机位置/FOV/裁剪面、玩家位置与渲染三角形/绘制调用',
      '可选 navmesh 直接进入 3D 导航网格游历',
      '自动安装 window.__EYEGUARD_PROBE__',
    ],
    limitations: [
      '仅支持页面内探针',
      '材质缺失判断基于空材质槽，不等同于贴图加载成功',
      '骨骼缺失列表需要项目通过 extra 补充',
    ],
    recommendedFields: ['scene.name', 'player.x/y/z', 'camera.*', 'skeleton.*', 'materials.*', 'render.*', 'navmesh.*', 'lighting.*', 'shadows.*'],
    install: '在场景初始化后调用 createThreeProbe({ scene, camera, renderer, player }) 并 install()。',
    bridgeFiles: [
      { path: 'bridges/three/eyeguard-probe.js', role: 'Three.js 场景图探针', language: 'javascript' },
      { path: 'bridges/three/README.md', role: '接入与配置说明', language: 'text' },
    ],
  },
  {
    id: 'phaser',
    name: 'Phaser',
    aliases: ['phaser', 'phaser3', 'phaserjs', 'phaser.js'],
    dimension: '2d',
    transports: ['page'],
    summary: 'Phaser 3 探针从活动 Scene、Sprite 与 Tilemap 层生成玩家坐标、瓦片可行走矩阵、相机与循环信息。',
    capabilities: [
      '活动场景名、玩家世界坐标与瓦片行列',
      'Tilemap 层自动转换为 tiles.cols/rows/walkable',
      '相机滚动/缩放与游戏循环帧率',
      '自动安装 window.__EYEGUARD_PROBE__',
    ],
    limitations: [
      '仅支持页面内探针',
      '瓦片可走性依赖 Tile.collides/碰撞标记，特殊地形需传 tiles 覆盖',
      '玩家行列默认按像素/tileSize 计算，非标准原点需传 getGridPosition',
    ],
    recommendedFields: ['scene.name', 'player.col/row', 'player.x/y', 'tiles.*', 'camera.*'],
    install: '在 Scene create 后调用 createPhaserProbe({ game, scene, player, tilemap }) 并 install()。',
    bridgeFiles: [
      { path: 'bridges/phaser/eyeguard-probe.js', role: 'Phaser 3 场景与瓦片探针', language: 'javascript' },
      { path: 'bridges/phaser/README.md', role: '接入与配置说明', language: 'text' },
    ],
  },
  {
    id: 'pixi',
    name: 'PixiJS',
    aliases: ['pixi', 'pixijs', 'pixi.js', 'pixi-js'],
    dimension: '2d',
    transports: ['page'],
    summary: 'PixiJS 探针从 Application stage、玩家 DisplayObject 与 tiles 配置生成场景、玩家、瓦片与渲染信息。',
    capabilities: [
      'stage 子节点数、玩家位置/可见性/名称与瓦片行列',
      'tiles 支持 walkable 矩阵或自定义 tilemap 适配函数',
      '渲染尺寸、帧率与 ticker 帧计数',
      '自动安装 window.__EYEGUARD_PROBE__',
    ],
    limitations: [
      '仅支持页面内探针',
      'PixiJS 没有统一 Tilemap 标准，瓦片数据需项目传入',
      '容器裁剪与祖先隐藏不会逐级推断，visible 只读玩家自身标记',
    ],
    recommendedFields: ['scene.name', 'player.col/row', 'player.x/y', 'tiles.*', 'render.*'],
    install: '在 Application 初始化后调用 createPixiProbe({ app, player, tiles }) 并 install()。',
    bridgeFiles: [
      { path: 'bridges/pixi/eyeguard-probe.js', role: 'PixiJS 应用与瓦片探针', language: 'javascript' },
      { path: 'bridges/pixi/README.md', role: '接入与配置说明', language: 'text' },
    ],
  },
  {
    id: 'custom',
    name: '自定义引擎',
    aliases: ['custom', 'generic', 'generic-json'],
    dimension: '2d/3d',
    transports: ['page', 'endpoint'],
    summary: '任何能输出 JSON 对象或返回对象的页面表达式/HTTP 端点的引擎，字段语义完全由项目自定义。',
    capabilities: [
      '页面表达式或 HTTP GET 端点二选一，端点优先',
      '快照只需是 JSON 对象，probe_checks 决定字段语义',
      '可与桥标记共用，但不校验引擎归属',
    ],
    limitations: [
      '没有内置字段契约与桥代码',
      '字段缺失、类型错误与循环引用需要项目自行保证',
    ],
    recommendedFields: ['由项目与 probe_checks 自行约定'],
    install: '在页面设置 window.__EYEGUARD_PROBE__，或暴露返回 JSON 对象的 HTTP 端点。',
    bridgeFiles: [
      { path: 'bridges/contract/eyeguard-probe.contract.json', role: '统一桥契约', language: 'text' },
      { path: 'bridges/README.md', role: '桥包总览与通用契约', language: 'text' },
    ],
  },
];

const ALIASES = new Map<string, EngineAdapterId>();
for (const adapter of ADAPTERS) {
  for (const alias of adapter.aliases) ALIASES.set(alias, adapter.id);
}

const BY_ID = new Map<EngineAdapterId, EngineAdapterDescriptor>(
  ADAPTERS.map((adapter) => [adapter.id, adapter]),
);

export function listEngineAdapters(): EngineAdapterDescriptor[] {
  return ADAPTERS.map((adapter) => ({
    ...adapter,
    aliases: [...adapter.aliases],
    transports: [...adapter.transports],
    capabilities: [...adapter.capabilities],
    limitations: [...adapter.limitations],
    recommendedFields: [...adapter.recommendedFields],
    bridgeFiles: adapter.bridgeFiles.map((file) => ({ ...file })),
  }));
}

export function normalizeEngineKind(value: string): EngineAdapterId | undefined {
  return ALIASES.get(value.trim().toLowerCase());
}

export function getEngineAdapter(value: string): EngineAdapterDescriptor | undefined {
  const id = normalizeEngineKind(value);
  return id ? BY_ID.get(id) : undefined;
}

export function supportedEngineKinds(): string[] {
  return ADAPTERS.map((adapter) => adapter.id);
}

export interface EngineSnapshotInspection {
  kind: string;
  name: string;
  bridgeStatus: EngineBridgeStatus;
  contract?: string;
  bridgeEngine?: string;
  version?: string;
  warnings: string[];
  error?: string;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function inspectEngineSnapshot(
  kind: string,
  data: Record<string, unknown>,
): EngineSnapshotInspection {
  const adapter = getEngineAdapter(kind);
  const canonicalKind = adapter?.id ?? kind;
  if (!adapter || adapter.id === 'custom') {
    return {
      kind: canonicalKind,
      name: adapter?.name ?? '自定义引擎',
      bridgeStatus: 'not_applicable',
      warnings: [],
    };
  }

  const raw = data[ENGINE_BRIDGE_MARKER];
  if (raw === undefined) {
    return {
      kind: adapter.id,
      name: adapter.name,
      bridgeStatus: 'absent',
      warnings: [
        `未检测到 ${ENGINE_BRIDGE_MARKER} 桥标记；请接入 ${adapter.id} 探针包或自行保证字段契约`,
      ],
    };
  }
  if (!isObject(raw)) {
    return {
      kind: adapter.id,
      name: adapter.name,
      bridgeStatus: 'invalid',
      warnings: [`${ENGINE_BRIDGE_MARKER} 必须是对象`],
    };
  }

  const contract = typeof raw.contract === 'string' ? raw.contract : undefined;
  const bridgeEngineRaw = typeof raw.engine === 'string' ? raw.engine.trim().toLowerCase() : undefined;
  const version = typeof raw.version === 'string' ? raw.version : undefined;
  const bridgeEngine = bridgeEngineRaw ? normalizeEngineKind(bridgeEngineRaw) : undefined;
  const warnings: string[] = [];
  let error: string | undefined;

  if (!contract) {
    warnings.push(`${ENGINE_BRIDGE_MARKER}.contract 缺失或不是字符串`);
  } else if (contract !== ENGINE_BRIDGE_CONTRACT) {
    warnings.push(`桥契约 ${contract} 不受支持，需要 ${ENGINE_BRIDGE_CONTRACT}`);
    error = `探针桥契约 ${contract} 不受支持，需要 ${ENGINE_BRIDGE_CONTRACT}`;
  }
  if (!bridgeEngineRaw) {
    warnings.push(`${ENGINE_BRIDGE_MARKER}.engine 缺失或不是字符串`);
  } else if (!bridgeEngine) {
    warnings.push(`桥标记 engine=${bridgeEngineRaw} 不是已知引擎`);
    error = `探针桥标记 engine=${bridgeEngineRaw} 不是已知引擎`;
  } else if (bridgeEngine !== adapter.id) {
    warnings.push(`桥标记 engine=${bridgeEngineRaw} 与 engine.kind=${adapter.id} 不一致`);
    error = `探针桥标记 engine=${bridgeEngineRaw} 与 engine.kind=${adapter.id} 不一致`;
  }

  return {
    kind: adapter.id,
    name: adapter.name,
    bridgeStatus: error || warnings.length > 0 ? 'invalid' : 'verified',
    ...(contract ? { contract } : {}),
    ...(bridgeEngineRaw ? { bridgeEngine: bridgeEngineRaw } : {}),
    ...(version ? { version } : {}),
    warnings,
    ...(error ? { error } : {}),
  };
}

export function engineBridgeLabel(status: EngineBridgeStatus): string {
  return {
    verified: '桥已验证',
    absent: '未检测到桥标记',
    invalid: '桥标记不兼容',
    not_applicable: '自定义探针',
  }[status];
}
