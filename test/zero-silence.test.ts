import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import type { Config, RunResult } from '../src/types.js';
import {
  ZERO_SILENCE_BOUNDARY,
  ZERO_SILENCE_SCHEMA,
  analyzeZeroSilence,
  applyZeroSilenceEscalation,
  renderZeroSilenceReport,
} from '../src/visibility/zero-silence.js';

function baseResult(overrides: Record<string, unknown> = {}): RunResult {
  return {
    schemaVersion: 'eyeguard.p2-adapters/11',
    runId: 'run-zero-silence',
    project: 'zero-silence-unit',
    type: 'api',
    verdict: 'pass',
    verdictLabel: '通过',
    reasons: [],
    scenes: [{
      name: 'home',
      verdict: 'pass',
      reasons: [],
      checks: [{ id: 'check-home', status: 'pass', type: 'deterministic', source: 'check', description: '首页检查' }],
      actions: [],
      capture: {},
      diff: { status: 'no_baseline', threshold: 0.01 },
      baseline: { status: 'candidate' },
      screenshots: [],
    }],
    summary: { unknown: 0, uncompiled: 0, manualChecks: 0, providerErrors: 0 },
    vision: { enabled: false, providerErrors: 0, checks: 0 },
    coverage: {
      passed: true,
      requiredScenes: ['home'],
      requiredCheckTypes: ['deterministic'],
      requiredStates: [],
      missingScenes: [],
      missingCheckTypes: [],
      missingStates: [],
      notes: [],
    },
    risk: { passed: true, exceeded: false, limits: { maxUnknown: 0 }, reasons: [], usage: {} },
    cost: { unpricedCalls: 0 },
    review: { unmatchedHits: 0, unmatchedSamples: [] },
    environment: { node: 'v24', platform: 'win32', browser: 'chromium', viewport: [1280, 720] },
    artifacts: {},
    ...overrides,
  } as unknown as RunResult;
}

function baseConfig(overrides: Record<string, unknown> = {}): Config {
  return {
    project: 'zero-silence-unit',
    profile: 'standard',
    scenes: [{ name: 'home', actions: [], checks: [] }],
    joint: { enabled: false, scenarios: [] },
    ...overrides,
  } as unknown as Config;
}

