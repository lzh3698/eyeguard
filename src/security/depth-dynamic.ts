// E-204 安全审查深度（动态）：显式授权的 BOLA 写/删负向测试、状态化 fuzz、
// 并发/重放/幂等检查与回调确认的 SSRF/注入探针；全部失败或不确认均显式披露。
import { randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { SecurityFinding } from '../types.js';
import { finding } from './common.js';
import { redactText } from './redact.js';
import { truncate } from '../util.js';

export const DEPTH_DYNAMIC_BOUNDARY = '动态安全深度检查仅在显式授权（--authorize 非空）且仅访问声明的主目标/本地回调地址时执行；BOLA 写/删仅在 spec 显式列出方法时发送，并携带无害 canary 载荷；状态化 fuzz/并发/重放/幂等只根据响应差异与状态码给出需复核线索，不证明业务幂等或不存在漏洞；SSRF/注入回调仅在本地临时回调服务真实收到请求时确认，未收到回调不表示不存在漏洞；所有请求受 maxRequests 预算与 timeout 限制，不替代完整渗透测试。';

export interface DepthIdentity {
  name: string;
  headers?: Record<string, string>;
  cookies?: Record<string, string>;
}

export interface DepthBolaSpec {
  name: string;
  path: string;
  ownerId: string;
  ownerIdentity: string;
  otherIdentity: string;
  methods?: string[];
}

export interface DepthReplaySpec {
  name: string;
  path: string;
  method?: string;
  body?: unknown;
  identity?: string;
  repeats?: number;
  concurrency?: number;
  idempotencyHeader?: string;
  idempotencyKey?: string;
}

export interface DepthStatefulFuzzSpec {
  name: string;
  path: string;
  method?: string;
  seedBody?: unknown;
  field?: string;
  payloads?: unknown[];
  steps?: number;
  stateKey?: string;
  nextPath?: string;
  timeoutMs?: number;
}

export interface DepthCallbackSpec {
  name: string;
  path: string;
  method?: string;
  param?: string;
  inject?: 'query' | 'body' | 'path';
  payloads?: string[];
  callbackTimeoutMs?: number;
}

export interface SecurityDepthDynamicSpec {
  baseUrl: string;
  timeoutMs?: number;
  maxRequests?: number;
  identities?: DepthIdentity[];
  bola?: DepthBolaSpec[];
  replay?: DepthReplaySpec[];
  statefulFuzz?: DepthStatefulFuzzSpec[];
  callback?: DepthCallbackSpec[];
}

export interface DynamicRequestResult {
  status: number;
  text: string;
  headers: Record<string, string>;
}

export interface DepthDynamicRunResult {
  findings: SecurityFinding[];
  checks: Array<{ kind: string; name: string; status: string; detail: string; evidence?: string[] }>;
  requests: number;
  incomplete: string[];
  boundary: string;
}

type Requester = (pathOrUrl: string, init: { method: string; headers: Record<string, string>; body?: string; timeoutMs: number }) => Promise<DynamicRequestResult>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function nonEmpty(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

type NormalizedSpec = SecurityDepthDynamicSpec & { timeoutMs: number; maxRequests: number };

function normalizeSpec(input: unknown): NormalizedSpec {
  if (!isRecord(input)) throw new Error('dynamic spec 必须是 JSON 对象');
  if (!nonEmpty(input.baseUrl)) throw new Error('dynamic spec.baseUrl 必须是非空 URL');
  let baseUrl: URL;
  try { baseUrl = new URL(input.baseUrl); } catch { throw new Error('dynamic spec.baseUrl 不是合法 URL'); }
  if (!['http:', 'https:'].includes(baseUrl.protocol)) throw new Error('dynamic spec.baseUrl 只支持 http/https');
  if (baseUrl.username || baseUrl.password) throw new Error('dynamic spec.baseUrl 不能内嵌凭据');
  const maxRequests = input.maxRequests === undefined ? 80 : Number(input.maxRequests);
  if (!Number.isInteger(maxRequests) || maxRequests < 1 || maxRequests > 500) throw new Error('dynamic spec.maxRequests 必须是 1~500 整数');
  const timeoutMs = input.timeoutMs === undefined ? 5000 : Number(input.timeoutMs);
  if (!Number.isInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 30000) throw new Error('dynamic spec.timeoutMs 必须是 100~30000 整数');
  const identities = input.identities === undefined ? [] : input.identities;
  if (!Array.isArray(identities)) throw new Error('dynamic spec.identities 必须是数组');
  for (const item of identities) {
    if (!isRecord(item) || !nonEmpty(item.name)) throw new Error('dynamic spec.identities[] 需要 name');
  }
  return { ...(input as unknown as SecurityDepthDynamicSpec), baseUrl: input.baseUrl.trim(), maxRequests, timeoutMs };
}

function identityHeaders(identity: DepthIdentity | undefined): Record<string, string> {
  const headers: Record<string, string> = { ...(identity?.headers ?? {}) };
  if (identity?.cookies && Object.keys(identity.cookies).length > 0) {
    headers.cookie = Object.entries(identity.cookies).map(([key, value]) => `${key}=${value}`).join('; ');
  }
  return headers;
}

function replaceObjectId(template: string, id: string): string {
  return template.replace(/\{id\}/g, encodeURIComponent(id)).replace(/:id/g, encodeURIComponent(id));
}

function samePath(base: URL, input: string): URL {
  const url = new URL(input, base);
  if (url.origin !== base.origin || url.username || url.password) throw new Error(`动态安全请求越出授权目标源：${input}`);
  return url;
}

async function createRequester(spec: NormalizedSpec, maxRequests: number): Promise<{ request: Requester; count: () => number }> {
  const base = new URL(spec.baseUrl);
  let count = 0;
  const request: Requester = async (pathOrUrl, init) => {
    if (count >= maxRequests) throw new Error(`动态安全深度请求超过 maxRequests=${maxRequests} 预算`);
    count += 1;
    const url = samePath(base, pathOrUrl);
    let response: Response;
    try {
      response = await fetch(url, {
        method: init.method,
        headers: init.headers,
        ...(init.body !== undefined ? { body: init.body } : {}),
        redirect: 'error',
        signal: AbortSignal.timeout(init.timeoutMs),
      });
    } catch (error) {
      throw new Error(`请求失败 ${init.method} ${url.pathname}：${(error as Error).message}`);
    }
    const text = await response.text().catch(() => '');
    return {
      status: response.status,
      text: text.slice(0, 128 * 1024),
      headers: Object.fromEntries(response.headers.entries()),
    };
  };
  return { request, count: () => count };
}

function jsonBody(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  return JSON.stringify(value);
}

function compactBody(text: string): string {
  return truncate(redactText(text.replace(/\s+/g, ' ').trim()), 160);
}

function idValue(text: string): string | undefined {
  try {
    const parsed = JSON.parse(text) as unknown;
    if (isRecord(parsed)) {
      for (const key of ['id', 'objectId', 'orderId', 'token', 'key']) {
        const value = parsed[key];
        if (typeof value === 'string' || typeof value === 'number') return String(value);
      }
      if (isRecord(parsed.data)) return idValue(JSON.stringify(parsed.data));
    }
  } catch { /* 非 JSON 响应 */ }
  return undefined;
}

function numericFields(text: string): Record<string, number> {
  const explicit = text.match(/"(?:count|total|duplicates|created|balance|items)"\s*:\s*(\d+(?:\.\d+)?)/gi) ?? [];
  const out: Record<string, number> = {};
  for (const item of explicit) {
    const match = /"([^"]+)"\s*:\s*(\d+(?:\.\d+)?)/.exec(item);
    if (match) out[match[1]!.toLowerCase()] = Number(match[2]);
  }
  return out;
}

