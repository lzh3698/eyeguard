import type { Page } from 'playwright';
import type { FindingSource, IssueSeverity } from '../types.js';

export interface InvariantViolation {
  check: string;
  source: FindingSource;
  type: string;
  severity: IssueSeverity;
  description: string;
  suggestion?: string;
}

async function evaluateExpression(page: Page, source: string): Promise<unknown> {
  const trimmed = source.trim();
  const expression = trimmed.startsWith('()') || /^(async\s+)?function\b/.test(trimmed)
    ? `(${trimmed})()`
    : `(() => (${trimmed}))()`;
  return page.evaluate(expression);
}

export async function evaluateInvariants(
  page: Page,
  checks: string[],
): Promise<InvariantViolation[]> {
  const violations: InvariantViolation[] = [];

  for (const check of checks) {
    if (check === 'no_horizontal_overflow') {
      const dims = await page.evaluate(() => ({
        scrollWidth: document.documentElement.scrollWidth,
        bodyWidth: document.body.scrollWidth,
        innerWidth: window.innerWidth,
      }));
      if (dims.scrollWidth > dims.innerWidth + 1 || dims.bodyWidth > dims.innerWidth + 1) {
        violations.push({
          check,
          source: 'invariant',
          type: 'horizontal_overflow',
          severity: 'high',
          description: `页面出现横向溢出：scrollWidth ${Math.max(dims.scrollWidth, dims.bodyWidth)}px > 视口 ${dims.innerWidth}px`,
          suggestion: '检查固定宽度元素、绝对定位元素或未换行的长文本',
        });
      }
      continue;
    }

    const source = check.startsWith('expr:') ? check.slice(5) : check;
    try {
      const value = await evaluateExpression(page, source);
      if (value !== true) {
        violations.push({
          check,
          source: 'invariant',
          type: 'invariant_failed',
          severity: 'high',
          description: `不变式未满足：${check}（结果：${JSON.stringify(value) ?? String(value)}）`,
        });
      }
    } catch (error) {
      violations.push({
        check,
        source: 'autonomous',
        type: 'invariant_error',
        severity: 'medium',
        description: `不变式执行失败：${check}（${(error as Error).message.slice(0, 200)}）`,
      });
    }
  }

  return violations;
}
