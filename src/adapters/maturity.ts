import type { AdapterId, AdapterMaturity } from '../types.js';

/**
 * 适配器成熟度声明（运行时值放这里，`types.ts` 保持纯类型、不产生 JS）。
 *
 * - stable：有真实环境 CI 验收与契约测试，结论可作为发布门禁依据。
 * - beta：主链路可用，但环境差异/资源争抢可能影响稳定性，结论需人工复核。
 * - experimental：能力已交付但缺稳定环境或外部依赖，不计入深度分。
 */
export const ADAPTER_MATURITY: Record<AdapterId, AdapterMaturity> = {
  web: 'stable',
  api: 'stable',
  cli: 'stable',
  library: 'stable',
  desktop: 'beta',
  perf: 'beta',
  embedded: 'beta',
  game2d: 'experimental',
  game3d: 'experimental',
};

export const ADAPTER_MATURITY_LABELS: Record<AdapterMaturity, string> = {
  stable: '稳定',
  beta: '测试中',
  experimental: '实验性',
};

export function adapterMaturityLabel(maturity: AdapterMaturity): string {
  return ADAPTER_MATURITY_LABELS[maturity];
}
