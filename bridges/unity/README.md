# Unity 探针桥

一个 C# 组件 + 一个 WebGL `.jslib`，两种通道输出同一份桥契约。

## 原生构建（Windows / macOS / Linux）

1. 把 `EyeGuardProbe.cs` 放进 `Assets`；
2. 在玩家对象或场景管理器上挂 `EyeGuardProbe`，设置 `player`、`playerAnimator`、`probeCamera`；
3. 保持 `httpEnabled = true`，默认端口 5203；
4. 运行游戏后访问 `http://127.0.0.1:5203/probe`。

```yaml
engine:
  kind: unity
  probe_endpoint: http://127.0.0.1:5203/probe
  probe_timeout_ms: 2000
```

## WebGL 构建

1. 同样挂载 `EyeGuardProbe`；
2. 把 `EyeGuardProbe.jslib` 放进 `Assets/Plugins/WebGL/`；
3. 构建后组件每 100ms 调用 `EyeGuardBridgePush`，页面会得到 `window.__EYEGUARD_PROBE__`。

```yaml
engine:
  kind: unity
  probe_expr: "window.__EYEGUARD_PROBE__"
```

## 字段

`scene.name/dimension`、`player.x/y/z/visible/animation`、`camera.x/y/z/fov/near/far/valid/visible`、`render.frames/fps/width/height`，标记为 `engine=unity`。

骨骼、材质、导航网格等字段没有通用推断：在 `EyeGuardProbe.cs` 的 `EyeGuardSnapshot` 里增加 `[Serializable]` 字段并赋值，`JsonUtility` 会自动输出。

## 限制

- HTTP 端点只监听 `IPAddress.Loopback`，无鉴权与 TLS；
- Unity WebGL 的 `.jslib` 平台条件为 `UNITY_WEBGL && !UNITY_EDITOR`；
- 原生端点使用后台 `TcpListener`，移动端、主机平台与 IL2CPP 裁剪需自行验证；
- 默认快照用于冒烟与基础游历，业务字段仍需项目扩展。
