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
