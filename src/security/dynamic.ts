import { randomBytes } from 'node:crypto';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import type { Config, SecurityFinding, SecurityIdentityConfig } from '../types.js';
import { finding, type ScannerOutcome } from './common.js';
import { authorizeSecurityTarget } from './sandbox.js';

const MAX_RESPONSE_BYTES = 128 * 1024;

export interface SecurityRequestBudget {
  count: number;
  lastStartedAt: number;
}

export function createSecurityRequestBudget(): SecurityRequestBudget {
  return { count: 0, lastStartedAt: 0 };
}

interface SecurityResponse {
  status: number;
  headers: Record<string, string>;
  cookies: string[];
  text: string;
}

interface RequestOptions {
  method?: string;
  headers?: Record<string, string>;
  cookies?: Record<string, string>;
  body?: string;
  form?: FormData;
  timeoutMs?: number;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function normalizedHeaders(headers: Headers): Record<string, string> {
  return Object.fromEntries(headers.entries());
}

async function readResponse(response: Response): Promise<SecurityResponse> {
  if (!response.body) return { status: response.status, headers: normalizedHeaders(response.headers), cookies: [], text: '' };
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    const remaining = MAX_RESPONSE_BYTES - size;
    if (remaining <= 0) {
      await reader.cancel().catch(() => undefined);
      break;
    }
    const piece = value.subarray(0, Math.min(value.byteLength, remaining));
    chunks.push(piece);
    size += piece.byteLength;
    if (piece.byteLength < value.byteLength) {
      await reader.cancel().catch(() => undefined);
      break;
    }
  }
  return {
    status: response.status,
    headers: normalizedHeaders(response.headers),
    cookies: response.headers.getSetCookie(),
    text: Buffer.concat(chunks.map((chunk) => Buffer.from(chunk))).toString('utf8'),
  };
}

function requestTrace(url: URL, headers: Record<string, string>, timeoutMs: number): Promise<SecurityResponse> {
  return new Promise((resolve, reject) => {
    const transport = url.protocol === 'https:' ? httpsRequest : httpRequest;
    const request = transport(url, {
      method: 'TRACE',
      headers,
      signal: AbortSignal.timeout(timeoutMs),
    }, (response) => {
      const chunks: Buffer[] = [];
      let size = 0;
      let settled = false;
      const finish = (): void => {
        if (settled) return;
        settled = true;
        resolve({
          status: response.statusCode ?? 0,
          headers: Object.fromEntries(Object.entries(response.headers).map(([key, value]) => [
            key,
            Array.isArray(value) ? value.join(', ') : value ?? '',
          ])),
          cookies: response.headers['set-cookie'] ?? [],
          text: Buffer.concat(chunks).toString('utf8'),
        });
      };
      response.on('data', (chunk: Buffer) => {
        if (settled) return;
        const remaining = MAX_RESPONSE_BYTES - size;
        if (remaining <= 0) {
          finish();
          response.destroy();
          return;
        }
        const piece = chunk.subarray(0, Math.min(chunk.byteLength, remaining));
        chunks.push(piece);
        size += piece.byteLength;
        if (piece.byteLength < chunk.byteLength) {
          finish();
          response.destroy();
        }
      });
      response.once('error', (error) => {
        if (!settled) reject(error);
      });
      response.once('aborted', () => {
        if (!settled) reject(new Error('TRACE 响应中断'));
      });
      response.once('end', finish);
    });
    request.once('error', reject);
    request.end();
  });
}

export function createSecurityClient(config: Config, target: string, budget: SecurityRequestBudget) {
  const authorizationCheck = authorizeSecurityTarget(config, target);
  if (!authorizationCheck.ok) throw new Error(authorizationCheck.reason);
  const base = new URL(target);
  const authorization = config.security.authorization;
  const resolve = (input: string): URL => {
    const url = new URL(input, base);
    if (url.origin !== base.origin || url.username || url.password) {
      throw new Error(`安全请求越出授权目标源：${input}`);
    }
    return url;
  };

  return async (input: string, options: RequestOptions = {}): Promise<SecurityResponse> => {
    const url = resolve(input);
    const now = Date.now();
    const wait = Math.max(0, Math.ceil(1000 / authorization.ratePerSecond) - (now - budget.lastStartedAt));
    if (wait > 0) await delay(wait);
    if (budget.count >= authorization.maxRequests) throw new Error('安全测试请求已达到 authorization.max_requests 上限');
    budget.count += 1;
    budget.lastStartedAt = Date.now();
    const headers = { ...(options.headers ?? {}) };
    if (options.cookies && Object.keys(options.cookies).length > 0) {
      headers.cookie = Object.entries(options.cookies).map(([key, value]) => `${key}=${value}`).join('; ');
    }
    if (options.body !== undefined && !Object.keys(headers).some((key) => key.toLowerCase() === 'content-type')) {
      headers['content-type'] = 'application/json';
    }
    let response: SecurityResponse;
    const method = options.method ?? 'GET';
    try {
      response = method === 'TRACE'
        ? await requestTrace(url, headers, options.timeoutMs ?? config.security.dast.timeoutMs)
        : await readResponse(await fetch(url, {
          method,
          headers,
          body: options.form ?? options.body,
          redirect: 'error',
          signal: AbortSignal.timeout(options.timeoutMs ?? config.security.dast.timeoutMs),
        }));
      return response;
    } catch (error) {
      throw new Error(`安全请求失败 ${method} ${url.pathname}：${(error as Error).message}`);
    }
  };
}