test('零静默：材料性降级显式可见并升级 pass，信息级条目只披露不改变三态', () => {
  const result = baseResult({
    vision: { enabled: true, providerErrors: 2, checks: 1 },
    security: {
      status: 'checked',
      mode: 'standard',
      sandbox: { mode: 'host', available: true },
      scanners: [
        { id: 'secrets', status: 'pass', required: true, findingCount: 0, durationMs: 1 },
        { id: 'dast', status: 'skipped', required: false, findingCount: 0, durationMs: 0, reason: 'DAST 未启用' },
      ],
      summary: { scannerErrors: 0, requiredMissing: 0 },
      verdictImpact: 'none',
      reasons: [],
    },
    coverage: {
      passed: true,
      requiredScenes: [],
      requiredCheckTypes: [],
      requiredStates: [],
      missingScenes: [],
      missingCheckTypes: [],
      missingStates: [],
      notes: ['覆盖率门禁未配置 required_scenes / required_check_types / required_states，本次不检查覆盖门禁'],
    },
    risk: { passed: true, exceeded: false, limits: {}, reasons: [], usage: {} },
    scenes: [{
      name: 'home',
      verdict: 'pass',
      reasons: [],
      checks: [
        { id: 'check-home', status: 'unknown', type: 'deterministic', source: 'check', description: '未知检查', detail: '模型输出异常' },
        { id: 'check-uncompiled', status: 'uncompiled', type: 'deterministic', source: 'check', description: '未编译检查' },
        { id: 'check-manual', status: 'manual', type: 'vision', source: 'check', description: '人工检查' },
        { id: 'check-skip', status: 'not_run', type: 'vision', source: 'check', description: '跳过检查', detail: '按配置跳过' },
      ],
      temporalVlmAdvisory: {
        status: 'all_failed',
        note: '模型全部失败',
        providers: [{ provider: 'mock', model: 'm', status: 'error', error: '返回非法 JSON' }],
      },
      actions: [],
      capture: {},
      diff: { status: 'no_baseline', threshold: 0.01 },
      baseline: { status: 'candidate' },
      screenshots: [],
    }],
  });

  const report = analyzeZeroSilence(result, baseConfig());
  assert.equal(report.schema, ZERO_SILENCE_SCHEMA);
  assert.equal(report.boundary, ZERO_SILENCE_BOUNDARY);
  assert.equal(report.verdict, 'pass');
  assert.equal(report.verdictImpact, 'needs_review');
  assert.equal(report.silentPass, true);
  assert.equal(report.counts.needs_review, 5);
  assert.equal(report.counts.blocked, 0);
  assert.equal(report.counts.info, 5);
  const byPath = new Map(report.entries.map((entry) => [entry.path, entry]));
  assert.equal(byPath.get('vision.providerErrors')?.category, 'provider_failure');
  assert.equal(byPath.get('vision.providerErrors')?.materiality, 'needs_review');
  assert.equal(byPath.get('scenes[home].temporalVlmAdvisory.providers[0]')?.category, 'model_output_error');
  assert.equal(byPath.get('scenes[home].checks[check-home]')?.category, 'unknown_result');
  assert.equal(byPath.get('scenes[home].checks[check-uncompiled]')?.category, 'uncompiled_check');
  assert.equal(byPath.get('scenes[home].checks[check-manual]')?.category, 'manual_check');
  assert.equal(byPath.get('scenes[home].checks[check-manual]')?.materiality, 'info');
  assert.equal(byPath.get('scenes[home].checks[check-skip]')?.category, 'not_run_check');
  assert.equal(byPath.get('security.scanners[dast]')?.category, 'scanner_disabled');
  assert.equal(byPath.get('security.scanners[dast]')?.materiality, 'info');
  assert.equal(byPath.get('coverage.requirements')?.category, 'threshold_missing');
  assert.equal(byPath.get('risk.limits')?.category, 'threshold_missing');
  assert.ok(report.reasons.some((line) => line.startsWith('[零静默] vision.providerErrors')));
  assert.ok(report.reasons.every((line) => !line.includes('security.scanners[dast]')));

  const escalated = applyZeroSilenceEscalation(result, baseConfig());
  assert.equal(escalated.silentPass, true);
  assert.equal(result.verdict, 'needs_review');
  assert.equal(result.verdictLabel, '需复核');
  assert.ok(result.reasons.some((line) => line.startsWith('[零静默] vision.providerErrors')));
  assert.ok(!result.reasons.some((line) => line.includes('security.scanners[dast]')));

  const text = renderZeroSilenceReport(report);
  assert.match(text, /静默通过风险：是（已升级）/);
  assert.match(text, /\[需复核\] vision\.providerErrors（提供方失败）：视觉模型提供方失败 2 次/);
  assert.ok(text.includes(ZERO_SILENCE_BOUNDARY));
});

test('零静默：扫描器禁用/必需跳过/错误按材料性阻断或需复核', () => {
  const result = baseResult({
    security: {
      status: 'checked',
      mode: 'enforce',
      sandbox: { mode: 'docker', available: false, reason: '容器不可用' },
      scanners: [
        { id: 'external', status: 'skipped', required: true, findingCount: 0, durationMs: 0, reason: '未配置或未启用外部扫描器' },
        { id: 'sast', status: 'error', required: false, findingCount: 0, durationMs: 1, reason: '解析失败' },
      ],
      summary: { scannerErrors: 1, requiredMissing: 1 },
      verdictImpact: 'blocked',
      reasons: ['必需扫描器缺失'],
    },
  });
  const report = analyzeZeroSilence(result, baseConfig());
  assert.equal(report.verdictImpact, 'blocked');
  assert.equal(report.silentPass, true);
  assert.equal(report.counts.blocked, 2);
  const byPath = new Map(report.entries.map((entry) => [entry.path, entry]));
  assert.equal(byPath.get('security.scanners[external]')?.category, 'scanner_disabled');
  assert.equal(byPath.get('security.scanners[external]')?.materiality, 'blocked');
  assert.equal(byPath.get('security.scanners[sast]')?.category, 'scanner_error');
  assert.equal(byPath.get('security.scanners[sast]')?.materiality, 'needs_review');
  assert.equal(byPath.get('security.summary.requiredMissing')?.materiality, 'blocked');
  assert.equal(byPath.get('security.sandbox')?.category, 'degraded_fallback');
  const escalated = applyZeroSilenceEscalation(baseResult({
    security: {
      status: 'disabled',
      mode: 'enforce',
      sandbox: { mode: 'host', available: false },
      scanners: [],
      summary: { scannerErrors: 0, requiredMissing: 0 },
      verdictImpact: 'blocked',
      reasons: [],
    },
  }), baseConfig());
  assert.equal(escalated.verdictImpact, 'blocked');
  assert.equal(escalated.counts.blocked, 1);
});

