// E-503 性能与容量基线验收：真实 CLI 资源采样/SLO/基线环境匹配、perf-gate 自检、
// 主机噪声与真实回归分类、泄漏曲线与显式未采集边界。
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const cli = path.join(root, 'dist', 'cli', 'index.js');
const checks = [];
let failed = 0;

function record(name, ok, detail = '') {
  checks.push({ name, ok, detail });
  if (!ok) failed += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` - ${detail}` : ''}`);
}

function runNode(args) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, args, { cwd: root, env: { ...process.env, NO_COLOR: '1' }, windowsHide: true });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk.toString(); });
    child.stderr.on('data', (chunk) => { stderr += chunk.toString(); });
    child.on('close', (code) => resolve({ status: code ?? 1, stdout, stderr }));
    child.on('error', (error) => resolve({ status: 1, stdout, stderr: error.message }));
  });
}

function parseJson(text) {
  try { return JSON.parse(text); } catch { return null; }
}

async function main() {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'eyeguard-capacity-accept-'));
  try {
    const sloPath = path.join(dir, 'slo.json');
    const passMetrics = path.join(dir, 'metrics-pass.json');
    const failMetrics = path.join(dir, 'metrics-fail.json');
    await writeFile(sloPath, JSON.stringify([
      { name: 'p95', metric: 'p95Ms', comparator: '<=', target: 200 },
      { name: 'errorRate', metric: 'errorRate', comparator: '<', target: 0.01 },
    ]), 'utf8');
    await writeFile(passMetrics, JSON.stringify({ p95Ms: 150, errorRate: 0 }), 'utf8');
    await writeFile(failMetrics, JSON.stringify({ p95Ms: 250 }), 'utf8');
    const outPath = path.join(dir, 'capacity.json');

    const ok = await runNode([cli, 'capacity', '--baseline', path.join(root, 'docs', 'perf-baseline.json'), '--samples', '3', '--interval-ms', '5', '--slo', sloPath, '--metrics', passMetrics, '--out', outPath, '--json']);
    const report = parseJson(ok.stdout);
    const saved = parseJson(await readFile(outPath, 'utf8').catch(() => ''));
    record('E-503 capacity CLI 采样资源曲线、基线环境匹配与 SLO 通过', ok.status === 0
      && report?.schema === 'eyguard.capacity/1'
      && report?.verdict === 'ok'
      && report?.environment?.cpuCount >= 1
      && typeof report?.environmentFingerprint === 'string'
      && report?.baseline?.present === true
      && ['matched', 'skipped_environment'].includes(report?.baseline?.status)
      && report?.leaks?.schema === 'eyguard.resource-leak/1'
      && report?.leaks?.samples?.length === 3
      && report?.leaks?.status === 'stable'
      && report?.leaks?.collected?.includes('tempEntries')
      && report?.leaks?.notCollected?.includes('openPorts')
      && report?.slo?.evaluation?.passed === true
      && saved?.environmentFingerprint === report?.environmentFingerprint,
    `exit=${ok.status} baseline=${report?.baseline?.status} leaks=${report?.leaks?.status} ${String(ok.stderr).slice(-160)}`);

    const bad = await runNode([cli, 'capacity', '--baseline', path.join(root, 'docs', 'perf-baseline.json'), '--samples', '2', '--interval-ms', '0', '--slo', sloPath, '--metrics', failMetrics, '--json']);
    const badReport = parseJson(bad.stdout);
    record('E-503 SLO 违反与缺失指标失败闭合退出 1', bad.status === 1
      && badReport?.verdict === 'needs_review'
      && badReport?.slo?.evaluation?.passed === false
      && badReport?.slo?.evaluation?.items?.some((item) => item.name === 'errorRate' && item.detail.includes('缺少指标')),
    `exit=${bad.status} items=${JSON.stringify(badReport?.slo?.evaluation?.items?.map((item) => item.detail) ?? [])}`);

    const mismatchBaseline = path.join(dir, 'baseline-other.json');
    await writeFile(mismatchBaseline, JSON.stringify({
      schemaVersion: 'eyeguard.perf/1',
      recordedAt: '2026-12-27T00:00:00.000Z',
      node: 'v24',
      platform: 'other-platform',
      hardwareFingerprint: 'deadbeefdeadbeef',
      thresholdPct: 20,
      operations: {},
    }), 'utf8');
    const mismatch = await runNode([cli, 'capacity', '--baseline', mismatchBaseline, '--samples', '2', '--interval-ms', '0', '--json']);
    const mismatchReport = parseJson(mismatch.stdout);
    record('E-503 平台/硬件指纹不一致显式跳过不冒充通过', mismatch.status === 0
      && mismatchReport?.baseline?.compatible === false
      && mismatchReport?.baseline?.status === 'skipped_environment'
      && mismatchReport?.baseline?.reasons?.some((reason) => reason.includes('平台不一致') || reason.includes('硬件指纹不一致')),
    `baseline=${mismatchReport?.baseline?.status} reasons=${JSON.stringify(mismatchReport?.baseline?.reasons ?? [])}`);

    const text = await runNode([cli, 'capacity', '--baseline', path.join(root, 'docs', 'perf-baseline.json'), '--samples', '2', '--interval-ms', '0']);
    record('E-503 文本输出含容量/泄漏/未采集边界与边界声明', text.status === 0
      && text.stdout.includes('容量复核')
      && text.stdout.includes('未采集边界：openPorts, childProcessTable, systemHandleTable')
      && text.stdout.includes('边界：'),
    String(text.stdout).slice(-180));

    const selfTest = await runNode([path.join(root, 'scripts', 'perf-gate.mjs'), '--self-test']);
    record('E-503 perf-gate 自检：确定性 25% 退化判定回归并拦截', selfTest.status === 0
      && selfTest.stdout.includes('自检通过')
      && selfTest.stdout.includes('25% 退化被拦截'),
    String(selfTest.stderr).slice(-160));

    const gate = await import(pathToFileURL(path.join(root, 'dist', 'perf', 'gate.js')).href);
    const env = { platform: 'win32-x64', arch: 'x64', cpuModel: 'Test CPU', cpuCount: 8, memoryBucketGb: 16, node: process.version };
    const baseEnv = gate.environmentFingerprint(env);
    const testBaseline = {
      schemaVersion: 'eyeguard.perf/1', recordedAt: '2026-12-27T00:00:00.000Z', node: process.version,
      platform: env.platform, cpuModel: env.cpuModel, cpuCount: env.cpuCount, memoryBucketGb: env.memoryBucketGb,
      hardwareFingerprint: baseEnv, thresholdPct: 20,
      operations: { op: { p95Ms: 100, medianMs: 80, samples: 25, workload: 't' } },
    };
    const noise = gate.classifyPerfGate({ baseline: testBaseline, currentEnvironment: env, measurements: [{ name: 'op', p95Ms: 170, medianMs: 82, samples: 25 }] });
    const regression = gate.classifyPerfGate({ baseline: testBaseline, currentEnvironment: env, measurements: [{ name: 'op', p95Ms: 140, medianMs: 110, samples: 25 }] });
    record('E-503 性能门禁不把主机噪声当代码回归，真实回归仍阻断', noise.status === 'host_noise_suspected'
      && noise.ok === true
      && regression.status === 'regression'
      && regression.ok === false
      && gate.environmentFingerprint({ ...env, cpuCount: 16 }) !== baseEnv,
    `noise=${noise.status} regression=${regression.status}`);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
  console.log(`\n验收结果：${checks.length - failed}/${checks.length} 通过`);
  if (failed > 0) {
    for (const item of checks.filter((check) => !check.ok)) console.log(`- ${item.name}${item.detail ? `：${item.detail}` : ''}`);
    process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error(`验收中断：${error.stack ?? error.message}`);
  process.exitCode = 2;
});