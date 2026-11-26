# Cocos Creator 探针桥

`eyeguard-probe.js` 从 Cocos 场景、玩家节点与可选瓦片数据生成：

- `scene.name` / `scene.dimension` / `scene.active` / `scene.children`
- `player.x/y/z`、2D 的 `player.col/row`、`player.visible`
- 可选 `tiles.cols/rows/walkable`
- 可选 `camera.x/y/z/valid/visible`
- `render.frames/fps/width/height`

## 接入（Creator 3.x）

```js
import { director, view } from 'cc';
import { createCocosProbe } from './eyeguard-probe.js';

createCocosProbe({
  cc: { director, view, game },
  scene: director.getScene(),
  player: this.playerNode,
  dimension: '2d',
  tileSize: 32,
  tiles: {
    cols: 3,
    rows: 2,
    walkable: [[true, true, true], [true, false, true]],
  },
  // camera: this.cameraNode,
  // getGridPosition: (node) => ({ col, row }),
}).install();
```

2.x 可省略 `cc`，桥会读取全局 `cc`；也可以直接传 `scene` 与玩家节点。

配置：

```yaml
engine:
  kind: cocos
  probe_expr: "window.__EYEGUARD_PROBE__"
```

限制：Cocos 2.x 与 3.x 节点 API 不同，坐标原点和 Y 轴方向可能不同；2D 网格默认按 `originY - y` 计算行号，非标准布局请传 `getGridPosition`。
