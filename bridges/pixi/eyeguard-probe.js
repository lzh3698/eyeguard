const CONTRACT = 'eyeguard.probe-bridge/1';
const VERSION = '1.0.0';
const MARKER = Object.freeze({ contract: CONTRACT, engine: 'pixi', version: VERSION });

function finite(value, fallback = 0) {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function resolve(value) {
  return typeof value === 'function' ? value() : value;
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

function readTiles(options) {
  const direct = normalizeBoard(resolve(options.tiles));
  if (direct) return direct;
  const custom = resolve(options.getTiles);
  if (custom) return normalizeBoard(custom());
  const tilemap = resolve(options.tilemap);
  if (tilemap && typeof tilemap.walkable !== 'undefined') return normalizeBoard(tilemap);
  if (tilemap && typeof tilemap.getTileAt === 'function') {
    const size = resolve(options.tileSize);
    const tileWidth = finite(size?.width ?? size, tilemap.tileWidth ?? 32);
    const tileHeight = finite(size?.height ?? size, tilemap.tileHeight ?? 32);
    const cols = Math.max(0, Math.floor(finite(tilemap.width ?? tilemap.pixelWidth) / tileWidth));
    const rows = Math.max(0, Math.floor(finite(tilemap.height ?? tilemap.pixelHeight) / tileHeight));
    if (cols === 0 || rows === 0) return undefined;
    const walkable = [];
    for (let row = 0; row < rows; row += 1) {
      const line = [];
      for (let col = 0; col < cols; col += 1) {
        const tile = tilemap.getTileAt(col, row);
        line.push(Boolean(tile) && tile.walkable !== false && tile.collides !== true);
      }
      walkable.push(line);
    }
    return { cols, rows, walkable };
  }
  return undefined;
}

function readPlayer(player) {
  const position = player?.position ?? player ?? {};
  return {
    x: finite(position.x ?? player?.x),
    y: finite(position.y ?? player?.y),
    visible: Boolean(player) && player.visible !== false && player.renderable !== false,
  };
}

function gridPosition(options, raw, tiles) {
  const player = raw;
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
  return {
    col: Math.floor((finite(player.x, finite(player.position?.x)) - finite(options.originX)) / tileWidth),
    row: Math.floor((finite(player.y, finite(player.position?.y)) - finite(options.originY)) / tileHeight),
  };
}

export function createPixiProbe(options = {}) {
  const { app, dimension = '2d' } = options;
  if (!app) throw new Error('PixiJS 探针需要传入 app');

  function snapshot() {
    const player = resolve(options.player);
    const playerInfo = readPlayer(player);
    const tiles = readTiles(options);
    const grid = gridPosition(options, player, tiles);
    const stage = app.stage ?? {};
    const extra = resolve(options.extra);
    const canvas = app.view ?? app.canvas ?? app.renderer?.view;
    const width = finite(app.renderer?.width ?? app.screen?.width ?? canvas?.width);
    const height = finite(app.renderer?.height ?? app.screen?.height ?? canvas?.height);

    return {
      ...(extra && typeof extra === 'object' ? extra : {}),
      eyeguard_bridge: MARKER,
      scene: {
        name: options.sceneName ?? stage.name ?? 'pixi-scene',
        dimension,
        active: app.stage !== undefined,
      },
      player: {
        ...playerInfo,
        ...(grid ? { col: grid.col, row: grid.row } : {}),
      },
      ...(tiles ? { tiles } : {}),
      camera: {
        x: finite(stage.position?.x),
        y: finite(stage.position?.y),
        zoom: finite(stage.scale?.x, 1),
        visible: Boolean(app.stage) && stage.visible !== false,
      },
      render: {
        frames: finite(app.ticker?.count ?? options.frames),
        fps: finite(app.ticker?.FPS),
        width,
        height,
        stageChildren: stage.children?.length ?? 0,
      },
    };
  }

  function install(target = globalThis) {
    const probe = () => snapshot();
    target.__EYEGUARD_PROBE__ = probe;
    return {
      contract: CONTRACT,
      engine: 'pixi',
      snapshot,
      uninstall() {
        if (target.__EYEGUARD_PROBE__ === probe) delete target.__EYEGUARD_PROBE__;
      },
    };
  }

  return { contract: CONTRACT, engine: 'pixi', snapshot, install };
}

export default createPixiProbe;