async function runBola(spec: NormalizedSpec, request: Requester, identities: Map<string, DepthIdentity>): Promise<{ findings: SecurityFinding[]; checks: DepthDynamicRunResult['checks']; incomplete: string[] }> {
  const findings: SecurityFinding[] = [];
  const checks: DepthDynamicRunResult['checks'] = [];
  const incomplete: string[] = [];
  for (const item of spec.bola ?? []) {
    if (!nonEmpty(item.name) || !nonEmpty(item.path) || !nonEmpty(item.ownerId)) {
      incomplete.push(`bola 条目缺少 name/path/ownerId：${String(item?.name ?? '?')}`);
      continue;
    }
    const owner = identities.get(item.ownerIdentity);
    const other = identities.get(item.otherIdentity);
    if (!owner || !other) {
      incomplete.push(`bola ${item.name} 引用了不存在的身份`);
      continue;
    }
    const ownerPath = replaceObjectId(item.path, item.ownerId);
    const methods = (item.methods && item.methods.length > 0 ? item.methods : ['GET']).map((method) => method.toUpperCase());
    for (const method of methods) {
      const write = method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS';
      const body = write ? JSON.stringify({ eyeguard_canary: true, note: 'authorized-bola-negative-test' }) : undefined;
      try {
        if (method === 'GET') {
          const baseline = await request(ownerPath, { method: 'GET', headers: identityHeaders(owner), timeoutMs: spec.timeoutMs });
          if (baseline.status < 200 || baseline.status >= 300) {
            incomplete.push(`bola ${item.name} owner 基线返回 ${baseline.status}，无法执行负向对照`);
            break;
          }
        }
        const otherResponse = await request(ownerPath, {
          method,
          headers: { ...identityHeaders(other), ...(body ? { 'content-type': 'application/json' } : {}) },
          ...(body ? { body } : {}),
          timeoutMs: spec.timeoutMs,
        });
        const success = otherResponse.status >= 200 && otherResponse.status < 300;
        if (!success) {
          checks.push({ kind: 'bola', name: item.name, status: 'passed', detail: `${method} ${ownerPath} 以 ${item.otherIdentity} 身份返回 ${otherResponse.status}` });
          continue;
        }
        const ruleId = method === 'GET' ? 'dast.authz.bola-read' : `dast.authz.bola-${method.toLowerCase()}`;
        findings.push(finding({
          scanner: 'dast',
          ruleId,
          title: `跨用户对象${method === 'GET' ? '读取' : `写/删(${method})`}疑似越权：${item.name}`,
          description: `身份 ${item.otherIdentity} 对身份 ${item.ownerIdentity} 的对象路径 ${ownerPath} 发起 ${method} 返回 ${otherResponse.status}，超出对象归属授权。`,
          severity: 'high',
          confidence: method === 'GET' ? 0.93 : 0.9,
          cwe: ['CWE-639'],
          url: spec.baseUrl,
          method,
          evidence: `owner=${item.ownerIdentity} other=${item.otherIdentity} path=${ownerPath} status=${otherResponse.status} body=${compactBody(otherResponse.text)}`,
          remediation: '在服务端对每个对象操作（读/改/删）校验资源归属与角色权限，不依赖前端隐藏或仅校验登录态。',
        }));
        checks.push({ kind: 'bola', name: item.name, status: 'finding', detail: `${method} ${ownerPath} 以 ${item.otherIdentity} 身份返回 ${otherResponse.status}` });
      } catch (error) {
        incomplete.push(`bola ${item.name} ${method} 请求失败：${(error as Error).message}`);
      }
    }
  }
  return { findings, checks, incomplete };
}

