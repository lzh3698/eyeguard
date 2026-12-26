// 运行产物落盘（D-102 从 run.ts 拆出）：result/coverage/risk/review 与各可选 JSON。
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import type {
  AdapterDiffReport,
  CausalResult,
  Config,
  ConsensusReport,
  JointRunResult,
  ReviewExceptionReport,
  RunResult,
  SceneResult,
  SpecRunResult,
} from '../types.js';
import type { ReviewCompletenessReport, ReviewCoverageReport } from '../review-coverage/types.js';
import { serializeAdapterDiffReport } from '../diff/adapter.js';
import { renderHtml } from '../report/html.js';
import { renderMarkdown } from '../report/markdown.js';
import { nowIso, writeJson } from '../util.js';
import { writeEvidenceBundle } from '../evidence/verdict-evidence.js';
import { applyZeroSilenceEscalation } from '../visibility/zero-silence.js';

export interface PersistRunInput {
  runDir: string;
  runId: string;
  result: RunResult;
  coverage: RunResult['coverage'];
  risk: RunResult['risk'];
  review: RunResult['review'];
  summary: RunResult['summary'];
  sceneResults: SceneResult[];
  config: Config;
  consensus?: ConsensusReport;
  spec?: SpecRunResult;
  reviewExceptions?: ReviewExceptionReport;
  reviewCoverage?: ReviewCoverageReport;
  reviewCompleteness?: ReviewCompletenessReport;
  joint?: JointRunResult;
  causal?: CausalResult;
  adapterDiff?: AdapterDiffReport;
}

export async function persistRunArtifacts(input: PersistRunInput): Promise<void> {
  const {
    runDir,
    runId,
    result,
    coverage,
    risk,
    review,
    summary,
    sceneResults,
    config,
    consensus,
    spec,
    reviewExceptions,
    reviewCoverage,
    reviewCompleteness,
    joint,
    causal,
    adapterDiff,
  } = input;

  const zeroSilence = applyZeroSilenceEscalation(result, config);
  await writeJson(path.join(runDir, 'zero-silence.json'), zeroSilence);
  if (adapterDiff) {
    await writeJson(path.join(runDir, 'adapter-diffs.json'), serializeAdapterDiffReport(adapterDiff));
  }
  await writeJson(path.join(runDir, 'result.json'), result);
  await writeJson(path.join(runDir, 'coverage.json'), coverage);
  await writeJson(path.join(runDir, 'risk.json'), risk);
  await writeJson(path.join(runDir, 'review.json'), review);
  if (consensus) {
    await writeJson(path.join(runDir, 'consensus.json'), consensus);
  }
  if (spec) {
    await writeJson(path.join(runDir, 'spec.json'), spec);
  }
  if (reviewExceptions) {
    await writeJson(path.join(runDir, 'exceptions.json'), reviewExceptions);
  }
  if (reviewCoverage?.enabled) {
    await writeJson(path.join(runDir, 'review-coverage.json'), reviewCoverage);
  }
  if (reviewCompleteness?.enabled) {
    await writeJson(path.join(runDir, 'review-completeness.json'), reviewCompleteness);
  }
  if (joint) {
    await writeJson(path.join(runDir, 'joint.json'), {
      schema_version: 'eyeguard.joint/1',
      run_id: runId,
      generated_at: nowIso(),
      scenarios: joint.scenarios,
      variables: joint.variables,
      extracted: joint.extracted,
      extraction_failures: joint.extractionFailures,
    });
  }
  if (causal) {
    await writeJson(path.join(runDir, 'causal.json'), {
      schema_version: 'eyeguard.causal/1',
      run_id: runId,
      generated_at: nowIso(),
      status: causal.status,
      reason: causal.reason ?? null,
      provider: causal.provider ?? null,
      evidence: causal.evidence,
      seams: causal.seams.map((seam) => ({
        seam: seam.seam,
        label: seam.label,
        systems: seam.systems,
        observations: seam.observations,
        hypotheses: seam.hypotheses,
      })),
      hypotheses: causal.hypotheses,
      rejected: causal.rejected,
      usage: {
        calls: causal.calls,
        errors: causal.errors,
        input_tokens: causal.inputTokens,
        output_tokens: causal.outputTokens,
        total_tokens: causal.totalTokens,
        cost_usd: causal.costUsd ?? null,
      },
      verdict_impact: causal.verdictImpact,
    });
  }
  if (config.critic.enabled) {
    const criticScenes = sceneResults.flatMap((scene) =>
      scene.critic ? [{ scene: scene.name, ...scene.critic }] : []);
    await writeJson(path.join(runDir, 'critic.json'), {
      schema_version: 'eyeguard.critic/1',
      enabled: true,
      scenes: criticScenes,
      totals: {
        scenes: summary.criticScenes,
        issues: summary.criticIssues,
        highIssues: summary.criticHighIssues,
        conflicts: summary.criticConflicts,
        tokens: criticScenes.reduce((sum, scene) => sum + scene.tokens, 0),
        costUsd: criticScenes
          .map((scene) => scene.costUsd)
          .filter((value): value is number => typeof value === 'number')
          .reduce((sum, value) => sum + value, 0),
      },
    });
  }
  await writeFile(path.join(runDir, 'report.md'), renderMarkdown(result), 'utf8');
  await writeFile(path.join(runDir, 'report.html'), renderHtml(result), 'utf8');
  await writeEvidenceBundle({ runDir, result, config });
}