type SecurityClient = ReturnType<typeof createSecurityClient>;

function identityOptions(identity?: SecurityIdentityConfig): Pick<RequestOptions, 'headers' | 'cookies'> {
  return identity ? { headers: identity.headers, cookies: identity.cookies } : {};
}

function statusAllowed(response: SecurityResponse): boolean {
  return response.status === 401 || response.status === 403 || response.status === 404;
}

function header(response: SecurityResponse, name: string): string | undefined {
  return response.headers[name.toLowerCase()];
}

function checkHeaders(response: SecurityResponse, target: string): SecurityFinding[] {
  const findings: SecurityFinding[] = [];
  const https = new URL(target).protocol === 'https:';
  const browserPage = (header(response, 'content-type') ?? '').toLowerCase().includes('text/html');
  const add = (ruleId: string, title: string, severity: SecurityFinding['severity'], description: string, remediation: string): void => {
    findings.push(finding({
      scanner: 'dast', ruleId: `dast.header.${ruleId}`, title, description, severity,
      confidence: 0.95, url: target, method: 'GET', remediation,
    }));
  };
  if (browserPage && !header(response, 'content-security-policy')) {
    add('csp-missing', '缺少内容安全策略', 'medium', '响应未设置 Content-Security-Policy，脚本执行面的纵深防御不足。', '配置 CSP，优先使用 nonce/hash，避免不安全的 inline 和宽松来源。');
  }
  if (!header(response, 'x-content-type-options')) {
    add('nosniff-missing', '缺少 MIME 嗅探防护', 'low', '响应未设置 X-Content-Type-Options: nosniff。', '对所有响应设置 nosniff。');
  }
  if (browserPage && !header(response, 'referrer-policy')) {
    add('referrer-policy-missing', '缺少 Referrer-Policy', 'low', '未限制 Referer 泄露范围。', '设置 strict-origin-when-cross-origin 或更严格策略。');
  }
  const frameProtection = header(response, 'content-security-policy')?.toLowerCase().includes('frame-ancestors')
    || header(response, 'x-frame-options');
  if (browserPage && !frameProtection) {
    add('frame-protection-missing', '缺少点击劫持防护', 'medium', '响应没有 frame-ancestors 或 X-Frame-Options。', '使用 CSP frame-ancestors 限定可嵌入来源。');
  }
  if (https && !header(response, 'strict-transport-security')) {
    add('hsts-missing', 'HTTPS 响应缺少 HSTS', 'low', '浏览器首次访问仍可能降级到 HTTP。', '设置有效期适当的 Strict-Transport-Security，并评估 includeSubDomains/preload。');
  }
  for (const cookie of response.cookies) {
    const lower = cookie.toLowerCase();
    const name = cookie.split('=')[0]?.trim() ?? 'cookie';
    if (https && !/(?:^|;\s*)secure(?:;|$)/i.test(cookie)) {
      add('cookie-secure-missing', `Cookie 缺少 Secure：${name}`, 'medium', 'Cookie 可能通过 HTTP 发送。', '为会话 Cookie 设置 Secure。');
    }
    if (/(?:session|auth|token|sid)/i.test(name) && !/(?:^|;\s*)httponly(?:;|$)/i.test(cookie)) {
      add('cookie-httponly-missing', `会话 Cookie 缺少 HttpOnly：${name}`, 'medium', '脚本可读取会话 Cookie，扩大 XSS 影响。', '为会话 Cookie 设置 HttpOnly。');
    }
    if (!/(?:^|;\s*)samesite=(?:strict|lax|none)(?:;|$)/i.test(cookie)) {
      add('cookie-samesite-missing', `Cookie 缺少 SameSite：${name}`, 'low', lower.includes('samesite') ? 'SameSite 属性无法识别。' : '未显式限制跨站发送。', '根据业务设置 Strict 或 Lax；None 时必须同时使用 Secure。');
    } else if (/(?:^|;\s*)samesite=none(?:;|$)/i.test(cookie) && !/(?:^|;\s*)secure(?:;|$)/i.test(cookie)) {
      add('cookie-samesite-none-insecure', `Cookie SameSite=None 缺少 Secure：${name}`, 'medium', '浏览器会拒绝缺少 Secure 的 SameSite=None Cookie，可能导致会话行为异常。', 'SameSite=None 时必须同时设置 Secure，并重新评估跨站会话必要性。');
    }
  }
  return findings;
}

