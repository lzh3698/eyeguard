(() => {
  const params = new URLSearchParams(window.location.search);
  const bug = params.get('bug') ?? 'none';
  // 高频端到端锚点用 ?hz= 指定注入频率（默认 8Hz 保持既有 raf/screencast 断言不变）；
  // step 通道用虚拟时间，不依赖 CI runner 的真实帧率。
  const hzParam = Number(params.get('hz'));
  const requestedHz = Number.isFinite(hzParam) && hzParam > 0 ? hzParam : null;
  const FLICKER_FREQ_HZ = requestedHz ?? 8;
  const FLICKER_AMPLITUDE = 6;
  const SHADOW_FRAME = 90;
  const RACE_AMPLITUDE = 12;
  const DRIFT_FIRST_MS = 1200;
  const DRIFT_STEP_MS = 800;
  const DRIFT_STEP_LIFT = 40;
  const DRIFT_LOCAL_FIRST_MS = 500;
  const DRIFT_LOCAL_RATE = 40;
  const DRIFT_LOCAL_MAX = 96;
  const MOVER_WIDTH = 96;
  const MOVER_STEP = 64;
  const SUBFLICKER_X = 516;
  const SUBFLICKER_Y = 271;
  const SUBFLICKER_SIZE = 24;
  // 3Hz 而非更高频：CI 实测 raf 通道最差约 23fps、screencast 可低至 14fps，
  // 3Hz 在 14fps 下仍有约 4.8 样本/周期，7Hz 在该帧率只剩约 2 样本/周期会混叠
  const SUBFLICKER_FREQ_HZ = 3;
  // 小块只覆盖块内一个子格（约 54%），峰值增亮约 24：块均值摆动约 3.2（<4 门限静默），子块极值约 13（≥8）
  const SUBFLICKER_ALPHA = 0.124;
  const CHROMA_FREQ_HZ = requestedHz ?? 8;
  // 等亮度双色：A(220,30,233) 与 B(30,170,11) 的 Y 都约 110，红↔绿互换而不改亮度
  const CHROMA_COLOR_A = [220, 30, 233];
  const CHROMA_COLOR_B = [30, 170, 11];
  const SCRIPT_SHADOW_FROM = 60;
  const SCRIPT_SHADOW_TO = 120;

  const canvas = document.getElementById('stage');
  const ctx = canvas.getContext('2d');
  const hud = document.getElementById('hud');
  if (bug === 'flicker') {
    hud.textContent = `注入缺陷：天花板 ${FLICKER_FREQ_HZ}Hz 微闪（±6 亮度）`;
  } else if (bug === 'shadow') {
    hud.textContent = '注入缺陷：第 90 帧掠过单帧小阴影';
  } else if (bug === 'race') {
    hud.textContent = '注入缺陷：渲染顺序竞争（每帧未播种随机亮度）';
  } else if (bug === 'drift') {
    hud.textContent = '合法动态：全局曝光分档过渡（场景过渡，不应告警）';
  } else if (bug === 'drift_local') {
    hud.textContent = '注入缺陷：台灯区域缓慢变亮（局部漂移，约 40/秒）';
  } else if (bug === 'chroma') {
    hud.textContent = `注入缺陷：台灯区域等亮度红↔绿色闪（${CHROMA_FREQ_HZ}Hz，亮度不变）`;
  } else if (bug === 'mover') {
    hud.textContent = '合法动态：高亮方块水平快速扫过（运动，不应告警）';
  } else if (bug === 'subflicker') {
    hud.textContent = '注入缺陷：小块 3Hz 微闪（块均值稳定，子块极值可测）';
  } else if (bug === 'script') {
    hud.textContent = '剧本模式：第 60–120 帧渲染阴影（剧本断言取证）';
  } else {
    hud.textContent = '正常房间（未注入缺陷）';
  }

  const W = 640;
  const H = 400;
  const CEILING_H = 90;
  let frameIndex = 0;

  function drawRoom(flickerOffset) {
    const lift = Math.round(flickerOffset);
    ctx.fillStyle = `rgb(${92 + lift},${96 + lift},${106 + lift})`;
    ctx.fillRect(0, 0, W, CEILING_H);

    ctx.fillStyle = 'rgb(224,216,190)';
    ctx.fillRect(292, 58, 56, 16);
    ctx.fillStyle = 'rgb(198,192,168)';
    ctx.beginPath();
    ctx.ellipse(320, 78, 44, 10, 0, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = 'rgb(58,62,70)';
    ctx.fillRect(0, CEILING_H, W, 210);

    ctx.fillStyle = 'rgb(48,51,58)';
    ctx.fillRect(0, CEILING_H, 36, 210);
    ctx.fillRect(W - 36, CEILING_H, 36, 210);
    ctx.fillStyle = 'rgb(52,55,63)';
    ctx.fillRect(36, CEILING_H, 6, 210);
    ctx.fillRect(W - 42, CEILING_H, 6, 210);

    ctx.fillStyle = 'rgb(44,46,52)';
    ctx.fillRect(0, 300, W, 100);
    ctx.strokeStyle = 'rgb(56,58,66)';
    ctx.lineWidth = 2;
    for (const y of [320, 346, 376]) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(W, y);
      ctx.stroke();
    }
    for (const x of [140, 320, 500]) {
      ctx.beginPath();
      ctx.moveTo(x, 300);
      ctx.lineTo(x + (x - 320) * 0.55, 400);
      ctx.stroke();
    }

    ctx.fillStyle = 'rgb(26,28,33)';
    ctx.fillRect(70, 130, 150, 110);
    ctx.fillStyle = 'rgb(104,136,164)';
    ctx.fillRect(76, 136, 138, 98);
    ctx.fillStyle = 'rgb(80,84,92)';
    ctx.fillRect(64, 238, 162, 8);
    ctx.fillStyle = 'rgb(70,74,82)';
    ctx.fillRect(143, 136, 4, 98);
    ctx.fillRect(76, 181, 138, 4);

    ctx.fillStyle = 'rgb(66,58,66)';
    ctx.beginPath();
    ctx.ellipse(260, 352, 120, 26, 0, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = 'rgb(104,78,56)';
    ctx.fillRect(380, 250, 190, 14);
    ctx.fillStyle = 'rgb(120,92,66)';
    ctx.fillRect(380, 250, 190, 4);
    ctx.fillStyle = 'rgb(84,62,44)';
    ctx.fillRect(390, 264, 10, 36);
    ctx.fillRect(550, 264, 10, 36);

    ctx.fillStyle = 'rgb(206,206,210)';
    ctx.fillRect(420, 234, 26, 16);
    ctx.fillStyle = 'rgb(112,148,96)';
    ctx.beginPath();
    ctx.ellipse(433, 226, 16, 12, 0, 0, Math.PI * 2);
    ctx.fill();
  }

  function drawShadow() {
    ctx.fillStyle = 'rgba(0,0,0,0.6)';
    ctx.beginPath();
    ctx.ellipse(480, 233, 52, 26, 0, 0, Math.PI * 2);
    ctx.fill();
  }

  function drawMover() {
    const x = ((frameIndex * MOVER_STEP) % (W + MOVER_WIDTH)) - MOVER_WIDTH;
    ctx.fillStyle = 'rgb(214,214,218)';
    ctx.fillRect(x, 140, MOVER_WIDTH, 120);
  }

  function render(timestamp) {
    frameIndex += 1;
    let offset = 0;
    if (bug === 'flicker') {
      offset = FLICKER_AMPLITUDE * Math.sin((2 * Math.PI * FLICKER_FREQ_HZ * timestamp) / 1000);
    } else if (bug === 'race') {
      offset = (Math.random() * 2 - 1) * RACE_AMPLITUDE;
    }
    drawRoom(offset);
    if (bug === 'drift') {
      const level = Math.min(3, Math.max(0, Math.floor((timestamp - DRIFT_FIRST_MS) / DRIFT_STEP_MS)));
      const lift = DRIFT_STEP_LIFT * level;
      if (lift > 0) {
        ctx.fillStyle = `rgba(255,255,255,${Math.min(1, lift / 255)})`;
        ctx.fillRect(0, 0, W, H);
      }
    }
    if (bug === 'drift_local') {
      const lift = Math.min(DRIFT_LOCAL_MAX, Math.max(0, ((timestamp - DRIFT_LOCAL_FIRST_MS) / 1000) * DRIFT_LOCAL_RATE));
      if (lift > 0) {
        ctx.fillStyle = `rgba(255,255,255,${Math.min(1, lift / 255)})`;
        ctx.fillRect(386, 202, 60, 62);
      }
    }
    if (bug === 'chroma') {
      const mix = (1 + Math.sin((2 * Math.PI * CHROMA_FREQ_HZ * timestamp) / 1000)) / 2;
      const color = CHROMA_COLOR_A.map((value, index) => Math.round(value + (CHROMA_COLOR_B[index] - value) * mix));
      ctx.fillStyle = `rgb(${color[0]},${color[1]},${color[2]})`;
      ctx.fillRect(386, 202, 60, 62);
    }
    if (bug === 'mover') drawMover();
    if (bug === 'subflicker') {
      const mix = (1 + Math.sin((2 * Math.PI * SUBFLICKER_FREQ_HZ * timestamp) / 1000)) / 2;
      ctx.fillStyle = `rgba(255,255,255,${(SUBFLICKER_ALPHA * mix).toFixed(4)})`;
      ctx.fillRect(SUBFLICKER_X, SUBFLICKER_Y, SUBFLICKER_SIZE, SUBFLICKER_SIZE);
    }
    if (bug === 'shadow' && frameIndex === SHADOW_FRAME) drawShadow();
    if (bug === 'script' && frameIndex >= SCRIPT_SHADOW_FROM && frameIndex <= SCRIPT_SHADOW_TO) drawShadow();
    window.requestAnimationFrame(render);
  }

  window.__EYEGUARD_PROBE__ = () => ({
    frame: frameIndex,
    shadow: {
      active: bug === 'script' && frameIndex >= SCRIPT_SHADOW_FROM && frameIndex <= SCRIPT_SHADOW_TO ? 1 : 0,
    },
  });

  window.requestAnimationFrame(render);
})();
