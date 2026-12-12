// 场景与项目类型校验：场景名、动作/检查/模板装配与适配器必填场景。
import type {
  ProjectType,
  SceneConfig,
} from '../types.js';
import { ConfigError, isObject, asObject, asString } from './primitives.js';
import { parseAction, parseCheck, parseTemplate } from './actions.js';

export function validateSceneName(name: string): void {
  if (!name || name === '.' || name === '..' || /[\\/]/.test(name)) {
    throw new ConfigError(`场景名不合法：${name}`);
  }
}

export function parseScene(raw: unknown, index: number): SceneConfig {
  const label = `scenes[${index}]`;
  const obj = asObject(raw, label);
  const name = asString(obj.name, `${label}.name`);
  validateSceneName(name);
  const actionsRaw = obj.actions === undefined ? [] : obj.actions;
  const checksRaw = obj.checks === undefined ? [] : obj.checks;
  const templatesRaw = obj.templates === undefined ? [] : obj.templates;
  if (!Array.isArray(actionsRaw)) throw new ConfigError(`${label}.actions 必须是数组`);
  if (!Array.isArray(checksRaw)) throw new ConfigError(`${label}.checks 必须是数组`);
  if (!Array.isArray(templatesRaw)) throw new ConfigError(`${label}.templates 必须是数组`);
  return {
    name,
    actions: actionsRaw.map((item, i) => parseAction(item, i)),
    checks: checksRaw.map((item, i) => parseCheck(item, i)),
    ...(templatesRaw.length > 0
      ? { templates: templatesRaw.map((item, i) => parseTemplate(item, i)) }
      : {}),
  };
}

export const BROWSER_TYPES: ProjectType[] = ['web', 'game2d', 'game3d'];

export const TYPE_ALIASES: Record<string, ProjectType> = {
  web: 'web',
  api: 'api',
  cli: 'cli',
  desktop: 'desktop',
  game2d: 'game2d',
  'game-2d': 'game2d',
  game3d: 'game3d',
  'game-3d': 'game3d',
  library: 'library',
  perf: 'perf',
  embedded: 'embedded',
};

export function projectTypeFromString(raw: string, label: string): ProjectType {
  const type = TYPE_ALIASES[raw.toLowerCase()];
  if (!type) {
    throw new ConfigError(
      `${label} 只支持 web、api、cli、desktop、game2d（game-2d）、game3d（game-3d）、library、perf、embedded，当前为 ${raw}`,
    );
  }
  return type;
}

export function rawSection(raw: unknown, key: string): unknown {
  return isObject(raw) ? raw[key] : undefined;
}

export function validateTemplateScenes(type: ProjectType, scenes: SceneConfig[]): void {
  for (const scene of scenes) {
    const templates = scene.templates ?? [];
    if (templates.length === 0) continue;
    if (type !== 'api' && type !== 'cli') {
      throw new ConfigError(
        `场景「${scene.name}」声明了 templates，仅 api / cli 适配器支持（当前 type: ${type}）`,
      );
    }
    templates.forEach((template, index) => {
      const where = `场景「${scene.name}」的模板 ${index + 1}`;
      if (type === 'cli' && template.kind !== 'state_machine') {
        throw new ConfigError(`${where}（${template.kind}）不支持 cli 适配器；cli 仅支持 state_machine（source: stdout）`);
      }
      if (template.kind === 'state_machine') {
        if (type === 'cli' && template.source === 'body') {
          throw new ConfigError(`${where} 的 state_machine.source 在 cli 适配器只能是 stdout`);
        }
        if (type === 'api' && template.source === 'stdout') {
          throw new ConfigError(`${where} 的 state_machine.source 在 api 适配器只能是 body`);
        }
      }
    });
  }
}