function checkCors(response: SecurityResponse, target: string, origin: string): SecurityFinding[] {
  const allowOrigin = header(response, 'access-control-allow-origin');
  const allowCredentials = header(response, 'access-control-allow-credentials')?.toLowerCase() === 'true';
  if (!allowOrigin) return [];
  if (allowOrigin === '*' && allowCredentials) {
    return [finding({
      scanner: 'dast', ruleId: 'dast.cors.wildcard-credentials', title: 'CORS 通配来源与凭据组合不安全',
      description: '响应同时声称允许任意来源和凭据；浏览器通常会拒绝该组合，但代理层配置可能被误读。',
      severity: 'high', confidence: 0.8, cwe: ['CWE-942'], url: target, method: 'GET',
      evidence: `Access-Control-Allow-Origin: *; Access-Control-Allow-Credentials: true`,
      remediation: '使用来源允许列表，不要反射未授权 Origin。',
    })];
  }
  if (allowOrigin === 'null' && allowCredentials) {
    return [finding({
      scanner: 'dast', ruleId: 'dast.cors.null-origin-credentials', title: 'CORS 允许 null 来源与凭据',
      description: '响应允许来自沙箱文档或本地文件的 null Origin 携带凭据读取数据。',
      severity: 'high', confidence: 0.9, cwe: ['CWE-942'], url: target, method: 'GET',
      remediation: '不要为 null Origin 授权；使用明确的可信来源允许列表。',
    })];
  }
  if (allowOrigin === origin && allowCredentials) {
    return [finding({
      scanner: 'dast', ruleId: 'dast.cors.origin-reflection', title: 'CORS 反射任意来源并允许凭据',
      description: `响应反射了未授权 Origin ${origin} 且允许凭据。`, severity: 'high', confidence: 0.92,
      cwe: ['CWE-942'], url: target, method: 'GET', remediation: '仅对预注册的可信来源返回 ACAO。',
    })];
  }
  if (allowOrigin === '*') {
    return [finding({
      scanner: 'dast', ruleId: 'dast.cors.wildcard', title: 'CORS 允许任意来源',
      description: '任意站点可读取不使用凭据的响应；如果接口返回敏感数据，仍构成风险。',
      severity: 'medium', confidence: 0.75, cwe: ['CWE-942'], url: target, method: 'GET',
      remediation: '按业务收紧来源允许列表。',
    })];
  }
  return [];
}

function replaceObjectId(input: string, id: string): string {
  const encoded = encodeURIComponent(id);
  return input.replace(/\{id\}/g, encoded).replace(/:id/g, encoded);
}