function responseSignature(result: DynamicRequestResult): string {
  return `${result.status}|${result.text.replace(/\s+/g, ' ').trim()}`;
}

async function runReplay(spec: NormalizedSpec, request: Requester, identities: Map<string, DepthIdentity>): Promise<{ findings: SecurityFinding[]; checks: DepthDynamicRunResult['checks']; incomplete: string[] }> {
  const findings: SecurityFinding[] = [];
  const checks: DepthDynamicRunResult['checks'] = [];
  const incomplete: string[] = [];
  for (const item of spec.replay ?? []) {
    if (!nonEmpty(item.name) || !nonEmpty(item.path)) {
      incomplete.push(`replay 条目缺少 name/path：${String(item?.name ?? '?')}`);
      continue;
    }
    const identity = item.identity ? identities.get(item.identity) : undefined;
    if (item.identity && !identity) {
      incomplete.push(`replay ${item.name} 引用了不存在的身份 ${item.identity}`);
      continue;
    }
    const method = (item.method ?? 'POST').toUpperCase();
    const repeats = item.repeats === undefined ? 3 : Number(item.repeats);
    const concurrency = item.concurrency === undefined ? 1 : Number(item.concurrency);
    if (!Number.isInteger(repeats) || repeats < 2 || repeats > 10) {
      incomplete.push(`replay ${item.name} repeats 必须是 2~10 整数`);
      continue;
    }
    if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 5) {
      incomplete.push(`replay ${item.name} concurrency 必须是 1~5 整数`);
      continue;
    }
    const headers: Record<string, string> = { ...identityHeaders(identity) };
    const body = jsonBody(item.body);
    if (body !== undefined) headers['content-type'] = 'application/json';
    const keyHeader = item.idempotencyHeader?.trim();
    if (keyHeader) headers[keyHeader] = item.idempotencyKey ?? `eyeguard-${randomBytes(6).toString('hex')}`;
    try {
      const results: DynamicRequestResult[] = [];
      if (concurrency > 1) {
        const batches = Math.ceil(repeats / concurrency);
        for (let batch = 0; batch < batches; batch += 1) {
          const size = Math.min(concurrency, repeats - batch * concurrency);
          const chunk = await Promise.all(Array.from({ length: size }, () => request(item.path, {
            method, headers, ...(body !== undefined ? { body } : {}), timeoutMs: spec.timeoutMs,
          })));
          results.push(...chunk);
          if (results.some((entry) => entry.status >= 500)) {
            findings.push(finding({
              scanner: 'fuzz', ruleId: 'depth.concurrency.server-error', title: `并发重放触发服务端错误：${item.name}`,
              description: `并发 ${concurrency} 个相同 ${method} 请求中至少一个返回 5xx，可能为竞态或未处理冲突。`,
              severity: 'medium', confidence: 0.7, cwe: ['CWE-362'], url: spec.baseUrl, method,
              evidence: results.map((entry) => entry.status).join(','),
              remediation: '对并发写操作加锁/幂等键/冲突处理并返回稳定错误。',
            }));
            break;
          }
        }
      } else {
        for (let index = 0; index < repeats; index += 1) {
          results.push(await request(item.path, { method, headers, ...(body !== undefined ? { body } : {}), timeoutMs: spec.timeoutMs }));
        }
      }
      const statuses = results.map((entry) => entry.status);
      const successful = results.filter((entry) => entry.status >= 200 && entry.status < 300);
      const uniqueSignatures = [...new Set(results.map(responseSignature))];
      const ids = [...new Set(successful.map((entry) => idValue(entry.text)).filter((value): value is string => Boolean(value)))];
      const numeric = results.map((entry) => numericFields(entry.text));
      const numericChanged = numeric.some((entry, index) => index > 0 && Object.keys(entry).some((key) => numeric[0]![key] !== entry[key]));
      const serverError = statuses.some((status) => status >= 500);
      const duplicateIds = successful.length > 1 && ids.length > 1;
      const statusSpread = new Set(statuses).size > 1;
      if (duplicateIds) {
        findings.push(finding({
          scanner: 'fuzz', ruleId: concurrency > 1 ? 'depth.concurrency.duplicate-side-effect' : 'depth.idempotency.replay-sensitive',
          title: `${concurrency > 1 ? '并发' : '重放'}相同请求创建了多个不同对象 ID：${item.name}`,
          description: `相同 ${method} 请求${keyHeader ? `携带相同 ${keyHeader}` : '未携带幂等键'}重复 ${repeats} 次，${successful.length} 个 2xx 响应返回了不同对象 ID：${ids.join(', ')}，疑似重复副作用/幂等缺失。`,
          severity: 'high', confidence: 0.86, cwe: ['CWE-362', 'CWE-837'], url: spec.baseUrl, method,
          evidence: `statuses=${statuses.join(',')} ids=${ids.join(',')} concurrency=${concurrency} repeats=${repeats}`,
          remediation: '对创建/支付/提交类操作强制幂等键并原子去重，冲突时返回 409/200 且复用首次结果。',
        }));
      } else if (statusSpread || (successful.length > 1 && uniqueSignatures.length > 1) || numericChanged) {
        findings.push(finding({
          scanner: 'fuzz', ruleId: 'depth.idempotency.replay-inconsistent', title: `重复请求响应不一致：${item.name}`,
          description: `相同 ${method} 请求重复 ${repeats} 次得到不同状态或响应内容${numericChanged ? '（计数字段变化）' : ''}，需要确认是否存在不可控副作用。`,
          severity: 'medium', confidence: 0.72, cwe: ['CWE-837'], url: spec.baseUrl, method,
          evidence: `statuses=${statuses.join(',')} signatures=${uniqueSignatures.length}${numericChanged ? ' numericChanged=true' : ''} samples=${results.slice(0, 2).map((entry) => compactBody(entry.text)).join(' | ')}`,
          remediation: '明确幂等语义：重复请求应返回一致结果或明确冲突状态，并记录幂等键。',
        }));
      }
      if (serverError && !findings.some((entry) => entry.ruleId === 'depth.concurrency.server-error')) {
        findings.push(finding({
          scanner: 'fuzz', ruleId: 'depth.idempotency.server-error', title: `重复请求触发服务端错误：${item.name}`,
          description: `重复 ${method} 请求出现 5xx（${statuses.join(',')}）。`,
          severity: 'medium', confidence: 0.7, cwe: ['CWE-837'], url: spec.baseUrl, method,
          evidence: statuses.join(','),
          remediation: '对重复/冲突请求返回稳定 4xx 或幂等结果，避免未捕获异常。',
        }));
      }
      checks.push({
        kind: concurrency > 1 ? 'concurrency' : 'replay',
        name: item.name,
        status: findings.some((entry) => entry.title.includes(item.name)) ? 'finding' : 'passed',
        detail: `method=${method} repeats=${repeats} concurrency=${concurrency} statuses=${statuses.join(',')}`,
      });
    } catch (error) {
      incomplete.push(`replay ${item.name} 请求失败：${(error as Error).message}`);
    }
  }
  return { findings, checks, incomplete };
}

