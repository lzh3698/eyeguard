const CONTRACT = 'eyeguard.probe-bridge/1';
const VERSION = '1.0.0';
const MARKER = Object.freeze({ contract: CONTRACT, engine: 'cocos', version: VERSION });

function finite(value, fallback = 0) {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function resolve(value) {
  return typeof value === 'function' ? value() : value;
}

function readScene(options) {
  if (options.scene) return options.scene;
  const cc = options.cc ?? globalThis.cc;
  return cc?.director?.getScene?.() ?? cc?.director?.getRunningScene?.();
}

function normalizeBoard(value) {
  if (!value) return undefined;
  if (Array.isArray(value)) {
    const walkable = value.map((row) => Array.from(row, (cell) => Boolean(cell)));
    return { cols: walkable[0]?.length ?? 0, rows: walkable.length, walkable };
  }
  if (Array.isArray(value.walkable)) {
    const walkable = value.walkable.map((row) => Array.from(row, (cell) => Boolean(cell)));
    return {
      cols: finite(value.cols, walkable[0]?.length ?? 0),
      rows: finite(value.rows, walkable.length),
      walkable,
    };
  }
  return undefined;
}

function readMapSize(tilemap) {
  const mapSize = tilemap?.getMapSize?.() ?? {};
  const tileSize = tilemap?.getTileSize?.() ?? {};
  const cols = finite(mapSize.width ?? mapSize.x ?? tilemap?.width);
  const rows = finite(mapSize.height ?? mapSize.y ?? tilemap?.height);
  const width = finite(tileSize.width ?? tileSize.x ?? tilemap?.tileWidth, 32);
  const height = finite(tileSize.height ?? tileSize.y ?? tilemap?.tileHeight, 32);
  return { cols, rows, width, height };
}

function readTiles(options) {
  const direct = normalizeBoard(resolve(options.tiles));
  if (direct) return direct;
  const custom = resolve(options.getTiles);
  if (custom) return normalizeBoard(custom());
  const tilemap = resolve(options.tilemap);
  if (!tilemap) return undefined;
  if (Array.isArray(tilemap.walkable)) return normalizeBoard(tilemap);
  const { cols, rows } = readMapSize(tilemap);
  if (cols <= 0 || rows <= 0) return undefined;
  const walkable = [];
  for (let row = 0; row < rows; row += 1) {
    const line = [];
    for (let col = 0; col < cols; col += 1) {
      if (typeof tilemap.getTileGIDAt === 'function') {
        const gid = tilemap.getTileGIDAt(col, row);
        line.push(gid !== 0 && gid !== null && gid !== undefined);
      } else if (typeof tilemap.getTileAt === 'function') {
        line.push(Boolean(tilemap.getTileAt(col, row)));
      } else {
        line.push(false);
      }
    }
    walkable.push(line);
  }
  return { cols, rows, walkable };
}

function readNode(player) {
  const position = player?.position ?? player ?? {};
  const active = player?.activeInHierarchy !== false && player?.active !== false;
  return {
    x: finite(position.x ?? player?.x),
    y: finite(position.y ?? player?.y),
    z: finite(position.z ?? player?.z),
    visible: Boolean(player) && active && player?.visible !== false,
  };
}

function gridPosition(options, player, tiles) {
  const custom = resolve(options.getGridPosition);
  if (custom && player) {
    const value = custom(player);
    if (value) return value;
  }
  if (!player) return undefined;
  if (Number.isInteger(player.tileX) && Number.isInteger(player.tileY)) {
    return { col: player.tileX, row: player.tileY };
  }
  const size = resolve(options.tileSize);
  const tileWidth = finite(size?.width ?? size ?? tiles?.tileWidth, 32);
  const tileHeight = finite(size?.height ?? size ?? tiles?.tileHeight, 32);
  if (tileWidth <= 0 || tileHeight <= 0) return undefined;
  const position = player.position ?? player;
  return {
    col: Math.floor((finite(position.x) - finite(options.originX)) / tileWidth),
    row: Math.floor((finite(options.originY) - finite(position.y)) / tileHeight),
  };
}

function createCocosProbe(options = {}) {
  const { dimension = '2d' } = options;

  function snapshot() {
    const scene = readScene(options);
    const player = resolve(options.player) ?? scene?.player;
    const playerInfo = readNode(player);
    const tiles = readTiles(options);
    const grid = dimension === '2d' ? gridPosition(options, player, tiles) : undefined;
    const camera = resolve(options.camera);
    const cameraPosition = camera?.position ?? camera ?? {};
    const cc = options.cc ?? globalThis.cc;
    const visibleSize = cc?.view?.getVisibleSize?.() ?? cc?.view?.getDesignResolutionSize?.() ?? {};
    const extra = resolve(options.extra);

    return {
      ...(extra && typeof extra === 'object' ? extra : {}),
      eyeguard_bridge: MARKER,
      scene: {
        name: options.sceneName ?? scene?.name ?? 'cocos-scene',
        dimension,
        active: Boolean(scene),
        children: scene?.children?.length ?? 0,
      },
      player: {
        ...playerInfo,
        ...(grid ? { col: grid.col, row: grid.row } : {}),
      },
      ...(tiles ? { tiles } : {}),
      ...(camera
        ? {
          camera: {
            x: finite(cameraPosition.x),
            y: finite(cameraPosition.y),
            z: finite(cameraPosition.z),
            valid: true,
            visible: camera.activeInHierarchy !== false,
          },
        }
        : {}),
      render: {
        frames: finite(cc?.director?.getTotalFrames?.()),
        fps: finite(cc?.game?.frameRate),
        width: finite(visibleSize.width ?? visibleSize.x),
        height: finite(visibleSize.height ?? visibleSize.y),
      },
    };
  }

  function install(target = globalThis) {
    const probe = () => snapshot();
    target.__EYEGUARD_PROBE__ = probe;
    return {
      contract: CONTRACT,
      engine: 'cocos',
      snapshot,
      uninstall() {
        if (target.__EYEGUARD_PROBE__ === probe) delete target.__EYEGUARD_PROBE__;
      },
    };
  }

  return { contract: CONTRACT, engine: 'cocos', snapshot, install };
}

(function installCocosProbe() {
  const cc = globalThis.cc;
  if (!cc?.director) return;

  function install() {
    const scene = cc.director.getScene();
    if (!scene) return;
    const player = scene.getChildByName('soldier')
      ?? scene.getChildByName('EyeGuard Player')
      ?? scene.children?.find((child) => child.getComponent?.('cc.MeshRenderer'))
      ?? scene.children?.at(-1);
    const camera = scene.getChildByName('Main Camera');
    globalThis.__EYEGUARD_COCOS_PROBE_HANDLE__ = createCocosProbe({
      dimension: '3d',
      sceneName: 'cocos-real',
      player,
      camera,
    }).install();
  }

  cc.game?.on?.('game_init', install);
  cc.director.on?.('director_after_scene_launch', install);
  install();
})();