async function checkActiveProbes(config: Config, client: SecurityClient, target: string): Promise<SecurityFinding[]> {
  const findings: SecurityFinding[] = [];
  const nonce = randomBytes(6).toString('hex');
  const url = new URL(target);
  const parameter = ['url', 'next', 'redirect', 'target', 'webhook', 'q'].find((key) => url.searchParams.has(key)) ?? 'eyeguard_probe';
  const send = async (value: string): Promise<SecurityResponse> => {
    const probe = new URL(target);
    probe.searchParams.set(parameter, value);
    return client(probe.pathname + probe.search, { timeoutMs: config.security.dast.timeoutMs });
  };
  const baseline = await send(`eyeguard-${nonce}`);
  const sql = await send(`' OR '1'='1`);
  const sqlError = /(?:sql|syntax|database|mysql|postgres|sqlite|ora)-\d{3,}|sqlstate|unterminated quoted|sql injection/i;
  if (sqlError.test(sql.text)) {
    findings.push(finding({
      scanner: 'dast', ruleId: 'dast.injection.sql-error', title: '输入触发数据库错误特征',
      description: '主动 canary 输入使响应出现 SQL 错误特征，提示可能存在 SQL 注入。',
      severity: 'high', confidence: 0.78, cwe: ['CWE-89'], url: target, method: 'GET',
      remediation: '使用参数化查询，统一错误响应并限制数据库账号权限。',
    }));
  } else {
    const falseSql = await send(`' OR '1'='2`);
    if (sql.status !== falseSql.status) {
      findings.push(finding({
        scanner: 'dast', ruleId: 'dast.injection.sql-boolean-differential', title: '布尔注入探针产生状态码差异',
        description: '真/假条件的 canary 请求得到不同状态码，需要结合数据流确认 SQL 注入。',
        severity: 'medium', confidence: 0.55, cwe: ['CWE-89'], url: target, method: 'GET',
        remediation: '人工复核查询构造，改用参数化查询。',
      }));
    }
  }
  const xss = await send(`<script>window.__eyeguard_${nonce}=1</script>`);
  if (xss.text.includes(`<script>window.__eyeguard_${nonce}=1</script>`)) {
    findings.push(finding({
      scanner: 'dast', ruleId: 'dast.xss.reflection', title: 'HTML/脚本 canary 被未转义反射',
      description: '响应直接包含主动测试脚本片段，可能存在反射型 XSS。', severity: 'medium', confidence: 0.7,
      cwe: ['CWE-79'], url: target, method: 'GET', remediation: '按上下文输出编码，并使用 CSP 限制脚本执行。',
    }));
  }
  const commandMarker = `cmd_${nonce}_canary`;
  const command = await send(`; echo cmd_$(printf %s ${nonce})_canary`);
  if (command.text.includes(commandMarker) && !baseline.text.includes(commandMarker)) {
    findings.push(finding({
      scanner: 'dast', ruleId: 'dast.injection.command', title: '命令 canary 出现在响应中',
      description: '分隔符与 echo canary 被服务端执行并返回，提示命令注入。', severity: 'critical', confidence: 0.85,
      cwe: ['CWE-78'], url: target, method: 'GET', remediation: '禁止 shell 拼接，使用固定程序和参数数组。',
    }));
  }
  const traversal = await send('../../../../etc/passwd');
  if (/root:x:0:0:|\[(?:fonts|extensions)\]/i.test(traversal.text)) {
    findings.push(finding({
      scanner: 'dast', ruleId: 'dast.path-traversal', title: '路径穿越探针读取到系统文件特征',
      description: '响应包含 /etc/passwd 或 Windows 系统文件特征。', severity: 'high', confidence: 0.85,
      cwe: ['CWE-22'], url: target, method: 'GET', remediation: '规范化路径并限制在指定根目录，拒绝越界路径。',
    }));
  }
  if (config.security.dast.ssrfCallbackUrl) {
    const callbackAuth = authorizeSecurityTarget(config, config.security.dast.ssrfCallbackUrl);
    if (!callbackAuth.ok) throw new Error(`SSRF 回调未通过授权：${callbackAuth.reason}`);
    const callback = new URL(config.security.dast.ssrfCallbackUrl);
    callback.searchParams.set('eyeguard_probe', nonce);
    await send(callback.toString());
    findings.push(finding({
      scanner: 'dast', ruleId: 'dast.ssrf.callback-dispatched', title: 'SSRF 回调探针已发送，待人工核对',
      description: '主动请求已指示目标访问授权回调地址；是否真正发起出站请求必须由回调服务日志确认。',
      severity: 'info', confidence: 0.5, cwe: ['CWE-918'], url: target, method: 'GET',
      remediation: '核对回调服务是否收到唯一 nonce；同时限制服务端出站地址和协议。',
    }));
  }
  return findings;
}