const STATEFUL_DEFAULT_PAYLOADS: unknown[] = [
  null, true, 0, -1, '', ' ', '\u0000', '<script>alert(1)</script>', "' OR '1'='1",
  '../../etc/passwd', [], {}, { nested: { value: null } }, { ['__proto__']: { polluted: true } }, 'x'.repeat(2048),
];

async function runStatefulFuzz(spec: NormalizedSpec, request: Requester, identities: Map<string, DepthIdentity>): Promise<{ findings: SecurityFinding[]; checks: DepthDynamicRunResult['checks']; incomplete: string[] }> {
  const findings: SecurityFinding[] = [];
  const checks: DepthDynamicRunResult['checks'] = [];
  const incomplete: string[] = [];
  for (const item of spec.statefulFuzz ?? []) {
    if (!nonEmpty(item.name) || !nonEmpty(item.path)) {
      incomplete.push(`statefulFuzz 条目缺少 name/path：${String(item?.name ?? '?')}`);
      continue;
    }
    const method = (item.method ?? 'POST').toUpperCase();
    const steps = item.steps === undefined ? 4 : Number(item.steps);
    if (!Number.isInteger(steps) || steps < 1 || steps > 20) {
      incomplete.push(`statefulFuzz ${item.name} steps 必须是 1~20 整数`);
      continue;
    }
    const payloads = Array.isArray(item.payloads) && item.payloads.length > 0 ? item.payloads : STATEFUL_DEFAULT_PAYLOADS;
    const field = item.field?.trim() || 'value';
    const seed = isRecord(item.seedBody) ? { ...item.seedBody } : { [field]: item.seedBody ?? 'seed' };
    let currentPath = item.path;
    let state = '';
    const timeoutMs = item.timeoutMs ?? spec.timeoutMs;
    try {
      for (let step = 0; step < steps; step += 1) {
        const payload = payloads[step % payloads.length];
        const bodyObject: Record<string, unknown> = { ...seed, [field]: payload };
        if (state && field !== 'state') bodyObject.state = state;
        const pathForStep = state
          ? currentPath.replace(/\{state\}/g, encodeURIComponent(state)).replace(/\{id\}/g, encodeURIComponent(state))
          : currentPath.replace(/\{state\}/g, '').replace(/\{id\}/g, '');
        const headers: Record<string, string> = { 'content-type': 'application/json' };
        const identity = spec.identities?.find((entry) => entry.name === 'default');
        Object.assign(headers, identityHeaders(identity));
        const response = await request(pathForStep || '/', {
          method, headers, body: JSON.stringify(bodyObject), timeoutMs,
        });
        const stackTrace = /(?:stack\s*trace|at\s+\w+\s*\([^\n]+:\d+:\d+\)|Traceback \(most recent call last\))/i.test(response.text);
        if (response.status >= 500) {
          findings.push(finding({
            scanner: 'fuzz', ruleId: 'fuzz.stateful.server-error', title: `状态化 fuzz 第 ${step + 1} 步触发服务端错误：${item.name}`,
            description: `按种子状态连续发送 ${method} ${pathForStep || '/'}，第 ${step + 1}/${steps} 步返回 HTTP ${response.status}（状态链携带=${Boolean(state)}）。`,
            severity: 'medium', confidence: 0.66, cwe: ['CWE-20'], url: spec.baseUrl, method,
            evidence: `step=${step + 1} path=${pathForStep || '/'} status=${response.status} state=${state ? 'carried' : 'none'} body=${compactBody(response.text)}`,
            remediation: '对每一步状态输入做类型/长度校验，保持状态机转换失败闭合并返回稳定 4xx。',
          }));
        }
        if (stackTrace) {
          findings.push(finding({
            scanner: 'fuzz', ruleId: 'fuzz.stateful.stack-trace-disclosure', title: `状态化 fuzz 响应泄露堆栈：${item.name}`,
            description: `第 ${step + 1} 步响应包含堆栈/回溯特征（HTTP ${response.status}）。`,
            severity: 'low', confidence: 0.65, cwe: ['CWE-209'], url: spec.baseUrl, method,
            evidence: `step=${step + 1} status=${response.status} body=${compactBody(response.text)}`,
            remediation: '统一错误响应，堆栈仅写服务端受控日志。',
          }));
        }
        if (item.stateKey) {
          const parsed = (() => { try { return JSON.parse(response.text) as unknown; } catch { return undefined; } })();
          if (isRecord(parsed) && (typeof parsed[item.stateKey] === 'string' || typeof parsed[item.stateKey] === 'number')) {
            state = String(parsed[item.stateKey]);
          } else if (isRecord(parsed) && isRecord(parsed.data) && (typeof parsed.data[item.stateKey] === 'string' || typeof parsed.data[item.stateKey] === 'number')) {
            state = String(parsed.data[item.stateKey]);
          } else {
            state = '';
          }
        }
        if (item.nextPath) currentPath = item.nextPath;
      }
      checks.push({ kind: 'stateful-fuzz', name: item.name, status: findings.some((entry) => entry.title.includes(item.name)) ? 'finding' : 'passed', detail: `steps=${steps} method=${method}` });
    } catch (error) {
      incomplete.push(`statefulFuzz ${item.name} 请求失败：${(error as Error).message}`);
    }
  }
  return { findings, checks, incomplete };
}