test('零静默：配置场景被跳过与未配置阈值在 release 升级、standard 仅信息', () => {
  const result = baseResult({
    project: 'zero-silence-unit',
    scenes: [baseResult().scenes[0]],
    coverage: {
      passed: true,
      requiredScenes: [],
      requiredCheckTypes: [],
      requiredStates: [],
      missingScenes: [],
      missingCheckTypes: [],
      missingStates: [],
      notes: [],
    },
    risk: { passed: true, exceeded: false, limits: {}, reasons: [], usage: {} },
  });
  const config = baseConfig({
    profile: 'release',
    scenes: [
      { name: 'home', actions: [], checks: [] },
      { name: 'skipped-scene', actions: [], checks: [] },
    ],
  });
  const report = analyzeZeroSilence(result, config);
  const byPath = new Map(report.entries.map((entry) => [entry.path, entry]));
  assert.equal(byPath.get('config.scenes[skipped-scene]')?.category, 'scene_skipped');
  assert.equal(byPath.get('config.scenes[skipped-scene]')?.materiality, 'needs_review');
  assert.equal(byPath.get('coverage.requirements')?.materiality, 'needs_review');
  assert.equal(byPath.get('risk.limits')?.materiality, 'needs_review');
  assert.equal(report.silentPass, true);
  assert.equal(report.verdictImpact, 'needs_review');

  const filtered = analyzeZeroSilence({ ...result, sceneFilter: 'home' } as RunResult, config);
  const filteredMap = new Map(filtered.entries.map((entry) => [entry.path, entry]));
  assert.equal(filteredMap.get('config.scenes[skipped-scene]')?.materiality, 'info');
  assert.match(filteredMap.get('config.scenes[skipped-scene]')?.detail ?? '', /显式 --scene=home/);

  const standard = analyzeZeroSilence(result, baseConfig({
    profile: 'standard',
    scenes: [{ name: 'home', actions: [], checks: [] }],
  }));
  const standardPaths = new Map(standard.entries.map((entry) => [entry.path, entry]));
  assert.equal(standardPaths.get('coverage.requirements')?.materiality, 'info');
  assert.equal(standardPaths.get('risk.limits')?.materiality, 'info');
  assert.equal(standard.verdictImpact, 'none');
  assert.equal(standard.silentPass, false);
  const mutated = baseResult({
    coverage: result.coverage,
    risk: result.risk,
  });
  applyZeroSilenceEscalation(mutated, baseConfig({
    profile: 'standard',
    scenes: [{ name: 'home', actions: [], checks: [] }],
  }));
  assert.equal(mutated.verdict, 'pass');
  assert.equal(mutated.reasons.length, 0);
});