async function checkUpload(config: Config, client: SecurityClient, target: string): Promise<SecurityFinding[]> {
  const upload = config.security.dast.upload;
  if (upload.allowedContentTypes.includes('*')) return [];
  const canaryType = ['text/html', 'application/x-eyeguard-canary', 'application/octet-stream']
    .find((type) => !upload.allowedContentTypes.includes(type)) ?? 'application/x-eyeguard-upload-canary';
  const form = new FormData();
  form.append(upload.field, new Blob(['<p>EyeGuard harmless upload canary</p>'], { type: canaryType }), upload.filename);
  const response = await client(upload.path, { method: 'POST', form });
  const contentType = header(response, 'content-type')?.toLowerCase() ?? '';
  if (response.status >= 200 && response.status < 300
    && (contentType.includes('text/html') || contentType.includes(canaryType) || response.text.includes(upload.filename))) {
    return [finding({
      scanner: 'dast', ruleId: 'dast.upload.unrestricted', title: '上传接口接受不在允许列表中的内容',
      description: `上传 ${upload.filename}（${canaryType}）返回成功且响应呈现 HTML、原内容类型或原文件名，需要确认存储类型与访问控制。`,
      severity: 'high', confidence: 0.72, cwe: ['CWE-434'], url: target, method: 'POST',
      remediation: '校验扩展名、MIME 与文件内容，使用随机存储名并禁止脚本执行。',
    })];
  }
  return [];
}

export async function scanDast(config: Config, target: string, budget: SecurityRequestBudget): Promise<ScannerOutcome> {
  const authorization = authorizeSecurityTarget(config, target);
  if (!authorization.ok) throw new Error(authorization.reason);
  const client = createSecurityClient(config, target, budget);
  const findings: SecurityFinding[] = [];
  const origin = 'https://eyeguard.invalid';
  const root = await client(new URL(target).pathname + new URL(target).search);
  findings.push(...checkHeaders(root, target));
  findings.push(...checkCors(root, target, origin));

  const preflight = await client(new URL(target).pathname, {
    method: 'OPTIONS',
    headers: {
      origin,
      'access-control-request-method': 'GET',
      'access-control-request-headers': 'authorization',
    },
  });
  findings.push(...checkCors(preflight, target, origin));
  const nullOrigin = await client(new URL(target).pathname, { headers: { origin: 'null' } });
  findings.push(...checkCors(nullOrigin, target, 'null'));
  const trace = await client(new URL(target).pathname, { method: 'TRACE' });
  if (trace.status < 400) {
    findings.push(finding({
      scanner: 'dast', ruleId: 'dast.method.trace-enabled', title: '目标允许 TRACE 方法',
      description: `TRACE 返回 ${trace.status}，可能暴露请求头或启用跨站跟踪。`, severity: 'medium', confidence: 0.8,
      cwe: ['CWE-16'], url: target, method: 'TRACE', remediation: '在服务器和反向代理层禁用 TRACE。',
    }));
  }

  for (const protectedPath of config.security.dast.protectedPaths) {
    const response = await client(protectedPath);
    if (!statusAllowed(response)) {
      findings.push(finding({
        scanner: 'dast', ruleId: 'dast.authz.protected-path-anonymous', title: '受保护路径可被匿名访问',
        description: `匿名请求 ${protectedPath} 返回 ${response.status}，预期为 401/403/404。`,
        severity: 'high', confidence: 0.9, cwe: ['CWE-306'], url: target, method: 'GET',
        remediation: '在服务端强制身份认证，不要仅依赖前端隐藏入口。',
      }));
    }
  }

  const identities = new Map(config.security.dast.identities.map((identity) => [identity.name, identity]));
  for (const object of config.security.dast.objects) {
    const owner = identities.get(object.ownerIdentity);
    const other = identities.get(object.otherIdentity);
    if (!owner || !other) throw new Error(`对象 ${object.name} 的身份配置缺失`);
    const ownerPath = replaceObjectId(object.path, object.ownerId);
    const otherPath = replaceObjectId(object.path, object.otherId);
    const ownerResponse = await client(ownerPath, identityOptions(owner));
    if (ownerResponse.status < 200 || ownerResponse.status >= 300) {
      throw new Error(`对象 ${object.name} 的所有者基线返回 ${ownerResponse.status}，无法执行 IDOR 对照`);
    }
    const otherResponse = await client(otherPath, identityOptions(other));
    if (otherResponse.status >= 200 && otherResponse.status < 300) {
      findings.push(finding({
        scanner: 'dast', ruleId: 'dast.authz.idor-read', title: `跨用户对象读取疑似越权：${object.name}`,
        description: `身份 ${object.otherIdentity} 可读取身份 ${object.ownerIdentity} 的对象，返回 ${otherResponse.status}。`,
        severity: 'high', confidence: 0.92, cwe: ['CWE-639'],
        url: target, method: 'GET', remediation: '在每次对象查询和操作中校验资源归属，不要只校验登录状态。',
      }));
    }
  }

  if (config.security.dast.active) {
    findings.push(...await checkActiveProbes(config, client, target));
    if (config.security.dast.upload.enabled) findings.push(...await checkUpload(config, client, target));
  }
  return {
    findings,
    reason: `DAST 为有限基线检查，不代表完整渗透测试；已发送 ${budget.count} 个安全请求（全局预算计数）。`,
  };
}

