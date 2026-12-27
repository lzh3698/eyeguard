import path from 'node:path';
import type { ExploreResult } from '../types.js';
import { writeJson } from '../util.js';
import type { ExplorerStateCoverageReport } from './stateful-types.js';

export async function writeExploreArtifacts(input: {
  exploreDir: string;
  runId: string;
  goal: string;
  status: ExploreResult['status'];
  reason?: string;
  states: ExploreResult['states'];
  edges: ExploreResult['edges'];
  steps: ExploreResult['steps'];
  findings: ExploreResult['findings'];
  stateCoverage?: ExplorerStateCoverageReport;
}): Promise<void> {
  await writeJson(path.join(input.exploreDir, 'state-graph.json'), {
    schema_version: 'eyeguard.explore-graph/1',
    adapter: 'web',
    run_id: input.runId,
    goal: input.goal,
    status: input.status,
    reason: input.reason ?? null,
    states: input.states,
    edges: input.edges,
    ...(input.stateCoverage ? { state_coverage: input.stateCoverage } : {}),
  });
  await writeJson(path.join(input.exploreDir, 'action-traces.json'), {
    schema_version: 'eyeguard.explore-traces/1',
    run_id: input.runId,
    steps: input.steps,
  });
  await writeJson(path.join(input.exploreDir, 'findings.json'), input.findings);
  if (input.stateCoverage) {
    await writeJson(path.join(input.exploreDir, 'state-coverage.json'), input.stateCoverage);
  }
}
