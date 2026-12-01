import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const outDir = path.join(root, '.tmp', 'prototype-frame-capture');
const sitePort = Number(process.env.PORT ?? 5217);

const checks = [];
let failed = 0;

function record(name, ok, detail = '') {
  checks.push({ name, ok, detail });
  if (!ok) failed += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
}

function isPortOpen(port) {
  return new Promise((resolve) => {
    const socket = net.connect({ host: '127.0.0.1', port });
    socket.once('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.once('error', () => resolve(false));
  });
}

function waitPort(port, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    const attempt = () => {
      isPortOpen(port).then((open) => {
        if (open) return resolve();
        if (Date.now() > deadline) return reject(new Error(`端口 ${port} 在 ${timeoutMs}ms 内未就绪`));
        setTimeout(attempt, 120);
      });
    };
    attempt();
  });
}

function stats(values) {
  if (values.length === 0) return { count: 0 };
  const sorted = [...values].sort((a, b) => a - b);
  const pick = (q) => sorted[Math.min(sorted.length - 1, Math.floor(q * (sorted.length - 1)))];
  return {
    count: sorted.length,
    p50: Number(pick(0.5).toFixed(2)),
    p95: Number(pick(0.95).toFixed(2)),
    max: Number(sorted[sorted.length - 1].toFixed(2)),
    mean: Number((sorted.reduce((a, b) => a + b, 0) / sorted.length).toFixed(2)),
  };
}

function summarize(records) {
  const intervals = [];
  for (let i = 1; i < records.length; i += 1) intervals.push(records[i].t - records[i - 1].t);
  const capture = records.map((r) => r.captureMs ?? 0);
  const dropout = intervals.filter((v) => v > 25).length;
  return {
    frames: records.length,
    interval: stats(intervals),
    captureMs: stats(capture),
    dropoutOver25ms: dropout,
    dropoutRatio: intervals.length === 0 ? 0 : Number((dropout / intervals.length).toFixed(3)),
  };
}

const captureInstaller = () => {
  const state = {
    active: false,
    mode: 'off',
    records: [],
    remaining: 0,
    error: null,
    lastBlocks: null,
  };
  const off = document.createElement('canvas');
  off.width = 140;
  off.height = 95;
  const octx = off.getContext('2d', { willReadFrequently: true });
  const blockW = 14;
  const blockH = 19;
  const blockCols = 10;
  const blockRows = 5;

  function tick(t) {
    if (state.active && state.remaining > 0) {
      const started = performance.now();
      let captureMs = 0;
      if (state.mode !== 'baseline') {
        const canvas = document.getElementById('scene');
        if (!canvas) {
          state.error = 'scene canvas 不可见';
          state.remaining = 0;
        } else {
          try {
            if (state.mode === 'scaled') {
              octx.drawImage(canvas, 0, 0, off.width, off.height);
              const img = octx.getImageData(0, 0, off.width, off.height);
              const blocks = [];
              for (let by = 0; by < blockRows; by += 1) {
                for (let bx = 0; bx < blockCols; bx += 1) {
                  let sum = 0;
                  let n = 0;
                  for (let y = by * blockH; y < (by + 1) * blockH; y += 1) {
                    for (let x = bx * blockW; x < (bx + 1) * blockW; x += 1) {
                      const i = (y * off.width + x) * 4;
                      sum += (img.data[i] * 299 + img.data[i + 1] * 587 + img.data[i + 2] * 114) / 1000;
                      n += 1;
                    }
                  }
                  blocks.push(Number((sum / Math.max(1, n)).toFixed(2)));
                }
              }
              state.lastBlocks = blocks;
            } else if (state.mode === 'full') {
              const ctx = canvas.getContext('2d');
              const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
              state.lastBytes = img.data.length;
            }
          } catch (error) {
            state.error = String(error);
          }
          captureMs = performance.now() - started;
        }
      }
      state.records.push({
        t,
        captureMs,
        blocks: state.mode === 'scaled' ? state.lastBlocks : undefined,
      });
      state.remaining -= 1;
    }
    requestAnimationFrame(tick);
  }
  requestAnimationFrame(tick);

  window.__fcap = {
    start(mode, count) {
      state.active = true;
      state.mode = mode;
      state.remaining = count;
      state.records = [];
      state.error = null;
    },
    stop() {
      state.active = false;
      state.remaining = 0;
    },
    snapshot() {
      return { records: state.records.slice(), error: state.error };
    },
  };
};