export function validateAdapterScenes(type: ProjectType, scenes: SceneConfig[]): void {
  const isBrowser = BROWSER_TYPES.includes(type);
  validateTemplateScenes(type, scenes);
  for (const scene of scenes) {
    scene.actions.forEach((action, index) => {
      const where = `场景「${scene.name}」的动作 ${index + 1}`;
      if (isBrowser) {
        if (action.kind === 'request') {
          throw new ConfigError(`${where} 是 request 动作，仅 api 适配器支持（当前 type: ${type}）`);
        }
        if (action.kind === 'exec') {
          throw new ConfigError(`${where} 是 exec 动作，仅 cli 适配器支持（当前 type: ${type}）`);
        }
        if (action.kind === 'library_run') {
          throw new ConfigError(`${where} 是 library_run 动作，仅 library 适配器支持（当前 type: ${type}）`);
        }
        if (action.kind === 'load') {
          throw new ConfigError(`${where} 是 load 动作，仅 perf 适配器支持（当前 type: ${type}）`);
        }
        if (action.kind === 'frame') {
          throw new ConfigError(`${where} 是 frame 动作，仅 embedded 适配器支持（当前 type: ${type}）`);
        }
        if (action.kind === 'hil_power' || action.kind === 'hil_firmware') {
          throw new ConfigError(`${where} 是 ${action.kind} 动作，仅 embedded.mode=hil 支持（当前 type: ${type}）`);
        }
        return;
      }
      if (type === 'desktop') {
        const allowed = ['wait', 'screenshot', 'click', 'fill', 'press'];
        if (!allowed.includes(action.kind)) {
          throw new ConfigError(
            `${where} 是 ${action.kind} 动作，desktop 适配器仅支持 wait / screenshot / click / fill / press（控件名）`,
          );
        }
        return;
      }
      if (type === 'api' && action.kind !== 'request' && action.kind !== 'wait') {
        throw new ConfigError(`${where} 不属于 api 适配器（仅支持 request / wait）`);
      }
      if (type === 'cli' && action.kind !== 'exec' && action.kind !== 'wait') {
        throw new ConfigError(`${where} 不属于 cli 适配器（仅支持 exec / wait）`);
      }
      if (type === 'library' && action.kind !== 'library_run' && action.kind !== 'wait') {
        throw new ConfigError(`${where} 不属于 library 适配器（仅支持 library_run / wait）`);
      }
      if (type === 'perf' && action.kind !== 'load' && action.kind !== 'wait') {
        throw new ConfigError(`${where} 不属于 perf 适配器（仅支持 load / wait）`);
      }
      if (type === 'embedded'
        && action.kind !== 'frame'
        && action.kind !== 'wait'
        && action.kind !== 'hil_power'
        && action.kind !== 'hil_firmware') {
        throw new ConfigError(`${where} 不属于 embedded 适配器（仅支持 frame / hil_power / hil_firmware / wait）`);
      }
    });
    scene.checks.forEach((check, index) => {
      const where = `场景「${scene.name}」的检查项 ${index + 1}`;
      if (isBrowser) {
        if (check.type === 'protocol' || check.type === 'metric') {
          throw new ConfigError(`${where} 使用 ${check.type} 检查，仅 api/cli/library/perf/embedded 适配器支持（当前 type: ${type}）`);
        }
        return;
      }
      if (type === 'desktop') {
        if (check.type === 'probe' || check.type === 'protocol' || check.type === 'metric') {
          throw new ConfigError(`${where} 使用 ${check.type} 检查，desktop 适配器不支持（可用 deterministic / vision / subjective）`);
        }
        if (check.type === 'deterministic' && !check.expr) {
          throw new ConfigError(`${where} 的 deterministic 检查必须提供 expr 表达式（可使用 window / process / control() / logText() 等）`);
        }
        return;
      }
      if (check.type === 'vision' || check.type === 'probe') {
        throw new ConfigError(`${where} 使用 ${check.type} 检查，${type} 适配器不支持（需要页面或引擎探针）`);
      }
      if (
        (check.type === 'deterministic' || check.type === 'protocol' || check.type === 'metric')
        && !check.expr
      ) {
        throw new ConfigError(`${where} 的 ${check.type} 检查必须提供 expr 表达式`);
      }
    });
  }
}
