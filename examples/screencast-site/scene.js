(() => {
  const params = new URLSearchParams(window.location.search);
  const banner = document.getElementById('status-banner');
  if (!banner) return;
  if (params.get('bug') !== 'flicker') return;

  const hzParam = Number(params.get('hz') ?? 12);
  const hz = Number.isFinite(hzParam) && hzParam > 0 && hzParam <= 30 ? hzParam : 12;
  const base = [96, 104, 118];
  function tick(t) {
    const offset = Math.round(7 * Math.sin((2 * Math.PI * hz * t) / 1000));
    banner.style.background = `rgb(${base[0] + offset}, ${base[1] + offset}, ${base[2] + offset})`;
    requestAnimationFrame(tick);
  }
  requestAnimationFrame(tick);
})();
