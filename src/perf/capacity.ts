// E-503 容量与资源泄漏基线：环境指纹、资源曲线/泄漏趋势、SLO 回归评估与显式未采集边界。
import { readdirSync } from 'node:fs';
import os from 'node:os';
import { performance } from 'node:perf_hooks';
import type { PerfEnvironment } from './gate.js';

export const CAPACITY_SCHEMA = 'eyguard.capacity/1';
export const LEAK_REPORT_SCHEMA = 'eyguard.resource-leak/1';
export const CAPACITY_BOUNDARY = '容量/泄漏指标基于本进程采样与可在本机读取的临时目录条目，只反映本次采样窗口；未采集的打开端口/系统级句柄表/子进程表等以 notCollected 明示，不证明长稳无泄漏或跨平台性能一致；主机噪声疑似只作需复核线索而非代码回归。';

export interface ResourceSample {
  tMs: number;
  rssBytes: number;
  heapUsedBytes: number;
  externalBytes: number;
  activeHandles: number;
  activeRequests: number;
  tempEntries: number;
}

export interface ResourceLeakThresholds {
  maxRssGrowthBytes: number;
  maxHeapGrowthBytes: number;
  maxHandleGrowth: number;
  maxActiveRequestGrowth: number;
  maxTempEntryGrowth: number;
}

export interface ResourceLeakReport {
  schema: typeof LEAK_REPORT_SCHEMA;
  samples: ResourceSample[];
  slopes: { rssBytesPerSec: number; heapUsedBytesPerSec: number };
  thresholds: ResourceLeakThresholds;
  status: 'stable' | 'leak_suspected' | 'insufficient_samples';
  findings: string[];
  collected: string[];
  notCollected: string[];
  boundary: string;
}

export const DEFAULT_LEAK_THRESHOLDS: ResourceLeakThresholds = {
  maxRssGrowthBytes: 32 * 1024 * 1024,
  maxHeapGrowthBytes: 24 * 1024 * 1024,
  maxHandleGrowth: 16,
  maxActiveRequestGrowth: 8,
  maxTempEntryGrowth: 64,
};

export function hostEnvironment(): PerfEnvironment {
  const totalMem = os.totalmem();
  return {
    platform: `${process.platform}-${process.arch}`,
    arch: process.arch,
    cpuModel: os.cpus()[0]?.model ?? 'unknown',
    cpuCount: os.cpus().length,
    memoryBucketGb: Math.max(1, Math.round(totalMem / (1024 ** 3))),
    node: process.version,
  };
}

function countDirEntries(dir: string | undefined): number {
  if (!dir) return 0;
  try {
    return readdirSync(dir).length;
  } catch {
    return 0;
  }
}

export function sampleResources(startedAt: number, tempDir?: string): ResourceSample {
  const memory = process.memoryUsage();
  const activeHandles = typeof (process as unknown as { _getActiveHandles?: () => unknown[] })._getActiveHandles === 'function'
    ? (process as unknown as { _getActiveHandles: () => unknown[] })._getActiveHandles().length
    : 0;
  const activeRequests = typeof (process as unknown as { _getActiveRequests?: () => unknown[] })._getActiveRequests === 'function'
    ? (process as unknown as { _getActiveRequests: () => unknown[] })._getActiveRequests().length
    : 0;
  return {
    tMs: Math.round((performance.now() - startedAt) * 100) / 100,
    rssBytes: memory.rss,
    heapUsedBytes: memory.heapUsed,
    externalBytes: memory.external,
    activeHandles,
    activeRequests,
    tempEntries: countDirEntries(tempDir),
  };
}

export async function collectResourceSeries(input: {
  samples: number;
  intervalMs: number;
  tempDir?: string;
  sampler?: (startedAt: number, tempDir?: string) => ResourceSample;
  sleep?: (ms: number) => Promise<void>;
}): Promise<ResourceLeakReport> {
  const count = Math.max(1, Math.floor(input.samples));
  const began = performance.now();
  const sampler = input.sampler ?? sampleResources;
  const sleep = input.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const samples: ResourceSample[] = [];
  for (let index = 0; index < count; index += 1) {
    samples.push(sampler(index === 0 ? began : began, input.tempDir));
    if (index < count - 1 && input.intervalMs > 0) await sleep(input.intervalMs);
  }
  return analyzeResourceLeaks(samples, DEFAULT_LEAK_THRESHOLDS);
}

