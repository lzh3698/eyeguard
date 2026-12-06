import type { Page } from 'playwright';
import type { CriticDesignRulesConfig, CriticIssue, IssueSeverity } from '../types.js';

const MAX_ISSUES = 24;

export interface RuleCheckOutput {
  issues: CriticIssue[];
  score?: number;
  error?: string;
}

function ruleScore(issues: CriticIssue[]): number {
  const penalty = issues.reduce((sum, issue) => {
    if (issue.severity === 'high') return sum + 1.5;
    if (issue.severity === 'medium') return sum + 0.75;
    return sum + 0.25;
  }, 0);
  return Math.max(1, Math.round((5 - Math.min(4, penalty)) * 10) / 10);
}

export async function checkDesignRules(
  page: Page,
  rules: CriticDesignRulesConfig,
): Promise<RuleCheckOutput> {
  let raw: Array<{
    type: string;
    severity: IssueSeverity;
    description: string;
    evidenceRegion?: string;
    suggestion: string;
  }>;
  try {
    raw = await page.evaluate((config) => {
      const SEVERITY_ORDER: IssueSeverity[] = ['low', 'medium', 'high'];
      const found: Array<{
        type: string;
        severity: IssueSeverity;
        description: string;
        evidenceRegion?: string;
        suggestion: string;
      }> = [];
      const seen = new Set<string>();
      const viewportWidth = window.innerWidth;
      const viewportHeight = window.innerHeight;

      const add = (
        type: string,
        severity: IssueSeverity,
        description: string,
        element: Element,
        suggestion: string,
      ): void => {
        const key = `${type}\0${description}`;
        if (seen.has(key)) return;
        seen.add(key);
        const rect = element.getBoundingClientRect();
        found.push({
          type,
          severity,
          description,
          evidenceRegion: `${Math.round(rect.left)},${Math.round(rect.top)} ${Math.round(rect.width)}x${Math.round(rect.height)}`,
          suggestion,
        });
      };

      const elementName = (element: Element): string => {
        const parts = [element.tagName.toLowerCase()];
        if (element.id) parts.push(`#${element.id}`);
        const className = typeof element.className === 'string'
          ? element.className.trim().split(/\s+/).filter(Boolean).slice(0, 2)
          : [];
        if (className.length > 0) parts.push(`.${className.join('.')}`);
        const text = (element.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 24);
        return text ? `${parts.join('')}（${text}）` : parts.join('');
      };

      const isVisible = (element: Element): boolean => {
        const style = window.getComputedStyle(element);
        if (style.display === 'none' || style.visibility === 'hidden') return false;
        if (Number(style.opacity) < 0.05) return false;
        const rect = element.getBoundingClientRect();
        return rect.width > 0.5 && rect.height > 0.5;
      };

      const isHiddenByAncestor = (element: Element): boolean => {
        let current: Element | null = element;
        while (current) {
          if (current.getAttribute('aria-hidden') === 'true') return true;
          current = current.parentElement;
        }
        return false;
      };

      const interactiveSelector = [
        'button',
        'a[href]',
        'input',
        'select',
        'textarea',
        '[role="button"]',
        '[role="link"]',
        '[role="menuitem"]',
      ].join(',');
      const interactive = Array.from(document.querySelectorAll(interactiveSelector))
        .filter((element) => isVisible(element) && !isHiddenByAncestor(element))
        .slice(0, 120);

      const textElements = Array.from(document.querySelectorAll('body *'))
        .filter((element) => {
          if (element.childElementCount > 0) return false;
          const text = (element.textContent ?? '').trim();
          if (text.length < 2) return false;
          return isVisible(element) && !isHiddenByAncestor(element);
        })
        .slice(0, 300);

      if (config.disallowOverflow) {
        const candidates = Array.from(
          document.querySelectorAll('button,a,input,select,textarea,img,h1,h2,h3,p,[role="button"]'),
        ).slice(0, 500);
        for (const element of candidates) {
          if (!isVisible(element) || isHiddenByAncestor(element)) continue;
          const style = window.getComputedStyle(element);
          if (style.position === 'fixed') continue;
          const rect = element.getBoundingClientRect();
          if (rect.width > viewportWidth * 1.5) continue;
          const overflowRight = rect.right - viewportWidth;
          const overflowLeft = -rect.left;
          if (overflowRight > 2 && rect.left < viewportWidth) {
            add(
              'overflow',
              overflowRight > 24 ? 'high' : 'medium',
              `元素「${elementName(element)}」向右溢出视口 ${Math.round(overflowRight)}px`,
              element,
              '检查该元素的宽度、定位或父容器横向溢出',
            );
          } else if (overflowLeft > 2 && rect.right > 0 && style.position !== 'sticky') {
            add(
              'overflow',
              overflowLeft > 24 ? 'high' : 'medium',
              `元素「${elementName(element)}」向左溢出视口 ${Math.round(overflowLeft)}px`,
              element,
              '检查该元素的定位或父容器宽度',
            );
          }
        }
      }

      if (config.disallowOverlap) {
        const pairs = interactive.slice(0, 80);
        for (let i = 0; i < pairs.length; i += 1) {
          for (let j = i + 1; j < pairs.length; j += 1) {
            const first = pairs[i]!;
            const second = pairs[j]!;
            if (first.contains(second) || second.contains(first)) continue;
            const a = first.getBoundingClientRect();
            const b = second.getBoundingClientRect();
            const width = Math.min(a.right, b.right) - Math.max(a.left, b.left);
            const height = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
            if (width <= 2 || height <= 2) continue;
            const intersection = width * height;
            const smaller = Math.min(a.width * a.height, b.width * b.height);
            if (smaller <= 0 || intersection / smaller < 0.3) continue;
            add(
              'overlap',
              intersection / smaller > 0.6 ? 'high' : 'medium',
              `交互元素「${elementName(first)}」与「${elementName(second)}」重叠`,
              first,
              '检查层级、绝对定位或浮动布局，确保两者都可点击',
            );
          }
        }
      }

      const parseColor = (value: string): [number, number, number, number] | null => {
        const match = value.match(/rgba?\(([^)]+)\)/);
        if (!match) return null;
        const parts = match[1]!.split(',').map((part) => Number(part.trim()));
        if (parts.length < 3 || parts.some((part) => !Number.isFinite(part))) return null;
        return [parts[0]!, parts[1]!, parts[2]!, parts[3] ?? 1];
      };
      const channel = (value: number): number => {
        const normalized = value / 255;
        return normalized <= 0.03928
          ? normalized / 12.92
          : ((normalized + 0.055) / 1.055) ** 2.4;
      };
      const luminance = (color: [number, number, number, number]): number =>
        0.2126 * channel(color[0]) + 0.7152 * channel(color[1]) + 0.0722 * channel(color[2]);
      const blend = (
        foreground: [number, number, number, number],
        background: [number, number, number, number],
      ): [number, number, number, number] => {
        const alpha = foreground[3];
        return [
          foreground[0] * alpha + background[0] * (1 - alpha),
          foreground[1] * alpha + background[1] * (1 - alpha),
          foreground[2] * alpha + background[2] * (1 - alpha),
          1,
        ];
      };
      const backgroundOf = (element: Element): [number, number, number, number] | null => {
        let current: Element | null = element;
        for (let depth = 0; current && depth < 12; depth += 1) {
          const style = window.getComputedStyle(current);
          if (style.backgroundImage !== 'none' && depth > 0) return null;
          const color = parseColor(style.backgroundColor);
          if (color && color[3] > 0.05) return color;
          current = current.parentElement;
        }
        return [255, 255, 255, 1];
      };

      for (const element of textElements.slice(0, 100)) {
        const style = window.getComputedStyle(element);
        if (Number(style.opacity) < 0.5) continue;
        if (element.closest('button:disabled, input:disabled, [aria-disabled="true"]')) continue;
        const fontSize = Number.parseFloat(style.fontSize);
        if (!Number.isFinite(fontSize) || fontSize < 11) continue;
        const color = parseColor(style.color);
        if (!color || color[3] < 0.5) continue;
        const background = backgroundOf(element);
        if (!background) continue;
        const foreground = blend(color, background);
        const light = Math.max(luminance(foreground), luminance(background));
        const dark = Math.min(luminance(foreground), luminance(background));
        const ratio = (light + 0.05) / (dark + 0.05);
        if (ratio >= config.contrastMin) continue;
        add(
          'contrast',
          ratio < 3 ? 'high' : 'medium',
          `元素「${elementName(element)}」文字对比度 ${ratio.toFixed(2)}:1，低于 ${config.contrastMin}:1`,
          element,
          '调整文字色或背景色，确保弱视用户可读',
        );
        if (found.filter((issue) => issue.type === 'contrast').length >= 8) break;
      }

      if (config.minSpacingPx > 0) {
        for (const first of interactive.slice(0, 40)) {
          const parent = first.parentElement;
          if (!parent) continue;
          const siblings = Array.from(parent.children).filter((element) => {
            if (element === first) return false;
            try {
              return element.matches(interactiveSelector);
            } catch {
              return false;
            }
          });
          for (const second of siblings.slice(0, 8)) {
            if (!isVisible(second) || isHiddenByAncestor(second)) continue;
            if (interactive.indexOf(second) < interactive.indexOf(first)) continue;
            const a = first.getBoundingClientRect();
            const b = second.getBoundingClientRect();
            const verticalOverlap = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
            if (verticalOverlap < Math.min(a.height, b.height) * 0.6) continue;
            const gap = Math.max(b.left - a.right, a.left - b.right);
            if (gap <= 0 || gap >= config.minSpacingPx) continue;
            add(
              'spacing',
              gap < config.minSpacingPx / 2 ? 'medium' : 'low',
              `相邻交互元素「${elementName(first)}」与「${elementName(second)}」间距 ${Math.round(gap)}px，小于 ${config.minSpacingPx}px`,
              first,
              '增加间距，避免误触和视觉拥挤',
            );
          }
        }
      }

      const rank = (severity: IssueSeverity): number => SEVERITY_ORDER.indexOf(severity);
      found.sort((a, b) => rank(b.severity) - rank(a.severity));
      return found.slice(0, 24);
    }, rules);
  } catch (error) {
    return { issues: [], error: (error as Error).message ?? String(error) };
  }

  const issues: CriticIssue[] = raw.slice(0, MAX_ISSUES).map((issue) => ({
    source: 'rule',
    type: issue.type,
    severity: issue.severity,
    description: issue.description,
    evidenceRegion: issue.evidenceRegion,
    suggestion: issue.suggestion,
  }));
  return { issues, score: ruleScore(issues) };
}
