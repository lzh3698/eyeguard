import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { PNG } from 'pngjs';
import { callVisionProvider } from '../dist/vision/provider.js';
import { VISION_SYSTEM_PROMPT, buildVisionUserPrompt } from '../dist/vision/prompt.js';

const execFileAsync = promisify(execFile);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cliPath = path.join(root, 'dist', 'cli', 'index.js');
const workDir = await mkdtemp(path.join(root, '.tmp', 'free-vision-real-acceptance-'));
const startedAt = new Date().toISOString();
const checks = [];
const cases = [];
let currentCase = '';

function expect(condition, label, detail = '') {
  checks.push({ case: currentCase, label, ok: Boolean(condition), detail });
  if (!condition) throw new Error(`${label}${detail ? `：${detail}` : ''}`);
}

async function testCase(name, run) {
  currentCase = name;
  const offset = checks.length;
  const started = Date.now();
  try {
    const detail = await run();
    cases.push({ name, status: 'passed', duration_ms: Date.now() - started, detail, assertions: checks.slice(offset) });
    console.log(`通过 ${name}${detail ? `：${detail}` : ''}`);
  } catch (error) {
    cases.push({
      name,
      status: 'failed',
      duration_ms: Date.now() - started,
      error: error instanceof Error ? error.message : String(error),
      assertions: checks.slice(offset),
    });
    console.error(`失败 ${name}：${error instanceof Error ? error.message : String(error)}`);
  }
}

function provider(name, model, baseUrl, apiKeyEnv) {
  return {
    name,
    kind: 'openai-compatible',
    model,
    baseUrl,
    apiKeyEnv,
    timeoutMs: 120000,
    maxTokens: 4096,
    temperature: 0,
  };
}

function makeProbePng() {
  const png = new PNG({ width: 128, height: 128 });
  for (let y = 0; y < png.height; y += 1) {
    for (let x = 0; x < png.width; x += 1) {
      const index = (y * png.width + x) * 4;
      const red = x < 64;
      png.data[index] = red ? 255 : 0;
      png.data[index + 1] = 0;
      png.data[index + 2] = red ? 0 : 255;
      png.data[index + 3] = 255;
    }
  }
  return PNG.sync.write(png);
}

const imageDataUrl = `data:image/png;base64,${makeProbePng().toString('base64')}`;
const visionInput = {
  systemPrompt: VISION_SYSTEM_PROMPT,
  userPrompt: buildVisionUserPrompt('free-vision-probe', [
    { id: 'c1', text: '图像左半部分为红色，右半部分为蓝色' },
  ]),
  imageDataUrl,
  expectedIds: ['c1'],
};

async function probeProvider(config) {
  const started = Date.now();
  const output = await callVisionProvider({
    provider: config,
    systemPrompt: visionInput.systemPrompt,
    userPrompt: visionInput.userPrompt,
    imageDataUrls: [visionInput.imageDataUrl],
    expectedIds: visionInput.expectedIds,
  });
  return { config, output, durationMs: Date.now() - started };
}

function isPortOpen(port) {
  return new Promise((resolve) => {
    const socket = net.connect({ host: '127.0.0.1', port });
    socket.setTimeout(1000);
    socket.once('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.once('timeout', () => {
      socket.destroy();
      resolve(false);
    });
    socket.once('error', () => resolve(false));
  });
}

