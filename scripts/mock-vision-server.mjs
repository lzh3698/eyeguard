import http from 'node:http';

const port = Number(process.env.MOCK_VISION_PORT ?? 5199);
const state = {
  a: 'pass',
  b: 'pass',
  requests: { a: 0, b: 0 },
  retried: { a: false, b: false },
  rateLimited: { a: false, b: false },
  last: null,
};

function summarizeRequest(body) {
  let images = 0;
  const texts = [];
  for (const message of body?.messages ?? []) {
    if (message.role === 'system') continue;
    if (typeof message.content === 'string') {
      texts.push(message.content);
      continue;
    }
    for (const part of message.content ?? []) {
      if (part?.type === 'image_url') images += 1;
      else if (typeof part?.text === 'string') texts.push(part.text);
    }
  }
  return { images, prompt: texts.join('\n') };
}

function resetCounters() {
  state.requests = { a: 0, b: 0 };
  state.retried = { a: false, b: false };
  state.rateLimited = { a: false, b: false };
}

function checkIdsFrom(body) {
  const ids = [];
  for (const message of body?.messages ?? []) {
    if (message.role !== 'user') continue;
    const text = Array.isArray(message.content)
      ? message.content.map((part) => (typeof part === 'string' ? part : part?.text ?? '')).join('\n')
      : String(message.content ?? '');
    for (const match of text.matchAll(/^- ([A-Za-z0-9_-]+):/gm)) ids.push(match[1]);
  }
  return ids.length > 0 ? [...new Set(ids)] : ['c1'];
}

function isTemporalAdvisoryRequest(body) {
  return extractSystemText(body).includes('时序观察员');
}

function temporalAdvisoryContent() {
  return JSON.stringify({
    checks: [{
      check_id: 'temporal-advisory',
      verdict: 'unknown',
      confidence: 0.6,
      issues: [{
        type: 'animation_artifact',
        severity: 'medium',
        description: '拼图第 2~4 格横幅区域出现周期性明暗变化',
        evidence_region: 'banner',
        suggestion: '人工复核该区域闪烁是否在真实设备上可见',
      }],
      summary: '拼图显示横幅区域存在周期性明暗变化（仅观察）',
    }],
    summary: 'mock temporal advisory',
  });
}

function contentFor(mode, ids) {
  if (mode === 'malformed') return '这不是 JSON，只是一段说明文字。';
  const checks = ids.map((id) => {
    if (mode === 'fail') {
      return {
        check_id: id,
        verdict: 'fail',
        confidence: 0.92,
        issues: [{
          type: 'missing_asset',
          severity: 'high',
          description: '主按钮右侧出现明显缺块，元素边界不完整',
          evidence_region: 'right panel',
          suggestion: '检查该区域元素渲染',
        }],
        summary: '检测到明显缺块',
      };
    }
    if (mode === 'unknown') {
      return {
        check_id: id,
        verdict: 'unknown',
        confidence: 0.2,
        issues: [],
        summary: '截图信息不足，无法判断',
      };
    }
    return {
      check_id: id,
      verdict: 'pass',
      confidence: 0.88,
      issues: [],
      summary: '检查项成立',
    };
  });
  return JSON.stringify({ checks, summary: `mock ${mode}` });
}

function extractSystemText(body) {
  for (const message of body?.messages ?? []) {
    if (message.role !== 'system') continue;
    if (typeof message.content === 'string') return message.content;
    if (Array.isArray(message.content)) {
      return message.content
        .map((part) => (typeof part === 'string' ? part : part?.text ?? ''))
        .join('\n');
    }
  }
  return '';
}

function isCriticRequest(body) {
  return extractSystemText(body).includes('界面评审员');
}