const FUZZ_PAYLOADS: unknown[] = [
  null, true, false, 0, -1, Number.MAX_SAFE_INTEGER, Number.MAX_VALUE, '', ' ', '\u0000',
  '👩🏽‍💻'.repeat(64), '<script>alert(1)</script>', "' OR '1'='1", '../../etc/passwd',
  [], [null, {}, [], 1], { nested: { value: null } }, { constructor: { prototype: { polluted: true } } },
  { ['__proto__']: { polluted: true } }, 'x'.repeat(8192),
];

const FUZZ_PARTIAL_FAILURE_MIN = 3;
const FUZZ_PARTIAL_FAILURE_RATIO = 0.2;

export async function scanFuzz(config: Config, target: string, budget: SecurityRequestBudget): Promise<ScannerOutcome> {
  const authorization = authorizeSecurityTarget(config, target);
  if (!authorization.ok) throw new Error(authorization.reason);
  const fuzz = config.security.dast.fuzz;
  const client = createSecurityClient(config, target, budget);
  const findings: SecurityFinding[] = [];
  let completed = 0;
  let failed = 0;
  const remaining = config.security.authorization.maxRequests - budget.count;
  const limit = Math.min(fuzz.maxRequests, Math.max(0, remaining));
  if (limit === 0) throw new Error('模糊测试没有可用授权请求预算');
  const seed = fuzz.seedBody !== null && typeof fuzz.seedBody === 'object' && !Array.isArray(fuzz.seedBody)
    ? fuzz.seedBody as Record<string, unknown>
    : { value: fuzz.seedBody };
  const keys = Object.keys(seed);
  for (let index = 0; index < limit; index += 1) {
    const key = keys[index % Math.max(1, keys.length)] ?? 'value';
    const payload = FUZZ_PAYLOADS[index % FUZZ_PAYLOADS.length];
    const body = JSON.stringify({ ...seed, [key]: payload });
    const fuzzUrl = new URL(fuzz.path, target);
    if (fuzz.method === 'GET') fuzzUrl.searchParams.set('eyeguard_fuzz', body);
    let response: SecurityResponse;
    try {
      response = await client(fuzzUrl.pathname + fuzzUrl.search, {
        method: fuzz.method,
        ...(fuzz.method === 'GET' ? {} : { body }),
        timeoutMs: fuzz.timeoutMs,
      });
      completed += 1;
    } catch {
      failed += 1;
      continue;
    }
    if (response.status >= 500) {
      findings.push(finding({
        scanner: 'fuzz', ruleId: 'fuzz.server-error', title: '畸形输入触发服务端错误',
        description: `有界模糊测试第 ${index + 1} 个输入返回 HTTP ${response.status}。`,
        severity: 'medium', confidence: 0.6, cwe: ['CWE-20'], url: target, method: fuzz.method,
        remediation: '校验输入类型、长度和结构，避免将内部异常直接返回给客户端。',
      }));
    }
    if (/(?:stack\s*trace|at\s+\w+\s*\([^\n]+:\d+:\d+\)|Traceback \(most recent call last\))/i.test(response.text)) {
      findings.push(finding({
        scanner: 'fuzz', ruleId: 'fuzz.stack-trace-disclosure', title: '响应泄露堆栈信息',
        description: `模糊测试输入触发包含堆栈特征的响应（HTTP ${response.status}）。`,
        severity: 'low', confidence: 0.65, cwe: ['CWE-209'], url: target, method: fuzz.method,
        remediation: '生产环境使用统一错误响应，详细堆栈仅写入受控服务端日志。',
      }));
    }
  }
  if (completed === 0) throw new Error('模糊测试未完成任何有效请求，目标不可用或请求全部失败');
  const materialFailure = failed >= Math.max(FUZZ_PARTIAL_FAILURE_MIN, Math.ceil(limit * FUZZ_PARTIAL_FAILURE_RATIO));
  return {
    findings,
    ...(materialFailure
      ? { error: `有界模糊测试失败率过高：${failed}/${limit} 个请求网络失败，结果不完整` }
      : {}),
    reason: `有界模糊测试最多 ${limit} 个请求，完成 ${completed} 个${
      failed > 0 ? `，网络失败 ${failed} 个（未计为漏洞）` : ''
    }。`,
  };
}