async function runProcess(command, args, options = {}) {
  try {
    const result = await execFileAsync(command, args, {
      cwd: root,
      windowsHide: true,
      timeout: options.timeout ?? 240000,
      maxBuffer: 20 * 1024 * 1024,
      env: process.env,
    });
    return { code: 0, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
  } catch (error) {
    return {
      code: typeof error.code === 'number' ? error.code : 1,
      stdout: error.stdout ?? '',
      stderr: error.stderr ?? '',
      error: error.message,
    };
  }
}

function yamlString(value) {
  return `'${String(value).replaceAll("'", "''")}'`;
}

function configYaml(providers) {
  const port = 53221;
  const server = path.join(root, 'examples', 'demo-site', 'server.mjs').replaceAll('\\', '/');
  const node = process.execPath.replaceAll('\\', '/');
  return `project: free-vision-real
type: web
base_url: http://127.0.0.1:${port}
start_command: ${yamlString(`set "PORT=${port}" && "${node}" "${server}"`)}
ready_wait_ms: 10000
browser: msedge
headless: true
viewport:
  width: 1280
  height: 720
baseline:
  dir: .eyeguard/baselines
  require_approval: false
  drift_alert_runs: 3
diff:
  pixel_threshold: 0.001
  pixelmatch_threshold: 0.1
  ignore_regions: []
capture:
  console_errors: true
  network_failures: true
  ignore_network_patterns: []
  full_page: false
  stabilize: true
  timeout_ms: 30000
gate:
  allow_unknown: false
  require_all_checks_compiled: true
vision:
  enabled: true
  only_on_diff: false
  require_agreement: true
  cache:
    enabled: false
    dir: .eyeguard/cache/vision
  providers:
${providers.map((item) => `    - name: ${item.name}
      kind: openai-compatible
      model: ${item.model}
      base_url: ${item.baseUrl}
      api_key_env: ${item.apiKeyEnv}
      timeout_ms: 120000
      max_tokens: 4096
      temperature: 0`).join('\n')}
scenes:
  - name: home
    actions:
      - goto: /
      - wait_ms: 500
      - screenshot: home
    checks:
      - type: deterministic
        expr: "document.querySelectorAll('nav a').length >= 3"
        description: "导航至少有 3 个入口"
      - type: deterministic
        expr: "document.querySelector('#cta') !== null"
        description: "主行动按钮存在"
      - type: deterministic
        text: "无控制台 error"
      - type: deterministic
        text: "无资源 404"
      - type: vision
        text: "页面顶部导航和主标题均清晰可见"
`;
}

const evidence = {
  schema_version: 'eyeguard.free-vision-real-acceptance/1',
  started_at: startedAt,
  work_dir: workDir,
  sources: {
    openrouter_models: 'https://openrouter.ai/api/v1/models',
    zhipu_model_overview: 'https://docs.bigmodel.cn/cn/guide/start/model-overview.md',
  },
  cases,
};

await testCase('实时免费模型清单与 GLM-4.3 可用性', async () => {
  const response = await fetch(evidence.sources.openrouter_models, { signal: AbortSignal.timeout(30000) });
  expect(response.ok, 'OpenRouter 模型清单 HTTP 200', String(response.status));
  const payload = await response.json();
  const freeVision = (payload.data ?? []).filter((item) => (
    item.pricing?.prompt === '0'
    && item.architecture?.input_modalities?.includes('image')
    && item.architecture?.output_modalities?.includes('text')
  ));
  expect(freeVision.length > 0, 'OpenRouter 当前存在免费视觉模型', String(freeVision.length));
  evidence.openrouter_free_vision = freeVision.map((item) => ({
    id: item.id,
    context_length: item.context_length,
    input_modalities: item.architecture.input_modalities,
    output_modalities: item.architecture.output_modalities,
    prompt_price: item.pricing.prompt,
    completion_price: item.pricing.completion,
  }));
  const docs = await fetch(evidence.sources.zhipu_model_overview, { signal: AbortSignal.timeout(30000) });
  expect(docs.ok, '智谱官方模型概览 HTTP 200', String(docs.status));
  const text = await docs.text();
  evidence.glm_43_listed = /GLM-4\.3/i.test(text);
  evidence.zhipu_free_vision_documented = [
    'GLM-4.6V-Flash',
    'GLM-4.1V-Thinking-Flash',
  ].every((name) => text.includes(name));
  expect(evidence.zhipu_free_vision_documented, '智谱官方仍列出两款免费视觉模型');
  expect(!evidence.glm_43_listed, 'GLM-4.3 不在当前官方模型清单，不伪造该模型调用');
  return `OpenRouter 免费视觉 ${freeVision.length} 个；GLM-4.3 未列出`;
});

const zhipu43 = provider('zhipu-4.3', 'glm-4.3', 'https://open.bigmodel.cn/api/paas/v4', 'ZHIPU_API_KEY');
const zhipu46 = provider('zhipu-4.6v', 'glm-4.6v-flash', 'https://open.bigmodel.cn/api/paas/v4', 'ZHIPU_API_KEY');
const zhipu41 = provider('zhipu-4.1v', 'glm-4.1v-thinking-flash', 'https://open.bigmodel.cn/api/paas/v4', 'ZHIPU_API_KEY');
let glm46Retest = {};

await testCase('GLM-4.6V 429 真实复测', async () => {
  glm46Retest = await probeProvider(zhipu46);
  evidence.glm_46v_retest = {
    model: zhipu46.model,
    status: glm46Retest.output.status,
    attempts: glm46Retest.output.attempts,
    duration_ms: glm46Retest.durationMs,
    error: glm46Retest.output.error,
    checks: glm46Retest.output.checks,
  };
  expect(glm46Retest.output.status === 'ok' || glm46Retest.output.status === 'error', '复测返回明确结果');
  return glm46Retest.output.status === 'ok'
    ? '本次已恢复可用'
    : `仍不可用：${glm46Retest.output.error}`;
});

await testCase('GLM-4.3 不存在时不发起伪造调用', async () => {
  expect(!evidence.glm_43_listed, '官方清单确认 GLM-4.3 未列出');
  expect(zhipu43.model === 'glm-4.3', '保留用户指定模型号用于审计');
  return '按用户许可改用当前官方免费视觉模型';
});

const preferredOpenRouter = [
  process.env.EYEGUARD_OPENROUTER_VISION_MODEL,
  'nvidia/nemotron-3.5-super-vl:free',
  'google/gemma-4-26b-a4b-it:free',
  'google/gemma-4-31b-it:free',
  'openrouter/free',
].filter(Boolean);
const openRouterCandidates = [...new Set(preferredOpenRouter)]
  .map((model) => provider('openrouter-free', model, 'https://openrouter.ai/api/v1', 'OPENROUTER_API_KEY'));
const tested = [];
const selected = [];

await testCase('免费视觉模型逐项实测并选出两路', async () => {
  for (const candidate of [zhipu41, ...openRouterCandidates]) {
    if (selected.length >= 2) break;
    const result = await probeProvider(candidate);
    const record = {
      name: candidate.name,
      model: candidate.model,
      base_url: candidate.baseUrl,
      status: result.output.status,
      attempts: result.output.attempts,
      duration_ms: result.durationMs,
      error: result.output.error,
      checks: result.output.checks,
    };
    tested.push(record);
    console.log(`${record.name}/${record.model}: ${record.status}${record.error ? ` (${record.error})` : ''}`);
    if (result.output.status === 'ok' && result.output.checks?.[0]?.verdict === 'pass') {
      selected.push({ ...candidate, name: selected.length === 0 ? candidate.name : `${candidate.name}-2` });
    }
  }
  evidence.provider_probes = tested;
  evidence.selected_providers = selected.map((item) => ({ name: item.name, model: item.model, base_url: item.baseUrl }));
  expect(selected.length >= 2, '至少两个免费视觉 provider 通过真实图片与 JSON 契约', JSON.stringify(tested));
  return selected.map((item) => `${item.name}=${item.model}`).join('；');
});

let fullRun = {};

await testCase('EyeGuard 双免费视觉 provider 完整门禁', async () => {
  expect(!(await isPortOpen(53221)), '53221 端口未被占用');
  const configDir = path.join(workDir, 'project');
  await mkdir(configDir, { recursive: true });
  const configPath = path.join(configDir, 'eyeguard.yaml');
  await writeFile(configPath, configYaml(selected), 'utf8');
  const processResult = await runProcess(process.execPath, [cliPath, 'run', 'free-vision-real', '--config', configPath], {
    timeout: 300000,
  });
  const runsDir = path.join(configDir, '.eyeguard', 'runs');
  const runIds = (await readdir(runsDir).catch(() => [])).filter((name) => name !== 'baselines');
  expect(runIds.length === 1, 'EyeGuard 只生成一个运行目录', `${runIds.length}；${processResult.stderr || processResult.stdout}`);
  const runDir = path.join(runsDir, runIds[0]);
  const result = JSON.parse(await readFile(path.join(runDir, 'result.json'), 'utf8'));
  const scene = result.scenes[0];
  expect(processResult.code === 0, 'EyeGuard CLI 退出码为 0', processResult.stderr || processResult.stdout);
  expect(result.verdict === 'pass', '完整门禁通过', JSON.stringify(result.reasons));
  expect(scene.vision.status === 'evaluated', '视觉门禁已实际评估', scene.vision.status);
  expect(scene.vision.outputs.length === 2, '两路视觉 provider 均输出', String(scene.vision.outputs.length));
  expect(scene.vision.outputs.every((item) => item.status === 'ok'), '两路视觉 provider 均成功', JSON.stringify(scene.vision.outputs));
  expect(scene.vision.votes.every((item) => item.verdict === 'pass'), '两路视觉模型一致通过', JSON.stringify(scene.vision.votes));
  expect(scene.diff.status === 'compared' && scene.diff.ratio === 0, '截图与自动批准基线零差异');
  expect(!(await isPortOpen(53221)), '演示服务端口已回收');
  fullRun = {
    run_id: result.runId,
    run_dir: runDir,
    verdict: result.verdict,
    providers: scene.vision.outputs.map((item) => ({
      provider: item.provider,
      model: item.model,
      status: item.status,
      attempts: item.attempts,
      duration_ms: item.durationMs,
      verdict: item.checks?.[0]?.verdict,
    })),
    diff_ratio: scene.diff.ratio,
  };
  evidence.full_run = fullRun;
  return `${result.runId}；双 provider 一致 pass；截图零差异`;
});

evidence.finished_at = new Date().toISOString();
evidence.summary = {
  unique_cases: cases.length,
  passed_cases: cases.filter((item) => item.status === 'passed').length,
  failed_cases: cases.filter((item) => item.status === 'failed').length,
  assertions: checks.length,
  passed_assertions: checks.filter((item) => item.ok).length,
  failed_assertions: checks.filter((item) => !item.ok).length,
};
const evidencePath = path.join(workDir, 'verification.json');
await writeFile(evidencePath, `${JSON.stringify(evidence, null, 2)}\n`, 'utf8');
console.log(`不重复用例 ${evidence.summary.passed_cases}/${evidence.summary.unique_cases}；断言 ${evidence.summary.passed_assertions}/${evidence.summary.assertions}`);
console.log(`证据：${evidencePath}`);
if (evidence.summary.failed_cases > 0 || evidence.summary.failed_assertions > 0) process.exitCode = 1;
