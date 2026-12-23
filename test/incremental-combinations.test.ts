import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

import { evaluateSceneVerdict, type SceneVerdictInput } from '../src/verdict/engine.js';
import { evaluateCoverage } from '../src/coverage/engine.js';
import { evaluateRiskBudget } from '../src/risk/engine.js';
import { mergeRegressionSeeds } from '../src/monitor/run.js';
import { baselineMetaPath, readBaselineMeta } from '../src/baseline/store.js';
import { readRunResult, resolveRunDir } from '../src/baseline/run-store.js';
import { readDesktopLogs, DESKTOP_LOG_TAIL_BYTES } from '../src/adapters/desktop.js';
import { evaluateTemplates } from '../src/templates/evaluate.js';
import { startProjectServer } from '../src/runner/start-command.js';
import {
  createSecurityFinding,
  fingerprintSecurityFinding,
} from '../src/security/model.js';
import { mergeSecurityFindings } from '../src/security/runner.js';
import { generateSbom, inventoryDependencies, type Dependency } from '../src/security/supply-chain.js';
import { DESKTOP_HELPER_SCRIPT } from '../src/adapters/desktop-script.js';
import { DESKTOP_RECORDER_SCRIPT } from '../src/adapters/desktop-record-script.js';
import type { SourceInventory } from '../src/security/common.js';
import type {
  Config,
  MetamorphicRelationConfig,
  MetamorphicTemplateConfig,
  SceneResult,
  VisionRunSummary,
} from '../src/types.js';
import type { MonitorRegressionFile, MonitorRegressionSeed } from '../src/monitor/types.js';
import type { ApiRequestOutcome } from '../src/adapters/api.js';
import type { MetamorphicRelationRun, MetamorphicTemplateRun } from '../src/adapters/metamorphic.js';

// 本次增量审查的组合测试：每个子用例带 C-I-* 组合 ID，失败时能直接定位维度取值。

function verdictInput(overrides: Partial<SceneVerdictInput> = {}): SceneVerdictInput {
  return {
    checks: [],
    capture: { consoleErrors: [], pageErrors: [], networkFailures: [] } as never,
    diff: { status: 'not_applicable', threshold: 0.001 } as never,
    baseline: { status: 'not_applicable' } as never,
    gate: { allowUnknown: false, requireAllChecksCompiled: true } as never,
    consoleErrorsEnabled: true,
    networkFailuresEnabled: true,
    ...overrides,
  };
}

const vision: VisionRunSummary = {
  enabled: true,
  status: 'pass',
  conflicts: 0,
  reasons: [],
  votes: [],
  critiques: [],
  calls: 0,
  cachedCalls: 0,
  inputTokens: 0,
  outputTokens: 0,
} as unknown as VisionRunSummary;

function configWithBudget(limits: Config['gate']['riskBudget']): Config {
  return { gate: { riskBudget: limits } } as unknown as Config;
}

function seed(overrides: Partial<MonitorRegressionSeed> = {}): MonitorRegressionSeed {
  return {
    scene: 'fail',
    verdict: 'blocked',
    reasons: ['必须元素缺失'],
    firstSeenAt: '2026-12-01T00:00:00.000Z',
    lastSeenAt: '2026-12-01T00:00:00.000Z',
    occurrences: 1,
    lastRunId: 'run-1',
    monitorIds: [],
    ...overrides,
  };
}

function outcome(body: unknown): ApiRequestOutcome {
  return {
    record: { name: 'request', method: 'POST', url: 'http://127.0.0.1/x' } as ApiRequestOutcome['record'],
    headers: {},
    body,
    text: typeof body === 'string' ? body : JSON.stringify(body),
    latencyMs: 1,
  };
}

function branch(label: string, body: unknown) {
  return { label, state: outcome(body) };
}

function template(relation: MetamorphicRelationConfig): MetamorphicTemplateConfig {
  return { kind: 'metamorphic', relations: [relation] };
}

