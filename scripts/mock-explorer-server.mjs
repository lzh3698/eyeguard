import http from 'node:http';

const port = Number(process.env.MOCK_EXPLORER_PORT ?? 5201);
const state = {
  mode: 'happy',
  requests: 0,
  malformedSent: false,
  lastUrl: '',
  lastAction: '',
  strategyHints: 0,
  strategyHintTexts: [],
  strategyRequests: 0,
};

function extractStrategyHints(text) {
  const section = /跨项目探索经验[^\n]*\n([\s\S]*?)\n\n历史动作：/.exec(text)?.[1] ?? '';
  return section
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.startsWith('- '))
    .map((line) => line.slice(2));
}

function extractUserText(body) {
  const chunks = [];
  for (const message of body?.messages ?? []) {
    if (message.role !== 'user') continue;
    const content = message.content;
    if (Array.isArray(content)) {
      for (const part of content) {
        if (typeof part === 'string') chunks.push(part);
        else if (part && typeof part.text === 'string') chunks.push(part.text);
      }
    } else if (typeof content === 'string') {
      chunks.push(content);
    }
  }
  return chunks.join('\n');
}

function extractSystemText(body) {
  const chunks = [];
  for (const message of body?.messages ?? []) {
    if (message.role !== 'system') continue;
    if (typeof message.content === 'string') chunks.push(message.content);
  }
  return chunks.join('\n');
}

function hypothesisResponse(text) {
  if (!text.includes('selector=#btn-coupon')) return { hypotheses: [] };
  return {
    hypotheses: [{
      title: '重复领取新客券',
      reason: '领券按钮带延迟回调，快速双击可能重复计数',
      actions: [
        { type: 'dblclick', selector: '#btn-coupon' },
        { type: 'wait', ms: 400 },
      ],
    }],
  };
}

function parsePrompt(text) {
  const url = text.match(/当前 URL：(.+)/)?.[1]?.trim() ?? '';
  const selectors = new Set([...text.matchAll(/selector=(\S+)/g)].map((match) => match[1]));
  const findings = /已记录缺陷：\n([\s\S]*?)\n\n请决定下一步动作/.exec(text)?.[1] ?? '';
  const history = /历史动作：\n([\s\S]*?)\n\n已记录缺陷/.exec(text)?.[1] ?? '';
  return { url, selectors, findings, history, text };
}

function labelFor(pathname) {
  if (pathname === '/' || pathname === '/index.html') return '首页';
  if (pathname === '/products.html') return '商品列表';
  if (pathname === '/product.html') return '商品详情';
  if (pathname === '/cart.html') return '购物车';
  if (pathname === '/checkout.html') return '结算页';
  return '未知页面';
}

function happyAction(pathname, text, selectors) {
  const has = (selector) => selectors.has(selector);
  const click = (selector) => (has(selector)
    ? { type: 'click', selector }
    : { type: 'finish' });

  if (pathname === '/' || pathname === '/index.html') {
    return { action: click('#nav-products'), state_label: '首页' };
  }
  if (pathname === '/products.html') {
    return { action: click('#detail-a'), state_label: '商品列表' };
  }
  if (pathname === '/product.html') {
    const added = /name="已加入购物车"/.test(text);
    if (!added && has('#btn-add-cart')) {
      return { action: { type: 'click', selector: '#btn-add-cart' }, state_label: '商品详情' };
    }
    return { action: click('#nav-cart'), state_label: '商品详情' };
  }
  if (pathname === '/cart.html') {
    return { action: click('#btn-checkout'), state_label: '购物车' };
  }
  return { action: { type: 'finish' }, state_label: '结算页' };
}