function criticContent(mode) {
  if (mode === 'malformed') return '这不是 JSON，只是一段评分说明。';
  if (mode === 'fail') {
    return JSON.stringify({
      layout_score: 2,
      aesthetic_score: 2,
      confidence: 0.9,
      issues: [{
        type: 'overlap',
        severity: 'high',
        description: '两个主按钮互相压住，右侧文字难以阅读',
        evidence_region: 'hero actions',
        suggestion: '调整按钮间距和层级',
      }],
      summary: '布局拥挤，按钮重叠',
    });
  }
  if (mode === 'top') {
    return JSON.stringify({
      layout_score: 5,
      aesthetic_score: 5,
      confidence: 0.9,
      issues: [],
      summary: '布局清晰，视觉统一',
    });
  }
  if (mode === 'low') {
    return JSON.stringify({
      layout_score: 2,
      aesthetic_score: 2,
      confidence: 0.9,
      issues: [{
        type: 'spacing',
        severity: 'medium',
        description: '内容区留白不均，按钮过于拥挤',
        evidence_region: 'main',
        suggestion: '统一间距节奏',
      }],
      summary: '整体拥挤',
    });
  }
  if (mode === 'unknown') {
    return JSON.stringify({
      layout_score: 3,
      aesthetic_score: 3,
      confidence: 0.1,
      issues: [],
      summary: '截图信息不足，只能给中间分',
    });
  }
  return JSON.stringify({
    layout_score: 4,
    aesthetic_score: 4,
    confidence: 0.9,
    issues: [],
    summary: '布局合理，界面整洁',
  });
}

function completion(mode, ids, critic, temporal) {
  return {
    id: 'mock-completion',
    object: 'chat.completion',
    created: Date.now(),
    model: 'mock-vision',
    choices: [{
      index: 0,
      message: {
        role: 'assistant',
        content: temporal ? temporalAdvisoryContent() : (critic ? criticContent(mode) : contentFor(mode, ids)),
      },
      finish_reason: 'stop',
    }],
    usage: { prompt_tokens: 1000, completion_tokens: 200, total_tokens: 1200 },
  };
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url ?? '/', `http://127.0.0.1:${port}`);

  if (req.method === 'GET' && url.pathname === '/health') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true }));
    return;
  }

  if (req.method === 'GET' && url.pathname === '/stats') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ...state, mode: undefined }));
    return;
  }

  if (req.method === 'GET' && url.pathname === '/last') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true, last: state.last }));
    return;
  }

  if (req.method === 'POST' && url.pathname === '/control') {
    let raw = '';
    req.on('data', (chunk) => { raw += chunk; });
    req.on('end', () => {
      try {
        const body = JSON.parse(raw || '{}');
        if (typeof body.a === 'string') state.a = body.a;
        if (typeof body.b === 'string') state.b = body.b;
        resetCounters();
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true, a: state.a, b: state.b }));
      } catch (error) {
        res.writeHead(400, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: error.message }));
      }
    });
    return;
  }

  const match = url.pathname.match(/^\/(a|b)\/chat\/completions$/);
  if (req.method === 'POST' && match) {
    const channel = match[1];
    let raw = '';
    req.on('data', (chunk) => { raw += chunk; });
    req.on('end', () => {
      state.requests[channel] += 1;
      let body = {};
      try {
        body = JSON.parse(raw || '{}');
      } catch {
        // 忽略解析失败，按默认检查项返回
      }
      const summary = summarizeRequest(body);
      const temporal = isTemporalAdvisoryRequest(body);
      state.last = {
        at: new Date().toISOString(),
        channel,
        images: summary.images,
        prompt: summary.prompt,
        critic: isCriticRequest(body),
        temporal,
      };
      const ids = checkIdsFrom(body);
      let mode = state[channel];
      if (mode === 'timeout') {
        setTimeout(() => {
          if (res.destroyed) return;
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify(completion('pass', ids, isCriticRequest(body), temporal)));
        }, 2500);
        return;
      }
      if (mode === 'error') {
        res.writeHead(500, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'mock upstream failure' } }));
        return;
      }
      if (mode === 'rate-limit-pass') {
        if (!state.rateLimited[channel]) {
          state.rateLimited[channel] = true;
          res.writeHead(429, {
            'content-type': 'application/json',
            'retry-after': '1',
          });
          res.end(JSON.stringify({ error: { message: 'mock rate limit' } }));
          return;
        }
        mode = 'pass';
      }
      if (mode === 'retry-pass') {
        if (!state.retried[channel]) {
          state.retried[channel] = true;
          mode = 'malformed';
        } else {
          mode = 'pass';
        }
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(completion(mode, ids, isCriticRequest(body), temporal)));
    });
    return;
  }

  res.writeHead(404, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ error: 'not found' }));
});

server.listen(port, '127.0.0.1', () => {
  console.log(`mock vision server listening on http://127.0.0.1:${port}`);
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => server.close(() => process.exit(0)));
}
