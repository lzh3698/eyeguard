import http from 'node:http';

const port = Number(process.env.MOCK_VLM_PORT ?? 5207);
const successTargets = ['n2', 'n4', 'n0'];
const state = {
  mode: 'success',
  calls: 0,
  retried: false,
};

function reset() {
  state.calls = 0;
  state.retried = false;
}

function textOf(body) {
  const parts = [];
  for (const message of body?.messages ?? []) {
    if (typeof message.content === 'string') {
      parts.push(message.content);
    } else if (Array.isArray(message.content)) {
      for (const part of message.content) {
        if (typeof part === 'string') parts.push(part);
        else if (typeof part?.text === 'string') parts.push(part.text);
      }
    }
  }
  return parts.join('\n');
}

function currentNode(body) {
  const match = textOf(body).match(/当前节点：(\S+)/);
  return match?.[1] ?? 'n0';
}

function jsonContent(payload) {
  return JSON.stringify(payload);
}

function contentFor(mode) {
  switch (mode) {
    case 'invalid':
      return jsonContent({ thought: '先去看看右上角的区域', target_node: 'n99', done: false });
    case 'unreachable':
      return jsonContent({ thought: '尝试前往孤立区域', target_node: 'iso', done: false });
    case 'wall':
      return jsonContent({ thought: '穿过右侧通道前往 n3', target_node: 'n3', done: false });
    case 'done':
      return jsonContent({ thought: '主要区域已经覆盖，结束探索', done: true });
    default:
      return null;
  }
}

function successContent(body, index) {
  if (index >= successTargets.length) {
    return jsonContent({ thought: '主要区域已经覆盖，结束探索', done: true });
  }
  const target = successTargets[index];
  return jsonContent({
    thought: `第 ${index + 1} 个目标是 ${target}，扩大画面覆盖`,
    target_node: target,
    done: false,
  });
}

function completion(content) {
  return {
    id: 'mock-vlm-completion',
    object: 'chat.completion',
    created: Date.now(),
    model: 'mock-vlm',
    choices: [{
      index: 0,
      message: { role: 'assistant', content },
      finish_reason: 'stop',
    }],
    usage: { prompt_tokens: 1200, completion_tokens: 40, total_tokens: 1240 },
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
    res.end(JSON.stringify({ mode: state.mode, calls: state.calls, retried: state.retried }));
    return;
  }

  if (req.method === 'POST' && url.pathname === '/control') {
    let raw = '';
    req.on('data', (chunk) => { raw += chunk; });
    req.on('end', () => {
      try {
        const body = JSON.parse(raw || '{}');
        if (typeof body.mode === 'string' && body.mode.trim() !== '') {
          state.mode = body.mode.trim();
        }
        reset();
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true, mode: state.mode }));
      } catch (error) {
        res.writeHead(400, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: error.message }));
      }
    });
    return;
  }

  if (req.method === 'POST' && url.pathname === '/v1/chat/completions') {
    let raw = '';
    req.on('data', (chunk) => { raw += chunk; });
    req.on('end', () => {
      state.calls += 1;
      const index = state.calls - 1;
      let body = {};
      try {
        body = JSON.parse(raw || '{}');
      } catch {
        // 请求体解析失败时仍按当前模式返回，便于验证解析容错
      }
      if (state.mode === 'error') {
        res.writeHead(500, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'mock vlm upstream failure' } }));
        return;
      }
      if (state.mode === 'malformed') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify(completion('这不是 JSON，只是一段游历说明。')));
        return;
      }
      if (state.mode === 'retry-pass') {
        if (!state.retried) {
          state.retried = true;
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify(completion('第一次输出不是 JSON。')));
          return;
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify(completion(jsonContent({
          thought: `从 ${currentNode(body)} 前往 n2`,
          target_node: 'n2',
          done: false,
        }))));
        return;
      }
      const fixed = contentFor(state.mode);
      const content = fixed ?? successContent(body, index);
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(completion(content)));
    });
    return;
  }

  res.writeHead(404, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ error: 'not found' }));
});

server.listen(port, '127.0.0.1', () => {
  console.log(`mock vlm server listening on http://127.0.0.1:${port}`);
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => server.close(() => process.exit(0)));
}
