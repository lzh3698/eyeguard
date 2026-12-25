import { evaluateAdapterValue } from '../adapters/evaluate.js';
import { buildProbeOracle } from '../oracles/domain.js';
import { truncate } from '../util.js';

export interface ProbeEvaluation {
  ok: boolean;
  detail: string;
}

export function evaluateProbeExpr(expression: string, snapshot: unknown): ProbeEvaluation {
  if (snapshot === undefined) {
    return {
      ok: false,
      detail: '没有可用的探针快照；请在场景 actions 中先执行 probe 动作',
    };
  }
  if (typeof snapshot !== 'object' || snapshot === null) {
    return { ok: false, detail: '探针快照不是对象，无法执行检查' };
  }
  const evaluation = evaluateAdapterValue(expression, {
    ...(snapshot as Record<string, unknown>),
    domainOracle: buildProbeOracle(snapshot),
  });
  if (!evaluation.ok) {
    return {
      ok: false,
      detail: `探针表达式执行出错：${truncate(evaluation.error ?? '未知错误', 240)}`,
    };
  }
  let preview: string;
  try {
    preview = typeof evaluation.value === 'string' ? evaluation.value : JSON.stringify(evaluation.value);
  } catch {
    preview = String(evaluation.value);
  }
  return {
    ok: Boolean(evaluation.value),
    detail: `${Boolean(evaluation.value) ? '通过' : '失败'}，返回值：${truncate(String(preview), 240)}`,
  };
}