function planDesktop(mode, prompt) {
  const { selectors, history, text } = parsePrompt(prompt);
  const windowTitle = text.match(/当前窗口：(.+)/)?.[1]?.trim() ?? '';
  const has = (selector) => selectors.has(selector);
  const filled = (selector) => history.includes(`填写 ${selector}`);
  const clicked = (selector) => history.includes(`点击 ${selector}`);
  const finish = (stateLabel) => ({ action: { type: 'finish' }, state_label: stateLabel });

  if (!windowTitle.includes('EyeGuard Desktop Explore Demo')) {
    return finish('未知窗口');
  }

  if (!filled('nameBox') && has('nameBox')) {
    return { action: { type: 'fill', selector: 'nameBox', value: '火眼' }, state_label: '主界面' };
  }
  if (!clicked('saveButton') && has('saveButton')) {
    return {
      action: { type: 'click', selector: 'saveButton' },
      state_label: '主界面',
      findings: [{
        type: 'visual_issue',
        severity: 'low',
        description: '保存按钮与导出按钮间距偏小，主次操作视觉区分不足',
        evidence_region: 'action buttons',
        suggestion: '拉开按钮间距并强化主按钮样式',
      }],
    };
  }
  if (!clicked('deadButton') && has('deadButton')) {
    return { action: { type: 'click', selector: 'deadButton' }, state_label: '保存成功' };
  }
  if (mode === 'desktop-error' && !clicked('errorButton') && has('errorButton')) {
    return { action: { type: 'click', selector: 'errorButton' }, state_label: '保存成功' };
  }
  return finish(mode === 'desktop-error' ? '错误提示' : '保存成功');
}

function plan(mode, prompt) {
  const { url, selectors, findings, history, text } = parsePrompt(prompt);
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return { action: { type: 'finish' }, state_label: '未知页面' };
  }
  const pathname = parsed.pathname;
  const origin = parsed.origin;
  const has = (selector) => selectors.has(selector);
  const click = (selector) => (has(selector)
    ? { type: 'click', selector }
    : { type: 'finish' });
  const stateLabel = labelFor(pathname);
  const finish = (extra = {}) => ({ action: { type: 'finish' }, state_label: stateLabel, ...extra });

  const effective = mode === 'malformed' ? 'happy' : mode;

  if (effective === 'chaos') {
    return finish();
  }

  if (effective === 'dead') {
    if ((pathname === '/' || pathname === '/index.html')
      && !findings.includes('dead_button')
      && !history.includes('分享小店')) {
      return { action: click('#btn-share'), state_label: '首页' };
    }
    return happyAction(pathname, text, selectors);
  }

  if (effective === 'console') {
    if (pathname === '/checkout.html') {
      if (findings.includes('console_error') || history.includes('提交订单')) return finish();
      return { action: click('#btn-submit'), state_label: '结算页' };
    }
    return happyAction(pathname, text, selectors);
  }

  if (effective === 'form') {
    if (pathname === '/checkout.html') {
      if (!history.includes('填写 #input-name') && has('#input-name')) {
        return {
          action: { type: 'fill', selector: '#input-name', value: '张三（策略演示）' },
          state_label: '结算页',
        };
      }
      if (!history.includes('填写 #input-phone') && has('#input-phone')) {
        return {
          action: { type: 'fill', selector: '#input-phone', value: '13800000000' },
          state_label: '结算页',
        };
      }
      if (!history.includes('点击 #btn-submit') && has('#btn-submit')) {
        return { action: { type: 'click', selector: '#btn-submit' }, state_label: '结算页' };
      }
      return { action: { type: 'finish' }, state_label: '订单已提交' };
    }
    return happyAction(pathname, text, selectors);
  }

  if (effective === 'overflow') {
    if (pathname === '/cart.html' && !parsed.search.includes('bug=overflow')) {
      return {
        action: { type: 'goto', url: `${origin}/cart.html?bug=overflow` },
        state_label: '购物车',
      };
    }
    return happyAction(pathname, text, selectors);
  }

  if (effective === 'visual') {
    const result = happyAction(pathname, text, selectors);
    if (/当前是第 1 步。/.test(text)) {
      result.findings = [{
        type: 'visual_issue',
        severity: 'medium',
        description: '首页主操作按钮与分享按钮间距过小，视觉层次不清',
        evidence_region: 'hero actions',
        suggestion: '增加按钮间距，突出主操作',
      }];
    }
    return result;
  }

  return happyAction(pathname, text, selectors);
}

