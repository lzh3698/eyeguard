import http from 'node:http';

const port = Number(process.env.MOCK_CAUSAL_PORT ?? 5332);
const state = {
  mode: 'api',
  requests: 0,
  lastSeam: '',
  lastHypotheses: 0,
  lastEvidence: [],
};

const PREFERRED_SEAM = {
  cli: 'cli_filesystem',
  unverified: 'cli_filesystem',
  api: 'api_contract',
  invalid: 'api_contract',
  perf: 'perf_metric',
};

function extractUserText(body) {
  const chunks = [];
  for (const message of body?.messages ?? []) {
    if (message.role !== 'user' || typeof message.content !== 'string') continue;
    chunks.push(message.content);
  }
  return chunks.join('\n');
}

function parsePrompt(text) {
  const seamBlock = /可用接缝：\n([\s\S]*?)\n\n证据清单：/.exec(text)?.[1] ?? '';
  const evidenceBlock = /证据清单：\n([\s\S]*?)\n\n请给出因果假设/.exec(text)?.[1] ?? '';
  const seams = [];
  for (const raw of seamBlock.split('\n')) {
    const match = /^([a-z_]+)（[^）]*）：系统 (.+)$/.exec(raw.trim());
    if (!match) continue;
    const systems = {};
    for (const part of match[2].split('；')) {
      const sm = /^([a-z]+)\(([^)]*)，失败 (\d+)\)$/.exec(part.trim());
      if (!sm) continue;
      systems[sm[1]] = {
        ids: sm[2].split('/').map((item) => item.trim()).filter(Boolean),
        bad: Number(sm[3]),
      };
    }
    seams.push({ seam: match[1], systems });
  }
  const evidence = new Map();
  for (const raw of evidenceBlock.split('\n')) {
    const match = /^(OBS-\d+) \[(失败|正常)\] ([a-z]+)/.exec(raw.trim());
    if (match) evidence.set(match[1], { bad: match[2] === '失败', system: match[3] });
  }
  return { seams, evidence };
}

function entriesOf(seam, evidence) {
  const entries = [];
  for (const [system, group] of Object.entries(seam.systems)) {
    for (const id of group.ids) {
      const item = evidence.get(id);
      if (item) entries.push({ id, system, bad: item.bad });
    }
  }
  return entries;
}

function supportedPair(seam, evidence) {
  const entries = entriesOf(seam, evidence);
  const bad = entries.find((item) => item.bad);
  if (!bad) return null;
  const other = entries.find((item) => item.system !== bad.system && item.bad)
    ?? entries.find((item) => item.system !== bad.system);
  return other ? [bad, other] : null;
}

function unverifiedPair(seam, evidence) {
  const entries = entriesOf(seam, evidence).filter((item) => !item.bad);
  for (const left of entries) {
    const right = entries.find((item) => item.system !== left.system);
    if (right) return [left, right];
  }
  return null;
}

function hypothesis(seam, pair, title) {
  return {
    title,
    seam: seam.seam,
    cause: `mock 因果链：${pair[0].system} 的「${pair[0].id}」与 ${pair[1].system} 的「${pair[1].id}」在此接缝上先后出现，前者可能改变了后者的输入或时序。`,
    prediction: '修复上游系统后，下游失败证据应同步消失。',
    confidence: 'medium',
    severity: 'high',
    evidence: pair.map((item) => item.id),
  };
}

function respond(mode) {
  return (text) => {
    const { seams, evidence } = parsePrompt(text);
    state.lastEvidence = [...evidence.keys()];
    const seam = seams.find((item) => item.seam === PREFERRED_SEAM[mode]) ?? seams[0];
    if (!seam) return { hypotheses: [] };
    state.lastSeam = seam.seam;

    if (mode === 'empty') return { hypotheses: [] };
    if (mode === 'unverified') {
      const pair = unverifiedPair(seam, evidence);
      return { hypotheses: pair ? [hypothesis(seam, pair, `待验证：${seam.seam} 可能只是相关性`)] : [] };
    }

    const pair = supportedPair(seam, evidence);
    if (mode === 'invalid') {
      const items = [];
      if (pair) items.push(hypothesis(seam, pair, `有效假设：${seam.seam} 跨系统因果`));
      const bad = entriesOf(seam, evidence).find((item) => item.bad) ?? entriesOf(seam, evidence)[0];
      if (bad) {
        items.push({
          title: '伪造证据编号',
          seam: seam.seam,
          cause: '引用了不存在的证据',
          evidence: [bad.id, 'OBS-999'],
        });
        items.push({
          title: '单系统伪因果',
          seam: seam.seam,
          cause: '两条证据来自同一个系统',
          evidence: [bad.id, bad.id],
        });
        items.push({
          title: '不可用接缝',
          seam: seam.seam === 'ui_state' ? 'desktop_state' : 'ui_state',
          cause: '试图使用清单外的接缝',
          evidence: [bad.id, entriesOf(seam, evidence).find((item) => item.system !== bad.system)?.id ?? bad.id],
        });
        items.push({
          title: '缺少因果说明',
          seam: seam.seam,
          evidence: [bad.id, entriesOf(seam, evidence).find((item) => item.system !== bad.system)?.id ?? bad.id],
        });
      }
      if (pair) items.push(hypothesis(seam, pair, `有效假设：${seam.seam} 跨系统因果`));
      return { hypotheses: items };
    }

    if (!pair) return { hypotheses: [] };
    const title = `mock ${mode}：${seam.seam} 跨系统传递`;
    return { hypotheses: [hypothesis(seam, pair, title)] };
  };
}

function completion(content) {
  return {
    id: 'mock-causal-completion',
    object: 'chat.completion',
    created: Date.now(),
    model: 'mock-causal',
    choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 640, completion_tokens: 160, total_tokens: 800 },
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
      last_seam: state.lastSeam,
      last_hypotheses: state.lastHypotheses,
      last_evidence: state.lastEvidence,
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
        state.lastSeam = '';
        state.lastHypotheses = 0;
        state.lastEvidence = [];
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
        // 解析失败按空提示处理
      }
      if (state.mode === 'error') {
        res.writeHead(500, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'mock causal upstream failure' } }));
        return;
      }
      if (state.mode === 'badjson') {
        state.lastHypotheses = 0;
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify(completion('这段不是 JSON，用于验证解析失败保护。')));
        return;
      }
      const payload = respond(state.mode)(extractUserText(body));
      state.lastHypotheses = payload.hypotheses.length;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(completion(JSON.stringify(payload))));
    });
    return;
  }

  res.writeHead(404, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ error: 'not found' }));
});

server.listen(port, '127.0.0.1', () => {
  console.log(`mock causal server listening on http://127.0.0.1:${port}`);
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => server.close(() => process.exit(0)));
}
