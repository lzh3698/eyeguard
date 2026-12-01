(() => {
  const params = new URLSearchParams(window.location.search);
  const bug = params.get('bug') ?? 'none';
  const JITTER_FREQ_HZ = 9;
  const JITTER_INTENSITY = 0.06;
  const JITTER_SHADOW = 0.012;

  const glow = document.getElementById('glow');
  const shadow = document.getElementById('shadow');
  const hud = document.getElementById('hud');
  hud.textContent = bug === 'jitter'
    ? '注入缺陷：光照强度 9Hz 抖动 ±0.06、阴影浓度 ±0.012'
    : '正常场景（未注入参数抖动）';

  const base = { intensity: 0.82, ambient: 0.35, opacity: 0.4 };
  const probe = {
    scene: { name: 'lighting-room' },
    player: { x: 0, y: 1.6, z: 4.2, visible: true },
    lighting: { intensity: base.intensity, ambient: base.ambient },
    shadows: { enabled: true, opacity: base.opacity },
  };
  window.__EYEGUARD_PROBE__ = probe;

  const halfPeriodMs = 1000 / (2 * JITTER_FREQ_HZ);

  function render() {
    if (bug === 'jitter') {
      const sign = Math.floor(performance.now() / halfPeriodMs) % 2 === 0 ? 1 : -1;
      probe.lighting.intensity = base.intensity + sign * JITTER_INTENSITY;
      probe.shadows.opacity = base.opacity + sign * JITTER_SHADOW;
    }
    glow.style.opacity = probe.lighting.intensity.toFixed(3);
    glow.style.transform = `scale(${(0.92 + probe.lighting.intensity * 0.12).toFixed(3)})`;
    shadow.style.opacity = (probe.shadows.opacity * 1.4).toFixed(3);
    requestAnimationFrame(render);
  }
  requestAnimationFrame(render);
})();
