// E-001 内置项目类型审查清单模板：按适配器能力给出最小完备审查项，可由 requirements 按 id 覆盖或标记不适用。
import type { ProjectType } from '../types.js';
import type { ReviewCoverageRequirementConfig } from './types.js';

function item(
  id: string,
  description: string,
  category: string,
  checkTypes: ReviewCoverageRequirementConfig['checkTypes'],
): ReviewCoverageRequirementConfig {
  return {
    id,
    description,
    category,
    scenes: [],
    checkTypes: [...checkTypes],
    checks: [],
    notApplicable: false,
  };
}

const TEMPLATES: Record<ProjectType, ReviewCoverageRequirementConfig[]> = {
  web: [
    item('TPL-WEB-FUNCTIONAL', '页面功能与交互确定性检查', 'functional', ['deterministic']),
    item('TPL-WEB-VISUAL', '客观视觉/界面检查（不含纯审美）', 'visual', ['vision']),
  ],
  api: [
    item('TPL-API-CONTRACT', '接口协议与状态码契约检查', 'contract', ['protocol']),
    item('TPL-API-BEHAVIOR', '接口业务语义与数据结构断言', 'functional', ['deterministic']),
    item('TPL-API-PERFORMANCE', '接口延迟与性能指标检查', 'performance', ['metric']),
  ],
  cli: [
    item('TPL-CLI-BEHAVIOR', '命令行为、退出码与文件副作用检查', 'functional', ['deterministic']),
    item('TPL-CLI-OUTPUT', '标准输出/错误与变更文件协议检查', 'contract', ['protocol']),
    item('TPL-CLI-PERFORMANCE', '命令耗时性能指标检查', 'performance', ['metric']),
  ],
  desktop: [
    item('TPL-DESKTOP-BEHAVIOR', '桌面控件行为与窗口状态检查', 'functional', ['deterministic']),
    item('TPL-DESKTOP-VISUAL', '桌面客观视觉/界面检查（不含纯审美）', 'visual', ['vision']),
  ],
  game2d: [
    item('TPL-GAME2D-BEHAVIOR', '2D 游戏确定性行为与交互检查', 'functional', ['deterministic']),
    item('TPL-GAME2D-PROBE', '2D 引擎探针状态检查', 'probe', ['probe']),
  ],
  game3d: [
    item('TPL-GAME3D-BEHAVIOR', '3D 游戏确定性行为与交互检查', 'functional', ['deterministic']),
    item('TPL-GAME3D-PROBE', '3D 引擎探针状态检查', 'probe', ['probe']),
  ],
  library: [
    item('TPL-LIBRARY-CONTRACT', '库接口协议与报告契约检查', 'contract', ['protocol']),
    item('TPL-LIBRARY-BEHAVIOR', '库行为与断言检查', 'functional', ['deterministic']),
    item('TPL-LIBRARY-PERFORMANCE', '库执行耗时/性能指标检查', 'performance', ['metric']),
  ],
  perf: [
    item('TPL-PERF-METRIC', '压测性能指标阈值检查', 'performance', ['metric']),
    item('TPL-PERF-CONTRACT', '压测协议与指标来源检查', 'contract', ['protocol']),
  ],
  embedded: [
    item('TPL-EMBEDDED-PROTOCOL', '设备协议帧交互检查', 'contract', ['protocol']),
    item('TPL-EMBEDDED-METRIC', '设备时延/吞吐指标检查', 'performance', ['metric']),
    item('TPL-EMBEDDED-BEHAVIOR', '设备状态、日志与确定性行为检查', 'functional', ['deterministic']),
  ],
};

function cloneRequirement(requirement: ReviewCoverageRequirementConfig): ReviewCoverageRequirementConfig {
  return {
    ...requirement,
    scenes: [...requirement.scenes],
    checkTypes: [...requirement.checkTypes],
    checks: [...requirement.checks],
  };
}

export function reviewCoverageTemplateForType(type: ProjectType): ReviewCoverageRequirementConfig[] {
  return (TEMPLATES[type] ?? []).map((requirement) => ({
    ...cloneRequirement(requirement),
    origin: 'template',
    source: `builtin:${type}`,
    paths: [],
  }));
}

export function listReviewCoverageTemplates(): Record<ProjectType, ReviewCoverageRequirementConfig[]> {
  return Object.fromEntries(
    (Object.keys(TEMPLATES) as ProjectType[]).map((type) => [type, reviewCoverageTemplateForType(type)]),
  ) as Record<ProjectType, ReviewCoverageRequirementConfig[]>;
}

/**
 * 合并内置模板与用户 requirements：同 id 的用户配置覆盖模板项，额外用户项追加到末尾。
 * 用户 req 可把模板项改成 not_applicable 或绑定具体检查，不修改模板对象本身。
 */
export function mergeReviewCoverageTemplate(
  type: ProjectType,
  custom: ReviewCoverageRequirementConfig[],
): ReviewCoverageRequirementConfig[] {
  const base = reviewCoverageTemplateForType(type);
  const customById = new Map(custom.map((requirement) => [requirement.id, requirement]));
  const merged = base.map((requirement) => {
    const override = customById.get(requirement.id);
    if (override) {
      customById.delete(requirement.id);
      return cloneRequirement(override);
    }
    return requirement;
  });
  for (const requirement of custom) {
    const remaining = customById.get(requirement.id);
    if (remaining) {
      merged.push(cloneRequirement(remaining));
      customById.delete(requirement.id);
    }
  }
  return merged;
}
