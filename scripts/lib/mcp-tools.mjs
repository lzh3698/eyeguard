// MCP 工具清单的验收基准：新增或删除工具时只改这里，7 个套件共用。
// 与 src/mcp/server.ts 的 registerTool 注册保持同步，清单按字典序排列。
export const EXPECTED_MCP_TOOLS = [
  'approve_baseline',
  'approve_perf_baseline',
  'baseline_impact',
  'get_report',
  'get_strategy',
  'get_trend',
  'list_adapters',
  'list_baselines',
  'list_bug_history',
  'list_causal_hypotheses',
  'list_projects',
  'run_check',
  'run_explore',
  'run_security_review',
  'triage_review',
];
