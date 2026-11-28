extends Node2D

const COLS := 6
const ROWS := 4
const TILE_SIZE := 56
const GRID_ORIGIN := Vector2(312, 260)
const WALKABLE: Array = [
	[true, true, true, true, true, true],
	[true, true, false, false, true, true],
	[true, true, false, false, true, true],
	[true, true, true, true, true, true],
]

var player_cell := Vector2i(1, 1)
var status_label: Label
var board: Node2D

func _ready() -> void:
	EyeGuardProbe.dimension = "2d"
	EyeGuardProbe.snapshot_provider = _probe_snapshot

	var background := ColorRect.new()
	background.color = Color(0.055, 0.075, 0.12)
	background.size = get_viewport_rect().size
	add_child(background)

	var panel := PanelContainer.new()
	panel.position = Vector2(120, 60)
	panel.size = Vector2(720, 520)
	var panel_style := StyleBoxFlat.new()
	panel_style.bg_color = Color(0.095, 0.13, 0.2)
	panel_style.border_color = Color(0.18, 0.55, 0.78)
	panel_style.set_border_width_all(2)
	panel_style.set_corner_radius_all(18)
	panel.add_theme_stylebox_override("panel", panel_style)
	add_child(panel)

	var title := Label.new()
	title.text = "EyeGuard · Godot Real Project"
	title.position = Vector2(160, 88)
	title.add_theme_font_size_override("font_size", 34)
	title.add_theme_color_override("font_color", Color(0.9, 0.96, 1))
	add_child(title)

	var subtitle := Label.new()
	subtitle.text = "Godot 4.7.2 / OpenGL Compatibility / 2D Native Probe"
	subtitle.position = Vector2(162, 140)
	subtitle.add_theme_font_size_override("font_size", 19)
	subtitle.add_theme_color_override("font_color", Color(0.55, 0.75, 0.9))
	add_child(subtitle)

	status_label = Label.new()
	status_label.text = "Status: arrow keys move the player; EyeGuard reads the live HTTP snapshot"
	status_label.position = Vector2(162, 190)
	status_label.add_theme_font_size_override("font_size", 18)
	status_label.add_theme_color_override("font_color", Color(0.55, 0.95, 0.72))
	add_child(status_label)

	var button := Button.new()
	button.text = "Run Check"
	button.position = Vector2(370, 500)
	button.size = Vector2(220, 54)
	button.add_theme_font_size_override("font_size", 21)
	button.pressed.connect(func() -> void:
		status_label.text = "Status: check complete, bridge endpoint online"
	)
	add_child(button)

	board = Node2D.new()
	board.draw.connect(_draw_board)
	add_child(board)
	board.queue_redraw()
	print("EYEGUARD_GODOT_READY")

func _draw_board() -> void:
	for row in ROWS:
		for col in COLS:
			var cell := Rect2(
				GRID_ORIGIN + Vector2(col, row) * TILE_SIZE,
				Vector2(TILE_SIZE - 4, TILE_SIZE - 4),
			)
			var color := Color(0.16, 0.31, 0.34) if WALKABLE[row][col] else Color(0.22, 0.16, 0.2)
			board.draw_rect(cell, color)
	var player_center := GRID_ORIGIN + Vector2(player_cell) * TILE_SIZE + Vector2(TILE_SIZE / 2.0, TILE_SIZE / 2.0)
	board.draw_circle(player_center, 17, Color(0.98, 0.74, 0.25))

func _unhandled_input(event: InputEvent) -> void:
	if event is not InputEventKey or not event.pressed or event.echo:
		return
	var direction := Vector2i.ZERO
	match event.keycode:
		KEY_UP:
			direction = Vector2i(0, -1)
		KEY_DOWN:
			direction = Vector2i(0, 1)
		KEY_LEFT:
			direction = Vector2i(-1, 0)
		KEY_RIGHT:
			direction = Vector2i(1, 0)
	var next_cell := player_cell + direction
	if (
		next_cell.x >= 0
		and next_cell.x < COLS
		and next_cell.y >= 0
		and next_cell.y < ROWS
		and WALKABLE[next_cell.y][next_cell.x]
	):
		player_cell = next_cell
		board.queue_redraw()

func _probe_snapshot() -> Dictionary:
	return {
		"player": {
			"col": player_cell.x,
			"row": player_cell.y,
			"visible": true,
		},
		"tiles": {
			"cols": COLS,
			"rows": ROWS,
			"walkable": WALKABLE.duplicate(true),
		},
	}