const glInstaller = async () => {
  const canvas = document.createElement('canvas');
  canvas.width = 640;
  canvas.height = 480;
  document.body.appendChild(canvas);
  const gl = canvas.getContext('webgl', { preserveDrawingBuffer: true, antialias: false });
  if (!gl) return { error: 'WebGL 不可用' };
  const state = { active: false, mode: 'off', records: [], remaining: 0, error: null };
  const probe = new Uint8Array(64 * 64 * 4);
  const full = new Uint8Array(640 * 480 * 4);

  function tick(t) {
    if (state.active && state.remaining > 0) {
      const started = performance.now();
      let captureMs = 0;
      try {
        const phase = t / 1000;
        gl.clearColor(
          (Math.sin(phase) + 1) / 2,
          (Math.cos(phase * 0.7) + 1) / 2,
          0.5,
          1,
        );
        gl.clear(gl.COLOR_BUFFER_BIT);
        if (state.mode === 'read64') {
          gl.readPixels(0, 0, 64, 64, gl.RGBA, gl.UNSIGNED_BYTE, probe);
          state.lastByte = probe[0];
        } else if (state.mode === 'readfull') {
          gl.readPixels(0, 0, 640, 480, gl.RGBA, gl.UNSIGNED_BYTE, full);
          state.lastByte = full[0];
        }
      } catch (error) {
        state.error = String(error);
      }
      captureMs = performance.now() - started;
      state.records.push({ t, captureMs, byte: state.lastByte });
      state.remaining -= 1;
    }
    requestAnimationFrame(tick);
  }
  requestAnimationFrame(tick);

  window.__glcap = {
    start(mode, count) {
      state.active = true;
      state.mode = mode;
      state.remaining = count;
      state.records = [];
      state.error = null;
    },
    stop() {
      state.active = false;
      state.remaining = 0;
    },
    snapshot() {
      return { records: state.records.slice(), error: state.error };
    },
  };
  return { ok: true };
};

async function runCapture(page, controller, mode, count) {
  await page.evaluate(
    ({ name, mode, count }) => window[name].start(mode, count),
    { name: controller, mode, count },
  );
  const waitMs = Math.ceil(count / 55) * 1000 + 500;
  await new Promise((resolve) => setTimeout(resolve, waitMs));
  const snapshot = await page.evaluate(
    ({ name }) => window[name].snapshot(),
    { name: controller },
  );
  return snapshot;
}

