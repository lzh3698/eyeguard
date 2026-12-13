import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { readdir, realpath } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { loadConfig } from '../config/load.js';
import { runProject } from '../run.js';
import { runSecurityReview } from '../security/runner.js';
import { parseBudgetDuration } from '../explore/budget.js';
import { chaosSafetyError } from '../explore/safety.js';
import { approveSceneBaseline } from '../baseline/approve.js';
import { approvePerfBaseline } from '../baseline/perf.js';
import { readRunResult } from '../baseline/run-store.js';
import {
  analyzeBaselineImpact,
  auditBaselines,
  type BaselineImpact,
} from '../baseline/governance.js';
import { adapterDeclaration, listAdapters } from '../adapters/registry.js';
import {
  ENGINE_BRIDGE_CONTRACT,
  ENGINE_BRIDGE_MARKER,
  getEngineAdapter,
  listEngineAdapters,
} from '../probe/engines.js';
import { bugHistoryPath, readBugHistory } from '../history/bugs.js';
import { buildTrend } from '../trend/trend.js';
import { recordTriage, triagePath } from '../report/triage.js';
import {
  loadStrategyProfiles,
  prepareStrategy,
  readStrategyProfile,
  strategyProfilePath,
} from '../strategy/strategy.js';
import type { Config, ExplorerBudgetConfig, RunResult, SecurityRunResult } from '../types.js';
import { createRunDirectory, fileExists, resolveProjectPath, truncate } from '../util.js';
import { VERSION } from '../version.js';

function toolText(payload: unknown): { content: Array<{ type: 'text'; text: string }> } {
  return { content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }] };
}

function toolError(error: unknown): { content: Array<{ type: 'text'; text: string }>; isError: true } {
  return {
    content: [{ type: 'text', text: `错误：${(error as Error).message}` }],
    isError: true,
  };
}

function baselineImpactPayload(impact: BaselineImpact): Record<string, unknown> {
  return {
    scene: impact.scene,
    run_id: impact.runId,
    checked_at: impact.checkedAt,
    action: impact.action,
    candidate: {
      image: impact.candidate.image,
      sha256: impact.candidate.sha256,
      viewport: impact.candidate.viewport,
    },
    previous: {
      exists: impact.previous.exists,
      image: impact.previous.image ?? null,
      meta_path: impact.previous.metaPath ?? null,
      approved_at: impact.previous.approvedAt ?? null,
      approved_by: impact.previous.approvedBy ?? null,
      run_id: impact.previous.runId ?? null,
      viewport: impact.previous.viewport ?? null,
      integrity: impact.previous.integrity,
      history_versions: impact.previous.historyVersions,
      approvals: impact.previous.approvals,
    },
    diff: {
      status: impact.diff.status,
      threshold: impact.diff.threshold,
      ratio: impact.diff.ratio ?? null,
      diff_pixels: impact.diff.diffPixels ?? null,
      total_pixels: impact.diff.totalPixels ?? null,
      diff_image: impact.diff.diffImage ?? null,
      message: impact.diff.message ?? null,
    },
    drift: {
      status: impact.drift.status,
      consecutive: impact.drift.consecutive,
      alert_runs: impact.drift.alertRuns,
      threshold: impact.drift.threshold,
      ratios: impact.drift.ratios,
    },
    scope: impact.scope,
    future_runs: impact.futureRuns,
    verdict_impact: impact.verdictImpact,
    warnings: impact.warnings,
    blocking: impact.blocking,
    artifact: impact.artifact,
  };
}