function completion(content) {
  return {
    id: 'mock-explorer-completion',
    object: 'chat.completion',
    created: Date.now(),
    model: 'mock-explorer',
    choices: [{
      index: 0,
      message: { role: 'assistant', content },
      finish_reason: 'stop',
    }],
    usage: { prompt_tokens: 800, completion_tokens: 120, total_tokens: 920 },
  };
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url ?? '/', `http://127.0.0.1:${port}`);
  const pathname = url.pathname.replace(/^\/v1(?=\/)/, '');

  if (req.method === 'GET' && pathname === '/health') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true }));
    return;
  }

  if (req.method === 'GET' && pathname === '/stats') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({
      mode: state.mode,
      requests: state.requests,
      last_url: state.lastUrl,
      last_action: state.lastAction,
      strategy_hints: state.strategyHints,
      strategy_hint_texts: state.strategyHintTexts,
      strategy_requests: state.strategyRequests,
    }));
    return;
  }

  if (req.method === 'POST' && pathname === '/control') {
    let raw = '';
    req.on('data', (chunk) => { raw += chunk; });
    req.on('end', () => {
      try {
        const body = JSON.parse(raw || '{}');
        if (typeof body.mode === 'string') state.mode = body.mode;
        state.requests = 0;
        state.malformedSent = false;
        state.lastUrl = '';
        state.lastAction = '';
        state.strategyHints = 0;
        state.strategyHintTexts = [];
        state.strategyRequests = 0;
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true, mode: state.mode }));
      } catch (error) {
        res.writeHead(400, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: error.message }));
      }
    });
    return;
  }

  if (req.method === 'POST' && pathname === '/chat/completions') {
    let raw = '';
    req.on('data', (chunk) => { raw += chunk; });
    req.on('end', () => {
      state.requests += 1;
      let body = {};
      try {
        body = JSON.parse(raw || '{}');
      } catch {
        // 解析失败时按默认场景返回
      }
      const text = extractUserText(body);
      const strategyHints = extractStrategyHints(text);
      state.strategyHints = strategyHints.length;
      state.strategyHintTexts = strategyHints;
      if (strategyHints.length > 0) state.strategyRequests += 1;
      state.lastUrl = text.match(/当前 URL：(.+)/)?.[1]?.trim()
        ?? text.match(/当前窗口：(.+)/)?.[1]?.trim()
        ?? '';
      const isDesktop = extractSystemText(body).includes('Windows 桌面应用自主探索决策器');

      if (extractSystemText(body).includes('混沌假设生成器')) {
        state.lastAction = 'chaos-hypothesis';
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify(completion(JSON.stringify(hypothesisResponse(text)))));
        return;
      }

      if (state.mode === 'malformed' && !state.malformedSent) {
        state.malformedSent = true;
        state.lastAction = 'malformed';
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify(completion('这一行不是 JSON，用于验证解析失败后的重试。')));
        return;
      }

      const result = isDesktop ? planDesktop(state.mode, text) : plan(state.mode, text);
      state.lastAction = JSON.stringify(result.action);
      const payload = {
        thought: `mock ${state.mode}：${state.lastUrl}`,
        state_label: result.state_label,
        expectation: '页面按预期响应',
        action: result.action,
        findings: result.findings ?? [],
      };
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(completion(JSON.stringify(payload))));
    });
    return;
  }

  res.writeHead(404, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ error: 'not found' }));
});

server.listen(port, '127.0.0.1', () => {
  console.log(`mock explorer server listening on http://127.0.0.1:${port}`);
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => server.close(() => process.exit(0)));
}
