import { createHash } from 'node:crypto';
import type { Page } from 'playwright';
import type { ExplorerElement } from '../types.js';

export interface PageSnapshot {
  url: string;
  title: string;
  fingerprint: string;
  elements: ExplorerElement[];
}

interface DomSnapshot {
  url: string;
  title: string;
  text: string;
  controls: string;
  nodeCount: number;
  elements: ExplorerElement[];
}

export function bufferHash(buffer: Buffer): string {
  return createHash('sha256').update(buffer).digest('hex').slice(0, 16);
}

export async function snapshotPage(page: Page, maxElements: number): Promise<PageSnapshot> {
  const dom = await page.evaluate((max): DomSnapshot => {
    const isVisible = (element: Element): boolean => {
      const rect = element.getBoundingClientRect();
      if (rect.width < 1 || rect.height < 1) return false;
      const style = window.getComputedStyle(element);
      return style.display !== 'none'
        && style.visibility !== 'hidden'
        && Number(style.opacity) > 0;
    };

    const quote = (value: string): string => value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');

    const uniqueSelector = (element: Element): string => {
      const id = element.getAttribute('id');
      if (id && /^[A-Za-z][\w-]*$/.test(id)) {
        const selector = `#${id}`;
        if (document.querySelectorAll(selector).length === 1) return selector;
      }
      const testId = element.getAttribute('data-testid');
      if (testId) {
        const selector = `[data-testid="${quote(testId)}"]`;
        if (document.querySelectorAll(selector).length === 1) return selector;
      }
      const name = element.getAttribute('name');
      if (name) {
        const selector = `${element.tagName.toLowerCase()}[name="${quote(name)}"]`;
        if (document.querySelectorAll(selector).length === 1) return selector;
      }
      const parts: string[] = [];
      let node: Element | null = element;
      while (node && node !== document.body && parts.length < 8) {
        let part = node.tagName.toLowerCase();
        const parent: Element | null = node.parentElement;
        if (parent) {
          const siblings = Array.from(parent.children).filter(
            (child) => child.tagName === node!.tagName,
          );
          if (siblings.length > 1) part += `:nth-of-type(${siblings.indexOf(node) + 1})`;
        }
        parts.unshift(part);
        node = parent;
      }
      return `body > ${parts.join(' > ')}`;
    };

    const interactive = Array.from(document.querySelectorAll(
      'a,button,input,textarea,select,summary,[role="button"],[role="link"],[role="tab"],[role="menuitem"],[role="checkbox"],[contenteditable="true"]',
    )).filter((element) => {
      if (!isVisible(element)) return false;
      if ((element as HTMLButtonElement).disabled) return false;
      if (element.getAttribute('aria-disabled') === 'true') return false;
      return true;
    }).slice(0, max);

    const seen = new Set<string>();
    const elements: ExplorerElement[] = [];
    for (const [index, element] of interactive.entries()) {
      const selector = uniqueSelector(element);
      if (seen.has(selector)) continue;
      seen.add(selector);
      const tag = element.tagName.toLowerCase();
      const candidates = [
        element.getAttribute('aria-label'),
        element.getAttribute('placeholder'),
        element.getAttribute('title'),
        // innerText 对所有 HTMLElement 都是字符串（常为空串），直接参与 ?? 会吞掉后面的
        // value/name 兜底；改为跳过空白候选，输入框才能拿到 value 或 name。
        tag === 'input' || tag === 'textarea' || tag === 'select'
          ? (element as HTMLInputElement).value
          : (element as HTMLElement).innerText,
        element.getAttribute('name'),
      ];
      const raw = candidates.find(
        (candidate): candidate is string => typeof candidate === 'string' && candidate.trim().length > 0,
      ) ?? '';
      const role = element.getAttribute('role')
        ?? (tag === 'a' ? 'link' : tag === 'button' ? 'button' : undefined);
      const value = tag === 'input' || tag === 'textarea' || tag === 'select'
        ? (element as HTMLInputElement).value
        : undefined;
      elements.push({
        index: index + 1,
        tag,
        role,
        name: raw.replace(/\s+/g, ' ').trim().slice(0, 80),
        selector,
        disabled: false,
        value: value ? value.slice(0, 80) : undefined,
      });
    }

    const text = (document.body.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 4000);
    const controls = Array.from(document.querySelectorAll('input,textarea,select'))
      .map((element) => {
        const input = element as HTMLInputElement;
        return `${input.name || input.id || input.type}=${input.type === 'password' ? '***' : input.value}`;
      })
      .join('|');
    const checked = document.querySelectorAll('input:checked').length;
    const expanded = Array.from(document.querySelectorAll('[aria-expanded="true"]')).length;
    return {
      url: location.href,
      title: document.title,
      text,
      controls: `${controls}|checked=${checked}|expanded=${expanded}`,
      nodeCount: document.querySelectorAll('*').length,
      elements,
    };
  }, maxElements);

  const fingerprint = createHash('sha256')
    .update([dom.url, dom.text, dom.controls, String(dom.nodeCount)].join('\n'))
    .digest('hex')
    .slice(0, 16);

  return {
    url: dom.url,
    title: dom.title,
    fingerprint,
    elements: dom.elements,
  };
}