function summarizeRun(result: RunResult, runDir: string): Record<string, unknown> {
  const issues = result.scenes.flatMap((scene) => scene.checks
    .filter((check) => check.status === 'fail')
    .map((check) => ({
      scene: scene.name,
      check_id: check.id,
      type: check.type,
      description: check.description,
      detail: truncate(check.detail ?? '', 300),
      severity: check.severity ?? null,
    })))
    .slice(0, 10);

  const evidence = result.scenes.map((scene) => ({
    scene: scene.name,
    joint_scenario: scene.jointScenario ?? null,
    joint_channel: scene.jointChannel ?? null,
    joint_channel_type: scene.jointChannelType ?? null,
    verdict: scene.verdict,
    current: scene.currentImage ? path.join(runDir, scene.currentImage) : null,
    baseline: scene.diff.baselineImage ? path.join(runDir, scene.diff.baselineImage) : null,
    baseline_status: scene.baseline.status,
    baseline_drift: scene.baseline.drift
      ? {
          status: scene.baseline.drift.status,
          consecutive: scene.baseline.drift.consecutive,
          alert_runs: scene.baseline.drift.alertRuns,
          ratios: scene.baseline.drift.ratios,
        }
      : null,
    diff: scene.diff.diffImage ? path.join(runDir, scene.diff.diffImage) : null,
    requests: (scene.requests ?? []).map((request) => ({
      name: request.name,
      method: request.method,
      url: request.url,
      status: request.status ?? null,
      ok: request.ok,
      latency_ms: request.latencyMs,
      artifact: path.join(runDir, request.artifact),
    })),
    executions: (scene.executions ?? []).map((exec) => ({
      name: exec.name,
      command: exec.command,
      exit_code: exec.exitCode,
      duration_ms: exec.durationMs,
      changed_files: exec.changedFiles,
      artifact: path.join(runDir, exec.artifact),
    })),
    perf_loads: (scene.perfLoads ?? []).map((load) => ({
      name: load.name,
      requests: load.total,
      failures: load.failure,
      error_rate: load.errorRate,
      rps: load.rps,
      p95_ms: load.p95Ms,
      p99_ms: load.p99Ms,
      artifact: path.join(runDir, load.artifact),
      baseline: load.baseline
        ? {
            status: load.baseline.status,
            tolerance_pct: load.baseline.tolerancePct,
            min_delta_ms: load.baseline.minDeltaMs,
            current: load.baseline.current,
            approved: load.baseline.baseline ?? null,
            approved_at: load.baseline.approvedAt ?? null,
            approved_by: load.baseline.approvedBy ?? null,
            approved_run: load.baseline.runId ?? null,
            baseline_isolated: load.baseline.baselineIsolated ?? null,
            current_isolated: load.baseline.currentIsolated,
            regressions: load.baseline.regressions,
            artifact: load.baseline.artifact ?? null,
          }
        : null,
    })),
  }));

  const cost = result.cost ?? { sources: [], exceeded: false, unpricedCalls: 0 };

  return {
    run_id: result.runId,
    project: result.project,
    type: result.type,
    adapter: {
      id: result.adapter.id,
      name: result.adapter.name,
      maturity: result.adapter.maturity,
      reliability: result.adapter.reliability,
      reliability_notes: result.adapter.reliability_notes,
      human_in_loop: result.adapter.human_in_loop,
    },
    verdict: result.verdict,
    verdict_label: result.verdictLabel,
    summary: {
      scenes: {
        total: result.summary.sceneCount,
        passed: result.summary.passed,
        needs_review: result.summary.needsReview,
        blocked: result.summary.blocked,
      },
      deterministic_failures: result.summary.deterministicFailures,
      protocol_checks: result.summary.protocolChecks,
      protocol_failures: result.summary.protocolFailures,
      metric_checks: result.summary.metricChecks,
      metric_failures: result.summary.metricFailures,
      api_requests: result.summary.apiRequests,
      api_request_failures: result.summary.apiRequestFailures,
      cli_execs: result.summary.cliExecs,
      cli_failures: result.summary.cliFailures,
      vision_failures: result.summary.visionFailures,
      visual_conflicts: result.summary.visualConflicts,
      unknown: result.summary.unknown,
      uncompiled: result.summary.uncompiled,
      perf_baseline_missing: result.summary.perfBaselineMissing,
      perf_baseline_regressions: result.summary.perfBaselineRegressions,
    },
    review: {
      units: result.review.unitCount,
      needs_review: result.review.needsReview,
      blocked: result.review.blocked,
      review_rate: result.review.reviewRate,
      top: result.review.clusters.slice(0, 5).map((cluster) => ({
        code: cluster.code,
        label: cluster.label,
        units: cluster.units.length,
        hits: cluster.hits,
        deterministicizable: cluster.deterministicizable,
        suggestion: cluster.suggestion ?? null,
      })),
      unmatched: result.review.unmatchedHits,
      artifact: path.join(runDir, 'review.json'),
    },
    cost: {
      total_usd: cost.totalUsd ?? null,
      limit_usd: cost.limitUsd ?? null,
      exceeded: cost.exceeded,
      unpriced_calls: cost.unpricedCalls ?? 0,
      sources: cost.sources.map((source) => ({
        kind: source.kind,
        label: source.label,
        cost_usd: source.costUsd ?? null,
        tokens: source.tokens ?? null,
        calls: source.calls ?? null,
        cached_calls: source.cachedCalls ?? null,
      })),
    },
    reasons: result.reasons.slice(0, 8).map((reason) => truncate(reason, 400)),
    top_issues: issues,
    coverage: {
      passed: result.coverage.passed,
      missing_scenes: result.coverage.missingScenes,
      missing_check_types: result.coverage.missingCheckTypes,
      missing_states: result.coverage.missingStates,
    },
    risk: {
      passed: result.risk.passed,
      reasons: result.risk.reasons,
    },
    security: result.security ? summarizeSecurity(result.security, runDir) : null,
    consensus: result.consensus
      ? {
          groups: result.consensus.groups.length,
          passed: result.consensus.passed,
          failed: result.consensus.failed,
          conflicts: result.consensus.conflicts,
          incomplete: result.consensus.incomplete,
          verdict_impact: result.consensus.verdictImpact,
          details: result.consensus.groups.map((group) => ({
            id: group.id,
            description: group.description ?? null,
            status: group.status,
            verdict_impact: group.verdictImpact,
            detectors: group.detectors.map((detector) => ({
              kind: detector.kind,
              scene: detector.scene ?? null,
              ref: detector.ref,
              status: detector.status,
            })),
          })),
          artifact: path.join(runDir, 'consensus.json'),
        }
      : null,
    spec: result.spec
      ? {
          status: result.spec.status,
          rules_hash: result.spec.rulesHash ?? null,
          approved_hash: result.spec.approvedHash ?? null,
          changed_sections: result.spec.changedSections,
          approved_by: result.spec.approvedBy ?? null,
          approved_at: result.spec.approvedAt ?? null,
          expires_at: result.spec.expiresAt ?? null,
          reason: result.spec.reason ?? null,
          artifact: path.join(runDir, 'spec.json'),
        }
      : null,
    review_exceptions: result.reviewExceptions
      ? {
          status: result.reviewExceptions.status,
          auto_close: result.reviewExceptions.autoClose,
          applied: result.reviewExceptions.applied,
          ignored: result.reviewExceptions.ignored,
          reason: result.reviewExceptions.reason ?? null,
          file: result.reviewExceptions.file ?? null,
          artifact: path.join(runDir, 'exceptions.json'),
        }
      : null,
    joint: result.joint
      ? {
          scenarios: result.joint.scenarios.length,
          channels: result.summary.jointChannels ?? 0,
          checks: result.summary.jointChecks ?? 0,
          failures: result.summary.jointFailures ?? 0,
          extracted: result.joint.extracted,
          extraction_failures: result.joint.extractionFailures,
          details: result.joint.scenarios.map((scenario) => ({
            name: scenario.name,
            verdict: scenario.verdict,
            reasons: scenario.reasons.slice(0, 8).map((reason) => truncate(reason, 300)),
            variables: scenario.variables,
            channels: scenario.channels.map((channel) => ({
              name: channel.name,
              type: channel.type,
              verdict: channel.verdict,
              scenes: channel.sceneNames,
              extracts: channel.extracts.map((extract) => ({
                name: extract.name,
                status: extract.status,
                sensitive: extract.sensitive,
                value: extract.value ?? null,
                error: extract.error ?? null,
              })),
            })),
            checks: scenario.checks.map((check) => ({
              id: check.id,
              type: check.type,
              status: check.status,
              description: check.description,
              detail: truncate(check.detail ?? '', 300),
            })),
          })),
          artifact: result.artifacts.jointJson ? path.join(runDir, result.artifacts.jointJson) : null,
        }
      : null,
    vision: {
      enabled: result.vision.enabled,
      checks: result.summary.visionChecks,
      conflicts: result.vision.conflicts,
      cached_calls: result.vision.cachedCalls,
      cost_usd: result.vision.costUsd ?? null,
    },
    critic: {
      enabled: result.scenes.some((scene) => scene.critic?.enabled) || false,
      scenes: result.summary.criticScenes,
      issues: result.summary.criticIssues,
      high_issues: result.summary.criticHighIssues,
      conflicts: result.summary.criticConflicts,
      top_issues: result.scenes.flatMap((scene) => (scene.critic?.issues ?? []).map((issue) => ({
        scene: scene.name,
        source: issue.source,
        type: issue.type,
        severity: issue.severity,
        description: truncate(issue.description, 300),
      }))).slice(0, 10),
      scenes_detail: result.scenes
        .filter((scene) => scene.critic !== undefined)
        .map((scene) => ({
          scene: scene.name,
          status: scene.critic!.status,
          layout_score: scene.critic!.layoutScore ?? null,
          aesthetic_score: scene.critic!.aestheticScore ?? null,
          rule_score: scene.critic!.ruleScore ?? null,
          score_gap: scene.critic!.scoreGap ?? null,
          conflict: scene.critic!.conflict,
        })),
      tokens: result.scenes.reduce((sum, scene) => sum + (scene.critic?.tokens ?? 0), 0),
      cost_usd: result.scenes
        .map((scene) => scene.critic?.costUsd)
        .filter((value): value is number => typeof value === 'number')
        .reduce((sum, value) => sum + value, 0),
    },
    recording: {
      scenes_recorded: result.summary.recordedScenes,
      keyframes: result.summary.keyframes,
      errors: result.scenes.filter((scene) => scene.recording?.status === 'error').length
        + (result.explore?.recording?.status === 'error' ? 1 : 0),
      scene_videos: result.scenes
        .filter((scene) => scene.recording?.status === 'recorded' && scene.recording.video)
        .map((scene) => ({
          scene: scene.name,
          video: path.join(runDir, scene.recording!.video!),
          keyframes: scene.recording!.keyframes.map((item) => path.join(runDir, item)),
        })),
      explore_video: result.explore?.recording?.status === 'recorded' && result.explore.recording.video
        ? path.join(runDir, result.explore.recording.video)
        : null,
      video_evidence: result.scenes
        .filter((scene) => (
          (scene.videoEvidence?.clips.length ?? 0) > 0 || scene.videoEvidence?.contactSheet
        ))
        .map((scene) => ({
          scene: scene.name,
          source: scene.videoEvidence!.source
            ? path.join(runDir, scene.videoEvidence!.source)
            : null,
          clips: scene.videoEvidence!.clips.map((clip) => ({
            id: clip.id,
            video: path.join(runDir, clip.video),
            start_ms: clip.startMs,
            duration_ms: clip.durationMs,
            source: clip.source,
            timeline_run: clip.timelineRun,
            frame_index: clip.frameIndex,
            anomalies: clip.anomalies,
          })),
          contact_sheet: scene.videoEvidence!.contactSheet
            ? path.join(runDir, scene.videoEvidence!.contactSheet)
            : null,
          artifact: scene.videoEvidence!.artifact
            ? path.join(runDir, scene.videoEvidence!.artifact)
            : null,
        })),
    },
    probes: {
      checks: result.summary.probeChecks,
      failures: result.summary.probeFailures,
      scenes: result.summary.probeScenes,
      details: result.scenes.flatMap((scene) => (scene.probes ?? []).map((probe) => ({
        scene: scene.name,
        name: probe.name,
        status: probe.status,
        source: probe.source ?? null,
        keys: probe.keys ?? [],
        preview: probe.preview ?? null,
        error: probe.error ?? null,
        artifact: probe.artifact ? path.join(runDir, probe.artifact) : null,
      }))),
    },
    traversals: {
      steps: result.summary.traversalSteps,
      findings: result.summary.traversalFindings,
      coverage: result.summary.traversalCoverage ?? null,
      details: result.scenes.flatMap((scene) => (scene.traversals ?? []).map((traversal) => ({
        scene: scene.name,
        dimension: traversal.dimension,
        mode: traversal.mode,
        path: traversal.pathName ?? null,
        status: traversal.status,
        steps: traversal.steps.length,
        visited: traversal.visited,
        coverage: traversal.coverage,
        navmesh: traversal.navmesh ?? null,
        vlm: traversal.vlm
          ? {
            goal: traversal.vlm.goal,
            provider: traversal.vlm.provider,
            model: traversal.vlm.model,
            stop_reason: traversal.vlm.stopReason,
            decisions: traversal.vlm.decisions.map((decision) => ({
              index: decision.index,
              thought: truncate(decision.thought, 200),
              target: decision.target ?? null,
              from: decision.from,
              route: decision.route,
              hops: decision.hops,
              ok: decision.ok,
              done: decision.done,
              error: decision.error ?? null,
              screenshot: decision.screenshot ? path.join(runDir, decision.screenshot) : null,
            })),
            calls: traversal.vlm.calls,
            errors: traversal.vlm.errors,
            tokens: traversal.vlm.inputTokens + traversal.vlm.outputTokens,
            cost_usd: traversal.vlm.costUsd ?? null,
          }
          : null,
        summary: traversal.summary,
        artifact: traversal.artifact ? path.join(runDir, traversal.artifact) : null,
        findings: traversal.findings.map((finding) => ({
          kind: finding.kind,
          severity: finding.severity,
          description: truncate(finding.description, 300),
          step: finding.stepIndex ?? null,
          tile: finding.tile ?? null,
          node: finding.node ?? null,
          position: finding.position ?? null,
          screenshot: finding.screenshot ? path.join(runDir, finding.screenshot) : null,
        })),
      }))),
    },
    temporal: {
      scenes_checked: result.scenes.filter((scene) => scene.temporal !== undefined).length,
      anomalies: result.summary.temporalAnomalies,
      high_anomalies: result.summary.temporalHighAnomalies,
      details: result.scenes
        .filter((scene) => scene.temporal !== undefined)
        .map((scene) => ({
          scene: scene.name,
          status: scene.temporal!.status,
          frames: scene.temporal!.frames,
          summary: scene.temporal!.summary,
          anomalies: scene.temporal!.anomalies.slice(0, 12).map((anomaly) => ({
            kind: anomaly.kind,
            severity: anomaly.severity,
            description: truncate(anomaly.description, 300),
            frame: anomaly.frameIndex,
          })),
          artifact: scene.temporal!.artifact ? path.join(runDir, scene.temporal!.artifact) : null,
        })),
    },
    explore: result.explore
      ? {
          status: result.explore.status,
          verdict: result.explore.verdict,
          goal: result.explore.goal,
          reason: result.explore.reason ?? null,
          steps: result.explore.usage.steps,
          states: result.explore.states.length,
          edges: result.explore.edges.length,
          findings: result.explore.findings.length,
          bugs: result.explore.bugs.length,
          reproducible_bugs: result.explore.bugs.filter((bug) => bug.reproducible).length,
          planner_calls: result.explore.plannerCalls,
          planner_errors: result.explore.plannerErrors,
          planner_tokens: result.explore.plannerTokens,
          planner_cost_usd: result.explore.plannerCostUsd ?? null,
          top_findings: result.explore.findings.slice(0, 10).map((finding) => ({
            id: finding.id,
            source: finding.source,
            type: finding.type,
            severity: finding.severity,
            description: truncate(finding.description, 300),
            state: finding.stateId ?? null,
            step: finding.stepIndex ?? null,
          })),
          bugs_detail: result.explore.bugs.map((bug) => ({
            id: bug.id,
            title: bug.title,
            severity: bug.severity,
            source: bug.source,
            reproducible: bug.reproducible,
            verification: bug.verification,
            attempts: bug.attempts,
            fingerprint: bug.fingerprint,
            history_status: bug.historyStatus ?? null,
            history_first_seen_run: bug.historyFirstSeenRun ?? null,
            history_occurrences: bug.historyOccurrences ?? null,
            original_steps: bug.originalSteps,
            minimized_steps: bug.minimizedSteps,
            artifact: path.join(runDir, bug.artifact),
            screenshot: bug.screenshot ? path.join(runDir, bug.screenshot) : null,
            video_clip: bug.videoClip ? path.join(runDir, bug.videoClip) : null,
            video_time_ms: bug.videoTimeMs ?? null,
          })),
          chaos: result.explore.chaos
            ? {
                enabled: result.explore.chaos.enabled,
                status: result.explore.chaos.status,
                reason: result.explore.chaos.reason ?? null,
                composer: result.explore.chaos.composer,
                strategies: result.explore.chaos.strategies,
                experiments: result.explore.chaos.experiments.length,
                findings: result.explore.chaos.findings,
                hypotheses: result.explore.chaos.hypotheses,
                hypothesis_errors: result.explore.chaos.hypothesisErrors,
                tokens: result.explore.chaos.tokens,
                cost_usd: result.explore.chaos.costUsd ?? null,
                usage: result.explore.chaos.usage,
                budget: result.explore.chaos.budget,
                top_experiments: result.explore.chaos.experiments.slice(0, 10).map((experiment) => ({
                  id: experiment.id,
                  strategy: experiment.strategy,
                  title: experiment.title,
                  actions: experiment.actions,
                  finding_count: experiment.findingCount,
                  screenshot: experiment.screenshot ? path.join(runDir, experiment.screenshot) : null,
                })),
              }
            : null,
          reasons: result.explore.reasons.slice(0, 8).map((reason) => truncate(reason, 300)),
          artifacts: {
            explore_dir: path.join(runDir, 'explore'),
            state_graph: path.join(runDir, 'explore', 'state-graph.json'),
            action_traces: path.join(runDir, 'explore', 'action-traces.json'),
            findings: path.join(runDir, 'explore', 'findings.json'),
            bugs_dir: path.join(runDir, 'bugs'),
            ...(result.explore.chaos
              ? { chaos_traces: path.join(runDir, 'explore', 'chaos-traces.json') }
              : {}),
          },
        }
      : null,
    bug_history: result.bugHistory
      ? {
          status: result.bugHistory.status,
          reason: result.bugHistory.reason ?? null,
          warning: result.bugHistory.warning ?? null,
          path: result.bugHistory.path,
          tracked: result.bugHistory.tracked,
          open: result.bugHistory.open,
          new_bugs: result.bugHistory.newBugs,
          recurring_bugs: result.bugHistory.recurringBugs,
          not_seen_bugs: result.bugHistory.notSeenBugs,
          run_bugs: result.bugHistory.runBugs,
          not_seen: result.bugHistory.notSeen.map((item) => ({
            fingerprint: item.fingerprint,
            title: item.title,
            severity: item.severity,
            last_seen_run: item.lastSeenRun,
            missed_runs: item.missedRuns,
          })),
        }
      : null,
    causal: result.causal
      ? {
          enabled: result.causal.enabled,
          status: result.causal.status,
          reason: result.causal.reason ?? null,
          provider: result.causal.provider ?? null,
          evidence: result.causal.evidence.length,
          seams: result.causal.seams.map((seam) => ({
            seam: seam.seam,
            label: seam.label,
            systems: seam.systems,
            observations: seam.observations,
            hypotheses: seam.hypotheses,
          })),
          hypotheses: result.causal.hypotheses.map((item) => ({
            id: item.id,
            title: item.title,
            seam: item.seam,
            status: item.status,
            confidence: item.confidence,
            severity: item.severity,
            systems: item.systems,
            evidence: item.evidence,
            bad_evidence: item.badEvidence,
            cause: truncate(item.cause, 500),
            prediction: item.prediction ?? null,
          })),
          rejected: result.causal.rejected.map((item) => ({
            title: item.title,
            seam: item.seam ?? null,
            evidence: item.evidence,
            reason: item.reason,
          })),
          calls: result.causal.calls,
          errors: result.causal.errors,
          tokens: result.causal.totalTokens,
          cost_usd: result.causal.costUsd ?? null,
          verdict_impact: result.causal.verdictImpact,
        }
      : null,
    adapter_diff: result.adapterDiff
      ? {
          schema: result.adapterDiff.schema,
          reference: {
            status: result.adapterDiff.reference.status,
            run_id: result.adapterDiff.reference.runId ?? null,
            created_at: result.adapterDiff.reference.createdAt ?? null,
          },
          verdict_impact: result.adapterDiff.verdictImpact,
          truncated: result.adapterDiff.items.length > 100,
          summary: {
            total: result.adapterDiff.summary.total,
            same: result.adapterDiff.summary.same,
            changed: result.adapterDiff.summary.changed,
            added: result.adapterDiff.summary.added,
            removed: result.adapterDiff.summary.removed,
            no_reference: result.adapterDiff.summary.noReference,
            errors: result.adapterDiff.summary.errors,
            by_kind: result.adapterDiff.summary.byKind,
          },
          items: result.adapterDiff.items.slice(0, 100).map((item) => ({
            kind: item.kind,
            scene: item.scene,
            name: item.name,
            status: item.status,
            changes: item.changes.slice(0, 20),
            truncated: item.truncated || item.changes.length > 20,
            error: item.error ?? null,
            after_artifact: item.afterArtifact ?? null,
          })),
        }
      : null,
    artifacts: {
      report_html: path.join(runDir, 'report.html'),
      report_md: path.join(runDir, 'report.md'),
      result_json: path.join(runDir, 'result.json'),
      ...(result.artifacts.causalJson
        ? { causal_json: path.join(runDir, result.artifacts.causalJson) }
        : {}),
      ...(result.artifacts.adapterDiffJson
        ? { adapter_diff_json: path.join(runDir, result.artifacts.adapterDiffJson) }
        : {}),
      ...(result.artifacts.criticJson
        ? { critic_json: path.join(runDir, 'critic.json') }
        : {}),
      ...(result.artifacts.securityJson
        ? {
          security_json: path.join(runDir, result.artifacts.securityJson),
          ...(result.artifacts.securitySarif
            ? { security_sarif: path.join(runDir, result.artifacts.securitySarif) }
            : {}),
          ...(result.artifacts.sbomJson ? { sbom_json: path.join(runDir, result.artifacts.sbomJson) } : {}),
        }
        : {}),
      ...(result.artifacts.videos
        ? { videos: result.artifacts.videos.map((item) => path.join(runDir, item)) }
        : {}),
    },
    evidence,
  };
}

