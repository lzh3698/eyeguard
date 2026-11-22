import path from 'node:path';
import type { Config } from '../types.js';
import { writeJson } from '../util.js';
import { baselineSceneDir, installBaseline, type BaselineMeta } from './store.js';
import { analyzeBaselineImpact, pngSize, summarizeImpactForLog, type BaselineImpact } from './governance.js';

export interface ApproveSceneInput {
  config: Config;
  runId: string;
  scene: string;
  force?: boolean;
}

export interface ApproveSceneOutput {
  runId: string;
  scene: string;
  meta: BaselineMeta;
  impact: BaselineImpact;
  latestImpactArtifact: string;
}

export async function approveSceneBaseline(input: ApproveSceneInput): Promise<ApproveSceneOutput> {
  const { config, runId, scene } = input;
  const impact = await analyzeBaselineImpact({
    config,
    runId,
    scene,
    force: input.force,
  });
  if (impact.blocking.length > 0 && !input.force) {
    throw new Error(impact.blocking.join('；'));
  }
  const currentAbs = impact.candidate.image;
  const viewport: [number, number] = config.type === 'desktop'
    ? await pngSize(currentAbs)
    : [config.viewport.width, config.viewport.height];
  const meta = await installBaseline(config, scene, {
    sourceImage: currentAbs,
    runId,
    viewport,
    audit: {
      forced: input.force === true,
      impact: summarizeImpactForLog(impact),
    },
  });
  const latestImpactArtifact = path.join(baselineSceneDir(config, scene), 'impact.json');
  await writeJson(latestImpactArtifact, impact);
  return { runId, scene, meta, impact, latestImpactArtifact };
}