function relationRun(
  relation: MetamorphicRelationConfig,
  overrides: Partial<MetamorphicRelationRun> = {},
): MetamorphicTemplateRun {
  return {
    templateIndex: 1,
    relations: [{
      relationIndex: 1,
      type: relation.type,
      relation,
      branches: [],
      ...overrides,
    }],
  };
}

test('C-I-01 基线漂移状态 × 基线状态 → 三态结论', async (t) => {
  const driftStatuses = ['ok', 'watch', 'alert'] as const;
  for (const baselineStatus of ['approved', 'candidate', 'missing'] as const) {
    for (const driftStatus of driftStatuses) {
      await t.test(`C-I-01-${baselineStatus}-${driftStatus}`, () => {
        const drift = {
          status: driftStatus,
          consecutive: driftStatus === 'alert' ? 3 : driftStatus === 'watch' ? 1 : 0,
          alertRuns: 3,
          ratios: driftStatus === 'ok' ? [] : [0.04],
          threshold: 0.05,
        };
        const result = evaluateSceneVerdict(verdictInput({
          baseline: { status: baselineStatus, drift } as never,
        }));
        // 只有 approved + ok/watch 可发布；candidate/missing 本就需复核，alert 再升为需复核。
        const expected = baselineStatus === 'approved'
          ? (driftStatus === 'alert' ? 'needs_review' : 'pass')
          : 'needs_review';
        assert.equal(result.verdict, expected, result.reasons.join('；'));
      });
    }
  }
});

test('C-I-02 成本上限 × 未计价次数 × 已计价成本 → 风险预算', async (t) => {
  const limits = [
    { id: 'no-limit', value: {} },
    { id: 'limit-1', value: { maxCostUsd: 1 } },
  ] as const;
  const costs = [
    { id: 'under', value: 0.5 },
    { id: 'equal', value: 1 },
    { id: 'over', value: 1.5 },
  ] as const;
  for (const limit of limits) {
    for (const unpriced of [0, 2] as const) {
      for (const cost of costs) {
        await t.test(`C-I-02-${limit.id}-unpriced${unpriced}-${cost.id}`, () => {
          const report = evaluateRiskBudget(
            configWithBudget(limit.value as never),
            [],
            vision,
            undefined,
            [],
            cost.value,
            unpriced,
          );
          const expected = limit.id === 'no-limit'
            ? true
            : (unpriced > 0 ? false : cost.value <= 1);
          assert.equal(report.passed, expected, report.reasons.join('；'));
          assert.equal(report.usage.unpricedCalls ?? 0, unpriced);
        });
      }
    }
  }
});

test('C-I-03 变形关系 state_path × 终态取值 → pass/fail/unknown', async (t) => {
  const cases: Array<{
    id: string;
    relation: MetamorphicRelationConfig;
    branches: ReturnType<typeof branch>[];
    expected: 'pass' | 'fail' | 'unknown';
  }> = [
    {
      id: 'C-I-03-path-string-equal',
      relation: { type: 'order_independence', requests: [], state_path: 'status' },
      branches: [branch('A', { status: 'paid' }), branch('B', { status: 'paid' })],
      expected: 'pass',
    },
    {
      id: 'C-I-03-path-string-different',
      relation: { type: 'order_independence', requests: [], state_path: 'status' },
      branches: [branch('A', { status: 'paid' }), branch('B', { status: 'shipped' })],
      expected: 'fail',
    },
    {
      id: 'C-I-03-path-missing',
      relation: { type: 'order_independence', requests: [], state_path: 'missing' },
      branches: [branch('A', { status: 'paid' }), branch('B', { status: 'paid' })],
      expected: 'unknown',
    },
    {
      id: 'C-I-03-body-string-equal',
      relation: { type: 'scale_invariance', requests: [], scales: [1, 2] },
      branches: [branch('A', 'ok'), branch('B', 'ok')],
      expected: 'pass',
    },
    {
      id: 'C-I-03-body-string-different',
      relation: { type: 'scale_invariance', requests: [], scales: [1, 2] },
      branches: [branch('A', 'ok'), branch('B', 'broken')],
      expected: 'fail',
    },
  ];
  for (const item of cases) {
    await t.test(item.id, async () => {
      const checks = await evaluateTemplates([template(item.relation)], {
        type: 'api',
        configDir: process.cwd(),
        requests: [],
        executions: [],
        metamorphic: [relationRun(item.relation, { branches: item.branches })],
      });
      assert.equal(checks[0]!.status, item.expected, String(checks[0]!.detail ?? ''));
    });
  }
});