function summarizeSecurity(security: SecurityRunResult, runDir: string): Record<string, unknown> {
  return {
    status: security.status,
    mode: security.mode,
    verdict_impact: security.verdictImpact,
    target: security.target ?? null,
    sandbox: security.sandbox,
    summary: security.summary,
    scanners: security.scanners.map((scanner) => ({
      id: scanner.id,
      status: scanner.status,
      required: scanner.required,
      finding_count: scanner.findingCount,
      duration_ms: scanner.durationMs,
      reason: scanner.reason ?? null,
      tool_version: scanner.toolVersion ?? null,
    })),
    findings: security.findings.slice(0, 30).map((item) => ({
      id: item.id,
      scanner: item.scanner,
      rule_id: item.ruleId,
      title: item.title,
      severity: item.severity,
      confidence: item.confidence,
      status: item.status,
      fingerprint: item.fingerprint,
      file: item.file ?? null,
      line: item.line ?? null,
      url: item.url ?? null,
      method: item.method ?? null,
      cwe: item.cwe,
      cve: item.cve,
      evidence: item.evidence ?? null,
      remediation: item.remediation ?? null,
    })),
    findings_truncated: security.findings.length > 30,
    reasons: security.reasons,
    artifacts: {
      json: path.join(runDir, security.artifacts.json),
      sarif: path.join(runDir, security.artifacts.sarif),
      ...(security.artifacts.sbom ? { sbom: path.join(runDir, security.artifacts.sbom) } : {}),
    },
    limitations: [
      '扫描通过不代表项目没有漏洞，也不能保证覆盖未知漏洞。',
      '内置依赖基线不是实时完整漏洞库；完整供应链审计需要 OSV、Trivy 等外部来源。',
      'SAST 是模式规则，DAST 是有授权边界的有限测试，均不替代人工渗透测试。',
      'SSRF 回调仅表示探针已发送，必须人工核对目标服务日志。',
    ],
  };
}

