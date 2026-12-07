import { analyzeStateMachine } from './graph.js';
import type { FormalStateMachineModel, GeneratedTla } from './types.js';

function tlaString(value: string): string {
  if (/[\u0000-\u001f"\\]/.test(value)) {
    throw new Error(
      `状态名「${value}」包含 TLA+ 字符串不支持的字符（双引号、反斜杠、换行或控制字符）`,
    );
  }
  return `"${value}"`;
}

export function sanitizeModuleName(name: string): string {
  const cleaned = name
    .replace(/[^A-Za-z0-9_]/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '');
  const base = cleaned.length > 0 ? cleaned : 'StateMachine';
  const withPrefix = /^[A-Za-z]/.test(base) ? base : `M_${base}`;
  return withPrefix.slice(0, 80);
}

/**
 * 从现有的 state_machine 契约生成 TLA+ 模型。
 *
 * 终态通过 `state \in Terminal /\ UNCHANGED state` 显式允许停驻，
 * 因此 TLC 报告的死锁一定是「非终态没有出边」；终态未声明时由
 * 无出边状态推断（分析结果会记为 needs_review，提示补声明）。
 */
export function generateStateMachineTla(
  model: FormalStateMachineModel,
  moduleName: string = sanitizeModuleName(model.name),
): GeneratedTla {
  const analysis = analyzeStateMachine(model);
  const transitions: Array<[string, string]> = [];
  const seen = new Set<string>();
  for (const [from, to] of model.transitions) {
    const key = `${from}\u0000${to}`;
    if (seen.has(key)) continue;
    seen.add(key);
    transitions.push([from, to]);
  }

  const transitionLines = transitions
    .map(([from, to]) => `  \\/ state = ${tlaString(from)} /\\ state' = ${tlaString(to)}`)
    .join('\n');
  const terminalLine = '  \\/ state \\in Terminal /\\ UNCHANGED state';

  const spec = `---- MODULE ${moduleName} ----
\\* 由 EyeGuard OPT-L2-3 从 state_machine 契约生成。
\\* 只验证声明的有限转移模型，不证明实现代码与模型一致。
EXTENDS Naturals, FiniteSets

States == {${analysis.states.map(tlaString).join(', ')}}
Initial == ${tlaString(analysis.initial)}
Terminal == {${analysis.terminals.map(tlaString).join(', ')}}

VARIABLES state

Init == state = Initial

Next ==
${transitionLines}
${terminalLine}

Spec == Init /\\ [][Next]_state

TypeOK == state \\in States

====
`;

  const config = `SPECIFICATION Spec
INVARIANT TypeOK
`;

  return { moduleName, spec, config, analysis, model };
}
