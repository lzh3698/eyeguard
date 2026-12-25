// E-104 游戏客观预言机：浏览器注入 gameOracle（帧时序、资源加载、导航可达性）。
// 仅基于真实 rAF 采样、performance 资源条目与页面声明的导航图；缺少证据时不通过。
export const GAME_ORACLES_BOUNDARY = '游戏预言机只判断可客观测量的帧间隔、资源加载与导航图可达性；缺少 rAF/资源条目/导航图证据时明确失败，不冒充已通过或替代真实引擎/设备验证。';

function browserGameOracles(): void {
  const describe = (value: unknown): string => {
    try { return typeof value === 'string' ? value : JSON.stringify(value); } catch { return String(value); }
  };
  const toId = (value: unknown): string => {
    if (typeof value === 'string') return value;
    if (value && typeof value === 'object' && typeof (value as { id?: unknown }).id === 'string') return (value as { id: string }).id;
    return String(value);
  };
  const reachability = (graph: {
    nodes?: unknown;
    edges?: unknown;
    start?: unknown;
    targets?: unknown;
  }, options: { start?: string; targets?: string[] } = {}) => {
    const issues: string[] = [];
    if (!graph || !Array.isArray(graph.nodes) || !Array.isArray(graph.edges)) {
      return { ok: false, issues: ['缺少导航图证据（nodes/edges），不能声称导航可达'], visited: [], checked: 0 };
    }
    const nodes = graph.nodes.map(toId);
    const start = options.start ?? (typeof graph.start === 'string' ? graph.start : nodes[0]);
    const targets = options.targets ?? (Array.isArray(graph.targets) ? graph.targets.map(String) : []);
    if (!start || !nodes.includes(start)) issues.push(`起点不在导航图中：${String(start)}`);
    const adjacency = new Map<string, string[]>();
    for (const node of nodes) adjacency.set(node, []);
    for (const edge of graph.edges) {
      if (!Array.isArray(edge) || edge.length !== 2) {
        issues.push(`导航边格式无效：${describe(edge)}`);
        continue;
      }
      const from = toId(edge[0]);
      const to = toId(edge[1]);
      if (!adjacency.has(from) || !adjacency.has(to)) {
        issues.push(`导航边引用未知节点：${from}->${to}`);
        continue;
      }
      adjacency.get(from)!.push(to);
      adjacency.get(to)!.push(from);
    }
    const visited = new Set<string>();
    if (start && adjacency.has(start)) {
      const queue = [start];
      visited.add(start);
      while (queue.length > 0) {
        const current = queue.shift()!;
        for (const next of adjacency.get(current) ?? []) {
          if (!visited.has(next)) {
            visited.add(next);
            queue.push(next);
          }
        }
      }
    }
    const unreachable = targets.filter((target) => !visited.has(target));
    for (const target of unreachable) issues.push(`目标不可达：${target}`);
    if (targets.length === 0) issues.push('未声明任何可达性目标节点');
    return { ok: issues.length === 0, issues, visited: [...visited], checked: targets.length };
  };

  const frameTiming = (options: { frames?: number; maxGapMs?: number; minFps?: number } = {}) => new Promise((resolve) => {
    const frames = Math.max(2, Math.min(240, Number(options.frames ?? 30) || 30));
    const maxGapMs = Number(options.maxGapMs ?? 100);
    const minFps = options.minFps;
    const gaps: number[] = [];
    let previous = 0;
    let count = 0;
    let lastTime = 0;
    const nowFn = () => (typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now());
    const tick = (timestamp: number) => {
      const now = typeof timestamp === 'number' ? timestamp : nowFn();
      if (previous !== 0) gaps.push(Math.max(0, now - previous));
      previous = now;
      lastTime = now;
      count += 1;
      if (count < frames) {
        if (typeof requestAnimationFrame === 'function') requestAnimationFrame(tick);
        else setTimeout(() => tick(nowFn()), 16);
        return;
      }
      const sorted = [...gaps].sort((a, b) => a - b);
      const maxGap = sorted.length > 0 ? sorted[sorted.length - 1]! : 0;
      const p95Gap = sorted.length > 0 ? sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))]! : 0;
      const total = gaps.reduce((sum, gap) => sum + gap, 0);
      const avgFps = total > 0 ? ((gaps.length * 1000) / total) : 0;
      const issues: string[] = [];
      if (gaps.length < frames - 1) issues.push(`帧样本不足：${gaps.length}/${frames - 1}`);
      if (Number.isFinite(maxGapMs) && maxGap > maxGapMs) issues.push(`最大帧间隔 ${Math.round(maxGap)}ms 超过上限 ${maxGapMs}ms`);
      if (minFps !== undefined && avgFps < minFps) issues.push(`平均帧率 ${avgFps.toFixed(1)}fps 低于下限 ${minFps}fps`);
      resolve({
        ok: issues.length === 0,
        issues,
        stats: { frames: count, maxGapMs: Math.round(maxGap * 100) / 100, p95GapMs: Math.round(p95Gap * 100) / 100, avgFps: Math.round(avgFps * 100) / 100, lastTime },
      });
    };
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(tick);
    else tick(0);
  });

  const resourceLoaded = (expected: string[]) => {
    const list = Array.isArray(expected) ? expected.filter((item) => typeof item === 'string' && item.trim()) : [];
    if (list.length === 0) return { ok: false, issues: ['未声明任何期望加载的资源'], loaded: [] };
    const entries = typeof performance !== 'undefined' && typeof performance.getEntriesByType === 'function'
      ? performance.getEntriesByType('resource').map((entry) => String((entry as PerformanceResourceTiming).name ?? ''))
      : [];
    const missing = list.filter((item) => !entries.some((name) => name.includes(item)));
    return {
      ok: missing.length === 0,
      issues: missing.map((item) => `资源未加载：${item}`),
      loaded: entries,
      checked: list.length,
    };
  };

  const navigationReachable = (options: { start?: string; targets?: string[]; graph?: unknown } = {}) => {
    const graph = options.graph !== undefined
      ? options.graph as { nodes?: unknown; edges?: unknown; start?: unknown; targets?: unknown }
      : (globalThis as unknown as { __eyeguardNav?: { nodes?: unknown; edges?: unknown; start?: unknown; targets?: unknown } }).__eyeguardNav;
    return reachability(graph ?? {}, options);
  };

  (globalThis as unknown as { gameOracle: Record<string, unknown> }).gameOracle = {
    require: (result: { ok?: boolean; issues?: string[] } | null | undefined): boolean => {
      if (!result || result.ok !== true) {
        throw new Error(Array.isArray(result?.issues) && result.issues.length > 0 ? result.issues.join('；') : 'oracle 未通过或缺少结果');
      }
      return true;
    },
    frameTiming,
    frameTimingOk: (options: { frames?: number; maxGapMs?: number; minFps?: number } = {}) => frameTiming(options).then((result: unknown) => Boolean((result as { ok?: boolean })?.ok)),
    resourceLoaded,
    resourceLoadedOk: (expected: string[]) => resourceLoaded(expected).ok,
    navigationReachable,
    navigationReachableOk: (options: { start?: string; targets?: string[]; graph?: unknown } = {}) => navigationReachable(options).ok,
  };
}

export const GAME_ORACLES_SOURCE = `(${browserGameOracles.toString()})();`;
