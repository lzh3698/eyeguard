# EyeGuard 引擎探针桥

本目录交付 7 个引擎的统一探针桥包，全部输出同一个标记：

```json
{
  "eyeguard_bridge": {
    "contract": "eyeguard.probe-bridge/1",
    "engine": "three",
    "version": "1.0.0"
  }
}
```

完整字段约定见 [`contract/eyeguard-probe.contract.json`](contract/eyeguard-probe.contract.json)，字段示例见 `contract/fixtures/*.json`。

## 适配包

| kind | 引擎 | 维度 | 通道 | 入口 |
| --- | --- | --- | --- | --- |
| `unity` | Unity | 2D/3D | 页面 + HTTP 端点 | `unity/EyeGuardProbe.cs`、`unity/EyeGuardProbe.jslib` |
| `unreal` | Unreal Engine 5 | 2D/3D | HTTP 端点 | `unreal/EyeGuardProbeComponent.*` |
| `godot` | Godot 4 | 2D/3D | 页面 + HTTP 端点 | `godot/eyeguard_probe.gd` |
| `cocos` | Cocos Creator 3.x | 2D/3D | 页面 | `cocos/eyeguard-probe.js` |
| `three` | Three.js | 3D | 页面 | `three/eyeguard-probe.js` |
| `phaser` | Phaser 3 | 2D | 页面 | `phaser/eyeguard-probe.js` |
| `pixi` | PixiJS | 2D | 页面 | `pixi/eyeguard-probe.js` |

`custom` 仍可用于任何自建 JSON 探针。`eyeguard engines` 会列出同样的适配包，`eyeguard engines <kind>` 打印接入方式与配置示例。

## 共同口径

- 页面桥都安装 `window.__EYEGUARD_PROBE__`，返回 JSON 对象或返回对象的函数；
- Unity / Godot / Unreal 的原生桥都暴露 `GET /probe`，返回 JSON 对象；
- 缺 `eyeguard_bridge` 标记只在报告里提示，不改变三态结论；
- `contract` 不是 `eyeguard.probe-bridge/1`，或 `engine` 与 `engine.kind` 不一致时，探针动作失败并阻断该场景；
- 桥只保证统一标记与基础字段；骨骼、材质、导航网格、业务状态与字段语义由项目和 `probe_checks` 负责；
- 原生端点只应绑定回环地址，当前实现不提供鉴权与 TLS。

## 验证边界

仓库验收会用 Node 直接调用四个浏览器桥的工厂函数（Three.js / Phaser / PixiJS / Cocos）并校验快照结构，再用统一端点夹具走通 7 种 `engine.kind` 的 CLI 运行路径。Unity C#、Unreal C++ 与 Godot GDScript 需要各自引擎编译器，默认 CI 只做契约与关键实现静态校验；Godot 另提供 `npm run acceptance:godot-real`，使用官方 Godot 4.7.2 与导出模板对 `examples/godot-real` 做真实 Windows/Web 构建、原生端点与页面探针联调，缺少真实引擎或模板时直接失败。其他引擎仍需接入方在自己的引擎版本上编译联调。
