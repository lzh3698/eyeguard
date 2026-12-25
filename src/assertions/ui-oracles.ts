// E-102 客观 UI 预言机：注入浏览器上下文的 ui.* 断言（遮挡/溢出/截断/热区/焦点顺序/
// 键盘可达/对比度/视口适配）。仅覆盖客观可测量规则，不提供审美或品牌主观评分。
export const UI_ORACLES_BOUNDARY = 'UI 预言机只判断可客观测量的 DOM/几何/可访问性规则（遮挡、溢出、截断、点击热区、焦点顺序、键盘可达、对比度、视口适配），不做审美、品牌或主观喜好评分；未命中的规则不代表页面满足全部可访问性或产品要求。';

export interface RgbaColor {
  r: number;
  g: number;
  b: number;
  a: number;
}

export function parseCssColor(value: string): RgbaColor | null {
  const match = /^rgba?\(\s*(-?[\d.]+)[,\s]+(-?[\d.]+)[,\s]+(-?[\d.]+)(?:[,\s/]+(-?[\d.]+))?\s*\)$/i.exec(value.trim());
  if (!match) return null;
  const r = Number(match[1]);
  const g = Number(match[2]);
  const b = Number(match[3]);
  const a = match[4] === undefined ? 1 : Number(match[4]);
  if (![r, g, b, a].every((item) => Number.isFinite(item))) return null;
  return {
    r: Math.max(0, Math.min(255, r)),
    g: Math.max(0, Math.min(255, g)),
    b: Math.max(0, Math.min(255, b)),
    a: Math.max(0, Math.min(1, a)),
  };
}

export function blendColor(foreground: RgbaColor, background: RgbaColor): RgbaColor {
  const alpha = foreground.a;
  return {
    r: Math.round(foreground.r * alpha + background.r * (1 - alpha)),
    g: Math.round(foreground.g * alpha + background.g * (1 - alpha)),
    b: Math.round(foreground.b * alpha + background.b * (1 - alpha)),
    a: 1,
  };
}

