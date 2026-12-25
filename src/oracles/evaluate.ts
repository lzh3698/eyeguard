// E-103 预言机关系结果映射为模板检查项：fail 附最小反例，证据不足/无 oracle 为 unknown 转人工。
import type { CheckResult } from '../types.js';
import type { MetamorphicRelationRun } from '../adapters/metamorphic.js';
import { truncate } from '../util.js';
import { isOracleRelationType, type OracleRelationType } from './types.js';

const ORACLE_LABELS: Record<OracleRelationType, string> = {
  permission_escalation: '权限越权预言机：低权限尝试必须被拒绝且高权限对照成功',
  error_contract: '错误码契约预言机：错误场景状态码与错误字段符合约定',
  pagination_order: '分页/排序/边界预言机：跨页唯一、排序一致、页大小与总量满足边界',
  concurrency_race: '并发竞态预言机：并发请求后终态满足声明不变量',
  retry_timeout: '重试/超时/取消预言机：步骤状态码、时序界与响应字段满足约定',
};

export function evaluateOracleRelation(
  run: MetamorphicRelationRun,
  templateIndex: number,
): CheckResult | undefined {
  if (!isOracleRelationType(run.type)) return undefined;
  const description = run.relation.description ?? ORACLE_LABELS[run.type];
  const id = `tpl-${templateIndex}-oracle-${run.relationIndex}-${run.type}`;
  const base = {
    id,
    source: 'template' as const,
    type: 'deterministic' as const,
    kind: 'metamorphic' as const,
    description,
  };
  if (run.error) {
    return { ...base, status: 'unknown', detail: truncate(run.error, 600) };
  }
  const outcome = run.oracle;
  if (!outcome) {
    return { ...base, status: 'unknown', detail: '缺少 oracle 执行结果，无法判定，转人工复核' };
  }
  const status = outcome.status === 'pass' ? 'pass' : outcome.status === 'fail' ? 'fail' : 'unknown';
  const counterexample = outcome.counterexample
    ? `；最小反例：${JSON.stringify(outcome.counterexample)}`
    : '';
  return {
    ...base,
    status,
    detail: truncate(`${outcome.detail}${counterexample}`, 600),
  };
}