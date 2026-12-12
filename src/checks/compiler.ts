import type { CompiledCheck, SceneConfig } from '../types.js';

function matchPhrase(text: string): 'console_errors_absent' | 'no_network_failures' | null {
  const normalized = text.trim().toLowerCase().replace(/\s+/g, ' ');
  if (
    /^(无|没有)\s*(控制台)?\s*(error|错误|报错)$/.test(normalized) ||
    /控制台(无|没有)\s*(error|错误|报错)/.test(normalized) ||
    /no console errors?/.test(normalized)
  ) {
    return 'console_errors_absent';
  }
  if (
    /(?:无|没有|不应|不得|不能|禁止|避免)[^\n]{0,8}(?:资源|请求)?\s*404/.test(normalized) ||
    /(?:资源|请求)\s*404[^\n]{0,4}(?:不应|不得|不能|禁止|避免|错误|失败)/.test(normalized) ||
    /no 404/.test(normalized)
  ) {
    return 'no_network_failures';
  }
  return null;
}

export function compileScene(scene: SceneConfig): CompiledCheck[] {
  const compiled: CompiledCheck[] = [];

  scene.checks.forEach((check, index) => {
    const id = `c${index + 1}`;
    const declaredType = check.type;
    const description = check.description
      ?? check.text
      ?? check.expr
      ?? `${declaredType ?? '未声明类型'} 检查项`;

    if (declaredType === 'vision') {
      if (!check.text) {
        compiled.push({
          id,
          source: 'check',
          type: 'uncompiled',
          kind: 'uncompiled',
          description,
          reason: 'vision 检查项缺少 text 描述',
        });
        return;
      }
      compiled.push({
        id,
        source: 'check',
        type: 'vision',
        kind: 'vision_pending',
        description: check.text,
      });
      return;
    }

    if (declaredType === 'probe') {
      if (!check.expr) {
        compiled.push({
          id,
          source: 'check',
          type: 'uncompiled',
          kind: 'uncompiled',
          description,
          reason: 'probe 检查项缺少 expr 表达式',
        });
        return;
      }
      compiled.push({
        id,
        source: 'check',
        type: 'probe',
        kind: 'probe_expr',
        description,
        expr: check.expr,
      });
      return;
    }

    if (declaredType === 'subjective') {
      if (!check.text) {
        compiled.push({
          id,
          source: 'check',
          type: 'uncompiled',
          kind: 'uncompiled',
          description,
          reason: 'subjective 检查项缺少 text 描述',
        });
        return;
      }
      compiled.push({
        id,
        source: 'check',
        type: 'subjective',
        kind: 'subjective_manual',
        description: check.text,
      });
      return;
    }

    if (
      declaredType === 'deterministic'
      || declaredType === 'protocol'
      || declaredType === 'metric'
      || (declaredType === undefined && check.expr)
    ) {
      if (check.expr) {
        compiled.push({
          id,
          source: 'check',
          type: declaredType === 'protocol' || declaredType === 'metric'
            ? declaredType
            : 'deterministic',
          kind: 'expr',
          description,
          expr: check.expr,
        });
        return;
      }
      if (check.text && (declaredType === undefined || declaredType === 'deterministic')) {
        const phrase = matchPhrase(check.text);
        if (phrase) {
          compiled.push({
            id,
            source: 'check',
            type: 'deterministic',
            kind: phrase,
            description: check.text,
          });
          return;
        }
      }
      compiled.push({
        id,
        source: 'check',
        type: 'uncompiled',
        kind: 'uncompiled',
        description,
        reason: declaredType === 'protocol' || declaredType === 'metric'
          ? `${declaredType} 检查项缺少 expr 表达式`
          : '无法把该检查项编译为确定性断言（缺少 expr，且不在内置短语表内）',
      });
      return;
    }

    compiled.push({
      id,
      source: 'check',
      type: 'uncompiled',
      kind: 'uncompiled',
      description,
      reason: declaredType
        ? `未知检查项类型：${declaredType}`
        : '缺少检查项类型与 expr',
    });
  });

  scene.actions.forEach((action, index) => {
    if (action.kind !== 'assert') return;
    const id = `a${index + 1}`;
    const phrase = matchPhrase(action.text);
    if (phrase) {
      compiled.push({
        id,
        source: 'action',
        type: 'deterministic',
        kind: phrase,
        description: action.text,
      });
    } else {
      compiled.push({
        id,
        source: 'action',
        type: 'uncompiled',
        kind: 'uncompiled',
        description: action.text,
        reason: '无法把该 assert 动作编译为确定性断言',
      });
    }
  });

  scene.actions.forEach((action, index) => {
    if (action.kind !== 'unsupported') return;
    compiled.push({
      id: `a${index + 1}`,
      source: 'action',
      type: 'uncompiled',
      kind: 'uncompiled',
      description: `动作 ${index + 1}：${action.reason}`,
      reason: action.reason,
    });
  });

  return compiled;
}