test('C-I-04 回归种子首次/复发 × 本次出现次数 → 累计语义', async (t) => {
  const cases: Array<{
    id: string;
    existing: MonitorRegressionFile | null;
    occurrences: number;
    expected: number;
  }> = [
    { id: 'C-I-04-new-1', existing: null, occurrences: 1, expected: 1 },
    { id: 'C-I-04-new-3', existing: null, occurrences: 3, expected: 3 },
    {
      id: 'C-I-04-recurring-1',
      existing: { schema: 'eyeguard.monitor.regression/1', updatedAt: '2026-12-01T00:00:00.000Z', seeds: [seed({ occurrences: 2 })] },
      occurrences: 1,
      expected: 3,
    },
    {
      id: 'C-I-04-recurring-3',
      existing: { schema: 'eyeguard.monitor.regression/1', updatedAt: '2026-12-01T00:00:00.000Z', seeds: [seed({ occurrences: 2 })] },
      occurrences: 3,
      expected: 5,
    },
  ];
  for (const item of cases) {
    await t.test(item.id, () => {
      const merged = mergeRegressionSeeds(
        item.existing,
        [seed({ occurrences: item.occurrences })],
        'monitor-b',
        '2026-12-07T00:00:00.000Z',
      );
      const entry = merged.find((value) => value.scene === 'fail');
      assert.ok(entry);
      assert.equal(entry.occurrences, item.expected);
      assert.equal(entry.firstSeenAt, '2026-12-01T00:00:00.000Z');
      assert.deepEqual(entry.monitorIds, ['monitor-b']);
    });
  }
});