function startCallbackServer(): Promise<{ url: string; hits: Array<{ url: string; nonce: string }>; waitFor: (nonce: string, timeoutMs: number) => Promise<boolean>; close: () => Promise<void> }> {
  return new Promise((resolve, reject) => {
    const hits: Array<{ url: string; nonce: string }> = [];
    const waiters = new Map<string, (hit: boolean) => void>();
    const server = createServer((req: IncomingMessage, res: ServerResponse) => {
      const requestUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
      const nonce = requestUrl.searchParams.get('nonce') ?? requestUrl.pathname.split('/').pop() ?? '';
      hits.push({ url: req.url ?? '/', nonce });
      const waiter = waiters.get(nonce);
      if (waiter) { waiters.delete(nonce); waiter(true); }
      res.statusCode = 200;
      res.end('ok');
    });
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address() as AddressInfo;
      resolve({
        url: `http://127.0.0.1:${address.port}`,
        hits,
        waitFor: (nonce, timeoutMs) => new Promise<boolean>((resolveWait) => {
          if (hits.some((hit) => hit.nonce === nonce)) { resolveWait(true); return; }
          const timer = setTimeout(() => { waiters.delete(nonce); resolveWait(false); }, timeoutMs);
          waiters.set(nonce, (hit) => { clearTimeout(timer); resolveWait(hit); });
        }),
        close: () => new Promise<void>((resolveClose) => server.close(() => resolveClose())),
      });
    });
  });
}