async function resolveConfig(defaultConfig: Config, project: string | undefined, trustedRoots: string[]): Promise<Config> {
  if (!project || project === defaultConfig.project) return defaultConfig;
  const hasPathHint = /[\\/]/.test(project) || /\.ya?ml$/i.test(project);
  if (hasPathHint && !/\.ya?ml$/i.test(project)) {
    throw new Error('MCP 项目参数必须指向 eyeguard.yaml 或 .yml 配置文件');
  }
  const relativeInput = hasPathHint ? project : path.join(project, 'eyeguard.yaml');
  for (const root of trustedRoots) {
    let configPath: string;
    try {
      configPath = await resolveProjectPath(root, relativeInput, 'MCP 项目配置');
    } catch {
      continue;
    }
    if (await fileExists(configPath)) return loadConfig(configPath);
  }
  throw new Error(
    `找不到可信配置目录内的项目「${project}」：默认只允许 MCP 启动配置所在目录，额外目录须通过 --mcp-config-root 显式授权`,
  );
}

function assertMcpSecurityExecution(config: Config): void {
  const sandbox = config.security.sandbox;
  if (sandbox.mode === 'host' || sandbox.allowHostExecution) {
    throw new Error('MCP 安全审查禁止宿主机执行；请使用 docker/podman 且 allow_host_execution=false');
  }
  if (sandbox.network === 'host') throw new Error('MCP 安全审查禁止 host 网络');
  if (!/^[1-9]\d*(?::[1-9]\d*)?$/.test(sandbox.user)) {
    throw new Error('MCP 安全审查禁止 root 用户；请配置非 root 的数字 UID 或 UID:GID');
  }
  if (!/@sha256:[a-f0-9]{64}$/i.test(sandbox.image)) {
    throw new Error('MCP 安全审查要求 security.sandbox.image 固定 sha256 digest');
  }
  for (const scanner of config.security.externalScanners) {
    if (!scanner.enabled) continue;
    if (scanner.network === 'host') throw new Error(`MCP 安全审查禁止外部扫描器 ${scanner.name} 使用 host 网络`);
    if (!/@sha256:[a-f0-9]{64}$/i.test(scanner.image)) {
      throw new Error(`MCP 安全审查要求外部扫描器 ${scanner.name} 的镜像固定 sha256 digest`);
    }
  }
}

async function canonicalConfigRoots(defaultConfig: Config, additionalRoots: string[]): Promise<string[]> {
  const roots: string[] = [];
  for (const root of [defaultConfig.configDir, ...additionalRoots]) {
    const resolved = await realpath(path.resolve(root));
    if (!roots.includes(resolved)) roots.push(resolved);
  }
  return roots;
}

async function latestRunForScene(config: Config, scene: string): Promise<string> {
  const runsDir = path.resolve(config.configDir, '.eyeguard', 'runs');
  if (!(await fileExists(runsDir))) throw new Error('还没有任何运行记录');
  const entries = await readdir(runsDir, { withFileTypes: true });
  const candidates: Array<{ runId: string; createdAt: string }> = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    try {
      const { result } = await readRunResult(config, entry.name);
      if (result.scenes.some((item) => item.name === scene)) {
        candidates.push({ runId: result.runId, createdAt: result.createdAt });
      }
    } catch {
      // 跳过损坏或不完整的运行目录
    }
  }
  candidates.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const latest = candidates[0];
  if (!latest) throw new Error(`找不到包含场景「${scene}」的运行记录`);
  return latest.runId;
}

