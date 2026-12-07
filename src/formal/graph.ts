import type { FormalStateMachineModel, StateMachineAnalysis } from './types.js';

/**
 * 对状态机转移图做确定性分析。TLC 负责验证可达状态空间与死锁，
 * 这里补足 TLC 不直接报告的结构问题：不可达状态、非确定性转移、
 * 无法到达终态的环（活锁）以及未声明的初始/终态。
 */
export function analyzeStateMachine(model: FormalStateMachineModel): StateMachineAnalysis {
  if (model.transitions.length === 0) {
    throw new Error(`状态机「${model.name}」没有声明任何转移，无法建立形式化模型`);
  }

  const stateSet = new Set<string>();
  for (const [from, to] of model.transitions) {
    stateSet.add(from);
    stateSet.add(to);
  }
  if (model.initial) stateSet.add(model.initial);
  for (const state of model.terminal ?? []) stateSet.add(state);
  const states = [...stateSet].sort();

  let initial = model.initial;
  const initialInferred = initial === undefined;
  if (initial === undefined) initial = model.transitions[0]![0];

  const outgoing = new Map<string, string[]>();
  for (const state of states) outgoing.set(state, []);
  for (const [from, to] of model.transitions) {
    const targets = outgoing.get(from)!;
    if (!targets.includes(to)) targets.push(to);
  }

  let terminals: string[];
  const terminalInferred = !model.terminal || model.terminal.length === 0;
  if (!terminalInferred) {
    terminals = [...new Set(model.terminal!)].sort();
  } else {
    terminals = states.filter((state) => (outgoing.get(state) ?? []).length === 0);
  }
  const terminalSet = new Set(terminals);

  const reachableSet = new Set<string>();
  const queue: string[] = [initial];
  while (queue.length > 0) {
    const state = queue.shift()!;
    if (reachableSet.has(state)) continue;
    reachableSet.add(state);
    for (const target of outgoing.get(state) ?? []) {
      if (!reachableSet.has(target)) queue.push(target);
    }
  }
  const reachable = states.filter((state) => reachableSet.has(state));
  const unreachable = states.filter((state) => !reachableSet.has(state));

  const deadlocks = terminalInferred
    ? []
    : states.filter(
      (state) => reachableSet.has(state)
        && !terminalSet.has(state)
        && (outgoing.get(state) ?? []).length === 0,
    );

  const nondeterministic = states
    .filter((state) => (outgoing.get(state) ?? []).length > 1)
    .map((state) => ({ state, targets: [...(outgoing.get(state) ?? [])].sort() }));

  const reverse = new Map<string, string[]>();
  for (const state of states) reverse.set(state, []);
  for (const [from, to] of model.transitions) reverse.get(to)!.push(from);

  const canReachTerminal = new Set<string>();
  const reverseQueue = [...terminals];
  while (reverseQueue.length > 0) {
    const state = reverseQueue.shift()!;
    if (canReachTerminal.has(state)) continue;
    canReachTerminal.add(state);
    for (const previous of reverse.get(state) ?? []) {
      if (!canReachTerminal.has(previous)) reverseQueue.push(previous);
    }
  }
  const livelocks = states.filter(
    (state) => reachableSet.has(state) && !canReachTerminal.has(state),
  );

  const notes: string[] = [];
  const reviewReasons: string[] = [];
  if (initialInferred) {
    const note = `未声明 initial，按首条转移的起点「${initial}」推断`;
    notes.push(note);
    reviewReasons.push(note);
  }
  if (terminalInferred) {
    const note = terminals.length > 0
      ? `未声明 terminal，按无出边状态推断：${terminals.join('、')}`
      : '未声明 terminal，且没有无出边状态可推断为终态';
    notes.push(note);
    reviewReasons.push(note);
  }
  if (unreachable.length > 0) {
    const note = `存在从初始状态不可达的声明状态：${unreachable.join('、')}`;
    notes.push(note);
    reviewReasons.push(note);
  }
  if (nondeterministic.length > 0) {
    const sample = nondeterministic
      .slice(0, 5)
      .map((entry) => `${entry.state} → {${entry.targets.join('、')}}`)
      .join('；');
    const note = `存在同一状态的多目标转移（需确认是否为合法分支）：${sample}`;
    notes.push(note);
    reviewReasons.push(note);
  }
  if (livelocks.length > 0) {
    const note = `存在无法到达任何终态的可达状态（可能活锁）：${livelocks.join('、')}`;
    notes.push(note);
    reviewReasons.push(note);
  }

  return {
    states,
    initial,
    initialInferred,
    terminals,
    terminalInferred,
    reachable,
    unreachable,
    deadlocks,
    nondeterministic,
    livelocks,
    notes,
    reviewReasons,
  };
}
