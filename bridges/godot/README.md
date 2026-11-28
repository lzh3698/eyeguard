# Godot 4 探针桥

`eyeguard_probe.gd` 是 Autoload 单例，同时支持 Web 页面与原生 HTTP 端点。

## 接入

1. 把 `eyeguard_probe.gd` 复制到项目；
2. 在 Project Settings → Autoload 中注册为 `EyeGuardProbe`；
3. 设置 `dimension`、`player_path`（可选）、`http_port`（默认 5203）；
4. 注入业务快照：

```gdscript
extends Node

func _ready() -> void:
    EyeGuardProbe.snapshot_provider = Callable(self, "_probe_snapshot")

func _probe_snapshot() -> Dictionary:
    return {
        "player": {
            "col": int(player.position.x / 32),
            "row": int(player.position.y / 32),
            "visible": player.visible,
        },
        "tiles": {
            "cols": 6,
            "rows": 4,
            "walkable": walkable_grid,
        },
    }
```

## Web 构建

开启 `web_enabled`，桥每 `web_interval_ms`（默认 250ms）通过 `JavaScriptBridge` 刷新 `window.__EYEGUARD_PROBE__`。

```yaml
engine:
  kind: godot
  probe_expr: "window.__EYEGUARD_PROBE__"
```

## 原生构建

开启 `http_enabled`，桥用 `TCPServer` 监听 `http_host:http_port`，提供 `GET /probe`。

```yaml
engine:
  kind: godot
  probe_endpoint: http://127.0.0.1:5203/probe
  probe_timeout_ms: 2000
```

## 字段

默认输出 `scene.name/dimension`、`player` 位置/可见性与 `eyeguard_bridge` 标记，`snapshot_provider` 返回的字段会合并覆盖默认字段；桥标记始终以 `engine=godot` 重写。

## 限制

- HTTP 端点只监听回环地址，无鉴权与 TLS；
- Web 快照按固定间隔刷新，不是逐帧实时值；
- `TCPServer` 实现只处理最小 HTTP/1.1 GET，不支持并发长连接、TLS 或大请求体；
- 2D 瓦片与导航网格需要项目通过 provider 提供。

## 真实工程联调

`examples/godot-real` 是仓库内的真实 Godot 4.7.2 2D 工程，包含 Autoload 桥、方向键移动、6×4 瓦片障碍、Windows Desktop 与 Web Release 导出预设，不依赖 mock 引擎服务。

准备官方 Godot 4.7.2 stable 与同版本导出模板，把模板安装到 `%APPDATA%\Godot\export_templates\4.7.2.stable`；本机需有 Node 20+、已构建的 `dist/cli/index.js` 和 Microsoft Edge。便携环境可执行：

```powershell
$env:GODOT_EXE = "F:\李子涵文件\Qoder_projects\项目审查工具\.tools\godot\Godot_v4.7.2-stable_win64_console.exe"
npm run build
npm run acceptance:godot-real
```

脚本依次验证官方引擎版本与模板、工程导入编译、Windows Release 可执行文件、原生 HTTP 端点桥、Web Release 产物，以及 Web Canvas 截图与 EyeGuard 完整门禁。原生 `game2d` 没有浏览器截图，因此端点联调保持“需复核 / 无截图”，不会冒充完整视觉通过；Web 场景使用真实页面探针和截图，要求零差异且门禁为 `pass`。

运行时 5203 端口必须空闲；脚本不会终止占用该端口的其他项目。每次证据写入新的 `.tmp/godot-real-acceptance-*` 目录，包含不重复用例数、断言数、引擎与导出文件哈希、运行目录、探针产物和截图路径。
