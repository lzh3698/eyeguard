import { readFile, writeFile } from 'node:fs/promises';
import type { Config, SecurityAuthorizationConfig, SecurityDastConfig } from '../types.js';
import { createSecurityRequestBudget, scanDast, scanFuzz } from './dynamic.js';

interface DynamicWorkerJob {
  kind: 'dast' | 'fuzz';
  target: string;
  connectTarget: string;
  authorization: SecurityAuthorizationConfig;
  dast: SecurityDastConfig;
  budgetStart: number;
}

async function main(): Promise<void> {
  const [jobPath, resultPath] = process.argv.slice(2);
  if (!jobPath || !resultPath) throw new Error('用法：dynamic-worker.js <job.json> <result.json>');
  const job = JSON.parse(await readFile(jobPath, 'utf8')) as DynamicWorkerJob;
  if (job.kind !== 'dast' && job.kind !== 'fuzz') throw new Error(`未知任务类型：${String(job.kind)}`);
  const config = {
    security: {
      authorization: job.authorization,
      dast: job.dast,
      sandbox: { mode: 'host', image: '', allowHostExecution: true, network: 'none', memoryMb: 128, cpus: 0.5, pidsLimit: 32, user: '65534:65534' },
    },
  } as unknown as Config;
  const budget = createSecurityRequestBudget();
  budget.count = job.budgetStart;
  let result: Record<string, unknown>;
  try {
    const outcome = job.kind === 'dast'
      ? await scanDast(config, job.connectTarget, budget)
      : await scanFuzz(config, job.connectTarget, budget);
    result = { ok: true, findings: outcome.findings, reason: outcome.reason, requests: budget.count };
  } catch (error) {
    result = { ok: false, error: (error as Error).message ?? String(error), requests: budget.count };
  }
  await writeFile(resultPath, `${JSON.stringify(result)}\n`, 'utf8');
}

main().catch((error) => {
  process.stderr.write(`${(error as Error).stack ?? String(error)}\n`);
  process.exitCode = 2;
});
