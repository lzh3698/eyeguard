// 桌面场景执行：UIA 动作、截图重试、视觉评审与录屏（D-102 从 run.ts 拆出）。
import { buildDesktopContext, desktopCapture, desktopClick, desktopFill, desktopKeys, desktopScreenshot, ensureDesktopHelper, evaluateDesktopCheck, readDesktopLogs } from '../adapters/desktop.js';
import type { DesktopSnapshot } from '../adapters/desktop.js';
import { pngSize } from '../baseline/governance.js';
import { compileScene } from '../checks/compiler.js';
import { judgeSceneCritic } from '../critic/judge.js';
import { evaluateBaselineAndDiff } from './evaluate.js';
import { startDesktopRecorder } from '../record/desktop.js';
import type { DesktopRecorder } from '../record/desktop.js';
import type { ActionTrace, CheckResult, Config, CriticResult, DesktopAttemptInfo, DesktopLogInfo, RecordingResult, SceneConfig, SceneResult, SceneVisionResult, VideoRuntime } from '../types.js';
import { ensureDir, nowIso, relativeTo, safeSegment, truncate, writeJson } from '../util.js';
import { evaluateSceneVerdict } from '../verdict/engine.js';
import { judgeSceneVision } from '../vision/judge.js';
import { copyFile } from 'node:fs/promises';
import path from 'node:path';
import { emptyCapture } from './scene-common.js';

export function desktopScreenshotName(rawName: string, counts: Map<string, number>): string {
  const base = safeSegment(rawName || 'screenshot');
  let name = base;
  let suffix = 1;
  while (counts.has(name)) {
    suffix += 1;
    name = `${base}-${suffix}`;
  }
  counts.set(name, 1);
  return name;
}

export function desktopRetryNote(attempts: DesktopAttemptInfo[]): string {
  return attempts.length > 1 ? `，重试 ${attempts.length - 1} 次后成功` : '';
}

