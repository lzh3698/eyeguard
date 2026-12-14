import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

/**
 * 适配器契约套件（D-301）。
 *
 * 设计目标：在没有浏览器、没有真实设备的前提下，用本地假驱动（HTTP 服务、
 * 临时脚本、TCP 服务）跑通适配器的六类契约：
 *   正常 / 超时 / 畸形返回 / 部分失败 / 取消后资源释放 / 重试幂等。
 *
 * 规则：
 * - 每个适配器必须显式覆盖全部六类；不适用时返回 not_applicable 并写明原因，
 *   不允许静默跳过（与项目「零静默」原则一致）。
 * - 断言必须落在可观察行为（返回值、落盘产物、进程/连接状态）上，
 *   不允许只断言假驱动被调用次数。
 * - 浏览器 / 桌面适配器需要真实运行环境，归 D-301b，不在本套件内冒充通过。
 */

export const CONTRACT_MODES = [
  'normal',
  'timeout',
  'malformed',
  'partial_failure',
  'cancel_release',
  'retry_idempotent',
] as const;

export type ContractMode = (typeof CONTRACT_MODES)[number];

export const CONTRACT_MODE_LABELS: Record<ContractMode, string> = {
  normal: '正常路径',
  timeout: '超时',
  malformed: '畸形返回',
  partial_failure: '部分失败',
  cancel_release: '取消后资源释放',
  retry_idempotent: '重试幂等',
};

export interface ContractCaseResult {
  mode: ContractMode;
  status: 'passed' | 'not_applicable';
  /** 证据：断言了什么、观察到什么。not_applicable 时必须写明原因。 */
  detail: string;
}

export interface AdapterContractDriver {
  /** 适配器 id（web/api/cli/...）。 */
  id: string;
  /** 执行某一类契约，内部完成全部断言。 */
  run(mode: ContractMode): Promise<ContractCaseResult>;
  /** 清理驱动持有的端口/进程。即使用例失败也会调用。 */
  cleanup?(): Promise<void>;
}

export interface AdapterContractReport {
  adapter: string;
  results: ContractCaseResult[];
  passed: number;
  notApplicable: number;
}

/** 运行完整契约并强制六类全覆盖。 */
export async function runAdapterContract(
  driver: AdapterContractDriver,
): Promise<AdapterContractReport> {
  const results: ContractCaseResult[] = [];
  try {
    for (const mode of CONTRACT_MODES) {
      let result: ContractCaseResult;
      try {
        result = await driver.run(mode);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        throw new Error(`[${driver.id}] 契约「${CONTRACT_MODE_LABELS[mode]}」失败：${message}`);
      }
      assert.equal(
        result.mode,
        mode,
        `[${driver.id}] 契约返回的 mode 与请求不一致：期望 ${mode}，实际 ${result.mode}`,
      );
      assert.ok(
        result.detail.trim().length > 0,
        `[${driver.id}] 契约「${CONTRACT_MODE_LABELS[mode]}」缺少证据说明`,
      );
      if (result.status === 'not_applicable') {
        assert.ok(
          result.detail.trim().length >= 10,
          `[${driver.id}] 契约「${CONTRACT_MODE_LABELS[mode]}」标记不适用但未写明原因`,
        );
      }
      results.push(result);
    }
  } finally {
    await driver.cleanup?.();
  }
  assert.equal(
    results.length,
    CONTRACT_MODES.length,
    `[${driver.id}] 契约未覆盖全部 ${CONTRACT_MODES.length} 类用例`,
  );
  return {
    adapter: driver.id,
    results,
    passed: results.filter((item) => item.status === 'passed').length,
    notApplicable: results.filter((item) => item.status === 'not_applicable').length,
  };
}

export interface LocalHttpServer {
  url: string;
  port: number;
  /** 已接受的连接数 / 已关闭的连接数，用于验证取消后释放。 */
  stats(): { accepted: number; closed: number; active: number };
  close(): Promise<void>;
}

/**
 * 启动一个本地 HTTP 假驱动。handler 返回 'hang' 时保持连接不响应，
 * 直到客户端超时断开；返回 'reset' 时直接销毁 socket。
 */
export function startLocalHttpServer(
  handler: (request: http.IncomingMessage, response: http.ServerResponse) => void | 'hang' | 'reset',
): Promise<LocalHttpServer> {
  let accepted = 0;
  let closed = 0;
  const sockets = new Set<import('node:net').Socket>();
  const server = http.createServer((request, response) => {
    const result = handler(request, response);
    if (result === 'hang') return;
    if (result === 'reset') {
      request.socket.destroy();
      return;
    }
  });
  server.on('connection', (socket) => {
    accepted += 1;
    sockets.add(socket);
    socket.once('close', () => {
      closed += 1;
      sockets.delete(socket);
    });
  });
  return new Promise<LocalHttpServer>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address() as AddressInfo;
      resolve({
        url: `http://127.0.0.1:${address.port}`,
        port: address.port,
        stats: () => ({ accepted, closed, active: sockets.size }),
        close: () => new Promise<void>((done) => {
          for (const socket of sockets) socket.destroy();
          server.close(() => done());
        }),
      });
    });
  });
}

/** 等待条件成立；超时抛错并带上最后一次观察值。 */
export async function waitFor(
  check: () => boolean | Promise<boolean>,
  description: string,
  timeoutMs = 3000,
  intervalMs = 50,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let last = false;
  for (;;) {
    last = await check();
    if (last) return;
    if (Date.now() >= deadline) {
      throw new Error(`等待超时（${timeoutMs}ms）：${description}，最后一次结果=${last}`);
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
}

/** 判断进程是否仍存活（仅用于验证超时/取消后没有残留子进程）。 */
export function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