async function runCallbacks(spec: NormalizedSpec, request: Requester, identities: Map<string, DepthIdentity>): Promise<{ findings: SecurityFinding[]; checks: DepthDynamicRunResult['checks']; incomplete: string[] }> {
  const findings: SecurityFinding[] = [];
  const checks: DepthDynamicRunResult['checks'] = [];
  const incomplete: string[] = [];
  if (!spec.callback || spec.callback.length === 0) return { findings, checks, incomplete };
  const callbackServer = await startCallbackServer();
  try {
    for (const item of spec.callback) {
      if (!nonEmpty(item.name) || !nonEmpty(item.path)) {
        incomplete.push(`callback 条目缺少 name/path：${String(item?.name ?? '?')}`);
        continue;
      }
      const inject = item.inject ?? 'query';
      const param = item.param?.trim() || 'url';
      const method = (item.method ?? 'GET').toUpperCase();
      const payloads = Array.isArray(item.payloads) && item.payloads.length > 0 ? item.payloads : ['{callback}'];
      const timeoutMs = item.callbackTimeoutMs ?? 1500;
      const identity = identities.get('default');
      for (const payloadTemplate of payloads) {
        const nonce = randomBytes(6).toString('hex');
        const callbackUrl = `${callbackServer.url}/cb/${nonce}?nonce=${nonce}`;
        const payload = String(payloadTemplate).replace(/\{callback\}/g, callbackUrl);
        let pathForRequest = item.path;
        let body: string | undefined;
        const headers: Record<string, string> = { ...identityHeaders(identity) };
        if (inject === 'query') {
          const url = new URL(item.path, spec.baseUrl);
          url.searchParams.set(param, payload);
          pathForRequest = `${url.pathname}${url.search}`;
        } else if (inject === 'body') {
          body = JSON.stringify({ [param]: payload });
          headers['content-type'] = 'application/json';
        } else {
          pathForRequest = item.path.replace(/\{value\}/g, encodeURIComponent(payload)).replace(/:value/g, encodeURIComponent(payload));
        }
        try {
          const response = await request(pathForRequest, {
            method,
            headers,
            ...(body !== undefined ? { body } : {}),
            timeoutMs: spec.timeoutMs,
          });
          const confirmed = await callbackServer.waitFor(nonce, timeoutMs);
          if (confirmed) {
            findings.push(finding({
              scanner: 'dast', ruleId: 'dast.ssrf.callback-confirmed', title: `回调服务真实收到目标出站请求：${item.name}`,
              description: `注入点 ${param}（${inject}）的 payload 含授权本地回调 URL，目标处理请求（HTTP ${response.status}）后实际访问了回调服务，确认存在服务端请求伪造/注入回调能力。`,
              severity: 'high', confidence: 0.94, cwe: ['CWE-918'], url: spec.baseUrl, method,
              evidence: `nonce=${nonce} callbackHit=true targetStatus=${response.status} payload=${compactBody(payload)}`,
              remediation: '禁止用户输入控制服务端出站目标，使用域名/协议/网段白名单并阻断回环与元数据地址。',
            }));
            checks.push({ kind: 'callback', name: item.name, status: 'finding', detail: `callback confirmed nonce=${nonce} targetStatus=${response.status}` });
          } else {
            checks.push({ kind: 'callback', name: item.name, status: 'not_confirmed', detail: `targetStatus=${response.status} 未在 ${timeoutMs}ms 内收到回调；不表示不存在漏洞，仅未确认` });
          }
        } catch (error) {
          incomplete.push(`callback ${item.name} 请求失败：${(error as Error).message}`);
        }
      }
    }
  } finally {
    await callbackServer.close();
  }
  return { findings, checks, incomplete };
}

export async function runSecurityDepthDynamic(specInput: unknown): Promise<DepthDynamicRunResult> {
  const spec = normalizeSpec(specInput);
  const { request, count } = await createRequester(spec, spec.maxRequests);
  const identities = new Map((spec.identities ?? []).map((identity) => [identity.name, identity]));
  const findings: SecurityFinding[] = [];
  const checks: DepthDynamicRunResult['checks'] = [];
  const incomplete: string[] = [];
  for (const runner of [
    () => runBola(spec, request, identities),
    () => runReplay(spec, request, identities),
    () => runStatefulFuzz(spec, request, identities),
    () => runCallbacks(spec, request, identities),
  ]) {
    const outcome = await runner();
    findings.push(...outcome.findings);
    checks.push(...outcome.checks);
    incomplete.push(...outcome.incomplete);
  }
  return {
    findings,
    checks,
    requests: count(),
    incomplete,
    boundary: DEPTH_DYNAMIC_BOUNDARY,
  };
}