export async function startMcpServer(options: { configPath: string; allowedConfigRoots?: string[]; transport?: import('@modelcontextprotocol/sdk/shared/transport.js').Transport }): Promise<void> {
  const defaultConfig = await loadConfig(options.configPath);
  const trustedRoots = await canonicalConfigRoots(defaultConfig, options.allowedConfigRoots ?? []);
  const server = new McpServer({ name: 'eyeguard', version: VERSION });

  let queue: Promise<unknown> = Promise.resolve();
  const serialize = <T>(task: () => Promise<T>): Promise<T> => {
    const next = queue.then(task, task);
    queue = next.then(() => undefined, () => undefined);
    return next;
  };

  server.registerTool(
    'run_check',
    {
      title: '运行预设场景检查',
      description: '运行 EyeGuard 预设场景，返回三态结论、阻断原因、问题摘要、探针与游历计数（2D 网格 / 3D 导航网格）和报告路径。不返回完整日志。frames 动作是低误报粗筛：只抓整屏突变、4x4 分区局部突变、闪白闪黑与纯色帧；精确闪烁/抖动/漂移检测请用 timeline 时序动作。',
      inputSchema: {
        project: z.string().optional().describe('项目名或可信配置目录内的 eyeguard.yaml 路径；省略则使用 MCP 启动时的配置'),
        scene: z.string().optional().describe('只运行指定场景'),
      },
    },
    async ({ project, scene }) => {
      try {
        const config = await resolveConfig(defaultConfig, project, trustedRoots);
        if (config.security.enabled) assertMcpSecurityExecution(config);
        const { result, runDir } = await serialize(() => runProject(config, {
          sceneName: scene,
          onProgress: (message) => console.error(`[eyeguard] ${message}`),
        }));
        return toolText(summarizeRun(result, runDir));
      } catch (error) {
        return toolError(error);
      }
    },
  );

  server.registerTool(
    'run_security_review',
    {
      title: '运行项目安全审查',
      description: '独立执行已启用的安全扫描与有授权 DAST，返回发现、扫描错误、门禁影响及 JSON/SARIF/SBOM 路径。扫描通过不保证没有漏洞，不替代完整渗透测试。',
      inputSchema: {
        project: z.string().optional().describe('项目名或可信配置目录内的 eyeguard.yaml 路径；省略则使用 MCP 启动时的配置'),
        target: z.string().url().optional().describe('DAST 目标；必须满足配置中的授权、主机和同源约束'),
      },
    },
    async ({ project, target }) => {
      try {
        const config = await resolveConfig(defaultConfig, project, trustedRoots);
        if (!config.security.enabled) {
          throw new Error('当前项目未启用安全审查：请在 eyeguard.yaml 中设置 security.enabled: true');
        }
        assertMcpSecurityExecution(config);
        const { dir: runDir } = await createRunDirectory(config.configDir, path.join('.eyeguard', 'security-runs'), `security-${config.project}`);
        const security = await serialize(() => runSecurityReview(config, {
          runDir,
          target,
          onProgress: (message) => console.error(`[eyeguard] ${message}`),
        }));
        return toolText(summarizeSecurity(security, runDir));
      } catch (error) {
        return toolError(error);
      }
    },
  );

  server.registerTool(
    'run_explore',
    {
      title: '运行 AI 自主探索',
      description: '以状态机策略自主探索 Web 页面或桌面应用（桌面暂不支持混沌探索），返回状态图规模、探索发现、可复现 bug 单和证据路径。需要在 eyeguard.yaml 中启用 explorer。',
      inputSchema: {
        project: z.string().optional().describe('项目名或可信配置目录内的 eyeguard.yaml 路径；省略则使用 MCP 启动时的配置'),
        budget: z.string().optional().describe('探索时长预算，如 10m / 90s；省略则用配置值'),
        max_steps: z.number().int().min(1).max(1000).optional().describe('最多探索步数；省略则用配置值'),
        chaos: z.boolean().optional().describe('开启混沌探索；省略则读取 explorer.chaos.enabled；传 false 强制关闭'),
      },
    },
    async ({ project, budget, max_steps, chaos }) => {
      try {
        const config = await resolveConfig(defaultConfig, project, trustedRoots);
        if (config.security.enabled) assertMcpSecurityExecution(config);
        if (!config.explorer.enabled) {
          throw new Error('当前项目未启用自主探索：请在 eyeguard.yaml 中设置 explorer.enabled: true 并配置 provider');
        }
        if (chaos === true) {
          if (config.type === 'desktop') {
            throw new Error('桌面探索暂不支持混沌探索；请将 chaos 设为 false 或省略');
          }
          const safety = chaosSafetyError(config, true);
          if (safety) throw new Error(safety);
        }
        const explorerBudget: Partial<ExplorerBudgetConfig> = {};
        if (budget) explorerBudget.maxMinutes = parseBudgetDuration(budget);
        if (max_steps !== undefined) explorerBudget.maxSteps = max_steps;
        const { result, runDir } = await serialize(() => runProject(config, {
          exploreOnly: true,
          explorerBudget: Object.keys(explorerBudget).length > 0 ? explorerBudget : undefined,
          chaos,
          onProgress: (message) => console.error(`[eyeguard] ${message}`),
        }));
        return toolText(summarizeRun(result, runDir));
      } catch (error) {
        return toolError(error);
      }
    },
  );

  server.registerTool(
    'get_report',
    {
      title: '读取运行报告摘要',
      description: '按 run_id 返回人话摘要、三态结论、阻断原因、覆盖率、风险预算、探针/游历摘要和证据路径。',
      inputSchema: {
        run_id: z.string().describe('运行 ID（eyeguard list 可查看）'),
      },
    },
    async ({ run_id }) => {
      try {
        const { result, runDir } = await readRunResult(defaultConfig, run_id);
        return toolText(summarizeRun(result, runDir));
      } catch (error) {
        return toolError(error);
      }
    },
  );

  server.registerTool(
    'list_bug_history',
    {
      title: '查看 Bug 历史索引',
      description: '读取跨运行 Bug 历史索引，返回当前项目的新增、复发、开放、未再出现条目及首见/最近出现运行与证据链。未再出现不等同于已修复。',
      inputSchema: {
        project: z.string().optional().describe('项目名或可信配置目录内的 eyeguard.yaml 路径；省略则使用 MCP 启动时的配置'),
      },
    },
    async ({ project }) => {
      try {
        const config = await resolveConfig(defaultConfig, project, trustedRoots);
        const file = bugHistoryPath(config);
        const { history, exists, warning } = await readBugHistory(file);
        const scope = history.scopes.find(
          (item) => item.project === config.project && item.type === config.type,
        );
        const open = scope ? scope.bugs.filter((entry) => entry.status === 'open').length : 0;
        return toolText({
          path: file,
          exists,
          warning: warning ?? null,
          updated_at: history.updatedAt,
          scope: scope
            ? {
                project: scope.project,
                type: scope.type,
                last_run_id: scope.lastRunId ?? null,
                last_run_at: scope.lastRunAt ?? null,
                tracked: scope.bugs.length,
                open,
                not_seen: scope.bugs.length - open,
                bugs: scope.bugs.map((entry) => ({
                  fingerprint: entry.fingerprint,
                  title: entry.title,
                  severity: entry.severity,
                  source: entry.source,
                  type: entry.type,
                  status: entry.status,
                  occurrences: entry.occurrences,
                  missed_runs: entry.missedRuns,
                  first_seen_run: entry.firstSeen.runId,
                  first_seen_at: entry.firstSeen.at,
                  last_seen_run: entry.lastSeen.runId,
                  last_seen_at: entry.lastSeen.at,
                  last_missed_run: entry.lastMissed?.runId ?? null,
                  latest_artifact: entry.examples[entry.examples.length - 1]?.artifact ?? null,
                  examples: entry.examples,
                })),
              }
            : null,
          note: '未再出现只表示该次探索已完成且未复现，不等同于已修复；EyeGuard 不会自动关闭历史 Bug。',
        });
      } catch (error) {
        return toolError(error);
      }
    },
  );

  server.registerTool(
    'list_causal_hypotheses',
    {
      title: '查看跨系统因果假设',
      description: '按 run_id 返回证据清单、接缝覆盖、采纳的因果假设（有据/待验证）与被拒绝候选。有据只代表引用了失败证据，仍需人工确认因果链；有据假设只进需复核。',
      inputSchema: {
        run_id: z.string().describe('运行 ID（eyeguard list 可查看）'),
      },
    },
    async ({ run_id }) => {
      try {
        const { result, runDir } = await readRunResult(defaultConfig, run_id);
        const causal = result.causal;
        if (!causal) {
          return toolText({
            run_id,
            enabled: false,
            note: '本次运行未启用跨系统因果假设（可在 eyeguard.yaml 配置 causal.enabled=true 与 causal.provider）。',
          });
        }
        return toolText({
          run_id,
          project: result.project,
          verdict: result.verdict,
          status: causal.status,
          reason: causal.reason ?? null,
          provider: causal.provider ?? null,
          evidence: causal.evidence.map((item) => ({
            id: item.id,
            system: item.system,
            scene: item.scene ?? null,
            kind: item.kind,
            bad: item.bad,
            summary: truncate(item.summary, 300),
            artifact: item.artifact ? path.join(runDir, item.artifact) : null,
          })),
          seams: causal.seams.map((seam) => ({
            seam: seam.seam,
            label: seam.label,
            systems: seam.systems,
            observations: seam.observations,
            hypotheses: seam.hypotheses,
          })),
          hypotheses: causal.hypotheses.map((item) => ({
            id: item.id,
            title: item.title,
            seam: item.seam,
            status: item.status,
            confidence: item.confidence,
            severity: item.severity,
            systems: item.systems,
            evidence: item.evidence,
            bad_evidence: item.badEvidence,
            cause: truncate(item.cause, 500),
            prediction: item.prediction ?? null,
          })),
          rejected: causal.rejected,
          usage: {
            calls: causal.calls,
            errors: causal.errors,
            total_tokens: causal.totalTokens,
            cost_usd: causal.costUsd ?? null,
          },
          verdict_impact: causal.verdictImpact,
          artifact: result.artifacts.causalJson ? path.join(runDir, result.artifacts.causalJson) : null,
          note: '有据只代表引用了失败证据，仍需人工确认因果链；EyeGuard 不自动归因，也不会据此直接阻断。',
        });
      } catch (error) {
        return toolError(error);
      }
    },
  );

  server.registerTool(
    'get_strategy',
    {
      title: '查看跨项目探索策略迁移',
      description: '只读返回当前项目策略档案、其它项目档案来源与迁移提示预览（固定语义关键词与聚合计数，不含 selector/URL/截图/输入值）。不写入档案或产物，不改变三态结论。',
      inputSchema: {
        project: z.string().optional().describe('项目名或 eyguard.yaml 路径；省略则使用 MCP 启动时的配置'),
      },
    },
    async ({ project }) => {
      try {
        const config = await resolveConfig(defaultConfig, project, trustedRoots);
        const profilePath = strategyProfilePath(config);
        const local = await readStrategyProfile(profilePath);
        const { profiles, warnings } = await loadStrategyProfiles(config);
        const migration = await prepareStrategy(config, true);
        return toolText({
          schema: 'eyeguard.strategy-view/1',
          project: config.project,
          type: config.type,
          profile_path: profilePath,
          exists: Boolean(local.profile),
          local: local.profile
            ? {
                project: local.profile.project,
                type: local.profile.type,
                adapter: local.profile.adapter,
                updated_at: local.profile.updatedAt,
                last_run_id: local.profile.lastRunId ?? null,
                totals: local.profile.totals,
                targets: local.profile.targets.slice(0, 8).map((target) => ({
                  key: target.key,
                  label: target.label,
                  attempts: target.attempts,
                  ok: target.ok,
                  failed: target.failed,
                  new_states: target.newStates,
                  dead: target.dead,
                })),
                sequences: local.profile.sequences.slice(0, 8),
              }
            : null,
          local_warning: local.warning ?? null,
          profiles: profiles.map((profile) => ({
            project: profile.project,
            type: profile.type,
            adapter: profile.adapter,
            current: profile.project === config.project,
            updated_at: profile.updatedAt,
            runs: profile.totals.runs,
            steps: profile.totals.steps,
          })),
          warnings,
          enabled_in_config: config.explorer.strategyMigration.enabled,
          preview: !config.explorer.strategyMigration.enabled,
          migration: {
            status: migration.status,
            reason: migration.reason ?? null,
            sources: migration.sources,
            hints: migration.hints,
            warnings: migration.warnings,
          },
          verdict_impact: 'none',
          note: '只读预览：迁移提示不会写入档案或运行产物，也不改变可发布/需复核/阻断结论；selector 仍必须来自当前页面快照。',
        });
      } catch (error) {
        return toolError(error);
      }
    },
  );

  server.registerTool(
    'approve_baseline',
    {
      title: '人工批准基线',
      description: '把指定运行（默认最近一次包含该场景的运行）的截图批准为新基线。返回批准影响分析；dry_run=true 只分析不写入。被阻断的场景默认拒绝。',
      inputSchema: {
        scene: z.string().describe('场景名'),
        run_id: z.string().optional().describe('运行 ID；省略则使用最近一次包含该场景的运行'),
        project: z.string().optional().describe('项目名或配置路径；省略则使用 MCP 启动时的配置'),
        force: z.boolean().optional().describe('即使场景被阻断也批准（不推荐）'),
        dry_run: z.boolean().optional().describe('只做影响分析，不修改基线'),
      },
    },
    async ({ scene, run_id, project, force, dry_run }) => {
      try {
        const config = await resolveConfig(defaultConfig, project, trustedRoots);
        const resolvedRunId = run_id ?? await latestRunForScene(config, scene);
        if (dry_run) {
          const impact = await analyzeBaselineImpact({ config, runId: resolvedRunId, scene, force });
          return toolText({
            ok: true,
            dry_run: true,
            ...baselineImpactPayload(impact),
            note: 'dry_run 只做影响分析，不修改 baseline.png、meta.json 或审批记录。',
          });
        }
        const approved = await approveSceneBaseline({ config, runId: resolvedRunId, scene, force });
        return toolText({
          ok: true,
          run_id: approved.runId,
          scene: approved.scene,
          approved_at: approved.meta.approvedAt,
          approved_by: approved.meta.approvedBy,
          baseline: path.join(config.configDir, config.baseline.dir, config.project, scene, 'baseline.png'),
          forced: force === true,
          impact: baselineImpactPayload(approved.impact),
          latest_impact: approved.latestImpactArtifact,
        });
      } catch (error) {
        return toolError(error);
      }
    },
  );

  server.registerTool(
    'approve_perf_baseline',
    {
      title: '批准性能基线',
      description: '把指定运行（默认最近一次包含该场景的运行）的性能压测指标批准为基线，写入 .eyeguard/perf-baselines，并归档旧基线与追加审批记录。被阻断的场景默认拒绝。只有 perf.baseline.enabled=true 时运行才会与基线比较。',
      inputSchema: {
        scene: z.string().describe('场景名'),
        load: z.string().optional().describe('压测名称；场景只有一个压测时可省略'),
        run_id: z.string().optional().describe('运行 ID；省略则使用最近一次包含该场景的运行'),
        project: z.string().optional().describe('项目名或配置路径；省略则使用 MCP 启动时的配置'),
        force: z.boolean().optional().describe('即使场景被阻断也批准（不推荐）'),
      },
    },
    async ({ scene, load, run_id, project, force }) => {
      try {
        const config = await resolveConfig(defaultConfig, project, trustedRoots);
        const resolvedRunId = run_id ?? await latestRunForScene(config, scene);
        const approved = await approvePerfBaseline({ config, runId: resolvedRunId, scene, load, force });
        return toolText({
          ok: true,
          run_id: approved.entry.runId,
          scene: approved.scene,
          load: approved.load,
          approved_at: approved.entry.approvedAt,
          approved_by: approved.entry.approvedBy,
          baseline: approved.path,
          approvals_log: approved.approvalsLog,
          archived_to: approved.archivedTo ?? null,
          metrics: approved.entry.metrics,
          isolated: approved.entry.isolated,
          tolerance_pct: approved.entry.tolerancePct,
          forced: force === true,
          note: '批准后新的运行会与基线比较；超出容差只降到需复核，不直接阻断。',
        });
      } catch (error) {
        return toolError(error);
      }
    },
  );

  server.registerTool(
    'get_trend',
    {
      title: '查看运行趋势',
      description: '只读聚合最近 N 次运行的结论、问题、差异、性能、Bug、因果成本与场景热点，给出较上次变化与治理提示。不写入产物，不改变三态结论。',
      inputSchema: {
        project: z.string().optional().describe('项目名或可信配置目录内的 eyeguard.yaml 路径；省略则使用 MCP 启动时的配置'),
        limit: z.number().int().min(1).max(100).optional().describe('分析最近多少次运行，默认 10，最大 100'),
      },
    },
    async ({ project, limit }) => {
      try {
        const config = await resolveConfig(defaultConfig, project, trustedRoots);
        const report = await buildTrend(config, { limit: limit ?? 10 });
        return toolText({
          schema: report.schema,
          project: report.project,
          type: report.type,
          generated_at: report.generatedAt,
          window: {
            limit: report.window.limit,
            runs: report.window.runs,
            scanned: report.window.scanned,
            first_at: report.window.firstAt ?? null,
            last_at: report.window.lastAt ?? null,
          },
          summary: {
            passed_runs: report.summary.passedRuns,
            needs_review_runs: report.summary.needsReviewRuns,
            blocked_runs: report.summary.blockedRuns,
            current_blocked_streak: report.summary.currentBlockedStreak,
            latest_issues: report.summary.latestIssues,
            total_issues: report.summary.totalIssues,
            total_new_bugs: report.summary.totalNewBugs,
            total_cost_usd: report.summary.totalCostUsd ?? null,
            avg_perf_p95_ms: report.summary.avgPerfP95Ms ?? null,
            drift_alerts: report.summary.driftAlerts,
          },
          review_metrics: report.review
            ? {
                schema: report.review.schema,
                units: report.review.units,
                review_rate: report.review.reviewRate,
                reviews_per_thousand_runs: Math.round(report.review.reviewsPerThousandRuns),
                triage: {
                  entries: report.review.triage.entries,
                  triaged_units: report.review.triage.triagedUnits,
                  defect: report.review.triage.defect,
                  false_positive: report.review.triage.falsePositive,
                  by_design: report.review.triage.byDesign,
                  not_reproducible: report.review.triage.notReproducible,
                  defect_share: report.review.triage.defectShare ?? null,
                  false_positive_rate: report.review.triage.falsePositiveRate ?? null,
                  audited_pass_runs: report.review.triage.auditedPassRuns,
                  missed_defect_runs: report.review.triage.missedDefectRuns,
                  false_pass_rate: report.review.triage.falsePassRate ?? null,
                },
                clusters: report.review.clusters.slice(0, 5),
                fallback_runs: report.review.series.filter((point) => point.reviewSource === 'summary_fallback').length,
                notes: report.review.notes,
              }
            : null,
          latest: report.latest
            ? {
                run_id: report.latest.runId,
                created_at: report.latest.createdAt,
                verdict: report.latest.verdict,
                verdict_label: report.latest.verdictLabel,
                scenes: report.latest.scenes,
                passed: report.latest.passed,
                needs_review: report.latest.needsReview,
                blocked: report.latest.blocked,
                issues: report.latest.issues,
                deterministic_failures: report.latest.deterministicFailures,
                diff_exceeded: report.latest.diffExceeded,
                diff_avg_ratio: report.latest.diffAvgRatio ?? null,
                perf_p95_ms: report.latest.perfP95Ms ?? null,
                explore_bugs: report.latest.exploreBugs,
                bug_history_new: report.latest.bugHistoryNew,
                bug_history_recurring: report.latest.bugHistoryRecurring,
                causal_hypotheses: report.latest.causalHypotheses,
                causal_cost_usd: report.latest.causalCostUsd ?? null,
                provider_errors: report.latest.providerErrors,
                duration_ms: report.latest.durationMs,
                drift_alerts: report.latest.driftAlerts,
              }
            : null,
          deltas: report.deltas
            ? {
                blocked: report.deltas.blocked,
                needs_review: report.deltas.needsReview,
                issues: report.deltas.issues,
                deterministic_failures: report.deltas.deterministicFailures,
                diff_exceeded: report.deltas.diffExceeded,
                perf_p95_ms: report.deltas.perfP95Ms ?? null,
                bug_history_new: report.deltas.bugHistoryNew ?? null,
                causal_cost_usd: report.deltas.causalCostUsd ?? null,
              }
            : null,
          series: report.series.map((point) => ({
            run_id: point.runId,
            created_at: point.createdAt,
            verdict: point.verdict,
            verdict_label: point.verdictLabel,
            scenes: point.scenes,
            passed: point.passed,
            needs_review: point.needsReview,
            blocked: point.blocked,
            issues: point.issues,
            deterministic_failures: point.deterministicFailures,
            diff_exceeded: point.diffExceeded,
            diff_avg_ratio: point.diffAvgRatio ?? null,
            perf_p95_ms: point.perfP95Ms ?? null,
            explore_bugs: point.exploreBugs,
            bug_history_new: point.bugHistoryNew,
            bug_history_recurring: point.bugHistoryRecurring,
            causal_hypotheses: point.causalHypotheses,
            causal_cost_usd: point.causalCostUsd ?? null,
            provider_errors: point.providerErrors,
            duration_ms: point.durationMs,
            drift_alerts: point.driftAlerts,
          })),
          hotspots: report.hotspots.map((hotspot) => ({
            scene: hotspot.scene,
            runs: hotspot.runs,
            blocked: hotspot.blocked,
            needs_review: hotspot.needsReview,
            diff_exceeded: hotspot.diffExceeded,
            avg_diff_ratio: hotspot.avgDiffRatio ?? null,
            max_diff_ratio: hotspot.maxDiffRatio ?? null,
            drift_alerts: hotspot.driftAlerts,
          })),
          alerts: report.alerts,
          empty_reason: report.emptyReason ?? null,
          notes: report.notes,
          note: '只读聚合，不写入趋势产物；需要落盘可用 eyeguard trend 命令。趋势不改变单次运行的三态结论。',
        });
      } catch (error) {
        return toolError(error);
      }
    },
  );

  server.registerTool(
    'triage_review',
    {
      title: '录入人工复核处置',
      description: '为某次运行的需复核（needs_review）单元录入人工处置结论：defect（真实缺陷）/ false_positive（误报）/ by_design（预期行为）/ not_reproducible（无法复现）；或为 pass 运行录入抽检结论 audit_pass / audit_missed_defect。写入 runs/<run_id>/triage.json，get_trend 的真实缺陷占比、误报率与假通过率由此计算。处置只记录人工判断，不改变三态结论。',
      inputSchema: {
        run_id: z.string().describe('运行 ID（eyeguard list 可查看）'),
        outcome: z.enum(['defect', 'false_positive', 'by_design', 'not_reproducible', 'audit_pass', 'audit_missed_defect'])
          .describe('单元级：defect / false_positive / by_design / not_reproducible；运行级抽检：audit_pass / audit_missed_defect'),
        unit: z.string().optional().describe('复核单元名：场景名 / 联合:<名称> / 探索；单元级结论必填，运行级抽检留空'),
        note: z.string().optional().describe('备注（可选，最多 500 字）'),
      },
    },
    async ({ run_id, outcome, unit, note }) => {
      try {
        const { result, runDir } = await readRunResult(defaultConfig, run_id);
        const file = await recordTriage(runDir, result, { unit, outcome, note });
        return toolText({
          run_id: result.runId,
          project: result.project,
          verdict: result.verdict,
          entries: file.entries,
          updated_at: file.updatedAt,
          file: triagePath(runDir),
          note: '处置只记录人工判断，不改变本次运行的三态结论；复核指标用 get_trend 查看。',
        });
      } catch (error) {
        return toolError(error);
      }
    },
  );

  server.registerTool(
    'baseline_impact',
    {
      title: '基线影响分析',
      description: '只读分析：把某次运行的截图批准为基线会发生什么——动作（新建/替换/不变）、与旧基线的像素差异、旧审批记录、历史版本、审批次数、漂移状态、风险警告与影响范围。不修改基线。',
      inputSchema: {
        scene: z.string().describe('场景名'),
        run_id: z.string().optional().describe('运行 ID；省略则使用最近一次包含该场景的运行'),
        project: z.string().optional().describe('项目名或配置路径；省略则使用 MCP 启动时的配置'),
        force: z.boolean().optional().describe('按强制批准的口径分析（阻断场景不再计入 blocking）'),
      },
    },
    async ({ scene, run_id, project, force }) => {
      try {
        const config = await resolveConfig(defaultConfig, project, trustedRoots);
        const resolvedRunId = run_id ?? await latestRunForScene(config, scene);
        const impact = await analyzeBaselineImpact({ config, runId: resolvedRunId, scene, force });
        return toolText({
          ok: true,
          ...baselineImpactPayload(impact),
          note: '影响分析只读，不修改基线；批准后才会替换 baseline.png。漂移提示中 watch 级不改变三态结论，alert 级会把场景升级为需复核。',
        });
      } catch (error) {
        return toolError(error);
      }
    },
  );

  server.registerTool(
    'list_baselines',
    {
      title: '基线治理审计',
      description: '审计当前项目的基线：已批准/缺失/损坏（meta 缺失、图片缺失、哈希不一致）、历史版本数、审批次数、漂移状态与孤儿基线。',
      inputSchema: {},
    },
    async () => {
      try {
        const audit = await auditBaselines(defaultConfig);
        return toolText({
          schema: audit.schema,
          project: audit.project,
          root: audit.root,
          checked_at: audit.checkedAt,
          summary: audit.summary,
          scenes: audit.scenes.map((entry) => ({
            scene: entry.scene,
            status: entry.status,
            image: entry.image ?? null,
            meta_path: entry.metaPath ?? null,
            approved_at: entry.approvedAt ?? null,
            approved_by: entry.approvedBy ?? null,
            run_id: entry.runId ?? null,
            viewport: entry.viewport ?? null,
            history_versions: entry.historyVersions,
            approvals: entry.approvals,
            drift: entry.drift
              ? {
                  status: entry.drift.status,
                  consecutive: entry.drift.consecutive,
                  alert_runs: entry.drift.alertRuns,
                  ratios: entry.drift.ratios,
                }
              : null,
            warnings: entry.warnings,
          })),
          orphans: audit.orphans.map((entry) => ({
            scene: entry.scene,
            status: entry.status,
            history_versions: entry.historyVersions,
            approvals: entry.approvals,
            warnings: entry.warnings,
          })),
          note: '完整性按 meta.json 的 sha256 核对；漂移只看最近连续接近阈值的运行：watch 级提示治理，alert 级会把场景升级为需复核。',
        });
      } catch (error) {
        return toolError(error);
      }
    },
  );

  server.registerTool(
    'list_adapters',
    {
      title: '列出适配器能力与可靠性',
      description: '列出 EyeGuard 支持的适配器：可用状态、输入类型、能力、限制、判定可靠性、可靠性说明与人工介入点；同时返回引擎探针适配包与统一桥契约。',
      inputSchema: {},
    },
    async () => {
      try {
        return toolText({
          adapters: listAdapters().map((adapter) => ({
            id: adapter.id,
            name: adapter.name,
            status: adapter.status,
            input: adapter.input,
            summary: adapter.summary,
            capabilities: adapter.capabilities,
            limitations: adapter.limitations,
            maturity: adapter.maturity,
            reliability: adapter.reliability,
            reliability_notes: adapter.reliabilityNotes,
            human_in_loop: adapter.humanInLoop,
          })),
          engines: listEngineAdapters().map((adapter) => ({
            id: adapter.id,
            name: adapter.name,
            aliases: adapter.aliases,
            dimension: adapter.dimension,
            transports: adapter.transports,
            summary: adapter.summary,
            capabilities: adapter.capabilities,
            limitations: adapter.limitations,
            recommended_fields: adapter.recommendedFields,
            install: adapter.install,
            bridge_files: adapter.bridgeFiles,
          })),
          engine_bridge: {
            contract: ENGINE_BRIDGE_CONTRACT,
            marker_key: ENGINE_BRIDGE_MARKER,
          },
        });
      } catch (error) {
        return toolError(error);
      }
    },
  );

  server.registerTool(
    'list_projects',
    {
      title: '列出已配置项目',
      description: '列出当前 MCP 配置对应的项目类型、适配器声明、场景、视觉支持状态、引擎探针与游历配置（2D 网格 / 3D 导航网格）和最近运行数。',
      inputSchema: {},
    },
    async () => {
      try {
        const runsDir = path.resolve(defaultConfig.configDir, '.eyeguard', 'runs');
        let runCount = 0;
        if (await fileExists(runsDir)) {
          const entries = await readdir(runsDir, { withFileTypes: true });
          runCount = entries.filter((entry) => entry.isDirectory()).length;
        }
        return toolText({
          projects: [{
            project: defaultConfig.project,
            type: defaultConfig.type,
            adapter: adapterDeclaration(defaultConfig.type),
            config_path: defaultConfig.configPath,
            base_url: defaultConfig.baseUrl,
            scenes: defaultConfig.scenes.map((scene) => scene.name),
            vision_enabled: defaultConfig.vision.enabled,
            vision_providers: defaultConfig.vision.providers.map((provider) => provider.name),
            critic_enabled: defaultConfig.critic.enabled,
            critic_providers: defaultConfig.critic.providers,
            explorer_enabled: defaultConfig.explorer.enabled,
            explorer_strategy: defaultConfig.explorer.strategy,
            explorer_budget: defaultConfig.explorer.enabled ? defaultConfig.explorer.budget : null,
            allow_combinations: defaultConfig.explorer.allowCombinations,
            chaos_enabled: defaultConfig.explorer.chaos.enabled,
            chaos_strategies: defaultConfig.explorer.chaos.strategies,
            chaos_budget: defaultConfig.explorer.chaos.enabled ? defaultConfig.explorer.chaos.budget : null,
            causal_enabled: defaultConfig.causal.enabled,
            causal_provider: defaultConfig.causal.provider
              ? {
                  name: defaultConfig.causal.provider.name,
                  model: defaultConfig.causal.provider.model,
                  max_hypotheses: defaultConfig.causal.maxHypotheses,
                  max_evidence: defaultConfig.causal.maxEvidence,
                }
              : null,
            record_video: defaultConfig.record.video,
            record_keyframes: defaultConfig.record.keyframes,
            engine: {
              kind: defaultConfig.engine.kind,
              adapter: (() => {
                const adapter = getEngineAdapter(defaultConfig.engine.kind);
                if (!adapter) return null;
                return {
                  id: adapter.id,
                  name: adapter.name,
                  dimension: adapter.dimension,
                  transports: adapter.transports,
                  summary: adapter.summary,
                  recommended_fields: adapter.recommendedFields,
                  install: adapter.install,
                  bridge_files: adapter.bridgeFiles,
                };
              })(),
              probe_expr: defaultConfig.engine.probeExpr ?? null,
              probe_endpoint: defaultConfig.engine.probeEndpoint ?? null,
              probe_timeout_ms: defaultConfig.engine.probeTimeoutMs,
            },
            game: {
              dimension: defaultConfig.game.dimension,
              probe_checks: defaultConfig.game.probeChecks,
              traversal: {
                keys: defaultConfig.game.traversal.keys,
                step_timeout_ms: defaultConfig.game.traversal.stepTimeoutMs,
                navmesh: defaultConfig.game.dimension === '3d' ? defaultConfig.game.traversal.navmesh : null,
                script_paths: defaultConfig.game.traversal.scriptPaths.map((item) => item.name),
                vlm: defaultConfig.game.dimension === '3d'
                  ? {
                    enabled: defaultConfig.game.traversal.vlm.enabled,
                    goal: defaultConfig.game.traversal.vlm.goal,
                    max_goals: defaultConfig.game.traversal.vlm.maxGoals,
                    provider: defaultConfig.game.traversal.vlm.provider
                      ? {
                        name: defaultConfig.game.traversal.vlm.provider.name,
                        model: defaultConfig.game.traversal.vlm.provider.model,
                        base_url: defaultConfig.game.traversal.vlm.provider.baseUrl,
                      }
                      : null,
                  }
                  : null,
              },
            },
            temporal: {
              frame_count: defaultConfig.temporal.frameCount,
              interval_ms: defaultConfig.temporal.intervalMs,
              change_threshold: defaultConfig.temporal.changeThreshold,
            },
            runs: runCount,
          }],
        });
      } catch (error) {
        return toolError(error);
      }
    },
  );

  const transport = options.transport ?? new StdioServerTransport();
  await server.connect(transport);
  if (!options.transport) console.error(`EyeGuard MCP 已启动：${defaultConfig.project}（${defaultConfig.configPath}）`);
}
