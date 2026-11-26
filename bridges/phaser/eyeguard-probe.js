const CONTRACT = 'eyeguard.probe-bridge/1';
const VERSION = '1.0.0';
const MARKER = Object.freeze({ contract: CONTRACT, engine: 'phaser', version: VERSION });

function finite(value, fallback = 0) {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function resolve(value) {
  return typeof value === 'function' ? value() : value;
}

function activeScene(game, explicit) {
  if (explicit) return explicit;
  const scenes = game?.scene?.scenes;
  return game?.scene?.getScenes?.(true)?.[0]
    ?? scenes?.find((item) => item?.sys?.isActive?.() || item?.sys?.settings?.active)
    ?? scenes?.[0];
}

function tileFromCell(cell) {
  if (typeof cell === 'boolean') return cell;
  if (typeof cell === 'number') return cell === 1;
  if (!cell) return false;
  if (typeof cell.index === 'number' && cell.index < 0) return false;
  if (cell.collides || cell.collideUp || cell.collideDown || cell.collideLeft || cell.collideRight) {
    return false;
  }
  if (typeof cell.walkable === 'boolean') return cell.walkable;
  return true;
}

function boardFromRows(rows) {
  const walkable = rows.map((row) => Array.from(row, tileFromCell));
  return {
    cols: walkable[0]?.length ?? 0,
    rows: walkable.length,
    walkable,
  };
}

function readTiles(options) {
  const direct = resolve(options.tiles);
  if (Array.isArray(direct)) return boardFromRows(direct);
  if (direct && Array.isArray(direct.walkable)) {
    const walkable = direct.walkable.map((row) => Array.from(row, tileFromCell));
    return {
      cols: finite(direct.cols, walkable[0]?.length ?? 0),
      rows: finite(direct.rows, walkable.length),
      walkable,
    };
  }
  const tilemap = resolve(options.tilemap);
  if (!tilemap) return undefined;
  const layer = resolve(options.tilesLayer)
    ?? (Array.isArray(tilemap.layer?.data) ? tilemap.layer : undefined)
    ?? tilemap.layers?.find?.((item) => Array.isArray(item?.data))
    ?? (Array.isArray(tilemap.data) ? tilemap : undefined);
  if (layer?.data) return boardFromRows(layer.data);
  return undefined;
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
  const tilemap = resolve(options.tilemap);
  const layer = resolve(options.tilesLayer) ?? tilemap?.layer;
  const converter = layer?.worldToTileXY
    ? { owner: layer, fn: layer.worldToTileXY }
    : tilemap?.worldToTileXY
      ? { owner: tilemap, fn: tilemap.worldToTileXY }
      : undefined;
  if (converter) {
    const point = { x: 0, y: 0 };
    const returned = converter.fn.call(converter.owner, finite(player.x), finite(player.y), true, point);
    const value = returned && typeof returned === 'object' ? returned : point;
    const col = Number.isFinite(value.x) ? value.x : value.col;
    const row = Number.isFinite(value.y) ? value.y : value.row;
    if (Number.isFinite(col) && Number.isFinite(row)) return { col: Math.floor(col), row: Math.floor(row) };
  }
  const size = resolve(options.tileSize);
  const tileWidth = finite(size?.width ?? size ?? layer?.tilemap?.tileWidth, 32);
  const tileHeight = finite(size?.height ?? size ?? layer?.tilemap?.tileHeight, 32);
  if (tileWidth <= 0 || tileHeight <= 0) return undefined;
  return {
    col: Math.floor((finite(player.x) - finite(options.originX)) / tileWidth),
    row: Math.floor((finite(player.y) - finite(options.originY)) / tileHeight),
  };
}

export function createPhaserProbe(options = {}) {
  const { game, dimension = '2d' } = options;

  function snapshot() {
    const scene = activeScene(game, resolve(options.scene));
    const player = resolve(options.player) ?? scene?.player;
    const tiles = readTiles(options);
    const grid = gridPosition(options, player, tiles);
    const camera = scene?.cameras?.main;
    const extra = resolve(options.extra);
    const width = finite(game?.scale?.width ?? game?.config?.width);
    const height = finite(game?.scale?.height ?? game?.config?.height);

    return {
      ...(extra && typeof extra === 'object' ? extra : {}),
      eyeguard_bridge: MARKER,
      scene: {
        name: options.sceneName ?? scene?.sys?.settings?.key ?? scene?.scene?.key ?? 'phaser-scene',
        dimension,
        active: Boolean(scene) && scene?.sys?.isActive?.() !== false,
      },
      player: {
        x: finite(player?.x),
        y: finite(player?.y),
        visible: Boolean(player) && player.visible !== false && player.active !== false,
        ...(grid ? { col: grid.col, row: grid.row } : {}),
      },
      ...(tiles ? { tiles } : {}),
      ...(camera
        ? {
          camera: {
            x: finite(camera.scrollX),
            y: finite(camera.scrollY),
            zoom: finite(camera.zoom, 1),
            visible: Boolean(camera) && camera.visible !== false,
          },
        }
        : {}),
      render: {
        frames: finite(game?.loop?.frame),
        fps: finite(game?.loop?.actualFps),
        width,
        height,
      },
    };
  }

  function install(target = globalThis) {
    const probe = () => snapshot();
    target.__EYEGUARD_PROBE__ = probe;
    return {
      contract: CONTRACT,
      engine: 'phaser',
      snapshot,
      uninstall() {
        if (target.__EYEGUARD_PROBE__ === probe) delete target.__EYEGUARD_PROBE__;
      },
    };
  }

  return { contract: CONTRACT, engine: 'phaser', snapshot, install };
}

export default createPhaserProbe;
