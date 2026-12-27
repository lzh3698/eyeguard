// E-501 视觉模型路由与本地/离线兜底验收：真实本地 HTTP 提供方覆盖健康检查、熔断、重试、
// 版本锁定、缓存、离线 fallback 与双路不可用 needs_review/unknown；提示词/参数/版本纳入规格审批与产物。
import http from 'node:http';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const port = Number(process.env.EYEGUARD_VISION_ROUTE_PORT ?? '5411');
const base = `http://127.0.0.1:${port}`;
const checks = [];
let failed = 0;
let server;
const stats = new Map();
const behaviors = new Map();

function record(name, ok, detail = '') {
  checks.push({ name, ok, detail });
  if (!ok) failed += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` - ${detail}` : ''}`);
}

function bump(key) {
  stats.set(key, (stats.get(key) ?? 0) + 1);
  return stats.get(key) ?? 0;
}

function visionContent(verdict = 'pass') {
  return JSON.stringify({
    checks: [{ check_id: 'v1', verdict, confidence: 0.9, issues: [], summary: verdict }],
  });
}

function startServer() {
  return new Promise((resolve) => {
    const srv = http.createServer((request, response) => {
      const url = new URL(request.url ?? '/', base);
      const parts = url.pathname.split('/').filter(Boolean);
      const provider = parts[0] ?? 'unknown';
      const op = parts[1] ?? '';
      const behavior = behaviors.get(provider) ?? { health: 'ok', chat: 'pass', model: `model-${provider}`, delayMs: 0 };
      if (request.method === 'GET' && op === 'models') {
        bump(`${provider}:health`);
        if (behavior.health !== 'ok') {
          response.writeHead(behavior.health === 'timeout' ? 500 : Number(behavior.health), { 'content-type': 'text/plain' });
          response.end('health failed');
          return;
        }
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end('{"data":[]}');
        return;
      }
      if (request.method === 'POST' && op === 'chat' && parts[2] === 'completions') {
        let raw = '';
        request.on('data', (chunk) => { raw += chunk.toString(); });
        request.on('end', () => {
          bump(`${provider}:chat`);
          const reply = () => {
            if (behavior.chat === '503' || behavior.chat === '429' || behavior.chat === '500') {
              response.writeHead(Number(behavior.chat), { 'content-type': 'text/plain' });
              response.end('upstream failure');
              return;
            }
            if (behavior.chat === 'invalid-json') {
              response.writeHead(200, { 'content-type': 'application/json' });
              response.end(JSON.stringify({ model: behavior.model, choices: [{ message: { content: 'not json at all' } }] }));
              return;
            }
            const content = typeof behavior.chat === 'string' && ['pass', 'fail', 'unknown'].includes(behavior.chat)
              ? visionContent(behavior.chat)
              : visionContent('pass');
            response.writeHead(200, { 'content-type': 'application/json' });
            response.end(JSON.stringify({
              model: behavior.model,
              choices: [{ message: { content } }],
              usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
            }));
          };
          if (behavior.delayMs > 0) setTimeout(reply, behavior.delayMs);
          else reply();
        });
        return;
      }
      response.writeHead(404, { 'content-type': 'application/json' });
      response.end('{}');
    });
    srv.listen(port, '127.0.0.1', () => resolve(srv));
  });
}

function yamlConfig(input) {
  const providers = input.providers.map((item) => `    - name: ${item.name}
      kind: openai-compatible
      model: ${item.model}
      base_url: ${base}/${item.name}
      timeout_ms: ${item.timeoutMs ?? 1000}
      max_tokens: 100
      temperature: 0
${item.modelVersion ? `      model_version: ${item.modelVersion}\n` : ''}${item.local ? '      local: true\n' : ''}`).join('');
  return `project: acceptance-vision-routing
type: web
base_url: http://127.0.0.1:1
vision:
  enabled: true
  only_on_diff: false
  require_agreement: true
  health_check: ${input.healthCheck ? 'true' : 'false'}
  health_path: /models
  health_timeout_ms: 500
  retry:
    max_attempts: ${input.maxAttempts ?? 3}
    base_delay_ms: 5
  circuit:
    failure_threshold: ${input.threshold ?? 2}
    cooldown_ms: 60000
  cache:
    enabled: ${input.cache ? 'true' : 'false'}
    dir: .eyeguard/vision-cache
  providers:
