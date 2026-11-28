extends Node
## EyeGuard 统一探针桥（Godot 4）：Autoload 单例。
## Web 构建周期写入 window.__EYEGUARD_PROBE__；原生构建通过 TCPServer 暴露 GET /probe。

const CONTRACT := "eyeguard.probe-bridge/1"
const BRIDGE_VERSION := "1.0.0"
const ENGINE_ID := "godot"

@export var dimension := "3d"
@export var scene_name := ""
@export var player_path: NodePath
@export var http_enabled := true
@export var http_host := "127.0.0.1"
@export var http_port := 5203
@export var web_enabled := true
@export var web_interval_ms := 250

## 项目注入业务快照：设置为返回 Dictionary 的 Callable。
## 例如：EyeGuardProbe.snapshot_provider = func(): return {"player": {...}, "tiles": {...}}
var snapshot_provider: Callable

var _server: TCPServer
var _clients: Array[Dictionary] = []
var _web_elapsed := 0.0


func _ready() -> void:
	if web_enabled and OS.has_feature("web"):
		_publish_web()
	if http_enabled and not OS.has_feature("web"):
		_start_http()


func _process(delta: float) -> void:
	if web_enabled and OS.has_feature("web"):
		_web_elapsed += delta * 1000.0
		if _web_elapsed >= float(web_interval_ms):
			_web_elapsed = 0.0
			_publish_web()
	if _server != null:
		_poll_http(delta)


func _exit_tree() -> void:
	if _server != null:
		_server.stop()
		_server = null
	for entry in _clients:
		var peer := entry.get("peer") as StreamPeerTCP
		if peer != null:
			peer.disconnect_from_host()
	_clients.clear()


func snapshot() -> Dictionary:
	var data := {
		"eyeguard_bridge": _marker(),
		"scene": {
			"name": _scene_name(),
			"dimension": dimension,
		},
		"player": _default_player(),
	}
	if snapshot_provider.is_valid():
		var custom = snapshot_provider.call()
		if custom is Dictionary:
			for key in custom.keys():
				data[key] = custom[key]
			data["eyeguard_bridge"] = _marker()
	return data


func _marker() -> Dictionary:
	return {
		"contract": CONTRACT,
		"engine": ENGINE_ID,
		"version": BRIDGE_VERSION,
	}


func _scene_name() -> String:
	if scene_name != "":
		return scene_name
	var tree := get_tree()
	if tree != null and tree.current_scene != null:
		return tree.current_scene.name
	return "godot-scene"


func _default_player() -> Dictionary:
	var player := get_node_or_null(player_path)
	if player == null:
		return {}
	var visible := true
	var visible_value = player.get("visible")
	if visible_value is bool:
		visible = visible_value
	elif player.has_method("is_visible_in_tree"):
		visible = player.is_visible_in_tree()
	var position = null
	if player is Node3D:
		position = player.global_position
	elif player is Node2D:
		position = player.global_position
	elif player is Control:
		position = player.global_position
	if position == null:
		return {"visible": visible}
	if position is Vector3:
		return {"x": position.x, "y": position.y, "z": position.z, "visible": visible}
	return {"x": position.x, "y": position.y, "visible": visible}


func _publish_web() -> void:
	var payload := JSON.stringify(snapshot())
	var literal := JSON.stringify(payload)
	JavaScriptBridge.eval("window.__EYEGUARD_PROBE__ = JSON.parse(%s);" % literal, true)


func _start_http() -> void:
	_server = TCPServer.new()
	var listen_error := _server.listen(http_port, http_host)
	if listen_error != OK:
		push_warning("EyeGuard 探针端点监听失败（%s:%d）：%s" % [http_host, http_port, error_string(listen_error)])
		_server = null
		return
	print("EyeGuard Godot probe listening on http://%s:%d/probe" % [http_host, http_port])


func _poll_http(delta: float) -> void:
	while _server.is_connection_available():
		var peer := _server.take_connection()
		if peer != null:
			_clients.append({"peer": peer, "buffer": "", "age": 0.0})
	var index := _clients.size() - 1
	while index >= 0:
		var entry: Dictionary = _clients[index]
		var peer := entry.get("peer") as StreamPeerTCP
		if peer == null or peer.get_status() != StreamPeerTCP.STATUS_CONNECTED:
			_clients.remove_at(index)
			index -= 1
			continue
		entry["age"] = float(entry.get("age", 0.0)) + delta
		if float(entry["age"]) > 5.0:
			peer.disconnect_from_host()
			_clients.remove_at(index)
			index -= 1
			continue
		var available := peer.get_available_bytes()
		if available > 0:
			var result := peer.get_partial_data(available)
			if result[0] == OK:
				entry["buffer"] = String(entry.get("buffer", "")) + result[1].get_string_from_utf8()
		var buffer := String(entry.get("buffer", ""))
		if buffer.begins_with("GET ") and (buffer.contains("\r\n") or buffer.length() > 128):
			var first_line := buffer.split("\r\n", true, 1)[0]
			if first_line.begins_with("GET /probe"):
				_respond(peer, 200, "OK", JSON.stringify(snapshot()))
			else:
				_respond(peer, 404, "Not Found", JSON.stringify({"error": "not found"}))
			_clients.remove_at(index)
		index -= 1


func _respond(peer: StreamPeerTCP, status: int, reason: String, body: String) -> void:
	var bytes := body.to_utf8_buffer()
	var response := "HTTP/1.1 %d %s\r\nContent-Type: application/json; charset=utf-8\r\nContent-Length: %d\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n%s" % [status, reason, bytes.size(), body]
	peer.put_data(response.to_utf8_buffer())
	peer.disconnect_from_host()