async function main() {
  await mkdir(outDir, { recursive: true });
  if (await isPortOpen(sitePort)) {
    console.error(`端口 ${sitePort} 已被占用，请先清理或设置 PORT 环境变量`);
    process.exit(1);
  }

  const site = spawn(process.execPath, [path.join(root, 'examples', 'game3d-site', 'server.mjs')], {
    cwd: root,
    env: { ...process.env, PORT: String(sitePort) },
    stdio: 'ignore',
    windowsHide: true,
  });

  let browser = null;
  const result = {
    port: sitePort,
    startedAt: new Date().toISOString(),
    phases: {},
    checks: [],
  };

  try {
    await waitPort(sitePort, 15000);
    browser = await chromium.launch({ channel: 'msedge', headless: true });
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.addInitScript(captureInstaller);
    await page.goto(`http://127.0.0.1:${sitePort}/`, { waitUntil: 'load' });
    await page.waitForSelector('#scene');
    await new Promise((resolve) => setTimeout(resolve, 800));

    await page.keyboard.down('ArrowUp');
    const baseline = await runCapture(page, '__fcap', 'baseline', 120);
    const scaled = await runCapture(page, '__fcap', 'scaled', 120);
    await page.keyboard.up('ArrowUp');
    const full = await runCapture(page, '__fcap', 'full', 60);

    result.phases.gameBaseline = summarize(baseline.records);
    result.phases.gameScaled = summarize(scaled.records);
    result.phases.gameFull = summarize(full.records);
    result.phases.gameScaled.error = scaled.error;
    result.phases.gameFull.error = full.error;

    const scaledBlocks = scaled.records.filter((r) => Array.isArray(r.blocks)).map((r) => r.blocks);
    const uniqueFrames = new Set(scaledBlocks.map((b) => b.join(','))).size;
    result.phases.gameScaled.blockGrid = '10x5';
    result.phases.gameScaled.uniqueBlockVectors = uniqueFrames;

    record(
      '缩略捕获可用且块统计非空',
      scaledBlocks.length > 0 && scaledBlocks.every((b) => b.length === 50) && !scaled.error,
      `帧数 ${scaledBlocks.length}，错误 ${scaled.error ?? '无'}`,
    );
    record(
      '缩略捕获到真实变化的画面',
      uniqueFrames > Math.max(2, Math.floor(scaledBlocks.length / 10)),
      `唯一块向量 ${uniqueFrames}/${scaledBlocks.length}`,
    );
    record(
      '缩略捕获每帧耗时 p95 < 8ms',
      result.phases.gameScaled.captureMs.p95 < 8,
      `p95 ${result.phases.gameScaled.captureMs.p95}ms`,
    );
    record(
      '缩略捕获期间帧间隔 p95 ≤ 25ms（约 40fps+）',
      result.phases.gameScaled.interval.p95 <= 25,
      `p95 ${result.phases.gameScaled.interval.p95}ms，掉帧率 ${result.phases.gameScaled.dropoutRatio}`,
    );
    record(
      '全分辨率捕获可稳定完成',
      full.records.length === 60 && !full.error,
      `帧数 ${full.records.length}，p95 ${result.phases.gameFull.captureMs.p95}ms，错误 ${full.error ?? '无'}`,
    );

    const glPage = await context.newPage();
    await glPage.goto(`http://127.0.0.1:${sitePort}/index.html`, { waitUntil: 'load' });
    const glReady = await glPage.evaluate(glInstaller);
    if (glReady?.ok) {
      const glBase = await runCapture(glPage, '__glcap', 'baseline', 120);
      const gl64 = await runCapture(glPage, '__glcap', 'read64', 120);
      const glFull = await runCapture(glPage, '__glcap', 'readfull', 60);
      result.phases.webglBaseline = summarize(glBase.records);
      result.phases.webglRead64 = summarize(gl64.records);
      result.phases.webglReadFull = summarize(glFull.records);
      result.phases.webglRead64.error = gl64.error;

      const read64Bytes = gl64.records.map((r) => r.byte).filter((v) => typeof v === 'number');
      record(
        'WebGL rAF 内 readPixels（64×64）可读回数据',
        read64Bytes.length === 120 && !gl64.error,
        `帧数 ${read64Bytes.length}，首字节样本 ${read64Bytes.slice(0, 5).join(',')}`,
      );
      record(
        'WebGL readPixels 每帧耗时 p95 < 8ms',
        result.phases.webglRead64.captureMs.p95 < 8,
        `p95 ${result.phases.webglRead64.captureMs.p95}ms`,
      );
      record(
        'WebGL 全帧 readPixels 可完成',
        glFull.records.length === 60 && !glFull.error,
        `p95 ${result.phases.webglReadFull.captureMs.p95}ms，错误 ${glFull.error ?? '无'}`,
      );
    } else {
      record('WebGL 可用', false, glReady?.error ?? '初始化失败');
    }
  } catch (error) {
    record('原型执行未抛错', false, String(error));
  } finally {
    if (browser) await browser.close().catch(() => {});
    site.kill();
  }

  result.checks = checks;
  result.failed = failed;
  await writeFile(path.join(outDir, 'result.json'), `${JSON.stringify(result, null, 2)}\n`);
  console.log(`\n结果已写入 ${path.join(outDir, 'result.json')}`);
  console.log(`检查项：${checks.length - failed}/${checks.length} 通过`);
  process.exit(failed === 0 ? 0 : 1);
}

main();