${providers}${input.fallback ? `  fallback:
    name: ${input.fallback.name}
    kind: openai-compatible
    model: ${input.fallback.model}
    local: true
    model_version: ${input.fallback.modelVersion}
    base_url: ${base}/${input.fallback.name}
    timeout_ms: 1000
    max_tokens: 100
    temperature: 0
` : ''}scenes:
  - name: sample
    actions:
      - goto: /
    checks: []
`;
}

async function main() {
  if (process.env.EYEGUARD_VISION_ROUTE_PORT === undefined && await isPortBusy()) {
    throw new Error(`端口 ${port} 已被占用`);
  }
  server = await startServer();
  const dir = await mkdtemp(path.join(os.tmpdir(), 'eyeguard-vision-accept-'));
  const image = path.join(dir, 'current.png');
  await writeFile(image, Buffer.from('fake-png-image'));
  const configPath = path.join(dir, 'eyeguard.yaml');
  const judgeModule = await import(pathToFileURL(path.join(root, 'dist', 'vision', 'judge.js')).href);
  const routingModule = await import(pathToFileURL(path.join(root, 'dist', 'vision', 'routing.js')).href);
  const configModule = await import(pathToFileURL(path.join(root, 'dist', 'config', 'load.js')).href);
  const specModule = await import(pathToFileURL(path.join(root, 'dist', 'spec', 'engine.js')).href);
  const promptModule = await import(pathToFileURL(path.join(root, 'dist', 'vision', 'prompt.js')).href);
  const CHECK = { id: 'v1', source: 'check', type: 'vision', kind: 'vision', description: '按钮完整可见' };
  const runJudge = async (config, sceneDir) => {
    await mkdir(sceneDir, { recursive: true });
    return judgeModule.judgeSceneVision({
      config,
      sceneName: 's',
      checks: [CHECK],
      currentAbs: image,
      diff: { status: 'not_applicable', threshold: 0.01 },
      sceneDir,
    });
  };

  try {
    // 1) 健康检查 + 本地/离线 fallback 补足双路；缓存命中不重发请求；产物记录提示词/版本/路由
    routingModule.resetVisionRoutingState();
    stats.clear();
    behaviors.clear();
    behaviors.set('p1', { health: 'ok', chat: 'pass', model: 'v1' });
    behaviors.set('p2', { health: '503', chat: 'pass', model: 'model-b' });
    behaviors.set('local', { health: 'ok', chat: 'pass', model: 'local-v1' });
    await writeFile(configPath, yamlConfig({
      healthCheck: true,
      maxAttempts: 3,
      threshold: 2,
      cache: true,
      providers: [
        { name: 'p1', model: 'model-a', modelVersion: 'v1' },
        { name: 'p2', model: 'model-b' },
      ],
      fallback: { name: 'local', model: 'local-model', modelVersion: 'local-v1' },
    }), 'utf8');
    const config = await configModule.loadConfig(configPath);
    const sceneDir = path.join(dir, 'scene-fallback');
    const result = await runJudge(config, sceneDir);
    const routing = result.vision.routing;
    record('E-501 健康检查 + 离线 fallback 补足双路投票且版本锁定生效', result.results[0]?.status === 'pass'
      && result.vision.status === 'evaluated'
      && routing?.promptVersion === promptModule.VISION_PROMPT_VERSION
      && routing?.promptHash === promptModule.visionPromptHash()
      && routing?.healthCheck === true
      && routing?.fallbackConfigured === true
      && routing?.providers?.find((item) => item.provider === 'p1')?.status === 'ok'
      && routing?.providers?.find((item) => item.provider === 'p2')?.health === 'failed'
      && routing?.providers?.find((item) => item.provider === 'local')?.role === 'fallback'
      && routing?.providers?.find((item) => item.provider === 'local')?.modelVersion === 'local-v1'
      && (stats.get('p2:health') ?? 0) >= 1
      && (stats.get('local:chat') ?? 0) >= 1,
    `status=${result.results[0]?.status} routing=${JSON.stringify(routing)}`);
    const routingFile = JSON.parse(await readFile(path.join(sceneDir, 'vision-routing.json'), 'utf8'));
    const visionFile = JSON.parse(await readFile(path.join(sceneDir, 'vision.json'), 'utf8'));
    record('E-501 路由证据落盘包含提示词哈希/模型版本/健康与熔断状态', routingFile.promptHash === promptModule.visionPromptHash()
      && routingFile.providers?.some((item) => item.provider === 'local' && item.modelVersion === 'local-v1')
      && visionFile.routing?.promptVersion === promptModule.VISION_PROMPT_VERSION
      && visionFile.outputs?.some((item) => item.provider === 'p1' && item.promptHash === promptModule.visionPromptHash()),
    `providers=${JSON.stringify(routingFile.providers?.map((item) => item.provider) ?? [])}`);
    const beforeCacheChat = stats.get('p1:chat') ?? 0;
    const beforeCacheHealth = stats.get('p1:health') ?? 0;
    const second = await runJudge(config, path.join(dir, 'scene-fallback-cache'));
    record('E-501 结果缓存命中不重发上游/健康检查，按版本与参数区分缓存键', second.results[0]?.status === 'pass'
      && second.vision.outputs?.filter((item) => item.provider !== 'p2').every((item) => item.cached && item.attempts === 0)
      && (stats.get('p1:chat') ?? 0) === beforeCacheChat
      && (stats.get('p1:health') ?? 0) === beforeCacheHealth,
    `p1chat=${beforeCacheChat}->${stats.get('p1:chat')} p1health=${beforeCacheHealth}->${stats.get('p1:health')}`);

    // 2) 双路不可用（503/429 重试 3 次）且无 fallback -> unknown/needs_review，不伪造通过
    routingModule.resetVisionRoutingState();
    stats.clear();
    behaviors.clear();
    behaviors.set('p1', { health: 'ok', chat: '503', model: 'model-a' });
    behaviors.set('p2', { health: 'ok', chat: '429', model: 'model-b' });
    await writeFile(configPath, yamlConfig({
      healthCheck: false,
      maxAttempts: 3,
      threshold: 5,
      cache: false,
      providers: [{ name: 'p1', model: 'model-a' }, { name: 'p2', model: 'model-b' }],
    }), 'utf8');
    const failConfig = await configModule.loadConfig(configPath);
    const failedResult = await runJudge(failConfig, path.join(dir, 'scene-fail'));
    record('E-501 双路不可用（503/429 重试耗尽）失败闭合为 unknown 并记录尝试次数', failedResult.vision.status === 'all_failed'
      && failedResult.results[0]?.status === 'unknown'
      && failedResult.results[0]?.evaluated === false
      && failedResult.vision.outputs?.every((item) => item.status === 'error' && item.attempts === 3)
      && (stats.get('p1:chat') ?? 0) === 3
      && (stats.get('p2:chat') ?? 0) === 3,
    `status=${failedResult.vision.status} outputs=${JSON.stringify(failedResult.vision.outputs?.map((item) => `${item.provider}:${item.error}:${item.attempts}`) ?? [])}`);

    // 3) 熔断：阈值 1 后第二次直接熔断不再请求上游
    routingModule.resetVisionRoutingState();
    stats.clear();
    behaviors.clear();
    behaviors.set('p1', { health: 'ok', chat: '500', model: 'model-a' });
    behaviors.set('p2', { health: 'ok', chat: 'pass', model: 'model-b' });
    await writeFile(configPath, yamlConfig({
      healthCheck: false,
      maxAttempts: 1,
      threshold: 1,
      cache: false,
      providers: [{ name: 'p1', model: 'model-a' }, { name: 'p2', model: 'model-b' }],
    }), 'utf8');
    const circuitConfig = await configModule.loadConfig(configPath);
    await runJudge(circuitConfig, path.join(dir, 'scene-circuit-1'));
    const p1First = stats.get('p1:chat') ?? 0;
    const circuitSecond = await runJudge(circuitConfig, path.join(dir, 'scene-circuit-2'));
    const p1State = circuitSecond.vision.outputs?.find((item) => item.provider === 'p1');
    record('E-501 熔断器打开后冷却期内不再请求上游且显式记录熔断原因', p1First === 1
      && (stats.get('p1:chat') ?? 0) === 1
      && p1State?.status === 'error'
      && p1State?.error?.includes('熔断中')
      && p1State?.routing?.circuit === 'open',
    `p1Calls=${stats.get('p1:chat')} error=${p1State?.error}`);

    // 4) 非法 JSON、超时、版本锁定不匹配均失败闭合
    routingModule.resetVisionRoutingState();
    stats.clear();
    behaviors.clear();
    behaviors.set('p1', { health: 'ok', chat: 'invalid-json', model: 'model-a' });
    behaviors.set('p2', { health: 'ok', chat: 'pass', model: 'model-b', delayMs: 1300 });
    await writeFile(configPath, yamlConfig({
      healthCheck: false,
      maxAttempts: 1,
      threshold: 5,
      cache: false,
      providers: [{ name: 'p1', model: 'model-a' }, { name: 'p2', model: 'model-b', timeoutMs: 1000 }],
    }), 'utf8');
    const badConfig = await configModule.loadConfig(configPath);
    const badResult = await runJudge(badConfig, path.join(dir, 'scene-bad'));
    const badP1 = badResult.vision.outputs?.find((item) => item.provider === 'p1');
    const badP2 = badResult.vision.outputs?.find((item) => item.provider === 'p2');
    record('E-501 非法 JSON 与上游超时如实失败闭合为 unknown/all_failed', badResult.vision.status === 'all_failed'
      && badResult.results[0]?.status === 'unknown'
      && badP1?.status === 'error'
      && badP2?.status === 'error'
      && badP2?.error?.includes('请求超时'),
    `p1=${badP1?.error} p2=${badP2?.error}`);

    routingModule.resetVisionRoutingState();
    behaviors.clear();
    behaviors.set('p1', { health: 'ok', chat: 'pass', model: 'wrong-version' });
    behaviors.set('p2', { health: 'ok', chat: 'pass', model: 'model-b' });
    await writeFile(configPath, yamlConfig({
      healthCheck: false,
      maxAttempts: 1,
      threshold: 5,
      cache: false,
      providers: [{ name: 'p1', model: 'model-a', modelVersion: 'locked-v1' }, { name: 'p2', model: 'model-b' }],
    }), 'utf8');
    const lockConfig = await configModule.loadConfig(configPath);
    const lockResult = await runJudge(lockConfig, path.join(dir, 'scene-lock'));
    const lockedP1 = lockResult.vision.outputs?.find((item) => item.provider === 'p1');
    record('E-501 模型版本锁定不匹配失败闭合且不冒充通过', lockedP1?.status === 'error'
      && lockedP1?.error?.includes('模型版本锁定不匹配')
      && lockResult.results[0]?.status === 'unknown',
    `error=${lockedP1?.error}`);

    // 5) 提示词/参数/模型版本/健康检查/fallback 纳入规格审批 section
    const specYaml = (modelVersion, health) => yamlConfig({
      healthCheck: health,
      maxAttempts: 3,
      threshold: 2,
      cache: false,
      providers: [{ name: 'p1', model: 'model-a', modelVersion }, { name: 'p2', model: 'model-b' }],
    });
    await writeFile(configPath, specYaml('v1', false), 'utf8');
    const specBaseConfig = await configModule.loadConfig(configPath);
    const baseSection = (await specModule.buildSpecSections(specBaseConfig)).find((item) => item.name === 'vision')?.hash;
    await writeFile(configPath, specYaml('v2', false), 'utf8');
    const versionSection = (await specModule.buildSpecSections(await configModule.loadConfig(configPath))).find((item) => item.name === 'vision')?.hash;
    await writeFile(configPath, specYaml('v1', true), 'utf8');
    const healthSection = (await specModule.buildSpecSections(await configModule.loadConfig(configPath))).find((item) => item.name === 'vision')?.hash;
    record('E-501 提示词/参数/模型版本/路由配置纳入规格审批哈希', Boolean(baseSection)
      && baseSection !== versionSection
      && baseSection !== healthSection,
    `base=${baseSection} version=${versionSection} health=${healthSection}`);
  } finally {
    await new Promise((resolve) => server ? server.close(() => resolve()) : resolve());
    await rm(dir, { recursive: true, force: true });
  }

  console.log(`\n验收结果：${checks.length - failed}/${checks.length} 通过`);
  if (failed > 0) {
    for (const item of checks.filter((check) => !check.ok)) console.log(`- ${item.name}${item.detail ? `：${item.detail}` : ''}`);
    process.exitCode = 1;
  }
}

function isPortBusy() {
  return new Promise((resolve) => {
    const socket = http.createClient?.();
    void socket;
    const probe = http.request({ host: '127.0.0.1', port, method: 'GET', path: '/' }, (response) => {
      response.resume();
      resolve(true);
    });
    probe.on('error', () => resolve(false));
    probe.end();
  });
}

main().catch((error) => {
  console.error(`验收中断：${error.stack ?? error.message}`);
  process.exitCode = 2;
});