export function relativeLuminance(color: RgbaColor): number {
  const channel = (value: number): number => {
    const normalized = value / 255;
    return normalized <= 0.03928 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(color.r) + 0.7152 * channel(color.g) + 0.0722 * channel(color.b);
}

export function contrastRatio(foreground: RgbaColor, background: RgbaColor): number {
  const fg = blendColor(foreground, background);
  const l1 = relativeLuminance(fg);
  const l2 = relativeLuminance(background);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

export function rectOverlapArea(
  first: { left: number; top: number; right: number; bottom: number },
  second: { left: number; top: number; right: number; bottom: number },
): number {
  const width = Math.min(first.right, second.right) - Math.max(first.left, second.left);
  const height = Math.min(first.bottom, second.bottom) - Math.max(first.top, second.top);
  return width > 0 && height > 0 ? width * height : 0;
}

function browserUiOracles(): void {
  const interactiveSelector = 'a[href],button,input:not([type="hidden"]),select,textarea,[role="button"],[role="link"],[tabindex]:not([tabindex="-1"])';
  const focusableSelector = 'a[href],button,input:not([type="hidden"]),select,textarea,[tabindex]';

  const parseColor = (value: string): { r: number; g: number; b: number; a: number } | null => {
    const match = /^rgba?\(\s*(-?[\d.]+)[,\s]+(-?[\d.]+)[,\s]+(-?[\d.]+)(?:[,\s/]+(-?[\d.]+))?\s*\)$/i.exec(String(value || '').trim());
    if (!match) return null;
    const r = Number(match[1]);
    const g = Number(match[2]);
    const b = Number(match[3]);
    const a = match[4] === undefined ? 1 : Number(match[4]);
    if (![r, g, b, a].every((item) => Number.isFinite(item))) return null;
    return { r: Math.max(0, Math.min(255, r)), g: Math.max(0, Math.min(255, g)), b: Math.max(0, Math.min(255, b)), a: Math.max(0, Math.min(1, a)) };
  };
  const blend = (fg: { r: number; g: number; b: number; a: number }, bg: { r: number; g: number; b: number; a: number }) => ({
    r: Math.round(fg.r * fg.a + bg.r * (1 - fg.a)),
    g: Math.round(fg.g * fg.a + bg.g * (1 - fg.a)),
    b: Math.round(fg.b * fg.a + bg.b * (1 - fg.a)),
    a: 1,
  });
  const luminance = (color: { r: number; g: number; b: number }): number => {
    const channel = (value: number): number => {
      const n = value / 255;
      return n <= 0.03928 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * channel(color.r) + 0.7152 * channel(color.g) + 0.0722 * channel(color.b);
  };
  const ratio = (fg: { r: number; g: number; b: number; a: number }, bg: { r: number; g: number; b: number; a: number }): number => {
    const effective = blend(fg, bg);
    const l1 = luminance(effective);
    const l2 = luminance(bg);
    return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
  };
  const describe = (el: Element): string => {
    const id = el.id ? `#${el.id}` : '';
    const cls = typeof (el as HTMLElement).className === 'string' && (el as HTMLElement).className.trim()
      ? `.${(el as HTMLElement).className.trim().split(/\s+/).slice(0, 2).join('.')}`
      : '';
    const text = (el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 24);
    return `${el.tagName.toLowerCase()}${id}${cls}${text ? `「${text}」` : ''}`;
  };
  const visible = (el: Element): boolean => {
    const style = getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse') return false;
    if (Number(style.opacity || '1') <= 0) return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  };
  const disabled = (el: Element): boolean => (
    (el as HTMLButtonElement).disabled === true
    || el.getAttribute('aria-disabled') === 'true'
    || (el as HTMLElement).inert === true
  );
  const hiddenFromAssistive = (el: Element): boolean => Boolean(el.closest('[aria-hidden="true"],[inert]'));
  const normalizeSelector = (selector: string | undefined, fallback: string): string => (selector && selector.trim() ? selector.trim() : fallback);
  const query = (selector: string | undefined, fallback: string): Element[] => Array.from(document.querySelectorAll(normalizeSelector(selector, fallback)));
  const result = (issues: string[], extra: Record<string, unknown> = {}) => ({
    ok: issues.length === 0,
    count: issues.length,
    issues: issues.slice(0, 20),
    ...extra,
  });

  const overflow = (selector?: string): ReturnType<typeof result> => {
    const issues: string[] = [];
    const elements = query(selector, 'body *');
    for (const el of elements) {
      if (!visible(el) || ['SCRIPT', 'STYLE', 'LINK', 'META'].includes(el.tagName)) continue;
      const rect = el.getBoundingClientRect();
      const style = getComputedStyle(el);
      const outViewport = rect.right > window.innerWidth + 1 || rect.left < -1;
      const selfOverflow = style.overflowX !== 'hidden' && style.overflowX !== 'clip' && el.scrollWidth > el.clientWidth + 1;
      if (outViewport) issues.push(`${describe(el)} 超出视口（left=${Math.round(rect.left)}, right=${Math.round(rect.right)}, viewport=${window.innerWidth}）`);
      else if (selfOverflow) issues.push(`${describe(el)} 横向内容溢出（scroll=${el.scrollWidth} > client=${el.clientWidth}）`);
    }
    return result(issues, { viewportWidth: window.innerWidth });
  };

  const overlap = (selector?: string): ReturnType<typeof result> => {
    const issues: string[] = [];
    const items = query(selector, interactiveSelector).filter((el) => visible(el) && !disabled(el) && !hiddenFromAssistive(el));
    for (let i = 0; i < items.length; i += 1) {
      for (let j = i + 1; j < items.length; j += 1) {
        const a = items[i] as Element;
        const b = items[j] as Element;
        if (a.contains(b) || b.contains(a)) continue;
        const ra = a.getBoundingClientRect();
        const rb = b.getBoundingClientRect();
        const width = Math.min(ra.right, rb.right) - Math.max(ra.left, rb.left);
        const height = Math.min(ra.bottom, rb.bottom) - Math.max(ra.top, rb.top);
        if (width > 4 && height > 4) issues.push(`${describe(a)} 与 ${describe(b)} 重叠（${Math.round(width)}x${Math.round(height)}）`);
      }
    }
    return result(issues);
  };

  const truncation = (selector?: string): ReturnType<typeof result> => {
    const issues: string[] = [];
    const elements = query(selector, 'body *');
    for (const el of elements) {
      if (!visible(el) || ['SCRIPT', 'STYLE', 'HTML', 'BODY'].includes(el.tagName)) continue;
      const hasText = Array.from(el.childNodes).some((node) => node.nodeType === 3 && (node.textContent || '').trim().length > 0);
      if (!hasText) continue;
      const style = getComputedStyle(el);
      const clippedX = el.scrollWidth > el.clientWidth + 1 && ['hidden', 'clip'].includes(style.overflowX);
      const clippedY = el.scrollHeight > el.clientHeight + 1 && ['hidden', 'clip'].includes(style.overflowY);
      const ellipsis = style.textOverflow === 'ellipsis' && el.scrollWidth > el.clientWidth + 1;
      if (clippedX || clippedY || ellipsis) issues.push(`${describe(el)} 文本被截断（scroll=${el.scrollWidth}x${el.scrollHeight}, client=${el.clientWidth}x${el.clientHeight}）`);
    }
    return result(issues);
  };

  const hitTargets = (minSize = 24, selector?: string): ReturnType<typeof result> => {
    const issues: string[] = [];
    const threshold = Number.isFinite(minSize) && minSize > 0 ? minSize : 24;
    const items = query(selector, interactiveSelector).filter((el) => visible(el) && !disabled(el) && !hiddenFromAssistive(el));
    for (const el of items) {
      const rect = el.getBoundingClientRect();
      if (rect.width < threshold - 0.5 || rect.height < threshold - 0.5) {
        issues.push(`${describe(el)} 点击热区过小（${Math.round(rect.width)}x${Math.round(rect.height)} < ${threshold}px）`);
      }
    }
    return result(issues, { minSize: threshold });
  };

  const focusOrder = (selector?: string): ReturnType<typeof result> => {
    const issues: string[] = [];
    const items = query(selector, focusableSelector).filter((el) => !disabled(el) && !hiddenFromAssistive(el) && visible(el));
    const order = items.map((el) => describe(el));
    for (const el of items) {
      const tabIndex = (el as HTMLElement).tabIndex;
      if (tabIndex > 0) issues.push(`${describe(el)} 使用正 tabindex=${tabIndex}，会打乱自然焦点顺序`);
      if (tabIndex < 0) issues.push(`${describe(el)} tabindex=${tabIndex} 不可通过 Tab 聚焦`);
    }
    return result(issues, { order });
  };

  const keyboardOperable = (selector: string): ReturnType<typeof result> => {
    const issues: string[] = [];
    if (!selector || !selector.trim()) return result(['keyboardOperable 需要非空选择器']);
    let items: Element[];
    try {
      items = Array.from(document.querySelectorAll(selector));
    } catch (error) {
      return result([`选择器无效：${(error as Error).message}`]);
    }
    if (items.length === 0) return result([`未找到目标控件：${selector}`]);
    for (const el of items) {
      if (!visible(el)) issues.push(`${describe(el)} 不可见`);
      if (disabled(el)) issues.push(`${describe(el)} 被禁用`);
      if (hiddenFromAssistive(el)) issues.push(`${describe(el)} 位于 aria-hidden/inert 区域`);
      const tabIndex = (el as HTMLElement).tabIndex;
      if (tabIndex < 0) issues.push(`${describe(el)} 无法通过键盘 Tab 聚焦（tabIndex=${tabIndex}）`);
      const nativeInteractive = ['A', 'BUTTON', 'INPUT', 'SELECT', 'TEXTAREA'].includes(el.tagName);
      if (!nativeInteractive && el.getAttribute('role') === null && tabIndex < 0) {
        issues.push(`${describe(el)} 非原生交互控件且无可访问 role/tabindex`);
      }
    }
    return result(issues, { matched: items.length });
  };

  const effectiveBackground = (el: Element): { r: number; g: number; b: number; a: number } => {
    let current: Element | null = el;
    while (current) {
      const parsed = parseColor(getComputedStyle(current).backgroundColor);
      if (parsed && parsed.a > 0) {
        return parsed.a < 1 ? blend(parsed, { r: 255, g: 255, b: 255, a: 1 }) : parsed;
      }
      current = current.parentElement;
    }
    return { r: 255, g: 255, b: 255, a: 1 };
  };

  const contrast = (minRatio = 4.5, selector?: string): ReturnType<typeof result> => {
    const issues: string[] = [];
    const baseThreshold = Number.isFinite(minRatio) && minRatio > 0 ? minRatio : 4.5;
    const elements = query(selector, 'body *');
    let minimum = Number.POSITIVE_INFINITY;
    for (const el of elements) {
      if (!visible(el) || ['SCRIPT', 'STYLE', 'HTML', 'BODY', 'svg', 'SVG'].includes(el.tagName)) continue;
      if (['INPUT', 'SELECT', 'TEXTAREA'].includes(el.tagName)) continue;
      const hasText = Array.from(el.childNodes).some((node) => node.nodeType === 3 && (node.textContent || '').trim().length > 0);
      if (!hasText) continue;
      const style = getComputedStyle(el);
      const fg = parseColor(style.color);
      if (!fg || fg.a <= 0) continue;
      const bg = effectiveBackground(el);
      const size = Number.parseFloat(style.fontSize || '16');
      const bold = Number(style.fontWeight || '400') >= 700;
      const largeText = size >= 24 || (bold && size >= 18.66);
      const required = largeText ? Math.max(3, baseThreshold * (3 / 4.5)) : baseThreshold;
      const actual = ratio(fg, bg);
      minimum = Math.min(minimum, actual);
      if (actual < required) {
        issues.push(`${describe(el)} 对比度不足（${actual.toFixed(2)} < ${required.toFixed(2)}）`);
      }
    }
    return result(issues, { minRatio: baseThreshold, minimum: Number.isFinite(minimum) ? Number(minimum.toFixed(2)) : null });
  };

  const viewport = (): ReturnType<typeof result> => {
    const issues: string[] = [];
    const doc = document.documentElement;
    if (doc.scrollWidth > window.innerWidth + 1) {
      issues.push(`页面出现横向滚动（scrollWidth=${doc.scrollWidth} > viewport=${window.innerWidth}）`);
    }
    return result(issues, { width: window.innerWidth, height: window.innerHeight });
  };

  const audit = (): ReturnType<typeof result> & Record<string, unknown> => {
    const parts = {
      overflow: overflow(),
      overlap: overlap(),
      truncation: truncation(),
      hitTargets: hitTargets(24),
      focusOrder: focusOrder(),
      contrast: contrast(4.5),
      viewport: viewport(),
    };
    const issues: string[] = [];
    for (const [name, part] of Object.entries(parts)) {
      for (const issue of part.issues) issues.push(`[${name}] ${issue}`);
    }
    return { ...result(issues), ...parts };
  };

  (globalThis as unknown as { ui: Record<string, unknown> }).ui = {
    overflow,
    overlap,
    truncation,
    hitTargets,
    focusOrder,
    keyboardOperable,
    contrast,
    viewport,
    audit,
  };
}

export const UI_ORACLES_SOURCE = `(${browserUiOracles.toString()})();`;
