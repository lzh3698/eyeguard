import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import {
  classifyPerfGate,
  comparePerf,
  environmentFingerprint,
  evaluateBaselineEnvironment,
  type PerfBaseline,
  type PerfEnvironment,
} from '../src/perf/gate.js';
import {
  CAPACITY_BOUNDARY,
  LEAK_REPORT_SCHEMA,
  analyzeResourceLeaks,
  collectResourceSeries,
  evaluateSlo,
  hostEnvironment,
  sampleResources,
  type ResourceSample,
} from '../src/perf/capacity.js';

function env(overrides: Partial<PerfEnvironment> = {}): PerfEnvironment {
  return {
    platform: 'win32-x64',
    arch: 'x64',
    cpuModel: 'Test CPU',
    cpuCount: 8,
    memoryBucketGb: 16,
    node: 'v24',
    ...overrides,
  };
}

function baseline(overrides: Partial<PerfBaseline> = {}): PerfBaseline {
  return {
    schemaVersion: 'eyeguard.perf/1',
    recordedAt: '2026-12-27T00:00:00.000Z',
    node: 'v24',
    platform: 'win32-x64',
    cpuModel: 'Test CPU',
    cpuCount: 8,
    memoryBucketGb: 16,
    hardwareFingerprint: environmentFingerprint(env()),
    thresholdPct: 20,
    operations: {
      op: { p95Ms: 100, medianMs: 80, samples: 25, workload: 'test' },
    },
    ...overrides,
  };
}

test('E-503 环境指纹与平台/硬件基线匹配：不一致显式跳过不冒充通过', () => {
  const current = env();
  const fp = environmentFingerprint(current);
  assert.equal(fp, environmentFingerprint(env()));
  const matched = evaluateBaselineEnvironment(baseline(), current);
  assert.equal(matched.compatible, true);
  assert.equal(matched.status, 'matched');
  const otherPlatform = evaluateBaselineEnvironment(baseline(), env({ platform: 'linux-x64' }));
  assert.equal(otherPlatform.compatible, false);
  assert.equal(otherPlatform.status, 'skipped_environment');
  assert.ok(otherPlatform.reasons.some((reason) => reason.includes('平台不一致')));
  const otherHardware = evaluateBaselineEnvironment(baseline(), env({ cpuCount: 16, memoryBucketGb: 32 }));
  assert.equal(otherHardware.compatible, false);
  assert.ok(otherHardware.reasons.some((reason) => reason.includes('CPU 核数不一致')));
  assert.ok(otherHardware.reasons.some((reason) => reason.includes('内存档位不一致')));
  assert.ok(otherHardware.reasons.some((reason) => reason.includes('硬件指纹不一致')));
});

test('E-503 性能门禁区分主机噪声与代码回归：仅 p95 越界+高离散/高负载不阻断，中位数同时越界判回归', () => {
  const base = baseline();
  const noiseBySpread = classifyPerfGate({
    baseline: base,
    currentEnvironment: env(),
    measurements: [{ name: 'op', p95Ms: 160, medianMs: 80, samples: 25 }],
  });
  assert.equal(noiseBySpread.status, 'host_noise_suspected');
  assert.equal(noiseBySpread.ok, true);
  assert.equal(noiseBySpread.noise.medianRegression, false);
  assert.equal(noiseBySpread.noise.p95OnlyViolation, true);
  assert.ok(noiseBySpread.explanation.some((line) => line.includes('主机噪声疑似')));

  const noiseByLoad = classifyPerfGate({
    baseline: base,
    currentEnvironment: env(),
    measurements: [{ name: 'op', p95Ms: 130, medianMs: 90, samples: 25 }],
    hostLoadRatio: 1.8,
  });
  assert.equal(noiseByLoad.status, 'host_noise_suspected');
  assert.equal(noiseByLoad.ok, true);
  assert.equal(noiseByLoad.noise.hostLoadRatio, 1.8);

  const regression = classifyPerfGate({
    baseline: base,
    currentEnvironment: env(),
    measurements: [{ name: 'op', p95Ms: 140, medianMs: 110, samples: 25 }],
  });
  assert.equal(regression.status, 'regression');
  assert.equal(regression.ok, false);
  assert.equal(regression.noise.medianRegression, true);
  assert.equal(regression.comparison.violations.length, 1);

  const missing = classifyPerfGate({
    baseline: base,
    currentEnvironment: env(),
    measurements: [{ name: 'new-op', p95Ms: 10, medianMs: 9, samples: 25 }],
  });
  assert.equal(missing.status, 'missing_baseline');
  assert.equal(missing.ok, false);
  assert.deepEqual(missing.comparison.missingBaseline, ['new-op']);

  const skipped = classifyPerfGate({
    baseline: base,
    currentEnvironment: env({ platform: 'linux-x64' }),
    measurements: [{ name: 'op', p95Ms: 10, medianMs: 9, samples: 25 }],
  });
  assert.equal(skipped.status, 'skipped_environment');
  assert.equal(skipped.ok, false);
  assert.equal(comparePerf(base, [{ name: 'op', p95Ms: 120, medianMs: 80, samples: 25 }]).ok, true);
});