test('C-I-05 基线 meta 字段 × 合法/畸形 → 读取或拒绝', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'eyeguard-c-i-05-'));
  try {
    const config = { project: 'c-i-05', configDir: dir, baseline: { dir: 'baselines' } } as unknown as Config;
    const file = baselineMetaPath(config, 'home');
    await mkdir(path.dirname(file), { recursive: true });
    const valid = {
      project: config.project,
      scene: 'home',
      viewport: [1280, 720],
      approvedAt: '2026-12-07T00:00:00.000Z',
      approvedBy: 'tester',
      runId: 'run-1',
      sourceImage: 'current.png',
      sha256: 'a'.repeat(64),
    };
    const cases: Array<{ id: string; value: unknown; ok: boolean }> = [
      { id: 'C-I-05-valid', value: valid, ok: true },
      { id: 'C-I-05-viewport-length', value: { ...valid, viewport: [1280] }, ok: false },
      { id: 'C-I-05-viewport-type', value: { ...valid, viewport: ['1280', 720] }, ok: false },
      { id: 'C-I-05-approved-at', value: { ...valid, approvedAt: 123 }, ok: false },
      { id: 'C-I-05-run-id', value: { ...valid, runId: undefined }, ok: false },
      { id: 'C-I-05-sha256', value: { ...valid, sha256: 123 }, ok: false },
    ];
    for (const item of cases) {
      await t.test(item.id, async () => {
        await writeFile(file, JSON.stringify(item.value), 'utf8');
        const meta = await readBaselineMeta(config, 'home');
        if (item.ok) assert.ok(meta);
        else assert.equal(meta, null);
      });
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('C-I-06 桌面日志大小 × 文件状态 → 尾部读取与 UTF-8 边界', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'eyeguard-c-i-06-'));
  try {
    const cap = DESKTOP_LOG_TAIL_BYTES;
    const shortFile = path.join(dir, 'short.log');
    const exactFile = path.join(dir, 'exact.log');
    const overFile = path.join(dir, 'over.log');
    const multiFile = path.join(dir, 'multi.log');
    await writeFile(shortFile, 'hello 日志', 'utf8');
    await writeFile(exactFile, 'a'.repeat(cap), 'utf8');
    await writeFile(overFile, 'a'.repeat(cap + 1), 'utf8');
    // 3 个 'x' + '你' + 填充：start = 4 正好落在 '你' 的续字节上。
    await writeFile(multiFile, Buffer.concat([
      Buffer.from('xxx'),
      Buffer.from('你'),
      Buffer.from('y'.repeat(cap - 2)),
    ]));
    const config = (logs: string[]): Config => ({ configDir: dir, desktop: { logs } }) as unknown as Config;
    const run = (entry: string) => readDesktopLogs(config([entry])).then((logs) => logs[0]!);

    await t.test('C-I-06-short', async () => {
      const log = await run(shortFile);
      assert.equal(log.text, 'hello 日志');
      assert.equal(log.error, undefined);
    });
    await t.test('C-I-06-exact-cap', async () => {
      const log = await run(exactFile);
      assert.equal(log.text.length, cap);
      assert.equal(log.error, undefined);
    });
    await t.test('C-I-06-over-cap', async () => {
      const log = await run(overFile);
      assert.equal(log.text.length, cap);
      assert.equal(log.truncated, true);
    assert.equal(log.error, undefined);
    });
    await t.test('C-I-06-multibyte-boundary', async () => {
      const log = await run(multiFile);
      assert.equal(log.truncated, true);
    assert.equal(log.error, undefined);
      assert.equal(log.text.length, cap - 2);
      assert.ok(log.text.startsWith('y'));
      assert.equal(log.text.includes('\uFFFD'), false);
    });
    await t.test('C-I-06-missing', async () => {
      const log = await run(path.join(dir, 'missing.log'));
      assert.equal(log.exists, false);
      assert.equal(log.error, '日志文件不存在');
    });
    await t.test('C-I-06-directory', async () => {
      const log = await run(dir);
      assert.equal(log.text, '');
      assert.ok(log.error);
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('C-I-07 运行 ID × result.json 结构 → 路径拒绝与结构拒绝', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'eyeguard-c-i-07-'));
  try {
    const config = { project: 'c-i-07', configDir: dir } as unknown as Config;
    const writeResult = async (runId: string, value: unknown) => {
      const target = path.join(resolveRunDir(config, runId), 'result.json');
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, JSON.stringify(value), 'utf8');
    };
    const validResult = {
      runId: 'run-1',
      createdAt: '2026-12-07T00:00:00.000Z',
      project: 'c-i-07',
      summary: {},
      scenes: [],
    };
    await writeResult('run-1', validResult);
    await writeResult('run-null', null);
    await writeResult('run-missing-summary', { ...validResult, summary: undefined });
    await writeResult('run-scenes', { ...validResult, scenes: 'x' });

    await t.test('C-I-07-valid', async () => {
      const loaded = await readRunResult(config, 'run-1');
      assert.equal(loaded.result.runId, 'run-1');
    });
    for (const [badIndex, badId] of ['..', 'a/b', 'a\\b'].entries()) {
      await t.test(`C-I-07-run-id-${badIndex}`, () => {
        assert.throws(() => resolveRunDir(config, badId), /运行 ID 不合法/);
      });
    }
    await t.test('C-I-07-missing-dir', async () => {
      await assert.rejects(readRunResult(config, 'run-none'), /找不到运行结果/);
    });
    for (const runId of ['run-null', 'run-missing-summary', 'run-scenes']) {
      await t.test(`C-I-07-structure-${runId}`, async () => {
        await assert.rejects(readRunResult(config, runId), /结构不完整/);
      });
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('C-I-08 非 HTTP 启动命令 × 就绪窗口/立即退出 → 等待就绪或快速失败', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'eyeguard-c-i-08-'));
  const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
  const tcpOpen = (port: number): Promise<boolean> => new Promise((resolve) => {
    const socket = net.connect({ host: '127.0.0.1', port });
    socket.once('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.once('error', () => resolve(false));
  });
  try {
    const serverPath = path.join(dir, 'late-server.mjs');
    const portFile = path.join(dir, 'port.txt');
    await writeFile(serverPath, [
      "import net from 'node:net';",
      "import { writeFileSync } from 'node:fs';",
      'setTimeout(() => {',
      '  const server = net.createServer((socket) => socket.end("ok"));',
      '  server.listen(0, "127.0.0.1", () => {',
      '    writeFileSync(process.argv[2], String(server.address().port));',
      '  });',
      '}, 400);',
    ].join('\n'), 'utf8');
    const config = (command: string, readyWaitMs: number): Config => ({
      project: 'c-i-08',
      configDir: dir,
      type: 'embedded',
      baseUrl: '',
      startCommand: command,
      readyWaitMs,
      security: { enabled: false, sandbox: { mode: 'host', network: 'bridge' } },
    }) as unknown as Config;

    await t.test('C-I-08-late-listen', async () => {
      const started = Date.now();
      // 给真实子进程启动留足余量（Windows 并发单测负载下 node 冷启动可能超过 1s）；
      // 就绪窗口仍显著长于 250ms 轮询，失败时先 stop 释放子进程，避免孤儿子进程占住临时目录。
      const handle = await startProjectServer(
        config(`"${process.execPath}" "${serverPath}" "${portFile}"`, 4000),
        path.join(dir, 'run'),
      );
      let port = 0;
      try {
        assert.ok(handle);
        const elapsed = Date.now() - started;
        // 旧实现固定等 250ms 就返回；修复后必须覆盖 ready_wait_ms 就绪窗口。
        assert.ok(elapsed >= 3500, `elapsed=${elapsed}ms`);
        port = Number((await readFile(portFile, 'utf8')).trim());
        assert.ok(await tcpOpen(port), '启动命令应在就绪窗口内开始监听');
      } finally {
        await handle?.stop();
      }
      await delay(200);
      assert.equal(await tcpOpen(port), false, 'stop 后端口应释放');
    });

    await t.test('C-I-08-immediate-exit', async () => {
      const started = Date.now();
      await assert.rejects(
        startProjectServer(
          config(`"${process.execPath}" -e "process.exit(3)"`, 2000),
          path.join(dir, 'run-exit'),
        ),
        /启动命令已退出/,
      );
      const elapsed = Date.now() - started;
      assert.ok(elapsed < 1500, `应立即发现退出，elapsed=${elapsed}ms`);
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('C-I-09 安全发现指纹 × 行号/包身份 → 例外稳定性与去重', async (t) => {
  const base = {
    scanner: 'sast',
    ruleId: 'sast.eval',
    title: 'Dynamic evaluation',
    description: 'fixture',
    severity: 'high' as const,
    confidence: 0.9,
    firstSeenAt: '2026-01-01T00:00:00.000Z',
    lastSeenAt: '2026-01-01T00:00:00.000Z',
  };
  await t.test('C-I-09-line-movement', () => {
    const first = createSecurityFinding({ ...base, file: 'src/app.js', line: 10 });
    const moved = createSecurityFinding({ ...base, file: 'src/app.js', line: 99 });
    assert.equal(first.fingerprint, moved.fingerprint, '行号变化不能使既有例外失效');
    assert.equal(fingerprintSecurityFinding(first), first.fingerprint);
  });
  await t.test('C-I-09-merge-duplicate', () => {
    const high = createSecurityFinding({
      ...base, file: 'src/app.js', status: 'accepted', cwe: ['CWE-95'],
    });
    const low = createSecurityFinding({
      ...base, file: 'src/app.js', line: 99, severity: 'low', status: 'open', cwe: ['CWE-79'],
    });
    const merged = mergeSecurityFindings([high, low]);
    assert.equal(merged.length, 1);
    assert.equal(merged[0]!.severity, 'high');
    assert.equal(merged[0]!.status, 'open');
    assert.deepEqual(merged[0]!.cwe, ['CWE-79', 'CWE-95']);
  });
  await t.test('C-I-09-package-identity', () => {
    const first = createSecurityFinding({ ...base, scanner: 'external', ruleId: 'osv.GHSA-x', package: 'npm:fixture@1.0.0' });
    const second = createSecurityFinding({ ...base, scanner: 'external', ruleId: 'osv.GHSA-x', package: 'npm:fixture@2.0.0' });
    assert.notEqual(first.fingerprint, second.fingerprint);
  });
});

test('C-I-10 SBOM 许可证格式 × 重复坐标合并 → CycloneDX 合法结构', async (t) => {
  const config = { project: 'c-i-10' } as unknown as Config;
  const dep = (overrides: Partial<Dependency>): Dependency => ({
    ecosystem: 'npm',
    name: 'fixture',
    version: '1.0.0',
    purl: 'pkg:npm/fixture@1.0.0',
    sourceFile: 'package-lock.json',
    direct: true,
    ...overrides,
  });
  await t.test('C-I-10-simple-license', () => {
    const sbom = generateSbom(config, [dep({ license: 'MIT' })]);
    const component = (sbom.components as Array<Record<string, unknown>>)[0]!;
    assert.deepEqual(component.licenses, [{ license: { name: 'MIT' } }]);
  });
  await t.test('C-I-10-expression', () => {
    const sbom = generateSbom(config, [dep({ license: 'MIT OR Apache-2.0' })]);
    const component = (sbom.components as Array<Record<string, unknown>>)[0]!;
    assert.deepEqual(component.licenses, [{ expression: 'MIT OR Apache-2.0' }]);
  });
  await t.test('C-I-10-merge-duplicate', () => {
    const sbom = generateSbom(config, [
      dep({ license: 'MIT', sourceFile: 'package-lock.json' }),
      dep({ license: 'Apache-2.0', sourceFile: 'packages/a/package-lock.json' }),
    ]);
    const components = sbom.components as Array<Record<string, unknown>>;
    assert.equal(components.length, 1);
    assert.deepEqual(components[0]!.licenses, [
      { license: { name: 'Apache-2.0' } },
      { license: { name: 'MIT' } },
    ]);
    const properties = components[0]!.properties as Array<{ name: string; value: string }>;
    assert.ok(properties.some((item) => item.name === 'eyeguard:license-conflict'
      && item.value === 'Apache-2.0 | MIT'));
  });
});

test('C-I-11 启动日志不可写 × stop 清理 → 不挂起', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'eyeguard-c-i-11-'));
  let logPath = '';
  try {
    const runDir = path.join(dir, 'run');
    await mkdir(path.join(runDir, 'logs'), { recursive: true });
    logPath = path.join(runDir, 'logs', 'start-command.log');
    await writeFile(logPath, '', 'utf8');
    await chmod(logPath, 0o444);
    // root/管理员可能绕过只读位；无法制造日志打开失败时如实跳过，不伪造结果。
    let writable = true;
    try {
      await writeFile(logPath, 'probe', { flag: 'a' });
    } catch {
      writable = false;
    }
    if (writable) {
      await chmod(logPath, 0o666).catch(() => undefined);
      t.skip('当前用户可写只读文件（可能以 root/管理员运行），无法复现日志打开失败');
      return;
    }
    const config = {
      project: 'c-i-11',
      configDir: dir,
      type: 'embedded',
      baseUrl: '',
      startCommand: `"${process.execPath}" -e "setTimeout(()=>{},2500)"`,
      readyWaitMs: 300,
      security: { enabled: false, sandbox: { mode: 'host', network: 'bridge' } },
    } as unknown as Config;
    const handle = await startProjectServer(config, runDir);
    assert.ok(handle);
    const stopped = await Promise.race([
      handle.stop().then(() => 'stopped'),
      new Promise<string>((resolve) => setTimeout(() => resolve('timeout'), 2000)),
    ]);
    assert.equal(stopped, 'stopped', '日志写流已失败时 stop() 必须结束，不能等待不会到达的 finish');
  } finally {
    if (logPath) await chmod(logPath, 0o666).catch(() => undefined);
    await rm(dir, { recursive: true, force: true });
  }
});

test('C-I-12 非 npm 生态 purl × namespace 分隔符 → 规范坐标', async (t) => {
  const inventory = (files: Array<{ relativePath: string; content: string }>): SourceInventory => ({
    files: files.map((file) => ({ ...file, absolutePath: file.relativePath })),
    errors: [],
    truncated: false,
  });
  await t.test('C-I-12-golang', () => {
    const result = inventoryDependencies('p', inventory([{
      relativePath: 'go.mod',
      content: [
        'module example.com/app',
        '',
        'go 1.22',
        '',
        'require github.com/gorilla/mux v1.8.0',
        '',
      ].join('\n'),
    }]));
    const dependency = result.dependencies.find((item) => item.name === 'github.com/gorilla/mux');
    assert.ok(dependency, JSON.stringify(result.errors));
    assert.equal(dependency.purl, 'pkg:golang/github.com/gorilla/mux@1.8.0');
    assert.equal(dependency.purl.includes('%2F'), false);
  });
  await t.test('C-I-12-composer', () => {
    const result = inventoryDependencies('p', inventory([{
      relativePath: 'composer.lock',
      content: JSON.stringify({
        packages: [{ name: 'monolog/monolog', version: '3.0.0' }],
        'packages-dev': [],
      }),
    }]));
    const dependency = result.dependencies.find((item) => item.name === 'monolog/monolog');
    assert.ok(dependency, JSON.stringify(result.errors));
    assert.equal(dependency.purl, 'pkg:composer/monolog/monolog@3.0.0');
  });
});

test('C-I-15 覆盖率门禁 × 场景错误/游历状态 → 不把未完成算已覆盖', async (t) => {
  const scene = (overrides: Partial<SceneResult> = {}): SceneResult => ({
    name: 'smoke',
    verdict: 'pass',
    reasons: [],
    startedAt: '2026-12-12T00:00:00.000Z',
    durationMs: 1,
    actions: [],
    checks: [{
      id: 'c1', source: 'check', type: 'deterministic', kind: 'expr',
      description: 'ok', status: 'pass',
    }],
    capture: { consoleErrors: [], pageErrors: [], networkFailures: [] } as never,
    diff: { status: 'not_applicable', threshold: 0.001 } as never,
    baseline: { status: 'not_applicable' } as never,
    screenshots: [],
    ...overrides,
  });
  const config = (coverage: Config['gate']['coverage']): Config => ({
    gate: { coverage },
  }) as unknown as Config;

  await t.test('C-I-15-failed-traversal-not-probe', () => {
    const report = evaluateCoverage(
      config({ requiredScenes: [], requiredCheckTypes: ['deterministic', 'probe'], requiredStates: [] }),
      [scene({ traversals: [{ status: 'failed' } as never] })],
    );
    assert.deepEqual(report.missingCheckTypes, ['probe']);
    assert.equal(report.passed, false);
  });

  await t.test('C-I-15-completed-traversal-is-probe', () => {
    const report = evaluateCoverage(
      config({ requiredScenes: [], requiredCheckTypes: ['deterministic', 'probe'], requiredStates: [] }),
      [scene({ traversals: [{ status: 'completed' } as never] })],
    );
    assert.deepEqual(report.missingCheckTypes, []);
    assert.equal(report.passed, true);
  });

  await t.test('C-I-15-errored-scene-not-counted', () => {
    const report = evaluateCoverage(
      config({ requiredScenes: ['smoke'], requiredCheckTypes: ['deterministic'], requiredStates: [] }),
      [scene({ error: '动作失败' })],
    );
    assert.deepEqual(report.missingScenes, ['smoke']);
    assert.equal(report.passed, false);
    assert.ok(report.notes.some((note) => note.includes('未完成场景不计入覆盖')));
  });

  await t.test('C-I-15-clean-scene-counted', () => {
    const report = evaluateCoverage(
      config({ requiredScenes: ['smoke'], requiredCheckTypes: ['deterministic'], requiredStates: [] }),
      [scene()],
    );
    assert.deepEqual(report.missingScenes, []);
    assert.equal(report.passed, true);
  });
});

test('C-I-13 桌面窗口标题 × 正则/原生标题 → 双模式匹配脚本', async (t) => {
  for (const [label, script] of [
    ['helper', DESKTOP_HELPER_SCRIPT],
    ['recorder', DESKTOP_RECORDER_SCRIPT],
  ] as const) {
    await t.test(`C-I-13-${label}-dual-mode`, () => {
      // 配置层把 window_title 校验为正则（src/config/load.ts），因此不能只剩字面量匹配；
      // 同时原生标题可能包含括号/加号，必须保留 [regex]::Escape 的字面量兜底。
      assert.match(script, /-match \$WindowTitle/);
      assert.match(script, /-match \$titlePattern/);
      assert.match(script, /\[regex\]::Escape\(\$WindowTitle\)/);
      assert.doesNotMatch(script, /-notmatch \$titlePattern/);
    });
  }
  if (process.platform !== 'win32') {
    t.skip('仅 Windows 助手脚本使用 SendKeys/UI Automation 的标题匹配');
    return;
  }
  const execFileAsync = promisify(execFile);
  const extractMatcher = (script: string): string => {
    const start = script.indexOf('function Test-WindowTitle');
    const end = script.indexOf('\n  }', start);
    assert.ok(start >= 0 && end > start, '脚本必须包含 Test-WindowTitle');
    return script.slice(start, end + 4);
  };
  const runMatcher = async (pattern: string, title: string): Promise<boolean> => {
    const matcher = extractMatcher(DESKTOP_HELPER_SCRIPT);
    const ps = [
      `$WindowTitle = '${pattern.replace(/'/g, "''")}'`,
      "$titlePattern = if ($WindowTitle -ne '') { [regex]::Escape($WindowTitle) } else { '' }",
      '$titleRegexOk = $false',
      "if ($WindowTitle -ne '') { try { [void][regex]::new($WindowTitle); $titleRegexOk = $true } catch { } }",
      matcher,
      `Write-Output (Test-WindowTitle '${title.replace(/'/g, "''")}')`,
    ].join('\n');
    const file = path.join(os.tmpdir(), `eyeguard-title-${process.pid}-${Math.random().toString(16).slice(2)}.ps1`);
    await writeFile(file, ps, 'utf8');
    try {
      const { stdout } = await execFileAsync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', file]);
      return stdout.trim() === 'True';
    } finally {
      await rm(file, { force: true });
    }
  };
  await t.test('C-I-13-regex-pattern', async () => {
    assert.equal(await runMatcher('Notepad.*untitled', 'Notepad - untitled.txt'), true);
  });
  await t.test('C-I-13-native-parentheses', async () => {
    assert.equal(await runMatcher('App (x64)', 'App (x64)'), true);
  });
  await t.test('C-I-13-negative', async () => {
    assert.equal(await runMatcher('Notepad.*untitled', 'Calculator'), false);
  });
});

