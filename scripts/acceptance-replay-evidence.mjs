import { spawnSync } from 'node:child_process';
import { access, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const cli = path.join(root, 'dist', 'cli', 'index.js');
const tempDir = path.join(root, '.tmp', 'acceptance-replay-evidence');

const checks = [];
let failed = 0;

function record(name, ok, detail = '') {
  checks.push({ name, ok, detail });
  if (!ok) failed += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
}

function tail(text, limit = 500) {
  const value = String(text ?? '').trim();
  return value.length <= limit ? value : value.slice(-limit);
}

async function exists(target) {
  try {
    await access(target);
    return true;
  } catch {
    return false;
  }
}

async function fileSize(target) {
  try {
    return (await stat(target)).size;
  } catch {
    return 0;
  }
}

async function isPng(target) {
  try {
    const buffer = await readFile(target);
    return buffer.length > 8
      && buffer[0] === 0x89 && buffer[1] === 0x50
      && buffer[2] === 0x4e && buffer[3] === 0x47;
  } catch {
    return false;
  }
}

async function isWebm(target) {
  try {
    const buffer = await readFile(target);
    return buffer.length > 4
      && buffer[0] === 0x1a && buffer[1] === 0x45
      && buffer[2] === 0xdf && buffer[3] === 0xa3;
  } catch {
    return false;
  }
}

function configYaml(project) {
  return `project: ${project}
type: game3d
base_url: http://127.0.0.1:5222
start_command: node ../../examples/game-visual-site/server.mjs
ready_wait_ms: 20000
browser: msedge
headless: true
viewport:
  width: 1280
  height: 720
baseline:
  dir: .eyeguard/baselines
  require_approval: false
  drift_alert_runs: 3
diff:
  pixel_threshold: 0.001
  pixelmatch_threshold: 0.1
  ignore_regions: []
capture:
  console_errors: true
  network_failures: true
  ignore_network_patterns: []
  full_page: false
  stabilize: true
  timeout_ms: 30000
record:
  video: true
  keyframes: 2
temporal:
  timeline:
    mode: raf
    fps: 60
    duration_ms: 2000
    block_cols: 10
    block_rows: 6
    selector: canvas
    flicker_min_hz: 3
    flicker_max_hz: 50
    flicker_min_amplitude: 4
    flicker_min_cycles: 2
    jitter_std: 4
engine:
  kind: custom
  probe_timeout_ms: 2000
game:
  dimension: 3d
  probe_checks: []
gate:
  allow_unknown: false
  require_all_checks_compiled: true
  coverage: {}
vision:
  enabled: false
  providers: []
critic:
  enabled: false
scenes:
  - name: replay-race
    actions:
      - goto: /?bug=race
      - wait_ms: 500
      - replay_consistency: { runs: 2, frames: 120 }
      - screenshot: final
    checks:
      - type: deterministic
        expr: "document.title.includes('视觉')"
        description: "视觉演示页已渲染"
      - type: deterministic
        text: "无控制台 error"
`;
}

async function main() {
  await rm(tempDir, { recursive: true, force: true });
  await mkdir(tempDir, { recursive: true });
  const config = path.join(tempDir, 'replay-evidence.yaml');
  await writeFile(config, configYaml('acceptance-replay-evidence'), 'utf8');

  const proc = spawnSync(process.execPath, [cli, 'run', 'acceptance-replay-evidence', '--config', config], {
    cwd: tempDir,
    encoding: 'utf8',
    timeout: 300000,
    windowsHide: true,
  });
  const output = `${proc.stdout ?? ''}\n${proc.stderr ?? ''}`;
  record('重放证据运行退出码', proc.status === 1, `实际 ${proc.status}；${tail(output, 400)}`);

  const runsDir = path.join(tempDir, '.eyeguard', 'runs');
  const created = await readdir(runsDir, { withFileTypes: true })
    .then((entries) => entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name))
    .catch(() => []);
  if (created.length !== 1) {
    record('运行目录唯一', false, `${created.length} 个；${tail(output, 400)}`);
    return;
  }
  const runDir = path.join(runsDir, created[0]);
  let result;
  try {
    result = JSON.parse(await readFile(path.join(runDir, 'result.json'), 'utf8'));
  } catch (error) {
    record('结果文件可读', false, tail(error.message, 300));
    return;
  }
  const scene = (result.scenes ?? [])[0];
  const replay = scene?.replayConsistency;
  const anomalies = replay?.anomalies ?? [];
  record('场景结论需复核', scene?.verdict === 'needs_review', String(scene?.verdict));
  record('重放检出不一致', anomalies.length > 0, String(anomalies.length));
  record('重放异常带运行序号', anomalies.length > 0 && anomalies.every((item) => item.runIndex === 2),
    JSON.stringify(anomalies.map((item) => item.runIndex).slice(0, 8)));

  const evidence = scene?.videoEvidence;
  const clips = evidence?.clips ?? [];
  record('多段重放生成片段', clips.length >= 1, String(clips.length));
  record('片段来源为重放', clips.length > 0 && clips.every((clip) => clip.source === 'replay'),
    JSON.stringify(clips.map((clip) => clip.source)));
  const clip = clips[0];
  if (clip) {
    const clipAbs = path.join(runDir, clip.video);
    record('片段 WebM 落盘', await exists(clipAbs)
      && (await fileSize(clipAbs)) > 1000
      && await isWebm(clipAbs), `${await fileSize(clipAbs)} 字节`);
    record('片段时长在窗口内', clip.durationMs > 0 && clip.durationMs <= 4000, String(clip.durationMs));
    record('片段起点落在视频内', clip.startMs >= 0, String(clip.startMs));
  }
  record('多帧拼图存在', evidence?.contactSheet
    ? await isPng(path.join(runDir, evidence.contactSheet)) : false,
  String(evidence?.contactSheet));
  record('拼图帧来源为重放', (evidence?.sheetFrames ?? []).length > 0
    && evidence.sheetFrames.every((frame) => frame.source === 'replay'),
  JSON.stringify((evidence?.sheetFrames ?? []).map((frame) => frame.source)));
  const clipsJsonPath = path.join(runDir, evidence?.artifact ?? 'missing');
  let clipsJson;
  try {
    clipsJson = JSON.parse(await readFile(clipsJsonPath, 'utf8'));
  } catch {
    clipsJson = null;
  }
  record('重放证据 JSON schema', clipsJson?.schema_version === 'eyguard.video-evidence/1',
    String(clipsJson?.schema_version));
  record('重放证据 JSON 片段', (clipsJson?.clips ?? []).length === clips.length,
    String((clipsJson?.clips ?? []).length));

  const md = await readFile(path.join(runDir, 'report.md'), 'utf8');
  const html = await readFile(path.join(runDir, 'report.html'), 'utf8');
  record('Markdown 重放片段小节', md.includes('重放段') && (clip ? md.includes(clip.video) : false));
  record('HTML 重放片段小节', html.includes('重放段') && (clip ? html.includes(clip.video) : false));
  record('控制台无场景错误', !(scene?.error ?? ''), tail(scene?.error, 200));
}

try {
  await main();
} finally {
  if (failed === 0) await rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
}

const passed = checks.length - failed;
console.log(`\n${failed === 0 ? 'PASS' : 'FAIL'} 重放证据验收：${passed}/${checks.length} 断言通过`);
process.exit(failed === 0 ? 0 : 1);
