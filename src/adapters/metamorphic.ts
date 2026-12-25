import type {
  Config,
  MetamorphicRelationConfig,
  MetamorphicRelationType,
  MetamorphicRequestSpec,
  MetamorphicTemplateConfig,
} from '../types.js';
import { executeApiRequest, type ApiRequestOutcome } from './api.js';
import { isOracleRelationType, type OracleRelationResult } from '../oracles/types.js';
import { executeOracleRelation } from '../oracles/execute.js';

export interface MetamorphicBranch {
  label: string;
  state: ApiRequestOutcome;
}

export interface MetamorphicRelationRun {
  relationIndex: number;
  type: MetamorphicRelationType;
  relation: MetamorphicRelationConfig;
  error?: string;
  branches: MetamorphicBranch[];
  produce?: ApiRequestOutcome;
  consume?: ApiRequestOutcome;
  produceAgain?: ApiRequestOutcome;
  oracle?: OracleRelationResult;
}

export interface MetamorphicTemplateRun {
  templateIndex: number;
  relations: MetamorphicRelationRun[];
}

export interface MetamorphicStep {
  label: string;
  outcome: ApiRequestOutcome;
}

export interface MetamorphicExecutionResult {
  run: MetamorphicTemplateRun;
  steps: MetamorphicStep[];
}

export interface MetamorphicExecutionOptions {
  sceneName: string;
  sceneDir: string;
  runDir: string;
  startIndex: number;
}

function specLabel(spec: MetamorphicRequestSpec): string {
  const method = (spec.method ?? 'GET').toUpperCase();
  return spec.name ? `${spec.name}（${method} ${spec.url}）` : `${method} ${spec.url}`;
}

function toAction(spec: MetamorphicRequestSpec): {
  kind: 'request';
  name?: string;
  method: string;
  url: string;
  headers?: Record<string, string>;
  json?: unknown;
  body?: string;
} {
  return {
    kind: 'request',
    ...(spec.name ? { name: spec.name } : {}),
    method: (spec.method ?? 'GET').toUpperCase(),
    url: spec.url,
    ...(spec.headers ? { headers: spec.headers } : {}),
    ...(spec.json !== undefined ? { json: spec.json } : {}),
    ...(spec.body !== undefined ? { body: spec.body } : {}),
  };
}

