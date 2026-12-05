(() => {
  const params = new URLSearchParams(window.location.search);
  const banner = document.getElementById('status-banner');
  if (!banner) return;
  const bug = params.get('bug');
  if (bug !== 'flicker' && bug !== 'chroma' && bug !== 'subflicker') return;

  const fallbackHz = bug === 'chroma' ? 6 : bug === 'subflicker' ? 3 : 12;
  const hzParam = Number(params.get('hz') ?? fallbackHz);
  const hz = Number.isFinite(hzParam) && hzParam > 0 && hzParam <= 30 ? hzParam : fallbackHz;

  if (bug === 'subflicker') {
    // 亚块锚点：12×12 小块落在 10×6 网格的块 (1,3) 左上子格内。
    // 255 峰峰下块均值摆动约 2.9（低于块门限 4，留出抗锯齿膨胀余量），
    // 子块极值约 11.5（高于亚块门限 8）；频率取 3Hz，保证 CI 低帧率 screencast（≥16fps）仍有 ≥5 样本/周期
    const patch = document.createElement('div');
    patch.id = 'subflicker-patch';
    patch.style.cssText = 'position:fixed;left:152px;top:382px;width:12px;height:12px;z-index:10;pointer-events:none;';
    document.body.appendChild(patch);
    function tick(t) {
      const level = Math.round(128 + 127 * Math.sin((2 * Math.PI * hz * t) / 1000));
      patch.style.background = `rgb(${level}, ${level}, ${level})`;
      requestAnimationFrame(tick);
    }
    requestAnimationFrame(tick);
    return;
  }

  if (bug === 'flicker') {
    // 高对比度正弦，保证在 960 宽截图、块均值与低帧率下仍远超检测阈值。
    // acceptance-screencast 用 4Hz（本地约 60fps）；acceptance-video-evidence 用 1.2Hz——
    // CI screencast 实测可低至 14.5fps 且出帧带长停顿，高频正弦在停顿重采样下会失去周期占比
    const base = [128, 128, 128];
    function tick(t) {
      const offset = Math.round(60 * Math.sin((2 * Math.PI * hz * t) / 1000));
      banner.style.background = `rgb(${base[0] + offset}, ${base[1] + offset}, ${base[2] + offset})`;
      requestAnimationFrame(tick);
    }
    requestAnimationFrame(tick);
    return;
  }

  // 等亮度色闪：A(220,30,233) 与 B(30,170,11) 的 Y 都约 110，红↔绿换色相而不改亮度
  const colorA = [220, 30, 233];
  const colorB = [30, 170, 11];
  function tick(t) {
    const mix = (1 + Math.sin((2 * Math.PI * hz * t) / 1000)) / 2;
    const color = colorA.map((value, index) => Math.round(value + (colorB[index] - value) * mix));
    banner.style.background = `rgb(${color[0]}, ${color[1]}, ${color[2]})`;
    requestAnimationFrame(tick);
  }
  requestAnimationFrame(tick);
})();
