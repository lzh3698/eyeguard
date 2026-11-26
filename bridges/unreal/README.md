# Unreal Engine 5 探针桥

UE5 组件通过 `HTTPServer` 模块注册 `GET /probe`，返回统一 JSON 快照。

## 接入

1. 把 `EyeGuardProbe` 目录作为项目插件模块加入（或把三个源文件加入现有模块）；
2. 在模块 `Build.cs` 中确认依赖 `HTTPServer`、`Json`（见 `EyeGuardProbe.Build.cs`）；
3. 确认目标构建包含 HTTPServer 模块，并在运行前启动 HTTP 监听；
4. 在玩家 Actor 或关卡管理器上挂 `UEyeGuardProbeComponent`，可设置 `PlayerActor`、`Port`（默认 5203）与 `Dimension`；
5. 访问 `http://127.0.0.1:5203/probe`。

```yaml
engine:
  kind: unreal
  probe_endpoint: http://127.0.0.1:5203/probe
  probe_timeout_ms: 2000
```

## 字段

`scene.name/dimension`、`player.x/y/z/visible`、`camera.x/y/z/fov/near/far/valid/visible`、`render.frames/fps/width/height`，标记为 `engine=unreal`。

骨骼、材质、动画状态与导航网格需要按项目补充：在 `BuildSnapshot()` 中继续向 `Root` 写字段即可。

## 限制

- 只支持 HTTP 端点，`engine.kind=unreal` 在加载配置时要求 `probe_endpoint`；
- HTTPServer 在发行版构建中默认可能被裁剪，需显式保留并验证目标平台；
- 端点只应绑定回环地址，无鉴权与 TLS；
- 不同 UE 小版本的 HTTPServer API 可能有差异，模板在接入项目的引擎版本上编译验证后再使用。
