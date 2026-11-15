import vm from 'node:vm';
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
  try {
    const context = vm.createContext(snapshot as Record<string, unknown>);
    const value = vm.runInContext(`(${expression})`, context, { timeout: 1000 });
    let preview: string;
    try {
      preview = typeof value === 'string' ? value : JSON.stringify(value);
    } catch {
      preview = String(value);
    }
    return {
      ok: Boolean(value),
      detail: `${Boolean(value) ? '通过' : '失败'}，返回值：${truncate(String(preview), 240)}`,
    };
  } catch (error) {
    return {
      ok: false,
      detail: `探针表达式执行出错：${truncate((error as Error).message, 240)}`,
    };
  }
}
