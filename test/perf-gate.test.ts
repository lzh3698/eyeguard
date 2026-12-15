import test from 'node:test';
import assert from 'node:assert/strict';

import { comparePerf, type PerfBaseline, type PerfMeasurement } from '../src/perf/gate.js';

function baseline(operations: PerfBaseline['operations']): PerfBaseline {
  return {
    schemaVersion: 'eyeguard.perf/1',
    recordedAt: '2026-12-15T00:00:00.000Z',
    node: 'v24.22.3',
    platform: 'win32-x64',
    thresholdPct: 20,
    operations,
  };
}

function measurement(name: string, p95Ms: number): PerfMeasurement {
  return { name, p95Ms, medianMs: p95Ms / 2, samples: 25 };
}

test('perf gate：未超过基线 20% 通过，超过 20% 失败', () => {
  const recorded = baseline({
    render: { p95Ms: 100, samples: 25, workload: 'render 1k' },
  });

  const within = comparePerf(recorded, [measurement('render', 120)]);
  assert.equal(within.ok, true, '恰好 20% 不应判失败');
  assert.deepEqual(within.violations, []);
  assert.deepEqual(within.missingBaseline, []);

  const regression = comparePerf(recorded, [measurement('render', 125)]);
  assert.equal(regression.ok, false);
  assert.equal(regression.violations.length, 1);
  assert.equal(regression.violations[0]?.name, 'render');
  assert.equal(regression.violations[0]?.allowedP95Ms, 120);
  assert.ok((regression.violations[0]?.ratio ?? 0) > 1.2);
});

test('perf gate：缺基线或基线非法时失败闭合', () => {
  const recorded = baseline({
    zero: { p95Ms: 0, samples: 25, workload: 'bad baseline' },
  });

  const missing = comparePerf(recorded, [measurement('unknown', 1)]);
  assert.equal(missing.ok, false);
  assert.deepEqual(missing.missingBaseline, ['unknown']);

  const invalid = comparePerf(recorded, [measurement('zero', 1)]);
  assert.equal(invalid.ok, false);
  assert.equal(invalid.violations[0]?.ratio, Number.POSITIVE_INFINITY);
});

test('perf gate：阈值可覆盖且只比较本次测量的操作', () => {
  const recorded = baseline({
    render: { p95Ms: 100, samples: 25, workload: 'render 1k' },
    idle: { p95Ms: 10, samples: 25, workload: 'idle' },
  });

  const strict = comparePerf(recorded, [measurement('render', 110)], 5);
  assert.equal(strict.ok, false, '5% 阈值下 10% 退化应失败');
  assert.equal(strict.thresholdPct, 5);

  const relaxed = comparePerf(recorded, [measurement('render', 125)], 30);
  assert.equal(relaxed.ok, true, '30% 阈值下 25% 退化应通过');
});