test('零静默：采样不足、部分丢弃、例外/规格/共识失效可见且渲染完整', () => {
  const result = baseResult({
    verdict: 'needs_review',
    verdictLabel: '需复核',
    summary: { unknown: 0, uncompiled: 0, manualChecks: 0, providerErrors: 0 },
    joint: { extractionFailures: 1, scenarios: [] },
    review: { unmatchedHits: 2, unmatchedSamples: ['原因A', '原因B'] },
    reviewExceptions: {
      enabled: true,
      status: 'invalid',
      reason: '例外文件无效',
      ignored: [{ id: 'exc-1', reason: '已过期' }],
    },
    spec: { enabled: true, status: 'expired', reason: '规格审批已过期' },
    consensus: { enabled: true, incomplete: 1, conflicts: 1, reasons: ['共识不完整'] },
    risk: { passed: true, exceeded: false, limits: { maxUnknown: 0 }, reasons: [], usage: {} },
    scenes: [{
      name: 'home',
      verdict: 'needs_review',
      reasons: [],
      checks: [{ id: 'check-home', status: 'unknown', type: 'deterministic', source: 'check', description: '未知检查' }],
      visualTimeline: {
        status: 'unknown',
        summary: '未形成有效结论（采样不足）',
        reason: '采样不足',
        coverage: { incomplete: true, insufficientRuns: 1, partialRuns: 0, note: '采样不足 1 段，覆盖能力最低至 0Hz' },
      },
      probeSeries: { status: 'error', reason: '有效采样不足 2 帧', summary: '' },
      temporal: { status: 'insufficient_frames', reason: '采样帧数不足', summary: '' },
      traversals: [{ status: 'failed', summary: '游历失败', reason: '超时', vlm: { errors: 1, stopReason: 'error' } }],
      recording: { status: 'error', reason: '录屏失败' },
      actions: [],
      capture: {},
      diff: { status: 'no_baseline', threshold: 0.01 },
      baseline: { status: 'candidate' },
      screenshots: [],
    }],
  });
  const report = analyzeZeroSilence(result, baseConfig());
  const byPath = new Map(report.entries.map((entry) => [entry.path, entry]));
  assert.equal(byPath.get('joint.extractionFailures')?.category, 'partial_result');
  assert.equal(byPath.get('review.unmatchedHits')?.category, 'partial_result');
  assert.equal(byPath.get('reviewExceptions.status')?.category, 'invalid_exception');
  assert.equal(byPath.get('reviewExceptions.ignored[0]')?.materiality, 'info');
  assert.equal(byPath.get('spec.status')?.category, 'invalid_exception');
  assert.equal(byPath.get('consensus.status')?.category, 'gate_degraded');
  assert.equal(byPath.get('scenes[home].visualTimeline.sampling')?.category, 'sampling_insufficient');
  assert.equal(byPath.get('scenes[home].probeSeries')?.category, 'sampling_insufficient');
  assert.equal(byPath.get('scenes[home].temporal')?.category, 'sampling_insufficient');
  assert.equal(byPath.get('scenes[home].traversals[0]')?.category, 'scene_error');
  assert.equal(byPath.get('scenes[home].traversals[0].vlm')?.category, 'model_output_error');
  assert.equal(byPath.get('scenes[home].recording')?.category, 'provider_failure');
  const text = renderZeroSilenceReport(report);
  assert.match(text, /\[需复核\] joint\.extractionFailures（部分结果丢弃\/未匹配）：联合变量提取失败 1 次/);
  assert.match(text, /\[信息\] reviewExceptions\.ignored\[0\]/);
  assert.ok(text.includes('边界：'));
});

test('零静默：签名例外自动关闭的单元条目降为信息可见且不重新升级 pass', () => {
  const result = baseResult({
    reviewExceptions: {
      enabled: true,
      autoClose: true,
      status: 'applied',
      applied: [{
        id: 'exc-1',
        unit: 'home',
        code: 'check-unknown',
        approvedBy: 'tester',
        expiresAt: '2027-01-31T00:00:00.000Z',
      }],
      ignored: [],
    },
    scenes: [{
      name: 'home',
      verdict: 'pass',
      reasons: ['存在 1 个 unknown 检查项（已按签名例外关闭）'],
      checks: [{ id: 'check-unknown', status: 'unknown', type: 'deterministic', source: 'check', description: '未知检查' }],
      actions: [],
      capture: {},
      diff: { status: 'no_baseline', threshold: 0.01 },
      baseline: { status: 'candidate' },
      screenshots: [],
    }],
  });
  const report = analyzeZeroSilence(result, baseConfig());
  assert.equal(report.verdictImpact, 'none');
  assert.equal(report.silentPass, false);
  const entry = report.entries.find((item) => item.path === 'scenes[home].checks[check-unknown]');
  assert.equal(entry?.materiality, 'info');
  assert.match(entry?.detail ?? '', /已由签名例外 exc-1 覆盖并自动关闭/);
  assert.match(entry?.detail ?? '', /仍需到期复核/);

  const noAutoClose = analyzeZeroSilence({
    ...result,
    reviewExceptions: { ...result.reviewExceptions, autoClose: false },
  } as RunResult, baseConfig());
  assert.equal(noAutoClose.verdictImpact, 'needs_review');
  assert.equal(noAutoClose.silentPass, true);
});