test('E-503 资源泄漏曲线：稳定/增长泄漏/样本不足判定与显式未采集边界', async () => {
  const stableSamples: ResourceSample[] = [
    { tMs: 0, rssBytes: 1000, heapUsedBytes: 500, externalBytes: 10, activeHandles: 3, activeRequests: 0, tempEntries: 1 },
    { tMs: 1000, rssBytes: 1010, heapUsedBytes: 505, externalBytes: 10, activeHandles: 3, activeRequests: 0, tempEntries: 1 },
    { tMs: 2000, rssBytes: 1005, heapUsedBytes: 502, externalBytes: 10, activeHandles: 3, activeRequests: 0, tempEntries: 1 },
  ];
  const stable = analyzeResourceLeaks(stableSamples);
  assert.equal(stable.schema, LEAK_REPORT_SCHEMA);
  assert.equal(stable.status, 'stable');
  assert.equal(stable.samples.length, 3);
  assert.equal(stable.findings.length, 0);
  assert.ok(stable.collected.includes('tempEntries'));
  assert.deepEqual(stable.notCollected, ['openPorts', 'childProcessTable', 'systemHandleTable']);
  assert.equal(stable.boundary, CAPACITY_BOUNDARY);
  assert.match(stable.boundary, /未采集/);

  const leakSamples: ResourceSample[] = [
    { tMs: 0, rssBytes: 1000, heapUsedBytes: 500, externalBytes: 10, activeHandles: 3, activeRequests: 0, tempEntries: 1 },
    { tMs: 1000, rssBytes: 40 * 1024 * 1024, heapUsedBytes: 30 * 1024 * 1024, externalBytes: 10, activeHandles: 30, activeRequests: 12, tempEntries: 100 },
  ];
  const leak = analyzeResourceLeaks(leakSamples);
  assert.equal(leak.status, 'leak_suspected');
  assert.ok(leak.findings.length >= 4);
  assert.ok(leak.findings.some((line) => line.includes('RSS 增长')));
  assert.ok(leak.findings.some((line) => line.includes('活动句柄增长')));

  const insufficient = analyzeResourceLeaks(stableSamples.slice(0, 1));
  assert.equal(insufficient.status, 'insufficient_samples');

  let tick = 0;
  const series = await collectResourceSeries({
    samples: 3,
    intervalMs: 1,
    sleep: async () => undefined,
    sampler: () => {
      const value = tick;
      tick += 1;
      return { tMs: value * 1000, rssBytes: 1000 + value, heapUsedBytes: 500, externalBytes: 10, activeHandles: 1, activeRequests: 0, tempEntries: 0 };
    },
  });
  assert.equal(series.status, 'stable');
  assert.equal(series.samples.length, 3);
  assert.equal(series.slopes.rssBytesPerSec, 1);
  const host = hostEnvironment();
  assert.ok(host.platform.includes(process.platform));
  assert.ok(host.cpuCount >= 1);
  assert.ok(host.memoryBucketGb >= 1);
});

test('E-503 SLO 回归评估：满足/违反/缺失指标失败闭合', () => {
  const targets = [
    { name: 'p95', metric: 'p95Ms', comparator: '<=' as const, target: 200 },
    { name: 'err', metric: 'errorRate', comparator: '<' as const, target: 0.01 },
    { name: 'rss', metric: 'rssBytes', comparator: '>=' as const, target: 1 },
  ];
  const passed = evaluateSlo({ p95Ms: 180, errorRate: 0, rssBytes: 100 }, targets);
  assert.equal(passed.passed, true);
  assert.equal(passed.items.length, 3);
  const violated = evaluateSlo({ p95Ms: 250, errorRate: 0, rssBytes: 100 }, targets);
  assert.equal(violated.passed, false);
  assert.ok(violated.items.find((item) => item.name === 'p95')?.detail.includes('违反'));
  const missing = evaluateSlo({ p95Ms: 100, rssBytes: 100 }, targets);
  assert.equal(missing.passed, false);
  assert.ok(missing.items.find((item) => item.name === 'err')?.detail.includes('缺少指标'));
  assert.equal(evaluateSlo({}, []).passed, true);
});

test('E-503 资源采样与 SLO 分支：缺省/不存在临时目录、无采样钩子进程、零时间跨度与大于比较器', () => {
  const noDir = sampleResources(0);
  assert.equal(noDir.tempEntries, 0);
  const missingDir = sampleResources(0, path.join(os.tmpdir(), 'eyeguard-capacity-missing-dir-xyz'));
  assert.equal(missingDir.tempEntries, 0);
  const proc = process as unknown as { _getActiveHandles?: unknown; _getActiveRequests?: unknown };
  const originalHandles = proc._getActiveHandles;
  const originalRequests = proc._getActiveRequests;
  try {
    proc._getActiveHandles = undefined;
    proc._getActiveRequests = undefined;
    const noHooks = sampleResources(0);
    assert.equal(noHooks.activeHandles, 0);
    assert.equal(noHooks.activeRequests, 0);
  } finally {
    proc._getActiveHandles = originalHandles;
    proc._getActiveRequests = originalRequests;
  }
  const zeroSpan = analyzeResourceLeaks([
    { tMs: 10, rssBytes: 1000, heapUsedBytes: 500, externalBytes: 10, activeHandles: 1, activeRequests: 0, tempEntries: 0 },
    { tMs: 10, rssBytes: 2000, heapUsedBytes: 900, externalBytes: 10, activeHandles: 1, activeRequests: 0, tempEntries: 0 },
  ]);
  assert.equal(zeroSpan.slopes.rssBytesPerSec, 0);
  assert.equal(zeroSpan.slopes.heapUsedBytesPerSec, 0);
  const greater = evaluateSlo({ throughput: 120 }, [
    { name: 'throughput', metric: 'throughput', comparator: '>', target: 100 },
  ]);
  assert.equal(greater.passed, true);
  const greaterViolated = evaluateSlo({ throughput: 100 }, [
    { name: 'throughput', metric: 'throughput', comparator: '>', target: 100 },
  ]);
  assert.equal(greaterViolated.passed, false);
});