export async function runDesktopScene(
  config: Config,
  scene: SceneConfig,
  runDir: string,
  runId: string,
  video: VideoRuntime,
): Promise<SceneResult> {
  const sceneDir = path.join(runDir, 'scenes', safeSegment(scene.name));
  await ensureDir(sceneDir);
  const helper = await ensureDesktopHelper(runDir);
  const startedAt = nowIso();
  const start = Date.now();
  const actions: ActionTrace[] = [];
  const screenshots: string[] = [];
  const screenshotCounts = new Map<string, number>();
  let lastScreenshotAbs: string | null = null;
  let sceneError: string | undefined;
  let snapshot: DesktopSnapshot | null = null;
  const desktopAttempts: DesktopAttemptInfo[] = [];
  let recorder: DesktopRecorder | undefined;
  let recording: RecordingResult | undefined;
  const compiled = compileScene(scene);

  const recordAction = (index: number, label: string, ok: boolean, startedAtMs: number, error?: string): void => {
    actions.push({
      index,
      action: label,
      ok,
      durationMs: Date.now() - startedAtMs,
      ...(error ? { error } : {}),
    });
  };

  try {
    const initialName = desktopScreenshotName('initial', screenshotCounts);
    const initialAbs = path.join(sceneDir, `${initialName}.png`);
    const initial = await desktopScreenshot(
      config,
      helper,
      path.join(sceneDir, 'desktop-initial.json'),
      initialAbs,
    );
    snapshot = initial.snapshot;
    lastScreenshotAbs = initialAbs;
    desktopAttempts.push(...initial.attempts);
    screenshots.push(relativeTo(runDir, initialAbs));
  } catch (error) {
    sceneError = `桌面窗口采集失败：${truncate((error as Error).message, 1000)}`;
  }

  if (!sceneError && config.record.video) {
    if (!video.enabled) {
      recording = { status: 'error', keyframes: [], reason: video.reason ?? '录屏未启用' };
    } else {
      try {
        recorder = await startDesktopRecorder({
          config,
          runDir,
          outputDirAbs: sceneDir,
          keyframeCount: config.record.keyframes,
          video,
        });
      } catch (error) {
        recording = {
          status: 'error',
          keyframes: [],
          reason: `桌面录屏启动失败：${truncate((error as Error).message, 400)}`,
        };
      }
    }
  }

  if (!sceneError) {
    for (let index = 0; index < scene.actions.length; index += 1) {
      const action = scene.actions[index]!;
      const actionStart = Date.now();
      if (action.kind === 'wait') {
        await new Promise((resolve) => setTimeout(resolve, action.ms));
        recordAction(index + 1, `wait ${action.ms}ms`, true, actionStart);
        continue;
      }
      try {
        if (action.kind === 'screenshot') {
          const name = desktopScreenshotName(action.name, screenshotCounts);
          const absolute = path.join(sceneDir, `${name}.png`);
          const outcome = await desktopScreenshot(
            config,
            helper,
            path.join(sceneDir, `desktop-shot-${name}.json`),
            absolute,
          );
          snapshot = outcome.snapshot;
          lastScreenshotAbs = absolute;
          desktopAttempts.push(...outcome.attempts);
          screenshots.push(relativeTo(runDir, absolute));
          recordAction(index + 1, `screenshot ${action.name}`, true, actionStart);
          continue;
        }
        if (action.kind === 'click') {
          const outcome = await desktopClick(
            config,
            helper,
            path.join(sceneDir, `desktop-action-${index + 1}.json`),
            action.selector,
          );
          snapshot = outcome.snapshot;
          desktopAttempts.push(...outcome.attempts);
          recordAction(index + 1, `click 控件 ${action.selector}（${outcome.method ?? 'uia'}${desktopRetryNote(outcome.attempts)}）`, true, actionStart);
          continue;
        }
        if (action.kind === 'fill') {
          const outcome = await desktopFill(
            config,
            helper,
            path.join(sceneDir, `desktop-action-${index + 1}.json`),
            action.selector,
            action.value,
          );
          snapshot = outcome.snapshot;
          desktopAttempts.push(...outcome.attempts);
          recordAction(index + 1, `fill 控件 ${action.selector}（${outcome.method ?? 'uia'}${desktopRetryNote(outcome.attempts)}）`, true, actionStart);
          continue;
        }
        if (action.kind === 'press') {
          const outcome = await desktopKeys(
            config,
            helper,
            path.join(sceneDir, `desktop-action-${index + 1}.json`),
            action.key,
          );
          snapshot = outcome.snapshot;
          desktopAttempts.push(...outcome.attempts);
          recordAction(index + 1, `press ${action.key}${desktopRetryNote(outcome.attempts)}`, true, actionStart);
          continue;
        }
        throw new Error(`desktop 适配器不支持动作：${action.kind}`);
      } catch (error) {
        const message = truncate((error as Error).message ?? String(error), 1000);
        recordAction(index + 1, `${action.kind}`, false, actionStart, message);
        sceneError = `动作 ${index + 1}（${action.kind}）失败：${message}`;
        break;
      }
    }
  }

  let logs: DesktopLogInfo[] = [];
  let desktopInfo: SceneResult['desktop'];
  if (!sceneError && snapshot) {
    try {
      const finalName = desktopScreenshotName('final', screenshotCounts);
      const finalAbs = path.join(sceneDir, `${finalName}.png`);
      const final = await desktopScreenshot(
        config,
        helper,
        path.join(sceneDir, 'desktop-final.json'),
        finalAbs,
      );
      snapshot = final.snapshot;
      lastScreenshotAbs = finalAbs;
      desktopAttempts.push(...final.attempts);
      screenshots.push(relativeTo(runDir, finalAbs));
      logs = await readDesktopLogs(config);
      const artifactAbs = path.join(sceneDir, 'desktop.json');
      await writeJson(artifactAbs, {
        schema_version: 'eyeguard.desktop/2',
        scene: scene.name,
        captured_at: nowIso(),
        window: snapshot.window,
        process: snapshot.process,
        controls: snapshot.controls,
        logs,
        attempts: desktopAttempts,
      });
      desktopInfo = { ...desktopCapture(snapshot, logs, relativeTo(runDir, artifactAbs)), attempts: desktopAttempts };
    } catch (error) {
      sceneError = `桌面窗口终态采集失败：${truncate((error as Error).message, 1000)}`;
    }
  }

  if (recorder) {
    try {
      recording = await recorder.stop();
    } catch (error) {
      recording = {
        status: 'error',
        keyframes: [],
        reason: `桌面录屏结束失败：${truncate((error as Error).message, 400)}`,
      };
    }
  }
  if (config.record.video && !recording) {
    recording = { status: 'error', keyframes: [], reason: '桌面场景未进入录屏阶段' };
  }

  const checkMap = new Map<string, CheckResult>();
  if (sceneError) {
    for (const check of compiled) {
      checkMap.set(check.id, {
        id: check.id,
        source: check.source,
        type: check.type,
        kind: check.kind,
        description: check.description,
        status: check.type === 'uncompiled' ? 'uncompiled' : 'not_run',
        detail: check.type === 'uncompiled'
          ? (check.reason ?? '无法编译')
          : '场景执行失败，检查项未执行',
        expr: check.expr,
      });
    }
  } else if (snapshot) {
    const context = buildDesktopContext(config, snapshot, logs, actions);
    for (const check of compiled) {
      if (check.type === 'vision') continue;
      checkMap.set(check.id, evaluateDesktopCheck(check, context));
    }
  }

  let currentAbs: string | null = lastScreenshotAbs;
  if (currentAbs && currentAbs !== path.join(sceneDir, 'current.png')) {
    const copyPath = path.join(sceneDir, 'current.png');
    await copyFile(currentAbs, copyPath);
    currentAbs = copyPath;
  }

  let viewport: [number, number] | undefined;
  if (currentAbs) {
    try {
      viewport = await pngSize(currentAbs);
    } catch {
      viewport = undefined;
    }
  }
  if (!viewport && snapshot && snapshot.window.bounds.width > 0 && snapshot.window.bounds.height > 0) {
    viewport = [snapshot.window.bounds.width, snapshot.window.bounds.height];
  }
  const { baseline, diff } = await evaluateBaselineAndDiff(
    config,
    scene.name,
    sceneDir,
    runDir,
    currentAbs,
    runId,
    viewport,
    sceneError !== undefined,
  );

  const visionChecks = compiled.filter((check) => check.type === 'vision');
  let sceneVision: SceneVisionResult | undefined;
  if (!sceneError && visionChecks.length > 0) {
    try {
      const outcome = await judgeSceneVision({
        config,
        sceneName: scene.name,
        checks: visionChecks,
        currentAbs,
        diff,
        sceneDir,
      });
      sceneVision = outcome.vision;
      for (const result of outcome.results) checkMap.set(result.id, result);
    } catch (error) {
      const detail = `视觉检查内部错误：${truncate((error as Error).message, 400)}`;
      sceneVision = { status: 'all_failed', reason: detail, outputs: [], votes: [] };
      for (const check of visionChecks) {
        checkMap.set(check.id, {
          id: check.id,
          source: check.source,
          type: check.type,
          kind: check.kind,
          description: check.description,
          status: 'unknown',
          detail,
          evaluated: false,
        });
      }
    }
  }

  const checks = compiled
    .map((check) => checkMap.get(check.id))
    .filter((check): check is CheckResult => check !== undefined);

  let critic: CriticResult | undefined;
  if (config.critic.enabled) {
    try {
      critic = await judgeSceneCritic({
        config,
        sceneName: scene.name,
        currentAbs,
        ruleIssues: [],
        sceneDir,
        runDir,
      });
    } catch (error) {
      critic = {
        enabled: true,
        status: 'error',
        reason: `界面评审内部错误：${truncate((error as Error).message, 400)}`,
        providers: config.critic.providers,
        outputs: [],
        ruleIssues: [],
        issues: [],
        conflict: false,
        summary: '界面评审内部错误',
        tokens: 0,
      };
    }
  }

  const verdict = evaluateSceneVerdict({
    checks,
    capture: emptyCapture(),
    diff,
    baseline,
    error: sceneError,
    gate: config.gate,
    consoleErrorsEnabled: false,
    networkFailuresEnabled: false,
    vision: sceneVision,
    critic,
    recording,
  });

  return {
    name: scene.name,
    verdict: verdict.verdict,
    reasons: verdict.reasons,
    startedAt,
    durationMs: Date.now() - start,
    actions,
    checks,
    capture: emptyCapture(),
    diff,
    baseline,
    screenshots,
    currentImage: currentAbs ? relativeTo(runDir, currentAbs) : undefined,
    error: sceneError,
    recording,
    desktop: desktopInfo,
    vision: sceneVision,
    critic,
  };
}