test('零静默：健康结果仅信息级条目时无静默通过且渲染零条目说明', () => {
  const result = baseResult({
    coverage: {
      passed: true,
      requiredScenes: [],
      requiredCheckTypes: [],
      requiredStates: [],
      missingScenes: [],
      missingCheckTypes: [],
      missingStates: [],
      notes: [],
    },
    risk: { passed: true, exceeded: false, limits: {}, reasons: [], usage: {} },
  });
  const report = analyzeZeroSilence(result, baseConfig());
  assert.equal(report.verdictImpact, 'none');
  assert.equal(report.silentPass, false);
  assert.equal(report.counts.info, 2);
  const before = result.verdict;
  applyZeroSilenceEscalation(result, baseConfig());
  assert.equal(result.verdict, before);
  const empty = analyzeZeroSilence(baseResult(), baseConfig());
  const text = renderZeroSilenceReport(empty);
  assert.match(text, /条目：信息 0 · 需复核 0 · 阻断 0/);
  assert.match(text, /未发现已记录的降级\/跳过\/失败\/采样不足\/模型异常项/);
  assert.match(text, /静默通过风险：否/);
});

const root = fileURLToPath(new URL('../../../', import.meta.url));
const cli = path.join(root, '.tmp/test-build/src/cli/index.js');

function runCli(args: string[], cwd: string): Promise<{ status: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile(process.execPath, [cli, ...args], { cwd, encoding: 'utf8', timeout: 60000, windowsHide: true }, (error, stdout, stderr) => {
      const status = typeof (error as NodeJS.ErrnoException | null)?.code === 'number'
        ? (error as unknown as { code: number }).code
        : 0;
      resolve({ status, stdout: stdout ?? '', stderr: stderr ?? '' });
    });
  });
}

test('zero-silence CLI：--run-dir JSON/文本/落盘、材料性退出码与坏目录失败闭合', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'eyguard-zero-silence-cli-'));
  try {
    const result = baseResult({ vision: { enabled: true, providerErrors: 1, checks: 1 } });
    await writeFile(path.join(dir, 'result.json'), JSON.stringify(result), 'utf8');
    const outPath = path.join(dir, 'zero-silence.json');
    const json = await runCli([
      'zero-silence', '--run-dir', dir, '--out', outPath, '--json',
    ], root);
    assert.equal(json.status, 1, json.stderr);
    const parsed = JSON.parse(json.stdout) as { schema: string; verdictImpact: string; silentPass: boolean };
    assert.equal(parsed.schema, ZERO_SILENCE_SCHEMA);
    assert.equal(parsed.verdictImpact, 'needs_review');
    assert.equal(parsed.silentPass, true);
    assert.deepEqual(JSON.parse(await readFile(outPath, 'utf8')), parsed);

    const text = await runCli(['zero-silence', '--run-dir', dir], root);
    assert.equal(text.status, 1, text.stderr);
    assert.match(text.stdout, /零静默覆盖/);
    assert.match(text.stdout, /静默通过风险：是（已升级）/);
    assert.match(text.stdout, /vision\.providerErrors/);

    const healthy = baseResult({
      coverage: {
        passed: true,
        requiredScenes: [],
        requiredCheckTypes: [],
        requiredStates: [],
        missingScenes: [],
        missingCheckTypes: [],
        missingStates: [],
        notes: [],
      },
      risk: { passed: true, exceeded: false, limits: {}, reasons: [], usage: {} },
    });
    const healthyDir = path.join(dir, 'healthy');
    await mkdir(healthyDir, { recursive: true });
    await writeFile(path.join(healthyDir, 'result.json'), JSON.stringify(healthy), 'utf8');
    const ok = await runCli(['zero-silence', '--run-dir', healthyDir], root);
    assert.equal(ok.status, 0, ok.stderr);
    assert.match(ok.stdout, /材料性影响：none/);

    const bad = await runCli(['zero-silence', '--run-dir', path.join(dir, 'missing')], root);
    assert.equal(bad.status, 2);
    assert.match(bad.stderr, /配置错误.*无法读取运行结果/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