function slopePerSecond(samples: ResourceSample[], key: 'rssBytes' | 'heapUsedBytes'): number {
  if (samples.length < 2) return 0;
  const first = samples[0]!;
  const last = samples[samples.length - 1]!;
  const dtSec = (last.tMs - first.tMs) / 1000;
  if (!(dtSec > 0)) return 0;
  return Math.round(((last[key] - first[key]) / dtSec) * 100) / 100;
}

export function analyzeResourceLeaks(
  samples: ResourceSample[],
  thresholds: ResourceLeakThresholds = DEFAULT_LEAK_THRESHOLDS,
): ResourceLeakReport {
  const slopes = {
    rssBytesPerSec: slopePerSecond(samples, 'rssBytes'),
    heapUsedBytesPerSec: slopePerSecond(samples, 'heapUsedBytes'),
  };
  const findings: string[] = [];
  if (samples.length < 2) {
    return {
      schema: LEAK_REPORT_SCHEMA,
      samples,
      slopes,
      thresholds,
      status: 'insufficient_samples',
      findings: ['资源采样不足 2 个点，无法判断泄漏趋势'],
      collected: ['rssBytes', 'heapUsedBytes', 'externalBytes', 'activeHandles', 'activeRequests', 'tempEntries'],
      notCollected: ['openPorts', 'childProcessTable', 'systemHandleTable'],
      boundary: CAPACITY_BOUNDARY,
    };
  }
  const first = samples[0]!;
  const last = samples[samples.length - 1]!;
  if (last.rssBytes - first.rssBytes > thresholds.maxRssGrowthBytes) {
    findings.push(`RSS 增长 ${last.rssBytes - first.rssBytes} 字节超过阈值 ${thresholds.maxRssGrowthBytes}`);
  }
  if (last.heapUsedBytes - first.heapUsedBytes > thresholds.maxHeapGrowthBytes) {
    findings.push(`heapUsed 增长 ${last.heapUsedBytes - first.heapUsedBytes} 字节超过阈值 ${thresholds.maxHeapGrowthBytes}`);
  }
  if (last.activeHandles - first.activeHandles > thresholds.maxHandleGrowth) {
    findings.push(`活动句柄增长 ${last.activeHandles - first.activeHandles} 超过阈值 ${thresholds.maxHandleGrowth}`);
  }
  if (last.activeRequests - first.activeRequests > thresholds.maxActiveRequestGrowth) {
    findings.push(`活动请求增长 ${last.activeRequests - first.activeRequests} 超过阈值 ${thresholds.maxActiveRequestGrowth}`);
  }
  if (last.tempEntries - first.tempEntries > thresholds.maxTempEntryGrowth) {
    findings.push(`临时目录条目增长 ${last.tempEntries - first.tempEntries} 超过阈值 ${thresholds.maxTempEntryGrowth}`);
  }
  return {
    schema: LEAK_REPORT_SCHEMA,
    samples,
    slopes,
    thresholds,
    status: findings.length > 0 ? 'leak_suspected' : 'stable',
    findings,
    collected: ['rssBytes', 'heapUsedBytes', 'externalBytes', 'activeHandles', 'activeRequests', 'tempEntries'],
    notCollected: ['openPorts', 'childProcessTable', 'systemHandleTable'],
    boundary: CAPACITY_BOUNDARY,
  };
}

export interface SloTarget {
  name: string;
  metric: string;
  comparator: '<=' | '>=' | '<' | '>';
  target: number;
}

export interface SloEvaluation {
  passed: boolean;
  items: Array<{ name: string; metric: string; actual?: number; comparator: SloTarget['comparator']; target: number; passed: boolean; detail: string }>;
}

export function evaluateSlo(metrics: Record<string, number | undefined>, targets: SloTarget[]): SloEvaluation {
  const items = targets.map((target) => {
    const actual = metrics[target.metric];
    if (typeof actual !== 'number' || !Number.isFinite(actual)) {
      return { ...target, actual: undefined, passed: false, detail: `缺少指标 ${target.metric}，SLO 失败闭合` };
    }
    const passed = target.comparator === '<=' ? actual <= target.target
      : target.comparator === '>=' ? actual >= target.target
        : target.comparator === '<' ? actual < target.target
          : actual > target.target;
    return { ...target, actual, passed, detail: `${target.metric}=${actual} ${passed ? '满足' : '违反'} ${target.comparator} ${target.target}` };
  });
  return { passed: items.every((item) => item.passed), items };
}