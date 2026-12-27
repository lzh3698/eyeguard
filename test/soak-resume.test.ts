import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type net from 'node:net';
import { mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { loadConfig } from '../src/config/load.js';
import { runSoak, soakExitCode } from '../src/soak/run.js';

async function withApiConfig(
  project: string,
  run: (context: { configPath: string; configDir: string; port: number }) => Promise<void>,
): Promise<void> {
  const server = http.createServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ ok: true }));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as net.AddressInfo).port;
  const rawDir = await mkdtemp(path.join(os.tmpdir(), 'eyeguard-soak-resume-'));
  // Windows CI 的 TEMP 可能含 8.3 短路径/联接点，先取真实路径，避免与 runSoak 的 realpath 边界校验口径不一致
  const dir = await realpath(rawDir);
  const yaml = `project: ${project}
type: api
ready_wait_ms: 5000
api:
  base_url: http://127.0.0.1:${port}
  timeout_ms: 3000
gate:
  allow_unknown: false
  require_all_checks_compiled: true
  coverage: {}
scenes:
  - name: stable
    actions:
      - request:
          name: stable
          url: /stable
    checks:
      - type: deterministic
        expr: "status === 200"
        description: "HTTP 状态为 200"
`;
  try {
    const configPath = path.join(dir, 'eyeguard.yaml');
    await writeFile(configPath, yaml, 'utf8');
    await run({ configPath, configDir: dir, port });
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

test('D-501：分段暂停后 resume 续跑同一 soak，轮次连续且只能沿用原计划', async () => {
  await withApiConfig('soak-resume', async ({ configPath, configDir }) => {
    const config = await loadConfig(configPath);
    const first = await runSoak(config, { maxRuns: 4, segmentMs: 1 });
    assert.equal(first.plan.maxRuns, 4);
    assert.equal(first.status, 'paused');
    assert.equal(first.stopReason, 'segment');
    assert.ok(first.rounds.length >= 1 && first.rounds.length < 4, `首段轮数异常：${first.rounds.length}`);
    assert.equal(soakExitCode(first), 0);
    const soakId = first.soakId;
    const startedAt = first.startedAt;
    const durationBefore = first.durationMs;

    await assert.rejects(
      runSoak(config, { resumeSoakId: soakId, maxRuns: 4, intervalMs: 5 }),
      /沿用原计划/,
    );
    await assert.rejects(
      runSoak(config, { resumeSoakId: soakId, maxRuns: 99 }),
      /沿用原计划/,
    );

    const second = await runSoak(config, { resumeSoakId: soakId, maxRuns: 4, segmentMs: 60 * 60 * 1000 });
    assert.equal(second.soakId, soakId);
    assert.equal(second.startedAt, startedAt);
    assert.equal(second.status, 'completed');
    assert.equal(second.stopReason, 'max_runs');
    assert.equal(second.verdict, 'pass');
    assert.equal(second.rounds.length, 4);
    assert.deepEqual(second.rounds.map((round) => round.index), [1, 2, 3, 4]);
    assert.ok(second.rounds.every((round) => round.execution === 'completed' && round.verdict === 'pass'));
    assert.ok(second.durationMs >= durationBefore);
    assert.equal(second.artifacts.dir, first.artifacts.dir);
    assert.equal(second.artifacts.json, first.artifacts.json);
    assert.deepEqual(await readdir(path.join(configDir, '.eyeguard', 'soak')), [soakId]);
    const saved = JSON.parse(await readFile(second.artifacts.json, 'utf8')) as { status: string; rounds: unknown[] };
    assert.equal(saved.status, 'completed');
    assert.equal(saved.rounds.length, 4);
    assert.equal(soakExitCode(second), 0);

    await assert.rejects(runSoak(config, { resumeSoakId: soakId, maxRuns: 4 }), /不能续跑/);
  });
});

test('D-501：duration 预算跨段累计而非每段重置', async () => {
  await withApiConfig('soak-resume-duration', async ({ configPath }) => {
    const config = await loadConfig(configPath);
    // 首轮在慢 CI runner 上可能接近或超过 1s；duration 预算需留足余量，确保验证的是
    // “跨段累计”而不是被首轮执行耗时偶然耗尽；2500ms 只增加测试时长，不改变产品逻辑。
    const durationMs = 2500;
    const first = await runSoak(config, { durationMs, intervalMs: 500, segmentMs: 1 });
    assert.equal(first.status, 'paused');
    assert.equal(first.stopReason, 'segment');
    assert.equal(first.rounds.length, 1);
    assert.equal(soakExitCode(first), 0);

    const second = await runSoak(config, {
      resumeSoakId: first.soakId,
      durationMs,
      intervalMs: 500,
      segmentMs: 5000,
    });
    assert.ok(second.status === 'completed' || second.status === 'stopped', `状态=${second.status}`);
    assert.equal(second.stopReason, 'duration');
    assert.equal(second.verdict, 'pass');
    assert.ok(second.durationMs >= durationMs, `总时长应跨段累计：${second.durationMs}`);
    assert.ok(second.rounds.length >= first.rounds.length + 1);
    assert.deepEqual(second.rounds.map((round) => round.index), second.rounds.map((_round, index) => index + 1));
    assert.equal(soakExitCode(second), second.status === 'completed' ? 0 : 2);
  });
});

test('D-501：resume 拒绝项目不一致与非法分段时长', async () => {
  await withApiConfig('soak-resume-a', async ({ configPath, configDir }) => {
    const config = await loadConfig(configPath);
    const first = await runSoak(config, { maxRuns: 2, segmentMs: 1 });
    assert.equal(first.status, 'paused');
    assert.equal(first.rounds.length, 1);
    await assert.rejects(
      runSoak(config, { maxRuns: 2, segmentMs: 0 }),
      /segmentMs 必须在/,
    );
    const otherPath = path.join(configDir, 'other.yaml');
    await writeFile(otherPath, await readFile(configPath, 'utf8').then((text) => text.replace('project: soak-resume-a', 'project: soak-resume-b')), 'utf8');
    const other = await loadConfig(otherPath);
    await assert.rejects(runSoak(other, { resumeSoakId: first.soakId }), /不一致/);
  });
});
