# PixiJS 探针桥

`eyeguard-probe.js` 从 Application、玩家 DisplayObject 与瓦片数据生成：

- `scene.name` / `scene.dimension` / `scene.active`
- `player.x/y`、`player.col/row`、`player.visible`
- 可选 `tiles.cols/rows/walkable`
- `camera.x/y/zoom/visible`（stage 变换）
- `render.frames/fps/width/height/stageChildren`

## 接入

```js
import { createPixiProbe } from './eyeguard-probe.js';

createPixiProbe({
  app,
  player: hero,
  tileSize: 32,
  tiles: {
    cols: 3,
    rows: 2,
    walkable: [[true, true, true], [true, false, true]],
  },
  // getTiles: () => ({ cols, rows, walkable }),
  // tilemap: { width, height, getTileAt(col, row) },
}).install();
```

配置：

```yaml
engine:
  kind: pixi
  probe_expr: "window.__EYEGUARD_PROBE__"
```

限制：PixiJS 没有统一 Tilemap 标准，瓦片数据必须由项目提供；`visible` 只读取玩家自身标记，不逐级推断祖先裁剪。
