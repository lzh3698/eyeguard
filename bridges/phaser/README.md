# Phaser 3 探针桥

`eyeguard-probe.js` 从活动 Scene、玩家 Sprite 与 Tilemap 生成：

- `scene.name` / `scene.dimension` / `scene.active`
- `player.x/y`、`player.col/row`、`player.visible`
- 可选 `tiles.cols/rows/walkable`
- 可选 `camera.x/y/zoom/visible`
- `render.frames/fps/width/height`

## 接入

```js
import { createPhaserProbe } from './eyeguard-probe.js';

createPhaserProbe({
  game: this.game,
  scene: this,
  player: hero,
  tilemap: this.map,       // Phaser Tilemap 或带 data 的 TilemapLayer
  tileSize: 32,            // 或 { width, height }
  // getGridPosition: (sprite) => ({ col, row }),  // 非标准原点时优先使用
  // tiles: { cols, rows, walkable },              // 直接覆盖瓦片契约
}).install();
```

配置：

```yaml
engine:
  kind: phaser
  probe_expr: "window.__EYEGUARD_PROBE__"
```

限制：Tilemap 可走性依赖 `Tile.collides` 与方向碰撞标记；特殊地形请直接传入 `tiles` 或 `getGridPosition`。
