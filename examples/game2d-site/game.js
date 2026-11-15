(function () {
  const GRID = [
    [1, 0, 1, 1, 1, 1],
    [1, 1, 1, 1, 1, 1],
    [1, 1, 1, 0, 1, 1],
    [1, 1, 1, 1, 1, 1],
  ];
  const COLS = GRID[0].length;
  const ROWS = GRID.length;
  const CELL = 60;
  const params = new URLSearchParams(location.search);
  const bug = params.get('bug') ?? '';

  const state = { col: 0, row: 0, moves: 0 };
  const canvas = document.getElementById('board');
  const ctx = canvas.getContext('2d');
  const hud = document.getElementById('hud');
  const badge = document.getElementById('bug-badge');

  const KEY_DIR = {
    ArrowUp: [0, -1],
    ArrowDown: [0, 1],
    ArrowLeft: [-1, 0],
    ArrowRight: [1, 0],
  };

  function snapshot() {
    return {
      player: { col: state.col, row: state.row, moves: state.moves, visible: true },
      tiles: { cols: COLS, rows: ROWS, walkable: GRID.map((row) => row.map((cell) => cell === 1)) },
      scene: { bug: bug || 'none' },
    };
  }

  function draw() {
    for (let row = 0; row < ROWS; row += 1) {
      for (let col = 0; col < COLS; col += 1) {
        ctx.fillStyle = GRID[row][col] === 1 ? '#cfe0c3' : '#5e6f5d';
        ctx.fillRect(col * CELL, row * CELL, CELL, CELL);
        ctx.strokeStyle = '#fffdf7';
        ctx.lineWidth = 2;
        ctx.strokeRect(col * CELL + 1, row * CELL + 1, CELL - 2, CELL - 2);
      }
    }
    const x = state.col * CELL + CELL / 2;
    const y = state.row * CELL + CELL / 2;
    ctx.beginPath();
    ctx.fillStyle = '#d2691e';
    ctx.arc(Math.max(-30, Math.min(COLS * CELL + 30, x)), y, CELL * 0.3, 0, Math.PI * 2);
    ctx.fill();
  }

  function sync() {
    window.__EYEGUARD_PROBE__ = snapshot();
    hud.textContent = `角色：(${state.col}, ${state.row}) · 步数 ${state.moves}`;
    if (bug) {
      badge.hidden = false;
      badge.textContent = `注入 bug：${bug}`;
    }
    draw();
  }

  document.addEventListener('keydown', (event) => {
    const delta = KEY_DIR[event.key];
    if (!delta) return;
    event.preventDefault();
    if (bug === 'stuck') return;

    const next = { col: state.col + delta[0], row: state.row + delta[1] };
    const inMap = next.col >= 0 && next.row >= 0 && next.col < COLS && next.row < ROWS;
    if (!inMap) return;
    if (bug !== 'wall' && GRID[next.row][next.col] !== 1) return;

    state.col = next.col;
    state.row = next.row;
    state.moves += 1;
    if (bug === 'oob') state.col = COLS + 1;
    sync();
  });

  sync();
})();
