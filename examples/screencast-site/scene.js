(() => {
  const params = new URLSearchParams(window.location.search);
  const banner = document.getElementById('status-banner');
  if (!banner) return;
  if (params.get('bug') !== 'flicker') return;

  const base = [96, 104, 118];
  function tick(t) {
    const offset = Math.round(7 * Math.sin((2 * Math.PI * 12 * t) / 1000));
    banner.style.background = `rgb(${base[0] + offset}, ${base[1] + offset}, ${base[2] + offset})`;
    requestAnimationFrame(tick);
  }
  requestAnimationFrame(tick);
})();
