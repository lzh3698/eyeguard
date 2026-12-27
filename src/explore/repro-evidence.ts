import path from 'node:path';
import type { ExploreBug } from '../types.js';
import { getDeps } from '../deps/index.js';
import { ensureDir, nowIso, relativeTo, truncate, writeJson } from '../util.js';
import type {
  BugEvidencePaths,
  BugStability,
  ReplayAttempt,
  ReplayRunSummary,
} from './repro-types.js';

export interface WriteBugEvidenceInput {
  runDir: string;
  runId: string;
  bugId: string;
  fingerprint: string;
  findingId: string;
  verification: string;
  stability: BugStability;
  attempts: number;
  attemptsLog: ReplayAttempt[];
  video?: string;
}

export async function writeBugEvidence(
  input: WriteBugEvidenceInput,
): Promise<{ evidence: BugEvidencePaths; replayRuns: ReplayRunSummary[] }> {
  const dirAbs = path.join(input.runDir, 'bugs', input.bugId);
  const shotsAbs = path.join(dirAbs, 'screenshots');
  await ensureDir(shotsAbs);
  const screenshotsByRun = new Map<number, string>();
  const screenshots: string[] = [];
  for (const attempt of input.attemptsLog) {
    if (!attempt.screenshot || attempt.phase === 'minimize') continue;
    const shotAbs = path.join(shotsAbs, `replay-${attempt.run}.png`);
    await getDeps().fs.writeFile(shotAbs, attempt.screenshot);
    const rel = relativeTo(input.runDir, shotAbs);
    screenshotsByRun.set(attempt.run, rel);
    screenshots.push(rel);
  }
  const replayRuns: ReplayRunSummary[] = input.attemptsLog
    .filter((attempt) => attempt.phase === 'initial' || attempt.phase === 'confirm')
    .map((attempt) => ({
      run: attempt.run,
      phase: attempt.phase === 'initial' ? 'initial' : 'confirm',
      result: attempt.result,
      steps: attempt.actions.length,
      durationMs: attempt.durationMs,
      ...(attempt.url ? { url: attempt.url } : {}),
      ...(screenshotsByRun.has(attempt.run) ? { screenshot: screenshotsByRun.get(attempt.run)! } : {}),
    }));
  const traceAbs = path.join(dirAbs, 'trace.json');
  const consoleAbs = path.join(dirAbs, 'console.json');
  const networkAbs = path.join(dirAbs, 'network.json');
  const runLogAbs = path.join(dirAbs, 'run.log');
  await writeJson(traceAbs, {
    schema_version: 'eyeguard.bug-trace/1',
    bug_id: input.bugId,
    run_id: input.runId,
    fingerprint: input.fingerprint,
    finding_id: input.findingId,
    verification: input.verification,
    stability: input.stability,
    attempts: input.attempts,
    replay_runs: replayRuns,
    attempts_log: input.attemptsLog.map((attempt) => ({
      run: attempt.run,
      phase: attempt.phase,
      mode: attempt.mode,
      actions: attempt.actions,
      result: attempt.result,
      duration_ms: attempt.durationMs,
      steps_executed: attempt.stepsExecuted,
      url: attempt.url ?? null,
      error: attempt.error ?? null,
      screenshot: screenshotsByRun.get(attempt.run) ?? null,
      console_errors: attempt.consoleErrors,
      page_errors: attempt.pageErrors,
      network_failures: attempt.networkFailures,
      dialogs: attempt.dialogs,
      requests: attempt.requests,
      warnings: attempt.warnings,
    })),
  });
  await writeJson(consoleAbs, {
    schema_version: 'eyeguard.bug-console/1',
    bug_id: input.bugId,
    attempts: input.attemptsLog.map((attempt) => ({
      run: attempt.run,
      phase: attempt.phase,
      result: attempt.result,
      console_errors: attempt.consoleErrors,
      page_errors: attempt.pageErrors,
      warnings: attempt.warnings,
    })),
  });
  await writeJson(networkAbs, {
    schema_version: 'eyeguard.bug-network/1',
    bug_id: input.bugId,
    attempts: input.attemptsLog.map((attempt) => ({
      run: attempt.run,
      phase: attempt.phase,
      result: attempt.result,
      requests: attempt.requests,
      network_failures: attempt.networkFailures,
      dialogs: attempt.dialogs,
    })),
  });
  const logLines = [
    `[bug ${input.bugId}] run=${input.runId} verification=${input.verification} stability=${input.stability} attempts=${input.attempts}`,
    ...input.attemptsLog.map((attempt) => {
      const parts = [
        `[attempt ${attempt.run}]`,
        `phase=${attempt.phase}`,
        `mode=${attempt.mode}`,
        `result=${attempt.result}`,
        `durationMs=${attempt.durationMs}`,
        `steps=${attempt.actions.length}`,
        `consoleErrors=${attempt.consoleErrors.length}`,
        `pageErrors=${attempt.pageErrors.length}`,
        `networkFailures=${attempt.networkFailures.length}`,
        `requests=${attempt.requests.length}`,
        `actions=${attempt.actions.join(' -> ') || '-'}`,
      ];
      if (attempt.error) parts.push(`error=${truncate(attempt.error, 300)}`);
      if (screenshotsByRun.has(attempt.run)) parts.push(`screenshot=${screenshotsByRun.get(attempt.run)}`);
      return parts.join(' ');
    }),
  ];
  await getDeps().fs.writeFile(runLogAbs, `${logLines.join('\n')}\n`, 'utf8');
  const evidence: BugEvidencePaths = {
    dir: relativeTo(input.runDir, dirAbs),
    trace: relativeTo(input.runDir, traceAbs),
    console: relativeTo(input.runDir, consoleAbs),
    network: relativeTo(input.runDir, networkAbs),
    runLog: relativeTo(input.runDir, runLogAbs),
    screenshots,
    ...(input.video ? { video: input.video } : {}),
  };
  return { evidence, replayRuns };
}

export async function writeBugArtifact(input: {
  runDir: string;
  runId: string;
  bug: ExploreBug;
  findingId: string;
}): Promise<void> {
  const { bug } = input;
  const bugDir = path.join(input.runDir, 'bugs');
  await getDeps().fs.mkdir(bugDir, { recursive: true });
  await writeJson(path.join(bugDir, `${bug.id}.json`), {
    schema_version: 'eyeguard.bug/2',
    id: bug.id,
    fingerprint: bug.fingerprint,
    title: bug.title,
    severity: bug.severity,
    source: bug.source,
    type: bug.type,
    description: bug.description,
    state: bug.stateLabel,
    reproducible: bug.reproducible,
    verification: bug.verification,
    stability: bug.stability ?? 'unverified',
    attempts: bug.attempts,
    replay_runs: bug.replayResults ?? [],
    original_steps: bug.originalSteps,
    minimized_steps: bug.minimizedSteps ?? [],
    evidence: {
      run_id: input.runId,
      screenshot: bug.screenshot ?? null,
      finding_id: input.findingId,
      video_time_ms: bug.videoTimeMs ?? null,
      video_clip: bug.videoClip ?? null,
      trace: bug.evidence?.trace ?? null,
      console: bug.evidence?.console ?? null,
      network: bug.evidence?.network ?? null,
      run_log: bug.evidence?.runLog ?? null,
      replay_screenshots: bug.evidence?.screenshots ?? [],
      video: bug.evidence?.video ?? null,
    },
    created_at: bug.createdAt || nowIso(),
  });
}