export async function runMetamorphicTemplate(
  config: Config,
  template: MetamorphicTemplateConfig,
  options: MetamorphicExecutionOptions,
): Promise<MetamorphicExecutionResult> {
  const steps: MetamorphicStep[] = [];
  let evidenceIndex = options.startIndex;
  const relations: MetamorphicRelationRun[] = [];

  const runSpec = async (
    stepLabel: string,
    spec: MetamorphicRequestSpec,
    overrides?: { body?: string; headers?: Record<string, string> },
  ): Promise<ApiRequestOutcome> => {
    evidenceIndex += 1;
    const action = toAction(spec);
    if (overrides?.body !== undefined) {
      action.body = overrides.body;
      delete action.json;
    }
    if (overrides?.headers) {
      action.headers = { ...(spec.headers ?? {}), ...overrides.headers };
    }
    const outcome = await executeApiRequest(config, {
      ...action,
      name: spec.name ?? `metamorphic-${evidenceIndex}`,
    }, {
      sceneName: options.sceneName,
      sceneDir: options.sceneDir,
      runDir: options.runDir,
      index: evidenceIndex,
    });
    steps.push({ label: stepLabel, outcome });
    return outcome;
  };

  const ok2xx = (outcome: ApiRequestOutcome | undefined): boolean =>
    outcome !== undefined && outcome.status !== undefined && outcome.status >= 200 && outcome.status < 300;

  const runReset = async (relation: MetamorphicRelationConfig): Promise<string | undefined> => {
    if (!relation.reset) return undefined;
    const outcome = await runSpec('reset', relation.reset);
    if (outcome.error) return `reset 请求失败：${specLabel(relation.reset)} → ${outcome.error}`;
    if (!ok2xx(outcome)) return `reset 请求返回 ${outcome.status ?? '未知状态'}，无法建立干净状态：${specLabel(relation.reset)}`;
    return undefined;
  };

  const readState = async (
    relation: MetamorphicRelationConfig,
    label: string,
  ): Promise<ApiRequestOutcome | string> => {
    if (!relation.state) return '缺少 state 请求，无法读取终态';
    const state = await runSpec(`终态读取（${label}）`, relation.state);
    if (state.error) return `终态读取失败：${specLabel(relation.state)} → ${state.error}`;
    if (!ok2xx(state)) return `终态读取返回 ${state.status ?? '未知状态'}，结果不完整：${specLabel(relation.state)}`;
    return state;
  };

  for (const [offset, relation] of template.relations.entries()) {
    const run: MetamorphicRelationRun = {
      relationIndex: offset + 1,
      type: relation.type,
      relation,
      branches: [],
    };
    relations.push(run);
    try {
      if (isOracleRelationType(relation.type)) {
        run.oracle = await executeOracleRelation(relation, { runSpec, reset: () => runReset(relation) });
        continue;
      }
      if (relation.type === 'order_independence') {
        const requests = relation.requests ?? [];
        const permutations: Array<{ label: string; specs: MetamorphicRequestSpec[] }> = [
          { label: '顺序 A', specs: requests },
          { label: '顺序 B', specs: [...requests].reverse() },
        ];
        for (const permutation of permutations) {
          const resetError = await runReset(relation);
          if (resetError) {
            run.error = resetError;
            break;
          }
          let aborted: string | undefined;
          for (const [reqOffset, spec] of permutation.specs.entries()) {
            const outcome = await runSpec(`${permutation.label} 第 ${reqOffset + 1} 步`, spec);
            if (outcome?.error) {
              aborted = `请求执行失败：${specLabel(spec)} → ${outcome.error}`;
              break;
            }
          }
          if (aborted) {
            run.error = aborted;
            break;
          }
          const state = await readState(relation, permutation.label);
          if (typeof state === 'string') {
            run.error = state;
            break;
          }
          run.branches.push({ label: permutation.label, state });
        }
      } else if (relation.type === 'scale_invariance') {
        const requests = relation.requests ?? [];
        const scales = relation.scales ?? [];
        for (const scale of scales) {
          const resetError = await runReset(relation);
          if (resetError) {
            run.error = resetError;
            break;
          }
          let aborted: string | undefined;
          for (let repetition = 0; repetition < scale && !aborted; repetition += 1) {
            for (const [reqOffset, spec] of requests.entries()) {
              const outcome = await runSpec(`规模 ${scale} 第 ${repetition + 1} 遍 第 ${reqOffset + 1} 步`, spec);
              if (outcome?.error) {
                aborted = `请求执行失败：${specLabel(spec)} → ${outcome.error}`;
                break;
              }
            }
          }
          if (aborted) {
            run.error = aborted;
            break;
          }
          const state = await readState(relation, `规模 ${scale}`);
          if (typeof state === 'string') {
            run.error = state;
            break;
          }
          run.branches.push({ label: `规模 ${scale}`, state });
        }
      } else if (relation.type === 'round_trip') {
        const resetError = await runReset(relation);
        if (resetError) {
          run.error = resetError;
        } else if (!relation.produce || !relation.consume) {
          run.error = '缺少 produce 或 consume 请求';
        } else {
          const produce = await runSpec('往返前（produce）', relation.produce);
          if (produce?.error) {
            run.error = `produce 请求失败：${specLabel(relation.produce)} → ${produce.error}`;
          } else if (!ok2xx(produce)) {
            run.error = `produce 请求返回 ${produce?.status ?? '未知状态'}，结果不完整：${specLabel(relation.produce)}`;
          } else {
            const payload = produce.text;
            const isJson = (produce.headers['content-type'] ?? '').toLowerCase().includes('json');
            const consume = await runSpec('导入（consume）', relation.consume, {
              body: payload,
              headers: isJson ? { 'content-type': 'application/json' } : { 'content-type': 'text/plain' },
            });
            if (consume?.error) {
              run.error = `consume 请求失败：${specLabel(relation.consume)} → ${consume.error}`;
            } else if (!ok2xx(consume)) {
              run.error = `consume 请求返回 ${consume?.status ?? '未知状态'}，结果不完整：${specLabel(relation.consume)}`;
            } else {
              const produceAgain = await runSpec('往返后（produce）', relation.produce);
              if (produceAgain?.error) {
                run.error = `二次 produce 请求失败：${specLabel(relation.produce)} → ${produceAgain.error}`;
              } else if (!ok2xx(produceAgain)) {
                run.error = `二次 produce 请求返回 ${produceAgain?.status ?? '未知状态'}，结果不完整：${specLabel(relation.produce)}`;
              } else {
                run.produce = produce;
                run.consume = consume;
                run.produceAgain = produceAgain;
              }
            }
          }
        }
      } else {
        run.error = `不支持的变形关系类型：${relation.type}`;
      }
    } catch (error) {
      run.error = `变形关系执行异常：${(error as Error).message ?? String(error)}`;
    }
  }

  return { run: { templateIndex: 0, relations }, steps };
}
