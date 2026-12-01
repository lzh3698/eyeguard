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

## 光照 / 阴影数值断言（probe_series）

3D 双向桥（Unity / Unreal / Godot / Cocos Creator 3D / Three.js）的快照可选提供光照与阴影数值字段，字段名固定：

- `lighting.intensity`、`lighting.ambient`、可选 `lighting.color.{r,g,b}`；
- `shadows.enabled`、`shadows.opacity`、可选 `shadows.bias`。

这些字段不改变桥契约版本（仍为 `eyeguard.probe-bridge/1` 与 `version: "1.0.0"`）。缺失或非数值时，`probe_series` 会把对应路径标记为不可用（场景结论进需复核），不会伪造数值。

场景动作 `probe_series` 按间隔重复读取探针快照，对每条点分路径做相邻采样差值断言：

```yaml
scenes:
  - id: lighting
    actions:
      - kind: probe_series
        duration_ms: 2000
        interval_ms: 100
        watch:
          - path: lighting.intensity
            max_delta: 0.05
          - path: shadows.opacity
            max_delta: 0.02
```

相邻采样变化超过 `max_delta` 时记为 `param_jitter` 异常：变化达到阈值 2 倍及以上为高严重度，其余为中；两者最高只进需复核，不单独阻断。原始序列写入 `scenes/<scene>/probe-series.json`（schema `eyguard.probe-series/1`）。采样结束后最后一次快照会交给后续 `probe_checks` 继续评估。

## 验证边界

仓库验收会用 Node 直接调用四个浏览器桥的工厂函数（Three.js / Phaser / PixiJS / Cocos）并校验快照结构，再用统一端点夹具走通 7 种 `engine.kind` 的 CLI 运行路径。真实工程专项独立于 mock 主链：`npm run acceptance:godot-real` 使用官方 Godot 4.7.2 与导出模板完成 Windows/Web 构建及探针联调；`npm run acceptance:cocos-real` 使用官方 Creator 3.8.8 完成 Web Release、真实资源包与页面探针门禁；`npm run acceptance:unity-real` 使用官方 Unity 2022.3.62f3c1 完成原生、WebGL、编辑器 C# 条件编译，玩家构建遇无有效许可证时明确阻塞；`npm run acceptance:unreal-real` 只接受官方 UE 5.6 与 UnrealBuildTool，本机缺失时明确阻塞。任何 mock、fixture、源码文本匹配或 C# 条件编译都不冒充真实引擎玩家运行通过。
