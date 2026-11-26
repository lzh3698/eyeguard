# Three.js 探针桥

`eyeguard-probe.js` 遍历 Three.js 场景图，输出：

- `scene.name` / `scene.dimension`
- `player.x/y/z`、`player.visible`
- `camera.x/y/z/fov/near/far/valid/visible`
- `skeleton.root/mounted/boneCount/missing`
- `materials.status/loaded/missing/drawCalls`
- `render.frames/fps/triangles/meshes/visibleMeshes/resolution`
- 可选 `navmesh`

## 接入

```js
import { createThreeProbe } from './eyeguard-probe.js';

const controller = createThreeProbe({
  scene,
  camera,
  renderer,
  player: avatar,          // Object3D 或返回 Object3D 的函数
  sceneName: 'crystal-golem',
  navmesh: {               // 3D 游历需要
    nodes: [{ id: 'n0', x: 0, y: 0, z: 0 }],
    edges: [],
    floor_y: 0,
  },
  extra: {                 // 可选：项目自定义字段
    quest: { stage: 2 },
  },
}).install();

// 页面内已安装 window.__EYEGUARD_PROBE__
// controller.uninstall() 可移除
```

配置：

```yaml
engine:
  kind: three
  probe_expr: "window.__EYEGUARD_PROBE__"
  probe_timeout_ms: 2000
```

限制：材质缺失只按空材质槽判断，不证明贴图已加载；骨骼缺失列表需要项目通过 `extra` 或扩展桥补充。
