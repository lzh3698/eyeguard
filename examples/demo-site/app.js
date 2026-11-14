(() => {
  const params = new URLSearchParams(window.location.search);

  if (params.get('theme') === 'alt') {
    document.documentElement.dataset.theme = 'alt';
  }

  if (params.get('console') === '1') {
    setTimeout(() => {
      console.error('[demo] 这是一条故意触发的控制台错误');
    }, 60);
  }

  if (params.get('pageerror') === '1') {
    setTimeout(() => {
      throw new Error('[demo] 故意触发的未捕获异常');
    }, 60);
  }

  if (params.get('missing') === '1') {
    const img = new Image();
    img.src = 'assets/not-exist.png';
    img.alt = '';
    img.hidden = true;
    document.body.appendChild(img);
  }

  const cta = document.querySelector('#cta');
  const ctaResult = document.querySelector('#cta-result');
  cta?.addEventListener('click', (event) => {
    event.preventDefault();
    if (ctaResult) ctaResult.hidden = false;
  });

  const form = document.querySelector('#subscribe-form');
  const formStatus = document.querySelector('#form-status');
  form?.addEventListener('submit', (event) => {
    event.preventDefault();
    if (formStatus) formStatus.hidden = false;
  });
})();
